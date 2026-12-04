import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { request } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { token, ownerA, oauthEnv } from './helpers.js';
import { digest } from '../src/projects.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

// The Worker publishes the built gym app as static assets (wrangler.jsonc); wrangler refuses to start without it.
const GYM_DIST = new URL('../apps/gym/dist/', import.meta.url);
if (!existsSync(new URL('gym/index.html', GYM_DIST)) || !existsSync(new URL('_headers', GYM_DIST))) {
  throw new Error('tests/worker.test.js needs the built gym app: run "npm run gym:install" once and then "npm run gym:build".');
}
const GYM_CSP = /^\s+Content-Security-Policy: (.+)$/m.exec(readFileSync(new URL('_headers', GYM_DIST), 'utf8'))[1];

// A top-level browser navigation (Fetch Metadata headers as a browser sends them). node:http adds no
// Sec-Fetch-* header of its own, unlike fetch(); `plain` sends none at all (non-browser client).
function navigate(address, headers = {}, { plain = false } = {}) {
  const browser = plain ? {} : { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', Accept: 'text/html' };
  return new Promise((resolve, reject) => {
    request(address, { headers: { ...browser, ...headers } }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body }));
    }).on('error', reject).end();
  });
}

test('workerd runtime: health, auth and official MCP discovery over real HTTP', { timeout: 30000 }, async () => {
  const base = 'http://127.0.0.1:18787';
  const worker = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--local', '--ip', '127.0.0.1', '--port', '18787',
    '--var', `DEV_TOKEN_SHA256:${await digest(token)}`, '--var', `DEV_OWNER_ID:${ownerA}`,
    '--var', `DEV_TOKEN_EXPIRES_AT:${new Date(Date.now() + 3600000).toISOString()}`,
    '--var', 'DATABASE_URL:postgresql://synthetic:synthetic@127.0.0.1:1/jarvis_test',
    ...Object.entries(oauthEnv).flatMap(([name, value]) => ['--var', `${name}:${value}`])], {
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  worker.stdout.on('data', chunk => { output += chunk; });
  worker.stderr.on('data', chunk => { output += chunk; });
  try {
    let ready = false;
    for (let attempt = 0; attempt < 80; attempt++) {
      if (worker.exitCode !== null) throw new Error(`Worker exited: ${output}`);
      try { ready = (await fetch(`${base}/health`)).ok; }
      catch { /* process still starting */ }
      if (ready) break;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    assert.ok(ready, output);
    const denied = await fetch(`${base}/mcp`);
    assert.equal(denied.status, 401);
    assert.match(denied.headers.get('WWW-Authenticate'), /resource_metadata="http:\/\/127\.0\.0\.1:18787\/\.well-known\/oauth-protected-resource"/);
    // OAuth cryptography (HMAC, SHA-256, random values) running inside the real Workers runtime.
    assert.equal((await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json()).resource, `${base}/mcp`);
    assert.equal((await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json()).token_endpoint, `${base}/oauth/token`);
    const registration = await fetch(`${base}/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'Runtime test', redirect_uris: ['http://localhost:3118/callback'] }) });
    assert.equal(registration.status, 201);
    const { client_id: clientId } = await registration.json();
    const consentPath = '/oauth/authorize?' + new URLSearchParams({ response_type: 'code', client_id: clientId,
      redirect_uri: 'http://localhost:3118/callback', code_challenge: 'c'.repeat(43), code_challenge_method: 'S256' });
    // Node's fetch adds "Sec-Fetch-Mode: cors" by itself, exactly like a page script: the consent
    // page refuses it (Fetch Metadata). A browser navigation (sent with node:http, which adds nothing) works.
    const scripted = await fetch(`${base}${consentPath}`);
    assert.equal(scripted.status, 403);
    assert.match(await scripted.text(), /només es pot obrir directament al navegador/);
    const consent = await navigate(`${base}${consentPath}`, { 'Sec-Fetch-Site': 'cross-site' });
    assert.equal(consent.status, 200);
    assert.match(consent.body, /Continuar amb GitHub/);
    // Header-less clients keep the previous behaviour.
    assert.equal((await navigate(`${base}${consentPath}`, {}, { plain: true })).status, 200);
    const forged = await fetch(`${base}/mcp`, { headers: { Authorization: `Bearer jvs_at_${'A'.repeat(43)}.${'B'.repeat(43)}` } });
    assert.equal(forged.status, 401);
    assert.equal((await fetch(`${base}/mcp`, { headers: { Origin: 'https://evil.example' } })).status, 403);
    // Gym app (G4): its own origin may register its exact callback and reach the gym API (which
    // then asks for a token); the same origin stays refused elsewhere.
    const gymRegistration = await fetch(`${base}/oauth/register`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ client_name: 'Runtime gym test', redirect_uris: [`${base}/gym/callback`] }) });
    assert.equal(gymRegistration.status, 201);
    assert.equal((await fetch(`${base}/api/v1/gym/changes`, { headers: { Origin: base } })).status, 401);
    assert.equal((await fetch(`${base}/api/v1/projects`, { headers: { Origin: base } })).status, 403);

    // --- Static assets of the gym app (decision G1), served by the real asset router of workerd. ---
    const html = async (path, init) => { const response = await fetch(`${base}${path}`, { redirect: 'manual', ...init });
      return { response, body: await response.text() }; };
    const assertAppHeaders = response => {
      assert.equal(response.headers.get('Content-Security-Policy'), GYM_CSP);
      assert.match(GYM_CSP, /script-src 'self';/);
      assert.match(GYM_CSP, /frame-ancestors 'none'/);
      assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
      assert.equal(response.headers.get('X-Frame-Options'), 'DENY');
      assert.equal(response.headers.get('Referrer-Policy'), 'same-origin');
      assert.equal(response.headers.get('Cross-Origin-Opener-Policy'), 'same-origin');
      assert.match(response.headers.get('Permissions-Policy'), /camera=\(\)/);
    };
    const app = await html('/gym/');
    assert.equal(app.response.status, 200);
    assert.match(app.response.headers.get('Content-Type'), /^text\/html/);
    assert.match(app.body, /<script type="module" crossorigin src="\/gym\/assets\/main-[\w-]+\.js">/);
    assert.doesNotMatch(app.body, /<script>|<script type="module">\s*\S/); // no inline scripts for the CSP
    assertAppHeaders(app.response);
    const callbackPage = await html('/gym/callback');
    assert.equal(callbackPage.response.status, 200);
    assert.match(callbackPage.body, /\/gym\/assets\/main-/);
    assertAppHeaders(callbackPage.response);
    // html_handling auto-trailing-slash: one canonical address per page, by redirect within /gym/.
    for (const [path, target] of [['/gym', '/gym/'], ['/gym/index.html', '/gym/'], ['/gym/callback.html', '/gym/callback'],
      ['/gym/callback/', '/gym/callback']]) {
      const { response } = await html(path);
      assert.equal(response.status, 307, path);
      assert.equal(response.headers.get('Location'), target, path);
    }
    const sw = await html('/gym/sw.js');
    assert.equal(sw.response.status, 200);
    assert.equal(sw.response.headers.get('Cache-Control'), 'no-cache');
    const asset = /\/gym\/assets\/main-[\w-]+\.js/.exec(app.body)[0];
    assert.equal((await html(asset)).response.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
    // _headers is configuration, never a file anyone can download.
    for (const path of ['/_headers', '/gym/_headers']) {
      const { response, body } = await html(path);
      assert.notEqual(response.status, 200, path);
      assert.doesNotMatch(body, /Content-Security-Policy/, path);
    }
    // Unknown paths under /gym/: empty 404, never the app shell (no single-page-application fallback) and
    // never anything outside the build.
    for (const path of ['/gym/nope', '/gym/assets/nope.js', '/gym/callback/extra']) {
      const { response, body } = await html(path, { headers: { Accept: 'text/html' } });
      assert.equal(response.status, 404, path);
      assert.doesNotMatch(body, /<html|account_id|"name": "jarvis"/, path);
    }
    // ".." is resolved before routing, so it leaves /gym/ and gets the Worker's answer, never a project file.
    for (const path of ['/gym/../wrangler.jsonc', '/gym/%2e%2e/package.json']) {
      const traversal = await html(path);
      assert.equal(traversal.response.status, 401, path);
      assert.doesNotMatch(traversal.body, /account_id|"name": "jarvis"/, path);
    }
    // Everything outside /gym/ still reaches the Worker exactly as before, browser navigations included.
    // (fetch() cannot send a real navigation's Sec-Fetch-Mode, so the two OAuth pages use node:http.)
    const navigation = { headers: { Accept: 'text/html,application/xhtml+xml', 'Sec-Fetch-Mode': 'navigate' } };
    const consentPage = await navigate(`${base}${consentPath}`, { 'Sec-Fetch-Site': 'none' });
    assert.equal(consentPage.status, 200);
    assert.match(consentPage.body, /Continuar amb GitHub/);
    assert.match(consentPage.headers['content-security-policy'], /style-src 'unsafe-inline'/); // the Worker's own CSP
    const githubReturn = await navigate(`${base}/oauth/callback?code=abcdefgh&state=x`, { 'Sec-Fetch-Site': 'cross-site' });
    assert.equal(githubReturn.status, 403); // the Worker's login check (no login cookie)
    assert.match(githubReturn.body, /La sessió d’inici ha caducat/);
    // The consent form posted by a script (fetch: Sec-Fetch-Mode cors) is refused before anything else.
    const scriptedPost = await fetch(`${base}/oauth/authorize`, { method: 'POST', body: 'request=x&confirmed=yes',
      headers: { Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.equal(scriptedPost.status, 403);
    assert.match(await scriptedPost.text(), /només es pot obrir directament al navegador/);
    for (const [path, status] of [['/health', 200], ['/mcp', 401], ['/api/v1/projects', 401], ['/api/v1/gym/changes', 401],
      ['/.well-known/oauth-protected-resource', 200], ['/.well-known/openid-configuration', 404], ['/', 401],
      ['/index.html', 401], ['/sw.js', 401], ['/callback', 401], ['/unknown/page', 401]]) {
      const { response, body } = await html(path, navigation);
      assert.equal(response.status, status, path);
      assert.match(response.headers.get('Content-Type'), /^application\/json/, path);
      assert.equal(response.headers.get('Cache-Control'), 'no-store', path);
      assert.doesNotMatch(body, /<html/, path);
    }
    // Same-origin Origin: accepted on the gym API and the two login endpoints only.
    assert.equal((await fetch(`${base}/api/v1/gym/sync`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
      body: '{}' })).status, 401);
    assert.equal((await fetch(`${base}/oauth/token`, { method: 'POST', headers: { Origin: base,
      'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=refresh_token' })).status, 401); // invalid_client
    for (const path of ['/mcp', '/api/v1/tasks', '/api/v1/export']) {
      assert.equal((await fetch(`${base}${path}`, { headers: { Origin: base } })).status, 403, path);
    }
    assert.equal((await fetch(`${base}/api/v1/gym/changes`, { headers: { Origin: 'http://127.0.0.1:9999' } })).status, 403);
    // String.prototype.isWellFormed exists in workerd: a lone surrogate is rejected by the validation
    // (before any database access, so the unreachable synthetic DATABASE_URL is never used).
    const lone = await fetch(`${base}/api/v1/gym/sync`, { method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ exercises: [{ id: crypto.randomUUID(), name: 'Lone \ud800', kind: 'weight_reps', muscle_group: 'chest',
        secondary_muscles: null, rest_seconds: null, status: 'active', updated_at: '2030-01-01T10:00:00.000Z' }] }) });
    assert.equal(lone.status, 200);
    assert.deepEqual((await lone.json()).rejected.map(item => item.reason), ['invalid_item']);

    const client = new Client({ name: 'jarvis-runtime-test', version: '1.0.0' });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }));
      assert.equal((await client.listTools()).tools.length, 32);
    } finally { await client.close(); }
  } finally {
    if (worker.exitCode === null) {
      const stopped = once(worker, 'exit');
      worker.kill('SIGTERM');
      await stopped;
    }
  }
});
