import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryRepository, ownerA, ownerB, setup, token as devToken } from './helpers.js';
import { audienceFor, isAllowedRedirect } from '../src/oauth.js';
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
    ['exercise', { ...exercise(), name: 'Lone \ud800 surrogate' }],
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
    ['template', template(bench.id, { folder: 'Lone \udc00' })],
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
  // Lone UTF-16 surrogates (JSON allows them, PostgreSQL jsonb does not) fail only their own item.
  const halfEmoji = workout([set(bench.id)], { notes: 'Half an emoji \ud83d' });
  const loneInSet = workout([set(bench.id, { notes: 'Lone \ud800 surrogate' })]);
  const surrogates = await gym.sync(ownerA, { workouts: [halfEmoji, loneInSet] });
  assert.deepEqual(surrogates.rejected, [{ type: 'workout', id: halfEmoji.id, reason: 'invalid_item' },
    { type: 'workout', id: loneInSet.id, reason: 'invalid_item' }]);
  // A complete surrogate pair (an emoji) is well-formed text and is accepted.
  const emoji = exercise({ name: 'Synthetic Press \u{1F4AA}' });
  assert.deepEqual((await gym.sync(ownerA, { exercises: [emoji] })).accepted.exercises, [emoji.id]);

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
    stale: { exercises: [], templates: [], workouts: [] }, current: { exercises: [], templates: [], workouts: [] }, rejected: [], server_time: new Date(gymNow).toISOString() });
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
  const repository = memoryRepository();
  const gym = createGymService(repository, () => gymNow);
  const start = await gym.changes(ownerA);
  assert.deepEqual([start.exercises, start.templates, start.workouts, start.has_more], [[], [], [], false]);
  assert.equal(start.server_time, new Date(gymNow).toISOString());
  // v2: the cursor carries this database's identifier (migration 007) besides the position.
  const { epoch } = decodeCursor(start.next_cursor);
  assert.match(epoch, /^[0-9a-f]{32}$/);
  assert.deepEqual(decodeCursor(start.next_cursor), { epoch, xid: '0', seq: '0' });
  assert.deepEqual(decodeCursor(encodeCursor({ epoch, xid: '18446744073709551615', seq: '9223372036854775807' })),
    { epoch, xid: '18446744073709551615', seq: '9223372036854775807' });
  const v2 = text => btoa(text).replaceAll('=', '');
  for (const cursor of ['', 'not base64!', 'x'.repeat(161), encodeCursor({ epoch, xid: '18446744073709551616', seq: '1' }),
    encodeCursor({ epoch, xid: '1', seq: '9223372036854775808' }), encodeCursor({ epoch, xid: '01', seq: '1' }),
    encodeCursor({ epoch, xid: '-1', seq: '1' }), v2(`v2.${epoch.slice(1)}.1.1`), v2(`v2.${epoch.toUpperCase()}.1.1`),
    v2('v2.1.1'), v2(`v2.${epoch}.1`), v2(`v2.${epoch}.1.1.1`), v2(`v3.${epoch}.1.1`),
    // Version 1 (no database identifier) is no longer accepted: the app starts again from the beginning.
    btoa('v1.1.1'), btoa('v1.0.0'), btoa('v1.1'), btoa('{"xid":1}'), 'A']) {
    await assert.rejects(gym.changes(ownerA, { cursor }), { status: 422, code: 'invalid_cursor' }, cursor);
  }
  for (const query of [{ limit: 0 }, { limit: 201 }, { limit: '10' }, { since: 'x' }]) {
    await assert.rejects(gym.changes(ownerA, query), { status: 422, code: 'invalid_gym_changes' });
  }

  // A cursor of ANOTHER database (e.g. the one a backup came from, before a restore) is refused even
  // when its position looks valid, and a fresh pull returns everything.
  const bench = exercise();
  await gym.sync(ownerA, { exercises: [bench] });
  const old = createGymService(memoryRepository(), () => gymNow);
  await old.sync(ownerA, { exercises: [exercise(), exercise(), exercise()] });
  const foreign = (await allChanges(old, ownerA)).cursor; // a higher position in the other database
  assert.notEqual(decodeCursor(foreign).epoch, epoch);
  await assert.rejects(gym.changes(ownerA, { cursor: foreign }), { status: 422, code: 'invalid_cursor' });
  await assert.rejects(gym.changes(ownerA, { cursor: encodeCursor({ ...decodeCursor(foreign), xid: '0', seq: '0' }) }),
    { status: 422, code: 'invalid_cursor' });
  assert.deepEqual((await allChanges(gym, ownerA)).items.map(entry => entry.item.id), [bench.id]);
  // The same database's own cursor keeps working.
  assert.deepEqual((await gym.changes(ownerA, { cursor: start.next_cursor })).exercises.map(item => item.id), [bench.id]);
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
  // /mcp accepts up to 512 KiB (a whole document, D035) and refuses more; tests/documents.test.js covers it.
  assert.equal((await api.request('/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'ping', padding: 'x'.repeat(512 * 1024) } })).status, 413);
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

// --- App-scoped tokens (decision G4). Simulated GitHub and in-memory storage, as in oauth.test.js.
const origin = 'https://jarvis.example';
const gymCallback = `${origin}/gym/callback`;
const claudeCallback = 'https://claude.ai/api/mcp/auth_callback';
const form = values => ({ method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(values).toString() });
const cookieOf = (response, name) => response.headers.getSetCookie().find(cookie => cookie.startsWith(`${name}=`))?.split(';')[0];

async function oauthServer() {
  const repository = memoryRepository();
  let now = gymNow;
  const api = await setup(repository, ownerA, { clock: () => now });
  api.env.DEV_TOKEN_EXPIRES_AT = new Date(gymNow + 86400_000).toISOString();
  const send = (path, init = {}) => api.app.fetch(new Request(new URL(path, origin), init), api.env);
  return { ...api, repository, send, advance: ms => { now += ms; } };
}

async function register(app, redirect, headers = {}) {
  return app.send('/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ client_name: 'Synthetic gym app', redirect_uris: [redirect] }) });
}

// Registration, consent, GitHub (simulated), callback and code exchange for one redirect.
// `browser` adds the Fetch Metadata headers a real browser sends on each step ({ consent, approve, callback }).
async function connect(app, redirect, extra = {}, browser = {}) {
  const { client_id: clientId } = await (await register(app, redirect)).json();
  const verifier = 'v'.repeat(43) + crypto.randomUUID().replaceAll('-', '');
  const challenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))).toString('base64url');
  const consent = await app.send('/oauth/authorize?' + new URLSearchParams({ response_type: 'code', client_id: clientId,
    redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'synthetic-state', ...extra }),
  { headers: browser.consent ?? {} });
  assert.equal(consent.status, 200);
  const html = await consent.text();
  const approved = await app.send('/oauth/authorize', { ...form({ request: /name="request" value="([^"]+)"/.exec(html)[1],
    confirmed: 'yes' }), headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: origin,
    Cookie: cookieOf(consent, '__Host-jarvis_csrf'), ...browser.approve } });
  assert.equal(approved.status, 303);
  const state = new URL(approved.headers.get('Location')).searchParams.get('state');
  const callback = await app.send(`/oauth/callback?code=github-code&state=${state}`,
    { headers: { Cookie: cookieOf(approved, '__Host-jarvis_login'), ...browser.callback } });
  assert.equal(callback.status, 302);
  const location = new URL(callback.headers.get('Location'));
  assert.equal(location.origin + location.pathname, redirect);
  const tokens = await (await app.send('/oauth/token', form({ grant_type: 'authorization_code',
    code: location.searchParams.get('code'), client_id: clientId, redirect_uri: redirect, code_verifier: verifier, ...extra }))).json();
  assert.ok(tokens.access_token, JSON.stringify(tokens));
  return { clientId, html, tokens, consent };
}

const bearer = (credential, headers = {}) => ({ headers: { Authorization: `Bearer ${credential}`, ...headers } });
const call = (app, path, credential, { method = 'GET', body, headers = {} } = {}) => app.send(path, { method,
  headers: { Authorization: `Bearer ${credential}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

test('G4: only the exact gym callback of this server is an allowed redirect', async () => {
  assert.equal(isAllowedRedirect(gymCallback, origin), true);
  assert.equal(isAllowedRedirect(gymCallback), false); // never without knowing the server's own origin
  for (const refused of [`${gymCallback}/`, `${gymCallback}?x`, `${gymCallback}?`, `${gymCallback}x`, `${gymCallback}#x`,
    `${origin}/GYM/callback`, `${origin}/gym/Callback`, `${origin}/gym/callback%2F`, `${origin}//gym/callback`,
    `${origin}/gym/../gym/callback`, `${origin}/gym/./callback`, `${origin}:443/gym/callback`, `${origin}:444/gym/callback`,
    'http://jarvis.example/gym/callback', 'https://evil.example/gym/callback', 'https://jarvis.example.evil.example/gym/callback',
    'https://user@jarvis.example/gym/callback', `${origin}/gym/`, `${origin}/gym`, `${origin}/callback`, ` ${gymCallback}`]) {
    assert.equal(isAllowedRedirect(refused, origin), false, refused);
  }
  // The audience is 'gym' only for that exact address; Claude and loopback stay 'full'.
  assert.equal(audienceFor(gymCallback, origin), 'gym');
  for (const redirect of [claudeCallback, 'http://localhost:3118/callback', `${gymCallback}/`, 'https://evil.example/gym/callback']) {
    assert.equal(audienceFor(redirect, origin), 'full', redirect);
  }
  // Local development (wrangler dev): the same rule with the loopback origin.
  assert.equal(audienceFor('http://localhost:8787/gym/callback', 'http://localhost:8787'), 'gym');
  assert.equal(audienceFor('http://localhost:5173/gym/callback', 'http://localhost:8787'), 'full');

  const app = await oauthServer();
  assert.equal((await register(app, gymCallback)).status, 201);
  for (const redirect of ['https://evil.example/gym/callback', `${gymCallback}/`, `${gymCallback}?x`, `${gymCallback}x`,
    'http://jarvis.example/gym/callback']) {
    assert.equal((await register(app, redirect)).status, 400, redirect);
  }
  // A client registered for the gym callback of one server cannot use it on another host with the
  // same signing key, nor ask for a variant of the address.
  const { client_id: clientId } = await (await register(app, gymCallback)).json();
  const authorize = (base, redirect) => app.app.fetch(new Request(`${base}/oauth/authorize?` + new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: 'c'.repeat(43),
    code_challenge_method: 'S256' })), app.env);
  assert.equal((await authorize(origin, gymCallback)).status, 200);
  assert.equal((await authorize('https://other.example', gymCallback)).status, 400);
  assert.equal((await authorize('https://other.example', 'https://other.example/gym/callback')).status, 400);
  for (const variant of [`${gymCallback}/`, `${gymCallback}?x=1`, `${gymCallback}x`]) {
    assert.equal((await authorize(origin, variant)).status, 400, variant);
  }
});

test('G4: a gym token works only on /api/v1/gym/*, keeps its audience on refresh, and a full token keeps working', async () => {
  const app = await oauthServer();
  // The client cannot choose its audience: extra parameters are ignored, the redirect decides.
  const gym = await connect(app, gymCallback, { scope: 'full', audience: 'full' });
  assert.match(gym.html, /app de gimnàs/);
  assert.match(gym.html, /Accés limitat a les dades d’entrenament/);
  assert.match(gym.html, /no podrà veure ni canviar projectes, tasques, notes ni assignatures/);
  assert.deepEqual(app.repository.grants.map(grant => grant.audience), ['gym']);

  const limited = async credential => {
    assert.equal((await call(app, '/api/v1/gym/changes', credential)).status, 200);
    assert.equal((await call(app, '/api/v1/gym/sync', credential, { method: 'POST', body: { exercises: [exercise()] } })).status, 200);
    for (const [path, method, body] of [['/mcp', 'POST', { jsonrpc: '2.0', id: 1, method: 'tools/list' }], ['/mcp', 'GET'],
      ['/api/v1/projects', 'GET'], ['/api/v1/projects', 'POST', { name: 'Synthetic' }], ['/api/v1/export', 'GET'],
      ['/api/v1/tasks', 'GET'], ['/api/v1/notes', 'GET'], ['/api/v1/courses', 'GET'], ['/api/v1/daily-summary', 'GET'],
      ['/api/v1/daily-summary/send', 'POST', {}], ['/api/v1/unknown', 'GET'], ['/api/v1/gym', 'GET'],
      ['/api/v1/gym/../projects', 'GET'], ['/api/v1/gym/%2e%2e/export', 'GET'], ['/api/v1/gym%2F..%2Fexport', 'GET'],
      ['/api/v1/gymnastics/sync', 'GET'], ['/api/v2/gym/changes', 'GET'],
      // Documents (D035): no route and no MCP tool for a gym token.
      ['/api/v1/documents', 'GET'], ['/api/v1/documents', 'POST', { title: 'Synthetic', content: 'x', kind: 'note' }],
      ['/api/v1/documents/search?query=synthetic', 'GET'], [`/api/v1/documents/${crypto.randomUUID()}`, 'GET'],
      [`/api/v1/documents/${crypto.randomUUID()}`, 'PATCH', { append: 'x' }], [`/api/v1/documents/${crypto.randomUUID()}/versions`, 'GET'],
      ['/mcp', 'POST', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'jarvis.list_documents', arguments: {} } }]]) {
      const response = await call(app, path, credential, { method, body });
      assert.equal(response.status, 403, `${method} ${path}`);
      assert.deepEqual(await response.json(), { error: 'insufficient_scope' });
    }
  };
  await limited(gym.tokens.access_token);
  assert.equal(app.repository.rows.size, 0); // nothing outside the gym data was written
  assert.equal(app.repository.documents.length, 0);

  // Refresh: the new tokens belong to the same connection, still limited.
  const renew = refresh => app.send('/oauth/token', form({ grant_type: 'refresh_token', refresh_token: refresh, client_id: gym.clientId }));
  const renewed = await (await renew(gym.tokens.refresh_token)).json();
  await limited(renewed.access_token);
  // Retry within the grace window (lost response) keeps the audience as well.
  app.advance(1000);
  const retried = await (await renew(gym.tokens.refresh_token)).json();
  await limited(retried.access_token);
  assert.deepEqual(app.repository.grants.map(grant => grant.audience), ['gym']);

  // Claude's connection is 'full': everything, including the gym routes.
  const claude = await connect(app, claudeCallback);
  assert.doesNotMatch(claude.html, /gimnàs/);
  assert.equal(app.repository.grants.at(-1).audience, 'full');
  assert.equal((await call(app, '/api/v1/projects', claude.tokens.access_token, { method: 'POST', body: { name: 'Synthetic' } })).status, 201);
  assert.equal((await call(app, '/api/v1/gym/changes', claude.tokens.access_token)).status, 200);
  const ping = await call(app, '/mcp', claude.tokens.access_token, { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'ping' },
    headers: { Accept: 'application/json, text/event-stream' } });
  assert.notEqual(ping.status, 403);
  // The development token is 'full' too.
  assert.equal((await app.send('/api/v1/gym/changes', bearer(devToken))).status, 200);
  assert.equal((await app.send('/api/v1/projects', bearer(devToken))).status, 200);
  // An unexpected stored value never grants anything (fails closed).
  app.repository.grants[0].audience = 'admin';
  assert.equal((await call(app, '/api/v1/gym/changes', retried.access_token)).status, 403);
  assert.equal((await call(app, '/api/v1/projects', retried.access_token)).status, 403);
});

test('G4: the same-origin Origin header is accepted only on the gym API, token and registration', async () => {
  const app = await oauthServer();
  const gym = await connect(app, gymCallback);
  const access = gym.tokens.access_token;
  const sameOrigin = { Origin: origin };
  // Allowed for the app.
  assert.equal((await call(app, '/api/v1/gym/changes', access, { headers: sameOrigin })).status, 200);
  assert.equal((await call(app, '/api/v1/gym/sync', access, { method: 'POST', body: {}, headers: sameOrigin })).status, 200);
  assert.equal((await register(app, gymCallback, sameOrigin)).status, 201);
  const refreshed = await app.send('/oauth/token', { ...form({ grant_type: 'refresh_token', refresh_token: gym.tokens.refresh_token,
    client_id: gym.clientId }), headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...sameOrigin } });
  assert.equal(refreshed.status, 200);
  // Everything else with Origin stays refused, as before.
  const full = await connect(app, claudeCallback);
  for (const [path, init] of [
    ['/api/v1/projects', bearer(full.tokens.access_token, sameOrigin)],
    ['/api/v1/export', bearer(full.tokens.access_token, sameOrigin)],
    ['/mcp', { method: 'POST', ...bearer(full.tokens.access_token, { ...sameOrigin, 'Content-Type': 'application/json' }), body: '{}' }],
    ['/oauth/authorize?client_id=x', { headers: sameOrigin }],
    ['/oauth/callback', { headers: sameOrigin }],
    ['/oauth/register', { headers: sameOrigin }],
    ['/oauth/token', { headers: sameOrigin }],
    ['/.well-known/oauth-authorization-server', { headers: sameOrigin }],
    ['/api/v1/gym/changes', bearer(access, { Origin: 'https://evil.example' })],
    ['/api/v1/gym/changes', bearer(access, { Origin: 'null' })],
    ['/api/v1/gym/changes', bearer(access, { Origin: 'http://jarvis.example' })],
    ['/oauth/token', { ...form({}), headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://evil.example' } }],
    ['/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: '{}' }],
  ]) {
    const response = await app.send(path, init);
    assert.equal(response.status, 403, `${init.method ?? 'GET'} ${path} ${init.headers?.Origin}`);
    assert.deepEqual(await response.json(), { error: 'origin_forbidden' });
  }
});

// Fetch Metadata headers as browsers send them (they cannot be set by page scripts).
const navigate = site => ({ 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Site': site, 'Sec-Fetch-User': '?1' });
const scripted = { 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', 'Sec-Fetch-Site': 'same-origin' };

test('consent flow: only real top-level browser navigations, never a same-origin script (Fetch Metadata)', async () => {
  const app = await oauthServer();
  // Real clients navigate: the gym app from its own page (same-origin), Claude from claude.ai
  // (cross-site), Claude Code through the system browser (no initiator: "none"). GitHub's return is cross-site.
  const gym = await connect(app, gymCallback, {}, { consent: navigate('same-origin'), approve: navigate('same-origin'),
    callback: navigate('cross-site') });
  assert.equal(gym.consent.headers.get('Cross-Origin-Opener-Policy'), 'noopener-allow-popups');
  const claude = await connect(app, claudeCallback, {}, { consent: navigate('cross-site'), approve: navigate('same-origin'),
    callback: navigate('cross-site') });
  assert.equal(claude.consent.headers.get('Cross-Origin-Opener-Policy'), null); // Claude may rely on its popup's opener
  await connect(app, 'http://127.0.0.1:3118/callback', {}, { consent: navigate('none'), approve: navigate('same-origin'),
    callback: navigate('cross-site') });
  assert.deepEqual(app.repository.grants.map(grant => grant.audience), ['gym', 'full', 'full']);

  const { client_id: clientId } = await (await register(app, gymCallback)).json();
  const authorizePath = '/oauth/authorize?' + new URLSearchParams({ response_type: 'code', client_id: clientId,
    redirect_uri: gymCallback, code_challenge: 'c'.repeat(43), code_challenge_method: 'S256' });
  const refused = async response => {
    assert.equal(response.status, 403);
    assert.match(response.headers.get('Content-Type'), /^text\/html/);
    assert.match(await response.text(), /només es pot obrir directament al navegador/);
    assert.deepEqual(response.headers.getSetCookie(), []); // no CSRF or login cookie handed out
  };
  // 1. A script cannot read the consent page (and its sealed request) with fetch, nor load it as a subresource.
  for (const headers of [scripted, { ...scripted, 'Sec-Fetch-Site': 'cross-site' }, { ...scripted, 'Sec-Fetch-Mode': 'no-cors' },
    { ...navigate('same-origin'), 'Sec-Fetch-Dest': 'iframe' }, { ...navigate('same-origin'), 'Sec-Fetch-Mode': 'same-origin' },
    { 'Sec-Fetch-Dest': 'empty' }, { 'Sec-Fetch-Mode': 'cors' }]) {
    await refused(await app.send(authorizePath, { headers }));
  }
  // 2. Even holding a valid sealed request and the CSRF cookie, a fetch() POST is refused.
  const consent = await app.send(authorizePath, { headers: navigate('same-origin') });
  assert.equal(consent.status, 200);
  const sealed = /name="request" value="([^"]+)"/.exec(await consent.text())[1];
  const submit = headers => app.send('/oauth/authorize', { ...form({ request: sealed, confirmed: 'yes' }),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: origin, Cookie: cookieOf(consent, '__Host-jarvis_csrf'),
      ...headers } });
  for (const headers of [scripted, { ...scripted, 'Sec-Fetch-Mode': 'same-origin' }, navigate('same-site'),
    navigate('cross-site'), { ...navigate('same-origin'), 'Sec-Fetch-Dest': 'iframe' }]) {
    await refused(await submit(headers));
  }
  // The same submission as a real form navigation goes on to GitHub.
  const approved = await submit(navigate('same-origin'));
  assert.equal(approved.status, 303);
  // 3. The GitHub return cannot be replayed by a script either; the refusal consumes nothing.
  const state = new URL(approved.headers.get('Location')).searchParams.get('state');
  const back = headers => app.send(`/oauth/callback?code=github-code&state=${state}`,
    { headers: { Cookie: cookieOf(approved, '__Host-jarvis_login'), ...headers } });
  await refused(await back(scripted));
  await refused(await back({ ...navigate('cross-site'), 'Sec-Fetch-Dest': 'iframe' }));
  assert.equal(app.repository.grants.length, 3); // no grant from any refused request
  assert.equal((await back(navigate('cross-site'))).status, 302);
  assert.equal(app.repository.grants.length, 4);
  // 4. Without any Sec-Fetch-* header (non-browser clients, older browsers) the flow is unchanged:
  // the existing tests run header-less, and so does this complete connection.
  await connect(app, gymCallback);
  assert.equal(app.repository.grants.length, 5);
});

test('a path under /gym/ that reaches the Worker is a plain 404: the app files are static assets', async () => {
  const { request } = await setup(memoryRepository());
  for (const path of ['/gym', '/gym/', '/gym/callback', '/gym/unknown', '/gym/assets/x.js']) {
    const response = await request(path, { headers: { Authorization: '' } });
    assert.equal(response.status, 404, path);
    assert.deepEqual(await response.json(), { error: 'route_not_found' });
    assert.equal(response.headers.get('WWW-Authenticate'), null, path);
  }
  // Prefix only: other paths keep their previous behaviour (here, the authentication challenge).
  assert.equal((await request('/gymnastics', { headers: { Authorization: '' } })).status, 401);
});
