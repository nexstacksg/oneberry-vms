/** @jest-environment node */
import { fetchJSON } from '../js/fetch-utils.js';
import {
  clearFootage, findLoadedClip, getFootage, getFootageSpans, loadFootage, setFootageCameras,
} from '../js/utils/recorded-footage.js';

jest.mock('../js/fetch-utils.js', () => ({ fetchJSON: jest.fn() }));

global.window = globalThis;

const BLOCK = 3 * 3600;
const START = Math.floor(1_700_000_000 / BLOCK) * BLOCK;
const uuid = (index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const camera = (index) => ({ name: `Cam ${index}`, camera_uuid: uuid(index).toUpperCase() });

beforeEach(() => {
  clearFootage();
  fetchJSON.mockReset();
});
afterEach(() => jest.useRealTimers());

test('64 cameras are loaded with one request, and one without access does not hurt the others', async () => {
  const cameras = Array.from({ length: 64 }, (_, index) => camera(index));
  setFootageCameras(cameras);
  fetchJSON.mockImplementation(async (url, { body }) => {
    const { camera_uuids: asked } = JSON.parse(body);
    return {
      tracks: asked.slice(1).map((id) => ({ camera_uuid: id, aggregated: false, segments: [[7, START + 10, START + 70, 0]] })),
      unavailable: [{ camera_uuid: asked[0], status: 403 }],
    };
  });
  await Promise.all(cameras.map(({ name }) => loadFootage(name, START + 5, START + 100)));
  expect(fetchJSON).toHaveBeenCalledTimes(1);
  expect(fetchJSON.mock.calls[0][0]).toBe('/api/investigations/timeline');
  expect(JSON.parse(fetchJSON.mock.calls[0][1].body)).toMatchObject({ start_time: START, end_time: START + BLOCK, compact: true });
  expect(getFootage('Cam 0', START, START + 100).error.status).toBe(403);
  expect(findLoadedClip('Cam 5', START + 20)).toMatchObject({ id: 7, in_progress: false });
  expect(getFootageSpans('Cam 5', START, START + 100).spans).toEqual([{ start: START + 10, end: START + 70, recording: false }]);
});

test('a refresh only asks for the newest part and keeps the rest', async () => {
  const now = START + 7200;
  jest.useFakeTimers({ now: now * 1000 });
  setFootageCameras([camera(1)]);
  const answer = (segments) => ({ tracks: [{ camera_uuid: uuid(1), aggregated: false, segments }] });
  fetchJSON.mockResolvedValueOnce(answer([[1, START, START + 60, 0], [2, now - 60, now, 1]]));
  let loading = loadFootage('Cam 1', now - 10, now);
  await jest.advanceTimersByTimeAsync(1);
  await loading;
  await jest.advanceTimersByTimeAsync(15000);
  fetchJSON.mockResolvedValueOnce(answer([[2, now - 60, now + 5, 0], [3, now + 5, now + 15, 1]]));
  loading = loadFootage('Cam 1', now, now + 15);
  await jest.advanceTimersByTimeAsync(1);
  await loading;
  expect(JSON.parse(fetchJSON.mock.calls[1][1].body).start_time).toBeGreaterThanOrEqual(now - 360);
  const { segments } = getFootage('Cam 1', START, now + 15);
  expect(segments.map(({ id, in_progress: recording }) => [id, recording])).toEqual([[1, false], [2, false], [3, true]]);
});
