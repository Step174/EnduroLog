// Headless v1.2.7 @360x800: телеметрия Треков (00:00:00 и ДИСТАНЦИЯ не обрезаются) + нижний таббар (подписи целиком).
const { spawn } = require('child_process');
const fs = require('fs');
const PORT = 9354;
const APP = 'file:///C:/Endurolog/assets/index.html';
const CH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT = 'C:\\Endurolog\\dev-studio\\audit';
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const prof = OUT + '\\_chrome_profile127';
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
    case 'getAppInfo':return JSON.stringify({version:'1.2.7-beta',today:'2026-12-26'});
    case 'getTrackState':return '{}';
    case 'getTracks':return '[]';
    case 'getMaintenance':return '[]';
    default:return '';
  }}}});
})();`;
const WAIT_HOOK = `!!(window.__EL && window.__EL.state)`;

const CHECK = `(function(){
  var items=[].slice.call(document.querySelectorAll('.track-telemetry-item'));
  var cards = items.map(function(it){
    var ir=it.getBoundingClientRect();
    var lab=it.querySelector('.track-telemetry-label'); var str=it.querySelector('strong');
    var lr=lab.getBoundingClientRect(), sr=str.getBoundingClientRect();
    return { label:lab.textContent, value:str.textContent,
      labelFits: lab.scrollWidth <= lab.clientWidth + 1,
      labelRightInside: Math.round(lr.right) <= Math.round(ir.right)+1,
      valueRightInside: Math.round(sr.right) <= Math.round(ir.right)+1,
      valueOverflowPx: Math.round(sr.right - ir.right),
      labScrollW: lab.scrollWidth, labClientW: lab.clientWidth };
  });
  var nav=document.querySelector('.bottom-nav'); var nr=nav.getBoundingClientRect();
  var spans=[].slice.call(document.querySelectorAll('.bottom-nav .nav-btn span'));
  var navLabels = spans.map(function(sp){ var r=sp.getBoundingClientRect(); return { t:sp.textContent, bottomInsideNav: Math.round(r.bottom) <= Math.round(nr.bottom)+1, roomBelow: Math.round(nr.bottom - r.bottom) }; });
  return { innerH: window.innerHeight, navBottom: Math.round(nr.bottom), navFullyVisible: nr.bottom <= window.innerHeight+1, cards:cards, navLabels:navLabels };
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
  await ev(`(function(){var b=document.querySelector('.nav-btn[data-screen="tracks"]');if(b)b.click();})()`); await sleep(900);
  const c = await ev(CHECK);
  await ev(`document.documentElement.setAttribute('data-theme','enduro-orange')`); await sleep(150);
  const shot = await send('Page.captureScreenshot',{format:'png'});
  fs.writeFileSync(OUT+'\\tracktelemetry_v127_360x800.png', Buffer.from(shot.data,'base64'));
  const errs = JSON.parse(await ev('JSON.stringify(window.__errs)'));

  const distCard = c.cards.find(x=>x.label==='ДИСТАНЦИЯ');
  const timeCard = c.cards.find(x=>x.value==='00:00:00');
  const ok = {
    'values_inside_all_cards': c.cards.every(x=>x.valueRightInside),
    'time_00_00_00_fits': !!timeCard && timeCard.valueRightInside && timeCard.valueOverflowPx<=0,
    'distance_label_not_truncated': !!distCard && distCard.labelFits && distCard.labelRightInside,
    'all_labels_fit': c.cards.every(x=>x.labelFits && x.labelRightInside),
    'nav_fully_visible': c.navFullyVisible===true,
    'nav_labels_inside': c.navLabels.every(x=>x.bottomInsideNav && x.roomBelow>=5),
    'no_js_errors': errs.length===0
  };
  console.log('innerH:', c.innerH, 'navBottom:', c.navBottom);
  console.log('cards:', JSON.stringify(c.cards,null,0));
  console.log('navLabels:', JSON.stringify(c.navLabels));
  console.log('errs:', JSON.stringify(errs));
  let allOk=true; for(const [k,v] of Object.entries(ok)){ console.log((v?'PASS':'FAIL')+'  '+k); if(!v) allOk=false; }
  console.log('shot:', fs.existsSync(OUT+'\\tracktelemetry_v127_360x800.png'));
  console.log('\\nOVERALL:', allOk?'PASS':'FAIL');
  try{ await send('Browser.close'); }catch{}
  proc.kill();
  process.exit(allOk?0:1);
})().catch(e=>{ console.error('FAILED',e); try{proc.kill()}catch{} process.exit(1); });
