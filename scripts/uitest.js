// Tests of the overlay page with made-up windows. Nothing real is listed, closed or moved:
// the page talks to the stand-in in scripts/uitest-preload.js instead of the app.
// Run: npm test            (one test: npm test -- <part of its name>)
const { app, BrowserWindow } = require('electron');
const path = require('path');
const { spawn } = require('child_process');

const W = 1500, H = 950;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.setPath('userData', path.join(app.getPath('temp'), `ws-uitest-${process.pid}`));
if (app.dock) app.dock.hide();

let win;
const js = (code) => win.webContents.executeJavaScript(`(async()=>{${code}})()`);
const mouse = (type, x, y, more = {}) => win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1, ...more });
const key = (type, keyCode, modifiers = []) => win.webContents.sendInputEvent({ type, keyCode, modifiers });
const move = async (x, y, more) => { mouse('mouseMove', x, y, more); await wait(20); };
const click = async (x, y, more = {}) => { mouse('mouseDown', x, y, more); mouse('mouseUp', x, y, more); await wait(30); };
const press = async (k, m = []) => { key('keyDown', k, m); if (k.length === 1 && !m.length) key('char', k); key('keyUp', k, m); await wait(25); };
const type = async (t) => { for (const c of t) await press(c); };
const alt = ['alt'], cmd = ['meta'];
const held = (m) => ({ modifiers: [...m, 'leftButtonDown'] });

const calls = (name) => js(`return ws.calls.filter(c=>c[0]===${JSON.stringify(name)}).map(c=>c.slice(1))`);
const acts = async (what) => (await calls('act')).filter((c) => c[0] === what).flatMap((c) => c[1]);
// where a tile sits when nothing is zoomed
const at = (id) => js(`const t=document.querySelector('.tile[data-id="${id}"]');if(!t)return null;let x=t.offsetLeft,y=t.offsetTop,p=t.offsetParent;while(p){x+=p.offsetLeft-p.scrollLeft;y+=p.offsetTop-p.scrollTop;p=p.offsetParent}return {l:x,t:y,w:t.offsetWidth,h:t.offsetHeight,x:x+t.offsetWidth/2,y:y+t.offsetHeight/2}`);
const shown = () => js(`return [...content.querySelectorAll('.tile')].filter(t=>t.style.display!=='none').map(t=>t.dataset.id)`);
const sel = () => js('return [...state.sel]');
const deskAt = (i) => js(`const b=document.querySelectorAll('.desk')[${i}].getBoundingClientRect();return [b.left+b.width/2,b.top+30]`);
const clickDesk = async (i, more) => { const [x, y] = await deskAt(i); await move(x, y); await click(x, y, more); };
const open = async (settings = {}, data = '') => {
  mouse('mouseMove', 2, 2);
  // each test starts clean: no window still on its way out from the one before
  await js(`closing.clear();clearTimeout(closeCheck);closesOut=0;ws.reset(${JSON.stringify(settings)});${data};ws.emit('mode',ws.mode())`);
  await wait(330);
};

const tests = {
  'plain click opens that window': async () => {
    await open();
    const a = await at('1:2');
    await move(a.x, a.y); await click(a.x, a.y);
    return [await acts('raise'), ['1:2']];
  },
  'command click picks, command click again drops': async () => {
    await open();
    for (const id of ['1:1', '1:3', '1:1']) { const a = await at(id); await move(a.x, a.y); await click(a.x, a.y, { modifiers: cmd }); }
    return [await sel(), ['1:3']];
  },
  'holding backspace in the search box never closes anything': async () => {
    await open();
    for (const id of ['1:1', '1:2']) { const a = await at(id); await click(a.x, a.y, { modifiers: cmd }); }
    await type('win');
    for (let i = 0; i < 8; i++) key('keyDown', 'Backspace', i ? ['isautorepeat'] : []);
    key('keyUp', 'Backspace'); await wait(60);
    return [await acts('close'), []];
  },
  'a fresh backspace still closes the picked windows': async () => {
    await open();
    const a = await at('1:1'); await click(a.x, a.y, { modifiers: cmd });
    await press('Backspace');
    return [await acts('close'), ['1:1']];
  },
  ...Object.fromEntries(['grid', 'float'].map((view) => [`option drag closes only what the box touched (${view})`, async () => {
    await open({ view, hoverZoom: 2.4 });
    const ids = await shown();
    // hover until the tile has grown, then drag a small box over a different, far away tile
    const first = await at(ids[0]), boxes = [];
    for (const id of ids) boxes.push([id, await at(id)]);
    await move(first.x, first.y); await wait(320);
    const grown = await js(`const b=document.querySelector('.tile[data-id="${ids[0]}"]').getBoundingClientRect();return {l:b.left,t:b.top,r:b.right,b:b.bottom}`);
    // start on the grown part, outside the tile's own place
    const sx = grown.r - 4, sy = first.y;
    const ex = Math.min(sx + 260, W - 5), ey = sy + 14;
    mouse('mouseMove', sx, sy); await wait(20);
    mouse('mouseDown', sx, sy, { modifiers: alt });
    for (let i = 1; i <= 6; i++) { mouse('mouseMove', sx + ((ex - sx) * i) / 6, sy + ((ey - sy) * i) / 6, held(alt)); await wait(20); }
    mouse('mouseUp', ex, ey, { modifiers: alt }); await wait(40);
    const want = boxes.filter(([, b]) => b.l < ex && b.l + b.w > sx && b.t < ey && b.t + b.h > sy).map(([id]) => id);
    return [(await acts('close')).sort(), want.sort()];
  }])),
  'Enter opens the match, not something picked before': async () => {
    await open();
    const a = await at('1:1'); await click(a.x, a.y, { modifiers: cmd });
    await type('beta'); await press('Enter');
    return [await acts('raise'), ['2:12']];
  },
  'Enter opens what was picked from the matches': async () => {
    await open();
    await type('win');
    const a = await at('1:3'); await click(a.x, a.y, { modifiers: cmd });
    await press('Enter');
    return [await acts('raise'), ['1:3']];
  },
  'a picked window that a search hides is left alone, and is still picked after': async () => {
    await open();
    const a = await at('1:1'); await click(a.x, a.y, { modifiers: cmd });
    await type('beta'); await press('Backspace', cmd);
    const during = await acts('close');
    await press('Escape');
    return [[during, await js('return selectedIds()')], [[], ['1:1']]];
  },
  'closing several windows one after the other in one spot still works': async () => {
    await open();
    const a = await at('1:2');
    await move(a.x, a.y);
    for (let i = 0; i < 3; i++) { await click(a.x, a.y, { modifiers: alt }); await wait(330); }
    return [await acts('close'), ['1:2', '1:3', '1:4']];
  },
  'a group picks only the members in view': async () => {
    await open({}, `ws.data.groups=[{id:'g',name:'G',color:'#fff',members:['1:1','1:2','2:12']}]`);
    await type('beta');
    await js(`document.querySelector('.chip').click()`);
    await press('Backspace', cmd);
    return [await acts('close'), ['2:12']];
  },
  'a group removed on the other screen lets go of its filter': async () => {
    await open({}, `ws.data.groups=[{id:'g',name:'G',color:'#fff',members:['1:1','1:2']}]`);
    await js(`document.querySelector('.chip').click();ws.data.groups=[];ws.emit('groups',[])`);
    return [[await js('return state.filterGroup'), (await shown()).length, await sel()], [null, 12, []]];
  },
  'double option click closes one window': async () => {
    await open();
    const a = await at('1:2');
    await move(a.x, a.y);
    await click(a.x, a.y, { modifiers: alt }); await wait(140);
    await click(a.x, a.y, { modifiers: alt, clickCount: 2 });
    return [await acts('close'), ['1:2']];
  },
  'double click on the x closes one window': async () => {
    await open({ view: 'list' });
    const a = await at('1:2'), x = a.l + a.w - 16;
    await move(x, a.y); await wait(260);
    await click(x, a.y); await wait(140);
    await click(x, a.y, { clickCount: 2 });
    return [await acts('close'), ['1:2']];
  },
  'Escape calls off an option drag': async () => {
    await open();
    const a = await at('1:1'), b = await at('1:3');
    mouse('mouseMove', a.l - 8, a.y); mouse('mouseDown', a.l - 8, a.y, { modifiers: alt });
    for (let i = 1; i <= 5; i++) { mouse('mouseMove', a.l - 8 + ((b.x - a.l) * i) / 5, a.y + i, held(alt)); await wait(20); }
    await press('Escape');
    mouse('mouseMove', b.x + 5, b.y, held(alt)); mouse('mouseUp', b.x + 5, b.y, { modifiers: alt }); await wait(40);
    return [[await acts('close'), await sel(), (await calls('hide')).length], [[], [], 0]];
  },
  '3D: pressing, moving away and letting go does nothing': async () => {
    await open({ view: '3d' });
    const c = await js(`const b=document.querySelector('.tile.front').getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2}`);
    await move(c.x, c.y);
    mouse('mouseDown', c.x, c.y, { modifiers: alt });
    for (let i = 1; i <= 5; i++) { mouse('mouseMove', c.x + i * 30, c.y, held(alt)); await wait(15); }
    mouse('mouseUp', c.x + 150, c.y, { modifiers: alt }); await wait(40);
    return [(await calls('act')).length, 0];
  },
  '3D: Enter opens the window in front': async () => {
    await open({ view: '3d' });
    await press('Right'); await press('Right'); await press('Right'); await wait(500);
    await type('win'); await wait(500);
    const front = await js(`return document.querySelector('.tile.front').dataset.id`);
    await press('Enter');
    return [await acts('raise'), [front]];
  },
  'two quick closes that both ask to save are both brought forward': async () => {
    await open({}, `ws.stubborn=true;ws.hideOnRaise=true`);
    await js(`closeIds(['1:1'])`); await wait(400);
    await js(`closeIds(['1:2'])`); await wait(2300);
    return [(await acts('raise')).sort(), ['1:1', '1:2']];
  },
  'a closed window stays gone, one that refuses comes back': async () => {
    await open({}, `ws.stubborn=['1:2']`);
    await js(`closeIds(['1:1','1:2'])`); await wait(200);
    const soon = (await shown()).length;
    await wait(1900);
    return [[soon, (await shown()).length], [10, 11]];
  },
  'nothing reacts while the overlay is closing': async () => {
    await open();
    const a = await at('1:2');
    await move(a.x, a.y);
    await js(`ws.emit('leave')`);
    await click(a.x, a.y, { modifiers: alt });
    await js(`const t=document.querySelector('.tile');for(let i=0;i<6;i++)t.dispatchEvent(new WheelEvent('wheel',{deltaX:60,deltaY:0,bubbles:true,cancelable:true}))`);
    await js(`state.sel.add('1:1')`); await press('Backspace');
    return [(await calls('act')).length, 0];
  },
  'files with the same name in different folders are not duplicates': async () => {
    await open({}, `const w=ws.data.apps[0].windows;w[0].title=w[1].title=w[2].title='invoice.pdf';w[0].path='/a/invoice.pdf';w[1].path='/b/invoice.pdf';w[2].path='/a/invoice.pdf'`);
    return [await js('return state.dups'), ['1:3']];
  },
  'a desktop is reached through a window that lives only there': async () => {
    await open({}, `const w=ws.data.apps[0].windows;w[0].spaces=[1,2];w[0].z=0;w[6].z=30;w[4].spaces=[2]`);
    await clickDesk(2);
    return [await acts('raise'), ['1:5']];
  },
  'command click on a desktop shows only its windows': async () => {
    await open();
    await clickDesk(2, { modifiers: cmd });
    return [[await shown(), await acts('raise')], [['1:7'], []]];
  },
  'a click on a desktop counts while pictures are coming in': async () => {
    await open();
    const [x, y] = await deskAt(2);
    mouse('mouseMove', x, y); mouse('mouseDown', x, y); await wait(20);
    await js(`ws.emit('thumbs',{dir:'/nowhere',pics:[[7,true]]})`); await wait(80);
    mouse('mouseUp', x, y); await wait(40);
    return [await acts('raise'), ['1:7']];
  },
  'windows that close slowly do not come back when reopened at once': async () => {
    await open({}, 'ws.slow=500');
    await js(`closeIds(['1:1','1:2'])`); await wait(120);
    await js(`ws.emit('leave')`); await wait(60);
    await js(`ws.emit('mode',ws.mode())`); await wait(2100);
    return [[(await shown()).length, await acts('raise')], [10, []]];
  },
  'minimizing lets go of the window and labels it, also when the app is slow': async () => {
    await open({}, 'ws.slow=700');
    const a = await at('1:1'); await click(a.x, a.y, { modifiers: cmd });
    await press('m', cmd); await wait(200);
    const bar = await js('return [actions.hidden, document.querySelectorAll(".tile.sel").length]');
    await wait(1700);
    return [[bar, await js(`return document.querySelector('.tile[data-id="1:1"] .sub')?.textContent`)], [[true, 0], 'Minimized']];
  },
  'giving a filtered group a new name does not empty the screen': async () => {
    await open({}, `ws.data.groups=[{id:'g',name:'G',color:'#fff',members:['1:1','1:2']}]`);
    await js(`document.querySelector('.chip').click()`);
    await press('g', cmd); await type('new'); await js(`$('#promptForm').requestSubmit()`);
    return [[(await shown()).length, await js('return state.groups.map(g=>[g.name,g.members])')], [12, [['new', ['1:1', '1:2']]]]];
  },
  'a zoomed window stays whole when the page scrolls, and a sideways swipe does not close it': async () => {
    await open({}, 'ws.many(60)');
    const a = await at('1:9');
    await move(a.x, a.y); await wait(260);
    const wheel = (o) => js(`for(let i=0;i<14;i++)document.querySelector('.tile[data-id="1:9"]').dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,...${JSON.stringify(o)}}))`);
    await wheel({ deltaY: -40, ctrlKey: true }); await wait(260);
    await js('scroll.scrollTop+=120'); await wait(80);
    const over = await js(`const b=document.querySelector('.tile[data-id="1:9"]').getBoundingClientRect(),m=scroll.getBoundingClientRect();return Math.round(Math.max(0,m.left-b.left,m.top-b.top,b.right-m.right,b.bottom-m.bottom))`);
    await wheel({ deltaX: 40, deltaY: 0 });
    return [[over, await acts('close')], [0, []]];
  },
  'beside the open settings panel nothing can be closed': async () => {
    await open();
    await js('openSettings(true)');
    const a = await at('1:2');
    await move(a.x, a.y); await wait(260);
    await click(a.l + a.w - 16, a.t + 16);
    return [[await acts('close'), await acts('raise'), await js('return settingsEl.hidden')], [[], [], true]];
  },
  'full-screen desktops are named after their window': async () => {
    await open();
    return [await js(`return [...desks.querySelectorAll('.dn')].map(d=>d.textContent)`), ['Desktop 1', 'Alpha notes', 'Desktop 2']];
  },
  ...Object.fromEntries([['grid', 40], ['float', 40], ['float', 11], ['grid', 11]].map(([view, n]) => [`a window zoomed all the way is never cut off (${view}, ${n + 4} windows)`, async () => {
    await open(n === 11 ? { view, tileSize: 356, hoverZoom: 1.65 } : { view }, `ws.many(${n})`);
    const bad = [];
    const ids = await shown();
    for (let i = 0; i < ids.length; i += n === 11 ? 2 : 7) {
      await js(`document.querySelector('.tile[data-id="${ids[i]}"]').scrollIntoView({block:'nearest'})`); await wait(30);
      const a = await at(ids[i]);
      await move(a.x, a.y); await wait(280);
      for (let k = 0; k < 14; k++) await js(`document.querySelector('.tile[data-id="${ids[i]}"]').dispatchEvent(new WheelEvent('wheel',{deltaY:-40,ctrlKey:true,bubbles:true,cancelable:true}))`);
      await wait(260);
      const r = await js(`const t=document.querySelector('.tile[data-id="${ids[i]}"]'),b=t.getBoundingClientRect(),m=scroll.getBoundingClientRect();
        const c=getComputedStyle(scroll).overflowY==='visible'?{left:0,top:0,right:innerWidth,bottom:innerHeight}:m;
        const x=t.querySelector('.close').getBoundingClientRect().width;
        return {over:Math.round(Math.max(c.left-b.left,c.top-b.top,b.right-c.right,b.bottom-c.bottom)),grew:b.width/t.offsetWidth,x}`);
      if (r.over > 0 || r.grew < 1.5 || r.x > 40) bad.push([ids[i], r]);
      await move(2, 2); await wait(200);
    }
    return [bad, []];
  }])),
  'a hovered window is never cut off': async () => {
    const bad = [];
    for (const view of ['grid', 'float']) {
      await open({ view, hoverZoom: 2.2 }, `ws.many(40)`);
      const ids = await shown();
      for (let i = 0; i < ids.length; i += 6) {
        const a = await at(ids[i]);
        if (a.y > H - 140) continue;
        await move(a.x, a.y); await wait(300);
        const o = await js(`const b=document.querySelector('.tile[data-id="${ids[i]}"]').getBoundingClientRect(),m=scroll.getBoundingClientRect();return Math.round(Math.max(m.left-b.left,m.top-b.top,b.right-m.right,b.bottom-m.bottom))`);
        if (o > 1) bad.push([view, ids[i], o]);
      }
    }
    return [bad, []];
  },
  'text on the backdrop stays readable over a white screen': async () => {
    await open({ bgOpacity: 0.2 });
    return [await js(`
      const lum=(c)=>{const f=(v)=>{v/=255;return v<=0.03928?v/12.92:((v+0.055)/1.055)**2.4};return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2])};
      const rgb=(s)=>{const m=s.match(/[\\d.]+/g).map(Number);return m.length<4?[...m,1]:m};
      const out=[];
      for(const q of ['#count','.desk .dn','.desk .n','#hint','#hint b','.apphead .name','.apphead .n']){
        const e=document.querySelector(q);if(!e)continue;
        // stack every background behind the text over plain white
        let bg=[255,255,255];const layers=[];
        for(let p=e;p;p=p.parentElement){const b=rgb(getComputedStyle(p).backgroundColor);if(b[3])layers.unshift(b)}
        layers.unshift([30,29,27,state.settings.bgOpacity]);
        for(const l of layers)bg=bg.map((v,i)=>v*(1-l[3])+l[i]*l[3]);
        let op=1;for(let p=e;p;p=p.parentElement)op*=Number(getComputedStyle(p).opacity);
        const fg=rgb(getComputedStyle(e).color).slice(0,3).map((v,i)=>v*op+bg[i]*(1-op));
        const a=lum(fg)+0.05,b=lum(bg)+0.05,k=Math.max(a,b)/Math.min(a,b);
        if(k<4.5)out.push(q+' '+k.toFixed(1));
      }
      return out`), []];
  },
};

const PARTS = 3;
const args = process.argv.slice(2).filter((a) => a !== __filename && !a.endsWith('uitest.js'));
const part = Number((args.find((a) => a.startsWith('--part=')) || '').slice(7)) || 0;
const only = args.filter((a) => !a.startsWith('-')).join(' ');

/** The whole list, split over a few copies of this script that run at the same time. */
async function runAll() {
  const codes = await Promise.all(Array.from({ length: PARTS }, (_, i) => new Promise((done) => {
    let out = '';
    const p = spawn(process.execPath, [__filename, `--part=${i + 1}`]);
    p.stdout.on('data', (d) => { out += d; });
    p.on('close', (code) => { process.stdout.write(out); done(code); });
  })));
  app.exit(codes.every((c) => c === 0) ? 0 : 1); // a part that was killed has no code: not a success
}

app.whenReady().then(async () => {
  if (!part && !only) return runAll();
  win = new BrowserWindow({
    show: false, width: W, height: H, frame: false,
    webPreferences: { preload: path.join(__dirname, 'uitest-preload.js'), contextIsolation: false, sandbox: false, backgroundThrottling: false, offscreen: true },
  });
  const errors = [];
  win.webContents.on('console-message', (e) => { if (e.level === 'error') errors.push(e.message); });
  await win.loadFile(path.join(process.env.WS_UI || path.join(__dirname, '..', 'src', 'ui'), 'index.html'));
  win.webContents.focus();
  let failed = 0, ran = 0;
  for (const [i, [name, fn]] of Object.entries(tests).entries()) {
    if (only ? !name.includes(only) : i % PARTS !== part - 1) continue;
    ran++;
    let got, want;
    try { [got, want] = await fn(); } catch (e) { got = String(e); want = 'no error'; }
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) failed++;
    console.log(ok ? 'ok   ' : 'FAIL ', name, ok ? '' : `\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`);
  }
  if (errors.length) { failed++; console.log('FAIL  errors on the page:', [...new Set(errors)].slice(0, 5)); }
  console.log(`${ran - Math.min(failed, ran)} of ${ran} passed`);
  app.exit(failed || !ran ? 1 : 0);
});
