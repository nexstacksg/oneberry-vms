/**
 * What the live tiles of this workstation show, so that other pages and
 * windows of this browser can tell. Nothing is sent to the server.
 */

import { useEffect, useState } from 'preact/hooks';

const CHANNEL = 'oneberry-live-sessions';
const SHARE_MS = 5000;
// A window that stopped reporting (closed, asleep) is forgotten after this
export const SESSION_EXPIRY_MS = 15000;

const windowId = Math.random().toString(36).slice(2);
const own = new Map(); // tile key -> { cameraUuid, ...player }
const others = new Map(); // window id -> { at, tiles }
const listeners = new Set();
let channel = null;
let shareTimer = null;

const notify = () => [...listeners].forEach((listener) => listener());

function share() {
  if (own.size && !shareTimer) shareTimer = window.setInterval(share, SHARE_MS);
  if (!own.size) {
    window.clearInterval(shareTimer);
    shareTimer = null;
  }
  channel?.postMessage({ from: windowId, tiles: [...own.values()] });
}

function openChannel() {
  if (channel || typeof BroadcastChannel === 'undefined') return;
  channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = ({ data }) => {
    if (data?.ask) {
      if (own.size) share();
      return;
    }
    if (!data?.from || !Array.isArray(data.tiles)) return;
    if (data.tiles.length) others.set(data.from, { at: Date.now(), tiles: data.tiles });
    else others.delete(data.from);
    notify();
  };
}

/** player: what the tile shows (see live-health.js), or null when it is gone */
export function reportLiveSession(tileId, cameraUuid, player) {
  openChannel();
  if (player) own.set(tileId, { cameraUuid, ...player });
  else own.delete(tileId);
  share();
  notify();
}

const ORDER = ['streaming', 'stalled', 'reconnecting', 'unavailable', 'connecting', 'inactive'];

/** The best live view of a camera on this workstation, or null */
export function getLiveSession(cameraUuid, now = Date.now()) {
  const tiles = [...own.values()];
  others.forEach(({ at, tiles: list }) => { if (now - at < SESSION_EXPIRY_MS) tiles.push(...list); });
  return tiles.filter((tile) => tile.cameraUuid === cameraUuid)
    .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state))[0] || null;
}

export function useLiveSession(cameraUuid) {
  const [session, setSession] = useState(() => getLiveSession(cameraUuid));
  useEffect(() => {
    openChannel();
    const update = () => setSession((last) => {
      const next = getLiveSession(cameraUuid);
      return JSON.stringify(last) === JSON.stringify(next) ? last : next;
    });
    listeners.add(update);
    if (listeners.size === 1) channel?.postMessage({ ask: true });
    update();
    const timer = window.setInterval(update, SHARE_MS);
    return () => {
      listeners.delete(update);
      window.clearInterval(timer);
    };
  }, [cameraUuid]);
  return session;
}
