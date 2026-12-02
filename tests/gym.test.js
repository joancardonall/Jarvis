import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryRepository, ownerA, ownerB, setup } from './helpers.js';
import { at, exercise, exerciseGymStorage, gymNow, set, template, workout, allChanges } from './gym-storage.js';
import { createGymService, decodeCursor, encodeCursor } from '../src/gym.js';

// Gym sync (docs/GYM_APP.md). Simulated storage and synthetic data only: these tests prove
// Jarvis' own rules, not PostgreSQL (see tests/postgres.test.js and tests/ops.test.js).

test('in-memory simulator follows the shared gym storage scenario', async () => {
  await exerciseGymStorage(memoryRepository(), ownerA, ownerB);
});

test('sync validation: each invalid item is rejected on its own; a malformed body fails as a whole', async () => {
  const repository = memoryRepository();
  const gym = createGymService(repository, () => gymNow);
  const bench = exercise();
  const good = workout([set(bench.id)]);
  const cases = [
    ['exercise', { ...exercise(), kind: 'cardio' }],
    ['exercise', { ...exercise(), muscle_group: 'neck' }],
    ['exercise', { ...exercise(), secondary_muscles: ['chest', 'chest'] }],
    ['exercise', { ...exercise(), secondary_muscles: ['wings'] }],
    ['exercise', { ...exercise(), name: '   ' }],
    ['exercise', { ...exercise(), name: 'x'.repeat(101) }],
    ['exercise', { ...exercise(), name: 'Nul\u0000name' }],
    ['exercise', { ...exercise(), rest_seconds: 3601 }],
    ['exercise', { ...exercise(), rest_seconds: 1.5 }],
    ['exercise', { ...exercise(), status: 'deleted' }],
    ['exercise', { ...exercise(), unexpected: true }],
    ['exercise', { ...exercise(), owner_id: ownerB }],
    ['exercise', { ...exercise(), updated_at: '2030-01-01T10:00:00+02:00' }],
    ['exercise', { ...exercise(), updated_at: '2030-02-30T10:00:00.000Z' }],
    ['exercise', { ...exercise(), updated_at: '2030-01-01T10:00:00.123456Z' }],
    ['exercise', { ...exercise(), updated_at: '1980-01-01T10:00:00.000Z' }],
    ['exercise', { ...exercise(), id: 'not-a-uuid' }],
    ['exercise', (() => { const { kind: _kind, ...missing } = exercise(); return missing; })()],
    ['template', template(bench.id, { exercises: [{ exercise_id: bench.id, sets: 0, rest_seconds: null }] })],
    ['template', template(bench.id, { exercises: Array(51).fill({ exercise_id: bench.id, sets: 3, rest_seconds: null }) })],
    ['template', template(bench.id, { folder: 'x'.repeat(101) })],
    ['template', template(bench.id, { exercises: [{ exercise_id: bench.id, sets: 3 }] })],
    ['workout', { ...good, id: crypto.randomUUID(), ended_at: at(1) }],
    ['workout', { ...good, id: crypto.randomUUID(), source: 'strong' }],
    ['workout', { ...good, id: crypto.randomUUID(), status: 'active' }],
    ['workout', { ...good, id: crypto.randomUUID(), notes: 'x'.repeat(2001) }],
    ['workout', { ...good, id: crypto.randomUUID(), external_id: '' }],
    ['workout', { ...good, id: crypto.randomUUID(), external_id: 'x'.repeat(201) }],
    ['workout', { ...good, id: crypto.randomUUID(), sets: Array.from({ length: 301 }, () => set(bench.id)) }],
    ['workout', (() => { const twice = set(bench.id); return { ...good, id: crypto.randomUUID(), sets: [twice, twice] }; })()],
    ...[{ kind: 'dropset' }, { weight_kg: 1000.5 }, { weight_kg: -501 }, { reps: -1 }, { reps: 2.5 }, { seconds: 86401 },
      { rpe: 7.3 }, { rpe: 0.5 }, { rpe: 10.5 }, { exercise_order: 1000 }, { set_number: -1 }, { notes: 'x'.repeat(1001) },
      { completed_at: 'yesterday' }, { extra: 1 }, { weight_kg: '80' }]
      .map(change => ['workout', { ...good, id: crypto.randomUUID(), sets: [{ ...set(bench.id), ...change }] }]),
  ];
  const body = { exercises: [bench], templates: [], workouts: [] };
  for (const [type, item] of cases) body[`${type}s`].push(item);
  body.workouts.push(good);
  const result = await gym.sync(ownerA, body);
  assert.deepEqual(result.accepted, { exercises: [bench.id], templates: [], workouts: [good.id] });
  assert.equal(result.rejected.length, cases.length);
  assert.ok(result.rejected.every(item => item.reason === 'invalid_item'));
  assert.deepEqual(result.rejected.map(item => item.type), cases.map(([type]) => type));
  assert.equal(result.rejected.find(item => item.id === null) !== undefined, true); // the invalid id is not echoed
  // Valid limits are accepted.
  const edge = exercise({ name: 'x'.repeat(100), secondary_muscles: [], rest_seconds: 3600, updated_at: '2030-01-01T10:00:00Z' });
  const heavy = workout([set(bench.id, { weight_kg: -500, rpe: 10, reps: 1000, seconds: 86400, exercise_order: 999, set_number: 0 })]);
  const full = await gym.sync(ownerA, { exercises: [edge], workouts: [heavy] });
  assert.deepEqual(full.accepted, { exercises: [edge.id], templates: [], workouts: [heavy.id] });
  // Upper-case ids are stored and answered in lower case, as PostgreSQL returns them.
  const upper = exercise({ id: crypto.randomUUID().toUpperCase() });
  assert.deepEqual((await gym.sync(ownerA, { exercises: [upper] })).accepted.exercises, [upper.id.toLowerCase()]);

  // A phone clock far in the future would win forever: refused.
  const future = exercise({ updated_at: new Date(gymNow + 2 * 86400_000).toISOString() });
  assert.deepEqual((await gym.sync(ownerA, { exercises: [future] })).rejected,
    [{ type: 'exercise', id: future.id, reason: 'future_updated_at' }]);

  // The body as a whole: wrong shape or over the per-request limits.
  for (const bad of [null, [], 'text', { exercises: {} }, { exercises: null }, { workout: [] }, { exercises: [], extra: [] },
    { exercises: Array(201).fill(bench) }, { templates: Array(101).fill({}) }, { workouts: Array(26).fill({}) }]) {
    await assert.rejects(gym.sync(ownerA, bad), { status: 422, code: 'invalid_gym_sync' }, JSON.stringify(bad)?.slice(0, 40));
  }
  assert.deepEqual(await gym.sync(ownerA, {}), { accepted: { exercises: [], templates: [], workouts: [] },
    stale: { exercises: [], templates: [], workouts: [] }, rejected: [], server_time: new Date(gymNow).toISOString() });
});

test('idempotency: the same batch twice changes nothing the second time', async () => {
  const repository = memoryRepository();
  const gym = createGymService(repository, () => gymNow);
  const bench = exercise();
  const push = template(bench.id);
  const session = workout([set(bench.id), set(bench.id, { set_number: 2 })], { template_id: push.id });
  const body = { exercises: [bench], templates: [push], workouts: [session] };
  const first = await gym.sync(ownerA, body);
  assert.deepEqual(first.accepted, { exercises: [bench.id], templates: [push.id], workouts: [session.id] });
  const snapshot = structuredClone(repository.gymRows);
  const { cursor } = await allChanges(gym, ownerA);
  const second = await gym.sync(ownerA, body);
  assert.deepEqual(second.accepted, { exercises: [], templates: [], workouts: [] });
  assert.deepEqual(second.stale, first.accepted);
  assert.deepEqual(repository.gymRows, snapshot);
  assert.deepEqual((await allChanges(gym, ownerA, 100, cursor)).items, []);
});

test('changes: opaque cursor, limits and invalid cursors', async () => {
  const gym = createGymService(memoryRepository(), () => gymNow);
  const start = await gym.changes(ownerA);
  assert.deepEqual([start.exercises, start.templates, start.workouts, start.has_more], [[], [], [], false]);
  assert.equal(start.server_time, new Date(gymNow).toISOString());
  assert.deepEqual(decodeCursor(start.next_cursor), { xid: '0', seq: '0' });
  assert.deepEqual(decodeCursor(encodeCursor({ xid: '18446744073709551615', seq: '9223372036854775807' })),
    { xid: '18446744073709551615', seq: '9223372036854775807' });
  for (const cursor of ['', 'not base64!', 'x'.repeat(81), encodeCursor({ xid: '18446744073709551616', seq: '1' }),
    encodeCursor({ xid: '1', seq: '9223372036854775808' }), encodeCursor({ xid: '01', seq: '1' }), encodeCursor({ xid: '-1', seq: '1' }),
    btoa('v2.1.1'), btoa('v1.1'), btoa('v1.1.1.1'), btoa('{"xid":1}'), 'A']) {
    await assert.rejects(gym.changes(ownerA, { cursor }), { status: 422, code: 'invalid_cursor' }, cursor);
  }
  for (const query of [{ limit: 0 }, { limit: 201 }, { limit: '10' }, { since: 'x' }]) {
    await assert.rejects(gym.changes(ownerA, query), { status: 422, code: 'invalid_gym_changes' });
  }
});

test('coach read methods validate their filters', async () => {
  const gym = createGymService(memoryRepository(), () => gymNow);
  for (const input of [{}, { from: at(2), to: at(1) }, { from: at(1), to: at(1) }, { from: '2030-01-01', to: at(2) },
    { from: at(1), to: at(2), limit: 201 }, { from: at(1), to: at(2), extra: true }, { from: at(1), to: at(2), status: 'x' }]) {
    await assert.rejects(gym.listWorkouts(ownerA, input), { status: 422, code: 'invalid_gym_filter' });
  }
  await assert.rejects(gym.exerciseHistory(ownerA, { exercise_id: 'x' }), { status: 422 });
  await assert.rejects(gym.listExercises(ownerA, { status: 'deleted' }), { status: 422 });
  assert.deepEqual(await gym.listExercises(ownerA), { exercises: [], truncated: false });
});

// The service clock is fixed in 2030 (after the synthetic instants); the fixed test token must
// still be valid at that time.
async function gymSetup(repository, owner = ownerA) {
  const api = await setup(repository, owner, { clock: () => gymNow });
  api.env.DEV_TOKEN_EXPIRES_AT = new Date(gymNow + 3600_000).toISOString();
  return api;
}

test('HTTP: sync and changes routes, body limits only raised for sync', async () => {
  const repository = memoryRepository();
  const api = await gymSetup(repository);
  const bench = exercise();
  const session = workout([set(bench.id)]);
  const response = await api.request('/api/v1/gym/sync', { body: { exercises: [bench], workouts: [session] } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual((await response.json()).accepted, { exercises: [bench.id], templates: [], workouts: [session.id] });
  const page = await (await api.request('/api/v1/gym/changes?limit=1')).json();
  assert.deepEqual([page.exercises.map(item => item.id), page.has_more], [[bench.id], true]);
  const next = await (await api.request(`/api/v1/gym/changes?limit=1&cursor=${page.next_cursor}`)).json();
  assert.deepEqual(next.workouts.map(item => item.id), [session.id]);
  assert.deepEqual(next.workouts[0].sets.map(item => item.id), [session.sets[0].id]);
  assert.equal(next.has_more, false);
  const invalid = await api.request('/api/v1/gym/changes?cursor=garbage!');
  assert.deepEqual([invalid.status, await invalid.json()], [422, { error: 'invalid_cursor' }]);
  assert.equal((await api.request('/api/v1/gym/changes?limit=abc')).status, 422);
  assert.deepEqual(await (await api.request('/api/v1/gym/sync', { body: [] })).json(), { error: 'invalid_gym_sync' });
  for (const [path, method] of [['/api/v1/gym/other', 'GET'], ['/api/v1/gym/sync', 'GET'], ['/api/v1/gym/changes', 'POST'],
    ['/api/v1/gym/sync/extra', 'POST'], ['/api/v1/gym', 'GET'], ['/api/v1/gym/', 'GET']]) {
    const reply = await api.request(path, { method, ...(method === 'POST' ? { body: {} } : {}) });
    assert.equal(reply.status, 404, `${method} ${path}`);
  }

  // A 20 KiB body is accepted on sync (a real import batch) and still refused everywhere else.
  const big = { exercises: Array.from({ length: 200 }, (_, index) => exercise({ name: `Synthetic ${index} ${'x'.repeat(60)}` })) };
  const size = new TextEncoder().encode(JSON.stringify(big)).byteLength;
  assert.ok(size > 20 * 1024 && size < 256 * 1024, String(size));
  const accepted = await api.request('/api/v1/gym/sync', { body: big });
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).accepted.exercises.length, 200);
  const padding = 'x'.repeat(20 * 1024);
  assert.equal((await api.request('/api/v1/projects', { body: { name: 'Synthetic', description: padding } })).status, 413);
  assert.equal((await api.request('/api/v1/tasks', { body: { title: padding } })).status, 413);
  assert.equal((await api.request('/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'ping', padding } })).status, 413);
  assert.equal((await api.request('/oauth/register', { body: { redirect_uris: [], padding } })).status, 413);
  // Over 256 KiB, sync refuses too, before parsing.
  const huge = await api.request('/api/v1/gym/sync', { body: { exercises: [], padding: 'x'.repeat(256 * 1024) } });
  assert.deepEqual([huge.status, await huge.json()], [413, { error: 'request_too_large' }]);
  assert.equal((await api.request('/api/v1/gym/sync', { method: 'POST', body: undefined,
    headers: { 'Content-Type': 'text/plain' } })).status, 415);
  // Owners are isolated through HTTP too.
  const other = await gymSetup(repository, ownerB);
  const foreign = await (await other.request('/api/v1/gym/changes')).json();
  assert.deepEqual([foreign.exercises, foreign.workouts], [[], []]);
});
