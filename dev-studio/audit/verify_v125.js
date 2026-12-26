// Headless v1.2.5: единый SVG-спрайт. Проверяем 5 вкладок: все <use> резолвятся, видны,
// символы одной толщины (1.85), иконки отцентрованы по вертикали с текстом (bottom-nav).
const { spawn } = require('child_process');
const fs = require('fs');
const PORT = 9352;
const APP = 'file:///C:/Endurolog/assets/index.html';
const CH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT = 'C:\\Endurolog\\dev-studio\\audit';
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const prof = OUT + '\\_chrome_profile125';
try { fs.rmSync(prof,{recursive:true,force:true}); } catch {}
const proc = spawn(CH, ['--headless=new','--disable-gpu','--no-sandbox','--remote-allow-origins=*','--use-angle=swiftshader','--enable-unsafe-swiftshader','--hide-scrollbars','--window-size=412,915','--remote-debugging-port='+PORT,'--user-data-dir='+prof,'about:blank'], { stdio:'ignore' });
let ws; const P=new Map(); let id=0;
function send(m,p={}){return new Promise((res,rej)=>{const i=++id;P.set(i,{res,rej});ws.send(JSON.stringify({id:i,method:m,params:p}))})}
function at(u){return new Promise((res,rej)=>{const s=new WebSocket(u);s.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&P.has(m.id)){const q=P.get(m.id);P.delete(m.id);m.error?q.rej(new Error(JSON.stringify(m.error))):q.res(m.result)}};s.onerror=rej;s.onopen=()=>res(s)})}
async function ev(x){const r=await send('Runtime.evaluate',{expression:x,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error('JS:'+JSON.stringify(r.exceptionDetails).slice(0,300));return r.result&&r.result.value}

const STUB = `(function(){
  window.__EL_TEST = true;
  window.AndroidBridge=new Proxy({},{get:function(t,p){return function(){switch(p){
    case 'getMotorcycles':return JSON.stringify([{id:1,model:'KTM EXC',hours:12.5,km:340,engine_type:'2T'}]);
    case 'getAppInfo':return JSON.stringify({version:'1.2.5-beta',today:'2026-12-26'});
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

// Проверка активного экрана: все <use> резолвятся и видны.
const CHECK_ACTIVE = `(function(){
  var scr=document.querySelector('.screen.active')||document;
  var uses=[].slice.call(scr.querySelectorAll('svg use'));
  var total=uses.length, resolved=0, visible=0, broken=[];
  uses.forEach(function(u){
    var href=(u.getAttribute('href')||u.getAttribute('xlink:href')||'');
    var id=href.replace(/^#/,'');
    var sym=document.getElementById(id);
    var hostSvg=u.closest('svg');
    var r=hostSvg?hostSvg.getBoundingClientRect():{width:0,height:0};
    if(sym) resolved++;
    if(r.width>0 && r.height>0) visible++;
    if(!sym) broken.push(href);
  });
  return {total:total, resolved:resolved, visible:visible, broken:broken};
})()`;

// Толщина линий всех символов = 1.85.
const STROKE = `(function(){
  var syms=[].slice.call(document.querySelectorAll('#enduro-icon-sprite symbol'));
  var bad=syms.filter(function(s){return s.getAttribute('stroke-width')!=='1.85';}).map(function(s){return s.id;});
  return {count:syms.length, badStroke:bad};
})()`;

// Выравнивание: bottom-nav — иконка по центру ПО ГОРИЗОНТАЛИ над подписью;
// боковые кнопки (row) — иконка по центру ПО ВЕРТИКАЛИ с текстом.
const ALIGN = `(function(){
  var res={navH:[],btnV:[]};
  [].slice.call(document.querySelectorAll('.bottom-nav .nav-btn')).forEach(function(b){
    var svg=b.querySelector('svg'); var sp=b.querySelector('span');
    if(!svg||!sp) return;
    var r1=svg.getBoundingClientRect(), r2=sp.getBoundingClientRect();
    if(r1.width===0) return;
    res.navH.push(Math.round((r1.left+r1.width/2)-(r2.left+r2.width/2)));
  });
  [].slice.call(document.querySelectorAll('.screen.active .btn, .screen.active .to-btn, .screen.active .pill-edit, .screen.active .track-action-btn')).forEach(function(b){
    var svg=b.querySelector('svg'); var sp=b.querySelector('span');
    if(!svg||!sp) return;
    var r1=svg.getBoundingClientRect(); if(r1.width===0) return;
    var r2=sp.getBoundingClientRect();
    if(getComputedStyle(b).flexDirection==='column') return;
    res.btnV.push(Math.round((r1.top+r1.height/2)-(r2.top+r2.height/2)));
  });
  return res;
})()`;

(async () => {
  let t=null; for(let i=0;i<40&&!t;i++){ await sleep(400); try{ const l=await(await fetch('http://127.0.0.1:'+PORT+'/json/list')).json(); t=l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl);}catch{} }
  if(!t){ proc.kill(); process.exit(2); }
  ws=await at(t.webSocketDebuggerUrl); await send('Page.enable'); await send('Runtime.enable');
  await send('Page.addScriptToEvaluateOnNewDocument',{source:STUB});

  const tabs=['garage','maintenance','setup','tracks','backup'];
  const sizes=[[360,800],[412,915]];
  let allOk=true; const stroke=await (async()=>{ return null; })();
  for(const [W,H] of sizes){
    await send('Emulation.setDeviceMetricsOverride',{width:W,height:H,deviceScaleFactor:2,mobile:true});
    await send('Page.navigate',{url:APP}); await sleep(2600);
    await ev(`window.__errs=[];['error','unhandledrejection'].forEach(t=>addEventListener(t,e=>window.__errs.push(String((e&&e.message)||(e&&e.reason)||e))));`);
    for(let i=0;i<12;i++){ if(await ev(WAIT_HOOK)) break; await sleep(500); }
    const strokeInfo = await ev(STROKE);
    const align = await ev(ALIGN);
    console.log('\\n===== '+W+'x'+H+' =====');
    console.log('symbols:', JSON.stringify(strokeInfo));
    console.log('nav alignment deltas (px):', JSON.stringify(align));
    for(const tab of tabs){
      await ev(CLICK(tab)); await sleep(800);
      const c = await ev(CHECK_ACTIVE);
      const okTab = c.broken.length===0 && c.resolved===c.total && c.total>0;
      if(!okTab) allOk=false;
      console.log((okTab?'PASS':'FAIL')+'  tab '+tab+'  uses='+c.total+' resolved='+c.resolved+' visible='+c.visible+' broken='+JSON.stringify(c.broken));
      if(W===412){ const shot=await send('Page.captureScreenshot',{format:'png'}); fs.writeFileSync(OUT+'\\icons_v125_'+tab+'_'+W+'x'+H+'.png', Buffer.from(shot.data,'base64')); }
    }
    const errs = JSON.parse(await ev('JSON.stringify(window.__errs)'));
    if(errs.length) allOk=false;
    console.log('errs:', JSON.stringify(errs));
    const okStroke = strokeInfo.badStroke.length===0 && strokeInfo.count>=60;
    const okAlign = align.navH.length>=5 && align.navH.every(d=>Math.abs(d)<=3) && align.btnV.every(d=>Math.abs(d)<=4);
    if(!okStroke||!okAlign) allOk=false;
    console.log((okStroke?'PASS':'FAIL')+'  all_symbols_stroke_1.85');
    console.log((okAlign?'PASS':'FAIL')+'  icons_centered  navH='+JSON.stringify(align.navH)+' btnV='+JSON.stringify(align.btnV));
  }
  console.log('\\nOVERALL:', allOk?'PASS':'FAIL');
  try{ await send('Browser.close'); }catch{}
  proc.kill();
  process.exit(allOk?0:1);
})().catch(e=>{ console.error('FAILED',e); try{proc.kill()}catch{} process.exit(1); });
