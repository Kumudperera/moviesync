import { mkdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

function inside(directory, file) {
  const path = relative(directory, file);
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

export async function resolveMovieFile(input, { home = homedir() } = {}) {
  const directory = join(home, 'Movies', 'moviesync');
  await mkdir(directory, { recursive: true });
  if (!input) throw new Error('Put your movie in ~/Movies/moviesync and pass --file "movie.mkv".');
  const expanded = input.startsWith('~/') ? join(home, input.slice(2)) : input;
  const file = resolve(directory, expanded);
  if (!inside(directory, file)) throw new Error('Movies must be inside ~/Movies/moviesync. Pass a filename from that folder.');
  try {
    const [actualDirectory, actualFile] = await Promise.all([realpath(directory), realpath(file)]);
    if (!inside(actualDirectory, actualFile)) throw new Error('Movie symlinks must point to files inside ~/Movies/moviesync.');
    if (!(await stat(actualFile)).isFile()) throw new Error('Choose a movie file inside ~/Movies/moviesync, not a directory.');
    return actualFile;
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`Movie not found: ${file}. Put the file in ~/Movies/moviesync first.`);
    throw error;
  }
}
