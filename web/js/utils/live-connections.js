/**
 * Opens one live stream of a camera in a video element, over WebRTC or MSE.
 * A connection reports onFrame once its first picture is there, or onFail
 * once, and never retries: live-player.js decides that.
 */

import 'webrtc-adapter';
import { fetchJSON } from '../fetch-utils.js';
import { getGo2rtcBaseUrl, getGo2rtcWebSocketUrl } from './settings-utils.js';
import { MSE_NO_DATA, browserCanPlayMse, startMseLive } from './mse-live-player.js';
import { classifyGo2rtcError, classifyMseError, isMseBrowserFailure } from './live-error.js';

const OFFER_TIMEOUT_MS = 15000;
const MEDIA_TIMEOUT_MS = 15000;
const FIRST_FRAME_TIMEOUT_MS = 20000;
const DEFAULT_ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];

let iceServers = null;
let iceServersRequest = null;
let baseUrlRequest = null;

// Never waited for: the defaults do until the answer is there
function getIceServers() {
  iceServersRequest ||= fetch('/api/ice-servers')
    .then((response) => (response.ok ? response.json() : null))
    .then((config) => { iceServers = config?.ice_servers?.length ? config.ice_servers : DEFAULT_ICE_SERVERS; })
    .catch(() => { iceServersRequest = null; });
  return iceServers || DEFAULT_ICE_SERVERS;
}

function getBaseUrl() {
  baseUrlRequest ||= getGo2rtcBaseUrl();
  return baseUrlRequest;
}

/* ---- How a source plays in this browser ---- */

// Sources this browser cannot receive over WebRTC but plays over MSE (H.265 in
// most browsers): no server-side conversion needed. Kept for the browser session.
const MSE_SOURCES_KEY = 'lightnvr-mse-live-sources';
const routes = new Map(readMseSources().map((source) => [source, { transport: 'mse' }]));

function readMseSources() {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(MSE_SOURCES_KEY) || '[]');
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function setRoute(source, route) {
  routes.set(source, route);
  const mse = [...routes].filter(([, { transport }]) => transport === 'mse').map(([name]) => name);
  try {
    window.sessionStorage.setItem(MSE_SOURCES_KEY, JSON.stringify(mse));
  } catch { /* remembered for this page only */ }
}

const getRoute = (source) => routes.get(source) || { transport: 'webrtc' };

/**
 * The browser cannot play the source this way: find another one.
 * Returns true if there is one, which the next connection then uses.
 */
async function findOtherRoute(camera, source, codec) {
  const { transport } = getRoute(source);
  if (transport === 'webrtc' && /^(H264|H265|HEVC)$/.test(codec || '') && await browserCanPlayMse(codec)) {
    setRoute(source, { transport: 'mse' });
    return true;
  }
  if (transport === 'h264') return false;
  // The server converts it to H.264, only while it is watched
  const converted = await fetchJSON(`/api/streams/${encodeURIComponent(camera)}/h264`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ quality: source.endsWith('__low') ? 'low' : 'high' }),
    timeout: 15000,
    retries: 0,
  }).catch(() => null);
  if (!converted?.source) return false;
  setRoute(source, { transport: 'h264', source: converted.source });
  return true;
}

/* ---- Connections ---- */

/**
 * @param {Object} options
 * @param {HTMLVideoElement} options.video
 * @param {string} options.camera
 * @param {string} options.source
 * @param {'auto'|'mse'} options.transport   'mse': the operator chose MSE
 * @param {boolean} options.backchannel      also send sound to the camera
 * @param {(phase: 'media') => void} options.onPhase
 * @param {() => void} options.onFrame
 * @param {(failure: {kind: string, detail?: string, reroute?: boolean}) => void} options.onFail
 * @returns {{close: Function, transport: string, pc: RTCPeerConnection|null, audioSender: RTCRtpSender|null}}
 */
export function openLiveConnection(options) {
  const route = options.transport === 'mse' ? { transport: 'mse' } : getRoute(options.source);
  const open = route.transport === 'mse' ? openMse : openWebrtc;
  let isClosed = false;
  let hasFailed = false;
  const whileOpen = (callback) => (value) => { if (!isClosed && !hasFailed) callback(value); };
  const connection = open({
    ...options,
    source: route.source || options.source,
    onPhase: whileOpen(options.onPhase),
    onFrame: whileOpen(options.onFrame),
    onFail: whileOpen(async (failure) => {
      hasFailed = true;
      connection.close();
      let result = failure;
      if (failure.kind === 'codec_unsupported' && options.transport !== 'mse') {
        // Not an outage: the same stream may play another way
        result = { ...failure, reroute: await findOtherRoute(options.camera, options.source, failure.codec) };
      }
      if (!isClosed) options.onFail(result);
    }),
  });
  connection.transport = route.transport;
  return {
    get pc() { return connection.pc; },
    get audioSender() { return connection.audioSender; },
    transport: route.transport,
    close() {
      isClosed = true;
      connection.close();
    },
  };
}

function watchFirstFrame(video, onFrame) {
  const check = () => {
    if (video.readyState < 2 || !video.videoWidth) return;
    stop();
    onFrame();
  };
  const events = ['loadeddata', 'playing', 'resize'];
  const stop = () => events.forEach((event) => video.removeEventListener(event, check));
  events.forEach((event) => video.addEventListener(event, check));
  return stop;
}

function play(video, onFail) {
  video.play().catch((error) => {
    if (error.name !== 'NotAllowedError') return;
    // Sound is not allowed before the first click: play without it
    if (!video.muted) {
      video.muted = true;
      play(video, onFail);
      return;
    }
    onFail({ kind: 'autoplay_blocked' });
  });
}

function openWebrtc({ video, source, backchannel, onPhase, onFrame, onFail }) {
  const abort = new AbortController();
  const timers = [];
  let stopWatching = () => {};
  let isClosed = false;
  const connection = { pc: null, audioSender: null, close };
  const after = (ms, action) => timers.push(window.setTimeout(action, ms));

  function close() {
    if (isClosed) return;
    isClosed = true;
    timers.forEach((timer) => window.clearTimeout(timer));
    stopWatching();
    abort.abort();
    const { pc } = connection;
    if (!pc) return;
    pc.ontrack = pc.oniceconnectionstatechange = null;
    pc.getReceivers().forEach(({ track }) => track?.stop());
    pc.close();
    if (video.srcObject) {
      video.srcObject = null;
      video.load();
    }
    connection.pc = null;
    connection.audioSender = null;
  }

  async function offer(pc, baseUrl) {
    let isTimedOut = false;
    after(OFFER_TIMEOUT_MS, () => {
      if (pc.remoteDescription) return;
      isTimedOut = true;
      abort.abort();
    });
    let response;
    let body;
    try {
      response = await fetch(`${baseUrl}/api/webrtc?src=${encodeURIComponent(source)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/sdp' },
        body: pc.localDescription.sdp,
        signal: abort.signal,
      });
      body = await response.text();
    } catch (error) {
      if (isClosed) return null;
      onFail(isTimedOut
        ? { kind: 'camera_timeout', detail: `no answer within ${OFFER_TIMEOUT_MS / 1000} s` }
        : { kind: 'server_unreachable', detail: error.message });
      return null;
    }
    if (response.ok) return body;
    const failure = classifyGo2rtcError(body, response.status);
    onFail({
      ...failure,
      detail: failure.detail || `HTTP ${response.status}`,
      codec: (body.match(/video:(\w+)/) || [])[1]?.toUpperCase(),
    });
    return null;
  }

  (async () => {
    const baseUrl = await getBaseUrl();
    if (isClosed) return;
    const pc = new RTCPeerConnection({ bundlePolicy: 'balanced', rtcpMuxPolicy: 'require', iceServers: getIceServers() });
    connection.pc = pc;
    let wasConnected = false;
    pc.ontrack = ({ track, streams: [media] }) => {
      if (media && video.srcObject !== media) video.srcObject = media;
      if (track.kind === 'video') play(video, onFail);
    };
    pc.oniceconnectionstatechange = () => {
      const state = pc.iceConnectionState;
      if (state === 'connected' || state === 'completed') wasConnected = true;
      // 'disconnected' often heals by itself: the picture tells
      if (state === 'failed') onFail({ kind: wasConnected ? 'connection_lost' : 'media_blocked', detail: 'ICE failed' });
    };
    pc.addTransceiver('video', { direction: 'recvonly' });
    const audio = pc.addTransceiver('audio', { direction: backchannel ? 'sendrecv' : 'recvonly' });
    if (backchannel) connection.audioSender = audio.sender;
    stopWatching = watchFirstFrame(video, () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      onFrame();
    });
    await pc.setLocalDescription(await pc.createOffer());
    if (isClosed) return;
    const sdp = await offer(pc, baseUrl);
    if (!sdp || isClosed) return;
    onPhase('media');
    await pc.setRemoteDescription({ type: 'answer', sdp });
    after(MEDIA_TIMEOUT_MS, () => {
      if (!wasConnected) onFail({ kind: 'media_blocked', detail: `ICE ${pc.iceConnectionState}` });
    });
    after(FIRST_FRAME_TIMEOUT_MS, () => onFail({ kind: 'no_video_data' }));
  })().catch((error) => { if (!isClosed) onFail({ kind: 'unknown', detail: error.message }); });

  return connection;
}

function openMse({ video, source, onFrame, onFail }) {
  let stop = null;
  let stopWatching = () => {};
  let isClosed = false;
  let hasPlayed = false;
  const fail = (message) => {
    if (hasPlayed) onFail({ kind: 'connection_lost', detail: message });
    else if (message === MSE_NO_DATA) onFail({ kind: 'no_video_data' });
    else if (isMseBrowserFailure(message)) onFail({ kind: 'codec_unsupported', detail: message });
    else onFail(classifyMseError(message));
  };
  getGo2rtcWebSocketUrl().then((base) => {
    if (isClosed) return;
    stopWatching = watchFirstFrame(video, () => {
      hasPlayed = true;
      onFrame();
    });
    stop = startMseLive({
      video,
      wsUrl: `${base}/api/ws?src=${encodeURIComponent(source)}`,
      onError: fail,
    });
  });
  return {
    pc: null,
    audioSender: null,
    close() {
      if (isClosed) return;
      isClosed = true;
      stopWatching();
      stop?.();
    },
  };
}
