// Headless layer-switcher fit check via Chrome DevTools Protocol (Node 22, built-in WebSocket/fetch).
// Verifies the BaseLayerControl button list fits within the viewport (no clipping) in
// portrait and landscape, and that the new Google Спутник / Enduro Тактика layers are present.
const { spawn } = require('child_process');
const fs = require('fs');

const PORT = 9337;
const APP_URL = 'file:///C:/Endurolog/assets/index.html';
const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];
const chrome = CHROME_CANDIDATES.find(p => fs.existsSync(p));
if (!chrome) { console.error('No Chrome/Edge found'); process.exit(2); }

const sleep = ms => new Promise(r => setTimeout(r, ms));
const PROFILE = 'C:\\Endurolog\\dev-studio\\audit\\_chrome_profile';
try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}

const proc = spawn(chrome, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--remote-allow-origins=*',
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--hide-scrollbars',
  '--remote-debugging-port=' + PORT, '--user-data-dir=' + PROFILE, 'about:blank',
], { stdio: 'ignore' });

let ws, msgId = 0; const pending = new Map();
function send(method, params = {}, target) {
  return new Promise((resolve, reject) => {
    const id = ++msgId; pending.set(id, { resolve, reject });
    (target || ws).send(JSON.stringify({ id, method, params }));
  });
}
function attach(url) {
  return new Promise((resolve, reject) => {
    const s = new WebSocket(url);
    s.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(p.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
    };
    s.onerror = reject; s.onopen = () => resolve(s);
  });
}
async function evaljs(session, expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session);
  if (r.exceptionDetails) throw new Error('JS exception: ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
  return r.result.value;
}

const MEASURE = `(function(){
  const groups = Array.from(document.querySelectorAll('.maplibregl-ctrl-group'));
  const ctrl = groups.find(g => Array.from(g.querySelectorAll('button')).some(b => b.textContent.includes('Рельеф')));
  if (!ctrl) return { error: 'base control not found', groups: groups.length };
  const cr = ctrl.getBoundingClientRect();
  const btns = Array.from(ctrl.querySelectorAll('button')).map(b => {
    const r = b.getBoundingClientRect();
    return { label: b.textContent.trim(), top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height) };
  });
  const vh = window.innerHeight;
  const internalOverflow = ctrl.scrollHeight - ctrl.clientHeight;
  const lastBottom = btns.length ? btns[btns.length-1].bottom : 0;
  return {
    viewport: { w: window.innerWidth, h: vh },
    control: { top: Math.round(cr.top), bottom: Math.round(cr.bottom), h: Math.round(cr.height) },
    count: btns.length,
    labels: btns.map(b => b.label),
    internalOverflowPx: internalOverflow,
    lastButtonBottom: lastBottom,
    fitsViewport: lastBottom <= vh + 1 && Math.round(cr.top) >= -1,
    noClip: internalOverflow <= 1 && lastBottom <= Math.round(cr.bottom) + 1,
    buttons: btns
  };
})()`;

const OPEN_TRACKS = `(function(){
  const b = document.querySelector('.nav-btn[data-screen="tracks"]');
  if (!b) return 'no-tracks-btn';
  b.click();
  return 'clicked';
})()`;

(async () => {
  let pageTarget = null;
  for (let i = 0; i < 40 && !pageTarget; i++) {
    await sleep(500);
    try {
      const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json();
      pageTarget = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
    } catch {}
  }
  if (!pageTarget) { console.error('No page target'); proc.kill(); process.exit(2); }
  ws = await attach(pageTarget.webSocketDebuggerUrl);
  await send('Page.enable');
  await send('Runtime.enable');

  const results = {};
  const configs = { portrait: { w: 412, h: 915 }, landscape: { w: 915, h: 412 } };
  for (const [name, dim] of Object.entries(configs)) {
    await send('Emulation.setDeviceMetricsOverride', { width: dim.w, height: dim.h, deviceScaleFactor: 2, mobile: true });
    await send('Page.navigate', { url: APP_URL });
    await sleep(2500);
    const open = await evaljs(ws, OPEN_TRACKS);
    await sleep(1200);
    const m = await evaljs(ws, MEASURE);
    m.openAction = open;
    results[name] = m;
  }

  fs.writeFileSync('C:\\Endurolog\\dev-studio\\audit\\layers_fit.json', JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));

  const need = ['Рельеф', 'Enduro Тактика', 'OSM', 'ESRI Спутник', 'Google Спутник', 'Я.Схема', 'Я.Спутник'];
  let ok = true;
  for (const name of Object.keys(results)) {
    const r = results[name];
    if (r.error) { ok = false; console.log(`[${name}] ERROR: ${r.error}`); continue; }
    const missing = need.filter(l => !r.labels.includes(l));
    const pass = r.fitsViewport && r.noClip && missing.length === 0;
    if (!pass) ok = false;
    console.log(`[${name}] buttons=${r.count} fitsViewport=${r.fitsViewport} noClip=${r.noClip} internalOverflow=${r.internalOverflowPx}px lastBottom=${r.lastButtonBottom}/${r.viewport.h} missing=[${missing.join(',')}] => ${pass ? 'PASS' : 'FAIL'}`);
  }
  try { await send('Browser.close'); } catch {}
  proc.kill();
  process.exit(ok ? 0 : 1);
})().catch(e => { console.error('FAILED', e); try { proc.kill(); } catch {} process.exit(1); });
