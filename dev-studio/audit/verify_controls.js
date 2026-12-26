// Headless-проверка сворачиваемого переключателя слоёв и мини-пили стилей (Chrome CDP, Node 22).
const { spawn } = require('child_process');
const fs = require('fs');
const PORT = 9339;
const APP_URL = 'file:///C:/Endurolog/assets/index.html';
const CHROME = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe','C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find(p=>fs.existsSync(p));
if (!CHROME) { console.error('no chrome'); process.exit(2); }
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const PROFILE = 'C:\\Endurolog\\dev-studio\\audit\\_chrome_profile3';
try { fs.rmSync(PROFILE,{recursive:true,force:true}); } catch {}
const proc = spawn(CHROME, ['--headless=new','--disable-gpu','--no-sandbox','--remote-allow-origins=*','--use-angle=swiftshader','--enable-unsafe-swiftshader','--hide-scrollbars','--remote-debugging-port='+PORT,'--user-data-dir='+PROFILE,'about:blank'], { stdio:'ignore' });
let ws; const pending=new Map(); let id=0;
function send(m,p={}){ return new Promise((res,rej)=>{ const i=++id; pending.set(i,{res,rej}); ws.send(JSON.stringify({id:i,method:m,params:p})); }); }
function attach(u){ return new Promise((res,rej)=>{ const s=new WebSocket(u); s.onmessage=e=>{ const m=JSON.parse(e.data); if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id); m.error?p.rej(new Error(JSON.stringify(m.error))):p.res(m.result);} }; s.onerror=rej; s.onopen=()=>res(s); }); }
async function ev(expr){ const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true}); if(r.exceptionDetails) throw new Error('JS:'+JSON.stringify(r.exceptionDetails).slice(0,300)); return r.result.value; }

const OPEN = `(function(){const t=document.querySelector('.el-layer-toggle'); if(!t) return 'no-toggle'; t.click(); return 'ok';})()`;
const STACK = `(function(){
  const st=document.querySelector('.map-ctrl-stack'); if(!st) return {error:'no stack'};
  const tog=st.querySelector('.el-layer-toggle'); const panel=st.querySelector('.el-layer-panel'); const pill=st.querySelector('.el-style-pill');
  const tr=tog.getBoundingClientRect(), pr=panel.getBoundingClientRect(), pl=pill.getBoundingClientRect();
  const zoom=document.querySelector('.maplibregl-ctrl-top-right'); const zr=zoom?zoom.getBoundingClientRect():{left:99999};
  const btns=[...panel.querySelectorAll('.el-layer-btn')];
  return {
    open: st.classList.contains('open'),
    tog:{w:Math.round(tr.width),h:Math.round(tr.height)},
    panelVis: getComputedStyle(panel).visibility, panelOpacity: getComputedStyle(panel).opacity,
    panelLeft:Math.round(pr.left), panelTop:Math.round(pr.top), panelRight:Math.round(pr.right), panelBottom:Math.round(pr.bottom), panelW:Math.round(pr.width), panelH:Math.round(pr.height),
    togRight:Math.round(tr.right), togBottom:Math.round(tr.bottom),
    btnCount:btns.length, btns:btns.map(b=>b.textContent.trim()),
    activeLayer:(btns.find(b=>b.classList.contains('active'))||{}).textContent,
    pillVis:getComputedStyle(pill).visibility, pillTop:Math.round(pl.top), pillLeft:Math.round(pl.left), pillH:Math.round(pl.height), pillLabel:(pill.querySelector('.el-style-label')||{}).textContent,
    zoomLeft:Math.round(zr.left), vh:window.innerHeight, vw:window.innerWidth,
    panelRightOfButton: pr.left >= tr.right - 2,
    panelWithinView: pr.right <= window.innerWidth+1 && pr.bottom <= window.innerHeight+1,
    noZoomOverlap: pr.right <= zr.left + 1,
    pillBelowButton: pl.top >= tr.bottom - 2
  };
})()`;
const CLICK_LAYER = `(function(name){const b=[...document.querySelectorAll('.el-layer-panel .el-layer-btn')].find(x=>x.textContent.trim()===name); if(!b) return 'nobtn'; b.click(); return 'ok';})`;
const CLICK_PILL = `(function(){const p=document.querySelector('.el-style-pill'); p.click(); return (p.querySelector('.el-style-label')||{}).textContent;})()`;
const LSCONN = `(function(){return {ms:localStorage.getItem('mapVisualStyle'), bl:localStorage.getItem('endurolog_base_layer')};})()`;

(async () => {
  let t=null; for(let i=0;i<40&&!t;i++){ await sleep(400); try{ const l=await (await fetch('http://127.0.0.1:'+PORT+'/json/list')).json(); t=l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl);}catch{} }
  if(!t){ proc.kill(); process.exit(2); }
  ws=await attach(t.webSocketDebuggerUrl); await send('Page.enable'); await send('Runtime.enable');

  const results={};
  for (const [name,dim] of Object.entries({portrait:{w:412,h:915}, landscape:{w:915,h:412}})) {
    await send('Emulation.setDeviceMetricsOverride',{width:dim.w,height:dim.h,deviceScaleFactor:2,mobile:true});
    await send('Page.navigate',{url:APP_URL}); await sleep(2400);
    await ev(`window.__errs=[];['error','unhandledrejection'].forEach(t=>addEventListener(t,e=>window.__errs.push(String((e&&e.message)||(e&&e.reason)||e))));`);
    await ev(`document.querySelector('.nav-btn[data-screen="tracks"]').click()`); await sleep(1200);
    const collapsed = await ev(STACK);
    await ev(OPEN); await sleep(350);
    const expanded = await ev(STACK);
    // выбрать спутник (растр) -> панель должна свернуться
    await ev(`${CLICK_LAYER}('Google Спутник')`); await sleep(300);
    const afterLayer = await ev(STACK);
    // клик по пиле -> цикл стиля + авто-вкл Enduro Вектор
    const pillLabel1 = await ev(CLICK_PILL); await sleep(400);
    const afterPill = await ev(STACK);
    const conn = await ev(LSCONN);
    const toast = await ev(`[...document.querySelectorAll('div')].some(d=>/Стиль карты:/.test(d.textContent||''))`);
    const errs = JSON.parse(await ev(`JSON.stringify(window.__errs)`));
    results[name]={collapsed,expanded,afterLayer,afterPill,conn,pillLabel1,toast,errs};
  }

  // Логика проверки
  const c=results.portrait.collapsed, e=results.portrait.expanded, al=results.portrait.afterLayer, ap=results.portrait.afterPill;
  const seq=[]; // цикл пили по 4 кликам (портрет)
  const checks = {
    'collapsed_default': c.open===false && c.panelVis==='hidden' && c.tog.w===34 && c.tog.h===34 && c.pillVis==='visible' && c.pillBelowButton,
    'expand_right': e.open===true && e.panelVis==='visible' && e.panelOpacity==='1' && e.panelRightOfButton,
    'seven_layers': e.btnCount===7 && e.btns.join('|')==='Enduro Вектор|OSM|Рельеф|Google Спутник|ESRI Спутник|Я.Схема|Я.Спутник',
    'panel_compact_fits': e.panelWithinView && e.noZoomOverlap && e.panelW < e.vw*0.7,
    'pill_hidden_when_open': e.pillVis==='hidden',
    'autocollapse_on_select': al.open===false && al.activeLayer && al.activeLayer.trim()==='Google Спутник',
    'pill_autovector': ap.activeLayer && ap.activeLayer.trim()==='Enduro Вектор' && ap.conn===undefined,
    'toast_shown': results.portrait.toast===true,
    'no_js_errors': results.portrait.errs.length===0 && results.landscape.errs.length===0,
    'landscape_fits': results.landscape.expanded.panelWithinView && results.landscape.expanded.noZoomOverlap && results.landscape.collapsed.pillBelowButton,
  };
  // отдельные проверки для localStorage
  checks['ls_sync'] = results.portrait.conn.ms && ['garmin','nightradar','tactical','classic'].includes(results.portrait.conn.ms);
  checks['pill_cycles_label'] = ['Garmin','Радар','Тактика','OSM'].includes(results.portrait.pillLabel1);

  console.log('portrait.collapsed:', JSON.stringify(c));
  console.log('portrait.expanded :', JSON.stringify({open:e.open,panelVis:e.panelVis,panelRightOfButton:e.panelRightOfButton,btnCount:e.btnCount,panelW:e.panelW,panelRight:e.panelRight,zoomLeft:e.zoomLeft,pillVis:e.pillVis}));
  console.log('afterLayer.active :', al.activeLayer, '| open:', al.open);
  console.log('afterPill.active  :', ap.activeLayer, '| pillLabel1:', results.portrait.pillLabel1, '| ls:', JSON.stringify(results.portrait.conn));
  console.log('landscape.panel   :', JSON.stringify({right:results.landscape.expanded.panelRight,zoomLeft:results.landscape.expanded.zoomLeft,fits:results.landscape.expanded.panelWithinView,noZoom:results.landscape.expanded.noZoomOverlap}));
  let allOk=true;
  console.log('--- CHECKS ---');
  for(const [k,v] of Object.entries(checks)){ if(!v) allOk=false; console.log((v?'PASS':'FAIL')+'  '+k); }
  console.log('OVERALL:', allOk?'PASS':'FAIL');
  try{ await send('Browser.close'); }catch{}
  proc.kill();
  process.exit(allOk?0:1);
})().catch(e=>{ console.error('FAILED',e); try{proc.kill();}catch{} process.exit(1); });
