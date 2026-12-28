/**
 * How many video frames a live tile has decoded so far, to tell a picture
 * that is still moving from one that froze.
 *
 * The count has to come from the WebRTC connection when there is one:
 * Firefox reports getVideoPlaybackQuality().totalVideoFrames as 0 for a
 * MediaStream (it only counts for files and MSE), so a playing WebRTC tile
 * looked frozen there.
 *
 * @param {HTMLVideoElement} video
 * @param {RTCPeerConnection} [peerConnection] - of a WebRTC tile
 * @returns {Promise<number|null>} frames decoded, or null when the browser cannot say
 */
export async function decodedFrameCount(video, peerConnection) {
  if (peerConnection && typeof peerConnection.getStats === 'function') {
    try {
      let frames = null;
      (await peerConnection.getStats()).forEach((stat) => {
        if (stat.type === 'inbound-rtp' && (stat.kind || stat.mediaType) === 'video' &&
            typeof stat.framesDecoded === 'number') {
          frames = (frames || 0) + stat.framesDecoded;
        }
      });
      // a WebRTC tile is never judged by the element's counter (see above)
      return frames;
    } catch {
      return null;
    }
  }
  if (video && typeof video.getVideoPlaybackQuality === 'function') {
    return video.getVideoPlaybackQuality().totalVideoFrames;
  }
  return null;
}

/**
 * Watches whether a playing video still shows new pictures. Evidence, best first:
 * frames the browser presented, frames it counted and did not drop, frames the
 * WebRTC connection decoded.
 *
 * The callbacks come first for a reason: Chrome counts every frame of a tile
 * that is scrolled out of view as dropped, but still calls back for it.
 *
 * check() returns { evidence, decoded, lost } since the last check:
 *   evidence  'fresh', 'none' (it stopped) or 'unknown' (the browser cannot say)
 *   decoded, lost  frames, to measure the load of this computer
 *
 * @param {HTMLVideoElement} video
 * @param {() => RTCPeerConnection|null} [getPeerConnection]
 */
export function createFrameObserver(video, getPeerConnection = () => null) {
  const hasCallbacks = typeof video.requestVideoFrameCallback === 'function';
  const count = () => {
    const quality = video.getVideoPlaybackQuality?.();
    return { total: quality?.totalVideoFrames || 0, dropped: quality?.droppedVideoFrames || 0 };
  };
  let last = count();
  let lastDecoded;
  let presented = 0;
  let hasPresented = false;
  let callbackId = null;
  const onPresented = () => {
    presented += 1;
    callbackId = video.requestVideoFrameCallback(onPresented);
  };
  if (hasCallbacks) callbackId = video.requestVideoFrameCallback(onPresented);

  async function judge(shown, total, decoded, lost) {
    if (shown) hasPresented = true;
    if (hasPresented) return shown ? 'fresh' : 'none';
    if (total > 0) return decoded > lost ? 'fresh' : 'none';
    const connection = getPeerConnection();
    const frames = await decodedFrameCount(video, connection);
    if (frames === null) {
      const isBroken = video.paused || ['disconnected', 'failed', 'closed'].includes(connection?.iceConnectionState);
      return isBroken ? 'none' : 'unknown';
    }
    const isNew = lastDecoded !== undefined && frames !== lastDecoded && frames > 0;
    lastDecoded = frames;
    return isNew ? 'fresh' : 'none';
  }

  return {
    async check() {
      const next = count();
      // The browser started to count again
      if (next.total < last.total) last = { total: 0, dropped: 0 };
      const decoded = next.total - last.total;
      const lost = Math.max(0, next.dropped - last.dropped);
      last = next;
      const shown = presented;
      presented = 0;
      const evidence = await judge(shown, next.total, decoded, lost);
      return { evidence, decoded, lost: Math.min(lost, Math.max(0, decoded - shown)) };
    },
    stop() {
      if (callbackId !== null) video.cancelVideoFrameCallback?.(callbackId);
      callbackId = null;
    },
  };
}
