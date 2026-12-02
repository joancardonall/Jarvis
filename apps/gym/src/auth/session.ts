// Sign-in with Jarvis' own OAuth server (the app is a public client, decision G4), token storage and refresh.
//
// Rules this file must keep:
// - Tokens live only in IndexedDB (meta) and in request headers. Never in a URL, never in a log.
// - Refresh is single-flight: the server rotates the refresh token on every use and revokes the whole grant if an
//   old one is reused, so two refreshes in parallel would sign the user out. One in-memory promise per page plus
//   the Web Locks API across tabs/windows of the same origin.
// - Losing the session never touches the workouts or the outbox: the app keeps recording and waits.

import { db } from '../db/db'
import { META_OAUTH_CLIENT, META_OAUTH_PENDING, META_OAUTH_TOKENS } from '../db/schema'
import { authorizeUrl, isPendingSignIn, newPendingSignIn, parseCallback, type CallbackFailure } from './pkce'

export interface Tokens {
  accessToken: string
  refreshToken: string
  /** Epoch ms when the access token expires. */
  expiresAt: number
}

interface OAuthClient {
  clientId: string
  redirectUri: string
}

/** Refresh this long before the access token actually expires (clock skew, slow networks). */
export const EXPIRY_MARGIN_MS = 60_000
const REFRESH_LOCK = 'jarvis-gym-oauth-refresh'
const NETWORK_RETRY_DELAY_MS = 1500
const TOKEN_PATTERN = /^[\x21-\x7e]{10,4096}$/
const CLIENT_ID_PATTERN = /^[\x21-\x7e]{10,4096}$/

export class NetworkError extends Error {
  constructor() {
    super('network')
  }
}
export class SignedOutError extends Error {
  constructor() {
    super('signed_out')
  }
}
/** The server answered, but not with something usable (5xx, unexpected body). Tokens are kept. */
export class ServerError extends Error {
  readonly status: number
  constructor(status: number) {
    super('server')
    this.status = status
  }
}

/** Where the app is served. Must match `base` in vite.config.ts and the Worker's static-assets path. */
export const APP_BASE = '/gym/'
export const callbackPath = () => `${APP_BASE}callback`
export const redirectUriFor = (origin: string) => `${origin}${callbackPath()}`

// Same-origin requests only, no cookies, no caching, no redirects. `referrerPolicy: same-origin` makes the browser
// send our real `Origin` with POSTs (with `no-referrer` it would send `Origin: null`, which the server rejects).
const BASE_INIT: RequestInit = { credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'same-origin' }

async function send(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(path, { ...BASE_INIT, ...init })
  } catch {
    throw new NetworkError()
  }
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json()
  } catch {
    return null
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// ---------- Storage ----------

function isTokens(v: unknown): v is Tokens {
  if (typeof v !== 'object' || v === null) return false
  const t = v as Record<string, unknown>
  return typeof t.accessToken === 'string' && typeof t.refreshToken === 'string' && typeof t.expiresAt === 'number'
}

export async function loadTokens(): Promise<Tokens | null> {
  const value = (await db.meta.get(META_OAUTH_TOKENS))?.value
  return isTokens(value) ? value : null
}

const saveTokens = (tokens: Tokens) => db.meta.put({ key: META_OAUTH_TOKENS, value: tokens })
const clearTokens = () => db.meta.delete(META_OAUTH_TOKENS)

/** Signs out on this device. Workouts, exercises, templates and the outbox stay; uploads wait for the next sign-in. */
export async function signOut(): Promise<void> {
  await db.meta.bulkDelete([META_OAUTH_TOKENS, META_OAUTH_PENDING])
}

/** Validates a token endpoint success body (RFC 6749 §5.1). */
export function parseTokenResponse(body: unknown, now: number): Tokens | null {
  if (typeof body !== 'object' || body === null) return null
  const b = body as Record<string, unknown>
  if (typeof b.access_token !== 'string' || !TOKEN_PATTERN.test(b.access_token)) return null
  if (typeof b.refresh_token !== 'string' || !TOKEN_PATTERN.test(b.refresh_token)) return null
  if (typeof b.token_type !== 'string' || b.token_type.toLowerCase() !== 'bearer') return null
  const expiresIn = typeof b.expires_in === 'number' && Number.isFinite(b.expires_in) && b.expires_in > 0
    ? Math.min(b.expires_in, 86_400) : 3600
  return { accessToken: b.access_token, refreshToken: b.refresh_token, expiresAt: now + expiresIn * 1000 }
}

// ---------- Client registration ----------

async function loadClient(redirectUri: string): Promise<OAuthClient | null> {
  const value = (await db.meta.get(META_OAUTH_CLIENT))?.value as Partial<OAuthClient> | undefined
  return value && typeof value.clientId === 'string' && value.redirectUri === redirectUri ? (value as OAuthClient) : null
}

/** Dynamic client registration (RFC 7591), done once per installation, with our single exact redirect address. */
export async function ensureClient(origin: string): Promise<OAuthClient> {
  const redirectUri = redirectUriFor(origin)
  const existing = await loadClient(redirectUri)
  if (existing) return existing
  const res = await send('/oauth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ redirect_uris: [redirectUri], client_name: 'Jarvis Gym' }),
  })
  const body = (await readJson(res)) as Record<string, unknown> | null
  const clientId = body?.client_id
  if (res.status !== 201 || typeof clientId !== 'string' || !CLIENT_ID_PATTERN.test(clientId)) throw new ServerError(res.status)
  const client = { clientId, redirectUri }
  await db.meta.put({ key: META_OAUTH_CLIENT, value: client })
  return client
}

// ---------- Authorization code flow ----------

/**
 * Prepares a sign-in and returns the address to open. The PKCE verifier and the state are stored in IndexedDB
 * (not sessionStorage) so that they survive the trip through the server pages and GitHub, including on iOS when
 * the home-screen app hands those pages to its in-app browser.
 */
export async function beginSignIn(origin: string, now = Date.now()): Promise<string> {
  const client = await ensureClient(origin)
  const pending = newPendingSignIn(client.redirectUri, now)
  await db.meta.put({ key: META_OAUTH_PENDING, value: pending })
  return authorizeUrl(client.clientId, pending)
}

export type SignInResult = { ok: true } | { ok: false; failure: CallbackFailure | 'exchange_failed' | 'network'; serverError?: string }

/** Handles /gym/callback. The pending sign-in is consumed before anything else, so a code can only be tried once. */
export async function completeSignIn(search: string, origin: string, now = Date.now()): Promise<SignInResult> {
  const stored = (await db.meta.get(META_OAUTH_PENDING))?.value
  await db.meta.delete(META_OAUTH_PENDING)
  const pending = isPendingSignIn(stored) && stored.redirectUri === redirectUriFor(origin) ? stored : null
  const parsed = parseCallback(search, pending, origin, now)
  if (!parsed.ok) return { ok: false, failure: parsed.failure, serverError: parsed.serverError }
  const client = await loadClient(redirectUriFor(origin))
  if (!client || !pending) return { ok: false, failure: 'no_pending_sign_in' }
  let res: Response
  try {
    res = await send('/oauth/token', {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: parsed.code,
        code_verifier: pending.verifier,
        client_id: client.clientId,
        redirect_uri: pending.redirectUri,
      }),
    })
  } catch {
    return { ok: false, failure: 'network' }
  }
  const tokens = res.ok ? parseTokenResponse(await readJson(res), Date.now()) : null
  if (!tokens) return { ok: false, failure: 'exchange_failed' }
  await saveTokens(tokens)
  return { ok: true }
}

// ---------- Refresh (single-flight) ----------

type LockManagerLike = { request: <T>(name: string, options: { mode: 'exclusive' }, callback: () => Promise<T>) => Promise<T> }

/** Runs `fn` while holding a lock shared by every tab and window of this origin, when the browser supports it. */
async function withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as (Navigator & { locks?: LockManagerLike }) | undefined)?.locks
  return locks?.request ? locks.request(name, { mode: 'exclusive' }, fn) : fn()
}

let inflight: Promise<Tokens | null> | null = null

/**
 * Gets new tokens because `staleAccess` was rejected or has expired. Returns null when the session is over (the
 * user must sign in again; the tokens are removed, nothing else). Throws NetworkError/ServerError when it could not
 * find out: the tokens are kept and a later attempt can still succeed.
 */
export function refreshTokens(staleAccess: string): Promise<Tokens | null> {
  inflight ??= withLock(REFRESH_LOCK, () => runRefresh(staleAccess)).finally(() => {
    inflight = null
  })
  return inflight
}

async function runRefresh(staleAccess: string): Promise<Tokens | null> {
  const current = await loadTokens()
  if (!current) return null
  // While we waited for the lock another tab may already have rotated the tokens: use theirs.
  if (current.accessToken !== staleAccess) return current
  const clientValue = (await db.meta.get(META_OAUTH_CLIENT))?.value as Partial<OAuthClient> | undefined
  if (typeof clientValue?.clientId !== 'string') {
    await clearTokens()
    return null
  }
  const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: current.refreshToken, client_id: clientValue.clientId })
  let res: Response
  try {
    res = await send('/oauth/token', { method: 'POST', body })
  } catch {
    // The request may have reached the server and only the answer was lost. The server accepts the same refresh
    // token once more for 60 s, so one quick retry is safe; after that we stop and keep the tokens.
    await sleep(NETWORK_RETRY_DELAY_MS)
    res = await send('/oauth/token', { method: 'POST', body })
  }
  if (res.ok) {
    const tokens = parseTokenResponse(await readJson(res), Date.now())
    if (!tokens) throw new ServerError(res.status)
    await saveTokens(tokens)
    return tokens
  }
  const error = ((await readJson(res)) as Record<string, unknown> | null)?.error
  if (error === 'invalid_client') {
    // The registration is no longer valid (e.g. the server rotated its signing key): register again next time.
    await db.meta.bulkDelete([META_OAUTH_TOKENS, META_OAUTH_CLIENT])
    return null
  }
  if (res.status === 400 || res.status === 401) {
    await clearTokens()
    return null
  }
  throw new ServerError(res.status)
}

/** A valid access token, refreshed first if it is about to expire. Throws SignedOutError when there is none. */
export async function getAccessToken(now = Date.now()): Promise<string> {
  const tokens = await loadTokens()
  if (!tokens) throw new SignedOutError()
  if (tokens.expiresAt - EXPIRY_MARGIN_MS > now) return tokens.accessToken
  const fresh = await refreshTokens(tokens.accessToken)
  if (!fresh) throw new SignedOutError()
  return fresh.accessToken
}

/**
 * Same-origin API call with the access token. On 401 it refreshes once and retries once. Throws SignedOutError if
 * the session is over and NetworkError when offline; any other status is returned to the caller.
 */
export async function authorizedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const call = (token: string) => {
    const headers = new Headers(init.headers)
    headers.set('Authorization', `Bearer ${token}`)
    return send(path, { ...init, headers })
  }
  const token = await getAccessToken()
  const res = await call(token)
  if (res.status !== 401) return res
  const fresh = await refreshTokens(token)
  if (!fresh) throw new SignedOutError()
  return call(fresh.accessToken)
}
