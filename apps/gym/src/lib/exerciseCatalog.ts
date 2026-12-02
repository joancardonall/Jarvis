import type { ExerciseKind, MuscleGroup } from '../db/schema'

/** Display labels and regions of the muscle groups, in the order used everywhere in the UI. */
export const MUSCLE_GROUPS: { value: MuscleGroup; label: string; region: string }[] = [
  { value: 'chest', label: 'Chest', region: 'Push' },
  { value: 'shoulders', label: 'Shoulders', region: 'Push' },
  { value: 'triceps', label: 'Triceps', region: 'Push' },
  { value: 'lats', label: 'Lats', region: 'Pull' },
  { value: 'upper_back', label: 'Upper back', region: 'Pull' },
  { value: 'traps', label: 'Traps', region: 'Pull' },
  { value: 'biceps', label: 'Biceps', region: 'Pull' },
  { value: 'quads', label: 'Quads', region: 'Legs' },
  { value: 'hamstrings', label: 'Hamstrings', region: 'Legs' },
  { value: 'glutes', label: 'Glutes', region: 'Legs' },
  { value: 'calves', label: 'Calves', region: 'Legs' },
  { value: 'core', label: 'Core', region: 'Other' },
  { value: 'full_body', label: 'Full body', region: 'Other' },
  { value: 'other', label: 'Other', region: 'Other' },
]

export const EXERCISE_KINDS: { value: ExerciseKind; label: string }[] = [
  { value: 'weight_reps', label: 'Weight × reps' },
  { value: 'bodyweight_plus', label: 'Bodyweight + kg' },
  { value: 'reps_only', label: 'Reps only' },
  { value: 'duration', label: 'Duration' },
]

export const muscleLabel = (g: MuscleGroup) => MUSCLE_GROUPS.find((m) => m.value === g)?.label ?? 'Other'

export const normalizeName = (name: string) => name.trim().replace(/\s+/g, ' ')
export const nameKey = (name: string) => normalizeName(name).toLowerCase()
