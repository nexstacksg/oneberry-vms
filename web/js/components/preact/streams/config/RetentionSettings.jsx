import { useQuery } from '../../../../query-client.js';
import { useI18n } from '../../../../i18n.js';
import { quotaBytes } from '../../../../utils/recording-quota.js';
import { retentionDays } from '../../../../utils/recording-policy.js';
import { Banner } from '../../../ui/index.js';
import { QuotaField, RetentionField } from '../../recording/PolicyFields.jsx';
import { CapacityWarnings, useRecordingPreview } from '../../recording/RecordingImpact.jsx';
import { SettingsSection } from './SettingsSection.jsx';

export function RetentionSettings({ isEditing, currentStream, onInputChange }) {
  const { t } = useI18n();
  const { data: client } = useQuery(['client-config'], '/api/client-config', { timeout: 10000 });
  const inherited = client?.retention_days ?? null;
  const set = (name) => (value) => onInputChange({ target: { name, value } });

  const days = retentionDays(currentStream.retentionDays, true);
  const quota = quotaBytes(currentStream.maxStorageGiB);
  const valid = days !== null && quota !== null;
  const { impact } = useRecordingPreview(valid ? {
    retention_days: days,
    max_storage_bytes: quota,
    enabled: !!currentStream.enabled,
    record: !!currentStream.record,
    detection_based_recording: !!currentStream.detectionEnabled,
  } : null,
    { camera: currentStream.originalName, enabled: isEditing });
  const endless = currentStream.enabled && (currentStream.record || currentStream.detectionEnabled)
    && (days === -1 ? inherited : days) === 0;

  return (
    <SettingsSection title={t('streamsConfig.retentionAndLimit')}>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div>
          <div className="mb-2 text-sm font-medium">{t('streamsConfig.retentionDays')}</div>
          <RetentionField id="retention-days" label={t('streamsConfig.retentionDays')} inherited={inherited}
            describedBy="retention-days-help" value={currentStream.retentionDays} onChange={set('retentionDays')} />
          <p id="retention-days-help" className={`mt-1 text-xs ${days === null ? 'text-destructive' : 'text-muted-foreground'}`}>
            {t(days === null ? 'recording.error.retention' : 'streamsConfig.retentionDaysHelp')}
          </p>
        </div>
        <div>
          <div className="mb-2 text-sm font-medium">{t('streamsConfig.cameraLimit')}</div>
          <QuotaField id="camera-limit" label={t('streamsConfig.cameraLimit')} describedBy="camera-limit-help"
            value={currentStream.maxStorageGiB} onChange={set('maxStorageGiB')} />
          <p id="camera-limit-help" className={`mt-1 text-xs ${quota === null ? 'text-destructive' : 'text-muted-foreground'}`}>
            {t(quota === null ? 'recording.error.quota' : 'streamsConfig.cameraLimitHelp')}
          </p>
        </div>
      </div>
      {endless && <Banner tone="warning" data-testid="indefinite-warning">{t('recording.indefiniteCamera')}</Banner>}
      {impact && <CapacityWarnings impact={{ cameras: impact.cameras.filter((camera) => camera.warning === 'capacity') }} />}
    </SettingsSection>
  );
}
