/** @jest-environment node */
import {
  getPlayback, getPlaybackTime, returnToLive, seekPlayback, setTileState, updatePlayback,
} from '../js/utils/live-playback.js';

const T = 1_700_000_000;
let now = 0;
const pass = (seconds) => { now += seconds * 1000; };

beforeEach(() => {
  now = 1000;
  jest.spyOn(performance, 'now').mockImplementation(() => now);
});
afterEach(() => {
  returnToLive();
  ['a', 'b'].forEach((key) => setTileState(key, null));
  jest.restoreAllMocks();
});

test('the clock runs, pauses and changes speed without jumping', () => {
  expect(getPlaybackTime()).toBeNull();
  seekPlayback(T);
  pass(10);
  expect(getPlaybackTime()).toBeCloseTo(T + 10);
  updatePlayback({ speed: 4 });
  pass(5);
  expect(getPlaybackTime()).toBeCloseTo(T + 30);
  updatePlayback({ playing: false });
  pass(100);
  expect(getPlaybackTime()).toBeCloseTo(T + 30);
  // Another time keeps pause and speed
  seekPlayback(T + 500);
  pass(1);
  expect(getPlaybackTime()).toBe(T + 500);
  expect(getPlayback()).toMatchObject({ playing: false, speed: 4 });
});

test('the clock waits for the first picture, not for the slowest tile', () => {
  setTileState('a', 'loading');
  setTileState('b', 'loading');
  seekPlayback(T);
  pass(3);
  expect(getPlaybackTime()).toBe(T);
  setTileState('a', 'ready');
  pass(2);
  expect(getPlaybackTime()).toBeCloseTo(T + 2);
  setTileState('b', 'loading');
  pass(2);
  expect(getPlaybackTime()).toBeCloseTo(T + 4);
});

test('the clock runs on when no camera has a recording', () => {
  setTileState('a', 'loading');
  seekPlayback(T);
  setTileState('a', 'empty');
  pass(2);
  expect(getPlaybackTime()).toBeCloseTo(T + 2);
});
