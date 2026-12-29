/**
 * Status of a camera in the camera list: why it is not fully online, when it
 * last saved footage, and whether this workstation shows it live. Reads the
 * status that the whole page shares and never starts a stream.
 */
import { useI18n } from '../../../../i18n.js';
import { formatLocalDateTime } from '../../../../utils/date-utils.js';
import { liveHealth } from '../../../../utils/live-health.js';
import { useLiveSession } from '../../../../utils/live-sessions.js';
import { StatusDot } from '../../../ui/Badge.jsx';
import { age } from '../../TileHealth.jsx';
import { useCameraHealth } from '../../useCameraHealth.js';

const DOT = { neutral: 'muted' };

export function CameraReason({ stream }) {
  const { t } = useI18n();
  const { camera } = useCameraHealth(stream);
  if (camera.tone !== 'warning' && camera.tone !== 'danger') return null;
  if (!camera.reason) return null;
  return <p class="mt-1 max-w-[16rem] whitespace-normal text-xs text-muted-foreground" data-testid="camera-reason">{t(camera.reason)}</p>;
}

/** showFailure: also say that nothing is being saved, where no badge beside it does */
export function LastRecording({ stream, showFailure = true }) {
  const { t } = useI18n();
  const { row, ageMs, recording } = useCameraHealth(stream);
  const at = row?.last_write_at || stream.last_write_at || 0;
  const isFailing = recording.tone === 'danger';
  if (!at && !isFailing) return <span class="text-muted-foreground" data-testid="last-recording" data-state={recording.state}>—</span>;
  // Without a current status only the time itself is sure
  const seconds = row && recording.state !== 'unknown' ? row.server_time - at + ageMs / 1000 : NaN;
  return (
    <span data-testid="last-recording" data-state={recording.state} title={at ? formatLocalDateTime(at) : undefined} class={isFailing ? 'text-danger font-medium' : undefined}>
      {isFailing && showFailure && <span class="block text-xs">{t(`health.recording.${recording.state}`)}</span>}
      {!at ? '—' : seconds < 86400 ? age(t, Math.max(0, seconds)) : formatLocalDateTime(at)}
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
