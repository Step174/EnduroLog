// Headless v1.1.2: честный % ТО, блок «Предстоящие работы», двухэтажные карточки меток, on-map HUD.
const { spawn } = require('child_process');
const fs = require('fs');
const PORT = 9343;
const APP_URL = 'file:///C:/Endurolog/assets/index.html';
const CHROME = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe','C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find(p=>fs.existsSync(p));
if (!CHROME) { console.error('no chrome'); process.exit(2); }
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const PROFILE = 'C:\\Endurolog\\dev-studio\\audit\\_chrome_profile7';
try { fs.rmSync(PROFILE,{recursive:true,force:true}); } catch {}
const proc = spawn(CHROME, ['--headless=new','--disable-gpu','--no-sandbox','--remote-allow-origins=*','--use-angle=swiftshader','--enable-unsafe-swiftshader','--hide-scrollbars','--remote-debugging-port='+PORT,'--user-data-dir='+PROFILE,'about:blank'], { stdio:'ignore' });
let ws; const pending=new Map(); let id=0;
function send(m,p={}){ return new Promise((res,rej)=>{ const i=++id; pending.set(i,{res,rej}); ws.send(JSON.stringify({id:i,method:m,params:p})); }); }
function attach(u){ return new Promise((res,rej)=>{ const s=new WebSocket(u); s.onmessage=e=>{ const m=JSON.parse(e.data); if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id); m.error?p.rej(new Error(JSON.stringify(m.error))):p.res(m.result);} }; s.onerror=rej; s.onopen=()=>res(s); }); }
async function ev(expr){ const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true}); if(r.exceptionDetails) throw new Error('JS:'+JSON.stringify(r.exceptionDetails).slice(0,300)); return r.result.value; }

const STUB = `(function(){
  var MOTO=[{id:1,model:'KTM EXC',year:2022,displacement:300,vin:'',photo_path:null,hours:5,km:100,ble_sensor_mac:null,ble_last_sync:null,ble_battery:null,engine_type:'4T',created_at:'2026-01-01'}];
  var IVS=[{id:1,motorcycle_id:1,category:'Двигатель',title:'Замена масла',interval_hours:10,last_service_hours:0,is_enabled:1}];
  var WPS=[{id:1,name:'Лагерь',lat:56.86268,lon:60.63295,icon:'camp',is_visible:1},{id:2,name:'Брод',lat:56.9,lon:60.7,icon:'ford',is_visible:1}];
  window.AndroidBridge=new Proxy({},{get:function(t,p){return function(){switch(p){
    case 'getMotorcycles':return JSON.stringify(MOTO);
    case 'getServiceIntervals':return JSON.stringify(IVS);
    case 'getWaypoints':return JSON.stringify(WPS);
    case 'getMaintenance':return '[]';
    case 'getTracks':return '[]';
    case 'getSetup':return 'null';
    case 'getConsumables':return '[]';
    case 'getAppInfo':return JSON.stringify({version:'1.1.2-beta',today:'2026-12-24'});
    case 'getTrackState':return '{}';
    case 'getBleStatus':return JSON.stringify({ok:false});
    default:return '';
  }};}});
})();`;

const GARAGE_PCT = `(function(){var p=document.getElementById('nextServicePercent');var b=document.getElementById('nextServiceBar');return {pct:p?p.textContent:null, barW:b?b.style.width:null, barCls:b?b.className:null};})()`;
const UPCOMING = `(function(){var panel=document.getElementById('upcomingPanel');var box=document.getElementById('upcomingWork');if(!box)return{none:true};var c=box.querySelector('.upcoming-card');return {panelShown:panel?panel.style.display!=='none':false, count:box.querySelectorAll('.upcoming-card').length, title:c?(c.querySelector('.upcoming-title')||{}).textContent:null, rem:c?(c.querySelector('.upcoming-rem')||{}).textContent:null, bar:!!(c&&c.querySelector('.upcoming-bar-fill')), done:!!(c&&c.querySelector('[data-uact="done"]'))};})()`;
const WPCARD = `(function(){var cards=[...document.querySelectorAll('#waypointsList .wp-card')];if(!cards.length)return{count:0};var out=cards.map(c=>{var cr=c.getBoundingClientRect();var btns=[...c.querySelectorAll('.wp-card-actions .wp-act')];return {cols:getComputedStyle(c.querySelector('.wp-card-actions')).gridTemplateColumns.split(' ').length, btnCount:btns.length, allInside:btns.every(b=>b.getBoundingClientRect().right<=cr.right+1), cardW:Math.round(cr.width)};});return {count:cards.length, sample:out[0]};})()`;
const HUD = `(function(){return {oldCard:!!document.getElementById('navTbtCard'), reset:!!document.getElementById('btnRouteReset'), resetHidden:document.getElementById('btnRouteReset')?document.getElementById('btnRouteReset').classList.contains('hidden'):null, hint:!!document.getElementById('navBottomHint')};})()`;
const HERO = `(function(){var h=document.querySelector('#screen-garage .app-hero');return h?getComputedStyle(h).paddingTop:null;})()`;

(async () => {
  let t=null; for(let i=0;i<40&&!t;i++){ await sleep(400); try{ const l=await (await fetch('http://127.0.0.1:'+PORT+'/json/list')).json(); t=l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl);}catch{} }
  if(!t){ proc.kill(); process.exit(2); }
  ws=await attach(t.webSocketDebuggerUrl); await send('Page.enable'); await send('Runtime.enable');
  await send('Page.addScriptToEvaluateOnNewDocument',{source:STUB});

  const R={};
  for (const [name,dim] of Object.entries({portrait:{w:412,h:915}, small:{w:360,h:800}})) {
    await send('Emulation.setDeviceMetricsOverride',{width:dim.w,height:dim.h,deviceScaleFactor:2,mobile:true});
    await send('Page.navigate',{url:APP_URL}); await sleep(2400);
    await ev(`window.__errs=[];['error','unhandledrejection'].forEach(t=>addEventListener(t,e=>window.__errs.push(String((e&&e.message)||(e&&e.reason)||e))));`);
    const hero = await ev(HERO);
    const garage = await ev(GARAGE_PCT);
    await ev(`document.querySelector('.nav-btn[data-screen="maintenance"]').click()`); await sleep(600);
    const upcoming = await ev(UPCOMING);
    await ev(`document.querySelector('.nav-btn[data-screen="tracks"]').click()`); await sleep(900);
    await ev(`document.querySelector('[data-track-tab="waypoints"]').click()`); await sleep(400);
    const wpcard = await ev(WPCARD);
    const hud = await ev(HUD);
    const errs = JSON.parse(await ev(`JSON.stringify(window.__errs)`));
    R[name]={hero,garage,upcoming,wpcard,hud,errs};
  }
  const p=R.portrait;
  const checks = {
    'garage_pct_50': p.garage.pct==='50%' && p.garage.barW==='50%',
    'garage_hero_pad12': /12px/.test(p.hero||'') || parseFloat(p.hero)>=12,
    'upcoming_block_shown': p.upcoming.panelShown && p.upcoming.count>=1 && p.upcoming.title==='Замена масла' && p.upcoming.done,
    'upcoming_rem_text': /через 5,?0? м\/ч/.test(p.upcoming.rem||'') || /через 5/.test(p.upcoming.rem||''),
    'upcoming_bar': p.upcoming.bar===true,
    'wp_three_equal_cols': p.wpcard.count===2 && p.wpcard.sample && p.wpcard.sample.cols===3 && p.wpcard.sample.btnCount===3,
    'wp_buttons_inside': p.wpcard.sample && p.wpcard.sample.allInside===true,
    'old_tbt_card_removed': p.hud.oldCard===false,
    'hud_pill_hint_present': p.hud.reset===true && p.hud.hint===true && p.hud.resetHidden===true,
    'small_ok': R.small.wpcard.sample && R.small.wpcard.sample.allInside===true && R.small.garage.pct==='50%',
    'no_js_errors': p.errs.length===0 && R.small.errs.length===0,
  };
  console.log('hero:', p.hero);
  console.log('garage:', JSON.stringify(p.garage));
  console.log('upcoming:', JSON.stringify(p.upcoming));
  console.log('wpcard:', JSON.stringify(p.wpcard));
  console.log('hud:', JSON.stringify(p.hud));
  console.log('small.garage:', JSON.stringify(R.small.garage), 'small.wp:', JSON.stringify(R.small.wpcard.sample));
  console.log('errs:', JSON.stringify(p.errs), JSON.stringify(R.small.errs));
  let allOk=true; console.log('--- CHECKS ---');
  for(const [k,v] of Object.entries(checks)){ if(!v) allOk=false; console.log((v?'PASS':'FAIL')+'  '+k); }
  console.log('OVERALL:', allOk?'PASS':'FAIL');
  try{ await send('Browser.close'); }catch{}
  proc.kill();
  process.exit(allOk?0:1);
})().catch(e=>{ console.error('FAILED',e); try{proc.kill();}catch{} process.exit(1); });
