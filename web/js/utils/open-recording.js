/**
 * The clip a camera is recording right now, as far as it can be played already.
 * Only fragmented recordings can be played before they are finished; for others
 * the server says so and the tile waits, as it always did.
 */

import { fetchJSON } from '../fetch-utils.js';
import { CLIP_JOIN_SECONDS } from './live-timeline.js';
import { getFootage, recordingNow } from './recorded-footage.js';

const FRESH_MS = 1000;
// How long to believe that a clip can't be played yet
const UNAVAILABLE_MS = 15000;
// A clip that has only just begun has nothing to play yet, but soon will
const NEW_CLIP_SECONDS = 20;
const NEW_CLIP_MS = 1500;
const MAX_CLIPS = 256;

// By clip id: { clip, checkedAt, promise }. clip is null when it can't be played
const known = new Map();

export function clearOpenClips() {
  known.clear();
}

/** The clip being recorded around a time, from the footage loaded so far */
function recordingAt(camera, time) {
  return getFootage(camera, time, time).segments
    .find((segment) => segment.in_progress && segment.start_timestamp <= time + CLIP_JOIN_SECONDS) || null;
}

/**
 * Ask how much of the clip being recorded is ready. Resolves to a clip that ends
 * where its media ends, or null.
 */
export async function loadOpenClip(camera, time) {
  const segment = recordingAt(camera, time);
  if (!segment) return null;
  let entry = known.get(segment.id);
  if (entry?.promise) return entry.promise;
  const isNew = recordingNow() - segment.start_timestamp < NEW_CLIP_SECONDS;
  const maxAge = entry?.clip ? FRESH_MS : isNew ? NEW_CLIP_MS : UNAVAILABLE_MS;
  if (entry && Date.now() - entry.checkedAt < maxAge) return entry.clip;
  if (!entry) {
    entry = { clip: null, checkedAt: 0, promise: null };
    known.set(segment.id, entry);
    if (known.size > MAX_CLIPS) known.delete(known.keys().next().value);
  }
  entry.promise = fetchJSON(`/api/recordings/play/${segment.id}?open=1`, { retries: 0, timeout: 5000 })
    .then((data) => {
      entry.clip = data?.sealed_bytes > 0 && data.duration_ms > 0 ? {
        id: segment.id,
        start_timestamp: segment.start_timestamp,
        end_timestamp: segment.start_timestamp + data.duration_ms / 1000,
        sealed: data.sealed_bytes,
      } : null;
    })
    .catch(() => { entry.clip = null; })
    .then(() => {
      entry.promise = null;
      entry.checkedAt = Date.now();
      return entry.clip;
    });
  return entry.promise;
}

/**
 * The browser couldn't play it. isUnsupported: it can't play this codec, so it
 * needs the converted copy that exists once the clip is finished.
 */
export function rejectOpenClip(id, isUnsupported = false) {
  known.set(id, { clip: null, checkedAt: isUnsupported ? Infinity : Date.now(), promise: null });
}

/** Whether the clip being recorded has to be finished before this browser can play it */
export function needsFinishedClip(camera, time) {
  const segment = recordingAt(camera, time);
  return Boolean(segment) && known.get(segment.id)?.checkedAt === Infinity;
}

/** Up to where the clips being recorded can be played, or null */
export function openEdge(cameras) {
  const now = recordingNow();
  return cameras.reduce((edge, camera) => {
    const segment = recordingAt(camera, now);
    const end = segment && known.get(segment.id)?.clip?.end_timestamp;
    return end ? Math.max(edge ?? -Infinity, end) : edge;
  }, null);
}
