import { useI18n } from '../../../../i18n.js';
import { countHours } from '../../../../utils/recording-schedule.js';
import { Banner, Switch } from '../../../ui/index.js';
import { RecordingScheduleGrid } from './RecordingScheduleGrid.jsx';
import { RetentionSettings } from './RetentionSettings.jsx';
import { SettingsSection } from './SettingsSection.jsx';
import { primaryAccentStyle } from './styles.js';

export function RecordingSettings({
  isEditing,
  currentStream,
  onInputChange
}) {
  const { t } = useI18n();

  return (
    <>
      <SettingsSection title={t('streams.recording')}>
        <Switch id="stream-record" name="record" label={t('streamsConfig.recordThisCamera')}
          checked={currentStream.record} onChange={onInputChange} />
        <p className="text-xs text-muted-foreground">
          {t(currentStream.record ? 'streamsConfig.recordingOnHelp' : 'streamsConfig.recordingOffHelp')}
        </p>
        <div>
          {currentStream.record && !countHours(currentStream.recordingSchedule) && (
            <Banner tone="danger" class="mb-3">{t('recording.error.noHours')}</Banner>
          )}
          <RecordingScheduleGrid
            schedule={currentStream.recordingSchedule}
            onChange={(hours) => onInputChange({ target: { name: 'recordingSchedule', value: hours } })}
          />
          {/* Deferred for this version: detection UI hidden, backend kept */}
          {
          // <label className="flex items-start space-x-3 cursor-pointer p-3 rounded-lg border border-border hover:bg-muted/50 transition-colors">
          //   <input
          //     type="checkbox"
          //     id="stream-detection-enabled"
          //     name="detectionEnabled"
          //     className="checkbox checkbox-sm mt-0.5"
          //     style={primaryAccentStyle}
          //     checked={currentStream.detectionEnabled}
          //     onChange={onInputChange}
          //   />
          //   <div>
          //     <span className="text-sm font-medium">{t('streamsConfig.enableDetectionRecording')}</span>
          //     <p className="text-xs text-muted-foreground mt-1">
          //       {t('streamsConfig.enableDetectionRecordingHelp')}
          //     </p>
          //   </div>
          // </label>
          }
        </div>
        {/* Show info box based on recording mode selection */}
        {/* Deferred for this version: detection UI hidden, backend kept */}
        {
        // {currentStream.record && currentStream.detectionEnabled && (
        //   <div className="p-3 rounded-md bg-muted border border-border">
        //     <p className="text-sm text-muted-foreground">
        //       <strong className="text-foreground">{t('streamsConfig.bothModesEnabled')}</strong> {t('streamsConfig.bothModesEnabledHelp')}
        //     </p>
        //     <p className="text-xs text-muted-foreground mt-1">
        //       Built-in motion detection will annotate the continuous recording. If you want motion-triggered clips only, turn off continuous recording.
        //     </p>
        //   </div>
        // )}
        }
        {/* Deferred for this version: detection UI hidden, backend kept */}
        {
        // {!currentStream.record && currentStream.detectionEnabled && (
        //   <div className="p-3 rounded-md bg-muted border border-border">
        //     <p className="text-sm text-muted-foreground">
        //       <strong className="text-foreground">{t('streamsConfig.detectionOnlyMode')}</strong> {t('streamsConfig.detectionOnlyModeHelp')}
        //     </p>
        //   </div>
        // )}
        }
      </SettingsSection>
      {/* Recorded stream (live view chooses its stream per tile) */}
      <SettingsSection title={t('streamsConfig.recordedStream')}>
        <div>
        <select
          id="stream-recording-quality"
          aria-label={t('streamsConfig.recordedStream')}
          name="recordingQuality"
          className="select w-full"
          value={currentStream.secondaryUrl ? (currentStream.recordingQuality || 'high') : 'high'}
          onChange={onInputChange}
          disabled={!currentStream.secondaryUrl}
        >
          <option value="high">{t('streamsConfig.recordMainStream')}</option>
          <option value="low">{t('streamsConfig.recordSubStream')}</option>
        </select>
        <p className="mt-1 text-xs text-muted-foreground">
          {t(currentStream.secondaryUrl ? 'streamsConfig.recordedStreamHelp' : 'streamsConfig.noSubStream')}
        </p>
        </div>
        <label className="flex w-fit cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            id="stream-record-audio"
            name="recordAudio"
            className="checkbox checkbox-sm"
            style={primaryAccentStyle}
            checked={currentStream.recordAudio}
            onChange={onInputChange}
          />
          <span className="text-sm font-medium">{t('streamsConfig.recordAudio')}</span>
        </label>
        <p className="text-xs text-muted-foreground">{t('streamsConfig.recordAudioHelp')}</p>
      </SettingsSection>
      <RetentionSettings isEditing={isEditing} currentStream={currentStream} onInputChange={onInputChange} />
    </>
  );
}
