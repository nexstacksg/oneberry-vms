/**
 * LightNVR Timeline Controls Component
 * Handles play/pause and zoom controls for the timeline
 */

import { useState, useEffect } from 'preact/hooks';
import { timelineState } from './TimelinePage.jsx';
import { showStatusMessage } from '../ToastContainer.jsx';
import { TagIcon, TagsOverlay } from '../recordings/TagsOverlay.jsx';
import { SpeedControls } from './SpeedControls.jsx';
import {
  findContainingSegmentIndex,
  findNearestSegmentIndex,
  formatTimestampAsClock,
  getPlayableSegmentTimestamp,
  getTimelineDayLengthHours,
  getTimelineRangeHours,
  MIN_TIMELINE_VIEW_HOURS,
  resolveActiveSegmentIndex,
  resolvePlaybackStreamName,
  timestampToTimelineOffset,
  zoomTimelineRange
} from './timelineUtils.js';
import { useI18n } from '../../../i18n.js';

/**
 * TimelineControls component
 * @returns {JSX.Element} TimelineControls component
 */
export function TimelineControls() {
  const { t } = useI18n();
  const [isPlaying, setIsPlaying] = useState(false);
  const [canZoomIn, setCanZoomIn] = useState(true);
  const [canZoomOut, setCanZoomOut] = useState(true);
  const [timeDisplayText, setTimeDisplayText] = useState('00:00:00');
  const [cameraLabel, setCameraLabel] = useState('');
  const [isMuted, setIsMuted] = useState(true);
  const [activeSegmentIndex, setActiveSegmentIndex] = useState(-1);
  const [segmentCount, setSegmentCount] = useState(0);
  const [currentRecordingId, setCurrentRecordingId] = useState(null);
  const [isProtected, setIsProtected] = useState(false);
  const [recordingTags, setRecordingTags] = useState([]);
  const [showTagsOverlay, setShowTagsOverlay] = useState(false);

  useEffect(() => {
    const syncControlsState = (state) => {
      setIsPlaying(state.isPlaying);
      setSegmentCount(state.timelineSegments?.length || 0);
      setActiveSegmentIndex(resolveActiveSegmentIndex(
        state.timelineSegments,
        state.currentSegmentIndex,
        state.currentTime
      ));
      setCurrentRecordingId(state.currentRecordingId ?? null);
      setIsProtected(!!state.currentRecordingProtected);
      setRecordingTags(Array.isArray(state.currentRecordingTags) ? state.currentRecordingTags : []);
      const dayLengthHours = getTimelineDayLengthHours(state.selectedDate);
      const range = state.timelineWindowHours ?? getTimelineRangeHours(
        state.timelineStartHour ?? 0,
        state.timelineEndHour ?? dayLengthHours
      );
      setCanZoomIn(range > MIN_TIMELINE_VIEW_HOURS);
      setCanZoomOut(range < dayLengthHours);

      const streamName = resolvePlaybackStreamName(
        state.timelineSegments,
        state.currentSegmentIndex,
        state.currentTime
      );
      setTimeDisplayText(formatTimestampAsClock(state.currentTime) || '00:00:00');
      setCameraLabel(streamName || '');
    };

    syncControlsState(timelineState);

    const unsubscribe = timelineState.subscribe(syncControlsState);
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    setShowTagsOverlay(false);
  }, [currentRecordingId]);

  // Toggle playback (play/pause)
  const togglePlayback = () => {
    if (isPlaying) {
      pausePlayback();
    } else {
      resumePlayback();
    }
  };

  // Pause playback
  const pausePlayback = () => {
    timelineState.setState({ isPlaying: false });
    const videoPlayer = document.querySelector('#video-player video');
    if (videoPlayer) {
      videoPlayer.pause();
    }
  };

  // Resume playback — finds the right segment for the current cursor position and
  // updates state.  TimelinePlayer.handleVideoPlayback detects the change and drives
  // the actual video loading / seeking / play() call, so there is no need to touch
  // the video element here (which previously caused race conditions and a
  // play→pause→play loop via the checkPlayback polling).
  const resumePlayback = () => {
    if (!timelineState.timelineSegments || timelineState.timelineSegments.length === 0) {
      showStatusMessage(t('timeline.noRecordingsToPlay'), 'warning');
      return;
    }

    let segmentIndex = -1;
    let segmentToPlay = null;
    let relativeTime = 0;

    if (timelineState.currentTime !== null) {
      const containingIndex = findContainingSegmentIndex(
        timelineState.timelineSegments,
        timelineState.currentTime
      );
      if (containingIndex !== -1) {
        segmentIndex = containingIndex;
        segmentToPlay = timelineState.timelineSegments[containingIndex];
      } else {
        const closestIndex = findNearestSegmentIndex(
          timelineState.timelineSegments,
          timelineState.currentTime
        );
        segmentIndex = closestIndex;
        segmentToPlay = timelineState.timelineSegments[closestIndex];
      }
      if (!segmentToPlay) {
        showStatusMessage(t('timeline.noActiveRecordingSelected'), 'warning');
        return;
      }
      const playableTimestamp = getPlayableSegmentTimestamp(segmentToPlay, timelineState.currentTime);
      relativeTime = playableTimestamp - segmentToPlay.start_timestamp;
    } else if (
      timelineState.currentSegmentIndex >= 0 &&
      timelineState.currentSegmentIndex < timelineState.timelineSegments.length
    ) {
      segmentIndex = timelineState.currentSegmentIndex;
      segmentToPlay = timelineState.timelineSegments[segmentIndex];
      relativeTime = 0;
    } else {
      segmentIndex = 0;
      segmentToPlay = timelineState.timelineSegments[0];
      relativeTime = 0;
    }

    timelineState.setState({
      isPlaying: true,
      currentSegmentIndex: segmentIndex,
      currentTime: segmentToPlay.start_timestamp + relativeTime,
      prevCurrentTime: timelineState.currentTime,
      forceReload: true,
    });
  };

  const setZoomedRange = (zoomFactor) => {
    const dayLengthHours = getTimelineDayLengthHours(timelineState.selectedDate);
    const startHour = timelineState.timelineStartHour ?? 0;
    const endHour = timelineState.timelineEndHour ?? dayLengthHours;
    const activeHour = timestampToTimelineOffset(timelineState.currentTime, timelineState.selectedDate);
    const anchorHour = Number.isFinite(activeHour)
      ? activeHour
      : ((startHour + endHour) / 2);
    const nextRange = zoomTimelineRange(
      startHour,
      endHour,
      zoomFactor,
      anchorHour,
      dayLengthHours,
      MIN_TIMELINE_VIEW_HOURS
    );

    timelineState.setState({
      timelineStartHour: nextRange.startHour,
      timelineEndHour: nextRange.endHour,
      timelineWindowHours: nextRange.endHour - nextRange.startHour
    });
  };

  // Zoom in — halve the visible window around the active cursor, matching fullscreen.
  const zoomIn = () => {
    const dayLengthHours = getTimelineDayLengthHours(timelineState.selectedDate);
    const range = timelineState.timelineWindowHours ?? getTimelineRangeHours(
      timelineState.timelineStartHour ?? 0,
      timelineState.timelineEndHour ?? dayLengthHours
    );
    if (range <= MIN_TIMELINE_VIEW_HOURS) return;
    setZoomedRange(0.5);
  };

  // Zoom out — double the visible window around the active cursor, matching fullscreen.
  const zoomOut = () => {
    const dayLengthHours = getTimelineDayLengthHours(timelineState.selectedDate);
    const range = timelineState.timelineWindowHours ?? getTimelineRangeHours(
      timelineState.timelineStartHour ?? 0,
      timelineState.timelineEndHour ?? dayLengthHours
    );
    if (range >= dayLengthHours) return;
    setZoomedRange(2);
  };

  // Fit — reset to the auto-fit range computed on data load
  const fitToSegments = () => {
    const fs = timelineState.autoFitStartHour ?? 0;
    const fe = timelineState.autoFitEndHour ?? getTimelineDayLengthHours(timelineState.selectedDate);
    timelineState.setState({
      timelineStartHour: fs,
      timelineEndHour: fe,
      timelineWindowHours: Math.max(fe - fs, MIN_TIMELINE_VIEW_HOURS)
    });
  };

  const jumpToAdjacentSegment = (direction) => {
    const segments = timelineState.timelineSegments;
    if (!Array.isArray(segments) || segments.length === 0) {
      showStatusMessage(t('timeline.noRecordingsToNavigate'), 'warning');
      return;
    }

    const currentIndex = resolveActiveSegmentIndex(
      timelineState.timelineSegments,
      timelineState.currentSegmentIndex,
      timelineState.currentTime
    );
    if (currentIndex === -1) {
      showStatusMessage(t('timeline.noActiveRecordingSelected'), 'warning');
      return;
    }

    const targetIndex = currentIndex + direction;
    if (targetIndex < 0 || targetIndex >= segments.length) {
      return;
    }

    const targetSegment = segments[targetIndex];
    timelineState.setState({
      currentSegmentIndex: targetIndex,
      currentTime: targetSegment.start_timestamp,
      prevCurrentTime: timelineState.currentTime,
      isPlaying: timelineState.isPlaying,
      forceReload: true
    });
  };

  const canJumpBackward = activeSegmentIndex > 0;
  const canJumpForward = activeSegmentIndex !== -1 && activeSegmentIndex < segmentCount - 1;

  const handleToggleProtection = async () => {
    if (!currentRecordingId) return;

    const newState = !isProtected;
    try {
      const response = await fetch(`/api/recordings/${currentRecordingId}/protect`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ protected: newState }),
      });

      if (!response.ok) {
        throw new Error(`Failed to ${newState ? 'protect' : 'unprotect'} recording`);
      }

      timelineState.setState({ currentRecordingProtected: newState });
      showStatusMessage(
        newState ? t('recordings.recordingProtected') : t('recordings.recordingProtectionRemoved'),
        'success'
      );
    } catch (error) {
      console.error('Error toggling protection:', error);
      showStatusMessage(t('recordings.errorMessage', { message: error.message }), 'error');
    }
  };

  const handleTagsChanged = (_id, newTags) => {
    timelineState.setState({ currentRecordingTags: newTags });
  };

  const toggleMute = () => {
    const videoPlayer = document.querySelector('#video-player video');
    if (!videoPlayer) return;
    videoPlayer.muted = !videoPlayer.muted;
    setIsMuted(videoPlayer.muted);
  };

  const icon = (path, filled = false) => (
    <svg xmlns="http://www.w3.org/2000/svg" className="tl-icon" viewBox="0 0 24 24" aria-hidden="true"
      fill={filled ? 'currentColor' : 'none'} stroke={filled ? 'none' : 'currentColor'}
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      {path}
    </svg>
  );

  return (
    <div className="tl-transport">
      <div className="tl-transport-play">
        <button
          type="button"
          data-keyboard-nav-preserve
          className="tl-btn tl-btn--icon"
          onClick={() => jumpToAdjacentSegment(-1)}
          title={t('timeline.previousRecording')}
          aria-label={t('timeline.previousRecording')}
          disabled={!canJumpBackward}
        >
          {icon(<path d="M11 12 20 5v14l-9-7Zm-1 0 9-7v14l-9-7ZM4 5h2v14H4z" />, true)}
        </button>
        <button
          type="button"
          id="play-button"
          data-keyboard-nav-preserve
          className={`tl-play${isPlaying ? ' is-playing' : ''}`}
          onClick={togglePlayback}
          title={isPlaying ? t('timeline.pause') : t('timeline.playFromCurrentPosition')}
          aria-label={isPlaying ? t('timeline.pause') : t('timeline.playFromCurrentPosition')}
        >
          {isPlaying
            ? icon(<><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></>, true)
            : icon(<path d="M8 5.1v13.8l11-6.9-11-6.9Z" />, true)}
        </button>
        <button
          type="button"
          data-keyboard-nav-preserve
          className="tl-btn tl-btn--icon"
          onClick={() => jumpToAdjacentSegment(1)}
          title={t('timeline.nextRecording')}
          aria-label={t('timeline.nextRecording')}
          disabled={!canJumpForward}
        >
          {icon(<path d="M13 12 4 5v14l9-7Zm1 0-9-7v14l9-7ZM20 5h-2v14h2z" />, true)}
        </button>

        <div className="tl-clock">
          <div id="time-display" data-keyboard-nav-preserve className="tl-clock-time">{timeDisplayText}</div>
          <div id="time-display-camera" className="tl-clock-camera">{cameraLabel}</div>
        </div>
      </div>

      <div className="tl-transport-tools">
        <SpeedControls />

        <button
          type="button"
          data-keyboard-nav-preserve
          className="tl-btn tl-btn--icon"
          onClick={toggleMute}
          title={isMuted ? t('timeline.unmute') : t('timeline.mute')}
          aria-label={isMuted ? t('timeline.unmute') : t('timeline.mute')}
          aria-pressed={!isMuted}
        >
          {isMuted
            ? icon(<><path d="M11 5 6 9H2v6h4l5 4V5Z" /><path d="m22 9-6 6" /><path d="m16 9 6 6" /></>)
            : icon(<><path d="M11 5 6 9H2v6h4l5 4V5Z" /><path d="M15.5 8.5a5 5 0 0 1 0 7" /><path d="M19 5a10 10 0 0 1 0 14" /></>)}
        </button>

        <div className="tl-group" role="group" aria-label={t('timeline.zoomIn')}>
          <button
            type="button"
            id="zoom-out-button"
            data-keyboard-nav-preserve
            className="tl-btn tl-btn--icon"
            onClick={zoomOut}
            title={t('timeline.zoomOut')}
            disabled={!canZoomOut}
          >
            {icon(<path d="M5 12h14" />)}
          </button>
          <button
            type="button"
            data-keyboard-nav-preserve
            className="tl-btn tl-btn--text"
            onClick={fitToSegments}
            title={t('timeline.fitToRecordings')}
          >
            {t('timeline.fit')}
          </button>
          <button
            type="button"
            id="zoom-in-button"
            data-keyboard-nav-preserve
            className="tl-btn tl-btn--icon"
            onClick={zoomIn}
            title={t('timeline.zoomIn')}
            disabled={!canZoomIn}
          >
            {icon(<path d="M12 5v14M5 12h14" />)}
          </button>
        </div>

        {currentRecordingId && (
          <>
            <span className="tl-divider" aria-hidden="true" />
            <button
              type="button"
              data-keyboard-nav-preserve
              className={`tl-btn tl-btn--icon${isProtected ? ' is-active is-protected' : ''}`}
              onClick={handleToggleProtection}
              title={isProtected ? t('recordings.unprotect') : t('recordings.protect')}
              aria-label={isProtected ? t('recordings.unprotect') : t('recordings.protect')}
              aria-pressed={isProtected}
            >
              {icon(<path d="M12 3l7 4v5c0 4.3-2.9 8.2-7 9-4.1-.8-7-4.7-7-9V7l7-4z" />)}
            </button>
            <div className="relative inline-block">
              <button
                type="button"
                data-keyboard-nav-preserve
                className="tl-btn tl-btn--icon"
                onClick={() => setShowTagsOverlay(!showTagsOverlay)}
                title={t('recordings.manageTags')}
                aria-label={recordingTags.length > 0 ? t('timeline.manageRecordingTagsCount', { count: recordingTags.length }) : t('recordings.manageTags')}
              >
                <TagIcon className="tl-icon" />
                {recordingTags.length > 0 && <span className="tl-badge tl-badge--corner">{recordingTags.length}</span>}
              </button>
              {showTagsOverlay && (
                <TagsOverlay
                  recording={{ id: currentRecordingId, tags: recordingTags }}
                  onClose={() => setShowTagsOverlay(false)}
                  onTagsChanged={handleTagsChanged}
                />
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
