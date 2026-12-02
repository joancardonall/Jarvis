// PKCE (RFC 7636, S256), `state` and strict validation of the OAuth callback parameters. Pure functions, no I/O.

/** A sign-in started on this device and not finished yet. Stored in IndexedDB (meta), used once. */
export interface PendingSignIn {
  state: string
  verifier: string
  redirectUri: string
  createdAt: number
}

/** Same lifetime as the server's consent + GitHub login window. */
export const PENDING_SIGN_IN_TTL_MS = 10 * 60_000

export const VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/
const STATE_PATTERN = /^[A-Za-z0-9_-]{43}$/
// Authorization codes are opaque to the client; only a conservative character set and length are accepted.
const CODE_PATTERN = /^[A-Za-z0-9._~-]{10,512}$/
const ERROR_PATTERN = /^[a-z_]{1,64}$/

export function base64url(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** 32 random bytes as base64url: 43 characters, 256 bits. Used for both the verifier and the state. */
export function randomToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)))
}

export async function codeChallenge(verifier: string): Promise<string> {
  if (!VERIFIER_PATTERN.test(verifier)) throw new Error('invalid_verifier')
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return base64url(new Uint8Array(digest))
}

export function newPendingSignIn(redirectUri: string, now = Date.now()): PendingSignIn {
  return { state: randomToken(), verifier: randomToken(), redirectUri, createdAt: now }
}

export function isPendingSignIn(v: unknown): v is PendingSignIn {
  if (typeof v !== 'object' || v === null) return false
  const p = v as Record<string, unknown>
  return typeof p.state === 'string' && STATE_PATTERN.test(p.state) &&
    typeof p.verifier === 'string' && VERIFIER_PATTERN.test(p.verifier) &&
    typeof p.redirectUri === 'string' && typeof p.createdAt === 'number' && Number.isFinite(p.createdAt)
}

/** Address of the authorization request. Built only from fixed names and URL-encoded values. */
export async function authorizeUrl(clientId: string, pending: PendingSignIn): Promise<string> {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: pending.redirectUri,
    code_challenge: await codeChallenge(pending.verifier),
    code_challenge_method: 'S256',
    state: pending.state,
  })
  return `/oauth/authorize?${params.toString()}`
}

export type CallbackFailure =
  | 'no_pending_sign_in'
  | 'expired'
  | 'malformed'
  | 'state_mismatch'
  | 'issuer_mismatch'
  | 'denied'

export type CallbackResult = { ok: true; code: string } | { ok: false; failure: CallbackFailure; serverError?: string }

/**
 * Checks the query string the server sent back to /gym/callback against the sign-in this device started.
 * Order matters: nothing from the URL is trusted before `state` matches the stored one.
 */
export function parseCallback(search: string, pending: PendingSignIn | null, origin: string, now = Date.now()): CallbackResult {
  if (!pending) return { ok: false, failure: 'no_pending_sign_in' }
  if (now - pending.createdAt > PENDING_SIGN_IN_TTL_MS || now < pending.createdAt) return { ok: false, failure: 'expired' }
  if (search.length > 4096) return { ok: false, failure: 'malformed' }
  const params = new URLSearchParams(search)
  for (const name of ['code', 'state', 'iss', 'error']) {
    if (params.getAll(name).length > 1) return { ok: false, failure: 'malformed' }
  }
  const state = params.get('state')
  if (state === null || state !== pending.state) return { ok: false, failure: 'state_mismatch' }
  // RFC 9207: the server always names itself; it must be this very origin (mix-up attack protection).
  if (params.get('iss') !== origin) return { ok: false, failure: 'issuer_mismatch' }
  const error = params.get('error')
  if (error !== null) return { ok: false, failure: 'denied', serverError: ERROR_PATTERN.test(error) ? error : 'unknown' }
  const code = params.get('code')
  if (code === null || !CODE_PATTERN.test(code)) return { ok: false, failure: 'malformed' }
  return { ok: true, code }
}
