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

/** Keeps only what the statistics should see: finished workouts and their completed sets. */
export function finishedOnly(workouts: Workout[], sets: WorkoutSet[]): { workouts: Workout[]; sets: WorkoutSet[] } {
  // A finished workout without an end time (possible in imported data) still counts; it gets a zero duration.
  const done = workouts.filter((w) => w.status === 'done').map((w) => (w.endedAt === undefined ? { ...w, endedAt: w.startedAt } : w))
  const ids = new Set(done.map((w) => w.id))
  return { workouts: done, sets: sets.filter((s) => s.done && ids.has(s.workoutId)) }
}

/** Every finished gym record plus derived PRs. Recomputes whenever gym data changes. */
export function useGymData(): GymData | undefined {
  return useLiveQuery(async () => {
    const [allWorkouts, allSets, exList] = await Promise.all([db.workouts.toArray(), db.sets.toArray(), db.exercises.toArray()])
    const { workouts, sets } = finishedOnly(allWorkouts, allSets)
    const exercises = new Map(exList.map((e) => [e.id, e]))
    const prs = computePRs(workouts, sets, exercises)
    const prCountByWorkout = new Map<ID, number>()
    for (const p of prs) prCountByWorkout.set(p.workoutId, (prCountByWorkout.get(p.workoutId) ?? 0) + p.kinds.length)
    return { workouts, sets, exercises, prs, prBySet: new Map(prs.map((p) => [p.setId, p])), prCountByWorkout }
  })
}
