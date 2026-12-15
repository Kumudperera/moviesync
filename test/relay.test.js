import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { createRelay } from '../src/server.js';

const secret = 'test-secret-at-least-16';
const media = { duration: 600, size: 123456 };
const initial = { playing: false, position: 20 };

async function setup(t) {
  const relay = createRelay({ secret });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  t.after(() => relay.close());
  const url = `ws://127.0.0.1:${relay.server.address().port}/ws`;
  async function connect(overrides = {}) {
    const ws = new WebSocket(url);
    const messages = [];
    const waiters = [];
    ws.on('message', (raw) => {
      const message = JSON.parse(raw.toString());
      messages.push(message);
      for (const wake of waiters.splice(0)) wake();
    });
    await once(ws, 'open');
    ws.send(JSON.stringify({ type: 'join', room: 'test-room', secret, media, initial, ...overrides }));
    return { ws, messages, async next(predicate) {
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        const index = messages.findIndex(predicate);
        if (index !== -1) return messages.splice(index, 1)[0];
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 20);
          waiters.push(() => { clearTimeout(timer); resolve(); });
        });
      }
      throw new Error('Timed out waiting for message');
    } };
  }
  return { relay, url, connect };
}

test('health, two viewers, shared state, conflict resolution, reconnect', async (t) => {
  const { relay, url, connect } = await setup(t);
  const health = await fetch(url.replace('ws:', 'http:').replace('/ws', '/health'));
  assert.deepEqual(await health.json(), { ok: true });
  const a = await connect();
  const first = await a.next((m) => m.type === 'state');
  assert.equal(first.state.position, 20);
  const b = await connect();
  assert.equal((await b.next((m) => m.type === 'state')).peers, 2);
  a.ws.send(JSON.stringify({ type: 'control', action: 'play', playing: true, position: 25, baseRevision: 0 }));
  const played = await b.next((m) => m.type === 'state' && m.state.revision === 1);
  assert.equal(played.state.playing, true);
  b.ws.send(JSON.stringify({ type: 'control', action: 'seek', playing: true, position: 100, baseRevision: 0 }));
  const conflict = await b.next((m) => m.type === 'state' && m.state.revision === 1);
  assert.equal(conflict.state.position, 25);
  b.ws.send(JSON.stringify({ type: 'control', action: 'pause', playing: false, position: 30, baseRevision: 1 }));
  assert.equal((await a.next((m) => m.type === 'state' && m.state.revision === 2)).state.playing, false);
  b.ws.close(); await once(b.ws, 'close');
  const rejoined = await connect();
  assert.equal((await rejoined.next((m) => m.type === 'state')).state.position, 30);
  assert.equal(relay.rooms.size, 1);
});

test('bad authentication, room capacity, malformed controls', async (t) => {
  const { connect } = await setup(t);
  const bad = await connect({ secret: 'incorrect' });
  assert.equal((await once(bad.ws, 'close'))[0], 4003);
  const a = await connect(); await a.next((m) => m.type === 'joined');
  const b = await connect(); await b.next((m) => m.type === 'joined');
  const full = await connect();
  assert.equal((await once(full.ws, 'close'))[0], 4009);
  a.ws.send(JSON.stringify({ type: 'control', action: 'seek', playing: true, position: -1 }));
  assert.equal((await once(a.ws, 'close'))[0], 4002);
});

test('mismatch warnings and clock pong', async (t) => {
  const { connect } = await setup(t);
  const a = await connect(); await a.next((m) => m.type === 'joined');
  const b = await connect({ media: { duration: 610, size: 7890 } });
  assert.match((await a.next((m) => m.type === 'warning')).message, /differs/);
  await b.next((m) => m.type === 'warning');
  const sentAt = Date.now();
  a.ws.send(JSON.stringify({ type: 'ping', sentAt }));
  const pong = await a.next((m) => m.type === 'pong');
  assert.equal(pong.sentAt, sentAt);
  assert.ok(pong.serverTime >= sentAt);
});

test('room codes isolate state', async (t) => {
  const { connect } = await setup(t);
  const a = await connect({ room: 'a' }); await a.next((m) => m.type === 'joined');
  const b = await connect({ room: 'b', initial: { playing: false, position: 70 } });
  assert.equal((await b.next((m) => m.type === 'state')).state.position, 70);
  assert.equal((await a.next((m) => m.type === 'state')).state.position, 20);
});

test('a different movie starts fresh when the private room is empty', async (t) => {
  const { connect } = await setup(t);
  const a = await connect(); await a.next((m) => m.type === 'joined');
  a.ws.send(JSON.stringify({ type: 'control', action: 'seek', playing: false, position: 500, baseRevision: 0 }));
  await a.next((m) => m.type === 'state' && m.state.revision === 1);
  a.ws.close(); await once(a.ws, 'close');
  const next = await connect({ media: { duration: 900, size: 987654 }, initial: { playing: false, position: 0 } });
  const snapshot = await next.next((m) => m.type === 'state');
  assert.equal(snapshot.state.position, 0); assert.equal(snapshot.state.playing, false);
});
