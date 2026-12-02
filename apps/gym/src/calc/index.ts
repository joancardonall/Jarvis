// The only entry point to the training calculations. The numbers come from the SHARED plain-JS modules at the
// repository root, `src/gym-calc.js` and `src/gym-catalog.js`, which the Jarvis coach tools (MCP) use too: the app
// and Claude always show the same e1RM, records, sets per muscle, volume, progress, load and streak.
//
// This file is only an adapter: it turns local records (camelCase, epoch ms, sets in their own table) into the wire
// shape with the mappers of src/sync/wire.ts, calls the shared function, and maps the result back to local records
// so the screens keep working with what they already have. No calculation lives here.
//
// Two deliberate rules of the shared module (docs/GYM_APP.md, "Càlculs compartits"):
// - weeks start on Monday in Europe/Madrid (not the device's time zone);
// - a set counts when `completed_at` is set (not discarded); a workout when it is finished and not discarded.
//
// Only these two root files may be bundled into the app (enforced in vite.config.ts).

import * as calc from '../../../../src/gym-calc.js'
import * as catalog from '../../../../src/gym-catalog.js'
import type { Exercise, ExerciseKind, ID, MuscleGroup, Workout, WorkoutSet } from '../db/schema'
import { exerciseToWire, setToWire, workoutToWire, type WireExercise, type WireWorkout } from '../sync/wire'

// ---------- Name-based guesses and catalogue (shared) ----------

export const HELPER_SET: number = catalog.HELPER_SET
export const TRACKED_MUSCLES: MuscleGroup[] = catalog.TRACKED_MUSCLES
export const MUSCLE_GROUPS: { value: MuscleGroup; label: string; region: string }[] = catalog.MUSCLE_GROUPS
export const guessMuscleGroup = (name: string): MuscleGroup | undefined => catalog.guessMuscleGroup(name)
export const guessHelpers = (name: string, main: MuscleGroup): MuscleGroup[] => catalog.guessHelpers(name, main)
export const guessKind = (name: string, hasSeconds = false): ExerciseKind => catalog.guessKind(name, hasSeconds)
export const normalizeName = (name: string): string => catalog.normalizeName(name)
export const nameKey = (name: string): string => catalog.nameKey(name)

/** The helper muscles that count for an exercise: the user's choice if made, else the guess. */
export function helperMuscles(e: Pick<Exercise, 'name' | 'muscleGroup' | 'secondaryMuscles'>): MuscleGroup[] {
  return catalog.helperMuscles({ name: e.name, muscle_group: e.muscleGroup, secondary_muscles: e.secondaryMuscles ?? null })
}

// ---------- Local → wire ----------

type SetValues = Pick<WorkoutSet, 'weight' | 'reps' | 'kind'> & Partial<Pick<WorkoutSet, 'seconds' | 'completedAt'>>
const setValues = (s: SetValues) => ({
  weight_kg: s.weight ?? null,
  reps: s.reps ?? null,
  seconds: s.seconds ?? null,
  kind: s.kind ?? 'normal',
  completed_at: s.completedAt === undefined ? null : new Date(s.completedAt).toISOString(),
})

/** Finished workouts with their sets nested, as the shared module expects them. */
export function toWireWorkouts(workouts: Iterable<Workout>, sets: WorkoutSet[]): WireWorkout[] {
  const byWorkout = new Map<ID, WorkoutSet[]>()
  for (const s of sets) byWorkout.set(s.workoutId, [...(byWorkout.get(s.workoutId) ?? []), s])
  const out: WireWorkout[] = []
  for (const w of workouts) {
    const wire = workoutToWire(w, byWorkout.get(w.id) ?? [])
    if (wire) out.push(wire)
  }
  return out
}

const toWireExercises = (exercises: Map<ID, Exercise>): Map<ID, WireExercise> =>
  new Map([...exercises.values()].map((e) => [e.id, exerciseToWire(e)]))

// ---------- Sets ----------

export const E1RM_MAX_REPS: number = calc.E1RM_MAX_REPS
export const e1rm = (weight: number | undefined, reps: number | undefined): number | undefined => calc.e1rm(weight, reps)

/** e1RM of a set, or undefined when it does not apply (bodyweight-plus, warm-ups, no load). */
export const setE1rm = (set: Pick<WorkoutSet, 'weight' | 'reps' | 'kind'>, kind: ExerciseKind): number | undefined =>
  calc.setE1rm(setValues(set), kind)

/** Total kg × reps of completed non-warm-up sets. */
export const volume = (sets: WorkoutSet[]): number => calc.volume(sets.map((s) => setToWire(s)))

/** The set shown as "best" of an exercise block: highest e1RM, else heaviest, else most reps. */
export function bestSet(exercise: Exercise, sets: WorkoutSet[]): WorkoutSet | undefined {
  const best = calc.bestSet(exerciseToWire(exercise), sets.map((s) => setToWire(s)))
  return best && sets.find((s) => s.id === best.id)
}

// ---------- Formatting (shared, so the coach describes sets exactly like the app) ----------

export const fmtKg = (kg: number | undefined): string => calc.fmtKg(kg)
export const fmtTonnage = (kg: number): string => calc.fmtTonnage(kg)
export const fmtDuration = (ms: number): string => calc.fmtDuration(ms)
export const setLabels = (sets: Pick<WorkoutSet, 'kind'>[]): string[] => calc.setLabels(sets)
export const describeSet = (set: Pick<WorkoutSet, 'weight' | 'reps' | 'seconds'>, kind: ExerciseKind): string =>
  calc.describeSet({ weight_kg: set.weight ?? null, reps: set.reps ?? null, seconds: set.seconds ?? null }, kind)

// ---------- Personal records ----------

export type PRKind = 'weight' | 'e1rm' | 'volume' | 'reps' | 'duration'

/** Badge text of each record kind (app wording). */
export const PR_LABEL: Record<PRKind, string> = { weight: 'WEIGHT', e1rm: '1RM', volume: 'VOLUME', reps: 'REPS', duration: 'TIME' }

export interface PREvent {
  setId: ID
  workoutId: ID
  exerciseId: ID
  at: number
  kinds: PRKind[]
}

export function computePRs(workouts: Workout[], sets: WorkoutSet[], exercises: Map<ID, Exercise>): PREvent[] {
  return calc.computePersonalRecords(toWireWorkouts(workouts, sets), toWireExercises(exercises)).map((p) => ({
    setId: p.set_id, workoutId: p.workout_id, exerciseId: p.exercise_id, at: Date.parse(p.at), kinds: p.kinds,
  }))
}

// ---------- Per-exercise series and trends ----------

export interface SessionPoint {
  t: number
  workoutId: ID
  e1rm?: number
  weight?: number
  volume: number
  reps?: number
}

/** One point per workout: best e1RM, heaviest weight, total volume and most reps for this exercise. */
export function exerciseSeries(exercise: Exercise, workouts: Map<ID, Workout>, sets: WorkoutSet[]): SessionPoint[] {
  return calc.exerciseSeries(exerciseToWire(exercise), toWireWorkouts(workouts.values(), sets)).map((p) => ({
    t: Date.parse(p.started_at), workoutId: p.workout_id, e1rm: p.e1rm, weight: p.weight_kg, volume: p.volume, reps: p.reps,
  }))
}

export interface LiftSummary {
  exercise: Exercise
  best: number
  bestSet?: WorkoutSet
  delta: number
  points: number[]
  sessions: number
}

type SharedLift = { exercise: { id: string }; best: number; best_set?: { id?: string }; delta: number; points: number[]; sessions: number }

function liftFromShared(lift: SharedLift, exercises: Map<ID, Exercise>, setById: Map<ID, WorkoutSet>): LiftSummary {
  return {
    exercise: exercises.get(lift.exercise.id)!,
    best: lift.best,
    bestSet: lift.best_set?.id === undefined ? undefined : setById.get(lift.best_set.id),
    delta: lift.delta,
    points: lift.points,
    sessions: lift.sessions,
  }
}

/** e1RM trend of one exercise between `from` and `now` (best e1RM per session). */
export function liftTrend(exercise: Exercise, workouts: Workout[], sets: WorkoutSet[], from: number, now: number): LiftSummary {
  const shared = calc.liftTrend(exerciseToWire(exercise), toWireWorkouts(workouts, sets), from, now)
  return liftFromShared(shared, new Map([[exercise.id, exercise]]), new Map(sets.map((s) => [s.id, s])))
}

// ---------- Gym tab ----------

export type RangeKey = '4W' | '12W' | '1Y' | 'ALL'
export const RANGE_DAYS: Record<RangeKey, number | null> = calc.RANGE_DAYS
export const PROGRESS_MIN_SESSIONS: number = calc.PROGRESS_MIN_SESSIONS
export const PROGRESS_MIN_SPAN_DAYS: number = calc.PROGRESS_MIN_SPAN_DAYS
export const PROGRESS_SHRINK: number = calc.PROGRESS_SHRINK

export interface ExerciseProgress {
  exercise: Exercise
  /** e1RM change in % per 30 days. */
  ratePerMonth: number
  sessions: number
  from: number
  to: number
}

export interface MuscleProgress {
  group: MuscleGroup
  ratePerMonth: number
  exercises: number
}

export interface GymStats {
  workouts: number
  volume: number
  avgDurationMs: number
  prs: number
  lifts: LiftSummary[]
  muscles: { group: MuscleGroup; setsPerWeek: number }[]
  mostTrained: { exercise: Exercise; sessions: number }[]
  weeks: number
  /** Working (non-warm-up) sets per week over the period. */
  setsPerWeek: number
  progress: { exercises: ExerciseProgress[]; muscles: MuscleProgress[] }
}

/** Summary of a period (the shared `gymStats`); records are computed over the whole history by the shared module. */
export function gymStats(range: RangeKey, workouts: Workout[], sets: WorkoutSet[], exercises: Map<ID, Exercise>, now = Date.now()): GymStats {
  const s = calc.gymStats(range, toWireWorkouts(workouts, sets), toWireExercises(exercises), now)
  const setById = new Map(sets.map((x) => [x.id, x]))
  return {
    workouts: s.workouts,
    volume: s.volume,
    avgDurationMs: s.avg_duration_ms,
    prs: s.prs,
    lifts: s.lifts.map((l) => liftFromShared(l, exercises, setById)),
    muscles: s.muscles.map((m) => ({ group: m.group, setsPerWeek: m.sets_per_week })),
    mostTrained: s.most_trained.map((m) => ({ exercise: exercises.get(m.exercise.id)!, sessions: m.sessions })),
    weeks: s.weeks,
    setsPerWeek: s.sets_per_week,
    progress: {
      exercises: s.progress.exercises.map((p) => ({
        exercise: exercises.get(p.exercise.id)!, ratePerMonth: p.rate_per_month, sessions: p.sessions,
        from: Date.parse(p.from), to: Date.parse(p.to),
      })),
      muscles: s.progress.muscles.map((m) => ({ group: m.group, ratePerMonth: m.rate_per_month, exercises: m.exercises })),
    },
  }
}

// ---------- Home: weekly load and streak ----------

export const GYM_ASSUMED_RPE: number = calc.GYM_ASSUMED_RPE

export interface WeekLoad {
  /** Monday 00:00 Europe/Madrid, epoch ms. */
  start: number
  load: number
  sessions: number
}

/** Workouts here have no sets attached: load and streak only look at start and end times. */
const bareWorkouts = (workouts: Workout[]) => toWireWorkouts(workouts, [])

export function weeklyLoad(workouts: Workout[], now: number, weeks = 8): WeekLoad[] {
  return calc.weeklyLoad(bareWorkouts(workouts), now, weeks).map((w) => ({ start: Date.parse(w.start), load: w.load, sessions: w.sessions }))
}

export const weekStreak = (workouts: Workout[], now: number): number => calc.weekStreak(bareWorkouts(workouts), now)
