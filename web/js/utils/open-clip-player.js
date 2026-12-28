/**
 * Plays a clip that is still being recorded. The video element gets the header
 * once and then each new piece, so nothing is loaded again as the clip grows.
 */

import { fetchJSON } from '../fetch-utils.js';

const PIECE_BYTES = 4 * 1024 * 1024;
const AHEAD_SECONDS = 15;
const BEHIND_SECONDS = 15;
const NEAR_SECONDS = 5;
const MAX_GAP_SECONDS = 2;
const TICK_MS = 250;
// How long the clip may be unavailable, as when the file is just being closed
const RETRY_MS = 5000;
const START_MS = 5000;
const RETRY_DELAY_MS = 1000;

const hex = (value) => value.toString(16).padStart(2, '0').toUpperCase();

function find(bytes, name) {
  const codes = [...name].map((letter) => letter.charCodeAt(0));
  for (let i = 4; i + 4 <= bytes.length; i += 1) {
    if (codes.every((code, k) => bytes[i + k] === code)) return i + 4;
  }
  return -1;
}

/** The MIME type of a recording, from its header; empty when it isn't known */
export function clipType(header) {
  const codecs = [];
  const avc = find(header, 'avcC');
  const hevc = find(header, 'hvcC');
  if (avc > 0) {
    codecs.push(`avc1.${hex(header[avc + 1])}${hex(header[avc + 2])}${hex(header[avc + 3])}`);
  } else if (hevc > 0) {
    const [, general, c0, c1, c2, c3, ...rest] = header.subarray(hevc, hevc + 13);
    let compatibility = 0;
    const flags = ((c0 << 24) | (c1 << 16) | (c2 << 8) | c3) >>> 0;
    for (let bit = 0; bit < 32; bit += 1) if (flags & (1 << bit)) compatibility |= 1 << (31 - bit);
    const constraints = rest.slice(0, 6);
    while (constraints.length && !constraints[constraints.length - 1]) constraints.pop();
    codecs.push([
      find(header, 'hev1') > 0 ? 'hev1' : 'hvc1',
      `${['', 'A', 'B', 'C'][general >> 6]}${general & 31}`,
      (compatibility >>> 0).toString(16).toUpperCase(),
      `${general & 32 ? 'H' : 'L'}${rest[6]}`,
      ...constraints.map((value) => value.toString(16).toUpperCase()),
    ].join('.'));
  } else {
    return '';
  }
  if (find(header, 'esds') > 0) codecs.push('mp4a.40.2');
  else if (find(header, 'dOps') > 0) codecs.push('opus');
  return `video/mp4; codecs="${codecs.join(', ')}"`;
}

/**
 * Where to go when there is nothing at this time but there is just after it, or
 * null. Sound and picture seldom begin together, and browsers wait at the gap.
 */
export function overGap(ranges, time) {
  for (let i = 0; i < ranges.length; i += 1) {
    if (time >= ranges.start(i) && time < ranges.end(i)) return null;
    if (ranges.start(i) > time) return ranges.start(i) - time <= MAX_GAP_SECONDS ? ranges.start(i) + 0.001 : null;
  }
  return null;
}

/**
 * clip      { id, sealed }: sealed is how many bytes can be read
 * seconds   where in the clip to begin
 * onFail    called once when it can't go on; true when the browser can't play the codec
 * Returns { extend(sealed), covers(seconds), close() }: covers is true when that
 * time is there or about to be.
 */
export function playOpenClip(video, clip, seconds, onFail) {
  const MediaSourceClass = window.ManagedMediaSource || window.MediaSource;
  const abort = new AbortController();
  let { sealed } = clip;
  let position = 0;
  let source = null;
  let buffer = null;
  let isReading = true; // Until the header is in
  let hasStarted = false;
  let waitingSince = 0;
  let isClosed = false;
  let timer = 0;
  let startTimer = 0; // Runs until the header is in, whatever the start waits for
  let retryTimer = 0;

  const close = () => {
    if (isClosed) return;
    isClosed = true;
    window.clearInterval(timer);
    clearTimeout(startTimer);
    clearTimeout(retryTimer);
    abort.abort();
    if (video.src?.startsWith('blob:')) URL.revokeObjectURL(video.src);
  };
  const fail = (isUnsupported) => {
    if (isClosed) return;
    close();
    onFail(isUnsupported);
  };
  const read = async (from, to) => {
    const response = await fetch(`/api/recordings/play/${clip.id}?pieces=1&sealed=${sealed}`, {
      headers: { Range: `bytes=${from}-${to - 1}` }, credentials: 'same-origin', signal: abort.signal,
    });
    if (response.status !== 206) {
      throw Object.assign(new Error(`Recording piece: ${response.status}`),
        { status: response.status, retryAfter: response.headers?.get('Retry-After') });
    }
    return new Uint8Array(await response.arrayBuffer());
  };
  // Nothing plays before the start succeeds, so wait as long as the server asks
  const untilAvailable = async (request) => {
    while (true) {
      try {
        return await request();
      } catch (error) {
        if (isClosed || error?.status !== 503) throw error;
        const asked = parseInt(error.retryAfter, 10) * 1000;
        await new Promise((resolve) => {
          retryTimer = setTimeout(resolve, Number.isNaN(asked) ? RETRY_DELAY_MS : Math.max(TICK_MS, asked));
        });
      }
    }
  };
  const change = (action) => new Promise((resolve, reject) => {
    const done = () => { buffer.removeEventListener('error', failed); resolve(); };
    const failed = () => { buffer.removeEventListener('updateend', done); reject(new Error('Recording piece refused')); };
    buffer.addEventListener('updateend', done, { once: true, signal: abort.signal });
    buffer.addEventListener('error', failed, { once: true, signal: abort.signal });
    try {
      action();
    } catch (error) {
      buffer.removeEventListener('updateend', done);
      buffer.removeEventListener('error', failed);
      reject(error);
    }
  });
  const bufferedTo = () => {
    const ranges = video.buffered;
    return ranges.length ? ranges.end(ranges.length - 1) : 0;
  };
  // Read what is missing, but never hold much more than is about to be shown
  const feed = async () => {
    if (isClosed || isReading || !buffer) return;
    const next = video.readyState > 0 && video.readyState < 3 ? overGap(video.buffered, video.currentTime) : null;
    if (next !== null) video.currentTime = next;
    isReading = true;
    try {
      const now = Math.max(video.currentTime, video.readyState ? 0 : seconds);
      const oldest = video.buffered.length ? video.buffered.start(0) : now;
      if (oldest < now - BEHIND_SECONDS * 2) await change(() => buffer.remove(0, now - BEHIND_SECONDS));
      while (!isClosed && position < sealed && bufferedTo() < now + AHEAD_SECONDS) {
        const piece = await read(position, Math.min(sealed, position + PIECE_BYTES));
        if (isClosed) return;
        waitingSince = 0;
        await change(() => buffer.appendBuffer(piece));
        position += piece.length;
        // Browsers ignore a jump made while nothing is loaded yet
        if (!hasStarted && video.buffered.length) {
          hasStarted = true;
          if (video.currentTime < video.buffered.start(0)) video.currentTime = Math.max(seconds, video.buffered.start(0) + 0.001);
        }
      }
    } catch (error) {
      // The next tick asks again
      if (error?.status === 503) waitingSince ||= Date.now();
      if (error?.status !== 503 || Date.now() - waitingSince >= RETRY_MS) fail(false);
    } finally {
      isReading = false;
    }
  };

  startTimer = setTimeout(() => fail(false), START_MS);
  (async () => {
    try {
      if (!MediaSourceClass) { fail(true); return; }
      const start = await untilAvailable(() => fetchJSON(
        `/api/recordings/play/${clip.id}?open=1&from=${Math.floor(seconds * 1000)}`,
        { retries: 0, timeout: 0, signal: abort.signal }));
      if (isClosed) return;
      sealed = Math.max(sealed, start.sealed_bytes);
      const header = await untilAvailable(() => read(0, start.init_bytes));
      if (isClosed) return;
      const type = clipType(header);
      if (!type || !MediaSourceClass.isTypeSupported(type)) { fail(true); return; }
      source = new MediaSourceClass();
      if (window.ManagedMediaSource && source instanceof window.ManagedMediaSource) video.disableRemotePlayback = true;
      const opened = new Promise((resolve) => { source.addEventListener('sourceopen', resolve, { once: true, signal: abort.signal }); });
      video.src = URL.createObjectURL(source);
      await opened;
      if (isClosed) return;
      buffer = source.addSourceBuffer(type);
      await change(() => buffer.appendBuffer(header));
      if (isClosed) return;
      clearTimeout(startTimer);
      position = start.from_byte;
      isReading = false;
      timer = window.setInterval(feed, TICK_MS);
      feed();
    } catch {
      fail(false);
    }
  })();

  return {
    extend(bytes) { sealed = Math.max(sealed, bytes); feed(); },
    covers(time) {
      const ranges = video.buffered;
      return ranges.length > 0 && ranges.start(0) <= time + MAX_GAP_SECONDS && time < ranges.end(ranges.length - 1) + NEAR_SECONDS;
    },
    close,
  };
}
