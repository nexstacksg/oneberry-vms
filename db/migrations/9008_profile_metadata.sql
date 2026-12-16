-- migrate:up
-- No backfill from manually entered stream hints. The token fences delayed
-- writes from a previous reader after a source change.
CREATE TABLE camera_profile_metadata (
    camera_uuid TEXT NOT NULL REFERENCES streams(camera_uuid) ON DELETE CASCADE,
    role INTEGER NOT NULL CHECK(role IN (0,1)),
    token INTEGER NOT NULL DEFAULT (random()),
    width INTEGER, height INTEGER, codec TEXT, fps REAL,
    observed_at INTEGER, fps_source TEXT,
    PRIMARY KEY(camera_uuid, role)
);

CREATE TRIGGER invalidate_profile_metadata AFTER UPDATE ON streams
BEGIN
    DELETE FROM camera_profile_metadata WHERE camera_uuid = OLD.camera_uuid AND (
        NEW.protocol IS NOT OLD.protocol OR
        NEW.go2rtc_source_override IS NOT OLD.go2rtc_source_override OR
        (role = 0 AND NEW.url IS NOT OLD.url) OR
        (role = 1 AND NEW.secondary_url IS NOT OLD.secondary_url)
    );
END;

-- migrate:down
DROP TRIGGER IF EXISTS invalidate_profile_metadata;
DROP TABLE IF EXISTS camera_profile_metadata;
