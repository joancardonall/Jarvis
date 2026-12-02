// The sync contract with Jarvis (docs/GYM_APP.md, "Contracte tècnic"): wire types, limits, validation of what the
// server sends and the local ↔ wire mappers. This is the only file that knows both shapes.
//
// Everything that arrives from the server is untrusted: it is validated here field by field, and an item that
// does not match the contract is dropped instead of being stored.

import type {
  CatalogStatus,
  Exercise,
  ExerciseKind,
  MuscleGroup,
  SetKind,
  Template,
  Workout,
  WorkoutSet,
} from '../db/schema'
import { MAX_WIRE_INSTANT, clampInstant } from './clock'

// ---------- Limits (POST /api/v1/gym/sync and GET /api/v1/gym/changes) ----------

export const MAX_EXERCISES_PER_REQUEST = 200
export const MAX_TEMPLATES_PER_REQUEST = 100
export const MAX_WORKOUTS_PER_REQUEST = 25
export const MAX_SETS_PER_WORKOUT = 300
/** Server limit for the sync body. */
export const MAX_SYNC_BODY_BYTES = 256 * 1024
/** What the app actually allows itself per request: well under the server limit. */
export const SYNC_BODY_BUDGET_BYTES = 192 * 1024
/** Page size requested from GET /changes (contract: 1–200). */
export const CHANGES_PAGE_LIMIT = 200

// ---------- Enums ----------

export const MUSCLE_VALUES: readonly MuscleGroup[] = [
  'chest', 'shoulders', 'triceps', 'biceps', 'lats', 'upper_back', 'traps',
  'quads', 'hamstrings', 'glutes', 'calves', 'core', 'full_body', 'other',
]
export const EXERCISE_KIND_VALUES: readonly ExerciseKind[] = ['weight_reps', 'bodyweight_plus', 'reps_only', 'duration']
export const CATALOG_STATUS_VALUES: readonly CatalogStatus[] = ['active', 'archived']
export const WORKOUT_STATUS_VALUES = ['done', 'discarded'] as const
export const SOURCE_VALUES = ['app', 'hevy'] as const
export const SET_KIND_VALUES: readonly SetKind[] = ['normal', 'warmup', 'drop', 'failure']

/** Lengths the app enforces on its own inputs: the server's limits (src/gym.js and migration 006). */
export const MAX_NAME_LENGTH = 100
export const MAX_NOTES_LENGTH = 2000

/** Ranges the server accepts for set values (src/gym.js). The app clamps what the user types into them. */
export const SET_LIMITS = { weightKg: { min: -500, max: 1000 }, reps: { min: 0, max: 1000 }, seconds: { min: 0, max: 86_400 } } as const
/** Template limits of the server: sets per exercise and exercises per template. */
export const MAX_TEMPLATE_SETS = 20
export const MAX_TEMPLATE_EXERCISES = 50
/** Rest used locally when the server has none (`rest_seconds: null`, e.g. an exercise created by the importer). */
export const FALLBACK_REST_SECONDS = 180

// ---------- Wire types ----------

export interface WireExercise {
  id: string
  name: string
  kind: ExerciseKind
  muscle_group: MuscleGroup
  secondary_muscles: MuscleGroup[] | null
  rest_seconds: number | null
  status: CatalogStatus
  updated_at: string
}

export interface WireTemplateExercise {
  exercise_id: string
  sets: number
  rest_seconds: number | null
}

export interface WireTemplate {
  id: string
  name: string
  folder: string | null
  exercises: WireTemplateExercise[]
  status: CatalogStatus
  updated_at: string
}

export interface WireSet {
  id: string
  exercise_id: string
  exercise_order: number
  set_number: number
  kind: SetKind
  weight_kg: number | null
  reps: number | null
  seconds: number | null
  rpe: number | null
  notes: string | null
  completed_at: string | null
}

export interface WireWorkout {
  id: string
  name: string
  started_at: string
  ended_at: string | null
  template_id: string | null
  notes: string | null
  source: (typeof SOURCE_VALUES)[number]
  external_id: string | null
  status: (typeof WORKOUT_STATUS_VALUES)[number]
  updated_at: string
  sets: WireSet[]
}

export interface SyncRequestBody {
  exercises?: WireExercise[]
  templates?: WireTemplate[]
  workouts?: WireWorkout[]
}

export type WireItemType = 'exercise' | 'template' | 'workout'

export interface SyncResponse {
  accepted: { exercises: string[]; templates: string[]; workouts: string[] }
  stale: { exercises: string[]; templates: string[]; workouts: string[] }
  rejected: { type: WireItemType; id: string; reason: string }[]
  server_time: string | null
}

export interface ChangesPage {
  exercises: WireExercise[]
  templates: WireTemplate[]
  workouts: WireWorkout[]
  next_cursor: string | null
  has_more: boolean
  /** Items in the page that failed validation and were dropped. */
  dropped: number
}

// ---------- Primitive checks ----------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Strings from the server: generous upper bounds, only to keep junk out of the local database.
const MAX_INCOMING_TEXT = 10_000

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v)
const isText = (v: unknown, max = MAX_INCOMING_TEXT): v is string => typeof v === 'string' && v.length <= max
const isNonEmptyText = (v: unknown, max = MAX_INCOMING_TEXT): v is string => isText(v, max) && v.trim().length > 0
const isOneOf = <T extends string>(v: unknown, list: readonly T[]): v is T => typeof v === 'string' && (list as readonly string[]).includes(v)
const isInt = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max
const isNum = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
const isRpe = (v: unknown): v is number => isNum(v, 1, 10) && Number.isInteger((v as number) * 2)

/** Parses an ISO-8601 instant into epoch ms; undefined when it is not a valid date string. */
export function parseInstant(v: unknown): number | undefined {
  if (typeof v !== 'string' || v.length > 40 || !/^\d{4}-\d{2}-\d{2}T/.test(v)) return undefined
  const t = Date.parse(v)
  return Number.isFinite(t) ? t : undefined
}
export const toInstant = (ms: number): string => new Date(ms).toISOString()

const nullable = <T>(v: unknown, check: (x: unknown) => x is T): v is T | null => v === null || check(v)

// ---------- Validation of incoming items ----------

export function validateExercise(v: unknown): WireExercise | null {
  if (!isObj(v)) return null
  const secondary = v.secondary_muscles
  const secondaryOk = secondary === null || (Array.isArray(secondary) && secondary.length <= MUSCLE_VALUES.length &&
    secondary.every((m) => isOneOf(m, MUSCLE_VALUES)))
  if (!isUuid(v.id) || !isNonEmptyText(v.name) || !isOneOf(v.kind, EXERCISE_KIND_VALUES) ||
      !isOneOf(v.muscle_group, MUSCLE_VALUES) || !secondaryOk || !nullable(v.rest_seconds, (x): x is number => isInt(x, 0, 86_400)) ||
      !isOneOf(v.status, CATALOG_STATUS_VALUES) || parseInstant(v.updated_at) === undefined) {
    return null
  }
  return {
    id: v.id, name: v.name, kind: v.kind, muscle_group: v.muscle_group,
    secondary_muscles: secondary === null ? null : [...(secondary as MuscleGroup[])],
    rest_seconds: v.rest_seconds, status: v.status, updated_at: v.updated_at as string,
  }
}

function validateTemplateExercise(v: unknown): WireTemplateExercise | null {
  if (!isObj(v) || !isUuid(v.exercise_id) || !isInt(v.sets, 0, 100) ||
      !nullable(v.rest_seconds, (x): x is number => isInt(x, 0, 86_400))) {
    return null
  }
  return { exercise_id: v.exercise_id, sets: v.sets, rest_seconds: v.rest_seconds }
}

export function validateTemplate(v: unknown): WireTemplate | null {
  if (!isObj(v) || !isUuid(v.id) || !isNonEmptyText(v.name) || !nullable(v.folder, (x): x is string => isText(x)) ||
      !Array.isArray(v.exercises) || v.exercises.length > 500 || !isOneOf(v.status, CATALOG_STATUS_VALUES) ||
      parseInstant(v.updated_at) === undefined) {
    return null
  }
  const exercises = v.exercises.map(validateTemplateExercise)
  if (exercises.some((e) => e === null)) return null
  return {
    id: v.id, name: v.name, folder: v.folder, exercises: exercises as WireTemplateExercise[],
    status: v.status, updated_at: v.updated_at as string,
  }
}

function validateSet(v: unknown): WireSet | null {
  if (!isObj(v)) return null
  const completedOk = v.completed_at === null || parseInstant(v.completed_at) !== undefined
  if (!isUuid(v.id) || !isUuid(v.exercise_id) || !isInt(v.exercise_order, 0, 10_000) || !isInt(v.set_number, 0, 10_000) ||
      !isOneOf(v.kind, SET_KIND_VALUES) ||
      !nullable(v.weight_kg, (x): x is number => isNum(x, SET_LIMITS.weightKg.min, SET_LIMITS.weightKg.max)) ||
      !nullable(v.reps, (x): x is number => isInt(x, 0, 100_000)) ||
      !nullable(v.seconds, (x): x is number => isInt(x, 0, 1_000_000)) || !nullable(v.rpe, isRpe) ||
      !nullable(v.notes, (x): x is string => isText(x)) || !completedOk) {
    return null
  }
  return {
    id: v.id, exercise_id: v.exercise_id, exercise_order: v.exercise_order, set_number: v.set_number, kind: v.kind,
    weight_kg: v.weight_kg, reps: v.reps, seconds: v.seconds, rpe: v.rpe, notes: v.notes,
    completed_at: v.completed_at as string | null,
  }
}

export function validateWorkout(v: unknown): WireWorkout | null {
  if (!isObj(v)) return null
  const endedOk = v.ended_at === null || parseInstant(v.ended_at) !== undefined
  if (!isUuid(v.id) || !isNonEmptyText(v.name) || parseInstant(v.started_at) === undefined || !endedOk ||
      !nullable(v.template_id, isUuid) || !nullable(v.notes, (x): x is string => isText(x)) ||
      !isOneOf(v.source, SOURCE_VALUES) || !nullable(v.external_id, (x): x is string => isText(x, 200)) ||
      !isOneOf(v.status, WORKOUT_STATUS_VALUES) || parseInstant(v.updated_at) === undefined ||
      !Array.isArray(v.sets) || v.sets.length > 2000) {
    return null
  }
  const sets = v.sets.map(validateSet)
  if (sets.some((s) => s === null)) return null
  return {
    id: v.id, name: v.name, started_at: v.started_at as string, ended_at: v.ended_at as string | null,
    template_id: v.template_id, notes: v.notes, source: v.source, external_id: v.external_id, status: v.status,
    updated_at: v.updated_at as string, sets: sets as WireSet[],
  }
}

function idList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter(isUuid) : []
}

const REASON = /^[a-z0-9_]{1,64}$/

/** Validates a 200 response of POST /sync. Returns null when it is not the documented shape at all. */
export function parseSyncResponse(v: unknown): SyncResponse | null {
  if (!isObj(v) || !isObj(v.accepted) || !isObj(v.stale)) return null
  const rejected = Array.isArray(v.rejected) ? v.rejected : []
  return {
    accepted: { exercises: idList(v.accepted.exercises), templates: idList(v.accepted.templates), workouts: idList(v.accepted.workouts) },
    stale: { exercises: idList(v.stale.exercises), templates: idList(v.stale.templates), workouts: idList(v.stale.workouts) },
    rejected: rejected.flatMap((r) =>
      isObj(r) && isOneOf(r.type, ['exercise', 'template', 'workout'] as const) && isUuid(r.id)
        ? [{ type: r.type, id: r.id, reason: typeof r.reason === 'string' && REASON.test(r.reason) ? r.reason : 'rejected' }]
        : [],
    ),
    server_time: typeof v.server_time === 'string' ? v.server_time : null,
  }
}

/** Validates a 200 response of GET /changes. Invalid items are dropped and counted. */
export function parseChangesPage(v: unknown): ChangesPage | null {
  if (!isObj(v) || typeof v.has_more !== 'boolean') return null
  let dropped = 0
  const pick = <T>(list: unknown, check: (x: unknown) => T | null): T[] => {
    if (!Array.isArray(list)) return []
    return list.flatMap((item) => {
      const ok = check(item)
      if (!ok) dropped++
      return ok ? [ok] : []
    })
  }
  const exercises = pick(v.exercises, validateExercise)
  const templates = pick(v.templates, validateTemplate)
  const workouts = pick(v.workouts, validateWorkout)
  const cursor = typeof v.next_cursor === 'string' && v.next_cursor.length > 0 && v.next_cursor.length <= 2000 ? v.next_cursor : null
  return { exercises, templates, workouts, next_cursor: cursor, has_more: v.has_more, dropped }
}

// ---------- Local → wire ----------
//
// Every instant goes through `clampInstant`: a phone clock set to a date outside 1990–2100 would otherwise produce
// an item the server refuses for ever. Only instants are adjusted here; weights, reps and seconds are sent exactly
// as stored (the app keeps them within the server ranges when they are typed, see SET_LIMITS).

export function exerciseToWire(e: Exercise): WireExercise {
  return {
    id: e.id,
    name: e.name,
    kind: e.kind,
    muscle_group: e.muscleGroup,
    secondary_muscles: e.secondaryMuscles ? [...e.secondaryMuscles] : null,
    rest_seconds: e.restSeconds,
    status: e.status,
    updated_at: toInstant(clampInstant(e.updatedAt)),
  }
}

export function templateToWire(t: Template): WireTemplate {
  return {
    id: t.id,
    name: t.name,
    folder: t.folder ?? null,
    exercises: t.exercises.map((x) => ({ exercise_id: x.exerciseId, sets: x.sets, rest_seconds: x.restSeconds ?? null })),
    status: t.status,
    updated_at: toInstant(clampInstant(t.updatedAt)),
  }
}

/** Earliest and latest completion time a set of a workout may have: its start and its end. */
export interface CompletionBounds {
  from: number
  to: number
}

/**
 * One set. `completed_at` is set only for a done set (for the server and the shared calculations that is what
 * makes a set count). With `bounds`, the completion time is kept within the workout's start and end.
 */
export function setToWire(s: WorkoutSet, bounds?: CompletionBounds): WireSet {
  const done = s.done && s.completedAt !== undefined
  const completedAt = done ? clampInstant(s.completedAt!) : undefined
  return {
    id: s.id,
    exercise_id: s.exerciseId,
    exercise_order: s.exerciseOrder,
    set_number: s.setNumber,
    kind: s.kind ?? 'normal',
    weight_kg: s.weight ?? null,
    reps: s.reps ?? null,
    seconds: s.seconds ?? null,
    rpe: s.rpe ?? null,
    notes: s.notes ?? null,
    completed_at:
      completedAt === undefined ? null : toInstant(bounds ? Math.min(bounds.to, Math.max(bounds.from, completedAt)) : completedAt),
  }
}

/** A set row carries at least one value (weight, reps or seconds). */
export const hasAnyValue = (s: Pick<WorkoutSet, 'weight' | 'reps' | 'seconds'>): boolean =>
  s.weight !== undefined || s.reps !== undefined || s.seconds !== undefined

/**
 * A finished (or discarded) workout with its sets. The in-progress workout is never uploaded, so `active` returns
 * null. Done sets go with their completion time; a not-done row that holds values (e.g. one another client sent
 * without `completed_at`) goes with `completed_at: null`, so it is kept but never counted; an empty row is a
 * local placeholder of the editor and is not sent.
 *
 * The server refuses a workout that ends before it starts (it happens when the clock is corrected backwards during
 * a session), so the end sent is never before the start, and every completion time lies between the two.
 */
export function workoutToWire(w: Workout, sets: WorkoutSet[]): WireWorkout | null {
  if (w.status === 'active') return null
  const startedAt = clampInstant(w.startedAt)
  const endedAt = w.endedAt === undefined ? undefined : Math.max(startedAt, clampInstant(w.endedAt))
  const bounds: CompletionBounds = { from: startedAt, to: endedAt ?? MAX_WIRE_INSTANT }
  return {
    id: w.id,
    name: w.name,
    started_at: toInstant(startedAt),
    ended_at: endedAt === undefined ? null : toInstant(endedAt),
    template_id: w.templateId ?? null,
    notes: w.notes ?? null,
    source: w.source,
    external_id: w.externalId ?? null,
    status: w.status,
    updated_at: toInstant(clampInstant(w.updatedAt)),
    sets: sets
      .filter((s) => s.workoutId === w.id && (s.done || hasAnyValue(s)))
      .sort((a, b) => a.exerciseOrder - b.exerciseOrder || a.setNumber - b.setNumber)
      .map((s) => setToWire(s, bounds)),
  }
}

// ---------- Wire → local (input must have passed validation) ----------

const optional = <T>(v: T | null): T | undefined => (v === null ? undefined : v)

export function exerciseFromWire(e: WireExercise): Exercise {
  return {
    id: e.id,
    name: e.name,
    kind: e.kind,
    muscleGroup: e.muscle_group,
    secondaryMuscles: optional(e.secondary_muscles),
    restSeconds: e.rest_seconds ?? FALLBACK_REST_SECONDS,
    status: e.status,
    updatedAt: parseInstant(e.updated_at)!,
  }
}

export function templateFromWire(t: WireTemplate): Template {
  return {
    id: t.id,
    name: t.name,
    folder: optional(t.folder),
    exercises: t.exercises.map((x) => ({ exerciseId: x.exercise_id, sets: x.sets, restSeconds: optional(x.rest_seconds) })),
    status: t.status,
    updatedAt: parseInstant(t.updated_at)!,
  }
}

export function workoutFromWire(w: WireWorkout): { workout: Workout; sets: WorkoutSet[] } {
  return {
    workout: {
      id: w.id,
      name: w.name,
      startedAt: parseInstant(w.started_at)!,
      endedAt: w.ended_at === null ? undefined : parseInstant(w.ended_at),
      templateId: optional(w.template_id),
      notes: optional(w.notes),
      source: w.source,
      externalId: optional(w.external_id),
      status: w.status,
      updatedAt: parseInstant(w.updated_at)!,
    },
    sets: w.sets.map((s) => ({
      id: s.id,
      workoutId: w.id,
      exerciseId: s.exercise_id,
      exerciseOrder: s.exercise_order,
      setNumber: s.set_number,
      kind: s.kind,
      weight: optional(s.weight_kg),
      reps: optional(s.reps),
      seconds: optional(s.seconds),
      rpe: optional(s.rpe),
      notes: optional(s.notes),
      // Done means completed for the server (`completed_at` set): a set without it is kept but never counted.
      done: s.completed_at !== null,
      completedAt: s.completed_at === null ? undefined : parseInstant(s.completed_at),
    })),
  }
}

/** Byte length of a value once serialised as JSON (UTF-8). */
export const jsonBytes = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v)).length
