// Комплексная headless-проверка (Chrome CDP, Node 22):
//  A) реальное MapLibre принимает каждый векторный стиль (все слои применены, без spec-ошибок);
//  B) в приложении: список слоёв (7, первый «Enduro Вектор») помещается без обрезки в портрет/ландшафт;
//     в «Настройках» есть 4 карточки стиля карты; клик по «Enduro Вектор» не роняет JS.
const { spawn } = require('child_process');
const fs = require('fs');

const PORT = 9338;
const APP_URL = 'file:///C:/Endurolog/assets/index.html';
const CHROME = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find(p => fs.existsSync(p));
if (!CHROME) { console.error('no chrome'); process.exit(2); }

const sleep = ms => new Promise(r => setTimeout(r, ms));
const PRESETS = ['garmin', 'nightradar', 'tactical', 'classic'];
const styles = {};
for (const p of PRESETS) styles[p] = JSON.parse(fs.readFileSync('C:/Endurolog/dev-studio/audit/styles/' + p + '.json', 'utf8'));

// --- Harness HTML для проверки стиля реальным MapLibre ---
const harness = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="file:///C:/Endurolog/assets/maplibre-gl.css">
<script src="file:///C:/Endurolog/assets/maplibre-gl.js"></script></head><body><div id="m" style="width:800px;height:600px"></div>
<script>
window.__spec = {};
const STYLES = ${JSON.stringify(styles)};
const NET = /tile|glyph|sprite|image|Failed to fetch|NetworkError|net::|ERR_|getaddrinfo|load|network|abort/i;
async function testOne(preset){
  return new Promise((resolve)=>{
    const errs=[];
    let map;
    try {
      map = new maplibregl.Map({container:'m', style:STYLES[preset], center:[37.62,55.75], zoom:11, attributionControl:false});
    } catch(e){ resolve({preset, thrown:String(e.message||e)}); return; }
    map.on('error', e => errs.push((e && (e.error && e.error.message || e.message)) || String(e)));
    setTimeout(()=>{
      let applied=0, ids=[];
      try { const g=map.getStyle(); if(g && g.layers){ applied=g.layers.length; ids=g.layers.map(l=>l.id);} } catch(e){}
      const specErrs = errs.filter(m=>!NET.test(m));
      try{ map.remove(); }catch(e){}
      resolve({preset, applied, expected:STYLES[preset].layers.length, specErrs, allErrCount:errs.length});
    }, 1400);
  });
}
(async()=>{ for(const p of ${JSON.stringify(PRESETS)}){ window.__spec[p]=await testOne(p); await new Promise(r=>setTimeout(r,200)); } window.__specDone=true; })();
</script></body></html>`;
const harnessPath = 'C:/Endurolog/dev-studio/audit/_style_harness.html';
fs.writeFileSync(harnessPath, harness);

const PROFILE = 'C:\\Endurolog\\dev-studio\\audit\\_chrome_profile2';
try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
const proc = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-sandbox', '--remote-allow-origins=*',
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--hide-scrollbars',
  '--remote-debugging-port=' + PORT, '--user-data-dir=' + PROFILE, harnessPath], { stdio: 'ignore' });

let ws; const pending = new Map(); let msgId = 0;
function send(method, params = {}) { return new Promise((res, rej) => { const id = ++msgId; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); }); }
function attach(url) { return new Promise((res, rej) => { const s = new WebSocket(url); s.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); } }; s.onerror = rej; s.onopen = () => res(s); }); }
async function ev(expression) { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('JS: ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; }

const NEED = ['Enduro Вектор', 'OSM (Схема)', 'Рельеф (Topo)', 'Google Спутник', 'ESRI Спутник', 'Я.Схема', 'Я.Спутник'];
const MEASURE = `(function(){
  const groups=[...document.querySelectorAll('.maplibregl-ctrl-group')];
  const ctrl=groups.find(g=>[...g.querySelectorAll('button')].some(b=>b.textContent.includes('Enduro Вектор')));
  if(!ctrl) return {error:'no base ctrl'};
  const btns=[...ctrl.querySelectorAll('button')].map(b=>({label:b.textContent.trim(),r:b.getBoundingClientRect()}));
  const cr=ctrl.getBoundingClientRect(), vh=window.innerHeight;
  return {labels:btns.map(b=>b.label), count:btns.length,
    overflow:ctrl.scrollHeight-ctrl.clientHeight,
    lastBottom:btns.length?Math.round(btns[btns.length-1].r.bottom):0, vh:Math.round(vh),
    fits:btns.length?Math.round(btns[btns.length-1].r.bottom)<=vh+1:false};
})()`;

(async () => {
  let t = null;
  for (let i = 0; i < 40 && !t; i++) { await sleep(400); try { const l = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json(); t = l.find(x => x.type === 'page' && x.webSocketDebuggerUrl); } catch {} }
  if (!t) { proc.kill(); process.exit(2); }
  ws = await attach(t.webSocketDebuggerUrl);
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });

  // A) MapLibre spec validation (уже на загруженной harness-странице)
  for (let i = 0; i < 40; i++) { if (await ev('window.__specDone===true')) break; await sleep(500); }
  const spec = await ev('JSON.stringify(window.__spec)');
  const specObj = JSON.parse(spec);
  let specOk = true;
  console.log('=== A) MapLibre принимает векторные стили ===');
  for (const p of PRESETS) {
    const s = specObj[p] || {};
    const pass = !s.thrown && s.specErrs && s.specErrs.length === 0 && s.applied === s.expected;
    if (!pass) specOk = false;
    console.log(`  ${p}: applied=${s.applied}/${s.expected} specErrors=${(s.specErrs || []).length} thrown=${s.thrown || 'no'} => ${pass ? 'PASS' : 'FAIL'}`);
    if (s.specErrs && s.specErrs.length) console.log('    errors:', JSON.stringify(s.specErrs.slice(0, 3)));
  }

  // B) Реальное приложение
  await send('Emulation.setDeviceMetricsOverride', { width: 412, height: 915, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: APP_URL });
  await sleep(2500);
  await ev(`window.__errs=[];['error','unhandledrejection'].forEach(t=>addEventListener(t,e=>window.__errs.push(String((e&&e.message)||(e&&e.reason)||e))));`);
  await ev(`document.querySelector('.nav-btn[data-screen="tracks"]').click()`);
  await sleep(1200);

  const portrait = await ev(MEASURE);
  // клик по Enduro Вектор
  const clickVec = await ev(`(function(){const g=[...document.querySelectorAll('.maplibregl-ctrl-group')].find(x=>[...x.querySelectorAll('button')].some(b=>b.textContent.includes('Enduro Вектор')));if(!g)return 'noc';[...g.querySelectorAll('button')].find(b=>b.textContent.trim()==='Enduro Вектор').click();return 'ok';})()`);
  await sleep(1500);
  const vecActiveBg = await ev(`(function(){const g=[...document.querySelectorAll('.maplibregl-ctrl-group')].find(x=>[...x.querySelectorAll('button')].some(b=>b.textContent.includes('Enduro Вектор')));if(!g)return 'noc';const b=[...g.querySelectorAll('button')].find(x=>x.textContent.trim()==='Enduro Вектор');return getComputedStyle(b).backgroundColor;})()`);
  const errsAfterVec = await ev(`JSON.stringify(window.__errs)`);

  // Настройки: карточки стиля карты
  await ev(`document.querySelector('.nav-btn[data-screen="backup"]').click()`);
  await sleep(500);
  const mapstyle = await ev(`(function(){const c=[...document.querySelectorAll('#mapStyleList .mapstyle-option')];return {count:c.length,keys:c.map(b=>b.dataset.mapstyle),visible:c.every(b=>b.getBoundingClientRect().height>0)};})()`);

  await send('Emulation.setDeviceMetricsOverride', { width: 915, height: 412, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: APP_URL }); await sleep(2500);
  await ev(`document.querySelector('.nav-btn[data-screen="tracks"]').click()`); await sleep(1200);
  const landscape = await ev(MEASURE);

  const errsP = JSON.parse(errsAfterVec);
  const domOk =
    portrait.count === 7 && portrait.labels.join('|') === NEED.join('|') && portrait.fits && portrait.overflow <= 1 &&
    landscape.count === 7 && landscape.fits && landscape.overflow <= 1 &&
    clickVec === 'ok' && vecActiveBg && /232, 93, 4/.test(vecActiveBg) &&
    mapstyle.count === 4 && mapstyle.visible &&
    errsP.length === 0;

  console.log('=== B) Приложение ===');
  console.log('  portrait:', JSON.stringify({ count: portrait.count, fits: portrait.fits, overflow: portrait.overflow, lastBottom: portrait.lastBottom, vh: portrait.vh }));
  console.log('  landscape:', JSON.stringify({ count: landscape.count, fits: landscape.fits, overflow: landscape.overflow, lastBottom: landscape.lastBottom, vh: landscape.vh }));
  console.log('  clickVector:', clickVec, 'activeBg:', vecActiveBg);
  console.log('  mapstyleCards:', JSON.stringify(mapstyle));
  console.log('  jsErrorsAfterVector:', JSON.stringify(errsP));
  console.log('OVERALL:', (specOk && domOk) ? 'PASS' : 'FAIL');

  try { await send('Browser.close'); } catch {}
  proc.kill();
  process.exit(specOk && domOk ? 0 : 1);
})().catch(e => { console.error('FAILED', e); try { proc.kill(); } catch {} process.exit(1); });
