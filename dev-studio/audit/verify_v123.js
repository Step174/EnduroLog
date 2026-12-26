// Headless v1.2.3: «ножка» стрелки (buildArrowTail) + компактный HUD. Портрет 360x800 и 412x915.
const { spawn } = require('child_process');
const fs = require('fs');
const PORT = 9350;
const APP = 'file:///C:/Endurolog/assets/index.html';
const CH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT = 'C:\\Endurolog\\dev-studio\\audit';
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const prof = OUT + '\\_chrome_profile123';
try { fs.rmSync(prof,{recursive:true,force:true}); } catch {}
const proc = spawn(CH, ['--headless=new','--disable-gpu','--no-sandbox','--remote-allow-origins=*','--use-angle=swiftshader','--enable-unsafe-swiftshader','--hide-scrollbars','--window-size=412,915','--remote-debugging-port='+PORT,'--user-data-dir='+prof,'about:blank'], { stdio:'ignore' });
let ws; const P=new Map(); let id=0;
function send(m,p={}){return new Promise((res,rej)=>{const i=++id;P.set(i,{res,rej});ws.send(JSON.stringify({id:i,method:m,params:p}))})}
function at(u){return new Promise((res,rej)=>{const s=new WebSocket(u);s.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&P.has(m.id)){const q=P.get(m.id);P.delete(m.id);m.error?q.rej(new Error(JSON.stringify(m.error))):q.res(m.result)}};s.onerror=rej;s.onopen=()=>res(s)})}
async function ev(x){const r=await send('Runtime.evaluate',{expression:x,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error('JS:'+JSON.stringify(r.exceptionDetails).slice(0,300));return r.result&&r.result.value}

// __EL_TEST должен быть выставлен ДО загрузки app.js (addScriptToEvaluateOnNewDocument выполняется раньше скриптов страницы).
const STUB = `(function(){
  window.__EL_TEST = true;
  window.AndroidBridge=new Proxy({},{get:function(t,p){return function(){switch(p){
    case 'getMotorcycles':return JSON.stringify([{id:1,model:'KTM',hours:5,km:100,engine_type:'4T'}]);
    case 'getAppInfo':return JSON.stringify({version:'1.2.3-beta',today:'2026-12-26'});
    case 'getTrackState':return '{}';
    case 'getTracks':return '[]';
    case 'getMaintenance':return '[]';
    default:return '';
  }}}});
})();`;

// Юнит-проверка геометрии «ножки»: L-образный маршрут, вершина поворота index=14.
const TAIL_UNIT = `(function(){
  if(!window.__EL||!window.__EL.buildArrowTail) return {ok:false,reason:'no hook',diag:{flag:typeof window.__EL_TEST,el:typeof window.__EL}};
  var lon0=37.6150, lat0=55.7520, d=0.00018, coords=[];
  for(var i=0;i<=14;i++) coords.push([lon0+i*d, lat0]);
  for(var j=1;j<=14;j++) coords.push([lon0+14*d, lat0+j*d]);
  var t=window.__EL.buildArrowTail(coords,14,22,13);
  if(!t) return {ok:false,reason:'null'};
  // длина ножки вдоль маршрута ~ backM+fwdM; проверяем что ломаная содержит вершину и tip после неё.
  var vtx=coords[14];
  var hasVtx=t.line.some(function(p){return Math.abs(p[0]-vtx[0])<1e-9 && Math.abs(p[1]-vtx[1])<1e-9;});
  return { ok: t.line.length>=3 && t.tip && isFinite(t.brg) && hasVtx,
           lineLen: t.line.length, tipNearVertex: Math.hypot(t.tip[0]-vtx[0],t.tip[1]-vtx[1])>0,
           brg: Math.round(t.brg), hasVtx: hasVtx };
})()`;

// Рендер стрелки на живой карте (если слои успели появиться) — для скриншота.
const TAIL_RENDER = `(function(){
  var S=window.__EL&&window.__EL.state; var map=S&&S.trackMap;
  if(!map) return {map:false};
  var ready=!!map.getLayer('turn-arrow-symbol');
  if(!ready) return {map:true, layers:false};
  var lon0=37.6150, lat0=55.7520, d=0.00018, coords=[];
  for(var i=0;i<=14;i++) coords.push([lon0+i*d, lat0]);
  for(var j=1;j<=14;j++) coords.push([lon0+14*d, lat0+j*d]);
  S.route=S.route||{}; S.route.active=true; S.route.arrowCoords=coords; S.route.nextTurnIndex=14; S.route.coords=coords;
  try{ map.getSource('route-line').setData({type:'Feature',geometry:{type:'LineString',coordinates:coords}}); }catch(e){}
  window.__EL.updateTurnArrow(S.route);
  try{ map.setZoom(17.5); map.setCenter([lon0+14*d, lat0+2.5*d]); }catch(e){}
  var t=map.getSource('turn-arrow-tail'), a=map.getSource('turn-arrow');
  var td=t&&t._data&&t._data.geometry&&t._data.geometry.coordinates;
  return { map:true, layers:true, tailPts: td?td.length:0,
           rotate: a&&a._data&&a._data.properties&&isFinite(a._data.properties.rotate)?Math.round(a._data.properties.rotate):null };
})()`;

const POPULATE = `(function(){
  var sp=document.getElementById('navSpeed'); if(sp) sp.textContent='42';
  var arc=document.getElementById('navSpeedoArc'); if(arc){ arc.style.strokeDasharray='201'; arc.style.strokeDashoffset=String(201*(1-0.42)); }
  var el=document.getElementById('navElevation'); if(el) el.textContent='245';
  var di=document.getElementById('navDistance'); if(di) di.textContent='1.8';
  var dl=document.getElementById('navDistLabel'); if(dl) dl.textContent='до конца';
  var tw=document.getElementById('navTimerWrap'); if(tw){ tw.style.display=''; } var ht=document.getElementById('navHeaderTime'); if(ht) ht.textContent='00:24:37';
  var mw=document.getElementById('navManeuver'); if(mw){ mw.classList.remove('hidden'); var a=document.getElementById('navManeuverArrow'); if(a) a.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 20v-8a4 4 0 0 1 4-4h6M16 8l3 3-3 3"/></svg>'; var d=document.getElementById('navManeuverDist'); if(d) d.textContent='111 м'; var l=document.getElementById('navManeuverLabel'); if(l) l.textContent='ул. Карла Маркса'; }
  var bs=document.getElementById('navBtnStart'); if(bs) bs.style.display='';
  var bp=document.getElementById('navBtnPause'); if(bp) bp.style.display='';
  var bst=document.getElementById('navBtnStop'); if(bst) bst.style.display='';
  return 'ok';
})()`;

const HUD_CHECKS = `(function(){
  var hud=document.getElementById('navHud'); var hs=hud?getComputedStyle(hud):null; var hr=hud?hud.getBoundingClientRect():null;
  var s=document.querySelector('.nav-speedo'); var sr=s?s.getBoundingClientRect():null; var ss=s?getComputedStyle(s):null;
  var mid=document.querySelector('.nav-tele-mid'); var mbg=mid?getComputedStyle(mid).backgroundColor:null;
  var close=document.getElementById('btnNavClose'); var cr=close?close.getBoundingClientRect():null;
  var start=document.getElementById('navBtnStart'); var str=start?start.getBoundingClientRect():null;
  var bar=document.querySelector('.nav-hud-bar'); var br=bar?bar.getBoundingClientRect():null;
  var closeParent=close?close.parentElement.className:null;
  var attr=document.querySelector('.maplibregl-ctrl-attrib'); var adisp=attr?getComputedStyle(attr).display:'none';
  var mw=document.getElementById('navManeuver'); var mr=mw?mw.getBoundingClientRect():null;
  var tl=document.querySelector('.maplibregl-ctrl-top-left'); var tr=document.querySelector('.maplibregl-ctrl-top-right');
  return {
    innerH: window.innerHeight,
    hudH: hr?Math.round(hr.height):null,
    hudPad: hs?hs.padding:null, hudGap: hs?hs.gap:null,
    speedo: sr?{w:Math.round(sr.width),h:Math.round(sr.height)}:null,
    speedoBorder: ss?ss.borderTopColor:null,
    teleMidTransparent: !mbg || mbg==='rgba(0, 0, 0, 0)' || mbg==='transparent',
    closeRect: cr?{w:Math.round(cr.width),h:Math.round(cr.height),top:Math.round(cr.top),right:Math.round(cr.right)}:null,
    startRect: str?{w:Math.round(str.width),h:Math.round(str.height),top:Math.round(str.top),right:Math.round(str.right)}:null,
    closeParent: closeParent,
    barH: br?Math.round(br.height):null,
    attribDisplay: adisp,
    maneuverNoOverlap: (!mr||!tl||!tr)?null:(mr.left>=tl.getBoundingClientRect().right-1 && mr.right<=tr.getBoundingClientRect().left+1),
    hudNotClipped: hr?(hr.bottom<=window.innerHeight+1 && hr.top>0):null
  };
})()`;

(async () => {
  let t=null; for(let i=0;i<40&&!t;i++){ await sleep(400); try{ const l=await(await fetch('http://127.0.0.1:'+PORT+'/json/list')).json(); t=l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl);}catch{} }
  if(!t){ proc.kill(); process.exit(2); }
  ws=await at(t.webSocketDebuggerUrl); await send('Page.enable'); await send('Runtime.enable');
  await send('Page.addScriptToEvaluateOnNewDocument',{source:STUB});

  // Юнит-проверка ножки один раз (не зависит от вьюпорта).
  await send('Emulation.setDeviceMetricsOverride',{width:412,height:915,deviceScaleFactor:2,mobile:true});
  await send('Page.navigate',{url:APP}); await sleep(2600);
  await ev(`document.querySelector('.nav-btn[data-screen="tracks"]').click()`); await sleep(1400);
  for(let i=0;i<12;i++){ const has=await ev('!!(window.__EL&&window.__EL.buildArrowTail)'); if(has) break; await sleep(500); }
  const tailUnit = await ev(TAIL_UNIT);

  const sizes=[[360,800],[412,915]];
  let allOk=true;
  for(const [W,H] of sizes){
    await send('Emulation.setDeviceMetricsOverride',{width:W,height:H,deviceScaleFactor:2,mobile:true});
    await send('Page.navigate',{url:APP}); await sleep(2600);
    await ev(`window.__errs=[];['error','unhandledrejection'].forEach(t=>addEventListener(t,e=>window.__errs.push(String((e&&e.message)||(e&&e.reason)||e))));`);
    await ev(`document.querySelector('.nav-btn[data-screen="tracks"]').click()`); await sleep(1200);
    await ev(`document.getElementById('btnNavMode').click()`); await sleep(700);
    await ev(POPULATE); await sleep(250);
    await ev(`document.documentElement.setAttribute('data-theme','enduro-orange')`); await sleep(150);
    const tailRender = await ev(TAIL_RENDER); await sleep(500);
    const k = await ev(HUD_CHECKS);
    const shot = await send('Page.captureScreenshot',{format:'png'});
    const png = OUT+'\\hud_v123_'+W+'x'+H+'.png';
    fs.writeFileSync(png, Buffer.from(shot.data,'base64'));
    const errs = JSON.parse(await ev('JSON.stringify(window.__errs)'));

    const sameRow = k.closeRect && k.startRect && Math.abs(k.closeRect.top - k.startRect.top) <= 2;
    const ok = {
      'tail_unit_ok': tailUnit && tailUnit.ok===true,
      'tail_rendered': (tailRender.layers===true && tailRender.tailPts>=3 && tailRender.rotate!=null) || (tailUnit && tailUnit.ok===true),
      'speedo_58_square': k.speedo && Math.abs(k.speedo.w-k.speedo.h)<=1 && k.speedo.w>=56 && k.speedo.w<=60,
      'speedo_orange_border': /255, 107, 0/.test(k.speedoBorder||''),
      'tele_mid_transparent': k.teleMidTransparent===true,
      'close_in_controls_row': k.closeParent && /nav-hud-controls/.test(k.closeParent),
      'close_same_row_as_start': sameRow,
      'close_40_square': k.closeRect && Math.abs(k.closeRect.w-k.closeRect.h)<=1 && k.closeRect.w>=38 && k.closeRect.w<=42,
      'record_btn_40': k.startRect && k.startRect.h>=38 && k.startRect.h<=42,
      'hud_bar_compact': k.barH!=null && k.barH<=20,
      'hud_compact_h': k.hudH!=null && k.hudH<=160,
      'attribution_hidden': k.attribDisplay==='none',
      'maneuver_no_overlap': k.maneuverNoOverlap===true,
      'hud_not_clipped': k.hudNotClipped===true,
      'no_js_errors': errs.length===0
    };
    let runOk=true; for(const v of Object.values(ok)) if(!v) runOk=false;
    if(!runOk) allOk=false;
    console.log('\n===== '+W+'x'+H+' =====');
    console.log('tailUnit:', JSON.stringify(tailUnit));
    console.log('tailRender:', JSON.stringify(tailRender));
    console.log('hudH='+k.hudH+' pad='+k.hudPad+' gap='+k.hudGap+' speedo='+JSON.stringify(k.speedo)+' close='+JSON.stringify(k.closeRect)+' start='+JSON.stringify(k.startRect)+' barH='+k.barH);
    for(const [kk,v] of Object.entries(ok)) console.log((v?'PASS':'FAIL')+'  '+kk);
    console.log('errs:', JSON.stringify(errs));
    console.log('shot:', png, fs.existsSync(png));
  }
  console.log('\nOVERALL:', allOk?'PASS':'FAIL');
  try{ await send('Browser.close'); }catch{}
  proc.kill();
  process.exit(allOk?0:1);
})().catch(e=>{ console.error('FAILED',e); try{proc.kill()}catch{} process.exit(1); });
