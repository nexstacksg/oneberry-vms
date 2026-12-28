/**
 * Watches the picture of an HLS tile and decides when its player starts again.
 * hls.js repairs the errors it sees by itself. What it does not see (requests
 * succeed but the picture stands still) and what it gave up on ends here, and
 * only here: a new player replaces the old one together with its own attempts.
 */

import { createFrameObserver } from './live-progress.js';
import { STALL_RECONNECT_MS, STALL_WARN_MS } from './live-player.js';
import { liveRetryDelay } from './live-retry.js';

const TICK_MS = 1000;
// A new player that shows nothing by then is replaced
const OPEN_TIMEOUT_MS = 30000;
// A picture for this long: the next failure starts with quick retries again
const STABLE_MS = 30000;

/**
 * @param {Object} parts
 * @param {() => void} parts.restart     replaces the player, which then calls opening()
 * @param {(state: Object) => void} parts.onChange  { state, reason, retryAt, lastFrameAt, waitingSince, hasPicture }
 */
export function createHlsRecovery({ restart, onChange }) {
  let video = null;
  let observer = null;
  let ticker = null;
  let retryTimer = null;
  let retryAt = 0;
  let attempt = 0;
  let isFailed = false;
  let hasFrame = false; // of the present player
  let lastFrameAt = 0; // of any player
  let dueAt = 0;
  let progressAt = 0; // stands still while the picture is seen to stand still
  let checkedAt = 0;
  let limit = 0;
  let playingSince = 0;
  let shared = '';
  const now = () => Date.now();
  // Stopped by the operator or the browser. A live stream that ended has failed.
  const isPaused = () => Boolean(video?.paused && !video.ended);

  function describe() {
    const times = { retryAt, lastFrameAt, hasPicture: hasFrame || lastFrameAt > 0 };
    if (isFailed) return { state: 'unavailable', ...times, waitingSince: 0 };
    if (!video) return { state: 'inactive', ...times, waitingSince: 0 };
    if (hasFrame && isPaused()) return { state: 'inactive', reason: 'health.reason.paused', ...times, waitingSince: 0 };
    const waitingSince = Math.max(lastFrameAt, dueAt);
    if (!hasFrame) return { state: lastFrameAt ? 'reconnecting' : 'connecting', ...times, waitingSince };
    if (now() - progressAt >= STALL_WARN_MS) return { state: 'stalled', ...times, waitingSince };
    if (now() - waitingSince >= STALL_WARN_MS) return { state: 'unverified', reason: 'health.reason.unverified', ...times, waitingSince: 0 };
    // A moving picture is not news every second
    return { state: 'streaming', ...times, lastFrameAt: 0, waitingSince: 0 };
  }
  function report() {
    const state = describe();
    const text = JSON.stringify(state);
    if (text === shared) return;
    shared = text;
    onChange(state);
  }

  function letGo() {
    observer?.stop();
    window.clearInterval(ticker);
    window.clearTimeout(retryTimer);
    observer = video = ticker = retryTimer = null;
    retryAt = 0;
    hasFrame = false;
  }

  function startAgain() {
    attempt += 1;
    letGo();
    restart();
  }

  async function tick() {
    const watched = observer;
    const { evidence } = await watched.check();
    if (observer !== watched) return;
    const sinceCheck = now() - checkedAt;
    checkedAt = now();
    if (document.hidden || (hasFrame && isPaused())) {
      // No pictures are due
      dueAt = progressAt = now();
      playingSince = 0;
    } else if (evidence === 'fresh') {
      hasFrame = true;
      lastFrameAt = progressAt = now();
      playingSince ||= now();
      if (now() - playingSince > STABLE_MS) attempt = 0;
    } else {
      playingSince = 0;
      // No proof either way is no reason to start again
      if (evidence === 'unknown') progressAt = Math.min(now(), progressAt + sinceCheck);
      if (now() - progressAt >= (hasFrame ? limit : Math.max(limit, OPEN_TIMEOUT_MS))) {
        startAgain();
        return;
      }
    }
    report();
  }

  return {
    /** A new player starts on this video */
    opening(element) {
      letGo();
      video = element;
      isFailed = false;
      dueAt = progressAt = checkedAt = now();
      playingSince = 0;
      // Every start in vain is followed by a longer wait
      limit = Math.max(STALL_RECONNECT_MS, attempt ? liveRetryDelay(attempt) : 0);
      observer = createFrameObserver(video);
      ticker = window.setInterval(tick, TICK_MS);
      report();
    },
    /** The player gave up */
    failed({ retryable = true } = {}) {
      letGo();
      isFailed = true;
      if (retryable) {
        const delay = liveRetryDelay(attempt);
        retryAt = now() + delay;
        retryTimer = window.setTimeout(startAgain, delay);
      }
      report();
    },
    /** The operator asked, or the camera is back: quick retries again */
    reset() {
      window.clearTimeout(retryTimer);
      retryTimer = null;
      retryAt = 0;
      attempt = 0;
      report();
    },
    /** The player is gone. forget: what it showed must not count any more */
    close({ forget = false } = {}) {
      letGo();
      isFailed = false;
      if (forget) lastFrameAt = attempt = 0;
      report();
    },
    destroy: letGo,
  };
}
