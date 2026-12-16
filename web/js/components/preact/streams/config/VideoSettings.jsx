import { useI18n } from '../../../../i18n.js';
import { ProfileMetadata } from '../ProfileMetadata.jsx';
import { SettingsSection } from './SettingsSection.jsx';

export function VideoSettings({ currentStream, onInputChange, displayAspectRatio, onDisplayAspectRatioChange }) {
  const { t } = useI18n();
  return (
    <SettingsSection title={t('streamsConfig.videoSettings')}>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="md:col-span-2">
          <h4 className="text-sm font-medium mb-2">{t('streamsConfig.detectedFromSource')}</h4>
          <ProfileMetadata profiles={currentStream.profiles} />
        </div>
        <div>
          <label htmlFor="stream-protocol" className="block text-sm font-medium mb-2">{t('streamsConfig.protocol')}</label>
          <select
            id="stream-protocol"
            name="protocol"
            className="select w-full"
            value={currentStream.protocol}
            onChange={onInputChange}
          >
            <option value="0">TCP</option>
            <option value="1">UDP</option>
          </select>
        </div>

        {onDisplayAspectRatioChange && (
          <div className="md:col-span-2">
            <label htmlFor="stream-display-aspect" className="block text-sm font-medium mb-2">{t('streamsConfig.liveAspect')}</label>
            <select
              id="stream-display-aspect"
              className="select w-full"
              value={displayAspectRatio}
              onChange={(event) => onDisplayAspectRatioChange(event.target.value)}
            >
              <option value="auto">Auto (use the camera picture)</option>
              <option value="16:9">16:9</option>
              <option value="4:3">4:3</option>
              <option value="1:1">1:1</option>
              <option value="3:4">3:4</option>
              <option value="9:16">9:16</option>
            </select>
            <p className="mt-1 text-xs text-muted-foreground">
              Forces the shape the picture is shown with in Live View, for cameras that report the wrong one.
            </p>
          </div>
        )}
      </div>
    </SettingsSection>
  );
}
