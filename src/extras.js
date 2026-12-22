// The optional extras. Every one is off until it is switched on in Settings,
// and one that is off runs nothing: no helper, no timer, no file.
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EXTRAS = {
  xUndo: false, // bring back what was just closed
  xWork: false, // workspaces: save a set of windows, open it again
  xGroups: false, // groups find their windows again after a restart
  xClean: false, // point out windows not used for days
  cleanDays: 3,
  xPeek: false, // hold Space for a full-size look
  xText: false, // search in what the windows show
  xSnap: false, // halves, thirds, quarters
  xTabs: false, // browser tabs
  xPin: false, // windows that cannot be closed by mistake
  xMem: false, // memory per app
};

const DAY = 864e5;
const BROWSERS = { 'com.google.Chrome': 'chrome', 'com.brave.Browser': 'chrome', 'com.microsoft.edgemac': 'chrome', 'com.vivaldi.Vivaldi': 'chrome', 'org.chromium.Chromium': 'chrome', 'com.apple.Safari': 'safari' };
const isFinder = (app) => /\/Finder\.app$/.test(app || '');
const isFolder = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Asks a browser about its tabs. Everything that comes from outside goes in as an argument, never as code.
const TABS_JXA = `function run(argv) {
  const [id, kind, what, json] = argv, app = Application(id);
  const cut = (u) => (u || '').slice(0, 2000);
  if (!app.running()) return '[]';
  if (what === 'list') {
    const out = [];
    const wins = app.windows.id();
    const names = kind === 'safari' ? app.windows.tabs.name() : app.windows.tabs.title();
    const urls = app.windows.tabs.url();
    const ids = kind === 'safari' ? null : app.windows.tabs.id();
    wins.forEach((w, i) => (names[i] || []).forEach((n, j) => out.push([String(w), ids ? String(ids[i][j]) : String(j + 1), n || '', cut((urls[i] || [])[j])])));
    return JSON.stringify(out);
  }
  const done = [];
  JSON.parse(json).forEach(([w, t, url], n) => {
    try {
      const win = app.windows.byId(isNaN(w) ? w : Number(w));
      let at = -1;
      if (kind === 'safari') {
        const urls = win.tabs.url().map(cut);
        if (urls[Number(t) - 1] === url) at = Number(t) - 1;
        else if (urls.indexOf(url) === urls.lastIndexOf(url)) at = urls.indexOf(url);
      } else at = win.tabs.id().map(String).indexOf(t);
      if (at < 0) return;
      let hidden = false;
      if (kind !== 'safari') try { hidden = win.mode() === 'incognito'; } catch (e) {}
      if (what === 'close') win.tabs[at].close();
      else {
        if (kind === 'safari') win.currentTab = win.tabs[at]; else win.activeTabIndex = at + 1;
        win.index = 1;
        app.activate();
      }
      done.push([n, hidden]);
    } catch (e) {}
  });
  return JSON.stringify(done);
}`;

module.exports = ({ HELPER, helper, settings, send, writeJson, dataFile, freshList, thumbDir, icons, hide, onScreen, groupsOf = () => [], regroup = () => {} }) => {
  /** What was saved, or `empty` when there is nothing or it does not have the same shape. */
  const load = (name, empty) => {
    const kind = (v) => (Array.isArray(v) ? 'list' : v === null ? 'null' : typeof v);
    try {
      const got = JSON.parse(fs.readFileSync(dataFile(name), 'utf8'));
      return kind(got) === kind(empty) && Object.keys(empty).every((k) => kind(got[k]) === kind(empty[k])) ? got : empty;
    } catch { return empty; }
  };
  const boot = Math.round(Date.now() / 1000 - os.uptime());
  const thisBoot = (b) => Math.abs((b || 0) - boot) < 120;
  let last = new Map(); // window id -> { a: app, w: window }, as last listed

  /**
   * The folder of these Finder windows, which the list does not know. Remembered only until the overlay
   * opens again: a window can move on to another folder of the same name.
   */
  const folderOf = new Map(); // window id -> { title, path, round }
  let round = 0;
  async function folders(rows) {
    const out = {}, ask = [];
    const mine = round;
    for (const { a, w } of rows) {
      if (w.path || !isFinder(a.bundlePath)) continue;
      const known = folderOf.get(w.id);
      if (known && known.title === w.title && known.round === round) out[w.id] = known.path;
      else ask.push(w);
    }
    const got = ask.length ? await helper(['paths', ...ask.map((w) => w.id)]) : {};
    for (const w of ask) {
      if (!got[w.id]) continue; // still loading, or an empty folder: ask again next time
      out[w.id] = got[w.id];
      folderOf.set(w.id, { title: w.title, path: got[w.id], round: mine });
    }
    return out;
  }

  // Look the folders up while nothing is waiting for them, so closing thirty windows does not have to.
  function foldersAhead() {
    const s = settings();
    if (s.xUndo || s.xWork || s.xGroups || s.xPin) folders([...last.values()]);
  }

  const asItem = ({ a, w }, paths) => ({
    // a browser window is more than the one file it may have in front
    app: a.bundlePath, name: a.name, title: w.title, path: BROWSERS[a.bundleId] ? '' : w.path || paths[w.id] || '', rect: [w.x, w.y, w.w, w.h],
  });

  // ---------- recognising a window again, after its app or the Mac was restarted ----------

  // A member whose app is gone sleeps under a "gone:" name with a note of what it showed.
  // It wakes only for a window that is certainly the same: same app and same file or folder,
  // or, without one, the only window of that app with exactly that title.
  async function keep(groups, data) {
    if (!data.known || !data.known.length) return groups;
    const listed = new Map();
    for (const a of data.apps) for (const w of a.windows) listed.set(w.id, { a, w });
    const known = new Set([...data.known, ...listed.keys()]);
    const today = Math.floor(Date.now() / DAY);
    const next = groups.map((g) => {
      const members = [], info = {};
      for (const id of g.members) {
        const was = (g.info || {})[id], at = listed.get(id);
        const same = !was || thisBoot(was.boot);
        if (same && at && (!was || was.app === at.a.bundlePath)) {
          members.push(id);
          const seenAt = folderOf.get(id);
          const path = at.w.path || (seenAt && seenAt.title === at.w.title ? seenAt.path : was && was.title === at.w.title ? was.path : undefined);
          info[id] = { app: at.a.bundlePath, title: at.w.title, path, boot: was ? was.boot : boot, seen: today };
        } else if (same && known.has(id)) {
          members.push(id);
          if (was) info[id] = was;
        } else if (was && same && (data.running || {})[id.split(':')[0]] === was.app) {
          // Its app still runs, so this window was simply closed and the group lets go of it.
          // Unless the app has no window left at all: then it may be on its way out. Wait and see.
          const others = data.apps.some((a) => String(a.pid) === id.split(':')[0]);
          if (others || (was.left && Date.now() - was.left > 60000)) continue;
          members.push(id);
          info[id] = { ...was, left: was.left || Date.now() };
        } else if (was && today - was.seen < 60) {
          const asleep = id.startsWith('gone:') ? id : `gone:${was.boot}:${id}`;
          members.push(asleep);
          info[asleep] = was;
        }
      }
      return { ...g, members, info };
    }).filter((g) => g.members.length);

    const unknown = next.flatMap((g) => g.members.filter((id) => listed.has(id) && g.info[id].path === undefined).map((id) => [g, id]));
    if (unknown.length) {
      const got = await folders(unknown.map(([, id]) => listed.get(id)));
      for (const [g, id] of unknown) g.info[id].path = got[id] || null;
    }

    const asleep = next.flatMap((g) => g.members.filter((id) => id.startsWith('gone:')).map((id) => ({ g, id, was: g.info[id] })));
    const taken = new Set(next.flatMap((g) => g.members));
    const free = [...listed.values()].filter(({ w }) => !taken.has(w.id));
    if (asleep.length && free.length) {
      const maybe = free.filter(({ a, w }) => asleep.some(({ was }) => was.app === a.bundlePath && was.title === w.title));
      const paths = await folders(maybe);
      for (const s of asleep) {
        // For most apps the path is the document itself. For some (Terminal) it is only the folder they work in.
        const byName = !s.was.path || (!isFinder(s.was.app) && isFolder(s.was.path));
        const fits = free.filter(({ a, w }) => {
          if (taken.has(w.id) || a.bundlePath !== s.was.app) return false;
          const shows = w.path || paths[w.id];
          if (s.was.path ? shows !== s.was.path : !!shows) return false;
          return !byName || (!!s.was.title && w.title === s.was.title);
        });
        const twin = asleep.some((o) => o !== s && o.was.app === s.was.app && o.was.title === s.was.title && o.was.path === s.was.path);
        if (!fits.length || (byName && (fits.length > 1 || twin))) continue; // cannot tell which one it was
        const { w } = fits[0];
        taken.add(w.id);
        s.g.members[s.g.members.indexOf(s.id)] = w.id;
        delete s.g.info[s.id];
        s.g.info[w.id] = { ...s.was, title: w.title, boot, seen: today };
      }
    }
    return next;
  }

  // ---------- pins ----------

  let pins = null; // { members, info }
  const pinned = () => (pins = pins || load('pins.json', { members: [], info: {} }));
  const isPinned = (id) => !!settings().xPin && pinned().members.includes(id);

  /** Note at once what a window shows, so it can be found again even if the Mac restarts a moment later. */
  function describe(groups) {
    const seen = Math.floor(Date.now() / DAY);
    return groups.map((g) => {
      const info = {};
      for (const id of g.members) {
        const old = (g.info || {})[id], at = last.get(id);
        if (old) info[id] = old;
        else if (at) info[id] = { app: at.a.bundlePath, title: at.w.title, path: at.w.path || (folderOf.get(id) || {}).path, boot, seen };
      }
      return { ...g, info };
    });
  }

  function setPins(ids, on) {
    const p = pinned();
    const members = p.members.filter((id) => !ids.includes(id));
    [pins] = describe([{ ...p, members: on ? [...members, ...ids] : members }]);
    writeJson(dataFile('pins.json'), pins);
  }

  // ---------- clean up: when was each window last used ----------

  let watcher = null;
  let used = null; // { boot, at: { window id: time }, seen: until when this was watched }
  let front = '';
  let usedDirty = false;
  const usage = () => {
    if (!used) used = load('used.json', { boot, at: {} });
    if (!thisBoot(used.boot) || !used.at) used = { boot, at: {} }; // window numbers start over with the Mac
    return used.at;
  };
  const saveUsage = () => {
    if (usedDirty && used) writeJson(dataFile('used.json'), { ...used, seen: Date.now() });
    usedDirty = false;
  };

  function watch(on) {
    if (on === !!watcher) return;
    if (!on) {
      const p = watcher;
      watcher = null;
      usedDirty = true;
      saveUsage();
      used = null;
      front = '';
      p.kill();
      return;
    }
    // Days on which nobody watched do not count: the windows may well have been used then.
    const known = usage(), now = Date.now(), gap = now - (used.seen || now);
    if (gap > 60000) for (const id of Object.keys(known)) known[id] = Math.min(now, known[id] + gap);
    delete used.seen;
    const p = watcher = spawn(HELPER, ['watch'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let buf = '';
    p.stdout.on('data', (d) => {
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        const m = /^front (\d+:\d+)$/.exec(line);
        if (!m) continue;
        const at = usage(), now = Date.now();
        if (front) at[front] = now; // it was in front until this moment
        front = m[1];
        at[front] = now;
        usedDirty = true;
      }
    });
    p.on('error', () => {});
    p.on('exit', () => {
      if (watcher !== p) return;
      watcher = null;
      setTimeout(apply, 5000);
    });
  }

  // ---------- closing and bringing back ----------

  let pending = []; // closes that are not confirmed yet
  const closed = []; // what can be brought back, newest last

  async function beforeClose(ids) {
    if (!settings().xUndo) return null;
    const rows = ids.map((id) => last.get(id)).filter((r) => r && !BROWSERS[r.a.bundleId]);
    const paths = await folders(rows);
    const items = rows.map((r) => ({ id: r.w.id, ...asItem(r, paths), groups: groupsOf(r.w.id) })).filter((it) => it.path);
    return items.length ? { items, gone: [] } : null;
  }

  // Only a window that is really gone can be brought back; one that asks to save is still here.
  // (Brought back already? Then what else goes from the same batch belongs to a new entry.)
  function afterClose(batch) {
    if (!batch) return;
    pending.push(batch);
    const look = async (final) => {
      const list = await freshList();
      if (!list.error && list.trusted) {
        const here = new Set(list.apps.flatMap((a) => a.windows.map((w) => w.id)));
        const gone = batch.items.filter((it) => !here.has(it.id));
        if (gone.length) {
          batch.items = batch.items.filter((it) => here.has(it.id));
          if (closed.includes(batch)) batch.gone.push(...gone);
          else { batch.gone = gone; closed.push(batch); }
          if (closed.length > 20) closed.shift();
          tellUndo(true);
        }
      }
      if (final) pending = pending.filter((b) => b !== batch);
    };
    setTimeout(look, 450, false);
    setTimeout(look, 1900, true);
  }

  function tellUndo(fresh) {
    const b = closed[closed.length - 1];
    send('undo', b ? { n: b.gone.length, title: b.gone[0].title || b.gone[0].url, fresh } : { n: 0 });
  }

  async function undo() {
    const b = closed.pop();
    if (!b) return { n: 0 };
    pending = pending.filter((p) => p !== b);
    tellUndo(false); // what is left to bring back
    const missing = await reopen(b.gone, true);
    return { n: b.gone.length - missing, missing };
  }

  const open = (args) => new Promise((r) => execFile('/usr/bin/open', args, { timeout: 15000 }, (e) => r(!e)));

  /** Opens files, folders, pages or apps again and puts their windows where they were. Returns how many could not be opened. */
  async function reopen(items, quietly) {
    const list = await freshList();
    const before = new Set((list.apps || []).flatMap((a) => a.windows.map((w) => w.id)));
    const fits = (it) => !!it.rect && onScreen(it.rect);
    let missing = 0;
    const wait = [];
    for (const it of items) {
      if (!it.app || (it.path && !fs.existsSync(it.path)) || (it.url && !/^https?:\/\//.test(it.url))) { missing++; continue; }
      const what = it.url || it.path;
      const ok = await open([...(quietly ? ['-g'] : []), '-a', it.app, ...(what ? [what] : [])]);
      if (!ok) missing++;
      else if (what && !it.url && (fits(it) || (it.groups || []).length)) wait.push(it);
    }
    for (const ms of [500, 900, 1600]) {
      if (!wait.length) break;
      await sleep(ms);
      const now = await freshList();
      const fresh = (now.apps || []).flatMap((a) => a.windows.filter((w) => !before.has(w.id)).map((w) => ({ a, w })));
      const frames = [];
      for (const it of [...wait]) {
        const hit = fresh.find(({ a, w }) => a.bundlePath === it.app && (w.path ? w.path === it.path : w.title === it.title || w.title === path.basename(it.path)));
        if (!hit) continue;
        fresh.splice(fresh.indexOf(hit), 1);
        before.add(hit.w.id);
        wait.splice(wait.indexOf(it), 1);
        if (fits(it)) frames.push([hit.w.id, ...it.rect].join(':')); // its screen may be gone
        if (it.groups && it.groups.length) regroup(hit.w.id, it.groups);
      }
      if (frames.length) await helper(['frame', ...frames]);
      send('refresh');
    }
    send('refresh');
    return missing;
  }

  // ---------- workspaces ----------

  let works = null;
  const workspaces = () => (works = works || load('workspaces.json', []).filter((w) => w && Array.isArray(w.items)));
  const publicWorks = () => (settings().xWork ? workspaces().map((w) => ({ id: w.id, name: w.name, n: w.items.length })) : []);
  let dropped = null; // the last one removed, in case that was a mistake
  const saveWorks = () => { writeJson(dataFile('workspaces.json'), works); send('works', publicWorks()); };

  async function workSave({ name, ids }) {
    const rows = ids.map((id) => last.get(id)).filter(Boolean);
    if (!rows.length) return { n: 0 };
    const paths = await folders(rows);
    // a Finder window whose folder cannot be told (an empty one, say) could only come back as some other folder
    const items = rows.map((r) => asItem(r, paths)).filter((it) => it.path || !isFinder(it.app));
    if (items.length) {
      workspaces().push({ id: `w${Date.now()}`, name: String(name).slice(0, 60), items });
      saveWorks();
    }
    return { n: items.length, left: rows.length - items.length };
  }

  async function workOpen(id) {
    const work = workspaces().find((w) => w.id === id);
    if (!work) return { n: 0 };
    hide();
    const list = await freshList();
    const rows = (list.apps || []).flatMap((a) => a.windows.map((w) => ({ a, w })));
    const paths = await folders(rows.filter(({ a, w }) => work.items.some((it) => it.app === a.bundlePath && it.title === w.title)));
    const here = [], missing = [], started = new Set();
    for (const it of work.items) {
      const mine = rows.filter(({ a, w }) => a.bundlePath === it.app && !here.includes(w.id));
      const hit = it.path
        ? mine.find(({ w }) => (w.path || paths[w.id]) === it.path)
        : mine.find(({ w }) => w.title === it.title) || mine[0]; // no file to go by: any window of that app will do
      if (hit) here.push(hit.w.id);
      else if (it.path || !started.has(it.app)) missing.push(it);
      started.add(it.app);
    }
    if (here.length) await helper(['raise', ...here]); // first, or it would take the screen back seconds later
    const lost = await reopen(missing, false);
    return { n: work.items.length, missing: lost };
  }

  // ---------- text in the windows ----------

  const texts = new Map(); // window number -> text; only ever in memory
  const unread = new Set();
  let reader = null;
  let wanted = []; // the open windows, as last seen

  /** `up`: is the overlay still there? If not, only note what is new for the next time. */
  function readText(fresh, open, up = true) {
    if (!settings().xText) return;
    for (const wid of fresh) unread.add(wid);
    if (!up) return;
    const wids = open.filter((wid) => unread.has(wid) || !texts.has(wid));
    for (const wid of [...texts.keys()]) if (!open.includes(wid)) texts.delete(wid);
    wanted = open;
    if (texts.size) send('texts', [...texts]);
    if (reader) { reader.stopSoon = false; return; } // still at it, and wanted again
    send('reading', wids.length);
    if (!wids.length) return;
    const p = reader = spawn(HELPER, ['read', thumbDir(), ...wids.map(String)], { stdio: ['ignore', 'pipe', 'ignore'] });
    let got = 0;
    p.over = false;
    p.heard = false; // the very first run on a Mac loads its models for up to half a minute: let that finish
    p.stopSoon = false;
    let buf = '';
    let quiet = setTimeout(() => p.kill(), 90000);
    p.stdout.on('data', (d) => {
      p.heard = true;
      clearTimeout(quiet);
      quiet = setTimeout(() => p.kill(), 20000);
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop();
      const batch = [];
      for (const line of lines) {
        try {
          const { wid, text } = JSON.parse(line);
          if (!Number.isInteger(wid)) continue;
          texts.set(wid, text);
          unread.delete(wid);
          got++;
          batch.push([wid, text]);
        } catch {}
      }
      if (batch.length) send('texts', batch);
      if (p.stopSoon) p.kill();
    });
    const end = () => {
      clearTimeout(quiet);
      if (reader !== p) return;
      reader = null;
      if (got && !p.over && !p.stopSoon && unread.size) readText([], wanted); // pictures that came in meanwhile
      else send('reading', 0);
    };
    p.on('error', end);
    p.on('close', end);
  }

  function stopReading() {
    if (!reader) return;
    if (reader.heard) { reader.over = true; reader.kill(); } else reader.stopSoon = true;
  }

  // ---------- browser tabs ----------

  const osa = (args, timeout) => new Promise((resolve) => {
    execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', TABS_JXA, ...args], { timeout, maxBuffer: 16 * 1024 * 1024 }, (err, out) => {
      try { resolve(JSON.parse(out)); } catch { resolve(null); }
    });
  });

  async function browsers() {
    const { apps } = await helper(['memory']); // every running app, also one without windows
    return (apps || []).filter((a) => BROWSERS[a.bundleId]);
  }

  async function tabs() {
    const out = [], ask = [], refused = [];
    const found = await browsers();
    for (const b of found) {
      const { status } = await helper(['automation', b.bundleId]);
      if (status === -600) continue;
      if (status === -1743) { refused.push(b.name); continue; }
      if (status !== 0) { ask.push({ id: b.bundleId, name: b.name }); continue; }
      const rows = await osa([b.bundleId, BROWSERS[b.bundleId], 'list'], 8000);
      if (!rows) { refused.push(b.name); continue; }
      const app = { name: b.name, pid: b.pid, bundlePath: b.bundlePath, bundleId: b.bundleId };
      app.windows = rows.map(([win, tab, title, url], i) => ({ id: JSON.stringify([b.bundleId, win, tab, url]), tab: true, title: title || url, url, z: i }));
      out.push(app);
    }
    await icons(out);
    return { apps: out, ask, refused, none: !found.length };
  }

  // One after the other: whether a tab is the last one of its window is only known once the close before is done.
  let tabsTurn = Promise.resolve();
  function tabsClose(ids) {
    const mine = tabsTurn.then(() => tabsDo('close', ids));
    tabsTurn = mine.catch(() => {});
    return mine;
  }

  async function tabsDo(what, ids) {
    const by = new Map();
    for (const id of ids) {
      let t;
      try { t = JSON.parse(id); } catch { continue; }
      if (!Array.isArray(t) || !BROWSERS[t[0]]) continue;
      if (!by.has(t[0])) by.set(t[0], []);
      by.get(t[0]).push(t.slice(1).map(String));
    }
    let done = 0, kept = 0;
    const gone = [];
    const found = await browsers();
    for (const [bundleId, list] of by) {
      const b = found.find((x) => x.bundleId === bundleId);
      if (!b) continue;
      const kind = BROWSERS[bundleId];
      let todo = list;
      if (what === 'close' && settings().xPin && pinned().members.some((id) => id.startsWith(`${b.pid}:`))) {
        // closing the last tab closes the window, and one of this browser's windows is pinned
        const all = (await osa([bundleId, kind, 'list'], 8000)) || [];
        todo = list.filter(([win]) => all.filter((r) => r[0] === win).length > list.filter((r) => r[0] === win).length);
        kept += list.length - todo.length;
      }
      // from the last to the first, so the numbers of the others stay right;
      // a few at a time, so one slow answer cannot lose track of what was closed
      todo = [...todo].sort((p, q) => Number(q[1]) - Number(p[1]));
      for (let i = 0; i < todo.length; i += 20) {
        const part = todo.slice(i, i + 20);
        for (const [n, hidden] of (await osa([bundleId, kind, what, JSON.stringify(part)], 15000)) || []) {
          done++;
          const url = part[n][2];
          // a private page must not end up in the normal history
          if (what === 'close' && !hidden && /^https?:/.test(url) && url.length < 2000) gone.push({ app: b.bundlePath, url, title: url });
        }
      }
    }
    if (gone.length && settings().xUndo) { closed.push({ items: [], gone }); if (closed.length > 20) closed.shift(); tellUndo(true); }
    return { done, kept };
  }

  // ---------- memory ----------

  async function memory() {
    const { apps = [] } = await helper(['memory']);
    await icons(apps);
    const held = new Set(settings().xPin ? pinned().members.map((id) => Number(id.split(':')[0])) : []);
    return {
      total: os.totalmem(),
      apps: apps.sort((a, b) => b.bytes - a.bytes).map((a) => ({
        ...a, pinned: held.has(a.pid), fixed: a.bundleId === 'com.apple.finder',
        windows: [...last.values()].filter((r) => r.a.pid === a.pid).length,
      })),
    };
  }

  // ---------- hooks for the main program ----------

  /** Runs on every fresh list. With all extras off it only remembers the list. */
  async function onList(data, groups) {
    const s = settings();
    const rows = data.apps.flatMap((a) => a.windows); // not `last`: a newer list may come in while this one waits
    last = new Map(data.apps.flatMap((a) => a.windows.map((w) => [w.id, { a, w }])));
    for (const id of folderOf.keys()) if (!last.has(id)) folderOf.delete(id);
    if (s.xGroups) groups = await keep(groups, data);
    if (s.xPin && pinned().members.length) {
      const was = pins;
      const kept = (await keep([was], data))[0] || { members: [], info: {} };
      // pinned or unpinned something meanwhile? then that is newer
      if (pins === was && JSON.stringify(kept) !== JSON.stringify(was)) {
        pins = kept;
        writeJson(dataFile('pins.json'), pins);
      }
      for (const w of rows) w.pinned = pins.members.includes(w.id);
    }
    if (s.xClean) {
      const at = usage(), now = Date.now(), alive = new Set([...(data.known || []), ...rows.map((w) => w.id)]);
      if (front) at[front] = now;
      for (const { id } of rows) if (!at[id]) at[id] = now; // the count starts when a window is first seen
      if (alive.size) for (const id of Object.keys(at)) if (!alive.has(id)) delete at[id];
      for (const w of rows) w.idle = Math.floor((now - at[w.id]) / DAY);
      usedDirty = true;
      saveUsage();
    }
    return groups;
  }

  /** The overlay is opening: what was known about folders may be out of date. */
  const opened = () => { round++; };

  /** Follow the switches: start and stop what runs in the background. */
  function apply() {
    const s = settings();
    watch(!!s.xClean);
    if (!s.xText) {
      if (reader) { reader.over = true; reader.kill(); }
      texts.clear();
      unread.clear();
    }
    if (!s.xUndo) closed.length = 0;
  }

  const actions = {
    undo: ['xUndo', undo],
    workSave: ['xWork', workSave],
    workOpen: ['xWork', workOpen],
    workDrop: ['xWork', (id) => {
      const at = workspaces().findIndex((w) => w.id === id);
      if (at < 0) return;
      dropped = { at, work: works[at] };
      works = works.filter((w) => w.id !== id);
      saveWorks();
    }],
    workBack: ['xWork', () => {
      if (!dropped) return;
      works.splice(dropped.at, 0, dropped.work);
      dropped = null;
      saveWorks();
    }],
    pin: ['xPin', ({ ids, on }) => setPins(ids.filter((id) => /^\d+:\d+$/.test(id)), !!on)],
    tabs: ['xTabs', tabs],
    tabsGo: ['xTabs', (ids) => { hide(); return tabsDo('go', ids.slice(0, 1)); }],
    tabsClose: ['xTabs', tabsClose],
    memory: ['xMem', memory],
    quit: ['xMem', async (pid) => {
      if (!Number.isInteger(pid)) return { done: 0 };
      if (settings().xPin && pinned().members.some((id) => id.startsWith(`${pid}:`))) return { done: 0, pinned: true };
      return helper(['quit', String(pid)]);
    }],
    front: ['xMem', (pid) => { if (!Number.isInteger(pid)) return {}; hide(); return helper(['front', String(pid)]); }],
  };

  async function run(what, arg) {
    const [needs, fn] = Object.hasOwn(actions, what) ? actions[what] : [];
    if (!fn || !settings()[needs]) return { off: true };
    try { return (await fn(arg)) || {}; } catch (e) { return { error: String(e && e.message) }; }
  }

  return { onList, opened, describe, foldersAhead, apply, run, beforeClose, afterClose, isPinned, readText, stopReading, publicWorks, stop: () => { watch(false); if (reader) reader.kill(); } };
};
module.exports.EXTRAS = EXTRAS;
