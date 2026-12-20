const { app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, screen, shell, nativeImage, powerMonitor } = require('electron');
const { execFile, spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const HELPER = app.isPackaged
  ? path.join(process.resourcesPath, 'winctl')
  : path.join(__dirname, '..', 'native', 'winctl');

// Fallbacks if the chosen hotkey is taken. No Option key: Option-click closes windows.
const HOTKEY_FALLBACKS = ['Control+Command+W', 'Control+Shift+Space', 'F13'];
const LEAVE_MS = 110; // closing animation
const LINGER_MS = 140; // stay invisible a moment longer, so leftover scrolling does not reach the app behind

const DEFAULTS = {
  hotkey: 'Control+Command+W',
  gesture: true,
  allScreens: true,
  bgOpacity: 0.8,
  blur: 26,
  hoverZoom: 1.7,
  tileSize: 236,
  sort: 'app',
  view: 'grid',
  motion: true,
};

const wins = new Map(); // display id -> BrowserWindow
let tray = null;
let mode = 'hidden'; // hidden | overlay | leaving | setup
let trustTimer = null;
let gestureProc = null;
let activeHotkey = '';
let settings = { ...DEFAULTS };
const iconCache = new Map();
const thumbDir = () => path.join(app.getPath('temp'), 'windowsweep-thumbs');

const DEV_RUN = !!(process.env.WS_SHOT || process.env.WS_DEBUG);

// Dev only: WS_DEMO=<folder> shows made-up windows from <folder>/demo.json with
// pictures from <folder>/thumbs, for README screenshots. It never touches real
// windows, and keeps its settings and groups in its own throwaway folder.
const DEMO = DEV_RUN && process.env.WS_DEMO ? path.resolve(process.env.WS_DEMO) : '';
if (DEMO) app.setPath('userData', path.join(DEMO, 'userdata'));
const demoData = () => JSON.parse(fs.readFileSync(path.join(DEMO, 'demo.json'), 'utf8'));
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

function loadSettings() {
  try {
    settings = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) };
  } catch {}
}

function saveSettings() {
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
  } catch {}
}

const hotkeyLabel = (k = activeHotkey) =>
  (k || '')
    .replace('Control', '⌃').replace('Command', '⌘').replace('Shift', '⇧').replace('Alt', '⌥')
    .replace(/\+/g, '');

function registerHotkey(wanted) {
  globalShortcut.unregisterAll();
  const tryList = [wanted, ...HOTKEY_FALLBACKS.filter((k) => k !== wanted)];
  activeHotkey = tryList.find((k) => {
    try { return k && globalShortcut.register(k, toggle); } catch { return false; }
  }) || '';
  return activeHotkey === wanted;
}

function publicState() {
  return {
    settings,
    hotkey: hotkeyLabel(),
    openAtLogin: app.getLoginItemSettings().openAtLogin,
    screens: screen.getAllDisplays().length,
    canBlur: !!setBlur,
  };
}

function broadcast(channel, payload, except) {
  for (const w of wins.values()) {
    if (w !== except && !w.isDestroyed()) w.webContents.send(channel, payload);
  }
}

// ---------- real background blur (private macOS call, optional) ----------

let setBlur = null;
try {
  const koffi = require('koffi');
  const sky = koffi.load('/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight');
  const conn = sky.func('int CGSMainConnectionID()');
  const blur = sky.func('int CGSSetWindowBackgroundBlurRadius(int cid, uint32_t wid, int radius)');
  setBlur = (w, radius) => {
    const m = /window:(\d+)/.exec(w.getMediaSourceId());
    if (m) blur(conn(), Number(m[1]), Math.max(0, Math.round(radius)));
  };
} catch (e) {
  if (process.env.WS_DEBUG) console.log('BLURERR', String(e && e.message).slice(0, 300));
}

let blurNow = 0;
let blurTimer = null;

function setAllBlur(radius) {
  blurNow = radius;
  if (!setBlur) return;
  for (const w of wins.values()) {
    try { if (!w.isDestroyed()) setBlur(w, radius); } catch {}
  }
}

// Fade the blur in or out together with the overlay, so nothing snaps.
function rampBlur(to, ms) {
  clearInterval(blurTimer);
  if (!setBlur) return;
  if (!settings.motion || ms <= 0) return setAllBlur(to);
  const from = blurNow, start = Date.now();
  blurTimer = setInterval(() => {
    const t = Math.min(1, (Date.now() - start) / ms);
    setAllBlur(from + (to - from) * t);
    if (t >= 1) clearInterval(blurTimer);
  }, 16);
}

function applyBlur() {
  clearInterval(blurTimer);
  setAllBlur(settings.blur);
}

// ---------- trackpad: four fingers up opens, four fingers down leaves ----------

function startGesture() {
  stopGesture();
  if (!settings.gesture || DEV_RUN) return;
  try {
    gestureProc = spawn(HELPER, ['gesture'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let buf = '';
    gestureProc.stdout.on('data', (d) => {
      buf += d.toString();
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        if (line === 'touch') warmList(); // four fingers just landed: get the window list ready
        else if (line === 'up' && mode === 'hidden') showOverlay();
        else if (line === 'down' && mode === 'overlay') hideOverlay(true);
        else if (line === 'lift' && liftWaiter) liftWaiter();
      }
    });
    gestureProc.on('error', () => {});
    const mine = gestureProc;
    mine.on('exit', () => {
      if (gestureProc === mine && settings.gesture && !app.isQuitting) {
        gestureProc = null;
        setTimeout(startGesture, 3000);
      }
    });
  } catch {}
}

function stopGesture() {
  if (gestureProc) {
    const p = gestureProc;
    gestureProc = null;
    try { p.kill(); } catch {}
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

// ---------- windows: one overlay per screen ----------

function createWindow() {
  const w = new BrowserWindow({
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
  w.loadFile(path.join(__dirname, 'ui', 'index.html'));
  w.on('blur', () => {
    if (process.env.WS_KEEP_OPEN) return;
    // moving between our own screens is not leaving
    setTimeout(() => {
      if (mode === 'overlay' && !BrowserWindow.getFocusedWindow()) hideOverlay();
    }, 80);
  });
  w.on('close', (e) => {
    if (!app.isQuitting) {
      e.preventDefault();
      hideOverlay();
    }
  });
  return w;
}

function syncWindows() {
  const displays = screen.getAllDisplays();
  const ids = new Set(displays.map((d) => d.id));
  for (const [id, w] of wins) {
    if (!ids.has(id)) {
      wins.delete(id);
      w.destroy();
    }
  }
  for (const d of displays) if (!wins.has(d.id)) wins.set(d.id, createWindow());
}

function whenLoaded(w) {
  return w.webContents.isLoading()
    ? new Promise((r) => w.webContents.once('did-finish-load', r))
    : Promise.resolve();
}

function cursorDisplay() {
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
}

function hideNow() {
  clearInterval(trustTimer);
  for (const w of wins.values()) if (!w.isDestroyed()) w.hide();
  clearInterval(blurTimer);
  blurNow = 0;
  mode = 'hidden';
  if (!process.env.WS_KEEP_OPEN) app.hide(); // hand focus back to the app that was in front
}

let liftWaiter = null;

// byGesture: fingers are still on the trackpad, so stay (invisible) until they lift,
// otherwise their leftover movement scrolls the app behind.
function hideOverlay(byGesture) {
  if (mode === 'hidden' || mode === 'leaving') return;
  if (mode === 'setup') return hideNow();
  mode = 'leaving';
  const fade = settings.motion ? LEAVE_MS : 0;
  broadcast('leave');
  rampBlur(0, fade);
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    liftWaiter = null;
    hideNow();
  };
  if (byGesture === true) {
    const earliest = Date.now() + fade + 40;
    liftWaiter = () => setTimeout(finish, Math.max(0, earliest - Date.now()) + 60);
    setTimeout(finish, fade + 1100); // never wait longer than this
  } else {
    setTimeout(finish, fade + (settings.motion ? LINGER_MS : 0));
  }
}

async function showSetup() {
  mode = 'setup';
  syncWindows();
  const d = cursorDisplay();
  const w = wins.get(d.id);
  await whenLoaded(w);
  const bw = 520, bh = 340;
  w.setAlwaysOnTop(false);
  w.setVisibleOnAllWorkspaces(false, { skipTransformProcessType: true });
  w.setBounds({
    x: Math.round(d.workArea.x + (d.workArea.width - bw) / 2),
    y: Math.round(d.workArea.y + (d.workArea.height - bh) / 2),
    width: bw,
    height: bh,
  });
  if (setBlur) try { setBlur(w, 0); } catch {}
  w.webContents.send('mode', { mode: 'setup', ...publicState() });
  w.show();
  app.focus({ steal: true });
  w.focus();
  clearInterval(trustTimer);
  trustTimer = setInterval(async () => {
    const t = await helper(['trust']);
    if (t.trusted) {
      clearInterval(trustTimer);
      w.hide();
      mode = 'hidden';
      showOverlay();
    }
  }, 1500);
}

async function showOverlay(extra = {}) {
  if (mode === 'overlay' || mode === 'leaving') return;
  // Ask about the permission only until it has been seen once; after that the overlay opens at once.
  if (!trustedOnce) {
    const t = await helper(['trust']);
    if (!t.trusted) return showSetup();
    trustedOnce = true;
  }
  if (mode !== 'hidden') return;
  mode = 'overlay';
  warmList(); // the list is fetched while the window comes up, not after
  syncWindows();
  const cur = cursorDisplay();
  const displays = screen.getAllDisplays();
  const targets = settings.allScreens ? displays : [cur];
  // the screen under the pointer goes last, so it ends up focused
  targets.sort((a, b) => (a.id === cur.id) - (b.id === cur.id));
  for (const d of targets) {
    const w = wins.get(d.id);
    await whenLoaded(w);
    w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    w.setAlwaysOnTop(true, 'pop-up-menu');
    w.setBounds(d.workArea);
    w.webContents.send('mode', {
      mode: 'overlay',
      ...publicState(),
      // null = this one overlay shows the windows of every screen
      displayId: settings.allScreens && displays.length > 1 ? d.id : null,
      display: d.bounds,
      main: d.id === cur.id,
      ...(d.id === cur.id ? extra : {}),
    });
    if (d.id === cur.id) {
      w.show();
      app.focus({ steal: true });
      w.focus();
      w.webContents.focus();
    } else {
      w.showInactive();
    }
  }
  setAllBlur(0);
  rampBlur(settings.blur, 150);
  // macOS sometimes refuses the first request for the keyboard; ask again
  for (const delay of [250, 700]) {
    setTimeout(() => {
      if (mode !== 'overlay' || BrowserWindow.getFocusedWindow()) return;
      const w = wins.get(cursorDisplay().id);
      if (!w || !w.isVisible()) return;
      app.focus({ steal: true });
      w.focus();
      w.webContents.focus();
    }, delay);
  }
}

function toggle() {
  if (mode === 'overlay') hideOverlay();
  else if (mode === 'hidden') showOverlay();
}

// ---------- ipc ----------

let listCache = { at: 0, promise: null };
let trustedOnce = false;

// Start reading the window list early; the overlay's own request then reuses this run.
function warmList() {
  const now = Date.now();
  if (listCache.promise && now - listCache.at < 900) return;
  listCache = { at: now, promise: buildList() };
}

async function buildList() {
  if (DEMO) {
    const d = demoData();
    await loadIcons(d.apps);
    return { trusted: true, apps: d.apps, groups: d.groups || [] };
  }
  const data = await helper(['list']);
  if (data.error || !data.trusted) {
    if (!data.trusted) trustedOnce = false;
    return { trusted: !!data.trusted, apps: [], groups: [], error: data.error };
  }
  await loadIcons(data.apps);
  for (const a of data.apps) {
    for (const w of a.windows) {
      w.displayId = screen.getDisplayMatching({ x: w.x, y: w.y, width: Math.max(1, w.w), height: Math.max(1, w.h) }).id;
    }
  }
  const alive = new Set(data.apps.flatMap((a) => a.windows.map((w) => w.id)));
  const groups = loadGroups()
    .map((g) => ({ ...g, members: g.members.filter((id) => alive.has(id)) }))
    .filter((g) => g.members.length);
  saveGroups(groups);
  return { trusted: true, apps: data.apps, groups };
}

// Both screens ask at the same moment; answer them from one helper run.
ipcMain.handle('list', () => {
  const now = Date.now();
  if (!listCache.promise || now - listCache.at > 600) listCache = { at: now, promise: buildList() };
  return listCache.promise;
});

ipcMain.handle('act', async (_e, cmd, ids) => {
  if (!['close', 'minimize', 'raise'].includes(cmd) || !Array.isArray(ids) || !ids.length) return { ok: false };
  if (DEMO) return { ok: false };
  if (cmd === 'raise') hideOverlay();
  listCache.promise = null;
  return helper([cmd, ...ids.map(String)]);
});

// Put the chosen windows side by side in a grid on the screen the request came from.
ipcMain.handle('arrange', async (e, ids) => {
  if (DEMO || !Array.isArray(ids) || !ids.length) return { ok: false };
  const from = BrowserWindow.fromWebContents(e.sender);
  const a = screen.getDisplayMatching(from.getBounds()).workArea;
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
  listCache.promise = null;
  await helper(['frame', ...frames]);
  return helper(['raise', ...ids.map(String)]);
});

ipcMain.handle('groups:save', (e, groups) => {
  if (!Array.isArray(groups)) return false;
  saveGroups(groups);
  listCache.promise = null;
  broadcast('groups', groups, BrowserWindow.fromWebContents(e.sender));
  return true;
});

ipcMain.handle('hide', () => { hideOverlay(); });

ipcMain.handle('focus-me', (e) => {
  const w = BrowserWindow.fromWebContents(e.sender);
  if (mode === 'overlay' && w && !w.isFocused()) w.focus();
});

// Pictures of the windows. Needs the Screen Recording permission.
// Every screen asks at once; one capture run serves them all.
let thumbJob = { at: 0, promise: null };

async function captureThumbs() {
  const listed = listCache.promise ? await listCache.promise : await buildList();
  const wids = (listed.apps || []).flatMap((a) => a.windows.map((w) => String(w.wid)));
  if (!wids.length) return { access: true, done: [], dir: thumbDir() };
  const r = await helper(['thumbs', thumbDir(), '1200', ...wids]);
  return { access: r.access !== false, done: r.done || [], dir: thumbDir() };
}

ipcMain.handle('thumbs', () => {
  if (DEMO) {
    const dir = path.join(DEMO, 'thumbs');
    return { access: true, dir, done: demoData().apps.flatMap((x) => x.windows.map((w) => w.wid)) };
  }
  if (process.env.WS_FAKE_NOACCESS) return { access: false, done: [], dir: thumbDir() };
  const now = Date.now();
  if (!thumbJob.promise || now - thumbJob.at > 1500) thumbJob = { at: now, promise: captureThumbs() };
  return thumbJob.promise;
});

ipcMain.handle('screen:grant', async () => {
  hideNow();
  await helper(['screen', 'prompt']);
  shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
  return true;
});

ipcMain.handle('grant', async () => {
  await helper(['trust', 'prompt']);
  shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
  return true;
});

ipcMain.handle('settings:set', (_e, patch) => {
  if (!patch || typeof patch !== 'object') return publicState();
  let hotkeyOk = true;
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'openAtLogin') {
      app.setLoginItemSettings({ openAtLogin: !!v });
    } else if (k === 'hotkey') {
      const before = settings.hotkey;
      hotkeyOk = registerHotkey(String(v));
      settings.hotkey = hotkeyOk ? String(v) : before;
      if (!hotkeyOk) registerHotkey(before);
    } else if (k in DEFAULTS && typeof v === typeof DEFAULTS[k]) {
      settings[k] = v;
    }
  }
  saveSettings();
  if ('gesture' in patch) startGesture();
  if ('blur' in patch && mode === 'overlay') applyBlur();
  const state = { ...publicState(), hotkeyOk };
  broadcast('settings', state);
  return state;
});

// ---------- app ----------

function buildTray() {
  tray = new Tray(nativeImage.createEmpty());
  tray.setTitle('▦');
  tray.setToolTip('WindowSweep');
  const menu = () =>
    Menu.buildFromTemplate([
      { label: `Show windows   ${hotkeyLabel()}`, click: () => showOverlay() },
      { label: 'Settings…', click: () => showOverlay({ openSettings: true }) },
      { type: 'separator' },
      { label: 'Quit WindowSweep', click: () => { app.isQuitting = true; app.quit(); } },
    ]);
  tray.on('click', () => tray.popUpContextMenu(menu()));
  tray.on('right-click', () => tray.popUpContextMenu(menu()));
}

// Dev only: WS_SHOT=/path.png renders the overlay in a hidden window and saves a picture.
async function devShot() {
  const w = createWindow();
  wins.set(-1, w);
  const size = (process.env.WS_SHOT_SIZE || '1728x1000').split('x').map(Number);
  w.setBounds({ x: 0, y: 0, width: size[0], height: size[1] });
  await whenLoaded(w);
  mode = 'shot';
  if (process.env.WS_SHOT_SETTINGS) Object.assign(settings, JSON.parse(process.env.WS_SHOT_SETTINGS));
  w.webContents.send('mode', {
    mode: process.env.WS_SHOT_MODE || 'overlay',
    ...publicState(),
    hotkey: '⌃⌘W',
    displayId: null,
    display: screen.getPrimaryDisplay().bounds,
    main: true,
  });
  await new Promise((r) => setTimeout(r, 3800));
  if (process.env.WS_SHOT_JS) {
    const out = await w.webContents.executeJavaScript(process.env.WS_SHOT_JS).catch((e) => `ERR ${e}`);
    console.log('JS>', JSON.stringify(out));
    await new Promise((r) => setTimeout(r, 700));
  }
  const img = await w.webContents.capturePage();
  fs.writeFileSync(process.env.WS_SHOT, img.toPNG());
  app.isQuitting = true;
  app.quit();
}

app.whenReady().then(() => {
  if (app.dock) app.dock.hide();
  loadSettings();
  if (process.env.WS_SHOT) return devShot();
  syncWindows();
  buildTray();
  registerHotkey(settings.hotkey);
  startGesture();
  powerMonitor.on('resume', () => setTimeout(startGesture, 2000));
  powerMonitor.on('unlock-screen', () => setTimeout(startGesture, 2000));
  screen.on('display-added', syncWindows);
  screen.on('display-removed', syncWindows);

  if (process.env.WS_DEBUG) {
    setTimeout(() => {
      const state = [...wins].map(([id, w]) => ({ id, visible: w.isVisible(), focused: w.isFocused(), bounds: w.getBounds() }));
      console.log('DEBUG', JSON.stringify({ hotkey: activeHotkey, mode, blur: !!setBlur, wins: state }));
      if (process.env.WS_DEBUG_HIDE) hideOverlay();
      if (process.env.WS_DEBUG_REOPEN) {
        // the everyday path: close, then open again
        setTimeout(() => showOverlay(), 1300);
        setTimeout(() => {
          const f = [...wins].map(([id, w]) => `${id}:${w.isVisible() ? 'vis' : 'hid'}:${w.isFocused() ? 'FOCUS' : 'nofocus'}`);
          console.log('REOPEN', mode, f.join(' '));
        }, 2700);
      }
      setTimeout(() => { app.isQuitting = true; app.quit(); }, process.env.WS_DEBUG_REOPEN ? 3200 : process.env.WS_DEBUG_HIDE ? 900 : 0);
    }, Number(process.env.WS_DEBUG));
  }

  // Started by macOS at login: stay quiet in the menu bar until asked.
  if (!app.getLoginItemSettings().wasOpenedAtLogin) showOverlay();
});

app.on('second-instance', () => showOverlay());
app.on('before-quit', () => { app.isQuitting = true; });
app.on('will-quit', () => { globalShortcut.unregisterAll(); stopGesture(); });
app.on('window-all-closed', (e) => e.preventDefault());
