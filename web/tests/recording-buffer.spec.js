import { recordingStalled, shouldSeekWaitingClip } from '../js/utils/recording-buffer.js';

test.each([2, 4, 8])('a ready clip can start one clock tick late at %ix', (speed) => {
  const video = { currentTime: 0, readyState: 3 };
  const target = speed * 0.25;
  expect(shouldSeekWaitingClip(video, target, { playing: true, speed })).toBe(false);
  expect(shouldSeekWaitingClip(video, speed, { playing: true, speed })).toBe(true);
  expect(shouldSeekWaitingClip(video, target, { playing: false, speed })).toBe(true);
  video.readyState = 1;
  expect(shouldSeekWaitingClip(video, target, { playing: true, speed })).toBe(true);
});

test('a request without media events times out even with a frozen playback clock', () => {
  const clip = {};
  const video = { readyState: 0, buffered: { length: 0 } };
  expect(recordingStalled(clip, video, 0)).toBe(false);
  expect(recordingStalled(clip, video, 5999)).toBe(false);
  expect(recordingStalled(clip, video, 6000)).toBe(true);
  expect(recordingStalled({}, video, 6000)).toBe(false);
});

test('buffer progress or a readiness change gives a slow load more time', () => {
  const clip = {};
  let end = 1;
  const video = { readyState: 1, buffered: { length: 1, end: () => end } };
  expect(recordingStalled(clip, video, 0)).toBe(false);
  end = 3;
  expect(recordingStalled(clip, video, 5000)).toBe(false);
  video.readyState = 2;
  expect(recordingStalled(clip, video, 10000)).toBe(false);
  expect(recordingStalled(clip, video, 16000)).toBe(true);
});
