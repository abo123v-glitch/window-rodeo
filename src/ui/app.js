/* WindowSweep overlay */

const $ = (s) => document.querySelector(s);
const overlay = $('#overlay');
const setup = $('#setup');
const search = $('#search');
const scroll = $('#scroll');
const content = $('#content');
const lassoEl = $('#lasso');
const chips = $('#chips');
const desks = $('#desks');
const countEl = $('#count');
const hint = $('#hint');
const actions = $('#actions');
const selcount = $('#selcount');
const prompt = $('#prompt');
const groupName = $('#groupName');
const settingsEl = $('#settings');
const dupsBtn = $('#dups');
const hintSwipe = $('#hintSwipe');

const COLORS = ['#4fb0ff', '#ff8a4f', '#7bd88f', '#c58bff', '#ff6f91', '#4fd6c8'];
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));

const state = {
  apps: [],
  groups: [],
  sel: new Set(),
  query: '',
  filterGroup: null,
  desktops: [],
  deskId: null, // when set, only the windows of this desktop
  displayId: null, // when set, this overlay shows only that screen's windows
  display: null, // where this overlay's screen sits
  settings: { sort: 'app', view: 'grid', hoverZoom: 1.7, tileSize: 236, bgOpacity: 0.8, blur: 26, motion: true, desktops: true },
  dups: [],
  // for the optional extras (extras.js)
  works: [],
  unused: [],
  tabs: null,
  mem: null,
};

let refreshTimer = 0;
let refreshNo = 0;
let retries = 0;
let session = 0; // counts openings, so leftovers of an earlier one can be ignored
const closing = new Map(); // asked to close, answer still open: kept out of sight meanwhile (id -> session)

// ---------- data ----------

let latest = null; // the newest read; an older one that was overtaken answers with it
let sawEmpty = false;

/** True while the overlay is really up, not fading out or standing by unseen. */
const live = () => document.body.classList.contains('shown');

function refresh() {
  latest = readList(++refreshNo);
  return latest;
}

async function readList(no) {
  const data = await window.ws.list();
  if (no !== refreshNo) return latest;
  if (!data.trusted) return;
  if (data.error) {
    if (retries++ < 2) refreshSoon();
    else if (!content.childElementCount) content.append(el('div', 'empty', 'Could not read the open windows. Close this and open it again.'));
    return;
  }
  retries = 0;
  // Right after unlocking, macOS can answer "nothing is open". Ask once more before believing it.
  if (!data.apps.length && state.apps.length && !sawEmpty) {
    sawEmpty = true;
    return refreshSoon();
  }
  sawEmpty = false;
  for (const a of data.apps) a.windows = a.windows.filter((w) => !closing.has(w.id));
  state.apps = data.apps.filter((a) => a.windows.length);
  state.groups = data.groups;
  state.desktops = data.desktops || [];
  const alive = new Set(allWindows().map((w) => w.id));
  for (const id of [...state.sel]) if (!alive.has(id) && !isTab(id)) state.sel.delete(id);
  for (const id of tileCache.keys()) if (!alive.has(id) && !isTab(id)) tileCache.delete(id);
  if (state.filterGroup && !state.groups.some((g) => g.id === state.filterGroup)) state.filterGroup = null;
  if (state.deskId && !myDesktops().some((d) => d.id === state.deskId)) state.deskId = null;
  if (signature() === listSig && content.childElementCount) {
    // nothing in the list moved: leave the picture alone, refresh only what hangs off it
    renderDesks();
    updateDups(visibleItems());
    updateUnused(visibleItems());
    return;
  }
  document.body.classList.remove('entering'); // a correction must not replay the entrance
  redraw();
}

// Everything the drawn list depends on, as it was when last drawn.
let listSig = '';
function signature() {
  const recent = state.settings.sort === 'recent', float = state.settings.view === 'float';
  const order = recent ? allWindows().sort((a, b) => a.z - b.z).map((w) => w.id) : 0;
  return JSON.stringify([
    state.apps.map((a) => [a.name, a.hidden, a.windows.map((w) => [
      w.id, w.title, w.path, w.minimized, w.onScreen, w.displayId, w.spaces, float ? [w.x, w.y, w.w, w.h] : 0, w.pinned, idleDays(w),
    ])]),
    order, state.groups, state.desktops.map((d) => [d.id, d.name, d.current]),
  ]);
}

// Draw now, or as soon as the mouse button is up: during a drag the tiles must stay
// where they are, or the box would catch windows that are no longer under it.
let redrawLater = false;
function redraw() {
  if (drag) { redrawLater = true; return; }
  const before = underPointer();
  render();
  if (underPointer() !== before) movedAt = performance.now();
}

// When tiles move up into a gap, another window lands under a pointer that did not move.
// For a moment after that a click may not close: it was meant for the tile that was there.
let pointer = null;
let movedAt = -1e9;
const justMoved = () => performance.now() - movedAt < 200;
window.addEventListener('mousemove', (e) => { pointer = [e.clientX, e.clientY]; }, true);
document.documentElement.addEventListener('mouseleave', () => { pointer = null; });
function tileAtPointer() {
  const t = pointer && document.elementFromPoint(...pointer);
  return t ? t.closest('.tile') : null;
}
function underPointer() {
  const tile = tileAtPointer();
  return tile ? tile.dataset.id : '';
}

function refreshSoon() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refresh, 420);
}

/** Windows that belong to this overlay (this screen, or all screens). */
function allWindows() {
  return state.apps.flatMap((a) => a.windows).filter(onMyScreen);
}

function onMyScreen(w) {
  return state.displayId == null || w.displayId === state.displayId;
}

function groupOf(id) {
  return state.groups.find((g) => g.members.includes(id));
}

function matches(app, w) {
  if (!w.tab && !onMyScreen(w)) return false;
  if (!w.tab && state.deskId && !(w.spaces || []).includes(state.deskId)) return false;
  if (!w.tab && state.filterGroup) {
    const g = state.groups.find((x) => x.id === state.filterGroup);
    if (!g || !g.members.includes(w.id)) return false;
  }
  if (!state.query) return true;
  const hay = `${w.title} ${app.name} ${w.path || ''}`.toLowerCase();
  if (xOn('xText') && !w.tab) return matchesInside(hay, w);
  return state.query.toLowerCase().split(/\s+/).filter(Boolean).every((t) => hay.includes(t));
}

function shortPath(p) {
  return p ? p.replace(/^\/Users\/[^/]+/, '~') : '';
}

/** [{app, w}] that pass the filters, in the chosen order. */
function visibleItems() {
  const items = [];
  const { view } = state.settings;
  if (view === 'mem') return items;
  const from = view === 'tabs' ? (state.tabs ? state.tabs.apps : []) : state.apps;
  for (const app of from) for (const w of app.windows) if (matches(app, w)) items.push({ app, w });
  const sort = state.settings.sort;
  if (sort === 'recent') items.sort((a, b) => a.w.z - b.w.z);
  else if (sort === 'newest') items.sort((a, b) => b.w.wid - a.w.wid);
  else if (sort === 'name') items.sort((a, b) => (a.w.title || a.app.name).localeCompare(b.w.title || b.app.name));
  return items;
}

// ---------- render ----------

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// Tiles are kept and used again, so searching, sorting and refreshing do not reload any picture.
const tileCache = new Map(); // window id -> { key, tile }

function makeTile(app, w, i) {
  const g = groupOf(w.id);
  const bits = [];
  if (foundInside(app, w)) bits.push('Found in its text');
  if (idleDays(w)) bits.push(`Not used for ${idleDays(w) === 1 ? '1 day' : `${idleDays(w)} days`}`);
  if (w.minimized) bits.push('Minimized');
  else if (app.hidden) bits.push('Hidden');
  else if (!w.onScreen && !w.tab) bits.push(deskName(w));
  if (g) bits.push(g.name);
  if (w.path) bits.push(shortPath(w.path));
  const title = w.title || `${app.name} window`;
  const key = JSON.stringify([title, bits, g && g.color, app.bundlePath, !!app.icon, xOn('xPin') && !w.tab, !!w.pinned]);

  let kept = tileCache.get(w.id);
  if (!kept || kept.key !== key) {
    kept = { key, tile: buildTile(app, w, title, bits, g) };
    tileCache.set(w.id, kept);
  }
  const tile = kept.tile;
  // wipe whatever the last view, zoom or swipe left on it
  tile.className = w.pinned && xOn('xPin') ? 'tile pinned' : 'tile';
  tile.style.cssText = '';
  delete tile.dataset.idx;
  delete tile.dataset.hz;
  tile.style.setProperty('--i', String(Math.min(i, 30)));
  return tile;
}

function buildTile(app, w, title, bits, g) {
  const tile = el('div', 'tile');
  tile.dataset.id = w.id;
  tile.dataset.wid = w.wid;

  const thumb = el('div', 'thumb');
  const shot = el('img', 'shot');
  const big = el('img', 'bigicon');
  shot.hidden = true;
  shot.decoding = 'async';
  shot.addEventListener('load', () => { shot.hidden = false; big.hidden = true; });
  shot.addEventListener('error', () => {
    shot.hidden = true;
    big.hidden = false;
    delete shot.dataset.src;
    thumbs.pics.delete(w.wid);
  });
  if (app.icon) big.src = app.icon;
  thumb.append(shot, big);
  tile.append(thumb);

  const cap = el('div', 'cap');
  if (g) {
    const dot = el('span', 'gdot');
    dot.style.background = g.color;
    cap.append(dot);
  }
  if (app.icon) {
    const img = el('img', 'icon');
    img.src = app.icon;
    cap.append(img);
  }
  const text = el('div', 'text');
  text.append(el('div', 'title', title));
  if (bits.length) text.append(el('div', 'sub', bits.join(' · ')));
  cap.append(text);
  tile.append(cap);

  const x = el('button', 'close', '×');
  x.title = 'Close this window';
  x.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!justMoved()) closeIds([w.id]);
  });
  tile.append(x);
  if (xOn('xPin') && !w.tab) {
    const p = el('button', 'pin');
    p.title = w.pinned ? 'Unpin' : 'Pin: it cannot be closed from here';
    p.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!justMoved()) pin([w.id]);
    });
    tile.append(p);
  }
  return tile;
}

// ---------- desktops, as in Mission Control ----------

const deskCache = new Map(); // desktop id -> { key, card }

function myDesktops() {
  return state.desktops.filter((d) => state.displayId == null || !d.displayId || d.displayId === state.displayId);
}

function onDesk(id) {
  const out = [];
  for (const app of state.apps) for (const w of app.windows) if (onMyScreen(w) && (w.spaces || []).includes(id)) out.push({ app, w });
  return out.sort((a, b) => a.w.z - b.w.z);
}

/** Full-screen desktops go by their window, or six browser windows would all be called the same. */
function deskTitle(d, items) {
  if (!d.full) return d.name;
  if (items.length === 1) {
    const { app, w } = items[0];
    const cut = w.title.lastIndexOf(` - ${app.name}`); // browsers add their own name (and profile) at the end
    return (cut > 0 ? w.title.slice(0, cut) : w.title) || app.name;
  }
  return [...new Set(items.map((it) => it.app.name))].slice(0, 2).join(' + ') || 'Full screen';
}

/** Where a window that is out of sight lives. */
function deskName(w) {
  const d = state.desktops.find((x) => (w.spaces || []).includes(x.id));
  if (!d) return 'Other desktop';
  return d.full ? 'Full screen' : d.name;
}

function renderDesks() {
  const list = state.settings.desktops && !aside() ? myDesktops() : [];
  desks.hidden = list.length < 2;
  if (desks.hidden) { desks.textContent = ''; return; }
  const cards = list.map((d) => {
    const items = onDesk(d.id);
    const drawn = items.filter((it) => !it.w.minimized && !it.app.hidden).slice(0, 14);
    const key = JSON.stringify([deskTitle(d, items), d.full, d.current, items.length, d.bounds, state.display,
      drawn.map(({ app, w }) => [w.id, app.name, w.x, w.y, w.w, w.h, w.spaces.length, thumbs.pics.get(w.wid) || 0])]);
    let kept = deskCache.get(d.id);
    if (!kept || kept.key !== key) {
      kept = { key, card: buildDesk(d, items, drawn) };
      deskCache.set(d.id, kept);
    }
    kept.card.classList.toggle('active', state.deskId === d.id);
    return kept.card;
  });
  for (const id of deskCache.keys()) if (!list.some((d) => d.id === id)) deskCache.delete(id);
  // touch the row only when a card really changed, so it never flickers or loses its scroll
  if (cards.length !== desks.children.length || cards.some((c, i) => desks.children[i] !== c)) {
    const at = desks.scrollLeft;
    desks.replaceChildren(...cards);
    desks.scrollLeft = at;
  }
}

function buildDesk(d, items, drawn) {
  const card = el('div', 'desk' + (d.current ? ' current' : ''));
  card.dataset.desk = d.id;
  // when all screens share one set of desktops, each overlay draws its own part of it
  const area = !d.displayId && state.displayId != null && state.display ? state.display : d.bounds;
  const mini = el('div', 'mini');
  mini.style.aspectRatio = `${area.width} / ${area.height}`;
  for (const { app, w } of [...drawn].reverse()) { // front window last, so it lies on top
    const box = el('div', 'win');
    box.style.left = `${((w.x - area.x) / area.width) * 100}%`;
    box.style.top = `${((w.y - area.y) / area.height) * 100}%`;
    box.style.width = `${(w.w / area.width) * 100}%`;
    box.style.height = `${(w.h / area.height) * 100}%`;
    const stamp = thumbs.pics.get(w.wid);
    const src = stamp ? thumbUrl(w.wid, stamp) : app.icon;
    if (src) {
      const img = el('img', stamp ? '' : 'ico');
      img.decoding = 'async';
      img.src = src;
      img.addEventListener('error', () => img.remove());
      box.append(img);
    }
    mini.append(box);
  }
  const label = el('div', 'dl');
  const title = deskTitle(d, items);
  if (d.full && items.length && items[0].app.icon) {
    const icon = el('img');
    icon.src = items[0].app.icon;
    label.append(icon);
  }
  label.append(el('span', 'dn', title));
  if (!d.full) label.append(el('span', 'n', String(items.length)));
  card.append(mini, label);
  card.title = title;
  if (!d.current && !doorTo(items)) card.classList.add('empty-desk');
  return card;
}

// Going to a desktop means bringing one of its windows forward, and it must be one that lives only there:
// a window shown on every desktop is already here. An empty desktop cannot be reached at all.
function doorTo(items) {
  const alone = items.filter((it) => !it.w.minimized && it.w.spaces.length === 1);
  return alone.find((it) => !it.app.hidden) || alone[0];
}

// Cards are replaced whenever a new picture comes in, which would swallow a click that is half way.
// So the row itself listens, and remembers which desktop was pressed rather than which card.
let pressedDesk = '';
const deskAt = (e) => {
  const card = e.target.closest && e.target.closest('.desk');
  return card ? card.dataset.desk : '';
};
desks.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || !live()) return;
  e.preventDefault(); // keep the search box focused
  pressedDesk = deskAt(e);
});
window.addEventListener('mouseup', (e) => {
  const id = pressedDesk;
  pressedDesk = '';
  if (!id || !live() || deskAt(e) !== id) return;
  const d = myDesktops().find((x) => String(x.id) === id);
  if (!d) return;
  if (e.metaKey) { // Command click: stay here and show only this desktop's windows
    state.deskId = state.deskId === d.id ? null : d.id;
    state.sel.clear();
    scroll.scrollTop = 0;
    deck.pos = deck.target = 0;
    return render();
  }
  if (d.current) return window.ws.hide(); // already here
  const door = doorTo(onDesk(d.id));
  if (door) window.ws.act('raise', [door.w.id]);
});

function render() {
  const view = state.settings.view;
  const items = visibleItems();
  redrawLater = false;
  cancelAnimationFrame(zoomer.raf);
  zoomer.tile = null;
  zoomer.raf = 0;
  listSig = signature();
  // these rows take height, so they go first: the views below measure what is left
  renderDesks();
  renderChips();
  content.textContent = '';
  content.className = view === 'tabs' ? 'view-list view-tabs' : `view-${view}`; // tabs are drawn as a list
  scroll.classList.toggle('floating', view === 'float' || view === '3d');
  deck.tiles = [];

  if (view === 'tabs') tabsNotes();
  if (view === 'mem') {
    if (state.mem) paintMem();
    else countEl.textContent = '';
  } else if (!items.length) {
    content.className = '';
    scroll.classList.remove('floating');
    if (view !== 'tabs' || !content.childElementCount) content.append(el('div', 'empty', emptyText()));
  } else if (view === 'float') {
    renderFloat(items);
  } else if (view === '3d') {
    renderDeck(items);
  } else if (state.settings.sort === 'app') {
    const byApp = new Map();
    for (const it of items) {
      if (!byApp.has(it.app)) byApp.set(it.app, []);
      byApp.get(it.app).push(it.w);
    }
    const apps = [...byApp.keys()].sort((a, b) => byApp.get(b).length - byApp.get(a).length || a.name.localeCompare(b.name));
    let i = 0;
    for (const app of apps) {
      const wins = byApp.get(app);
      const section = el('section', 'app');
      const head = el('div', 'apphead');
      if (app.icon) {
        const img = el('img');
        img.src = app.icon;
        head.append(img);
      }
      head.append(el('span', 'name', app.name), el('span', 'n', String(wins.length)));
      if (wins.length > 1) {
        const all = el('button', '', 'Select all');
        all.addEventListener('click', () => {
          const ids = wins.map((w) => w.id);
          const every = ids.every((id) => state.sel.has(id));
          ids.forEach((id) => (every ? state.sel.delete(id) : state.sel.add(id)));
          paintSelection();
        });
        head.append(all);
      }
      section.append(head);
      const grid = el('div', 'grid');
      for (const w of wins) grid.append(makeTile(app, w, i++));
      section.append(grid);
      content.append(section);
    }
  } else {
    const grid = el('div', 'grid flat');
    items.forEach((it, i) => grid.append(makeTile(it.app, it.w, i)));
    content.append(grid);
  }

  if (view !== 'mem') {
    const tabs = view === 'tabs';
    const total = tabs ? (state.tabs ? state.tabs.apps.reduce((n, a) => n + a.windows.length, 0) : 0) : allWindows().length;
    const what = tabs ? 'tabs' : 'windows';
    const where = state.displayId == null || tabs ? '' : ' on this screen';
    countEl.textContent = items.length === total ? `${total} ${what}${where}` : `${items.length} of ${total} ${what}`;
  }

  updateDups(items);
  updateUnused(items);
  paintSelection();
  paintThumbs();

  // the pointer may be resting on a tile that was just drawn anew
  const t = view === '3d' ? null : tileAtPointer();
  if (t) {
    hoverZoom(t);
    t.classList.add('zoom-set');
  }
}

function emptyText() {
  if (state.settings.view === 'tabs') {
    if (!state.tabs) return 'Reading your tabs…';
    if (state.tabs.none) return 'No browser is open.';
    if (state.tabs.failed) return 'Could not read the tabs. Close this and open it again.';
    return state.query ? 'No tab matches that.' : 'No open tabs.';
  }
  if (state.query) return xOn('xText') && reading ? 'Nothing yet. Still reading the text in your windows…' : 'No window matches that.';
  return state.deskId ? 'Nothing open on this desktop.' : 'No open windows here.';
}

// duplicates: same app, same title, same file; keep the most recently used one
function updateDups(items) {
  const seen = new Set();
  state.dups = [];
  for (const it of [...items].sort((a, b) => a.w.z - b.w.z)) {
    if (!it.w.title) continue;
    const key = `${it.app.pid}|${it.w.title}|${it.w.path || ''}`;
    if (seen.has(key)) state.dups.push(it.w.id);
    else seen.add(key);
  }
  dupsBtn.hidden = !state.dups.length;
  dupsBtn.textContent = state.dups.length === 1 ? 'Pick 1 duplicate' : `Pick ${state.dups.length} duplicates`;
}

/**
 * Floating: every window on one screen, no scrolling. Windows keep their own
 * proportions and rough place (top ones near the top, left ones near the left),
 * are made as large as will fit, and sit slightly off-line so it does not read as a grid.
 */
function renderFloat(items) {
  const W = scroll.clientWidth, H = scroll.clientHeight;
  const pad = 26, capH = 30, gap = 16;
  const availW = W - pad * 2, availH = H - pad * 2;

  const areas = items.map(({ w }) => w.w * w.h).sort((x, y) => x - y);
  const median = areas[Math.floor(areas.length / 2)] || 1;
  const shapes = items.map(({ w }, i) => ({
    i,
    ar: clamp(w.w / Math.max(1, w.h), 0.7, 2.3),
    // bigger windows stay a bit bigger
    f: clamp(Math.sqrt((w.w * w.h) / median), 0.82, 1.3),
    cx: w.x + w.w / 2,
    cy: w.y + w.h / 2,
  }));
  const byY = [...shapes].sort((p, q) => p.cy - q.cy || p.cx - q.cx);

  // fill rows left to right for a given picture height; report the total height
  const pack = (h0) => {
    const rows = [];
    let row = [], rowW = 0;
    for (const sh of byY) {
      const tw = sh.ar * h0 * sh.f + 8, th = h0 * sh.f + capH;
      if (row.length && rowW + gap + tw > availW) {
        rows.push(row);
        row = []; rowW = 0;
      }
      rowW += (row.length ? gap : 0) + tw;
      row.push({ sh, tw, th });
    }
    if (row.length) rows.push(row);
    const total = rows.reduce((sum, r) => sum + Math.max(...r.map((t) => t.th)), 0) + gap * (rows.length - 1);
    return { rows, total };
  };

  // largest picture height that still fits the screen
  let lo = 16, hi = Math.min(availH - capH, 520);
  for (let n = 0; n < 22; n++) {
    const mid = (lo + hi) / 2;
    if (pack(mid).total <= availH) lo = mid;
    else hi = mid;
  }
  const { rows, total } = pack(lo);

  const rand = (n) => {
    const v = Math.sin(n * 12.9898) * 43758.5453;
    return v - Math.floor(v); // steady pseudo-random 0..1, same every time
  };
  const boxes = new Array(items.length);
  const spareY = Math.max(0, availH - total);
  const rowGapY = gap + spareY / (rows.length + 1);
  let y = pad + spareY / (rows.length + 1);
  rows.forEach((r) => {
    r.sort((p, q) => p.sh.cx - q.sh.cx);
    const rowH = Math.max(...r.map((t) => t.th));
    const used = r.reduce((sum, t) => sum + t.tw, 0);
    const spareX = Math.max(0, availW - used);
    // spread the leftover space, but never further apart than feels connected
    const gx = Math.min(spareX / (r.length + 1), 70);
    let x = pad + (availW - used - gx * (r.length - 1)) / 2;
    for (const t of r) {
      const slackY = rowH - t.th;
      const jx = (rand(t.sh.i + 1) - 0.5) * Math.min(gx, gap) * 0.7;
      const jy = (rand(t.sh.i + 101) - 0.5) * Math.min(rowGapY, 26) * 0.7;
      boxes[t.sh.i] = {
        w: t.tw, h: t.th,
        x: x + t.tw / 2 + jx,
        y: y + slackY * rand(t.sh.i + 7) + t.th / 2 + jy,
      };
      x += t.tw + gx;
    }
    y += rowH + rowGapY;
  });

  items.forEach((it, i) => {
    const b = boxes[i];
    const tile = makeTile(it.app, it.w, i);
    tile.style.left = `${b.x - b.w / 2}px`;
    tile.style.top = `${b.y - b.h / 2}px`;
    tile.style.width = `${b.w}px`;
    tile.style.height = `${b.h}px`;
    // small tiles need a stronger zoom to become readable
    tile.dataset.hz = String(Math.max(state.settings.hoverZoom, Math.min(4, (state.settings.hoverZoom * 230) / b.w)));
    content.append(tile);
  });
}

// ---------- 3D deck: one window in front, the rest trailing back; scroll flies through ----------

const deck = { pos: 0, target: 0, tiles: [], raf: 0, snap: 0, label: null, W: 0, H: 0, cw: 0 };

function renderDeck(items) {
  const W = scroll.clientWidth, H = scroll.clientHeight;
  const cw = Math.min(W * 0.5, (H - 150) * 1.5, 820);
  const ch = cw * 0.62 + 46;
  deck.W = W; deck.H = H; deck.cw = cw;
  deck.tiles = items.map((it, i) => {
    const tile = makeTile(it.app, it.w, i);
    tile.dataset.idx = String(i);
    tile.style.width = `${cw}px`;
    tile.style.height = `${ch}px`;
    tile.style.left = `${W * 0.13}px`;
    tile.style.top = `${(H - ch) / 2 - 10}px`;
    content.append(tile);
    return tile;
  });
  deck.label = el('div', 'decklabel');
  content.append(deck.label);
  deck.target = clamp(Math.round(deck.target), 0, items.length - 1);
  deck.pos = clamp(deck.pos, 0, items.length - 1);
  layoutDeck();
  deckRun();
}

function layoutDeck() {
  const n = deck.tiles.length;
  if (!n) return;
  const stepX = deck.cw * 0.3, stepZ = 230;
  deck.tiles.forEach((tile, i) => {
    const d = i - deck.pos;
    if (d < -1.2 || d > 11) {
      tile.style.display = 'none';
      return;
    }
    tile.style.display = '';
    let x, z, o, ry;
    if (d >= 0) {
      // waiting behind: each one further right and deeper
      x = d * stepX; z = -d * stepZ; ry = -Math.min(d, 1) * 9;
      o = clamp(1.06 - d * 0.1, 0, 1);
    } else {
      // already passed: slides out to the front left and fades
      x = d * deck.cw * 0.9; z = -d * 160; ry = -d * 22;
      o = clamp(1 + d * 1.25, 0, 1);
    }
    tile.style.transform = `translate3d(${x.toFixed(1)}px, 0, ${z.toFixed(1)}px) rotateY(${ry.toFixed(1)}deg)`;
    tile.style.opacity = o.toFixed(3);
    tile.style.zIndex = String(1000 - Math.round(Math.abs(d) * 10));
    tile.style.pointerEvents = o < 0.2 ? 'none' : '';
    tile.classList.toggle('front', Math.abs(d) < 0.5);
  });
  deck.label.textContent = `${Math.round(deck.pos) + 1} of ${n}   ·   scroll or use ← → to move`;
}

function deckRun() {
  cancelAnimationFrame(deck.raf);
  let last = 0;
  const tick = (now) => {
    const dt = last ? Math.min(50, now - last) : 16;
    last = now;
    const diff = deck.target - deck.pos;
    if (Math.abs(diff) < 0.002) {
      deck.pos = deck.target;
      layoutDeck();
      return;
    }
    deck.pos += diff * (1 - Math.exp(-dt / 75)); // same speed on 60 and 120 Hz screens
    layoutDeck();
    deck.raf = requestAnimationFrame(tick);
  };
  deck.raf = requestAnimationFrame(tick);
}

function deckGo(to) {
  deck.target = clamp(to, 0, Math.max(0, deck.tiles.length - 1));
  deckRun();
}

function renderChips() {
  chips.textContent = '';
  if (aside()) return;
  const here = new Set(allWindows().map((w) => w.id));
  for (const g of state.groups) {
    const mine = g.members.filter((id) => here.has(id));
    if (!mine.length) continue;
    const chip = el('div', 'chip' + (state.filterGroup === g.id ? ' active' : ''));
    const dot = el('span', 'dot');
    dot.style.background = g.color;
    chip.append(dot, el('span', '', g.name), el('span', 'n', String(mine.length)));
    const x = el('button', 'x', '×');
    x.title = 'Remove this group (windows stay open)';
    x.addEventListener('click', (e) => {
      e.stopPropagation();
      if (xOn('xWork')) shield(chips); // the next chip moves up into its place
      state.groups = state.groups.filter((o) => o.id !== g.id);
      if (state.filterGroup === g.id) state.filterGroup = null;
      window.ws.saveGroups(state.groups);
      render();
    });
    chip.append(x);
    chip.addEventListener('click', () => {
      if (state.filterGroup === g.id) {
        state.filterGroup = null;
        state.sel.clear();
      } else {
        state.filterGroup = g.id;
        state.sel = new Set(visibleItems().map((it) => it.w.id)); // only the members in view
      }
      render();
    });
    chips.append(chip);
  }
  workChips();
}

function paintSelection() {
  let n = 0;
  for (const t of content.querySelectorAll('.tile')) {
    const on = state.sel.has(t.dataset.id);
    t.classList.toggle('sel', on);
    if (on) n++;
  }
  hint.hidden = n > 0;
  actions.hidden = n === 0;
  const what = state.settings.view === 'tabs' ? 'tab' : 'window';
  selcount.textContent = n === 1 ? `1 ${what}` : `${n} ${what}s`;
}

/**
 * What the buttons and keys act on: the picked windows you can see, in the order they appear.
 * One that a search or filter hides right now stays picked, but nothing happens to it.
 */
function selectedIds() {
  return [...content.querySelectorAll('.tile')].map((t) => t.dataset.id).filter((id) => state.sel.has(id));
}

// ---------- window pictures ----------

const thumbs = { dir: '', pics: new Map(), access: true, busy: false }; // pics: window number -> version

const thumbUrl = (wid, stamp) => `file://${encodeURI(thumbs.dir)}/${wid}.jpg?t=${stamp}`;

function paintThumbs() {
  $('#thumbsOn').hidden = thumbs.access;
  if (!thumbs.dir) return;
  for (const t of content.querySelectorAll('.tile')) {
    const stamp = thumbs.pics.get(Number(t.dataset.wid));
    if (!stamp) continue;
    const shot = t.querySelector('.shot');
    const src = thumbUrl(t.dataset.wid, stamp);
    if (shot.dataset.src === src) continue;
    shot.dataset.src = src;
    shot.src = src; // shown once loaded; until then the old picture or the icon stays
  }
}

// Pictures come in a few at a time, the windows in front of you first.
let paintSoon = 0;
window.ws.onThumbs(({ dir, pics }) => {
  thumbs.dir = dir;
  let changed = false;
  for (const [wid, isNew] of pics) {
    if (!isNew && thumbs.pics.has(wid)) continue; // looks exactly as before
    thumbs.pics.set(wid, Date.now());
    changed = true;
  }
  if (!changed || paintSoon) return;
  paintSoon = requestAnimationFrame(() => {
    paintSoon = 0;
    paintThumbs();
    renderDesks();
    peekPaint();
  });
});

async function loadThumbs() {
  if (thumbs.busy) return;
  thumbs.busy = true;
  try {
    const r = await window.ws.thumbs();
    thumbs.access = r.access;
  } finally {
    thumbs.busy = false;
  }
  $('#thumbsOn').hidden = thumbs.access;
}

$('#thumbsOn').addEventListener('click', () => window.ws.grantScreen());

// ---------- actions ----------

let closesOut = 0;
let closeCheck = 0;

async function closeIds(ids) {
  if (ids.some(isTab)) {
    noteClose();
    return closeTabs(ids.filter(isTab));
  }
  ids = withoutPinned(ids.filter((id) => !closing.has(id)));
  if (!ids.length) return;
  noteClose();
  for (const t of content.querySelectorAll('.tile')) if (ids.includes(t.dataset.id)) t.classList.add('going');
  ids.forEach((id) => { state.sel.delete(id); closing.set(id, session); });
  paintSelection();
  setTimeout(() => {
    for (const a of state.apps) a.windows = a.windows.filter((w) => !closing.has(w.id));
    state.apps = state.apps.filter((a) => a.windows.length);
    redraw();
  }, 100);
  closesOut++;
  try {
    await window.ws.act('close', ids);
  } finally {
    closesOut--;
    clearTimeout(closeCheck);
    closeCheck = setTimeout(checkClosed, 1500);
  }
}

// A window that is still there after a moment is asking something (save changes?).
// Once the last close has settled, step aside and bring every such window forward together.
async function checkClosed() {
  if (closesOut) return; // the close that is still under way checks for all
  const asked = [...closing];
  closing.clear();
  if (!live()) return; // the next opening reads everything anyway
  const mine = session;
  await refresh();
  const alive = new Set(allWindows().map((w) => w.id));
  // (closed before the overlay was last opened? Then it simply shows up again, without closing the overlay.)
  const waiting = asked.filter(([id, when]) => when === mine && alive.has(id)).map(([id]) => id);
  if (waiting.length && mine === session && live()) window.ws.act('raise', waiting);
}

async function run(act) {
  if (act === 'clear') {
    state.sel.clear();
    return paintSelection();
  }
  if (act === 'invert') {
    for (const t of content.querySelectorAll('.tile')) {
      const id = t.dataset.id;
      if (state.sel.has(id)) state.sel.delete(id);
      else state.sel.add(id);
    }
    return paintSelection();
  }
  const ids = selectedIds();
  if (!ids.length) return;
  if (act === 'close') return closeIds(ids);
  if (act === 'group' || act === 'work') return openPrompt(act);
  if (act === 'pin') return pin(ids);
  if (act === 'raise') return isTab(ids[0]) ? goTo(ids[0]) : window.ws.act('raise', ids);
  if (act === 'arrange') return window.ws.arrange(ids);
  if (act === 'minimize') {
    await window.ws.act('minimize', ids);
    ids.forEach((id) => state.sel.delete(id));
    paintSelection();
    refreshSoon();
    setTimeout(() => { if (live()) refresh(); }, 1400); // some apps take their time to say so
  }
}

actions.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) run(b.dataset.act);
});

dupsBtn.addEventListener('click', () => {
  state.dups.forEach((id) => state.sel.add(id));
  paintSelection();
});

// ---------- group prompt ----------

let promptFor = 'group'; // or 'work': the same box names a workspace

function openPrompt(what = 'group') {
  promptFor = what;
  prompt.hidden = false;
  const work = what === 'work';
  prompt.querySelector('label').textContent = work ? 'Name this workspace' : 'Name this group';
  prompt.querySelector('.primary').textContent = work ? 'Save workspace' : 'Save group';
  groupName.value = work ? `Workspace ${state.works.length + 1}` : `Group ${state.groups.length + 1}`;
  groupName.focus();
  groupName.select();
}

function closePrompt() {
  prompt.hidden = true;
  search.focus();
}

$('#promptCancel').addEventListener('click', closePrompt);
$('#promptForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const ids = selectedIds();
  if (promptFor === 'work') {
    const name = groupName.value.trim() || `Workspace ${state.works.length + 1}`;
    if (ids.length) saveWork(name, ids);
    closePrompt();
    return render();
  }
  const name = groupName.value.trim() || `Group ${state.groups.length + 1}`;
  if (ids.length) {
    // a window lives in one group at a time
    state.groups = state.groups
      .map((g) => ({ ...g, members: g.members.filter((id) => !ids.includes(id)) }))
      .filter((g) => g.members.length);
    const used = new Set(state.groups.map((g) => g.color));
    const color = COLORS.find((c) => !used.has(c)) || COLORS[state.groups.length % COLORS.length];
    state.groups.push({ id: `g${Date.now()}`, name, color, members: ids });
    if (state.filterGroup && !state.groups.some((g) => g.id === state.filterGroup)) state.filterGroup = null; // it was emptied into the new one
    window.ws.saveGroups(state.groups);
    ids.forEach((id) => state.sel.delete(id));
  }
  closePrompt();
  render();
});

// ---------- mouse: click, option-click, lasso ----------

let drag = null;

function contentPoint(e) {
  const r = scroll.getBoundingClientRect();
  return { x: e.clientX - r.left + scroll.scrollLeft, y: e.clientY - r.top + scroll.scrollTop };
}

function tileRects() {
  const r = scroll.getBoundingClientRect();
  return [...content.querySelectorAll('.tile')].map((t) => {
    const b = t.getBoundingClientRect();
    return {
      id: t.dataset.id,
      l: b.left - r.left + scroll.scrollLeft,
      t: b.top - r.top + scroll.scrollTop,
      r: b.right - r.left + scroll.scrollLeft,
      b: b.bottom - r.top + scroll.scrollTop,
    };
  });
}

scroll.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || !live() || e.target.closest('button')) return;
  e.preventDefault(); // keep the search box focused
  if (!settingsEl.hidden) return openSettings(false); // a click beside the panel only closes it
  drag = {
    start: contentPoint(e),
    last: e,
    moved: false,
    far: false,
    tile: e.target.closest('.tile'),
    row: e.target.closest('.memrow'),
    alt: e.altKey,
    pick: e.metaKey || e.ctrlKey || e.shiftKey,
    base: new Set(state.sel),
    rects: null,
    raf: 0,
  };
});

function updateLasso() {
  if (!drag || !drag.moved) return;
  const p = contentPoint(drag.last);
  const l = Math.min(p.x, drag.start.x), t = Math.min(p.y, drag.start.y);
  const r = Math.max(p.x, drag.start.x), b = Math.max(p.y, drag.start.y);
  lassoEl.style.left = `${l}px`;
  lassoEl.style.top = `${t}px`;
  lassoEl.style.width = `${r - l}px`;
  lassoEl.style.height = `${b - t}px`;
  const next = new Set(drag.base);
  for (const q of drag.rects) if (q.l < r && q.r > l && q.t < b && q.b > t) next.add(q.id);
  if (next.size === state.sel.size && [...next].every((id) => state.sel.has(id))) return;
  state.sel = next;
  paintSelection();
}

// Runs once per frame while the box is being dragged.
function autoScroll() {
  if (!drag || !drag.moved) return;
  const r = scroll.getBoundingClientRect();
  const y = drag.last.clientY;
  const edge = 50;
  let dy = 0;
  if (y < r.top + edge) dy = -Math.ceil((r.top + edge - y) / 4);
  else if (y > r.bottom - edge) dy = Math.ceil((y - (r.bottom - edge)) / 4);
  if (dy) scroll.scrollTop += dy;
  if (dy || drag.dirty) {
    drag.dirty = false;
    updateLasso();
  }
  drag.raf = requestAnimationFrame(autoScroll);
}

function endDrag() {
  if (drag) cancelAnimationFrame(drag.raf);
  drag = null;
  lassoEl.hidden = true;
  document.body.classList.remove('dragging');
  snapGhostOff();
}

// Escape, or the button let go somewhere else: as if the drag never happened.
function cancelDrag() {
  if (!drag) return;
  state.sel = new Set(drag.base);
  endDrag();
  paintSelection();
  if (redrawLater) redraw();
}

window.addEventListener('mousemove', (e) => {
  if (!drag) return;
  if (!(e.buttons & 1)) return cancelDrag();
  drag.last = e;
  if (drag.snap) return snapMove(e);
  if (!drag.moved) {
    const p = contentPoint(e);
    if (Math.hypot(p.x - drag.start.x, p.y - drag.start.y) < 5) return;
    drag.far = true;
    if (snapWants(drag)) {
      drag.snap = true;
      snapStart(drag);
      return snapMove(e);
    }
    if (state.settings.view === '3d' || state.settings.view === 'mem') return; // nothing to catch with a box
    drag.moved = true;
    document.body.classList.remove('entering');
    document.body.classList.add('dragging'); // every tile is back at its own size at once, so the boxes are true
    drag.rects = tileRects();
    lassoEl.hidden = false;
    drag.raf = requestAnimationFrame(autoScroll);
  }
  drag.dirty = true;
});

window.addEventListener('mouseup', (e) => {
  if (!drag) return;
  drag.last = e;
  updateLasso(); // the last bit of movement counts too
  const d = drag;
  const zone = snap.over;
  endDrag();
  if (redrawLater) setTimeout(redraw); // a refresh came in meanwhile; draw it after this click is handled
  if (d.snap) return snapDrop(zone);
  if (d.moved) {
    // Option held while dragging: close everything the lasso touched.
    if (d.alt || e.altKey) {
      const swept = [...state.sel].filter((id) => !d.base.has(id));
      state.sel = new Set(d.base);
      closeIds(swept);
    }
    return;
  }
  if (d.row && !d.far) return d.row.dataset.gone ? undefined : window.ws.x('front', Number(d.row.dataset.pid));
  if (!d.tile || d.far) return; // pressed, moved away, let go: not a click
  const id = d.tile.dataset.id;
  if (d.alt || e.altKey) {
    if (!justMoved()) closeIds([id]);
    return;
  }
  if (state.settings.view === '3d' && !d.tile.classList.contains('front')) return deckGo(Number(d.tile.dataset.idx));
  if (d.pick || e.metaKey || e.ctrlKey || e.shiftKey) {
    if (state.sel.has(id)) state.sel.delete(id);
    else state.sel.add(id);
    return paintSelection();
  }
  if ((xOn('xText') || isTab(id)) && justMoved()) return; // text or tabs came in just now and moved another one here
  goTo(id); // a plain click goes straight to that window
});

// A tile grows around its own middle, but slides along the edges, so all of it stays in view.
const EDGE = 8;

/** Where a tile sits in the visible area when it is not zoomed. */
function restBox(t) {
  let x = t.offsetLeft, y = t.offsetTop;
  for (let p = t.offsetParent; p && p !== scroll; p = p.offsetParent) { x += p.offsetLeft; y += p.offsetTop; }
  return { x: x - scroll.scrollLeft, y: y - scroll.scrollTop, w: t.offsetWidth, h: t.offsetHeight };
}

/** The most a tile can grow and still fit in the visible area. */
function maxZoom(t) {
  return Math.max(1, Math.min((scroll.clientWidth - EDGE * 2) / t.offsetWidth, (scroll.clientHeight - EDGE * 2) / t.offsetHeight));
}

function zoomTo(t, k) {
  if (k > 1.001) {
    const b = restBox(t);
    const origin = (at, size, room) => {
      const near = clamp(at, 0, EDGE), far = room - clamp(room - at - size, 0, EDGE);
      const to = Math.max(near, Math.min(at + size / 2 - (size * k) / 2, far - size * k));
      return `${(((at - to) / (size * (k - 1))) * 100).toFixed(2)}%`;
    };
    t.style.transformOrigin = `${origin(b.x, b.w, scroll.clientWidth)} ${origin(b.y, b.h, scroll.clientHeight)}`;
  }
  t.style.setProperty('--zoom', k.toFixed(4));
}

function hoverZoom(t) {
  const want = ['list', 'tabs'].includes(state.settings.view) ? 1.06 : Number(t.dataset.hz) || state.settings.hoverZoom;
  zoomTo(t, Math.min(want, maxZoom(t)));
}

content.addEventListener('mouseover', (e) => {
  const t = e.target.closest('.tile');
  if (!t || state.settings.view === '3d' || t.classList.contains('zoom-set')) return;
  unpinch(t);
  hoverZoom(t);
  t.classList.add('zoom-set');
});

// Trackpad: pinch on the window under the pointer and it grows with the fingers, like zooming into a photo.
const zoomer = { tile: null, now: 1, to: 1, raf: 0, sharp: false };

function unpinch(keep) {
  if (zoomer.tile && zoomer.tile !== keep) {
    cancelAnimationFrame(zoomer.raf);
    zoomer.raf = 0;
    zoomer.tile = null;
  }
  for (const o of content.querySelectorAll('.pinched')) {
    if (o === keep) continue;
    o.classList.remove('pinched');
    hoverZoom(o);
  }
}

function pinch(e) {
  const t = e.target.closest('.tile');
  if (!t || ['3d', 'list', 'tabs'].includes(state.settings.view) || drag || !live()) return;
  if (zoomer.tile !== t || !t.classList.contains('pinched')) {
    unpinch(t);
    cancelAnimationFrame(zoomer.raf);
    // start from the size the window is shown at right now
    zoomer.tile = t;
    zoomer.now = zoomer.to = t.getBoundingClientRect().width / t.offsetWidth || 1;
    zoomer.raf = 0;
    zoomer.sharp = false;
    t.classList.add('pinched');
    zoomTo(t, zoomer.now);
  }
  zoomer.to = clamp(zoomer.to * Math.exp(-e.deltaY * 0.012), 1, maxZoom(t));
  if (!zoomer.raf) zoomer.raf = requestAnimationFrame(zoomTick);
}

// Trackpad steps are uneven; glide between them.
function zoomTick() {
  zoomer.raf = 0;
  const t = zoomer.tile;
  if (!t) return;
  const diff = zoomer.to - zoomer.now;
  zoomer.now = Math.abs(diff) < 0.003 ? zoomer.to : zoomer.now + diff * 0.45;
  zoomTo(t, zoomer.now);
  // the usual picture turns soft when blown up this far: fetch a sharper one of this window
  if (!zoomer.sharp && zoomer.now * t.offsetWidth * devicePixelRatio > 1400) {
    zoomer.sharp = true;
    window.ws.sharp(Number(t.dataset.wid));
  }
  if (zoomer.now !== zoomer.to) zoomer.raf = requestAnimationFrame(zoomTick);
}

// Scrolling moves the tiles under a zoom that was measured before: measure again.
scroll.addEventListener('scroll', () => {
  for (const t of content.querySelectorAll('.zoom-set')) {
    if (t.classList.contains('pinched')) zoomTo(t, zoomer.now);
    else hoverZoom(t);
  }
}, { passive: true });

// the pointer left the window: it goes back to its usual size
content.addEventListener('mouseout', (e) => {
  const t = e.target.closest('.tile');
  if (!t || (e.relatedTarget && t.contains(e.relatedTarget))) return;
  t.classList.remove('zoom-set');
  if (t.classList.contains('pinched')) unpinch();
});

// Trackpad: swipe a tile sideways with two fingers to close it.
const swipe = { tile: null, dx: 0, timer: 0, locked: false };

function swipeReset() {
  if (swipe.tile) {
    swipe.tile.style.translate = '';
    swipe.tile.style.opacity = '';
  }
  swipe.tile = null;
  swipe.dx = 0;
  swipe.locked = false;
}

scroll.addEventListener('wheel', (e) => {
  if (!live()) return e.preventDefault(); // leftover movement while closing
  if (e.ctrlKey) { // a trackpad pinch arrives as a wheel event with Control set
    e.preventDefault();
    return pinch(e);
  }
  if (state.settings.view === '3d' && deck.tiles.length) {
    e.preventDefault();
    const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    deckGo(deck.target + delta / 170);
    clearTimeout(deck.snap);
    deck.snap = setTimeout(() => deckGo(Math.round(deck.target)), 130); // settle on one window
    return;
  }
  if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) * 1.4) return;
  const tile = e.target.closest('.tile');
  if (!tile && !swipe.tile) return;
  if (!swipe.tile && tile.classList.contains('pinched')) return e.preventDefault(); // looking around in a big picture is not a wish to close it
  e.preventDefault();
  clearTimeout(swipe.timer);
  swipe.timer = setTimeout(swipeReset, 260); // the gesture (and its glide) is over
  if (swipe.locked) return;
  if (!swipe.tile) swipe.tile = tile;
  swipe.dx += e.deltaX;
  const t = swipe.tile;
  t.style.translate = `${-swipe.dx * 0.7}px 0`;
  t.style.opacity = String(clamp(1 - Math.abs(swipe.dx) / 170, 0.15, 1));
  if (Math.abs(swipe.dx) > 120) {
    swipe.locked = true;
    closeIds([t.dataset.id]);
  }
}, { passive: false });

// ---------- settings ----------

const RANGES = {
  bgOpacity: (v) => `${Math.round(v * 100)}%`,
  blur: (v) => String(Math.round(v)),
  hoverZoom: (v) => `${Number(v).toFixed(2)}×`,
  tileSize: (v) => `${Math.round(v)} px`,
  cleanDays: (v) => (Number(v) === 1 ? '1 day' : `${Math.round(v)} days`),
};
const TOGGLES = ['motion', 'gesture', 'allScreens', 'desktops', 'xUndo', 'xWork', 'xGroups', 'xClean', 'xPeek', 'xText', 'xSnap', 'xTabs', 'xPin', 'xMem'];
let sendTimer = 0;
let pending = {};
let listening = false;

function applyLook() {
  const s = state.settings;
  const root = document.documentElement.style;
  root.setProperty('--bg-a', String(s.bgOpacity));
  root.setProperty('--zoom', String(s.hoverZoom));
  root.setProperty('--tile', `${s.tileSize}px`);
  document.body.classList.toggle('nomotion', !s.motion);
  for (const b of document.querySelectorAll('#sortSeg button')) b.classList.toggle('on', b.dataset.sort === s.sort);
  for (const b of document.querySelectorAll('#viewSeg button')) b.classList.toggle('on', b.dataset.view === s.view);
  extrasLook();
  $('#sortSeg').classList.toggle('off', s.view === 'float' || s.view === 'mem'); // floating has its own order
  hintSwipe.hidden = s.view === '3d' || s.view === 'mem';
}

function fillPanel(st) {
  const s = state.settings;
  for (const k of Object.keys(RANGES)) {
    const input = $(`#s-${k}`);
    if (document.activeElement !== input) input.value = s[k];
    $(`#o-${k}`).textContent = RANGES[k](s[k]);
  }
  for (const k of TOGGLES) $(`#s-${k}`).checked = !!s[k];
  if (st) {
    $('#s-openAtLogin').checked = !!st.openAtLogin;
    $('#blurField').hidden = !st.canBlur;
    if (!listening) $('#hotkeyBtn').textContent = st.hotkey || 'None';
    $('#hk').textContent = st.hotkey || '▦ in the menu bar';
    $('#hk2').textContent = st.hotkey || 'the ▦ in the menu bar';
  }
}

function takeState(st, rerender) {
  if (!st || !st.settings) return;
  const before = state.settings;
  state.settings = { ...before, ...st.settings, ...pending }; // a slider still moving beats the echo of its last step
  const works = JSON.stringify(state.works);
  if (st.works) state.works = st.works;
  applyLook();
  fillPanel(st);
  const s = state.settings;
  if (rerender && (before.sort !== s.sort || before.view !== s.view || before.tileSize !== s.tileSize || before.hoverZoom !== s.hoverZoom || before.desktops !== s.desktops
    || before.cleanDays !== s.cleanDays || EXTRAS.some((k) => !!before[k] !== !!s[k]))) redraw();
  if (rerender && JSON.stringify(state.works) !== works) renderChips();
  if (rerender && (before.view !== s.view || !s.xSnap) && snap.slots.length) snapReset(); // changed on the other screen
  if (rerender && before.view !== s.view) enterView();
}

function setSetting(patch, now) {
  Object.assign(state.settings, patch);
  applyLook();
  fillPanel(null);
  Object.assign(pending, patch);
  clearTimeout(sendTimer);
  const send = async () => {
    const p = pending;
    pending = {};
    const st = await window.ws.setSettings(p);
    if ('openAtLogin' in p || 'hotkey' in p) fillPanel(st);
    return st;
  };
  if (now) return send();
  sendTimer = setTimeout(send, 120);
}

for (const k of Object.keys(RANGES)) {
  $(`#s-${k}`).addEventListener('input', (e) => {
    setSetting({ [k]: Number(e.target.value) });
    if (k === 'tileSize' || k === 'hoverZoom' || k === 'cleanDays') render();
  });
}
for (const k of TOGGLES) $(`#s-${k}`).addEventListener('change', (e) => {
  setSetting({ [k]: e.target.checked }, true);
  if (k === 'desktops') render();
  if (EXTRAS.includes(k)) extraSwitched(k);
});
$('#s-openAtLogin').addEventListener('change', (e) => window.ws.setSettings({ openAtLogin: e.target.checked }));

$('#sortSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  setSetting({ sort: b.dataset.sort }, true);
  if (['float', 'mem'].includes(state.settings.view)) setSetting({ view: 'grid' }, true);
  render();
});
$('#viewSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  setSetting({ view: b.dataset.view }, true);
  scroll.scrollTop = 0;
  if (aside()) state.sel.clear();
  snapReset();
  enterView();
  render();
});

function openSettings(open) {
  settingsEl.hidden = !open;
  document.body.classList.toggle('settings-open', open);
  if (!open) {
    stopListening();
    search.focus();
  }
}
$('#gear').addEventListener('click', () => openSettings(settingsEl.hidden));
$('#settingsClose').addEventListener('click', () => openSettings(false));

// shortcut recorder
const hotkeyBtn = $('#hotkeyBtn');
const hotkeyNote = $('#hotkeyNote');

function stopListening() {
  listening = false;
  hotkeyBtn.classList.remove('listening');
}

hotkeyBtn.addEventListener('click', () => {
  listening = true;
  hotkeyBtn.classList.add('listening');
  hotkeyBtn.textContent = 'Press keys…';
  hotkeyNote.hidden = true;
});

async function captureHotkey(e) {
  e.preventDefault();
  e.stopPropagation();
  if (e.key === 'Escape') {
    stopListening();
    return fillPanel(await window.ws.setSettings({}));
  }
  if (['Control', 'Meta', 'Shift', 'Alt'].includes(e.key)) return;
  let key = '';
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else if (/^F\d{1,2}$/.test(e.code)) key = e.code;
  else if (e.code === 'Space') key = 'Space';
  else if (e.code === 'Backquote') key = '`';
  else if (e.code === 'Tab') key = 'Tab';
  if (!key) return;
  const mods = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Command'].filter(Boolean);
  if (!mods.length && !/^F\d/.test(key)) {
    hotkeyNote.textContent = 'Hold ⌃, ⌘ or ⇧ together with the key.';
    hotkeyNote.hidden = false;
    return;
  }
  stopListening();
  const st = await window.ws.setSettings({ hotkey: [...mods, key].join('+') });
  fillPanel(st);
  hotkeyNote.textContent = st.hotkeyOk
    ? (e.altKey ? 'Saved. Careful: ⌥ click closes a window, so let go of ⌥ before clicking.' : 'Saved.')
    : 'macOS or another app already uses that one. Kept the old shortcut.';
  hotkeyNote.hidden = false;
}

// ---------- keyboard ----------

let typedAt = -1e9;
search.addEventListener('input', () => {
  typedAt = performance.now();
  state.query = search.value.trim();
  deck.pos = deck.target = 0; // the best match goes in front
  render();
});

function setAlt(on) {
  document.body.classList.toggle('alt', on);
}

window.addEventListener('keyup', (e) => {
  if (e.key === 'Alt') setAlt(false);
});
window.addEventListener('blur', () => { setAlt(false); cancelDrag(); });

window.addEventListener('keydown', (e) => {
  if (listening) return captureHotkey(e);
  if (e.key === 'Alt') setAlt(true);
  if (overlay.hidden) return;
  if (!live()) return e.preventDefault();
  if (drag) { // the mouse is busy; the only key that counts is the one to call it off
    if (e.key !== 'Alt') e.preventDefault();
    if (e.key === 'Escape') cancelDrag();
    return;
  }

  if (!prompt.hidden) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closePrompt();
    }
    return;
  }

  if (!settingsEl.hidden) {
    if (e.key === 'Escape') {
      e.preventDefault();
      openSettings(false);
    }
    return;
  }

  const cmd = e.metaKey;
  const hasSel = selectedIds().length > 0;
  const key = e.key.toLowerCase();
  if (extrasKey(e, hasSel)) return;

  if (e.key === 'Escape') {
    e.preventDefault();
    if (hasSel) {
      state.sel.clear();
      paintSelection();
    } else if (search.value) {
      search.value = '';
      state.query = '';
      render();
    } else if (state.filterGroup || state.deskId) {
      state.filterGroup = null;
      state.deskId = null;
      render();
    } else {
      window.ws.hide();
    }
    return;
  }

  if ((e.key === 'Backspace' || e.key === 'Delete') && hasSel && (cmd || !search.value)) {
    e.preventDefault();
    // a key held down, or one press too many after clearing the search, is not a wish to close
    if (e.repeat || (!cmd && performance.now() - typedAt < 700)) return;
    return run('close');
  }

  if (e.key === 'Enter') {
    e.preventDefault();
    if (hasSel) return run('raise');
    if (performance.now() - firstMovedAt < 400) return; // meant for the match that was first until just now
    const deep = state.settings.view === '3d';
    const first = content.querySelector(deep ? '.tile.front' : '.tile');
    if (first && (deep || search.value)) goTo(first.dataset.id);
    return;
  }

  if (cmd && key === 'a') {
    e.preventDefault();
    for (const t of content.querySelectorAll('.tile')) state.sel.add(t.dataset.id);
    return paintSelection();
  }
  if (state.settings.view === '3d' && !search.value && ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key)) {
    e.preventDefault();
    return deckGo(Math.round(deck.target) + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1));
  }
  if (cmd && key === 'i') { e.preventDefault(); return run('invert'); }
  if (cmd && key === ',') { e.preventDefault(); return openSettings(true); }
  if (state.settings.view === 'tabs' && cmd && ['g', 't', 'm'].includes(key)) return e.preventDefault(); // these are for windows
  if (cmd && key === 'g' && hasSel) { e.preventDefault(); return run('group'); }
  if (cmd && key === 't' && hasSel) { e.preventDefault(); return run('arrange'); }
  if (cmd && key === 'm' && hasSel) { e.preventDefault(); return run('minimize'); }

  if (document.activeElement !== search) search.focus();
});

// The screen the pointer is on takes the keyboard.
document.documentElement.addEventListener('mouseenter', () => {
  if (!overlay.hidden) window.ws.focusMe();
});

window.addEventListener('resize', () => {
  if (!overlay.hidden && ['float', '3d'].includes(state.settings.view)) render();
});

// ---------- modes ----------

let enterTimer = 0;

window.ws.onMode((m) => {
  session++;
  retries = 0;
  sawEmpty = false;
  typedAt = -1e9;
  endDrag();
  takeState(m, false);
  if (m.mode === 'setup') {
    overlay.hidden = true;
    setup.hidden = false;
    return;
  }
  setup.hidden = true;
  overlay.hidden = false;
  prompt.hidden = true;
  openSettings(!!m.openSettings);
  state.displayId = m.displayId == null ? null : m.displayId;
  state.display = m.display || null;
  state.sel.clear();
  state.query = '';
  state.filterGroup = null;
  state.deskId = null;
  search.value = '';
  scroll.scrollTop = 0;
  setAlt(false);
  swipeReset();
  deck.pos = 0;
  deck.target = 0;

  // Draw the windows known from last time at once, so nothing waits on the system;
  // the fresh list replaces them a moment later, and only if something changed.
  document.body.classList.remove('shown');
  document.body.classList.add('entering');
  clearTimeout(enterTimer);
  if (state.apps.length) render();
  void document.body.offsetWidth; // settle the start position, then let it move
  document.body.classList.add('shown');
  enterTimer = setTimeout(() => document.body.classList.remove('entering'), 230);

  if (m.main !== false) search.focus();
  extrasOpen();
  // new pictures wait until the opening has finished, so they cannot make it stutter
  refresh().then(() => setTimeout(loadThumbs, state.settings.motion ? 130 : 0));
});

window.ws.onLeave(() => {
  document.body.classList.remove('shown');
  cancelDrag();
  swipeReset();
  extrasLeave();
});

window.ws.onSettings((st) => takeState(st, true));

window.ws.onGroups((groups) => {
  state.groups = groups;
  if (state.filterGroup && !groups.some((g) => g.id === state.filterGroup)) {
    state.filterGroup = null;
    state.sel.clear();
  }
  redraw();
});

$('#grant').addEventListener('click', () => window.ws.grant());
$('#setupQuit').addEventListener('click', () => window.ws.hide());
