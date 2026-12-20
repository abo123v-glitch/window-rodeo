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

const COLORS = ['#4fb0ff', '#ff8a4f', '#7bd88f', '#c58bff', '#ff6f91', '#4fd6c8'];

const state = {
  apps: [],
  groups: [],
  sel: new Set(),
  query: '',
  filterGroup: null,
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
  render();
}

function refreshSoon() {
  refreshTimers.forEach(clearTimeout);
  refreshTimers = [setTimeout(refresh, 350), setTimeout(refresh, 1400)];
}

function allWindows() {
  return state.apps.flatMap((a) => a.windows);
}

function groupOf(id) {
  return state.groups.find((g) => g.members.includes(id));
}

function matches(app, w) {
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

// ---------- render ----------

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function render() {
  content.textContent = '';
  let shown = 0;
  const apps = [...state.apps].sort((a, b) => b.windows.length - a.windows.length || a.name.localeCompare(b.name));

  for (const app of apps) {
    const wins = app.windows.filter((w) => matches(app, w));
    if (!wins.length) continue;
    shown += wins.length;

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
    for (const w of wins) {
      const tile = el('div', 'tile');
      tile.dataset.id = w.id;
      tile.dataset.wid = w.wid;
      const g = groupOf(w.id);

      const thumb = el('div', 'thumb');
      const shot = el('img', 'shot');
      shot.hidden = true;
      shot.addEventListener('error', () => { shot.hidden = true; big.hidden = false; });
      const big = el('img', 'bigicon');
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
      tile.addEventListener('dblclick', (e) => {
        if (e.target.closest('button') || e.altKey) return;
        window.ws.act('raise', [w.id]);
      });
      grid.append(tile);
    }
    section.append(grid);
    content.append(section);
  }

  if (!shown) {
    content.append(el('div', 'empty', state.query ? 'No window matches that.' : 'No open windows.'));
  }

  const total = allWindows().length;
  countEl.textContent = shown === total ? `${total} windows` : `${shown} of ${total} windows`;
  renderChips();
  paintSelection();
  paintThumbs();
}

function renderChips() {
  chips.textContent = '';
  for (const g of state.groups) {
    const chip = el('div', 'chip' + (state.filterGroup === g.id ? ' active' : ''));
    const dot = el('span', 'dot');
    dot.style.background = g.color;
    chip.append(dot, el('span', '', g.name), el('span', 'n', String(g.members.length)));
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
        state.sel = new Set(g.members);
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
  await window.ws.act('close', ids);
  refreshSoon();
  // A window that is still there is asking something (save changes?).
  // Step aside and bring it forward so the question can be answered.
  clearTimeout(askTimer);
  askTimer = setTimeout(async () => {
    await refresh();
    const alive = new Set(allWindows().map((w) => w.id));
    const waiting = ids.filter((id) => alive.has(id));
    if (waiting.length && !overlay.hidden) window.ws.act('raise', waiting);
  }, 1800);
}

async function run(act) {
  const ids = selectedIds();
  if (act === 'clear') {
    state.sel.clear();
    paintSelection();
    return;
  }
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
  const tile = e.target.closest('.tile');
  drag = {
    start: contentPoint(e),
    last: e,
    moved: false,
    tile,
    alt: e.altKey,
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
    drag.moved = true;
    drag.rects = tileRects();
    lassoEl.hidden = false;
    document.body.classList.add('dragging');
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
  if (state.sel.has(id)) state.sel.delete(id);
  else state.sel.add(id);
  paintSelection();
});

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
  if (e.key === 'Alt') setAlt(true);
  if (overlay.hidden) return;

  if (!prompt.hidden) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closePrompt();
    }
    return;
  }

  const cmd = e.metaKey;
  const hasSel = state.sel.size > 0;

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

  if (cmd && e.key.toLowerCase() === 'a') {
    e.preventDefault();
    for (const t of content.querySelectorAll('.tile')) state.sel.add(t.dataset.id);
    return paintSelection();
  }
  if (cmd && e.key.toLowerCase() === 'g' && hasSel) {
    e.preventDefault();
    return run('group');
  }
  if (cmd && e.key.toLowerCase() === 't' && hasSel) {
    e.preventDefault();
    return run('arrange');
  }
  if (cmd && e.key.toLowerCase() === 'm' && hasSel) {
    e.preventDefault();
    return run('minimize');
  }

  if (document.activeElement !== search) search.focus();
});

// ---------- modes ----------

window.ws.onMode(({ mode, hotkey }) => {
  $('#hk').textContent = hotkey || 'The ▦ in the menu bar';
  $('#hk2').textContent = hotkey || 'the ▦ in the menu bar';
  if (mode === 'setup') {
    overlay.hidden = true;
    setup.hidden = false;
    return;
  }
  setup.hidden = true;
  overlay.hidden = false;
  prompt.hidden = true;
  state.sel.clear();
  state.query = '';
  state.filterGroup = null;
  search.value = '';
  scroll.scrollTop = 0;
  setAlt(false);
  search.focus();
  refresh().then(loadThumbs);
});

$('#grant').addEventListener('click', () => window.ws.grant());
$('#setupQuit').addEventListener('click', () => window.ws.hide());
