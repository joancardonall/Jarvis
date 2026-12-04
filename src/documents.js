import { z } from 'zod';
import { AppError } from './errors.js';
import { digest } from './projects.js';
import { countChars, idempotencyKey, instantView, limit, longText, parse, requiredText, searchText, uuid } from './validation.js';

// Long Markdown documents (D035, docs/DOCUMENTS.md). profile = about the user (never inside a
// project or course); reference = the long detail of a project or course; note = long free text.
export const DOCUMENT_KINDS = ['profile', 'reference', 'note'];
export const DOCUMENT_MAX_CHARS = 100000;
// Body limit of the routes that can carry a whole document (/mcp and the documents routes), applied
// after authentication. 100,000 characters of Markdown are at most ~400 KB of UTF-8 plus JSON.
export const DOCUMENT_MAX_BYTES = 512 * 1024;
const READ_DEFAULT = 30000;
const READ_MAX = 50000;
const SNIPPET_MAX = 300;
// Metadata of the active documents of a project or course shown in its overview.
export const OVERVIEW_DOCUMENTS = 50;

// One line: a title never carries a line break.
const title = requiredText(200).refine(value => !/[\r\n]/.test(value), 'single_line');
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
      const requestHash = await digest(JSON.stringify(fields));
      const row = await repository.createDocument({ id: crypto.randomUUID(), owner_id: owner, ...fields,
        idempotency_key: data.idempotency_key ?? null, request_hash: requestHash }, now());
      if (!row) throw new AppError(404, data.course_id ? 'course_not_found' : 'project_not_found');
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
      const current = await repository.getDocument(owner, document_id, slice);
      if (!current) throw new AppError(404, 'document_not_found');
      let shown = { version: current.version, title: current.title, saved_at: current.content_updated_at,
        content: current.content_slice, total_chars: Number(current.total_chars) };
      if (wanted !== undefined && wanted !== current.version) {
        const old = await repository.getDocumentVersion(owner, document_id, wanted, slice);
        if (!old) throw new AppError(404, 'document_not_found');
        shown = { version: old.version, title: old.title, saved_at: old.created_at, content: old.content_slice,
          total_chars: Number(old.total_chars) };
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
      // What is left: the text would pass 100,000 characters after append, or the change would
      // leave a profile inside a project or course.
      throw new AppError(422, 'invalid_document_update');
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
