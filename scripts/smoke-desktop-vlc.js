import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright';
import { initializeRooms } from '../src/rooms.js';
import { createRelay } from '../src/server.js';
import { launchVlc, vlcBinary } from '../src/vlc.js';
import { moviesDirectory } from '../src/movies.js';
import { runAgent } from '../src/agent.js';

const profile = await mkdtemp(join(tmpdir(), 'moviesync-desktop-vlc-'));
const movieName = `MovieSync test ${randomUUID()}.mp4`;
const movie = join(moviesDirectory(homedir()), movieName);
const controller = new AbortController();
let application; let relay; let peer; let peerTask;
try {
  await mkdir(dirname(movie), { recursive: true });
  await promisify(execFile)('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=24',
    '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-t', '60', '-c:v', 'mpeg4', '-c:a', 'aac', '-shortest', '-y', movie]);
  let connection = { server: '', secret: 'desktop-smoke-private-secret', room: 'movie-night' };
  let port = 0;
  let peerBinary;

  if (process.env.MOVIESYNC_APP_BINARY) {
    const mac = process.platform === 'darwin';
    const resources = mac ? resolve(dirname(process.env.MOVIESYNC_APP_BINARY), '..', 'Resources') : resolve(dirname(process.env.MOVIESYNC_APP_BINARY), 'resources');
    // Linux builds use the system's VLC, which launchVlc finds by default.
    if (process.platform !== 'linux') peerBinary = vlcBinary(join(resources, mac ? 'VLC.app' : 'VLC'));
    // Builds may prefill a localhost server, but never skip connection setup.
    const embedded = await readFile(join(resources, 'client-config.json'), 'utf8').then(JSON.parse, () => null);
    if (embedded) {
      if (!/^ws:\/\/(127\.0\.0\.1|localhost):/.test(embedded.server)) throw new Error('Use a dedicated localhost test build, never a real private release.');
      connection = { ...connection, ...embedded }; port = Number(new URL(connection.server).port);
    }
  }
  const roomsFile = join(profile, 'rooms.json');
  await initializeRooms(roomsFile, { name: connection.room, password: connection.secret });
  relay = createRelay({ secret: connection.secret, roomsFile }); relay.server.listen(port, '127.0.0.1'); await once(relay.server, 'listening');
  connection.server = `ws://127.0.0.1:${relay.server.address().port}/ws`;
  const configPath = join(profile, 'client.config.json'); await writeFile(configPath, JSON.stringify(connection));
  const options = { args: [resolve('.'), `--user-data-dir=${profile}`], env: { ...process.env, MOVIESYNC_CLIENT_CONFIG: configPath } };
  if (process.env.MOVIESYNC_APP_BINARY) { options.executablePath = process.env.MOVIESYNC_APP_BINARY; options.args = [`--user-data-dir=${profile}`]; }
  application = await electron.launch(options);
  const page = await application.firstWindow();
  await page.waitForFunction(() => document.body.dataset.loaded === 'true');
  {
    await page.locator('#server').fill(connection.server); await page.waitForFunction(() => !document.querySelector('#room').disabled); await page.locator('#room').selectOption(connection.room);
    await page.locator('#secret').fill(connection.secret); await page.locator('#save-connection').click();
    await page.waitForFunction(() => document.querySelector('#setup').hidden);
    console.log('PASS: app connects through explicit room selection');
  }
  await page.getByRole('radio', { name: movieName, exact: false }).check();
  await page.locator('#join').click();
  await page.waitForFunction(() => document.querySelector('#status').dataset.phase === 'waiting', undefined, { timeout: 30_000 });
  console.log('PASS: choose movie and Watch joins the explicitly selected room');
  peer = await launchVlc(movie, { binary: peerBinary });
  peerTask = runAgent({ url: connection.server, room: connection.room, secret: connection.secret, player: peer.player, media: peer.media, signal: controller.signal, log: () => {} });
  peerTask.catch(() => {});
  await page.waitForFunction(() => document.querySelector('#status').dataset.phase === 'connected');
  await delay(2500); await peer.player.play();
  await page.waitForFunction(() => document.querySelector('#playback').textContent.startsWith('Playing'));
  await delay(3500); await peer.player.seek(20);
  await page.waitForFunction(() => /Playing · 0:2\d/.test(document.querySelector('#playback').textContent));
  await delay(2000); await peer.player.pause();
  await page.waitForFunction(() => document.querySelector('#playback').textContent.startsWith('Paused'));
  console.log('PASS: partner play, seek, pause synchronize');
  await page.locator('#leave').click();
  await page.waitForFunction(() => document.querySelector('#status').dataset.phase === 'idle');
  assert.equal(await page.locator('#join').isVisible(), true);
  console.log('PASS: Leave closes this movie and returns to simple selection');
} finally {
  controller.abort(); await peerTask?.catch(() => {});
  // Windows keeps the movie locked until VLC has fully exited.
  if (peer && peer.child.exitCode === null && peer.child.signalCode === null) await new Promise((resolve) => { peer.child.once('exit', resolve); peer.child.kill(); });
  await application?.close(); await relay?.close();
  await rm(movie, { force: true }); await rm(profile, { recursive: true, force: true });
}
