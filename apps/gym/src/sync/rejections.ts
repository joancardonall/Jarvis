// What happens when Jarvis refuses an item, and how "Try again" gets it accepted. A refusal must never strand data
// on the phone: either the app can repair it by itself (a missing exercise), or the user can, with a message that
// says what is wrong and a retry that really sends a new version.

import { db } from '../db/db'
import type { ID, OutboxEntry } from '../db/schema'
import type { BatchItem } from './batch'
import { nextUpdatedAt } from './clock'
import { enqueue, markRejected, outboxKey } from './outbox'

/** Exercise ids an uploaded template or workout refers to. */
function referencedIds(item: BatchItem): ID[] {
  if (item.type === 'workout') return [...new Set(item.wire.sets.map((s) => s.exercise_id))]
  if (item.type === 'template') return [...new Set(item.wire.exercises.map((x) => x.exercise_id))]
  return []
}

/**
 * Makes sure every referenced exercise that exists on this phone will be sent: the ones without an outbox entry
 * (nothing would ever send them again) are queued; pending ones go anyway; rejected ones wait for "Try again".
 * Returns how many will be sent (queued now or already pending). Call inside a transaction with exercises + outbox.
 */
async function queueMissingExercises(ids: Iterable<ID>, now = Date.now()): Promise<number> {
  let sending = 0
  for (const id of new Set(ids)) {
    if (!(await db.exercises.get(id))) continue
    const entry = await db.outbox.get(outboxKey('exercise', id))
    if (entry?.state === 'rejected') continue
    if (!entry) await enqueue('exercise', id, now)
    sending++
  }
  return sending
}

/**
 * Handles one item the server refused in a sync response. For `unknown_exercise` (a template or workout whose
 * exercise the server does not have):
 * - if one of its exercises was itself refused (e.g. `future_updated_at`), that is the cause and needs the user:
 *   the item is marked rejected too, and "Try again" sends both;
 * - otherwise its exercises are queued if nothing would send them (e.g. the server lost them) and the item stays
 *   pending, so the next upload repairs it with no action from the user. This is tried once per revision; if the
 *   server still refuses it, the item is marked rejected and shown to the user.
 */
export async function handleRejection(item: BatchItem, reason: string): Promise<void> {
  if (reason === 'unknown_exercise' && item.type !== 'exercise') {
    const requeued = await db.transaction('rw', [db.outbox, db.exercises], async () => {
      const entry = await db.outbox.get(item.key)
      // A newer local revision is already waiting, or the repair was already tried for this one.
      if (!entry || entry.rev !== item.rev || entry.repairTried) return false
      const ids = referencedIds(item)
      const waiting = await db.outbox.bulkGet(ids.map((id) => outboxKey('exercise', id)))
      if (waiting.some((e) => e?.state === 'rejected')) return false
      if (!(await queueMissingExercises(ids))) return false
      await db.outbox.put({ ...entry, state: 'pending', repairTried: true })
      return true
    })
    if (requeued) return
  }
  await markRejected(item.key, item.rev, reason)
}

/**
 * "Try again" on the refused items. Each one is sent again as a NEW version: its `updatedAt` moves forward
 * (`nextUpdatedAt`), so the retry is not the identical upload the server already refused. When the refusal was
 * `future_updated_at` (the phone's clock was ahead when the item changed), the time is taken from the current clock
 * instead, which is what the server compares with. Exercises that a refused template or workout uses are queued
 * too when nothing else would send them (they go first in the request).
 */
export async function retryRejected(now = Date.now()): Promise<number> {
  return db.transaction('rw', [db.outbox, db.exercises, db.templates, db.workouts, db.sets], async () => {
    const rejected = await db.outbox.where('state').equals('rejected').toArray()
    for (const entry of rejected) {
      const restamp = (previous: number) => (entry.reason === 'future_updated_at' ? now : nextUpdatedAt(previous, now))
      let refs: ID[] = []
      if (entry.type === 'exercise') {
        const e = await db.exercises.get(entry.id)
        if (e) await db.exercises.update(entry.id, { updatedAt: restamp(e.updatedAt) })
      } else if (entry.type === 'template') {
        const t = await db.templates.get(entry.id)
        if (t) {
          await db.templates.update(entry.id, { updatedAt: restamp(t.updatedAt) })
          refs = t.exercises.map((x) => x.exerciseId)
        }
      } else {
        const w = await db.workouts.get(entry.id)
        if (w && w.status !== 'active') {
          await db.workouts.update(entry.id, { updatedAt: restamp(w.updatedAt) })
          refs = (await db.sets.where('workoutId').equals(entry.id).toArray()).map((s) => s.exerciseId)
        }
      }
      const next: OutboxEntry = { ...entry, state: 'pending', rev: entry.rev + 1, enqueuedAt: now }
      delete next.reason
      delete next.repairTried
      await db.outbox.put(next)
      await queueMissingExercises(refs, now)
    }
    return rejected.length
  })
}

/** The refusal reason in words for the user. */
export function rejectionMessage(reason: string | undefined): string {
  switch (reason) {
    case 'future_updated_at':
      return "This phone's date looks wrong: it is ahead of the real date and time. Set the date and time to automatic in the phone's settings, then tap Try again."
    case 'unknown_exercise':
      return 'It uses an exercise Jarvis does not have yet. Try again sends the exercise first.'
    case 'invalid_item':
      return 'Jarvis could not accept some of its values.'
    case 'too_many_sets':
      return 'It has more sets than Jarvis accepts in one workout.'
    case 'too_large':
      return 'It is too large to upload.'
    case 'invalid_gym_sync':
      return 'Jarvis refused the whole upload it was part of.'
    default:
      return `Jarvis refused it (${reason ?? 'rejected'}).`
  }
}
