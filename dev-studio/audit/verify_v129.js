// Headless v1.2.9: сквозная логика регламентного ТО (recalculateMaintenance, статусы, напоминания без спама, цикл).
const { spawn } = require('child_process');
const fs = require('fs');
const PORT = 9356;
const APP = 'file:///C:/Endurolog/assets/index.html';
const CH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT = 'C:\\Endurolog\\dev-studio\\audit';
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const prof = OUT + '\\_chrome_profile129';
try { fs.rmSync(prof,{recursive:true,force:true}); } catch {}
const proc = spawn(CH, ['--headless=new','--disable-gpu','--no-sandbox','--remote-allow-origins=*','--use-angle=swiftshader','--enable-unsafe-swiftshader','--hide-scrollbars','--window-size=412,915','--remote-debugging-port='+PORT,'--user-data-dir='+prof,'about:blank'], { stdio:'ignore' });
let ws; const P=new Map(); let id=0;
function send(m,p={}){return new Promise((res,rej)=>{const i=++id;P.set(i,{res,rej});ws.send(JSON.stringify({id:i,method:m,params:p}))})}
function at(u){return new Promise((res,rej)=>{const s=new WebSocket(u);s.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&P.has(m.id)){const q=P.get(m.id);P.delete(m.id);m.error?q.rej(new Error(JSON.stringify(m.error))):q.res(m.result)}};s.onerror=rej;s.onopen=()=>res(s)})}
async function ev(x){const r=await send('Runtime.evaluate',{expression:x,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error('JS:'+JSON.stringify(r.exceptionDetails).slice(0,300));return r.result&&r.result.value}

// Состоятельный мок-мост: in-memory Motorcycle/intervals/records/notifications.
const MOCK = `(function(){
  window.__EL_TEST = true;
  var moto = { id:1, model:'KTM EXC 250', year:2022, displacement:250, hours:0, km:0, engine_type:'2T', photo_path:null, ble_sensor_mac:'' };
  var intervals = [
    { id:1, motorcycle_id:1, category:'Двигатель', title:'Замена масла в двигателе', interval_hours:10, last_service_hours:0, is_enabled:1, notified_stage:'none' },
    { id:2, motorcycle_id:1, category:'Трансмиссия', title:'Замена масла КПП', interval_hours:15, last_service_hours:0, is_enabled:1, notified_stage:'none' }
  ];
  var records = []; var notifications = []; var nid = 100;
  var api = {
    getAppInfo: function(){ return JSON.stringify({ version:'1.2.9-beta', today:'2026-12-26' }); },
    getMotorcycles: function(){ return JSON.stringify([moto]); },
    getMaintenance: function(id,cat,q){ return JSON.stringify(records.filter(function(r){ return r.motorcycle_id===id && (!cat||cat==='Все'||r.category===cat); })); },
    ensureServiceIntervals: function(){ return JSON.stringify({ok:true,seeded:false}); },
    getServiceIntervals: function(id){ return JSON.stringify(intervals.filter(function(iv){ return iv.motorcycle_id===id; })); },
    saveServiceInterval: function(json){ var o=JSON.parse(json); if(o.id){ var f=intervals.find(function(x){return x.id===o.id;}); if(f) Object.assign(f,o); } else { o.id=++nid; intervals.push(o); } return JSON.stringify({ok:true,id:o.id}); },
    deleteServiceInterval: function(iid){ intervals = intervals.filter(function(x){return x.id!==iid;}); return '{"ok":true}'; },
    updateIntervalNotified: function(iid,stage){ var f=intervals.find(function(x){return x.id===iid;}); if(f) f.notified_stage=stage; return '{"ok":true}'; },
    showServiceNotification: function(title,text){ notifications.push({title:title,text:text}); return '{"ok":true}'; },
    saveMaintenance: function(json){ var o=JSON.parse(json); o.id=++nid; records.push(o); var t=(o.title||'').trim().toLowerCase(); var f=intervals.find(function(x){ return x.motorcycle_id===o.motorcycle_id && x.is_enabled && (x.title||'').trim().toLowerCase()===t; }); if(f){ f.last_service_hours=o.hours; f.notified_stage='none'; } return JSON.stringify({ok:true,id:o.id}); },
    updateHoursKm: function(iid,h,k){ if(iid===moto.id){ moto.hours=h; moto.km=k; } return '{"ok":true}'; }
  };
  window.__MOCK = { get moto(){return moto;}, get intervals(){return intervals;}, get records(){return records;}, get notifications(){return notifications;} };
  window.AndroidBridge = new Proxy(api, { get: function(t,p){ if(p in t) return t[p]; return function(){ return ''; }; } });
})();`;

const WAIT = `!!(window.__EL && window.__EL.recalculateMaintenance && window.__EL.state && window.__EL.state.motorcycles.length)`;

const SCENARIO = `(function(){
  var E=window.__EL, M=window.__MOCK;
  var m=E.state.motorcycles.find(function(x){return x.id===1;});
  if(!m) return {err:'no moto'};
  var R={};
  m.hours=0; var a=E.recalculateMaintenance(1);
  R.step0={len:a.length, statuses:a.map(function(x){return x.status;}), notif:M.notifications.length};
  m.hours=9.5; var b=E.recalculateMaintenance(1);
  R.stepSoon={firstId:b[0].id, firstStatus:b[0].status, firstRemaining:b[0].remaining, notif:M.notifications.length, iv1stage:M.intervals.find(function(x){return x.id===1;}).notified_stage};
  E.recalculateMaintenance(1); R.stepSoonAgain={notif:M.notifications.length};
  m.hours=10.5; var c=E.recalculateMaintenance(1);
  R.stepOver={firstId:c[0].id, firstStatus:c[0].status, firstRemaining:c[0].remaining, notif:M.notifications.length, iv1stage:M.intervals.find(function(x){return x.id===1;}).notified_stage};
  E.recalculateMaintenance(1); R.stepOverAgain={notif:M.notifications.length};
  window.AndroidBridge.saveMaintenance(JSON.stringify({motorcycle_id:1,category:'Двигатель',title:'Замена масла в двигателе',date:'2026-12-26',hours:10.5,km:0,cost:0,notes:'Выполнено по регламенту',reminder_enabled:false}));
  var d=E.recalculateMaintenance(1); var iv1=d.find(function(x){return x.id===1;});
  R.stepDone={iv1next:iv1?iv1.nextDueHours:null, iv1remaining:iv1?iv1.remaining:null, iv1status:iv1?iv1.status:null, iv1stage:M.intervals.find(function(x){return x.id===1;}).notified_stage, notif:M.notifications.length, records:M.records.length, firstId:d[0].id};
  return R;
})()`;

const RENDER = `(function(){
  var E=window.__EL, m=E.state.motorcycles.find(function(x){return x.id===1;});
  m.hours=10.5;
  window.AndroidBridge.saveMaintenance(JSON.stringify({motorcycle_id:1,category:'Двигатель',title:'Замена масла в двигателе',date:'2026-12-26',hours:10.5,km:0,cost:0,notes:'x',reminder_enabled:false}));
  m.hours=15.5; E.renderUpcomingWork();
  var box=document.getElementById('upcomingWork');
  return { cards: box?box.querySelectorAll('.upcoming-card').length:0, soon: box?/скоро ТО/.test(box.textContent):false, overdue: box?/просрочено/.test(box.textContent):false, critCount: box?box.querySelectorAll('.upcoming-rem.crit').length:0, warnCount: box?box.querySelectorAll('.upcoming-rem.warn').length:0 };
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
    const R = await ev(SCENARIO);
    const errs = JSON.parse(await ev('JSON.stringify(window.__errs)'));

    const ok = {
      'step0_two_ok_no_notif': R.step0 && R.step0.len===2 && R.step0.statuses.every(s=>s==='ok') && R.step0.notif===0,
      'soon_status_and_notif': R.stepSoon && R.stepSoon.firstId===1 && R.stepSoon.firstStatus==='soon' && Math.abs(R.stepSoon.firstRemaining-0.5)<0.01 && R.stepSoon.notif===1 && R.stepSoon.iv1stage==='soon',
      'soon_no_spam': R.stepSoonAgain && R.stepSoonAgain.notif===1,
      'overdue_status_and_notif': R.stepOver && R.stepOver.firstId===1 && R.stepOver.firstStatus==='overdue' && Math.abs(R.stepOver.firstRemaining+0.5)<0.01 && R.stepOver.notif===2 && R.stepOver.iv1stage==='overdue',
      'overdue_no_spam': R.stepOverAgain && R.stepOverAgain.notif===2,
      'done_resets_cycle': R.stepDone && R.stepDone.iv1next===20.5 && Math.abs(R.stepDone.iv1remaining-10)<0.01 && R.stepDone.iv1status==='ok' && R.stepDone.iv1stage==='none' && R.stepDone.notif===2 && R.stepDone.records>=1 && R.stepDone.firstId===2,
      'no_js_errors': errs.length===0
    };
    let runOk=true; for(const v of Object.values(ok)) if(!v) runOk=false;
    if(!runOk) allOk=false;
    console.log('\\n===== '+W+'x'+H+' =====');
    console.log(JSON.stringify(R,null,0));
    for(const [k,v] of Object.entries(ok)) console.log((v?'PASS':'FAIL')+'  '+k);
    console.log('errs:', JSON.stringify(errs));

    // Скриншот вкладки «Журнал ТО» с просроченным/скоро статусами (412x915).
    if(W===412){
      const rd = await ev(RENDER);
      console.log('render:', JSON.stringify(rd));
      await ev(`(function(){var b=document.querySelector('.nav-btn[data-screen="maintenance"]');if(b)b.click();})()`); await sleep(600);
      await ev(`document.documentElement.setAttribute('data-theme','enduro-orange')`); await sleep(150);
      const shot = await send('Page.captureScreenshot',{format:'png'});
      fs.writeFileSync(OUT+'\\maint_v129_'+W+'x'+H+'.png', Buffer.from(shot.data,'base64'));
      const rok = rd.cards>=2 && rd.overdue===true && rd.critCount>=1;
      if(!rok) allOk=false;
      console.log((rok?'PASS':'FAIL')+'  render_upcoming_work_statuses');
    }
  }
  console.log('\\nOVERALL:', allOk?'PASS':'FAIL');
  try{ await send('Browser.close'); }catch{}
  proc.kill();
  process.exit(allOk?0:1);
})().catch(e=>{ console.error('FAILED',e); try{proc.kill()}catch{} process.exit(1); });
