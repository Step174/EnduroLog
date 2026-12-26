// Headless v1.1.1: чистый лист метки (без чипов), карточки меток, on-map HUD, отсутствие старой карточки.
const { spawn } = require('child_process');
const fs = require('fs');
const PORT = 9342;
const APP_URL = 'file:///C:/Endurolog/assets/index.html';
const CHROME = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe','C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find(p=>fs.existsSync(p));
if (!CHROME) { console.error('no chrome'); process.exit(2); }
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const PROFILE = 'C:\\Endurolog\\dev-studio\\audit\\_chrome_profile6';
try { fs.rmSync(PROFILE,{recursive:true,force:true}); } catch {}
const proc = spawn(CHROME, ['--headless=new','--disable-gpu','--no-sandbox','--remote-allow-origins=*','--use-angle=swiftshader','--enable-unsafe-swiftshader','--hide-scrollbars','--remote-debugging-port='+PORT,'--user-data-dir='+PROFILE,'about:blank'], { stdio:'ignore' });
let ws; const pending=new Map(); let id=0;
function send(m,p={}){ return new Promise((res,rej)=>{ const i=++id; pending.set(i,{res,rej}); ws.send(JSON.stringify({id:i,method:m,params:p})); }); }
function attach(u){ return new Promise((res,rej)=>{ const s=new WebSocket(u); s.onmessage=e=>{ const m=JSON.parse(e.data); if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id); m.error?p.rej(new Error(JSON.stringify(m.error))):p.res(m.result);} }; s.onerror=rej; s.onopen=()=>res(s); }); }
async function ev(expr){ const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true}); if(r.exceptionDetails) throw new Error('JS:'+JSON.stringify(r.exceptionDetails).slice(0,300)); return r.result.value; }

// Подсовываем фейковый AndroidBridge ДО загрузки скриптов страницы.
const STUB = `(function(){
  var WPS = [{id:1,name:'Лагерь у реки',lat:56.83891,lon:60.60572,icon:'camp',is_visible:1},{id:2,name:'Брод',lat:56.9,lon:60.7,icon:'ford',is_visible:0}];
  window.AndroidBridge = new Proxy({}, { get: function(t,p){ return function(){
    switch(p){
      case 'getWaypoints': return JSON.stringify(WPS);
      case 'getMotorcycles': return '[]';
      case 'getAppInfo': return JSON.stringify({version:'1.1.1-beta',today:'2026-12-24'});
      case 'getTrackState': return '{}';
      case 'getTracks': return '[]';
      case 'getSetup': return 'null';
      case 'getConsumables': return '[]';
      case 'getMaintenance': return '[]';
      case 'getBleStatus': return JSON.stringify({ok:false});
      default: return '';
    }
  }; } });
})();`;

const WP_CARDS = `(function(){
  var cards=[...document.querySelectorAll('#waypointsList .wp-card')];
  if(!cards.length) return {count:0};
  var c=cards[0];
  return { count:cards.length,
    hasName: !!c.querySelector('.wp-card-name'), hasCoords: /56\\.83891, 60\\.60572/.test(c.querySelector('.wp-card-coords')?c.querySelector('.wp-card-coords').textContent:''),
    visPill: !!c.querySelector('.wp-vis-pill'), visOn: !!c.querySelector('.wp-vis-pill.on'),
    btnShow: !!c.querySelector('[data-wact="show"]'), btnRoute: !!c.querySelector('[data-wact="route"]'), btnDel: !!c.querySelector('[data-wact="del"]'),
    delHasSvg: !!c.querySelector('.wp-act-del svg'),
    hiddenCount: document.querySelectorAll('#waypointsList .wp-card-hidden').length
  };
})()`;
const LONGPRESS = `(function(){var el=document.getElementById('rideMap');var r=el.getBoundingClientRect();var x=r.left+r.width/2,y=r.top+r.height/2;el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerId:1,clientX:x,clientY:y,button:0}));return 'ok';})()`;
const SHEET = `(function(){return {
  title: (document.getElementById('modalTitle')||{}).textContent,
  coords: !!document.querySelector('.wp-sheet-coords'),
  input: !!document.getElementById('wpNameInput'),
  save: !!document.getElementById('wpBtnSave'), go: !!document.getElementById('wpBtnGo'), cancel: !!document.getElementById('wpBtnCancel'),
  chips: document.querySelectorAll('.wp-chip').length,
  rowGrid: (function(){var r=document.querySelector('.wp-sheet-row');return r?getComputedStyle(r).gridTemplateColumns.split(' ').length:0;})(),
  saveH: (function(){var b=document.getElementById('wpBtnSave');return b?Math.round(b.getBoundingClientRect().height):0;})(),
  cancelW: (function(){var b=document.getElementById('wpBtnCancel');var c=document.getElementById('wpBtnGo');return b&&c?Math.round(b.getBoundingClientRect().width)>=Math.round(c.getBoundingClientRect().width)*1.6:false;})()
};})()`;
const HUD = `(function(){return {
  oldCard: !!document.getElementById('navTbtCard'),
  reset: !!document.getElementById('btnRouteReset'), resetHidden: document.getElementById('btnRouteReset')?document.getElementById('btnRouteReset').classList.contains('hidden'):null,
  hint: !!document.getElementById('navBottomHint'), hintHidden: document.getElementById('navBottomHint')?document.getElementById('navBottomHint').classList.contains('hidden'):null
};})()`;

(async () => {
  let t=null; for(let i=0;i<40&&!t;i++){ await sleep(400); try{ const l=await (await fetch('http://127.0.0.1:'+PORT+'/json/list')).json(); t=l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl);}catch{} }
  if(!t){ proc.kill(); process.exit(2); }
  ws=await attach(t.webSocketDebuggerUrl);
  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.addScriptToEvaluateOnNewDocument',{source:STUB});

  const results={};
  for (const [name,dim] of Object.entries({portrait:{w:412,h:915}, small:{w:360,h:800}})) {
    await send('Emulation.setDeviceMetricsOverride',{width:dim.w,height:dim.h,deviceScaleFactor:2,mobile:true});
    await send('Page.navigate',{url:APP_URL}); await sleep(2400);
    await ev(`window.__errs=[];['error','unhandledrejection'].forEach(t=>addEventListener(t,e=>window.__errs.push(String((e&&e.message)||(e&&e.reason)||e))));`);
    await ev(`document.querySelector('.nav-btn[data-screen="tracks"]').click()`); await sleep(1000);
    await ev(`document.querySelector('[data-track-tab="waypoints"]').click()`); await sleep(400);
    const cards = await ev(WP_CARDS);
    const hud = await ev(HUD);
    await ev(LONGPRESS); await sleep(900);
    const sheet = await ev(SHEET);
    const errs = JSON.parse(await ev(`JSON.stringify(window.__errs)`));
    results[name]={cards,hud,sheet,errs};
  }

  const p=results.portrait, s=results.small;
  const checks = {
    'cards_rendered': p.cards.count===2 && p.cards.hasName && p.cards.hasCoords && p.cards.hiddenCount===1,
    'card_vis_pill_on': p.cards.visPill && p.cards.visOn,
    'card_actions_labeled': p.cards.btnShow && p.cards.btnRoute && p.cards.btnDel && p.cards.delHasSvg,
    'sheet_no_chips': p.sheet.chips===0,
    'sheet_has_inputs_buttons': p.sheet.coords && p.sheet.input && p.sheet.save && p.sheet.go && p.sheet.cancel,
    'sheet_two_col_row': p.sheet.rowGrid===2 && p.sheet.saveH>=42,
    'sheet_cancel_full_width': p.sheet.cancelW===true,
    'old_tbt_card_removed': p.hud.oldCard===false,
    'hud_pill_hint_present_hidden': p.hud.reset===true && p.hud.resetHidden===true && p.hud.hint===true && p.hud.hintHidden===true,
    'small_screen_ok': s.cards.count===2 && s.sheet.chips===0 && s.sheet.save && s.hud.oldCard===false,
    'no_js_errors': p.errs.length===0 && s.errs.length===0,
  };
  console.log('cards:', JSON.stringify(p.cards));
  console.log('sheet:', JSON.stringify(p.sheet));
  console.log('hud:', JSON.stringify(p.hud));
  console.log('small.cards:', s.cards.count, 'small.sheet.chips:', s.sheet.chips, 'errs:', JSON.stringify(p.errs), JSON.stringify(s.errs));
  let allOk=true; console.log('--- CHECKS ---');
  for(const [k,v] of Object.entries(checks)){ if(!v) allOk=false; console.log((v?'PASS':'FAIL')+'  '+k); }
  console.log('OVERALL:', allOk?'PASS':'FAIL');
  try{ await send('Browser.close'); }catch{}
  proc.kill();
  process.exit(allOk?0:1);
})().catch(e=>{ console.error('FAILED',e); try{proc.kill();}catch{} process.exit(1); });
