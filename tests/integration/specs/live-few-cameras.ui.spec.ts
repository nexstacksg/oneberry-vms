/**
 * Live View: looking at a few cameras of a layout together.
 * Cameras and layouts are not real; nothing on the server changes.
 *
 * @tags @ui @liveview
 */

import { test, expect, Page } from '@playwright/test';
import { USERS, login } from '../fixtures/test-fixtures';

const WALL = ['Gate', 'Lobby', 'Dock', 'Roof'];
const NAMES = [...WALL, 'Shed'];

async function open(page: Page, more = {}) {
  const saves: unknown[] = [];
  const layout = {
    id: 'a', name: 'Entrance', units: 'cells', cellAspect: '16:9', cellSpacing: 'small', cols: 2, rows: 2,
    tiles: WALL.map((camera, i) => ({ id: `t${i}`, camera, x: i % 2, y: Math.floor(i / 2), w: 1, h: 1 })), ...more,
  };
  const cameras = NAMES.map((name) => ({
    camera_uuid: `uuid-${name}`, name, url: 'rtsp://192.0.2.1/main', enabled: true, streaming_enabled: true, is_deleted: false,
    status: 'Running', width: 1920, height: 1080, fps: 15, codec: 'h264', protocol: 0, priority: 5, availability: 'live',
  }));
  await page.route(/\/api\/streams(\?.*)?$/, (route) => route.fulfill({ json: route.request().url().includes('status_only') ? [] : cameras }));
  await page.route('**/api/camera-folders', (route) => route.fulfill({ json: { folders: [] } }));
  await page.route('**/api/webrtc?*', (route) => route.abort());
  await page.route('**/api/live-layouts', (route) => {
    if (route.request().method() !== 'GET') saves.push(route.request().postDataJSON());
    return route.fulfill({ json: { layouts: [layout] } });
  });
  await login(page, USERS.admin);
  await page.goto('/index.html', { waitUntil: 'domcontentloaded' });
  await page.getByRole('group', { name: 'Show cameras or layouts' }).getByRole('button', { name: 'Layouts' }).click();
  await page.locator('.sidebar-layout-title').filter({ hasText: 'Entrance' }).dblclick();
  await page.getByRole('group', { name: 'Show cameras or layouts' }).getByRole('button', { name: 'Cameras' }).click();
  await see(page, WALL);
  return saves;
}

/** The cameras in sight, and that the list says the same */
async function see(page: Page, names: string[], waiting: string[] = []) {
  const list = (state: string) => page.locator(`.sidebar-camera-on-screen.is-${state}`)
    .evaluateAll((icons) => icons.map((icon) => icon.closest<HTMLElement>('[data-camera-id]')!.dataset.cameraId).sort());
  await expect.poll(() => page.locator('.video-cell[data-stream-name]').evaluateAll((cells) => cells
    .filter((cell) => cell.checkVisibility({ visibilityProperty: true })).map((cell) => (cell as HTMLElement).dataset.streamName).sort())).toEqual([...names].sort());
  await expect.poll(() => list('now')).toEqual([...names].sort());
  await expect.poll(() => list('waiting')).toEqual([...waiting].sort());
}
const row = (page: Page, name: string) => page.locator(`a[data-camera-id="${name}"]`);
const tile = (page: Page, name: string) => page.locator('.live-workspace-tile[data-tile-id]').filter({ has: page.locator(`.video-cell[data-stream-name="${name}"]`) });
const crumbs = (page: Page) => page.locator('.live-layout-crumb');
async function showOnly(page: Page, names: string[]) {
  for (const [i, name] of names.entries()) await row(page, name).click({ modifiers: i ? ['Control'] : [] });
  await page.getByTestId('show-selected-cameras').click();
}

test.describe('A few cameras @ui @liveview', () => {
  test('Esc goes back one step at a time, and the layout is as it was', async ({ page }) => {
    const saves = await open(page);
    await showOnly(page, ['Gate', 'Dock']);
    await see(page, ['Gate', 'Dock'], ['Lobby', 'Roof']);
    await expect(crumbs(page)).toHaveText(['2 cameras']);
    await expect(page.getByTestId('display-menu-button')).toHaveCount(0);

    await tile(page, 'Gate').dblclick({ position: { x: 150, y: 60 } });
    await see(page, ['Gate'], ['Lobby', 'Dock', 'Roof']);
    await expect(crumbs(page)).toHaveText(['2 cameras', 'Gate']);
    await page.keyboard.press('Escape');
    await see(page, ['Gate', 'Dock'], ['Lobby', 'Roof']);
    await page.keyboard.press('Escape');
    await see(page, WALL);
    await expect(crumbs(page)).toHaveCount(0);

    // The x in the corner of the large view only leaves it, also when clicked twice
    await tile(page, 'Lobby').dblclick({ position: { x: 150, y: 60 } });
    await see(page, ['Lobby'], ['Gate', 'Dock', 'Roof']);
    await tile(page, 'Lobby').hover();
    await page.getByTestId('close-expanded').dblclick();
    await see(page, WALL);
    await expect(page.locator('.live-layout-tab-draft')).toHaveCount(0);
    await showOnly(page, ['Gate', 'Dock']);
    await see(page, ['Gate', 'Dock'], ['Lobby', 'Roof']);
    await page.keyboard.press('Escape');
    await see(page, WALL);

    // Still selected, so Enter shows them again
    await expect(page.getByTestId('show-selected-cameras')).toHaveText('Show 2 cameras');
    await page.keyboard.press('Enter');
    await see(page, ['Gate', 'Dock'], ['Lobby', 'Roof']);
    expect(saves).toEqual([]);
  });

  test('others join and leave without changing a locked layout', async ({ page }) => {
    const saves = await open(page, { locked: true });
    await row(page, 'Shed').click({ button: 'right' });
    await expect(page.getByTestId('camera-menu-add')).toBeDisabled();
    await expect(page.getByTestId('camera-menu-show-only')).toBeDisabled();
    await page.keyboard.press('Escape');

    await showOnly(page, ['Gate', 'Dock']);
    await row(page, 'Shed').click({ button: 'right' });
    await page.getByTestId('camera-menu-add').click();
    await see(page, ['Gate', 'Dock', 'Shed'], ['Lobby', 'Roof']);
    await tile(page, 'Gate').click({ position: { x: 60, y: 60 } });
    await page.keyboard.press('Delete');
    await see(page, ['Dock', 'Shed'], ['Gate', 'Lobby', 'Roof']);

    await page.getByTestId('show-all-cameras').click();
    await see(page, WALL);
    await expect(page.locator('.live-layout-tab-draft')).toHaveCount(0);
    expect(saves).toEqual([]);
  });

  test('they can be moved and resized; removing the last one shows the layout as it was', async ({ page }) => {
    const saves = await open(page, { locked: true });
    const box = async (name: string) => (await tile(page, name).boundingBox())!;
    const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 12 });
      await page.waitForTimeout(500);
      await page.mouse.up();
      await page.waitForTimeout(400);
    };
    const middle = ({ x, y, width, height }: { x: number; y: number; width: number; height: number }) => ({ x: x + width / 2, y: y + height / 2 });
    await page.waitForTimeout(600); // the cameras have come in
    const wall = await Promise.all(WALL.map(box));

    await showOnly(page, ['Gate', 'Lobby', 'Dock']);
    await see(page, ['Gate', 'Lobby', 'Dock'], ['Roof']);
    await page.waitForTimeout(400);
    const [gate, dock] = [await box('Gate'), await box('Dock')];
    // Dock stands in the middle below; they change places
    await drag(middle(gate), middle(dock));
    expect((await box('Gate')).x).toBeCloseTo(dock.x, 0);
    expect((await box('Dock')).x).toBeCloseTo(gate.x, 0);

    const before = await box('Lobby');
    await tile(page, 'Lobby').hover();
    const corner = middle((await tile(page, 'Lobby').locator('.live-workspace-resize-handle.is-se').boundingBox())!);
    await drag(corner, { x: corner.x + before.width, y: corner.y + before.height });
    const ratio = async () => (await box('Lobby')).width / (await box('Dock')).width;
    expect(await ratio()).toBeGreaterThan(1.8);

    // What the user arranged stays when another one joins
    await row(page, 'Shed').dblclick();
    await see(page, ['Gate', 'Lobby', 'Dock', 'Shed'], ['Roof']);
    await page.waitForTimeout(400);
    expect(await ratio()).toBeGreaterThan(1.8);

    for (const name of ['Shed', 'Lobby', 'Dock']) {
      await tile(page, name).hover();
      await tile(page, name).locator('.live-workspace-tile-close').click();
    }
    await see(page, ['Gate'], ['Lobby', 'Dock', 'Roof']);
    await tile(page, 'Gate').hover();
    await tile(page, 'Gate').locator('.live-workspace-tile-close').click();
    await see(page, WALL);
    await expect.poll(() => Promise.all(WALL.map(box))).toEqual(wall);

    await showOnly(page, ['Gate', 'Dock']);
    await see(page, ['Gate', 'Dock'], ['Lobby', 'Roof']);
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Delete');
    await see(page, WALL);
    expect(saves).toEqual([]);
  });
});
