import { authenticate } from './auth.js';
import { AppError, publicError } from './errors.js';
import { createServices } from './services.js';
import { handleApi } from './api.js';
import { runScheduledSummary, sendSummaryNow } from './telegram.js';
import { neonRepository } from './repository.js';
import { handleMcp } from './mcp.js';
import { createGarminService } from './garmin.js';
import { handleOAuth, isConsentSubmission, resourceMetadataUrl } from './oauth.js';
import { DOCUMENT_MAX_BYTES } from './documents.js';

// The gym sync API. URL parsing has already resolved "..", so a path cannot escape this prefix.
const isGymRoute = url => url.pathname.startsWith('/api/v1/gym/');

const json = (body, status = 200) => Response.json(body, {
  status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
});

// Default body limit for every route. Only the gym sync route and the routes that can carry a whole
// document (/mcp and /api/v1/documents, D035) ask for more, always after authentication.
const MAX_BODY_BYTES = 16384;

// Reads the body with a hard size limit and the expected media type.
async function readBody(request, mediaType, maxBytes = MAX_BODY_BYTES) {
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== mediaType) {
    throw new AppError(415, 'unsupported_media_type');
  }
  const reader = request.body?.getReader();
  let size = 0;
  const chunks = [];
  if (reader) {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new AppError(413, 'request_too_large');
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return new TextDecoder().decode(bytes);
}

async function readJson(request, maxBytes = MAX_BODY_BYTES) {
  const text = await readBody(request, 'application/json', maxBytes);
  try { return JSON.parse(text); }
  catch { throw new AppError(400, 'invalid_json'); }
}

const readForm = async request => new URLSearchParams(await readBody(request, 'application/x-www-form-urlencoded'));

// Dependency injection is used only by tests; production always uses Neon, real time and real fetch.
export function createApp(repositoryFactory = env => neonRepository(env.DATABASE_URL),
  { fetchUpstream = (...args) => fetch(...args), clock = Date.now } = {}) {
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      try {
        if (url.pathname === '/health' && request.method === 'GET') return json({ status: 'ok' });
        // The gym app's files are static assets served before the Worker runs (wrangler.jsonc). A path under
        // /gym/ that reaches the Worker is therefore not a file of the app: plain 404, no auth challenge.
        if (url.pathname === '/gym' || url.pathname.startsWith('/gym/')) throw new AppError(404, 'route_not_found');
        const origin = request.headers.get('Origin');
        // Browser requests are refused, except from this server's own pages: the consent form, and
        // the gym app (served from /gym/ by this same Worker), which needs its API plus the token and
        // registration endpoints to log in. Those use bearer tokens, never cookies, so a same-origin
        // Origin opens no cross-site request forgery.
        const sameOrigin = origin === url.origin;
        const ownForm = isConsentSubmission(request, url) && sameOrigin;
        const ownApp = sameOrigin && (isGymRoute(url) || (request.method === 'POST' &&
          (url.pathname === '/oauth/token' || url.pathname === '/oauth/register')));
        if (origin && origin !== env.ALLOWED_ORIGIN && !ownForm && !ownApp) throw new AppError(403, 'origin_forbidden');
        // Plain HTTP is accepted only on loopback for local development.
        if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
          throw new AppError(400, 'https_required');
        }
        const now = clock();
        // Created on first use: requests rejected earlier never open a database connection.
        let cached;
        const repository = () => cached ??= repositoryFactory(env);
        const oauthResponse = await handleOAuth(request, url, env, { repository, fetchUpstream, now, readJson, readForm });
        if (oauthResponse) return oauthResponse;
        const { owner, audience } = await authenticate(request, env, { repository, now });
        // App-scoped tokens (G4): a 'gym' token only works on the gym routes. Anything that is not
        // exactly 'full' is treated as limited, so an unexpected value can never widen access.
        if (audience !== 'full' && !(audience === 'gym' && isGymRoute(url))) throw new AppError(403, 'insufficient_scope');
        const services = createServices(repository(), clock);
        const sendSummary = ownerId => sendSummaryNow(env, services.summary, ownerId, fetchUpstream);
        services.garmin = createGarminService(env, { fetchUpstream, clock });
        if (url.pathname === '/mcp') {
          // Bound the body before handing parsed JSON back through the official transport. The
          // limit is 512 KiB so create_document and update_document can carry 100,000 characters.
          let incoming = request;
          if (request.method === 'POST') {
            const body = await readJson(request, DOCUMENT_MAX_BYTES);
            incoming = new Request(request.url, { method: 'POST', headers: request.headers,
              body: JSON.stringify(body) });
          }
          const response = await handleMcp(incoming, services, owner, sendSummary);
          const headers = new Headers(response.headers);
          headers.set('Cache-Control', 'no-store');
          return new Response(response.body, { status: response.status, headers });
        }
        const [body, status] = await handleApi(request, url, { services, owner, readJson, sendSummary });
        return json(body, status);
      } catch (error) {
        const safe = publicError(error);
        const response = json({ error: safe.code }, safe.status);
        // Tells OAuth clients such as Claude where to discover how to log in (RFC 9728).
        if (safe.status === 401) response.headers.set('WWW-Authenticate',
          `Bearer realm="jarvis", resource_metadata="${resourceMetadataUrl(url.origin)}"`);
        return response;
      }
    },
    // Cron trigger (see wrangler.jsonc): sends the morning summary to Telegram, if configured.
    async scheduled(_controller, env) {
      try {
        const repository = repositoryFactory(env);
        return await runScheduledSummary(env, repository, createServices(repository, clock).summary,
          { fetchUpstream, now: clock() });
      } catch {
        // Never log the error object: it may contain connection data. The ledger shows the outcome.
        return 'failed';
      }
    },
  };
}
export default createApp();
