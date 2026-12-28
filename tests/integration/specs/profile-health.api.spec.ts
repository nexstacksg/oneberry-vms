import { expect, test } from '@playwright/test';
import { USERS, getAuthHeader } from '../fixtures/test-fixtures';

test('reader history follows the authorized inventory @api', async ({ request }) => {
  const headers = { Authorization: getAuthHeader(USERS.admin) };
  const response = await request.get('/api/health?sparklines=true&history_only=true', { headers });
  expect(response.ok()).toBeTruthy();
  const { streams_detail } = await response.json();
  const camera = streams_detail.find((item: { name: string }) => item.name === 'test_pattern');
  expect(camera.profiles.main.source).toBe('reader');
  expect(camera.profiles.secondary).toBeUndefined();
  expect(camera.profiles.main.sparkline_fps).toEqual(camera.sparkline_fps);
  expect(camera.profiles.main.sparkline_bitrate).toEqual(camera.sparkline_bitrate);
  expect(camera.profiles.main.subscribers).toBe(0);
  const status = await request.get('/api/streams?status_only=true', { headers });
  expect(status.ok()).toBeTruthy();
  const rows = await status.json();
  const row = rows.find((s: { camera_uuid: string }) => s.camera_uuid === camera.camera_uuid);
  // What the status signals of the live view and the camera list are made of
  for (const key of ['camera_uuid', 'profiles', 'status', 'server_time', 'recording_armed', 'recording_expected_since']) expect(row).toHaveProperty(key);
  // Nothing about the camera itself
  for (const key of ['url', 'name', 'secondary_url', 'onvif_username']) expect(row).not.toHaveProperty(key);
  expect(row.profiles.main).toHaveProperty('last_frame_at');
  expect(row.profiles.main.source).toBe('reader');
  expect(row.profiles.main.sparkline_fps).toBeUndefined();
  const anonymous = await request.get('/api/health?sparklines=true&history_only=true');
  expect((await anonymous.json()).streams_detail).toEqual([]);
});
