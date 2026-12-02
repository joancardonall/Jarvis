import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/db'
import type { Exercise, ID, Workout, WorkoutSet } from '../db/schema'
import { computePRs, type PREvent } from '../calc'

export interface GymData {
  /** Finished workouts only (no in-progress, no discarded). */
  workouts: Workout[]
  /** Completed sets of those workouts. */
  sets: WorkoutSet[]
  /** Every exercise, archived ones included (old workouts still refer to them). */
  exercises: Map<ID, Exercise>
  prs: PREvent[]
  prBySet: Map<ID, PREvent>
  prCountByWorkout: Map<ID, number>
}

/**
 * Keeps only what the statistics should see: finished workouts and their completed sets. "Finished" is the rule of
 * the shared module (src/gym-calc.js): status `done` AND an end time. A `done` workout without `ended_at` (which
 * only a client other than this app could send) is ignored here exactly as the shared calculations and the coach
 * ignore it, so every screen agrees with them.
 */
export function finishedOnly(workouts: Workout[], sets: WorkoutSet[]): { workouts: Workout[]; sets: WorkoutSet[] } {
  const done = workouts.filter((w) => w.status === 'done' && w.endedAt !== undefined)
  const ids = new Set(done.map((w) => w.id))
  return { workouts: done, sets: sets.filter((s) => s.done && ids.has(s.workoutId)) }
}

/** Reads every finished gym record from IndexedDB and derives the PRs. */
export async function loadGymData(): Promise<GymData> {
  const [allWorkouts, allSets, exList] = await Promise.all([db.workouts.toArray(), db.sets.toArray(), db.exercises.toArray()])
  const { workouts, sets } = finishedOnly(allWorkouts, allSets)
  const exercises = new Map(exList.map((e) => [e.id, e]))
  const prs = computePRs(workouts, sets, exercises)
  const prCountByWorkout = new Map<ID, number>()
  for (const p of prs) prCountByWorkout.set(p.workoutId, (prCountByWorkout.get(p.workoutId) ?? 0) + p.kinds.length)
  return { workouts, sets, exercises, prs, prBySet: new Map(prs.map((p) => [p.setId, p])), prCountByWorkout }
}

/** Every finished gym record plus derived PRs. Recomputes whenever gym data changes. */
export function useGymData(): GymData | undefined {
  return useLiveQuery(loadGymData)
}
