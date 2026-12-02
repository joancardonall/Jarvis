import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../db/db'
import { META_OAUTH_CLIENT, META_OAUTH_TOKENS, META_SYNC_CURSOR, type Exercise, type Workout, type WorkoutSet } from '../db/schema'
import { createFakeServer, type FakeServer } from '../test/fakeServer'
import { applyChangesPage, backoffDelay, flushOutbox, pullChanges, requestSync, resetSyncEngine } from './engine'
import { enqueue } from './outbox'
import { exerciseToWire, workoutToWire, type WireExercise, type WireWorkout } from './wire'

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const T0 = Date.UTC(2026, 11, 2, 16, 0)
let server: FakeServer

const exercise = (n: number, patch: Partial<Exercise> = {}): Exercise => ({
  id: uuid(n), name: `Exercise ${n}`, muscleGroup: 'chest', kind: 'weight_reps', restSeconds: 120, status: 'active', updatedAt: T0, ...patch,
})
const workout = (n: number, patch: Partial<Workout> = {}): Workout => ({
  id: uuid(n), name: 'Push', startedAt: T0 - 3_600_000, endedAt: T0, source: 'app', status: 'done', updatedAt: T0, ...patch,
})
const set = (n: number, workoutN: number, exerciseN: number, setNumber = 1): WorkoutSet => ({
  id: uuid(n), workoutId: uuid(workoutN), exerciseId: uuid(exerciseN), exerciseOrder: 0, setNumber, kind: 'normal',
  weight: 80, reps: 10, done: true, completedAt: T0 - 600_000,
})

async function addExercise(e: Exercise) {
  await db.transaction('rw', [db.exercises, db.outbox], async () => {
    await db.exercises.put(e)
    await enqueue('exercise', e.id)
  })
}
async function addWorkout(w: Workout, sets: WorkoutSet[]) {
  await db.transaction('rw', [db.workouts, db.sets, db.outbox], async () => {
    await db.workouts.put(w)
    await db.sets.bulkPut(sets)
    await enqueue('workout', w.id)
  })
}
const syncRequests = () => server.requests.filter((r) => r.path === '/api/v1/gym/sync').map((r) => JSON.parse(r.body))

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()))
  resetSyncEngine()
  server = createFakeServer()
  vi.stubGlobal('fetch', server.fetch)
  await db.meta.put({ key: META_OAUTH_CLIENT, value: { clientId: 'client-abcdef123456', redirectUri: 'https://jarvis.example/gym/callback' } })
  await db.meta.put({ key: META_OAUTH_TOKENS, value: { accessToken: 'access-token-1', refreshToken: 'refresh-token-1', expiresAt: Date.now() + 3600_000 } })
})

afterEach(() => {
  resetSyncEngine()
  vi.unstubAllGlobals()
})

describe('flushOutbox', () => {
  it('uploads an exercise with the workout that uses it and empties the outbox on accepted', async () => {
    await addWorkout(workout(10), [set(100, 10, 1)]) // enqueued first on purpose
    await addExercise(exercise(1))
    expect(await flushOutbox()).toBe('ok')
    const bodies = syncRequests()
    expect(bodies).toHaveLength(1)
    expect(bodies[0].exercises.map((e: WireExercise) => e.id)).toEqual([uuid(1)])
    expect(bodies[0].workouts.map((w: WireWorkout) => w.id)).toEqual([uuid(10)])
    expect(server.workouts.has(uuid(10))).toBe(true)
    expect(await db.outbox.count()).toBe(0)
  })

  // A stale answer means the local version lost against a newer one from another device. The response carries the
  // stored version in `current`; the phone must adopt it, not keep its own copy for ever.
  const staleReply = (current: { exercises?: unknown[]; workouts?: unknown[] }, stale: { exercises?: string[]; workouts?: string[] },
    beforeReply?: () => Promise<void>) =>
    server.override('POST', '/api/v1/gym/sync', async () => {
      await beforeReply?.()
      return new Response(JSON.stringify({
        accepted: { exercises: [], templates: [], workouts: [] },
        stale: { exercises: stale.exercises ?? [], templates: [], workouts: stale.workouts ?? [] },
        current: { exercises: current.exercises ?? [], templates: [], workouts: current.workouts ?? [] },
        rejected: [], server_time: new Date(T0).toISOString(),
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })

  it('on stale, applies the server version from `current` (removed sets disappear) and then drops the entry', async () => {
    await addWorkout(workout(10, { name: 'Local edit' }), [set(100, 10, 1), set(101, 10, 1, 2)])
    const serverSets = [set(102, 10, 1, 1)]
    const newer = workoutToWire(workout(10, { name: 'Edited on the other phone', updatedAt: T0 + 1000 }), serverSets)!
    staleReply({ workouts: [newer] }, { workouts: [uuid(10)] })
    expect(await flushOutbox()).toBe('ok')
    expect(await db.outbox.count()).toBe(0)
    expect(await db.workouts.get(uuid(10))).toMatchObject({ name: 'Edited on the other phone', updatedAt: T0 + 1000 })
    expect((await db.sets.where('workoutId').equals(uuid(10)).toArray()).map((s) => s.id)).toEqual([uuid(102)])
  })

  it('on stale, keeps the entry and the newer local edit when the item was edited again during the upload', async () => {
    await addExercise(exercise(1, { name: 'First local edit' }))
    const newer = exerciseToWire(exercise(1, { name: 'Other phone', updatedAt: T0 + 1000 }))
    staleReply({ exercises: [newer] }, { exercises: [uuid(1)] }, async () => {
      // The user edits the exercise again while the request is in flight (new outbox revision).
      await db.transaction('rw', [db.exercises, db.outbox], async () => {
        await db.exercises.put(exercise(1, { name: 'Second local edit', updatedAt: T0 + 2000 }))
        await enqueue('exercise', uuid(1))
      })
    })
    expect(await flushOutbox()).toBe('ok')
    expect(await db.outbox.get(`exercise:${uuid(1)}`)).toMatchObject({ rev: 2, state: 'pending' })
    expect((await db.exercises.get(uuid(1)))!.name).toBe('Second local edit')
  })

  it('on stale without `current` (an older server), drops the entry as before', async () => {
    server.seed('exercise', exerciseToWire(exercise(1, { updatedAt: T0 + 1000 })))
    await addExercise(exercise(1))
    expect(await flushOutbox()).toBe('ok')
    expect(await db.outbox.count()).toBe(0)
    expect(server.exercises.get(uuid(1))!.item.updated_at).toBe(new Date(T0 + 1000).toISOString())
  })

  it('keeps rejected items, marked with the reason, and does not retry them automatically', async () => {
    await addWorkout(workout(10), [set(100, 10, 99)]) // exercise 99 exists nowhere
    expect(await flushOutbox()).toBe('ok')
    expect(await db.outbox.get(`workout:${uuid(10)}`)).toMatchObject({ state: 'rejected', reason: 'unknown_exercise' })
    server.requests.length = 0
    expect(await flushOutbox()).toBe('ok')
    expect(syncRequests()).toHaveLength(0)
    expect(await db.workouts.get(uuid(10))).toBeTruthy()
  })

  it('keeps everything on a network failure and succeeds on the retry', async () => {
    await addExercise(exercise(1))
    server.failNext('/api/v1/gym/sync', 'network')
    expect(await flushOutbox()).toBe('offline')
    expect(await db.outbox.count()).toBe(1)
    expect(await flushOutbox()).toBe('ok')
    expect(await db.outbox.count()).toBe(0)
  })

  it('keeps everything on a server error', async () => {
    await addExercise(exercise(1))
    server.failNext('/api/v1/gym/sync', 503)
    expect(await flushOutbox()).toBe('server_error')
    expect(await db.outbox.toArray()).toMatchObject([{ state: 'pending' }])
  })

  it('stops at the first failed request so a workout never goes before its exercises', async () => {
    for (let i = 1; i <= 201; i++) await addExercise(exercise(i)) // two requests of exercises
    await addWorkout(workout(1000), [set(5000, 1000, 201)])
    server.failNext('/api/v1/gym/sync', 'network') // first request fails
    expect(await flushOutbox()).toBe('offline')
    expect(syncRequests().map((b) => b.workouts)).toEqual([undefined]) // only the failed first request was tried
    server.requests.length = 0
    expect(await flushOutbox()).toBe('ok')
    const bodies = syncRequests()
    expect(bodies.map((b) => [b.exercises?.length ?? 0, b.workouts?.length ?? 0])).toEqual([[200, 0], [1, 1]])
    expect(await db.outbox.count()).toBe(0)
  })

  it('a change made while uploading stays in the outbox (revision check)', async () => {
    await addExercise(exercise(1))
    const realFetch = server.fetch
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      // The user edits the exercise while the request is in flight.
      await addExercise(exercise(1, { name: 'Renamed', updatedAt: T0 + 5000 }))
      return realFetch(input, init)
    })
    expect(await flushOutbox()).toBe('ok')
    expect(await db.outbox.toArray()).toMatchObject([{ key: `exercise:${uuid(1)}`, rev: 2, state: 'pending' }])
  })

  it('marks every item of a request refused as a whole (422 invalid_gym_sync)', async () => {
    await addExercise(exercise(1))
    server.failNext('/api/v1/gym/sync', 422)
    server.override('POST', '/api/v1/gym/sync', () => Response.json({ error: 'invalid_gym_sync' }, { status: 422 }))
    // A 422 without the documented code is an unknown error: retried later, not refused.
    expect(await flushOutbox()).toBe('server_error')
    expect(await db.outbox.toArray()).toMatchObject([{ state: 'pending' }])
    expect(await flushOutbox()).toBe('ok')
    expect(await db.outbox.toArray()).toMatchObject([{ state: 'rejected', reason: 'invalid_gym_sync' }])
  })

  it('refuses locally a workout with more than 300 sets, without sending it', async () => {
    await addExercise(exercise(1))
    await addWorkout(workout(10), Array.from({ length: 301 }, (_, i) => set(1000 + i, 10, 1, i + 1)))
    expect(await flushOutbox()).toBe('ok')
    expect(await db.outbox.get(`workout:${uuid(10)}`)).toMatchObject({ state: 'rejected', reason: 'too_many_sets' })
    expect(syncRequests()[0].workouts).toBeUndefined()
  })

  it('refreshes the token on 401 and retries', async () => {
    await addExercise(exercise(1))
    server.accessTokens.clear()
    server.override('POST', '/oauth/token', () => {
      server.accessTokens.add('access-token-2')
      return Response.json({ access_token: 'access-token-2', token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-token-2' })
    })
    expect(await flushOutbox()).toBe('ok')
    expect(await db.outbox.count()).toBe(0)
  })

  it('waits signed out when the refresh fails, keeping the outbox', async () => {
    await addExercise(exercise(1))
    server.accessTokens.clear()
    server.override('POST', '/oauth/token', () => Response.json({ error: 'invalid_grant' }, { status: 400 }))
    expect(await flushOutbox()).toBe('signed_out')
    expect(await db.outbox.count()).toBe(1)
    expect(await db.exercises.count()).toBe(1)
  })
})

describe('pullChanges', () => {
  it('a fresh install downloads everything, page by page', async () => {
    server.pageLimit = 2
    for (let i = 1; i <= 5; i++) server.seed('exercise', exerciseToWire(exercise(i)))
    server.seed('workout', workoutToWire(workout(10), [set(100, 10, 1), set(101, 10, 1, 2)])!)
    expect(await pullChanges()).toBe('ok')
    expect(await db.exercises.count()).toBe(5)
    expect(await db.sets.where('workoutId').equals(uuid(10)).count()).toBe(2)
    expect((await db.meta.get(META_SYNC_CURSOR))?.value).toBe('c6')
    const pages = server.requests.filter((r) => r.path === '/api/v1/gym/changes')
    expect(pages).toHaveLength(3)
    expect(server.requests.filter((r) => r.path === '/api/v1/gym/changes').every((r) => r.auth === 'Bearer access-token-1')).toBe(true)
  })

  it('continues from the stored cursor', async () => {
    server.seed('exercise', exerciseToWire(exercise(1)))
    await pullChanges()
    server.seed('exercise', exerciseToWire(exercise(2)))
    server.requests.length = 0
    await pullChanges()
    expect(server.requests[0].path).toBe('/api/v1/gym/changes')
    expect(await db.exercises.count()).toBe(2)
  })

  it('last write wins by updatedAt', async () => {
    await db.exercises.put(exercise(1, { name: 'Local newer', updatedAt: T0 + 10_000 }))
    await db.exercises.put(exercise(2, { name: 'Local older', updatedAt: T0 - 10_000 }))
    server.seed('exercise', exerciseToWire(exercise(1, { name: 'Server older' })))
    server.seed('exercise', exerciseToWire(exercise(2, { name: 'Server newer' })))
    await pullChanges()
    expect((await db.exercises.get(uuid(1)))?.name).toBe('Local newer')
    expect((await db.exercises.get(uuid(2)))?.name).toBe('Server newer')
  })

  it('never overwrites an item that still has a pending or rejected outbox entry', async () => {
    await addExercise(exercise(1, { name: 'Pending local edit', updatedAt: T0 - 50_000 }))
    await addWorkout(workout(10, { name: 'Refused local', updatedAt: T0 - 50_000 }), [set(100, 10, 1)])
    await db.outbox.update(`workout:${uuid(10)}`, { state: 'rejected', reason: 'unknown_exercise' })
    server.seed('exercise', exerciseToWire(exercise(1, { name: 'Server' })))
    server.seed('workout', workoutToWire(workout(10, { name: 'Server' }), [])!)
    await pullChanges()
    expect((await db.exercises.get(uuid(1)))?.name).toBe('Pending local edit')
    expect((await db.workouts.get(uuid(10)))?.name).toBe('Refused local')
    expect(await db.sets.get(uuid(100))).toBeTruthy()
  })

  it('replaces the sets of a workout with the server version', async () => {
    await db.workouts.put(workout(10, { updatedAt: T0 - 1000 }))
    await db.sets.bulkPut([set(100, 10, 1), set(101, 10, 1, 2)])
    server.seed('workout', workoutToWire(workout(10), [set(100, 10, 1)])!)
    await pullChanges()
    expect((await db.sets.where('workoutId').equals(uuid(10)).primaryKeys()).sort()).toEqual([uuid(100)])
  })

  it('starts again from the beginning when the cursor is refused', async () => {
    await db.meta.put({ key: META_SYNC_CURSOR, value: 'garbage' })
    server.seed('exercise', exerciseToWire(exercise(1)))
    expect(await pullChanges()).toBe('ok')
    expect(await db.exercises.count()).toBe(1)
    expect((await db.meta.get(META_SYNC_CURSOR))?.value).toBe('c1')
  })

  it('drops invalid items from the server instead of storing them', async () => {
    server.override('GET', '/api/v1/gym/changes', () =>
      Response.json({
        exercises: [exerciseToWire(exercise(1)), { ...exerciseToWire(exercise(2)), kind: 'cardio' }],
        templates: [],
        workouts: [],
        next_cursor: 'c9',
        has_more: false,
      }),
    )
    expect(await pullChanges()).toBe('ok')
    expect((await db.exercises.toArray()).map((e) => e.id)).toEqual([uuid(1)])
  })

  it('stops instead of looping when has_more comes without a cursor', async () => {
    server.override('GET', '/api/v1/gym/changes', () => Response.json({ exercises: [], templates: [], workouts: [], next_cursor: null, has_more: true }))
    expect(await pullChanges()).toBe('server_error')
  })

  it('applies a page and its cursor atomically', async () => {
    await applyChangesPage({ exercises: [exerciseToWire(exercise(1))], templates: [], workouts: [], next_cursor: 'c42', has_more: false, dropped: 0 })
    expect((await db.meta.get(META_SYNC_CURSOR))?.value).toBe('c42')
  })
})

describe('requestSync', () => {
  it('uploads first, then downloads, and reports ok', async () => {
    await addExercise(exercise(1))
    server.seed('exercise', exerciseToWire(exercise(2)))
    expect(await requestSync()).toBe('ok')
    const paths = server.requests.map((r) => r.path)
    expect(paths.indexOf('/api/v1/gym/sync')).toBeLessThan(paths.indexOf('/api/v1/gym/changes'))
    expect(await db.exercises.count()).toBe(2)
    expect(await db.outbox.count()).toBe(0)
  })

  it('does nothing while signed out, and the data waits', async () => {
    await db.meta.delete(META_OAUTH_TOKENS)
    await addExercise(exercise(1))
    expect(await requestSync()).toBe('signed_out')
    expect(server.requests).toHaveLength(0)
    expect(await db.outbox.count()).toBe(1)
  })

  it('joins a sync already running instead of starting a second one', async () => {
    await addExercise(exercise(1))
    const [a, b] = await Promise.all([requestSync(), requestSync()])
    expect(a).toBe('ok')
    expect(b).toBe('ok')
    expect(syncRequests()).toHaveLength(1)
  })

  it('backs off exponentially, capped at five minutes', () => {
    const mid = () => 0.5
    expect([1, 2, 3, 10].map((n) => backoffDelay(n, mid))).toEqual([5_000, 10_000, 20_000, 300_000])
  })
})
