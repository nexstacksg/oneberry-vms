const PAUSE_REASONS = ['camera_limit', 'server_limit', 'disk_full', 'storage_unavailable', 'write_failed'];
const TONES = { recording: 'success', paused: 'danger', waiting: 'warning', outside_schedule: 'muted', disabled: 'muted' };

/**
 * What a camera is saving right now, apart from whether it is connected.
 * Returns translation keys, or null when the server has not reported it.
 */
export function recordingStatus(stream) {
  const tone = TONES[stream.recording_state];
  if (!tone) return null;
  if (stream.recording_state !== 'paused') {
    const key = `recording.state.${stream.recording_state}`;
    return { tone, label: key, hint: stream.recording_state === 'waiting' ? `${key}.hint` : null };
  }
  const reason = pauseReason(stream.recording_pause_reason);
  return { tone, ...reason };
}

export function pauseReason(reason) {
  const key = `recording.paused.${PAUSE_REASONS.includes(reason) ? reason : 'unknown'}`;
  return { label: key, hint: `${key}.hint` };
}
