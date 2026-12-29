import { test, expect } from '@playwright/test';
import { USERS, login } from '../fixtures/test-fixtures';

test('separates stale secondary metadata and missing samples from zero @ui', async ({ page }) => {
  await login(page, USERS.admin);
  const profiles = {
    main: { status: 'up', width: 1920, height: 1080, expected_fps: 25, codec: 'h264',
      current_fps: 0, video_bitrate_bps: 0, sparkline_fps: [25, null, 0] },
    secondary: { status: 'down', width: 640, height: 360, expected_fps: 10, codec: 'hevc',
      current_fps: null, video_bitrate_bps: null, stale: true, observed_at: 1700000000 },
  };
  const stream = { camera_uuid: 'fixture', name: 'Profile fixture', status: 'Degraded', enabled: true, streaming_enabled: true, profiles };
  let fullReads = 0;
  let polls = 0;
  let recovered = false;
  await page.route('**/api/streams', route => {
    fullReads++;
    return route.fulfill({ json: { streams: [stream] } });
  });
  await page.route('**/api/streams?status_only=true', route => {
    polls++;
    return route.fulfill({ json: [{
      camera_uuid: stream.camera_uuid, status: recovered ? 'Running' : 'Degraded',
      profiles: recovered ? { ...profiles, secondary: { ...profiles.secondary, status: 'up', stale: false } } : profiles,
    }] });
  });
  await page.route('**/api/health?sparklines=true', route => route.fulfill({ json: {
    status: 'degraded', streams: { total: 1, up: 0, down: 0, degraded: 1 },
    streams_detail: [{ ...stream, status: 'degraded', recording_stalled: true }],
  } }));
  await page.goto('/streams.html');
  await expect(page.locator('[data-profile-metadata]:visible').first()).toContainText('Last known');
  // Opening the page may read the list twice (prefetch and mount); status answers never do
  const loaded = fullReads;
  recovered = true;
  const seen = polls;
  await expect.poll(() => polls, { timeout: 16000 }).toBeGreaterThan(seen);
  await expect(page.locator('[data-profile-metadata]:visible').first()).not.toContainText('Last known');
  await expect(page.getByText('Profile fixture', { exact: true }).first()).toBeVisible();
  expect(fullReads).toBe(loaded);
  await page.locator('#health-tab').click();
  const panel = page.locator('#health-panel');
  await expect(panel).toContainText('0.0 / 25');
  await expect(panel).toContainText('— / 10');
  await expect(panel).toContainText('No recent segments');
});

test('health tab: search, filters with counts and worst first @ui', async ({ page }) => {
  await login(page, USERS.admin);
  const cameras = [
    ['Alpha', 'up', false], ['Bravo', 'up', true], ['Charlie', 'degraded', false], ['Delta', 'down', false],
  ].map(([name, status, stalled], i) => ({
    camera_uuid: `uuid-${i}`, name, status, url: `rtsp://192.0.2.${i + 1}/main`, tags: i === 0 ? 'yard' : '',
    enabled: true, streaming_enabled: true, recording_stalled: stalled, profiles: { main: { status } },
  }));
  await page.route(/\/api\/streams(\?.*)?$/, route => route.fulfill({ json: cameras }));
  await page.route('**/api/health?sparklines=true', route => route.fulfill({ json: {
    status: 'degraded', streams: { total: 4, up: 2, down: 1, degraded: 1 },
    // As the server sends it: without address or tags
    streams_detail: cameras.map(({ url: _url, tags: _tags, ...rest }) => rest),
  } }));
  await page.goto('/streams.html');
  await expect(page.locator('#streams-panel #add-stream-btn')).toBeVisible();
  await page.locator('#health-tab').click();
  await expect(page.locator('#add-stream-btn')).toHaveCount(0);
  const names = page.locator('#health-panel h3');
  await expect(names).toHaveText(['Delta', 'Bravo', 'Charlie', 'Alpha']);
  await page.getByLabel('Sort by').selectOption('name');
  await expect(names).toHaveText(['Alpha', 'Bravo', 'Charlie', 'Delta']);
  await page.getByRole('button', { name: 'Problems 3' }).click();
  await expect(names).toHaveText(['Bravo', 'Charlie', 'Delta']);
  await page.getByRole('button', { name: 'Not saving footage 1' }).click();
  await expect(names).toHaveText(['Bravo']);
  // Found by tag and by address; the counts follow the search
  await page.getByTestId('health-search').fill('yard');
  await expect(page.getByTestId('health-no-match')).toBeVisible();
  await page.getByTestId('health-search').fill('192.0.2.4');
  await page.getByRole('button', { name: 'All 1' }).click();
  await expect(names).toHaveText(['Delta']);
});
