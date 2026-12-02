import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { beginSignIn, signOut } from '../auth/session'
import { ChevronLeftIcon } from '../components/icons'
import { Card, Page, SectionTitle } from '../components/ui'
import { db } from '../db/db'
import type { OutboxEntry } from '../db/schema'
import { isStandalone, requestPersistentStorage, type PersistState } from '../db/storage'
import { requestSync, type SyncOutcome } from '../sync/engine'
import { rejectionMessage, retryRejected } from '../sync/rejections'
import { useSyncStatus } from '../sync/useSyncStatus'

const OUTCOME_TEXT: Record<SyncOutcome, string> = {
  ok: 'Up to date.',
  signed_out: 'Signed out. Changes wait on this phone until you sign in.',
  offline: 'No connection. Changes wait on this phone and upload automatically.',
  server_error: 'Jarvis did not answer properly. The app will try again.',
  forbidden: 'Jarvis refused the request. Try signing out and in again.',
}

const fmtTime = (t: number) => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

export function Account() {
  const status = useSyncStatus()
  const [persist, setPersist] = useState<PersistState | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const installed = isStandalone()

  useEffect(() => {
    requestPersistentStorage().then(setPersist)
  }, [])

  async function onSignIn() {
    setMessage(null)
    setBusy(true)
    try {
      // Leaves the app for Jarvis' consent page and GitHub; /gym/callback brings the code back.
      window.location.assign(await beginSignIn(window.location.origin))
    } catch {
      setBusy(false)
      setMessage(navigator.onLine ? 'Could not reach Jarvis to start signing in.' : 'Signing in needs a connection.')
    }
  }

  async function onSignOut() {
    const pending = (status?.pending ?? 0) + (status?.rejected.length ?? 0)
    const warning = pending
      ? `Sign out? ${pending} change${pending > 1 ? 's' : ''} not yet on Jarvis stay on this phone and upload after you sign in again.`
      : 'Sign out of Jarvis on this phone? Your workouts stay on the phone.'
    if (!window.confirm(warning)) return
    await signOut()
  }

  return (
    <Page
      title="Account"
      action={
        <Link to="/" aria-label="Back" className="flex h-10 w-10 items-center justify-center rounded-xl border border-line text-muted">
          <ChevronLeftIcon size={20} />
        </Link>
      }
    >
      <Card>
        <SectionTitle>Jarvis</SectionTitle>
        {status?.signedIn ? (
          <>
            <p className="text-sm text-muted">Signed in. Workouts upload to Jarvis, where Claude can coach you.</p>
            <button onClick={onSignOut} className="mt-3 h-10 w-full rounded-[10px] bg-raised text-sm font-semibold">
              Sign out
            </button>
          </>
        ) : (
          <>
            <p className="text-sm text-muted">
              Not signed in. You can keep training: everything is saved on this phone and uploads after you sign in.
            </p>
            <button onClick={onSignIn} disabled={busy} className="mt-3 h-11 w-full rounded-[10px] bg-accent text-sm font-bold text-white disabled:opacity-50">
              {busy ? 'Opening Jarvis…' : 'Sign in with Jarvis'}
            </button>
          </>
        )}
        {message && <p className="mt-3 text-xs text-danger">{message}</p>}
      </Card>

      <Card>
        <SectionTitle aside={status?.lastSyncAt ? `last ${fmtTime(status.lastSyncAt)}` : undefined}>Sync</SectionTitle>
        <ul className="flex flex-col gap-2.5 text-sm">
          <li className="flex justify-between gap-4">
            <span className="text-muted">Waiting to upload</span>
            <span className={status?.pending ? 'font-semibold text-[#f5b84d]' : 'text-done'}>{status?.pending ?? '…'}</span>
          </li>
          <li className="flex justify-between gap-4">
            <span className="text-muted">Refused by Jarvis</span>
            <span className={status?.rejected.length ? 'font-semibold text-danger' : 'text-done'}>{status?.rejected.length ?? '…'}</span>
          </li>
        </ul>
        {status?.outcome && <p className="mt-3 text-xs text-faint">{OUTCOME_TEXT[status.outcome]}</p>}
        {status?.retryAt && <p className="mt-1 text-xs text-faint">Next automatic try at {fmtTime(status.retryAt)}.</p>}
        <button
          onClick={() => void requestSync({ resetBackoff: true })}
          disabled={!status?.signedIn || status.running}
          className="mt-3 h-10 w-full rounded-[10px] bg-raised text-sm font-semibold disabled:opacity-40"
        >
          {status?.running ? 'Syncing…' : 'Sync now'}
        </button>
        {status && status.rejected.length > 0 && <Rejected entries={status.rejected} />}
      </Card>

      <Card>
        <SectionTitle>Data on this phone</SectionTitle>
        <ul className="flex flex-col gap-2.5 text-sm">
          <li className="flex justify-between gap-4">
            <span className="text-muted">Installed to home screen</span>
            <span className={installed ? 'text-done' : 'text-danger'}>{installed ? 'Yes' : 'No'}</span>
          </li>
          <li className="flex justify-between gap-4">
            <span className="text-muted">Protected from clearing</span>
            <span className={persist === 'persisted' ? 'text-done' : 'text-danger'}>
              {persist === null ? '…' : persist === 'persisted' ? 'Yes' : persist === 'unsupported' ? 'Unsupported' : 'No'}
            </span>
          </li>
        </ul>
        <p className="mt-3 text-xs leading-relaxed text-faint">
          Jarvis keeps the master copy. iOS can clear the data of web apps that are rarely opened, so anything not yet
          uploaded is only safe once the warning at the bottom of the screen is gone.
          {!installed && ' In Safari, tap Share → Add to Home Screen: installed apps keep their data far more reliably.'}
        </p>
      </Card>

      <p className="text-center text-[11px] leading-relaxed text-dim">
        Jarvis Gym v{__APP_VERSION__}
        <br />
        Based on SUPER TRACKER by Iago, used with permission.
      </p>
    </Page>
  )
}

function Rejected({ entries }: { entries: OutboxEntry[] }) {
  const names = useLiveQuery(async () => {
    const out = new Map<string, string>()
    for (const e of entries) {
      const item =
        e.type === 'exercise' ? await db.exercises.get(e.id) : e.type === 'template' ? await db.templates.get(e.id) : await db.workouts.get(e.id)
      if (item) out.set(e.key, item.name)
    }
    return out
  }, [entries])
  return (
    <div className="mt-4 border-t border-line pt-3">
      <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-dim">Refused</h3>
      {entries.some((e) => e.reason === 'future_updated_at') && (
        <p className="mb-3 rounded-xl bg-danger/10 px-3.5 py-2.5 text-xs font-semibold text-danger">{rejectionMessage('future_updated_at')}</p>
      )}
      <ul className="flex flex-col gap-2">
        {entries.map((e) => (
          <li key={e.key} className="text-sm">
            <div className="flex items-baseline justify-between gap-3">
              {e.type === 'workout' ? (
                <Link to={`/history/${e.id}`} className="min-w-0 truncate font-semibold">
                  {names?.get(e.key) ?? 'Workout'}
                </Link>
              ) : (
                <span className="min-w-0 truncate font-semibold">{names?.get(e.key) ?? e.type}</span>
              )}
              <span className="shrink-0 text-xs text-dim">{e.type}</span>
            </div>
            <p className="text-xs text-danger">{rejectionMessage(e.reason)}</p>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[11px] leading-relaxed text-dim">
        These stay on this phone. Editing an item queues it again; or try them all again after fixing the cause.
      </p>
      <button
        onClick={async () => {
          await retryRejected()
          void requestSync({ resetBackoff: true })
        }}
        className="mt-3 h-10 w-full rounded-[10px] bg-raised text-sm font-semibold"
      >
        Try again
      </button>
    </div>
  )
}
