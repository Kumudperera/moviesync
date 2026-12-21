import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { WebSocket } from 'ws';
import { validateConnection } from './config.js';

// Connection details people enter in the app. The secret is encrypted with the
// operating system's protection (DPAPI on Windows, Keychain on macOS) and never
// returned to the renderer.
export class ConnectionStore {
  constructor({ file, safeStorage }) { Object.assign(this, { file, safeStorage }); }
  async loadServer() {
    let saved;
    try { saved = JSON.parse(await readFile(this.file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
    // The address is not sensitive. Reading it must not decrypt the password
    // or trigger Keychain access before someone explicitly connects.
    return validateConnection({ server: saved.server, room: 'discovery', secret: 'connection-discovery' }).server;
  }
  async load() {
    let saved;
    try { saved = JSON.parse(await readFile(this.file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    const secret = this.safeStorage.decryptString(Buffer.from(saved.secret, 'base64'));
    return validateConnection({ server: saved.server, room: saved.room, secret });
  }
  async save(connection) {
    const valid = validateConnection(connection);
    if (!this.safeStorage.isEncryptionAvailable()) throw new Error('This computer can’t store the secret securely, so it wasn’t saved.');
    const secret = this.safeStorage.encryptString(valid.secret).toString('base64');
    const temporary = `${this.file}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(temporary, JSON.stringify({ server: valid.server, room: valid.room, secret }), { mode: 0o600 });
    await rename(temporary, this.file);
    return valid;
  }
  async clear() { await rm(this.file, { force: true }); }
}

// Invite codes carry the whole connection so a partner can paste one line.
// They contain the secret, so they should be shared privately.
const INVITE_PREFIX = 'moviesync1.';
export function encodeInvite(connection) {
  const { server, room, secret } = validateConnection(connection);
  return INVITE_PREFIX + Buffer.from(JSON.stringify({ server, room, secret })).toString('base64url');
}
export function decodeInvite(code) {
  const text = typeof code === 'string' ? code.trim() : '';
  if (!text.startsWith(INVITE_PREFIX) || text.length > 4096) throw new Error('That doesn’t look like a MovieSync invite code.');
  let input;
  try { input = JSON.parse(Buffer.from(text.slice(INVITE_PREFIX.length), 'base64url').toString('utf8')); }
  catch { throw new Error('That invite code is incomplete. Ask for it again.'); }
  return validateConnection(input);
}

// Checks room credentials without occupying a viewer slot.
export function testConnection({ server, room, secret }, { timeout = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const ws = new WebSocket(server, { handshakeTimeout: timeout, maxPayload: 8192 });
    const finish = (error) => {
      if (settled) return;
      settled = true; clearTimeout(timer); ws.terminate();
      error ? reject(error) : resolve();
    };
    const timer = setTimeout(() => finish(new Error('The server didn’t answer. Check the address and try again.')), timeout);
    ws.on('open', () => ws.send(JSON.stringify({ type: room ? 'authenticate' : 'join', secret, room: room || 'connection-check', media: null, initial: null })));
    ws.on('close', (code) => {
      if (code === 4002 && !room) finish();
      else if (code === 4003) finish(new Error('The server rejected this secret. Check the room name and password.'));
      else finish(new Error('The server closed the connection. Check the address and try again.'));
    });
    ws.on('message', (raw) => {
      try { if (JSON.parse(raw.toString()).type === 'authenticated') return finish(); } catch { /* Invalid response. */ }
      finish(new Error('That address isn’t a MovieSync server.'));
    });
    ws.on('error', () => finish(new Error('Couldn’t reach the server. Check the address and your internet connection.')));
  });
}

// Fetch names through the main process; credentials never enter this response.
export async function listRooms(server, { timeout = 8000 } = {}) {
  const connection = validateConnection({ server, room: 'discovery', secret: 'connection-discovery' });
  const url = new URL(connection.server);
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  url.pathname = '/rooms';
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeout), redirect: 'error' });
    if (!response.ok) throw new Error('Unavailable');
    const data = await response.json();
    if (!Array.isArray(data.rooms) || data.rooms.length > 10000 || data.rooms.some((name) => typeof name !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(name))) throw new Error('Invalid room list');
    return [...new Set(data.rooms)].sort();
  } catch { throw new Error('Couldn’t load rooms. Check the server address and try again.'); }
}
