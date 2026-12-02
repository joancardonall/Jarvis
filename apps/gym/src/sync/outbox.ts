// The outbox: items changed on this phone that the server has not confirmed yet. Entries are only removed when
// the server answers `accepted` or `stale` for the exact revision that was sent.

import { db } from '../db/db'
import type { ID, OutboxEntry, OutboxType } from '../db/schema'

export const outboxKey = (type: OutboxType, id: ID) => `${type}:${id}`

/**
 * Records that an item changed locally and must be uploaded. Call it inside the same Dexie transaction as the
 * change itself (the transaction must include `db.outbox`), so a change can never exist without its entry.
 */
export async function enqueue(type: OutboxType, id: ID, now = Date.now()): Promise<void> {
  const key = outboxKey(type, id)
  const current = await db.outbox.get(key)
  await db.outbox.put({ key, type, id, rev: (current?.rev ?? 0) + 1, enqueuedAt: now, state: 'pending' })
}

/** Server confirmed (accepted or stale): drop the entry unless the item changed again since it was sent. */
export async function acknowledge(key: string, rev: number): Promise<void> {
  await db.transaction('rw', db.outbox, async () => {
    const current = await db.outbox.get(key)
    if (current && current.rev === rev) await db.outbox.delete(key)
  })
}

/** Server refused the item: keep it, mark it and show it. A newer local revision stays pending. */
export async function markRejected(key: string, rev: number, reason: string): Promise<void> {
  await db.transaction('rw', db.outbox, async () => {
    const current = await db.outbox.get(key)
    if (current && current.rev === rev) await db.outbox.put({ ...current, state: 'rejected', reason })
  })
}

/** The user asked to try rejected items again. */
export async function retryRejected(): Promise<number> {
  return db.transaction('rw', db.outbox, async () => {
    const rejected = await db.outbox.where('state').equals('rejected').toArray()
    await db.outbox.bulkPut(rejected.map((e): OutboxEntry => ({ ...e, state: 'pending', reason: undefined, rev: e.rev + 1 })))
    return rejected.length
  })
}

export async function pendingEntries(): Promise<OutboxEntry[]> {
  const list = await db.outbox.where('state').equals('pending').toArray()
  return list.sort((a, b) => a.enqueuedAt - b.enqueuedAt)
}
