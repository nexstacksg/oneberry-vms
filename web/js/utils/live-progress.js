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
