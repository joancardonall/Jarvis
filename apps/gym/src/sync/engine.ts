// Offline-first sync with Jarvis (decision G3). Recording never waits for this: it only reads what is already in
// IndexedDB. One sync = upload the outbox (POST /api/v1/gym/sync), then download what changed on the server
// (GET /api/v1/gym/changes) and merge it with "last write wins" by updatedAt, never overwriting an item that still
// has a local change waiting in the outbox.

import { NetworkError, ServerError, SignedOutError, authorizedFetch, loadTokens } from '../auth/session'
import { db } from '../db/db'
import { META_LAST_SYNC, META_SYNC_CURSOR, type OutboxEntry } from '../db/schema'
import { planBatches, type BatchItem } from './batch'
import { acknowledge, markRejected, outboxKey, pendingEntries } from './outbox'
import { handleRejection } from './rejections'
import {
  CHANGES_PAGE_LIMIT,
  exerciseFromWire,
  exerciseToWire,
  parseChangesPage,
  parseSyncResponse,
  templateFromWire,
  templateToWire,
  workoutFromWire,
  workoutToWire,
  type ChangesPage,
  type WireItemType,
} from './wire'

export type SyncOutcome = 'ok' | 'signed_out' | 'offline' | 'server_error' | 'forbidden'

const SYNC_PATH = '/api/v1/gym/sync'
const CHANGES_PATH = '/api/v1/gym/changes'
/** Safety stop for one download run; the next sync continues from the saved cursor. */
const MAX_PAGES_PER_RUN = 500
const SYNC_LOCK = 'jarvis-gym-sync'

// ---------- Upload ----------

async function loadItem(entry: OutboxEntry): Promise<BatchItem | null> {
  if (entry.type === 'exercise') {
    const e = await db.exercises.get(entry.id)
    return e ? { type: 'exercise', key: entry.key, rev: entry.rev, wire: exerciseToWire(e) } : null
  }
  if (entry.type === 'template') {
    const t = await db.templates.get(entry.id)
    return t ? { type: 'template', key: entry.key, rev: entry.rev, wire: templateToWire(t) } : null
  }
  const w = await db.workouts.get(entry.id)
  if (!w) return null
  const wire = workoutToWire(w, await db.sets.where('workoutId').equals(w.id).toArray())
  return wire ? { type: 'workout', key: entry.key, rev: entry.rev, wire } : null
}

async function readError(res: Response): Promise<string | null> {
  try {
    const body = (await res.json()) as { error?: unknown } | null
    return typeof body?.error === 'string' ? body.error : null
  } catch {
    return null
  }
}

function outcomeOf(error: unknown): SyncOutcome {
  if (error instanceof SignedOutError) return 'signed_out'
  if (error instanceof NetworkError) return 'offline'
  return 'server_error'
}

const typeOfList = { exercises: 'exercise', templates: 'template', workouts: 'workout' } as const

/** Uploads every pending outbox entry. Stops at the first request that fails; nothing is lost either way. */
export async function flushOutbox(): Promise<SyncOutcome> {
  const entries = await pendingEntries()
  if (!entries.length) return 'ok'
  const items: BatchItem[] = []
  for (const entry of entries) {
    const item = await loadItem(entry)
    // An entry whose item no longer exists locally, or an in-progress workout, has nothing to upload.
    if (item) items.push(item)
    else await acknowledge(entry.key, entry.rev)
  }
  const plan = planBatches(items)
  for (const { item, reason } of plan.tooLarge) await markRejected(item.key, item.rev, reason)

  for (const batch of plan.batches) {
    let res: Response
    try {
      res = await authorizedFetch(SYNC_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(batch.body),
      })
    } catch (error) {
      return outcomeOf(error)
    }
    if (res.status === 200) {
      let body: unknown = null
      try {
        body = await res.json()
      } catch {
        return 'server_error'
      }
      const result = parseSyncResponse(body)
      if (!result) return 'server_error'
      const byKey = new Map(batch.items.map((i) => [i.key, i]))
      for (const list of [result.accepted, result.stale]) {
        for (const name of ['exercises', 'templates', 'workouts'] as const) {
          for (const id of list[name]) {
            const item = byKey.get(outboxKey(typeOfList[name], id))
            if (item) await acknowledge(item.key, item.rev)
          }
        }
      }
      for (const r of result.rejected) {
        const item = byKey.get(outboxKey(r.type as WireItemType, r.id))
        if (item) await handleRejection(item, r.reason)
      }
      // Items the server did not mention stay pending and are sent again next time (idempotent by id).
      continue
    }
    if (res.status === 422 && (await readError(res)) === 'invalid_gym_sync') {
      // The whole body was refused: keep every item of this request, marked, so the user sees them.
      for (const item of batch.items) await markRejected(item.key, item.rev, 'invalid_gym_sync')
      continue
    }
    if (res.status === 403) return 'forbidden'
    if (res.status === 401) return 'signed_out'
    return 'server_error'
  }
  return 'ok'
}

// ---------- Download ----------

/**
 * Applies one page of changes in a single transaction, together with its cursor. An item is skipped when it still
 * has an outbox entry (pending or rejected: the local version must reach the server first) or when the local copy
 * is newer.
 */
export async function applyChangesPage(page: ChangesPage): Promise<void> {
  await db.transaction('rw', [db.exercises, db.templates, db.workouts, db.sets, db.outbox, db.meta], async () => {
    const waiting = new Set((await db.outbox.toArray()).map((e) => e.key))

    for (const wire of page.exercises) {
      if (waiting.has(outboxKey('exercise', wire.id))) continue
      const incoming = exerciseFromWire(wire)
      const local = await db.exercises.get(wire.id)
      if (local && local.updatedAt > incoming.updatedAt) continue
      await db.exercises.put(incoming)
    }

    for (const wire of page.templates) {
      if (waiting.has(outboxKey('template', wire.id))) continue
      const incoming = templateFromWire(wire)
      const local = await db.templates.get(wire.id)
      if (local && local.updatedAt > incoming.updatedAt) continue
      await db.templates.put(incoming)
    }

    for (const wire of page.workouts) {
      if (waiting.has(outboxKey('workout', wire.id))) continue
      const { workout, sets } = workoutFromWire(wire)
      const local = await db.workouts.get(wire.id)
      if (local && (local.status === 'active' || local.updatedAt > workout.updatedAt)) continue
      await db.workouts.put(workout)
      // The server sends a workout with all its active sets: local set rows it no longer has are replaced.
      const keep = new Set(sets.map((s) => s.id))
      const stale = await db.sets.where('workoutId').equals(wire.id).filter((s) => !keep.has(s.id)).primaryKeys()
      await db.sets.bulkDelete(stale)
      await db.sets.bulkPut(sets)
    }

    if (page.next_cursor) await db.meta.put({ key: META_SYNC_CURSOR, value: page.next_cursor })
  })
}

/** Downloads every change after the stored cursor (everything on a fresh install). */
export async function pullChanges(): Promise<SyncOutcome> {
  let restarted = false
  for (let i = 0; i < MAX_PAGES_PER_RUN; i++) {
    const cursor = (await db.meta.get(META_SYNC_CURSOR))?.value
    const params = new URLSearchParams({ limit: String(CHANGES_PAGE_LIMIT) })
    if (typeof cursor === 'string') params.set('cursor', cursor)
    let res: Response
    try {
      res = await authorizedFetch(`${CHANGES_PATH}?${params.toString()}`, { method: 'GET' })
    } catch (error) {
      return outcomeOf(error)
    }
    if (res.status === 422 && !restarted && (await readError(res)) === 'invalid_cursor') {
      // The server no longer understands our cursor: start again from the beginning. Merging is idempotent.
      restarted = true
      await db.meta.delete(META_SYNC_CURSOR)
      continue
    }
    if (res.status === 403) return 'forbidden'
    if (res.status === 401) return 'signed_out'
    if (res.status !== 200) return 'server_error'
    let body: unknown = null
    try {
      body = await res.json()
    } catch {
      return 'server_error'
    }
    const page = parseChangesPage(body)
    if (!page) return 'server_error'
    await applyChangesPage(page)
    if (!page.has_more) return 'ok'
    // More pages but no cursor to ask for them: stop instead of looping on the same page.
    if (!page.next_cursor) return 'server_error'
  }
  return 'ok'
}

// ---------- Orchestration ----------

export interface SyncState {
  running: boolean
  /** Result of the last attempt; null before the first one. */
  outcome: SyncOutcome | null
  /** When the next automatic retry is scheduled (after a failure), or null. */
  retryAt: number | null
}

let state: SyncState = { running: false, outcome: null, retryAt: null }
const listeners = new Set<() => void>()

function setState(patch: Partial<SyncState>) {
  state = { ...state, ...patch }
  for (const l of listeners) l()
}

export const syncStore = {
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  getSnapshot: () => state,
}

const BACKOFF_BASE_MS = 5_000
const BACKOFF_MAX_MS = 5 * 60_000
let failures = 0
let retryTimer: ReturnType<typeof setTimeout> | null = null
let inflight: Promise<SyncOutcome> | null = null
let again = false

/** Delay before the n-th automatic retry: 5 s, 10 s, 20 s… up to 5 min, with ±20 % jitter. */
export function backoffDelay(failureCount: number, random = Math.random): number {
  const base = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, failureCount - 1))
  return Math.round(base * (0.8 + random() * 0.4))
}

type LockManagerLike = { request: <T>(name: string, options: { mode: 'exclusive' }, callback: () => Promise<T>) => Promise<T> }

async function runOnce(): Promise<SyncOutcome> {
  if (!(await loadTokens())) return 'signed_out'
  const pushed = await flushOutbox()
  if (pushed !== 'ok') return pushed
  const pulled = await pullChanges()
  if (pulled !== 'ok') return pulled
  await db.meta.put({ key: META_LAST_SYNC, value: { at: Date.now() } })
  return 'ok'
}

async function runLocked(): Promise<SyncOutcome> {
  const locks = (globalThis.navigator as (Navigator & { locks?: LockManagerLike }) | undefined)?.locks
  try {
    return await (locks?.request ? locks.request(SYNC_LOCK, { mode: 'exclusive' }, runOnce) : runOnce())
  } catch (error) {
    if (error instanceof ServerError) return 'server_error'
    return outcomeOf(error)
  }
}

function schedule(outcome: SyncOutcome) {
  if (retryTimer) clearTimeout(retryTimer)
  retryTimer = null
  if (outcome === 'offline' || outcome === 'server_error') {
    failures++
    const delay = backoffDelay(failures)
    retryTimer = setTimeout(() => void requestSync(), delay)
    setState({ retryAt: Date.now() + delay })
  } else {
    failures = 0
    setState({ retryAt: null })
  }
}

/**
 * Starts a sync, or joins the one already running (and runs once more after it, so a change made meanwhile is not
 * left waiting). Never throws.
 */
export function requestSync(options: { resetBackoff?: boolean } = {}): Promise<SyncOutcome> {
  if (options.resetBackoff) failures = 0
  if (inflight) {
    again = true
    return inflight
  }
  setState({ running: true })
  inflight = (async () => {
    let outcome: SyncOutcome
    do {
      again = false
      outcome = await runLocked()
    } while (again && outcome === 'ok')
    schedule(outcome)
    setState({ running: false, outcome })
    return outcome
  })().finally(() => {
    inflight = null
  })
  return inflight
}

/** Test helper: forget timers and counters. */
export function resetSyncEngine() {
  if (retryTimer) clearTimeout(retryTimer)
  retryTimer = null
  failures = 0
  inflight = null
  again = false
  state = { running: false, outcome: null, retryAt: null }
}
