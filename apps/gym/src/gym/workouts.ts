// Workouts and their sets. The in-progress workout (`status: 'active'`) lives only on this phone and never enters
// the outbox; "Finish" turns it into `done` and enqueues the whole workout with its sets. Finished workouts stay
// editable: every edit gives them a newer `updatedAt` (see nextUpdatedAt) and enqueues them again.

import { db, newId } from '../db/db'
import {
  META_ACTIVE_REST,
  META_ACTIVE_WORKOUT,
  type ActiveRest,
  type ExerciseKind,
  type ID,
  type SetKind,
  type Template,
  type Workout,
  type WorkoutSet,
} from '../db/schema'
import { nameKey } from '../lib/exerciseCatalog'
import { nextUpdatedAt } from '../sync/clock'
import { enqueue } from '../sync/outbox'
import { MAX_TEMPLATE_EXERCISES, MAX_TEMPLATE_SETS, SET_LIMITS } from '../sync/wire'

export async function getActiveWorkoutId(): Promise<ID | undefined> {
  const id = (await db.meta.get(META_ACTIVE_WORKOUT))?.value as ID | undefined
  if (!id) return undefined
  const w = await db.workouts.get(id)
  return w && w.status === 'active' ? id : undefined
}

/** Marks a finished workout as changed. No-op for the in-progress one. Call inside a transaction with workouts + outbox. */
async function touchWorkout(workoutId: ID, now = Date.now()): Promise<void> {
  const w = await db.workouts.get(workoutId)
  if (!w || w.status === 'active') return
  await db.workouts.update(workoutId, { updatedAt: nextUpdatedAt(w.updatedAt, now) })
  await enqueue('workout', workoutId, now)
}

const editTables = () => [db.workouts, db.sets, db.meta, db.outbox, db.exercises]

/** Starts a workout (empty or from a template). If one is already running, returns that one instead. */
export async function startWorkout(template?: Template): Promise<ID> {
  return db.transaction('rw', editTables(), async () => {
    const active = await getActiveWorkoutId()
    if (active) return active
    const id = newId()
    const now = Date.now()
    await db.workouts.add({
      id,
      name: template?.name ?? 'Workout',
      startedAt: now,
      templateId: template?.id,
      source: 'app',
      status: 'active',
      updatedAt: now,
    })
    const sets: WorkoutSet[] = []
    template?.exercises.forEach((te, order) => {
      for (let i = 0; i < te.sets; i++) {
        sets.push({ id: newId(), workoutId: id, exerciseId: te.exerciseId, exerciseOrder: order, setNumber: i + 1, kind: 'normal', done: false })
      }
    })
    await db.sets.bulkAdd(sets)
    await db.meta.put({ key: META_ACTIVE_WORKOUT, value: id })
    await db.meta.delete(META_ACTIVE_REST)
    return id
  })
}

/**
 * Completed sets of this exercise in the most recent finished workout (other than `excludeWorkoutId`) started
 * before `before`. Discarded workouts never count.
 */
export async function previousSets(exerciseId: ID, excludeWorkoutId?: ID, before = Date.now()): Promise<WorkoutSet[]> {
  const sets = await db.sets.where('exerciseId').equals(exerciseId).toArray()
  const ids = [...new Set(sets.map((s) => s.workoutId))].filter((id) => id !== excludeWorkoutId)
  const workouts = (await db.workouts.bulkGet(ids)).filter(
    (w): w is Workout => !!w && w.status === 'done' && w.startedAt < before,
  )
  if (!workouts.length) return []
  const last = workouts.reduce((a, b) => (b.startedAt > a.startedAt ? b : a))
  return sets
    .filter((s) => s.workoutId === last.id && s.done)
    .sort((a, b) => a.exerciseOrder - b.exerciseOrder || a.setNumber - b.setNumber)
}

/** Key used to line a set up with "the same set last time": W1, W2… for warm-ups, D1… for drops, N1… otherwise. */
export function setSlotKeys(sets: Pick<WorkoutSet, 'kind'>[]): string[] {
  const counts: Record<string, number> = {}
  return sets.map((s) => {
    const k = s.kind === 'warmup' ? 'W' : s.kind === 'drop' ? 'D' : 'N'
    counts[k] = (counts[k] ?? 0) + 1
    return `${k}${counts[k]}`
  })
}

async function exerciseSets(workoutId: ID, exerciseOrder: number) {
  const sets = await db.sets.where('workoutId').equals(workoutId).filter((s) => s.exerciseOrder === exerciseOrder).toArray()
  return sets.sort((a, b) => a.setNumber - b.setNumber)
}

/**
 * Whether a set holds what its exercise kind needs to count as a done set: seconds for `duration`, reps for every
 * other kind (weight alone is not a set). With an unknown kind, reps or seconds.
 */
export function hasRequiredValues(set: Pick<WorkoutSet, 'reps' | 'seconds'>, kind: ExerciseKind | undefined): boolean {
  const reps = (set.reps ?? 0) > 0
  const seconds = (set.seconds ?? 0) > 0
  if (kind === 'duration') return seconds
  return kind === undefined ? reps || seconds : reps
}

/**
 * Completion time of a set edited into a finished workout: the workout's end. For the server and the shared
 * calculations (src/gym-calc.js) a set counts only when `completed_at` is set.
 */
const completionTimeOf = (w: Workout): number => w.endedAt ?? w.startedAt

/** Keeps a typed value inside the range the server accepts (a typo such as 10000 kg would block the upload). */
function clampSetValue(value: number | undefined, { min, max }: { min: number; max: number }): number | undefined {
  return value === undefined ? undefined : Math.min(max, Math.max(min, value))
}

export async function addExercise(workoutId: ID, exerciseId: ID): Promise<void> {
  await db.transaction('rw', editTables(), async () => {
    const all = await db.sets.where('workoutId').equals(workoutId).toArray()
    const order = all.length ? Math.max(...all.map((s) => s.exerciseOrder)) + 1 : 0
    const prev = await previousSets(exerciseId, workoutId)
    const kinds: SetKind[] = prev.length ? prev.map((s) => s.kind ?? 'normal') : ['normal']
    // New rows start empty and unchecked, also in a finished workout: they become done sets only once they hold
    // values (updateSet). Empty rows are never uploaded and are dropped when the editor closes (dropEmptySets).
    await db.sets.bulkAdd(
      kinds.map((kind, i) => ({ id: newId(), workoutId, exerciseId, exerciseOrder: order, setNumber: i + 1, kind, done: false })),
    )
    await touchWorkout(workoutId)
  })
}

export async function addSet(workoutId: ID, exerciseOrder: number, exerciseId: ID): Promise<void> {
  await db.transaction('rw', editTables(), async () => {
    const sets = await exerciseSets(workoutId, exerciseOrder)
    await db.sets.add({
      id: newId(),
      workoutId,
      exerciseId,
      exerciseOrder,
      setNumber: (sets.at(-1)?.setNumber ?? 0) + 1,
      kind: 'normal',
      done: false,
    })
    await touchWorkout(workoutId)
  })
}

/**
 * Removes a set row. Set rows are the only thing ever removed locally: the server keeps its own copy of every set
 * it received and marks the ones missing from a workout's new version as discarded (contract rule 3).
 */
export async function removeSet(setId: ID): Promise<void> {
  await db.transaction('rw', editTables(), async () => {
    const set = await db.sets.get(setId)
    if (!set) return
    await db.sets.delete(setId)
    const rest = (await db.meta.get(META_ACTIVE_REST))?.value as ActiveRest | undefined
    if (rest?.setId === setId) await db.meta.delete(META_ACTIVE_REST)
    const remaining = await exerciseSets(set.workoutId, set.exerciseOrder)
    await Promise.all(remaining.map((s, i) => (s.setNumber === i + 1 ? null : db.sets.update(s.id, { setNumber: i + 1 }))))
    await touchWorkout(set.workoutId)
  })
}

export async function removeExercise(workoutId: ID, exerciseOrder: number): Promise<void> {
  await db.transaction('rw', editTables(), async () => {
    const all = await db.sets.where('workoutId').equals(workoutId).toArray()
    await db.sets.bulkDelete(all.filter((s) => s.exerciseOrder === exerciseOrder).map((s) => s.id))
    await Promise.all(
      all.filter((s) => s.exerciseOrder > exerciseOrder).map((s) => db.sets.update(s.id, { exerciseOrder: s.exerciseOrder - 1 })),
    )
    await touchWorkout(workoutId)
  })
}

/** Moves an exercise block one slot up (-1) or down (+1) by swapping it with its neighbour. */
export async function moveExercise(workoutId: ID, exerciseOrder: number, direction: -1 | 1): Promise<void> {
  await db.transaction('rw', editTables(), async () => {
    const all = await db.sets.where('workoutId').equals(workoutId).toArray()
    const orders = [...new Set(all.map((s) => s.exerciseOrder))].sort((a, b) => a - b)
    const i = orders.indexOf(exerciseOrder)
    const j = i + direction
    if (i < 0 || j < 0 || j >= orders.length) return
    const other = orders[j]
    await Promise.all(
      all.flatMap((s) =>
        s.exerciseOrder === exerciseOrder
          ? [db.sets.update(s.id, { exerciseOrder: other })]
          : s.exerciseOrder === other
            ? [db.sets.update(s.id, { exerciseOrder })]
            : [],
      ),
    )
    await touchWorkout(workoutId)
  })
}

/**
 * Swaps the exercise of a block for another one, keeping the set structure. Values typed into unchecked sets
 * belonged to the old exercise, so they're cleared; completed sets move to the new exercise as logged.
 */
export async function replaceExercise(workoutId: ID, exerciseOrder: number, exerciseId: ID): Promise<void> {
  await db.transaction('rw', editTables(), async () => {
    const block = await db.sets.where('workoutId').equals(workoutId).filter((s) => s.exerciseOrder === exerciseOrder).toArray()
    await Promise.all(
      block.map((s) =>
        db.sets.update(s.id, s.done ? { exerciseId } : { exerciseId, weight: undefined, reps: undefined, seconds: undefined }),
      ),
    )
    await touchWorkout(workoutId)
  })
}

export type SetPatch = Partial<Pick<WorkoutSet, 'weight' | 'reps' | 'seconds' | 'kind'>>

export async function updateSet(setId: ID, patch: SetPatch): Promise<void> {
  await db.transaction('rw', editTables(), async () => {
    const set = await db.sets.get(setId)
    if (!set) return
    const safe: SetPatch = { ...patch }
    if ('weight' in patch) safe.weight = clampSetValue(patch.weight, SET_LIMITS.weightKg)
    if ('reps' in patch) safe.reps = clampSetValue(patch.reps, SET_LIMITS.reps)
    if ('seconds' in patch) safe.seconds = clampSetValue(patch.seconds, SET_LIMITS.seconds)
    const w = await db.workouts.get(set.workoutId)
    let done: Pick<WorkoutSet, 'done' | 'completedAt'> | undefined
    if (w && w.status !== 'active') {
      // In a finished workout there is no checkbox: a row is a done set exactly when it holds the values its
      // exercise needs. Clearing the required value of a done set makes it a not-done row again.
      const ok = hasRequiredValues({ ...set, ...safe }, (await db.exercises.get(set.exerciseId))?.kind)
      if (ok && !set.done) done = { done: true, completedAt: completionTimeOf(w) }
      else if (!ok && set.done && ('reps' in patch || 'seconds' in patch)) done = { done: false, completedAt: undefined }
    }
    await db.sets.update(setId, { ...safe, ...done })
    await touchWorkout(set.workoutId)
  })
}

/**
 * Called when the editor of a finished workout closes: drops the rows that never got a value (e.g. the rows
 * "Add exercise" copies from last time and the user did not fill). They were never uploaded. Rows that hold some
 * value are kept. Like `finishWorkout`, the remaining sets are renumbered without gaps.
 */
export async function dropEmptySets(workoutId: ID): Promise<number> {
  return db.transaction('rw', editTables(), async () => {
    const w = await db.workouts.get(workoutId)
    if (!w || w.status === 'active') return 0
    const all = await db.sets.where('workoutId').equals(workoutId).toArray()
    const empty = all.filter((s) => !s.done && s.weight === undefined && s.reps === undefined && s.seconds === undefined)
    if (!empty.length) return 0
    await db.sets.bulkDelete(empty.map((s) => s.id))
    const gone = new Set(empty.map((s) => s.id))
    const counters = new Map<number, number>()
    let renumbered = false
    for (const s of all.filter((x) => !gone.has(x.id)).sort((a, b) => a.exerciseOrder - b.exerciseOrder || a.setNumber - b.setNumber)) {
      const n = (counters.get(s.exerciseOrder) ?? 0) + 1
      counters.set(s.exerciseOrder, n)
      if (n !== s.setNumber) {
        await db.sets.update(s.id, { setNumber: n })
        renumbered = true
      }
    }
    // An exercise block left without rows leaves a gap in the exercise order; close it too.
    const orders = [...counters.keys()].sort((a, b) => a - b)
    for (const [i, o] of orders.entries()) {
      if (i === o) continue
      await db.sets.where('workoutId').equals(workoutId).filter((s) => s.exerciseOrder === o).modify({ exerciseOrder: i })
      renumbered = true
    }
    // Only numbering changes reach the server; the dropped rows themselves were never sent.
    if (renumbered) await touchWorkout(workoutId)
    return empty.length
  })
}

export async function updateWorkoutInfo(workoutId: ID, patch: Partial<Pick<Workout, 'name' | 'notes'>>): Promise<void> {
  await db.transaction('rw', editTables(), async () => {
    await db.workouts.update(workoutId, patch)
    await touchWorkout(workoutId)
  })
}

/**
 * Checks or unchecks a set in the in-progress workout. Checking fills empty fields from the previous session and
 * starts the exercise's rest timer. Returns false if there was nothing to log.
 */
export async function toggleSet(setId: ID, previous?: Pick<WorkoutSet, 'weight' | 'reps' | 'seconds'>): Promise<boolean> {
  return db.transaction('rw', [db.sets, db.meta, db.exercises], async () => {
    const set = await db.sets.get(setId)
    if (!set) return false
    if (set.done) {
      await db.sets.update(setId, { done: false, completedAt: undefined })
      const rest = (await db.meta.get(META_ACTIVE_REST))?.value as ActiveRest | undefined
      if (rest?.setId === setId) await db.meta.delete(META_ACTIVE_REST)
      return true
    }
    const weight = set.weight ?? previous?.weight
    const reps = set.reps ?? previous?.reps
    const seconds = set.seconds ?? previous?.seconds
    if (!reps && !seconds) return false
    await db.sets.update(setId, { weight, reps, seconds, done: true, completedAt: Date.now() })
    const ex = await db.exercises.get(set.exerciseId)
    const total = ex?.restSeconds ?? 0
    if (total > 0) {
      await db.meta.put({ key: META_ACTIVE_REST, value: { setId, endsAt: Date.now() + total * 1000, total } satisfies ActiveRest })
    }
    return true
  })
}

export async function adjustRest(deltaSeconds: number): Promise<void> {
  const rest = (await db.meta.get(META_ACTIVE_REST))?.value as ActiveRest | undefined
  if (!rest) return
  const endsAt = rest.endsAt + deltaSeconds * 1000
  if (endsAt <= Date.now()) await db.meta.delete(META_ACTIVE_REST)
  else await db.meta.put({ key: META_ACTIVE_REST, value: { ...rest, endsAt, total: Math.max(rest.total + deltaSeconds, 1) } })
}

export const skipRest = () => db.meta.delete(META_ACTIVE_REST)

/**
 * Ends the workout: unchecked sets are dropped (they were never uploaded). A workout with completed sets becomes
 * `done` and enters the outbox with all its sets; one without any is marked `discarded` and stays local.
 */
export async function finishWorkout(workoutId: ID): Promise<'saved' | 'discarded'> {
  return db.transaction('rw', editTables(), async () => {
    const sets = await db.sets.where('workoutId').equals(workoutId).toArray()
    await db.sets.bulkDelete(sets.filter((s) => !s.done).map((s) => s.id))
    await db.meta.bulkDelete([META_ACTIVE_WORKOUT, META_ACTIVE_REST])
    const now = Date.now()
    const current = await db.workouts.get(workoutId)
    const startedAt = current?.startedAt ?? now
    const updatedAt = nextUpdatedAt(current?.updatedAt, now)
    const kept = sets.filter((s) => s.done)
    if (!kept.length) {
      await db.workouts.update(workoutId, { status: 'discarded', endedAt: Math.max(now, startedAt), updatedAt })
      return 'discarded'
    }
    // Close gaps left by removed exercises/sets.
    const orders = [...new Set(kept.map((s) => s.exerciseOrder))].sort((a, b) => a - b)
    const byOrder = new Map(orders.map((o, i) => [o, i]))
    const counters = new Map<number, number>()
    for (const s of kept.sort((a, b) => a.exerciseOrder - b.exerciseOrder || a.setNumber - b.setNumber)) {
      const o = byOrder.get(s.exerciseOrder)!
      const n = (counters.get(o) ?? 0) + 1
      counters.set(o, n)
      if (o !== s.exerciseOrder || n !== s.setNumber) await db.sets.update(s.id, { exerciseOrder: o, setNumber: n })
    }
    // The title can be cleared while training; the server needs a non-blank name.
    const name = current?.name.trim() ? undefined : 'Workout'
    // If the clock was corrected backwards during the session, "now" can be before the start or before sets
    // that were ticked earlier. The server refuses a workout that ends before it starts, so the end is never
    // earlier than the start or than the last completed set.
    const endedAt = Math.max(now, startedAt, ...kept.map((s) => s.completedAt ?? startedAt))
    await db.workouts.update(workoutId, { endedAt, status: 'done', updatedAt, ...(name ? { name } : {}) })
    await enqueue('workout', workoutId, now)
    return 'saved'
  })
}

/** Cancels the in-progress workout. Its sets were never uploaded and are dropped; the workout is kept as discarded. */
export async function cancelWorkout(workoutId: ID): Promise<void> {
  await db.transaction('rw', editTables(), async () => {
    await db.sets.where('workoutId').equals(workoutId).delete()
    const now = Date.now()
    const w = await db.workouts.get(workoutId)
    await db.workouts.update(workoutId, {
      status: 'discarded',
      endedAt: Math.max(now, w?.startedAt ?? now),
      updatedAt: nextUpdatedAt(w?.updatedAt, now),
    })
    await db.meta.bulkDelete([META_ACTIVE_WORKOUT, META_ACTIVE_REST])
  })
}

/** "Delete" of a finished workout: marked discarded (hidden everywhere) and uploaded so Jarvis knows. */
export async function discardWorkout(workoutId: ID): Promise<void> {
  await db.transaction('rw', editTables(), async () => {
    const w = await db.workouts.get(workoutId)
    if (!w || w.status !== 'done') return
    const now = Date.now()
    await db.workouts.update(workoutId, { status: 'discarded', updatedAt: nextUpdatedAt(w.updatedAt, now) })
    await enqueue('workout', workoutId, now)
  })
}

/** Creates a template from a finished workout's exercises and set counts. */
export async function saveWorkoutAsTemplate(workoutId: ID): Promise<ID> {
  return db.transaction('rw', [db.workouts, db.sets, db.templates, db.outbox], async () => {
    const w = await db.workouts.get(workoutId)
    const sets = await db.sets.where('workoutId').equals(workoutId).toArray()
    const byOrder = new Map<number, { exerciseId: ID; sets: number }>()
    for (const s of sets) {
      if (!s.done || s.kind === 'warmup' || s.kind === 'drop') continue
      const cur = byOrder.get(s.exerciseOrder) ?? { exerciseId: s.exerciseId, sets: 0 }
      cur.sets++
      byOrder.set(s.exerciseOrder, cur)
    }
    const id = newId()
    const now = Date.now()
    await db.templates.add({
      id,
      name: w?.name ?? 'Template',
      status: 'active',
      updatedAt: now,
      // Within the server's template limits (contract: 1–20 sets, at most 50 exercises).
      exercises: [...byOrder.entries()]
        .sort((a, b) => a[0] - b[0])
        .slice(0, MAX_TEMPLATE_EXERCISES)
        .map(([, e]) => ({ ...e, sets: Math.min(e.sets, MAX_TEMPLATE_SETS) })),
    })
    await enqueue('template', id, now)
    return id
  })
}

/** Timestamp of the last finished workout that used this template (by id, or by name for imported ones). */
export function lastPerformedFor(template: Template, workouts: Pick<Workout, 'name' | 'templateId' | 'startedAt' | 'status'>[]) {
  const key = nameKey(template.name)
  let last: number | undefined
  for (const w of workouts) {
    if (w.status !== 'done') continue
    if (w.templateId === template.id || nameKey(w.name) === key) {
      if (last === undefined || w.startedAt > last) last = w.startedAt
    }
  }
  return last
}
