BEGIN;

-- Working memory for Claude (D031).
-- 1. Each project carries a short, always-current state: where we are, what blocks it and the
--    next step. It is overwritten every time and is the first thing read when work resumes.
ALTER TABLE projects
    ADD COLUMN current_state varchar(2000) NOT NULL DEFAULT '',
    ADD COLUMN current_state_updated_at timestamptz;

-- 2. Notes record where their content came from in a structured way, so a summary of an email or
--    a document can point back to the original (opened again with a Claude connector if needed).
-- 3. A new kind, 'update', is a dated entry of what happened in a work session (the project log).
ALTER TABLE notes DROP CONSTRAINT notes_kind_check;
ALTER TABLE notes
    ADD CONSTRAINT notes_kind_check CHECK (kind IN ('decision', 'open_question', 'fact', 'preference', 'note', 'update')),
    ADD COLUMN source_type text NOT NULL DEFAULT 'conversation'
        CHECK (source_type IN ('conversation', 'gmail', 'calendar', 'drive', 'notion', 'web', 'other')),
    ADD COLUMN source_ref varchar(500) NOT NULL DEFAULT '',
    ADD COLUMN source_date date;

-- Runtime grants are applied by `npm run db:migrate` (scripts/db.js), never by the runtime role.
COMMIT;
