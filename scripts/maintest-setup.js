// Tests of the main program: the permission box. Invisible, takes no focus, and every answer about windows is made up.
// Run: npm run test:main
process.on('uncaughtException',e=>{console.log('FAIL uncaught',e.stack);process.exit(1)});
// real main.js + real windows on screen for a few seconds; helper answers are stand-ins, so nothing real is touched
const cp=require('child_process'),path=require('path');const R=path.join(__dirname,'..')+'/';
let trust=false;const real=cp.execFile;const seen=[];
cp.execFile=(bin,args,opt,cb)=>{if(!String(bin).endsWith('winctl'))return real(bin,args,opt,cb);seen.push(args[0]);
 const out=args[0]==='trust'?{trusted:trust}:args[0]==='list'?{trusted:true,apps:[{name:'X',pid:1,bundlePath:'/a',hidden:false,windows:[{id:'1:5',wid:5,title:'t',z:0,x:10,y:10,w:500,h:400,spaces:[1],onScreen:true}]}],known:['1:9'],displays:[]}:args[0]==='icons'?{error:'boom'}:{ok:true};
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
app.whenReady().then(async()=>{await W(1300);const n=screen.getAllDisplays().length;
 const box=()=>BrowserWindow.getAllWindows().filter(w=>w.isVisible()&&w.getBounds().width===520).length;
 ok('permission box opens',box(),1);hot();await W(200);ok('hotkey keeps the box, one of it',box(),1);
 BrowserWindow.getAllWindows().find(w=>w.isVisible()).destroy();screen.emit('display-removed',{},{});await W(900);ok('box comes back after its screen is gone',box(),1);
 BrowserWindow.getAllWindows().find(w=>w.isVisible()).destroy();trust=true;await W(2300);ok('never stuck: opens once allowed',[box(),vis()>=1],[0,true]);
 console.log('DONE');app.exit(0)});
