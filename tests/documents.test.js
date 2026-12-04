import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, memoryRepository, ownerA, ownerB, token } from './helpers.js';
import { createServices } from '../src/services.js';

// Documents (D035, docs/DOCUMENTS.md) with in-memory storage: these tests prove Jarvis' rules.
// The same storage scenario runs against real PostgreSQL in tests/postgres.test.js and tests/ops.test.js.
const call = async (client, name, args = {}) => {
  const result = await client.callTool({ name: `jarvis.${name}`, arguments: args });
  return result.isError ? { error: result.content[0].text } : result.structuredContent;
};
const services = (repository = memoryRepository(), now = Date.parse('2030-06-01T09:00:00Z')) => {
  let time = now;
  const built = createServices(repository, () => time);
  built.advance = ms => { time += ms; };
  return built;
};
const rejects = (promise, code, label) => assert.rejects(promise, { code }, label);

test('create, list and read: validation of every field', async () => {
  const { documents, projects, courses } = services();
  const project = await projects.create(ownerA, { name: 'Synthetic project' });
  const course = await courses.create(ownerA, { name: 'Synthetic course' });
  const valid = { title: 'Qui soc', content: 'Synthetic profile', kind: 'profile' };
  for (const input of [{}, { ...valid, title: '' }, { ...valid, title: '   ' }, { ...valid, title: 'Two\nlines' },
    { ...valid, title: 'Carriage\rreturn' }, { ...valid, title: 'Tab\there' }, { ...valid, title: 'Del\u007f' },
    { ...valid, title: 'C1\u0085next line' }, { ...valid, title: 'Line\u2028separator' }, { ...valid, title: 'Para\u2029graph' },
    { ...valid, title: 'Bidi \u202Eevil' }, { ...valid, title: 'Isolate \u2066x\u2069' }, { ...valid, title: '😀'.repeat(201) },
    { ...valid, title: 'x'.repeat(201) }, { ...valid, content: undefined },
    { ...valid, content: 'x'.repeat(100001) }, { ...valid, content: '😀'.repeat(100001) }, { ...valid, content: 'NUL\u0000' },
    { ...valid, content: 'Lone \ud800' }, { ...valid, kind: 'diary' }, { ...valid, kind: undefined },
    { ...valid, tags: ['CV'] }, { ...valid, tags: ['with space'] }, { ...valid, tags: [''] }, { ...valid, tags: ['x'.repeat(41)] },
    { ...valid, tags: ['àccent'] }, { ...valid, tags: ['a', 'a'] }, { ...valid, tags: Array.from({ length: 11 }, (_, i) => `t${i}`) },
    { ...valid, tags: 'cv' }, { ...valid, project_id: project.id }, { ...valid, course_id: course.id },
    { ...valid, kind: 'reference', project_id: project.id, course_id: course.id }, { ...valid, project_id: 'not-a-uuid' },
    { ...valid, owner_id: ownerB }, { ...valid, version: 3 }, { ...valid, status: 'archived' }, { ...valid, idempotency_key: '' }]) {
    await rejects(documents.create(ownerA, input), 'invalid_document', JSON.stringify(input).slice(0, 80));
  }
  // Limits are characters (code points): 200 emoji make a valid title (400 UTF-16 units in JavaScript)
  // and 100,000 emoji are accepted as text, like PostgreSQL's char_length.
  assert.equal((await documents.create(ownerA, { ...valid, title: '😀'.repeat(200) })).title, '😀'.repeat(200));
  const emoji = await documents.create(ownerA, { ...valid, content: '😀'.repeat(100000), tags: Array.from({ length: 10 }, (_, i) => `t-${i}`) });
  assert.equal(emoji.chars, 100000);
  const empty = await documents.create(ownerA, { title: 'Empty note', content: '', kind: 'note' });
  assert.deepEqual([empty.chars, empty.version, empty.status, empty.tags], [0, 1, 'active', []]);
  assert.deepEqual(Object.keys(empty), ['id', 'kind', 'title', 'tags', 'project_id', 'course_id', 'status', 'version', 'chars',
    'created_at', 'updated_at', 'content_updated_at']);

  for (const input of [{ status: 'deleted' }, { kind: 'diary' }, { tag: 'UPPER' }, { limit: 0 }, { limit: 201 },
    { project_id: 'x' }, { other: true }]) {
    await rejects(documents.list(ownerA, input), 'invalid_document_filter', JSON.stringify(input));
  }
  for (const input of [{}, { document_id: 'x' }, { document_id: emoji.id, max_chars: 0 }, { document_id: emoji.id, max_chars: 50001 },
    { document_id: emoji.id, offset: -1 }, { document_id: emoji.id, offset: 100001 }, { document_id: emoji.id, version: 0 },
    { document_id: emoji.id, offset: 1.5 }, { document_id: emoji.id, extra: 1 }]) {
    await rejects(documents.get(ownerA, input), 'invalid_document_id', JSON.stringify(input));
  }
  for (const input of [{}, { query: '' }, { query: '!!! ???' }, { query: 'x'.repeat(101) }, { query: 'x', limit: 51 },
    { query: 'x', status: 'archived' }]) {
    await rejects(documents.search(ownerA, input), 'invalid_document_filter', JSON.stringify(input));
  }
  await rejects(documents.versions(ownerA, { document_id: 'x' }), 'invalid_document_id');
});

test('reading in slices: characters are code points, never half an emoji, with next_offset', async () => {
  const { documents } = services();
  // 3 + 1 + 3 + 1 + 3 = 11 characters, 13 UTF-16 units.
  const doc = await documents.create(ownerA, { title: 'Emoji', content: 'abc😀def😀ghi', kind: 'note' });
  assert.equal(doc.chars, 11);
  const whole = await documents.get(ownerA, { document_id: doc.id });
  assert.deepEqual([whole.content, whole.total_chars, whole.offset, whole.next_offset, whole.version, whole.current_version],
    ['abc😀def😀ghi', 11, 0, null, 1, 1]);
  const first = await documents.get(ownerA, { document_id: doc.id, max_chars: 4 });
  assert.deepEqual([first.content, first.next_offset], ['abc😀', 4]);
  const second = await documents.get(ownerA, { document_id: doc.id, offset: first.next_offset, max_chars: 4 });
  assert.deepEqual([second.content, second.next_offset], ['def😀', 8]);
  const last = await documents.get(ownerA, { document_id: doc.id, offset: 8, max_chars: 4 });
  assert.deepEqual([last.content, last.next_offset], ['ghi', null]);
  assert.deepEqual([(await documents.get(ownerA, { document_id: doc.id, offset: 3, max_chars: 1 })).content], ['😀']);
  assert.equal((await documents.get(ownerA, { document_id: doc.id, offset: 50 })).content, '');
  // The default slice is 30,000 characters.
  const long = await documents.create(ownerA, { title: 'Long', content: 'x'.repeat(70000), kind: 'note' });
  const page = await documents.get(ownerA, { document_id: long.id });
  assert.deepEqual([page.content.length, page.next_offset, page.total_chars], [30000, 30000, 70000]);
  assert.equal((await documents.get(ownerA, { document_id: long.id, offset: 30000, max_chars: 50000 })).next_offset, null);
});

test('versions: replace, append, restore and title create versions; metadata does not; conflicts change nothing', async () => {
  const built = services();
  const { documents } = built;
  const doc = await documents.create(ownerA, { title: 'Experiència', content: 'First text', kind: 'profile', tags: ['cv'] });
  built.advance(1000);
  // Replacing needs the version the caller read.
  await rejects(documents.update(ownerA, { document_id: doc.id, content: 'No version' }), 'invalid_document_update');
  const replaced = await documents.update(ownerA, { document_id: doc.id, content: 'Second text', expected_version: 1 });
  assert.equal(replaced.version, 2);
  await rejects(documents.update(ownerA, { document_id: doc.id, content: 'Stale', expected_version: 1 }), 'document_version_conflict');
  await rejects(documents.update(ownerA, { document_id: doc.id, append: 'Stale', expected_version: 1 }), 'document_version_conflict');
  assert.equal((await documents.get(ownerA, { document_id: doc.id })).content, 'Second text');
  built.advance(1000);
  assert.equal((await documents.update(ownerA, { document_id: doc.id, append: 'More', expected_version: 2 })).version, 3);
  assert.equal((await documents.get(ownerA, { document_id: doc.id })).content, 'Second text\n\nMore');
  assert.equal((await documents.update(ownerA, { document_id: doc.id, title: 'Experiència i habilitats' })).version, 4);
  // Metadata only: no new version.
  const tagged = await documents.update(ownerA, { document_id: doc.id, tags: ['cv', 'skills'], status: 'archived' });
  assert.deepEqual([tagged.version, tagged.tags, tagged.status], [4, ['cv', 'skills'], 'archived']);
  await documents.update(ownerA, { document_id: doc.id, status: 'active' });
  // An old version is read with `version`; restoring it is a new version.
  const old = await documents.get(ownerA, { document_id: doc.id, version: 1 });
  assert.deepEqual([old.version, old.current_version, old.title, old.content, old.total_chars, old.saved_at],
    [1, 4, 'Experiència', 'First text', 10, '2030-06-01T09:00:00.000Z']);
  assert.equal((await documents.get(ownerA, { document_id: doc.id, version: 4 })).title, 'Experiència i habilitats');
  await rejects(documents.get(ownerA, { document_id: doc.id, version: 5 }), 'document_not_found');
  const restored = await documents.update(ownerA, { document_id: doc.id, restore_version: 1, expected_version: 4 });
  assert.equal(restored.version, 5);
  assert.deepEqual([(await documents.get(ownerA, { document_id: doc.id })).content, restored.title], ['First text', 'Experiència']);
  await rejects(documents.update(ownerA, { document_id: doc.id, restore_version: 9 }), 'document_not_found');
  const history = await documents.versions(ownerA, { document_id: doc.id });
  assert.deepEqual([history.current_version, history.truncated], [5, false]);
  assert.deepEqual(history.versions.map(row => [row.version, row.title, row.chars]), [[4, 'Experiència i habilitats', 17],
    [3, 'Experiència', 17], [2, 'Experiència', 11], [1, 'Experiència', 10]]);
  assert.deepEqual(Object.keys(history.versions[0]), ['version', 'title', 'chars', 'saved_at']);
  assert.equal((await documents.versions(ownerA, { document_id: doc.id, limit: 2 })).truncated, true);

  // Exclusive and invalid combinations, and the 100,000-character limit after append.
  for (const input of [{}, { expected_version: 5 }, { content: 'a', append: 'b', expected_version: 5 }, { append: 'a', restore_version: 1 },
    { content: 'a', restore_version: 1, expected_version: 5 }, { append: '   ' }, { append: '' }, { title: 'a\nb' },
    { project_id: crypto.randomUUID(), course_id: crypto.randomUUID() }, { kind: 'profile', project_id: crypto.randomUUID() },
    { status: 'deleted' }, { tags: ['A'] }, { version: 2 }, { owner_id: ownerB }, { expected_version: 0, title: 'x' }]) {
    await rejects(documents.update(ownerA, { document_id: doc.id, ...input }), 'invalid_document_update', JSON.stringify(input));
  }
  const full = await documents.create(ownerA, { title: 'Full', content: 'x'.repeat(99999), kind: 'note' });
  await rejects(documents.update(ownerA, { document_id: full.id, append: 'y' }), 'invalid_document_update');
  assert.equal((await documents.get(ownerA, { document_id: full.id, max_chars: 1 })).version, 1);
  await rejects(documents.update(ownerA, { document_id: crypto.randomUUID(), title: 'Missing' }), 'document_not_found');
});

test('links and owner isolation: another owner sees, finds and changes nothing', async () => {
  const repository = memoryRepository();
  const { documents, projects, courses } = services(repository);
  const project = await projects.create(ownerA, { name: 'Synthetic A project' });
  const course = await courses.create(ownerA, { name: 'Synthetic A course' });
  const theirProject = await projects.create(ownerB, { name: 'Synthetic B project' });
  const doc = await documents.create(ownerA, { title: 'Fitxa', content: 'Synthetic secret bicicleta', kind: 'reference',
    project_id: project.id, tags: ['plan'] });
  await rejects(documents.create(ownerB, { title: 'x', content: 'x', kind: 'reference', project_id: project.id }), 'project_not_found');
  await rejects(documents.create(ownerB, { title: 'x', content: 'x', kind: 'reference', course_id: course.id }), 'course_not_found');
  await rejects(documents.update(ownerA, { document_id: doc.id, project_id: theirProject.id }), 'project_not_found');
  await rejects(documents.update(ownerA, { document_id: doc.id, course_id: crypto.randomUUID() }), 'course_not_found');
  // Moving to a course unlinks the project; a profile cannot keep a link.
  const moved = await documents.update(ownerA, { document_id: doc.id, course_id: course.id });
  assert.deepEqual([moved.project_id, moved.course_id], [null, course.id]);
  await rejects(documents.update(ownerA, { document_id: doc.id, kind: 'profile' }), 'invalid_document_update');
  await documents.update(ownerA, { document_id: doc.id, project_id: project.id });

  assert.deepEqual((await documents.list(ownerB)).documents, []);
  assert.deepEqual((await documents.list(ownerB, { project_id: project.id })).documents, []);
  assert.deepEqual((await documents.search(ownerB, { query: 'bicicleta' })).documents, []);
  await rejects(documents.get(ownerB, { document_id: doc.id }), 'document_not_found');
  await rejects(documents.versions(ownerB, { document_id: doc.id }), 'document_not_found');
  for (const change of [{ title: 'Stolen' }, { append: 'Stolen' }, { status: 'archived' }, { content: 'Stolen', expected_version: 1 }]) {
    await rejects(documents.update(ownerB, { document_id: doc.id, ...change }), 'document_not_found', JSON.stringify(change));
  }
  assert.equal((await documents.get(ownerA, { document_id: doc.id })).content, 'Synthetic secret bicicleta');
  assert.equal(repository.versions.length, 0);
});

test('idempotent creation, filters and search that never returns the whole text', async () => {
  const built = services();
  const { documents, projects } = built;
  const project = await projects.create(ownerA, { name: 'Synthetic project' });
  const input = { title: 'Qui soc', content: 'Synthetic profile', kind: 'profile', idempotency_key: 'profile-1' };
  const first = await documents.create(ownerA, input);
  assert.equal((await documents.create(ownerA, input)).id, first.id);
  await rejects(documents.create(ownerA, { ...input, content: 'Different' }), 'idempotency_conflict');
  assert.notEqual((await documents.create(ownerB, input)).id, first.id);
  built.advance(1000);
  const sheet = await documents.create(ownerA, { title: 'Fitxa del projecte', kind: 'reference', project_id: project.id, tags: ['plan'],
    content: `${'lorem ipsum '.repeat(3000)}Pràctiques a Barcelona ${'dolor '.repeat(3000)}` });
  assert.deepEqual((await documents.list(ownerA)).documents.map(row => row.id), [sheet.id, first.id]);
  assert.deepEqual((await documents.list(ownerA, { kind: 'profile' })).documents.map(row => row.id), [first.id]);
  assert.deepEqual((await documents.list(ownerA, { tag: 'plan' })).documents.map(row => row.id), [sheet.id]);
  assert.deepEqual((await documents.list(ownerA, { project_id: project.id })).documents.map(row => row.id), [sheet.id]);
  assert.deepEqual((await documents.list(ownerA, { limit: 1 })).truncated, true);
  assert.equal(JSON.stringify(await documents.list(ownerA)).includes('lorem'), false);

  const found = await documents.search(ownerA, { query: 'pràctiques BARCELONA' });
  assert.deepEqual(found.documents.map(row => row.id), [sheet.id]);
  assert.ok(Array.from(found.documents[0].snippet).length <= 300);
  assert.match(found.documents[0].snippet, /Pràctiques a Barcelona/);
  assert.equal('content' in found.documents[0], false);
  assert.deepEqual((await documents.search(ownerA, { query: 'pràctiques madrid' })).documents, []);
  assert.deepEqual((await documents.search(ownerA, { query: 'soc', kind: 'profile' })).documents.map(row => row.id), [first.id]);
  for (const query of ['a & b', '"quoted" -x or y', "x'); DROP TABLE documents; --", 'x:*']) {
    assert.deepEqual((await documents.search(ownerA, { query })).documents, [], query);
  }
  await documents.update(ownerA, { document_id: sheet.id, status: 'archived' });
  assert.deepEqual((await documents.search(ownerA, { query: 'barcelona' })).documents, []);
  assert.deepEqual((await documents.list(ownerA, { status: 'archived' })).documents.map(row => row.id), [sheet.id]);
});

test('project and course overviews list active documents (metadata, up to 50); the export lists all, without text', async () => {
  const built = services();
  const { documents, projects, courses } = built;
  const project = await projects.create(ownerA, { name: 'Synthetic project' });
  const course = await courses.create(ownerA, { name: 'Synthetic course' });
  const sheet = await documents.create(ownerA, { title: 'Fitxa', content: 'Synthetic hidden text', kind: 'reference', project_id: project.id });
  const old = await documents.create(ownerA, { title: 'Old plan', content: 'Synthetic old', kind: 'note', project_id: project.id });
  await documents.update(ownerA, { document_id: old.id, status: 'archived' });
  const syllabus = await documents.create(ownerA, { title: 'Pla docent', content: 'Synthetic syllabus', kind: 'reference', course_id: course.id });
  const overview = await built.overview(ownerA, { project_id: project.id });
  assert.deepEqual(overview.documents.map(row => row.id), [sheet.id]);
  assert.equal(overview.documents[0].chars, 21);
  assert.equal(JSON.stringify(overview).includes('hidden'), false);
  assert.equal(overview.truncated, false);
  const courseOverview = await courses.overview(ownerA, { course_id: course.id });
  assert.deepEqual(courseOverview.documents.map(row => row.id), [syllabus.id]);
  assert.equal(JSON.stringify(courseOverview).includes('Synthetic syllabus'), false);
  for (let index = 0; index < 50; index += 1) {
    await documents.create(ownerA, { title: `Doc ${index}`, content: '', kind: 'note', project_id: project.id });
  }
  const full = await built.overview(ownerA, { project_id: project.id });
  assert.deepEqual([full.documents.length, full.truncated], [50, true]);

  const exported = await built.exportData(ownerA);
  assert.equal(exported.documents.length, 53);
  assert.ok(exported.documents.some(row => row.id === old.id && row.status === 'archived'));
  assert.equal(exported.documents.some(row => 'content' in row), false);
  assert.equal(JSON.stringify(exported).includes('Synthetic hidden text'), false);
  assert.deepEqual((await built.exportData(ownerB)).documents, []);
});

test('MCP and HTTP: same results, 100,000 characters fit, larger bodies get 413, other routes keep 16 KiB', async () => {
  const repository = memoryRepository();
  const api = await setup(repository);
  const client = await api.connect();
  const content = 'Synthetic paragraph 😀 with words. '.repeat(2941) + 'end';
  assert.ok(Array.from(content).length <= 100000 && Array.from(content).length > 99000);
  try {
    // Through MCP: create a 100,000-character document and read it back whole in two slices.
    const created = await call(client, 'create_document', { title: 'Synthetic long', content, kind: 'note', tags: ['long'],
      idempotency_key: 'long-1' });
    assert.equal(created.error, undefined);
    assert.equal(created.chars, Array.from(content).length);
    const one = await call(client, 'get_document', { document_id: created.id, max_chars: 50000 });
    const two = await call(client, 'get_document', { document_id: created.id, offset: one.next_offset, max_chars: 50000 });
    assert.equal(one.content + two.content, content);
    assert.equal(two.next_offset, null);
    // Through HTTP: the same document, the same answer.
    const viaHttp = await (await api.request(`/api/v1/documents/${created.id}?max_chars=50000`)).json();
    assert.deepEqual(viaHttp, one);
    const replay = await api.request('/api/v1/documents', { body: { title: 'Synthetic long', content, kind: 'note', tags: ['long'] },
      headers: { 'Idempotency-Key': 'long-1' } });
    assert.deepEqual([replay.status, (await replay.json()).id], [201, created.id]);
    const posted = await api.request('/api/v1/documents', { body: { title: 'Synthetic HTTP', content, kind: 'note' } });
    assert.equal(posted.status, 201);
    const httpDoc = await posted.json();
    assert.deepEqual(await call(client, 'list_documents', { tag: 'long' }), (await (await api.request('/api/v1/documents?tag=long')).json()));
    const replaced = await api.request(`/api/v1/documents/${httpDoc.id}`, { method: 'PATCH', body: { content: content.slice(0, -3), expected_version: 1 } });
    assert.equal((await replaced.json()).version, 2);
    const conflict = await api.request(`/api/v1/documents/${httpDoc.id}`, { method: 'PATCH', body: { content: 'x', expected_version: 1 } });
    assert.deepEqual([conflict.status, await conflict.json()], [409, { error: 'document_version_conflict' }]);
    assert.equal((await call(client, 'update_document', { document_id: httpDoc.id, content: 'x', expected_version: 1 })).error,
      'document_version_conflict');
    const versions = await (await api.request(`/api/v1/documents/${httpDoc.id}/versions`)).json();
    assert.deepEqual(versions, await call(client, 'list_document_versions', { document_id: httpDoc.id }));
    assert.deepEqual(versions.versions.map(row => row.version), [1]);
    const searched = await (await api.request('/api/v1/documents/search?query=synthetic%20paragraph&limit=5')).json();
    assert.deepEqual(searched, await call(client, 'search_documents', { query: 'synthetic paragraph', limit: 5 }));
    assert.ok(searched.documents.every(row => Array.from(row.snippet).length <= 300));
    assert.equal((await api.request(`/api/v1/documents/${httpDoc.id}?version=1&offset=100000&max_chars=1`)).status, 200);
    assert.equal((await api.request('/api/v1/documents/not-a-uuid')).status, 422);
    assert.equal((await api.request(`/api/v1/documents/${crypto.randomUUID()}`)).status, 404);
    assert.equal((await api.request('/api/v1/documents', { body: { title: 'x', content: 'x', kind: 'note' },
      headers: { 'Idempotency-Key': '' } })).status, 422);
    assert.equal((await api.request('/api/v1/documents', { body: { title: 'x', content: 'x', kind: 'note', idempotency_key: 'body' } })).status, 422);
    assert.equal((await api.request(`/api/v1/documents/${httpDoc.id}`, { method: 'DELETE' })).status, 404);
    assert.equal((await api.request('/api/v1/documents/search')).status, 422);

    // A client that escapes every non-ASCII character as \uXXXX (6 bytes each) still fits a valid
    // 100,000-character document in the 1 MiB limit.
    const escaped = 'é'.repeat(100000);
    const raw = JSON.stringify({ title: 'Synthetic escaped', content: escaped, kind: 'note' })
      .replace(/[\u0080-\uffff]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
    assert.ok(raw.length > 512 * 1024 && raw.length < 1024 * 1024 && /^[\x00-\x7f]*$/.test(raw), `${raw.length}`);
    const sent = await api.app.fetch(new Request('http://localhost/api/v1/documents', { method: 'POST', body: raw,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }), api.env);
    assert.equal(sent.status, 201);
    assert.equal((await sent.json()).chars, 100000);

    // Over 1 MiB: refused with 413 on the documents routes and on /mcp, before parsing.
    const oversized = 'x'.repeat(1024 * 1024);
    const tooBig = await api.request('/api/v1/documents', { body: { title: 'x', content: oversized, kind: 'note' } });
    assert.deepEqual([tooBig.status, await tooBig.json()], [413, { error: 'request_too_large' }]);
    assert.equal((await api.request(`/api/v1/documents/${httpDoc.id}`, { method: 'PATCH', body: { append: oversized } })).status, 413);
    assert.equal((await api.request('/mcp', { body: { jsonrpc: '2.0', id: 9, method: 'tools/call',
      params: { name: 'jarvis.create_document', arguments: { title: 'x', content: oversized, kind: 'note' } } },
    headers: { Accept: 'application/json, text/event-stream' } })).status, 413);
    // Every other route keeps its 16 KiB limit.
    const padding = 'x'.repeat(17 * 1024);
    assert.equal((await api.request('/api/v1/notes', { body: { kind: 'note', content: padding } })).status, 413);
    assert.equal((await api.request('/api/v1/projects', { body: { name: 'x', description: padding } })).status, 413);
    assert.equal((await api.request('/oauth/register', { body: { redirect_uris: [], padding } })).status, 413);
    // Without a valid token an oversized body is answered 401, not 413: authentication comes first
    // and the body is never read.
    for (const path of ['/mcp', '/api/v1/documents']) {
      for (const headers of [{}, { Authorization: 'Bearer jvs_wrong' }]) {
        const anonymous = await api.app.fetch(new Request(`http://localhost${path}`, { method: 'POST',
          body: JSON.stringify({ padding: oversized }), headers: { 'Content-Type': 'application/json', ...headers } }), api.env);
        assert.equal(anonymous.status, 401, `${path} ${JSON.stringify(headers)}`);
      }
    }
    assert.equal(repository.documents.length, 3);
  } finally { await client.close(); }
});

test('growth limits: documents per owner and stored versions per document; metadata still changes', async () => {
  const repository = memoryRepository();
  const { documents } = services(repository);
  const { DOCUMENT_OWNER_LIMIT, DOCUMENT_VERSION_LIMIT } = await import('../src/documents.js');
  assert.deepEqual([DOCUMENT_OWNER_LIMIT, DOCUMENT_VERSION_LIMIT], [1000, 500]);
  const keyed = await documents.create(ownerA, { title: 'Keyed', content: 'x', kind: 'note', idempotency_key: 'keyed-1' });
  const archived = await documents.create(ownerA, { title: 'Archived', content: 'x', kind: 'note' });
  await documents.update(ownerA, { document_id: archived.id, status: 'archived' });
  for (let index = 2; index < DOCUMENT_OWNER_LIMIT; index += 1) {
    await documents.create(ownerA, { title: `Synthetic ${index}`, content: '', kind: 'note' });
  }
  // Archived documents count too; the limit is per owner; a replay still returns the first row.
  await rejects(documents.create(ownerA, { title: 'One too many', content: '', kind: 'note' }), 'document_limit_reached');
  assert.equal(repository.documents.filter(row => row.owner_id === ownerA).length, DOCUMENT_OWNER_LIMIT);
  assert.equal((await documents.create(ownerA, { title: 'Keyed', content: 'x', kind: 'note', idempotency_key: 'keyed-1' })).id, keyed.id);
  assert.ok(await documents.create(ownerB, { title: 'Other owner', content: '', kind: 'note' }));
  // A missing project is still reported as such at the limit.
  await rejects(documents.create(ownerA, { title: 'x', content: '', kind: 'note', project_id: crypto.randomUUID() }), 'project_not_found');

  // Versions: a change of text or title is refused once 500 versions are stored; tags, status,
  // kind and links still change, and the refused change leaves the text as it was.
  const doc = await documents.create(ownerB, { title: 'Growing', content: '', kind: 'note' });
  for (let index = 0; index < DOCUMENT_VERSION_LIMIT; index += 1) await documents.update(ownerB, { document_id: doc.id, append: `p${index}` });
  assert.equal((await documents.versions(ownerB, { document_id: doc.id, limit: 1 })).current_version, DOCUMENT_VERSION_LIMIT + 1);
  for (const change of [{ append: 'more' }, { title: 'New title' }, { content: 'new', expected_version: DOCUMENT_VERSION_LIMIT + 1 },
    { restore_version: 1 }]) {
    await rejects(documents.update(ownerB, { document_id: doc.id, ...change }), 'document_version_limit', JSON.stringify(change));
  }
  const tagged = await documents.update(ownerB, { document_id: doc.id, tags: ['full'], status: 'archived' });
  assert.deepEqual([tagged.version, tagged.tags, tagged.status], [DOCUMENT_VERSION_LIMIT + 1, ['full'], 'archived']);
  // Sending the same title is no change of text, so it is not refused either.
  assert.equal((await documents.update(ownerB, { document_id: doc.id, title: 'Growing' })).version, DOCUMENT_VERSION_LIMIT + 1);
  // A conflict is still reported as a conflict.
  await rejects(documents.update(ownerB, { document_id: doc.id, content: 'x', expected_version: 1 }), 'document_version_conflict');
});

test('restore of a version created while waiting is retried once; an old version never reads the current text', async () => {
  const repository = memoryRepository();
  const { documents } = services(repository);
  const doc = await documents.create(ownerA, { title: 'Raced', content: 'First', kind: 'note' });
  await documents.update(ownerA, { document_id: doc.id, append: 'Second' });
  // The first statement does not see version 1 (as when PostgreSQL's snapshot predates it).
  const calls = [];
  const original = repository.updateDocument;
  repository.updateDocument = async (...args) => {
    calls.push(args[2]);
    return calls.length === 1 ? undefined : original(...args);
  };
  const restored = await documents.update(ownerA, { document_id: doc.id, restore_version: 1 });
  assert.deepEqual([calls.length, restored.version], [2, 3]);
  assert.equal((await documents.get(ownerA, { document_id: doc.id })).content, 'First');
  // Only once: a statement that keeps changing nothing ends in 422, never in a loop.
  calls.length = 0;
  repository.updateDocument = async (...args) => { calls.push(args[2]); return undefined; };
  await rejects(documents.update(ownerA, { document_id: doc.id, restore_version: 1 }), 'invalid_document_update');
  assert.equal(calls.length, 2);
  // Other refusals are never retried.
  calls.length = 0;
  await rejects(documents.update(ownerA, { document_id: doc.id, append: 'x' }), 'invalid_document_update');
  assert.equal(calls.length, 1);
  repository.updateDocument = original;

  // Reading an old version asks the current row for metadata only (no slice of the current text).
  const reads = [];
  const getDocument = repository.getDocument;
  repository.getDocument = async (owner, id, slice) => { reads.push(slice.max_chars); return getDocument(owner, id, slice); };
  const old = await documents.get(ownerA, { document_id: doc.id, version: 1 });
  assert.deepEqual([old.content, old.current_version, reads], ['First', 3, [0]]);
  reads.length = 0;
  const same = await documents.get(ownerA, { document_id: doc.id, version: 3, max_chars: 2 });
  assert.deepEqual([same.content, same.version, same.next_offset], ['Fi', 3, 2]);
  reads.length = 0;
  await documents.get(ownerA, { document_id: doc.id });
  assert.deepEqual(reads, [30000]);
});

test('the idempotency fingerprint ignores the order of the tags', async () => {
  const { documents } = services();
  const input = { title: 'Tagged', content: 'x', kind: 'note', idempotency_key: 'tags-1' };
  const first = await documents.create(ownerA, { ...input, tags: ['b-tag', 'a-tag'] });
  assert.equal((await documents.create(ownerA, { ...input, tags: ['a-tag', 'b-tag'] })).id, first.id);
  await rejects(documents.create(ownerA, { ...input, tags: ['a-tag'] }), 'idempotency_conflict');
});
