/**
 * The live view of one tile. It alone decides when this tile connects,
 * reconnects, changes stream and lets go, so nothing can do so in parallel.
 *
 * It has two video elements. A new stream loads in the hidden one and takes
 * over with its first picture; until then the old one stays. When there is
 * nothing to show, the last picture stays on a canvas, marked as old.
 */

import { clientCapacity } from './live-capacity.js';
import { createFailover } from './live-failover.js';
import { LIVE_ERROR_KINDS } from './live-error.js';
import { createFrameObserver } from './live-progress.js';
import { createConnectGate, isSustainedRetry, liveRetryDelay } from './live-retry.js';

const TICK_MS = 1000;
// Without a new picture: normal jitter, then a warning, a nudge, a reconnect
export const STALL_WARN_MS = 3000;
export const STALL_NUDGE_MS = 6000;
export const STALL_RECONNECT_MS = 10000;
// After the page was hidden or the PC slept, a dead connection shows sooner
export const WAKE_RECONNECT_MS = 4000;
// Playing this long means it works again: the next failure starts fresh
const STABLE_MS = 10000;
// A reason is shown over the tile once quick recovery has not helped
const UNAVAILABLE_AFTER_MS = 20000;
// A connecting tile makes room for the next one once the server answered, or
// after this long. Waiting for the first picture costs nothing worth queueing for.
const GATE_HOLD_MS = 3000;
const MAX_STILL_WIDTH = 960;

const connectGate = createConnectGate(16);

/* One clock for all tiles */
const players = new Set();
let clock = null;
let lastTickAt = 0;

function tickAll() {
  const now = Date.now();
  const wasAsleep = now - lastTickAt > TICK_MS * 5;
  lastTickAt = now;
  if (document.hidden) return;
  players.forEach((player) => {
    if (wasAsleep) player.revalidate();
    player.tick();
  });
}
const revalidateAll = () => {
  if (document.hidden) return;
  lastTickAt = Date.now();
  players.forEach((player) => player.revalidate());
};

function addPlayer(player) {
  players.add(player);
  if (clock) return;
  lastTickAt = Date.now();
  clock = window.setInterval(tickAll, TICK_MS);
  document.addEventListener('visibilitychange', revalidateAll);
  window.addEventListener('online', revalidateAll);
}

function removePlayer(player) {
  players.delete(player);
  if (players.size || !clock) return;
  window.clearInterval(clock);
  clock = null;
  document.removeEventListener('visibilitychange', revalidateAll);
  window.removeEventListener('online', revalidateAll);
}

/**
 * @param {Object} parts
 * @param {HTMLVideoElement[]} parts.videos  two of them
 * @param {HTMLCanvasElement} parts.still
 * @param {Function} parts.openConnection    see live-connections.js
 * @param {(profile: 'high'|'low') => 'up'|'down'|'unknown'} parts.getUpstream  what the server receives
 * @param {() => Promise} [parts.registerAgain]  the relay does not know the camera
 * @param {(state: Object) => void} parts.onChange
 */
export function createLivePlayer({ videos, still, openConnection, getUpstream, registerAgain, onChange }) {
  // What the tile asks for: { camera, sources: {high, low}, profile, canSwitch,
  // transport, backchannel, soundOn, isActive, isPaused, isFirst, keepPicture,
  // inactiveReason, delay }
  let want = null;
  let current = null; // the stream on screen
  let next = null; // the stream that is to take over
  let activeSlot = 0;
  let attempt = 0;
  let retry = null; // { timer, at, profile }
  let stoppedSource = ''; // failed for good: only a change or the operator tries it again
  let failure = null;
  let lastFrameAt = 0; // of the picture on the tile, also when it is only a still
  let dueAt = 0; // pictures are expected since then: a tile that was suspended is not late
  let progressAt = 0; // counts up while pictures are due and seen not to come
  let checkedAt = 0;
  let hasStill = false;
  let isPlayingWell = 0; // since when
  let sawUpstreamDown = false;
  let hasRegisteredAgain = false;
  let reportedState = '';
  let isDestroyed = false;
  const failover = createFailover();
  const now = () => Date.now();
  // The one rule for every connection, retry and change of stream
  const mayConnect = () => Boolean(want?.isActive) && !want.isPaused && !isDestroyed;

  /* ---- What the tile shows ---- */

  function report() {
    if (isDestroyed) return;
    const state = describe();
    const key = JSON.stringify(state);
    if (key === reportedState) return;
    reportedState = key;
    onChange(state);
  }

  function describe() {
    const shown = current || next;
    const base = {
      state: 'connecting',
      profile: shown?.profile || want?.profile || null,
      transport: shown?.connection?.transport || null,
      width: current ? videos[current.slot].videoWidth : 0,
      height: current ? videos[current.slot].videoHeight : 0,
      activeSlot,
      hasPicture: Boolean(current) || hasStill,
      isLive: Boolean(current),
      hasStill: !current && hasStill,
      phase: next?.phase || null,
      failure,
      retryAt: retry?.at || 0,
      degraded: null,
      lastFrameAt: 0,
      waitingSince: 0,
    };
    if (!want?.isActive) return { ...base, state: 'inactive', reason: want?.inactiveReason, failure: null, lastFrameAt };
    if (want.isPaused) return { ...base, state: 'inactive', reason: 'health.reason.paused', failure: null, lastFrameAt };
    const quiet = current ? now() - progressAt : Infinity;
    const waitingSince = Math.max(lastFrameAt, dueAt);
    if (current && quiet < STALL_WARN_MS && now() - waitingSince >= STALL_WARN_MS) {
      // Not seen to have stopped, nor to be moving
      return { ...base, state: 'unverified', reason: 'health.reason.unverified', lastFrameAt };
    }
    if (current && quiet < STALL_WARN_MS) {
      const degraded = current.profile === want.profile ? null : current.profile === 'high' ? 'usingMain' : 'usingLow';
      // While a chosen stream is still loading, that is no degradation yet
      const isFallback = degraded && (failover.isUsingOther || failure);
      return { ...base, state: 'streaming', degraded: isFallback ? degraded : null };
    }
    const reason = failure ? LIVE_ERROR_KINDS[failure.kind]?.key : undefined;
    const isCameraGone = getUpstream(current?.profile || want.profile) === 'down';
    const stalled = {
      ...base,
      waitingSince,
      lastFrameAt,
      reason: isCameraGone ? 'health.reason.cameraGone' : reason,
      address: failure?.address || '',
    };
    if (current && quiet < STALL_RECONNECT_MS) return { ...stalled, state: 'stalled' };
    const isPermanent = failure && !LIVE_ERROR_KINDS[failure.kind]?.retryable;
    if (isPermanent || (lastFrameAt && now() - waitingSince > UNAVAILABLE_AFTER_MS) || (!lastFrameAt && failure && attempt > 1)) {
      return { ...stalled, state: 'unavailable' };
    }
    return current || failure || lastFrameAt ? { ...stalled, state: 'reconnecting' } : base;
  }

  // Set here rather than when the tile draws: the swap has to be exact
  function showActive() {
    videos.forEach((video, slot) => {
      const isShown = Boolean(current) && slot === activeSlot;
      video.dataset.shown = String(isShown);
      video.muted = !(isShown || (!current && slot === activeSlot)) || !want?.soundOn;
    });
    still.dataset.shown = String(!current && hasStill);
  }

  function keepStill() {
    const video = current && videos[current.slot];
    if (!video?.videoWidth || video.readyState < 2) return;
    try {
      const scale = Math.min(1, MAX_STILL_WIDTH / video.videoWidth);
      still.width = Math.round(video.videoWidth * scale);
      still.height = Math.round(video.videoHeight * scale);
      still.getContext('2d').drawImage(video, 0, 0, still.width, still.height);
      hasStill = true;
    } catch {
      hasStill = false;
    }
  }

  function dropStill() {
    hasStill = false;
    still.width = 0;
    still.height = 0;
  }

  /* ---- Connections ---- */

  function close(stream) {
    if (!stream) return;
    stream.isClosed = true;
    window.clearTimeout(stream.gateTimer);
    window.clearTimeout(stream.delayTimer);
    stream.leaveGate?.();
    stream.observer?.stop();
    stream.connection?.close();
    settle();
  }
  // Main as a replacement for low keeps its place until it is closed
  function settle() {
    const hasMain = [current, next].some((stream) => stream?.profile === 'high' && !stream.isClosed);
    // A paused tile won't call choose() again until resume. Cancel the
    // fallback decision too if its pending or playing main has gone away.
    if (want?.isPaused && !hasMain) failover.release();
    else failover.settle(want?.profile !== 'high' && hasMain);
  }
  const closeNext = () => {
    close(next);
    next = null;
  };
  const closeCurrent = () => {
    if (!current) return;
    keepStill();
    close(current);
    current = null;
    showActive();
  };
  const cancelRetry = () => {
    window.clearTimeout(retry?.timer);
    retry = null;
  };

  function connect(profile, delay = 0) {
    cancelRetry();
    closeNext();
    const stream = {
      profile,
      source: want.sources[profile],
      slot: current ? 1 - current.slot : activeSlot,
      phase: 'offer',
    };
    next = stream;
    stoppedSource = '';
    showActive();
    const start = () => {
      if (stream.isClosed) return;
      stream.leaveGate = connectGate.enter(() => {
        stream.gateTimer = window.setTimeout(() => stream.leaveGate?.(), GATE_HOLD_MS);
        stream.connection = openConnection({
          video: videos[stream.slot],
          camera: want.camera,
          source: stream.source,
          transport: want.transport,
          backchannel: want.backchannel,
          onPhase: (phase) => {
            stream.phase = phase;
            if (phase === 'media') stream.leaveGate?.();
            report();
          },
          onFrame: () => takeOver(stream),
          onFail: (result) => failed(stream, result),
        });
        report();
      }, { first: want.isFirst });
      // It may have opened before enter() returned
      if (stream.isClosed) stream.leaveGate();
    };
    if (delay > 0) stream.delayTimer = window.setTimeout(start, delay);
    else start();
    report();
  }

  function takeOver(stream) {
    if (stream !== next) return;
    const old = current;
    next = null;
    current = stream;
    activeSlot = stream.slot;
    failure = null;
    hasRegisteredAgain = false;
    isPlayingWell = now();
    lastFrameAt = progressAt = checkedAt = now();
    stream.observer = createFrameObserver(videos[stream.slot], () => stream.connection?.pc);
    window.clearTimeout(stream.gateTimer);
    stream.leaveGate();
    failover.played(stream.profile);
    dropStill();
    showActive();
    close(old);
    apply();
  }

  function failed(stream, result) {
    if (stream !== next && stream !== current) return;
    const isReroute = result.reroute;
    if (stream === current) closeCurrent();
    else closeNext();
    if (!mayConnect()) {
      // The operator paused it: the picture stays, resuming connects again
      report();
      return;
    }
    if (isReroute) {
      connect(stream.profile);
      return;
    }
    failure = result;
    isPlayingWell = 0;
    failover.failed(stream.profile, { permanent: result.kind === 'codec_unsupported' });
    if (result.kind === 'stream_missing' && attempt >= 2 && !hasRegisteredAgain) {
      // Once, and only after waiting: the server registers its cameras itself
      hasRegisteredAgain = true;
      registerAgain?.();
    }
    if (!LIVE_ERROR_KINDS[result.kind]?.retryable) stoppedSource = stream.source;
    const profile = choose();
    // Over to the other stream at once; anything else waits its turn
    if (failover.isUsingOther && profile !== stream.profile) apply();
    else if (stoppedSource === want.sources[profile]) report();
    else scheduleRetry(profile);
  }

  function scheduleRetry(profile) {
    cancelRetry();
    const delay = liveRetryDelay(attempt);
    attempt += 1;
    retry = { profile, at: now() + delay, timer: window.setTimeout(retryNow, delay) };
    report();
  }

  function retryNow() {
    cancelRetry();
    if (!mayConnect()) return;
    const profile = choose();
    // Nobody looks: revalidate() goes on when the page is shown again
    if (document.hidden) {
      retry = { profile, at: now() };
      return;
    }
    // The server has no picture either. Look again later, only now and then for real.
    if (getUpstream(profile) === 'down' && !isSustainedRetry(attempt)) {
      sawUpstreamDown = true;
      scheduleRetry(profile);
      return;
    }
    connect(profile);
  }

  function choose() {
    const profile = failover.choose(want.profile, want.canSwitch, {
      high: getUpstream('high'),
      low: getUpstream('low'),
    });
    settle();
    return profile;
  }

  /** Bring the connections in line with what is wanted */
  function apply() {
    if (!want.isActive) {
      cancelRetry();
      closeNext();
      if (want.keepPicture) {
        closeCurrent();
      } else {
        close(current);
        current = null;
        dropStill();
        showActive();
        lastFrameAt = 0;
      }
      failure = null;
      stoppedSource = '';
      attempt = 0;
      failover.release();
      report();
      return;
    }
    if (want.isPaused) {
      cancelRetry();
      closeNext();
      settle();
      report();
      return;
    }
    const profile = choose();
    if (current?.source === want.sources[profile]) {
      if (next && next.source !== current.source) closeNext();
      if (!next) {
        cancelRetry();
        failure = null;
      }
    } else if (next?.source !== want.sources[profile] && retry?.profile !== profile && stoppedSource !== want.sources[profile]) {
      connect(profile, current || lastFrameAt ? 0 : want.delay);
    }
    report();
  }

  /* ---- Watching the picture ---- */

  async function tick() {
    if (!mayConnect()) return;
    if (!retry && choose() !== (next || current)?.profile) apply();
    else if (retry && choose() !== retry.profile) apply();
    if (getUpstream(want.profile) === 'down') sawUpstreamDown = true;
    else if (sawUpstreamDown && getUpstream(want.profile) === 'up') {
      sawUpstreamDown = false;
      upstreamIsBack();
    }
    const stream = current;
    if (!stream) {
      report();
      return;
    }
    const video = videos[stream.slot];
    const { evidence, decoded, lost } = await stream.observer.check();
    if (stream !== current || !mayConnect()) return;
    const sinceCheck = now() - checkedAt;
    checkedAt = now();
    if (decoded > 0) clientCapacity.report(decoded, lost);
    if (evidence === 'fresh') {
      lastFrameAt = progressAt = now();
      if (!isPlayingWell) isPlayingWell = now();
      if (now() - isPlayingWell > STABLE_MS) {
        attempt = 0;
      }
      failover.played(stream.profile);
      stream.isNudged = false;
      stream.isWaking = false;
    } else if (evidence === 'unknown') {
      // No proof either way: neither fresh nor a reason to reconnect
      progressAt = Math.min(now(), progressAt + sinceCheck);
      isPlayingWell = 0;
    } else if (!next) {
      watchStall(stream, video);
    }
    report();
  }

  function watchStall(stream, video) {
    const quiet = now() - progressAt;
    isPlayingWell = 0;
    if (quiet >= STALL_NUDGE_MS && !stream.isNudged) {
      stream.isNudged = true;
      video.play().catch(() => {});
    }
    const limit = stream.isWaking ? WAKE_RECONNECT_MS : STALL_RECONNECT_MS;
    if (quiet < Math.min(limit, STALL_NUDGE_MS)) return;
    // The camera sends nothing to the server: a new connection gets nothing
    // either, and this one goes on by itself when the camera is back
    if (getUpstream(stream.profile) === 'down') {
      failover.failed(stream.profile);
      if (choose() !== stream.profile) apply();
      return;
    }
    if (quiet < limit) return;
    failed(stream, { kind: 'connection_lost', detail: `no new picture for ${Math.round(quiet / 1000)} s` });
  }

  /** The server receives the camera again: do not wait for the next retry */
  function upstreamIsBack() {
    if (current) current.isWaking = true;
    if (current) progressAt = Math.max(progressAt, now() - STALL_WARN_MS);
    else if (retry || failure) {
      attempt = 0;
      connect(choose(), Math.random() * 1000);
    }
  }

  const player = {
    tick,
    update(changes) {
      const previous = want;
      want = { ...want, ...changes };
      if (previous && previous.camera !== want.camera) {
        failover.reset();
        cancelRetry();
        closeNext();
        close(current);
        current = null;
        dropStill();
        lastFrameAt = 0;
        failure = null;
        attempt = 0;
        stoppedSource = '';
      }
      const hasNewSource = previous && JSON.stringify(previous.sources) !== JSON.stringify(want.sources);
      if (previous && (hasNewSource || previous.profile !== want.profile || previous.isActive !== want.isActive)) {
        // A new wish does not wait for the retry of the old one
        cancelRetry();
        attempt = 0;
        stoppedSource = '';
      }
      if (previous?.isPaused && !want.isPaused) {
        // Look once whether what was paused still works
        attempt = 0;
        stoppedSource = '';
        failure = null;
        if (current) current.isWaking = true;
      }
      if (previous?.isActive !== want.isActive || previous?.isPaused !== want.isPaused) dueAt = progressAt = checkedAt = now();
      showActive();
      apply();
    },
    /** The operator asked: start again with everything */
    retry() {
      if (!mayConnect()) return;
      failover.reset();
      failure = null;
      attempt = 0;
      hasRegisteredAgain = false;
      closeCurrent();
      connect(choose());
    },
    /** The page, network or PC is back: find out quickly whether pictures still come */
    revalidate() {
      if (!mayConnect()) return;
      dueAt = checkedAt = now();
      if (current) {
        current.isWaking = true;
        progressAt = now();
      } else if (retry) {
        attempt = 0;
        connect(choose(), Math.random() * 1000);
      }
    },
    get video() { return videos[activeSlot]; },
    get connection() { return current?.connection || null; },
    destroy() {
      isDestroyed = true;
      cancelRetry();
      close(next);
      close(current);
      next = current = null;
      failover.release();
      removePlayer(player);
    },
  };
  addPlayer(player);
  return player;
}
