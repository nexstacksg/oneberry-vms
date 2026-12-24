/** @jest-environment node */
import { clipType, overGap } from '../js/utils/open-clip-player.js';

jest.mock('../js/fetch-utils.js', () => ({ fetchJSON: jest.fn() }));

const box = (name, ...data) => [0, 0, 0, 8 + data.length, ...Buffer.from(name), ...data];
const header = (...boxes) => Uint8Array.from([...box('ftyp', 1, 2, 3, 4), ...boxes.flat()]);

test('H.264 with AAC', () => {
  expect(clipType(header(box('avcC', 1, 0x64, 0x00, 0x28, 0xff), box('esds', 0)))).toBe('video/mp4; codecs="avc1.640028, mp4a.40.2"');
});

test('HEVC main profile without sound', () => {
  // Main profile, compatible with Main and Main 10, level 4.0, progressive source
  const hvcc = box('hvcC', 1, 0x01, 0x60, 0, 0, 0, 0x90, 0, 0, 0, 0, 0, 120, 0xf0);
  expect(clipType(header(hvcc))).toBe('video/mp4; codecs="hvc1.1.6.L120.90"');
});

test('a small gap in the media is stepped over, a large one is not', () => {
  const ranges = (...list) => ({ length: list.length, start: (i) => list[i][0], end: (i) => list[i][1] });
  expect(overGap(ranges([0.2, 5]), 0)).toBeCloseTo(0.201);
  expect(overGap(ranges([0, 5], [5.5, 9]), 5)).toBeCloseTo(5.501);
  expect(overGap(ranges([0, 5]), 3)).toBeNull();
  expect(overGap(ranges([0, 5]), 5)).toBeNull();
  expect(overGap(ranges([4, 5]), 0)).toBeNull();
  expect(overGap(ranges(), 0)).toBeNull();
});

test('a header without a known codec is not guessed', () => {
  expect(clipType(header(box('av1C', 1, 2, 3, 4)))).toBe('');
});
