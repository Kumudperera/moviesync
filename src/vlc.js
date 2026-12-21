import { spawn } from 'node:child_process';
import { access, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { existsSync } from 'node:fs';
import { join, posix } from 'node:path';
import net from 'node:net';

const macVlcApp = '/Applications/VLC.app';

// Resolves a VLC location to its executable. On macOS the location is a
// VLC.app bundle. On Windows it may be vlc.exe itself or the folder holding it.
export function vlcBinary(location, platform = process.platform) {
  if (platform === 'darwin') return join(location, 'Contents', 'MacOS', 'VLC');
  if (platform === 'win32' && !/\.exe$/i.test(location)) return join(location, 'vlc.exe');
  return location;
}

export function defaultVlcBinary(platform = process.platform, env = process.env) {
  if (platform === 'win32') {
    const candidates = [env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432]
      .filter(Boolean).map((folder) => join(folder, 'VideoLAN', 'VLC', 'vlc.exe'));
    return candidates.find((file) => existsSync(file)) ?? candidates[0] ?? 'C:\\Program Files\\VideoLAN\\VLC\\vlc.exe';
  }
  if (platform === 'darwin') return vlcBinary(macVlcApp, platform);
  // Linux: the VLC from the system's package manager or Snap, found on PATH.
  const candidates = [...(env.PATH || '').split(':').filter((folder) => folder.startsWith('/')), '/usr/bin', '/snap/bin']
    .map((folder) => posix.join(folder, 'vlc'));
  return candidates.find((file) => existsSync(file)) ?? '/usr/bin/vlc';
}

export class VlcPlayer {
  constructor({ port, password }) {
    this.url = `http://127.0.0.1:${port}/requests/status.json`;
    this.authorization = `Basic ${Buffer.from(`:${password}`).toString('base64')}`;
  }
  async request(command, val) {
    const url = new URL(this.url);
    if (command) url.searchParams.set('command', command);
    if (val !== undefined) url.searchParams.set('val', String(val));
    const response = await fetch(url, {
      headers: { Authorization: this.authorization }, signal: AbortSignal.timeout(2500), redirect: 'error',
    });
    if (!response.ok) throw new Error(`VLC HTTP returned ${response.status}`);
    return response.json();
  }
  async status() {
    const data = await this.request();
    const duration = Number(data.length);
    this.duration = duration;
    const fraction = Number(data.position);
    return {
      playing: data.state === 'playing',
      position: duration > 0 && Number.isFinite(fraction) ? fraction * duration : Number(data.time || 0),
      duration, rate: Number(data.rate || 1), stopped: data.state === 'stopped',
      itemId: data.currentplid,
    };
  }
  play() { return this.request('pl_forceresume'); }
  pause() { return this.request('pl_forcepause'); }
  async seek(seconds) {
    if (!(this.duration > 0)) await this.status();
    if (!(this.duration > 0)) throw new Error('Cannot seek without a loaded movie.');
    // VLC 3's time parser reads "12.345" as 345 seconds. Its percentage
    // parser supports decimals, so use that to preserve fractional seconds.
    return this.request('seek', `${Math.min(100, Math.max(0, seconds) / this.duration * 100).toFixed(7)}%`);
  }
  rate(value) { return this.request('rate', value); }
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export async function launchVlc(file, { binary = defaultVlcBinary(), signal } = {}) {
  signal?.throwIfAborted();
  const info = await stat(file);
  if (!info.isFile()) throw new Error('The movie path must point to a file.');
  await access(binary).catch(() => {
    throw new Error({
      win32: 'VLC was not found. Install VLC from videolan.org or pass --vlc "C:\\path\\to\\vlc.exe".',
      darwin: 'VLC was not found. Install VLC in /Applications or pass --vlc /path/to/VLC.',
    }[process.platform] ?? 'VLC was not found. Install it with your package manager (for example: sudo apt install vlc) or pass --vlc /path/to/vlc.');
  });
  const port = await freePort();
  const password = randomBytes(24).toString('hex');
  signal?.throwIfAborted();
  const player = new VlcPlayer({ port, password });
  const child = spawn(binary, [
    '--ignore-config', '--no-metadata-network-access',
    '--extraintf=http', '--http-host=127.0.0.1', `--http-port=${port}`,
    `--http-password=${password}`, '--no-loop', '--no-repeat', '--start-paused', '--no-video-title-show', file,
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let diagnostics = '';
  child.stderr.on('data', (chunk) => { diagnostics = (diagnostics + chunk.toString()).slice(-4000); });
  let launchError;
  child.on('error', (error) => { launchError = error; });
  const abort = () => child.kill();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    for (let i = 0; i < 60; i++) {
      signal?.throwIfAborted();
      if (launchError) throw launchError;
      if (child.exitCode !== null) throw new Error(`VLC exited before opening the movie. ${diagnostics.replaceAll(password, '[redacted]').trim()}`);
      try {
        const status = await player.status();
        if (status.duration > 0) {
          // VLC can briefly report paused before its decoder finishes opening,
          // then start playback. Wait for a stable pause before joining a room.
          let pausedSince = Date.now();
          for (let attempt = 0; attempt < 40; attempt++) {
            signal?.throwIfAborted();
            await player.pause();
            const ready = await player.status();
            if (ready.playing) pausedSince = Date.now();
            else if (Date.now() - pausedSince >= 1000) {
              await player.seek(0);
              signal?.throwIfAborted();
              return { player, child, media: { duration: status.duration, size: info.size } };
            }
            await delay(100);
          }
          throw new Error('VLC did not pause during startup.');
        }
      } catch { /* VLC is still starting its HTTP interface. */ }
      await delay(250);
    }
    throw new Error('VLC did not open the movie within 15 seconds. Check that VLC can play this file.');
  } catch (error) { child.kill(); throw error; }
  finally { signal?.removeEventListener('abort', abort); }
}
