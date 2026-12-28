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
