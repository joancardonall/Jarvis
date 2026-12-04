import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { MUSCLES as GYM_MUSCLES, EXERCISE_KINDS as GYM_EXERCISE_KINDS, SET_KINDS as GYM_SET_KINDS } from '../src/gym.js';
import { DOCUMENT_OWNER_LIMIT, DOCUMENT_VERSION_LIMIT, DOCUMENT_VERSIONS_KEPT, TITLE_FORBIDDEN } from '../src/documents.js';

const checksum = value => createHash('sha256').update(value).digest('hex');
export async function migrationDefinition() {
  const sql = await readFile(new URL('../migrations/001_projects.sql', import.meta.url), 'utf8');
  return { sql, hash: checksum(sql) };
}

// Migrations applied after version 001, in order.
const LATER_MIGRATIONS = [{ version: '002', file: '002_oauth_grants.sql' },
  { version: '003', file: '003_tasks_notes_summary.sql' }, { version: '004', file: '004_courses.sql' },
  { version: '005', file: '005_working_memory.sql' }, { version: '006', file: '006_gym.sql' },
  { version: '007', file: '007_gym_sync_epoch.sql' }, { version: '008', file: '008_documents.sql' }];
const withoutTransaction = sql => sql.replace(/^BEGIN;\s*/, '').replace(/COMMIT;\s*$/, '');

export async function laterMigrations() {
  return Promise.all(LATER_MIGRATIONS.map(async ({ version, file }) => {
    const sql = await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8');
    return { version, sql, hash: checksum(sql) };
  }));
}

// Applies every pending migration inside one transaction and records its checksum in a ledger.
// Repeating the command is safe; a reviewed file that changed after being applied is refused.
export async function migrate(client) {
  await client.query('BEGIN');
  try {
    await applyMigrations(client);
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; }
}

// The migration steps without transaction control, so a restore can run them and insert the
// data inside one single transaction.
async function applyMigrations(client) {
  const definition = await migrationDefinition();
  {
    const existing = await client.query("SELECT to_regclass('public.jarvis_migrations') AS ledger, to_regclass('public.projects') AS projects");
    if (existing.rows[0].ledger) {
      const record = await client.query("SELECT sha256 FROM public.jarvis_migrations WHERE version = '001'");
      if (record.rows[0]?.sha256 !== definition.hash || !existing.rows[0].projects) throw new Error('migration_mismatch');
    } else {
      if (existing.rows[0].projects) throw new Error('untracked_existing_schema');
      // The reviewed SQL includes BEGIN/COMMIT for psql. One outer transaction also records its checksum.
      await client.query(withoutTransaction(definition.sql));
      await client.query('CREATE TABLE public.jarvis_migrations (version text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
      await client.query('INSERT INTO public.jarvis_migrations(version, sha256) VALUES ($1, $2)', ['001', definition.hash]);
    }
    for (const migration of await laterMigrations()) {
      const record = await client.query('SELECT sha256 FROM public.jarvis_migrations WHERE version = $1', [migration.version]);
      if (record.rows[0]) {
        if (record.rows[0].sha256 !== migration.hash) throw new Error('migration_mismatch');
        continue;
      }
      await client.query(withoutTransaction(migration.sql));
      await client.query('INSERT INTO public.jarvis_migrations(version, sha256) VALUES ($1, $2)', [migration.version, migration.hash]);
    }
  }
}

// Runtime privileges: the application role can read and write rows but never delete them, alter
// the schema or change who owns a row (owner_id, ids and fingerprints are not updatable columns).
export const RUNTIME_GRANTS = [
  `GRANT SELECT, INSERT, UPDATE (idempotency_key, name, description, status, priority, review_at,
     snoozed_until, updated_at, last_activity_at, current_state, current_state_updated_at) ON public.projects TO jarvis_runtime`,
  // OAuth grants: only the columns the token flow changes. owner_id, the redirect and the audience
  // (G4: 'gym' tokens are limited to the gym routes) are fixed when the connection is created, so
  // not even a bug in the Worker could widen a gym connection to full access. Revoking the
  // table-level privilege first also removes the broad grant applied before migration 006.
  'REVOKE UPDATE ON public.oauth_grants FROM jarvis_runtime',
  `GRANT SELECT, INSERT, UPDATE (code_used_at, access_hash, access_expires_at, refresh_hash, refresh_expires_at,
     previous_refresh_hash, superseded_refresh_hash, refresh_rotated_at, revoked_at) ON public.oauth_grants TO jarvis_runtime`,
  `GRANT SELECT, INSERT, UPDATE (idempotency_key, title, notes, status, priority, due_date, project_id,
     course_id, completed_at, updated_at) ON public.tasks TO jarvis_runtime`,
  `GRANT SELECT, INSERT, UPDATE (idempotency_key, content, kind, status, updated_at, source_type, source_ref,
     source_date) ON public.notes TO jarvis_runtime`,
  'GRANT SELECT, INSERT, UPDATE (status, attempts, updated_at) ON public.summary_runs TO jarvis_runtime',
  'GRANT SELECT, INSERT, UPDATE (idempotency_key, name, code, term, notes, status, updated_at) ON public.courses TO jarvis_runtime',
  'GRANT SELECT, INSERT, UPDATE (teacher, schedule, location, status, updated_at) ON public.course_groups TO jarvis_runtime',
  // Gym (006). The receive marker columns change on every accepted version; ids, owner_id and the
  // workout of a set never change.
  'GRANT USAGE ON SEQUENCE public.gym_receive_seq TO jarvis_runtime',
  `GRANT SELECT, INSERT, UPDATE (name, kind, muscle_group, secondary_muscles, rest_seconds, status, updated_at,
     received_at, received_xid, received_seq) ON public.gym_exercises TO jarvis_runtime`,
  `GRANT SELECT, INSERT, UPDATE (name, folder, exercises, status, updated_at, received_at, received_xid,
     received_seq) ON public.gym_templates TO jarvis_runtime`,
  `GRANT SELECT, INSERT, UPDATE (name, started_at, ended_at, template_id, notes, source, external_id, status,
     updated_at, received_at, received_xid, received_seq) ON public.gym_workouts TO jarvis_runtime`,
  `GRANT SELECT, INSERT, UPDATE (exercise_id, exercise_order, set_number, kind, weight_kg, reps, seconds, rpe, notes,
     completed_at, status, received_at) ON public.gym_sets TO jarvis_runtime`,
  // Gym sync epoch (007): the identifier of this database written into every changes cursor. Read
  // only: the Worker can never change it, so it cannot make old cursors valid again.
  'GRANT SELECT ON public.gym_sync_epoch TO jarvis_runtime',
  // Documents (008, D035): only the editable columns of a document. A replaced version is written
  // once and never changed: no UPDATE at all on document_versions, and no DELETE anywhere.
  `GRANT SELECT, INSERT, UPDATE (idempotency_key, title, content, kind, tags, status, version, project_id, course_id,
     updated_at, content_updated_at) ON public.documents TO jarvis_runtime`,
  'GRANT SELECT, INSERT ON public.document_versions TO jarvis_runtime',
];
// What `npm run db:verify` checks while connected AS the runtime role: every value must be true.
// Exported so the operations test runs exactly the same query against a real cluster.
export const RUNTIME_PRIVILEGE_CHECK = `SELECT
    NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolbypassrls AS limited,
    NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = (SELECT oid FROM pg_roles WHERE rolname=current_user)) AS no_memberships,
    has_table_privilege(current_user, 'public.projects','SELECT') AS can_read,
    has_table_privilege(current_user, 'public.projects','INSERT') AS can_insert,
    has_column_privilege(current_user,'public.projects','idempotency_key','UPDATE') AS can_replay,
    NOT has_table_privilege(current_user,'public.projects','DELETE') AS no_delete,
    has_column_privilege(current_user,'public.projects','status','UPDATE') AS can_edit_project,
    NOT has_column_privilege(current_user,'public.projects','owner_id','UPDATE') AS project_owner_fixed,
    has_table_privilege(current_user,'public.tasks','SELECT, INSERT') AS can_use_tasks,
    has_column_privilege(current_user,'public.tasks','status','UPDATE') AS can_edit_task,
    NOT has_column_privilege(current_user,'public.tasks','owner_id','UPDATE') AS task_owner_fixed,
    has_table_privilege(current_user,'public.notes','SELECT, INSERT') AS can_use_notes,
    NOT has_column_privilege(current_user,'public.notes','owner_id','UPDATE') AS note_owner_fixed,
    has_table_privilege(current_user,'public.summary_runs','SELECT, INSERT') AS can_use_ledger,
    NOT has_table_privilege(current_user,'public.tasks','DELETE') AS no_task_delete,
    NOT has_table_privilege(current_user,'public.notes','DELETE') AS no_note_delete,
    has_table_privilege(current_user,'public.courses','SELECT, INSERT') AS can_use_courses,
    has_table_privilege(current_user,'public.course_groups','SELECT, INSERT') AS can_use_groups,
    has_column_privilege(current_user,'public.tasks','course_id','UPDATE') AS can_link_course,
    NOT has_column_privilege(current_user,'public.courses','owner_id','UPDATE') AS course_owner_fixed,
    NOT has_table_privilege(current_user,'public.courses','DELETE') AS no_course_delete,
    has_column_privilege(current_user,'public.projects','current_state','UPDATE') AS can_set_current_state,
    has_column_privilege(current_user,'public.notes','source_ref','UPDATE') AS can_set_provenance,
    NOT has_column_privilege(current_user,'public.notes','owner_id','UPDATE') AS note_owner_still_fixed,
    has_table_privilege(current_user, 'public.oauth_grants','SELECT, INSERT') AS can_use_grants,
    has_column_privilege(current_user,'public.oauth_grants','refresh_hash','UPDATE') AS can_rotate_tokens,
    NOT has_column_privilege(current_user,'public.oauth_grants','audience','UPDATE') AS grant_audience_fixed,
    NOT has_column_privilege(current_user,'public.oauth_grants','owner_id','UPDATE') AS grant_owner_fixed,
    has_table_privilege(current_user,'public.gym_exercises','SELECT, INSERT') AS can_use_gym_exercises,
    has_table_privilege(current_user,'public.gym_templates','SELECT, INSERT') AS can_use_gym_templates,
    has_table_privilege(current_user,'public.gym_workouts','SELECT, INSERT') AS can_use_gym_workouts,
    has_table_privilege(current_user,'public.gym_sets','SELECT, INSERT') AS can_use_gym_sets,
    has_column_privilege(current_user,'public.gym_sets','status','UPDATE') AS can_discard_gym_sets,
    has_sequence_privilege(current_user,'public.gym_receive_seq','USAGE') AS can_mark_gym_receipt,
    NOT has_column_privilege(current_user,'public.gym_workouts','owner_id','UPDATE') AS gym_workout_owner_fixed,
    NOT has_column_privilege(current_user,'public.gym_sets','owner_id','UPDATE') AS gym_set_owner_fixed,
    NOT has_column_privilege(current_user,'public.gym_sets','workout_id','UPDATE') AS gym_set_workout_fixed,
    NOT has_column_privilege(current_user,'public.gym_exercises','owner_id','UPDATE') AS gym_exercise_owner_fixed,
    NOT has_column_privilege(current_user,'public.gym_templates','owner_id','UPDATE') AS gym_template_owner_fixed,
    NOT has_table_privilege(current_user,'public.gym_workouts','DELETE') AS no_gym_workout_delete,
    NOT has_table_privilege(current_user,'public.gym_sets','DELETE') AS no_gym_set_delete,
    NOT has_table_privilege(current_user,'public.gym_exercises','DELETE') AS no_gym_exercise_delete,
    NOT has_table_privilege(current_user,'public.gym_templates','DELETE') AS no_gym_template_delete,
    NOT has_table_privilege(current_user,'public.oauth_grants','DELETE') AS no_grant_delete,
    has_table_privilege(current_user,'public.gym_sync_epoch','SELECT') AS can_read_gym_epoch,
    NOT has_table_privilege(current_user,'public.gym_sync_epoch','INSERT') AS no_gym_epoch_insert,
    NOT has_table_privilege(current_user,'public.gym_sync_epoch','UPDATE') AS no_gym_epoch_update,
    NOT has_table_privilege(current_user,'public.gym_sync_epoch','DELETE') AS no_gym_epoch_delete,
    has_table_privilege(current_user,'public.documents','SELECT, INSERT') AS can_use_documents,
    has_column_privilege(current_user,'public.documents','content','UPDATE') AS can_edit_documents,
    has_column_privilege(current_user,'public.documents','version','UPDATE') AS can_version_documents,
    NOT has_column_privilege(current_user,'public.documents','owner_id','UPDATE') AS document_owner_fixed,
    NOT has_column_privilege(current_user,'public.documents','id','UPDATE') AS document_id_fixed,
    NOT has_column_privilege(current_user,'public.documents','request_hash','UPDATE') AS document_fingerprint_fixed,
    NOT has_table_privilege(current_user,'public.documents','DELETE') AS no_document_delete,
    NOT has_table_privilege(current_user,'public.documents','TRUNCATE') AS no_document_truncate,
    has_table_privilege(current_user,'public.document_versions','SELECT, INSERT') AS can_save_document_versions,
    NOT has_any_column_privilege(current_user,'public.document_versions','UPDATE') AS no_document_version_update,
    NOT has_table_privilege(current_user,'public.document_versions','DELETE') AS no_document_version_delete,
    NOT has_table_privilege(current_user,'public.document_versions','TRUNCATE') AS no_document_version_truncate,
    NOT has_schema_privilege(current_user,'public','CREATE') AS no_ddl
    FROM pg_roles WHERE rolname=current_user`;

export async function grantRuntime(client) {
  for (const statement of RUNTIME_GRANTS) await client.query(statement);
}

// Logical backup: the user's data, that is projects, courses, tasks, notes, gym data and documents
// with their versions. OAuth grants and
// the summary ledger are operational state and are deliberately left out: after a restore, clients
// log in again. Every value is validated before it is written or restored.
// Format 6 is written (format 5 plus documents and document_versions, D035); formats 2 (before
// courses), 3 (before working memory), 4 (before gym) and 5 (before documents) can still be
// restored: fields and tables added later take their defaults, exactly as the migrations give
// them to existing rows (no gym rows, no documents).
const id = z.string().uuid();
const instant = z.iso.datetime();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();
const key = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/).nullable();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const priority = z.enum(['low', 'normal', 'high']);
const muscle = z.enum(GYM_MUSCLES);
const gymName = z.string().min(1).max(100);
const numericText = z.string().regex(/^-?\d{1,4}(\.\d{1,20})?$/);
// Documents count characters as code points, like PostgreSQL's char_length; a title is one line
// (the same rule as the CHECK of migration 008).
const documentTitle = z.string().refine(value => value.trim().length > 0 && Array.from(value).length <= 200 &&
  !TITLE_FORBIDDEN.test(value));
const documentText = z.string().refine(value => Array.from(value).length <= 100000);
// Order matters for restoring: a table comes after the tables it references.
const TABLES = {
  projects: z.object({ id, owner_id: id, name: z.string().min(1).max(200), description: z.string().max(2000),
    status: z.enum(['active', 'paused', 'completed', 'archived']), priority, review_at: day, snoozed_until: day,
    created_at: instant, updated_at: instant, last_activity_at: instant, idempotency_key: key, request_hash: hash,
    current_state: z.string().max(2000).default(''), current_state_updated_at: instant.nullable().default(null) }).strict(),
  courses: z.object({ id, owner_id: id, name: z.string().min(1).max(200), code: z.string().max(40),
    term: z.string().max(60), notes: z.string().max(4000), status: z.enum(['active', 'archived']),
    created_at: instant, updated_at: instant, idempotency_key: key, request_hash: hash }).strict(),
  course_groups: z.object({ id, owner_id: id, course_id: id, kind: z.enum(['theory', 'seminar', 'lab', 'other']),
    label: z.string().max(60), teacher: z.string().max(200), schedule: z.string().max(300),
    location: z.string().max(200), status: z.enum(['active', 'inactive']), created_at: instant, updated_at: instant }).strict(),
  tasks: z.object({ id, owner_id: id, project_id: id.nullable(), title: z.string().min(1).max(300),
    notes: z.string().max(4000), status: z.enum(['open', 'done', 'cancelled']), priority, due_date: day,
    created_at: instant, updated_at: instant, completed_at: instant.nullable(), idempotency_key: key, request_hash: hash,
    course_id: id.nullable().default(null) }).strict(),
  notes: z.object({ id, owner_id: id, project_id: id.nullable(),
    kind: z.enum(['decision', 'open_question', 'fact', 'preference', 'note', 'update']), content: z.string().min(1).max(4000),
    source: z.string().max(200), status: z.enum(['active', 'inactive']),
    created_at: instant, updated_at: instant, idempotency_key: key, request_hash: hash,
    course_id: id.nullable().default(null),
    source_type: z.enum(['conversation', 'gmail', 'calendar', 'drive', 'notion', 'web', 'other']).default('conversation'),
    source_ref: z.string().max(500).default(''), source_date: day.default(null) }).strict(),
  // Documents (008, format 6), then their replaced versions (which point to a document).
  documents: z.object({ id, owner_id: id, project_id: id.nullable(), course_id: id.nullable(),
    kind: z.enum(['profile', 'reference', 'note']), title: documentTitle, content: documentText,
    tags: z.array(z.string().regex(/^[a-z0-9-]{1,40}$/)).max(10), status: z.enum(['active', 'archived']),
    version: z.number().int().min(1), created_at: instant, updated_at: instant, content_updated_at: instant,
    idempotency_key: key, request_hash: hash }).strict(),
  document_versions: z.object({ document_id: id, owner_id: id, version: z.number().int().min(1), title: documentTitle,
    content: documentText, created_at: instant }).strict(),
  // Gym (006, format 5). The receive marker (received_xid, received_seq) is NOT in the file: it
  // is the position of a row in GET /gym/changes of THIS database. On restore the column defaults
  // give every row a new marker inside the restore transaction, so a phone that syncs from an
  // empty cursor receives everything. received_at (when the server stored it) is kept as it was.
  // numeric columns (weight_kg, rpe) travel as text so no decimal is ever rounded.
  gym_exercises: z.object({ id, owner_id: id, name: gymName, kind: z.enum(GYM_EXERCISE_KINDS), muscle_group: muscle,
    secondary_muscles: z.array(muscle).max(GYM_MUSCLES.length).nullable(), rest_seconds: z.number().int().min(0).max(3600).nullable(),
    status: z.enum(['active', 'archived']), updated_at: instant, received_at: instant }).strict(),
  gym_templates: z.object({ id, owner_id: id, name: gymName, folder: z.string().max(100).nullable(),
    exercises: z.array(z.object({ exercise_id: id, sets: z.number().int().min(1).max(20),
      rest_seconds: z.number().int().min(0).max(3600).nullable() }).strict()).max(50),
    status: z.enum(['active', 'archived']), updated_at: instant, received_at: instant }).strict(),
  gym_workouts: z.object({ id, owner_id: id, name: gymName, started_at: instant, ended_at: instant.nullable(),
    template_id: id.nullable(), notes: z.string().max(2000).nullable(), source: z.enum(['app', 'hevy']),
    external_id: z.string().min(1).max(200).nullable(), status: z.enum(['done', 'discarded']), updated_at: instant,
    received_at: instant }).strict(),
  gym_sets: z.object({ id, owner_id: id, workout_id: id, exercise_id: id, exercise_order: z.number().int().min(0).max(999),
    set_number: z.number().int().min(0).max(999), kind: z.enum(GYM_SET_KINDS), weight_kg: numericText.nullable(),
    reps: z.number().int().min(0).max(1000).nullable(), seconds: z.number().int().min(0).max(86400).nullable(),
    rpe: numericText.nullable(), notes: z.string().max(1000).nullable(), completed_at: instant.nullable(),
    status: z.enum(['active', 'discarded']), received_at: instant }).strict(),
};
// jsonb columns are sent to PostgreSQL as JSON text (pg would turn a JavaScript array into a
// PostgreSQL array literal instead).
const JSON_COLUMNS = { gym_templates: ['exercises'] };
const payloadSchema = z.object({ format: z.union([z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6)]),
  migrations: z.record(z.string(), z.string()),
  projects: z.array(TABLES.projects).max(10000), courses: z.array(TABLES.courses).max(1000).default([]),
  course_groups: z.array(TABLES.course_groups).max(10000).default([]),
  tasks: z.array(TABLES.tasks).max(50000), notes: z.array(TABLES.notes).max(50000),
  // The growth limits of the application (src/documents.js) are checked per owner and per document
  // below (documentLimitProblem): 1,000 documents per owner, 500 stored versions per document.
  documents: z.array(TABLES.documents).max(DOCUMENT_OWNER_LIMIT * 10).default([]),
  document_versions: z.array(TABLES.document_versions).max(DOCUMENT_OWNER_LIMIT * 10 * DOCUMENT_VERSION_LIMIT).default([]),
  gym_exercises: z.array(TABLES.gym_exercises).max(10000).default([]),
  gym_templates: z.array(TABLES.gym_templates).max(10000).default([]),
  gym_workouts: z.array(TABLES.gym_workouts).max(100000).default([]),
  gym_sets: z.array(TABLES.gym_sets).max(1000000).default([]) }).strict();

export async function migrationHashes() {
  const later = await laterMigrations();
  return Object.fromEntries([['001', (await migrationDefinition()).hash], ...later.map(item => [item.version, item.hash])]);
}

// The same growth limits as the application: a file above them was not written by Jarvis (or the
// limits changed) and is refused with a message that says what to do.
function documentLimitProblem(payload) {
  const count = (rows, key) => rows.reduce((counts, row) => counts.set(key(row), (counts.get(key(row)) ?? 0) + 1), new Map());
  const owners = Math.max(0, ...count(payload.documents, row => row.owner_id).values());
  const versions = Math.max(0, ...count(payload.document_versions, row => row.document_id).values());
  if (owners > DOCUMENT_OWNER_LIMIT) return `${owners} documents of one owner (limit ${DOCUMENT_OWNER_LIMIT})`;
  if (versions > DOCUMENT_VERSION_LIMIT) return `${versions} stored versions of one document (limit ${DOCUMENT_VERSION_LIMIT})`;
  return null;
}
const checkDocumentLimits = payload => {
  const problem = documentLimitProblem(payload);
  if (problem) {
    throw new Error(`snapshot_document_limit: ${problem}. Archive what is not needed and run ` +
      '`npm run data:purge -- --days N` (preview first; it also trims old document versions), then back up again.');
  }
  return payload;
};

export function packSnapshot(payload) {
  const validated = checkDocumentLimits(payloadSchema.parse(payload));
  let text;
  try { text = JSON.stringify(validated); } catch (error) {
    // A JavaScript string cannot hold more than about 500 MB: the backup is one JSON file.
    if (error instanceof RangeError) {
      throw new Error('snapshot_too_large: the backup does not fit in one file. Run `npm run data:purge -- --days N` ' +
        '(preview first) to erase archived documents and trim old document versions, then back up again.');
    }
    throw error;
  }
  return { payload: validated, sha256: checksum(text) };
}

// A snapshot is restorable when it is intact and every migration it was taken under is still one
// of ours, unchanged. Newer migrations are fine: they are applied before the rows are inserted.
export async function validateSnapshot(snapshot) {
  if (snapshot?.sha256 !== checksum(JSON.stringify(snapshot?.payload))) throw new Error('invalid_snapshot');
  const payload = checkDocumentLimits(payloadSchema.parse(snapshot.payload));
  const current = await migrationHashes();
  const taken = Object.entries(payload.migrations);
  if (!taken.length || !taken.every(([version, sha]) => current[version] === sha)) throw new Error('invalid_snapshot');
  return payload;
}

// The rows of a snapshot in a form that can be compared across formats (used to verify a restore).
export function snapshotRows(payload) {
  const parsed = payloadSchema.parse(payload);
  return Object.fromEntries(Object.keys(TABLES).map(table => [table, parsed[table]]));
}

// pg returns timestamps and dates as Date objects; the snapshot stores unambiguous text.
const DAY_COLUMNS = ['review_at', 'snoozed_until', 'due_date', 'source_date'];
const pad = number => String(number).padStart(2, '0');
function plain(row) {
  return Object.fromEntries(Object.entries(row).map(([name, value]) => {
    if (!(value instanceof Date)) return [name, value];
    return [name, DAY_COLUMNS.includes(name)
      ? `${String(value.getFullYear()).padStart(4, '0')}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}` : value.toISOString()];
  }));
}

export async function snapshotData(client) {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const migrations = await migrationHashes();
    const ledger = await client.query('SELECT version, sha256 FROM public.jarvis_migrations ORDER BY version');
    if (JSON.stringify(Object.fromEntries(ledger.rows.map(row => [row.version, row.sha256]))) !== JSON.stringify(migrations)) {
      throw new Error('migration_mismatch');
    }
    const payload = { format: 6, migrations };
    for (const [table, schema] of Object.entries(TABLES)) {
      // Explicit column list in the schema's order, so the file does not depend on column order in the database.
      const order = table === 'document_versions' ? 'document_id, version' : 'id';
      payload[table] = (await client.query(`SELECT ${Object.keys(schema.shape).join(', ')} FROM public.${table} ORDER BY ${order}`))
        .rows.map(plain);
    }
    const snapshot = packSnapshot(payload);
    await client.query('COMMIT');
    return snapshot;
  } catch (error) { await client.query('ROLLBACK'); throw error; }
}

export async function restoreData(client, snapshot) {
  const payload = await validateSnapshot(snapshot);
  // Restores are never allowed over existing application or migration state.
  const tables = await client.query("SELECT 1 FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema') LIMIT 1");
  if (tables.rowCount) throw new Error('restore_database_not_empty');
  // Schema, ledger and rows in one transaction: a failed restore leaves the database empty again.
  await client.query('BEGIN');
  try {
    await applyMigrations(client);
    // Table and column names come from the fixed schemas above, never from the snapshot file.
    for (const [table, schema] of Object.entries(TABLES)) {
      const columns = Object.keys(schema.shape);
      const insert = `INSERT INTO public.${table} (${columns.join(', ')}) VALUES (${columns.map((_, index) => `$${index + 1}`).join(', ')})`;
      const json = JSON_COLUMNS[table] ?? [];
      for (const row of payload[table]) {
        await client.query(insert, columns.map(column => (json.includes(column) ? JSON.stringify(row[column]) : row[column])));
      }
    }
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; }
}

// --- Data policy operations (D027). Run by the developer with the migration role, never by the Worker. ---

// Permanently erases what the user already discarded (forgotten notes, cancelled tasks, archived
// projects and courses with everything inside them; discarded gym workouts and sets, and archived
// gym templates and exercises nothing kept uses; archived documents with their versions) once it
// is older than `days`, plus expired operational rows. It also trims the version history of the
// documents that are kept: stored versions older than `days`, except the newest
// DOCUMENT_VERSIONS_KEPT of each document (the remedy for document_version_limit). A document that
// is not erased is never erased with its project or course, whatever its status: it only loses the
// link. With confirm = false everything runs and is rolled back: an exact preview.
// Command-line arguments of the purge: `--days N` and `--confirm`, nothing else. Erasing needs an
// explicit period, so a typo (`--day 90`, `--days=90`, an empty value) can never erase with a default.
export function purgeArguments(args) {
  let days = null;
  let confirm = false;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--confirm' && !confirm) confirm = true;
    else if (args[index] === '--days' && days === null && /^\d{1,4}$/.test(args[index + 1] ?? '')) days = Number(args[++index]);
    else throw new Error('invalid_purge_arguments');
  }
  if (confirm && days === null) throw new Error('invalid_purge_arguments');
  return { days: days ?? 30, confirm };
}

export async function purgeDiscarded(client, { days, confirm = false, now = new Date() }) {
  if (!Number.isInteger(days) || days < 0 || days > 3650) throw new Error('invalid_days');
  const cutoff = new Date(now.getTime() - days * 86400000).toISOString();
  const count = async (text, values = [cutoff]) => (await client.query(text, values)).rowCount;
  const archivedProjects = "SELECT id FROM public.projects WHERE status = 'archived' AND updated_at < $1";
  const archivedCourses = "SELECT id FROM public.courses WHERE status = 'archived' AND updated_at < $1";
  // Gym rows are aged by received_at, the server's own instant of the last accepted write (the
  // sync sets it on every version it stores, a change of status included), never by updated_at:
  // updated_at is written by the phone, so anything holding a gym token could otherwise discard a
  // workout with a months-old updated_at and have the next purge erase it at once, skipping the
  // grace period of D027. Projects, courses, tasks and notes use updated_at, which only the server sets.
  const discardedWorkouts = "SELECT id FROM public.gym_workouts WHERE status = 'discarded' AND received_at < $1";
  const archivedTemplate = "t.status = 'archived' AND t.received_at < $1";
  const archivedExercise = "e.status = 'archived' AND e.received_at < $1";
  const archivedDocuments = "SELECT id FROM public.documents WHERE status = 'archived' AND updated_at < $1";
  await client.query('BEGIN');
  try {
    // Documents (D035): archived documents older than the period, with their versions (first: they
    // point to the document). A document that is kept (active, or archived more recently) is never
    // erased with its project or course: it only loses the link to what is being erased (below).
    const documentVersionsErased = await count(`DELETE FROM public.document_versions WHERE document_id IN (${archivedDocuments})`);
    const documentsErased = await count(`DELETE FROM public.documents WHERE id IN (${archivedDocuments})`);
    // Old versions of the documents that are kept: older than the period and not among the newest
    // DOCUMENT_VERSIONS_KEPT of their document. The newest ones are never touched, so the stored
    // numbers keep reaching `version - 1` (UPDATE_DOCUMENT counts on it).
    const documentVersionsTrimmed = await count(`DELETE FROM public.document_versions v USING (
        SELECT document_id, version, row_number() OVER (PARTITION BY document_id ORDER BY version DESC) AS newest
        FROM public.document_versions) ranked
      WHERE v.document_id = ranked.document_id AND v.version = ranked.version
        AND ranked.newest > ${DOCUMENT_VERSIONS_KEPT} AND v.created_at < $1`);
    // A task or note inside an archived project (or course) that also belongs to a live course (or
    // project) is still in use: it only loses the link to what is being erased.
    const unlinked = {};
    for (const table of ['tasks', 'notes']) {
      unlinked[table] = await count(`UPDATE public.${table} SET project_id = NULL WHERE project_id IN (${archivedProjects})
        AND course_id IS NOT NULL AND course_id NOT IN (${archivedCourses})`)
        + await count(`UPDATE public.${table} SET course_id = NULL WHERE course_id IN (${archivedCourses})
        AND project_id IS NOT NULL AND project_id NOT IN (${archivedProjects})`);
    }
    unlinked.documents = await count(`UPDATE public.documents SET project_id = NULL WHERE project_id IN (${archivedProjects})`)
      + await count(`UPDATE public.documents SET course_id = NULL WHERE course_id IN (${archivedCourses})`);
    const erased = {
      documents: documentsErased,
      document_versions: documentVersionsErased,
      document_versions_trimmed: documentVersionsTrimmed,
      notes: await count(`DELETE FROM public.notes WHERE (status = 'inactive' AND updated_at < $1)
        OR project_id IN (${archivedProjects}) OR course_id IN (${archivedCourses})`),
      tasks: await count(`DELETE FROM public.tasks WHERE (status = 'cancelled' AND updated_at < $1)
        OR project_id IN (${archivedProjects}) OR course_id IN (${archivedCourses})`),
      course_groups: await count(`DELETE FROM public.course_groups WHERE (status = 'inactive' AND updated_at < $1)
        OR course_id IN (${archivedCourses})`),
      projects: await count(`DELETE FROM public.projects WHERE id IN (${archivedProjects})`),
      courses: await count(`DELETE FROM public.courses WHERE id IN (${archivedCourses})`),
      // Connections that can no longer be used: revoked, expired, or a code that was never redeemed.
      oauth_grants: await count(`DELETE FROM public.oauth_grants WHERE revoked_at < $1 OR refresh_expires_at < $1
        OR (code_used_at IS NULL AND code_expires_at < $1)`),
      summary_runs: await count("DELETE FROM public.summary_runs WHERE summary_date < ($1::timestamptz AT TIME ZONE 'Europe/Madrid')::date"),
      // Gym (006). Sets first: those of discarded workouts and those removed from a workout (a
      // removed set is marked discarded and its received_at is the moment it was removed).
      gym_sets: await count(`DELETE FROM public.gym_sets WHERE workout_id IN (${discardedWorkouts})
        OR (status = 'discarded' AND received_at < $1)`),
      gym_workouts: await count(`DELETE FROM public.gym_workouts WHERE id IN (${discardedWorkouts})`),
      // An archived template or exercise is erased only when nothing kept still points to it: a
      // workout (templates) or a set or a template (exercises). Unlinking is not possible here
      // (a set always needs its exercise), so those are kept and counted in `kept`.
      gym_templates: await count(`DELETE FROM public.gym_templates t WHERE ${archivedTemplate}
        AND NOT EXISTS (SELECT 1 FROM public.gym_workouts w WHERE w.template_id = t.id)`),
      gym_exercises: await count(`DELETE FROM public.gym_exercises e WHERE ${archivedExercise}
        AND NOT EXISTS (SELECT 1 FROM public.gym_sets s WHERE s.exercise_id = e.id)
        AND NOT EXISTS (SELECT 1 FROM public.gym_templates t, jsonb_array_elements(t.exercises) AS item
          WHERE t.owner_id = e.owner_id AND item->>'exercise_id' = e.id::text)`),
    };
    const kept = {
      gym_templates: await count(`SELECT 1 FROM public.gym_templates t WHERE ${archivedTemplate}`),
      gym_exercises: await count(`SELECT 1 FROM public.gym_exercises e WHERE ${archivedExercise}`),
    };
    await client.query(confirm ? 'COMMIT' : 'ROLLBACK');
    return { erased, unlinked, kept, confirmed: confirm, cutoff };
  } catch (error) { await client.query('ROLLBACK'); throw error; }
}

// Lists client connections without exposing any hash: enough to recognise and revoke one.
export async function listConnections(client, now = new Date()) {
  const result = await client.query(`SELECT id, created_at, redirect_uri, code_used_at, refresh_rotated_at,
    refresh_expires_at, revoked_at FROM public.oauth_grants ORDER BY created_at`);
  return result.rows.map(row => ({
    id: row.id, created_at: row.created_at.toISOString(),
    client: URL.canParse(row.redirect_uri) ? new URL(row.redirect_uri).hostname : 'unknown',
    last_renewed_at: (row.refresh_rotated_at ?? row.code_used_at)?.toISOString() ?? null,
    status: row.revoked_at ? 'revoked' : !row.code_used_at ? 'never_completed'
      : row.refresh_expires_at <= now ? 'expired' : 'active',
  }));
}

// Revokes one connection by id, or all of them. The client must log in again; nothing else changes.
export async function revokeConnections(client, target, now = new Date()) {
  if (target !== 'all' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(target ?? '')) {
    throw new Error('invalid_connection_id');
  }
  const result = target === 'all'
    ? await client.query('UPDATE public.oauth_grants SET revoked_at = $1 WHERE revoked_at IS NULL', [now.toISOString()])
    : await client.query('UPDATE public.oauth_grants SET revoked_at = $1 WHERE revoked_at IS NULL AND id = $2', [now.toISOString(), target]);
  return result.rowCount;
}
