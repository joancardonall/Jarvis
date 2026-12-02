import { describe, expect, it } from 'vitest'
import {
  PENDING_SIGN_IN_TTL_MS,
  VERIFIER_PATTERN,
  authorizeUrl,
  codeChallenge,
  isPendingSignIn,
  newPendingSignIn,
  parseCallback,
  randomToken,
} from './pkce'

const ORIGIN = 'https://jarvis.example'
const NOW = Date.UTC(2026, 11, 2, 16, 0)

describe('PKCE and state', () => {
  it('matches the RFC 7636 test vector', async () => {
    expect(await codeChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')
  })

  it('creates 43-character random verifier and state that the server accepts', () => {
    const a = newPendingSignIn(`${ORIGIN}/gym/callback`, NOW)
    const b = newPendingSignIn(`${ORIGIN}/gym/callback`, NOW)
    expect(a.verifier).toMatch(VERIFIER_PATTERN)
    expect(a.state).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(a.state).not.toBe(b.state)
    expect(a.verifier).not.toBe(a.state)
    expect(randomToken()).toHaveLength(43)
    expect(isPendingSignIn(a)).toBe(true)
    expect(isPendingSignIn({ ...a, verifier: 'short' })).toBe(false)
  })

  it('builds the authorization request with S256 and no other client-chosen scope', async () => {
    const pending = newPendingSignIn(`${ORIGIN}/gym/callback`, NOW)
    const url = new URL(await authorizeUrl('client-123456', pending), ORIGIN)
    expect(url.pathname).toBe('/oauth/authorize')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code',
      client_id: 'client-123456',
      redirect_uri: `${ORIGIN}/gym/callback`,
      code_challenge: await codeChallenge(pending.verifier),
      code_challenge_method: 'S256',
      state: pending.state,
    })
  })
})

describe('parseCallback', () => {
  const pending = newPendingSignIn(`${ORIGIN}/gym/callback`, NOW)
  const qs = (params: Record<string, string>) => `?${new URLSearchParams(params).toString()}`
  const good = { code: 'jvs_ac_abcdefghijklmnop', state: pending.state, iss: ORIGIN }

  it('accepts the expected answer', () => {
    expect(parseCallback(qs(good), pending, ORIGIN, NOW + 1000)).toEqual({ ok: true, code: good.code })
  })

  it('refuses without a sign-in started on this device', () => {
    expect(parseCallback(qs(good), null, ORIGIN, NOW)).toMatchObject({ ok: false, failure: 'no_pending_sign_in' })
  })

  it('refuses an expired sign-in', () => {
    expect(parseCallback(qs(good), pending, ORIGIN, NOW + PENDING_SIGN_IN_TTL_MS + 1)).toMatchObject({ ok: false, failure: 'expired' })
  })

  it('refuses a wrong or missing state before looking at anything else', () => {
    expect(parseCallback(qs({ ...good, state: 'x'.repeat(43) }), pending, ORIGIN, NOW)).toMatchObject({ failure: 'state_mismatch' })
    expect(parseCallback(qs({ code: good.code, iss: ORIGIN }), pending, ORIGIN, NOW)).toMatchObject({ failure: 'state_mismatch' })
    expect(parseCallback(qs({ state: 'nope', error: 'access_denied' }), pending, ORIGIN, NOW)).toMatchObject({ failure: 'state_mismatch' })
  })

  it('refuses a different or missing issuer (mix-up protection, RFC 9207)', () => {
    expect(parseCallback(qs({ ...good, iss: 'https://evil.example' }), pending, ORIGIN, NOW)).toMatchObject({ failure: 'issuer_mismatch' })
    expect(parseCallback(qs({ code: good.code, state: pending.state }), pending, ORIGIN, NOW)).toMatchObject({ failure: 'issuer_mismatch' })
  })

  it('refuses duplicated parameters and malformed codes', () => {
    expect(parseCallback(`${qs(good)}&code=other_code_value`, pending, ORIGIN, NOW)).toMatchObject({ failure: 'malformed' })
    expect(parseCallback(qs({ ...good, code: '<script>' }), pending, ORIGIN, NOW)).toMatchObject({ failure: 'malformed' })
    expect(parseCallback(qs({ ...good, code: 'short' }), pending, ORIGIN, NOW)).toMatchObject({ failure: 'malformed' })
    expect(parseCallback(`?${'a'.repeat(5000)}`, pending, ORIGIN, NOW)).toMatchObject({ failure: 'malformed' })
  })

  it('reports a server error code only when it is a plain identifier', () => {
    expect(parseCallback(qs({ state: pending.state, iss: ORIGIN, error: 'access_denied' }), pending, ORIGIN, NOW)).toEqual({
      ok: false, failure: 'denied', serverError: 'access_denied',
    })
    expect(parseCallback(qs({ state: pending.state, iss: ORIGIN, error: '<b>x</b>' }), pending, ORIGIN, NOW)).toMatchObject({ serverError: 'unknown' })
  })
})
