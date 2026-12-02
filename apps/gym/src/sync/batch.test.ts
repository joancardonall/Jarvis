import { describe, expect, it } from 'vitest'
import { CONTRACT_LIMITS, planBatches, type BatchItem } from './batch'
import { MAX_SYNC_BODY_BYTES, jsonBytes, type WireSet } from './wire'

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const at = '2026-12-02T16:30:00.000Z'

const exercise = (n: number, name = `Exercise ${n}`): BatchItem => ({
  type: 'exercise', key: `exercise:${uuid(n)}`, rev: 1,
  wire: { id: uuid(n), name, kind: 'weight_reps', muscle_group: 'chest', secondary_muscles: null, rest_seconds: 120, status: 'active', updated_at: at },
})
const template = (n: number): BatchItem => ({
  type: 'template', key: `template:${uuid(n)}`, rev: 1,
  wire: { id: uuid(n), name: 'Push', folder: null, exercises: [{ exercise_id: uuid(1), sets: 3, rest_seconds: null }], status: 'active', updated_at: at },
})
const set = (n: number): WireSet => ({
  id: uuid(1_000_000 + n), exercise_id: uuid(1), exercise_order: 0, set_number: n + 1, kind: 'normal',
  weight_kg: 80, reps: 10, seconds: null, rpe: null, notes: null, completed_at: at,
})
const workout = (n: number, sets = 20, notes: string | null = null): BatchItem => ({
  type: 'workout', key: `workout:${uuid(n)}`, rev: 1,
  wire: {
    id: uuid(n), name: 'Push', started_at: at, ended_at: at, template_id: null, notes, source: 'app', external_id: null,
    status: 'done', updated_at: at, sets: Array.from({ length: sets }, (_, i) => set(n * 1000 + i)),
  },
})

describe('planBatches', () => {
  it('puts exercises before templates and workouts, whatever the outbox order', () => {
    const plan = planBatches([workout(100), template(50), exercise(1)])
    expect(plan.batches).toHaveLength(1)
    expect(plan.batches[0].items.map((i) => i.type)).toEqual(['exercise', 'template', 'workout'])
    expect(Object.keys(plan.batches[0].body)).toEqual(['exercises', 'templates', 'workouts'])
  })

  it('omits empty lists from the body', () => {
    const plan = planBatches([exercise(1)])
    expect(plan.batches[0].body).toEqual({ exercises: [exercise(1).wire] })
  })

  it('respects the per-request counts of the contract', () => {
    const items = [
      ...Array.from({ length: 450 }, (_, i) => exercise(i + 1)),
      ...Array.from({ length: 60 }, (_, i) => workout(10_000 + i, 2)),
    ]
    const plan = planBatches(items)
    for (const b of plan.batches) {
      expect(b.body.exercises?.length ?? 0).toBeLessThanOrEqual(200)
      expect(b.body.templates?.length ?? 0).toBeLessThanOrEqual(100)
      expect(b.body.workouts?.length ?? 0).toBeLessThanOrEqual(25)
    }
    expect(plan.batches.flatMap((b) => b.items)).toHaveLength(510)
    // Every exercise is in a request before (or the same as) the first workout.
    const firstWorkoutBatch = plan.batches.findIndex((b) => b.body.workouts?.length)
    const lastExerciseBatch = plan.batches.map((b) => !!b.body.exercises?.length).lastIndexOf(true)
    expect(lastExerciseBatch).toBeLessThanOrEqual(firstWorkoutBatch)
  })

  it('keeps every request well under 256 KiB, measured exactly', () => {
    const items = Array.from({ length: 25 }, (_, i) => workout(i + 1, 250, 'x'.repeat(1500)))
    const plan = planBatches(items)
    expect(plan.batches.length).toBeGreaterThan(1)
    for (const b of plan.batches) {
      const size = jsonBytes(b.body)
      expect(size).toBeLessThanOrEqual(CONTRACT_LIMITS.bytes)
      expect(size).toBeLessThan(MAX_SYNC_BODY_BYTES)
      expect(size).toBeLessThanOrEqual(b.bytes)
    }
  })

  it('sets aside workouts with more than 300 sets and items bigger than a request', () => {
    const plan = planBatches([workout(1, 301), workout(2, 10), exercise(3, 'x'.repeat(200_000))])
    expect(plan.tooLarge.map((t) => [t.item.key, t.reason])).toEqual([
      ['exercise:' + uuid(3), 'too_large'],
      ['workout:' + uuid(1), 'too_many_sets'],
    ])
    expect(plan.batches.flatMap((b) => b.items.map((i) => i.key))).toEqual(['workout:' + uuid(2)])
  })

  it('accepts exactly 300 sets', () => {
    expect(planBatches([workout(1, 300)]).tooLarge).toEqual([])
  })
})
