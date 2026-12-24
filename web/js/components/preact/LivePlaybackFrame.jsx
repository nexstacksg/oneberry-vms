/**
 * Marks the whole of Live View as playback, never to be mistaken for live, and
 * keeps the clock within what the cameras have recorded.
 */

import { useEffect, useState } from 'preact/hooks';
import { playableEdge } from '../../utils/live-timeline.js';
import { getPlayback, getPlaybackTime, returnToLive, usePlayback } from '../../utils/live-playback.js';
import { getFootageSpans, loadFootage, recordingNow } from '../../utils/recorded-footage.js';
import { loadOpenClip, openEdge } from '../../utils/open-recording.js';
import { dayAndClock } from './LiveTileVideo.jsx';

const LOAD_AHEAD_MS = 5000;

function finishedEdge(cameras, now) {
  return playableEdge(cameras.map((camera) => getFootageSpans(camera, now - 600, now).spans), now);
}

/** Up to where these cameras can be played; anything newer is live */
export function getPlayableEdge(cameras) {
  const now = recordingNow();
  const finished = finishedEdge(cameras, now);
  return Math.max(finished, Math.min(now, openEdge(cameras) ?? finished));
}

export function LivePlaybackFrame({ cameras }) {
  const isPlayback = usePlayback(Boolean);
  const [, redraw] = useState(null);
  const names = cameras.join('\n');

  useEffect(() => {
    if (!isPlayback) return undefined;
    let loadedAt = 0;
    let isChecking = false;
    const isPastEdge = () => cameras.length > 0 && getPlaybackTime() >= getPlayableEdge(cameras);
    const run = async () => {
      const time = getPlaybackTime();
      if (time === null) return;
      redraw({});
      const now = recordingNow();
      if (Date.now() - loadedAt > LOAD_AHEAD_MS) {
        loadedAt = Date.now();
        const ahead = time + 60 * getPlayback().speed;
        cameras.forEach((camera) => {
          loadFootage(camera, time, ahead);
          if (now - time < 7200) loadFootage(camera, now - 60, now);
        });
        // Close to live: the clips being recorded come next
        if (ahead >= finishedEdge(cameras, now)) cameras.forEach((camera) => loadOpenClip(camera, now));
      }
      if (time >= now) {
        returnToLive();
      } else if (!isChecking && isPastEdge()) {
        // Playback caught up with live. The list can be a few seconds old: ask again
        isChecking = true;
        const { seekId } = getPlayback();
        await Promise.all(cameras.map((camera) => loadFootage(camera, now - 60, now, 1000).then(() => loadOpenClip(camera, now))));
        isChecking = false;
        if (getPlayback()?.seekId === seekId && isPastEdge()) returnToLive();
      }
    };
    run();
    const timer = window.setInterval(run, 250);
    return () => {
      window.clearInterval(timer);
      isChecking = true;
    };
  }, [isPlayback, names]);

  if (!isPlayback) return null;
  return (
    <div className="live-playback-frame" data-testid="playback-frame">
      <span data-testid="playback-badge"><b>PLAYBACK</b> {dayAndClock(getPlaybackTime())}</span>
    </div>
  );
}
