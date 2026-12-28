/**
 * Camera and recording status from the server, shared by everything on the
 * page: tiles, camera list and sidebar read the same answer, so they change
 * together. One request serves all. It asks while something listens and the page
 * is visible. The server answers only for cameras this user may watch.
 *
 * An answer grows old. Everyone is told when it does, whether requests fail,
 * hang or are not made; its times then only tell about the past.
 */

import { useEffect, useState } from 'preact/hooks';
import { fetchJSON } from '../fetch-utils.js';
import { FEED_STALE_MS } from './live-health.js';

const POLL_MS = 5000;
// Requests that tiles ask for are at least this far apart
const HURRY_MS = 1000;
const TIMEOUT_MS = 4500;

let rows = new Map();
let receivedAt = 0;
let requestedAt = 0; // of the answer in rows
let isDenied = false;
let pending = null; // the only request whose answer counts
let lastRequestAt = 0;
let isHurried = false;
let timer = null;
let expiryTimer = null;
const listeners = new Set();

const notify = () => [...listeners].forEach((listener) => listener());
const ageMs = () => (receivedAt ? Date.now() - receivedAt : Infinity);

export function getCameraStatus(cameraUuid) {
  return { row: rows.get(cameraUuid) || null, ageMs: ageMs() };
}

/** Everything at once, for a list. isStale: no longer says anything about now */
export function getCameraFeed() {
  return { rows, requestedAt, receivedAt, isDenied, isStale: ageMs() > FEED_STALE_MS };
}

// One clock for the whole page: all rows arrive together and expire together
function watchExpiry() {
  window.clearTimeout(expiryTimer);
  expiryTimer = null;
  if (!receivedAt || !listeners.size) return;
  const left = FEED_STALE_MS - ageMs();
  if (left < 0) return;
  expiryTimer = window.setTimeout(() => {
    if (ageMs() > FEED_STALE_MS) notify();
    else watchExpiry();
  }, left + 1);
}

function forget() {
  rows = new Map();
  receivedAt = 0;
  requestedAt = 0;
}

/** force: a request under way is too old already, take only a newer answer */
export async function refreshCameraStatus({ force = false } = {}) {
  if (pending && !force) return;
  const request = { at: Date.now() };
  pending = request;
  lastRequestAt = request.at;
  isHurried = false;
  window.clearTimeout(timer);
  try {
    const data = await fetchJSON('/api/streams?status_only=true', { timeout: TIMEOUT_MS, retries: 0, cache: 'no-store' });
    if (pending !== request) return;
    if (Array.isArray(data)) {
      rows = new Map(data.map((row) => [row.camera_uuid, row]));
      receivedAt = Date.now();
      requestedAt = request.at;
      isDenied = false;
      watchExpiry();
    }
  } catch (error) {
    if (pending !== request) return;
    // No longer allowed to know. Otherwise the last answer simply grows old.
    if (error?.status === 401 || error?.status === 403) {
      forget();
      isDenied = true;
    }
  }
  pending = null;
  notify();
  schedule();
}

function schedule() {
  window.clearTimeout(timer);
  timer = null;
  if (!listeners.size || document.hidden) return;
  const wait = isHurried ? HURRY_MS - (Date.now() - lastRequestAt) : POLL_MS;
  timer = window.setTimeout(refreshCameraStatus, Math.max(0, wait));
}

/** A tile saw its picture stop or come back: do not wait for the next poll */
export function hurryCameraStatus() {
  if (isHurried) return;
  isHurried = true;
  if (!pending) schedule();
}

/** Another account, or none: what the last one was told is not for this one */
export function resetCameraStatus() {
  forget();
  isDenied = false;
  pending = null;
  notify();
  if (listeners.size && !document.hidden) refreshCameraStatus({ force: true });
}

const onWake = () => {
  if (document.hidden) return;
  // Timers stood still: whatever is too old by now says so before the answer comes
  notify();
  refreshCameraStatus();
};
const onStorage = ({ key, oldValue, newValue }) => {
  if (key === 'username' && oldValue !== newValue) resetCameraStatus();
};
// Shown again from the browser's memory, perhaps after a logout
const onPageShow = ({ persisted }) => { if (persisted) resetCameraStatus(); };
const WAKERS = [['online', onWake], ['storage', onStorage], ['pageshow', onPageShow]];

export function subscribeCameraStatus(listener) {
  listeners.add(listener);
  if (listeners.size === 1) {
    document.addEventListener('visibilitychange', onWake);
    WAKERS.forEach(([name, handler]) => window.addEventListener(name, handler));
    watchExpiry();
    if (ageMs() > POLL_MS) refreshCameraStatus();
    else schedule();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    document.removeEventListener('visibilitychange', onWake);
    WAKERS.forEach(([name, handler]) => window.removeEventListener(name, handler));
    window.clearTimeout(timer);
    window.clearTimeout(expiryTimer);
    timer = expiryTimer = null;
  };
}

export function useCameraStatus(cameraUuid) {
  const [status, setStatus] = useState(() => getCameraStatus(cameraUuid));
  useEffect(() => {
    const update = () => setStatus(getCameraStatus(cameraUuid));
    update();
    return subscribeCameraStatus(update);
  }, [cameraUuid]);
  return status;
}
