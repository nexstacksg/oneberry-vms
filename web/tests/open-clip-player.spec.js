/** @jest-environment node */
import { fetchJSON } from '../js/fetch-utils.js';
import { clipType, overGap, playOpenClip } from '../js/utils/open-clip-player.js';

jest.mock('../js/fetch-utils.js', () => ({ fetchJSON: jest.fn() }));

const box = (name, ...data) => [0, 0, 0, 8 + data.length, ...Buffer.from(name), ...data];
const header = (...boxes) => Uint8Array.from([...box('ftyp', 1, 2, 3, 4), ...boxes.flat()]);

test('H.264 with AAC', () => {
  expect(clipType(header(box('avcC', 1, 0x64, 0x00, 0x28, 0xff), box('esds', 0)))).toBe('video/mp4; codecs="avc1.640028, mp4a.40.2"');
});

test('HEVC main profile without sound', () => {
  // Main profile, compatible with Main and Main 10, level 4.0, progressive source
  const hvcc = box('hvcC', 1, 0x01, 0x60, 0, 0, 0, 0x90, 0, 0, 0, 0, 0, 120, 0xf0);
  expect(clipType(header(hvcc))).toBe('video/mp4; codecs="hvc1.1.6.L120.90"');
});

test('a small gap in the media is stepped over, a large one is not', () => {
  const ranges = (...list) => ({ length: list.length, start: (i) => list[i][0], end: (i) => list[i][1] });
  expect(overGap(ranges([0.2, 5]), 0)).toBeCloseTo(0.201);
  expect(overGap(ranges([0, 5], [5.5, 9]), 5)).toBeCloseTo(5.501);
  expect(overGap(ranges([0, 5]), 3)).toBeNull();
  expect(overGap(ranges([0, 5]), 5)).toBeNull();
  expect(overGap(ranges([4, 5]), 0)).toBeNull();
  expect(overGap(ranges(), 0)).toBeNull();
});

test('a header without a known codec is not guessed', () => {
  expect(clipType(header(box('av1C', 1, 2, 3, 4)))).toBe('');
});

describe('a piece that is unavailable for a moment', () => {
  const HEADER = 40;
  const media = header(box('avcC', 1, 0x64, 0x00, 0x28, 0xff));
  let appended;
  let video;

  beforeEach(() => {
    jest.useFakeTimers();
    appended = [];
    video = { buffered: { length: 0 }, readyState: 0, currentTime: 0 };
    class Buffer extends EventTarget {
      appendBuffer(bytes) {
        appended.push(bytes.length);
        Promise.resolve().then(() => this.dispatchEvent(new Event('updateend')));
      }
    }
    class Source extends EventTarget {
      static isTypeSupported() { return true; }

      constructor() {
        super();
        setTimeout(() => this.dispatchEvent(new Event('sourceopen')), 1);
      }

      addSourceBuffer() { return new Buffer(); }
    }
    global.window = { MediaSource: Source, setInterval, clearInterval };
    global.URL.createObjectURL = () => 'blob:clip';
    global.URL.revokeObjectURL = () => {};
    fetchJSON.mockResolvedValue({ sealed_bytes: 100, init_bytes: HEADER, from_byte: HEADER });
  });
  afterEach(() => {
    jest.useRealTimers();
    delete global.window;
    delete global.fetch;
  });

  const serve = (statusAt) => {
    global.fetch = jest.fn(async (url, { headers }) => {
      const isHeader = headers.Range.startsWith('bytes=0-');
      const status = isHeader ? 206 : statusAt();
      return { status, arrayBuffer: async () => (isHeader ? media.buffer : new ArrayBuffer(60)) };
    });
  };

  test('is asked for again, and playing goes on', async () => {
    const answers = [503, 503, 206];
    serve(() => answers.shift());
    const onFail = jest.fn();
    const player = playOpenClip(video, { id: 1, sealed: 100 }, 0, onFail);
    await jest.advanceTimersByTimeAsync(1500);
    expect(onFail).not.toHaveBeenCalled();
    expect(appended).toEqual([media.length, 60]);
    player.close();
  });

  test('ends the clip when it stays away, or is refused', async () => {
    const onFail = jest.fn();
    serve(() => 503);
    playOpenClip(video, { id: 1, sealed: 100 }, 0, onFail);
    await jest.advanceTimersByTimeAsync(4000);
    expect(onFail).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(3000);
    expect(onFail).toHaveBeenCalledTimes(1);

    serve(() => 410);
    playOpenClip(video, { id: 2, sealed: 100 }, 0, onFail);
    await jest.advanceTimersByTimeAsync(500);
    expect(onFail).toHaveBeenCalledTimes(2);
  });

  describe('while starting', () => {
    const START = { sealed_bytes: 100, init_bytes: HEADER, from_byte: HEADER };
    const unavailable = (status = 503, retryAfter = '1') => Object.assign(new Error('Unavailable'), { status, retryAfter });
    let onFail;
    let headers;
    let starts;

    // Each list holds the answers in order; the last one repeats
    const answer = ({ start = [START], header: headerStatus = [206], piece = [206] }) => {
      const next = (list) => (list.length > 1 ? list.shift() : list[0]);
      headers = 0;
      starts = 0;
      fetchJSON.mockImplementation(async () => {
        starts += 1;
        const result = next(start);
        if (result instanceof Error) throw result;
        return result;
      });
      global.fetch = jest.fn(async (url, options) => {
        const isHeader = options.headers.Range.startsWith('bytes=0-');
        if (isHeader) headers += 1;
        const status = next(isHeader ? headerStatus : piece);
        return {
          status, headers: new Headers(status === 503 ? { 'Retry-After': '1' } : {}),
          arrayBuffer: async () => (isHeader ? media.buffer : new ArrayBuffer(60)),
        };
      });
    };
    const play = () => playOpenClip(video, { id: 1, sealed: 100 }, 0, onFail);
    beforeEach(() => { onFail = jest.fn(); });

    test('waits as long as it is told, then plays the same clip', async () => {
      for (const answers of [{ start: [unavailable(), START] }, { header: [503, 206] }]) {
        appended = [];
        answer(answers);
        const player = play();
        await jest.advanceTimersByTimeAsync(900);
        expect([starts, headers]).toEqual(answers.start ? [1, 0] : [1, 1]);
        expect(appended).toEqual([]);
        await jest.advanceTimersByTimeAsync(600);
        expect([starts, headers]).toEqual(answers.start ? [2, 1] : [1, 2]);
        expect(appended).toEqual([media.length, 60]);
        expect(onFail).not.toHaveBeenCalled();
        player.close();
      }
    });

    test('fails once when it stays unavailable for five seconds in all', async () => {
      for (const answers of [{ start: [unavailable()] }, { header: [503] },
        { start: [unavailable(), unavailable(), unavailable(), START], header: [503] },
        { start: [unavailable(503, null)] }, { start: [unavailable(503, '60')] }]) {
        onFail.mockClear();
        answer(answers);
        play();
        await jest.advanceTimersByTimeAsync(4900);
        expect(onFail).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(200);
        expect(onFail.mock.calls).toEqual([[false]]);
        const asked = starts + headers;
        expect(asked).toBeLessThanOrEqual(7);
        await jest.advanceTimersByTimeAsync(20000);
        expect(starts + headers).toBe(asked);
        expect(onFail).toHaveBeenCalledTimes(1);
        expect(jest.getTimerCount()).toBe(0);
      }
      expect(appended).toEqual([]);
    });

    test('does not ask again after a refusal or once the file has closed', async () => {
      for (const answers of [{ start: [unavailable(403)] }, { start: [unavailable(500)] }, { header: [403] }, { header: [410] }]) {
        onFail.mockClear();
        answer(answers);
        play();
        await jest.advanceTimersByTimeAsync(3000);
        expect([starts, headers]).toEqual(answers.start ? [1, 0] : [1, 1]);
        expect(onFail.mock.calls).toEqual([[false]]);
        expect(jest.getTimerCount()).toBe(0);
      }
    });

    test('stops asking when it is closed', async () => {
      for (const answers of [{ start: [unavailable()] }, { header: [503] }]) {
        answer(answers);
        const player = play();
        await jest.advanceTimersByTimeAsync(1500);
        const asked = starts + headers;
        expect(asked).toBeGreaterThan(1);
        expect(fetchJSON.mock.calls.at(-1)[1].signal.aborted).toBe(false);
        player.close();
        expect(fetchJSON.mock.calls.at(-1)[1].signal.aborted).toBe(true);
        expect(jest.getTimerCount()).toBe(0);
        await jest.advanceTimersByTimeAsync(10000);
        expect(starts + headers).toBe(asked);
        expect(onFail).not.toHaveBeenCalled();
      }
    });

    test('media is not added before the header is', async () => {
      answer({ header: [503, 206] });
      const player = play();
      for (let i = 0; i < 100; i += 1) {
        player.extend(100);
        await jest.advanceTimersByTimeAsync(i < 60 ? 20 : 1);
      }
      expect(appended).toEqual([media.length, 60]);
      player.close();
    });

    describe('has five seconds in all', () => {
      const never = () => new Promise(() => {});
      let source;
      let signals;
      let slow;

      // What never happens: 'start', 'header', 'body', 'open' or 'append'
      beforeEach(() => {
        signals = [];
        slow = '';
        answer({});
        const start = fetchJSON.getMockImplementation();
        fetchJSON.mockImplementation((url, options) => {
          signals.push(options.signal);
          return slow === 'start' ? never() : start(url, options);
        });
        const serveAll = global.fetch;
        global.fetch = jest.fn(async (url, options) => {
          signals.push(options.signal);
          if (slow === 'header') return never();
          const response = await serveAll(url, options);
          return slow === 'body' ? { ...response, arrayBuffer: never } : response;
        });
        const Working = global.window.MediaSource;
        global.window.MediaSource = class extends Working {
          constructor() { super(); source = this; }

          dispatchEvent(event) { return slow === 'open' ? true : super.dispatchEvent(event); }

          addSourceBuffer() {
            const buffer = super.addSourceBuffer();
            if (slow === 'append') buffer.appendBuffer = (bytes) => { appended.push(bytes.length); };
            return buffer;
          }
        };
      });
      const waits = ['start', 'header', 'body', 'open', 'append'];

      test.each(waits)('when the %s never comes', async (what) => {
        slow = what;
        play();
        await jest.advanceTimersByTimeAsync(4900);
        expect(onFail).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(200);
        expect(onFail.mock.calls).toEqual([[false]]);
        expect(signals.every((signal) => signal.aborted)).toBe(true);
        // Whatever arrives late changes nothing
        slow = '';
        source?.dispatchEvent(new Event('sourceopen'));
        await jest.advanceTimersByTimeAsync(20000);
        expect(onFail).toHaveBeenCalledTimes(1);
        expect(appended).toEqual(what === 'append' ? [media.length] : []);
        expect(jest.getTimerCount()).toBe(0);
      });

      test.each(waits)('and closing during the %s is silent', async (what) => {
        slow = what;
        const player = play();
        await jest.advanceTimersByTimeAsync(2000);
        player.close();
        slow = '';
        source?.dispatchEvent(new Event('sourceopen'));
        await jest.advanceTimersByTimeAsync(20000);
        expect(onFail).not.toHaveBeenCalled();
        expect(signals.every((signal) => signal.aborted)).toBe(true);
        expect(jest.getTimerCount()).toBe(0);
      });

      test('a late 503 does not begin another five seconds', async () => {
        fetchJSON.mockImplementation(async () => {
          starts += 1;
          await new Promise((resolve) => { setTimeout(resolve, 4500); });
          throw unavailable();
        });
        play();
        await jest.advanceTimersByTimeAsync(5100);
        expect(onFail.mock.calls).toEqual([[false]]);
        await jest.advanceTimersByTimeAsync(20000);
        expect(starts).toBe(1);
        expect(onFail).toHaveBeenCalledTimes(1);
        expect(jest.getTimerCount()).toBe(0);
      });

      test('and playing is not limited by it', async () => {
        const player = play();
        await jest.advanceTimersByTimeAsync(4000);
        expect(appended).toEqual([media.length, 60]);
        player.extend(160);
        await jest.advanceTimersByTimeAsync(20000);
        expect(appended).toEqual([media.length, 60, 60]);
        expect(onFail).not.toHaveBeenCalled();
        player.close();
        expect(jest.getTimerCount()).toBe(0);
      });
    });
  });
});
