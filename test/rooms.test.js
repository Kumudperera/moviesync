import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { initializeRooms, editRooms, passwordRecord, readRooms, verifyRoom } from '../src/rooms.js';
import { createRelay } from '../src/server.js';
import { testConnection, listRooms } from '../desktop/settings.js';

const password = 'test-room-password-1234';
async function registry(t) {
  const folder = await mkdtemp(join(tmpdir(), 'moviesync-rooms-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'rooms.json');
  await initializeRooms(file, { name: 'original', password });
  return file;
}

test('registry preserves rooms across initialization and stores only salted hashes', async (t) => {
  const file = await registry(t);
  await editRooms(file, async (rooms) => rooms.push(await passwordRecord('friends', 'different-password-1234')));
  await initializeRooms(file, { name: 'unwanted', password });
  assert.deepEqual((await readRooms(file)).rooms.map((r) => r.name), ['original', 'friends']);
  assert.equal((await readFile(file, 'utf8')).includes(password), false);
  assert.equal(await verifyRoom(file, 'original', password), true);
  assert.equal(await verifyRoom(file, 'friends', password), false);
  assert.equal(await verifyRoom(file, 'missing', password), false);
  await assert.rejects(editRooms(file, async (rooms) => { rooms.length = 0; throw new Error('failed edit'); }), /failed edit/);
  assert.equal(await verifyRoom(file, 'original', password), true);
  await mkdir(`${file}.lock`);
  await assert.rejects(editRooms(file, () => {}), { code: 'EEXIST' });
  await rm(`${file}.lock`, { recursive: true });
  await writeFile(file, '{broken');
  await assert.rejects(initializeRooms(file), SyntaxError);
});

test('persistent relay authenticates per room, reloads CLI changes and survives restart', async (t) => {
  const file = await registry(t);
  let relay;
  async function start() {
    relay = createRelay({ roomsFile: file });
    relay.server.listen(0, '127.0.0.1'); await once(relay.server, 'listening');
    return `ws://127.0.0.1:${relay.server.address().port}/ws`;
  }
  t.after(() => relay.close());
  let server = await start();
  await testConnection({ server, room: 'original', secret: password });
  assert.deepEqual(await listRooms(server), ['original']);
  const discovery = await fetch(server.replace('ws:', 'http:').replace('/ws', '/rooms'));
  assert.equal(discovery.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await discovery.json(), { rooms: ['original'] });
  assert.equal(relay.rooms.size, 0);
  await assert.rejects(testConnection({ server, room: 'other', secret: password }), /rejected/);
  const another = 'friends-password-12345';
  await editRooms(file, async (rooms) => rooms.push(await passwordRecord('friends', another)));
  assert.deepEqual(await listRooms(server), ['friends', 'original']);
  await testConnection({ server, room: 'friends', secret: another });
  await assert.rejects(testConnection({ server, room: 'original', secret: another }), /rejected/);
  const ws = new WebSocket(server);
  await once(ws, 'open');
  const joined = once(ws, 'message');
  ws.send(JSON.stringify({ type: 'join', room: 'friends', secret: another, media: { size: 100, duration: 600 }, initial: { position: 0, playing: false } }));
  assert.equal(JSON.parse((await joined)[0]).type, 'joined');
  ws.close(); await once(ws, 'close');
  await relay.close(); server = await start();
  await testConnection({ server, room: 'original', secret: password });
  await editRooms(file, (rooms) => rooms.splice(rooms.findIndex((r) => r.name === 'friends'), 1));
  assert.deepEqual(await listRooms(server), ['original']);
  await assert.rejects(testConnection({ server, room: 'friends', secret: another }), /rejected/);
  await writeFile(file, '{broken');
  await assert.rejects(listRooms(server), /Couldn’t load rooms/);
});
