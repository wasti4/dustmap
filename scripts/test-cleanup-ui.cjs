const { app, BrowserWindow } = require('electron');
const { mkdirSync } = require('node:fs');
const { join } = require('node:path');

const dir = process.argv[2];
const profile = join(dir, 'profile');
const cache = join(dir, 'cache');
const crashes = join(dir, 'crashes');
try {
  for (const path of [profile, cache, crashes]) mkdirSync(path);
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  app.setPath('crashDumps', crashes);
  app.commandLine.appendSwitch('disk-cache-dir', cache);
  app.disableHardwareAcceleration();
} catch (error) {
  console.error(error);
  app.exit(1);
}

app.whenReady().then(async () => {
  const window = new BrowserWindow({
    show: false, width: 760, height: 540,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false, offscreen: true },
  });
  const contents = window.webContents;
  contents.on('render-process-gone', (_, details) => {
    console.error('Cleanup UI renderer exited:', details.reason);
    app.exit(1);
  });
  await window.loadFile(join(dir, 'index.html'), { query: { scan: 'C:\\', lang: 'en' } });
  contents.debugger.attach();
  await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  await contents.executeJavaScript('globalThis.runCleanupTests()');
  console.log('Cleanup UI checks passed.');
  app.exit(0);
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
