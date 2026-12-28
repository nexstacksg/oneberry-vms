/**
 * Live view over MSE (Media Source Extensions) from go2rtc's WebSocket API.
 *
 * Used by live view tiles for H.265 cameras: browsers cannot receive H.265
 * over WebRTC, but many (Chrome/Edge with hardware decoding, Safari) can play
 * it through MSE, so the camera's own stream plays without the server
 * converting it to H.264. Protocol as in go2rtc's video-rtc.js: send the
 * codecs this browser supports, get {type: "mse", value: "<mime>"}, then
 * fMP4 data as binary messages.
 */

// Codecs offered to go2rtc (go2rtc picks what matches the camera)
export const MSE_LIVE_CODECS = [
  'avc1.640029', // H.264 high 4.1
  'avc1.64002A', // H.264 high 4.2
  'avc1.640033', // H.264 high 5.1
  'hvc1.1.6.L153.B0', // H.265 main 5.1
  'mp4a.40.2', // AAC LC
  'mp4a.40.5', // AAC HE
  'flac',
  'opus',
];

const MSE_TYPES = {
  H265: 'video/mp4; codecs="hvc1.1.6.L153.B0"',
  H264: 'video/mp4; codecs="avc1.640029"',
};

// Playback is kept about this far behind the newest data: enough to absorb
// a jittery network, little enough to stay "live"
const TARGET_DELAY_SECONDS = 0.8;
const MAX_DELAY_SECONDS = 3;
const KEEP_BUFFER_SECONDS = 5;
// No video within this time counts as failure (e.g. codec not decodable)
const FIRST_FRAME_TIMEOUT_MS = 10000;

// The connection opened but the camera sent nothing: not the browser's fault
export const MSE_NO_DATA = 'The camera sent no video';

function mediaSourceClass() {
  if (typeof window === 'undefined') return null;
  return window.ManagedMediaSource || window.MediaSource || null;
}

const mseChecks = new Map();

/**
 * Resolves true when this browser plays @p codec ("H264" or "H265") through
 * MSE smoothly. "Can play" alone is not enough: some browsers decode H.265
 * in software far below real time, so the Media Capabilities API is asked
 * whether a 1080p 25 fps stream plays smoothly. Checked once per page.
 */
export function browserCanPlayMse(codec) {
  const type = MSE_TYPES[codec === 'HEVC' ? 'H265' : codec];
  if (!type) return Promise.resolve(false);
  if (!mseChecks.has(type)) {
    mseChecks.set(type, (async () => {
      const MS = mediaSourceClass();
      try {
        if (!MS || !MS.isTypeSupported(type)) return false;
      } catch (error) {
        return false;
      }
      const capabilities = typeof navigator !== 'undefined' ? navigator.mediaCapabilities : null;
      if (!capabilities || !capabilities.decodingInfo) return true;
      try {
        const info = await capabilities.decodingInfo({
          type: 'media-source',
          video: { contentType: type, width: 1920, height: 1080, bitrate: 4000000, framerate: 25 },
        });
        return Boolean(info.supported && info.smooth);
      } catch (error) {
        return false;
      }
    })());
  }
  return mseChecks.get(type);
}

/**
 * Play go2rtc stream @p wsUrl (".../api/ws?src=<name>") in @p video.
 * Calls onPlaying() once the first frame is shown and onError(message) on a
 * failure (then the player is stopped). Returns a stop() function.
 */
export function startMseLive({ video, wsUrl, onPlaying, onError }) {
  const MS = mediaSourceClass();
  let stopped = false;
  let ws = null;
  let objectUrl = null;
  let firstFrameTimer = null;
  let reportedPlaying = false;
  let hasData = false;

  const fail = (message) => {
    if (stopped) return;
    stop();
    if (onError) onError(message);
  };

  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(firstFrameTimer);
    video.removeEventListener('playing', handlePlaying);
    if (ws) {
      ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
      try { ws.close(); } catch (error) { /* ignore */ }
      ws = null;
    }
    try { video.pause(); } catch (error) { /* ignore */ }
    video.removeAttribute('src');
    try { video.load(); } catch (error) { /* ignore */ }
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    }
  };

  function handlePlaying() {
    if (reportedPlaying || stopped) return;
    reportedPlaying = true;
    clearTimeout(firstFrameTimer);
    if (onPlaying) onPlaying();
  }

  if (!MS) {
    setTimeout(() => fail('This browser does not support MSE playback'), 0);
    return stop;
  }

  const ms = new MS();
  if (video.srcObject) video.srcObject = null;
  video.disableRemotePlayback = true;
  objectUrl = URL.createObjectURL(ms);
  video.src = objectUrl;
  video.addEventListener('playing', handlePlaying);
  firstFrameTimer = setTimeout(() => fail(hasData ? 'No video received over MSE' : MSE_NO_DATA), FIRST_FRAME_TIMEOUT_MS);

  let sourceBuffer = null;
  const pending = [];

  const appendNext = () => {
    if (!sourceBuffer || sourceBuffer.updating || pending.length === 0 || stopped) return;
    const chunk = pending.length === 1 ? pending.shift() : concat(pending.splice(0));
    try {
      sourceBuffer.appendBuffer(chunk);
    } catch (error) {
      if (error && error.name === 'QuotaExceededError') {
        trimBuffer(true);
      } else {
        fail(`Video data could not be played (${error && error.message ? error.message : error})`);
      }
    }
  };

  const trimBuffer = (aggressive) => {
    if (!sourceBuffer || sourceBuffer.updating || !sourceBuffer.buffered.length) return;
    const end = sourceBuffer.buffered.end(sourceBuffer.buffered.length - 1);
    const start = sourceBuffer.buffered.start(0);
    const keepFrom = end - (aggressive ? 1 : KEEP_BUFFER_SECONDS);
    if (keepFrom > start) {
      try { sourceBuffer.remove(start, keepFrom); } catch (error) { /* ignore */ }
    }
  };

  // Stay close to live without visible jumps: small speed changes around
  // the target delay; jump only when far behind (e.g. after a stall)
  const followLive = () => {
    if (!sourceBuffer || !sourceBuffer.buffered.length) return;
    const end = sourceBuffer.buffered.end(sourceBuffer.buffered.length - 1);
    const delay = end - video.currentTime;
    if (delay > MAX_DELAY_SECONDS || video.currentTime < sourceBuffer.buffered.start(0)) {
      video.currentTime = Math.max(end - TARGET_DELAY_SECONDS, sourceBuffer.buffered.start(0));
      video.playbackRate = 1;
    } else if (delay > TARGET_DELAY_SECONDS * 1.5) {
      video.playbackRate = 1.1;
    } else if (delay < TARGET_DELAY_SECONDS * 0.5) {
      video.playbackRate = 0.95;
    } else {
      video.playbackRate = 1;
    }
    if (video.paused) {
      video.play().catch(() => {});
    }
  };

  const handleMessage = (event) => {
    if (stopped) return;
    if (typeof event.data === 'string') {
      let msg = null;
      try { msg = JSON.parse(event.data); } catch (error) { return; }
      if (msg.type === 'error') {
        fail(msg.value || 'go2rtc reported an error');
      } else if (msg.type === 'mse' && !sourceBuffer) {
        try {
          sourceBuffer = ms.addSourceBuffer(msg.value);
          sourceBuffer.mode = 'segments';
          sourceBuffer.addEventListener('updateend', () => {
            if (stopped) return;
            trimBuffer(false);
            followLive();
            appendNext();
          });
        } catch (error) {
          fail(`This browser cannot play ${msg.value}`);
        }
      }
      return;
    }
    hasData = true;
    pending.push(new Uint8Array(event.data));
    appendNext();
  };

  ms.addEventListener('sourceopen', () => {
    if (stopped) return;
    URL.revokeObjectURL(objectUrl);
    objectUrl = null;
    ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      const codecs = MSE_LIVE_CODECS.filter((codec) => {
        try {
          return MS.isTypeSupported(`video/mp4; codecs="${codec}"`);
        } catch (error) {
          return false;
        }
      });
      ws.send(JSON.stringify({ type: 'mse', value: codecs.join(',') }));
    };
    ws.onmessage = handleMessage;
    ws.onerror = () => fail('Lost connection to the video server');
    ws.onclose = () => fail('The video server closed the stream');
  }, { once: true });

  video.play().catch(() => {});
  return stop;
}

function concat(chunks) {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  chunks.forEach((chunk) => {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  });
  return out;
}
