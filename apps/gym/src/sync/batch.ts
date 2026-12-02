// Splits the outbox into POST /sync requests that respect the contract limits. Pure: no I/O.

import type { OutboxType } from '../db/schema'
import {
  MAX_EXERCISES_PER_REQUEST,
  MAX_SETS_PER_WORKOUT,
  MAX_TEMPLATES_PER_REQUEST,
  MAX_WORKOUTS_PER_REQUEST,
  SYNC_BODY_BUDGET_BYTES,
  jsonBytes,
  type SyncRequestBody,
  type WireExercise,
  type WireTemplate,
  type WireWorkout,
} from './wire'

export type BatchItem =
  | { type: 'exercise'; key: string; rev: number; wire: WireExercise }
  | { type: 'template'; key: string; rev: number; wire: WireTemplate }
  | { type: 'workout'; key: string; rev: number; wire: WireWorkout }

export interface Batch {
  body: SyncRequestBody
  items: BatchItem[]
  bytes: number
}

export interface BatchPlan {
  batches: Batch[]
  /** Items that can never be sent as they are (too many sets, or bigger than a whole request). */
  tooLarge: { item: BatchItem; reason: 'too_many_sets' | 'too_large' }[]
}

export interface BatchLimits {
  exercises: number
  templates: number
  workouts: number
  setsPerWorkout: number
  bytes: number
}

export const CONTRACT_LIMITS: BatchLimits = {
  exercises: MAX_EXERCISES_PER_REQUEST,
  templates: MAX_TEMPLATES_PER_REQUEST,
  workouts: MAX_WORKOUTS_PER_REQUEST,
  setsPerWorkout: MAX_SETS_PER_WORKOUT,
  bytes: SYNC_BODY_BUDGET_BYTES,
}

const TYPE_ORDER: Record<OutboxType, number> = { exercise: 0, template: 1, workout: 2 }
// Upper bound of the JSON skeleton around the items: {"exercises":[],"templates":[],"workouts":[]}
const SKELETON_BYTES = jsonBytes({ exercises: [], templates: [], workouts: [] })

/**
 * Exercises go first, then templates, then workouts, and requests are sent one after another and stop at the first
 * failure. So an exercise a workout refers to is always sent before it or in the same request (where the server
 * also processes exercises first).
 */
export function planBatches(items: BatchItem[], limits: BatchLimits = CONTRACT_LIMITS): BatchPlan {
  const ordered = [...items].sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type])
  const batches: Batch[] = []
  const tooLarge: BatchPlan['tooLarge'] = []
  let current: Batch = emptyBatch()

  for (const item of ordered) {
    if (item.type === 'workout' && item.wire.sets.length > limits.setsPerWorkout) {
      tooLarge.push({ item, reason: 'too_many_sets' })
      continue
    }
    // +1 for the comma between items.
    const size = jsonBytes(item.wire) + 1
    if (SKELETON_BYTES + size > limits.bytes) {
      tooLarge.push({ item, reason: 'too_large' })
      continue
    }
    if (current.items.length && !fits(current, item, size, limits)) {
      batches.push(current)
      current = emptyBatch()
    }
    add(current, item, size)
  }
  if (current.items.length) batches.push(current)
  return { batches, tooLarge }
}

function emptyBatch(): Batch {
  return { body: {}, items: [], bytes: SKELETON_BYTES }
}

function count(batch: Batch, type: OutboxType): number {
  return batch.items.filter((i) => i.type === type).length
}

function fits(batch: Batch, item: BatchItem, size: number, limits: BatchLimits): boolean {
  if (batch.bytes + size > limits.bytes) return false
  if (item.type === 'exercise') return count(batch, 'exercise') < limits.exercises
  if (item.type === 'template') return count(batch, 'template') < limits.templates
  return count(batch, 'workout') < limits.workouts
}

function add(batch: Batch, item: BatchItem, size: number) {
  batch.items.push(item)
  batch.bytes += size
  if (item.type === 'exercise') (batch.body.exercises ??= []).push(item.wire)
  else if (item.type === 'template') (batch.body.templates ??= []).push(item.wire)
  else (batch.body.workouts ??= []).push(item.wire)
}
