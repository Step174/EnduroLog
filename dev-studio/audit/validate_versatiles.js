// Валидация recolorStyle() на реальном стиле VersaTiles colorful.
const fs = require('fs');
const src = fs.readFileSync('C:/Endurolog/assets/app.js', 'utf8');
// Извлекаем нужные чистые функции/константы из IIFE по маркерам.
function slice(from, to) { const a = src.indexOf(from); const b = src.indexOf(to); if (a < 0 || b < 0 || b < a) throw new Error('marker ' + from); return src.slice(a, b); }
const code =
  slice('const MAP_VISUAL_STYLES = {', 'function buildRasterStyle()') +
  slice('const VS_ROAD_SRC =', 'function initTrackMap()');
// eslint-disable-next-line no-new-func
const M = new Function(code + '\nreturn {MAP_VISUAL_STYLES, recolorStyle, buildRasterFallbackStyle, VS_ROAD_SRC};')();

const STYLE_URL = 'https://tiles.versatiles.org/assets/styles/colorful/style.json';
(async () => {
  let base;
  try {
    const r = await fetch(STYLE_URL); base = await r.json();
    fs.writeFileSync('C:/Endurolog/dev-studio/audit/styles/versatiles_colorful.json', JSON.stringify(base));
  } catch (e) { console.error('fetch style failed:', e.message); process.exit(2); }

  const presets = ['garmin', 'nightradar', 'tactical', 'classic'];
  let ok = true;
  for (const p of presets) {
    const clone = JSON.parse(JSON.stringify(base));
    let err = null;
    try { M.recolorStyle(clone, M.MAP_VISUAL_STYLES[p]); } catch (e) { err = String(e); ok = false; }
    const pal = M.MAP_VISUAL_STYLES[p];
    const bg = clone.layers.find(l => l.id === 'background');
    const forest = clone.layers.find(l => l.id === 'landcover-land-forest');
    const water = clone.layers.find(l => l.id === 'water-area');
    const bld = clone.layers.find(l => l.id === 'building');
    const roadMotor = clone.layers.find(l => l.id === 'street-motorway' || /motorway/.test(l.id) && l.type === 'line' && M.VS_ROAD_SRC.includes(l['source-layer']) && !/outline/.test(l.id));
    const label = clone.layers.find(l => l.type === 'symbol' && l.paint && l.paint['text-color'] !== undefined);
    const checks = {
      noErr: !err,
      bg: bg && bg.paint['background-color'] === pal.bg,
      forest: forest && forest.paint['fill-color'] === pal.wood,
      water: water && water.paint['fill-color'] === pal.water,
      building: bld && bld.paint['fill-color'] === pal.building,
      road: roadMotor && roadMotor.paint['line-color'] === pal.roadTrunk,
      label: label && (label.paint['text-color'] === pal.label || label.paint['text-color'] === pal.place),
      serializable: (() => { try { JSON.stringify(clone); return true; } catch { return false; } })(),
    };
    const pass = Object.values(checks).every(Boolean);
    if (!pass) ok = false;
    console.log(`[${p}] ${pass ? 'PASS' : 'FAIL'} ` + Object.entries(checks).map(([k, v]) => k + '=' + v).join(' '));
    if (err) console.log('   err:', err);
    if (!checks.road) console.log('   (road sample id:', roadMotor && roadMotor.id, ')');
  }
  // Проверка фолбэк-стиля (офлайн) для каждого пресета
  for (const p of presets) {
    const fb = M.buildRasterFallbackStyle(p);
    const layer = fb.layers.find(l => l.type === 'raster');
    const hasFilters = layer && typeof layer.paint['raster-hue-rotate'] === 'number' && typeof layer.paint['raster-saturation'] === 'number';
    if (!hasFilters) ok = false;
    console.log(`[fallback ${p}] ${hasFilters ? 'PASS' : 'FAIL'} bg=${fb.layers[0].paint['background-color']}`);
  }
  console.log('RECOLOR_OK:', ok);
  process.exit(ok ? 0 : 1);
})();
