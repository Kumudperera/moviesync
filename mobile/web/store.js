import { validateConnection } from '../../src/connection.js';

// Remembers only the server address, like the desktop app: every launch starts
// disconnected, and people choose a room and enter its password to connect.
// The password stays in memory and is never written to the phone.
export class ConnectionStore {
  constructor({ preferences }) { this.preferences = preferences; }
  async loadServer() {
    const { value } = await this.preferences.get({ key: 'server' });
    if (!value) return '';
    try { return validateConnection({ server: value, room: 'discovery', secret: 'connection-discovery' }).server; }
    catch { return ''; }
  }
  async saveServer(server) {
    const valid = validateConnection({ server, room: 'discovery', secret: 'connection-discovery' }).server;
    await this.preferences.set({ key: 'server', value: valid });
    return valid;
  }
  async clear() { await this.preferences.remove({ key: 'server' }); }
}
