import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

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

// Configuration supplies an address only. Choosing a room and authenticating
// always happens explicitly in the app, including when old config has secrets.
export async function loadServer({ packaged, resourcesPath, root, env = process.env }) {
  const file = packaged ? join(resourcesPath, 'client-config.json') : env.MOVIESYNC_CLIENT_CONFIG || join(root, 'client.config.json');
  let input;
  try { input = JSON.parse(await readFile(file, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    input = !packaged && env.MOVIESYNC_SERVER ? { server: env.MOVIESYNC_SERVER } : null;
  }
  if (!input) return '';
  return validateConnection({ server: input.server, room: 'discovery', secret: 'connection-discovery' }).server;
}
