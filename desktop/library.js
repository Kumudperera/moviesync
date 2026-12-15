import { mkdir, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, join } from 'node:path';
import { resolveMovieFile } from '../src/movies.js';

const extensions = new Set(['.mkv', '.mp4', '.m4v', '.mov', '.avi', '.webm', '.mpg', '.mpeg', '.ts', '.m2ts', '.wmv', '.ogv']);
export const moviesDirectory = (home = homedir()) => join(home, 'Movies', 'moviesync');

export async function listMovies({ home = homedir() } = {}) {
  const root = moviesDirectory(home);
  await mkdir(root, { recursive: true });
  const movies = [];
  async function visit(folder, depth = 0) {
    if (depth > 10 || movies.length >= 2000) return;
    for (const entry of await readdir(join(root, folder), { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const name = join(folder, entry.name);
      if (entry.isDirectory()) await visit(name, depth + 1);
      else if ((entry.isFile() || entry.isSymbolicLink()) && extensions.has(extname(entry.name).toLowerCase())) {
        try {
          await resolveMovieFile(name, { home });
          movies.push({ name });
        } catch { /* Broken and outside symlinks are not selectable movies. */ }
      }
      if (movies.length >= 2000) break;
    }
  }
  await visit('');
  return movies.sort((a, b) => a.name.localeCompare(b.name));
}
