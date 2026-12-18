-- migrate:up
CREATE TABLE recording_volumes (
    root TEXT PRIMARY KEY,
    device INTEGER NOT NULL,
    inode INTEGER NOT NULL
);
CREATE TABLE recording_events (
    id INTEGER PRIMARY KEY,
    camera_uuid TEXT NOT NULL,
    occurred_at INTEGER NOT NULL,
    event TEXT NOT NULL,
    reason TEXT NOT NULL,
    gap_start INTEGER NOT NULL,
    gap_end INTEGER NOT NULL,
    last_write INTEGER NOT NULL
);
CREATE INDEX recording_events_camera ON recording_events(camera_uuid, id);

-- migrate:down
DROP TABLE recording_events;
DROP TABLE recording_volumes;
