/**
 * Status of a camera in the camera list: why it is not fully online, when it
 * last saved footage, and whether this workstation shows it live. Reads what
 * the list already asked the server for and never starts a stream.
 */
import { useI18n } from '../../../../i18n.js';
import { formatLocalDateTime } from '../../../../utils/date-utils.js';
import { cameraHealth, liveHealth, recordingHealth } from '../../../../utils/live-health.js';
import { useLiveSession } from '../../../../utils/live-sessions.js';
import { useCameraStatus } from '../../../../utils/live-status-store.js';
import { StatusDot } from '../../../ui/Badge.jsx';
import { age } from '../../TileHealth.jsx';

const DOT = { neutral: 'muted' };

function useSignals(stream) {
  const { row, ageMs } = useCameraStatus(stream.camera_uuid, { ask: false });
  const enabled = stream.enabled !== false;
  const camera = cameraHealth(row, { ageMs, enabled, privacy: stream.privacy_mode });
  return { row, camera, recording: recordingHealth(row, { ageMs, enabled, camera }) };
}

export function CameraReason({ stream }) {
  const { t } = useI18n();
  const { camera } = useSignals(stream);
  if (camera.tone !== 'warning' && camera.tone !== 'danger') return null;
  if (!camera.reason) return null;
  return <p class="mt-1 max-w-[16rem] whitespace-normal text-xs text-muted-foreground" data-testid="camera-reason">{t(camera.reason)}</p>;
}

export function LastRecording({ stream }) {
  const { t } = useI18n();
  const { row, recording } = useSignals(stream);
  const at = row?.last_write_at || stream.last_write_at || 0;
  if (!at) return <span class="text-muted-foreground" data-testid="last-recording">—</span>;
  const seconds = row ? row.server_time - at : NaN;
  const isFailing = recording.tone === 'danger';
  return (
    <span data-testid="last-recording" data-state={recording.state} title={formatLocalDateTime(at)} class={isFailing ? 'text-danger font-medium' : undefined}>
      {isFailing && <span class="block text-xs">{t(`health.recording.${recording.state}`)}</span>}
      {seconds < 86400 ? age(t, Math.max(0, seconds)) : formatLocalDateTime(at)}
    </span>
  );
}

/** This workstation only: tiles in this browser, also in its other windows */
export function LiveHere({ stream }) {
  const { t } = useI18n();
  const live = liveHealth(useLiveSession(stream.camera_uuid));
  return (
    <span class="inline-flex items-center gap-2" data-testid="live-here" data-state={live.state} title={t('health.liveHereHint')}>
      <StatusDot tone={DOT[live.tone] || live.tone} />
      {t(`health.live.${live.state}`)}
    </span>
  );
}
