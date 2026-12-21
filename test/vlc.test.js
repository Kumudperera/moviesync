import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { VlcPlayer, defaultVlcBinary, vlcBinary } from '../src/vlc.js';
import { moviesDirectory } from '../src/movies.js';

test('player and movie locations keep macOS paths and add Windows ones', () => {
  assert.equal(vlcBinary('/x/VLC.app', 'darwin'), join('/x/VLC.app', 'Contents', 'MacOS', 'VLC'));
  assert.equal(defaultVlcBinary('darwin'), join('/Applications/VLC.app', 'Contents', 'MacOS', 'VLC'));
  if (process.platform === 'darwin') assert.equal(defaultVlcBinary(), '/Applications/VLC.app/Contents/MacOS/VLC');
  assert.equal(moviesDirectory('/home', 'darwin'), join('/home', 'Movies', 'moviesync'));
  assert.equal(moviesDirectory('/home', 'win32'), join('/home', 'Videos', 'moviesync'));
  assert.equal(moviesDirectory('/home', 'linux'), join('/home', 'Videos', 'moviesync'));
  assert.equal(defaultVlcBinary('linux', { PATH: '/nowhere' }).endsWith('/vlc'), true);
  assert.equal(vlcBinary('D:\\VLC\\vlc.exe', 'win32'), 'D:\\VLC\\vlc.exe');
  assert.equal(vlcBinary('D:\\VLC', 'win32'), join('D:\\VLC', 'vlc.exe'));
  assert.equal(defaultVlcBinary('win32', { ProgramFiles: 'Z:\\none' }), join('Z:\\none', 'VideoLAN', 'VLC', 'vlc.exe'));
});

test('fractional VLC 3 seeks use decimal percentages, not misparsed decimal seconds', async () => {
  const player = new VlcPlayer({ port: 8080, password: 'test' });
  player.duration = 600;
  const requests = [];
  player.request = async (...args) => requests.push(args);
  await player.seek(12.345);
  assert.deepEqual(requests[0], ['seek', '2.0575000%']);
  await player.seek(-20); assert.equal(requests[1][1], '0.0000000%');
  await player.seek(700); assert.equal(requests[2][1], '100.0000000%');
});
