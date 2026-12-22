/**
 * Calculations for the Live View timeline. Times are Unix seconds.
 */

// Clips closer together than this are one continuous recording
export const CLIP_JOIN_SECONDS = 2;
// Playback runs over a gap this short without stopping
export const SHORT_GAP_SECONDS = 10;
// Where "now" sits in live: near the right edge of the timeline
export const LIVE_POSITION = 0.94;
export const DEFAULT_TIMELINE_SPAN = 3600;
export const MIN_TIMELINE_SPAN = 120;
export const MAX_TIMELINE_SPAN = 86400;

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

export function clampTimelineSpan(span) {
  return clamp(Math.round(span), MIN_TIMELINE_SPAN, MAX_TIMELINE_SPAN);
}

/**
 * Continuous stretches of footage. Finished clips are joined, so where one file
 * ends and the next starts is not visible; the clip still being recorded is
 * its own stretch (recording: true) that reaches until now.
 */
export function mergeFootage(segments, now) {
  const spans = [];
  [...segments].sort((a, b) => a.start_timestamp - b.start_timestamp).forEach((segment) => {
    const recording = Boolean(segment.in_progress);
    const start = segment.start_timestamp;
    const end = recording ? Math.max(now, start) : segment.end_timestamp;
    if (!(end > start)) return;
    const last = spans[spans.length - 1];
    if (last && last.recording === recording && start - last.end <= CLIP_JOIN_SECONDS) {
      last.end = Math.max(last.end, end);
    } else {
      // Clips can overlap by a second; the finished one wins
      const from = last && start - last.end <= CLIP_JOIN_SECONDS ? last.end : start;
      if (end > from) spans.push({ start: from, end, recording });
    }
  });
  return spans;
}

/**
 * Stretches of footage as pixels. A gap is never narrower than minGap, so a
 * short one still shows as a thin line when zoomed out.
 */
export function layoutFootage(spans, left, span, width, minGap = 2) {
  const scale = width / span;
  const blocks = [];
  spans.forEach((item) => {
    if (item.end <= left || item.start >= left + span) return;
    let x = Math.max(0, (item.start - left) * scale);
    const right = Math.min(width, (item.end - left) * scale);
    const last = blocks[blocks.length - 1];
    if (last && item.start > last.end && x - last.right < minGap) x = last.right + minGap;
    if (right - x < 0.5) return;
    blocks.push({ x, right, end: item.end, recording: item.recording });
  });
  return blocks.map(({ x, right, recording }) => ({ x, width: right - x, recording }));
}

// [labelled mark, small mark], in seconds
const TICK_STEPS = [
  [30, 10], [60, 10], [300, 60], [900, 300], [1800, 300], [3600, 900], [7200, 1800], [14400, 3600], [21600, 3600],
];
const MIN_LABEL_WIDTH = 64;

/** Marks on the ruler, on whole minutes and hours of local time */
export function timelineTicks(left, span, width) {
  const [major, minor] = TICK_STEPS.find(([step]) => (step / span) * width >= MIN_LABEL_WIDTH) || TICK_STEPS[TICK_STEPS.length - 1];
  const offset = -new Date(left * 1000).getTimezoneOffset() * 60;
  const ticks = [];
  for (let local = Math.ceil((left + offset) / minor) * minor; local < left + offset + span; local += minor) {
    ticks.push({ time: local - offset, major: local % major === 0 });
  }
  return ticks;
}

/**
 * What there is to play at a time: the finished clip, or the gap around it.
 * start / end of the gap are null when no footage is known on that side.
 */
export function findFootageAt(segments, time) {
  let previousEnd = null;
  let next = null;
  let found = null;
  segments.forEach((segment) => {
    if (segment.in_progress) return;
    if (segment.start_timestamp <= time && time < segment.end_timestamp) {
      if (!found || segment.start_timestamp > found.start_timestamp) found = segment;
    } else if (segment.end_timestamp <= time) {
      previousEnd = Math.max(previousEnd ?? -Infinity, segment.end_timestamp);
    } else if (!next || segment.start_timestamp < next.start_timestamp) {
      next = segment;
    }
  });
  if (!found && next && next.start_timestamp - time <= CLIP_JOIN_SECONDS) found = next;
  if (found) return { segment: found, gap: null };
  return { segment: null, gap: { start: previousEnd, end: next ? next.start_timestamp : null } };
}

/** The clip that follows a clip, finished or not */
export function findNextClip(segments, clip) {
  return segments.reduce((best, segment) => {
    if (segment.id === clip.id || segment.start_timestamp <= clip.start_timestamp) return best;
    // Overlapping by a second or two is normal between clips
    if (segment.start_timestamp < clip.end_timestamp - CLIP_JOIN_SECONDS) return best;
    return !best || segment.start_timestamp < best.start_timestamp ? segment : best;
  }, null);
}

/**
 * Up to where the timeline can be played. A camera that records right now has
 * footage until its last finished clip; anything newer is live.
 */
export function playableEdge(segments, now) {
  const recording = segments.filter((segment) => segment.in_progress);
  if (recording.length === 0) return now;
  return Math.min(now, ...recording.map((segment) => segment.start_timestamp));
}

/**
 * Left edge after zooming around a point: the time there stays in place.
 * position is where the point is in the view, from 0 (left) to 1 (right).
 */
export function zoomAround(left, span, nextSpan, position, now) {
  return Math.min(left + position * (span - nextSpan), now - nextSpan * LIVE_POSITION);
}

/** Left edge of the view that keeps the marker visible, without empty future */
export function keepMarkerInView(left, span, time, now) {
  return Math.min(followMarker(left, span, time), now - span * LIVE_POSITION);
}

function followMarker(left, span, time) {
  if (left === null || time < left) return time - span / 2;
  if (time > left + span * LIVE_POSITION) {
    // Playback pushes the view along; a jump further away is centred
    return time > left + span ? time - span / 2 : time - span * LIVE_POSITION;
  }
  return left;
}
