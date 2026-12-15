import { useI18n } from '../../../../i18n.js';
import { AccordionSection } from './AccordionSection.jsx';

export function PTZSettings({ currentStream, expandedSections, onToggleSection, onInputChange }) {
  const { t } = useI18n();

  return (
    <AccordionSection
      title={t('live.ptzControl')}
      isExpanded={expandedSections.ptz}
      onToggle={() => onToggleSection('ptz')}
      badge={t('streamsConfig.onvifOnly')}
    >
      <div className="space-y-4">
        {/* Enable PTZ */}
        <div className="flex items-center space-x-3">
          <input
            type="checkbox"
            id="ptz-enabled"
            name="ptzEnabled"
            className="checkbox checkbox-sm"
            checked={currentStream.ptzEnabled || false}
            onChange={onInputChange}
          />
          <label htmlFor="ptz-enabled" className="text-sm font-medium">
            {t('streamsConfig.enablePtzControl')}
          </label>
        </div>
        <p className="text-xs text-muted-foreground">
          {t('streamsConfig.enablePtzControlHelp')}
        </p>

        {currentStream.ptzEnabled && (
          <>
            {/* PTZ Limits */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4">
              <div>
                <label htmlFor="ptz-max-x" className="block text-sm font-medium mb-2">
                  {t('streamsConfig.maxPanX')}
                </label>
                <input
                  type="number"
                  id="ptz-max-x"
                  name="ptzMaxX"
                  className="input w-full"
                  min="0"
                  value={currentStream.ptzMaxX || 0}
                  onChange={onInputChange}
                />
                <p className="mt-1 text-xs text-muted-foreground">{t('streamsConfig.zeroNoLimit')}</p>
              </div>

              <div>
                <label htmlFor="ptz-max-y" className="block text-sm font-medium mb-2">
                  {t('streamsConfig.maxTiltY')}
                </label>
                <input
                  type="number"
                  id="ptz-max-y"
                  name="ptzMaxY"
                  className="input w-full"
                  min="0"
                  value={currentStream.ptzMaxY || 0}
                  onChange={onInputChange}
                />
                <p className="mt-1 text-xs text-muted-foreground">{t('streamsConfig.zeroNoLimit')}</p>
              </div>

              <div>
                <label htmlFor="ptz-max-z" className="block text-sm font-medium mb-2">
                  {t('streamsConfig.maxZoomZ')}
                </label>
                <input
                  type="number"
                  id="ptz-max-z"
                  name="ptzMaxZ"
                  className="input w-full"
                  min="0"
                  value={currentStream.ptzMaxZ || 0}
                  onChange={onInputChange}
                />
                <p className="mt-1 text-xs text-muted-foreground">{t('streamsConfig.zeroNoLimit')}</p>
              </div>
            </div>

            {/* Home Position Support */}
            <div className="flex items-center space-x-3 mt-4">
              <input
                type="checkbox"
                id="ptz-has-home"
                name="ptzHasHome"
                className="checkbox checkbox-sm"
                checked={currentStream.ptzHasHome || false}
                onChange={onInputChange}
              />
              <label htmlFor="ptz-has-home" className="text-sm font-medium">
                {t('streamsConfig.cameraSupportsHomePosition')}
              </label>
            </div>
          </>
        )}
      </div>
    </AccordionSection>
  );
}
