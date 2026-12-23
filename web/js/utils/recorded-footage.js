/**
 * Recordings of each camera, loaded in blocks of a few hours and shared by the
 * Live View timeline and the tiles that play them.
 */

import { fetchJSON } from '../fetch-utils.js';
import { findFootageAt, mergeFootage } from './live-timeline.js';

const BLOCK_SECONDS = 3 * 3600;
const MAX_BLOCKS_PER_CAMERA = 40;
const OLD_BLOCK_MAX_AGE_MS = 5 * 60 * 1000;
const RECENT_BLOCK_MAX_AGE_MS = 10 * 1000;
// A recent block is refreshed from this long before it was last loaded
const REFRESH_OVERLAP_SECONDS = 5 * 60;
// Cameras per request (INVESTIGATION_TIMELINE_MAX_CAMERAS in the server)
const MAX_CAMERAS_PER_REQUEST = 64;
// How far ahead to look for the next footage after a gap
const MAX_BLOCKS_AHEAD = 8;

const cameras = new Map();
const listeners = new Set();
let serverOffset = 0;
let version = 0;
let uuids = new Map();
let queue = new Map();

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
  version += 1;
}

/** Goes up whenever recordings were loaded */
export function getFootageVersion() {
  return version;
}

/** The cameras by name; with their UUID many can be loaded in one request */
export function setFootageCameras(streams) {
  uuids = new Map(streams.filter((stream) => stream.camera_uuid)
    .map((stream) => [stream.name, stream.camera_uuid.toLowerCase()]));
}

const REQUEST_OPTIONS = { timeout: 20000, retries: 1, retryDelay: 1000 };

async function requestOne(camera, start, end) {
  const data = await fetchJSON(`/api/timeline/segments?stream=${encodeURIComponent(camera)}` +
    `&start=${encodeURIComponent(new Date(start * 1000).toISOString())}` +
    `&end=${encodeURIComponent(new Date(end * 1000).toISOString())}`, REQUEST_OPTIONS);
  return (Array.isArray(data?.segments) ? data.segments : [])
    .filter((segment) => Number.isFinite(segment.start_timestamp) && Number.isFinite(segment.end_timestamp));
}

async function requestMany(items, start, end) {
  let data;
  try {
    data = await fetchJSON('/api/investigations/timeline', {
      ...REQUEST_OPTIONS,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        camera_uuids: items.map((item) => item.uuid),
        start_time: start,
        end_time: end,
        compact: true,
        skip_unavailable: true,
      }),
    });
  } catch (error) {
    items.forEach((item) => item.reject(error));
    return;
  }
  const tracks = new Map((data?.tracks || []).map((track) => [track.camera_uuid.toLowerCase(), track]));
  const refused = new Map((data?.unavailable || []).map((item) => [item.camera_uuid.toLowerCase(), item.status]));
  items.forEach((item) => {
    const track = tracks.get(item.uuid);
    if (track && !track.aggregated) {
      item.resolve(track.segments.map(([id, from, to, recording]) => (
        { id, start_timestamp: from, end_timestamp: to, in_progress: Boolean(recording) }
      )));
    } else if (track) {
      // Too many clips for the shared request
      requestOne(item.camera, start, end).then(item.resolve, item.reject);
    } else {
      item.reject(Object.assign(new Error('Recordings not available'), { status: refused.get(item.uuid) }));
    }
  });
}

function sendQueue() {
  const groups = queue;
  queue = new Map();
  groups.forEach(({ start, end, items }) => {
    for (let index = 0; index < items.length; index += MAX_CAMERAS_PER_REQUEST) {
      requestMany(items.slice(index, index + MAX_CAMERAS_PER_REQUEST), start, end);
    }
  });
}

/** Cameras asked for at the same moment, for the same time, share a request */
function requestSegments(camera, start, end) {
  const uuid = uuids.get(camera);
  if (!uuid) return requestOne(camera, start, end);
  return new Promise((resolve, reject) => {
    if (queue.size === 0) window.setTimeout(sendQueue, 0);
    const key = `${start}-${end}`;
    if (!queue.has(key)) queue.set(key, { start, end, items: [] });
    queue.get(key).items.push({ camera, uuid, resolve, reject });
  });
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
    const isRefused = block.error?.status === 403 || block.error?.status === 404;
    const allowed = isOld || isRefused ? OLD_BLOCK_MAX_AGE_MS : (maxAge ?? RECENT_BLOCK_MAX_AGE_MS);
    if (Date.now() - block.loadedAt < allowed) return Promise.resolve();
  }

  const next = block || { segments: [], loadedAt: 0, error: null };
  blocks.set(index, next);
  // Only the end of a recent block changes
  const isRefresh = next.loadedAt > 0 && !next.error && Date.now() - next.loadedAt < OLD_BLOCK_MAX_AGE_MS;
  const from = isRefresh
    ? Math.min(end - 60, Math.max(start, Math.floor((next.loadedAt / 1000 + serverOffset - REFRESH_OVERLAP_SECONDS) / 60) * 60))
    : start;
  next.promise = requestSegments(camera, from, end)
    .then((segments) => {
      const known = from > start
        ? next.segments.filter((segment) => !segment.in_progress && segment.end_timestamp <= from) : [];
      next.segments = [...known, ...segments];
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
      version += 1;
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

const spansCache = new Map();

/**
 * Continuous footage of a camera in the blocks around two times. The clip being
 * recorded has no end yet (Infinity).
 */
export function getFootageSpans(camera, start, end) {
  const first = blockOf(start);
  const last = blockOf(Math.min(end, recordingNow()));
  const blocks = cameras.get(camera);
  let stamp = '';
  for (let index = first; index <= last; index += 1) stamp += `${blocks?.get(index)?.loadedAt || 0},`;
  const key = `${camera}|${first}|${last}`;
  const cached = spansCache.get(key);
  if (cached?.stamp === stamp) return cached.result;
  const { segments, loaded, error } = getFootage(camera, first * BLOCK_SECONDS, (last + 1) * BLOCK_SECONDS - 1);
  const result = { spans: mergeFootage(segments, Infinity), loaded, error };
  if (spansCache.size > 500) spansCache.clear();
  spansCache.set(key, { stamp, result });
  return result;
}

/** The clip to play at a time when it is already known, without waiting */
export function findLoadedClip(camera, time) {
  const { segments, loaded, error } = getFootage(camera, time, time);
  return loaded && !error ? findFootageAt(segments, time).segment : null;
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
