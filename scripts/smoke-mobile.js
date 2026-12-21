// Runs the mobile app's screens in two browser tabs, standing in for two
// phones, and checks setup, invite codes and synced playback end to end
// through a local relay. Needs the mobile packages (cd mobile && npm ci),
// ffmpeg, and Google Chrome (or set MOVIESYNC_BROWSER_CHANNEL=chromium after
// running npx playwright install chromium).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { createRelay } from '../src/server.js';

const run = promisify(execFile);
const www = resolve('mobile', 'www');
const folder = await mkdtemp(join(tmpdir(), 'moviesync-mobile-'));
const movie = join(folder, 'MovieSync test.webm');
const secret = 'mobile-smoke-private-secret';
let relay; let site; let browser;
try {
  await run(process.execPath, [resolve('mobile', 'build.js')]);
  // WebM plays in every Chromium build, including ones without H.264.
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=24',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '90', '-c:v', 'libvpx', '-b:v', '200k', '-c:a', 'libopus', '-shortest', '-y', movie]);

  relay = createRelay({ secret }); relay.server.listen(0, '127.0.0.1'); await once(relay.server, 'listening');
  const server = `ws://127.0.0.1:${relay.server.address().port}/ws`;
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
  site = createServer(async (request, response) => {
    const path = normalize(join(www, decodeURIComponent(new URL(request.url, 'http://x').pathname === '/' ? 'index.html' : new URL(request.url, 'http://x').pathname)));
    if (!path.startsWith(www + sep)) { response.writeHead(404); return response.end(); }
    try { const body = await readFile(path); response.writeHead(200, { 'Content-Type': types[extname(path)] ?? 'application/octet-stream' }); response.end(body); }
    catch { response.writeHead(404); response.end(); }
  });
  site.listen(0, '127.0.0.1'); await once(site, 'listening');
  const address = `http://127.0.0.1:${site.address().port}/`;

  const channel = process.env.MOVIESYNC_BROWSER_CHANNEL ?? 'chrome';
  browser = await chromium.launch({ channel: channel === 'chromium' ? undefined : channel, args: ['--autoplay-policy=no-user-gesture-required'] });
  const phone = async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    page.on('pageerror', (error) => { throw error; });
    await page.goto(address);
    await page.waitForFunction(() => document.body.dataset.loaded === 'true');
    return page;
  };
  const phase = (page, value, timeout = 20_000) => page.waitForFunction((v) => document.querySelector('#status').dataset.phase === v, value, { timeout });
  const video = (page) => page.evaluate(() => { const v = document.querySelector('#video'); return { paused: v.paused, time: v.currentTime }; });

  const a = await phone();
  assert.equal(await a.locator('#setup').isVisible(), true);
  await a.locator('#server').fill(server);
  await a.locator('#secret').fill('wrong-secret-for-the-check');
  await a.locator('#save-connection').click();
  await a.waitForFunction(() => document.querySelector('#setup-status').dataset.tone === 'error');
  assert.match(await a.locator('#setup-status').textContent(), /rejected this secret/);
  await a.locator('#secret').fill(secret);
  await a.locator('#save-connection').click();
  await a.waitForFunction(() => document.querySelector('#setup').hidden);
  console.log('PASS: setup checks the secret before saving it');

  await a.reload(); await a.waitForFunction(() => document.body.dataset.loaded === 'true');
  assert.equal(await a.locator('#setup').isVisible(), false);
  await a.locator('#open-setup').click();
  await a.locator('#copy-invite').click();
  await a.waitForFunction(() => document.querySelector('#setup-status').dataset.tone === 'ok');
  const invite = await a.evaluate(() => navigator.clipboard.readText());
  assert.match(invite, /^moviesync1\./);
  await a.locator('#close-setup').click();
  const b = await phone();
  await b.locator('#invite').fill(invite);
  await b.locator('#save-connection').click();
  await b.waitForFunction(() => document.querySelector('#setup').hidden);
  console.log('PASS: the connection is remembered, and an invite code sets up the second phone');

  for (const page of [a, b]) {
    assert.equal(await page.locator('#join').isDisabled(), true);
    await page.locator('#file').setInputFiles(movie);
    assert.equal(await page.locator('#featured-title').textContent(), 'MovieSync test');
    await page.locator('#join').click();
  }
  await phase(a, 'connected'); await phase(b, 'connected');
  assert.equal(await a.locator('#video').isVisible(), true);
  assert.equal(await a.locator('#mismatch').isVisible(), false);
  console.log('PASS: both phones open the movie and join the room');

  await delay(2000);
  await a.evaluate(() => document.querySelector('#video').play());
  await b.waitForFunction(() => !document.querySelector('#video').paused, undefined, { timeout: 10_000 });
  await delay(3000);
  await a.evaluate(() => { document.querySelector('#video').currentTime = 40; });
  await b.waitForFunction(() => { const v = document.querySelector('#video'); return !v.paused && v.currentTime > 39 && v.currentTime < 50; }, undefined, { timeout: 10_000 });
  await delay(2000);
  const [left, right] = [await video(a), await video(b)];
  assert.ok(Math.abs(left.time - right.time) < 1, `Phones drifted apart: ${left.time} vs ${right.time}`);
  await b.evaluate(() => document.querySelector('#video').pause());
  await a.waitForFunction(() => document.querySelector('#video').paused, undefined, { timeout: 10_000 });
  await a.waitForFunction(() => /^Paused · 0:4\d \/ 1:30$/.test(document.querySelector('#playback').textContent));
  console.log('PASS: play, seek and pause on either phone stay in sync');

  await a.locator('#leave').click();
  await phase(a, 'idle'); await phase(b, 'waiting');
  assert.equal(await a.locator('#video').isVisible(), false);
  assert.equal(await a.locator('#join').isEnabled(), true);
  console.log('PASS: Leave stops the movie, and the partner waits');
} finally {
  await browser?.close(); await relay?.close();
  if (site) await new Promise((done) => site.close(done));
  await rm(folder, { recursive: true, force: true });
}
