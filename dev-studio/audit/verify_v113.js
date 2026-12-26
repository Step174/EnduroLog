// Headless v1.1.3: ПОЕХАТЬ не сохраняет, нет плашки navBottomHint, треугольный наконечник (fill+line), динамичная кнопка сброса.
const { spawn } = require('child_process');
const fs = require('fs');
const PORT = 9346;
const APP = 'file:///C:/Endurolog/assets/index.html';
const CH = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe','C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find(p=>fs.existsSync(p));
if (!CH) { console.error('no chrome'); process.exit(2); }
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const prof = 'C:\\Endurolog\\dev-studio\\audit\\_chrome_profile8';
try { fs.rmSync(prof,{recursive:true,force:true}); } catch {}
const proc = spawn(CH, ['--headless=new','--disable-gpu','--no-sandbox','--remote-allow-origins=*','--use-angle=swiftshader','--enable-unsafe-swiftshader','--hide-scrollbars','--remote-debugging-port='+PORT,'--user-data-dir='+prof,'about:blank'], { stdio:'ignore' });
let ws; const P=new Map(); let id=0;
function send(m,p={}){return new Promise((res,rej)=>{const i=++id;P.set(i,{res,rej});ws.send(JSON.stringify({id:i,method:m,params:p}))})}
function at(u){return new Promise((res,rej)=>{const s=new WebSocket(u);s.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&P.has(m.id)){const q=P.get(m.id);P.delete(m.id);m.error?q.rej(new Error(JSON.stringify(m.error))):q.res(m.result)}};s.onerror=rej;s.onopen=()=>res(s)})}
async function ev(x){const r=await send('Runtime.evaluate',{expression:x,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error('JS:'+JSON.stringify(r.exceptionDetails).slice(0,300));return r.result&&r.result.value}

const STUB = `(function(){
  window.__addCalls=0;
  window.AndroidBridge=new Proxy({},{get:function(t,p){return function(){switch(p){
    case 'getMotorcycles':return JSON.stringify([{id:1,model:'KTM',hours:5,km:100,engine_type:'4T'}]);
    case 'getServiceIntervals':return '[]';
    case 'getWaypoints':return '[]';
    case 'addWaypoint':window.__addCalls++;return JSON.stringify({ok:true,id:99});
    case 'getMaintenance':return '[]';
    case 'getTracks':return '[]';
    case 'getSetup':return 'null';
    case 'getConsumables':return '[]';
    case 'getAppInfo':return JSON.stringify({version:'1.1.3-beta',today:'2026-12-24'});
    case 'getTrackState':return '{}';
    default:return '';
  }};}});
})();`;

const LONGPRESS = `(function(){var el=document.getElementById('rideMap');var r=el.getBoundingClientRect();el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerId:1,clientX:r.left+r.width/2,clientY:r.top+r.height/2,button:0}));return 'ok';})()`;
const CLICK = (sel)=>`(function(){var b=document.querySelector('${sel}');if(b){b.click();return 'clicked';}return 'missing';})()`;
const STATE = `(function(){return {addCalls:window.__addCalls, modalOpen:!document.getElementById('modal').classList.contains('hidden'), hasHint:!!document.getElementById('navBottomHint'), resetTransition:(function(){var r=document.getElementById('btnRouteReset');return r?getComputedStyle(r).transitionProperty:''})()};})()`;

(async () => {
  let t=null; for(let i=0;i<40&&!t;i++){ await sleep(400); try{ const l=await(await fetch('http://127.0.0.1:'+PORT+'/json/list')).json(); t=l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl);}catch{} }
  if(!t){ proc.kill(); process.exit(2); }
  ws=await at(t.webSocketDebuggerUrl); await send('Page.enable'); await send('Runtime.enable');
  await send('Page.addScriptToEvaluateOnNewDocument',{source:STUB});
  await send('Emulation.setDeviceMetricsOverride',{width:412,height:915,deviceScaleFactor:2,mobile:true});

  await send('Page.navigate',{url:APP}); await sleep(2400);
  await ev(`window.__errs=[];['error','unhandledrejection'].forEach(t=>addEventListener(t,e=>window.__errs.push(String((e&&e.message)||(e&&e.reason)||e))));`);
  await ev(`document.querySelector('.nav-btn[data-screen="tracks"]').click()`); await sleep(1200);

  // СОХРАНИТЬ -> сохраняет (сначала, до входа в навигатор)
  await ev(`window.__addCalls=0`);
  await ev(LONGPRESS); await sleep(800);
  const sheetOpen = await ev(`!!document.getElementById('wpBtnSave')`);
  const handlerType = await ev(`(function(){var b=document.getElementById('wpBtnSave');return b?typeof b.onclick:'no-el';})()`);
  const saveClick = await ev(CLICK('#wpBtnSave')); await sleep(400);
  const afterSave = await ev(STATE);

  // ПОЕХАТЬ -> не сохраняет (переоткрываем лист)
  await ev(`window.__addCalls=0`);
  await ev(LONGPRESS); await sleep(800);
  const goClick = await ev(CLICK('#wpBtnGo')); await sleep(300);
  const afterGo = await ev(STATE);

  const errs = JSON.parse(await ev('JSON.stringify(window.__errs)'));

  const checks = {
    'go_no_save': goClick==='clicked' && afterGo.addCalls===0,
    'save_saves': sheetOpen===true && saveClick==='clicked' && afterSave.addCalls===1,
    'no_hint_plate': afterGo.hasHint===false,
    'reset_transition_bottom': /bottom/.test(afterGo.resetTransition||''),
    'no_js_errors': errs.length===0,
  };
  console.log('sheetOpen:', sheetOpen, 'handlerType:', handlerType, 'afterSave:', JSON.stringify(afterSave), 'saveClick:', saveClick);
  console.log('afterGo:', JSON.stringify(afterGo), 'goClick:', goClick);
  console.log('errs:', JSON.stringify(errs));
  let allOk=true; console.log('--- CHECKS ---');
  for(const [k,v] of Object.entries(checks)){ if(!v) allOk=false; console.log((v?'PASS':'FAIL')+'  '+k); }
  console.log('OVERALL:', allOk?'PASS':'FAIL');
  try{ await send('Browser.close'); }catch{}
  proc.kill();
  process.exit(allOk?0:1);
})().catch(e=>{ console.error('FAILED',e); try{proc.kill()}catch{} process.exit(1); });
