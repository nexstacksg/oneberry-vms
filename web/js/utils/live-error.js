/**
 * Explains why a live stream failed, from go2rtc's error text or from what
 * the browser saw, so the tile can say exactly what is wrong (camera full,
 * wrong password, wrong RTSP path, camera unreachable, ...) instead of a
 * generic "connection failed".
 */

// Waits between automatic reconnects of a failed tile (last value repeats).
// Minutes, not seconds: every reconnect redraws the tile and opens a new
// connection to the camera, and a failure rarely clears within seconds.
export const LIVE_RETRY_DELAYS_MS = [60000, 120000];

// A tile that has never played has a problem in its camera link (address,
// port, a second entry for the same camera): after this many automatic
// reconnects it stops and waits for the Retry button.
export const LIVE_RETRY_LIMIT_NEVER_PLAYED = 3;

/**
 * Whether a failed tile reconnects by itself once more.
 * @param {number} attempt - automatic reconnects made since it last played
 * @param {boolean} everPlayed - the camera has played on this tile
 * @returns {boolean}
 */
export function shouldAutoRetry(attempt, everPlayed) {
  return everPlayed || attempt < LIVE_RETRY_LIMIT_NEVER_PLAYED;
}

/**
 * Delay before automatic reconnect number `attempt` (0-based).
 * @param {number} attempt
 * @returns {number}
 */
export function liveRetryDelay(attempt) {
  const i = Math.max(0, Math.min(attempt, LIVE_RETRY_DELAYS_MS.length - 1));
  return LIVE_RETRY_DELAYS_MS[i];
}

/**
 * Kinds of failure. `retryable` kinds clear up by themselves (a camera slot
 * frees, the network comes back), so the tile keeps reconnecting; the others
 * need someone to change the camera or its settings.
 */
export const LIVE_ERROR_KINDS = {
  camera_busy: { key: 'live.error.cameraBusy', retryable: true },
  camera_dropped: { key: 'live.error.cameraDropped', retryable: true },
  camera_unreachable: { key: 'live.error.cameraUnreachable', retryable: true },
  camera_refused: { key: 'live.error.cameraRefused', retryable: true },
  camera_no_video: { key: 'live.error.cameraNoVideo', retryable: true },
  camera_timeout: { key: 'live.error.cameraTimeout', retryable: true },
  auth_failed: { key: 'live.error.authFailed', retryable: false },
  forbidden: { key: 'live.error.forbidden', retryable: false },
  path_not_found: { key: 'live.error.pathNotFound', retryable: false },
  bad_request: { key: 'live.error.badRequest', retryable: false },
  request_rejected: { key: 'live.error.requestRejected', retryable: false },
  conversion_failed: { key: 'live.error.conversionFailed', retryable: true },
  codec_unsupported: { key: 'live.error.codecUnsupported', retryable: false },
  stream_missing: { key: 'live.error.streamMissing', retryable: true },
  server_unreachable: { key: 'live.error.serverUnreachable', retryable: true },
  media_blocked: { key: 'live.error.mediaBlocked', retryable: true },
  connection_lost: { key: 'live.error.connectionLost', retryable: true },
  no_video_data: { key: 'live.error.noVideoData', retryable: true },
  autoplay_blocked: { key: 'live.webrtcAutoplayBlocked', retryable: false },
  unknown: { key: 'live.error.unknown', retryable: true },
};

// An RTSP status in a reply, e.g. "503 Service Unavailable" or "404 (Not Found)";
// a bare number could be a port
const rtspStatus = (codes) => new RegExp(`\\b(?:${codes}) ?(?:\\(|[A-Z])`);

const ADDRESS_RE = /(?:dial tcp |->)(\d{1,3}(?:\.\d{1,3}){3}:\d+)/;

function firstLine(text) {
  return String(text || '').split('\n').map((line) => line.trim()).find(Boolean) || '';
}

/**
 * Classify go2rtc's error text (the body of a failed /api/webrtc offer, or
 * an MSE websocket error) into a failure kind.
 * @param {string} text - e.g. 'streams: wrong response on SETUP'
 * @param {number} [status] - HTTP status of the offer response, if any
 * @returns {{kind: string, address: string, detail: string}}
 */
export function classifyGo2rtcError(text, status) {
  const raw = String(text || '');
  const address = (raw.match(ADDRESS_RE) || [])[1] || '';
  const detail = firstLine(raw).replace(/^streams:\s*/, '').slice(0, 200);
  const result = (kind, why = detail) => ({ kind, address, detail: why });

  if (/codecs not matched|RTPSender created with no codecs/i.test(raw)) return result('codec_unsupported');
  // The H.264 conversion (ffmpeg) of a stream that could not be read; its
  // last line says why, e.g. "Server returned 404 Not Found"
  if (/exec[:/]/i.test(raw)) {
    const lines = raw.split('\n').map((line) => line.replace(/^\[[^\]]*\]\s*/, '').trim()).filter(Boolean);
    const why = lines.length > 1 ? `${lines[0].replace(/^streams:\s*/, '')}: ${lines[lines.length - 1]}` : detail;
    return result('conversion_failed', why.slice(0, 200));
  }

  // The camera's RTSP status, e.g. "wrong response on DESCRIBE: 404 Not Found"
  // or ffmpeg's "method DESCRIBE failed: 404 (Not Found)"
  const code = Number((raw.match(/(?:wrong response on [A-Z_]+|method [A-Z_]+ failed):\s*(\d{3})/) || [])[1] || 0);
  if (code === 401 || /unauthori[sz]ed|wrong user|user\/pass not provided|authorization failed/i.test(raw) || rtspStatus('401').test(raw)) {
    return result('auth_failed');
  }
  if (code === 403 || /forbidden/i.test(raw) || rtspStatus('403').test(raw)) return result('forbidden');
  if (code === 404 || /not found/i.test(raw) || rtspStatus('404').test(raw)) return result('path_not_found');
  // 453 Not Enough Bandwidth / 5XX: the camera has no free stream slot.
  // Older go2rtc says only "wrong response on SETUP", which is the same case.
  if (code === 453 || (code >= 500 && code < 600) || (!code && /wrong response on SETUP/i.test(raw)) ||
      /not enough bandwidth|Internal Server Error|Service Unavailable/i.test(raw) || rtspStatus('453|5\\d\\d').test(raw)) {
    return result('camera_busy');
  }
  if ((code >= 400 && code < 500) || /bad request/i.test(raw) || rtspStatus('4\\d\\d').test(raw)) return result('bad_request');
  // Rejected without a status (older go2rtc): usually a wrong path or login
  if (/wrong response on/i.test(raw)) return result('request_rejected');
  if (/connection refused/i.test(raw)) return result('camera_refused');
  if (/dial tcp|no route to host|network is unreachable|host is down|host unreachable/i.test(raw)) {
    return result('camera_unreachable');
  }
  // Connected, then the camera stopped sending
  if (/read tcp.*(i\/o timeout|deadline)/i.test(raw)) return result('camera_no_video');
  if (/connection reset|broken pipe|\bEOF\b|use of closed network connection/i.test(raw)) return result('camera_dropped');
  if (/timeout/i.test(raw)) return result('camera_timeout');
  if (status === 404) return result('stream_missing');
  return result('unknown');
}

/**
 * Text for a failure, ready to show on the tile.
 * @param {(key: string, params?: object) => string} t - translate function
 * @param {{kind: string, address?: string, detail?: string}} failure
 * @returns {{message: string, detail: string, retryable: boolean, kind: string}}
 */
export function describeLiveError(t, failure) {
  const kind = LIVE_ERROR_KINDS[failure?.kind] ? failure.kind : 'unknown';
  const spec = LIVE_ERROR_KINDS[kind];
  const address = failure?.address || '';
  return {
    kind,
    message: t(spec.key, { address: address || t('live.error.theCamera') }),
    detail: failure?.detail || '',
    retryable: spec.retryable,
  };
}

/**
 * Whether an MSE player failure means this browser cannot play the video
 * (so an H.264 conversion should be used) rather than a camera or network
 * problem (which a conversion cannot fix).
 * @param {string} message - from startMseLive's onError
 * @returns {boolean}
 */
export function isMseBrowserFailure(message) {
  return /does not support MSE|cannot play|could not be played|No video received over MSE/i.test(String(message || ''));
}

/**
 * Failure for an MSE player error that is not a browser limitation.
 * @param {string} message
 * @returns {{kind: string, address: string, detail: string}}
 */
export function classifyMseError(message) {
  const failure = classifyGo2rtcError(message);
  return failure.kind === 'unknown' ? { ...failure, kind: 'connection_lost' } : failure;
}
