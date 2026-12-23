import { quotaLowered } from './recording-policy.js';
import { cameraSchedule, countHours, scheduleFields } from './recording-schedule.js';

/** The recording settings several cameras can be given together. */
export const BULK_RECORDING_SETTINGS = ['record', 'schedule', 'quality', 'audio', 'retention', 'quota'];

const hasSubStream = (camera) => !!camera.secondary_url;

const readSetting = {
  record: (camera) => !!camera.record,
  schedule: (camera) => cameraSchedule(camera),
  quality: (camera) => (camera.recording_quality === 'low' && hasSubStream(camera) ? 'low' : 'high'),
  audio: (camera) => !!camera.record_audio,
  retention: (camera) => Number(camera.retention_days ?? -1),
  quota: (camera) => String(camera.max_storage_bytes || '0'),
};

/** What the cameras have now: { value } when all agree, else { mixed: true }. */
export function sharedSetting(cameras, setting) {
  const values = cameras.map(readSetting[setting]);
  const same = values.every((value) => String(value) === String(values[0]));
  return same ? { value: values[0] } : { mixed: true };
}

/** How many of the cameras have this value now. */
export const countWith = (cameras, setting, value) => (
  cameras.filter((camera) => readSetting[setting](camera) === value).length
);

/**
 * API fields that give one camera these changes. `changes` holds only the
 * settings to change; a camera without a sub-stream keeps its main stream.
 */
export function bulkRecordingFields(camera, changes) {
  const fields = {};
  if ('record' in changes) fields.record = changes.record;
  if ('schedule' in changes) Object.assign(fields, scheduleFields(changes.schedule));
  if ('quality' in changes && (changes.quality !== 'low' || hasSubStream(camera))) {
    fields.recording_quality = changes.quality;
  }
  if ('audio' in changes) fields.record_audio = changes.audio;
  if ('retention' in changes) fields.retention_days = changes.retention;
  if ('quota' in changes) fields.max_storage_bytes = changes.quota;
  return fields;
}

/** Cameras these changes would set to record without any hour to record in. */
export const camerasWithoutHours = (cameras, changes) => cameras.filter((camera) => (
  (changes.record ?? !!camera.record)
  && ('record' in changes || 'schedule' in changes)
  && !countHours(changes.schedule ?? cameraSchedule(camera))
));

export const camerasWithoutSubStream = (cameras) => cameras.filter((camera) => !hasSubStream(camera));

export const lowersQuota = (cameras, changes) => (
  'quota' in changes && cameras.some((camera) => quotaLowered(readSetting.quota(camera), changes.quota))
);

/** One answer for the confirmation dialog from a preview per camera. */
export function mergeImpacts(impacts) {
  const total = (field) => impacts.reduce((sum, impact) => sum + (impact[field] || 0), 0);
  return {
    cameras: impacts.flatMap((impact) => impact.cameras || []),
    retention_reduced: impacts.some((impact) => impact.retention_reduced),
    eligible_recordings: total('eligible_recordings'),
    eligible_bytes: total('eligible_bytes'),
  };
}
