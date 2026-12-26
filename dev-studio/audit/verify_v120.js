// Headless v1.2.0: плавающий HUD, верхний манёвр-виджет (без наложений), темы, альбомная ориентация.
const { spawn } = require('child_process');
const fs = require('fs');
const PORT = 9347;
const APP = 'file:///C:/Endurolog/assets/index.html';
const CH = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe','C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find(p=>fs.existsSync(p));
if (!CH) { console.error('no chrome'); process.exit(2); }
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const prof = 'C:\\Endurolog\\dev-studio\\audit\\_chrome_profile9';
try { fs.rmSync(prof,{recursive:true,force:true}); } catch {}
const proc = spawn(CH, ['--headless=new','--disable-gpu','--no-sandbox','--remote-allow-origins=*','--use-angle=swiftshader','--enable-unsafe-swiftshader','--hide-scrollbars','--remote-debugging-port='+PORT,'--user-data-dir='+prof,'about:blank'], { stdio:'ignore' });
let ws; const P=new Map(); let id=0;
function send(m,p={}){return new Promise((res,rej)=>{const i=++id;P.set(i,{res,rej});ws.send(JSON.stringify({id:i,method:m,params:p}))})}
function at(u){return new Promise((res,rej)=>{const s=new WebSocket(u);s.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&P.has(m.id)){const q=P.get(m.id);P.delete(m.id);m.error?q.rej(new Error(JSON.stringify(m.error))):q.res(m.result)}};s.onerror=rej;s.onopen=()=>res(s)})}
async function ev(x){const r=await send('Runtime.evaluate',{expression:x,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error('JS:'+JSON.stringify(r.exceptionDetails).slice(0,300));return r.result&&r.result.value}

const STUB = `(function(){
  window.AndroidBridge=new Proxy({},{get:function(t,p){return function(){switch(p){
    case 'getMotorcycles':return JSON.stringify([{id:1,model:'KTM',hours:5,km:100,engine_type:'4T'}]);
    case 'getServiceIntervals':return '[]';
    case 'getWaypoints':return '[]';
    case 'getMaintenance':return '[]';
    case 'getTracks':return '[]';
    case 'getSetup':return 'null';
    case 'getConsumables':return '[]';
    case 'getAppInfo':return JSON.stringify({version:'1.2.0-beta',today:'2026-12-25'});
    case 'getTrackState':return '{}';
    default:return '';
  }}};}});
})();`;

const NAVCHECK = `(function(){
  var hud=document.getElementById('navHud');
  var arc=document.getElementById('navSpeedoArc');
  var start=document.getElementById('navBtnStart');
  var close=document.getElementById('btnNavClose');
  var dist=document.getElementById('navDistance');
  var distLabel=document.getElementById('navDistLabel');
  return {
    hudVisible: hud && !hud.classList.contains('hidden'),
    hudClass: hud?hud.className:null,
    hasSpeedoArc: !!arc,
    startVisible: start && start.offsetParent!==null,
    closeExists: !!close,
    distExists: !!dist, distLabel: distLabel?distLabel.textContent:null,
    noHandle: !document.querySelector('.nav-hud-handle') && !document.getElementById('navHudCompact'),
    speedoBox: (function(){var s=document.querySelector('.nav-speedo');var r=s?s.getBoundingClientRect():null;return r?{w:Math.round(r.width),h:Math.round(r.height)}:null;})()
  };
})()`;
const MANEUVER = `(function(){
  var mw=document.getElementById('navManeuver'); if(!mw) return {error:'no widget'};
  mw.classList.remove('hidden');
  var r=mw.getBoundingClientRect();
  var tl=document.querySelector('.maplibregl-ctrl-top-left'); var tr=document.querySelector('.maplibregl-ctrl-top-right');
  var tlr=tl?tl.getBoundingClientRect():{right:0}; var trr=tr?tr.getBoundingClientRect():{left:99999};
  var res={ left:Math.round(r.left), right:Math.round(r.right), top:Math.round(r.top),
    ctrlLeftRight: Math.round(tlr.right), ctrlRightLeft: Math.round(trr.left),
    noOverlapLeft: r.left >= tlr.right - 1, noOverlapRight: r.right <= trr.left + 1, vh: window.innerHeight };
  return res;
})()`;
const THEME_BG = `(function(){return (function(){var c=document.querySelector('.nav-dist-card');return c?getComputedStyle(c).backgroundColor:null;})()})()`;
const LAND = `(function(){var h=document.getElementById('navHud');return {flexDir:h?getComputedStyle(h).flexDirection:null, bottom:h?getComputedStyle(h).bottom:null};})()`;

(async () => {
  let t=null; for(let i=0;i<40&&!t;i++){ await sleep(400); try{ const l=await(await fetch('http://127.0.0.1:'+PORT+'/json/list')).json(); t=l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl);}catch{} }
  if(!t){ proc.kill(); process.exit(2); }
  ws=await at(t.webSocketDebuggerUrl); await send('Page.enable'); await send('Runtime.enable');
  await send('Page.addScriptToEvaluateOnNewDocument',{source:STUB});
  const R={};
  for (const [name,dim] of Object.entries({portrait:{w:412,h:915}, landscape:{w:915,h:412}})) {
    await send('Emulation.setDeviceMetricsOverride',{width:dim.w,height:dim.h,deviceScaleFactor:2,mobile:dim.w<dim.h});
    await send('Page.navigate',{url:APP}); await sleep(2400);
    await ev(`window.__errs=[];['error','unhandledrejection'].forEach(t=>addEventListener(t,e=>window.__errs.push(String((e&&e.message)||(e&&e.reason)||e))));`);
    await ev(`document.querySelector('.nav-btn[data-screen="tracks"]').click()`); await sleep(900);
    await ev(`document.getElementById('btnNavMode').click()`); await sleep(700);
    const nav = await ev(NAVCHECK);
    const maneuver = await ev(MANEUVER);
    // theme backgrounds
    await ev(`document.documentElement.setAttribute('data-theme','tactical')`); await sleep(120);
    const bgTactical = await ev(THEME_BG);
    await ev(`document.documentElement.setAttribute('data-theme','enduro-orange')`); await sleep(120);
    const bgOrange = await ev(THEME_BG);
    await ev(`document.documentElement.setAttribute('data-theme','field-day')`); await sleep(120);
    const bgField = await ev(THEME_BG);
    const land = await ev(LAND);
    const errs = JSON.parse(await ev('JSON.stringify(window.__errs)'));
    R[name]={nav,maneuver,bgTactical,bgOrange,bgField,land,errs};
  }
  const p=R.portrait;
  const checks = {
    'floating_hud_visible': p.nav.hudVisible && /nav-float-hud/.test(p.nav.hudClass||''),
    'speedometer_present': p.nav.hasSpeedoArc && p.nav.speedoBox && p.nav.speedoBox.w>=64,
    'controls_present': p.nav.startVisible && p.nav.closeExists && p.nav.distExists && p.nav.distLabel==='пройдено',
    'drawer_removed': p.nav.noHandle,
    'maneuver_no_overlap': p.maneuver.noOverlapLeft===true && p.maneuver.noOverlapRight===true && p.maneuver.top>=0,
    'themes_differ': p.bgTactical && p.bgOrange && p.bgField && (p.bgTactical!==p.bgField) && (p.bgOrange!==p.bgField),
    'landscape_single_row': R.landscape.land.flexDir==='row',
    'no_js_errors': p.errs.length===0 && R.landscape.errs.length===0,
  };
  console.log('nav:', JSON.stringify(p.nav));
  console.log('maneuver:', JSON.stringify(p.maneuver));
  console.log('themes:', p.bgTactical, '|', p.bgOrange, '|', p.bgField);
  console.log('landscape:', JSON.stringify(R.landscape.land));
  console.log('errs:', JSON.stringify(p.errs), JSON.stringify(R.landscape.errs));
  let allOk=true; console.log('--- CHECKS ---');
  for(const [k,v] of Object.entries(checks)){ if(!v) allOk=false; console.log((v?'PASS':'FAIL')+'  '+k); }
  console.log('OVERALL:', allOk?'PASS':'FAIL');
  try{ await send('Browser.close'); }catch{}
  proc.kill();
  process.exit(allOk?0:1);
})().catch(e=>{ console.error('FAILED',e); try{proc.kill()}catch{} process.exit(1); });
