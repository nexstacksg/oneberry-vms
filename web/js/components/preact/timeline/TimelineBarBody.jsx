import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { getLocalDayBounds } from './timelineUtils.js';

// Tick steps in seconds; the ruler uses the smallest one that leaves room
// for its labels at the current width
const TICK_STEPS = [1, 5, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600];
const MIN_LABEL_SPACING_PX = { seconds: 78, minutes: 64, hours: 46 };

function formatTickLabel(timestamp, stepSeconds) {
  const date = new Date(timestamp * 1000);
  if (stepSeconds < 60) {
    return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' }).format(date);
  }
  if (stepSeconds % 3600 === 0) {
    return new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).format(date);
  }
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(date);
}

function pickStep(visibleSeconds, widthPx) {
  for (const step of TICK_STEPS) {
    const spacing = (step / visibleSeconds) * widthPx;
    const needed = step < 60 ? MIN_LABEL_SPACING_PX.seconds
      : step % 3600 === 0 ? MIN_LABEL_SPACING_PX.hours : MIN_LABEL_SPACING_PX.minutes;
    if (spacing >= needed) return step;
  }
  return TICK_STEPS[TICK_STEPS.length - 1];
}

export function TimelineBarBody({
  segments = [],
  selectedDate,
  startHour,
  endHour,
  dateLabel,
  compact = false,
  isLoading = false,
  error = null,
  loadingText = 'Loading...',
  errorText = 'Failed to load timeline',
  emptyText = 'No recordings found',
  onWheel,
  renderTrackContent,
  footerContent = null
}) {
  const rulerRef = useRef(null);
  const [rulerWidth, setRulerWidth] = useState(0);

  useEffect(() => {
    const element = rulerRef.current;
    if (!element) return undefined;
    setRulerWidth(element.clientWidth);
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => setRulerWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, [isLoading, error, segments.length > 0]);

  const visibleMarkers = useMemo(() => {
    const bounds = getLocalDayBounds(selectedDate);
    if (!bounds) return [];
    const visibleRange = Math.max(endHour - startHour, 0.001);
    const visibleSeconds = visibleRange * 3600;
    const widthPx = rulerWidth || 800;
    const stepSeconds = pickStep(visibleSeconds, widthPx);
    // a minor tick halfway between labels when there is room
    const minorSeconds = (stepSeconds / visibleSeconds) * widthPx >= 90 && stepSeconds >= 2 ? stepSeconds / 2 : null;
    const tickSeconds = minorSeconds || stepSeconds;

    const startTimestamp = bounds.startTimestamp + (startHour * 3600);
    const endTimestamp = bounds.startTimestamp + (endHour * 3600);
    // ticks counted from local midnight, so labels fall on round local times
    const dayStart = bounds.startTimestamp;
    const firstTick = dayStart + Math.ceil((startTimestamp - dayStart) / tickSeconds) * tickSeconds;
    const markers = [];

    for (let timestamp = firstTick; timestamp <= endTimestamp + 0.001; timestamp += tickSeconds) {
      const position = ((timestamp - startTimestamp) / visibleSeconds) * 100;
      const onStep = Math.round(timestamp - dayStart) % stepSeconds === 0;
      // labels near an edge are anchored inside instead of centred; when
      // labels are tight an edge label would collide with its neighbour,
      // so the edge tick stays unlabelled
      const align = position < 3 ? 'start' : position > 97 ? 'end' : 'center';
      const labelSpacingPx = (stepSeconds / visibleSeconds) * widthPx;
      const edgeCrowded = align !== 'center' && labelSpacingPx < 72;
      const labelled = onStep && !edgeCrowded;
      markers.push(
        <div
          key={`marker-${timestamp}`}
          className={`tl-tick tl-tick--${onStep ? 'major' : 'minor'} tl-tick--${align}`}
          style={{ left: `${position}%` }}
        >
          <div className="tl-tick-line" />
          {labelled && <div className="tl-tick-label">{formatTickLabel(timestamp, stepSeconds)}</div>}
        </div>
      );
    }

    return markers;
  }, [endHour, selectedDate, startHour, rulerWidth]);

  return (
    <>
      {dateLabel && (
        <div className={`border-b border-white/10 bg-black/40 text-center uppercase tracking-[0.24em] text-white/55 ${compact ? 'px-2 py-0.5 text-[10px]' : 'px-2 py-1 text-[11px] sm:px-3'}`}>
          {dateLabel}
        </div>
      )}

      <div className={compact ? 'px-2 pb-1.5 pt-1.5' : 'px-2 pb-2 pt-2 sm:px-3'}>
        {isLoading ? (
          <div className={`flex items-center justify-center px-3 text-white/55 ${compact ? 'h-14 text-[11px]' : 'h-20 text-sm'}`}>
            {loadingText}
          </div>
        ) : error ? (
          <div className={`flex items-center justify-center px-3 text-red-200 ${compact ? 'h-14 text-[11px]' : 'h-20 text-sm'}`}>
            {errorText}
          </div>
        ) : segments.length === 0 ? (
          <div className={`flex items-center justify-center px-3 text-white/45 ${compact ? 'h-14 text-[11px]' : 'h-20 text-sm'}`}>
            {emptyText}
          </div>
        ) : (
          <div className={compact ? 'space-y-1.5' : 'space-y-2'} onWheel={onWheel}>
            <div ref={rulerRef} className={`tl-ruler relative ${compact ? 'h-4 tl-ruler--compact' : 'h-6'}`}>
              {visibleMarkers}
            </div>

            {renderTrackContent?.({ visibleMarkers })}

            {footerContent}
          </div>
        )}
      </div>
    </>
  );
}
