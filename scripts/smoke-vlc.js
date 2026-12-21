import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { launchVlc } from '../src/vlc.js';
import { createRelay } from '../src/server.js';
import { runAgent } from '../src/agent.js';

const directory = await mkdtemp(join(tmpdir(), 'moviesync-test-'));
const controller = new AbortController();
const launched = [];
const agents = [];
let relay;
async function until(check, message, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(200);
  }
  throw new Error(message);
}
try {
  const file = join(directory, 'clip.mp4');
  await promisify(execFile)('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i',
    'color=c=black:s=320x180:r=24', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo',
    '-t', '60', '-c:v', 'mpeg4', '-c:a', 'aac', '-shortest', '-y', file]);
  const secret = 'local-smoke-test-secret';
  relay = createRelay({ secret });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  for (let i = 0; i < 2; i++) launched.push(await launchVlc(file));
  for (const [i, { player, media }] of launched.entries()) {
    const task = runAgent({ url: `ws://127.0.0.1:${relay.server.address().port}/ws`, room: 'smoke',
      secret, player, media, signal: controller.signal, log: (text) => console.log(`Viewer ${i + 1}: ${text}`) });
    task.catch(() => {});
    agents.push(task);
  }
  const [a, b] = launched.map((entry) => entry.player);
  await until(() => relay.rooms.get('smoke')?.clients.size === 2, 'Viewers failed to join');
  await delay(2000);
  assert.equal((await a.status()).playing, false, 'First VLC should start paused');
  assert.equal((await b.status()).playing, false, 'Second VLC should start paused');
  await a.play();
  await until(async () => (await b.status()).playing, 'Remote play failed');
  console.log('PASS: play');
  await delay(3500);
  await b.seek(20);
  await until(async () => (await a.status()).position >= 19, 'Remote seek failed');
  await delay(1500);
  const samples = await Promise.all([a.status(), b.status()]);
  assert.ok(Math.abs(samples[0].position - samples[1].position) < 1.3, 'Playback drift exceeded tolerance');
  console.log(`PASS: seek and drift (${Math.abs(samples[0].position - samples[1].position).toFixed(3)}s)`);
  await a.pause();
  await until(async () => !(await b.status()).playing, 'Remote pause failed');
  console.log('PASS: pause');
  // Force both WebSocket connections to drop while keeping relay state alive.
  for (const client of relay.rooms.get('smoke').clients) client.terminate();
  await until(() => relay.rooms.get('smoke')?.clients.size === 0, 'Connections did not close');
  await until(() => relay.rooms.get('smoke')?.clients.size === 2, 'Viewers failed to reconnect');
  await delay(2000);
  assert.equal((await a.status()).playing, false);
  assert.equal((await b.status()).playing, false);
  console.log('PASS: reconnect preserves pause state');
} finally {
  controller.abort();
  await Promise.allSettled(agents);
  // Windows keeps the movie locked until VLC has fully exited.
  await Promise.all(launched.map(({ child }) => child.exitCode === null && child.signalCode === null
    ? new Promise((resolve) => { child.once('exit', resolve); child.kill(); }) : null));
  await relay?.close();
  await rm(directory, { recursive: true, force: true });
}
