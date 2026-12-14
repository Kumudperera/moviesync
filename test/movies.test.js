import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveMovieFile } from '../src/movies.js';

test('movies resolve inside the dedicated folder, including nested and absolute paths', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'moviesync-home-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const directory = join(home, 'Movies', 'moviesync');
  await assert.rejects(resolveMovieFile(undefined, { home }), /--file/);
  assert.ok((await stat(directory)).isDirectory());
  await mkdir(join(directory, 'Movie Night'));
  const movie = join(directory, 'Movie Night', 'movie.mkv');
  await writeFile(movie, 'test movie');
  for (const input of ['Movie Night/movie.mkv', '~/Movies/moviesync/Movie Night/movie.mkv', movie]) {
    assert.equal(await resolveMovieFile(input, { home }), await realpath(movie));
  }
  await assert.rejects(resolveMovieFile('missing.mkv', { home }), /Movie not found/);
  await assert.rejects(resolveMovieFile('Movie Night', { home }), /not a directory/);
});

test('outside paths and symlinks cannot bypass the dedicated movie folder', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'moviesync-home-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const directory = join(home, 'Movies', 'moviesync');
  await mkdir(directory, { recursive: true });
  const outside = join(home, 'elsewhere.mkv');
  await writeFile(outside, 'outside movie');
  await symlink(outside, join(directory, 'linked.mkv'));
  await assert.rejects(resolveMovieFile(outside, { home }), /must be inside/);
  await assert.rejects(resolveMovieFile('../../elsewhere.mkv', { home }), /must be inside/);
  await assert.rejects(resolveMovieFile('linked.mkv', { home }), /symlinks must point/);
});
