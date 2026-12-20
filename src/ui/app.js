/* WindowSweep overlay */

const $ = (s) => document.querySelector(s);
const overlay = $('#overlay');
const setup = $('#setup');
const search = $('#search');
const scroll = $('#scroll');
const content = $('#content');
const lassoEl = $('#lasso');
const chips = $('#chips');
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
  displayId: null, // when set, this overlay shows only that screen's windows
  settings: { sort: 'app', view: 'grid', hoverZoom: 1.7, tileSize: 236, bgOpacity: 0.8, blur: 26, motion: true },
  dups: [],
};

let refreshTimers = [];
let askTimer = 0;

// ---------- data ----------

async function refresh() {
  const data = await window.ws.list();
  if (!data.trusted) return;
  state.apps = data.apps;
  state.groups = data.groups;
  const alive = new Set(allWindows().map((w) => w.id));
  for (const id of [...state.sel]) if (!alive.has(id)) state.sel.delete(id);
  if (state.filterGroup && !state.groups.some((g) => g.id === state.filterGroup)) state.filterGroup = null;
  const sig = signature();
  if (sig === listSig && content.childElementCount) return; // nothing changed: leave the picture alone
  listSig = sig;
  render();
  if (typeof paintThumbs === 'function') paintThumbs();
}

// What the list looked like when it was last drawn.
let listSig = '';
function signature() {
  return JSON.stringify([state.apps.map((a) => [a.name, a.hidden, a.windows.map((w) => [w.id, w.title, w.minimized, w.onScreen])]), state.groups]);
}

function refreshSoon() {
  refreshTimers.forEach(clearTimeout);
  refreshTimers = [setTimeout(refresh, 350), setTimeout(refresh, 1400)];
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
  if (!onMyScreen(w)) return false;
  if (state.filterGroup) {
    const g = state.groups.find((x) => x.id === state.filterGroup);
    if (!g || !g.members.includes(w.id)) return false;
  }
  if (!state.query) return true;
  const hay = `${w.title} ${app.name} ${w.path || ''}`.toLowerCase();
  return state.query.toLowerCase().split(/\s+/).filter(Boolean).every((t) => hay.includes(t));
}

function shortPath(p) {
  return p ? p.replace(/^\/Users\/[^/]+/, '~') : '';
}

/** [{app, w}] that pass the filters, in the chosen order. */
function visibleItems() {
  const items = [];
  for (const app of state.apps) for (const w of app.windows) if (matches(app, w)) items.push({ app, w });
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

function makeTile(app, w, i) {
  const tile = el('div', 'tile');
  tile.dataset.id = w.id;
  tile.dataset.wid = w.wid;
  tile.style.setProperty('--i', String(Math.min(i, 60)));
  const g = groupOf(w.id);

  const thumb = el('div', 'thumb');
  const shot = el('img', 'shot');
  const big = el('img', 'bigicon');
  shot.hidden = true;
  shot.addEventListener('error', () => { shot.hidden = true; big.hidden = false; });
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
  text.append(el('div', 'title', w.title || `${app.name} window`));
  const bits = [];
  if (w.minimized) bits.push('Minimized');
  else if (app.hidden) bits.push('Hidden');
  else if (!w.onScreen) bits.push('Other desktop');
  if (g) bits.push(g.name);
  if (w.path) bits.push(shortPath(w.path));
  if (bits.length) text.append(el('div', 'sub', bits.join(' · ')));
  cap.append(text);
  tile.append(cap);

  const x = el('button', 'close', '×');
  x.title = 'Close this window';
  x.addEventListener('click', (e) => {
    e.stopPropagation();
    closeIds([w.id]);
  });
  tile.append(x);
  return tile;
}

function render() {
  const view = state.settings.view;
  const items = visibleItems();
  content.textContent = '';
  content.className = `view-${view}`;
  scroll.classList.toggle('floating', view === 'float' || view === '3d');
  deck.tiles = [];

  if (!items.length) {
    content.className = '';
    scroll.classList.remove('floating');
    content.append(el('div', 'empty', state.query ? 'No window matches that.' : 'No open windows here.'));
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

  const total = allWindows().length;
  const where = state.displayId == null ? '' : ' on this screen';
  countEl.textContent = items.length === total ? `${total} windows${where}` : `${items.length} of ${total} windows`;

  // duplicates: same app, same title; keep the most recently used one
  const seen = new Map();
  state.dups = [];
  for (const it of [...items].sort((a, b) => a.w.z - b.w.z)) {
    if (!it.w.title) continue;
    const key = `${it.app.pid}|${it.w.title}`;
    if (seen.has(key)) state.dups.push(it.w.id);
    else seen.set(key, true);
  }
  dupsBtn.hidden = !state.dups.length;
  dupsBtn.textContent = state.dups.length === 1 ? 'Pick 1 duplicate' : `Pick ${state.dups.length} duplicates`;

  renderChips();
  paintSelection();
  paintThumbs();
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
    tile.style.setProperty('--zoom', String(Math.max(state.settings.hoverZoom, Math.min(4, (state.settings.hoverZoom * 230) / b.w))));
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
  const tick = () => {
    const diff = deck.target - deck.pos;
    if (Math.abs(diff) < 0.002) {
      deck.pos = deck.target;
      layoutDeck();
      return;
    }
    deck.pos += diff * 0.2;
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
  for (const g of state.groups) {
    const mine = g.members.filter((id) => allWindows().some((w) => w.id === id));
    if (!mine.length) continue;
    const chip = el('div', 'chip' + (state.filterGroup === g.id ? ' active' : ''));
    const dot = el('span', 'dot');
    dot.style.background = g.color;
    chip.append(dot, el('span', '', g.name), el('span', 'n', String(mine.length)));
    const x = el('button', 'x', '×');
    x.title = 'Remove this group (windows stay open)';
    x.addEventListener('click', (e) => {
      e.stopPropagation();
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
        state.sel = new Set(mine);
      }
      render();
    });
    chips.append(chip);
  }
}

function paintSelection() {
  for (const t of content.querySelectorAll('.tile')) t.classList.toggle('sel', state.sel.has(t.dataset.id));
  const n = state.sel.size;
  hint.hidden = n > 0;
  actions.hidden = n === 0;
  selcount.textContent = n === 1 ? '1 window' : `${n} windows`;
}

/** Selected ids in the order they appear on screen. */
function selectedIds() {
  const visible = [...content.querySelectorAll('.tile')].map((t) => t.dataset.id).filter((id) => state.sel.has(id));
  const rest = [...state.sel].filter((id) => !visible.includes(id));
  return [...visible, ...rest];
}

// ---------- window pictures ----------

const thumbs = { dir: '', stamp: 0, have: new Set(), access: true, busy: false };

function paintThumbs() {
  $('#thumbsOn').hidden = thumbs.access;
  if (!thumbs.dir) return;
  for (const t of content.querySelectorAll('.tile')) {
    if (!thumbs.have.has(Number(t.dataset.wid))) continue;
    const shot = t.querySelector('.shot');
    const src = `file://${encodeURI(thumbs.dir)}/${t.dataset.wid}.jpg?t=${thumbs.stamp}`;
    if (shot.dataset.src === src) continue;
    shot.dataset.src = src;
    shot.src = src;
    shot.hidden = false;
    t.querySelector('.bigicon').hidden = true;
  }
}

async function loadThumbs() {
  if (thumbs.busy) return;
  thumbs.busy = true;
  try {
    const r = await window.ws.thumbs(allWindows().map((w) => w.wid));
    thumbs.access = r.access;
    thumbs.dir = r.dir;
    thumbs.have = new Set(r.done);
    thumbs.stamp = Date.now();
  } finally {
    thumbs.busy = false;
  }
  paintThumbs();
}

$('#thumbsOn').addEventListener('click', () => window.ws.grantScreen());

// ---------- actions ----------

async function closeIds(ids) {
  if (!ids.length) return;
  for (const t of content.querySelectorAll('.tile')) if (ids.includes(t.dataset.id)) t.classList.add('going');
  ids.forEach((id) => state.sel.delete(id));
  paintSelection();
  const sent = window.ws.act('close', ids);
  setTimeout(() => {
    const gone = new Set(ids);
    for (const a of state.apps) a.windows = a.windows.filter((w) => !gone.has(w.id));
    state.apps = state.apps.filter((a) => a.windows.length);
    render();
    listSig = signature();
    paintThumbs();
  }, 120);
  await sent;
  refreshSoon();
  // A window that is still there is asking something (save changes?).
  // Step aside and bring it forward so the question can be answered.
  clearTimeout(askTimer);
  askTimer = setTimeout(async () => {
    await refresh();
    const alive = new Set(allWindows().map((w) => w.id));
    const waiting = ids.filter((id) => alive.has(id));
    if (waiting.length && document.body.classList.contains('shown')) window.ws.act('raise', waiting);
  }, 1800);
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
  if (act === 'group') return openPrompt();
  if (act === 'raise') return window.ws.act('raise', ids);
  if (act === 'arrange') return window.ws.arrange(ids);
  if (act === 'minimize') {
    await window.ws.act('minimize', ids);
    state.sel.clear();
    refreshSoon();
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

function openPrompt() {
  prompt.hidden = false;
  groupName.value = `Group ${state.groups.length + 1}`;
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
  const name = groupName.value.trim() || `Group ${state.groups.length + 1}`;
  if (ids.length) {
    // a window lives in one group at a time
    state.groups = state.groups
      .map((g) => ({ ...g, members: g.members.filter((id) => !ids.includes(id)) }))
      .filter((g) => g.members.length);
    const used = new Set(state.groups.map((g) => g.color));
    const color = COLORS.find((c) => !used.has(c)) || COLORS[state.groups.length % COLORS.length];
    state.groups.push({ id: `g${Date.now()}`, name, color, members: ids });
    window.ws.saveGroups(state.groups);
    state.sel.clear();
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
  if (e.button !== 0 || e.target.closest('button')) return;
  e.preventDefault(); // keep the search box focused
  drag = {
    start: contentPoint(e),
    last: e,
    moved: false,
    tile: e.target.closest('.tile'),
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
  state.sel = next;
  paintSelection();
}

function autoScroll() {
  if (!drag || !drag.moved) return;
  const r = scroll.getBoundingClientRect();
  const y = drag.last.clientY;
  const edge = 50;
  let dy = 0;
  if (y < r.top + edge) dy = -Math.ceil((r.top + edge - y) / 4);
  else if (y > r.bottom - edge) dy = Math.ceil((y - (r.bottom - edge)) / 4);
  if (dy) {
    scroll.scrollTop += dy;
    updateLasso();
  }
  drag.raf = requestAnimationFrame(autoScroll);
}

window.addEventListener('mousemove', (e) => {
  if (!drag) return;
  drag.last = e;
  if (!drag.moved) {
    const p = contentPoint(e);
    if (Math.hypot(p.x - drag.start.x, p.y - drag.start.y) < 5) return;
    if (state.settings.view === '3d') return; // the deck has no lasso
    drag.moved = true;
    document.body.classList.add('dragging'); // tiles stop zooming, so their boxes are true
    drag.rects = tileRects();
    lassoEl.hidden = false;
    drag.raf = requestAnimationFrame(autoScroll);
  }
  updateLasso();
});

window.addEventListener('mouseup', (e) => {
  if (!drag) return;
  const d = drag;
  drag = null;
  cancelAnimationFrame(d.raf);
  lassoEl.hidden = true;
  document.body.classList.remove('dragging');
  if (d.moved) {
    // Option held while dragging: close everything the lasso touched.
    if (d.alt || e.altKey) {
      const swept = [...state.sel].filter((id) => !d.base.has(id));
      state.sel = new Set(d.base);
      closeIds(swept);
    }
    return;
  }
  if (!d.tile) return;
  const id = d.tile.dataset.id;
  if (d.alt || e.altKey) return closeIds([id]);
  if (state.settings.view === '3d' && !d.tile.classList.contains('front')) return deckGo(Number(d.tile.dataset.idx));
  if (d.pick || e.metaKey || e.ctrlKey || e.shiftKey) {
    if (state.sel.has(id)) state.sel.delete(id);
    else state.sel.add(id);
    return paintSelection();
  }
  window.ws.act('raise', [id]); // a plain click goes straight to that window
});

// Hover zoom grows away from the nearest edge, so a big tile stays on screen.
content.addEventListener('mouseover', (e) => {
  const t = e.target.closest('.tile');
  if (!t || state.settings.view === '3d' || t.matches('.zoom-set:hover')) return;
  for (const o of content.querySelectorAll('.zoom-set')) o.classList.remove('zoom-set');
  unpinch(t);
  const r = scroll.getBoundingClientRect(), b = t.getBoundingClientRect();
  const ox = clamp((b.left + b.width / 2 - r.left) / r.width);
  const oy = clamp((b.top + b.height / 2 - r.top) / r.height);
  t.style.transformOrigin = `${(ox * 100).toFixed(1)}% ${(oy * 100).toFixed(1)}%`;
  t.classList.add('zoom-set');
});

// Trackpad: pinch on the window under the pointer and it grows with the fingers, like zooming into a photo.
function baseZoom(t) {
  return Number(t.dataset.zoom) || Number(getComputedStyle(t).getPropertyValue('--zoom')) || 1;
}

function unpinch(keep) {
  for (const o of content.querySelectorAll('.pinched')) {
    if (o === keep) continue;
    o.classList.remove('pinched');
    if (o.dataset.zoom0 === '') o.style.removeProperty('--zoom');
    else o.style.setProperty('--zoom', o.dataset.zoom0);
    delete o.dataset.zoom;
  }
}

function pinch(e) {
  const t = e.target.closest('.tile');
  if (!t || state.settings.view === '3d' || drag) return;
  if (!t.classList.contains('pinched')) {
    t.dataset.zoom0 = t.style.getPropertyValue('--zoom');
    // start from the size the window is shown at right now
    t.dataset.zoom = String(t.getBoundingClientRect().width / t.offsetWidth || baseZoom(t));
    t.classList.add('pinched');
  }
  const r = scroll.getBoundingClientRect();
  const most = Math.max(1.2, Math.min((r.width * 0.96) / t.offsetWidth, (window.innerHeight * 0.94) / t.offsetHeight));
  const z = clamp(baseZoom(t) * Math.exp(-e.deltaY * 0.012), 1, most);
  t.dataset.zoom = String(z);
  t.style.setProperty('--zoom', z.toFixed(4));
}

// the pointer left the window: it goes back to its usual size
content.addEventListener('mouseout', (e) => {
  const t = e.target.closest('.tile.pinched');
  if (t && !(e.relatedTarget && t.contains(e.relatedTarget))) unpinch();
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
};
const TOGGLES = ['motion', 'gesture', 'allScreens'];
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
  $('#sortSeg').style.opacity = s.view === 'float' ? '0.45' : '';
  hintSwipe.hidden = s.view === '3d';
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
  state.settings = { ...before, ...st.settings };
  applyLook();
  fillPanel(st);
  const s = state.settings;
  if (rerender && (before.sort !== s.sort || before.view !== s.view || before.tileSize !== s.tileSize || before.hoverZoom !== s.hoverZoom)) render();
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
    if (k === 'tileSize' || k === 'hoverZoom') render();
  });
}
for (const k of TOGGLES) $(`#s-${k}`).addEventListener('change', (e) => setSetting({ [k]: e.target.checked }, true));
$('#s-openAtLogin').addEventListener('change', (e) => window.ws.setSettings({ openAtLogin: e.target.checked }));

$('#sortSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  setSetting({ sort: b.dataset.sort }, true);
  if (state.settings.view === 'float') setSetting({ view: 'grid' }, true);
  render();
});
$('#viewSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  setSetting({ view: b.dataset.view }, true);
  scroll.scrollTop = 0;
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

search.addEventListener('input', () => {
  state.query = search.value.trim();
  render();
});

function setAlt(on) {
  document.body.classList.toggle('alt', on);
}

window.addEventListener('keyup', (e) => {
  if (e.key === 'Alt') setAlt(false);
});
window.addEventListener('blur', () => setAlt(false));

window.addEventListener('keydown', (e) => {
  if (listening) return captureHotkey(e);
  if (e.key === 'Alt') setAlt(true);
  if (overlay.hidden) return;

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
  const hasSel = state.sel.size > 0;
  const key = e.key.toLowerCase();

  if (e.key === 'Escape') {
    e.preventDefault();
    if (hasSel) {
      state.sel.clear();
      paintSelection();
    } else if (search.value) {
      search.value = '';
      state.query = '';
      render();
    } else if (state.filterGroup) {
      state.filterGroup = null;
      render();
    } else {
      window.ws.hide();
    }
    return;
  }

  if ((e.key === 'Backspace' || e.key === 'Delete') && hasSel && (cmd || !search.value)) {
    e.preventDefault();
    return run('close');
  }

  if (e.key === 'Enter') {
    e.preventDefault();
    if (hasSel) return run('raise');
    const first = content.querySelector('.tile');
    if (first && search.value) window.ws.act('raise', [first.dataset.id]);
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
  state.sel.clear();
  state.query = '';
  state.filterGroup = null;
  search.value = '';
  scroll.scrollTop = 0;
  setAlt(false);
  swipeReset();
  deck.pos = 0;
  deck.target = 0;

  // Draw the windows known from last time at once, so nothing waits on the system;
  // the fresh list replaces them a moment later, and only if something changed.
  content.textContent = '';
  document.body.classList.remove('shown');
  document.body.classList.add('entering');
  clearTimeout(enterTimer);
  listSig = '';
  if (state.apps.length) {
    listSig = signature();
    render();
    paintThumbs();
  }
  requestAnimationFrame(() => document.body.classList.add('shown'));
  enterTimer = setTimeout(() => document.body.classList.remove('entering'), 330);

  if (m.main !== false) search.focus();
  refresh().then(() => loadThumbs());
});

window.ws.onLeave(() => {
  document.body.classList.remove('shown');
});

window.ws.onSettings((st) => takeState(st, true));

window.ws.onGroups((groups) => {
  state.groups = groups;
  render();
});

$('#grant').addEventListener('click', () => window.ws.grant());
$('#setupQuit').addEventListener('click', () => window.ws.hide());
