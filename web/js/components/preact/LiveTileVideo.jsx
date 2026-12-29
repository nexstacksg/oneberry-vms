/**
 * The picture of a Live View tile: the live camera, or its recording when Live View
 * plays the past. All tiles follow the clock in live-playback.js; a tile never
 * changes it, except when the user picks another time.
 */

import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import dayjs from 'dayjs';
import { fetchJSON } from '../../fetch-utils.js';
import { getForcedAspectVideoStyle } from '../../utils/aspect-ratio-utils.js';
import { formatFilenameTimestamp } from '../../utils/date-utils.js';
import { recordingStalled, shouldSeekWaitingClip } from '../../utils/recording-buffer.js';
import { SHORT_GAP_SECONDS, clipOffset, clipRate, findNextClip, followClock } from '../../utils/live-timeline.js';
import {
  findLoadedClip,
  getFootage,
  loadFootage,
  recordingNow,
  resolveFootage,
  subscribeFootage,
} from '../../utils/recorded-footage.js';
import { loadOpenClip, needsFinishedClip, rejectOpenClip } from '../../utils/open-recording.js';
import { playOpenClip } from '../../utils/open-clip-player.js';
import {
  getPlayback,
  getPlaybackTime,
  returnToLive,
  seekPlayback,
  setTileState,
  usePlayback,
} from '../../utils/live-playback.js';
import { showSnapshotPreview } from './UI.jsx';
import { FOCUS_GRACE_MS } from '../../utils/live-focus.js';
import { ExpandButton } from './ExpandButton.jsx';
import { TileHealth } from './TileHealth.jsx';

// To the status signals, a tile that plays the past shows nothing live
const PLAYBACK = { state: 'inactive', reason: 'health.reason.playback' };
const TICK_MS = 250;
const PRELOAD_SECONDS = 8;
const LOADING_DELAY_MS = 400;
// After a jump the picture gets this long to settle before the next one
const JUMP_PAUSE_MS = 2500;
const RETRY_MS = 10000;

// Cameras whose recordings this browser can't play: ask for converted copies at once
const camerasToConvert = new Set();

const clock = (time) => dayjs.unix(time).format('HH:mm:ss');

export function dayAndClock(time) {
  const value = dayjs.unix(time);
  return value.isSame(dayjs(), 'day') ? value.format('HH:mm:ss') : value.format('MMM D, HH:mm:ss');
}

// pieces: many videos share the few connections a browser opens to one server
const clipUrl = (clip) => `/api/recordings/play/${clip.id}?pieces=1&v=${clip.id}-${clip.start_timestamp}-${clip.end_timestamp}`;

// sealed: the clip is still being recorded. Its finished file is loaded anew
const isSameClip = (a, b) => Boolean(a && b) && a.id === b.id && Boolean(a.sealed) === Boolean(b.sealed);

function RecordingPlayer({ tileKey, stream, forcedAspectRatio, soundOn, onSoundBlocked, isExpanded, onToggleExpanded }) {
  const playback = usePlayback();
  const camera = stream.name;
  const videoRefs = [useRef(null), useRef(null)];
  // Two video elements: one shows, the other loads the next clip or the next
  // picked time, so the picture never goes black in between
  const clipsRef = useRef([null, null]);
  const activeRef = useRef(0);
  // The slot that takes over as soon as it has its picture
  const pendingRef = useRef(null);
  // What this camera has at the time of the clock, until when:
  // { type: 'clip', clip, until }, { type: 'gap', until } or { type: 'error', until, retryAt }
  const placeRef = useRef(null);
  const requestRef = useRef(0);
  const isLocatingRef = useRef(false);
  const jumpRef = useRef({ at: 0, seconds: 0 });
  const slowSinceRef = useRef(0);
  const isExtendingRef = useRef(false);
  // What feeds a slot whose clip is still being recorded
  const feedsRef = useRef([null, null]);
  const [activeSlot, setActiveSlot] = useState(0);
  const [hasPicture, setHasPicture] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [gap, setGap] = useState(null);
  const [error, setError] = useState('');

  const isActive = (slot) => slot === activeRef.current && pendingRef.current === null;

  // Called often: tells the clock and the user whether this tile keeps up
  const report = (state) => {
    if (state !== 'loading') {
      slowSinceRef.current = 0;
      setIsLoading(false);
      setTileState(tileKey, state);
      return;
    }
    if (!slowSinceRef.current) slowSinceRef.current = Date.now();
    if (Date.now() - slowSinceRef.current < LOADING_DELAY_MS) return;
    setIsLoading(true);
    setTileState(tileKey, 'loading');
  };

  const fail = (message, until = Infinity, retryAt = Infinity) => {
    pendingRef.current = null;
    placeRef.current = { type: 'error', until, retryAt };
    setError(message);
    report('empty');
    pauseAll();
  };

  const pauseAll = () => videoRefs.forEach(({ current: video }) => { if (video && !video.paused) video.pause(); });

  const targetOf = (clip, video) => {
    const offset = clipOffset(clip, getPlaybackTime() ?? clip.start_timestamp, video.duration);
    return Number.isFinite(video.duration) ? Math.min(offset, Math.max(0, video.duration - 0.05)) : offset;
  };

  const stopFeed = (slot) => {
    feedsRef.current[slot]?.close();
    feedsRef.current[slot] = null;
  };

  const loadClip = (slot, clip, converted = false) => {
    const next = { ...clip, converted, converting: false, stall: null };
    stopFeed(slot);
    clipsRef.current[slot] = next;
    Object.assign(videoRefs[slot].current.dataset, { recording: clip.id, start: clip.start_timestamp, open: Boolean(clip.sealed) });
    if (clip.sealed) {
      const seconds = Math.max(0, (getPlaybackTime() ?? clip.start_timestamp) - clip.start_timestamp);
      feedsRef.current[slot] = playOpenClip(videoRefs[slot].current, clip, seconds,
        (isUnsupported) => openClipFailed(slot, isUnsupported));
      return;
    }
    if (!converted && camerasToConvert.has(camera)) {
      convertClip(slot, next);
      return;
    }
    const video = videoRefs[slot].current;
    video.src = `${clipUrl(clip)}${converted ? '&transcode=1' : ''}`;
    video.load();
  };

  // This browser may not play the camera's codec: ask for a converted copy
  const convertClip = async (slot, clip) => {
    clip.converting = true;
    const isWanted = () => clipsRef.current[slot] === clip;
    if (slot === activeRef.current && placeRef.current?.clip?.id === clip.id) pendingRef.current = slot;
    const giveUpAt = Date.now() + 60000;
    while (isWanted() && Date.now() < giveUpAt) {
      const result = await fetchJSON(`/api/recordings/play/${clip.id}?prepare=1`, { retries: 0 }).catch(() => null);
      if (!isWanted()) return;
      if (!result) break;
      if (result.status === 'ready') {
        if (clip.isUnsupported) camerasToConvert.add(camera);
        loadClip(slot, clip, true);
        return;
      }
      await new Promise((resolve) => { window.setTimeout(resolve, 2000); });
    }
    if (isWanted()) clipFailed(slot);
  };

  const clipFailed = (slot) => {
    const clip = clipsRef.current[slot];
    clipsRef.current[slot] = null;
    const place = placeRef.current;
    if (clip && place?.type === 'clip' && place.clip.id === clip.id) fail("This recording can't be played.", place.until);
  };

  // It has just finished, or this browser needs a converted copy of the finished clip
  const openClipFailed = (slot, isUnsupported) => {
    const clip = clipsRef.current[slot];
    stopFeed(slot);
    clipsRef.current[slot] = null;
    if (!clip) return;
    rejectOpenClip(clip.id, isUnsupported);
    if (isSameClip(placeRef.current?.clip, clip)) locate();
  };

  const handleVideoError = (slot) => {
    const clip = clipsRef.current[slot];
    if (!clip || !videoRefs[slot].current?.getAttribute('src')) return;
    if (clip.sealed) {
      openClipFailed(slot, false);
      return;
    }
    // 3: can't decode, 4: not supported (not a lost connection)
    clip.isUnsupported = videoRefs[slot].current.error?.code >= 3;
    if (clip.converted) clipFailed(slot);
    else convertClip(slot, clip);
  };

  // A clip still being recorded grows while it plays. Once it is finished, its
  // file takes over where the last known piece ends: load that in time.
  const extendOpenClip = async (clip) => {
    if (isExtendingRef.current) return;
    isExtendingRef.current = true;
    const { segments } = getFootage(camera, clip.start_timestamp, clip.end_timestamp);
    const finished = segments.find((segment) => segment.id === clip.id && !segment.in_progress);
    const longer = finished || await loadOpenClip(camera, clip.start_timestamp);
    isExtendingRef.current = false;
    if (pendingRef.current !== null || !isSameClip(placeRef.current?.clip, clip)) return;
    if (!longer) loadFootage(camera, recordingNow() - 60, recordingNow(), 1000); // It has just finished
    if (longer?.id !== clip.id || longer.end_timestamp <= clip.end_timestamp) return;
    if (finished) {
      const slot = 1 - activeRef.current;
      if (!isSameClip(clipsRef.current[slot], finished)) loadClip(slot, { ...finished, startAt: clip.end_timestamp - clip.start_timestamp });
      return;
    }
    feedsRef.current[activeRef.current]?.extend(longer.sealed);
    clipsRef.current[activeRef.current] = { ...clipsRef.current[activeRef.current], ...longer };
    placeRef.current = { type: 'clip', clip: longer, until: longer.end_timestamp };
  };

  // The clip being recorded comes next: have it waiting
  const preloadOpenClip = async (clip) => {
    const slot = 1 - activeRef.current;
    if (isExtendingRef.current || clipsRef.current[slot]?.sealed) return;
    isExtendingRef.current = true;
    const next = await loadOpenClip(camera, clip.end_timestamp);
    isExtendingRef.current = false;
    if (!next || pendingRef.current !== null || !isSameClip(placeRef.current?.clip, clip)) return;
    if (next.start_timestamp >= clip.end_timestamp - 1) loadClip(slot, next);
  };

  // The waiting clip has its picture: show it
  const showPending = (slot) => {
    const video = videoRefs[slot].current;
    if (pendingRef.current !== slot || !video || video.seeking || video.readyState < 2) return;
    pendingRef.current = null;
    activeRef.current = slot;
    jumpRef.current = { ...jumpRef.current, at: Date.now() };
    setActiveSlot(slot);
    setHasPicture(true);
    report('ready');
    tickRef.current();
  };

  // Footage goes on over the clip that follows, also after a short gap
  const endOfClip = (clip) => {
    if (clip.sealed) return { next: null, until: clip.end_timestamp };
    const { segments } = getFootage(camera, clip.start_timestamp, clip.end_timestamp + SHORT_GAP_SECONDS);
    const next = findNextClip(segments, clip);
    const follows = next && !next.in_progress && next.start_timestamp - clip.end_timestamp <= SHORT_GAP_SECONDS;
    return { next: follows ? next : null, until: follows ? next.start_timestamp : clip.end_timestamp };
  };

  const showClip = (clip) => {
    setError('');
    setGap(null);
    const { until } = endOfClip(clip);
    placeRef.current = { type: 'clip', clip, until };
    const active = activeRef.current;
    const activeVideo = videoRefs[active].current;
    if (clip.sealed && isSameClip(clipsRef.current[active], clip)) feedsRef.current[active]?.extend(clip.sealed);
    const isLoaded = !clip.sealed || feedsRef.current[active]?.covers(getPlaybackTime() - clip.start_timestamp);
    if (isSameClip(clipsRef.current[active], clip) && activeVideo.readyState >= 1 && isLoaded) {
      pendingRef.current = active;
      const target = targetOf(clip, activeVideo);
      if (Math.abs(activeVideo.currentTime - target) > 0.05) activeVideo.currentTime = target;
      showPending(active);
      return;
    }
    const slot = 1 - active;
    const video = videoRefs[slot].current;
    pendingRef.current = slot;
    activeVideo.pause();
    if (clipsRef.current[slot]) clipsRef.current[slot].stall = null;
    const isWaiting = isSameClip(clipsRef.current[slot], clip)
      && (!clip.sealed || feedsRef.current[slot]?.covers(getPlaybackTime() - clip.start_timestamp));
    if (!isWaiting) {
      loadClip(slot, clip);
    } else if (video.readyState >= 1) {
      const target = targetOf(clip, video);
      if (shouldSeekWaitingClip(video, target, getPlayback())) video.currentTime = target;
      showPending(slot);
    }
  };

  const showGap = ({ start, end }) => {
    const time = getPlaybackTime();
    const { segments } = getFootage(camera, time, time);
    const isRecording = segments.some((segment) => segment.in_progress && segment.start_timestamp <= time);
    pendingRef.current = null;
    placeRef.current = { type: 'gap', until: end ?? Infinity };
    pauseAll();
    setError('');
    setGap({ start, end, time, isRecording, needsFinish: isRecording && needsFinishedClip(camera, time) });
    report('empty');
  };

  // Find what this camera has at the time of the clock
  const locate = async () => {
    requestRef.current += 1;
    const request = requestRef.current;
    const time = getPlaybackTime();
    if (time === null) return;
    // The finished file of a clip that was being recorded was loaded for this
    const waiting = clipsRef.current[1 - activeRef.current];
    const isExtension = waiting?.startAt && waiting.id === placeRef.current?.clip?.id
      && waiting.start_timestamp + waiting.startAt <= time + 0.1 && time < waiting.end_timestamp - 0.1;
    const known = isExtension ? waiting : findLoadedClip(camera, time);
    if (known) {
      isLocatingRef.current = false;
      showClip(known);
      loadFootage(camera, time, time);
      return;
    }
    isLocatingRef.current = true;
    try {
      let { segment, gap: found } = await resolveFootage(camera, time);
      if (request !== requestRef.current) return;
      if (!segment && found.start !== null && found.end !== null && found.end - found.start <= SHORT_GAP_SECONDS) {
        segment = findLoadedClip(camera, found.end);
      }
      if (!segment && found.end === null) {
        const open = await loadOpenClip(camera, time);
        if (request !== requestRef.current) return;
        if (open && time < open.end_timestamp - 0.1) segment = open;
      }
      isLocatingRef.current = false;
      if (segment) showClip(segment);
      else showGap(found);
    } catch (loadError) {
      if (request !== requestRef.current) return;
      isLocatingRef.current = false;
      const isRefused = loadError?.status === 403;
      fail(
        isRefused ? "You don't have access to this camera's recordings." : "Couldn't load the recordings of this camera.",
        Infinity,
        isRefused ? Infinity : Date.now() + RETRY_MS,
      );
    }
  };

  const playVideo = (video) => {
    video.play().catch((playError) => {
      // Browsers refuse sound until the page was clicked
      if (playError.name !== 'NotAllowedError' || video.muted) return;
      video.muted = true;
      onSoundBlocked?.();
    });
  };

  // A stalled media request may never fire either canplay or error. The
  // shared clock can be stopped here, so use elapsed time to recover.
  const waitForVideo = (slot) => {
    report('loading');
    const clip = clipsRef.current[slot];
    const video = videoRefs[slot].current;
    if (!clip || clip.converting || !recordingStalled(clip, video, performance.now())) return;
    if (clip.sealed) {
      openClipFailed(slot, false);
    } else if (!clip.retried) {
      pendingRef.current = slot;
      loadClip(slot, { ...clip, retried: true }, clip.converted);
    } else {
      clipsRef.current[slot] = null;
      video.removeAttribute('src');
      video.load();
      fail('Recording stalled. Retrying…', placeRef.current.until, Date.now() + RETRY_MS);
    }
  };

  // Keep the picture in step with the clock
  const followWith = (video, clip) => {
    const { playing, speed } = getPlayback();
    const target = targetOf(clip, video);
    const isAtEnd = video.ended || (Number.isFinite(video.duration) && target >= video.duration - 0.1);
    if (video.seeking || (video.readyState < (playing ? 3 : 2) && !isAtEnd)) {
      if (playing && video.paused && !video.seeking) playVideo(video);
      waitForVideo(activeRef.current);
      return;
    }
    const loaded = clipsRef.current[activeRef.current];
    if (loaded) loaded.stall = null;
    report('ready');
    const drift = video.currentTime - target;
    if (!playing) {
      if (!video.paused) video.pause();
      if (Math.abs(drift) > 0.15) video.currentTime = target;
      return;
    }
    if (isAtEnd && drift > -0.5) return;
    if (getPlaybackTime() < clip.start_timestamp) {
      // In a short gap: its first picture is shown already
      if (!video.paused) video.pause();
      return;
    }
    const { jump, rate } = followClock(drift, speed);
    if (jump && Date.now() - jumpRef.current.at > JUMP_PAUSE_MS) {
      // Aim a little ahead: the clock runs on while the video jumps
      const ahead = Math.min(2, jumpRef.current.seconds) * speed;
      jumpRef.current = { at: Date.now(), seconds: jumpRef.current.seconds };
      video.currentTime = Math.min(target + ahead, Math.max(target, (video.duration || target) - 0.1));
    }
    const wanted = speed * clipRate(clip, video.duration) * rate;
    if (Math.abs(video.playbackRate - wanted) > 0.001) {
      video.defaultPlaybackRate = wanted;
      video.playbackRate = wanted;
    }
    if (video.paused && !video.ended) playVideo(video);
  };

  const tick = () => {
    const entry = getPlayback();
    const place = placeRef.current;
    if (!entry) return;
    if (isLocatingRef.current || !place) {
      report('loading');
      return;
    }
    const time = getPlaybackTime();
    if (time >= place.until || (place.type === 'error' && Date.now() >= place.retryAt)) {
      locate();
      return;
    }
    if (place.type !== 'clip') return;
    if (pendingRef.current !== null) {
      waitForVideo(pendingRef.current);
      return;
    }
    followWith(videoRefs[activeRef.current].current, place.clip);
    if (placeRef.current !== place || isLocatingRef.current) return;

    if (pendingRef.current === null && (place.until - time) / entry.speed < PRELOAD_SECONDS) {
      const { next } = endOfClip(place.clip);
      const slot = 1 - activeRef.current;
      if (next && clipsRef.current[slot]?.id !== next.id) loadClip(slot, next);
      if (place.clip.sealed) extendOpenClip(place.clip);
      else if (!next) preloadOpenClip(place.clip);
    }
  };
  const tickRef = useRef(tick);
  tickRef.current = tick;
  const locateRef = useRef(locate);
  locateRef.current = locate;

  useEffect(() => {
    const timer = window.setInterval(() => tickRef.current(), TICK_MS);
    const unsubscribe = subscribeFootage((changed) => {
      const place = placeRef.current;
      if (changed !== camera || !place || isLocatingRef.current) return;
      // The clip that follows may be finished now, or a gap may have an end
      if (place.type === 'clip') placeRef.current = { ...place, until: endOfClip(place.clip).until };
      else if (place.type === 'gap') locateRef.current();
    });
    return () => {
      requestRef.current += 1;
      window.clearInterval(timer);
      unsubscribe();
      setTileState(tileKey, null);
      videoRefs.forEach(({ current: video }, slot) => {
        stopFeed(slot);
        clipsRef.current[slot] = null;
        if (!video) return;
        video.pause();
        video.removeAttribute('src');
        video.load();
      });
    };
  }, []);

  // The user picked another time
  useEffect(() => {
    if (!playback) return;
    slowSinceRef.current = 0;
    setTileState(tileKey, 'loading');
    locate();
  }, [playback?.seekId]);

  useEffect(() => {
    tick();
  }, [playback?.playing, playback?.speed]);

  const applySound = useCallback(() => {
    videoRefs.forEach(({ current: video }, slot) => {
      if (video) video.muted = !soundOn || slot !== activeSlot;
    });
  }, [soundOn, activeSlot]);
  useEffect(applySound, [applySound]);

  if (!playback) return null;
  const forcedStyle = getForcedAspectVideoStyle(forcedAspectRatio);

  const takeSnapshot = () => {
    const video = videoRefs[activeRef.current].current;
    if (!video?.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    showSnapshotPreview(canvas.toDataURL('image/jpeg', 0.95), `${camera} ${formatFilenameTimestamp(dayjs.unix(getPlaybackTime()))}`);
  };

  return (
    <div className="live-recording" data-testid="tile-recording" data-camera={camera}>
      {[0, 1].map((slot) => (
        <video
          key={slot}
          ref={videoRefs[slot]}
          preload="auto"
          muted
          playsInline
          disablePictureInPicture
          style={{ ...forcedStyle, visibility: slot === activeSlot && hasPicture && !gap && !error ? 'visible' : 'hidden' }}
          onLoadedMetadata={(event) => {
            const video = event.currentTarget;
            const { startAt } = clipsRef.current[slot] || {};
            if (pendingRef.current !== slot) {
              if (startAt) video.currentTime = Math.min(startAt, Math.max(0, video.duration - 0.05));
              return;
            }
            const target = targetOf(clipsRef.current[slot], video);
            if (target > 0.05) video.currentTime = target;
          }}
          onLoadedData={() => showPending(slot)}
          onSeeking={() => { jumpRef.current.startedAt = Date.now(); }}
          onSeeked={() => {
            if (isActive(slot)) jumpRef.current.seconds = (Date.now() - (jumpRef.current.startedAt || Date.now())) / 1000;
            showPending(slot);
          }}
          onCanPlay={() => showPending(slot)}
          onError={() => handleVideoError(slot)}
        />
      ))}

      {error ? (
        <div className="live-recording-message" role="status"><strong>{error}</strong></div>
      ) : gap?.isRecording ? (
        <div className="live-recording-message" role="status" data-testid="tile-no-recording">
          <strong>Still recording</strong>
          <span>{gap.needsFinish ? 'This browser can play this part once its recording is finished' : 'This part can be played in a moment'}</span>
        </div>
      ) : gap ? (
        <div className="live-recording-message" role="status" data-testid="tile-no-recording">
          <strong>No recording</strong>
          <span>
            {gap.start !== null && gap.end !== null ? `${clock(gap.start)} to ${clock(gap.end)}`
              : gap.end !== null ? `Until ${dayAndClock(gap.end)}`
                : gap.start !== null ? `Since ${dayAndClock(gap.start)}` : `At ${dayAndClock(gap.time)}`}
          </span>
          {gap.end !== null ? (
            <button type="button" onClick={() => seekPlayback(gap.end, { playing: true })}>Skip to {dayAndClock(gap.end)}</button>
          ) : (
            <button type="button" onClick={returnToLive}>Go live</button>
          )}
        </div>
      ) : isLoading ? (
        <div className={`live-recording-message ${hasPicture ? 'is-over-picture' : ''}`} role="status" data-testid="tile-loading"><span>Loading recording…</span></div>
      ) : null}

      <TileHealth stream={stream} player={PLAYBACK} />

      {hasPicture && !gap && !error && (
        <div className="live-recording-tools">
          <button type="button" title="Take snapshot" aria-label="Take snapshot" onClick={takeSnapshot}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" /><circle cx="12" cy="13" r="4" /></svg>
          </button>
          <ExpandButton isExpanded={isExpanded} onClick={(event) => onToggleExpanded(camera, event)} />
        </div>
      )}
    </div>
  );
}

/**
 * tileKey       identifies the tile, also across tabs; empty where there is no timeline
 * visible       false for tiles of a tab in the background: they don't play recordings
 * soundOn       this is the tile the user listens to
 * VideoCell     the live player; not mounted while a recording plays
 */
// A camera of a tab in the background keeps playing this long, for a quick look
// at another tab. Then it gives up its connection and keeps its last picture.
const HIDDEN_TILE_GRACE_MS = FOCUS_GRACE_MS;

function useIsHiddenLong(visible) {
  const [isLong, setIsLong] = useState(false);
  useEffect(() => {
    if (visible) {
      setIsLong(false);
      return undefined;
    }
    const timer = window.setTimeout(() => setIsLong(true), HIDDEN_TILE_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, [visible]);
  return isLong && !visible;
}

/**
 * @param {boolean} props.isFocused   this camera is looked at alone
 * @param {boolean} props.isReleased  another one is, for long enough: no live connection, no recording
 */
export function LiveTileVideo({ tileKey, visible, VideoCell, soundOn, onSoundBlocked, isReleased, ...cellProps }) {
  const isHiddenLong = useIsHiddenLong(visible);
  // Already let go when its tab went to the background: it does not come back for that
  const wasReleasedRef = useRef(false);
  if (visible) wasReleasedRef.current = Boolean(isReleased);
  const isLetGo = isReleased || isHiddenLong || (!visible && wasReleasedRef.current);
  const isPlayback = usePlayback(Boolean) && Boolean(tileKey);
  if (!isPlayback) {
    return <VideoCell {...cellProps} isReleased={isLetGo} soundOn={tileKey ? soundOn : undefined} />;
  }
  if (!visible || isReleased) return null;
  return (
    <RecordingPlayer
      key={cellProps.stream.name}
      tileKey={tileKey}
      stream={cellProps.stream}
      forcedAspectRatio={cellProps.forcedAspectRatio}
      soundOn={soundOn}
      onSoundBlocked={onSoundBlocked}
      isExpanded={cellProps.isFocused}
      onToggleExpanded={cellProps.onToggleFullscreen}
    />
  );
}
