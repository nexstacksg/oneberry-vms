/**
 * What the live tiles of this workstation show, so that other pages and
 * windows of this browser can tell. Nothing is sent to the server.
 */

import { useEffect, useState } from 'preact/hooks';

const CHANNEL = 'oneberry-live-sessions';
const SHARE_MS = 5000;
// Tiles that change at about the same time go out in one message
const BATCH_MS = 200;
// A window that stopped reporting (closed, asleep) is forgotten after this
export const SESSION_EXPIRY_MS = 15000;

const windowId = Math.random().toString(36).slice(2);
const own = new Map(); // tile key -> { cameraUuid, ...player }
const others = new Map(); // window id -> { at, account, tiles }
const listeners = new Map(); // camera uuid -> Set of listeners
let byCamera = null; // camera uuid -> tiles, made when needed
let channel = null;
let batchTimer = null;
let clock = null; // the only one, for all cameras

// Windows of another account, or from before a logout, are not for this one
let owner = null;
let generation = 0;
export const liveSessionGeneration = () => generation;

const storedAccount = () => {
  try {
    return window.localStorage?.getItem('username') || '';
  } catch {
    return '';
  }
};

function changed(cameraUuid) {
  byCamera = null;
  const told = cameraUuid === undefined ? [...listeners.values()] : [listeners.get(cameraUuid) || []];
  told.forEach((group) => [...group].forEach((listener) => listener()));
}

function send(tiles = [...own.values()]) {
  window.clearTimeout(batchTimer);
  batchTimer = null;
  if (owner && storedAccount() === owner) channel?.postMessage({ from: windowId, account: owner, tiles });
}
const sendSoon = () => { batchTimer ||= window.setTimeout(send, BATCH_MS); };

function onClock() {
  if (own.size) send();
  const now = Date.now();
  const count = others.size;
  others.forEach(({ at }, from) => { if (now - at >= SESSION_EXPIRY_MS) others.delete(from); });
  if (others.size !== count) changed();
}

function keepClock() {
  const isNeeded = own.size > 0 || listeners.size > 0;
  if (isNeeded && !clock) clock = window.setInterval(onClock, SHARE_MS);
  if (!isNeeded && clock) {
    window.clearInterval(clock);
    clock = null;
  }
}

// Only a verified session can open a channel. A storage event can retire it,
// but must never transfer the old window's players to another user.
export function resetLiveSessions() {
  generation += 1;
  send([]);
  channel?.close?.();
  channel = null;
  owner = null;
  own.clear();
  others.clear();
  keepClock();
  changed();
}

let watching = false;
export function setLiveAccount(username) {
  if (!username) {
    resetLiveSessions();
    return;
  }
  if (owner === username) return;
  if (owner) resetLiveSessions();
  owner = username;
  if (!watching) {
    watching = true;
    window.addEventListener('pagehide', () => { if (own.size) send([]); });
    window.addEventListener('pageshow', () => {
      if (owner && storedAccount() !== owner) resetLiveSessions();
      else if (own.size) sendSoon();
    });
    window.addEventListener('storage', ({ key }) => {
      if (key === 'username' || key === null) resetLiveSessions();
    });
  }
  if (typeof BroadcastChannel === 'undefined') return;
  const active = new BroadcastChannel(`${CHANNEL}:${owner}`);
  channel = active;
  channel.onmessage = ({ data }) => {
    if (active !== channel || storedAccount() !== owner) return;
    if (data?.ask) {
      if (own.size) sendSoon();
      return;
    }
    if (!data?.from || !Array.isArray(data.tiles)) return;
    if (data.tiles.length && data.account === owner) others.set(data.from, { at: Date.now(), account: data.account, tiles: data.tiles });
    else if (!others.delete(data.from)) return;
    changed();
  };
  if (listeners.size) channel.postMessage({ ask: true });
  if (own.size) sendSoon();
}

/** Ignore late callbacks from players mounted before logout. */
export function reportLiveSession(tileId, cameraUuid, player, mounted = generation) {
  if (mounted !== generation) return;
  const last = own.get(tileId);
  if (player) own.set(tileId, { cameraUuid, ...player });
  else if (!own.delete(tileId)) return;
  keepClock();
  sendSoon();
  changed(cameraUuid);
  if (last && last.cameraUuid !== cameraUuid) changed(last.cameraUuid);
}

const ORDER = ['streaming', 'unverified', 'stalled', 'reconnecting', 'unavailable', 'connecting', 'inactive'];

function indexTiles() {
  byCamera = new Map();
  const add = (tile) => {
    const tiles = byCamera.get(tile.cameraUuid);
    if (tiles) tiles.push(tile);
    else byCamera.set(tile.cameraUuid, [tile]);
  };
  own.forEach(add);
  const present = owner;
  others.forEach(({ account: owner, tiles }) => { if (owner === present) tiles.forEach(add); });
  byCamera.forEach((tiles) => tiles.sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state)));
}

/** The best live view of a camera on this workstation, or null */
export function getLiveSession(cameraUuid) {
  if (!byCamera) indexTiles();
  return byCamera.get(cameraUuid)?.[0] || null;
}

/** listener: called when what is known about this camera may have changed */
export function subscribeLiveSession(cameraUuid, listener) {
  const isFirst = listeners.size === 0;
  if (!listeners.has(cameraUuid)) listeners.set(cameraUuid, new Set());
  listeners.get(cameraUuid).add(listener);
  if (isFirst) channel?.postMessage({ ask: true });
  keepClock();
  return () => {
    const group = listeners.get(cameraUuid);
    group?.delete(listener);
    if (group && !group.size) listeners.delete(cameraUuid);
    keepClock();
  };
}

export function useLiveSession(cameraUuid) {
  const [session, setSession] = useState(() => getLiveSession(cameraUuid));
  useEffect(() => {
    const update = () => setSession((last) => {
      const next = getLiveSession(cameraUuid);
      return JSON.stringify(last) === JSON.stringify(next) ? last : next;
    });
    update();
    return subscribeLiveSession(cameraUuid, update);
  }, [cameraUuid]);
  return session;
}
