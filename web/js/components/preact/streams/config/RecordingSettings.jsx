import { useI18n } from '../../../../i18n.js';
import { RecordingScheduleGrid, HOURS_PER_WEEK } from './RecordingScheduleGrid.jsx';
import { RetentionSettings } from './RetentionSettings.jsx';
import { SettingsSection } from './SettingsSection.jsx';
import { primaryAccentStyle } from './styles.js';

export function RecordingSettings({
  currentStream,
  onInputChange
}) {
  const { t } = useI18n();

  return (
    <>
      {/* Recording Mode Selection */}
      <SettingsSection title={t('streamsConfig.recordingMode')}>
        <div className="space-y-2">
          {/* Continuous Recording block (with optional schedule sub-option) */}
          <div className={`rounded-lg border transition-colors ${currentStream.record ? 'border-primary/40 bg-primary/5' : 'border-border'}`}>
            <label className="flex items-start space-x-3 cursor-pointer p-3 hover:bg-muted/30 transition-colors rounded-lg">
              <input
                type="checkbox"
                id="stream-record"
                name="record"
                className="checkbox checkbox-sm mt-0.5"
                style={primaryAccentStyle}
                checked={currentStream.record}
                onChange={onInputChange}
              />
              <div>
                <span className="text-sm font-medium">{t('streamsConfig.enableContinuousRecording')}</span>
                <p className="text-xs text-muted-foreground mt-1">
                  {currentStream.record && currentStream.recordOnSchedule
                    ? t('streamsConfig.recordingScheduleOnly')
                    : t('streamsConfig.recordAllVideoContinuously')}
                </p>
              </div>
            </label>
            {/* On a Schedule sub-option — visible when continuous recording is enabled */}
            {currentStream.record && (
              <div className="px-3 pb-3 ml-7 space-y-2">
                <label className="flex items-center gap-2 cursor-pointer px-2 py-1.5 rounded-md hover:bg-primary/10 transition-colors group w-fit border border-transparent hover:border-primary/20">
                  <input
                    type="checkbox"
                    id="stream-record-on-schedule"
                    name="recordOnSchedule"
                    className="checkbox checkbox-sm"
                    style={primaryAccentStyle}
                    checked={currentStream.recordOnSchedule || false}
                    onChange={onInputChange}
                  />
                  <span className="text-xs font-semibold group-hover:text-primary transition-colors">
                    📅 {t('streamsConfig.onASchedule')}
                  </span>
                  <span className="text-xs text-muted-foreground">— {t('streamsConfig.restrictRecordingToSchedule')}</span>
                </label>
                {currentStream.recordOnSchedule && (
                  <div className="rounded-xl border border-primary/25 bg-background p-3 shadow-sm">
                    <p className="text-xs text-muted-foreground mb-3 flex items-center gap-1.5">
                      <span className="text-primary">●</span>
                      {t('streamsConfig.scheduleGridHelp')}
                    </p>
                    <RecordingScheduleGrid
                      schedule={currentStream.recordingSchedule && currentStream.recordingSchedule.length === HOURS_PER_WEEK
                        ? currentStream.recordingSchedule
                        : Array(HOURS_PER_WEEK).fill(true)}
                      onChange={(s) => onInputChange({ target: { name: 'recordingSchedule', value: s } })}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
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
        {!currentStream.record && (
          <div className="p-3 bg-muted border border-border rounded-md">
            <p className="text-sm text-muted-foreground">
              {t('streamsConfig.noRecordingModeSelected')}
            </p>
          </div>
        )}
      </SettingsSection>
      {/* Recorded stream (live view chooses its stream per tile) */}
      <SettingsSection title="Recorded stream">
        <div>
        <select
          id="stream-recording-quality"
          aria-label="Recorded stream"
          name="recordingQuality"
          className="select w-full"
          value={currentStream.secondaryUrl ? (currentStream.recordingQuality || 'high') : 'high'}
          onChange={onInputChange}
          disabled={!currentStream.secondaryUrl}
        >
          <option value="high">Main stream (high quality)</option>
          <option value="low">Sub stream (low quality)</option>
        </select>
        <p className="mt-1 text-xs text-muted-foreground">
          {currentStream.secondaryUrl
            ? 'Which stream is saved to recordings. Live View picks high or low per tile on its own.'
            : 'This camera has no sub stream, so the main stream is recorded.'}
        </p>
        </div>
      </SettingsSection>
      {/* Audio Settings */}
      <SettingsSection title={t('streamsConfig.audioSettings')}>
        <div className="flex items-center space-x-4">
          <label className="flex items-center space-x-2 cursor-pointer">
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
          <label className="flex items-center space-x-2 cursor-pointer">
            <input
              type="checkbox"
              id="stream-backchannel-enabled"
              name="backchannelEnabled"
              className="checkbox checkbox-sm"
              style={primaryAccentStyle}
              checked={currentStream.backchannelEnabled}
              onChange={onInputChange}
            />
            <span className="text-sm font-medium">{t('streamsConfig.twoWayAudio')}</span>
          </label>
        </div>
        <p className="text-sm text-muted-foreground">
          {t('streamsConfig.audioSettingsHelp')}
        </p>
      </SettingsSection>
      <RetentionSettings currentStream={currentStream} onInputChange={onInputChange} />
    </>
  );
}
