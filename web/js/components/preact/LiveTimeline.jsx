/**
 * Timeline under the Live View tiles. It shows the recordings of one camera:
 * the tile that was clicked. Click it to go into the past, drag it to look around.
 */

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import dayjs from 'dayjs';
import { CalendarPicker } from './timeline/CalendarPicker.jsx';
import { getTimelinePreviewFrameIndex } from './timeline/timelineUtils.js';
import {
  DEFAULT_TIMELINE_SPAN,
  LIVE_POSITION,
  clampTimelineSpan,
  findFootageAt,
  keepMarkerInView,
  layoutFootage,
  mergeFootage,
  playableEdge,
  timelineTicks,
  zoomAround,
} from '../../utils/live-timeline.js';
import { getFootage, loadFootage, recordingNow, subscribeFootage } from '../../utils/recorded-footage.js';
import { getTilePlayback, returnTileToLive, seekTile, updateTilePlayback, useTilePlayback } from '../../utils/tile-playback.js';

const ZOOMS = [['10 min', 600], ['1 h', 3600], ['6 h', 21600], ['24 h', 86400]];
const SPEEDS = [0.5, 1, 2, 4, 8];
const REFRESH_MS = 10000;
const DRAG_THRESHOLD_PX = 4;

const clock = (time) => dayjs.unix(time).format('HH:mm:ss');

const stepButtonTitle = (isLive) => (isLive ? 'Play the newest recording' : 'Back 10 seconds');

export function LiveTimeline({ tileKey, cameraName, message, isOpen, onToggleOpen }) {
  const playback = useTilePlayback(tileKey);
  const [span, setSpan] = useState(DEFAULT_TIMELINE_SPAN);
  const [, redraw] = useState(null);
  const [width, setWidth] = useState(0);
  const [hoverX, setHoverX] = useState(null);
  const [isDragging, setIsDragging] = useState(false);
  const [preview, setPreview] = useState(null);
  const trackRef = useRef(null);
  const leftRef = useRef(null);
  const dragRef = useRef(null);
  // The user looks at another part of the timeline: it no longer follows the marker
  const awayRef = useRef(false);
  const shownSeekRef = useRef('');

  const now = recordingNow();
  const isLive = !playback;
  const time = playback?.time ?? now;

  // Live: "now" stays put and the footage moves past it. Playback: the view
  // stands still and follows only when the marker reaches the right side.
  const isAway = (viewLeft, viewSpan) => (isLive
    ? viewLeft < now - LIVE_POSITION * viewSpan - 0.001
    : time < viewLeft || time > viewLeft + LIVE_POSITION * viewSpan);
  // Another camera, or a newly picked time, brings the marker back into view
  const shownSeek = playback ? `${tileKey}#${playback.seekId}` : `${tileKey}#`;
  if (shownSeekRef.current !== shownSeek) {
    if (playback || !shownSeekRef.current.startsWith(`${tileKey}#`)) awayRef.current = false;
    shownSeekRef.current = shownSeek;
  }
  if (!dragRef.current?.moved) {
    if (awayRef.current) awayRef.current = isAway(leftRef.current, span);
    if (!awayRef.current) {
      leftRef.current = isLive ? now - LIVE_POSITION * span : keepMarkerInView(leftRef.current, span, time, now);
    }
  }
  const left = leftRef.current;

  useEffect(() => {
    const timer = window.setInterval(() => redraw({}), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return undefined;
    const measure = () => setWidth(track.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    return () => observer.disconnect();
  }, [isOpen]);

  // Recordings of what is shown, and of the newest hour or so (for "live")
  const viewBlock = Math.floor(left / 1800);
  useEffect(() => {
    if (!cameraName) return undefined;
    const load = () => {
      const from = leftRef.current;
      loadFootage(cameraName, from, from + span);
      loadFootage(cameraName, recordingNow() - 60, recordingNow());
    };
    // Dragging and zooming pass through many views
    const first = window.setTimeout(load, 80);
    const timer = window.setInterval(load, REFRESH_MS);
    const unsubscribe = subscribeFootage((camera) => { if (camera === cameraName) redraw({}); });
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
      unsubscribe();
    };
  }, [cameraName, span, viewBlock]);

  const shown = cameraName ? getFootage(cameraName, left, left + span) : { segments: [], loaded: true, error: null };
  const newest = cameraName ? getFootage(cameraName, now - 60, now).segments : [];
  const edge = playableEdge(newest, now);
  const scale = width / span;
  const blocks = layoutFootage(mergeFootage(shown.segments, now), left, span, width);
  const ticks = useMemo(() => timelineTicks(left, span, width), [Math.floor(left), span, width]);
  const markerX = (time - left) * scale;

  // Move the tile to a time; at or past the newest finished clip it is live
  const goTo = (target) => {
    if (target < edge) {
      seekTile(tileKey, target);
      return;
    }
    awayRef.current = false;
    returnTileToLive(tileKey);
    redraw({});
  };
  const goLive = () => {
    awayRef.current = false;
    returnTileToLive(tileKey);
    setSpan(DEFAULT_TIMELINE_SPAN);
    redraw({});
  };
  const step = (seconds) => {
    const current = getTilePlayback(tileKey);
    if (current) goTo(current.time + seconds);
    else if (seconds < 0) goTo(edge + seconds);
  };
  const togglePlay = () => {
    const current = getTilePlayback(tileKey);
    if (!current) return;
    if (current.gap) {
      if (current.gap.end !== null) seekTile(tileKey, current.gap.end, { playing: true });
      return;
    }
    updateTilePlayback(tileKey, { playing: !current.playing });
  };
  // Zoom buttons: the marker stays where it is on screen
  const zoomTo = (nextSpan) => {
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

  const actionsRef = useRef({});
  actionsRef.current = { step, togglePlay, zoomAtPointer };

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return undefined;
    const onWheel = (event) => {
      if (event.deltaY === 0) return;
      event.preventDefault();
      actionsRef.current.zoomAtPointer(event);
    };
    track.addEventListener('wheel', onWheel, { passive: false });
    return () => track.removeEventListener('wheel', onWheel);
  }, [isOpen]);

  // Space pauses, the arrows step 10 seconds
  useEffect(() => {
    if (!tileKey) return undefined;
    const onKeyDown = (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented || document.fullscreenElement) return;
      // Arrows also work right after pressing a button of the timeline
      const onOwnButton = event.key !== ' ' && event.target?.closest?.('.live-timeline button');
      if (!onOwnButton && event.target?.closest?.('input, textarea, select, button, a, [contenteditable="true"], [role="dialog"], .modal, .dashboard-sidebar')) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (event.key === ' ' && getTilePlayback(tileKey)) actionsRef.current.togglePlay();
      else if (event.key === 'ArrowLeft') actionsRef.current.step(-10);
      else if (event.key === 'ArrowRight' && getTilePlayback(tileKey)) actionsRef.current.step(10);
      else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tileKey]);

  const pointerX = (event) => {
    const rect = trackRef.current.getBoundingClientRect();
    return Math.max(0, Math.min(rect.width, event.clientX - rect.left));
  };

  // Dragging only moves the view, like a map: what plays goes on, and the marker
  // stays at its time. A click moves the marker.
  const handlePointerDown = (event) => {
    if (!cameraName || event.button !== 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = { x: event.clientX, left, moved: false };
  };
  const handlePointerMove = (event) => {
    const drag = dragRef.current;
    if (!drag) {
      if (event.pointerType !== 'touch') setHoverX(pointerX(event));
      return;
    }
    const dx = event.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) < DRAG_THRESHOLD_PX) return;
    drag.moved = true;
    setHoverX(null);
    setIsDragging(true);
    // Not past now
    leftRef.current = Math.min(drag.left - dx / scale, recordingNow() - LIVE_POSITION * span);
    redraw({});
  };
  const finishPointer = (event, cancelled = false) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    setHoverX(null);
    if (drag.moved) {
      setIsDragging(false);
      awayRef.current = isAway(leftRef.current, span);
      redraw({});
    } else if (!cancelled) {
      goTo(left + pointerX(event) / scale);
    }
  };

  // What is under the pointer
  const hoverTime = hoverX === null || !cameraName || !scale ? null : left + hoverX / scale;
  const isHoverPast = hoverTime !== null && hoverTime < edge && shown.loaded && !shown.error;
  const hovered = isHoverPast ? findFootageAt(shown.segments, hoverTime) : null;
  const previewUrl = hovered?.segment
    ? `/api/recordings/thumbnail/${hovered.segment.id}/${getTimelinePreviewFrameIndex(hovered.segment, hoverTime)}` : '';
  useEffect(() => {
    if (!previewUrl) return undefined;
    const timer = window.setTimeout(() => setPreview({ url: previewUrl, failed: false }), 120);
    return () => window.clearTimeout(timer);
  }, [previewUrl]);

  // Gaps wide enough to name
  const gapLabels = [];
  if (cameraName && shown.loaded && !shown.error) {
    const right = Math.min(width, (now - left) * scale);
    let from = 0;
    [...blocks, { x: right, width: 0 }].forEach((block) => {
      if (block.x - from > 100) gapLabels.push({ x: from, width: block.x - from });
      from = block.x + block.width;
    });
  }

  const status = !cameraName ? message
    : shown.error?.status === 403 ? "You don't have access to this camera's recordings"
      : shown.error ? "Couldn't load the recordings. Trying again…" : '';
  const disabled = !cameraName;
  const inGap = Boolean(playback?.gap);
  const isPaused = playback && (!playback.playing || inGap);

  return (
    <section
      className={`live-timeline ${isOpen ? '' : 'is-closed'} ${isLive ? '' : 'is-playback'}`}
      aria-label={cameraName ? `Timeline of ${cameraName}` : 'Timeline'}
      data-testid="live-timeline"
    >
      <div className="live-timeline-controls">
        <div className="live-timeline-source">
          <strong data-testid="live-timeline-camera">{cameraName || 'Timeline'}</strong>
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
            disabled={disabled || isLive || (inGap && playback.gap.end === null)}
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
            onChange={(event) => updateTilePlayback(tileKey, { speed: Number(event.currentTarget.value) })}
          >
            {SPEEDS.map((speed) => <option key={speed} value={String(speed)}>{speed}×</option>)}
          </select>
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
          <button type="button" className="live-timeline-toggle" title={isOpen ? 'Hide timeline' : 'Show timeline'} aria-label={isOpen ? 'Hide timeline' : 'Show timeline'} aria-expanded={isOpen} onClick={onToggleOpen}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d={isOpen ? 'M6 9.5l6 6 6-6' : 'M6 14.5l6-6 6 6'} /></svg>
          </button>
        </div>
      </div>

      {isOpen && (
        <div
          ref={trackRef}
          className={`live-timeline-track ${disabled ? 'is-disabled' : ''} ${isDragging ? 'is-dragging' : ''}`}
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
          {hoverTime !== null && hoverTime <= now && !status && (
            <>
              <i className="live-timeline-hover-line" style={{ left: `${hoverX}px` }} />
              <div className="live-timeline-preview" data-testid="live-timeline-preview" style={{ left: `${Math.max(84, Math.min(width - 84, hoverX))}px` }}>
                {hovered?.segment && preview && !preview.failed && (
                  <img src={preview.url} alt="" onError={() => setPreview((current) => ({ ...current, failed: true }))} />
                )}
                {hovered?.gap && (
                  <span>
                    No recording{hovered.gap.start !== null && hovered.gap.end !== null
                      ? ` ${clock(hovered.gap.start)} to ${clock(hovered.gap.end)}` : ''}
                  </span>
                )}
                {hoverTime >= edge && <span>Recording now</span>}
                <b>{clock(hoverTime)}</b>
              </div>
            </>
          )}
          {markerX >= 0 && markerX <= width && <div className="live-timeline-marker" style={{ left: `${markerX}px` }}>
            <b data-testid="live-timeline-time" style={{ transform: `translateX(${Math.max(-markerX, Math.min(width - markerX - 64, -32))}px)` }}>{clock(time)}</b>
          </div>}
        </div>
      )}
    </section>
  );
}
