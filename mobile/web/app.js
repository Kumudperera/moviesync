import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { Clipboard } from '@capacitor/clipboard';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { SecureStoragePlugin } from 'capacitor-secure-storage-plugin';
import { decodeInvite, encodeInvite, validateConnection } from '../../src/connection.js';
import { testConnection } from './agent.js';
import { VideoPlayer } from './player.js';
import { MobileSession } from './session.js';
import { ConnectionStore } from './store.js';

const $ = (id) => document.getElementById(id);
const platform = Capacitor.getPlatform();
const device = { ios: 'iPhone', android: 'phone' }[platform] ?? 'device';
const store = new ConnectionStore({ preferences: Preferences, secure: SecureStoragePlugin });
const player = new VideoPlayer($('video'));
const session = new MobileSession({
  player,
  emit: stateChanged,
  keepAwake: { on: () => KeepAwake.keepAwake(), off: () => KeepAwake.allowSleep() },
});
let state = { ...session.state };
let connection = null;
let movie = null; // { name, url, size, file }
let busy = true;
const active = () => !['idle', 'error'].includes(state.phase);

function notice(message) { $('notice').textContent = message; $('notice').hidden = !message; }
function movieTitle(name) { return name.split('/').pop().replace(/\.[^.]+$/, '').replace(/[._]+/g, ' '); }
function controls() {
  $('featured-title').textContent = movie ? movieTitle(movie.name) : 'Your next movie night.';
  $('featured-description').textContent = movie
    ? 'Tonight’s pick. Have your partner choose the same movie, then settle in and watch together.'
    : 'Your favorite movies. Your favorite person. Pick something to watch and we’ll keep you in sync.';
  $('join').disabled = busy || active() || !connection || !movie;
  $('join').hidden = active(); $('leave').hidden = !active();
  $('leave').disabled = busy || state.phase === 'stopping';
  $('leave').textContent = state.phase === 'opening' ? 'Cancel' : state.phase === 'stopping' ? 'Leaving…' : 'Leave movie night';
  const chooseLocked = busy || active();
  $('file').disabled = chooseLocked;
  $('choose').setAttribute('aria-disabled', String(chooseLocked));
  $('choose').hidden = active();
  $('choose-label').textContent = movie ? 'Change movie' : 'Choose movie';
  $('open-setup').disabled = busy || active();
  for (const id of ['save-connection', 'copy-invite', 'forget-connection']) $(id).disabled = busy || active();
  $('screen').hidden = !active() || state.phase === 'opening' && !$('video').currentSrc;
}
function time(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const rest = `${String(Math.floor(total / 60) % 60).padStart(hours ? 2 : 1, '0')}:${String(total % 60).padStart(2, '0')}`;
  return hours ? `${hours}:${rest}` : rest;
}
function stateChanged(next) {
  state = next;
  const labels = { idle: 'Ready when you are', opening: 'Opening your movie…', connecting: 'Getting movie night ready…', waiting: 'Waiting for your partner',
    connected: 'You’re both here', reconnecting: 'Reconnecting…', stopping: 'Leaving movie night…', error: 'Let’s try that again' };
  const details = { idle: 'Your movie plays right here in MovieSync.', opening: 'We’ll start it paused, ready for you both.', connecting: 'Just a moment.',
    waiting: 'Ask your partner to open MovieSync and choose their copy.', connected: 'Press play on either device. You’ll stay in sync.',
    reconnecting: 'We’ll bring you back together automatically.', stopping: 'Closing your movie.', error: 'Choose your movie and try again.' };
  $('status').dataset.phase = state.phase; $('status-label').textContent = labels[state.phase] || 'Ready';
  $('session-detail').textContent = details[state.phase] || '';
  $('playback').hidden = !state.playback || !active();
  if (state.playback) $('playback').textContent = `${state.playback.playing ? 'Playing' : 'Paused'} · ${time(state.playback.position)} / ${time(state.playback.duration)}`;
  $('mismatch').hidden = !state.warning; $('mismatch').textContent = state.warning || '';
  if (state.error) notice(state.error);
  controls();
}
async function action(work) {
  if (busy) return;
  busy = true; controls();
  try { await work(); } catch (error) { notice(error.message); }
  finally { busy = false; controls(); }
}
function setupStatus(message, tone = '') { $('setup-status').textContent = message; $('setup-status').dataset.tone = tone; }
function openSetup() {
  $('setup').hidden = false;
  $('invite').value = ''; $('secret').value = '';
  $('server').value = connection?.server || ''; $('room').value = connection?.room || 'movie-night';
  $('secret').placeholder = connection ? 'Saved. Leave empty to keep it.' : '';
  $('copy-invite').hidden = $('close-setup').hidden = $('forget-connection').hidden = !connection;
  setupStatus(connection ? `Connected to ${connection.server}, room ${connection.room}.` : '');
  $('setup').scrollIntoView({ block: 'nearest' });
}
async function setupAction(work) {
  if (busy) return;
  busy = true; controls();
  try { await work(); } catch (error) { setupStatus(error.message, 'error'); }
  finally { busy = false; controls(); }
}

$('open-setup').addEventListener('click', () => { if ($('setup').hidden) openSetup(); else $('setup').hidden = true; });
$('close-setup').addEventListener('click', () => { $('setup').hidden = true; });
$('save-connection').addEventListener('click', () => setupAction(async () => {
  let next;
  if ($('invite').value.trim()) next = decodeInvite($('invite').value);
  else {
    // An empty secret keeps the saved one, as on the desktop.
    const secret = $('secret').value || connection?.secret;
    if (!secret) throw new Error('Enter the secret, or paste an invite code.');
    next = validateConnection({ server: $('server').value, room: $('room').value, secret });
  }
  setupStatus('Checking the connection…');
  await testConnection(next);
  connection = await store.save(next);
  session.connection = connection;
  $('secret').value = ''; $('invite').value = '';
  $('setup').hidden = true; notice('');
}));
$('copy-invite').addEventListener('click', () => setupAction(async () => {
  await Clipboard.write({ string: encodeInvite(connection) });
  setupStatus('Invite code copied. Send it to your partner privately: it contains your secret.', 'ok');
}));
$('forget-connection').addEventListener('click', () => setupAction(async () => {
  if (!confirm('Forget this connection? You’ll need the invite code or secret to connect again.')) return;
  await store.clear();
  connection = null; session.connection = null;
  openSetup();
}));
$('file').addEventListener('change', () => {
  const file = $('file').files?.[0];
  $('file').value = '';
  if (!file) return;
  if (movie) URL.revokeObjectURL(movie.url);
  // The picked file plays straight from the phone's storage; nothing is uploaded.
  movie = { name: file.name, size: file.size, url: URL.createObjectURL(file), file };
  notice('');
  controls();
});
$('join').addEventListener('click', () => action(async () => {
  notice('');
  session.start(movie);
  $('screen').hidden = false;
}));
$('leave').addEventListener('click', () => action(() => session.stop()));

(async () => {
  try {
    $('version').textContent = `MovieSync ${globalThis.MOVIESYNC_VERSION ?? ''}`.trim();
    $('format-hint').textContent = platform === 'ios'
      ? 'Same movie on both devices. iPhone and iPad play MP4, MOV and M4V files. In the picker, choose Browse or Choose File to use your original copy.'
      : 'Same movie on both devices. MP4 works everywhere; most MKV and WebM files play on Android too.';
    try { connection = await store.load(); } catch { connection = null; }
    session.connection = connection;
    stateChanged({ ...session.state });
    if (!connection) openSetup();
  } catch (error) { notice(error.message); }
  finally { busy = false; document.body.dataset.loaded = 'true'; controls(); }
})();
