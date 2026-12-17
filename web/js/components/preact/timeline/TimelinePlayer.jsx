/**
 * LightNVR Timeline Player Component
 * Handles video playback for the timeline
 */

import { useState, useEffect, useRef, useCallback } from 'preact/hooks';
import { timelineState } from './TimelinePage.jsx';
import { formatPlaybackTimeLabel, resolvePlaybackStreamName } from './timelineUtils.js';
import { showStatusMessage } from '../ToastContainer.jsx';
import { ConfirmDialog } from '../UI.jsx';
import { formatFilenameTimestamp, toUnixSeconds } from '../../../utils/date-utils.js';
import { useI18n } from '../../../i18n.js';
import { drawDetectionBoxes } from '../detection-overlay-utils.js';

// Timeout for cleaning up preloaded temporary video elements (in milliseconds).
const PRELOAD_CLEANUP_TIMEOUT_MS = 15000;
const NEXT_SEGMENT_PRELOAD_REMAINING_SECONDS = 8;
const SEAMLESS_ADVANCE_REMAINING_SECONDS = 0.25;
const SEAMLESS_ADVANCE_MAX_GAP_SECONDS = 10;
const DETECTION_TIME_WINDOW_SECONDS = 2; // Time window (seconds) for filtering visible detections around current playback time
const DETECTION_SCALE_BASE = 400; // Baseline display dimension (px) for detection overlay scaling

function getSegmentRecordingUrl(segment) {
  if (!segment?.id) {
    return '';
  }

  const segmentVersion = `${segment.id}-${segment.start_timestamp}-${segment.end_timestamp}`;
  return `/api/recordings/play/${segment.id}?v=${encodeURIComponent(segmentVersion)}`;
}

function ControlIcon({ type, className = 'h-3.5 w-3.5' }) {
  const common = {
    xmlns: 'http://www.w3.org/2000/svg',
    className,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: '2',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true'
  };

  if (type === 'fullscreen') {
    return (
      <svg {...common}>
        <path d="M8 3H5a2 2 0 0 0-2 2v3" />
        <path d="M16 3h3a2 2 0 0 1 2 2v3" />
        <path d="M21 16v3a2 2 0 0 1-2 2h-3" />
        <path d="M8 21H5a2 2 0 0 1-2-2v-3" />
      </svg>
    );
  }

  if (type === 'camera') {
    return (
      <svg {...common}>
        <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z" />
        <circle cx="12" cy="13" r="3" />
      </svg>
    );
  }

  if (type === 'detections') {
    return (
      <svg {...common}>
        <path d="M3 7V5a2 2 0 0 1 2-2h2" />
        <path d="M17 3h2a2 2 0 0 1 2 2v2" />
        <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
        <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
        <rect x="8" y="8" width="8" height="8" rx="1" />
      </svg>
    );
  }

  if (type === 'exit-fullscreen') {
    return (
      <svg {...common}>
        <path d="M8 3v3a2 2 0 0 1-2 2H3" />
        <path d="M21 8h-3a2 2 0 0 1-2-2V3" />
        <path d="M3 16h3a2 2 0 0 1 2 2v3" />
        <path d="M16 21v-3a2 2 0 0 1 2-2h3" />
      </svg>
    );
  }

  if (type === 'download') {
    return (
      <svg {...common}>
        <path d="M12 3v12" />
        <path d="m7 10 5 5 5-5" />
        <path d="M5 21h14" />
      </svg>
    );
  }

  if (type === 'trash') {
    return (
      <svg {...common}>
        <path d="M3 6h18" />
        <path d="M8 6V4h8v2" />
        <path d="M19 6 18 20H6L5 6" />
        <path d="M10 11v5" />
        <path d="M14 11v5" />
      </svg>
    );
  }

  return null;
}

/**
 * TimelinePlayer component
 * @returns {JSX.Element} TimelinePlayer component
 */
export function TimelinePlayer({ videoElementRef = null, autoFullscreen = false, cameraName = '', dateLabel = '' }) {
  const { t } = useI18n();
  // Local state
  const [currentSegmentIndex, setCurrentSegmentIndex] = useState(-1);
  const [segments, setSegments] = useState([]);
  const [playbackSpeed, setPlaybackSpeed] = useState(1.0);
  const [detections, setDetections] = useState([]);
  const [detectionOverlayEnabled, setDetectionOverlayEnabled] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [segmentRecordingData, setSegmentRecordingData] = useState(null);
  const [videoAspectRatio, setVideoAspectRatio] = useState('16 / 9');
  const [videoAspectValue, setVideoAspectValue] = useState(16 / 9);
  // When arriving from a Live View fullscreen session, show a one-time overlay
  // that lets the user re-enter fullscreen with a single click.  Browser security
  // (transient activation requirement) prevents auto-calling requestFullscreen()
  // after a page navigation, so we surface this clear call-to-action instead.
  const [showFullscreenPrompt, setShowFullscreenPrompt] = useState(autoFullscreen);

  // Refs
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const videoContainerRef = useRef(null);
  const lastTimeUpdateRef = useRef(null);
  const lastSegmentIdRef = useRef(null);
  const lastDetectionSegmentIdRef = useRef(null);
  const preloadedVideoCleanupRef = useRef(null);
  const preloadedSegmentIdRef = useRef(null);
  const advancingSegmentIdRef = useRef(null);
  const pendingAutoplayRef = useRef(false);

  const setVideoRefs = useCallback((node) => {
    videoRef.current = node;

    if (!videoElementRef) {
      return;
    }

    if (typeof videoElementRef === 'function') {
      videoElementRef(node);
      return;
    }

    videoElementRef.current = node;
  }, [videoElementRef]);

  const handleLoadedMetadata = useCallback((event) => {
    const video = event?.currentTarget || videoRef.current;
    if (!video?.videoWidth || !video?.videoHeight) {
      return;
    }

    setVideoAspectRatio(`${video.videoWidth} / ${video.videoHeight}`);
    setVideoAspectValue(video.videoWidth / video.videoHeight);
  }, []);

  const cleanupPreloadedVideo = useCallback(() => {
    if (typeof preloadedVideoCleanupRef.current !== 'function') {
      return;
    }

    preloadedVideoCleanupRef.current();
    preloadedVideoCleanupRef.current = null;
    preloadedSegmentIdRef.current = null;
  }, []);

  const preloadSegment = useCallback((segment) => {
    if (!segment?.id || preloadedSegmentIdRef.current === segment.id) {
      return;
    }

    const recordingUrl = getSegmentRecordingUrl(segment);
    if (!recordingUrl) {
      return;
    }

    cleanupPreloadedVideo();

    const tempVideo = document.createElement('video');
    tempVideo.preload = 'auto';
    tempVideo.muted = true;
    tempVideo.playsInline = true;
    tempVideo.src = recordingUrl;

    let tempCleanupTimeoutId = null;
    const cleanupTempVideo = () => {
      tempVideo.removeEventListener('error', cleanupTempVideo);
      try { tempVideo.pause(); } catch (e) { /* ignore */ }
      tempVideo.removeAttribute('src');
      try { tempVideo.load(); } catch (e) { /* ignore */ }
      if (tempCleanupTimeoutId !== null) {
        clearTimeout(tempCleanupTimeoutId);
        tempCleanupTimeoutId = null;
      }
      if (preloadedVideoCleanupRef.current === cleanupTempVideo) {
        preloadedVideoCleanupRef.current = null;
      }
      if (preloadedSegmentIdRef.current === segment.id) {
        preloadedSegmentIdRef.current = null;
      }
    };

    preloadedSegmentIdRef.current = segment.id;
    preloadedVideoCleanupRef.current = cleanupTempVideo;
    tempVideo.addEventListener('error', cleanupTempVideo);
    tempCleanupTimeoutId = setTimeout(cleanupTempVideo, PRELOAD_CLEANUP_TIMEOUT_MS);
    tempVideo.load();
  }, [cleanupPreloadedVideo]);

  const requestVideoPlay = useCallback((video) => {
    if (!video) {
      return Promise.resolve(false);
    }

    pendingAutoplayRef.current = true;
    video.muted = true;

    return video.play().then(() => {
      pendingAutoplayRef.current = false;
      return true;
    }).catch(error => {
      if (error.name !== 'AbortError') {
        console.error('Error playing video:', error);
        showStatusMessage(t('timeline.errorPlayingVideo', { message: error.message }), 'error');
        timelineState.setState({ isPlaying: false });
      }
      return false;
    });
  }, [t]);

  // Handle video playback based on state changes
  const handleVideoPlayback = useCallback((state) => {
    const video = videoRef.current;
    if (!video) return;

    // Check if we have valid segments and segment index
    if (!state.timelineSegments ||
        state.timelineSegments.length === 0 ||
        state.currentSegmentIndex < 0 ||
        state.currentSegmentIndex >= state.timelineSegments.length) {
      return;
    }

    // Get current segment
    const segment = state.timelineSegments[state.currentSegmentIndex];
    if (!segment) return;

    // Check if we need to load a new segment
    const segmentChanged = lastSegmentIdRef.current !== segment.id;

    // IMPORTANT: Only reload if the segment has actually changed
    // This prevents constant reloading
    const needsReload = segmentChanged || state.forceReload;

    // Calculate relative time within the segment
    let relativeTime = 0;

    if (state.currentTime !== null) {
      if (state.currentTime >= segment.start_timestamp && state.currentTime <= segment.end_timestamp) {
        // If current time is within this segment, calculate the relative position
        relativeTime = state.currentTime - segment.start_timestamp;
      } else if (state.currentTime < segment.start_timestamp) {
        // If current time is before this segment, start at the beginning
        relativeTime = 0;
      } else {
        // If current time is after this segment, start at the end
        relativeTime = segment.end_timestamp - segment.start_timestamp;
      }
    }

    // Only update the video if:
    // 1. We need to load a new segment, OR
    // 2. The user is dragging the cursor (indicated by a significant time change)
    const requestedSeek = state.prevCurrentTime !== null &&
                          Math.abs(state.currentTime - state.prevCurrentTime) > 0.001;
    const seekDrift = Math.abs((video.currentTime || 0) - relativeTime);
    const timeChanged = requestedSeek && (segmentChanged || seekDrift > 0.35 || !state.isPlaying);

    // Update last segment ID
    if (segmentChanged) {
      lastSegmentIdRef.current = segment.id;
      advancingSegmentIdRef.current = null;
    }

    // Handle playback
    if (needsReload) {
      // Load new segment
      loadSegment(segment, relativeTime, state.isPlaying);
    } else if (timeChanged) {
      // User is dragging the cursor, just update the current time
      video.currentTime = relativeTime;
      if (state.isPlaying && video.paused) {
        // A timeline click can land in the current segment; in that case we need
        // to resume playback after seeking instead of stopping at the new time.
        requestVideoPlay(video);
      }
    } else if (state.isPlaying && video.paused) {
      // Resume playback if needed
      requestVideoPlay(video);
    } else if (!state.isPlaying && !video.paused) {
      // Pause playback if needed
      video.pause();
    }

    // Update playback speed if needed
    if (video.playbackRate !== state.playbackSpeed) {
      video.playbackRate = state.playbackSpeed;
    }
  }, [
    requestVideoPlay,
  ]);

  // Subscribe to timeline state changes
  useEffect(() => {
    const listener = state => {
      // Update local state
      setCurrentSegmentIndex(state.currentSegmentIndex);
      setSegments(state.timelineSegments || []);
      setPlaybackSpeed(state.playbackSpeed);

      // Handle video playback
      handleVideoPlayback(state);
    };

    const unsubscribe = timelineState.subscribe(listener);

    // Initialize with current state immediately so we don't miss
    // segments that were already loaded before this component mounted
    listener(timelineState);

    return () => unsubscribe();
  }, [handleVideoPlayback]);

  useEffect(() => cleanupPreloadedVideo, [cleanupPreloadedVideo]);

  // Load a segment
  const loadSegment = useCallback((segment, seekTime = 0, autoplay = false) => {
    const video = videoRef.current;
    if (!video) return;

    let releasedDirectControl = false;
    const releaseLoadControl = (stateUpdate = {}) => {
      if (releasedDirectControl) {
        return;
      }
      releasedDirectControl = true;
      timelineState.directVideoControl = false;
      timelineState.setState(stateUpdate);
    };

    // Pause current playback while suppressing the native pause event from
    // cancelling the app's requested playing state.
    timelineState.directVideoControl = true;
    video.pause();

    // Set new source using a deterministic version to allow caching of identical segments
    const recordingUrl = getSegmentRecordingUrl(segment);

    // Set up event listeners for the new video
    const onLoadedMetadata = () => {
      // Check if the current time is within this segment
      // If so, use the relative position from the cursor
      let timeToSet = seekTime;

      // Check if we should preserve the cursor position
      if (timelineState.preserveCursorPosition && timelineState.currentTime !== null) {
        // Calculate the relative time within the segment
        if (timelineState.currentTime >= segment.start_timestamp &&
            timelineState.currentTime <= segment.end_timestamp) {
          // If the cursor is within this segment, use its position
          timeToSet = timelineState.currentTime - segment.start_timestamp;
        } else {
          // If the cursor is outside this segment but we want to preserve its position,
          // use the beginning or end of the segment based on which is closer
          const distanceToStart = Math.abs(timelineState.currentTime - segment.start_timestamp);
          const distanceToEnd = Math.abs(timelineState.currentTime - segment.end_timestamp);

          if (distanceToStart <= distanceToEnd) {
            timeToSet = 0; // Use start of segment
          } else {
            timeToSet = segment.end_timestamp - segment.start_timestamp; // Use end of segment
          }
        }
      } else if (timelineState.currentTime !== null &&
                 timelineState.currentTime >= segment.start_timestamp &&
                 timelineState.currentTime <= segment.end_timestamp) {
        // If not preserving cursor position but the current time is within this segment,
        // still use the relative position from the cursor
        timeToSet = timelineState.currentTime - segment.start_timestamp;
      }

      // Set current time, ensuring it's within valid bounds
      const segmentDuration = segment.end_timestamp - segment.start_timestamp;

      // Add a small buffer for positions near the beginning of the segment
      // This prevents the cursor from snapping to the start
      let validSeekTime = Math.min(Math.max(0, timeToSet), segmentDuration);

      // If we're very close to the start of the segment but not exactly at the start,
      // add a small offset to prevent snapping to the start
      if (validSeekTime > 0 && validSeekTime < 0.1) {
        // Ensure we're at least 0.1 seconds into the segment
        validSeekTime = 0.1;
      }

      video.currentTime = validSeekTime;

      // Set playback speed
      video.playbackRate = playbackSpeed;

      const allSegments = timelineState.timelineSegments || [];
      const currentIndex = allSegments.findIndex(candidate => candidate?.id === segment.id);
      const nextSegment = currentIndex !== -1 ? allSegments[currentIndex + 1] : null;
      if (nextSegment) {
        preloadSegment(nextSegment);
      }

      // Play if needed
      if (autoplay) {
        requestVideoPlay(video).then((played) => {
          if (!played && timelineState.isPlaying && video.paused) {
            window.setTimeout(() => {
              if (timelineState.isPlaying && videoRef.current === video && video.paused) {
                requestVideoPlay(video);
              }
            }, 50);
          }
          releaseLoadControl();
        });
      } else {
        releaseLoadControl();
      }

      // Remove event listener
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      video.removeEventListener('error', onLoadError);
    };

    const onLoadError = () => {
      releaseLoadControl({ isPlaying: false });
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      video.removeEventListener('error', onLoadError);
    };

    // Add event listener for metadata loaded
    video.addEventListener('loadedmetadata', onLoadedMetadata);
    video.addEventListener('error', onLoadError);

    // Set new source
    video.src = recordingUrl;
    video.load();
  }, [playbackSpeed, preloadSegment, requestVideoPlay]);

  // Handle video ended event
  const handleEnded = () => {
    // Use global state rather than local component state to avoid stale-closure
    // bugs where currentSegmentIndex / segments lag behind the true state.
    const currentIdx = timelineState.currentSegmentIndex;
    const allSegments = timelineState.timelineSegments;

    if (!allSegments || currentIdx < 0) return;

    if (currentIdx < allSegments.length - 1) {
      const nextIndex = currentIdx + 1;
      const nextSegment = allSegments[nextIndex];

      // Update state — handleVideoPlayback detects the new segment ID and calls
      // loadSegment(nextSegment, 0, true), which handles the actual video work.
      // Always start the next segment from the beginning so the seek position is
      // unambiguous (avoids the race where the old cursor position was used).
      timelineState.setState({
        currentSegmentIndex: nextIndex,
        currentTime: nextSegment.start_timestamp,
        prevCurrentTime: timelineState.currentTime,
        isPlaying: true,
      });
    } else {
      // End of all segments
      timelineState.setState({ isPlaying: false });
    }
  };

  // Handle native video play event (user pressed play inside the browser video controls)
  const handlePlay = () => {
    if (!timelineState.isPlaying) {
      timelineState.setState({ isPlaying: true });
    }
  };

  // Handle native video pause event (user pressed pause inside the browser video controls)
  const handlePause = () => {
    // Only sync if our own code didn't trigger the pause (e.g. during segment load)
    if (pendingAutoplayRef.current) {
      return;
    }

    if (timelineState.isPlaying && !timelineState.directVideoControl && !videoRef.current?.ended) {
      timelineState.setState({ isPlaying: false });
    }
  };

  // Handle video time update event
  const handleTimeUpdate = () => {
    const video = videoRef.current;
    if (!video) return;

    // Use global timeline state instead of local component state to avoid stale closure
    // issues during segment transitions. When the video fires an early timeupdate (e.g.
    // with video.currentTime === 0 immediately after src/load), the Preact re-render with
    // the new currentSegmentIndex may not have happened yet, so the local closure value
    // would still point to the previous segment and produce a wrong currentTime.
    const globalSegmentIndex = timelineState.currentSegmentIndex;
    const globalSegments = timelineState.timelineSegments;

    if (globalSegmentIndex < 0 ||
        !globalSegments ||
        globalSegments.length === 0 ||
        globalSegmentIndex >= globalSegments.length) {
      return;
    }

    const segment = globalSegments[globalSegmentIndex];
    if (!segment) return;

    const nextSegment = globalSegmentIndex < globalSegments.length - 1
      ? globalSegments[globalSegmentIndex + 1]
      : null;
    const segmentDuration = Number.isFinite(video.duration) && video.duration > 0
      ? video.duration
      : Math.max(segment.end_timestamp - segment.start_timestamp, 0);
    const remainingSeconds = segmentDuration - video.currentTime;

    if (
      nextSegment &&
      timelineState.isPlaying &&
      Number.isFinite(remainingSeconds) &&
      remainingSeconds <= NEXT_SEGMENT_PRELOAD_REMAINING_SECONDS
    ) {
      preloadSegment(nextSegment);
    }

    const nextGapSeconds = nextSegment
      ? Number(nextSegment.start_timestamp) - Number(segment.end_timestamp)
      : Infinity;
    if (
      nextSegment &&
      timelineState.isPlaying &&
      !timelineState.userControllingCursor &&
      !timelineState.cursorPositionLocked &&
      Number.isFinite(remainingSeconds) &&
      remainingSeconds <= SEAMLESS_ADVANCE_REMAINING_SECONDS &&
      nextGapSeconds <= SEAMLESS_ADVANCE_MAX_GAP_SECONDS &&
      advancingSegmentIdRef.current !== nextSegment.id
    ) {
      advancingSegmentIdRef.current = nextSegment.id;
      timelineState.setState({
        currentSegmentIndex: globalSegmentIndex + 1,
        currentTime: nextSegment.start_timestamp,
        prevCurrentTime: timelineState.currentTime,
        isPlaying: true
      });
      return;
    }

    const desiredTime = timelineState.currentTime;
    const isInitialPausedSyncEvent =
      !timelineState.isPlaying &&
      video.currentTime === 0 &&
      desiredTime !== null &&
      desiredTime > segment.start_timestamp &&
      desiredTime <= segment.end_timestamp;

    if (isInitialPausedSyncEvent) {
      return;
    }

    // Calculate current timestamp, handling timezone correctly
    const currentTime = segment.start_timestamp + video.currentTime;

    // Directly update the time display as well
    updateTimeDisplay(currentTime, segment);

    // Check if the user is controlling the cursor
    // If so, don't update the timeline state to avoid overriding the user's position
    if (timelineState.userControllingCursor) {
      return;
    }

    // If the cursor is being manually dragged, keep the UI stable and let the
    // drag handler own the selected timestamp until it releases control.
    if (timelineState.cursorPositionLocked) {
      return;
    }

    // Check if directVideoControl flag is set
    // If so, don't update the timeline state to avoid conflicts with TimelineControls
    if (timelineState.directVideoControl) {
      return;
    }

    // Update timeline state with the current time
    timelineState.setState({
      currentTime: currentTime,
      prevCurrentTime: lastTimeUpdateRef.current
    });

    // Update last time update
    lastTimeUpdateRef.current = currentTime;
  };

  // Add a direct time display update function
  const updateTimeDisplay = (time, segment = null) => {
    const timeDisplay = document.getElementById('time-display');
    if (!timeDisplay) return;
    const streamName = segment?.stream
      || segmentRecordingData?.stream
      || resolvePlaybackStreamName(segments, currentSegmentIndex, time);
    const formatted = formatPlaybackTimeLabel(time, streamName);
    timeDisplay.textContent = formatted || '00:00:00';
  };

  // Fetch recording data and detections when segment changes
  useEffect(() => {
    if (currentSegmentIndex < 0 || !segments || segments.length === 0 ||
        currentSegmentIndex >= segments.length) {
      setDetections([]);
      setSegmentRecordingData(null);
      lastDetectionSegmentIdRef.current = null;
      timelineState.setState({
        currentRecordingId: null,
        currentRecordingProtected: false,
        currentRecordingTags: []
      });
      return;
    }

    const segment = segments[currentSegmentIndex];
    if (!segment || !segment.id) return;

    // Don't refetch if same segment
    if (lastDetectionSegmentIdRef.current === segment.id) return;

    setSegmentRecordingData(null);
    timelineState.setState({
      currentRecordingId: segment.id,
      currentRecordingProtected: false,
      currentRecordingTags: []
    });
    lastDetectionSegmentIdRef.current = segment.id;

    // Fetch recording info to get stream name, timestamps, and protection status
    fetch(`/api/recordings/${segment.id}`)
      .then(async res => {
        if (res.ok) {
          return res.json();
        }

        // Log details for non-OK HTTP responses to aid debugging.
        let errorText = '';
        try {
          errorText = await res.text();
        } catch (e) {
          // Ignore secondary errors while attempting to read the body.
        }
        console.warn(
          'Failed to load recording info for timeline segment:',
          segment.id,
          'status:',
          res.status,
          res.statusText,
          errorText || '(no response body)'
        );
        return null;
      })
      .then(data => {
        if (!data) return;

        // Store recording data for action buttons
        setSegmentRecordingData(data);
        timelineState.setState({
          currentRecordingId: segment.id,
          currentRecordingProtected: !!data.protected
        });
        updateTimeDisplay(timelineState.currentTime ?? segment.start_timestamp, {
          stream: data.stream || segment.stream
        });

        // Fetch recording tags
        fetch(`/api/recordings/${segment.id}/tags`)
          .then(res => {
            if (!res.ok) {
              console.warn('Failed to load recording tags:', segment.id, 'status:', res.status, res.statusText);
              throw new Error(`Failed to load recording tags: ${res.status} ${res.statusText}`);
            }
            return res.json();
          })
          .then(tagData => timelineState.setState({ currentRecordingTags: tagData?.tags || [] }))
          .catch(() => timelineState.setState({ currentRecordingTags: [] }));

        if (!data.stream || !data.start_time || !data.end_time) return;

        const startTime = toUnixSeconds(data.start_time, { assumeUtc: true });
        const endTime = toUnixSeconds(data.end_time, { assumeUtc: true });
        if (startTime <= 0 || endTime <= 0) return;

        return fetch(`/api/detection/results/${encodeURIComponent(data.stream)}?start=${startTime}&end=${endTime}`);
      })
      .then(async res => {
        if (!res) {
          return null;
        }
        if (res.ok) {
          return res.json();
        }

        // Log details for non-OK HTTP responses when loading detections.
        let errorText = '';
        try {
          errorText = await res.text();
        } catch (e) {
          // Ignore secondary errors while attempting to read the body.
        }
        console.warn(
          'Failed to load detections HTTP response for timeline segment:',
          'status:',
          res.status,
          res.statusText,
          errorText || '(no response body)'
        );
        return null;
      })
      .then(data => {
        if (data && data.detections) {
          setDetections(data.detections);
        } else {
          setDetections([]);
        }
      })
      .catch(err => {
        console.warn('Failed to load detections for timeline segment:', err);
        setDetections([]);
      });
  }, [currentSegmentIndex, segments]);

  // Draw detection overlays on canvas
  const drawTimelineDetections = useCallback(() => {
    if (!canvasRef.current || !videoRef.current || !detectionOverlayEnabled) return;

    const video = videoRef.current;
    const canvas = canvasRef.current;

    const videoWidth = video.videoWidth;
    const videoHeight = video.videoHeight;
    if (!videoWidth || !videoHeight) return;

    const displayWidth = video.clientWidth;
    const displayHeight = video.clientHeight;
    canvas.width = displayWidth;
    canvas.height = displayHeight;

    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (!detections || detections.length === 0) return;

    // Get current segment to compute current timestamp
    if (currentSegmentIndex < 0 || currentSegmentIndex >= segments.length) return;
    const segment = segments[currentSegmentIndex];
    if (!segment) return;

    const currentTimestamp = segment.start_timestamp + video.currentTime;

    // Calculate letterbox offsets
    const videoAspect = videoWidth / videoHeight;
    const displayAspect = displayWidth / displayHeight;
    let drawWidth, drawHeight, offsetX = 0, offsetY = 0;

    if (videoAspect > displayAspect) {
      drawWidth = displayWidth;
      drawHeight = displayWidth / videoAspect;
      offsetY = (displayHeight - drawHeight) / 2;
    } else {
      drawHeight = displayHeight;
      drawWidth = displayHeight * videoAspect;
      offsetX = (displayWidth - drawWidth) / 2;
    }

    // Filter detections within a 2-second window of current time
    const timeWindow = DETECTION_TIME_WINDOW_SECONDS;
    const visibleDetections = detections.filter(d =>
      d.timestamp && Math.abs(d.timestamp - currentTimestamp) <= timeWindow
    );

    const scale = Math.max(1, Math.min(drawWidth, drawHeight) / DETECTION_SCALE_BASE);

    const fontSize = Math.round(Math.max(12, 14 * scale));
    drawDetectionBoxes({
      ctx,
      detections: visibleDetections,
      drawWidth,
      drawHeight,
      offsetX,
      offsetY,
      boxStrokeStyle: 'rgba(0, 255, 0, 0.8)',
      boxLineWidth: Math.max(2, 3 * scale),
      labelFont: `${fontSize}px Arial`,
      labelBackgroundStyle: 'rgba(0, 0, 0, 0.7)',
      labelHeight: fontSize + 8
    });

    // Continue animation if playing
    if (!video.paused && !video.ended) {
      requestAnimationFrame(drawTimelineDetections);
    }
  }, [detectionOverlayEnabled, detections, currentSegmentIndex, segments]);

  // Redraw detections on play/seek/timeupdate
  useEffect(() => {
    if (!detectionOverlayEnabled || !videoRef.current) return;
    const video = videoRef.current;

    const onEvent = () => drawTimelineDetections();
    video.addEventListener('play', onEvent);
    video.addEventListener('seeked', onEvent);
    video.addEventListener('timeupdate', onEvent);

    return () => {
      video.removeEventListener('play', onEvent);
      video.removeEventListener('seeked', onEvent);
      video.removeEventListener('timeupdate', onEvent);
    };
  }, [detectionOverlayEnabled, drawTimelineDetections]);

  // Track fullscreen state and redraw overlays when the player size changes.
  useEffect(() => {
    if (!videoRef.current || !videoContainerRef.current) return;

    const container = videoContainerRef.current;

    const handleFullscreenChange = () => {
      const fullscreenElement = document.fullscreenElement || document.webkitFullscreenElement;
      setIsFullscreen(fullscreenElement === container);
      setTimeout(() => {
        if (detectionOverlayEnabled) {
          drawTimelineDetections();
        }
      }, 100);
    };

    const resizeObserver = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
        if (detectionOverlayEnabled) {
          drawTimelineDetections();
        }
      })
      : null;

    if (resizeObserver) {
      resizeObserver.observe(container);
      resizeObserver.observe(videoRef.current);
    }

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
    handleFullscreenChange();

    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
      resizeObserver?.disconnect();
    };
  }, [detectionOverlayEnabled, drawTimelineDetections]);

  const handleToggleFullscreen = useCallback(async () => {
    const container = videoContainerRef.current;
    if (!container) return;

    try {
      const fullscreenElement = document.fullscreenElement || document.webkitFullscreenElement;
      if (fullscreenElement === container) {
        if (document.exitFullscreen) {
          await document.exitFullscreen();
        } else if (document.webkitExitFullscreen) {
          document.webkitExitFullscreen();
        }
        return;
      }

      if (container.requestFullscreen) {
        await container.requestFullscreen();
      } else if (container.webkitRequestFullscreen) {
        container.webkitRequestFullscreen();
      } else if (container.msRequestFullscreen) {
        container.msRequestFullscreen();
      } else {
        showStatusMessage(t('timeline.fullscreenNotSupported'), 'warning');
      }
    } catch (error) {
      console.error('Error toggling fullscreen:', error);
      showStatusMessage(t('timeline.couldNotToggleFullscreen', { message: error.message }), 'error');
    }
  }, [t]);

  // Get current segment ID
  const currentSegmentId = (currentSegmentIndex >= 0 && segments.length > 0 && currentSegmentIndex < segments.length)
    ? segments[currentSegmentIndex].id : null;

  // Delete the current segment's recording
  const handleDeleteRecording = useCallback(async () => {
    if (!currentSegmentId) return;
    try {
      const response = await fetch(`/api/recordings/${currentSegmentId}`, { method: 'DELETE' });
      if (!response.ok) throw new Error(t('timeline.failedToDeleteRecording'));
      showStatusMessage(t('timeline.recordingDeletedSuccessfully'), 'success');
      setShowDeleteConfirm(false);
      setSegmentRecordingData(null);
      lastDetectionSegmentIdRef.current = null;

      // Tell TimelinePage to reload segments and advance to the next recording
      window.dispatchEvent(new CustomEvent('timeline-recording-deleted', {
        detail: { id: currentSegmentId }
      }));
    } catch (error) {
      console.error('Error deleting recording:', error);
      showStatusMessage(t('recordings.errorMessage', { message: error.message }), 'error');
      setShowDeleteConfirm(false);
    }
  }, [currentSegmentId, t]);

  // Take a snapshot of the current video frame
  const handleSnapshot = useCallback(() => {
    if (!videoRef.current) return;
    const video = videoRef.current;
    if (!video.videoWidth || !video.videoHeight) {
      showStatusMessage(t('timeline.cannotTakeSnapshotVideoNotLoaded'), 'error');
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    const streamName = segmentRecordingData?.stream || 'timeline';
    const timestamp = formatFilenameTimestamp();
    const fileName = `snapshot-${streamName.replace(/\s+/g, '-')}-${timestamp}.jpg`;

    canvas.toBlob((blob) => {
      if (!blob) {
        showStatusMessage(t('timeline.failedToCreateSnapshot'), 'error');
        return;
      }
      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();

      const cleanupDownload = () => {
        if (document.body.contains(link)) document.body.removeChild(link);
        URL.revokeObjectURL(blobUrl);
      };

      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => {
          cleanupDownload();
        });
      } else {
        setTimeout(() => {
          cleanupDownload();
        }, 0);
      }

      showStatusMessage(`Snapshot saved: ${fileName}`, 'success', 2000);
    }, 'image/jpeg', 0.95);
  }, [segmentRecordingData, t]);

  return (
    <>
      {/* Top bar: what is playing on the left, recording actions on the right */}
      <div className="tl-topbar">
        <div className="tl-topbar-title">
          <span className="tl-live-dot" aria-hidden="true" />
          <span className="tl-topbar-camera" title={cameraName}>{cameraName}</span>
          {dateLabel && <span className="tl-topbar-date">{dateLabel}</span>}
        </div>

        <div className="tl-topbar-actions">
          {/* Deferred for this version: detection UI hidden, backend kept */}
          {
          // <label
          //   className={`tl-btn tl-btn--toggle${detectionOverlayEnabled ? ' is-active' : ''}`}
          //   data-keyboard-nav-preserve
          //   title={t('recordings.detections')}
          // >
          //   <input
          //     type="checkbox"
          //     id="timeline-detection-overlay"
          //     className="checkbox checkbox-sm tl-visually-hidden"
          //     checked={detectionOverlayEnabled}
          //     onChange={(e) => setDetectionOverlayEnabled(e.target.checked)}
          //   />
          //   <ControlIcon type="detections" className="tl-icon" />
          //   <span className="tl-btn-label">{t('recordings.detections')}</span>
          //   {detections.length > 0 && <span className="tl-badge">{detections.length}</span>}
          // </label>
          }

          {currentSegmentId && (
            <>
              <button
                type="button"
                data-keyboard-nav-preserve
                className="tl-btn"
                onClick={handleSnapshot}
                title={t('timeline.takeSnapshot')}
              >
                <ControlIcon type="camera" className="tl-icon" />
                <span className="tl-btn-label">{t('timeline.snapshot')}</span>
              </button>
              <a
                data-keyboard-nav-preserve
                className="tl-btn"
                href={`/api/recordings/download/${currentSegmentId}`}
                download
                title={t('recordings.download')}
              >
                <ControlIcon type="download" className="tl-icon" />
                <span className="tl-btn-label">{t('recordings.download')}</span>
              </a>
            </>
          )}

          <button
            type="button"
            data-keyboard-nav-preserve
            className="tl-btn"
            onClick={handleToggleFullscreen}
            title={isFullscreen ? t('timeline.exitFullscreen') : t('timeline.enterFullscreen')}
          >
            <ControlIcon type={isFullscreen ? 'exit-fullscreen' : 'fullscreen'} className="tl-icon" />
            <span className="tl-btn-label">{isFullscreen ? t('timeline.exitFullscreen') : t('timeline.fullscreen')}</span>
          </button>

          {currentSegmentId && (
            <>
              <span className="tl-divider" aria-hidden="true" />
              <button
                type="button"
                data-keyboard-nav-preserve
                className="tl-btn tl-btn--danger"
                onClick={() => setShowDeleteConfirm(true)}
                title={t('timeline.deleteRecording')}
                aria-label={t('timeline.deleteRecording')}
              >
                <ControlIcon type="trash" className="tl-icon" />
              </button>
            </>
          )}
        </div>
      </div>

      <div className="timeline-player-container timeline-player-stage" id="video-player">
        <div
          ref={videoContainerRef}
          data-testid="timeline-video-container"
          className="timeline-video-surface relative w-full overflow-hidden bg-black"
          style={isFullscreen
            ? { width: '100vw', height: '100vh' }
            : {
              '--timeline-video-aspect': videoAspectRatio,
              '--timeline-video-aspect-value': videoAspectValue
            }}
        >
          <video
              ref={setVideoRefs}
              className="w-full h-full object-contain"
              muted
              playsInline
              onPlay={handlePlay}
              onPause={handlePause}
              onEnded={handleEnded}
              onLoadedMetadata={handleLoadedMetadata}
              onTimeUpdate={handleTimeUpdate}
          ></video>

          {/* Click guard — sits above the video surface to intercept Firefox's
              native click-to-play/pause behaviour.  pointerdown events still
              propagate to the document so the fine-mode keyboard-nav handler
              works normally.  Double-click forwards to the fullscreen toggle
              since the video's own ondblclick is shadowed by this guard.
              Playback is controlled from the console bar and the timeline
              (the native control bar is not shown). */}
          <div
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              zIndex: 1,
            }}
            onDblClick={() => handleToggleFullscreen()}
          />

          {/* Detection overlay canvas */}
          {detectionOverlayEnabled && (
            <canvas
              ref={canvasRef}
              className="absolute top-0 left-0 w-full h-full pointer-events-none"
              style={{ zIndex: 2 }}
            />
          )}

          {/* Fullscreen prompt — shown when arriving from a Live View fullscreen session.
              Clicking the overlay is the user gesture needed for requestFullscreen(). */}
          {showFullscreenPrompt && (
            <div
              className="absolute inset-0 flex items-center justify-center cursor-pointer rounded-lg"
              style={{ zIndex: 10, backgroundColor: 'hsl(var(--overlay) / 0.65)' }}
              onClick={async () => {
                setShowFullscreenPrompt(false);
                await handleToggleFullscreen();
              }}
            >
              <div className="flex flex-col items-center gap-3 text-white pointer-events-none select-none">
                <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24"
                     fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" />
                </svg>
                <span className="text-sm font-medium">{t('timeline.clickToEnterFullscreen')}</span>
              </div>
              <button
                className="absolute top-2 right-2 w-7 h-7 flex items-center justify-center rounded-full text-lg leading-none"
                style={{ backgroundColor: 'hsl(var(--overlay) / 0.4)', color: 'hsl(var(--on-overlay) / 0.7)' }}
                onClick={(e) => { e.stopPropagation(); setShowFullscreenPrompt(false); }}
                aria-label={t('timeline.exitFullscreen')}
              >×</button>
            </div>
          )}

          {/* Add a message for invalid segments */}
          <div
            className={`absolute inset-0 flex items-center justify-center bg-black bg-opacity-70 text-white text-center p-4 ${currentSegmentIndex >= 0 && segments.length > 0 ? 'hidden' : ''}`}
          >
            <div>
              <p className="mb-2">{t('timeline.noValidSegmentSelected')}</p>
              <p className="text-sm">{t('timeline.selectSegmentOrPlay')}</p>
            </div>
          </div>
        </div>
      </div>

      {/* Delete confirmation */}
      <ConfirmDialog
        isOpen={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        onConfirm={handleDeleteRecording}
        title={t('timeline.deleteRecording')}
        message={t('timeline.deleteRecordingConfirmation')}
        confirmLabel={t('common.delete')}
      />
    </>
  );
}
