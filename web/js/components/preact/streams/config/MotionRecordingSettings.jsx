import { useI18n } from '../../../../i18n.js';
import { AccordionSection } from './AccordionSection.jsx';
import { primaryAccentStyle } from './styles.js';

export function MotionRecordingSettings({
  currentStream,
  expandedSections,
  onToggleSection,
  onInputChange,
  onTestMotion
}) {
  const { t } = useI18n();

  return (
    <AccordionSection
      title={t('streamsConfig.motionRecordingOnvif')}
      isExpanded={expandedSections.motion}
      onToggle={() => onToggleSection('motion')}
      badge={t('streamsConfig.onvifOnly')}
    >
      <div className="space-y-4">
        <div className="flex items-center">
          <label className="flex items-center space-x-2 cursor-pointer">
            <input
              type="checkbox"
              id="motion-recording-enabled"
              name="motionRecordingEnabled"
              className="checkbox checkbox-sm"
              style={primaryAccentStyle}
              checked={currentStream.motionRecordingEnabled}
              onChange={onInputChange}
            />
            <span className="text-sm font-medium">{t('streamsConfig.enableOnvifMotionRecording')}</span>
          </label>
        </div>
        <p className="text-sm text-muted-foreground">
          {t('streamsConfig.onvifMotionRecordingHelp')}
        </p>

        {currentStream.motionRecordingEnabled && (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="motion-pre-buffer" className="block text-sm font-medium mb-2">
                  {t('streamsConfig.preEventBufferSeconds')}
                </label>
                <input
                  type="number"
                  id="motion-pre-buffer"
                  name="motionPreBuffer"
                  className="input w-full"
                  min="0"
                  max="30"
                  value={currentStream.motionPreBuffer}
                  onChange={onInputChange}
                />
                <p className="mt-1 text-xs text-muted-foreground">{t('streamsConfig.preEventBufferHelp')}</p>
              </div>

              <div>
                <label htmlFor="motion-post-buffer" className="block text-sm font-medium mb-2">
                  {t('streamsConfig.postEventBufferSeconds')}
                </label>
                <input
                  type="number"
                  id="motion-post-buffer"
                  name="motionPostBuffer"
                  className="input w-full"
                  min="0"
                  max="60"
                  value={currentStream.motionPostBuffer}
                  onChange={onInputChange}
                />
                <p className="mt-1 text-xs text-muted-foreground">{t('streamsConfig.postEventBufferHelp')}</p>
              </div>

              <div>
                <label htmlFor="motion-max-duration" className="block text-sm font-medium mb-2">
                  {t('streamsConfig.maxFileDurationSeconds')}
                </label>
                <input
                  type="number"
                  id="motion-max-duration"
                  name="motionMaxDuration"
                  className="input w-full"
                  min="60"
                  max="3600"
                  step="60"
                  value={currentStream.motionMaxDuration}
                  onChange={onInputChange}
                />
                <p className="mt-1 text-xs text-muted-foreground">{t('streamsConfig.maxFileDurationHelp')}</p>
              </div>

              <div>
                <label htmlFor="motion-retention-days" className="block text-sm font-medium mb-2">
                  {t('streamsConfig.retentionPeriodDays')}
                </label>
                <input
                  type="number"
                  id="motion-retention-days"
                  name="motionRetentionDays"
                  className="input w-full"
                  min="1"
                  max="365"
                  value={currentStream.motionRetentionDays}
                  onChange={onInputChange}
                />
                <p className="mt-1 text-xs text-muted-foreground">{t('streamsConfig.retentionPeriodHelp')}</p>
              </div>

              <div>
                <label htmlFor="motion-codec" className="block text-sm font-medium mb-2">
                  {t('streams.codec')}
                </label>
                <select
                  id="motion-codec"
                  name="motionCodec"
                  className="select w-full"
                  value={currentStream.motionCodec}
                  onChange={onInputChange}
                >
                  <option value="h264">H.264</option>
                  <option value="h265">H.265 (HEVC)</option>
                </select>
              </div>

              <div>
                <label htmlFor="motion-quality" className="block text-sm font-medium mb-2">
                  {t('streamsConfig.recordingQuality')}
                </label>
                <select
                  id="motion-quality"
                  name="motionQuality"
                  className="select w-full"
                  value={currentStream.motionQuality}
                  onChange={onInputChange}
                >
                  <option value="low">{t('common.low')}</option>
                  <option value="medium">{t('common.medium')}</option>
                  <option value="high">{t('common.high')}</option>
                </select>
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  onClick={onTestMotion}
                  className="btn btn-secondary"
                >
                  {t('streamsConfig.triggerTestMotionEvent')}
                </button>
              </div>

            </div>
          </>
        )}
      </div>
    </AccordionSection>
  );
}
