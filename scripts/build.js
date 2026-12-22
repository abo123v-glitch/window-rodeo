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
    asar: { unpack: '**/*.node' },
    prune: true,
    ignore: [/^\/native/, /^\/scripts/, /^\/assets/, /^\/dist/, /^\/docs/, /^\/\.git/, /node_modules\/koffi\/(vendor|doc)/],
    extraResource: [path.join(root, 'native', 'winctl')],
    icon: path.join(root, 'assets', 'icon.icns'), // made by scripts/icon.js from docs/src/icon.svg
    extendInfo: {
      LSUIElement: true,
      NSAppleEventsUsageDescription: 'Only for the optional Tabs view: to list, open and close your browser tabs. Nothing leaves this Mac.',
    },
    osxSign: false,
  });
  const built = path.join(out, 'WindowSweep.app');
  // Sign with the private local certificate when it exists, so macOS keeps the
  // app's permissions across rebuilds. Otherwise fall back to an ad-hoc signature.
  const kc = path.join(os.homedir(), 'Library', 'Application Support', 'WindowSweepSigning', 'ws.keychain-db');
  let signed = false;
  if (fs.existsSync(kc)) {
    try {
      execFileSync('security', ['unlock-keychain', '-p', 'ws', kc]);
      execFileSync('codesign', ['--force', '--deep', '--keychain', kc, '--sign', 'WindowSweep Local Signing', built], { stdio: 'inherit' });
      signed = true;
    } catch (e) {
      console.log('Local certificate signing failed, using ad-hoc.');
    }
  }
  if (!signed) execFileSync('codesign', ['--force', '--deep', '--sign', '-', built], { stdio: 'inherit' });

  const dest = path.join(os.homedir(), 'Applications', 'WindowSweep.app');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.rmSync(dest, { recursive: true, force: true });
  execFileSync('ditto', [built, dest]);
  console.log('Installed:', dest);
})();
