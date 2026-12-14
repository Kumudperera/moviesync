import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SyncEngine } from '../src/sync.js';
import { positionAt, mediaMismatch } from '../src/protocol.js';

function setup() {
  let now = 100_000;
  let actual = { playing: false, position: 20, rate: 1, duration: 600, itemId: 1 };
  const controls = [];
  const commands = [];
  const player = {
    status: async () => ({ ...actual }),
    pause: async () => { commands.push('pause'); actual.playing = false; },
    play: async () => { commands.push('play'); actual.playing = true; },
    seek: async (n) => { commands.push(['seek', n]); actual.position = n; },
    rate: async (n) => { commands.push(['rate', n]); actual.rate = n; },
  };
  const engine = new SyncEngine({ player, send: (msg) => controls.push(msg), now: () => now, log: () => {} });
  const state = (extra = {}) => ({ playing: false, position: 20, updatedAt: now, revision: 0, ...extra });
  return { engine, commands, controls, state, actual,
    advance(ms) { actual.position += actual.playing ? ms / 1000 * actual.rate : 0; now += ms; },
  };
}

test('remote play/pause and seek apply without echo', async () => {
  const s = setup();
  s.engine.receive(s.state()); await s.engine.tick();
  s.engine.receive(s.state({ playing: true, position: 100, revision: 1 }));
  await s.engine.tick();
  assert.equal(s.actual.playing, true); assert.equal(s.actual.position, 100);
  s.advance(300); await s.engine.tick();
  s.advance(1500); await s.engine.tick();
  assert.deepEqual(s.controls, []);
  s.engine.receive(s.state({ playing: false, position: 110, revision: 2 }));
  await s.engine.tick();
  assert.equal(s.actual.position, 110); assert.equal(s.actual.playing, false);
});

test('local toggles and seeks publish once and wait for acknowledgment', async () => {
  const s = setup(); s.engine.receive(s.state()); await s.engine.tick();
  s.advance(1500); s.actual.playing = true; await s.engine.tick();
  assert.equal(s.controls[0].action, 'play');
  s.advance(300); await s.engine.tick(); assert.equal(s.controls.length, 1);
  s.engine.receive(s.state({ playing: true, position: s.actual.position, revision: 1 }));
  await s.engine.tick(); s.advance(1500); s.actual.position = 80; await s.engine.tick();
  assert.equal(s.controls[1].action, 'seek'); assert.equal(s.controls[1].position, 80);
});

test('small drift nudges speed then restores normal rate', async () => {
  const s = setup();
  s.actual.playing = true;
  s.engine.receive(s.state({ playing: true }));
  await s.engine.tick();
  s.commands.length = 0;
  s.engine.receive(s.state({ playing: true, position: 20.5 }));
  await s.engine.tick(); assert.equal(s.actual.rate, 1.03);
  s.actual.position = 20.5;
  await s.engine.tick(); assert.equal(s.actual.rate, 1);
  assert.equal(s.commands.some((c) => Array.isArray(c) && c[0] === 'seek'), false);
});

test('large drift seeks, clocks compensate, and reconnect replaces stale state', async () => {
  const s = setup();
  s.engine.clock(99_900, 110_000, 100_100);
  s.engine.receive(s.state({ playing: true, position: 10, updatedAt: 100_000 }));
  await s.engine.tick();
  assert.equal(s.actual.position, 20); assert.equal(s.actual.playing, true);
  s.engine.reset();
  s.engine.receive(s.state({ playing: false, position: 90 }));
  await s.engine.tick(); assert.equal(s.actual.position, 90);
  assert.equal(s.controls.length, 0);
});

test('media checks and extrapolation', () => {
  assert.equal(positionAt({ playing: true, position: 5, updatedAt: 1000 }, 3500), 7.5);
  assert.equal(positionAt({ playing: false, position: 5, updatedAt: 1000 }, 3500), 5);
  assert.equal(mediaMismatch({ size: 5, duration: 600 }, { size: 5, duration: 600.5 }), false);
  assert.equal(mediaMismatch({ size: 5, duration: 600 }, { size: 6, duration: 600 }), true);
});
