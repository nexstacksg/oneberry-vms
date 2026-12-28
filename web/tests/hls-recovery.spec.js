import { createHlsRecovery } from '../js/utils/hls-recovery.js';

global.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
global.window = {
  addEventListener() {},
  removeEventListener() {},
  ...Object.fromEntries(['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
    .map((name) => [name, (...args) => global[name](...args)])),
};

function setUp() {
  const video = { count: 0, paused: false, ended: false };
  video.getVideoPlaybackQuality = () => ({ totalVideoFrames: video.count, droppedVideoFrames: 0 });
  let state;
  const starts = [];
  const recovery = createHlsRecovery({
    onChange: (next) => { state = next; },
    restart: () => { starts.push(Date.now()); recovery.opening(video); },
  });
  const run = async (seconds, { frames = false } = {}) => {
    for (let i = 0; i < seconds; i += 1) {
      if (frames) video.count += 5;
      await jest.advanceTimersByTimeAsync(1000);
    }
  };
  recovery.opening(video);
  return { video, recovery, starts, run, state: () => state };
}

let tile;
beforeEach(() => {
  jest.useFakeTimers();
  document.hidden = false;
  tile = setUp();
});
afterEach(() => {
  tile.recovery.destroy();
  expect(jest.getTimerCount()).toBe(0);
  jest.useRealTimers();
});

test('a playlist is no picture: it only streams once frames arrive', async () => {
  await tile.run(5);
  expect(tile.state()).toMatchObject({ state: 'connecting', hasPicture: false });
  await tile.run(1, { frames: true });
  expect(tile.state()).toMatchObject({ state: 'streaming', hasPicture: true });
});

test('a silent stall starts a new player, each time after a longer wait', async () => {
  await tile.run(3, { frames: true });
  await tile.run(4);
  expect(tile.state().state).toBe('stalled');
  expect(tile.starts).toHaveLength(0);
  await tile.run(6);
  expect(tile.starts).toHaveLength(1);
  expect(tile.state()).toMatchObject({ state: 'reconnecting', hasPicture: true });
  await tile.run(600);
  // About one a minute, never a storm
  expect(tile.starts.length).toBeLessThan(18);
  expect(tile.starts.length).toBeGreaterThan(5);
  await tile.run(2, { frames: true });
  expect(tile.state().state).toBe('streaming');
});

test('a player that gave up is started once by itself', async () => {
  tile.recovery.failed();
  expect(tile.state()).toMatchObject({ state: 'unavailable' });
  expect(tile.state().retryAt).toBeGreaterThan(Date.now());
  await tile.run(3, { frames: true });
  expect(tile.starts).toHaveLength(1);
  expect(tile.state().state).toBe('streaming');
  await tile.run(20, { frames: true });
  expect(tile.starts).toHaveLength(1);
});

test('what this browser cannot play is not tried again', async () => {
  tile.recovery.failed({ retryable: false });
  await tile.run(120);
  expect(tile.starts).toHaveLength(0);
  expect(tile.state()).toMatchObject({ state: 'unavailable', retryAt: 0 });
});

test('hidden or paused: no pictures are due and nothing starts', async () => {
  await tile.run(3, { frames: true });
  document.hidden = true;
  await tile.run(60);
  document.hidden = false;
  await tile.run(1);
  expect(tile.state().state).toBe('streaming');
  tile.video.paused = true;
  await tile.run(60);
  expect(tile.state()).toMatchObject({ state: 'inactive', reason: 'health.reason.paused' });
  expect(tile.starts).toHaveLength(0);
  // Playlists that end leave the video paused as well: that one has to come back
  Object.assign(tile.video, { ended: true });
  await tile.run(15);
  expect(tile.starts).toHaveLength(1);
});

test('no proof of a stall is no reason to start again', async () => {
  delete tile.video.getVideoPlaybackQuality;
  await tile.run(120);
  expect(tile.starts).toHaveLength(0);
  expect(tile.state().state).not.toBe('streaming');
});

test('closed: nothing starts any more, and a private picture is forgotten', async () => {
  await tile.run(3, { frames: true });
  tile.recovery.failed();
  tile.recovery.close({ forget: true });
  await tile.run(60);
  expect(tile.starts).toHaveLength(0);
  expect(tile.state()).toMatchObject({ state: 'inactive', hasPicture: false, lastFrameAt: 0 });
});
