/**
 * Selecting cameras in the Live View sidebar by dragging a box over them.
 * The cameras are not real; nothing on the server changes.
 *
 * @tags @ui @liveview
 */

import { test, expect, Page } from '@playwright/test';
import { USERS, login } from '../fixtures/test-fixtures';

const name = (index: number) => `cam${String(index + 1).padStart(2, '0')}`;

async function open(page: Page, count: number) {
  const cameras = Array.from({ length: count }, (_, i) => ({
    camera_uuid: `uuid-${name(i)}`, name: name(i), url: 'rtsp://192.0.2.1/main', enabled: true, streaming_enabled: true,
    is_deleted: false, status: 'Running', width: 1920, height: 1080, fps: 15, codec: 'h264', protocol: 0, priority: 5, availability: 'live',
  }));
  await page.route(/\/api\/streams(\?.*)?$/, (route) => route.fulfill({
    json: route.request().url().includes('status_only') ? [] : cameras,
  }));
  await page.route('**/api/camera-folders', (route) => route.fulfill({
    json: { folders: [{ id: 'gate', name: 'Gate', cameras: [name(0), name(1)] }] },
  }));
  await page.route('**/api/live-layouts', (route) => route.fulfill({ json: { layouts: [] } }));
  await login(page, USERS.admin);
  await page.goto('/index.html', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('a[data-camera-id]')).toHaveCount(count, { timeout: 20000 });
}

const row = (page: Page, index: number) => page.locator(`a[data-camera-id="${name(index)}"]`);
const selected = (page: Page) => page.locator('a[data-camera-id][aria-selected="true"]')
  .evaluateAll((rows) => rows.map((item) => (item as HTMLElement).dataset.cameraId));
const middle = async (page: Page, index: number) => {
  const box = (await row(page, index).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
/** Empty space below the last camera */
const below = async (page: Page) => {
  const last = (await page.locator('a[data-camera-id]').last().boundingBox())!;
  return { x: last.x + last.width - 20, y: last.y + last.height + 20 };
};

test.describe('Sidebar selection box @ui @liveview', () => {
  test('a box from empty space selects what it touches, and shrinks again', async ({ page }) => {
    await open(page, 6);
    const start = await below(page);
    const box = page.getByTestId('sidebar-selection-box');
    await expect(box).toBeHidden();
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    const third = await middle(page, 2);
    await page.mouse.move(third.x, third.y, { steps: 5 });
    await expect(box).toBeVisible();
    expect(await selected(page)).toEqual([name(2), name(3), name(4), name(5)]);
    // Over the folder's cameras too, then back
    const first = await middle(page, 0);
    await page.mouse.move(first.x, first.y, { steps: 5 });
    expect(await selected(page)).toHaveLength(6);
    const fifth = await middle(page, 4);
    await page.mouse.move(fifth.x, fifth.y, { steps: 5 });
    expect(await selected(page)).toEqual([name(4), name(5)]);
    await page.mouse.up();
    await expect(box).toBeHidden();
    expect(await selected(page)).toEqual([name(4), name(5)]);
    await expect(page.getByTestId('sidebar-selection-bar')).toHaveText('2 cameras selected');

    // Ctrl adds; Shift+click carries on from the box
    await row(page, 0).click({ modifiers: ['Control'] });
    await page.keyboard.down('Control');
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    const sixth = await middle(page, 5);
    await page.mouse.move(sixth.x, sixth.y, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up('Control');
    expect(await selected(page)).toEqual([name(0), name(4), name(5)]);
    await row(page, 3).click({ modifiers: ['Shift'] });
    expect(await selected(page)).toEqual([name(0), name(3), name(4), name(5)]);

    // A plain press on empty space clears
    await page.mouse.click(start.x, start.y);
    expect(await selected(page)).toEqual([]);
  });

  test('rows and folders keep their clicks and drags', async ({ page }) => {
    await open(page, 6);
    const box = page.getByTestId('sidebar-selection-box');
    await page.evaluate(() => window.addEventListener('oneberry:camera-drag', (event: any) => {
      if (event.detail.cameraNames.length) (window as any).dragged = event.detail.cameraNames;
    }));
    // From the blank end of a row, far from the name
    const from = (await row(page, 3).boundingBox())!;
    await page.mouse.move(from.x + from.width - 50, from.y + from.height / 2);
    await page.mouse.down();
    const to = await middle(page, 5);
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await expect(box).toBeHidden();
    await expect.poll(() => page.evaluate(() => (window as any).dragged)).toEqual([name(3)]);
    await page.mouse.up();
    await page.waitForTimeout(100);

    await row(page, 2).click();
    expect(await selected(page)).toEqual([name(2)]);
    const folder = page.locator('.sidebar-camera-folder-toggle');
    await folder.click();
    await expect(folder).toHaveAttribute('aria-expanded', 'false');
  });

  test('a long list scrolls along', async ({ page }) => {
    await open(page, 60);
    const list = page.locator('.sidebar-panel-list');
    await list.evaluate((item) => { item.scrollTop = item.scrollHeight; });
    const start = await below(page);
    const view = (await list.boundingBox())!;
    expect(start.y).toBeLessThan(view.y + view.height);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x, view.y - 30, { steps: 5 });
    await expect.poll(() => list.evaluate((item) => item.scrollTop), { timeout: 8000 }).toBe(0);
    await expect.poll(async () => (await selected(page)).length).toBe(60);
    // Esc ends the box; the mouse no longer selects
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('sidebar-selection-box')).toBeHidden();
    await page.mouse.up();
  });
});
