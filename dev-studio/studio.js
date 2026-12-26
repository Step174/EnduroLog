/*
 * EnduroLog Dev-Studio — editor logic (runs in the shell, drives the app iframe).
 * Never shipped in the APK.
 */
(function () {
  'use strict';

  var frame = document.getElementById('frame');
  var D = null, W = null;                 // app iframe document / window
  var pristineHtml = '';                    // unmodified assets/index.html (fetched once)

  var styleEdits = {};                      // selector -> { prop: value }
  var rootVars = {};                        // --name -> value
  var htmlEdits = {};                       // id -> { id, attrs:{} }
  var adaptiveMap = {};                     // containerSelector -> [auto-added child selector keys]
  var selected = null;

  var LS = { style: 'elc_style_v1', vars: 'elc_vars_v1', html: 'elc_html_v1' };

  function $(id) { return document.getElementById(id); }
  function esc(s) { return (window.CSS && CSS.escape) ? CSS.escape(s) : String(s).replace(/([^\w-])/g, '\\$1'); }
  function setStatus(msg, cls) { var s = $('save-status'); s.textContent = msg; s.className = 'status' + (cls ? ' ' + cls : ''); }

  // ---------------------------------------------------------------------------
  // Persistence
  // ---------------------------------------------------------------------------
  function saveLocal() {
    try {
      localStorage.setItem(LS.style, JSON.stringify(styleEdits));
      localStorage.setItem(LS.vars, JSON.stringify(rootVars));
      localStorage.setItem(LS.html, JSON.stringify(htmlEdits));
    } catch (e) {}
  }
  function loadLocal() {
    try {
      styleEdits = JSON.parse(localStorage.getItem(LS.style) || '{}');
      rootVars = JSON.parse(localStorage.getItem(LS.vars) || '{}');
      htmlEdits = JSON.parse(localStorage.getItem(LS.html) || '{}');
    } catch (e) { styleEdits = {}; rootVars = {}; htmlEdits = {}; }
  }

  // ---------------------------------------------------------------------------
  // Selector generation (unique within the app document)
  // ---------------------------------------------------------------------------
  function cssPath(el) {
    if (el.id) return '#' + esc(el.id);
    var node = el, parts = [];
    while (node && node.nodeType === 1 && node !== D.body) {
      var seg = node.nodeName.toLowerCase();
      if (node.classList && node.classList.length) {
        var cls = Array.prototype.filter.call(node.classList, function (c) { return c.indexOf('studio-') !== 0; });
        if (cls.length) seg += '.' + cls.join('.');
      }
      var par = node.parentNode;
      if (par) {
        var same = Array.prototype.filter.call(par.children, function (c) { return c.nodeName === node.nodeName; });
        if (same.length > 1) seg += ':nth-of-type(' + (same.indexOf(node) + 1) + ')';
      }
      parts.unshift(seg);
      var sel = parts.join(' > ');
      try { if (D.querySelectorAll(sel).length === 1) return sel; } catch (e) {}
      node = node.parentNode;
    }
    return parts.join(' > ') || el.nodeName.toLowerCase();
  }

  // ---------------------------------------------------------------------------
  // Live style injection into the app document
  // ---------------------------------------------------------------------------
  function buildCss(includeVars) {
    var out = '';
    if (includeVars && Object.keys(rootVars).length) {
      out += ':root {\n';
      Object.keys(rootVars).forEach(function (k) { out += '  ' + k + ': ' + rootVars[k] + ';\n'; });
      out += '}\n';
    }
    Object.keys(styleEdits).forEach(function (sel) {
      var props = styleEdits[sel]; var keys = Object.keys(props);
      if (!keys.length) return;
      out += sel + ' {\n';
      keys.forEach(function (p) { out += '  ' + p + ': ' + props[p] + ';\n'; });
      out += '}\n';
    });
    return out;
  }
  function renderLive() {
    if (!D) return;
    var st = D.getElementById('studio-live');
    if (!st) { st = D.createElement('style'); st.id = 'studio-live'; D.head.appendChild(st); }
    st.textContent = buildCss(true);
    Object.keys(rootVars).forEach(function (k) { D.documentElement.style.setProperty(k, rootVars[k]); });
  }

  // ---------------------------------------------------------------------------
  // Mode + overlay state
  // ---------------------------------------------------------------------------
  var mode = 'design';
  var ovRoot = null, frameEl = null, badgeEl = null, guidesEl = null, padFrameEl = null;
  var handles = {};
  var drag = null;
  var SNAP = 6;

  // shell popover refs
  var qp = $('quickpop'), qpHead = $('qp-head'), qpSel = $('qp-sel'), qpBody = $('qp-body');
  var popDragged = false;

  function px(v) { var n = parseFloat(v); return isFinite(n) ? n : 0; }
  function clampNum(v, a, b) { v = Number(v); if (!isFinite(v)) return a; return Math.max(a, Math.min(b, v)); }
  function gcs(el) { return (W || window).getComputedStyle(el); }

  // ---------------------------------------------------------------------------
  // Overlay layer inside the iframe (frame, handles, badge, guides)
  // ---------------------------------------------------------------------------
  function ensureOverlay() {
    if (ovRoot && D.contains(ovRoot)) { bindHandles(); return; }
    var css = [
      '.so-frame{position:fixed;z-index:2147483000;border:1.5px solid #f3a505;pointer-events:none;box-sizing:border-box;}',
      '.so-pad{position:fixed;z-index:2147483001;border:1px dashed rgba(243,165,5,.5);pointer-events:none;box-sizing:border-box;}',
      '.so-h{position:fixed;z-index:2147483002;width:11px;height:11px;margin:0;background:#f3a505;border:1.5px solid #141414;border-radius:2px;box-sizing:border-box;display:block;}',
      '.so-h.e,.so-h.pr,.so-h.pl{cursor:ew-resize}.so-h.s,.so-h.pt,.so-h.pb{cursor:ns-resize}.so-h.se{cursor:nwse-resize}',
      '.so-h.move{width:26px;height:16px;border-radius:4px;cursor:move;background:#f3a505;color:#141414;font:800 10px/16px "Segoe UI",sans-serif;text-align:center;}',
      '.so-badge{position:fixed;z-index:2147483003;background:#141414;color:#f3a505;font:700 12px/1 "Segoe UI",sans-serif;padding:4px 7px;border-radius:5px;pointer-events:none;white-space:nowrap;border:1px solid #f3a505;}',
      '.so-guides{position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483005;pointer-events:none;}',
      '.so-guide{position:fixed;}',
      '.so-guide.v{top:0;bottom:0;width:0;border-left:1px dashed #33d17a;}',
      '.so-guide.h{left:0;right:0;height:0;border-top:1px dashed #33d17a;}',
      '.so-hidden{display:none !important}'
    ].join('\n');
    var st = D.getElementById('studio-ovl-css');
    if (!st) { st = D.createElement('style'); st.id = 'studio-ovl-css'; D.head.appendChild(st); }
    st.textContent = css;
    ovRoot = D.createElement('div'); ovRoot.id = 'studio-ov-root';
    ovRoot.innerHTML =
      '<div class="so-frame"></div>' +
      '<div class="so-pad"></div>' +
      '<div class="so-guides"></div>' +
      '<div class="so-h e"></div><div class="so-h s"></div><div class="so-h se"></div>' +
      '<div class="so-h pt"></div><div class="so-h pr"></div><div class="so-h pb"></div><div class="so-h pl"></div>' +
      '<div class="so-h move">✥</div>' +
      '<div class="so-badge so-hidden"></div>';
    D.body.appendChild(ovRoot);
    ovRoot.style.display = 'none';
    frameEl = ovRoot.querySelector('.so-frame');
    padFrameEl = ovRoot.querySelector('.so-pad');
    badgeEl = ovRoot.querySelector('.so-badge');
    guidesEl = ovRoot.querySelector('.so-guides');
    ['e', 's', 'se', 'pt', 'pr', 'pb', 'pl', 'move'].forEach(function (k) { handles[k] = ovRoot.querySelector('.so-h.' + k); });
    bindHandles();
  }
  function bindHandles() {
    Object.keys(handles).forEach(function (k) {
      var h = handles[k]; if (!h) return;
      h.onpointerdown = function (e) { startDrag(k, e); };
    });
  }

  function currentBox(el) {
    var cs = gcs(el); var r = el.getBoundingClientRect();
    return { r: r, pt: px(cs.paddingTop), pr: px(cs.paddingRight), pb: px(cs.paddingBottom), pl: px(cs.paddingLeft),
      mt: px(cs.marginTop), mr: px(cs.marginRight), mb: px(cs.marginBottom), ml: px(cs.marginLeft) };
  }

  function positionOverlays() {
    if (!selected || mode !== 'design' || !ovRoot) return;
    var b = currentBox(selected); var r = b.r;
    frameEl.style.left = r.left + 'px'; frameEl.style.top = r.top + 'px';
    frameEl.style.width = r.width + 'px'; frameEl.style.height = r.height + 'px';
    var cl = r.left + b.pl, ct = r.top + b.pt, cw = Math.max(0, r.width - b.pl - b.pr), ch = Math.max(0, r.height - b.pt - b.pb);
    padFrameEl.style.left = cl + 'px'; padFrameEl.style.top = ct + 'px'; padFrameEl.style.width = cw + 'px'; padFrameEl.style.height = ch + 'px';
    var hs = 11;
    function place(el, x, y, w, h) { if (!el) return; if (w) { el.style.left = Math.round(x - w / 2) + 'px'; el.style.top = Math.round(y - h / 2) + 'px'; } else { el.style.left = Math.round(x - hs / 2) + 'px'; el.style.top = Math.round(y - hs / 2) + 'px'; } }
    place(handles.e, r.right, r.top + r.height / 2);
    place(handles.s, r.left + r.width / 2, r.bottom);
    place(handles.se, r.right, r.bottom);
    place(handles.pr, cl + cw, ct + ch / 2);
    place(handles.pl, cl, ct + ch / 2);
    place(handles.pt, cl + cw / 2, ct);
    place(handles.pb, cl + cw / 2, ct + ch);
    place(handles.move, r.left + r.width / 2, r.top, 26, 16);
    positionPopover();
  }

  function showOverlays() { if (ovRoot) ovRoot.style.display = ''; }
  function hideOverlays() { if (ovRoot) ovRoot.style.display = 'none'; clearGuides(); }

  // ---------------------------------------------------------------------------
  // Shell popover ("Быстрые правки") — lives in shell.html, beside the phone
  // ---------------------------------------------------------------------------
  function buildPopover(el) {
    if (!qp) return;
    var b = currentBox(el); var r = b.r; var cs = gcs(el);
    var hasText = (el.textContent || '').trim().length > 0;
    var maxW = Math.max(80, Math.round(r.width * 2.5)), maxH = Math.max(60, Math.round(r.height * 2.5));
    function srow(key, label, min, max, val, step) {
      step = step || 1; var v = clampNum(val, min, max);
      var nval = step < 1 ? (Math.round(v * 100) / 100) : Math.round(v);
      return '<div class="pr"><label>' + label + '</label>' +
        '<input type="range" data-k="' + key + '" min="' + min + '" max="' + max + '" step="' + step + '" value="' + v + '">' +
        '<input type="number" data-n="' + key + '" min="' + min + '" max="' + max + '" step="' + step + '" value="' + nval + '"></div>';
    }
    var html = '';
    html += srow('width', 'Ширина', 0, maxW, r.width);
    html += srow('height', 'Высота', 0, maxH, r.height);
    html += srow('padding', 'Внутр. отступ', 0, 60, b.pt);
    html += srow('margin', 'Внешн. отступ', 0, 60, b.mt);
    html += srow('border-radius', 'Скругление', 0, 50, px(cs.borderTopLeftRadius));
    if (hasText) html += srow('font-size', 'Шрифт', 8, 48, px(cs.fontSize));
    html += srow('opacity', 'Прозрачн.', 0.1, 1, (parseFloat(cs.opacity) || 1), 0.05);
    html += '<div class="qp-colors">' +
      '<div class="qp-cc"><span>Фон</span><input type="color" data-c="background-color" value="' + rgbToHex(cs.backgroundColor) + '"></div>' +
      '<div class="qp-cc"><span>Текст</span><input type="color" data-c="color" value="' + rgbToHex(cs.color) + '"></div></div>';
    qpBody.innerHTML = html;
    var sel = cssPath(el);
    qpSel.textContent = sel; qpSel.title = sel;
    qpBody.querySelectorAll('[data-k]').forEach(function (rg) {
      var key = rg.getAttribute('data-k'); var num = qpBody.querySelector('[data-n="' + key + '"]');
      var unit = key === 'opacity' ? '' : 'px';
      rg.addEventListener('input', function () { applyPop(key, rg.value, unit); if (num) num.value = (unit === '' ? rg.value : Math.round(rg.value)); });
      if (num) num.addEventListener('input', function () { applyPop(key, num.value, unit); rg.value = num.value; });
    });
    qpBody.querySelectorAll('[data-c]').forEach(function (c) {
      c.addEventListener('input', function () { setProp(selected, c.getAttribute('data-c'), c.value); });
    });
  }
  function applyPop(key, val, unit) {
    if (!selected) return;
    var v = (val === '' || val == null) ? '' : (unit ? Math.round(px(val)) + unit : String(clampNum(val, 0.1, 1)));
    setProp(selected, key, v);
  }
  function syncPopover() {
    if (!selected || !qp || qp.classList.contains('hidden')) return;
    var b = currentBox(selected); var cs = gcs(selected);
    function set(key, val) {
      var rg = qpBody.querySelector('[data-k="' + key + '"]'); var num = qpBody.querySelector('[data-n="' + key + '"]');
      if (rg) rg.value = val; if (num) num.value = Math.round(val);
    }
    set('width', b.r.width); set('height', b.r.height); set('padding', b.pt); set('margin', b.mt);
    set('border-radius', px(cs.borderTopLeftRadius)); set('font-size', px(cs.fontSize));
    var org = qpBody.querySelector('[data-k="opacity"]'); if (org) org.value = (parseFloat(cs.opacity) || 1);
  }
  function positionPopover() {
    if (!qp || !selected || qp.classList.contains('hidden')) return;
    if (popDragged) return;
    var fr = frame.getBoundingClientRect();
    var er = selected.getBoundingClientRect();
    var pw = qp.offsetWidth || 250, ph = qp.offsetHeight || 320;
    var panel = $('panel');
    var panelLeft = (panel && !panel.classList.contains('closed')) ? panel.getBoundingClientRect().left : window.innerWidth;
    var top = clampNum(fr.top + er.top, 8, Math.max(8, window.innerHeight - ph - 8));
    var left = fr.left - 16 - pw;                       // preferred: left of the phone
    if (left < 8) {
      var right = fr.right + 16;                        // fallback: right of the phone, before the panel
      if (right + pw <= panelLeft - 8) left = right; else left = 8;
    }
    qp.style.left = Math.round(left) + 'px';
    qp.style.top = Math.round(top) + 'px';
  }
  function showPopover(el) {
    if (!qp) return;
    buildPopover(el);
    qp.classList.remove('hidden');
    popDragged = false;
    positionPopover();
  }
  function hidePopover() { if (qp) qp.classList.add('hidden'); }

  function resetElement(el) {
    if (!el) return;
    var sel = cssPath(el);
    delete styleEdits[sel];
    (adaptiveMap[sel] || []).forEach(function (k) { delete styleEdits[k]; });
    delete adaptiveMap[sel];
    saveLocal(); renderLive();
    buildPopover(el); positionOverlays(); renderInspectTab();
    setStatus('Правки элемента сброшены.', 'ok');
  }

  // ---------------------------------------------------------------------------
  // Adaptive container rules (content follows the resized frame)
  // ---------------------------------------------------------------------------
  function ensureAdaptive(sel, el) {
    if (!el || el.children.length === 0 || /^(INPUT|IMG|SELECT|TEXTAREA)$/.test(el.tagName)) return;
    var keys = [];
    function add(k, props) {
      styleEdits[k] = styleEdits[k] || {};
      Object.keys(props).forEach(function (p) { styleEdits[k][p] = props[p]; });
      if (keys.indexOf(k) < 0) keys.push(k);
    }
    add(sel, { 'box-sizing': 'border-box', 'overflow': 'visible' });
    add(sel + ' img, ' + sel + ' svg, ' + sel + ' .placeholder', { 'max-width': '100%', 'height': 'auto', 'display': 'block', 'margin-left': 'auto', 'margin-right': 'auto' });
    add(sel + ' > *', { 'max-width': '100%' });
    adaptiveMap[sel] = keys;
  }

  // ---------------------------------------------------------------------------
  // Smart guides + snapping
  // ---------------------------------------------------------------------------
  function snapTargets(el) {
    var xs = [], ys = [];
    xs.push({ v: W.innerWidth / 2, kind: 'screen' });
    ys.push({ v: W.innerHeight / 2, kind: 'screen' });
    var p = el.parentElement;
    if (p && p !== D.body) {
      var pr = p.getBoundingClientRect(); var pcs = gcs(p);
      var pl = pr.left + px(pcs.paddingLeft), prr = pr.right - px(pcs.paddingRight);
      var ptt = pr.top + px(pcs.paddingTop), pbb = pr.bottom - px(pcs.paddingBottom);
      xs.push({ v: pl, kind: 'parent' }, { v: prr, kind: 'parent' }, { v: (pl + prr) / 2, kind: 'parent' });
      ys.push({ v: ptt, kind: 'parent' }, { v: pbb, kind: 'parent' }, { v: (ptt + pbb) / 2, kind: 'parent' });
      Array.prototype.forEach.call(p.children, function (sib) {
        if (sib === el || sib.id === 'studio-ov-root') return;
        var r = sib.getBoundingClientRect();
        xs.push({ v: r.left, kind: 'sibling' }, { v: r.right, kind: 'sibling' }, { v: (r.left + r.right) / 2, kind: 'sibling' });
        ys.push({ v: r.top, kind: 'sibling' }, { v: r.bottom, kind: 'sibling' }, { v: (r.top + r.bottom) / 2, kind: 'sibling' });
      });
    }
    return { xs: xs, ys: ys };
  }
  function bestSnap(v, list) {
    var best = null;
    for (var i = 0; i < list.length; i++) {
      var d = list[i].v - v;
      if (Math.abs(d) <= SNAP && (!best || Math.abs(d) < Math.abs(best.delta))) best = { delta: d, guide: list[i].v };
    }
    return best;
  }
  function drawGuides(vx, hy) {
    if (!guidesEl) return;
    guidesEl.innerHTML = '';
    if (vx != null) { var v = D.createElement('div'); v.className = 'so-guide v'; v.style.left = Math.round(vx) + 'px'; guidesEl.appendChild(v); }
    if (hy != null) { var h = D.createElement('div'); h.className = 'so-guide h'; h.style.top = Math.round(hy) + 'px'; guidesEl.appendChild(h); }
  }
  function clearGuides() { if (guidesEl) guidesEl.innerHTML = ''; }

  // ---------------------------------------------------------------------------
  // Drag to resize / move (with snapping + guides + adaptive content)
  // ---------------------------------------------------------------------------
  function startDrag(type, e) {
    if (!selected || mode !== 'design') return;
    e.preventDefault(); e.stopPropagation();
    var b = currentBox(selected); var r = b.r; var cs = gcs(selected);
    drag = {
      type: type, x0: e.clientX, y0: e.clientY,
      w0: r.width, h0: r.height, left0: r.left, top0: r.top, right0: r.right, bottom: r.bottom,
      pt: b.pt, pr: b.pr, pb: b.pb, pl: b.pl,
      leftPx: (cs.position === 'static' ? 0 : px(cs.left)), topPx: (cs.position === 'static' ? 0 : px(cs.top)),
      wasStatic: cs.position === 'static',
      targets: snapTargets(selected), sel: cssPath(selected)
    };
    if (type === 'e' || type === 'se') ensureAdaptive(drag.sel, selected);
    var h = handles[type];
    if (h && h.setPointerCapture) { try { h.setPointerCapture(e.pointerId); } catch (x) {} }
    if (badgeEl) badgeEl.classList.remove('so-hidden');
    W.addEventListener('pointermove', onDragMove);
    W.addEventListener('pointerup', onDragEnd);
    W.addEventListener('pointercancel', onDragEnd);
  }

  function onDragMove(e) {
    if (!drag || !selected) return;
    var dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
    var snapOn = !e.ctrlKey;
    var sel = drag.sel;
    var gv = null, gh = null;

    if (drag.type === 'move') {
      var nl = drag.left0 + dx, nt = drag.top0 + dy;
      var nw = drag.w0, nh = drag.h0;
      var cx = nl + nw / 2, cy = nt + nh / 2, nr = nl + nw, nb = nt + nh;
      if (snapOn) {
        var cands = [{ v: nl, off: 0 }, { v: cx, off: cx - nl }, { v: nr, off: nr - nl }];
        var bx = null;
        for (var i = 0; i < cands.length; i++) { var sx = bestSnap(cands[i].v, drag.targets.xs); if (sx && (!bx || Math.abs(sx.delta) < Math.abs(bx.delta))) bx = { delta: sx.delta, guide: sx.guide }; }
        if (bx) { nl += bx.delta; gv = bx.guide; }
        var candsY = [{ v: nt }, { v: cy }, { v: nb }];
        var by = null;
        for (var j = 0; j < candsY.length; j++) { var sy = bestSnap(candsY[j].v, drag.targets.ys); if (sy && (!by || Math.abs(sy.delta) < Math.abs(by.delta))) by = { delta: sy.delta, guide: sy.guide }; }
        if (by) { nt += by.delta; gh = by.guide; }
      }
      if (drag.wasStatic) setPropSilent(sel, 'position', 'relative');
      setPropSilent(sel, 'left', Math.round(drag.leftPx + (nl - drag.left0)) + 'px');
      setPropSilent(sel, 'top', Math.round(drag.topPx + (nt - drag.top0)) + 'px');
      drawGuides(gv, gh);
      showBadge('move ' + Math.round(nl) + ', ' + Math.round(nt), e);
    }
    else if (drag.type === 'e' || drag.type === 'se') {
      var w = Math.max(8, Math.round(drag.w0 + dx));
      var right = drag.left0 + w;
      if (snapOn) { var s = bestSnap(right, drag.targets.xs); if (s) { w = Math.max(8, w + s.delta); gv = s.guide; } }
      setPropSilent(sel, 'width', w + 'px');
      if (drag.type === 'se') {
        var mh = Math.max(8, Math.round(drag.h0 + dy));
        var bot = drag.top0 + mh;
        if (snapOn) { var s2 = bestSnap(bot, drag.targets.ys); if (s2) { mh = Math.max(8, mh + s2.delta); gh = s2.guide; } }
        setPropSilent(sel, 'min-height', mh + 'px');
      }
      drawGuides(gv, gh);
      var rr = selected.getBoundingClientRect();
      showBadge(Math.round(rr.width) + ' × ' + Math.round(rr.height) + ' px', e);
    }
    else if (drag.type === 's') {
      var mh2 = Math.max(8, Math.round(drag.h0 + dy));
      var bot2 = drag.top0 + mh2;
      if (snapOn) { var s3 = bestSnap(bot2, drag.targets.ys); if (s3) { mh2 = Math.max(8, mh2 + s3.delta); gh = s3.guide; } }
      setPropSilent(sel, 'min-height', mh2 + 'px');
      drawGuides(null, gh);
      var r2 = selected.getBoundingClientRect();
      showBadge('min-height ' + Math.round(r2.height) + ' px', e);
    }
    else if (drag.type === 'pr') { var p = Math.round(clampNum(drag.pr + dx, 0, 60)); setPropSilent(sel, 'padding-right', p + 'px'); showBadge('padding-right ' + p + 'px', e); }
    else if (drag.type === 'pl') { var p2 = Math.round(clampNum(drag.pl - dx, 0, 60)); setPropSilent(sel, 'padding-left', p2 + 'px'); showBadge('padding-left ' + p2 + 'px', e); }
    else if (drag.type === 'pt') { var p3 = Math.round(clampNum(drag.pt - dy, 0, 60)); setPropSilent(sel, 'padding-top', p3 + 'px'); showBadge('padding-top ' + p3 + 'px', e); }
    else if (drag.type === 'pb') { var p4 = Math.round(clampNum(drag.pb + dy, 0, 60)); setPropSilent(sel, 'padding-bottom', p4 + 'px'); showBadge('padding-bottom ' + p4 + 'px', e); }

    renderLive(); positionOverlays();
  }
  function onDragEnd() {
    drag = null;
    if (badgeEl) badgeEl.classList.add('so-hidden');
    clearGuides();
    W.removeEventListener('pointermove', onDragMove);
    W.removeEventListener('pointerup', onDragEnd);
    W.removeEventListener('pointercancel', onDragEnd);
    saveLocal(); syncPopover(); renderInspectTab();
  }
  function setPropSilent(sel, prop, val) { styleEdits[sel] = styleEdits[sel] || {}; styleEdits[sel][prop] = val; }
  function showBadge(text, e) {
    if (!badgeEl) return;
    badgeEl.textContent = text;
    badgeEl.style.left = Math.round(e.clientX + 14) + 'px';
    badgeEl.style.top = Math.round(e.clientY - 26) + 'px';
    badgeEl.classList.remove('so-hidden');
  }

  // ---------------------------------------------------------------------------
  // Mode switching + hotkeys
  // ---------------------------------------------------------------------------
  function setMode(m) {
    mode = m;
    document.querySelectorAll('.sb-mode').forEach(function (b) { b.classList.toggle('active', b.dataset.mode === m); });
    var hint = $('mode-hint'); if (hint) hint.textContent = (m === 'test') ? 'Тест: клики/свайпы — приложению' : 'Дизайн: клик — выделение, ✥ — перемещение';
    if (m === 'test') {
      hideOverlays(); hidePopover();
      if (selected) selected.classList.remove('studio-selected');
    } else {
      if (selected) { selected.classList.add('studio-selected'); showOverlays(); showPopover(selected); positionOverlays(); }
    }
  }
  function onHotkey(e) {
    if (e.key === 'Alt' && !e.repeat) { e.preventDefault(); setMode(mode === 'design' ? 'test' : 'design'); return; }
    if (e.key === ' ' || e.code === 'Space') {
      var ae = (e.target && e.target.tagName) || (document.activeElement && document.activeElement.tagName) || '';
      if (/INPUT|TEXTAREA|SELECT/.test(ae)) return;
      e.preventDefault(); setMode(mode === 'design' ? 'test' : 'design');
    }
  }

  // ---------------------------------------------------------------------------
  // Selection
  // ---------------------------------------------------------------------------
  function clearSelection() {
    if (selected) selected.classList.remove('studio-selected');
    selected = null;
    hidePopover();
    if (frameEl) { frameEl.style.width = '0px'; frameEl.style.height = '0px'; }
    if (padFrameEl) { padFrameEl.style.width = '0px'; padFrameEl.style.height = '0px'; }
    hideOverlays();
  }
  function selectEl(el) {
    if (!el || el === D.documentElement || el === D.body) { clearSelection(); return; }
    clearSelection();
    selected = el; el.classList.add('studio-selected');
    renderInspectTab(); renderMorphTab(); renderGraphicsTab();
    ensureOverlay(); showOverlays(); showPopover(el); positionOverlays();
  }

  function onDocClick(e) {
    if (mode !== 'design') return;
    var t = e.target;
    if (t.closest && t.closest('#studio-ov-root')) return;
    var el = t;
    var orig = el.closest && el.closest('.elc-wrap');
    if (orig) { var hidden = orig.parentNode.querySelector('.elc-hidden'); if (hidden) el = hidden; }
    e.preventDefault(); e.stopPropagation();
    selectEl(el);
  }
  function onDocHover(e) {
    if (mode !== 'design') return;
    Array.prototype.forEach.call(D.querySelectorAll('.studio-hover'), function (n) { n.classList.remove('studio-hover'); });
    var t = e.target;
    if (t && t.closest && t.closest('#studio-ov-root')) return;
    if (t && t !== D.body && t !== D.documentElement) t.classList.add('studio-hover');
  }

  // ---- touch/swipe simulation in Test mode ----
  var swipe = null;
  function onTestDown(e) {
    if (mode !== 'test' || e.button !== 0) return;
    var t = e.target;
    if (t && t.closest && t.closest('input,textarea,select,button,a,[contenteditable="true"]')) return;
    swipe = { x: e.clientX, y: e.clientY, sl: W.scrollX || D.documentElement.scrollLeft || 0, st: W.scrollY || D.documentElement.scrollTop || 0, moved: false };
  }
  function onTestMove(e) {
    if (!swipe) return;
    var dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
    if (!swipe.moved && Math.abs(dx) + Math.abs(dy) > 8) swipe.moved = true;
    if (swipe.moved) { W.scrollTo(swipe.sl - dx, swipe.st - dy); e.preventDefault(); }
  }
  function onTestUp() { swipe = null; }

  function attachDoc() {
    ensureOverlay();
    D.addEventListener('click', onDocClick, true);
    D.addEventListener('mousemove', onDocHover, true);
    D.addEventListener('mousedown', onTestDown, true);
    D.addEventListener('mousemove', onTestMove, true);
    D.addEventListener('mouseup', onTestUp, true);
    W.addEventListener('scroll', function () { if (mode === 'design') positionOverlays(); }, true);
    W.addEventListener('resize', function () { if (mode === 'design') positionOverlays(); });
    D.addEventListener('keydown', onHotkey);
    var ov = D.getElementById('studio-ovl');
    if (!ov) {
      ov = D.createElement('style'); ov.id = 'studio-ovl';
      ov.textContent = '.studio-selected{outline:2px solid #f3a505 !important;outline-offset:-2px;}' +
        '.studio-hover{outline:1px dashed rgba(243,165,5,.65) !important;outline-offset:-1px;}';
      D.head.appendChild(ov);
    }
  }

  // ---------------------------------------------------------------------------
  // Tab: Inspector
  // ---------------------------------------------------------------------------
  var LEN_PROPS = [['width', 'width'], ['height', 'height'], ['padding', 'padding'], ['margin', 'margin'], ['border-radius', 'radius'], ['gap', 'gap']];
  var COLOR_PROPS = [['background-color', 'bg'], ['color', 'color'], ['border-color', 'border']];
  var MISC_PROPS = [['opacity', 'opacity'], ['box-shadow', 'shadow'], ['font-size', 'font-size'], ['font-weight', 'font-weight']];

  function getProp(el, prop) {
    var sel = cssPath(el); var stored = styleEdits[sel] && styleEdits[sel][prop];
    if (stored != null) return stored;
    try { return gcs(el)[prop] || ''; } catch (e) { return ''; }
  }
  function setProp(el, prop, val) {
    var sel = cssPath(el);
    styleEdits[sel] = styleEdits[sel] || {};
    if (val === '' || val == null) delete styleEdits[sel][prop]; else styleEdits[sel][prop] = val;
    saveLocal(); renderLive();
    if (el === selected) { positionOverlays(); syncPopover(); }
  }

  function rgbToHex(rgb) {
    if (!rgb) return '#000000';
    if (rgb.charAt(0) === '#') return rgb;
    var m = rgb.match(/rgba?\(([^)]+)\)/); if (!m) return '#000000';
    var p = m[1].split(',').map(function (x) { return parseInt(x, 10); });
    return '#' + [p[0], p[1], p[2]].map(function (x) { return ('0' + (x || 0).toString(16)).slice(-2); }).join('');
  }

  function renderInspectTab() {
    var empty = $('inspect-empty'), box = $('inspect-el');
    if (!selected) { empty.classList.remove('hidden'); box.classList.add('hidden'); return; }
    empty.classList.add('hidden'); box.classList.remove('hidden');
    var sel = cssPath(selected);
    var tag = selected.tagName.toLowerCase();
    var persistable = selected.id && pristineHtml.indexOf('id="' + selected.id + '"') >= 0;
    var html = '<div class="selector-box">' + escapeHtml(sel) + '</div>' +
      '<div class="mini">' + tag + (selected.id ? ' #' + selected.id : '') +
      ' <span class="tag ' + (selected.id ? 'sel-id' : 'sel-path') + '">' + (selected.id ? (persistable ? 'id · сохранится' : 'id вне index.html') : 'путь-селектор') + '</span></div>';
    html += '<div class="subhead">Размеры и отступы</div>';
    LEN_PROPS.forEach(function (p) { html += rowText(p[0], p[1], getProp(selected, p[0])); });
    html += '<div class="subhead">Цвета и текст</div>';
    COLOR_PROPS.forEach(function (p) { html += rowColor(p[0], p[1], getProp(selected, p[0])); });
    MISC_PROPS.forEach(function (p) {
      if (p[0] === 'font-weight') html += rowSelect('font-weight', p[1], getProp(selected, p[0]), ['300', '400', '500', '600', '700', '800', '900']);
      else html += rowText(p[0], p[1], getProp(selected, p[0]));
    });
    html += '<div class="btn-row"><button class="btn danger" id="insp-clear">Сбросить стили элемента</button></div>';
    box.innerHTML = html;
    box.querySelectorAll('[data-prop]').forEach(function (inp) {
      inp.addEventListener('input', function () { setProp(selected, inp.getAttribute('data-prop'), inp.value.trim()); });
    });
    box.querySelectorAll('[data-propc]').forEach(function (inp) {
      inp.addEventListener('input', function () {
        var prop = inp.getAttribute('data-propc');
        setProp(selected, prop, inp.value);
        var t = box.querySelector('[data-prop="' + prop + '"]'); if (t) t.value = inp.value;
      });
    });
    var clr = $('insp-clear'); if (clr) clr.addEventListener('click', function () { resetElement(selected); });
  }
  function rowText(prop, label, val) {
    return '<div class="row"><label>' + label + '</label><input type="text" data-prop="' + prop + '" value="' + escapeAttr(val) + '" placeholder="—"></div>';
  }
  function rowColor(prop, label, val) {
    var hex = rgbToHex(val);
    return '<div class="row"><label>' + label + '</label><input type="color" data-propc="' + prop + '" value="' + hex + '"><input type="text" class="cval" data-prop="' + prop + '" value="' + escapeAttr(val) + '" placeholder="—"></div>';
  }
  function rowSelect(prop, label, val, opts) {
    var o = opts.map(function (x) { return '<option' + (String(val).indexOf(x) === 0 ? ' selected' : '') + '>' + x + '</option>'; }).join('');
    return '<div class="row"><label>' + label + '</label><select data-prop="' + prop + '">' + o + '</select></div>';
  }

  // ---------------------------------------------------------------------------
  // Tab: :root variables
  // ---------------------------------------------------------------------------
  function collectRootVars() {
    var names = {};
    try {
      var sheets = D.styleSheets;
      for (var i = 0; i < sheets.length; i++) {
        var rules; try { rules = sheets[i].cssRules; } catch (e) { continue; }
        if (!rules) continue;
        for (var j = 0; j < rules.length; j++) {
          var r = rules[j];
          if (r.selectorText === ':root' && r.style) {
            for (var k = 0; k < r.style.length; k++) { var nm = r.style[k]; if (nm.indexOf('--') === 0) names[nm] = r.style.getPropertyValue(nm).trim(); }
          }
        }
      }
    } catch (e) {}
    return names;
  }
  function renderVars() {
    var list = $('vars-list'); if (!list || !D) return;
    var names = collectRootVars();
    var keys = Object.keys(names);
    if (!keys.length) { list.innerHTML = '<div class="hint">Переменные :root не найдены.</div>'; return; }
    list.innerHTML = keys.map(function (nm) {
      var cur = rootVars[nm] != null ? rootVars[nm] : names[nm];
      var isColor = /^#[0-9a-fA-F]{3,8}$/.test(cur) || /^rgb/.test(cur);
      return '<div class="row"><label>' + nm + '</label>' +
        (isColor ? '<input type="color" data-varc="' + nm + '" value="' + rgbToHex(cur) + '">' : '') +
        '<input type="text" class="cval" data-var="' + nm + '" value="' + escapeAttr(cur) + '"></div>';
    }).join('');
    list.querySelectorAll('[data-var]').forEach(function (inp) {
      inp.addEventListener('input', function () { setVar(inp.getAttribute('data-var'), inp.value.trim()); });
    });
    list.querySelectorAll('[data-varc]').forEach(function (inp) {
      inp.addEventListener('input', function () {
        var nm = inp.getAttribute('data-varc'); setVar(nm, inp.value);
        var t = list.querySelector('[data-var="' + cssQ(nm) + '"]'); if (t) t.value = inp.value;
      });
    });
  }
  function setVar(nm, val) { rootVars[nm] = val; saveLocal(); renderLive(); }

  // ---------------------------------------------------------------------------
  // Tab: Control Morpher
  // ---------------------------------------------------------------------------
  function isNumberLike(el) { return el.tagName === 'INPUT' && (el.type === 'number' || el.getAttribute('inputmode') === 'numeric' || el.getAttribute('inputmode') === 'decimal'); }
  function isSelect(el) { return el.tagName === 'SELECT'; }

  function remountControl(el) {
    if (el._elcNode && el._elcNode.parentNode) el._elcNode.parentNode.removeChild(el._elcNode);
    el._elcDone = false; el._elcNode = null; el._elcPatched = false;
    el.classList.remove('elc-hidden'); el.style.display = '';
    if (W.EndurologControls) {
      var type = el.getAttribute('data-ctl-type');
      if (el.getAttribute('data-ctl-active') === '1' && type && type !== 'number' && type !== 'select') W.EndurologControls.apply(el);
    }
  }
  function recordHtmlAttr(el, attrs) {
    var id = el.id; if (!id) return false;
    if (pristineHtml.indexOf('id="' + id + '"') < 0) return false;
    htmlEdits[id] = htmlEdits[id] || { id: id, attrs: {} };
    Object.keys(attrs).forEach(function (k) { htmlEdits[id].attrs[k] = attrs[k]; });
    saveLocal(); return true;
  }
  function renderMorphTab() {
    var empty = $('morph-empty'), form = $('morph-form');
    if (!selected || (!isNumberLike(selected) && !isSelect(selected) && selected.tagName !== 'BUTTON')) {
      empty.classList.remove('hidden'); form.classList.add('hidden'); return;
    }
    empty.classList.add('hidden'); form.classList.remove('hidden');
    var el = selected, tag = el.tagName.toLowerCase();
    var curType = el.getAttribute('data-ctl-type') || (isSelect(el) ? 'select' : (tag === 'button' ? 'button' : 'number'));
    var html = '<div class="selector-box">' + escapeHtml(cssPath(el)) + '</div>';
    if (!el.id || pristineHtml.indexOf('id="' + el.id + '"') < 0) {
      html += '<div class="hint">⚠ Этот элемент не имеет id в index.html — замена будет работать только в превью и <b>не сохранится</b> в APK.</div>';
    }
    if (isNumberLike(el)) {
      html += '<div class="subhead">Тип контрола</div><div class="seg" id="mtype">';
      [['number', 'Число'], ['range', 'Ползунок'], ['stepper', '− / +'], ['presets', 'Пресеты']].forEach(function (t) {
        html += '<button data-t="' + t[0] + '"' + (curType === t[0] ? ' class="active"' : '') + '>' + t[1] + '</button>';
      });
      html += '</div>';
      html += '<fieldset><legend>Параметры</legend>' +
        rowTextM('data-ctl-min', 'min', el.getAttribute('data-ctl-min') || el.min || '') +
        rowTextM('data-ctl-max', 'max', el.getAttribute('data-ctl-max') || el.max || '') +
        rowTextM('data-ctl-step', 'step', el.getAttribute('data-ctl-step') || el.step || '') +
        rowTextM('data-ctl-presets', 'пресеты', el.getAttribute('data-ctl-presets') || '') +
        rowTextM('data-ctl-suffix', 'единица', el.getAttribute('data-ctl-suffix') || '') +
        '<div class="mini">min/max/step — для ползунка и степпера; пресеты — через запятую; единица — подпись к значению.</div>' +
        '</fieldset>';
    } else if (isSelect(el)) {
      html += '<div class="subhead">Тип контрола</div><div class="seg" id="mtype">';
      [['select', 'Список'], ['segmented', 'Сегменты']].forEach(function (t) {
        html += '<button data-t="' + t[0] + '"' + (curType === t[0] ? ' class="active"' : '') + '>' + t[1] + '</button>';
      });
      html += '</div>';
    } else {
      html += '<div class="hint">Кнопка: тип контрола не заменяется. Используйте вкладки «Стили» и «Графика».</div>';
    }
    html += '<div class="btn-row"><button class="btn" id="mapply">Применить</button><button class="btn danger" id="mreset">Вернуть оригинал</button></div>';
    form.innerHTML = html;
    form.querySelectorAll('#mtype button').forEach(function (b) {
      b.addEventListener('click', function () { form.querySelectorAll('#mtype button').forEach(function (x) { x.classList.remove('active'); }); b.classList.add('active'); });
    });
    var apply = $('mapply'); if (apply) apply.addEventListener('click', function () { applyMorph(el); });
    var reset = $('mreset'); if (reset) reset.addEventListener('click', function () { resetMorph(el); });
  }
  function rowTextM(attr, label, val) {
    return '<div class="row"><label>' + label + '</label><input type="text" data-mattr="' + attr + '" value="' + escapeAttr(val) + '" placeholder="—"></div>';
  }
  function applyMorph(el) {
    var active = document.querySelector('#mtype button.active');
    var type = active ? active.getAttribute('data-t') : (el.getAttribute('data-ctl-type') || 'number');
    var attrs = { 'data-ctl-active': '1', 'data-ctl-type': type };
    ['data-ctl-min', 'data-ctl-max', 'data-ctl-step', 'data-ctl-presets', 'data-ctl-suffix'].forEach(function (a) {
      var inp = document.querySelector('#morph-form [data-mattr="' + a + '"]');
      var v = inp ? inp.value.trim() : (el.getAttribute(a) || '');
      if (v) attrs[a] = v;
    });
    Object.keys(attrs).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    ['data-ctl-min', 'data-ctl-max', 'data-ctl-step', 'data-ctl-presets', 'data-ctl-suffix'].forEach(function (k) { if (!attrs[k]) el.removeAttribute(k); });
    remountControl(el);
    var saved = recordHtmlAttr(el, attrs);
    if (!saved) setStatus('Применено в превью (не сохранится: нет id в index.html)', 'err');
    else setStatus('Контрол заменён. Не забудьте «Сохранить в исходники».', 'ok');
  }
  var attrsMorph = ['data-ctl-type', 'data-ctl-min', 'data-ctl-max', 'data-ctl-step', 'data-ctl-presets', 'data-ctl-suffix'];
  function resetMorph(el) {
    attrsMorph.concat(['data-ctl-active']).forEach(function (k) { el.removeAttribute(k); });
    remountControl(el);
    if (el.id && htmlEdits[el.id]) {
      attrsMorph.concat(['data-ctl-active']).forEach(function (k) { delete htmlEdits[el.id].attrs[k]; });
      saveLocal();
    }
    setStatus('Оригинальный контрол восстановлен.', 'ok');
    renderMorphTab();
  }

  // ---------------------------------------------------------------------------
  // Tab: Graphics
  // ---------------------------------------------------------------------------
  function nearestSvg(el) {
    if (el.tagName && el.tagName.toLowerCase() === 'svg') return el;
    var inner = el.querySelector && el.querySelector('svg'); if (inner) return inner;
    var p = el.closest && el.closest('svg'); return p || null;
  }
  function renderGraphicsTab() {
    var empty = $('gfx-empty'), form = $('gfx-form');
    if (!selected) { empty.classList.remove('hidden'); form.classList.add('hidden'); return; }
    var el = selected, tag = el.tagName.toLowerCase();
    var isImg = tag === 'img';
    var svg = nearestSvg(el);
    empty.classList.add('hidden'); form.classList.remove('hidden');
    var html = '<div class="selector-box">' + escapeHtml(cssPath(el)) + '</div>';
    if (isImg) {
      html += '<div class="subhead">Изображение</div>';
      html += '<img class="img-preview" src="' + escapeAttr(el.getAttribute('src') || '') + '" onerror="this.style.opacity=.3">';
      html += '<div class="mini">src: ' + escapeHtml(el.getAttribute('src') || '(пусто)') + '</div>';
      html += '<input type="file" id="gfx-img" accept="image/*" style="margin:8px 0">';
      if (!(el.id && pristineHtml.indexOf('id="' + el.id + '"') >= 0)) html += '<div class="hint">⚠ нет id в index.html — src не сохранится.</div>';
    } else if (svg) {
      html += '<div class="subhead">SVG-иконка</div><div class="mini">Заменит содержимое иконки.</div>';
      html += '<input type="file" id="gfx-svg" accept="image/svg+xml,.svg" style="margin:8px 0">';
      if (!(svg.id || (el.id && pristineHtml.indexOf('id="' + el.id + '"') >= 0))) html += '<div class="hint">⚠ у svg нет id — замена не сохранится.</div>';
    } else {
      html += '<div class="subhead">Фон панели (background-image)</div>';
      html += '<div class="swatch-preview" id="gfx-bg-preview"></div>';
      html += '<input type="file" id="gfx-bg" accept="image/*" style="margin:8px 0">';
      html += '<div class="mini">Сохраняется как CSS-правило для селектора выше.</div>';
    }
    form.innerHTML = html;
    var bgp = $('gfx-bg-preview'); if (bgp) { try { bgp.style.backgroundImage = gcs(el).backgroundImage; } catch (e) {} }
    bindFile('gfx-img', function (dataUrl, name) { uploadThen(dataUrl, name, null, function (url) { el.setAttribute('src', url); recordHtmlAttr(el, { src: url }); setStatus('Картинка обновлена: ' + url, 'ok'); }); });
    bindFile('gfx-bg', function (dataUrl, name) { uploadThen(dataUrl, name, null, function (url) { setProp(el, 'background-image', 'url("' + url + '")'); setProp(el, 'background-size', 'cover'); setProp(el, 'background-position', 'center'); renderInspectTab(); setStatus('Фон обновлён (CSS).', 'ok'); }); });
    bindFile('gfx-svg', function (dataUrl, name) { readTextFile(dataUrl, function (txt) { var inner = extractSvgInner(txt); var target = svg; if (!target.id && el.id) target = el; if (!target.id) { setStatus('Присвойте svg id в index.html', 'err'); return; } var enc = btoa(unescape(encodeURIComponent(inner))); target.setAttribute('data-studio-svg', enc); target.innerHTML = inner; recordHtmlAttr(target, { 'data-studio-svg': enc }); setStatus('SVG заменён.', 'ok'); }); });
  }
  function extractSvgInner(svgText) {
    var m = svgText.match(/<svg[^>]*>([\s\S]*)<\/svg>/i);
    return (m ? m[1] : svgText).trim();
  }
  function bindFile(id, cb) {
    var inp = $(id); if (!inp) return;
    inp.addEventListener('change', function () {
      var f = inp.files && inp.files[0]; if (!f) return;
      var r = new FileReader();
      if (/svg/.test(f.type) || /\.svg$/i.test(f.name)) { r.onload = function () { cb('text:' + r.result, f.name); }; r.readAsText(f); }
      else { r.onload = function () { cb(r.result, f.name); }; r.readAsDataURL(f); }
    });
  }
  function readTextFile(dataUrl, cb) { cb(dataUrl.replace(/^text:/, '')); }
  function uploadThen(dataUrl, name, dir, cb) {
    fetch('/api/upload-asset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name, dataBase64: dataUrl, dir: dir || 'assets' }) })
      .then(function (r) { return r.json(); }).then(function (res) { if (res.ok) cb(res.url); else setStatus('Загрузка не удалась: ' + res.error, 'err'); })
      .catch(function (e) { setStatus('Ошибка загрузки: ' + e, 'err'); });
  }

  // ---------------------------------------------------------------------------
  // Save to sources
  // ---------------------------------------------------------------------------
  function doSave() {
    var btn = $('btn-save'); btn.disabled = true; setStatus('Сохранение…');
    var css = buildCss(true);
    var edits = Object.keys(htmlEdits).map(function (k) { return htmlEdits[k]; }).filter(function (e) { return Object.keys(e.attrs || {}).length; });
    var p1 = fetch('/api/save-css', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ css: css }) }).then(function (r) { return r.json(); });
    var p2 = fetch('/api/save-html', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ edits: edits }) }).then(function (r) { return r.json(); });
    Promise.all([p1, p2]).then(function (res) {
      btn.disabled = false;
      var cssOk = res[0] && res[0].ok, htmlRes = (res[1] && res[1].edits) || [];
      var notFound = htmlRes.filter(function (x) { return String(x.status).indexOf('not_found') === 0; });
      if (cssOk && notFound.length === 0) setStatus('Сохранено: style.css + index.html ✓', 'ok');
      else if (cssOk) setStatus('CSS сохранён. HTML: ' + notFound.length + ' правок не применено (нет id).', 'err');
      else setStatus('Ошибка сохранения CSS', 'err');
      fetch('/index.html?pristine=1').then(function (r) { return r.text(); }).then(function (t) { pristineHtml = t; });
    }).catch(function (e) { btn.disabled = false; setStatus('Ошибка: ' + e, 'err'); });
  }

  // ---------------------------------------------------------------------------
  // Re-apply persisted edits after (re)load
  // ---------------------------------------------------------------------------
  function reapply() {
    if (!D) return;
    Object.keys(htmlEdits).forEach(function (id) {
      var el = D.getElementById(id); if (!el) return;
      var attrs = htmlEdits[id].attrs || {};
      Object.keys(attrs).forEach(function (k) { el.setAttribute(k, attrs[k]); });
      if (attrs['data-studio-svg']) { try { el.innerHTML = decodeURIComponent(escape(atob(attrs['data-studio-svg']))); } catch (e) {} }
      if (el.getAttribute('data-ctl-active') === '1') remountControl(el);
    });
    renderLive(); renderVars();
  }

  // ---------------------------------------------------------------------------
  // Wire UI
  // ---------------------------------------------------------------------------
  function setDevice(w, h, label) {
    var dev = $('device'); dev.style.setProperty('--sw', w + 'px'); dev.style.setProperty('--sh', h + 'px');
    $('device-label').textContent = label || (w + ' × ' + h);
  }
  document.querySelectorAll('.sb-size').forEach(function (b) {
    b.addEventListener('click', function () {
      document.querySelectorAll('.sb-size').forEach(function (x) { x.classList.remove('active'); }); b.classList.add('active');
      setDevice(+b.dataset.w, +b.dataset.h);
      setTimeout(positionPopover, 60);
    });
  });
  document.querySelectorAll('.sb-mode').forEach(function (b) { b.addEventListener('click', function () { setMode(b.dataset.mode); }); });
  document.addEventListener('keydown', onHotkey);
  $('sb-reload').addEventListener('click', function () { frame.src = '/app.html?r=' + Date.now(); });
  $('sb-clear').addEventListener('click', function () {
    if (!confirm('Сбросить все несохранённые правки студии?')) return;
    styleEdits = {}; rootVars = {}; htmlEdits = {}; adaptiveMap = {}; saveLocal();
    clearSelection(); frame.src = '/app.html?r=' + Date.now();
    setStatus('Правки сброшены.', 'ok');
  });
  $('sb-sim').addEventListener('click', function () {
    if (!W || !W.__STUDIO_MOCK__) { setStatus('Мост ещё не готов', 'err'); return; }
    var on = W.__STUDIO_MOCK__.sim.toggle();
    this.classList.toggle('on', on); this.textContent = (on ? '⏸ Симуляция: ВКЛ' : '▶ Симуляция датчиков');
  });
  $('panel-close').addEventListener('click', collapsePanel);
  $('sb-collapse').addEventListener('click', collapsePanel);
  $('panel-fab').addEventListener('click', expandPanel);
  $('btn-save').addEventListener('click', doSave);
  document.querySelectorAll('.tab').forEach(function (t) {
    t.addEventListener('click', function () {
      document.querySelectorAll('.tab').forEach(function (x) { x.classList.remove('active'); }); t.classList.add('active');
      document.querySelectorAll('.tabpane').forEach(function (p) { p.classList.toggle('active', p.dataset.pane === t.dataset.tab); });
    });
  });
  function collapsePanel() { $('panel').classList.add('closed'); $('panel-fab').classList.remove('hidden'); }
  function expandPanel() { $('panel').classList.remove('closed'); $('panel-fab').classList.add('hidden'); }

  // ---- shell popover: close / reset / drag-by-header ----
  $('qp-close').addEventListener('click', function () { hidePopover(); });
  $('qp-reset').addEventListener('click', function () { if (selected) resetElement(selected); });
  (function wirePopDrag() {
    var head = $('qp-head'); if (!head) return;
    var st = null;
    head.addEventListener('pointerdown', function (e) {
      if (e.target.closest('.qp-close') || e.target.closest('.qp-reset')) return;
      st = { x: e.clientX, y: e.clientY, l: qp.offsetLeft, t: qp.offsetTop };
      popDragged = true;
      head.setPointerCapture && head.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    head.addEventListener('pointermove', function (e) {
      if (!st) return;
      var nl = clampNum(st.l + (e.clientX - st.x), 4, window.innerWidth - qp.offsetWidth - 4);
      var nt = clampNum(st.t + (e.clientY - st.y), 4, window.innerHeight - qp.offsetHeight - 4);
      qp.style.left = nl + 'px'; qp.style.top = nt + 'px';
    });
    head.addEventListener('pointerup', function () { st = null; });
    head.addEventListener('pointercancel', function () { st = null; });
  })();
  window.addEventListener('resize', function () { if (mode === 'design') positionOverlays(); });

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------
  function escapeHtml(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function escapeAttr(s) { return String(s == null ? '' : s).replace(/"/g, '&quot;').replace(/</g, '&lt;'); }
  function cssQ(s) { return String(s).replace(/"/g, '\\"'); }

  // ---------------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------------
  loadLocal();
  fetch('/index.html?pristine=1').then(function (r) { return r.text(); }).then(function (t) { pristineHtml = t; }).catch(function () {});
  frame.addEventListener('load', function () {
    D = frame.contentDocument; W = frame.contentWindow;
    ovRoot = null; frameEl = null; padFrameEl = null; badgeEl = null; guidesEl = null; handles = {}; selected = null;
    attachDoc(); reapply(); renderVars(); setMode(mode);
    setStatus('Превью готово. ' + (mode === 'test' ? 'Режим «Тест» — клики и свайпы приложению.' : 'Режим «Дизайн» — кликайте по элементам.'));
  });
  setDevice(412, 915);
})();
