import { validateConnection } from '../../src/connection.js';

// Saves the connection people enter. The server and room go in ordinary app
// preferences; the secret goes in secure storage (the iOS Keychain or the
// Android Keystore), and is only read back when joining a room.
export class ConnectionStore {
  constructor({ preferences, secure }) { Object.assign(this, { preferences, secure }); }
  async load() {
    const { value } = await this.preferences.get({ key: 'connection' });
    if (!value) return null;
    let secret;
    try { ({ value: secret } = await this.secure.get({ key: 'secret' })); }
    catch { return null; } // The secret is gone (for example after a restore to a new phone).
    const saved = JSON.parse(value);
    return validateConnection({ server: saved.server, room: saved.room, secret });
  }
  async save(connection) {
    const valid = validateConnection(connection);
    await this.secure.set({ key: 'secret', value: valid.secret });
    await this.preferences.set({ key: 'connection', value: JSON.stringify({ server: valid.server, room: valid.room }) });
    return valid;
  }
  async clear() {
    await this.preferences.remove({ key: 'connection' });
    await this.secure.remove({ key: 'secret' }).catch(() => {});
  }
}
