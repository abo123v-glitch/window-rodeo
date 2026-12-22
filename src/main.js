const { app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, screen, shell, nativeImage, powerMonitor } = require('electron');
const { execFile, spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const makeExtras = require('./extras');

const HELPER = app.isPackaged
  ? path.join(process.resourcesPath, 'winctl')
  : path.join(__dirname, '..', 'native', 'winctl');

// Fallbacks if the chosen hotkey is taken. No Option key: Option-click closes windows.
const HOTKEY_FALLBACKS = ['Control+Command+W', 'Control+Shift+Space', 'F13'];
const LEAVE_MS = 80; // closing animation (matches --out in style.css)
const CATCH_MS = 260; // after going to a window: stay, unseen, to catch the second half of a double click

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
  desktops: true,
  ...makeExtras.EXTRAS, // all off
};

const wins = new Map(); // display id -> BrowserWindow
let tray = null;
let mode = 'hidden'; // hidden | overlay | leaving | setup
let trustTimer = null;
let gestureProc = null;
let activeHotkey = '';
let settings = { ...DEFAULTS };
const iconCache = new Map();

const DEV_RUN = !!(process.env.WS_SHOT || process.env.WS_DEBUG);

// Pictures of the windows. They are private, so they only live as long as they are useful:
// a closed window's picture is deleted, and all of them go when the app starts or quits.
const thumbDir = () => path.join(app.getPath('temp'), DEV_RUN ? 'windowsweep-thumbs-dev' : 'windowsweep-thumbs');

function clearThumbs() {
  try { fs.rmSync(thumbDir(), { recursive: true, force: true }); } catch {}
}

function dropOldThumbs(keep) {
  try {
    for (const f of fs.readdirSync(thumbDir())) {
      if (!keep.has(path.parse(f).name)) fs.rmSync(path.join(thumbDir(), f), { force: true });
    }
  } catch {}
}

// Dev only: WS_DEMO=<folder> shows made-up windows from <folder>/demo.json with
// pictures from <folder>/thumbs, for README screenshots. It never touches real
// windows, and keeps its settings and groups in its own throwaway folder.
const DEMO = DEV_RUN && process.env.WS_DEMO ? path.resolve(process.env.WS_DEMO) : '';
if (DEMO) app.setPath('userData', path.join(DEMO, 'userdata'));
const demoData = () => JSON.parse(fs.readFileSync(path.join(DEMO, 'demo.json'), 'utf8'));
if (!DEV_RUN && !app.requestSingleInstanceLock()) app.exit(0);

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
    // a run that failed says nothing about the icons: ask again next time
    if (!got.error) for (const p of missing) iconCache.set(p, got[p] || '');
  }
  for (const a of apps) a.icon = iconCache.get(a.bundlePath) || '';
}

// ---------- settings ----------

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

// Written to the side and then swapped in, so a crash half way cannot leave a broken file.
function writeJson(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.new`, JSON.stringify(data, null, 2));
    fs.renameSync(`${file}.new`, file);
  } catch {}
}

function loadSettings() {
  try {
    settings = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) };
  } catch {}
}

const saveSettings = () => writeJson(settingsFile(), settings);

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
    works: extras.publicWorks(),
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
  const cid = conn();
  const wids = new WeakMap();
  setBlur = (w, radius) => {
    if (!wids.has(w)) {
      const m = /window:(\d+)/.exec(w.getMediaSourceId());
      if (!m || m[1] === '0') return;
      wids.set(w, Number(m[1]));
    }
    blur(cid, wids.get(w), Math.max(0, Math.round(radius)));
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
        if (line === 'touch') {
          if (mode === 'hidden') warmList(); // a swipe up has begun: get the window list ready
        } else if (line === 'up' && mode !== 'overlay') showOverlay();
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
    const g = JSON.parse(fs.readFileSync(groupsFile(), 'utf8'));
    return Array.isArray(g) ? g.filter((x) => x && Array.isArray(x.members)) : [];
  } catch {
    return [];
  }
}

const saveGroups = (groups) => writeJson(groupsFile(), groups);

// ---------- the optional extras (src/extras.js) ----------

const ungrouped = new Set(); // groups that were removed on purpose
let groupsNo = 0; // goes up with every change to the groups
const extras = makeExtras({
  HELPER,
  helper,
  settings: () => settings,
  send: (what, data) => broadcast('x', { what, data }),
  writeJson,
  dataFile: (name) => path.join(app.getPath('userData'), name),
  freshList: () => { listCache.promise = null; warmList(); return listCache.promise; },
  thumbDir,
  icons: loadIcons,
  hide: () => hideOverlay(false, CATCH_MS),
  groupsOf: (id) => loadGroups().filter((g) => g.members.includes(id)).map(({ id: gid, name, color }) => ({ id: gid, name, color })),
  // a window that was closed and brought back has a new id
  regroup: (id, from) => {
    let groups = loadGroups();
    for (const g of from) {
      const at = groups.find((o) => o.id === g.id);
      if (at) at.members = [...at.members.filter((m) => m !== id), id];
      else if (!ungrouped.has(g.id)) groups.push({ ...g, members: [id] }); // it was the only one in it
    }
    if (settings.xGroups) groups = extras.describe(groups);
    groupsNo++;
    saveGroups(groups);
    listCache.promise = null;
    broadcast('groups', groups);
  },
  onScreen: ([x, y, w, h]) => screen.getAllDisplays().some(({ workArea: a }) => // enough of it to grab
    Math.min(x + w, a.x + a.width) - Math.max(x, a.x) > 80 && y >= a.y - 5 && y < a.y + a.height - 40 && h > 0),
});

// ---------- windows: one overlay per screen ----------

// Above everything, on every desktop. Set once, not on each opening.
function floatOnTop(w) {
  w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  w.setAlwaysOnTop(true, 'pop-up-menu');
}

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
      backgroundThrottling: false, // stay awake while hidden, so opening does not wait for a wake-up
      nodeIntegration: false,
    },
  });
  floatOnTop(w);
  w.loadFile(path.join(__dirname, 'ui', 'index.html'));
  w.on('blur', () => {
    if (process.env.WS_KEEP_OPEN || mode !== 'overlay') return;
    const mine = openNo;
    // moving between our own screens is not leaving, and neither is a blur left over from the last closing
    setTimeout(() => {
      if (mine === openNo && mode === 'overlay' && !BrowserWindow.getFocusedWindow()) hideOverlay();
    }, 80);
  });
  // A page that crashed would come up empty from then on: replace it.
  w.webContents.on('render-process-gone', () => {
    if (app.isQuitting) return;
    for (const [id, x] of wins) if (x === w) wins.delete(id);
    if (mode !== 'hidden') hideNow();
    if (!w.isDestroyed()) w.destroy();
    setTimeout(syncWindows, 1000);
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
    if (!ids.has(id) || w.isDestroyed()) {
      wins.delete(id);
      if (!w.isDestroyed()) w.destroy();
    }
  }
  for (const d of displays) if (!wins.has(d.id)) wins.set(d.id, createWindow());
}

// A screen came, went or changed size. An open overlay no longer fits, so close it;
// the permission box may have been on the screen that is gone, so bring it back.
function screensChanged() {
  const was = mode;
  if (was === 'overlay' || was === 'leaving') hideNow();
  syncWindows();
  if (was === 'setup' && (!setupWin || setupWin.isDestroyed())) showSetup();
}

/** Resolves when the page is ready, and also if its window goes away or takes too long. */
function whenLoaded(w) {
  if (!w || w.isDestroyed() || !w.webContents.isLoading()) return Promise.resolve();
  return new Promise((r) => {
    w.webContents.once('did-finish-load', r);
    w.once('closed', r);
    setTimeout(r, 4000);
  });
}

function cursorDisplay() {
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
}

function hideNow() {
  if (mode === 'overlay') broadcast('leave'); // the pages have to know, or they go on working unseen
  clearInterval(trustTimer);
  for (const w of wins.values()) {
    if (w.isDestroyed()) continue;
    w.hide();
    if (mode === 'setup') floatOnTop(w); // the permission box had made it an ordinary window
  }
  clearInterval(blurTimer);
  blurNow = 0;
  callOffLeaving();
  extras.stopReading();
  if (!process.env.WS_KEEP_OPEN) app.hide(); // hand focus back to the app that was in front
}

let liftWaiter = null;
let leaving = null; // the closing that is under way; opening again calls it off

// byGesture: fingers are still on the trackpad, so stay (invisible) until they lift,
// otherwise their leftover movement scrolls the app behind.
function hideOverlay(byGesture, atLeast = 0) {
  if (mode === 'hidden' || mode === 'leaving') return;
  if (mode === 'setup') return hideNow();
  mode = 'leaving';
  const fade = settings.motion ? LEAVE_MS : 0;
  broadcast('leave');
  rampBlur(0, fade);
  const mine = { done: false };
  leaving = mine;
  const finish = () => {
    if (mine.done) return;
    mine.done = true;
    leaving = null;
    liftWaiter = null;
    hideNow();
  };
  if (byGesture === true) {
    const earliest = Date.now() + fade + 20;
    liftWaiter = () => setTimeout(finish, Math.max(0, earliest - Date.now()) + 40);
    setTimeout(finish, fade + 900); // never wait longer than this
  } else {
    setTimeout(finish, Math.max(fade + 16, atLeast));
  }
}

function callOffLeaving() {
  if (leaving) leaving.done = true;
  leaving = null;
  liftWaiter = null;
  mode = 'hidden';
}

let setupWin = null; // the window that is being used as the permission box

async function showSetup() {
  if (mode === 'setup' && setupWin && !setupWin.isDestroyed()) {
    // already open, perhaps buried under System Settings
    setupWin.show();
    app.focus({ steal: true });
    return setupWin.focus();
  }
  mode = 'setup';
  syncWindows();
  const d = cursorDisplay();
  const w = setupWin = wins.get(d.id);
  await whenLoaded(w);
  if (mode !== 'setup' || !w || w.isDestroyed()) return;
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
    if (t.trusted && mode === 'setup') showOverlay();
  }, 1500);
}

function closeSetup() {
  clearInterval(trustTimer);
  if (setupWin && !setupWin.isDestroyed()) {
    setupWin.hide();
    floatOnTop(setupWin);
  }
  setupWin = null;
  mode = 'hidden';
}

let openNo = 0; // counts openings
// While the Mac is locked, macOS shows us no windows at all. Asked each time, so it can never be stuck.
const isLocked = () => !DEV_RUN && powerMonitor.getSystemIdleState(3600) === 'locked';

async function showOverlay(extra = {}) {
  try {
    await openOverlay(extra);
  } catch (e) {
    // a screen vanished half way, say. Never stay stuck between open and closed
    if (process.env.WS_DEBUG) console.log('OPENERR', String(e && e.stack));
    hideNow();
  }
}

async function openOverlay(extra) {
  if (isLocked()) return;
  if (mode === 'leaving') callOffLeaving();
  if (mode === 'overlay') return;
  // Ask about the permission only until it has been seen once; after that the overlay opens at once.
  if (!trustedOnce) {
    const t = await helper(['trust']);
    if (!t.trusted) return showSetup();
    trustedOnce = true;
  }
  if (mode === 'setup') closeSetup();
  if (mode !== 'hidden') return;
  mode = 'overlay';
  const mine = ++openNo;
  extras.opened();
  warmList(); // the list is fetched while the window comes up, not after
  syncWindows();
  const cur = cursorDisplay();
  const displays = screen.getAllDisplays();
  let targets = settings.allScreens ? displays : [cur];
  // the screen under the pointer goes last, so it ends up focused
  targets.sort((a, b) => (a.id === cur.id) - (b.id === cur.id));
  await Promise.all(targets.map((d) => whenLoaded(wins.get(d.id))));
  if (mode !== 'overlay' || mine !== openNo) return; // closed again while the page was loading
  targets = targets.filter((d) => wins.has(d.id) && !wins.get(d.id).isDestroyed()); // unplugged meanwhile
  if (!targets.length) return hideNow();
  // hand every page its contents first, so they draw while the windows come up
  for (const d of targets) {
    const w = wins.get(d.id);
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
  }
  setAllBlur(0);
  for (const d of targets) {
    const w = wins.get(d.id);
    if (d.id === cur.id) {
      w.show();
      app.focus({ steal: true });
      w.focus();
      w.webContents.focus();
    } else {
      w.showInactive();
    }
  }
  rampBlur(settings.blur, 110);
  // macOS sometimes refuses the first request for the keyboard; ask again
  for (const delay of [250, 700]) {
    setTimeout(() => {
      if (mine !== openNo || mode !== 'overlay' || BrowserWindow.getFocusedWindow()) return;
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
  else showOverlay(); // also brings a buried permission box back
}

// ---------- ipc ----------

let listCache = { at: 0, promise: null };
let trustedOnce = false;
const LIST_FRESH_MS = 900;

// Start reading the window list early; the overlay's own request then reuses this run.
function warmList() {
  const now = Date.now();
  if (listCache.promise && now - listCache.at < LIST_FRESH_MS) return;
  listCache = { at: now, promise: buildList() };
}

async function buildList() {
  if (DEMO) {
    const d = demoData();
    await loadIcons(d.apps);
    return { trusted: true, apps: d.apps, groups: d.groups || [], desktops: nameDesktops(d.displays || []) };
  }
  const groupsThen = groupsNo;
  const data = await helper(['list']);
  if (data.error) {
    listCache.promise = null; // a scan that failed is not an answer: let the next request try again
    return { trusted: true, error: data.error };
  }
  if (!data.trusted) {
    // the permission was switched off while running: say so instead of showing a dead overlay
    trustedOnce = false;
    if (mode === 'overlay') { hideNow(); showSetup(); }
    return { trusted: false };
  }
  if (!data.apps.length) listCache.promise = null; // may be a hiccup right after unlocking: never serve it twice
  await loadIcons(data.apps);
  const desktops = nameDesktops(data.displays || []);
  const screenOf = new Map(desktops.map((d) => [d.id, d.displayId]));
  for (const a of data.apps) {
    for (const w of a.windows) {
      w.displayId = screenOf.get((w.spaces || [])[0])
        || screen.getDisplayMatching({ x: w.x, y: w.y, width: Math.max(1, w.w), height: Math.max(1, w.h) }).id;
    }
  }
  // Forget a group member only when macOS itself no longer knows the window. An app that was
  // too slow to answer this once must not lose its place in the group.
  // (Windows kept on top of others are not in `known`, so what was listed counts as well.)
  const known = new Set(data.known || []);
  for (const a of data.apps) for (const w of a.windows) known.add(w.id);
  let groups = loadGroups();
  if (settings.xGroups) {
    const before = JSON.stringify(groups);
    const kept = await extras.onList(data, groups);
    // changed since this list was asked for? Then that is newer, and may hold windows this list does not know yet
    if (groupsNo !== groupsThen) groups = loadGroups();
    else {
      if (JSON.stringify(kept) !== before) saveGroups(kept);
      groups = kept;
    }
  } else if (data.known && data.known.length && groupsNo === groupsThen) {
    const kept = groups
      .map((g) => ({ ...g, members: g.members.filter((id) => known.has(id) || id.startsWith('gone:')) })) // (those wait for a restart, see extras.js)
      .filter((g) => g.members.length);
    if (JSON.stringify(kept) !== JSON.stringify(groups)) saveGroups(kept);
    groups = kept;
  }
  if (!settings.xGroups) await extras.onList(data, groups);
  return { trusted: true, apps: data.apps, groups, desktops, known: [...known].map((id) => id.split(':')[1]) };
}

/** Flat list of desktops, numbered the way Mission Control does; full-screen apps carry no number. */
function nameDesktops(displays) {
  const screens = new Map(screen.getAllDisplays().map((d) => [d.id, d.bounds]));
  const first = screen.getPrimaryDisplay();
  let n = 0;
  return displays.flatMap((d) => {
    const displayId = screens.has(d.display) || DEMO ? d.display : 0;
    const bounds = screens.get(d.display) || first.bounds;
    return d.spaces.map((sp) => ({
      id: sp.id,
      displayId,
      bounds,
      current: sp.id === d.current,
      full: sp.full,
      name: sp.full ? '' : `Desktop ${++n}`,
    }));
  });
}

// Both screens ask at the same moment; answer them from one helper run.
ipcMain.handle('list', async () => {
  const now = Date.now();
  if (!listCache.promise || now - listCache.at > LIST_FRESH_MS) listCache = { at: now, promise: buildList() };
  const { known, ...list } = await listCache.promise; // `known` is only for this side
  return list;
});

ipcMain.handle('act', async (_e, cmd, ids) => {
  if (!['close', 'minimize', 'raise'].includes(cmd) || !Array.isArray(ids) || !ids.length) return { ok: false };
  if (DEMO) return { ok: false };
  if (cmd === 'raise') hideOverlay(false, CATCH_MS);
  if (cmd === 'close') ids = ids.filter((id) => !extras.isPinned(id)); // checked here too, not only on the page
  if (!ids.length) return { ok: false };
  const batch = cmd === 'close' ? await extras.beforeClose(ids) : null;
  listCache.promise = null;
  const r = await helper([cmd, ...ids.map(String)]);
  listCache.promise = null; // a list read while this was running may be half old
  extras.afterClose(batch);
  return r;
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
  return placeWindows(ids.map((id, i) => {
    const c = i % cols, r = Math.floor(i / cols);
    return [id, a.x + gap + c * (cw + gap), a.y + gap + r * (ch + gap), cw, ch];
  }));
});

async function placeWindows(frames) {
  hideOverlay(false, CATCH_MS);
  listCache.promise = null;
  await helper(['frame', ...frames.map((f) => f.join(':'))]);
  return helper(['raise', ...frames.map((f) => String(f[0]))]);
}

// Snap: each window gets a part of the screen the request came from, given as fractions.
ipcMain.handle('place', async (e, items) => {
  if (DEMO || !settings.xSnap || !Array.isArray(items)) return { ok: false };
  items = items.filter((it) => it && /^\d+:\d+$/.test(it.id) && Array.isArray(it.zone) && it.zone.length === 4 && it.zone.every((n) => n >= 0 && n <= 1));
  if (!items.length) return { ok: false };
  const a = screen.getDisplayMatching(BrowserWindow.fromWebContents(e.sender).getBounds()).workArea;
  const gap = 8;
  return placeWindows(items.map(({ id, zone: [x, y, w, h] }) => {
    // whole points between neighbours, the full gap at the screen's edges
    const l = a.x + Math.round(x * (a.width - gap)) + gap, t = a.y + Math.round(y * (a.height - gap)) + gap;
    const r = a.x + Math.round((x + w) * (a.width - gap)), b = a.y + Math.round((y + h) * (a.height - gap));
    return [id, l, t, r - l, b - t];
  }));
});

ipcMain.handle('x', async (_e, what, arg) => {
  if (DEMO) {
    const r = (demoData().x || {})[what] || {};
    if (r.apps) await loadIcons(r.apps);
    return r;
  }
  const r = await extras.run(what, arg);
  if (what === 'pin') listCache.promise = null; // the list carries the pins
  return r;
});

// macOS puts its question under the overlay, so step aside while it is asked.
ipcMain.handle('tabs:grant', async (_e, bundleId) => {
  if (DEMO || !settings.xTabs || !/^[\w.-]+$/.test(String(bundleId))) return;
  hideNow();
  await new Promise((done) => execFile(HELPER, ['automation', bundleId, 'prompt'], { timeout: 180000 }, done));
  showOverlay();
});

ipcMain.handle('groups:save', (e, groups) => {
  if (!Array.isArray(groups)) return false;
  for (const g of loadGroups()) if (!groups.some((o) => o && o.id === g.id)) ungrouped.add(g.id);
  if (settings.xGroups) groups = extras.describe(groups);
  groupsNo++;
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
  const listed = await (listCache.promise || buildList());
  const all = (listed.apps || []).flatMap((a) => a.windows);
  const dir = thumbDir();
  if (!all.length) return { access: true, dir };
  // what is in front of you comes first
  all.sort((a, b) => Number(b.onScreen) - Number(a.onScreen) || a.z - b.z);
  const wids = all.map((w) => String(w.wid));
  // an app that was too slow to answer keeps its pictures: only closed windows lose them
  dropOldThumbs(new Set([...wids, ...(listed.known || [])]));
  const r = await shoot(dir, 1200, wids);
  extras.readText(r.fresh, all.map((w) => w.wid), mode === 'overlay');
  extras.foldersAhead();
  return { access: r.access, dir };
}

/** Take pictures of these windows and pass each one on to the overlay as soon as it is there. One run at a time. */
let shooting = Promise.resolve();
function shoot(dir, width, wids) {
  // a helper that could not start costs this one round, not all that follow
  const run = shooting.then(() => shootNow(dir, width, wids)).catch(() => ({ access: true, dir, fresh: [] }));
  shooting = run;
  return run;
}

function shootNow(dir, width, wids) {
  return new Promise((resolve) => {
    const p = spawn(HELPER, ['thumbs', dir, String(width), ...wids], { stdio: ['ignore', 'pipe', 'ignore'] });
    const stop = setTimeout(() => p.kill(), 15000);
    const fresh = [];
    let buf = '', access = true, batch = [], timer = null;
    // pass pictures on as they are ready, a few at a time
    const flush = () => {
      clearTimeout(timer);
      timer = null;
      if (batch.length) broadcast('thumbs', { dir, pics: batch });
      batch = [];
    };
    p.stdout.on('data', (d) => {
      buf += d.toString();
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        const m = /^(new|same) (\d+)$/.exec(line);
        if (m) {
          batch.push([Number(m[2]), m[1] === 'new']);
          if (m[1] === 'new') fresh.push(Number(m[2]));
        } else try { access = JSON.parse(line).access !== false; } catch {}
      }
      if (batch.length && !timer) timer = setTimeout(flush, 40);
    });
    const end = () => { clearTimeout(stop); flush(); resolve({ access, dir, fresh }); };
    p.on('error', end);
    p.on('close', end);
  });
}

// One window zoomed far in: the same picture again, at its full sharpness.
ipcMain.handle('sharp', async (_e, wid) => {
  if (DEMO || !Number.isInteger(wid) || mode !== 'overlay') return;
  if (thumbJob.promise) await thumbJob.promise; // or the usual picture would land on top of the sharp one
  await shoot(thumbDir(), 2800, [String(wid)]);
});

ipcMain.handle('thumbs', (e) => {
  if (DEMO) {
    const dir = path.join(DEMO, 'thumbs');
    e.sender.send('thumbs', { dir, pics: demoData().apps.flatMap((x) => x.windows.map((w) => [w.wid, true])) });
    return { access: true, dir };
  }
  if (process.env.WS_FAKE_NOACCESS) return { access: false, dir: thumbDir() };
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
  if (Object.keys(patch).some((k) => k in makeExtras.EXTRAS)) {
    if (!settings.xTabs && settings.view === 'tabs') settings.view = 'grid';
    if (!settings.xMem && settings.view === 'mem') settings.view = 'grid';
    saveSettings();
    listCache.promise = null;
    extras.apply();
  }
  if ('blur' in patch && mode === 'overlay') applyBlur();
  const state = { ...publicState(), hotkeyOk };
  broadcast('settings', state);
  return state;
});

// ---------- app ----------

// Without a menu of our own, Electron adds one whose ⌘R reloads the overlay into a blank page
// and whose ⌘Q quits. The Edit part has to stay: copy and paste in the search box come from it.
function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'WindowSweep', submenu: [{ label: 'Close', accelerator: 'Command+W', click: () => hideOverlay() }] },
    { role: 'editMenu' },
  ]));
}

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
  clearThumbs();
  buildMenu();
  if (process.env.WS_SHOT) return devShot();
  syncWindows();
  if (!process.env.WS_NOTRAY) buildTray(); // tests leave the menu bar alone
  registerHotkey(settings.hotkey);
  startGesture();
  extras.apply();
  powerMonitor.on('resume', () => setTimeout(startGesture, 2000));
  powerMonitor.on('lock-screen', () => {
    if (mode === 'overlay' || mode === 'leaving') hideNow();
  });
  powerMonitor.on('unlock-screen', () => {
    listCache.promise = null;
    setTimeout(startGesture, 2000);
  });
  screen.on('display-added', screensChanged);
  screen.on('display-removed', screensChanged);
  screen.on('display-metrics-changed', (_e, _d, what) => { if (what.includes('bounds')) screensChanged(); });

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
app.on('will-quit', () => { globalShortcut.unregisterAll(); stopGesture(); extras.stop(); clearThumbs(); });
app.on('window-all-closed', (e) => e.preventDefault());
