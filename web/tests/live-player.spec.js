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
  const video = { count: 0, dropped: 0, videoWidth: 640, videoHeight: 360, readyState: 4, dataset: {}, play: jest.fn(() => Promise.resolve()) };
  video.getVideoPlaybackQuality = () => ({ totalVideoFrames: video.count, droppedVideoFrames: video.dropped });
  return video;
}

function setUp(wish = {}, { pc = null, prepare = () => {} } = {}) {
  const upstream = { high: 'up', low: 'up' };
  const connections = [];
  const videos = [fakeVideo(), fakeVideo()];
  videos.forEach(prepare);
  const still = { dataset: {}, getContext: () => ({ drawImage() {} }) };
  const states = [];
  const player = createLivePlayer({
    videos,
    still,
    getUpstream: (profile) => upstream[profile],
    registerAgain: jest.fn(),
    onChange: (state) => states.push(state),
    openConnection: (options) => {
      const connection = { ...options, pc, transport: 'webrtc', isOpen: true, close() { connection.isOpen = false; } };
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
const tile = (wish, options) => {
  const made = setUp(wish, options);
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
  const { player, connections, run, state } = tile();
  connections[0].onFrame();
  player.update({ isPaused: true });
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

describe('proof of fresh pictures', () => {
  // A connection whose decoder reports what the test says
  const receiver = () => {
    const pc = { decoded: null, iceConnectionState: 'connected' };
    pc.getStats = async () => new Map(pc.decoded === null ? []
      : [['v', { type: 'inbound-rtp', kind: 'video', framesDecoded: pc.decoded }]]);
    return pc;
  };
  const noCounters = (video) => { delete video.getVideoPlaybackQuality; };
  const withCallbacks = (video) => {
    let nextId = 1;
    video.callbacks = new Map();
    video.requestVideoFrameCallback = (callback) => { nextId += 1; video.callbacks.set(nextId, callback); return nextId; };
    video.cancelVideoFrameCallback = (id) => video.callbacks.delete(id);
    video.present = () => { const due = [...video.callbacks.values()]; video.callbacks.clear(); due.forEach((callback) => callback()); };
  };

  test('frames that are all dropped are a stopped picture, retried within bounds', async () => {
    const { connections, videos, run, state } = tile({ canSwitch: false });
    connections[0].onFrame();
    const seen = [];
    for (let i = 0; i < 25; i += 1) {
      videos.forEach((video) => { video.count += 5; video.dropped += 5; });
      await run(1);
      seen.push(state().state);
    }
    expect(seen).toContain('stalled');
    expect(seen[seen.length - 1]).not.toBe('streaming');
    expect(connections).toHaveLength(2);
  });
  test('some dropped frames are no problem', async () => {
    const { connections, videos, run, state } = tile();
    connections[0].onFrame();
    for (let i = 0; i < 30; i += 1) {
      videos[0].count += 5;
      videos[0].dropped += 4;
      await run(1);
    }
    expect(state().state).toBe('streaming');
    expect(connections).toHaveLength(1);
  });
  test('without any evidence: not called fresh, and no retry storm', async () => {
    const { connections, run, state } = tile({}, { pc: receiver(), prepare: noCounters });
    connections[0].onFrame();
    const firstPictureAt = Date.now();
    await run(25);
    expect(state()).toMatchObject({ state: 'unverified', lastFrameAt: firstPictureAt });
    await run(300);
    expect(connections).toHaveLength(1);
  });
  test('evidence that comes back is trusted again', async () => {
    const pc = receiver();
    const { connections, run, state } = tile({}, { pc, prepare: noCounters });
    connections[0].onFrame();
    await run(10);
    for (let i = 1; i < 4; i += 1) { pc.decoded = i * 10; await run(1); }
    expect(state().state).toBe('streaming');
    await run(4);
    expect(state().state).toBe('stalled');
  });
  test('a lost connection without evidence is a stall', async () => {
    const pc = receiver();
    const { connections, run } = tile({}, { pc, prepare: noCounters });
    connections[0].onFrame();
    pc.iceConnectionState = 'disconnected';
    await run(15);
    expect(connections).toHaveLength(2);
  });
  test('decoded frames of the connection where the element counts none (Firefox)', async () => {
    const pc = receiver();
    pc.decoded = 1;
    const { connections, run, state } = tile({}, { pc });
    connections[0].onFrame();
    for (let i = 0; i < 20; i += 1) { pc.decoded += 5; await run(1); }
    expect(state().state).toBe('streaming');
    await run(5);
    expect(state().state).toBe('stalled');
  });
  test('presented frames count where the browser reports them, also at a low rate', async () => {
    const { connections, videos, run, state } = tile({}, { prepare: withCallbacks });
    connections[0].onFrame();
    for (let i = 0; i < 20; i += 1) {
      if (i % 2) videos[0].present();
      await run(1);
      expect(state().state).toBe('streaming');
    }
    await run(5);
    expect(state().state).toBe('stalled');
  });
  test('counters that start again are no stall, and old ones no new picture', async () => {
    const { player, connections, videos, run, state } = tile();
    videos[0].count = 500;
    videos[0].dropped = 20;
    connections[0].onFrame();
    await run(4);
    expect(state().state).toBe('stalled');
    videos[0].count = 3;
    videos[0].dropped = 0;
    await run(1);
    expect(state().state).toBe('streaming');
    player.update({ profile: 'high' });
    videos[1].count = 900;
    connections[1].onFrame();
    await run(4);
    expect(state().state).toBe('stalled');
  });
  test('frame callbacks end with the stream', async () => {
    const { player, connections, videos } = tile({}, { prepare: withCallbacks });
    connections[0].onFrame();
    expect(videos[0].callbacks.size).toBe(1);
    player.update({ profile: 'high' });
    connections[1].onFrame();
    expect(videos.map((video) => video.callbacks.size)).toEqual([0, 1]);
    player.update({ isActive: false });
    expect(videos.map((video) => video.callbacks.size)).toEqual([0, 0]);
  });
});

describe('paused by the operator', () => {
  const paused = (wish) => {
    const made = tile(wish);
    made.connections[0].onFrame();
    made.player.update({ isPaused: true });
    return made;
  };
  test('a failure keeps the picture and waits for the operator', async () => {
    const { player, connections, still, run, state, open } = paused();
    connections[0].onFail({ kind: 'connection_lost' });
    expect(state()).toMatchObject({ state: 'inactive', reason: 'health.reason.paused', retryAt: 0, hasPicture: true });
    expect(still.dataset.shown).toBe('true');
    await run(120);
    player.revalidate();
    await run(5);
    expect(connections).toHaveLength(1);
    player.update({ isPaused: false, soundOn: true });
    expect(open()).toEqual(['cam__low']);
    connections[1].onFrame();
    expect(state().state).toBe('streaming');
    expect(player.video.muted).toBe(false);
    await run(30, { frames: true });
    expect(connections).toHaveLength(2);
  });
  test('pausing cancels a retry that waits', async () => {
    const { player, connections, run, state } = tile();
    connections[0].onFail({ kind: 'connection_lost' });
    player.update({ isPaused: true });
    expect(state()).toMatchObject({ state: 'inactive', retryAt: 0 });
    await run(120);
    expect(connections).toHaveLength(1);
    player.update({ isPaused: false });
    expect(connections).toHaveLength(2);
  });
  test('pausing cancels a change of stream', async () => {
    const { player, connections, run, state, open } = tile();
    connections[0].onFrame();
    player.update({ profile: 'high' });
    player.update({ isPaused: true });
    expect(open()).toEqual(['cam__low']);
    connections[1].onFrame();
    await run(30);
    expect(state()).toMatchObject({ state: 'inactive', profile: 'low' });
    expect(connections).toHaveLength(2);
    player.update({ isPaused: false });
    expect(open()).toEqual(['cam__low', 'cam']);
  });
  test('the camera, network or page coming back restarts nothing', async () => {
    const { player, connections, videos, upstream, run } = paused();
    upstream.high = upstream.low = 'down';
    await run(30);
    connections[0].onFail({ kind: 'connection_lost' });
    upstream.high = upstream.low = 'up';
    await run(30);
    player.revalidate();
    player.retry();
    await run(30);
    expect(connections).toHaveLength(1);
    expect(videos[0].play).not.toHaveBeenCalled();
  });
  test('resuming finds out quickly that the connection died', async () => {
    const { player, connections, run } = paused();
    await run(120);
    player.update({ isPaused: false });
    await run(6);
    expect(connections).toHaveLength(2);
  });
  test('privacy clears the paused picture', () => {
    const { player, connections, still, state } = paused();
    connections[0].onFail({ kind: 'connection_lost' });
    player.update({ isActive: false, keepPicture: false });
    expect(still.dataset.shown).toBe('false');
    expect(state().hasPicture).toBe(false);
  });
});

describe('main streams used as a fallback', () => {
  const openMains = (wall) => wall.filter(({ open }) => open().includes('cam')).length;
  // Eight tiles, four of them on main because low failed
  const fallenBack = async (deliverFrame = true) => {
    const wall = Array.from({ length: 8 }, () => tile());
    wall.forEach(({ connections, upstream }) => {
      upstream.low = 'down';
      connections[0].onFail({ kind: 'connection_lost' });
    });
    for (let i = 0; i < 7; i += 1) await jest.advanceTimersByTimeAsync(1000);
    const onMain = wall.filter(({ open }) => open().includes('cam'));
    expect(onMain).toHaveLength(MAX_MAIN_FALLBACKS);
    if (deliverFrame) onMain.forEach(({ connections }) => connections[connections.length - 1].onFrame());
    return { wall, onMain };
  };
  const last = ({ connections }) => connections[connections.length - 1];
  const step = async (wall, seconds) => {
    let most = 0;
    for (let i = 0; i < seconds; i += 1) {
      wall.forEach(({ videos }) => videos.forEach((video) => { video.count += 5; }));
      await jest.advanceTimersByTimeAsync(1000);
      most = Math.max(most, openMains(wall));
    }
    return most;
  };

  test('pausing pending mains frees their places for the waiting tiles', async () => {
    const { wall, onMain } = await fallenBack(false);
    onMain.forEach(({ player }) => player.update({ isPaused: true }));
    expect(openMains(wall)).toBe(0);
    await step(wall, 2);
    expect(openMains(wall)).toBe(MAX_MAIN_FALLBACKS);
    expect(openMains(onMain)).toBe(0);
    onMain.forEach(({ player }) => player.update({ isPaused: false }));
    expect(await step(wall, 10)).toBe(MAX_MAIN_FALLBACKS);
  });
  test('never more than the limit while low is loading', async () => {
    const { wall, onMain } = await fallenBack();
    wall.forEach(({ upstream }) => { upstream.low = 'up'; });
    expect(await step(wall, 40)).toBe(MAX_MAIN_FALLBACKS);
    expect(onMain.every(({ open }) => open().includes('cam__low') && open().includes('cam'))).toBe(true);
  });
  test('a failed return keeps the main stream and its place', async () => {
    const { wall, onMain } = await fallenBack();
    wall.forEach(({ upstream }) => { upstream.low = 'up'; });
    await step(wall, 17);
    onMain.forEach((one) => last(one).onFail({ kind: 'connection_lost' }));
    expect(await step(wall, 5)).toBe(MAX_MAIN_FALLBACKS);
    expect(onMain.every(({ open }) => open().includes('cam'))).toBe(true);
    // A low stream that keeps failing
    for (let i = 0; i < 30; i += 1) {
      onMain.forEach((one) => { if (last(one).source === 'cam__low' && last(one).isOpen) last(one).onFail({ kind: 'connection_lost' }); });
      expect(await step(wall, 5)).toBeLessThanOrEqual(MAX_MAIN_FALLBACKS);
      expect(onMain.every(({ open }) => open().includes('cam'))).toBe(true);
    }
  });
  test('each place is free again once the main stream closed', async () => {
    const { wall, onMain } = await fallenBack();
    onMain[0].player.update({ isActive: false });
    onMain[1].player.destroy();
    onMain[2].upstream.low = 'up';
    await step(wall, 17);
    expect(openMains(wall)).toBe(MAX_MAIN_FALLBACKS);
    last(onMain[2]).onFrame();
    expect(onMain[2].open()).toEqual(['cam__low']);
    await step(wall, 40);
    expect(openMains(wall)).toBe(MAX_MAIN_FALLBACKS);
    expect(onMain[3].open()).toContain('cam');
  });
  test('main chosen by the operator takes no place', async () => {
    const { wall, onMain } = await fallenBack();
    onMain[0].player.update({ profile: 'high', canSwitch: false });
    await step(wall, 40);
    expect(onMain[0].open()).toEqual(['cam']);
    expect(openMains(wall)).toBe(MAX_MAIN_FALLBACKS + 1);
  });
});
