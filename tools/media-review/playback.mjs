// Play recordings that are still open in a real browser. Used by playback.sh,
// next to a recorder started by playback.py.
import { chromium } from 'playwright';

const base = 'http://127.0.0.1:18080';
const fail = (message) => { console.log(JSON.stringify({ ok: false, message })); process.exit(1); };
const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium', args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
const requests = [];
page.on('pageerror', (error) => errors.push(error.message));
page.on('response', (response) => {
  const url = new URL(response.url());
  if (url.pathname.startsWith('/api/recordings/play/')) requests.push({ status: response.status(), query: url.search });
});
await page.request.post(`${base}/api/auth/login`, { data: { username: 'admin', password: 'admin' } });
await page.goto(`${base}/index.html`);
await page.getByText('Skip setup wizard').click({ timeout: 8000 }).catch(() => {});
for (const camera of ['cam01', 'cam03', 'cam02']) {
  await page.getByText(camera, { exact: true }).first().dblclick({ timeout: 5000 });
  await page.waitForTimeout(400);
}
const track = page.getByTestId('live-timeline-track');
await track.waitFor({ timeout: 20000 }).catch(() => fail('no timeline'));
await page.waitForTimeout(4000);

const tiles = () => page.evaluate(() => [...document.querySelectorAll('[data-testid="tile-recording"]')].map((tile) => ({
  camera: tile.dataset.camera,
  message: tile.querySelector('[data-testid="tile-no-recording"]')?.textContent || '',
  videos: [...tile.querySelectorAll('video')].map((v) => ({
    ...v.dataset, src: v.getAttribute('src') || '', time: v.currentTime, duration: v.duration, ready: v.readyState,
    shown: getComputedStyle(v).visibility !== 'hidden' && getComputedStyle(v).opacity !== '0',
    frames: v.getVideoPlaybackQuality?.().totalVideoFrames ?? 0, error: v.error?.message || '',
  })),
})));
await page.getByTitle('Play the newest recording').click(); // Ten seconds before the newest playable moment
const picked = Date.now();
let first = null;
while (Date.now() - picked < 20000 && first === null) {
  const all = await tiles();
  if (all.some((t) => t.videos.some((v) => v.shown && v.ready >= 2))) first = Date.now() - picked;
  else await page.waitForTimeout(50);
}
const early = await tiles();
const opening = []; // The first seconds: clock, then per tile the picture's time and what it has loaded
while (Date.now() - picked < 6000) {
  const clock = await page.getByTestId('playback-badge').textContent().catch(() => 'live');
  opening.push(`${Date.now() - picked} ${clock.slice(-8)} ` + (await tiles()).map((t) => `${t.camera}:${t.message ? 'message' : t.videos
    .filter((v) => v.src).map((v) => `${v.shown ? '' : 'hidden '}${v.time.toFixed(1)}/${v.ready}`).join(',')}`).join(' '));
  await page.waitForTimeout(300);
}
// How far each shown picture moves on, and how far tiles are apart
const seen = {};
const trace = []; // Once a second: clock, then per tile the clip and how far its picture is ahead of the clock
const watchUntil = Date.now() + Number(process.env.WATCH_SECONDS || 40) * 1000;
while (Date.now() < watchUntil) {
  const at = Date.now();
  const now = await tiles();
  if (!now.length) break; // Back to live
  const clock = await page.getByTestId('playback-badge').textContent().catch(() => 'live');
  if (trace.length < Math.floor((Date.now() - picked) / 1000)) {
    const [h, m, s] = clock.slice(-8).split(':').map(Number);
    trace.push(`${new Date().toISOString().slice(11, 19)} clock ${clock.slice(-8)} ` + now.map((t) => `${t.camera}: ${t.videos.map((v) => (
      !v.recording ? '-' : `${v.shown ? '*' : ''}${v.recording}${v.open === 'true' ? 'o' : ''} ${(((Number(v.start) + v.time) % 86400) - h * 3600 - m * 60 - s).toFixed(1)}/${v.ready}`)).join(' ')}`).join(' | '));
  }
  for (const tile of now) {
    const video = tile.videos.find((v) => v.shown && v.ready >= 2);
    const clip = video?.recording;
    const entry = seen[tile.camera] ||= { samples: 0, without_picture: 0, clips: new Set(), stalls: [], last: null, since: at };
    entry.samples += 1;
    if (!clip) { entry.without_picture += 1; continue; }
    const time = Number(video.start) + video.time;
    entry.clips.add(video.open === 'true' ? `${clip} open` : clip);
    if (entry.last === null) entry.offset = at / 1000 - time;
    else if (Math.abs(time - entry.last) > 0.01) {
      if (at - entry.since > 1000) entry.stalls.push({ ms: at - entry.since, moved: Number((time - entry.last).toFixed(2)) });
      entry.since = at;
    }
    if (entry.last !== null) entry.behind = Number((at / 1000 - time - entry.offset).toFixed(2));
    entry.last = time;
  }
  await page.waitForTimeout(Math.max(0, 250 - (Date.now() - at)));
}
for (const entry of Object.values(seen)) {
  entry.clips = [...entry.clips];
  if (entry.last !== null && Date.now() - entry.since > 1000) entry.stalls.push({ ms: Date.now() - entry.since, moved: null });
  delete entry.last; delete entry.since; delete entry.offset;
}
const late = await tiles();
const badge = await page.getByTestId('playback-badge').textContent().catch(() => 'live');
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
const count = (test) => requests.filter(test).length;
console.log(JSON.stringify({
  ok: first !== null, first_picture_ms: first, badge, page_errors: errors,
  requests: { open: count((r) => r.query.includes('open=1')), sealed: count((r) => r.query.includes('sealed=')),
    gone: count((r) => r.status === 410), refused: count((r) => r.status === 409), all: requests.length },
  seen, opening, trace, early, late,
}, null, 1));
await browser.close();
