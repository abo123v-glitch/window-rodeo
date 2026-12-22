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
// a move is handed to the page with its next frame, a key at once: wait for the frame, or the key comes first
const move = async (x, y, more) => { mouse('mouseMove', x, y, more); await js('return new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(1))))'); await wait(4); };
const click = async (x, y, more = {}) => { mouse('mouseDown', x, y, more); mouse('mouseUp', x, y, more); await wait(30); };
const press = async (k, m = []) => { key('keyDown', k, m); if ((k.length === 1 || k === 'Space') && !m.length) key('char', k === 'Space' ? ' ' : k); key('keyUp', k, m); await wait(25); };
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

const TABS = `ws.answers.tabs={ask:[],refused:[],apps:[{name:'Chrome',pid:9,bundlePath:'',icon:'',windows:[0,1,2].map(i=>({id:JSON.stringify(['com.google.Chrome','7',String(i),'https://a/'+i]),tab:true,title:'tab '+i,url:'https://a/'+i,z:i}))}]}`;
const MEM = `ws.answers.memory={total:36e9,apps:[['A',9e9],['B',5e9],['C',1e9]].map(([name,bytes],i)=>({pid:i+1,name,bytes,bundlePath:'',windows:1}))}`;
const at2 = (i) => js(`const b=content.querySelectorAll('.tile')[${i}].getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2}`);
const dragToZone = async (id, layout, zone) => {
  const a = await at(id);
  await move(a.x, a.y); mouse('mouseDown', a.x, a.y); await move(a.x + 20, a.y + 20, held([])); await wait(260);
  const z = await js(`const b=document.querySelector('.zone[data-layout="${layout}"][data-zone="${zone}"]').getBoundingClientRect();return [b.left+b.width/2,b.top+b.height/2]`);
  await move(...z, held([])); mouse('mouseUp', ...z); await wait(60);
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
  // ---------- the optional extras ----------

  'extras off: nothing new shows, Space types, and the app is asked nothing new': async () => {
    await open();
    const a = await at('1:2'); await move(a.x, a.y);
    await type('al'); await press('Space'); await wait(60);
    return [await js(`return [search.value, peekEl.hidden, content.querySelectorAll('.pin').length, [...document.querySelectorAll('#viewSeg button')].filter(b=>!b.hidden).length, actions.querySelector('[data-act=pin]').hidden, actions.querySelector('[data-act=work]').hidden, $('#unused').hidden, toast.classList.contains('on'), ws.calls.filter(c=>['x','place','sharp','tabsGrant'].includes(c[0])).length]`),
      ['al ', true, 0, 4, true, true, true, false, 0]];
  },
  'extras off: idle days and pins in the data change nothing': async () => {
    await open({}, `ws.data.apps[0].windows[0].idle=9;ws.data.apps[0].windows[0].pinned=true`);
    const a = await at('1:1'); await move(a.x, a.y); await click(a.x, a.y, { modifiers: alt });
    return [[await acts('close'), await js(`return $('#unused').hidden`)], [['1:1'], true]];
  },
  'undo: Command Z asks for the last close back, once': async () => {
    await open({ xUndo: true }, `ws.answers.undo={n:1}`);
    const a = await at('1:2'); await move(a.x, a.y); await click(a.x, a.y, { modifiers: alt });
    await js(`ws.emit('x',{what:'undo',data:{n:1,title:'win 2',fresh:true}})`); await wait(40);
    const said = await js(`return toast.classList.contains('on')&&toast.textContent`);
    await press('z', cmd); await press('z', cmd); await wait(40);
    return [[said, (await calls('x')).filter((c) => c[0] === 'undo').length], ['Closed “win 2”Bring back ⌘Z', 1]];
  },
  'undo: Command Z in a search that has text stays a text undo': async () => {
    await open({ xUndo: true });
    await js(`ws.emit('x',{what:'undo',data:{n:1,title:'a',fresh:true}})`);
    await type('win'); await press('z', cmd);
    return [(await calls('x')).length, 0];
  },
  'undo: a close on the other screen shows no message here': async () => {
    await open({ xUndo: true });
    await js(`closedAt=-1e9;ws.emit('x',{what:'undo',data:{n:2,title:'a',fresh:true}})`);
    return [await js(`return [toast.classList.contains('on'),undoable]`), [false, 2]];
  },
  'workspace: saves the picked windows under the name given': async () => {
    await open({ xWork: true }, `ws.answers.workSave={n:2}`);
    for (const id of ['1:1', '2:12']) { const a = await at(id); await click(a.x, a.y, { modifiers: cmd }); }
    await js(`actions.querySelector('[data-act=work]').click()`);
    const label = await js(`return prompt.querySelector('label').textContent`);
    await js(`groupName.value='Morning';$('#promptForm').requestSubmit()`); await wait(40);
    return [[label, await calls('x'), await calls('groups')], ['Name this workspace', [['workSave', { name: 'Morning', ids: ['1:1', '2:12'] }]], []]];
  },
  'workspace: one click opens it, the cross removes it and can be taken back': async () => {
    await open({ xWork: true }, `ws.works=[{id:'w1',name:'Morning',n:3}]`);
    await js(`document.querySelector('.chip.work').click()`); await wait(20);
    await js(`document.querySelector('.chip.work .x').click()`); await wait(20);
    await js(`toast.querySelector('button').click()`);
    return [await calls('x'), [['workOpen', 'w1'], ['workDrop', 'w1'], ['workBack', null]]];
  },
  'the group box still makes groups after a workspace was saved': async () => {
    await open({ xWork: true });
    const a = await at('1:1'); await click(a.x, a.y, { modifiers: cmd });
    await js(`openPrompt('work');closePrompt();run('group');groupName.value='G';$('#promptForm').requestSubmit()`); await wait(20);
    return [[(await calls('groups')).map((c) => c[0].map((g) => [g.name, g.members])), await calls('x')], [[[['G', ['1:1']]]], []]];
  },
  'clean up: picks what is unused for long enough, never a pinned one': async () => {
    await open({ xClean: true, xPin: true }, `const w=ws.data.apps[0].windows;w[0].idle=3;w[1].idle=2;w[2].idle=8;w[3].idle=9;w[3].pinned=true`);
    await js(`$('#unused').click()`);
    const three = await sel();
    await js(`state.sel.clear();setSetting({cleanDays:8},true);render()`);
    await js(`$('#unused').click()`);
    return [[three.sort(), await sel(), await js(`return document.querySelector('.tile[data-id="1:3"] .sub').textContent`)], [['1:1', '1:3'], ['1:3'], 'Not used for 8 days']];
  },
  'peek: shows while Space is held, gone when let go, nothing typed': async () => {
    await open({ xPeek: true });
    const a = await at('1:2'); await move(a.x, a.y);
    key('keyDown', 'Space'); key('char', ' '); await wait(60);
    for (let i = 0; i < 3; i++) key('keyDown', 'Space', ['isautorepeat']);
    await wait(30);
    const during = await js(`return [peekEl.classList.contains('on'), peek.id, search.value]`);
    key('keyUp', 'Space'); await wait(200);
    return [[during, await js('return peekEl.hidden'), await calls('sharp'), await acts('raise')], [[true, '1:2', ''], true, [[2]], []]];
  },
  'peek: a click goes to the window shown': async () => {
    await open({ xPeek: true });
    const a = await at('2:13'); await move(a.x, a.y);
    key('keyDown', 'Space'); await wait(60);
    await click(W / 2, H / 2);
    key('keyUp', 'Space');
    return [await acts('raise'), ['2:13']];
  },
  'peek: Backspace while looking closes nothing': async () => {
    await open({ xPeek: true });
    const a = await at('1:2'); await move(a.x, a.y); await click(a.x, a.y, { modifiers: cmd });
    key('keyDown', 'Space'); await wait(40); await press('Backspace'); key('keyUp', 'Space'); await wait(30);
    return [await acts('close'), []];
  },
  'peek: Space still works inside a search': async () => {
    await open({ xPeek: true });
    const a = await at('1:2'); await move(a.x, a.y);
    await type('win'); await press('Space'); await type('2');
    return [await js('return [search.value, peekEl.hidden]'), ['win 2', true]];
  },
  'search inside: finds a window by its text, in Arabic too, and says why': async () => {
    await open({ xText: true });
    await js(`ws.emit('x',{what:'texts',data:[[3,'Total due: 4,200 Riyadh'],[12,'مُراجعة الإتفاقية']]})`);
    await type('riyadh'); await wait(30);
    const one = [await shown(), await js(`return document.querySelector('.tile .sub').textContent`)];
    await js(`search.value='اتفاقيه';search.dispatchEvent(new Event('input'))`);
    return [[one, await shown()], [[['1:3'], 'Found in its text'], ['2:12']]];
  },
  'search inside: text that arrives while searching shows up by itself': async () => {
    await open({ xText: true });
    await type('riyadh');
    await js(`ws.emit('x',{what:'texts',data:[[5,'Riyadh office']]})`); await wait(200);
    return [await shown(), ['1:5']];
  },
  'snap: two windows dragged onto the halves are placed there': async () => {
    await open({ xSnap: true });
    for (const [id, zone] of [['1:1', 0], ['2:12', 1]]) await dragToZone(id, 0, zone);
    return [[await calls('place'), await acts('raise'), await sel()], [[[[{ id: '1:1', zone: [0, 0, 0.5, 1] }, { id: '2:12', zone: [0.5, 0, 0.5, 1] }]]], [], []]];
  },
  'snap: while it waits it stays in the footer and covers no window': async () => {
    await open({ xSnap: true, view: 'float' });
    await dragToZone('1:4', 3, 2); await wait(260);
    return [await js(`return snapEl.getBoundingClientRect().top>=scroll.getBoundingClientRect().bottom-1`), true];
  },
  'snap: one window in a quarter waits for Return': async () => {
    await open({ xSnap: true });
    await dragToZone('1:4', 3, 2);
    const before = (await calls('place')).length;
    await press('Enter');
    return [[before, await calls('place'), await js(`return snapEl.classList.contains('on')`)], [0, [[[{ id: '1:4', zone: [0, 0.5, 0.5, 0.5] }]]], false]];
  },
  'snap: picked windows go along and fill the layout': async () => {
    await open({ xSnap: true });
    for (const id of ['1:1', '1:2', '1:3']) { const a = await at(id); await click(a.x, a.y, { modifiers: cmd }); }
    await dragToZone('1:2', 1, 0);
    return [(await calls('place'))[0][0].map((p) => p.id), ['1:2', '1:1', '1:3']];
  },
  'snap: let go beside the layouts, or Escape, and nothing happens': async () => {
    await open({ xSnap: true });
    const a = await at('1:1'), b = await at('1:4');
    await move(a.x, a.y); mouse('mouseDown', a.x, a.y); await move(b.x, b.y, held([])); mouse('mouseUp', b.x, b.y); await wait(40);
    mouse('mouseDown', a.x, a.y); await move(b.x, b.y, held([])); await press('Escape'); mouse('mouseUp', b.x, b.y); await wait(40);
    return [[await calls('place'), await acts('raise'), await acts('close'), await calls('hide'), await js(`return [document.querySelectorAll('.ghost').length, snapEl.classList.contains('on'), document.body.className]`)], [[], [], [], [], [0, false, 'shown']]];
  },
  'snap: the select box still works from an empty spot, and Option drag from a window': async () => {
    await open({ xSnap: true });
    const a = await at('1:1');
    mouse('mouseMove', a.l - 8, a.t - 8); mouse('mouseDown', a.l - 8, a.t - 8); await move(a.x, a.y, held([])); await move(a.x + 5, a.y, held([])); mouse('mouseUp', a.x + 5, a.y); await wait(40);
    const picked = await sel();
    const b = await at('1:3');
    await move(b.x, b.y); mouse('mouseDown', b.x, b.y, { modifiers: alt }); await move(b.x + 20, b.y + 8, held(alt)); await wait(40); mouse('mouseUp', b.x + 20, b.y + 8, { modifiers: alt }); await wait(40);
    return [[picked, await acts('close'), await calls('place')], [['1:1'], ['1:3'], []]];
  },
  'tabs: a click goes to the tab, Option click closes it, windows are left alone': async () => {
    await open({ xTabs: true, view: 'tabs' }, TABS);
    const ids = await shown();
    const b = await at2(1); await move(b.x, b.y); await click(b.x, b.y, { modifiers: alt }); await wait(200);
    const a = await at2(0); await move(a.x, a.y); await wait(220); await click(a.x, a.y);
    return [[ids.length, (await calls('x')).filter((c) => c[0] !== 'tabs'), await calls('act')], [3, [['tabsClose', [ids[1]]], ['tabsGo', [ids[0]]]], []]];
  },
  'tabs: window shortcuts do nothing to tabs, Backspace closes the picked ones': async () => {
    await open({ xTabs: true, view: 'tabs', xPin: true, xWork: true }, TABS);
    await press('a', cmd);
    for (const k of ['g', 't', 'm', 'p']) await press(k, cmd);
    const none = [await calls('arrange'), await calls('act'), await js('return prompt.hidden')];
    await press('Backspace'); await wait(30);
    return [[none, (await calls('x')).filter((c) => c[0] === 'tabsClose').map((c) => c[1].length)], [[[], [], true], [3]]];
  },
  'tabs: a browser that has to be allowed first gets a button': async () => {
    await open({ xTabs: true, view: 'tabs' }, `ws.answers.tabs={apps:[],ask:[{id:'com.x',name:'X'}],refused:['Y']}`);
    await js(`document.querySelector('.ask button').click()`);
    return [[await calls('tabsGrant'), await js(`return document.querySelectorAll('.ask').length`)], [[['com.x']], 2]];
  },
  'tabs: switching the extra off goes back to the grid': async () => {
    await open({ xTabs: true, view: 'tabs' }, TABS);
    await js(`$('#s-xTabs').click()`); await wait(60);
    return [[await js('return state.settings.view'), (await shown()).length], ['grid', 12]];
  },
  'pin: no way of closing closes a pinned window': async () => {
    await open({ xPin: true }, `ws.data.apps[0].windows[1].pinned=true`);
    const a = await at('1:2'); await move(a.x, a.y);
    await click(a.x, a.y, { modifiers: alt });
    await js(`document.querySelector('.tile[data-id="1:2"] .close').click()`);
    win.webContents.sendInputEvent({ type: 'mouseWheel', x: a.x, y: a.y, deltaX: -200, deltaY: 0, hasPreciseScrollingDeltas: true, canScroll: true }); await wait(60);
    await press('a', cmd); await press('Backspace'); await wait(260);
    const closed = await acts('close');
    return [[closed.includes('1:2'), closed.length, await shown()], [false, 11, ['1:2']]];
  },
  'pin: the button pins without opening the window, Command P unpins': async () => {
    await open({ xPin: true });
    const a = await at('1:2'); await move(a.x, a.y); await wait(260);
    const b = await js(`const r=document.querySelector('.tile[data-id="1:2"] .pin').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]`);
    await click(...b); await wait(20);
    await js(`ws.data.apps[0].windows[1].pinned=true;ws.cache=null`);
    await click(a.x, a.y, { modifiers: cmd }); await press('p', cmd);
    return [[(await calls('x')).map((c) => c[1]), await acts('raise')], [[{ ids: ['1:2'], on: true }, { ids: ['1:2'], on: false }], []]];
  },
  'memory: a double click quits one app, once, and the order stays put': async () => {
    await open({ xMem: true, view: 'mem' }, MEM);
    const order = () => js(`return [...document.querySelectorAll('.memrow .name')].map(e=>e.textContent)`);
    const first = await order();
    const b = await js(`const r=document.querySelectorAll('.memrow button')[1].getBoundingClientRect();return [r.left+20,r.top+10]`);
    await move(...b); await click(...b); await click(...b, { clickCount: 2 });
    await js(`ws.answers.memory.apps[2].bytes=99e9`); await wait(1100);
    return [[first, await order(), (await calls('x')).filter((c) => c[0] === 'quit'), (await calls('x')).filter((c) => c[0] === 'front')], [['A', 'B', 'C'], ['A', 'B', 'C'], [['quit', 2]], []]];
  },
  'memory: an app with a pinned window, and Finder, cannot be quit': async () => {
    await open({ xMem: true, view: 'mem' }, `${MEM};ws.answers.memory.apps[0].pinned=true;ws.answers.memory.apps[1].fixed=true`);
    return [await js(`return [...document.querySelectorAll('.memrow button')].map(b=>[b.disabled,b.hidden])`), [[true, false], [false, true], [false, false]]];
  },
  'memory: stops asking when the overlay leaves': async () => {
    await open({ xMem: true, view: 'mem' }, MEM);
    await js(`ws.emit('leave')`); const n = (await calls('x')).length; await wait(2800);
    return [(await calls('x')).length, n];
  },
  // found in review
  'snap: the slot that is lit gets the window, near its edge and with animation off': async () => {
    await open({ xSnap: true, motion: false });
    const drop = async (id, layout, zone, dy) => {
      const a = await at(id);
      await move(a.x, a.y); mouse('mouseDown', a.x, a.y); await move(a.x + 20, a.y + 20, held([])); await wait(200);
      const z = await js(`const b=document.querySelector('.zone[data-layout="${layout}"][data-zone="${zone}"]').getBoundingClientRect();return [b.left+b.width/2,b.top+${dy}]`);
      await move(...z, held([])); mouse('mouseUp', ...z); await wait(60);
    };
    await drop('1:1', 3, 0, 6); await drop('1:3', 3, 3, 6);
    return [await js('return snap.slots'), ['1:1', null, null, '1:3']];
  },
  'snap: a double click on Cancel hits nothing behind it': async () => {
    await open({ xSnap: true });
    for (const id of ['1:1', '1:2', '1:3']) { const a = await at(id); await click(a.x, a.y, { modifiers: cmd }); }
    await dragToZone('1:2', 3, 0); await wait(260);
    const b = await js(`const r=[...snapEl.querySelectorAll('button')].pop().getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]`);
    await move(...b); await click(...b); await wait(60); await click(...b, { clickCount: 2 }); await wait(60);
    return [[await calls('act'), await calls('arrange'), await calls('place'), (await sel()).length], [[], [], [], 3]];
  },
  'workspace: a double click on the cross removes one and opens none': async () => {
    await open({ xWork: true }, `ws.works=[{id:'a',name:'Same',n:1},{id:'b',name:'Same',n:2}];ws.answers.workDrop=(id)=>{ws.works=ws.works.filter(w=>w.id!==id);ws.emit('x',{what:'works',data:ws.works})}`);
    const b = await js(`const r=document.querySelector('.chip.work .x').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]`);
    await move(...b); await click(...b); await wait(60); await click(...b, { clickCount: 2 });
    return [await calls('x'), [['workDrop', 'a']]];
  },
  'memory: an app that has quit keeps its row, so a second click quits nobody else': async () => {
    await open({ xMem: true, view: 'mem' }, MEM);
    const b = await js(`const r=document.querySelectorAll('.memrow button')[0].getBoundingClientRect();return [r.left+20,r.top+10]`);
    await move(...b); await click(...b);
    await js(`ws.answers.memory.apps.shift()`); await wait(1150);
    await click(...b); await wait(30);
    return [[(await calls('x')).filter((c) => c[0] === 'quit'), await js(`return [...document.querySelectorAll('.memrow button')].map(b=>b.textContent)`)], [[['quit', 1]], ['Closed', 'Quit', 'Quit']]];
  },
  'memory: a click beside the open settings only closes them, a drag is not a click, a click goes there': async () => {
    await open({ xMem: true, view: 'mem' }, MEM);
    const r = await js(`const r=document.querySelectorAll('.memrow')[1].getBoundingClientRect();return [r.left+80,r.top+20]`);
    await js('openSettings(true)'); await move(...r); await click(...r);
    const closed = await js('return settingsEl.hidden');
    mouse('mouseDown', ...r); await move(r[0] + 60, r[1], held([])); mouse('mouseUp', r[0] + 60, r[1]); await wait(30);
    const none = (await calls('x')).filter((c) => c[0] === 'front');
    await click(...r);
    return [[closed, none, (await calls('x')).filter((c) => c[0] === 'front')], [true, [], [['front', 2]]]];
  },
  'message: a double click on its button does not reach the window below': async () => {
    await open({ xUndo: true, view: 'grid' }, `ws.many(60);ws.answers.undo={n:1}`);
    await js(`closedAt=performance.now();ws.emit('x',{what:'undo',data:{n:1,title:'a',fresh:true}})`); await wait(260);
    const b = await js(`const r=toast.querySelector('button').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]`);
    await move(...b); await click(...b); await wait(60); await click(...b, { clickCount: 2 }); await wait(30);
    const now = [await acts('raise'), (await calls('x')).filter((c) => c[0] === 'undo').length];
    await wait(420); await move(b[0] + 3, b[1]);
    return [now, [[], 1]];
  },
  'undo: Command Z before the close is confirmed waits for it': async () => {
    await open({ xUndo: true }, `ws.answers.undo={n:1}`);
    await js(`undoable=1`);
    const a = await at('1:2'); await move(a.x, a.y); await click(a.x, a.y, { modifiers: alt }); await press('z', cmd); await wait(40);
    const early = (await calls('x')).length;
    await js(`ws.emit('x',{what:'undo',data:{n:1,title:'win 2',fresh:true}})`); await wait(40);
    return [[early, await calls('x')], [0, [['undo', null]]]];
  },
  'message: nothing old is shown at the next opening, only what failed': async () => {
    await open({ xUndo: true, xWork: true });
    await js(`ws.emit('leave');say('old');ws.emit('mode',ws.mode())`); await wait(700);
    const old = await js(`return toast.classList.contains('on')`);
    await js(`ws.emit('leave');fail('two were lost');ws.emit('mode',ws.mode())`); await wait(700);
    return [[old, await js(`return toast.classList.contains('on')&&toast.textContent`)], [false, 'two were lost']];
  },
  'search inside: a window that just moved under the pointer is not opened': async () => {
    await open({ xText: true });
    await type('riyadh');
    await js(`ws.emit('x',{what:'texts',data:[[12,'Riyadh']]})`); await wait(200);
    const a = await at('2:12'); await move(a.x, a.y);
    await js(`ws.emit('x',{what:'texts',data:[[3,'Riyadh']]});clearTimeout(textsSoon);redraw()`);
    await click(a.x, a.y);
    return [await acts('raise'), []];
  },
  'tabs: two quick closes, and none comes back in between': async () => {
    await open({ xTabs: true, view: 'tabs' }, `${TABS};const all=ws.answers.tabs;let left=all.apps[0].windows;ws.answers.tabs=()=>({...all,apps:[{...all.apps[0],windows:structuredClone(left)}]});ws.answers.tabsClose=async(ids)=>{await new Promise(r=>setTimeout(r,ids[0].includes('a/1')?500:150));left=left.filter(w=>!ids.includes(w.id));return{done:1,kept:0}}`);
    const ids = await shown();
    await js(`closeIds([${JSON.stringify(ids[0])}]);closeIds([${JSON.stringify(ids[1])}])`); await wait(330);
    const between = await shown(); await wait(400);
    return [[between, await shown()], [[ids[2]], [ids[2]]]];
  },
  'workspaces: switched off and on again, the chips are back': async () => {
    await open({ xWork: true }, `ws.works=[{id:'a',name:'A',n:1}]`);
    await js(`$('#s-xWork').click()`); await wait(60);
    const off = await js(`return document.querySelectorAll('.chip.work').length`);
    await js(`$('#s-xWork').click()`); await wait(60);
    return [[off, await js(`return document.querySelectorAll('.chip.work').length`)], [0, 1]];
  },
  'snap: a waiting layout goes away when the other screen changes the view': async () => {
    await open({ xSnap: true });
    await dragToZone('1:4', 3, 2);
    await js(`ws.settings.view='list';ws.emit('settings',{settings:{...ws.settings}})`); await wait(40);
    await press('Enter');
    return [await calls('place'), []];
  },
  'every button of the top row stays on a 1280 screen with everything on': async () => {
    await open(Object.fromEntries(['xUndo', 'xWork', 'xClean', 'xTabs', 'xPin', 'xMem', 'xSnap', 'xText', 'xPeek'].map((k) => [k, true])), `for(const w of ws.data.apps[0].windows){w.idle=9;w.title='same'}`);
    win.setContentSize(1280, 800); await wait(120);
    await js(`thumbs.access=false;state.displayId=1;for(const a of state.apps)for(const w of a.windows)w.displayId=1;render()`); await wait(60);
    const right = await js(`return [$('#gear').getBoundingClientRect().right<=innerWidth-8, $('#dups').hidden, $('#unused').hidden, $('#thumbsOn').hidden]`);
    win.setContentSize(W, H); await js('thumbs.access=true'); await wait(120);
    return [right, [true, false, false, false]];
  },
  'group: a double click on its cross does not reach the workspace that takes its place': async () => {
    await open({ xWork: true }, `ws.works=[{id:'a',name:'Same',n:1}];ws.groups=[]`);
    await js(`state.groups=[{id:'g',name:'Same',color:'#fff',members:['1:1']}];renderChips()`);
    const b = await js(`const r=document.querySelector('.chip .x').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]`);
    await move(...b); await click(...b); await wait(60); await click(...b, { clickCount: 2 });
    return [[await js('return state.groups.length'), await calls('x')], [0, []]];
  },
  'peek: a click waits until Space is let go, or the window would get the spaces': async () => {
    await open({ xPeek: true });
    const a = await at('2:13'); await move(a.x, a.y);
    key('keyDown', 'Space'); await wait(60); await click(W / 2, H / 2);
    for (let i = 0; i < 3; i++) key('keyDown', 'Space', ['isautorepeat']);
    await wait(30);
    const early = await acts('raise'); key('keyUp', 'Space'); await wait(30);
    return [[early, await acts('raise')], [[], ['2:13']]];
  },
  'message: one that comes up under a resting pointer takes no click until it moves': async () => {
    await open({ xUndo: true }, `ws.many(60);ws.answers.undo={n:1}`);
    const b = await js(`say('x','Bring back',()=>{});const r=toast.getBoundingClientRect();hush();return [r.left+r.width/2,r.top+r.height/2]`);
    await wait(460); await move(...b);
    const tell = `closedAt=performance.now();ws.emit('x',{what:'undo',data:{n:1,title:'a',fresh:true}});return 1`;
    await js(tell); await wait(260);
    const through = await js(`return !document.elementFromPoint(${b}).closest('#toast')`);
    await move(b[0] + 12, b[1]);
    return [[through, await js(`return !!document.elementFromPoint(${b}).closest('#toast')`)], [true, true]];
  },
  'message: under a resting pointer, Option click goes on to the window, a plain click presses the button': async () => {
    await open({ xUndo: true }, `ws.many(60);ws.answers.undo={n:1}`);
    const tell = `closedAt=performance.now();ws.emit('x',{what:'undo',data:{n:1,title:'a',fresh:true}})`;
    const b = await js(`${tell};const r=toast.querySelector('button').getBoundingClientRect();hush();return [r.left+r.width/2,r.top+r.height/2]`);
    await wait(460); await move(...b); await js(tell); await wait(260);
    await click(...b, { modifiers: alt }); await wait(40);
    const first = [(await acts('close')).length, (await calls('x')).length];
    await wait(300); await js(tell); await wait(30);
    await click(...b); await wait(40);
    return [[first, (await acts('close')).length, await calls('x'), await acts('raise')], [[1, 0], 1, [['undo', null]], []]];
  },
  'group: a double click on its cross removes only that group': async () => {
    await open({});
    await js(`state.groups=['g','h'].map((id,i)=>({id,name:'Same',color:'#fff',members:['1:'+(i+1)]}));renderChips()`);
    const b = await js(`const r=document.querySelector('.chip .x').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]`);
    await move(...b); await click(...b); await wait(60); await click(...b, { clickCount: 2 });
    return [await js('return state.groups.map(g=>g.id)'), ['h']];
  },
  'memory: nothing is said about an app that did quit, and its row is no longer a way to it': async () => {
    await open({ xMem: true, view: 'mem' }, MEM);
    const b = await js(`const r=document.querySelectorAll('.memrow button')[0].getBoundingClientRect();return [r.left+20,r.top+10]`);
    await move(...b); await click(...b);
    await js(`setSetting({view:'grid'},true);ws.answers.memory.apps.shift();`); await wait(5200);
    const quiet = await js(`return toast.classList.contains('on')`);
    await js(`state.mem={total:1,apps:[{pid:1,name:'A',bytes:1,windows:0,gone:true}]};setSetting({view:'mem'},true);ws.answers.memory.apps=[]`);
    await js(`state.mem={total:1,apps:[{pid:1,name:'A',bytes:1,windows:0,gone:true}]};paintMem()`);
    const r = await js(`const r=document.querySelector('.memrow').getBoundingClientRect();return [r.left+80,r.top+20]`);
    await move(...r); await click(...r);
    return [[quiet, (await calls('x')).filter((c) => c[0] === 'front')], [false, []]];
  },
  'search inside: Enter right after another match came first opens nothing, a moment later it does': async () => {
    await open({ xText: true }, 'texts.clear()');
    await type('riyadh');
    await js(`ws.emit('x',{what:'texts',data:[[3,'Riyadh']]})`); await wait(700);
    const was = await shown();
    await js(`ws.emit('x',{what:'texts',data:[[12,'Riyadh']]});clearTimeout(textsSoon);redrawFound()`);
    await press('Enter');
    const early = await acts('raise'); await wait(420); await press('Enter');
    return [[was, early, await acts('raise')], [['1:3'], [], ['2:12']]];
  },
  'every switch can be turned on and off again without a trace': async () => {
    await open();
    const look = () => js(`return [content.innerHTML.replace(/style="[^"]*"| zoom-set/g,''), chips.innerHTML, document.body.className, $('#viewSeg').innerHTML, actions.innerHTML]`);
    const before = await look();
    await js(`for(const k of EXTRAS)$('#s-'+k).click()`); await wait(80);
    const on = await js(`return EXTRAS.filter(k=>!state.settings[k])`);
    await js(`for(const k of EXTRAS)$('#s-'+k).click()`); await wait(700);
    const after = await look();
    return [[on, before.map((b, i) => (b === after[i] ? 'same' : [b.slice(0, 300), after[i].slice(0, 300)]))], [[], before.map(() => 'same')]];
  },
};

const PARTS = 2; // few enough not to slow the Mac down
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
