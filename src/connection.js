// Connection settings and invite codes, shared by the desktop and mobile apps.
// This file must run in Node and in a browser, so it uses no Node modules.

export function validateConnection(input) {
  if (!input || typeof input !== 'object') throw new Error('Client connection configuration is missing.');
  const { server, room, secret } = input;
  if (typeof server !== 'string' || server.length > 2048) throw new Error('Enter a valid relay address.');
  let url;
  try { url = new URL(server.trim()); } catch { throw new Error('Enter a relay address such as wss://your-service.up.railway.app.'); }
  if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !['/', '/ws'].includes(url.pathname)) {
    throw new Error('Use a ws:// or wss:// relay address without credentials, query parameters, or extra paths.');
  }
  if (url.protocol === 'ws:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('Remote relay addresses must begin with wss://.');
  }
  if (typeof room !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(room)) {
    throw new Error('Use a room name with 1–64 letters, numbers, underscores, or hyphens.');
  }
  if (typeof secret !== 'string' || secret.length < 16 || secret.length > 512) {
    throw new Error('The room secret must contain 16–512 characters.');
  }
  url.pathname = '/ws';
  return { server: url.href, room, secret };
}

function toBase64Url(text) {
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
function fromBase64Url(text) {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

// Invite codes carry the whole connection so a partner can paste one line.
// They contain the secret, so they should be shared privately.
const INVITE_PREFIX = 'moviesync1.';
export function encodeInvite(connection) {
  const { server, room, secret } = validateConnection(connection);
  return INVITE_PREFIX + toBase64Url(JSON.stringify({ server, room, secret }));
}
export function decodeInvite(code) {
  const text = typeof code === 'string' ? code.trim() : '';
  if (!text.startsWith(INVITE_PREFIX) || text.length > 4096) throw new Error('That doesn’t look like a MovieSync invite code.');
  let input;
  try { input = JSON.parse(fromBase64Url(text.slice(INVITE_PREFIX.length))); }
  catch { throw new Error('That invite code is incomplete. Ask for it again.'); }
  return validateConnection(input);
}
