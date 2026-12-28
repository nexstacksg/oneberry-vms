import { useEffect, useMemo, useRef } from 'preact/hooks';
import { useQuery, useQueryClient } from '../../../../query-client.js';
import { provideCameraStatus } from '../../../../utils/live-status-store.js';

export function useStreamStatuses(inventory, updatedAt, active) {
  const client = useQueryClient();
  // A configuration refresh retires the previous overlay, including in-flight responses.
  const { data } = useQuery(
    ['stream-status', updatedAt],
    '/api/streams?status_only=true',
    { timeout: 8000, retries: 0, cache: 'no-store' },
    { enabled: active && !!updatedAt, refetchInterval: 10000, cacheTime: 0, staleTime: 0 }
  );
  const statuses = useMemo(() => data && new Map(data.map(row => [row.camera_uuid, row])), [data]);
  // The status signals of the list read the same answer
  useEffect(() => { if (data) provideCameraStatus(data); }, [data]);
  const lastMismatch = useRef(null);

  // Refresh configuration once when the authorized reader inventory changes.
  useEffect(() => {
    if (!statuses || !active) return;
    const known = new Set(inventory.filter(s => s.profiles).map(s => s.camera_uuid));
    const changed = [...statuses.keys()].filter(id => !known.has(id))
      .concat([...known].filter(id => !statuses.has(id))).sort().join(',');
    if (changed && changed !== lastMismatch.current) {
      client.invalidateQueries({ queryKey: ['streams'] });
    }
    lastMismatch.current = changed;
  }, [inventory, statuses, active, client]);

  // Keep the same object for a camera whose shown status has not changed, so
  // memoised rows and cards skip it on the 10-second poll
  const previous = useRef(new Map());
  return useMemo(() => {
    if (!statuses) return inventory;
    const reused = new Map();
    const merged = inventory.filter(s => !s.profiles || statuses.has(s.camera_uuid)).map(stream => {
      const row = statuses.get(stream.camera_uuid);
      if (!row) return stream;
      const key = statusKey(row);
      const last = previous.current.get(stream.camera_uuid);
      if (last && last.base === stream && last.key === key) {
        reused.set(stream.camera_uuid, last);
        return last.stream;
      }
      const main = row.profiles.main;
      const next = {
        ...stream, ...recordingFields(row), status: row.status, profiles: row.profiles,
        width: main.width || 0, height: main.height || 0,
        fps: main.expected_fps || 0, codec: main.codec || '',
      };
      reused.set(stream.camera_uuid, { base: stream, key, stream: next });
      return next;
    });
    previous.current = reused;
    return merged;
  }, [inventory, statuses]);
}

function recordingFields(row) {
  if (!row.recording_state) return {};
  return {
    recording_state: row.recording_state,
    recording_pause_reason: row.recording_pause_reason,
    gap_started_at: row.gap_started_at,
    gap_ended_at: row.gap_ended_at,
    last_write_at: row.last_write_at,
  };
}

// What the list shows of a status row (see ProfileMetadata); other fields,
// such as timestamps, change on every poll without changing the row
function statusKey(row) {
  const profiles = Object.entries(row.profiles || {}).map(([role, p]) => [
    role, p.width, p.height, p.codec, p.expected_fps, p.status, p.stale, p.stale ? p.observed_at : 0,
  ]);
  // While recording, the last write changes on every poll and is not shown
  const recording = recordingFields(row);
  if (recording.recording_state === 'recording') delete recording.last_write_at;
  return JSON.stringify([row.status, profiles, recording]);
}
