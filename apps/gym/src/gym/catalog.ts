// Changes to exercises and templates. Every change gives the item a newer `updatedAt` (nextUpdatedAt) and enqueues the item for upload in
// the same transaction. Nothing is deleted: archiving hides an item from the lists.

import { db, newId } from '../db/db'
import type { Exercise, ID, Template, TemplateExercise } from '../db/schema'
import { nextUpdatedAt } from '../sync/clock'
import { enqueue } from '../sync/outbox'
import { guessKind, guessMuscleGroup } from '../calc'
import { normalizeName } from '../lib/exerciseCatalog'
import { MAX_NAME_LENGTH, MAX_TEMPLATE_EXERCISES, MAX_TEMPLATE_SETS } from '../sync/wire'

export const DEFAULT_REST_SECONDS = 180

export type ExercisePatch = Partial<Pick<Exercise, 'name' | 'muscleGroup' | 'secondaryMuscles' | 'kind' | 'restSeconds' | 'status'>>

export async function createExercise(rawName: string): Promise<ID> {
  const name = normalizeName(rawName).slice(0, MAX_NAME_LENGTH)
  const id = newId()
  const now = Date.now()
  await db.transaction('rw', [db.exercises, db.outbox], async () => {
    await db.exercises.add({
      id,
      name,
      muscleGroup: guessMuscleGroup(name) ?? 'other',
      kind: guessKind(name),
      restSeconds: DEFAULT_REST_SECONDS,
      status: 'active',
      updatedAt: now,
    })
    await enqueue('exercise', id, now)
  })
  return id
}

export async function updateExercise(id: ID, patch: ExercisePatch): Promise<void> {
  const now = Date.now()
  await db.transaction('rw', [db.exercises, db.outbox], async () => {
    const current = await db.exercises.get(id)
    if (!current) return
    // `put` instead of `update` so that `secondaryMuscles: undefined` really removes the user's choice.
    await db.exercises.put({ ...current, ...patch, updatedAt: nextUpdatedAt(current.updatedAt, now) })
    await enqueue('exercise', id, now)
  })
}

export interface TemplateDraft {
  name: string
  folder?: string
  exercises: TemplateExercise[]
}

export async function saveTemplate(draft: TemplateDraft, id?: ID): Promise<ID> {
  const templateId = id ?? newId()
  const now = Date.now()
  const name = normalizeName(draft.name).slice(0, MAX_NAME_LENGTH) || 'Template'
  const folder = draft.folder ? normalizeName(draft.folder).slice(0, MAX_NAME_LENGTH) || undefined : undefined
  await db.transaction('rw', [db.templates, db.outbox], async () => {
    // Within the server's template limits (contract: 1–20 sets, at most 50 exercises).
    const exercises = draft.exercises
      .slice(0, MAX_TEMPLATE_EXERCISES)
      .map((x) => ({ ...x, sets: Math.min(MAX_TEMPLATE_SETS, Math.max(1, x.sets)) }))
    const previous = id ? await db.templates.get(id) : undefined
    const template: Template = { id: templateId, name, folder, exercises, status: 'active', updatedAt: nextUpdatedAt(previous?.updatedAt, now) }
    await db.templates.put(template)
    await enqueue('template', templateId, now)
  })
  return templateId
}

export async function archiveTemplate(id: ID): Promise<void> {
  const now = Date.now()
  await db.transaction('rw', [db.templates, db.outbox], async () => {
    const current = await db.templates.get(id)
    if (!current) return
    await db.templates.put({ ...current, status: 'archived', updatedAt: nextUpdatedAt(current.updatedAt, now) })
    await enqueue('template', id, now)
  })
}
