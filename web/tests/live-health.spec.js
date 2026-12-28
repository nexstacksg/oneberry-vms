import {
  cameraHealth, liveHealth, profileHealth, recordingHealth, nextProblemAt, tileProblems,
} from '../js/utils/live-health.js';

const NOW = 1000000;
const up = { status: 'up', last_frame_at: NOW - 1 };
const down = { status: 'down', last_frame_at: NOW - 300, failure: 'interrupted' };
const row = (changes = {}) => ({
  server_time: NOW, profiles: { main: up, secondary: up }, recording_state: 'recording', last_write_at: NOW - 1, ...changes,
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
  test('waiting becomes a failure when it lasts', () => {
    expect(recordingHealth(row({ recording_state: 'waiting', last_write_at: NOW - 5 })).tone).toBe('warning');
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
