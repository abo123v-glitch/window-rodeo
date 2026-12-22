/* WindowSweep: the optional extras. Loaded after app.js and shares its names.
   Each one waits for its own switch in Settings; one that is off does nothing here. */

const EXTRAS = ['xUndo', 'xWork', 'xGroups', 'xClean', 'xPeek', 'xText', 'xSnap', 'xTabs', 'xPin', 'xMem'];
const xOn = (k) => !!state.settings[k];
const isTab = (id) => id[0] === '['; // windows are "pid:number", tabs are a small list
const aside = () => ['tabs', 'mem'].includes(state.settings.view); // views that are not about windows

/** Go to a window, or to a browser tab. */
const goTo = (id) => (isTab(id) ? window.ws.x('tabsGo', [id]) : window.ws.act('raise', [id]));

const findWindow = (id) => {
  for (const app of state.apps) for (const w of app.windows) if (w.id === id) return { app, w };
  return null;
};

// ---------- short messages ----------

const toast = $('#toast');
let toastTimer = 0;
let sayLater = ''; // for something that went wrong after the overlay had left

function say(text, label, act) {
  if (!live()) return;
  toast.replaceChildren(el('span', '', text));
  if (label) {
    const b = el('button', '', label);
    b.addEventListener('click', () => { hush(); act(); });
    toast.append(b);
  }
  // It can come up right under a pointer that rests there, while one window after the other is closed with
  // Option click. Those go on to the windows until the pointer moves; a plain click is meant for the message.
  if (!toast.classList.contains('on') || shy) {
    const r = toast.getBoundingClientRect(), [x, y] = pointer || [-99, -99];
    shy = x > r.left - 14 && x < r.right + 14 && y > r.top - 14 && y < r.bottom + 14 ? [x, y] : null;
    toast.classList.toggle('shy', !!shy);
  }
  toast.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hush, label ? 7000 : 3200);
}

function hush() {
  clearTimeout(toastTimer);
  if (toast.classList.contains('on') && !shy) shield(toast);
  toast.classList.remove('on');
}
let shy = null; // where the pointer rested when the message came up
window.addEventListener('mousemove', (e) => {
  if (!shy || Math.hypot(e.clientX - shy[0], e.clientY - shy[1]) < 8) return;
  shy = null;
  toast.classList.remove('shy');
}, true);
// it does not run out while someone is about to press it
toast.addEventListener('mouseenter', () => clearTimeout(toastTimer));
toast.addEventListener('mouseleave', () => { if (toast.classList.contains('on')) toastTimer = setTimeout(hush, 2500); });

/** Something did not work. If the overlay has left already, say it at the next opening. */
function fail(text) {
  if (live()) say(text);
  else sayLater = text;
}

// Where something just went away, a second click would hit whatever was behind it.
// So for a moment that spot takes no clicks.
let shielded = { until: 0, box: null };
let blocked = false;
function shield(what, ms = 420) {
  shielded = { until: performance.now() + ms, box: what.getBoundingClientRect() };
}
for (const type of ['mousedown', 'mouseup', 'click']) {
  window.addEventListener(type, (e) => {
    if (type === 'mousedown') {
      const { until, box } = shielded;
      blocked = performance.now() < until && e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom;
      if (!blocked && shy && !e.altKey && toast.classList.contains('on') && within(toast, e)) {
        blocked = true;
        shy = null;
        toast.classList.remove('shy');
        const b = toast.querySelector('button');
        if (b && e.button === 0 && within(b, e)) b.click();
      }
    }
    if (!blocked || (type === 'click' && !e.detail)) return; // (a click made with the keyboard has no detail)
    e.preventDefault();
    e.stopImmediatePropagation();
    if (type === 'click') blocked = false;
  }, true);
}

const within = (what, e) => { const r = what.getBoundingClientRect(); return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom; };

const short = (s) => (s.length > 42 ? `${s.slice(0, 40)}…` : s);

// ---------- undo close ----------

let undoable = 0;
let closedAt = -1e9; // the last time something was closed from this screen
let undoHeard = true; // has the app said yet whether that can be undone?
let undoWanted = 0; // asked for before it had

function noteClose() {
  closedAt = performance.now();
  undoHeard = false;
}

/** Command Z. A close takes a moment to be confirmed; a quick Command Z waits for it rather than undo the one before. */
function undoKey() {
  if (undoHeard || performance.now() - closedAt > 2600) return undoClose();
  clearTimeout(undoWanted);
  undoWanted = setTimeout(() => {
    undoWanted = 0;
    undoHeard = true;
    say('That one cannot be brought back');
  }, 2600);
}

async function undoClose() {
  undoable = 0;
  hush();
  const r = await window.ws.x('undo');
  if (r.missing) fail(r.missing === 1 ? 'One could not be opened again' : `${r.missing} could not be opened again`);
  else if (r.n) say(r.n === 1 ? 'It is back' : `${r.n} windows are back`);
}

// ---------- workspaces ----------

function workChips() {
  if (!xOn('xWork')) return;
  for (const work of state.works) {
    const chip = el('div', 'chip work');
    chip.title = 'Open this workspace';
    chip.append(el('span', 'play'), el('span', '', work.name), el('span', 'n', String(work.n)));
    const x = el('button', 'x', '×');
    x.title = 'Remove this workspace (windows stay open)';
    x.addEventListener('click', async (e) => {
      e.stopPropagation();
      shield(chips); // the next chip moves up into its place
      await window.ws.x('workDrop', work.id);
      say(`Removed “${short(work.name)}”`, 'Keep it', () => window.ws.x('workBack'));
    });
    chip.append(x);
    chip.addEventListener('click', async () => {
      const r = await window.ws.x('workOpen', work.id);
      if (r.missing) fail(`${work.name}: ${r.missing} of ${r.n} could not be opened`);
    });
    chips.append(chip);
  }
}

async function saveWork(name, ids) {
  ids.forEach((id) => state.sel.delete(id));
  const r = await window.ws.x('workSave', { name, ids });
  const lost = r.left ? ` Not in it: ${r.left === 1 ? 'one Finder window whose folder is' : `${r.left} Finder windows whose folders are`} empty.` : '';
  if (r.n || r.left) say(r.n ? `Saved “${short(name)}”.${lost}` : 'An empty folder cannot be saved.');
}

// ---------- clean up ----------

/** Days since this window was last in front, once that is long enough to mention. */
const idleDays = (w) => (xOn('xClean') && !w.pinned && w.idle >= state.settings.cleanDays ? w.idle : 0);

function updateUnused(items) {
  const btn = $('#unused');
  state.unused = items.filter((it) => idleDays(it.w)).map((it) => it.w.id);
  btn.hidden = !state.unused.length;
  btn.textContent = `Pick ${state.unused.length} unused`;
}

$('#unused').addEventListener('click', () => {
  state.unused.forEach((id) => state.sel.add(id));
  paintSelection();
});

// ---------- search in what the windows show ----------

const texts = new Map(); // window number -> its text, made easy to compare
let reading = 0;
let textsSoon = 0;

// Capitals, Arabic vowel marks and the different shapes of alef should not matter.
const plain = (s) => s.toLowerCase().normalize('NFKC').replace(/[\u064B-\u0652\u0670\u0640]/g, '')
  .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');

function matchesInside(hay, w) {
  const all = `${plain(hay)} ${texts.get(w.wid) || ''}`;
  return plain(state.query).split(/\s+/).filter(Boolean).every((t) => all.includes(t));
}

/** Found only because of the text in it, not by its name? */
function foundInside(app, w) {
  if (!state.query || !xOn('xText') || w.tab) return false;
  const name = plain(`${w.title} ${app.name} ${w.path || ''}`);
  return !plain(state.query).split(/\s+/).filter(Boolean).every((t) => name.includes(t));
}

// ---------- pins ----------

const pinnedHere = (id) => { const it = findWindow(id); return !!it && !!it.w.pinned; };

async function pin(ids) {
  const wins = ids.map(findWindow).filter(Boolean).map((it) => it.w);
  if (!wins.length) return;
  const set = !wins.every((w) => w.pinned);
  for (const w of wins) w.pinned = set;
  redraw();
  await window.ws.x('pin', { ids: wins.map((w) => w.id), on: set });
  refreshSoon();
}

/** Leaves out pinned windows, and says so. */
function withoutPinned(ids) {
  if (!xOn('xPin')) return ids;
  const free = ids.filter((id) => !pinnedHere(id));
  const held = ids.length - free.length;
  if (held) say(held === 1 ? 'Pinned, so it stays open' : `${held} pinned windows stay open`);
  return free;
}

// ---------- peek ----------

const peekEl = $('#peek');
const peek = { wid: 0, id: '', back: '', timer: 0, go: '' }; // go: the window to go to once Space is let go

function peekStart() {
  if (peek.wid || aside()) return;
  peek.go = '';
  const t = state.settings.view === '3d' ? content.querySelector('.tile.front') : tileAtPointer();
  const it = t && findWindow(t.dataset.id);
  if (!it) return;
  const { app, w } = it;
  clearTimeout(peek.timer);
  peek.wid = w.wid;
  peek.id = w.id;
  const k = Math.min(1, (innerWidth - 80) / Math.max(1, w.w), (innerHeight - 130) / Math.max(1, w.h));
  const box = el('div', 'peekbox');
  box.style.width = `${Math.round(Math.max(1, w.w) * k)}px`;
  box.style.height = `${Math.round(Math.max(1, w.h) * k)}px`;
  const img = el('img', thumbs.pics.has(w.wid) ? '' : 'ico');
  if (!thumbs.pics.has(w.wid) && app.icon) img.src = app.icon;
  box.append(img);
  const name = el('div', 'peekname');
  if (app.icon) {
    const icon = el('img');
    icon.src = app.icon;
    name.append(icon);
  }
  name.append(el('span', '', w.title || `${app.name} window`));
  peekEl.replaceChildren(box, name);
  peekEl.hidden = false;
  peekPaint();
  // it grows out of its own tile
  const thumb = t.querySelector('.thumb').getBoundingClientRect();
  const from = thumb.width ? thumb : t.getBoundingClientRect();
  const to = box.getBoundingClientRect();
  peek.back = `translate(${(from.left + from.width / 2 - to.left - to.width / 2).toFixed(1)}px, ${(from.top + from.height / 2 - to.top - to.height / 2).toFixed(1)}px) scale(${(from.width / to.width).toFixed(4)})`;
  box.style.transform = peek.back;
  void box.offsetWidth;
  peekEl.classList.add('on');
  box.style.transform = '';
  window.ws.sharp(w.wid); // the picture at hand is smaller than the window
}

function peekPaint() {
  if (!peek.wid) return;
  const stamp = thumbs.pics.get(peek.wid);
  const img = peekEl.querySelector('.peekbox img');
  if (!stamp || !img) return;
  const src = thumbUrl(peek.wid, stamp);
  if (img.dataset.src === src) return;
  img.dataset.src = src;
  img.className = '';
  img.src = src;
}

function peekEnd() {
  if (!peek.wid) return;
  peek.wid = 0;
  peekEl.classList.remove('on');
  const box = peekEl.querySelector('.peekbox');
  if (box) box.style.transform = peek.back;
  clearTimeout(peek.timer);
  peek.timer = setTimeout(() => { peekEl.hidden = true; peekEl.replaceChildren(); }, state.settings.motion ? 130 : 0);
}

peekEl.addEventListener('mousedown', (e) => {
  e.preventDefault();
  if (e.button !== 0 || !peek.wid) return;
  // not yet: Space is still down, and would go on typing spaces into that window
  peek.go = peek.id;
  peekEnd();
});
window.addEventListener('keyup', (e) => {
  if (e.code !== 'Space') return;
  const { go } = peek;
  peek.go = '';
  peekEnd();
  if (go && live()) goTo(go);
});
window.addEventListener('blur', () => { peek.go = ''; peekEnd(); });

// ---------- snap layouts ----------

const T = 1 / 3;
const LAYOUTS = [
  [[0, 0, 0.5, 1], [0.5, 0, 0.5, 1]],
  [[0, 0, T, 1], [T, 0, T, 1], [2 * T, 0, T, 1]],
  [[0, 0, 2 * T, 1], [2 * T, 0, T, 1]],
  [[0, 0, 0.5, 0.5], [0.5, 0, 0.5, 0.5], [0, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]],
  [[0, 0, 0.5, 1], [0.5, 0, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]],
];
const snapEl = $('#snap');
const snap = { layout: -1, slots: [], ghost: null, ids: [], over: null };

const snapWants = (d) => xOn('xSnap') && d.tile && !d.alt && !d.pick && !aside();

function snapStart(d) {
  hush(); // it would lie over the layouts
  const id = d.tile.dataset.id;
  // dragging one of several picked windows brings the others along
  snap.ids = state.sel.has(id) ? [id, ...selectedIds().filter((x) => x !== id)] : [id];
  document.body.classList.remove('entering');
  document.body.classList.add('dragging', 'snapping');
  const ghost = d.tile.cloneNode(true);
  ghost.className = 'tile ghost';
  ghost.style.cssText = '';
  if (snap.ids.length > 1) ghost.append(el('span', 'many', String(snap.ids.length)));
  document.body.append(ghost);
  snap.ghost = ghost;
  snapPaint();
  snapEl.classList.add('on');
}

function snapMove(e) {
  const under = document.elementFromPoint(e.clientX, e.clientY);
  const zone = under && under.closest('.zone');
  // over the layouts it makes itself small, so the slot stays in sight
  const near = !!(under && under.closest('#snap'));
  snap.ghost.style.transform = near ? `translate(${e.clientX + 10}px, ${e.clientY + 12}px) scale(0.36)` : `translate(${e.clientX - 90}px, ${e.clientY - 60}px)`;
  if (zone === snap.over) return;
  if (snap.over) snap.over.classList.remove('over');
  snap.over = zone;
  if (zone) zone.classList.add('over');
}

/** The button is up, or the drag was called off: put the picture under the pointer away. */
function snapGhostOff() {
  if (!snap.ghost) return;
  snap.ghost.remove();
  snap.ghost = null;
  if (snap.over) snap.over.classList.remove('over');
  snap.over = null;
  document.body.classList.remove('snapping');
  if (snap.slots.some(Boolean)) snapPaint();
  else snapEl.classList.remove('on');
}

/** `zone` is the slot that was lit when the button went up; the panel changes size right after. */
function snapDrop(zone) {
  if (!zone) return;
  const layout = Number(zone.dataset.layout), first = Number(zone.dataset.zone);
  const n = LAYOUTS[layout].length;
  if (snap.layout !== layout) snap.slots = new Array(n).fill(null);
  snap.layout = layout;
  snap.slots = snap.slots.map((id) => (snap.ids.includes(id) ? null : id));
  snap.ids.slice(0, n).forEach((id, i) => { snap.slots[(first + i) % n] = id; });
  if (snap.slots.every(Boolean)) return snapPlace();
  snapPaint();
  snapEl.classList.add('on');
}

function snapPlace() {
  const items = snap.slots.map((id, i) => ({ id, zone: LAYOUTS[snap.layout][i] })).filter((it) => it.id && findWindow(it.id));
  snapReset();
  if (items.length) window.ws.place(items);
}

function snapReset() {
  if (snap.slots.some(Boolean)) shield(snapEl);
  snap.layout = -1;
  snap.slots = [];
  document.body.classList.remove('snapwait');
  snapEl.classList.remove('on');
}

/** Drawn once and then kept, so it can move between its two sizes. */
function snapBuild() {
  LAYOUTS.forEach((zones, l) => {
    const mini = el('div', 'layout');
    zones.forEach(([x, y, w, h], z) => {
      const zone = el('div', 'zone');
      zone.dataset.layout = String(l);
      zone.dataset.zone = String(z);
      zone.style.left = `${x * 100}%`;
      zone.style.top = `${y * 100}%`;
      zone.style.width = `${w * 100}%`;
      zone.style.height = `${h * 100}%`;
      zone.append(el('div', 'in'));
      mini.append(zone);
    });
    snapEl.append(mini);
  });
  const go = el('button', 'primary', 'Place ');
  go.append(el('kbd', '', '↩'));
  go.addEventListener('click', snapPlace);
  const no = el('button', 'quiet', 'Cancel');
  no.addEventListener('click', snapReset);
  snapEl.append(go, no);
}

function snapPaint() {
  if (!snapEl.childElementCount) snapBuild();
  const some = snap.slots.some(Boolean);
  snapEl.style.setProperty('--w', `${Math.round((104 * innerWidth) / innerHeight)}px`);
  document.body.classList.toggle('snapwait', some); // its buttons take the place of the others
  snapEl.classList.toggle('rest', !snap.ghost); // waiting for the next window: small, so nothing is covered
  for (const b of snapEl.querySelectorAll('button')) b.hidden = !some;
  [...snapEl.querySelectorAll('.layout')].forEach((mini, l) => {
    mini.classList.toggle('dim', some && l !== snap.layout);
    [...mini.children].forEach((zone, z) => {
      const it = l === snap.layout && snap.slots[z] ? findWindow(snap.slots[z]) : null;
      zone.classList.toggle('full', !!it);
      const inner = zone.firstChild;
      inner.textContent = '';
      if (!it) return;
      const stamp = thumbs.pics.get(it.w.wid);
      if (!stamp && !it.app.icon) return;
      const img = el('img', stamp ? '' : 'ico');
      img.src = stamp ? thumbUrl(it.w.wid, stamp) : it.app.icon;
      inner.append(img);
    });
  });
}

// ---------- browser tabs ----------

let tabsNo = 0;
const tabsClosing = new Set();

async function loadTabs() {
  const no = ++tabsNo;
  const r = await window.ws.x('tabs');
  if (no !== tabsNo || state.settings.view !== 'tabs') return;
  const apps = r.apps || [];
  for (const a of apps) {
    a.windows = a.windows.filter((w) => !tabsClosing.has(w.id));
    for (const w of a.windows) { w.path = w.url; w.wid = 0; }
  }
  state.tabs = { apps: apps.filter((a) => a.windows.length), ask: r.ask || [], refused: r.refused || [], none: !!r.none, failed: !r.apps };
  const alive = new Set(apps.flatMap((a) => a.windows.map((w) => w.id)));
  for (const id of [...state.sel]) if (isTab(id) && !alive.has(id)) state.sel.delete(id);
  for (const id of tileCache.keys()) if (isTab(id) && !alive.has(id)) tileCache.delete(id);
  redrawFound();
}

async function closeTabs(ids) {
  for (const t of content.querySelectorAll('.tile')) if (ids.includes(t.dataset.id)) t.classList.add('going');
  ids.forEach((id) => { state.sel.delete(id); tabsClosing.add(id); });
  paintSelection();
  tabsNo++; // a list still on its way would show them again
  setTimeout(() => {
    if (!state.tabs) return;
    for (const a of state.tabs.apps) a.windows = a.windows.filter((w) => !ids.includes(w.id));
    state.tabs.apps = state.tabs.apps.filter((a) => a.windows.length);
    redraw();
  }, 100);
  const r = await window.ws.x('tabsClose', ids);
  ids.forEach((id) => tabsClosing.delete(id));
  if (r.kept) say(r.kept === 1 ? 'That tab stays: its window is pinned' : `${r.kept} tabs stay: their window is pinned`);
  if (live() && state.settings.view === 'tabs') loadTabs();
}

/** Browsers that still have to be allowed, or were refused. */
function tabsNotes() {
  if (!state.tabs) return;
  for (const b of state.tabs.ask) {
    const row = el('div', 'ask');
    const go = el('button', 'primary', 'Allow');
    go.addEventListener('click', () => window.ws.tabsGrant(b.id));
    row.append(el('span', '', `To show its tabs, WindowSweep needs your OK for ${b.name}. macOS asks once.`), go);
    content.append(row);
  }
  for (const name of state.tabs.refused) {
    content.append(el('div', 'ask', `${name} does not share its tabs. Turn it on in System Settings > Privacy & Security > Automation > WindowSweep.`));
  }
}

// ---------- memory ----------

const memRows = new Map(); // pid -> row
const quitting = new Map(); // pid -> when it was asked to quit
let memTimer = 0;
let memNo = 0;

const size = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);

async function loadMem() {
  clearTimeout(memTimer);
  const no = ++memNo;
  const r = await window.ws.x('memory');
  if (no !== memNo || state.settings.view !== 'mem' || !live()) return;
  const apps = r.apps || [];
  // The order stays as it was when the view opened, or a row could slide under the pointer just before a click.
  const place = new Map((state.mem ? state.mem.apps : []).map((a, i) => [a.pid, i]));
  // For the same reason an app that has quit keeps its row, marked as closed, until the view is opened again.
  for (const a of state.mem ? state.mem.apps : []) if (!apps.some((b) => b.pid === a.pid)) apps.push({ ...a, gone: true });
  apps.sort((a, b) => (place.get(a.pid) ?? 1e6) - (place.get(b.pid) ?? 1e6) || b.bytes - a.bytes);
  state.mem = { apps, total: r.total || 0 };
  for (const pid of [...quitting.keys()]) if (!apps.some((a) => a.pid === pid && !a.gone)) quitting.delete(pid);
  paintMem();
  memTimer = setTimeout(loadMem, 2500);
}

function paintMem() {
  if (state.settings.view !== 'mem' || !state.mem) return;
  const q = state.query.toLowerCase();
  const apps = state.mem.apps.filter((a) => a.name.toLowerCase().includes(q));
  const most = Math.max(1, ...state.mem.apps.map((a) => a.bytes));
  let list = content.querySelector('.mem');
  if (!list) {
    content.textContent = '';
    list = el('div', 'mem');
    content.append(list);
  }
  for (const pid of memRows.keys()) if (!state.mem.apps.some((a) => a.pid === pid)) memRows.delete(pid);
  const rows = apps.map((a) => {
    let row = memRows.get(a.pid);
    if (!row) memRows.set(a.pid, (row = buildMemRow(a)));
    row.querySelector('.size').textContent = a.gone ? '' : size(a.bytes);
    row.querySelector('.n').textContent = a.gone ? '' : a.windows === 1 ? '1 window' : a.windows ? `${a.windows} windows` : '';
    row.querySelector('.bar i').style.width = `${(a.gone ? 0 : Math.max(1, (a.bytes / most) * 100)).toFixed(1)}%`;
    row.classList.toggle('heavy', !!state.mem.total && a.bytes > state.mem.total / 8);
    row.dataset.gone = a.gone ? 'yes' : '';
    row.classList.toggle('leaving', quitting.has(a.pid) || !!a.gone);
    const b = row.querySelector('button');
    b.hidden = !!a.fixed;
    b.disabled = !!a.pinned || !!a.gone || quitting.has(a.pid);
    b.textContent = a.gone ? 'Closed' : quitting.has(a.pid) ? 'Quitting…' : a.pinned ? 'Has a pin' : 'Quit';
    return row;
  });
  if (rows.length !== list.children.length || rows.some((r, i) => list.children[i] !== r)) list.replaceChildren(...rows);
  if (!rows.length) list.replaceChildren(el('div', 'empty', 'No app matches that.'));
  const open = apps.filter((a) => !a.gone);
  countEl.textContent = `${open.length} apps · ${size(open.reduce((n, a) => n + a.bytes, 0))}`;
}

function buildMemRow(a) {
  const row = el('div', 'memrow');
  const icon = el('img');
  if (a.icon) icon.src = a.icon;
  const bar = el('div', 'bar');
  bar.append(el('i'));
  const quit = el('button', '', 'Quit');
  quit.addEventListener('click', (e) => { e.stopPropagation(); quitApp(a); });
  row.append(icon, el('span', 'name', a.name), el('span', 'n'), bar, el('span', 'size'), quit);
  row.dataset.pid = a.pid; // a click on the row is handled with those on the tiles, in app.js
  return row;
}

async function quitApp(a) {
  if (quitting.has(a.pid) || !live()) return;
  const mark = {};
  quitting.set(a.pid, mark);
  paintMem();
  await window.ws.x('quit', a.pid);
  setTimeout(loadMem, 900);
  // still there after a while: it is asking something, or needs longer
  setTimeout(async () => {
    if (quitting.get(a.pid) !== mark) return;
    const now = await window.ws.x('memory');
    if (quitting.get(a.pid) !== mark) return;
    quitting.delete(a.pid);
    if (!(now.apps || []).some((b) => b.pid === a.pid)) return void loadMem();
    paintMem();
    if (live()) say(`${a.name} is still open. It may be asking you something.`, 'Show it', () => window.ws.x('front', a.pid));
  }, 5000);
}

// ---------- hooks for app.js ----------

/** Buttons and hints that belong to an extra or to a view. */
function extrasLook() {
  const { view } = state.settings;
  $('#viewSeg [data-view="tabs"]').hidden = !xOn('xTabs');
  $('#viewSeg [data-view="mem"]').hidden = !xOn('xMem');
  $('#cleanField').hidden = !xOn('xClean');
  document.body.classList.toggle('pins', xOn('xPin'));
  document.body.classList.toggle('morelooks', xOn('xTabs') || xOn('xMem'));
  const act = (name) => actions.querySelector(`[data-act="${name}"]`);
  act('work').hidden = !xOn('xWork') || view === 'tabs';
  act('pin').hidden = !xOn('xPin') || view === 'tabs';
  for (const name of ['group', 'arrange', 'minimize']) act(name).hidden = view === 'tabs';
  $('#hintPeek').hidden = !xOn('xPeek') || aside();
  $('#hintSnap').hidden = !xOn('xSnap') || aside();
  $('#hintMem').hidden = view !== 'mem';
  for (const s of hint.querySelectorAll('.pick')) s.hidden = view === 'mem';
  search.placeholder = view === 'tabs' ? 'Type to find a tab' : view === 'mem' ? 'Type to find an app' : 'Type to find a window';
}

/** After a view was chosen, or the overlay opened in it. */
function enterView() {
  clearTimeout(memTimer);
  if (state.settings.view === 'tabs') loadTabs();
  if (state.settings.view === 'mem') {
    state.mem = null; // sorted anew
    loadMem();
  }
}

function extraSwitched(k) {
  if ((k === 'xTabs' && state.settings.view === 'tabs') || (k === 'xMem' && state.settings.view === 'mem')) setSetting({ view: 'grid' }, true);
  if (k === 'xSnap') snapReset();
  if (k === 'xText') {
    if (xOn('xText')) loadThumbs(); // the text is read from the pictures
    else texts.clear();
  }
  if (k === 'xUndo') undoable = 0;
  render();
  refreshSoon(); // pins and days come with the list
}

function extrasOpen() {
  clearTimeout(undoWanted);
  undoWanted = 0;
  undoHeard = true;
  hush();
  peekEnd();
  snapReset();
  quitting.clear();
  enterView();
  if (sayLater) {
    const text = sayLater;
    sayLater = '';
    setTimeout(() => say(text), 300);
  }
}

function extrasLeave() {
  peek.go = '';
  clearTimeout(memTimer);
  hush();
  peekEnd();
  snapReset();
}

/** Keys that an extra takes. True when it did. */
function extrasKey(e, hasSel) {
  const cmd = e.metaKey;
  const key = e.key.toLowerCase();
  if (peek.wid) { // looking at one window: only letting go counts
    e.preventDefault();
    if (e.key === 'Escape') peekEnd();
    return true;
  }
  if (snap.slots.some(Boolean) && (e.key === 'Enter' || e.key === 'Escape')) {
    e.preventDefault();
    if (e.key === 'Enter') snapPlace();
    else snapReset();
    return true;
  }
  if (xOn('xPeek') && e.code === 'Space' && !search.value && !cmd && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    if (!e.repeat) peekStart();
    return true;
  }
  if (xOn('xUndo') && cmd && !e.shiftKey && key === 'z' && !search.value && (undoable || !undoHeard)) {
    e.preventDefault();
    if (!e.repeat) undoKey();
    return true;
  }
  if (xOn('xPin') && cmd && key === 'p' && hasSel && !aside()) {
    e.preventDefault();
    if (!e.repeat) pin(selectedIds());
    return true;
  }
  return false;
}

const heard = {
  undo({ n, title, fresh }) {
    undoable = n;
    if (fresh) undoHeard = true;
    if (fresh && undoWanted) {
      clearTimeout(undoWanted);
      undoWanted = 0;
      return void undoClose();
    }
    if (!n || !fresh || performance.now() - closedAt > 9000) return;
    say(n === 1 ? `Closed “${short(title || 'window')}”` : `${n} windows can come back`, 'Bring back ⌘Z', undoClose);
  },
  works(list) { state.works = list; renderChips(); },
  refresh() {
    if (!live()) return;
    refreshSoon();
    const again = () => { if (live() && state.settings.view === 'tabs') loadTabs(); };
    again();
    setTimeout(again, 1000); // a browser needs a moment to open a page
  },
  reading(n) {
    reading = n;
    if (state.query && live() && !n) heardTexts();
  },
  texts(list) {
    for (const [wid, text] of list) texts.set(wid, plain(text));
    if (state.query && live()) heardTexts();
  },
};
let firstMovedAt = -1e9; // when another match took the first place by itself
const firstTile = () => { const t = content.querySelector('.tile'); return t ? t.dataset.id : ''; };
function redrawFound() {
  const before = firstTile();
  redraw();
  if (before && firstTile() !== before) firstMovedAt = performance.now();
}
function heardTexts() {
  clearTimeout(textsSoon);
  textsSoon = setTimeout(() => { if (live() && state.query && !aside()) redrawFound(); }, 120);
}
window.ws.onX(({ what, data }) => { if (heard[what]) heard[what](data); });
