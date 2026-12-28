import { fetchJSON } from '../js/fetch-utils.js';

jest.mock('../js/fetch-utils.js', () => ({ fetchJSON: jest.fn() }));

const events = {};
const listen = (name, handler) => { (events[name] ||= new Set()).add(handler); };
const unlisten = (name, handler) => events[name]?.delete(handler);
const fire = (name, event = {}) => [...(events[name] || [])].forEach((handler) => handler(event));
global.document = { hidden: false, addEventListener: listen, removeEventListener: unlisten };
global.window = {
  addEventListener: listen,
  removeEventListener: unlisten,
  ...Object.fromEntries(['setTimeout', 'clearTimeout'].map((name) => [name, (...args) => global[name](...args)])),
};

const answer = (uuid = 'a') => [{ camera_uuid: uuid, server_time: 1000 }];
const timeout = () => new Promise((_, reject) => { setTimeout(() => reject(new Error('timeout')), 4500); });
const run = (seconds) => jest.advanceTimersByTimeAsync(seconds * 1000);

let store;
let stops;
const listenTo = (listener) => { const stop = store.subscribeCameraStatus(listener); stops.push(stop); return stop; };
beforeEach(() => {
  jest.useFakeTimers();
  jest.resetModules();
  fetchJSON.mockReset();
  // The store of a page that was just opened
  jest.doMock('../js/fetch-utils.js', () => ({ fetchJSON }));
  store = require('../js/utils/live-status-store.js');
  stops = [];
  document.hidden = false;
});
afterEach(() => {
  stops.forEach((stop) => stop());
  jest.advanceTimersByTime(5000);
  expect(jest.getTimerCount()).toBe(0);
  jest.useRealTimers();
});

test('one good answer, then only timeouts: every consumer hears that it expired', async () => {
  fetchJSON.mockResolvedValueOnce(answer()).mockImplementation(timeout);
  const ages = [[], []];
  ages.forEach((list) => listenTo(() => list.push(store.getCameraStatus('a').ageMs)));
  await run(1);
  expect(store.getCameraStatus('a').ageMs).toBeLessThan(15000);
  await run(15);
  ages.forEach((list) => expect(list[list.length - 1]).toBeGreaterThan(15000));
  await run(44);
  expect(store.getCameraFeed().isStale).toBe(true);
  // The last answer is still there, for what it says about the past
  expect(store.getCameraStatus('a').row).not.toBeNull();
  fetchJSON.mockResolvedValue(answer());
  await run(10);
  expect(store.getCameraFeed().isStale).toBe(false);
});

test('expiry does not wait for a request that hangs', async () => {
  fetchJSON.mockResolvedValueOnce(answer()).mockImplementation(() => new Promise(() => {}));
  const heard = jest.fn(() => store.getCameraFeed().isStale);
  listenTo(heard);
  await run(16);
  expect(heard).toHaveLastReturnedWith(true);
});

test('64 tiles ask once', async () => {
  fetchJSON.mockResolvedValue(answer());
  for (let i = 0; i < 64; i += 1) listenTo(() => {});
  await run(20);
  expect(fetchJSON.mock.calls.length).toBeLessThanOrEqual(5);
  expect(jest.getTimerCount()).toBeLessThanOrEqual(2);
});

test.each([401, 403])('%i: nothing is known any more', async (status) => {
  fetchJSON.mockResolvedValueOnce(answer()).mockRejectedValue(Object.assign(new Error('no'), { status }));
  listenTo(() => {});
  await run(6);
  expect(store.getCameraStatus('a')).toEqual({ row: null, ageMs: Infinity });
  expect(store.getCameraFeed().isStale).toBe(true);
});

test('another account: the old answer goes, and a late one is not taken', async () => {
  let late;
  fetchJSON.mockResolvedValueOnce(answer('old'))
    .mockImplementationOnce(() => new Promise((resolve) => { late = resolve; }))
    .mockResolvedValue(answer('new'));
  listenTo(() => {});
  await run(5);
  fire('storage', { key: 'username', oldValue: 'one', newValue: 'two' });
  expect(store.getCameraStatus('old').row).toBeNull();
  await run(0.1);
  late(answer('old'));
  await run(0.1);
  expect(store.getCameraStatus('old').row).toBeNull();
  expect(store.getCameraStatus('new').row).not.toBeNull();
});

test('back on the page: the age is told at once, and a new answer asked for', async () => {
  fetchJSON.mockResolvedValueOnce(answer());
  const heard = jest.fn(() => store.getCameraFeed().isStale);
  listenTo(heard);
  await run(1);
  fetchJSON.mockImplementation(() => new Promise(() => {}));
  document.hidden = true;
  fire('visibilitychange');
  jest.setSystemTime(Date.now() + 600000);
  document.hidden = false;
  const asked = fetchJSON.mock.calls.length;
  fire('visibilitychange');
  expect(heard).toHaveLastReturnedWith(true);
  expect(fetchJSON.mock.calls.length).toBe(asked + 1);
});

test('tiles that change ask at once, but together', async () => {
  fetchJSON.mockResolvedValue(answer());
  listenTo(() => {});
  await run(2);
  const asked = fetchJSON.mock.calls.length;
  for (let i = 0; i < 64; i += 1) store.hurryCameraStatus();
  await run(0.1);
  expect(fetchJSON.mock.calls.length).toBe(asked + 1);
  for (let i = 0; i < 64; i += 1) store.hurryCameraStatus();
  await run(1.1);
  expect(fetchJSON.mock.calls.length).toBe(asked + 2);
});
