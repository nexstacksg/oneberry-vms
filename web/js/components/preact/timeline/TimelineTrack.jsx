import { useMemo } from 'preact/hooks';
import { getClippedSegmentHourRange } from './timelineUtils.js';
import { formatLocalTime } from '../../../utils/date-utils.js';

const CONTINUOUS_SEGMENT_GAP_SECONDS = 10;
// Gaps narrower than this share of the visible range (about 2 px on a
// 1000 px track) are not drawn: back-to-back recordings show as one block
const INVISIBLE_GAP_SHARE = 0.002;

function getMergedSegments(segments, maxGapSeconds = CONTINUOUS_SEGMENT_GAP_SECONDS) {
  const sorted = [...(segments || [])]
    .map(segment => ({
      ...segment,
      start_timestamp: Number(segment.start_timestamp),
      end_timestamp: Number(segment.end_timestamp)
    }))
    .filter(segment =>
      Number.isFinite(segment.start_timestamp) &&
      Number.isFinite(segment.end_timestamp) &&
      segment.end_timestamp > segment.start_timestamp
    )
    .sort((a, b) => a.start_timestamp - b.start_timestamp);

  const merged = [];
  for (const segment of sorted) {
    const previous = merged[merged.length - 1];
    if (previous && segment.start_timestamp - previous.end_timestamp <= maxGapSeconds) {
      previous.end_timestamp = Math.max(previous.end_timestamp, segment.end_timestamp);
      previous.has_detection = Boolean(previous.has_detection || segment.has_detection);
      continue;
    }

    merged.push({ ...segment });
  }

  return merged;
}

function formatDurationLabel(seconds) {
  const duration = Math.round(seconds);
  if (duration >= 3600) {
    return `${Math.floor(duration / 3600)}h ${Math.floor((duration % 3600) / 60)}m`;
  }

  if (duration >= 60) {
    return `${Math.floor(duration / 60)}m ${duration % 60}s`;
  }

  return `${duration}s`;
}

export function TimelineTrack({
  segments = [],
  selectedDate,
  startHour,
  endHour,
  compact = false,
  interactive = true,
  containerRef = null,
  children = null,
  className = '',
  ...eventHandlers
}) {
  const hourRange = Math.max(endHour - startHour, 0);
  const heightClass = compact ? 'h-6' : 'h-11';
  const pointerStyle = interactive ? 'auto' : 'none';
  const maxGapSeconds = Math.max(CONTINUOUS_SEGMENT_GAP_SECONDS, hourRange * 3600 * INVISIBLE_GAP_SHARE);

  // Drawn again only when the recordings or the visible range change, not on
  // every re-render of the parent (the fullscreen clock ticks every second)
  const renderedSegments = useMemo(() => (hourRange > 0
    ? getMergedSegments(segments, maxGapSeconds).map((segment, index) => {
      const visibleRange = getClippedSegmentHourRange(segment, selectedDate);
      if (!visibleRange) return null;

      const visibleStart = Math.max(visibleRange.startHour, startHour);
      const visibleEnd = Math.min(visibleRange.endHour, endHour);
      if (visibleEnd <= startHour || visibleStart >= endHour) return null;

      const leftPct = ((visibleStart - startHour) / hourRange) * 100;
      const widthPct = ((visibleEnd - visibleStart) / hourRange) * 100;
      const startLabel = formatLocalTime(segment.start_timestamp);
      const endLabel = formatLocalTime(segment.end_timestamp);
      const durationLabel = formatDurationLabel(segment.end_timestamp - segment.start_timestamp);

      return (
        <div
          key={`${segment.id || 'segment'}-${segment.start_timestamp}-${index}`}
          // Deferred for this version: detection highlight hidden. Was:
          // className={`timeline-segment tl-block${segment.has_detection ? ' tl-block--event' : ''}`}
          className="timeline-segment tl-block"
          style={{
            left: `${leftPct}%`,
            width: `${Math.max(widthPct, 0.15)}%`
          }}
          // title={`${startLabel} – ${endLabel}  (${durationLabel})${segment.has_detection ? ' · motion/detection' : ''}`}
          title={`${startLabel} – ${endLabel}  (${durationLabel})`}
        />
      );
    })
    : null), [segments, selectedDate, startHour, endHour, hourRange, maxGapSeconds]);

  return (
    <div
      className={`timeline-segments tl-track relative w-full overflow-hidden ${compact ? 'tl-track--compact' : ''} ${heightClass} ${className}`}
      ref={containerRef}
      aria-label="Recording timeline"
      style={{ pointerEvents: pointerStyle }}
      {...eventHandlers}
    >
      {renderedSegments}
      {children}
    </div>
  );
}
