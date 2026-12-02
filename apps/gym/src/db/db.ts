import Dexie, { type EntityTable } from 'dexie'
import type { Exercise, MetaEntry, OutboxEntry, Template, Workout, WorkoutSet } from './schema'

/** Database name. Deliberately different from SUPER TRACKER's: no data is migrated from it. */
export const DB_NAME = 'jarvis-gym'

export class GymDB extends Dexie {
  exercises!: EntityTable<Exercise, 'id'>
  templates!: EntityTable<Template, 'id'>
  workouts!: EntityTable<Workout, 'id'>
  sets!: EntityTable<WorkoutSet, 'id'>
  outbox!: EntityTable<OutboxEntry, 'key'>
  meta!: EntityTable<MetaEntry, 'key'>

  constructor(name = DB_NAME) {
    super(name)
    // Only indexed fields are listed. Schema changes go in a new version() block with an upgrade function;
    // never edit an existing version. IndexedDB cannot index booleans.
    this.version(1).stores({
      exercises: 'id, name, status',
      templates: 'id, status',
      workouts: 'id, startedAt, status',
      sets: 'id, workoutId, exerciseId',
      outbox: 'key, type, state',
      meta: 'key',
    })
  }
}

export const db = new GymDB()

export const newId = (): string => crypto.randomUUID()
