import { app, BrowserWindow, ipcMain, protocol, net, shell, Menu, powerSaveBlocker } from 'electron';
import { access, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { listMovies, moviesDirectory } from './library.js';
import { loadConnection } from './config.js';
import { DesktopSession } from './session.js';
import { defaultVlcBinary, vlcBinary } from '../src/vlc.js';

const directory = dirname(fileURLToPath(import.meta.url));
const appUrl = 'moviesync://app/index.html';
protocol.registerSchemesAsPrivileged([{ scheme: 'moviesync', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
let window;
let session;
let ready = false;
let shuttingDown = false;
let sleepBlocker;
const profile = app.commandLine.getSwitchValue('user-data-dir');
if (profile) app.setPath('userData', profile);

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (window) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); } });
  app.whenReady().then(boot).catch(() => app.quit());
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
  let connection = null;
  try { connection = await loadConnection({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, root: join(directory, '..') }); }
  catch { console.warn('MovieSync: client connection configuration is unavailable.'); }
  const binary = app.isPackaged
    ? vlcBinary(join(process.resourcesPath, process.platform === 'darwin' ? 'VLC.app' : 'VLC'))
    : process.env.MOVIESYNC_VLC_APP ? vlcBinary(process.env.MOVIESYNC_VLC_APP) : defaultVlcBinary();
  let playerAvailable = true;
  try { await access(binary); } catch { playerAvailable = false; }
  ready = Boolean(connection) && playerAvailable;
  session = new DesktopSession({ emit: broadcast, connection, binary });
  const resources = new Map([['/index.html', 'index.html'], ['/styles.css', 'styles.css'], ['/renderer.js', 'renderer.js'], ['/icon.svg', 'icon.svg']]);
  protocol.handle('moviesync', (request) => {
    const url = new URL(request.url);
    const resource = url.hostname === 'app' ? resources.get(url.pathname) : null;
    if (!resource) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(join(directory, resource)).href);
  });
  // Only presentation state crosses into the renderer. The destination and
  // secret stay in the main process, with no UI or IPC for editing them.
  handle('app:init', () => ({ state: session.state, ready, version: app.getVersion() }));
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
    if (!ready) throw new Error('This copy of MovieSync isn’t ready yet. Please ask for an updated app.');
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
