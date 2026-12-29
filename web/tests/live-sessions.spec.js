// Two or more windows of one browser: each loads the module anew
let channels;
let stored;
let handlers;

function openWindow() {
  const events = {};
  handlers.push(events);
  global.window = {
    addEventListener: (name, handler) => { events[name] = handler; },
    removeEventListener() {},
    localStorage: { getItem: () => stored.username },
    ...Object.fromEntries(['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
      .map((name) => [name, (...args) => global[name](...args)])),
  };
  let api;
  jest.isolateModules(() => { api = require('../js/utils/live-sessions.js'); });
  // Opens its channel while this is the present window
  api.setLiveAccount(stored.username);
  return { ...api, events };
}

beforeEach(() => {
  jest.useFakeTimers();
  channels = [];
  handlers = [];
  stored = { username: 'one' };
  global.sent = 0;
  global.BroadcastChannel = class {
    constructor() { channels.push(this); }
    postMessage(data) {
      global.sent += 1;
      const copy = JSON.parse(JSON.stringify(data));
      channels.filter((other) => other !== this).forEach((other) => other.onmessage({ data: copy }));
    }
  };
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

const PLAYS = { state: 'streaming', profile: 'low' };

test('64 tiles that change together are one message and wake only their own rows', () => {
  const wall = openWindow();
  const heard = jest.fn();
  wall.subscribeLiveSession('cam1', heard);
  global.sent = 0;
  for (let i = 0; i < 64; i += 1) wall.reportLiveSession(i, `cam${i}`, PLAYS);
  // This window knows at once
  expect(heard).toHaveBeenCalledTimes(1);
  expect(wall.getLiveSession('cam1')).toMatchObject(PLAYS);
  jest.advanceTimersByTime(300);
  expect(global.sent).toBe(1);
});

test('one clock, however many rows listen, and none when nobody does', () => {
  const list = openWindow();
  const leave = Array.from({ length: 256 }, (_, i) => list.subscribeLiveSession(`cam${i % 64}`, () => {}));
  expect(jest.getTimerCount()).toBe(1);
  leave.forEach((stop) => stop());
  expect(jest.getTimerCount()).toBe(0);
});

test('a window opened later learns what plays, and the best view counts', () => {
  const wall = openWindow();
  wall.reportLiveSession(1, 'cam', { state: 'stalled' });
  wall.reportLiveSession(2, 'cam', PLAYS);
  jest.advanceTimersByTime(300);
  const list = openWindow();
  const heard = jest.fn();
  list.subscribeLiveSession('cam', heard);
  jest.advanceTimersByTime(300);
  expect(heard).toHaveBeenCalled();
  expect(list.getLiveSession('cam')).toMatchObject(PLAYS);
  wall.reportLiveSession(2, 'cam', null);
  jest.advanceTimersByTime(300);
  expect(list.getLiveSession('cam')).toMatchObject({ state: 'stalled' });
});

test('a closed window is forgotten at once, a sleeping one when it expires', () => {
  const [wall, list] = [openWindow(), openWindow()];
  list.subscribeLiveSession('cam', () => {});
  wall.reportLiveSession(1, 'cam', PLAYS);
  jest.advanceTimersByTime(300);
  expect(list.getLiveSession('cam')).not.toBeNull();
  wall.events.pagehide();
  expect(list.getLiveSession('cam')).toBeNull();

  list.reportLiveSession(9, 'own', PLAYS);
  const [, second] = channels;
  second.onmessage({ data: { from: 'asleep', account: 'one', tiles: [{ cameraUuid: 'far', ...PLAYS }] } });
  expect(list.getLiveSession('far')).not.toBeNull();
  jest.advanceTimersByTime(20000);
  expect(list.getLiveSession('far')).toBeNull();
});

test('another account learns nothing', () => {
  const [wall, list] = [openWindow(), openWindow()];
  const heard = jest.fn();
  list.subscribeLiveSession('cam', heard);
  wall.reportLiveSession(1, 'cam', PLAYS);
  jest.advanceTimersByTime(300);
  expect(list.getLiveSession('cam')).not.toBeNull();
  heard.mockClear();
  stored.username = 'two';
  list.events.storage({ key: 'username' });
  wall.events.storage({ key: 'username' });
  expect(heard).toHaveBeenCalled();
  expect(list.getLiveSession('cam')).toBeNull();
  jest.advanceTimersByTime(5500);
  expect(list.getLiveSession('cam')).toBeNull();
  expect(wall.getLiveSession('cam')).toBeNull();
  // A message that was sent before the change
  channels[1].onmessage({ data: { from: 'old', account: 'one', tiles: [{ cameraUuid: 'cam', ...PLAYS }] } });
  expect(list.getLiveSession('cam')).toBeNull();
});

test('logout during batching invalidates old tile callbacks even after another login', () => {
  const [wall, list] = [openWindow(), openWindow()];
  list.subscribeLiveSession('cam', () => {});
  wall.reportLiveSession(1, 'cam', PLAYS);
  stored.username = '';
  handlers.forEach((events) => events.storage({ key: 'username' }));
  stored.username = 'two';
  handlers.forEach((events) => events.storage({ key: 'username' }));
  wall.setLiveAccount('two');
  list.setLiveAccount('two');
  wall.reportLiveSession(1, 'cam', { state: 'stalled' }, 0);
  wall.reportLiveSession(2, 'fresh', PLAYS);
  jest.advanceTimersByTime(5500);
  expect(list.getLiveSession('fresh')).toMatchObject(PLAYS);
  expect(list.getLiveSession('cam')).toBeNull();
  expect(wall.getLiveSession('cam')).toBeNull();
});
