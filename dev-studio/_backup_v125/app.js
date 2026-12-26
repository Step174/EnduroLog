(() => {
  // Resolve the bridge lazily: it may be injected just after this script is parsed.
  const bridge = new Proxy({}, {
    get(_target, prop) {
      const b = window.AndroidBridge;
      if (!b) return undefined;
      const v = b[prop];
      return typeof v === 'function' ? v.bind(b) : v;
    }
  });

  // Beta diagnostics: mirror uncaught JS failures into the native ring buffer.
  let jsErrorReporting = false;
  function reportJsError(source, message, stack, critical) {
    if (jsErrorReporting) return;
    jsErrorReporting = true;
    try {
      const src = String(source || 'unknown').slice(0, 200);
      const msg = String(message || '').slice(0, 2000);
      const st = String(stack || '').slice(0, 4000);
      try { if (bridge.logJsError) bridge.logJsError(src, msg, st); } catch {}
      if (critical) {
        try { if (bridge.exportLogToDownloads) bridge.exportLogToDownloads('EnduroLog_CRASH'); } catch {}
      }
    } finally {
      jsErrorReporting = false;
    }
  }
  window.onerror = function(message, source, lineno, colno, error) {
    const msg = String(message || '');
    const stack = (error && error.stack) ? String(error.stack) : (source ? String(source) + ':' + lineno + ':' + colno : '');
    const critical = /(typeerror|referenceerror|rangeerror|syntaxerror|out of memory|androidbridge|bridge|failed to fetch)/i.test(msg);
    reportJsError('window.onerror', msg, stack, critical);
    return false;
  };
  window.onunhandledrejection = function(event) {
    const reason = event && event.reason;
    const msg = (reason && reason.message) ? String(reason.message) : String(reason || 'unhandled rejection');
    const stack = (reason && reason.stack) ? String(reason.stack) : '';
    reportJsError('unhandledrejection', msg, stack, true);
  };

  const state = {
    motorcycles: [],
    selectedId: null,
    activeMotorcycleId: null,
    editingMotoId: null,
    maintenance: [],
    consumables: [],
    setup: null,
    activeScreen: 'garage',
    photoTarget: null,
    season: 'summer',
    theme: 'tactical',
    mapVisualStyle: 'garmin',
    _styleKind: 'raster',
    tracks: [],
    selectedTrackId: null,
    trackMap: null,
    trackPolyline: null,
    trackMeMarker: null,
    trackState: null,
    recState: 'idle', // local optimistic state: idle | recording | paused
    localStartMs: 0,
    localPausedAccumMs: 0,
    localPauseStartMs: 0,
    lastTrackDistKm: 0,
    prevHoursById: {},   // motoId -> last known hours, for reminder diffing
    tileDownload: { active:false, done:0, total:0, saved:0, failed:0 },
    waypoints: [],
    waypointMarkers: {},
    route: null,        // { coords:[[lon,lat]...], turns:[{i,distM,angle,type}], dest:{lat,lon,name}, idx, totalM }
    trackNav: null,     // { trackId, coords, phase:'approach'|'follow', turns, idx, startLat, startLon, totalM }
  };

  const THEMES = ['tactical', 'enduro-orange', 'field-day'];
  function applyTheme(theme, persist) {
    const t = THEMES.includes(theme) ? theme : 'tactical';
    state.theme = t;
    document.documentElement.setAttribute('data-theme', t);
    if (persist) {
      try { localStorage.setItem('endurolog_theme', t); } catch {}
    }
    qa('#themeList .theme-option').forEach(btn => btn.classList.toggle('active', btn.dataset.theme === t));
    try { bridge.setStatusBarTheme(t); } catch {}
  }
  function initTheme() {
    let t = 'tactical';
    try { t = localStorage.getItem('endurolog_theme') || 'tactical'; } catch {}
    applyTheme(t, false);
  }

  // ---- Картографический визуальный стиль (векторный «Enduro Вектор») ----
  const MAP_STYLES = ['garmin', 'nightradar', 'tactical', 'classic'];
  const MAP_STYLE_SHORT = { garmin: 'Garmin', nightradar: 'Радар', tactical: 'Тактика', classic: 'OSM' };
  function applyMapVisualStyle(style, persist) {
    const s = MAP_STYLES.includes(style) ? style : 'garmin';
    state.mapVisualStyle = s;
    if (persist) { try { localStorage.setItem('mapVisualStyle', s); } catch {} }
    qa('.mapstyle-option').forEach(btn => btn.classList.toggle('active', btn.dataset.mapstyle === s));
    // Синхронизируем мини-кнопку стиля на карте (если карта уже создана).
    try {
      if (state._styleSetIcon) state._styleSetIcon(s);
      if (state._stylePillEl) { state._stylePillEl.setAttribute('data-style', s); state._stylePillEl.title = 'Стиль: ' + MAP_STYLE_SHORT[s]; }
    } catch {}
    // Если карта сейчас в векторном режиме — мгновенно перекрашиваем её.
    if (state.activeBaseLayer === 'enduroVector' && state.trackMap && state.trackMap.isStyleLoaded()) {
      try { applyVectorStyle(state.trackMap, s); } catch {}
    }
    // Цвета маршрута/стрелки подстраиваются под новый стиль.
    try { applyRoutePalette(); } catch {}
  }
  function initMapVisualStyle() {
    let s = 'garmin';
    try { s = localStorage.getItem('mapVisualStyle') || 'garmin'; } catch {}
    applyMapVisualStyle(s, false);
  }

  const $ = (id) => document.getElementById(id);
  const qa = (sel, el=document) => Array.from(el.querySelectorAll(sel));
  const onClick = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
  const on = (id, ev, fn, opts) => { const el = $(id); if (el) el.addEventListener(ev, fn, opts); };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmtNum = (v, digits=1) => { const n = Number(v); if (!Number.isFinite(n)) return digits ? '0.0' : '0'; return n.toLocaleString('ru-RU', {minimumFractionDigits:digits, maximumFractionDigits:digits}); };
  const fmtKm = (v) => { const n = Number(v); if (!Number.isFinite(n)) return '0'; return n.toLocaleString('ru-RU', {maximumFractionDigits:1}); };
  const today = () => { try { return JSON.parse(bridge.getAppInfo()).today; } catch { return new Date().toISOString().slice(0,10); } };
  const valOrEmpty = (v) => (v === null || v === undefined || v === '') ? '' : v;
  const numOrNull = (v) => { if (v === '' || v === null || v === undefined) return null; const n = Number(String(v).replace(',', '.')); return Number.isFinite(n) ? n : null; };
  const intOrNull = (v) => { if (v === '' || v === null || v === undefined) return null; const n = parseInt(String(v).replace(',', '.'),10); return Number.isFinite(n) ? n : null; };
  const clamp = (v,a,b) => Math.max(a, Math.min(b,v));

  function bridgeReady() {
    return !!(window.AndroidBridge && typeof window.AndroidBridge.getMotorcycles === 'function');
  }

  function loadMotorcycles() {
    let list = [];
    try { list = JSON.parse(bridge.getMotorcycles() || '[]'); } catch (e) { list = []; }
    if (!Array.isArray(list)) list = [];
    state.motorcycles = list;

    let saved = null;
    try { saved = localStorage.getItem('endurolog_selected_moto'); } catch (e) {}
    const previous = state.selectedId;
    const validSaved = !!(saved && list.some(m => String(m.id) === String(saved)));
    if (validSaved) state.selectedId = Number(saved);
    else state.selectedId = list.length ? list[0].id : null;
    state.activeMotorcycleId = state.selectedId;
    if (state.selectedId && !validSaved) {
      try { localStorage.setItem('endurolog_selected_moto', String(state.selectedId)); } catch (e) {}
    }

    renderMotoSelect();
    renderGarage();
    if (state.selectedId && state.selectedId !== previous) {
      loadMaintenance();
      loadSetupAndConsumables();
    }
    return state.selectedId;
  }

  function loadAll() {
    try {
      const info = JSON.parse(bridge.getAppInfo() || '{}');
      if (info.version) {
        const vp = $('versionPill'); if (vp) vp.textContent = 'v' + info.version;
        const about = $('aboutVersion');
        if (about) about.textContent = 'v' + info.version;
      }
    } catch {}
    loadMotorcycles();
    loadMaintenance();
    loadSetupAndConsumables();
    state.dataLoaded = true;
  }

  function selectedMoto() { return state.motorcycles.find(m => m.id === state.selectedId) || null; }
  function persistSelected() { if (state.selectedId) localStorage.setItem('endurolog_selected_moto', String(state.selectedId)); }

  function renderMotoSelect() {
    const sel = $('motoSelect');
    sel.innerHTML = '';
    if (!state.motorcycles.length) {
      const opt = document.createElement('option');
      opt.value = ''; opt.textContent = 'НЕТ МОТОЦИКЛОВ — ДОБАВЬТЕ ПЕРВЫЙ';
      sel.appendChild(opt); sel.disabled = true; return;
    }
    sel.disabled = false;
    for (const m of state.motorcycles) {
      const opt = document.createElement('option');
      opt.value = String(m.id);
      opt.textContent = `${m.model}${m.year ? ' ('+m.year+')' : ''}`;
      if (m.id === state.selectedId) opt.selected = true;
      sel.appendChild(opt);
    }
  }

  function renderGarage() {
    // v0.5.1: always keep a valid active motorcycle when the garage has data.
    if (state.motorcycles.length > 0) {
      const exists = state.motorcycles.some(m => String(m.id) === String(state.selectedId));
      if (state.selectedId === null || state.selectedId === undefined || !exists) {
        state.selectedId = state.motorcycles[0].id;
        state.activeMotorcycleId = state.selectedId;
        try { localStorage.setItem('endurolog_selected_moto', String(state.selectedId)); } catch (e) {}
        loadMaintenance();
        loadSetupAndConsumables();
      }
    }
    const moto = selectedMoto();
    const hoursEl = $('statHours');
    if (hoursEl) hoursEl.textContent = moto ? fmtNum(moto.hours, 1) : '0.0';
    const motoNameEl = $('motoName');
    if (motoNameEl) motoNameEl.textContent = moto
      ? `${moto.model || 'МОТОЦИКЛ'}${moto.year ? ' (' + moto.year + ')' : ''}`
      : 'ДОБАВЬТЕ МОТОЦИКЛ';
    const metaEl = $('motoMeta');
    if (metaEl) metaEl.textContent = moto
      ? [moto.year ? `Год: ${moto.year}` : null, moto.displacement ? `${moto.displacement} см³` : null, moto.engine_type ? `${moto.engine_type}` : null].filter(Boolean).join(' • ') || 'ДАННЫЕ МОТОЦИКЛА НЕ ЗАПОЛНЕНЫ'
      : 'ДОБАВЬТЕ ПЕРВЫЙ МОТОЦИКЛ, ЧТОБЫ ВЕСТИ УЧЁТ ТО И НАСТРОЕК.';
    const activeBadge = $('activeMotoBadge');
    if (activeBadge) {
      const many = state.motorcycles.length > 1;
      activeBadge.classList.toggle('multi', many);
      activeBadge.title = many ? 'Сменить активный мотоцикл' : 'Активный мотоцикл';
    }

    const photo = $('motoPhoto');
    const ph = $('motoPhotoPlaceholder');
    if (moto && moto.photo_uri) {
      photo.src = moto.photo_uri; photo.style.display = 'block'; ph.style.display = 'none';
      photo.onerror = () => { photo.style.display='none'; ph.style.display='flex'; };
    } else { photo.style.display = 'none'; ph.style.display = 'flex'; }

    const actions = $('motoActions');
    if (actions) actions.classList.toggle('hidden', state.motorcycles.length === 0);
    $('btnEditMoto').disabled = !moto;
    $('btnDeleteMoto').disabled = !moto;
    renderBleBadge(moto);
    renderUpcoming();
    // Show/hide the 2T oil-mix block according to the active motorcycle's engine type.
    const oilBlock = $('oilMixBlock');
    if (oilBlock) oilBlock.style.display = (moto && String(moto.engine_type || '4T').toUpperCase() === '2T') ? '' : 'none';
    // Unified reminder check on any hours change (BLE / GPS track / +0.5 / manual all funnel through loadAll -> renderGarage).
    if (moto) {
      const id = moto.id, cur = Number(moto.hours || 0);
      const prev = state.prevHoursById[id];
      if (prev === undefined || prev !== cur) {
        try { evaluateServiceReminders(id, prev == null ? cur : prev, cur); } catch (e) { console.warn('evaluateServiceReminders', e); }
        state.prevHoursById[id] = cur;
      }
    }
  }

  function renderBleBadge(moto) {
    const btn = $('btnBleStatus');
    const txt = $('bleBadgeText');
    if (!btn || !txt) return;
    if (!moto) {
      btn.classList.remove('active');
      txt.textContent = 'BLE: НЕТ МОТО';
      btn.disabled = true;
      return;
    }
    btn.disabled = false;
    const mac = (moto.ble_sensor_mac || '').trim();
    if (!mac) {
      btn.classList.remove('active');
      txt.textContent = 'BLE: НЕ ПРИВЯЗАН';
      btn.title = 'Датчик не привязан';
      return;
    }
    btn.classList.add('active');
    const batt = (moto.ble_battery === null || moto.ble_battery === undefined) ? null : Number(moto.ble_battery);
    const sync = moto.ble_last_sync ? formatSyncShort(moto.ble_last_sync) : 'НЕТ СИНХР.';
    const battTxt = (batt !== null && Number.isFinite(batt)) ? ` • ${Math.max(0, Math.min(100, Math.round(batt)))}%` : '';
    txt.textContent = `BLE: ${sync}${battTxt}`;
    btn.title = `MAC: ${mac}${moto.ble_last_sync ? '\nСинхронизация: ' + moto.ble_last_sync : ''}`;
  }

  function formatSyncShort(iso) {
    try {
      const d = new Date(iso);
      if (isNaN(d.getTime())) return String(iso).slice(0,16).replace('T',' ');
      const dd = String(d.getDate()).padStart(2,'0');
      const mm = String(d.getMonth()+1).padStart(2,'0');
      const hh = String(d.getHours()).padStart(2,'0');
      const mi = String(d.getMinutes()).padStart(2,'0');
      return `${dd}.${mm} ${hh}:${mi}`;
    } catch { return String(iso).slice(0,16).replace('T',' '); }
  }

  function getBleStatus() {
    try { return JSON.parse(bridge.getBleStatus ? bridge.getBleStatus() : '{}'); } catch { return {}; }
  }
  function getBleScanResults() {
    try { return JSON.parse(bridge.getBleScanResults ? bridge.getBleScanResults() : '[]'); } catch { return []; }
  }

  // --- BLE live telemetry (v0.6.1) ---
  function fmtBleClock(totalSeconds) {
    const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return `${h} Ч ${String(m).padStart(2,'0')} МИН ${String(sec).padStart(2,'0')} СЕК`;
  }
  function fmtBleHoursExact(totalSeconds) {
    const s = Math.max(0, Number(totalSeconds) || 0);
    const h = s / 3600;
    return (Math.round(h * 10) / 10).toFixed(1);
  }
  function getBleLivePacket(moto, devices) {
    const list = Array.isArray(devices) ? devices : getBleScanResults();
    const mac = ((moto && moto.ble_sensor_mac) || '').trim().toUpperCase();
    if (mac) {
      const found = list.find(d => String(d.mac || '').trim().toUpperCase() === mac);
      if (found) return found;
    }
    if (list.length) return list[list.length - 1];
    // Fallback: show last synced values from moto (no live RPM/seconds available).
    if (moto && moto.ble_last_sync) {
      return {
        mac: mac,
        batteryPercent: moto.ble_battery,
        hours: moto.hours,
        totalSeconds: Math.max(0, Math.round(Number(moto.hours || 0) * 3600)),
        currentRpm: null,
        engineStatus: null,
        _fromMoto: true
      };
    }
    return null;
  }
  function renderBleLiveTelemetry(moto, devices) {
    const panel = $('bleLivePanel');
    if (!panel) return;
    const pkt = getBleLivePacket(moto, devices);
    const rpm = pkt && pkt.currentRpm !== undefined && pkt.currentRpm !== null ? Math.max(0, Number(pkt.currentRpm) || 0) : null;
    const engineOn = pkt && (Number(pkt.engineStatus) === 1 || (rpm !== null && rpm > 0));
    const totalSeconds = pkt && pkt.totalSeconds !== undefined && pkt.totalSeconds !== null
      ? Math.max(0, Number(pkt.totalSeconds) || 0)
      : (moto ? Math.max(0, Math.round(Number(moto.hours || 0) * 3600)) : 0);
    const hasLive = !!(pkt && !pkt._fromMoto && (pkt.totalSeconds !== undefined || pkt.currentRpm !== undefined));
    const batt = pkt && pkt.batteryPercent !== undefined && pkt.batteryPercent !== null ? (Number(pkt.batteryPercent) + '%') : '—';
    const mac = pkt && pkt.mac ? String(pkt.mac) : ((moto && moto.ble_sensor_mac) || '—');
    const rpmText = (rpm === null ? '----' : String(Math.round(rpm)).padStart(4, '0'));
    const hoursExact = fmtBleHoursExact(totalSeconds);
    const clock = fmtBleClock(totalSeconds);

    panel.innerHTML = `
      <div class="ble-live-top">
        <div class="ble-live-title">ЖИВАЯ ТЕЛЕМЕТРИЯ</div>
        <div class="ble-live-badge ${engineOn ? 'on' : 'off'}">${engineOn ? '● МОТОР РАБОТАЕТ' : '○ ЗАГЛУШЕН'}</div>
      </div>
      <div class="ble-live-rpm">
        <span class="ble-live-rpm-value">${esc(rpmText)}</span>
        <span class="ble-live-rpm-unit">ОБ/МИН</span>
      </div>
      <div class="ble-live-grid">
        <div class="ble-live-metric">
          <div class="ble-live-label">НАРАБОТКА</div>
          <div class="ble-live-value">${esc(hoursExact)} Ч</div>
          <div class="ble-live-sub">${esc(clock)}</div>
        </div>
        <div class="ble-live-metric">
          <div class="ble-live-label">БАТАРЕЯ / СВЯЗЬ</div>
          <div class="ble-live-value">${esc(batt)}</div>
          <div class="ble-live-sub">${esc(mac)}${hasLive ? ' • LIVE' : ''}</div>
        </div>
      </div>
      <div class="ble-live-note">${hasLive ? 'Пакеты читаются в реальном времени (30 сек).' : 'Ожидание пакета от датчика… Запустите датчик/двигатель и держите окно открытым.'}</div>
    `;
  }
  function stopBleLiveRead() {
    if (state._bleLivePollTimer) { try { clearInterval(state._bleLivePollTimer); } catch {} state._bleLivePollTimer = null; }
    if (state._bleLiveStopTimer) { try { clearTimeout(state._bleLiveStopTimer); } catch {} state._bleLiveStopTimer = null; }
    state._bleLiveActive = false;
  }
  function startBleLiveReadForModal() {
    const moto = selectedMoto();
    if (!moto) return;
    stopBleLiveRead();
    state._bleLiveActive = true;
    const motoId = Number(moto.id) || 0;
    try {
      const res = JSON.parse((bridge.startBleLiveRead ? bridge.startBleLiveRead(motoId, 30) : bridge.startBleScan(10)) || '{}');
      if (!res.ok && res.error) {
        const line = $('bleStatusLine');
        if (line) { line.textContent = res.error; line.style.color = 'var(--danger, #c33)'; }
      }
    } catch (e) {
      const line = $('bleStatusLine');
      if (line) { line.textContent = 'Ошибка запуска BLE-чтения: ' + e; line.style.color = 'var(--danger, #c33)'; }
    }
    // Poll UI every 800ms while modal is open / until 30s elapsed.
    state._bleLivePollTimer = setInterval(() => {
      if (!document.getElementById('bleLivePanel')) { stopBleLiveRead(); return; }
      refreshBleModalState();
    }, 800);
    state._bleLiveStopTimer = setTimeout(() => {
      // Final refresh; scanning stops on native side by timeout too.
      if (document.getElementById('bleLivePanel')) refreshBleModalState();
      if (state._bleLivePollTimer) { try { clearInterval(state._bleLivePollTimer); } catch {} state._bleLivePollTimer = null; }
      state._bleLiveActive = false;
    }, 31000);
  }

  function renderBleFoundList(devices) {
    const box = $('bleFoundList');
    if (!box) return;
    if (!devices || !devices.length) {
      box.innerHTML = '<div class="muted" style="padding:8px 0;">Пока ничего не найдено. Нажмите «НАЙТИ ДАТЧИК» и держите окно открытым.</div>';
      return;
    }
    box.innerHTML = devices.map(d => {
      const name = esc(d.name || 'EnduroLog-HM');
      const mac = esc(d.mac || '');
      const hrs = (d.hours !== undefined && d.hours !== null) ? Number(d.hours).toFixed(1) : '—';
      const bat = (d.batteryPercent !== undefined && d.batteryPercent !== null) ? (Number(d.batteryPercent) + '%') : '—';
      const rpm = (d.currentRpm !== undefined && d.currentRpm !== null) ? Math.max(0, Number(d.currentRpm) || 0) : null;
      const engineOn = (Number(d.engineStatus) === 1 || (rpm !== null && rpm > 0));
      const totalSeconds = (d.totalSeconds !== undefined && d.totalSeconds !== null) ? Math.max(0, Number(d.totalSeconds) || 0) : null;
      const clock = totalSeconds !== null ? fmtBleClock(totalSeconds) : null;
      const rpmText = rpm === null ? '----' : String(Math.round(rpm)).padStart(4, '0');
      return `
        <div class="item" style="margin-bottom:8px;">
          <div class="body">
            <div class="title">${name}</div>
            <div class="sub">MAC: ${mac}</div>
            <div class="meta" style="flex-wrap:wrap;gap:6px;">
              <span class="ble-live-badge ${engineOn ? 'on' : 'off'}" style="font-size:10px;padding:3px 7px;">${engineOn ? '● МОТОР РАБОТАЕТ' : '○ ЗАГЛУШЕН'}</span>
              <span class="badge accent">${esc(rpmText)} ОБ/МИН</span>
            </div>
            <div class="sub" style="margin-top:6px;">МОТОЧАСЫ: <b style="color:var(--text)">${hrs} Ч</b>${clock ? ` <span class="muted">(${esc(clock)})</span>` : ''}</div>
            <div class="sub">БАТАРЕЯ: <b style="color:var(--text)">${esc(String(bat))}</b></div>
          </div>
          <div class="actions">
            <button class="btn btn-primary small-btn" data-ble-bind="${mac}">ПРИВЯЗАТЬ</button>
          </div>
        </div>`;
    }).join('');
    qa('[data-ble-bind]', box).forEach(btn => {
      btn.onclick = () => {
        const mac = btn.getAttribute('data-ble-bind') || '';
        const moto = selectedMoto();
        if (!moto || !mac) return;
        const res = JSON.parse(bridge.setBleSensor(moto.id, mac) || '{}');
        if (!res.ok) { alert('Ошибка привязки: ' + (res.error||'')); return; }
        try { bridge.stopBleScan && bridge.stopBleScan(); } catch {}
        stopBleLiveRead();
        closeModal(); loadAll();
        setTimeout(openBleModal, 120);
      };
    });
  }

  function refreshBleModalState() {
    const moto = selectedMoto();
    if (!moto) return;
    const mac = moto.ble_sensor_mac || '';
    const status = getBleStatus();
    const statusLine = $('bleStatusLine');
    if (statusLine) {
      const parts = [];
      parts.push(status.enabled ? 'BLUETOOTH: ВКЛ' : 'BLUETOOTH: ВЫКЛ');
      if (status.scanning) parts.push(status.mode === 'live' ? 'LIVE-ЧТЕНИЕ (30 СЕК)...' : 'СКАНИРОВАНИЕ...');
      if (status.lastError) parts.push('ОШИБКА: ' + status.lastError);
      statusLine.textContent = parts.join(' • ');
      statusLine.style.color = status.lastError ? 'var(--danger, #c33)' : '';
    }
    const scanBtn = $('btnBleScanNow');
    if (scanBtn) {
      scanBtn.disabled = !!status.scanning;
      if (status.scanning) {
        scanBtn.textContent = status.mode === 'live' ? 'ЧТЕНИЕ ДАННЫХ...' : 'ПОИСК...';
      } else {
        scanBtn.textContent = mac ? 'ОБНОВИТЬ / ЧИТАТЬ 30 СЕК' : 'НАЙТИ ДАТЧИК (30 СЕК)';
      }
    }
    const list = getBleScanResults();
    renderBleLiveTelemetry(moto, list);
    renderBleFoundList(list);
    const syncInfo = $('bleSyncInfo');
    if (syncInfo) {
      const batt = (moto.ble_battery === null || moto.ble_battery === undefined) ? '—' : (moto.ble_battery + '%');
      const sync = moto.ble_last_sync || 'ещё не было';
      syncInfo.innerHTML = mac
        ? `MAC: <b>${esc(mac)}</b><br>ПОСЛЕДНЯЯ СИНХРОНИЗАЦИЯ: <b>${esc(sync)}</b><br>БАТАРЕЯ (ПОСЛ. ПАКЕТ): <b>${esc(String(batt))}</b>`
        : 'Датчик не привязан. Держите окно открытым — при появлении пакета увидите RPM и секунды вживую, затем нажмите «ПРИВЯЗАТЬ».';
    }
  }

  window.onBleDeviceFound = function(payloadStr) {
    // payloadStr is a JSON string passed as quoted string
    try {
      const obj = JSON.parse(payloadStr);
      // merge into list by re-reading native list (source of truth)
      refreshBleModalState();
      // also quick update if modal has list
      const list = getBleScanResults();
      if (list && list.length) renderBleFoundList(list);
      // If scan was sync and modal open, refresh moto data shown after sync event will reload
      if (obj && obj.mac) { /* noop */ }
    } catch {}
  };
  window.onBleScanEvent = function(payloadStr) {
    try {
      const ev = JSON.parse(payloadStr);
      if (ev.type === 'synced') {
        // reload data so hours/battery/last sync update in UI
        loadAll();
        // keep modal open but refresh contents
        const modal = $('modal');
        if (modal && !modal.classList.contains('hidden')) {
          // re-render modal body values
          setTimeout(() => { openBleModal(); }, 50);
        }
        showToastSafe('Синхронизация BLE выполнена');
        return;
      }
      if (ev.type === 'timeout' || ev.type === 'started' || ev.type === 'error') {
        refreshBleModalState();
        if (ev.type === 'timeout') {
          // final refresh from native
          setTimeout(refreshBleModalState, 200);
        }
        if (ev.type === 'error' && ev.message) {
          const statusLine = $('bleStatusLine');
          if (statusLine) { statusLine.textContent = 'ОШИБКА: ' + ev.message; statusLine.style.color = 'var(--danger, #c33)'; }
        }
      }
    } catch {}
  };

  function showToastSafe(msg) {
    try {
      const t = document.createElement('div');
      t.textContent = msg;
      t.style.cssText = 'position:fixed;left:50%;bottom:86px;transform:translateX(-50%);background:#111;color:#fff;padding:10px 14px;border-radius:6px;z-index:9999;font-size:12px;opacity:.95;max-width:90vw;text-align:center;';
      document.body.appendChild(t);
      setTimeout(()=>{ t.remove(); }, 2200);
    } catch { try { alert(msg); } catch {} }
  }

  function openBleModal() {
    const moto = selectedMoto();
    if (!moto) return;
    const mac = (moto.ble_sensor_mac || '').trim();
    const bound = !!mac;
    const batt = (moto.ble_battery === null || moto.ble_battery === undefined) ? '—' : (moto.ble_battery + '%');
    const sync = moto.ble_last_sync || 'ещё не было';
    const status = getBleStatus();

    openModal('BLE-ДАТЧИК МОТОЧАСОВ', `
      <div class="field-wrap">
        <div class="muted" style="margin-bottom:10px;">ЭКОНОМНЫЙ РЕЖИМ: СКАНИРОВАНИЕ ТОЛЬКО ПО КНОПКЕ (10 СЕК) ИЛИ ПРИ ОТКРЫТИИ ПРИЛОЖЕНИЯ ДЛЯ ПРИВЯЗАННОГО ДАТЧИКА (5 СЕК). В ФОНЕ СКАН НЕ РАБОТАЕТ.</div>
      </div>
      <div class="field-wrap"><label>СТАТУС</label>
        <div class="input" id="bleSyncInfo" style="min-height:auto;line-height:1.6">${bound
          ? `MAC: <b>${esc(mac)}</b><br>BAT: <b>${esc(String(batt))}</b><br>ПОСЛЕДНЯЯ СИНХРОНИЗАЦИЯ: <b>${esc(sync)}</b>`
          : 'Датчик не привязан. Запустите поиск, выберите EnduroLog-HM и нажмите «ПРИВЯЗАТЬ».'}</div>
      </div>
      <div class="field-wrap">
        <div id="bleStatusLine" class="muted" style="font-size:12px;margin-bottom:8px;">${status.enabled ? 'BLUETOOTH: ВКЛ' : 'BLUETOOTH: ВЫКЛ / НЕДОСТУПЕН'}${status.scanning ? ' • СКАНИРОВАНИЕ...' : ''}${status.lastError ? ' • ' + esc(status.lastError) : ''}</div>
        <button class="btn btn-primary btn-block" id="btnBleScanNow" type="button">${bound ? 'СИНХРОНИЗИРОВАТЬ СЕЙЧАС' : 'НАЙТИ ДАТЧИК (10 СЕК)'}</button>
      </div>
      <div class="field-wrap"><label>НАЙДЕННЫЕ ДАТЧИКИ (EnduroLog-HM)</label>
        <div id="bleFoundList" style="max-height:240px;overflow:auto;"></div>
      </div>
      <div class="field-wrap"><label>MAC ВРУЧНУЮ (ТЕСТ/РЕЗЕРВ)</label><input class="input" id="bleMacInput" placeholder="НАПР. AA:BB:CC:DD:EE:FF" value="${esc(mac)}"></div>
      <div class="muted" style="font-size:12px">Для Android 10–11 требуется геолокация (системное разрешение) для BLE-сканирования. Данные геопозиции приложение не использует.</div>
    `, [
      {label:'ЗАКРЫТЬ', class:'btn btn-ghost', onClick: () => { try { bridge.stopBleScan && bridge.stopBleScan(); } catch {} closeModal(); }},
      {label:'ОТВЯЗАТЬ', class:'btn btn-danger-ghost', onClick: () => {
        const res = JSON.parse(bridge.setBleSensor(moto.id, '') || '{}');
        if (!res.ok) { alert('Ошибка: ' + (res.error||'')); return; }
        try { bridge.stopBleScan && bridge.stopBleScan(); } catch {}
        closeModal(); loadAll();
      }},
      {label:'СОХРАНИТЬ MAC', class:'btn btn-secondary', onClick: () => {
        const val = ($('bleMacInput') ? $('bleMacInput').value.trim() : '');
        const res = JSON.parse(bridge.setBleSensor(moto.id, val) || '{}');
        if (!res.ok) { alert('Ошибка: ' + (res.error||'')); return; }
        closeModal(); loadAll();
      }}
    ]);

    // wire scan button
    const scanBtn = $('btnBleScanNow');
    if (scanBtn) {
      scanBtn.onclick = () => {
        const m = selectedMoto();
        if (!m) return;
        const mm = (m.ble_sensor_mac || '').trim();
        let res;
        if (mm) {
          res = JSON.parse(bridge.syncBleNow(m.id) || '{}');
        } else {
          res = JSON.parse(bridge.startBleScan(10) || '{}');
        }
        if (!res.ok) {
          const line = $('bleStatusLine');
          if (line) { line.textContent = (res.error || 'Ошибка BLE-сканирования'); line.style.color = 'var(--danger, #c33)'; }
          if (res.error) alert(res.error);
          refreshBleModalState();
          return;
        }
        refreshBleModalState();
        // poll list a few times while modal open
        let ticks = 0;
        const timer = setInterval(() => {
          ticks++;
          const overlay = $('modal');
          if (!overlay || overlay.classList.contains('hidden')) { clearInterval(timer); return; }
          refreshBleModalState();
          const st = getBleStatus();
          if (!st.scanning || ticks > 14) { clearInterval(timer); refreshBleModalState(); }
        }, 1000);
      };
    }
    refreshBleModalState();
    // initial list render
    renderBleFoundList(getBleScanResults());
  }

  function maintCategoryTone(cat) {
    const c = String(cat || '').toLowerCase();
    if (c.includes('двиг')) return 'engine';
    if (c.includes('подвес')) return 'suspension';
    if (c.includes('трансм')) return 'drivetrain';
    if (c.includes('торм')) return 'brakes';
    if (c.includes('элект')) return 'electrics';
    return 'other';
  }
  function iconForCategory(cat) {
    const tone = maintCategoryTone(cat);
    const sw = 'stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"';
    if (tone === 'engine') return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" ${sw}><path d="M8 4h8v6H8z"/><path d="M6 10h12v7H6z"/><path d="M10 17v3M14 17v3M9 13h6"/></svg>`;
    if (tone === 'suspension') return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" ${sw}><path d="M7 4h10M7 20h10M9 4l6 4-6 4 6 4-6 4"/></svg>`;
    if (tone === 'drivetrain') return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" ${sw}><circle cx="7" cy="12" r="3"/><circle cx="17" cy="12" r="3"/><path d="M10 12h4M7 9l10 6M7 15l10-6"/></svg>`;
    if (tone === 'brakes') return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" ${sw}><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.5"/><path d="M12 4v3M12 17v3M4 12h3M17 12h3"/></svg>`;
    if (tone === 'electrics') return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" ${sw}><path d="M13 2 5 13h6l-1 9 9-12h-6l1-8Z"/></svg>`;
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" ${sw}><path d="M14.7 6.3a4 4 0 0 0-5.2 5.2L4 17l3 3 5.5-5.5a4 4 0 0 0 5.2-5.2l-3 3-2.5-2.5 2.5-3Z"/></svg>`;
  }

  function getServiceIntervals(id) {
    try { if (bridge.ensureServiceIntervals) bridge.ensureServiceIntervals(id); } catch {}
    try { return JSON.parse((bridge.getServiceIntervals && bridge.getServiceIntervals(id)) || '[]'); } catch { return []; }
  }

  function syncOilPresets() {
    const cur = String((($('s_oil_ratio') || {}).value || '')).trim();
    qa('.oil-preset').forEach(b => b.classList.toggle('active', b.dataset.oil === cur));
  }

  // ---------- Service intervals (регламенты) modal ----------
  function openIntervalsModal() {
    const moto = selectedMoto();
    if (!moto) { alert('Сначала добавьте мотоцикл.'); return; }
    renderIntervalsList(moto);
  }
  function renderIntervalsList(moto) {
    const MOT = moto || selectedMoto();
    if (!MOT) { closeModal(); return; }
    const list = getServiceIntervals(MOT.id);
    const cur = Number(MOT.hours || 0);
    const rows = list.map(iv => {
      const next = Number(iv.last_service_hours || 0) + Number(iv.interval_hours || 0);
      const rem = next - cur;
      const state = rem <= 0 ? 'overdue' : (rem <= 1 ? 'soon' : 'ok');
      const remText = rem <= 0 ? `просрочено ${fmtNum(Math.abs(rem),1)} м/ч` : `осталось ${fmtNum(rem,1)} м/ч`;
      return `<div class="iv-card iv-${state} ${iv.is_enabled ? '' : 'iv-off'}" data-ivid="${iv.id}">
        <div class="iv-main">
          <div class="iv-title">${esc(iv.title || 'Регламент')}</div>
          <div class="iv-meta">${esc(iv.category || '')} • каждые ${fmtNum(iv.interval_hours,1)} м/ч • след. при ${fmtNum(next,1)} м/ч <span class="iv-rem">(${remText})</span></div>
        </div>
        <div class="iv-controls">
          <input class="input iv-hours" type="number" step="0.5" inputmode="decimal" value="${iv.interval_hours ?? ''}" data-ivid="${iv.id}" title="Интервал, м/ч">
          <button class="icon-btn iv-edit" data-ivid="${iv.id}" title="Переименовать"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg></button>
          <button class="icon-btn iv-toggle" data-ivid="${iv.is_enabled?'1':'0'}-${iv.id}" title="Вкл/выкл">${iv.is_enabled ? '✓' : '—'}</button>
          <button class="icon-btn iv-del danger-ghost" data-ivid="${iv.id}" title="Удалить"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M6 7h12M9 7V5h6v2M8 7l1 12h6l1-12"/></svg></button>
        </div>
      </div>`;
    }).join('');
    openModal('РЕГЛАМЕНТЫ ТО — ' + (MOT.model || 'МОТОЦИКЛ'), `
      <div class="iv-hint">Базовые интервалы обслуживания. Меняйте шаг часов, переименуйте, отключайте ненужное или добавляйте своё. Отметка «Выполнено» в Журнале ТО сбрасывает отсчёт по категории.</div>
      <div class="iv-list">${rows || '<div class="empty">Регламентов нет. Добавьте первый.</div>'}</div>
      <div class="iv-add">
        <div class="row2">
          <div class="field-wrap"><label>НАЗВАНИЕ</label><input class="input" id="iv_new_title" placeholder="НАПР. ЗАМЕНА ЦЕПИ"></div>
          <div class="field-wrap"><label>КАТЕГОРИЯ</label>
            <select class="select" id="iv_new_cat">
              <option>Двигатель</option><option>Подвеска</option><option>Трансмиссия</option><option>Тормоза</option><option>Электрика</option><option>Прочее</option>
            </select>
          </div>
          <div class="field-wrap"><label>ШАГ, М/Ч</label><input class="input" id="iv_new_hours" type="number" step="0.5" inputmode="decimal" placeholder="20"></div>
        </div>
        <button class="btn btn-secondary" id="btnIvAdd" type="button">+ ДОБАВИТЬ РЕГЛАМЕНТ</button>
      </div>
    `, [
      {label:'ЗАКРЫТЬ', class:'btn btn-ghost', onClick: () => { closeModal(); loadAll(); }},
    ]);

    // wire interval controls
    const ivEl = $('modalBody');
    if (!ivEl) return;
    ivEl.querySelectorAll('.iv-hours').forEach(inp => {
      inp.addEventListener('change', () => {
        const id = Number(inp.dataset.ivid);
        const iv = getServiceIntervals(MOT.id).find(x => x.id === id); if (!iv) return;
        iv.interval_hours = numOrNull(inp.value) ?? 0;
        bridge.saveServiceInterval(JSON.stringify(Object.assign(iv, { motorcycle_id: MOT.id })));
        renderIntervalsList(MOT);
      });
    });
    ivEl.querySelectorAll('.iv-edit').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.ivid);
        const iv = getServiceIntervals(MOT.id).find(x => x.id === id); if (!iv) return;
        const t = prompt('Название регламента:', iv.title || '');
        if (t === null) return;
        iv.title = t.trim() || iv.title;
        bridge.saveServiceInterval(JSON.stringify(Object.assign(iv, { motorcycle_id: MOT.id })));
        renderIntervalsList(MOT);
      });
    });
    ivEl.querySelectorAll('.iv-toggle').forEach(btn => {
      btn.addEventListener('click', () => {
        const [flag, idStr] = String(btn.dataset.ivid).split('-');
        const id = Number(idStr);
        const iv = getServiceIntervals(MOT.id).find(x => x.id === id); if (!iv) return;
        iv.is_enabled = !(flag === '1');
        bridge.saveServiceInterval(JSON.stringify(Object.assign(iv, { motorcycle_id: MOT.id })));
        renderIntervalsList(MOT);
      });
    });
    ivEl.querySelectorAll('.iv-del').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.ivid);
        if (!confirm('Удалить регламент?')) return;
        bridge.deleteServiceInterval(id);
        renderIntervalsList(MOT);
      });
    });
    const addBtn = $('btnIvAdd');
    if (addBtn) addBtn.addEventListener('click', () => {
      const title = ($('iv_new_title').value || '').trim();
      const hours = numOrNull($('iv_new_hours').value);
      if (!title) { alert('Введите название.'); return; }
      if (hours == null || hours <= 0) { alert('Укажите шаг в м/ч.'); return; }
      bridge.saveServiceInterval(JSON.stringify({ motorcycle_id: MOT.id, category: $('iv_new_cat').value, title, interval_hours: hours, last_service_hours: cur, is_enabled: true }));
      $('iv_new_title').value = ''; $('iv_new_hours').value = '';
      renderIntervalsList(MOT);
    });
  }

  function renderUpcoming() {
    const countEl = $('upcomingCount');
    const moto = selectedMoto();
    const noPlan = 'Нет плановых интервалов';
    const setCount = (text) => { if (countEl) countEl.textContent = text; };

    if (!moto) {
      setCount('Сначала добавьте мотоцикл');
      setNextService(0, noPlan);
      return;
    }
    const cur = Number(moto.hours || 0);
    const enriched = [];

    // Source 1: manual maintenance plans (next_hours_interval / next_days_interval).
    const items = JSON.parse(bridge.getMaintenance(moto.id, 'Все', '') || '[]');
    for (const r of items) {
      if (!((r.next_hours_interval && Number(r.next_hours_interval) > 0) || (r.next_days_interval && Number(r.next_days_interval) > 0))) continue;
      const dueHours = r.next_hours_interval ? (Number(r.hours || 0) + Number(r.next_hours_interval)) : null;
      const dueDate = r.next_days_interval ? addDays(r.date || today(), Number(r.next_days_interval)) : null;
      const hoursLeft = dueHours != null ? (dueHours - cur) : null;
      const daysLeft = dueDate ? daysBetween(today(), dueDate) : null;
      let score = 999999;
      if (hoursLeft != null) score = Math.min(score, hoursLeft * 10);
      if (daysLeft != null) score = Math.min(score, daysLeft);
      enriched.push({ ...r, dueHours, dueDate, hoursLeft, daysLeft, score, src: 'maint' });
    }

    // Source 2: automatic service intervals (hours-based).
    for (const iv of getServiceIntervals(moto.id)) {
      if (!iv.is_enabled) continue;
      const dueHours = Number(iv.last_service_hours || 0) + Number(iv.interval_hours || 0);
      const hoursLeft = dueHours - cur;
      enriched.push({ id: iv.id, title: iv.title, category: iv.category, hours: iv.last_service_hours,
        next_hours_interval: iv.interval_hours, dueHours, dueDate: null, hoursLeft, daysLeft: null,
        score: hoursLeft * 10, src: 'interval' });
    }

    if (!enriched.length) {
      setCount(noPlan);
      setNextService(0, noPlan);
      return;
    }
    enriched.sort((a, b) => a.score - b.score);
    const best = enriched[0];

    const intervalHours = Number(best.next_hours_interval || 0);
    let remainPct;
    if (intervalHours > 0 && best.dueHours != null) {
      const remainingHours = Math.max(0, Number(best.dueHours) - cur);
      remainPct = Math.min(100, Math.max(0, Math.round((remainingHours / intervalHours) * 100)));
    } else if (best.next_days_interval) {
      const totalDays = Number(best.next_days_interval) || 1;
      const leftDays = best.daysLeft != null ? Math.max(0, best.daysLeft) : 0;
      remainPct = Math.min(100, Math.max(0, Math.round((leftDays / totalDays) * 100)));
    } else if (best.dueDate) {
      const totalDays = Number(best.next_days_interval) || Math.max(1, daysBetween(best.date || today(), best.dueDate));
      const leftDays = Math.max(0, daysBetween(today(), best.dueDate));
      remainPct = Math.min(100, Math.max(0, Math.round((leftDays / totalDays) * 100)));
    } else {
      remainPct = 0;
    }
    const level = remainPct <= 0 ? 'crit' : (remainPct <= 25 ? 'warn' : 'ok');

    const whenParts = [];
    if (best.hoursLeft != null) whenParts.push(best.hoursLeft < 0 ? `просрочено на ${fmtNum(Math.abs(best.hoursLeft),1)} м/ч` : `через ${fmtNum(best.hoursLeft,1)} м/ч`);
    if (best.daysLeft != null) whenParts.push(`через ${best.daysLeft} дн.`);
    const when = whenParts.length ? whenParts.join(' • ') : 'интервал задан';
    setCount(`${enriched.length} зап. • ${when} • ${best.title || 'ТО'}`);

    let remainText = noPlan;
    if (best.hoursLeft != null) remainText = best.hoursLeft < 0 ? `Просрочено: ${fmtNum(Math.abs(best.hoursLeft),1)} м/ч` : `Осталось: ${fmtNum(best.hoursLeft,1)} м/ч`;
    else if (best.daysLeft != null) remainText = `Осталось: ${best.daysLeft} дн.`;
    setNextService(remainPct, remainText, level);
  }

  function setNextService(pct, remainText, level) {
    const pctEl = $('nextServicePercent');
    const barEl = $('nextServiceBar');
    const remainEl = $('nextServiceRemain');
    const value = Math.round(clamp(Number(pct) || 0, 0, 100));
    if (pctEl) pctEl.textContent = value + '%';
    if (barEl) { barEl.style.width = value + '%'; barEl.classList.remove('warn', 'crit'); if (level === 'warn') barEl.classList.add('warn'); else if (level === 'crit') barEl.classList.add('crit'); }
    if (remainEl) remainEl.textContent = remainText || 'Нет плановых интервалов';
  }

  // Unified reminder engine: runs on every hours change from any source.
  function evaluateServiceReminders(motorcycleId, prevHours, newHours) {
    const moto = state.motorcycles.find(m => m.id === motorcycleId) || selectedMoto();
    const intervals = getServiceIntervals(motorcycleId);
    const due = [];
    for (const iv of intervals) {
      if (!iv.is_enabled) continue;
      const next = Number(iv.last_service_hours || 0) + Number(iv.interval_hours || 0);
      const remaining = next - Number(newHours || 0);
      if (remaining <= 1.0) due.push({ iv, next, remaining });
    }
    const banner = $('serviceBanner');
    if (banner && motorcycleId === state.selectedId) {
      if (due.length) {
        const overdue = due.some(d => d.remaining <= 0);
        const worst = due.slice().sort((a, b) => a.remaining - b.remaining)[0];
        banner.classList.remove('hidden', 'soon', 'overdue');
        banner.classList.add(overdue ? 'overdue' : 'soon');
        const t = $('serviceBannerTitle'), b = $('serviceBannerBody');
        if (t) t.textContent = overdue ? 'Пора провести ТО!' : 'Скоро ТО';
        if (b) b.textContent = (worst.iv.title || 'Регламент') + (overdue
          ? ` — просрочено на ${fmtNum(Math.abs(worst.remaining), 1)} м/ч`
          : ` — осталось ${fmtNum(worst.remaining, 1)} м/ч`);
      } else {
        banner.classList.add('hidden');
      }
    }
    const model = moto ? (moto.model || 'мотоцикл') : 'мотоцикл';
    for (const d of due) {
      const key = `notified_${motorcycleId}_${d.iv.id}_${Math.round(d.next * 10)}`;
      let seen = false; try { seen = localStorage.getItem(key) === '1'; } catch {}
      if (seen) continue;
      try { localStorage.setItem(key, '1'); } catch {}
      const overdue = d.remaining <= 0;
      const title = (overdue ? 'EnduroLog: пора ТО — ' : 'EnduroLog: скоро ТО — ') + model;
      const text = (d.iv.title || 'Регламент') + (overdue
        ? ` — просрочено на ${fmtNum(Math.abs(d.remaining), 1)} м/ч`
        : ` — осталось ${fmtNum(d.remaining, 1)} м/ч`) + '.';
      try { if (bridge.showServiceNotification) bridge.showServiceNotification(title, text); } catch {}
    }
  }

  function addDays(dateStr, days) { const d = new Date(dateStr + 'T00:00:00'); if (isNaN(d.getTime())) return dateStr; d.setDate(d.getDate() + Number(days||0)); return d.toISOString().slice(0,10); }
  function daysBetween(a, b) { const da = new Date(a + 'T00:00:00'); const db = new Date(b + 'T00:00:00'); return Math.round((db - da) / 86400000); }
  function iconWrench(){ return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M14 7l3 3-7 7H7v-3zM14 7l1-3 2 2-3 1z"/></svg>'; }
  function iconBike(){ return '<svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 9.5A1.5 1.5 0 0 1 4 8h2l1.2-2h7.6L16 8h2a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 18 19H6a1.5 1.5 0 0 1-1.5-1.5Z"/><circle cx="12" cy="13.5" r="3.3"/><path d="M20 3.5v3M18.5 5h3"/></svg>'; }
  function iconCamera(){ return '<svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="M7 7l1.2-2h7.6L17 7h2a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h2Z"/><circle cx="12" cy="13" r="3.2"/></svg>'; }
  function photoPlaceholder(iconFn, label='НЕТ ФОТО') {
    return `<div class="photo-empty">${iconFn()}<span>${esc(label)}</span></div>`;
  }
  function photoPreviewHTML(uri, iconFn, label='НЕТ ФОТО') {
    if (uri) {
      return `<img src="${esc(uri)}" style="width:100%;height:100%;object-fit:cover;display:block">`;
    }
    return photoPlaceholder(iconFn, label);
  }
  function setPreview(el, uri, iconFn, label='НЕТ ФОТО') {
    if (!el) return;
    el.innerHTML = photoPreviewHTML(uri, iconFn, label);
  }
  // ---------- Maintenance ----------
  function loadMaintenance() {
    const moto = selectedMoto();
    if (!moto) { state.maintenance = []; renderMaintenance(); return; }
    const cat = $('maintCategory').value || 'Все';
    const qv = $('maintSearch').value || '';
    state.maintenance = JSON.parse(bridge.getMaintenance(moto.id, cat, qv) || '[]');
    renderMaintenance();
  }

  function maintStripeClass(cat) {
    const t = maintCategoryTone(cat);
    return 'stripe-' + t;
  }
  function fmtDateRuShort(dateStr) {
    const s = String(dateStr || '').trim();
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[3]}.${m[2]}.${m[1]}`;
    return s || '—';
  }
  function renderMaintStats() {
    const moto = selectedMoto();
    let all = [];
    try {
      if (moto) all = JSON.parse(bridge.getMaintenance(moto.id, 'Все', '') || '[]');
    } catch {}
    const countEl = $('maintStatsCount');
    const lastEl = $('maintStatsLast');
    const hoursEl = $('maintStatsHours');
    if (countEl) countEl.textContent = String(all.length);
    if (lastEl) lastEl.textContent = all.length ? fmtDateRuShort(all[0].date) : '—';
    // "На момент ТО": show hours of latest maintenance record; fallback to current moto hours.
    const h = (all.length && all[0].hours != null && all[0].hours !== '') ? Number(all[0].hours) : (moto ? Number(moto.hours || 0) : 0);
    if (hoursEl) hoursEl.textContent = fmtNum(Number.isFinite(h) ? h : 0, 1);
  }

  function renderUpcomingWork() {
    const panel = $('upcomingPanel'), box = $('upcomingWork');
    if (!panel || !box) return;
    const moto = selectedMoto();
    if (!moto) { panel.style.display = 'none'; return; }
    const cur = Number(moto.hours || 0);
    const ivs = getServiceIntervals(moto.id).filter(iv => iv.is_enabled && Number(iv.interval_hours) > 0);
    const rows = ivs.map(iv => {
      const interval = Number(iv.interval_hours);
      const due = Number(iv.last_service_hours || 0) + interval;
      const remaining = due - cur;
      const pct = Math.min(100, Math.max(0, Math.round((Math.max(0, remaining) / interval) * 100)));
      return { id: iv.id, title: iv.title || 'Регламент', category: iv.category || 'Прочее', remaining, interval, pct };
    }).sort((a, b) => a.remaining - b.remaining).slice(0, 3);
    if (!rows.length) { panel.style.display = 'none'; return; }
    panel.style.display = '';
    box.innerHTML = rows.map(r => {
      const rem = r.remaining < 0 ? `Просрочено на ${fmtNum(Math.abs(r.remaining),1)} м/ч` : `через ${fmtNum(r.remaining,1)} м/ч`;
      const lvl = r.pct <= 0 ? 'crit' : (r.pct <= 25 ? 'warn' : 'ok');
      return '<div class="upcoming-card">'
        + '<div class="upcoming-top"><span class="upcoming-title">' + esc(r.title) + '</span>'
        + '<span class="upcoming-rem ' + lvl + '">' + rem + '</span></div>'
        + '<div class="upcoming-bar"><span class="upcoming-bar-fill ' + lvl + '" style="width:' + r.pct + '%"></span></div>'
        + '<div class="upcoming-foot"><span class="upcoming-cat">' + esc(r.category) + '</span>'
        + '<button type="button" class="upcoming-done" data-uact="done" data-id="' + r.id + '" data-title="' + esc(r.title) + '" data-cat="' + esc(r.category) + '">✓ Выполнено</button></div>'
        + '</div>';
    }).join('');
    qa('[data-uact="done"]', box).forEach(b => b.onclick = () => {
      if (!confirm('Отметить «' + b.dataset.title + '» выполненным на текущих моточасах?')) return;
      try {
        bridge.saveMaintenance(JSON.stringify({ motorcycle_id: moto.id, category: b.dataset.cat, title: b.dataset.title, date: today(), hours: cur, km: Number(moto.km || 0), cost: 0, notes: 'Выполнено по регламенту', reminder_enabled: false }));
      } catch {}
      try { if (bridge.evaluateReminders) bridge.evaluateReminders(moto.id); } catch {}
      loadAll();
      showToastSafe('Работа выполнена — счётчик сброшен');
    });
  }

  function renderMaintenance() {
    const list = $('maintList');
    if (!list) return;
    list.innerHTML = '';
    const moto = selectedMoto();
    renderUpcomingWork();
    if (!moto) {
      list.innerHTML = '<div class="empty">СНАЧАЛА ДОБАВЬТЕ МОТОЦИКЛ В ГАРАЖЕ</div>';
      renderMaintStats();
      return;
    }
    renderMaintStats();
    if (!state.maintenance.length) { list.innerHTML = '<div class="empty">ЗАПИСЕЙ ПОКА НЕТ. ДОБАВЬТЕ РАБОТУ ПО ТО.</div>'; return; }
    for (const r of state.maintenance) {
      const el = document.createElement('div');
      const tone = maintCategoryTone(r.category);
      const stripe = maintStripeClass(r.category);
      el.className = 'maint-card ' + stripe;
      el.dataset.mact = 'edit';
      el.dataset.id = String(r.id);
      const metaParts = [];
      if (r.date) metaParts.push(`<span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></svg>${esc(r.date)}</span>`);
      if (r.hours != null && r.hours !== '') metaParts.push(`<span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/></svg>${esc(fmtNum(r.hours,1))} м/ч</span>`);
      if (r.km != null && r.km !== '') metaParts.push(`<span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 19h16"/><path d="M6 16 9 8l3 4 3-6 3 10"/></svg>${esc(fmtKm(r.km))} км</span>`);
      const photoSrc = String(r.photo_uri || r.photo_path || '').trim();
      const photo = photoSrc
        ? `<img class="maint-card-thumb" src="${esc(photoSrc)}" alt="" loading="lazy" onerror="this.style.display='none'">`
        : `<span class="maint-card-thumb maint-card-thumb-empty" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M7 7l1.2-2h7.6L17 7h2a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h2Z"/><circle cx="12" cy="13" r="3.2"/></svg></span>`;
      el.innerHTML = `
        <div class="maint-card-icon">${iconForCategory(r.category)}</div>
        <div class="maint-card-body">
          <div class="maint-card-title">${esc(r.title || 'РАБОТА')}</div>
          <div class="maint-card-meta">${metaParts.join('') || `<span>${esc(r.category || '')}</span>`}</div>
          <div class="maint-card-badges">
            <span class="maint-card-cat">${esc(r.category || 'Прочее')}</span>
            <span class="maint-card-done">✓ Выполнено</span>
          </div>
        </div>
        <div class="maint-card-right">
          ${photo}
          <button class="maint-arrow-btn maint-card-arrow" data-mact="edit" data-id="${r.id}" aria-label="Открыть запись" title="Открыть">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m9 6 6 6-6 6"/></svg>
          </button>
        </div>`;
      list.appendChild(el);
    }
  }

  function openMaintenanceForm(record) {
    const moto = selectedMoto();
    if (!moto) { alert('Сначала добавьте мотоцикл.'); return; }
    const MAINT_CATS = ['Двигатель','Подвеска','Трансмиссия','Тормоза','Электрика','Прочее'];
    const r = record || { category:'Двигатель', title:'', date: today(), hours: moto.hours, km: moto.km, cost:'', notes:'', photo_path:null, photo_uri:'', next_hours_interval:'', next_days_interval:'', reminder_enabled:false };
    const recCatRaw = String(r.category || '').trim();
    const recCat = MAINT_CATS.find(c => c.toLowerCase() === recCatRaw.toLowerCase()) || (recCatRaw || (record && record.id ? 'Прочее' : 'Двигатель'));
    state.photoTarget = { type:'maintenance', path: r.photo_path || null, uri: r.photo_uri || '' };
    openModal(record ? 'РЕДАКТИРОВАТЬ ЗАПИСЬ ТО' : 'НОВАЯ ЗАПИСЬ ТО', `
      <div class="row2">
        <div class="field-wrap"><label>КАТЕГОРИЯ</label>
          <select class="select" id="f_cat">
            ${MAINT_CATS.map(c=>`<option value="${esc(c)}" ${recCat===c?'selected':''}>${c}</option>`).join('')}
          </select>
        </div>
        <div class="field-wrap"><label>ДАТА</label><input class="input" id="f_date" type="date" value="${esc(r.date || today())}"></div>
      </div>
      <div class="field-wrap"><label>НАЗВАНИЕ РАБОТЫ</label><input class="input" id="f_title" placeholder="НАПРИМЕР: ЗАМЕНА МАСЛА В ДВИГАТЕЛЕ" value="${esc(r.title||'')}"></div>
      <div class="row2">
        <div class="field-wrap"><label>МОТОЧАСЫ НА МОМЕНТ ТО</label><input class="input" id="f_hours" type="number" step="0.1" inputmode="decimal" value="${r.hours ?? ''}"></div>
        <div class="field-wrap"><label>ПРОБЕГ (КМ)</label><input class="input" id="f_km" type="number" step="0.1" inputmode="decimal" value="${r.km ?? ''}"></div>
      </div>
      <div class="field-wrap"><label>СТОИМОСТЬ (₽)</label><input class="input" id="f_cost" type="number" step="0.01" inputmode="decimal" value="${r.cost ?? ''}"></div>
      <div class="field-wrap"><label>ЗАМЕТКИ</label><textarea class="input textarea" id="f_notes" rows="3" placeholder="ЧТО СДЕЛАНО, ДЕТАЛИ, МОМЕНТЫ...">${esc(r.notes||'')}</textarea></div>
      <div class="row2">
        <div class="field-wrap"><label>СЛЕДУЮЩЕЕ ТО ЧЕРЕЗ (М/Ч)</label><input class="input" id="f_next_h" type="number" step="0.1" inputmode="decimal" value="${r.next_hours_interval ?? ''}" placeholder="НАПР. 10"></div>
        <div class="field-wrap"><label>СЛЕДУЮЩЕЕ ТО ЧЕРЕЗ (ДНЕЙ)</label><input class="input" id="f_next_d" type="number" step="1" inputmode="numeric" value="${r.next_days_interval ?? ''}" placeholder="НАПР. 90"></div>
      </div>
      <div class="field-wrap"><label style="display:flex;gap:10px;align-items:center;color:#d8d5cb;"><input type="checkbox" id="f_remind" ${r.reminder_enabled ? 'checked':''} style="width:18px;height:18px"> ВКЛЮЧИТЬ НАПОМИНАНИЕ О ТО</label>
        <div class="muted" style="font-size:12px">УВЕДОМЛЕНИЕ ПО ДАТЕ СРАБОТАЕТ ПРИ ЗАДАННОМ ИНТЕРВАЛЕ В ДНЯХ. ПО МОТОЧАСАМ ОСТАТОК ПОКАЗЫВАЕТСЯ НА ГЛАВНОМ ЭКРАНЕ.</div>
      </div>
      <div class="field-wrap"><label>ФОТО РАБОТЫ / ДЕТАЛИ</label>
        <div class="photo-pick">
          <div class="preview" id="maintPhotoPreview">${photoPreviewHTML(r.photo_uri, iconCamera, 'НЕТ ФОТО')}</div>
          <div style="display:flex;flex-direction:column;gap:8px;">
            <button class="btn btn-secondary" id="btnPickMaintPhoto" type="button">ВЫБРАТЬ ФОТО</button>
            <button class="btn btn-ghost" id="btnClearMaintPhoto" type="button">УБРАТЬ</button>
          </div>
        </div>
      </div>
    `, [
      ...(record && record.id ? [{label:'УДАЛИТЬ', class:'btn btn-ghost', onClick: () => {
        if (!confirm('Удалить запись ТО?')) return;
        bridge.deleteMaintenance(record.id);
        closeModal(); loadAll(); showScreen('maintenance');
      }}] : []),
      {label:'ОТМЕНА', class:'btn btn-ghost', onClick: closeModal},
      {label:'СОХРАНИТЬ', class:'btn btn-primary', onClick: () => {
        const catVal = String((($('f_cat') || {}).value || '')).trim();
        const payload = {
          id: r.id || 0,
          motorcycle_id: moto.id,
          category: MAINT_CATS.includes(catVal) ? catVal : (catVal || 'Прочее'),
          title: $('f_title').value.trim(),
          date: $('f_date').value || today(),
          hours: numOrNull($('f_hours').value),
          km: numOrNull($('f_km').value),
          cost: Number(String($('f_cost').value || '0').replace(',', '.')) || 0,
          notes: $('f_notes').value.trim(),
          photo_path: state.photoTarget && state.photoTarget.type==='maintenance' ? state.photoTarget.path : (r.photo_path || null),
          next_hours_interval: numOrNull($('f_next_h').value),
          next_days_interval: intOrNull($('f_next_d').value),
          reminder_enabled: $('f_remind').checked
        };
        if (!payload.title) { alert('Введите название работы.'); return; }
        const res = JSON.parse(bridge.saveMaintenance(JSON.stringify(payload)) || '{}');
        if (!res.ok) { alert('Ошибка сохранения: ' + (res.error||'')); return; }
        closeModal(); loadAll(); showScreen('maintenance');
      }}
    ]);

    // Ensure the saved category is actually selected (guards against any DOM/encoding mismatch).
    const catSel = $('f_cat');
    if (catSel) {
      catSel.value = recCat;
      if (catSel.value !== recCat) {
        // fallback: try case-insensitive match by option text/value
        const opts = Array.from(catSel.options || []);
        const found = opts.find(o => String(o.value||o.text||'').trim().toLowerCase() === recCatRaw.toLowerCase());
        if (found) { found.selected = true; catSel.value = found.value; }
      }
    }

    $('btnPickMaintPhoto').onclick = () => pickPhoto((p) => {
      state.photoTarget = { type:'maintenance', path: p.path, uri: p.uri };
      setPreview($('maintPhotoPreview'), p.uri, iconCamera, 'НЕТ ФОТО');
    });
    $('btnClearMaintPhoto').onclick = () => {
      state.photoTarget = { type:'maintenance', path: null, uri: '' };
      setPreview($('maintPhotoPreview'), '', iconCamera, 'НЕТ ФОТО');
    };
  }
  // ---------- Setup & Consumables ----------
  function loadSetupAndConsumables() {
    const moto = selectedMoto();
    if (!moto) {
      state.setup = null;
      clearSetupFields();
      state.consumables = [];
      renderConsumables();
      return;
    }
    state.setup = JSON.parse(bridge.getSetup(moto.id) || '{}');
    state.season = state.setup.selected_season || 'summer';
    renderSetupFromState();
    state.consumables = JSON.parse(bridge.getConsumables(moto.id) || '[]');
    renderConsumables();
  }

  function clearSetupFields() {
    ['s_front_pressure','s_rear_pressure','s_fork_compression','s_fork_rebound','s_shock_compression','s_shock_rebound','s_front_sprocket','s_rear_sprocket',
     's_tires_note','s_fork_note','s_transmission_note','s_oil_ratio','j_main','j_pilot','j_needle','j_screw','j_note'].forEach(id=>{ const el=$(id); if(el) el.value=''; });
    setNoteState('tiresNoteWrap','dotTires', false); setNoteState('forkNoteWrap','dotFork', false);
    setNoteState('transNoteWrap','dotTrans', false); setNoteState('seasonNoteWrap','dotSeason', false);
    setActiveSeasonTab('summer');
  }

  function renderSetupFromState() {
    const s = state.setup || {};
    $('s_front_pressure').value = valOrEmpty(s.front_pressure);
    $('s_rear_pressure').value = valOrEmpty(s.rear_pressure);
    $('s_fork_compression').value = valOrEmpty(s.fork_compression);
    $('s_fork_rebound').value = valOrEmpty(s.fork_rebound);
    $('s_shock_compression').value = valOrEmpty(s.shock_compression);
    $('s_shock_rebound').value = valOrEmpty(s.shock_rebound);
    $('s_front_sprocket').value = valOrEmpty(s.front_sprocket);
    $('s_rear_sprocket').value = valOrEmpty(s.rear_sprocket);
    $('s_tires_note').value = s.tires_note || '';
    // v0.7.5: one shared suspension note. Merge legacy fork/shock entries with a newline.
    const forkNote = String(s.fork_note || '').trim();
    const shockNote = String(s.shock_note || '').trim();
    const mergedSusp = [];
    if (forkNote) mergedSusp.push(forkNote);
    if (shockNote && shockNote !== forkNote) mergedSusp.push(shockNote);
    $('s_fork_note').value = mergedSusp.join('\n');
    $('s_transmission_note').value = s.transmission_note || '';
    const oilEl = $('s_oil_ratio'); if (oilEl) oilEl.value = s.oil_ratio || '1:40';
    syncOilPresets();
    setActiveSeasonTab(state.season || 'summer');
    loadSeasonFields(state.season || 'summer');
    refreshNoteIndicators();
    setSetupSaveStatus('idle');
  }

  function seasonPrefix(season) { return season === 'spring' ? 'spring' : (season === 'winter' ? 'winter' : 'summer'); }
  function loadSeasonFields(season) {
    const s = state.setup || {};
    const p = seasonPrefix(season);
    $('j_main').value = s[p + '_main_jet'] || '';
    $('j_pilot').value = s[p + '_pilot_jet'] || '';
    $('j_needle').value = s[p + '_needle'] || '';
    $('j_screw').value = s[p + '_screw_map'] || '';
    $('j_note').value = s[p + '_note'] || '';
    refreshSeasonNoteIndicator();
  }
  function pullSeasonFieldsIntoState(season) {
    if (!state.setup) state.setup = {};
    const p = seasonPrefix(season);
    state.setup[p + '_main_jet'] = $('j_main').value.trim();
    state.setup[p + '_pilot_jet'] = $('j_pilot').value.trim();
    state.setup[p + '_needle'] = $('j_needle').value.trim();
    state.setup[p + '_screw_map'] = $('j_screw').value.trim();
    state.setup[p + '_note'] = $('j_note').value.trim();
  }
  function setActiveSeasonTab(season) {
    state.season = season;
    qa('.season-tab').forEach(btn => btn.classList.toggle('active', btn.dataset.season === season));
    const lbl = $('carbSeasonLabel');
    if (lbl) {
      const name = season === 'spring' ? 'ВЕСНА / ОСЕНЬ' : (season === 'winter' ? 'ЗИМА' : 'ЛЕТО');
      lbl.textContent = '(' + name + ')';
    }
  }
  function switchSeason(next) {
    if (next === state.season) return;
    pullSeasonFieldsIntoState(state.season);
    setActiveSeasonTab(next);
    loadSeasonFields(next);
    saveSetupSilent({status:true});
  }

  function collectSetupPayload() {
    const moto = selectedMoto();
    if (!moto) return null;
    pullSeasonFieldsIntoState(state.season);
    const s = state.setup || {};
    return {
      motorcycle_id: moto.id,
      front_pressure: numOrNull($('s_front_pressure').value),
      rear_pressure: numOrNull($('s_rear_pressure').value),
      fork_compression: intOrNull($('s_fork_compression').value),
      fork_rebound: intOrNull($('s_fork_rebound').value),
      shock_compression: intOrNull($('s_shock_compression').value),
      shock_rebound: intOrNull($('s_shock_rebound').value),
      front_sprocket: intOrNull($('s_front_sprocket').value),
      rear_sprocket: intOrNull($('s_rear_sprocket').value),
      selected_season: state.season,
      tires_note: $('s_tires_note').value.trim(),
      fork_note: $('s_fork_note').value.trim(),
      // legacy field cleared after merge so the next load cannot duplicate text
      shock_note: '',
      transmission_note: $('s_transmission_note').value.trim(),
      oil_ratio: (($('s_oil_ratio') || {}).value || '1:40').trim(),
      summer_main_jet: s.summer_main_jet || '',
      summer_pilot_jet: s.summer_pilot_jet || '',
      summer_needle: s.summer_needle || '',
      summer_screw_map: s.summer_screw_map || '',
      summer_note: s.summer_note || '',
      spring_main_jet: s.spring_main_jet || '',
      spring_pilot_jet: s.spring_pilot_jet || '',
      spring_needle: s.spring_needle || '',
      spring_screw_map: s.spring_screw_map || '',
      spring_note: s.spring_note || '',
      winter_main_jet: s.winter_main_jet || '',
      winter_pilot_jet: s.winter_pilot_jet || '',
      winter_needle: s.winter_needle || '',
      winter_screw_map: s.winter_screw_map || '',
      winter_note: s.winter_note || '',
      // legacy compatibility
      jetting: (state.season === 'summer' ? $('j_screw').value.trim() : (s.summer_screw_map || '')),
      notes: (state.season === 'summer' ? $('j_note').value.trim() : (s.summer_note || ''))
    };
  }

  function setSetupSaveStatus(mode) {
    const el = $('setupSaveStatus');
    if (!el) return;
    el.classList.remove('saved','pending');
    if (mode === 'saved') { el.textContent = 'СОХРАНЕНО ✓'; el.classList.add('saved'); }
    else if (mode === 'pending') { el.textContent = 'СОХРАНЕНИЕ...'; el.classList.add('pending'); }
    else if (mode === 'error') { el.textContent = 'ОШИБКА СОХРАНЕНИЯ'; }
    else { el.textContent = 'АВТОСОХРАНЕНИЕ'; }
  }

  function saveSetupSilent(opts) {
    const payload = collectSetupPayload();
    if (!payload) return false;
    if (opts && opts.status !== false) setSetupSaveStatus('pending');
    const res = JSON.parse(bridge.saveSetup(JSON.stringify(payload)) || '{}');
    if (res.ok) {
      state.setup = { ...(state.setup||{}), ...payload };
      refreshNoteIndicators();
      if (opts && opts.status !== false) {
        setSetupSaveStatus('saved');
        clearTimeout(state._setupStatusTimer);
        state._setupStatusTimer = setTimeout(() => setSetupSaveStatus('idle'), 1500);
      }
      return true;
    } else {
      if (opts && opts.status !== false) setSetupSaveStatus('error');
      console.warn('Setup autosave error', res.error);
      return false;
    }
  }

  function scheduleSetupAutosave(delay) {
    clearTimeout(state._setupAutosaveTimer);
    setSetupSaveStatus('pending');
    state._setupAutosaveTimer = setTimeout(() => { saveSetupSilent({status:true}); }, typeof delay === 'number' ? delay : 350);
  }

  function bindSetupAutosave() {
    const ids = [
      's_front_pressure','s_rear_pressure','s_fork_compression','s_fork_rebound','s_shock_compression','s_shock_rebound','s_front_sprocket','s_rear_sprocket',
      's_tires_note','s_fork_note','s_transmission_note','s_oil_ratio',
      'j_main','j_pilot','j_needle','j_screw','j_note'
    ];
    ids.forEach(id => {
      const el = $(id);
      if (!el || el._autosaveBound) return;
      el._autosaveBound = true;
      el.addEventListener('input', () => {
        // keep note indicators in sync live
        if (id === 's_tires_note') toggleNoteIndicator('toggleTiresNote', !!el.value.trim());
        else if (id === 's_fork_note') toggleNoteIndicator('toggleForkNote', !!el.value.trim());
        else if (id === 's_transmission_note') toggleNoteIndicator('toggleTransNote', !!el.value.trim());
        else if (id === 'j_note') refreshSeasonNoteIndicator();
        scheduleSetupAutosave(350);
      });
      el.addEventListener('change', () => { clearTimeout(state._setupAutosaveTimer); saveSetupSilent({status:true}); });
      el.addEventListener('blur', () => { clearTimeout(state._setupAutosaveTimer); saveSetupSilent({status:true}); });
    });
  }

  function saveSetup() { return saveSetupSilent({status:true}); }

  function setNoteState(wrapId, dotId, hasText) {
    const wrap = $(wrapId);
    const dot = $(dotId);
    if (dot) {
      const btn = dot.closest('.note-toggle');
      if (btn) btn.classList.toggle('has-note', !!hasText);
    }
    // don't auto-close if user opened; only auto-open if has content on initial render
  }
  function refreshNoteIndicators() {
    const has = (id) => { const el=$(id); return !!(el && el.value && el.value.trim()); };
    toggleNoteIndicator('toggleTiresNote', has('s_tires_note'));
    toggleNoteIndicator('toggleForkNote', has('s_fork_note'));
    toggleNoteIndicator('toggleTransNote', has('s_transmission_note'));
    refreshSeasonNoteIndicator();
    // auto-open blocks that already have notes
    if (has('s_tires_note')) openNoteWrap('tiresNoteWrap');
    if (has('s_fork_note')) openNoteWrap('forkNoteWrap');
    if (has('s_transmission_note')) openNoteWrap('transNoteWrap');
    if (has('j_note')) openNoteWrap('seasonNoteWrap');
  }
  function refreshSeasonNoteIndicator() {
    const has = $('j_note') && $('j_note').value.trim().length > 0;
    toggleNoteIndicator('toggleSeasonNote', has);
  }
  function toggleNoteIndicator(btnId, hasText) {
    const btn = $(btnId);
    if (btn) {
      btn.classList.toggle('has-note', !!hasText);
      const label = btn.querySelector('.note-label');
      if (label) {
        // Suspension keeps an explicit pencil label while the dot shows fill state.
        if (btn.id === 'toggleForkNote') label.textContent = '✎ ЗАМЕТКА';
        else label.textContent = hasText ? '● ЗАМЕТКА' : 'ЗАМЕТКА';
      }
      if (btn.classList.contains('note-toggle-bottom')) {
        btn.classList.toggle('has-text', !!hasText);
      }
    }
  }
  function openNoteWrap(wrapId) { const w=$(wrapId); if (w) w.classList.add('open'); }
  function toggleNoteWrap(wrapId) { const w=$(wrapId); if (w) w.classList.toggle('open'); }

  function renderConsumables() {
    const list = $('consumableList');
    list.innerHTML = '';
    const moto = selectedMoto();
    if (!moto) { list.innerHTML = '<div class="empty">СНАЧАЛА ВЫБЕРИТЕ МОТОЦИКЛ</div>'; return; }
    if (!state.consumables.length) { list.innerHTML = '<div class="empty">СКЛАД ПУСТ. ДОБАВЬТЕ РАСХОДНИКИ: МАСЛО, ФИЛЬТРЫ, ЦЕПЬ, ЗВЁЗДЫ...</div>'; return; }
    for (const c of state.consumables) {
      const low = Number(c.quantity) <= 1;
      const el = document.createElement('div');
      el.className = 'item';
      el.innerHTML = `
        <div class="thumb"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M4 7h16v10H4zM9 7V5h6v2M9 11h6"/></svg></div>
        <div class="body">
          <div class="title">${esc(c.name || 'РАСХОДНИК')}</div>
          <div class="sub">${c.part_number ? 'АРТИКУЛ: ' + esc(c.part_number) : 'АРТИКУЛ НЕ УКАЗАН'}${c.notes ? '\n' + esc(c.notes) : ''}</div>
          <div class="meta">
            <span class="${low ? 'badge warn' : 'badge ok'}">ОСТАТОК: ${Number(c.quantity||0)} ШТ.</span>
          </div>
        </div>
        <div class="actions">
          <button class="small-btn" data-cact="edit" data-id="${c.id}">ИЗМ.</button>
          <button class="small-btn danger" data-cact="del" data-id="${c.id}">УДАЛ.</button>
        </div>`;
      list.appendChild(el);
    }
  }

  function openConsumableForm(item) {
    const moto = selectedMoto();
    if (!moto) { alert('Сначала добавьте мотоцикл.'); return; }
    const c = item || { name:'', part_number:'', quantity:0, notes:'' };
    openModal(item ? 'РЕДАКТИРОВАТЬ РАСХОДНИК' : 'НОВЫЙ РАСХОДНИК', `
      <div class="field-wrap"><label>НАЗВАНИЕ</label><input class="input" id="c_name" placeholder="НАПРИМЕР: МАСЛО МОТОРНОЕ 10W-50" value="${esc(c.name||'')}"></div>
      <div class="row2">
        <div class="field-wrap"><label>АРТИКУЛ</label><input class="input" id="c_part" placeholder="КОД / АРТИКУЛ" value="${esc(c.part_number||'')}"></div>
        <div class="field-wrap"><label>ОСТАТОК (ШТ.)</label><input class="input" id="c_qty" type="number" step="1" inputmode="numeric" value="${Number(c.quantity||0)}"></div>
      </div>
      <div class="field-wrap"><label>ЗАМЕТКА</label><textarea class="input textarea" id="c_notes" rows="2" placeholder="ДЛЯ КАКОГО ТО, СОВМЕСТИМОСТЬ...">${esc(c.notes||'')}</textarea></div>
    `, [
      {label:'ОТМЕНА', class:'btn btn-ghost', onClick: closeModal},
      {label:'СОХРАНИТЬ', class:'btn btn-primary', onClick: () => {
        const payload = { id: c.id || 0, motorcycle_id: moto.id, name: $('c_name').value.trim(), part_number: $('c_part').value.trim(), quantity: parseInt($('c_qty').value||'0',10) || 0, notes: $('c_notes').value.trim() };
        if (!payload.name) { alert('Введите название расходника.'); return; }
        const res = JSON.parse(bridge.saveConsumable(JSON.stringify(payload)) || '{}');
        if (!res.ok) { alert('Ошибка: ' + (res.error||'')); return; }
        closeModal(); loadSetupAndConsumables();
      }}
    ]);
  }
  // ---------- Moto form ----------
  function openMotoForm(moto) {
    // + ДОБАВИТЬ => moto=null, editingMotoId=null (чистый INSERT). Редактирование => UPDATE только этой записи.
    state.editingMotoId = moto && moto.id ? Number(moto.id) : null;
    const m = moto ? { ...moto } : { id: 0, model:'', year:'', displacement:'', vin:'', photo_path:null, photo_uri:'', hours:0, km:0, engine_type:'4T' };
    let engineType = (m.engine_type || '4T').toUpperCase(); if (engineType !== '2T') engineType = '4T';
    state.photoTarget = { type:'moto', path: m.photo_path || null, uri: m.photo_uri || '' };
    openModal(moto ? 'РЕДАКТИРОВАТЬ МОТОЦИКЛ' : 'НОВЫЙ МОТОЦИКЛ', `
      <div class="field-wrap"><label>МОДЕЛЬ</label><input class="input" id="m_model" placeholder="НАПРИМЕР: KTM EXC 300 TPI" value="${esc(m.model||'')}"></div>
      <div class="row2">
        <div class="field-wrap"><label>ГОД ВЫПУСКА</label><input class="input" id="m_year" type="number" step="1" inputmode="numeric" value="${m.year ?? ''}"></div>
        <div class="field-wrap"><label>КУБАТУРА (СМ³)</label><input class="input" id="m_disp" type="number" step="1" inputmode="numeric" value="${m.displacement ?? ''}"></div>
      </div>
      <div class="field-wrap"><label>ТИП ДВИГАТЕЛЯ</label>
        <div class="seg-toggle" id="m_engine">
          <button type="button" class="seg-opt ${engineType==='2T'?'active':''}" data-engine="2T">2Т</button>
          <button type="button" class="seg-opt ${engineType==='4T'?'active':''}" data-engine="4T">4Т</button>
        </div>
      </div>
      <div class="field-wrap"><label>VIN / НОМЕР РАМЫ</label><input class="input" id="m_vin" placeholder="VIN / НОМЕР РАМЫ" value="${esc(m.vin||'')}"></div>
      <div class="row2">
        <div class="field-wrap"><label>МОТОЧАСЫ</label><input class="input" id="m_hours" type="number" step="0.1" inputmode="decimal" value="${m.hours ?? 0}"></div>
        <div class="field-wrap"><label>ПРОБЕГ (КМ)</label><input class="input" id="m_km" type="number" step="0.1" inputmode="decimal" value="${m.km ?? 0}"></div>
      </div>
      <div class="field-wrap"><label>ФОТО МОТОЦИКЛА</label>
        <div class="photo-pick">
          <div class="preview" id="motoPhotoPreview">${photoPreviewHTML(m.photo_uri, iconBike, 'НЕТ ФОТО')}</div>
          <div style="display:flex;flex-direction:column;gap:8px;">
            <button class="btn btn-secondary" id="btnPickMotoPhoto" type="button">ВЫБРАТЬ ФОТО</button>
            <button class="btn btn-ghost" id="btnClearMotoPhoto" type="button">УБРАТЬ</button>
          </div>
        </div>
      </div>
    `, [
      {label:'ОТМЕНА', class:'btn btn-ghost', onClick: closeModal},
      {label:'СОХРАНИТЬ', class:'btn btn-primary', onClick: () => {
        const model = $('m_model').value.trim();
        if (!model) { alert('Введите модель мотоцикла.'); return; }
        const payload = {
          id: state.editingMotoId || 0,
          model,
          year: intOrNull($('m_year').value),
          displacement: intOrNull($('m_disp').value),
          vin: $('m_vin').value.trim(),
          hours: Number(String($('m_hours').value || '0').replace(',', '.')) || 0,
          km: Number(String($('m_km').value || '0').replace(',', '.')) || 0,
          engine_type: engineType,
          photo_path: state.photoTarget && state.photoTarget.type==='moto' ? state.photoTarget.path : (m.photo_path || null)
        };
        const res = JSON.parse(bridge.saveMotorcycle(JSON.stringify(payload)) || '{}');
        if (!res.ok) { alert('Ошибка сохранения: ' + (res.error||'')); return; }
        closeModal();
        // После добавления/редактирования делаем сохранённый мотоцикл активным
        if (res.id) state.selectedId = Number(res.id);
        persistSelected();
        loadAll();
        renderGarage();
        loadMaintenance();
        loadSetupAndConsumables();
      }}
    ]);

    qa('#m_engine .seg-opt').forEach(b => b.addEventListener('click', () => {
      engineType = b.dataset.engine;
      qa('#m_engine .seg-opt').forEach(x => x.classList.toggle('active', x === b));
    }));

    $('btnPickMotoPhoto').onclick = () => pickPhoto((p) => {
      state.photoTarget = { type:'moto', path: p.path, uri: p.uri };
      setPreview($('motoPhotoPreview'), p.uri, iconBike, 'НЕТ ФОТО');
    });
    $('btnClearMotoPhoto').onclick = () => {
      state.photoTarget = { type:'moto', path: null, uri: '' };
      setPreview($('motoPhotoPreview'), '', iconBike, 'НЕТ ФОТО');
    };
  }

  function deleteMoto(id) {
    const m = state.motorcycles.find(x=>x.id===id);
    if (!m) return;
    if (!confirm(`Удалить мотоцикл "${m.model}" и все его записи?`)) return;
    bridge.deleteMotorcycle(id);
    if (state.selectedId === id) state.selectedId = null;
    persistSelected();
    loadAll();
    renderGarage();
    loadMaintenance();
    loadSetupAndConsumables();
  }

  // ---------- Modal ----------
  function openModal(title, bodyHtml, buttons) {
    $('modalTitle').textContent = title;
    $('modalBody').innerHTML = bodyHtml;
    const footer = $('modalFooter');
    footer.innerHTML = '';
    for (const b of (buttons||[])) {
      const btn = document.createElement('button');
      btn.className = b.class || 'btn';
      btn.textContent = b.label;
      btn.onclick = b.onClick;
      footer.appendChild(btn);
    }
    $('modal').classList.remove('hidden');
  }
  function closeModal() {
    try { stopBleLiveRead(); } catch (e) {}
    try { if (bridge && bridge.stopBleScan) bridge.stopBleScan(); } catch (e) {}
    $('modal').classList.add('hidden');
    $('modalBody').innerHTML = '';
    $('modalFooter').innerHTML = '';
    state.photoTarget = null;
  }

  // ---------- Photo picking ----------
  function pickPhoto(callback) {
    const inp = $('photoPicker');
    inp.value = '';
    inp.onchange = () => {
      const file = inp.files && inp.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const res = JSON.parse(bridge.savePickedDataUrl(String(reader.result), 'photo') || '{}');
          if (res.ok) callback(res);
          else alert('Не удалось сохранить фото: ' + (res.error||''));
        } catch (e) { alert('Ошибка чтения фото: ' + e); }
      };
      reader.readAsDataURL(file);
    };
    inp.click();
  }

  // ---------- Import handlers ----------
  function handleImportFile(file) {
    if (!file) return;
    const name = (file.name || '').toLowerCase();
    $('backupStatus').textContent = 'ИМПОРТ ФАЙЛА: ' + file.name + ' ...';
    const reader = new FileReader();
    reader.onerror = () => { $('backupStatus').textContent = 'ОШИБКА ЧТЕНИЯ ФАЙЛА.'; };
    if (name.endsWith('.json')) {
      reader.onload = () => {
        try {
          const res = JSON.parse(bridge.importJsonText(String(reader.result || '')) || '{}');
          $('backupStatus').textContent = res.ok ? ('OK: ' + (res.message || 'JSON ИМПОРТИРОВАН')) : ('ОШИБКА: ' + (res.error || 'ОШИБКА ИМПОРТА'));
          if (res.ok) loadAll();
        } catch (e) { $('backupStatus').textContent = 'ОШИБКА: ' + e; }
      };
      reader.readAsText(file);
    } else {
      reader.onload = () => {
        try {
          const dataUrl = String(reader.result || '');
          const base64 = dataUrl.split(',')[1] || '';
          const res = JSON.parse(bridge.importZipBase64(base64) || '{}');
          $('backupStatus').textContent = res.ok ? ('OK: ' + (res.message || 'ZIP ВОССТАНОВЛЕН')) : ('ОШИБКА: ' + (res.error || 'ОШИБКА ИМПОРТА'));
          if (res.ok) loadAll();
        } catch (e) { $('backupStatus').textContent = 'ОШИБКА: ' + e; }
      };
      reader.readAsDataURL(file);
    }
  }

  function showStatus(el, msg) { if (el) el.textContent = msg; }


  // ---------- GPS / Tracks (MapLibre + Navigator) ----------
  state.navMode = false;
  state.navFollow = true;
  state.navBearingMode = 'north'; // north | course
  state.navCourseUp = false; // true when the map follows the course (orange active state)
  state.isAutoFollow = true;
  state.lastUserMapTouchMs = 0;
  state.trackLineSourceId = 'track-line';
  state.liveLineSourceId = 'live-line';
  state.trackMapReady = false;
  state.lastLiveCoord = null;
  state.liveCoords = [];
  state.userAccuracy = null;
  state.activeBaseLayer = 'cyclosm';
  state.trackLatLngsOrig = []; // [lat,lon]

  function isYandexBase() { return state.activeBaseLayer === 'yandex' || state.activeBaseLayer === 'yandexSat'; }
  // Converts WGS84 geodetic latitude to the latitude value that, when interpreted by
  // a spherical WebMercator (EPSG:3857) map (MapLibre), lands on the same position as
  // the real point on Yandex's ellipsoidal mercator (EPSG:3395) tiles.
  function wgs84ToYandexMercatorLat(lat) {
    const e = 0.0818191908426; // WGS84 first eccentricity
    const rad = Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI / 180;
    const esin = e * Math.sin(rad);
    const t = Math.tan(Math.PI/4 + rad/2) * Math.pow((1 - esin)/(1 + esin), e/2);
    return (2 * Math.atan(t) - Math.PI/2) * 180 / Math.PI;
  }
  function dispLat(lat){ lat = Number(lat); return isYandexBase() ? wgs84ToYandexMercatorLat(lat) : lat; }
  function dispCoord(lon,lat){ return [Number(lon), dispLat(lat)]; } // [lon,lat] for MapLibre
  function dispLatLngToCoord(p){ return dispCoord(p[1], p[0]); } // [lat,lon] -> [lon,lat]

  function escJs(s){ return String(s||'').replace(/\\/g,'\\\\').replace(/'/g,"\\'"); }

  // ================= Стили карты: растр + вектор (VersaTiles, работает в РФ без VPN) =================
  const RASTER_IDS = ['cyclosm','osm','esriTopo','esriSat','googleSat','yandex','yandexSat'];
  const VS_STYLE_URL = 'https://tiles.versatiles.org/assets/styles/colorful/style.json';

  const MAP_VISUAL_STYLES = {
    garmin:     { label:'Garmin Outdoor (Яркое солнце)',
      bg:'#F2EFE6', land:'#F2EFE6', wood:'#7A9A4E', grass:'#C9DCA0', farmland:'#E7E8C8', landuse:'#E9E4D4', ice:'#F6F4EE',
      water:'#A9CFE8', waterway:'#7FB0D8', building:'#E4DECC', buildingTop:'#D6CDB6', buildingLine:'#C9C0A6',
      path:'#B4551B', track:'#C2691B', roadMinor:'#9A9488', roadService:'#B4AD9C', roadTertiary:'#C86A2E',
      roadSecondary:'#C86A2E', roadPrimary:'#E85D04', roadTrunk:'#D94F04', casing:'#2E2811',
      lineMuted:'#BFB8A6', fillMuted:'#EAE6DA',
      label:'#111008', labelHalo:'#FFFFFF', labelHaloW:1.4, place:'#2A2416', placeHalo:'#FFFFFF',
      fbSat:-0.35, fbCon:0.18, fbBmin:0.0, fbBmax:1.0, fbHue:0 },
    nightradar: { label:'Ночной Радар (Night Red)',
      bg:'#050505', land:'#0A0A0A', wood:'#1E1416', grass:'#161012', farmland:'#140E10', landuse:'#120C0D', ice:'#1A1416',
      water:'#0E1A22', waterway:'#16303F', building:'#140A0C', buildingTop:'#1A0D10', buildingLine:'#3A1418',
      path:'#7A2626', track:'#8A2B2B', roadMinor:'#5A1F22', roadService:'#4A1A1D', roadTertiary:'#A82626',
      roadSecondary:'#C42B2B', roadPrimary:'#E62E2E', roadTrunk:'#FF453A', casing:'#2A0A0C',
      lineMuted:'#3A1418', fillMuted:'#120A0B',
      label:'#E6A0A0', labelHalo:'#120405', labelHaloW:1.0, place:'#FF6B6B', placeHalo:'#0A0304',
      fbSat:-0.85, fbCon:0.55, fbBmin:0.0, fbBmax:0.30, fbHue:0 },
    tactical:   { label:'Enduro Тактика (Графит и Олива)',
      bg:'#161815', land:'#161815', wood:'#283121', grass:'#1E2419', farmland:'#232A1C', landuse:'#1B1E18', ice:'#20241F',
      water:'#182730', waterway:'#24404E', building:'#20241D', buildingTop:'#262B23', buildingLine:'#3A4232',
      path:'#A99B6E', track:'#C2B280', roadMinor:'#6A6A5C', roadService:'#5A5A4E', roadTertiary:'#B0A070',
      roadSecondary:'#C2B280', roadPrimary:'#D96B27', roadTrunk:'#E85D04', casing:'#0C0D0A',
      lineMuted:'#3A4232', fillMuted:'#1A1D17',
      label:'#EAE8E1', labelHalo:'#141512', labelHaloW:1.1, place:'#EAE8E1', placeHalo:'#141512',
      fbSat:-0.65, fbCon:0.38, fbBmin:0.04, fbBmax:0.42, fbHue:65 },
    classic:    { label:'Классический OSM (Чистый)',
      bg:'#FAF8F4', land:'#FAF8F4', wood:'#D8E8C8', grass:'#E6F0DA', farmland:'#EDF0DE', landuse:'#F0ECE6', ice:'#FFFFFF',
      water:'#AAD3DF', waterway:'#A0C8D8', building:'#E0DAD0', buildingTop:'#D6CFC4', buildingLine:'#C9C2B6',
      path:'#E0D0B0', track:'#E8DCC0', roadMinor:'#FFFFFF', roadService:'#F2EFEA', roadTertiary:'#F6E3B0',
      roadSecondary:'#FBC96A', roadPrimary:'#F2A63B', roadTrunk:'#E8912D', casing:'#CFC9BE',
      lineMuted:'#DAD4C8', fillMuted:'#EFECE6',
      label:'#333333', labelHalo:'#FFFFFF', labelHaloW:1.2, place:'#222222', placeHalo:'#FFFFFF',
      fbSat:0.0, fbCon:0.0, fbBmin:0.0, fbBmax:1.0, fbHue:0 },
  };

  function buildRasterStyle() {
    return {
      version: 8,
      sources: {
        cyclosm: { type:'raster', tiles:['https://a.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png','https://b.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png','https://c.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png'], tileSize:256, maxzoom:18, attribution:'© CyclOSM, © OpenStreetMap contributors' },
        osm: { type:'raster', tiles:['https://a.tile.openstreetmap.org/{z}/{x}/{y}.png','https://b.tile.openstreetmap.org/{z}/{x}/{y}.png','https://c.tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize:256, maxzoom:19, attribution:'© OpenStreetMap contributors' },
        esriTopo: { type:'raster', tiles:['https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}'], tileSize:256, maxzoom:19, attribution:'© Esri World_Topo_Map' },
        esriSat: { type:'raster', tiles:['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], tileSize:256, maxzoom:19, attribution:'© Esri' },
        yandex: { type:'raster', tiles:['https://core-renderer-tiles.maps.yandex.net/tiles?l=map&x={x}&y={y}&z={z}&scale=1&lang=ru_RU'], tileSize:256, maxzoom:20, attribution:'© Яндекс' },
        yandexSat: { type:'raster', tiles:['https://core-sat.maps.yandex.net/tiles?l=sat&x={x}&y={y}&z={z}&scale=1&lang=ru_RU'], tileSize:256, maxzoom:19, attribution:'© Яндекс' },
        googleSat: { type:'raster', tiles:['https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}'], tileSize:256, maxzoom:20, attribution:'© Google' }
      },
      layers: [
        { id:'bg', type:'background', paint:{'background-color':'#d8d5cc'} },
        { id:'cyclosm', type:'raster', source:'cyclosm', layout:{visibility:'visible'}, paint:{'raster-opacity':1,'raster-fade-duration':0} },
        { id:'osm', type:'raster', source:'osm', layout:{visibility:'none'}, paint:{'raster-opacity':1,'raster-fade-duration':0} },
        { id:'esriTopo', type:'raster', source:'esriTopo', layout:{visibility:'none'}, paint:{'raster-opacity':1,'raster-fade-duration':0} },
        { id:'esriSat', type:'raster', source:'esriSat', layout:{visibility:'none'}, paint:{'raster-opacity':1,'raster-fade-duration':0} },
        { id:'yandex', type:'raster', source:'yandex', layout:{visibility:'none'}, paint:{'raster-opacity':1,'raster-fade-duration':0} },
        { id:'yandexSat', type:'raster', source:'yandexSat', layout:{visibility:'none'}, paint:{'raster-opacity':1,'raster-fade-duration':0} },
        { id:'googleSat', type:'raster', source:'googleSat', layout:{visibility:'none'}, paint:{'raster-opacity':1,'raster-fade-duration':0} }
      ]
    };
  }

  // --- Векторный движок на VersaTiles (открытые тайлы, работают в РФ без VPN) ---
  // Загружаем базовый стиль colorful/style.json (кэшируется нативным перехватчиком) и
  // на лету перекрашиваем слои под выбранный пресет. Глифы/спрайты/имена слоёв берём из VersaTiles.
  let _vsBase = null;       // закэшированный во время сессии базовый стиль
  let _vsLoading = null;    // промис загрузки (дедуп)
  const VS_ROAD_SRC = ['streets','bridges','tunnels'];

  function vsRoadClass(id){
    id = id.toLowerCase();
    if (/(^|[^a-z])motorway|motorway_link|freeway|motorway\.link/.test(id)) return 'motorway';
    if (/trunk/.test(id)) return 'trunk';
    if (/primary/.test(id)) return 'primary';
    if (/secondary/.test(id)) return 'secondary';
    if (/tertiary/.test(id)) return 'tertiary';
    if (/track/.test(id)) return 'track';
    if (/path|pedestrian|footway|cycleway|bridleway|steps|corridor/.test(id)) return 'path';
    if (/service/.test(id)) return 'service';
    if (/residential|unclassified|minor|living_street|road/.test(id)) return 'minor';
    return 'minor';
  }
  function vsRoadColor(cls, outline, p){
    if (outline) return p.casing;
    switch (cls){
      case 'motorway': case 'trunk': return p.roadTrunk;
      case 'primary': return p.roadPrimary;
      case 'secondary': return p.roadSecondary;
      case 'tertiary': return p.roadTertiary;
      case 'service': return p.roadService;
      case 'track': return p.track;
      case 'path': return p.path;
      default: return p.roadMinor;
    }
  }
  function vsIsLabelSource(sl){ return sl && (sl.indexOf('_label')>=0 || sl==='place_labels' || sl==='street_labels' || sl==='boundary_labels' || sl==='pois' || sl==='addresses' || sl==='street_labels_points'); }

  function recolorStyle(style, p){
    if (!style || !Array.isArray(style.layers)) return style;
    style.layers.forEach(function(l){
      const sl = l['source-layer']; const id = (l.id||'').toLowerCase(); const t = l.type;
      const paint = l.paint || (l.paint = {});
      if (t === 'background'){ if (l.id === 'background'){ paint['background-color'] = p.bg; } return; }
      if (t === 'fill'){
        if (sl === 'landcover'){
          if (/forest|wood/.test(id)) paint['fill-color'] = p.wood;
          else if (/grass|meadow|park|garden|grassland/.test(id)) paint['fill-color'] = p.grass;
          else if (/farm|agriculture|farmland|orchard/.test(id)) paint['fill-color'] = p.farmland;
          else if (/residential|neighbourhood/.test(id)) paint['fill-color'] = p.landuse;
          else if (/glacier|ice/.test(id)) paint['fill-color'] = p.ice;
          else paint['fill-color'] = p.fillMuted;
        } else if (sl === 'buildings'){ paint['fill-color'] = p.building; if (paint['fill-outline-color']) paint['fill-outline-color'] = p.buildingLine; }
        else if (sl === 'water_polygons' || sl === 'ocean'){ paint['fill-color'] = (/glacier/.test(id) ? p.ice : p.water); }
        else if (sl === 'land'){ paint['fill-color'] = p.land; }
        else { paint['fill-color'] = p.fillMuted; }
        return;
      }
      if (t === 'line'){
        if (VS_ROAD_SRC.indexOf(sl) >= 0){
          const outline = /outline|casing/.test(id);
          paint['line-color'] = vsRoadColor(vsRoadClass(id), outline, p);
        } else if (sl === 'water_lines'){ paint['line-color'] = p.waterway; }
        else { paint['line-color'] = p.lineMuted; }
        return;
      }
      if (t === 'symbol'){
        if (paint['text-color'] !== undefined) paint['text-color'] = (sl === 'place_labels' ? p.place : p.label);
        if (paint['text-halo-color'] !== undefined) paint['text-halo-color'] = (sl === 'place_labels' ? p.placeHalo : p.labelHalo);
        if (paint['text-halo-width'] !== undefined) paint['text-halo-width'] = p.labelHaloW;
        if (paint['icon-color'] !== undefined) paint['icon-color'] = p.label;
        return;
      }
    });
    return style;
  }
  function cloneStyle(o){ return JSON.parse(JSON.stringify(o)); }

  function vsLoadBase(){
    if (_vsBase) return Promise.resolve(_vsBase);
    if (_vsLoading) return _vsLoading;
    _vsLoading = fetch(VS_STYLE_URL).then(function(r){ if (!r.ok) throw new Error('style http '+r.status); return r.json(); })
      .then(function(j){ _vsBase = j; _vsLoading = null; return j; })
      .catch(function(e){ _vsLoading = null; throw e; });
    return _vsLoading;
  }
  function buildRasterFallbackStyle(presetKey){
    const p = MAP_VISUAL_STYLES[presetKey] || MAP_VISUAL_STYLES.garmin;
    return {
      version: 8,
      sources: { fb: { type:'raster', tiles:['https://a.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png','https://a.tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize:256, maxzoom:19, attribution:'© OpenStreetMap / CyclOSM' } },
      layers: [
        { id:'fb-bg', type:'background', paint:{'background-color':p.bg} },
        { id:'fb-raster', type:'raster', source:'fb', paint:{ 'raster-opacity':1, 'raster-fade-duration':0,
          'raster-saturation':p.fbSat, 'raster-contrast':p.fbCon, 'raster-brightness-min':p.fbBmin, 'raster-brightness-max':p.fbBmax, 'raster-hue-rotate':p.fbHue } }
      ]
    };
  }
  function applyVectorStyle(map, presetKey){
    const p = MAP_VISUAL_STYLES[presetKey] || MAP_VISUAL_STYLES.garmin;
    state._styleKind = 'vector';
    return vsLoadBase().then(function(base){
      if (state.mapVisualStyle !== presetKey) return; // стиль уже переключили — отмена устаревшей загрузки
      map.setStyle(recolorStyle(cloneStyle(base), p));
    }).catch(function(){
      if (state.mapVisualStyle !== presetKey) return;
      state._styleKind = 'fallback';
      try { map.setStyle(buildRasterFallbackStyle(presetKey)); } catch {} // офлайн-фолбэк поверх кэша OSM/CyclOSM
    });
  }

  // ================= Путевые метки, маршруты и навигация (v1.1.0) =================
  function geoDistM(lat1, lon1, lat2, lon2) {
    const R = 6371000, toRad = d => d * Math.PI / 180;
    const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat/2)*Math.sin(dLat/2) + Math.cos(toRad(lat1))*Math.cos(toRad(lat2))*Math.sin(dLon/2)*Math.sin(dLon/2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  function geoBearing(lat1, lon1, lat2, lon2) {
    const toRad = d => d * Math.PI / 180, toDeg = r => r * 180 / Math.PI;
    const y = Math.sin(toRad(lon2-lon1)) * Math.cos(toRad(lat2));
    const x = Math.cos(toRad(lat1))*Math.sin(toRad(lat2)) - Math.sin(toRad(lat1))*Math.cos(toRad(lat2))*Math.cos(toRad(lon2-lon1));
    return (toDeg(Math.atan2(y,x)) + 360) % 360;
  }
  function angleDiff(a, b) { let d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; }
  function fmtDist(m) { m = Math.max(0, Math.round(m)); return m >= 1000 ? (m/1000).toFixed(m>=10000?0:1) + ' км' : m + ' м'; }
  function currentPos() {
    const last = state._lastMarkerLonLat;
    if (last && Number.isFinite(Number(last[0])) && Number.isFinite(Number(last[1]))) return { lon:Number(last[0]), lat:Number(last[1]) };
    const st = state.trackState || {};
    const a = Number(st.lastLat), b = Number(st.lastLon);
    if (Number.isFinite(a) && Number.isFinite(b) && !(a === 0 && b === 0)) return { lon:b, lat:a };
    return null;
  }

  const WP_ICONS = { camp:'⛺', ford:'🌊', obstacle:'⚠️', meet:'📍', fuel:'⛽', pin:'📌' };

  function loadWaypoints() {
    try { state.waypoints = JSON.parse(bridge.getWaypoints() || '[]'); } catch { state.waypoints = []; }
    renderWaypointsList();
    try { renderWaypointMarkers(); } catch {}
  }
  function wpMarkerEl(wp) {
    const el = document.createElement('div');
    el.className = 'wp-marker';
    el.innerHTML = '<span class="wp-pin">' + (WP_ICONS[wp.icon] || WP_ICONS.pin) + '</span><span class="wp-label">' + esc(wp.name || 'Метка') + '</span>';
    el.addEventListener('click', (ev) => { ev.stopPropagation(); openWaypointSheet(Number(wp.lat), Number(wp.lon), wp); });
    return el;
  }
  function renderWaypointMarkers() {
    const map = state.trackMap;
    if (!map) return;
    const visible = {};
    const hideId = (state.route && state.route.active && state.route.hideWpId) ? Number(state.route.hideWpId) : null;
    (state.waypoints || []).forEach(wp => { if (Number(wp.is_visible) === 1 && Number(wp.id) !== hideId) visible[wp.id] = wp; });
    Object.keys(state.waypointMarkers).forEach(id => {
      if (!visible[id]) { try { state.waypointMarkers[id].remove(); } catch {} delete state.waypointMarkers[id]; }
    });
    Object.keys(visible).forEach(id => {
      const wp = visible[id], ll = dispCoord(Number(wp.lon), Number(wp.lat));
      if (state.waypointMarkers[id]) { try { state.waypointMarkers[id].setLngLat(ll); } catch {} }
      else {
        const el = wpMarkerEl(wp);
        state.waypointMarkers[id] = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(ll).addTo(map);
      }
    });
  }
  function renderWaypointsList() {
    const list = $('waypointsList'); if (!list) return;
    const cnt = $('waypointsCount');
    const wps = state.waypoints || [];
    if (cnt) cnt.textContent = wps.length + ' МЕТОК';
    if (!wps.length) { list.innerHTML = '<div class="empty">МЕТОК ПОКА НЕТ. УДЕРЖИВАЙТЕ ПАЛЕЦ НА КАРТЕ, ЧТОБЫ ДОБАВИТЬ.</div>'; return; }
    list.innerHTML = wps.map(wp => {
      const vis = Number(wp.is_visible) === 1;
      return '<div class="item wp-card' + (vis ? '' : ' wp-card-hidden') + '">'
        + '<div class="wp-card-top">'
        +   '<div class="wp-card-id"><div class="wp-card-name">' + esc(wp.name || 'Метка') + '</div>'
        +   '<div class="wp-card-coords">' + Number(wp.lat).toFixed(5) + ', ' + Number(wp.lon).toFixed(5) + '</div></div>'
        +   '<button type="button" class="wp-vis-pill ' + (vis ? 'on' : 'off') + '" data-wact="vis" data-id="' + wp.id + '">' + (vis ? '● На карте' : '○ Скрыта') + '</button>'
        + '</div>'
        + '<div class="wp-card-actions">'
        +   '<button type="button" class="wp-act" data-wact="show" data-id="' + wp.id + '">Показать</button>'
        +   '<button type="button" class="wp-act wp-act-route" data-wact="route" data-id="' + wp.id + '">\uD83E\uDDED Маршрут</button>'
        +   '<button type="button" class="wp-act wp-act-del" data-wact="del" data-id="' + wp.id + '" aria-label="Удалить метку" title="Удалить"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 7h12M9 7V5h6v2M8 7l1 12h6l1-12"/></svg></button>'
        + '</div></div>';
    }).join('');
    qa('[data-wact]', list).forEach(b => {
      const id = Number(b.dataset.id), act = b.dataset.wact;
      b.onclick = () => {
        if (act === 'vis') toggleWaypointVisible(id);
        else if (act === 'show') showWaypointOnMap(id);
        else if (act === 'route') { const wp = (state.waypoints || []).find(x => Number(x.id) === id); if (wp) goHere(Number(wp.lat), Number(wp.lon), wp.name, wp.id); }
        else if (act === 'del') deleteWaypoint(id);
      };
    });
  }
  function showWaypointOnMap(id) {
    const wp = (state.waypoints || []).find(x => Number(x.id) === id); if (!wp) return;
    if (Number(wp.is_visible) !== 1) { try { bridge.setWaypointVisible(id, 1); } catch {} wp.is_visible = 1; renderWaypointsList(); renderWaypointMarkers(); }
    centerOnWaypoint(id);
  }
  function toggleWaypointVisible(id) {
    const wp = (state.waypoints || []).find(x => Number(x.id) === id); if (!wp) return;
    const nv = Number(wp.is_visible) === 1 ? 0 : 1;
    try { bridge.setWaypointVisible(id, nv); } catch {}
    wp.is_visible = nv;
    renderWaypointsList(); renderWaypointMarkers();
  }
  function centerOnWaypoint(id) {
    const wp = (state.waypoints || []).find(x => Number(x.id) === id); if (!wp) return;
    initTrackMap(); if (!state.trackMap) return;
    try { state.trackMap.flyTo({ center: dispCoord(Number(wp.lon), Number(wp.lat)), zoom: Math.max(state.trackMap.getZoom() || 5, 15), duration: 700 }); } catch {}
  }
  function deleteWaypoint(id) {
    if (!confirm('Удалить метку?')) return;
    try { bridge.deleteWaypoint(id); } catch {}
    if (state.waypointMarkers[id]) { try { state.waypointMarkers[id].remove(); } catch {} delete state.waypointMarkers[id]; }
    loadWaypoints();
    showToastSafe('Метка удалена');
  }

  // Долгое нажатие (~600 мс) на карту -> лист действий метки.
  function attachLongPress(map) {
    const el = map.getContainer();
    let timer = null, sx = 0, sy = 0, moved = false;
    const clear = () => { if (timer) { clearTimeout(timer); timer = null; } };
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      sx = e.clientX; sy = e.clientY; moved = false; clear();
      timer = setTimeout(() => {
        if (moved) return;
        try {
          const rect = el.getBoundingClientRect();
          const p = map.unproject([sx - rect.left, sy - rect.top]);
          openWaypointSheet(p.lat, p.lng, null);
        } catch {}
      }, 600);
    });
    el.addEventListener('pointermove', (e) => { if (timer && (Math.abs(e.clientX - sx) > 10 || Math.abs(e.clientY - sy) > 10)) moved = true; });
    el.addEventListener('pointerup', clear);
    el.addEventListener('pointercancel', clear);
    el.addEventListener('pointerleave', clear);
  }

  let _sheetPoint = null;
  function openWaypointSheet(lat, lon, existing) {
    lat = Number(lat); lon = Number(lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    _sheetPoint = { lat, lon, id: existing ? Number(existing.id) : null, icon: existing ? (existing.icon || 'pin') : 'pin' };
    const body = '<div class="wp-sheet-coords">' + lat.toFixed(5) + ', ' + lon.toFixed(5) + '</div>'
      + '<input id="wpNameInput" class="input" placeholder="Название метки" autocomplete="off" value="' + (existing ? esc(existing.name || '') : '') + '">'
      + '<div class="wp-sheet-actions">'
      +   '<div class="wp-sheet-row">'
      +     '<button type="button" class="btn btn-secondary wp-btn-save" id="wpBtnSave">СОХРАНИТЬ</button>'
      +     '<button type="button" class="btn btn-primary wp-btn-go" id="wpBtnGo">\uD83E\uDDED ПОЕХАТЬ</button>'
      +   '</div>'
      +   '<button type="button" class="btn btn-ghost wp-btn-cancel" id="wpBtnCancel">ОТМЕНА</button>'
      + '</div>';
    openModal(existing ? 'МЕТКА' : 'НОВАЯ МЕТКА', body, []);
    setTimeout(() => {
      const s = $('wpBtnSave'); if (s) s.onclick = () => saveWaypointFromSheet();
      const g = $('wpBtnGo'); if (g) g.onclick = () => goHereFromSheet();
      const cx = $('wpBtnCancel'); if (cx) cx.onclick = closeModal;
      const inp = $('wpNameInput'); if (inp) { try { inp.focus(); } catch {} }
    }, 40);
  }
  // Сохраняет точку в БД (только по кнопке «СОХРАНИТЬ»).
  function saveWaypointFromSheet() {
    if (!_sheetPoint) { closeModal(); return; }
    const name = (($('wpNameInput') || {}).value || '').trim() || 'Метка';
    const icon = _sheetPoint.icon || 'pin';
    const lat = _sheetPoint.lat, lon = _sheetPoint.lon, id = _sheetPoint.id;
    try {
      if (id) bridge.updateWaypoint(JSON.stringify({ id, name, icon }));
      else bridge.addWaypoint(JSON.stringify({ name, lat, lon, icon }));
    } catch {}
    closeModal();
    loadWaypoints();
    if (!id) showToastSafe('Метка сохранена');
  }
  // Навигация к точке БЕЗ сохранения в «Метки» (кнопка «🧭 ПОЕХАТЬ»).
  function goHereFromSheet() {
    if (!_sheetPoint) { closeModal(); return; }
    const name = (($('wpNameInput') || {}).value || '').trim() || 'Точка';
    const lat = _sheetPoint.lat, lon = _sheetPoint.lon, id = _sheetPoint.id;
    closeModal();
    goHere(lat, lon, name, id || null); // id есть только при редактировании уже сохранённой метки
  }

  // ---------- Построение маршрута (BRouter -> OSRM) ----------
  function geojsonCoords(gj) {
    if (!gj) return [];
    if (gj.type === 'FeatureCollection' && gj.features && gj.features[0] && gj.features[0].geometry) return gj.features[0].geometry.coordinates || [];
    if (gj.type === 'Feature' && gj.geometry) return gj.geometry.coordinates || [];
    if (gj.type === 'LineString') return gj.coordinates || [];
    if (gj.routes && gj.routes[0] && gj.routes[0].geometry) return gj.routes[0].geometry.coordinates;
    return [];
  }
  async function fetchRoute(from, to) {
    try {
      const u = 'https://brouter.de/brouter?lonlats=' + from.lon.toFixed(6) + ',' + from.lat.toFixed(6) + '|' + to.lon.toFixed(6) + ',' + to.lat.toFixed(6) + '&profile=mtb&alternativeidx=0&format=geojson';
      const r = await fetch(u);
      if (r.ok) { const j = await r.json(); const c = geojsonCoords(j); if (c && c.length > 1) return { coords: c, source: 'brouter' }; }
    } catch {}
    try {
      const u = 'https://router.project-osrm.org/route/v1/driving/' + from.lon.toFixed(6) + ',' + from.lat.toFixed(6) + ';' + to.lon.toFixed(6) + ',' + to.lat.toFixed(6) + '?overview=full&geometries=geojson&steps=true';
      const r = await fetch(u);
      if (r.ok) { const j = await r.json(); const c = geojsonCoords(j); if (c && c.length > 1) return { coords: c, source: 'osrm' }; }
    } catch {}
    return null;
  }
  // Публичное имя движка маршрутизации по ТЗ.
  async function buildEnduroRoute(from, to) { return fetchRoute(from, to); }
  // Упрощение полилинии (Douglas-Peucker) для быстрой обработки длинных треков.
  function rdp(points, eps) {
    if (!points || points.length < 3) return points || [];
    const sq = (p, a, b) => { const dx = b[0]-a[0], dy = b[1]-a[1]; const d2 = dx*dx+dy*dy; if (d2 === 0) return (p[0]-a[0])**2+(p[1]-a[1])**2; let t = ((p[0]-a[0])*dx+(p[1]-a[1])*dy)/d2; t=Math.max(0,Math.min(1,t)); return (p[0]-(a[0]+t*dx))**2+(p[1]-(a[1]+t*dy))**2; };
    let maxD = 0, idx = 0; const end = points.length - 1;
    for (let i = 1; i < end; i++) { const d = sq(points[i], points[0], points[end]); if (d > maxD) { maxD = d; idx = i; } }
    if (maxD > eps*eps) { const a = rdp(points.slice(0, idx+1), eps), b = rdp(points.slice(idx), eps); return a.slice(0, -1).concat(b); }
    return [points[0], points[end]];
  }
  function computeTurns(coords) {
    if (!coords || coords.length < 2) return { turns: [], total: 0 };
    const n = coords.length, seg = new Array(n); seg[0] = 0;
    for (let i = 1; i < n; i++) seg[i] = geoDistM(coords[i-1][1], coords[i-1][0], coords[i][1], coords[i][0]);
    const cum = new Array(n); cum[0] = 0;
    for (let i = 1; i < n; i++) cum[i] = cum[i-1] + seg[i];
    const total = cum[n-1];
    const step = Math.max(1, Math.floor(n / 250));
    const turns = []; let prevB = null;
    for (let i = 0; i < n; i += step) {
      const j0 = Math.max(0, i - step), j2 = Math.min(n - 1, i + step);
      if (j2 - j0 < 1) continue;
      const b = geoBearing(coords[j0][1], coords[j0][0], coords[j2][1], coords[j2][0]);
      if (prevB != null) {
        const diff = angleDiff(b, prevB);
        if (diff > 30) {
          const rel = ((b - prevB + 540) % 360) - 180;
          let type;
          if (diff >= 150) type = 'uturn';
          else if (diff >= 100) type = rel > 0 ? 'sharp_right' : 'sharp_left';
          else if (rel > 0) type = diff > 60 ? 'right' : 'slight_right';
          else type = diff > 60 ? 'left' : 'slight_left';
          turns.push({ i, distM: cum[i], angle: diff, type, bearing: b });
          prevB = b;
        } else prevB = b;
      } else prevB = b;
    }
    turns.push({ i: n - 1, distM: total, angle: 0, type: 'arrive', bearing: prevB || 0 });
    return { turns, total };
  }
  function drawRoute(coords) {
    const map = state.trackMap; if (!map || !map.getSource('route-line')) return;
    try { map.getSource('route-line').setData({ type:'Feature', geometry:{ type:'LineString', coordinates: (coords||[]).map(p => dispCoord(p[0], p[1])) } }); } catch {}
  }
  function updateRouteLine() {
    const r = state.route, tn = state.trackNav;
    if (r && r.coords) drawRoute(r.coords);
    else if (tn && tn.phase === 'approach' && tn.approach && tn.approach.coords) drawRoute(tn.approach.coords);
    else drawRoute([]);
  }
  function placeDestMarker(lat, lon) {
    const map = state.trackMap; if (!map) return;
    if (state._destMarker) { try { state._destMarker.remove(); } catch {} state._destMarker = null; }
    const el = document.createElement('div'); el.className = 'wp-target';
    el.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none"/><path d="M12 1v3M12 20v3M1 12h3M20 12h3"/></svg>';
    state._destMarker = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat(dispCoord(Number(lon), Number(lat))).addTo(map);
  }
  function clearRoute() {
    state.route = null;
    drawRoute([]);
    hideArrow(); stopRouteFlow();
    try { if (state.trackMap && state.trackMap.getSource('route-hud')) state.trackMap.getSource('route-hud').setData({ type:'FeatureCollection', features: [] }); } catch {}
    if (state._destMarker) { try { state._destMarker.remove(); } catch {} state._destMarker = null; }
    try { renderWaypointMarkers(); } catch {}
    renderTbt();
  }

  // ---------- On-map HUD в стиле Beeline: сплошной маршрут + поток + геометрическая стрелка ----------
  const ROUTE_PALETTES = {
    garmin:    { line:'#D91A9C', casing:'#4A0836', flow:'#ffffff', arrowBody:'#ffffff', arrowCasing:'#141008', text:'#ffffff', textHalo:'#141008' },
    nightradar:{ line:'#FF453A', casing:'#000000', flow:'#FFD9D6', arrowBody:'#FF5A4F', arrowCasing:'#160607', text:'#FF7B72', textHalo:'#000000' },
    tactical:  { line:'#FF7A00', casing:'#141613', flow:'#FFE0B0', arrowBody:'#EAE8E1', arrowCasing:'#141613', text:'#F2EFE6', textHalo:'#141613' },
    satellite: { line:'#0091FF', casing:'#0A2740', flow:'#ffffff', arrowBody:'#ffffff', arrowCasing:'#0A2740', text:'#ffffff', textHalo:'#0A2740' }
  };
  function activeRoutePaletteKey() {
    if (state.activeBaseLayer === 'enduroVector') {
      const k = state.mapVisualStyle || 'garmin';
      return ROUTE_PALETTES[k] ? k : 'satellite';
    }
    return 'satellite';
  }
  function activeRoutePalette() { return ROUTE_PALETTES[activeRoutePaletteKey()] || ROUTE_PALETTES.satellite; }
  // Растровая Canvas-иконка стрелки поворота (@2x, при icon-size:1 ~24 px по ширине).
  // Указывает вверх (север); icon-rotate + rotation-alignment:'map' доворачивают её по азимуту.
  function turnArrowIconData(fill, stroke) {
    const S = 64;
    const cv = document.createElement('canvas'); cv.width = S; cv.height = S;
    const ctx = cv.getContext('2d');
    if (!ctx) return null;
    const cx = 32, tipY = 5, wingY = 57, notchY = 45, halfW = 22;
    ctx.beginPath();
    ctx.moveTo(cx, tipY);
    ctx.lineTo(cx + halfW, wingY);
    ctx.lineTo(cx, notchY);
    ctx.lineTo(cx - halfW, wingY);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = 5;
    ctx.strokeStyle = stroke;
    ctx.stroke();
    return ctx.getImageData(0, 0, S, S);
  }
  function ensureTurnArrowIcons(map) {
    if (!map) return;
    try {
      Object.keys(ROUTE_PALETTES).forEach(key => {
        const id = 'turn-arrow-' + key;
        if (map.hasImage && map.hasImage(id)) return;
        // Белый наконечник с тёмной обводкой — единый стиль с белой «ножкой» стрелки.
        const data = turnArrowIconData('#FFFFFF', '#111827');
        if (data) map.addImage(id, data, { pixelRatio: 2 });
      });
    } catch (e) { try { console.warn('turn-arrow icon', e); } catch {} }
  }
  function applyRoutePalette() {
    const map = state.trackMap; if (!map) return;
    const pal = activeRoutePalette();
    try {
      if (map.getLayer('route-line-casing')) { map.setPaintProperty('route-line-casing','line-color',pal.casing); map.setPaintProperty('route-line-casing','line-width',9); }
      if (map.getLayer('route-line-main')) { map.setPaintProperty('route-line-main','line-color',pal.line); map.setPaintProperty('route-line-main','line-width',5.5); }
      if (map.getLayer('route-flow')) { map.setPaintProperty('route-flow','line-color',pal.flow); }
      ensureTurnArrowIcons(map);
      if (map.getLayer('turn-arrow-symbol')) { map.setLayoutProperty('turn-arrow-symbol','icon-image','turn-arrow-' + activeRoutePaletteKey()); }
      if (map.getLayer('route-hud-label')) { map.setPaintProperty('route-hud-label','text-color',pal.text); map.setPaintProperty('route-hud-label','text-halo-color',pal.textHalo); }
    } catch {}
  }
  function destPoint(lon, lat, brg, d) {
    const R = 6371000, br = brg*Math.PI/180, la1 = lat*Math.PI/180, lo1 = lon*Math.PI/180;
    const la2 = Math.asin(Math.sin(la1)*Math.cos(d/R) + Math.cos(la1)*Math.sin(d/R)*Math.cos(br));
    const lo2 = lo1 + Math.atan2(Math.sin(br)*Math.sin(d/R)*Math.cos(la1), Math.cos(d/R)-Math.sin(la1)*Math.sin(la2));
    return [lo2*180/Math.PI, la2*180/Math.PI];
  }
  function hideArrow() {
    const map = state.trackMap; if (!map) return;
    try { if (map.getSource('turn-arrow')) map.getSource('turn-arrow').setData({ type:'FeatureCollection', features: [] }); } catch {}
    try { if (map.getSource('turn-arrow-tail')) map.getSource('turn-arrow-tail').setData({ type:'FeatureCollection', features: [] }); } catch {}
  }
  // Точка на полилинии через distM метров от вершины i (строго по ходу маршрута).
  function pointAlongPolyline(coords, i, distM) {
    let rem = Math.max(0, distM);
    for (let k = i; k < coords.length - 1; k++) {
      const a = coords[k], b = coords[k + 1];
      const seg = geoDistM(a[1], a[0], b[1], b[0]);
      if (!(seg > 0)) continue;
      if (seg >= rem) {
        const t = rem / seg;
        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      }
      rem -= seg;
    }
    const last = coords[coords.length - 1];
    return [last[0], last[1]];
  }
  // Собирает «ножку» стрелки из реальных точек маршрута: участок за backM метров до
  // вершины, сама вершина, участок fwdM метров после вершины. Возвращает ломаную (WGS84
  // [lon,lat]), конечную точку-наконечник tip и азимут её последних метров.
  function buildArrowTail(coords, i, backM, fwdM) {
    if (!coords || i < 0 || i >= coords.length) return null;
    const fwd = [coords[i]];
    let rem = Math.max(0, fwdM);
    for (let k = i; k < coords.length - 1 && rem > 0; k++) {
      const a = coords[k], b = coords[k + 1];
      const seg = geoDistM(a[1], a[0], b[1], b[0]);
      if (!(seg > 0)) continue;
      if (seg >= rem) { const t = rem / seg; fwd.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); rem = 0; }
      else { fwd.push(b); rem -= seg; }
    }
    const back = [];
    rem = Math.max(0, backM);
    for (let k = i; k > 0 && rem > 0; k--) {
      const a = coords[k], b = coords[k - 1];
      const seg = geoDistM(a[1], a[0], b[1], b[0]);
      if (!(seg > 0)) continue;
      if (seg >= rem) { const t = rem / seg; back.unshift([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); rem = 0; }
      else { back.unshift(b); rem -= seg; }
    }
    const line = back.concat(fwd);
    const tip = fwd[fwd.length - 1];
    let brg;
    const from = pointAlongPolyline(coords, i, Math.max(0, fwdM - 6));
    if (geoDistM(from[1], from[0], tip[1], tip[0]) >= 1) brg = geoBearing(from[1], from[0], tip[1], tip[0]);
    else if (fwd.length >= 2) brg = geoBearing(fwd[fwd.length - 2][1], fwd[fwd.length - 2][0], tip[1], tip[0]);
    else if (i > 0) brg = geoBearing(coords[i - 1][1], coords[i - 1][0], tip[1], tip[0]);
    else brg = 0;
    return { line, tip, brg };
  }
  function updateTurnArrow(nav) {
    const map = state.trackMap; if (!map) return;
    if (!nav || !nav.arrowCoords || nav.nextTurnIndex == null || !nav.arrowCoords[nav.nextTurnIndex]) { hideArrow(); return; }
    const coords = nav.arrowCoords, i = nav.nextTurnIndex;
    if (i < 0 || i >= coords.length) { hideArrow(); return; }
    if (!map.getSource('turn-arrow') || !map.getLayer('turn-arrow-symbol')) return;
    // ~22 м назад по маршруту, вершина, ~13 м вперёд — ножка повторяет изгиб дороги.
    const tail = buildArrowTail(coords, i, 22, 13);
    if (!tail || !tail.line || tail.line.length < 2) { hideArrow(); return; }
    try {
      const dispLine = tail.line.map(p => dispCoord(p[0], p[1]));
      if (map.getSource('turn-arrow-tail')) {
        map.getSource('turn-arrow-tail').setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: dispLine } });
      }
      // Наконечник — строго в конце исходящего отрезка, повёрнут по его последним метрам.
      map.getSource('turn-arrow').setData({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: dispCoord(tail.tip[0], tail.tip[1]) },
        properties: { rotate: tail.brg }
       });
    } catch {}
  }
  // Опциональный тестовый хук: активен ТОЛЬКО если хост задал window.__EL_TEST до загрузки скрипта.
  // Продакшн-WebView флаг не выставляет → код без изменений. Нужен для headless-сверки стрелки/HUD.
  try { if (window.__EL_TEST) { window.__EL = { state: state, updateTurnArrow: updateTurnArrow, hideArrow: hideArrow, buildArrowTail: buildArrowTail, renderTbt: renderTbt, maneuverArrowSvg: maneuverArrowSvg, setNavMode: setNavMode }; } } catch (e) {}
  let _flowRaf = null, _flowOff = 0;
  function startRouteFlow() {
    stopRouteFlow();
    const map = state.trackMap; if (!map || !map.getLayer('route-flow')) return;
    const step = () => {
      const m = state.trackMap;
      if (!m || !m.getLayer('route-flow') || !((state.route && state.route.active) || (state.trackNav && state.trackNav.active))) { _flowRaf = null; return; }
      _flowOff -= 0.6;
      try { m.setPaintProperty('route-flow','line-dashoffset', _flowOff); } catch {}
      _flowRaf = requestAnimationFrame(step);
    };
    _flowRaf = requestAnimationFrame(step);
  }
  function stopRouteFlow() { if (_flowRaf) { try { cancelAnimationFrame(_flowRaf); } catch {} _flowRaf = null; } }
  // Спидометр-кольцо: заполнение дуги по скорости 0..100 км/ч.
  function setSpeedoArc(kmh) {
    const arc = $('navSpeedoArc'); if (!arc) return;
    const C = 2 * Math.PI * 32;
    const S = C * 0.75; // шкала 270°, разрыв внизу
    const f = Math.max(0, Math.min(1, (Number(kmh) || 0) / 100));
    try {
      arc.style.strokeDasharray = S.toFixed(1) + ' ' + C.toFixed(1);
      arc.style.strokeDashoffset = (S * (1 - f)).toFixed(1);
    } catch {}
  }
  // Векторная стрелка манёвра для верхнего виджета.
  function maneuverArrowSvg(type) {
    // Симметричные шевронные наконечники (viewBox 24×24): остриё точно стыкуется со стержнем.
    const p = {
      straight: 'M12 20V7M8 11l4-4 4 4',
      slight_left: 'M16 20v-5a5 5 0 0 0-5-5H9M12 6l-4 4 4 4',
      left: 'M16 20v-8a4 4 0 0 0-4-4H8M11 4l-4 4 4 4',
      sharp_left: 'M17 20v-9a4 4 0 0 0-4-4H9M12 3l-4 4 4 4',
      slight_right: 'M8 20v-5a5 5 0 0 1 5-5h2M12 6l4 4-4 4',
      right: 'M8 20v-8a4 4 0 0 1 4-4h4M13 4l4 4-4 4',
      sharp_right: 'M7 20v-9a4 4 0 0 1 4-4h4M12 3l4 4-4 4',
      uturn: 'M7 20V10a5 5 0 0 1 10 0v4M13 12l4 4-4 4',
      arrive: 'M12 21s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12Z'
    };
    return '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="' + (p[type] || p.straight) + '"/></svg>';
  }
  // Кнопка «Сбросить маршрут» позиционируется через CSS: в обычном режиме — bottom:12px,
  // в навигаторе — над верхней кромкой HUD (calc(var(--hud-height)+12px)). Здесь лишь
  // сообщаем реальную высоту панели через --hud-height (без inline-bottom, чтобы не залипало).
  function positionRouteReset() {
    const pill = $('btnRouteReset'); if (!pill) return;
    const hud = $('navHud');
    const wrap = $('mapWrap') || (pill && pill.parentElement);
    try {
      if (state.navMode && hud && !hud.classList.contains('hidden')) {
        const r = hud.getBoundingClientRect();
        const vh = window.innerHeight || document.documentElement.clientHeight || 0;
        const panelH = Math.max(0, vh - r.top);
        if (wrap && wrap.style) wrap.style.setProperty('--hud-height', Math.round(panelH) + 'px');
      }
      pill.style.bottom = ''; // CSS сам ставит 12px (обычный) или calc(var(--hud-height)+12px) (навигатор)
    } catch {}
  }
  function renderTbt() {
    const nav = (state.trackNav && state.trackNav.active) ? state.trackNav : (state.route && state.route.active ? state.route : null);
    const reset = $('btnRouteReset');
    const mw = $('navManeuver');
    if (!nav || !nav.next) {
      hideArrow();
      try { if (state.trackMap && state.trackMap.getSource('route-hud')) state.trackMap.getSource('route-hud').setData({ type:'FeatureCollection', features: [] }); } catch {}
      if (reset) reset.classList.add('hidden');
      if (mw) mw.classList.add('hidden');
      return;
    }
    if (reset) { reset.classList.remove('hidden'); positionRouteReset(); }
    updateTurnArrow(nav);
    // Верхний парящий виджет манёвра (только в полноэкранном навигаторе).
    if (mw) {
      if (state.navMode) {
        mw.classList.remove('hidden');
        const a = $('navManeuverArrow'); if (a) a.innerHTML = maneuverArrowSvg(nav.next.type);
        const d = $('navManeuverDist'); if (d) d.textContent = fmtDist(nav.next.dist);
        const l = $('navManeuverLabel'); if (l) l.textContent = nav.next.sub || nav.next.action || 'По маршруту';
      } else {
        mw.classList.add('hidden');
      }
    }
    const map = state.trackMap;
    if (map && map.getSource('route-hud') && nav.nextCoord) {
      try { map.getSource('route-hud').setData({ type:'Feature', geometry:{ type:'Point', coordinates: dispCoord(nav.nextCoord[0], nav.nextCoord[1]) }, properties: { d: fmtDist(nav.next.dist) } }); } catch {}
    }
  }
  function showTbtCard(on, text) { /* нижняя плашка-подпись убрана (v1.1.3): всё нужное — на карте */ }

  function goHere(lat, lon, name, wpId) {
    const from = currentPos();
    lat = Number(lat); lon = Number(lon);
    if (!from) { showToastSafe('Нет текущей GPS-позиции'); return; }
    initTrackMap();
    try { setNavMode(true); } catch {}
    state.trackNav = null;
    state.route = { coords: null, turns: [], totalM: 0, idx: 0, dest: { lat, lon, name: name || 'Точка' }, active: true, hideWpId: wpId ? Number(wpId) : null };
    if (wpId) { try { renderWaypointMarkers(); } catch {} }
    showTbtCard(true, 'Строю маршрут…');
    (async () => {
      const res = await fetchRoute(from, { lat, lon });
      if (!state.route || !state.route.active) return;
      if (!res) { state.route = null; if (wpId) { try { renderWaypointMarkers(); } catch {} } showTbtCard(false); showToastSafe('Маршрут не найден (нет сети?)'); return; }
      const coords = res.coords.slice();
      // замыкаем последний отрезок точно на выбранную точку (чистый WGS84, без сдвига Яндекса)
      const last = coords[coords.length-1];
      if (!last || Math.abs(last[0]-lon) > 1e-6 || Math.abs(last[1]-lat) > 1e-6) coords.push([lon, lat]);
      const ct = computeTurns(coords);
      state.route.coords = coords; state.route.turns = ct.turns; state.route.totalM = ct.total; state.route.source = res.source;
      drawRoute(coords); applyRoutePalette(); startRouteFlow(); placeDestMarker(lat, lon);
      try { const b = coords.map(p => dispCoord(p[0], p[1])); const lons = b.map(x=>x[0]), lats = b.map(x=>x[1]); state.trackMap.fitBounds([[Math.min(...lons),Math.min(...lats)],[Math.max(...lons),Math.max(...lats)]], { padding: 40, maxZoom: 15 }); } catch {}
      updateNavForPos(from.lat, from.lon);
      showToastSafe('Маршрут: ' + fmtDist(ct.total));
    })();
  }


  // ---------- Ведение по треку ----------
  function startTrackNavigation(trackId) {
    initTrackMap();
    showTrackOnMap(trackId, true);
    try { setNavMode(true); } catch {}
    let pts = [];
    try { pts = JSON.parse(bridge.getTrackPoints(trackId) || '[]'); } catch {}
    const coords = pts.map(p => [Number(p.lon), Number(p.lat)]).filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]));
    if (coords.length < 2) { showToastSafe('В треке нет точек'); return; }
    const ct = computeTurns(coords);
    const from = currentPos();
    const start = coords[0];
    const distToStart = from ? geoDistM(from.lat, from.lon, start[1], start[0]) : Infinity;
    state.route = null;
    state.trackNav = { trackId, coords, turns: ct.turns, totalM: ct.total, idx: 0, phase: 'approach', active: true, startLat: start[1], startLon: start[0], approach: null, approachTurns: [], approachTotal: 0, _devNotified: false };
    try {
      const d = coords.map(p => dispCoord(p[0], p[1]));
      const xs = d.map(x => x[0]), ys = d.map(x => x[1]);
      state.trackMap.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: 34, maxZoom: 15 });
    } catch {}
    if (distToStart > 40 && from) {
      showTbtCard(true, 'К старту трека…');
      (async () => {
        const res = await fetchRoute(from, { lat: start[1], lon: start[0] });
        if (!state.trackNav || state.trackNav.trackId !== trackId) return;
        if (res) {
          state.trackNav.approach = res.coords;
          const act = computeTurns(res.coords);
          state.trackNav.approachTurns = act.turns; state.trackNav.approachTotal = act.total;
          drawRoute(res.coords); applyRoutePalette(); startRouteFlow();
        }
        updateNavForPos(from.lat, from.lon);
      })();
    } else {
      enterTrackFollowPhase();
    }
  }
  function enterTrackFollowPhase() {
    if (!state.trackNav) return;
    state.trackNav.phase = 'follow';
    state.trackNav.idx = 0;
    drawRoute([]); hideArrow(); stopRouteFlow();
    showToastSafe('Вы на старте! Начинаю ведение по треку');
  }
  function clearTrackNav() {
    state.trackNav = null;
    drawRoute([]);
    hideArrow(); stopRouteFlow();
    try { if (state.trackMap && state.trackMap.getSource('route-hud')) state.trackMap.getSource('route-hud').setData({ type:'FeatureCollection', features: [] }); } catch {}
    if (state._destMarker) { try { state._destMarker.remove(); } catch {} state._destMarker = null; }
    renderTbt();
  }
  function updateNavForPos(lat, lon) {
    lat = Number(lat); lon = Number(lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    // Маршрут к точке
    if (state.route && state.route.active && state.route.coords) {
      const coords = state.route.coords, cum = []; let acc = 0; cum[0] = 0;
      for (let i = 1; i < coords.length; i++) { acc += geoDistM(coords[i-1][1], coords[i-1][0], coords[i][1], coords[i][0]); cum[i] = acc; }
      let best = 0, bd = Infinity;
      for (let i = 0; i < coords.length; i++) { const d = geoDistM(lat, lon, coords[i][1], coords[i][0]); if (d < bd) { bd = d; best = i; } }
      state.route.progressM = cum[best];
      let nx = state.route.turns.find(t => t.distM > cum[best] + 15);
      if (!nx) nx = state.route.turns[state.route.turns.length - 1];
      state.route.next = { dist: Math.max(0, (nx ? nx.distM : cum[coords.length-1]) - cum[best]), type: nx ? nx.type : 'arrive', action: nx ? nx.type : 'arrive', sub: state.route.dest.name || '' };
      state.route.nextCoord = coords[nx ? nx.i : coords.length - 1] || coords[coords.length - 1];
      state.route.nextBearing = nx ? nx.bearing : (coords.length > 1 ? geoBearing(coords[coords.length-2][1], coords[coords.length-2][0], coords[coords.length-1][1], coords[coords.length-1][0]) : 0);
      state.route.nextTurnIndex = nx ? nx.i : (coords.length - 1);
      state.route.arrowCoords = coords;
      const dd = geoDistM(lat, lon, state.route.dest.lat, state.route.dest.lon);
      if (dd < 25) { showToastSafe('Вы прибыли в точку назначения'); clearRoute(); }
      else renderTbt();
      return;
    }
    // Ведение по треку
    const tn = state.trackNav;
    if (!tn || !tn.active) return;
    if (tn.phase === 'approach') {
      const distToStart = geoDistM(lat, lon, tn.startLat, tn.startLon);
      if (distToStart <= 40) { enterTrackFollowPhase(); }
      else {
        if (tn.approach) {
          const a = tn.approach, cum = []; let acc = 0; cum[0] = 0;
          for (let i = 1; i < a.length; i++) { acc += geoDistM(a[i-1][1], a[i-1][0], a[i][1], a[i][0]); cum[i] = acc; }
          let best = 0, bd = Infinity;
          for (let i = 0; i < a.length; i++) { const d = geoDistM(lat, lon, a[i][1], a[i][0]); if (d < bd) { bd = d; best = i; } }
          const turns = tn.approachTurns || [];
          let nx = turns.find(t => t.distM > cum[best] + 15);
          tn.next = { dist: Math.max(0, (nx ? nx.distM : (tn.approachTotal || cum[a.length-1])) - cum[best]), type: nx ? nx.type : 'straight', action: nx ? nx.type : 'straight', sub: 'К старту трека • ' + fmtDist(distToStart) };
          tn.nextCoord = (nx && a[nx.i]) ? a[nx.i] : [tn.startLon, tn.startLat];
          tn.nextBearing = nx ? nx.bearing : geoBearing(lat, lon, tn.startLat, tn.startLon);
          tn.nextTurnIndex = nx ? nx.i : (a.length - 1);
          tn.arrowCoords = a;
        } else {
          tn.next = { dist: distToStart, type: 'straight', action: 'straight', sub: 'К старту трека' };
          tn.nextCoord = [tn.startLon, tn.startLat];
          tn.nextBearing = geoBearing(lat, lon, tn.startLat, tn.startLon);
          tn.nextTurnIndex = null;
          tn.arrowCoords = null;
        }
        tn.remainingM = distToStart;
        renderTbt();
      }
    } else {
      const coords = tn.coords, cum = []; let acc = 0; cum[0] = 0;
      for (let i = 1; i < coords.length; i++) { acc += geoDistM(coords[i-1][1], coords[i-1][0], coords[i][1], coords[i][0]); cum[i] = acc; }
      let best = 0, bd = Infinity;
      for (let i = 0; i < coords.length; i++) { const d = geoDistM(lat, lon, coords[i][1], coords[i][0]); if (d < bd) { bd = d; best = i; } }
      if (tn._devNotified && bd <= 40) tn._devNotified = false;
      if (bd > 80 && !tn._devNotified) { tn._devNotified = true; showToastSafe('Сход с трека (' + Math.round(bd) + ' м)'); }
      let nx = tn.turns.find(t => t.i > best && t.distM > cum[best] + 15);
      const rem = (tn.totalM || cum[cum.length-1]) - cum[best];
      tn.next = nx ? { dist: Math.max(0, nx.distM - cum[best]), type: nx.type, action: nx.type, sub: 'До финиша трека ' + fmtDist(rem) }
                   : { dist: Math.max(0, rem), type: 'arrive', action: 'arrive', sub: 'Финиш трека' };
      tn.nextCoord = (nx && coords[nx.i]) ? coords[nx.i] : coords[coords.length - 1];
      tn.nextBearing = nx ? nx.bearing : (coords.length > 1 ? geoBearing(coords[coords.length-2][1], coords[coords.length-2][0], coords[coords.length-1][1], coords[coords.length-1][0]) : 0);
      tn.nextTurnIndex = nx ? nx.i : (coords.length - 1);
      tn.arrowCoords = coords;
      tn.remainingM = Math.max(0, rem);
      if (rem < 30) { showToastSafe('Финиш трека'); clearTrackNav(); }
      else renderTbt();
    }
  }

  function initTrackMap() {
    if (state.trackMap) { try { state.trackMap.resize(); } catch {} return; }
    if (typeof maplibregl === 'undefined') {
      const status = $('trackStatusText');
      if (status) status.textContent = 'Карта недоступна: не загружен MapLibre.';
      return;
    }
    try {
      state._styleKind = 'raster';
      const map = new maplibregl.Map({
        container: 'rideMap',
        style: buildRasterStyle(),
        center: [37.62, 55.75],
        zoom: 5,
        attributionControl: true
      });
      map.addControl(new maplibregl.NavigationControl({showCompass:true, visualizePitch:true}), 'top-right');

      // Сворачиваемый переключатель слоёв (раскрытие вбок) + мини-пиля визуальных стилей
      const LAYERS_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M12 3 2 8l10 5 10-5-10-5Z"/><path d="M2 12.5l10 5 10-5"/><path d="M2 17l10 5 10-5"/></svg>';
      const PALETTE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18c1.1 0 2-.9 2-2 0-.5-.2-1-.6-1.3-.4-.4-.6-.8-.6-1.3 0-1.1.9-2 2-2H16a5 5 0 0 0 5-5c0-3.9-4-6.4-9-6.4Z"/><circle cx="7.5" cy="11.5" r="1.1" fill="currentColor" stroke="none"/><circle cx="11" cy="7.5" r="1.1" fill="currentColor" stroke="none"/><circle cx="15.5" cy="8.5" r="1.1" fill="currentColor" stroke="none"/></svg>';
      // Тематические иконки для квадратной кнопки стиля (16×16), цвет через CSS per data-style
      const STYLE_ICONS = {
        garmin:     '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/></svg>',
        nightradar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/><path d="M12 12 19 6"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/></svg>',
        tactical:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 3l7 3v6c0 4-3 6-7 9-4-3-7-5-7-9V6l7-3Z"/><path d="M15 9l-2.2 4.8L9 16l2.2-4.8L15 9Z" fill="currentColor" stroke="none"/></svg>',
        classic:    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M9 3 3 6v15l6-3 6 3 6-3V3l-6 3-6-3Z"/><path d="M9 3v15M15 6v15"/></svg>'
      };
      class BaseLayerControl {
        onAdd(map){
          this._map = map;
          const wrap = document.createElement('div');
          wrap.className = 'maplibregl-ctrl map-ctrl-stack';
          // Квадратная кнопка-иконка слоёв (свёрнутое состояние)
          const tog = document.createElement('button');
          tog.type = 'button'; tog.className = 'el-layer-toggle'; tog.setAttribute('aria-label', 'Слои карты');
          tog.innerHTML = LAYERS_SVG;
          tog.onclick = (e) => { e.stopPropagation(); this.toggle(); };
          this._toggle = tog;
          // Панель слоёв, раскрывается вбок (вправо от кнопки)
          const panel = document.createElement('div');
          panel.className = 'el-layer-panel';
          const layers = [['enduroVector','Enduro Вектор'],['osm','OSM'],['cyclosm','Топо (CyclOSM)'],['esriTopo','ESRI Топо'],['googleSat','Google Спутник'],['esriSat','ESRI Спутник'],['yandex','Я.Схема'],['yandexSat','Я.Спутник']];
          this._buttons = {};
          layers.forEach(([id,label]) => {
            const b = document.createElement('button'); b.type = 'button'; b.className = 'el-layer-btn'; b.textContent = label; b.dataset.layer = id;
            b.onclick = (e) => { e.stopPropagation(); this.setBase(id); };
            panel.appendChild(b); this._buttons[id] = b;
          });
          this._panel = panel;
          // Компактная квадратная кнопка смены визуального стиля (иконка, под кнопкой слоёв)
          const pill = document.createElement('button');
          pill.type = 'button'; pill.className = 'el-style-btn'; pill.setAttribute('data-style', state.mapVisualStyle || 'garmin');
          pill.setAttribute('aria-label', 'Стиль карты');
          this._pill = pill;
          this.setStyleIcon(state.mapVisualStyle || 'garmin');
          pill.onclick = (e) => { e.stopPropagation(); this.cycleStyle(); };
          state._stylePillEl = pill;
          state._styleSetIcon = (k) => this.setStyleIcon(k);
          wrap.appendChild(tog); wrap.appendChild(panel); wrap.appendChild(pill);
          this._container = wrap;
          this._update();
          return wrap;
        }
        setStyleIcon(k){
          if (!this._pill) return;
          const key = MAP_STYLES.includes(k) ? k : 'garmin';
          this._pill.innerHTML = STYLE_ICONS[key] || STYLE_ICONS.garmin;
          this._pill.title = 'Стиль: ' + (MAP_STYLE_SHORT[key] || key);
          this._pill.setAttribute('data-style', key);
        }
        onRemove(){ try { this._container.parentNode.removeChild(this._container); } catch {} this._map = undefined; }
        toggle(){ this._container.classList.contains('open') ? this.collapse() : this.expand(); }
        expand(){ this._container.classList.add('open'); }
        collapse(){ this._container.classList.remove('open'); }
        cycleStyle(){
          const cur = MAP_STYLES.includes(state.mapVisualStyle) ? state.mapVisualStyle : 'garmin';
          const next = MAP_STYLES[(MAP_STYLES.indexOf(cur) + 1) % MAP_STYLES.length];
          applyMapVisualStyle(next, true); // персист + синхрон с Настройками + перекраска, если вектор активен
          if (state.activeBaseLayer !== 'enduroVector') { try { this.setBase('enduroVector'); } catch {} } // авто-вкл. Enduro Вектор
          try { showToastSafe('Стиль карты: ' + ((MAP_VISUAL_STYLES[next] && MAP_VISUAL_STYLES[next].label) || MAP_STYLE_SHORT[next])); } catch {}
        }
        _applyRasterVis(){ const a = state.activeBaseLayer; RASTER_IDS.forEach(l => { try { this._map.setLayoutProperty(l, 'visibility', l === a ? 'visible' : 'none'); } catch {} }); }
        setBase(id){
          state.activeBaseLayer = id;
          try { localStorage.setItem('endurolog_base_layer', id); } catch {}
          if (id === 'enduroVector') {
            applyVectorStyle(this._map, state.mapVisualStyle || 'garmin');
          } else if (state._styleKind !== 'raster') {
            state._styleKind = 'raster';
            try { this._map.setStyle(buildRasterStyle()); } catch {}
          } else {
            this._applyRasterVis();
          }
          this._active = id; this._update();
          this.collapse(); // автосворачивание после выбора слоя
        }
        _update(){
          const a = this._active || state.activeBaseLayer || 'cyclosm';
          Object.keys(this._buttons || {}).forEach(k => { const b = this._buttons[k]; b.classList.toggle('active', k === a); });
          if (this._toggle) this._toggle.classList.toggle('is-active', this._container && this._container.classList.contains('open'));
        }
      }
      const baseCtrl = new BaseLayerControl();
      state._baseLayerControl = baseCtrl;
      map.addControl(baseCtrl, 'top-left');

      // (Пере)добавление слоёв треков/маршрута поверх любого стиля — на каждой загрузке стиля.
      function ensureTrackOverlay() {
        state.trackMapReady = true;
        if (!map.getSource('track-line')) {
          // Загруженный из архива / GPX маршрут — ярко-красный ориентир.
          map.addSource('track-line', { type:'geojson', data: emptyLine() });
          map.addLayer({ id:'track-line-casing', type:'line', source:'track-line', paint:{'line-color':'#121211','line-width':7.5,'line-opacity':0.9}, layout:{'line-cap':'round','line-join':'round'} });
          map.addLayer({ id:'track-line-main', type:'line', source:'track-line', paint:{'line-color':'#FF1744','line-width':4.5,'line-opacity':1}, layout:{'line-cap':'round','line-join':'round'} });
          // Текущая запись — электрик-синий поверх всех слоёв.
          map.addSource('live-line', { type:'geojson', data: emptyLine() });
          map.addLayer({ id:'live-line-casing', type:'line', source:'live-line', paint:{'line-color':'#121211','line-width':7.5,'line-opacity':0.95}, layout:{'line-cap':'round','line-join':'round'} });
          map.addLayer({ id:'live-line-main', type:'line', source:'live-line', paint:{'line-color':'#0091FF','line-width':4.5,'line-opacity':1}, layout:{'line-cap':'round','line-join':'round'} });
          // Маршрут подвода/навигации — ярко-зелёный поверх всего.
          map.addSource('route-line', { type:'geojson', data: { type:'FeatureCollection', features: [] } });
          map.addLayer({ id:'route-line-casing', type:'line', source:'route-line', layout:{'line-cap':'round','line-join':'round'}, paint:{'line-color':'#4A0836','line-width':9,'line-opacity':0.95} });
          map.addLayer({ id:'route-line-main', type:'line', source:'route-line', layout:{'line-cap':'round','line-join':'round'}, paint:{'line-color':'#D91A9C','line-width':5.5,'line-opacity':1} });
          // Бегущий световой поток вдоль маршрута (направление движения).
          map.addLayer({ id:'route-flow', type:'line', source:'route-line', layout:{'line-cap':'round','line-join':'round'}, paint:{'line-color':'#ffffff','line-width':5.5,'line-opacity':0.55,'line-dasharray':[0.6,10],'line-dashoffset':0} });
          // Стрелка ближайшего поворота: «ножка» (два линейных слоя, строго ПОД наконечником)
          // + наконечник-иконка (symbol) фиксированного экранного размера.
          ensureTurnArrowIcons(map);
          map.addSource('turn-arrow-tail', { type:'geojson', data: { type:'FeatureCollection', features: [] } });
          map.addLayer({ id:'turn-arrow-tail-casing', type:'line', source:'turn-arrow-tail',
            layout:{'line-cap':'round','line-join':'round'},
            paint:{'line-color':'#111827','line-width':7,'line-opacity':1} });
          map.addLayer({ id:'turn-arrow-tail-body', type:'line', source:'turn-arrow-tail',
            layout:{'line-cap':'round','line-join':'round'},
            paint:{'line-color':'#FFFFFF','line-width':4,'line-opacity':1} });
          map.addSource('turn-arrow', { type:'geojson', data: { type:'FeatureCollection', features: [] } });
          map.addLayer({
            id:'turn-arrow-symbol', type:'symbol', source:'turn-arrow',
            layout:{
              'icon-image':'turn-arrow-' + activeRoutePaletteKey(),
              'icon-size':1,
              'icon-allow-overlap':true,
              'icon-ignore-placement':true,
              'icon-pitch-alignment':'map',
              'icon-rotation-alignment':'map',
              'icon-rotate':['get','rotate'],
              'icon-anchor':'center'
            }
          });
          // HUD-число расстояния до манёвра (symbol с плотной обводкой).
          map.addSource('route-hud', { type:'geojson', data: { type:'FeatureCollection', features: [] } });
          map.addLayer({ id:'route-hud-label', type:'symbol', source:'route-hud',
            layout:{'text-field':['get','d'],'text-font':['noto_sans_bold'],'text-size':19,'text-offset':[1.9,0],'text-anchor':'left','text-allow-overlap':true},
            paint:{'text-color':'#ffffff','text-halo-color':'#141008','text-halo-width':2.5} });
        }
        try { rerenderMapOverlaysForBase(); } catch {}
        try { updateRouteLine(); } catch {}
        try { applyRoutePalette(); } catch {}
        try { renderTbt(); } catch {}
        try { if ((state.route && state.route.active) || (state.trackNav && state.trackNav.active)) startRouteFlow(); } catch {}
        try { updateUserMarkerOnMap(); } catch {}
        try { renderWaypointMarkers(); } catch {}
      }

      // После каждой смены стиля (растр <-> вектор) заново кладём треки поверх карты.
      map.on('style.load', () => {
        ensureTrackOverlay();
        if (state.activeBaseLayer && state.activeBaseLayer !== 'enduroVector') {
          try { if (state._baseLayerControl) state._baseLayerControl._applyRasterVis(); } catch {}
        }
      });

      map.on('load', () => {
        // restore base layer
        let saved='cyclosm'; try{ saved=localStorage.getItem('endurolog_base_layer')||'cyclosm'; }catch{}
        const valid=['enduroVector','cyclosm','osm','esriTopo','googleSat','esriSat','yandex','yandexSat'];
        if (valid.indexOf(saved)<0) saved='cyclosm';
        baseCtrl.setBase(saved);
        // re-apply selected track and live coords
        if (state.selectedTrackId) { try { showTrackOnMap(state.selectedTrackId, true); } catch {} }
        if (state.liveCoords && state.liveCoords.length) setLiveLineCoords(state.liveCoords);
        updateUserMarkerOnMap();
        try { renderWaypointMarkers(); } catch {}
      });

      // Долгое нажатие на карту -> метка / маршрут (и в обычном виде, и в навигаторе).
      try { attachLongPress(map); } catch {}

      // User manual map interaction disables auto-follow in navigator mode
      const onUserMapTouch = (e) => {
        if (!state.navMode) return;
        // ignore programmatic moves
        if (e && e.originalEvent === undefined && e.type === 'zoomstart') return;
        state.isAutoFollow = false;
        state.lastUserMapTouchMs = Date.now();
        updateNavRecenterUi();
        setNavHudMinimized(true);
      };
      map.on('dragstart', onUserMapTouch);
      map.on('pitchstart', onUserMapTouch);
      map.on('zoomstart', (e) => { if (e && e.originalEvent) onUserMapTouch(e); });

      // Автосворачивание панели слоёв при касании карты (клик/перетаскивание).
      map.on('click', () => { try { if (state._baseLayerControl) state._baseLayerControl.collapse(); } catch {} });
      map.on('dragstart', () => { try { if (state._baseLayerControl) state._baseLayerControl.collapse(); } catch {} });

      // Click to stop following in nav mode? keep simple.
      state.trackMap = map;
      setTimeout(() => { try { map.resize(); } catch {} }, 150);
    } catch (e) {
      const status = $('trackStatusText');
      if (status) status.textContent = 'Ошибка инициализации карты: ' + e;
    }
  }

  function emptyLine(){ return { type:'Feature', geometry:{ type:'LineString', coordinates:[] } }; }
  function lineFromLatLngs(latlngs){ return { type:'Feature', geometry:{ type:'LineString', coordinates: (latlngs||[]).map(p=>dispLatLngToCoord(p)) } }; }
  function lineFromCoords(coords){ return { type:'Feature', geometry:{ type:'LineString', coordinates: (coords||[]).map(p=>dispCoord(p[0],p[1])) } }; }

  function setTrackLineLatLngs(latlngs){
    state.trackLatLngsOrig = latlngs || [];
    if (!state.trackMap || !state.trackMapReady) { state._pendingTrackLatLngs = latlngs; return; }
    try { const src = state.trackMap.getSource('track-line'); if (src) src.setData(lineFromLatLngs(state.trackLatLngsOrig)); } catch {}
  }
  function setLiveLineCoords(coords){ // coords as [lon,lat] originals
    state.liveCoords = coords || [];
    if (!state.trackMap || !state.trackMapReady) return;
    try { const src = state.trackMap.getSource('live-line'); if (src) src.setData(lineFromCoords(state.liveCoords)); } catch {}
  }

  function rerenderMapOverlaysForBase() {
    if (!state.trackMap || !state.trackMapReady) return;
    try { const src = state.trackMap.getSource('track-line'); if (src) src.setData(lineFromLatLngs(state.trackLatLngsOrig || [])); } catch {}
    try { const src = state.trackMap.getSource('live-line'); if (src) src.setData(lineFromCoords(state.liveCoords || [])); } catch {}
    // reposition marker
    try {
      const st = state.trackState || {};
      if (state.trackMeMarker && st.lastLat && st.lastLon) state.trackMeMarker.setLngLat(dispCoord(Number(st.lastLon), Number(st.lastLat)));
      else if (state.trackMeMarker && state._lastMarkerLonLat) state.trackMeMarker.setLngLat(dispCoord(state._lastMarkerLonLat[0], state._lastMarkerLonLat[1]));
    } catch {}
  }
  function calcBearing(lon1,lat1,lon2,lat2){
    const toRad = d=>d*Math.PI/180, toDeg=r=>r*180/Math.PI;
    const y = Math.sin(toRad(lon2-lon1)) * Math.cos(toRad(lat2));
    const x = Math.cos(toRad(lat1))*Math.sin(toRad(lat2)) - Math.sin(toRad(lat1))*Math.cos(toRad(lat2))*Math.cos(toRad(lon2-lon1));
    return (toDeg(Math.atan2(y,x)) + 360) % 360;
  }

  function appendLiveCoord(lat, lon){
    lat=Number(lat); lon=Number(lon);
    if (!Number.isFinite(lat)||!Number.isFinite(lon)) return;
    const last = state.liveCoords.length ? state.liveCoords[state.liveCoords.length-1] : null;
    if (last && Math.abs(last[0]-lon)<0.0000005 && Math.abs(last[1]-lat)<0.0000005) return;
    if (last) {
      const b = calcBearing(last[0], last[1], lon, lat);
      // only update bearing if moved enough (~>5m) to avoid jitter
      try {
        const dx = (lon-last[0]) * Math.cos((lat+last[1])/2*Math.PI/180) * 111320;
        const dy = (lat-last[1]) * 110540;
        if (Math.sqrt(dx*dx+dy*dy) > 5) state.currentBearing = b;
      } catch { state.currentBearing = b; }
    }
    state.liveCoords.push([lon,lat]);
    if (state.liveCoords.length > 20000) state.liveCoords = state.liveCoords.slice(-20000);
    if (state.trackMap && state.trackMapReady) {
      try { const src = state.trackMap.getSource('live-line'); if (src) src.setData(lineFromCoords(state.liveCoords)); } catch {}
    }
  }

  function loadTracks() {
    const moto = selectedMoto();
    try {
      state.tracks = JSON.parse(bridge.getTracks(moto ? moto.id : 0) || '[]');
    } catch { state.tracks = []; }
    renderTracksList();
  }

  function trackRoutePoints(id) {
    if (!state.trackThumbCache) state.trackThumbCache = {};
    const key = Number(id);
    if (!Object.prototype.hasOwnProperty.call(state.trackThumbCache, key)) {
      let pts = [];
      try { pts = JSON.parse(bridge.getTrackPoints(key) || '[]'); } catch {}
      state.trackThumbCache[key] = (pts || []).map(p => [Number(p.lon), Number(p.lat)])
        .filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]));
    }
    return state.trackThumbCache[key] || [];
  }

  function trackRouteThumb(id) {
    const coords = trackRoutePoints(id);
    if (coords.length < 2) {
      return `<svg class="track-route-thumb" viewBox="0 0 72 72" aria-hidden="true">
        <rect class="tr-thumb-bg" x="0" y="0" width="72" height="72" rx="6"/>
        <path class="tr-thumb-route muted" d="M12 48 C20 22 38 20 46 34 S58 50 62 30"/>
        <circle class="tr-thumb-start muted" cx="12" cy="48" r="2.6"/>
      </svg>`;
    }
    let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
    for (const p of coords) {
      if (p[0] < minLon) minLon = p[0];
      if (p[0] > maxLon) maxLon = p[0];
      if (p[1] < minLat) minLat = p[1];
      if (p[1] > maxLat) maxLat = p[1];
    }
    const span = Math.max(maxLon - minLon, maxLat - minLat, 0.00001);
    const pad = 10, inner = 52;
    const midLon = (minLon + maxLon) / 2, midLat = (minLat + maxLat) / 2;
    const project = (p) => {
      const x = pad + ((p[0] - midLon) / span) * inner + inner / 2;
      const y = pad + ((p[1] - midLat) / span) * inner + inner / 2;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    };
    // Keep the shape readable without drawing thousands of nodes in the card.
    const step = Math.max(1, Math.floor(coords.length / 180));
    const sampled = coords.filter((_, i) => i % step === 0);
    if (sampled.length && sampled[sampled.length - 1] !== coords[coords.length - 1]) sampled.push(coords[coords.length - 1]);
    const pts = sampled.map(project).join(' ');
    const first = project(coords[0]), last = project(coords[coords.length - 1]);
    const fc = first.split(','), lc = last.split(',');
    return `<svg class="track-route-thumb" viewBox="0 0 72 72" aria-hidden="true">
      <rect class="tr-thumb-bg" x="0" y="0" width="72" height="72" rx="6"/>
      <polyline class="tr-thumb-route" points="${pts}"/>
      <circle class="tr-thumb-start" cx="${fc[0]}" cy="${fc[1]}" r="3"/>
      <circle class="tr-thumb-end" cx="${lc[0]}" cy="${lc[1]}" r="3"/>
    </svg>`;
  }

  function setTrackSubtab(tab) {
    const t = (tab === 'tools' || tab === 'waypoints') ? tab : 'archive';
    qa('[data-track-tab]').forEach(btn => {
      const active = btn.dataset.trackTab === t;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    const archive = $('trackArchivePanel'), wpPanel = $('trackWaypointsPanel'), toolPanel = $('trackToolsPanel');
    if (archive) archive.classList.toggle('hidden', t !== 'archive');
    if (wpPanel) wpPanel.classList.toggle('hidden', t !== 'waypoints');
    if (toolPanel) toolPanel.classList.toggle('hidden', t !== 'tools');
    if (t === 'waypoints') { try { loadWaypoints(); } catch {} }
  }

  function renderTracksList() {
    const list = $('tracksList');
    const cnt = $('tracksCount');
    if (!list) return;
    list.innerHTML = '';
    if (cnt) cnt.textContent = `${state.tracks.length} ТРЕКОВ`;
    if (!state.tracks.length) {
      list.innerHTML = '<div class="empty">ТРЕКОВ ПОКА НЕТ. ЗАПИШИТЕ ПОЕЗДКУ ИЛИ ЗАГРУЗИТЕ GPX.</div>';
      return;
    }
    for (const t of state.tracks) {
      const shown = (state.selectedTrackId === t.id);
      const el = document.createElement('div');
      el.className = 'item track-item' + (shown ? ' active' : '');
      const date = (t.finished_at || t.started_at || '').replace('T',' ').slice(0,16);
      const dur = formatDuration(t.duration_sec || 0);
      const avgKmh = Number(t.avg_speed_kmh) > 0 ? Number(t.avg_speed_kmh) : (Number(t.duration_sec) > 0 ? (Number(t.distance_km) / (Number(t.duration_sec) / 3600)) : 0);
      el.innerHTML = `
        <div class="track-thumb">${trackRouteThumb(t.id)}</div>
        <div class="body track-item-body">
          <div class="track-item-title-row">
            <div class="title">${esc(t.name || 'ТРЕК')}${t.is_imported ? ' <span class="badge">GPX</span>' : ''}</div>
          </div>
          <div class="sub track-item-date">${esc(date)}${t.elevation_gain_m ? ' • НАБОР ' + Math.round(t.elevation_gain_m) + ' М' : ''}</div>
          <div class="track-item-metrics">
            <span class="track-metric"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 16c4-8 10-9 16-4"/><circle cx="6" cy="17" r="2"/><circle cx="18" cy="12" r="2"/></svg>${fmtNum(t.distance_km, 1)} КМ</span>
            <span class="track-metric"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="13" r="7"/><path d="M12 9v4l3 2M9 3h6"/></svg>${esc(dur)}</span>
            <span class="track-metric"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 14 4 6h16l-8 8Z"/><circle cx="12" cy="17" r="2"/></svg>СР. ${fmtNum(avgKmh, 1)} КМ/Ч</span>
            ${t.max_speed_kmh ? `<span class="track-metric muted-metric">МАКС ${fmtNum(t.max_speed_kmh,0)}</span>` : ''}
          </div>
        </div>
        <div class="track-item-actions">
          <button class="track-action-btn ${shown ? 'active' : ''}" data-tact="show" data-id="${t.id}" aria-label="${shown ? 'Скрыть трек' : 'Показать трек'}" title="${shown ? 'Скрыть с карты' : 'Показать на карте'}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/></svg>
            <span>${shown ? 'СКРЫТЬ' : 'ПОКАЗАТЬ'}</span>
          </button>
          <button class="track-action-btn" data-tact="gpx" data-id="${t.id}" aria-label="Экспорт в GPX" title="Экспорт в GPX">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 3v12M8 11l4 4 4-4M5 19h14"/></svg>
            <span>GPX</span>
          </button>
          <button class="track-action-btn" data-tact="guide" data-id="${t.id}" aria-label="Вести по треку" title="Вести по треку (навигация)">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><polygon points="3 11 22 2 13 21 11 13 3 11"/></svg>
            <span>ВЕСТИ ПО ТРЕКУ</span>
          </button>
          <button class="track-action-btn danger" data-tact="deltrack" data-id="${t.id}" aria-label="Удалить трек" title="Удалить трек">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M6 7h12M9 7V5h6v2M8 7l1 12h6l1-12"/></svg>
            <span>УДАЛИТЬ</span>
          </button>
        </div>`;
      list.appendChild(el);
    }
    qa('[data-tact="show"]', list).forEach(b => b.onclick = () => {
      const id = Number(b.dataset.id);
      if (state.selectedTrackId === id) hideTrackFromMap();
      else showTrackOnMap(id);
    });
    qa('[data-tact="gpx"]', list).forEach(b => b.onclick = () => {
      const res = JSON.parse(bridge.exportGpx(Number(b.dataset.id)) || '{}');
      if (!res.ok) alert(res.error || 'Не удалось экспортировать GPX');
    });
    qa('[data-tact="guide"]', list).forEach(b => b.onclick = () => {
      try { startTrackNavigation(Number(b.dataset.id)); } catch (e) { alert('Не удалось начать ведение: ' + e); }
    });
    qa('[data-tact="deltrack"]', list).forEach(b => b.onclick = () => {
      const id = Number(b.dataset.id);
      if (!confirm('Удалить этот трек?')) return;
      let res = {};
      try { res = JSON.parse(bridge.deleteTrack(id) || '{}'); } catch (e) { res = {ok:false,error:String(e)}; }
      if (!res.ok) { alert(res.error || 'Не удалось удалить трек'); return; }
      if (state.selectedTrackId === id) {
        hideTrackFromMap();
      }
      if (state.trackThumbCache) delete state.trackThumbCache[id];
      loadTracks();
      showToastSafe('Трек удалён');
    });
  }

  function formatDuration(sec) {
    sec = Math.max(0, Number(sec || 0));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
  }

  function updateShownTrackBadge(track) {
    const badge = $('shownTrackBadge');
    if (!badge) return;
    if (!track) { badge.style.display = 'none'; badge.innerHTML = ''; return; }
    const prefix = track.is_imported ? 'GPX' : 'ТРЕК';
    badge.innerHTML = '<span class="badge-dot"></span><span>' + prefix + ': ' + fmtNum(track.distance_km, 1) + ' КМ</span>';
    badge.style.display = 'inline-flex';
    badge.style.alignItems = 'center';
    badge.style.gap = '6px';
  }

  function hideTrackFromMap() {
    updateShownTrackBadge(null);
    state.selectedTrackId = null;
    setTrackLineLatLngs([]);
    try {
      if (state.trackMap && state.trackMapReady) {
        const src = state.trackMap.getSource('track-line');
        if (src) src.setData({ type:'FeatureCollection', features: [] });
      }
    } catch {}
    // keep empty line for next setData(LineString) calls
    try { if (state.trackMap && state.trackMapReady) { const src = state.trackMap.getSource('track-line'); if (src) src.setData(emptyLine()); } } catch {}
    renderTracksList();
  }

  function showTrackOnMap(id, silent) {
    initTrackMap();
    if (!state.trackMap) return;
    state.selectedTrackId = id;
    try { updateShownTrackBadge((state.tracks || []).find(t => Number(t.id) === Number(id))); } catch {}
    let pts = [];
    try { pts = JSON.parse(bridge.getTrackPoints(id) || '[]'); } catch {}
    const latlngs = pts.map(p => [Number(p.lat), Number(p.lon)]).filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]));
    setTrackLineLatLngs(latlngs);
    if (latlngs.length) {
      const disp = latlngs.map(p => dispLatLngToCoord(p));
      const lons = disp.map(p=>p[0]), lats = disp.map(p=>p[1]);
      const bounds = [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]];
      try {
        if (state.trackMapReady) state.trackMap.fitBounds(bounds, { padding: 28, maxZoom: 15 });
        else state.trackMap.once('load', ()=>{ try{ state.trackMap.fitBounds(bounds,{padding:28,maxZoom:15}); }catch{} });
      } catch {}
    } else if (!silent) {
      alert('В этом треке нет точек.');
    }
    renderTracksList();
  }


  function getLocalElapsedSec() {
    if (state.recState === 'idle' || !state.localStartMs) return 0;
    const now = Date.now();
    const pausedExtra = (state.recState === 'paused' && state.localPauseStartMs) ? Math.max(0, now - state.localPauseStartMs) : 0;
    return Math.max(0, Math.floor((now - state.localStartMs - (state.localPausedAccumMs || 0) - pausedExtra) / 1000));
  }

  function syncLocalTimerFromState(st) {
    if (!st) return;
    if (st.recording && st.startedMs) {
      state.localStartMs = Number(st.startedMs) || state.localStartMs || Date.now();
      state.localPausedAccumMs = Number(st.pausedAccumMs || 0);
      state.localPauseStartMs = st.paused ? Number(st.pausedMs || Date.now()) : 0;
      state.recState = st.paused ? 'paused' : 'recording';
    } else if (!st.recording) {
      if (state.recState !== 'idle' && !state._startPending) {
        state.recState = 'idle';
        state.localStartMs = 0; state.localPausedAccumMs = 0; state.localPauseStartMs = 0;
      }
    }
  }

  function ensureUserMarker(lon, lat) {
    initTrackMap();
    if (!state.trackMap) return null;
    lon = Number(lon); lat = Number(lat);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
    state._lastMarkerLonLat = [lon,lat];
    const d = dispCoord(lon, lat);
    if (!state.trackMeMarker) {
      const el = document.createElement('div');
      el.className = 'track-marker-dot-wrap';
      el.innerHTML = '<div class="track-marker-dot"></div>';
      state.trackMeMarker = new maplibregl.Marker({ element: el, anchor:'center' }).setLngLat(d).addTo(state.trackMap);
    } else {
      try { state.trackMeMarker.setLngLat(d); } catch {}
    }
    return state.trackMeMarker;
  }

  function updateUserMarkerOnMap() {
    const st = state.trackState || {};
    if (st.lastLat && st.lastLon) ensureUserMarker(Number(st.lastLon), Number(st.lastLat));
  }

  function applyTrackUiState(st, opts) {
    st = st || {};
    state.trackState = st;
    if (!opts || !opts.localOnly) syncLocalTimerFromState(st);
    try { if (st.lastLat && st.lastLon) updateNavForPos(Number(st.lastLat), Number(st.lastLon)); } catch {}

    const recording = state.recState === 'recording' || state.recState === 'paused';
    const paused = state.recState === 'paused';
    const dist = Number(st.distanceKm != null ? st.distanceKm : (state.lastTrackDistKm || 0));
    state.lastTrackDistKm = dist;
    const elapsed = getLocalElapsedSec() || Math.max(0, Number(st.durationSec || 0));
    const curSpeed = Number(st.currentSpeedKmh || 0);

    const d = $('rideDistance'); if (d) d.textContent = fmtNum(dist, 1);
    const t = $('rideTime'); if (t) t.textContent = formatDuration(elapsed);
    const sp = $('rideSpeed'); if (sp) sp.textContent = fmtNum(curSpeed || st.speedKmh || 0, 0);

    // Плавающий HUD (v1.2.0): спидометр-кольцо, высота+таймер, дистанция (до конца / пройдено).
    const spd = Number(curSpeed || st.speedKmh || 0);
    const ns=$('navSpeed'); if(ns) ns.textContent = fmtNum(spd, 0);
    try { setSpeedoArc(spd); } catch {}
    const elev = Number(st.elevationGainM != null ? st.elevationGainM : (state.lastElevationGainM || 0));
    state.lastElevationGainM = Number.isFinite(elev) ? elev : 0;
    const ne=$('navElevation'); if(ne) ne.textContent = String(Math.max(0, Math.round(state.lastElevationGainM)));
    const nht=$('navHeaderTime'); if(nht) nht.textContent = formatDuration(elapsed);
    const ntw=$('navTimerWrap'); if(ntw) ntw.style.display = recording ? '' : 'none';
    let distVal = dist, distCap = 'пройдено';
    if (state.route && state.route.active) {
      distVal = Math.max(0, ((state.route.totalM || 0) - (state.route.progressM || 0)) / 1000);
      distCap = 'до конца';
    } else if (state.trackNav && state.trackNav.active) {
      const tn = state.trackNav;
      distVal = Math.max(0, (tn.remainingM != null ? tn.remainingM : Math.max(0, (tn.totalM || 0) - (tn.progressM || 0))) / 1000);
      distCap = tn.phase === 'follow' ? 'до финиша' : 'до старта';
    }
    const nd=$('navDistance'); if(nd) nd.textContent = fmtNum(distVal, 1);
    const ndl=$('navDistLabel'); if(ndl) ndl.textContent = distCap;

    const panel = $('trackControlPanel');
    if (panel) {
      panel.classList.toggle('recording', recording && !paused);
      panel.classList.toggle('paused', recording && paused);
    }

    const status = $('trackStatus');
    const statusText = $('trackStatusText');
    const statusMsg = st.serviceError ? ('ОШИБКА GPS: ' + st.serviceError)
      : (recording && paused ? ('ЗАПИСЬ НА ПАУЗЕ • ' + fmtNum(dist, 1) + ' КМ')
      : (recording ? ('ИДЁТ ЗАПИСЬ ТРЕКА • ' + fmtNum(dist, 1) + ' КМ') : 'ГОТОВ К ЗАПИСИ'));
    if (status) {
      status.classList.toggle('track-status-recording', recording && !paused && !st.serviceError);
      status.classList.toggle('track-status-paused', recording && paused && !st.serviceError);
      status.classList.toggle('track-status-idle', (!recording) || !!st.serviceError);
    }
    if (statusText) statusText.textContent = statusMsg;
    const navHead = $('navHeader');
    if (navHead) {
      navHead.classList.toggle('recording', recording && !paused);
      navHead.classList.toggle('paused', recording && paused);
    }
    const hst = $('navHeaderStatusText');
    if (hst) hst.textContent = recording ? (paused ? '❚❚ ПАУЗА' : 'ЗАПИСЬ ТРЕКА') : 'НАВИГАТОР';

    const startBtn = $('btnTrackStart'), pauseBtn = $('btnTrackPause'), resumeBtn = $('btnTrackResume'), stopBtn = $('btnTrackStop');
    if (startBtn) startBtn.style.display = (!recording) ? '' : 'none';
    if (pauseBtn) pauseBtn.style.display = (recording && !paused) ? '' : 'none';
    if (resumeBtn) resumeBtn.style.display = (recording && paused) ? '' : 'none';
    if (stopBtn) stopBtn.style.display = (recording) ? '' : 'none';

    // HUD buttons mirror
    const nsb=$('navBtnStart'), npb=$('navBtnPause'), nrb=$('navBtnResume'), nstb=$('navBtnStop');
    if (nsb) nsb.style.display = (!recording) ? '' : 'none';
    if (npb) npb.style.display = (recording && !paused) ? '' : 'none';
    if (nrb) nrb.style.display = (recording && paused) ? '' : 'none';
    if (nstb) nstb.style.display = (recording) ? '' : 'none';

    // live position marker / live line
    if (st.lastLat && st.lastLon && (st.lastLat!=='' && st.lastLon!=='')) {
      const lat = Number(st.lastLat), lon = Number(st.lastLon);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        ensureUserMarker(lon, lat);
        if (recording && !paused) appendLiveCoord(lat, lon);
        if (state.navMode && state.trackMap && state.trackMapReady) {
          const speedKmh = Number(st.currentSpeedKmh || st.speedKmh || 0);
          const moving = speedKmh > 4;
          state._navWasMoving = moving;
          // Auto-resume follow if user hasn't touched map for >6s and bike is moving
          if (!state.isAutoFollow && state.lastUserMapTouchMs && (Date.now() - state.lastUserMapTouchMs > 6000) && speedKmh > 5) {
            state.isAutoFollow = true;
            updateNavRecenterUi();
          }
          if (state.isAutoFollow) {
            try {
              const opts = { center:dispCoord(lon,lat), zoom: Math.max(state.trackMap.getZoom()||14, 14) };
              if (state.navBearingMode === 'course' && Number.isFinite(Number(state.currentBearing))) opts.bearing = Number(state.currentBearing);
              if (state.navBearingMode === 'course') opts.pitch = 40;
              else { opts.bearing = 0; /* keep north up unless course mode */ }
              state.trackMap.easeTo(Object.assign(opts,{duration:700, essential:true}));
            } catch {}
          }
        }
      }
    }
  }

  function refreshTrackState() {
    let st = {};
    try { st = JSON.parse(bridge.getTrackState() || '{}'); } catch {}
    // v0.6.1: adopt an unfinished track left in SQLite (e.g. trackId=3 after a restart).
    // SharedPreferences normally cover this, but the DB is the source of truth for
    // "there is a track that was never finished".
    if (!st.recording || !st.trackId) {
      try {
        const all = JSON.parse(bridge.getTracks(0) || '[]');
        const active = all.find(t => !t.finished_at && Number(t.id) > 0);
        if (active) {
          const startedMs = st.startedMs || Date.parse(active.started_at) || Date.now();
          st = Object.assign({}, st, {
            recording: true,
            paused: !!st.paused,
            trackId: Number(active.id),
            startedMs: startedMs,
            distanceKm: Number(st.distanceKm || active.distance_km || 0),
            durationSec: Number(st.durationSec || active.duration_sec || 0),
            serviceError: ''
          });
        }
      } catch {}
    }
    // If service is recording and we don't have live coords (e.g. after app restart), load them.
    if (st && st.recording && st.trackId && (!state.liveCoords || state.liveCoords.length === 0)) {
      try {
        const pts = JSON.parse(bridge.getTrackPoints(Number(st.trackId)) || '[]');
        const coords = pts.map(p=>[Number(p.lon),Number(p.lat)]).filter(p=>Number.isFinite(p[0])&&Number.isFinite(p[1]));
        if (coords.length) setLiveLineCoords(coords);
      } catch {}
    }
    // When idle after stop, clear live line for next run? keep last until next start.
    applyTrackUiState(st);
  }

  function tickTrackTimer() {
    if (state.activeScreen !== 'tracks') return;
    if (state.recState !== 'recording') return; // paused/idle: keep frozen
    const txt = formatDuration(getLocalElapsedSec());
    const t = $('rideTime'); if (t) t.textContent = txt;
    const nt = $('navHeaderTime'); if (nt) nt.textContent = txt;
  }

  window.onTrackPermissions = function() { refreshTrackState(); };

  // v0.5.4: instant fly-to for an already-known position.
  // v0.4.9-style: single entry point for #btnLocateMe and #btnNavRecenter.
  function centerOnUserNow() {
    state.isAutoFollow = true;
    state.lastUserMapTouchMs = 0;
    try { updateNavRecenterUi(); } catch {}
    initTrackMap();

    // If we already know coordinates - center immediately, then request a fresh fix.
    let lat = NaN, lon = NaN;
    const last = state._lastMarkerLonLat;
    if (last && Number.isFinite(Number(last[0])) && Number.isFinite(Number(last[1]))) {
      lon = Number(last[0]); lat = Number(last[1]);
    } else {
      const st = state.trackState || {};
      const a = Number(st.lastLat), b = Number(st.lastLon);
      if (Number.isFinite(a) && Number.isFinite(b) && !(a === 0 && b === 0)) { lat = a; lon = b; }
    }
    if (Number.isFinite(lat) && Number.isFinite(lon) && !(Math.abs(lat) < 1e-7 && Math.abs(lon) < 1e-7)) {
      try {
        ensureUserMarker(lon, lat);
        if (state.trackMap) {
          const c = dispCoord(lon, lat);
          const opts = { center: c, zoom: Math.max(state.trackMap.getZoom() || 5, 15), duration: 600 };
          if (state.trackMapReady) state.trackMap.easeTo(opts);
          else state.trackMap.once('load', () => { try { state.trackMap.easeTo(opts); } catch {} });
        }
      } catch (e) {}
    }

    try { bridge.getCurrentLocation(); } catch (e) { console.warn('EnduroLog: getCurrentLocation failed', e); }
  }
  function locateAndCenterUser() { return centerOnUserNow(); }

  // Silent location request (no toasts). Used on tab open / nav mode bootstrap.
  function requestNativeLocationSilent() {
    try { if (bridge && bridge.getCurrentLocation) bridge.getCurrentLocation(); } catch (e) {}
  }

  // Native callback. IMPORTANT: lat = latitude, lon = longitude.
  window.updateUserLocation = function(lat, lon, accuracy) {
    initTrackMap();
    lat = Number(lat); lon = Number(lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    ensureUserMarker(lon, lat);
    state._lastMarkerLonLat = [lon, lat];
    state.userAccuracy = accuracy;
    state.isAutoFollow = true;
    try { updateNavForPos(lat, lon); } catch {}
    if (state.trackMap) {
      const c = dispCoord(lon, lat);
      const opts = { center: c, zoom: Math.max(state.trackMap.getZoom() || 5, 15), duration: 600 };
      try {
        if (state.trackMapReady) state.trackMap.easeTo(opts);
        else state.trackMap.once('load', () => { try { state.trackMap.easeTo(opts); } catch {} });
      } catch {}
    }
  };

  window.onLocationError = function(msg) {
    if (msg) showToastSafe('Геолокация: ' + msg);
  };

  window.onTrackStartPermissionResult = function(ok, error) {
    state._startPending = false;
    if (!ok) {
      state.recState = 'idle'; state.localStartMs = 0; state.localPausedAccumMs = 0; state.localPauseStartMs = 0;
      if (error) showToastSafe(error);
      applyTrackUiState(state.trackState || {}, { localOnly:true });
    } else {
      // service started by native side; reset live line
      state.liveCoords = [];
      setLiveLineCoords([]);
      setTimeout(refreshTrackState, 400);
    }
  };

  window.onTrackPermissionError = function(msg) { if (msg) showToastSafe(msg); };

  window.onGpxImported = function(resStr) {
    let res = {};
    try { res = JSON.parse(resStr || '{}'); } catch {}
    if (!res.ok) { alert('Ошибка импорта GPX: ' + (res.error || '')); return; }
    loadTracks();
    showToastSafe('GPX импортирован: ' + (res.points || 0) + ' точек');
    if (res.id) setTimeout(() => showTrackOnMap(Number(res.id)), 100);
  };

  function getOfflineRegionsSafe() {
    try { const r = JSON.parse(bridge.getOfflineRegions() || '{}'); return r.ok ? (r.regions || []) : []; } catch { return []; }
  }

  function renderOfflineRegionsList() {
    const box = $('offlineRegionsList');
    if (!box) return;
    const regions = getOfflineRegionsSafe();
    if (!regions.length) {
      box.innerHTML = '<div class="muted" style="padding:8px 0">Скачанных областей пока нет.</div>';
      return;
    }
    box.innerHTML = regions.map(r => {
      const date = String(r.created_at || '').slice(0,16);
      return `
      <div class="offline-region-card">
        <div class="offline-region-head">
          <div class="offline-region-title">${esc(r.name || 'Область')}</div>
          <div class="offline-region-sub">${esc(layerLabelById(r.layer_id))} • z${r.min_zoom}-${r.max_zoom} • ${Number(r.tiles_count||0)} тайлов • ${fmtNum(r.size_mb||0,1)} МБ</div>
          <div class="offline-region-sub">${esc(date)}</div>
        </div>
        <div class="offline-region-actions">
          <button class="small-btn" data-ract="show" data-id="${r.id}">НА КАРТУ</button>
          <button class="small-btn danger" data-ract="del" data-id="${r.id}">УДАЛИТЬ</button>
        </div>
      </div>`;
    }).join('');

    box.querySelectorAll('[data-ract="show"]').forEach(btn => btn.onclick = () => {
      const id = Number(btn.dataset.id);
      const r = regions.find(x => Number(x.id) === id);
      if (r) showOfflineRegionOnMap(r);
    });
    box.querySelectorAll('[data-ract="del"]').forEach(btn => btn.onclick = () => {
      const id = Number(btn.dataset.id);
      if (!confirm('Удалить запись об области и её тайлы из кэша?')) return;
      try { bridge.deleteOfflineRegion(id); } catch {}
      renderOfflineRegionsList();
      refreshOfflineCacheStats();
    });
  }

  function layerLabelById(id) {
    const m = {enduroVector:'Enduro Вектор', cyclosm:'Топо (CyclOSM)', esriTopo:'ESRI Топо', opentopo:'Рельеф (Topo)', topo:'Рельеф (Topo)', osm:'OSM (Схема)', esriSat:'ESRI Спутник', esri:'ESRI Спутник', googleSat:'Google Спутник', google_sat:'Google Спутник', yandex:'Я.Схема', yandex_map:'Я.Схема', yandexSat:'Я.Спутник', yandex_sat:'Я.Спутник', all:'Все слои'};
    return m[id] || 'Карта';
  }

  function refreshOfflineCacheStats() {
    try {
      const info = JSON.parse(bridge.getOfflineTilesInfo() || '{}');
      const mb = $('offlineTilesMb'); const cnt = $('offlineTilesCount');
      if (mb) mb.textContent = fmtNum(info.mb || 0, 1) + ' МБ';
      if (cnt) cnt.textContent = String(Number(info.files || 0));
    } catch {}
  }

  function showOfflineRegionOnMap(r) {
    closeModal();
    showScreen('tracks');
    initTrackMap();
    const layerId = r.layer_id;
    // switch base layer if specific
    if (layerId && layerId !== 'all') {
      const want = (layerId === 'esri') ? 'esriSat' : (layerId === 'yandex_sat' ? 'yandexSat' : (layerId === 'yandex_map' ? 'yandex' : ((layerId === 'opentopo' || layerId === 'topo') ? 'cyclosm' : layerId)));
      setBaseLayer(want);
    }
    // draw dashed bbox
    if (state.trackMap) {
      const bounds = [[Number(r.min_lon), Number(r.min_lat)], [Number(r.max_lon), Number(r.max_lat)]];
      const dispBounds = [[Number(r.min_lon), dispLat(Number(r.min_lat))], [Number(r.max_lon), dispLat(Number(r.max_lat))]];
      const rect = {
        type:'FeatureCollection',
        features:[{type:'Feature', properties:{}, geometry:{type:'Polygon', coordinates:[[
          [dispBounds[0][0], dispBounds[0][1]],
          [dispBounds[1][0], dispBounds[0][1]],
          [dispBounds[1][0], dispBounds[1][1]],
          [dispBounds[0][0], dispBounds[1][1]],
          [dispBounds[0][0], dispBounds[0][1]]
        ]]}}]
      };
      const addRect = () => {
        try {
          if (!state.trackMap.getSource('offline-region-box')) {
            state.trackMap.addSource('offline-region-box', { type:'geojson', data: rect });
            state.trackMap.addLayer({ id:'offline-region-box-line', type:'line', source:'offline-region-box', paint:{'line-color':'#E85D04','line-width':2,'line-dasharray':[2,2],'line-opacity':0.95} });
          } else {
            state.trackMap.getSource('offline-region-box').setData(rect);
          }
          state.trackMap.fitBounds(dispBounds, { padding: 28, maxZoom: Math.max(12, Number(r.max_zoom||14)) });
        } catch(e) { console.warn(e); }
      };
      if (state.trackMapReady) addRect(); else state.trackMap.once('load', addRect);
    }
  }

  function setBaseLayer(id) {
    // Единая точка входа — делегируем контроллеру, который умеет переключать растр <-> вектор.
    const ctrl = state._baseLayerControl;
    if (ctrl && ctrl.setBase) { try { ctrl.setBase(id); return; } catch {} }
    state.activeBaseLayer = id;
    if (!state.trackMap) return;
    if (id === 'enduroVector') {
      state._styleKind = 'vector';
      try { applyVectorStyle(state.trackMap, state.mapVisualStyle || 'garmin'); } catch {}
    } else {
      if (state._styleKind !== 'raster') { state._styleKind = 'raster'; try { state.trackMap.setStyle(buildRasterStyle()); } catch {} }
      else { RASTER_IDS.forEach(layerId => { try { if (state.trackMap.getLayer(layerId)) state.trackMap.setLayoutProperty(layerId, 'visibility', layerId === id ? 'visible' : 'none'); } catch {} }); }
    }
    rerenderMapOverlaysForBase();
  }

  function openOfflineMapsModal() {
    let info = { ok:false, files:0, mb:0, bytes:0 };
    try { info = JSON.parse(bridge.getOfflineTilesInfo() || '{}'); } catch {}
    const active = state.activeBaseLayer || 'cyclosm';
    openModal('ОФЛАЙН-КАРТЫ', `
      <div class="offline-map-stats">
        <div class="offline-map-stat"><span>РАЗМЕР КЭША</span><strong id="offlineTilesMb">${fmtNum(info.mb || 0, 1)} МБ</strong></div>
        <div class="offline-map-stat"><span>ТАЙЛОВ НА УСТРОЙСТВЕ</span><strong id="offlineTilesCount">${Number(info.files || 0)}</strong></div>
      </div>
      <div class="muted" style="margin-bottom:10px">Скачивается активный слой карты (<b>${esc(layerLabelById(active))}</b>) для текущей области экрана. Зум ограничен до 14 для скорости и стабильности.</div>
      <div class="actions-col">
        <button class="btn btn-primary btn-block" id="btnDownloadArea">СКАЧАТЬ ТЕКУЩУЮ ОБЛАСТЬ (z11–14)</button>
        <button class="btn btn-danger-ghost btn-block" id="btnClearTiles">ОЧИСТИТЬ ВЕСЬ КЭШ КАРТ</button>
      </div>
      <div class="progress-wrap" id="tileProgressWrap">
        <div class="progress-text" id="tileProgressText">Подготовка...</div>
        <div class="progress-bar"><div class="progress-fill" id="tileProgressFill"></div></div>
      </div>
      <div class="status" id="offlineMapsStatus"></div>
      <div class="section-title" style="margin-top:14px">СКАЧАННЫЕ ОБЛАСТИ</div>
      <div id="offlineRegionsList" class="offline-regions-list"></div>
    `, [
      { label:'ЗАКРЫТЬ', class:'btn btn-ghost', onClick: closeModal }
    ]);

    renderOfflineRegionsList();

    const status = $('offlineMapsStatus');
    const dl = $('btnDownloadArea');
    const clear = $('btnClearTiles');
    if (clear) clear.onclick = () => {
      if (!confirm('Удалить все сохранённые офлайн-карты?')) return;
      const r = JSON.parse(bridge.clearOfflineTiles() || '{}');
      if (!r.ok) { if (status) status.textContent = 'Ошибка: ' + (r.error || ''); return; }
      refreshOfflineCacheStats();
      if (status) status.textContent = 'Кэш карт очищен.';
    };
    if (dl) dl.onclick = () => {
      initTrackMap();
      if (!state.trackMap) { if (status) status.textContent = 'Карта не инициализирована.'; return; }
      if (state.tileDownload && state.tileDownload.active) { if (status) status.textContent = 'Загрузка уже выполняется...'; return; }
      let b;
      try { b = state.trackMap.getBounds(); } catch (e) { if (status) status.textContent = 'Не удалось получить границы карты.'; return; }
      const activeLayer = state.activeBaseLayer || 'cyclosm';
      const payload = {
        south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast(),
        minZ: 11, maxZ: 14,
        activeLayer: activeLayer,
        osm: activeLayer === 'osm',
        cyclosm: activeLayer === 'cyclosm',
        esriTopo: activeLayer === 'esriTopo',
        esri: activeLayer === 'esriSat',
        googleSat: activeLayer === 'googleSat',
        yandex: activeLayer === 'yandex',
        yandexSat: activeLayer === 'yandexSat'
      };
      const res = JSON.parse(bridge.downloadOfflineTiles(JSON.stringify(payload)) || '{}');
      if (!res.ok) { if (status) status.textContent = 'Ошибка: ' + (res.error || ''); return; }
      state.tileDownload.active = true;
      const wrap = $('tileProgressWrap'); if (wrap) wrap.classList.add('active');
      if (status) status.textContent = 'Загрузка тайлов запущена (6 потоков)...';
      updateTileProgressUi(0, 0, 0, 0, false, '');
    };
  }

  function updateTileProgressUi(done, total, saved, failed, finished, error) {
    const wrap = $('tileProgressWrap');
    const text = $('tileProgressText');
    const fill = $('tileProgressFill');
    if (wrap) wrap.classList.add('active');
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
    if (fill) fill.style.width = pct + '%';
    if (text) text.textContent = (finished ? 'Готово: ' : 'Загружено ') + done + ' из ' + total + ' тайлов... (сохранено: ' + saved + ', ошибок: ' + failed + ')';
    const status = $('offlineMapsStatus');
    if (finished && status) {
      status.textContent = error ? ('Ошибка: ' + error) : ('Офлайн-область сохранена. Тайлы: ' + saved + (failed ? (', ошибок: ' + failed) : ''));
      try {
        const info = JSON.parse(bridge.getOfflineTilesInfo() || '{}');
        const mb = $('offlineTilesMb'); const cnt = $('offlineTilesCount');
        if (mb) mb.textContent = fmtNum(info.mb || 0, 1) + ' МБ';
        if (cnt) cnt.textContent = String(Number(info.files || 0));
      } catch {}
    }
  }

  window.onTileDownloadProgress = function(done, total, saved, failed, finished, error) {
    state.tileDownload = { active: !finished, done, total, saved, failed };
    updateTileProgressUi(done, total, saved, failed, finished, error || '');
  };

  // keep recenter button visibility synced
  setInterval(()=>{ try { if (state.navMode) updateNavRecenterUi(); } catch{} }, 1000);

  function updateNavRecenterUi() {
    const b = $('btnNavRecenter');
    if (!b) return;
    b.classList.toggle('hidden', !state.navMode);
    b.classList.toggle('follow-off', state.navMode && !state.isAutoFollow);
    b.classList.toggle('follow-on', state.navMode && !!state.isAutoFollow);
  }

  // v0.6.1 crash fix: keep the orientation button icon/class in sync with the active mode.
  function updateNavOrientUi() {
    const btn = $('btnNavOrient');
    if (!btn) return;
    const courseUp = !!state.navCourseUp || state.navBearingMode === 'course';
    state.navCourseUp = courseUp;
    state.navBearingMode = courseUp ? 'course' : 'north';
    btn.classList.toggle('mode-course', courseUp);
    btn.classList.toggle('active', courseUp);
    const northIcon = $('navOrientIconNorth');
    const courseIcon = $('navOrientIconCourse');
    if (northIcon) northIcon.style.display = courseUp ? 'none' : '';
    if (courseIcon) courseIcon.style.display = courseUp ? '' : 'none';
    try {
      btn.setAttribute('aria-pressed', courseUp ? 'true' : 'false');
      btn.setAttribute('aria-label', courseUp ? 'Ориентация карты: по курсу' : 'Ориентация карты: север вверх');
      btn.title = courseUp ? 'ПО КУРСУ' : 'СЕВЕР ВВЕРХ';
    } catch {}
    const label = $('navOrientLabel');
    if (label) label.textContent = courseUp ? 'ПО КУРСУ' : 'СЕВЕР ВВЕРХ';
  }

  function markNavHudManualExpand() {
    state.navHudManualExpanded = true;
    state.manualHudExpandUntil = Date.now() + 8000;
  }
  function markNavHudInteraction() {
    if (state.navMode && state.navHudManualExpanded && !state.navHudMinimized) {
      state.manualHudExpandUntil = Date.now() + 8000;
    }
  }

  function attachNavHudDrag() {
    const hud = $('navHud');
    if (!hud || hud._dragBound) return;
    hud._dragBound = true;

    let dragging = false;
    let startY = 0;
    let dy = 0;
    let startMinimized = true;

    const shouldSkipDrag = (target) => {
      if (!target || !target.closest) return false;
      return !!target.closest('button, input, select, textarea, a, label');
    };

    const expandedEl = () => hud.querySelector('.nav-hud-expanded');
    const applyDragPreview = () => {
      const ex = expandedEl();
      if (!ex) return;
      // v0.7.9: never translate the whole HUD (keeps bottom glued to screen edge).
      hud.style.transform = '';
      const travel = 120;
      if (startMinimized) {
        const pullUp = Math.max(0, Math.min(travel, -dy));
        const p = pullUp / travel;
        if (p > 0) {
          hud.classList.remove('hud-minimized');
          hud.classList.add('hud-expanded');
        } else {
          hud.classList.add('hud-minimized');
          hud.classList.remove('hud-expanded');
        }
        ex.style.maxHeight = (p * 140) + 'px';
        ex.style.opacity = String(p);
        ex.style.transform = 'translateY(' + ((1 - p) * 10) + 'px)';
        ex.style.marginTop = p > 0 ? '2px' : '0';
      } else {
        const pullDown = Math.max(0, Math.min(travel, dy));
        const p = 1 - (pullDown / travel);
        ex.style.maxHeight = (p * 140) + 'px';
        ex.style.opacity = String(p);
        ex.style.transform = 'translateY(' + ((1 - p) * 10) + 'px)';
        ex.style.marginTop = p > 0.05 ? '2px' : '0';
      }
    };
    const clearDragPreview = () => {
      const ex = expandedEl();
      if (ex) { ex.style.maxHeight=''; ex.style.opacity=''; ex.style.transform=''; ex.style.marginTop=''; }
      hud.style.transform = '';
    };

    const onStart = (e) => {
      if (!state.navMode) return;
      if (!e.touches || e.touches.length !== 1) return;
      if (shouldSkipDrag(e.target)) {
        markNavHudInteraction();
        return;
      }
      const inHandle = !!(e.target && e.target.closest && e.target.closest('#btnNavHudToggle'));
      const inCompact = !!(e.target && e.target.closest && e.target.closest('#navHudCompact'));
      const inHud = !!(e.target && e.target.closest && e.target.closest('#navHud'));
      if (!inHud) return;
      if (!inHandle && !inCompact) {
        const rect = hud.getBoundingClientRect();
        const touchY = e.touches[0].clientY;
        if (touchY - rect.top > 140) {
          markNavHudInteraction();
          return;
        }
      }
      dragging = true;
      dy = 0;
      startY = e.touches[0].clientY;
      startMinimized = !!state.navHudMinimized;
      hud.classList.add('dragging');
      hud.style.transition = 'none';
      const ex = expandedEl(); if (ex) ex.style.transition = 'none';
      markNavHudInteraction();
    };

    const onMove = (e) => {
      if (!dragging) return;
      if (!e.touches || !e.touches.length) return;
      dy = e.touches[0].clientY - startY;
      applyDragPreview();
      try { e.preventDefault(); } catch(_){}
    };

    const finish = () => {
      if (!dragging) return;
      dragging = false;
      hud.classList.remove('dragging');
      hud.style.transition = '';
      const ex = expandedEl(); if (ex) ex.style.transition = '';
      clearDragPreview();
      const threshold = 24;
      if (startMinimized) {
        if (dy < -threshold) {
          markNavHudManualExpand();
          setNavHudMinimized(false, { force:true });
        } else {
          setNavHudMinimized(true, { force:true });
        }
      } else {
        if (dy > threshold) {
          state.navHudManualExpanded = false;
          state.manualHudExpandUntil = 0;
          setNavHudMinimized(true, { force:true });
        } else {
          markNavHudManualExpand();
          setNavHudMinimized(false, { force:true });
        }
      }
      dy = 0;
    };

    hud.addEventListener('touchstart', onStart, { passive: true, capture: true });
    hud.addEventListener('touchmove', onMove, { passive: false, capture: true });
    hud.addEventListener('touchend', finish, { passive: true, capture: true });
    hud.addEventListener('touchcancel', finish, { passive: true, capture: true });
  }

  function setNavHudMinimized(min, opts) {
    // v1.2.0: нижняя выдвижная шторка убрана — HUD всегда парящий. Функция оставлена как no-op
    // (места вызова безвредны) и лишь пересчитывает позицию кнопки сброса.
    state.navHudMinimized = false;
    try { const wrap = $('mapWrap'); if (wrap) wrap.classList.remove('hud-min'); } catch {}
    try { positionRouteReset(); } catch {}
  }

  function setNavMode(on) {
    state.navMode = !!on;
    // v0.8.5: hide the app's own tab bar and hero gear while the navigator is fullscreen.
    try { document.body.classList.toggle('nav-mode-active', state.navMode); } catch(e) {}
    const wrap = $('mapWrap');
    const panel = $('mapPanel');
    const hud = $('navHud');
    const orientBtn = $('btnNavOrient');
    if (wrap) wrap.classList.toggle('nav-active', state.navMode);
    // v0.5.4: hide the whole map header (locate/navigator buttons) in fullscreen mode.
    if (panel) panel.classList.toggle('nav-mode', state.navMode);
    if (hud) hud.classList.toggle('hidden', !state.navMode);
    if (orientBtn) orientBtn.classList.toggle('hidden', !state.navMode);
    const mw = $('navManeuver'); if (mw && !state.navMode) mw.classList.add('hidden');
    try { if (state.navMode) setTimeout(positionRouteReset, 80); } catch {}
    try { bridge.setKeepScreenOn(state.navMode); } catch {}
    try { bridge.setNavigatorModeActive(state.navMode); } catch {}
    if (state.navMode) {
      state.isAutoFollow = true;
      state.lastUserMapTouchMs = 0;
      state.manualHudExpandUntil = 0;
      state.navHudManualExpanded = false;
      state._navWasMoving = false;
      setNavHudMinimized(false, { force:true });
      clearTimeout(state._navAutoMinTimer);
      if (typeof updateNavOrientUi === 'function') {
        try { updateNavOrientUi(); } catch (e) { console.warn('updateNavOrientUi failed', e); }
      }
    } else {
      state.manualHudExpandUntil = 0;
      state.navHudManualExpanded = false;
    }
    updateNavRecenterUi();
    // v0.7.7: force MapLibre to repaint the canvas over the whole viewport both
    // when entering and when leaving fullscreen navigator mode.
    if (state.trackMap) {
      try { state.trackMap.resize(); } catch {}
      setTimeout(()=>{ try { state.trackMap.resize(); } catch {} }, 50);
    }
    if (state.navMode) {
      applyTrackUiState(state.trackState || {}, {localOnly:true});
      // center on user if known
      const st = state.trackState || {};
      if (st.lastLat && st.lastLon) {
        try {
          const ease = {center:dispCoord(Number(st.lastLon), Number(st.lastLat)), zoom:15, pitch: state.navBearingMode==='course'?40:0, duration:500};
          if (state.navBearingMode==='course' && Number.isFinite(Number(state.currentBearing))) ease.bearing = Number(state.currentBearing);
          else if (state.navBearingMode!=='course') ease.bearing = 0;
          state.trackMap.easeTo(ease);
        } catch {}
      } else {
        // Force a one-shot location fix to avoid "stuck until next 3s GPS tick"
        try { requestNativeLocationSilent(); } catch {}
      }
    }
  }
  window.exitNavigatorMode = function() { try { setNavMode(false); } catch(e){} };
  window.enterNavigatorMode = function() { try { setNavMode(true); } catch(e){} };

  window.openNavigatorFromNotification = function() {
    try {
      try { closeModal(); } catch(e) {}
      // close any visible generic overlays/modals
      try { document.querySelectorAll('.modal,.modal-backdrop,.overlay.show,.sheet.show').forEach(el=>{ el.classList.remove('show','open'); el.style.display='none'; }); } catch(e) {}
      try { showScreen('tracks'); } catch(e) { console.warn('showScreen(tracks) failed', e); }
      // force navigator mode even if map is still loading
      try { window.enterNavigatorMode(); } catch(e) { try { setNavMode(true); } catch(_){} }
      try { initTrackMap(); } catch(e) {}
      setTimeout(()=>{ try{ showScreen('tracks'); window.enterNavigatorMode(); if (state.trackMap) state.trackMap.resize(); } catch(e){} }, 120);
      setTimeout(()=>{ try{ window.enterNavigatorMode(); if (state.trackMap) state.trackMap.resize(); } catch(e){} }, 500);
    } catch(e) { console.warn(e); }
  };

  function toggleNavBearingMode() {
    state.navBearingMode = (state.navBearingMode === 'north') ? 'course' : 'north';
    state.navCourseUp = state.navBearingMode === 'course';
    if (typeof updateNavOrientUi === 'function') {
      try { updateNavOrientUi(); } catch (e) { console.warn('updateNavOrientUi failed', e); }
    }
    if (!state.trackMap) return;
    if (state.navBearingMode === 'north') {
      try { state.trackMap.easeTo({bearing:0, pitch:0, duration:400}); } catch {}
    } else {
      try { state.trackMap.easeTo({pitch:40, duration:400}); } catch {}
    }
  }

  function doStartTrack() {
    const moto = selectedMoto();
    if (!moto) { alert('Сначала добавьте мотоцикл.'); return; }
    // Optimistic UI
    state._startPending = true;
    state.recState = 'recording';
    state.localStartMs = Date.now();
    state.localPausedAccumMs = 0;
    state.localPauseStartMs = 0;
    state.lastTrackDistKm = 0;
    state.liveCoords = [];
    setLiveLineCoords([]);
    applyTrackUiState(Object.assign({}, state.trackState || {}, { distanceKm:0, speedKmh:0, currentSpeedKmh:0, serviceError:'' }), { localOnly:true });
    try {
      const res = JSON.parse(bridge.startTrackRecording(moto.id) || '{}');
      if (!res.ok) {
        state.recState = 'idle'; state._startPending = false;
        applyTrackUiState(state.trackState || {}, { localOnly:true });
        alert(res.error || 'Не удалось запустить запись');
      } else if (res.pending) {
        showToastSafe('Подтвердите разрешение на геолокацию...');
      } else {
        state._startPending = false;
        showToastSafe('Запись GPS запущена');
        setTimeout(refreshTrackState, 400);
      }
    } catch (e) {
      state.recState = 'idle'; state._startPending = false;
      applyTrackUiState(state.trackState || {}, { localOnly:true });
      alert('Не удалось запустить запись: ' + e);
    }
  }

  function doPauseTrack() {
    if (state.recState === 'recording') {
      state.recState = 'paused';
      state.localPauseStartMs = Date.now();
      applyTrackUiState(state.trackState || {}, { localOnly:true });
    }
    try {
      const r = JSON.parse(bridge.pauseTrackRecording() || '{}');
      if (!r.ok) { showToastSafe(r.error || 'Не удалось поставить на паузу'); refreshTrackState(); }
      else setTimeout(refreshTrackState, 300);
    } catch (e) { showToastSafe('Ошибка паузы: ' + e); refreshTrackState(); }
  }

  function doResumeTrack() {
    if (state.recState === 'paused') {
      const pausedFor = state.localPauseStartMs ? Math.max(0, Date.now() - state.localPauseStartMs) : 0;
      state.localPausedAccumMs = (state.localPausedAccumMs || 0) + pausedFor;
      state.localPauseStartMs = 0;
      state.recState = 'recording';
      applyTrackUiState(state.trackState || {}, { localOnly:true });
    }
    try {
      const r = JSON.parse(bridge.resumeTrackRecording() || '{}');
      if (!r.ok) { showToastSafe(r.error || 'Не удалось продолжить запись'); refreshTrackState(); }
      else setTimeout(refreshTrackState, 300);
    } catch (e) { showToastSafe('Ошибка продолжения: ' + e); refreshTrackState(); }
  }

  function getAutoAddTrackToMoto() {
    try {
      const v = localStorage.getItem('autoAddTrackToMoto');
      if (v === null) return true; // default on, one-tap disable
      return v === '1' || v === 'true';
    } catch { return true; }
  }
  function setAutoAddTrackToMoto(v) {
    try { localStorage.setItem('autoAddTrackToMoto', v ? '1' : '0'); } catch {}
  }
  function bindAutoAddTrackSetting() {
    const el = $('toggleAutoAddTrackToMoto');
    if (!el) return;
    el.checked = getAutoAddTrackToMoto();
    el.onchange = () => { setAutoAddTrackToMoto(!!el.checked); showToastSafe(el.checked ? 'Учёт поездок включён' : 'Учёт поездок выключен'); };
  }

  function defaultTrackName() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2,'0');
    return `Заезд ${pad(d.getDate())}.${pad(d.getMonth()+1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function openTrackFinishModal() {
    let st = state.trackState || {};
    try { st = JSON.parse(bridge.getTrackState() || '{}'); } catch {}
    state._trackFinishSnapshot = {
      trackId: Number(st.trackId || -1),
      elapsedSec: getLocalElapsedSec() || Number(st.durationSec || 0),
      distKm: Number(st.distanceKm || state.lastTrackDistKm || 0),
      startedAt: st.startedAt || ''
    };
    const nameEl = $('trackFinishName');
    if (nameEl) nameEl.value = defaultTrackName();
    const dEl = $('trackFinishDist'); if (dEl) dEl.textContent = fmtNum(state._trackFinishSnapshot.distKm, 2) + ' км';
    const tEl = $('trackFinishTime'); if (tEl) tEl.textContent = formatDuration(state._trackFinishSnapshot.elapsedSec);
    const warn = $('trackFinishDeleteWarn'); if (warn) warn.classList.add('hidden');
    state._trackDeleteArmed = false;
    const m = $('trackFinishModal'); if (m) m.classList.remove('hidden');
  }
  function closeTrackFinishModal() {
    const m = $('trackFinishModal'); if (m) m.classList.add('hidden');
    const warn = $('trackFinishDeleteWarn'); if (warn) warn.classList.add('hidden');
    state._trackDeleteArmed = false;
  }

  function doStopTrack() {
    // Pause recording and open finish dialog.
    let st = state.trackState || {};
    try { st = JSON.parse(bridge.getTrackState() || '{}'); } catch {}
    if (!st.recording && state.recState === 'idle') {
      showToastSafe('Нет активной записи трека');
      return;
    }
    // Pause first so points stop accumulating while user decides.
    if (state.recState === 'recording') {
      try { bridge.pauseTrackRecording(); } catch {}
      // optimistic local pause
      state.recState = 'paused';
      state.localPauseStartMs = Date.now();
      applyTrackUiState(Object.assign({}, st, { paused:true, recording:true }), { localOnly:true });
    }
    // Refresh state after pause so snapshot is accurate.
    setTimeout(() => { refreshTrackState(); openTrackFinishModal(); }, 180);
  }

  function resetTrackUiAfterFinalize(clearLine) {
    state.recState = 'idle';
    state.localStartMs = 0; state.localPausedAccumMs = 0; state.localPauseStartMs = 0; state._startPending = false;
    state.lastTrackDistKm = 0;
    if (clearLine) { state.liveCoords = []; setLiveLineCoords([]); }
    applyTrackUiState({ recording:false, paused:false, durationSec:0, distanceKm:0, currentSpeedKmh:0, speedKmh:0, trackId:-1 }, { localOnly:true });
    const d = $('rideDistance'); if (d) d.textContent = '0.0';
    const t = $('rideTime'); if (t) t.textContent = '00:00:00';
    const sp = $('rideSpeed'); if (sp) sp.textContent = '0';
    ['navDistance'].forEach(id=>{ const el=$(id); if(el) el.textContent='0.0'; });
    ['navHeaderTime'].forEach(id=>{ const el=$(id); if(el) el.textContent='00:00:00'; });
    ['navSpeed'].forEach(id=>{ const el=$(id); if(el) el.textContent='0'; });
    ['navElevation'].forEach(id=>{ const el=$(id); if(el) el.textContent='0'; });
    state.lastElevationGainM = 0;
  }

  function doSaveFinishedTrack() {
    const moto = selectedMoto();
    const snap = state._trackFinishSnapshot || {};
    let st = {};
    try { st = JSON.parse(bridge.getTrackState() || '{}'); } catch {}
    const trackId = Number(snap.trackId || st.trackId || -1);
    const elapsedSec = Number(snap.elapsedSec || getLocalElapsedSec() || st.durationSec || 0);
    const distKm = Number(snap.distKm || st.distanceKm || state.lastTrackDistKm || 0);
    const nameEl = $('trackFinishName');
    const name = ((nameEl && nameEl.value) ? nameEl.value : '').trim() || defaultTrackName();

    try {
      if (trackId > 0) { try { bridge.renameTrack(trackId, name); } catch {} }
      const r = JSON.parse(bridge.stopTrackRecording() || '{}');
      if (!r.ok) { alert(r.error || 'Не удалось остановить запись'); return; }
    } catch (e) { alert('Ошибка остановки: ' + e); return; }

    // Add to active moto only when enabled.
    if (getAutoAddTrackToMoto() && moto) {
      const hours = Math.round((elapsedSec / 3600.0) * 10) / 10.0;
      const km = Math.round(distKm * 10) / 10.0;
      try { bridge.addRideToMoto(moto.id, hours, km); } catch (e) { console.warn('addRideToMoto failed', e); }
    }

    closeTrackFinishModal();
    resetTrackUiAfterFinalize(false); // keep line visible as context
    showToastSafe('Трек сохранён');
    setTimeout(() => { loadAll(); loadTracks(); refreshTrackState(); }, 350);
  }

  function doResumeTrackFromFinish() {
    closeTrackFinishModal();
    // Resume actual recording.
    try {
      const r = JSON.parse(bridge.resumeTrackRecording() || '{}');
      if (!r.ok) { showToastSafe(r.error || 'Не удалось продолжить запись'); refreshTrackState(); return; }
    } catch (e) { showToastSafe('Ошибка продолжения: ' + e); refreshTrackState(); return; }
    // Optimistic local resume
    if (state.recState === 'paused') {
      const pausedFor = state.localPauseStartMs ? Math.max(0, Date.now() - state.localPauseStartMs) : 0;
      state.localPausedAccumMs = (state.localPausedAccumMs || 0) + pausedFor;
      state.localPauseStartMs = 0;
      state.recState = 'recording';
      applyTrackUiState(state.trackState || {}, { localOnly:true });
    } else {
      state.recState = 'recording';
    }
    setTimeout(refreshTrackState, 250);
  }

  function doDeleteUnfinishedTrack() {
    const warn = $('trackFinishDeleteWarn');
    if (!state._trackDeleteArmed) {
      state._trackDeleteArmed = true;
      if (warn) warn.classList.remove('hidden');
      showToastSafe('Нажмите ещё раз для удаления');
      setTimeout(() => { state._trackDeleteArmed = false; if (warn) warn.classList.add('hidden'); }, 4000);
      return;
    }
    state._trackDeleteArmed = false;
    try {
      const r = JSON.parse(bridge.discardTrackRecording() || '{}');
      if (!r.ok) { alert(r.error || 'Не удалось удалить трек'); return; }
    } catch (e) { alert('Ошибка удаления: ' + e); return; }
    closeTrackFinishModal();
    resetTrackUiAfterFinalize(true);
    showToastSafe('Трек удалён');
    setTimeout(() => { loadTracks(); refreshTrackState(); }, 300);
  }

  function bindTrackEvents() {
    try { bindAutoAddTrackSetting(); } catch (e) { console.error('bindAutoAddTrackSetting error', e); }
    const start = $('btnTrackStart'); if (start) start.onclick = doStartTrack;
    const pause = $('btnTrackPause'); if (pause) pause.onclick = doPauseTrack;
    const resume = $('btnTrackResume'); if (resume) resume.onclick = doResumeTrack;
    const stop = $('btnTrackStop'); if (stop) stop.onclick = doStopTrack;

    // HUD duplicates
    const ns = $('navBtnStart'); if (ns) ns.onclick = doStartTrack;
    const np = $('navBtnPause'); if (np) np.onclick = doPauseTrack;
    const nr = $('navBtnResume'); if (nr) nr.onclick = doResumeTrack;
    const nst = $('navBtnStop'); if (nst) nst.onclick = doStopTrack;

    // Track finish modal
    const tfClose = $('btnTrackFinishClose'); if (tfClose) tfClose.onclick = () => { /* closing acts like continue */ doResumeTrackFromFinish(); };
    const tfSave = $('btnTrackFinishSave'); if (tfSave) tfSave.onclick = doSaveFinishedTrack;
    const tfResume = $('btnTrackFinishResume'); if (tfResume) tfResume.onclick = doResumeTrackFromFinish;
    const tfDel = $('btnTrackFinishDelete'); if (tfDel) tfDel.onclick = doDeleteUnfinishedTrack;
    const tfModal = $('trackFinishModal');
    if (tfModal) tfModal.addEventListener('click', (e) => {
      // Do not close on backdrop tap by accident; only explicit buttons.
      if (e.target === tfModal) { /* ignore */ }
    });

    const navBtn = $('btnNavMode'); if (navBtn) navBtn.onclick = () => setNavMode(true);
    const navClose = $('btnNavClose'); if (navClose) navClose.onclick = () => setNavMode(false);
    const tbtReset = $('btnRouteReset'); if (tbtReset) tbtReset.onclick = () => { try { clearRoute(); clearTrackNav(); } catch {} };
    try { window.addEventListener('resize', positionRouteReset); window.addEventListener('orientationchange', () => setTimeout(positionRouteReset, 250)); } catch {}
    // v1.2.0: нижняя шторка убрана — drag/swipe/тап-сворачивание больше не нужны.
    const orient = $('btnNavOrient'); if (orient) {
      orient.onclick = toggleNavBearingMode;
      if (typeof updateNavOrientUi === 'function') { try { updateNavOrientUi(); } catch(e) {} }
    }
    const recenter = $('btnNavRecenter'); if (recenter) recenter.onclick = () => {
      // v0.5.4: exactly the same guaranteed path as "Моё местоположение".
      locateAndCenterUser();
      // keep course/north-up orientation after the fly-to
      try {
        if (state.trackMap && state.navBearingMode === 'course' && Number.isFinite(Number(state.currentBearing))) {
          state.trackMap.setBearing(Number(state.currentBearing));
          state.trackMap.setPitch(40);
        } else if (state.trackMap) {
          state.trackMap.setBearing(0);
          state.trackMap.setPitch(0);
        }
      } catch (e) {}
    };

    const importBtn = $('btnImportGpx');
    if (importBtn) importBtn.onclick = () => { try { bridge.requestTrackingPermissions(); } catch{} const r = JSON.parse(bridge.pickGpxFile(motoIdOrZero()) || '{}'); if (!r.ok) alert(r.error || 'Не удалось открыть выбор файла'); };
    const offline = $('btnOfflineMaps');
    if (offline) offline.onclick = openOfflineMapsModal;
    qa('[data-track-tab]').forEach(btn => {
      btn.onclick = () => setTrackSubtab(btn.dataset.trackTab || 'archive');
    });
    const locate = $('btnLocateMe');
    if (locate) locate.onclick = () => {
      try { locate.classList.add('loading'); locate.disabled = true; } catch {}
      locateAndCenterUser();
      setTimeout(() => { try { locate.classList.remove('loading'); locate.disabled = false; } catch {} }, 1200);
    };
    try { refreshTrackState(); } catch (e) { console.error('refreshTrackState error', e); }
    // Smooth timer: update every 250ms independent of GPS
    setInterval(() => {
      if (state.activeScreen !== 'tracks') return;
      tickTrackTimer();
    }, 250);
    // Pull distance/speed/coords from native state periodically (GPS-driven)
    setInterval(() => {
      if (state.activeScreen !== 'tracks') return;
      refreshTrackState();
    }, 2000);
  }

  function motoIdOrZero() { const m = selectedMoto(); return m ? m.id : 0; }

  // ---------- Navigation & events ----------
  function showScreen(name) {
    state.activeScreen = name;
    qa('.screen').forEach(s => s.classList.toggle('active', s.id === 'screen-' + name));
    qa('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.screen === name));
    // Switching screens must always start at the top so the first card
    // (e.g. the motorcycle photo in Garage) is never left under the header.
    try { window.scrollTo(0, 0); } catch (e) {}
    try { if (document.scrollingElement) document.scrollingElement.scrollTop = 0; } catch (e) {}
    try { document.documentElement.scrollTop = 0; document.body.scrollTop = 0; } catch (e) {}
    try { document.body.dataset.screen = name; } catch(e) {}
    if (name === 'maintenance') loadMaintenance();
    if (name === 'setup') loadSetupAndConsumables();
    if (name === 'garage') renderGarage();
    if (name === 'tracks') {
      initTrackMap(); loadTracks(); refreshTrackState();
      try { loadWaypoints(); } catch (e) { console.warn('loadWaypoints error', e); }
      try { if (state.trackMap) setTimeout(()=>{ try{ state.trackMap.resize(); }catch{} }, 120); } catch {}
      // Only push coordinates when permission is already granted — no prompt on tab switch.
      try { if (bridge.hasTrackingPermissions() === 'true') requestNativeLocationSilent(); } catch {}
    } else {
      // keep screen on off when leaving nav (nav overlay can remain, but safer to sync)
      // no-op
    }
  }

  function bindEvents() {
    qa('.nav-btn').forEach(btn => btn.addEventListener('click', () => { showScreen(btn.dataset.screen); window.scrollTo(0, 0); }));
    qa('#themeList .theme-option').forEach(btn => btn.addEventListener('click', () => applyTheme(btn.dataset.theme, true)));
    qa('.mapstyle-option').forEach(btn => btn.addEventListener('click', () => applyMapVisualStyle(btn.dataset.mapstyle, true)));

    on('motoSelect', 'change', (e) => {
      const v = e.target.value;
      state.selectedId = v ? Number(v) : null;
      persistSelected();
      renderGarage();
      loadMaintenance();
      loadSetupAndConsumables();
    });

    onClick('btnAddMoto', () => openMotoForm(null));
    onClick('btnEditMoto', () => { const m = selectedMoto(); if (m) openMotoForm(m); });
    onClick('btnDeleteMoto', () => { const m = selectedMoto(); if (m) deleteMoto(m.id); });
    onClick('btnBleStatus', openBleModal);

    qa('[data-add-hours]').forEach(btn => btn.addEventListener('click', () => {
      const moto = selectedMoto(); if (!moto) return alert('Сначала добавьте мотоцикл.');
      const delta = Number(btn.dataset.addHours);
      moto.hours = Math.round((Number(moto.hours||0) + delta) * 10) / 10;
      bridge.updateHoursKm(moto.id, moto.hours, moto.km);
      loadAll();
    }));
    const editHours = () => {
      const moto = selectedMoto(); if (!moto) return;
      const v = prompt('Моточасы (м/ч):', String(moto.hours ?? 0));
      if (v === null) return;
      const n = Number(String(v).replace(',', '.'));
      if (!Number.isFinite(n) || n < 0) return alert('Некорректное значение.');
      moto.hours = Math.round(n*10)/10; bridge.updateHoursKm(moto.id, moto.hours, moto.km); loadAll();
    };
    onClick('btnEditHours', editHours);
    onClick('statHoursBtn', editHours);
    onClick('activeMotoBadge', () => {
      if (state.motorcycles.length < 2) return;
      const idx = state.motorcycles.findIndex(m => String(m.id) === String(state.selectedId));
      const next = state.motorcycles[(idx + 1) % state.motorcycles.length];
      state.selectedId = next.id;
      state.activeMotorcycleId = next.id;
      persistSelected(); renderGarage(); loadMaintenance(); loadSetupAndConsumables();
    });
    onClick('btnUpcomingDetails', () => showScreen('maintenance'));
    onClick('btnIntervals', () => openIntervalsModal());
    onClick('btnBannerToMaint', () => { showScreen('maintenance'); openMaintenanceForm(null); });
    qa('.oil-preset').forEach(b => b.addEventListener('click', () => {
      const el = $('s_oil_ratio'); if (!el) return;
      el.value = b.dataset.oil; syncOilPresets();
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }));
    on('s_oil_ratio', 'input', () => syncOilPresets());

    onClick('btnAddMaint', () => openMaintenanceForm(null));
    onClick('btnAddMaintGarage', () => openMaintenanceForm(null));
    qa('.app-hero-gear').forEach(b => b.addEventListener('click', () => showScreen(b.dataset.target || 'backup')));
    on('maintCategory', 'change', () => {
      const v = $('maintCategory').value || 'Все';
      qa('.filter-chip[data-cat]').forEach(ch => ch.classList.toggle('active', ch.dataset.cat === v));
      loadMaintenance();
    });
    on('maintSearch', 'input', () => { clearTimeout(window.__msT); window.__msT = setTimeout(loadMaintenance, 250); });
    qa('.filter-chip[data-cat]').forEach(ch => ch.addEventListener('click', () => {
      const v = ch.dataset.cat || 'Все';
      const sel = $('maintCategory');
      if (sel) sel.value = v;
      qa('.filter-chip[data-cat]').forEach(x => x.classList.toggle('active', x === ch));
      loadMaintenance();
    }));
    onClick('btnMaintSearchToggle', () => {
      const wrap = $('maintSearchWrap');
      if (!wrap) return;
      const open = wrap.classList.toggle('open');
      if (open) { const inp = $('maintSearch'); if (inp) inp.focus(); }
      else { const inp = $('maintSearch'); if (inp && inp.value) { inp.value=''; loadMaintenance(); } }
    });
    on('maintList', 'click', (e) => {
      const btn = e.target.closest('[data-mact]');
      if (!btn) return;
      const id = Number(btn.dataset.id);
      const rec = state.maintenance.find(x=>x.id===id);
      if (btn.dataset.mact === 'edit') openMaintenanceForm(rec);
      if (btn.dataset.mact === 'del') {
        if (!confirm('Удалить запись ТО?')) return;
        bridge.deleteMaintenance(id);
        loadAll(); showScreen('maintenance');
      }
    });

    // setup autosave bound via bindSetupAutosave()
    qa('.season-tab').forEach(btn => btn.addEventListener('click', () => switchSeason(btn.dataset.season)));
    onClick('btnAddConsumable', () => openConsumableForm(null));
    on('consumableList', 'click', (e) => {
      const btn = e.target.closest('[data-cact]');
      if (!btn) return;
      const id = Number(btn.dataset.id);
      const item = state.consumables.find(x=>x.id===id);
      if (btn.dataset.cact === 'edit') openConsumableForm(item);
      if (btn.dataset.cact === 'del') {
        if (!confirm('Удалить расходник?')) return;
        bridge.deleteConsumable(id);
        loadSetupAndConsumables();
      }
    });

    // note toggles
    qa('.note-toggle[data-note-target]').forEach(btn => {
      btn.addEventListener('click', () => {
        toggleNoteWrap(btn.dataset.noteTarget);
      });
    });
    bindSetupAutosave();

    function fmtBackupStamp(ts) {
      try {
        const d = ts ? new Date(ts) : new Date();
        const pad = (n)=>String(n).padStart(2,'0');
        return `${pad(d.getDate())}.${pad(d.getMonth()+1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
      } catch { return '—'; }
    }
    function markBackupDone(kind) {
      const stamp = fmtBackupStamp(Date.now());
      try { localStorage.setItem('endurolog.lastBackupAt', stamp); } catch {}
      const lb = $('lastBackupText'); if (lb) lb.textContent = stamp + (kind ? ` (${kind})` : '');
    }
    function refreshLastBackupUi() {
      let v = '';
      try { v = localStorage.getItem('endurolog.lastBackupAt') || ''; } catch {}
      const lb = $('lastBackupText'); if (lb) lb.textContent = v || 'Ещё не создавался';
    }
    refreshLastBackupUi();

    onClick('btnExportZip', () => {
      const st = $('backupStatus'); if (st) st.textContent = 'СОЗДАНИЕ ZIP-БЭКАПА...';
      setTimeout(() => {
        const res = JSON.parse(bridge.exportZip() || '{}');
        const st2 = $('backupStatus'); if (st2) st2.textContent = res.ok ? ('OK: ZIP СОХРАНЁН: ' + res.name + '\nФАЙЛ СОХРАНЁН В ЗАГРУЗКИ И ОТКРЫТ ДИАЛОГ «ПОДЕЛИТЬСЯ».') : ('ОШИБКА: ' + (res.error||''));
        if (res && res.ok) markBackupDone('ZIP');
      }, 50);
    });
    onClick('btnExportJson', () => {
      const st = $('backupStatus'); if (st) st.textContent = 'СОЗДАНИЕ JSON-ЭКСПОРТА...';
      setTimeout(() => {
        const res = JSON.parse(bridge.exportJson() || '{}');
        const st2 = $('backupStatus'); if (st2) st2.textContent = res.ok ? ('OK: JSON СОХРАНЁН: ' + res.name + '\nФАЙЛ СОХРАНЁН В ЗАГРУЗКИ И ОТКРЫТ ДИАЛОГ «ПОДЕЛИТЬСЯ».') : ('ОШИБКА: ' + (res.error||''));
        if (res && res.ok) markBackupDone('JSON');
      }, 50);
    });
    on('importFile', 'change', (e) => {
      const f = e.target.files && e.target.files[0];
      handleImportFile(f);
      e.target.value = '';
    });

    onClick('btnExportBetaLog', () => {
      const st = $('betaLogStatus');
      if (st) st.textContent = 'СОХРАНЕНИЕ БЕТА-ЛОГА...';
      setTimeout(() => {
        let name = '';
        try { name = bridge.exportLogToDownloads ? String(bridge.exportLogToDownloads('EnduroLog_log') || '') : ''; } catch (e) { name = ''; }
        const el = $('betaLogStatus');
        if (el) el.textContent = name ? ('ЛОГ СОХРАНЁН: ' + name + '\nФАЙЛ НАХОДИТСЯ В ПАПКЕ DOWNLOAD.') : 'ОШИБКА СОХРАНЕНИЯ ЛОГА';
      }, 50);
    });

    onClick('modalClose', closeModal);
    on('modal', 'click', (e) => { if (e.target === $('modal')) closeModal(); });
  }

  function waitForBridge(cb, attempts) {
    if (bridgeReady()) { cb(); return; }
    if (attempts > 0) setTimeout(() => waitForBridge(cb, attempts - 1), 80);
  }

  function syncMotorcyclesOnResume() {
    if (!bridgeReady()) return;
    loadMotorcycles();
    tryOpenNavigatorFromNativeFlag();
  }

  function init() {
    try { initTheme(); } catch (e) { console.error('initTheme error', e); }
    try { initMapVisualStyle(); } catch (e) { console.error('initMapVisualStyle error', e); }
    try { bindEvents(); } catch (e) { console.error('bindEvents error', e); }
    try { bindTrackEvents(); } catch (e) { console.error('bindTrackEvents error', e); }
    try { showScreen('garage'); } catch (e) { console.error('showScreen error', e); }
  }

  function tryOpenNavigatorFromNativeFlag() {
    try {
      if (window.AndroidBridge && typeof AndroidBridge.consumeOpenNavigatorFlag === 'function' && AndroidBridge.consumeOpenNavigatorFlag()) {
        window.openNavigatorFromNotification();
        setTimeout(()=>{ try{ window.openNavigatorFromNotification(); } catch(e){} }, 300);
        setTimeout(()=>{ try{ window.openNavigatorFromNotification(); } catch(e){} }, 900);
        return true;
      }
    } catch(e) {}
    return false;
  }

  document.addEventListener('DOMContentLoaded', () => {
    init();
    waitForBridge(() => { try { loadAll(); } catch (e) { console.error('loadAll error', e); } tryOpenNavigatorFromNativeFlag(); }, 60);
  });
  window.addEventListener('load', () => {
    waitForBridge(() => {
      try {
        if (state.dataLoaded) syncMotorcyclesOnResume();
        else loadAll();
      } catch (e) { console.error('load/sync error', e); }
    }, 60);
    tryOpenNavigatorFromNativeFlag();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) syncMotorcyclesOnResume();
  });
})();
