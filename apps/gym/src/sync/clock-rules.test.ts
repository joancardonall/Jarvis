// A wrong phone clock must never strand data on the phone (review fix 1). The phone's clock (Date.now, used by the
// app code) and the server's clock are separate here, and the server applies the REAL rules of src/gym.js.
// Synthetic data only.

import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../db/db'
import { META_OAUTH_CLIENT, META_OAUTH_TOKENS, type Workout } from '../db/schema'
import { createExercise, saveTemplate, updateExercise } from '../gym/catalog'
import { finishWorkout, startWorkout, toggleSet, updateSet, updateWorkoutInfo } from '../gym/workouts'
import { createRealServer, type RealServer } from '../test/realServer'
import { MAX_WIRE_INSTANT, MIN_WIRE_INSTANT, clampInstant, nextUpdatedAt } from './clock'
import { flushOutbox, resetSyncEngine } from './engine'
import { enqueue } from './outbox'
import { handleRejection, rejectionMessage, retryRejected } from './rejections'
import { workoutToWire } from './wire'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const T0 = Date.UTC(2026, 11, 2, 17, 0)
let phoneNow = T0
let server: RealServer
/** Template created by the last recordWorkout. */
let template = ''

const outbox = async () => Object.fromEntries((await db.outbox.toArray()).map((e) => [e.key, [e.state, e.reason ?? null]]))

/** Records a workout (from a new template) with one exercise and one ticked set per step, moving the phone clock as given. */
async function recordWorkout(exerciseId: string, steps: { at: number; reps: number }[], finishAt: number): Promise<string> {
  template = await saveTemplate({ name: 'Push', exercises: [{ exerciseId, sets: steps.length }] })
  const id = await startWorkout((await db.templates.get(template))!)
  const sets = await db.sets.where('workoutId').equals(id).sortBy('setNumber')
  for (const [i, step] of steps.entries()) {
    phoneNow = step.at
    await updateSet(sets[i].id, { weight: 60, reps: step.reps })
    expect(await toggleSet(sets[i].id)).toBe(true)
  }
  phoneNow = finishAt
  expect(await finishWorkout(id)).toBe('saved')
  return id
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()))
  resetSyncEngine()
  phoneNow = T0
  vi.spyOn(Date, 'now').mockImplementation(() => phoneNow)
  server = createRealServer(T0)
  vi.stubGlobal('fetch', server.fetch)
  await db.meta.put({ key: META_OAUTH_CLIENT, value: { clientId: 'client-abcdef123456', redirectUri: 'https://jarvis.example/gym/callback' } })
  await db.meta.put({ key: META_OAUTH_TOKENS, value: { accessToken: 'access-token-1', refreshToken: 'refresh-token-1', expiresAt: T0 + 3650 * DAY } })
})

afterEach(() => {
  resetSyncEngine()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('the clock helpers', () => {
  it('a new version is always newer than the previous one', () => {
    expect(nextUpdatedAt(undefined, 1000)).toBe(1000)
    expect(nextUpdatedAt(500, 1000)).toBe(1000)
    expect(nextUpdatedAt(5000, 1000)).toBe(5001)
  })

  it('instants outside 1990–2100 are moved to the nearest accepted one', () => {
    expect(clampInstant(Date.UTC(1970, 0, 1))).toBe(MIN_WIRE_INSTANT)
    expect(clampInstant(Date.UTC(2150, 0, 1))).toBe(MAX_WIRE_INSTANT)
    expect(clampInstant(T0 + 0.7)).toBe(T0)
  })
})

describe('a wrong phone clock never strands data', () => {
  it('clock corrected backwards in the middle of a workout: the workout is still accepted', async () => {
    const bench = await createExercise('Bench Press (Barbell)')
    // Started at T0, one set ticked 10 min later, then the clock jumps back 1 h: the next set and the finish are
    // "before" the start.
    const id = await recordWorkout(bench, [{ at: T0 + 10 * MIN, reps: 8 }, { at: T0 - 55 * MIN, reps: 6 }], T0 - 50 * MIN)
    const w = (await db.workouts.get(id))!
    expect(w.endedAt).toBeGreaterThanOrEqual(w.startedAt)
    expect(w.endedAt).toBe(T0 + 10 * MIN) // the latest completed set

    server.now = T0 - 50 * MIN
    expect(await flushOutbox()).toBe('ok')
    expect(await outbox()).toEqual({})
    expect(server.rows.workouts.map((r) => r.id)).toEqual([id])
    // Every completion time lies within the workout as stored by the server.
    const stored = server.rows.workouts[0] as unknown as { started_at: Date; ended_at: Date }
    for (const row of server.rows.sets as unknown as { completed_at: Date }[]) {
      expect(row.completed_at.getTime()).toBeGreaterThanOrEqual(stored.started_at.getTime())
      expect(row.completed_at.getTime()).toBeLessThanOrEqual(stored.ended_at.getTime())
    }
  })

  it('a finished workout already saved with its end before its start (older app) is sent with a valid end', async () => {
    const bench = await createExercise('Bench Press (Barbell)')
    const id = crypto.randomUUID()
    const legacy: Workout = { id, name: 'Push', startedAt: T0, endedAt: T0 - HOUR, source: 'app', status: 'done', updatedAt: T0 }
    await db.transaction('rw', [db.workouts, db.sets, db.outbox], async () => {
      await db.workouts.put(legacy)
      await db.sets.put({ id: crypto.randomUUID(), workoutId: id, exerciseId: bench, exerciseOrder: 0, setNumber: 1, kind: 'normal', weight: 60, reps: 5, done: true, completedAt: T0 - 2 * HOUR })
      await enqueue('workout', id)
    })
    expect(await flushOutbox()).toBe('ok')
    expect(await outbox()).toEqual({})
    expect(workoutToWire(legacy, await db.sets.toArray())).toMatchObject({ ended_at: new Date(T0).toISOString() })
  })

  it('an edit made after the clock went backwards still wins on the server (it is not a "stale" older version)', async () => {
    const bench = await createExercise('Bench Press (Barbell)')
    expect(await flushOutbox()).toBe('ok')
    phoneNow = T0 - HOUR
    await updateExercise(bench, { name: 'Bench Press (Dumbbell)' })
    expect(await flushOutbox()).toBe('ok')
    expect(server.rows.exercises[0]).toMatchObject({ name: 'Bench Press (Dumbbell)' })
  })

  it('clock a week ahead, then corrected: a clear message, and "Try again" gets everything accepted', async () => {
    phoneNow = T0 + 7 * DAY
    const bench = await createExercise('Bench Press (Barbell)')
    const id = await recordWorkout(bench, [{ at: T0 + 7 * DAY + MIN, reps: 8 }], T0 + 7 * DAY + 2 * MIN)

    expect(await flushOutbox()).toBe('ok')
    expect(await outbox()).toEqual({
      [`exercise:${bench}`]: ['rejected', 'future_updated_at'],
      [`template:${template}`]: ['rejected', 'future_updated_at'],
      [`workout:${id}`]: ['rejected', 'future_updated_at'],
    })
    expect(rejectionMessage('future_updated_at')).toMatch(/^This phone's date looks wrong/)

    // The user fixes the phone's date, edits the workout and taps "Try again".
    phoneNow = T0 + 5 * MIN
    await updateWorkoutInfo(id, { notes: 'Synthetic note' })
    expect(await retryRejected()).toBe(2) // the exercise and the template; the edited workout is already pending
    server.now = T0 + 5 * MIN
    expect(await flushOutbox()).toBe('ok')
    // The exercise is accepted. The edit made just after the correction was still stamped after the old (future)
    // version, so it is refused once more; the next "Try again" restamps it from the corrected clock.
    expect(await outbox()).toEqual({ [`workout:${id}`]: ['rejected', 'future_updated_at'] })
    expect(await retryRejected()).toBe(1)
    expect(await flushOutbox()).toBe('ok')
    expect(await outbox()).toEqual({})
    expect(server.rows.exercises.map((r) => r.id)).toEqual([bench])
    expect(server.rows.workouts[0]).toMatchObject({ id, notes: 'Synthetic note' })
  })

  it('an exercise refused for the clock makes its workout refused too; "Try again" repairs both', async () => {
    phoneNow = T0 + 3 * DAY
    const bench = await createExercise('Bench Press (Barbell)')
    phoneNow = T0
    const id = await recordWorkout(bench, [{ at: T0 + MIN, reps: 8 }], T0 + 2 * MIN)

    expect(await flushOutbox()).toBe('ok')
    expect(await outbox()).toEqual({
      [`exercise:${bench}`]: ['rejected', 'future_updated_at'],
      [`template:${template}`]: ['rejected', 'unknown_exercise'],
      [`workout:${id}`]: ['rejected', 'unknown_exercise'],
    })
    expect(await retryRejected()).toBe(3)
    expect(await flushOutbox()).toBe('ok')
    expect(await outbox()).toEqual({})
    expect(server.rows.workouts.map((r) => r.id)).toEqual([id])
  })

  it('a workout whose exercise the server lost is repaired by the next upload with no action from the user', async () => {
    const bench = await createExercise('Bench Press (Barbell)')
    expect(await flushOutbox()).toBe('ok')
    // The server forgets the exercise (e.g. its data was restored from an older copy); the phone has no reason to resend it.
    server.rows.exercises.length = 0
    const id = await recordWorkout(bench, [{ at: T0 + MIN, reps: 8 }], T0 + 2 * MIN)

    expect(await flushOutbox()).toBe('ok')
    expect(await outbox()).toEqual({
      [`exercise:${bench}`]: ['pending', null],
      [`template:${template}`]: ['pending', null],
      [`workout:${id}`]: ['pending', null],
    })
    expect(await flushOutbox()).toBe('ok')
    expect(await outbox()).toEqual({})
    expect(server.rows.workouts.map((r) => r.id)).toEqual([id])
  })

  it('the automatic repair is tried once per revision, then the workout is shown as refused', async () => {
    const bench = await createExercise('Bench Press (Barbell)')
    expect(await flushOutbox()).toBe('ok')
    const id = await recordWorkout(bench, [{ at: T0 + MIN, reps: 8 }], T0 + 2 * MIN)
    const entry = (await db.outbox.get(`workout:${id}`))!
    const wire = workoutToWire((await db.workouts.get(id))!, await db.sets.toArray())!
    const item = { type: 'workout' as const, key: entry.key, rev: entry.rev, wire }
    await handleRejection(item, 'unknown_exercise')
    expect(await outbox()).toMatchObject({ [`workout:${id}`]: ['pending', null], [`exercise:${bench}`]: ['pending', null] })
    await db.outbox.delete(`exercise:${bench}`) // the exercise was accepted
    await handleRejection(item, 'unknown_exercise')
    expect(await outbox()).toEqual({ [`template:${template}`]: ['pending', null], [`workout:${id}`]: ['rejected', 'unknown_exercise'] })
  })

  it('a clock set to 1985 or to 2150 still produces instants the server accepts', async () => {
    phoneNow = Date.UTC(1985, 5, 1)
    const bench = await createExercise('Bench Press (Barbell)')
    await recordWorkout(bench, [{ at: phoneNow + MIN, reps: 8 }], phoneNow + 2 * MIN)
    server.now = T0
    expect(await flushOutbox()).toBe('ok')
    expect(await outbox()).toEqual({})

    // Start and end far in the future (only the version time matters for `future_updated_at`).
    const id = crypto.randomUUID()
    await db.transaction('rw', [db.workouts, db.sets, db.outbox], async () => {
      await db.workouts.put({ id, name: 'Future', startedAt: Date.UTC(2150, 0, 1), endedAt: Date.UTC(2150, 0, 1, 1), source: 'app', status: 'done', updatedAt: T0 })
      await db.sets.put({ id: crypto.randomUUID(), workoutId: id, exerciseId: bench, exerciseOrder: 0, setNumber: 1, kind: 'normal', weight: 60, reps: 5, done: true, completedAt: Date.UTC(2150, 0, 1, 0, 30) })
      await enqueue('workout', id)
    })
    expect(await flushOutbox()).toBe('ok')
    expect(await outbox()).toEqual({})
    // Weights and reps are never adjusted, only instants.
    expect(server.rows.sets.at(-1)).toMatchObject({ weight_kg: 60, reps: 5 })
  })
})
