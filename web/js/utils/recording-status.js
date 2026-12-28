const PAUSE_REASONS = ['camera_limit', 'server_limit', 'disk_full', 'storage_unavailable', 'write_failed'];

const TONES = { neutral: 'muted' };
const LABELS = { writing: 'recording.state.recording', outside_schedule: 'recording.state.outside_schedule', disabled: 'recording.state.disabled' };

/**
 * The badge for what a camera is saving right now.
 * @param {Object} row        from the status feed
 * @param {Object} recording  recordingHealth() of that row: only this says whether it works
 * @returns {{tone: string, label: string, hint: string|null}} translation keys
 */
export function recordingStatus(row, recording) {
  const { state, reason = null } = recording;
  const tone = TONES[recording.tone] || recording.tone;
  if (state === 'stalled' && row.recording_state === 'paused') return { tone, ...pauseReason(row.recording_pause_reason) };
  // Due for a moment only: no failure yet
  if (state === 'stalled' && tone === 'warning') return { tone, label: 'recording.state.waiting', hint: reason };
  return { tone, label: LABELS[state] || `health.recording.${state}`, hint: reason };
}

export function pauseReason(reason) {
  const key = `recording.paused.${PAUSE_REASONS.includes(reason) ? reason : 'unknown'}`;
  return { label: key, hint: `${key}.hint` };
}
