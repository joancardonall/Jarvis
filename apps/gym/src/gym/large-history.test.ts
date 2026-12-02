// First real use after a Hevy import (review check 5): ~57 exercises and ~190 workouts arrive through GET /changes.
// Checks that the screens' data loads stay fast with a synthetic 200-workout / 2,500-set history, and that
// "previous session" values appear for an exercise whose only history is imported workouts. Timings are printed
// (fake-indexeddb in Node, so slower than a phone's IndexedDB for reads); the limits are generous on purpose, only
// to catch an accidental quadratic hot spot. Synthetic data only.

import 'fake-indexeddb/auto'
import { beforeAll, describe, expect, it } from 'vitest'
import { gymStats, weekStreak, weeklyLoad } from '../calc'
import { db } from '../db/db'
import { applyChangesPage } from '../sync/engine'
import type { WireExercise, WireSet, WireWorkout } from '../sync/wire'
import { loadHistory } from './summaries'
import { loadGymData } from './useGymData'
import { previousSets } from './workouts'

const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 2, 18, 0)
const EXERCISES = 57
const WORKOUTS = 200
const SETS = 2_500
const uuid = (prefix: number, n: number) => `${String(prefix).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`
const iso = (ms: number) => new Date(ms).toISOString()
const KINDS = ['weight_reps', 'weight_reps', 'weight_reps', 'bodyweight_plus', 'reps_only', 'duration'] as const
const MUSCLES = ['chest', 'shoulders', 'triceps', 'biceps', 'lats', 'upper_back', 'quads', 'hamstrings', 'glutes', 'calves', 'core'] as const

function syntheticImport(): { exercises: WireExercise[]; workouts: WireWorkout[] } {
  const exercises: WireExercise[] = Array.from({ length: EXERCISES }, (_, i) => ({
    id: uuid(1, i), name: `Synthetic Exercise ${i}`, kind: KINDS[i % KINDS.length], muscle_group: MUSCLES[i % MUSCLES.length],
    secondary_muscles: null, rest_seconds: null, status: 'active', updated_at: iso(NOW - 400 * DAY),
  }))
  let setCount = 0
  const workouts: WireWorkout[] = Array.from({ length: WORKOUTS }, (_, w) => {
    const start = NOW - (WORKOUTS - w) * 2 * DAY
    const end = start + 75 * 60_000
    const perWorkout = Math.floor(SETS / WORKOUTS) + (w < SETS % WORKOUTS ? 1 : 0)
    const sets: WireSet[] = Array.from({ length: perWorkout }, (_, s) => {
      const exercise = exercises[(w * 3 + Math.floor(s / 4)) % EXERCISES]
      const duration = exercise.kind === 'duration'
      return {
        id: uuid(3, setCount++), exercise_id: exercise.id, exercise_order: Math.floor(s / 4), set_number: (s % 4) + 1,
        kind: s % 4 === 0 ? 'warmup' : 'normal', weight_kg: duration ? null : 40 + (w % 30), reps: duration ? null : 5 + (s % 6),
        seconds: duration ? 60 : null, rpe: null, notes: null,
        // Imported sets: completed at the workout's end, as the server-side Hevy importer does.
        completed_at: iso(end),
      }
    })
    return {
      id: uuid(2, w), name: `Synthetic Workout ${w % 5}`, started_at: iso(start), ended_at: iso(end), template_id: null, notes: null,
      source: 'hevy', external_id: `hevy:${iso(start)}`, status: 'done', updated_at: iso(start), sets,
    }
  })
  return { exercises, workouts }
}

async function timed<T>(label: string, fn: () => Promise<T> | T): Promise<{ value: T; ms: number }> {
  const t = performance.now()
  const value = await fn()
  const ms = performance.now() - t
  console.info(`[large-history] ${label}: ${ms.toFixed(1)} ms`)
  return { value, ms }
}

const data = syntheticImport()

beforeAll(async () => {
  await Promise.all(db.tables.map((t) => t.clear()))
  // As GET /changes delivers it: pages of at most 200 items, exercises first (they were imported first).
  const items = [...data.exercises.map((e) => ({ e })), ...data.workouts.map((w) => ({ w }))]
  await timed('apply the import through applyChangesPage (pages of 200)', async () => {
    for (let i = 0; i < items.length; i += 200) {
      const page = items.slice(i, i + 200)
      await applyChangesPage({
        exercises: page.flatMap((x) => ('e' in x ? [x.e] : [])), templates: [], workouts: page.flatMap((x) => ('w' in x ? [x.w] : [])),
        next_cursor: `c${i}`, has_more: i + 200 < items.length, dropped: 0,
      })
    }
  })
})

describe('a 200-workout / 2,500-set history', () => {
  it('stores everything that arrived', async () => {
    expect(await db.exercises.count()).toBe(EXERCISES)
    expect(await db.workouts.count()).toBe(WORKOUTS)
    expect(await db.sets.count()).toBe(SETS)
  })

  it('the screens\' data loads stay fast', async () => {
    const gym = await timed('loadGymData (Home, Gym, History PR badges, Exercise detail, Workout detail)', loadGymData)
    expect(gym.value.workouts).toHaveLength(WORKOUTS)
    expect(gym.value.sets).toHaveLength(SETS)
    const history = await timed('loadHistory (History list)', loadHistory)
    expect(history.value).toHaveLength(WORKOUTS)
    const { workouts, sets, exercises } = gym.value
    const stats = await timed('gymStats for the 4 ranges (Gym tab)', () =>
      (['4W', '12W', '1Y', 'ALL'] as const).map((r) => gymStats(r, workouts, sets, exercises, NOW)))
    expect(stats.value[3].workouts).toBe(WORKOUTS)
    await timed('weeklyLoad + weekStreak (Home)', () => [weeklyLoad(workouts, NOW), weekStreak(workouts, NOW)])
    // Generous: a phone should do each of these in well under a second; the point is to catch a blow-up.
    expect(gym.ms).toBeLessThan(5_000)
    expect(history.ms).toBeLessThan(5_000)
    expect(stats.ms).toBeLessThan(5_000)
  })

  it('"previous session" shows the last imported sets of an exercise with only imported history', async () => {
    const exercise = data.exercises[0]
    const last = [...data.workouts].reverse().find((w) => w.sets.some((s) => s.exercise_id === exercise.id))!
    const { value: prev } = await timed('previousSets for one exercise (Active workout)', () => previousSets(exercise.id, undefined, NOW))
    expect(prev.length).toBeGreaterThan(0)
    expect(new Set(prev.map((s) => s.workoutId))).toEqual(new Set([last.id]))
    expect(prev.map((s) => s.id)).toEqual(last.sets.filter((s) => s.exercise_id === exercise.id).map((s) => s.id))
    expect(prev.every((s) => s.done && s.completedAt === Date.parse(last.ended_at!))).toBe(true)
  })
})
