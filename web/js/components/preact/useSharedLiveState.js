import { useEffect, useRef, useState } from 'preact/hooks';
import { liveSessionGeneration, reportLiveSession } from '../../utils/live-sessions.js';
import { hurryCameraStatus } from '../../utils/live-status-store.js';

let nextTileId = 1;

/** Tells other tiles, pages and windows what this tile shows. live: state of its player */
export function useSharedLiveState(cameraUuid, live) {
  const [generation] = useState(liveSessionGeneration);
  const [tileId] = useState(() => { nextTileId += 1; return nextTileId; });
  const { state, profile, transport, width, height, degraded, reason, hasPicture, waitingSince } = live;
  useEffect(() => {
    if (cameraUuid) reportLiveSession(tileId, cameraUuid, { state, profile, transport, width, height, degraded, reason, hasPicture, waitingSince }, generation);
  }, [cameraUuid, tileId, generation, state, profile, transport, width, height, degraded, reason, hasPicture, waitingSince]);
  useEffect(() => () => reportLiveSession(tileId, cameraUuid, null, generation), [cameraUuid, tileId, generation]);

  // The picture stopped or came back: the rest of the page should not learn it later
  const wasPlaying = useRef(null);
  useEffect(() => {
    if (['connecting', 'inactive', 'unverified'].includes(state)) return;
    const plays = state === 'streaming';
    if (wasPlaying.current !== null && wasPlaying.current !== plays) hurryCameraStatus();
    wasPlaying.current = plays;
  }, [state]);
}
