/**
 * UI utility components for LightNVR
 * JSX version of UI components
 */

import { createContext } from 'preact';
import { useState, useEffect, useRef, useCallback } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { showStatusMessage } from './ToastContainer.jsx';
import { formatUtils } from './recordings/formatUtils.js';
import { formatFilenameTimestamp, nowMilliseconds } from '../../utils/date-utils.js';
import { drawDetectionBoxes } from './detection-overlay-utils.js';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import customParseFormat from 'dayjs/plugin/customParseFormat';

// Initialize dayjs plugins
dayjs.extend(utc);
dayjs.extend(customParseFormat);

/**
 * Parse a recording timestamp to Unix seconds.
 * Accepts a Unix epoch number (seconds), an ISO 8601 string ("2026-02-18T05:00:00Z"),
 * or the legacy "YYYY-MM-DD HH:mm:ss UTC" string from older server versions.
 * @param {number|string} value - Timestamp value
 * @returns {number} Unix timestamp in seconds, or 0 if parsing fails
 */
const parseRecordingTimestamp = (value) => {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') return value > 0 ? value : 0;
  const parsed = dayjs.utc(value);
  return parsed.isValid() ? parsed.unix() : 0;
};

const formatPlaybackClockLabel = (timestamp) => {
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return '';
  }

  return new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  }).format(new Date(timestamp * 1000));
};

// Create contexts for modals
export const ModalContext = createContext({
  showVideoModal: () => {},
  showSnapshotPreview: () => {}
});

/**
 * DeleteConfirmationModal component for Preact
 * @param {Object} props - Component props
 * @param {boolean} props.isOpen - Whether the modal is open
 * @param {Function} props.onClose - Function to call when the modal is closed
 * @param {Function} props.onConfirm - Function to call when delete is confirmed
 * @param {string} props.mode - Delete mode ('single', 'selected' or 'all')
 * @param {number} props.count - Number of items selected (for 'selected' mode)
 * @param {string} [props.recordingName] - Stream name of the recording (for 'single' mode)
 * @returns {JSX.Element} DeleteConfirmationModal component
 */
export function DeleteConfirmationModal(props) {
  const { isOpen, onClose, onConfirm, mode, count, recordingName } = props;

  if (!isOpen) return null;

  // Determine title and message based on mode
  let title = 'Confirm Delete';
  let message = 'Are you sure you want to delete this item?';

  if (mode === 'single') {
    title = 'Delete Recording';
    message = `Are you sure you want to delete this recording from ${recordingName || 'this stream'}? This action cannot be undone.`;
  } else if (mode === 'selected') {
    title = 'Delete Selected Recordings';
    message = `Are you sure you want to delete ${count} selected recording${count !== 1 ? 's' : ''}?`;
  } else if (mode === 'all') {
    title = 'Delete All Filtered Recordings';
    message = 'Are you sure you want to delete all recordings matching the current filters? This action cannot be undone.';
  }

  // Handle escape key
  const handleKeyDown = (e) => {
    if (e.key === 'Escape') {
      onClose();
    }
  };

  // Handle background click
  const handleBackgroundClick = (e) => {
    if (e.target === e.currentTarget) {
      onClose();
    }
  };

  return (
    <div
      class="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
      onClick={handleBackgroundClick}
      onKeyDown={handleKeyDown}
    >
      <div class="ui-dialog p-6 max-w-md mx-auto">
        <div class="mb-4">
          <h3 class="text-lg font-semibold text-foreground">{title}</h3>
        </div>

        <p class="text-muted-foreground mb-6">{message}</p>

        <div class="flex justify-end space-x-3">
          <button
            class="btn btn-secondary"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            class="btn btn-danger"
            onClick={onConfirm}
          >
            Delete
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * ConfirmDialog - A generic warning confirmation dialog
 * @param {Object} props
 * @param {boolean} props.isOpen - Whether the dialog is open
 * @param {Function} props.onClose - Called when the dialog is dismissed (Cancel or backdrop)
 * @param {Function} props.onConfirm - Called when the user confirms
 * @param {string} props.title - Dialog heading
 * @param {string} props.message - Dialog body text
 * @param {string} [props.confirmLabel='Continue'] - Label for the confirm button
 */
export function ConfirmDialog({ isOpen, onClose, onConfirm, title, message, confirmLabel = 'Continue' }) {
  const backdropRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleBackdropClick = (e) => {
    if (e.target === backdropRef.current) onClose();
  };

  const handleConfirm = () => {
    onConfirm();
    onClose();
  };

  return createPortal(
    <div
      ref={backdropRef}
      data-keyboard-nav-preserve
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
      onClick={handleBackdropClick}
    >
      <div className="ui-dialog p-6 max-w-md w-full mx-4">
        <div className="flex items-start mb-4">
          <div className="flex-shrink-0 w-10 h-10 rounded-full bg-warning-muted flex items-center justify-center mr-3 mt-0.5">
            <svg className="w-5 h-5 text-warning" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
            </svg>
          </div>
          <h3 className="text-base font-semibold pt-2">{title}</h3>
        </div>
        <p className="text-sm text-muted-foreground mb-6 ml-12">{message}</p>
        <div className="flex justify-end space-x-3">
          <button
            className="px-4 py-2 border border-border rounded-md text-sm font-medium hover:bg-muted transition-colors focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-primary"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            className="btn btn-primary"
            onClick={handleConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

/**
 * SnapshotPreviewModal component
 * @param {Object} props - Component props
 * @param {boolean} props.isOpen - Whether the modal is open
 * @param {Function} props.onClose - Function to call when the modal is closed
 * @param {string} props.imageData - Image data URL
 * @param {string} props.streamName - Stream name
 * @returns {JSX.Element} SnapshotPreviewModal component
 */
export function SnapshotPreviewModal({ isOpen, onClose, imageData, streamName, onDownload }) {
  const modalRef = useRef(null);

  useEffect(() => {
    // Handle escape key
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };

    document.addEventListener('keydown', handleKeyDown);

    // Animate in
    if (isOpen && modalRef.current) {
      setTimeout(() => {
        const modalContent = modalRef.current.querySelector('.modal-content');
        if (modalContent) {
          modalContent.classList.remove('scale-95', 'opacity-0');
          modalContent.classList.add('scale-100', 'opacity-100');
        }
      }, 10);
    }

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  // Handle background click
  const handleBackgroundClick = (e) => {
    if (e.target === e.currentTarget) {
      onClose();
    }
  };

  if (!isOpen) return null;

  return createPortal(
    <div
      ref={modalRef}
      id="snapshot-preview-modal"
      className="fixed inset-0 bg-black bg-opacity-75 flex items-center justify-center z-50"
      onClick={handleBackgroundClick}
    >
      <div className="ui-dialog modal-content max-w-4xl max-h-[90vh] flex flex-col transform transition-all duration-300 ease-out scale-95 opacity-0" style={{ width: '90%' }}>
        <div className="flex justify-between items-center p-4 border-b border-border">
          <h3 id="snapshot-preview-title" className="text-lg font-semibold text-foreground">
            {streamName ? `Snapshot: ${streamName}` : 'Snapshot'}
          </h3>
          <button
            className="btn btn-ghost btn-circle btn-sm text-lg leading-none close"
            onClick={onClose}
          >
            ✕
          </button>
        </div>
        <div className="p-4 overflow-auto flex-grow">
          <img
            id="snapshot-preview-image"
            className="max-w-full max-h-[70vh] mx-auto"
            src={imageData}
            alt="Snapshot"
          />
        </div>
        <div className="p-4 border-t border-border flex justify-end space-x-2">
          <button
            id="snapshot-download-btn"
            className="btn btn-primary"
            onClick={onDownload}
          >
            Download
          </button>
          <button
            id="snapshot-close-btn"
            className="btn btn-secondary"
            onClick={onClose}
          >
            Close
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

/**
 * VideoModal component
 * @param {Object} props - Component props
 * @param {boolean} props.isOpen - Whether the modal is open
 * @param {Function} props.onClose - Function to call when the modal is closed
 * @param {string} props.videoUrl - URL of the video to display
 * @param {string} props.title - Title for the video
 * @param {string} props.downloadUrl - Optional URL for downloading the video
 * @returns {JSX.Element} VideoModal component
 */
export function VideoModal({ isOpen, onClose, videoUrl, title, downloadUrl }) {
  console.log('VideoModal rendered with props:', { isOpen, videoUrl, title });

  const [detectionOverlayEnabled, setDetectionOverlayEnabled] = useState(false);
  const [timeWindow, setTimeWindow] = useState(2);
  const [detections, setDetections] = useState([]);
  const [recordingData, setRecordingData] = useState(null);
  const [detectionStatus, setDetectionStatus] = useState('No detections loaded');
  const [currentSpeed, setCurrentSpeed] = useState(1.0);
  const [currentPlaybackSeconds, setCurrentPlaybackSeconds] = useState(0);
  const [videoDurationSeconds, setVideoDurationSeconds] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isProtected, setIsProtected] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const modalRef = useRef(null);
  const videoContainerRef = useRef(null);
  const playbackTimelineRef = useRef(null);
  const playbackScrubStateRef = useRef({ isDragging: false, pointerId: null });

  const updatePlaybackSeconds = useCallback((video) => {
    const nextSeconds = Math.max(0, Math.floor(video?.currentTime || 0));
    setCurrentPlaybackSeconds(prev => prev === nextSeconds ? prev : nextSeconds);
  }, []);

  const recordingStartTimestamp = recordingData ? parseRecordingTimestamp(recordingData.start_time) : 0;
  const recordingEndTimestamp = recordingData ? parseRecordingTimestamp(recordingData.end_time) : 0;
  const recordedDurationSeconds = recordingStartTimestamp > 0 &&
    recordingEndTimestamp > recordingStartTimestamp
    ? recordingEndTimestamp - recordingStartTimestamp
    : 0;
  const totalDurationSeconds = Math.max(videoDurationSeconds, recordedDurationSeconds);
  const playbackProgressPercent = totalDurationSeconds > 0
    ? Math.min((currentPlaybackSeconds / totalDurationSeconds) * 100, 100)
    : 0;
  const absolutePlaybackTimestamp = recordingStartTimestamp > 0
    ? recordingStartTimestamp + currentPlaybackSeconds
    : 0;
  const timelineDetectionMarkers = totalDurationSeconds > 0 && recordingStartTimestamp > 0
    ? detections
      .filter((detection) => Number.isFinite(detection?.timestamp))
      .map((detection, index) => {
        const offsetSeconds = detection.timestamp - recordingStartTimestamp;
        if (offsetSeconds < 0 || offsetSeconds > totalDurationSeconds) {
          return null;
        }

        return {
          key: `${detection.timestamp}-${detection.label || 'detection'}-${index}`,
          left: (offsetSeconds / totalDurationSeconds) * 100,
          label: detection.label || 'Detection'
        };
      })
      .filter(Boolean)
    : [];

  const seekToRatio = useCallback((ratio) => {
    const video = videoRef.current;
    const safeDuration = totalDurationSeconds;
    if (!video || safeDuration <= 0) {
      return;
    }

    const clampedRatio = Math.max(0, Math.min(ratio, 1));
    const nextTime = clampedRatio * safeDuration;
    video.currentTime = nextTime;
    updatePlaybackSeconds(video);
  }, [totalDurationSeconds, updatePlaybackSeconds]);

  const updateSeekFromPointer = useCallback((event) => {
    const timelineElement = playbackTimelineRef.current;
    if (!timelineElement) {
      return;
    }

    const rect = timelineElement.getBoundingClientRect();
    if (!rect.width) {
      return;
    }

    const ratio = (event.clientX - rect.left) / rect.width;
    seekToRatio(ratio);
  }, [seekToRatio]);

  // Handle escape key and cleanup
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };

    if (isOpen) {
      console.log('VideoModal opened, setting up event listeners');
      document.addEventListener('keydown', handleKeyDown);

      // Reset video element when modal opens
      if (videoRef.current) {
        videoRef.current.load();
        videoRef.current.ondblclick = () => handleToggleFullscreen();
      }
    }

    return () => {
      console.log('VideoModal cleanup');
      document.removeEventListener('keydown', handleKeyDown);

      // Cleanup video element when component unmounts or modal closes
      if (videoRef.current) {
        // Pause and reset video src to stop any ongoing requests
        try {
          videoRef.current.pause();
          videoRef.current.removeAttribute('src');
          videoRef.current.load();
        } catch (e) {
          console.error('Error cleaning up video element:', e);
        }
      }
    };
  }, [isOpen, onClose]);

  // Fetch recording data and detections
  useEffect(() => {
    if (!isOpen || !videoUrl) return;

    // Extract recording ID from URL
    const recordingIdMatch = videoUrl.match(/\/play\/(\d+)/);
    if (!recordingIdMatch || !recordingIdMatch[1]) return;

    const recordingId = parseInt(recordingIdMatch[1], 10);

    // Fetch recording data
    const fetchRecordingData = async () => {
      try {
        const response = await fetch(`/api/recordings/${recordingId}`);
        if (!response.ok) throw new Error('Failed to fetch recording data');

        const data = await response.json();
        setRecordingData(data);
        setIsProtected(!!data.protected);

        // If we have recording data, fetch detections
        if (data && data.stream && data.start_time && data.end_time) {
          const startTime = parseRecordingTimestamp(data.start_time);
          const endTime = parseRecordingTimestamp(data.end_time);

          console.log('[VideoModal] Detection fetch debug:', {
            stream: data.stream,
            start_time_raw: data.start_time,
            end_time_raw: data.end_time,
            startTime_parsed: startTime,
            endTime_parsed: endTime,
            detection_labels: data.detection_labels,
            has_detection: data.has_detection
          });

          if (startTime === 0 || endTime === 0) {
            console.error('Failed to parse recording timestamps:', data.start_time, data.end_time);
            setDetectionStatus('Error: Invalid recording timestamps');
            return;
          }

          const detectionsUrl = `/api/detection/results/${data.stream}?start=${startTime}&end=${endTime}`;
          console.log('[VideoModal] Fetching detections from:', detectionsUrl);

          const detectionsResponse = await fetch(detectionsUrl);

          if (!detectionsResponse.ok) throw new Error('Failed to fetch detections');

          const detectionsData = await detectionsResponse.json();
          console.log('[VideoModal] Detections response:', detectionsData);
          const fetchedDetections = detectionsData.detections || [];
          setDetections(fetchedDetections);

          if (fetchedDetections.length > 0) {
            setDetectionStatus(`${fetchedDetections.length} detection${fetchedDetections.length !== 1 ? 's' : ''} available`);
          } else {
            setDetectionStatus('No detections found for this recording');
          }
        }
      } catch (error) {
        console.error('Error fetching data:', error);
        setDetectionStatus('Error loading detections');
      }
    };

    fetchRecordingData();
  }, [isOpen, videoUrl]);

  useEffect(() => {
    if (!isOpen) {
      setCurrentPlaybackSeconds(0);
      setVideoDurationSeconds(0);
      return;
    }

    setCurrentPlaybackSeconds(0);
    setVideoDurationSeconds(0);
  }, [isOpen, videoUrl]);

  // Extract recording ID from URL
  const recordingId = videoUrl ? (() => {
    const m = videoUrl.match(/\/play\/(\d+)/);
    return m ? parseInt(m[1], 10) : null;
  })() : null;

  // Toggle protection for the current recording
  const handleToggleProtection = useCallback(async () => {
    if (!recordingId) return;
    const newState = !isProtected;
    try {
      const response = await fetch(`/api/recordings/${recordingId}/protect`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ protected: newState }),
      });
      if (!response.ok) throw new Error(`Failed to ${newState ? 'protect' : 'unprotect'} recording`);
      setIsProtected(newState);
      showStatusMessage(
        newState ? 'Recording protected from automatic deletion' : 'Recording protection removed',
        'success'
      );

      // Notify RecordingsView to update the list locally
      window.dispatchEvent(new CustomEvent('recording-protected', {
        detail: { id: recordingId, protected: newState }
      }));
    } catch (error) {
      console.error('Error toggling protection:', error);
      showStatusMessage(`Error: ${error.message}`, 'error');
    }
  }, [recordingId, isProtected]);

  // Delete the current recording
  const handleDeleteRecording = useCallback(async () => {
    if (!recordingId) return;
    try {
      const response = await fetch(`/api/recordings/${recordingId}`, { method: 'DELETE' });
      if (!response.ok) throw new Error('Failed to delete recording');
      showStatusMessage('Recording deleted successfully', 'success');
      setShowDeleteConfirm(false);

      // Notify RecordingsView to remove the recording locally
      window.dispatchEvent(new CustomEvent('recording-deleted', {
        detail: { id: recordingId }
      }));

      onClose();
    } catch (error) {
      console.error('Error deleting recording:', error);
      showStatusMessage(`Error: ${error.message}`, 'error');
      setShowDeleteConfirm(false);
    }
  }, [recordingId, onClose]);

  // Take a snapshot of the current video frame
  const handleSnapshot = useCallback(() => {
    if (!videoRef.current) return;
    const video = videoRef.current;
    if (!video.videoWidth || !video.videoHeight) {
      showStatusMessage('Cannot take snapshot: Video not loaded', 'error');
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    const streamName = recordingData?.stream || 'recording';
    const timestamp = formatFilenameTimestamp();
    const fileName = `snapshot-${streamName.replace(/\s+/g, '-')}-${timestamp}.jpg`;

    canvas.toBlob((blob) => {
      if (!blob) {
        showStatusMessage('Failed to create snapshot', 'error');
        return;
      }
      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      setTimeout(() => {
        if (document.body.contains(link)) document.body.removeChild(link);
        URL.revokeObjectURL(blobUrl);
      }, 1000);
      showStatusMessage(`Snapshot saved: ${fileName}`, 'success', 2000);
    }, 'image/jpeg', 0.95);
  }, [recordingData]);

  // Draw detections on canvas
  const drawDetections = useCallback(() => {
    if (!detectionOverlayEnabled || !videoRef.current || !canvasRef.current || detections.length === 0) {
      return;
    }

    const video = videoRef.current;
    const canvas = canvasRef.current;

    // Get native video dimensions
    const videoWidth = video.videoWidth;
    const videoHeight = video.videoHeight;

    if (videoWidth === 0 || videoHeight === 0) {
      requestAnimationFrame(drawDetections);
      return;
    }

    // Set canvas to match the displayed element size (not native resolution)
    const displayWidth = video.clientWidth;
    const displayHeight = video.clientHeight;
    canvas.width = displayWidth;
    canvas.height = displayHeight;

    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Calculate letterbox / pillarbox offsets (video uses object-contain)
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

    // Get current video time in seconds
    const currentTime = video.currentTime;

    if (!recordingData || !recordingData.start_time) {
      return;
    }

    const recordingStartTime = parseRecordingTimestamp(recordingData.start_time);
    if (recordingStartTime === 0) {
      console.error('Failed to parse recording start time:', recordingData.start_time);
      return;
    }

    const currentTimestamp = recordingStartTime + Math.floor(currentTime);

    // Filter detections to only show those within the time window
    const visibleDetections = detections.filter(detection => {
      if (!detection.timestamp) return false;
      return Math.abs(detection.timestamp - currentTimestamp) <= timeWindow;
    });

    // Update status
    if (visibleDetections.length > 0) {
      setDetectionStatus(`Showing ${visibleDetections.length} detection${visibleDetections.length !== 1 ? 's' : ''} at current time`);
    } else {
      setDetectionStatus(`No detections at current time (${detections.length} total)`);
    }

    const scale = Math.max(1, Math.min(drawWidth, drawHeight) / 400);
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

    // Request next frame if video is playing
    if (!video.paused && !video.ended) {
      requestAnimationFrame(drawDetections);
    }
  }, [detectionOverlayEnabled, detections, recordingData, timeWindow]);

  // Set up video event listeners
  useEffect(() => {
    if (!isOpen || !videoRef.current) return;

    const video = videoRef.current;

    const handleLoadedMetadata = () => {
      const nextDuration = Number.isFinite(video.duration) ? Math.max(0, Math.floor(video.duration)) : 0;
      setVideoDurationSeconds(nextDuration);
      updatePlaybackSeconds(video);
    };

    const handleDurationChange = () => {
      const nextDuration = Number.isFinite(video.duration) ? Math.max(0, Math.floor(video.duration)) : 0;
      setVideoDurationSeconds(nextDuration);
    };

    const handlePlay = () => {
      updatePlaybackSeconds(video);
      if (detectionOverlayEnabled) {
        drawDetections();
      }
    };

    const handleSeeked = () => {
      updatePlaybackSeconds(video);
      if (detectionOverlayEnabled) {
        drawDetections();
      }
    };

    const handleTimeUpdate = () => {
      updatePlaybackSeconds(video);
      if (detectionOverlayEnabled) {
        // Don't redraw on every timeupdate as it's too frequent
        // Instead, redraw every 0.5 seconds
        const currentTime = Math.floor(video.currentTime * 2) / 2;
        if (video.lastDrawnTime !== currentTime) {
          video.lastDrawnTime = currentTime;
          drawDetections();
        }
      }
    };

    video.addEventListener('loadedmetadata', handleLoadedMetadata);
    video.addEventListener('durationchange', handleDurationChange);
    video.addEventListener('play', handlePlay);
    video.addEventListener('seeked', handleSeeked);
    video.addEventListener('timeupdate', handleTimeUpdate);

    return () => {
      video.removeEventListener('loadedmetadata', handleLoadedMetadata);
      video.removeEventListener('durationchange', handleDurationChange);
      video.removeEventListener('play', handlePlay);
      video.removeEventListener('seeked', handleSeeked);
      video.removeEventListener('timeupdate', handleTimeUpdate);
    };
  }, [isOpen, detectionOverlayEnabled, drawDetections, updatePlaybackSeconds]);

  // Handle video URL changes
  useEffect(() => {
    if (isOpen && videoUrl && videoRef.current) {
      console.log('Video URL changed, loading new video');
      videoRef.current.load();
    }
  }, [isOpen, videoUrl]);

  // Update detection overlay when enabled/disabled
  useEffect(() => {
    if (detectionOverlayEnabled) {
      if (canvasRef.current) {
        canvasRef.current.style.display = 'block';
      }
      drawDetections();
    } else {
      if (canvasRef.current) {
        canvasRef.current.style.display = 'none';
      }
    }
  }, [detectionOverlayEnabled, drawDetections]);

  // Track fullscreen state and redraw overlays when the player size changes.
  useEffect(() => {
    if (!isOpen || !videoRef.current || !videoContainerRef.current) return;

    const container = videoContainerRef.current;
    let redrawTimeoutId = null;

    const scheduleRedraw = () => {
      if (redrawTimeoutId !== null) {
        clearTimeout(redrawTimeoutId);
      }
      redrawTimeoutId = setTimeout(() => {
        if (detectionOverlayEnabled) {
          drawDetections();
        }
      }, 100);
    };

    const handleFullscreenChange = () => {
      const fullscreenElement = document.fullscreenElement || document.webkitFullscreenElement;
      setIsFullscreen(fullscreenElement === container);
      scheduleRedraw();
    };

    const resizeObserver = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
        scheduleRedraw();
      })
      : null;

    const handleWindowResize = () => {
      scheduleRedraw();
    };

    if (resizeObserver) {
      resizeObserver.observe(container);
      resizeObserver.observe(videoRef.current);
    } else {
      window.addEventListener('resize', handleWindowResize);
    }

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
    handleFullscreenChange();

    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
      resizeObserver?.disconnect();
      if (!resizeObserver) {
        window.removeEventListener('resize', handleWindowResize);
      }
      if (redrawTimeoutId !== null) {
        clearTimeout(redrawTimeoutId);
      }
    };
  }, [isOpen, detectionOverlayEnabled, drawDetections]);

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
        showStatusMessage('Fullscreen mode is not supported in this browser.', 'warning');
      }
    } catch (error) {
      console.error('Error toggling fullscreen:', error);
      showStatusMessage(`Could not toggle fullscreen mode: ${error.message}`, 'error');
    }
  }, []);

  // Handle background click
  const handleBackgroundClick = (e) => {
    if (e.target === e.currentTarget) {
      onClose();
    }
  };

  // Handle speed change
  const handleSpeedChange = (speed) => {
    if (videoRef.current) {
      videoRef.current.playbackRate = speed;
      setCurrentSpeed(speed);
    }
  };

  // Handle time window change
  const handleTimeWindowChange = (e) => {
    const newTimeWindow = parseInt(e.target.value, 10);
    setTimeWindow(newTimeWindow);
    if (detectionOverlayEnabled) {
      drawDetections();
    }
  };

  const handlePlaybackTimelinePointerDown = (event) => {
    if (event.button !== 0 && event.pointerType !== 'touch') {
      return;
    }

    event.preventDefault();
    playbackScrubStateRef.current.isDragging = true;
    playbackScrubStateRef.current.pointerId = event.pointerId;

    if (typeof event.currentTarget.setPointerCapture === 'function') {
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch (error) {
        // Ignore capture errors and continue with direct pointer handling.
      }
    }

    updateSeekFromPointer(event);
  };

  const handlePlaybackTimelinePointerMove = (event) => {
    if (!playbackScrubStateRef.current.isDragging) {
      return;
    }

    event.preventDefault();
    updateSeekFromPointer(event);
  };

  const endPlaybackTimelineScrub = (event) => {
    if (!playbackScrubStateRef.current.isDragging) {
      return;
    }

    playbackScrubStateRef.current.isDragging = false;
    playbackScrubStateRef.current.pointerId = null;

    if (event?.currentTarget && typeof event.currentTarget.releasePointerCapture === 'function') {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch (error) {
        // Ignore release errors.
      }
    }
  };

  // Handle modal animation after the portal is mounted.
  useEffect(() => {
    let animationTimeout;

    if (isOpen && modalRef.current) {
      animationTimeout = setTimeout(() => {
        const modalContent = modalRef.current?.querySelector('.modal-content');
        if (modalContent) {
          modalContent.classList.remove('scale-95', 'opacity-0');
          modalContent.classList.add('scale-100', 'opacity-100');
          console.log('Modal animation applied');
        }
      }, 10);
    }

    return () => {
      if (animationTimeout) {
        clearTimeout(animationTimeout);
      }
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const playbackPositionLabel = recordingData?.stream
    ? `${recordingData.stream} - ${formatUtils.formatDuration(currentPlaybackSeconds)}`
    : formatUtils.formatDuration(currentPlaybackSeconds);

  return createPortal(
    <div
      ref={modalRef}
      id="video-preview-modal"
      className="fixed inset-0 bg-black bg-opacity-75 flex items-center justify-center z-50"
      onClick={handleBackgroundClick}
    >
      <div className="modal-content flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-white/10 bg-overlay text-white shadow-2xl transform transition-all duration-300 ease-out scale-95 opacity-0 md:w-[92%]">
        <div className="flex flex-shrink-0 items-center justify-between border-b border-white/10 bg-overlay px-4 py-3">
          <h3 id="video-preview-title" className="mr-3 truncate text-base font-semibold tracking-tight text-white">
            {title || 'Video'}
          </h3>
          <button
            className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full text-xl leading-none text-white/65 transition-colors hover:bg-white/10 hover:text-white"
            onClick={onClose}
            aria-label="Close video preview"
          >
            ✕
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto bg-overlay">
          <div className="px-3 pt-3">
            <div className="relative flex justify-center">
              <div
                ref={videoContainerRef}
                data-testid="recording-video-container"
                className={isFullscreen ? 'relative w-screen h-screen bg-black' : 'relative inline-block max-w-full w-full max-h-[58vh] overflow-hidden rounded-lg bg-black'}
              >
                <video
                  ref={videoRef}
                  className={isFullscreen ? 'w-full h-full object-contain' : 'w-full h-auto max-w-full object-contain'}
                  controls
                  controlsList="nofullscreen"
                  key={videoUrl} /* Add key to force re-render when URL changes */
                  onError={(e) => {
                    console.error('Video error:', e);
                    showStatusMessage('Error loading video. Please try again.', 'error');
                  }}
                  onLoadStart={() => console.log('Video load started')}
                  onLoadedData={() => console.log('Video data loaded')}
                >
                  {/* Use source element instead of src attribute for better control */}
                  {videoUrl && <source src={videoUrl} type="video/mp4" />}
                </video>
                <canvas
                  ref={canvasRef}
                  className="absolute top-0 left-0 w-full h-full pointer-events-none"
                  style={{ display: 'none', zIndex: 2 }}
                />
              </div>
            </div>
          </div>

          <div className="px-3 pb-1 pt-2">
            <div
              id="recording-playback-position"
              data-testid="recording-playback-position"
              className="text-center text-xs font-semibold uppercase tracking-[0.16em] text-white/55 tabular-nums"
            >
              {playbackPositionLabel}
            </div>
          </div>

          <div className="mx-3 mb-3 overflow-hidden rounded-xl border border-white/10 bg-overlay/95 shadow-[0_12px_36px_rgba(0,0,0,0.32)]">
            <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3 py-2">
              <div className="min-w-0">
                <div className="font-mono text-xs font-semibold tabular-nums tracking-[0.12em] text-info">
                  {formatUtils.formatDuration(currentPlaybackSeconds)}
                  {absolutePlaybackTimestamp > 0 ? ` • ${formatPlaybackClockLabel(absolutePlaybackTimestamp)}` : ''}
                </div>
                <div className="text-micro uppercase tracking-[0.22em] text-white/35">
                  Recording timeline
                </div>
              </div>
              <div className="text-micro uppercase tracking-[0.22em] text-white/55">
                {formatUtils.formatDuration(totalDurationSeconds)}
              </div>
            </div>

            <div className="px-3 py-2">
              <div
                ref={playbackTimelineRef}
                className="relative h-11 overflow-hidden rounded-xl border border-white/10 bg-overlay shadow-inner touch-none"
                onPointerDown={handlePlaybackTimelinePointerDown}
                onPointerMove={handlePlaybackTimelinePointerMove}
                onPointerUp={endPlaybackTimelineScrub}
                onPointerCancel={endPlaybackTimelineScrub}
              >
                <div
                  className="absolute inset-0 opacity-45"
                  style={{
                    backgroundImage: 'repeating-linear-gradient(90deg, rgba(255,255,255,0.03) 0 1px, transparent 1px 3.125%)'
                  }}
                />

                <div
                  className="absolute inset-y-0 left-0 bg-gradient-to-r from-success/18 via-info/20 to-info/22"
                  style={{ width: `${playbackProgressPercent}%` }}
                />

                <div className="absolute inset-x-0 bottom-0 h-[2px] bg-gradient-to-r from-success/40 via-success/70 to-success/40" />

                {timelineDetectionMarkers.map((marker) => (
                  <div
                    key={marker.key}
                    className="absolute top-1/2 z-10 h-5 w-[2px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-warning"
                    style={{ left: `${marker.left}%` }}
                    title={marker.label}
                  />
                ))}

                <div
                  className="absolute top-[-4px] z-20"
                  style={{
                    left: `${playbackProgressPercent}%`,
                    transform: 'translateX(-50%)'
                  }}
                >
                  <div className="mx-auto h-4 w-[2px] rounded-full bg-warning" />
                  <div className="mt-0.5 -translate-x-1/2 rounded-sm border border-warning/30 bg-warning/90 px-1.5 py-0.5 text-micro font-semibold tracking-[0.12em] text-black shadow-lg">
                    {formatUtils.formatDuration(currentPlaybackSeconds)}
                  </div>
                </div>
              </div>

              <div className="mt-2 flex items-center justify-between gap-2 text-micro uppercase tracking-[0.22em] text-white/45">
                <span>{recordingStartTimestamp > 0 ? formatPlaybackClockLabel(recordingStartTimestamp) : 'Start'}</span>
                <span>{recordingEndTimestamp > 0 ? formatPlaybackClockLabel(recordingEndTimestamp) : 'End'}</span>
              </div>
            </div>
          </div>

          <div id="recordings-controls" className="relative z-10 mx-3 mb-3 rounded-xl border border-white/10 bg-overlay p-3 text-white shadow-[0_12px_36px_rgba(0,0,0,0.28)]">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
              <h3 className="text-xs font-semibold uppercase tracking-[0.2em] text-white/55">
                Playback controls
              </h3>
              <button
                type="button"
                className="rounded-md border border-white/10 bg-white/8 px-3 py-1.5 text-xs font-semibold text-white/85 transition-colors hover:bg-white/14 hover:text-white"
                onClick={handleToggleFullscreen}
                title={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen'}
              >
                {isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
              </button>
            </div>

            <div className="mb-2 grid grid-cols-1 gap-3 md:grid-cols-2">
              {/* Speed controls section */}
              <div className="border-b border-white/10 pb-3 md:border-b-0 md:border-r md:pr-3 md:pb-0">
                <h4 className="mb-2 text-center text-xs font-semibold uppercase tracking-[0.16em] text-white/55">
                  Playback Speed
                </h4>

                <div className="flex flex-wrap justify-center gap-1.5">
                  {[0.25, 0.5, 1.0, 1.5, 2.0, 4.0].map(speed => (
                    <button
                      key={speed}
                      className={`speed-btn px-2.5 py-1.5 rounded-full ${
                        speed === currentSpeed
                          ? 'bg-success text-black'
                          : 'border border-white/10 bg-white/8 text-white/75 hover:bg-white/14 hover:text-success-foreground'
                      } text-xs font-medium transition-all focus:outline-none focus:ring-2 focus:ring-ring focus:ring-opacity-50`}
                      data-speed={speed}
                      onClick={() => handleSpeedChange(speed)}
                    >
                      {speed === 1.0 ? '1× (Normal)' : `${speed}×`}
                    </button>
                  ))}
                </div>

                <div id="current-speed-indicator" className="mt-2 text-center text-xs font-medium text-success">
                  Current Speed: {currentSpeed}× {currentSpeed === 1.0 ? '(Normal)' : ''}
                </div>
              </div>

              {/* Detection overlay section */}
              <div className="pt-3 md:pt-0 md:pl-3">
                <h4 className="mb-2 text-center text-xs font-semibold uppercase tracking-[0.16em] text-white/55">
                  Detection Overlays
                </h4>

                <div className="flex flex-col items-center gap-1.5">
                  <div className="flex items-center gap-2 mb-1">
                    <input
                      type="checkbox"
                      id="detection-overlay-checkbox"
                      className="checkbox checkbox-sm border-white/20"
                      checked={detectionOverlayEnabled}
                      onChange={(e) => setDetectionOverlayEnabled(e.target.checked)}
                      disabled={detections.length === 0}
                    />
                    <label
                      htmlFor="detection-overlay-checkbox"
                      className="text-xs font-medium text-white/80"
                    >
                      Show Detection Overlays
                    </label>
                  </div>

                  <div className="flex flex-col w-full mt-1 mb-1">
                    <label
                      htmlFor="detection-sensitivity-slider"
                      className="mb-1 text-xs font-medium text-white/80"
                    >
                      Detection Sensitivity
                    </label>

                    <input
                      type="range"
                      id="detection-sensitivity-slider"
                      className="h-2 w-full cursor-pointer appearance-none rounded-lg bg-white/10 accent-primary"
                      min="1"
                      max="10"
                      step="1"
                      value={timeWindow}
                      onChange={handleTimeWindowChange}
                    />

                    <div id="detection-sensitivity-value" className="mb-1 text-center text-xs text-white/50">
                      Time Window: {timeWindow} second{timeWindow !== 1 ? 's' : ''}
                    </div>
                  </div>

                  <div id="detection-status-indicator" className={`text-center text-xs ${
                    detections.length > 0
                      ? 'font-medium text-success'
                      : 'text-white/50'
                  }`}>
                    {detectionStatus}
                  </div>
                </div>
              </div>
            </div>

            {/* Action buttons */}
            <div className="mt-3 flex flex-wrap justify-center gap-2 border-t border-white/10 pt-3">
              {/* Snapshot */}
              <button
                className="btn btn-secondary btn-sm"
                onClick={handleSnapshot}
                title="Take Snapshot"
              >
                <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5 mr-1.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
                Snapshot
              </button>
              {/* Download */}
              {downloadUrl && (
                <a
                  className="btn btn-primary btn-sm"
                  href={downloadUrl}
                  download={`video-${nowMilliseconds()}.mp4`}
                >
                  <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5 mr-1.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                  </svg>
                  Download
                </a>
              )}
              {/* View in Timeline */}
              {recordingData && recordingData.stream && (recordingData.start_time_unix || recordingData.start_time) && (() => {
                const tsValue = recordingData.start_time_unix ?? recordingData.start_time;
                const local = typeof tsValue === 'number'
                  ? dayjs.unix(tsValue).local()
                  : dayjs.utc(tsValue).local();
                if (!local.isValid()) return null;
                const date = local.format('YYYY-MM-DD');
                const time = local.format('HH:mm:ss');
                const timelineUrl = `timeline.html?stream=${encodeURIComponent(recordingData.stream)}&date=${date}&time=${time}`;
                return (
                  <a
                    className="btn btn-secondary btn-sm"
                    href={timelineUrl}
                    title="View this stream at this point in time in the Timeline view"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5 mr-1.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    Timeline
                  </a>
                );
              })()}
              {/* Protect */}
              {recordingId && (
                <button
                  className={`px-3 py-1.5 rounded transition-colors flex items-center text-xs ${
                    isProtected
                      ? 'bg-warning text-warning-foreground hover:bg-warning/90'
                      : 'bg-secondary text-secondary-foreground hover:bg-secondary/80'
                  }`}
                  onClick={handleToggleProtection}
                  title={isProtected ? 'Unprotect Recording' : 'Protect Recording'}
                >
                  <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5 mr-1.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    {isProtected ? (
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                    ) : (
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 11V7a4 4 0 118 0m-4 8v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2z" />
                    )}
                  </svg>
                  {isProtected ? 'Protected' : 'Protect'}
                </button>
              )}
              {/* Delete */}
              {recordingId && (
                <button
                  className="btn btn-danger btn-sm"
                  onClick={() => setShowDeleteConfirm(true)}
                  title="Delete Recording"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5 mr-1.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                  </svg>
                  Delete
                </button>
              )}
            </div>

            {/* Delete confirmation */}
            <ConfirmDialog
              isOpen={showDeleteConfirm}
              onClose={() => setShowDeleteConfirm(false)}
              onConfirm={handleDeleteRecording}
              title="Delete Recording"
              message="Are you sure you want to delete this recording? This action cannot be undone."
              confirmLabel="Delete"
            />
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

/**
 * ModalProvider component
 * Provides modal context and renders modal components
 */
export function ModalProvider({ children }) {
  const [snapshotModal, setSnapshotModal] = useState({
    isOpen: false,
    imageData: '',
    streamName: '',
  });

  const [videoModal, setVideoModal] = useState({
    isOpen: false,
    videoUrl: '',
    title: '',
    downloadUrl: '',
  });

  // Show snapshot preview
  const showSnapshotPreview = useCallback((imageData, streamName) => {
    setSnapshotModal({
      isOpen: true,
      imageData,
      streamName,
    });
  }, []);

  // Show video modal
  const showVideoModal = useCallback((videoUrl, title, downloadUrl) => {
    console.log('ModalProvider.showVideoModal called with:', { videoUrl, title, downloadUrl });

    setVideoModal({
      isOpen: true,
      videoUrl,
      title,
      downloadUrl,
    });
    console.log('Video modal state updated with new content');
  }, []);

  // Handle snapshot download
  const handleSnapshotDownload = useCallback(() => {
    try {
      const { imageData, streamName } = snapshotModal;

      if (!imageData) {
        console.error('No image data available for download');
        showStatusMessage('Download failed: No image data available', 'error', 5000);
        return;
      }

      const timestamp = formatFilenameTimestamp();
      const fileName = `snapshot_${streamName}_${timestamp}.jpg`;

      const link = document.createElement('a');
      link.href = imageData;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();

      // Clean up
      setTimeout(() => {
        if (document.body.contains(link)) {
          document.body.removeChild(link);
        }
      }, 100);

      showStatusMessage('Snapshot downloaded successfully', 'success', 3000);
    } catch (error) {
      console.error('Error in snapshot download process:', error);
      showStatusMessage('Download failed: ' + error.message, 'error', 5000);
    }
  }, [snapshotModal]);

  // Close snapshot modal
  const closeSnapshotModal = useCallback(() => {
    setSnapshotModal(prev => ({ ...prev, isOpen: false }));
  }, []);

  // Close video modal
  const closeVideoModal = useCallback(() => {
    console.log('Closing video modal');

    setVideoModal({
      isOpen: false,
      videoUrl: '',
      title: '',
      downloadUrl: ''
    });
    console.log('Video modal state fully reset');
  }, []);

  // Create context value
  const contextValue = {
    showSnapshotPreview,
    showVideoModal,
  };

  return (
    <ModalContext.Provider value={contextValue}>
      {children}

      {/* Render modals */}
      <SnapshotPreviewModal
        isOpen={snapshotModal.isOpen}
        onClose={closeSnapshotModal}
        imageData={snapshotModal.imageData}
        streamName={snapshotModal.streamName}
        onDownload={handleSnapshotDownload}
      />

      <VideoModal
        isOpen={videoModal.isOpen}
        onClose={closeVideoModal}
        videoUrl={videoModal.videoUrl}
        title={videoModal.title}
        downloadUrl={videoModal.downloadUrl}
      />
    </ModalContext.Provider>
  );
}

// Export function for backward compatibility
export function showVideoModal(videoUrl, title, downloadUrl) {
  console.warn('Direct showVideoModal() is deprecated. Use ModalContext.showVideoModal instead.');

  // Get the modal context from the global variable if available
  if (window.__modalContext && window.__modalContext.showVideoModal) {
    console.log('Using modal context to show video modal');
    window.__modalContext.showVideoModal(videoUrl, title, downloadUrl);
    return;
  }

  console.log('Falling back to direct modal rendering');

  // Fallback to creating a modal directly
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) {
    console.log('Creating modal root element');
    const root = document.createElement('div');
    root.id = 'modal-root';
    document.body.appendChild(root);
  }

  // Create a temporary div to render the modal
  const modalContainer = document.createElement('div');
  modalContainer.id = 'temp-modal-container';
  document.body.appendChild(modalContainer);

  // Import preact to render the modal
  console.log('Dynamically importing preact to render modal');
  import('preact').then(({ render, h }) => {
    console.log('Rendering VideoModal component');
    render(
      h(VideoModal, {
        isOpen: true,
        onClose: () => {
          console.log('Closing modal');
          render(null, modalContainer);
          document.body.removeChild(modalContainer);
        },
        videoUrl,
        title,
        downloadUrl
      }),
      modalContainer
    );
  }).catch(err => {
    console.error('Error rendering video modal:', err);
    showStatusMessage('Error showing video modal: ' + err.message, 'error');
  });
}

export function showSnapshotPreview(imageData, streamName) {
  console.warn('Direct showSnapshotPreview() is deprecated. Use ModalContext.showSnapshotPreview instead.');

  // Get the modal context from the global variable if available
  if (window.__modalContext && window.__modalContext.showSnapshotPreview) {
    window.__modalContext.showSnapshotPreview(imageData, streamName);
    return;
  }

  // Fallback to creating a modal directly
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) {
    const root = document.createElement('div');
    root.id = 'modal-root';
    document.body.appendChild(root);
  }

  // Create a temporary div to render the modal
  const modalContainer = document.createElement('div');
  modalContainer.id = 'temp-snapshot-container';
  document.body.appendChild(modalContainer);

  // Import preact to render the modal
  import('preact').then(({ render, h }) => {
    const handleDownload = () => {
      try {
        const timestamp = formatFilenameTimestamp();
        const fileName = `snapshot_${streamName}_${timestamp}.jpg`;

        const link = document.createElement('a');
        link.href = imageData;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();

        // Clean up
        setTimeout(() => {
          if (document.body.contains(link)) {
            document.body.removeChild(link);
          }
        }, 100);

        showStatusMessage('Snapshot downloaded successfully', 'success', 3000);
      } catch (error) {
        console.error('Error downloading snapshot:', error);
        showStatusMessage('Download failed: ' + error.message, 'error', 5000);
      }
    };

    render(
      h(SnapshotPreviewModal, {
        isOpen: true,
        onClose: () => {
          render(null, modalContainer);
          document.body.removeChild(modalContainer);
        },
        imageData,
        streamName,
        onDownload: handleDownload
      }),
      modalContainer
    );
  }).catch(err => {
    console.error('Error rendering snapshot modal:', err);
    showStatusMessage('Error showing snapshot preview: ' + err.message, 'error');
  });
}
