// Tests of src/extras.js, the part of the optional extras that runs behind the page.
// Every program it would start is a stand-in here: nothing is opened, closed or quit for real.
// Run: node scripts/extrastest.js   (part of npm run test:main)
const cp = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ran = []; // every program that was started, with its arguments
let osaAnswer = () => '[]', osaSlow = 5;
cp.execFile = (bin, args, opts, cb) => {
  ran.push([bin, ...args]);
  setTimeout(() => cb(null, bin.endsWith('osascript') ? osaAnswer(args) : ''), osaSlow);
};
const spawned = [];
cp.spawn = (bin, args) => {
  const p = new EventEmitter();
  p.stdout = new EventEmitter();
  p.args = args;
  p.kill = () => { if (!p.dead) { p.dead = true; setImmediate(() => { p.emit('exit'); p.emit('close'); }); } };
  spawned.push(p);
  return p;
};
const makeExtras = require('../src/extras');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const ok = (name, got, want = true) => {
  const same = JSON.stringify(got) === JSON.stringify(want);
  if (!same) failed++;
  console.log(same ? 'ok   ' : 'FAIL ', name, same ? '' : `\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`);
};

const FINDER = '/System/Library/CoreServices/Finder.app', NOTES = '/System/Applications/Notes.app';
const win = (id, title, more = {}) => ({ id, wid: Number(id.split(':')[1]), title, path: '', x: 1, y: 2, w: 300, h: 200, ...more });

/** A fresh copy with its own folder, its own windows and its own switches. */
function setup(on = {}, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsextras-'))) {
  const t = { dir, asked: [], sent: [], settings: { ...makeExtras.EXTRAS, ...on }, folders: {}, auto: { status: 0 }, mem: [], apps: [], known: null };
  t.data = () => {
    const apps = structuredClone(t.apps);
    return { trusted: true, apps, known: t.known || apps.flatMap((a) => a.windows.map((w) => w.id)).concat('0:0'), running: Object.fromEntries(apps.map((a) => [String(a.pid), a.bundlePath])) };
  };
  const helper = async (args) => {
    t.asked.push(args);
    if (args[0] === 'paths') return Object.fromEntries(args.slice(1).filter((id) => t.folders[id]).map((id) => [id, t.folders[id]]));
    if (args[0] === 'memory') return { apps: structuredClone(t.mem) };
    if (args[0] === 'automation') return t.auto;
    return { ok: true, done: 1 };
  };
  t.x = makeExtras({
    HELPER: '/winctl', helper, settings: () => t.settings, send: (w, d) => t.sent.push([w, d]),
    writeJson: (f, d) => fs.writeFileSync(f, JSON.stringify(d)), dataFile: (n) => path.join(dir, n),
    freshList: async () => { const d = t.data(); await t.x.onList(d, []); return d; },
    thumbDir: () => dir, icons: async () => {}, onScreen: ([x]) => x < 5000, hide: () => t.sent.push(['hide']),
    groupsOf: (id) => (t.groups || []).filter((g) => g.members.includes(id)).map((g) => ({ id: g.id })), regroup: (id, from) => t.sent.push(['regroup', id, from]),
  });
  return t;
}
const file = (t, n) => JSON.parse(fs.readFileSync(path.join(t.dir, n), 'utf8'));
const opened = (from) => ran.slice(from).filter((r) => r[0] === '/usr/bin/open').map((r) => r.slice(1));

(async () => {
  // ---------- everything off ----------
  {
    const t = setup();
    ok('all ten are off by default', Object.entries(makeExtras.EXTRAS).filter(([k, v]) => k !== 'cleanDays' && v !== false), []);
    t.apps = [{ name: 'Finder', pid: 1, bundlePath: FINDER, windows: [win('1:5', 'Docs')] }];
    const groups = [{ id: 'g', members: ['1:5'] }];
    const before = [ran.length, spawned.length];
    const kept = await t.x.onList(t.data(), groups);
    t.x.apply(); t.x.foldersAhead(); t.x.readText([5], [5]); t.x.stopReading();
    const batch = await t.x.beforeClose(['1:5']); t.x.afterClose(batch);
    const answers = [];
    for (const a of ['undo', 'workSave', 'workOpen', 'pin', 'tabs', 'tabsClose', 'memory', 'quit', 'front', 'nonsense', 'constructor']) answers.push((await t.x.run(a, ['1:5'])).off);
    await wait(30);
    ok('off: starts nothing, asks nothing, writes nothing, says nothing', [ran.length - before[0], spawned.length - before[1], t.asked, t.sent, fs.readdirSync(t.dir), kept === groups, batch], [0, 0, [], [], [], true, null]);
    ok('off: every request is turned down', answers.every(Boolean));
  }

  // ---------- undo ----------
  {
    const t = setup({ xUndo: true });
    const docs = fs.mkdtempSync(path.join(os.tmpdir(), 'ws "docs" $(x) '));
    t.folders = { '1:5': docs };
    t.apps = [{ name: 'Finder', pid: 1, bundlePath: FINDER, windows: [win('1:5', 'Docs', { x: 40, y: 50 }), win('1:6', 'Other')] }, { name: 'N', pid: 2, bundlePath: NOTES, windows: [win('2:9', 'note')] }];
    await t.x.onList(t.data(), []);
    const b = await t.x.beforeClose(['1:5', '1:6', '2:9']);
    ok('undo: only what can be opened again counts', b.items.map((i) => [i.id, i.path]), [['1:5', docs]]);
    t.x.afterClose(b); await wait(520);
    ok('undo: a window that is still open (asking to save) does not count as closed', t.sent.filter((s) => s[0] === 'undo'), []);
    t.apps[0].windows = [];
    await wait(1600);
    ok('undo: counts once it is gone', t.sent.filter((s) => s[0] === 'undo').map((s) => [s[1].n, s[1].fresh]), [[1, true]]);
    const from = ran.length;
    const back = t.x.run('undo');
    await wait(30); t.apps[0].windows = [win('1:77', 'Docs')]; t.folders['1:77'] = docs; t.apps[0].windows[0].title = path.basename(docs);
    ok('undo: opens the folder again, name with quotes and $() untouched', [await back, opened(from)], [{ n: 1, missing: 0 }, [['-g', '-a', FINDER, docs]]]);
    ok('undo: and puts it back where it was', t.asked.filter((a) => a[0] === 'frame'), [['frame', '1:77:40:50:300:200']]);
    ok('undo: a second time does nothing', await t.x.run('undo'), { n: 0 });
    fs.rmdirSync(docs);
    t.apps[0].windows = [win('1:80', 'Docs')]; t.folders = { '1:80': docs }; await t.x.onList(t.data(), []);
    const c = await t.x.beforeClose(['1:80']); t.apps[0].windows = []; t.x.afterClose(c); await wait(480);
    const from2 = ran.length;
    ok('undo: a folder that no longer exists is reported, not opened', [await t.x.run('undo'), opened(from2)], [{ n: 0, missing: 1 }, []]);
  }

  // ---------- groups and pins after a restart ----------
  {
    const t = setup({ xGroups: true, xPin: true });
    t.apps = [{ name: 'Finder', pid: 1, bundlePath: FINDER, windows: [win('1:5', 'Docs'), win('1:6', 'Docs')] }, { name: 'N', pid: 2, bundlePath: NOTES, windows: [win('2:9', 'note'), win('2:10', 'twin'), win('2:11', 'twin')] }];
    t.folders = { '1:5': '/a/Docs', '1:6': '/b/Docs' };
    let g = [{ id: 'g', name: 'G', color: '#fff', members: ['1:5', '2:9', '2:10', '2:11'] }];
    g = await t.x.onList(t.data(), g);
    ok('groups: nothing changes while the windows are there', g[0].members, ['1:5', '2:9', '2:10', '2:11']);
    await t.x.run('pin', { ids: ['2:9'], on: true });
    // the Mac restarts: other numbers, and an old start time in what was written down
    for (const i of Object.values(g[0].info)) i.boot -= 5000;
    const pins = file(t, 'pins.json'); for (const i of Object.values(pins.info)) i.boot -= 5000;
    fs.writeFileSync(path.join(t.dir, 'pins.json'), JSON.stringify(pins));
    const u = setup({ xGroups: true, xPin: true }, t.dir);
    u.apps = [{ name: 'Finder', pid: 1, bundlePath: FINDER, windows: [win('1:5', 'Something else')] }];
    g = await u.x.onList(u.data(), g);
    ok('groups: after a restart a window that got an old number does not slip in', [g[0].members.length, g[0].members.every((m) => m.startsWith('gone:'))], [4, true]);
    u.apps = [{ name: 'Finder', pid: 1, bundlePath: FINDER, windows: [win('1:5', 'Something else'), win('1:21', 'Docs'), win('1:22', 'Docs')] }, { name: 'N', pid: 3, bundlePath: NOTES, windows: [win('3:30', 'note'), win('3:31', 'twin'), win('3:32', 'twin')] }];
    u.folders = { '1:21': '/b/Docs', '1:22': '/a/Docs' };
    const d = u.data();
    g = await u.x.onList(d, g);
    ok('groups: the right folder comes back, not the other one of that name', [g[0].members.includes('1:22'), g[0].members.includes('1:21')], [true, false]);
    ok('groups: a window with a unique name comes back, two that look the same do not', [g[0].members.includes('3:30'), g[0].members.includes('3:31')], [true, false]);
    ok('pins: come back too', [u.x.isPinned('3:30'), u.x.isPinned('2:9'), d.apps[1].windows[0].pinned, d.apps[1].windows[1].pinned], [true, false, true, false]);
    u.apps[1].windows = u.apps[1].windows.slice(1);
    g = await u.x.onList(u.data(), g);
    ok('groups: a window closed by hand leaves the group', g[0].members.includes('3:30') || g[0].members.some((m) => m.includes('3:30')), false);
    ok('pins: with the switch off nothing is pinned', (() => { u.settings.xPin = false; return u.x.isPinned('3:30'); })(), false);
  }
  {
    const t = setup({ xGroups: true });
    t.apps = [{ name: 'N', pid: 2, bundlePath: NOTES, windows: [win('2:9', 'note')] }];
    await t.x.onList(t.data(), []);
    const [g] = t.x.describe([{ id: 'g', members: ['2:9'] }]);
    ok('groups: what a window shows is noted the moment the group is made', [g.info['2:9'].title, g.info['2:9'].app], ['note', NOTES]);
    t.known = [];
    ok('groups: an empty answer from macOS empties no group', (await t.x.onList({ ...t.data(), apps: [], known: [] }, [g]))[0].members, ['2:9']);
  }

  // ---------- things that happen while something else is under way ----------
  {
    const t = setup({ xPin: true });
    t.apps = [{ name: 'Finder', pid: 1, bundlePath: FINDER, windows: [win('1:5', 'Docs'), win('1:6', 'Other')] }];
    t.folders = { '1:5': '/a/Docs', '1:6': '/a/Other' };
    await t.x.onList(t.data(), []);
    await t.x.run('pin', { ids: ['1:5'], on: true });
    const list = t.x.onList(t.data(), []);
    await t.x.run('pin', { ids: ['1:6'], on: true });
    await list;
    ok('pins: one set while the list is being read is kept', [t.x.isPinned('1:5'), t.x.isPinned('1:6'), file(t, 'pins.json').members], [true, true, ['1:5', '1:6']]);
  }
  {
    const T = '/System/Applications/Utilities/Terminal.app', here = os.tmpdir();
    const t = setup({ xPin: true });
    t.apps = [{ name: 'Terminal', pid: 4, bundlePath: T, windows: [win('4:1', 'other', { path: here }), win('4:2', 'server', { path: here })] }];
    await t.x.onList(t.data(), []);
    await t.x.run('pin', { ids: ['4:2'], on: true });
    t.apps = []; await t.x.onList(t.data(), []);
    t.apps = [{ name: 'Terminal', pid: 5, bundlePath: T, windows: [win('5:1', 'other', { path: here }), win('5:2', 'server', { path: here })] }];
    await t.x.onList(t.data(), []);
    ok('pins: of two Terminals in one folder, the right one comes back', [t.x.isPinned('5:1'), t.x.isPinned('5:2')], [false, true]);
  }
  {
    const t = setup({ xGroups: true });
    t.apps = [{ name: 'N', pid: 2, bundlePath: NOTES, windows: [win('2:9', 'note')] }];
    let g = await t.x.onList(t.data(), [{ id: 'g', members: ['2:9'] }]);
    g = await t.x.onList({ ...t.data(), apps: [], known: ['0:0'] }, g); // no window left, but the app is still there
    ok('groups: an app that takes its time to quit keeps its place', g[0] && g[0].members, ['2:9']);
    g = await t.x.onList({ ...t.data(), apps: [], known: ['0:0'], running: {} }, g);
    t.apps = [{ name: 'N', pid: 7, bundlePath: NOTES, windows: [win('7:1', 'note')] }];
    g = await t.x.onList(t.data(), g);
    ok('groups: and is back when it comes back', g[0] && g[0].members, ['7:1']);
    g[0].info['7:1'].left = 1;
    g = await t.x.onList({ ...t.data(), apps: [], known: ['0:0'] }, g);
    ok('groups: closed by hand in an app that stays open, it is let go after a minute', g.length, 0);
  }
  {
    const t = setup({ xUndo: true });
    const one = fs.mkdtempSync(path.join(os.tmpdir(), 'one-')), two = fs.mkdtempSync(path.join(os.tmpdir(), 'two-'));
    t.apps = [{ name: 'Finder', pid: 1, bundlePath: FINDER, windows: [win('1:5', 'images')] }, { name: 'Chrome', bundleId: 'com.google.Chrome', pid: 9, bundlePath: '/C.app', windows: [win('9:1', 'x', { path: one })] }];
    t.folders = { '1:5': one };
    await t.x.onList(t.data(), []); t.x.foldersAhead(); await wait(10);
    t.folders = { '1:5': two }; t.x.opened(); await t.x.onList(t.data(), []);
    const b = await t.x.beforeClose(['1:5', '9:1']);
    ok('undo: the folder a window shows now, not the one before; no half a browser window', b.items.map((i) => i.path), [two]);
  }

  // ---------- workspaces ----------
  {
    const t = setup({ xWork: true });
    const doc = path.join(t.dir, 'plan.txt'); fs.writeFileSync(doc, 'x');
    t.apps = [{ name: 'Finder', pid: 1, bundlePath: FINDER, windows: [win('1:5', path.basename(t.dir))] }, { name: 'N', pid: 2, bundlePath: NOTES, windows: [win('2:9', 'plan', { path: doc }), win('2:8', 'list')] }];
    t.folders = { '1:5': t.dir };
    await t.x.onList(t.data(), []);
    ok('workspace: saves', await t.x.run('workSave', { name: 'W', ids: ['1:5', '2:9', '2:8', '9:9'] }), { n: 3, left: 0 });
    const id = file(t, 'workspaces.json')[0].id;
    t.apps = [{ name: 'N', pid: 2, bundlePath: NOTES, windows: [win('2:12', 'renamed')] }];
    const from = ran.length;
    const r = await t.x.run('workOpen', id);
    ok('workspace: opens what is missing, uses what is there', [r, opened(from).sort(), t.asked.filter((a) => a[0] === 'raise')], [{ n: 3, missing: 0 }, [['-a', FINDER, t.dir], ['-a', NOTES, doc]].sort(), [['raise', '2:12']]]);
    fs.rmSync(doc);
    ok('workspace: says how many could not be opened', await t.x.run('workOpen', id), { n: 3, missing: 1 });
    await t.x.run('workDrop', id); const none = t.x.publicWorks().length; await t.x.run('workBack'); await t.x.run('workBack');
    ok('workspace: removed, and taken back once', [none, t.x.publicWorks().length, setup({ xWork: true }, t.dir).x.publicWorks().length], [0, 1, 1]);
    t.apps = [{ name: 'Finder', pid: 1, bundlePath: FINDER, windows: [win('1:90', 'empty')] }]; await t.x.onList(t.data(), []);
    ok('workspace: a folder that cannot be told is not saved as if it were', await t.x.run('workSave', { name: 'E', ids: ['1:90'] }), { n: 0, left: 1 });
    ok('workspace: a broken file is not a crash', (() => { fs.writeFileSync(path.join(t.dir, 'workspaces.json'), '{"a":1}'); try { return setup({ xWork: true }, t.dir).x.publicWorks(); } catch (e) { return String(e); } })(), []);
  }

  // ---------- clean up ----------
  {
    const t = setup({ xClean: true });
    t.apps = [{ name: 'N', pid: 2, bundlePath: NOTES, windows: [win('2:9', 'a')] }];
    t.x.apply(); await t.x.onList(t.data(), []);
    t.settings.xClean = false; t.x.apply();
    const six = 6 * 864e5, f = file(t, 'used.json');
    fs.writeFileSync(path.join(t.dir, 'used.json'), JSON.stringify({ ...f, seen: f.seen - six, at: { '2:9': f.at['2:9'] - six - 2 * 864e5 } }));
    t.settings.xClean = true; t.x.apply();
    const again = t.data(); await t.x.onList(again, []);
    ok('clean up: days on which it was off do not count, those before do', again.apps[0].windows[0].idle, 2);
    const u = setup({ xClean: true }, t.dir); u.apps = t.apps; u.x.apply();
    const quit = u.data(); await u.x.onList(quit, []);
    ok('clean up: a quick restart of WindowSweep changes nothing', quit.apps[0].windows[0].idle, 2);
    t.x.stop(); u.x.stop();
  }
  {
    const t = setup({ xPin: true, xClean: true });
    t.apps = [{ name: 'Finder', pid: 1, bundlePath: FINDER, windows: [win('1:5', 'Docs')] }];
    t.folders = { '1:5': '/a/Docs' };
    await t.x.onList(t.data(), []); await t.x.run('pin', { ids: ['1:5'], on: true }); t.x.opened();
    const one = t.data(), two = t.data();
    await Promise.all([t.x.onList(one, []), t.x.onList(two, [])]);
    ok('lists: two at once both get their marks', [one, two].map((d) => [d.apps[0].windows[0].pinned, d.apps[0].windows[0].idle]), [[true, 0], [true, 0]]);
  }
  {
    const t = setup({ xUndo: true });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grp-'));
    t.apps = [{ name: 'Finder', pid: 1, bundlePath: FINDER, windows: [win('1:5', path.basename(dir), { path: dir })] }]; t.groups = [{ id: 'g', members: ['1:5'] }];
    await t.x.onList(t.data(), []);
    const b = await t.x.beforeClose(['1:5']); t.apps[0].windows = []; t.x.afterClose(b); await wait(520);
    const back = t.x.run('undo'); await wait(100); t.apps[0].windows = [win('1:8', path.basename(dir), { path: dir })]; await back; await wait(600);
    ok('undo: a window that comes back returns to its group', t.sent.filter((s) => s[0] === 'regroup'), [['regroup', '1:8', [{ id: 'g' }]]]);
  }
  {
    const t = setup({ xClean: true });
    t.apps = [{ name: 'N', pid: 2, bundlePath: NOTES, windows: [win('2:9', 'a'), win('2:10', 'b')] }];
    await t.x.onList(t.data(), []);
    const used = file(t, 'used.json'); used.at['2:9'] -= 5 * 864e5; used.at['2:10'] -= 5 * 864e5; used.at['7:7'] = 1;
    fs.writeFileSync(path.join(t.dir, 'used.json'), JSON.stringify(used));
    const u = setup({ xClean: true }, t.dir); u.apps = t.apps;
    const at = spawned.length; u.x.apply(); u.x.apply();
    ok('clean up: one watcher, however often the settings are applied', spawned.slice(at).map((p) => p.args), [['watch']]);
    const p = spawned[at]; p.stdout.emit('data', 'front 2:'); p.stdout.emit('data', '10\nrubbish\n');
    const d = u.data(); await u.x.onList(d, []);
    ok('clean up: counts days, and using a window starts it over', d.apps[0].windows.map((w) => w.idle), [5, 0]);
    ok('clean up: forgets windows that are gone', Object.keys(file(u, 'used.json').at).sort(), ['2:10', '2:9']);
    u.settings.xClean = false; u.x.apply(); await wait(20);
    ok('clean up: switched off, the watcher is gone and stays gone', [p.dead, spawned.length - at], [true, 1]);
    const v = setup({ xClean: true }, t.dir); v.apps = t.apps;
    const old = file(v, 'used.json'); old.boot -= 9000; fs.writeFileSync(path.join(t.dir, 'used.json'), JSON.stringify(old));
    const e = v.data(); await v.x.onList(e, []);
    ok('clean up: after a restart it starts over instead of guessing', e.apps[0].windows.map((w) => w.idle), [0, 0]);
  }

  // ---------- text ----------
  {
    const t = setup({ xText: true });
    const at = spawned.length;
    t.x.readText([1, 2], [1, 2, 3]);
    const p = spawned[at];
    ok('text: reads every open window once', p.args, ['read', t.dir, '1', '2', '3']);
    t.x.readText([], [1, 2, 3]);
    ok('text: never two readers at once', spawned.length - at, 1);
    p.stdout.emit('data', '{"wid":1,"text":"one"}\n{"wid":2,"te'); p.stdout.emit('data', 'xt":"two"}\nnot json\n');
    p.kill(); await wait(20);
    t.x.readText([2], [1, 2, 3]);
    ok('text: afterwards only new pictures and unread windows', spawned[spawned.length - 1].args.slice(2), ['2', '3']);
    const q = spawned[spawned.length - 1];
    t.x.stopReading(); ok('text: a first run that is still warming up is not cut off', !!q.dead, false);
    t.x.readText([], [1, 2, 3]); t.x.stopReading(); t.x.readText([], [1, 2, 3]);
    ok('text: opened again in time, it goes on', q.stopSoon, false);
    t.x.stopReading();
    q.stdout.emit('data', '{"wid":2,"text":"x"}\n'); await wait(20);
    ok('text: but stops after its first answer', [q.dead, spawned.length - at], [true, 2]);
    t.x.readText([1], [1, 2, 3], false);
    ok('text: nothing starts after the overlay has left', spawned.length - at, 2);
    ok('text: nothing is written to disk', fs.readdirSync(t.dir), []);
    t.settings.xText = false; t.x.apply();
  }

  // ---------- tabs ----------
  {
    const t = setup({ xTabs: true, xPin: true, xUndo: true });
    const CH = 'com.google.Chrome';
    t.mem = [{ pid: 9, name: 'Chrome', bundleId: CH, bundlePath: '/C.app', bytes: 5 }, { pid: 8, name: 'Other', bundleId: 'x.y', bundlePath: '/O.app', bytes: 5 }];
    t.auto = { status: -1744 };
    let from = ran.length;
    ok('tabs: without permission no browser is spoken to', [(await t.x.run('tabs')).ask, ran.length - from], [[{ id: CH, name: 'Chrome' }], 0]);
    t.auto = { status: -1743 };
    ok('tabs: a refusal is said', (await t.x.run('tabs')).refused, ['Chrome']);
    t.auto = { status: 0 };
    const nasty = '"; do shell script "x" \\';
    const rows = [['w1', '1', nasty, 'https://a/1'], ['w1', '2', 'two', 'https://a/2'], ['w2', '3', 'three', 'chrome://settings']];
    osaAnswer = (a) => (a[6] === 'list' ? JSON.stringify(rows) : JSON.stringify(JSON.parse(a[7]).map((r, i) => [i, r[0] === 'secret'])));
    const got = await t.x.run('tabs');
    ok('tabs: listed as they are', got.apps[0].windows.map((w) => w.title), [nasty, 'two', 'three']);
    const ids = got.apps[0].windows.map((w) => w.id);
    from = ran.length;
    ok('tabs: closing', await t.x.run('tabsClose', [ids[0], 'rubbish', '[1]', '["evil.app","1","1","u"]']), { done: 1, kept: 0 });
    ok('tabs: what a page is called never becomes part of the script', ran.slice(from).map((r) => [r[4] === ran[from][4], r[4].includes('do shell'), r[7]]), [[true, false, 'close']]);
    const f2 = ran.length; await t.x.run('undo');
    ok('tabs: a closed page can be opened again', opened(f2), [['-g', '-a', '/C.app', 'https://a/1']]);
    t.apps = [{ name: 'Chrome', pid: 9, bundlePath: '/C.app', windows: [win('9:1', 'c')] }]; await t.x.onList(t.data(), []);
    await t.x.run('pin', { ids: ['9:1'], on: true });
    ok('tabs: the last tab of a window stays while that browser has a pinned window', await t.x.run('tabsClose', [ids[0], ids[2]]), { done: 1, kept: 1 });
    { const f3 = ran.length; await t.x.run('tabsClose', [JSON.stringify([CH, 'secret', '9', 'https://a/9'])]); await t.x.run('undo');
      ok('tabs: a private page is not opened again outside its private window', opened(f3).some((o) => o.includes('https://a/9')), false); }
    t.settings.xPin = false;
    { // a browser window with two tabs, pinned, and both tabs closed faster than the browser answers
      let left = ['1', '2']; const before = osaAnswer; osaSlow = 60;
      osaAnswer = (a) => { if (a[6] === 'close') { const p = JSON.parse(a[7]); left = left.filter((x) => !p.some((r) => r[1] === x)); return JSON.stringify(p.map((_, i) => [i, false])); } return JSON.stringify(left.map((x) => ['w9', x, 'n', 'https://z/' + x])); };
      const id = (x) => JSON.stringify([CH, 'w9', x, 'https://z/' + x]); const was = t.settings.xPin; t.settings.xPin = true;
      const both = await Promise.all([t.x.run('tabsClose', [id('1')]), t.x.run('tabsClose', [id('2')])]);
      ok('tabs: two quick closes still leave a pinned window its last tab', [both.map((r) => [r.done, r.kept]), left], [[[1, 0], [0, 1]], ['2']]);
      osaAnswer = before; osaSlow = 5; t.settings.xPin = was; }
    { const many = Array.from({ length: 45 }, (_, i) => JSON.stringify([CH, 'w3', String(i), `https://m/${i}`])); const f4 = ran.length;
      const r = await t.x.run('tabsClose', many);
      ok('tabs: many are closed a few at a time', [r.done, ran.slice(f4).filter((x) => x[7] === 'close').length], [45, 3]); }
    t.settings.xPin = true;
    t.mem = [];
    ok('tabs: no browser open, none started', [(await t.x.run('tabs')).none, (await t.x.run('tabsClose', [ids[0]])).done], [true, 0]);
    osaAnswer = () => '[]';
  }

  // ---------- memory ----------
  {
    const t = setup({ xMem: true, xPin: true });
    t.mem = [{ pid: 2, name: 'N', bundleId: 'n', bundlePath: NOTES, bytes: 5 }, { pid: 1, name: 'Finder', bundleId: 'com.apple.finder', bundlePath: FINDER, bytes: 9 }];
    t.apps = [{ name: 'N', pid: 2, bundlePath: NOTES, windows: [win('2:9', 'a')] }]; await t.x.onList(t.data(), []);
    await t.x.run('pin', { ids: ['2:9'], on: true });
    const m = await t.x.run('memory');
    ok('memory: heaviest first, Finder and pinned apps marked', m.apps.map((a) => [a.name, !!a.fixed, a.pinned, a.windows]), [['Finder', true, false, 0], ['N', false, true, 1]]);
    ok('memory: an app with a pinned window is not quit', [await t.x.run('quit', 2), t.asked.filter((a) => a[0] === 'quit')], [{ done: 0, pinned: true }, []]);
    await t.x.run('pin', { ids: ['2:9'], on: false }); await t.x.run('quit', 2); await t.x.run('quit', '2; rm');
    ok('memory: quits the one that was asked for', t.asked.filter((a) => a[0] === 'quit'), [['quit', '2']]);
  }

  console.log(failed ? `${failed} FAILED` : 'extras: all passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL  crashed', e.stack); process.exit(1); });
