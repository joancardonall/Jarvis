// SQL for projects (listing and editing), tasks, notes, courses, documents and the daily-summary ledger.
// Every statement filters by owner_id, takes the current time as a parameter (testable) and is a
// single statement, so it is atomic without interactive transactions (the Neon HTTP driver has none).

import { DOCUMENT_MAX_CHARS, DOCUMENT_OWNER_LIMIT, DOCUMENT_VERSION_LIMIT } from './documents.js';

export const LIST_PROJECTS = `
  SELECT * FROM projects
  WHERE owner_id = $1
    AND (CASE WHEN $2::text IS NULL THEN status <> 'archived' ELSE status = $2::text END)
    AND ($3::text IS NULL OR name ILIKE $3::text OR description ILIKE $3::text)
  ORDER BY last_activity_at DESC, id
  LIMIT $4`;

// NULL means "leave unchanged". Dates that can be cleared carry an explicit "set" flag.
export const UPDATE_PROJECT = `
  UPDATE projects
  SET name = COALESCE($3::text, name), description = COALESCE($4::text, description),
      status = COALESCE($5::text, status), priority = COALESCE($6::text, priority),
      review_at = CASE WHEN $7::boolean THEN $8::date ELSE review_at END,
      snoozed_until = CASE WHEN $9::boolean THEN $10::date ELSE snoozed_until END,
      current_state = COALESCE($12::text, current_state),
      -- Only a real change of the state moves its date: repeating the same text does not.
      current_state_updated_at = CASE WHEN $12::text IS NOT NULL AND $12::text IS DISTINCT FROM current_state
                                      THEN $11::timestamptz ELSE current_state_updated_at END,
      updated_at = $11::timestamptz, last_activity_at = $11::timestamptz
  WHERE owner_id = $1 AND id = $2
  RETURNING *`;

// The project and the course (if any) must belong to the same owner; touching the project records
// activity. When either is missing or foreign, nothing is inserted and no row is returned. A replay
// of an idempotency key changes nothing at all: it only returns the row created the first time.
export const CREATE_TASK = `
  WITH replayed AS (
    SELECT 1 FROM tasks WHERE owner_id = $2::uuid AND idempotency_key = $8::text),
  course AS (
    SELECT 1 FROM courses WHERE id = $11::uuid AND owner_id = $2::uuid),
  touched AS (
    UPDATE projects SET last_activity_at = $10::timestamptz
    WHERE id = $3::uuid AND owner_id = $2::uuid AND NOT EXISTS (SELECT 1 FROM replayed)
      AND ($11::uuid IS NULL OR EXISTS (SELECT 1 FROM course)) RETURNING id)
  INSERT INTO tasks (id, owner_id, project_id, title, notes, priority, due_date,
                     idempotency_key, request_hash, created_at, updated_at, course_id)
  SELECT $1::uuid, $2::uuid, $3::uuid, $4::text, $5::text, $6::text, $7::date,
         $8::text, $9::text, $10::timestamptz, $10::timestamptz, $11::uuid
  WHERE EXISTS (SELECT 1 FROM replayed)
     OR (($3::uuid IS NULL OR EXISTS (SELECT 1 FROM touched))
         AND ($11::uuid IS NULL OR EXISTS (SELECT 1 FROM course)))
  ON CONFLICT (owner_id, idempotency_key) DO UPDATE SET idempotency_key = tasks.idempotency_key
  RETURNING *`;

export const LIST_TASKS = `
  SELECT * FROM tasks
  WHERE owner_id = $1
    AND ($2::uuid IS NULL OR project_id = $2::uuid)
    AND ($3::text = 'all' OR status = $3::text)
    AND ($4::date IS NULL OR due_date <= $4::date)
    AND ($6::uuid IS NULL OR course_id = $6::uuid)
  ORDER BY due_date ASC NULLS LAST,
           CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, created_at, id
  LIMIT $5`;

// completed_at follows the status: set when a task becomes done, cleared when it is reopened.
// "previous" reads the row as it was before this statement, so a task moved between projects
// records activity on both the old and the new project.
export const UPDATE_TASK = `
  WITH previous AS (SELECT project_id FROM tasks WHERE owner_id = $1 AND id = $2),
  updated AS (
    UPDATE tasks
    SET title = COALESCE($3::text, title), notes = COALESCE($4::text, notes),
        status = COALESCE($5::text, status), priority = COALESCE($6::text, priority),
        due_date = CASE WHEN $7::boolean THEN $8::date ELSE due_date END,
        project_id = CASE WHEN $9::boolean THEN $10::uuid ELSE project_id END,
        course_id = CASE WHEN $12::boolean THEN $13::uuid ELSE course_id END,
        completed_at = CASE WHEN COALESCE($5::text, status) = 'done'
                            THEN COALESCE(completed_at, $11::timestamptz) ELSE NULL END,
        updated_at = $11::timestamptz
    WHERE owner_id = $1 AND id = $2
      AND (NOT $9::boolean OR $10::uuid IS NULL
           OR EXISTS (SELECT 1 FROM projects WHERE id = $10::uuid AND owner_id = $1))
      AND (NOT $12::boolean OR $13::uuid IS NULL
           OR EXISTS (SELECT 1 FROM courses WHERE id = $13::uuid AND owner_id = $1))
    RETURNING *),
  touched AS (
    UPDATE projects SET last_activity_at = $11::timestamptz
    WHERE owner_id = $1 AND EXISTS (SELECT 1 FROM updated)
      AND id IN (SELECT project_id FROM updated UNION SELECT project_id FROM previous))
  SELECT * FROM updated`;

export const CREATE_NOTE = `
  WITH replayed AS (
    SELECT 1 FROM notes WHERE owner_id = $2::uuid AND idempotency_key = $7::text),
  course AS (
    SELECT 1 FROM courses WHERE id = $10::uuid AND owner_id = $2::uuid),
  touched AS (
    UPDATE projects SET last_activity_at = $9::timestamptz
    WHERE id = $3::uuid AND owner_id = $2::uuid AND NOT EXISTS (SELECT 1 FROM replayed)
      AND ($10::uuid IS NULL OR EXISTS (SELECT 1 FROM course)) RETURNING id)
  INSERT INTO notes (id, owner_id, project_id, kind, content, source,
                     idempotency_key, request_hash, created_at, updated_at, course_id,
                     source_type, source_ref, source_date)
  SELECT $1::uuid, $2::uuid, $3::uuid, $4::text, $5::text, $6::text,
         $7::text, $8::text, $9::timestamptz, $9::timestamptz, $10::uuid,
         $11::text, $12::text, $13::date
  WHERE EXISTS (SELECT 1 FROM replayed)
     OR (($3::uuid IS NULL OR EXISTS (SELECT 1 FROM touched))
         AND ($10::uuid IS NULL OR EXISTS (SELECT 1 FROM course)))
  ON CONFLICT (owner_id, idempotency_key) DO UPDATE SET idempotency_key = notes.idempotency_key
  RETURNING *`;

export const SEARCH_NOTES = `
  SELECT * FROM notes
  WHERE owner_id = $1
    AND ($2::text IS NULL OR content ILIKE $2::text)
    AND ($3::text IS NULL OR kind = $3::text)
    AND ($4::uuid IS NULL OR project_id = $4::uuid)
    AND ($5::boolean OR status = 'active')
    AND ($7::uuid IS NULL OR course_id = $7::uuid)
    AND (NOT $8::boolean OR kind <> 'update')
  ORDER BY created_at DESC, id
  LIMIT $6`;

export const UPDATE_NOTE = `
  WITH updated AS (
    UPDATE notes
    SET content = COALESCE($3::text, content), kind = COALESCE($4::text, kind),
        status = COALESCE($5::text, status), updated_at = $6::timestamptz,
        source_type = COALESCE($7::text, source_type), source_ref = COALESCE($8::text, source_ref),
        source_date = CASE WHEN $9::boolean THEN $10::date ELSE source_date END
    WHERE owner_id = $1 AND id = $2
    RETURNING *),
  touched AS (
    UPDATE projects SET last_activity_at = $6::timestamptz
    WHERE owner_id = $1 AND id IN (SELECT project_id FROM updated))
  SELECT * FROM updated`;

// Courses (university).
export const CREATE_COURSE = `
  INSERT INTO courses (id, owner_id, name, code, term, notes, idempotency_key, request_hash, created_at, updated_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $9::timestamptz)
  ON CONFLICT (owner_id, idempotency_key) DO UPDATE SET idempotency_key = courses.idempotency_key
  RETURNING *`;
export const GET_COURSE = 'SELECT * FROM courses WHERE owner_id = $1 AND id = $2';
export const LIST_COURSES = `
  SELECT * FROM courses
  WHERE owner_id = $1 AND status = $2::text
    AND ($3::text IS NULL OR name ILIKE $3::text OR code ILIKE $3::text)
  ORDER BY name, id
  LIMIT $4`;
export const UPDATE_COURSE = `
  UPDATE courses
  SET name = COALESCE($3::text, name), code = COALESCE($4::text, code), term = COALESCE($5::text, term),
      notes = COALESCE($6::text, notes), status = COALESCE($7::text, status), updated_at = $8::timestamptz
  WHERE owner_id = $1 AND id = $2
  RETURNING *`;
// Insert or update the group identified by (course, kind, label). Fields not given keep their
// stored value on update and start empty on insert; saving a hidden group again shows it, unless
// the request says inactive. No row when the course is missing or foreign.
export const SAVE_COURSE_GROUP = `
  INSERT INTO course_groups (id, owner_id, course_id, kind, label, teacher, schedule, location, status, created_at, updated_at)
  SELECT $1::uuid, $2::uuid, $3::uuid, $4::text, $5::text, COALESCE($6::text, ''), COALESCE($7::text, ''),
         COALESCE($8::text, ''), COALESCE($9::text, 'active'), $10::timestamptz, $10::timestamptz
  WHERE EXISTS (SELECT 1 FROM courses WHERE id = $3::uuid AND owner_id = $2::uuid)
  ON CONFLICT (course_id, kind, label) DO UPDATE
  SET teacher = COALESCE($6::text, course_groups.teacher), schedule = COALESCE($7::text, course_groups.schedule),
      location = COALESCE($8::text, course_groups.location), status = COALESCE($9::text, 'active'),
      updated_at = $10::timestamptz
  RETURNING *`;
export const LIST_COURSE_GROUPS = `
  SELECT * FROM course_groups
  WHERE owner_id = $1 AND course_id = ANY($2::uuid[]) AND status = 'active'
  ORDER BY CASE kind WHEN 'theory' THEN 0 WHEN 'seminar' THEN 1 WHEN 'lab' THEN 2 ELSE 3 END, label, id`;

// Documents (D035, migration 008). Lists, searches, overviews and exports select metadata only:
// `chars` is the length of the text, never the text itself.
const documentMeta = (alias = '') => ['id', 'owner_id', 'project_id', 'course_id', 'kind', 'title', 'tags', 'status',
  'version', 'created_at', 'updated_at', 'content_updated_at'].map(column => alias + column).join(', ') +
  `, char_length(${alias}content) AS chars`;

// Like CREATE_NOTE: the project or course must belong to the same owner (a document has at most
// one), and a replay of an idempotency key changes nothing. A new document is refused when the
// owner already has DOCUMENT_OWNER_LIMIT documents of any status (archived ones count until the
// developer's purge erases them). Two creates at the very same instant each count the rows they can
// see, so they could leave one or two documents above the limit: it protects the storage, it is not
// an exact quota (PostgreSQL has no row to lock for "all the documents of an owner").
export const CREATE_DOCUMENT = `
  WITH replayed AS (
    SELECT 1 FROM documents WHERE owner_id = $2::uuid AND idempotency_key = $9::text),
  course AS (
    SELECT 1 FROM courses WHERE id = $4::uuid AND owner_id = $2::uuid),
  touched AS (
    UPDATE projects SET last_activity_at = $11::timestamptz
    WHERE id = $3::uuid AND owner_id = $2::uuid AND NOT EXISTS (SELECT 1 FROM replayed) RETURNING id)
  INSERT INTO documents (id, owner_id, project_id, course_id, kind, title, content, tags,
                         idempotency_key, request_hash, created_at, updated_at, content_updated_at)
  SELECT $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text, $7::text, $8::text[],
         $9::text, $10::text, $11::timestamptz, $11::timestamptz, $11::timestamptz
  WHERE EXISTS (SELECT 1 FROM replayed)
     OR (($3::uuid IS NULL OR EXISTS (SELECT 1 FROM touched))
         AND ($4::uuid IS NULL OR EXISTS (SELECT 1 FROM course))
         AND (SELECT count(*) FROM documents WHERE owner_id = $2::uuid) < ${DOCUMENT_OWNER_LIMIT})
  ON CONFLICT (owner_id, idempotency_key) DO UPDATE SET idempotency_key = documents.idempotency_key
  RETURNING ${documentMeta()}, request_hash`;

export const LIST_DOCUMENTS = `
  SELECT ${documentMeta()} FROM documents
  WHERE owner_id = $1 AND status = $2::text
    AND ($3::uuid IS NULL OR project_id = $3::uuid)
    AND ($4::uuid IS NULL OR course_id = $4::uuid)
    AND ($5::text IS NULL OR kind = $5::text)
    AND ($6::text IS NULL OR tags @> ARRAY[$6::text])
  ORDER BY updated_at DESC, id
  LIMIT $7`;

// substr and char_length count characters (code points), so a slice never splits one.
export const GET_DOCUMENT = `
  SELECT ${documentMeta()}, substr(content, $3::integer + 1, $4::integer) AS content_slice,
         char_length(content) AS total_chars
  FROM documents WHERE owner_id = $1 AND id = $2`;
export const GET_DOCUMENT_VERSION = `
  SELECT version, title, created_at, substr(content, $4::integer + 1, $5::integer) AS content_slice,
         char_length(content) AS total_chars
  FROM document_versions WHERE owner_id = $1 AND document_id = $2 AND version = $3::integer`;
// Read again with a fresh snapshot when a text change was refused (document_version_limit).
export const COUNT_DOCUMENT_VERSIONS = `
  SELECT count(*)::integer AS stored FROM document_versions WHERE owner_id = $1 AND document_id = $2`;
export const LIST_DOCUMENT_VERSIONS = `
  SELECT version, title, char_length(content) AS chars, created_at
  FROM document_versions WHERE owner_id = $1 AND document_id = $2
  ORDER BY version DESC
  LIMIT $3`;

// Every ASCII character that is not a letter or a digit, as in the search_vector column of
// migration 008: the query is split into words exactly like the stored text.
export const SEARCH_SEPARATORS = '[\\u0001-\\u002F\\u003A-\\u0040\\u005B-\\u0060\\u007B-\\u007F]+';
// Full-text search on the search_vector column of migration 008 (GIN index documents_search): the
// words are read from the index, never recomputed from the texts. plainto_tsquery reads the user's
// text as plain words joined by AND: operators, quotes or punctuation in it are never syntax, so it
// can neither fail nor change the query. The rows are chosen and limited first (`found`); only
// those few get a snippet, cut to 300 characters here, so the whole text never leaves the database.
export const SEARCH_DOCUMENTS = `
  WITH search AS (
    SELECT plainto_tsquery('simple', regexp_replace($2::text, '${SEARCH_SEPARATORS}', ' ', 'g')) AS query),
  found AS (
    SELECT d.id, ts_rank(d.search_vector, search.query) AS rank
    FROM documents d, search
    WHERE d.owner_id = $1 AND d.status = 'active'
      AND d.search_vector @@ search.query
      AND ($3::uuid IS NULL OR d.project_id = $3::uuid)
      AND ($4::uuid IS NULL OR d.course_id = $4::uuid)
      AND ($5::text IS NULL OR d.kind = $5::text)
    ORDER BY rank DESC, d.updated_at DESC, d.id
    LIMIT $6)
  SELECT ${documentMeta('d.')},
         left(ts_headline('simple', d.content, search.query,
           'StartSel="", StopSel="", MaxFragments=1, MaxWords=40, MinWords=15'), 300) AS snippet
  FROM found f JOIN documents d ON d.id = f.id AND d.owner_id = $1, search
  ORDER BY f.rank DESC, d.updated_at DESC, d.id`;

// Changes a document and saves the version it replaces in ONE statement, so both happen or
// neither does. How concurrent changes are kept apart:
// * `current` locks the row (FOR UPDATE). A second change of the same document waits until the
//   first commits and then reads the row as the first left it (PostgreSQL's READ COMMITTED
//   re-check). Two appends therefore both end up in the text, one after the other.
// * $4 expected_version is compared with that freshly read version: of two replaces sent with the
//   same expected_version exactly one matches; the other changes nothing (document_version_conflict).
// * Only a real change of title or content saves a version and adds 1; tags, kind, status and
//   links change the row without a new version.
// * The resulting row must still be valid (length, a profile without links, links of the same
//   owner); otherwise nothing is written and no row is returned.
// * A change of title or text is refused when the document already keeps DOCUMENT_VERSION_LIMIT
//   versions (metadata changes still work). The count is exact although this statement cannot see
//   versions that a change committed while it waited for the lock: every change of text stores the
//   number of the version it replaces, so the stored numbers always reach `version - 1`, and the
//   ones this statement cannot see are exactly those above the newest one it sees (`stored`).
// * `restored` uses the same snapshot: a version created by a change that committed while this one
//   waited is not visible yet, and the statement changes nothing; the service tries once more.
// $1 owner, $2 id, $3 now, $4 expected_version, $5 title, $6 content (replace), $7 append,
// $8 restore_version, $9 tags, $10 kind, $11 status, $12/$13 set project, $14/$15 set course.
export const UPDATE_DOCUMENT = `
  WITH current AS (
    SELECT * FROM documents WHERE owner_id = $1 AND id = $2 FOR UPDATE),
  restored AS (
    SELECT title, content FROM document_versions
    WHERE owner_id = $1 AND document_id = $2 AND version = $8::integer),
  visible AS (
    SELECT count(*)::integer AS rows, max(version) AS newest FROM document_versions
    WHERE owner_id = $1 AND document_id = $2),
  proposed AS (
    SELECT c.id, c.owner_id, c.version, c.title AS old_title, c.content AS old_content,
           v.rows + (c.version - 1 - COALESCE(v.newest, c.version - 1)) AS stored,
           c.content_updated_at AS old_saved_at, c.project_id AS old_project_id,
           COALESCE($5::text, r.title, c.title) AS title,
           CASE WHEN $6::text IS NOT NULL THEN $6::text
                WHEN $7::text IS NOT NULL THEN
                  CASE WHEN c.content = '' THEN $7::text ELSE c.content || E'\\n\\n' || $7::text END
                WHEN $8::integer IS NOT NULL THEN r.content
                ELSE c.content END AS content,
           COALESCE($10::text, c.kind) AS kind,
           CASE WHEN $12::boolean THEN $13::uuid
                WHEN $14::boolean AND $15::uuid IS NOT NULL THEN NULL ELSE c.project_id END AS project_id,
           CASE WHEN $14::boolean THEN $15::uuid
                WHEN $12::boolean AND $13::uuid IS NOT NULL THEN NULL ELSE c.course_id END AS course_id
    FROM current c CROSS JOIN visible v LEFT JOIN restored r ON true
    WHERE ($4::integer IS NULL OR c.version = $4::integer)
      AND ($8::integer IS NULL OR r.content IS NOT NULL)),
  checked AS (
    SELECT p.*, (p.title IS DISTINCT FROM p.old_title OR p.content IS DISTINCT FROM p.old_content) AS text_changed
    FROM proposed p
    WHERE char_length(p.content) <= ${DOCUMENT_MAX_CHARS}
      AND ((p.title = p.old_title AND p.content = p.old_content) OR p.stored < ${DOCUMENT_VERSION_LIMIT})
      AND (p.kind <> 'profile' OR (p.project_id IS NULL AND p.course_id IS NULL))
      AND (NOT $12::boolean OR $13::uuid IS NULL
           OR EXISTS (SELECT 1 FROM projects WHERE id = $13::uuid AND owner_id = $1))
      AND (NOT $14::boolean OR $15::uuid IS NULL
           OR EXISTS (SELECT 1 FROM courses WHERE id = $15::uuid AND owner_id = $1))),
  saved AS (
    INSERT INTO document_versions (document_id, owner_id, version, title, content, created_at)
    SELECT id, owner_id, version, old_title, old_content, old_saved_at FROM checked WHERE text_changed),
  updated AS (
    UPDATE documents d
    SET title = k.title, content = k.content, kind = k.kind, project_id = k.project_id, course_id = k.course_id,
        tags = COALESCE($9::text[], d.tags), status = COALESCE($11::text, d.status),
        version = k.version + CASE WHEN k.text_changed THEN 1 ELSE 0 END,
        content_updated_at = CASE WHEN k.text_changed THEN $3::timestamptz ELSE d.content_updated_at END,
        updated_at = $3::timestamptz
    FROM checked k
    WHERE d.owner_id = $1 AND d.id = k.id
    RETURNING ${documentMeta('d.')}),
  touched AS (
    UPDATE projects SET last_activity_at = $3::timestamptz
    WHERE owner_id = $1 AND EXISTS (SELECT 1 FROM updated)
      AND id IN (SELECT project_id FROM updated UNION SELECT old_project_id FROM checked))
  SELECT * FROM updated`;

export const EXPORT_DOCUMENTS = `SELECT ${documentMeta()} FROM documents WHERE owner_id = $1 ORDER BY created_at, id LIMIT $2`;

// Export: every row of the owner in one table, oldest first. Table names are fixed constants.
export const EXPORT_TABLES = ['projects', 'tasks', 'notes', 'courses', 'course_groups'];
export const exportQuery = table => `SELECT * FROM ${table} WHERE owner_id = $1 ORDER BY created_at, id LIMIT $2`;

// Claims today's summary. A row is returned only to the caller allowed to send: the first one,
// or a retry after a recorded failure (three attempts at most). Everyone else gets nothing.
export const CLAIM_SUMMARY = `
  INSERT INTO summary_runs (owner_id, summary_date, status, updated_at)
  VALUES ($1, $2::date, 'sending', $3::timestamptz)
  ON CONFLICT (owner_id, summary_date) DO UPDATE
  SET status = 'sending', attempts = summary_runs.attempts + 1, updated_at = $3::timestamptz
  WHERE summary_runs.status = 'failed' AND summary_runs.attempts < 3
  RETURNING attempts`;
export const FINISH_SUMMARY = `
  UPDATE summary_runs SET status = $3, updated_at = $4::timestamptz
  WHERE owner_id = $1 AND summary_date = $2::date AND status = 'sending'`;

// Treats the user's search text literally: % and _ are not wildcards.
const containing = query => (query === null || query === undefined
  ? null : `%${query.replace(/[\\%_]/g, character => `\\${character}`)}%`);
const has = (changes, field) => Object.hasOwn(changes, field);

export function domainOperations(run) {
  // Timestamps travel as ISO 8601 text, which PostgreSQL reads without timezone ambiguity.
  const query = (text, values) => run(text, values.map(value => value instanceof Date ? value.toISOString() : value));
  return {
    listProjects(owner, { status, query: search, limit }) {
      return query(LIST_PROJECTS, [owner, status, containing(search), limit]);
    },
    async updateProject(owner, id, changes, now) {
      return (await query(UPDATE_PROJECT, [owner, id, changes.name ?? null, changes.description ?? null,
        changes.status ?? null, changes.priority ?? null, has(changes, 'review_at'), changes.review_at ?? null,
        has(changes, 'snoozed_until'), changes.snoozed_until ?? null, now, changes.current_state ?? null]))[0];
    },
    async createTask(task, now) {
      return (await query(CREATE_TASK, [task.id, task.owner_id, task.project_id, task.title, task.notes,
        task.priority, task.due_date, task.idempotency_key, task.request_hash, now, task.course_id ?? null]))[0];
    },
    listTasks(owner, { project_id, status, due_before, limit, course_id = null }) {
      return query(LIST_TASKS, [owner, project_id, status, due_before, limit, course_id]);
    },
    async updateTask(owner, id, changes, now) {
      return (await query(UPDATE_TASK, [owner, id, changes.title ?? null, changes.notes ?? null,
        changes.status ?? null, changes.priority ?? null, has(changes, 'due_date'), changes.due_date ?? null,
        has(changes, 'project_id'), changes.project_id ?? null, now,
        has(changes, 'course_id'), changes.course_id ?? null]))[0];
    },
    async createNote(note, now) {
      return (await query(CREATE_NOTE, [note.id, note.owner_id, note.project_id, note.kind, note.content,
        note.source, note.idempotency_key, note.request_hash, now, note.course_id ?? null,
        note.source_type ?? 'conversation', note.source_ref ?? '', note.source_date ?? null]))[0];
    },
    searchNotes(owner, { query: search, kind, project_id, include_inactive, limit, course_id = null, exclude_updates = false }) {
      return query(SEARCH_NOTES, [owner, containing(search), kind, project_id, include_inactive, limit, course_id,
        exclude_updates]);
    },
    async updateNote(owner, id, changes, now) {
      return (await query(UPDATE_NOTE, [owner, id, changes.content ?? null, changes.kind ?? null,
        changes.status ?? null, now, changes.source_type ?? null, changes.source_ref ?? null,
        has(changes, 'source_date'), changes.source_date ?? null]))[0];
    },
    async createCourse(course, now) {
      return (await query(CREATE_COURSE, [course.id, course.owner_id, course.name, course.code, course.term,
        course.notes, course.idempotency_key, course.request_hash, now]))[0];
    },
    async getCourse(owner, id) { return (await query(GET_COURSE, [owner, id]))[0]; },
    listCourses(owner, { status, query: search, limit }) {
      return query(LIST_COURSES, [owner, status, containing(search), limit]);
    },
    async updateCourse(owner, id, changes, now) {
      return (await query(UPDATE_COURSE, [owner, id, changes.name ?? null, changes.code ?? null,
        changes.term ?? null, changes.notes ?? null, changes.status ?? null, now]))[0];
    },
    async saveCourseGroup(group, now) {
      return (await query(SAVE_COURSE_GROUP, [group.id, group.owner_id, group.course_id, group.kind, group.label,
        group.teacher ?? null, group.schedule ?? null, group.location ?? null, group.status ?? null, now]))[0];
    },
    listCourseGroups(owner, courseIds) { return query(LIST_COURSE_GROUPS, [owner, courseIds]); },
    async createDocument(document, now) {
      return (await query(CREATE_DOCUMENT, [document.id, document.owner_id, document.project_id, document.course_id,
        document.kind, document.title, document.content, document.tags, document.idempotency_key, document.request_hash, now]))[0];
    },
    listDocuments(owner, { project_id, course_id, kind, tag, status, limit }) {
      return query(LIST_DOCUMENTS, [owner, status, project_id, course_id, kind, tag, limit]);
    },
    async getDocument(owner, id, { offset, max_chars }) {
      return (await query(GET_DOCUMENT, [owner, id, offset, max_chars]))[0];
    },
    async getDocumentVersion(owner, id, version, { offset, max_chars }) {
      return (await query(GET_DOCUMENT_VERSION, [owner, id, version, offset, max_chars]))[0];
    },
    listDocumentVersions(owner, id, limit) { return query(LIST_DOCUMENT_VERSIONS, [owner, id, limit]); },
    async countDocumentVersions(owner, id) { return (await query(COUNT_DOCUMENT_VERSIONS, [owner, id]))[0].stored; },
    searchDocuments(owner, { query: search, project_id, course_id, kind, limit }) {
      return query(SEARCH_DOCUMENTS, [owner, search, project_id, course_id, kind, limit]);
    },
    async updateDocument(owner, id, changes, expectedVersion, now) {
      return (await query(UPDATE_DOCUMENT, [owner, id, now, expectedVersion, changes.title ?? null,
        changes.content ?? null, changes.append ?? null, changes.restore_version ?? null, changes.tags ?? null,
        changes.kind ?? null, changes.status ?? null, has(changes, 'project_id'), changes.project_id ?? null,
        has(changes, 'course_id'), changes.course_id ?? null]))[0];
    },
    exportDocuments(owner, limit) { return query(EXPORT_DOCUMENTS, [owner, limit]); },
    exportTable(owner, table, limit) {
      if (!EXPORT_TABLES.includes(table)) throw new Error('unknown_table');
      return query(exportQuery(table), [owner, limit]);
    },
    async claimSummary(owner, date, now) { return (await query(CLAIM_SUMMARY, [owner, date, now])).length === 1; },
    async finishSummary(owner, date, status, now) { await query(FINISH_SUMMARY, [owner, date, status, now]); },
  };
}
