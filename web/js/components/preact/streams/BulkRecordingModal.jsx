import { useState } from 'preact/hooks';
import { useQuery } from '../../../query-client.js';
import { useI18n } from '../../../i18n.js';
import {
  BULK_RECORDING_SETTINGS, camerasWithoutHours, camerasWithoutSubStream, countWith, lowersQuota, mergeImpacts, sharedSetting,
} from '../../../utils/bulk-recording.js';
import { retentionDays } from '../../../utils/recording-policy.js';
import { formatQuotaGiB, quotaBytes } from '../../../utils/recording-quota.js';
import { matchPreset, SCHEDULE_PRESETS } from '../../../utils/recording-schedule.js';
import { settleAll } from '../../../utils/settle-all.js';
import { Banner, Button, Checkbox, Dialog, DialogBody, DialogFooter, SegmentedControl } from '../../ui/index.js';
import { QuotaField, RetentionField, retentionText } from '../recording/PolicyFields.jsx';
import { previewRecordingPolicy, RecordingImpactDialog } from '../recording/RecordingImpact.jsx';
import { showStatusMessage } from '../ToastContainer.jsx';
import { RecordingScheduleGrid } from './config/RecordingScheduleGrid.jsx';

const nameList = (cameras) => cameras.slice(0, 5).map((camera) => camera.name).join(', ')
  + (cameras.length > 5 ? ', …' : '');

// The form starts at what the cameras share, else at a common choice
function initialValues(cameras) {
  const shared = (setting, fallback) => sharedSetting(cameras, setting).value ?? fallback;
  return {
    record: shared('record', true),
    schedule: shared('schedule', SCHEDULE_PRESETS[0].hours),
    quality: shared('quality', 'high'),
    audio: shared('audio', true),
    retention: String(shared('retention', -1)),
    quota: formatQuotaGiB(shared('quota', '0')),
  };
}

/**
 * Give several cameras the same recording settings. Only the ticked settings
 * change; the others stay as each camera has them.
 *
 * onSave(changes, confirmed) gets the changes and the names of the cameras
 * whose shorter retention the user agreed to.
 */
export function BulkRecordingModal({ cameras: selected, busy, onSave, onClose }) {
  const { t } = useI18n();
  // As they were when the dialog opened: a refresh must not move the form
  const [cameras] = useState(selected);
  const [ticked, setTicked] = useState(() => new Set());
  const [values, setValues] = useState(() => initialValues(cameras));
  const [isChecking, setIsChecking] = useState(false);
  const [review, setReview] = useState(null); // { impact, lowered, changes }
  const { data: client } = useQuery(['client-config'], '/api/client-config', { timeout: 10000 });
  const inherited = client?.retention_days ?? null;
  const count = cameras.length;
  const working = busy || isChecking;

  const set = (setting) => (value) => setValues((current) => ({ ...current, [setting]: value }));
  const toggle = (setting) => setTicked((current) => {
    const next = new Set(current);
    if (!next.delete(setting)) next.add(setting);
    return next;
  });

  const days = retentionDays(values.retention, true);
  const quota = quotaBytes(values.quota);
  const parsed = { ...values, retention: days, quota };
  const changes = Object.fromEntries(BULK_RECORDING_SETTINGS
    .filter((setting) => ticked.has(setting))
    .map((setting) => [setting, parsed[setting]]));

  const withoutHours = camerasWithoutHours(cameras, changes);
  const disabled = cameras.filter((camera) => !camera.enabled);
  const withoutSubStream = camerasWithoutSubStream(cameras);
  const nothingToSave = ticked.size === 1 && changes.quality === 'low' && withoutSubStream.length === count;
  const isValid = ticked.size > 0 && !nothingToSave && !withoutHours.length
    && changes.retention !== null && changes.quota !== null;

  const save = async (event) => {
    event.preventDefault();
    if (!isValid || working) return;
    if (!('retention' in changes) && !('quota' in changes)) {
      onSave(changes, new Set());
      return;
    }
    // Shorter retention deletes footage: ask the server what it would do first
    setIsChecking(true);
    const results = await settleAll(cameras, (camera) => previewRecordingPolicy({
      ...('retention' in changes && { retention_days: changes.retention }),
      ...('quota' in changes && { max_storage_bytes: changes.quota }),
      enabled: !!camera.enabled,
      record: changes.record ?? !!camera.record,
      detection_based_recording: !!camera.detection_based_recording,
    }, camera.name));
    setIsChecking(false);
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) {
      showStatusMessage(t('recording.previewFailed', { message: failed.reason.message }), 'error', 6000);
      return;
    }
    const impact = mergeImpacts(results.map((result) => result.value));
    const lowered = lowersQuota(cameras, changes);
    if (impact.retention_reduced || lowered) setReview({ impact, lowered, changes });
    else onSave(changes, new Set());
  };

  const confirmReview = () => {
    const reduced = review.impact.cameras.filter((camera) => camera.retention_reduced).map((camera) => camera.name);
    onSave(review.changes, new Set(reduced));
  };

  const onOff = [{ value: true, label: t('bulkRecording.on') }, { value: false, label: t('bulkRecording.off') }];
  const streamChoices = [
    { value: 'high', label: t('streamsConfig.recordMainStream') },
    { value: 'low', label: t('streamsConfig.recordSubStream') },
  ];
  const describe = {
    record: (value) => t(value ? 'bulkRecording.allOn' : 'bulkRecording.allOff'),
    schedule: (value) => {
      const preset = matchPreset(value);
      return preset ? t(`streamsConfig.preset.${preset}`) : t('bulkRecording.noHours');
    },
    quality: (value) => t(value === 'low' ? 'bulkRecording.allSub' : 'bulkRecording.allMain'),
    audio: (value) => t(value ? 'bulkRecording.allOn' : 'bulkRecording.allOff'),
    retention: (value) => (value === -1 ? t('recording.inherit') : retentionText(value, t)),
    quota: (value) => (value === '0' ? t('recording.noLimit') : `${Number(Number(formatQuotaGiB(value)).toFixed(2))} GiB`),
  };
  const describeMix = {
    record: () => t('bulkRecording.onOffMix', { on: countWith(cameras, 'record', true), off: countWith(cameras, 'record', false) }),
    quality: () => t('bulkRecording.streamMix', { main: countWith(cameras, 'quality', 'high'), sub: countWith(cameras, 'quality', 'low') }),
    audio: () => t('bulkRecording.onOffMix', { on: countWith(cameras, 'audio', true), off: countWith(cameras, 'audio', false) }),
  };
  const current = (setting) => {
    const shared = sharedSetting(cameras, setting);
    if (!shared.mixed) return describe[setting](shared.value);
    return describeMix[setting] ? describeMix[setting]() : t('bulkRecording.different');
  };
  const note = (text) => <p class="mt-2 text-xs text-muted-foreground">{text}</p>;
  const problem = (text) => <p class="mt-2 text-xs text-destructive">{text}</p>;

  // A plain function, so the fields keep their focus while typing
  const renderSetting = (setting, label, editor) => (
    <section key={setting} class="border-t border-border py-3 first:border-t-0 first:pt-0" data-testid={`bulk-recording-${setting}`}>
      <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <Checkbox label={<span class="font-medium">{label}</span>} checked={ticked.has(setting)}
          disabled={working} onChange={() => toggle(setting)} />
        <span class="text-xs text-muted-foreground">{t('bulkRecording.now', { value: current(setting) })}</span>
      </div>
      {ticked.has(setting) && <div class="pl-6 pt-3">{editor}</div>}
    </section>
  );

  return (
    <>
      <Dialog as="form" size="lg" portal data-testid="bulk-recording"
        title={t('bulkRecording.title', { count })} description={t('bulkRecording.help')}
        onSubmit={save} onClose={working ? undefined : onClose}>
        <DialogBody>
          {renderSetting('record', t('streams.recording'), (
            <>
              <SegmentedControl label={t('streams.recording')} options={onOff} value={values.record}
                disabled={working} onChange={set('record')} />
              {values.record && disabled.length > 0 && note(t('bulkRecording.disabledCameras', { cameras: nameList(disabled) }))}
            </>
          ))}
          {renderSetting('schedule', t('bulkRecording.schedule'), (
            <RecordingScheduleGrid schedule={values.schedule} onChange={set('schedule')} />
          ))}
          {withoutHours.length > 0 && (
            <Banner tone="danger" class="mb-3">
              {'schedule' in changes ? t('recording.error.noHours') : t('bulkRecording.noHoursFor', { cameras: nameList(withoutHours) })}
            </Banner>
          )}
          {renderSetting('quality', t('streamsConfig.recordedStream'), (
            <>
              <SegmentedControl label={t('streamsConfig.recordedStream')} options={streamChoices} value={values.quality}
                disabled={working} onChange={set('quality')} />
              {values.quality === 'low' && withoutSubStream.length > 0
                && note(t('bulkRecording.noSubStream', { cameras: nameList(withoutSubStream) }))}
            </>
          ))}
          {renderSetting('audio', t('streamsConfig.recordAudio'), (
            <>
              <SegmentedControl label={t('streamsConfig.recordAudio')} options={onOff} value={values.audio}
                disabled={working} onChange={set('audio')} />
              {note(t('streamsConfig.recordAudioHelp'))}
            </>
          ))}
          {renderSetting('retention', t('streamsConfig.retentionDays'), (
            <>
              <RetentionField id="bulk-retention" label={t('streamsConfig.retentionDays')} inherited={inherited}
                disabled={working} value={values.retention} onChange={set('retention')} />
              {days === null ? problem(t('recording.error.retention')) : note(t('streamsConfig.retentionDaysHelp'))}
              {(days === -1 ? inherited : days) === 0 && (
                <Banner tone="warning" class="mt-3">{t('bulkRecording.indefinite')}</Banner>
              )}
            </>
          ))}
          {renderSetting('quota', t('streamsConfig.cameraLimit'), (
            <>
              <QuotaField id="bulk-quota" label={t('streamsConfig.cameraLimit')}
                disabled={working} value={values.quota} onChange={set('quota')} />
              {quota === null ? problem(t('recording.error.quota')) : note(t('bulkRecording.quotaHelp'))}
            </>
          ))}
        </DialogBody>
        <DialogFooter>
          <Button disabled={working} onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" variant="primary" loading={working && !review} disabled={working || !isValid}>
            {t('bulkRecording.save', { count })}
          </Button>
        </DialogFooter>
      </Dialog>
      {review && (
        <RecordingImpactDialog impact={review.impact} lowered={review.lowered} busy={busy}
          onConfirm={confirmReview} onClose={() => setReview(null)} />
      )}
    </>
  );
}
