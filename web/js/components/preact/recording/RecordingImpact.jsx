import { useEffect, useRef, useState } from 'preact/hooks';
import { fetchJSON, useQuery } from '../../../query-client.js';
import { useI18n } from '../../../i18n.js';
import { Banner, ConfirmDialog } from '../../ui/index.js';
import { formatBytes } from '../system/SystemUtils.js';
import { retentionText } from './PolicyFields.jsx';

/** Ask the server what a policy would do. Nothing is saved. */
export function previewRecordingPolicy(body, camera) {
  return fetchJSON(camera
    ? `/api/streams/${encodeURIComponent(camera)}/retention/preview`
    : '/api/settings/recording/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    timeout: 30000,
    retries: 0,
  });
}

const estimate = (days) => (days < 10 ? Math.round(days * 10) / 10 : Math.floor(days));

/**
 * Fetch the effect of a draft once typing pauses. A null draft is invalid: skip it.
 * `impact` is for this draft only; `latest` stays up while the next one loads.
 */
export function useRecordingPreview(draft, { camera, enabled = true } = {}) {
  const text = draft && JSON.stringify(draft);
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), 600);
    return () => clearTimeout(timer);
  }, [text]);
  const { data, error } = useQuery({
    queryKey: ['recording-preview', camera || '', settled],
    queryFn: () => previewRecordingPolicy(JSON.parse(settled), camera),
    enabled: enabled && !!settled,
    staleTime: 60000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const latest = useRef();
  latest.current = data || latest.current;
  return { impact: settled === text ? data : undefined, latest: latest.current, error };
}

/** Whether the footage kept now fits the retention asked for. */
export function CapacityWarnings({ impact }) {
  const { t } = useI18n();
  const short = impact.cameras.filter((camera) => camera.warning === 'capacity');
  const endless = impact.cameras.filter((camera) => camera.warning === 'indefinite');
  const days = short.length ? estimate(Math.min(...short.map((camera) => camera.capacity_days))) : 0;
  const names = (cameras) => cameras.slice(0, 5).map((camera) => camera.name).join(', ')
    + (cameras.length > 5 ? ` ${t('recording.andMore', { count: cameras.length - 5 })}` : '');
  return (
    <>
      {short.length > 0 && (
        <Banner tone="warning" data-testid="capacity-warning">{t('recording.capacityWarning', { days, cameras: names(short) })}</Banner>
      )}
      {endless.length > 0 && (
        <Banner tone="warning" data-testid="indefinite-warning">{t('recording.indefiniteWarning', { cameras: names(endless) })}</Banner>
      )}
    </>
  );
}

/**
 * Asks before a policy that shortens retention or lowers a quota is saved.
 * The two are explained apart: only retention deletes footage.
 */
export function RecordingImpactDialog({ impact, lowered, busy, onConfirm, onClose }) {
  const { t } = useI18n();
  const reduced = impact.cameras.filter((camera) => camera.retention_reduced);
  const pausing = lowered ? impact.cameras.filter((camera) => camera.pauses) : [];
  return (
    <ConfirmDialog data-testid="recording-impact" size="lg" portal
      tone={impact.eligible_recordings ? 'danger' : 'warning'} busy={busy}
      title={t(impact.retention_reduced ? 'recording.confirm.retentionTitle' : 'recording.confirm.quotaTitle')}
      confirmLabel={t(impact.eligible_recordings ? 'recording.confirm.saveAndDelete' : 'recording.confirm.save')}
      cancelLabel={t('common.cancel')} onConfirm={onConfirm} onClose={onClose}>
      {impact.retention_reduced && (
        <>
          <p>{t(impact.eligible_recordings ? 'recording.confirm.eligible' : 'recording.confirm.noneEligible',
            { count: impact.eligible_recordings, size: formatBytes(impact.eligible_bytes) })}</p>
          {reduced.length > 0 && (
            <div class="max-h-60 overflow-auto rounded-md border border-border">
              <table class="w-full text-left text-xs">
                <thead class="bg-muted"><tr>
                  <th class="px-3 py-2">{t('recording.confirm.camera')}</th>
                  <th class="px-3 py-2">{t('recording.confirm.change')}</th>
                  <th class="px-3 py-2">{t('recording.confirm.canDelete')}</th>
                </tr></thead>
                <tbody>
                  {reduced.map((camera) => (
                    <tr key={camera.name} class="border-t border-border">
                      <td class="px-3 py-2 font-medium text-foreground">{camera.name}</td>
                      <td class="px-3 py-2">{retentionText(camera.previous_retention_days, t)} → {retentionText(camera.retention_days, t)}</td>
                      <td class="px-3 py-2">{t('recording.confirm.clips', { count: camera.eligible_recordings, size: formatBytes(camera.eligible_bytes) })}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p>{t('recording.confirm.protected')}</p>
        </>
      )}
      {lowered && (
        <p>
          {t('recording.confirm.quota')}{' '}
          {pausing.length
            ? t('recording.confirm.pauses', { cameras: pausing.map((camera) => camera.name).join(', ') })
            : t('recording.confirm.noPauses')}
        </p>
      )}
    </ConfirmDialog>
  );
}
