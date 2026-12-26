const {spawn}=require('child_process');
const PORT=9361;
const APP='file:///C:/Endurolog/assets/index.html';
const CH='C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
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
(async()=>{
  const p=spawn(CH,['--headless=new','--disable-gpu','--no-sandbox','--remote-allow-origins=*','--remote-debugging-port='+PORT,'--user-data-dir=C:\\Endurolog\\dev-studio\\audit\\_probe','about:blank'],{stdio:'ignore'});
  let ws;const P=new Map();let id=0;
  function send(m,pp={}){return new Promise((res)=>{const i=++id;P.set(i,{res});ws.send(JSON.stringify({id:i,method:m,params:pp}))})}
  function at(u){return new Promise(res=>{const s=new WebSocket(u);s.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&P.has(m.id)){P.get(m.id).res(m.result)}};s.onopen=()=>res(s)})}
  let t=null;for(let i=0;i<30&&!t;i++){await sleep(400);try{const l=await(await fetch('http://127.0.0.1:'+PORT+'/json/list')).json();t=l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)}catch{}}
  ws=await at(t.webSocketDebuggerUrl);await send('Page.enable');await send('Runtime.enable');
  await send('Page.addScriptToEvaluateOnNewDocument',{source:STUB});
  await send('Page.navigate',{url:APP});await sleep(3200);
  const r=await send('Runtime.evaluate',{expression:'JSON.stringify({flag:typeof window.__EL_TEST,el:typeof window.__EL,keys:window.__EL?Object.keys(window.__EL):null,bat:window.__EL?typeof window.__EL.buildArrowTail:null,ut:window.__EL?typeof window.__EL.updateTurnArrow:null})',returnByValue:true});
  console.log('RESULT:',r.result.value);
  await send('Browser.close');p.kill();process.exit(0);
})().catch(e=>{console.error('ERR',e);process.exit(1)});
