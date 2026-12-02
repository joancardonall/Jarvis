// One rule for "finished" (review fix 3): status `done` AND an end time, exactly as the shared module
// (src/gym-calc.js, also used by the coach) decides. The app used to give a done workout without an end a zero
// duration and count it, so its numbers disagreed with the shared module and with the coach.
// Synthetic data only.

import { describe, expect, it } from 'vitest'
import * as calc from '../../../../src/gym-calc.js'
import { gymStats, weeklyLoad } from '../calc'
import { monthGrid } from '../dashboard/activity'
import type { Exercise, Workout, WorkoutSet } from '../db/schema'
import { exerciseToWire, setToWire, type WireWorkout } from '../sync/wire'
import { finishedOnly } from './useGymData'

const HOUR = 3_600_000
const NOW = Date.UTC(2026, 11, 3, 12, 0)
const bench: Exercise = { id: 'bench', name: 'Bench Press (Barbell)', muscleGroup: 'chest', kind: 'weight_reps', restSeconds: 90, status: 'active', updatedAt: 1 }
const set = (id: string, workoutId: string, at: number): WorkoutSet => ({
  id, workoutId, exerciseId: 'bench', exerciseOrder: 0, setNumber: 1, kind: 'normal', weight: 80, reps: 8, done: true, completedAt: at,
})

describe('a done workout without an end time', () => {
  // One normal workout and one `done` workout whose end is missing (as another client could send it).
  const normal: Workout = { id: 'a', name: 'Push', startedAt: NOW - 30 * HOUR, endedAt: NOW - 29 * HOUR, source: 'app', status: 'done', updatedAt: 1 }
  const noEnd: Workout = { id: 'b', name: 'Imported', startedAt: NOW - 6 * HOUR, source: 'hevy', status: 'done', updatedAt: 1 }
  const sets = [set('s1', 'a', NOW - 29 * HOUR), set('s2', 'b', NOW - 6 * HOUR)]

  // What the server and the coach would compute from the same records, straight from the shared module.
  const raw: WireWorkout[] = [normal, noEnd].map((w) => ({
    id: w.id, name: w.name, started_at: new Date(w.startedAt).toISOString(),
    ended_at: w.endedAt === undefined ? null : new Date(w.endedAt).toISOString(), template_id: null, notes: null,
    source: w.source, external_id: null, status: 'done', updated_at: new Date(w.updatedAt).toISOString(),
    sets: sets.filter((s) => s.workoutId === w.id).map((s) => setToWire(s)),
  }))
  const exercises = new Map([[bench.id, bench]])
  const shared = calc.gymStats('ALL', raw, new Map([[bench.id, exerciseToWire(bench)]]), NOW)

  it('counts in no screen, exactly like in the shared module', () => {
    const app = finishedOnly([normal, noEnd], sets)
    expect(app.workouts.map((w) => w.id)).toEqual(['a'])
    const stats = gymStats('ALL', app.workouts, app.sets, exercises, NOW)
    expect(stats.workouts).toBe(shared.workouts)
    expect(stats.setsPerWeek).toBe(shared.sets_per_week)
    expect(stats.avgDurationMs).toBe(shared.avg_duration_ms)
    expect(stats.volume).toBe(shared.volume)
    // Home calendar and weekly load agree too.
    const d = new Date(NOW)
    const month = monthGrid(d.getFullYear(), d.getMonth(), app.workouts, NOW)
    expect(month.sessions).toBe(shared.workouts)
    expect(weeklyLoad(app.workouts, NOW).at(-1)!.sessions).toBe(calc.weeklyLoad(raw, NOW).at(-1).sessions)
  })
})
