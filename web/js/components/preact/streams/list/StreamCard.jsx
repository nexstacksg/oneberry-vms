import { memo } from 'preact/compat';
import { ProfileMetadata } from '../ProfileMetadata.jsx';
import { StreamActions } from './StreamActions.jsx';
import { StreamUrl } from './StreamUrl.jsx';
import { useI18n } from '../../../../i18n.js';

// Memoised: the list passes stable handlers, so a card only redraws when its
// own camera or flags change
export const StreamCard = memo(function StreamCard({
  stream,
  selectionMode,
  isSelected,
  isExpanded,
  isRevealed,
  isEnabling,
  canModifyStreams,
  canCreateStreams,
  shouldHideCredentials,
  handlers
}) {
  const { t } = useI18n();
  const { selectStream, toggleStreamExpand, getStreamStatusMeta } = handlers;
  const getRecordingSummary = (stream) => {
    if (!stream.record) { // was: !stream.record && !stream.detection_based_recording (detection deferred)
      return t('common.disabled');
    }

    const parts = [];
    if (stream.record) {
      parts.push(stream.record_on_schedule ? t('streams.schedule') : t('streams.continuous'));
    }
    // Deferred for this version: detection UI hidden, backend kept
    // if (stream.detection_based_recording) {
    //   parts.push(t('streams.detection'));
    // }
    return parts.join(' + ') || t('common.enabled');
  };

  const renderStreamDetailChips = (stream) => (
    <div className="grid gap-2 text-sm sm:grid-cols-2">
      <div className="rounded-md bg-muted/35 px-3 py-2">
        <div className="text-micro font-medium uppercase tracking-wide text-muted-foreground">{t('common.enabled')}</div>
        <div className="mt-1 font-medium" style={{color: stream.enabled ? 'hsl(var(--success))' : 'hsl(var(--danger))'}}>
          {stream.enabled ? t('common.yes') : t('common.no')}
        </div>
      </div>
      <div className="rounded-md bg-muted/35 px-3 py-2">
        <div className="text-micro font-medium uppercase tracking-wide text-muted-foreground">{t('streams.streaming')}</div>
        <div className="mt-1 font-medium" style={{color: stream.streaming_enabled ? 'hsl(var(--success))' : 'hsl(var(--muted-foreground))'}}>
          {stream.streaming_enabled ? t('common.active') : t('streams.off')}
        </div>
      </div>
      <div className="rounded-md bg-muted/35 px-3 py-2">
        <div className="text-micro font-medium uppercase tracking-wide text-muted-foreground">{t('streams.codec')}</div>
        <div className="mt-1 font-medium">{stream.codec || t('streams.notAvailable')}</div>
      </div>
      {/* Hidden for this version: stream priority is saved but never used */}
      {
      // <div className="rounded-md bg-muted/35 px-3 py-2">
      //   <div className="text-micro font-medium uppercase tracking-wide text-muted-foreground">{t('streams.priority')}</div>
      //   <div className="mt-1 font-medium">{stream.priority || t('streams.notAvailable')}</div>
      // </div>
      }
      {stream.record && (
        <div className="rounded-md bg-muted/35 px-3 py-2 sm:col-span-2">
          <div className="text-micro font-medium uppercase tracking-wide text-muted-foreground">{t('streams.segment')}</div>
          <div className="mt-1 font-medium">
            {stream.segment_duration
              ? (stream.segment_duration >= 60 ? `${Math.round(stream.segment_duration / 60)}min` : `${stream.segment_duration}s`)
              : t('streams.notAvailable')}
          </div>
        </div>
      )}
    </div>
  );

  const { statusColor, statusLabel } = getStreamStatusMeta(stream);
  const tags = String(stream.tags || '').split(',').map(tag => tag.trim()).filter(Boolean);

  return (
    <article
      className={`rounded-lg border bg-card p-4 shadow-sm transition-all hover:border-primary/30 hover:shadow-md ${
        isSelected ? 'border-primary ring-2 ring-primary/20' : 'border-border'
      } ${selectionMode ? 'cursor-pointer select-none' : ''}`}
      onClick={(event) => (selectionMode ? selectStream(event, stream.name) : toggleStreamExpand(stream.name))}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            {/* No handler: its click reaches the card, which selects */}
            {selectionMode && (
              <input
                type="checkbox"
                className="checkbox checkbox-sm flex-shrink-0"
                checked={isSelected}
                aria-label={`${t('streams.select')} ${stream.name}`}
              />
            )}
            <span
              className="h-2.5 w-2.5 flex-shrink-0 rounded-full"
              style={{backgroundColor: stream.enabled ? 'hsl(var(--success))' : 'hsl(var(--danger))'}}
              title={stream.enabled ? t('common.enabled') : t('common.disabled')}
            />
            <h3 className="min-w-0 truncate text-base font-semibold text-foreground" title={stream.name}>{stream.name}</h3>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span
              className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium text-white"
              style={{backgroundColor: statusColor, opacity: stream.enabled ? 1 : 0.6}}
            >
              {statusLabel}
            </span>
            <ProfileMetadata profiles={stream.profiles} />
          </div>
        </div>
        <button
          type="button"
          inert={selectionMode}
          className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          aria-label={isExpanded ? 'Collapse stream details' : 'Expand stream details'}
          onClick={(event) => {
            event.stopPropagation();
            toggleStreamExpand(stream.name);
          }}
        >
          <svg
            className={`h-4 w-4 transition-transform duration-200 ${isExpanded ? 'rotate-90' : ''}`}
            fill="none" stroke="currentColor" viewBox="0 0 24 24"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 5l7 7-7 7" />
          </svg>
        </button>
      </div>

      <div className="mt-4 space-y-3">
        <div>
          <div className="mb-1 text-micro font-medium uppercase tracking-wide text-muted-foreground">{t('common.url')}</div>
          <div inert={selectionMode} onClick={(event) => event.stopPropagation()}>
            <StreamUrl stream={stream} revealed={isRevealed} shouldHideCredentials={shouldHideCredentials} toggleUrlReveal={handlers.toggleUrlReveal} fullWidth />
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <div className="text-micro font-medium uppercase tracking-wide text-muted-foreground">{t('streams.recording')}</div>
            <div className="mt-1 text-sm font-medium">{getRecordingSummary(stream)}</div>
          </div>
          {/* Deferred for this version: detection UI hidden, backend kept */}
          {
          // <div>
          //   <div className="text-micro font-medium uppercase tracking-wide text-muted-foreground">{t('streams.detection')}</div>
          //   <div className="mt-1 text-sm font-medium">
          //     {stream.detection_based_recording
          //       ? (stream.detection_model ? stream.detection_model.split('/').pop() : t('common.enabled'))
          //       : t('streams.off')}
          //   </div>
          // </div>
          }
        </div>
        {tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {tags.slice(0, 4).map(tag => (
              <span key={tag} className="rounded-full border border-border bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground">
                {tag}
              </span>
            ))}
            {tags.length > 4 && (
              <span className="rounded-full border border-border bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground">
                +{tags.length - 4}
              </span>
            )}
          </div>
        )}
      </div>

      {isExpanded && (
        <div className="mt-4 border-t border-border pt-4">
          {renderStreamDetailChips(stream)}
        </div>
      )}

      <div className="mt-4 flex items-center justify-between gap-3 border-t border-border pt-3">
        <span className="text-xs text-muted-foreground">{isExpanded ? 'Details open' : selectionMode ? '' : 'Click for details'}</span>
        <div inert={selectionMode} className={selectionMode ? 'opacity-40' : ''}>
          <StreamActions stream={stream} isEnabling={isEnabling} canModifyStreams={canModifyStreams} canCreateStreams={canCreateStreams} shouldHideCredentials={shouldHideCredentials} {...handlers} compact />
        </div>
      </div>
    </article>
  );
});
