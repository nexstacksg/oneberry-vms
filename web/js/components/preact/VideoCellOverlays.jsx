const STREAM_STATUS_STYLE_MAP = {
  Running: 'hsl(var(--success) / 0.9)',
  Starting: 'hsl(var(--warning) / 0.9)',
  Reconnecting: 'hsl(var(--warning) / 0.9)',
  Error: 'hsl(var(--danger) / 0.9)',
  Stopping: 'hsl(var(--warning) / 0.9)',
  default: 'hsl(var(--data-motion) / 0.9)'
};

function getStreamStatusColor(status) {
  return STREAM_STATUS_STYLE_MAP[status] || STREAM_STATUS_STYLE_MAP.default;
}

function getStreamStatusText(t, status) {
  return status === 'Running' ? t('streams.running')
    : status === 'Starting' ? t('streams.starting')
    : status === 'Reconnecting' ? t('streams.reconnecting')
    : status === 'Error' ? t('streams.error')
    : status === 'Stopping' ? t('streams.stopping')
    : status === 'Stopped' ? t('streams.stopped')
    : (status || t('common.unknown'));
}

const WEAK_CONNECTION_COLORS = {
  fair: 'hsl(var(--warning))',
  poor: 'hsl(var(--warning))',
  bad: 'hsl(var(--danger))'
};

/**
 * Camera name, shown while the tile is hovered (styles: .stream-name-overlay).
 * Its one dot is the camera's status, or the connection quality when a running
 * camera's connection is weak.
 * showStatus: false in playback, where the camera's live status says nothing
 */
export function StreamStatusBadge({ stream, t, show = true, showStatus = true, isPlaying = false, connectionQuality }) {
  if (!show) {
    return null;
  }

  const status = stream?.status;
  const weakColor = status === 'Running' && isPlaying ? WEAK_CONNECTION_COLORS[connectionQuality] : undefined;

  return (
    <div className="stream-name-overlay">
      {showStatus && (
        <i
          role="img"
          aria-label={weakColor
            ? t('live.connectionQuality', { quality: t(`live.connectionQuality.${connectionQuality}`) })
            : `${t('streams.streamStatus')}: ${getStreamStatusText(t, status)}`}
          style={{ backgroundColor: weakColor || getStreamStatusColor(status) }}
        />
      )}
      <span>{stream?.name}</span>
    </div>
  );
}

export function PrivacyModeOverlays({
  showPrivacyConfirm,
  privacyActive,
  isTogglingEnabled,
  onPauseForPrivacy,
  onResumeFromPrivacy,
  onCancelPause,
  t,
}) {
  return (
    <>
      {showPrivacyConfirm && (
        <div style={{
          position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
          backgroundColor: 'hsl(var(--overlay) / 0.75)', zIndex: 20,
          display: 'flex', flexDirection: 'column',
          alignItems: 'center', justifyContent: 'center', gap: '12px',
          padding: '16px', textAlign: 'center'
        }}>
          <p style={{ color: 'white', fontSize: '14px', maxWidth: '240px', lineHeight: '1.4' }}>
            {t('live.pauseForPrivacyConfirm')}
          </p>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              onClick={onPauseForPrivacy}
              disabled={isTogglingEnabled}
              style={{
                padding: '6px 16px', backgroundColor: 'hsl(var(--on-overlay))', color: 'hsl(var(--overlay))',
                border: 'none', borderRadius: '4px', cursor: 'pointer', fontWeight: 'bold', fontSize: '13px'
              }}
            >
              {t('live.pauseForPrivacy')}
            </button>
            <button
              onClick={onCancelPause}
              style={{
                padding: '6px 16px', backgroundColor: 'hsl(var(--on-overlay) / 0.2)', color: 'white',
                border: '1px solid hsl(var(--on-overlay) / 0.4)', borderRadius: '4px', cursor: 'pointer', fontSize: '13px'
              }}
            >
              {t('common.cancel')}
            </button>
          </div>
        </div>
      )}

      {privacyActive && (
        <div style={{
          position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
          backgroundColor: 'hsl(var(--overlay) / 0.85)', zIndex: 15,
          display: 'flex', flexDirection: 'column',
          alignItems: 'center', justifyContent: 'center', gap: '12px'
        }}>
          <svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="hsl(var(--on-overlay) / 0.5)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/>
            <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/>
            <line x1="1" y1="1" x2="23" y2="23"/>
          </svg>
          <p style={{ color: 'hsl(var(--on-overlay) / 0.7)', fontSize: '14px' }}>{t('live.streamPausedForPrivacy')}</p>
          <button
            onClick={onResumeFromPrivacy}
            disabled={isTogglingEnabled}
            style={{
              padding: '6px 16px', backgroundColor: 'hsl(var(--on-overlay))', color: 'hsl(var(--overlay))',
              border: 'none', borderRadius: '4px', cursor: 'pointer', fontWeight: 'bold', fontSize: '13px'
            }}
          >
            {t('live.resumeStream')}
          </button>
        </div>
      )}
    </>
  );
}
