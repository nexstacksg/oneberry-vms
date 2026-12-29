/**
 * WebRTCVideoCell Component
 * A self-contained component for displaying a WebRTC video stream
 * with optional two-way audio (backchannel) support
 */

import { useState, useEffect, useRef, useCallback } from 'preact/hooks';
import { DetectionOverlay } from './DetectionOverlay.jsx';
import { SnapshotButton } from './SnapshotManager.jsx';
import { PTZControls } from './PTZControls.jsx';
import { ConfirmDialog } from './UI.jsx';
import { useI18n } from '../../i18n.js';
import { useQueryClient } from '../../query-client.js';
import { createPlayerTelemetry } from '../../utils/player-telemetry.js';
import { StreamQualitySelector } from './StreamQualitySelector.jsx';
import { useItemQuality } from './useItemQuality.js';
import { captureVideoSnapshot, createPrivacyHandlers } from './video-cell-helpers.js';
import { getForcedAspectVideoStyle } from '../../utils/aspect-ratio-utils.js';
import { PrivacyModeOverlays } from './VideoCellOverlays.jsx';
import { LivePreviewPoster } from './LivePreviewPoster.jsx';
import { LiveVideos } from './LiveVideos.jsx';
import { ExpandButton } from './ExpandButton.jsx';
import { TileHealth } from './TileHealth.jsx';
import { LiveProgress } from './LiveProgress.jsx';
import { useLivePlayer } from './useLivePlayer.js';

// Connection quality classification thresholds
// Packet loss values are percentages (0-100), RTT and jitter are in seconds.
const CONNECTION_QUALITY_THRESHOLDS = {
  good: {
    maxLossPercent: 2,
    maxRttSeconds: 0.1,
    maxJitterSeconds: 0.03
  },
  fair: {
    maxLossPercent: 5,
    maxRttSeconds: 0.3,
    maxJitterSeconds: 0.1
  },
  poor: {
    maxLossPercent: 15,
    maxRttSeconds: 1
  }
};

function rateConnection(stats) {
  let lost = 0;
  let received = 0;
  let rtt = 0;
  let jitter = 0;
  stats.forEach((report) => {
    if (report.type === 'inbound-rtp' && report.kind === 'video') {
      lost = report.packetsLost || 0;
      received = report.packetsReceived || 0;
      jitter = report.jitter || 0;
    }
    if (report.type === 'candidate-pair' && report.state === 'succeeded') rtt = report.currentRoundTripTime || 0;
  });
  if (!received) return 'unknown';
  const loss = (lost / (received + lost)) * 100;
  const { good, fair, poor } = CONNECTION_QUALITY_THRESHOLDS;
  if (loss < good.maxLossPercent && rtt < good.maxRttSeconds && jitter < good.maxJitterSeconds) return 'good';
  if (loss < fair.maxLossPercent && rtt < fair.maxRttSeconds && jitter < fair.maxJitterSeconds) return 'fair';
  return loss < poor.maxLossPercent && rtt < poor.maxRttSeconds ? 'poor' : 'bad';
}

/**
 * WebRTCVideoCell component
 * @param {Object} props - Component props
 * @param {Object} props.stream - Stream object
 * @param {Function} props.onToggleFullscreen - Expands the tile, or shows all again
 * @param {string} props.streamId - Stream ID for stable reference
 * @param {string} [props.forcedAspectRatio] - Show the picture with this shape ("16:9"…), or "auto"
 * @param {Function} [props.onVideoDimensions] - (streamName, width, height) when the picture size is known
 * @param {string} [props.itemQuality] - This tile's resolution: 'auto' (by tile size), 'high' or 'low'
 * @param {Function} [props.onItemQualityChange] - Called when the user changes the tile's resolution
 * @param {boolean} [props.isOnlyItem] - The only camera on the layout (Auto then uses high quality)
 * @param {number} [props.visibleTileCount] - Live cameras on screen (Auto then weighs the whole wall)
 * @param {boolean} [props.isFocused] - Looked at alone
 * @param {boolean} [props.isReleased] - Out of sight for a while: gives up its connection
 * @returns {JSX.Element} WebRTCVideoCell component
 */
export function WebRTCVideoCell({
  stream,
  streamId,
  onToggleFullscreen,
  initDelay = 0,
  showControls = true,
  globalShowDetections = true,
  forcedAspectRatio = 'auto',
  onVideoDimensions,
  itemQuality = 'auto',
  onItemQualityChange,
  isOnlyItem = false,
  visibleTileCount,
  isFocused = false,
  isReleased = false,
  // Set where one sound control serves all tiles; otherwise the tile has its own
  soundOn
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const forcedVideoStyle = getForcedAspectVideoStyle(forcedAspectRatio);
  const hasForcedAspect = Object.keys(forcedVideoStyle).length > 0;
  // Component state
  // Item resolution when the layout does not keep it (no onItemQualityChange)
  const [localItemQuality, setLocalItemQuality] = useState('auto');
  const [connectionQuality, setConnectionQuality] = useState('unknown'); // 'unknown', 'good', 'fair', 'poor', 'bad'
  const [showRefreshConfirm, setShowRefreshConfirm] = useState(false);

  // Backchannel (two-way audio) state
  const [isTalking, setIsTalking] = useState(false);
  const [microphoneError, setMicrophoneError] = useState(null);
  const [audioLevel, setAudioLevel] = useState(0);
  const [talkMode, setTalkMode] = useState('ptt'); // 'ptt' (push-to-talk) or 'toggle'

  // Audio playback state (for hearing audio from camera)
  const [audioEnabled, setAudioEnabled] = useState(Boolean(soundOn));
  const hasSharedSound = soundOn !== undefined;
  useEffect(() => {
    if (hasSharedSound) setAudioEnabled(soundOn);
  }, [hasSharedSound, soundOn]);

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
  // Which stream to play: the tile's Auto/High/Low setting (Nx Witness style)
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

  const {
    state: live, playerRef, videosRef, stillRef,
  } = useLivePlayer(stream, {
    quality: effectiveQuality,
    canSwitch: hasLowQuality && tileItemQuality === 'auto',
    isReady: !qualityPending,
    isActive: !isReleased && !privacyActive && stream.enabled !== false,
    keepPicture: !privacyActive,
    inactiveReason: privacyActive ? 'health.reason.privacy' : 'health.reason.released',
    isFirst: isFocused,
    soundOn: audioEnabled,
    delay: initDelay,
  });
  const isPlaying = live.isLive;
  // The video on screen: the player swaps two of them
  const [videoRef] = useState(() => ({ get current() { return playerRef.current?.video || null; } }));
  const handleItemQualityChange = (quality) => {
    if (onItemQualityChange) {
      onItemQualityChange(quality);
    } else {
      setLocalItemQuality(quality);
    }
  };
  const detectionOverlayRef = useRef(null);
  const localStreamRef = useRef(null);
  const audioContextRef = useRef(null);
  const analyserRef = useRef(null);
  const audioLevelIntervalRef = useRef(null);

  /**
   * Refresh the stream's go2rtc registration
   * This is useful when WebRTC connections fail due to stale go2rtc state
   * @returns {Promise<boolean>} true if refresh was successful
   */
  const refreshStreamRegistration = async () => {
    if (!stream?.name) {
      console.warn('Cannot refresh stream: no stream name');
      return false;
    }

    try {
      console.log(`Refreshing go2rtc registration for stream ${stream.name}`);
      const response = await fetch(`/api/streams/${encodeURIComponent(stream.name)}/refresh`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
      });

      if (response.ok) {
        const data = await response.json();
        console.log(`Successfully refreshed go2rtc registration for stream ${stream.name}:`, data);
        return true;
      } else {
        const errorText = await response.text();
        console.warn(`Failed to refresh stream ${stream.name}: ${response.status} - ${errorText}`);
        return false;
      }
    } catch (err) {
      console.error(`Error refreshing stream ${stream.name}:`, err);
      return false;
    }
  };

  // Handle retry button click
  // reregister: also re-register the stream in go2rtc. That drops the
  // recording and every other viewer of this camera for a moment, so the
  // error overlay's Retry does it only when go2rtc lost the stream.
  const handleRetry = async ({ reregister = true } = {}) => {
    console.log(`Retry requested for stream ${stream?.name}`);

    if (reregister === true) {
      // Refresh the stream's go2rtc registration before retrying
      // This helps recover from stale go2rtc state that causes WebRTC failures
      await refreshStreamRegistration();

      // Delay to allow go2rtc to fully re-register the stream (longer for slow devices)
      await new Promise(resolve => setTimeout(resolve, 2000));
    }

    playerRef.current?.retry();
  };

  const { handlePauseForPrivacy, handleResumeFromPrivacy } = createPrivacyHandlers({
    stream,
    t,
    queryClient,
    setIsTogglingEnabled,
    setPrivacyActive,
    setShowPrivacyConfirm,
  });

  const handleSnapshot = () => captureVideoSnapshot({
    videoElement: videoRef.current,
    detectionOverlay: detectionOverlayRef.current,
    streamName: stream.name,
    t,
  });

  // Start audio level monitoring
  const startAudioLevelMonitoring = useCallback((localStream) => {
    try {
      // Create audio context and analyser for level monitoring
      const audioContext = new (window.AudioContext || window.webkitAudioContext)();
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;

      const source = audioContext.createMediaStreamSource(localStream);
      source.connect(analyser);

      audioContextRef.current = audioContext;
      analyserRef.current = analyser;

      // Start monitoring audio levels
      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      audioLevelIntervalRef.current = setInterval(() => {
        if (analyserRef.current) {
          analyserRef.current.getByteFrequencyData(dataArray);
          // Calculate average level
          const average = dataArray.reduce((a, b) => a + b, 0) / dataArray.length;
          // Normalize to 0-100
          setAudioLevel(Math.min(100, Math.round((average / 128) * 100)));
        }
      }, 50);
    } catch (err) {
      console.warn('Failed to start audio level monitoring:', err);
    }
  }, []);

  // Stop audio level monitoring
  const stopAudioLevelMonitoring = useCallback(() => {
    if (audioLevelIntervalRef.current) {
      clearInterval(audioLevelIntervalRef.current);
      audioLevelIntervalRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close().catch((err) => {
        // Log close errors to aid diagnosis of audio cleanup issues
        console.error('Failed to close AudioContext:', err);
      });
      audioContextRef.current = null;
    }
    analyserRef.current = null;
    setAudioLevel(0);
  }, []);

  // Start push-to-talk (acquire microphone and send audio)
  const startTalking = useCallback(async () => {
    if (!stream.backchannel_enabled || !playerRef.current?.connection?.audioSender) {
      console.warn('Backchannel not enabled or audio sender not available');
      return;
    }

    try {
      setMicrophoneError(null);

      // Request microphone access
      console.log(`Requesting microphone access for backchannel on stream ${stream.name}`);
      const localStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });

      localStreamRef.current = localStream;

      // Start audio level monitoring
      startAudioLevelMonitoring(localStream);

      // Get the audio track and replace the sender's track
      const audioTrack = localStream.getAudioTracks()[0];
      const sender = playerRef.current?.connection?.audioSender;
      if (audioTrack && sender) {
        await sender.replaceTrack(audioTrack);
        console.log(`Started sending audio for backchannel on stream ${stream.name}`);
        setIsTalking(true);
      }
    } catch (err) {
      console.error(`Failed to start backchannel audio for stream ${stream.name}:`, err);

      if (err.name === 'NotAllowedError') {
        setMicrophoneError(t('live.microphoneAccessDenied'));
      } else if (err.name === 'NotFoundError') {
        setMicrophoneError(t('live.noMicrophoneFound'));
      } else {
        setMicrophoneError(t('live.microphoneErrorWithMessage', { message: err.message }));
      }
    }
  }, [stream, startAudioLevelMonitoring, t]);

  // Stop push-to-talk (stop sending audio)
  const stopTalking = useCallback(async () => {
    if (!stream.backchannel_enabled) return;

    try {
      // Stop audio level monitoring
      stopAudioLevelMonitoring();

      // Stop the local audio track
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach(track => track.stop());
        localStreamRef.current = null;
      }

      // Replace the sender's track with null to stop sending
      const sender = playerRef.current?.connection?.audioSender;
      if (sender) {
        await sender.replaceTrack(null);
        console.log(`Stopped sending audio for backchannel on stream ${stream.name}`);
      }

      setIsTalking(false);
    } catch (err) {
      console.error(`Failed to stop backchannel audio for stream ${stream.name}:`, err);
    }
  }, [stream, stopAudioLevelMonitoring]);

  // Toggle talk mode handler
  const handleTalkToggle = useCallback(() => {
    if (talkMode === 'toggle') {
      if (isTalking) {
        stopTalking();
      } else {
        startTalking();
      }
    }
  }, [talkMode, isTalking, startTalking, stopTalking]);

  // Another connection, or none: the microphone belonged to the last one
  useEffect(() => () => { stopTalking(); }, [live.isLive, live.activeSlot]);

  // How good the connection is, shown next to the camera name when it is weak
  useEffect(() => {
    if (!isPlaying) return undefined;
    const timer = setInterval(async () => {
      const stats = await playerRef.current?.connection?.pc?.getStats().catch(() => null);
      if (stats) setConnectionQuality(rateConnection(stats));
    }, 10000);
    return () => clearInterval(timer);
  }, [isPlaying]);

  // Player telemetry (TTFF, rebuffer, WebRTC RTT tracking)
  const telemetryRef = useRef(null);
  useEffect(() => {
    if (!stream?.name) return undefined;
    const telemetry = createPlayerTelemetry(stream.name, 'webrtc');
    telemetryRef.current = telemetry;
    const rttInterval = setInterval(() => {
      playerRef.current?.connection?.pc?.getStats().then((stats) => {
        stats.forEach((report) => {
          if (report.type === 'candidate-pair' && report.state === 'succeeded' && report.currentRoundTripTime) {
            telemetry.updateRtt(report.currentRoundTripTime * 1000); // Convert to ms
          }
        });
      }).catch(() => {});
    }, 5000);
    return () => {
      clearInterval(rttInterval);
      telemetry.destroy();
    };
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
        display: 'block',
        overflow: 'hidden',
        // A forced picture shape is sized against the cell
        containerType: hasForcedAspect ? 'size' : undefined
      }}
    >
      <LiveVideos
        streamId={streamId}
        videosRef={videosRef}
        stillRef={stillRef}
        transport={live.transport}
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

      {/* Camera name; its dot also shows a weak connection */}
      {/* Stream controls */}
      {showControls && (
        <div
          className="stream-controls"
          style={{
            position: 'absolute',
            right: '10px',
            bottom: '10px',
            display: 'flex',
            gap: '10px',
            zIndex: 5,
            background: 'hsl(var(--overlay) / 0.5)',
            padding: '5px',
            borderRadius: '4px'
          }}
        >
        {hasLowQuality && (
            <StreamQualitySelector
              value={tileItemQuality}
              effectiveQuality={effectiveQuality}
              onChange={handleItemQualityChange}
            />
        )}
        <SnapshotButton
          streamId={streamId}
          streamName={stream.name}
          onSnapshot={handleSnapshot}
        />
        {/* Pause for privacy button */}
        <button
          type="button"
          className="privacy-btn"
          title={t('live.pauseForPrivacy')}
          onClick={() => setShowPrivacyConfirm(true)}
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M18.36 6.64a9 9 0 1 1-12.72 0"/>
            <line x1="12" y1="2" x2="12" y2="12"/>
          </svg>
        </button>
        {/* Audio playback toggle button (for hearing camera audio) */}
        {isPlaying && !hasSharedSound && (
          <button
            className={`audio-toggle-btn ${audioEnabled ? 'active' : ''}`}
            title={audioEnabled ? t('live.muteCameraAudio') : t('live.unmuteCameraAudio')}
            onClick={() => setAudioEnabled(!audioEnabled)}
          >
            {/* Speaker icon - different icon based on muted state */}
            {audioEnabled ? (
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>
              </svg>
            ) : (
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
                <line x1="23" y1="9" x2="17" y2="15"></line>
                <line x1="17" y1="9" x2="23" y2="15"></line>
              </svg>
            )}
          </button>
        )}
        {/* Two-way audio controls for backchannel */}
        {stream.backchannel_enabled && isPlaying && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px', position: 'relative' }}>
            {/* Mode toggle button */}
            <button
              className="talk-mode-btn"
              title={talkMode === 'ptt' ? t('live.switchToToggleMode') : t('live.switchToPushToTalkMode')}
              onClick={() => setTalkMode(talkMode === 'ptt' ? 'toggle' : 'ptt')}
            >
              {talkMode === 'ptt' ? 'PTT' : 'TOG'}
            </button>
            {/* Main microphone button */}
            <button
              className={`ptt-btn ${isTalking ? 'talking' : ''}`}
              title={talkMode === 'ptt'
                ? (isTalking ? t('live.releaseToStopTalking') : t('live.holdToTalk'))
                : (isTalking ? t('live.clickToStopTalking') : t('live.clickToStartTalking'))}
              onMouseDown={talkMode === 'ptt' ? startTalking : undefined}
              onMouseUp={talkMode === 'ptt' ? stopTalking : undefined}
              onMouseLeave={talkMode === 'ptt' ? stopTalking : undefined}
              onTouchStart={talkMode === 'ptt' ? (e) => { e.preventDefault(); startTalking(); } : undefined}
              onTouchEnd={talkMode === 'ptt' ? (e) => { e.preventDefault(); stopTalking(); } : undefined}
              onClick={talkMode === 'toggle' ? handleTalkToggle : undefined}
            >
              {/* Microphone icon */}
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill={isTalking ? 'white' : 'none'} stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"></path>
                <path d="M19 10v2a7 7 0 0 1-14 0v-2"></path>
                <line x1="12" x2="12" y1="19" y2="22"></line>
              </svg>
              {/* Audio level indicator */}
              {isTalking && audioLevel > 0 && (
                <div
                  style={{
                    position: 'absolute',
                    bottom: '-4px',
                    left: '50%',
                    transform: 'translateX(-50%)',
                    width: '20px',
                    height: '3px',
                    backgroundColor: 'hsl(var(--overlay) / 0.3)',
                    borderRadius: '2px',
                    overflow: 'hidden'
                  }}
                >
                  <div
                    style={{
                      width: `${audioLevel}%`,
                      height: '100%',
                      backgroundColor: audioLevel > 70 ? 'hsl(var(--success))' : audioLevel > 30 ? 'hsl(var(--warning))' : 'hsl(var(--danger))',
                      transition: 'width 0.05s ease-out'
                    }}
                  />
                </div>
              )}
            </button>
          </div>
        )}
        {/* Detection overlay toggle button */}
        {/* Deferred for this version: detection UI hidden, backend kept */}
        {
        // {stream.detection_based_recording && stream.detection_model && isPlaying && (
        //   <button
        //     className={`detection-toggle-btn ${showDetections ? 'active' : ''}`}
        //     title={showDetections ? t('live.hideDetections') : t('live.showDetections')}
        //     onClick={() => setLocalShowDetections(!localShowDetections)}
        //     style={{
        //       backgroundColor: 'transparent',
        //       border: 'none',
        //       padding: '5px',
        //       borderRadius: '4px',
        //       color: 'white',
        //       cursor: 'pointer',
        //       transition: 'background-color 0.2s ease'
        //     }}
        //     onMouseOver={(e) => e.currentTarget.style.backgroundColor = 'hsl(var(--on-overlay) / 0.2)'}
        //     onMouseOut={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
        //   >
        //     {showDetections ? (
        //       <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        //         <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
        //         <circle cx="12" cy="12" r="3"/>
        //       </svg>
        //     ) : (
        //       <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        //         <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/>
        //         <line x1="1" y1="1" x2="23" y2="23"/>
        //       </svg>
        //     )}
        //   </button>
        // )}
        }
        {/* PTZ control toggle button */}
        {stream.ptz_enabled && isPlaying && (
          <button
            className={`ptz-toggle-btn ${showPTZControls ? 'active' : ''}`}
            title={showPTZControls ? t('live.hidePtzControls') : t('live.showPtzControls')}
            onClick={() => setShowPTZControls(!showPTZControls)}
          >
            {/* PTZ/Joystick icon */}
            <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3"/>
              <path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>
              <path d="M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>
            </svg>
          </button>
        )}
        {/* Force refresh stream button - show during connecting (isLoading) or playing */}
        {live.state !== 'inactive' && (live.hasPicture || live.state !== 'unavailable') && (
          <button
            className="force-refresh-btn"
            title={t('live.forceRefreshStream')}
            onClick={() => stream?.record ? setShowRefreshConfirm(true) : handleRetry()}
          >
            {/* Refresh/reload icon */}
            <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="23 4 23 10 17 10"></polyline>
              <polyline points="1 20 1 14 7 14"></polyline>
              <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path>
            </svg>
          </button>
        )}
        <ExpandButton className="fullscreen-btn" isExpanded={isFocused} onClick={(e) => onToggleFullscreen(stream.name, e, cellRef.current)} />
      </div>
      )}

      {/* PTZ Controls overlay */}
      <PTZControls
        stream={stream}
        isVisible={showPTZControls}
        onClose={() => setShowPTZControls(false)}
      />

      {/* Microphone error indicator */}
      {microphoneError && (
        <div
          style={{
            position: 'absolute',
            bottom: '60px',
            right: '10px',
            backgroundColor: 'hsl(var(--danger) / 0.9)',
            color: 'white',
            padding: '8px 12px',
            borderRadius: '4px',
            fontSize: '12px',
            maxWidth: '200px',
            zIndex: 6
          }}
        >
          {microphoneError}
        </div>
      )}

      {!privacyActive && (
        <LiveProgress live={live} onRetry={() => handleRetry({ reregister: live.failure?.kind === 'stream_missing' })} />
      )}
      <TileHealth
        stream={stream}
        player={live}
        connectionNote={['fair', 'poor', 'bad'].includes(connectionQuality)
          ? t('live.connectionQuality', { quality: t(`live.connectionQuality.${connectionQuality}`) }) : ''}
      />
      <ConfirmDialog
        isOpen={showRefreshConfirm}
        onClose={() => setShowRefreshConfirm(false)}
        onConfirm={handleRetry}
        title={t('live.forceRefreshStream')}
        message={t('live.forceRefreshWarning')}
        confirmLabel={t('common.refresh')}
      />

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
