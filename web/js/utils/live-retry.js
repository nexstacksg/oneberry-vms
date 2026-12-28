/**
 * When a live tile reconnects, and how many tiles may do so at once.
 */

const FAST_DELAYS_MS = [1000, 2000, 5000, 10000, 20000];
const SUSTAINED_MIN_MS = 30000;
const SUSTAINED_MAX_MS = 60000;
const JITTER = 0.25;

/** Wait before reconnect number `attempt` (0-based): quick at first, then every 30-60 s */
export function liveRetryDelay(attempt, random = Math.random) {
  if (attempt >= FAST_DELAYS_MS.length) {
    return Math.round(SUSTAINED_MIN_MS + random() * (SUSTAINED_MAX_MS - SUSTAINED_MIN_MS));
  }
  return Math.round(FAST_DELAYS_MS[Math.max(0, attempt)] * (1 + random() * JITTER));
}

export const isSustainedRetry = (attempt) => attempt >= FAST_DELAYS_MS.length;

/**
 * Lets a limited number of tiles connect at the same time. The camera the
 * operator is looking at goes first.
 */
export function createConnectGate(limit) {
  const waiting = [];
  let open = 0;
  const next = () => {
    while (open < limit && waiting.length) {
      const ticket = waiting.shift();
      open += 1;
      ticket.isOpen = true;
      ticket.start();
    }
  };
  return {
    /** start() runs when it is this tile's turn. Returns done(): connected, failed or given up. */
    enter(start, { first = false } = {}) {
      const ticket = { start, isOpen: false };
      if (first) waiting.unshift(ticket);
      else waiting.push(ticket);
      next();
      let isDone = false;
      return () => {
        if (isDone) return;
        isDone = true;
        if (ticket.isOpen) open -= 1;
        else waiting.splice(waiting.indexOf(ticket), 1);
        next();
      };
    },
    get waiting() { return waiting.length; },
    get open() { return open; },
  };
}
