// v1.2.5: inject unified SVG sprite + convert inline icon <svg> inner content to <use href="#ico-...">.
// Preserves each <svg ...> opening tag so all existing sizing CSS keeps working.
const fs = require('fs');
const FILE = 'C:/Endurolog/assets/index.html';
let src = fs.readFileSync(FILE, 'utf8');

const SW = 'fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"';
const sym = (id, inner) => `<symbol id="${id}" viewBox="0 0 24 24" ${SW}>${inner}</symbol>`;

const symbols = [
  // Навигация и шапка
  sym('ico-logo-mountain', '<path d="M2 19 8 7l3.5 6 2.5-4L22 19Z"/><path d="M6.4 12 8 7l2.4 4.2"/>'),
  sym('ico-nav-garage', '<path d="M3 10.5 12 4l9 6.5"/><path d="M5 9.5V20h14V9.5"/><path d="M9.5 20v-5.5h5V20"/>'),
  sym('ico-nav-maint', '<path d="M14.7 6.3a4 4 0 0 0-5.2 5.2L4 17l3 3 5.5-5.5a4 4 0 0 0 5.2-5.2l-3 3-2.5-2.5 2.5-3Z"/>'),
  sym('ico-nav-setup', '<path d="M4 7h9M18 7h2M4 17h2M11 17h9"/><circle cx="15.5" cy="7" r="2.2"/><circle cx="8" cy="17" r="2.2"/>'),
  sym('ico-nav-tracks', '<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18h2.5l2-5 3-3 2.5 2"/>'),
  sym('ico-nav-settings', '<circle cx="12" cy="12" r="3"/><path d="M19.4 12a7.4 7.4 0 0 0-.1-1.1l2-1.5-1.9-3.3-2.4 1a7.4 7.4 0 0 0-1.9-1.1L12.8 2.4h-3.6L8.8 4.9a7.4 7.4 0 0 0-1.9 1.1l-2.4-1-1.9 3.3 2 1.5a7.4 7.4 0 0 0 0 2.2l-2 1.5 1.9 3.3 2.4-1a7.4 7.4 0 0 0 1.9 1.1l.4 2.5h3.6l.4-2.5a7.4 7.4 0 0 0 1.9-1.1l2.4 1 1.9-3.3-2-1.5c.06-.35.1-.72.1-1.1Z"/>'),
  // Гараж / форма
  sym('ico-moto', '<circle cx="5.5" cy="16.5" r="3.2"/><circle cx="18.5" cy="16.5" r="3.2"/><path d="M5.5 16.5 9 10h5l3 6.5"/><path d="M9 10 7.5 7H6"/><path d="M10.5 7h3l1.5 3"/><path d="M14 10h4.5"/>'),
  sym('ico-edit', '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>'),
  sym('ico-trash', '<path d="M6 7h12"/><path d="M9 7V5h6v2"/><path d="M8 7l1 12h6l1-12"/><path d="M10.5 10v6M13.5 10v6"/>'),
  sym('ico-hours', '<circle cx="12" cy="12" r="8.5"/><path d="M12 6.5V12H17"/>'),
  sym('ico-ble', '<path d="M6.5 7.5 17 16.5 12 20V4l5 3.5L6.5 16.5"/>'),
  sym('ico-wrench', '<path d="M14.7 6.3a4 4 0 0 0-5.2 5.2L4 17l3 3 5.5-5.5a4 4 0 0 0 5.2-5.2l-3 3-2.5-2.5 2.5-3Z"/>'),
  sym('ico-chart', '<path d="M4 20h16"/><path d="M7 17v-5"/><path d="M12 17V6"/><path d="M17 17v-8"/>'),
  sym('ico-flag', '<path d="M5 21V4"/><path d="M5 5h11l-2 3 2 3H5"/>'),
  sym('ico-camera-plus', '<path d="M3 9a2 2 0 0 1 2-2h1.5L8 5.5h5L14.5 7H17a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><circle cx="10" cy="12.5" r="3"/><path d="M19 3.5v3M17.5 5h3"/>'),
  sym('ico-plus', '<path d="M12 5v14M5 12h14"/>'),
  // Журнал ТО
  sym('ico-search', '<circle cx="11" cy="11" r="6.5"/><path d="m16.2 16.2 3.3 3.3"/>'),
  sym('ico-checklist', '<path d="M9 6h11M9 12h11M9 18h11"/><path d="m3.5 5.5 1.4 1.4 2.4-2.4"/><path d="m3.5 11.5 1.4 1.4 2.4-2.4"/><path d="m3.5 17.5 1.4 1.4 2.4-2.4"/>'),
  sym('ico-cat-all', '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="16" r="1" fill="currentColor" stroke="none"/><circle cx="8" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="16" cy="12" r="1" fill="currentColor" stroke="none"/>'),
  sym('ico-cat-engine', '<path d="M7 8h8v4H7z"/><path d="M9 8V5h4v3"/><path d="M5 12h12.5a1.5 1.5 0 0 1 1.5 1.5V17H9v3H6v-3H5Z"/><path d="M8 10h6"/>'),
  sym('ico-cat-suspension', '<path d="M9 3h6M9 21h6"/><path d="M12 3v3M12 18v3"/><path d="M8 6h8M8 9h8M8 12h8M8 15h8M8 18h8"/><path d="M12 6v12"/>'),
  sym('ico-cat-transmission', '<circle cx="9" cy="12" r="4.5"/><circle cx="9" cy="12" r="1.6"/><path d="M9 7.5V5M9 16.5V19M4.5 12H3M13.5 12H15M6 9l-1.2-1.2M12 15l1.2 1.2M6 15l-1.2 1.2M12 9l1.2-1.2"/><path d="M17 9c1.8 0 3 1.2 3 3s-1.2 3-3 3"/>'),
  sym('ico-cat-brakes', '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.6"/><circle cx="12" cy="7.5" r=".7" fill="currentColor" stroke="none"/><circle cx="12" cy="16.5" r=".7" fill="currentColor" stroke="none"/><circle cx="7.5" cy="12" r=".7" fill="currentColor" stroke="none"/><circle cx="16.5" cy="12" r=".7" fill="currentColor" stroke="none"/><path d="M17 8.5a5 5 0 0 1 0 7"/>'),
  sym('ico-cat-electric', '<path d="M13 2 5 13h6l-1 9 9-12h-6l1-8Z"/>'),
  sym('ico-cat-other', '<path d="M14.5 6.5a3.5 3.5 0 0 0-4.7 4.7L4 17l3 3 5.8-5.8a3.5 3.5 0 0 0 4.7-4.7l-2.2 2.2-2.3-.4-.4-2.3Z"/><path d="m15 15 5 5"/><path d="m18 12 4-4-2-2-4 4"/>'),
  // Сетап
  sym('ico-sun', '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/>'),
  sym('ico-leaf', '<path d="M20 4c-8 0-14 4-14 10 0 3 2 5 5 5 6 0 9-7 9-15Z"/><path d="M4 20c3-4 6-6 11-8"/>'),
  sym('ico-snow', '<path d="M12 2v20M4 6l16 12M20 6 4 18M12 7l-2-2M12 7l2-2M12 17l-2 2M12 17l2 2M5.5 9.5 3 9M5.5 14.5 3 15M18.5 9.5 21 9M18.5 14.5 21 15"/>'),
  sym('ico-tire', '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.5"/><path d="M12 3.5v3M12 17.5v3M3.5 12h3M17.5 12h3M6 6l2.1 2.1M15.9 15.9 18 18M18 6l-2.1 2.1M8.1 15.9 6 18"/>'),
  sym('ico-fuel', '<path d="M7 8h7v11a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1Z"/><path d="M9 8V6h3v2"/><path d="M14 11h2.5a1.5 1.5 0 0 1 1.5 1.5V17a1.5 1.5 0 0 1-3 0v-2.5"/><path d="M8.5 12h4"/>'),
  sym('ico-fork', '<path d="M9 3h6M9 21h6"/><path d="M12 3v3M12 18v3"/><path d="M8 6h8M8 9h8M8 12h8M8 15h8M8 18h8"/><path d="M12 6v12"/>'),
  sym('ico-sprocket', '<circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.8"/><path d="M12 7V4M12 17v3M7 12H4M17 12h3M8.5 8.5 6.4 6.4M15.5 15.5l2.1 2.1M15.5 8.5l2.1-2.1M8.5 15.5l-2.1 2.1"/>'),
  sym('ico-carb', '<rect x="7" y="9" width="10" height="9" rx="2"/><path d="M10 9V4h4v5"/><path d="M12 13v3"/><path d="M9 18v2M15 18v2"/>'),
  sym('ico-bag', '<path d="M4 8h16v11H4z"/><path d="M9 8V5h6v3"/><path d="M4 12h16"/><path d="M10 15h4"/>'),
  sym('ico-note', '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>'),
  // Треки
  sym('ico-distance', '<path d="M4 17c4-8 11-9 16-4"/><circle cx="6" cy="17" r="2"/><circle cx="18" cy="13" r="2"/>'),
  sym('ico-clock', '<circle cx="12" cy="13" r="7"/><path d="M12 9.5V13l2.5 1.5M9.5 3h5"/>'),
  sym('ico-speed', '<path d="M4 16a8 8 0 1 1 16 0"/><path d="m12 14 3.2-3.2"/><circle cx="12" cy="14" r="1.2" fill="currentColor" stroke="none"/>'),
  sym('ico-play', '<path d="M8 5v14l11-7z"/>'),
  sym('ico-pause', '<path d="M9 5v14M15 5v14"/>'),
  sym('ico-stop', '<path d="M6 6h12v12H6z"/>'),
  sym('ico-archive', '<path d="M4 6h16v12H4z"/><path d="M4 10h16M9 6v4"/>'),
  sym('ico-pin', '<path d="M12 21s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12Z"/><circle cx="12" cy="9" r="2.4"/>'),
  sym('ico-offline-map', '<path d="M9 4 4 6v14l5-2 6 2 5-2V4l-5 2-6-2Z"/><path d="M9 4v14M15 6v14"/><path d="m12 8 0 4M10.3 11 12 12.7 13.7 11"/>'),
  sym('ico-locate', '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>'),
  sym('ico-nav-arrow', '<path d="M3 11 22 2l-9 19-2-8-8-2Z"/>'),
  sym('ico-download', '<path d="M12 3v12M8 11l4 4 4-4M5 19h14"/>'),
  // Настройки
  sym('ico-palette', '<path d="M12 3a9 9 0 1 0 0 18c1.1 0 2-.9 2-2 0-.5-.2-1-.6-1.3-.4-.4-.6-.8-.6-1.3 0-1.1.9-2 2-2H16a5 5 0 0 0 5-5c0-3.9-4-6.4-9-6.4Z"/><circle cx="7.5" cy="11.5" r="1" fill="currentColor" stroke="none"/><circle cx="11" cy="7.5" r="1" fill="currentColor" stroke="none"/><circle cx="15.5" cy="8.5" r="1" fill="currentColor" stroke="none"/>'),
  sym('ico-map-style', '<path d="M9 4 4 6v14l5-2 6 2 5-2V4l-5 2-6-2Z"/><path d="M9 4v14M15 6v14"/>'),
  sym('ico-database', '<path d="M4 7v10c0 2 3.6 3 8 3s8-1 8-3V7"/><path d="M4 7c0 2 3.6 3 8 3s8-1 8-3-3.6-3-8-3-8 1-8 3Z"/><path d="M4 12c0 2 3.6 3 8 3s8-1 8-3"/>'),
  sym('ico-info', '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><path d="M12 8h.01"/>'),
  sym('ico-export', '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/><path d="M10 15h4M12 13v4"/>'),
  sym('ico-json', '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h6"/>'),
  sym('ico-calendar', '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>'),
  sym('ico-chevron', '<path d="m9 6 6 6-6 6"/>'),
  sym('ico-close', '<path d="M6 6l12 12M18 6 6 18"/>'),
  sym('ico-eye', '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/>'),
  sym('ico-layers', '<path d="M12 3 2 8l10 5 10-5-10-5Z"/><path d="M2 12.5l10 5 10-5"/><path d="M2 17l10 5 10-5"/>'),
  sym('ico-style-garmin', '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/>'),
  sym('ico-style-nightradar', '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/><path d="M12 12 19 6"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/>'),
  sym('ico-style-tactical', '<path d="M12 3l7 3v6c0 4-3 6-7 9-4-3-7-5-7-9V6l7-3Z"/><path d="M15 9l-2.2 4.8L9 16l2.2-4.8L15 9Z" fill="currentColor" stroke="none"/>'),
  sym('ico-style-classic', '<path d="M9 3 3 6v15l6-3 6 3 6-3V3l-6 3-6-3Z"/><path d="M9 3v15M15 6v15"/>'),
  sym('ico-warning', '<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/>')
];
const SPRITE = `\n  <svg id="enduro-icon-sprite" style="display:none" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">\n    ${symbols.join('\n    ')}\n  </svg>\n`;

// marker (unique substring inside the icon's paths) -> symbol id
const MAP = [
  ['M2 18 9 6l4 7 2.5-4', 'ico-logo-mountain'],
  ['M19 12a7 7 0 0 0-.1-1', 'ico-nav-settings'],
  ['M12 9v4M12 17h.01', 'ico-warning'],
  ['M2.5 9.5A1.5 1.5 0 0 1 4 8h2l1.2-2h7.6L16 8h2a1.5', 'ico-camera-plus'],
  ['M16.5 3.5a2.12 2.12', 'ico-edit'],
  ['M6 7h12M9 7V5h6v2M8 7l1 12h6l1-12', 'ico-trash'],
  ['M5.5 15.5a2 2 0 1 0', 'ico-moto'],
  ['M12 6.5V12H17', 'ico-hours'],
  ['m7 7 10 10-5 4V3l5 4L7 17', 'ico-ble'],
  ['M14.7 6.3a4 4 0 0 0-5.2 5.2L4 17l3 3 5.5-5.5', 'ico-wrench'],
  ['M4 20h16"/><path d="M7 17V10', 'ico-chart'],
  ['M5 21V4"/><path d="M5 5h11l-2 3 2 3H5', 'ico-flag'],
  ['m16.2 16.2 3.3 3.3', 'ico-search'],
  ['M8 12h8M12 8v8', 'ico-cat-all'],
  ['M8 4h8v6H8z', 'ico-cat-engine'],
  ['M7 4h10M7 20h10M9 4l6 4', 'ico-cat-suspension'],
  ['M10 12h4M7 9l10 6M7 15l10-6', 'ico-cat-transmission'],
  ['M12 4v3M12 17v3M4 12h3M17 12h3', 'ico-cat-brakes'],
  ['M13 2 5 13h6l-1 9 9-12h-6l1-8Z', 'ico-cat-electric'],
  ['M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4', 'ico-sun'],
  ['M20 4c-8 0-14 4-14 10', 'ico-leaf'],
  ['M12 2v20M4 6l16 12M20 6 4 18', 'ico-snow'],
  ['M12 9V3M12 15v6M9 12H3M15 12h6', 'ico-tire'],
  ['M9 3h6M10 3v3.5L6.5 12A4 4', 'ico-fuel'],
  ['M8 3v4M16 3v4M8 17v4M16 17v4', 'ico-fork'],
  ['M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2', 'ico-sprocket'],
  ['rect x="6" y="6" width="12" height="12"', 'ico-carb'],
  ['M12 5v14M5 12h14', 'ico-plus'],
  ['cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="8"', 'ico-locate'],
  ['polygon points="3 11 22 2 13 21 11 13 3 11"', 'ico-nav-arrow'],
  ['M4 16c4-8 10-9 16-4', 'ico-distance'],
  ['M12 9v4l3 2M9 3h6', 'ico-clock'],
  ['M12 14 4 6h16l-8 8Z', 'ico-speed'],
  ['m8 5 11 7-11 7z', 'ico-play'],
  ['M8 5v14M16 5v14', 'ico-pause'],
  ['M6 6h12v12H6z', 'ico-stop'],
  ['M4 6h16v12H4zM4 10h16M9 6v4', 'ico-archive'],
  ['M12 21s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12Z"/><circle cx="12" cy="9" r="2.4', 'ico-pin'],
  ['M12 2v4M12 18v4M4.9 4.9l2.8 2.8', 'ico-offline-map'],
  ['M12 3v12M8 11l4 4 4-4M5 19h14', 'ico-download'],
  ['cx="13.5" cy="6.5"', 'ico-palette'],
  ['M9 3 3 6v15l6-3 6 3 6-3V3l-6 3-6-3Z', 'ico-map-style'],
  ['M4 7v10c0 2 3.6 3 8 3s8-1 8-3V7', 'ico-database'],
  ['M7 3h7l5 5v13H7zM14 3v5h5M10 14h4', 'ico-export'],
  ['M7 3h7l5 5v13H7zM9 13h6', 'ico-json'],
  ['M4 10.5 12 4l8 6.5V20h-5v-5H9v5H4z', 'ico-nav-garage'],
  ['M14 7l3 3-7 7H7v-3zM3 20h18', 'ico-nav-maint'],
  ['M4 7h10M18 7h2M4 17h2M10 17h10', 'ico-nav-setup'],
  ['M8 18h3l2-5 3-3 2 2M11 13l-2-3 4-2 2 3', 'ico-nav-tracks'],
  ['M6 6l12 12M18 6 6 18', 'ico-close'],
  ['M12 7v5l3 2', 'ico-info'],
  ['M7 16V9', 'ico-chart'],
  ['M5 18a8 8 0 1 1 14 0', 'ico-speed'],
  ['M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z', 'ico-note'],
  ['cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"', 'ico-locate'],
  ['M12 10v3l2 2M9 3h6', 'ico-clock']
];

// Insert sprite after <body>
if (!src.includes('id="enduro-icon-sprite"')) {
  src = src.replace(/<body>/, '<body>' + SPRITE);
}

const svgRe = /<svg\b[^>]*>[\s\S]*?<\/svg>/g;
let converted = 0, skipped = 0;
const missing = [];
src = src.replace(svgRe, (m) => {
  if (m.includes('enduro-icon-sprite')) { return m; } // never touch the sprite itself
  if (m.includes('<use')) { return m; } // already converted
  for (const [mk, id] of MAP) {
    if (m.includes(mk)) {
      const open = m.match(/^<svg\b[^>]*>/)[0];
      converted++;
      return open + `<use href="#${id}"/></svg>`;
    }
  }
  skipped++;
  const cls = (m.match(/class="([^"]+)"/) || [])[1] || (m.match(/id="([^"]+)"/) || [])[1] || m.slice(0,60);
  missing.push(cls);
  return m;
});

fs.writeFileSync(FILE, src, 'utf8');
console.log('converted:', converted, 'skipped(non-icon or unmapped):', skipped);
console.log('skipped list:'); missing.forEach(x => console.log('  - ' + x));
