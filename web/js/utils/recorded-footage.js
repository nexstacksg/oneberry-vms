/**
 * Recordings of each camera, loaded in blocks of a few hours and shared by the
 * Live View timeline and the tiles that play them.
 */

import { fetchJSON } from '../fetch-utils.js';
import { findFootageAt } from './live-timeline.js';

const BLOCK_SECONDS = 3 * 3600;
const MAX_BLOCKS_PER_CAMERA = 40;
const OLD_BLOCK_MAX_AGE_MS = 5 * 60 * 1000;
const RECENT_BLOCK_MAX_AGE_MS = 10 * 1000;
// How far ahead to look for the next footage after a gap
const MAX_BLOCKS_AHEAD = 8;

const cameras = new Map();
const listeners = new Set();
let serverOffset = 0;

/** Now, by the clock of the server that makes the recordings */
export function recordingNow() {
  return Date.now() / 1000 + serverOffset;
}

export function subscribeFootage(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function clearFootage() {
  cameras.clear();
}

const blockOf = (time) => Math.floor(time / BLOCK_SECONDS);

function loadBlock(camera, index, maxAge) {
  let blocks = cameras.get(camera);
  if (!blocks) {
    blocks = new Map();
    cameras.set(camera, blocks);
  }
  const start = index * BLOCK_SECONDS;
  const end = start + BLOCK_SECONDS;
  const block = blocks.get(index);
  if (block?.promise) return block.promise;
  if (block) {
    // A block is final once it was loaded well after its end
    const isOld = block.loadedAt / 1000 > end + 7200 && !block.error;
    const allowed = isOld ? OLD_BLOCK_MAX_AGE_MS : (maxAge ?? RECENT_BLOCK_MAX_AGE_MS);
    if (Date.now() - block.loadedAt < allowed) return Promise.resolve();
  }

  const next = block || { segments: [], loadedAt: 0, error: null };
  blocks.set(index, next);
  const url = `/api/timeline/segments?stream=${encodeURIComponent(camera)}` +
    `&start=${encodeURIComponent(new Date(start * 1000).toISOString())}` +
    `&end=${encodeURIComponent(new Date(end * 1000).toISOString())}`;
  next.promise = fetchJSON(url, { timeout: 20000, retries: 1, retryDelay: 1000 })
    .then((data) => {
      next.segments = (Array.isArray(data?.segments) ? data.segments : [])
        .filter((segment) => Number.isFinite(segment.start_timestamp) && Number.isFinite(segment.end_timestamp));
      next.error = null;
      // The server ends the clip being recorded at its own "now"
      const recording = next.segments.find((segment) => segment.in_progress);
      if (recording) {
        const offset = recording.end_timestamp - Date.now() / 1000;
        serverOffset = Math.abs(offset) > 3 ? offset : 0;
      }
    })
    .catch((error) => { next.error = error; })
    .finally(() => {
      next.promise = null;
      next.loadedAt = Date.now();
      if (blocks.size > MAX_BLOCKS_PER_CAMERA) {
        const oldest = [...blocks].filter(([, item]) => !item.promise)
          .sort((a, b) => a[1].loadedAt - b[1].loadedAt)[0];
        if (oldest) blocks.delete(oldest[0]);
      }
      listeners.forEach((listener) => listener(camera));
    });
  return next.promise;
}

/** Load what is missing or out of date between two times */
export function loadFootage(camera, start, end, maxAge) {
  const last = blockOf(Math.min(end, recordingNow()));
  const waiting = [];
  for (let index = blockOf(start); index <= last; index += 1) waiting.push(loadBlock(camera, index, maxAge));
  return Promise.all(waiting);
}

/** Recordings loaded so far between two times, oldest first */
export function getFootage(camera, start, end) {
  const blocks = cameras.get(camera);
  const last = blockOf(Math.min(end, recordingNow()));
  const byId = new Map();
  let loaded = true;
  let error = null;
  for (let index = blockOf(start); index <= last; index += 1) {
    const block = blocks?.get(index);
    if (!block?.loadedAt) loaded = false;
    error = block?.error || error;
    block?.segments.forEach((segment) => {
      // The same clip can be in two blocks, one of them older
      const known = byId.get(segment.id);
      if (!known || (known.in_progress && !segment.in_progress)) byId.set(segment.id, segment);
    });
  }
  const segments = [...byId.values()].sort((a, b) => a.start_timestamp - b.start_timestamp);
  return { segments, loaded, error };
}

/**
 * The clip to play at a time, or the gap around it. Throws when the
 * recordings can't be loaded.
 */
export async function resolveFootage(camera, time) {
  const from = time - BLOCK_SECONDS;
  await loadFootage(camera, from, time);
  let end = time;
  let result = null;
  for (let ahead = 0; ahead <= MAX_BLOCKS_AHEAD; ahead += 1) {
    const { segments, error } = getFootage(camera, from, end);
    if (error) throw error;
    result = findFootageAt(segments, time);
    if (result.segment || result.gap.end !== null || end >= recordingNow()) break;
    end = (blockOf(end) + 1) * BLOCK_SECONDS + 1;
    await loadFootage(camera, time, end);
  }
  return result;
}
