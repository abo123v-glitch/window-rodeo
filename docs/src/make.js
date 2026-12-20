// Builds the README pictures. Run with Electron, never ships in the app.
//   electron docs/src/make.js prep <demoDir>        made-up window list + their pictures + icon PNG
//   electron docs/src/make.js compose <raw.png> <out.jpg>   put an overlay capture on the wallpaper
const { app, BrowserWindow, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const here = __dirname;
const docs = path.join(here, '..');
const [cmd, a1, a2] = process.argv.slice(2);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// app, bundle path, windows as [title, kind, dark?]
const APPS = [
  ['Finder', '/System/Library/CoreServices/Finder.app', [
    ['Projects', 'files'], ['Brand kit', 'icons'], ['Invoices 2026', 'files'], ['Downloads', 'files'],
    ['Renders', 'icons', 1], ['Fonts', 'files', 1], ['Screenshots', 'icons'], ['Archive', 'files'],
  ]],
  ['Safari', '/Applications/Safari.app', [
    ['Quarterly numbers', 'dash'], ['Sprint board', 'board'], ['Kiln & Co ceramics', 'shop'],
    ['Launch plan', 'slides'], ['Tide pool field notes', 'doc'], ['Revenue by region', 'dash', 1],
  ]],
  ['Notes', '/System/Applications/Notes.app', [['Packing list', 'notes'], ['Meeting notes', 'notes'], ['Ideas', 'notes']]],
  ['Preview', '/System/Applications/Preview.app', [['moodboard-01.png', 'image'], ['moodboard-02.png', 'image'], ['site-plan.pdf', 'doc']]],
  ['Terminal', '/System/Applications/Utilities/Terminal.app', [['build — zsh', 'term'], ['server — node', 'term']]],
  ['Mail', '/System/Applications/Mail.app', [['Inbox', 'mail'], ['Venue options', 'mail', 1]]],
  ['TextEdit', '/System/Applications/TextEdit.app', [['draft.txt', 'doc'], ['app.js', 'code']]],
  ['Calendar', '/System/Applications/Calendar.app', [['December', 'cal']]],
  ['Messages', '/System/Applications/Messages.app', [['Studio chat', 'chat']]],
  ['Music', '/System/Applications/Music.app', [['Low Tide Radio', 'player']]],
  ['Photos', '/System/Applications/Photos.app', [['Library', 'photos']]],
  ['Maps', '/System/Applications/Maps.app', [['Pine Ridge loop', 'map']]],
];

function demoList() {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  let wid = 400, z = 0;
  const kinds = {};
  const apps = APPS.map(([name, bundlePath, wins], ai) => ({
    name, pid: 900 + ai, bundlePath, hidden: false,
    windows: wins.map(([title, kind, dark]) => {
      const w = Math.round(820 + rnd() * 460), h = Math.round(w * (0.56 + rnd() * 0.16));
      wid += 1 + Math.floor(rnd() * 9);
      kinds[wid] = { kind, dark: !!dark, title, w, h };
      return {
        id: `${900 + ai}:${wid}`, wid, title, minimized: false, onScreen: rnd() > 0.25, z: z++,
        x: Math.round(rnd() * 900), y: Math.round(40 + rnd() * 500), w, h, path: '',
      };
    }),
  }));
  const id = (app, i) => apps.find((x) => x.name === app).windows[i].id;
  const groups = [
    { id: 'g1', name: 'Client work', color: '#4fb0ff', members: [id('Safari', 0), id('Safari', 1), id('Finder', 1), id('Preview', 0), id('Mail', 1)] },
    { id: 'g2', name: 'Launch', color: '#ff8a4f', members: [id('Safari', 3), id('Notes', 1), id('Calendar', 0), id('Terminal', 0)] },
    { id: 'g3', name: 'Personal', color: '#7bd88f', members: [id('Music', 0), id('Maps', 0), id('Notes', 0)] },
  ];
  return { apps, groups, kinds };
}

async function shoot(url, w, h, opts = {}) {
  const win = new BrowserWindow({ show: false, width: w, height: h, useContentSize: true, frame: false, transparent: !!opts.transparent, backgroundColor: opts.transparent ? '#00000000' : '#ffffff', enableLargerThanScreen: true });
  await win.loadURL(url);
  await wait(opts.wait || 350);
  const img = await win.webContents.capturePage();
  win.destroy();
  return img;
}

async function prep(dir) {
  const thumbs = path.join(dir, 'thumbs');
  fs.mkdirSync(thumbs, { recursive: true });
  const { apps, groups, kinds } = demoList();
  fs.writeFileSync(path.join(dir, 'demo.json'), JSON.stringify({ apps, groups }, null, 1));
  const mock = pathToFileURL(path.join(here, 'mock.html')).href;
  for (const [wid, k] of Object.entries(kinds)) {
    const url = `${mock}?v=${k.kind}&t=${encodeURIComponent(k.title)}${k.dark ? '&d=1' : ''}`;
    const img = await shoot(url, k.w, k.h);
    fs.writeFileSync(path.join(thumbs, `${wid}.jpg`), img.resize({ width: 1200, quality: 'best' }).toJPEG(86));
  }
  const svg = pathToFileURL(path.join(here, 'icon.svg')).href;
  const page = pathToFileURL(path.join(dir, 'icon.html')).href;
  fs.writeFileSync(path.join(dir, 'icon.html'), `<body style="margin:0;background:transparent"><img src="${svg}" style="width:512px;height:512px;display:block">`);
  const icon = await shoot(page, 512, 512, { transparent: true });
  fs.writeFileSync(path.join(docs, 'icon.png'), icon.resize({ width: 512, quality: 'best' }).toPNG());
  console.log('prep ok', Object.keys(kinds).length, 'windows');
}

async function compose(raw, out) {
  const wall = pathToFileURL(path.join(here, 'art', 'wallpaper.jpg')).href;
  const shot = pathToFileURL(path.resolve(raw)).href;
  const size = nativeImage.createFromPath(path.resolve(raw)).getSize();
  const W = 1500, cardW = 1380, cardH = Math.round(cardW * size.height / size.width), H = cardH + 120;
  const html = `<body style="margin:0;width:${W}px;height:${H}px;overflow:hidden;background:url('${wall}') center/cover;display:grid;place-items:center">
    <div style="position:relative;width:${cardW}px;height:${cardH}px;border-radius:20px;overflow:hidden;box-shadow:0 30px 80px #0009,0 0 0 1px #ffffff2e">
      <div style="position:absolute;inset:-60px;background:url('${wall}') center/cover;filter:blur(26px) saturate(1.1)"></div>
      <img src="${shot}" style="position:absolute;inset:0;width:100%;height:100%">
    </div></body>`;
  const tmp = path.join(app.getPath('temp'), `ws-compose-${process.pid}.html`);
  fs.writeFileSync(tmp, html);
  const img = await shoot(pathToFileURL(tmp).href, W, H, { wait: 900 });
  fs.unlinkSync(tmp);
  fs.writeFileSync(path.resolve(out), img.resize({ width: 2000, quality: 'best' }).toJPEG(84));
  console.log('composed', out, img.getSize());
}

app.on('window-all-closed', () => {}); // windows come and go; quit only at the end
app.whenReady().then(async () => {
  if (app.dock) app.dock.hide();
  try {
    if (cmd === 'prep') await prep(path.resolve(a1));
    else if (cmd === 'compose') await compose(a1, a2);
    else console.log('usage: make.js prep <dir> | compose <raw.png> <out.jpg>');
  } catch (e) {
    console.error('FAILED', e);
    process.exitCode = 1;
  }
  app.quit();
});
