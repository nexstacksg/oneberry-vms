/**
 * The picture of a Live View tile: the live camera, or one of its recordings
 * when the timeline was moved into the past.
 */

import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import dayjs from 'dayjs';
import { fetchJSON } from '../../fetch-utils.js';
import { getForcedAspectVideoStyle } from '../../utils/aspect-ratio-utils.js';
import { formatFilenameTimestamp } from '../../utils/date-utils.js';
import { SHORT_GAP_SECONDS, findNextClip } from '../../utils/live-timeline.js';
import { getFootage, loadFootage, recordingNow, resolveFootage } from '../../utils/recorded-footage.js';
import {
  getTilePlayback,
  returnTileToLive,
  seekTile,
  updateTilePlayback,
  useTilePlayback,
} from '../../utils/tile-playback.js';
import { showSnapshotPreview } from './UI.jsx';

const PRELOAD_SECONDS = 8;
const LOADING_DELAY_MS = 400;
// Playback that catches up with a camera recording right now returns to live
const CAUGHT_UP_SECONDS = 90;

const clock = (time) => dayjs.unix(time).format('HH:mm:ss');

function dayAndClock(time) {
  const value = dayjs.unix(time);
  return value.isSame(dayjs(), 'day') ? value.format('HH:mm:ss') : value.format('MMM D, HH:mm:ss');
}

const clipUrl = (clip) => `/api/recordings/play/${clip.id}?v=${clip.id}-${clip.start_timestamp}-${clip.end_timestamp}`;

function RecordingPlayer({ tileKey, stream, visible, forcedAspectRatio, showLabel }) {
  const playback = useTilePlayback(tileKey);
  const camera = stream.name;
  const videoRefs = [useRef(null), useRef(null)];
  // Two video elements: one shows, the other loads the next clip or the next
  // picked time, so the picture never goes black in between
  const clipsRef = useRef([null, null]);
  const activeRef = useRef(0);
  const pendingRef = useRef(null);
  const requestRef = useRef(0);
  const preloadedForRef = useRef(null);
  const [activeSlot, setActiveSlot] = useState(0);
  const [hasPicture, setHasPicture] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');
  const [muted, setMuted] = useState(true);

  const applyPlayState = useCallback(() => {
    const entry = getTilePlayback(tileKey);
    videoRefs.forEach(({ current: video }, slot) => {
      if (!video) return;
      video.defaultPlaybackRate = entry?.speed || 1;
      video.playbackRate = entry?.speed || 1;
      const shouldPlay = Boolean(entry?.playing) && !entry.gap && visible &&
        slot === activeRef.current && clipsRef.current[slot] && !pendingRef.current && !video.ended;
      video.muted = muted || slot !== activeRef.current;
      if (!shouldPlay) {
        if (!video.paused) video.pause();
      } else if (video.paused) {
        video.play().catch((playError) => {
          // Browsers refuse sound until the page was clicked
          if (playError.name === 'NotAllowedError' && !video.muted) setMuted(true);
        });
      }
    });
  }, [muted, tileKey, visible]);
  const applyPlayStateRef = useRef(applyPlayState);
  applyPlayStateRef.current = applyPlayState;

  const loadClip = (slot, clip, converted = false) => {
    const video = videoRefs[slot].current;
    clipsRef.current[slot] = { ...clip, converted };
    video.src = `${clipUrl(clip)}${converted ? '&transcode=1' : ''}`;
    video.load();
  };

  const seekVideo = (video, offset) => {
    const longest = Number.isFinite(video.duration) ? Math.max(0, video.duration - 0.05) : offset;
    video.currentTime = Math.max(0, Math.min(offset, longest));
  };

  // The waiting clip has its picture: show it
  const showPending = (slot) => {
    const video = videoRefs[slot].current;
    if (pendingRef.current?.slot !== slot || !video || video.seeking || video.readyState < 2) return;
    pendingRef.current = null;
    activeRef.current = slot;
    setActiveSlot(slot);
    setHasPicture(true);
    setIsLoading(false);
    applyPlayStateRef.current();
  };

  const showClip = (clip, offset) => {
    setError('');
    const active = activeRef.current;
    const activeVideo = videoRefs[active].current;
    if (clipsRef.current[active]?.id === clip.id && activeVideo.readyState >= 1) {
      pendingRef.current = null;
      setIsLoading(false);
      setHasPicture(true);
      seekVideo(activeVideo, offset);
      applyPlayStateRef.current();
      return;
    }
    const slot = 1 - active;
    const video = videoRefs[slot].current;
    pendingRef.current = { slot, offset };
    if (clipsRef.current[slot]?.id !== clip.id) {
      loadClip(slot, clip);
    } else if (video.readyState >= 1) {
      if (Math.abs(video.currentTime - offset) > 0.05) seekVideo(video, offset);
      else showPending(slot);
    }
    applyPlayStateRef.current();
  };

  const showGap = (gap) => {
    pendingRef.current = null;
    setIsLoading(false);
    updateTilePlayback(tileKey, { gap });
  };

  // The user picked another time
  useEffect(() => {
    if (!playback) return undefined;
    requestRef.current += 1;
    const request = requestRef.current;
    preloadedForRef.current = null;
    const { time } = playback;
    const loadingTimer = window.setTimeout(() => {
      if (request === requestRef.current && (pendingRef.current || !clipsRef.current[activeRef.current])) setIsLoading(true);
    }, LOADING_DELAY_MS);
    resolveFootage(camera, time).then(({ segment, gap }) => {
      if (request !== requestRef.current) return;
      if (segment) showClip(segment, Math.max(0, time - segment.start_timestamp));
      else showGap(gap);
    }).catch((loadError) => {
      if (request !== requestRef.current) return;
      pendingRef.current = null;
      setIsLoading(false);
      setError(loadError?.status === 403
        ? "You don't have access to this camera's recordings."
        : "Couldn't load the recordings of this camera.");
    });
    return () => window.clearTimeout(loadingTimer);
  }, [playback?.seekId, camera]);

  useEffect(() => {
    applyPlayState();
  }, [applyPlayState, playback?.playing, playback?.speed, playback?.gap]);

  useEffect(() => () => {
    requestRef.current += 1;
    videoRefs.forEach(({ current: video }) => {
      if (!video) return;
      video.pause();
      video.removeAttribute('src');
      video.load();
    });
  }, []);

  const loadNextClip = async (clip, maxAge) => {
    await loadFootage(camera, clip.start_timestamp, clip.end_timestamp + SHORT_GAP_SECONDS, maxAge);
    const { segments } = getFootage(camera, clip.start_timestamp, clip.end_timestamp + SHORT_GAP_SECONDS);
    const next = findNextClip(segments, clip);
    return next && next.start_timestamp - clip.end_timestamp <= SHORT_GAP_SECONDS ? next : null;
  };

  const handleTimeUpdate = async (slot) => {
    const video = videoRefs[slot].current;
    const clip = clipsRef.current[slot];
    if (slot !== activeRef.current || pendingRef.current || !clip || !video || video.seeking) return;
    const entry = getTilePlayback(tileKey);
    if (!entry || entry.gap) return;
    updateTilePlayback(tileKey, { time: Math.min(clip.start_timestamp + video.currentTime, clip.end_timestamp) });

    const remaining = (video.duration - video.currentTime) / (entry.speed || 1);
    if (!(remaining < PRELOAD_SECONDS) || preloadedForRef.current === clip.id) return;
    preloadedForRef.current = clip.id;
    const request = requestRef.current;
    const next = await loadNextClip(clip).catch(() => null);
    if (request !== requestRef.current || pendingRef.current || activeRef.current !== slot) return;
    if (next && !next.in_progress && clipsRef.current[1 - slot]?.id !== next.id) loadClip(1 - slot, next);
  };

  const handleEnded = async (slot) => {
    const clip = clipsRef.current[slot];
    if (slot !== activeRef.current || pendingRef.current || !clip) return;
    const request = requestRef.current;
    let next = await loadNextClip(clip).catch(() => null);
    // The list can be a few seconds old: ask again before stopping
    if (!next || next.in_progress) next = await loadNextClip(clip, 1000).catch(() => null);
    if (request !== requestRef.current) return;
    if (next && !next.in_progress) {
      showClip(next, 0);
    } else if (next || recordingNow() - clip.end_timestamp < CAUGHT_UP_SECONDS) {
      returnTileToLive(tileKey);
    } else {
      // A real gap: stop at its start and say so
      seekTile(tileKey, clip.end_timestamp + SHORT_GAP_SECONDS / 2);
    }
  };

  const handleVideoError = async (slot) => {
    const clip = clipsRef.current[slot];
    const video = videoRefs[slot].current;
    if (!clip || !video?.getAttribute('src')) return;
    const isWanted = () => clipsRef.current[slot] === clip && (pendingRef.current?.slot === slot || activeRef.current === slot);
    if (!isWanted()) {
      clipsRef.current[slot] = null;
      return;
    }
    if (!clip.converted) {
      // This browser may not play the camera's codec: ask for a converted copy
      setIsLoading(true);
      const giveUpAt = Date.now() + 60000;
      while (isWanted() && Date.now() < giveUpAt) {
        const result = await fetchJSON(`/api/recordings/play/${clip.id}?prepare=1`, { retries: 0 }).catch(() => null);
        if (!isWanted()) return;
        if (!result) break;
        if (result.status === 'ready') {
          if (!pendingRef.current) pendingRef.current = { slot, offset: Math.max(0, (getTilePlayback(tileKey)?.time || 0) - clip.start_timestamp) };
          loadClip(slot, clip, true);
          return;
        }
        await new Promise((resolve) => { window.setTimeout(resolve, 2000); });
      }
      if (!isWanted()) return;
    }
    pendingRef.current = null;
    clipsRef.current[slot] = null;
    setIsLoading(false);
    setError("This recording can't be played.");
  };

  if (!playback) return null;
  const { gap, time } = playback;
  const forcedStyle = getForcedAspectVideoStyle(forcedAspectRatio);

  const takeSnapshot = () => {
    const video = videoRefs[activeRef.current].current;
    if (!video?.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    showSnapshotPreview(canvas.toDataURL('image/jpeg', 0.95), `${camera} ${formatFilenameTimestamp(dayjs.unix(time))}`);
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
            const pending = pendingRef.current;
            if (pending?.slot === slot && pending.offset > 0.05) seekVideo(event.currentTarget, pending.offset);
          }}
          onLoadedData={() => showPending(slot)}
          onSeeked={() => showPending(slot)}
          onCanPlay={() => showPending(slot)}
          onTimeUpdate={() => handleTimeUpdate(slot)}
          onEnded={() => handleEnded(slot)}
          onError={() => handleVideoError(slot)}
        />
      ))}

      {error ? (
        <div className="live-recording-message" role="status"><strong>{error}</strong></div>
      ) : gap ? (
        <div className="live-recording-message" role="status" data-testid="tile-no-recording">
          <strong>No recording</strong>
          <span>
            {gap.start !== null && gap.end !== null ? `${clock(gap.start)} to ${clock(gap.end)}`
              : gap.end !== null ? `Until ${dayAndClock(gap.end)}`
                : gap.start !== null ? `Since ${dayAndClock(gap.start)}` : `At ${dayAndClock(time)}`}
          </span>
          {gap.end !== null ? (
            <button type="button" onClick={() => seekTile(tileKey, gap.end, { playing: true })}>Skip to {dayAndClock(gap.end)}</button>
          ) : (
            <button type="button" onClick={() => returnTileToLive(tileKey)}>Go live</button>
          )}
        </div>
      ) : isLoading ? (
        <div className="live-recording-message" role="status"><span>Loading recording…</span></div>
      ) : null}

      <div className="live-recording-label">
        {showLabel && <span className="live-recording-name">{camera}</span>}
        <span className="live-recording-badge" data-testid="tile-playback-badge">
          <span className="live-recording-word">PLAYBACK</span> {dayAndClock(time)}
        </span>
      </div>

      {hasPicture && !gap && !error && (
        <div className="live-recording-tools">
          <button type="button" aria-pressed={!muted} title={muted ? 'Turn sound on' : 'Turn sound off'} aria-label={muted ? 'Turn sound on' : 'Turn sound off'} onClick={() => setMuted((value) => !value)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d={muted ? 'M4 9h4l5-4v14l-5-4H4zM17 9l5 6M22 9l-5 6' : 'M4 9h4l5-4v14l-5-4H4zM16.5 9a4.5 4.5 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11'} /></svg>
          </button>
          <button type="button" title="Take snapshot" aria-label="Take snapshot" onClick={takeSnapshot}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h4l1.5-2h5L16 7h4v12H4zM12 16a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4z" /></svg>
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * tileKey    identifies the tile, also across tabs
 * visible    false for tiles of a tab in the background (the recording pauses)
 * VideoCell  the live player; not mounted while a recording plays
 */
export function LiveTileVideo({ tileKey, visible, VideoCell, ...cellProps }) {
  const isPlayback = useTilePlayback(tileKey, Boolean);
  if (!isPlayback) return <VideoCell {...cellProps} />;
  return (
    <RecordingPlayer
      key={cellProps.stream.name}
      tileKey={tileKey}
      stream={cellProps.stream}
      visible={visible}
      forcedAspectRatio={cellProps.forcedAspectRatio}
      showLabel={cellProps.showLabels}
    />
  );
}
