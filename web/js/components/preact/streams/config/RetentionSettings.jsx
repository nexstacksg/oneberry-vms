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
            min="-1"
            max="365"
            value={currentStream.retentionDays || 0}
            onChange={onInputChange}
          />
          <p className="mt-1 text-xs text-muted-foreground">{t('streamsConfig.retentionDaysHelp')}</p>
        </div>
        <div>
          <label htmlFor="max-storage-mb" className="block text-sm font-medium mb-2">
            {t('streamsConfig.maxStorageMb')}
          </label>
          <input
            type="number"
            id="max-storage-mb"
            name="maxStorageGiB"
            className="input w-full"
            min="0"
            step="any"
            value={currentStream.maxStorageGiB}
            onChange={onInputChange}
          />
          <p className="mt-1 text-xs text-muted-foreground">{t('streamsConfig.maxStorageMbHelp')}</p>
        </div>
      </div>
    </SettingsSection>
  );
}
