/**
 * Live View status signals, stream choice, single-camera focus and fallback.
 *
 * The cameras are not real: a stand-in for RTCPeerConnection plays a canvas,
 * so the page runs its own connection code and a test can freeze or refuse a
 * stream. What real cameras do is measured by tests/performance/live-wall.mjs.
 *
 * @tags @ui @liveview
 */

import { test, expect, Page } from '@playwright/test';
import { USERS, login } from '../fixtures/test-fixtures';

type Row = Record<string, any>;

const now = () => Math.floor(Date.now() / 1000);

function camera(index: number) {
  const name = `cam${String(index + 1).padStart(2, '0')}`;
  return {
    camera_uuid: `uuid-${name}`, name, url: 'rtsp://192.0.2.1/main', secondary_url: 'rtsp://192.0.2.1/low',
    has_secondary: true, has_sub_stream: true, enabled: true, streaming_enabled: true, is_deleted: false,
    status: 'Running', width: 1920, height: 1080, fps: 15, codec: 'h264', protocol: 0, priority: 5,
    record: true, availability: 'live',
  };
}

function row(index: number, changes: Row = {}): Row {
  const at = now();
  return {
    camera_uuid: camera(index).camera_uuid, status: 'Running', server_time: at,
    recording_state: 'recording', recording_armed: false, last_write_at: at - 1,
    profiles: {
      main: { status: 'up', last_frame_at: at, current_fps: 15 },
      secondary: { status: 'up', last_frame_at: at, current_fps: 5 },
    },
    ...changes,
  };
}

class Wall {
  rows: (index: number) => Row = (index) => row(index);
  refused = (_source: string) => false;
  constructor(readonly page: Page, readonly count: number, readonly spare = 0) {}

  async open(quality?: string) {
    const { page, count } = this;
    const cameras = Array.from({ length: count + this.spare }, (_, i) => camera(i));
    const side = Math.ceil(Math.sqrt(count));
    const layout = {
      id: 'wall', name: 'wall', units: 'cells', cellAspect: '16:9', cellSpacing: 'none', cols: side, rows: Math.ceil(count / side),
      tiles: cameras.slice(0, count).map(({ name }, i) => ({
        id: `t${i}`, camera: name, x: i % side, y: Math.floor(i / side), w: 1, h: 1, ...(quality ? { quality } : {}),
      })),
    };
    await page.addInitScript(fakePeerConnection);
    await page.route(/\/api\/streams(\?.*)?$/, (route) => route.fulfill({
      json: route.request().url().includes('status_only') ? cameras.map((_, i) => this.rows(i)) : cameras,
    }));
    await page.route('**/api/live-layouts', (route) => (route.request().method() === 'GET'
      ? route.fulfill({ json: { layouts: [layout] } }) : route.fulfill({ json: { layouts: [layout] } })));
    // The relay answers on its own port, so the browser asks for permission
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
    await page.route('**/api/webrtc?*', (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const source = new URL(route.request().url()).searchParams.get('src') || '';
      return this.refused(source)
        ? route.fulfill({ status: 500, headers, body: 'streams: dial tcp 192.0.2.1:554: i/o timeout' })
        : route.fulfill({ status: 201, headers, body: `answer ${source}` });
    });
    await login(page, USERS.admin);
    await page.goto('/index.html?layout=wall', { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('tile-health')).toHaveCount(count, { timeout: 20000 });
  }

  /** Streams the page receives now */
  sources(): Promise<string[]> {
    return this.page.evaluate(() => (window as any).fakePeers
      .filter((peer: any) => peer.source && !peer.isClosed).map((peer: any) => peer.source).sort());
  }
  tile(index: number) {
    return this.page.locator(`.video-cell[data-stream-name="${camera(index).name}"]`).first();
  }
  health(index: number) {
    return this.tile(index).getByTestId('tile-health');
  }
  fullscreen(index: number | null) {
    return this.page.evaluate((name) => {
      const target = name && document.querySelector(`.video-cell[data-stream-name="${name}"]`);
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => target || null });
      document.dispatchEvent(new Event('fullscreenchange'));
    }, index === null ? null : camera(index).name);
  }
}

function fakePeerConnection() {
  const peers: any[] = ((window as any).fakePeers = []);
  const canvas = document.createElement('canvas');
  // What cameras do: the low stream is squeezed into another shape
  const lowCanvas = document.createElement('canvas');
  Object.assign(canvas, { width: 320, height: 180 });
  Object.assign(lowCanvas, { width: 176, height: 144 });
  let count = 0;
  setInterval(() => {
    count += 7;
    [canvas, lowCanvas].forEach((target) => {
      const context = target.getContext('2d')!;
      context.fillStyle = `hsl(${count % 360} 40% 40%)`;
      context.fillRect(0, 0, 320, 180);
    });
  }, 100);
  // Of the real class, or webrtc-adapter takes the browser for an old one. The
  // stand-ins are set on each object, where webrtc-adapter does not replace them.
  const Native = window.RTCPeerConnection;
  class FakePeer extends Native {
    constructor() {
      super();
      const peer: any = this;
      let media: MediaStream | null = null;
      const set = (name: string, value: unknown) => Object.defineProperty(peer, name, { value, writable: true, configurable: true });
      set('source', '');
      set('isClosed', false);
      set('iceConnectionState', 'new');
      set('localDescription', null);
      set('remoteDescription', null);
      set('ontrack', null);
      set('oniceconnectionstatechange', null);
      set('addTransceiver', () => ({ sender: { replaceTrack: async () => {} } }));
      set('getReceivers', () => (media ? media.getTracks().map((track) => ({ track })) : []));
      let decoded = 0;
      set('getStats', async () => new Map([['video', {
        type: 'inbound-rtp', kind: 'video', framesDecoded: media?.getVideoTracks()[0].readyState === 'live' ? (decoded += 1) : decoded,
      }]]));
      set('createOffer', async () => ({ type: 'offer', sdp: 'offer' }));
      set('setLocalDescription', async (description: any) => { peer.localDescription = description; });
      set('setRemoteDescription', async (description: any) => {
        peer.remoteDescription = description;
        peer.source = description.sdp.replace('answer ', '');
        peer.media = media = (peer.source.endsWith('__low') ? lowCanvas : canvas).captureStream(10);
        peer.iceConnectionState = 'connected';
        peer.oniceconnectionstatechange?.();
        peer.ontrack?.({ track: media.getVideoTracks()[0], streams: [media] });
      });
      set('close', () => {
        peer.isClosed = true;
        Native.prototype.close.call(peer);
      });
      peers.push(peer);
    }
  }
  (window as any).RTCPeerConnection = FakePeer;
}

const names = (from: number, to: number, low: boolean) => (
  Array.from({ length: to - from }, (_, i) => `${camera(from + i).name}${low ? '__low' : ''}`)
);

test.describe('Live View status and stream choice @ui @liveview', () => {
  test('three independent signals; a recording failure shows over a healthy picture', async ({ page }) => {
    const wall = new Wall(page, 4);
    wall.rows = (index) => row(index, [
      {},
      { recording_state: 'recording', last_write_at: now() - 300 },
      { recording_state: 'disabled', recording_armed: true, last_write_at: 0 },
      { recording_state: 'disabled', last_write_at: 0 },
    ][index]);
    await wall.open();
    const expected = ['writing', 'stalled', 'armed', 'disabled'];
    for (let i = 0; i < 4; i += 1) {
      await expect(wall.health(i)).toHaveAttribute('data-recording-state', expected[i]);
      await expect(wall.health(i)).toHaveAttribute('data-camera-state', 'online');
      await expect(wall.health(i)).toHaveAttribute('data-live-state', 'streaming');
    }
    // Only the one that should record and does not
    await expect(page.locator('.tile-glow')).toHaveCount(1);
    await expect(wall.health(1)).toHaveAttribute('data-problem', 'notRecording');
    await expect(page.getByTestId('camera-problem')).toHaveCount(1);
    await expect(page.locator('[data-camera-id="cam02"]').getByTestId('camera-problem')).toHaveAttribute('data-problem', 'notRecording');
  });

  for (const count of [1, 49]) {
    test(`details only from the info button, ${count} cameras`, async ({ page }) => {
      const wall = new Wall(page, count);
      wall.rows = (index) => row(index, { recording_state: 'recording', last_write_at: now() - 300 });
      await wall.open();
      await expect(wall.health(0)).toHaveAttribute('data-live-state', 'streaming', { timeout: 15000 });
      const details = page.getByTestId('tile-details');
      await expect(details).toHaveCount(0);
      const info = wall.tile(0).getByTestId('tile-info');
      await expect(info).toHaveCSS('opacity', '0');
      // Pointing at the picture shows no more than the name
      await wall.tile(0).hover();
      await expect(info).toHaveCSS('opacity', '1');
      await expect(wall.tile(0).getByTestId('tile-name')).toHaveText('cam01');
      await expect(details).toHaveCount(0);
      await info.hover();
      await page.waitForTimeout(300);
      await expect(details).toHaveCount(0);
      await info.click();
      await expect(details).toBeVisible();
      await expect(details).not.toContainText('cam01');
      await expect(details).toContainText('Not saving footage');
      await expect(details.locator('[data-symbol="notRecording"]')).toBeVisible();
      // The button closes them again, and so do Escape and a click elsewhere
      await info.click();
      await expect(details).toHaveCount(0);
      await info.click();
      await page.keyboard.press('Escape');
      await expect(details).toHaveCount(0);
      await info.click();
      await wall.tile(0).hover();
      await expect(details).toBeVisible();
      await page.mouse.down();
      await page.mouse.up();
      await expect(details).toHaveCount(0);
    });
  }

  test('a frozen picture: spinner, then an amber glow', async ({ page }) => {
    const wall = new Wall(page, 1);
    await wall.open();
    await expect(wall.health(0)).toHaveAttribute('data-live-state', 'streaming');
    await page.evaluate(() => (window as any).fakePeers.at(-1).media.getTracks().forEach((track: any) => { track.stop(); }));
    wall.refused = () => true;
    await expect(page.getByTestId('live-spinner')).toBeVisible({ timeout: 6000 });
    await expect(page.locator('.tile-glow')).toHaveCount(0);
    await expect(wall.health(0)).toHaveAttribute('data-problem', 'stopped', { timeout: 12000 });
    await expect(page.getByTestId('live-spinner')).toHaveCount(0);
  });

  for (const [count, low] of [[1, false], [4, false], [16, true], [17, true]] as const) {
    test(`Auto asks for ${low ? 'low' : 'main'} streams only with ${count} cameras`, async ({ page }) => {
      const wall = new Wall(page, count);
      await wall.open();
      await expect.poll(() => wall.sources(), { timeout: 20000 }).toEqual(names(0, count, low));
      const asked = await page.evaluate(() => (window as any).fakePeers.map((peer: any) => peer.source).filter(Boolean));
      expect(asked.some((source: string) => source.endsWith('__low') !== low)).toBe(false);
    });
  }

  test('High chosen by the operator stays on a dense wall', async ({ page }) => {
    const wall = new Wall(page, 17);
    await wall.open('high');
    await expect.poll(() => wall.sources(), { timeout: 20000 }).toEqual(names(0, 17, false));
  });

  test('focus: main at once, others kept for 5 s, then released and resumed', async ({ page }) => {
    const wall = new Wall(page, 16);
    await wall.open();
    await expect.poll(() => wall.sources(), { timeout: 20000 }).toEqual(names(0, 16, true));

    // A short look releases nothing
    await wall.fullscreen(0);
    await expect.poll(() => wall.sources()).toContain('cam01');
    await page.waitForTimeout(3000);
    expect(await wall.sources()).toHaveLength(16);
    await wall.fullscreen(null);
    await expect.poll(() => wall.sources()).toEqual(names(0, 16, true));
    await page.waitForTimeout(3000);
    expect(await wall.sources()).toHaveLength(16);

    await wall.fullscreen(0);
    await expect.poll(() => wall.sources(), { timeout: 8000 }).toEqual(['cam01']);
    // The other cameras still report their health
    await expect(wall.health(5)).toHaveAttribute('data-live-state', 'inactive');
    await expect(wall.health(5)).toHaveAttribute('data-camera-state', 'online');
    await wall.fullscreen(null);
    await expect.poll(() => wall.sources(), { timeout: 10000 }).toEqual(names(0, 16, true));
  });

  test('another tab: its cameras are let go after 5 s, and come back', async ({ page }) => {
    const wall = new Wall(page, 9);
    await wall.open();
    await expect.poll(() => wall.sources(), { timeout: 20000 }).toHaveLength(9);
    const tabs = page.getByTestId('layout-tabs').getByRole('tab');
    // A quick look at another tab keeps them
    await tabs.first().click();
    await page.waitForTimeout(2500);
    expect(await wall.sources()).toHaveLength(9);
    await expect.poll(() => wall.sources(), { timeout: 6000 }).toEqual([]);
    await tabs.filter({ hasText: 'wall' }).click();
    await expect.poll(() => wall.sources(), { timeout: 10000 }).toHaveLength(9);
    await expect(page.locator('.tile-glow')).toHaveCount(0);
  });

  test('back from a long focus: no warning, no message', async ({ page }) => {
    const wall = new Wall(page, 16);
    await wall.open();
    await expect.poll(() => wall.sources(), { timeout: 20000 }).toHaveLength(16);
    await wall.fullscreen(0);
    await page.waitForTimeout(24000);
    const seen = await page.evaluate(() => {
      const found = new Set<string>();
      (window as any).seen = found;
      const look = () => document.querySelectorAll('.tile-glow, .live-failure, [data-testid="stream-starting-placeholder"]').forEach((item) => found.add(item.className));
      new MutationObserver(look).observe(document.body, { childList: true, subtree: true });
      return found.size;
    });
    expect(seen).toBe(0);
    await wall.fullscreen(null);
    await expect.poll(() => wall.sources(), { timeout: 10000 }).toEqual(names(0, 16, true));
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => [...(window as any).seen])).toEqual([]);
  });

  test('main cannot be played in focus: the low picture stays and says why', async ({ page }) => {
    const wall = new Wall(page, 16);
    wall.refused = (source) => source === 'cam01';
    await wall.open();
    await expect.poll(() => wall.sources(), { timeout: 20000 }).toHaveLength(16);
    await wall.fullscreen(0);
    await expect(wall.health(0)).toHaveAttribute('data-problem', 'reduced', { timeout: 8000 });
    expect(await wall.sources()).toContain('cam01__low');
    await expect(wall.health(0)).toHaveAttribute('data-live-state', 'streaming');
  });

  test('all low streams fail: a few tiles take the main stream, not the wall', async ({ page }) => {
    const wall = new Wall(page, 16);
    wall.refused = (source) => source.endsWith('__low');
    wall.rows = (index) => row(index, {
      profiles: { main: { status: 'up', last_frame_at: now(), current_fps: 15 }, secondary: { status: 'down', last_frame_at: now() - 60 } },
    });
    await wall.open();
    await expect.poll(() => wall.sources(), { timeout: 25000 }).toHaveLength(4);
    await page.waitForTimeout(5000);
    expect((await wall.sources()).length).toBeLessThanOrEqual(4);
  });

  test('the camera list shows the signals and starts no stream', async ({ page }) => {
    const wall = new Wall(page, 1);
    wall.rows = (index) => row(index, { recording_state: 'recording', last_write_at: now() - 300 });
    await wall.open();
    await expect.poll(() => wall.sources(), { timeout: 20000 }).toHaveLength(1);
    let opened = 0;
    page.on('request', (request) => { if (request.url().includes('/api/webrtc')) opened += 1; });
    await page.goto('/streams.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('[data-testid="live-here"]:visible').first()).toHaveAttribute('data-state', 'inactive');
    await expect(page.locator('[data-testid="last-recording"]:visible').first()).toHaveAttribute('data-state', 'stalled');
    expect(opened).toBe(0);
  });

  const sizes = (page: Page) => page.locator('.live-workspace-tile[data-tile-id]').evaluateAll((tiles) => (
    tiles.map((tile) => { const { width, height } = tile.getBoundingClientRect(); return `${Math.round(width / 4)}x${Math.round(height / 4)}`; })
  ));

  test('Delete removes the selected camera', async ({ page }) => {
    const wall = new Wall(page, 4);
    await wall.open();
    await wall.tile(1).click({ position: { x: 60, y: 60 } });
    await page.keyboard.press('Delete');
    await expect(page.getByTestId('tile-health')).toHaveCount(3);
  });

  test('a camera added while low streams play has the size of the others, and shrinks back to it', async ({ page }) => {
    const wall = new Wall(page, 8, 1);
    await wall.open('low');
    await expect.poll(() => wall.sources(), { timeout: 20000 }).toHaveLength(8);
    await page.waitForTimeout(500);
    expect(new Set(await sizes(page)).size).toBe(1);
    await page.locator('#sidebar-camera-list-panel').getByText('cam09', { exact: true }).dblclick();
    await expect(page.getByTestId('tile-health')).toHaveCount(9);
    await page.waitForTimeout(600);
    expect(new Set(await sizes(page)).size).toBe(1);

    const drag = async (part: number) => {
      const tile = page.locator('.live-workspace-tile[data-tile-id]').first();
      await tile.hover({ position: { x: 60, y: 60 } });
      const handle = (await tile.locator('.live-workspace-resize-handle.is-se').boundingBox())!;
      const box = (await tile.boundingBox())!;
      const from = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + box.width * part, from.y + box.height * part, { steps: 12 });
      await page.waitForTimeout(400);
      await page.mouse.up();
      await page.waitForTimeout(600);
    };
    await drag(0.9);
    expect(new Set(await sizes(page)).size).toBe(2);
    await drag(-0.5);
    expect(new Set(await sizes(page)).size).toBe(1);
  });
});
