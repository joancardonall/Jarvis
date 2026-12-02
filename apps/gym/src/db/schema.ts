// Local data model of Jarvis Gym. Jarvis (the server) is the source of truth; IndexedDB on the phone holds a
// copy plus the outbox of changes not yet uploaded. IDs are client-generated UUID v4 strings, which the server
// also uses as idempotency keys. Timestamps are epoch milliseconds locally and ISO-8601 UTC on the wire
// (see src/sync/wire.ts). Nothing is ever hard-deleted: "delete" sets a status and lists hide it.

export type ID = string

export type MuscleGroup =
  | 'chest'
  | 'shoulders'
  | 'triceps'
  | 'biceps'
  | 'lats'
  | 'upper_back'
  | 'traps'
  | 'quads'
  | 'hamstrings'
  | 'glutes'
  | 'calves'
  | 'core'
  | 'full_body'
  | 'other'

/** How a set is recorded. */
export type ExerciseKind =
  | 'weight_reps' // 90 kg × 6
  | 'bodyweight_plus' // +25 kg × 6 (weighted dips, pull-ups)
  | 'reps_only' // 12 reps
  | 'duration' // seconds

export type CatalogStatus = 'active' | 'archived'

export interface Exercise {
  id: ID
  name: string
  muscleGroup: MuscleGroup
  /**
   * Helper muscles that get a half set for every working set (dips → shoulders, triceps). Undefined = use the
   * name-based guess (`guessHelpers`); an explicit array, even empty, is the user's choice.
   */
  secondaryMuscles?: MuscleGroup[]
  kind: ExerciseKind
  /** Default rest after each set, in seconds. */
  restSeconds: number
  status: CatalogStatus
  updatedAt: number
}

export interface TemplateExercise {
  exerciseId: ID
  sets: number
  restSeconds?: number
}

export interface Template {
  id: ID
  name: string
  folder?: string
  exercises: TemplateExercise[]
  status: CatalogStatus
  updatedAt: number
}

/**
 * `active` = in progress. It exists only on this phone and is never uploaded; "Finish" turns it into `done` and
 * puts it in the outbox. `discarded` = deleted by the user (kept, hidden).
 */
export type WorkoutStatus = 'active' | 'done' | 'discarded'

export interface Workout {
  id: ID
  name: string
  startedAt: number
  /** Undefined while the workout is in progress. */
  endedAt?: number
  templateId?: ID
  notes?: string
  source: 'app' | 'hevy'
  /** Stable key from an import (Hevy: `hevy:<start in UTC>`), set by the server-side importer. */
  externalId?: string
  status: WorkoutStatus
  updatedAt: number
}

/** Set types: normal (numbered), W = warm-up, D = drop set, F = failure. */
export type SetKind = 'normal' | 'warmup' | 'drop' | 'failure'

export interface WorkoutSet {
  id: ID
  workoutId: ID
  exerciseId: ID
  /** Position of the exercise within the workout. */
  exerciseOrder: number
  /** Position of the set within the exercise (all kinds), starting at 1. */
  setNumber: number
  kind?: SetKind
  /** kg. For bodyweight_plus this is the added weight. */
  weight?: number
  reps?: number
  seconds?: number
  rpe?: number
  notes?: string
  /**
   * Done (completed). In the in-progress workout, the checkbox. In a finished workout, a row is done exactly when it
   * holds the values its exercise needs (src/gym/workouts.ts, hasRequiredValues). From the server: `completed_at`
   * is set. Only done sets count anywhere and get a `completedAt`.
   */
  done: boolean
  completedAt?: number
}

// ---------- Outbox ----------

export type OutboxType = 'exercise' | 'template' | 'workout'

/**
 * One entry per item waiting to be uploaded. It references the item; the current version is read at upload time.
 * `rev` grows on every new local change, so an upload acknowledged for an older revision never removes a newer one.
 */
export interface OutboxEntry {
  /** `${type}:${id}` */
  key: string
  type: OutboxType
  id: ID
  rev: number
  enqueuedAt: number
  /** `rejected` = the server refused it. Kept and shown to the user; not retried until the user asks or edits it. */
  state: 'pending' | 'rejected'
  reason?: string
  /**
   * The server answered `unknown_exercise` for this revision and the app already queued the missing exercises once
   * (src/sync/rejections.ts). A second such answer marks it rejected. Cleared by any new revision.
   */
  repairTried?: boolean
}

// ---------- Meta (key/value) ----------

export interface MetaEntry {
  key: string
  value: unknown
}

/** ID of the workout currently in progress, if any. */
export const META_ACTIVE_WORKOUT = 'activeWorkoutId'
/** Running rest timer: { setId, endsAt, total } (ms timestamps / seconds). */
export const META_ACTIVE_REST = 'activeRest'
/** Exercise IDs pinned to the Home strength card. */
export const META_PINNED_LIFTS = 'pinnedLifts'
/** Opaque cursor of GET /api/v1/gym/changes. */
export const META_SYNC_CURSOR = 'syncCursor'
/** { at: number } of the last complete sync (upload + download). */
export const META_LAST_SYNC = 'lastSync'
/** Registered OAuth client: { clientId, redirectUri }. */
export const META_OAUTH_CLIENT = 'oauthClient'
/** Tokens: { accessToken, refreshToken, expiresAt }. Never logged, never put in a URL. */
export const META_OAUTH_TOKENS = 'oauthTokens'
/** Sign-in in progress: { state, verifier, redirectUri, createdAt }. One use, expires after 10 minutes. */
export const META_OAUTH_PENDING = 'oauthPending'

export interface ActiveRest {
  setId: ID
  endsAt: number
  total: number
}
