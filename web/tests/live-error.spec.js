import { classifyGo2rtcError, classifyMseError, describeLiveError, isMseBrowserFailure, liveRetryDelay, shouldAutoRetry } from '../js/utils/live-error.js';

describe('classifyGo2rtcError', () => {
  // Bodies seen from go2rtc on production
  test.each([
    ['streams: wrong response on SETUP', 'camera_busy'],
    ['streams: dial tcp 172.16.4.115:554: i/o timeout', 'camera_unreachable'],
    ['streams: read tcp 172.17.0.2:41234->172.16.3.129:554: i/o timeout', 'camera_no_video'],
    ['streams: write tcp 172.17.0.2:60336->172.16.3.206:554: write: connection reset by peer', 'camera_dropped'],
    ['streams: write tcp 172.17.0.2:58976->172.16.3.127:554: write: broken pipe', 'camera_dropped'],
    ['streams: exec: timeout', 'conversion_failed'],
    ['streams: exec/rtsp\n[in#0] method DESCRIBE failed: 404 (Not Found)', 'conversion_failed'],
    ['streams: codecs not matched: video:H265 => video:VP8, video:H264', 'codec_unsupported'],
    ['unable to populate media section, RTPSender created with no codecs', 'codec_unsupported'],
    ['streams: wrong response on DESCRIBE: 401 Unauthorized', 'auth_failed'],
    ['streams: wrong response on DESCRIBE: 404 Not Found', 'path_not_found'],
    ['streams: dial tcp 172.16.3.50:554: connect: connection refused', 'camera_refused'],
    ['streams: dial tcp 172.16.3.50:554: connect: no route to host', 'camera_unreachable'],
  ])('%s -> %s', (body, kind) => {
    expect(classifyGo2rtcError(body).kind).toBe(kind);
  });

  test('keeps the camera address and the first line of the reply', () => {
    const failure = classifyGo2rtcError('streams: dial tcp 172.16.4.115:554: i/o timeout');
    expect(failure.address).toBe('172.16.4.115:554');
    expect(failure.detail).toBe('dial tcp 172.16.4.115:554: i/o timeout');
    expect(classifyGo2rtcError('streams: read tcp 172.17.0.2:41234->172.16.3.129:554: i/o timeout').address)
      .toBe('172.16.3.129:554');
  });

  test('an unknown stream name (404 with no camera reply) means the stream is missing', () => {
    expect(classifyGo2rtcError('', 404).kind).toBe('stream_missing');
    expect(classifyGo2rtcError('something new').kind).toBe('unknown');
  });
});

describe('describeLiveError', () => {
  const t = (key, params = {}) => `${key}|${params.address || ''}`;

  test('fills in the camera address and says whether to keep retrying', () => {
    const described = describeLiveError(t, { kind: 'camera_unreachable', address: '172.16.4.115:554', detail: 'x' });
    expect(described.message).toBe('live.error.cameraUnreachable|172.16.4.115:554');
    expect(described.retryable).toBe(true);
    expect(describeLiveError(t, { kind: 'auth_failed' }).retryable).toBe(false);
  });

  test('falls back to a generic message for unknown kinds', () => {
    expect(describeLiveError(t, { kind: 'nope' }).kind).toBe('unknown');
  });
});

test('reconnect delays grow, then stay at 30 s', () => {
  expect([0, 1, 2, 10].map(liveRetryDelay)).toEqual([60000, 120000, 120000, 120000]);
});

test('port numbers are not mistaken for RTSP status codes', () => {
  expect(classifyGo2rtcError('streams: dial tcp 172.16.3.9:554: i/o timeout').kind).toBe('camera_unreachable');
  expect(classifyGo2rtcError('streams: dial tcp 172.16.3.9:443: connect: connection refused').kind).toBe('camera_refused');
  expect(classifyGo2rtcError('streams: wrong response on DESCRIBE: 503 Service Unavailable').kind).toBe('camera_busy');
  expect(classifyGo2rtcError('method DESCRIBE failed: 451 (Parameter Not Understood)').kind).toBe('bad_request');
});

test('MSE failures: browser limits switch to conversion, camera problems are reported', () => {
  expect(isMseBrowserFailure('This browser cannot play video/mp4; codecs="hvc1.1.6.L153.B0"')).toBe(true);
  expect(isMseBrowserFailure('No video received over MSE')).toBe(true);
  expect(isMseBrowserFailure('streams: wrong response on SETUP')).toBe(false);
  expect(classifyMseError('streams: wrong response on SETUP').kind).toBe('camera_busy');
  expect(classifyMseError('The video server closed the stream').kind).toBe('connection_lost');
});

describe('with the camera status from go2rtc', () => {
  test.each([
    ['streams: wrong response on DESCRIBE: 404 Not Found', 'path_not_found'],
    ['streams: wrong response on DESCRIBE: 401 Unauthorized', 'auth_failed'],
    ['streams: wrong response on DESCRIBE: 403 Forbidden', 'forbidden'],
    ['streams: wrong response on SETUP: 500 Internal Server Error', 'camera_busy'],
    ['streams: wrong response on SETUP: 453 Not Enough Bandwidth', 'camera_busy'],
    ['streams: wrong response on DESCRIBE: 503 Service Unavailable', 'camera_busy'],
    ['streams: wrong response on SETUP: 461 Unsupported Transport', 'bad_request'],
    ['streams: user/pass not provided', 'auth_failed'],
    ['streams: wrong response on DESCRIBE', 'request_rejected'],
  ])('%s -> %s', (body, kind) => {
    expect(classifyGo2rtcError(body).kind).toBe(kind);
  });

  test('a failed conversion reports ffmpeg\'s reason', () => {
    const failure = classifyGo2rtcError('streams: exec/rtsp\n[in#0 @ 0x5d] method DESCRIBE failed: 404 (Not Found)\n[in#0 @ 0x5d] Error opening input: Server returned 404 Not Found');
    expect(failure.kind).toBe('conversion_failed');
    expect(failure.detail).toBe('exec/rtsp: Error opening input: Server returned 404 Not Found');
  });
});

test('a camera that never played stops reconnecting, one that played keeps on', () => {
  expect([0, 1, 2, 3, 9].map((n) => shouldAutoRetry(n, false))).toEqual([true, true, true, false, false]);
  expect([0, 3, 9].map((n) => shouldAutoRetry(n, true))).toEqual([true, true, true]);
});
