// Builds WindowSweep.app (Apple silicon), signs it for this Mac only,
// and installs it in ~/Applications.
const { packager } = require('@electron/packager');
const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const root = path.join(__dirname, '..');

(async () => {
  const [out] = await packager({
    dir: root,
    name: 'WindowSweep',
    appBundleId: 'local.windowsweep',
    platform: 'darwin',
    arch: 'arm64',
    out: path.join(root, 'dist'),
    overwrite: true,
    asar: true,
    prune: true,
    ignore: [/^\/native/, /^\/scripts/, /^\/dist/, /^\/\.git/],
    extraResource: [path.join(root, 'native', 'winctl')],
    extendInfo: { LSUIElement: true },
    osxSign: false,
  });
  const built = path.join(out, 'WindowSweep.app');
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', built], { stdio: 'inherit' });

  const dest = path.join(os.homedir(), 'Applications', 'WindowSweep.app');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.rmSync(dest, { recursive: true, force: true });
  execFileSync('ditto', [built, dest]);
  console.log('Installed:', dest);
})();
