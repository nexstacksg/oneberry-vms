/**
 * HealthView - Stream Health monitoring page
 * Shows fleet summary, per-stream health cards with sparklines
 */
import { useState } from 'preact/hooks';
import { useQuery } from '../../../../query-client.js';
import { useI18n } from '../../../../i18n.js';
import { formatExpectedFps } from '../ProfileMetadata.jsx';
import { formatBytes } from '../../system/SystemUtils.js';
import { Sparkline } from './Sparkline.jsx';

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

function StreamCard({ stream, expanded, onToggle }) {
    const { t } = useI18n();

    return (
        <div class="ui-card p-4 cursor-pointer hover:shadow-md transition-shadow"
             onClick={onToggle}>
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
}

function FleetSummary({ health }) {
    const { t } = useI18n();
    const streams = health?.streams || { total: 0, up: 0, degraded: 0, down: 0 };
    const storage = health?.storage || {};
    const overallStatus = health?.status || 'healthy';
    const storagePercent = storage.used_bytes && storage.available_bytes
        ? ((storage.used_bytes / (storage.used_bytes + storage.available_bytes)) * 100).toFixed(1)
        : 0;

    return (
        <div class="ui-card p-4 mb-6">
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

export function HealthView() {
    const { t } = useI18n();
    const [expandedStream, setExpandedStream] = useState(null);

    const { data: health, isLoading, error } = useQuery(
        ['streamHealth'],
        '/api/health?sparklines=true',
        { timeout: 10000, retries: 1 },
        // Live data: refetch every time the tab opens instead of showing the cached
        // result (fresh for 5 minutes by default) until the first interval tick
        { refetchInterval: 5000, staleTime: 0 }
    );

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

    const streamsDetail = health?.streams_detail || [];
    return (
        <div>
            <FleetSummary health={health} />
            {/* Stream Health Cards Grid */}
            {streamsDetail.length === 0 ? (
                <div class="text-center text-muted-foreground py-12">
                    {t('streamHealth.noStreams')}
                </div>
            ) : (
                <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                    {streamsDetail.map(stream => (
                        <StreamCard
                            key={stream.name}
                            stream={stream}
                            expanded={expandedStream === stream.name}
                            onToggle={() => setExpandedStream(
                                expandedStream === stream.name ? null : stream.name
                            )}
                        />
                    ))}
                </div>
            )}
        </div>
    );
}
