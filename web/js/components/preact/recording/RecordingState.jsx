import { useI18n } from '../../../i18n.js';
import { formatLocalDateTime } from '../../../utils/date-utils.js';
import { recordingStatus } from '../../../utils/recording-status.js';
import { isScheduled } from '../../../utils/recording-schedule.js';
import { Badge } from '../../ui/index.js';

/** Recording for one camera: how it is set up, and what it is doing now. */
export function RecordingState({ stream, detailed = false }) {
  const { t } = useI18n();
  const status = recordingStatus(stream);
  const mode = !stream.record ? 'streams.off' : isScheduled(stream) ? 'streams.scheduled' : 'streams.continuous';
  // Off is already said by the mode
  const showStatus = status && stream.recording_state !== 'disabled';
  const gap = stream.gap_started_at;
  return (
    <div data-testid="recording-state">
      <div class="flex flex-wrap items-center gap-2">
        <span>{t(mode)}</span>
        {showStatus && <Badge tone={status.tone} dot class="!h-auto !whitespace-normal !rounded-md text-left" title={status.hint ? t(status.hint) : undefined}>{t(status.label)}</Badge>}
      </div>
      {detailed && (
        <div class="mt-1 space-y-1 text-xs text-muted-foreground">
          {showStatus && status.hint && <p>{t(status.hint)}</p>}
          {gap > 0 && (
            <p>{stream.gap_ended_at
              ? t('recording.lastGap', { start: formatLocalDateTime(gap), end: formatLocalDateTime(stream.gap_ended_at) })
              : t('recording.gapSince', { start: formatLocalDateTime(gap) })}</p>
          )}
          {stream.recording_state !== 'recording' && stream.last_write_at > 0 && (
            <p>{t('recording.lastSaved', { time: formatLocalDateTime(stream.last_write_at) })}</p>
          )}
        </div>
      )}
    </div>
  );
}
