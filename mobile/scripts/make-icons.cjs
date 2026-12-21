// Renders the MovieSync logo into the Android and iOS app icons and splash
// screens. Runs in the desktop app's Electron so it works on any platform:
//   npm run icons:mobile   (from the project folder)
const { app, BrowserWindow } = require('electron');
const { readFileSync, writeFileSync, readdirSync, statSync } = require('node:fs');
const { join } = require('node:path');

const mobile = join(__dirname, '..');
const res = join(mobile, 'android', 'app', 'src', 'main', 'res');
const ios = join(mobile, 'ios', 'App', 'App', 'Assets.xcassets');
const logo = 'M26 100V28h23l15 34 15-34h23v72H84V60L70 92H58L44 60v40z';
const red = '#e50914';

// Full-bleed square: iOS rounds the corners itself and rejects transparency.
const square = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" fill="#0b0b0b"/><path d="${logo}" fill="${red}"/></svg>`;
const rounded = readFileSync(join(mobile, '..', 'desktop', 'icon.svg'), 'utf8');
const round = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><circle cx="64" cy="64" r="64" fill="#0b0b0b"/><g transform="translate(64 64) scale(.78) translate(-64 -64)"><path d="${logo}" fill="${red}"/></g></svg>`;
// Android adaptive icons crop to the middle 66 of 108 units.
const foreground = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><g transform="translate(64 64) scale(.56) translate(-64 -64)"><path d="${logo}" fill="${red}"/></g></svg>`;
const splash = (width, height) => {
  const size = Math.min(width, height) * 0.22;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="#141414"/><g transform="translate(${(width - size) / 2} ${(height - size) / 2}) scale(${size / 128})"><path d="${logo}" fill="${red}"/></g></svg>`;
};
const pngSize = (file) => { const data = readFileSync(file); return [data.readUInt32BE(16), data.readUInt32BE(20)]; };

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 512, height: 512, show: false, frame: false, transparent: true, useContentSize: true, enableLargerThanScreen: true, webPreferences: { offscreen: true } });
  const render = async (svg, width, height = width) => {
    window.setContentSize(width, height);
    await window.loadURL(`data:text/html,${encodeURIComponent(`<body style="margin:0;background:transparent;overflow:hidden"><img style="display:block;width:${width}px;height:${height}px" src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}"></body>`)}`);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const image = await window.webContents.capturePage({ x: 0, y: 0, width, height });
    return image.resize({ width, height, quality: 'best' }).toPNG();
  };
  const densities = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
  for (const [density, scale] of Object.entries(densities)) {
    const folder = join(res, `mipmap-${density}`);
    writeFileSync(join(folder, 'ic_launcher.png'), await render(rounded, 48 * scale));
    writeFileSync(join(folder, 'ic_launcher_round.png'), await render(round, 48 * scale));
    writeFileSync(join(folder, 'ic_launcher_foreground.png'), await render(foreground, 108 * scale));
  }
  for (const folder of readdirSync(res).filter((name) => name.startsWith('drawable'))) {
    const file = join(res, folder, 'splash.png');
    try { statSync(file); } catch { continue; }
    const [width, height] = pngSize(file);
    writeFileSync(file, await render(splash(width, height), width, height));
  }
  writeFileSync(join(ios, 'AppIcon.appiconset', 'AppIcon-512@2x.png'), await render(square, 1024));
  for (const name of readdirSync(join(ios, 'Splash.imageset')).filter((file) => file.endsWith('.png'))) {
    const file = join(ios, 'Splash.imageset', name);
    const [width, height] = pngSize(file);
    writeFileSync(file, await render(splash(width, height), width, height));
  }
  console.log('Wrote the Android and iOS icons and splash screens.');
  app.quit();
});
