import { mkdtemp, mkdir, access, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const VLC_VERSION = '3.0.24';
export async function acquireVlc(arch) {
  const cache = join(tmpdir(), `moviesync-vlc-${VLC_VERSION}`, arch);
  const bundle = join(cache, 'VLC.app');
  try { await access(join(bundle, 'Contents', 'MacOS', 'VLC')); await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]); return bundle; }
  catch { /* Populate a fresh, verified cache below. */ }
  await mkdir(cache, { recursive: true });
  const temporary = await mkdtemp(join(tmpdir(), 'moviesync-vlc-download-'));
  const mount = join(temporary, 'mount');
  let mounted = false;
  try {
    const name = `vlc-${VLC_VERSION}-${arch === 'arm64' ? 'arm64' : 'intel64'}.dmg`;
    const base = `https://download.videolan.org/videolan/vlc/${VLC_VERSION}/macosx/${name}`;
    console.log(`Downloading official VLC ${VLC_VERSION} (${arch})…`);
    const dmg = join(temporary, name);
    const options = ['--fail', '--location', '--silent', '--show-error', '--connect-timeout', '15', '--max-time', '180', '--retry', '2'];
    const [, checksum] = await Promise.all([
      run('/usr/bin/curl', [...options, base, '--output', dmg]),
      run('/usr/bin/curl', [...options, `${base}.sha256`]),
    ]);
    const bytes = await readFile(dmg);
    const expected = checksum.stdout.match(/\b[a-f0-9]{64}\b/i)?.[0].toLowerCase();
    if (!expected || createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error('VLC checksum verification failed.');
    console.log('VLC download checksum verified.');
    await mkdir(mount);
    await run('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, dmg]); mounted = true;
    await rm(bundle, { recursive: true, force: true });
    // VLC signs its headers/JARs using extended attributes. Preserve these;
    // stripping all xattrs invalidates the original application's signature.
    await run('/usr/bin/ditto', ['--noqtn', join(mount, 'VLC.app'), bundle]);
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
    return bundle;
  } finally {
    if (mounted) await run('/usr/bin/hdiutil', ['detach', mount]);
    await rm(temporary, { recursive: true, force: true });
  }
}
