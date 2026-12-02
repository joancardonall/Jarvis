import { db } from '../db/db'
import type { Exercise, ID, Workout, WorkoutSet } from '../db/schema'
import { bestSet as sharedBestSet, volume } from '../calc'
import { finishedOnly } from './useGymData'

export interface ExerciseBlock {
  exercise: Exercise
  sets: WorkoutSet[]
}

export interface WorkoutSummary {
  workout: Workout
  blocks: ExerciseBlock[]
  volume: number
  durationMs: number
}

/** Groups sets into ordered exercise blocks. */
export function blocksOf(sets: WorkoutSet[], exercises: Map<ID, Exercise>): ExerciseBlock[] {
  const byOrder = new Map<number, WorkoutSet[]>()
  for (const s of sets) byOrder.set(s.exerciseOrder, [...(byOrder.get(s.exerciseOrder) ?? []), s])
  return [...byOrder.entries()]
    .sort((a, b) => a[0] - b[0])
    .flatMap(([, ss]) => {
      const exercise = exercises.get(ss[0].exerciseId)
      return exercise ? [{ exercise, sets: ss.sort((a, b) => a.setNumber - b.setNumber) }] : []
    })
}

export function summarize(workout: Workout, sets: WorkoutSet[], exercises: Map<ID, Exercise>): WorkoutSummary {
  return {
    workout,
    blocks: blocksOf(sets, exercises),
    volume: volume(sets),
    durationMs: (workout.endedAt ?? workout.startedAt) - workout.startedAt,
  }
}

/** The History list: a summary of every finished workout, newest first. */
export async function loadHistory(): Promise<WorkoutSummary[]> {
  const [allWorkouts, allSets, exercises] = await Promise.all([db.workouts.toArray(), db.sets.toArray(), db.exercises.toArray()])
  const { workouts, sets } = finishedOnly(allWorkouts, allSets)
  const exMap = new Map(exercises.map((e) => [e.id, e]))
  const byWorkout = new Map<string, WorkoutSet[]>()
  for (const s of sets) byWorkout.set(s.workoutId, [...(byWorkout.get(s.workoutId) ?? []), s])
  return workouts.map((w) => summarize(w, byWorkout.get(w.id) ?? [], exMap)).sort((a, b) => b.workout.startedAt - a.workout.startedAt)
}

/**
 * The set shown as "best" of a block (shared rule, src/gym-calc.js): highest e1RM, else heaviest, else most reps.
 * Warm-ups are left out, unless the block has only warm-ups: then the best of those is shown.
 */
export function bestSet(block: ExerciseBlock): WorkoutSet | undefined {
  return sharedBestSet(block.exercise, block.sets)
}
