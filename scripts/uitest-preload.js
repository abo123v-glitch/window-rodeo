// Stand-in for the app during `npm test`: made-up windows, and a record of everything asked for.
const on = {};
const listen = (ch) => (fn) => { on[ch] = fn; };
const BASE = { sort: 'app', view: 'grid', hoverZoom: 1.7, tileSize: 236, bgOpacity: 0.8, blur: 0, motion: true, desktops: true, gesture: true, allScreens: true, cleanDays: 3, xUndo: false, xWork: false, xGroups: false, xClean: false, xPeek: false, xText: false, xSnap: false, xTabs: false, xPin: false, xMem: false };
const bounds = { x: 0, y: 0, width: 1500, height: 950 };
const make = (pid, wid, title, z, spaces = [1]) => ({
  id: `${pid}:${wid}`, wid, title, path: '', minimized: false, onScreen: spaces[0] === 1, z, spaces,
  x: (wid * 137) % 700, y: (wid * 83) % 400, w: 600 + ((wid * 31) % 300), h: 420 + ((wid * 17) % 160),
});

const ws = {
  calls: [],
  reset(settings) {
    ws.calls = [];
    ws.stubborn = false; // true or a list of ids: windows that ignore being closed
    ws.hideOnRaise = false;
    ws.slow = 0; // how long windows take to really close or minimize
    ws.cache = null;
    ws.answers = {}; // what the extras get back from the app
    ws.works = [];
    ws.gone = new Set();
    ws.settings = { ...BASE, ...settings };
    ws.data = {
      trusted: true,
      groups: [],
      desktops: [
        { id: 1, displayId: 0, bounds, current: true, full: false, name: 'Desktop 1' },
        { id: 9, displayId: 0, bounds, current: false, full: true, name: '' },
        { id: 2, displayId: 0, bounds, current: false, full: false, name: 'Desktop 2' },
      ],
      apps: [
        { name: 'Pages', pid: 1, bundlePath: '', hidden: false, icon: '', windows: Array.from({ length: 8 }, (_, i) => make(1, i + 1, `win ${i + 1}`, i, i === 6 ? [2] : [1])) },
        { name: 'Notes', pid: 2, bundlePath: '', hidden: false, icon: '', windows: [make(2, 11, 'Alpha notes', 11, [9]), make(2, 12, 'beta', 12), make(2, 13, 'gamma', 13), make(2, 14, 'delta', 14)] },
      ],
    };
  },
  many(n) { ws.data.apps[0].windows = Array.from({ length: n }, (_, i) => make(1, i + 1, `win ${i + 1}`, i)); },
  mode: () => ({ mode: 'overlay', settings: { ...ws.settings }, works: ws.works, hotkey: '⌃⌘W', openAtLogin: false, screens: 1, canBlur: true, displayId: null, display: bounds, main: true }),
  emit: (ch, payload) => on[ch] && on[ch](payload),
  // like the app: an answer is used again for 0.9 s, unless something was done to a window
  list: async () => {
    ws.calls.push(['list']);
    if (!ws.cache || Date.now() - ws.cache.at > 900) {
      const d = structuredClone(ws.data);
      for (const a of d.apps) a.windows = a.windows.filter((w) => !ws.gone.has(w.id));
      d.apps = d.apps.filter((a) => a.windows.length);
      ws.cache = { at: Date.now(), d };
    }
    return structuredClone(ws.cache.d);
  },
  act: async (cmd, ids) => {
    ws.calls.push(['act', cmd, [...ids]]);
    ws.cache = null;
    setTimeout(() => {
      if (cmd === 'close') for (const id of ids) if (ws.stubborn !== true && !(ws.stubborn || []).includes(id)) ws.gone.add(id);
      if (cmd === 'minimize') for (const a of ws.data.apps) for (const w of a.windows) if (ids.includes(w.id)) w.minimized = true;
    }, ws.slow);
    if (cmd === 'raise' && ws.hideOnRaise) ws.emit('leave');
    await new Promise((r) => setTimeout(r, 60));
    ws.cache = null;
    return { ok: true };
  },
  place: async (items) => { ws.calls.push(['place', items]); },
  x: async (what, arg) => { ws.calls.push(['x', what, arg]); const a = ws.answers[what]; return structuredClone((await (typeof a === 'function' ? a(arg) : a)) || {}); },
  tabsGrant: async (id) => { ws.calls.push(['tabsGrant', id]); },
  arrange: async (ids) => { ws.calls.push(['arrange', ids]); },
  saveGroups: async (g) => { ws.calls.push(['groups', g]); ws.data.groups = g; },
  hide: async () => { ws.calls.push(['hide']); },
  focusMe: async () => {},
  thumbs: async () => ({ access: true, dir: '' }),
  sharp: async (wid) => { ws.calls.push(['sharp', wid]); },
  grantScreen: async () => {},
  grant: async () => {},
  setSettings: async (p) => {
    const mine = ws.settings;
    Object.assign(mine, p);
    const st = { settings: { ...ws.settings }, works: ws.settings.xWork ? ws.works : [], hotkey: '⌃⌘W', hotkeyOk: true, canBlur: true };
    await new Promise((r) => setTimeout(r, 5));
    if (ws.settings === mine) ws.emit('settings', structuredClone(st)); // not into the next test
    return st;
  },
  onMode: listen('mode'), onLeave: listen('leave'), onSettings: listen('settings'), onGroups: listen('groups'), onThumbs: listen('thumbs'), onX: listen('x'),
};
ws.reset({});
window.ws = ws;
