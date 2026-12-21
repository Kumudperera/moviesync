import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { WebSocket } from 'ws';
import { validateConnection } from './config.js';

// Connection details people enter in the app. The secret is encrypted with the
// operating system's protection (DPAPI on Windows, Keychain on macOS, the
// desktop keyring on Linux) and never returned to the renderer.
//
// Linux computers without a keyring can't do that. There the secret falls back
// to Electron's built-in key ("basic" protection): scrambled on disk, but not
// protected from someone who can read the user's files. `protection` records
// which one was used so the app can say so.
export class ConnectionStore {
  constructor({ file, safeStorage, platform = process.platform }) {
    Object.assign(this, { file, safeStorage, platform });
    this.protection = null;
  }
  useBasicProtection() {
    if (this.platform !== 'linux' || typeof this.safeStorage.setUsePlainTextEncryption !== 'function') return false;
    this.safeStorage.setUsePlainTextEncryption(true);
    return true;
  }
  async load() {
    let saved;
    try { saved = JSON.parse(await readFile(this.file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    if (saved.protection === 'basic') this.useBasicProtection();
    const secret = this.safeStorage.decryptString(Buffer.from(saved.secret, 'base64'));
    this.protection = saved.protection === 'basic' ? 'basic' : 'system';
    return validateConnection({ server: saved.server, room: saved.room, secret });
  }
  async save(connection) {
    const valid = validateConnection(connection);
    let protection = 'system';
    if (!this.safeStorage.isEncryptionAvailable() && this.useBasicProtection()) protection = 'basic';
    if (!this.safeStorage.isEncryptionAvailable()) throw new Error('This computer can’t store the secret securely, so it wasn’t saved.');
    const secret = this.safeStorage.encryptString(valid.secret).toString('base64');
    const temporary = `${this.file}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(temporary, JSON.stringify({ server: valid.server, room: valid.room, secret, protection }), { mode: 0o600 });
    await rename(temporary, this.file);
    this.protection = protection;
    return valid;
  }
  async clear() { await rm(this.file, { force: true }); this.protection = null; }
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

// Checks the address and secret without joining or creating a room: the relay
// checks the secret first, then rejects this deliberately incomplete join.
export function testConnection({ server, secret }, { timeout = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const ws = new WebSocket(server, { handshakeTimeout: timeout, maxPayload: 8192 });
    const finish = (error) => {
      if (settled) return;
      settled = true; clearTimeout(timer); ws.terminate();
      error ? reject(error) : resolve();
    };
    const timer = setTimeout(() => finish(new Error('The server didn’t answer. Check the address and try again.')), timeout);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'join', secret, room: 'connection-check', media: null, initial: null })));
    ws.on('close', (code) => {
      if (code === 4002) finish();
      else if (code === 4003) finish(new Error('The server rejected this secret. Check that it matches the server’s ROOM_SECRET.'));
      else finish(new Error('The server closed the connection. Check the address and try again.'));
    });
    ws.on('message', () => finish(new Error('That address isn’t a MovieSync server.')));
    ws.on('error', () => finish(new Error('Couldn’t reach the server. Check the address and your internet connection.')));
  });
}
