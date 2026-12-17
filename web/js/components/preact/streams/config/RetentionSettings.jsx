import { useI18n } from '../../../../i18n.js';
import { SettingsSection } from './SettingsSection.jsx';

export function RetentionSettings({ currentStream, onInputChange }) {
  const { t } = useI18n();

  return (
    <SettingsSection title={t('streamsConfig.retentionPolicy')}>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label htmlFor="retention-days" className="block text-sm font-medium mb-2">
            {t('streamsConfig.retentionDays')}
          </label>
          <input
            type="number"
            id="retention-days"
            name="retentionDays"
            className="input w-full"
            min="0"
            max="365"
            value={currentStream.retentionDays || 0}
            onChange={onInputChange}
          />
          <p className="mt-1 text-xs text-muted-foreground">{t('streamsConfig.retentionDaysHelp')}</p>
        </div>
        {/* Deferred for this version: detection UI hidden, backend kept */}
        {
        // <div>
        //   <label htmlFor="detection-retention-days" className="block text-sm font-medium mb-2">
        //     {t('streamsConfig.detectionRetentionDays')}
        //   </label>
        //   <input
        //     type="number"
        //     id="detection-retention-days"
        //     name="detectionRetentionDays"
        //     className="input w-full"
        //     min="0"
        //     max="365"
        //     value={currentStream.detectionRetentionDays || 0}
        //     onChange={onInputChange}
        //   />
        //   <p className="mt-1 text-xs text-muted-foreground">{t('streamsConfig.detectionRetentionDaysHelp')}</p>
        // </div>
        }
        <div>
          <label htmlFor="max-storage-mb" className="block text-sm font-medium mb-2">
            {t('streamsConfig.maxStorageMb')}
          </label>
          <input
            type="number"
            id="max-storage-mb"
            name="maxStorageMb"
            className="input w-full"
            min="0"
            step="100"
            value={currentStream.maxStorageMb || 0}
            onChange={onInputChange}
          />
          <p className="mt-1 text-xs text-muted-foreground">{t('streamsConfig.maxStorageMbHelp')}</p>
        </div>
      </div>
    </SettingsSection>
  );
}
