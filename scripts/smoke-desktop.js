import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright';
import { createRelay } from '../src/server.js';
import { decodeInvite } from '../desktop/settings.js';

const profile = await mkdtemp(join(tmpdir(), 'moviesync-ui-'));
const secret = 'desktop-ui-smoke-secret';
const relay = createRelay({ secret });
relay.server.listen(0, '127.0.0.1'); await once(relay.server, 'listening');
const server = `ws://127.0.0.1:${relay.server.address().port}`;
let application;
// No built-in configuration, so the app starts as a fresh install would.
const env = { ...process.env, MOVIESYNC_CLIENT_CONFIG: join(profile, 'none.json'), ROOM_SECRET: '' };
async function launch() {
  const options = { args: [resolve('.'), `--user-data-dir=${profile}`], env };
  if (process.env.MOVIESYNC_APP_BINARY) { options.executablePath = process.env.MOVIESYNC_APP_BINARY; options.args = [`--user-data-dir=${profile}`]; }
  application = await electron.launch(options);
  const page = await application.firstWindow();
  await page.waitForFunction(() => document.body.dataset.loaded === 'true');
  return page;
}
try {
  let page = await launch();
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  assert.equal(await page.title(), 'MovieSync');
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  assert.equal(await page.evaluate(() => typeof window.process), 'undefined');
  assert.equal(await application.evaluate(({ app }) => app.getPath('userData')), profile);
  const data = await page.evaluate(() => window.moviesync.init());
  assert.deepEqual(Object.keys(data).sort(), ['connection', 'player', 'state', 'version']);
  assert.equal(data.connection, null);
  assert.deepEqual(await page.evaluate(() => Object.keys(window.moviesync).sort()),
    ['copyInvite', 'forgetConnection', 'init', 'listMovies', 'onState', 'openMovies', 'saveConnection', 'start', 'stop']);
  assert.equal(await page.locator('#setup').isVisible(), true, 'A fresh install opens connection setup');
  assert.equal(await page.locator('#join').isDisabled(), true);
  await mkdir('artifacts', { recursive: true });
  await page.screenshot({ path: 'artifacts/setup.png' });
  console.log('PASS: fresh install opens connection setup');

  await page.locator('#server').fill(server);
  await page.locator('#secret').fill('wrong-secret-value-123');
  await page.locator('#save-connection').click();
  await page.waitForFunction(() => document.querySelector('#setup-status').dataset.tone === 'error');
  assert.match(await page.locator('#setup-status').innerText(), /rejected this secret/);
  await page.locator('#secret').fill(secret);
  await page.locator('#save-connection').click();
  await page.waitForFunction(() => document.querySelector('#setup').hidden);
  assert.equal(relay.rooms.size, 0, 'Checking the connection must not create a room');
  console.log('PASS: wrong secret is rejected, right secret connects without joining a room');

  const saved = await readFile(join(profile, 'connection.json'), 'utf8');
  assert.equal(saved.includes(secret), false, 'The secret is stored encrypted');
  const { protection, ...summary } = await page.evaluate(() => window.moviesync.init().then((value) => value.connection));
  assert.deepEqual(summary, { server, room: 'movie-night', source: 'saved' });
  // Only Linux without a keyring (as on CI) falls back to basic protection, and says so.
  if (process.platform === 'linux' && protection === 'basic') assert.match(await page.locator('#notice').innerText(), /basic protection/);
  else assert.equal(protection, undefined);
  assert.equal((await page.content()).includes(secret), false, 'The secret never reaches the page');
  await page.locator('#open-setup').click();
  assert.equal(await page.locator('#secret').inputValue(), '');
  await page.locator('#copy-invite').click();
  await page.waitForFunction(() => document.querySelector('#setup-status').dataset.tone === 'ok');
  const invite = await application.evaluate(({ clipboard }) => clipboard.readText());
  await application.evaluate(({ clipboard }) => clipboard.clear());
  assert.deepEqual(decodeInvite(invite), { server: `${server}/ws`, room: 'movie-night', secret });
  console.log('PASS: secret stored encrypted, never shown, and shared through an invite code');

  await page.locator('#refresh').click();
  await page.waitForFunction(() => !document.querySelector('#refresh').disabled);
  assert.deepEqual(errors, []);
  await mkdir('artifacts', { recursive: true });
  await page.screenshot({ path: 'artifacts/desktop.png', fullPage: true });
  await page.evaluate(() => { location.href = 'https://example.com'; });
  await page.waitForTimeout(200); assert.equal(page.url(), 'moviesync://app/index.html');
  console.log('PASS: refresh, isolated renderer, blocked remote navigation');

  await application.close();
  page = await launch();
  assert.equal(await page.locator('#setup').isVisible(), false, 'Saved settings survive a restart');
  assert.equal((await page.evaluate(() => window.moviesync.init())).connection.source, 'saved');
  page.on('dialog', (dialog) => dialog.accept());
  await page.locator('#open-setup').click();
  await page.locator('#forget-connection').click();
  await page.waitForFunction(() => document.querySelector('#forget-connection').hidden && !document.querySelector('#setup').hidden);
  await assert.rejects(readFile(join(profile, 'connection.json')), { code: 'ENOENT' });
  console.log('PASS: settings survive a restart and can be forgotten');
} finally { await application?.close(); await relay.close(); await rm(profile, { recursive: true, force: true }); }
