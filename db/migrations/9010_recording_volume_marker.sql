-- migrate:up
ALTER TABLE recording_volumes ADD COLUMN marker TEXT NOT NULL DEFAULT '';

-- migrate:down
ALTER TABLE recording_volumes DROP COLUMN marker;
