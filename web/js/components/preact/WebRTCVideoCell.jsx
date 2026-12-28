/**
 * WebRTCVideoCell Component
 * A self-contained component for displaying a WebRTC video stream
 * with optional two-way audio (backchannel) support
 */

import { useState, useEffect, useRef, useCallback } from 'preact/hooks';
import { DetectionOverlay } from './DetectionOverlay.jsx';
import { SnapshotButton } from './SnapshotManager.jsx';
import { showStatusMessage } from './ToastContainer.jsx';
import { PTZControls } from './PTZControls.jsx';
import { FullscreenTimelineOverlay } from './FullscreenTimelineOverlay.jsx';
import { ConfirmDialog } from './UI.jsx';
import { currentDateInputValue, getLocalDayIsoRange } from '../../utils/date-utils.js';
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
import { TileHealth } from './TileHealth.jsx';
import { LiveProgress } from './LiveProgress.jsx';
import { useLivePlayer } from './useLivePlayer.js';
import {
  findContainingSegmentIndex,
  findNearestSegmentIndex,
  formatTimestampAsLocalDate,
  getPlayableSegmentTimestamp
} from './timeline/timelineUtils.js';

const FULLSCREEN_ARROW_SEEK_SECONDS = 10;
// A recording that ends this close to now is the newest one: after it comes live
const FULLSCREEN_CAUGHT_UP_TO_LIVE_SECONDS = 180;
const FULLSCREEN_SEEK_SETTLE_TOLERANCE_SECONDS = 1.5;
const FULLSCREEN_SEGMENT_CACHE_TTL_MS = 5 * 60 * 1000;
const FULLSCREEN_SEAMLESS_ADVANCE_REMAINING_SECONDS = 0.85;
const fullscreenSegmentCache = new Map();

function clamp(value, min, max) {
  if (!Number.isFinite(value)) {
    return min;
  }

  const safeMin = Number.isFinite(min) ? min : value;
  const safeMax = Number.isFinite(max) ? max : value;

  return Math.min(Math.max(value, safeMin), safeMax);
}

function getPreviewFrameIndexForTimelineSample(segment, sampleTimestamp) {
  const start = Number(segment?.start_timestamp);
  const end = Number(segment?.end_timestamp);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return 1;
  }

  const ratio = clamp((sampleTimestamp - start) / (end - start), 0, 1);
  if (ratio < 0.33) {
    return 0;
  }
  if (ratio < 0.66) {
    return 1;
  }

  return 2;
}

function buildFullscreenPlaybackSample(segment, sampleTimestamp) {
  if (!segment || !segment.id) {
    return null;
  }

  const segmentStart = Number(segment.start_timestamp);
  const segmentEnd = Number(segment.end_timestamp);
  if (!Number.isFinite(segmentStart) || !Number.isFinite(segmentEnd) || segmentEnd <= segmentStart) {
    return null;
  }

  const safeTimestamp = getPlayableSegmentTimestamp(segment, sampleTimestamp);

  if (!Number.isFinite(safeTimestamp)) {
    return null;
  }

  const offsetSeconds = Math.max(0, safeTimestamp - segmentStart);
  const segmentVersion = encodeURIComponent(`${segment.id}-${segmentStart}-${segmentEnd}`);
  const startOffset = Math.max(0, offsetSeconds - 0.05);

  return {
    key: `seek-${segment.id}-${safeTimestamp}`,
    timestamp: safeTimestamp,
    segmentId: segment.id,
    segmentStartTimestamp: segmentStart,
    segmentEndTimestamp: segmentEnd,
    offsetSeconds,
    thumbUrl: `/api/recordings/thumbnail/${segment.id}/${getPreviewFrameIndexForTimelineSample(segment, safeTimestamp)}`,
    playbackUrl: `/api/recordings/play/${segment.id}?v=${segmentVersion}#t=${startOffset.toFixed(3)}`,
  };
}

function getFullscreenPlaybackStartTimestamp(sample) {
  const segmentStart = Number(sample?.segmentStartTimestamp);
  if (Number.isFinite(segmentStart)) {
    return segmentStart;
  }

  const timestamp = Number(sample?.timestamp);
  const offsetSeconds = Number(sample?.offsetSeconds);
  if (Number.isFinite(timestamp) && Number.isFinite(offsetSeconds)) {
    return timestamp - offsetSeconds;
  }

  return null;
}

function getFullscreenPlaybackTimestampFromVideo(sample, video) {
  const startTimestamp = getFullscreenPlaybackStartTimestamp(sample);
  const currentTime = Number(video?.currentTime);
  if (!Number.isFinite(startTimestamp) || !Number.isFinite(currentTime)) {
    return null;
  }

  return startTimestamp + currentTime;
}

function captureVideoFrame(video, maxWidth = 1920) {
  if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    return null;
  }

  try {
    const scale = Math.min(1, maxWidth / video.videoWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));

    const context = canvas.getContext('2d');
    if (!context) {
      return null;
    }

    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.86);
  } catch (error) {
    console.debug('Unable to capture fullscreen playback transition frame', error);
    return null;
  }
}

function getFullscreenSegmentCacheKey(streamName, selectedDate) {
  return `${streamName}:${selectedDate}`;
}

function normalizeFullscreenSegments(rawSegments) {
  return [...(Array.isArray(rawSegments) ? rawSegments : [])]
    .filter((segment) => (
      segment &&
      segment.id &&
      Number.isFinite(Number(segment.start_timestamp)) &&
      Number.isFinite(Number(segment.end_timestamp))
    ))
    .sort((a, b) => Number(a.start_timestamp) - Number(b.start_timestamp));
}

// The fullscreen timeline bar already loaded this day: reuse its list
// instead of downloading the same (large) list again
function primeFullscreenSegments(streamName, selectedDate, rawSegments) {
  if (!streamName || !selectedDate || !Array.isArray(rawSegments)) {
    return;
  }
  fullscreenSegmentCache.set(getFullscreenSegmentCacheKey(streamName, selectedDate), {
    segments: normalizeFullscreenSegments(rawSegments),
    expiresAt: Date.now() + FULLSCREEN_SEGMENT_CACHE_TTL_MS,
    inflight: null,
  });
}

async function fetchFullscreenSegments(streamName, selectedDate) {
  const cacheKey = getFullscreenSegmentCacheKey(streamName, selectedDate);
  const cached = fullscreenSegmentCache.get(cacheKey);
  const now = Date.now();

  if (cached?.segments && cached.expiresAt > now) {
    return cached.segments;
  }

  if (cached?.inflight) {
    return cached.inflight;
  }

  const dayRange = getLocalDayIsoRange(selectedDate);
  if (!dayRange?.startTime || !dayRange?.endTime) {
    return [];
  }

  const inflight = fetch(
    `/api/timeline/segments?stream=${encodeURIComponent(streamName)}&start=${encodeURIComponent(dayRange.startTime)}&end=${encodeURIComponent(dayRange.endTime)}`
  )
    .then(async (response) => {
      if (!response.ok) {
        return [];
      }

      const payload = await response.json();
      const segments = normalizeFullscreenSegments(payload?.segments);
      fullscreenSegmentCache.set(cacheKey, {
        segments,
        expiresAt: Date.now() + FULLSCREEN_SEGMENT_CACHE_TTL_MS,
        inflight: null,
      });
      return segments;
    })
    .catch((error) => {
      console.warn('Unable to fetch fullscreen timeline segments', error);
      fullscreenSegmentCache.delete(cacheKey);
      return [];
    });

  fullscreenSegmentCache.set(cacheKey, {
    segments: cached?.segments || [],
    expiresAt: cached?.expiresAt || 0,
    inflight,
  });

  return inflight;
}

function getSafeFullscreenPlaybackSpeed(speed) {
  return Number.isFinite(speed) && speed > 0 ? speed : 1;
}

function applyFullscreenPlaybackSpeed(video, speed) {
  if (!video) {
    return;
  }

  const safeSpeed = getSafeFullscreenPlaybackSpeed(speed);
  try {
    video.defaultPlaybackRate = safeSpeed;
    video.playbackRate = safeSpeed;
  } catch (error) {
    console.warn('Unable to set fullscreen playback speed', error);
  }
}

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
 * @param {Function} props.onToggleFullscreen - Fullscreen toggle handler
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
  isPageFullscreen = false,
  forcedAspectRatio = 'auto',
  onVideoDimensions,
  itemQuality = 'auto',
  onItemQualityChange,
  isOnlyItem = false,
  visibleTileCount,
  isFocused = false,
  isReleased = false,
  // Set where one sound control serves all tiles; otherwise the tile has its own
  soundOn,
  onToggleSound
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
  const [isFullscreenCell, setIsFullscreenCell] = useState(false);
  const [fullscreenPlayback, setFullscreenPlayback] = useState(null);
  const [fullscreenPlaybackTimestamp, setFullscreenPlaybackTimestamp] = useState(null);
  const [fullscreenPlaybackSpeed, setFullscreenPlaybackSpeed] = useState(1);
  // Pause state shown on the fullscreen timeline: the recording player's, or the live view's
  const [isFullscreenPlaybackPaused, setIsFullscreenPlaybackPaused] = useState(false);
  const [isLivePaused, setIsLivePaused] = useState(false);
  // Set when the user paused the recording, so autoplay hooks do not resume it
  const fullscreenUserPausedRef = useRef(false);
  const fullscreenTogglePauseRef = useRef(null);

  function resumeLiveVideo() {
    const liveVideo = videoRef.current;
    if (liveVideo && liveVideo.paused) {
      liveVideo.play().catch(() => {});
    }
    setIsLivePaused(false);
  }

  // Timeline pause/play button and Space key: pause or resume what is on screen
  const handleFullscreenTogglePause = () => {
    if (fullscreenPlayback) {
      const playbackVideo = playbackVideoRef.current;
      if (!playbackVideo) return;
      if (playbackVideo.paused) {
        fullscreenUserPausedRef.current = false;
        applyFullscreenPlaybackSpeed(playbackVideo, fullscreenPlaybackSpeed);
        playbackVideo.play().catch(() => {});
      } else {
        fullscreenUserPausedRef.current = true;
        playbackVideo.pause();
      }
      return;
    }

    const liveVideo = videoRef.current;
    if (!liveVideo) return;
    if (isLivePaused) {
      resumeLiveVideo();
    } else {
      liveVideo.pause();
      setIsLivePaused(true);
    }
  };
  fullscreenTogglePauseRef.current = handleFullscreenTogglePause;
  const fullscreenPlaybackState = fullscreenPlayback
    ? (isFullscreenPlaybackPaused ? 'paused' : 'playing')
    : (isLivePaused ? 'live-paused' : 'live');
  const [fullscreenPlaybackCoverFrame, setFullscreenPlaybackCoverFrame] = useState(null);
  const [isFullscreenPlaybackFrameReady, setIsFullscreenPlaybackFrameReady] = useState(false);
  // Live is off while a recording plays in fullscreen
  const liveSuspended = isFullscreenCell && Boolean(fullscreenPlayback);
  // Back to live: the last recording frame stays until live shows a picture
  const [awaitingLive, setAwaitingLive] = useState(false);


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
  const isTimelineFullscreenControls = isFullscreenCell || isPageFullscreen;
  const showFullStreamControls = !isTimelineFullscreenControls;

  const handleFullscreenPreviewSelect = (sample) => {
    // Picking a time on the timeline plays from there
    fullscreenUserPausedRef.current = false;
    if (!sample) {
      return;
    }

    const nextRequestId = fullscreenPlaybackRequestRef.current + 1;
    fullscreenPlaybackRequestRef.current = nextRequestId;
    fullscreenPlaybackCoverRequestRef.current = nextRequestId;
    fullscreenSeamlessAdvanceSegmentRef.current = null;

    const playbackVideo = playbackVideoRef.current;
    const lastGoodPlaybackFrame = fullscreenLastGoodPlaybackFrameRef.current;
    const currentPlaybackFrame = playbackVideo && !playbackVideo.ended && !playbackVideo.seeking
      ? captureVideoFrame(playbackVideo)
      : null;
    const transitionFrame =
      lastGoodPlaybackFrame ||
      currentPlaybackFrame ||
      captureVideoFrame(videoRef.current) ||
      fullscreenPlaybackCoverFrameRef.current ||
      sample.thumbUrl;
    setIsFullscreenPlaybackFrameReady(false);
    if (transitionFrame) {
      fullscreenPlaybackCoverFrameRef.current = transitionFrame;
      setFullscreenPlaybackCoverFrame(transitionFrame);
    }

    if (fullscreenPlayback &&
        playbackVideo &&
        sample.segmentId === fullscreenPlayback.segmentId) {
      const segmentDuration = Number.isFinite(playbackVideo.duration) ? playbackVideo.duration : Infinity;
      const nextOffset = Number.isFinite(segmentDuration)
        ? clamp(sample.offsetSeconds, 0, segmentDuration)
        : sample.offsetSeconds;
      const sampleStartTimestamp = getFullscreenPlaybackStartTimestamp(sample);
      const nextTimestamp = Number.isFinite(sampleStartTimestamp)
        ? sampleStartTimestamp + nextOffset
        : sample.timestamp;

      fullscreenPlaybackSeekTargetRef.current = nextTimestamp;
      setFullscreenPlayback((current) => current
        ? { ...current, timestamp: nextTimestamp, offsetSeconds: nextOffset }
        : sample);
      setFullscreenPlaybackTimestamp(nextTimestamp);
      fullscreenPlaybackTimestampRef.current = nextTimestamp;
      applyFullscreenPlaybackSpeed(playbackVideo, fullscreenPlaybackSpeed);
      try {
        playbackVideo.currentTime = nextOffset;
        playbackVideo.play().catch((error) => {
          console.debug('Fullscreen playback seek did not resume automatically', error);
        });
      } catch (error) {
        console.warn('Unable to seek fullscreen playback sample', error);
        setFullscreenPlayback(sample);
      }
      return;
    }

    fullscreenPlaybackSeekTargetRef.current = Number.isFinite(sample.timestamp) ? sample.timestamp : null;
    setFullscreenPlayback(sample);
    setFullscreenPlaybackTimestamp(sample.timestamp ?? null);
    fullscreenPlaybackTimestampRef.current = sample.timestamp ?? null;
  };
  const handleReturnToLive = () => {
    fullscreenPlaybackRequestRef.current += 1;
    const lastRecordingFrame = playbackVideoRef.current ? captureVideoFrame(playbackVideoRef.current) : null;
    if (playbackVideoRef.current) {
      try {
        playbackVideoRef.current.pause();
      } catch (error) {
        // Ignore pause failures during cleanup.
      }
      playbackVideoRef.current.removeAttribute('src');
      try {
        playbackVideoRef.current.load();
      } catch (error) {
        // Ignore cleanup failures.
      }
    }
    setFullscreenPlayback(null);
    setFullscreenPlaybackTimestamp(null);
    setIsFullscreenPlaybackFrameReady(false);
    resumeLiveVideo();
    fullscreenUserPausedRef.current = false;
    setIsFullscreenPlaybackPaused(false);
    fullscreenPlaybackTimestampRef.current = null;
    fullscreenPlaybackSeekTargetRef.current = null;
    fullscreenPlaybackCoverRequestRef.current += 1;
    fullscreenPlaybackCoverFrameRef.current = null;
    fullscreenLastGoodPlaybackFrameRef.current = null;
    fullscreenLastGoodPlaybackFrameAtRef.current = 0;
    fullscreenLastGoodPlaybackFrameSegmentRef.current = null;
    if (lastRecordingFrame && isFullscreenCell) {
      setFullscreenPlaybackCoverFrame(lastRecordingFrame);
      setAwaitingLive(true);
    } else {
      setFullscreenPlaybackCoverFrame(null);
    }
  };

  const handleFullscreenPlaybackEnded = () => {
    if (!fullscreenPlayback) {
      return;
    }

    const segmentEnd = Number(fullscreenPlayback.segmentEndTimestamp);
    const fallbackTimestamp = Number.isFinite(segmentEnd)
      ? segmentEnd
      : fullscreenPlayback.timestamp ?? fullscreenPlaybackTimestampRef.current;

    if (Number.isFinite(fallbackTimestamp)) {
      setFullscreenPlaybackTimestamp(fallbackTimestamp);
      fullscreenPlaybackTimestampRef.current = fallbackTimestamp;
    }

    if (!Number.isFinite(segmentEnd)) {
      return;
    }

    const preloadedNext = fullscreenNextPlaybackRef.current;
    if (preloadedNext?.sample &&
        preloadedNext.sample.segmentId !== fullscreenPlayback.segmentId) {
      handleFullscreenPreviewSelect(preloadedNext.sample);
      return;
    }

    const requestId = fullscreenPlaybackRequestRef.current + 1;
    fullscreenPlaybackRequestRef.current = requestId;
    // Continue with the next recording, skipping over any gap
    resolveFullscreenPlaybackSample(segmentEnd + 1, {
      mode: 'forward'
    }).then((sample) => {
      if (requestId !== fullscreenPlaybackRequestRef.current) {
        return;
      }

      if (sample && sample.segmentId !== fullscreenPlayback.segmentId) {
        handleFullscreenPreviewSelect(sample);
        return;
      }

      // Played up to the newest recording: carry on with live instead of
      // sitting on the last frame
      if (segmentEnd >= Math.floor(Date.now() / 1000) - FULLSCREEN_CAUGHT_UP_TO_LIVE_SECONDS) {
        handleReturnToLive();
        return;
      }
      setIsFullscreenPlaybackPaused(true);
      showStatusMessage('End of recordings for this camera', 'info', 3000);
    });
  };


  // Refs
  const playbackVideoRef = useRef(null);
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
    isFullscreen: isFullscreenCell || isFocused,
    visibleTileCount,
    sizeRef: cellRef,
  });

  const {
    state: live, playerRef, videosRef, stillRef,
  } = useLivePlayer(stream, {
    quality: effectiveQuality,
    canSwitch: hasLowQuality && tileItemQuality === 'auto',
    isReady: !qualityPending,
    // Live is off while a recording plays in fullscreen (saves the camera
    // stream, the network and this PC's decoding)
    isActive: !liveSuspended && !isReleased && !privacyActive && stream.enabled !== false,
    keepPicture: !privacyActive,
    inactiveReason: privacyActive ? 'health.reason.privacy' : liveSuspended ? 'health.reason.playback' : 'health.reason.released',
    isPaused: isLivePaused,
    isFirst: isFocused || isFullscreenCell,
    soundOn: audioEnabled && !liveSuspended,
    delay: initDelay,
  });
  const isPlaying = live.isLive;
  // The video on screen: the player swaps two of them
  const [videoRef] = useState(() => ({ get current() { return playerRef.current?.video || null; } }));
  useEffect(() => {
    if (!awaitingLive) return undefined;
    if (fullscreenPlayback || !isFullscreenCell) {
      setAwaitingLive(false);
      return undefined;
    }
    if (isPlaying) {
      setAwaitingLive(false);
      setFullscreenPlaybackCoverFrame(null);
      return undefined;
    }
    // live did not come back: do not hold an old frame forever
    const timer = setTimeout(() => {
      setAwaitingLive(false);
      setFullscreenPlaybackCoverFrame(null);
    }, 10000);
    return () => clearTimeout(timer);
  }, [awaitingLive, isPlaying, fullscreenPlayback, isFullscreenCell]);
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
  const fullscreenTimelineSeekRequestRef = useRef(0);
  const fullscreenPlaybackRequestRef = useRef(0);
  const fullscreenPlaybackTimestampRef = useRef(null);
  const fullscreenPlaybackSeekTargetRef = useRef(null);
  const fullscreenPlaybackCoverFrameRef = useRef(null);
  const fullscreenPlaybackCoverRequestRef = useRef(0);
  const fullscreenLastGoodPlaybackFrameRef = useRef(null);
  const fullscreenLastGoodPlaybackFrameAtRef = useRef(0);
  const fullscreenLastGoodPlaybackFrameSegmentRef = useRef(null);
  const fullscreenNextPlaybackRef = useRef(null);
  const fullscreenNextPlaybackCleanupRef = useRef(null);
  const fullscreenSeamlessAdvanceSegmentRef = useRef(null);

  const cleanupFullscreenNextPlayback = useCallback(() => {
    if (typeof fullscreenNextPlaybackCleanupRef.current === 'function') {
      fullscreenNextPlaybackCleanupRef.current();
    }
    fullscreenNextPlaybackCleanupRef.current = null;
    fullscreenNextPlaybackRef.current = null;
  }, []);

  const rememberFullscreenPlaybackFrame = useCallback((video, segmentId, options = {}) => {
    if (!video || video.readyState < 2 || video.seeking || !video.videoWidth || !video.videoHeight) {
      return;
    }

    // A fallback cover for switches; encoding a frame blocks the page for
    // tens of milliseconds, so it is taken rarely and smaller (the switch
    // itself captures a fresh full-size frame)
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!options.force && now - fullscreenLastGoodPlaybackFrameAtRef.current < 4000) {
      return;
    }

    const frame = captureVideoFrame(video, options.force ? 1920 : 1280);
    if (!frame) {
      return;
    }

    fullscreenLastGoodPlaybackFrameRef.current = frame;
    fullscreenLastGoodPlaybackFrameAtRef.current = now;
    fullscreenLastGoodPlaybackFrameSegmentRef.current = segmentId ?? null;
  }, []);

  useEffect(() => {
    const syncFullscreenState = () => {
      const fullscreenElement = document.fullscreenElement || document.webkitFullscreenElement;
      setIsFullscreenCell(fullscreenElement === cellRef.current);
    };

    syncFullscreenState();
    document.addEventListener('fullscreenchange', syncFullscreenState);
    document.addEventListener('webkitfullscreenchange', syncFullscreenState);

    return () => {
      document.removeEventListener('fullscreenchange', syncFullscreenState);
      document.removeEventListener('webkitfullscreenchange', syncFullscreenState);
    };
  }, []);

  useEffect(() => {
    if (!isFullscreenCell) {
      setFullscreenPlayback(null);
      setFullscreenPlaybackTimestamp(null);
      setFullscreenPlaybackCoverFrame(null);
      setIsFullscreenPlaybackFrameReady(false);
      cleanupFullscreenNextPlayback();
      // Leaving fullscreen always shows the live view running again
      resumeLiveVideo();
      fullscreenUserPausedRef.current = false;
      setIsFullscreenPlaybackPaused(false);
    }
  }, [cleanupFullscreenNextPlayback, isFullscreenCell]);

  useEffect(() => {
    const video = playbackVideoRef.current;
    if (!fullscreenPlayback || !video) {
      return undefined;
    }

    const targetSpeed = getSafeFullscreenPlaybackSpeed(fullscreenPlaybackSpeed);
    const seekTo = Math.max(0, fullscreenPlayback.offsetSeconds || 0);
    const applySeek = () => {
      applyFullscreenPlaybackSpeed(video, targetSpeed);
      video.muted = !audioEnabled;
      try {
        if (Math.abs(Number(video.currentTime) - seekTo) > 0.15) {
          if (typeof video.fastSeek === 'function') {
            video.fastSeek(seekTo);
          } else {
            video.currentTime = seekTo;
          }
        }
      } catch (error) {
        console.warn('Unable to seek fullscreen playback video', error);
      }

      video.play().catch((error) => {
        console.debug('Fullscreen playback autoplay did not start automatically', error);
      });
    };

    if (video.readyState >= 1) {
      applySeek();
      return undefined;
    }

    video.addEventListener('loadedmetadata', applySeek, { once: true });
    return () => video.removeEventListener('loadedmetadata', applySeek);
  }, [audioEnabled, fullscreenPlayback, fullscreenPlaybackSpeed]);

  const handleFullscreenPlaybackTimeUpdate = () => {
    const video = playbackVideoRef.current;
    if (!fullscreenPlayback || !video) {
      return;
    }

    const nextTimestamp = getFullscreenPlaybackTimestampFromVideo(fullscreenPlayback, video);
    if (Number.isFinite(nextTimestamp)) {
      const seekTarget = fullscreenPlaybackSeekTargetRef.current;
      if (Number.isFinite(seekTarget)) {
        const isStillSettling = video.seeking || Math.abs(nextTimestamp - seekTarget) > FULLSCREEN_SEEK_SETTLE_TOLERANCE_SECONDS;
        if (isStillSettling) {
          return;
        }

        fullscreenPlaybackSeekTargetRef.current = null;
      }

      setFullscreenPlaybackTimestamp(nextTimestamp);
      fullscreenPlaybackTimestampRef.current = nextTimestamp;
      rememberFullscreenPlaybackFrame(video, fullscreenPlayback.segmentId);
      requestFullscreenPlaybackCoverRelease(video);
    }

    const remainingSeconds = Number.isFinite(video.duration)
      ? video.duration - (Number(video.currentTime) || 0)
      : Infinity;
    const preloadedNext = fullscreenNextPlaybackRef.current;
    if (remainingSeconds <= FULLSCREEN_SEAMLESS_ADVANCE_REMAINING_SECONDS &&
        preloadedNext?.sample &&
        preloadedNext.video &&
        (preloadedNext.ready || preloadedNext.video.readyState >= 2) &&
        preloadedNext.sample.segmentId !== fullscreenPlayback.segmentId &&
        fullscreenSeamlessAdvanceSegmentRef.current !== fullscreenPlayback.segmentId) {
      rememberFullscreenPlaybackFrame(video, fullscreenPlayback.segmentId, { force: true });
      fullscreenSeamlessAdvanceSegmentRef.current = fullscreenPlayback.segmentId;
      handleFullscreenPreviewSelect(preloadedNext.sample);
    }
  };

  const handleFullscreenPlaybackSeeked = () => {
    const video = playbackVideoRef.current;
    if (!fullscreenPlayback || !video) {
      fullscreenPlaybackSeekTargetRef.current = null;
      return;
    }

    const nextTimestamp = getFullscreenPlaybackTimestampFromVideo(fullscreenPlayback, video);
    const seekTarget = fullscreenPlaybackSeekTargetRef.current;
    if (Number.isFinite(seekTarget) &&
        (!Number.isFinite(nextTimestamp) || Math.abs(nextTimestamp - seekTarget) > FULLSCREEN_SEEK_SETTLE_TOLERANCE_SECONDS)) {
      return;
    }

    if (Number.isFinite(nextTimestamp)) {
      setFullscreenPlaybackTimestamp(nextTimestamp);
      fullscreenPlaybackTimestampRef.current = nextTimestamp;
      rememberFullscreenPlaybackFrame(video, fullscreenPlayback.segmentId, { force: true });
    }

    fullscreenPlaybackSeekTargetRef.current = null;
    requestFullscreenPlaybackCoverRelease(video, fullscreenPlaybackCoverRequestRef.current);
  };

  const releaseFullscreenPlaybackCoverIfReady = (
    video = playbackVideoRef.current,
    requestId = fullscreenPlaybackCoverRequestRef.current
  ) => {
    if (requestId !== fullscreenPlaybackCoverRequestRef.current) {
      return;
    }

    if (!fullscreenPlayback || !video || video.readyState < 2) {
      return;
    }

    const nextTimestamp = getFullscreenPlaybackTimestampFromVideo(fullscreenPlayback, video);
    const seekTarget = fullscreenPlaybackSeekTargetRef.current;
    if (Number.isFinite(seekTarget) &&
        (!Number.isFinite(nextTimestamp) || Math.abs(nextTimestamp - seekTarget) > FULLSCREEN_SEEK_SETTLE_TOLERANCE_SECONDS)) {
      return;
    }

    // `canplay` can fire before the new recording has painted in fullscreen.
    // Keep the previous decoded frame over the player until this element can
    // provide a real frame, otherwise the browser may expose its black backing
    // surface during segment-to-segment source changes.
    const decodedFrame = captureVideoFrame(video);
    if (decodedFrame) {
      fullscreenLastGoodPlaybackFrameRef.current = decodedFrame;
      fullscreenLastGoodPlaybackFrameAtRef.current = typeof performance !== 'undefined' ? performance.now() : Date.now();
      fullscreenLastGoodPlaybackFrameSegmentRef.current = fullscreenPlayback.segmentId ?? null;
    } else if (video.readyState < 3) {
      return;
    }

    fullscreenPlaybackCoverFrameRef.current = null;
    setIsFullscreenPlaybackFrameReady(true);
    setFullscreenPlaybackCoverFrame(null);
  };

  const requestFullscreenPlaybackCoverRelease = (
    video = playbackVideoRef.current,
    requestId = fullscreenPlaybackCoverRequestRef.current
  ) => {
    if (!video) {
      return;
    }

    if (typeof video.requestVideoFrameCallback === 'function') {
      video.requestVideoFrameCallback(() => releaseFullscreenPlaybackCoverIfReady(video, requestId));
      return;
    }

    requestAnimationFrame(() => releaseFullscreenPlaybackCoverIfReady(video, requestId));
  };

  useEffect(() => {
    fullscreenPlaybackTimestampRef.current = fullscreenPlaybackTimestamp;
  }, [fullscreenPlaybackTimestamp]);

  useEffect(() => {
    fullscreenPlaybackCoverFrameRef.current = fullscreenPlaybackCoverFrame;
  }, [fullscreenPlaybackCoverFrame]);

  useEffect(() => {
    const video = playbackVideoRef.current;
    if (!video || !isFullscreenCell) {
      return;
    }

    applyFullscreenPlaybackSpeed(video, fullscreenPlaybackSpeed);
    video.muted = !audioEnabled;
  }, [audioEnabled, fullscreenPlaybackSpeed, isFullscreenCell]);

  const resolveFullscreenPlaybackSample = useCallback(async (targetTimestamp, options = {}) => {
    if (!stream?.name || !Number.isFinite(targetTimestamp)) {
      return null;
    }

    const {
      mode = 'nearest',
      maxForwardGapSeconds = null
    } = options;
    const safeTargetTimestamp = Math.floor(Math.max(targetTimestamp, 0));
    // Only the day of the target time is loaded; playing on past its end
    // also loads the next day (not 5 days per click as before)
    const targetDate = formatTimestampAsLocalDate(safeTargetTimestamp);
    if (!targetDate) {
      return null;
    }
    const allSegmentsMap = new Map();
    const addSegments = (list) => {
      (Array.isArray(list) ? list : []).forEach((segment) => {
        if (segment?.id && !allSegmentsMap.has(segment.id)) {
          allSegmentsMap.set(segment.id, segment);
        }
      });
    };
    addSegments(await fetchFullscreenSegments(stream.name, targetDate));
    if (mode === 'forward') {
      const hasLater = [...allSegmentsMap.values()].some((segment) => Number(segment.end_timestamp) >= safeTargetTimestamp);
      const nextDate = formatTimestampAsLocalDate(safeTargetTimestamp + 86400);
      if (!hasLater && nextDate && nextDate <= formatTimestampAsLocalDate(Math.floor(Date.now() / 1000))) {
        addSegments(await fetchFullscreenSegments(stream.name, nextDate));
      }
    }

    if (!allSegmentsMap.size) {
      return null;
    }

    const segments = [...allSegmentsMap.values()].sort((a, b) => Number(a.start_timestamp) - Number(b.start_timestamp));
    const containingIndex = findContainingSegmentIndex(segments, safeTargetTimestamp);
    if (mode === 'forward') {
      const forwardIndex = containingIndex !== -1
        ? containingIndex
        : segments.findIndex((segment) => Number(segment.end_timestamp) >= safeTargetTimestamp);

      if (forwardIndex === -1) {
        return null;
      }

      const segment = segments[forwardIndex];
      const segmentStart = Number(segment.start_timestamp);
      if (Number.isFinite(maxForwardGapSeconds) &&
          Number.isFinite(segmentStart) &&
          segmentStart > safeTargetTimestamp &&
          segmentStart - safeTargetTimestamp > maxForwardGapSeconds) {
        return null;
      }

      return buildFullscreenPlaybackSample(segment, Math.max(safeTargetTimestamp, segmentStart));
    }

    const sampleIndex = containingIndex !== -1
      ? containingIndex
      : findNearestSegmentIndex(segments, safeTargetTimestamp);
    if (sampleIndex === -1) {
      return null;
    }

    return buildFullscreenPlaybackSample(segments[sampleIndex], safeTargetTimestamp);
  }, [stream?.name]);

  useEffect(() => {
    cleanupFullscreenNextPlayback();

    if (!isFullscreenCell || !fullscreenPlayback) {
      return undefined;
    }

    const segmentEnd = Number(fullscreenPlayback.segmentEndTimestamp);
    if (!Number.isFinite(segmentEnd)) {
      return undefined;
    }

    let cancelled = false;

    resolveFullscreenPlaybackSample(segmentEnd + 1, {
      mode: 'forward',
      maxForwardGapSeconds: 5
    }).then((sample) => {
      if (cancelled ||
          !sample?.playbackUrl ||
          sample.segmentId === fullscreenPlayback.segmentId) {
        return;
      }

      const preloadVideo = document.createElement('video');
      preloadVideo.preload = 'auto';
      preloadVideo.muted = true;
      preloadVideo.playsInline = true;
      preloadVideo.src = sample.playbackUrl;

      const preloadedPlayback = {
        sample,
        video: preloadVideo,
        ready: preloadVideo.readyState >= 2
      };

      const markReady = () => {
        preloadedPlayback.ready = true;
      };

      const cleanup = () => {
        preloadVideo.removeEventListener('loadeddata', markReady);
        preloadVideo.removeEventListener('canplay', markReady);
        try {
          preloadVideo.pause();
        } catch (error) {
          // Ignore cleanup failures.
        }
        preloadVideo.removeAttribute('src');
        try {
          preloadVideo.load();
        } catch (error) {
          // Ignore cleanup failures.
        }
        if (fullscreenNextPlaybackCleanupRef.current === cleanup) {
          fullscreenNextPlaybackCleanupRef.current = null;
        }
        if (fullscreenNextPlaybackRef.current?.sample?.segmentId === sample.segmentId) {
          fullscreenNextPlaybackRef.current = null;
        }
      };

      preloadVideo.addEventListener('loadeddata', markReady);
      preloadVideo.addEventListener('canplay', markReady);

      fullscreenNextPlaybackRef.current = preloadedPlayback;
      fullscreenNextPlaybackCleanupRef.current = cleanup;

      try {
        preloadVideo.load();
      } catch (error) {
        cleanup();
      }
    });

    return () => {
      cancelled = true;
      cleanupFullscreenNextPlayback();
    };
  }, [
    cleanupFullscreenNextPlayback,
    fullscreenPlayback?.segmentEndTimestamp,
    fullscreenPlayback?.segmentId,
    isFullscreenCell,
    resolveFullscreenPlaybackSample
  ]);

  useEffect(() => {
    if (!isFullscreenCell) {
      return undefined;
    }

    const handleFullscreenTimelineKeys = (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
      }

      const isSpace = event.key === ' ' || event.code === 'Space';
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && !isSpace) {
        return;
      }

      const fullscreenElement = document.fullscreenElement || document.webkitFullscreenElement;
      if (fullscreenElement !== cellRef.current) {
        return;
      }
      // Leave typing in the date field alone
      if (event.target instanceof HTMLElement && event.target.closest('input, select, textarea')) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      if (isSpace) {
        fullscreenTogglePauseRef.current?.();
        return;
      }

      const directionSeconds = event.key === 'ArrowLeft' ? -FULLSCREEN_ARROW_SEEK_SECONDS : FULLSCREEN_ARROW_SEEK_SECONDS;
      const playbackVideo = playbackVideoRef.current;
      const nowTimestamp = Math.floor(Date.now() / 1000);
      const todayDate = currentDateInputValue();
      const timestampFromVideo = fullscreenPlayback
        ? getFullscreenPlaybackTimestampFromVideo(fullscreenPlayback, playbackVideo)
        : null;
      const baseTimestamp = Number.isFinite(timestampFromVideo)
        ? timestampFromVideo
        : Number.isFinite(fullscreenPlaybackTimestampRef.current)
          ? fullscreenPlaybackTimestampRef.current
          : nowTimestamp;

      let targetTimestamp = Math.floor(Math.max(0, baseTimestamp + directionSeconds));
      if (formatTimestampAsLocalDate(targetTimestamp) === todayDate) {
        targetTimestamp = Math.min(targetTimestamp, nowTimestamp);
      }
      const requestId = fullscreenTimelineSeekRequestRef.current + 1;

      fullscreenTimelineSeekRequestRef.current = requestId;
      setFullscreenPlaybackTimestamp(targetTimestamp);
      fullscreenPlaybackTimestampRef.current = targetTimestamp;
      fullscreenPlaybackSeekTargetRef.current = targetTimestamp;

      resolveFullscreenPlaybackSample(targetTimestamp).then((sample) => {
        if (requestId !== fullscreenTimelineSeekRequestRef.current) {
          return;
        }

        // Going back from live into the minute still being recorded: play the
        // end of the newest recording instead of staying on live
        if (sample && directionSeconds < 0 && targetTimestamp > Number(sample.segmentEndTimestamp)) {
          const newestEnd = Number(sample.segmentEndTimestamp);
          const backTarget = Math.max(Number(sample.segmentStartTimestamp) || 0, newestEnd - FULLSCREEN_ARROW_SEEK_SECONDS);
          resolveFullscreenPlaybackSample(backTarget).then((backSample) => {
            if (requestId !== fullscreenTimelineSeekRequestRef.current || !backSample) return;
            handleFullscreenPreviewSelect(backSample);
          });
          return;
        }
        // Past the newest recording is the part still being recorded: that is live
        const isAfterNewestRecording = sample &&
          targetTimestamp > Number(sample.segmentEndTimestamp) &&
          targetTimestamp >= Math.floor(Date.now() / 1000) - FULLSCREEN_CAUGHT_UP_TO_LIVE_SECONDS;
        if (!sample || isAfterNewestRecording) {
          fullscreenPlaybackSeekTargetRef.current = null;
          if (isAfterNewestRecording || targetTimestamp >= Math.floor(Date.now() / 1000) - 5) {
            // Nothing recorded yet at the live edge: show live
            handleReturnToLive();
            return;
          }
          // Keep the cursor on what is actually playing
          const currentTimestamp = fullscreenPlayback ? baseTimestamp : null;
          setFullscreenPlaybackTimestamp(currentTimestamp);
          fullscreenPlaybackTimestampRef.current = currentTimestamp;
          showStatusMessage(`No recording at ${new Date(targetTimestamp * 1000).toLocaleTimeString()}`, 'warning', 3000);
          return;
        }

        handleFullscreenPreviewSelect(sample);
      });
    };

    window.addEventListener('keydown', handleFullscreenTimelineKeys, { capture: true });
    return () => window.removeEventListener('keydown', handleFullscreenTimelineKeys, { capture: true });
  }, [fullscreenPlayback, fullscreenPlaybackSpeed, isFullscreenCell, resolveFullscreenPlaybackSample]);

  const setPlaybackVideoRef = (element) => {
    playbackVideoRef.current = element;
    if (element && !isFullscreenCell) {
      return;
    }

    if (element) {
      applyFullscreenPlaybackSpeed(element, fullscreenPlaybackSpeed);
    }
  };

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
      data-fullscreen-timeline-arrows="seek"
      ref={cellRef}
      style={{
        position: 'relative',
        pointerEvents: 'auto',
        zIndex: 1,
        display: isFullscreenCell ? 'flex' : 'block',
        flexDirection: isFullscreenCell ? 'column' : 'row',
        minHeight: isFullscreenCell ? 0 : undefined,
        overflow: 'hidden',
        // A forced picture shape is sized against the cell (or the fullscreen stage)
        containerType: hasForcedAspect && !isFullscreenCell ? 'size' : undefined
      }}
    >
      <div
        className="fullscreen-video-stage"
        style={{
          display: isFullscreenCell ? 'block' : 'contents',
          position: isFullscreenCell ? 'relative' : undefined,
          flex: isFullscreenCell ? '1 1 auto' : undefined,
          minHeight: isFullscreenCell ? 0 : undefined,
          width: isFullscreenCell ? '100%' : undefined,
          overflow: isFullscreenCell ? 'hidden' : undefined,
          backgroundColor: isFullscreenCell ? 'black' : undefined,
          containerType: hasForcedAspect && isFullscreenCell ? 'size' : undefined
        }}
      >
        <LiveVideos
          streamId={streamId}
          videosRef={videosRef}
          stillRef={stillRef}
          transport={live.transport}
          onVideoDimensions={(width, height) => onVideoDimensions?.(stream.name, width, height)}
          onDblClick={(event) => onToggleFullscreen(stream.name, event, cellRef.current)}
          style={{
            visibility: isFullscreenCell && fullscreenPlayback && isFullscreenPlaybackFrameReady ? 'hidden' : undefined,
            ...forcedVideoStyle
          }}
        />

        <LivePreviewPoster
          streamSource={selectedStreamSource || stream.name}
          visible={!live.hasPicture && live.state === 'connecting' && !fullscreenPlayback}
          delay={0}
        />

        {isFullscreenCell && fullscreenPlayback && (
          <video
            ref={setPlaybackVideoRef}
            className="video-element"
            autoPlay
            muted={!audioEnabled}
            preload="auto"
            playsInline
            disablePictureInPicture
            src={fullscreenPlayback.playbackUrl}
            poster={fullscreenPlaybackCoverFrame || fullscreenPlayback.thumbUrl || undefined}
            onEnded={handleFullscreenPlaybackEnded}
            onPlay={() => setIsFullscreenPlaybackPaused(false)}
            onPause={(event) => {
              // Reaching the end of a recording is not a pause: the next one follows
              if (!event.currentTarget.ended) setIsFullscreenPlaybackPaused(true);
            }}
            onTimeUpdate={handleFullscreenPlaybackTimeUpdate}
            onSeeked={handleFullscreenPlaybackSeeked}
            onLoadedMetadata={() => {
              applyFullscreenPlaybackSpeed(playbackVideoRef.current, fullscreenPlaybackSpeed);
            }}
            onLoadedData={() => {
              requestFullscreenPlaybackCoverRelease(playbackVideoRef.current);
            }}
            onCanPlay={() => {
              const video = playbackVideoRef.current;
              if (video) {
                applyFullscreenPlaybackSpeed(video, fullscreenPlaybackSpeed);
                requestFullscreenPlaybackCoverRelease(video);
                if (fullscreenUserPausedRef.current) return;
                video.play().catch((error) => {
                  console.debug('Fullscreen playback canplay did not resume automatically', error);
                });
              }
            }}
            onPlaying={() => {
              requestFullscreenPlaybackCoverRelease(playbackVideoRef.current);
            }}
            onClick={() => {
              const video = playbackVideoRef.current;
              if (!video) return;
              applyFullscreenPlaybackSpeed(video, fullscreenPlaybackSpeed);
              if (video.paused) {
                video.play().catch(() => {});
              } else {
                video.pause();
              }
            }}
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'contain',
              position: 'absolute',
              inset: 0,
              zIndex: 1,
              backgroundColor: '#000',
              opacity: isFullscreenPlaybackFrameReady ? 1 : 0,
              transition: 'opacity 80ms linear',
              ...forcedVideoStyle
            }}
          />
        )}

        {isFullscreenCell && fullscreenPlaybackCoverFrame && (
          <img
            src={fullscreenPlaybackCoverFrame}
            alt=""
            aria-hidden="true"
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'contain',
              position: 'absolute',
              inset: 0,
              zIndex: 2,
              pointerEvents: 'none',
              backgroundColor: '#000'
            }}
          />
        )}
      </div>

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
          className={`stream-controls ${isTimelineFullscreenControls ? 'stream-controls-fullscreen' : ''}`}
          style={{
            position: 'absolute',
            left: isTimelineFullscreenControls ? 0 : undefined,
            right: isTimelineFullscreenControls ? 0 : '10px',
            bottom: isTimelineFullscreenControls ? 'var(--fullscreen-timeline-dock-height, 0px)' : '10px',
            width: isTimelineFullscreenControls ? '100%' : undefined,
            display: 'flex',
            gap: '10px',
            justifyContent: isTimelineFullscreenControls ? 'flex-end' : undefined,
            zIndex: isTimelineFullscreenControls ? 35 : 5,
            background: isTimelineFullscreenControls
              ? 'linear-gradient(to top, hsl(var(--overlay) / 0.62), hsl(var(--overlay) / 0.18), hsl(var(--overlay) / 0))'
              : 'hsl(var(--overlay) / 0.5)',
            padding: isTimelineFullscreenControls ? '8px 16px 10px' : '5px',
            borderRadius: isTimelineFullscreenControls ? 0 : '4px'
          }}
        >
        {hasLowQuality && (
            <StreamQualitySelector
              value={tileItemQuality}
              effectiveQuality={effectiveQuality}
              onChange={handleItemQualityChange}
            />
        )}
        {showFullStreamControls && (
              <SnapshotButton
                streamId={streamId}
                streamName={stream.name}
                onSnapshot={handleSnapshot}
              />
        )}
        {/* Pause for privacy button */}
        {showFullStreamControls && (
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
        )}
        {/* Audio playback toggle button (for hearing camera audio) */}
        {isPlaying && (!hasSharedSound || isFullscreenCell) && (
          <button
            className={`audio-toggle-btn ${audioEnabled ? 'active' : ''}`}
            title={audioEnabled ? t('live.muteCameraAudio') : t('live.unmuteCameraAudio')}
            onClick={() => (hasSharedSound ? onToggleSound?.() : setAudioEnabled(!audioEnabled))}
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
        {showFullStreamControls && stream.backchannel_enabled && isPlaying && (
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
        // {showFullStreamControls && stream.detection_based_recording && stream.detection_model && isPlaying && (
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
        {showFullStreamControls && stream.ptz_enabled && isPlaying && (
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
        {showFullStreamControls && live.state !== 'inactive' && (live.hasPicture || live.state !== 'unavailable') && (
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
        <button
          className="fullscreen-btn"
          title={t('live.toggleFullscreen')}
          data-id={streamId}
          data-name={stream.name}
          onClick={(e) => onToggleFullscreen(stream.name, e, cellRef.current)}
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"></path></svg>
        </button>
      </div>
      )}

      {/* Fullscreen-only timeline dock */}
      {isFullscreenCell && (live.state !== 'unavailable' || fullscreenPlayback) && (
        <FullscreenTimelineOverlay
          streamName={stream.name}
          isVisible={isFullscreenCell}
          mode="dock"
          playbackTimestamp={fullscreenPlaybackTimestamp}
          playbackSpeed={fullscreenPlaybackSpeed}
          onPlaybackSpeedChange={setFullscreenPlaybackSpeed}
          onPreviewSelect={handleFullscreenPreviewSelect}
          onReturnToLive={handleReturnToLive}
          playbackState={fullscreenPlaybackState}
          onTogglePause={handleFullscreenTogglePause}
          onDaySegments={(date, segments) => primeFullscreenSegments(stream.name, date, segments)}
        />
      )}

      {/* PTZ Controls overlay */}
      <PTZControls
        stream={stream}
        isVisible={showPTZControls && !isFullscreenCell}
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

      {!fullscreenPlayback && !privacyActive && (
        <>
          <LiveProgress live={live} onRetry={() => handleRetry({ reregister: live.failure?.kind === 'stream_missing' })} />
        </>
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
