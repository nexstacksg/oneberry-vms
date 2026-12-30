/**
 * Timeline under the Live View tiles. It shows the recordings of the tile that was
 * clicked, or of all cameras together. Click it to play all tiles from that time,
 * drag it or scroll sideways to look around, or drag the marker to move through the recordings.
 */

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import dayjs from 'dayjs';
import { CalendarPicker } from './timeline/CalendarPicker.jsx';
import { getTimelinePreviewFrameIndex } from './timeline/timelineUtils.js';
import {
  DEFAULT_TIMELINE_SPAN,
  LIVE_POSITION,
  clampTimelineSpan,
  combineFootage,
  findFootageAt,
  findGapAt,
  flickSpeed,
  glideAt,
  keepMarkerInView,
  layoutFootage,
  timelineTicks,
  wheelPan,
  zoomAround,
} from '../../utils/live-timeline.js';
import {
  getFootage,
  getFootageSpans,
  getFootageVersion,
  loadFootage,
  recordingNow,
  subscribeFootage,
} from '../../utils/recorded-footage.js';
import { loadOpenClip } from '../../utils/open-recording.js';
import {
  getPlayback,
  getPlaybackTime,
  isPlaybackWaiting,
  returnToLive,
  seekPlayback,
  updatePlayback,
  usePlayback,
} from '../../utils/live-playback.js';
import { getPlayableEdge } from './LivePlaybackFrame.jsx';

const ZOOMS = [['10 min', 600], ['1 h', 3600], ['6 h', 21600], ['24 h', 86400]];
const SPEEDS = [0.5, 1, 2, 4, 8];
const REFRESH_MS = 10000;
const SLIDE_MS = 180; // as in live.css: --live-timeline-height
const DRAG_THRESHOLD_PX = 4;
// Dragging the marker: the pictures follow as fast as they load, but one that
// does not load must not hold up the others for longer than this
const SCRUB_MS = 120;
const SCRUB_WAIT_MS = 800;
// Wheel events closer together than this are one gesture
const WHEEL_GESTURE_MS = 150;

const clock = (time) => dayjs.unix(time).format('HH:mm:ss');

const stepButtonTitle = (isLive) => (isLive ? 'Play the newest recording' : 'Back 10 seconds');

/**
 * cameras     names of all cameras in the view
 * cameraName  the camera whose recordings the bar shows; empty for all together
 * groupName   what all of them together are called
 */
export function LiveTimeline({ cameras, cameraName, groupName = 'All cameras', message, isOpen, onToggleOpen, soundOn, onToggleSound }) {
  const playback = usePlayback();
  const [span, setSpan] = useState(DEFAULT_TIMELINE_SPAN);
  const [, redraw] = useState(null);
  const [width, setWidth] = useState(0);
  const [hoverX, setHoverX] = useState(null);
  const [isDragging, setIsDragging] = useState(false);
  // The time of the marker while it is dragged
  const [scrubTime, setScrubTime] = useState(null);
  const [preview, setPreview] = useState(null);
  // Opening or closing: the track stays until it has slid out of sight
  const [isMoving, setIsMoving] = useState(false);
  const isTrackShown = isOpen || isMoving;
  const trackRef = useRef(null);
  const leftRef = useRef(null);
  const dragRef = useRef(null);
  // The user looks at another part of the timeline: it no longer follows the marker
  const awayRef = useRef(false);
  const shownSeekRef = useRef(0);
  const pickRef = useRef(0);
  const glideRef = useRef(0); // The frame of the glide after a fast drag, or 0
  const stopGlide = () => {
    const wasGliding = glideRef.current !== 0;
    window.cancelAnimationFrame(glideRef.current);
    glideRef.current = 0;
    return wasGliding;
  };
  useEffect(() => stopGlide, []);

  useEffect(() => {
    if (!isMoving) return undefined;
    const timer = window.setTimeout(() => setIsMoving(false), SLIDE_MS + 40);
    return () => window.clearTimeout(timer);
  }, [isMoving, isOpen]);

  const now = recordingNow();
  const isLive = !playback;
  const time = scrubTime ?? getPlaybackTime() ?? now;
  const names = cameras.join('\n');
  const hasCameras = cameras.length > 0;
  const shownCameras = cameraName ? [cameraName] : cameras;

  // Live: "now" stays put and the footage moves past it. Playback: the view
  // stands still and follows only when the marker reaches the right side.
  const isAway = (viewLeft, viewSpan) => (isLive
    ? viewLeft < now - LIVE_POSITION * viewSpan - 0.001
    : time < viewLeft || time > viewLeft + LIVE_POSITION * viewSpan);
  // A newly picked time brings the marker back into view
  if (playback && shownSeekRef.current !== playback.seekId) {
    awayRef.current = false;
    shownSeekRef.current = playback.seekId;
  }
  if (!dragRef.current?.moved) {
    if (awayRef.current) awayRef.current = isAway(leftRef.current, span);
    if (!awayRef.current) {
      leftRef.current = isLive ? now - LIVE_POSITION * span : keepMarkerInView(leftRef.current, span, time, now);
    }
  }
  const left = leftRef.current;

  useEffect(() => {
    const timer = window.setInterval(() => redraw({}), isLive ? 1000 : 250);
    return () => window.clearInterval(timer);
  }, [isLive]);

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return undefined;
    const measure = () => setWidth(track.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    return () => observer.disconnect();
  }, [isTrackShown]);

  // Recordings of what is shown, and of the newest hour or so (for "live")
  const viewBlock = Math.floor(left / 1800);
  useEffect(() => {
    if (!hasCameras) return undefined;
    const load = () => cameras.forEach((camera) => {
      const from = leftRef.current;
      loadFootage(camera, from, from + span);
      loadFootage(camera, recordingNow() - 60, recordingNow());
    });
    // Dragging and zooming pass through many views
    const first = window.setTimeout(load, 80);
    const timer = window.setInterval(load, REFRESH_MS);
    const unsubscribe = subscribeFootage((camera) => { if (cameras.includes(camera)) redraw({}); });
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
      unsubscribe();
    };
  }, [names, span, viewBlock]);

  // Footage of the camera shown, and of all cameras together
  const combined = useMemo(() => {
    const all = cameras.map((camera) => getFootageSpans(camera, left, left + span));
    const isKnown = all.some((item) => !item.error);
    return {
      spans: combineFootage(all.map((item) => item.spans)),
      loaded: all.every((item) => item.loaded),
      error: isKnown ? null : all[0]?.error || null,
    };
  }, [names, getFootageVersion(), Math.floor(left / 600), span]);
  const shown = cameraName ? getFootageSpans(cameraName, left, left + span) : combined;
  // The clip being recorded has no end yet: it reaches until now
  const untilNow = (spans) => spans.map((item) => (item.end > now ? { ...item, end: now } : item));
  const edge = getPlayableEdge(shownCameras);
  const scale = width / span;
  const blocks = layoutFootage(untilNow(shown.spans), left, span, width);
  const anyBlocks = cameraName && cameras.length > 1 ? layoutFootage(untilNow(combined.spans), left, span, width) : [];
  const ticks = useMemo(() => timelineTicks(left, span, width), [Math.floor(left), span, width]);
  const markerX = (time - left) * scale;

  // The clips being recorded may be playable already: ask only when it matters
  const openPlayableEdge = async () => {
    const at = recordingNow();
    await Promise.all(shownCameras.map((camera) => loadOpenClip(camera, at)));
    return getPlayableEdge(shownCameras);
  };
  // Move all tiles to a time; at or past what can be played it is live
  const goTo = async (target, changes) => {
    stopGlide();
    pickRef.current += 1;
    const pick = pickRef.current;
    const isPlayable = target < edge || (target < recordingNow() && target < await openPlayableEdge());
    if (pick !== pickRef.current) return; // Another time was picked meanwhile
    if (isPlayable) {
      seekPlayback(target, changes);
      return;
    }
    awayRef.current = false;
    returnToLive();
    redraw({});
  };
  const goLive = () => {
    stopGlide();
    pickRef.current += 1;
    awayRef.current = false;
    returnToLive();
    setSpan(DEFAULT_TIMELINE_SPAN);
    redraw({});
  };
  const step = async (seconds) => {
    if (!hasCameras) return;
    const current = getPlaybackTime();
    if (current !== null) goTo(current + seconds);
    else if (seconds < 0) goTo(await openPlayableEdge() + seconds);
  };
  const togglePlay = () => {
    const current = getPlayback();
    if (current) updatePlayback({ playing: !current.playing });
  };
  // Zoom buttons: the marker stays where it is on screen
  const zoomTo = (nextSpan) => {
    stopGlide();
    const next = clampTimelineSpan(nextSpan);
    if (!isLive && !awayRef.current) leftRef.current = time - ((time - left) / span) * next;
    awayRef.current = false;
    setSpan(next);
    redraw({});
  };
  // Wheel: the time under the pointer stays where it is
  const spanRef = useRef(span);
  spanRef.current = span;
  const zoomAtPointer = (event) => {
    if (dragRef.current) return;
    const rect = trackRef.current.getBoundingClientRect();
    const position = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const next = clampTimelineSpan(spanRef.current * (event.deltaY > 0 ? 1.25 : 0.8));
    leftRef.current = zoomAround(leftRef.current, spanRef.current, next, position, recordingNow());
    awayRef.current = isAway(leftRef.current, next);
    spanRef.current = next;
    setSpan(next);
  };

  // Sideways: only the view moves, as when it is dragged. False once it can't go further.
  const panBy = (pixels) => {
    if (dragRef.current || !hasCameras || !scale) return false;
    // Not past now
    const wanted = leftRef.current + pixels / scale;
    leftRef.current = Math.min(wanted, recordingNow() - LIVE_POSITION * span);
    awayRef.current = isAway(leftRef.current, span);
    redraw({});
    return leftRef.current === wanted;
  };
  // Let go in a fast drag: the view glides on and slows down
  const glide = (speed) => {
    if (!speed || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const start = performance.now();
    let gone = 0;
    const move = (at) => {
      const { distance, done } = glideAt(speed, at - start);
      const canGoOn = actionsRef.current.panBy(gone - distance);
      gone = distance;
      glideRef.current = canGoOn && !done ? window.requestAnimationFrame(move) : 0;
    };
    glideRef.current = window.requestAnimationFrame(move);
  };

  const actionsRef = useRef({});
  actionsRef.current = { step, togglePlay, zoomAtPointer, panBy };

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return undefined;
    let lastWheelAt = -Infinity;
    let isPanning = false;
    const onWheel = (event) => {
      if (event.deltaX === 0 && event.deltaY === 0) return;
      // Also keeps a sideways swipe from going back a page
      event.preventDefault();
      stopGlide();
      const pan = wheelPan(event, track.clientWidth);
      // A swipe is never perfectly level: it must not zoom halfway
      if (event.timeStamp - lastWheelAt > WHEEL_GESTURE_MS) isPanning = pan !== 0;
      lastWheelAt = event.timeStamp;
      if (!isPanning) {
        if (event.deltaY !== 0) actionsRef.current.zoomAtPointer(event);
      } else if (pan !== 0) {
        actionsRef.current.panBy(pan);
      }
    };
    track.addEventListener('wheel', onWheel, { passive: false });
    return () => track.removeEventListener('wheel', onWheel);
  }, [isTrackShown]);

  // Space pauses, the arrows step 10 seconds
  useEffect(() => {
    if (!hasCameras) return undefined;
    const onKeyDown = (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented || document.fullscreenElement) return;
      // Arrows also work right after pressing a button of the timeline
      const onOwnButton = event.key !== ' ' && event.target?.closest?.('.live-timeline button');
      if (!onOwnButton && event.target?.closest?.('input, textarea, select, button, a, [contenteditable="true"], [role="dialog"], .modal, .dashboard-sidebar')) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (event.key === ' ' && getPlayback()) actionsRef.current.togglePlay();
      else if (event.key === 'ArrowLeft') actionsRef.current.step(-10);
      else if (event.key === 'ArrowRight' && getPlayback()) actionsRef.current.step(10);
      else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hasCameras]);

  const pointerX = (event) => {
    const rect = trackRef.current.getBoundingClientRect();
    return Math.max(0, Math.min(rect.width, event.clientX - rect.left));
  };

  // Dragging only moves the view, like a map: what plays goes on, and the marker
  // stays at its time. A click moves the marker.
  const handlePointerDown = (event) => {
    if (!hasCameras || event.button !== 0) return;
    const stoppedGlide = stopGlide();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const isMarker = Boolean(event.target.closest?.('.live-timeline-marker'));
    dragRef.current = {
      x: event.clientX, left: leftRef.current, moved: false, stoppedGlide, moves: [], isMarker, time, resume: isLive || Boolean(playback.playing), soughtAt: 0,
    };
  };
  const handlePointerMove = (event) => {
    const drag = dragRef.current;
    if (!drag) {
      // On the marker: its own time is shown there
      if (event.pointerType !== 'touch') setHoverX(event.target.closest?.('.live-timeline-marker') ? null : pointerX(event));
      return;
    }
    const dx = event.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) < DRAG_THRESHOLD_PX) return;
    drag.moved = true;
    setHoverX(null);
    if (drag.isMarker) {
      scrubTo(drag, drag.time + dx / scale);
      return;
    }
    setIsDragging(true);
    drag.moves = [...drag.moves.slice(-19), { x: event.clientX, at: event.timeStamp }];
    // Not past now
    leftRef.current = Math.min(drag.left - dx / scale, recordingNow() - LIVE_POSITION * span);
    redraw({});
  };
  // The marker goes with the pointer, all tiles show that moment, standing still
  const scrubTo = (drag, wanted) => {
    drag.target = Math.max(left, Math.min(left + span, wanted, recordingNow()));
    drag.isAtNow = wanted >= recordingNow();
    setScrubTime(drag.target);
    window.clearTimeout(drag.timer);
    const follow = () => {
      if (dragRef.current !== drag) return;
      const waited = performance.now() - drag.soughtAt;
      if (waited < SCRUB_MS || (isPlaybackWaiting() && waited < SCRUB_WAIT_MS)) {
        drag.timer = window.setTimeout(follow, 40);
        return;
      }
      // Newer than what can be played: decided when the marker is let go
      if (drag.target >= edge || drag.target === drag.sought) return;
      pickRef.current += 1;
      drag.soughtAt = performance.now();
      drag.sought = drag.target;
      seekPlayback(drag.target, { playing: false });
    };
    follow();
  };
  const finishScrub = async (drag) => {
    window.clearTimeout(drag.timer);
    // From where the marker was dropped, and as it was before
    await goTo(drag.isAtNow ? Infinity : drag.target, { playing: drag.resume });
    setScrubTime(null);
  };
  const finishPointer = (event, cancelled = false) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    setHoverX(null);
    if (drag.isMarker) {
      if (drag.moved) finishScrub(drag);
    } else if (drag.moved) {
      setIsDragging(false);
      awayRef.current = isAway(leftRef.current, span);
      redraw({});
      if (!cancelled) glide(flickSpeed(drag.moves, event.timeStamp));
    } else if (!cancelled && !drag.stoppedGlide) {
      // A press that only stopped the glide does not move the marker
      goTo(left + pointerX(event) / scale);
    }
  };

  // What is under the pointer
  const hoverTime = hoverX === null || !hasCameras || !scale ? null : left + hoverX / scale;
  const isHoverPast = hoverTime !== null && hoverTime < edge && shown.loaded && !shown.error;
  const hoveredGap = isHoverPast ? findGapAt(shown.spans, hoverTime) : null;
  const hoveredClip = isHoverPast && cameraName && !hoveredGap
    ? findFootageAt(getFootage(cameraName, hoverTime, hoverTime).segments, hoverTime).segment : null;
  const previewUrl = hoveredClip
    ? `/api/recordings/thumbnail/${hoveredClip.id}/${getTimelinePreviewFrameIndex(hoveredClip, hoverTime)}` : '';
  useEffect(() => {
    if (!previewUrl) return undefined;
    const timer = window.setTimeout(() => setPreview({ url: previewUrl, failed: false }), 120);
    return () => window.clearTimeout(timer);
  }, [previewUrl]);

  // Gaps wide enough to name
  const gapLabels = [];
  if (hasCameras && shown.loaded && !shown.error) {
    const right = Math.min(width, (now - left) * scale);
    let from = 0;
    [...blocks, { x: right, width: 0 }].forEach((block) => {
      if (block.x - from > 100) gapLabels.push({ x: from, width: block.x - from });
      from = block.x + block.width;
    });
  }

  const status = !hasCameras ? message
    : shown.error?.status === 403 ? `You don't have access to ${cameraName ? "this camera's recordings" : 'the recordings of these cameras'}`
      : shown.error ? "Couldn't load the recordings. Trying again…" : '';
  const disabled = !hasCameras;
  const isPaused = playback && !playback.playing;
  const soundTitle = !soundOn ? 'Turn sound on' : cameraName ? `Turn sound off (${cameraName})` : 'Sound is on: click a camera to hear it';

  return (
    <section
      className={`live-timeline ${isOpen ? '' : 'is-closed'} ${isMoving ? 'is-moving' : ''} ${isLive ? '' : 'is-playback'}`}
      aria-label={cameraName ? `Timeline of ${cameraName}` : hasCameras ? 'Timeline of all cameras' : 'Timeline'}
      data-testid="live-timeline"
    >
      <div className="live-timeline-controls">
        <div className="live-timeline-source">
          <strong data-testid="live-timeline-camera">{cameraName || (hasCameras ? groupName : 'Timeline')}</strong>
          {!isOpen && !isLive && <span>{dayjs.unix(time).format('MMM D, HH:mm:ss')}</span>}
        </div>

        <div className="live-timeline-transport">
          <fieldset className="live-timeline-date" disabled={disabled}>
            <CalendarPicker
              value={dayjs.unix(time).format('YYYY-MM-DD')}
              onChange={(date) => {
                if (disabled) return;
                // Same time of day on the chosen date
                const at = dayjs.unix(time);
                goTo(dayjs(date).hour(at.hour()).minute(at.minute()).second(at.second()).unix());
              }}
            />
          </fieldset>
          <span className="live-timeline-divider" aria-hidden="true" />
          <button type="button" disabled={disabled} title={stepButtonTitle(isLive)} aria-label={stepButtonTitle(isLive)} onClick={() => step(-10)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 6l-6 6 6 6" /></svg>10s
          </button>
          <button
            type="button"
            className="live-timeline-play"
            data-testid="live-timeline-play"
            disabled={disabled || isLive}
            title={isLive ? "Live can't be paused" : isPaused ? 'Play (Space)' : 'Pause (Space)'}
            aria-label={isPaused ? 'Play' : 'Pause'}
            onClick={togglePlay}
          >
            <svg viewBox="0 0 24 24" className="is-solid" aria-hidden="true"><path d={isPaused ? 'M7 4.5l13 7.5-13 7.5z' : 'M6 5h4v14H6zM14 5h4v14h-4z'} /></svg>
          </button>
          <button type="button" disabled={disabled || isLive} title="Forward 10 seconds" aria-label="Forward 10 seconds" onClick={() => step(10)}>
            10s<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 6l6 6-6 6" /></svg>
          </button>
          <select
            aria-label="Playback speed"
            title="Playback speed"
            disabled={disabled || isLive}
            value={String(playback?.speed || 1)}
            onChange={(event) => updatePlayback({ speed: Number(event.currentTarget.value) })}
          >
            {SPEEDS.map((speed) => <option key={speed} value={String(speed)}>{speed}×</option>)}
          </select>
          <button
            type="button"
            data-testid="live-timeline-sound"
            className={soundOn ? 'is-on' : ''}
            disabled={disabled}
            aria-pressed={soundOn}
            title={soundTitle}
            aria-label={soundTitle}
            onClick={onToggleSound}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d={soundOn ? 'M4 9h4l5-4v14l-5-4H4zM16.5 9a4.5 4.5 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11' : 'M4 9h4l5-4v14l-5-4H4zM17 9l5 6M22 9l-5 6'} /></svg>
          </button>
        </div>

        <div className="live-timeline-view">
          {isOpen && (
            <div className="live-timeline-zoom" role="group" aria-label="Time shown">
              {ZOOMS.map(([label, seconds]) => (
                <button key={seconds} type="button" aria-pressed={span === seconds} onClick={() => zoomTo(seconds)}>{label}</button>
              ))}
            </div>
          )}
          <button type="button" className={`live-timeline-live ${isLive ? 'is-live' : ''}`} data-testid="live-timeline-live" disabled={disabled} onClick={goLive}>
            <span aria-hidden="true" />{isLive ? 'Live' : 'Go live'}
          </button>
          <button type="button" className="live-timeline-toggle" title={isOpen ? 'Hide timeline' : 'Show timeline'} aria-label={isOpen ? 'Hide timeline' : 'Show timeline'} aria-expanded={isOpen} onClick={() => { setIsMoving(true); onToggleOpen(); }}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d={isOpen ? 'M6 9.5l6 6 6-6' : 'M6 14.5l6-6 6 6'} /></svg>
          </button>
        </div>
      </div>

      {isTrackShown && (
        <div
          ref={trackRef}
          className={`live-timeline-track ${disabled ? 'is-disabled' : ''} ${isDragging ? 'is-dragging' : ''} ${scrubTime !== null ? 'is-scrubbing' : ''}`}
          data-testid="live-timeline-track"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishPointer}
          onPointerCancel={(event) => finishPointer(event, true)}
          onPointerLeave={() => setHoverX(null)}
        >
          <div className="live-timeline-ruler" aria-hidden="true">
            {ticks.map((tick) => {
              const x = (tick.time - left) * scale;
              const hidden = !tick.major || (x > markerX - 72 && x < markerX + 34) || x > width - 40;
              return (
                <span key={tick.time} className={tick.major ? 'is-major' : ''} style={{ left: `${x}px` }}>
                  {!hidden && dayjs.unix(tick.time).format(tick.time % 60 ? 'HH:mm:ss' : 'HH:mm')}
                </span>
              );
            })}
          </div>
          <div className="live-timeline-bar">
            {blocks.map((block) => (
              <span
                key={`${block.recording}-${block.x.toFixed(1)}`}
                className={block.recording ? 'is-recording' : 'is-footage'}
                style={{ left: `${block.x}px`, width: `${block.width}px` }}
              />
            ))}
            {gapLabels.map((gap) => (
              <em key={gap.x.toFixed(0)} style={{ left: `${gap.x}px`, width: `${gap.width}px` }}>No recording</em>
            ))}
            {status && <p role="status">{status}</p>}
          </div>
          {anyBlocks.length > 0 && (
            <div className="live-timeline-any" title="Any camera has footage" data-testid="live-timeline-any">
              {anyBlocks.map((block) => (
                <span
                  key={`${block.recording}-${block.x.toFixed(1)}`}
                  className={block.recording ? 'is-recording' : 'is-footage'}
                  style={{ left: `${block.x}px`, width: `${block.width}px` }}
                />
              ))}
            </div>
          )}
          {hoverTime !== null && hoverTime <= now && !status && (
            <>
              <i className="live-timeline-hover-line" style={{ left: `${hoverX}px` }} />
              <div className="live-timeline-preview" data-testid="live-timeline-preview" style={{ left: `${Math.max(84, Math.min(width - 84, hoverX))}px` }}>
                {hoveredClip && preview && !preview.failed && (
                  <img src={preview.url} alt="" onError={() => setPreview((current) => ({ ...current, failed: true }))} />
                )}
                {hoveredGap && (
                  <span>
                    No recording{hoveredGap.start !== null && hoveredGap.end !== null
                      ? ` ${clock(hoveredGap.start)} to ${clock(hoveredGap.end)}` : ''}
                  </span>
                )}
                {hoverTime >= edge && <span>Recording now</span>}
                <b>{clock(hoverTime)}</b>
              </div>
            </>
          )}
          {markerX >= 0 && markerX <= width && <div className="live-timeline-marker" style={{ left: `${markerX}px` }} data-testid="live-timeline-marker">
            <span className="live-timeline-handle" title="Drag to move through the recordings" />
            <b data-testid="live-timeline-time" style={{ transform: `translateX(${Math.max(-markerX, Math.min(width - markerX - 64, -32))}px)` }}>{clock(time)}</b>
          </div>}
        </div>
      )}
    </section>
  );
}
