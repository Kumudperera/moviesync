import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomBytes, scrypt as derive, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(derive);
export const validRoom = (name) => typeof name === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(name);
export const validPassword = (value) => typeof value === 'string' && value.length >= 16 && value.length <= 512;

export async function readRooms(file) {
  const data = JSON.parse(await readFile(file, 'utf8'));
  if (data.version !== 1 || !Array.isArray(data.rooms)) throw new Error('Invalid room registry.');
  const names = new Set();
  for (const room of data.rooms) {
    if (!validRoom(room.name) || names.has(room.name) || !/^[a-f0-9]{32}$/.test(room.salt) || !/^[a-f0-9]{64}$/.test(room.passwordHash)) throw new Error('Invalid room registry.');
    names.add(room.name);
  }
  return data;
}

export async function editRooms(file, change) {
  await mkdir(dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  // Exclusive lock covers all CLI processes and startup migration. Fail rather
  // than silently overwrite a concurrent edit. No automatic stale-lock removal.
  await mkdir(lock);
  const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    let data;
    try { data = await readRooms(file); }
    catch (error) { if (error.code !== 'ENOENT') throw error; data = { version: 1, rooms: [] }; }
    await change(data.rooms);
    await writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600, flush: true });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
    await rm(lock, { recursive: true });
  }
}

export async function passwordRecord(name, password) {
  if (!validRoom(name)) throw new Error('Room names need 1–64 letters, numbers, underscores, or hyphens.');
  if (!validPassword(password)) throw new Error('Room passwords need 16–512 characters.');
  const salt = randomBytes(16).toString('hex');
  const passwordHash = (await scrypt(password, salt, 32)).toString('hex');
  return { name, salt, passwordHash, createdAt: new Date().toISOString() };
}

export async function verifyRoom(file, name, password) {
  if (!validRoom(name) || !validPassword(password)) return false;
  const room = (await readRooms(file)).rooms.find((entry) => entry.name === name);
  // Unknown names still perform the password derivation.
  const candidate = await scrypt(password, room?.salt ?? '00000000000000000000000000000000', 32);
  return Boolean(room) && timingSafeEqual(candidate, Buffer.from(room.passwordHash, 'hex'));
}

export async function initializeRooms(file, { name, password } = {}) {
  try { await readRooms(file); return; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await editRooms(file, async (rooms) => {
    if (name && !rooms.some((room) => room.name === name)) rooms.push(await passwordRecord(name, password));
  });
}
