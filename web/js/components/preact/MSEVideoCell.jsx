/**
 * MSEVideoCell Component
 * A self-contained component for displaying an MSE (Media Source Extensions) video stream
 * using WebSocket connection to go2rtc for low-latency streaming
 */

import { useState, useEffect, useRef } from 'preact/hooks';
import { DetectionOverlay } from './DetectionOverlay.jsx';
import { SnapshotButton } from './SnapshotManager.jsx';
import { showStatusMessage } from './ToastContainer.jsx';
import { PTZControls } from './PTZControls.jsx';
import { useI18n } from '../../i18n.js';
import { useQueryClient } from '../../query-client.js';
import { createPlayerTelemetry } from '../../utils/player-telemetry.js';
import { StreamQualitySelector } from './StreamQualitySelector.jsx';
import { useItemQuality } from './useItemQuality.js';
import { captureVideoSnapshot, createPrivacyHandlers } from './video-cell-helpers.js';
import { PrivacyModeOverlays } from './VideoCellOverlays.jsx';
import { getForcedAspectVideoStyle } from '../../utils/aspect-ratio-utils.js';
import { LivePreviewPoster } from './LivePreviewPoster.jsx';
import { LiveProgress } from './LiveProgress.jsx';
import { LiveVideos } from './LiveVideos.jsx';
import { TileHealth } from './TileHealth.jsx';
import { useLivePlayer } from './useLivePlayer.js';

/**
 * MSEVideoCell component
 * @param {Object} props - Component props
 * @param {Object} props.stream - Stream object
 * @param {Function} props.onToggleFullscreen - Fullscreen toggle handler
 * @param {string} props.streamId - Stream ID for stable reference
 * @param {number} props.initDelay - Delay in ms before initializing MSE (for staggered loading)
 * @returns {JSX.Element} MSEVideoCell component
 */
export function MSEVideoCell({
  stream,
  streamId,
  onToggleFullscreen,
  initDelay = 0,
  showControls = true,
  globalShowDetections = true,
  isPageFullscreen = false,
  forcedAspectRatio = 'auto',
  onVideoDimensions,
  itemQuality = 'auto',
  onItemQualityChange,
  isOnlyItem = false,
  visibleTileCount,
  isFocused = false,
  isReleased = false
}) {
  const forcedVideoStyle = getForcedAspectVideoStyle(forcedAspectRatio);
  const { t } = useI18n();
  const queryClient = useQueryClient();

  // Component state
  // Item resolution when the layout does not keep it (no onItemQualityChange)
  const [localItemQuality, setLocalItemQuality] = useState('auto');
  // PTZ controls state
  const [showPTZControls, setShowPTZControls] = useState(false);

  // Privacy mode state
  const [showPrivacyConfirm, setShowPrivacyConfirm] = useState(false);
  const [privacyActive, setPrivacyActive] = useState(!!stream.privacy_mode);
  useEffect(() => { setPrivacyActive(!!stream.privacy_mode); }, [stream.privacy_mode]);
  const [isTogglingEnabled, setIsTogglingEnabled] = useState(false);

  // Detection overlay visibility state (per-camera toggle, constrained by global toggle)
  const [localShowDetections, setLocalShowDetections] = useState(true);
  const showDetections = globalShowDetections && localShowDetections;

  // Refs
  const cellRef = useRef(null);
  // Which stream to play: the tile's Auto/High/Low setting (Nx Witness style).
  const {
    hasLowQuality,
    itemQuality: tileItemQuality,
    effectiveQuality,
    selectedStreamSource,
    qualityPending,
  } = useItemQuality(stream, {
    itemQuality: onItemQualityChange ? itemQuality : localItemQuality,
    isOnlyItem,
    isFullscreen: isFocused,
    visibleTileCount,
    sizeRef: cellRef,
  });
  const handleItemQualityChange = (quality) => {
    if (onItemQualityChange) {
      onItemQualityChange(quality);
    } else {
      setLocalItemQuality(quality);
    }
  };
  const detectionOverlayRef = useRef(null);

  const { state: live, playerRef, videosRef, stillRef } = useLivePlayer(stream, {
    quality: effectiveQuality,
    canSwitch: hasLowQuality && tileItemQuality === 'auto',
    isReady: !qualityPending,
    isActive: !isReleased && !privacyActive && stream.enabled !== false,
    keepPicture: !privacyActive,
    inactiveReason: privacyActive ? 'health.reason.privacy' : 'health.reason.released',
    isFirst: isFocused,
    transport: 'mse',
    delay: initDelay,
  });
  const isPlaying = live.isLive;
  const [videoRef] = useState(() => ({ get current() { return playerRef.current?.video || null; } }));

  const { handlePauseForPrivacy, handleResumeFromPrivacy } = createPrivacyHandlers({
    stream,
    t,
    queryClient,
    setIsTogglingEnabled,
    setPrivacyActive,
    setShowPrivacyConfirm,
  });

  /**
   * Handle snapshot button click
   */
  const handleSnapshot = () => captureVideoSnapshot({
    videoElement: videoRef.current,
    detectionOverlay: detectionOverlayRef.current,
    streamName: stream.name,
    t,
  });

  // Player telemetry (TTFF, rebuffer tracking)
  const telemetryRef = useRef(null);
  useEffect(() => {
    if (!stream?.name) return undefined;
    telemetryRef.current = createPlayerTelemetry(stream.name, 'mse');
    return () => telemetryRef.current.destroy();
  }, [stream?.name]);
  useEffect(() => {
    if (live.state === 'streaming') {
      telemetryRef.current?.recordFirstFrame();
      telemetryRef.current?.recordRebufferEnd();
    } else if (live.state === 'stalled') {
      telemetryRef.current?.recordRebufferStart();
    }
  }, [live.state]);

  return (
    <div
      className="video-cell"
      data-stream-name={stream.name}
      data-stream-id={streamId}
      ref={cellRef}
      style={{
        position: 'relative',
        pointerEvents: 'auto',
        zIndex: 1,
        containerType: Object.keys(forcedVideoStyle).length > 0 ? 'size' : undefined
      }}
    >
      <LiveVideos
        streamId={streamId}
        videosRef={videosRef}
        stillRef={stillRef}
        transport="mse"
        onVideoDimensions={(width, height) => onVideoDimensions?.(stream.name, width, height)}
        onDblClick={(event) => onToggleFullscreen(stream.name, event, cellRef.current)}
        style={forcedVideoStyle}
      />

      <LivePreviewPoster
        streamSource={selectedStreamSource || stream.name}
        visible={!live.hasPicture && live.state === 'connecting'}
        delay={0}
      />

      {/* Detection overlay component */}
      {/* Deferred for this version: detection UI hidden, backend kept */}
      {
      // {stream.detection_based_recording && stream.detection_model && showDetections && (
      //   <DetectionOverlay
      //     ref={detectionOverlayRef}
      //     streamName={stream.name}
      //     videoRef={videoRef}
      //     enabled={isPlaying}
      //     detectionModel={stream.detection_model}
      //   />
      // )}
      }

      {!privacyActive && (
        <>
          <LiveProgress live={live} onRetry={() => playerRef.current?.retry()} />
        </>
      )}
      <TileHealth stream={stream} player={live} />

      {/* Control buttons overlay */}
      {showControls && isPlaying && (
        <div
          className="stream-controls"
          style={{
            position: 'absolute',
            bottom: '8px',
            right: '8px',
            display: 'flex',
            gap: '8px',
            zIndex: 10
          }}
        >
          {hasLowQuality && (
            <StreamQualitySelector
              value={tileItemQuality}
              effectiveQuality={effectiveQuality}
              onChange={handleItemQualityChange}
            />
          )}

          {/* Snapshot button */}
          <SnapshotButton streamId={streamId} streamName={stream.name} onSnapshot={handleSnapshot} />

          {/* Pause for privacy button */}
          <button
            type="button"
            className="privacy-btn"
            title={t('live.pauseForPrivacy')}
            onClick={() => setShowPrivacyConfirm(true)}
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M18.36 6.64a9 9 0 1 1-12.72 0"/>
              <line x1="12" y1="2" x2="12" y2="12"/>
            </svg>
          </button>

          {/* Detection overlay toggle button */}
          {/* Deferred for this version: detection UI hidden, backend kept */}
          {
          // {stream.detection_based_recording && stream.detection_model && isPlaying && (
          //   <button
          //     className={`detection-toggle-btn ${showDetections ? 'active' : ''}`}
          //   title={showDetections ? t('live.hideDetections') : t('live.showDetections')}
          //     onClick={() => setLocalShowDetections(!localShowDetections)}
          //     style={{
          //       padding: '8px 12px',
          //       backgroundColor: 'hsl(var(--overlay) / 0.7)',
          //       color: 'white',
          //       border: 'none',
          //       borderRadius: '4px',
          //       cursor: 'pointer',
          //       fontSize: '14px',
          //       fontWeight: 'bold',
          //       boxShadow: '0 2px 4px hsl(var(--overlay) / 0.3)',
          //       transition: 'background-color 0.2s ease'
          //     }}
          //   >
          //     {showDetections ? (
          //       <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          //         <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
          //         <circle cx="12" cy="12" r="3"/>
          //       </svg>
          //     ) : (
          //       <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          //         <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/>
          //         <line x1="1" y1="1" x2="23" y2="23"/>
          //       </svg>
          //     )}
          //   </button>
          // )}
          }

          {/* PTZ toggle button */}
          {stream.ptz_type && stream.ptz_type !== 'none' && (
            <button
              className={`ptz-toggle-btn ${showPTZControls ? 'active' : ''}`}
              onClick={() => setShowPTZControls(!showPTZControls)}
              title={t('live.togglePtzControls')}
            >
              PTZ
            </button>
          )}


          {/* Fullscreen button */}
          <button
            className="fullscreen-btn"
            onClick={(e) => onToggleFullscreen(stream.name, e, cellRef.current)}
            title={t('live.toggleFullscreen')}
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"></path></svg>
          </button>
        </div>
      )}

      {/* PTZ Controls */}
      {showPTZControls && stream.ptz_type && stream.ptz_type !== 'none' && (
        <PTZControls
          streamName={stream.name}
          ptzType={stream.ptz_type}
          onClose={() => setShowPTZControls(false)}
        />
      )}

      <PrivacyModeOverlays
        showPrivacyConfirm={showPrivacyConfirm}
        privacyActive={privacyActive}
        isTogglingEnabled={isTogglingEnabled}
        onPauseForPrivacy={handlePauseForPrivacy}
        onResumeFromPrivacy={handleResumeFromPrivacy}
        onCancelPause={() => setShowPrivacyConfirm(false)}
        t={t}
      />

    </div>
  );
}
