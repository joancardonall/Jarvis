import type { ExerciseKind, MuscleGroup } from '../db/schema'
import { MUSCLE_GROUPS } from '../calc'

// Muscle groups, their labels and the name normalisation come from the shared catalogue (src/gym-catalog.js,
// through src/calc). Only the app's own display texts live here.
export { MUSCLE_GROUPS, nameKey, normalizeName } from '../calc'

export const EXERCISE_KINDS: { value: ExerciseKind; label: string }[] = [
  { value: 'weight_reps', label: 'Weight × reps' },
  { value: 'bodyweight_plus', label: 'Bodyweight + kg' },
  { value: 'reps_only', label: 'Reps only' },
  { value: 'duration', label: 'Duration' },
]

export const muscleLabel = (g: MuscleGroup) => MUSCLE_GROUPS.find((m) => m.value === g)?.label ?? 'Other'
