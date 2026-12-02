// The app's training numbers come from the shared module at the repository root (src/gym-calc.js and
// src/gym-catalog.js), the same code the coach tools use. src/calc/index.ts only adapts shapes.

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Exercise, Workout, WorkoutSet } from '../db/schema'
import { exerciseToWire } from '../sync/wire'

// Every shared function becomes a spy that still runs the real code, so we can see that the screens' adapter
// calls it (and does not compute anything itself).
vi.mock('../../../../src/gym-calc.js', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>()
  return Object.fromEntries(Object.entries(real).map(([name, value]) => [name, typeof value === 'function' ? vi.fn(value as never) : value]))
})

const shared = await import('../../../../src/gym-calc.js')
const app = await import('./index')

const DAY = 86_400_000
const T0 = Date.UTC(2026, 9, 5, 16) // Monday 5 Oct 2026, 18:00 in Madrid
const bench: Exercise = { id: 'b', name: 'Bench Press (Barbell)', muscleGroup: 'chest', kind: 'weight_reps', restSeconds: 180, status: 'active', updatedAt: 0 }
const dip: Exercise = { id: 'd', name: 'Dip', muscleGroup: 'chest', kind: 'bodyweight_plus', restSeconds: 180, status: 'active', updatedAt: 0 }
const curl: Exercise = { id: 'c', name: 'Biceps Curl', muscleGroup: 'biceps', kind: 'weight_reps', restSeconds: 90, status: 'active', updatedAt: 0 }
const exercises = new Map([bench, dip, curl].map((e) => [e.id, e]))

const workout = (id: string, day: number, status: Workout['status'] = 'done'): Workout => ({
  id, name: 'Push', startedAt: T0 + day * DAY, endedAt: T0 + day * DAY + 3_600_000, source: 'app', status, updatedAt: T0,
})
let n = 0
const set = (workoutId: string, day: number, exerciseId: string, weight: number, reps: number, kind: WorkoutSet['kind'] = 'normal'): WorkoutSet => ({
  id: `s${++n}`, workoutId, exerciseId, exerciseOrder: exerciseId === 'b' ? 0 : 1, setNumber: n, kind, weight, reps,
  done: true, completedAt: T0 + day * DAY + 600_000,
})

// Five weeks of bench progress plus dips and curls; one discarded workout that must never count.
const workouts = [workout('w1', 0), workout('w2', 7), workout('w3', 14), workout('w4', 21), workout('w5', 28), workout('x', 29, 'discarded')]
const sets = [
  set('w1', 0, 'b', 80, 6), set('w1', 0, 'd', 10, 8), set('w1', 0, 'b', 60, 10, 'warmup'),
  set('w2', 7, 'b', 82.5, 6), set('w2', 7, 'c', 15, 12),
  set('w3', 14, 'b', 85, 6), set('w3', 14, 'd', 15, 8),
  set('w4', 21, 'b', 87.5, 5),
  set('w5', 28, 'b', 90, 5), set('w5', 28, 'c', 17.5, 10),
  set('x', 29, 'b', 200, 10),
]
const NOW = T0 + 30 * DAY

beforeEach(() => vi.clearAllMocks())

describe('screens get their numbers from the shared module', () => {
  it('every calculation of the adapter calls the shared function', () => {
    app.computePRs(workouts, sets, exercises)
    app.gymStats('12W', workouts, sets, exercises, NOW)
    app.liftTrend(bench, workouts, sets, NOW - 84 * DAY, NOW)
    app.exerciseSeries(bench, new Map(workouts.map((w) => [w.id, w])), sets)
    app.weeklyLoad(workouts, NOW)
    app.weekStreak(workouts, NOW)
    app.volume(sets)
    app.setE1rm(sets[0], 'weight_reps')
    app.bestSet(bench, sets.filter((s) => s.exerciseId === 'b'))
    app.describeSet(sets[0], 'weight_reps')
    for (const name of ['computePersonalRecords', 'gymStats', 'liftTrend', 'exerciseSeries', 'weeklyLoad', 'weekStreak', 'volume',
      'setE1rm', 'bestSet', 'describeSet'] as const) {
      expect(shared[name], name).toHaveBeenCalled()
    }
  })

  it('returns exactly the shared numbers, only renamed to the local shape', () => {
    const wireWorkouts = app.toWireWorkouts(workouts, sets)
    const wireExercises = [...exercises.values()].map(exerciseToWire)
    const mine = app.gymStats('12W', workouts, sets, exercises, NOW)
    const theirs = shared.gymStats('12W', wireWorkouts, wireExercises, NOW)
    expect({ workouts: mine.workouts, volume: mine.volume, prs: mine.prs, weeks: mine.weeks, setsPerWeek: mine.setsPerWeek, avg: mine.avgDurationMs })
      .toEqual({ workouts: theirs.workouts, volume: theirs.volume, prs: theirs.prs, weeks: theirs.weeks, setsPerWeek: theirs.sets_per_week, avg: theirs.avg_duration_ms })
    expect(mine.muscles).toEqual(theirs.muscles.map((m) => ({ group: m.group, setsPerWeek: m.sets_per_week })))
    expect(mine.lifts.map((l) => [l.exercise.id, l.best, l.delta, l.points, l.bestSet?.id]))
      .toEqual(theirs.lifts.map((l) => [l.exercise.id, l.best, l.delta, l.points, l.best_set?.id]))
    expect(mine.progress.exercises.map((p) => [p.exercise.id, p.ratePerMonth]))
      .toEqual(theirs.progress.exercises.map((p) => [p.exercise.id, p.rate_per_month]))
    expect(app.computePRs(workouts, sets, exercises).map((p) => [p.setId, p.kinds]))
      .toEqual(shared.computePersonalRecords(wireWorkouts, wireExercises).map((p) => [p.set_id, p.kinds]))
    expect(app.weeklyLoad(workouts, NOW).map((w) => w.load)).toEqual(shared.weeklyLoad(wireWorkouts, NOW).map((w) => w.load))
  })

  it('keeps the app-visible behaviour: records, warm-ups, discarded workouts, helper half-sets', () => {
    const prs = app.computePRs(workouts, sets, exercises)
    // The first session of each exercise is the baseline; the discarded 200 kg workout never counts.
    expect(prs.every((p) => p.workoutId !== 'w1' && p.workoutId !== 'x')).toBe(true)
    expect(prs.find((p) => p.workoutId === 'w2' && p.exerciseId === 'b')!.kinds.sort()).toEqual(['e1rm', 'volume', 'weight'])
    const stats = app.gymStats('ALL', workouts, sets, exercises, NOW)
    expect(stats.workouts).toBe(5)
    expect(Math.round(stats.lifts[0].best)).toBe(101) // 90 kg × 5, Brzycki
    expect(stats.lifts[0].bestSet?.id).toBe(sets[8].id)
    // Bench is a compound press: chest 1, shoulders and triceps half a set each.
    const perGroup = Object.fromEntries(stats.muscles.map((m) => [m.group, m.setsPerWeek * stats.weeks]))
    expect(perGroup.chest).toBe(7) // 5 bench + 2 dips (warm-up excluded)
    expect(perGroup.triceps).toBe(3.5)
    expect(app.volume(sets.filter((s) => s.workoutId === 'w1'))).toBe(80 * 6 + 10 * 8)
  })

  it('a set without a completion time does not count (shared rule: completed_at)', () => {
    const open = { ...sets[0], completedAt: undefined }
    expect(app.volume([open])).toBe(0)
  })

  it('weeks start on Monday in Europe/Madrid, whatever the device time zone', () => {
    // Sunday 11 Oct 2026 22:30 UTC is already Monday 00:30 in Madrid: it belongs to the week of the 12th.
    const late = { ...workout('late', 0), startedAt: Date.UTC(2026, 9, 11, 22, 30), endedAt: Date.UTC(2026, 9, 11, 23, 30) }
    const load = app.weeklyLoad([late], Date.UTC(2026, 9, 14, 12), 2)
    expect(load.map((w) => new Date(w.start).toISOString())).toEqual(['2026-10-04T22:00:00.000Z', '2026-10-11T22:00:00.000Z'])
    expect(load[1]).toMatchObject({ sessions: 1, load: 60 * app.GYM_ASSUMED_RPE })
  })
})

describe('no second copy of the calculations in the app', () => {
  const SRC = fileURLToPath(new URL('..', import.meta.url))
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name)
      return statSync(path).isDirectory() ? files(path) : /\.(ts|tsx)$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : []
    })

  it('only src/calc/index.ts imports the shared modules, and src/calc holds nothing else', () => {
    for (const file of files(SRC)) {
      const text = readFileSync(file, 'utf8')
      const rel = relative(SRC, file).replaceAll('\\', '/')
      if (rel !== 'calc/index.ts') expect(text, rel).not.toMatch(/from\s+['"][^'"]*gym-(calc|catalog)\.js/)
      // The Brzycki formula and the muscle rules exist once, at the root.
      expect(text, rel).not.toMatch(/37\s*-\s*reps|leg curl\|hamstring/)
    }
    expect(readdirSync(join(SRC, 'calc')).sort()).toEqual(['index.ts', 'shared.test.ts'])
  })
})
