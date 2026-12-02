// Rows added to a FINISHED workout are not done sets until they hold values (review fix 2). Before the fix,
// "Add exercise" on a finished workout created as many empty rows as last time, all marked done with a completion
// time, and they were uploaded and counted in sets per muscle, weekly sets, "most trained" and session counts.
// Synthetic data only.

import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { gymStats } from '../calc'
import { db } from '../db/db'
import type { Exercise, Workout, WorkoutSet } from '../db/schema'
import { validateWorkout, workoutFromWire, workoutToWire, type WireWorkout } from '../sync/wire'
import { finishedOnly } from './useGymData'
import { addExercise, addSet, dropEmptySets, hasRequiredValues, updateSet } from './workouts'

const HOUR = 3_600_000
const NOW = Date.UTC(2026, 11, 2, 18, 0)
const bench: Exercise = { id: 'bench', name: 'Bench Press (Barbell)', muscleGroup: 'chest', kind: 'weight_reps', restSeconds: 90, status: 'active', updatedAt: 1 }
const plank: Exercise = { id: 'plank', name: 'Plank', muscleGroup: 'core', kind: 'duration', restSeconds: 60, status: 'active', updatedAt: 1 }
const workout = (id: string, startedAt: number): Workout => ({ id, name: 'Push', startedAt, endedAt: startedAt + HOUR, source: 'app', status: 'done', updatedAt: startedAt })
const doneSet = (id: string, workoutId: string, exerciseId: string, setNumber: number, at: number): WorkoutSet => ({
  id, workoutId, exerciseId, exerciseOrder: 0, setNumber, kind: 'normal', weight: 80, reps: 8, done: true, completedAt: at,
})

async function stats() {
  const { workouts, sets } = finishedOnly(await db.workouts.toArray(), await db.sets.toArray())
  return gymStats('ALL', workouts, sets, new Map([[bench.id, bench], [plank.id, plank]]), NOW)
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()))
  await db.exercises.bulkAdd([bench, plank])
  // Last time: four sets of bench press. Today's workout: only plank, finished.
  await db.workouts.bulkAdd([workout('last', NOW - 48 * HOUR), workout('today', NOW - 2 * HOUR)])
  await db.sets.bulkAdd([
    ...[1, 2, 3, 4].map((n) => doneSet(`l${n}`, 'last', 'bench', n, NOW - 47 * HOUR)),
    { ...doneSet('p1', 'today', 'plank', 1, NOW - HOUR - 1), reps: undefined, weight: undefined, seconds: 60 },
  ])
})

describe('rows added to a finished workout', () => {
  it('"Add exercise" copies last time\'s rows as empty, not-done rows: not uploaded, not counted', async () => {
    const before = await stats()
    await addExercise('today', 'bench')
    const added = (await db.sets.where('workoutId').equals('today').toArray()).filter((s) => s.exerciseId === 'bench')
    expect(added).toHaveLength(4)
    expect(added.every((s) => !s.done && s.completedAt === undefined)).toBe(true)

    const wire = workoutToWire((await db.workouts.get('today'))!, await db.sets.toArray())!
    expect(wire.sets.map((s) => s.id)).toEqual(['p1'])
    const after = await stats()
    expect(after.setsPerWeek).toBe(before.setsPerWeek)
    expect(after.muscles).toEqual(before.muscles)
    expect(after.mostTrained).toEqual(before.mostTrained)
    expect(after.workouts).toBe(before.workouts)
  })

  it('a row becomes a done set once it has its exercise\'s required value, and stops being one when cleared', async () => {
    await addSet('today', 0, 'bench')
    const row = (await db.sets.where('workoutId').equals('today').toArray()).find((s) => s.id !== 'p1')!
    await updateSet(row.id, { weight: 100 })
    expect((await db.sets.get(row.id))!.done).toBe(false) // weight alone is not a set
    await updateSet(row.id, { reps: 5 })
    expect(await db.sets.get(row.id)).toMatchObject({ done: true, completedAt: NOW - HOUR })
    const wire = workoutToWire((await db.workouts.get('today'))!, await db.sets.toArray())!
    expect(wire.sets.find((s) => s.id === row.id)!.completed_at).toBe(new Date(NOW - HOUR).toISOString())
    await updateSet(row.id, { reps: undefined })
    expect((await db.sets.get(row.id))!.done).toBe(false)
    expect((await db.sets.get(row.id))!.completedAt).toBeUndefined()
  })

  it('a duration exercise needs seconds, the others need reps', async () => {
    expect(hasRequiredValues({ seconds: 45 }, 'duration')).toBe(true)
    expect(hasRequiredValues({ reps: 10 }, 'duration')).toBe(false)
    expect(hasRequiredValues({ reps: 10 }, 'bodyweight_plus')).toBe(true)
    expect(hasRequiredValues({ reps: 10 }, 'reps_only')).toBe(true)
    expect(hasRequiredValues({ seconds: 45 }, 'weight_reps')).toBe(false)
    expect(hasRequiredValues({ reps: 0 }, 'weight_reps')).toBe(false)
    await addSet('today', 0, 'plank')
    const row = (await db.sets.where('workoutId').equals('today').toArray()).find((s) => s.id !== 'p1')!
    await updateSet(row.id, { reps: 3 })
    expect((await db.sets.get(row.id))!.done).toBe(false)
    await updateSet(row.id, { seconds: 45 })
    expect((await db.sets.get(row.id))!.done).toBe(true)
  })

  it('closing the editor drops the rows left empty and renumbers what remains', async () => {
    await addExercise('today', 'bench')
    const rows = (await db.sets.where('workoutId').equals('today').toArray()).filter((s) => s.exerciseId === 'bench').sort((a, b) => a.setNumber - b.setNumber)
    await updateSet(rows[2].id, { weight: 90, reps: 6 })
    expect(await dropEmptySets('today')).toBe(3)
    const left = await db.sets.where('workoutId').equals('today').toArray()
    expect(left.map((s) => [s.id, s.exerciseOrder, s.setNumber, s.done])).toEqual(
      expect.arrayContaining([['p1', 0, 1, true], [rows[2].id, 1, 1, true]]),
    )
    expect(left).toHaveLength(2)
  })
})

describe('done follows the server', () => {
  it('a set received without completed_at is kept but is not a done set; with it, it is', () => {
    const at = '2026-11-30T15:46:00.000Z'
    const wire: WireWorkout = {
      id: '11111111-1111-4111-8111-111111111111', name: 'Imported', started_at: at, ended_at: at, template_id: null, notes: null,
      source: 'hevy', external_id: `hevy:${at}`, status: 'done', updated_at: at,
      sets: [
        { id: '22222222-2222-4222-8222-222222222222', exercise_id: '33333333-3333-4333-8333-333333333333', exercise_order: 0, set_number: 1, kind: 'normal', weight_kg: 60, reps: 8, seconds: null, rpe: null, notes: null, completed_at: at },
        { id: '44444444-4444-4444-8444-444444444444', exercise_id: '33333333-3333-4333-8333-333333333333', exercise_order: 0, set_number: 2, kind: 'normal', weight_kg: 60, reps: 8, seconds: null, rpe: null, notes: null, completed_at: null },
      ],
    }
    const { sets } = workoutFromWire(validateWorkout(wire)!)
    expect(sets.map((s) => s.done)).toEqual([true, false])
  })
})
