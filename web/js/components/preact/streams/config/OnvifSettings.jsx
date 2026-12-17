import { useI18n } from '../../../../i18n.js';
import { Switch } from '../../../ui/index.js';
import { MotionRecordingSettings } from './MotionRecordingSettings.jsx';
import { PTZSettings } from './PTZSettings.jsx';
import { SettingsSection } from './SettingsSection.jsx';

export function OnvifSettings({ currentStream, onInputChange, onTestMotion }) {
  const { t } = useI18n();

  return (
    <>
      <div>
        <Switch id="stream-is-onvif" name="isOnvif" label={t('streamsConfig.onvifCamera')}
          checked={currentStream.isOnvif} onChange={onInputChange} />
        <p className="mt-1 text-xs text-muted-foreground">{t('streamsConfig.onvifCameraHelp')}</p>
      </div>

      {currentStream.isOnvif && (
        <>
          <SettingsSection title={t('streamsConfig.onvifSettings')}>
            <p className="text-xs text-muted-foreground">
              {t('streamsConfig.onvifSettingsHelp')}
            </p>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div>
                <label htmlFor="stream-onvif-username" className="block text-sm font-medium mb-1">{t('auth.username')}</label>
                <input
                  type="text"
                  id="stream-onvif-username"
                  name="onvifUsername"
                  className="input w-full"
                  placeholder="admin"
                  value={currentStream.onvifUsername || ''}
                  onChange={onInputChange}
                />
              </div>
              <div>
                <label htmlFor="stream-onvif-password" className="block text-sm font-medium mb-1">{t('auth.password')}</label>
                <input
                  type="password"
                  id="stream-onvif-password"
                  name="onvifPassword"
                  className="input w-full"
                  placeholder="••••••••"
                  value={currentStream.onvifPassword || ''}
                  onChange={onInputChange}
                />
              </div>
              <div>
                <label htmlFor="stream-onvif-profile" className="block text-sm font-medium mb-1">{t('streamsConfig.profileOptional')}</label>
                <input
                  type="text"
                  id="stream-onvif-profile"
                  name="onvifProfile"
                  className="input w-full"
                  placeholder="Profile_1"
                  value={currentStream.onvifProfile || ''}
                  onChange={onInputChange}
                />
              </div>
              <div>
                <label htmlFor="stream-onvif-port" className="block text-sm font-medium mb-1">{t('streamsConfig.onvifPort')}</label>
                <input
                  type="number"
                  id="stream-onvif-port"
                  name="onvifPort"
                  className="input w-full"
                  placeholder="80"
                  min="0"
                  max="65535"
                  value={currentStream.onvifPort || 0}
                  onChange={onInputChange}
                />
                <p className="text-xs text-muted-foreground mt-1">{t('streamsConfig.zeroAutoDetect')}</p>
              </div>
            </div>
          </SettingsSection>
          {/* Hidden for this version: the server has no motion recording endpoint */}
          {
          // <MotionRecordingSettings currentStream={currentStream} onInputChange={onInputChange} onTestMotion={onTestMotion} />
          }
          <PTZSettings currentStream={currentStream} onInputChange={onInputChange} />
        </>
      )}
    </>
  );
}
