// End-to-end contract test: the REAL app code (auth/session, sync engine, outbox, wire mappers, gym domain
// functions, IndexedDB through fake-indexeddb) against the REAL Worker (`createApp` from the repository's
// src/index.js) with the in-memory repositories of the root tests. No network, no database, synthetic data only.
//
// The app's `fetch` is routed to `app.fetch`, adding only what a browser adds on a same-origin page (the Origin
// header on non-GET requests, Content-Type of URL-encoded bodies). The browser pages of the login (consent,
// approve, GitHub, callback) are driven exactly like tests/oauth.test.js does, with the simulated GitHub.
//
// Needs the root dependencies (`npm ci` at the repository root).

import 'fake-indexeddb/auto'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { authorizedFetch, beginSignIn, completeSignIn, loadTokens, signOut } from '../auth/session'
import { db } from '../db/db'
import { META_OAUTH_TOKENS, META_SYNC_CURSOR, type Exercise, type Workout, type WorkoutSet } from '../db/schema'
import { archiveTemplate, createExercise, saveTemplate, updateExercise } from '../gym/catalog'
import {
  addSet,
  cancelWorkout,
  discardWorkout,
  finishWorkout,
  removeSet,
  startWorkout,
  toggleSet,
  updateSet,
  updateWorkoutInfo,
} from '../gym/workouts'
import { flushOutbox, pullChanges, requestSync, resetSyncEngine } from '../sync/engine'
import { enqueue } from '../sync/outbox'
import { MAX_NAME_LENGTH, MAX_NOTES_LENGTH, MAX_SETS_PER_WORKOUT, workoutToWire } from '../sync/wire'

// The Worker side is loaded after this check, so a missing root install fails with a clear message instead of
// an obscure module-resolution error (static imports would be resolved before any code runs).
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
if (!existsSync(`${ROOT}node_modules/zod`) || !existsSync(`${ROOT}node_modules/@modelcontextprotocol/sdk`)) {
  throw new Error(`The Worker contract test imports the Jarvis Worker: run "npm ci" in ${ROOT} first.`)
}
const { createApp } = await import('../../../../src/index.js')
const { fakeGithub, oauthEnv, ownerA } = await import('../../../../tests/helpers.js')
const { memoryRepository } = await import('../../../../tests/memory-repository.js')

const ORIGIN = 'https://jarvis.example'
const HOUR = 3_600_000

type Logged = { method: string; path: string; status: number; origin: string | null; auth: boolean }

// One server for the whole file, like one Jarvis deployment. Each test still starts from a clean phone.
let repository: ReturnType<typeof memoryRepository>
let app: ReturnType<typeof createApp>
let env: Record<string, string>
let clockOffset = 0
let log: Logged[] = []

/** What the browser does with `fetch` on a page of ORIGIN. */
async function browserFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const url = new URL(String(input), `${ORIGIN}/gym/`)
  if (url.origin !== ORIGIN) throw new TypeError(`the app tried a cross-origin request: ${url.origin}`)
  const method = (init.method ?? 'GET').toUpperCase()
  const headers = new Headers(init.headers)
  // Fetch standard: same-origin GET/HEAD carry no Origin; other methods do. With `no-referrer` it is "null".
  if (method !== 'GET' && method !== 'HEAD') headers.set('Origin', init.referrerPolicy === 'no-referrer' ? 'null' : ORIGIN)
  if (init.credentials !== 'omit') throw new Error('the app must never send cookies to the API')
  let body = init.body ?? undefined
  if (body instanceof URLSearchParams) {
    headers.set('Content-Type', 'application/x-www-form-urlencoded;charset=UTF-8')
    body = body.toString()
  }
  const response = await app.fetch(new Request(url, { method, headers, body: body as BodyInit | undefined }), env)
  log.push({ method, path: url.pathname, status: response.status, origin: headers.get('Origin'), auth: headers.has('Authorization') })
  if (init.redirect === 'error' && response.status >= 300 && response.status < 400) throw new TypeError('redirect refused')
  return response
}

// ---- The browser pages of the login (top-level navigations: cookies, no fetch) ----

const cookieOf = (response: Response, name: string) =>
  response.headers.getSetCookie().find((cookie) => cookie.startsWith(`${name}=`))?.split(';')[0]

async function navigate(path: string, init: RequestInit = {}) {
  return app.fetch(new Request(new URL(path, ORIGIN), init), env)
}

/** Full sign-in as the user does it: app → consent page → approve → GitHub (simulated) → /gym/callback → app. */
async function signIn(): Promise<{ consentHtml: string; callback: URL }> {
  const authorize = await beginSignIn(ORIGIN)
  // Fetch Metadata a browser sends on these top-level navigations (the server refuses fetch-style requests here).
  const nav = (site: string) => ({ 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Site': site })
  const consent = await navigate(authorize, { headers: nav('same-origin') })
  expect(consent.status).toBe(200)
  const consentHtml = await consent.text()
  const sealed = /name="request" value="([^"]+)"/.exec(consentHtml)?.[1]
  const csrf = cookieOf(consent, '__Host-jarvis_csrf')
  expect(sealed && csrf).toBeTruthy()
  const approved = await navigate('/oauth/authorize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: ORIGIN, Cookie: csrf!, ...nav('same-origin') },
    body: new URLSearchParams({ request: sealed!, confirmed: 'yes' }).toString(),
  })
  expect(approved.status).toBe(303)
  const github = new URL(approved.headers.get('Location')!)
  expect(github.origin).toBe('https://github.com')
  const login = cookieOf(approved, '__Host-jarvis_login')!
  const back = await navigate(`/oauth/callback?code=github-code&state=${github.searchParams.get('state')}`, { headers: { Cookie: login, ...nav('cross-site') } })
  expect(back.status).toBe(302)
  const callback = new URL(back.headers.get('Location')!)
  const result = await completeSignIn(callback.search, ORIGIN)
  expect(result).toEqual({ ok: true })
  return { consentHtml, callback }
}

/** A new phone: empty IndexedDB, no client registration, no tokens. */
async function freshDevice() {
  await Promise.all(db.tables.map((table) => table.clear()))
  resetSyncEngine()
}

const tokens = async () => (await loadTokens())!
const apiCall = async (path: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers)
  headers.set('Authorization', `Bearer ${(await tokens()).accessToken}`)
  return browserFetch(path, { credentials: 'omit', ...init, headers })
}
const tokenRequests = () => log.filter((entry) => entry.path === '/oauth/token')
const serverSet = (id: string) => repository.gymRows.sets.find((row: { id: string }) => row.id === id)
const serverWorkout = (id: string) => repository.gymRows.workouts.find((row: { id: string }) => row.id === id)

/** Records a finished workout through the app's own functions, the way the screens do. */
async function recordWorkout(templateId: string, values: { weight: number; reps: number }[]) {
  const template = (await db.templates.get(templateId))!
  const workoutId = await startWorkout(template)
  const sets = (await db.sets.where('workoutId').equals(workoutId).toArray()).sort(
    (a, b) => a.exerciseOrder - b.exerciseOrder || a.setNumber - b.setNumber,
  )
  for (const [i, set] of sets.entries()) {
    const value = values[i % values.length]
    await updateSet(set.id, { weight: value.weight, reps: value.reps })
    expect(await toggleSet(set.id)).toBe(true)
  }
  expect(await finishWorkout(workoutId)).toBe('saved')
  return workoutId
}

/** Device data in a comparable form (local shapes, sorted). */
async function snapshot() {
  const byId = <T extends { id: string }>(list: T[]) => [...list].sort((a, b) => a.id.localeCompare(b.id))
  const strip = (s: WorkoutSet) => ({ ...s, done: true })
  return {
    exercises: byId(await db.exercises.toArray()),
    templates: byId(await db.templates.toArray()),
    workouts: byId((await db.workouts.toArray()).filter((w) => w.status !== 'active')),
    sets: byId((await db.sets.toArray()).map(strip)),
  }
}

beforeAll(() => {
  vi.stubGlobal('fetch', browserFetch)
})
afterAll(() => {
  vi.unstubAllGlobals()
})

beforeEach(async () => {
  repository = memoryRepository()
  const github = fakeGithub()
  clockOffset = 0
  log = []
  // Only what the OAuth flow needs: no development token, so every credential below is an OAuth token.
  env = { DEV_OWNER_ID: ownerA, ...oauthEnv }
  app = createApp(() => repository, { fetchUpstream: github.fetchUpstream, clock: () => Date.now() + clockOffset })
  await freshDevice()
})

describe('sign-in: the app against the real OAuth server', () => {
  it('registers with <origin>/gym/callback, runs PKCE through consent and GitHub, and gets a gym-only token', async () => {
    const { consentHtml, callback } = await signIn()

    // Registration: one exact redirect, sent from the app's own origin, answered 201.
    const register = log.find((entry) => entry.path === '/oauth/register')!
    expect(register).toMatchObject({ method: 'POST', status: 201, origin: ORIGIN })
    // The consent page names the gym app and the limited access.
    expect(consentHtml).toContain('app de gimnàs')
    expect(consentHtml).toContain('Accés limitat')
    // The callback the server builds is exactly what the app validates: its own address, state and iss.
    expect(`${callback.origin}${callback.pathname}`).toBe(`${ORIGIN}/gym/callback`)
    expect(callback.searchParams.get('iss')).toBe(ORIGIN)
    expect(callback.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/)
    // The exchange: same origin, form body, 200.
    expect(tokenRequests()).toEqual([expect.objectContaining({ method: 'POST', status: 200, origin: ORIGIN })])
    // The server marked the connection as gym-only from the verified redirect.
    expect(repository.grants).toHaveLength(1)
    expect(repository.grants[0]).toMatchObject({ audience: 'gym', redirect_uri: `${ORIGIN}/gym/callback` })

    // The token only opens the gym routes.
    expect((await apiCall('/api/v1/gym/changes')).status).toBe(200)
    // From the app's page, /mcp is already refused by the Origin rule; a stolen token used from anywhere else
    // (no Origin) is refused by the audience rule.
    const mcpRequest = { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }
    const fromPage = await apiCall('/mcp', mcpRequest)
    expect(fromPage.status).toBe(403)
    expect(await fromPage.json()).toEqual({ error: 'origin_forbidden' })
    const stolen = await navigate('/mcp', { ...mcpRequest, headers: { ...mcpRequest.headers, Authorization: `Bearer ${(await tokens()).accessToken}` } })
    expect(stolen.status).toBe(403)
    expect(await stolen.json()).toEqual({ error: 'insufficient_scope' })
    expect((await apiCall('/api/v1/projects')).status).toBe(403)
    expect((await apiCall('/api/v1/export')).status).toBe(403)
    // A 403 is final: the app never tries to refresh on it.
    log = []
    const forbidden = await authorizedFetch('/api/v1/projects')
    expect(forbidden.status).toBe(403)
    expect(tokenRequests()).toHaveLength(0)
  })

  it('a callback that does not belong to this sign-in is refused before any exchange', async () => {
    await beginSignIn(ORIGIN)
    const forged = new URLSearchParams({ code: 'jvs_ac_forged_code_value', state: 'A'.repeat(43), iss: ORIGIN })
    expect(await completeSignIn(`?${forged}`, ORIGIN)).toEqual({ ok: false, failure: 'state_mismatch' })
    expect(tokenRequests()).toHaveLength(0)
  })

  it('refreshes an expired access token once, rotates it, and the server accepts the new one', async () => {
    await signIn()
    const before = await tokens()
    // One hour and a bit later on the server: the access token has expired, the refresh token has not. The app's
    // own clock still believes the token is valid, so it learns it from the 401.
    clockOffset = HOUR + 5 * 60_000
    log = []
    const res = await authorizedFetch('/api/v1/gym/changes')
    expect(res.status).toBe(200)
    expect(log.map((entry) => `${entry.method} ${entry.path} ${entry.status}`)).toEqual([
      'GET /api/v1/gym/changes 401',
      'POST /oauth/token 200',
      'GET /api/v1/gym/changes 200',
    ])
    const after = await tokens()
    expect(after.accessToken).not.toBe(before.accessToken)
    expect(after.refreshToken).not.toBe(before.refreshToken)
    // Still gym-only after the refresh (the audience is kept by the server).
    expect((await apiCall('/api/v1/projects')).status).toBe(403)
  })

  it('single-flight refresh: many parallel 401s cause ONE refresh, so the reuse detection never fires', async () => {
    await signIn()
    clockOffset = HOUR + 5 * 60_000
    log = []
    const results = await Promise.all(Array.from({ length: 5 }, () => authorizedFetch('/api/v1/gym/changes')))
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200])
    expect(tokenRequests()).toHaveLength(1)
    expect(repository.grants[0].revoked_at).toBeNull()

    // Control: what the server does with a refresh token used again after the retry window. It is the real
    // reuse detection, so the grant is revoked and the app ends up signed out, keeping its data.
    const old = await tokens()
    const rotated = await browserFetch('/oauth/token', {
      method: 'POST', credentials: 'omit',
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: old.refreshToken, client_id: (await db.meta.get('oauthClient'))!.value!.clientId as string }),
    })
    expect(rotated.status).toBe(200) // a stolen copy rotates once…
    clockOffset += 2 * 60_000
    const replay = await browserFetch('/oauth/token', {
      method: 'POST', credentials: 'omit',
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: old.refreshToken, client_id: (await db.meta.get('oauthClient'))!.value!.clientId as string }),
    })
    expect(replay.status).toBe(400)
    expect(await replay.json()).toEqual({ error: 'invalid_grant' })
    expect(repository.grants[0].revoked_at).not.toBeNull()
    const exerciseId = await createExercise('Synthetic Row')
    expect(await requestSync()).toBe('signed_out')
    expect(await loadTokens()).toBeNull()
    expect(await db.exercises.get(exerciseId)).toBeDefined()
    expect(await db.outbox.count()).toBe(1)
  })
})

describe('sync: the app engine against the real gym API', () => {
  it('pushes, re-pushes idempotently, edits with LWW, and a second phone ends with identical data', async () => {
    await signIn()
    // Catalogue: more exercises than one page of changes (200) and more than one request can carry (200).
    const bench = await createExercise('Bench Press (Barbell)')
    const squat = await createExercise('Squat (Barbell)')
    for (let i = 0; i < 230; i++) await createExercise(`Synthetic Exercise ${String(i).padStart(3, '0')}`)
    await updateExercise(squat, { secondaryMuscles: [], restSeconds: 300 })
    const push = await saveTemplate({ name: 'Push', exercises: [{ exerciseId: bench, sets: 3 }, { exerciseId: squat, sets: 2, restSeconds: 90 }] })
    const legs = await saveTemplate({ name: 'Legs', folder: 'Block A', exercises: [{ exerciseId: squat, sets: 1 }] })
    await archiveTemplate(legs)
    const workoutId = await recordWorkout(push, [{ weight: 80, reps: 10 }, { weight: 82.5, reps: 8 }])

    expect(await requestSync()).toBe('ok')
    expect(await db.outbox.count()).toBe(0)
    const pushes = log.filter((entry) => entry.path === '/api/v1/gym/sync')
    expect(pushes.length).toBe(2) // 232 exercises do not fit in one request of 200
    expect(pushes.every((entry) => entry.status === 200 && entry.origin === ORIGIN)).toBe(true)
    expect(log.filter((entry) => entry.path === '/api/v1/gym/changes').every((entry) => entry.origin === null)).toBe(true)
    expect(repository.gymRows.exercises).toHaveLength(232)
    expect(serverWorkout(workoutId)).toMatchObject({ status: 'done', template_id: push })
    expect(repository.gymRows.sets.filter((row: { workout_id: string }) => row.workout_id === workoutId)).toHaveLength(5)

    // Idempotent re-push: the same items again are all `stale` and change nothing on the server.
    const rowsBefore = structuredClone(repository.gymRows)
    for (const exercise of await db.exercises.toArray()) await db.transaction('rw', db.outbox, () => enqueue('exercise', exercise.id))
    await db.transaction('rw', db.outbox, () => enqueue('template', push))
    await db.transaction('rw', db.outbox, () => enqueue('workout', workoutId))
    log = []
    expect(await flushOutbox()).toBe('ok')
    expect(await db.outbox.count()).toBe(0)
    expect(structuredClone(repository.gymRows)).toEqual(rowsBefore)

    // Edit of a finished workout: one set removed → the server keeps it as discarded; a set added later counts.
    const sets = (await db.sets.where('workoutId').equals(workoutId).toArray()).sort((a, b) => a.exerciseOrder - b.exerciseOrder || a.setNumber - b.setNumber)
    await removeSet(sets[1].id)
    await addSet(workoutId, 1, squat)
    const added = (await db.sets.where('workoutId').equals(workoutId).toArray()).find((s) => !sets.some((old) => old.id === s.id))!
    await updateSet(added.id, { weight: 100, reps: 5 })
    await updateWorkoutInfo(workoutId, { notes: 'Synthetic note' })
    expect(await requestSync()).toBe('ok')
    expect(serverSet(sets[1].id)).toMatchObject({ status: 'discarded' })
    expect(serverSet(added.id)).toMatchObject({ status: 'active', weight_kg: 100, reps: 5 })
    // A set added to a finished workout is a done set for the server too (completed_at is not null).
    expect(serverSet(added.id).completed_at).not.toBeNull()
    expect(serverWorkout(workoutId).notes).toBe('Synthetic note')

    // LWW between two phones: another phone uploads a newer version; this phone's offline edit is older, so the
    // server answers `stale` and the same sync downloads the newer version.
    const local = (await db.workouts.get(workoutId))!
    const localSets = await db.sets.where('workoutId').equals(workoutId).toArray()
    const newer = { ...workoutToWire(local, localSets)!, name: 'Other phone', updated_at: new Date(Date.now() + 60_000).toISOString() }
    const other = await apiCall('/api/v1/gym/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workouts: [newer] }) })
    expect((await other.json()).accepted.workouts).toEqual([workoutId])
    await updateWorkoutInfo(workoutId, { name: 'Offline edit' }) // updatedAt = now: older than the other phone's
    log = []
    expect(await requestSync()).toBe('ok')
    expect(await db.outbox.count()).toBe(0)
    expect((await db.workouts.get(workoutId))!.name).toBe('Other phone')
    expect(serverWorkout(workoutId).name).toBe('Other phone')

    // A discarded workout reaches the server and the second phone too.
    const otherId = await recordWorkout(push, [{ weight: 60, reps: 12 }])
    expect(await requestSync()).toBe('ok')
    await discardWorkout(otherId)
    expect(await requestSync()).toBe('ok')
    expect(serverWorkout(otherId).status).toBe('discarded')

    const phoneOne = await snapshot()
    expect(phoneOne.exercises).toHaveLength(232)

    // Second phone: empty database, its own sign-in, then everything through GET /changes, page by page.
    await freshDevice()
    log = []
    await signIn()
    expect(await requestSync()).toBe('ok')
    const pages = log.filter((entry) => entry.path === '/api/v1/gym/changes')
    expect(pages.length).toBeGreaterThanOrEqual(2)
    expect(pages.every((entry) => entry.status === 200)).toBe(true)
    expect(await snapshot()).toEqual(phoneOne)

    // Nothing new: the next pull asks with the stored cursor and gets an empty page with has_more false.
    const cursor = (await db.meta.get(META_SYNC_CURSOR))!.value
    log = []
    expect(await pullChanges()).toBe('ok')
    expect(log).toHaveLength(1)
    expect(typeof (await db.meta.get(META_SYNC_CURSOR))!.value).toBe('string')
    expect(cursor).toBeTruthy()

    // A cursor the server does not understand: 422 invalid_cursor, the app restarts and still converges.
    await db.meta.put({ key: META_SYNC_CURSOR, value: 'not-a-server-cursor' })
    log = []
    expect(await pullChanges()).toBe('ok')
    expect(log[0]).toMatchObject({ path: '/api/v1/gym/changes', status: 422 })
    expect(await snapshot()).toEqual(phoneOne)
  })

  it('two phones: a local edit that lost (stale) is replaced by the stored version from `current`, never kept diverged', async () => {
    await signIn()
    const bench = await createExercise('Bench Press (Barbell)')
    const push = await saveTemplate({ name: 'Push', exercises: [{ exerciseId: bench, sets: 3 }] })
    const workoutId = await recordWorkout(push, [{ weight: 80, reps: 10 }])
    expect(await requestSync()).toBe('ok')
    const synced = (await db.workouts.get(workoutId))!
    const syncedSets = await db.sets.where('workoutId').equals(workoutId).toArray()

    // Phone A edits the workout offline (rename and remove a set): it waits in A's outbox.
    await updateWorkoutInfo(workoutId, { name: 'Phone A edit' })
    await removeSet(syncedSets[0].id)
    // Meanwhile phone B uploads a newer version with other changes (keeps only the last set, renamed).
    const keptByB = syncedSets.slice(-1)
    const phoneB = { ...workoutToWire(synced, keptByB)!, name: 'Phone B edit', updated_at: new Date(Date.now() + 60_000).toISOString() }
    const uploadB = await apiCall('/api/v1/gym/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workouts: [phoneB] }) })
    expect((await uploadB.json()).accepted.workouts).toEqual([workoutId])

    // A pulls first: B's version is skipped (A's own edit is still in the outbox) and the cursor moves past it.
    expect(await pullChanges()).toBe('ok')
    expect((await db.workouts.get(workoutId))!.name).toBe('Phone A edit')
    // A pushes: the server answers stale and sends the stored version, which A adopts (B's sets, B's name).
    log = []
    expect(await flushOutbox()).toBe('ok')
    expect(await db.outbox.count()).toBe(0)
    expect((await db.workouts.get(workoutId))!.name).toBe('Phone B edit')
    expect((await db.sets.where('workoutId').equals(workoutId).toArray()).map((s) => s.id)).toEqual(keptByB.map((s) => s.id))
    expect(serverWorkout(workoutId).name).toBe('Phone B edit')
    // Nothing else arrives later, and a third phone that downloads everything sees exactly the same data.
    expect(await pullChanges()).toBe('ok')
    const phoneA = await snapshot()
    await freshDevice()
    await signIn()
    expect(await requestSync()).toBe('ok')
    expect(await snapshot()).toEqual(phoneA)
  })

  it('server rejections surface in the outbox with their reason and are not retried automatically', async () => {
    await signIn()
    const good = await createExercise('Overhead Press (Barbell)')
    // A phone clock days ahead: the server refuses the version instead of letting it win every later edit.
    const future = await createExercise('Synthetic Future Exercise')
    await db.exercises.update(future, { updatedAt: Date.now() + 3 * 24 * HOUR })
    // A workout using that exercise cannot be stored either: the exercise does not exist on the server.
    const template = await saveTemplate({ name: 'Mixed', exercises: [{ exerciseId: good, sets: 1 }, { exerciseId: future, sets: 1 }] })
    const workoutId = await recordWorkout(template, [{ weight: 40, reps: 10 }])
    // An item the app should never produce (blank name) is reported, not silently lost.
    const blank = await createExercise('Synthetic Blank')
    await db.exercises.update(blank, { name: '   ' })

    expect(await requestSync()).toBe('ok')
    const entries = await db.outbox.toArray()
    const reasons = Object.fromEntries(entries.map((entry) => [entry.key, [entry.state, entry.reason]]))
    expect(reasons).toEqual({
      [`exercise:${future}`]: ['rejected', 'future_updated_at'],
      [`exercise:${blank}`]: ['rejected', 'invalid_item'],
      [`template:${template}`]: ['rejected', 'unknown_exercise'],
      [`workout:${workoutId}`]: ['rejected', 'unknown_exercise'],
    })
    // The good exercise was accepted in the same request.
    expect(repository.gymRows.exercises.map((row: { id: string }) => row.id)).toEqual([good])
    log = []
    expect(await requestSync()).toBe('ok')
    expect(log.filter((entry) => entry.path === '/api/v1/gym/sync')).toHaveLength(0)
  })

  it('every value the app can produce at its limits is accepted by the server validation', async () => {
    await signIn()
    // Names and notes at the app's own limits, including characters outside ASCII and outside the BMP.
    const longName = `${'💪'.repeat(10)}${'é'.repeat(MAX_NAME_LENGTH - 20)}`
    expect(longName.length).toBe(MAX_NAME_LENGTH)
    const kinds = ['weight_reps', 'bodyweight_plus', 'reps_only', 'duration'] as const
    const ids: Record<string, string> = {}
    for (const kind of kinds) {
      ids[kind] = await createExercise(`${kind} ${longName}`) // longer than the limit: the app truncates it
      await updateExercise(ids[kind], { kind, restSeconds: 0, secondaryMuscles: kind === 'duration' ? [] : undefined })
    }
    await updateExercise(ids.weight_reps, { status: 'archived', secondaryMuscles: ['triceps', 'shoulders'], restSeconds: 300 })
    const template = await saveTemplate({
      name: longName, folder: longName,
      exercises: kinds.map((kind) => ({ exerciseId: ids[kind], sets: 10, restSeconds: 0 })),
    })

    // A long workout: the maximum number of sets per workout, every set kind, extreme but allowed values.
    const workoutId = await startWorkout((await db.templates.get(template))!)
    await updateWorkoutInfo(workoutId, { name: longName, notes: 'n'.repeat(MAX_NOTES_LENGTH) })
    const blockSets = MAX_SETS_PER_WORKOUT / kinds.length - 10
    for (let order = 0; order < kinds.length; order++) {
      for (let i = 0; i < blockSets; i++) await addSet(workoutId, order, ids[kinds[order]])
    }
    const all = await db.sets.where('workoutId').equals(workoutId).toArray()
    expect(all).toHaveLength(MAX_SETS_PER_WORKOUT)
    const setKinds = ['normal', 'warmup', 'drop', 'failure'] as const
    for (const [i, set] of all.entries()) {
      // Values above the contract range are clamped by the app before they are stored.
      await updateSet(set.id, { weight: i === 0 ? 99999 : 0.25 * (i % 7), reps: i === 1 ? 99999 : i % 13, seconds: i === 2 ? 9999999 : 30, kind: setKinds[i % 4] })
      if (!(await toggleSet(set.id))) {
        await updateSet(set.id, { reps: 1 })
        expect(await toggleSet(set.id)).toBe(true)
      }
    }
    // Updated in the same millisecond-precision instant the server must keep.
    expect(await finishWorkout(workoutId)).toBe('saved')
    const finished = (await db.workouts.get(workoutId))!
    await db.transaction('rw', [db.workouts, db.outbox], async () => {
      await db.workouts.put({ ...finished, updatedAt: finished.updatedAt + 7 }) // never a round second
      await enqueue('workout', workoutId)
    })

    // A workout cancelled while in progress stays on the phone; a discarded finished one is uploaded.
    const cancelled = await startWorkout()
    await cancelWorkout(cancelled)

    expect(await requestSync()).toBe('ok')
    expect(await db.outbox.toArray()).toEqual([])
    expect(serverWorkout(cancelled)).toBeUndefined()
    const stored = serverWorkout(workoutId)
    expect(stored.name).toBe(longName)
    expect(new Date(stored.updated_at).getTime()).toBe(finished.updatedAt + 7)
    const serverSets = repository.gymRows.sets.filter((row: { workout_id: string }) => row.workout_id === workoutId)
    expect(serverSets).toHaveLength(MAX_SETS_PER_WORKOUT)
    expect(Math.max(...serverSets.map((row: { weight_kg: number | null }) => row.weight_kg ?? 0))).toBe(1000)
    expect(Math.max(...serverSets.map((row: { reps: number | null }) => row.reps ?? 0))).toBe(1000)
    expect(Math.max(...serverSets.map((row: { seconds: number | null }) => row.seconds ?? 0))).toBe(86400)
    expect(new Set(serverSets.map((row: { kind: string }) => row.kind))).toEqual(new Set(setKinds))
    expect(serverSets.every((row: { completed_at: unknown }) => row.completed_at !== null)).toBe(true)

    // Round trip of what was stored, on a new phone: same values, same milliseconds.
    // (the cancelled workout never left this phone, by design)
    const before = await snapshot()
    before.workouts = before.workouts.filter((w) => w.id !== cancelled)
    await freshDevice()
    await signIn()
    expect(await requestSync()).toBe('ok')
    expect(await snapshot()).toEqual(before)
  })

  it('a workout finished without a name still uploads (the app names it)', async () => {
    await signIn()
    const exercise = await createExercise('Synthetic Curl')
    const template = await saveTemplate({ name: 'Arms', exercises: [{ exerciseId: exercise, sets: 1 }] })
    const workoutId = await startWorkout((await db.templates.get(template))!)
    await updateWorkoutInfo(workoutId, { name: '   ' }) // the user cleared the title while training
    const [set] = await db.sets.where('workoutId').equals(workoutId).toArray()
    await updateSet(set.id, { weight: 10, reps: 10 })
    await toggleSet(set.id)
    await finishWorkout(workoutId)
    expect(await requestSync()).toBe('ok')
    expect(await db.outbox.count()).toBe(0)
    expect(serverWorkout(workoutId).name).toBe('Workout')
  })

  it('accepts from the server every value its validation allows (sets numbered from 0, negative load, no rest)', async () => {
    // The server-side Hevy importer and the coach tools may write values the app itself never produces.
    await signIn()
    const exerciseId = crypto.randomUUID()
    const workoutId = crypto.randomUUID()
    const at = '2026-11-30T15:46:00.000Z'
    const res = await apiCall('/api/v1/gym/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        exercises: [{ id: exerciseId, name: 'Assisted Dip (Machine)', kind: 'weight_reps', muscle_group: 'chest',
          secondary_muscles: null, rest_seconds: null, status: 'active', updated_at: at }],
        workouts: [{ id: workoutId, name: 'Imported', started_at: at, ended_at: null, template_id: null, notes: null,
          source: 'hevy', external_id: `hevy:${at}`, status: 'done', updated_at: at,
          sets: [{ id: crypto.randomUUID(), exercise_id: exerciseId, exercise_order: 999, set_number: 0, kind: 'normal',
            weight_kg: -20, reps: 8, seconds: null, rpe: 7.5, notes: 'n'.repeat(1000), completed_at: null }] }],
      }),
    })
    expect(res.status).toBe(200)
    expect((await res.json()).accepted.workouts).toEqual([workoutId])
    expect(await pullChanges()).toBe('ok')
    const exercise = (await db.exercises.get(exerciseId)) as Exercise
    expect(exercise).toBeDefined()
    expect(exercise.restSeconds).toBeGreaterThanOrEqual(0)
    const workout = (await db.workouts.get(workoutId)) as Workout
    expect(workout).toMatchObject({ source: 'hevy', externalId: `hevy:${at}`, endedAt: undefined })
    const [set] = await db.sets.where('workoutId').equals(workoutId).toArray()
    expect(set).toMatchObject({ setNumber: 0, exerciseOrder: 999, weight: -20, rpe: 7.5, completedAt: undefined })
  })

  it('signing out keeps every workout and the outbox; the next sign-in uploads them', async () => {
    await signIn()
    const exerciseId = await createExercise('Synthetic Lunge')
    await signOut()
    expect(await db.meta.get(META_OAUTH_TOKENS)).toBeUndefined()
    expect(await requestSync()).toBe('signed_out')
    expect(await db.outbox.count()).toBe(1)
    await signIn()
    expect(await requestSync()).toBe('ok')
    expect(repository.gymRows.exercises.map((row: { id: string }) => row.id)).toEqual([exerciseId])
  })
})
