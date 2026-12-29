/**
 * Add Camera: scan results grouped by what to do next. The scan and the
 * cameras are simulated; nothing is probed or created.
 *
 * @tags @ui @streams
 */
import { test, expect, Page } from '@playwright/test';
import { USERS, login } from '../fixtures/test-fixtures';

type Device = Record<string, any>;

const device = (n: number, authStatus: string, message = ''): Device => ({
  ip: `192.168.1.${n}`, protocol: 'rtsp', brand: 'Unknown', model: 'Unknown', rtspPort: 554,
  authStatus, message, alreadyAdded: false, streamUrl: authStatus === 'ready' ? `rtsp://192.168.1.${n}:554/live` : '',
});

async function openScan(page: Page, devices: Device[], answers: (ip: string, password: string) => Device, refuse = '') {
  let scanned = false;
  const calls = { logins: [] as any[], tested: [] as string[], created: [] as any[] };
  await login(page, USERS.admin);
  await page.route('**/api/discovery/networks', (route) => route.fulfill({ json: { networks: [
    { source: 'interface', interface: 'eth0', scannable: true, network: '192.168.1.0/24', scanCidr: '192.168.1.0/24', hostCount: 254 },
  ] } }));
  await page.route('**/api/discovery/subnet-scan', (route) => {
    if (route.request().method() === 'POST') scanned = true;
    return route.fulfill({ json: { scanId: scanned ? 1 : 0, running: false, completed: scanned, phase: 'done', devices: scanned ? devices : [] } });
  });
  await page.route('**/api/discovery/subnet-scan/authenticate', (route) => {
    const body = route.request().postDataJSON();
    calls.logins.push(body);
    return route.fulfill({ json: answers(body.ip, body.password) });
  });
  await page.route('**/api/streams/test', (route) => {
    calls.tested.push(route.request().postDataJSON().url);
    return route.fulfill({ json: { success: true, info: { width: 640, height: 360 } } });
  });
  await page.route('**/api/streams', (route) => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: [] });
    const body = route.request().postDataJSON();
    if (refuse && body.url.includes(refuse)) return route.fulfill({ status: 500, json: { error: 'Database is locked' } });
    calls.created.push(body);
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/streams.html');
  await page.locator('#add-stream-btn').click();
  const dialog = page.locator('#add-camera-dialog');
  await dialog.locator('#add-camera-password').fill('common');
  await dialog.locator('#add-camera-scan-btn').click();
  await expect(dialog.getByTestId('add-camera-summary')).toContainText(`${devices.length} camera`);
  const group = (name: string) => dialog.getByRole('group', { name: 'Camera groups' }).getByRole('button', { name });
  return { dialog, group, calls, rows: dialog.locator('tr[data-ip]'), add: dialog.locator('#add-camera-add-selected-btn') };
}

test.describe('Add Camera scan results @ui @streams', () => {
  test('one login and one path fix many cameras; adding never asks', async ({ page }) => {
    const devices = [
      device(11, 'ready'), device(12, 'ready'),
      device(21, 'credentials_failed', 'Rejected'), device(22, 'credentials_failed', 'Rejected'), device(23, 'credentials_failed', 'Rejected'),
      device(31, 'needs_rtsp_path'), device(41, 'busy', 'Too many viewers'),
      { ...device(51, 'ready'), alreadyAdded: true, alreadyAddedAs: 'Lobby' },
    ];
    const { dialog, group, calls, rows, add } = await openScan(page, devices, (ip, password) => {
      const n = Number(ip.split('.')[3]);
      if (n === 41) return device(n, 'ready');
      if (n === 23) return device(n, 'credentials_failed', 'Still rejected');
      return device(n, password === 'second' ? (n === 22 ? 'needs_rtsp_path' : 'ready') : 'credentials_failed');
    });
    for (const name of ['Ready 2', 'Needs login 3', 'Needs stream path 1', "Couldn't check 1", 'Added 1']) await expect(group(name)).toBeVisible();
    await expect(rows).toHaveCount(2);
    await expect(add).toHaveText('Add 2 ready cameras');
    await page.screenshot({ path: test.info().outputPath('ready.png') });
    // Only this group is selected or cleared
    await dialog.getByLabel('Select all', { exact: true }).uncheck();
    await expect(add).toBeDisabled();
    await dialog.getByLabel('Select 192.168.1.11').check();
    await expect(add).toHaveText('Add 1 ready camera');

    await group('Needs login').click();
    await expect(group('Needs login')).toHaveAttribute('aria-pressed', 'true');
    await expect(group('Ready')).toHaveAttribute('aria-pressed', 'false');
    await dialog.locator('#add-camera-group-password').fill('second');
    await page.screenshot({ path: test.info().outputPath('login.png') });
    await dialog.getByRole('button', { name: 'Try on 3 cameras' }).click();
    await expect(dialog.getByTestId('add-camera-notice')).toHaveText('1 moved to Ready. 1 moved to Needs stream path. 1 still here.');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('Still rejected');
    await expect(add).toHaveText('Add 2 ready cameras');

    await group('Needs stream path 2').click();
    await dialog.getByLabel('Main stream path').fill('rtsp://192.168.1.31/one');
    await dialog.getByRole('button', { name: 'Test on 2 cameras' }).click();
    await expect(dialog.getByRole('alert')).toContainText('one camera only');
    await dialog.getByLabel('Main stream path').fill('video');
    await page.screenshot({ path: test.info().outputPath('path.png') });
    await dialog.getByRole('button', { name: 'Test on 2 cameras' }).click();
    await expect(dialog.getByTestId('add-camera-group-empty')).toBeVisible();
    // Each with the login it accepted
    expect([...calls.tested].sort()).toEqual(['rtsp://admin:common@192.168.1.31:554/video', 'rtsp://admin:second@192.168.1.22:554/video']);

    await group("Couldn't check").click();
    await expect(rows).toContainText('Too many viewers');
    await dialog.getByRole('button', { name: 'Try 1 again' }).click();
    await expect(group('Ready 6')).toBeVisible();
    expect(calls.logins.at(-1)).toMatchObject({ ip: '192.168.1.41', password: 'common' });

    await add.click();
    await expect(group('Added 6')).toBeVisible();
    expect(calls.created).toHaveLength(5);
    expect(calls.created.find(({ url }) => url.includes('.21')).url).toBe('rtsp://admin:second@192.168.1.21:554/live');
    await expect(group('Needs login 1')).toBeVisible();
    await expect(rows).toHaveCount(1); // the one left unticked
  });

  test('a camera that cannot be added is kept with its reason', async ({ page }) => {
    const { dialog, group, rows, add } = await openScan(page, [device(11, 'ready'), device(12, 'ready')], () => device(12, 'ready'), '.12:');
    await add.click();
    await expect(dialog.getByTestId('add-camera-notice')).toHaveText("1 moved to Couldn't check. 1 moved to Added.");
    await group("Couldn't check 1").click();
    await expect(rows).toContainText('Could not add');
    await dialog.getByRole('button', { name: 'Try 1 again' }).click();
    await expect(group('Ready 1')).toBeVisible();
  });

  test('entering the address by hand fills in the camera', async ({ page }) => {
    const { dialog } = await openScan(page, [device(41, 'error', 'Could not connect to the camera')], () => device(41, 'error'));
    await dialog.getByRole('button', { name: 'Enter address manually' }).last().click();
    await expect(dialog.locator('#add-camera-host')).toHaveValue('192.168.1.41');
  });
});
