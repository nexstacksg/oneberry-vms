import { useI18n } from '../../../i18n.js';

export function formatExpectedFps(value) {
  return value > 0 ? Number(value.toFixed(2)) : '—';
}

function ProfileFormat({ role, profile }) {
  const { t } = useI18n();
  const { width, height, codec } = profile;
  return <>
    <strong>{t(`streamHealth.${role}`)}</strong>
    <span>{width && height ? `${width}×${height}` : '—'}</span>
    <span className="uppercase">{codec || '—'}</span>
  </>;
}

export function ProfileMetadata({ profiles, column }) {
  const { t } = useI18n();
  if (!profiles) return <span>—</span>;

  return (
    <div className="space-y-1 text-xs" data-profile-metadata>
      {Object.entries(profiles).map(([role, p]) => (
        <div key={role} className="flex flex-wrap items-baseline gap-x-2">
          {column !== 'fps' && <ProfileFormat role={role} profile={p} />}
          {column !== 'resolution' && (
            <span>{formatExpectedFps(p.expected_fps)} {!column && t('streams.fps')}</span>
          )}
          {column !== 'fps' && p.stale && (
            <span className="text-muted-foreground" title={new Date(p.observed_at * 1000).toLocaleString()}>
              {t('streamHealth.lastKnown')}
            </span>
          )}
          {column !== 'fps' && p.status === 'down' && (
            <span className="text-destructive">{t('streamHealth.down')}</span>
          )}
        </div>
      ))}
    </div>
  );
}
