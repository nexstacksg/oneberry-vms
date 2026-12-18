import { useI18n } from '../../../../i18n.js';
import { SettingsSection } from './SettingsSection.jsx';
import { primaryAccentStyle } from './styles.js';

export function AdvancedSettings({ currentStream, onInputChange }) {
  const { t } = useI18n();

  return (
    <SettingsSection title={t('streamsConfig.liveAudio')}>
      <label className="flex w-fit cursor-pointer items-center gap-2">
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
      <p className="text-xs text-muted-foreground">{t('streamsConfig.liveAudioHelp')}</p>
      <div>
        {/* Hidden for this version: stream priority is saved but never used */}
        {
        // <div>
        //   <label htmlFor="stream-priority" className="block text-sm font-medium mb-2">
        //     {t('streamsConfig.streamPriority')}
        //   </label>
        //   <select
        //     id="stream-priority"
        //     name="priority"
        //     className="select w-full"
        //     value={currentStream.priority}
        //     onChange={onInputChange}
        //   >
        //     <option value="1">{t('streamsConfig.priorityLow')}</option>
        //     <option value="5">{t('streamsConfig.priorityMedium')}</option>
        //     <option value="10">{t('streamsConfig.priorityHigh')}</option>
        //   </select>
        //   <p className="mt-1 text-xs text-muted-foreground">{t('streamsConfig.streamPriorityHelp')}</p>
        // </div>
        }

        {/* Deferred for this version: detection UI hidden, backend kept */}
        {
        // <div className="md:col-span-2">
        //   <label htmlFor="motion-trigger-source" className="block text-sm font-medium mb-2">
        //     {t('streamsConfig.motionTriggerSource')}
        //   </label>
        //   <input
        //     type="text"
        //     id="motion-trigger-source"
        //     name="motionTriggerSource"
        //     className="input w-full"
        //     placeholder={t('streamsConfig.motionTriggerSourcePlaceholder')}
        //     value={currentStream.motionTriggerSource || ''}
        //     onChange={onInputChange}
        //   />
        //   <p className="mt-1 text-xs text-muted-foreground">{t('streamsConfig.motionTriggerSourceHelp')}</p>
        // </div>
        }
      </div>
    </SettingsSection>
  );
}
