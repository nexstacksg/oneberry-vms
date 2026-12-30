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
 * Footage of several cameras as one: where at least one of them has some. The
 * clip being recorded only counts where no camera has finished footage.
 */
export function combineFootage(lists) {
  const all = lists.flat().sort((a, b) => a.start - b.start);
  const union = (spans) => spans.reduce((merged, { start, end, recording }) => {
    const last = merged[merged.length - 1];
    if (last && start - last.end <= CLIP_JOIN_SECONDS) last.end = Math.max(last.end, end);
    else merged.push({ start, end, recording });
    return merged;
  }, []);
  const finished = union(all.filter((span) => !span.recording));
  const recording = [];
  union(all.filter((span) => span.recording)).forEach((span) => {
    let from = span.start;
    finished.forEach((done) => {
      if (done.end <= from || done.start >= span.end) return;
      if (done.start > from) recording.push({ start: from, end: done.start, recording: true });
      from = done.end;
    });
    if (span.end > from) recording.push({ start: from, end: span.end, recording: true });
  });
  return [...finished, ...recording].sort((a, b) => a.start - b.start);
}

/** The gap in the footage around a time, or null when there is footage */
export function findGapAt(spans, time) {
  let start = null;
  for (const span of spans) {
    if (span.start > time) return { start, end: span.start };
    if (span.end > time) return null;
    start = span.end;
  }
  return { start, end: null };
}

/**
 * Up to where cameras can be played: the end of the newest finished footage while
 * one of them records. Anything newer is live. lists: the footage of each camera.
 */
export function playableEdge(lists, now) {
  const spans = lists.flat();
  if (!spans.some((span) => span.recording)) return now;
  return Math.min(now, Math.max(...spans.map((span) => (span.recording ? span.start : span.end))));
}

/**
 * Where a moment is in the file of a clip, in seconds. The start and end of a clip
 * are whole seconds and its file can be slightly longer or shorter; spreading that
 * difference makes clips follow on without a jump.
 */
export function clipOffset(clip, time, duration) {
  const seconds = Math.max(0, time - clip.start_timestamp);
  return seconds * clipRate(clip, duration);
}

export function clipRate(clip, duration) {
  const length = clip.end_timestamp - clip.start_timestamp;
  return length > 0 && Number.isFinite(duration) && Math.abs(duration - length) <= Math.min(3, length * 0.1)
    ? duration / length : 1;
}

/**
 * How a tile gets back in step with the clock. drift: seconds the picture is ahead
 * (negative: behind). Small differences are caught up by playing a little faster or
 * slower, large ones by jumping.
 */
export function followClock(drift, speed) {
  const seconds = drift / speed;
  if (Math.abs(seconds) > 1) return { jump: true, rate: 1 };
  if (Math.abs(seconds) > 0.4) return { jump: false, rate: seconds > 0 ? 0.85 : 1.15 };
  if (Math.abs(seconds) > 0.08) return { jump: false, rate: seconds > 0 ? 0.95 : 1.05 };
  return { jump: false, rate: 1 };
}

/**
 * Left edge after zooming around a point: the time there stays in place.
 * position is where the point is in the view, from 0 (left) to 1 (right).
 */
export function zoomAround(left, span, nextSpan, position, now) {
  return Math.min(left + position * (span - nextSpan), now - nextSpan * LIVE_POSITION);
}

const WHEEL_LINE_PX = 16;

/**
 * How far a wheel event moves the view sideways, in pixels: a trackpad swipe, a
 * side wheel, or Shift + wheel. 0 for one that is mostly up or down.
 */
export function wheelPan({ deltaX, deltaY, deltaMode, shiftKey }, width) {
  const delta = Math.abs(deltaX) > Math.abs(deltaY) ? deltaX : shiftKey ? deltaY : 0;
  return delta * (deltaMode === 1 ? WHEEL_LINE_PX : deltaMode === 2 ? width : 1);
}

// The speed of a drag is that of its last moments; one held still has none
const FLICK_SAMPLE_MS = 80;
const FLICK_REST_MS = 50;
const FLICK_MIN_SPEED = 0.3; // px per ms
const FLICK_MAX_SPEED = 4;
// Higher glides further and longer
const GLIDE_MS = 200;
const GLIDE_END_SPEED = 0.02;

/**
 * Speed at which a drag was let go, in pixels per ms; 0 if it was too slow to
 * glide on. moves are the { x, at } of the pointer, oldest first.
 */
export function flickSpeed(moves, releasedAt) {
  const last = moves[moves.length - 1];
  if (!last || releasedAt - last.at > FLICK_REST_MS) return 0;
  const first = moves.find((move) => last.at - move.at <= FLICK_SAMPLE_MS);
  if (last.at <= first.at) return 0;
  const speed = (last.x - first.x) / (last.at - first.at);
  return Math.abs(speed) < FLICK_MIN_SPEED ? 0 : clamp(speed, -FLICK_MAX_SPEED, FLICK_MAX_SPEED);
}

/** How far a drag let go at this speed has glided on after a while, slowing down */
export function glideAt(speed, elapsed) {
  const rest = Math.exp(-Math.max(0, elapsed) / GLIDE_MS);
  return { distance: speed * GLIDE_MS * (1 - rest), done: Math.abs(speed) * rest < GLIDE_END_SPEED };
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
