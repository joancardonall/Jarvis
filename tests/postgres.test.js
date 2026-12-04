import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { CREATE_PROJECT, GET_PROJECT, createValues, grantOperations } from '../src/repository.js';
import { domainOperations } from '../src/domain-repository.js';
import { exerciseDomainStorage } from './domain-storage.js';
import { setup, ownerA, ownerB } from './helpers.js';
import { exerciseGrantStorage } from './grant-storage.js';
import { gymOperations, LOCK_GYM_EXTERNAL_IDS, UPSERT_GYM_EXERCISE, UPSERT_GYM_WORKOUT } from '../src/gym-repository.js';
import { createGymService, decodeCursor, encodeCursor } from '../src/gym.js';
import { allChanges, at, exercise, exerciseGymStorage, gymNow, pgTransaction, set, workout } from './gym-storage.js';

// Never infer a test target from DATABASE_URL. Require an explicitly dedicated loopback DB.
const target = process.env.TEST_DATABASE_URL;
if (!target) throw new Error('Set TEST_DATABASE_URL to a dedicated local jarvis_test database');
const parsed = new URL(target);
if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) ||
    parsed.pathname !== '/jarvis_test' || target === process.env.DATABASE_URL) {
  throw new Error('Tests require an isolated local database named jarvis_test');
}

test('real PostgreSQL migration, API/MCP, concurrent idempotency, rollback and constraints', async () => {
  const admin = new Pool({ connectionString: target });
  const schema = 'jarvis_test_' + crypto.randomUUID().replaceAll('-', '');
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new Pool({ connectionString: target, options: `-c search_path=${schema}`, max: 12 });
  const repository = {
    async create(data) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await client.query(CREATE_PROJECT, createValues(data));
        await client.query('COMMIT');
        return result.rows[0];
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
    },
    async get(owner, id) { return (await pool.query(GET_PROJECT, [owner, id])).rows[0]; },
  };
  try {
    const migration = await readFile(new URL('../migrations/001_projects.sql', import.meta.url), 'utf8');
    await pool.query(migration);
    const api = await setup(repository);
    const body = { name: 'Fictitious PostgreSQL project', description: 'Synthetic' };
    const headers = { 'Idempotency-Key': 'concurrent-key' };
    const responses = await Promise.all(Array.from({ length: 10 }, () => api.request('/api/v1/projects', { body, headers })));
    assert.ok(responses.every(response => response.status === 201));
    const projects = await Promise.all(responses.map(response => response.json()));
    assert.equal(new Set(projects.map(p => p.id)).size, 1);
    const project = projects[0];
    const client = await api.connect();
    try {
      assert.deepEqual((await client.callTool({ name: 'jarvis.get_project', arguments: { project_id: project.id } })).structuredContent, project);
      const other = await client.callTool({ name: 'jarvis.create_project', arguments: { name: 'MCP synthetic project' } });
      const newInstance = await setup(repository);
      assert.deepEqual(await (await newInstance.request(`/api/v1/projects/${other.structuredContent.id}`)).json(), other.structuredContent);
    } finally { await client.close(); }
    const b = await setup(repository, ownerB);
    assert.equal((await b.request(`/api/v1/projects/${project.id}`)).status, 404);
    const differentOwner = await (await b.request('/api/v1/projects', { body, headers })).json();
    assert.notEqual(differentOwner.id, project.id);
    assert.equal((await api.request('/api/v1/projects', { body: { name: 'Conflict' }, headers })).status, 409);
    assert.deepEqual(await (await api.request(`/api/v1/projects/${project.id}`)).json(), project);
    const unkeyed = await Promise.all([api.request('/api/v1/projects', { body }), api.request('/api/v1/projects', { body })]);
    assert.notEqual((await unkeyed[0].json()).id, (await unkeyed[1].json()).id);
    const transaction = await pool.connect();
    const rollbackId = crypto.randomUUID();
    try {
      await transaction.query('BEGIN');
      await transaction.query(CREATE_PROJECT, [rollbackId, ownerB, 'Rollback synthetic', '', 'rollback-key', 'a'.repeat(64)]);
      await assert.rejects(transaction.query(CREATE_PROJECT, [crypto.randomUUID(), ownerB, '', '', null, 'a'.repeat(64)]), { code: '23514' });
      await transaction.query('ROLLBACK');
      assert.equal((await pool.query('SELECT id FROM projects WHERE id = $1', [rollbackId])).rowCount, 0);
    } finally { transaction.release(); }
    await assert.rejects(pool.query("UPDATE projects SET status = 'completed' WHERE id = $1", [project.id]), { code: '23514' });
    await assert.rejects(pool.query('UPDATE projects SET owner_id = NULL WHERE id = $1', [project.id]), { code: '23502' });
    // Reuse rolled-back key: no reservation leaked.
    assert.equal((await b.request('/api/v1/projects', { body, headers: { 'Idempotency-Key': 'rollback-key' } })).status, 201);
    assert.equal((await pool.query('SELECT count(*) FROM projects')).rows[0].count, '6');
  } finally {
    await pool.end();
    // Only this test's randomly named schema; never public or an arbitrary schema.
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
});

test('real PostgreSQL: OAuth grant migration, single-use codes, rotation and constraints', async () => {
  const admin = new Pool({ connectionString: target });
  const schema = 'jarvis_test_' + crypto.randomUUID().replaceAll('-', '');
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new Pool({ connectionString: target, options: `-c search_path=${schema}`, max: 12 });
  try {
    await pool.query(await readFile(new URL('../migrations/002_oauth_grants.sql', import.meta.url), 'utf8'));
    // 006 adds the audience column the token flow now writes (the gym tables are independent).
    await pool.query(await readFile(new URL('../migrations/006_gym.sql', import.meta.url), 'utf8'));
    const storage = grantOperations(async (text, values) => (await pool.query(text, values)).rows);
    await exerciseGrantStorage(storage, ownerA);
    // Ten simultaneous exchanges of the same code: the database lets exactly one win.
    const code = 'e'.repeat(64);
    await storage.createGrant({ id: crypto.randomUUID(), owner_id: ownerA, client_hash: 'c'.repeat(64),
      redirect_uri: 'http://localhost/callback', code_hash: code, code_challenge: 'k'.repeat(43),
      code_expires_at: new Date(Date.now() + 60000) });
    const results = await Promise.all(Array.from({ length: 10 }, (_, index) => storage.redeemCode(code, {
      access_hash: index.toString(16).repeat(64), refresh_hash: (index + 6).toString(16).repeat(64),
      access_expires_at: new Date(Date.now() + 3600000), refresh_expires_at: new Date(Date.now() + 86400000) }, new Date())));
    assert.equal(results.filter(Boolean).length, 1);
    await assert.rejects(pool.query("UPDATE oauth_grants SET access_hash = 'not-a-hash'"), { code: '23514' });
    await assert.rejects(pool.query('UPDATE oauth_grants SET owner_id = NULL'), { code: '23502' });
    await assert.rejects(pool.query("UPDATE oauth_grants SET audience = 'admin'"), { code: '23514' });
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
});

test('real PostgreSQL: migration 003 keeps existing projects; tasks, notes and summary ledger follow the shared scenario', async () => {
  const admin = new Pool({ connectionString: target });
  const schema = 'jarvis_test_' + crypto.randomUUID().replaceAll('-', '');
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new Pool({ connectionString: target, options: `-c search_path=${schema}`, max: 12 });
  const run = async (text, values) => (await pool.query(text, values)).rows;
  const sql = name => readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8');
  try {
    // A project created before the migration must survive it with sensible defaults.
    await pool.query(await sql('001_projects.sql'));
    const legacy = (await run(CREATE_PROJECT, [crypto.randomUUID(), ownerB, 'Legacy project', '', null, 'a'.repeat(64)]))[0];
    await pool.query("UPDATE projects SET updated_at = '2029-12-01T10:00:00Z' WHERE id = $1", [legacy.id]);
    await pool.query(await sql('003_tasks_notes_summary.sql'));
    await pool.query(await sql('004_courses.sql'));
    // A note saved before migration 005 keeps its content and gets default provenance.
    await pool.query(`INSERT INTO notes (id, owner_id, kind, content, source, request_hash)
      VALUES ($1, $2, 'decision', 'Legacy note', 'chat', $3)`, [crypto.randomUUID(), ownerB, 'a'.repeat(64)]);
    await pool.query(await sql('005_working_memory.sql'));
    const legacyNote = (await pool.query("SELECT * FROM notes WHERE content = 'Legacy note'")).rows[0];
    assert.deepEqual([legacyNote.kind, legacyNote.source, legacyNote.source_type, legacyNote.source_ref, legacyNote.source_date],
      ['decision', 'chat', 'conversation', '', null]);
    await pool.query('DELETE FROM notes');
    const migrated = (await run(GET_PROJECT, [ownerB, legacy.id]))[0];
    assert.deepEqual([migrated.current_state, migrated.current_state_updated_at], ['', null]);
    assert.equal(migrated.priority, 'normal');
    assert.equal(migrated.status, 'active');
    assert.equal(migrated.review_at, null);
    assert.equal(migrated.last_activity_at.toISOString(), '2029-12-01T10:00:00.000Z');
    await pool.query('DELETE FROM projects');

    const storage = { ...domainOperations(run), get: async (owner, id) => (await run(GET_PROJECT, [owner, id]))[0] };
    const createProject = async (owner, name, description) =>
      (await run(CREATE_PROJECT, [crypto.randomUUID(), owner, name, description, null, 'a'.repeat(64)]))[0];
    await exerciseDomainStorage(storage, createProject, ownerA, ownerB);

    // The database itself refuses cross-owner links and inconsistent rows, whatever the application does.
    const foreign = await createProject(ownerB, 'Constraint project', '');
    await assert.rejects(pool.query(`INSERT INTO tasks (id, owner_id, project_id, title, request_hash)
      VALUES ($1, $2, $3, 'Cross owner', $4)`, [crypto.randomUUID(), ownerA, foreign.id, 'a'.repeat(64)]), { code: '23503' });
    await assert.rejects(pool.query(`INSERT INTO notes (id, owner_id, project_id, kind, content, request_hash)
      VALUES ($1, $2, $3, 'note', 'Cross owner', $4)`, [crypto.randomUUID(), ownerA, foreign.id, 'a'.repeat(64)]), { code: '23503' });
    await assert.rejects(pool.query("UPDATE tasks SET status = 'done' WHERE completed_at IS NULL"), { code: '23514' });
    await assert.rejects(pool.query("UPDATE tasks SET status = 'pending'"), { code: '23514' });
    await assert.rejects(pool.query("UPDATE notes SET kind = 'secret'"), { code: '23514' });
    await assert.rejects(pool.query("UPDATE notes SET source_type = 'telepathy'"), { code: '23514' });
    await assert.rejects(pool.query("UPDATE notes SET source_ref = repeat('x', 501)"), { code: '22001' });
    await assert.rejects(pool.query("UPDATE projects SET current_state = repeat('x', 2001)"), { code: '22001' });
    await assert.rejects(pool.query("UPDATE projects SET status = 'deleted'"), { code: '23514' });
    await assert.rejects(pool.query("UPDATE projects SET priority = 'urgent'"), { code: '23514' });
    await assert.rejects(pool.query("UPDATE tasks SET title = '  '"), { code: '23514' });
    const foreignCourse = await storage.createCourse({ id: crypto.randomUUID(), owner_id: ownerB, name: 'Constraint course',
      code: '', term: '', notes: '', idempotency_key: null, request_hash: 'a'.repeat(64) }, new Date());
    await assert.rejects(pool.query(`INSERT INTO tasks (id, owner_id, course_id, title, request_hash)
      VALUES ($1, $2, $3, 'Cross owner', $4)`, [crypto.randomUUID(), ownerA, foreignCourse.id, 'a'.repeat(64)]), { code: '23503' });
    await assert.rejects(pool.query(`INSERT INTO course_groups (id, owner_id, course_id, kind)
      VALUES ($1, $2, $3, 'lab')`, [crypto.randomUUID(), ownerA, foreignCourse.id]), { code: '23503' });
    await assert.rejects(pool.query("UPDATE courses SET status = 'deleted'"), { code: '23514' });
    await assert.rejects(pool.query("UPDATE course_groups SET kind = 'party'"), { code: '23514' });
    // Ten simultaneous saves of the same group leave exactly one row.
    await Promise.all(Array.from({ length: 10 }, (_, index) => storage.saveCourseGroup({ id: crypto.randomUUID(), owner_id: ownerB,
      course_id: foreignCourse.id, kind: 'lab', label: 'L9', teacher: `Teacher ${index}` }, new Date())));
    assert.equal((await pool.query("SELECT count(*) FROM course_groups WHERE label = 'L9'")).rows[0].count, '1');

    // Ten simultaneous creations with one idempotency key produce a single task.
    const key = 'concurrent-task';
    const created = await Promise.all(Array.from({ length: 10 }, () => storage.createTask({ id: crypto.randomUUID(),
      owner_id: ownerA, project_id: null, title: 'Concurrent', notes: '', priority: 'normal', due_date: null,
      idempotency_key: key, request_hash: 'e'.repeat(64) }, new Date())));
    assert.equal(new Set(created.map(row => row.id)).size, 1);
    // Ten simultaneous claims of the same day: exactly one may send.
    const claims = await Promise.all(Array.from({ length: 10 }, () => storage.claimSummary(ownerA, '2031-05-05', new Date())));
    assert.equal(claims.filter(Boolean).length, 1);
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
});

test('real PostgreSQL: migration 006 on existing data; gym sync follows the shared scenario; constraints, concurrency and cursor', async () => {
  const admin = new Pool({ connectionString: target });
  const schema = 'jarvis_test_' + crypto.randomUUID().replaceAll('-', '');
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new Pool({ connectionString: target, options: `-c search_path=${schema}`, max: 12 });
  const run = async (text, values) => (await pool.query(text, values)).rows;
  const sql = name => readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8');
  const acquire = async () => { const client = await pool.connect(); return { client, release: () => client.release() }; };
  try {
    for (const name of ['001_projects.sql', '002_oauth_grants.sql', '003_tasks_notes_summary.sql', '004_courses.sql',
      '005_working_memory.sql']) await pool.query(await sql(name));
    // A connection that existed before 006 keeps working and becomes 'full'.
    const legacy = crypto.randomUUID();
    await pool.query(`INSERT INTO oauth_grants (id, owner_id, client_hash, redirect_uri, code_hash, code_challenge, code_expires_at)
      VALUES ($1, $2, $3, 'https://claude.ai/api/mcp/auth_callback', $4, $5, now())`, [legacy, ownerA, 'c'.repeat(64), 'd'.repeat(64), 'k'.repeat(43)]);
    await pool.query(await sql('006_gym.sql'));
    await pool.query(await sql('007_gym_sync_epoch.sql'));
    assert.equal((await pool.query('SELECT audience FROM oauth_grants WHERE id = $1', [legacy])).rows[0].audience, 'full');

    const storage = gymOperations(run, pgTransaction(acquire));
    const { bench, w1, push } = await exerciseGymStorage(storage, ownerA, ownerB);
    const gym = createGymService(storage, () => gymNow);

    // The database itself refuses what the validation refuses, whatever the application does.
    const stored = (await pool.query('SELECT * FROM gym_sets WHERE workout_id = $1 LIMIT 1', [w1.id])).rows[0];
    for (const [query, code] of [
      ["UPDATE gym_exercises SET kind = 'cardio'", '23514'], ["UPDATE gym_exercises SET muscle_group = 'neck'", '23514'],
      ["UPDATE gym_exercises SET secondary_muscles = ARRAY['wings']", '23514'],
      ["UPDATE gym_exercises SET secondary_muscles = ARRAY[NULL]::text[]", '23514'],
      ["UPDATE gym_exercises SET rest_seconds = 3601", '23514'], ["UPDATE gym_exercises SET name = '  '", '23514'],
      ["UPDATE gym_exercises SET name = repeat('x', 101)", '22001'], ["UPDATE gym_exercises SET status = 'deleted'", '23514'],
      ["UPDATE gym_templates SET exercises = '{}'", '23514'], ["UPDATE gym_templates SET status = 'deleted'", '23514'],
      ["UPDATE gym_workouts SET source = 'strong'", '23514'], ["UPDATE gym_workouts SET status = 'active'", '23514'],
      ["UPDATE gym_workouts SET ended_at = started_at - interval '1 minute'", '23514'],
      ["UPDATE gym_workouts SET external_id = ' '", '23514'], ["UPDATE gym_workouts SET notes = repeat('x', 2001)", '22001'],
      ["UPDATE gym_sets SET kind = 'dropset'", '23514'], ["UPDATE gym_sets SET rpe = 7.3", '23514'],
      ["UPDATE gym_sets SET rpe = 10.5", '23514'], ["UPDATE gym_sets SET weight_kg = 1000.5", '23514'],
      ["UPDATE gym_sets SET reps = -1", '23514'], ["UPDATE gym_sets SET seconds = 86401", '23514'],
      ["UPDATE gym_sets SET exercise_order = 1000", '23514'], ["UPDATE gym_sets SET status = 'deleted'", '23514'],
      ['UPDATE gym_sets SET owner_id = NULL', '23502'],
    ]) await assert.rejects(pool.query(query), { code }, query);
    // Composite foreign keys: a set, workout or template can never point to another owner's rows.
    const strangerBench = (await pool.query('SELECT id FROM gym_exercises WHERE owner_id = $1 LIMIT 1', [ownerB])).rows[0].id;
    await assert.rejects(pool.query(`INSERT INTO gym_sets (id, owner_id, workout_id, exercise_id, exercise_order, set_number, received_at)
      VALUES ($1, $2, $3, $4, 0, 1, now())`, [crypto.randomUUID(), ownerA, w1.id, strangerBench]), { code: '23503' });
    await assert.rejects(pool.query(`INSERT INTO gym_sets (id, owner_id, workout_id, exercise_id, exercise_order, set_number, received_at)
      VALUES ($1, $2, $3, $4, 0, 1, now())`, [crypto.randomUUID(), ownerB, w1.id, strangerBench]), { code: '23503' });
    await assert.rejects(pool.query(`INSERT INTO gym_workouts (id, owner_id, name, started_at, template_id, updated_at, received_at)
      VALUES ($1, $2, 'Cross owner', now(), $3, now(), now())`, [crypto.randomUUID(), ownerB, push.id]), { code: '23503' });
    await assert.rejects(pool.query(`UPDATE gym_sets SET exercise_id = $1 WHERE id = $2`, [strangerBench, stored.id]), { code: '23503' });
    // external_id is unique per owner.
    await assert.rejects(pool.query(`INSERT INTO gym_workouts (id, owner_id, name, started_at, external_id, updated_at, received_at)
      SELECT $1, owner_id, 'Duplicate', now(), external_id, now(), now() FROM gym_workouts WHERE owner_id = $2 AND external_id IS NOT NULL LIMIT 1`,
    [crypto.randomUUID(), ownerA]), { code: '23505' });

    // Ten simultaneous syncs of the same new workout: one stored, the rest are reported stale.
    const session = workout([set(bench.id), set(bench.id, { set_number: 2 })], { started_at: at(20), ended_at: at(20, 11),
      updated_at: at(20, 11), external_id: 'hevy:2030-01-20T10:00:00Z', source: 'hevy' });
    const results = await Promise.all(Array.from({ length: 10 }, () => gym.sync(ownerA, { workouts: [session] })));
    assert.equal(results.filter(result => result.accepted.workouts.length === 1).length, 1);
    assert.equal(results.filter(result => result.stale.workouts.length === 1).length, 9);
    assert.equal((await pool.query('SELECT count(*) FROM gym_workouts WHERE id = $1', [session.id])).rows[0].count, '1');
    assert.equal((await pool.query("SELECT count(*) FROM gym_sets WHERE workout_id = $1 AND status = 'active'", [session.id])).rows[0].count, '2');

    // A lone UTF-16 surrogate in a set note would make PostgreSQL reject the jsonb parameter and
    // abort the whole batch; it is refused by the validation, so only that item fails.
    const poisoned = workout([set(bench.id, { notes: 'Half an emoji \ud83d' })], { started_at: at(22), ended_at: at(22, 11),
      updated_at: at(22, 11) });
    const healthy = workout([set(bench.id, { notes: 'Whole emoji \u{1F4AA}' })], { started_at: at(23), ended_at: at(23, 11),
      updated_at: at(23, 11) });
    const mixed = await gym.sync(ownerA, { workouts: [poisoned, healthy] });
    assert.deepEqual([mixed.accepted.workouts, mixed.rejected], [[healthy.id], [{ type: 'workout', id: poisoned.id, reason: 'invalid_item' }]]);
    assert.equal((await pool.query('SELECT notes FROM gym_sets WHERE workout_id = $1', [healthy.id])).rows[0].notes, 'Whole emoji \u{1F4AA}');
    // What the validation now prevents: the same note reaching the jsonb parameter fails the statement.
    await assert.rejects(pool.query("SELECT $1::jsonb", [JSON.stringify([{ notes: 'Half an emoji \ud83d' }])]));

    // Two requests store different workout ids with the same external_id at the same time. Without
    // coordination both pass the external_id check (each on its own snapshot) and the second one hits
    // the unique index: 23505 aborted its whole batch, which the phone retried for ever. With the
    // advisory lock the second request waits, then reports external_id_conflict for that item alone
    // and stores the rest of its batch.
    const sharedExternal = 'hevy:2030-01-25T10:00:00Z';
    const firstImport = workout([set(bench.id)], { started_at: at(25), ended_at: at(25, 11), updated_at: at(25, 11), source: 'hevy',
      external_id: sharedExternal });
    const secondImport = { ...firstImport, id: crypto.randomUUID(), sets: [set(bench.id)] };
    const bystander = exercise({ name: 'Synthetic bystander', updated_at: at(25) });
    const holder = await pool.connect();
    try {
      // The first request, exactly as syncGym sends it, still open.
      await holder.query('BEGIN');
      await holder.query(LOCK_GYM_EXTERNAL_IDS, [ownerA, [sharedExternal]]);
      await holder.query(UPSERT_GYM_WORKOUT, [firstImport.id, ownerA, firstImport.name, firstImport.started_at, firstImport.ended_at,
        null, null, 'hevy', sharedExternal, 'done', firstImport.updated_at, new Date(gymNow).toISOString(), JSON.stringify(firstImport.sets)]);
      const racing = gym.sync(ownerA, { exercises: [bystander], workouts: [secondImport] });
      racing.catch(() => {}); // awaited below
      // Wait until the second request is really blocked behind the first one.
      let blocked = false;
      for (let attempt = 0; attempt < 100 && !blocked; attempt++) {
        blocked = (await admin.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()")).rowCount > 0;
        if (!blocked) await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.ok(blocked, 'the second request waits for the first one');
      await holder.query('COMMIT');
      const raced = await racing;
      assert.deepEqual(raced.accepted.exercises, [bystander.id]);
      assert.deepEqual(raced.rejected, [{ type: 'workout', id: secondImport.id, reason: 'external_id_conflict' }]);
    } finally { holder.release(); }
    assert.equal((await pool.query('SELECT count(*) FROM gym_workouts WHERE external_id = $1', [sharedExternal])).rows[0].count, '1');

    // The cursor never skips a row: while an older transaction is still open, rows committed by a
    // newer one are held back; once the older one commits, both appear, in order.
    const { cursor } = await allChanges(gym, ownerA);
    // The cursor carries this database's identifier (migration 007); the same position with another
    // identifier is refused.
    const [{ epoch }] = (await pool.query('SELECT epoch::text FROM gym_sync_epoch')).rows;
    assert.equal(decodeCursor(cursor).epoch, epoch.replaceAll('-', ''));
    await assert.rejects(gym.changes(ownerA, { cursor: encodeCursor({ ...decodeCursor(cursor), epoch: crypto.randomUUID() }) }),
      { status: 422, code: 'invalid_cursor' });
    const slow = await pool.connect();
    try {
      await slow.query('BEGIN');
      const early = exercise({ name: 'Synthetic slow writer', updated_at: at(21) });
      await slow.query(UPSERT_GYM_EXERCISE, [early.id, ownerA, early.name, early.kind, early.muscle_group, null, null, 'active',
        early.updated_at, new Date(gymNow).toISOString()]);
      const late = exercise({ name: 'Synthetic fast writer', updated_at: at(21) });
      assert.deepEqual((await gym.sync(ownerA, { exercises: [late] })).accepted.exercises, [late.id]);
      const waiting = await gym.changes(ownerA, { cursor });
      assert.deepEqual([waiting.exercises, waiting.has_more, waiting.next_cursor], [[], false, cursor]);
      await slow.query('COMMIT');
      assert.deepEqual((await allChanges(gym, ownerA, 1, cursor)).items.map(entry => entry.item.id), [early.id, late.id]);
    } finally { slow.release(); }
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
});

test('real PostgreSQL: migration 008 on existing data; documents follow the shared scenario; constraints, atomic versions and concurrency', async () => {
  const { exerciseDocumentStorage } = await import('./document-storage.js');
  const { createDocumentService } = await import('../src/documents.js');
  const admin = new Pool({ connectionString: target });
  const schema = 'jarvis_test_' + crypto.randomUUID().replaceAll('-', '');
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new Pool({ connectionString: target, options: `-c search_path=${schema}`, max: 12 });
  const run = async (text, values) => (await pool.query(text, values)).rows;
  const sql = name => readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8');
  try {
    for (const name of ['001_projects.sql', '002_oauth_grants.sql', '003_tasks_notes_summary.sql', '004_courses.sql',
      '005_working_memory.sql', '006_gym.sql', '007_gym_sync_epoch.sql']) await pool.query(await sql(name));
    // Data saved before 008 is untouched by it, and can be linked to documents afterwards.
    const legacy = (await run(CREATE_PROJECT, [crypto.randomUUID(), ownerA, 'Legacy project', 'Before 008', null, 'a'.repeat(64)]))[0];
    await pool.query(`INSERT INTO notes (id, owner_id, project_id, kind, content, request_hash)
      VALUES ($1, $2, $3, 'fact', 'Legacy note', $4)`, [crypto.randomUUID(), ownerA, legacy.id, 'a'.repeat(64)]);
    await pool.query(await sql('008_documents.sql'));
    assert.deepEqual((await pool.query('SELECT name, description FROM projects')).rows, [{ name: 'Legacy project', description: 'Before 008' }]);
    assert.equal((await pool.query("SELECT count(*) FROM notes WHERE content = 'Legacy note'")).rows[0].count, '1');
    assert.equal((await pool.query('SELECT count(*) FROM documents')).rows[0].count, '0');

    const storage = { ...domainOperations(run), get: async (owner, id) => (await run(GET_PROJECT, [owner, id]))[0] };
    const createProject = async (owner, name) => (await run(CREATE_PROJECT, [crypto.randomUUID(), owner, name, '', null, 'a'.repeat(64)]))[0];
    const { profile, sheet, project } = await exerciseDocumentStorage(storage, createProject, ownerA, ownerB);
    const service = createDocumentService(storage);
    const linked = await service.create(ownerA, { kind: 'reference', title: 'Linked to legacy', content: 'x', project_id: legacy.id });
    assert.equal(linked.project_id, legacy.id);

    // Search reads the stored search_vector column through its GIN index: the planner chooses the
    // index by itself (no setting forced) once the table has realistic statistics. The query is
    // split into words with the same separators as the column.
    const { SEARCH_DOCUMENTS, SEARCH_SEPARATORS } = await import('../src/domain-repository.js');
    assert.ok((await sql('008_documents.sql')).includes(`'${SEARCH_SEPARATORS}'`));
    const ownerC = crypto.randomUUID();
    await pool.query(`INSERT INTO documents (id, owner_id, kind, title, content, request_hash)
      SELECT gen_random_uuid(), $1, 'note', 'Synthetic filler ' || g, 'filler text number ' || g || ' ' || repeat('lorem ', 50),
             repeat('a', 64) FROM generate_series(1, 3000) AS g`, [ownerC]);
    await pool.query(`INSERT INTO documents (id, owner_id, kind, title, content, request_hash)
      VALUES (gen_random_uuid(), $1, 'note', 'Rare', 'the word zebrafish appears once', repeat('a', 64))`, [ownerC]);
    await pool.query('ANALYZE documents');
    const params = [ownerC, 'zebrafish', null, null, null, 21];
    const plan = (await pool.query(`EXPLAIN ${SEARCH_DOCUMENTS}`, params)).rows.map(row => row['QUERY PLAN']).join('\n');
    assert.match(plan, /Bitmap Index Scan on documents_search/, plan);
    assert.doesNotMatch(plan, /Seq Scan on documents/, plan);
    assert.equal((await pool.query(SEARCH_DOCUMENTS, params)).rows.length, 1);
    // The column is computed by PostgreSQL from title and text; nobody writes it.
    assert.equal((await pool.query(`SELECT search_vector::text AS words FROM documents WHERE owner_id = $1 AND title = 'Rare'`,
      [ownerC])).rows[0].words, "'appears':5 'once':6 'rare':1 'the':2 'word':3 'zebrafish':4");
    await assert.rejects(pool.query("UPDATE documents SET search_vector = to_tsvector('x') WHERE owner_id = $1", [ownerC]), { code: '428C9' });

    // The database itself refuses what the validation refuses, whatever the application does.
    const insert = (fields = {}) => {
      const row = { id: crypto.randomUUID(), owner_id: ownerA, project_id: null, course_id: null, kind: 'note', title: 'T',
        content: '', tags: [], request_hash: 'a'.repeat(64), ...fields };
      return pool.query(`INSERT INTO documents (id, owner_id, project_id, course_id, kind, title, content, tags, request_hash)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, Object.values(row));
    };
    const foreignProject = await createProject(ownerB, 'Foreign constraint project');
    const course = (await pool.query('SELECT id FROM courses WHERE owner_id = $1 LIMIT 1', [ownerA])).rows[0].id;
    for (const [fields, code] of [
      [{ kind: 'diary' }, '23514'], [{ title: '  ' }, '23514'], [{ title: 'Two\nlines' }, '23514'], [{ title: 'x'.repeat(201) }, '22001'],
      [{ title: 'Tab\there' }, '23514'], [{ title: 'C1\u0085' }, '23514'], [{ title: 'Line\u2028sep' }, '23514'],
      [{ title: 'Para\u2029sep' }, '23514'], [{ title: 'Bidi \u202E' }, '23514'], [{ title: 'Isolate \u2066' }, '23514'],
      [{ title: 'Del\u007f' }, '23514'], [{ title: '😀'.repeat(201) }, '22001'],
      [{ content: 'x'.repeat(100001) }, '23514'], [{ tags: ['UPPER'] }, '23514'], [{ tags: ['with space'] }, '23514'],
      [{ tags: [''] }, '23514'], [{ tags: ['x'.repeat(41)] }, '23514'], [{ tags: Array.from({ length: 11 }, (_, i) => `t${i}`) }, '23514'],
      [{ tags: ['a', null] }, '23514'], [{ tags: ['a,b'] }, '23514'],
      [{ kind: 'profile', project_id: project.id }, '23514'], [{ project_id: project.id, course_id: course }, '23514'],
      [{ project_id: foreignProject.id }, '23503'], [{ request_hash: 'bad' }, '23514'],
    ]) await assert.rejects(insert(fields), { code }, JSON.stringify(fields).slice(0, 80));
    assert.equal((await insert({ content: '😀'.repeat(100000), tags: Array.from({ length: 10 }, (_, i) => `t-${i}`) })).rowCount, 1);
    assert.equal((await insert({ title: '😀'.repeat(200) })).rowCount, 1);
    assert.equal((await insert({ title: 'Accents àéíòú, ·, «» and – dashes' })).rowCount, 1);
    for (const [query, code] of [
      ["UPDATE documents SET status = 'deleted'", '23514'], ['UPDATE documents SET version = 0', '23514'],
      ['UPDATE documents SET owner_id = NULL', '23502'],
      ["INSERT INTO document_versions (document_id, owner_id, version, title, content, created_at) SELECT id, owner_id, 0, title, content, now() FROM documents LIMIT 1", '23514'],
      [`INSERT INTO document_versions (document_id, owner_id, version, title, content, created_at) SELECT id, '${ownerB}', 99, title, content, now() FROM documents WHERE owner_id = '${ownerA}' LIMIT 1`, '23503'],
      ["INSERT INTO document_versions (document_id, owner_id, version, title, content, created_at) SELECT document_id, owner_id, version, title, content, now() FROM document_versions LIMIT 1", '23505'],
    ]) await assert.rejects(pool.query(query), { code }, query);

    // Version and change are one statement: if saving the version fails, the document is unchanged.
    const { UPDATE_DOCUMENT } = await import('../src/domain-repository.js');
    const before = (await pool.query('SELECT version, content FROM documents WHERE id = $1', [profile.id])).rows[0];
    await pool.query(`INSERT INTO document_versions (document_id, owner_id, version, title, content, created_at)
      VALUES ($1, $2, $3, 'Planted', '', now())`, [profile.id, ownerA, before.version]);
    await assert.rejects(pool.query(UPDATE_DOCUMENT, [ownerA, profile.id, new Date().toISOString(), null, null, null, 'Lost append',
      null, null, null, null, false, null, false, null]), { code: '23505' });
    assert.deepEqual((await pool.query('SELECT version, content FROM documents WHERE id = $1', [profile.id])).rows[0], before);
    await pool.query('DELETE FROM document_versions WHERE document_id = $1 AND title = $2', [profile.id, 'Planted']);

    // Ten simultaneous replaces with the same expected version: exactly one wins, nine conflict.
    const current = (await service.get(ownerA, { document_id: sheet.id, max_chars: 1 })).version;
    const replaces = await Promise.allSettled(Array.from({ length: 10 }, (_, index) =>
      service.update(ownerA, { document_id: sheet.id, content: `Concurrent text ${index}`, expected_version: current })));
    assert.equal(replaces.filter(result => result.status === 'fulfilled').length, 1);
    assert.ok(replaces.filter(result => result.status === 'rejected')
      .every(result => result.reason.code === 'document_version_conflict'), JSON.stringify(replaces.map(r => r.reason?.code)));
    const winner = replaces.find(result => result.status === 'fulfilled').value;
    assert.equal(winner.version, current + 1);
    // Ten simultaneous appends: all of them end up in the text, each one saving one version.
    const appends = await Promise.all(Array.from({ length: 10 }, (_, index) =>
      service.update(ownerA, { document_id: sheet.id, append: `Part ${index}` })));
    assert.deepEqual(appends.map(row => row.version).sort((a, b) => a - b), Array.from({ length: 10 }, (_, i) => current + 2 + i));
    const text = (await service.get(ownerA, { document_id: sheet.id })).content;
    for (let index = 0; index < 10; index += 1) assert.ok(text.includes(`Part ${index}`), `Part ${index}`);
    const versions = await service.versions(ownerA, { document_id: sheet.id, limit: 200 });
    assert.equal(versions.current_version, current + 11);
    assert.deepEqual(versions.versions.map(row => row.version), Array.from({ length: current + 10 }, (_, i) => current + 10 - i));

    // Restore race with two real sessions: session 1 appends inside an open transaction (creating
    // version 1); the restore of version 1 starts, waits for the row lock, and its snapshot cannot
    // see that version when session 1 commits. The service reads again, finds it and tries once more.
    const raced = await service.create(ownerA, { kind: 'note', title: 'Raced', content: 'Original' });
    const attempts = [];
    const watched = createDocumentService({ ...storage, updateDocument: async (...args) => {
      const row = await storage.updateDocument(...args);
      attempts.push(Boolean(row));
      return row;
    } });
    const session = await pool.connect();
    try {
      await session.query('BEGIN');
      await session.query(UPDATE_DOCUMENT, [ownerA, raced.id, new Date().toISOString(), null, null, null, 'Appended',
        null, null, null, null, false, null, false, null]);
      const restoring = watched.update(ownerA, { document_id: raced.id, restore_version: 1 });
      for (let waited = 0; ; waited += 1) {
        const waiting = await pool.query(`SELECT count(*)::integer AS n FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND query LIKE '%FOR UPDATE%'`);
        if (waiting.rows[0].n > 0) break;
        if (waited > 200) throw new Error('restore never waited for the lock');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      await session.query('COMMIT');
      const restored = await restoring;
      assert.deepEqual([attempts, restored.version], [[false, true], 3]);
      assert.equal((await service.get(ownerA, { document_id: raced.id })).content, 'Original');
    } finally { session.release(); }

    // Version limit under real concurrency: with 495 versions stored, of ten simultaneous appends
    // exactly five are saved; the other five are refused with document_version_limit.
    const { DOCUMENT_VERSION_LIMIT, DOCUMENT_OWNER_LIMIT } = await import('../src/documents.js');
    const capped = await service.create(ownerA, { kind: 'note', title: 'Capped', content: 'Start' });
    await pool.query(`INSERT INTO document_versions (document_id, owner_id, version, title, content, created_at)
      SELECT $1, $2, g, 'Capped', 'old ' || g, now() FROM generate_series(1, $3::integer) AS g`,
    [capped.id, ownerA, DOCUMENT_VERSION_LIMIT - 5]);
    await pool.query('UPDATE documents SET version = $2 WHERE id = $1', [capped.id, DOCUMENT_VERSION_LIMIT - 4]);
    const growing = await Promise.allSettled(Array.from({ length: 10 }, (_, index) =>
      service.update(ownerA, { document_id: capped.id, append: `More ${index}` })));
    assert.equal(growing.filter(result => result.status === 'fulfilled').length, 5);
    assert.ok(growing.filter(result => result.status === 'rejected').every(result => result.reason.code === 'document_version_limit'),
      JSON.stringify(growing.map(result => result.reason?.code)));
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM document_versions WHERE document_id = $1', [capped.id])).rows[0].n,
      DOCUMENT_VERSION_LIMIT);
    await assert.rejects(service.update(ownerA, { document_id: capped.id, title: 'Renamed' }), { code: 'document_version_limit' });
    assert.equal((await service.update(ownerA, { document_id: capped.id, tags: ['full'], status: 'archived' })).version,
      DOCUMENT_VERSION_LIMIT + 1);

    // Documents per owner (archived included): a fresh owner gets exactly the limit. ownerC, filled
    // above by direct inserts that skip the application, is past it and cannot create more.
    const ownerD = crypto.randomUUID();
    await pool.query(`INSERT INTO documents (id, owner_id, kind, title, content, request_hash)
      SELECT gen_random_uuid(), $1, 'note', 'Synthetic ' || g, '', repeat('a', 64)
      FROM generate_series(1, $2::integer) AS g`, [ownerD, DOCUMENT_OWNER_LIMIT - 1]);
    assert.ok(await service.create(ownerD, { kind: 'note', title: 'Last one', content: '' }));
    await assert.rejects(service.create(ownerD, { kind: 'note', title: 'One too many', content: '' }), { code: 'document_limit_reached' });
    await assert.rejects(service.create(ownerC, { kind: 'note', title: 'Over', content: '' }), { code: 'document_limit_reached' });
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM documents WHERE owner_id = $1', [ownerD])).rows[0].n,
      DOCUMENT_OWNER_LIMIT);
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
});
