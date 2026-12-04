import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/index.js';
import { databaseUrl, runSafely } from './ops-config.js';

await runSafely(async () => {
  const env = parseEnv(await readFile('.dev.vars', 'utf8'));
  databaseUrl(env.DATABASE_URL, 'jarvis_dev');
  const { JARVIS_BEARER_TOKEN: token } = parseEnv(await readFile('.env.client', 'utf8'));
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const useWorker = process.argv.includes('--worker');
  const useRemote = process.argv.includes('--remote');
  const base = useRemote ? 'https://jarvis.jarvis-joancardonall.workers.dev'
    : useWorker ? 'http://127.0.0.1:8787' : 'http://localhost';
  const send = request => useWorker || useRemote ? fetch(request) : createApp().fetch(request, env);
  if (useRemote) {
    assert.equal((await send(new Request(`${base}/health`))).status, 200);
    assert.equal((await send(new Request(`${base}/mcp`))).status, 401);
    assert.equal((await send(new Request(`${base}/mcp`, {
      headers: { Authorization: 'Bearer invalid' },
    }))).status, 401);
    assert.equal((await send(new Request(`${base}/mcp`, {
      headers: { ...headers, Origin: 'https://untrusted.example' },
    }))).status, 403);
  }
  const response = await send(new Request(`${base}/api/v1/projects`, {
    method: 'POST', headers: { ...headers, 'Idempotency-Key': 'jarvis-neon-api-proof' },
    body: JSON.stringify({ name: 'Synthetic Neon API proof' }),
  }));
  assert.equal(response.status, 201);
  const first = await response.json();
  const client = new Client({ name: 'jarvis-neon-development-proof', version: '1.0.0' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers }, fetch: (url, options) => send(new Request(url, options)),
    }));
    assert.equal((await client.listTools()).tools.length, 32);
    assert.deepEqual((await client.callTool({ name: 'jarvis.get_project', arguments: { project_id: first.id } })).structuredContent, first);
    const result = await client.callTool({ name: 'jarvis.create_project', arguments: {
      name: 'Synthetic Neon MCP proof', idempotency_key: 'jarvis-neon-mcp-proof',
    } });
    assert.ok(!result.isError);
    const second = result.structuredContent;
    const fresh = await send(new Request(`${base}/api/v1/projects/${second.id}`, { headers }));
    assert.equal(fresh.status, 200);
    assert.deepEqual(await fresh.json(), second);

    // Tasks, notes, overview and summary through the real Neon HTTP driver. Stable idempotency
    // keys make this proof repeatable: running it again finds the same synthetic rows.
    const tool = async (name, args) => {
      const outcome = await client.callTool({ name: `jarvis.${name}`, arguments: args });
      assert.ok(!outcome.isError, `${name}: ${outcome.content?.[0]?.text}`);
      return outcome.structuredContent;
    };
    assert.ok((await tool('list_projects', { query: 'Synthetic Neon API proof' })).projects.some(project => project.id === first.id));
    const task = await tool('create_task', { title: 'Synthetic Neon task proof', project_id: first.id,
      due_date: '2030-01-15', idempotency_key: 'jarvis-neon-task-proof' });
    assert.equal(task.due_date, '2030-01-15');
    assert.equal((await tool('update_task', { task_id: task.id, priority: 'high', status: 'open' })).priority, 'high');
    const note = await tool('save_note', { kind: 'decision', content: 'Synthetic Neon note proof', project_id: first.id,
      source: 'verify-neon', idempotency_key: 'jarvis-neon-note-proof' });
    assert.ok((await tool('search_notes', { query: 'neon note proof' })).notes.some(found => found.id === note.id));
    const overview = await tool('get_project_overview', { project_id: first.id });
    assert.ok(overview.open_tasks.some(found => found.id === task.id));
    assert.ok(overview.notes.some(found => found.id === note.id));
    assert.ok((await tool('get_daily_summary', { date: '2030-01-15' })).due_today.some(found => found.id === task.id));
    assert.equal((await tool('update_project', { project_id: first.id, priority: 'normal' })).id, first.id);
    // University: course, group (saved twice: the second time updates), deliverable and export.
    const course = await tool('create_course', { name: 'Synthetic Neon course proof', code: 'SYN101',
      idempotency_key: 'jarvis-neon-course-proof' });
    await tool('save_course_group', { course_id: course.id, kind: 'seminar', label: 'S1', teacher: 'Synthetic teacher' });
    const group = await tool('save_course_group', { course_id: course.id, kind: 'seminar', label: 'S1', location: 'Room 1' });
    assert.equal(group.teacher, 'Synthetic teacher');
    const deliverable = await tool('create_task', { title: 'Synthetic Neon deliverable proof', course_id: course.id,
      due_date: '2030-01-16', idempotency_key: 'jarvis-neon-deliverable-proof' });
    const courses = await tool('list_courses', { query: 'SYN101' });
    assert.equal(courses.courses.find(found => found.id === course.id).groups.length, 1);
    assert.ok((await tool('get_course_overview', { course_id: course.id })).open_tasks.some(found => found.id === deliverable.id));
    assert.ok((await tool('export_data', {})).courses.some(found => found.id === course.id));
    // Working memory: current state, session log entry and provenance, read back through the overview.
    const state = 'Synthetic Neon state proof: verified. Next: nothing.';
    assert.equal((await tool('update_project', { project_id: first.id, current_state: state })).current_state, state);
    const entry = await tool('save_note', { kind: 'update', project_id: first.id, content: 'Synthetic Neon session proof',
      source_type: 'web', source_ref: 'https://example.com/synthetic-neon-proof', source_date: '2030-01-14',
      idempotency_key: 'jarvis-neon-update-proof' });
    assert.deepEqual([entry.source_type, entry.source_date], ['web', '2030-01-14']);
    const resumed = await tool('get_project_overview', { project_id: first.id });
    assert.equal(resumed.project.current_state, state);
    assert.ok(resumed.recent_updates.some(found => found.id === entry.id));
    assert.equal(resumed.notes.some(found => found.id === entry.id), false);
    assert.ok(client.getInstructions()?.includes('get_project_overview'));
    // Documents (D035): idempotent creation, slices, append with a saved version, search, history,
    // overview, and a 100,000-character document through the HTTP route (512 KiB body limit).
    const document = await tool('create_document', { title: 'Synthetic Neon document proof', kind: 'reference',
      content: 'Synthetic Neon document text 😀 for the proof.', project_id: first.id, tags: ['neon-proof'],
      idempotency_key: 'jarvis-neon-document-proof' });
    const before = await tool('get_document', { document_id: document.id, max_chars: 5 });
    assert.equal(before.content.length, 5);
    const appended = await tool('update_document', { document_id: document.id, append: 'Synthetic Neon append proof.',
      expected_version: before.version });
    assert.equal(appended.version, before.version + 1);
    assert.ok((await tool('list_document_versions', { document_id: document.id })).versions.some(found => found.version === before.version));
    assert.ok((await tool('list_documents', { tag: 'neon-proof' })).documents.some(found => found.id === document.id));
    const searched = await tool('search_documents', { query: 'synthetic neon document proof' });
    assert.ok(searched.documents.some(found => found.id === document.id && found.snippet.length <= 300));
    assert.ok((await tool('get_project_overview', { project_id: first.id })).documents.some(found => found.id === document.id));
    const longText = 'Synthetic long line for the Neon proof. '.repeat(2500);
    const long = await send(new Request(`${base}/api/v1/documents`, { method: 'POST',
      headers: { ...headers, 'Idempotency-Key': 'jarvis-neon-long-document-proof' },
      body: JSON.stringify({ title: 'Synthetic Neon long document proof', kind: 'note', content: longText }) }));
    assert.equal(long.status, 201);
    const longDocument = await long.json();
    assert.equal(longDocument.chars, 100000);
    const head = await tool('get_document', { document_id: longDocument.id, max_chars: 50000 });
    const tail = await tool('get_document', { document_id: longDocument.id, offset: head.next_offset, max_chars: 50000 });
    assert.equal(head.content + tail.content, longText);
    await tool('update_document', { document_id: longDocument.id, status: 'archived' });
    const listed = await send(new Request(`${base}/api/v1/tasks?project_id=${first.id}`, { headers }));
    assert.equal(listed.status, 200);
    assert.ok((await listed.json()).tasks.some(found => found.id === task.id));
  } finally { await client.close(); }
  console.log(useRemote
    ? 'Remote HTTPS, authentication, Origin, MCP discovery, API/MCP cross-read and Neon persistence verified. Synthetic data only.'
    : useWorker
    ? 'API/MCP cross-read and real Neon persistence verified through local workerd HTTP. No public Worker.'
    : 'API/MCP cross-read, fresh app instance and real Neon persistence verified from Node. No public Worker.');
});
