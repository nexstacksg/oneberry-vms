import { FOCUS_GRACE_MS, createFocus } from '../js/utils/live-focus.js';
import { createConnectGate, liveRetryDelay } from '../js/utils/live-retry.js';
import { createCapacity } from '../js/utils/live-capacity.js';
import {
  FAILOVER_AFTER_MS, MAX_MAIN_FALLBACKS, RETURN_AFTER_MS, createFailover,
} from '../js/utils/live-failover.js';
import { nextTileKey } from '../js/utils/tile-navigation.js';

describe('focus on one camera', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test('leaving at 4,999 ms releases nothing', () => {
    const seen = [];
    const focus = createFocus((state) => seen.push(state));
    focus.enter('a');
    jest.advanceTimersByTime(4999);
    focus.exit();
    jest.advanceTimersByTime(60000);
    expect(seen.some((state) => state.othersReleased)).toBe(false);
    expect(focus.state).toEqual({ key: null, othersReleased: false });
  });
  test('at 5,000 ms the others are released exactly once', () => {
    const onChange = jest.fn();
    const focus = createFocus(onChange);
    focus.enter('a');
    jest.advanceTimersByTime(FOCUS_GRACE_MS);
    jest.advanceTimersByTime(60000);
    expect(onChange.mock.calls.filter(([state]) => state.othersReleased)).toHaveLength(1);
  });
  test('moving to another camera is the same session', () => {
    const focus = createFocus(() => {});
    focus.enter('a');
    jest.advanceTimersByTime(3000);
    focus.enter('b');
    jest.advanceTimersByTime(2000);
    expect(focus.state).toEqual({ key: 'b', othersReleased: true });
    focus.enter('c');
    expect(focus.state).toEqual({ key: 'c', othersReleased: true });
  });
  test('rapid cycles leave no old timer', () => {
    const focus = createFocus(() => {});
    for (let i = 0; i < 20; i += 1) {
      focus.enter(`tile${i}`);
      jest.advanceTimersByTime(900);
      focus.exit();
    }
    focus.enter('last');
    jest.advanceTimersByTime(4999);
    expect(focus.state.othersReleased).toBe(false);
    focus.destroy();
    jest.advanceTimersByTime(10000);
    expect(focus.state.othersReleased).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('reconnect timing', () => {
  test('quick, then every 30 to 60 s, with bounded jitter', () => {
    const lowest = [0, 1, 2, 3, 4, 5, 50].map((attempt) => liveRetryDelay(attempt, () => 0));
    const highest = [0, 1, 2, 3, 4, 5, 50].map((attempt) => liveRetryDelay(attempt, () => 1));
    expect(lowest).toEqual([1000, 2000, 5000, 10000, 20000, 30000, 30000]);
    expect(highest).toEqual([1250, 2500, 6250, 12500, 25000, 60000, 60000]);
  });
  test('only so many connect at once, the focused camera first', () => {
    const gate = createConnectGate(2);
    const started = [];
    const done = ['a', 'b', 'c', 'd'].map((name) => gate.enter(() => started.push(name)));
    gate.enter(() => started.push('focused'), { first: true });
    expect(started).toEqual(['a', 'b']);
    done[2](); // c gives up while it waits
    done[0]();
    done[0]();
    expect(started).toEqual(['a', 'b', 'focused']);
    expect(gate.open).toBe(2);
    done[1]();
    expect(started).toEqual(['a', 'b', 'focused', 'd']);
    expect(gate.waiting).toBe(0);
  });
});

describe('workstation capacity', () => {
  test('constrained after lasting frame loss, for a while', () => {
    let time = 0;
    const capacity = createCapacity({ processors: 8, now: () => time });
    const changed = jest.fn();
    capacity.subscribe(changed);
    const window = (lost) => {
      time += 5000;
      capacity.report(200, lost);
    };
    window(100);
    window(0);
    window(100);
    window(100);
    expect(capacity.isConstrained()).toBe(false);
    window(100);
    expect(capacity.isConstrained()).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
    time += 5 * 60 * 1000;
    expect(capacity.isConstrained()).toBe(false);
  });
  test('few processors: always', () => {
    expect(createCapacity({ processors: 2 }).isConstrained()).toBe(true);
  });
});

describe('falling back to the other stream', () => {
  const capacity = { isConstrained: () => false };
  let time;
  let made;
  const create = (options = {}) => {
    const failover = createFailover({ now: () => time, capacity, ...options });
    made.push(failover);
    return failover;
  };
  const both = { high: 'up', low: 'up' };
  const lowDown = { high: 'up', low: 'down' };
  beforeEach(() => { time = 1000000; made = []; });
  afterEach(() => made.forEach((failover) => failover.release()));

  const failLow = (failover) => {
    failover.choose('low', true, lowDown);
    failover.failed('low');
    time += FAILOVER_AFTER_MS;
    return failover.choose('low', true, lowDown);
  };

  test('main while low is down, low again once it is stable', () => {
    const failover = create();
    failover.choose('low', true, both);
    failover.failed('low');
    expect(failover.choose('low', true, lowDown)).toBe('low'); // it may recover first
    time += FAILOVER_AFTER_MS;
    expect(failover.choose('low', true, lowDown)).toBe('high');
    expect(failover.choose('low', true, both)).toBe('high');
    time += RETURN_AFTER_MS - 1;
    expect(failover.choose('low', true, both)).toBe('high');
    time += 1;
    expect(failover.choose('low', true, both)).toBe('low');
  });
  test('a flapping low stream is trusted later each time', () => {
    const failover = create();
    failLow(failover);
    failover.choose('low', true, both);
    time += RETURN_AFTER_MS;
    expect(failover.choose('low', true, both)).toBe('low');
    failover.failed('low');
    time += FAILOVER_AFTER_MS;
    expect(failover.choose('low', true, lowDown)).toBe('high');
    failover.choose('low', true, both);
    time += RETURN_AFTER_MS;
    expect(failover.choose('low', true, both)).toBe('high');
    time += RETURN_AFTER_MS;
    expect(failover.choose('low', true, both)).toBe('low');
  });
  test('a shared outage does not put the wall on main streams', () => {
    const chosen = Array.from({ length: 16 }, () => failLow(create()));
    expect(chosen.filter((profile) => profile === 'high')).toHaveLength(MAX_MAIN_FALLBACKS);
  });
  test('a tile that was suspended during the failure resumes with its own stream', () => {
    const failover = create();
    expect(failLow(failover)).toBe('high');
    failover.release();
    time += 10 * 60 * 1000;
    expect(failover.choose('low', true, both)).toBe('low');
  });
  test('a busy workstation gets no main stream', () => {
    expect(failLow(create({ capacity: { isConstrained: () => true } }))).toBe('low');
  });
  test('High and Low chosen by the operator stay', () => {
    const failover = create();
    failover.choose('low', false, lowDown);
    failover.failed('low');
    time += 60000;
    expect(failover.choose('low', false, lowDown)).toBe('low');
  });
  test('no switch to a stream that is down or not known to work', () => {
    const failover = create();
    failover.choose('low', true, both);
    failover.failed('low');
    time += 60000;
    expect(failover.choose('low', true, { high: 'down', low: 'down' })).toBe('low');
    expect(failover.choose('low', true, { high: 'unknown', low: 'unknown' })).toBe('low');
  });
  test('a main stream this browser cannot decode is not tried again', () => {
    const failover = create();
    failover.choose('high', true, both);
    failover.failed('high', { permanent: true });
    expect(failover.choose('high', true, both)).toBe('low');
    time += 60 * 60 * 1000;
    expect(failover.choose('high', true, both)).toBe('low');
    failover.reset();
    expect(failover.choose('high', true, both)).toBe('high');
  });
});

describe('arrow keys between fullscreen cameras', () => {
  const tiles = [['a', 0, 0], ['b', 100, 0], ['c', 0, 50], ['d', 100, 50]].map(([key, x, y]) => ({ key, x, y }));
  test('follow the places on screen and reach every camera', () => {
    expect(nextTileKey(tiles, 'a', 'ArrowRight')).toBe('b');
    expect(nextTileKey(tiles, 'b', 'ArrowRight')).toBe('c');
    expect(nextTileKey(tiles, 'a', 'ArrowDown')).toBe('c');
    expect(nextTileKey(tiles, 'c', 'ArrowDown')).toBe('b');
    expect(nextTileKey(tiles, 'a', 'ArrowUp')).toBe('d');
    expect(nextTileKey(tiles, 'gone', 'ArrowUp')).toBeNull();
    expect(nextTileKey([tiles[0]], 'a', 'ArrowDown')).toBeNull();
  });
});
