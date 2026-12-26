// Headless-проверка v1.0.2: слои (CyclOSM/ESRI Топо), квадратная кнопка стиля, VersaTiles-запрос.
const { spawn } = require('child_process');
const fs = require('fs');
const PORT = 9340;
const APP_URL = 'file:///C:/Endurolog/assets/index.html';
const CHROME = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe','C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find(p=>fs.existsSync(p));
if (!CHROME) { console.error('no chrome'); process.exit(2); }
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const PROFILE = 'C:\\Endurolog\\dev-studio\\audit\\_chrome_profile4';
try { fs.rmSync(PROFILE,{recursive:true,force:true}); } catch {}
const proc = spawn(CHROME, ['--headless=new','--disable-gpu','--no-sandbox','--remote-allow-origins=*','--use-angle=swiftshader','--enable-unsafe-swiftshader','--hide-scrollbars','--remote-debugging-port='+PORT,'--user-data-dir='+PROFILE,'about:blank'], { stdio:'ignore' });
let ws; const pending=new Map(); let id=0; const netUrls=[];
function send(m,p={}){ return new Promise((res,rej)=>{ const i=++id; pending.set(i,{res,rej}); ws.send(JSON.stringify({id:i,method:m,params:p})); }); }
function attach(u){ return new Promise((res,rej)=>{ const s=new WebSocket(u); s.onmessage=e=>{ const m=JSON.parse(e.data); if(m.method==='Network.requestWillBeSent'){ const u2=m.params&&m.params.request&&m.params.request.url; if(u2) netUrls.push(u2); } if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id); m.error?p.rej(new Error(JSON.stringify(m.error))):p.res(m.result);} }; s.onerror=rej; s.onopen=()=>res(s); }); }
async function ev(expr){ const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true}); if(r.exceptionDetails) throw new Error('JS:'+JSON.stringify(r.exceptionDetails).slice(0,300)); return r.result.value; }

const STACK = `(function(){
  const st=document.querySelector('.map-ctrl-stack'); if(!st) return {error:'no stack'};
  const tog=st.querySelector('.el-layer-toggle'); const panel=st.querySelector('.el-layer-panel'); const sb=st.querySelector('.el-style-btn');
  const tr=tog.getBoundingClientRect(), pr=panel.getBoundingClientRect(), sr=sb.getBoundingClientRect();
  const zoom=document.querySelector('.maplibregl-ctrl-top-right'); const zr=zoom?zoom.getBoundingClientRect():{left:99999};
  const btns=[...panel.querySelectorAll('.el-layer-btn')];
  return { open:st.classList.contains('open'),
    tog:{w:Math.round(tr.width),h:Math.round(tr.height)},
    panelVis:getComputedStyle(panel).visibility, panelLeft:Math.round(pr.left), panelRight:Math.round(pr.right), panelBottom:Math.round(pr.bottom), panelW:Math.round(pr.width),
    btnCount:btns.length, labels:btns.map(b=>b.textContent.trim()),
    sb:{w:Math.round(sr.width),h:Math.round(sr.height),text:sb.textContent.trim(),hasSvg:!!sb.querySelector('svg'),dataStyle:sb.getAttribute('data-style'),top:Math.round(sr.top),left:Math.round(sr.left),right:Math.round(sr.right),bottom:Math.round(sr.bottom)},
    togBottom:Math.round(tr.bottom), zoomLeft:Math.round(zr.left), vh:window.innerHeight, vw:window.innerWidth,
    panelRightOfBtn: pr.left>=tr.right-2, panelFits: pr.right<=window.innerWidth+1 && pr.bottom<=window.innerHeight+1,
    noZoom: pr.right<=zr.left+1, sbBelow: sr.top>=tr.bottom-2, sbWithin: sr.right<=window.innerWidth+1 && sr.bottom<=window.innerHeight+1
  };
})()`;
const OPENPANEL = `(function(){document.querySelector('.el-layer-toggle').click();return 'ok';})()`;
const CLICKVECTOR = `(function(){const b=[...document.querySelectorAll('.el-layer-panel .el-layer-btn')].find(x=>x.textContent.trim()==='Enduro Вектор');if(b){b.click();return 'ok';}return 'nobtn';})()`;
const CLICKSB = `(function(){const s=document.querySelector('.el-style-btn');const before=s.innerHTML;s.click();return {before:before,after:s.innerHTML,ds:s.getAttribute('data-style')};})()`;

(async () => {
  let t=null; for(let i=0;i<40&&!t;i++){ await sleep(400); try{ const l=await (await fetch('http://127.0.0.1:'+PORT+'/json/list')).json(); t=l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl);}catch{} }
  if(!t){ proc.kill(); process.exit(2); }
  ws=await attach(t.webSocketDebuggerUrl); await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');

  const R={};
  for (const [name,dim] of Object.entries({portrait:{w:412,h:915}, landscape:{w:915,h:412}})) {
    await send('Emulation.setDeviceMetricsOverride',{width:dim.w,height:dim.h,deviceScaleFactor:2,mobile:true});
    await send('Page.navigate',{url:APP_URL}); await sleep(2400);
    await ev(`window.__errs=[];['error','unhandledrejection'].forEach(t=>addEventListener(t,e=>window.__errs.push(String((e&&e.message)||(e&&e.reason)||e))));`);
    await ev(`document.querySelector('.nav-btn[data-screen="tracks"]').click()`); await sleep(1200);
    const collapsed = await ev(STACK);
    await ev(OPENPANEL); await sleep(300);
    const expanded = await ev(STACK);
    // клик по Enduro Вектор -> VersaTiles
    netUrls.length=0;
    await ev(CLICKVECTOR); await sleep(2600);
    const afterVec = await ev(STACK);
    const sbClick = await ev(CLICKSB); await sleep(400);
    const toast = await ev(`[...document.querySelectorAll('div')].some(d=>/Стиль карты:/.test(d.textContent||''))`);
    const errs = JSON.parse(await ev(`JSON.stringify(window.__errs)`));
    R[name]={collapsed,expanded,afterVec,sbClick,toast,errs,vsRequested: netUrls.some(u=>/versatiles\.org/.test(u)), osmOrCyclosmRequested: netUrls.some(u=>/cyclosm|tile\.openstreetmap/.test(u))};
  }

  const NEED=['Enduro Вектор','OSM','Топо (CyclOSM)','ESRI Топо','Google Спутник','ESRI Спутник','Я.Схема','Я.Спутник'];
  const c=R.portrait.collapsed, e=R.portrait.expanded, av=R.portrait.afterVec, sb=R.portrait.sbClick;
  const checks = {
    'layers_8_correct': e.btnCount===8 && e.labels.join('|')===NEED.join('|'),
    'no_opentopo_label': !e.labels.some(x=>/Рельеф/.test(x)),
    'panel_expand_right_fits': e.panelRightOfBtn && e.panelFits && e.noZoom,
    'style_btn_square_30': c.sb.w===30 && c.sb.h===30 && c.sb.hasSvg && c.sb.text==='',
    'style_btn_below_toggle': c.sbBelow && c.sbWithin,
    'style_cycles_icon': sb.before && sb.after && sb.before!==sb.after && sb.ds==='nightradar',
    'vector_click_no_err': R.portrait.errs.length===0,
    'versatiles_requested': R.portrait.vsRequested===true,
    'landscape_fits': R.landscape.expanded.panelFits && R.landscape.expanded.noZoom && R.landscape.collapsed.sbWithin,
    'no_js_errors': R.portrait.errs.length===0 && R.landscape.errs.length===0,
  };
  console.log('portrait.expanded:', JSON.stringify({btnCount:e.btnCount,labels:e.labels,panelRight:e.panelRight,zoomLeft:e.zoomLeft,panelFits:e.panelFits,noZoom:e.noZoom}));
  console.log('style_btn(collapsed):', JSON.stringify(c.sb));
  console.log('afterVec active:', av.btns? undefined : undefined, 'sbClick ds:', sb.ds, 'iconChanged:', sb.before!==sb.after);
  console.log('vsRequested(portrait):', R.portrait.vsRequested, '| osmOrCyclosm:', R.portrait.osmOrCyclosmRequested, '| errs:', JSON.stringify(R.portrait.errs));
  console.log('landscape panel:', JSON.stringify({right:R.landscape.expanded.panelRight,zoomLeft:R.landscape.expanded.zoomLeft,fits:R.landscape.expanded.panelFits}));
  let allOk=true; console.log('--- CHECKS ---');
  for(const [k,v] of Object.entries(checks)){ if(!v) allOk=false; console.log((v?'PASS':'FAIL')+'  '+k); }
  console.log('OVERALL:', allOk?'PASS':'FAIL');
  try{ await send('Browser.close'); }catch{}
  proc.kill();
  process.exit(allOk?0:1);
})().catch(e=>{ console.error('FAILED',e); try{proc.kill();}catch{} process.exit(1); });
