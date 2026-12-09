-- Recording quality per stream (Oneberry). First shipped as embedded
-- migration 0041, before upstream used that number.

-- migrate:up

ALTER TABLE streams ADD COLUMN recording_quality TEXT DEFAULT 'high';

-- migrate:down

SELECT 1;
