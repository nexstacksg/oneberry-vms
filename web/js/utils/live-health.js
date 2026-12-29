/**
 * The three independent status signals of a camera: can the server reach it
 * (camera), does this workstation show fresh pictures (live), and is footage
 * really being written (recording). Pure: everything comes from timestamped
 * observations, and anything not observed is "unknown", never "fine".
 *
 * Each signal is { state, tone, reason?, params?, since? }
 *   tone    success | warning | danger | neutral | info
 *   reason  i18n key that explains it
 */

import { pauseReason } from './recording-status.js';

// A status feed answer older than this says nothing about now
export const FEED_STALE_MS = 15000;
// Without a picture for this long, a profile is not delivering
export const PROFILE_QUIET_SECONDS = 6;
// Lost for longer than this: offline, not just interrupted
export const CAMERA_OFFLINE_SECONDS = 20;
// The writer saves pictures as they arrive: silence this long is a stall
export const RECORDING_STALL_SECONDS = 12;
// Footage is due but missing for this long: a failure, not a slow start
export const RECORDING_LATE_SECONDS = 30;

const signal = (state, tone, extra = {}) => ({ state, tone, ...extra });

/**
 * Whether the server receives pictures of one profile.
 * @returns {'up'|'down'|'starting'|'unknown'}
 */
export function profileHealth(profile, serverTime) {
  if (!profile) return 'unknown';
  if (profile.status === 'disabled') return 'unknown';
  if (profile.last_frame_at > 0 && serverTime > 0) {
    if (serverTime - profile.last_frame_at <= PROFILE_QUIET_SECONDS) return 'up';
    return profile.status === 'starting' ? 'starting' : 'down';
  }
  if (profile.status === 'up' || profile.status === 'degraded') return profile.stale ? 'down' : 'up';
  return profile.status === 'down' ? 'down' : 'starting';
}

const isFresh = (row, ageMs) => Boolean(row) && ageMs <= FEED_STALE_MS;

/**
 * live: what this workstation shows of the camera. A picture that moves here is
 * newer proof than the server's last answer, so it is not called lost meanwhile.
 */
export function cameraHealth(row, { ageMs = 0, enabled = true, privacy = false, live = null } = {}) {
  if (privacy) return signal('disabled', 'neutral', { reason: 'health.reason.privacy' });
  if (!enabled) return signal('disabled', 'neutral');
  const isSeen = live?.state === 'streaming';
  if (!isFresh(row, ageMs)) {
    return isSeen ? signal('online', 'success') : signal('unknown', 'neutral', { reason: 'health.reason.noStatus' });
  }
  const { main, secondary } = row.profiles || {};
  const mainHealth = profileHealth(main, row.server_time);
  const lowHealth = secondary ? profileHealth(secondary, row.server_time) : null;
  if (mainHealth === 'up' || lowHealth === 'up') {
    // The camera answers; one of its streams may still have failed
    const failed = mainHealth !== 'up' ? 'main' : lowHealth && lowHealth !== 'up' ? 'low' : null;
    return failed
      ? signal('online', 'warning', { reason: `health.reason.${failed}Failed`, failedProfile: failed })
      : signal('online', 'success');
  }
  if (isSeen) return signal('online', 'success');
  if (mainHealth === 'unknown' && !lowHealth) return signal('unknown', 'neutral', { reason: 'health.reason.noStatus' });
  const since = Math.max(main?.last_frame_at || 0, secondary?.last_frame_at || 0);
  const failure = main?.failure || secondary?.failure;
  const reason = failure ? `streamHealth.failure.${failure}` : undefined;
  const isRecent = since > 0 && row.server_time - since < CAMERA_OFFLINE_SECONDS;
  const isStarting = !since && !failure && (mainHealth === 'starting' || lowHealth === 'starting');
  return isRecent || isStarting
    ? signal('interrupted', 'warning', { reason, since })
    : signal('offline', 'danger', { reason, since });
}

/** For the dot in lists: online, warning, offline, disabled or unknown */
export function cameraKind(camera) {
  if (camera.state === 'interrupted' || (camera.state === 'online' && camera.tone === 'warning')) return 'warning';
  return camera.state;
}

// Why footage may be missing. A failed stream only explains it when it is the
// one the recorder reads, which older recorders do not say.
function missingFootageCause(row, camera) {
  if (['offline', 'interrupted'].includes(camera?.state)) return { reason: 'health.reason.cameraGone' };
  const failed = camera?.failedProfile;
  const recorded = { main: 'main', secondary: 'low' }[row.recording_profile];
  return failed && failed === recorded ? { reason: `health.reason.${failed}Failed` } : {};
}

/** Footage, judged by when the writer last saved a picture, never by settings. */
export function recordingHealth(row, { ageMs = 0, enabled = true, camera } = {}) {
  if (!isFresh(row, ageMs) || !row.recording_state) {
    return signal('unknown', 'neutral', { reason: 'health.reason.noStatus' });
  }
  const lastWrite = row.last_write_at || 0;
  const now = row.server_time || lastWrite;
  if (enabled && row.detection_start_failed && row.recording_state !== 'paused') {
    return signal('stalled', 'danger', { since: lastWrite, reason: 'health.reason.detectionStartFailed' });
  }
  const cause = missingFootageCause(row, camera);
  // Late is counted within the present schedule or event. Without its start
  // (older recorders) an old write proves nothing.
  const dueSince = row.recording_expected_since || 0;
  const isLate = dueSince > 0 && now - Math.max(dueSince, lastWrite) > RECORDING_LATE_SECONDS;
  switch (row.recording_state) {
    case 'recording':
      // Selected to record, but nothing has been saved for a while
      if (now - lastWrite > RECORDING_STALL_SECONDS) {
        return signal('stalled', 'danger', { since: lastWrite, ...cause });
      }
      return signal('writing', 'success', { since: lastWrite });
    case 'paused':
      return signal('stalled', 'danger', { since: lastWrite, reason: pauseReason(row.recording_pause_reason).hint });
    case 'waiting': {
      const hasOpenGap = row.gap_started_at > 0 && !row.gap_ended_at && now - row.gap_started_at > RECORDING_LATE_SECONDS;
      return signal('stalled', isLate || hasOpenGap ? 'danger' : 'warning', { since: lastWrite, reason: 'recording.state.waiting.hint', ...cause });
    }
    case 'outside_schedule':
    case 'disabled':
      // A detection event is due whatever continuous recording is set to
      if (isLate) return signal('stalled', 'danger', { since: lastWrite, reason: 'recording.state.waiting.hint', ...cause });
      if (enabled && row.recording_armed) return signal('armed', 'info', { since: lastWrite });
      return signal(row.recording_state, 'neutral', { since: lastWrite });
    default:
      return signal('unknown', 'neutral');
  }
}

const LIVE_TONES = {
  streaming: 'success',
  // The browser cannot tell whether the picture moves: neither fine nor failed
  unverified: 'neutral',
  connecting: 'neutral',
  stalled: 'warning',
  reconnecting: 'warning',
  unavailable: 'danger',
  inactive: 'neutral',
};

/**
 * What this workstation shows.
 * @param {Object|null} player  what the tile's player last reported:
 *   { state, reason, degraded, ... }, or null when nothing plays here
 */
export function liveHealth(player) {
  if (!player || !LIVE_TONES[player.state]) return signal('inactive', 'neutral');
  const { state, reason, degraded } = player;
  if (state === 'streaming' && degraded) return signal(state, degraded === 'usingLow' ? 'warning' : 'success', { reason: `health.reason.${degraded}` });
  return signal(state, LIVE_TONES[state], reason ? { reason } : {});
}

// Reconnecting is normal, for example after leaving a single camera: only a
// picture that stays away this long is a problem
export const PICTURE_LATE_MS = 10000;

const isWaiting = (player) => Boolean(player?.hasPicture && player.waitingSince)
  && ['connecting', 'stalled', 'reconnecting'].includes(player.state);

/** When a tile that waits for its picture becomes a problem, or 0 */
export function nextProblemAt(player, now = Date.now()) {
  const at = isWaiting(player) ? player.waitingSince + PICTURE_LATE_MS : 0;
  return at > now ? at : 0;
}

/**
 * What an operator has to know about a camera, most urgent first. Playing low
 * streams because the wall is large, or by choice, is no problem.
 * @param {Object} signals  { camera, recording } from the functions above
 * @param {Object|null} player
 * @returns {{kind: 'offline'|'notRecording'|'stopped'|'reduced', tone: 'danger'|'warning'}[]}
 */
export function tileProblems({ camera, recording }, player, now = Date.now()) {
  const problems = [];
  const isOffline = camera.state === 'offline';
  if (isOffline) problems.push({ kind: 'offline', tone: 'danger' });
  if (recording.tone === 'danger') problems.push({ kind: 'notRecording', tone: 'danger' });
  const isLate = isWaiting(player) && now - player.waitingSince >= PICTURE_LATE_MS;
  if (!isOffline && camera.state !== 'disabled' && (player?.state === 'unavailable' || isLate)) {
    problems.push({ kind: 'stopped', tone: 'warning' });
  }
  if (player?.state === 'streaming' && player.degraded === 'usingLow') problems.push({ kind: 'reduced', tone: 'warning' });
  return problems;
}
