import { useI18n } from '../../../i18n.js';
import { formatLocalDateTime } from '../../../utils/date-utils.js';
import { recordingStatus } from '../../../utils/recording-status.js';
import { isScheduled } from '../../../utils/recording-schedule.js';
import { Badge } from '../../ui/index.js';
import { useCameraHealth } from '../useCameraHealth.js';

/** Recording for one camera: how it is set up, and what it is doing now. */
export function RecordingState({ stream, detailed = false }) {
  const { t } = useI18n();
  const { row, recording } = useCameraHealth(stream);
  // Before the first answer nothing is said
  const status = row && recordingStatus(row, recording);
  const mode = !stream.record ? 'streams.off' : isScheduled(stream) ? 'streams.scheduled' : 'streams.continuous';
  // Off is already said by the mode
  const showStatus = status && recording.state !== 'disabled' && (recording.state !== 'unknown' || stream.record);
  const { gap_started_at: gap, gap_ended_at: gapEnd, last_write_at: lastWrite } = row || stream;
  return (
    <div data-testid="recording-state">
      <div class="flex flex-wrap items-center gap-2">
        <span>{t(mode)}</span>
        {showStatus && <Badge tone={status.tone} data-state={recording.state} dot class="!h-auto !whitespace-normal !rounded-md text-left" title={status.hint ? t(status.hint) : undefined}>{t(status.label)}</Badge>}
      </div>
      {detailed && (
        <div class="mt-1 space-y-1 text-xs text-muted-foreground">
          {showStatus && status.hint && <p>{t(status.hint)}</p>}
          {gap > 0 && (
            <p>{gapEnd
              ? t('recording.lastGap', { start: formatLocalDateTime(gap), end: formatLocalDateTime(gapEnd) })
              : t('recording.gapSince', { start: formatLocalDateTime(gap) })}</p>
          )}
          {recording.state !== 'writing' && lastWrite > 0 && (
            <p>{t('recording.lastSaved', { time: formatLocalDateTime(lastWrite) })}</p>
          )}
        </div>
      )}
    </div>
  );
}
