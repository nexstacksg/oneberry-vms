import { decodedFrameCount } from '../js/utils/live-progress.js';

const statsOf = (...entries) => ({ getStats: async () => new Map(entries.map((entry, i) => [String(i), entry])) });

describe('decodedFrameCount', () => {
  test('a WebRTC tile is counted from the connection, not the element', async () => {
    // Firefox: the element reports 0 frames for a MediaStream while it plays
    const video = { getVideoPlaybackQuality: () => ({ totalVideoFrames: 0 }) };
    const pc = statsOf(
      { type: 'inbound-rtp', kind: 'audio', packetsReceived: 10 },
      { type: 'inbound-rtp', kind: 'video', framesDecoded: 1234 },
      { type: 'candidate-pair' },
    );
    expect(await decodedFrameCount(video, pc)).toBe(1234);
  });

  test('older stats name the kind mediaType', async () => {
    expect(await decodedFrameCount({}, statsOf({ type: 'inbound-rtp', mediaType: 'video', framesDecoded: 7 }))).toBe(7);
  });

  test('unknown while the connection has no video stats, or they fail', async () => {
    const video = { getVideoPlaybackQuality: () => ({ totalVideoFrames: 0 }) };
    expect(await decodedFrameCount(video, statsOf({ type: 'candidate-pair' }))).toBeNull();
    expect(await decodedFrameCount(video, { getStats: async () => { throw new Error('closed'); } })).toBeNull();
  });

  test('an MSE tile is counted from the element', async () => {
    expect(await decodedFrameCount({ getVideoPlaybackQuality: () => ({ totalVideoFrames: 42 }) }, null)).toBe(42);
    expect(await decodedFrameCount({}, null)).toBeNull();
  });
});
