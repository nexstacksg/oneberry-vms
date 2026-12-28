/**
 * Whether this workstation can take more main streams. Measured from the
 * frames its tiles had to drop. A browser that does not count them (Firefox,
 * for WebRTC) keeps the default, which depends on its processor only.
 */

const WINDOW_MS = 5000;
const DROPPED_SHARE = 0.1;
const WINDOWS_TO_CONSTRAIN = 3;
// Stays constrained this long, so quality does not go back and forth
const HOLD_MS = 5 * 60 * 1000;
const FEW_PROCESSORS = 4;

export function createCapacity({ processors = 8, now = Date.now } = {}) {
  let windowStart = now();
  let frames = 0;
  let dropped = 0;
  let badWindows = 0;
  let constrainedUntil = 0;
  const listeners = new Set();
  const isConstrained = () => processors < FEW_PROCESSORS || now() < constrainedUntil;
  return {
    isConstrained,
    /** frames a tile decoded and dropped since it last reported */
    report(decoded, lost) {
      frames += decoded;
      dropped += lost;
      if (now() - windowStart < WINDOW_MS) return;
      if (constrainedUntil && now() >= constrainedUntil) {
        constrainedUntil = 0;
        listeners.forEach((listener) => listener());
      }
      const isBad = frames > 50 && dropped / frames > DROPPED_SHARE;
      badWindows = isBad ? badWindows + 1 : 0;
      windowStart = now();
      frames = 0;
      dropped = 0;
      if (badWindows < WINDOWS_TO_CONSTRAIN) return;
      const wasConstrained = isConstrained();
      constrainedUntil = now() + HOLD_MS;
      if (!wasConstrained) listeners.forEach((listener) => listener());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const clientCapacity = createCapacity({
  processors: (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 8,
});
