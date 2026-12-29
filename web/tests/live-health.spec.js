import {
  cameraHealth, cameraKind, liveHealth, profileHealth, recordingHealth, nextProblemAt, tileProblems,
} from '../js/utils/live-health.js';

const NOW = 1000000;
const up = { status: 'up', last_frame_at: NOW - 1 };
const down = { status: 'down', last_frame_at: NOW - 300, failure: 'interrupted' };
const row = (changes = {}) => ({
  server_time: NOW, profiles: { main: up, secondary: up }, recording_state: 'recording', last_write_at: NOW - 1, ...changes,
});

test('an event writer that failed to open alerts even before the first write', () => {
  const event = row({ recording_state: 'disabled', recording_armed: true, last_write_at: 0,
    recording_expected_since: NOW, detection_start_failed: true });
  const recording = recordingHealth(event);
  expect(recording).toMatchObject({ state: 'stalled', tone: 'danger', reason: 'health.reason.detectionStartFailed' });
  expect(recordingHealth({ ...event, detection_start_failed: false, recording_state: 'recording', last_write_at: NOW }).state).toBe('writing');
});

describe('camera signal', () => {
  test('online while pictures arrive', () => {
    expect(cameraHealth(row())).toEqual({ state: 'online', tone: 'success' });
  });
  test('one failed profile is not a lost camera', () => {
    expect(cameraHealth(row({ profiles: { main: up, secondary: down } })))
      .toMatchObject({ state: 'online', tone: 'warning', failedProfile: 'low' });
    expect(cameraHealth(row({ profiles: { main: down, secondary: up } })))
      .toMatchObject({ state: 'online', tone: 'warning', failedProfile: 'main' });
  });
  test('interrupted first, offline when it lasts', () => {
    const lost = (seconds) => row({ profiles: { main: { status: 'down', last_frame_at: NOW - seconds, failure: 'interrupted' } } });
    expect(cameraHealth(lost(10))).toMatchObject({ state: 'interrupted', tone: 'warning' });
    expect(cameraHealth(lost(60))).toMatchObject({ state: 'offline', tone: 'danger', reason: 'streamHealth.failure.interrupted' });
  });
  test('a connected but silent profile is not healthy', () => {
    expect(profileHealth({ status: 'up', last_frame_at: NOW - 60 }, NOW)).toBe('down');
  });
  test('old, missing or intentional states never look like an outage', () => {
    expect(cameraHealth(row(), { ageMs: 60000 }).state).toBe('unknown');
    expect(cameraHealth(null).state).toBe('unknown');
    expect(cameraHealth(null, { enabled: false })).toMatchObject({ state: 'disabled', tone: 'neutral' });
    expect(cameraHealth(row({ profiles: { main: down } }), { privacy: true })).toMatchObject({ state: 'disabled', tone: 'neutral' });
  });
});

describe('camera signal and what this workstation sees', () => {
  const lost = (seconds) => row({ profiles: { main: { status: 'down', last_frame_at: NOW - seconds, failure: 'interrupted' } } });
  test('a moving picture outweighs a status that is not up to date yet', () => {
    [10, 60].forEach((seconds) => {
      expect(cameraHealth(lost(seconds), { live: { state: 'streaming' } })).toEqual({ state: 'online', tone: 'success' });
    });
    expect(cameraHealth(null, { live: { state: 'streaming' } }).state).toBe('online');
  });
  test('anything less than a moving picture does not', () => {
    ['unverified', 'stalled', 'reconnecting', 'unavailable', 'inactive'].forEach((state) => {
      expect(cameraHealth(lost(60), { live: { state } }).state).toBe('offline');
    });
  });
  test('one failed stream stays visible while the other one plays', () => {
    expect(cameraHealth(row({ profiles: { main: down, secondary: up } }), { live: { state: 'streaming' } }))
      .toMatchObject({ state: 'online', failedProfile: 'main' });
  });
  test('privacy and a camera that is off stay what they are', () => {
    expect(cameraHealth(row(), { privacy: true, live: { state: 'streaming' } }).state).toBe('disabled');
    expect(cameraHealth(row(), { enabled: false, live: { state: 'streaming' } }).state).toBe('disabled');
  });
  test('the dot of the camera list follows the same signal', () => {
    expect(cameraKind(cameraHealth(row()))).toBe('online');
    expect(cameraKind(cameraHealth(row({ profiles: { main: up, secondary: down } })))).toBe('warning');
    expect(cameraKind(cameraHealth(lost(10)))).toBe('warning');
    expect(cameraKind(cameraHealth(lost(60)))).toBe('offline');
    expect(cameraKind(cameraHealth(row(), { ageMs: 60000 }))).toBe('unknown');
    expect(cameraKind(cameraHealth(row(), { enabled: false }))).toBe('disabled');
  });
});

describe('recording signal', () => {
  test('writing needs a recent write, not a setting', () => {
    expect(recordingHealth(row()).state).toBe('writing');
    expect(recordingHealth(row({ last_write_at: NOW - 60 }))).toMatchObject({ state: 'stalled', tone: 'danger' });
    expect(recordingHealth(row({ last_write_at: 0 }))).toMatchObject({ state: 'stalled' });
  });
  test('a full disk is a failure with its reason, over a healthy camera', () => {
    const full = row({ recording_state: 'paused', recording_pause_reason: 'disk_full' });
    expect(recordingHealth(full)).toMatchObject({ tone: 'danger', reason: 'recording.paused.disk_full.hint' });
    expect(cameraHealth(full).tone).toBe('success');
  });
  const waiting = (changes) => recordingHealth(row({ recording_state: 'waiting', ...changes }));
  test('waiting becomes a failure 30 seconds after footage was due', () => {
    expect(waiting({ last_write_at: 0, recording_expected_since: NOW - 30 }).tone).toBe('warning');
    expect(waiting({ last_write_at: 0, recording_expected_since: NOW - 31 })).toMatchObject({ state: 'stalled', tone: 'danger' });
  });
  test('a new schedule gets its own grace period, whatever was saved before', () => {
    expect(waiting({ last_write_at: NOW - 40000, recording_expected_since: NOW - 10 }).tone).toBe('warning');
    expect(waiting({ last_write_at: NOW - 40000, recording_expected_since: NOW - 31 }).tone).toBe('danger');
  });
  test('saved in this interval, then no more: counted from the last write', () => {
    expect(waiting({ last_write_at: NOW - 10, recording_expected_since: NOW - 4000 }).tone).toBe('warning');
    expect(waiting({ last_write_at: NOW - 31, recording_expected_since: NOW - 4000 }).tone).toBe('danger');
  });
  test('an older recorder does not say when footage was due: no alarm from old footage', () => {
    expect(waiting({ last_write_at: NOW - 40000 }).tone).toBe('warning');
    expect(waiting({ last_write_at: 0 }).tone).toBe('warning');
  });
  test('the first write clears the failure, and a stall starts after 12 seconds', () => {
    const due = { recording_expected_since: NOW - 4000 };
    expect(recordingHealth(row({ ...due, last_write_at: NOW })).tone).toBe('success');
    expect(recordingHealth(row({ ...due, last_write_at: NOW - 12 })).tone).toBe('success');
    expect(recordingHealth(row({ ...due, last_write_at: NOW - 13 })).tone).toBe('danger');
  });
  test('an event that is not saved fails although continuous recording is off', () => {
    ['disabled', 'outside_schedule'].forEach((recording_state) => {
      const event = (seconds) => recordingHealth(row({ recording_state, recording_armed: true, last_write_at: 0, recording_expected_since: seconds && NOW - seconds }));
      expect(event(0)).toMatchObject({ state: 'armed', tone: 'info' });
      expect(event(20).tone).toBe('info');
      expect(event(31)).toMatchObject({ state: 'stalled', tone: 'danger' });
    });
  });
  test('a failed stream is only blamed when it is the recorded one', () => {
    const cause = (recording_profile, profiles) => {
      const status = row({ recording_state: 'waiting', recording_expected_since: NOW - 60, last_write_at: 0, recording_profile, profiles });
      return recordingHealth(status, { camera: cameraHealth(status) }).reason;
    };
    const mainLost = { main: down, secondary: up };
    const lowLost = { main: up, secondary: down };
    expect(cause('main', mainLost)).toBe('health.reason.mainFailed');
    expect(cause('main', lowLost)).toBe('recording.state.waiting.hint');
    expect(cause('secondary', lowLost)).toBe('health.reason.lowFailed');
    expect(cause('secondary', mainLost)).toBe('recording.state.waiting.hint');
    expect(cause(undefined, mainLost)).toBe('recording.state.waiting.hint');
    expect(cause(undefined, { main: down, secondary: down })).toBe('health.reason.cameraGone');
  });
  test('an open gap is a failure', () => {
    expect(recordingHealth(row({ recording_state: 'waiting', gap_started_at: NOW - 90 })).tone).toBe('danger');
  });
  test('intentional states', () => {
    expect(recordingHealth(row({ recording_state: 'disabled' }))).toMatchObject({ state: 'disabled', tone: 'neutral' });
    expect(recordingHealth(row({ recording_state: 'outside_schedule' }))).toMatchObject({ state: 'outside_schedule', tone: 'neutral' });
    expect(recordingHealth(row({ recording_state: 'disabled', recording_armed: true }))).toMatchObject({ state: 'armed', tone: 'info' });
  });
  test('unknown without fresh data', () => {
    expect(recordingHealth(row(), { ageMs: 60000 }).state).toBe('unknown');
    expect(recordingHealth({ server_time: NOW, profiles: {} }).state).toBe('unknown');
  });
});

describe('live signal', () => {
  test('follows the player', () => {
    expect(liveHealth(null)).toEqual({ state: 'inactive', tone: 'neutral' });
    expect(liveHealth({ state: 'streaming' }).tone).toBe('success');
    expect(liveHealth({ state: 'stalled' }).tone).toBe('warning');
    expect(liveHealth({ state: 'unavailable', reason: 'live.error.unknown' })).toMatchObject({ tone: 'danger', reason: 'live.error.unknown' });
    expect(liveHealth({ state: 'streaming', degraded: 'usingMain' })).toMatchObject({ tone: 'success', reason: 'health.reason.usingMain' });
  });
});

describe('what an operator has to know', () => {
  const NOW = 1000000;
  const fine = { camera: { state: 'online', tone: 'success' }, recording: { state: 'writing', tone: 'success' } };
  const kinds = (signals, player) => tileProblems({ ...fine, ...signals }, player, NOW).map(({ kind, tone }) => `${kind} ${tone}`);
  const waiting = (ms, state = 'reconnecting') => ({ state, hasPicture: true, waitingSince: NOW - ms });

  test('nothing for a healthy camera, whatever stream it plays by choice', () => {
    expect(kinds({}, { state: 'streaming', profile: 'high', degraded: null })).toEqual([]);
    expect(kinds({}, { state: 'streaming', profile: 'low', degraded: null })).toEqual([]);
    expect(kinds({}, { state: 'inactive' })).toEqual([]);
    expect(kinds({}, null)).toEqual([]);
  });
  test('low instead of main is reduced quality, main instead of low is not', () => {
    expect(kinds({}, { state: 'streaming', degraded: 'usingLow' })).toEqual(['reduced warning']);
    expect(kinds({}, { state: 'streaming', degraded: 'usingMain' })).toEqual([]);
  });
  test('a picture is late after ten seconds, not before', () => {
    expect(kinds({}, waiting(9999))).toEqual([]);
    expect(nextProblemAt(waiting(9999), NOW)).toBe(NOW + 1);
    expect(kinds({}, waiting(10000))).toEqual(['stopped warning']);
    expect(nextProblemAt(waiting(10000), NOW)).toBe(0);
  });
  test('red comes first, and an offline camera is one problem of the picture', () => {
    const lost = { camera: { state: 'offline', tone: 'danger' }, recording: { state: 'stalled', tone: 'danger' } };
    expect(kinds(lost, waiting(60000, 'unavailable'))).toEqual(['offline danger', 'notRecording danger']);
    expect(kinds({ recording: lost.recording }, { state: 'streaming' })).toEqual(['notRecording danger']);
  });
});
