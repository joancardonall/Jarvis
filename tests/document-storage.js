import assert from 'node:assert/strict';

const at = (day, hour = 12) => new Date(Date.UTC(2030, 5, day, hour));
const hash = letter => letter.repeat(64);
const time = value => new Date(value).getTime();
const ids = rows => rows.map(row => row.id).sort();

// One storage scenario for documents (D035), executed against the in-memory simulator, against
// real PostgreSQL and with the runtime role, so the simulator cannot drift from the SQL.
// `createProject(owner, name)` hides how each storage inserts a project. Returns what later checks need.
export async function exerciseDocumentStorage(storage, createProject, owner, stranger) {
  const project = await createProject(owner, 'Synthetic document project');
  const foreignProject = await createProject(stranger, 'Synthetic foreign project');
  const course = await storage.createCourse({ id: crypto.randomUUID(), owner_id: owner, name: 'Synthetic document course',
    code: '', term: '', notes: '', idempotency_key: null, request_hash: hash('a') }, at(1));
  const foreignCourse = await storage.createCourse({ id: crypto.randomUUID(), owner_id: stranger, name: 'Synthetic foreign course',
    code: '', term: '', notes: '', idempotency_key: null, request_hash: hash('a') }, at(1));
  const document = (fields, key = null) => ({ id: crypto.randomUUID(), owner_id: owner, project_id: null, course_id: null,
    kind: 'note', title: 'Synthetic', content: '', tags: [], idempotency_key: key, request_hash: hash('a'), ...fields });

  // Creating: metadata only comes back (never the text); characters are code points.
  const profile = await storage.createDocument(document({ kind: 'profile', title: 'Qui soc', tags: ['cv', 'about-me'],
    content: 'Synthetic profile 😀 with bicicleta and Pràctiques' }, 'profile-1'), at(2));
  assert.deepEqual([profile.version, profile.status, profile.chars, profile.tags], [1, 'active', 49, ['cv', 'about-me']]);
  assert.equal('content' in profile, false);
  assert.equal(time(profile.content_updated_at), time(at(2)));
  // A replay of the key returns the first row and changes nothing; another owner has its own keys.
  const replay = await storage.createDocument(document({ title: 'Other', request_hash: hash('b') }, 'profile-1'), at(3));
  assert.deepEqual([replay.id, replay.request_hash, replay.title], [profile.id, hash('a'), 'Qui soc']);
  const theirs = await storage.createDocument(document({ owner_id: stranger, title: 'Stranger document',
    content: 'Synthetic stranger bicicleta' }, 'profile-1'), at(3));
  assert.notEqual(theirs.id, profile.id);
  // Links: only to a project or course of the same owner; the project records activity.
  assert.equal(await storage.createDocument(document({ project_id: foreignProject.id }), at(3)), undefined);
  assert.equal(await storage.createDocument(document({ course_id: foreignCourse.id }), at(3)), undefined);
  assert.equal(await storage.createDocument(document({ project_id: crypto.randomUUID() }), at(3)), undefined);
  const sheet = await storage.createDocument(document({ kind: 'reference', title: 'Fitxa del projecte', project_id: project.id,
    tags: ['plan'], content: 'Synthetic reference sheet' }), at(4));
  assert.equal(sheet.project_id, project.id);
  assert.equal(time((await storage.get(owner, project.id)).last_activity_at), time(at(4)));
  const syllabus = await storage.createDocument(document({ kind: 'reference', title: 'Pla docent', course_id: course.id,
    content: '' }), at(5));
  assert.deepEqual([syllabus.course_id, syllabus.chars], [course.id, 0]);

  // Listing: owner, status, filters; newest change first; metadata only.
  const list = filters => storage.listDocuments(owner, { project_id: null, course_id: null, kind: null, tag: null,
    status: 'active', limit: 10, ...filters });
  assert.deepEqual((await list({})).map(row => row.id), [syllabus.id, sheet.id, profile.id]);
  assert.equal((await list({})).some(row => 'content' in row), false);
  assert.deepEqual(ids(await list({ kind: 'profile' })), [profile.id]);
  assert.deepEqual(ids(await list({ tag: 'cv' })), [profile.id]);
  assert.deepEqual(await list({ tag: 'c' }), []);
  assert.deepEqual(ids(await list({ project_id: project.id })), [sheet.id]);
  assert.deepEqual(ids(await list({ course_id: course.id })), [syllabus.id]);
  assert.equal((await list({ limit: 1 })).length, 1);
  assert.deepEqual(ids(await storage.listDocuments(stranger, { project_id: null, course_id: null, kind: null, tag: null,
    status: 'active', limit: 10 })), [theirs.id]);

  // Reading slices: offset and length in code points, never half an emoji.
  const read = (id, offset = 0, max_chars = 100, who = owner) => storage.getDocument(who, id, { offset, max_chars });
  assert.deepEqual([(await read(profile.id, 18, 3)).content_slice, (await read(profile.id)).total_chars], ['😀 w', 49]);
  assert.equal((await read(profile.id, 19, 1)).content_slice, ' ');
  assert.equal((await read(profile.id, 49, 10)).content_slice, '');
  assert.equal((await read(profile.id, 0, 0)).content_slice, '');
  assert.equal(await read(profile.id, 0, 10, stranger), undefined);

  // Replacing with the expected version saves the old version in the same operation.
  const update = (id, changes, expected = null, when = at(6), who = owner) => storage.updateDocument(who, id, changes, expected, when);
  let changed = await update(sheet.id, { content: 'Synthetic sheet, second text' }, 1, at(6));
  assert.deepEqual([changed.version, changed.chars, time(changed.content_updated_at)], [2, 28, time(at(6))]);
  // A stale expected version changes nothing at all.
  assert.equal(await update(sheet.id, { content: 'Stale text' }, 1, at(7)), undefined);
  assert.equal((await read(sheet.id)).content_slice, 'Synthetic sheet, second text');
  // Append adds after a blank line; on an empty document it is the whole text.
  changed = await update(sheet.id, { append: 'Appended part' }, null, at(8));
  assert.deepEqual([changed.version, (await read(sheet.id)).content_slice], [3, 'Synthetic sheet, second text\n\nAppended part']);
  changed = await update(syllabus.id, { append: 'First words' }, null, at(8));
  assert.deepEqual([changed.version, (await read(syllabus.id)).content_slice], [2, 'First words']);
  // A title change is a new version too.
  changed = await update(sheet.id, { title: 'Fitxa del projecte v2' }, 3, at(9));
  assert.equal(changed.version, 4);
  // Tags, status, kind and links change the row but never create a version.
  changed = await update(sheet.id, { tags: ['plan', 'urgent'], status: 'archived' }, null, at(10));
  assert.deepEqual([changed.version, changed.tags, changed.status, time(changed.content_updated_at)],
    [4, ['plan', 'urgent'], 'archived', time(at(9))]);
  changed = await update(sheet.id, { status: 'active', kind: 'note' }, 4, at(11));
  assert.deepEqual([changed.version, changed.kind, time(changed.updated_at)], [4, 'note', time(at(11))]);
  // Sending the same text again is no change: no version.
  assert.equal((await update(sheet.id, { title: 'Fitxa del projecte v2' }, null, at(11))).version, 4);

  // History: one row per replaced version, with the date that version was saved.
  const history = await storage.listDocumentVersions(owner, sheet.id, 10);
  assert.deepEqual(history.map(row => [row.version, row.title, row.chars]), [[3, 'Fitxa del projecte', 43],
    [2, 'Fitxa del projecte', 28], [1, 'Fitxa del projecte', 25]]);
  assert.deepEqual(history.map(row => time(row.created_at)), [time(at(8)), time(at(6)), time(at(4))]);
  assert.equal((await storage.listDocumentVersions(owner, sheet.id, 1)).length, 1);
  assert.deepEqual(await storage.listDocumentVersions(stranger, sheet.id, 10), []);
  const first = await storage.getDocumentVersion(owner, sheet.id, 1, { offset: 10, max_chars: 5 });
  assert.deepEqual([first.title, first.content_slice, first.total_chars], ['Fitxa del projecte', 'refer', 25]);
  assert.equal(await storage.getDocumentVersion(stranger, sheet.id, 1, { offset: 0, max_chars: 5 }), undefined);
  assert.equal(await storage.getDocumentVersion(owner, sheet.id, 4, { offset: 0, max_chars: 5 }), undefined);

  // Restoring brings an old title and text back as a NEW version; history is never rewritten.
  changed = await update(sheet.id, { restore_version: 1 }, 4, at(12));
  assert.equal(changed.version, 5);
  assert.deepEqual([(await read(sheet.id)).title, (await read(sheet.id)).content_slice], ['Fitxa del projecte', 'Synthetic reference sheet']);
  assert.equal((await storage.listDocumentVersions(owner, sheet.id, 10)).length, 4);
  assert.equal((await storage.getDocumentVersion(owner, sheet.id, 4, { offset: 0, max_chars: 100 })).title, 'Fitxa del projecte v2');
  assert.equal(await update(sheet.id, { restore_version: 99 }, null, at(12)), undefined);

  // Links on update: moving to a course unlinks the project; foreign links and a linked profile are refused.
  changed = await update(sheet.id, { course_id: course.id }, null, at(13));
  assert.deepEqual([changed.project_id, changed.course_id, changed.version], [null, course.id, 5]);
  changed = await update(sheet.id, { project_id: project.id }, null, at(13));
  assert.deepEqual([changed.project_id, changed.course_id], [project.id, null]);
  assert.equal(await update(sheet.id, { project_id: foreignProject.id }, null, at(13)), undefined);
  assert.equal(await update(sheet.id, { course_id: foreignCourse.id }, null, at(13)), undefined);
  assert.equal(await update(sheet.id, { kind: 'profile' }, null, at(13)), undefined);
  assert.equal(await update(profile.id, { project_id: project.id }, null, at(13)), undefined);
  changed = await update(sheet.id, { kind: 'profile', project_id: null }, null, at(13));
  assert.deepEqual([changed.kind, changed.project_id], ['profile', null]);
  await update(sheet.id, { kind: 'reference', project_id: project.id }, null, at(13));
  // Another owner can neither change nor reach the document; nothing changed.
  assert.equal(await update(sheet.id, { title: 'Stolen' }, null, at(14), stranger), undefined);
  assert.equal(await update(sheet.id, { append: 'Stolen' }, null, at(14), stranger), undefined);
  assert.equal((await read(sheet.id)).version, 5);

  // Never more than 100,000 characters: an append that would pass it changes nothing.
  const big = await storage.createDocument(document({ title: 'Big', content: 'x'.repeat(99990) }), at(15));
  assert.equal(await update(big.id, { append: 'y'.repeat(9) }, null, at(15)), undefined);
  assert.equal((await update(big.id, { append: 'y'.repeat(8) }, null, at(15))).chars, 100000);

  // Search: every word, in the title or the text, case-insensitive; active documents of the owner only.
  const search = (query, filters = {}, who = owner) => storage.searchDocuments(who, { query, project_id: null, course_id: null,
    kind: null, limit: 10, ...filters });
  assert.deepEqual(ids(await search('BICICLETA')), [profile.id]);
  assert.deepEqual(ids(await search('bicicleta pràctiques')), [profile.id]);
  assert.deepEqual(await search('bicicleta inexistent'), []);
  assert.deepEqual(ids(await search('qui soc')), [profile.id]); // words of the title
  assert.deepEqual(ids(await search('synthetic', { kind: 'profile' })), [profile.id]);
  assert.deepEqual(ids(await search('synthetic', { project_id: project.id })), [sheet.id]);
  assert.deepEqual(ids(await search('bicicleta', {}, stranger)), [theirs.id]);
  // The user's text is never query syntax: operators, quotes and punctuation are plain text, so
  // only its words count (all of them).
  for (const [hostile, expected] of [["bicicleta & !synthetic | profile:*", [profile.id]], ['((bicicleta', [profile.id]],
    ['"synthetic" -profile', [profile.id]], ["bicicleta'); DROP TABLE documents; --", []], ['bicicleta OR soc', []]]) {
    assert.deepEqual(ids(await search(hostile)), expected, hostile);
  }
  await update(profile.id, { status: 'archived' }, null, at(16));
  assert.deepEqual(await search('bicicleta'), []);
  await update(profile.id, { status: 'active' }, null, at(16));
  // A snippet is short, never the whole text.
  const long = await storage.createDocument(document({ title: 'Long synthetic', content: `${'lorem ipsum '.repeat(2000)}needle ${'dolor '.repeat(2000)}` }), at(17));
  const [found] = await search('needle');
  assert.equal(found.id, long.id);
  assert.ok(Array.from(found.snippet).length <= 300 && found.snippet.length > 0);
  assert.equal('content' in found, false);

  // Words inside paths, URLs, emails, dates and numbers with hyphens are found one by one, as are
  // the words joined by an apostrophe or a middle dot; the 'simple' search keeps accents (música is
  // not musica) and ignores case.
  const punct = await storage.createDocument(document({ title: 'Dades de prova', content: 'Fitxer src/documents.js, web ' +
    'https://jarvis.example.com/docs?x=1, correu prova.sintetica@example.com, data 2026-12-04, codi 93-555-01, ' +
    "l'entrenament al col·legi. MÚSICA i Cafè." }), at(17, 13));
  for (const query of ['documents', 'src/documents.js', 'jarvis', 'jarvis.example.com', 'sintetica', 'prova.sintetica@example.com',
    '12', '2026-12-04', '555', 'entrenament', "l'entrenament", 'col·legi', 'música', 'MÚSICA', 'Música', 'cafè', 'CAFÈ']) {
    assert.deepEqual(ids(await search(query)), [punct.id], query);
  }
  for (const query of ['musica', 'cafe', 'documentsjs', '20261204']) assert.deepEqual(await search(query), [], query);

  // Export: metadata of every document of the owner (archived included), oldest first, no text.
  await update(syllabus.id, { status: 'archived' }, null, at(18));
  const exported = await storage.exportDocuments(owner, 100);
  assert.deepEqual(exported.map(row => row.id), [profile.id, sheet.id, syllabus.id, big.id, long.id, punct.id]);
  assert.equal(exported.some(row => 'content' in row), false);
  assert.deepEqual((await storage.exportDocuments(stranger, 100)).map(row => row.id), [theirs.id]);
  return { profile, sheet, syllabus, project, course };
}
