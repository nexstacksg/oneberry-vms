/**
 * Live View tabs: new views, layouts, saving, closing and moving tabs.
 * Cameras and layouts are not real; nothing on the server changes.
 *
 * @tags @ui @liveview
 */

import { test, expect, Page } from '@playwright/test';
import { USERS, login } from '../fixtures/test-fixtures';

const NAMES = ['Gate', 'Lobby', 'Dock', 'Roof'];
const layout = (id: string, name: string, cameras: string[], more = {}) => ({
  id, name, units: 'cells', cellAspect: '16:9', cellSpacing: 'small', cols: 2, rows: 2,
  tiles: cameras.map((camera, i) => ({ id: `t${i}`, camera, x: i % 2, y: Math.floor(i / 2), w: 1, h: 1 })), ...more,
});

async function open(page: Page, stored?: object) {
  const cameras = NAMES.map((name) => ({
    camera_uuid: `uuid-${name}`, name, url: 'rtsp://192.0.2.1/main', enabled: true, streaming_enabled: true, is_deleted: false,
    status: 'Running', width: 1920, height: 1080, fps: 15, codec: 'h264', protocol: 0, priority: 5, availability: 'live',
  }));
  let layouts = [layout('a', 'Entrance', ['Gate', 'Lobby']), layout('b', 'Yard', ['Dock']), layout('c', 'Store', ['Roof'], { locked: true })];
  await page.route(/\/api\/streams(\?.*)?$/, (route) => route.fulfill({ json: route.request().url().includes('status_only') ? [] : cameras }));
  await page.route('**/api/webrtc?*', (route) => route.abort());
  await page.route('**/api/live-layouts', (route) => {
    if (route.request().method() !== 'GET') layouts = route.request().postDataJSON().layouts;
    return route.fulfill({ json: { layouts } });
  });
  await login(page, USERS.admin);
  if (stored) {
    await page.evaluate((data) => localStorage.setItem('lightnvr-live-tabs-v1', JSON.stringify({ user: 'admin', ...data })), stored);
  }
  await page.goto('/index.html', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('a[data-camera-id]')).toHaveCount(NAMES.length, { timeout: 20000 });
  await expect(page.getByTestId('live-view-plain').or(page.getByTestId('new-view'))).toBeVisible();
}

const bar = (page: Page) => page.getByTestId('layout-tabs').getByRole('tab');
/** ">" the open one, "*" unsaved, "~" temporary */
const tabs = (page: Page) => bar(page).evaluateAll((items) => items.map((tab) => [
  tab.getAttribute('aria-selected') === 'true' ? '>' : '', tab.querySelector('.live-layout-tab-name')!.textContent,
  tab.querySelector('.live-layout-tab-draft') ? '*' : '', tab.classList.contains('is-temporary') ? '~' : '',
].join('')));
const see = (page: Page, expected: string[]) => expect.poll(() => tabs(page)).toEqual(expected);
const cameras = (page: Page) => page.locator('.video-cell[data-stream-name]');
const view = (page: Page, which: 'Cameras' | 'Layouts') => page.getByRole('group', { name: 'Show cameras or layouts' }).getByRole('button', { name: which }).click();
const addCamera = async (page: Page, name: string) => { await view(page, 'Cameras'); await page.locator(`a[data-camera-id="${name}"]`).dblclick(); };
const openLayout = async (page: Page, name: string, keep = false) => {
  await view(page, 'Layouts');
  const row = page.locator('.sidebar-layout-title').filter({ hasText: name });
  await (keep ? row.dblclick() : row.click());
};
const plain = async (page: Page) => {
  await expect(page.getByTestId('live-view-plain')).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByTestId('new-view')).toHaveCount(0);
};
async function drag(page: Page, index: number, by: number, drop = true) {
  const box = (await bar(page).nth(index).boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + 15);
  await page.mouse.down();
  await page.mouse.move(box.x + 20 + by, box.y + 15, { steps: 12 });
  if (!drop) await page.keyboard.press('Escape');
  await page.mouse.up();
}

test.describe('Live View tabs @ui @liveview', () => {
  test('no tabs until a layout opens over cameras, which then become New 1', async ({ page }) => {
    await open(page);
    await plain(page);
    await expect(page.getByTestId('new-view-actions')).toHaveCount(0);
    await addCamera(page, 'Gate');
    await addCamera(page, 'Dock');
    await plain(page);
    await expect(page.getByTestId('new-view-clear')).toBeVisible();
    const height = await page.locator('.live-workspace-header').evaluate((item) => item.getBoundingClientRect().height);
    await openLayout(page, 'Entrance');
    await see(page, ['New 1*', '>Entrance~']);
    expect(await page.locator('.live-workspace-header').evaluate((item) => item.getBoundingClientRect().height)).toBe(height);
    await openLayout(page, 'Yard', true);
    await see(page, ['New 1*', '>Yard']);
    await bar(page).first().click();
    await expect(cameras(page).filter({ visible: true })).toHaveCount(2);
    // Survives a reload, with the order
    await page.waitForTimeout(500);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await see(page, ['>New 1*', 'Yard']);
  });

  test('+ opens an empty view, which goes when it is left empty', async ({ page }) => {
    await open(page);
    await openLayout(page, 'Entrance', true);
    await see(page, ['>Entrance']);
    await page.getByTestId('new-view').click();
    await see(page, ['Entrance', '>New 1']);
    await page.getByTestId('new-view').click();
    await see(page, ['Entrance', '>New 1']);
    await bar(page).first().click();
    await see(page, ['>Entrance']);
    await page.getByTestId('new-view').click();
    await addCamera(page, 'Roof');
    await page.getByTestId('new-view').click();
    await see(page, ['Entrance', 'New 1*', '>New 2']);
  });

  test('saving keeps the tab in place, closing asks, and the last one leaves the plain view', async ({ page }) => {
    await open(page);
    await addCamera(page, 'Gate');
    await openLayout(page, 'Yard', true);
    await bar(page).first().click();
    await page.getByTestId('new-view-save').click();
    await page.getByTestId('layout-name-dialog').getByRole('textbox').fill('Night');
    await page.keyboard.press('Enter');
    await see(page, ['>Night', 'Yard']);
    await bar(page).first().getByRole('button').click();
    await see(page, ['>Yard']);
    await page.getByTestId('new-view').click();
    await addCamera(page, 'Roof');
    await bar(page).nth(1).getByRole('button').click();
    await expect(page.getByTestId('close-tab-dialog')).toContainText('New 1');
    await page.getByTestId('close-tab-discard').click();
    await see(page, ['>Yard']);
    await bar(page).first().getByRole('button').click();
    await plain(page);
    await expect(cameras(page).filter({ visible: true })).toHaveCount(0);
  });

  test('a camera opened over a locked layout goes to a new view', async ({ page }) => {
    await open(page);
    await openLayout(page, 'Store', true);
    await addCamera(page, 'Gate');
    await see(page, ['Store', '>New 1*']);
  });

  test('tabs move by dragging and from the menu', async ({ page }) => {
    await open(page);
    for (const name of ['Entrance', 'Yard', 'Store']) await openLayout(page, name, true);
    await see(page, ['Entrance', 'Yard', '>Store']);
    // One that is not open is opened by the drag
    await drag(page, 0, 130);
    await see(page, ['Yard', '>Entrance', 'Store']);
    await drag(page, 1, 30, false);
    await see(page, ['Yard', '>Entrance', 'Store']);
    await drag(page, 2, -500);
    await see(page, ['>Store', 'Yard', 'Entrance']);
    // The outline ends around the tab, and nothing stays shifted
    await page.waitForTimeout(400);
    const offset = await page.evaluate(() => {
      const tab = document.querySelector('.live-layout-tab.is-active')!.getBoundingClientRect();
      const fill = document.querySelector('.live-layout-outline-fill')!.getBoundingClientRect();
      const moved = [...document.querySelectorAll<HTMLElement>('.live-layout-tab')].filter((item) => item.style.transform).length;
      return [Math.abs(fill.left + 8 - tab.left) < 1.5, Math.abs(fill.right - 8 - tab.right) < 1.5, moved];
    });
    expect(offset).toEqual([true, true, 0]);
    await bar(page).first().click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Move left' })).toBeDisabled();
    await page.getByRole('menuitem', { name: 'Move right' }).click();
    await see(page, ['Yard', '>Store', 'Entrance']);
    await page.waitForTimeout(500);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await see(page, ['Yard', '>Store', 'Entrance']);
  });

  test('the main view of the earlier version is taken over', async ({ page }) => {
    const tile = { instanceId: 'x', cameraId: 'Gate', x: 0, y: 0, w: 24, h: 24 };
    await open(page, {
      tabs: [
        { key: 'main', layoutId: '', title: 'Main view', draft: { tiles: [tile], cellAspect: 'auto', cellSpacing: 'medium', autoGrid: true, baseline: '' } },
        { key: 'k', layoutId: 'b', title: '', draft: null },
      ],
      activeKey: 'main',
    });
    await see(page, ['>New 1*', 'Yard']);
    await expect(cameras(page).filter({ visible: true })).toHaveCount(1);
  });
});
