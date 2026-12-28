import { createLivePlayer } from '../js/utils/live-player.js';
import { MAX_MAIN_FALLBACKS } from '../js/utils/live-failover.js';

global.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
global.window = {
  addEventListener() {},
  removeEventListener() {},
  ...Object.fromEntries(['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
    .map((name) => [name, (...args) => global[name](...args)])),
};

// Counts frames as a browser does; tests feed them
function fakeVideo() {
  const video = { count: 0, videoWidth: 640, videoHeight: 360, readyState: 4, dataset: {}, play: () => Promise.resolve() };
  video.getVideoPlaybackQuality = () => ({ totalVideoFrames: video.count, droppedVideoFrames: 0 });
  return video;
}

function setUp(wish = {}) {
  const upstream = { high: 'up', low: 'up' };
  const connections = [];
  const videos = [fakeVideo(), fakeVideo()];
  const still = { dataset: {}, getContext: () => ({ drawImage() {} }) };
  const states = [];
  const player = createLivePlayer({
    videos,
    still,
    getUpstream: (profile) => upstream[profile],
    registerAgain: jest.fn(),
    onChange: (state) => states.push(state),
    openConnection: (options) => {
      const connection = { ...options, transport: 'webrtc', isOpen: true, close() { connection.isOpen = false; } };
      connections.push(connection);
      return connection;
    },
  });
  player.update({
    camera: 'cam', sources: { high: 'cam', low: 'cam__low' }, profile: 'low', canSwitch: true, isActive: true, keepPicture: true, ...wish,
  });
  const run = async (seconds, { frames = false } = {}) => {
    for (let i = 0; i < seconds; i += 1) {
      if (frames) videos.forEach((video) => { video.count += 5; });
      await jest.advanceTimersByTimeAsync(1000);
    }
  };
  return {
    player, connections, videos, still, upstream, run,
    state: () => states[states.length - 1],
    open: () => connections.filter((connection) => connection.isOpen).map(({ source }) => source),
  };
}

let tiles;
const tile = (wish) => {
  const made = setUp(wish);
  tiles.push(made);
  return made;
};
beforeEach(() => {
  jest.useFakeTimers();
  tiles = [];
});
afterEach(() => {
  tiles.forEach(({ player }) => player.destroy());
  expect(jest.getTimerCount()).toBe(0);
  jest.useRealTimers();
});

test('the old picture stays until the new stream has one', async () => {
  const { player, connections, videos, state, open } = tile();
  expect(open()).toEqual(['cam__low']);
  connections[0].onFrame();
  expect(state()).toMatchObject({ state: 'streaming', profile: 'low' });
  player.update({ profile: 'high' });
  expect(open()).toEqual(['cam__low', 'cam']);
  expect(videos[0].dataset.shown).toBe('true');
  connections[1].onFrame();
  expect(open()).toEqual(['cam']);
  expect(videos[1].dataset.shown).toBe('true');
  expect(videos[0].dataset.shown).toBe('false');
});

test('a failing main stream leaves the working low one and says so', async () => {
  const { player, connections, run, state, open } = tile();
  connections[0].onFrame();
  player.update({ profile: 'high' });
  connections[1].onFail({ kind: 'connection_lost' });
  await run(1, { frames: true });
  expect(open()).toContain('cam__low');
  expect(state()).toMatchObject({ state: 'streaming', profile: 'low', degraded: 'usingLow' });
});

test('giving up the connection stops everything and keeps an old picture', async () => {
  const { player, connections, still, run, state, open } = tile();
  connections[0].onFrame();
  player.update({ isActive: false, inactiveReason: 'why' });
  expect(open()).toEqual([]);
  expect(still.dataset.shown).toBe('true');
  await run(120);
  expect(connections).toHaveLength(1);
  expect(state()).toMatchObject({ state: 'inactive', reason: 'why', hasPicture: true, failure: null });
  player.update({ isActive: true });
  expect(connections).toHaveLength(2);
  connections[1].onFrame();
  expect(still.dataset.shown).toBe('false');
  expect(state().state).toBe('streaming');
});

test('nothing stays on screen in private', () => {
  const { player, connections, still, state } = tile();
  connections[0].onFrame();
  player.update({ isActive: false, keepPicture: false });
  expect(still.dataset.shown).toBe('false');
  expect(state()).toMatchObject({ state: 'inactive', hasPicture: false, lastFrameAt: 0 });
});

test('a stopped picture: warning, then one reconnect', async () => {
  const { connections, run, state } = tile();
  connections[0].onFrame();
  await run(5, { frames: true });
  await run(2);
  expect(state().state).toBe('streaming');
  await run(2);
  expect(state().state).toBe('stalled');
  await run(5);
  expect(connections).toHaveLength(1);
  await run(4);
  expect(connections).toHaveLength(2);
  expect(connections[0].isOpen).toBe(false);
  connections[1].onFrame();
  expect(state().state).toBe('streaming');
});

test('a paused picture is no failure', async () => {
  const { player, connections, run, state } = tile({ isPaused: true });
  connections[0].onFrame();
  await run(120);
  expect(connections).toHaveLength(1);
  expect(state().state).toBe('inactive');
  player.update({ isPaused: false });
  await run(1);
  expect(state().state).toBe('streaming');
});

test('the camera is gone: no useless reconnects, back at once', async () => {
  const { connections, upstream, run, state } = tile();
  connections[0].onFrame();
  upstream.high = 'down';
  upstream.low = 'down';
  await run(60);
  expect(connections).toHaveLength(1);
  expect(state()).toMatchObject({ state: 'unavailable', reason: 'health.reason.cameraGone' });
  upstream.high = 'up';
  upstream.low = 'up';
  await run(4);
  expect(connections.length).toBeGreaterThan(1);
  connections[connections.length - 1].onFrame();
  await run(1, { frames: true });
  expect(state().state).toBe('streaming');
});

test('wrong password: stops, until the operator or the server says otherwise', async () => {
  const { player, connections, upstream, run, state } = tile();
  upstream.high = upstream.low = 'down';
  connections[0].onFail({ kind: 'auth_failed' });
  await run(300);
  expect(connections).toHaveLength(1);
  expect(state()).toMatchObject({ state: 'unavailable', retryAt: 0 });
  player.retry();
  expect(connections).toHaveLength(2);
});

test('retries follow one schedule however many events arrive', async () => {
  const { player, connections, run } = tile();
  for (let i = 0; i < 40; i += 1) {
    const last = connections[connections.length - 1];
    last.onFail({ kind: 'server_unreachable' });
    last.onFail({ kind: 'server_unreachable' });
    player.update({ soundOn: i % 2 === 0 });
    await run(3);
  }
  // two minutes: 1, 2, 5, 10, 20 s, then every 30 to 60 s, and the other stream once a minute
  expect(connections.length).toBeGreaterThanOrEqual(7);
  expect(connections.length).toBeLessThanOrEqual(10);
  expect(tiles[0].open().length).toBeLessThanOrEqual(1);
});

test('low streams all fail: only a few tiles take the main stream, then all return', async () => {
  const wall = Array.from({ length: 12 }, () => tile());
  wall.forEach(({ connections }) => connections[0].onFrame());
  wall.forEach(({ upstream }) => { upstream.low = 'down'; });
  await jest.advanceTimersByTimeAsync(20000);
  const onMain = wall.filter(({ open }) => open().includes('cam'));
  expect(onMain).toHaveLength(MAX_MAIN_FALLBACKS);
  onMain.forEach(({ connections }) => connections[connections.length - 1].onFrame());
  expect(onMain[0].state()).toMatchObject({ profile: 'high', degraded: 'usingMain' });
  wall.forEach(({ upstream }) => { upstream.low = 'up'; });
  for (let i = 0; i < 20; i += 1) await onMain[0].run(1, { frames: true });
  expect(onMain[0].open()).toContain('cam__low');
  onMain[0].connections[onMain[0].connections.length - 1].onFrame();
  expect(onMain[0].open()).toEqual(['cam__low']);
  expect(onMain[0].state()).toMatchObject({ profile: 'low', degraded: null });
});

test('another way to play the same stream is not a failure', () => {
  const { connections, state } = tile();
  connections[0].onFail({ kind: 'codec_unsupported', reroute: true });
  expect(connections).toHaveLength(2);
  expect(state().failure).toBeNull();
});

test('a wall does not queue behind tiles that only wait for their first picture', () => {
  const wall = Array.from({ length: 20 }, () => tile());
  const asked = () => wall.filter(({ connections }) => connections.length).length;
  expect(asked()).toBe(16);
  wall.slice(0, 4).forEach(({ connections }) => connections[0].onPhase('media'));
  expect(asked()).toBe(20);
});

test('back after a long focus: reconnecting, not failed', async () => {
  const { player, connections, run, state } = tile();
  connections[0].onFrame();
  player.update({ isActive: false });
  await run(120);
  const resumedAt = Date.now();
  player.update({ isActive: true });
  await run(3);
  expect(state()).toMatchObject({ state: 'reconnecting', hasPicture: true, waitingSince: resumedAt });
  await run(18);
  expect(state().state).toBe('unavailable');
});
