import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { useQueryClient } from '../../../../query-client.js';
import { FEED_STALE_MS } from '../../../../utils/live-health.js';
import { getCameraFeed, refreshCameraStatus, subscribeCameraStatus } from '../../../../utils/live-status-store.js';

export function useStreamStatuses(inventory, updatedAt, active) {
  const client = useQueryClient();
  // The same answers as the sidebar and the tiles use
  const [feed, setFeed] = useState(getCameraFeed);
  useEffect(() => {
    if (!active) return undefined;
    const update = () => setFeed(getCameraFeed());
    update();
    return subscribeCameraStatus(update);
  }, [active]);
  // A configuration refresh retires the previous overlay, including in-flight responses.
  useEffect(() => {
    if (active && updatedAt && getCameraFeed().requestedAt < updatedAt) refreshCameraStatus({ force: true });
  }, [active, updatedAt]);
  const statuses = updatedAt && feed.receivedAt && feed.requestedAt >= updatedAt ? feed.rows : null;
  // The list itself says how the cameras were when it was loaded, for as long
  const isStale = Boolean(updatedAt) && (feed.isDenied || Date.now() - Math.max(updatedAt, feed.receivedAt) > FEED_STALE_MS);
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
  // memoised rows and cards skip it on every poll
  const previous = useRef(new Map());
  return useMemo(() => {
    if (!statuses && !isStale) return inventory;
    const reused = new Map();
    const merged = inventory.filter(s => !statuses || !s.profiles || statuses.has(s.camera_uuid)).map(stream => {
      const row = statuses?.get(stream.camera_uuid);
      if (!row && !isStale) return stream;
      const key = (row ? statusKey(row) : '') + isStale;
      const last = previous.current.get(stream.camera_uuid);
      if (last && last.base === stream && last.key === key) {
        reused.set(stream.camera_uuid, last);
        return last.stream;
      }
      let next = stream;
      if (row) {
        const main = row.profiles.main;
        next = {
          ...stream, status: row.status, profiles: row.profiles,
          width: main.width || 0, height: main.height || 0,
          fps: main.expected_fps || 0, codec: main.codec || '',
        };
      }
      if (isStale) next = withoutClaims(next);
      reused.set(stream.camera_uuid, { base: stream, key, stream: next });
      return next;
    });
    previous.current = reused;
    return merged;
  }, [inventory, statuses, isStale]);
}

// Too old to say how the camera is now. What it sends stays, as last known.
function withoutClaims(stream) {
  const profiles = stream.profiles && Object.fromEntries(Object.entries(stream.profiles)
    .map(([role, profile]) => [role, { ...profile, status: 'unknown', stale: profile.observed_at > 0 }]));
  return { ...stream, status: stream.enabled ? '' : stream.status, profiles };
}

// What the list shows of a status row (see ProfileMetadata). Recording and
// camera signals are read by the rows themselves (useCameraHealth).
function statusKey(row) {
  const profiles = Object.entries(row.profiles || {}).map(([role, p]) => [
    role, p.width, p.height, p.codec, p.expected_fps, p.status, p.stale, p.stale ? p.observed_at : 0,
  ]);
  return JSON.stringify([row.status, profiles]);
}
