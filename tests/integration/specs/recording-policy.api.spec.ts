import { test, expect } from '@playwright/test';
import { USERS, getAuthHeader } from '../fixtures/test-fixtures';

for (const record of [undefined, false, true]) {
  test('camera recording opt-in with record=' + record + ' @api', async ({ request }) => {
    const name = 'OptIn' + Date.now();
    const path = '/api/streams/' + name;
    const headers = { Authorization: getAuthHeader(USERS.admin) };
    const data = { name, enabled: false, url: 'rtsp://127.0.0.1:1/' + name, record };
    const created = await request.post('/api/streams', { headers, data });
    expect(created.ok()).toBeTruthy();
    try {
      const response = await request.get(path, { headers });
      expect(response.ok()).toBeTruthy();
      expect((await response.json()).record).toBe(record === true);
    } finally {
      await request.delete(path + '?permanent=true', { headers });
    }
  });
}
