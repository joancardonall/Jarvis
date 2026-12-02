import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../db/db'
import { META_OAUTH_CLIENT, META_OAUTH_PENDING, META_OAUTH_TOKENS } from '../db/schema'
import { createFakeServer, type FakeServer } from '../test/fakeServer'
import {
  NetworkError,
  SignedOutError,
  authorizedFetch,
  beginSignIn,
  completeSignIn,
  ensureClient,
  loadTokens,
  refreshTokens,
  signOut,
} from './session'

const ORIGIN = 'https://jarvis.example'
const REDIRECT = `${ORIGIN}/gym/callback`
let server: FakeServer
let refreshCalls: URLSearchParams[]
let currentRefresh: string
let generation: number

/** Token endpoint that behaves like src/oauth.js: rotation on every use, revocation on reuse. */
function installTokenEndpoint(delayMs = 20) {
  refreshCalls = []
  generation = 1
  currentRefresh = 'refresh-token-1'
  server.override('POST', '/oauth/token', async ({ body }) => {
    const form = new URLSearchParams(body)
    if (form.get('grant_type') === 'refresh_token') {
      refreshCalls.push(form)
      await new Promise((r) => setTimeout(r, delayMs))
      if (form.get('refresh_token') !== currentRefresh) {
        currentRefresh = 'revoked'
        return Response.json({ error: 'invalid_grant' }, { status: 400 })
      }
      generation++
      currentRefresh = `refresh-token-${generation}`
      server.accessTokens.clear()
      server.accessTokens.add(`access-token-${generation}`)
      return Response.json({ access_token: `access-token-${generation}`, token_type: 'Bearer', expires_in: 3600, refresh_token: currentRefresh, scope: 'offline_access' })
    }
    if (form.get('grant_type') === 'authorization_code') {
      return Response.json({ access_token: 'access-token-1', token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-token-1', scope: 'offline_access' })
    }
    return Response.json({ error: 'unsupported_grant_type' }, { status: 400 })
  })
}

async function signedIn(expiresInMs = 3600_000) {
  await db.meta.put({ key: META_OAUTH_CLIENT, value: { clientId: 'client-abcdef123456', redirectUri: REDIRECT } })
  await db.meta.put({ key: META_OAUTH_TOKENS, value: { accessToken: 'access-token-1', refreshToken: 'refresh-token-1', expiresAt: Date.now() + expiresInMs } })
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()))
  server = createFakeServer()
  server.override('POST', '/oauth/register', async ({ body }) => {
    const parsed = JSON.parse(body)
    return Response.json({ client_id: 'client-abcdef123456', redirect_uris: parsed.redirect_uris }, { status: 201 })
  })
  installTokenEndpoint()
  vi.stubGlobal('fetch', server.fetch)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('client registration and sign-in', () => {
  it('registers once, with the single exact redirect address', async () => {
    await ensureClient(ORIGIN)
    await ensureClient(ORIGIN)
    const registrations = server.requests.filter((r) => r.path === '/oauth/register')
    expect(registrations).toHaveLength(1)
    expect(JSON.parse(registrations[0].body)).toEqual({ redirect_uris: [REDIRECT], client_name: 'Jarvis Gym' })
  })

  it('completes the code flow with the stored verifier and consumes the pending sign-in', async () => {
    const url = new URL(await beginSignIn(ORIGIN), ORIGIN)
    const state = url.searchParams.get('state')!
    const pending = (await db.meta.get(META_OAUTH_PENDING))!.value as { verifier: string }
    const result = await completeSignIn(`?code=jvs_ac_synthetic_code_1&state=${state}&iss=${encodeURIComponent(ORIGIN)}`, ORIGIN)
    expect(result).toEqual({ ok: true })
    const exchange = server.requests.find((r) => r.path === '/oauth/token')!
    expect(Object.fromEntries(new URLSearchParams(exchange.body))).toEqual({
      grant_type: 'authorization_code',
      code: 'jvs_ac_synthetic_code_1',
      code_verifier: pending.verifier,
      client_id: 'client-abcdef123456',
      redirect_uri: REDIRECT,
    })
    expect(await loadTokens()).toMatchObject({ accessToken: 'access-token-1', refreshToken: 'refresh-token-1' })
    expect(await db.meta.get(META_OAUTH_PENDING)).toBeUndefined()
    // Replaying the same callback fails: the pending sign-in was used.
    expect(await completeSignIn(`?code=jvs_ac_synthetic_code_1&state=${state}&iss=${encodeURIComponent(ORIGIN)}`, ORIGIN)).toMatchObject({
      ok: false, failure: 'no_pending_sign_in',
    })
  })

  it('never calls the token endpoint when the state does not match', async () => {
    await beginSignIn(ORIGIN)
    const result = await completeSignIn(`?code=jvs_ac_synthetic_code_1&state=${'a'.repeat(43)}&iss=${encodeURIComponent(ORIGIN)}`, ORIGIN)
    expect(result).toMatchObject({ ok: false, failure: 'state_mismatch' })
    expect(server.requests.some((r) => r.path === '/oauth/token')).toBe(false)
    expect(await db.meta.get(META_OAUTH_PENDING)).toBeUndefined()
  })

  it('never puts tokens in a URL', async () => {
    await signedIn(-1)
    await authorizedFetch('/api/v1/gym/changes')
    for (const r of server.requests) expect(r.path).not.toMatch(/token-\d/)
    expect(server.requests.at(-1)!.auth).toBe('Bearer access-token-2')
  })
})

describe('refresh', () => {
  it('is single-flight within a page: parallel calls share one refresh', async () => {
    await signedIn(-1) // already expired
    const results = await Promise.all([1, 2, 3, 4].map(() => authorizedFetch('/api/v1/gym/changes')))
    expect(results.every((r) => r.status === 200)).toBe(true)
    expect(refreshCalls).toHaveLength(1)
    expect(currentRefresh).toBe('refresh-token-2')
    expect(await loadTokens()).toMatchObject({ accessToken: 'access-token-2', refreshToken: 'refresh-token-2' })
  })

  it('is single-flight across tabs through the Web Locks API', async () => {
    await signedIn(-1)
    // A second copy of the module = another tab: separate memory, same IndexedDB and the same lock manager.
    vi.resetModules()
    const otherTab = await import('./session')
    const [a, b] = await Promise.all([refreshTokens('access-token-1'), otherTab.refreshTokens('access-token-1')])
    expect(refreshCalls).toHaveLength(1)
    expect(a).toEqual(b)
    expect(currentRefresh).toBe('refresh-token-2') // not revoked by a reuse
  })

  it('refreshes once on 401 and retries the request once', async () => {
    await signedIn()
    server.accessTokens.clear() // the server no longer accepts access-token-1
    const res = await authorizedFetch('/api/v1/gym/changes')
    expect(res.status).toBe(200)
    expect(refreshCalls).toHaveLength(1)
    expect(server.requests.filter((r) => r.path === '/api/v1/gym/changes').map((r) => r.auth)).toEqual([
      'Bearer access-token-1',
      'Bearer access-token-2',
    ])
  })

  it('signs out when the refresh token is refused, keeping all local data', async () => {
    await signedIn(-1)
    currentRefresh = 'something-else'
    await db.exercises.add({ id: 'e1', name: 'Bench', muscleGroup: 'chest', kind: 'weight_reps', restSeconds: 120, status: 'active', updatedAt: 1 })
    await db.outbox.add({ key: 'exercise:e1', type: 'exercise', id: 'e1', rev: 1, enqueuedAt: 1, state: 'pending' })
    await expect(authorizedFetch('/api/v1/gym/changes')).rejects.toBeInstanceOf(SignedOutError)
    expect(await loadTokens()).toBeNull()
    expect(await db.exercises.count()).toBe(1)
    expect(await db.outbox.count()).toBe(1)
    expect((await db.meta.get(META_OAUTH_CLIENT))?.value).toBeTruthy()
  })

  it('forgets the client registration when the server no longer knows it', async () => {
    await signedIn(-1)
    server.override('POST', '/oauth/token', () => Response.json({ error: 'invalid_client' }, { status: 401 }))
    await expect(authorizedFetch('/api/v1/gym/changes')).rejects.toBeInstanceOf(SignedOutError)
    expect(await db.meta.get(META_OAUTH_CLIENT)).toBeUndefined()
  })

  it('retries a refresh once after a network error (lost answer within the 60 s grace window)', async () => {
    await signedIn(-1)
    server.failNext('/oauth/token', 'network')
    const res = await authorizedFetch('/api/v1/gym/changes')
    expect(res.status).toBe(200)
    expect(refreshCalls).toHaveLength(1) // the first attempt never reached the endpoint
  })

  it('keeps the tokens when the network stays down', async () => {
    await signedIn(-1)
    server.failNext('/oauth/token', 'network', 2)
    await expect(authorizedFetch('/api/v1/gym/changes')).rejects.toBeInstanceOf(NetworkError)
    expect(await loadTokens()).toMatchObject({ refreshToken: 'refresh-token-1' })
  })

  it('sign-out removes only the tokens', async () => {
    await signedIn()
    await db.outbox.add({ key: 'workout:w1', type: 'workout', id: 'w1', rev: 1, enqueuedAt: 1, state: 'pending' })
    await signOut()
    expect(await loadTokens()).toBeNull()
    expect(await db.outbox.count()).toBe(1)
    await expect(authorizedFetch('/api/v1/gym/changes')).rejects.toBeInstanceOf(SignedOutError)
  })
})
