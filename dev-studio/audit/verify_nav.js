// Headless-проверка v1.1.0: 3 вкладки, панель меток, TBT-карточка, долгий тап -> лист метки.
const { spawn } = require('child_process');
const fs = require('fs');
const PORT = 9341;
const APP_URL = 'file:///C:/Endurolog/assets/index.html';
const CHROME = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe','C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find(p=>fs.existsSync(p));
if (!CHROME) { console.error('no chrome'); process.exit(2); }
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const PROFILE = 'C:\\Endurolog\\dev-studio\\audit\\_chrome_profile5';
try { fs.rmSync(PROFILE,{recursive:true,force:true}); } catch {}
const proc = spawn(CHROME, ['--headless=new','--disable-gpu','--no-sandbox','--remote-allow-origins=*','--use-angle=swiftshader','--enable-unsafe-swiftshader','--hide-scrollbars','--remote-debugging-port='+PORT,'--user-data-dir='+PROFILE,'about:blank'], { stdio:'ignore' });
let ws; const pending=new Map(); let id=0;
function send(m,p={}){ return new Promise((res,rej)=>{ const i=++id; pending.set(i,{res,rej}); ws.send(JSON.stringify({id:i,method:m,params:p})); }); }
function attach(u){ return new Promise((res,rej)=>{ const s=new WebSocket(u); s.onmessage=e=>{ const m=JSON.parse(e.data); if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id); m.error?p.rej(new Error(JSON.stringify(m.error))):p.res(m.result);} }; s.onerror=rej; s.onopen=()=>res(s); }); }
async function ev(expr){ const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true}); if(r.exceptionDetails) throw new Error('JS:'+JSON.stringify(r.exceptionDetails).slice(0,300)); return r.result.value; }

const TABS = `(function(){return [...document.querySelectorAll('[data-track-tab]')].map(b=>b.dataset.trackTab);})()`;
const CLICKWP = `(function(){var b=document.querySelector('[data-track-tab="waypoints"]');b.click();var wp=document.getElementById('trackWaypointsPanel'),ar=document.getElementById('trackArchivePanel'),to=document.getElementById('trackToolsPanel');return {wpVisible:wp&&!wp.classList.contains('hidden'),archiveHidden:ar?ar.classList.contains('hidden'):null,toolsHidden:to?to.classList.contains('hidden'):null, emptyMsg: wp?/УДЕРЖИВАЙТЕ|МЕТОК ПОКА НЕТ/.test(wp.textContent):false};})()`;
const TBT = `(function(){var c=document.getElementById('navTbtCard');return {exists:!!c, hidden:c?c.classList.contains('hidden'):null, hasReset:!!document.getElementById('btnTbtReset')};})()`;
const LONGPRESS = `(function(){var el=document.getElementById('rideMap');if(!el)return 'nomap';var r=el.getBoundingClientRect();var x=r.left+r.width/2,y=r.top+r.height/2;var mk=(t)=>el.dispatchEvent(new PointerEvent(t,{bubbles:true,pointerId:1,clientX:x,clientY:y,button:0}));mk('pointerdown');return 'dispatched';})()`;
const CHECKSHEET = `(function(){return {nameInput:!!document.getElementById('wpNameInput'), chips:document.querySelectorAll('.wp-chip').length, hasGo:[...document.querySelectorAll('button')].some(b=>/ПОЕХАТЬ СЮДА/.test(b.textContent)), hasSave:[...document.querySelectorAll('button')].some(b=>/СОХРАНИТЬ МЕТКУ/.test(b.textContent))};})()`;
const GUIDE_BTN = `(function(){return /ВЕСТИ ПО ТРЕКУ/.test(document.getElementById('trackArchivePanel')?document.getElementById('trackArchivePanel').innerHTML:'') || [ ...document.querySelectorAll('script') ].length>0;})()`;

(async () => {
  let t=null; for(let i=0;i<40&&!t;i++){ await sleep(400); try{ const l=await (await fetch('http://127.0.0.1:'+PORT+'/json/list')).json(); t=l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl);}catch{} }
  if(!t){ proc.kill(); process.exit(2); }
  ws=await attach(t.webSocketDebuggerUrl); await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride',{width:412,height:915,deviceScaleFactor:2,mobile:true});
  await send('Page.navigate',{url:APP_URL}); await sleep(2400);
  await ev(`window.__errs=[];['error','unhandledrejection'].forEach(t=>addEventListener(t,e=>window.__errs.push(String((e&&e.message)||(e&&e.reason)||e))));`);
  await ev(`document.querySelector('.nav-btn[data-screen="tracks"]').click()`); await sleep(1400);

  const tabs = await ev(TABS);
  const tbt = await ev(TBT);
  const wp = await ev(CLICKWP); await sleep(300);
  // долгий тап на карте -> лист метки
  await ev(LONGPRESS); await sleep(900);
  const sheet = await ev(CHECKSHEET);
  const errs = JSON.parse(await ev(`JSON.stringify(window.__errs)`));

  const checks = {
    'three_tabs': tabs.length===3 && tabs.includes('archive') && tabs.includes('waypoints') && tabs.includes('tools'),
    'waypoints_tab_switch': wp.wpVisible===true && wp.archiveHidden===true && wp.toolsHidden===true,
    'tbt_card_present_hidden': tbt.exists===true && tbt.hidden===true && tbt.hasReset===true,
    'longpress_sheet_open': sheet.nameInput===true && sheet.chips===5 && sheet.hasGo===true && sheet.hasSave===true,
    'no_js_errors': errs.length===0,
  };
  console.log('tabs:', JSON.stringify(tabs));
  console.log('tbt:', JSON.stringify(tbt));
  console.log('wpTab:', JSON.stringify(wp));
  console.log('sheet:', JSON.stringify(sheet));
  console.log('errs:', JSON.stringify(errs));
  let allOk=true; console.log('--- CHECKS ---');
  for(const [k,v] of Object.entries(checks)){ if(!v) allOk=false; console.log((v?'PASS':'FAIL')+'  '+k); }
  console.log('OVERALL:', allOk?'PASS':'FAIL');
  try{ await send('Browser.close'); }catch{}
  proc.kill();
  process.exit(allOk?0:1);
})().catch(e=>{ console.error('FAILED',e); try{proc.kill();}catch{} process.exit(1); });
