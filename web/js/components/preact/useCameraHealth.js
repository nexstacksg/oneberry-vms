import { cameraHealth, recordingHealth } from '../../utils/live-health.js';
import { useLiveSession } from '../../utils/live-sessions.js';
import { useCameraStatus } from '../../utils/live-status-store.js';

/**
 * Camera and recording status of one camera. Tiles, the camera list and the
 * sidebar all use this, so that they never disagree and change together.
 * @returns {{row, ageMs, live, camera, recording}}  live: the best view of it on this workstation
 */
export function useCameraHealth(stream) {
  const { row, ageMs } = useCameraStatus(stream.camera_uuid);
  const live = useLiveSession(stream.camera_uuid);
  const enabled = stream.enabled !== false;
  const camera = cameraHealth(row, { ageMs, enabled, privacy: stream.privacy_mode, live });
  return { row, ageMs, live, camera, recording: recordingHealth(row, { ageMs, enabled, camera }) };
}
