#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { moviesDirectoryLabel, resolveMovieFile } from '../src/movies.js';
import { defaultVlcBinary, launchVlc } from '../src/vlc.js';
import { runAgent } from '../src/agent.js';

const folder = moviesDirectoryLabel();
const computers = { darwin: 'Macs', win32: 'PCs' }[process.platform] ?? 'computers';
const help = `MovieSync — watch local movies together with VLC on macOS, Windows or Linux

Usage:
  npm run watch -- --file "movie.mkv" --room movie-night --server wss://your-relay.up.railway.app

Options:
  --file NAME      Movie inside ${folder} (required; subfolders allowed)
  --room CODE      Shared room code; letters, numbers, _ and - (or MOVIESYNC_ROOM)
  --server URL     Relay URL (or MOVIESYNC_SERVER; default ws://localhost:3000)
  --vlc PATH       VLC binary (default ${defaultVlcBinary()})
  --help          Show this help

Set ROOM_SECRET in the environment on both ${computers} and on the relay.
Place your movies in ${folder}. The launcher creates the folder if needed.
Node 22+ loads .env automatically when this CLI starts. Ctrl+C closes its VLC instance.
`;

async function main() {
  const { values } = parseArgs({ options: {
    file: { type: 'string' }, room: { type: 'string' }, server: { type: 'string' },
    vlc: { type: 'string' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) { console.log(help); return; }
  try { process.loadEnvFile(); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!['darwin', 'win32', 'linux'].includes(process.platform)) throw new Error('This launcher supports macOS, Windows and Linux.');
  const file = await resolveMovieFile(values.file);
  const room = values.room || process.env.MOVIESYNC_ROOM;
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(room ?? '')) throw new Error('Set --room to 1–64 letters, numbers, underscores, or hyphens.');
  const secret = process.env.ROOM_SECRET;
  if (!secret || secret.length < 16) throw new Error('Set ROOM_SECRET to the shared secret (at least 16 characters).');
  const url = new URL(values.server || process.env.MOVIESYNC_SERVER || 'ws://localhost:3000');
  if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !['/', '/ws'].includes(url.pathname)) {
    throw new Error('Use a ws:// or wss:// relay URL without credentials or query parameters.');
  }
  if (url.protocol === 'ws:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('Remote relays require wss:// to protect the room secret.');
  }
  url.pathname = '/ws';
  console.log('Opening movie in VLC…');
  const { player, child, media } = await launchVlc(file, { binary: values.vlc });
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  child.once('exit', stop);
  try {
    console.log(`Movie: ${(media.duration / 60).toFixed(1)} minutes. Connecting…`);
    await runAgent({ url: url.href, room, secret, player, media, signal: controller.signal });
  } finally {
    controller.abort();
    child.kill();
    process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);
  }
}

main().catch((error) => { console.error(`MovieSync: ${error.message}`); process.exitCode = 1; });
