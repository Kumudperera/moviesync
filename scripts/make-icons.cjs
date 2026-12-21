// Renders desktop/icon.svg into the app icons: icon.png (Windows) and
// icon.icns (macOS). Runs in Electron so it works on any platform:
//   npm run icons
const { app, BrowserWindow } = require('electron');
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const desktop = join(__dirname, '..', 'desktop');
// macOS icon types that hold PNG data, with their pixel sizes.
const icnsTypes = [['icp4', 16], ['icp5', 32], ['ic11', 32], ['ic12', 64], ['ic07', 128], ['ic13', 256], ['ic08', 256], ['ic14', 512], ['ic09', 512], ['ic10', 1024]];

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const svg = readFileSync(join(desktop, 'icon.svg'));
  const window = new BrowserWindow({ width: 1024, height: 1024, show: false, frame: false, transparent: true, useContentSize: true, webPreferences: { offscreen: true } });
  const render = async (size) => {
    await window.loadURL(`data:text/html,${encodeURIComponent(`<body style="margin:0;background:transparent"><img style="display:block;width:${size}px;height:${size}px" src="data:image/svg+xml;base64,${svg.toString('base64')}"></body>`)}`);
    await new Promise((resolve) => setTimeout(resolve, 300));
    return (await window.webContents.capturePage({ x: 0, y: 0, width: size, height: size })).resize({ width: size, height: size, quality: 'best' }).toPNG();
  };
  const pngs = new Map();
  for (const size of new Set(icnsTypes.map(([, size]) => size).concat(512))) pngs.set(size, await render(size));
  writeFileSync(join(desktop, 'icon.png'), pngs.get(512));
  const chunks = icnsTypes.map(([type, size]) => {
    const data = pngs.get(size);
    const header = Buffer.alloc(8); header.write(type, 0, 'ascii'); header.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([header, data]);
  });
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(8); header.write('icns', 0, 'ascii'); header.writeUInt32BE(body.length + 8, 4);
  writeFileSync(join(desktop, 'icon.icns'), Buffer.concat([header, body]));
  console.log('Wrote desktop/icon.png and desktop/icon.icns.');
  app.quit();
});
