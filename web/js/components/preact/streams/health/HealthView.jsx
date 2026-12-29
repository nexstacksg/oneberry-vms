/**
 * HealthView - Stream Health monitoring page
 * Shows fleet summary, per-stream health cards with sparklines
 */
import { useCallback, useMemo, useRef, useState } from 'preact/hooks';
import { memo } from 'preact/compat';
import { useQuery } from '../../../../query-client.js';
import { useI18n } from '../../../../i18n.js';
import { formatExpectedFps } from '../ProfileMetadata.jsx';
import { formatBytes } from '../../system/SystemUtils.js';
import { LiveHere } from '../list/StreamSignals.jsx';
import { CameraSearch } from '../list/CameraSearch.jsx';
import { SegmentedControl, Select } from '../../../ui/index.js';
import { matchCameraSearch, parseCameraSearch } from '../../../../utils/camera-search-utils.js';
import { HEALTH_FILTERS, compareProblems } from '../../../../utils/health-filter-utils.js';
import { Sparkline } from './Sparkline.jsx';
import { useOnScreen } from './useOnScreen.js';

// Camera names in natural order ("Cam 2" before "Cam 10"), case ignored
const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function StatusBadge({ status }) {
    const colors = {
        up:       { bg: 'hsl(142 70% 45% / 0.15)', text: 'hsl(142 70% 35%)' },
        degraded: { bg: 'hsl(45 93% 47% / 0.15)',   text: 'hsl(45 80% 35%)' },
        down:     { bg: 'hsl(0 84% 60% / 0.15)',    text: 'hsl(0 84% 40%)' },
    };
    const c = colors[status] || { bg: 'hsl(var(--muted))', text: 'hsl(var(--muted-foreground))' };
    return (
        <span class="inline-block px-2 py-0.5 text-xs font-semibold rounded-full"
              style={{ backgroundColor: c.bg, color: c.text }}>
            {status}
        </span>
    );
}

function OverallStatusBadge({ status }) {
    const colors = {
        healthy:  { bg: 'hsl(142 70% 45% / 0.15)', text: 'hsl(142 70% 35%)' },
        degraded: { bg: 'hsl(45 93% 47% / 0.15)',   text: 'hsl(45 80% 35%)' },
        critical: { bg: 'hsl(0 84% 60% / 0.15)',    text: 'hsl(0 84% 40%)' },
    };
    const c = colors[status] || colors.critical;
    return (
        <span class="inline-block px-3 py-1 text-sm font-semibold rounded-full"
              style={{ backgroundColor: c.bg, color: c.text }}>
            {status}
        </span>
    );
}

function formatBitrate(bps) {
    if (!bps || bps <= 0) return '0 bps';
    if (bps >= 1000000) return (bps / 1000000).toFixed(1) + ' Mbps';
    if (bps >= 1000) return (bps / 1000).toFixed(0) + ' Kbps';
    return bps.toFixed(0) + ' bps';
}

function formatDuration(seconds) {
    if (!seconds || seconds <= 0) return '0s';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
}

function formatTimeAgo(ts) {
    if (!ts || ts <= 0) return 'never';
    const ago = Math.floor(Date.now() / 1000) - ts;
    if (ago < 5) return 'just now';
    if (ago < 60) return `${ago}s ago`;
    if (ago < 3600) return `${Math.floor(ago / 60)}m ago`;
    return `${Math.floor(ago / 3600)}h ago`;
}

function ProfileHealth({ role, profile: p, expanded }) {
    const { t } = useI18n();
    const rate = p.video_bitrate_bps ?? p.bitrate_bps;
    return (
        <section class="border-t border-border py-3 text-xs">
            <div class="flex items-center justify-between mb-2">
                <strong>{t(`streamHealth.${role}`)}</strong>
                <StatusBadge status={p.status} />
            </div>
            <div class="grid grid-cols-2 gap-3">
                <div>
                    <div class="text-muted-foreground">{t('streamHealth.liveExpected')}</div>
                    <div>{p.current_fps?.toFixed(1) ?? '—'} / {formatExpectedFps(p.expected_fps)}</div>
                    <Sparkline data={p.sparkline_fps} width={120} height={24} />
                </div>
                <div>
                    <div class="text-muted-foreground">{t('streamHealth.bitrate')}</div>
                    <div>{rate == null ? '—' : formatBitrate(rate)}</div>
                    <Sparkline data={p.sparkline_bitrate} width={120} height={24} color="hsl(var(--info))" />
                </div>
                <div>{t('streamHealth.uptime')} · {p.video_advancing || p.uptime_seconds ? formatDuration(p.uptime_seconds) : '—'}</div>
                <div>{t('streamHealth.lastFrame')} · {p.last_frame_ts ? formatTimeAgo(p.last_frame_ts) : '—'}</div>
                {p.failure && <div class="col-span-2 text-destructive">{t(`streamHealth.failure.${p.failure}`)}</div>}
                {expanded && <div>{t('streamHealth.reconnects')} · {p.reconnects}</div>}
            </div>
        </section>
    );
}

// Off screen, a card keeps showing what it last drew and ignores new data; it
// catches up with the latest poll when it scrolls back into view. On screen,
// it redraws only when its camera's data or expanded state changes.
function skipCardUpdate(prev, next) {
    return prev.expanded === next.expanded
        && prev.onToggle === next.onToggle
        && prev.onScreen === next.onScreen
        && (prev.stream === next.stream || !next.onScreen);
}

// The grid item: watches whether the card is on screen
function StreamCardSlot(props) {
    const ref = useRef(null);
    const onScreen = useOnScreen(ref);
    return (
        <div ref={ref}>
            <StreamCard {...props} onScreen={onScreen} />
        </div>
    );
}

const StreamCard = memo(function StreamCard({ stream, expanded, onToggle }) {
    const { t } = useI18n();

    return (
        <div class="ui-block h-full p-4 cursor-pointer hover:shadow-md transition-shadow"
             onClick={() => onToggle(stream.name)}>
            {/* Header */}
            <div class="flex items-center justify-between mb-2">
                <h3 class="text-sm font-semibold truncate mr-2">{stream.name}</h3>
                <StatusBadge status={stream.status} />
            </div>

            {Object.entries(stream.profiles || { main: stream }).map(([role, p]) => (
                <ProfileHealth key={role} role={role} profile={p} expanded={expanded} />
            ))}
            <div class="text-xs text-muted-foreground">
                {t('streamHealth.recording')} · {stream.recorder_writing ? t('streamHealth.active') :
                    stream.recording_stalled ? <span class="text-destructive">{t('streamHealth.stalled')}</span> :
                    stream.recorder_session_active || stream.recording_expected ? t('streamHealth.awaitingSegment') : t('streamHealth.inactive')}
                {stream.recording_gaps > 0 && <span class="text-destructive"> · {t('streamHealth.recordingGaps')} {stream.recording_gaps}</span>}
            </div>

            <div class="mt-1 text-xs text-muted-foreground">{t('health.liveHere')} · <LiveHere stream={stream} /></div>

            {/* Expanded detail */}
            {expanded && (
                <div class="mt-3 pt-3 border-t border-border text-xs text-muted-foreground">
                    <div class="grid grid-cols-2 gap-x-4 gap-y-1">
                        <div>{t('streamHealth.framesTotal')}: <span class="text-foreground">{stream.frames_total?.toLocaleString() || 0}</span></div>
                        <div>{t('streamHealth.framesDropped')}: <span class="text-foreground">{stream.frames_dropped?.toLocaleString() || 0}</span></div>
                    </div>
                </div>
            )}
        </div>
    );
}, skipCardUpdate);

function FleetSummary({ health }) {
    const { t } = useI18n();
    const streams = health?.streams || { total: 0, up: 0, degraded: 0, down: 0 };
    const storage = health?.storage || {};
    const overallStatus = health?.status || 'healthy';
    const storagePercent = storage.used_bytes && storage.available_bytes
        ? ((storage.used_bytes / (storage.used_bytes + storage.available_bytes)) * 100).toFixed(1)
        : 0;

    return (
        <div class="page-strip -mt-3">
            <div class="flex flex-wrap items-center gap-6">
                <div class="flex items-center gap-2">
                    <span class="text-sm text-muted-foreground">{t('streamHealth.overallStatus')}:</span>
                    <OverallStatusBadge status={overallStatus} />
                </div>
                <div class="text-sm">
                    <span class="text-muted-foreground">{t('streamHealth.streamsUp')}:</span>{' '}
                    <span class="font-semibold text-foreground">{streams.up}/{streams.total}</span>
                </div>
                {streams.degraded > 0 && (
                    <div class="text-sm">
                        <span class="text-muted-foreground">{t('streamHealth.degraded')}:</span>{' '}
                        <span class="font-semibold" style="color: hsl(45 80% 35%)">{streams.degraded}</span>
                    </div>
                )}
                {streams.down > 0 && (
                    <div class="text-sm">
                        <span class="text-muted-foreground">{t('streamHealth.down')}:</span>{' '}
                        <span class="font-semibold" style="color: hsl(0 84% 40%)">{streams.down}</span>
                    </div>
                )}
                <div class="text-sm ml-auto">
                    <span class="text-muted-foreground">{t('streamHealth.storage')}:</span>{' '}
                    <span class="font-semibold text-foreground">
                        {formatBytes(storage.used_bytes || 0)} / {formatBytes((storage.used_bytes || 0) + (storage.available_bytes || 0))}
                        {' '}({storagePercent}%)
                    </span>
                </div>
            </div>
        </div>
    );
}

export function HealthView({ cameras = [] }) {
    const { t } = useI18n();
    const [search, setSearch] = useState('');
    const [filter, setFilter] = useState('all');
    const [sort, setSort] = useState('problems');
    const [expandedStream, setExpandedStream] = useState(null);
    const toggleExpanded = useCallback(
        (name) => setExpandedStream(current => (current === name ? null : name)), []);
    const previousStreams = useRef(new Map());

    const { data: health, isLoading, error } = useQuery(
        ['streamHealth'],
        '/api/health?sparklines=true',
        { timeout: 10000, retries: 1 },
        // Live data: refetch every time the tab opens instead of showing the cached
        // result (fresh for 5 minutes by default) until the first interval tick.
        // Polling stops while the browser tab is hidden and catches up as soon
        // as it is shown again.
        { refetchInterval: 5000, refetchIntervalInBackground: false, refetchOnWindowFocus: true, staleTime: 0 }
    );

    // The server lists cameras in the order they were registered; show them by
    // name. A camera whose data is the same as last poll keeps its old object,
    // so its memoised card is skipped. "Last frame … ago" is counted from now,
    // so it is part of the comparison too.
    const streamsDetail = useMemo(() => {
        const reused = new Map();
        const list = (health?.streams_detail || []).map(stream => {
            const ago = Object.values(stream.profiles || { main: stream }).map(p => formatTimeAgo(p.last_frame_ts));
            const key = JSON.stringify([stream, ago]);
            const last = previousStreams.current.get(stream.name);
            const kept = last && last.key === key ? last : { key, stream };
            reused.set(stream.name, kept);
            return kept.stream;
        });
        previousStreams.current = reused;
        return list.sort((a, b) => nameCollator.compare(String(a.name || ''), String(b.name || '')));
    }, [health?.streams_detail]);

    const terms = useMemo(() => parseCameraSearch(search), [search]);
    // The health data has no address or tags: search the camera list's entry
    const found = useMemo(() => {
        if (!terms.length) return streamsDetail;
        const byName = new Map(cameras.map(camera => [camera.name, camera]));
        return streamsDetail.filter(stream => matchCameraSearch(byName.get(stream.name) || stream, terms));
    }, [streamsDetail, cameras, terms]);
    const visible = found.filter(HEALTH_FILTERS[filter]);
    if (sort === 'problems') visible.sort(compareProblems); // equal ones stay in name order

    if (isLoading && !health) {
        return (
            <div>
                <div class="text-muted-foreground">{t('streamHealth.loading')}</div>
            </div>
        );
    }

    if (error && !health) {
        return (
            <div>
                <div class="text-destructive">{t('streamHealth.error')}</div>
            </div>
        );
    }

    return (
        <div>
            <FleetSummary health={health} />
            {/* Stream Health Cards Grid */}
            {streamsDetail.length === 0 ? (
                <div class="text-center text-muted-foreground py-12">
                    {t('streamHealth.noStreams')}
                </div>
            ) : (
                <>
                <div class="pill-row page-strip mb-3 flex flex-wrap items-center gap-3">
                    <CameraSearch value={search} onChange={setSearch} testId="health-search" />
                    <div class="max-w-full overflow-x-auto">
                        <SegmentedControl
                            label={t('streamHealth.filter')}
                            value={filter}
                            onChange={setFilter}
                            options={Object.entries(HEALTH_FILTERS).map(([value, matches]) => ({
                                value, label: `${t(`streamHealth.filter.${value}`)} ${found.filter(matches).length}`,
                            }))}
                        />
                    </div>
                    <Select size="sm" class="!w-auto lg:ml-auto" aria-label={t('streamHealth.sort')} value={sort}
                        onChange={(event) => setSort(event.currentTarget.value)}>
                        <option value="problems">{t('streamHealth.sort.problems')}</option>
                        <option value="name">{t('streamHealth.sort.name')}</option>
                    </Select>
                </div>
                {visible.length === 0 && (
                    <div class="text-center text-muted-foreground py-12" data-testid="health-no-match">
                        {t('streamHealth.noMatch')}{' '}
                        <button type="button" class="font-medium text-primary hover:underline"
                            onClick={() => { setSearch(''); setFilter('all'); }}>
                            {t('streamHealth.showAll')}
                        </button>
                    </div>
                )}
                <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                    {visible.map(stream => (
                        <StreamCardSlot
                            key={stream.name}
                            stream={stream}
                            expanded={expandedStream === stream.name}
                            onToggle={toggleExpanded}
                        />
                    ))}
                </div>
                </>
            )}
        </div>
    );
}
