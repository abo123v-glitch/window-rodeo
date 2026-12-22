// Tests of the main program: the optional extras, from the page's request to what the helper is told.
// Invisible, takes no focus, and every answer about windows is made up: nothing real is touched.
// Run: npm run test:main
process.on('uncaughtException', (e) => { console.log('FAIL uncaught', e.stack); process.exit(1); });
process.on('unhandledRejection', (e) => { console.log('FAIL rejection', e && e.stack); process.exit(1); });
const cp = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { EventEmitter } = require('events');

const seen = [];
const spawned = [];
const win = (wid, more) => ({ id: `1:${wid}`, wid, title: `t${wid}`, path: `/tmp/t${wid}`, z: wid, x: 10, y: 10, w: 500, h: 400, spaces: [1], onScreen: true, ...more });
const gone = new Set();
const extra = [];
let listSlow = 0, noStart = 0; // how long the next list takes, once; how many times the picture helper cannot start
cp.execFile = (bin, args, opt, cb) => {
  seen.push([path.basename(String(bin)), ...args]);
  // `open` is a stand-in too: the file comes back in a window with a new number
  if (path.basename(String(bin)) === 'open') { const f = args[args.length - 1]; extra.push(win(extra.length + 20, { path: f, title: path.basename(f) })); }
  const windows = [5, 6, 7].map((n) => win(n)).concat(extra).filter((w) => !gone.has(w.id));
  const out = {
    trust: { trusted: true },
    list: { trusted: true, apps: [{ name: 'X', pid: 1, bundlePath: '/a', hidden: false, windows }], known: windows.map((w) => w.id).concat('9:9'), running: { 1: '/a' }, displays: [] },
    icons: {},
  }[args[0]] || { ok: true };
  const slow = args[0] === 'list' && listSlow;
  if (slow) listSlow = 0;
  if (args[0] === 'close') args.slice(1).forEach((id) => gone.add(id));
  setTimeout(() => cb(null, JSON.stringify(out)), slow || 20);
};
cp.spawn = (bin, args) => {
  if (args[0] === 'thumbs' && noStart-- > 0) throw new Error('could not start');
  const e = new EventEmitter();
  e.stdout = new EventEmitter();
  e.args = args;
  e.kill = () => { e.dead = true; };
  spawned.push(e);
  if (args[0] === 'thumbs') setTimeout(() => { e.stdout.emit('data', Buffer.from('new 5\nsame 6\n{"access":true}\n')); e.emit('close', 0); }, 20);
  return e;
};
const { app, BrowserWindow, screen, globalShortcut } = require('electron');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'wsmainx-'));
app.setPath('userData', ud);
// invisible and hands off: no focus taken, nothing drawn, no clicks caught
const P = BrowserWindow.prototype, show = P.showInactive;
let foc = null;
P.show = P.showInactive = function () { this.setOpacity(0); this.setIgnoreMouseEvents(true); show.call(this); };
P.focus = function () { foc = this; };
P.isFocused = function () { return foc === this; };
app.focus = () => {};
app.hide = () => { foc = null; };
BrowserWindow.getFocusedWindow = () => (foc && !foc.isDestroyed() && foc.isVisible() ? foc : null);
let hot;
globalShortcut.register = (k, f) => { hot = f; return true; };
process.env.WS_NOTRAY = '1';
process.env.WS_DEBUG = '600000';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const ok = (n, g, w) => { const same = JSON.stringify(g) === JSON.stringify(w); if (!same) failed++; console.log((same ? 'ok   ' : 'FAIL ') + n, same ? '' : `got ${JSON.stringify(g)} want ${JSON.stringify(w)}`); };
require('../src/main.js');

app.whenReady().then(async () => {
  await wait(1500);
  const page = () => BrowserWindow.getAllWindows().find((w) => w.isVisible());
  const js = async (c) => (page() || BrowserWindow.getAllWindows()[0]).webContents.executeJavaScript(`(async()=>{${c}})()`);
  const open = async () => { if (!page()) { hot(); await wait(600); } };
  const helperSaw = (from) => seen.slice(from).filter((s) => s[0] === 'winctl').map((s) => s[1]);

  ok('off: only the usual questions are asked', [...new Set(helperSaw(0))].filter((c) => !['trust', 'list', 'icons', 'screen'].includes(c)), []);
  ok('off: only the usual watchers run', [...new Set(spawned.map((p) => p.args[0]))].filter((c) => !['gesture', 'thumbs'].includes(c)), []);
  await js(`await ws.act('close',['1:7'])`); await wait(100);
  ok('off: a close goes straight through', seen.filter((s) => s[1] === 'close').map((s) => s.slice(2)), [['1:7']]);
  ok('off: placing and pinning are turned down', await js(`return [await ws.place([{id:'1:5',zone:[0,0,1,1]}]), await ws.x('pin',{ids:['1:5'],on:true}), await ws.x('memory')]`), [{ ok: false }, { off: true }, { off: true }]);
  ok('off: no extra files', fs.readdirSync(ud).filter((f) => /pins|used|workspaces/.test(f)), []);

  await js(`await ws.setSettings({xPin:true,xUndo:true,xSnap:true,xText:true,xClean:true,xMem:true,view:'mem'})`); await wait(300);
  ok('on: saved', (({ xPin, xSnap, xTabs, view }) => [xPin, xSnap, xTabs, view])(JSON.parse(fs.readFileSync(path.join(ud, 'settings.json')))), [true, true, false, 'mem']);
  ok('on: one watcher', spawned.filter((p) => p.args[0] === 'watch').length, 1);
  await js(`await ws.x('pin',{ids:['1:5'],on:true})`);
  let from = seen.length;
  await js(`await ws.act('close',['1:5'])`);
  ok('pin: the program itself refuses to close it', helperSaw(from).includes('close'), false);
  await js(`await ws.act('close',['1:5','1:6'])`); await wait(600);
  ok('pin: of two, only the other one closes', seen.slice(from).filter((s) => s[1] === 'close').map((s) => s.slice(2)), [['1:6']]);
  ok('pin: is in the list right away', await js(`return (await ws.list()).apps[0].windows.map(w=>[w.id,w.pinned])`), [['1:5', true]]);

  const a = screen.getDisplayMatching(page().getBounds()).workArea;
  from = seen.length;
  await js(`await ws.place([{id:'1:5',zone:[0,0,0.5,1]},{id:'1:9',zone:[0.5,0,0.5,1]},{id:'1:5; rm',zone:[0,0,1,1]},{id:'1:8',zone:[0,0,9,1]},null])`);
  const f = seen.slice(from).find((s) => s[1] === 'frame').slice(2).map((s) => s.split(':').slice(2).map(Number));
  ok('snap: two halves, a gap between, inside the screen', [f.length, f[0][0] - a.x, f[1][0] - f[0][0] - f[0][2], a.x + a.width - f[1][0] - f[1][2], f[0][3]], [2, 8, 8, 8, a.height - 16]);
  await wait(500);

  const file = path.join(ud, 'letter.txt'); fs.writeFileSync(file, 'x');
  const saved = () => JSON.parse(fs.readFileSync(path.join(ud, 'groups.json')));
  for (const [what, others, want] of [['in a group with others', ['1:5'], [['g', '1:5,NEW']]], ['alone in its group', [], [['g', 'NEW']]]]) {
    for (const keep of [false, true]) {
      extra.length = 0; extra.push(win(8, { path: file, title: 'letter.txt' })); gone.delete('1:8'); gone.delete('1:20'); gone.delete('1:21');
      await js(`await ws.setSettings({xGroups:${keep}});await ws.list();await ws.saveGroups([{id:'g',name:'G',color:'#fff',members:${JSON.stringify([...others, '1:8'])}}]);await ws.list()`);
      await js(`await ws.act('close',['1:8'])`); await wait(700); await js('await ws.list()');
      const without = saved().map((g) => g.members.join());
      await js(`await ws.x('undo')`); await wait(300); await js('await ws.list()');
      const id = extra[extra.length - 1].id;
      ok(`undo: a window ${what} returns to it${keep ? ', lasting groups on' : ''}`, [without, saved().map((g) => [g.id, g.members.join().replace(id, 'NEW')])], [others.length ? ['1:5'] : [], want]);
    }
  }
  // a slow list, asked for before the window was back, must not take it out of its group again
  for (const keep of [false, true]) {
    extra.length = 0; extra.push(win(8, { path: file, title: 'letter.txt' })); ['1:8', '1:20', '1:21'].forEach((id) => gone.delete(id));
    await js(`await ws.setSettings({xGroups:${keep}});await ws.list();await ws.saveGroups([{id:'g',name:'G',color:'#fff',members:['1:8']}]);await ws.list()`);
    await js(`await ws.act('close',['1:8'])`); await wait(700); await js('await ws.list()');
    const back = js(`await ws.x('undo')`); await wait(300);
    const it = extra.pop(); // not there yet
    listSlow = 900; const late = js(`await ws.setSettings({xGroups:${keep}});await ws.list()`); // (this makes it ask anew)
    for (let i = 0; i < 40 && listSlow; i++) await wait(5);
    extra.push(it);
    await back; const inTime = saved().length; await late; await wait(1000);
    ok(`undo: a slow list does not take it out of its group again${keep ? ', lasting groups on' : ''}`, [inTime, saved().map((g) => g.members.join())], [1, [it.id]]);
  }
  // removed on purpose: it stays removed
  extra.length = 0; extra.push(win(8, { path: file, title: 'letter.txt' })); gone.delete('1:8');
  await js(`await ws.list();await ws.saveGroups([{id:'h',name:'H',color:'#fff',members:['1:5','1:8']}]);await ws.act('close',['1:8'])`); await wait(700);
  await js(`await ws.saveGroups([]);await ws.x('undo')`); await wait(300);
  ok('undo: a group that was removed on purpose stays removed', saved(), []);

  await open(); await wait(700);
  const readers = spawned.filter((p) => p.args[0] === 'read');
  ok('text: read after the pictures, one reader', [readers.length >= 1, readers.filter((p) => !p.dead).length <= 1], [true, true]);
  { const n = () => spawned.filter((p) => p.args[0] === 'thumbs').length;
    await wait(1600); noStart = 1; const failedOnce = await js('return (await ws.thumbs()).access'); const at = n(); noStart = 0;
    await wait(1600); await js('await ws.thumbs()');
    ok('pictures: a helper that could not start once does not stop the next', [failedOnce, n() > at], [true, true]); }
  await js(`await ws.setSettings({xMem:false,xText:false,xClean:false})`); await wait(200);
  ok('off again: back to the grid, watcher and reader stopped', [JSON.parse(fs.readFileSync(path.join(ud, 'settings.json'))).view, spawned.filter((p) => ['watch', 'read'].includes(p.args[0]) && !p.dead).length], ['grid', 0]);
  console.log(failed ? `${failed} FAILED` : 'extras in the main program: all passed');
  app.exit(failed ? 1 : 0);
});
