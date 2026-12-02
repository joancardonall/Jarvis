import { z } from 'zod';
import { AppError } from './errors.js';
import { instantView, limit, parse, requiredText, text, uuid } from './validation.js';

// Gym app sync (docs/GYM_APP.md, technical contract of 2026-12-02). The phone sends whole items
// identified by UUIDs it generated; the server keeps the version with the newest updated_at.
// Every value is validated here, whatever the app claims to have checked.

export const MUSCLES = ['chest', 'shoulders', 'triceps', 'biceps', 'lats', 'upper_back', 'traps', 'quads',
  'hamstrings', 'glutes', 'calves', 'core', 'full_body', 'other'];
export const EXERCISE_KINDS = ['weight_reps', 'bodyweight_plus', 'reps_only', 'duration'];
export const SET_KINDS = ['normal', 'warmup', 'drop', 'failure'];
// Per request (contract): at most this many items of each type, and sets per workout.
export const SYNC_LIMITS = { exercises: 200, templates: 100, workouts: 25, sets: 300 };
// Body limit of POST /api/v1/gym/sync only; every other route keeps 16 KiB.
export const SYNC_MAX_BYTES = 256 * 1024;
// A phone clock far in the future would win every later edit, so such versions are refused.
const MAX_CLOCK_SKEW_MS = 86400_000;

// UTC instant as the app sends it (toISOString): "2026-12-02T16:30:00.000Z". At most milliseconds,
// the precision of JavaScript dates, so the phone and the server compare exactly the same value.
// Impossible dates are refused and years are limited to a sane range for training data.
const instant = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/).refine(value => {
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19) &&
    date.getUTCFullYear() >= 1990 && date.getUTCFullYear() <= 2100;
}, 'invalid_instant');
// Lowercase, like PostgreSQL returns it, so the ids in the response match what `changes` sends.
const id = uuid.transform(value => value.toLowerCase());
const nullableText = max => text(max).nullable();
const integer = (min, max) => z.number().int().min(min).max(max);
const unique = list => new Set(list).size === list.length;

const exerciseItem = z.object({
  id,
  name: requiredText(100),
  kind: z.enum(EXERCISE_KINDS),
  muscle_group: z.enum(MUSCLES),
  secondary_muscles: z.array(z.enum(MUSCLES)).max(MUSCLES.length).refine(unique).nullable(),
  rest_seconds: integer(0, 3600).nullable(),
  status: z.enum(['active', 'archived']),
  updated_at: instant,
}).strict();

const templateItem = z.object({
  id,
  name: requiredText(100),
  folder: nullableText(100),
  exercises: z.array(z.object({
    exercise_id: id,
    sets: integer(1, 20),
    rest_seconds: integer(0, 3600).nullable(),
  }).strict()).max(50),
  status: z.enum(['active', 'archived']),
  updated_at: instant,
}).strict();

const setItem = z.object({
  id,
  exercise_id: id,
  exercise_order: integer(0, 999),
  set_number: integer(0, 999),
  kind: z.enum(SET_KINDS),
  weight_kg: z.number().min(-500).max(1000).nullable(),
  reps: integer(0, 1000).nullable(),
  seconds: integer(0, 86400).nullable(),
  // 1 to 10 in steps of 0.5.
  rpe: z.number().min(1).max(10).refine(value => Number.isInteger(value * 2)).nullable(),
  notes: nullableText(1000),
  completed_at: instant.nullable(),
}).strict();

const workoutItem = z.object({
  id,
  name: requiredText(100),
  started_at: instant,
  ended_at: instant.nullable(),
  template_id: id.nullable(),
  notes: nullableText(2000),
  source: z.enum(['app', 'hevy']),
  external_id: requiredText(200).nullable(),
  status: z.enum(['done', 'discarded']),
  updated_at: instant,
  sets: z.array(setItem).max(SYNC_LIMITS.sets).refine(sets => unique(sets.map(set => set.id))),
}).strict().refine(item => item.ended_at === null || Date.parse(item.ended_at) >= Date.parse(item.started_at));

// The whole body: only the shape is checked here; each item is validated on its own below, so an
// invalid item is reported without failing the others.
const syncBody = z.object({
  exercises: z.array(z.unknown()).max(SYNC_LIMITS.exercises).optional(),
  templates: z.array(z.unknown()).max(SYNC_LIMITS.templates).optional(),
  workouts: z.array(z.unknown()).max(SYNC_LIMITS.workouts).optional(),
}).strict();

const ITEM_TYPES = [['exercises', 'exercise', exerciseItem], ['templates', 'template', templateItem],
  ['workouts', 'workout', workoutItem]];

const changesInput = z.object({ cursor: z.string().max(200).optional(), limit: limit.optional() }).strict();
const workoutListInput = z.object({
  from: instant, to: instant,
  include_sets: z.boolean().optional(),
  status: z.enum(['done', 'discarded', 'all']).optional(),
  order: z.enum(['oldest', 'newest']).optional(),
  limit: limit.optional(),
}).strict().refine(input => Date.parse(input.from) < Date.parse(input.to));
const exerciseListInput = z.object({ status: z.enum(['active', 'archived', 'all']).optional(),
  limit: z.number().int().min(1).max(1000).optional() }).strict();
const exerciseHistoryInput = z.object({ exercise_id: id, limit: z.number().int().min(1).max(5000).optional() }).strict();

// --- Cursor of GET /changes: opaque for the client, "v2.<epoch>.<xid>.<seq>" in base64url for the
// server. (xid, seq) is a position in ONE database; <epoch> is that database's random identifier
// (migration 007, 32 hex digits without dashes). A cursor of another database (for example the one a
// backup was taken from, before a restore) or of an older version (v1, without epoch) is refused
// with 422 invalid_cursor, and the app then downloads everything again.
const MAX_XID = 2n ** 64n - 1n;
const MAX_SEQ = 2n ** 63n - 1n;
const START = { xid: '0', seq: '0' };
const epochKey = epoch => String(epoch).replaceAll('-', '').toLowerCase();
export function encodeCursor({ epoch, xid, seq }) {
  return btoa(`v2.${epochKey(epoch)}.${xid}.${seq}`).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}
export function decodeCursor(cursor) {
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(cursor)) throw new AppError(422, 'invalid_cursor');
  let decoded;
  try { decoded = atob(cursor.replaceAll('-', '+').replaceAll('_', '/')); }
  catch { throw new AppError(422, 'invalid_cursor'); }
  const match = /^v2\.([0-9a-f]{32})\.(0|[1-9]\d{0,19})\.(0|[1-9]\d{0,18})$/.exec(decoded);
  if (!match || BigInt(match[2]) > MAX_XID || BigInt(match[3]) > MAX_SEQ) throw new AppError(422, 'invalid_cursor');
  return { epoch: match[1], xid: match[2], seq: match[3] };
}
const compareMarker = (a, b) => {
  const xid = BigInt(a.cursor_xid) - BigInt(b.cursor_xid);
  if (xid !== 0n) return xid < 0n ? -1 : 1;
  const seq = BigInt(a.cursor_seq) - BigInt(b.cursor_seq);
  return seq === 0n ? 0 : seq < 0n ? -1 : 1;
};

// --- Public views: the same shape the app sends, so it can store what it receives as is.
// PostgreSQL returns numeric columns as text; they are converted back to numbers.
const number = value => (value === null || value === undefined ? null : Number(value));
export function exerciseView(row) {
  return { id: row.id, name: row.name, kind: row.kind, muscle_group: row.muscle_group,
    secondary_muscles: row.secondary_muscles ?? null, rest_seconds: row.rest_seconds, status: row.status,
    updated_at: instantView(row.updated_at) };
}
export function templateView(row) {
  return { id: row.id, name: row.name, folder: row.folder, exercises: row.exercises, status: row.status,
    updated_at: instantView(row.updated_at) };
}
export function setView(row) {
  return { id: row.id, exercise_id: row.exercise_id, exercise_order: row.exercise_order, set_number: row.set_number,
    kind: row.kind, weight_kg: number(row.weight_kg), reps: row.reps, seconds: row.seconds, rpe: number(row.rpe),
    notes: row.notes, completed_at: instantView(row.completed_at) };
}
export function workoutView(row, sets = []) {
  return { id: row.id, name: row.name, started_at: instantView(row.started_at), ended_at: instantView(row.ended_at),
    template_id: row.template_id, notes: row.notes, source: row.source, external_id: row.external_id,
    status: row.status, updated_at: instantView(row.updated_at),
    sets: sets.filter(set => set.workout_id === row.id).map(setView) };
}

// Validates one item. Returns { item } or { reason } (reason codes listed in the API contract).
function checkItem(schema, raw, now) {
  const result = schema.safeParse(raw);
  if (!result.success) return { reason: 'invalid_item' };
  if (Date.parse(result.data.updated_at) > now + MAX_CLOCK_SKEW_MS) return { reason: 'future_updated_at' };
  return { item: result.data };
}
const rawId = raw => {
  const parsed = id.safeParse(raw?.id);
  return parsed.success ? parsed.data : null;
};

export function createGymService(repository, clock = Date.now) {
  return {
    // POST /api/v1/gym/sync. Order: exercises, templates, workouts, so a batch can create an
    // exercise and use it in a workout. Repeating a batch changes nothing (all items are stale).
    async sync(owner, body) {
      const input = parse(syncBody, body, 'invalid_gym_sync');
      const now = clock();
      const valid = { exercises: [], templates: [], workouts: [] };
      const rejected = [];
      for (const [list, type, schema] of ITEM_TYPES) {
        for (const raw of input[list] ?? []) {
          const { item, reason } = checkItem(schema, raw, now);
          if (item) valid[list].push(item);
          else rejected.push({ type, id: rawId(raw), reason });
        }
      }
      const { outcomes, current: stored } = await repository.syncGym(owner, valid, new Date(now));
      const accepted = { exercises: [], templates: [], workouts: [] };
      const stale = { exercises: [], templates: [], workouts: [] };
      for (const { type, id: itemId, outcome } of outcomes) {
        if (outcome === 'accepted') accepted[`${type}s`].push(itemId);
        else if (outcome === 'stale') stale[`${type}s`].push(itemId);
        else rejected.push({ type, id: itemId, reason: outcome });
      }
      // `current`: the stored version of each stale item, in the same shape as GET /changes
      // (workouts with their active sets), so the phone replaces its losing local version instead
      // of keeping it for ever. Only ids listed in `stale`, and only this owner's rows (the SQL
      // filters by owner; an item missing here is simply not sent).
      const isStale = (list, row) => stale[list].includes(row.id);
      const current = {
        exercises: stored.exercises.filter(row => isStale('exercises', row)).map(exerciseView),
        templates: stored.templates.filter(row => isStale('templates', row)).map(templateView),
        workouts: stored.workouts.filter(row => isStale('workouts', row)).map(row => workoutView(row, stored.sets)),
      };
      return { accepted, stale, current, rejected, server_time: new Date(now).toISOString() };
    },

    // GET /api/v1/gym/changes. Items in the order the server received them; a workout comes with
    // its active sets. The client stores next_cursor and repeats while has_more is true.
    async changes(owner, query = {}) {
      const { cursor, limit: max = 100 } = parse(changesInput, query, 'invalid_gym_changes');
      const after = cursor === undefined ? START : decodeCursor(cursor);
      const now = clock();
      const page = await repository.gymChanges(owner, { after, limit: max + 1 });
      // Read in the same snapshot as the rows: a cursor of another database is never trusted.
      const epoch = epochKey(page.epoch);
      if (cursor !== undefined && after.epoch !== epoch) throw new AppError(422, 'invalid_cursor');
      // Each table already comes sorted and limited; merging them gives the global order.
      const items = [
        ...page.exercises.map(row => ({ list: 'exercises', row })),
        ...page.templates.map(row => ({ list: 'templates', row })),
        ...page.workouts.map(row => ({ list: 'workouts', row })),
      ].sort((a, b) => compareMarker(a.row, b.row));
      const chosen = items.slice(0, max);
      const result = { exercises: [], templates: [], workouts: [] };
      for (const { list, row } of chosen) {
        result[list].push(list === 'exercises' ? exerciseView(row) : list === 'templates' ? templateView(row)
          : workoutView(row, page.sets));
      }
      const last = chosen.at(-1)?.row;
      return { ...result, next_cursor: encodeCursor(last ? { epoch, xid: last.cursor_xid, seq: last.cursor_seq } : { ...after, epoch }),
        has_more: items.length > max, server_time: new Date(now).toISOString() };
    },

    // --- Read methods used by the coach tools (src/gym-coach.js).
    // Workouts that started in [from, to), oldest first (or newest first with order 'newest'),
    // optionally with their active sets.
    async listWorkouts(owner, input) {
      const { from, to, include_sets = false, status = 'done', order = 'oldest', limit: max = 50 } =
        parse(workoutListInput, input, 'invalid_gym_filter');
      const rows = await repository.listGymWorkouts(owner, { from, to, status: status === 'all' ? null : status,
        limit: max + 1, newestFirst: order === 'newest' });
      const workouts = rows.slice(0, max);
      const sets = include_sets ? await repository.listGymSets(owner, workouts.map(row => row.id)) : [];
      return { workouts: workouts.map(row => {
        const view = workoutView(row, sets);
        if (!include_sets) delete view.sets;
        return view;
      }), truncated: rows.length > max };
    },
    async listExercises(owner, input = {}) {
      const { status = 'active', limit: max = 500 } = parse(exerciseListInput, input, 'invalid_gym_filter');
      const rows = await repository.listGymExercises(owner, { status: status === 'all' ? null : status, limit: max + 1 });
      return { exercises: rows.slice(0, max).map(exerciseView), truncated: rows.length > max };
    },
    // Every active set of one exercise in done workouts, oldest first, with the workout start and end.
    async exerciseHistory(owner, input) {
      const { exercise_id, limit: max = 2000 } = parse(exerciseHistoryInput, input, 'invalid_gym_filter');
      const rows = await repository.listGymExerciseSets(owner, exercise_id, { limit: max + 1 });
      return { exercise_id, sets: rows.slice(0, max).map(row => ({ ...setView(row), workout_id: row.workout_id,
        started_at: instantView(row.started_at), ended_at: instantView(row.ended_at) })), truncated: rows.length > max };
    },
  };
}
