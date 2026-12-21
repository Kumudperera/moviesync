import { randomBytes } from 'node:crypto';
import { editRooms, passwordRecord, readRooms } from './rooms.js';

try {
  // Railway SSH starts as root; write as the same user as the relay so
  // private registry files remain readable after an administrator edits them.
  if (process.getuid?.() === 0 && process.env.RAILWAY_ENVIRONMENT_ID) {
    process.setgid('node'); process.setuid('node');
  }
  try { process.loadEnvFile(); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const [action, name] = process.argv.slice(2);
  const file = process.env.ROOMS_FILE;
  if (!file) throw new Error('Set ROOMS_FILE to the persistent registry path.');
  if (action === 'list') {
    for (const room of (await readRooms(file)).rooms) console.log(room.name);
  } else if (['add', 'password', 'delete'].includes(action) && name) {
    let password;
    if (action !== 'delete') {
      // Generated credentials avoid secrets in shell history and process arguments.
      password = randomBytes(24).toString('base64url');
    }
    await editRooms(file, async (rooms) => {
      const index = rooms.findIndex((room) => room.name === name);
      if (action === 'add' && index !== -1) throw new Error('Room already exists.');
      if (action !== 'add' && index === -1) throw new Error('Room does not exist.');
      if (action === 'delete') rooms.splice(index, 1);
      else {
        const record = await passwordRecord(name, password);
        if (index === -1) rooms.push(record); else rooms[index] = record;
      }
    });
    console.log(`Room ${name}: ${action === 'delete' ? 'deleted' : 'saved'}.`);
    if (password) console.log(`Password (share privately): ${password}`);
    if (password && process.env.RAILWAY_PUBLIC_DOMAIN) {
      const connection = { server: `wss://${process.env.RAILWAY_PUBLIC_DOMAIN}/ws`, room: name, secret: password };
      console.log(`Invite: moviesync1.${Buffer.from(JSON.stringify(connection)).toString('base64url')}`);
    }
  } else throw new Error('Usage: node src/rooms-cli.js <list|add NAME|password NAME|delete NAME>');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
