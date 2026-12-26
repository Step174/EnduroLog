// Headless v1.2.1: геометрия HUD + скриншоты (светлая/тёмная темы) для сверки с референсом.
const { spawn } = require('child_process');
const fs = require('fs');
const PORT = 9348;
const APP = 'file:///C:/Endurolog/assets/index.html';
const CH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT = 'C:\\Endurolog\\dev-studio\\audit';
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const prof = OUT + '\\_chrome_profile10';
try { fs.rmSync(prof,{recursive:true,force:true}); } catch {}
const proc = spawn(CH, ['--headless=new','--disable-gpu','--no-sandbox','--remote-allow-origins=*','--use-angle=swiftshader','--enable-unsafe-swiftshader','--hide-scrollbars','--window-size=412,915','--remote-debugging-port='+PORT,'--user-data-dir='+prof,'about:blank'], { stdio:'ignore' });
let ws; const P=new Map(); let id=0;
function send(m,p={}){return new Promise((res,rej)=>{const i=++id;P.set(i,{res,rej});ws.send(JSON.stringify({id:i,method:m,params:p}))})}
function at(u){return new Promise((res,rej)=>{const s=new WebSocket(u);s.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&P.has(m.id)){const q=P.get(m.id);P.delete(m.id);m.error?q.rej(new Error(JSON.stringify(m.error))):q.res(m.result)}};s.onerror=rej;s.onopen=()=>res(s)})}
async function ev(x){const r=await send('Runtime.evaluate',{expression:x,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error('JS:'+JSON.stringify(r.exceptionDetails).slice(0,300));return r.result&&r.result.value}

const STUB = `(function(){
  window.AndroidBridge=new Proxy({},{get:function(t,p){return function(){switch(p){
    case 'getMotorcycles':return JSON.stringify([{id:1,model:'KTM',hours:5,km:100,engine_type:'4T'}]);
    case 'getAppInfo':return JSON.stringify({version:'1.2.1-beta',today:'2026-12-25'});
    case 'getTrackState':return '{}';
    case 'getTracks':return '[]';
    case 'getMaintenance':return '[]';
    default:return '';
  }}};}});
})();`;

// Заполняем HUD тестовыми значениями и показываем виджет манёвра.
const POPULATE = `(function(){
  var sp=document.getElementById('navSpeed'); if(sp) sp.textContent='42';
  var arc=document.getElementById('navSpeedoArc'); if(arc){ arc.style.strokeDasharray='201'; arc.style.strokeDashoffset=String(201*(1-0.42)); }
  var el=document.getElementById('navElevation'); if(el) el.textContent='245';
  var di=document.getElementById('navDistance'); if(di) di.textContent='1.8';
  var dl=document.getElementById('navDistLabel'); if(dl) dl.textContent='до конца';
  var tw=document.getElementById('navTimerWrap'); if(tw){ tw.style.display=''; } var ht=document.getElementById('navHeaderTime'); if(ht) ht.textContent='00:24:37';
  var mw=document.getElementById('navManeuver'); if(mw){ mw.classList.remove('hidden'); var a=document.getElementById('navManeuverArrow'); if(a) a.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 20v-8a4 4 0 0 1 4-4h6M16 8l3 3-3 3"/></svg>'; var d=document.getElementById('navManeuverDist'); if(d) d.textContent='111 м'; var l=document.getElementById('navManeuverLabel'); if(l) l.textContent='ул. Карла Маркса'; }
  return 'ok';
})()`;

const CHECKS = `(function(){
  var s=document.querySelector('.nav-speedo'); var sr=s?s.getBoundingClientRect():null;
  var mid=document.querySelector('.nav-tele-mid'); var mbg=mid?getComputedStyle(mid).backgroundColor:null;
  var attr=document.querySelector('.maplibregl-ctrl-attrib'); var adisp=attr?getComputedStyle(attr).display:'none';
  var mw=document.getElementById('navManeuver'); var mr=mw?mw.getBoundingClientRect():null;
  var tl=document.querySelector('.maplibregl-ctrl-top-left'); var tr=document.querySelector('.maplibregl-ctrl-top-right');
  var hud=document.getElementById('navHud'); var hr=hud?hud.getBoundingClientRect():null;
  var close=document.getElementById('btnNavClose'); var cr=close?close.getBoundingClientRect():null;
  return {
    speedo: sr?{w:Math.round(sr.width),h:Math.round(sr.height),square:(Math.abs(sr.width-sr.height)<=1)}:null,
    teleMidBg: mbg,
    teleMidTransparent: !mbg || mbg==='rgba(0, 0, 0, 0)' || mbg==='transparent',
    attribDisplay: adisp,
    maneuver: mr?{left:Math.round(mr.left),right:Math.round(mr.right),top:Math.round(mr.top)}:null,
    noOverlapLeft: mr&&tl ? (mr.left >= tl.getBoundingClientRect().right - 1) : null,
    noOverlapRight: mr&&tr ? (mr.right <= tr.getBoundingClientRect().left + 1) : null,
    hudBottomInView: hr ? (hr.bottom <= window.innerHeight + 1 && hr.top > 0) : null,
    closeSquare: cr?{w:Math.round(cr.width),h:Math.round(cr.height)}:null
  };
})()`;

(async () => {
  let t=null; for(let i=0;i<40&&!t;i++){ await sleep(400); try{ const l=await(await fetch('http://127.0.0.1:'+PORT+'/json/list')).json(); t=l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl);}catch{} }
  if(!t){ proc.kill(); process.exit(2); }
  ws=await at(t.webSocketDebuggerUrl); await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride',{width:412,height:915,deviceScaleFactor:2,mobile:true});
  await send('Page.addScriptToEvaluateOnNewDocument',{source:STUB});
  await send('Page.navigate',{url:APP}); await sleep(2400);
  await ev(`window.__errs=[];['error','unhandledrejection'].forEach(t=>addEventListener(t,e=>window.__errs.push(String((e&&e.message)||(e&&e.reason)||e))));`);
  await ev(`document.querySelector('.nav-btn[data-screen="tracks"]').click()`); await sleep(900);
  await ev(`document.getElementById('btnNavMode').click()`); await sleep(700);
  await ev(POPULATE); await sleep(300);

  // тёмная тема (скрин 1)
  await ev(`document.documentElement.setAttribute('data-theme','enduro-orange')`); await sleep(200);
  const checks = await ev(CHECKS);
  let shot = await send('Page.captureScreenshot',{format:'png'});
  fs.writeFileSync(OUT+'\\hud_v121_dark.png', Buffer.from(shot.data,'base64'));
  // светлая тема (скрин 2)
  await ev(`document.documentElement.setAttribute('data-theme','field-day')`); await sleep(200);
  shot = await send('Page.captureScreenshot',{format:'png'});
  fs.writeFileSync(OUT+'\\hud_v121_light.png', Buffer.from(shot.data,'base64'));
  const errs = JSON.parse(await ev('JSON.stringify(window.__errs)'));

  const ok = {
    'speedo_square_78': checks.speedo && checks.speedo.square && checks.speedo.w>=68,
    'tele_mid_transparent': checks.teleMidTransparent===true,
    'attribution_hidden': checks.attribDisplay==='none',
    'maneuver_no_overlap': checks.noOverlapLeft===true && checks.noOverlapRight===true,
    'hud_in_view': checks.hudBottomInView===true,
    'close_round_48': checks.closeSquare && Math.abs(checks.closeSquare.w-checks.closeSquare.h)<=1 && checks.closeSquare.w>=44,
    'no_js_errors': errs.length===0,
  };
  console.log('checks:', JSON.stringify(checks,null,1));
  console.log('errs:', JSON.stringify(errs));
  console.log('shots:', fs.existsSync(OUT+'\\hud_v121_dark.png'), fs.existsSync(OUT+'\\hud_v121_light.png'));
  let all=true; for(const [k,v] of Object.entries(ok)){ if(!v) all=false; console.log((v?'PASS':'FAIL')+'  '+k); }
  console.log('OVERALL:', all?'PASS':'FAIL');
  try{ await send('Browser.close'); }catch{}
  proc.kill();
  process.exit(all?0:1);
})().catch(e=>{ console.error('FAILED',e); try{proc.kill()}catch{} process.exit(1); });
