/**
 * Which camera tiles play a recording instead of live, and where they are.
 * Kept outside LiveView: the time changes several times a second, and only the
 * tile and the timeline need to know.
 *
 * Entry: { time, seekId, playing, speed, gap }
 *   seekId  goes up when the user picks another time (time alone also changes
 *           while the recording plays)
 *   gap     { start, end } when there is no recording at that time
 */

import { useEffect, useState } from 'preact/hooks';

const entries = new Map();
const listeners = new Set();
let nextSeekId = 1;

const notify = (key) => listeners.forEach((listener) => listener(key));

export function getTilePlayback(key) {
  return entries.get(key) || null;
}

/** Play the tile's recording from this time (starts playback when it was live) */
export function seekTile(key, time, changes = {}) {
  if (!key || !Number.isFinite(time)) return;
  const current = entries.get(key) || { playing: true, speed: 1 };
  nextSeekId += 1;
  entries.set(key, { ...current, ...changes, time, gap: null, seekId: nextSeekId });
  notify(key);
}

export function updateTilePlayback(key, changes) {
  const current = entries.get(key);
  if (!current) return;
  if (Object.keys(changes).every((name) => current[name] === changes[name])) return;
  entries.set(key, { ...current, ...changes });
  notify(key);
}

export function returnTileToLive(key) {
  if (entries.delete(key)) notify(key);
}

export function returnAllTilesToLive() {
  const keys = [...entries.keys()];
  entries.clear();
  keys.forEach(notify);
}

export function subscribeTilePlayback(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Re-renders when the picked part of the tile's playback changes */
export function useTilePlayback(key, pick = (entry) => entry) {
  const [, redraw] = useState(null);
  const value = pick(getTilePlayback(key));
  useEffect(() => {
    let last = pick(getTilePlayback(key));
    if (last !== value) redraw({});
    return subscribeTilePlayback((changedKey) => {
      if (changedKey !== key) return;
      const next = pick(getTilePlayback(key));
      if (next === last) return;
      last = next;
      redraw({});
    });
  }, [key]);
  return value;
}
