import { useI18n } from '../../../i18n.js';
import { Banner, ProgressBar } from '../../ui/index.js';
import { formatBytes } from '../system/SystemUtils.js';
import { CapacityWarnings } from './RecordingImpact.jsx';

/** What fills the recording drive, and how long it lasts at the current rate. */
export function StorageUsage({ impact }) {
  const { t } = useI18n();
  const { usage } = impact;
  const rows = [
    ['recordings', usage.recordings_bytes],
    ['cache', usage.cache_bytes],
    ['database', usage.database_bytes],
    ['other', usage.other_bytes],
    ['free', usage.free_bytes],
    ['reserve', usage.reserve_bytes],
  ];
  if (!usage.available) return <Banner tone="danger">{t('settings.usage.unavailable')}</Banner>;
  return (
    <div class="space-y-3" data-testid="storage-usage">
      <ProgressBar label={t('settings.usage.used')} value={usage.total_bytes ? 100 * (1 - usage.free_bytes / usage.total_bytes) : 0} />
      <dl class="grid grid-cols-2 gap-x-6 gap-y-2 text-sm md:grid-cols-3">
        {rows.map(([key, bytes]) => (
          <div key={key}>
            <dt class="text-muted-foreground">{t(`settings.usage.${key}`)}</dt>
            <dd class="font-medium tabular-nums">{formatBytes(Math.round(bytes))}</dd>
          </div>
        ))}
      </dl>
      <p class="text-sm">{t('settings.usage.serverRecordings')}: {formatBytes(usage.server_recordings_bytes)}</p>
      {impact.capacity_days !== null && (
        <p class="text-sm">{t('settings.usage.lasts', { days: Math.floor(impact.capacity_days) })}</p>
      )}
      <CapacityWarnings impact={impact} />
    </div>
  );
}
