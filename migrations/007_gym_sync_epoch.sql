BEGIN;

-- Identifier of THIS database for the gym changes cursor (docs/GYM_APP.md, GET /api/v1/gym/changes).
-- The cursor is a position (received_xid, received_seq) that only means something in the database
-- that produced it. After a restore into a new database (or any move to another one) a phone could
-- hold a cursor higher than every row of the new database, receive nothing and never know. The
-- server writes this random value into every cursor and refuses a cursor carrying another one with
-- 422 invalid_cursor, which makes the app download everything again.
--
-- Exactly one row, created here with a fresh random value. It is NOT part of backups
-- (scripts/database-ops.js only copies the user's data tables): a restored database runs this
-- migration again and gets its own value, so cursors of the original database are refused there.
-- The runtime role can only read it (scripts/database-ops.js, RUNTIME_GRANTS).
CREATE TABLE gym_sync_epoch (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    epoch uuid NOT NULL DEFAULT gen_random_uuid()
);
INSERT INTO gym_sync_epoch DEFAULT VALUES;

COMMIT;
