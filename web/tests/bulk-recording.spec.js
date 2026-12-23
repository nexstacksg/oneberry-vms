import {
  bulkRecordingFields, camerasWithoutHours, countWith, lowersQuota, mergeImpacts, sharedSetting,
} from '../js/utils/bulk-recording.js';
import { settleAll } from '../js/utils/settle-all.js';

const none = new Array(168).fill(false);
const camera = (extra) => ({ name: 'A', record: true, retention_days: -1, max_storage_bytes: '0', ...extra });

describe('bulk recording', () => {
  test('tells shared settings from mixed ones', () => {
    const cameras = [camera(), camera({ record: false })];
    expect(sharedSetting(cameras, 'record')).toEqual({ mixed: true });
    expect(countWith(cameras, 'record', false)).toBe(1);
    expect(sharedSetting(cameras, 'retention')).toEqual({ value: -1 });
    expect(sharedSetting(cameras, 'schedule').value).toHaveLength(168);
    expect(sharedSetting([camera(), camera({ record_on_schedule: true, recording_schedule: none })], 'schedule').mixed).toBe(true);
  });

  test('sends only the settings to change', () => {
    expect(bulkRecordingFields(camera(), { record: false })).toEqual({ record: false });
    expect(bulkRecordingFields(camera(), { retention: 0, quota: '5' })).toEqual({ retention_days: 0, max_storage_bytes: '5' });
    expect(bulkRecordingFields(camera(), {})).toEqual({});
  });

  test('a camera without a sub-stream keeps its recorded stream', () => {
    expect(bulkRecordingFields(camera(), { quality: 'low' })).toEqual({});
    expect(bulkRecordingFields(camera({ secondary_url: 'rtsp://x' }), { quality: 'low' })).toEqual({ recording_quality: 'low' });
    expect(bulkRecordingFields(camera(), { quality: 'high' })).toEqual({ recording_quality: 'high' });
  });

  test('finds cameras that would record in no hour', () => {
    const empty = camera({ record: false, record_on_schedule: true, recording_schedule: none });
    expect(camerasWithoutHours([camera(), empty], { record: true })).toEqual([empty]);
    expect(camerasWithoutHours([empty], { record: true, schedule: new Array(168).fill(true) })).toEqual([]);
    expect(camerasWithoutHours([camera()], { schedule: none })).toHaveLength(1);
    expect(camerasWithoutHours([camera()], { record: false, schedule: none })).toEqual([]);
    expect(camerasWithoutHours([camera({ record_on_schedule: true, recording_schedule: none })], { audio: true })).toEqual([]);
  });

  test('a lower limit on any camera counts', () => {
    expect(lowersQuota([camera({ max_storage_bytes: '10' }), camera()], { quota: '20' })).toBe(true);
    expect(lowersQuota([camera({ max_storage_bytes: '10' })], { quota: '20' })).toBe(false);
    expect(lowersQuota([camera()], { record: true })).toBe(false);
  });

  test('adds up the effect on each camera', () => {
    expect(mergeImpacts([
      { cameras: [{ name: 'A' }], retention_reduced: true, eligible_recordings: 2, eligible_bytes: 5 },
      { cameras: [{ name: 'B' }], retention_reduced: false, eligible_recordings: 0, eligible_bytes: 0 },
    ])).toEqual({ cameras: [{ name: 'A' }, { name: 'B' }], retention_reduced: true, eligible_recordings: 2, eligible_bytes: 5 });
  });
});

test('settleAll keeps the order, survives failures and limits how many run', async () => {
  let running = 0;
  let most = 0;
  const results = await settleAll([1, 2, 3, 4, 5], async (item) => {
    running += 1;
    most = Math.max(most, running);
    await new Promise((resolve) => setTimeout(resolve, 1));
    running -= 1;
    if (item === 2) throw new Error('no');
    return item * 10;
  }, 2);
  expect(most).toBe(2);
  expect(results.map((result) => result.value ?? result.reason.message)).toEqual([10, 'no', 30, 40, 50]);
});
