// SQL for the gym app (migration 006, docs/GYM_APP.md). Every statement filters by owner_id and
// takes the current time as a parameter. The sync runs all its statements in ONE explicit
// transaction (one round trip to Neon): either the whole batch is stored or nothing is.
// Each statement decides the outcome of one item by itself, so an invalid item never makes the
// others fail; it simply reports why it was not stored.

// Outcome of one item, decided in this order:
//   id_conflict           the id already belongs to another owner (or, for a set, to another workout)
//   stale                 the server already has a version with the same or a newer updated_at
//   unknown_exercise      a referenced exercise does not exist for this owner
//   unknown_template      the referenced template does not exist for this owner
//   external_id_conflict  another workout of this owner already has this external_id
//   accepted              stored (created, or replaced because it is newer)
// The final SELECT turns "accepted" into "stale" when a concurrent request stored a newer version
// between the decision and the write (the conditional ON CONFLICT then changes nothing).

// The receive marker (received_xid, received_seq) is filled by the column defaults on insert and
// set again on every accepted update, so the item comes back in GET /changes. See migration 006.
const MARK_RECEIVED = 'received_xid = pg_current_xact_id(), received_seq = nextval(\'gym_receive_seq\')';

export const UPSERT_GYM_EXERCISE = `
  WITH existing AS (SELECT owner_id, updated_at FROM gym_exercises WHERE id = $1::uuid),
  decision AS (
    SELECT CASE
      WHEN EXISTS (SELECT 1 FROM existing WHERE owner_id <> $2::uuid) THEN 'id_conflict'
      WHEN EXISTS (SELECT 1 FROM existing WHERE updated_at >= $9::timestamptz) THEN 'stale'
      ELSE 'accepted' END AS outcome),
  saved AS (
    INSERT INTO gym_exercises AS e (id, owner_id, name, kind, muscle_group, secondary_muscles, rest_seconds,
                                    status, updated_at, received_at)
    SELECT $1::uuid, $2::uuid, $3::text, $4::text, $5::text,
           -- The list travels as JSON text, which every driver sends the same way; order is kept.
           CASE WHEN $6::jsonb IS NULL THEN NULL ELSE ARRAY(
             SELECT value FROM jsonb_array_elements_text($6::jsonb) WITH ORDINALITY AS item(value, position)
             ORDER BY position) END,
           $7::integer, $8::text, $9::timestamptz, $10::timestamptz
    FROM decision WHERE outcome = 'accepted'
    ON CONFLICT (id) DO UPDATE
    SET name = EXCLUDED.name, kind = EXCLUDED.kind, muscle_group = EXCLUDED.muscle_group,
        secondary_muscles = EXCLUDED.secondary_muscles, rest_seconds = EXCLUDED.rest_seconds,
        status = EXCLUDED.status, updated_at = EXCLUDED.updated_at, received_at = EXCLUDED.received_at,
        ${MARK_RECEIVED}
    WHERE e.owner_id = EXCLUDED.owner_id AND e.updated_at < EXCLUDED.updated_at
    RETURNING e.id)
  SELECT CASE WHEN outcome = 'accepted' AND NOT EXISTS (SELECT 1 FROM saved) THEN 'stale' ELSE outcome END AS outcome
  FROM decision`;

export const UPSERT_GYM_TEMPLATE = `
  WITH existing AS (SELECT owner_id, updated_at FROM gym_templates WHERE id = $1::uuid),
  decision AS (
    SELECT CASE
      WHEN EXISTS (SELECT 1 FROM existing WHERE owner_id <> $2::uuid) THEN 'id_conflict'
      WHEN EXISTS (SELECT 1 FROM existing WHERE updated_at >= $7::timestamptz) THEN 'stale'
      WHEN EXISTS (SELECT 1 FROM jsonb_array_elements($5::jsonb) AS item WHERE NOT EXISTS (
        SELECT 1 FROM gym_exercises x WHERE x.id = (item->>'exercise_id')::uuid AND x.owner_id = $2::uuid))
        THEN 'unknown_exercise'
      ELSE 'accepted' END AS outcome),
  saved AS (
    INSERT INTO gym_templates AS t (id, owner_id, name, folder, exercises, status, updated_at, received_at)
    SELECT $1::uuid, $2::uuid, $3::text, $4::text, $5::jsonb, $6::text, $7::timestamptz, $8::timestamptz
    FROM decision WHERE outcome = 'accepted'
    ON CONFLICT (id) DO UPDATE
    SET name = EXCLUDED.name, folder = EXCLUDED.folder, exercises = EXCLUDED.exercises, status = EXCLUDED.status,
        updated_at = EXCLUDED.updated_at, received_at = EXCLUDED.received_at, ${MARK_RECEIVED}
    WHERE t.owner_id = EXCLUDED.owner_id AND t.updated_at < EXCLUDED.updated_at
    RETURNING t.id)
  SELECT CASE WHEN outcome = 'accepted' AND NOT EXISTS (SELECT 1 FROM saved) THEN 'stale' ELSE outcome END AS outcome
  FROM decision`;

// A workout carries ALL its sets ($13, JSON array). When the workout is accepted, the sets it
// contains are inserted or replaced and every other active set of that workout becomes
// 'discarded' (the Worker never deletes rows). A stale or rejected workout touches no set.
export const UPSERT_GYM_WORKOUT = `
  WITH incoming AS (
    SELECT * FROM jsonb_to_recordset($13::jsonb) AS s(id uuid, exercise_id uuid, exercise_order integer,
      set_number integer, kind text, weight_kg numeric, reps integer, seconds integer, rpe numeric, notes text,
      completed_at timestamptz)),
  existing AS (SELECT owner_id, updated_at FROM gym_workouts WHERE id = $1::uuid),
  decision AS (
    SELECT CASE
      WHEN EXISTS (SELECT 1 FROM existing WHERE owner_id <> $2::uuid) THEN 'id_conflict'
      WHEN EXISTS (SELECT 1 FROM existing WHERE updated_at >= $11::timestamptz) THEN 'stale'
      WHEN EXISTS (SELECT 1 FROM incoming i WHERE NOT EXISTS (
        SELECT 1 FROM gym_exercises x WHERE x.id = i.exercise_id AND x.owner_id = $2::uuid)) THEN 'unknown_exercise'
      WHEN $6::uuid IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM gym_templates t WHERE t.id = $6::uuid AND t.owner_id = $2::uuid) THEN 'unknown_template'
      -- A set id already stored for another workout or another owner: sets never move.
      WHEN EXISTS (SELECT 1 FROM gym_sets g JOIN incoming i ON g.id = i.id
        WHERE g.owner_id <> $2::uuid OR g.workout_id <> $1::uuid) THEN 'id_conflict'
      WHEN $9::text IS NOT NULL AND EXISTS (SELECT 1 FROM gym_workouts w
        WHERE w.owner_id = $2::uuid AND w.external_id = $9::text AND w.id <> $1::uuid) THEN 'external_id_conflict'
      ELSE 'accepted' END AS outcome),
  saved AS (
    INSERT INTO gym_workouts AS w (id, owner_id, name, started_at, ended_at, template_id, notes, source,
                                   external_id, status, updated_at, received_at)
    SELECT $1::uuid, $2::uuid, $3::text, $4::timestamptz, $5::timestamptz, $6::uuid, $7::text, $8::text,
           $9::text, $10::text, $11::timestamptz, $12::timestamptz
    FROM decision WHERE outcome = 'accepted'
    ON CONFLICT (id) DO UPDATE
    SET name = EXCLUDED.name, started_at = EXCLUDED.started_at, ended_at = EXCLUDED.ended_at,
        template_id = EXCLUDED.template_id, notes = EXCLUDED.notes, source = EXCLUDED.source,
        external_id = EXCLUDED.external_id, status = EXCLUDED.status, updated_at = EXCLUDED.updated_at,
        received_at = EXCLUDED.received_at, ${MARK_RECEIVED}
    WHERE w.owner_id = EXCLUDED.owner_id AND w.updated_at < EXCLUDED.updated_at
    RETURNING w.id),
  saved_sets AS (
    INSERT INTO gym_sets AS g (id, owner_id, workout_id, exercise_id, exercise_order, set_number, kind, weight_kg,
                               reps, seconds, rpe, notes, completed_at, status, received_at)
    SELECT i.id, $2::uuid, $1::uuid, i.exercise_id, i.exercise_order, i.set_number, i.kind, i.weight_kg,
           i.reps, i.seconds, i.rpe, i.notes, i.completed_at, 'active', $12::timestamptz
    FROM incoming i WHERE EXISTS (SELECT 1 FROM saved)
    ON CONFLICT (id) DO UPDATE
    SET exercise_id = EXCLUDED.exercise_id, exercise_order = EXCLUDED.exercise_order,
        set_number = EXCLUDED.set_number, kind = EXCLUDED.kind, weight_kg = EXCLUDED.weight_kg,
        reps = EXCLUDED.reps, seconds = EXCLUDED.seconds, rpe = EXCLUDED.rpe, notes = EXCLUDED.notes,
        completed_at = EXCLUDED.completed_at, status = 'active', received_at = EXCLUDED.received_at
    WHERE g.owner_id = EXCLUDED.owner_id AND g.workout_id = EXCLUDED.workout_id
    RETURNING g.id),
  discarded AS (
    UPDATE gym_sets SET status = 'discarded', received_at = $12::timestamptz
    WHERE owner_id = $2::uuid AND workout_id = $1::uuid AND status = 'active'
      AND id NOT IN (SELECT id FROM incoming) AND EXISTS (SELECT 1 FROM saved)
    RETURNING id)
  SELECT CASE WHEN outcome = 'accepted' AND NOT EXISTS (SELECT 1 FROM saved) THEN 'stale' ELSE outcome END AS outcome
  FROM decision`;

// Runs FIRST in a sync batch that carries workouts with an external_id. The workout statement
// checks external_id_conflict on its own snapshot, so two requests saving different workout ids
// with the same (owner, external_id) at the same time would both pass the check and one would hit
// the unique index (gym_workouts_owner_external): the error would abort its whole batch and the
// phone would retry the identical batch for ever. One transaction-scoped advisory lock per
// (owner, external_id), taken before any workout statement (whose snapshot is taken later),
// serialises those writers: the second one waits, then sees the first one's row and reports
// external_id_conflict for that item only. Locks are taken in a fixed order (no deadlock between
// two batches) and released at commit or rollback. Every writer of gym_workouts goes through this
// path (the Worker and the Hevy import). $1 owner, $2 sorted distinct external ids.
export const LOCK_GYM_EXTERNAL_IDS = `
  SELECT count(pg_advisory_xact_lock(lock_key)) AS locked FROM (
    SELECT DISTINCT hashtextextended('jarvis_gym_external_id:' || $1::text || ':' || value, 0) AS lock_key
    FROM unnest($2::text[]) AS value ORDER BY lock_key) AS keys`;

// Public columns of each table, plus the receive marker as text (xid8 and bigint do not fit in a
// JavaScript number; they are only compared and copied into the cursor). The aliases differ from
// the column names on purpose: ORDER BY would otherwise sort by the text form ("10" < "9").
const MARKER = 'received_xid::text AS cursor_xid, received_seq::text AS cursor_seq';
export const EXERCISE_COLUMNS = 'id, name, kind, muscle_group, secondary_muscles, rest_seconds, status, updated_at';
export const TEMPLATE_COLUMNS = 'id, name, folder, exercises, status, updated_at';
export const WORKOUT_COLUMNS = 'id, name, started_at, ended_at, template_id, notes, source, external_id, status, updated_at';
export const SET_COLUMNS = `id, workout_id, exercise_id, exercise_order, set_number, kind, weight_kg, reps, seconds, rpe,
  notes, completed_at`;

// Rows received after the cursor ($2, $3) whose transaction is older than every running one, so
// that they are final (see migration 006). The three tables share one ordering.
const AFTER_CURSOR = `owner_id = $1 AND (received_xid, received_seq) > ($2::xid8, $3::bigint)
    AND received_xid < pg_snapshot_xmin(pg_current_snapshot())`;
export const gymChangesQuery = (table, columns) => `
  SELECT ${columns}, ${MARKER} FROM ${table}
  WHERE ${AFTER_CURSOR}
  ORDER BY received_xid, received_seq
  LIMIT $4`;
// The random identifier of this database (migration 007, one row), written into every cursor.
export const GYM_SYNC_EPOCH = 'SELECT epoch::text AS epoch FROM gym_sync_epoch';
// Active sets of the workouts that the workouts query of the same page can return.
export const GYM_CHANGES_SETS = `
  SELECT ${SET_COLUMNS} FROM gym_sets
  WHERE owner_id = $1 AND status = 'active' AND workout_id IN (
    SELECT id FROM gym_workouts WHERE ${AFTER_CURSOR} ORDER BY received_xid, received_seq LIMIT $4)
  ORDER BY workout_id, exercise_order, set_number, id`;

// The stored version of every item of a sync batch that came back "stale", read at the end of the
// same transaction (POST /sync returns it as `current`, so the phone can replace its losing local
// version). $2/$3: ids and updated_at of the batch's items of that type. A row is stale for this
// batch when the stored updated_at is the same or newer than the one sent and this transaction did
// not write it (rows accepted here carry this transaction's id in received_xid). Rejected items are
// never included: their reason is decided after "stale", so their stored version (if any) is older.
const STALE_ROWS = (table, alias) => `${table} ${alias}
    JOIN unnest($2::uuid[], $3::timestamptz[]) AS sent(id, updated_at) ON sent.id = ${alias}.id
    WHERE ${alias}.owner_id = $1 AND ${alias}.updated_at >= sent.updated_at AND ${alias}.received_xid <> pg_current_xact_id()`;
const prefixed = (alias, columns) => columns.split(',').map(column => `${alias}.${column.trim()}`).join(', ');
export const CURRENT_GYM_EXERCISES = `SELECT DISTINCT ON (x.id) ${prefixed('x', EXERCISE_COLUMNS)} FROM ${STALE_ROWS('gym_exercises', 'x')}`;
export const CURRENT_GYM_TEMPLATES = `SELECT DISTINCT ON (x.id) ${prefixed('x', TEMPLATE_COLUMNS)} FROM ${STALE_ROWS('gym_templates', 'x')}`;
export const CURRENT_GYM_WORKOUTS = `SELECT DISTINCT ON (x.id) ${prefixed('x', WORKOUT_COLUMNS)} FROM ${STALE_ROWS('gym_workouts', 'x')}`;
// Active sets of those workouts. A separate statement: under READ COMMITTED a write committed by
// another request between the two reads could make them differ; that write also moves the workout's
// receive marker, so the next GET /changes delivers the consistent version.
export const CURRENT_GYM_SETS = `
  SELECT ${SET_COLUMNS} FROM gym_sets
  WHERE owner_id = $1 AND status = 'active' AND workout_id IN (SELECT x.id FROM ${STALE_ROWS('gym_workouts', 'x')})
  ORDER BY workout_id, exercise_order, set_number, id`;

// Read methods for the coach tools (src/gym-coach.js). Two fixed orders instead of SQL built
// from input: oldest first, or newest first (the coach reads recent history first, so a limit
// leaves out the oldest workouts, never the latest).
const workoutsQuery = order => `
  SELECT ${WORKOUT_COLUMNS} FROM gym_workouts
  WHERE owner_id = $1 AND started_at >= $2::timestamptz AND started_at < $3::timestamptz
    AND ($4::text IS NULL OR status = $4::text)
  ORDER BY started_at ${order}, id ${order}
  LIMIT $5`;
export const LIST_GYM_WORKOUTS = workoutsQuery('ASC');
export const LIST_GYM_WORKOUTS_NEWEST = workoutsQuery('DESC');
export const LIST_GYM_SETS = `
  SELECT ${SET_COLUMNS} FROM gym_sets
  WHERE owner_id = $1 AND workout_id = ANY($2::uuid[]) AND status = 'active'
  ORDER BY workout_id, exercise_order, set_number, id`;
export const LIST_GYM_EXERCISES = `
  SELECT ${EXERCISE_COLUMNS} FROM gym_exercises
  WHERE owner_id = $1 AND ($2::text IS NULL OR status = $2::text)
  ORDER BY lower(name), id
  LIMIT $3`;
// Every active set of one exercise in workouts that were done (not discarded), oldest first,
// with the start and end of its workout so progress can be drawn over time.
export const LIST_GYM_EXERCISE_SETS = `
  SELECT s.id, s.workout_id, s.exercise_id, s.exercise_order, s.set_number, s.kind, s.weight_kg, s.reps,
         s.seconds, s.rpe, s.notes, s.completed_at, w.started_at, w.ended_at
  FROM gym_sets s
  JOIN gym_workouts w ON w.id = s.workout_id AND w.owner_id = s.owner_id
  WHERE s.owner_id = $1 AND s.exercise_id = $2 AND s.status = 'active' AND w.status = 'done'
  ORDER BY w.started_at, s.workout_id, s.exercise_order, s.set_number, s.id
  LIMIT $3`;

// Export (GET /api/v1/export, export_data): every row of the owner, discarded and archived ones
// included, in a stable order (oldest training first) so a capped list keeps the oldest part.
export const EXPORT_GYM = {
  gym_exercises: `SELECT ${EXERCISE_COLUMNS} FROM gym_exercises WHERE owner_id = $1 ORDER BY lower(name), id LIMIT $2`,
  gym_templates: `SELECT ${TEMPLATE_COLUMNS} FROM gym_templates WHERE owner_id = $1 ORDER BY lower(name), id LIMIT $2`,
  gym_workouts: `SELECT ${WORKOUT_COLUMNS} FROM gym_workouts WHERE owner_id = $1 ORDER BY started_at, id LIMIT $2`,
  gym_sets: `
    SELECT s.id, s.workout_id, s.exercise_id, s.exercise_order, s.set_number, s.kind, s.weight_kg, s.reps, s.seconds,
           s.rpe, s.notes, s.completed_at, s.status
    FROM gym_sets s JOIN gym_workouts w ON w.id = s.workout_id AND w.owner_id = s.owner_id
    WHERE s.owner_id = $1
    ORDER BY w.started_at, s.workout_id, s.exercise_order, s.set_number, s.id
    LIMIT $2`,
};

const json = value => (value === null || value === undefined ? null : JSON.stringify(value));

// `run(text, values)` runs one statement; `transaction(statements, { readOnly })` runs a list of
// { text, values } atomically and returns the rows of each statement. Production passes Neon's
// non-interactive transaction; integration tests pass a pg client between BEGIN and COMMIT.
export function gymOperations(run, transaction) {
  // Timestamps travel as ISO 8601 text, which PostgreSQL reads without timezone ambiguity.
  const prepare = values => values.map(value => value instanceof Date ? value.toISOString() : value);
  const query = (text, values) => run(text, prepare(values));
  const atomically = (statements, options) =>
    transaction(statements.map(({ text, values }) => ({ text, values: prepare(values) })), options);
  return {
    // Items are already validated by src/gym.js. Returns { outcomes: [{ type, id, outcome }] in input
    // order, current: { exercises, templates, workouts, sets } } where `current` holds the stored
    // version of every stale item, read at the end of the same transaction.
    async syncGym(owner, { exercises = [], templates = [], workouts = [] }, now) {
      const items = [
        ...exercises.map(item => ({ type: 'exercise', id: item.id, text: UPSERT_GYM_EXERCISE, values: [item.id, owner,
          item.name, item.kind, item.muscle_group, json(item.secondary_muscles), item.rest_seconds, item.status,
          item.updated_at, now] })),
        ...templates.map(item => ({ type: 'template', id: item.id, text: UPSERT_GYM_TEMPLATE, values: [item.id, owner,
          item.name, item.folder, json(item.exercises), item.status, item.updated_at, now] })),
        ...workouts.map(item => ({ type: 'workout', id: item.id, text: UPSERT_GYM_WORKOUT, values: [item.id, owner,
          item.name, item.started_at, item.ended_at, item.template_id, item.notes, item.source, item.external_id,
          item.status, item.updated_at, now, json(item.sets)] })),
      ];
      const current = { exercises: [], templates: [], workouts: [], sets: [] };
      if (!items.length) return { outcomes: [], current };
      const sent = list => [list.map(item => item.id), list.map(item => item.updated_at)];
      const reads = [
        { text: CURRENT_GYM_EXERCISES, values: [owner, ...sent(exercises)] },
        { text: CURRENT_GYM_TEMPLATES, values: [owner, ...sent(templates)] },
        { text: CURRENT_GYM_WORKOUTS, values: [owner, ...sent(workouts)] },
        { text: CURRENT_GYM_SETS, values: [owner, ...sent(workouts)] },
      ];
      const externalIds = [...new Set(workouts.map(item => item.external_id).filter(value => value !== null))].sort();
      const locks = externalIds.length ? [{ text: LOCK_GYM_EXTERNAL_IDS, values: [owner, externalIds] }] : [];
      const results = (await atomically([...locks, ...items, ...reads])).slice(locks.length);
      [current.exercises, current.templates, current.workouts, current.sets] = results.slice(items.length);
      return { outcomes: items.map((item, index) => ({ type: item.type, id: item.id, outcome: results[index][0].outcome })),
        current };
    },
    // One page of changes after `after` ({ xid, seq } as decimal text). All the reads share one
    // snapshot (repeatable read), so the sets match the workouts returned with them. `epoch` is the
    // identifier of this database (migration 007) that the cursor carries.
    async gymChanges(owner, { after, limit }) {
      const values = [owner, after.xid, after.seq, limit];
      const [epochRows, exercises, templates, workouts, sets] = await atomically([
        { text: GYM_SYNC_EPOCH, values: [] },
        { text: gymChangesQuery('gym_exercises', EXERCISE_COLUMNS), values },
        { text: gymChangesQuery('gym_templates', TEMPLATE_COLUMNS), values },
        { text: gymChangesQuery('gym_workouts', WORKOUT_COLUMNS), values },
        { text: GYM_CHANGES_SETS, values },
      ], { readOnly: true });
      if (epochRows.length !== 1) throw new Error('gym_sync_epoch_missing');
      return { epoch: epochRows[0].epoch, exercises, templates, workouts, sets };
    },
    listGymWorkouts(owner, { from, to, status = 'done', limit, newestFirst = false }) {
      return query(newestFirst ? LIST_GYM_WORKOUTS_NEWEST : LIST_GYM_WORKOUTS, [owner, from, to, status, limit]);
    },
    listGymSets(owner, workoutIds) {
      return workoutIds.length ? query(LIST_GYM_SETS, [owner, workoutIds]) : Promise.resolve([]);
    },
    listGymExercises(owner, { status = null, limit }) {
      return query(LIST_GYM_EXERCISES, [owner, status, limit]);
    },
    listGymExerciseSets(owner, exerciseId, { limit }) {
      return query(LIST_GYM_EXERCISE_SETS, [owner, exerciseId, limit]);
    },
    exportGymTable(owner, table, limit) {
      if (!Object.hasOwn(EXPORT_GYM, table)) throw new Error('unknown_table');
      return query(EXPORT_GYM[table], [owner, limit]);
    },
  };
}
