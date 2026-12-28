/** @jest-environment node */
import { fetchJSON } from '../js/fetch-utils.js';

test('an unavailable answer says when to ask again', async () => {
  const silent = ['log', 'debug', 'warn', 'error'].map((name) => jest.spyOn(console, name).mockImplementation(() => {}));
  const answer = (headers) => { global.fetch = jest.fn(async () => new Response('{"error":"Closing"}', { status: 503, headers })); };
  answer({ 'Retry-After': '1' });
  await expect(fetchJSON('/x', { retries: 0 })).rejects.toMatchObject({ status: 503, retryAfter: '1', message: 'Closing' });
  answer({});
  await expect(fetchJSON('/x', { retries: 0 })).rejects.toMatchObject({ status: 503, retryAfter: null });
  silent.forEach((spy) => spy.mockRestore());
  delete global.fetch;
});
