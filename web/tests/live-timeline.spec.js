/** @jest-environment node */
import {
  findFootageAt,
  findNextClip,
  keepMarkerInView,
  layoutFootage,
  mergeFootage,
  playableEdge,
  timelineTicks,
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

test('playableEdge ends at the clip being recorded', () => {
  expect(playableEdge([clip(1, 0, 60), clip(2, 60, 70, { in_progress: true })], T + 80)).toBe(T + 60);
  expect(playableEdge([clip(1, 0, 60)], T + 80)).toBe(T + 80);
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
