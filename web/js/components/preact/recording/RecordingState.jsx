import { useI18n } from '../../../i18n.js';
import { formatLocalDateTime } from '../../../utils/date-utils.js';
import { recordingStatus } from '../../../utils/recording-status.js';
import { isScheduled } from '../../../utils/recording-schedule.js';
import { Badge } from '../../ui/index.js';
import { useCameraHealth } from '../useCameraHealth.js';

/** The badge to show, or nothing: before the first answer, or when the mode already says Off */
function shownStatus(stream, row, recording) {
  if (!row || recording.state === 'disabled' || (recording.state === 'unknown' && !stream.record)) return null;
  return recordingStatus(row, recording);
}

/** Recording for one camera: how it is set up, and what it is doing now. */
export function RecordingState({ stream, detailed = false }) {
  const { t } = useI18n();
  const { row, recording } = useCameraHealth(stream);
  const status = shownStatus(stream, row, recording);
  const mode = !stream.record ? 'streams.off' : isScheduled(stream) ? 'streams.scheduled' : 'streams.continuous';
  return (
    <div data-testid="recording-state">
      <div class="flex flex-wrap items-center gap-2">
        <span>{t(mode)}</span>
        {status && <Badge tone={status.tone} data-state={recording.state} dot class="!h-auto !whitespace-normal !rounded-md text-left" title={status.hint ? t(status.hint) : undefined}>{t(status.label)}</Badge>}
      </div>
      {detailed && <RecordingDetails stream={stream} />}
    </div>
  );
}

/**
 * What explains the recording state: the reason, the last gap and, unless the
 * place shows it itself, when footage was last saved. Nothing if there is
 * nothing to explain.
 */
export function RecordingDetails({ stream, lastSaved = true, class: className = 'mt-1' }) {
  const { t } = useI18n();
  const { row, recording } = useCameraHealth(stream);
  const hint = shownStatus(stream, row, recording)?.hint;
  const { gap_started_at: gap, gap_ended_at: gapEnd, last_write_at: lastWrite } = row || stream;
  const showSaved = lastSaved && recording.state !== 'writing' && lastWrite > 0;
  if (!hint && !(gap > 0) && !showSaved) return null;
  return (
    <div class={`space-y-1 text-xs text-muted-foreground ${className}`} data-testid="recording-details">
      {hint && <p>{t(hint)}</p>}
      {gap > 0 && (
        <p>{gapEnd
          ? t('recording.lastGap', { start: formatLocalDateTime(gap), end: formatLocalDateTime(gapEnd) })
          : t('recording.gapSince', { start: formatLocalDateTime(gap) })}</p>
      )}
      {showSaved && <p>{t('recording.lastSaved', { time: formatLocalDateTime(lastWrite) })}</p>}
    </div>
  );
}
