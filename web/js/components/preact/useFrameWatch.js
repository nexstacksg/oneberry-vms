import { useEffect, useState } from 'preact/hooks';
import { STALL_WARN_MS } from '../../utils/live-player.js';

/** Whether the picture of a playing video still moves, for players that recover by themselves */
export function useFrameWatch(videoRef, isPlaying) {
  const [watch, setWatch] = useState({ isStalled: false, lastFrameAt: 0 });
  useEffect(() => {
    if (!isPlaying) return undefined;
    let frames = -1;
    let lastFrameAt = Date.now();
    const timer = window.setInterval(() => {
      const count = videoRef.current?.getVideoPlaybackQuality?.().totalVideoFrames;
      if (document.hidden || count === undefined || count !== frames) {
        frames = count;
        lastFrameAt = Date.now();
      }
      const isStalled = Date.now() - lastFrameAt >= STALL_WARN_MS;
      setWatch((last) => (last.isStalled === isStalled && (!isStalled || last.lastFrameAt === lastFrameAt) ? last : { isStalled, lastFrameAt }));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isPlaying, videoRef]);
  return watch;
}
