import { SyncEngine } from '../../src/sync.js';

// The browser version of src/agent.js: the same join, ping and sync loop over
// the WebSocket built into the phone's web view instead of the `ws` package.
// Close codes the relay uses for problems that retrying won't fix.
const FATAL = [4002, 4003, 4008, 4009];

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    signal?.addEventListener('abort', stop, { once: true });
  });
}

export async function runAgent({ url, room, secret, player, media, signal, log = () => {}, onEvent = () => {},
  WebSocketImpl = globalThis.WebSocket }) {
  let retries = 0;
  while (!signal.aborted) {
    onEvent({ type: 'connecting' });
    let fatal;
    const ws = new WebSocketImpl(url);
    const open = () => ws.readyState === WebSocketImpl.OPEN;
    const engine = new SyncEngine({ player, log, send: (message) => {
      if (!open()) throw new Error('Relay disconnected.');
      ws.send(JSON.stringify(message));
    } });
    let joined = false;
    let pendingState;
    let lastPong = Date.now();
    let pingTimer;
    let peers;
    let closed = false;
    const terminate = () => { try { ws.close(); } catch { /* Already closing. */ } };
    signal.addEventListener('abort', terminate, { once: true });
    // A web view has no handshake timeout option, so give up on a silent server ourselves.
    const handshake = setTimeout(() => { if (!joined) terminate(); }, 10_000);
    const ended = new Promise((resolve) => {
      ws.addEventListener('close', (event) => {
        closed = true;
        if (FATAL.includes(event.code)) fatal = new Error(event.reason);
        resolve();
      }, { once: true });
    });
    ws.addEventListener('open', async () => {
      try {
        const initial = await player.status();
        if (open()) ws.send(JSON.stringify({ type: 'join', room, secret, media, initial: { playing: initial.playing, position: initial.position } }));
      } catch (error) { log(error.message); terminate(); }
    });
    ws.addEventListener('message', (event) => {
      try {
        if (typeof event.data !== 'string' || event.data.length > 8192) throw new Error('Unexpected message');
        const message = JSON.parse(event.data);
        if (message.type === 'joined') {
          joined = true; retries = 0;
          onEvent({ type: 'joined', room });
          log(`Joined ${room}.`);
          const ping = () => {
            if (Date.now() - lastPong > 15_000) return terminate();
            if (open()) ws.send(JSON.stringify({ type: 'ping', sentAt: Date.now() }));
          };
          ping(); pingTimer = setInterval(ping, 2000);
        } else if (message.type === 'pong') {
          lastPong = Date.now(); engine.clock(message.sentAt, message.serverTime);
        } else if (message.type === 'state') {
          pendingState = message.state;
          if (message.peers !== peers) {
            peers = message.peers;
            onEvent({ type: 'peers', count: peers });
          }
        } else if (message.type === 'warning') {
          log(`Warning: ${message.message}`);
          onEvent({ type: 'warning', message: message.message });
        }
      } catch { ws.close(4002, 'Invalid relay response'); }
    });
    try {
      while (!signal.aborted && !closed) {
        if (joined) {
          if (pendingState) { engine.receive(pendingState); pendingState = null; }
          const playback = await engine.tick();
          onEvent({ type: 'playback', playing: playback.playing, position: playback.position, duration: playback.duration });
        }
        await delay(300, signal);
      }
    } catch (error) {
      if (!signal.aborted) log(`Connection interrupted: ${error.message}`);
    } finally {
      clearTimeout(handshake);
      clearInterval(pingTimer);
      signal.removeEventListener('abort', terminate);
      terminate();
      await ended;
      await player.rate(1).catch(() => {});
    }
    if (fatal) throw fatal;
    if (signal.aborted) break;
    const backoff = Math.min(10_000, 500 * 2 ** retries++);
    onEvent({ type: 'disconnected', retryIn: backoff });
    log(`Relay disconnected. Retrying in ${(backoff / 1000).toFixed(1)}s…`);
    await delay(backoff, signal).catch(() => {});
  }
}

// Checks a room's password without taking a viewer's place in it: the relay
// answers "authenticated" and closes. Without a room, this uses the older check
// that only tests the server's shared secret.
export function testConnection({ server, room, secret }, { timeout = 8000, WebSocketImpl = globalThis.WebSocket } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let ws;
    const finish = (error) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      try { ws?.close(); } catch { /* Already closed. */ }
      error ? reject(error) : resolve();
    };
    const timer = setTimeout(() => finish(new Error('The server didn’t answer. Check the address and try again.')), timeout);
    try { ws = new WebSocketImpl(server); } catch { return finish(new Error('Couldn’t reach the server. Check the address and your internet connection.')); }
    ws.addEventListener('open', () => ws.send(JSON.stringify({ type: room ? 'authenticate' : 'join', secret, room: room || 'connection-check', media: null, initial: null })));
    ws.addEventListener('close', (event) => {
      if (event.code === 4002 && !room) finish();
      else if (event.code === 4003) finish(new Error('The server rejected this secret. Check the room name and password.'));
      else if (event.code === 1006) finish(new Error('Couldn’t reach the server. Check the address and your internet connection.'));
      else finish(new Error('The server closed the connection. Check the address and try again.'));
    });
    ws.addEventListener('message', (event) => {
      try { if (JSON.parse(event.data).type === 'authenticated') return finish(); } catch { /* Invalid response. */ }
      finish(new Error('That address isn’t a MovieSync server.'));
    });
  });
}
