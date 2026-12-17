import { useI18n } from '../../../../i18n.js';
import { Spinner } from '../../../ui/index.js';

export function StreamActions({
  stream,
  canModifyStreams,
  canCreateStreams,
  shouldHideCredentials,
  openEditStreamModal,
  openCloneStreamModal,
  handleToggleStreamEnabled,
  enablingStream,
  openDeleteModal,
  compact
}) {
  const { t } = useI18n();
  const isEnabling = enablingStream === stream.name;
  const hasAdminLauncher = !shouldHideCredentials && /^https?:\/\//i.test(stream.admin_url || '');

  return (
    <div className={compact ? 'flex items-center gap-1' : 'flex space-x-2'}>
      {hasAdminLauncher && (
        <a
          className="rounded-full p-1 focus:outline-none"
          style={{color: 'hsl(var(--primary))'}}
          onMouseOver={(e) => e.currentTarget.style.backgroundColor = 'hsl(var(--primary) / 0.1)'}
          onMouseOut={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
          href={stream.admin_url}
          target="_blank"
          rel="noopener noreferrer"
          title={t('streams.openCameraAdminPage')}
          aria-label={t('streams.openAdminPageFor', { name: stream.name })}
          onClick={(e) => e.stopPropagation()}
        >
          <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M14 3h7m0 0v7m0-7L10 14"></path>
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 5h5M5 5v14h14v-5"></path>
          </svg>
        </a>
      )}
      {canModifyStreams && (
        <button
          className="rounded-full p-1 focus:outline-none"
          style={{color: 'hsl(var(--primary))'}}
          onMouseOver={(e) => e.currentTarget.style.backgroundColor = 'hsl(var(--primary) / 0.1)'}
          onMouseOut={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
          onClick={(e) => { e.stopPropagation(); openEditStreamModal(stream.name); }}
          title={t('common.edit')}
        >
          <svg className="h-5 w-5" fill="currentColor" viewBox="0 0 20 20" xmlns="http://www.w3.org/2000/svg">
            <path d="M13.586 3.586a2 2 0 112.828 2.828l-.793.793-2.828-2.828.793-.793zM11.379 5.793L3 14.172V17h2.828l8.38-8.379-2.83-2.828z"></path>
          </svg>
        </button>
      )}
      {canCreateStreams && (
        <button
          className="rounded-full p-1 focus:outline-none"
          style={{color: 'hsl(var(--success))'}}
          onMouseOver={(e) => e.currentTarget.style.backgroundColor = 'hsl(var(--success) / 0.1)'}
          onMouseOut={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
          onClick={(e) => { e.stopPropagation(); openCloneStreamModal(stream.name); }}
          title={t('streams.cloneStream')}
        >
          <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
          </svg>
        </button>
      )}
      {canModifyStreams && (
        <button
          className="rounded-full p-1 focus:outline-none"
          style={{color: stream.enabled ? 'hsl(var(--success))' : 'hsl(var(--muted-foreground))'}}
          onMouseOver={(e) => e.currentTarget.style.backgroundColor = stream.enabled ? 'hsl(var(--success) / 0.1)' : 'hsl(var(--muted-foreground) / 0.1)'}
          onMouseOut={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
          onClick={(e) => { e.stopPropagation(); handleToggleStreamEnabled(stream); }}
          disabled={isEnabling}
          aria-busy={isEnabling || undefined}
          title={stream.enabled ? t('streams.toggleDisable') : t('streams.toggleEnable')}
        >
          {isEnabling ? (
            <span className="flex h-5 w-5 items-center justify-center"><Spinner size="xs" /></span>
          ) : (
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
          )}
        </button>
      )}
      {canModifyStreams && (
        <button
          className="rounded-full p-1 focus:outline-none"
          style={{color: 'hsl(var(--danger))'}}
          onMouseOver={(e) => e.currentTarget.style.backgroundColor = 'hsl(var(--danger) / 0.1)'}
          onMouseOut={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
          onClick={(e) => { e.stopPropagation(); openDeleteModal(stream); }}
          title={t('common.delete')}
        >
          <svg className="h-5 w-5" fill="currentColor" viewBox="0 0 20 20" xmlns="http://www.w3.org/2000/svg">
            <path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clipRule="evenodd"></path>
          </svg>
        </button>
      )}
      {!canModifyStreams && !hasAdminLauncher && (
        <span className="text-muted-foreground">{compact ? '-' : '—'}</span>
      )}
    </div>
  );
}
