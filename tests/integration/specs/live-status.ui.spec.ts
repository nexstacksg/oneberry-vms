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
  /** Double-click a camera to expand it; null goes back to all of them */
  async expand(index: number | null) {
    if (index === null) await this.page.keyboard.press('Escape');
    else await this.tile(index).dblclick();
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
        if (peer.source === (window as any).holdSource) {
          await new Promise<void>((resolve) => { (window as any).releaseSource = resolve; });
          if (peer.isClosed) return;
        }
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
  test('a failed event start alerts over healthy video and clears on recovery', async ({ page }) => {
    const wall = new Wall(page, 1);
    wall.rows = () => row(0, { recording_state: 'disabled', recording_armed: true,
      detection_start_failed: true, last_write_at: 0, recording_expected_since: now() });
    await wall.open();
    await expect(wall.health(0)).toHaveAttribute('data-live-state', 'streaming');
    await expect(wall.health(0)).toHaveAttribute('data-problem', 'notRecording');
    wall.rows = () => row(0, { detection_start_failed: false });
    await expect(wall.health(0)).toHaveAttribute('data-recording-state', 'writing', { timeout: 10000 });
    await expect(wall.health(0)).toHaveAttribute('data-problem', '');
  });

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

  for (const count of [1, 9, 25]) {
    test(`the info button mirrors the button bar and lights up, ${count} cameras`, async ({ page }) => {
      const wall = new Wall(page, count);
      await wall.open();
      const tile = wall.tile(0);
      await tile.hover();
      const info = tile.getByTestId('tile-info');
      // The bar slides in
      await expect(tile.locator('.stream-controls')).toHaveCSS('transform', /none|matrix\(1, 0, 0, 1, 0, 0\)/);
      const [cell, left, right] = await Promise.all(
        [tile, info, tile.locator('.stream-controls')].map(async (part) => (await part.boundingBox())!));
      expect(Math.abs((left.x - cell.x) - (cell.x + cell.width - right.x - right.width))).toBeLessThan(1);
      expect(Math.abs((left.y + left.height) - (right.y + right.height))).toBeLessThan(1);
      expect(left.x + left.width).toBeLessThanOrEqual(right.x);
      await expect(info).toHaveCSS('background-image', 'none');
      await info.hover();
      await expect(info).toHaveCSS('background-image', /rgba\(255, 255, 255, 0\.14\)/);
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

  for (const count of [1, 9]) {
    test(`a failed stream says so in the middle of its tile, ${count} cameras`, async ({ page }) => {
      const wall = new Wall(page, count);
      wall.refused = () => true;
      wall.rows = (index) => row(index, { profiles: { main: { status: 'down', last_frame_at: now() - 300, failure: 'interrupted' } } });
      for (const size of [{ width: 1920, height: 1080 }, { width: 700, height: 900 }]) {
        await page.setViewportSize(size);
        if (size.width === 1920) await wall.open();
        const overlay = wall.tile(0).locator('.live-failure');
        await expect(overlay.getByRole('button')).toBeVisible({ timeout: 20000 });
        // Tiles glide to their new size
        await expect(async () => {
          const [tile, cover, message] = await Promise.all([wall.tile(0), overlay, overlay.locator('.error-content')]
            .map(async (part) => (await part.boundingBox())!));
          for (const box of [cover, message]) {
            expect(Math.abs(box.x + box.width / 2 - tile.x - tile.width / 2)).toBeLessThan(2);
            expect(Math.abs(box.y + box.height / 2 - tile.y - tile.height / 2)).toBeLessThan(2);
          }
          // It covers its own tile and no other
          expect(Math.abs(cover.width - tile.width)).toBeLessThan(4);
          expect(Math.abs(cover.height - tile.height)).toBeLessThan(4);
        }).toPass({ timeout: 5000 });
      }
    });
  }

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
    await wall.expand(0);
    await expect.poll(() => wall.sources()).toContain('cam01');
    await page.waitForTimeout(3000);
    expect(await wall.sources()).toHaveLength(16);
    await wall.expand(null);
    await expect.poll(() => wall.sources()).toEqual(names(0, 16, true));
    await expect(wall.tile(5).locator('.live-video[data-shown="true"]')).toHaveCSS('filter', 'none');
    await page.waitForTimeout(3000);
    expect(await wall.sources()).toHaveLength(16);

    await wall.expand(0);
    await expect.poll(() => wall.sources(), { timeout: 8000 }).toEqual(['cam01']);
    // The other cameras still report their health
    await expect(wall.health(5)).toHaveAttribute('data-live-state', 'inactive');
    await expect(wall.health(5)).toHaveAttribute('data-camera-state', 'online');
    await page.evaluate(() => { (window as any).holdSource = 'cam06__low'; });
    await wall.expand(null);
    await expect.poll(() => wall.sources(), { timeout: 10000 }).toEqual(names(0, 16, true));
    const still = wall.tile(5).getByTestId('live-still');
    await expect(still).toBeVisible();
    await expect(still).toHaveCSS('filter', 'grayscale(0.55) brightness(0.8)');
    await page.evaluate(() => (window as any).releaseSource());
    await expect(still).toBeHidden();
    await expect(wall.tile(5).locator('.live-video[data-shown="true"]')).toHaveCSS('filter', 'none');
  });

  test('expand: over the live view only, with its timeline, and back into its place', async ({ page }) => {
    const wall = new Wall(page, 6);
    await wall.open();
    await expect.poll(() => wall.sources(), { timeout: 20000 }).toHaveLength(6);
    const frame = (index: number) => page.locator('.live-tile-frame', { has: wall.tile(index) });
    const box = async (index: number) => (await frame(index).boundingBox())!;
    const settled = () => expect(page.locator('[data-growing]')).toHaveCount(0);
    // The cameras ease in when the page opens
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('.live-workspace-tile')]
      .flatMap((tile) => tile.getAnimations()).length)).toBe(0);
    const before = await box(4);
    const view = (await page.locator('.live-scene-viewport').boundingBox())!;

    await wall.expand(4);
    await settled();
    const big = await box(4);
    // As large as the view allows, in the shape of the picture, and inside it
    expect(Math.min(view.width - big.width, view.height - big.height)).toBeLessThan(10);
    expect(big.width / big.height).toBeCloseTo(before.width / before.height, 1);
    expect(big.y).toBeGreaterThanOrEqual(view.y - 1);
    expect(big.y + big.height).toBeLessThanOrEqual(view.y + view.height + 1);
    expect(await page.evaluate(() => document.fullscreenElement)).toBeNull();
    await expect(wall.tile(0)).toBeHidden();
    await expect(page.getByTestId('live-timeline-camera')).toHaveText('cam05');
    await expect(page.locator('.fullscreen-timeline-overlay')).toHaveCount(0);

    // Up and down go through the cameras; Delete cannot reach one out of sight
    await page.keyboard.press('ArrowUp');
    await expect(wall.tile(1)).toBeVisible();
    await expect(wall.tile(4)).toBeHidden();
    await expect(page.getByTestId('live-timeline-camera')).toHaveText('cam02');
    await page.keyboard.press('ArrowDown');
    await expect(wall.tile(4)).toBeVisible();
    await page.keyboard.press('Delete');
    await page.waitForTimeout(400);

    // Every way back
    await page.getByTestId('show-all-cameras').click();
    await settled();
    await expect(wall.tile(0)).toBeVisible();
    expect(await box(4)).toEqual(before);
    await expect(page.locator('[data-live-tile]')).toHaveCount(6);
    await wall.tile(4).hover();
    await wall.tile(4).locator('.expand-btn').click();
    await expect(wall.tile(0)).toBeHidden();
    await settled();
    await wall.tile(4).hover();
    await wall.tile(4).locator('.expand-btn').click();
    await expect(wall.tile(0)).toBeVisible();
    // Turned around halfway
    await wall.expand(4);
    await page.waitForTimeout(100);
    await wall.expand(null);
    await settled();
    expect(await box(4)).toEqual(before);
    // The layout did not change
    await expect(page.getByTestId('layout-draft-actions')).toHaveCount(0);
  });

  test('expand: leaving the tab reconnects nothing, and a new camera shows all of them', async ({ page }) => {
    const wall = new Wall(page, 6, 1);
    await wall.open();
    await expect.poll(() => wall.sources(), { timeout: 20000 }).toHaveLength(6);
    await wall.expand(0);
    await expect.poll(() => wall.sources(), { timeout: 8000 }).toEqual(['cam01']);
    const count = await page.evaluate(() => (window as any).fakePeers.length);
    await page.getByTestId('new-view').click();
    await page.waitForTimeout(2000);
    // Only the expanded one goes back to its low stream
    const since = await page.evaluate((from) => (window as any).fakePeers.slice(from).map((peer: any) => peer.source), count);
    expect(since.filter((source: string) => source !== 'cam01__low')).toEqual([]);
    await page.getByTestId('layout-tabs').getByRole('tab').filter({ hasText: 'wall' }).click();
    await expect.poll(() => wall.sources(), { timeout: 10000 }).toHaveLength(6);
    await expect(wall.tile(5)).toBeVisible();

    await wall.expand(0);
    await expect(wall.tile(5)).toBeHidden();
    await page.locator('#sidebar-camera-list-panel').getByText('cam07', { exact: true }).dblclick();
    await expect(wall.tile(6)).toBeVisible();
    await expect(wall.tile(5)).toBeVisible();
  });

  test('expand: in the past too, where the others stop playing', async ({ page }) => {
    const wall = new Wall(page, 6);
    await wall.open();
    await page.locator('.live-timeline-track').click({ position: { x: 200, y: 20 } });
    const recordings = page.getByTestId('tile-recording');
    await expect(recordings).toHaveCount(6);
    await recordings.nth(4).dblclick({ position: { x: 60, y: 60 } });
    await expect(recordings.nth(0)).toBeHidden();
    await expect(page.getByTestId('live-timeline-camera')).toHaveText('cam05');
    await expect(recordings).toHaveCount(6);
    await expect(recordings).toHaveCount(1, { timeout: 7000 });
    await page.keyboard.press('Escape');
    await expect(recordings).toHaveCount(6);
  });

  test('expand: on a phone, and back to the same place in the list', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    const wall = new Wall(page, 6);
    await wall.open();
    await wall.tile(4).scrollIntoViewIfNeeded();
    const before = (await wall.tile(4).boundingBox())!;
    await wall.expand(4);
    await expect(page.locator('[data-growing]')).toHaveCount(0);
    const big = (await wall.tile(4).boundingBox())!;
    expect(big.width).toBeGreaterThan(370);
    expect(big.y).toBeGreaterThan(0);
    expect((await page.locator('.live-timeline').boundingBox())!.y).toBeGreaterThanOrEqual(big.y + big.height);
    await page.getByTestId('show-all-cameras').click();
    await expect(page.locator('[data-growing]')).toHaveCount(0);
    expect((await wall.tile(4).boundingBox())!.y).toBeCloseTo(before.y, 0);
  });

  test('another tab: its cameras are let go after 5 s, and come back', async ({ page }) => {
    const wall = new Wall(page, 9);
    await wall.open();
    await expect.poll(() => wall.sources(), { timeout: 20000 }).toHaveLength(9);
    const tabs = page.getByTestId('layout-tabs').getByRole('tab');
    // A quick look at another tab keeps them
    await page.getByTestId('new-view').click();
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
    await wall.expand(0);
    await page.waitForTimeout(24000);
    const seen = await page.evaluate(() => {
      const found = new Set<string>();
      (window as any).seen = found;
      const look = () => document.querySelectorAll('.tile-glow, .live-failure, [data-testid="stream-starting-placeholder"]').forEach((item) => found.add(item.className));
      new MutationObserver(look).observe(document.body, { childList: true, subtree: true });
      return found.size;
    });
    expect(seen).toBe(0);
    await wall.expand(null);
    await expect.poll(() => wall.sources(), { timeout: 10000 }).toEqual(names(0, 16, true));
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => [...(window as any).seen])).toEqual([]);
  });

  test('main cannot be played in focus: the low picture stays and says why', async ({ page }) => {
    const wall = new Wall(page, 16);
    wall.refused = (source) => source === 'cam01';
    await wall.open();
    await expect.poll(() => wall.sources(), { timeout: 20000 }).toHaveLength(16);
    await wall.expand(0);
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

  test('a second account cannot inherit the previous wall after a heartbeat', async ({ page, context }) => {
    const wall = new Wall(page, 1);
    await wall.open();
    await expect(wall.health(0)).toHaveAttribute('data-live-state', 'streaming');
    const list = await context.newPage();
    await list.route(/\/api\/streams(\?.*)?$/, (route) => route.fulfill({
      json: [route.request().url().includes('status_only') ? row(0) : camera(0)],
    }));
    await list.goto('/streams.html', { waitUntil: 'domcontentloaded' });
    const local = list.locator('[data-testid="live-here"]:visible').first();
    await expect(local).toHaveAttribute('data-state', 'streaming');
    await list.route('**/api/auth/verify', (route) => route.fulfill({
      json: { authenticated: true, username: 'second-viewer', id: 99, role: 'admin', auth_enabled: true },
    }));
    await list.reload({ waitUntil: 'domcontentloaded' });
    await expect.poll(() => list.evaluate(() => localStorage.getItem('username'))).toBe('second-viewer');
    await expect(local).toHaveAttribute('data-state', 'inactive');
    await list.waitForTimeout(5500);
    await expect(local).toHaveAttribute('data-state', 'inactive');
  });

  test('64 tiles reconnect with the camera list open in a second window', async ({ page, context }) => {
    test.setTimeout(90000);
    await context.addInitScript(() => {
      const load = ((window as any).load = { messages: 0, bytes: 0, received: 0, timers: new Set<number>() });
      const post = BroadcastChannel.prototype.postMessage;
      BroadcastChannel.prototype.postMessage = function count(message) {
        load.messages += 1;
        load.bytes += JSON.stringify(message).length;
        post.call(this, message);
      };
      const { setInterval: start, clearInterval: stop } = window;
      // What keeps the views of 5 seconds up to date
      (window as any).setInterval = (handler: any, delay: number, ...rest: any[]) => {
        const id = start(handler, delay, ...rest);
        if (delay === 5000) load.timers.add(id as any);
        return id;
      };
      (window as any).clearInterval = (id: any) => { load.timers.delete(id); stop(id); };
    });
    const wall = new Wall(page, 64);
    await wall.open();
    await expect(page.locator('[data-live-state="streaming"]')).toHaveCount(64, { timeout: 40000 });
    const list = await context.newPage();
    await list.route(/\/api\/streams(\?.*)?$/, (route) => route.fulfill({
      json: Array.from({ length: 64 }, (_, i) => (route.request().url().includes('status_only') ? wall.rows(i) : camera(i))),
    }));
    await list.goto('/streams.html', { waitUntil: 'domcontentloaded' });
    await expect(list.locator('[data-testid="live-here"][data-state="streaming"]:visible')).toHaveCount(64, { timeout: 15000 });
    await page.bringToFront();
    const work = async (target: Page) => {
      const session = await target.context().newCDPSession(target);
      await session.send('Performance.enable');
      return async () => (await session.send('Performance.getMetrics')).metrics.find(({ name }) => name === 'ScriptDuration')!.value;
    };
    const [wallWork, listWork] = [await work(page), await work(list)];
    const before = [await wallWork(), await listWork()];
    await page.evaluate(() => {
      Object.assign((window as any).load, { messages: 0, bytes: 0 });
      (window as any).fakePeers.filter((peer: any) => peer.source && !peer.isClosed).forEach((peer: any) => {
        peer.iceConnectionState = 'failed';
        peer.oniceconnectionstatechange?.();
      });
    });
    await page.waitForTimeout(1000);
    await expect(page.locator('[data-live-state="streaming"]')).toHaveCount(64, { timeout: 30000 });
    await page.waitForTimeout(12000);
    const used = [await wallWork(), await listWork()].map((value, i) => Math.round((value - before[i]) * 1000));
    const counts = await page.evaluate(() => { const { messages, bytes, timers } = (window as any).load; return { messages, kB: Math.round(bytes / 1024), timers: timers.size }; });
    const listTimers = await list.evaluate(() => (window as any).load.timers.size);
    console.log(`64-tile reconnect: ${JSON.stringify({ ...counts, wallScriptMs: used[0], listScriptMs: used[1], listTimers })}`);
    await expect(list.locator('[data-testid="live-here"][data-state="streaming"]:visible')).toHaveCount(64);
    // At most a few messages a second, and one clock for all cameras
    expect(counts.messages).toBeLessThan(80);
    // Each tile also measures its own connection every 5 seconds
    expect(counts.timers).toBeLessThan(64 + 10);
    expect(listTimers).toBeLessThan(10);
  });

  const sizes = (page: Page) => page.locator('.live-workspace-tile[data-tile-id]').evaluateAll((tiles) => (
    tiles.map((tile) => { const { width, height } = tile.getBoundingClientRect(); return `${Math.round(width / 4)}x${Math.round(height / 4)}`; })
  ));

  test('a camera that plays is offline nowhere, and one that does not is offline everywhere', async ({ page }) => {
    const wall = new Wall(page, 2);
    const lost = { main: { status: 'down', last_frame_at: now() - 300, failure: 'interrupted' } };
    // The server's answer is behind: it still calls both cameras lost
    wall.rows = (index) => row(index, { status: 'Error', profiles: lost });
    wall.refused = (source) => source.startsWith('cam02');
    await wall.open();
    const dot = (name: string) => page.locator(`[data-camera-id="${name}"] .sidebar-camera-status`);
    const icon = (name: string) => page.locator(`[data-camera-id="${name}"]`).getByTestId('camera-problem');
    await expect(wall.health(0)).toHaveAttribute('data-live-state', 'streaming');
    await expect(wall.health(0)).toHaveAttribute('data-camera-state', 'online');
    await expect(dot('cam01')).toHaveClass(/is-online/);
    await expect(icon('cam01')).toHaveCount(0);
    await expect(wall.health(1)).toHaveAttribute('data-camera-state', 'offline');
    await expect(dot('cam02')).toHaveClass(/is-offline/);
    await expect(icon('cam02')).toHaveAttribute('data-problem', 'offline');
    // Both change in the same moment when the camera comes back
    wall.refused = () => false;
    await wall.tile(1).getByRole('button', { name: 'Retry' }).click();
    await expect(wall.health(1)).toHaveAttribute('data-live-state', 'streaming', { timeout: 10000 });
    await expect(dot('cam02')).toHaveClass(/is-online/, { timeout: 300 });
    await expect(icon('cam02')).toHaveCount(0, { timeout: 300 });
  });

  test('tile, table and card say the same about recording', async ({ page }) => {
    const wall = new Wall(page, 5);
    const at = now();
    const cases: [Row, string, string, string][] = [
      // What the server says, the state, the tone and the words
      [{ recording_state: 'waiting', last_write_at: 0, recording_expected_since: at - 90 }, 'stalled', 'danger', 'Not saving footage'],
      [{ recording_state: 'recording', last_write_at: at - 1000, recording_expected_since: at - 5000 }, 'stalled', 'danger', 'Not saving footage'],
      [{ recording_state: 'recording' }, 'writing', 'success', 'Recording'],
      [{ recording_state: 'disabled', recording_armed: true, last_write_at: 0 }, 'armed', 'info', 'Armed, waiting for an event'],
      [{ recording_state: 'waiting', last_write_at: at - 90000, recording_expected_since: at + 60 }, 'stalled', 'warning', 'Waiting for video'],
    ];
    let changes = cases.map(([change]) => change);
    wall.rows = (index) => row(index, changes[index]);
    await wall.open();
    for (let i = 0; i < 5; i += 1) await expect(wall.health(i)).toHaveAttribute('data-recording-state', cases[i][1]);
    await expect(page.locator('.tile-glow.is-danger')).toHaveCount(2);
    const agree = async (place: ReturnType<Page['locator']>, [, state, tone, words]: typeof cases[0], timeout = 5000) => {
      const badge = place.getByTestId('recording-state').first().locator('.badge');
      await expect(badge).toHaveClass(new RegExp(`badge-${tone}`), { timeout });
      await expect(badge).toHaveText(words);
      await expect(place.getByTestId('last-recording')).toHaveAttribute('data-state', state);
      const last = place.getByTestId('last-recording');
      if (tone === 'danger') await expect(last).toContainText('Not saving footage');
      else await expect(last).not.toContainText('Not saving footage');
    };
    for (const width of [1920, 900]) {
      await page.setViewportSize({ width, height: 1080 });
      await page.goto('/streams.html', { waitUntil: 'domcontentloaded' });
      for (let i = 0; i < 5; i += 1) {
        const place = page.locator('#streams-page tr:visible, #streams-page article:visible').filter({ hasText: camera(i).name }).first();
        await agree(place, cases[i]);
      }
    }
    // The first write clears the failure
    changes = cases.map(() => ({ recording_state: 'recording' }));
    const first = page.locator('#streams-page tr:visible, #streams-page article:visible').filter({ hasText: 'cam01' }).first();
    await agree(first, cases[2], 12000);
  });

  test('the camera list stops claiming anything when the server no longer answers', async ({ page }) => {
    const wall = new Wall(page, 2);
    await wall.open();
    await page.goto('/streams.html', { waitUntil: 'domcontentloaded' });
    const first = page.locator('#streams-page tr:visible, #streams-page article:visible').filter({ hasText: 'cam01' }).first();
    await expect(first.getByTestId('recording-state').locator('.badge')).toHaveText('Recording');
    await page.route('**/api/streams?status_only=true', (route) => route.abort());
    await expect(first.getByTestId('recording-state').locator('.badge')).toHaveText('Unknown', { timeout: 25000 });
    await expect(first.getByTestId('last-recording')).toHaveAttribute('data-state', 'unknown');
    await expect(first.getByTestId('last-recording')).not.toContainText('ago');
    await expect(first).not.toContainText('Running');
    await page.unroute('**/api/streams?status_only=true');
    await expect(first.getByTestId('recording-state').locator('.badge')).toHaveText('Recording', { timeout: 12000 });
    await expect(first).toContainText('Running');
  });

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
