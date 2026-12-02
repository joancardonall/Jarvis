import { describe, expect, it } from 'vitest'
import contract from '../test/contract-sync-body.json'
import {
  exerciseFromWire,
  exerciseToWire,
  parseChangesPage,
  parseSyncResponse,
  templateFromWire,
  templateToWire,
  validateExercise,
  validateTemplate,
  validateWorkout,
  workoutFromWire,
  workoutToWire,
} from './wire'

describe('local ↔ wire mapping', () => {
  it('round-trips every item of the contract example without changing a field', () => {
    for (const raw of contract.exercises) {
      const valid = validateExercise(raw)
      expect(valid).not.toBeNull()
      expect(exerciseToWire(exerciseFromWire(valid!))).toEqual(raw)
    }
    for (const raw of contract.templates) {
      const valid = validateTemplate(raw)
      expect(valid).not.toBeNull()
      expect(templateToWire(templateFromWire(valid!))).toEqual(raw)
    }
    for (const raw of contract.workouts) {
      const valid = validateWorkout(raw)
      expect(valid).not.toBeNull()
      const { workout, sets } = workoutFromWire(valid!)
      expect(workoutToWire(workout, sets)).toEqual(raw)
    }
  })

  it('maps nulls to absent local fields and keeps the user choice of helper muscles', () => {
    const pullUp = exerciseFromWire(validateExercise(contract.exercises[1])!)
    expect(pullUp.secondaryMuscles).toBeUndefined()
    expect(pullUp.status).toBe('archived')
    const bench = exerciseFromWire(validateExercise(contract.exercises[0])!)
    expect(bench).toMatchObject({ muscleGroup: 'chest', secondaryMuscles: ['triceps'], restSeconds: 120, updatedAt: Date.parse('2026-12-02T16:30:00.000Z') })
    const { workout, sets } = workoutFromWire(validateWorkout(contract.workouts[0])!)
    expect(workout.templateId).toBeUndefined()
    expect(sets.every((s) => s.workoutId === workout.id)).toBe(true)
    // `done` follows the server's completed_at: a set without it is kept but is not a done set.
    expect(sets[0]).toMatchObject({ done: true })
    expect(sets[1]).toMatchObject({ weight: 82.5, rpe: 9.5, kind: 'failure', completedAt: undefined, done: false })
  })

  it('never uploads the in-progress workout; an unchecked row never goes as completed and an empty one stays local', () => {
    const { workout, sets } = workoutFromWire(validateWorkout(contract.workouts[0])!)
    expect(workoutToWire({ ...workout, status: 'active' }, sets)).toBeNull()
    const empty = { ...sets[0], id: 'empty', done: false, completedAt: undefined, weight: undefined, reps: undefined, seconds: undefined }
    const wire = workoutToWire(workout, [...sets, { ...sets[0], id: 'x', done: false, setNumber: 9 }, empty])
    expect(wire!.sets.map((s) => s.id)).toEqual([...sets.map((s) => s.id), 'x'])
    expect(wire!.sets.find((s) => s.id === 'x')!.completed_at).toBeNull()
    // A set received without completed_at is sent back the same way (kept, never counted).
    expect(wire!.sets[1].completed_at).toBeNull()
  })
})

describe('validation of server data', () => {
  const bench = contract.exercises[0]

  it('rejects items that break the contract', () => {
    expect(validateExercise({ ...bench, id: 'not-a-uuid' })).toBeNull()
    expect(validateExercise({ ...bench, kind: 'cardio' })).toBeNull()
    expect(validateExercise({ ...bench, muscle_group: 'arms' })).toBeNull()
    expect(validateExercise({ ...bench, secondary_muscles: ['chest', 'wings'] })).toBeNull()
    expect(validateExercise({ ...bench, rest_seconds: -1 })).toBeNull()
    expect(validateExercise({ ...bench, name: '   ' })).toBeNull()
    expect(validateExercise({ ...bench, updated_at: 'yesterday' })).toBeNull()
    expect(validateExercise({ ...bench, status: 'deleted' })).toBeNull()
    const w = contract.workouts[0]
    expect(validateWorkout({ ...w, status: 'active' })).toBeNull()
    expect(validateWorkout({ ...w, source: 'other_app' })).toBeNull()
    expect(validateWorkout({ ...w, sets: [{ ...w.sets[0], rpe: 7.3 }] })).toBeNull()
    expect(validateWorkout({ ...w, sets: [{ ...w.sets[0], kind: 'dropset' }] })).toBeNull()
    expect(validateWorkout({ ...w, sets: [{ ...w.sets[0], set_number: -1 }] })).toBeNull()
    expect(validateWorkout({ ...w, sets: [{ ...w.sets[0], weight_kg: 1000.5 }] })).toBeNull()
    expect(validateWorkout({ ...w, sets: [{ ...w.sets[0], weight_kg: -500.5 }] })).toBeNull()
    expect(validateTemplate({ ...contract.templates[0], exercises: [{ exercise_id: bench.id, sets: 'three' }] })).toBeNull()
  })

  it('accepts every value the server validation allows (src/gym.js), so nothing it stores is dropped', () => {
    // Regression: the app used to drop exercises without rest and sets numbered from 0 or with negative load
    // (assisted machines), all of which the server and the Hevy importer may store.
    const exercise = validateExercise({ ...bench, rest_seconds: null })
    expect(exercise).not.toBeNull()
    expect(exerciseFromWire(exercise!).restSeconds).toBe(180)
    const w = contract.workouts[0]
    for (const patch of [{ set_number: 0 }, { exercise_order: 999 }, { weight_kg: -500 }, { weight_kg: 1000 }, { reps: 1000 }, { seconds: 86400 }]) {
      expect(validateWorkout({ ...w, sets: [{ ...w.sets[0], ...patch }] })).not.toBeNull()
    }
  })

  it('copies only known fields (no prototype tricks, no extra properties)', () => {
    const tricky = JSON.parse(JSON.stringify({ ...bench, extra: '<img src=x onerror=alert(1)>' }).replace('"extra"', '"__proto__"'))
    const valid = validateExercise(tricky)
    expect(valid).not.toBeNull()
    expect(Object.keys(valid!).sort()).toEqual(
      ['id', 'kind', 'muscle_group', 'name', 'rest_seconds', 'secondary_muscles', 'status', 'updated_at'],
    )
  })

  it('drops invalid items of a changes page and counts them', () => {
    const page = parseChangesPage({
      exercises: [bench, { ...bench, id: 'bad' }],
      templates: 'nope',
      workouts: contract.workouts,
      next_cursor: 'abc',
      has_more: false,
      server_time: '2026-12-02T16:30:00.000Z',
    })
    expect(page).toMatchObject({ next_cursor: 'abc', has_more: false, dropped: 1 })
    expect(page!.exercises).toHaveLength(1)
    expect(page!.templates).toEqual([])
    expect(page!.workouts).toHaveLength(2)
    expect(parseChangesPage({ exercises: [] })).toBeNull()
  })

  it('reads a sync response and sanitises rejection reasons', () => {
    const r = parseSyncResponse({
      accepted: { exercises: [bench.id], templates: [], workouts: ['junk'] },
      stale: { exercises: [], templates: [], workouts: [] },
      rejected: [
        { type: 'workout', id: contract.workouts[0].id, reason: 'unknown_exercise' },
        { type: 'workout', id: contract.workouts[1].id, reason: '<b>bad</b>' },
        { type: 'set', id: bench.id, reason: 'x' },
      ],
      server_time: '2026-12-02T16:30:00.000Z',
    })
    expect(r!.accepted.exercises).toEqual([bench.id])
    expect(r!.accepted.workouts).toEqual([])
    expect(r!.rejected.map((x) => x.reason)).toEqual(['unknown_exercise', 'rejected'])
    expect(parseSyncResponse({ ok: true })).toBeNull()
  })
})
