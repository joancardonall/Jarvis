import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { loadTokens } from '../auth/session'
import { db } from '../db/db'
import { META_LAST_SYNC, type OutboxEntry } from '../db/schema'
import { requestSync, syncStore, type SyncState } from './engine'

export interface SyncStatus extends SyncState {
  signedIn: boolean
  pending: number
  rejected: OutboxEntry[]
  lastSyncAt: number | null
}

/** Everything the UI shows about sync: outbox counts, sign-in, last sync and the engine's state. */
export function useSyncStatus(): SyncStatus | undefined {
  const engine = useSyncExternalStore(syncStore.subscribe, syncStore.getSnapshot)
  // Re-read when the app comes back to the foreground: a sign-in may have finished in another window.
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const onVisible = () => document.visibilityState === 'visible' && setTick((t) => t + 1)
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])
  const data = useLiveQuery(async () => {
    const [entries, tokens, last] = await Promise.all([db.outbox.toArray(), loadTokens(), db.meta.get(META_LAST_SYNC)])
    const at = (last?.value as { at?: unknown } | undefined)?.at
    return {
      signedIn: tokens !== null,
      pending: entries.filter((e) => e.state === 'pending').length,
      rejected: entries.filter((e) => e.state === 'rejected'),
      lastSyncAt: typeof at === 'number' ? at : null,
    }
  }, [tick])
  return data ? { ...engine, ...data } : undefined
}

/**
 * Sync triggers: app open, network back, app back in the foreground (at most every 30 s). Finishing a workout and
 * "Sync now" call requestSync directly.
 */
export function useSyncTriggers() {
  useEffect(() => {
    let last = 0
    const run = (force = false) => {
      if (!force && Date.now() - last < 30_000) return
      last = Date.now()
      void requestSync({ resetBackoff: force })
    }
    const onOnline = () => run(true)
    const onVisible = () => document.visibilityState === 'visible' && run()
    run(true)
    window.addEventListener('online', onOnline)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('online', onOnline)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])
}
