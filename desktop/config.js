import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { validateConnection } from '../src/connection.js';

export { validateConnection };

export async function loadConnection({ packaged, resourcesPath, root, env = process.env }) {
  // Packaged apps ignore runtime overrides and use their embedded destination.
  const file = packaged ? join(resourcesPath, 'client-config.json') : env.MOVIESYNC_CLIENT_CONFIG || join(root, 'client.config.json');
  try {
    const input = JSON.parse(await readFile(file, 'utf8'));
    return input === null ? null : validateConnection(input);
  } catch (error) {
    if (!packaged && error.code === 'ENOENT' && env.ROOM_SECRET) {
      return validateConnection({ server: env.MOVIESYNC_SERVER || 'ws://localhost:3000', room: env.MOVIESYNC_ROOM || 'movie-night', secret: env.ROOM_SECRET });
    }
    throw error;
  }
}
