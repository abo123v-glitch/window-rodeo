// Draws docs/src/icon.svg at 1024 px with a clear background and builds assets/icon.icns from it.
// usage: ./node_modules/.bin/electron scripts/icon.js
const { app, BrowserWindow } = require('electron');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
app.commandLine.appendSwitch('force-device-scale-factor', '1');
if (app.dock) app.dock.hide();
app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false, width: 1024, height: 1024, useContentSize: true, transparent: true, frame: false, webPreferences: { offscreen: true } });
  const svg = fs.readFileSync(path.join(root, 'docs', 'src', 'icon.svg'), 'utf8');
  await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<body style="margin:0;background:transparent;overflow:hidden">${svg}</body>`));
  await new Promise((r) => setTimeout(r, 400));
  const img = await w.webContents.capturePage();
  const set = path.join(os.tmpdir(), 'windowsweep.iconset');
  fs.rmSync(set, { recursive: true, force: true });
  fs.mkdirSync(set);
  const big = path.join(set, 'icon_512x512@2x.png');
  fs.writeFileSync(big, img.toPNG());
  for (const [name, px] of [['16x16', 16], ['16x16@2x', 32], ['32x32', 32], ['32x32@2x', 64], ['128x128', 128], ['128x128@2x', 256], ['256x256', 256], ['256x256@2x', 512], ['512x512', 512]]) {
    execFileSync('sips', ['-z', String(px), String(px), big, '--out', path.join(set, `icon_${name}.png`)], { stdio: 'ignore' });
  }
  execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(root, 'assets', 'icon.icns')]);
  fs.copyFileSync(big, path.join(root, 'assets', 'icon.png'));
  console.log('icon written', img.getSize());
  app.exit(0);
});
