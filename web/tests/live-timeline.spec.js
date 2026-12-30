/** @jest-environment node */
import {
  clipOffset,
  combineFootage,
  findFootageAt,
  findGapAt,
  findNextClip,
  flickSpeed,
  followClock,
  glideAt,
  keepMarkerInView,
  layoutFootage,
  mergeFootage,
  playableEdge,
  timelineTicks,
  wheelPan,
  zoomAround,
} from '../js/utils/live-timeline.js';

const T = 1_700_000_000;
const clip = (id, start, end, extra = {}) => ({ id, start_timestamp: T + start, end_timestamp: T + end, ...extra });

describe('mergeFootage', () => {
  test('hides clip boundaries but keeps real gaps', () => {
    const spans = mergeFootage([clip(1, 0, 60), clip(2, 61, 120), clip(3, 119, 180), clip(4, 240, 300)], T + 400);
    expect(spans).toEqual([
      { start: T, end: T + 180, recording: false },
      { start: T + 240, end: T + 300, recording: false },
    ]);
  });

  test('the clip being recorded is separate and reaches now', () => {
    const spans = mergeFootage([clip(1, 0, 60), clip(2, 60, 70, { in_progress: true })], T + 95);
    expect(spans[1]).toEqual({ start: T + 60, end: T + 95, recording: true });
  });
});

describe('layoutFootage', () => {
  test('a short gap stays visible when zoomed out', () => {
    const spans = mergeFootage([clip(1, 0, 40000), clip(2, 40010, 80000)], T + 90000);
    const [first, second] = layoutFootage(spans, T, 86400, 1000);
    expect(second.x - (first.x + first.width)).toBeGreaterThanOrEqual(2);
  });

  test('is cut off at the edges of the view', () => {
    const spans = mergeFootage([clip(1, -500, 5000)], T + 9000);
    expect(layoutFootage(spans, T, 3600, 1000)).toEqual([{ x: 0, width: 1000, recording: false }]);
    expect(layoutFootage(spans, T + 6000, 3600, 1000)).toEqual([]);
  });
});

describe('findFootageAt', () => {
  const clips = [clip(1, 0, 60), clip(2, 60, 120), clip(3, 600, 660), clip(4, 660, 700, { in_progress: true })];

  test('finds the clip, also between two clips a second apart', () => {
    expect(findFootageAt(clips, T + 60).segment.id).toBe(2);
    expect(findFootageAt([clip(1, 0, 60), clip(2, 61, 120)], T + 60.5).segment.id).toBe(2);
  });

  test('describes the gap', () => {
    expect(findFootageAt(clips, T + 300)).toEqual({ segment: null, gap: { start: T + 120, end: T + 600 } });
    expect(findFootageAt(clips, T + 680).gap).toEqual({ start: T + 660, end: null });
    expect(findFootageAt([], T).gap).toEqual({ start: null, end: null });
  });
});

test('findNextClip accepts overlapping clips and skips older ones', () => {
  const clips = [clip(1, 0, 60), clip(2, 59, 120), clip(3, 120, 180)];
  expect(findNextClip(clips, clips[0]).id).toBe(2);
  expect(findNextClip(clips, clips[1]).id).toBe(3);
  expect(findNextClip(clips, clips[2])).toBeNull();
});

const span = (start, end, recording = false) => ({ start: T + start, end: end === Infinity ? end : T + end, recording });

test('playableEdge is the newest finished footage while a camera records', () => {
  expect(playableEdge([[span(0, 60), span(60, Infinity, true)]], T + 80)).toBe(T + 60);
  // Nothing records: a gap until now can be played
  expect(playableEdge([[span(0, 60)]], T + 80)).toBe(T + 80);
  // As long as one camera has footage the view stays in the past
  expect(playableEdge([[span(0, 60), span(60, Infinity, true)], [span(0, 75), span(75, Infinity, true)]], T + 80)).toBe(T + 75);
});

test('combineFootage shows where any camera has footage', () => {
  expect(combineFootage([[span(0, 60), span(200, 260)], [span(50, 100)], []])).toEqual([span(0, 100), span(200, 260)]);
  // Finished footage of one camera wins over the clip another is recording
  expect(combineFootage([[span(0, 60), span(60, Infinity, true)], [span(70, 90)]]))
    .toEqual([span(0, 60), span(60, 70, true), span(70, 90), span(90, Infinity, true)]);
  expect(combineFootage([])).toEqual([]);
});

test('findGapAt', () => {
  const spans = [span(0, 60), span(100, 160)];
  expect(findGapAt(spans, T + 30)).toBeNull();
  expect(findGapAt(spans, T + 80)).toEqual({ start: T + 60, end: T + 100 });
  expect(findGapAt(spans, T - 5)).toEqual({ start: null, end: T });
  expect(findGapAt(spans, T + 200)).toEqual({ start: T + 160, end: null });
});

test('clipOffset spreads a small difference between clip and file', () => {
  expect(clipOffset(clip(1, 0, 60), T + 30, 61)).toBeCloseTo(30.5);
  expect(clipOffset(clip(1, 0, 60), T + 30, 20)).toBe(30);
  expect(clipOffset(clip(1, 0, 60), T + 30, NaN)).toBe(30);
  expect(clipOffset(clip(1, 0, 60), T - 5, 60)).toBe(0);
});

test('followClock jumps only when far off, also at high speed', () => {
  expect(followClock(0.05, 1)).toEqual({ jump: false, rate: 1 });
  expect(followClock(-0.2, 1).rate).toBeGreaterThan(1);
  expect(followClock(0.5, 1).rate).toBeLessThan(1);
  expect(followClock(-3, 1).jump).toBe(true);
  expect(followClock(-3, 8).jump).toBe(false);
});

test('timelineTicks fall on whole local times', () => {
  const major = timelineTicks(T, 3600, 1200).filter((tick) => tick.major);
  expect(major.length).toBe(12);
  major.forEach((tick) => expect(new Date(tick.time * 1000).getMinutes() % 5).toBe(0));
});

test('keepMarkerInView only moves when it has to', () => {
  expect(keepMarkerInView(T, 1000, T + 500, T + 90000)).toBe(T);
  expect(keepMarkerInView(T, 1000, T + 950, T + 90000)).toBe(T + 10);
  expect(keepMarkerInView(T, 1000, T + 5000, T + 90000)).toBe(T + 4500);
  expect(keepMarkerInView(T, 1000, T - 100, T + 90000)).toBe(T - 600);
  // No empty future on the right
  expect(keepMarkerInView(T, 1000, T + 500, T + 700)).toBe(T - 240);
});

test('timelineTicks leave room for the labels on a narrow screen', () => {
  const major = timelineTicks(T, 3600, 350).filter((tick) => tick.major);
  expect(major.length).toBeLessThanOrEqual(5);
});

test('zoomAround keeps the time under the pointer in place', () => {
  const now = T + 86400;
  const left = zoomAround(T, 86400, 3600, 0.25, now);
  expect(left + 0.25 * 3600).toBeCloseTo(T + 0.25 * 86400);
  // Zooming out never shows an empty future
  expect(zoomAround(now - 3600, 3600, 86400, 0.1, now)).toBeCloseTo(now - 0.94 * 86400);
});

test('wheelPan takes sideways scrolling and leaves up and down for zooming', () => {
  const wheel = (deltaX, deltaY, extra = {}) => wheelPan({ deltaX, deltaY, deltaMode: 0, shiftKey: false, ...extra }, 1000);
  expect(wheel(30, 4)).toBe(30);
  expect(wheel(-30, 4)).toBe(-30);
  expect(wheel(4, 30)).toBe(0);
  expect(wheel(0, 100)).toBe(0);
  expect(wheel(0, 100, { shiftKey: true })).toBe(100);
  // Browsers that count in lines or pages
  expect(wheel(3, 0, { deltaMode: 1 })).toBe(48);
  expect(wheel(1, 0, { deltaMode: 2 })).toBe(1000);
});

describe('glide after a fast drag', () => {
  const moves = (...items) => items.map(([x, at]) => ({ x, at }));

  test('takes the speed of the last moments of the drag', () => {
    expect(flickSpeed(moves([0, 0], [10, 500], [50, 540], [90, 580]), 585)).toBeCloseTo(1);
    expect(flickSpeed(moves([90, 0], [10, 40]), 45)).toBeCloseTo(-2);
    expect(flickSpeed(moves([0, 0], [1000, 40]), 45)).toBe(4);
  });

  test('a slow drag, or one held still before letting go, stays where it is', () => {
    expect(flickSpeed(moves([0, 0], [8, 40], [16, 80]), 85)).toBe(0);
    expect(flickSpeed(moves([0, 0], [100, 40]), 200)).toBe(0);
    expect(flickSpeed(moves([5, 0]), 5)).toBe(0);
    expect(flickSpeed([], 5)).toBe(0);
  });

  test('slows down and ends, further for a faster one', () => {
    expect(glideAt(2, 0)).toEqual({ distance: 0, done: false });
    const [early, later] = [glideAt(2, 100).distance, glideAt(2, 200).distance];
    expect(later - early).toBeLessThan(early);
    expect(glideAt(4, 1100).done).toBe(true);
    expect(glideAt(-4, 1100).distance).toBeLessThan(glideAt(-1, 1100).distance);
  });
});
