/**
 * The clock of Live View. Every tile is live, or every tile plays its recording
 * of the same moment. Kept outside LiveView: the time runs on by itself, and only
 * the tiles and the timeline need to know it.
 *
 * Playback: { seekId, playing, speed }, or null when live
 *   seekId  goes up when the user picks another time
 */

import { useEffect, useState } from 'preact/hooks';

let playback = null;
let nextSeekId = 1;
// The time of the clock at a moment of performance.now()
let base = { time: 0, at: 0 };
// The clock waits while tiles are loading and none has a picture yet. One slow
// tile among others never stops it.
let isWaiting = false;
const tiles = new Map();
const listeners = new Set();

const notify = () => listeners.forEach((listener) => listener());

export function getPlayback() {
  return playback;
}

/** The moment being played, or null when live */
export function getPlaybackTime() {
  if (!playback) return null;
  if (!playback.playing || isWaiting) return base.time;
  return base.time + ((performance.now() - base.at) / 1000) * playback.speed;
}

const setBase = (time) => { base = { time, at: performance.now() }; };

function updateWaiting() {
  const states = [...tiles.values()];
  const next = states.includes('loading') && !states.includes('ready');
  if (next === isWaiting) return;
  setBase(getPlaybackTime() ?? 0);
  isWaiting = next;
}

/** Tiles are loading and none has a picture of this moment yet */
export const isPlaybackWaiting = () => isWaiting;

/** state: 'loading', 'ready', 'empty' (nothing to play now), or null when the tile is gone */
export function setTileState(key, state) {
  if (state === null) tiles.delete(key);
  else tiles.set(key, state);
  updateWaiting();
}

/** Play all tiles from this time (starts playback when they were live) */
export function seekPlayback(time, changes = {}) {
  if (!Number.isFinite(time)) return;
  nextSeekId += 1;
  playback = { playing: true, speed: 1, ...playback, ...changes, seekId: nextSeekId };
  tiles.forEach((state, key) => tiles.set(key, 'loading'));
  isWaiting = tiles.size > 0;
  setBase(time);
  notify();
}

/** Change playing or speed */
export function updatePlayback(changes) {
  if (!playback || Object.keys(changes).every((name) => playback[name] === changes[name])) return;
  setBase(getPlaybackTime());
  playback = { ...playback, ...changes };
  notify();
}

export function returnToLive() {
  if (!playback) return;
  playback = null;
  notify();
}

export function subscribePlayback(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Re-renders when the picked part of the playback changes; not as time passes */
export function usePlayback(pick = (value) => value) {
  const [, redraw] = useState(null);
  const value = pick(playback);
  useEffect(() => {
    let last = value;
    const check = () => {
      const next = pick(playback);
      if (next === last) return;
      last = next;
      redraw({});
    };
    check();
    return subscribePlayback(check);
  }, []);
  return value;
}
