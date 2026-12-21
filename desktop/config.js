import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { validateConnection } from '../src/connection.js';

export { validateConnection };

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
