/**
 * Camera and recording status from the server, shared by everything on the
 * page: one request serves all tiles. It asks while something listens and the
 * page is visible. The server answers only for cameras this user may watch.
 */

import { useEffect, useState } from 'preact/hooks';
import { fetchJSON } from '../fetch-utils.js';

const POLL_MS = 5000;

let rows = new Map();
let receivedAt = 0;
let timer = null;
let isLoading = false;
const listeners = new Set();
// They read what others ask for
const onlookers = new Set();

const notify = () => [...listeners].forEach((listener) => listener());

export function getCameraStatus(cameraUuid) {
  return {
    row: rows.get(cameraUuid) || null,
    ageMs: receivedAt ? Date.now() - receivedAt : Infinity,
  };
}

function setRows(data) {
  rows = new Map(data.map((row) => [row.camera_uuid, row]));
  receivedAt = Date.now();
}

/** A page that asks the server for the status itself shares the answer here */
export function provideCameraStatus(data) {
  if (!Array.isArray(data)) return;
  setRows(data);
  onlookers.forEach((listener) => listener());
  notify();
}

export async function refreshCameraStatus() {
  if (isLoading) return;
  isLoading = true;
  window.clearTimeout(timer);
  try {
    const data = await fetchJSON('/api/streams?status_only=true', { timeout: 4500, retries: 0, cache: 'no-store' });
    if (Array.isArray(data)) setRows(data);
  } catch (error) {
    // No longer allowed to know. Otherwise the last answer simply grows old.
    if (error?.status === 401 || error?.status === 403) {
      rows = new Map();
      receivedAt = 0;
    }
  }
  isLoading = false;
  notify();
  schedule();
}

function schedule() {
  window.clearTimeout(timer);
  timer = listeners.size && !document.hidden ? window.setTimeout(refreshCameraStatus, POLL_MS) : null;
}

const onWake = () => { if (!document.hidden) refreshCameraStatus(); };

export function subscribeCameraStatus(listener) {
  listeners.add(listener);
  if (listeners.size === 1) {
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('online', onWake);
    if (getCameraStatus('').ageMs > POLL_MS) refreshCameraStatus();
    else schedule();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    document.removeEventListener('visibilitychange', onWake);
    window.removeEventListener('online', onWake);
    window.clearTimeout(timer);
  };
}

/** ask: false reads what the page already asks for */
export function useCameraStatus(cameraUuid, { ask = true } = {}) {
  const [status, setStatus] = useState(() => getCameraStatus(cameraUuid));
  useEffect(() => {
    const update = () => setStatus(getCameraStatus(cameraUuid));
    update();
    if (ask) return subscribeCameraStatus(update);
    onlookers.add(update);
    return () => onlookers.delete(update);
  }, [ask, cameraUuid]);
  return status;
}
