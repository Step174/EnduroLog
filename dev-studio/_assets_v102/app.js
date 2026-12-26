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

    const hoursPct = best.dueHours != null && best.next_hours_interval
      ? clamp(((cur - Number(best.hours || 0)) / Number(best.next_hours_interval)) * 100, 0, 100) : 0;
    const daysPct = best.dueDate && best.next_days_interval
      ? clamp(((daysBetween(best.date || today(), today())) / Number(best.next_days_interval)) * 100, 0, 100) : 0;
    const usedPct = Math.max(hoursPct, daysPct);
    const remainPct = Math.round(clamp(100 - usedPct, 0, 100));

    const whenParts = [];
    if (best.hoursLeft != null) whenParts.push(best.hoursLeft < 0 ? `просрочено на ${fmtNum(Math.abs(best.hoursLeft),1)} м/ч` : `через ${fmtNum(best.hoursLeft,1)} м/ч`);
    if (best.daysLeft != null) whenParts.push(`через ${best.daysLeft} дн.`);
    const when = whenParts.length ? whenParts.join(' • ') : 'интервал задан';
    setCount(`${enriched.length} зап. • ${when} • ${best.title || 'ТО'}`);

    let remainText = noPlan;
    if (best.hoursLeft != null) remainText = best.hoursLeft < 0 ? `Просрочено: ${fmtNum(Math.abs(best.hoursLeft),1)} м/ч` : `Осталось: ${fmtNum(best.hoursLeft,1)} м/ч`;
    else if (best.daysLeft != null) remainText = `Осталось: ${best.daysLeft} дн.`;
    setNextService(remainPct, remainText);
  }

  function setNextService(pct, remainText) {
    const pctEl = $('nextServicePercent');
    const barEl = $('nextServiceBar');
    const remainEl = $('nextServiceRemain');
    const value = Math.round(clamp(Number(pct) || 0, 0, 100));
    if (pctEl) pctEl.textContent = value + '%';
    if (barEl) barEl.style.width = value + '%';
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

  function renderMaintenance() {
    const list = $('maintList');
    list.innerHTML = '';
    const moto = selectedMoto();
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

      // (Пере)добавление слоёв треков поверх любого стиля — вызывается на каждой загрузке стиля.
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
        }
        try { rerenderMapOverlaysForBase(); } catch {}
        try { updateUserMarkerOnMap(); } catch {}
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
      });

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
    const tools = tab === 'tools';
    qa('[data-track-tab]').forEach(btn => {
      const active = (btn.dataset.trackTab === 'tools') === tools;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    const archive = $('trackArchivePanel'), toolPanel = $('trackToolsPanel');
    if (archive) archive.classList.toggle('hidden', tools);
    if (toolPanel) toolPanel.classList.toggle('hidden', !tools);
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

    const recording = state.recState === 'recording' || state.recState === 'paused';
    const paused = state.recState === 'paused';
    const dist = Number(st.distanceKm != null ? st.distanceKm : (state.lastTrackDistKm || 0));
    state.lastTrackDistKm = dist;
    const elapsed = getLocalElapsedSec() || Math.max(0, Number(st.durationSec || 0));
    const curSpeed = Number(st.currentSpeedKmh || 0);

    const d = $('rideDistance'); if (d) d.textContent = fmtNum(dist, 1);
    const t = $('rideTime'); if (t) t.textContent = formatDuration(elapsed);
    const sp = $('rideSpeed'); if (sp) sp.textContent = fmtNum(curSpeed || st.speedKmh || 0, 0);

    // HUD (v0.7.5: navigator header timer + 3-column telemetry sheet)
    const nd=$('navDistance'); if(nd) nd.textContent = fmtNum(dist,1);
    const ns=$('navSpeed'); if(ns) ns.textContent = fmtNum(curSpeed || st.speedKmh || 0, 0);
    const elev = Number(st.elevationGainM != null ? st.elevationGainM : (state.lastElevationGainM || 0));
    state.lastElevationGainM = Number.isFinite(elev) ? elev : 0;
    const ne=$('navElevation'); if(ne) ne.textContent = String(Math.max(0, Math.round(state.lastElevationGainM)));
    const nht=$('navHeaderTime'); if(nht) nht.textContent = formatDuration(elapsed);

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
          // Auto-minimize HUD: once on movement start, or after manual hold expires while moving
          const moving = speedKmh > 4;
          const manualHoldActive = !!(state.navHudManualExpanded && Date.now() < (state.manualHudExpandUntil || 0));
          if (recording && !paused && moving && !state.navHudMinimized) {
            if (!state._navWasMoving) {
              // transition idle -> moving
              if (!manualHoldActive) setNavHudMinimized(true, { auto:true });
            } else if (!manualHoldActive && state.navHudManualExpanded) {
              // hold expired while still moving
              setNavHudMinimized(true, { auto:true });
            }
          }
          if (!moving) {
            if (!manualHoldActive) state._navWasMoving = false;
          } else {
            state._navWasMoving = true;
          }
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
    const wantMin = !!min;
    const now = Date.now();
    // Respect manual hold for auto-minimize requests (even if force is passed).
    if (wantMin && state.navHudManualExpanded && now < (state.manualHudExpandUntil || 0)) return;
    if (!wantMin && opts && opts.manual) markNavHudManualExpand();
    if (wantMin) {
      state.navHudManualExpanded = false;
      state.manualHudExpandUntil = 0;
    }
    state.navHudMinimized = wantMin;
    const hud = $('navHud');
    if (hud) {
      hud.classList.toggle('hud-minimized', wantMin);
      hud.classList.toggle('hud-expanded', !wantMin);
      hud.style.transform = '';
    }
  }

  function setNavMode(on) {
    state.navMode = !!on;
    // v0.8.5: hide the app's own tab bar and hero gear while the navigator is fullscreen.
    try { document.body.classList.toggle('nav-mode-active', state.navMode); } catch(e) {}
    const wrap = $('mapWrap');
    const panel = $('mapPanel');
    const hud = $('navHud');
    const header = $('navHeader');
    const orientBtn = $('btnNavOrient');
    if (wrap) wrap.classList.toggle('nav-active', state.navMode);
    // v0.5.4: hide the whole map header (locate/navigator buttons) in fullscreen mode.
    if (panel) panel.classList.toggle('nav-mode', state.navMode);
    if (hud) hud.classList.toggle('hidden', !state.navMode);
    if (header) header.classList.toggle('hidden', !state.navMode);
    if (orientBtn) orientBtn.classList.toggle('hidden', !state.navMode);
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
    // HUD drag/swipe: handled by attachNavHudDrag(); no tap toggle on handle.
    const hudCompact = $('navHudCompact'); if (hudCompact) hudCompact.onclick = () => {
      if (state.navHudMinimized) { markNavHudManualExpand(); setNavHudMinimized(false, { force:true, manual:true }); }
    };
    const hud = $('navHud');
    if (hud) {
      hud.addEventListener('click', (e) => {
        if (!state.navMode) return;
        if (e.target && e.target.closest && e.target.closest('button,input,select,textarea,a,label')) { markNavHudInteraction(); return; }
        if (state.navHudMinimized) {
          markNavHudManualExpand();
          setNavHudMinimized(false, { force:true, manual:true });
        } else {
          markNavHudInteraction();
        }
      }, { passive:true });
    }
    try { attachNavHudDrag(); } catch (e) { console.error('attachNavHudDrag error', e); }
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
