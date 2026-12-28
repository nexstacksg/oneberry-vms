/**
 * The pictures of a live tile: two videos, so a new stream can load while the
 * old one still shows, and a canvas with the last picture. The player shows
 * and hides them (see live-player.js).
 */
export function LiveVideos({ streamId, videosRef, stillRef, transport, onVideoDimensions, onDblClick, style }) {
  const report = ({ currentTarget: video }) => {
    if (video.videoWidth) onVideoDimensions?.(video.videoWidth, video.videoHeight);
  };
  return (
    <>
      {[0, 1].map((slot) => (
        <video
          key={slot}
          id={`video-${streamId.replace(/\s+/g, '-')}${slot ? '-next' : ''}`}
          className="video-element live-video"
          ref={(element) => { videosRef.current[slot] = element; }}
          data-transport={transport}
          autoPlay
          disablePictureInPicture
          playsInline
          style={style}
          onLoadedMetadata={report}
          onResize={report}
          onDblClick={onDblClick}
        />
      ))}
      <canvas ref={stillRef} className="live-still" data-testid="live-still" aria-hidden="true" style={style} />
    </>
  );
}
