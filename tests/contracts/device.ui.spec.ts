import {test as base,expect} from '@playwright/test';
import {startFixture,type ContractFixture} from './fixture-server.mjs';
const test=base.extend<{server:ContractFixture}>({server:async({},use,info)=>{const server=await startFixture({webRoot:process.env.LIGHTNVR_CONTRACT_WEB_ROOT});try{await use(server);}finally{await server.stop({failed:info.status!==info.expectedStatus});}}});
test('Add Camera dialog survives a malformed network list, falls back to an IP range and starts no scan on its own',async({server,browser})=>{
 const context=await server.browserContext(browser);const page=await context.newPage();let scans=0;
 try{
  await page.route('**/api/discovery/networks',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({networks:'private-wire-marker'})}));
  await page.route('**/api/discovery/subnet-scan',route=>{if(route.request().method()==='POST')scans++;return route.continue();});
  await page.goto('/streams.html', {waitUntil: 'domcontentloaded'});await page.locator('#add-stream-btn').click();
  const dialog=page.locator('#add-camera-dialog');await expect(dialog).toBeVisible();
  await expect(dialog.locator('#add-camera-start-ip')).toBeVisible();await expect(page.getByText('private-wire-marker')).toHaveCount(0);
  await expect(dialog.locator('#add-camera-username')).toHaveValue('admin');expect(scans).toBe(0);
  await dialog.locator('#add-camera-start-ip').fill('192.168.1.10');await dialog.locator('#add-camera-end-ip').fill('192.168.1.1');
  await dialog.locator('#add-camera-scan-btn').click();await expect(dialog.getByText(/greater than End IP/).first()).toBeVisible();expect(scans).toBe(0);
 }finally{await context.close();}
});

test('Add Camera binds logins to the scan, restores safely and preserves typed URLs', async ({server, browser}) => {
  const context = await server.browserContext(browser);
  const page = await context.newPage();
  const camera = {
    ip: '192.168.1.20', protocol: 'onvif', onvifPort: 8080, onvifLogin: true,
    profileToken: 'primary', authStatus: 'ready', streamUrl: 'rtsp://192.168.1.20/main',
    subStreamUrl: 'rtsp://192.168.1.20/sub',
  };
  const other = {ip: '192.168.1.21', protocol: 'rtsp', rtspPort: 554, authStatus: 'credentials_failed'};
  const created: Record<string, unknown>[] = [];
  const tested: string[] = [];
  let scanned = false;
  try {
    for (const host of ['127.0.0.1', '203.0.113.1', 'localhost']) {
      const response = await server.request('/api/discovery/probe-host', {method: 'POST', body: {host}});
      expect(response.status).toBe(400);
    }
    await page.route('**/api/discovery/networks', route => route.fulfill({json: {networks: [
      {source: 'interface', interface: 'eth0', scannable: true, network: '192.168.1.0/24', scanCidr: '192.168.1.0/24', hostCount: 254},
    ]}}));
    await page.route('**/api/discovery/subnet-scan', route => {
      if (route.request().method() === 'POST') scanned = true;
      return route.fulfill({json: {scanId: scanned ? 1 : 0, running: false, devices: scanned ? [camera, other] : []}});
    });
    await page.route('**/api/discovery/subnet-scan/authenticate', route =>
      route.fulfill({json: {...other, authStatus: 'needs_rtsp_path'}}));
    await page.route('**/api/streams/test', route => {
      tested.push(route.request().postDataJSON().url);
      return route.fulfill({json: {success: true}});
    });
    await page.route('**/api/streams', route => {
      if (route.request().method() !== 'POST') return route.continue();
      created.push(route.request().postDataJSON());
      return route.fulfill({json: {success: true, camera_uuid: 'camera', location_uuid: 'location'}});
    });
    await page.goto('/streams.html', {waitUntil: 'domcontentloaded'});
    await page.locator('#add-stream-btn').click();
    const dialog = page.locator('#add-camera-dialog');
    await dialog.locator('#add-camera-password').fill('first');
    await dialog.locator('#add-camera-scan-btn').click();
    await expect(dialog.getByText('Ready', {exact: true})).toBeVisible();
    await dialog.locator('#add-camera-password').fill('next');
    const add = dialog.locator('#add-camera-add-selected-btn');
    await add.click();
    await dialog.getByRole('button', {name: 'Needs login 1'}).click();
    await dialog.locator('#add-camera-group-password').fill('corrected');
    await dialog.getByRole('button', {name: 'Try on 1 camera'}).click();
    await dialog.getByRole('button', {name: 'Needs stream path 1'}).click();
    await dialog.getByLabel('Main stream path').fill('video');
    await dialog.getByRole('button', {name: 'Test on 1 camera'}).click();
    await add.click();
    await expect.poll(() => created.length).toBe(2);
    expect(created[0]).toMatchObject({
      url: 'rtsp://admin:first@192.168.1.20/main', secondary_url: 'rtsp://admin:first@192.168.1.20/sub',
      onvif_port: 8080, onvif_password: 'first', record: false,
    });
    expect(tested[0]).toBe('rtsp://admin:corrected@192.168.1.21:554/video');
    expect(created[1].url).toBe(tested[0]);
    await dialog.getByRole('button', {name: 'Close', exact: true}).click();
    await page.locator('#add-stream-btn').click();
    await expect(dialog.getByText('Login required', {exact: true}).first()).toBeVisible();
    await dialog.locator('#add-camera-manual-link').click();
    await dialog.getByRole('button', { name: 'RTSP URL', exact: true }).click();
    const url = 'rtsp://viewer:own@192.168.1.22/main';
    await dialog.locator('#add-camera-main-url').fill(url);
    await dialog.locator('#add-camera-submit').click();
    await expect(dialog.getByTestId('add-camera-manual-added')).toBeVisible();
    expect(tested[1]).toBe(url);
    expect(created[2].url).toBe(url);
  } finally {
    await context.close();
  }
});
