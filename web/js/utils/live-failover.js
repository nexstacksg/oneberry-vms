/**
 * Which stream of a camera a tile plays when the one it prefers fails: the
 * other one for a while, and back once the preferred one has been healthy for
 * some time. Only for Auto; High and Low are the operator's choice.
 */

import { clientCapacity } from './live-capacity.js';

// Time for the preferred stream to recover by itself first
export const FAILOVER_AFTER_MS = 6000;
// Healthy for this long before going back. Doubles each time it fails again.
export const RETURN_AFTER_MS = 15000;
export const RETURN_AFTER_MAX_MS = 5 * 60 * 1000;
// The other stream failed too: leave it alone for this long, so that a tile with
// two failing streams does not jump between them
const OTHER_FAILED_MS = 60000;
// A shared outage of low streams must not put the whole wall on main streams.
// A place is taken before the main stream opens and kept until it has closed,
// also while the low stream loads again: both are open then.
export const MAX_MAIN_FALLBACKS = 4;

const mainFallbacks = new Set();
const other = (profile) => (profile === 'low' ? 'high' : 'low');

export function createFailover({ now = Date.now, capacity = clientCapacity } = {}) {
  const id = {};
  let preferred = null;
  let failingSince = 0;
  let healthySince = 0;
  let isUsingOther = false;
  let returns = 0;
  let returnedAt = 0;
  let otherFailedAt = -Infinity;
  const unplayable = new Set();

  const stopUsingOther = () => {
    isUsingOther = false;
    failingSince = 0;
    healthySince = 0;
  };
  const reserve = (profile) => {
    if (profile === 'low' || mainFallbacks.has(id)) return true;
    if (mainFallbacks.size >= MAX_MAIN_FALLBACKS || capacity.isConstrained()) return false;
    mainFallbacks.add(id);
    return true;
  };

  return {
    /** The stream could not be played here. permanent: this browser cannot decode it */
    failed(profile, { permanent = false } = {}) {
      if (permanent) unplayable.add(profile);
      if (profile !== preferred) {
        otherFailedAt = now();
        if (isUsingOther) stopUsingOther();
        failingSince ||= now();
        return;
      }
      if (!failingSince) failingSince = now();
      if (returnedAt && now() - returnedAt < RETURN_AFTER_MAX_MS) returns += 1;
      returnedAt = 0;
    },
    /** The stream plays */
    played(profile) {
      if (profile === preferred && !isUsingOther) failingSince = 0;
      if (returnedAt && now() - returnedAt >= RETURN_AFTER_MAX_MS) {
        returns = 0;
        returnedAt = 0;
      }
    },
    /**
     * @param {'high'|'low'} wanted
     * @param {boolean} canSwitch  Auto, and the camera has both streams
     * @param {{high: string, low: string}} upstream  what the server receives: up, down, unknown
     * @returns {'high'|'low'} the stream to play now
     */
    choose(wanted, canSwitch, upstream) {
      if (wanted !== preferred || !canSwitch) {
        preferred = wanted;
        stopUsingOther();
        if (!canSwitch) return wanted;
      }
      const alternate = other(wanted);
      if (isUsingOther) {
        if (upstream[wanted] !== 'up' || unplayable.has(wanted)) {
          healthySince = 0;
        } else {
          healthySince ||= now();
          if (now() - healthySince >= Math.min(RETURN_AFTER_MS * 2 ** returns, RETURN_AFTER_MAX_MS)) {
            stopUsingOther();
            returnedAt = now();
            return wanted;
          }
        }
        return alternate;
      }
      const isBroken = unplayable.has(wanted) || (failingSince && now() - failingSince >= FAILOVER_AFTER_MS);
      if (isBroken && !unplayable.has(alternate) && now() - otherFailedAt >= OTHER_FAILED_MS && upstream[alternate] === 'up' && reserve(alternate)) {
        isUsingOther = true;
        healthySince = 0;
        return alternate;
      }
      return wanted;
    },
    get isUsingOther() { return isUsingOther; },
    /** Try everything again: the operator asked for it */
    reset() {
      unplayable.clear();
      returns = 0;
      returnedAt = 0;
      otherFailedAt = -Infinity;
      stopUsingOther();
    },
    /** isMainOpen: whether a main stream is still open as a replacement */
    settle(isMainOpen) {
      if (!isUsingOther && !isMainOpen) mainFallbacks.delete(id);
    },
    /** Nothing plays any more: what failed before says nothing about later */
    release() {
      stopUsingOther();
      mainFallbacks.delete(id);
    },
  };
}
