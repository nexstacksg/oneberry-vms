/**
 * HLS live view: whether the picture moves, who reconnects, and what other
 * pages of this browser are told.
 *
 * The server is a stand-in that serves a sliding playlist of a clip made with
 * ffmpeg, so a test can freeze the video while every request still succeeds
 * (media loss) or refuse the requests (relay failure).
 *
 * @tags @ui @liveview
 */

import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { test, expect, Page } from '@playwright/test';
import { USERS, login } from '../fixtures/test-fixtures';

const SEGMENTS = 90; // of one second
const NAME = 'cam01';
let folder = '';

const now = () => Math.floor(Date.now() / 1000);
const camera = {
  camera_uuid: 'uuid-cam01', name: NAME, url: 'rtsp://192.0.2.1/main', enabled: true, streaming_enabled: true, is_deleted: false,
  status: 'Running', width: 320, height: 180, fps: 10, codec: 'h264', protocol: 0, priority: 5, record: true, availability: 'live',
};

class HlsServer {
  frozenAt = 0; // the playlist stands still since then
  isRefused = false;
  playlists = 0;
  manifests: number[] = [];
  startedAt = Date.now() - 5000;
  constructor(readonly page: Page, readonly mode: 'native' | 'go2rtc') {}

  playlist() {
    const last = Math.min(SEGMENTS - 1, Math.floor(((this.frozenAt || Date.now()) - this.startedAt) / 1000));
    const first = Math.max(0, last - 4);
    const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:1', `#EXT-X-MEDIA-SEQUENCE:${first}`];
    for (let i = first; i <= last; i += 1) lines.push('#EXTINF:1.0,', `seg${i}.ts`);
    return `${lines.join('\n')}\n`;
  }

  freeze() { this.frozenAt = Date.now(); }
  resume() {
    this.startedAt += Date.now() - this.frozenAt;
    this.frozenAt = 0;
  }

  async open() {
    const { page } = this;
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Cache-Control': 'no-store' };
    const layout = {
      id: 'wall', name: 'wall', units: 'cells', cellAspect: '16:9', cellSpacing: 'none', cols: 1, rows: 1,
      tiles: [{ id: 't0', camera: NAME, x: 0, y: 0, w: 1, h: 1 }],
    };
    const context = page.context();
    await context.route(/\/api\/streams(\?.*)?$/, (route) => route.fulfill({
      headers,
      json: route.request().url().includes('status_only') ? [{
        camera_uuid: camera.camera_uuid, status: 'Running', server_time: now(), recording_state: 'recording', last_write_at: now() - 1,
        recording_armed: false, profiles: { main: { status: 'up', last_frame_at: now(), current_fps: 10 } },
      }] : [camera],
    }));
    await context.route('**/api/live-layouts', (route) => route.fulfill({ json: { layouts: [layout] } }));
    await context.route('**/api/settings', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      return route.fulfill({ response, json: { ...(await response.json()), go2rtc_enabled: true, go2rtc_force_native_hls: this.mode === 'native' } });
    });
    await context.route(/\/(hls\/cam01\/index|api\/stream)\.m3u8/, (route) => {
      this.playlists += 1;
      if (this.isRefused) return route.fulfill({ status: 503, headers, body: 'restarting' });
      return route.fulfill({ headers: { ...headers, 'Content-Type': 'application/vnd.apple.mpegurl' }, body: this.playlist() });
    });
    await context.route(/\/seg\d+\.ts/, (route) => {
      if (this.isRefused) return route.fulfill({ status: 503, headers, body: 'restarting' });
      const [file] = route.request().url().match(/seg\d+\.ts/)!;
      return route.fulfill({ headers: { ...headers, 'Content-Type': 'video/mp2t' }, body: readFileSync(join(folder, file)) });
    });
    await login(page, USERS.admin);
    await page.goto('/hls.html?layout=wall', { waitUntil: 'domcontentloaded' });
  }

  get health() { return this.page.getByTestId('tile-health').first(); }
  /** Seconds of video shown, to see whether a new player started */
  position() { return this.page.locator('.video-cell video').first().evaluate((video: HTMLVideoElement) => video.currentTime); }
}

test.describe('HLS live view @ui @liveview', () => {
  test.beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), 'live-hls-'));
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc=size=320x180:rate=10:duration=${SEGMENTS}`,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '10', '-keyint_min', '10', '-sc_threshold', '0',
      '-f', 'hls', '-hls_time', '1', '-hls_list_size', '0', '-hls_segment_filename', join(folder, 'seg%d.ts'), join(folder, 'index.m3u8')]);
  });
  test.afterAll(() => rmSync(folder, { recursive: true, force: true }));

  test('a picture that stops without an error is noticed and comes back by itself', async ({ page }) => {
    const server = new HlsServer(page, 'native');
    await server.open();
    await expect(server.health).toHaveAttribute('data-live-state', 'streaming', { timeout: 15000 });
    let players = 0;
    page.on('console', (message) => { if (message.text().includes('Initializing HLS player')) players += 1; });
    server.freeze();
    await expect(server.health).toHaveAttribute('data-live-state', 'stalled', { timeout: 15000 });
    // One new player at a time, not one per second
    await expect.poll(() => players, { timeout: 20000 }).toBe(1);
    await expect(server.health).not.toHaveAttribute('data-live-state', 'streaming');
    server.resume();
    await expect(server.health).toHaveAttribute('data-live-state', 'streaming', { timeout: 25000 });
    await page.waitForTimeout(2500);
    await expect(server.health).toHaveAttribute('data-live-state', 'streaming');
    expect(players).toBeLessThanOrEqual(3);
  });

  test('after the relay was away for long, the picture comes back without a click', async ({ page }) => {
    const server = new HlsServer(page, 'go2rtc');
    await server.open();
    await expect(server.health).toHaveAttribute('data-live-state', 'streaming', { timeout: 15000 });
    server.isRefused = true;
    await expect(server.health).toHaveAttribute('data-live-state', 'unavailable', { timeout: 35000 });
    await expect(page.locator('.video-cell .error-indicator')).toBeVisible();
    server.isRefused = false;
    await expect(server.health).toHaveAttribute('data-live-state', 'streaming', { timeout: 15000 });
    await expect(page.locator('.video-cell .error-indicator')).toHaveCount(0);
  });

  test('the camera list in another window knows about it until the view closes', async ({ page }) => {
    const server = new HlsServer(page, 'native');
    await server.open();
    await expect(server.health).toHaveAttribute('data-live-state', 'streaming', { timeout: 15000 });
    const list = await page.context().newPage();
    await list.goto('/streams.html', { waitUntil: 'domcontentloaded' });
    const here = list.locator('[data-testid="live-here"]:visible').first();
    await expect(here).toHaveAttribute('data-state', 'streaming', { timeout: 10000 });
    await page.goto('/streams.html', { waitUntil: 'domcontentloaded' });
    await expect(here).toHaveAttribute('data-state', 'inactive', { timeout: 20000 });
  });
});
