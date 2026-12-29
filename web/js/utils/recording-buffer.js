const STALL_MS = 6000;

// A 250 ms clock tick can land two seconds into the next clip at 8x.
// Let normal rate correction absorb that small delay if a frame is ready.
export function shouldSeekWaitingClip(video, target, { playing, speed }) {
  const tolerance = playing && video.readyState >= 2 ? 0.3 * Math.max(1, speed) : 0.3;
  return Math.abs(video.currentTime - target) > tolerance;
}

// Only called while waiting for this slot. Give slow but advancing reads
// time to finish, including a seek into a new buffered range.
export function recordingStalled(clip, video, now) {
  const ranges = video.buffered;
  const end = ranges.length ? ranges.end(ranges.length - 1) : 0;
  const previous = clip.stall;
  if (!previous || previous.end !== end || previous.readyState !== video.readyState) {
    clip.stall = { end, readyState: video.readyState, since: now };
    return false;
  }
  return now - previous.since >= STALL_MS;
}
