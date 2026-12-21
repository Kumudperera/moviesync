import { app, BrowserWindow, ipcMain, protocol, net, shell, Menu, powerSaveBlocker, safeStorage, clipboard } from 'electron';
import { access, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { listMovies, moviesDirectory } from './library.js';
import { loadConnection, validateConnection } from './config.js';
import { DesktopSession } from './session.js';
import { ConnectionStore, decodeInvite, encodeInvite, testConnection } from './settings.js';
import { defaultVlcBinary, vlcBinary } from '../src/vlc.js';

const directory = dirname(fileURLToPath(import.meta.url));
const appUrl = 'moviesync://app/index.html';
protocol.registerSchemesAsPrivileged([{ scheme: 'moviesync', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
let window;
let session;
let playerAvailable = false;
let store;
let connectionSource = null;
let shuttingDown = false;
let sleepBlocker;
const profile = app.commandLine.getSwitchValue('user-data-dir');
if (profile) app.setPath('userData', profile);

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (window) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); } });
  app.whenReady().then(boot).catch(() => app.quit());
}
function connectionSummary() {
  const connection = session?.connection;
  if (!connection) return null;
  const url = new URL(connection.server); url.pathname = '/';
  const summary = { server: url.href.replace(/\/$/, ''), room: connection.room, source: connectionSource };
  // Tell people when the secret couldn't use the system keyring (some Linux desktops).
  if (connectionSource === 'saved' && store?.protection === 'basic') summary.protection = 'basic';
  return summary;
}
function broadcast(state) {
  if (['idle', 'error'].includes(state.phase)) {
    if (sleepBlocker !== undefined && powerSaveBlocker.isStarted(sleepBlocker)) powerSaveBlocker.stop(sleepBlocker);
    sleepBlocker = undefined;
  } else if (sleepBlocker === undefined) sleepBlocker = powerSaveBlocker.start('prevent-display-sleep');
  if (window && !window.isDestroyed()) window.webContents.send('session:update', state);
}
function handle(name, action) {
  ipcMain.handle(name, async (event, ...args) => {
    if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== appUrl) {
      return { ok: false, error: 'Please reopen MovieSync and try again.' };
    }
    try { return { ok: true, value: await action(...args) }; }
    catch (error) { return { ok: false, error: error.message }; }
  });
}
async function boot() {
  app.setName('MovieSync');
  if (!app.isPackaged) {
    try { process.loadEnvFile(join(directory, '..', '.env')); } catch { /* Development only. */ }
  }
  // Settings saved in the app come first. A configuration built into the app
  // (private builds) or client.config.json (running from source) is the fallback.
  store = new ConnectionStore({ file: join(app.getPath('userData'), 'connection.json'), safeStorage });
  let connection = null;
  try { connection = await store.load(); if (connection) connectionSource = 'saved'; }
  catch { console.warn('MovieSync: saved connection settings could not be read.'); }
  if (!connection) {
    try { connection = await loadConnection({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, root: join(directory, '..') }); }
    catch { /* No built-in connection: people set one up in the app. */ }
    if (connection) connectionSource = 'built-in';
  }
  const binary = app.isPackaged
    // Mac and Windows builds bundle VLC; Linux builds use the system's VLC.
    ? process.platform === 'linux' ? defaultVlcBinary() : vlcBinary(join(process.resourcesPath, process.platform === 'darwin' ? 'VLC.app' : 'VLC'))
    : process.env.MOVIESYNC_VLC_APP ? vlcBinary(process.env.MOVIESYNC_VLC_APP) : defaultVlcBinary();
  try { await access(binary); playerAvailable = true; } catch { playerAvailable = false; }
  session = new DesktopSession({ emit: broadcast, connection, binary });
  const resources = new Map([['/index.html', 'index.html'], ['/styles.css', 'styles.css'], ['/renderer.js', 'renderer.js'], ['/icon.svg', 'icon.svg']]);
  protocol.handle('moviesync', (request) => {
    const url = new URL(request.url);
    const resource = url.hostname === 'app' ? resources.get(url.pathname) : null;
    if (!resource) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(join(directory, resource)).href);
  });
  // The secret never crosses into the renderer: it can be replaced or copied
  // inside an invite code (by the main process), but not read back.
  handle('app:init', () => ({ state: session.state, version: app.getVersion(), player: playerAvailable, connection: connectionSummary() }));
  handle('settings:save', async (input) => {
    if (session.active) throw new Error('Leave movie night before changing the connection.');
    let next;
    if (typeof input?.invite === 'string' && input.invite.trim()) next = decodeInvite(input.invite);
    else {
      const secret = typeof input?.secret === 'string' && input.secret ? input.secret : session.connection?.secret;
      if (!secret) throw new Error('Enter the secret, or paste an invite code.');
      next = validateConnection({ server: input?.server, room: input?.room, secret });
    }
    await testConnection(next);
    session.connection = await store.save(next);
    connectionSource = 'saved';
    return connectionSummary();
  });
  handle('settings:copy-invite', () => {
    if (!session.connection) throw new Error('Set up the connection first.');
    clipboard.writeText(encodeInvite(session.connection));
  });
  handle('settings:forget', async () => {
    if (session.active) throw new Error('Leave movie night before changing the connection.');
    await store.clear();
    let fallback = null;
    try { fallback = await loadConnection({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, root: join(directory, '..') }); } catch { /* None. */ }
    session.connection = fallback;
    connectionSource = fallback ? 'built-in' : null;
    return connectionSummary();
  });
  handle('movies:list', async () => {
    try { return await listMovies(); }
    catch { throw new Error('Could not open your Movies folder. Please check MovieSync’s file access and try again.'); }
  });
  handle('movies:open', async () => {
    try {
      await mkdir(moviesDirectory(), { recursive: true });
      const error = await shell.openPath(moviesDirectory());
      if (error) throw new Error(error);
    } catch { throw new Error('Could not open your Movies folder. Please try again.'); }
  });
  handle('session:start', (input) => {
    if (!playerAvailable) throw new Error('MovieSync couldn’t find its video player. Please reinstall MovieSync.');
    if (!session.connection) throw new Error('Set up the connection first.');
    if (typeof input?.movie !== 'string' || !input.movie || input.movie.length > 4096) throw new Error('Choose a movie first.');
    return session.start({ movie: input.movie });
  });
  handle('session:stop', () => session.stop());
  const notices = { label: 'Open Source Notices', click: () => shell.openPath(join(app.isPackaged ? process.resourcesPath : join(directory, 'third-party'), 'VLC-NOTICES.txt')) };
  Menu.setApplicationMenu(Menu.buildFromTemplate(process.platform === 'darwin' ? [
    { label: 'MovieSync', submenu: [{ role: 'about' }, notices, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
    { role: 'editMenu' }, { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'close' }] },
  ] : [
    // Windows and Linux have no app menu, so About and Quit live under File and Help.
    { label: 'File', submenu: [{ role: 'quit', label: 'Exit' }] },
    { role: 'editMenu' }, { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'close' }] },
    { label: 'Help', submenu: [notices, { type: 'separator' }, { role: 'about' }] },
  ]));
  createWindow();
  app.on('activate', () => { if (window && !window.isDestroyed()) window.show(); else createWindow(); });
}
function createWindow() {
  window = new BrowserWindow({
    width: 960, height: 820, minWidth: 500, minHeight: 600, show: false,
    title: 'MovieSync', backgroundColor: '#141414',
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' } : { autoHideMenuBar: true }),
    webPreferences: { preload: join(directory, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, target) => { if (target !== appUrl) event.preventDefault(); });
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.once('ready-to-show', () => window.show());
  window.on('close', (event) => { if (!shuttingDown) { event.preventDefault(); app.quit(); } });
  window.loadURL(appUrl);
}
app.on('before-quit', (event) => {
  if (shuttingDown || !session) return;
  event.preventDefault(); shuttingDown = true;
  session.stop().finally(() => app.quit());
});
app.on('window-all-closed', () => app.quit());
