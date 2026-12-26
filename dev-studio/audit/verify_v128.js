// Headless v1.2.8 @360x800: зазор между текстом активной вкладки и оранжевым ::after-индикатором.
const { spawn } = require('child_process');
const fs = require('fs');
const PORT = 9355;
const APP = 'file:///C:/Endurolog/assets/index.html';
const CH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT = 'C:\\Endurolog\\dev-studio\\audit';
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const prof = OUT + '\\_chrome_profile128';
try { fs.rmSync(prof,{recursive:true,force:true}); } catch {}
const proc = spawn(CH, ['--headless=new','--disable-gpu','--no-sandbox','--remote-allow-origins=*','--use-angle=swiftshader','--enable-unsafe-swiftshader','--hide-scrollbars','--window-size=360,800','--remote-debugging-port='+PORT,'--user-data-dir='+prof,'about:blank'], { stdio:'ignore' });
let ws; const P=new Map(); let id=0;
function send(m,p={}){return new Promise((res,rej)=>{const i=++id;P.set(i,{res,rej});ws.send(JSON.stringify({id:i,method:m,params:p}))})}
function at(u){return new Promise((res,rej)=>{const s=new WebSocket(u);s.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&P.has(m.id)){const q=P.get(m.id);P.delete(m.id);m.error?q.rej(new Error(JSON.stringify(m.error))):q.res(m.result)}};s.onerror=rej;s.onopen=()=>res(s)})}
async function ev(x){const r=await send('Runtime.evaluate',{expression:x,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error('JS:'+JSON.stringify(r.exceptionDetails).slice(0,300));return r.result&&r.result.value}

const STUB = `(function(){
  window.__EL_TEST = true;
  window.AndroidBridge=new Proxy({},{get:function(t,p){return function(){switch(p){
    case 'getMotorcycles':return JSON.stringify([{id:1,model:'KTM',hours:12.5,km:340,engine_type:'4T'}]);
    case 'getAppInfo':return JSON.stringify({version:'1.2.8-beta',today:'2026-12-26'});
    default:return '';
  }}}});
})();`;

const MEASURE = `(function(){
  var btn=document.querySelector('.bottom-nav .nav-btn.active');
  if(!btn) return {err:'no active'};
  var sp=btn.querySelector('span');
  var br=btn.getBoundingClientRect(), sr=sp.getBoundingClientRect();
  var cs=getComputedStyle(btn,'::after');
  var ab=parseFloat(cs.bottom)||0, ah=parseFloat(cs.height)||0;
  var indicatorTopY = br.bottom - (ab + ah);
  var gap = indicatorTopY - sr.bottom;
  return { tab: sp.textContent, afterBottom: cs.bottom, afterHeight: cs.height, afterBg: cs.backgroundColor,
    btnBottom: Math.round(br.bottom), labelBottom: Math.round(sr.bottom),
    indicatorTop: Math.round(indicatorTopY), gap: Math.round(gap) };
})()`;

(async () => {
  let t=null; for(let i=0;i<40&&!t;i++){ await sleep(400); try{ const l=await(await fetch('http://127.0.0.1:'+PORT+'/json/list')).json(); t=l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl);}catch{} }
  if(!t){ proc.kill(); process.exit(2); }
  ws=await at(t.webSocketDebuggerUrl); await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride',{width:360,height:800,deviceScaleFactor:2,mobile:true});
  await send('Page.addScriptToEvaluateOnNewDocument',{source:STUB});
  await send('Page.navigate',{url:APP}); await sleep(2400);
  await ev(`window.__errs=[];['error','unhandledrejection'].forEach(t=>addEventListener(t,e=>window.__errs.push(String((e&&e.message)||(e&&e.reason)||e))));`);

  const results={};
  for(const tab of ['setup','tracks']){
    await ev(`(function(){var b=document.querySelector('.nav-btn[data-screen="${tab}"]');if(b)b.click();})()`); await sleep(600);
    await ev(`document.documentElement.setAttribute('data-theme','enduro-orange')`); await sleep(150);
    const m = await ev(MEASURE);
    results[tab]=m;
    const shot = await send('Page.captureScreenshot',{format:'png'});
    fs.writeFileSync(OUT+'\\navind_'+tab+'_360x800.png', Buffer.from(shot.data,'base64'));
    console.log(tab, JSON.stringify(m));
  }
  const errs = JSON.parse(await ev('JSON.stringify(window.__errs)'));
  const okSetup = results.setup && results.setup.gap>=5;
  const okTracks = results.tracks && results.tracks.gap>=5;
  console.log('errs:', JSON.stringify(errs));
  console.log((okSetup?'PASS':'FAIL')+'  setup_gap>=5');
  console.log((okTracks?'PASS':'FAIL')+'  tracks_gap>=5');
  console.log((errs.length===0?'PASS':'FAIL')+'  no_js_errors');
  const allOk = okSetup && okTracks && errs.length===0;
  console.log('\\nOVERALL:', allOk?'PASS':'FAIL');
  try{ await send('Browser.close'); }catch{}
  proc.kill();
  process.exit(allOk?0:1);
})().catch(e=>{ console.error('FAILED',e); try{proc.kill()}catch{} process.exit(1); });
