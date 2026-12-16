import { expect, test } from '@playwright/test';
import { USERS, getAuthHeader } from '../fixtures/test-fixtures';

test('main reader keeps advancing without recording @go2rtc', async ({ request }) => {
  const headers = { Authorization: getAuthHeader(USERS.admin) };
  const main = async () => {
    const response = await request.get('/api/health', { headers });
    const { streams_detail } = await response.json();
    return streams_detail.find((s: { name: string }) => s.name === 'test_pattern').profiles.main;
  };
  await expect.poll(async () => (await main()).current_fps, { timeout: 35000 }).toBeGreaterThan(0);
  const first = await main();
  expect(first.video_bitrate_bps).toBeGreaterThan(0);
  expect(first.subscribers).toBe(0);
  await expect.poll(async () => (await main()).video_packets, { timeout: 12000 }).toBeGreaterThan(first.video_packets);
  expect((await main()).generation).toBe(first.generation);
});
