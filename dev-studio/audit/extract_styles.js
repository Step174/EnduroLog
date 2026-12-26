// Извлекает и проверяет билдеры стилей из app.js без запуска всего приложения.
const fs = require('fs');
const src = fs.readFileSync('C:/Endurolog/assets/app.js', 'utf8');
const start = src.indexOf('const RASTER_IDS =');
const end = src.indexOf('function initTrackMap() {');
if (start < 0 || end < 0 || end < start) { console.error('markers not found'); process.exit(2); }
const code = src.slice(start, end);
// eslint-disable-next-line no-new-func
const factory = new Function(code + '\nreturn {RASTER_IDS, OFM_VECTOR_URL, OFM_GLYPHS, MAP_VISUAL_STYLES, buildRasterStyle, buildVectorStyle};');
const M = factory();

const outDir = 'C:/Endurolog/dev-studio/audit/styles';
fs.mkdirSync(outDir, { recursive: true });
const presets = ['garmin', 'nightradar', 'tactical', 'classic'];
let ok = true;
const summary = {};
for (const p of presets) {
  const st = M.buildVectorStyle(p);
  // сериализуемость
  const json = JSON.stringify(st);
  const parsed = JSON.parse(json);
  const layerIds = parsed.layers.map(l => l.id);
  const dupes = layerIds.filter((x, i) => layerIds.indexOf(x) !== i);
  const srcKeys = Object.keys(parsed.sources);
  const hasGlyphs = !!parsed.glyphs;
  const badType = parsed.layers.filter(l => !l.id || !l.type);
  const filterProblems = parsed.layers.filter(l => l.filter && !Array.isArray(l.filter)).map(l => l.id);
  const fe = parsed.layers.find(l => l.type === 'fill-extrusion');
  const roads = parsed.layers.filter(l => l.type === 'line' && l['source-layer'] === 'transportation').map(l => l.id);
  const labels = parsed.layers.filter(l => l.type === 'symbol').map(l => l.id);
  summary[p] = { layers: layerIds.length, dupes, sources: srcKeys, hasGlyphs, badType: badType.length, filterProblems, has3d: !!fe, roads, labels };
  if (dupes.length || badType.length || filterProblems.length || !hasGlyphs) ok = false;
  fs.writeFileSync(outDir + '/' + p + '.json', json);
}
const raster = M.buildRasterStyle();
const rasterNoTactical = !raster.layers.some(l => l.id === 'enduroTactical');
console.log('RASTER_IDS:', M.RASTER_IDS.join(','));
console.log('raster layers:', raster.layers.map(l => l.id).join(','));
console.log('raster has no enduroTactical:', rasterNoTactical);
console.log(JSON.stringify(summary, null, 2));
console.log('STRUCT_OK:', ok && rasterNoTactical);
process.exit(ok && rasterNoTactical ? 0 : 1);
