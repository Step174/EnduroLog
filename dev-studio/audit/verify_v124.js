// Headless v1.2.4: (A) обычная карта — «× Сбросить маршрут» внизу в одну строку; (B) навигатор — иконка манёвра отцентрована по вертикали.
const { spawn } = require('child_process');
const fs = require('fs');
const PORT = 9351;
const APP = 'file:///C:/Endurolog/assets/index.html';
const CH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT = 'C:\\Endurolog\\dev-studio\\audit';
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const prof = OUT + '\\_chrome_profile124';
try { fs.rmSync(prof,{recursive:true,force:true}); } catch {}
const proc = spawn(CH, ['--headless=new','--disable-gpu','--no-sandbox','--remote-allow-origins=*','--use-angle=swiftshader','--enable-unsafe-swiftshader','--hide-scrollbars','--window-size=412,915','--remote-debugging-port='+PORT,'--user-data-dir='+prof,'about:blank'], { stdio:'ignore' });
let ws; const P=new Map(); let id=0;
function send(m,p={}){return new Promise((res,rej)=>{const i=++id;P.set(i,{res,rej});ws.send(JSON.stringify({id:i,method:m,params:p}))})}
function at(u){return new Promise((res,rej)=>{const s=new WebSocket(u);s.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&P.has(m.id)){const q=P.get(m.id);P.delete(m.id);m.error?q.rej(new Error(JSON.stringify(m.error))):q.res(m.result)}};s.onerror=rej;s.onopen=()=>res(s)})}
async function ev(x){const r=await send('Runtime.evaluate',{expression:x,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error('JS:'+JSON.stringify(r.exceptionDetails).slice(0,300));return r.result&&r.result.value}

const STUB = `(function(){
  window.__EL_TEST = true;
  window.AndroidBridge=new Proxy({},{get:function(t,p){return function(){switch(p){
    case 'getMotorcycles':return JSON.stringify([{id:1,model:'KTM',hours:5,km:100,engine_type:'4T'}]);
    case 'getAppInfo':return JSON.stringify({version:'1.2.4-beta',today:'2026-12-26'});
    case 'getTrackState':return '{}';
    case 'getTracks':return '[]';
    case 'getMaintenance':return '[]';
    default:return '';
  }}}});
})();`;

const ENTER = `(function(){ try{ document.querySelector('.nav-btn[data-screen="tracks"]').click(); }catch(e){}; return 1; })()`;
const WAIT_HOOK = `!!(window.__EL && window.__EL.renderTbt && window.__EL.setNavMode)`;

const STATE_A = `(function(){
  var E=window.__EL; if(!E) return {err:'no hook'};
  try{ E.setNavMode(false); }catch(e){}
  var S=E.state; S.trackNav=null; S.route={active:true, next:{type:'left',dist:111,sub:'Точка'}, coords:null, arrowCoords:null, progressM:0, totalM:1000};
  try{ E.renderTbt(); }catch(e){ return {err:'renderTbt:'+e}; }
  var pill=document.getElementById('btnRouteReset'); var wrap=document.getElementById('mapWrap');
  if(!pill||!wrap) return {err:'missing'};
  var pr=pill.getBoundingClientRect(); var wr=wrap.getBoundingClientRect(); var cs=getComputedStyle(pill);
  return {
    pillHidden: pill.classList.contains('hidden'),
    inlineBottom: pill.style.bottom||'',
    pillW: Math.round(pr.width), pillH: Math.round(pr.height),
    gapFromBottom: Math.round(wr.bottom - pr.bottom),
    centerDeltaX: Math.round((pr.left+pr.width/2)-(wr.left+wr.width/2)),
    fontSize: cs.fontSize, whiteSpace: cs.whiteSpace,
    mapWrapH: Math.round(wr.height)
  };
})()`;

const STATE_B = `(function(){
  var E=window.__EL; if(!E) return {err:'no hook'};
  var S=E.state; S.trackNav=null; S.route={active:true, next:{type:'left',dist:111,sub:'Точка'}, coords:null, arrowCoords:null, progressM:0, totalM:1000};
  try{ E.setNavMode(true); }catch(e){}
  try{ E.renderTbt(); }catch(e){ return {err:'renderTbt:'+e}; }
  return {navMode:S.navMode, wrapNav:document.getElementById('mapWrap').classList.contains('nav-active')};
})()`;

const MEASURE_B = `(function(){
  var mw=document.getElementById('navManeuver'); var arrow=document.getElementById('navManeuverArrow');
  var dist=document.getElementById('navManeuverDist'); var pill=document.getElementById('btnRouteReset');
  var hud=document.getElementById('navHud'); var wrap=document.getElementById('mapWrap');
  if(!mw||!arrow||!dist) return {err:'missing'};
  var ar=arrow.getBoundingClientRect(); var dr=dist.getBoundingClientRect();
  var svg=arrow.querySelector('svg'); var sr=svg?svg.getBoundingClientRect():null;
  var pr=pill?pill.getBoundingClientRect():null; var hr=hud?hud.getBoundingClientRect():null;
  var hudVar=wrap?getComputedStyle(wrap).getPropertyValue('--hud-height'):'';
  return {
    maneuverHidden: mw.classList.contains('hidden'),
    arrowW: Math.round(ar.width), arrowH: Math.round(ar.height),
    svgW: sr?Math.round(sr.width):null, svgH: sr?Math.round(sr.height):null,
    iconDistDelta: Math.round((ar.top+ar.height/2)-(dr.top+dr.height/2)),
    pillBottom: pr?Math.round(pr.bottom):null, hudTop: hr?Math.round(hr.top):null,
    gapPillToHud: (pr&&hr)?Math.round(hr.top-pr.bottom):null,
    hudHeightVar: (hudVar||'').trim()
  };
})()`;

(async () => {
  let t=null; for(let i=0;i<40&&!t;i++){ await sleep(400); try{ const l=await(await fetch('http://127.0.0.1:'+PORT+'/json/list')).json(); t=l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl);}catch{} }
  if(!t){ proc.kill(); process.exit(2); }
  ws=await at(t.webSocketDebuggerUrl); await send('Page.enable'); await send('Runtime.enable');
  await send('Page.addScriptToEvaluateOnNewDocument',{source:STUB});

  const sizes=[[360,800],[412,915]];
  let allOk=true;
  for(const [W,H] of sizes){
    await send('Emulation.setDeviceMetricsOverride',{width:W,height:H,deviceScaleFactor:2,mobile:true});
    await send('Page.navigate',{url:APP}); await sleep(2600);
    await ev(`window.__errs=[];['error','unhandledrejection'].forEach(t=>addEventListener(t,e=>window.__errs.push(String((e&&e.message)||(e&&e.reason)||e))));`);
    for(let i=0;i<12;i++){ if(await ev(WAIT_HOOK)) break; await sleep(500); }
    await ev(ENTER); await sleep(1200);

    // --- STATE A: обычная карта, маршрут активен, navMode OFF ---
    const A = await ev(STATE_A); await sleep(300);
    await ev(`document.documentElement.setAttribute('data-theme','enduro-orange')`); await sleep(150);
    let shot = await send('Page.captureScreenshot',{format:'png'});
    const pngA = OUT+'\\nav_v124_A_'+W+'x'+H+'.png'; fs.writeFileSync(pngA, Buffer.from(shot.data,'base64'));

    // --- STATE B: полноэкранный навигатор, маршрут активен ---
    const B0 = await ev(STATE_B); await sleep(400);
    const B = await ev(MEASURE_B); await sleep(150);
    shot = await send('Page.captureScreenshot',{format:'png'});
    const pngB = OUT+'\\nav_v124_B_'+W+'x'+H+'.png'; fs.writeFileSync(pngB, Buffer.from(shot.data,'base64'));

    const errs = JSON.parse(await ev('JSON.stringify(window.__errs)'));

    const ok = {
      'A_pill_visible': A.pillHidden===false,
      'A_pill_single_line': A.pillH!=null && A.pillH>=28 && A.pillH<=44,
      'A_pill_nowrap': A.whiteSpace==='nowrap',
      'A_pill_font13': A.fontSize==='13px',
      'A_pill_at_bottom': A.gapFromBottom!=null && A.gapFromBottom>=6 && A.gapFromBottom<=20,
      'A_pill_centered': A.centerDeltaX!=null && Math.abs(A.centerDeltaX)<=3,
      'A_no_inline_bottom': A.inlineBottom==='',
      'B_manEUVER_visible': B.maneuverHidden===false,
      'B_arrow_36': B.arrowW===36 && B.arrowH===36,
      'B_svg_28': B.svgW===28 && B.svgH===28,
      'B_icon_centered': B.iconDistDelta!=null && Math.abs(B.iconDistDelta)<=4,
      'B_pill_above_hud': B.gapPillToHud!=null && B.gapPillToHud>=6 && B.gapPillToHud<=24,
      'B_hud_height_var': /^\d+px$/.test((B.hudHeightVar||'').trim()),
      'no_js_errors': errs.length===0
    };
    let runOk=true; for(const v of Object.values(ok)) if(!v) runOk=false;
    if(!runOk) allOk=false;
    console.log('\\n===== '+W+'x'+H+' =====');
    console.log('A:', JSON.stringify(A));
    console.log('B0:', JSON.stringify(B0));
    console.log('B:', JSON.stringify(B));
    for(const [kk,v] of Object.entries(ok)) console.log((v?'PASS':'FAIL')+'  '+kk);
    console.log('errs:', JSON.stringify(errs));
    console.log('shots:', fs.existsSync(pngA), fs.existsSync(pngB));
  }
  console.log('\\nOVERALL:', allOk?'PASS':'FAIL');
  try{ await send('Browser.close'); }catch{}
  proc.kill();
  process.exit(allOk?0:1);
})().catch(e=>{ console.error('FAILED',e); try{proc.kill()}catch{} process.exit(1); });
