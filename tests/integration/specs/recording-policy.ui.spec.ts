import { test, expect } from '@playwright/test';
import { login, USERS, getAuthHeader } from '../fixtures/test-fixtures';
import { StreamsPage } from '../pages/StreamsPage';

test('manual addition defaults off and preserves a disabled custom schedule @ui', async ({ page, request }) => {
  const streams = new StreamsPage(page);
  const name = 'Schedule' + Date.now();
  const path = '/api/streams/' + name;
  const headers = { Authorization: getAuthHeader(USERS.admin) };
  const read = async () => {
    const response = await request.get(path, { headers });
    expect(response.ok()).toBeTruthy();
    return response.json();
  };

  await page.addInitScript(() => localStorage.setItem('lightnvr-stream-availability', 'all'));
  await login(page);
  await streams.goto();
  try {
    await streams.addStream({ name, url: process.env.POLICY_CAMERA_URL || 'rtsp://127.0.0.1:1/' + name });
    expect((await read()).record).toBe(false);
    await page.getByRole('row').filter({ hasText: name }).getByRole('button', { name: 'Edit', exact: true }).click();
    await streams.addStreamModal.getByText('Recording', { exact: true }).first().click();
    const selected = page.locator('[role=gridcell][aria-selected=true]');
    for (const [key, count] of Object.entries({
      continuous: 168, business: 50, weekdays: 120, weekends: 48, overnight: 70,
    })) {
      for (let click = 0; click < 2; click++) {
        await page.locator('[data-preset="' + key + '"]').click();
        await expect(selected).toHaveCount(count);
      }
    }
    for (const index of [167, 0, 5, 20]) {
      await expect(page.locator('[data-hour-index="' + index + '"]')).toHaveAttribute('aria-selected', 'true');
    }
    await page.locator('[data-hour-index="0"]').click();
    await expect(selected).toHaveCount(69);
    await expect(page.getByTestId('schedule-custom')).toBeVisible();
    await page.locator('#stream-save-btn').click();
    await expect(streams.addStreamModal).toBeHidden();
    await expect.poll(async () => {
      const camera = await read();
      return [camera.record, camera.record_on_schedule, camera.recording_schedule?.filter(Boolean).length];
    }).toEqual([false, true, 69]);
  } finally {
    await request.delete(path + '?permanent=true', { headers });
  }
});

test('cloning a recording camera starts with recording off @ui', async ({ page, request }) => {
  const name = 'CloneSource' + Date.now();
  const headers = { Authorization: getAuthHeader(USERS.admin) };
  const path = '/api/streams/' + name;
  const created = await request.post('/api/streams', {
    headers,
    data: { name, url: 'rtsp://127.0.0.1:1/' + name, enabled: false, record: true },
  });
  expect(created.ok()).toBeTruthy();
  try {
    await page.addInitScript(() => localStorage.setItem('lightnvr-stream-availability', 'all'));
    await login(page);
    await new StreamsPage(page).goto();
    const row = page.getByRole('row').filter({ hasText: name });
    await row.getByRole('button', { name: 'Clone Camera' }).click();
    await page.locator('#stream-modal').getByText('Recording', { exact: true }).first().click();
    await expect(page.locator('#stream-record')).not.toBeChecked();
    expect((await (await request.get(path, { headers })).json()).record).toBe(true);
  } finally {
    await request.delete(path + '?permanent=true', { headers });
  }
});
