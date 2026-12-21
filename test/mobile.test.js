import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRelay } from '../src/server.js';
import { decodeInvite, encodeInvite } from '../src/connection.js';
import { runAgent, testConnection } from '../mobile/web/agent.js';
import { runAgent as runDesktopAgent } from '../src/agent.js';
import { VideoPlayer } from '../mobile/web/player.js';
import { MobileSession } from '../mobile/web/session.js';
import { ConnectionStore } from '../mobile/web/store.js';

const secret = 'mobile-test-secret-1234';
const connection = { server: 'wss://relay.example.com', room: 'movie-night', secret };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, timeout = 5000, label = check.toString().slice(0, 90)) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (check()) return; await wait(20); }
  throw new Error(`Timed out: ${label}`);
}
async function relay(t) {
  const instance = createRelay({ secret });
  instance.server.listen(0, '127.0.0.1');
  await once(instance.server, 'listening');
  t.after(() => instance.close());
  return { ...instance, url: `ws://127.0.0.1:${instance.server.address().port}/ws` };
}

// Stands in for a <video> element: time advances while it plays.
class FakeVideo extends EventTarget {
  constructor(duration = 600) {
    super();
    Object.assign(this, { mediaDuration: duration, duration: NaN, paused: true, ended: false, playbackRate: 1, currentSrc: '', time: 0, since: Date.now() });
  }
  get currentTime() { return this.paused ? this.time : this.time + (Date.now() - this.since) / 1000 * this.playbackRate; }
  set currentTime(value) {
    this.time = value; this.since = Date.now();
    queueMicrotask(() => this.dispatchEvent(new Event('seeked')));
  }
  set src(value) { this.currentSrc = value; }
  removeAttribute(name) { if (name === 'src') { this.currentSrc = ''; this.duration = NaN; } }
  load() {
    if (!this.currentSrc) return;
    if (this.currentSrc === 'blob:broken') queueMicrotask(() => this.dispatchEvent(new Event('error')));
    else queueMicrotask(() => { this.duration = this.mediaDuration; this.dispatchEvent(new Event('loadedmetadata')); });
  }
  play() { if (this.paused) { this.time = this.currentTime; this.since = Date.now(); this.paused = false; } return Promise.resolve(); }
  pause() { if (!this.paused) { this.time = this.currentTime; this.paused = true; } }
}

test('invite codes stay compatible with the desktop app, including non-ASCII secrets', () => {
  // A code made the way earlier desktop versions made them, with Node's Buffer.
  const validated = { ...connection, server: 'wss://relay.example.com/ws' };
  assert.equal(encodeInvite(connection), `moviesync1.${Buffer.from(JSON.stringify(validated)).toString('base64url')}`);
  const legacy = `moviesync1.${Buffer.from(JSON.stringify(connection)).toString('base64url')}`;
  assert.deepEqual(decodeInvite(legacy), { ...connection, server: 'wss://relay.example.com/ws' });
  const unicode = { ...connection, secret: 'pässwörd-🎬-long-enough' };
  const code = encodeInvite(unicode);
  assert.equal(code, `moviesync1.${Buffer.from(JSON.stringify({ ...unicode, server: 'wss://relay.example.com/ws' })).toString('base64url')}`);
  assert.deepEqual(decodeInvite(code), { ...unicode, server: 'wss://relay.example.com/ws' });
  assert.throws(() => decodeInvite('moviesync1.!!!'), /incomplete/);
});

test('the phone keeps its secret in secure storage, apart from the other settings', async () => {
  const preferences = new Map();
  const vault = new Map();
  const store = new ConnectionStore({
    preferences: {
      get: async ({ key }) => ({ value: preferences.get(key) ?? null }),
      set: async ({ key, value }) => { preferences.set(key, value); },
      remove: async ({ key }) => { preferences.delete(key); },
    },
    secure: {
      get: async ({ key }) => { if (!vault.has(key)) throw new Error('Item with given key does not exist'); return { value: vault.get(key) }; },
      set: async ({ key, value }) => { vault.set(key, value); return { value: true }; },
      remove: async ({ key }) => { if (!vault.delete(key)) throw new Error('missing'); return { value: true }; },
    },
  });
  assert.equal(await store.load(), null);
  await store.save(connection);
  assert.equal(preferences.get('connection').includes(secret), false);
  assert.equal(vault.get('secret'), secret);
  assert.deepEqual(await store.load(), { ...connection, server: 'wss://relay.example.com/ws' });
  vault.clear(); // For example, a backup restored on a new phone.
  assert.equal(await store.load(), null);
  await store.clear();
  assert.equal(preferences.size, 0);
  await assert.rejects(store.save({ ...connection, secret: 'short' }), /16–512/);
});

test('the video player opens paused at the start and follows sync commands', async () => {
  const video = new FakeVideo(5400);
  const player = new VideoPlayer(video);
  assert.deepEqual(await player.open('blob:movie', { size: 99 }), { duration: 5400, size: 99 });
  assert.equal((await player.status()).playing, false);
  assert.equal(video.currentTime, 0);
  await player.seek(120.25);
  await player.rate(1.03);
  await player.play();
  const status = await player.status();
  assert.equal(status.playing, true);
  assert.ok(status.position >= 120.25 && status.position < 121);
  assert.equal(status.rate, 1.03);
  assert.equal(status.duration, 5400);
  const item = status.itemId;
  await player.pause();
  player.close();
  assert.equal((await player.status()).stopped, true);
  await assert.rejects(player.open('blob:broken', { size: 1 }), /can’t play/);
  assert.notEqual((await player.status()).itemId, item);
});

test('two phones join a room and stay in sync through the relay', async (t) => {
  const { url } = await relay(t);
  const controllers = [new AbortController(), new AbortController()];
  t.after(() => controllers.forEach((c) => c.abort()));
  const phones = await Promise.all([0, 1].map(async () => {
    const player = new VideoPlayer(new FakeVideo(600));
    const media = await player.open('blob:movie', { size: 1000 });
    return { player, media, events: [] };
  }));
  const tasks = phones.map((phone, index) => runAgent({ url, room: 'phones', secret, player: phone.player, media: phone.media,
    signal: controllers[index].signal, onEvent: (event) => phone.events.push(event) }));
  await until(() => phones.every((phone) => phone.events.some((e) => e.type === 'peers' && e.count === 2)));
  // Let each phone apply the room's starting state, and the one-second guard
  // after a sync (which stops a sync echoing back as a local change) pass.
  const seen = phones.map((phone) => phone.events.length);
  await until(() => phones.every((phone, index) => phone.events.slice(seen[index]).some((e) => e.type === 'playback')));
  await wait(1300);
  // One viewer presses play and jumps ahead; the other follows.
  await phones[0].player.seek(42);
  await phones[0].player.play();
  await until(() => !phones[1].player.video.paused && Math.abs(phones[1].player.video.currentTime - phones[0].player.video.currentTime) < 0.5);
  await wait(1300);
  await phones[1].player.pause();
  await until(() => phones[0].player.video.paused);
  controllers.forEach((c) => c.abort());
  await Promise.all(tasks);
});

test('a phone and a computer can share a room', async (t) => {
  const { url } = await relay(t);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const phone = new VideoPlayer(new FakeVideo(600));
  const computer = new VideoPlayer(new FakeVideo(600)); // Stands in for VLC on the desktop.
  const media = await phone.open('blob:movie', { size: 1000 });
  await computer.open('blob:movie', { size: 1000 });
  const peers = [];
  const tasks = [
    runAgent({ url, room: 'mixed', secret, player: phone, media, signal: controller.signal, onEvent: (e) => e.type === 'peers' && peers.push(e.count) }),
    runDesktopAgent({ url, room: 'mixed', secret, player: computer, media, signal: controller.signal, log: () => {} }),
  ];
  await until(() => peers.includes(2));
  await wait(1500);
  await computer.seek(300);
  await computer.play();
  await until(() => !phone.video.paused && Math.abs(phone.video.currentTime - computer.video.currentTime) < 0.5);
  controller.abort();
  await Promise.all(tasks);
});

test('a wrong secret is fatal, and the connection check tells the cases apart', async (t) => {
  const { url } = await relay(t);
  await testConnection({ server: url, secret });
  await assert.rejects(testConnection({ server: url, secret: 'wrong-secret-1234567' }), /rejected this secret/);
  await assert.rejects(testConnection({ server: 'ws://127.0.0.1:9/ws', secret }, { timeout: 3000 }), /Couldn’t reach|didn’t answer/);
  const player = new VideoPlayer(new FakeVideo());
  const media = await player.open('blob:movie', { size: 10 });
  await assert.rejects(runAgent({ url, room: 'x', secret: 'wrong-secret-1234567', player, media, signal: new AbortController().signal }), /Invalid room secret/);
});

test('the phone session reports the same phases as the desktop and cleans up', async () => {
  const states = [];
  const awake = [];
  const video = new FakeVideo();
  let finish;
  const session = new MobileSession({
    player: new VideoPlayer(video),
    emit: (state) => states.push(state.phase),
    keepAwake: { on: async () => awake.push('on'), off: async () => awake.push('off') },
    agent: async ({ onEvent, signal }) => {
      onEvent({ type: 'connecting' }); onEvent({ type: 'joined' }); onEvent({ type: 'peers', count: 2 });
      onEvent({ type: 'playback', playing: false, position: 0, duration: 600 });
      await new Promise((resolve) => { finish = resolve; signal.addEventListener('abort', resolve); });
    },
  });
  assert.throws(() => session.start({ name: 'a.mp4', url: 'blob:a', size: 1 }), /connection first/);
  session.connection = { ...connection, server: 'wss://relay.example.com/ws' };
  assert.throws(() => session.start(null), /Choose a movie/);
  session.start({ name: 'a.mp4', url: 'blob:a', size: 1 });
  assert.throws(() => session.start({ name: 'a.mp4', url: 'blob:a', size: 1 }), /Leave the current session/);
  await until(() => session.state.phase === 'connected');
  await session.stop();
  assert.deepEqual([...new Set(states)], ['opening', 'connecting', 'waiting', 'connected', 'stopping', 'idle']);
  assert.deepEqual(awake, ['on', 'off']);
  assert.equal(video.currentSrc, '');
  assert.equal(finish !== undefined, true);

  const failing = new MobileSession({ player: new VideoPlayer(new FakeVideo()), emit: () => {}, agent: async () => { throw new Error(`Bad ${secret}`); } });
  failing.connection = session.connection;
  failing.start({ name: 'b.mp4', url: 'blob:broken', size: 1 });
  await until(() => failing.state.phase === 'error');
  assert.match(failing.state.error, /can’t play that movie/);
  failing.start({ name: 'b.mp4', url: 'blob:b', size: 1 });
  await until(() => failing.state.phase === 'error' && !failing.active);
  assert.equal(failing.state.error.includes(secret), false);
});
