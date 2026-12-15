import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright';

const profile = await mkdtemp(join(tmpdir(), 'moviesync-ui-'));
let application;
try {
  const options = { args: [resolve('.'), `--user-data-dir=${profile}`], env: { ...process.env } };
  if (process.env.MOVIESYNC_APP_BINARY) { options.executablePath = process.env.MOVIESYNC_APP_BINARY; options.args = [`--user-data-dir=${profile}`]; }
  application = await electron.launch(options);
  const page = await application.firstWindow();
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForFunction(() => document.body.dataset.loaded === 'true');
  assert.equal(await page.title(), 'MovieSync');
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  assert.equal(await page.evaluate(() => typeof window.process), 'undefined');
  assert.equal(await application.evaluate(({ app }) => app.getPath('userData')), profile);
  const data = await page.evaluate(() => window.moviesync.init());
  assert.deepEqual(Object.keys(data).sort(), ['ready', 'state', 'version']);
  assert.deepEqual(await page.evaluate(() => Object.keys(window.moviesync).sort()), ['init', 'listMovies', 'onState', 'openMovies', 'start', 'stop']);
  assert.equal(await page.locator('input[type=password], input[type=url], details').count(), 0);
  assert.equal(/relay address|shared secret|invitation|room name/i.test(await page.locator('body').innerText()), false);
  await page.locator('#refresh').click();
  await page.waitForFunction(() => !document.querySelector('#refresh').disabled);
  assert.deepEqual(errors, []);
  await mkdir('artifacts', { recursive: true });
  await page.screenshot({ path: 'artifacts/desktop.png', fullPage: true });
  await page.evaluate(() => { location.href = 'https://example.com'; });
  await page.waitForTimeout(200); assert.equal(page.url(), 'moviesync://app/index.html');
  console.log('PASS: simple UI, refresh, isolated renderer, no connection details or configuration APIs, blocked remote navigation.');
} finally { await application?.close(); await rm(profile, { recursive: true, force: true }); }
