import { useEffect, useMemo, useRef } from 'preact/hooks';
import { useQuery, useQueryClient } from '../../../../query-client.js';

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

  return useMemo(() => {
    if (!statuses) return inventory;
    return inventory.filter(s => !s.profiles || statuses.has(s.camera_uuid)).map(stream => {
      const row = statuses.get(stream.camera_uuid);
      if (!row) return stream;
      const main = row.profiles.main;
      return {
        ...stream, status: row.status, profiles: row.profiles,
        width: main.width || 0, height: main.height || 0,
        fps: main.expected_fps || 0, codec: main.codec || '',
      };
    });
  }, [inventory, statuses]);
}
