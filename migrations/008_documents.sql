BEGIN;

-- Long Markdown documents (D035, docs/DOCUMENTS.md): the user's profile, a project's or course's
-- reference sheet, long free notes. Lists, searches and overviews return metadata only; the text
-- is read one document (and one slice) at a time.
-- Nothing is deleted by the application: documents are archived. Only the developer's purge can
-- erase rows for real (D027), and the runtime role can never change a stored version.
CREATE TABLE documents (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL,
    -- At most one of the two; a profile document belongs to the user, never to a project or course.
    project_id uuid,
    course_id uuid,
    kind text NOT NULL CHECK (kind IN ('profile', 'reference', 'note')),
    -- One line of 1-200 characters.
    title varchar(200) NOT NULL CHECK (char_length(btrim(title)) > 0 AND title !~ '[\r\n]'),
    -- Markdown, 0-100,000 characters (char_length counts characters, not bytes).
    content text NOT NULL DEFAULT '' CHECK (char_length(content) <= 100000),
    -- Up to 10 tags of lowercase letters a-z, digits and hyphens, 1-40 characters each, no NULLs.
    -- The tags are joined with commas and the result is checked with one pattern; counting the
    -- commas makes sure no tag hides one (a single tag 'a,b' is refused).
    tags text[] NOT NULL DEFAULT '{}' CHECK (
        (array_ndims(tags) IS NULL OR array_ndims(tags) = 1) AND cardinality(tags) <= 10 AND
        array_position(tags, NULL) IS NULL AND
        (cardinality(tags) = 0 OR (
            array_to_string(tags, ',') ~ '^[a-z0-9-]{1,40}(,[a-z0-9-]{1,40})*$' AND
            char_length(array_to_string(tags, ',')) - char_length(replace(array_to_string(tags, ','), ',', ''))
                = cardinality(tags) - 1))),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    -- The current version number: 1 when created, +1 on every change of title or content.
    version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_at timestamptz NOT NULL DEFAULT now(),
    -- Any change (tags, status, links included).
    updated_at timestamptz NOT NULL DEFAULT now(),
    -- When the current version (title and content) was saved. Copied into document_versions
    -- when this version is replaced, so every old version keeps the date it was written.
    content_updated_at timestamptz NOT NULL DEFAULT now(),
    idempotency_key varchar(128) CHECK (idempotency_key ~ '^[A-Za-z0-9._:-]{1,128}$'),
    request_hash char(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
    UNIQUE (owner_id, idempotency_key),
    UNIQUE (id, owner_id),
    CHECK (project_id IS NULL OR course_id IS NULL),
    CHECK (kind <> 'profile' OR (project_id IS NULL AND course_id IS NULL)),
    -- Same double lock as tasks and notes: only a project or course of the same owner.
    FOREIGN KEY (project_id, owner_id) REFERENCES projects (id, owner_id),
    FOREIGN KEY (course_id, owner_id) REFERENCES courses (id, owner_id)
);
-- list_documents (newest first, by status) and the project/course filters of lists and overviews.
CREATE INDEX documents_owner_status_updated ON documents (owner_id, status, updated_at DESC);
CREATE INDEX documents_owner_project ON documents (owner_id, project_id) WHERE project_id IS NOT NULL;
CREATE INDEX documents_owner_course ON documents (owner_id, course_id) WHERE course_id IS NOT NULL;
CREATE INDEX documents_tags ON documents USING gin (tags);
-- search_documents: PostgreSQL full-text search with the 'simple' configuration (lowercase words,
-- no language rules, no AI). The query uses exactly this expression, so the index applies.
CREATE INDEX documents_search ON documents USING gin (to_tsvector('simple', title || ' ' || content));

-- One row per replaced version: the title and content as they were, and when they were saved.
-- Written in the same statement that changes the document (src/domain-repository.js).
CREATE TABLE document_versions (
    document_id uuid NOT NULL,
    owner_id uuid NOT NULL,
    version integer NOT NULL CHECK (version >= 1),
    title varchar(200) NOT NULL CHECK (char_length(btrim(title)) > 0 AND title !~ '[\r\n]'),
    content text NOT NULL CHECK (char_length(content) <= 100000),
    created_at timestamptz NOT NULL,
    PRIMARY KEY (document_id, version),
    FOREIGN KEY (document_id, owner_id) REFERENCES documents (id, owner_id)
);

-- Runtime grants are applied by `npm run db:migrate` (scripts/db.js), never by the runtime role.
COMMIT;
