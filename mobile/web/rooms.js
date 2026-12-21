import { validateConnection } from '../../src/connection.js';

// Loads the room names a server offers (GET /rooms), checked the same way as
// desktop/settings.js. `get(url)` returns { status, data }; the app passes the
// phone's native HTTP client, which isn't limited by the web view's
// cross-origin rules the way fetch() is.
export const fetchJson = async (url, timeout) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout), redirect: 'error' });
  return { status: response.status, data: await response.json() };
};

export async function listRooms(server, { get = fetchJson, timeout = 8000 } = {}) {
  const connection = validateConnection({ server, room: 'discovery', secret: 'connection-discovery' });
  const url = new URL(connection.server);
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  url.pathname = '/rooms';
  try {
    const { status, data } = await get(url.href, timeout);
    if (status !== 200) throw new Error('Unavailable');
    if (!Array.isArray(data?.rooms) || data.rooms.length > 10000 || data.rooms.some((name) => typeof name !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(name))) throw new Error('Invalid room list');
    return [...new Set(data.rooms)].sort();
  } catch { throw new Error('Couldn’t load rooms. Check the server address and try again.'); }
}
