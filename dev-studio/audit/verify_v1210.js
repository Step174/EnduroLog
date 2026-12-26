// Headless v1.2.10: блок «Предстоящие работы (регламент)» в «Журнале ТО» появляется сразу после добавления мотоцикла.
const { spawn } = require('child_process');
const fs = require('fs');
const PORT = 9357;
const APP = 'file:///C:/Endurolog/assets/index.html';
const CH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT = 'C:\\Endurolog\\dev-studio\\audit';
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const prof = OUT + '\\_chrome_profile1210';
try { fs.rmSync(prof,{recursive:true,force:true}); } catch {}
const proc = spawn(CH, ['--headless=new','--disable-gpu','--no-sandbox','--remote-allow-origins=*','--use-angle=swiftshader','--enable-unsafe-swiftshader','--hide-scrollbars','--window-size=412,915','--remote-debugging-port='+PORT,'--user-data-dir='+prof,'about:blank'], { stdio:'ignore' });
let ws; const P=new Map(); let id=0;
function send(m,p={}){return new Promise((res,rej)=>{const i=++id;P.set(i,{res,rej});ws.send(JSON.stringify({id:i,method:m,params:p}))})}
function at(u){return new Promise((res,rej)=>{const s=new WebSocket(u);s.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&P.has(m.id)){const q=P.get(m.id);P.delete(m.id);m.error?q.rej(new Error(JSON.stringify(m.error))):q.res(m.result)}};s.onerror=rej;s.onopen=()=>res(s)})}
async function ev(x){const r=await send('Runtime.evaluate',{expression:x,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error('JS:'+JSON.stringify(r.exceptionDetails).slice(0,300));return r.result&&r.result.value}

const MOCK = `(function(){
  window.__EL_TEST = true;
  var motos = []; var intervals = []; var records = []; var mid = 0; var iid = 0; var rid = 0;
  function seed(iv, motoId, et, hours){
    var rows = et==='2T'
      ? [['Трансмиссия','Замена масла в КПП',15],['Подвеска','Замена масла и сальников (вилка / амортизатор)',40],['Тормоза','Прокачка и замена тормозной жидкости',50],['Двигатель','Обслуживание воздушного фильтра',5],['Двигатель','Ревизия поршня и мощностного клапана',50]]
      : [['Двигатель','Замена масла в двигателе и фильтра',10],['Подвеска','Замена масла и сальников (вилка / амортизатор)',40],['Тормоза','Прокачка и замена тормозной жидкости',50],['Двигатель','Обслуживание воздушного фильтра',5]];
    rows.forEach(function(r){ iv.push({ id:++iid, motorcycle_id:motoId, category:r[0], title:r[1], interval_hours:r[2], last_service_hours:hours, is_enabled:1, notified_stage:'none' }); });
  }
  var api = {
    getAppInfo: function(){ return JSON.stringify({ version:'1.2.10-beta', today:'2026-12-26' }); },
    getMotorcycles: function(){ return JSON.stringify(motos); },
    saveMotorcycle: function(json){ var o=JSON.parse(json); if(o.id){ var m=motos.find(function(x){return x.id===o.id;}); if(m) Object.assign(m,o); return JSON.stringify({ok:true,id:o.id}); } o.id=++mid; if(o.hours==null)o.hours=0; if(o.km==null)o.km=0; motos.push(o); seed(intervals,o.id,(o.engine_type||'4T').toUpperCase()==='2T'?'2T':'4T',Number(o.hours||0)); return JSON.stringify({ok:true,id:o.id}); },
    deleteMotorcycle: function(i){ motos=motos.filter(function(x){return x.id!==i;}); intervals=intervals.filter(function(x){return x.motorcycle_id!==i;}); return '{"ok":true}'; },
    updateHoursKm: function(i,h,k){ var m=motos.find(function(x){return x.id===i;}); if(m){m.hours=h;m.km=k;} return '{"ok":true}'; },
    ensureServiceIntervals: function(i){ if(!intervals.some(function(x){return x.motorcycle_id===i;})){ var m=motos.find(function(x){return x.id===i;}); if(m) seed(intervals,i,(m.engine_type||'4T').toUpperCase()==='2T'?'2T':'4T',Number(m.hours||0)); return '{"ok":true,"seeded":true}'; } return '{"ok":true,"seeded":false}'; },
    getServiceIntervals: function(i){ return JSON.stringify(intervals.filter(function(x){return x.motorcycle_id===i;})); },
    saveServiceInterval: function(json){ var o=JSON.parse(json); if(o.id){ var f=intervals.find(function(x){return x.id===o.id;}); if(f) Object.assign(f,o); } else { o.id=++iid; intervals.push(o); } return JSON.stringify({ok:true,id:o.id}); },
    deleteServiceInterval: function(i){ intervals=intervals.filter(function(x){return x.id!==i;}); return '{"ok":true}'; },
    updateIntervalNotified: function(i,s){ var f=intervals.find(function(x){return x.id===i;}); if(f) f.notified_stage=s; return '{"ok":true}'; },
    showServiceNotification: function(){ return '{"ok":true}'; },
    getMaintenance: function(i,cat,q){ return JSON.stringify(records.filter(function(r){return r.motorcycle_id===i;})); },
    saveMaintenance: function(json){ var o=JSON.parse(json); o.id=++rid; records.push(o); var t=(o.title||'').trim().toLowerCase(); var f=intervals.find(function(x){return x.motorcycle_id===o.motorcycle_id && x.is_enabled && (x.title||'').trim().toLowerCase()===t;}); if(f){ f.last_service_hours=o.hours; f.notified_stage='none'; } return JSON.stringify({ok:true,id:o.id}); },
    deleteMaintenance: function(i){ records=records.filter(function(x){return x.id!==i;}); return '{"ok":true}'; }
  };
  window.__MOCK = { get motos(){return motos;}, get intervals(){return intervals;}, get records(){return records;} };
  window.AndroidBridge = new Proxy(api, { get: function(t,p){ if(p in t) return t[p]; return function(){ return ''; }; } });
})();`;

const WAIT = `!!(window.__EL && window.__EL.renderUpcomingWork && window.__EL.loadAll)`;

// Добавляем мотоцикл через мост + loadAll, переключаемся на ТО, рендерим блок.
const ADD_AND_OPEN = `(function(){
  var E=window.__EL;
  window.AndroidBridge.saveMotorcycle(JSON.stringify({ model:'KTM EXC 250', engine_type:'4T', hours:0, km:0 }));
  E.loadAll();
  var b=document.querySelector('.nav-btn[data-screen="maintenance"]'); if(b) b.click();
  return { motos: window.__MOCK.motos.length, intervals: window.__MOCK.intervals.length, selected: E.state.selectedId };
})()`;

const CHECK = `(function(){
  var panel=document.getElementById('upcomingPanel');
  var box=document.getElementById('upcomingWork');
  var inMaint = panel ? !!panel.closest('#screen-maintenance') : false;
  var cs = panel ? getComputedStyle(panel) : null;
  var cards = box ? box.querySelectorAll('.upcoming-card').length : 0;
  var dones = box ? box.querySelectorAll('.upcoming-done').length : 0;
  var overflow = document.documentElement.scrollWidth - window.innerWidth;
  var garageCard = document.getElementById('garageUpcomingPanel');
  return {
    panelExists: !!panel, inMaint: inMaint,
    panelDisplay: cs?cs.display:'?', panelVisible: !!(cs && cs.display!=='none'),
    panelClass: panel?panel.className:'',
    cards: cards, dones: dones,
    hasTitle: panel?/ПРЕДСТОЯЩИЕ РАБОТЫ/.test(panel.textContent):false,
    hOverflow: overflow,
    garageCardExists: !!garageCard, garageHasCount: !!document.getElementById('upcomingCount'),
    firstRem: box&&box.querySelector('.upcoming-rem')?box.querySelector('.upcoming-rem').textContent:''
  };
})()`;

(async () => {
  let t=null; for(let i=0;i<40&&!t;i++){ await sleep(400); try{ const l=await(await fetch('http://127.0.0.1:'+PORT+'/json/list')).json(); t=l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl);}catch{} }
  if(!t){ proc.kill(); process.exit(2); }
  ws=await at(t.webSocketDebuggerUrl); await send('Page.enable'); await send('Runtime.enable');
  await send('Page.addScriptToEvaluateOnNewDocument',{source:MOCK});

  const sizes=[[360,800],[412,915]]; let allOk=true;
  for(const [W,H] of sizes){
    await send('Emulation.setDeviceMetricsOverride',{width:W,height:H,deviceScaleFactor:2,mobile:true});
    await send('Page.navigate',{url:APP}); await sleep(2400);
    await ev(`window.__errs=[];['error','unhandledrejection'].forEach(t=>addEventListener(t,e=>window.__errs.push(String((e&&e.message)||(e&&e.reason)||e))));`);
    for(let i=0;i<14;i++){ if(await ev(WAIT)) break; await sleep(500); }
    const add = await ev(ADD_AND_OPEN); await sleep(500);
    const c = await ev(CHECK);
    await ev(`document.documentElement.setAttribute('data-theme','enduro-orange')`); await sleep(150);
    const shot = await send('Page.captureScreenshot',{format:'png'});
    fs.writeFileSync(OUT+'\\upcoming_v1210_'+W+'x'+H+'.png', Buffer.from(shot.data,'base64'));
    const errs = JSON.parse(await ev('JSON.stringify(window.__errs)'));

    const ok = {
      'panel_unique_in_maint': c.panelExists && c.inMaint,
      'panel_visible_after_add': c.panelVisible && c.panelDisplay!=='none',
      'panel_is_block_not_flex': c.panelDisplay==='block',
      'base_intervals_shown': c.cards>=4 && c.dones===c.cards,
      'title_present': c.hasTitle===true,
      'no_horizontal_overflow': c.hOverflow<=1,
      'garage_card_intact': c.garageCardExists && c.garageHasCount,
      'no_js_errors': errs.length===0
    };
    let runOk=true; for(const v of Object.values(ok)) if(!v) runOk=false;
    if(!runOk) allOk=false;
    console.log('\\n===== '+W+'x'+H+' =====');
    console.log('add:', JSON.stringify(add));
    console.log('check:', JSON.stringify(c));
    for(const [k,v] of Object.entries(ok)) console.log((v?'PASS':'FAIL')+'  '+k);
    console.log('errs:', JSON.stringify(errs), 'shot:', fs.existsSync(OUT+'\\upcoming_v1210_'+W+'x'+H+'.png'));
  }
  console.log('\\nOVERALL:', allOk?'PASS':'FAIL');
  try{ await send('Browser.close'); }catch{}
  proc.kill();
  process.exit(allOk?0:1);
})().catch(e=>{ console.error('FAILED',e); try{proc.kill()}catch{} process.exit(1); });
