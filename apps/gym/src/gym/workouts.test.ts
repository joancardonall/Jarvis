import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '../db/db'
import type { Exercise, Workout, WorkoutSet } from '../db/schema'
import { archiveTemplate, createExercise, saveTemplate, updateExercise } from './catalog'
import {
  addSet,
  cancelWorkout,
  discardWorkout,
  finishWorkout,
  getActiveWorkoutId,
  moveExercise,
  previousSets,
  removeSet,
  replaceExercise,
  startWorkout,
  toggleSet,
  updateSet,
} from './workouts'

const set = (id: string, exerciseId: string, exerciseOrder: number, done: boolean, weight = 50, workoutId = 'w'): WorkoutSet => ({
  id, workoutId, exerciseId, exerciseOrder, setNumber: 1, kind: 'normal', weight, reps: 8, done,
})
const workout = (id: string, startedAt: number, status: Workout['status'] = 'done'): Workout => ({
  id, name: 'W', startedAt, endedAt: startedAt + 3_600_000, source: 'app', status, updatedAt: startedAt,
})
const bench: Exercise = { id: 'B', name: 'Bench', muscleGroup: 'chest', kind: 'weight_reps', restSeconds: 90, status: 'active', updatedAt: 1 }

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()))
})

describe('mid-workout editing', () => {
  beforeEach(async () => {
    await db.workouts.add({ ...workout('w', 1, 'active'), endedAt: undefined })
    await db.sets.bulkAdd([set('a1', 'A', 0, true), set('a2', 'A', 0, false), set('b1', 'B', 1, false), set('c1', 'C', 2, false)])
  })

  const order = async () =>
    [...new Map((await db.sets.toArray()).sort((x, y) => x.exerciseOrder - y.exerciseOrder).map((s) => [s.exerciseId, s.exerciseOrder])).keys()]

  it('moves exercises up and down, ignoring moves past the ends', async () => {
    await moveExercise('w', 2, -1)
    expect(await order()).toEqual(['A', 'C', 'B'])
    await moveExercise('w', 0, 1)
    expect(await order()).toEqual(['C', 'A', 'B'])
    await moveExercise('w', 0, -1)
    expect(await order()).toEqual(['C', 'A', 'B'])
  })

  it('replaces an exercise, keeping completed sets and clearing unchecked values', async () => {
    await replaceExercise('w', 0, 'Z')
    expect(await db.sets.get('a1')).toMatchObject({ exerciseId: 'Z', weight: 50, done: true })
    const a2 = await db.sets.get('a2')
    expect(a2?.exerciseId).toBe('Z')
    expect(a2?.weight).toBeUndefined()
    expect(a2?.reps).toBeUndefined()
    expect((await db.sets.get('b1'))?.exerciseId).toBe('B')
  })

  it('never puts the in-progress workout in the outbox', async () => {
    await updateSet('a2', { weight: 60 })
    await addSet('w', 0, 'A')
    await removeSet('c1')
    expect(await db.outbox.count()).toBe(0)
  })
})

describe('workout lifecycle and the outbox', () => {
  it('finish keeps only completed sets, marks the workout done and enqueues it once', async () => {
    await db.exercises.add(bench)
    const template = { id: 't', name: 'Push', exercises: [{ exerciseId: 'B', sets: 3 }], status: 'active' as const, updatedAt: 1 }
    const id = await startWorkout(template)
    expect(await getActiveWorkoutId()).toBe(id)
    const sets = await db.sets.where('workoutId').equals(id).sortBy('setNumber')
    await updateSet(sets[0].id, { weight: 80, reps: 8 })
    expect(await toggleSet(sets[0].id)).toBe(true)
    expect(await toggleSet(sets[1].id, { weight: 80, reps: 6 })).toBe(true) // filled from the previous session
    expect(await db.outbox.count()).toBe(0)

    expect(await finishWorkout(id)).toBe('saved')
    const w = await db.workouts.get(id)
    expect(w).toMatchObject({ status: 'done' })
    expect(w!.endedAt).toBeGreaterThanOrEqual(w!.startedAt)
    expect(await db.sets.where('workoutId').equals(id).count()).toBe(2)
    expect(await db.outbox.toArray()).toMatchObject([{ key: `workout:${id}`, type: 'workout', rev: 1, state: 'pending' }])
    expect(await getActiveWorkoutId()).toBeUndefined()
  })

  it('a workout finished without completed sets is discarded locally and never uploaded', async () => {
    const id = await startWorkout()
    expect(await finishWorkout(id)).toBe('discarded')
    expect((await db.workouts.get(id))?.status).toBe('discarded')
    expect(await db.outbox.count()).toBe(0)
  })

  it('cancel keeps the workout row as discarded and drops its never-uploaded sets', async () => {
    await db.exercises.add(bench)
    const id = await startWorkout({ id: 't', name: 'Push', exercises: [{ exerciseId: 'B', sets: 2 }], status: 'active', updatedAt: 1 })
    await cancelWorkout(id)
    expect((await db.workouts.get(id))?.status).toBe('discarded')
    expect(await db.sets.where('workoutId').equals(id).count()).toBe(0)
    expect(await db.outbox.count()).toBe(0)
  })

  it('edits of a finished workout bump updatedAt and the outbox revision', async () => {
    await db.workouts.add(workout('done1', 1000))
    await db.sets.add(set('s1', 'B', 0, true, 80, 'done1'))
    await updateSet('s1', { reps: 12 })
    await addSet('done1', 0, 'B')
    const w = await db.workouts.get('done1')
    expect(w!.updatedAt).toBeGreaterThan(1000)
    expect((await db.outbox.get('workout:done1'))?.rev).toBe(2)
    // A set added to a finished workout is an empty, not-done row until it gets values (see the fixes suite).
    const added = (await db.sets.where('workoutId').equals('done1').toArray()).find((s) => s.id !== 's1')!
    expect(added.done).toBe(false)
    expect(added.completedAt).toBeUndefined()
  })

  it('delete marks a finished workout discarded (never removed) and enqueues it', async () => {
    await db.workouts.add(workout('done2', 1000))
    await db.sets.add(set('s2', 'B', 0, true, 80, 'done2'))
    await discardWorkout('done2')
    expect((await db.workouts.get('done2'))?.status).toBe('discarded')
    expect(await db.sets.get('s2')).toBeTruthy()
    expect(await db.outbox.get('workout:done2')).toBeTruthy()
  })

  it('"previous session" ignores discarded and in-progress workouts', async () => {
    await db.workouts.bulkAdd([workout('old', 1000), workout('gone', 2000, 'discarded'), { ...workout('now', 3000, 'active'), endedAt: undefined }])
    await db.sets.bulkAdd([set('o1', 'B', 0, true, 70, 'old'), set('g1', 'B', 0, true, 99, 'gone'), set('n1', 'B', 0, true, 75, 'now')])
    const prev = await previousSets('B', 'now', 5000)
    expect(prev.map((s) => s.id)).toEqual(['o1'])
  })
})

describe('exercises and templates', () => {
  it('every change sets updatedAt and enqueues; archiving never deletes', async () => {
    const id = await createExercise('  Incline   Bench Press ')
    const ex = await db.exercises.get(id)
    expect(ex).toMatchObject({ name: 'Incline Bench Press', muscleGroup: 'chest', status: 'active' })
    expect((await db.outbox.get(`exercise:${id}`))?.rev).toBe(1)
    await updateExercise(id, { secondaryMuscles: ['triceps'] })
    await updateExercise(id, { secondaryMuscles: undefined })
    expect((await db.exercises.get(id))?.secondaryMuscles).toBeUndefined()
    expect((await db.outbox.get(`exercise:${id}`))?.rev).toBe(3)

    const tid = await saveTemplate({ name: 'Push', exercises: [{ exerciseId: id, sets: 3 }] })
    await archiveTemplate(tid)
    expect(await db.templates.get(tid)).toMatchObject({ status: 'archived' })
    expect((await db.outbox.get(`template:${tid}`))?.rev).toBe(2)
  })
})

// Regressions found by the end-to-end contract test against the real Worker (src/integration/).
describe('values always within what the server accepts', () => {
  it('a set added to a finished workout becomes done with a completion time once it has reps (completed_at is what counts)', async () => {
    await db.workouts.add(workout('w', 1_000))
    await addSet('w', 0, 'B')
    const [added] = await db.sets.toArray()
    await updateSet(added.id, { weight: 60, reps: 8 })
    expect(await db.sets.get(added.id)).toMatchObject({ done: true, completedAt: 1_000 + 3_600_000 })
  })

  it('clamps typed values to the server ranges instead of producing a workout the server would refuse', async () => {
    await db.workouts.add({ ...workout('w', 1, 'active'), endedAt: undefined })
    await db.sets.add(set('s', 'B', 0, false))
    await updateSet('s', { weight: 99_999, reps: 99_999, seconds: 9_999_999 })
    expect(await db.sets.get('s')).toMatchObject({ weight: 1000, reps: 1000, seconds: 86_400 })
    await updateSet('s', { weight: undefined })
    expect((await db.sets.get('s'))!.weight).toBeUndefined()
  })

  it('a workout whose title was cleared while training is finished with a name', async () => {
    await db.workouts.add({ ...workout('w', 1, 'active'), name: '  ', endedAt: undefined })
    await db.sets.add(set('s', 'B', 0, true))
    expect(await finishWorkout('w')).toBe('saved')
    expect((await db.workouts.get('w'))!.name).toBe('Workout')
  })

  it('templates stay within 1–20 sets and 50 exercises', async () => {
    const id = await saveTemplate({ name: 'Big', exercises: Array.from({ length: 60 }, (_, i) => ({ exerciseId: `e${i}`, sets: i === 0 ? 0 : 99 })) })
    const t = (await db.templates.get(id))!
    expect(t.exercises).toHaveLength(50)
    expect(t.exercises[0].sets).toBe(1)
    expect(t.exercises[1].sets).toBe(20)
  })
})
