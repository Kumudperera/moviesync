import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { validateConnection, loadServer } from '../desktop/config.js';
import { listMovies, moviesDirectory } from '../desktop/library.js';

// Windows only lets administrators or Developer Mode create symlinks.
async function trySymlink(t, target, path) {
  try { await symlink(target, path); return true; }
  catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    t.diagnostic('Skipped symlink checks: enable Windows Developer Mode to run them.');
    return false;
  }
}
import { DesktopSession } from '../desktop/session.js';

const config = { server: 'wss://relay.example.com', room: 'movie-night', secret: 'private-test-secret' };
test('build configuration rejects unsafe addresses and invalid room credentials', () => {
  assert.equal(validateConnection(config).server, 'wss://relay.example.com/ws');
  for (const server of ['http://relay.example.com', 'ws://relay.example.com', 'wss://user:password@relay.example.com', 'wss://relay.example.com/other', 'wss://relay.example.com?secret=x']) assert.throws(() => validateConnection({ ...config, server }));
  assert.equal(validateConnection({ ...config, server: 'ws://localhost:3000' }).server, 'ws://localhost:3000/ws');
  assert.throws(() => validateConnection({ ...config, room: '../bad' }));
});
test('configuration supplies only the server and never assumes a default room', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'moviesync-config-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'client-config.json'), JSON.stringify(config));
  const server = await loadServer({ packaged: true, resourcesPath: root, env: { MOVIESYNC_CLIENT_CONFIG: '/missing', MOVIESYNC_SERVER: 'ws://attacker', ROOM_SECRET: 'attacker-secret' } });
  assert.equal(server, 'wss://relay.example.com/ws');
  await writeFile(join(root, 'client-config.json'), JSON.stringify({ server: config.server }));
  assert.equal(await loadServer({ packaged: true, resourcesPath: root }), server);
  await writeFile(join(root, 'client-config.json'), 'null');
  assert.equal(await loadServer({ packaged: true, resourcesPath: root }), '');
  await rm(join(root, 'client-config.json'));
  assert.equal(await loadServer({ packaged: true, resourcesPath: root, env: { ROOM_SECRET: config.secret } }), '');
  assert.equal(await loadServer({ packaged: false, root, env: { ROOM_SECRET: config.secret } }), '');
});
test('library lists nested movies and excludes outside symlinks and non-video files', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'moviesync-library-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = moviesDirectory(home);
  await mkdir(join(root, 'Weekend'), { recursive: true });
  await writeFile(join(root, 'Weekend', 'Film.MKV'), 'movie');
  await writeFile(join(root, 'notes.txt'), 'notes');
  await writeFile(join(root, '.hidden.mp4'), 'hidden');
  await writeFile(join(home, 'outside.mp4'), 'outside');
  await trySymlink(t, join(home, 'outside.mp4'), join(root, 'escape.mp4'));
  assert.deepEqual(await listMovies({ home }), [{ name: 'Weekend/Film.MKV' }]);
});
test('session uses fixed connection and player, maps status, and cleans up on leave', async () => {
  const updates = [];
  let killed = false;
  const child = new EventEmitter(); child.kill = () => { killed = true; };
  let connected;
  const started = new Promise((resolve) => { connected = resolve; });
  const session = new DesktopSession({ connection: config, binary: '/bundled/VLC', emit: (state) => updates.push(state), resolveFile: async (file) => file,
    launch: async (_file, options) => { assert.equal(options.binary, '/bundled/VLC'); return { player: {}, child, media: {} }; },
    agent: async ({ signal, onEvent, url, secret }) => {
      assert.equal(url, 'wss://relay.example.com/ws'); assert.equal(secret, config.secret);
      onEvent({ type: 'connecting' }); onEvent({ type: 'joined' }); onEvent({ type: 'peers', count: 2 });
      onEvent({ type: 'warning', message: 'Untrusted technical details' }); connected();
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    },
  });
  session.start({ movie: 'film.mkv', server: 'ws://attacker', secret: 'attacker', room: 'attacker' });
  await started; assert.equal(session.state.phase, 'connected'); assert.match(session.state.warning, /same movie version/);
  assert.throws(() => session.start({ movie: 'film.mkv' }), /Leave/);
  await session.stop(); assert.equal(session.state.phase, 'idle'); assert.equal(killed, true);
  assert.equal(JSON.stringify(updates).includes(config.secret), false);
  assert.equal(JSON.stringify(updates).includes('relay.example.com'), false);
});
test('cancel during launch cleans up, and errors never reveal connection details', async () => {
  let finishLaunch;
  let killed = false;
  const child = new EventEmitter(); child.kill = () => { killed = true; };
  const session = new DesktopSession({ connection: config, emit() {}, resolveFile: async (file) => file,
    launch: () => new Promise((resolve) => { finishLaunch = resolve; }), agent: async () => assert.fail('Cancelled launch must not join'),
  });
  session.start({ movie: 'film.mkv' }); await new Promise((resolve) => setImmediate(resolve));
  const stopping = session.stop(); finishLaunch({ child, player: {}, media: {} });
  await stopping; assert.equal(killed, true); assert.equal(session.state.phase, 'idle');
  session.launch = async () => ({ child, player: {}, media: {} });
  session.agent = async () => { throw new Error(`Failed ${config.server} ${config.secret}`); };
  session.start({ movie: 'film.mkv' }); await session.active.task;
  assert.equal(session.state.phase, 'error'); assert.equal(session.state.error.includes(config.secret), false);
  assert.equal(session.state.error.includes('wss:'), false);
});
test('unconfigured previews cannot start a session', () => {
  const session = new DesktopSession({ emit() {} });
  assert.throws(() => session.start({ movie: 'film.mkv', ...config }), /Set up the connection/);
});
