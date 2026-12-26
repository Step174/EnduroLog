/*
 * EnduroLog Dev-Studio — AndroidBridge mock.
 * Implements every method app.js calls via window.AndroidBridge, returning the
 * SAME JSON shapes as src/ru/endurolog/app/AndroidBridge.java, backed by an
 * in-memory store seeded with realistic test data. This lets the WebView UI run
 * in a desktop browser without the native app.
 *
 * NOT shipped in the APK — lives only in dev-studio/ and is injected by server.py.
 */
(function () {
  'use strict';

  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function todayISO() { var d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function nowISO() { var d = new Date(); return d.toISOString().replace(/\.\d+Z$/, 'Z'); }
  function daysAgo(n) { var d = new Date(); d.setDate(d.getDate() - n); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function uid() { return ++MOCK._seq; }

  function baseIntervals(engineType, startHours, idStart) {
    var rows = engineType === '2T'
      ? [['Трансмиссия', 'Замена масла в КПП', 15], ['Подвеска', 'Замена масла и сальников (вилка / амортизатор)', 40], ['Тормоза', 'Прокачка и замена тормозной жидкости', 50], ['Двигатель', 'Обслуживание воздушного фильтра', 5], ['Двигатель', 'Ревизия поршня и мощностного клапана', 50]]
      : [['Двигатель', 'Замена масла в двигателе и фильтра', 10], ['Подвеска', 'Замена масла и сальников (вилка / амортизатор)', 40], ['Тормоза', 'Прокачка и замена тормозной жидкости', 50], ['Двигатель', 'Обслуживание воздушного фильтра', 5]];
    idStart = idStart || 9000;
    return rows.map(function (r, i) { return { id: idStart + i, motorcycle_id: null, category: r[0], title: r[1], interval_hours: r[2], last_service_hours: startHours, is_enabled: true }; });
  }

  // ---------------------------------------------------------------------------
  // Seed data
  // ---------------------------------------------------------------------------
  var MOCK = {
    _seq: 1000,
    motorcycles: [
      {
        id: 1, model: 'KTM 300 EXC TPI', year: 2022, displacement: 300, vin: 'VXFK360E0N0123456',
        engine_type: '2T',
        photo_path: '', photo_uri: '', hours: 47.5, km: 3120,
        ble_sensor_mac: '3C:61:05:1A:2B:3C', ble_last_sync: new Date(Date.now() - 3600e3).toISOString(), ble_battery: 82,
        created_at: daysAgo(400) + 'T09:12:00Z'
      },
      {
        id: 2, model: 'Husqvarna 250 FE', year: 2020, displacement: 250, vin: '',
        engine_type: '4T',
        photo_path: '', photo_uri: '', hours: 21.0, km: 1540,
        ble_sensor_mac: '', ble_last_sync: null, ble_battery: null,
        created_at: daysAgo(180) + 'T15:40:00Z'
      }
    ],
    maintenance: [
      { id: 11, motorcycle_id: 1, category: 'Двигатель', title: 'Замена масла + фильтр', date: daysAgo(12), hours: 42.0, km: 2890, cost: 2600, notes: 'Motul 7100 10W50, фильтр BF 200', photo_path: 'mock/photos/engine.jpg', photo_uri: '/endurolog_header.jpg', next_hours_interval: 15, next_days_interval: 90, reminder_enabled: true, created_at: daysAgo(12) + 'T10:00:00Z' },
      { id: 12, motorcycle_id: 1, category: 'Трансмиссия', title: 'Комплект цепь + звёзды', date: daysAgo(45), hours: 36.5, km: 2510, cost: 9800, notes: 'AFAM 520, 13/48', photo_path: '', photo_uri: '', next_hours_interval: 60, next_days_interval: null, reminder_enabled: false, created_at: daysAgo(45) + 'T11:00:00Z' },
      { id: 13, motorcycle_id: 1, category: 'Тормоза', title: 'Колодки перед', date: daysAgo(30), hours: 39.0, km: 2700, cost: 1900, notes: 'Sintered, износ 60%', photo_path: '', photo_uri: '', next_hours_interval: 40, next_days_interval: 180, reminder_enabled: true, created_at: daysAgo(30) + 'T12:00:00Z' },
      { id: 14, motorcycle_id: 1, category: 'Подвеска', title: 'ТО вилки (сальники, масло)', date: daysAgo(90), hours: 28.0, km: 2100, cost: 6500, notes: 'Масло 7.5, уровень 150мм', photo_path: '', photo_uri: '', next_hours_interval: 80, next_days_interval: 365, reminder_enabled: false, created_at: daysAgo(90) + 'T13:00:00Z' },
      { id: 15, motorcycle_id: 1, category: 'Электрика', title: 'Зарядка / проверка АКБ', date: daysAgo(6), hours: 45.5, km: 3010, cost: 0, notes: 'Напряжение 12.7В', photo_path: '', photo_uri: '', next_hours_interval: null, next_days_interval: 60, reminder_enabled: true, created_at: daysAgo(6) + 'T14:00:00Z' },
      { id: 16, motorcycle_id: 1, category: 'Прочее', title: 'Мойка, осмотр рамы', date: daysAgo(2), hours: 47.0, km: 3100, cost: 0, notes: '', photo_path: '', photo_uri: '', next_hours_interval: null, next_days_interval: null, reminder_enabled: false, created_at: daysAgo(2) + 'T15:00:00Z' },
      { id: 21, motorcycle_id: 2, category: 'Двигатель', title: 'Регулировка клапанов', date: daysAgo(60), hours: 18.0, km: 1300, cost: 4200, notes: '', photo_path: '', photo_uri: '', next_hours_interval: 40, next_days_interval: 200, reminder_enabled: false, created_at: daysAgo(60) + 'T10:00:00Z' }
    ],
    setups: {
      1: {
        motorcycle_id: 1, front_pressure: 1.0, rear_pressure: 0.9,
        fork_compression: 12, fork_rebound: 14, shock_compression: 8, shock_rebound: 16,
        front_sprocket: 13, rear_sprocket: 48, jetting: '', notes: '', selected_season: 'summer', oil_ratio: '1:40',
        tires_note: 'Грунт, чуть стравливать под корни', fork_note: '', shock_note: '', transmission_note: '',
        summer_main_jet: '168', summer_pilot_jet: '42', summer_needle: '2-й паз', summer_screw_map: '1.5 об.', summer_note: '',
        spring_main_jet: '165', spring_pilot_jet: '40', spring_needle: '3-й паз', spring_screw_map: '1.75 об.', spring_note: '',
        winter_main_jet: '160', winter_pilot_jet: '38', winter_needle: '3-й паз', winter_screw_map: '2.0 об.', winter_note: ''
      },
      2: {
        motorcycle_id: 2, front_pressure: 1.1, rear_pressure: 1.0,
        fork_compression: 10, fork_rebound: 12, shock_compression: 6, shock_rebound: 14,
        front_sprocket: 13, rear_sprocket: 50, jetting: '', notes: '', selected_season: 'summer',
        tires_note: '', fork_note: '', shock_note: '', transmission_note: '',
        summer_main_jet: '', summer_pilot_jet: '', summer_needle: '', summer_screw_map: '', summer_note: '',
        spring_main_jet: '', spring_pilot_jet: '', spring_needle: '', spring_screw_map: '', spring_note: '',
        winter_main_jet: '', winter_pilot_jet: '', winter_needle: '', winter_screw_map: '', winter_note: ''
      }
    },
    serviceIntervals: {
      1: baseIntervals('2T', 45.5),
      2: []
    },
    consumables: [
      { id: 31, motorcycle_id: 1, name: 'Масло Motul 7100 10W50', part_number: 'MOT-7100-1L', quantity: 2, notes: 'На 2 замены', created_at: daysAgo(20) + 'T10:00:00Z' },
      { id: 32, motorcycle_id: 1, name: 'Фильтр масляный', part_number: 'BF-200', quantity: 3, notes: '', created_at: daysAgo(20) + 'T10:00:00Z' },
      { id: 33, motorcycle_id: 1, name: 'Цепь 520 (звено)', part_number: 'AFAM-520', quantity: 12, notes: 'Ремкомплект', created_at: daysAgo(10) + 'T10:00:00Z' },
      { id: 34, motorcycle_id: null, name: 'Тросик газа', part_number: '', quantity: 1, notes: 'Универсальный', created_at: daysAgo(5) + 'T10:00:00Z' }
    ],
    tracks: [
      { id: 51, motorcycle_id: 1, name: 'Тренировка Лоза 12.05', started_at: daysAgo(8) + 'T09:00:00Z', finished_at: daysAgo(8) + 'T11:20:00Z', distance_km: 38.4, duration_sec: 8400, max_speed_kmh: 82, avg_speed_kmh: 16.4, elevation_gain_m: 410, is_imported: 0 },
      { id: 52, motorcycle_id: 1, name: 'Гонка Кубок 26.04', started_at: daysAgo(30) + 'T12:00:00Z', finished_at: daysAgo(30) + 'T13:35:00Z', distance_km: 27.1, duration_sec: 5700, max_speed_kmh: 91, avg_speed_kmh: 17.1, elevation_gain_m: 620, is_imported: 1 }
    ],
    trackPoints: {}, // trackId -> array
    offlineRegions: [
      { id: 61, name: 'Полигон Лоза', layer_id: 'opentopo', min_lat: 55.60, min_lon: 37.90, max_lat: 55.72, max_lon: 38.05, min_zoom: 11, max_zoom: 15, tiles_count: 3120, size_bytes: 64912000, size_mb: 61.9, created_at: daysAgo(15) + 'T10:00:00Z' }
    ],
    ble: {
      available: true, enabled: true, scanning: false, mode: '', lastError: '', hasPermissions: true,
      // live sensor state (ESP32 EnduroLog-HM)
      device: { name: 'EnduroLog-HM', mac: '3C:61:05:1A:2B:3C', totalSeconds: 47.5 * 3600, currentRpm: 0, batteryPercent: 82, engineStatus: 0, rssi: -63 }
    },
    track: { recording: false, paused: false, trackId: -1, distanceKm: 0, durationSec: 0, speedKmh: 0, currentSpeedKmh: 0, avgSpeedKmh: 0, elevationGainM: 0, lastLat: '', lastLon: '', startedAt: '', serviceError: '', startedMs: 0, nowMs: Date.now() }
  };

  // Generate a realistic closed-ish trail polyline (near Moscow outskirts) per track.
  function genTrackPoints(baseLat, baseLon, n, seed) {
    var pts = []; var lat = baseLat, lon = baseLon, ele = 180;
    var t0 = Date.now() - n * 4000;
    for (var i = 0; i < n; i++) {
      var a = (i / n) * Math.PI * 2 + seed;
      lat = baseLat + Math.sin(a) * 0.012 + Math.sin(a * 3.7) * 0.0015;
      lon = baseLon + Math.cos(a) * 0.017 + Math.cos(a * 2.3) * 0.002;
      ele = 180 + Math.round(Math.sin(a * 2.1 + 1) * 45 + Math.sin(a * 5) * 12);
      var speed = 8 + Math.abs(Math.sin(a * 3)) * 55;
      pts.push({ lat: +lat.toFixed(6), lon: +lon.toFixed(6), ele: ele, speed: +speed.toFixed(1), timestamp: new Date(t0 + i * 4000).toISOString().replace(/\.\d+Z$/, 'Z') });
    }
    return pts;
  }
  MOCK.trackPoints[51] = genTrackPoints(55.66, 37.97, 140, 0.4);
  MOCK.trackPoints[52] = genTrackPoints(55.71, 38.12, 110, 1.8);

  function findMoto(id) { for (var i = 0; i < MOCK.motorcycles.length; i++) if (MOCK.motorcycles[i].id === id) return MOCK.motorcycles[i]; return null; }
  function S(x) { return JSON.stringify(x); }

  // ---------------------------------------------------------------------------
  // The bridge object (all methods return strings unless noted)
  // ---------------------------------------------------------------------------
  var bridge = {

    // --- app info / misc ---
    getAppInfo: function () { return S({ name: 'EnduroLog', version: '0.9.0-beta', formatVersion: '1.2', dbVersion: 5, today: todayISO() }); },
    consumeOpenNavigatorFlag: function () { var f = !!MOCK._openNav; MOCK._openNav = false; return f; }, // returns real boolean
    logJsError: function (s, m, st) { console.warn('[app.js error]', s, m, st); },
    exportLogToDownloads: function () { return 'EnduroLog_log_mock.txt'; },
    setNavigatorModeActive: function () { return '{"ok":true}'; },
    setKeepScreenOn: function () { return '{"ok":true}'; },
    setStatusBarTheme: function () { return '{"ok":true}'; },

    // --- motorcycles ---
    getMotorcycles: function () {
      return S(MOCK.motorcycles.map(function (m) {
        return {
          id: m.id, model: m.model, year: m.year, displacement: m.displacement, vin: m.vin || '',
          engine_type: m.engine_type || '4T',
          photo_path: m.photo_path || '', photo_uri: m.photo_path ? ('file:///storage/mock/' + m.photo_path) : '',
          hours: m.hours, km: m.km, ble_sensor_mac: m.ble_sensor_mac || '',
          ble_last_sync: m.ble_last_sync || '', ble_battery: (m.ble_battery == null ? null : m.ble_battery), created_at: m.created_at
        };
      }));
    },
    saveMotorcycle: function (json) {
      var o = JSON.parse(json); var id = o.id | 0;
      if (id > 0) { var m = findMoto(id); if (m) { Object.keys(o).forEach(function (k) { if (k !== 'id') m[k] = o[k]; }); } return S({ ok: true, id: id }); }
      var nid = uid();
      MOCK.motorcycles.unshift({ id: nid, model: o.model || 'Мотоцикл', year: o.year || null, displacement: o.displacement || null, vin: o.vin || '', photo_path: o.photo_path || '', photo_uri: '', hours: o.hours || 0, km: o.km || 0, ble_sensor_mac: '', ble_last_sync: '', ble_battery: null, created_at: nowISO() });
      MOCK.setups[nid] = { motorcycle_id: nid, selected_season: 'summer' };
      return S({ ok: true, id: nid });
    },
    deleteMotorcycle: function (id) { MOCK.motorcycles = MOCK.motorcycles.filter(function (m) { return m.id !== id; }); delete MOCK.setups[id]; return '{"ok":true}'; },
    updateHoursKm: function (id, hours, km) { var m = findMoto(id); if (m) { m.hours = hours; m.km = km; } return '{"ok":true}'; },

    // --- maintenance ---
    getMaintenance: function (motorcycleId, category, query) {
      var cat = (category && category !== 'Все') ? category : null;
      var q = (query || '').trim().toLowerCase();
      return S(MOCK.maintenance.filter(function (r) {
        if (r.motorcycle_id !== motorcycleId) return false;
        if (cat && r.category !== cat) return false;
        if (q && ((r.title || '').toLowerCase().indexOf(q) < 0 && (r.notes || '').toLowerCase().indexOf(q) < 0)) return false;
        return true;
      }).map(function (r) { return Object.assign({}, r, { photo_uri: r.photo_uri || (r.photo_path ? 'file:///storage/mock/' + r.photo_path : ''), reminder_enabled: !!r.reminder_enabled }); }));
    },
    saveMaintenance: function (json) {
      var o = JSON.parse(json); var id = o.id | 0;
      if (id > 0) { for (var i = 0; i < MOCK.maintenance.length; i++) if (MOCK.maintenance[i].id === id) { Object.assign(MOCK.maintenance[i], o); break; } }
      else { o.id = uid(); MOCK.maintenance.unshift(o); id = o.id; }
      return S({ ok: true, id: id });
    },
    deleteMaintenance: function (id) { MOCK.maintenance = MOCK.maintenance.filter(function (r) { return r.id !== id; }); return '{"ok":true}'; },

    // --- setup ---
    getSetup: function (motorcycleId) {
      var s = MOCK.setups[motorcycleId] || { motorcycle_id: motorcycleId, selected_season: 'summer' };
      var base = { motorcycle_id: motorcycleId, front_pressure: null, rear_pressure: null, fork_compression: null, fork_rebound: null, shock_compression: null, shock_rebound: null, front_sprocket: null, rear_sprocket: null, jetting: '', notes: '', selected_season: 'summer', oil_ratio: '1:40', tires_note: '', fork_note: '', shock_note: '', transmission_note: '', summer_main_jet: '', summer_pilot_jet: '', summer_needle: '', summer_screw_map: '', summer_note: '', spring_main_jet: '', spring_pilot_jet: '', spring_needle: '', spring_screw_map: '', spring_note: '', winter_main_jet: '', winter_pilot_jet: '', winter_needle: '', winter_screw_map: '', winter_note: '' };
      return S(Object.assign(base, s));
    },
    saveSetup: function (json) { var o = JSON.parse(json); MOCK.setups[o.motorcycle_id] = Object.assign(MOCK.setups[o.motorcycle_id] || {}, o); return '{"ok":true}'; },

    // --- consumables ---
    getConsumables: function (motorcycleId) { return S(MOCK.consumables.filter(function (c) { return c.motorcycle_id === motorcycleId || c.motorcycle_id == null; })); },
    saveConsumable: function (json) {
      var o = JSON.parse(json); var id = o.id | 0;
      if (id > 0) { for (var i = 0; i < MOCK.consumables.length; i++) if (MOCK.consumables[i].id === id) { Object.assign(MOCK.consumables[i], o); break; } }
      else { o.id = uid(); MOCK.consumables.unshift(o); id = o.id; }
      return S({ ok: true, id: id });
    },
    deleteConsumable: function (id) { MOCK.consumables = MOCK.consumables.filter(function (c) { return c.id !== id; }); return '{"ok":true}'; },

    // --- photos / picked files ---
    savePickedDataUrl: function (dataUrl, prefix) {
      var name = (prefix || 'photo') + '_' + Date.now() + '.jpg';
      return S({ ok: true, path: 'mock/photos/' + name, uri: 'data:image/png;base64,' + (dataUrl.split(',')[1] || '') });
    },

    // --- export / import ---
    exportJson: function () {
      var payload = { format_version: '1.2', app_version: '0.9.0-beta', exported_at: nowISO(), data: { motorcycles: MOCK.motorcycles, maintenance_records: MOCK.maintenance, setups: Object.keys(MOCK.setups).map(function (k) { return MOCK.setups[k]; }), consumables: MOCK.consumables, tracks: MOCK.tracks } };
      downloadBlob('EnduroLog_export_mock.json', JSON.stringify(payload, null, 2), 'application/json');
      return S({ ok: true, name: 'EnduroLog_export_mock.json' });
    },
    exportZip: function () { return S({ ok: true, name: 'EnduroLog_backup_mock.zip (mock: JSON внутри)' }); },
    importJsonText: function (t) { try { JSON.parse(t); return S({ ok: true, motorcycles: 0, imported: true }); } catch (e) { return S({ ok: false, error: String(e) }); } },
    importZipBase64: function () { return S({ ok: true, imported: true, motorcycles: 0 }); },
    importBackupFromUri: function () { return S({ ok: true, imported: true }); },

    // --- track recording ---
    startTrackRecording: function (motorcycleId) { MOCK.track = { recording: true, paused: false, trackId: uid(), distanceKm: 0, durationSec: 0, speedKmh: 0, currentSpeedKmh: 0, avgSpeedKmh: 0, elevationGainM: 0, lastLat: '55.66', lastLon: '37.97', startedAt: nowISO(), serviceError: '', startedMs: Date.now(), nowMs: Date.now() }; return '{"ok":true}'; },
    pauseTrackRecording: function () { MOCK.track.paused = true; return '{"ok":true}'; },
    resumeTrackRecording: function () { MOCK.track.paused = false; return '{"ok":true}'; },
    stopTrackRecording: function () { var t = MOCK.track; if (t.recording) { MOCK.tracks.unshift({ id: t.trackId, motorcycle_id: 1, name: 'Заезд ' + todayISO(), started_at: t.startedAt, finished_at: nowISO(), distance_km: t.distanceKm, duration_sec: t.durationSec, max_speed_kmh: t.speedKmh, avg_speed_kmh: t.avgSpeedKmh, elevation_gain_m: t.elevationGainM, is_imported: 0 }); MOCK.trackPoints[t.trackId] = genTrackPoints(55.66, 37.97, Math.max(20, Math.round(t.distanceKm * 4)), 1.1); } MOCK.track = { recording: false, paused: false, trackId: -1, distanceKm: 0, durationSec: 0, speedKmh: 0, currentSpeedKmh: 0, avgSpeedKmh: 0, elevationGainM: 0, lastLat: '', lastLon: '', startedAt: '', serviceError: '', startedMs: 0, nowMs: Date.now() }; return '{"ok":true}'; },
    discardTrackRecording: function () { MOCK.track = { recording: false, paused: false, trackId: -1, distanceKm: 0, durationSec: 0, speedKmh: 0, currentSpeedKmh: 0, avgSpeedKmh: 0, elevationGainM: 0, lastLat: '', lastLon: '', startedAt: '', serviceError: '', startedMs: 0, nowMs: Date.now() }; return '{"ok":true}'; },
    getTrackState: function () { var t = MOCK.track; return S(Object.assign({}, t, { nowMs: Date.now() })); },
    getTracks: function (motorcycleId) { return S(MOCK.tracks.filter(function (t) { return motorcycleId > 0 ? (t.motorcycle_id === motorcycleId || t.motorcycle_id == null) : true; })); },
    getTrackPoints: function (trackId) { return S(MOCK.trackPoints[trackId] || []); },
    renameTrack: function (trackId, name) { for (var i = 0; i < MOCK.tracks.length; i++) if (MOCK.tracks[i].id === trackId) MOCK.tracks[i].name = name; return '{"ok":true}'; },
    deleteTrack: function (trackId) { MOCK.tracks = MOCK.tracks.filter(function (t) { return t.id !== trackId; }); delete MOCK.trackPoints[trackId]; return '{"ok":true}'; },
    addRideToMoto: function (motorcycleId, hours, km) { var m = findMoto(motorcycleId); if (m) { m.hours += Math.max(0, hours); m.km += Math.max(0, km); } return '{"ok":true}'; },
    importGpxBase64: function () { return S({ ok: true, points: 0, distance_km: 0 }); },
    importGpxUri: function () { return S({ ok: true, points: 0, distance_km: 0 }); },
    exportGpx: function (trackId) { downloadBlob('track_' + trackId + '.gpx', gpxFor(trackId), 'application/gpx+xml'); return S({ ok: true, name: 'track_' + trackId + '.gpx' }); },
    pickGpxFile: function () { return S({ ok: true }); },

    // --- offline tiles ---
    hasBackgroundLocation: function () { return 'true'; },
    hasTrackingPermissions: function () { return 'true'; },
    requestTrackingPermissions: function () { return '{"ok":true}'; },
    getOfflineTilesInfo: function () { return S({ ok: true, files: 3120, bytes: 64912000, mb: 61.9 }); },
    clearOfflineTiles: function () { MOCK.offlineRegions = []; return '{"ok":true}'; },
    downloadOfflineTiles: function (jsonBounds) { simulateTileDownload(); return S({ ok: true, started: true }); },
    getOfflineRegions: function () { return S({ ok: true, regions: MOCK.offlineRegions }); },
    deleteOfflineRegion: function (id) { MOCK.offlineRegions = MOCK.offlineRegions.filter(function (r) { return r.id !== id; }); return '{"ok":true}'; },
    getCurrentLocation: function () { setTimeout(function () { if (window.updateUserLocation) window.updateUserLocation(55.6612, 37.9712, 8.5); }, 400); },

    // --- BLE ---
    setBleSensor: function (motorcycleId, mac) { var m = findMoto(motorcycleId); if (m) { m.ble_sensor_mac = mac || ''; if (!mac) { m.ble_last_sync = ''; m.ble_battery = null; } } return '{"ok":true}'; },
    getBleStatus: function () { return S({ available: MOCK.ble.available, enabled: MOCK.ble.enabled, scanning: MOCK.ble.scanning, mode: MOCK.ble.mode, lastError: MOCK.ble.lastError, hasPermissions: MOCK.ble.hasPermissions }); },
    isBleAvailable: function () { return MOCK.ble.available ? 'true' : 'false'; },
    startBleScan: function () { MOCK.ble.scanning = true; MOCK.ble.mode = 'bind'; setTimeout(function () { MOCK.ble.scanning = false; pushBleFound(); }, 800); return S({ ok: true, started: true }); },
    stopBleScan: function () { MOCK.ble.scanning = false; return '{"ok":true}'; },
    syncBleNow: function (motorcycleId) { var m = findMoto(motorcycleId); if (m && !m.ble_sensor_mac) return S({ ok: false, error: 'Для этого мотоцикла не привязан BLE-датчик' }); setTimeout(function () { pushBleFound(); if (window.onBleScanEvent) window.onBleScanEvent(S({ type: 'synced', message: m ? m.ble_sensor_mac : '', mode: 'sync', scanning: false })); }, 700); return S({ ok: true, started: true }); },
    startBleLiveRead: function (motorcycleId) { MOCK.ble.scanning = true; MOCK.ble.mode = 'live'; return S({ ok: true, started: true }); },
    getBleScanResults: function () { var d = MOCK.ble.device; return S([{ name: d.name, mac: d.mac, totalSeconds: Math.round(d.totalSeconds), hours: Math.round(d.totalSeconds / 360) / 10, currentRpm: d.currentRpm, batteryPercent: d.batteryPercent, engineStatus: d.engineStatus, rssi: d.rssi, seenAt: Date.now() }]); },

    // --- service intervals (регламенты) ---
    ensureServiceIntervals: function (motorcycleId) {
      var arr = MOCK.serviceIntervals[motorcycleId] || [];
      if (!arr.length) {
        var m = findMoto(motorcycleId); var et = m && m.engine_type === '2T' ? '2T' : '4T'; var hours = m ? Number(m.hours || 0) : 0;
        arr = baseIntervals(et, hours, uid() * 100); arr.forEach(function (x) { x.motorcycle_id = motorcycleId; });
        MOCK.serviceIntervals[motorcycleId] = arr;
        return S({ ok: true, seeded: true });
      }
      return S({ ok: true, seeded: false });
    },
    getServiceIntervals: function (motorcycleId) { return S(MOCK.serviceIntervals[motorcycleId] || []); },
    saveServiceInterval: function (json) {
      var o = JSON.parse(json); var arr = MOCK.serviceIntervals[o.motorcycle_id] || (MOCK.serviceIntervals[o.motorcycle_id] = []);
      if (o.id) { for (var i = 0; i < arr.length; i++) if (arr[i].id === o.id) { arr[i] = o; break; } }
      else { o.id = uid(); arr.push(o); }
      return S({ ok: true, id: o.id });
    },
    deleteServiceInterval: function (id) {
      Object.keys(MOCK.serviceIntervals).forEach(function (k) { MOCK.serviceIntervals[k] = MOCK.serviceIntervals[k].filter(function (x) { return x.id !== id; }); });
      return '{"ok":true}';
    },
    showServiceNotification: function (title, text) { console.log('[mock notification]', title, text); return '{"ok":true}'; }
  };

  // ---------------------------------------------------------------------------
  // Helpers used by the mock + studio simulation
  // ---------------------------------------------------------------------------
  function pushBleFound() {
    var d = MOCK.ble.device;
    var obj = { name: d.name, mac: d.mac, totalSeconds: Math.round(d.totalSeconds), hours: Math.round(d.totalSeconds / 360) / 10, currentRpm: d.currentRpm, batteryPercent: d.batteryPercent, engineStatus: d.engineStatus, rssi: d.rssi, seenAt: Date.now() };
    if (window.onBleDeviceFound) window.onBleDeviceFound(S(obj));
    if (window.onBleScanEvent) window.onBleScanEvent(S({ type: 'live', message: d.mac, mode: MOCK.ble.mode, scanning: MOCK.ble.scanning }));
  }
  function simulateTileDownload() {
    var total = 40, done = 0;
    var iv = setInterval(function () {
      done += 4; var saved = done; if (window.onTileDownloadProgress) window.onTileDownloadProgress(done, total, saved, 0, done >= total, '');
      if (done >= total) clearInterval(iv);
    }, 250);
  }
  function gpxFor(trackId) {
    var pts = MOCK.trackPoints[trackId] || [];
    var body = pts.map(function (p) { return '<trkpt lat="' + p.lat + '" lon="' + p.lon + '"><ele>' + p.ele + '</ele></trkpt>'; }).join('');
    return '<?xml version="1.0"?><gpx version="1.1" creator="EnduroLog"><trk><name>Track ' + trackId + '</name><trkseg>' + body + '</trkseg></trk></gpx>';
  }
  function downloadBlob(name, content, mime) {
    try { var blob = new Blob([content], { type: mime }); var url = URL.createObjectURL(blob); var a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 100); } catch (e) { console.warn('mock download failed', e); }
  }

  // ---------------------------------------------------------------------------
  // Studio simulation API (movement + sensor data). Used by studio.js.
  // ---------------------------------------------------------------------------
  var sim = {
    _timer: null, _heading: 0.6, _lat: 55.6612, _lon: 37.9712,
    on: function () { return !!sim._timer; },
    toggle: function () { return sim.on() ? sim.stop() : sim.start(); },
    start: function () {
      if (sim._timer) return true;
      MOCK.ble.device.engineStatus = 1;
      if (!MOCK.track.recording) bridge.startTrackRecording(1);
      sim._timer = setInterval(function () {
        // move the GPS fix along a wandering path
        sim._heading += (Math.random() - 0.5) * 0.5;
        var step = 0.00018;
        sim._lat += Math.sin(sim._heading) * step;
        sim._lon += Math.cos(sim._heading) * step;
        var speed = 12 + Math.random() * 40;
        MOCK.track.distanceKm = +(MOCK.track.distanceKm + (speed / 3600) * 1).toFixed(3);
        MOCK.track.durationSec += 1;
        MOCK.track.speedKmh = +speed.toFixed(0);
        MOCK.track.currentSpeedKmh = MOCK.track.speedKmh;
        MOCK.track.avgSpeedKmh = +(MOCK.track.distanceKm / (MOCK.track.durationSec / 3600) || 0).toFixed(1);
        MOCK.track.elevationGainM += Math.random() < 0.3 ? 1 : 0;
        MOCK.track.nowMs = Date.now();
        if (window.updateUserLocation) window.updateUserLocation(+sim._lat.toFixed(6), +sim._lon.toFixed(6), 6 + Math.random() * 4);
        // BLE sensor telemetry
        MOCK.ble.device.currentRpm = 2500 + Math.round(Math.random() * 6500);
        MOCK.ble.device.totalSeconds += 1;
        pushBleFound();
      }, 1000);
      return true;
    },
    stop: function () {
      if (sim._timer) { clearInterval(sim._timer); sim._timer = null; }
      MOCK.ble.device.engineStatus = 0; MOCK.ble.device.currentRpm = 0;
      return false;
    }
  };

  window.__STUDIO_MOCK__ = { data: MOCK, sim: sim, pushBleFound: pushBleFound, bridge: bridge };
  window.AndroidBridge = bridge;
  console.log('%c[Dev-Studio] mock AndroidBridge installed (' + Object.keys(bridge).length + ' methods)', 'color:#F3A505');
})();
