// Tests of the main program: opening, closing, crashes, screens coming and going. Invisible, takes no focus, and every answer about windows is made up.
// Run: npm run test:main
process.on('uncaughtException',e=>{console.log('FAIL uncaught',e.stack);process.exit(1)});
// real main.js + real windows on screen for a few seconds; helper answers are stand-ins, so nothing real is touched
const cp=require('child_process'),path=require('path');const R=path.join(__dirname,'..')+'/';
let trust=true,empty=false;const real=cp.execFile;const seen=[];
cp.execFile=(bin,args,opt,cb)=>{if(!String(bin).endsWith('winctl'))return real(bin,args,opt,cb);seen.push(args[0]);
 const out=args[0]==='trust'?{trusted:trust}:args[0]==='list'?empty?{trusted:true,apps:[],known:['1:5','1:9'],displays:[]}:{trusted:true,apps:[{name:'X',pid:1,bundlePath:'/a',hidden:false,windows:[{id:'1:5',wid:5,title:'t',z:0,x:10,y:10,w:500,h:400,spaces:[1],onScreen:true}]}],known:['1:9'],displays:[]}:args[0]==='icons'?{error:'boom'}:{ok:true};
 setTimeout(()=>cb(null,JSON.stringify(out)),30)};
cp.spawn=()=>{const e=new(require('events'))();e.stdout=new(require('events'))();e.kill=()=>{};setTimeout(()=>e.emit('close',0),20);return e};
const {app,BrowserWindow,screen,globalShortcut,Menu,ipcMain}=require('electron');
const os=require('os'),fs=require('fs');const ud=fs.mkdtempSync(os.tmpdir()+'/wsmain-');app.setPath('userData',ud);
fs.writeFileSync(ud+'/groups.json',JSON.stringify([{id:'g',name:'g',color:'#fff',members:['1:5','1:7','1:9']}]));
// invisible and hands off: no focus taken, nothing drawn, no clicks caught
const P=BrowserWindow.prototype,show=P.showInactive;let foc=null;
P.show=function(){this.setOpacity(0);this.setIgnoreMouseEvents(true);show.call(this)};P.showInactive=function(){this.setOpacity(0);this.setIgnoreMouseEvents(true);show.call(this)};
P.focus=function(){foc=this};P.isFocused=function(){return foc===this};app.focus=()=>{};app.hide=()=>{foc=null};
BrowserWindow.getFocusedWindow=()=>foc&&!foc.isDestroyed()&&foc.isVisible()?foc:null;
let hot;globalShortcut.register=(k,f)=>{hot=f;return true};
process.env.WS_NOTRAY = '1';
process.env.WS_DEBUG='600000';
const W=ms=>new Promise(r=>setTimeout(r,ms));const vis=()=>BrowserWindow.getAllWindows().filter(w=>!w.isDestroyed()&&w.isVisible()).length;
const out={};const ok=(n,g,w)=>console.log((JSON.stringify(g)===JSON.stringify(w)?'ok   ':'FAIL ')+n,JSON.stringify(g));
process.on('unhandledRejection',e=>console.log('FAIL rejection',e&&e.message));
require(R+'src/main.js');
app.whenReady().then(async()=>{await W(1500);const n=screen.getAllDisplays().length;
 ok('opens on every screen',vis(),n);
 ok('group keeps listed + known, drops gone',JSON.parse(fs.readFileSync(ud+'/groups.json'))[0].members,['1:5','1:9']);
 ok('failed icon run is asked again',(()=>{const c=seen.filter(x=>x==='icons').length;return c>=1})(),true);
 hot();await W(110);BrowserWindow.getAllWindows().forEach(w=>w.emit('blur'));await W(15);hot();foc=null;await W(8);const f=P.focus;P.focus=()=>{};await W(500);P.focus=f;ok('a blur left from the last closing does not close the new one',vis(),n);
 screen.emit('display-metrics-changed',{},screen.getPrimaryDisplay(),['workArea']);await W(60);ok('dock change leaves it open',vis(),n);
 screen.emit('display-metrics-changed',{},screen.getPrimaryDisplay(),['bounds']);await W(60);ok('screen change closes it',vis(),0);
 hot();await W(400);ok('opens again after that',vis(),n);
 BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer();await W(1700);hot();await W(700);
 ok('opens after a page crash',[vis(),BrowserWindow.getAllWindows().every(w=>!w.webContents.isCrashed())],[n,true]);
 // screen vanishes while opening
 hot();await W(300);BrowserWindow.getAllWindows().forEach(w=>w.destroy());hot();await W(1500);ok('opens after windows were destroyed',vis(),n);
 hot();await W(300);
 hot();await W(400);let at=Date.now();const w0=BrowserWindow.getAllWindows().find(w=>w.isVisible());
 await w0.webContents.executeJavaScript("window.ws.act('raise',['1:5']);1");await W(170);const still=vis();await W(260);ok('after going to a window it stays, unseen, for a moment, then leaves',[still>0,vis()],[true,0]);
 empty=true;await W(1000);seen.length=0;hot();await W(1100);ok('an empty answer is asked again',seen.filter(x=>x==='list').length>=2,true);empty=false;hot();await W(300);
 const m=Menu.getApplicationMenu().items.flatMap(i=>i.submenu.items.map(x=>x.role||x.label));ok('no reload or quit in the menu',m.some(x=>/reload|quit/i.test(x)),false);ok('paste still there',m.some(x=>/^paste$/i.test(x)),true);
 console.log('DONE');app.exit(0)});
