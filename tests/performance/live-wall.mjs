#!/usr/bin/env node
/**
 * Live View wall measurements in a real browser, against an isolated test
 * instance fed by tools/camera-simulator. See live-wall.md.
 *
 * It observes from outside the app (peer connections, sockets, decoded frames,
 * go2rtc consumers, process CPU), so the same script measures any build.
 */
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? fallback : args[at + 1];
};
const scenario = args[0];
const base = option('url', process.env.LIGHTNVR_URL || 'http://127.0.0.1:28080');
const go2rtc = option('go2rtc', 'http://127.0.0.1:21984/go2rtc');
const simulator = option('simulator', 'http://camera-simulator:5174');
const output = path.resolve(option('output', 'build/live-wall'));
const label = option('label', 'run');
const user = process.env.LIVE_WALL_USER || 'admin';
const password = process.env.LIVE_WALL_PASSWORD;
if (!password) throw new Error('Set LIVE_WALL_PASSWORD (test instance only)');

const WALL_CAMERAS = 16;
const wallName = (i) => `wall${String(i + 1).padStart(2, '0')}`;
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/* ---- API ---- */
let cookie = '';
async function api(pathname, { method = 'GET', body } = {}) {
  const response = await fetch(base + pathname, {
    method,
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${pathname}: ${response.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}
async function login(secret = password) {
  const response = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: user, password: secret }),
  });
  if (!response.ok) return false;
  cookie = (response.headers.get('set-cookie') || '').split(';')[0];
  return true;
}

export function gridLayout(id, cameras, count, quality) {
  const side = Math.ceil(Math.sqrt(count));
  return {
    id,
    name: id,
    units: 'cells',
    cellAspect: '16:9',
    cellSpacing: 'none',
    cols: side,
    rows: Math.ceil(count / side),
    tiles: Array.from({ length: count }, (_, i) => ({
      id: `t${i}`,
      camera: cameras[i % cameras.length],
      ...(quality ? { quality } : {}),
      x: i % side,
      y: Math.floor(i / side),
      w: 1,
      h: 1,
    })),
  };
}

async function setup() {
  if (!await login()) {
    if (!await login('admin')) throw new Error('Cannot sign in to the test instance');
    const { id } = await api('/api/auth/verify');
    await api(`/api/auth/users/${id}/password`, { method: 'PUT', body: { old_password: 'admin', new_password: password } });
    await login();
  }
  await api('/api/setup/status', { method: 'POST', body: { complete: true } });
  const rtsp = (name) => `rtsp://camera-simulator:8554/${name}`;
  const cameras = [
    ['cam01', 'cam01_main', 'cam01_low'],
    ['cam02', 'cam02_main', 'cam02_low'],
    ['cam03', 'cam03_main', ''],
    ['cam04', 'cam04_main', 'cam04_low'],
    ...Array.from({ length: WALL_CAMERAS }, (_, i) => [wallName(i), `cam01_main?wall=${i + 1}`, `cam01_low?wall=${i + 1}`]),
  ];
  const existing = new Set((await api('/api/streams')).map((stream) => stream.name));
  for (const [name, main, low] of cameras) {
    if (existing.has(name)) continue;
    await api('/api/streams', {
      method: 'POST',
      body: {
        name, url: rtsp(main), secondary_url: low ? rtsp(low) : '', enabled: true, streaming_enabled: true,
        width: 1920, height: 1080, fps: 25, codec: 'h264', protocol: 0, priority: 5,
        record: false, detection_based_recording: false,
      },
    });
  }
  const wall = Array.from({ length: WALL_CAMERAS }, (_, i) => wallName(i));
  const layouts = [1, 2, 4, 5, 9, 10, 16, 17, 36, 64].map((count) => gridLayout(`wall-${count}`, wall, count));
  layouts.push(gridLayout('mixed-4', ['cam01', 'cam02', 'cam03', 'cam04'], 4));
  layouts.push(gridLayout('mixed-16', ['cam01', 'cam02', 'cam03', 'cam04', ...wall.slice(0, 12)], 16));
  await api('/api/live-layouts', { method: 'PUT', body: { layouts } });
  console.log(`cameras: ${cameras.length}, layouts: ${layouts.map((layout) => layout.id).join(' ')}`);
}

/* ---- What runs inside the page ---- */
function observe() {
  const now = () => performance.timeOrigin + performance.now();
  const sessions = [];
  window.__wall = { sessions, events: [] };
  const Native = window.RTCPeerConnection;
  window.RTCPeerConnection = function Observed(...rest) {
    const pc = new Native(...rest);
    const session = { kind: 'webrtc', source: '', openedAt: now(), closedAt: 0, firstFrameAt: 0, pc };
    sessions.push(session);
    const close = pc.close.bind(pc);
    pc.close = () => { session.closedAt ||= now(); close(); };
    pc.addEventListener('track', (event) => { session.stream = event.streams[0]; });
    return pc;
  };
  window.RTCPeerConnection.prototype = Native.prototype;
  const nativeFetch = window.fetch;
  window.fetch = (input, init) => {
    const url = String(input?.url || input);
    if (url.includes('/api/webrtc?src=')) {
      const session = sessions.find((s) => s.kind === 'webrtc' && s.pc.localDescription?.sdp === init?.body);
      if (session) session.source = decodeURIComponent(url.split('src=')[1]);
    }
    return nativeFetch(input, init);
  };
  const NativeSocket = window.WebSocket;
  window.WebSocket = class extends NativeSocket {
    constructor(url, protocols) {
      super(url, protocols);
      if (!String(url).includes('/api/ws?src=')) return;
      const session = { kind: 'mse', source: decodeURIComponent(String(url).split('src=')[1]), openedAt: now(), closedAt: 0, firstFrameAt: 0, bytes: 0, socket: this };
      sessions.push(session);
      this.addEventListener('message', (event) => { if (event.data?.byteLength) session.bytes += event.data.byteLength; });
      this.addEventListener('close', () => { session.closedAt ||= now(); });
    }
    close(...rest) {
      const session = sessions.find((s) => s.socket === this);
      if (session) session.closedAt ||= now();
      super.close(...rest);
    }
  };
  document.addEventListener('fullscreenchange', () => {
    window.__wall.events.push({ at: now(), type: document.fullscreenElement ? 'fullscreen' : 'fullscreen-exit' });
  });
  window.__wall.sample = async () => {
    const videos = [...document.querySelectorAll('video.video-element')];
    const rows = [];
    for (const session of sessions) {
      const row = { kind: session.kind, source: session.source, openedAt: session.openedAt, closedAt: session.closedAt, frames: null, dropped: 0, bytes: 0, width: 0, height: 0, tile: '' };
      if (session.kind === 'webrtc' && !session.closedAt) {
        (await session.pc.getStats()).forEach((stat) => {
          if (stat.type !== 'inbound-rtp' || stat.kind !== 'video') return;
          row.frames = stat.framesDecoded || 0;
          row.dropped = stat.framesDropped || 0;
          row.bytes = stat.bytesReceived || 0;
          row.width = stat.frameWidth || 0;
          row.height = stat.frameHeight || 0;
          row.decoder = stat.decoderImplementation;
          row.delay = stat.jitterBufferEmittedCount ? stat.jitterBufferDelay / stat.jitterBufferEmittedCount : 0;
        });
        const video = videos.find((v) => v.srcObject && v.srcObject === session.stream);
        row.tile = video?.closest('[data-tile-id]')?.dataset.tileId || (video ? 'hidden' : 'detached');
      } else if (session.kind === 'mse') {
        row.bytes = session.bytes;
      }
      if (row.frames > 0 && !session.firstFrameAt) session.firstFrameAt = now();
      row.firstFrameAt = session.firstFrameAt;
      rows.push(row);
    }
    return { at: now(), heap: performance.memory?.usedJSHeapSize || 0, sessions: rows };
  };
}

/* ---- Process and relay evidence ---- */
const ticksPerSecond = Number(execFileSync('getconf', ['CLK_TCK']));
function processUsage() {
  const totals = { chrome: { cpu: 0, rss: 0 }, go2rtc: { cpu: 0, rss: 0 }, recorder: { cpu: 0, rss: 0 } };
  for (const pid of readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      const key = command.includes(instanceMark) && command.startsWith('go2rtc') ? 'go2rtc'
        : command.includes(instanceMark) && command.includes('/lightnvr') ? 'recorder'
          : command.includes('chrome') && command.includes(profileMark) ? 'chrome' : null;
      if (!key) continue;
      const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
      totals[key].cpu += (Number(fields[11]) + Number(fields[12])) / ticksPerSecond;
      totals[key].rss += Number(fields[21]) * 4096;
    } catch { /* gone */ }
  }
  return { at: Date.now(), ...totals };
}
const instanceMark = option('instance', '/tmp/lstest/');
const profileMark = `live-wall-${process.pid}`;
async function relay() {
  const streams = await (await fetch(`${go2rtc}/api/streams`)).json();
  return Object.fromEntries(Object.entries(streams).map(([name, stream]) => [name, {
    producers: (stream.producers || []).filter((p) => p.receivers?.length).length,
    consumers: (stream.consumers || []).filter((c) => /webrtc|mse|ws/i.test(`${c.format_name || ''} ${c.protocol || ''}`)).length,
  }]));
}
async function simulate(target, action) {
  // The panel only accepts its own loopback name
  const { request } = await import('node:http');
  const at = new URL(simulator);
  await new Promise((resolve, reject) => {
    request({ host: at.hostname, port: at.port, method: 'POST', path: `/api/${target}/${action}`, headers: { Host: '127.0.0.1:5174', 'X-Simulator': '1', 'Content-Length': 0 } },
      (res) => { res.resume(); res.statusCode === 200 ? resolve() : reject(new Error(`simulator ${res.statusCode}`)); }).on('error', reject).end();
  });
}

/* ---- Browser ---- */
async function open({ layout, width, height, query = '', page: file = 'index.html' }) {
  const [name, value] = cookie.split('=');
  const context = await chromium.launchPersistentContext(`/tmp/${profileMark}`, {
    executablePath: option('chrome', process.env.LIVE_WALL_CHROME),
    headless: true,
    viewport: { width, height },
    args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--disable-dev-shm-usage'],
  });
  await context.addCookies([{ name, value, url: base }]);
  await context.addInitScript(observe);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error).slice(0, 200)));
  const openedAt = Date.now();
  await page.goto(`${base}/${file}?layout=${layout}${query}`, { waitUntil: 'domcontentloaded' });
  return { context, page, openedAt, errors, sample: () => page.evaluate(() => window.__wall.sample()) };
}
const isLow = (source) => source.endsWith('__low');
const round = (value, digits = 1) => Number(value.toFixed(digits));
const stats = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  const at = (q) => round(sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)], 0);
  return { n: sorted.length, median: at(0.5), p95: at(0.95), worst: at(1) };
};
const active = (sample) => sample.sessions.filter((session) => !session.closedAt);

function usageBetween(a, b) {
  const seconds = (b.at - a.at) / 1000;
  return Object.fromEntries(['chrome', 'go2rtc', 'recorder'].map((key) => [key, {
    cpuCores: round((b[key].cpu - a[key].cpu) / seconds, 2), rssMiB: round(b[key].rss / 1048576, 0),
  }]));
}
function flow(first, last) {
  const seconds = (last.at - first.at) / 1000;
  const rows = active(last).map((session) => {
    const before = first.sessions.find((s) => s.openedAt === session.openedAt && s.source === session.source);
    return { fps: before ? ((session.frames ?? 0) - (before.frames ?? 0)) / seconds : 0, bytes: before ? session.bytes - before.bytes : 0, dropped: before ? session.dropped - before.dropped : 0, delay: session.delay || 0 };
  });
  return {
    sessions: rows.length,
    megabitsPerSecond: round(rows.reduce((sum, row) => sum + row.bytes, 0) * 8 / seconds / 1e6),
    decodedFps: round(rows.reduce((sum, row) => sum + row.fps, 0), 0),
    decodedFpsPerSession: stats(rows.map((row) => row.fps)),
    droppedFrames: rows.reduce((sum, row) => sum + row.dropped, 0),
    bufferDelayMs: stats(rows.map((row) => row.delay * 1000)),
    frozenSessions: rows.filter((row) => row.fps === 0).length,
  };
}

const scenarios = {
  /** Which stream each tile asks for, how fast it starts, and what it costs. */
  async wall() {
    const count = Number(option('tiles', '16'));
    const [width, height] = option('size', '1920x1080').split('x').map(Number);
    const seconds = Number(option('seconds', '12'));
    const live = await open({ layout: option('layout', `wall-${count}`), width, height });
    try {
      for (let i = 0; i < 60; i++) {
        await sleep(250);
        const sample = await live.sample();
        if (active(sample).length >= count && active(sample).every((s) => s.firstFrameAt || s.kind === 'mse')) break;
      }
      const first = await live.sample();
      const before = processUsage();
      await sleep(seconds * 1000);
      const last = await live.sample();
      const usage = usageBetween(before, processUsage());
      const upstream = await relay();
      const heights = await live.page.$$eval('[data-tile-id] .video-cell', (cells) => cells.map((cell) => Math.round(cell.getBoundingClientRect().height)));
      const everOpened = last.sessions;
      if (option('screenshot')) await live.page.screenshot({ path: path.join(output, option('screenshot')) });
      return {
        tiles: heights.length, viewport: `${width}x${height}`, tileHeight: heights[0],
        requested: { main: everOpened.filter((s) => !isLow(s.source)).length, low: everOpened.filter((s) => isLow(s.source)).length },
        playing: { main: active(last).filter((s) => !isLow(s.source) && s.frames > 0).length, low: active(last).filter((s) => isLow(s.source) && s.frames > 0).length },
        resolutions: [...new Set(active(last).map((s) => `${s.width}x${s.height}`))],
        decoder: [...new Set(active(last).map((s) => s.decoder))],
        firstPictureMs: stats(active(last).filter((s) => s.firstFrameAt).map((s) => s.firstFrameAt - live.openedAt)),
        steady: flow(first, last), usage, heapMiB: round(last.heap / 1048576, 0),
        upstreamFeeds: Object.values(upstream).reduce((sum, stream) => sum + stream.producers, 0),
        errors: live.errors,
      };
    } finally { await live.context.close(); }
  },

  /** Full-screen inspection of one tile, then back to the wall. */
  async focus() {
    const count = Number(option('tiles', '16'));
    const hold = Number(option('hold', '9'));
    const live = await open({ layout: `wall-${count}`, width: 1920, height: 1080 });
    try {
      await sleep(Number(option('settle', '10')) * 1000);
      const wall = await live.sample();
      const enteredAt = Date.now();
      await live.page.locator('[data-tile-id="t5"] video.video-element').first().dblclick();
      const timeline = [];
      let mainAt = 0;
      while (Date.now() - enteredAt < hold * 1000) {
        const sample = await live.sample();
        const open = active(sample);
        const focused = open.filter((s) => s.tile === 't5');
        if (!mainAt && focused.some((s) => !isLow(s.source) && s.frames > 0)) mainAt = Date.now();
        timeline.push({ ms: Date.now() - enteredAt, open: open.length, main: open.filter((s) => !isLow(s.source)).length });
        await sleep(200);
      }
      const before = processUsage();
      await sleep(4000);
      const usage = usageBetween(before, processUsage());
      const consumers = Object.values(await relay()).reduce((sum, stream) => sum + stream.consumers, 0);
      const exitedAt = Date.now();
      await live.page.evaluate(() => document.exitFullscreen());
      const back = [];
      let restoredMs = null;
      while (Date.now() - exitedAt < 20000) {
        await sleep(250);
        const open = active(await live.sample());
        back.push({ ms: Date.now() - exitedAt, open: open.length });
        if (open.length === count && open.every((s) => s.frames > 0)) { restoredMs = Date.now() - exitedAt; break; }
      }
      const firstRelease = timeline.find((entry) => entry.open < active(wall).length);
      return {
        tiles: count, before: active(wall).length, focusMainMs: mainAt ? mainAt - enteredAt : null,
        openWhileFocused: timeline.at(-1), firstReleaseMs: firstRelease?.ms ?? null,
        relayConsumersWhileFocused: consumers, usageWhileFocused: usage, restoredMs, errors: live.errors,
        timeline: timeline.filter((_, i) => i % 5 === 0), back,
      };
    } finally {
      await live.context.close();
    }
  },

  /** Stop simulator profiles, restore them, and time warning and recovery. */
  async outage() {
    const target = option('target', 'cam01');
    const outage = Number(option('outage', '5'));
    const wait = Number(option('wait', '90'));
    const live = await open({ layout: option('layout', 'mixed-4'), width: 1280, height: 720 });
    const camera = target.split('_')[0];
    const tile = option('tile', { cam01: 't0', cam02: 't1', cam03: 't2', cam04: 't3' }[camera]);
    const read = async () => {
      const sample = await live.sample();
      const text = await live.page.locator(`[data-tile-id="${tile}"]`).innerText().catch(() => '');
      const health = await live.page.locator(`[data-tile-id="${tile}"] [data-live-state]`).first().getAttribute('data-live-state', { timeout: 100 }).catch(() => null);
      return { sample, text: text.replace(/\s+/g, ' ').trim(), health };
    };
    try {
      await sleep(12000);
      const opened = (await live.sample()).sessions.length;
      await simulate(target, 'stop');
      const stoppedAt = Date.now();
      let warnedMs = null; let restoredAt = 0; let recoveredMs = null; let last = null; const log = [];
      let frames = new Map(); let movedAt = Date.now(); let frozeAt = 0;
      while (Date.now() - stoppedAt < (outage + wait) * 1000) {
        const { sample, text, health } = await read();
        const mine = active(sample).filter((s) => s.tile === tile);
        let moved = false;
        for (const s of mine) {
          const previous = frames.get(s.openedAt) ?? 0;
          if ((s.frames ?? 0) > previous) moved = true;
          frames.set(s.openedAt, s.frames ?? 0);
        }
        if (moved) movedAt = Date.now();
        if (!frozeAt && Date.now() - movedAt > 1500) frozeAt = movedAt;
        const warned = /signal|retry|reconnect|frozen|interrupt|unavailable|no new picture|lost|failed/i.test(text) || ['stalled', 'reconnecting', 'unavailable', 'degraded'].includes(health);
        if (frozeAt && warnedMs === null && warned) warnedMs = Date.now() - frozeAt;
        const state = `${mine.map((s) => s.source).join(',')}|${health}|${moved}`;
        if (state !== last && log.length < 60) log.push({ ms: Date.now() - stoppedAt, sources: mine.map((s) => s.source), health, moving: moved, text: text.slice(0, 120) });
        last = state;
        if (!restoredAt && Date.now() - stoppedAt >= outage * 1000) { await simulate(target, 'start'); restoredAt = Date.now(); }
        // Fresh pictures again, and still coming a second later
        if (restoredAt && moved && movedAt > restoredAt + 300 && frozeAt) {
          await sleep(1000);
          const again = active((await read()).sample).filter((s) => s.tile === tile);
          if (again.some((s) => (s.frames ?? 0) > (frames.get(s.openedAt) ?? 0))) { recoveredMs = movedAt - restoredAt; break; }
        }
        await sleep(300);
      }
      const end = await live.sample();
      return {
        target, outageSeconds: outage, froze: Boolean(frozeAt), warnedMs, recoveredMs,
        sessionsOpenedDuring: end.sessions.length - opened,
        otherTilesReopened: end.sessions.slice(opened).filter((s) => s.tile && s.tile !== tile && s.tile !== 'detached').length,
        errors: live.errors, log,
      };
    } finally {
      await simulate(target, 'start').catch(() => {});
      await live.context.close();
    }
  },

  /** Break something for a while and time how a whole wall recovers: network, relay, relay-hang, frozen-tab. */
  async fault() {
    const kind = option('kind', 'network');
    const seconds = Number(option('outage', '20'));
    const wait = Number(option('wait', '60'));
    const count = Number(option('tiles', '9'));
    const live = await open({ layout: `wall-${count}`, width: 1920, height: 1080 });
    const faults = await startFaults(live);
    if (!faults[kind]) throw new Error(`Kind: ${Object.keys(faults).join(', ')}`);
    try {
      await sleep(12000);
      const before = await live.sample();
      const start = Date.now();
      const end = await faults[kind](seconds);
      const problems = new Set();
      const look = async () => (await live.page.locator('[data-problem]').evaluateAll((items) => items.map((item) => item.dataset.problem))).filter(Boolean).forEach((item) => problems.add(item));
      while (Date.now() - start < seconds * 1000) { if (kind !== 'frozen-tab') await look(); await sleep(500); }
      await end?.();
      const endedAt = Date.now();
      let previous = await live.sample();
      let recoveredMs = null;
      while (Date.now() - endedAt < wait * 1000) {
        await sleep(700);
        await look();
        const now = await live.sample();
        const moving = active(now).filter((s) => s.frames > (previous.sessions.find((p) => p.openedAt === s.openedAt)?.frames ?? 0) && s.tile.startsWith('t'));
        previous = now;
        if (new Set(moving.map((s) => s.tile)).size === count) { recoveredMs = Date.now() - endedAt; break; }
      }
      await sleep(3000);
      const last = await live.sample();
      return {
        kind, tiles: count, seconds, recoveredMs, problemsShown: [...problems],
        sessionsOpenedDuring: last.sessions.length - before.sessions.length, openAtEnd: active(last).length,
        errors: live.errors,
      };
    } finally { await live.context.close(); }
  },

  /** MSE and HLS viewing: does every tile play, and does it come back after the relay dies? */
  async protocols() {
    const mode = option('mode', 'mse');
    const count = Number(option('tiles', '4'));
    const wait = Number(option('wait', '45'));
    const live = await open({ layout: `wall-${count}`, width: 1280, height: 720, page: 'hls.html', query: mode === 'mse' ? '&mode=mse' : '' });
    const read = () => live.page.locator('[data-tile-id]').evaluateAll((tiles) => tiles.map((tile) => {
      const video = [...tile.querySelectorAll('video')].find((v) => v.videoWidth > 0);
      return { at: video?.currentTime ?? 0, frames: video?.getVideoPlaybackQuality().totalVideoFrames ?? 0, size: video ? `${video.videoWidth}x${video.videoHeight}` : '' };
    }));
    const untilMoving = async (limit) => {
      const start = Date.now();
      let previous = await read();
      while (Date.now() - start < limit * 1000) {
        await sleep(700);
        const now = await read();
        if (now.length === count && now.every((tile, i) => previous[i] && tile.at > previous[i].at && tile.frames !== previous[i].frames)) return Date.now() - start;
        previous = now;
      }
      return null;
    };
    const faults = await startFaults(live);
    try {
      const playingMs = await untilMoving(wait);
      await sleep(5000);
      const sizes = [...new Set((await read()).map((tile) => tile.size))];
      await faults.relay();
      await sleep(4000);
      const recoveredMs = await untilMoving(wait);
      return { mode, tiles: count, playingMs, sizes, recoveredMs: recoveredMs === null ? null : recoveredMs + 4000, atEnd: await read(), errors: live.errors };
    } finally { await live.context.close(); }
  },

  /** Quick looks at one camera after another, while a second operator watches the same cameras. */
  async cycles() {
    const cycles = Number(option('cycles', '20'));
    const live = await open({ layout: 'wall-16', width: 1920, height: 1080 });
    const other = await live.context.newPage();
    await other.goto(`${base}/index.html?layout=wall-9`, { waitUntil: 'domcontentloaded' });
    try {
      await sleep(12000);
      const heap = (await live.sample()).heap;
      const otherBefore = await other.evaluate(() => window.__wall.sample());
      await live.page.bringToFront();
      for (let i = 0; i < cycles; i++) {
        await live.page.locator(`[data-tile-id="t${i % 16}"] video.video-element`).first().dblclick();
        await sleep(i % 5 === 4 ? 6000 : 500);
        await live.page.evaluate(() => document.exitFullscreen().catch(() => {}));
        await sleep(300);
      }
      await sleep(8000);
      const last = await live.sample();
      const otherAfter = await other.evaluate(() => window.__wall.sample());
      return {
        cycles, open: active(last).length, low: active(last).filter((s) => isLow(s.source)).length,
        moving: active(last).filter((s) => s.frames > 0).length, opened: last.sessions.length,
        heapMiB: [round(heap / 1048576), round(last.heap / 1048576)],
        secondViewer: { before: active(otherBefore).length, after: active(otherAfter).length, reopened: otherAfter.sessions.length - otherBefore.sessions.length },
        errors: live.errors,
      };
    } finally { await live.context.close(); }
  },
};

/** What can be broken; each returns how to end it. Only touches this test instance. */
async function startFaults(live) {
  const cdp = await live.context.newCDPSession(live.page);
  const relayPid = () => Number(readdirSync('/proc').find((pid) => {
    try { return /^\d+$/.test(pid) && /^go2rtc|\/go2rtc /.test(readFileSync(`/proc/${pid}/cmdline`, 'utf8')) && readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(instanceMark); } catch { return false; }
  }));
// "Offline" in the browser's tools leaves WebRTC alone: stop the process that does all its networking
  const networkPid = () => Number(readdirSync('/proc').find((pid) => {
    try {
      const command = /^\d+$/.test(pid) ? readFileSync(`/proc/${pid}/cmdline`, 'utf8') : '';
      return command.includes(profileMark) && command.includes('network.mojom.NetworkService');
    } catch { return false; }
  }));
  return {
    network: async () => {
      const pid = networkPid();
      if (!pid) throw new Error('No network process found');
      process.kill(pid, 'SIGSTOP');
      return () => process.kill(pid, 'SIGCONT');
    },
    relay: async () => { process.kill(relayPid(), 'SIGKILL'); },
    'relay-hang': async () => {
      const pid = relayPid();
      process.kill(pid, 'SIGSTOP');
      return () => { try { process.kill(pid, 'SIGCONT'); } catch { /* the recorder replaced it */ } };
    },
    'frozen-tab': async () => {
      await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
      return () => cdp.send('Page.setWebLifecycleState', { state: 'active' });
    },
  };
}

if (!await login() && scenario !== 'setup') throw new Error('Cannot sign in; run setup first');
if (scenario === 'setup') {
  await setup();
} else {
  if (!scenarios[scenario]) throw new Error(`Scenario: setup, ${Object.keys(scenarios).join(', ')}`);
  const git = (...argv) => { try { return execFileSync('git', ['-c', 'safe.directory=*', ...argv], { encoding: 'utf8' }).trim(); } catch { return ''; } };
  const report = {
    scenario, label, at: new Date().toISOString(), commit: git('rev-parse', '--short', 'HEAD'),
    host: { cpu: os.cpus()[0]?.model, cores: os.cpus().length, memGiB: round(os.totalmem() / 2 ** 30), load: os.loadavg()[0] },
    result: await scenarios[scenario](),
  };
  await mkdir(output, { recursive: true });
  const file = path.join(output, `${label}-${scenario}-${args.slice(1).join('_').replace(/[^\w.-]+/g, '').slice(-60)}-${Date.now()}.json`);
  await writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
  const { timeline, back, log, ...summary } = report.result;
  console.log(JSON.stringify(summary));
  if (log) log.slice(0, 25).forEach((entry) => console.log(' ', JSON.stringify(entry)));
}
process.exit(0);
