/** @jest-environment node */
import { fetchJSON } from '../js/fetch-utils.js';
import { clearOpenClips, loadOpenClip, needsFinishedClip, openEdge, rejectOpenClip } from '../js/utils/open-recording.js';
import { getFootage, recordingNow } from '../js/utils/recorded-footage.js';

jest.mock('../js/fetch-utils.js', () => ({ fetchJSON: jest.fn() }));
jest.mock('../js/utils/recorded-footage.js', () => ({ getFootage: jest.fn(), recordingNow: jest.fn() }));

const T = 1_700_000_000;
const segment = { id: 9, start_timestamp: T, end_timestamp: T + 30, in_progress: true };

beforeEach(() => {
  clearOpenClips();
  jest.useFakeTimers({ now: T * 1000 });
  fetchJSON.mockReset();
  getFootage.mockReturnValue({ segments: [segment] });
  recordingNow.mockReturnValue(T + 30);
});
afterEach(() => jest.useRealTimers());

test('the clip being recorded ends where its media ends, and is asked for again as it grows', async () => {
  fetchJSON.mockResolvedValueOnce({ sealed_bytes: 5000, duration_ms: 24000 });
  const [first, second] = await Promise.all([loadOpenClip('Cam', T + 10), loadOpenClip('Cam', T + 12)]);
  expect(first).toEqual({ id: 9, start_timestamp: T, end_timestamp: T + 24, sealed: 5000 });
  expect(second).toBe(first);
  await loadOpenClip('Cam', T + 10);
  expect(fetchJSON).toHaveBeenCalledTimes(1);
  expect(openEdge(['Cam'])).toBe(T + 24);
  jest.advanceTimersByTime(1500);
  fetchJSON.mockResolvedValueOnce({ sealed_bytes: 6000, duration_ms: 26000 });
  expect((await loadOpenClip('Cam', T + 10)).sealed).toBe(6000);
});

test('a camera that records normal files is not asked again and again', async () => {
  fetchJSON.mockRejectedValue(new Error('409'));
  expect(await loadOpenClip('Cam', T + 10)).toBeNull();
  jest.advanceTimersByTime(5000);
  expect(await loadOpenClip('Cam', T + 10)).toBeNull();
  expect(fetchJSON).toHaveBeenCalledTimes(1);
  expect(openEdge(['Cam'])).toBeNull();
});

test('a clip that has only just begun is asked for again soon', async () => {
  recordingNow.mockReturnValue(T + 1);
  fetchJSON.mockRejectedValueOnce(new Error('409'));
  expect(await loadOpenClip('Cam', T - 0.5)).toBeNull();
  jest.advanceTimersByTime(2000);
  fetchJSON.mockResolvedValueOnce({ sealed_bytes: 900, duration_ms: 2000 });
  expect((await loadOpenClip('Cam', T - 0.5)).sealed).toBe(900);
});

test('a clip the browser refused is left alone until it is finished', async () => {
  fetchJSON.mockResolvedValue({ sealed_bytes: 5000, duration_ms: 24000 });
  await loadOpenClip('Cam', T + 10);
  rejectOpenClip(9);
  expect(await loadOpenClip('Cam', T + 10)).toBeNull();
  expect(needsFinishedClip('Cam', T + 10)).toBe(false);
  expect(openEdge(['Cam'])).toBeNull();
  expect(fetchJSON).toHaveBeenCalledTimes(1);
});

test('a codec the browser cannot play is not tried again before the clip is finished', async () => {
  fetchJSON.mockResolvedValue({ sealed_bytes: 5000, duration_ms: 24000 });
  await loadOpenClip('Cam', T + 10);
  rejectOpenClip(9, true);
  jest.advanceTimersByTime(60000);
  expect(await loadOpenClip('Cam', T + 10)).toBeNull();
  expect(needsFinishedClip('Cam', T + 10)).toBe(true);
  expect(fetchJSON).toHaveBeenCalledTimes(1);
});

test('nothing is asked where no clip is being recorded', async () => {
  expect(await loadOpenClip('Cam', T - 10)).toBeNull();
  expect(fetchJSON).not.toHaveBeenCalled();
});
