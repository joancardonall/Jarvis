import type { ExerciseKind, WorkoutSet } from '../db/schema'

/** Above this many reps the estimate is unreliable (45 kg × 30 would "estimate" 231 kg), so none is given. */
export const E1RM_MAX_REPS = 12

/**
 * Estimated one-rep max, Brzycki formula: weight × 36 / (37 − reps).
 * Matches Strong's numbers (90 kg × 6 → 105, 80 kg × 10 → 107). Only for loaded sets of 1–12 reps.
 */
export function e1rm(weight: number | undefined, reps: number | undefined): number | undefined {
  if (!weight || !reps || reps < 1 || reps > E1RM_MAX_REPS) return undefined
  if (reps === 1) return weight
  return (weight * 36) / (37 - reps)
}

/** e1RM for a set, or undefined when it doesn't apply (bodyweight-plus, warm-ups, no load). */
export function setE1rm(set: Pick<WorkoutSet, 'weight' | 'reps' | 'kind'>, kind: ExerciseKind): number | undefined {
  if (kind !== 'weight_reps' || set.kind === 'warmup') return undefined
  return e1rm(set.weight, set.reps)
}

/** Total lifted weight (kg × reps) of completed non-warm-up sets. */
export function volume(sets: Pick<WorkoutSet, 'weight' | 'reps' | 'kind' | 'done'>[]): number {
  return sets.reduce((sum, s) => (s.done && s.kind !== 'warmup' ? sum + (s.weight ?? 0) * (s.reps ?? 0) : sum), 0)
}
