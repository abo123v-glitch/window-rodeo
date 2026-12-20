const { app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, screen, shell, nativeImage, powerMonitor } = require('electron');
const { execFile, spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

// First one that macOS lets us take. No Option key: Option-click closes windows.
const HOTKEYS = ['Control+Command+W', 'Control+Shift+Space', 'F13'];
let HOTKEY = '';
const hotkeyLabel = () =>
  HOTKEY.replace('Control', '⌃').replace('Command', '⌘').replace('Shift', '⇧').replace('Space', 'Space').replace(/\+/g, '');
const HELPER = app.isPackaged
  ? path.join(process.resourcesPath, 'winctl')
  : path.join(__dirname, '..', 'native', 'winctl');

let win = null;
let tray = null;
let mode = 'hidden'; // hidden | overlay | setup
let trustTimer = null;
let gestureProc = null;
const thumbDir = () => path.join(app.getPath('temp'), 'windowsweep-thumbs');
const iconCache = new Map();

const DEV_RUN = !!(process.env.WS_SHOT || process.env.WS_DEBUG);
if (!DEV_RUN && !app.requestSingleInstanceLock()) app.quit();

// ---------- helper ----------

function helper(args) {
  return new Promise((resolve) => {
    execFile(HELPER, args, { timeout: 15000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
      try {
        resolve(JSON.parse(stdout));
      } catch {
        resolve({ error: err ? String(err.message || err) : 'bad helper output' });
      }
    });
  });
}

async function loadIcons(apps) {
  const missing = [...new Set(apps.map((a) => a.bundlePath).filter((p) => p && !iconCache.has(p)))];
  if (missing.length) {
    const got = await helper(['icons', ...missing]);
    for (const p of missing) iconCache.set(p, (got && got[p]) || '');
  }
  for (const a of apps) a.icon = iconCache.get(a.bundlePath) || '';
}

// ---------- settings ----------

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
let settings = { gesture: true };
function loadSettings() {
  try { settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }; } catch {}
}
function saveSettings() {
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
  } catch {}
}

// ---------- trackpad: four fingers up opens, four fingers down leaves ----------

function startGesture() {
  stopGesture();
  if (!settings.gesture) return;
  try {
    gestureProc = spawn(HELPER, ['gesture'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let buf = '';
    gestureProc.stdout.on('data', (d) => {
      buf += d.toString();
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        if (line === 'up' && mode === 'hidden') showOverlay();
        else if (line === 'down' && mode === 'overlay') hideOverlay();
      }
    });
    gestureProc.on('error', () => {});
    const mine = gestureProc;
    mine.on('exit', () => {
      // came back from a crash or a trackpad reconnect: start listening again
      if (gestureProc === mine && settings.gesture && !app.isQuitting) {
        gestureProc = null;
        setTimeout(startGesture, 3000);
      }
    });
  } catch {}
}

function stopGesture() {
  if (gestureProc) {
    try { gestureProc.kill(); } catch {}
    gestureProc = null;
  }
}

// ---------- groups (saved selections) ----------

const groupsFile = () => path.join(app.getPath('userData'), 'groups.json');

function loadGroups() {
  try {
    return JSON.parse(fs.readFileSync(groupsFile(), 'utf8'));
  } catch {
    return [];
  }
}

function saveGroups(groups) {
  try {
    fs.mkdirSync(path.dirname(groupsFile()), { recursive: true });
    fs.writeFileSync(groupsFile(), JSON.stringify(groups, null, 2));
  } catch {}
}

// ---------- window ----------

function createWindow() {
  win = new BrowserWindow({
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.on('blur', () => {
    if (mode === 'overlay' && !process.env.WS_KEEP_OPEN) hideOverlay();
  });
  win.on('close', (e) => {
    if (!app.isQuitting) {
      e.preventDefault();
      hideOverlay();
    }
  });
}

function hideOverlay() {
  if (!win || mode === 'hidden') return;
  mode = 'hidden';
  clearInterval(trustTimer);
  win.hide();
  // hand focus back to whatever app was in front
  if (!process.env.WS_KEEP_OPEN) app.hide();
}

function showSetup() {
  mode = 'setup';
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const w = 520, h = 340;
  win.setAlwaysOnTop(false);
  win.setVisibleOnAllWorkspaces(false, { skipTransformProcessType: true });
  win.setBounds({
    x: Math.round(d.workArea.x + (d.workArea.width - w) / 2),
    y: Math.round(d.workArea.y + (d.workArea.height - h) / 2),
    width: w,
    height: h,
  });
  win.webContents.send('mode', { mode: 'setup', hotkey: hotkeyLabel() });
  win.show();
  app.focus({ steal: true });
  win.focus();
  clearInterval(trustTimer);
  trustTimer = setInterval(async () => {
    const t = await helper(['trust']);
    if (t.trusted) {
      clearInterval(trustTimer);
      showOverlay();
    }
  }, 1500);
}

async function showOverlay() {
  const t = await helper(['trust']);
  if (!t.trusted) return showSetup();
  mode = 'overlay';
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  win.setAlwaysOnTop(true, 'pop-up-menu');
  win.setBounds(d.workArea);
  win.webContents.send('mode', { mode: 'overlay', hotkey: hotkeyLabel() });
  win.show();
  app.focus({ steal: true });
  win.focus();
  win.webContents.focus();
}

function toggle() {
  if (!win) return;
  if (mode === 'overlay') hideOverlay();
  else showOverlay();
}

// ---------- ipc ----------

ipcMain.handle('list', async () => {
  const data = await helper(['list']);
  if (data.error || !data.trusted) return { trusted: !!data.trusted, apps: [], groups: [], error: data.error };
  await loadIcons(data.apps);
  // drop group members whose windows are gone
  const alive = new Set(data.apps.flatMap((a) => a.windows.map((w) => w.id)));
  const groups = loadGroups()
    .map((g) => ({ ...g, members: g.members.filter((id) => alive.has(id)) }))
    .filter((g) => g.members.length);
  saveGroups(groups);
  return { trusted: true, apps: data.apps, groups };
});

ipcMain.handle('act', async (_e, cmd, ids) => {
  if (!['close', 'minimize', 'raise'].includes(cmd) || !Array.isArray(ids) || !ids.length) return { ok: false };
  if (cmd === 'raise') hideOverlay();
  return helper([cmd, ...ids.map(String)]);
});

// Put the chosen windows side by side in a grid on the screen under the overlay.
ipcMain.handle('arrange', async (_e, ids) => {
  if (!Array.isArray(ids) || !ids.length) return { ok: false };
  const d = screen.getDisplayMatching(win.getBounds());
  const a = d.workArea;
  const n = ids.length;
  const cols = Math.ceil(Math.sqrt(n * (a.width / a.height) / 1.4)) || 1;
  const rows = Math.ceil(n / cols);
  const gap = 8;
  const cw = Math.floor((a.width - gap * (cols + 1)) / cols);
  const ch = Math.floor((a.height - gap * (rows + 1)) / rows);
  const frames = ids.map((id, i) => {
    const c = i % cols, r = Math.floor(i / cols);
    return `${id}:${a.x + gap + c * (cw + gap)}:${a.y + gap + r * (ch + gap)}:${cw}:${ch}`;
  });
  hideOverlay();
  await helper(['frame', ...frames]);
  return helper(['raise', ...ids.map(String)]);
});

ipcMain.handle('groups:save', (_e, groups) => {
  if (Array.isArray(groups)) saveGroups(groups);
  return true;
});

ipcMain.handle('hide', () => hideOverlay());

// Pictures of the windows. Needs the Screen Recording permission.
ipcMain.handle('thumbs', async (_e, wids) => {
  if (process.env.WS_FAKE_NOACCESS) return { access: false, done: [], dir: thumbDir() };
  if (!Array.isArray(wids) || !wids.length) return { access: true, done: [], dir: thumbDir() };
  const r = await helper(['thumbs', thumbDir(), '720', ...wids.map((w) => String(parseInt(w, 10)))]);
  return { access: r.access !== false, done: r.done || [], dir: thumbDir() };
});

ipcMain.handle('screen:grant', async () => {
  hideOverlay();
  await helper(['screen', 'prompt']);
  shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
  return true;
});

ipcMain.handle('grant', async () => {
  await helper(['trust', 'prompt']);
  shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
  return true;
});

// ---------- app ----------

function buildTray() {
  tray = new Tray(nativeImage.createEmpty());
  tray.setTitle('▦');
  tray.setToolTip('WindowSweep');
  const menu = () =>
    Menu.buildFromTemplate([
      { label: `Show windows   ${hotkeyLabel()}`, click: () => showOverlay() },
      { type: 'separator' },
      {
        label: 'Open with four-finger swipe up',
        type: 'checkbox',
        checked: settings.gesture,
        click: (item) => { settings.gesture = item.checked; saveSettings(); startGesture(); },
      },
      {
        label: 'Open at login',
        type: 'checkbox',
        checked: app.getLoginItemSettings().openAtLogin,
        click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }),
      },
      { type: 'separator' },
      { label: 'Quit WindowSweep', click: () => { app.isQuitting = true; app.quit(); } },
    ]);
  tray.on('click', () => tray.popUpContextMenu(menu()));
  tray.on('right-click', () => tray.popUpContextMenu(menu()));
}

// Dev only: WS_SHOT=/path.png renders the overlay in a hidden window and saves a picture.
async function devShot() {
  createWindow();
  win.setBounds({ x: 0, y: 0, width: 1728, height: 1000 });
  await new Promise((r) => win.webContents.once('did-finish-load', r));
  mode = 'shot';
  win.webContents.send('mode', { mode: process.env.WS_SHOT_MODE || 'overlay', hotkey: '⌃⌘W' });
  await new Promise((r) => setTimeout(r, 3800));
  if (process.env.WS_SHOT_JS) {
    const out = await win.webContents.executeJavaScript(process.env.WS_SHOT_JS).catch((e) => `ERR ${e}`);
    console.log('JS>', JSON.stringify(out));
    await new Promise((r) => setTimeout(r, 400));
  }
  const img = await win.webContents.capturePage();
  fs.writeFileSync(process.env.WS_SHOT, img.toPNG());
  app.isQuitting = true;
  app.quit();
}

app.whenReady().then(() => {
  if (app.dock) app.dock.hide();
  if (process.env.WS_SHOT) return devShot();
  loadSettings();
  createWindow();
  buildTray();
  startGesture();
  powerMonitor.on('resume', () => setTimeout(startGesture, 2000));
  powerMonitor.on('unlock-screen', () => setTimeout(startGesture, 2000));
  HOTKEY = HOTKEYS.find((k) => { try { return globalShortcut.register(k, toggle); } catch { return false; } }) || '';
  if (process.env.WS_DEBUG) {
    setTimeout(() => {
      console.log('DEBUG', JSON.stringify({ hotkey: HOTKEY, mode, visible: win.isVisible(), focused: win.isFocused(),
        bounds: win.getBounds(), display: screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds }));
      app.isQuitting = true; app.quit();
    }, Number(process.env.WS_DEBUG));
  }
  win.webContents.once('did-finish-load', () => showOverlay());
});

app.on('second-instance', () => showOverlay());
app.on('before-quit', () => { app.isQuitting = true; });
app.on('will-quit', () => { globalShortcut.unregisterAll(); stopGesture(); });
app.on('window-all-closed', (e) => e.preventDefault());
