import { z } from 'zod';
import { AppError } from './errors.js';
import { digest } from './projects.js';
import { countChars, idempotencyKey, instantView, limit, longText, parse, searchText, uuid } from './validation.js';

// Long Markdown documents (D035, docs/DOCUMENTS.md). profile = about the user (never inside a
// project or course); reference = the long detail of a project or course; note = long free text.
export const DOCUMENT_KINDS = ['profile', 'reference', 'note'];
export const DOCUMENT_MAX_CHARS = 100000;
// Body limit of the routes that can carry a whole document (/mcp and the documents routes), applied
// after authentication. 100,000 characters are at most ~400 KB of UTF-8, but a client may send every
// non-ASCII character as a JSON escape (\uXXXX: 6 bytes, 12 for an emoji's two halves), so a valid
// 100,000-character document can need ~600 KB or more: 1 MiB leaves room for the JSON around it.
export const DOCUMENT_MAX_BYTES = 1024 * 1024;
// Growth limits (enforced in the same SQL statement that writes, docs/DOCUMENTS.md): documents per
// owner of any status, and stored versions per document. Remedy when reached: archive and purge
// (`npm run data:purge`), which also trims old versions beyond the newest DOCUMENT_VERSIONS_KEPT.
export const DOCUMENT_OWNER_LIMIT = 1000;
export const DOCUMENT_VERSION_LIMIT = 500;
export const DOCUMENT_VERSIONS_KEPT = 50;
const READ_DEFAULT = 30000;
const READ_MAX = 50000;
const SNIPPET_MAX = 300;
// Metadata of the active documents of a project or course shown in its overview.
export const OVERVIEW_DOCUMENTS = 50;

// One line of 1-200 characters (code points, as PostgreSQL counts them): no control character
// (\p{Cc}: line breaks, tabs, DEL, C1), no line or paragraph separator (U+2028, U+2029) and no
// bidirectional control (U+202A-U+202E, U+2066-U+2069). The same rule is a CHECK of migration 008.
export const TITLE_FORBIDDEN = /[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069]/u;
const title = longText(200).refine(value => value.trim().length > 0 && !TITLE_FORBIDDEN.test(value), 'single_line');
const content = longText(DOCUMENT_MAX_CHARS);
const appended = longText(DOCUMENT_MAX_CHARS).refine(value => value.trim().length > 0, 'empty_append');
const tag = z.string().regex(/^[a-z0-9-]{1,40}$/);
const tags = z.array(tag).max(10).refine(list => new Set(list).size === list.length, 'duplicate_tag');
const version = z.number().int().min(1).max(2147483647);
const kind = z.enum(DOCUMENT_KINDS);
// A document hangs from at most one project or course, and a profile from none.
const oneLink = input => !(input.project_id && input.course_id);
const profileUnlinked = input => input.kind !== 'profile' || (!input.project_id && !input.course_id);

export const documentInput = z.object({
  title,
  content,
  kind,
  project_id: uuid.optional(),
  course_id: uuid.optional(),
  tags: tags.optional(),
  idempotency_key: idempotencyKey.optional(),
}).strict().refine(oneLink, 'one_link').refine(profileUnlinked, 'profile_unlinked');

export const documentListInput = z.object({
  project_id: uuid.optional(),
  course_id: uuid.optional(),
  kind: kind.optional(),
  tag: tag.optional(),
  status: z.enum(['active', 'archived']).optional(),
  limit: limit.optional(),
}).strict();

export const documentReadInput = z.object({
  document_id: uuid,
  version: version.optional(),
  offset: z.number().int().min(0).max(DOCUMENT_MAX_CHARS).optional(),
  max_chars: z.number().int().min(1).max(READ_MAX).optional(),
}).strict();

// The user's text must contain at least one word: the search looks for whole words.
export const documentSearchInput = z.object({
  query: searchText.refine(value => /[\p{L}\p{N}]/u.test(value), 'no_words'),
  project_id: uuid.optional(),
  course_id: uuid.optional(),
  kind: kind.optional(),
  limit: z.number().int().min(1).max(50).optional(),
}).strict();

const CHANGES = ['content', 'append', 'restore_version', 'title', 'tags', 'kind', 'status', 'project_id', 'course_id'];
export const documentUpdateInput = z.object({
  document_id: uuid,
  // The version the caller read. Required to replace the content, optional otherwise.
  expected_version: version.optional(),
  content: content.optional(),
  append: appended.optional(),
  restore_version: version.optional(),
  title: title.optional(),
  tags: tags.optional(),
  kind: kind.optional(),
  status: z.enum(['active', 'archived']).optional(),
  // null unlinks. Linking to a project unlinks the course and vice versa.
  project_id: uuid.nullable().optional(),
  course_id: uuid.nullable().optional(),
}).strict()
  .refine(input => CHANGES.some(field => input[field] !== undefined), 'nothing_to_update')
  .refine(input => ['content', 'append', 'restore_version'].filter(field => input[field] !== undefined).length <= 1, 'exclusive_text_change')
  .refine(input => input.content === undefined || input.expected_version !== undefined, 'replace_needs_expected_version')
  .refine(oneLink, 'one_link').refine(profileUnlinked, 'profile_unlinked');

export const documentVersionsInput = z.object({ document_id: uuid, limit: limit.optional() }).strict();

// Metadata only: lists, searches, overviews and exports never carry the text.
export function documentView(row) {
  return {
    id: row.id, kind: row.kind, title: row.title, tags: row.tags ?? [], project_id: row.project_id ?? null,
    course_id: row.course_id ?? null, status: row.status, version: row.version, chars: Number(row.chars),
    created_at: instantView(row.created_at), updated_at: instantView(row.updated_at),
    content_updated_at: instantView(row.content_updated_at),
  };
}

// The first `max` characters (code points: a surrogate pair is never split).
const clip = (value, max) => Array.from(value ?? '').slice(0, max).join('');

export function createDocumentService(repository, clock = Date.now) {
  const now = () => new Date(clock());
  return {
    async create(owner, input) {
      const data = parse(documentInput, input, 'invalid_document');
      const fields = { kind: data.kind, title: data.title, content: data.content, tags: data.tags ?? [],
        project_id: data.project_id ?? null, course_id: data.course_id ?? null };
      // The fingerprint of a repeated request ignores the order of the tags (they are a set).
      const requestHash = await digest(JSON.stringify({ ...fields, tags: [...fields.tags].sort() }));
      const row = await repository.createDocument({ id: crypto.randomUUID(), owner_id: owner, ...fields,
        idempotency_key: data.idempotency_key ?? null, request_hash: requestHash }, now());
      if (!row) {
        if (data.project_id && !await repository.get(owner, data.project_id)) throw new AppError(404, 'project_not_found');
        if (data.course_id && !await repository.getCourse(owner, data.course_id)) throw new AppError(404, 'course_not_found');
        // What is left: the owner already has DOCUMENT_OWNER_LIMIT documents.
        throw new AppError(422, 'document_limit_reached');
      }
      if (row.request_hash !== requestHash) throw new AppError(409, 'idempotency_conflict');
      return documentView(row);
    },
    // Newest first. Asks for one row more than the limit to report `truncated`.
    async list(owner, input = {}) {
      const { project_id = null, course_id = null, kind: type = null, tag: label = null, status = 'active', limit: max = 50 } =
        parse(documentListInput, input, 'invalid_document_filter');
      const rows = await repository.listDocuments(owner, { project_id, course_id, kind: type, tag: label, status, limit: max + 1 });
      return { documents: rows.slice(0, max).map(documentView), truncated: rows.length > max };
    },
    // One slice of the text of the current version or of an old one, counted in characters.
    async get(owner, input) {
      const { document_id, version: wanted, offset = 0, max_chars = READ_DEFAULT } =
        parse(documentReadInput, input, 'invalid_document_id');
      const slice = { offset, max_chars };
      // An old version is read from its own row: of the current one, only the metadata.
      const old = wanted !== undefined;
      const current = await repository.getDocument(owner, document_id, old ? { offset: 0, max_chars: 0 } : slice);
      if (!current) throw new AppError(404, 'document_not_found');
      let shown = { version: current.version, title: current.title, saved_at: current.content_updated_at,
        content: current.content_slice, total_chars: Number(current.total_chars) };
      if (old && wanted === current.version) {
        const again = await repository.getDocument(owner, document_id, slice);
        if (!again) throw new AppError(404, 'document_not_found');
        shown = { version: again.version, title: again.title, saved_at: again.content_updated_at,
          content: again.content_slice, total_chars: Number(again.total_chars) };
      } else if (old) {
        const row = await repository.getDocumentVersion(owner, document_id, wanted, slice);
        if (!row) throw new AppError(404, 'document_not_found');
        shown = { version: row.version, title: row.title, saved_at: row.created_at, content: row.content_slice,
          total_chars: Number(row.total_chars) };
      }
      const end = offset + countChars(shown.content);
      return { ...documentView(current), version: shown.version, current_version: current.version, title: shown.title,
        chars: shown.total_chars, saved_at: instantView(shown.saved_at), content: shown.content, offset,
        total_chars: shown.total_chars, next_offset: end < shown.total_chars ? end : null };
    },
    // Active documents containing every word of the query (title or text), with a short snippet.
    async search(owner, input) {
      const { query, project_id = null, course_id = null, kind: type = null, limit: max = 20 } =
        parse(documentSearchInput, input, 'invalid_document_filter');
      const rows = await repository.searchDocuments(owner, { query, project_id, course_id, kind: type, limit: max + 1 });
      return { documents: rows.slice(0, max).map(row => ({ ...documentView(row), snippet: clip(row.snippet, SNIPPET_MAX) })),
        truncated: rows.length > max };
    },
    // One atomic statement saves the replaced version and changes the document (see
    // UPDATE_DOCUMENT). When it changes nothing, the reason is found by reading again: versions
    // only grow, so a version mismatch seen now was also the reason then.
    async update(owner, input) {
      const { document_id, expected_version = null, ...changes } = parse(documentUpdateInput, input, 'invalid_document_update');
      const textChange = ['content', 'append', 'restore_version', 'title'].some(field => changes[field] !== undefined);
      for (let attempt = 1; ; attempt += 1) {
        const row = await repository.updateDocument(owner, document_id, changes, expected_version, now());
        if (row) return documentView(row);
        const current = await repository.getDocument(owner, document_id, { offset: 0, max_chars: 0 });
        if (!current) throw new AppError(404, 'document_not_found');
        if (expected_version !== null && current.version !== expected_version) throw new AppError(409, 'document_version_conflict');
        if (changes.restore_version !== undefined &&
          !await repository.getDocumentVersion(owner, document_id, changes.restore_version, { offset: 0, max_chars: 0 })) {
          throw new AppError(404, 'document_not_found');
        }
        if (changes.project_id && !await repository.get(owner, changes.project_id)) throw new AppError(404, 'project_not_found');
        if (changes.course_id && !await repository.getCourse(owner, changes.course_id)) throw new AppError(404, 'course_not_found');
        if (textChange && await repository.countDocumentVersions(owner, document_id) >= DOCUMENT_VERSION_LIMIT) {
          throw new AppError(409, 'document_version_limit');
        }
        // The version to restore exists now but the statement could not see it: it was created by a
        // change that committed while this one waited for the lock (UPDATE_DOCUMENT). Once more.
        if (changes.restore_version !== undefined && attempt === 1) continue;
        // What is left: the text would pass 100,000 characters after append, or the change would
        // leave a profile inside a project or course.
        throw new AppError(422, 'invalid_document_update');
      }
    },
    // Replaced versions, newest first. Their text is read with get and `version`.
    async versions(owner, input) {
      const { document_id, limit: max = 50 } = parse(documentVersionsInput, input, 'invalid_document_id');
      const current = await repository.getDocument(owner, document_id, { offset: 0, max_chars: 0 });
      if (!current) throw new AppError(404, 'document_not_found');
      const rows = await repository.listDocumentVersions(owner, document_id, max + 1);
      return { document_id, current_version: current.version,
        versions: rows.slice(0, max).map(row => ({ version: row.version, title: row.title, chars: Number(row.chars),
          saved_at: instantView(row.created_at) })),
        truncated: rows.length > max };
    },
  };
}
