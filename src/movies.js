import { mkdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

// macOS keeps movies in ~/Movies; Windows and Linux use a Videos folder.
export const moviesDirectory = (home = homedir(), platform = process.platform) =>
  join(home, platform === 'darwin' ? 'Movies' : 'Videos', 'moviesync');
export const moviesDirectoryLabel = (platform = process.platform) =>
  ({ darwin: '~/Movies/moviesync', win32: 'your Videos\\moviesync folder' })[platform] ?? '~/Videos/moviesync';

function inside(directory, file) {
  const path = relative(directory, file);
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

export async function resolveMovieFile(input, { home = homedir() } = {}) {
  const directory = moviesDirectory(home);
  const label = moviesDirectoryLabel();
  await mkdir(directory, { recursive: true });
  if (!input) throw new Error(`Put your movie in ${label} and pass --file "movie.mkv".`);
  const expanded = /^~[/\\]/.test(input) && (input[1] === '/' || sep === '\\') ? join(home, input.slice(2)) : input;
  const file = resolve(directory, expanded);
  if (!inside(directory, file)) throw new Error(`Movies must be inside ${label}. Pass a filename from that folder.`);
  try {
    const [actualDirectory, actualFile] = await Promise.all([realpath(directory), realpath(file)]);
    if (!inside(actualDirectory, actualFile)) throw new Error(`Movie symlinks must point to files inside ${label}.`);
    if (!(await stat(actualFile)).isFile()) throw new Error(`Choose a movie file inside ${label}, not a directory.`);
    return actualFile;
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`Movie not found: ${file}. Put the file in ${label} first.`);
    throw error;
  }
}
