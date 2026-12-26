// Headless v1.2.2: нижний HUD — единое тёмное стекло + оранжевые акценты. Портрет 360x800 и 412x915.
const { spawn } = require('child_process');
const fs = require('fs');
const PORT = 9349;
const APP = 'file:///C:/Endurolog/assets/index.html';
const CH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT = 'C:\\Endurolog\\dev-studio\\audit';
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const prof = OUT + '\\_chrome_profile122';
try { fs.rmSync(prof,{recursive:true,force:true}); } catch {}
const proc = spawn(CH, ['--headless=new','--disable-gpu','--no-sandbox','--remote-allow-origins=*','--use-angle=swiftshader','--enable-unsafe-swiftshader','--hide-scrollbars','--window-size=412,915','--remote-debugging-port='+PORT,'--user-data-dir='+prof,'about:blank'], { stdio:'ignore' });
let ws; const P=new Map(); let id=0;
function send(m,p={}){return new Promise((res,rej)=>{const i=++id;P.set(i,{res,rej});ws.send(JSON.stringify({id:i,method:m,params:p}))})}
function at(u){return new Promise((res,rej)=>{const s=new WebSocket(u);s.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&P.has(m.id)){const q=P.get(m.id);P.delete(m.id);m.error?q.rej(new Error(JSON.stringify(m.error))):q.res(m.result)}};s.onerror=rej;s.onopen=()=>res(s)})}
async function ev(x){const r=await send('Runtime.evaluate',{expression:x,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error('JS:'+JSON.stringify(r.exceptionDetails).slice(0,300));return r.result&&r.result.value}

const STUB = `(function(){
  window.AndroidBridge=new Proxy({},{get:function(t,p){return function(){switch(p){
    case 'getMotorcycles':return JSON.stringify([{id:1,model:'KTM',hours:5,km:100,engine_type:'4T'}]);
    case 'getAppInfo':return JSON.stringify({version:'1.2.2-beta',today:'2026-12-26'});
    case 'getTrackState':return '{}';
    case 'getTracks':return '[]';
    case 'getMaintenance':return '[]';
    default:return '';
  }}};}});
})();`;

const POPULATE = `(function(){
  var sp=document.getElementById('navSpeed'); if(sp) sp.textContent='42';
  var arc=document.getElementById('navSpeedoArc'); if(arc){ arc.style.strokeDasharray='201'; arc.style.strokeDashoffset=String(201*(1-0.42)); }
  var el=document.getElementById('navElevation'); if(el) el.textContent='245';
  var di=document.getElementById('navDistance'); if(di) di.textContent='1.8';
  var dl=document.getElementById('navDistLabel'); if(dl) dl.textContent='до конца';
  var tw=document.getElementById('navTimerWrap'); if(tw){ tw.style.display=''; } var ht=document.getElementById('navHeaderTime'); if(ht) ht.textContent='00:24:37';
  var mw=document.getElementById('navManeuver'); if(mw){ mw.classList.remove('hidden'); var a=document.getElementById('navManeuverArrow'); if(a) a.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 20v-8a4 4 0 0 1 4-4h6M16 8l3 3-3 3"/></svg>'; var d=document.getElementById('navManeuverDist'); if(d) d.textContent='111 м'; var l=document.getElementById('navManeuverLabel'); if(l) l.textContent='ул. Карла Маркса'; }
  // показать кнопки: старт + пауза + стоп
  var bs=document.getElementById('navBtnStart'); if(bs) bs.style.display='';
  var bp=document.getElementById('navBtnPause'); if(bp) bp.style.display='';
  var bst=document.getElementById('navBtnStop'); if(bst) bst.style.display='';
  return 'ok';
})()`;

const CHECKS = `(function(){
  var hud=document.getElementById('navHud'); var hs=hud?getComputedStyle(hud):null; var hr=hud?hud.getBoundingClientRect():null;
  var s=document.querySelector('.nav-speedo'); var sr=s?s.getBoundingClientRect():null; var ss=s?getComputedStyle(s):null;
  var arc=document.getElementById('navSpeedoArc'); var ac=arc?getComputedStyle(arc):null;
  var mid=document.querySelector('.nav-tele-mid'); var mbg=mid?getComputedStyle(mid).backgroundColor:null;
  var ico=document.querySelector('.nav-tele-mid .nav-tele-ico'); var ic=ico?getComputedStyle(ico).color:null;
  var dc=document.querySelector('.nav-dist-card'); var dcs=dc?getComputedStyle(dc):null;
  var close=document.getElementById('btnNavClose'); var cr=close?close.getBoundingClientRect():null;
  var start=document.getElementById('navBtnStart'); var sts=start?getComputedStyle(start):null;
  var pause=document.getElementById('navBtnPause'); var pss=pause?getComputedStyle(pause):null;
  var attr=document.querySelector('.maplibregl-ctrl-attrib'); var adisp=attr?getComputedStyle(attr).display:'none';
  var mw=document.getElementById('navManeuver'); var mr=mw?mw.getBoundingClientRect():null;
  var tl=document.querySelector('.maplibregl-ctrl-top-left'); var tr=document.querySelector('.maplibregl-ctrl-top-right');
  return {
    innerH: window.innerHeight,
    hudBg: hs?hs.backgroundColor:null,
    hudBlur: hs?(hs.backdropFilter||hs.webkitBackdropFilter):null,
    hudRadius: hs?hs.borderRadius:null,
    hudRect: hr?{top:Math.round(hr.top),bottom:Math.round(hr.bottom),left:Math.round(hr.left),right:Math.round(hr.right)}:null,
    speedo: sr?{w:Math.round(sr.width),h:Math.round(sr.height)}:null,
    speedoBorder: ss?ss.borderTopColor:null,
    arcColor: ac?ac.stroke:null,
    teleMidBg: mbg,
    teleMidTransparent: !mbg || mbg==='rgba(0, 0, 0, 0)' || mbg==='transparent',
    greenIco: ic,
    distBorder: dcs?dcs.borderTopColor:null,
    closeRect: cr?{w:Math.round(cr.width),h:Math.round(cr.height)}:null,
    startBg: sts?sts.backgroundImage:null,
    pauseBorder: pss?pss.borderTopColor:null,
    attribDisplay: adisp,
    maneuver: mr?{left:Math.round(mr.left),right:Math.round(mr.right),top:Math.round(mr.top)}:null,
    noOverlapLeft: mr&&tl ? (mr.left >= tl.getBoundingClientRect().right - 1) : null,
    noOverlapRight: mr&&tr ? (mr.right <= tr.getBoundingClientRect().left + 1) : null
  };
})()`;

(async () => {
  let t=null; for(let i=0;i<40&&!t;i++){ await sleep(400); try{ const l=await(await fetch('http://127.0.0.1:'+PORT+'/json/list')).json(); t=l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl);}catch{} }
  if(!t){ proc.kill(); process.exit(2); }
  ws=await at(t.webSocketDebuggerUrl); await send('Page.enable'); await send('Runtime.enable');
  await send('Page.addScriptToEvaluateOnNewDocument',{source:STUB});

  const sizes=[[360,800],[412,915]];
  let allOk=true; const results={};
  for(const [W,H] of sizes){
    await send('Emulation.setDeviceMetricsOverride',{width:W,height:H,deviceScaleFactor:2,mobile:true});
    await send('Page.navigate',{url:APP}); await sleep(2400);
    await ev(`window.__errs=[];['error','unhandledrejection'].forEach(t=>addEventListener(t,e=>window.__errs.push(String((e&&e.message)||(e&&e.reason)||e))));`);
    await ev(`document.querySelector('.nav-btn[data-screen="tracks"]').click()`); await sleep(900);
    await ev(`document.getElementById('btnNavMode').click()`); await sleep(700);
    await ev(POPULATE); await sleep(300);
    await ev(`document.documentElement.setAttribute('data-theme','enduro-orange')`); await sleep(200);
    const k = await ev(CHECKS);
    const shot = await send('Page.captureScreenshot',{format:'png'});
    const png = OUT+'\\hud_v122_'+W+'x'+H+'.png';
    fs.writeFileSync(png, Buffer.from(shot.data,'base64'));
    const errs = JSON.parse(await ev('JSON.stringify(window.__errs)'));

    const ok = {
      'speedo_74_square': k.speedo && Math.abs(k.speedo.w-k.speedo.h)<=1 && k.speedo.w>=68 && k.speedo.w<=78,
      'speedo_orange_border': /255, 107, 0/.test(k.speedoBorder||''),
      'arc_orange': /255, 107, 0/.test(k.arcColor||''),
      'tele_mid_transparent': k.teleMidTransparent===true,
      'green_elev_icon': /74, 222, 128/.test(k.greenIco||''),
      'dist_subtle_border': /255, 255, 255/.test(k.distBorder||''),
      'close_32_square': k.closeRect && Math.abs(k.closeRect.w-k.closeRect.h)<=1 && k.closeRect.w>=30 && k.closeRect.w<=34,
      'start_orange_gradient': /122, 0|255, 122, 0|FF7A00/i.test(k.startBg||''),
      'pause_orange_border': /255, 107, 0/.test(k.pauseBorder||''),
      'hud_dark_glass': /15, 23, 34/.test(k.hudBg||'') && /blur/.test(k.hudBlur||''),
      'hud_radius_22': (k.hudRadius||'').indexOf('22px')===0,
      'attribution_hidden': k.attribDisplay==='none',
      'maneuver_no_overlap': k.noOverlapLeft===true && k.noOverlapRight===true,
      'hud_not_clipped': k.hudRect && k.hudRect.bottom<=k.innerH+1 && k.hudRect.top>0,
      'no_js_errors': errs.length===0
    };
    let runOk=true; for(const v of Object.values(ok)) if(!v) runOk=false;
    if(!runOk) allOk=false;
    results[W+'x'+H]={ok,errs,checks:k};
    console.log('\n===== '+W+'x'+H+' =====');
    for(const [kk,v] of Object.entries(ok)) console.log((v?'PASS':'FAIL')+'  '+kk);
    console.log('errs:', JSON.stringify(errs));
    console.log('shot:', png, fs.existsSync(png));
  }
  console.log('\nOVERALL:', allOk?'PASS':'FAIL');
  try{ await send('Browser.close'); }catch{}
  proc.kill();
  process.exit(allOk?0:1);
})().catch(e=>{ console.error('FAILED',e); try{proc.kill()}catch{} process.exit(1); });
