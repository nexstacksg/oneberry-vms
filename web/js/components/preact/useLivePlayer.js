import { useEffect, useRef, useState } from 'preact/hooks';
import { getStreamQualitySource } from '../../utils/stream-quality-utils.js';
import { openLiveConnection } from '../../utils/live-connections.js';
import { FEED_STALE_MS, profileHealth } from '../../utils/live-health.js';
import { createLivePlayer } from '../../utils/live-player.js';
import { reportLiveSession } from '../../utils/live-sessions.js';
import { getCameraStatus, subscribeCameraStatus } from '../../utils/live-status-store.js';

let nextTileId = 1;
const INITIAL = { state: 'connecting', activeSlot: 0, hasPicture: false, isLive: false };

function upstreamOf(cameraUuid, profile) {
  const { row, ageMs } = getCameraStatus(cameraUuid);
  if (!row || ageMs > FEED_STALE_MS) return 'unknown';
  const health = profileHealth(row.profiles?.[profile === 'low' ? 'secondary' : 'main'], row.server_time);
  return health === 'starting' ? 'down' : health;
}

/**
 * Live view of a tile. Render <LiveVideos> with the returned videosRef and stillRef.
 * @param {Object} stream
 * @param {Object} wish
 * @param {'high'|'low'} wish.quality    the stream the tile prefers
 * @param {boolean} wish.canSwitch       Auto: may use the other stream when that one fails
 * @param {boolean} wish.isReady         the tile knows what it prefers
 * @param {boolean} wish.isActive        false: let go of the camera
 * @param {boolean} wish.keepPicture     ... but keep the last picture
 * @param {string} wish.inactiveReason   i18n key: why it is not active
 * @param {boolean} wish.isPaused        the operator paused it
 * @param {boolean} wish.isFirst         connects before others that wait
 * @param {boolean} wish.soundOn
 * @param {'auto'|'mse'} wish.transport
 * @param {number} wish.delay            before the first connection
 */
export function useLivePlayer(stream, {
  quality, canSwitch, isReady, isActive, keepPicture = true, inactiveReason, isPaused = false, isFirst = false, soundOn = false, transport = 'auto', delay = 0,
}) {
  const videosRef = useRef([null, null]);
  const stillRef = useRef(null);
  const playerRef = useRef(null);
  const [state, setState] = useState(INITIAL);
  const cameraUuid = stream.camera_uuid;
  const uuidRef = useRef(cameraUuid);
  uuidRef.current = cameraUuid;

  useEffect(() => {
    const player = createLivePlayer({
      videos: videosRef.current,
      still: stillRef.current,
      openConnection: openLiveConnection,
      getUpstream: (profile) => upstreamOf(uuidRef.current, profile),
      registerAgain: () => fetch(`/api/streams/${encodeURIComponent(stream.name)}/refresh`, { method: 'POST' }).catch(() => {}),
      onChange: setState,
    });
    playerRef.current = player;
    const unsubscribe = subscribeCameraStatus(() => {});
    return () => {
      unsubscribe();
      player.destroy();
      playerRef.current = null;
    };
  }, [stream.name]);

  const high = getStreamQualitySource(stream, 'high') || stream.name;
  const low = getStreamQualitySource(stream, 'low') || stream.name;
  useEffect(() => {
    if (!isReady) return;
    playerRef.current?.update({
      camera: stream.name,
      sources: { high, low },
      profile: quality,
      backchannel: Boolean(stream.backchannel_enabled),
      canSwitch, isActive, keepPicture, inactiveReason, isPaused, isFirst, soundOn, transport, delay,
    });
  }, [stream.name, stream.backchannel_enabled, high, low, quality, canSwitch, isReady, isActive, keepPicture, inactiveReason, isPaused, isFirst, soundOn, transport, delay]);

  // Other pages show what this workstation plays
  const [tileId] = useState(() => { nextTileId += 1; return nextTileId; });
  const { state: live, profile, transport: protocol, width, height, degraded, reason, hasPicture, waitingSince } = state;
  useEffect(() => {
    if (cameraUuid) reportLiveSession(tileId, cameraUuid, { state: live, profile, transport: protocol, width, height, degraded, reason, hasPicture, waitingSince });
  }, [cameraUuid, tileId, live, profile, protocol, width, height, degraded, reason, hasPicture, waitingSince]);
  useEffect(() => () => reportLiveSession(tileId, cameraUuid, null), [cameraUuid, tileId]);

  return { state, playerRef, videosRef, stillRef };
}
