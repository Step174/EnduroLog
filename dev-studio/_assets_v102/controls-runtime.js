/*
 * EnduroLog — Controls Runtime (SHIPPED in the APK).
 *
 * Reads data-ctl-* attributes placed on inputs/selects by the Dev-Studio and
 * replaces them with richer controls (slider / stepper / presets / segmented),
 * while keeping the ORIGINAL element in the DOM (hidden). Every interaction sets
 * the original element's value and dispatches 'input' + 'change', so the existing
 * app.js handlers (autosave, validation) keep working untouched.
 *
 * No dependencies. Safe to load before or after app.js. When no element carries
 * data-ctl-active="1" this file is effectively inert.
 */
(function () {
  'use strict';

  var STYLE_ID = 'elc-runtime-style';
  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var css = [
      '.elc-wrap{display:flex;flex-direction:column;gap:6px;width:100%;}',
      '.elc-readout{display:flex;align-items:baseline;gap:4px;font-weight:800;color:var(--text,#eceae3);}',
      '.elc-readout .elc-val{font-size:22px;line-height:1;font-family:"Roboto Condensed",Arial Narrow,sans-serif;}',
      '.elc-readout .elc-suf{font-size:12px;color:var(--muted,#8f9088);text-transform:uppercase;letter-spacing:.06em;}',
      '.elc-range{-webkit-appearance:none;appearance:none;width:100%;height:8px;border-radius:999px;background:var(--line,#2f312d);outline:none;}',
      '.elc-range::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:26px;height:26px;border-radius:50%;background:var(--terra,#b8612f);border:2px solid var(--panel,#1a1b19);box-shadow:0 1px 4px rgba(0,0,0,.4);cursor:pointer;}',
      '.elc-range::-moz-range-thumb{width:24px;height:24px;border-radius:50%;background:var(--terra,#b8612f);border:2px solid var(--panel,#1a1b19);cursor:pointer;}',
      '.elc-stepper{display:flex;align-items:stretch;gap:8px;}',
      '.elc-step-btn{flex:0 0 46px;height:46px;border-radius:var(--radius,4px);border:1px solid var(--input-border,#353734);background:var(--input-bg,#131412);color:var(--text,#eceae3);font-size:24px;font-weight:800;line-height:1;cursor:pointer;user-select:none;}',
      '.elc-step-btn:active{background:var(--terra,#b8612f);color:#fff;}',
      '.elc-step-mid{flex:1;display:flex;align-items:center;justify-content:center;min-width:0;border-radius:var(--radius,4px);border:1px solid var(--input-border,#353734);background:var(--input-bg,#131412);padding:0 8px;}',
      '.elc-step-mid .elc-val{font-size:20px;font-weight:800;color:var(--text,#eceae3);}',
      '.elc-presets{display:flex;flex-wrap:wrap;gap:6px;}',
      '.elc-preset{padding:8px 12px;border-radius:999px;border:1px solid var(--input-border,#353734);background:var(--input-bg,#131412);color:var(--text,#eceae3);font-size:14px;font-weight:700;cursor:pointer;}',
      '.elc-preset.elc-on{background:var(--terra,#b8612f);color:#fff;border-color:var(--terra,#b8612f);}',
      '.elc-seg{display:flex;flex-wrap:wrap;gap:6px;}',
      '.elc-seg-btn{flex:1 1 auto;min-width:64px;padding:9px 10px;border-radius:var(--radius,4px);border:1px solid var(--input-border,#353734);background:var(--input-bg,#131412);color:var(--muted,#8f9088);font-size:13px;font-weight:700;text-align:center;cursor:pointer;text-transform:uppercase;letter-spacing:.04em;}',
      '.elc-seg-btn.elc-on{background:var(--accent-1-bg,#23281d);border-color:var(--accent-1-border,#3f4a34);color:var(--accent-1-text,#eef2e3);}'
    ].join('\n');
    var s = document.createElement('style');
    s.id = STYLE_ID; s.setAttribute('data-elc', '1'); s.textContent = css;
    (document.head || document.documentElement).appendChild(s);
  }

  function num(v, d) { var n = parseFloat(String(v).replace(',', '.')); return isFinite(n) ? n : d; }
  function emit(el) {
    try { el.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) {}
    try { el.dispatchEvent(new Event('change', { bubbles: true })); } catch (e) {}
  }
  function setValue(el, v) {
    if (el.value === v) return;
    el.value = v;
    emit(el);
  }
  function patchValueSync(el, sync) {
    if (el.__elcPatched) return;
    var proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype
      : (el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype);
    var desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (!desc || !desc.get || !desc.set) return;
    Object.defineProperty(el, 'value', {
      configurable: true,
      get: function () { return desc.get.call(this); },
      set: function (v) { desc.set.call(this, v); try { sync(); } catch (e) {} }
    });
    el.__elcPatched = true;
  }
  function buildReadout(el) {
    var wrap = document.createElement('div'); wrap.className = 'elc-wrap';
    var ro = document.createElement('div'); ro.className = 'elc-readout';
    var val = document.createElement('span'); val.className = 'elc-val';
    var suf = el.getAttribute('data-ctl-suffix');
    ro.appendChild(val);
    if (suf) { var sp = document.createElement('span'); sp.className = 'elc-suf'; sp.textContent = suf; ro.appendChild(sp); }
    wrap.appendChild(ro);
    return { wrap: wrap, val: val };
  }

  function morphRange(el) {
    var min = num(el.min, num(el.getAttribute('data-ctl-min'), 0));
    var max = num(el.max, num(el.getAttribute('data-ctl-max'), 100));
    var step = num(el.step, num(el.getAttribute('data-ctl-step'), 1));
    var r = buildReadout(el);
    var slider = document.createElement('input');
    slider.type = 'range'; slider.className = 'elc-range';
    slider.min = min; slider.max = max; slider.step = step;
    r.wrap.appendChild(slider);
    function sync() {
      var v = num(el.value, min);
      if (!isFinite(v)) v = min;
      slider.value = v; r.val.textContent = el.value === '' ? '—' : String(v);
    }
    slider.addEventListener('input', function () { r.val.textContent = slider.value; el.value = slider.value; });
    slider.addEventListener('change', function () { emit(el); });
    patchValueSync(el, sync);
    mount(el, r.wrap); sync();
  }

  function morphStepper(el) {
    var min = num(el.getAttribute('data-ctl-min'), num(el.min, -Infinity));
    var max = num(el.getAttribute('data-ctl-max'), num(el.max, Infinity));
    var step = num(el.getAttribute('data-ctl-step'), num(el.step, 1)); if (step === 0) step = 1;
    var r = buildReadout(el);
    var row = document.createElement('div'); row.className = 'elc-stepper';
    var dec = document.createElement('button'); dec.type = 'button'; dec.className = 'elc-step-btn'; dec.textContent = '−';
    var mid = document.createElement('div'); mid.className = 'elc-step-mid';
    var inc = document.createElement('button'); inc.type = 'button'; inc.className = 'elc-step-btn'; inc.textContent = '+';
    mid.appendChild(r.val); row.appendChild(dec); row.appendChild(mid); row.appendChild(inc);
    r.wrap.appendChild(row);
    // keep the raw value editable via a tiny hidden-ish input for precision
    function cur() { var v = num(el.value, 0); return isFinite(v) ? v : 0; }
    function sync() { r.val.textContent = el.value === '' ? '—' : String(el.value); }
    function bump(dir) {
      var v = cur() + dir * step;
      v = Math.min(max, Math.max(min, v));
      v = Math.round(v * 1e6) / 1e6;
      el.value = v; emit(el); sync();
    }
    dec.addEventListener('click', function () { bump(-1); });
    inc.addEventListener('click', function () { bump(1); });
    patchValueSync(el, sync);
    mount(el, r.wrap); sync();
  }

  function morphPresets(el) {
    var raw = el.getAttribute('data-ctl-presets') || '';
    var list = raw.split(',').map(function (s) { return s.trim(); }).filter(function (s) { return s.length; });
    if (!list.length) { el._elcDone = true; return; }
    var r = buildReadout(el);
    var box = document.createElement('div'); box.className = 'elc-presets';
    var btns = list.map(function (v) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'elc-preset'; b.textContent = v; b.dataset.v = v;
      b.addEventListener('click', function () { el.value = v; emit(el); sync(); });
      box.appendChild(b); return b;
    });
    r.wrap.appendChild(box);
    function sync() {
      r.val.textContent = el.value === '' ? '—' : String(el.value);
      btns.forEach(function (b) { b.classList.toggle('elc-on', String(b.dataset.v) === String(el.value)); });
    }
    patchValueSync(el, sync);
    mount(el, r.wrap); sync();
  }

  function morphSegmented(el) {
    var opts = Array.prototype.slice.call(el.options || []);
    if (!opts.length) { el._elcDone = true; return; }
    var wrap = document.createElement('div'); wrap.className = 'elc-wrap';
    var seg = document.createElement('div'); seg.className = 'elc-seg';
    var btns = opts.map(function (o) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'elc-seg-btn'; b.textContent = o.textContent.trim(); b.dataset.v = o.value;
      b.addEventListener('click', function () { el.value = o.value; emit(el); sync(); });
      seg.appendChild(b); return b;
    });
    wrap.appendChild(seg);
    function sync() { btns.forEach(function (b) { b.classList.toggle('elc-on', String(b.dataset.v) === String(el.value)); }); }
    patchValueSync(el, sync);
    mount(el, wrap); sync();
  }

  function mount(el, node) {
    el.classList.add('elc-hidden');
    el.style.display = 'none';
    if (el.nextSibling) el.parentNode.insertBefore(node, el.nextSibling);
    else el.parentNode.appendChild(node);
    el._elcNode = node;
    el._elcDone = true;
  }

  function morph(el) {
    if (!el || el._elcDone) return;
    var type = (el.getAttribute('data-ctl-type') || 'number').toLowerCase();
    try {
      if (type === 'range') morphRange(el);
      else if (type === 'stepper') morphStepper(el);
      else if (type === 'presets') morphPresets(el);
      else if (type === 'segmented') morphSegmented(el);
      else { el._elcDone = true; } // number / select / unknown -> leave native
    } catch (e) {
      console.warn('[controls-runtime] morph failed', type, e);
      el._elcDone = true;
    }
  }

  function applySvg(el) {
    if (!el || el._elcSvgDone) return;
    var enc = el.getAttribute('data-studio-svg');
    if (!enc) { el._elcSvgDone = true; return; }
    try {
      el.innerHTML = decodeURIComponent(escape(atob(enc)));
      el._elcSvgDone = true;
    } catch (e) { el._elcSvgDone = true; }
  }

  function applyAll(root) {
    injectStyle();
    var scope = root || document;
    var els = scope.querySelectorAll('[data-ctl-active="1"]');
    for (var i = 0; i < els.length; i++) morph(els[i]);
    var svgs = scope.querySelectorAll('[data-studio-svg]');
    for (var j = 0; j < svgs.length; j++) applySvg(svgs[j]);
  }

  function observe() {
    if (!window.MutationObserver) return;
    var mo = new MutationObserver(function (muts) {
      for (var i = 0; i < muts.length; i++) {
        var added = muts[i].addedNodes;
        for (var j = 0; j < added.length; j++) {
          var n = added[j];
          if (n.nodeType !== 1) continue;
          if (n.matches && n.matches('[data-ctl-active="1"]')) morph(n);
          if (n.matches && n.matches('[data-studio-svg]')) applySvg(n);
          if (n.querySelectorAll) {
            var inner = n.querySelectorAll('[data-ctl-active="1"]'); for (var k = 0; k < inner.length; k++) morph(inner[k]);
            var isvg = n.querySelectorAll('[data-studio-svg]'); for (var q = 0; q < isvg.length; q++) applySvg(isvg[q]);
          }
        }
      }
    });
    mo.observe(document.body || document.documentElement, { childList: true, subtree: true });
  }

  window.EndurologControls = { apply: morph, applyAll: applyAll };

  function boot() { applyAll(); observe(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
