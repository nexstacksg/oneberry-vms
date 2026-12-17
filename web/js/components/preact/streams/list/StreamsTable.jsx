import { Fragment } from 'preact';
import { ProfileMetadata } from '../ProfileMetadata.jsx';
import { StreamActions } from './StreamActions.jsx';
import { StreamUrl } from './StreamUrl.jsx';
import { useI18n } from '../../../../i18n.js';

export function StreamsTable({
  visibleStreams,
  isSearchingStreams,
  streamSearch,
  setStreamSearch,
  toggleSelectAll,
  handleSort,
  sortColumn,
  sortDirection,
  selectionMode,
  selectedStreams,
  selectStream,
  expandedStreams,
  toggleStreamExpand,
  getStreamStatusMeta,
  actions,
  urlProps
}) {
  const { t } = useI18n();
  return (
    <div className="overflow-x-auto">
      <table id="streams-table" className="min-w-full divide-y divide-border">
        <thead className="bg-muted">
          <tr>
            {selectionMode && (
              <th className="w-8 px-3 py-3">
                <input
                  type="checkbox"
                  className="checkbox checkbox-sm"
                  checked={selectedStreams.size > 0 && selectedStreams.size === (visibleStreams || []).length}
                  ref={el => { if (el) el.indeterminate = selectedStreams.size > 0 && selectedStreams.size < (visibleStreams || []).length; }}
                  onChange={toggleSelectAll}
                  title={t('streams.selectAll')}
                />
              </th>
            )}
            <th className="w-8 px-2 py-3"></th>
            {[
              { key: 'name',       label: t('common.name') },
              { key: 'status',     label: t('common.status') },
              { key: 'url',        label: t('common.url') },
              { key: 'resolution', label: t('streams.resolution') },
              { key: 'fps',        label: t('streams.fps') },
              { key: 'recording',  label: t('streams.recording') },
            ].map(({ key, label }) => (
              <th
                key={key}
                className="px-6 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider cursor-pointer select-none hover:text-foreground"
                onClick={() => handleSort(key)}
              >
                <span className="inline-flex items-center gap-1">
                  {label}
                  <span className="inline-flex flex-col leading-none" style={{fontSize: '0.6rem', lineHeight: 1}}>
                    <span style={{opacity: sortColumn === key && sortDirection === 'asc' ? 1 : 0.3}}>▲</span>
                    <span style={{opacity: sortColumn === key && sortDirection === 'desc' ? 1 : 0.3}}>▼</span>
                  </span>
                </span>
              </th>
            ))}
            <th className="px-6 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">{t('common.actions')}</th>
          </tr>
        </thead>
        <tbody className="bg-card divide-y divide-border">
          {isSearchingStreams && visibleStreams.length === 0 && (
            <tr>
              <td colSpan={selectionMode ? 9 : 8} className="text-sm text-muted-foreground" style={{ padding: '2.5rem 1.5rem', textAlign: 'center' }} data-testid="streams-search-empty">
                No cameras match "{streamSearch.trim()}".{' '}
                <button type="button" className="font-medium text-primary hover:underline" onClick={() => setStreamSearch('')}>Clear search</button>
              </td>
            </tr>
          )}
          {visibleStreams.map(stream => {
            const isExpanded = expandedStreams[stream.name];
            const { statusColor, statusLabel } = getStreamStatusMeta(stream);

            return (
              <Fragment key={stream.name}>
                <tr
                  className={`cursor-pointer ${selectedStreams.has(stream.name) ? 'bg-primary/10' : 'hover:bg-muted/50'} ${selectionMode ? 'select-none' : ''}`}
                  onClick={(event) => (selectionMode ? selectStream(event, stream.name) : toggleStreamExpand(stream.name))}
                >
                  {/* Bulk-select checkbox — only in selection mode. No handler:
                      its click reaches the row, which selects */}
                  {selectionMode && (
                    <td className="w-8 px-3 py-4">
                      <input
                        type="checkbox"
                        className="checkbox checkbox-sm"
                        checked={selectedStreams.has(stream.name)}
                        aria-label={`${t('streams.select')} ${stream.name}`}
                      />
                    </td>
                  )}
                  {/* Expand/collapse chevron */}
                  <td className="w-8 px-2 py-4 text-center text-muted-foreground">
                    <svg
                      className={`w-4 h-4 inline-block transition-transform duration-200 ${isExpanded ? 'rotate-90' : ''}`}
                      fill="none" stroke="currentColor" viewBox="0 0 24 24"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 5l7 7-7 7" />
                    </svg>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    <div className="flex items-center">
                      <span className="w-2 h-2 rounded-full mr-2 flex-shrink-0" style={{backgroundColor: stream.enabled ? 'hsl(var(--success))' : 'hsl(var(--danger))'}} title={stream.enabled ? t('common.enabled') : t('common.disabled')}></span>
                      {stream.name}
                    </div>
                  </td>
                  {/* Status badge */}
                  <td className="px-6 py-4 whitespace-nowrap">
                    <span
                      className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium"
                      style={{
                        backgroundColor: statusColor,
                        color: 'white',
                        opacity: stream.enabled ? 1 : 0.6
                      }}
                    >
                      {statusLabel}
                    </span>
                  </td>
                  {/* While selecting, the URL and actions are inert: a click there selects the row */}
                  <td className="px-6 py-4 whitespace-nowrap" onClick={selectionMode ? undefined : (e) => e.stopPropagation()}>
                    <div inert={selectionMode}>
                      <StreamUrl stream={stream} {...urlProps} />
                    </div>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap"><ProfileMetadata profiles={stream.profiles} column="resolution" /></td>
                  <td className="px-6 py-4 whitespace-nowrap"><ProfileMetadata profiles={stream.profiles} column="fps" /></td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    {stream.record ? t('common.enabled') : t('common.disabled')}
                    {stream.record && stream.record_on_schedule ? ` (${t('streams.schedule')})` : ''}
                    {/* Deferred for this version: detection UI hidden, backend kept */}
                    {
                    // {stream.detection_based_recording
                    //   ? (stream.record
                    //     ? ` (${t('streams.detection')} + ${t('streams.continuous', 'Continuous')})`
                    //     : ` (${t('streams.detection')})`)
                    //   : ''}
                    }
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap" onClick={selectionMode ? undefined : (e) => e.stopPropagation()}>
                    <div inert={selectionMode} className={selectionMode ? 'opacity-40' : ''}>
                      <StreamActions stream={stream} {...actions} />
                    </div>
                  </td>
                </tr>
                {/* Expandable detail row */}
                {isExpanded && (
                  <tr className="bg-muted/30">
                    <td colSpan={selectionMode ? 9 : 8} className="px-6 py-3">
                      <div className="flex flex-wrap gap-4 text-sm">
                        {/* Enabled */}
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-muted-foreground">{t('common.enabled')}:</span>
                          <span style={{color: stream.enabled ? 'hsl(var(--success))' : 'hsl(var(--danger))'}}>
                            {stream.enabled ? t('common.yes') : t('common.no')}
                          </span>
                        </div>
                        {/* Streaming */}
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-muted-foreground">{t('streams.streaming')}:</span>
                          <span style={{color: stream.streaming_enabled ? 'hsl(var(--success))' : 'hsl(var(--muted-foreground))'}}>
                            {stream.streaming_enabled ? t('common.active') : t('streams.off')}
                          </span>
                        </div>
                        {/* Recording */}
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-muted-foreground">{t('streams.recording')}:</span>
                          <span style={{color: stream.record ? 'hsl(var(--success))' : 'hsl(var(--muted-foreground))'}}>
                            {stream.record
                              ? (stream.record_on_schedule ? t('streams.scheduled') : t('streams.continuous'))
                              : t('streams.off')}
                          </span>
                        </div>
                        {/* Deferred for this version: detection UI hidden, backend kept */}
                        {
                        // {/* Detection */}
                        // <div className="flex items-center gap-1.5">
                        //   <span className="font-medium text-muted-foreground">{t('streams.detection')}:</span>
                        //   <span style={{color: stream.detection_based_recording ? 'hsl(var(--success))' : 'hsl(var(--muted-foreground))'}}>
                        //     {stream.detection_based_recording
                        //       ? (stream.record
                        //         ? `${stream.detection_model ? stream.detection_model.split('/').pop() : t('common.enabled')} (${t('streams.continuous', 'continuous recording active')})`
                        //         : (stream.detection_model ? stream.detection_model.split('/').pop() : t('common.enabled')))
                        //       : t('streams.off')}
                        //   </span>
                        // </div>
                        }
                        {/* Codec */}
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-muted-foreground">{t('streams.codec')}:</span>
                          <span>{stream.codec || t('streams.notAvailable')}</span>
                        </div>
                        {/* Hidden for this version: stream priority is saved but never used */}
                        {
                        // {/* Priority */}
                        // <div className="flex items-center gap-1.5">
                        //   <span className="font-medium text-muted-foreground">{t('streams.priority')}:</span>
                        //   <span>{stream.priority || t('streams.notAvailable')}</span>
                        // </div>
                        }
                        {/* Segment duration */}
                        {stream.record && (
                          <div className="flex items-center gap-1.5">
                            <span className="font-medium text-muted-foreground">{t('streams.segment')}:</span>
                            <span>{stream.segment_duration
                              ? (stream.segment_duration >= 60
                                ? `${Math.round(stream.segment_duration / 60)}min`
                                : `${stream.segment_duration}s`)
                              : t('streams.notAvailable')}</span>
                          </div>
                        )}
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
