import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { provision, applyRoles } from '../scripts/provision.js';
import { migrate, grantRuntime, RUNTIME_PRIVILEGE_CHECK, snapshotData, restoreData, snapshotRows, purgeDiscarded, listConnections,
  revokeConnections } from '../scripts/database-ops.js';
import { createHash } from 'node:crypto';
import { CREATE_PROJECT, GET_PROJECT, createValues, grantOperations } from '../src/repository.js';
import { domainOperations } from '../src/domain-repository.js';
import { createServices } from '../src/services.js';
import { exerciseDomainStorage } from './domain-storage.js';
import { exerciseGrantStorage } from './grant-storage.js';
import { gymOperations } from '../src/gym-repository.js';
import { allChanges, exerciseGymStorage, pgTransaction } from './gym-storage.js';
import { ownerA, ownerB } from './helpers.js';
import { readFile } from 'node:fs/promises';
import { createGymService } from '../src/gym.js';
import { exercise, template, set, workout, at, gymNow } from './gym-storage.js';
import { importHevy, parseHevy, planImport, syncBatches } from '../scripts/hevy-import.js';
import { exerciseDocumentStorage } from './document-storage.js';

const ownerC = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const target = process.env.OPS_TEST_ADMIN_URL;
if (!target || process.env.OPS_TEST_ISOLATED_CLUSTER !== 'true') {
  throw new Error('Explicit OPS_TEST_ADMIN_URL and OPS_TEST_ISOLATED_CLUSTER=true required for a disposable loopback cluster');
}

test('real PostgreSQL: limited roles, tracked migrations, runtime privileges and independent restore', async () => {
  const plan = await provision(target, { local: true });
  const migrator = new Client({ connectionString: plan.credentials.jarvis_migrator });
  const runtime = new Client({ connectionString: plan.credentials.jarvis_runtime });
  const restoreUrl = new URL(plan.credentials.jarvis_migrator);
  restoreUrl.pathname = '/jarvis_restore';
  const restore = new Client({ connectionString: restoreUrl.toString() });
  try {
    await applyRoles(plan.clients, plan.passwords);
    await migrator.connect();
    await migrate(migrator);
    await migrate(migrator); // checksum ledger makes a repeated invocation safe
    assert.deepEqual((await migrator.query('SELECT version FROM jarvis_migrations ORDER BY version')).rows.map(row => row.version),
      ['001', '002', '003', '004', '005', '006', '007', '008']);
    await grantRuntime(migrator);
    // A database migrated before 006 had UPDATE on the whole oauth_grants table: granting again
    // narrows it to the token columns (checked by the negative permissions below).
    await migrator.query('GRANT SELECT, INSERT, UPDATE ON public.oauth_grants TO jarvis_runtime');
    await grantRuntime(migrator);
    await runtime.connect();
    // Exactly the query `npm run db:verify` runs as the runtime role: every check must be true.
    const privileges = (await runtime.query(RUNTIME_PRIVILEGE_CHECK)).rows[0];
    assert.deepEqual(Object.entries(privileges).filter(([, value]) => value !== true), []);
    assert.ok(Object.keys(privileges).length >= 59);

    // Everything the Worker does must work with the runtime role's privileges, and nothing more.
    const run = async (text, values) => (await runtime.query(text, values)).rows;
    const repository = { ...domainOperations(run), ...grantOperations(run),
      async create(data) { return (await run(CREATE_PROJECT, createValues(data)))[0]; },
      async get(owner, id) { return (await run(GET_PROJECT, [owner, id]))[0]; } };
    const createProject = (owner, name, description) => repository.create({ id: crypto.randomUUID(), owner_id: owner,
      name, description, idempotency_key: null, request_hash: 'a'.repeat(64) });
    await exerciseDomainStorage(repository, createProject, ownerA, ownerB);
    await exerciseGrantStorage(repository, ownerA);
    // Documents (D035): the whole scenario, versions included, with exactly the runtime privileges.
    const { sheet } = await exerciseDocumentStorage(repository, (owner, name) => createProject(owner, name, ''), ownerA, ownerB);
    // The gym sync, with its explicit transactions, works with exactly the runtime privileges.
    const gymStorage = gymOperations(run, pgTransaction(async () => ({ client: runtime, release() {} })));
    await exerciseGymStorage(gymStorage, ownerA, ownerB);
    assert.ok(Number((await migrator.query("SELECT count(*) FROM gym_sets WHERE status = 'discarded'")).rows[0].count) >= 1);

    // Hevy import (scripts/gym-import-hevy.js) with the runtime role, exactly as the command does.
    const hevyText = await readFile(new URL('./fixtures/hevy-synthetic.csv', import.meta.url), 'utf8');
    const importClock = () => Date.UTC(2031, 0, 1);
    const gymCounts = async () => (await migrator.query(`SELECT (SELECT count(*) FROM gym_exercises) AS e,
      (SELECT count(*) FROM gym_workouts) AS w, (SELECT count(*) FROM gym_sets) AS s`)).rows[0];
    const gymBefore = await gymCounts();
    const hevyPreview = await importHevy({ text: hevyText, owner: ownerC, repository: gymStorage, clock: importClock });
    assert.deepEqual([hevyPreview.summary.workouts_to_write, hevyPreview.summary.sets_to_write, hevyPreview.summary.new_exercises.length], [4, 12, 7]);
    assert.deepEqual(await gymCounts(), gymBefore); // the preview writes nothing
    const imported = await importHevy({ text: hevyText, owner: ownerC, repository: gymStorage, confirm: true, clock: importClock });
    assert.deepEqual(imported.written, { accepted: { exercises: 7, workouts: 4 }, stale: { exercises: 0, workouts: 0 }, rejected: [] });
    const reimported = await importHevy({ text: hevyText, owner: ownerC, repository: gymStorage, confirm: true, clock: importClock });
    assert.deepEqual([reimported.summary.workouts_present, reimported.summary.workouts_to_write], [4, 0]);
    // Even with an out-of-date existence check (a crash between bodies) nothing is duplicated.
    const stalePlan = planImport(parseHevy(hevyText), { owner: ownerC, existingExercises: [], existingExternalIds: new Set() });
    const replayGym = createGymService(gymStorage, importClock);
    for (const body of syncBatches(stalePlan)) {
      const outcome = await replayGym.sync(ownerC, body);
      assert.deepEqual([outcome.accepted, outcome.rejected], [{ exercises: [], templates: [], workouts: [] }, []]);
    }
    assert.deepEqual((await migrator.query(`SELECT count(*) AS w, sum((SELECT count(*) FROM gym_sets s WHERE s.workout_id = w.id)) AS s
      FROM gym_workouts w WHERE owner_id = $1`, [ownerC])).rows[0], { w: '4', s: '12' });
    assert.equal((await migrator.query("SELECT weight_kg::text FROM gym_sets WHERE owner_id = $1 AND kind = 'failure'", [ownerC])).rows[0].weight_kg,
      '2.26796');
    assert.deepEqual((await migrator.query("SELECT started_at FROM gym_workouts WHERE owner_id = $1 AND name = 'Synthetic Late'", [ownerC]))
      .rows[0].started_at.toISOString(), '2030-10-27T00:15:00.000Z');
    const services = createServices(repository);
    const first = await services.projects.create(ownerA, { name: 'Synthetic operations proof', idempotency_key: 'restore-key' });
    assert.equal((await services.projects.create(ownerA, { name: 'Synthetic operations proof', idempotency_key: 'restore-key' })).id, first.id);
    await services.tasks.create(ownerA, { title: 'Synthetic task', project_id: first.id, due_date: '2030-02-28' });
    await services.notes.create(ownerA, { kind: 'decision', content: 'Synthetic decision', project_id: first.id });
    assert.equal((await services.overview(ownerA, { project_id: first.id })).open_tasks.length, 1);
    assert.equal(typeof (await services.summary.daily(ownerA)).text, 'string');

    for (const query of ['CREATE TABLE public.denied(id int)', 'DELETE FROM projects', 'DELETE FROM tasks',
      'DELETE FROM notes', 'DELETE FROM oauth_grants', 'DELETE FROM summary_runs', 'TRUNCATE tasks',
      'DELETE FROM courses', 'DELETE FROM course_groups', `UPDATE courses SET owner_id='${ownerB}'`,
      `UPDATE course_groups SET course_id='${ownerB}'`, "UPDATE course_groups SET label='x'",
      "UPDATE notes SET request_hash=request_hash", "UPDATE notes SET created_at=now()",
      `UPDATE projects SET owner_id='${ownerB}'`, `UPDATE tasks SET owner_id='${ownerB}'`,
      `UPDATE notes SET owner_id='${ownerB}'`, "UPDATE projects SET request_hash=request_hash",
      "UPDATE tasks SET created_at=now()", 'SELECT * FROM jarvis_migrations', 'ALTER TABLE tasks ADD COLUMN x int',
      'DROP TABLE notes',
      // Gym (006): never delete, never change owner, ids or the workout of a set.
      'DELETE FROM gym_exercises', 'DELETE FROM gym_templates', 'DELETE FROM gym_workouts', 'DELETE FROM gym_sets',
      'TRUNCATE gym_sets', `UPDATE gym_exercises SET owner_id='${ownerB}'`, `UPDATE gym_templates SET owner_id='${ownerB}'`,
      `UPDATE gym_workouts SET owner_id='${ownerB}'`, `UPDATE gym_sets SET owner_id='${ownerB}'`, 'UPDATE gym_sets SET workout_id=workout_id',
      'UPDATE gym_sets SET id=id', 'UPDATE gym_workouts SET id=id', 'UPDATE gym_exercises SET id=id',
      "SELECT setval('gym_receive_seq', 1)", 'UPDATE gym_sync_epoch SET epoch = gen_random_uuid()',
      'INSERT INTO gym_sync_epoch DEFAULT VALUES', 'DELETE FROM gym_sync_epoch', 'TRUNCATE gym_sync_epoch', 'ALTER SEQUENCE gym_receive_seq RESTART', 'DROP TABLE gym_sets',
      // OAuth (narrowed in 006): who owns a connection and what it may reach are fixed at creation.
      "UPDATE oauth_grants SET audience='full'", `UPDATE oauth_grants SET owner_id='${ownerB}'`,
      'UPDATE oauth_grants SET redirect_uri=redirect_uri', 'UPDATE oauth_grants SET client_hash=client_hash',
      'UPDATE oauth_grants SET code_hash=code_hash', 'UPDATE oauth_grants SET id=id',
      // Documents (008): never delete, never change owner, id or fingerprint; a saved version never changes.
      'DELETE FROM documents', 'DELETE FROM document_versions', 'TRUNCATE documents', 'TRUNCATE document_versions',
      `UPDATE documents SET owner_id='${ownerB}'`, 'UPDATE documents SET id=id', 'UPDATE documents SET request_hash=request_hash',
      'UPDATE documents SET created_at=now()', "UPDATE document_versions SET content='x'", 'UPDATE document_versions SET version=version',
      `UPDATE document_versions SET owner_id='${ownerB}'`, 'UPDATE document_versions SET created_at=now()',
      'ALTER TABLE documents ADD COLUMN x int', 'DROP TABLE document_versions']) {
      await assert.rejects(runtime.query(query), { code: '42501' }, query);
    }
    // The search column of documents is computed by PostgreSQL: no role can write it, and the
    // runtime role has no UPDATE on it either.
    await assert.rejects(runtime.query("UPDATE documents SET search_vector = to_tsvector('x')"), { code: '428C9' });
    assert.equal((await runtime.query("SELECT has_column_privilege('public.documents', 'search_vector', 'UPDATE') AS can")).rows[0].can, false);
    const roles = await migrator.query("SELECT rolsuper, rolcreatedb, rolcreaterole, rolbypassrls FROM pg_roles WHERE rolname='jarvis_runtime'");
    assert.ok(Object.values(roles.rows[0]).every(value => value === false));

    // Backup covers projects, tasks and notes of every owner; operational tables are left out.
    const snapshot = await snapshotData(migrator);
    assert.equal(snapshot.payload.format, 6);
    // Documents travel with their full text and every replaced version.
    assert.ok(snapshot.payload.documents.some(item => item.id === sheet.id && item.content === 'Synthetic reference sheet'
      && item.version === 5 && item.tags.includes('urgent')));
    assert.ok(snapshot.payload.documents.some(item => item.content.length === 100000 && item.status === 'active'));
    assert.deepEqual(snapshot.payload.document_versions.filter(item => item.document_id === sheet.id).map(item => item.version), [1, 2, 3, 4]);
    // Gym data travels too, numeric values as exact text, without the receive marker.
    assert.ok(snapshot.payload.gym_exercises.length >= 10 && snapshot.payload.gym_templates.length >= 1);
    assert.ok(snapshot.payload.gym_workouts.some(item => item.status === 'discarded' && item.external_id === null));
    assert.ok(snapshot.payload.gym_workouts.some(item => item.source === 'hevy' && item.owner_id === ownerC));
    assert.ok(snapshot.payload.gym_sets.some(item => item.weight_kg === '2.26796' && item.rpe === '7.5'));
    assert.ok(snapshot.payload.gym_sets.some(item => item.status === 'discarded'));
    assert.ok(snapshot.payload.gym_templates.every(item => Array.isArray(item.exercises)));
    assert.equal(JSON.stringify(snapshot.payload).includes('received_xid'), false);
    // Export through the real SQL: complete, flat, numbers as numbers.
    const exported = await createServices({ ...repository, ...gymStorage }).exportData(ownerC);
    assert.deepEqual([exported.truncated, exported.gym_workouts.length, exported.gym_sets.length, exported.gym_exercises.length], [false, 4, 12, 7]);
    assert.ok(exported.gym_sets.some(item => item.weight_kg === 2.26796));
    assert.ok(exported.gym_sets.every(item => item.status === 'active' && item.workout_id));
    assert.ok(snapshot.payload.projects.some(project => project.current_state === 'Wheels ordered.' && project.current_state_updated_at));
    assert.ok(snapshot.payload.notes.some(note => note.kind === 'update'));
    assert.ok(snapshot.payload.notes.some(note => note.source_ref === 'https://example.com/synthetic' && note.source_type === 'web'));
    assert.ok(snapshot.payload.courses.length >= 2);
    assert.ok(snapshot.payload.course_groups.length >= 4);
    assert.ok(snapshot.payload.tasks.some(task => task.course_id));
    assert.ok(snapshot.payload.projects.length >= 4);
    assert.ok(snapshot.payload.tasks.some(task => task.due_date === '2030-02-28'));
    assert.ok(snapshot.payload.notes.some(note => note.content === 'Synthetic decision'));
    assert.equal('oauth_grants' in snapshot.payload, false);
    await restore.connect();
    await assert.rejects(restoreData(restore, { ...snapshot, sha256: 'corrupt' }));
    assert.equal((await restore.query("SELECT 1 FROM pg_tables WHERE schemaname = 'public'")).rowCount, 0);
    // A corrupt row makes the whole restore fail and leaves the target database empty again.
    const broken = structuredClone(snapshot.payload);
    broken.tasks.push({ ...broken.tasks[0], id: crypto.randomUUID(), project_id: crypto.randomUUID(), idempotency_key: null });
    await assert.rejects(restoreData(restore, { payload: broken, sha256: createHash('sha256').update(JSON.stringify(broken)).digest('hex') }));
    assert.equal((await restore.query("SELECT 1 FROM pg_tables WHERE schemaname = 'public'")).rowCount, 0);
    await restoreData(restore, snapshot);
    const recovered = await snapshotData(restore);
    assert.deepEqual(recovered, snapshot);
    assert.deepEqual(snapshotRows(recovered.payload), snapshotRows(snapshot.payload));
    // Restored gym rows get a fresh receive marker from the restore transaction: a phone syncing
    // from an empty cursor receives every item of its owner, in its latest version, with its sets.
    const markers = (await restore.query(`SELECT count(DISTINCT received_xid) AS xids, count(DISTINCT received_seq) AS seqs,
      count(*) AS total FROM (SELECT received_xid, received_seq FROM gym_exercises UNION ALL SELECT received_xid, received_seq FROM gym_templates
      UNION ALL SELECT received_xid, received_seq FROM gym_workouts) AS marked`)).rows[0];
    assert.deepEqual([markers.xids, markers.seqs], ['1', markers.total]);
    const restoredRun = async (text, values) => (await restore.query(text, values)).rows;
    const restoredGym = createGymService(gymOperations(restoredRun, pgTransaction(async () => ({ client: restore, release() {} }))), () => gymNow);
    for (const owner of [ownerA, ownerB, ownerC]) {
      const received = await allChanges(restoredGym, owner, 50);
      const expected = table => snapshot.payload[table].filter(row => row.owner_id === owner).map(row => row.id).sort();
      assert.deepEqual(received.items.filter(entry => entry.type === 'exercise').map(entry => entry.item.id).sort(), expected('gym_exercises'));
      assert.deepEqual(received.items.filter(entry => entry.type === 'template').map(entry => entry.item.id).sort(), expected('gym_templates'));
      assert.deepEqual(received.items.filter(entry => entry.type === 'workout').map(entry => entry.item.id).sort(), expected('gym_workouts'));
      const activeSets = snapshot.payload.gym_sets.filter(row => row.owner_id === owner && row.status === 'active').length;
      assert.equal(received.items.filter(entry => entry.type === 'workout').reduce((sum, entry) => sum + entry.item.sets.length, 0), activeSets);
    }
    // Each database has its own sync identifier (migration 007), which is not in the backup: a phone
    // holding a cursor of the original database gets invalid_cursor from the restored one (and the
    // app then pulls everything again, as above) instead of silently receiving nothing.
    assert.equal(JSON.stringify(snapshot.payload).includes('gym_sync_epoch'), false);
    const epochOf = async client => (await client.query('SELECT epoch::text FROM gym_sync_epoch')).rows.map(row => row.epoch);
    const [originalEpoch, restoredEpoch] = [await epochOf(migrator), await epochOf(restore)];
    assert.equal(originalEpoch.length, 1);
    assert.equal(restoredEpoch.length, 1);
    assert.notEqual(originalEpoch[0], restoredEpoch[0]);
    const originalGym = createGymService(gymStorage, () => gymNow);
    for (const owner of [ownerA, ownerC]) {
      const phoneCursor = (await allChanges(originalGym, owner, 50)).cursor;
      assert.deepEqual((await originalGym.changes(owner, { cursor: phoneCursor })).exercises, []); // valid where it was issued
      await assert.rejects(restoredGym.changes(owner, { cursor: phoneCursor }), { status: 422, code: 'invalid_cursor' });
    }
    await assert.rejects(restoreData(restore, snapshot), /restore_database_not_empty/);
    assert.equal((await restore.query('SELECT count(*) FROM oauth_grants')).rows[0].count, '0');
    assert.equal((await restore.query('SELECT count(*) FROM summary_runs')).rows[0].count, '0');
    const fresh = new Client({ connectionString: restoreUrl.toString() });
    try {
      await fresh.connect();
      assert.equal((await fresh.query('SELECT name FROM projects WHERE id = $1', [first.id])).rows[0].name, 'Synthetic operations proof');
      // Idempotency state travels with the data: a replay after the restore still finds the original.
      const original = snapshot.payload.projects.find(project => project.id === first.id);
      const replay = await fresh.query(CREATE_PROJECT, [crypto.randomUUID(), ownerA, 'Synthetic operations proof', '', 'restore-key', original.request_hash]);
      assert.equal(replay.rows[0].id, first.id);
      // Links between tables are intact.
      assert.equal((await fresh.query('SELECT count(*) FROM tasks t JOIN projects p ON p.id = t.project_id AND p.owner_id = t.owner_id')).rows[0].count,
        String(snapshot.payload.tasks.filter(task => task.project_id).length));
    } finally { await fresh.end(); }

    // --- Data policy operations, with the migration role ---
    // Connections: list without hashes, revoke one, revoke all.
    const connections = await listConnections(migrator, new Date(Date.UTC(2030, 0, 1, 0, 2)));
    assert.ok(connections.length >= 3);
    assert.deepEqual(Object.keys(connections[0]).sort(), ['client', 'created_at', 'id', 'last_renewed_at', 'status']);
    assert.equal(JSON.stringify(connections).includes('hash'), false);
    assert.ok(connections.every(item => item.client === 'localhost'));
    assert.ok(connections.some(item => item.status === 'revoked') && connections.some(item => item.status === 'active'));
    const active = connections.find(item => item.status === 'active');
    await assert.rejects(revokeConnections(migrator, 'not-an-id'), /invalid_connection_id/);
    await assert.rejects(revokeConnections(migrator, undefined), /invalid_connection_id/);
    assert.equal(await revokeConnections(migrator, active.id), 1);
    assert.equal(await revokeConnections(migrator, active.id), 0);
    assert.equal((await listConnections(migrator)).find(item => item.id === active.id).status, 'revoked');
    assert.ok(await revokeConnections(migrator, 'all') >= 0);
    assert.equal((await listConnections(migrator)).some(item => item.status === 'active'), false);

    // Purge: discarded items older than the limit are erased for real; live data is untouched.
    const live = await services.projects.create(ownerA, { name: 'Live project' });
    const doomed = await services.projects.create(ownerA, { name: 'Doomed project' });
    const keptTask = await services.tasks.create(ownerA, { title: 'Live task', project_id: live.id });
    const inside = await services.tasks.create(ownerA, { title: 'Task inside doomed project', project_id: doomed.id });
    const cancelled = await services.tasks.create(ownerA, { title: 'Cancelled task' });
    await services.tasks.update(ownerA, { task_id: cancelled.id, status: 'cancelled' });
    const done = await services.tasks.create(ownerA, { title: 'Done task' });
    await services.tasks.update(ownerA, { task_id: done.id, status: 'done' });
    const forgotten = await services.notes.create(ownerA, { kind: 'preference', content: 'Forgotten note' });
    await services.notes.update(ownerA, { note_id: forgotten.id, status: 'inactive' });
    const keptNote = await services.notes.create(ownerA, { kind: 'fact', content: 'Live note', project_id: live.id });
    const insideNote = await services.notes.create(ownerA, { kind: 'fact', content: 'Note inside doomed project', project_id: doomed.id });
    await services.projects.update(ownerA, { project_id: doomed.id, status: 'archived' });
    const oldCourse = await services.courses.create(ownerA, { name: 'Doomed course' });
    await services.courses.saveGroup(ownerA, { course_id: oldCourse.id, kind: 'lab', teacher: 'Synthetic' });
    const deliverable = await services.tasks.create(ownerA, { title: 'Deliverable of doomed course', course_id: oldCourse.id });
    await services.courses.update(ownerA, { course_id: oldCourse.id, status: 'archived' });
    const exists = async (table, id) => (await migrator.query(`SELECT 1 FROM ${table} WHERE id = $1`, [id])).rowCount === 1;
    // Later than every date used by the shared scenarios (which live in 2030).
    // Linked to something erased and to something live: kept, and only the erased link is removed.
    const liveCourse = await services.courses.create(ownerA, { name: 'Live course' });
    const sharedTask = await services.tasks.create(ownerA, { title: 'In doomed project and live course', project_id: doomed.id, course_id: liveCourse.id });
    const sharedNote = await services.notes.create(ownerA, { kind: 'fact', content: 'In live project and doomed course', project_id: live.id, course_id: oldCourse.id });
    const bothDoomed = await services.tasks.create(ownerA, { title: 'In doomed project and doomed course', project_id: doomed.id, course_id: oldCourse.id });
    // Documents: an archived one goes with its versions; a live one inside the doomed project only loses the link.
    const keptDocument = await services.documents.create(ownerA, { title: 'In doomed project', content: 'Kept text', kind: 'reference',
      project_id: doomed.id });
    const archivedDocument = await services.documents.create(ownerA, { title: 'Archived document', content: 'First', kind: 'note' });
    await services.documents.update(ownerA, { document_id: archivedDocument.id, append: 'Second' });
    await services.documents.update(ownerA, { document_id: archivedDocument.id, status: 'archived' });
    // A long history: 55 versions, 54 stored. The purge trims the old ones beyond the newest 50.
    const historyDocument = await services.documents.create(ownerA, { title: 'Long history', content: 'v1', kind: 'note' });
    for (let index = 2; index <= 55; index += 1) await services.documents.update(ownerA, { document_id: historyDocument.id, append: `v${index}` });
    await migrator.query("UPDATE projects SET status = 'archived' WHERE id = $1", [doomed.id]);
    await migrator.query("UPDATE courses SET status = 'archived' WHERE id = $1", [oldCourse.id]);
    const future = new Date(Date.UTC(2032, 0, 1));
    // Gym: written with the runtime role through the sync, purged with the migration role.
    const gymWriter = createGymService(gymStorage, () => gymNow);
    const unusedExercise = exercise({ name: 'Purge unused', status: 'archived' });
    const usedExercise = exercise({ name: 'Purge used by a set', status: 'archived' });
    const inTemplate = exercise({ name: 'Purge used by a template', status: 'archived' });
    const liveExercise = exercise({ name: 'Purge live' });
    const unusedTemplate = template(liveExercise.id, { status: 'archived' });
    const usedTemplate = template(inTemplate.id, { status: 'archived' });
    const keptSet = set(usedExercise.id);
    const removedSet = set(liveExercise.id, { set_number: 2 });
    const doneWorkout = workout([keptSet, removedSet], { template_id: usedTemplate.id, started_at: at(20), ended_at: at(20, 11), updated_at: at(20, 11) });
    const onlyHere = exercise({ name: 'Purge only in discarded workout', status: 'archived' });
    const droppedWorkout = workout([set(onlyHere.id)], { started_at: at(21), ended_at: at(21, 11), updated_at: at(21, 11), status: 'discarded' });
    await gymWriter.sync(ownerA, { exercises: [unusedExercise, usedExercise, inTemplate, liveExercise, onlyHere],
      templates: [unusedTemplate, usedTemplate], workouts: [doneWorkout, droppedWorkout] });
    await gymWriter.sync(ownerA, { workouts: [{ ...doneWorkout, sets: [keptSet], updated_at: at(20, 12) }] });

    await assert.rejects(purgeDiscarded(migrator, { days: -1 }), /invalid_days/);
    await assert.rejects(purgeDiscarded(migrator, { days: 1.5 }), /invalid_days/);
    // Nothing is old enough yet.
    const early = await purgeDiscarded(migrator, { days: 30, confirm: true });
    assert.deepEqual([early.erased.projects, early.erased.courses], [0, 0]);
    assert.ok(await exists('projects', doomed.id) && await exists('notes', forgotten.id));
    // Preview from a later date: exact counts, nothing erased.
    const preview = await purgeDiscarded(migrator, { days: 30, now: future });
    assert.equal(preview.confirmed, false);
    assert.ok(preview.erased.projects >= 1 && preview.erased.courses >= 1 && preview.erased.oauth_grants >= 3);
    assert.ok(await exists('projects', doomed.id) && await exists('notes', forgotten.id) && await exists('tasks', cancelled.id));
    // Confirmed: discarded data and what it contained are gone; everything live remains.
    const purged = await purgeDiscarded(migrator, { days: 30, confirm: true, now: future });
    assert.deepEqual(purged.erased, preview.erased);
    assert.deepEqual([preview.unlinked, purged.unlinked], [{ tasks: 1, notes: 1, documents: 1 }, { tasks: 1, notes: 1, documents: 1 }]);
    assert.ok(preview.erased.documents >= 2 && preview.erased.document_versions >= 2);
    assert.equal(await exists('documents', archivedDocument.id), false);
    assert.equal((await migrator.query('SELECT count(*) FROM document_versions WHERE document_id = $1', [archivedDocument.id])).rows[0].count, '0');
    assert.deepEqual((await migrator.query('SELECT project_id, content FROM documents WHERE id = $1', [keptDocument.id])).rows,
      [{ project_id: null, content: 'Kept text' }]);
    assert.equal(await exists('documents', sheet.id), true);
    assert.equal((await migrator.query('SELECT count(*) FROM document_versions WHERE document_id = $1', [sheet.id])).rows[0].count, '4');
    assert.equal(preview.erased.document_versions_trimmed, 4);
    assert.deepEqual((await migrator.query('SELECT min(version), max(version), count(*)::integer AS n FROM document_versions WHERE document_id = $1',
      [historyDocument.id])).rows, [{ min: 5, max: 54, n: 50 }]);
    assert.equal(await exists('tasks', bothDoomed.id), false);
    assert.deepEqual((await migrator.query('SELECT project_id, course_id FROM tasks WHERE id = $1', [sharedTask.id])).rows,
      [{ project_id: null, course_id: liveCourse.id }]);
    assert.deepEqual((await migrator.query('SELECT project_id, course_id FROM notes WHERE id = $1', [sharedNote.id])).rows,
      [{ project_id: live.id, course_id: null }]);
    for (const [table, id] of [['projects', doomed.id], ['tasks', inside.id], ['notes', insideNote.id], ['tasks', cancelled.id],
      ['notes', forgotten.id], ['courses', oldCourse.id], ['tasks', deliverable.id]]) {
      assert.equal(await exists(table, id), false, table);
    }
    for (const [table, id] of [['projects', live.id], ['tasks', keptTask.id], ['notes', keptNote.id], ['tasks', done.id], ['projects', first.id]]) {
      assert.equal(await exists(table, id), true, table);
    }
    assert.equal((await migrator.query('SELECT count(*) FROM course_groups WHERE course_id = $1', [oldCourse.id])).rows[0].count, '0');
    // Gym: discarded workouts with their sets, removed sets, and archived templates/exercises
    // nothing kept uses are gone; archived items still in use are kept and counted.
    assert.ok(preview.erased.gym_workouts >= 1 && preview.erased.gym_sets >= 2 && preview.kept.gym_exercises >= 2);
    assert.deepEqual(purged.kept, preview.kept);
    for (const [table, id] of [['gym_workouts', droppedWorkout.id], ['gym_sets', droppedWorkout.sets[0].id], ['gym_sets', removedSet.id],
      ['gym_templates', unusedTemplate.id], ['gym_exercises', unusedExercise.id], ['gym_exercises', onlyHere.id]]) {
      assert.equal(await exists(table, id), false, `${table} ${id}`);
    }
    for (const [table, id] of [['gym_workouts', doneWorkout.id], ['gym_sets', keptSet.id], ['gym_templates', usedTemplate.id],
      ['gym_exercises', usedExercise.id], ['gym_exercises', inTemplate.id], ['gym_exercises', liveExercise.id]]) {
      assert.equal(await exists(table, id), true, `${table} ${id}`);
    }
    assert.equal((await migrator.query('SELECT count(*) FROM gym_workouts WHERE owner_id = $1', [ownerC])).rows[0].count, '4');
    assert.equal((await migrator.query('SELECT count(*) FROM oauth_grants')).rows[0].count, '0');
    assert.equal((await migrator.query('SELECT count(*) FROM summary_runs')).rows[0].count, '0');
    const repeat = await purgeDiscarded(migrator, { days: 30, confirm: true, now: future });
    assert.ok(Object.values(repeat.erased).every(rows => rows === 0));
    // A trimmed document keeps working: the next change is version 56 and the history count stays exact.
    assert.equal((await services.documents.update(ownerA, { document_id: historyDocument.id, append: 'v56' })).version, 56);
    assert.equal((await services.documents.versions(ownerA, { document_id: historyDocument.id, limit: 200 })).versions.length, 51);
    assert.deepEqual(repeat.unlinked, { tasks: 0, notes: 0, documents: 0 });
    assert.deepEqual(repeat.kept, purged.kept);
    // A gym token cannot shorten the grace period of D027: items discarded or archived "today" (the
    // server clock) with an updated_at months in the past (the phone's clock, 1 ms after the stored
    // version) are aged by received_at, so a 30-day purge run today keeps them.
    const backdatedExercise = exercise({ name: 'Purge backdated exercise', updated_at: at(1) });
    const backdatedTemplate = template(liveExercise.id, { updated_at: at(1) });
    const backdatedWorkout = workout([set(liveExercise.id)], { started_at: at(24), ended_at: at(24, 11), updated_at: at(24, 11) });
    await gymWriter.sync(ownerA, { exercises: [backdatedExercise], templates: [backdatedTemplate], workouts: [backdatedWorkout] });
    const oneMsLater = value => new Date(Date.parse(value) + 1).toISOString();
    const discardedToday = await gymWriter.sync(ownerA, {
      exercises: [{ ...backdatedExercise, status: 'archived', updated_at: oneMsLater(backdatedExercise.updated_at) }],
      templates: [{ ...backdatedTemplate, status: 'archived', updated_at: oneMsLater(backdatedTemplate.updated_at) }],
      workouts: [{ ...backdatedWorkout, status: 'discarded', updated_at: oneMsLater(backdatedWorkout.updated_at) }] });
    assert.deepEqual(discardedToday.accepted, { exercises: [backdatedExercise.id], templates: [backdatedTemplate.id],
      workouts: [backdatedWorkout.id] });
    assert.ok(Date.parse(backdatedWorkout.updated_at) < gymNow - 90 * 86400_000); // months older than the purge limit
    const backdated = [['gym_exercises', backdatedExercise.id], ['gym_templates', backdatedTemplate.id],
      ['gym_workouts', backdatedWorkout.id], ['gym_sets', backdatedWorkout.sets[0].id]];
    const graced = await purgeDiscarded(migrator, { days: 30, confirm: true, now: new Date(gymNow) });
    assert.deepEqual([graced.erased.gym_workouts, graced.erased.gym_sets, graced.erased.gym_templates, graced.erased.gym_exercises],
      [0, 0, 0, 0]);
    for (const [table, id] of backdated) assert.equal(await exists(table, id), true, `${table} ${id} kept`);
    // Once their received_at is genuinely older than the limit, they are erased.
    const aged = await purgeDiscarded(migrator, { days: 30, confirm: true, now: future });
    assert.deepEqual([aged.erased.gym_workouts, aged.erased.gym_sets, aged.erased.gym_templates, aged.erased.gym_exercises],
      [1, 1, 1, 1]);
    for (const [table, id] of backdated) assert.equal(await exists(table, id), false, `${table} ${id} erased`);
    // The application keeps working after a purge.
    assert.equal((await services.overview(ownerA, { project_id: live.id })).open_tasks.length, 1);
  } finally {
    await Promise.allSettled([migrator, runtime, restore, ...plan.clients].map(client => client.end()));
  }
});
