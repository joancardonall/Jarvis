import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, stat, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { databaseUrl, databaseTargets, writePrivate } from '../scripts/ops-config.js';
import { packSnapshot, validateSnapshot, migrationHashes, purgeArguments } from '../scripts/database-ops.js';

test('operations reject unintended databases, pooled endpoints and non-TLS remote connections', () => {
  for (const url of ['postgresql://u:p@untrusted.example/jarvis_dev?sslmode=require',
    'postgresql://u:p@ep-test.eu-central-1.aws.neon.tech/personal?sslmode=require',
    'postgresql://u:p@ep-test-pooler.eu-central-1.aws.neon.tech/jarvis_dev?sslmode=require',
    'postgresql://u:p@ep-test.eu-central-1.aws.neon.tech/jarvis_dev',
    'postgresql://u:p@ep-test.us-east-1.aws.neon.tech/jarvis_dev?sslmode=require',
    'postgresql://u:p@127.0.0.1/jarvis_dev']) {
    assert.throws(() => databaseUrl(url, 'jarvis_dev'));
  }
  const verified = databaseUrl('postgresql://u:p@ep-test.eu-central-1.aws.neon.tech/jarvis_dev?sslmode=require', 'jarvis_dev');
  assert.equal(new URL(verified).searchParams.get('sslmode'), 'verify-full');
  assert.throws(() => databaseUrl(verified, 'jarvis_dev', { local: true }));
  // The three connections of .env.database are checked together (db.js and the Hevy import).
  const neon = (user, database, host = 'ep-test') => `postgresql://${user}:p@${host}.eu-central-1.aws.neon.tech/${database}?sslmode=require`;
  const config = { MIGRATION_DATABASE_URL: neon('jarvis_migrator', 'jarvis_dev'), RUNTIME_DATABASE_URL: neon('jarvis_runtime', 'jarvis_dev'),
    RESTORE_DATABASE_URL: neon('jarvis_migrator', 'jarvis_restore') };
  assert.equal(new URL(databaseTargets(config).runtimeUrl).username, 'jarvis_runtime');
  assert.throws(() => databaseTargets({ ...config, RUNTIME_DATABASE_URL: neon('jarvis_migrator', 'jarvis_dev') }), /invalid_role_or_target/);
  assert.throws(() => databaseTargets({ ...config, RUNTIME_DATABASE_URL: neon('jarvis_runtime', 'jarvis_dev', 'ep-other') }), /invalid_role_or_target/);
});

test('logical snapshot rejects corruption, wrong migrations, old formats and invalid rows', async () => {
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const instant = '2030-01-01T10:00:00.000Z';
  const project = { id, owner_id: id, name: 'Synthetic', description: '', status: 'paused', priority: 'high',
    review_at: '2030-02-01', snoozed_until: null, created_at: instant, updated_at: instant, last_activity_at: instant,
    idempotency_key: null, request_hash: 'a'.repeat(64) };
  const task = { id, owner_id: id, project_id: id, title: 'Synthetic', notes: '', status: 'open', priority: 'normal',
    due_date: null, created_at: instant, updated_at: instant, completed_at: null, idempotency_key: 'key-1', request_hash: 'a'.repeat(64) };
  const note = { id, owner_id: id, project_id: null, kind: 'decision', content: 'Synthetic', source: '', status: 'active',
    created_at: instant, updated_at: instant, idempotency_key: null, request_hash: 'a'.repeat(64) };
  const migrations = await migrationHashes();
  assert.deepEqual(Object.keys(migrations), ['001', '002', '003', '004', '005', '006', '007', '008']);
  const course = { id, owner_id: id, name: 'Synthetic', code: '', term: '', notes: '', status: 'active',
    created_at: instant, updated_at: instant, idempotency_key: null, request_hash: 'a'.repeat(64) };
  // Gym rows (format 5): numeric values as text, so 2.26796 kg survives exactly.
  const gymExercise = { id, owner_id: id, name: 'Synthetic Press', kind: 'weight_reps', muscle_group: 'chest',
    secondary_muscles: ['triceps'], rest_seconds: null, status: 'archived', updated_at: instant, received_at: instant };
  const gymTemplate = { id, owner_id: id, name: 'Synthetic Push', folder: null, exercises: [{ exercise_id: id, sets: 3, rest_seconds: 90 }],
    status: 'active', updated_at: instant, received_at: instant };
  const gymWorkout = { id, owner_id: id, name: 'Synthetic Push', started_at: instant, ended_at: null, template_id: id, notes: null,
    source: 'hevy', external_id: 'hevy:2030-01-01T10:00:00.000Z', status: 'discarded', updated_at: instant, received_at: instant };
  const gymSet = { id, owner_id: id, workout_id: id, exercise_id: id, exercise_order: 0, set_number: 1, kind: 'drop',
    weight_kg: '2.26796', reps: 10, seconds: null, rpe: '7.5', notes: null, completed_at: null, status: 'discarded', received_at: instant };
  const gym = { gym_exercises: [gymExercise], gym_templates: [gymTemplate], gym_workouts: [gymWorkout], gym_sets: [gymSet] };
  // Documents (format 6, D035): the text and every replaced version travel; characters are code points.
  const document = { id, owner_id: id, project_id: id, course_id: null, kind: 'reference', title: 'Synthetic sheet',
    content: '😀'.repeat(100000), tags: ['plan', 'cv-2030'], status: 'archived', version: 2, created_at: instant, updated_at: instant,
    content_updated_at: instant, idempotency_key: 'doc-1', request_hash: 'a'.repeat(64) };
  const documentVersion = { document_id: id, owner_id: id, version: 1, title: 'Synthetic sheet', content: 'Old text', created_at: instant };
  const docs = { documents: [document], document_versions: [documentVersion] };
  const payload = { format: 6, migrations, ...docs, projects: [{ ...project, current_state: 'Synthetic state', current_state_updated_at: instant }],
    courses: [course], course_groups: [], tasks: [{ ...task, course_id: id }],
    notes: [{ ...note, course_id: null, kind: 'update', source_type: 'gmail', source_ref: 'msg-1', source_date: '2030-01-01' }], ...gym };
  const snapshot = packSnapshot(payload);
  assert.deepEqual(await validateSnapshot(snapshot), payload);
  // The receive marker of GET /gym/changes belongs to one database and is never in a backup.
  assert.throws(() => packSnapshot({ ...payload, gym_workouts: [{ ...gymWorkout, received_xid: '1', received_seq: '1' }] }));
  assert.throws(() => packSnapshot({ ...payload, gym_sets: [{ ...gymSet, weight_kg: 2.5 }] }));
  assert.throws(() => packSnapshot({ ...payload, gym_sets: [{ ...gymSet, weight_kg: '1e3' }] }));
  assert.throws(() => packSnapshot({ ...payload, gym_sets: [{ ...gymSet, kind: 'dropset' }] }));
  assert.throws(() => packSnapshot({ ...payload, gym_exercises: [{ ...gymExercise, muscle_group: 'neck' }] }));
  assert.throws(() => packSnapshot({ ...payload, gym_templates: [{ ...gymTemplate, exercises: [{ exercise_id: id, sets: 0, rest_seconds: null }] }] }));
  assert.throws(() => packSnapshot({ ...payload, gym_workouts: [{ ...gymWorkout, source: 'strong' }] }));
  for (const broken of [{ kind: 'diary' }, { title: '' }, { title: 'x'.repeat(201) }, { title: '😀'.repeat(201) }, { title: 'Two\nlines' },
    { title: 'Bidi \u202E' }, { title: 'Line\u2028sep' }, { content: 'x'.repeat(100001) }, { tags: ['UPPER'] },
    { tags: Array.from({ length: 11 }, (_, i) => `t${i}`) }, { version: 0 }, { status: 'deleted' }, { content_updated_at: undefined },
    { extra: true }]) {
    assert.throws(() => packSnapshot({ ...payload, documents: [{ ...document, ...broken }] }), JSON.stringify(broken).slice(0, 60));
  }
  assert.throws(() => packSnapshot({ ...payload, document_versions: [{ ...documentVersion, version: 0 }] }));
  assert.throws(() => packSnapshot({ ...payload, document_versions: [{ ...documentVersion, id }] }));
  assert.throws(() => packSnapshot({ ...payload, document_versions: [{ ...documentVersion, title: 'Tab\there' }] }));
  // A 200-emoji title is 200 characters (400 UTF-16 units): valid, as in PostgreSQL.
  assert.ok(packSnapshot({ ...payload, documents: [{ ...document, title: '😀'.repeat(200) }] }));
  // The growth limits of the application (1,000 documents per owner, 500 stored versions per
  // document) are the limits of a backup too, with a message that names the remedy.
  const manyVersions = Array.from({ length: 501 }, (_, index) => ({ ...documentVersion, version: index + 1, content: '' }));
  assert.throws(() => packSnapshot({ ...payload, document_versions: manyVersions }), /snapshot_document_limit: 501 stored versions of one document \(limit 500\)[\s\S]*data:purge/);
  assert.ok(packSnapshot({ ...payload, document_versions: manyVersions.slice(0, 500) }));
  const manyDocuments = Array.from({ length: 1001 }, () => ({ ...document, id: crypto.randomUUID(), content: '' }));
  assert.throws(() => packSnapshot({ ...payload, documents: manyDocuments }), /snapshot_document_limit: 1001 documents of one owner \(limit 1000\)/);
  const twoOwners = manyDocuments.map((row, index) => (index % 2 ? { ...row, owner_id: crypto.randomUUID() } : row));
  assert.ok(packSnapshot({ ...payload, documents: twoOwners }));
  const { createHash: sha6 } = await import('node:crypto');
  await assert.rejects(validateSnapshot({ payload: { ...payload, document_versions: manyVersions },
    sha256: sha6('sha256').update(JSON.stringify({ ...payload, document_versions: manyVersions })).digest('hex') }), /snapshot_document_limit/);

  // A format 5 backup (before documents, migrations 001-007) is still restorable: no documents.
  const { '008': _documentsMigration, ...format5Migrations } = migrations;
  const { documents: _d, document_versions: _v, ...format5Rest } = payload;
  const format5Payload = { ...format5Rest, format: 5, migrations: format5Migrations };
  const { createHash: sha5 } = await import('node:crypto');
  const format5 = await validateSnapshot({ payload: format5Payload, sha256: sha5('sha256').update(JSON.stringify(format5Payload)).digest('hex') });
  assert.deepEqual([format5.documents, format5.document_versions, format5.gym_sets.length], [[], [], 1]);

  // A format 4 backup (before gym, migrations 001-006 or 001-005) is still restorable: no gym rows.
  const { createHash: sha4 } = await import('node:crypto');
  const format4Payload = { format: 4, migrations, projects: payload.projects, courses: [course], course_groups: [],
    tasks: payload.tasks, notes: payload.notes };
  const format4 = await validateSnapshot({ payload: format4Payload, sha256: sha4('sha256').update(JSON.stringify(format4Payload)).digest('hex') });
  assert.deepEqual([format4.gym_exercises, format4.gym_templates, format4.gym_workouts, format4.gym_sets], [[], [], [], []]);
  await assert.rejects(validateSnapshot({ ...snapshot, sha256: 'changed' }));
  await assert.rejects(validateSnapshot({ payload: { ...snapshot.payload, projects: [] }, sha256: snapshot.sha256 }));
  await assert.rejects(validateSnapshot(packSnapshot({ ...payload, migrations: { ...migrations, '003': 'other' } })));
  await assert.rejects(validateSnapshot(packSnapshot({ ...payload, migrations: { ...migrations, '099': 'unknown' } })));
  await assert.rejects(validateSnapshot(packSnapshot({ ...payload, migrations: {} })));
  await assert.rejects(validateSnapshot(null));
  assert.throws(() => packSnapshot({ ...payload, unexpected: true }));
  assert.throws(() => packSnapshot({ ...payload, format: 1 }));
  assert.throws(() => packSnapshot({ ...payload, courses: [{ ...course, status: 'deleted' }] }));
  assert.throws(() => packSnapshot({ ...payload, notes: [{ ...payload.notes[0], source_type: 'telepathy' }] }));
  assert.throws(() => packSnapshot({ ...payload, projects: [{ ...payload.projects[0], current_state: 'x'.repeat(2001) }] }));

  // A format 3 backup (before working memory, migrations 001-004) is still restorable with defaults.
  const { '005': _workingMemory, '006': _gym, '007': _epoch, '008': _documents3, ...format3Migrations } = migrations;
  const format3Payload = { format: 3, migrations: format3Migrations, projects: [project], courses: [course], course_groups: [],
    tasks: [{ ...task, course_id: id }], notes: [{ ...note, course_id: null }] };
  const { createHash: sha } = await import('node:crypto');
  const format3 = await validateSnapshot({ payload: format3Payload, sha256: sha('sha256').update(JSON.stringify(format3Payload)).digest('hex') });
  assert.deepEqual([format3.projects[0].current_state, format3.projects[0].current_state_updated_at], ['', null]);
  assert.deepEqual([format3.notes[0].source_type, format3.notes[0].source_ref, format3.notes[0].source_date], ['conversation', '', null]);

  // A backup written before courses existed (format 2, migrations 001-003) is still restorable:
  // what was added later takes its default. This is exactly the shape of the file saved on 2026-11-25.
  const { createHash } = await import('node:crypto');
  const { '004': _newer, '005': _newest, '006': _gymMigration, '007': _epochMigration, '008': _documents2, ...olderMigrations } = migrations;
  const olderPayload = { format: 2, migrations: olderMigrations, projects: [project], tasks: [task], notes: [note] };
  const older = { payload: olderPayload, sha256: createHash('sha256').update(JSON.stringify(olderPayload)).digest('hex') };
  const upgraded = await validateSnapshot(older);
  assert.deepEqual(upgraded.courses, []);
  assert.equal(upgraded.tasks[0].course_id, null);
  assert.equal(upgraded.notes[0].course_id, null);
  const { snapshotRows } = await import('../scripts/database-ops.js');
  assert.deepEqual(Object.keys(snapshotRows(olderPayload)), ['projects', 'courses', 'course_groups', 'tasks', 'notes',
    'documents', 'document_versions', 'gym_exercises', 'gym_templates', 'gym_workouts', 'gym_sets']);
  assert.deepEqual([upgraded.documents, upgraded.document_versions], [[], []]);
  assert.throws(() => packSnapshot({ ...payload, projects: [{ ...project, status: 'deleted' }] }));
  assert.throws(() => packSnapshot({ ...payload, projects: [{ ...project, extra: true }] }));
  assert.throws(() => packSnapshot({ ...payload, tasks: [{ ...task, due_date: '2030-1-1' }] }));
  assert.throws(() => packSnapshot({ ...payload, notes: [{ ...note, kind: 'secret' }] }));
});

test('purge arguments are strict: a typo stops the command and erasing needs an explicit period', () => {
  assert.deepEqual(purgeArguments([]), { days: 30, confirm: false });
  assert.deepEqual(purgeArguments(['--days', '90']), { days: 90, confirm: false });
  assert.deepEqual(purgeArguments(['--days', '0', '--confirm']), { days: 0, confirm: true });
  assert.deepEqual(purgeArguments(['--confirm', '--days', '45']), { days: 45, confirm: true });
  for (const args of [['--confirm'], ['--days=90', '--confirm'], ['--day', '365', '--confirm'], ['--days', '', '--confirm'],
    ['--days'], ['--days', 'abc'], ['--days', '--confirm'], ['--days', '-1'], ['--days', '1.5'], ['--days', '12345'],
    ['--days', '1', '--days', '2'], ['--confirm', '--confirm', '--days', '1'], ['--days', '30', 'extra'], ['--Confirm']]) {
    assert.throws(() => purgeArguments(args), /invalid_purge_arguments/, args.join(' '));
  }
});

test('private output is not overwritten and has restrictive Unix permissions', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jarvis-private-test-'));
  try {
    const file = join(dir, 'synthetic.env');
    await writePrivate(file, 'fictitious');
    await assert.rejects(writePrivate(file, 'changed'));
    assert.equal(await readFile(file, 'utf8'), 'fictitious');
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  } finally { await rm(dir, { recursive: true }); }
});

test('development token generator writes separate private files, never overwrites', async () => {
  const { writeDevelopmentCredentials } = await import('../scripts/token.js');
  const { parseEnv } = await import('node:util');
  const { createHash } = await import('node:crypto');
  const dir = await mkdtemp(join(tmpdir(), 'jarvis-credentials-test-'));
  try {
    await writeDevelopmentCredentials('postgresql://synthetic:synthetic@synthetic.example/jarvis_dev', dir);
    const server = parseEnv(await readFile(join(dir, '.dev.vars'), 'utf8'));
    const client = parseEnv(await readFile(join(dir, '.env.client'), 'utf8'));
    assert.equal(server.DEV_TOKEN_SHA256, createHash('sha256').update(client.JARVIS_BEARER_TOKEN).digest('hex'));
    assert.equal('JARVIS_BEARER_TOKEN' in server, false);
    assert.equal('DATABASE_URL' in client, false);
    await assert.rejects(writeDevelopmentCredentials('unused', dir), /output_already_exists/);
  } finally { await rm(dir, { recursive: true }); }
});

test('token rotation keeps owner and settings, replaces token, and rejects the old one', async () => {
  const { writeDevelopmentCredentials, rotateDevelopmentToken } = await import('../scripts/token.js');
  const { authenticate } = await import('../src/auth.js');
  const { parseEnv } = await import('node:util');
  const { readdir, writeFile } = await import('node:fs/promises');
  const dir = await mkdtemp(join(tmpdir(), 'jarvis-rotation-test-'));
  const request = (token) => new Request('http://127.0.0.1/', { headers: { Authorization: `Bearer ${token}` } });
  try {
    await writeDevelopmentCredentials('postgresql://synthetic:synthetic@synthetic.example/jarvis_dev', dir);
    const oldServer = parseEnv(await readFile(join(dir, '.dev.vars'), 'utf8'));
    const oldClient = parseEnv(await readFile(join(dir, '.env.client'), 'utf8'));

    const now = Date.now() + 86400000;
    const { expiresAt } = await rotateDevelopmentToken(dir, now);
    const server = parseEnv(await readFile(join(dir, '.dev.vars'), 'utf8'));
    const client = parseEnv(await readFile(join(dir, '.env.client'), 'utf8'));

    assert.equal(server.DEV_OWNER_ID, oldServer.DEV_OWNER_ID);
    assert.equal(server.DATABASE_URL, oldServer.DATABASE_URL);
    assert.equal(server.ALLOWED_ORIGIN, oldServer.ALLOWED_ORIGIN);
    assert.notEqual(client.JARVIS_BEARER_TOKEN, oldClient.JARVIS_BEARER_TOKEN);
    assert.equal(server.DEV_TOKEN_EXPIRES_AT, expiresAt);
    assert.equal(Date.parse(expiresAt), now + 7 * 86400000);
    assert.deepEqual(await authenticate(request(client.JARVIS_BEARER_TOKEN), server), { owner: oldServer.DEV_OWNER_ID, audience: 'full' });
    await assert.rejects(authenticate(request(oldClient.JARVIS_BEARER_TOKEN), server), { status: 401 });
    if (process.platform !== 'win32') {
      assert.equal((await stat(join(dir, '.dev.vars'))).mode & 0o777, 0o600);
      assert.equal((await stat(join(dir, '.env.client'))).mode & 0o777, 0o600);
    }
    assert.deepEqual((await readdir(dir)).sort(), ['.dev.vars', '.env.client']);

    // Broken existing config: refuse and leave files untouched.
    await rm(join(dir, '.dev.vars'));
    await writeFile(join(dir, '.dev.vars'), 'DEV_OWNER_ID="not-a-uuid"\n');
    const clientBefore = await readFile(join(dir, '.env.client'), 'utf8');
    await assert.rejects(rotateDevelopmentToken(dir), /invalid_existing_credentials/);
    assert.equal(await readFile(join(dir, '.env.client'), 'utf8'), clientBefore);
  } finally { await rm(dir, { recursive: true }); }
});

test('OAuth secrets template is private, has a strong signing key and is never overwritten', async () => {
  const { writeOAuthSecretsTemplate } = await import('../scripts/oauth-setup.js');
  const { isSigningSecret } = await import('../src/tokens.js');
  const dir = await mkdtemp(join(tmpdir(), 'jarvis-oauth-setup-test-'));
  try {
    const file = join(dir, '.env.oauth.json');
    await writeOAuthSecretsTemplate(file);
    const first = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(Object.keys(first), ['OAUTH_SIGNING_KEY', 'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET']);
    assert.equal(isSigningSecret(first.OAUTH_SIGNING_KEY), true);
    assert.equal(first.GITHUB_CLIENT_SECRET, '');
    await assert.rejects(writeOAuthSecretsTemplate(file), /output_already_exists/);
    assert.equal(await readFile(file, 'utf8'), JSON.stringify(first, null, 2) + '\n');
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  } finally { await rm(dir, { recursive: true }); }
});

test('later migrations are tracked by checksum and keep the projects snapshot format stable', async () => {
  const { laterMigrations } = await import('../scripts/database-ops.js');
  const migrations = await laterMigrations();
  assert.deepEqual(migrations.map(migration => migration.version), ['002', '003', '004', '005', '006', '007', '008']);
  assert.match(migrations.at(-3).sql, /CREATE TABLE gym_sets/);
  assert.match(migrations.at(-2).sql, /CREATE TABLE gym_sync_epoch/);
  assert.match(migrations.at(-1).sql, /CREATE TABLE documents[\s\S]*CREATE TABLE document_versions/);
  assert.match(migrations[0].sql, /CREATE TABLE oauth_grants/);
  assert.match(migrations[0].hash, /^[a-f0-9]{64}$/);
});

test('Telegram setup keeps the token private and stores only the latest private chat', async () => {
  const { writeTelegramTemplate, fillChatId } = await import('../scripts/telegram-setup.js');
  const { writeFile } = await import('node:fs/promises');
  const dir = await mkdtemp(join(tmpdir(), 'jarvis-telegram-setup-test-'));
  const file = join(dir, '.env.telegram.json');
  const token = '123456789:fictitious-telegram-token-for-tests-only';
  const updates = result => async url => {
    assert.equal(String(url), `https://api.telegram.org/bot${token}/getUpdates`);
    return Response.json({ ok: true, result });
  };
  try {
    await writeTelegramTemplate(file);
    await assert.rejects(writeTelegramTemplate(file), /output_already_exists/);
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
    await assert.rejects(fillChatId(file, updates([])), /invalid_bot_token/); // token not pasted yet
    await writeFile(file, JSON.stringify({ TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: '' }));
    await assert.rejects(fillChatId(file, updates([])), /no_private_message_found/);
    await assert.rejects(fillChatId(file, updates([{ message: { chat: { id: -100, type: 'group' } } }])), /no_private_message_found/);
    await assert.rejects(fillChatId(file, async () => new Response('nope', { status: 401 })), /telegram_unavailable/);
    const found = await fillChatId(file, updates([{ message: { chat: { id: 111, type: 'private' } } },
      { edited_message: {} }, { message: { chat: { id: 222, type: 'private', first_name: 'Synthetic' } } },
      { message: { chat: { id: -5, type: 'group' } } }]));
    assert.deepEqual(found, { chatId: '222', name: 'Synthetic' });
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: '222' });
    const { telegramSettings } = await import('../src/telegram.js');
    assert.deepEqual(telegramSettings(JSON.parse(await readFile(file, 'utf8'))), { token, chat: '222' });
  } finally { await rm(dir, { recursive: true }); }
});
