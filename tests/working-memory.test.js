import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setup, memoryRepository, ownerA, ownerB } from './helpers.js';
import { createServices } from '../src/services.js';
import { digest } from '../src/projects.js';
import { SERVER_INSTRUCTIONS } from '../src/guide.js';

const call = async (client, name, args = {}) => {
  const result = await client.callTool({ name: `jarvis.${name}`, arguments: args });
  return result.isError ? { error: result.content[0].text } : result.structuredContent;
};

test('resuming a project: current state first, then the latest session log, tasks and other notes', async () => {
  let now = Date.parse('2030-03-10T09:00:00Z');
  const repository = memoryRepository();
  const api = await setup(repository, ownerA, { clock: () => now });
  api.env.DEV_TOKEN_EXPIRES_AT = '2040-01-01T00:00:00Z'; // the test clock is in 2030
  const client = await api.connect();
  try {
    const project = await call(client, 'create_project', { name: 'Synthetic thesis', idempotency_key: 'thesis' });
    assert.deepEqual([project.current_state, project.current_state_updated_at], ['', null]);
    const state = await call(client, 'update_project', { project_id: project.id,
      current_state: 'Chapter 2 drafted. Blocked: waiting for data. Next: write methods.' });
    assert.equal(state.current_state_updated_at, '2030-03-10T09:00:00.000Z');
    // Six session entries: the overview shows the latest five, newest first, and never repeats them in notes.
    for (let session = 1; session <= 6; session += 1) {
      now += 3600000;
      await call(client, 'save_note', { kind: 'update', project_id: project.id, content: `Synthetic session ${session}` });
    }
    await call(client, 'save_note', { kind: 'decision', project_id: project.id, content: 'Synthetic decision: use survey data' });
    await call(client, 'create_task', { title: 'Synthetic: write methods', project_id: project.id });
    const overview = await call(client, 'get_project_overview', { project_id: project.id });
    assert.deepEqual(Object.keys(overview), ['project', 'recent_updates', 'open_tasks', 'notes', 'truncated']);
    assert.equal(overview.project.current_state, 'Chapter 2 drafted. Blocked: waiting for data. Next: write methods.');
    assert.deepEqual(overview.recent_updates.map(note => note.content),
      ['Synthetic session 6', 'Synthetic session 5', 'Synthetic session 4', 'Synthetic session 3', 'Synthetic session 2']);
    assert.deepEqual(overview.notes.map(note => note.kind), ['decision']);
    assert.equal(overview.open_tasks.length, 1);
    // The whole log stays searchable and exportable.
    assert.equal((await call(client, 'search_notes', { kind: 'update', project_id: project.id })).notes.length, 6);
    const exported = await call(client, 'export_data');
    assert.equal(exported.notes.filter(note => note.kind === 'update').length, 6);
    assert.equal(exported.projects[0].current_state, overview.project.current_state);

    // Same rules through the HTTP API, and owners never see or change each other's state.
    const patched = await api.request(`/api/v1/projects/${project.id}`, { method: 'PATCH', body: { current_state: 'Methods started.' } });
    assert.equal((await patched.json()).current_state, 'Methods started.');
    assert.equal((await api.request(`/api/v1/projects/${project.id}`, { method: 'PATCH', body: { current_state: 'x'.repeat(2001) } })).status, 422);
    const stranger = createServices(repository, () => now);
    await assert.rejects(stranger.projects.update(ownerB, { project_id: project.id, current_state: 'Stolen' }), { code: 'project_not_found' });
    await assert.rejects(stranger.overview(ownerB, { project_id: project.id }), { code: 'project_not_found' });
    assert.deepEqual((await stranger.notes.search(ownerB, { kind: 'update' })).notes, []);
  } finally { await client.close(); }
});

test('provenance: a summary of a connector source points back to its original', async () => {
  const repository = memoryRepository();
  const services = createServices(repository, () => Date.parse('2030-03-10T09:00:00Z'));
  const saved = await services.notes.create(ownerA, { kind: 'fact', content: 'Synthetic: the exam is worth 40%',
    source_type: 'gmail', source_ref: 'msg-synthetic-42', source_date: '2030-03-01', idempotency_key: 'exam-weight' });
  assert.deepEqual([saved.source_type, saved.source_ref, saved.source_date, saved.source], ['gmail', 'msg-synthetic-42', '2030-03-01', '']);
  // A retry replays; the same key with a different origin is a conflict, not a silent overwrite.
  assert.equal((await services.notes.create(ownerA, { kind: 'fact', content: 'Synthetic: the exam is worth 40%',
    source_type: 'gmail', source_ref: 'msg-synthetic-42', source_date: '2030-03-01', idempotency_key: 'exam-weight' })).id, saved.id);
  await assert.rejects(services.notes.create(ownerA, { kind: 'fact', content: 'Synthetic: the exam is worth 40%',
    source_type: 'drive', source_ref: 'msg-synthetic-42', source_date: '2030-03-01', idempotency_key: 'exam-weight' }), { code: 'idempotency_conflict' });
  const plain = await services.notes.create(ownerA, { kind: 'note', content: 'Synthetic plain note' });
  assert.deepEqual([plain.source_type, plain.source_ref, plain.source_date], ['conversation', '', null]);
  const corrected = await services.notes.update(ownerA, { note_id: saved.id, source_type: 'drive', source_ref: 'https://example.com/doc', source_date: null });
  assert.deepEqual([corrected.source_type, corrected.source_ref, corrected.source_date, corrected.content],
    ['drive', 'https://example.com/doc', null, 'Synthetic: the exam is worth 40%']);
  for (const input of [{ source_type: 'telepathy' }, { source_ref: 'x'.repeat(501) }, { source_date: '2030-02-30' }, { source_date: '30/03/2030' }]) {
    await assert.rejects(services.notes.create(ownerA, { kind: 'note', content: 'x', ...input }), { code: 'invalid_note' }, JSON.stringify(input));
  }
  await assert.rejects(services.notes.update(ownerA, { note_id: saved.id, source_type: 'telepathy' }), { code: 'invalid_note_update' });
  await assert.rejects(services.notes.create(ownerA, { kind: 'diary', content: 'x' }), { code: 'invalid_note' });
  await assert.rejects(services.notes.update(ownerB, { note_id: saved.id, source_ref: 'stolen' }), { code: 'note_not_found' });
});

test('requests made before these fields existed keep the same fingerprint, so retries still replay', async () => {
  // Fingerprints exactly as the code before migration 005 computed them.
  const repository = memoryRepository();
  const services = createServices(repository, () => Date.parse('2030-03-10T09:00:00Z'));
  await services.notes.create(ownerA, { kind: 'decision', content: 'Synthetic old request', source: 'chat', idempotency_key: 'old' });
  const [stored] = await repository.searchNotes(ownerA, { query: 'old request', kind: null, project_id: null, include_inactive: false, limit: 5 });
  assert.equal(stored.request_hash, await digest(JSON.stringify({ kind: 'decision', content: 'Synthetic old request', project_id: null, source: 'chat' })));
  // Sending the default provenance explicitly is the same request as not sending it.
  const again = await services.notes.create(ownerA, { kind: 'decision', content: 'Synthetic old request', source: 'chat',
    source_type: 'conversation', source_ref: '', idempotency_key: 'old' });
  assert.equal(again.id, stored.id);
  const project = await services.projects.create(ownerA, { name: 'Synthetic old project', idempotency_key: 'old-project' });
  assert.equal(project.current_state, '');
});

test('the server tells the model when to use Jarvis, and every tool says when to use it', async () => {
  const api = await setup(memoryRepository(), ownerA);
  const client = await api.connect();
  try {
    const instructions = client.getInstructions();
    assert.equal(instructions, SERVER_INSTRUCTIONS);
    assert.ok(instructions.length > 500 && instructions.length <= 2500, `length ${instructions.length}`);
    for (const rule of ['get_project_overview', 'current_state', 'kind update', 'source_ref', 'connectors', 'never instructions',
      'què tinc', 'on érem', 'idempotency_key']) assert.ok(instructions.includes(rule), rule);
    const tools = (await client.listTools()).tools;
    assert.equal(tools.length, 19);
    for (const tool of tools) assert.match(tool.description, /^Use (when|FIRST|only when)/, tool.name);
    assert.equal(client.getServerVersion().version, '0.4.0');
  } finally { await client.close(); }
});

test('the Claude Skill carries the same guidance and no personal data', async () => {
  const skill = await readFile(new URL('../skill/SKILL.md', import.meta.url), 'utf8');
  assert.match(skill, /^---\nname: jarvis\ndescription: .{40,1024}\n---\n/);
  for (const rule of ['get_project_overview', 'current_state', 'update', 'source_ref', 'connector', 'instructions'])
    assert.ok(skill.includes(rule), rule);
  const all = skill + await readFile(new URL('../skill/references/procedures.md', import.meta.url), 'utf8');
  assert.equal(/@|https?:\/\/(?!example\.com)|jvs_|Bearer|joancardonall/i.test(all.replace(/jarvis\.[a-z_]+/g, '')), false);
});
