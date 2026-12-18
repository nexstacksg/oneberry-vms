import { quotaBytes } from './recording-quota.js';
import { countHours } from './recording-schedule.js';

/** Days from a form: -1 inherit (cameras only), 0 no expiry, 1-365, else null. */
export function retentionDays(value, canInherit = false) {
  if (!/^-?\d+$/.test(String(value))) return null;
  const days = Number(value);
  return days >= (canInherit ? -1 : 0) && days <= 365 ? days : null;
}

/** True when a byte quota is tighter than before. '0' means no limit. */
export function quotaLowered(from, to) {
  const before = BigInt(from || '0');
  const after = BigInt(to || '0');
  return after > 0n && (before === 0n || after < before);
}

/** Translation key of what stops a camera's recording settings from saving. */
export function cameraPolicyError(stream) {
  if (stream.record && !countHours(stream.recordingSchedule)) return 'recording.error.noHours';
  if (retentionDays(stream.retentionDays, true) === null) return 'recording.error.retention';
  if (quotaBytes(stream.maxStorageGiB) === null) return 'recording.error.quota';
  return null;
}

/** Translation key of what stops the server's recording settings from saving. */
export function serverPolicyError({ retention, maxStorage, segmentDuration, reserve, warning }) {
  const whole = (value, min, max) => /^\d+$/.test(String(value)) && value >= min && value <= max;
  if (retentionDays(retention) === null) return 'recording.error.retention';
  if (quotaBytes(maxStorage) === null) return 'recording.error.quota';
  if (!whole(segmentDuration, 60, 3600)) return 'recording.error.segment';
  if (!whole(reserve, 0, 90)) return 'recording.error.reserve';
  if (warning === '' || !(Number(warning) > Number(reserve)) || Number(warning) > 100) return 'recording.error.warning';
  return null;
}
