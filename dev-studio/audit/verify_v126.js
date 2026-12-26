// Headless v1.2.6 @360x800: ico-nav-settings / ico-moto / ico-edit рендерятся из спрайта;
// все <use> резолвятся; скриншоты вкладок Гараж и Настройки.
const { spawn } = require('child_process');
const fs = require('fs');
const PORT = 9353;
const APP = 'file:///C:/Endurolog/assets/index.html';
const CH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT = 'C:\\Endurolog\\dev-studio\\audit';
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const prof = OUT + '\\_chrome_profile126';
try { fs.rmSync(prof,{recursive:true,force:true}); } catch {}
const proc = spawn(CH, ['--headless=new','--disable-gpu','--no-sandbox','--remote-allow-origins=*','--use-angle=swiftshader','--enable-unsafe-swiftshader','--hide-scrollbars','--window-size=360,800','--remote-debugging-port='+PORT,'--user-data-dir='+prof,'about:blank'], { stdio:'ignore' });
let ws; const P=new Map(); let id=0;
function send(m,p={}){return new Promise((res,rej)=>{const i=++id;P.set(i,{res,rej});ws.send(JSON.stringify({id:i,method:m,params:p}))})}
function at(u){return new Promise((res,rej)=>{const s=new WebSocket(u);s.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&P.has(m.id)){const q=P.get(m.id);P.delete(m.id);m.error?q.rej(new Error(JSON.stringify(m.error))):q.res(m.result)}};s.onerror=rej;s.onopen=()=>res(s)})}
async function ev(x){const r=await send('Runtime.evaluate',{expression:x,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error('JS:'+JSON.stringify(r.exceptionDetails).slice(0,300));return r.result&&r.result.value}

const STUB = `(function(){
  window.__EL_TEST = true;
  window.AndroidBridge=new Proxy({},{get:function(t,p){return function(){switch(p){
    case 'getMotorcycles':return JSON.stringify([{id:1,model:'KTM EXC-F 350',hours:12.5,km:340,engine_type:'4T'}]);
    case 'getAppInfo':return JSON.stringify({version:'1.2.6-beta',today:'2026-12-26'});
    case 'getTrackState':return '{}';
    case 'getTracks':return '[]';
    case 'getMaintenance':return '[]';
    case 'getServiceIntervals':return '[]';
    case 'getConsumables':return '[]';
    case 'getWaypoints':return '[]';
    default:return '';
  }}}});
})();`;
const WAIT_HOOK = `!!(window.__EL && window.__EL.state)`;
const CLICK = (tab)=>`(function(){var b=document.querySelector('.nav-btn[data-screen="${tab}"]');if(b)b.click();return !!b;})()`;

// Проверка конкретного символа: есть use, у хоста svg ненулевой размер, у символа есть children.
const CHECK_ICON = (id)=>`(function(){
  var sym=document.getElementById('${id}');
  var use=document.querySelector('use[href="#${id}"]');
  var host=use?use.closest('svg'):null;
  var r=host?host.getBoundingClientRect():null;
  var sw=sym?sym.getAttribute('stroke-width'):null;
  var kids=sym?sym.children.length:0;
  return {symExists:!!sym, useExists:!!use, hostVisible:!!(r&&r.width>0&&r.height>0),
          hostW:r?Math.round(r.width):0, hostH:r?Math.round(r.height):0, strokeWidth:sw, children:kids};
})()`;

// Глобально: все <use> резолвятся.
const ALL_USES = `(function(){
  var uses=[].slice.call(document.querySelectorAll('use'));
  var broken=[];
  uses.forEach(function(u){var h=(u.getAttribute('href')||'').replace(/^#/,''); if(h && !/\\$\\{/.test(h) && !document.getElementById(h)) broken.push(h);});
  return {total:uses.length, broken:broken};
})()`;

(async () => {
  let t=null; for(let i=0;i<40&&!t;i++){ await sleep(400); try{ const l=await(await fetch('http://127.0.0.1:'+PORT+'/json/list')).json(); t=l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl);}catch{} }
  if(!t){ proc.kill(); process.exit(2); }
  ws=await at(t.webSocketDebuggerUrl); await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride',{width:360,height:800,deviceScaleFactor:2,mobile:true});
  await send('Page.addScriptToEvaluateOnNewDocument',{source:STUB});
  await send('Page.navigate',{url:APP}); await sleep(2600);
  await ev(`window.__errs=[];['error','unhandledrejection'].forEach(t=>addEventListener(t,e=>window.__errs.push(String((e&&e.message)||(e&&e.reason)||e))));`);
  for(let i=0;i<12;i++){ if(await ev(WAIT_HOOK)) break; await sleep(500); }

  await ev(CLICK('garage')); await sleep(900);
  const moto = await ev(CHECK_ICON('ico-moto'));
  const edit = await ev(CHECK_ICON('ico-edit'));
  const settings = await ev(CHECK_ICON('ico-nav-settings'));
  const all = await ev(ALL_USES);
  let shot = await send('Page.captureScreenshot',{format:'png'});
  fs.writeFileSync(OUT+'\\icons_v126_garage_360x800.png', Buffer.from(shot.data,'base64'));

  await ev(CLICK('backup')); await sleep(700);
  const settings2 = await ev(CHECK_ICON('ico-nav-settings'));
  shot = await send('Page.captureScreenshot',{format:'png'});
  fs.writeFileSync(OUT+'\\icons_v126_backup_360x800.png', Buffer.from(shot.data,'base64'));

  const errs = JSON.parse(await ev('JSON.stringify(window.__errs)'));

  const ok = {
    'moto_renders': moto.symExists && moto.useExists && moto.hostVisible && moto.children>=5 && moto.strokeWidth==='1.85',
    'edit_renders': edit.symExists && edit.useExists && edit.hostVisible && edit.children===2 && edit.strokeWidth==='1.85',
    'settings_renders': (settings.symExists||settings2.symExists) && (settings.useExists||settings2.useExists) && (settings.hostVisible||settings2.hostVisible) && settings.strokeWidth==='1.85',
    'all_uses_resolve': all.broken.length===0,
    'no_js_errors': errs.length===0
  };
  console.log('moto:', JSON.stringify(moto));
  console.log('edit:', JSON.stringify(edit));
  console.log('settings(nav):', JSON.stringify(settings), ' (backup):', JSON.stringify(settings2));
  console.log('all uses:', JSON.stringify(all));
  console.log('errs:', JSON.stringify(errs));
  let allOk=true;
  for(const [k,v] of Object.entries(ok)){ console.log((v?'PASS':'FAIL')+'  '+k); if(!v) allOk=false; }
  console.log('shots:', fs.existsSync(OUT+'\\icons_v126_garage_360x800.png'), fs.existsSync(OUT+'\\icons_v126_backup_360x800.png'));
  console.log('\\nOVERALL:', allOk?'PASS':'FAIL');
  try{ await send('Browser.close'); }catch{}
  proc.kill();
  process.exit(allOk?0:1);
})().catch(e=>{ console.error('FAILED',e); try{proc.kill()}catch{} process.exit(1); });
