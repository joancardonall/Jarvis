import { useEffect, useState } from 'react'
import { APP_BASE, callbackPath, completeSignIn, type SignInResult } from './session'

const FAILURE_TEXT: Record<Exclude<SignInResult, { ok: true }>['failure'], string> = {
  no_pending_sign_in:
    'This sign-in was not started from Jarvis Gym on this device (or it was already used). Open the app and tap “Sign in with Jarvis” again.',
  expired: 'The sign-in took too long. Open the app and try again.',
  malformed: 'The answer from Jarvis was not valid. Open the app and try again.',
  state_mismatch: 'This answer does not belong to the sign-in started on this device, so it was ignored.',
  issuer_mismatch: 'This answer did not come from this Jarvis server, so it was ignored.',
  denied: 'Jarvis did not grant access.',
  exchange_failed: 'Jarvis did not accept the sign-in code. Open the app and try again.',
  network: 'No connection while finishing the sign-in. Open the app and try again.',
}

// The callback runs once per page load, even if React mounts the component twice (StrictMode in development).
let attempt: Promise<SignInResult> | null = null

function finishOnce(): Promise<SignInResult> {
  if (!attempt) {
    const search = window.location.search
    // Take the code out of the address bar and history before doing anything else with it.
    window.history.replaceState(null, '', callbackPath())
    attempt = completeSignIn(search, window.location.origin)
  }
  return attempt
}

/** /gym/callback: finishes the OAuth sign-in and sends the user back into the app. */
export function Callback() {
  const [result, setResult] = useState<SignInResult | null>(null)
  const home = APP_BASE

  useEffect(() => {
    let cancelled = false
    finishOnce().then(
      (r) => {
        if (cancelled) return
        setResult(r)
        if (r.ok) window.location.replace(`${home}#/account`)
      },
      () => !cancelled && setResult({ ok: false, failure: 'exchange_failed' }),
    )
    return () => {
      cancelled = true
    }
  }, [home])

  return (
    <main className="pt-safe mx-auto flex min-h-full max-w-lg flex-col gap-4 px-4">
      <h1 className="pt-2 text-[30px] font-extrabold tracking-tight">{result?.ok === false ? 'Not signed in' : 'Signing in…'}</h1>
      {result?.ok === false && (
        <>
          <p className="text-sm leading-relaxed text-muted">{FAILURE_TEXT[result.failure]}</p>
          {result.serverError && <p className="text-xs text-faint">Reason: {result.serverError}</p>}
        </>
      )}
      {result?.ok && <p className="text-sm text-muted">Signed in. If the app does not open by itself, close this window and return to Jarvis Gym.</p>}
      <a href={home} className="flex h-12 items-center justify-center rounded-2xl bg-accent font-bold text-white">
        Open Jarvis Gym
      </a>
    </main>
  )
}
