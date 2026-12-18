import { cameraPolicyError, quotaLowered, retentionDays, serverPolicyError } from '../js/utils/recording-policy.js';
import { pauseReason, recordingStatus } from '../js/utils/recording-status.js';

const en = jest.requireActual('../public/locales/en.json');

describe('recording policy', () => {
  test('retention accepts whole days, and -1 only for cameras', () => {
    expect(['0', '1', '365'].map((days) => retentionDays(days))).toEqual([0, 1, 365]);
    expect(['', '1.5', '366', '-1', 'x'].map((days) => retentionDays(days))).toEqual([null, null, null, null, null]);
    expect(retentionDays('-1', true)).toBe(-1);
  });

  test('a quota is lowered by tightening it or by adding one', () => {
    expect(quotaLowered('0', '100')).toBe(true);
    expect(quotaLowered('200', '100')).toBe(true);
    expect(quotaLowered('100', '200')).toBe(false);
    expect(quotaLowered('100', '0')).toBe(false);
    expect(quotaLowered('9007199254740993', '9007199254740992')).toBe(true);
  });

  test('an empty week is refused only while recording is on', () => {
    const camera = { recordingSchedule: new Array(168).fill(false), retentionDays: '-1', maxStorageGiB: '0' };
    expect(cameraPolicyError({ ...camera, record: true })).toBe('recording.error.noHours');
    expect(cameraPolicyError({ ...camera, record: false })).toBeNull();
  });

  test('server settings must be complete and consistent', () => {
    const good = { retention: '30', maxStorage: '0', segmentDuration: '60', reserve: '6', warning: '8' };
    expect(serverPolicyError(good)).toBeNull();
    for (const [change, error] of [
      [{ retention: '' }, 'retention'], [{ maxStorage: '' }, 'quota'], [{ segmentDuration: '59' }, 'segment'],
      [{ reserve: '91' }, 'reserve'], [{ reserve: '8' }, 'warning'], [{ warning: '' }, 'warning'],
    ]) expect(serverPolicyError({ ...good, ...change })).toBe(`recording.error.${error}`);
  });
});

describe('recording status', () => {
  test('a paused camera says why and what to do', () => {
    for (const reason of ['camera_limit', 'server_limit', 'disk_full', 'storage_unavailable', 'write_failed', 'new']) {
      const status = recordingStatus({ recording_state: 'paused', recording_pause_reason: reason });
      expect(status.tone).toBe('danger');
      expect(en[status.label]).toBeTruthy();
      expect(en[status.hint]).toBeTruthy();
    }
    expect(pauseReason('new').label).toBe('recording.paused.unknown');
  });

  test('other states are named, and an unreported state shows nothing', () => {
    for (const state of ['recording', 'waiting', 'outside_schedule', 'disabled']) {
      expect(en[recordingStatus({ recording_state: state }).label]).toBeTruthy();
    }
    expect(recordingStatus({})).toBeNull();
  });
});
