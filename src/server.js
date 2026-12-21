import http from 'node:http';
import { timingSafeEqual, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { initializeRooms, readRooms, verifyRoom } from './rooms.js';
import { MAX_MESSAGE_BYTES, validPlayback, validMedia, mediaMismatch } from './protocol.js';

const send = (ws, value) => {
  if (ws.readyState !== WebSocket.OPEN) return;
  if (ws.bufferedAmount > 64 * 1024) return ws.terminate();
  ws.send(JSON.stringify(value));
};

export function createRelay({ secret, roomTtl = 30 * 60_000, maxRooms = 100, roomsFile, defaultRoom = 'movie-night' } = {}) {
  if (!roomsFile && (!secret || secret.length < 16)) throw new Error('ROOM_SECRET must contain at least 16 characters.');
  const secretBuffer = Buffer.from(secret || '');
  let pendingAuth = 0;
  let authTokens = 20;
  let authRefill = Date.now();
  const rooms = new Map();
  const server = http.createServer(async (req, res) => {
    const reply = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(value));
    };
    if (req.method !== 'GET') return reply(405, { error: 'Method not allowed' });
    if (req.url === '/health') return reply(200, { ok: true });
    if (req.url === '/rooms') {
      try {
        // Discovery exposes only names. Credentials and playback stay private.
        const names = roomsFile ? (await readRooms(roomsFile)).rooms.map((room) => room.name) : [...new Set([defaultRoom, ...rooms.keys()])];
        return reply(200, { rooms: names.sort() });
      } catch { return reply(503, { error: 'Room list unavailable' }); }
    }
    reply(404, { error: 'Not found' });
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: false });
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/ws' || wss.clients.size >= 200) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });
  function snapshot(ws) {
    send(ws, { type: 'state', state: ws.room.state, peers: ws.room.clients.size });
  }
  function broadcast(room) { for (const peer of room.clients) snapshot(peer); }

  wss.on('connection', (ws) => {
    ws.id = randomUUID();
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    const deadline = setTimeout(() => ws.close(4001, 'Join timed out'), 5000);
    ws.on('error', () => {});
    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (!msg || typeof msg !== 'object') throw new Error('Invalid message');
        const now = Date.now();
        if (ws.windowStart === undefined || now - ws.windowStart > 1000) {
          ws.windowStart = now; ws.messageCount = 0;
        }
        if (++ws.messageCount > 30) return ws.close(4008, 'Too many messages');
        if (!ws.room) {
          if (ws.authenticating) return ws.close(4008, 'Authentication in progress');
          const elapsed = (now - authRefill) / 1000;
          authTokens = Math.min(20, authTokens + elapsed * 2); authRefill = now;
          if (pendingAuth >= 4 || authTokens < 1) return ws.close(4008, 'Try again shortly');
          authTokens--; pendingAuth++; ws.authenticating = true;
          let authorized;
          try {
            const candidate = Buffer.from(typeof msg.secret === 'string' ? msg.secret : '');
            // Preserve connection checks from older apps for the migrated room.
            const legacyProbe = msg.type === 'join' && msg.room === 'connection-check' && msg.media === null && msg.initial === null;
            authorized = roomsFile && !legacyProbe
              ? await verifyRoom(roomsFile, msg.room, msg.secret)
              : secretBuffer.length > 0 && candidate.length === secretBuffer.length && timingSafeEqual(candidate, secretBuffer);
          } finally { pendingAuth--; ws.authenticating = false; }
          if (ws.readyState !== WebSocket.OPEN) return;
          if (!['join', 'authenticate'].includes(msg.type) || !authorized) return ws.close(4003, 'Invalid room password');
          if (msg.type === 'authenticate') {
            clearTimeout(deadline);
            send(ws, { type: 'authenticated' });
            return ws.close(1000, 'Connection checked');
          }
          if (!/^[a-zA-Z0-9_-]{1,64}$/.test(msg.room ?? '') || !validMedia(msg.media) || !validPlayback(msg.initial)) {
            return ws.close(4002, 'Invalid join');
          }
          let room = rooms.get(msg.room);
          if (!room) {
            if (rooms.size >= maxRooms) return ws.close(4008, 'Server is full');
            room = { clients: new Set(), media: { size: msg.media.size, duration: msg.media.duration }, state: { playing: msg.initial.playing, position: msg.initial.position, updatedAt: now, setBy: ws.id, revision: 0 }, emptySince: null };
            rooms.set(msg.room, room);
          }
          // A fixed private room is reused for every movie. A new film must
          // start from its own initial state rather than the previous film's time.
          if (room.clients.size === 0 && mediaMismatch(room.media, msg.media)) {
            room.media = { size: msg.media.size, duration: msg.media.duration };
            room.state = { playing: msg.initial.playing, position: msg.initial.position, updatedAt: now, setBy: ws.id, revision: room.state.revision + 1 };
          }
          if (room.clients.size >= 2) return ws.close(4009, 'Room already has two viewers');
          clearTimeout(deadline);
          ws.room = room;
          ws.media = { size: msg.media.size, duration: msg.media.duration };
          room.emptySince = null;
          room.clients.add(ws);
          send(ws, { type: 'joined', clientId: ws.id, serverTime: now });
          for (const peer of room.clients) {
            if (peer !== ws && mediaMismatch(peer.media, ws.media)) {
              const warning = { type: 'warning', message: 'Movie duration or file size differs. Use the same release on both Macs.' };
              send(ws, warning); send(peer, warning);
            }
          }
          return broadcast(room);
        }
        if (msg.type === 'ping' && Number.isFinite(msg.sentAt)) {
          return send(ws, { type: 'pong', sentAt: msg.sentAt, serverTime: Date.now() });
        }
        if (msg.type !== 'control' || !validPlayback(msg) || !['play', 'pause', 'seek'].includes(msg.action)) {
          return ws.close(4002, 'Invalid control');
        }
        if (msg.baseRevision !== ws.room.state.revision) return snapshot(ws);
        ws.room.state = {
          playing: msg.playing, position: msg.position, updatedAt: now,
          setBy: ws.id, revision: ws.room.state.revision + 1,
        };
        broadcast(ws.room);
      } catch {
        ws.close(4002, 'Invalid message');
      }
    });
    ws.on('close', () => {
      clearTimeout(deadline);
      if (!ws.room) return;
      ws.room.clients.delete(ws);
      if (!ws.room.clients.size) ws.room.emptySince = Date.now();
      else broadcast(ws.room);
    });
  });
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false; ws.ping();
    }
  }, 15_000);
  const maintenance = setInterval(() => {
    for (const [key, room] of rooms) {
      if (room.emptySince !== null && Date.now() - room.emptySince > roomTtl) rooms.delete(key);
      else if (room.clients.size) broadcast(room);
    }
  }, 2000);
  heartbeat.unref(); maintenance.unref();
  return {
    server,
    rooms,
    async close() {
      clearInterval(heartbeat); clearInterval(maintenance);
      for (const ws of wss.clients) ws.terminate();
      await new Promise((resolve) => wss.close(resolve));
      if (server.listening) await new Promise((resolve) => server.close(resolve));
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    try { process.loadEnvFile(); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const roomsFile = process.env.ROOMS_FILE;
    if (roomsFile) {
      await initializeRooms(roomsFile, { name: process.env.INITIAL_ROOM, password: process.env.ROOM_SECRET });
      await readRooms(roomsFile);
    }
    const relay = createRelay({ secret: process.env.ROOM_SECRET, roomsFile });
    relay.server.listen(Number(process.env.PORT || 3000), '0.0.0.0', () => console.log('MovieSync relay is ready.'));
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await relay.close(); process.exit(0); });
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
