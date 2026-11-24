/**
 * LightNVR Speed Controls Component
 * Handles playback speed controls for the timeline
 */

import { useState, useEffect } from 'preact/hooks';
import { timelineState } from './TimelinePage.jsx';
import { useI18n } from '../../../i18n.js';

/**
 * SpeedControls component
 * @returns {JSX.Element} SpeedControls component
 */
export function SpeedControls() {
  const { t } = useI18n();
  // Local state
  const [currentSpeed, setCurrentSpeed] = useState(1.0);

  // Available speeds
  const speeds = [0.25, 0.5, 1.0, 1.5, 2.0, 4.0];

  // Subscribe to timeline state changes
  useEffect(() => {
    const syncSpeedState = (state) => {
      setCurrentSpeed(state.playbackSpeed);
    };

    syncSpeedState(timelineState);
    const unsubscribe = timelineState.subscribe(syncSpeedState);
    return () => unsubscribe();
  }, []);

  // Set playback speed
  const setPlaybackSpeed = (speed) => {
    // Update video playback rate
    const videoPlayer = document.querySelector('#video-player video');
    if (videoPlayer) {
      // Set the new playback rate
      videoPlayer.playbackRate = speed;
    }

    // Update timeline state (the selector itself shows the new speed)
    timelineState.setState({ playbackSpeed: speed });
  };

  return (
    <label className="tl-speed" title={t('timeline.speed')} data-keyboard-nav-preserve>
      <span className="tl-visually-hidden">{t('timeline.speed')}</span>
      <select
        className="tl-speed-select"
        data-keyboard-nav-preserve
        value={String(currentSpeed)}
        onChange={(event) => {
          setPlaybackSpeed(Number(event.currentTarget.value));
          event.currentTarget.blur();
        }}
      >
        {speeds.map(speed => (
          <option key={`speed-${speed}`} value={String(speed)} data-speed={speed}>{speed}×</option>
        ))}
      </select>
    </label>
  );
}
