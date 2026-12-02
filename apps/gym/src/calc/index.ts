// The only entry point to the training calculations (e1RM, records, volume, sets per muscle, progress rates,
// muscle guesses). The rest of the app imports from '../calc' and never from the files inside this folder.
//
// Planned swap: these TypeScript copies of SUPER TRACKER's code will be replaced by the shared plain-JS module
// `src/gym-calc.js` at the repo root, which takes wire-shaped (snake_case) inputs. When that happens, this file
// becomes the adapter: map local records with the functions in src/sync/wire.ts and call the shared module,
// keeping the exported names below unchanged.

export { E1RM_MAX_REPS, e1rm, setE1rm, volume } from './e1rm'
export { HELPER_SET, TRACKED_MUSCLES, guessHelpers, guessKind, guessMuscleGroup, helperMuscles } from './muscles'
export {
  PROGRESS_MIN_SESSIONS,
  PROGRESS_MIN_SPAN_DAYS,
  PROGRESS_SHRINK,
  PR_LABEL,
  RANGE_DAYS,
  computePRs,
  exerciseSeries,
  gymStats,
  liftTrend,
  progressRates,
} from './stats'
export type {
  ExerciseProgress,
  GymStats,
  LiftSummary,
  MuscleProgress,
  PREvent,
  PRKind,
  RangeKey,
  SessionPoint,
} from './stats'
