const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { join } = require('node:path');
const { copyFile, cp } = require('node:fs/promises');

// Files copied through Finder/File Provider can carry resource-fork metadata
// that codesign rejects. Strip it from the generated bundle before signing.
module.exports = async (context) => {
  if (context.electronPlatformName === 'darwin') {
    if (!process.env.MOVIESYNC_BUILD_CONFIG || !process.env.MOVIESYNC_BUILD_VLC) {
      throw new Error('Use npm run dist:mac so the private client configuration and VLC are included.');
    }
    const bundle = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
    const resources = join(bundle, 'Contents', 'Resources');
    // Clean Electron first. Never strip VLC's code-signature xattrs afterward.
    await promisify(execFile)('/usr/bin/xattr', ['-cr', bundle]);
    await copyFile(process.env.MOVIESYNC_BUILD_CONFIG, join(resources, 'client-config.json'));
    await promisify(execFile)('/usr/bin/ditto', ['--noqtn', process.env.MOVIESYNC_BUILD_VLC, join(resources, 'VLC.app')]);
    for (const name of ['VLC-NOTICES.txt', 'VLC-COPYING.txt']) {
      await copyFile(join(__dirname, '..', 'desktop', 'third-party', name), join(resources, name));
    }
  } else if (context.electronPlatformName === 'win32') {
    // Windows builds are generic: no connection details, only the player.
    if (!process.env.MOVIESYNC_BUILD_VLC) throw new Error('Use npm run dist:win so VLC is included.');
    const resources = join(context.appOutDir, 'resources');
    await cp(process.env.MOVIESYNC_BUILD_VLC, join(resources, 'VLC'), { recursive: true });
    for (const name of ['VLC-NOTICES.txt', 'VLC-COPYING.txt']) {
      await copyFile(join(__dirname, '..', 'desktop', 'third-party', name), join(resources, name));
    }
  }
};
