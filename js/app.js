/* Maker Place — Web V1 application. */
(function () {
  'use strict';
  var S = MPStore.S, ws = function () { return S.ws; };
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtDate(iso) {
    if (!iso) return '';
    var d = new Date(iso); if (isNaN(d)) return iso;
    return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  function fmtTimeOfDay(t) {
    if (!t) return '';
    var p = t.split(':'); var h = parseInt(p[0], 10), m = p[1] || '00';
    var ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12;
    return h + ':' + m + ' ' + ap;
  }
  function fmtBytes(n) {
    if (!n && n !== 0) return '';
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  }
  function toast(msg, ms) {
    var t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(t._h); t._h = setTimeout(function () { t.classList.add('hidden'); }, ms || 3200);
  }

  var TYPES = {
    sketch: { label: 'Sketch', icon: '✎' },
    note: { label: 'Note', icon: '☰' },
    bom: { label: 'BoM', icon: '▦' },
    measurement: { label: 'Measurement', icon: '📐' },
    checklist: { label: 'Checklist', icon: '☑' },
    timeline: { label: 'Timeline', icon: '↦' },
    link: { label: 'Link', icon: '🔗' },
    code: { label: 'Code', icon: '</>' },
    reference: { label: 'Reference', icon: '📄' },
    asset: { label: 'Asset', icon: '📎' },
    model3d: { label: '3D Model', icon: '⬡' }
  };
  var STATUSES = ['Draft', 'Active', 'Done'];

  /* App release version — single source of truth. Shown at the bottom of
     Settings (with the build date) and bumped once per pushed build:
     V1 was 1.0, Queue #1 1.1, Queue #2 1.2, this Queue #3 build is 1.3.0. */
  var VERSION = '1.4.1';
  var BUILD_DATE = 'Dec 7, 2026';

  var ui = {
    panel: null,            // 'projects' | 'ideas' | 'browser' | 'calc' | 'trash' | 'settings'
    tabs: [],               // [{eid}] — a legacy pinned flag may exist in saved state; it is ignored
    activeEid: null,
    closedTabs: [],
    mainView: { kind: 'home' },   // home | project(pid) | element
    inspectorEid: null,
    inspectorOpen: false,
    projectSel: {},         // pid -> Set of eids (bulk select)
    privacyUnlocked: false,
    editorCleanup: null,
    baselines: {}           // eid -> JSON of data at open (for history snapshots)
  };

  /* ---------------- modal helpers ---------------- */
  function openModal(title, bodyHTML, actions) {
    var root = $('#modal-root');
    root.innerHTML = '<div class="modal-back"><div class="modal"><h3>' + esc(title) +
      '</h3><div class="modal-body">' + bodyHTML + '</div><div class="actions"></div></div></div>';
    var act = $('.actions', root);
    (actions || [{ label: 'Close' }]).forEach(function (a) {
      var b = document.createElement('button');
      b.textContent = a.label; if (a.cls) b.className = a.cls;
      b.addEventListener('click', function () {
        var mine = $('.modal', root);
        if (a.onClick) { if (a.onClick(mine) === false) return; }
        // Close only if this action's modal is still the current one —
        // an action that opened a follow-up modal (e.g. Create Project
        // opening the First element picker) must not have it wiped by
        // this trailing close.
        if ($('.modal', root) === mine) closeModal();
      });
      act.appendChild(b);
    });
    $('.modal-back', root).addEventListener('click', function (e) {
      if (e.target === e.currentTarget) closeModal();
    });
    return $('.modal', root);
  }
  function closeModal() { $('#modal-root').innerHTML = ''; }
  function confirmDlg(title, text, okLabel) {
    return new Promise(function (res) {
      openModal(title, '<p>' + esc(text) + '</p>', [
        { label: 'Cancel', onClick: function () { res(false); } },
        { label: okLabel || 'OK', cls: 'danger', onClick: function () { res(true); } }
      ]);
    });
  }
  function promptDlg(title, label, initial, opts) {
    opts = opts || {};
    return new Promise(function (res) {
      var m = openModal(title,
        '<label>' + esc(label) + '</label><input type="' + (opts.password ? 'password' : 'text') +
        '" id="pd-in" value="' + esc(initial || '') + '"' +
        (opts.inputmode ? ' inputmode="' + opts.inputmode + '"' : '') + '>' +
        (opts.hint ? '<p class="muted">' + esc(opts.hint) + '</p>' : ''),
        [
          { label: 'Cancel', onClick: function () { res(null); } },
          { label: opts.okLabel || 'OK', cls: 'primary', onClick: function () { res($('#pd-in', m).value); } }
        ]);
      var inp = $('#pd-in', m); if (inp) { inp.focus(); inp.select(); }
    });
  }

  /* ---------------- privacy ---------------- */
  function priv() { return ws().settings.privacy; }
  function browserRestricted() { var b = priv().browser; return b === 'disabled' || b === 'disabled_pin'; }
  function isPinVariant(v) { return /_pin$/.test(v); }
  function askPin(message) {
    if (!priv().pin) return Promise.resolve(true);
    return new Promise(function (res) {
      var m = openModal('PIN required',
        '<p>' + esc(message || 'Enter the parental PIN.') + '</p>' +
        '<input type="password" id="pin-in" inputmode="numeric" maxlength="4" autocomplete="off">' +
        '<p class="warn-text hidden" id="pin-err">Wrong PIN — try again.</p>',
        [
          { label: 'Cancel', onClick: function () { res(false); } },
          { label: 'Unlock', cls: 'primary', onClick: function () {
              if ($('#pin-in', m).value === priv().pin) { res(true); return; }
              $('#pin-err', m).classList.remove('hidden'); return false;
            } }
        ]);
      var inp = $('#pin-in', m); if (inp) inp.focus();
    });
  }
  function createPin() {
    return new Promise(function (res) {
      var m = openModal('Create PIN',
        '<p>Set a 4-digit parental PIN.</p>' +
        '<label>PIN</label><input type="password" id="pin-a" inputmode="numeric" maxlength="4">' +
        '<label>Repeat PIN</label><input type="password" id="pin-b" inputmode="numeric" maxlength="4">' +
        '<p class="warn-text hidden" id="pin-err">PINs must match and be 4 digits.</p>',
        [
          { label: 'Cancel', onClick: function () { res(false); } },
          { label: 'Set PIN', cls: 'primary', onClick: function () {
              var a = $('#pin-a', m).value, b = $('#pin-b', m).value;
              if (!/^\d{4}$/.test(a) || a !== b) { $('#pin-err', m).classList.remove('hidden'); return false; }
              priv().pin = a; MPStore.touch(); res(true);
            } }
        ]);
    });
  }
  /* Changing a restriction: if the current value is PIN-locked, ask first.
     If the new value is PIN-locked and no PIN exists, create one first. */
  function setRestriction(key, newVal) {
    var cur = priv()[key];
    var step = function () {
      if (isPinVariant(newVal) && !priv().pin) {
        return createPin().then(function (ok) { if (ok) { priv()[key] = newVal; MPStore.touch(); } });
      }
      priv()[key] = newVal; MPStore.touch();
      return Promise.resolve();
    };
    if (isPinVariant(cur) && cur !== newVal) {
      return askPin('This restriction is PIN-locked. Enter the PIN to change it.').then(function (ok) {
        if (ok) return step();
      });
    }
    return step();
  }
  function guardPermanent() {
    if (priv().pin) return askPin('Permanent deletion needs the parental PIN.');
    return Promise.resolve(true);
  }
  function uploadBlocked() { return priv().upload !== 'allowed'; }
  function extLinksBlocked() { return priv().extLinks !== 'allowed'; }
  function videoBlocked() { return priv().video !== 'allowed'; }

  function openExternal(url) {
    if (!url) return;
    if (extLinksBlocked()) { toast('External links are disabled in Privacy settings.'); return; }
    if (ws().settings.linkHandling === 'internal') {
      openPanel('browser'); setBrowserDest(url); return;
    }
    window.open(url, '_blank', 'noopener');
  }

  /* ---------------- elements ---------------- */
  function getEl(eid) { return ws().elements[eid]; }
  function homeLabel(el) {
    if (!el) return '';
    return el.home === 'idea' ? 'Idea' : ((ws().projects[el.home] || {}).name || 'Project');
  }
  function allElements() { return Object.keys(ws().elements).map(function (k) { return ws().elements[k]; }); }
  function touchEl(el) {
    el.modified = MPStore.nowISO();
    MPStore.touch();
  }
  function snapshotBaseline(el) { ui.baselines[el.id] = JSON.stringify(el.data); }
  function parkHistory(el, label) {
    var base = ui.baselines[el.id];
    if (base && base !== JSON.stringify(el.data)) {
      el.history = el.history || [];
      el.history.push({ at: MPStore.nowISO(), label: label || 'Snapshot', data: JSON.parse(base) });
    }
    snapshotBaseline(el);
  }
  function newElementData(type) {
    switch (type) {
      case 'sketch': return {
        template: 'dots', pxPerMm: 3, unitMm: 10, _smoothV2: true,
        titleBlock: { sheet: '', rev: '' }, activeLayerId: 'lay-1',
        layers: [{ id: 'lay-1', name: 'Layer 1', visible: true, locked: false, items: [] }]
      };
      case 'note': return { text: '' };
      case 'bom': return { rows: [], countInTotal: { 'To buy': true, 'Ordered': true, 'Have': true, 'N/A': false, 'Optional': false } };
      case 'measurement': return { rows: [] };
      case 'checklist': return { items: [] };
      case 'timeline': return { entries: [] };
      case 'link': return { url: '', note: '' };
      case 'code': return { language: 'javascript', code: '' };
      case 'reference': return { url: '', text: '' };
      case 'asset': return { fileName: '', fileType: '', fileSize: 0, assetFile: null, dataUrl: null };
      case 'model3d': return { fileName: '', fileSize: 0, assetFile: null, dataUrl: null, note: '' };
    }
    return {};
  }
  function createElement(type, home, opts) {
    opts = opts || {};
    var el = {
      id: MPStore.uid('el'), type: type,
      title: opts.title || ('Untitled ' + TYPES[type].label),
      version: opts.version || 'v1', status: 'Draft', tags: [],
      created: MPStore.nowISO(), modified: MPStore.nowISO(),
      home: home, description: '', data: newElementData(type), history: []
    };
    ws().elements[el.id] = el;
    MPStore.touch();
    return el;
  }
  function deleteElementToTrash(el) {
    parkHistory(el, 'Before delete');
    ws().trash.push({ kind: 'element', at: MPStore.nowISO(), element: MPStore.deepCopy(el) });
    delete ws().elements[el.id];
    closeTab(el.id, true);
    if (ui.inspectorEid === el.id) { ui.inspectorEid = null; ui.inspectorOpen = false; renderInspector(); }
    MPStore.touch();
  }

  /* ---------------- measurement resolution ---------------- */
  function measurementTables() {
    return allElements().filter(function (e) { return e.type === 'measurement'; });
  }
  /* Returns {lookup: normKey-> {value|error}, tables: eid->results} */
  function computeMeasurements() {
    var tables = measurementTables();
    var results = {}, lookup = {};
    function buildLookup() {
      lookup = {};
      tables.forEach(function (t) {
        var res = results[t.id] || {};
        (t.data.rows || []).forEach(function (r) {
          var key = MPFormula.normKey(r.name);
          var full = MPFormula.normKey(t.title + '.' + r.name);
          var entry = res[key];
          if (entry) {
            if (!(key in lookup)) lookup[key] = entry;
            lookup[full] = entry;
          }
        });
      });
    }
    function external(key) {
      var e = lookup[key];
      if (!e) return undefined;
      if (e.error) { var err = new Error(e.error); err.code = e.code || 'unknown'; throw err; }
      return e.value;
    }
    tables.forEach(function (t) {
      results[t.id] = MPFormula.evaluateTable(t.data.rows || [], t.title, null);
    });
    buildLookup();
    tables.forEach(function (t) {
      results[t.id] = MPFormula.evaluateTable(t.data.rows || [], t.title, external);
    });
    buildLookup();
    return { lookup: lookup, tables: results };
  }
  function resolveFormulaValue(expr) {
    var ctx = computeMeasurements();
    try {
      var v = MPFormula.evaluate(expr, function (name) {
        var e = ctx.lookup[MPFormula.normKey(name)];
        if (!e) { var err = new Error('Unknown measurement "' + name + '"'); err.code = 'unknown'; throw err; }
        if (e.error) { var err2 = new Error(e.error); err2.code = e.code || 'unknown'; throw err2; }
        return e.value;
      });
      return { value: v, error: null };
    } catch (err) { return { value: null, error: err.message }; }
  }
  function qtyValue(qtyStr) {
    var s = String(qtyStr == null ? '' : qtyStr).trim();
    if (s === '') return { value: null, error: 'Empty' };
    if (/^-?[0-9]*\.?[0-9]+$/.test(s)) return { value: parseFloat(s), error: null };
    var expr = s.charAt(0) === '=' ? s.slice(1) : s;
    return resolveFormulaValue(expr);
  }
  /* Who references measurement row `rowName` of table element `tableEl`? */
  function usedBy(tableEl, rowName) {
    var out = [];
    var bare = MPFormula.normKey(rowName);
    var full = MPFormula.normKey(tableEl.title + '.' + rowName);
    function refsHit(expr) {
      return MPFormula.extractRefs(expr || '').some(function (r) {
        var k = MPFormula.normKey(r); return k === bare || k === full;
      });
    }
    allElements().forEach(function (e) {
      if (e.type === 'measurement') {
        (e.data.rows || []).forEach(function (r) {
          if (e.id === tableEl.id && MPFormula.normKey(r.name) === bare) return;
          if (refsHit(r.value)) out.push('Formula in ' + r.name + ' (' + e.title + ')');
        });
      } else if (e.type === 'bom') {
        (e.data.rows || []).forEach(function (r, i) {
          if (typeof r.qty === 'string' && refsHit(r.qty.replace(/^=/, ''))) {
            out.push('BoM row "' + (r.item || ('#' + (i + 1))) + '" (' + e.title + ')');
          }
        });
      } else if (e.type === 'sketch') {
        (e.data.layers || []).forEach(function (lay) {
          (lay.items || []).forEach(function (it) {
            if (it.kind === 'dim' && it.ref && (MPFormula.normKey(it.ref) === bare || MPFormula.normKey(it.ref) === full)) {
              out.push('Dimension stamp (' + e.title + ')');
            }
          });
        });
      }
    });
    return out;
  }

  /* ---------------- chrome ---------------- */
  function renderStatus() {
    var st = MPStore.statusInfo();
    var parts = [];
    if (st.mode === 'folder') parts.push('Storage: Folder "' + esc(st.folderName) + '"');
    else if (S.pendingFolder) parts.push('Storage: This browser — <a href="#" id="st-reconnect">reconnect folder "' + esc(S.pendingFolder.name) + '"</a>');
    else parts.push('Storage: This browser' + (st.fsSupported ? '' : ' (folder access not supported here)'));
    parts.push('Last saved: ' + (st.lastSavedAt ? st.lastSavedAt.toLocaleTimeString() : '—'));
    if (st.conflictNote) parts.push('<span class="conflict">⚠ ' + esc(st.conflictNote) + '</span>');
    $('#statusline').innerHTML = parts.join('<span>·</span>');
    var rc = $('#st-reconnect');
    if (rc) rc.addEventListener('click', function (e) {
      e.preventDefault();
      MPStore.reconnectFolder().then(function () { renderAll(); toast('Folder connected.'); })
        .catch(function (err) { toast(err.message); });
    });
  }
  var RAIL = [
    { id: 'projects', label: 'Projects', icon: '🗂' },
    { id: 'ideas', label: 'Ideas', icon: '💡' },
    { id: 'browser', label: 'Browser', icon: '🌐' },
    { id: 'calc', label: 'Calc', icon: '🧮' },
    { id: 'conv', label: 'Conv', icon: '🔁' },
    { id: 'trash', label: 'Trash', icon: '🗑' },
    { id: 'settings', label: 'Settings', icon: '⚙' }
  ];
  function renderRail() {
    var rail = $('#rail');
    rail.innerHTML = '';
    RAIL.forEach(function (r) {
      if (r.id === 'browser' && browserRestricted()) return;
      if (r.id === 'trash') { var sp = document.createElement('div'); sp.className = 'spacer'; rail.appendChild(sp); }
      var b = document.createElement('button');
      b.innerHTML = '<span class="ic">' + r.icon + '</span>' + esc(r.label);
      if (ui.panel === r.id) b.className = 'active';
      b.addEventListener('click', function () { openPanel(ui.panel === r.id ? null : r.id); });
      rail.appendChild(b);
    });
  }
  function renderTabs() {
    var bar = $('#tabbar');
    bar.innerHTML = '';
    ui.tabs.forEach(function (t) {
      var el = getEl(t.eid); if (!el) return;
      var d = document.createElement('div');
      d.className = 'tab' + (ui.activeEid === t.eid && ui.mainView.kind === 'element' ? ' active' : '');
      d.innerHTML = '<span class="type-ic">' + TYPES[el.type].icon + '</span>' +
        '<span class="tab-title" title="' + esc(el.title) + '">' + esc(el.title) + '</span>' +
        '<span class="badge">' + esc(homeLabel(el)) + '</span>' +
        '<button class="x" title="Close tab">×</button>';
      d.addEventListener('click', function (e) {
        if (e.target.closest('.x')) return;
        activateTab(t.eid);
      });
      $('.x', d).addEventListener('click', function () { closeTab(t.eid); });
      bar.appendChild(d);
    });
  }
  function activateTab(eid) {
    var el = getEl(eid); if (!el) return;
    ui.mainView = { kind: 'element', id: eid };
    ui.activeEid = eid;
    // Every element opens with Properties closed; the header's Properties
    // button (or the inspector's own callers) opens it on request.
    ui.inspectorEid = eid; ui.inspectorOpen = false;
    snapshotBaseline(el);
    var rec = ws().recent.filter(function (r) { return r !== eid; });
    rec.unshift(eid); ws().recent = rec.slice(0, 12);
    renderTabs(); renderMain(); renderInspector();
    syncPanelSelection();
  }
  function openElement(eid) {
    if (!getEl(eid)) return;
    if (!ui.tabs.some(function (t) { return t.eid === eid; })) ui.tabs.push({ eid: eid, pinned: false });
    activateTab(eid);
  }
  function closeTab(eid, silent) {
    var idx = ui.tabs.findIndex(function (t) { return t.eid === eid; });
    if (idx < 0) return;
    var el = getEl(eid);
    if (el) parkHistory(el, 'Snapshot');
    ui.tabs.splice(idx, 1);
    if (!silent) ui.closedTabs.push(eid);
    if (ui.activeEid === eid) {
      ui.activeEid = null;
      var next = ui.tabs[ui.tabs.length - 1];
      if (next) { activateTab(next.eid); return; }
      ui.mainView = { kind: 'home' };
      renderTabs(); renderMain();
    } else renderTabs();
    MPStore.touch();
  }
  function reopenClosed() {
    while (ui.closedTabs.length) {
      var eid = ui.closedTabs.pop();
      if (getEl(eid)) { openElement(eid); return; }
    }
    toast('No closed tab to reopen.');
  }

  /* ---------------- panels ---------------- */
  function openPanel(id) {
    // A broken-out tool lives in its float; its rail button just focuses it.
    if (id && floats[id]) { bringFloatFront(id); return; }
    ui.panel = id;
    renderRail(); renderPanel();
  }
  function renderPanelContent(id, p) {
    if (id === 'projects') renderProjectsPanel(p);
    else if (id === 'ideas') renderIdeasPanel(p);
    else if (id === 'browser') renderBrowserPanel(p);
    else if (id === 'calc') renderCalcPanel(p);
    else if (id === 'conv') renderConvPanel(p);
    else if (id === 'trash') renderTrashPanel(p);
    else if (id === 'settings') renderSettingsPanel(p);
  }
  function renderPanel() {
    var p = $('#panel');
    if (!ui.panel) { p.classList.add('hidden'); p.innerHTML = ''; return; }
    p.classList.remove('hidden');
    renderPanelContent(ui.panel, p);
    if (ui.panel === 'projects' || ui.panel === 'ideas') attachPanelResize(p);
  }
  /* Drag handle on the Projects/Ideas panel edge: the width is remembered
     in settings and applied through the --panel-w variable, so the main
     area (and the sketch canvas, via its ResizeObserver) adjusts live.
     With the rail on the right the handle flips side and the drag sign
     reverses with it. */
  function attachPanelResize(p) {
    var handle = document.createElement('div');
    handle.className = 'panel-resize';
    handle.title = 'Drag to resize panel';
    p.appendChild(handle);
    handle.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      var pos = ws().settings.railPos === 'right' ? 'right' : 'left';
      var startX = e.clientX;
      var startW = ws().settings.panelWidth || 292;
      var cur = startW;
      handle.classList.add('dragging');
      var move = function (ev) {
        var d = pos === 'right' ? startX - ev.clientX : ev.clientX - startX;
        cur = Math.min(520, Math.max(220, startW + d));
        document.documentElement.style.setProperty('--panel-w', cur + 'px');
      };
      var up = function () {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        handle.classList.remove('dragging');
        ws().settings.panelWidth = cur;
        MPStore.touch();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
  }

  /* ---------------- floating (broken-out) tool windows ----------------
     Browser and Calc can break out of the side panel into a floating
     window inside the app. The panel renderers render into whichever
     host element they are given, so the tool works identically in both
     places. Closing the float docks the tool back into its panel. */
  var floats = {};   // tool id -> {win, body}
  var floatZ = 41;
  var FLOAT_DEFAULTS = {
    browser: { x: 130, y: 84, w: 470, h: 540 },
    calc: { x: 210, y: 104, w: 360, h: 540 },
    conv: { x: 280, y: 124, w: 370, h: 560 }
  };
  function floatPos(id) {
    var d = FLOAT_DEFAULTS[id] || { x: 120, y: 90, w: 400, h: 480 };
    var s = (ws().settings.floats || {})[id] || {};
    var p = {
      x: typeof s.x === 'number' ? s.x : d.x, y: typeof s.y === 'number' ? s.y : d.y,
      w: typeof s.w === 'number' ? s.w : d.w, h: typeof s.h === 'number' ? s.h : d.h
    };
    p.w = Math.min(p.w, Math.max(280, window.innerWidth - 16));
    p.h = Math.min(p.h, Math.max(220, window.innerHeight - 16));
    p.x = Math.max(0, Math.min(p.x, window.innerWidth - 60));
    p.y = Math.max(0, Math.min(p.y, window.innerHeight - 40));
    return p;
  }
  function saveFloatPos(id, win) {
    var st = ws().settings;
    st.floats = st.floats || {};
    st.floats[id] = {
      x: parseInt(win.style.left, 10) || 0, y: parseInt(win.style.top, 10) || 0,
      w: win.offsetWidth, h: win.offsetHeight
    };
    MPStore.touch();
  }
  function bringFloatFront(id) {
    var f = floats[id];
    if (f) f.win.style.zIndex = ++floatZ;
  }
  function breakOut(id) {
    if (floats[id]) { bringFloatFront(id); return; }
    if (ui.panel === id) { ui.panel = null; renderRail(); renderPanel(); }
    var label = (RAIL.filter(function (r) { return r.id === id; })[0] || {}).label || id;
    var pos = floatPos(id);
    var win = document.createElement('div');
    win.className = 'float-win';
    win.style.left = pos.x + 'px'; win.style.top = pos.y + 'px';
    win.style.width = pos.w + 'px'; win.style.height = pos.h + 'px';
    win.style.zIndex = ++floatZ;
    win.innerHTML = '<div class="float-head"><span>' + esc(label) + '</span>' +
      '<button class="small" title="Close — back to the panel">×</button></div>' +
      '<div class="float-body"></div><div class="float-resize" title="Drag to resize"></div>';
    var body = $('.float-body', win);
    body.setAttribute('data-float', id);
    $('#float-root').appendChild(win);
    floats[id] = { win: win, body: body };
    renderPanelContent(id, body);
    $('.float-head button', win).addEventListener('click', function () { closeFloat(id); });
    $('.float-head', win).addEventListener('pointerdown', function (e) {
      if (e.target.closest('button')) return;
      e.preventDefault();
      bringFloatFront(id);
      var sx = e.clientX - win.offsetLeft, sy = e.clientY - win.offsetTop;
      var move = function (ev) {
        win.style.left = Math.max(0, Math.min(window.innerWidth - 60, ev.clientX - sx)) + 'px';
        win.style.top = Math.max(0, Math.min(window.innerHeight - 40, ev.clientY - sy)) + 'px';
      };
      var up = function () {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        saveFloatPos(id, win);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
    $('.float-resize', win).addEventListener('pointerdown', function (e) {
      e.preventDefault(); e.stopPropagation();
      bringFloatFront(id);
      var sx = e.clientX, sy = e.clientY, sw = win.offsetWidth, sh = win.offsetHeight;
      var move = function (ev) {
        win.style.width = Math.max(280, sw + ev.clientX - sx) + 'px';
        win.style.height = Math.max(220, sh + ev.clientY - sy) + 'px';
      };
      var up = function () {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        saveFloatPos(id, win);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
    win.addEventListener('pointerdown', function () { bringFloatFront(id); });
  }
  function closeFloat(id) {
    var f = floats[id];
    if (!f) return;
    f.win.remove();
    delete floats[id];
    openPanel(id); // the tool's content returns to its panel
  }
  /* Re-render a tool wherever it currently lives (panel or float). */
  function renderTool(id) {
    if (floats[id]) renderPanelContent(id, floats[id].body);
    else if (ui.panel === id) renderPanel();
  }
  function elementListItem(el, opts) {
    opts = opts || {};
    var d = document.createElement('div');
    d.className = 'list-item card' + (opts.selected ? ' selected' : '');
    d.setAttribute('data-eid', el.id);
    d.innerHTML =
      (opts.checkbox ? '<input type="checkbox" class="bulk-chk" ' + (opts.checked ? 'checked' : '') + '>' : '') +
      '<span class="type-ic">' + TYPES[el.type].icon + '</span>' +
      '<span class="grow"><span class="t">' + esc(el.title) + '</span><br>' +
      '<span class="meta">' + TYPES[el.type].label + ' · ' + esc(el.version) + ' · ' + esc(el.status) +
      ' · ' + fmtDate(el.modified) + '</span></span>';
    d.addEventListener('click', function (e) {
      if (e.target.closest('.bulk-chk')) return;
      if (opts.onClick) opts.onClick(el); else openElement(el.id);
    });
    var chk = $('.bulk-chk', d);
    if (chk) chk.addEventListener('change', function () { if (opts.onCheck) opts.onCheck(el, chk.checked); });
    return d;
  }
  /* Tile selection (Queue #5 item 4): the Projects and Ideas panels
     mark the tile for whatever is currently open — the project view,
     or an open element (its project in the Projects panel, the idea
     itself in the Ideas panel). One selected tile per panel. The
     renderers paint it from this derivation; syncPanelSelection()
     refreshes it in place when the open target changes without a
     panel re-render (tab switches, tile taps). The .selected style is
     the existing list-item treatment — an accent outline, and in the
     E Ink theme the filled black marker with white text. */
  function selectedProjectPid() {
    if (ui.mainView.kind === 'project') return ui.mainView.id;
    if (ui.mainView.kind === 'element') {
      var el = getEl(ui.mainView.id);
      if (el && el.home !== 'idea') return el.home;
    }
    return null;
  }
  function selectedIdeaEid() {
    if (ui.mainView.kind === 'element') {
      var el = getEl(ui.mainView.id);
      if (el && el.home === 'idea') return el.id;
    }
    return null;
  }
  function syncPanelSelection() {
    var panel = $('#panel'); if (!panel) return;
    var pid = selectedProjectPid(), eid = selectedIdeaEid();
    $$('.list-item[data-pid]', panel).forEach(function (d) {
      d.classList.toggle('selected', d.getAttribute('data-pid') === pid);
    });
    $$('.list-item[data-eid]', panel).forEach(function (d) {
      d.classList.toggle('selected', d.getAttribute('data-eid') === eid);
    });
  }
  function renderProjectsPanel(p) {
    p.innerHTML = '<h2>Projects</h2>' +
      '<button class="primary" id="np-btn" style="width:100%;margin-bottom:0.6rem">+ New Project</button>' +
      '<div id="proj-list"></div><h2 style="margin-top:1rem">Open</h2>' +
      '<div class="row"><button class="small" id="open-recent">Recent</button>' +
      '<button class="small" id="open-bytype">Elements by type</button></div>';
    $('#np-btn', p).addEventListener('click', function () { newProjectFlow(null); });
    $('#open-recent', p).addEventListener('click', openRecentDlg);
    $('#open-bytype', p).addEventListener('click', openByTypeDlg);
    var list = $('#proj-list', p);
    if (!ws().projectOrder.length) list.innerHTML = '<p class="muted">No projects yet.</p>';
    ws().projectOrder.slice().sort(function (a, b) {
      return projectRecency(b).localeCompare(projectRecency(a));
    }).forEach(function (pid) {
      var pr = ws().projects[pid]; if (!pr) return;
      var count = allElements().filter(function (e) { return e.home === pid; }).length;
      var d = document.createElement('div');
      d.className = 'list-item card' + (pid === selectedProjectPid() ? ' selected' : '');
      d.setAttribute('data-pid', pid);
      d.innerHTML = '<span class="type-ic">🗂</span><span class="grow"><span class="t">' + esc(pr.name) +
        '</span><br><span class="meta">' + count + ' elements · ' + esc(pr.status) + '</span></span>';
      d.addEventListener('click', function () { showProject(pid); });
      list.appendChild(d);
    });
  }
  function renderIdeasPanel(p) {
    p.innerHTML = '<h2>Ideas</h2>' +
      '<button class="primary" id="ni-btn" style="width:100%;margin-bottom:0.6rem">+ New Idea</button>' +
      '<input type="search" id="idea-q" placeholder="Search ideas…" style="width:100%;margin-bottom:0.5rem">' +
      '<div id="idea-list"></div>';
    $('#ni-btn', p).addEventListener('click', function () { typePicker(function (t) {
      var el = createElement(t, 'idea'); openElement(el.id);
      openPanel(null); // a fresh idea opens as a tab; the Ideas panel steps aside
    }); });
    var draw = function () {
      var q = ($('#idea-q', p).value || '').toLowerCase();
      var list = $('#idea-list', p); list.innerHTML = '';
      var ideas = allElements().filter(function (e) { return e.home === 'idea'; })
        .filter(function (e) {
          return !q || e.title.toLowerCase().indexOf(q) >= 0 ||
            e.tags.join(' ').toLowerCase().indexOf(q) >= 0 || e.type.indexOf(q) >= 0;
        })
        .sort(function (a, b) { return (b.modified || '').localeCompare(a.modified || ''); });
      if (!ideas.length) list.innerHTML = '<p class="muted">No ideas.</p>';
      ideas.forEach(function (el) {
        list.appendChild(elementListItem(el, { selected: el.id === selectedIdeaEid() }));
      });
    };
    $('#idea-q', p).addEventListener('input', draw);
    draw();
  }
  function renderTrashPanel(p) {
    p.innerHTML = '<h2>Trash</h2><div id="trash-list"></div>' +
      '<button class="danger" id="empty-trash" style="margin-top:0.5rem">Empty Trash</button>' +
      '<p class="muted">Empty Trash is the only permanent delete.</p>';
    var list = $('#trash-list', p);
    if (!ws().trash.length) list.innerHTML = '<p class="muted">Trash is empty.</p>';
    ws().trash.forEach(function (entry, idx) {
      var name = entry.kind === 'element' ? entry.element.title : entry.project.name;
      var kind = entry.kind === 'element' ? TYPES[entry.element.type].label : 'Project';
      var d = document.createElement('div');
      d.className = 'card';
      d.innerHTML = '<strong>' + esc(name) + '</strong><br><span class="meta muted">' + kind +
        ' · deleted ' + fmtDate(entry.at) + '</span><div class="row" style="margin-top:0.4rem">' +
        '<button class="small" data-a="restore">Restore</button>' +
        '<button class="small danger" data-a="forever">Delete forever</button></div>';
      $('[data-a="restore"]', d).addEventListener('click', function () { restoreTrash(idx); });
      $('[data-a="forever"]', d).addEventListener('click', function () {
        guardPermanent().then(function (ok) {
          if (!ok) return;
          confirmDlg('Delete forever', '"' + name + '" will be permanently deleted.', 'Delete forever')
            .then(function (yes) { if (yes) { ws().trash.splice(idx, 1); MPStore.touch(); renderPanel(); } });
        });
      });
      list.appendChild(d);
    });
    $('#empty-trash', p).addEventListener('click', function () {
      if (!ws().trash.length) return;
      guardPermanent().then(function (ok) {
        if (!ok) return;
        confirmDlg('Empty Trash', 'Everything in Trash will be permanently deleted.', 'Empty Trash')
          .then(function (yes) { if (yes) { ws().trash = []; MPStore.touch(); renderPanel(); } });
      });
    });
  }
  function restoreTrash(idx) {
    var entry = ws().trash[idx]; if (!entry) return;
    if (entry.kind === 'element') {
      ws().elements[entry.element.id] = entry.element;
    } else {
      ws().projects[entry.project.id] = entry.project;
      if (ws().projectOrder.indexOf(entry.project.id) < 0) ws().projectOrder.push(entry.project.id);
      (entry.elements || []).forEach(function (e) { ws().elements[e.id] = e; });
    }
    ws().trash.splice(idx, 1);
    MPStore.touch(); renderPanel(); toast('Restored.');
  }

  /* ---------------- creation flows ---------------- */
  function typePicker(cb, title) {
    var html = '<div class="row">' + Object.keys(TYPES).map(function (t) {
      return '<button data-t="' + t + '" style="min-width:30%">' + TYPES[t].icon + ' ' + TYPES[t].label + '</button>';
    }).join('') + '</div>';
    var m = openModal(title || 'Choose element type', html, [{ label: 'Cancel' }]);
    $$('button[data-t]', m).forEach(function (b) {
      b.addEventListener('click', function () { closeModal(); cb(b.getAttribute('data-t')); });
    });
  }
  function newProjectFlow(firstIdeaEl) {
    var submitted = false; // Enter and the button can race; create once.
    function doCreate() {
      if (submitted) return false;
      var name = $('#np-name', m).value.trim();
      if (!name) { toast('A project needs a name.'); return false; }
      submitted = true;
      var pid = MPStore.uid('proj');
      ws().projects[pid] = {
        id: pid, name: name, status: $('#np-status', m).value,
        description: $('#np-desc', m).value, created: MPStore.nowISO(),
        modified: MPStore.nowISO(), nextAction: ''
      };
      ws().projectOrder.push(pid);
      MPStore.touch();
      if (ui.panel) renderPanel(); // the new project shows in the panel list at once
      if (firstIdeaEl) {
        firstIdeaEl.home = pid; touchEl(firstIdeaEl);
        showProject(pid); openElement(firstIdeaEl.id);
      } else {
        showProject(pid);
        firstElementPicker(pid);
      }
      return true;
    }
    var m = openModal('New Project',
      '<label>Project name (required)</label><input type="text" id="np-name">' +
      '<label>Status</label><select id="np-status">' + STATUSES.map(function (s) { return '<option>' + s + '</option>'; }).join('') + '</select>' +
      '<label>Description</label><textarea id="np-desc" rows="2"></textarea>' +
      (firstIdeaEl ? '<p class="muted">"' + esc(firstIdeaEl.title) + '" becomes the first element.</p>' : ''),
      [
        { label: 'Cancel' },
        { label: 'Create Project', cls: 'primary', onClick: function () {
            return doCreate() ? undefined : false;
          } }
      ]);
    // Queue #5 item 3: Enter in the name field (or on the status
    // select) creates the project, same as the Create button. The
    // description textarea keeps Enter as a newline.
    [$('#np-name', m), $('#np-status', m)].forEach(function (inp) {
      if (!inp) return;
      inp.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        // Close only if the New Project modal is still current — on
        // success doCreate may have opened the First element picker.
        if (doCreate() && $('.modal', $('#modal-root')) === m) closeModal();
      });
    });
    $('#np-name', m).focus();
  }
  function firstElementPicker(pid) {
    var html = '<p class="muted">Put any element in first, or start blank.</p><div class="row">' +
      '<button data-t="__canvas">✎ Current Canvas</button>' +
      Object.keys(TYPES).map(function (t) {
        return '<button data-t="' + t + '">' + TYPES[t].icon + ' ' + TYPES[t].label + '</button>';
      }).join('') + '<button data-t="__blank">Blank</button></div>';
    var m = openModal('First element', html, [{ label: 'Skip' }]);
    $$('button[data-t]', m).forEach(function (b) {
      b.addEventListener('click', function () {
        var t = b.getAttribute('data-t'); closeModal();
        if (t === '__blank') return;
        if (t === '__canvas') {
          var cur = getEl(ui.activeEid);
          if (cur && cur.type === 'sketch' && cur.home === 'idea') { cur.home = pid; touchEl(cur); openElement(cur.id); return; }
          t = 'sketch';
        }
        var el = createElement(t, pid); openElement(el.id);
      });
    });
  }
  function showProject(pid) {
    ui.mainView = { kind: 'project', id: pid };
    ui.activeEid = null;
    renderTabs(); renderMain();
    syncPanelSelection();
  }
  function openRecentDlg() {
    var items = ws().recent.map(getEl).filter(Boolean);
    if (!items.length) { toast('Nothing recent yet.'); return; }
    var m = openModal('Open Recent', '<div id="rec-list"></div>', [{ label: 'Close' }]);
    items.forEach(function (el) {
      $('#rec-list', m).appendChild(elementListItem(el, { onClick: function () { closeModal(); openElement(el.id); } }));
    });
  }
  function openByTypeDlg() {
    var html = Object.keys(TYPES).map(function (t) {
      var els = allElements().filter(function (e) { return e.type === t; });
      if (!els.length) return '';
      return '<h4>' + TYPES[t].icon + ' ' + TYPES[t].label + '</h4>' + els.map(function (e) {
        return '<div><button class="small" data-eid="' + e.id + '">' + esc(e.title) + '</button> ' +
          '<span class="muted">' + esc(homeLabel(e)) + ' · ' + esc(e.version) + ' · ' + fmtDate(e.modified) + '</span></div>';
      }).join('');
    }).join('');
    var m = openModal('Open Element by type', html || '<p class="muted">No elements yet.</p>', [{ label: 'Close' }]);
    $$('button[data-eid]', m).forEach(function (b) {
      b.addEventListener('click', function () { closeModal(); openElement(b.getAttribute('data-eid')); });
    });
  }

  /* ---------------- home + project views ---------------- */
  function renderMain() {
    if (ui.editorCleanup) { try { ui.editorCleanup(); } catch (e) {} ui.editorCleanup = null; }
    var main = $('#main');
    if (ui.mainView.kind === 'element') {
      var el = getEl(ui.mainView.id);
      if (!el) { ui.mainView = { kind: 'home' }; renderHome(main); return; }
      renderEditor(main, el);
    } else if (ui.mainView.kind === 'project') renderProjectView(main, ui.mainView.id);
    else renderHome(main);
  }
  function renderHome(main) {
    var recent = ws().recent.map(getEl).filter(Boolean).slice(0, 6);
    main.innerHTML = '<h2 style="margin-top:0">Home</h2>' +
      '<div class="card"><strong>Continue</strong><div id="home-recent" style="margin-top:0.5rem"></div></div>' +
      '<div class="card"><strong>Projects</strong><div id="home-projects" style="margin-top:0.5rem"></div></div>' +
      '<p class="muted">Tip: Ctrl+K searches everything. The app opens on a blank canvas idea — use the Ideas panel for a fresh sketch.</p>';
    var rl = $('#home-recent', main);
    if (!recent.length) rl.innerHTML = '<span class="muted">Nothing yet — open the Ideas panel and start a sketch.</span>';
    recent.forEach(function (el) { rl.appendChild(elementListItem(el)); });
    var pl = $('#home-projects', main);
    if (!ws().projectOrder.length) pl.innerHTML = '<span class="muted">No projects yet.</span>';
    ws().projectOrder.forEach(function (pid) {
      var pr = ws().projects[pid]; if (!pr) return;
      var d = document.createElement('div');
      d.className = 'list-item card';
      d.innerHTML = '<span class="type-ic">🗂</span><span class="grow"><span class="t">' + esc(pr.name) +
        '</span><br><span class="meta">' + esc(pr.status) + (pr.nextAction ? ' · next: ' + esc(pr.nextAction) : '') + '</span></span>';
      d.addEventListener('click', function () { showProject(pid); });
      pl.appendChild(d);
    });
  }
  function renderProjectView(main, pid) {
    var pr = ws().projects[pid];
    if (!pr) { ui.mainView = { kind: 'home' }; renderHome(main); return; }
    var els = allElements().filter(function (e) { return e.home === pid; });
    var sel = ui.projectSel[pid] || (ui.projectSel[pid] = {});
    main.innerHTML =
      '<div class="row spread"><h2 style="margin:0">' + esc(pr.name) + '</h2>' +
      '<span class="row"><button class="small" id="pv-add">+ Element</button>' +
      '<button class="small" id="pv-import">Import idea</button>' +
      '<button class="small" id="pv-export">Export zip</button>' +
      '<button class="small danger" id="pv-delproj">Delete project</button></span></div>' +
      '<p class="muted">' + esc(pr.status) + (pr.description ? ' · ' + esc(pr.description) : '') +
      (pr.nextAction ? ' · Next: ' + esc(pr.nextAction) : '') + '</p>' +
      '<div class="toolbar"><input type="search" id="pv-q" placeholder="Search elements…" class="grow">' +
      '<select id="pv-group"><option value="none">Group: None</option><option value="version">Group: Version</option>' +
      '<option value="type">Group: Type</option><option value="date">Group: Date</option><option value="tag">Group: Tag</option></select>' +
      '<select id="pv-filter"><option value="">All types</option>' +
      Object.keys(TYPES).map(function (t) { return '<option value="' + t + '">' + TYPES[t].label + '</option>'; }).join('') +
      '</select></div>' +
      '<div id="pv-bulk" class="toolbar hidden"><span id="pv-bulk-n"></span>' +
      '<button class="small" data-b="version">Set Version</button><button class="small" data-b="tags">Set Tags</button>' +
      '<button class="small" data-b="status">Set Status</button><button class="small" data-b="copy">Copy</button>' +
      '<button class="small" data-b="clear">Clear</button></div>' +
      '<div id="pv-list"></div>';
    $('#pv-add', main).addEventListener('click', function () {
      typePicker(function (t) { var el = createElement(t, pid); openElement(el.id); }, 'Add element to ' + pr.name);
    });
    $('#pv-import', main).addEventListener('click', function () { importIdeasDlg(pid); });
    $('#pv-export', main).addEventListener('click', function () { exportProject(pid); });
    $('#pv-delproj', main).addEventListener('click', function () {
      confirmDlg('Delete project', 'Move "' + pr.name + '" and its elements to Trash?', 'Move to Trash')
        .then(function (yes) {
          if (!yes) return;
          var owned = allElements().filter(function (e) { return e.home === pid; });
          owned.forEach(function (e) { closeTab(e.id, true); delete ws().elements[e.id]; });
          ws().trash.push({ kind: 'project', at: MPStore.nowISO(), project: MPStore.deepCopy(pr), elements: owned });
          delete ws().projects[pid];
          ws().projectOrder = ws().projectOrder.filter(function (x) { return x !== pid; });
          MPStore.touch(); ui.mainView = { kind: 'home' }; renderMain(); renderPanel();
        });
    });
    var draw = function () {
      var q = ($('#pv-q', main).value || '').toLowerCase();
      var group = $('#pv-group', main).value, filter = $('#pv-filter', main).value;
      var list = els.filter(function (e) {
        return (!filter || e.type === filter) &&
          (!q || e.title.toLowerCase().indexOf(q) >= 0 || e.tags.join(' ').toLowerCase().indexOf(q) >= 0);
      });
      var box = $('#pv-list', main); box.innerHTML = '';
      var groups = {};
      list.forEach(function (e) {
        var key = 'All';
        if (group === 'version') key = e.version;
        else if (group === 'type') key = TYPES[e.type].label;
        else if (group === 'date') key = (e.modified || '').slice(0, 10);
        else if (group === 'tag') key = e.tags.length ? e.tags.join(', ') : '(no tags)';
        (groups[key] = groups[key] || []).push(e);
      });
      Object.keys(groups).sort().forEach(function (key) {
        if (group !== 'none') {
          var h = document.createElement('h4'); h.textContent = key; box.appendChild(h);
        }
        groups[key].sort(function (a, b) { return a.title.localeCompare(b.title); }).forEach(function (e) {
          box.appendChild(elementListItem(e, {
            checkbox: true, checked: !!sel[e.id],
            onCheck: function (el2, on) { sel[el2.id] = on; drawBulk(); },
            onClick: function (el2) {
              openElement(el2.id);
            }
          }));
        });
      });
      if (!list.length) box.innerHTML = '<p class="muted">No elements match.</p>';
      drawBulk();
    };
    var drawBulk = function () {
      var n = Object.keys(sel).filter(function (k) { return sel[k]; }).length;
      $('#pv-bulk', main).classList.toggle('hidden', n === 0);
      $('#pv-bulk-n', main).textContent = n + ' selected';
    };
    $$('#pv-bulk [data-b]', main).forEach(function (b) {
      b.addEventListener('click', function () {
        var action = b.getAttribute('data-b');
        var chosen = els.filter(function (e) { return sel[e.id]; });
        if (action === 'clear') { ui.projectSel[pid] = {}; draw(); return; }
        if (action === 'copy') {
          chosen.forEach(function (e) {
            var c = MPStore.deepCopy(e);
            c.id = MPStore.uid('el'); c.title = e.title + ' (copy)';
            c.created = MPStore.nowISO(); c.modified = MPStore.nowISO(); c.history = [];
            ws().elements[c.id] = c;
          });
          MPStore.touch(); draw(); toast('Copied ' + chosen.length + ' element(s).'); return;
        }
        if (action === 'version' || action === 'tags') {
          promptDlg('Bulk ' + action, action === 'version' ? 'Version (e.g. v2)' : 'Tags, comma separated', '')
            .then(function (v) {
              if (v == null) return;
              chosen.forEach(function (e) {
                if (action === 'version') e.version = v.trim() || e.version;
                else e.tags = v.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
                touchEl(e);
              });
              draw();
            });
          return;
        }
        if (action === 'status') {
          var m = openModal('Bulk status', STATUSES.map(function (s) {
            return '<button data-s="' + s + '" style="margin:0.2rem">' + s + '</button>';
          }).join(''), [{ label: 'Cancel' }]);
          $$('button[data-s]', m).forEach(function (bb) {
            bb.addEventListener('click', function () {
              chosen.forEach(function (e) { e.status = bb.getAttribute('data-s'); touchEl(e); });
              closeModal(); draw();
            });
          });
        }
      });
    });
    ['pv-q', 'pv-group', 'pv-filter'].forEach(function (id) {
      $('#' + id, main).addEventListener('input', draw);
      $('#' + id, main).addEventListener('change', draw);
    });
    draw();
  }

  /* ---------------- moving elements between homes ----------------
     An element's home is 'idea' or a project id. The store derives each
     element's file path from el.home when it saves, so changing home and
     touching re-files the element JSON (new folder written, old file
     cleaned up) through the normal save path. Asset bytes are the one
     exception — the store never relocates those — so they are read from
     the old home first and written into the new home's assets folder
     through the store's own asset API. */
  function setElementHome(el, newHome) {
    if (el.home === newHome) return Promise.resolve();
    var names = elementAssetFiles(el);
    var blobs = {};
    var chain = Promise.resolve();
    names.forEach(function (name) {
      chain = chain.then(function () {
        var shim = { home: el.home, data: { assetFile: name } };
        return MPStore.readAsset(shim).then(function (b) { if (b) blobs[name] = b; });
      });
    });
    return chain.then(function () {
      el.home = newHome;
      touchEl(el);
      var wchain = Promise.resolve();
      names.forEach(function (name) {
        if (!blobs[name]) return;
        wchain = wchain.then(function () {
          var shim = { home: newHome, data: { assetFile: name } };
          return MPStore.saveAsset(shim, blobs[name]);
        });
      });
      return wchain;
    });
  }
  /* Attach a loose idea to an EXISTING project (from the inspector).
     "Launch Project from this idea" is the separate new-project flow. */
  function attachToProjectDlg(el) {
    var pids = ws().projectOrder.filter(function (pid) { return ws().projects[pid]; });
    if (!pids.length) {
      openModal('Attach to project',
        '<p class="muted">No projects yet. Create a project first, then attach this idea to it.</p>',
        [{ label: 'Close' }]);
      return;
    }
    var body = (pids.length > 5
      ? '<input type="search" id="at-q" placeholder="Search projects…" style="width:100%;margin-bottom:0.5rem">'
      : '') + '<div id="at-list"></div>';
    var m = openModal('Attach "' + el.title + '" to a project', body, [{ label: 'Cancel' }]);
    var draw = function () {
      var qin = $('#at-q', m);
      var q = (qin ? qin.value : '').toLowerCase();
      var box = $('#at-list', m); box.innerHTML = '';
      var shown = 0;
      pids.forEach(function (pid) {
        var pr = ws().projects[pid];
        if (q && pr.name.toLowerCase().indexOf(q) < 0) return;
        shown++;
        var count = allElements().filter(function (e) { return e.home === pid; }).length;
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'list-item card';
        b.innerHTML = '<span class="type-ic">🗂</span><span class="grow"><span class="t">' + esc(pr.name) +
          '</span><br><span class="meta">' + count + ' element' + (count === 1 ? '' : 's') +
          ' · ' + esc(pr.status) + '</span></span>';
        b.addEventListener('click', function () {
          setElementHome(el, pid).then(function () {
            closeModal();
            toast('Attached to ' + pr.name);
            renderTabs(); renderInspector(); renderPanel();
            var hh = $('#eh-home'); if (hh) hh.textContent = homeLabel(el);
          });
        });
        box.appendChild(b);
      });
      if (!shown) box.innerHTML = '<p class="muted">No projects match.</p>';
    };
    var qin = $('#at-q', m);
    if (qin) qin.addEventListener('input', draw);
    draw();
  }
  /* Import loose ideas into a project (from the project view). */
  function importIdeasDlg(pid) {
    var pr = ws().projects[pid]; if (!pr) return;
    var ideas = allElements().filter(function (e) { return e.home === 'idea'; })
      .sort(function (a, b) { return (b.modified || '').localeCompare(a.modified || ''); });
    if (!ideas.length) {
      openModal('Import idea',
        '<p class="muted">No loose ideas to import — everything already lives in a project.</p>',
        [{ label: 'Close' }]);
      return;
    }
    var picked = {};
    var m = openModal('Import idea into ' + pr.name,
      '<input type="search" id="im-q" placeholder="Search ideas…" style="width:100%;margin-bottom:0.5rem">' +
      '<div id="im-list"></div>',
      [
        { label: 'Cancel' },
        { label: 'Import selected (0)', cls: 'primary', onClick: function () {
            var chosen = ideas.filter(function (e) { return picked[e.id]; });
            if (!chosen.length) return false;
            var chain = Promise.resolve();
            chosen.forEach(function (e) {
              chain = chain.then(function () { return setElementHome(e, pid); });
            });
            chain.then(function () {
              closeModal();
              toast(chosen.length + (chosen.length === 1 ? ' idea' : ' ideas') +
                ' imported into ' + pr.name + '.');
              renderMain(); renderPanel(); renderTabs();
            });
            return false; // stay open until the import lands, then close above
          } }
      ]);
    var importBtn = $$('.actions button', m)[1];
    var syncBtn = function () {
      var n = Object.keys(picked).filter(function (k) { return picked[k]; }).length;
      if (importBtn) {
        importBtn.textContent = 'Import selected (' + n + ')';
        importBtn.disabled = n === 0;
      }
    };
    var draw = function () {
      var q = ($('#im-q', m).value || '').toLowerCase();
      var box = $('#im-list', m); box.innerHTML = '';
      var shown = 0;
      ideas.forEach(function (e) {
        if (q && e.title.toLowerCase().indexOf(q) < 0) return;
        shown++;
        var row = document.createElement('label');
        row.className = 'list-item card' + (picked[e.id] ? ' selected' : '');
        row.innerHTML = '<input type="checkbox" class="bulk-chk"' + (picked[e.id] ? ' checked' : '') + '>' +
          '<span class="type-ic">' + TYPES[e.type].icon + '</span>' +
          '<span class="grow"><span class="t">' + esc(e.title) + '</span><br>' +
          '<span class="meta">' + TYPES[e.type].label + ' · ' + esc(e.version) + ' · ' +
          fmtDate(e.modified) + '</span></span>';
        $('input', row).addEventListener('change', function (ev) {
          picked[e.id] = ev.target.checked;
          row.classList.toggle('selected', ev.target.checked);
          syncBtn();
        });
        box.appendChild(row);
      });
      if (!shown) box.innerHTML = '<p class="muted">No ideas match.</p>';
    };
    $('#im-q', m).addEventListener('input', draw);
    draw(); syncBtn();
  }
  /* Panels list most-recent first. A project's recency is the later of
     its own modified stamp (the model carries one, set at creation) and
     the newest modified among its elements — element edits are what make
     a project recent in practice. Falls back to created. */
  function projectRecency(pid) {
    var pr = ws().projects[pid]; if (!pr) return '';
    var t = pr.modified || pr.created || '';
    allElements().forEach(function (e) {
      if (e.home === pid && (e.modified || '') > t) t = e.modified;
    });
    return t;
  }

  /* ---------------- inspector ---------------- */
  /* Push an element's name/status/version into the open editor's header
     line fields (the reverse of the header's own syncInspector path), so
     edits made in the Properties pane show in the title line and tab at
     once. Fields the user is standing in are never overwritten. */
  function syncHeaderFromEl(el) {
    if (ui.mainView.kind !== 'element' || ui.mainView.id !== el.id) return;
    var main = $('#main');
    var t = $('#eh-title', main), s = $('#eh-status', main), v = $('#eh-ver', main);
    if (t && document.activeElement !== t) t.value = el.title;
    if (s && document.activeElement !== s) s.value = el.status;
    if (v && document.activeElement !== v) v.value = el.version;
  }
  function renderInspector() {
    var ins = $('#inspector');
    var el = ui.inspectorEid ? getEl(ui.inspectorEid) : null;
    if (!ui.inspectorOpen || !el) { ins.classList.add('hidden'); ins.innerHTML = ''; return; }
    ins.classList.remove('hidden');
    var linked = findLinked(el);
    ins.innerHTML =
      '<div class="row spread"><h2>Properties</h2><button class="small" id="ins-close">Collapse</button></div>' +
      '<label>Title</label><input type="text" id="ins-title" value="' + esc(el.title) + '">' +
      '<label>Type</label><div>' + TYPES[el.type].icon + ' ' + TYPES[el.type].label + '</div>' +
      '<label>Version</label><input type="text" id="ins-version" value="' + esc(el.version) + '">' +
      '<label>Status</label><select id="ins-status">' + STATUSES.map(function (s) {
        return '<option' + (s === el.status ? ' selected' : '') + '>' + s + '</option>';
      }).join('') + '</select>' +
      '<label>Tags (comma separated)</label><input type="text" id="ins-tags" value="' + esc(el.tags.join(', ')) + '">' +
      '<label>Description</label><textarea id="ins-desc" rows="3">' + esc(el.description) + '</textarea>' +
      '<label>Lives in</label><div>' + esc(homeLabel(el)) + '</div>' +
      '<div class="muted" style="margin-top:0.4rem">Created ' + fmtDate(el.created) + '<br>Modified ' + fmtDate(el.modified) + '</div>' +
      '<div class="row" style="margin-top:0.6rem">' +
      // No Open button for the element that is already open and active — it would do nothing.
      ((ui.mainView.kind === 'element' && ui.mainView.id === el.id) ? '' : '<button class="small" id="ins-open">Open</button>') +
      (el.home === 'idea' ? '<button class="small" id="ins-launch">Launch Project from this idea</button>' : '') +
      (el.home === 'idea' ? '<button class="small" id="ins-attach">Attach to project</button>' : '') +
      '<button class="small" id="ins-dup">Duplicate</button>' +
      '<button class="small danger" id="ins-del">Delete</button></div>' +
      '<h3 style="margin-bottom:0.3rem">Linked elements</h3><div id="ins-linked">' +
      (linked.length ? '' : '<span class="muted">None yet. Checklist and timeline items can attach references.</span>') + '</div>' +
      '<h3 style="margin-bottom:0.3rem">History</h3><div id="ins-history">' +
      ((el.history && el.history.length) ? '' : '<span class="muted">No snapshots yet.</span>') + '</div>';
    $('#ins-close', ins).addEventListener('click', function () { ui.inspectorOpen = false; renderInspector(); });
    var bind = function (id, fn) {
      $(id, ins).addEventListener('change', function (e) {
        fn(e.target.value); touchEl(el); renderTabs(); syncHeaderFromEl(el);
      });
    };
    bind('#ins-title', function (v) { el.title = v; });
    bind('#ins-version', function (v) { el.version = v; });
    bind('#ins-status', function (v) { el.status = v; });
    bind('#ins-tags', function (v) { el.tags = v.split(',').map(function (s) { return s.trim(); }).filter(Boolean); });
    bind('#ins-desc', function (v) { el.description = v; });
    var insOpen = $('#ins-open', ins);
    if (insOpen) insOpen.addEventListener('click', function () { openElement(el.id); });
    var launch = $('#ins-launch', ins);
    if (launch) launch.addEventListener('click', function () { newProjectFlow(el); });
    var attach = $('#ins-attach', ins);
    if (attach) attach.addEventListener('click', function () { attachToProjectDlg(el); });
    $('#ins-dup', ins).addEventListener('click', function () {
      var c = MPStore.deepCopy(el);
      c.id = MPStore.uid('el'); c.title = el.title + ' (copy)'; c.history = [];
      c.created = MPStore.nowISO(); c.modified = MPStore.nowISO();
      ws().elements[c.id] = c; MPStore.touch(); openElement(c.id); toast('Duplicated.');
    });
    $('#ins-del', ins).addEventListener('click', function () {
      confirmDlg('Delete element', 'Move "' + el.title + '" to Trash?', 'Move to Trash').then(function (yes) {
        if (yes) { deleteElementToTrash(el); renderMain(); renderPanel(); }
      });
    });
    var lk = $('#ins-linked', ins);
    linked.forEach(function (other) {
      var chip = document.createElement('button');
      chip.className = 'chip';
      chip.innerHTML = TYPES[other.type].icon + ' ' + esc(other.title);
      chip.addEventListener('click', function () { openElement(other.id); });
      lk.appendChild(chip);
    });
    var hs = $('#ins-history', ins);
    (el.history || []).slice().reverse().forEach(function (snap, ri) {
      var idx = el.history.length - 1 - ri;
      var d = document.createElement('div');
      d.className = 'row spread';
      d.innerHTML = '<span class="muted">' + esc(snap.label) + ' · ' + fmtDate(snap.at) + '</span>' +
        '<button class="small">Restore</button>';
      $('button', d).addEventListener('click', function () {
        confirmDlg('Restore snapshot', 'Replace the current content with this snapshot? Your current content is parked as a new snapshot first.', 'Restore')
          .then(function (yes) {
            if (!yes) return;
            parkHistory(el, 'Before restore');
            el.data = MPStore.deepCopy(snap.data);
            el.history.splice(idx, 1);
            touchEl(el); snapshotBaseline(el);
            renderMain(); renderInspector();
          });
      });
      hs.appendChild(d);
    });
  }
  function findLinked(el) {
    var out = [], seen = {};
    function refScan(holder) {
      (holder || []).forEach(function (it) {
        (it.refs || []).forEach(function (rid) {
          if (rid !== el.id && getEl(rid) && !seen[rid]) { seen[rid] = 1; out.push(getEl(rid)); }
        });
        if (it.refs && it.refs.indexOf(el.id) >= 0) { /* reverse handled by caller scan */ }
      });
    }
    allElements().forEach(function (e) {
      var linked = false;
      if (e.type === 'checklist') (e.data.items || []).forEach(function (it) {
        if ((it.refs || []).indexOf(el.id) >= 0) linked = true;
        if (e.id === el.id) refScan([it]);
      });
      if (e.type === 'timeline') (e.data.entries || []).forEach(function (it) {
        if ((it.refs || []).indexOf(el.id) >= 0) linked = true;
        if (e.id === el.id) refScan([it]);
      });
      if (linked && e.id !== el.id && !seen[e.id]) { seen[e.id] = 1; out.push(e); }
    });
    return out;
  }

  /* ---------------- global search ---------------- */
  function openSearch() {
    var root = $('#search-root');
    root.innerHTML = '<div class="search-back"><div class="search-box">' +
      '<input type="search" id="gs-q" placeholder="Search elements and projects…" style="width:100%">' +
      '<div id="gs-list" style="margin-top:0.5rem"></div></div></div>';
    var inp = $('#gs-q', root); inp.focus();
    var draw = function () {
      var q = inp.value.toLowerCase().trim();
      var list = $('#gs-list', root); list.innerHTML = '';
      if (!q) return;
      var hits = allElements().filter(function (e) {
        return e.title.toLowerCase().indexOf(q) >= 0 || e.type.indexOf(q) >= 0 ||
          e.tags.join(' ').toLowerCase().indexOf(q) >= 0 ||
          (e.description || '').toLowerCase().indexOf(q) >= 0;
      }).slice(0, 20);
      ws().projectOrder.forEach(function (pid) {
        var pr = ws().projects[pid];
        if (pr && pr.name.toLowerCase().indexOf(q) >= 0) {
          var d = document.createElement('div');
          d.className = 'list-item card';
          d.innerHTML = '<span class="type-ic">🗂</span><span class="t">' + esc(pr.name) + '</span><span class="meta muted">Project</span>';
          d.addEventListener('click', function () { root.innerHTML = ''; showProject(pid); });
          list.appendChild(d);
        }
      });
      hits.forEach(function (el) {
        var item = elementListItem(el, { onClick: function () { root.innerHTML = ''; openElement(el.id); } });
        list.appendChild(item);
      });
      if (!hits.length) list.innerHTML = '<p class="muted">No matches.</p>';
    };
    inp.addEventListener('input', draw);
    $('.search-back', root).addEventListener('click', function (e) {
      if (e.target === e.currentTarget) root.innerHTML = '';
    });
    inp.addEventListener('keydown', function (e) { if (e.key === 'Escape') root.innerHTML = ''; });
  }

  /* ---------------- settings panel ---------------- */
  function restrictionRow(label, key, values) {
    var cur = priv()[key];
    return '<label>' + esc(label) + '</label><div class="row">' + values.map(function (v) {
      return '<button class="small' + (cur === v[0] ? ' toggle-on' : '') + '" data-rk="' + key +
        '" data-rv="' + v[0] + '">' + v[1] + '</button>';
    }).join('') + '</div>';
  }
  function renderSettingsPanel(p) {
    var st = ws().settings;
    var pv = priv();
    var privacyBody;
    if (pv.pin && !ui.privacyUnlocked) {
      privacyBody = '<p class="muted">This section is PIN-locked.</p>' +
        '<button class="small" id="pv-unlock">Unlock with PIN</button>';
    } else {
      privacyBody =
        restrictionRow('Browser', 'browser', [
          ['enabled', 'Enabled'], ['allowlist', 'Allowlist only'],
          ['disabled', 'Disabled'], ['disabled_pin', 'Disabled + PIN']]) +
        (pv.browser === 'allowlist'
          ? '<label>Approved domains (one per line)</label><textarea id="pv-allow" rows="3">' +
            esc(pv.allowlist.join('\n')) + '</textarea>' : '') +
        restrictionRow('File upload', 'upload', [
          ['allowed', 'Allowed'], ['blocked', 'Blocked'], ['blocked_pin', 'Blocked + PIN']]) +
        restrictionRow('External links', 'extLinks', [
          ['allowed', 'Allowed'], ['blocked', 'Blocked'], ['blocked_pin', 'Blocked + PIN']]) +
        restrictionRow('Video in browser panel', 'video', [
          ['allowed', 'Allowed'], ['blocked', 'Blocked'], ['blocked_pin', 'Blocked + PIN']]) +
        '<div class="row" style="margin-top:0.6rem">' +
        (pv.pin ? '<button class="small" id="pv-changepin">Change PIN</button><button class="small" id="pv-lock">Lock section</button>'
                : '<button class="small" id="pv-createpin">Create PIN</button>') + '</div>' +
        '<p class="muted">Empty Trash and Delete forever always ask for the PIN when one is set.</p>';
    }
    p.innerHTML =
      '<h2>Settings</h2>' +
      '<label>Theme</label><div class="row">' +
      [['dark', 'Dark Pro'], ['light', 'Light'], ['pastel', 'Pastel'], ['eink', 'E Ink']].map(function (t) {
        return '<button class="small' + (st.theme === t[0] ? ' toggle-on' : '') + '" data-theme="' + t[0] + '">' + t[1] + '</button>';
      }).join('') + '</div>' +
      '<label>Font size</label><div class="row">' +
      [90, 100, 112, 125].map(function (f) {
        return '<button class="small' + (st.fontSize === f ? ' toggle-on' : '') + '" data-font="' + f + '">' + f + '%</button>';
      }).join('') + '</div>' +
      '<label>Links open in</label><div class="row">' +
      '<button class="small' + (st.linkHandling === 'external' ? ' toggle-on' : '') + '" data-link="external">External browser</button>' +
      '<button class="small' + (st.linkHandling === 'internal' ? ' toggle-on' : '') + '" data-link="internal">In-app Browser panel</button></div>' +
      '<label>Properties (inspector) panel side</label><div class="row">' +
      '<button class="small' + (st.inspectorSide !== 'left' ? ' toggle-on' : '') + '" data-insp="right">Right</button>' +
      '<button class="small' + (st.inspectorSide === 'left' ? ' toggle-on' : '') + '" data-insp="left">Left</button></div>' +
      '<label>Menu bar position</label><div class="row">' +
      [['left', 'Left'], ['right', 'Right']].map(function (o) {
        return '<button class="small' + ((st.railPos || 'left') === o[0] ? ' toggle-on' : '') +
          '" data-railpos="' + o[0] + '">' + o[1] + '</button>';
      }).join('') + '</div>' +
      '<label>Ctrl+Tab cycles app tabs</label><div class="row">' +
      '<button class="small' + (st.ctrlTab !== false ? ' toggle-on' : '') + '" data-ctrltab="on">On</button>' +
      '<button class="small' + (st.ctrlTab === false ? ' toggle-on' : '') + '" data-ctrltab="off">Off</button></div>' +
      '<p class="muted">Off hands Ctrl+Tab back to the browser (it switches browser tabs instead of app tabs).</p>' +
      '<p class="muted">For left-handed use, the inspector can sit on the left; in a sketch, the tool bar can be mirrored to the right from its own top row. The Projects and Ideas panels resize by dragging their free edge.</p>' +
      '<h3>Storage</h3>' +
      '<p class="muted" id="set-storage-mode"></p>' +
      (S.fsSupported ? '<button class="small" id="set-folder">Choose / connect a folder…</button>' :
        '<p class="muted">This browser cannot open local folders; the workspace lives in this browser. Use Backup / Export to move it.</p>') +
      '<div class="row" style="margin-top:0.5rem"><button class="small" id="set-backup">Backup snapshot (zip)</button>' +
      '<button class="small" id="set-import">Import project zip</button>' +
      '<input type="file" id="set-import-file" accept=".zip" class="hidden"></div>' +
      '<div id="set-desktop-slot"></div>' +
      '<h3>Privacy and Parental Controls</h3><div id="pv-body">' + privacyBody + '</div>' +
      '<h3>Data</h3>' +
      '<div class="row"><button class="small" id="set-sample">Reset to sample data</button>' +
      '<button class="small danger" id="set-wipe">Erase everything</button></div>' +
      '<p class="muted" id="set-version" style="text-align:center;margin-top:1.2rem;font-size:0.85em">Maker Place v' +
      VERSION + ' · ' + BUILD_DATE + '</p>';
    $('#set-storage-mode', p).textContent = S.mode === 'folder'
      ? 'Folder: "' + S.folderName + '" (synced by Syncthing if the folder is shared).'
      : 'This browser only.';
    $$('[data-theme]', p).forEach(function (b) {
      b.addEventListener('click', function () {
        st.theme = b.getAttribute('data-theme'); applyTheme(); MPStore.touch(); renderSettingsPanel(p);
      });
    });
    $$('[data-font]', p).forEach(function (b) {
      b.addEventListener('click', function () {
        st.fontSize = parseInt(b.getAttribute('data-font'), 10); applyTheme(); MPStore.touch(); renderSettingsPanel(p);
      });
    });
    $$('[data-link]', p).forEach(function (b) {
      b.addEventListener('click', function () {
        st.linkHandling = b.getAttribute('data-link'); MPStore.touch(); renderSettingsPanel(p);
      });
    });
    $$('[data-insp]', p).forEach(function (b) {
      b.addEventListener('click', function () {
        st.inspectorSide = b.getAttribute('data-insp'); applyTheme(); MPStore.touch(); renderSettingsPanel(p);
      });
    });
    $$('[data-railpos]', p).forEach(function (b) {
      b.addEventListener('click', function () {
        st.railPos = b.getAttribute('data-railpos'); applyTheme(); MPStore.touch(); renderSettingsPanel(p);
      });
    });
    $$('[data-ctrltab]', p).forEach(function (b) {
      b.addEventListener('click', function () {
        st.ctrlTab = b.getAttribute('data-ctrltab') !== 'off'; MPStore.touch(); renderSettingsPanel(p);
      });
    });
    var fb = $('#set-folder', p);
    if (fb) fb.addEventListener('click', function () {
      MPStore.connectFolder().then(function () { renderAll(); toast('Folder connected.'); })
        .catch(function (e) { toast(e.message); });
    });
    $('#set-backup', p).addEventListener('click', backupZip);
    $('#set-import', p).addEventListener('click', function () { $('#set-import-file', p).click(); });
    $('#set-import-file', p).addEventListener('change', function (e) {
      if (e.target.files[0]) importProjectZip(e.target.files[0]);
      e.target.value = '';
    });
    var unlock = $('#pv-unlock', p);
    if (unlock) unlock.addEventListener('click', function () {
      askPin('Unlock Privacy and Parental Controls.').then(function (ok) {
        if (ok) { ui.privacyUnlocked = true; renderSettingsPanel(p); }
      });
    });
    $$('#pv-body [data-rk]', p).forEach(function (b) {
      b.addEventListener('click', function () {
        setRestriction(b.getAttribute('data-rk'), b.getAttribute('data-rv'))
          .then(function () { renderSettingsPanel(p); renderRail(); });
      });
    });
    var allow = $('#pv-allow', p);
    if (allow) allow.addEventListener('change', function () {
      pv.allowlist = allow.value.split('\n').map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean);
      MPStore.touch();
    });
    var cp = $('#pv-createpin', p);
    if (cp) cp.addEventListener('click', function () {
      createPin().then(function () { ui.privacyUnlocked = true; renderSettingsPanel(p); });
    });
    var chp = $('#pv-changepin', p);
    if (chp) chp.addEventListener('click', function () {
      askPin('Enter the current PIN.').then(function (ok) {
        if (!ok) return;
        priv().pin = null;
        createPin().then(function () { renderSettingsPanel(p); });
      });
    });
    var lock = $('#pv-lock', p);
    if (lock) lock.addEventListener('click', function () { ui.privacyUnlocked = false; renderSettingsPanel(p); });
    $('#set-sample', p).addEventListener('click', function () {
      confirmDlg('Reset to sample data', 'Replace the whole workspace with the sample data? Current work is lost.', 'Reset')
        .then(function (yes) {
          if (!yes) return;
          var keepSettings = ws().settings;
          S.ws = MPSample.build(); S.ws.settings = keepSettings;
          ui.tabs = []; ui.activeEid = null; ui.mainView = { kind: 'home' };
          MPStore.flushSave(); renderAll(); toast('Sample data loaded.');
        });
    });
    $('#set-wipe', p).addEventListener('click', function () {
      confirmDlg('Erase everything', 'Delete all projects, ideas and settings from this workspace?', 'Erase')
        .then(function (yes) {
          if (!yes) return;
          var keepSettings = ws().settings;
          S.ws = MPStore.emptyWorkspace(); S.ws.settings = keepSettings;
          ui.tabs = []; ui.activeEid = null; ui.mainView = { kind: 'home' };
          MPStore.flushSave(); renderAll();
        });
    });
    renderDesktopSection(p);
  }
  /* Desktop updates (shell item C): rendered ONLY inside the Electron
     desktop app, where the preload bridge exposes window.mpDesktop.
     Web and PWA users never see this section. The settings it edits
     belong to the shell (kept in the shell's own store), not to the
     web app's settings. Every bridge call is defensive: if the bridge
     is missing or misbehaves, the section stays empty and inert. */
  var mpStatusOff = null;
  function desktopStatusLine(text) {
    var s = $('#du-status'); if (s) s.textContent = text;
  }
  function showUpdateResult(res) {
    if (!res || !res.status) return;
    if (res.status === 'up-to-date') {
      desktopStatusLine('Up to date.');
      toast('Maker Place is up to date.');
    } else if (res.status === 'update-available') {
      desktopStatusLine('Update ' + (res.version || '') + ' found — the desktop prompt takes it from here.');
    } else if (res.status === 'disabled') {
      desktopStatusLine('Updates are disabled.');
    } else if (res.status === 'error') {
      desktopStatusLine('Update check failed' + (res.message ? ': ' + res.message : '.'));
      toast('Update check failed' + (res.message ? ': ' + res.message : '.'));
    }
  }
  function renderDesktopSection(p) {
    var slot = $('#set-desktop-slot', p);
    if (!slot) return;
    var mp = (typeof window !== 'undefined') ? window.mpDesktop : null;
    if (!mp || typeof mp.getUpdateSettings !== 'function') { slot.innerHTML = ''; return; }
    if (mpStatusOff) { try { mpStatusOff(); } catch (e) {} mpStatusOff = null; }
    if (typeof mp.onUpdateStatus === 'function') {
      try {
        mpStatusOff = mp.onUpdateStatus(function (st) {
          var status = typeof st === 'string' ? st : (st && st.status);
          if (status === 'up-to-date') showUpdateResult({ status: 'up-to-date' });
          else if (status === 'error') showUpdateResult({ status: 'error', message: st && st.message });
          else if (status === 'update-available') {
            desktopStatusLine('Update ' + ((st && st.version) || '') + ' available — see the desktop prompt.');
          } else if (status === 'downloaded') {
            desktopStatusLine('Update downloaded.');
          }
        }) || null;
      } catch (e) { mpStatusOff = null; }
    }
    slot.innerHTML = '<h3>Desktop updates</h3><p class="muted">Loading…</p>';
    var verP = Promise.resolve('');
    if (typeof mp.getVersion === 'function') {
      try { verP = Promise.resolve(mp.getVersion()).catch(function () { return ''; }); }
      catch (e) { verP = Promise.resolve(''); }
    }
    Promise.all([Promise.resolve().then(function () { return mp.getUpdateSettings(); }), verP])
      .then(function (vals) {
        var s = vals[0] || {}, ver = vals[1];
        var dis = s.updatesDisabled ? ' disabled' : '';
        slot.innerHTML =
          '<h3>Desktop updates</h3>' +
          '<label>Check for updates on launch</label><div class="row">' +
          '<button class="small' + (s.checkOnLaunch !== false ? ' toggle-on' : '') + '" data-du="launch-on"' + dis + '>On</button>' +
          '<button class="small' + (s.checkOnLaunch === false ? ' toggle-on' : '') + '" data-du="launch-off"' + dis + '>Off</button></div>' +
          '<label>Disable all updates</label><div class="row">' +
          '<button class="small' + (s.updatesDisabled ? ' toggle-on' : '') + '" data-du="disable-on">On</button>' +
          '<button class="small' + (!s.updatesDisabled ? ' toggle-on' : '') + '" data-du="disable-off">Off</button></div>' +
          '<div class="row" style="margin-top:0.5rem"><button class="small" id="du-check"' + dis + '>Check for updates now</button>' +
          '<span class="muted" id="du-status"></span></div>' +
          (s.skippedVersion ? '<p class="muted">Version ' + esc(s.skippedVersion) + ' was skipped; a newer version will still prompt.</p>' : '') +
          (ver ? '<p class="muted">Desktop shell version ' + esc(ver) + '</p>' : '');
        $$('[data-du]', slot).forEach(function (b) {
          b.addEventListener('click', function () {
            var k = b.getAttribute('data-du'), patch = null;
            if (k === 'launch-on') patch = { checkOnLaunch: true };
            else if (k === 'launch-off') patch = { checkOnLaunch: false };
            else if (k === 'disable-on') patch = { updatesDisabled: true };
            else if (k === 'disable-off') patch = { updatesDisabled: false };
            if (!patch || typeof mp.setUpdateSettings !== 'function') return;
            Promise.resolve().then(function () { return mp.setUpdateSettings(patch); })
              .then(function () { renderDesktopSection(p); })
              .catch(function () { toast('Could not save the update setting.'); });
          });
        });
        var chk = $('#du-check', slot);
        if (chk) chk.addEventListener('click', function () {
          if (typeof mp.checkForUpdatesNow !== 'function') return;
          desktopStatusLine('Checking…');
          Promise.resolve().then(function () { return mp.checkForUpdatesNow(); })
            .then(showUpdateResult)
            .catch(function (e) { showUpdateResult({ status: 'error', message: e && e.message }); });
        });
      })
      .catch(function () { slot.innerHTML = ''; });
  }
  function applyTheme() {
    var st = ws().settings;
    document.documentElement.setAttribute('data-theme', st.theme);
    document.documentElement.style.setProperty('--fontscale', String(st.fontSize / 100));
    document.documentElement.style.setProperty('--panel-w', (st.panelWidth || 292) + 'px');
    var wb = $('#workbench');
    if (wb) {
      wb.classList.toggle('insp-left', st.inspectorSide === 'left');
      // The rail sits on the left or right only (top/bottom were removed);
      // anything else saved falls back to left.
      wb.classList.toggle('rail-right', st.railPos === 'right');
    }
  }

  /* ---------------- zip transfer ---------------- */
  function downloadBlob(blob, name) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 400);
  }
  /* Asset files an element depends on: its own data.assetFile (Asset /
     3D Model elements) plus every folder-mode image item in a sketch.
     Browser-mode sketch images are data URLs inside the JSON and travel
     on their own — only file-backed images need embedding. */
  function elementAssetFiles(el) {
    var names = [];
    if (el.data && el.data.assetFile) names.push(el.data.assetFile);
    if (el.type === 'sketch' && el.data && el.data.layers) {
      el.data.layers.forEach(function (lay) {
        (lay.items || []).forEach(function (it) {
          if (it.kind === 'image' && it.assetFile && names.indexOf(it.assetFile) < 0) names.push(it.assetFile);
        });
      });
    }
    return names;
  }
  function addElementToZip(zip, el, folder) {
    zip.file(folder + 'elements/' + el.id + '.json', JSON.stringify(el, null, 2));
    var chain = Promise.resolve();
    elementAssetFiles(el).forEach(function (name) {
      chain = chain.then(function () {
        var shim = { home: el.home, data: { assetFile: name } };
        return MPStore.readAsset(shim).then(function (blob) {
          if (blob) zip.file(folder + 'assets/' + name, blob);
        });
      });
    });
    return chain;
  }
  function backupZip() {
    var zip = new JSZip();
    zip.file('maker-place.json', JSON.stringify({ format: 1, app: 'Maker Place' }, null, 2));
    zip.file('settings.json', JSON.stringify({
      settings: ws().settings, browserNotes: ws().browserNotes, browserDests: ws().browserDests
    }, null, 2));
    zip.file('trash.json', JSON.stringify(ws().trash, null, 2));
    var chain = Promise.resolve();
    ws().projectOrder.forEach(function (pid) {
      var pr = ws().projects[pid]; if (!pr) return;
      zip.file('projects/' + pid + '/project.json', JSON.stringify(pr, null, 2));
      allElements().filter(function (e) { return e.home === pid; }).forEach(function (el) {
        chain = chain.then(function () { return addElementToZip(zip, el, 'projects/' + pid + '/'); });
      });
    });
    allElements().filter(function (e) { return e.home === 'idea'; }).forEach(function (el) {
      zip.file('ideas/' + el.id + '.json', JSON.stringify(el, null, 2));
      elementAssetFiles(el).forEach(function (name) {
        chain = chain.then(function () {
          var shim = { home: el.home, data: { assetFile: name } };
          return MPStore.readAsset(shim).then(function (blob) {
            if (blob) zip.file('ideas/assets/' + name, blob);
          });
        });
      });
    });
    chain.then(function () { return zip.generateAsync({ type: 'blob' }); })
      .then(function (blob) {
        downloadBlob(blob, 'maker-place-backup-' + new Date().toISOString().slice(0, 10) + '.zip');
        toast('Backup downloaded.');
      }).catch(function (e) { toast('Backup failed: ' + e.message); });
  }
  function exportProject(pid) {
    var pr = ws().projects[pid]; if (!pr) return;
    var zip = new JSZip();
    zip.file('maker-place.json', JSON.stringify({ format: 1, app: 'Maker Place' }, null, 2));
    zip.file('project.json', JSON.stringify(pr, null, 2));
    var chain = Promise.resolve();
    allElements().filter(function (e) { return e.home === pid; }).forEach(function (el) {
      chain = chain.then(function () { return addElementToZip(zip, el, ''); });
    });
    chain.then(function () { return zip.generateAsync({ type: 'blob' }); })
      .then(function (blob) {
        downloadBlob(blob, pr.name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') + '.zip');
        toast('Project exported.');
      }).catch(function (e) { toast('Export failed: ' + e.message); });
  }
  function importProjectZip(file) {
    JSZip.loadAsync(file).then(function (zip) {
      var projFile = zip.file('project.json');
      var nested = Object.keys(zip.files).filter(function (n) { return /\/project\.json$/.test(n); })[0];
      var pf = projFile || (nested ? zip.files[nested] : null);
      if (!pf) throw new Error('No project.json in this zip.');
      var base = pf.name.replace(/project\.json$/, '');
      return pf.async('text').then(function (t) {
        var pr = JSON.parse(t);
        var oldId = pr.id;
        pr.id = MPStore.uid('proj');
        pr.name = pr.name + ' (imported)';
        ws().projects[pr.id] = pr; ws().projectOrder.push(pr.id);
        var elFiles = Object.keys(zip.files).filter(function (n) {
          return n.indexOf(base + 'elements/') === 0 && /\.json$/.test(n);
        });
        var chain = Promise.resolve();
        elFiles.forEach(function (n) {
          chain = chain.then(function () {
            return zip.files[n].async('text').then(function (et) {
              var el = JSON.parse(et);
              el.home = pr.id;
              ws().elements[el.id] = el;
              // Write back every file the element depends on — its own
              // asset and any folder-mode sketch images — so pictures
              // reappear after a restore, not just the JSON. Folder mode
              // writes real files; browser mode has no asset files, so
              // the bytes are folded back in as data URLs (the same form
              // browser-mode uploads take).
              var restore = Promise.resolve();
              elementAssetFiles(el).forEach(function (name) {
                var af = zip.file(base + 'assets/' + name);
                if (!af) return;
                restore = restore.then(function () {
                  return af.async('blob').then(function (blob) {
                    if (S.mode === 'folder') {
                      var shim = { home: el.home, data: { assetFile: name } };
                      return MPStore.saveAsset(shim, blob);
                    }
                    return fileToDataUrl(blob).then(function (du) {
                      if (el.data && el.data.assetFile === name) { el.data.dataUrl = du; return; }
                      (el.data.layers || []).forEach(function (lay) {
                        (lay.items || []).forEach(function (it) {
                          if (it.kind === 'image' && it.assetFile === name) {
                            it.dataUrl = du; it.assetFile = null;
                          }
                        });
                      });
                    });
                  });
                });
              });
              return restore;
            });
          });
        });
        return chain.then(function () {
          MPStore.touch(); renderAll();
          toast('Imported "' + pr.name + '" (was ' + oldId + ').');
        });
      });
    }).catch(function (e) { toast('Import failed: ' + e.message); });
  }

  /* ---------------- browser panel ---------------- */
  var browserCurrent = null;
  function youtubeId(url) {
    var m = String(url).match(/(?:youtube\.com\/watch\?v=|youtu\.be\/)([\w\-]{6,})/);
    return m ? m[1] : null;
  }
  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return ''; }
  }
  function allowlistOk(url) {
    if (priv().browser !== 'allowlist') return true;
    var host = hostOf(url);
    return priv().allowlist.some(function (d) { return host === d || host.endsWith('.' + d); });
  }
  function setBrowserDest(url) {
    browserCurrent = url;
    renderTool('browser');
  }
  function renderBrowserPanel(p) {
    var dests = ws().browserDests;
    if (!browserCurrent && dests.length) browserCurrent = dests[0].url;
    var url = browserCurrent;
    p.innerHTML = '<div class="row spread"><h2>Browser</h2>' +
      (p.getAttribute('data-float') ? '' : '<button class="small" id="br-break">Break out ⧉</button>') + '</div>' +
      '<div class="row"><input type="url" id="br-url" class="grow" placeholder="https://…" value="' + esc(url || '') + '">' +
      '<button class="small primary" id="br-go">Go</button></div>' +
      '<div id="br-dests" style="margin:0.5rem 0"></div>' +
      '<div id="br-view"></div>' +
      '<h3>Notes for this page</h3><div id="br-notes"></div>' +
      '<div class="row"><input type="text" id="br-ts" placeholder="0:00" style="width:64px">' +
      '<input type="text" id="br-note" class="grow" placeholder="Add a note for this page/video…">' +
      '<button class="small" id="br-addnote">Add</button></div>' +
      '<p class="muted">Notes stay with this exact page or video.</p>';
    var dl = $('#br-dests', p);
    dests.forEach(function (d) {
      var chip = document.createElement('button');
      chip.className = 'chip' + (d.url === url ? ' toggle-on' : '');
      chip.textContent = d.label || d.url;
      chip.addEventListener('click', function () { browserCurrent = d.url; renderBrowserPanel(p); });
      dl.appendChild(chip);
    });
    var go = function () {
      var u = $('#br-url', p).value.trim();
      if (!u) return;
      if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
      if (!dests.some(function (d) { return d.url === u; })) {
        ws().browserDests.push({ url: u, label: hostOf(u) || u });
        MPStore.touch();
      }
      browserCurrent = u; renderBrowserPanel(p);
    };
    $('#br-go', p).addEventListener('click', go);
    var brk = $('#br-break', p);
    if (brk) brk.addEventListener('click', function () { breakOut('browser'); });
    $('#br-url', p).addEventListener('keydown', function (e) { if (e.key === 'Enter') go(); });
    var view = $('#br-view', p);
    if (!url) view.innerHTML = '<p class="muted">Enter an address to start.</p>';
    else if (!allowlistOk(url)) {
      view.innerHTML = '<div class="card warn-text">This site is not on the approved list.</div>';
    } else {
      var vid = youtubeId(url);
      if (vid && videoBlocked()) {
        view.innerHTML = '<div class="card"><strong>Video is disabled</strong><p class="muted">Pages still load; video playback is blocked in Privacy settings.</p></div>';
      } else if (vid) {
        view.innerHTML = '<iframe class="browser-frame" src="https://www.youtube.com/embed/' + vid +
          '" allowfullscreen title="Video"></iframe>';
      } else {
        view.innerHTML = '<iframe class="browser-frame" src="' + esc(url) + '" title="Page"></iframe>' +
          '<p class="muted">If the page stays blank, the site refuses to load inside another page. ' +
          '<button class="small" id="br-ext">Open in a new tab</button></p>';
        var ext = $('#br-ext', p);
        if (ext) ext.addEventListener('click', function () { openExternal(url); });
      }
    }
    var notes = (ws().browserNotes[url] || []);
    var nl = $('#br-notes', p);
    if (!notes.length) nl.innerHTML = '<p class="muted">No notes for this page yet.</p>';
    notes.forEach(function (n, i) {
      var d = document.createElement('div');
      d.className = 'note-row';
      d.innerHTML = (n.ts ? '<strong>' + esc(n.ts) + '</strong> ' : '') + esc(n.text) +
        ' <button class="small danger" style="float:right">×</button>';
      $('button', d).addEventListener('click', function () {
        notes.splice(i, 1); MPStore.touch(); renderBrowserPanel(p);
      });
      nl.appendChild(d);
    });
    $('#br-addnote', p).addEventListener('click', function () {
      var text = $('#br-note', p).value.trim(); if (!text || !url) return;
      (ws().browserNotes[url] = ws().browserNotes[url] || []).push({
        at: MPStore.nowISO(), ts: $('#br-ts', p).value.trim(), text: text
      });
      MPStore.touch(); renderBrowserPanel(p);
    });
  }

  /* ---------------- calc panel (calculator only) ---------------- */
  function renderCalcPanel(p) {
    p.innerHTML = '<div class="row spread"><h2>Calc</h2>' +
      (p.getAttribute('data-float') ? '' : '<button class="small" id="calc-break">Break out ⧉</button>') + '</div>' +
      '<div class="card"><strong>Calculator</strong>' +
      '<input type="text" id="calc-expr" class="calc-display" style="margin-top:0.4rem" placeholder="e.g. (12.5*4)/2 + 3^2">' +
      '<div id="calc-out" class="calc-out"></div>' +
      '<div id="calc-keys" class="calc-keys"></div></div>' +
      '<p class="muted">Unit conversions live in the Conv panel.</p>';
    var brk = $('#calc-break', p);
    if (brk) brk.addEventListener('click', function () { breakOut('calc'); });
    var expr = $('#calc-expr', p), out = $('#calc-out', p);
    var run = function () {
      try {
        var v = MPFormula.evaluate(expr.value, function (n) {
          var e = new Error('Unknown name "' + n + '"'); e.code = 'unknown'; throw e;
        });
        out.textContent = '= ' + MPFormula.fmt(v);
      } catch (e) { out.textContent = '⚠ ' + e.message; }
    };
    expr.addEventListener('keydown', function (e) { if (e.key === 'Enter') run(); });
    // 4-column grid: clear/parens/power, then digits with operators down
    // the right-hand column; '=' evaluates.
    ['C', '(', ')', '^', '7', '8', '9', '/', '4', '5', '6', '*', '1', '2', '3', '-', '0', '.', '=', '+']
      .forEach(function (k) {
        var b = document.createElement('button');
        if (k === '=') b.className = 'eq';
        else if ('/ * - + ^ C'.indexOf(k) >= 0 || k === '(' || k === ')') b.className = 'op';
        b.textContent = k;
        b.addEventListener('click', function () {
          if (k === 'C') { expr.value = ''; out.textContent = ''; }
          else if (k === '=') run();
          else expr.value += k;
          expr.focus();
        });
        $('#calc-keys', p).appendChild(b);
      });
  }

  /* ---------------- conv panel (conversions) ----------------
     The popular converters (Length, Weight, Temperature) and the filament
     cost calculator moved here from Calc, plus a custom-converter
     builder at the bottom: name your own From → To pair with a factor
     ("1 <from> = <factor> <to>"); saved converters appear as working
     rows above the builder and are stored in settings. */
  function renderConvPanel(p) {
    var customs = ws().settings.customConverters || [];
    p.innerHTML = '<div class="row spread"><h2>Conv</h2>' +
      (p.getAttribute('data-float') ? '' : '<button class="small" id="conv-break">Break out ⧉</button>') + '</div>' +
      '<div class="card"><strong>Length</strong><div class="row">' +
      '<input type="number" id="cv-len-v" class="narrow"><select id="cv-len-a">' +
      ['mm', 'cm', 'm', 'in', 'ft'].map(function (u) { return '<option>' + u + '</option>'; }).join('') + '</select>→' +
      '<select id="cv-len-b">' + ['mm', 'cm', 'm', 'in', 'ft'].map(function (u, i) { return '<option' + (i === 3 ? ' selected' : '') + '>' + u + '</option>'; }).join('') + '</select>' +
      '<strong id="cv-len-out"></strong></div></div>' +
      '<div class="card"><strong>Weight</strong><div class="row">' +
      '<input type="number" id="cv-w-v" class="narrow"><select id="cv-w-a">' +
      ['g', 'kg', 'oz', 'lb'].map(function (u) { return '<option>' + u + '</option>'; }).join('') + '</select>→' +
      '<select id="cv-w-b">' + ['g', 'kg', 'oz', 'lb'].map(function (u, i) { return '<option' + (i === 2 ? ' selected' : '') + '>' + u + '</option>'; }).join('') + '</select>' +
      '<strong id="cv-w-out"></strong></div></div>' +
      '<div class="card"><strong>Temperature</strong><div class="row">' +
      '<input type="number" id="cv-t-v" class="narrow"><select id="cv-t-a"><option>°C</option><option>°F</option><option>K</option></select>→' +
      '<select id="cv-t-b"><option>°C</option><option selected>°F</option><option>K</option></select>' +
      '<strong id="cv-t-out"></strong></div></div>' +
      '<div class="card"><strong>Filament cost</strong>' +
      '<label>Spool price ($)</label><input type="number" id="cv-f-p" class="narrow" value="20">' +
      '<label>Spool weight (g)</label><input type="number" id="cv-f-w" class="narrow" value="1000">' +
      '<label>Used (g)</label><input type="number" id="cv-f-u" class="narrow" value="85">' +
      '<p>Cost of print: <strong id="cv-f-out"></strong></p></div>' +
      '<div id="conv-customs"></div>' +
      '<div class="card"><strong>Custom converter</strong>' +
      '<label>Name</label><input type="text" id="cc-name" placeholder="e.g. Steps to mm">' +
      '<div class="row"><span>1</span><input type="text" id="cc-from" class="narrow" placeholder="from unit">' +
      '<span>=</span><input type="number" id="cc-factor" class="narrow" step="any" placeholder="factor">' +
      '<input type="text" id="cc-to" class="narrow" placeholder="to unit"></div>' +
      '<p class="muted">Reads as: 1 &lt;from&gt; = factor &lt;to&gt;.</p>' +
      '<button class="small primary" id="cc-add">Add converter</button></div>';
    var brk = $('#conv-break', p);
    if (brk) brk.addEventListener('click', function () { breakOut('conv'); });
    var LEN = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
    var conv = function (vId, aId, bId, outId, table) {
      var upd = function () {
        var v = parseFloat($(vId, p).value);
        if (isNaN(v)) { $(outId, p).textContent = ''; return; }
        $(outId, p).textContent = MPFormula.fmt(v * table[$(aId, p).value] / table[$(bId, p).value]) + ' ' + $(bId, p).value;
      };
      [vId, aId, bId].forEach(function (id) { $(id, p).addEventListener('input', upd); $(id, p).addEventListener('change', upd); });
      upd();
    };
    conv('#cv-len-v', '#cv-len-a', '#cv-len-b', '#cv-len-out', LEN);
    conv('#cv-w-v', '#cv-w-a', '#cv-w-b', '#cv-w-out', { g: 1, kg: 1000, oz: 28.3495, lb: 453.592 });
    var tUpd = function () {
      var v = parseFloat($('#cv-t-v', p).value);
      if (isNaN(v)) { $('#cv-t-out', p).textContent = ''; return; }
      var a = $('#cv-t-a', p).value, b = $('#cv-t-b', p).value;
      var c = a === '°C' ? v : a === '°F' ? (v - 32) * 5 / 9 : v - 273.15;
      var r = b === '°C' ? c : b === '°F' ? c * 9 / 5 + 32 : c + 273.15;
      $('#cv-t-out', p).textContent = MPFormula.fmt(r) + ' ' + b;
    };
    ['#cv-t-v', '#cv-t-a', '#cv-t-b'].forEach(function (id) { $(id, p).addEventListener('input', tUpd); $(id, p).addEventListener('change', tUpd); });
    var fUpd = function () {
      var price = parseFloat($('#cv-f-p', p).value), w = parseFloat($('#cv-f-w', p).value), u = parseFloat($('#cv-f-u', p).value);
      $('#cv-f-out', p).textContent = (isNaN(price) || !w || isNaN(u)) ? '' : '$' + (price / w * u).toFixed(2);
    };
    ['#cv-f-p', '#cv-f-w', '#cv-f-u'].forEach(function (id) { $(id, p).addEventListener('input', fUpd); });
    fUpd();
    // Saved custom converters: one working row each.
    var cbox = $('#conv-customs', p);
    customs.forEach(function (cc) {
      var card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = '<div class="row spread"><strong>' + esc(cc.name) + '</strong>' +
        '<button class="small danger" title="Delete this converter">×</button></div>' +
        '<div class="row"><input type="number" class="narrow cc-val"><span>' + esc(cc.from) + '</span>→' +
        '<strong class="cc-out"></strong><span>' + esc(cc.to) + '</span></div>' +
        '<p class="muted" style="margin-bottom:0">1 ' + esc(cc.from) + ' = ' + esc(String(cc.factor)) + ' ' + esc(cc.to) + '</p>';
      var val = $('.cc-val', card), out = $('.cc-out', card);
      var upd = function () {
        var v = parseFloat(val.value);
        out.textContent = isNaN(v) ? '' : MPFormula.fmt(v * cc.factor);
      };
      val.addEventListener('input', upd);
      $('button.danger', card).addEventListener('click', function () {
        ws().settings.customConverters = (ws().settings.customConverters || [])
          .filter(function (x) { return x.id !== cc.id; });
        MPStore.touch(); renderConvPanel(p);
      });
      cbox.appendChild(card);
    });
    $('#cc-add', p).addEventListener('click', function () {
      var name = $('#cc-name', p).value.trim();
      var from = $('#cc-from', p).value.trim();
      var to = $('#cc-to', p).value.trim();
      var factor = parseFloat($('#cc-factor', p).value);
      if (!name || !from || !to) { toast('A custom converter needs a name, a From unit and a To unit.'); return; }
      if (isNaN(factor) || factor === 0) { toast('Enter a non-zero factor: 1 ' + from + ' = factor ' + to + '.'); return; }
      ws().settings.customConverters = ws().settings.customConverters || [];
      ws().settings.customConverters.push({
        id: MPStore.uid('cc'), name: name, from: from, to: to, factor: factor
      });
      MPStore.touch();
      renderConvPanel(p);
      toast('Converter "' + name + '" added.');
    });
  }

  /* ---------------- reference picker ----------------
     Queue #5 item 1: when the element that owns the item being edited
     (a checklist or timeline) lives in a PROJECT, the picker opens
     scoped to that project's elements; the toggle in the picker header
     widens it to all ideas/elements. A loose (idea-homed) owner has no
     project scope, so its picker stays unscoped, exactly as before. */
  function refPicker(cb, scopeHome) {
    var scopable = !!(scopeHome && scopeHome !== 'idea' && ws().projects[scopeHome]);
    var scoped = scopable;
    var projName = scopable ? ws().projects[scopeHome].name : '';
    var m = openModal('Attach a reference',
      (scopable
        ? '<div class="row spread" style="margin-bottom:0.4rem"><span class="muted" id="rp-scope-note"></span>' +
          '<button class="small" id="rp-scope-btn" type="button"></button></div>'
        : '') +
      '<input type="search" id="rp-q" placeholder="Search ideas and elements…" style="width:100%">' +
      '<div id="rp-list" style="margin-top:0.5rem"></div>', [{ label: 'Cancel' }]);
    var draw = function () {
      var q = ($('#rp-q', m).value || '').toLowerCase();
      var box = $('#rp-list', m); box.innerHTML = '';
      if (scopable) {
        $('#rp-scope-note', m).textContent = scoped
          ? 'Showing elements in "' + projName + '"'
          : 'Showing all ideas and elements';
        $('#rp-scope-btn', m).textContent = scoped ? 'Show all' : 'This project only';
      }
      var byType = {};
      allElements().forEach(function (e) {
        if (scoped && e.home !== scopeHome) return;
        if (q && e.title.toLowerCase().indexOf(q) < 0 && e.type.indexOf(q) < 0) return;
        (byType[e.type] = byType[e.type] || []).push(e);
      });
      Object.keys(byType).sort().forEach(function (t) {
        var h = document.createElement('h4');
        h.textContent = TYPES[t].label; box.appendChild(h);
        byType[t].forEach(function (e) {
          var b = document.createElement('button');
          b.className = 'list-item card';
          b.innerHTML = '<span class="type-ic">' + TYPES[t].icon + '</span><span class="grow"><span class="t">' +
            esc(e.title) + '</span><br><span class="meta">' + esc(homeLabel(e)) + ' · ' + esc(e.version) + '</span></span>';
          b.addEventListener('click', function () { closeModal(); cb(e); });
          box.appendChild(b);
        });
      });
      if (!box.children.length) box.innerHTML = '<p class="muted">' +
        (scoped ? 'Nothing in this project matches — “Show all” widens the list.' : 'Nothing matches.') + '</p>';
    };
    if (scopable) $('#rp-scope-btn', m).addEventListener('click', function () { scoped = !scoped; draw(); });
    $('#rp-q', m).addEventListener('input', draw);
    draw();
  }
  function refChips(holder, item, rerender) {
    var wrap = document.createElement('span');
    (item.refs || []).forEach(function (rid) {
      var target = getEl(rid);
      var chip = document.createElement('button');
      chip.className = 'chip' + (target ? '' : ' broken');
      chip.innerHTML = (target ? TYPES[target.type].icon + ' ' + esc(target.title) : '⚠ missing reference') +
        ' <span class="x">×</span>';
      chip.addEventListener('click', function (e) {
        if (e.target.closest('.x')) {
          item.refs = item.refs.filter(function (r) { return r !== rid; });
          rerender(); return;
        }
        if (target) openElement(rid);
      });
      wrap.appendChild(chip);
    });
    var add = document.createElement('button');
    add.className = 'chip'; add.textContent = '+ Reference';
    add.addEventListener('click', function () {
      // `holder` is the owning element (checklist/timeline) at every
      // call site; its home scopes the picker (Queue #5 item 1).
      refPicker(function (e) {
        item.refs = item.refs || [];
        if (item.refs.indexOf(e.id) < 0) item.refs.push(e.id);
        rerender();
      }, holder ? holder.home : null);
    });
    wrap.appendChild(add);
    return wrap;
  }

  /* ---------------- editors: simple types ---------------- */
  function editorHead(el, extra) {
    return '<div class="row spread eh-row"><span class="row" style="flex-wrap:nowrap">' +
      '<span class="type-ic">' + TYPES[el.type].icon + '</span>' +
      '<input type="text" id="eh-title" class="eh-title" value="' + esc(el.title) + '" title="Name — edit in place">' +
      '</span><span class="row">' +
      '<span class="muted" id="eh-home">' + esc(homeLabel(el)) + '</span>' +
      '<select id="eh-status" title="Status">' + STATUSES.map(function (s) {
        return '<option' + (s === el.status ? ' selected' : '') + '>' + s + '</option>';
      }).join('') + '</select>' +
      '<input type="text" id="eh-ver" class="eh-ver" value="' + esc(el.version) + '" title="Version">' +
      '<button class="small" id="eh-props">Properties</button>' +
      '</span></div>' +
      (extra || '');
  }
  /* Header fields commit in place: they update the element (and the tab
     label / an open inspector showing the same element) without touching
     the editor DOM, so focus and tab order behave. */
  function bindEditorHead(main, el) {
    var title = $('#eh-title', main), status = $('#eh-status', main),
        ver = $('#eh-ver', main), props = $('#eh-props', main);
    if (!title || title.getAttribute('data-bound')) return;
    title.setAttribute('data-bound', '1');
    var syncInspector = function () {
      if (ui.inspectorOpen && ui.inspectorEid === el.id) renderInspector();
    };
    title.addEventListener('change', function () {
      var v = title.value.trim();
      if (v) el.title = v;
      title.value = el.title;
      touchEl(el); renderTabs(); syncInspector();
    });
    title.addEventListener('keydown', function (e) { if (e.key === 'Enter') title.blur(); });
    status.addEventListener('change', function () {
      el.status = status.value; touchEl(el); syncInspector();
    });
    ver.addEventListener('change', function () {
      var v = ver.value.trim();
      if (v) el.version = v;
      ver.value = el.version;
      touchEl(el); renderTabs(); syncInspector();
    });
    ver.addEventListener('keydown', function (e) { if (e.key === 'Enter') ver.blur(); });
    props.addEventListener('click', function () {
      if (ui.inspectorEid === el.id && ui.inspectorOpen) ui.inspectorOpen = false;
      else { ui.inspectorEid = el.id; ui.inspectorOpen = true; }
      renderInspector();
    });
  }
  function renderEditor(main, el) {
    var fn = EDITORS[el.type];
    if (fn) fn(main, el);
    else main.innerHTML = editorHead(el) + '<p class="muted">No editor for this type.</p>';
    bindEditorHead(main, el);
  }
  var EDITORS = {};
  EDITORS.note = function (main, el) {
    main.innerHTML = editorHead(el) +
      '<textarea id="ed-note" rows="18" placeholder="Write…">' + esc(el.data.text) + '</textarea>' +
      '<p class="muted">Saved automatically.</p>';
    $('#ed-note', main).addEventListener('input', function (e) {
      el.data.text = e.target.value; touchEl(el);
    });
  };
  EDITORS.link = function (main, el) {
    main.innerHTML = editorHead(el) +
      '<label>URL</label><input type="url" id="ed-lurl" value="' + esc(el.data.url) + '" style="width:100%">' +
      '<label>Note</label><textarea id="ed-lnote" rows="4">' + esc(el.data.note) + '</textarea>' +
      '<div class="row" style="margin-top:0.5rem"><button class="primary" id="ed-lopen">Open link</button></div>';
    $('#ed-lurl', main).addEventListener('change', function (e) { el.data.url = e.target.value.trim(); touchEl(el); });
    $('#ed-lnote', main).addEventListener('input', function (e) { el.data.note = e.target.value; touchEl(el); });
    $('#ed-lopen', main).addEventListener('click', function () { openExternal(el.data.url); });
  };
  EDITORS.reference = function (main, el) {
    main.innerHTML = editorHead(el) +
      '<label>Source URL (optional)</label><input type="url" id="ed-rurl" value="' + esc(el.data.url) + '" style="width:100%">' +
      '<label>Notes</label><textarea id="ed-rtext" rows="14">' + esc(el.data.text) + '</textarea>' +
      '<div class="row" style="margin-top:0.5rem"><button id="ed-ropen">Open source</button></div>';
    $('#ed-rurl', main).addEventListener('change', function (e) { el.data.url = e.target.value.trim(); touchEl(el); });
    $('#ed-rtext', main).addEventListener('input', function (e) { el.data.text = e.target.value; touchEl(el); });
    $('#ed-ropen', main).addEventListener('click', function () { openExternal(el.data.url); });
  };
  var CODE_LANGS = ['javascript', 'python', 'c', 'cpp', 'arduino', 'html', 'css', 'json', 'plain'];
  var KW = {
    javascript: 'const let var function return if else for while class new await async import export from default break continue switch case typeof',
    python: 'def return if elif else for while class import from as with try except finally lambda None True False print pass break continue in is not and or',
    c: 'int void char float double if else for while return struct sizeof static const unsigned long switch case break continue include',
    cpp: 'int void char float double if else for while return class namespace template static const unsigned long switch case break continue include new delete public private',
    arduino: 'void setup loop int pinMode digitalWrite analogWrite delay if else for while return const HIGH LOW OUTPUT INPUT',
    html: '', css: '', json: '', plain: ''
  };
  function highlightCode(code, lang) {
    var kw = {};
    (KW[lang] || '').split(' ').forEach(function (w) { if (w) kw[w] = 1; });
    var re = /(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_][A-Za-z0-9_]*)\b/g;
    if (lang === 'python') re = /(#[^\n]*)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_][A-Za-z0-9_]*)\b/g;
    var out = '', last = 0, m;
    while ((m = re.exec(code))) {
      out += esc(code.slice(last, m.index));
      if (m[1]) out += '<span class="tok-com">' + esc(m[1]) + '</span>';
      else if (m[2]) out += '<span class="tok-str">' + esc(m[2]) + '</span>';
      else if (m[3]) out += '<span class="tok-num">' + esc(m[3]) + '</span>';
      else if (m[4]) out += kw[m[4]] ? '<span class="tok-kw">' + esc(m[4]) + '</span>' : esc(m[4]);
      last = m.index + m[0].length;
    }
    out += esc(code.slice(last));
    return out;
  }
  EDITORS.code = function (main, el) {
    var mode = 'edit';
    function draw() {
      main.innerHTML = editorHead(el) +
        '<div class="toolbar"><label style="margin:0">Language</label>' +
        '<select id="ed-lang">' + CODE_LANGS.map(function (l) {
          return '<option' + (l === el.data.language ? ' selected' : '') + '>' + l + '</option>';
        }).join('') + '</select>' +
        '<button class="small" id="ed-mode">' + (mode === 'edit' ? 'View highlighted' : 'Edit') + '</button></div>' +
        (mode === 'edit'
          ? '<textarea id="ed-code" rows="18" spellcheck="false" style="font-family:ui-monospace,Consolas,monospace">' + esc(el.data.code) + '</textarea>'
          : '<pre class="codeview">' + highlightCode(el.data.code || '', el.data.language) + '</pre>');
      $('#ed-lang', main).addEventListener('change', function (e) { el.data.language = e.target.value; touchEl(el); draw(); });
      $('#ed-mode', main).addEventListener('click', function () { mode = mode === 'edit' ? 'view' : 'edit'; draw(); });
      var ta = $('#ed-code', main);
      if (ta) ta.addEventListener('input', function (e) { el.data.code = e.target.value; touchEl(el); });
      bindEditorHead(main, el);
    }
    draw();
  };
  EDITORS.checklist = function (main, el) {
    var showDone = true, showTodo = true, sortMode = 'manual';
    function counts() {
      var items = el.data.items || [];
      var done = items.filter(function (it) { return it.done; }).length;
      return { done: done, total: items.length };
    }
    function updateProgress() {
      var c = counts();
      var fill = $('#cl-prog-fill', main), txt = $('#cl-prog-text', main);
      if (fill) fill.style.width = (c.total ? Math.round(c.done / c.total * 100) : 0) + '%';
      if (txt) txt.textContent = c.done + ' of ' + c.total + ' checked';
    }
    /* Manual reorder: drag by the ⠿ handle.
       Queue #4 root cause of the "flying" item: the Queue #3 version
       kept the dragged row IN normal flow and, on each boundary
       crossing, re-inserted the row itself into its new slot and
       corrected the follow-transform with `dy -= (newTop - oldTop)`.
       But `dy` was recomputed from scratch at the top of every
       pointermove (`dy = ev.clientY - startY`), so the correction
       survived only for the remainder of that one event. On the next
       event the transform snapped back by exactly one row height, the
       crossing test (fed by the same uncorrected dy) flipped, and the
       row was re-inserted into the previous slot — an oscillation that
       reads on a real device as the item flying away from the finger.
       The in-flow re-insertion also reflowed the whole list on every
       crossing, shifting every sibling's layout mid-gesture.
       Now (placeholder drag): at drag start a same-height placeholder
       takes the row's layout slot and the row leaves the flow
       (position:absolute, pinned to its slot top, following the pointer
       by transform only). Layout positions of everything else are then
       frozen for the whole drag — the placeholder is the only node that
       ever moves, only when the pointer centre crosses a sibling
       midpoint, and siblings FLIP from snapshots taken with transforms
       cleared + a forced reflow. The follow transform is a pure
       function of the pointer delta, recomputed identically on every
       event, so there is no correction term to lose. On drop the row
       goes back into the placeholder's slot, every inline drag style is
       cleared while .cl-dragging (transition:none) is still applied,
       and the data order is committed from the DOM with NO re-render. */
    function startClDrag(e, row, handle) {
      e.preventDefault();
      if (handle.setPointerCapture) { try { handle.setPointerCapture(e.pointerId); } catch (err) {} }
      var box = row.parentNode;
      var startY = e.clientY;
      var startTop = row.offsetTop;   // #cl-items is position:relative, so offsets are box-local
      var rowH = row.offsetHeight;
      var rowW = row.offsetWidth;
      var mb = parseFloat((window.getComputedStyle ? getComputedStyle(row).marginBottom : '') || '0') || 0;
      var ph = document.createElement('div');
      ph.className = 'cl-ph';
      ph.style.height = rowH + 'px';
      ph.style.marginBottom = mb + 'px';
      box.insertBefore(ph, row);
      row.classList.add('cl-dragging');
      row.style.position = 'absolute';
      row.style.left = '0';
      row.style.top = startTop + 'px';
      row.style.width = rowW + 'px';
      row.style.marginBottom = '0';
      row.style.transform = 'translateY(0px)';
      function visibleRows() {
        return $$('.cl-row', box).filter(function (r) { return r !== row && r.style.display !== 'none'; });
      }
      function move(ev) {
        ev.preventDefault();
        var dy = ev.clientY - startY;
        row.style.transform = 'translateY(' + dy + 'px)';
        var center = startTop + dy + rowH / 2;
        var others = visibleRows();
        var before = null;
        for (var i = 0; i < others.length; i++) {
          if (center < others[i].offsetTop + others[i].offsetHeight / 2) { before = others[i]; break; }
        }
        // The placeholder's current slot, ignoring the out-of-flow
        // dragged row that still sits in the DOM wherever it started.
        var curBefore = null, sib = ph.nextElementSibling;
        while (sib) {
          if (sib !== row && sib.classList && sib.classList.contains('cl-row') && sib.style.display !== 'none') { curBefore = sib; break; }
          sib = sib.nextElementSibling;
        }
        var wantBefore = before; // node the placeholder should precede (null = end)
        if (wantBefore !== curBefore) {
          // FLIP the siblings around the placeholder's move: snapshot
          // true layout tops with transforms cleared and a forced
          // reflow, move the placeholder, invert, then play.
          others.forEach(function (r) { r.style.transition = 'none'; r.style.transform = ''; });
          void box.offsetHeight;
          var tops = {};
          others.forEach(function (r) { tops[r.getAttribute('data-i')] = r.getBoundingClientRect().top; });
          if (wantBefore) box.insertBefore(ph, wantBefore); else box.appendChild(ph);
          others.forEach(function (r) {
            var old = tops[r.getAttribute('data-i')];
            if (old == null) return;
            var d = old - r.getBoundingClientRect().top;
            if (d) r.style.transform = 'translateY(' + d + 'px)';
          });
          void box.offsetHeight;
          others.forEach(function (r) { r.style.transition = ''; r.style.transform = ''; });
        }
      }
      function up() {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        // The row returns to the placeholder's slot; every inline drag
        // style is cleared while the no-transition class is still on,
        // so nothing can animate a slide home.
        box.insertBefore(row, ph);
        box.removeChild(ph);
        $$('.cl-row', box).forEach(function (r) { r.style.transition = ''; r.style.transform = ''; });
        row.style.transform = '';
        row.style.position = ''; row.style.left = ''; row.style.top = '';
        row.style.width = ''; row.style.marginBottom = '';
        void row.offsetHeight;
        row.classList.remove('cl-dragging');
        // The DOM already shows the final order — just persist it. The
        // visible rows' new sequence goes into the slots the visible
        // items occupied, so filter-hidden items keep their places.
        var visRows = $$('.cl-row', box).filter(function (r) { return r.style.display !== 'none'; });
        var visIdx = visRows.map(function (r) { return parseInt(r.getAttribute('data-i'), 10); });
        var slots = visIdx.slice().sort(function (a, b) { return a - b; });
        var items = el.data.items, rebuilt = items.slice();
        visIdx.forEach(function (oldIdx, k) { rebuilt[slots[k]] = items[oldIdx]; });
        var changedOrder = rebuilt.some(function (it, i) { return it !== items[i]; });
        if (changedOrder) { el.data.items = rebuilt; touchEl(el); }
      }
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    }
    function draw() {
      main.innerHTML = editorHead(el) +
        '<div class="toolbar">' +
        '<label><input type="checkbox" id="cl-showdone"' + (showDone ? ' checked' : '') + '> Show checked</label>' +
        '<label><input type="checkbox" id="cl-showtodo"' + (showTodo ? ' checked' : '') + '> Show unchecked</label>' +
        '<label>Sort</label><select id="cl-sort">' +
        '<option value="manual"' + (sortMode === 'manual' ? ' selected' : '') + '>Manual order</option>' +
        '<option value="todo"' + (sortMode === 'todo' ? ' selected' : '') + '>Unchecked first</option>' +
        '<option value="done"' + (sortMode === 'done' ? ' selected' : '') + '>Checked first</option></select></div>' +
        '<div class="row" style="margin-bottom:0.6rem"><div class="progress grow"><div id="cl-prog-fill"></div></div>' +
        '<span id="cl-prog-text" class="muted"></span></div>' +
        '<div class="row" style="margin-bottom:0.6rem"><input type="text" id="cl-new" class="grow" placeholder="New checklist item…">' +
        '<button class="small primary" id="cl-add">Add</button></div>' +
        '<div id="cl-items"></div>';
      updateProgress();
      $('#cl-showdone', main).addEventListener('change', function (e) { showDone = e.target.checked; draw(); });
      $('#cl-showtodo', main).addEventListener('change', function (e) { showTodo = e.target.checked; draw(); });
      $('#cl-sort', main).addEventListener('change', function (e) { sortMode = e.target.value; draw(); });
      var box = $('#cl-items', main);
      var view = (el.data.items || []).map(function (item, i) { return { item: item, i: i }; })
        .filter(function (v) { return v.item.done ? showDone : showTodo; });
      if (sortMode === 'todo') view.sort(function (a, b) { return (a.item.done ? 1 : 0) - (b.item.done ? 1 : 0); });
      else if (sortMode === 'done') view.sort(function (a, b) { return (a.item.done ? 0 : 1) - (b.item.done ? 0 : 1); });
      if (!view.length) box.innerHTML = '<p class="muted">Nothing to show with these filters.</p>';
      view.forEach(function (v) {
        var item = v.item, i = v.i;
        var row = document.createElement('div');
        row.className = 'card cl-row';
        row.setAttribute('data-i', i);
        row.innerHTML = '<div class="row">' +
          (sortMode === 'manual' ? '<button class="cl-drag" title="Drag to reorder">⠿</button>' : '') +
          '<input type="checkbox" ' + (item.done ? 'checked' : '') + '>' +
          '<input type="text" class="grow" value="' + esc(item.text) + '"' +
          (item.done ? ' style="text-decoration:line-through"' : '') + '>' +
          '<button class="small danger">Delete</button></div><div class="cl-refs" style="margin-top:0.35rem"></div>';
        var refs = refChips(el, item, function () { touchEl(el); draw(); });
        $('.cl-refs', row).appendChild(refs);
        var handle = $('.cl-drag', row);
        if (handle) handle.addEventListener('pointerdown', function (e) { startClDrag(e, row, handle); });
        $('input[type="checkbox"]', row).addEventListener('change', function (e) {
          item.done = e.target.checked; touchEl(el);
          if (sortMode === 'manual') {
            // Update in place: no re-render, so focus and scroll stay put.
            var txt = $('input[type="text"]', row);
            if (txt) txt.style.textDecoration = item.done ? 'line-through' : '';
            row.style.display = (item.done ? showDone : showTodo) ? '' : 'none';
            updateProgress();
          } else {
            draw();
            var nr = $('#cl-items [data-i="' + i + '"] input[type="checkbox"]', main);
            if (nr) nr.focus();
          }
        });
        $('input[type="text"]', row).addEventListener('change', function (e) {
          item.text = e.target.value; touchEl(el);
        });
        $('button.danger', row).addEventListener('click', function () {
          el.data.items.splice(i, 1); touchEl(el); draw();
        });
        box.appendChild(row);
      });
      var add = function () {
        var v = $('#cl-new', main).value.trim(); if (!v) return;
        el.data.items.push({ text: v, done: false, refs: [] });
        touchEl(el); draw();
        var n = $('#cl-new', main); if (n) n.focus();
      };
      $('#cl-add', main).addEventListener('click', add);
      $('#cl-new', main).addEventListener('keydown', function (e) { if (e.key === 'Enter') add(); });
      bindEditorHead(main, el);
    }
    draw();
  };
  EDITORS.timeline = function (main, el) {
    function draw() {
      main.innerHTML = editorHead(el) + '<div id="tl-items"></div>' +
        '<div class="card"><strong>New entry</strong>' +
        '<div class="row"><input type="date" id="tl-date"><input type="time" id="tl-time">' +
        '<button class="small" id="tl-clear">Clear time</button>' +
        '<input type="text" id="tl-text" class="grow" placeholder="What happened…">' +
        '<button class="small primary" id="tl-add">Add</button></div>' +
        '<p class="muted">Time is the hour of the day (optional) — it orders entries within a day. There are no duration totals. Pressing Enter in the text field adds the entry.</p></div>';
      var box = $('#tl-items', main);
      var entries = (el.data.entries || []).slice().sort(function (a, b) {
        return (a.date + 'T' + (a.time || '00:00')).localeCompare(b.date + 'T' + (b.time || '00:00'));
      });
      entries.forEach(function (entry) {
        var i = el.data.entries.indexOf(entry);
        var row = document.createElement('div');
        row.className = 'card';
        row.setAttribute('data-eidx', i);
        row.innerHTML = '<div class="row"><input type="date" value="' + esc(entry.date) + '">' +
          '<input type="time" value="' + esc(entry.time || '') + '">' +
          '<span class="muted">' + esc(fmtTimeOfDay(entry.time)) + '</span>' +
          '<input type="text" class="grow" value="' + esc(entry.text) + '">' +
          '<button class="small danger">Delete</button></div>' +
          '<div class="row" style="margin-top:0.35rem"><button class="small tl-attach">Attach Idea</button><span class="tl-refs"></span></div>';
        var refs = refChips(el, entry, function () { touchEl(el); draw(); });
        // refChips includes its own "+ Reference" — hide it; the labelled button opens the picker.
        var addBtn = refs.lastChild; if (addBtn) addBtn.style.display = 'none';
        $('.tl-refs', row).appendChild(refs);
        $('.tl-attach', row).addEventListener('click', function () {
          refPicker(function (t) {
            entry.refs = entry.refs || [];
            if (entry.refs.indexOf(t.id) < 0) entry.refs.push(t.id);
            touchEl(el); draw();
          }, el.home);
        });
        var inputs = $$('input', row);
        // Date/time changes re-sort (and so re-render): put focus back on the
        // same field of the same entry afterwards, instead of losing it.
        var refocus = function (type) {
          var r2 = $('#tl-items [data-eidx="' + i + '"] input[type="' + type + '"]', main);
          if (r2) r2.focus();
        };
        inputs[0].addEventListener('change', function (e) { entry.date = e.target.value; touchEl(el); draw(); refocus('date'); });
        inputs[1].addEventListener('change', function (e) { entry.time = e.target.value; touchEl(el); draw(); refocus('time'); });
        inputs[2].addEventListener('change', function (e) { entry.text = e.target.value; touchEl(el); });
        $('button.danger', row).addEventListener('click', function () {
          el.data.entries.splice(i, 1); touchEl(el); draw();
        });
        box.appendChild(row);
      });
      var addEntry = function () {
        var text = $('#tl-text', main).value.trim(); if (!text) return;
        el.data.entries.push({
          date: $('#tl-date', main).value || new Date().toISOString().slice(0, 10),
          time: $('#tl-time', main).value || '', text: text, refs: []
        });
        touchEl(el); draw();
        var t = $('#tl-text', main); if (t) t.focus();
      };
      $('#tl-add', main).addEventListener('click', addEntry);
      $('#tl-text', main).addEventListener('keydown', function (e) { if (e.key === 'Enter') addEntry(); });
      $('#tl-clear', main).addEventListener('click', function () { $('#tl-time', main).value = ''; });
      bindEditorHead(main, el);
    }
    draw();
  };

  /* ---------------- editors: BoM / Measurement / Asset / 3D ---------------- */
  var BOM_STATUSES = ['To buy', 'Ordered', 'Have', 'N/A', 'Optional'];
  EDITORS.bom = function (main, el) {
    function derived(r) {
      var q = qtyValue(r.qty);
      var counted = el.data.countInTotal[r.status] !== false;
      var line = (q.value != null && r.price !== '' && r.price != null) ? q.value * Number(r.price) : null;
      return { q: q, counted: counted, line: line };
    }
    /* Refresh only the computed bits (qty note, line total, grand total)
       in place. Committing a cell must NOT re-render the table: rebuilding
       the DOM under the focused input is what used to throw focus back to
       the top of the page on Tab. */
    function updateDerived() {
      var total = 0;
      $$('#bom-body tr', main).forEach(function (tr, i) {
        var r = (el.data.rows || [])[i]; if (!r) return;
        var d = derived(r);
        if (d.counted && d.line != null) total += d.line;
        var note = $('.qty-note', tr);
        if (note) {
          note.className = 'qty-note ' + (d.q.error ? 'warn-text' : 'muted');
          note.textContent = d.q.error ? '⚠ ' + d.q.error : '= ' + MPFormula.fmt(d.q.value);
        }
        var lc = $('.bom-line', tr);
        if (lc) lc.textContent = d.line != null ? '$' + d.line.toFixed(2) : '—';
      });
      var t = $('#bom-total', main);
      if (t) t.textContent = 'Total (counted statuses): $' + total.toFixed(2);
    }
    function commit(inp) {
      var r = el.data.rows[parseInt(inp.getAttribute('data-i'), 10)];
      if (!r) return;
      var f = inp.getAttribute('data-f');
      r[f] = f === 'price' ? (inp.value === '' ? '' : parseFloat(inp.value)) : inp.value;
      touchEl(el); updateDerived();
    }
    function focusCell(i, f) {
      var n = $('[data-f="' + f + '"][data-i="' + i + '"]', main);
      if (n) { n.focus(); if (n.select) n.select(); }
    }
    function draw() {
      var rowsHtml = (el.data.rows || []).map(function (r, i) {
        var d = derived(r);
        return '<tr>' +
          '<td><input type="text" data-f="item" data-i="' + i + '" value="' + esc(r.item) + '"></td>' +
          '<td><input type="text" data-f="qty" data-i="' + i + '" value="' + esc(r.qty) + '" placeholder="1 or =inserts*2">' +
          '<div class="qty-note ' + (d.q.error ? 'warn-text' : 'muted') + '">' +
          (d.q.error ? '⚠ ' + esc(d.q.error) : '= ' + MPFormula.fmt(d.q.value)) + '</div></td>' +
          '<td><input type="number" step="0.01" data-f="price" data-i="' + i + '" value="' + esc(r.price) + '"></td>' +
          '<td><select data-f="status" data-i="' + i + '">' + BOM_STATUSES.map(function (s) {
            return '<option' + (s === r.status ? ' selected' : '') + '>' + s + '</option>';
          }).join('') + '</select></td>' +
          '<td class="bom-line">' + (d.line != null ? '$' + d.line.toFixed(2) : '—') + '</td>' +
          '<td><div class="row"><input type="text" data-f="link" data-i="' + i + '" value="' + esc(r.link || '') + '" placeholder="https://…">' +
          '<button class="small" data-go="' + i + '">Go</button></div>' +
          '<input type="text" data-f="note" data-i="' + i + '" value="' + esc(r.note || '') + '" placeholder="Note" style="margin-top:0.2rem"></td>' +
          '<td><button class="small danger" data-del="' + i + '">×</button></td></tr>';
      }).join('');
      main.innerHTML = editorHead(el) +
        '<div class="toolbar"><span>Count in Total:</span>' + BOM_STATUSES.map(function (s) {
          var on = el.data.countInTotal[s] !== false;
          return '<button class="small' + (on ? ' toggle-on' : '') + '" data-cit="' + s + '">' +
            (on ? '☑ ' : '☐ ') + esc(s) + '</button>';
        }).join('') + '</div>' +
        '<div class="table-wrap"><table class="grid bom"><colgroup>' +
        '<col style="width:23%"><col style="width:13%"><col style="width:9%"><col style="width:12%">' +
        '<col style="width:8%"><col style="width:31%"><col style="width:4%"></colgroup>' +
        '<thead><tr><th>Item</th><th>Qty</th><th>Unit $</th>' +
        '<th>Status</th><th>Line</th><th>Link / Note</th><th></th></tr></thead><tbody id="bom-body">' + rowsHtml + '</tbody></table></div>' +
        '<div class="row spread" style="margin-top:0.5rem"><button class="small primary" id="bom-add">+ Add row</button>' +
        '<strong id="bom-total"></strong></div>' +
        '<p class="muted">Qty is a number, or a formula starting with = that can reference measurements by name, e.g. =inserts*2. Totals update live. Enter moves to the same column in the next row.</p>';
      updateDerived();
      $$('[data-cit]', main).forEach(function (b) {
        b.addEventListener('click', function () {
          var s = b.getAttribute('data-cit');
          el.data.countInTotal[s] = !(el.data.countInTotal[s] !== false);
          b.classList.toggle('toggle-on', el.data.countInTotal[s]);
          b.textContent = (el.data.countInTotal[s] ? '☑ ' : '☐ ') + s;
          touchEl(el); updateDerived();
        });
      });
      $$('[data-f]', main).forEach(function (inp) {
        inp.addEventListener('change', function () { commit(inp); });
        inp.addEventListener('keydown', function (e) {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          commit(inp);
          var i = parseInt(inp.getAttribute('data-i'), 10), f = inp.getAttribute('data-f');
          if (i >= (el.data.rows || []).length - 1) {
            el.data.rows.push({ item: '', qty: '1', price: '', status: 'To buy', link: '', note: '' });
            touchEl(el); draw();
          }
          focusCell(i + 1, f);
        });
      });
      $$('[data-go]', main).forEach(function (b) {
        b.addEventListener('click', function () {
          var r = el.data.rows[parseInt(b.getAttribute('data-go'), 10)];
          if (r.link) openExternal(r.link); else toast('No link on this row.');
        });
      });
      $$('[data-del]', main).forEach(function (b) {
        b.addEventListener('click', function () {
          el.data.rows.splice(parseInt(b.getAttribute('data-del'), 10), 1);
          touchEl(el); draw();
        });
      });
      $('#bom-add', main).addEventListener('click', function () {
        el.data.rows.push({ item: '', qty: '1', price: '', status: 'To buy', link: '', note: '' });
        touchEl(el); draw();
        focusCell(el.data.rows.length - 1, 'item');
      });
      bindEditorHead(main, el);
    }
    draw();
  };

  EDITORS.measurement = function (main, el) {
    /* Committing a cell patches the Computed / Used-by cells in place
       instead of re-rendering the table — rebuilding the DOM under the
       focused input is what used to throw focus to the top of the page. */
    function patchComputed() {
      var ctx = computeMeasurements();
      var results = ctx.tables[el.id] || {};
      $$('#ms-body tr', main).forEach(function (tr, i) {
        var r = (el.data.rows || [])[i]; if (!r) return;
        var res = results[MPFormula.normKey(r.name)] || {};
        var cell = $('.ms-computed', tr);
        if (cell) cell.innerHTML = res.error
          ? '<span class="warn-text">⚠ ' + esc(res.error) + '</span>'
          : '<strong>' + MPFormula.fmt(res.value) + '</strong>';
        var used = usedBy(el, r.name);
        var uc = $('.ms-used', tr);
        if (uc) uc.textContent = used.length ? used.join('; ') : '—';
      });
      // A rename ripples into sibling formulas: refresh their text, but
      // never touch the field the user is standing in.
      $$('[data-f]', main).forEach(function (inp) {
        if (inp === document.activeElement) return;
        var r = (el.data.rows || [])[parseInt(inp.getAttribute('data-i'), 10)];
        if (r && inp.value !== String(r[inp.getAttribute('data-f')] == null ? '' : r[inp.getAttribute('data-f')])) {
          inp.value = r[inp.getAttribute('data-f')] == null ? '' : r[inp.getAttribute('data-f')];
        }
      });
    }
    function commit(inp) {
      var i = parseInt(inp.getAttribute('data-i'), 10);
      var r = el.data.rows[i]; if (!r) return false;
      var f = inp.getAttribute('data-f');
      if (f === 'name') {
        var nv = inp.value.trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(nv)) {
          toast('Invalid name: letters, numbers, underscore; no spaces; must not start with a digit.');
          inp.value = r.name;
          return false;
        }
        var old = r.name;
        if (nv !== old) {
          (el.data.rows || []).forEach(function (other) {
            if (other !== r && typeof other.value === 'string') {
              other.value = other.value.replace(new RegExp('\\b' + old.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'g'), nv);
            }
          });
          r.name = nv;
        }
        inp.value = nv;
      } else r[f] = inp.value;
      touchEl(el); patchComputed();
      return true;
    }
    function focusCell(i, f) {
      var n = $('[data-f="' + f + '"][data-i="' + i + '"]', main);
      if (n) { n.focus(); if (n.select) n.select(); }
    }
    function draw() {
      var ctx = computeMeasurements();
      var results = ctx.tables[el.id] || {};
      var rowsHtml = (el.data.rows || []).map(function (r, i) {
        var res = results[MPFormula.normKey(r.name)] || {};
        var used = usedBy(el, r.name);
        return '<tr>' +
          '<td><input type="text" data-f="name" data-i="' + i + '" value="' + esc(r.name) + '" placeholder="name_here"></td>' +
          '<td><input type="text" data-f="value" data-i="' + i + '" value="' + esc(r.value) + '" placeholder="2 or gap*2"></td>' +
          '<td class="ms-computed">' + (res.error ? '<span class="warn-text">⚠ ' + esc(res.error) + '</span>'
                              : '<strong>' + MPFormula.fmt(res.value) + '</strong>') + '</td>' +
          '<td><input type="text" data-f="unit" data-i="' + i + '" value="' + esc(r.unit || '') + '"></td>' +
          '<td><input type="text" data-f="note" data-i="' + i + '" value="' + esc(r.note || '') + '"></td>' +
          '<td class="ms-used muted">' + (used.length ? esc(used.join('; ')) : '—') + '</td>' +
          '<td><button class="small" data-dup="' + i + '">Duplicate</button> ' +
          '<button class="small danger" data-del="' + i + '">×</button></td></tr>';
      }).join('');
      main.innerHTML = editorHead(el) +
        '<div class="table-wrap"><table class="grid"><thead><tr><th>Name</th><th>Value / Formula</th>' +
        '<th>= Computed</th><th>Unit</th><th>Note</th><th>Used by</th><th></th></tr></thead><tbody id="ms-body">' +
        rowsHtml + '</tbody></table></div>' +
        '<button class="small primary" id="ms-add">+ Add measurement</button>' +
        '<p class="muted">Names: letters, numbers, underscore; no spaces; must not start with a digit. ' +
        'Formulas reference rows here by name, or rows in other tables as TableTitle.row_name. ' +
        'Renaming a row updates references inside this table; anything that breaks shows ⚠ instead of failing silently. ' +
        'Enter moves to the same column in the next row.</p>';
      $$('[data-f]', main).forEach(function (inp) {
        inp.addEventListener('change', function () { commit(inp); });
        inp.addEventListener('keydown', function (e) {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          if (!commit(inp)) return;
          var i = parseInt(inp.getAttribute('data-i'), 10), f = inp.getAttribute('data-f');
          if (i >= (el.data.rows || []).length - 1) {
            el.data.rows.push({ name: 'new_value', value: '0', unit: '', note: '' });
            touchEl(el); draw();
          }
          focusCell(i + 1, f);
        });
      });
      $$('[data-dup]', main).forEach(function (b) {
        b.addEventListener('click', function () {
          var i = parseInt(b.getAttribute('data-dup'), 10);
          var c = MPStore.deepCopy(el.data.rows[i]);
          c.name = c.name + '_copy';
          el.data.rows.splice(i + 1, 0, c);
          touchEl(el); draw();
        });
      });
      $$('[data-del]', main).forEach(function (b) {
        b.addEventListener('click', function () {
          el.data.rows.splice(parseInt(b.getAttribute('data-del'), 10), 1);
          touchEl(el); draw();
        });
      });
      $('#ms-add', main).addEventListener('click', function () {
        el.data.rows.push({ name: 'new_value', value: '0', unit: '', note: '' });
        touchEl(el); draw();
        focusCell(el.data.rows.length - 1, 'name');
      });
      bindEditorHead(main, el);
    }
    draw();
  };

  function fileToDataUrl(file) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { res(r.result); };
      r.onerror = rej;
      r.readAsDataURL(file);
    });
  }
  function attachFile(el, file) {
    if (uploadBlocked()) { toast('File upload is disabled in Privacy settings.'); return Promise.resolve(false); }
    el.data.fileName = file.name;
    el.data.fileType = file.type || '';
    el.data.fileSize = file.size;
    el.data.assetFile = el.id + '-' + file.name.replace(/[^\w.\-]+/g, '_');
    if (S.mode === 'folder') {
      return MPStore.saveAsset(el, file).then(function () {
        el.data.dataUrl = null; touchEl(el); return true;
      });
    }
    if (file.size > 3.5 * 1024 * 1024) {
      toast('That file is ' + fmtBytes(file.size) + ' — too large for browser storage. Connect a folder to store big files.');
      return Promise.resolve(false);
    }
    return fileToDataUrl(file).then(function (url) {
      el.data.dataUrl = url; touchEl(el); return true;
    });
  }
  function downloadElementFile(el) {
    MPStore.readAsset(el).then(function (blob) {
      if (!blob) { toast('No file stored for this element.'); return; }
      downloadBlob(blob, el.data.fileName || 'file');
    });
  }
  EDITORS.asset = function (main, el) {
    function draw() {
      var blocked = uploadBlocked();
      main.innerHTML = editorHead(el) +
        (blocked ? '<div class="card warn-text">File upload is disabled in Privacy settings.</div>' : '') +
        '<div class="card" id="as-drop" style="text-align:center;padding:1.2rem">' +
        (el.data.fileName
          ? '<strong>' + esc(el.data.fileName) + '</strong><br><span class="muted">' +
            esc(el.data.fileType || 'file') + ' · ' + fmtBytes(el.data.fileSize) + '</span>'
          : '<span class="muted">No file yet. Pick one, or drag and drop it here.</span>') +
        '<div class="row" style="justify-content:center;margin-top:0.6rem">' +
        '<button class="small primary" id="as-pick"' + (blocked ? ' disabled' : '') + '>Choose file…</button>' +
        (el.data.fileName ? '<button class="small" id="as-dl">Download</button>' : '') +
        '<input type="file" id="as-file" class="hidden"></div></div>';
      $('#as-pick', main).addEventListener('click', function () { $('#as-file', main).click(); });
      $('#as-file', main).addEventListener('change', function (e) {
        if (e.target.files[0]) attachFile(el, e.target.files[0]).then(function (ok) { if (ok) draw(); });
      });
      var dl = $('#as-dl', main);
      if (dl) dl.addEventListener('click', function () { downloadElementFile(el); });
      var drop = $('#as-drop', main);
      drop.addEventListener('dragover', function (e) { e.preventDefault(); });
      drop.addEventListener('drop', function (e) {
        e.preventDefault();
        if (e.dataTransfer.files[0]) attachFile(el, e.dataTransfer.files[0]).then(function (ok) { if (ok) draw(); });
      });
      bindEditorHead(main, el);
    }
    draw();
  };
  EDITORS.model3d = function (main, el) {
    var viewer = null;
    function cleanup() { if (viewer && viewer.dispose) viewer.dispose(); viewer = null; }
    ui.editorCleanup = cleanup;
    function draw() {
      cleanup();
      main.innerHTML = editorHead(el) +
        (uploadBlocked() ? '<div class="card warn-text">File upload is disabled in Privacy settings.</div>' : '') +
        '<div class="toolbar"><button class="small primary" id="m3-pick"' + (uploadBlocked() ? ' disabled' : '') + '>Import model (STL / OBJ / 3MF / STEP)…</button>' +
        '<input type="file" id="m3-file" accept=".stl,.obj,.3mf,.step,.stp" class="hidden">' +
        (el.data.fileName ? '<span class="muted">' + esc(el.data.fileName) + ' · ' + fmtBytes(el.data.fileSize) + '</span>' : '') +
        (el.data.fileName ? '<button class="small" id="m3-snap">Snapshot to clipboard</button>' +
          '<button class="small" id="m3-slicer">Download for slicer</button>' : '') + '</div>' +
        '<div id="m3-view"></div>' +
        '<p class="muted">Download for slicer saves the model file — open it in Bambu Studio, OrcaSlicer, PrusaSlicer or Cura. STEP files are stored but cannot be previewed.</p>';
      $('#m3-pick', main).addEventListener('click', function () { $('#m3-file', main).click(); });
      $('#m3-file', main).addEventListener('change', function (e) {
        if (e.target.files[0]) attachFile(el, e.target.files[0]).then(function (ok) { if (ok) draw(); });
      });
      var box = $('#m3-view', main);
      box.addEventListener('dragover', function (e) { e.preventDefault(); });
      box.addEventListener('drop', function (e) {
        e.preventDefault();
        if (e.dataTransfer.files[0]) attachFile(el, e.dataTransfer.files[0]).then(function (ok) { if (ok) draw(); });
      });
      if (!el.data.fileName) {
        box.innerHTML = '<div class="card muted" style="text-align:center;padding:1.4rem">No model yet. Import one, or drop it here.</div>';
        return;
      }
      var ext = (el.data.fileName.split('.').pop() || '').toLowerCase();
      if (ext === 'step' || ext === 'stp') {
        box.innerHTML = '<div class="card">Preview is not available for STEP files. The file is stored — use Download for slicer, or export an STL from your CAD tool for a preview.</div>';
      } else {
        box.innerHTML = '<div class="viewer3d" id="m3-canvas"></div>';
        MPStore.readAsset(el).then(function (blob) {
          if (!blob) { box.innerHTML = '<div class="card warn-text">The model file could not be loaded from storage.</div>'; return; }
          return MPViewer3D.mount($('#m3-canvas', main), blob, el.data.fileName).then(function (v) {
            viewer = v;
            if (v.step) box.innerHTML = '<div class="card">Preview is not available for STEP files.</div>';
          });
        }).catch(function (err) {
          box.innerHTML = '<div class="card warn-text">Viewer error: ' + esc(err.message) + '</div>';
        });
      }
      var snap = $('#m3-snap', main);
      if (snap) snap.addEventListener('click', function () {
        if (!viewer || !viewer.snapshot) { toast('Nothing to snapshot yet.'); return; }
        viewer.snapshot(function (blob) {
          if (!blob) { toast('Snapshot failed in this browser.'); return; }
          if (navigator.clipboard && window.ClipboardItem) {
            var item = {}; item[blob.type] = blob;
            navigator.clipboard.write([new ClipboardItem(item)])
              .then(function () { toast('Snapshot copied — paste it anywhere.'); })
              .catch(function () { downloadBlob(blob, 'snapshot.png'); toast('Clipboard blocked here; snapshot downloaded instead.'); });
          } else {
            downloadBlob(blob, 'snapshot.png');
            toast('Clipboard images are not supported here; snapshot downloaded instead.');
          }
        });
      });
      var sl = $('#m3-slicer', main);
      if (sl) sl.addEventListener('click', function () { downloadElementFile(el); });
      bindEditorHead(main, el);
    }
    draw();
  };

  /* ---------------- editor: Sketch ---------------- */
  EDITORS.sketch = function (main, el) {
    var W = 960, H = 660;
    var data = el.data;
    /* Remembered sketch setup (Queue #4 item 6): the whole toolbar /
       settings-column state persists in settings.sketch and is restored
       whenever any sketch opens. Workspaces saved before this existed
       fall back to the legacy per-key settings (sketchPressure,
       sketchSmooth, …), which are still written alongside so nothing
       older breaks. Fresh workspaces start from the defaults here —
       including pen thickness 4 (item 9). */
    var SKDEF = {
      tool: 'pen', thickness: 4, color: '#2b2f36', shapeKind: 'rectangle',
      equalLock: false, sizeMode: 'edge', dimDir: 'h', eraserMode: 'whole',
      eraserSize: 14, pressureOn: true, pressRamp: 'normal', pressGain: 1,
      pressGate: 0, smooth: 0, stab: 0, inkMode: false,
      selMode: 'single', rotLock: false, textSize: 16, unitMm: 0
    };
    var SK = (function () {
      var s = {}, saved = ws().settings.sketch || {}, st = ws().settings;
      Object.keys(SKDEF).forEach(function (k) { s[k] = saved[k] !== undefined ? saved[k] : SKDEF[k]; });
      if (saved.pressureOn === undefined && st.sketchPressure !== undefined) s.pressureOn = st.sketchPressure !== false;
      if (saved.smooth === undefined && st.sketchSmooth !== undefined) s.smooth = st.sketchSmooth;
      if (saved.stab === undefined && st.sketchStab !== undefined) s.stab = st.sketchStab;
      if (saved.pressGate === undefined && st.sketchGate !== undefined) s.pressGate = st.sketchGate;
      if (saved.pressRamp === undefined && st.sketchRamp !== undefined) s.pressRamp = st.sketchRamp;
      if (saved.pressGain === undefined && st.sketchGain !== undefined) s.pressGain = st.sketchGain;
      if (saved.inkMode === undefined && st.inkMode !== undefined) s.inkMode = st.inkMode === true;
      return s;
    })();
    function saveSketchSettings() {
      ws().settings.sketch = {
        tool: tool, thickness: thickness, color: color, shapeKind: shapeKind,
        equalLock: equalLock, sizeMode: sizeMode, dimDir: dimDir,
        eraserMode: eraserMode, eraserSize: eraserSize,
        pressureOn: pressureOn, pressRamp: pressRamp, pressGain: pressGain,
        pressGate: pressGate, smooth: smoothLevel, stab: stabLevel,
        inkMode: inkMode, selMode: selModeLegacy(), selTool: selTool, selRule: selRule,
        rotLock: rotLock, textSize: textSize, unitMm: data.unitMm || 10
      };
      var st = ws().settings;
      st.sketchPressure = pressureOn; st.sketchSmooth = smoothLevel; st.sketchStab = stabLevel;
      st.sketchGate = pressGate; st.sketchRamp = pressRamp; st.sketchGain = pressGain; st.inkMode = inkMode;
      MPStore.touch();
    }
    var tool = SK.tool, thickness = SK.thickness, color = SK.color;
    var shapeKind = SK.shapeKind, equalLock = SK.equalLock === true, sizeMode = SK.sizeMode, sizeVal = '';
    var dimDir = SK.dimDir; // dimension direction: 'h' horizontal lock, 'v' vertical lock, 'free'
    var eraserMode = SK.eraserMode, eraserSize = SK.eraserSize, hoverP = null;
    /* Select tool mode (Queue #4 item 2, restructured by Queue #5
       item 2): two axes — the gesture (selTool: 'single' | 'box' |
       'free') and, shared by Box and Freeform, the include rule
       (selRule: 'touch' | 'contain'). Workspaces saved by Queue #4
       builds hold a single selMode ('single' | 'touch' | 'contain' |
       'free'); it migrates onto the two axes here, and
       saveSketchSettings keeps writing the legacy value alongside, so
       an older build opening the same workspace still reads its mode.
       Freeform used to select by bbox centre; it now follows the
       shared rule, and its migration default is 'contain'. */
    var selTool, selRule;
    (function () {
      var savedSketch = ws().settings.sketch || {};
      if (savedSketch.selTool) {
        selTool = savedSketch.selTool;
        selRule = savedSketch.selRule === 'contain' ? 'contain' : 'touch';
        return;
      }
      var lm = SK.selMode || 'single';
      if (lm === 'touch' || lm === 'box-touch') { selTool = 'box'; selRule = 'touch'; }
      else if (lm === 'contain' || lm === 'box-contain') { selTool = 'box'; selRule = 'contain'; }
      else if (lm === 'free' || lm === 'freeform') { selTool = 'free'; selRule = 'contain'; }
      else { selTool = 'single'; selRule = 'touch'; }
    })();
    function selModeLegacy() {
      if (selTool === 'box') return selRule === 'contain' ? 'contain' : 'touch';
      if (selTool === 'free') return 'free';
      return 'single';
    }
    var rotLock = SK.rotLock === true;      // view rotation lock (item 8)
    var textSize = SK.textSize || 16;       // Text tool font size, world units (item 5)
    if (SK.unitMm) data.unitMm = SK.unitMm; // last-used grid unit wins (item 6)
    /* View transform (session-only, never saved into the drawing):
       screen = T + R(rot) · (z · world), T = (tx, ty) in unit space.
       Export ignores the view entirely and renders the sheet unrotated. */
    var view = { z: 1, tx: 0, ty: 0, rot: 0 };
    var touchPtrs = {};      // pointerId -> {x, y} client coords (touch only)
    var gesture = null;      // active two-finger gesture state
    var gestureBlock = false; // true after a gesture until every finger lifts
    var pendingGlide = null; // pan velocity held until the last finger lifts (inertia)
    var chipTimer = null;
    var selected = null; // {layerId, index} — the single selection, when exactly one item is selected
    var selRefs = [];    // every selected item (item 2 multi-selection); `selected` mirrors it at length 1
    var marquee = null;  // in-progress box/freeform selection drag {mode, x0, y0, pts}
    var moveGroup = null; // originals for a (possibly group) move drag
    var textEdit = null; // open inline text editor {ref, wp, ta} (item 5)
    function selList() { return selRefs.length ? selRefs : (selected ? [selected] : []); }
    function setSel(refs) {
      selRefs = refs || [];
      selected = selRefs.length === 1 ? selRefs[0] : null;
    }
    var undoStack = [], redoStack = [];
    var drawing = null, dragStart = null, moveOff = null, panning = null;
    var rotating = null, resizing = null; // in-progress rotate / image-resize drags
    var selGeom = null; // hit geometry for the selection handles, refreshed by paint()
    var imgCache = {};  // image source key -> {img, ok} for 'image' items
    var pressureOn = SK.pressureOn !== false;
    // Smooth and Stabilizer are 0–10 scales (Queue #3). The settings were
    // migrated at boot; per-stroke smooth values are migrated just below.
    var smoothLevel = Math.min(10, Math.max(0, parseInt(SK.smooth, 10) || 0));
    var stabLevel = Math.min(10, Math.max(0, parseInt(SK.stab, 10) || 0));
    if (!data._smoothV2) {
      // Strokes saved by older builds store smoothing as 0–3 passes.
      var SMOOTH_MIGRATE = [0, 3, 6, 10];
      data.layers.forEach(function (lay) {
        (lay.items || []).forEach(function (it) {
          if (it.kind === 'stroke' && typeof it.smooth === 'number') {
            it.smooth = SMOOTH_MIGRATE[Math.min(3, Math.max(0, Math.round(it.smooth)))];
          }
        });
      });
      data._smoothV2 = true;
      touchEl(el);
    }
    /* Pen pipeline state (item 15): the live stroke is composited over a
       snapshot of the rest of the scene and repainted on rAF, fed by
       coalesced pen samples; predicted samples draw a fading tail that
       is never stored. penDownId gives palm rejection: while a pen is
       down, touch pointers are ignored entirely. */
    var penDownId = null;
    var predictedPts = [];       // [[x, y, factor], ...] display-only tail
    var baseCanvas = null;       // scene snapshot under the live stroke
    var rafId = null;            // shared rAF handle (live stroke + inertia)
    /* Two-finger inertia (item 16): pan velocity sampled during the
       gesture, in unit-space per frame; glides with exponential decay. */
    var inertiaOn = ws().settings.gestureInertia !== false;
    var glide = null;            // {vx, vy} while gliding
    var gestureVel = [];         // [{t, x, y}] recent midpoint samples (unit space)
    var INERTIA_DECAY = 0.94;    // velocity multiplier per frame
    // Pressure mapping (settings, adjusted in the Pen reveal): a gate
    // below which pressure counts as 0, a ramp curve (soft/normal/firm),
    // and a gain on the pressure contribution. Applied at capture time;
    // existing strokes keep the factors they were drawn with.
    // Ink mode: the live stroke renders as a plain fast polyline (no
    // pressure widths, no smoothing, no predicted tail) and the full
    // rendering only happens when the stroke commits on pen-up — the
    // Boox Notes trick. Capture is identical either way.
    var inkMode = SK.inkMode === true;
    var pressGate = Math.min(0.4, Math.max(0, parseFloat(SK.pressGate) || 0));
    var pressRamp = SK.pressRamp || 'normal';
    var pressGain = Math.min(1.5, Math.max(0.5, parseFloat(SK.pressGain) || 1));
    var RAMP_EXP = { soft: 0.7, normal: 1, firm: 1.4 };
    function pressFactor(e) {
      if (!pressureOn) return 1;
      var pr = (e && e.pressure && e.pressure > 0) ? e.pressure : 0.6;
      if (pr <= pressGate) pr = 0;
      else pr = (pr - pressGate) / (1 - pressGate);
      pr = Math.pow(pr, RAMP_EXP[pressRamp] || 1);
      return 0.5 + pr * pressGain;
    }
    function fitFont(c, text, maxW, startPx, weight) {
      var px = startPx;
      var set = function () { c.font = (weight ? weight + ' ' : '') + px + 'px system-ui'; };
      set();
      while (px > 9 && c.measureText(text).width > maxW) { px -= 1; set(); }
    }

    main.innerHTML = editorHead(el) +
      '<div class="sketch-wrap">' +
      '<div class="toolbar" id="sk-controls">' +
      '<button class="small" id="sk-undo">Undo</button><button class="small" id="sk-redo">Redo</button>' +
      '<button class="small" id="sk-zin">Zoom +</button><button class="small" id="sk-zout">Zoom −</button><button class="small" id="sk-zfit">Fit</button>' +
      '<span class="sep"></span><button class="small" id="sk-img">Insert image</button>' +
      '<input type="file" id="sk-imgfile" accept="image/*" class="hidden">' +
      '<span class="sep"></span><label style="margin:0">Tools</label><select id="sk-toolsside">' +
      '<option value="left"' + (ws().settings.toolsSide !== 'right' ? ' selected' : '') + '>Left</option>' +
      '<option value="right"' + (ws().settings.toolsSide === 'right' ? ' selected' : '') + '>Right</option></select>' +
      '</div>' +
      '<div class="sketch-body' + (ws().settings.toolsSide === 'right' ? ' tools-right' : '') + '">' +
      '<div class="sketch-tools-v" id="sk-tools">' +
      ['select', 'pen', 'highlight', 'eraser', 'shape', 'dim', 'label', 'text'].map(function (t) {
        return '<button class="small" data-tool="' + t + '">' + t[0].toUpperCase() + t.slice(1) + '</button>';
      }).join('') +
      '</div>' +
      '<div class="sketch-main"><div class="sketch-canvas-box"><canvas class="sketch" id="sk-canvas" width="960" height="660"></canvas>' +
      '<button id="sk-rotlock" class="sk-rotchip sk-rotlock" title="Rotation lock: two-finger twist will not rotate the view">🔓</button>' +
      '<div id="sk-rotchip" class="sk-rotchip hidden" title="View rotation — tap to reset"></div></div></div>' +
      // Tool settings column (right side, Photoshop-style): the active
      // tool's options, the selection bar, and the canvas/layer controls
      // live here. It collapses to the thin strip beside it.
      '<div class="sketch-settings" id="sk-settings">' +
      '<div class="sk-set-block"><strong>Tool settings</strong><div class="toolbar" id="sk-opts"></div></div>' +
      '<div id="sk-selbar"></div>' +
      '<div class="sk-set-block"><strong>Canvas</strong>' +
      '<div class="row"><label style="margin:0">Template</label><select id="sk-template">' +
      ['dots', 'grid', 'graph', 'blank'].map(function (t) {
        return '<option' + (t === data.template ? ' selected' : '') + '>' + t + '</option>';
      }).join('') + '</select></div>' +
      '<div class="row"><label style="margin:0">1 square =</label>' +
      '<input type="number" id="sk-unit" class="narrow" min="1" max="100" step="1" value="' + (data.unitMm || 10) + '"><span class="muted">mm</span></div>' +
      '<label style="margin:0"><input type="checkbox" id="sk-inertia"' + (inertiaOn ? ' checked' : '') + '> Inertia — two-finger pans glide to a stop</label>' +
      '<label style="margin:0"><input type="checkbox" id="sk-rotlock2"' + (rotLock ? ' checked' : '') + '> Rotation lock — two-finger twist will not rotate the view</label>' +
      '<div class="row"><button class="small" id="sk-export">Export preview</button>' +
      '<button class="small" id="sk-copy">Copy image</button></div></div>' +
      '<div class="sk-set-block"><strong>Layers</strong><div id="sk-layers"></div></div>' +
      '</div>' +
      '<button id="sk-settoggle" title="Show or hide the tool settings column">›</button>' +
      '</div></div>';
    var canvas = $('#sk-canvas', main), ctx = canvas.getContext('2d');

    function activeLayer() {
      return data.layers.filter(function (l) { return l.id === data.activeLayerId; })[0] || data.layers[0];
    }
    function pushUndo() {
      undoStack.push(JSON.stringify(data.layers));
      if (undoStack.length > 60) undoStack.shift();
      redoStack = [];
    }
    function changed() { touchEl(el); draw(); }
    function paperColor() {
      return getComputedStyle(document.documentElement).getPropertyValue('--canvas-bg').trim() || '#f7f5ef';
    }
    /* Tiles the template over the visible world rectangle [x0,y0]-[x1,y1].
       The canvas is infinite, so the pattern is anchored to the world
       origin and drawn wherever the view currently is. One square is
       unitMm millimetres: step (world px) = unitMm × pxPerMm, the same
       conversion the dimension auto-measure uses. */
    function drawGrid(c, unit, x0, y0, x1, y1) {
      if (data.template === 'blank') return;
      c.save();
      c.strokeStyle = 'rgba(90,110,140,0.35)'; c.fillStyle = 'rgba(90,110,140,0.5)';
      c.lineWidth = 1 / unit;
      var step = (data.unitMm || 10) * (data.pxPerMm || 3);
      while (step * unit < 4) step *= 5; // keep loops bounded when zoomed far out
      var gx0 = Math.floor(x0 / step) * step, gy0 = Math.floor(y0 / step) * step;
      if (data.template === 'dots') {
        for (var x = gx0; x <= x1; x += step) for (var y = gy0; y <= y1; y += step) {
          c.beginPath(); c.arc(x, y, 1.6 / unit, 0, 7); c.fill();
        }
      } else {
        var major = step * 5;
        for (var gx = gx0; gx <= x1; gx += step) {
          c.beginPath(); c.moveTo(gx, y0); c.lineTo(gx, y1);
          c.strokeStyle = (data.template === 'graph' && Math.round(gx / step) % 5 === 0) ? 'rgba(90,110,140,0.7)' : 'rgba(90,110,140,0.3)';
          c.stroke();
        }
        for (var gy = gy0; gy <= y1; gy += step) {
          c.beginPath(); c.moveTo(x0, gy); c.lineTo(x1, gy);
          c.strokeStyle = (data.template === 'graph' && Math.round(gy / step) % 5 === 0) ? 'rgba(90,110,140,0.7)' : 'rgba(90,110,140,0.3)';
          c.stroke();
        }
      }
      c.restore();
    }
    function dimText(it) {
      if (it.ref) {
        var r = resolveDimRef(it.ref);
        if (r.error) return '⚠ ' + it.ref;
        return MPFormula.fmt(r.value);
      }
      if (it.value) return it.value;
      var ppm = data.pxPerMm || 3;
      if (it.dir === 'v') return MPFormula.fmt(Math.abs(it.h) / ppm);
      if (it.dir === 'free') return MPFormula.fmt(Math.sqrt(it.w * it.w + it.h * it.h) / ppm);
      return MPFormula.fmt(Math.abs(it.w) / ppm);
    }
    /* ---- parametric dimensions (Queue #4 item 7) ----
       A dimension's reference resolves ONLY against Measurement
       elements in the same home (the same project, or loose ideas for
       an idea sketch) — the Fusion rule that a sketch is driven by its
       own project's parameters. Association model: dimensions are free
       stamps, so a dimension BINDS to the item it was placed on — at
       creation, the topmost non-dimension item under the drag's start,
       end or midpoint (the item gets a stable id if it lacks one, and
       the dim stores it as boundId). A bound dim drives that item's
       span along the dim's axis AND its own stamp span; an unbound dim
       drives only its own span. Bindings re-apply when the sketch
       opens (applyDimBindings) and whenever a ref is committed in the
       selection bar, so editing a Measurement and reopening the sketch
       resizes the geometry. A broken ref shows ⚠ (dimText) and leaves
       geometry untouched. Values are read as millimetres, the sketch's
       own unit. */
    function scopedTables() {
      return allElements().filter(function (e) { return e.type === 'measurement' && e.home === el.home; });
    }
    function scopedLookup() {
      var tables = scopedTables(), results = {}, lookup = {};
      function build() {
        lookup = {};
        tables.forEach(function (t) {
          var res = results[t.id] || {};
          (t.data.rows || []).forEach(function (r) {
            var key = MPFormula.normKey(r.name), full = MPFormula.normKey(t.title + '.' + r.name);
            var entry = res[key];
            if (entry) { if (!(key in lookup)) lookup[key] = entry; lookup[full] = entry; }
          });
        });
      }
      function external(key) {
        var e = lookup[key];
        if (!e) return undefined;
        if (e.error) { var err = new Error(e.error); err.code = e.code || 'unknown'; throw err; }
        return e.value;
      }
      tables.forEach(function (t) { results[t.id] = MPFormula.evaluateTable(t.data.rows || [], t.title, null); });
      build();
      tables.forEach(function (t) { results[t.id] = MPFormula.evaluateTable(t.data.rows || [], t.title, external); });
      build();
      return lookup;
    }
    function resolveDimRef(ref) {
      var lookup = scopedLookup();
      try {
        var v = MPFormula.evaluate(ref, function (name) {
          var e = lookup[MPFormula.normKey(name)];
          if (!e) { var err = new Error('Unknown measurement "' + name + '"'); err.code = 'unknown'; throw err; }
          if (e.error) { var e2 = new Error(e.error); e2.code = e.code || 'unknown'; throw e2; }
          return e.value;
        });
        return { value: v, error: null };
      } catch (err) { return { value: null, error: err.message }; }
    }
    /* Suggestion rows for the dim value/ref inputs: every Measurement
       row in the same project, filtered by the typed text. `ref` is the
       bare row name, or the qualified TableTitle.row when two tables
       in the project share a row name. */
    function dimSuggestions(q) {
      var lookup = scopedLookup();
      var nq = MPFormula.normKey(q || '');
      var counts = {};
      scopedTables().forEach(function (t) {
        (t.data.rows || []).forEach(function (r) {
          var b = MPFormula.normKey(r.name); counts[b] = (counts[b] || 0) + 1;
        });
      });
      var out = [];
      scopedTables().forEach(function (t) {
        (t.data.rows || []).forEach(function (r) {
          var bare = MPFormula.normKey(r.name), full = MPFormula.normKey(t.title + '.' + r.name);
          if (nq && bare.indexOf(nq) < 0 && full.indexOf(nq) < 0) return;
          var e = lookup[bare];
          out.push({
            ref: counts[bare] > 1 ? (t.title + '.' + r.name) : r.name,
            label: t.title + ' · ' + r.name + ' = ' + (e && !e.error ? MPFormula.fmt(e.value) : '⚠') + (r.unit ? ' ' + r.unit : ''),
            value: e && !e.error ? e.value : null
          });
        });
      });
      return out;
    }
    function dimSpanPx(it) {
      if (it.dir === 'v') return Math.abs(it.h);
      if (it.dir === 'free') return Math.sqrt(it.w * it.w + it.h * it.h);
      return Math.abs(it.w);
    }
    function setDimSpanPx(it, px) {
      if (it.dir === 'v') it.h = it.h < 0 ? -px : px;
      else if (it.dir === 'free') {
        var cur = dimSpanPx(it) || 1, f = px / cur;
        it.w *= f; it.h *= f;
      } else it.w = it.w < 0 ? -px : px;
    }
    function findItemById(id) {
      if (!id) return null;
      for (var li = 0; li < data.layers.length; li++) {
        var items = data.layers[li].items || [];
        for (var ii = 0; ii < items.length; ii++) {
          if (items[ii].id === id) return { item: items[ii], layerId: data.layers[li].id, index: ii };
        }
      }
      return null;
    }
    /* Scale an item so its span along the dim's axis becomes targetPx,
       anchored at its bbox min corner. Strokes scale their points;
       shapes/images scale their extents. Returns true when geometry
       actually changed. */
    function scaleItemSpan(item, dir, targetPx, dim) {
      if (item.kind !== 'stroke' && item.kind !== 'shape' && item.kind !== 'image') return false;
      var b = itemBBoxRaw(item), cur;
      if (dir === 'v') cur = b.h;
      else if (dir === 'free') {
        var dl = Math.sqrt(dim.w * dim.w + dim.h * dim.h) || 1;
        var ux = dim.w / dl, uy = dim.h / dl;
        var ps = [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]]
          .map(function (pt) { return pt[0] * ux + pt[1] * uy; });
        cur = Math.max.apply(null, ps) - Math.min.apply(null, ps);
      } else cur = b.w;
      if (!cur || cur <= 0) return false;
      var f = targetPx / cur;
      if (Math.abs(f - 1) < 0.0001) return false;
      if (item.kind === 'stroke') {
        item.points = (item.points || []).map(function (pt) {
          var nx = pt[0], ny = pt[1];
          if (dir === 'h') nx = b.x + (pt[0] - b.x) * f;
          else if (dir === 'v') ny = b.y + (pt[1] - b.y) * f;
          else { nx = b.x + (pt[0] - b.x) * f; ny = b.y + (pt[1] - b.y) * f; }
          var np = [nx, ny]; if (pt[2] != null) np.push(pt[2]); return np;
        });
      } else if (dir === 'h') item.w *= f;
      else if (dir === 'v') item.h *= f;
      else { item.w *= f; item.h *= f; }
      return true;
    }
    /* Drive one dimension from its reference. Broken ref (or no ref):
       geometry stays exactly as it was. Returns true on any change. */
    function driveDim(it) {
      if (!it.ref) return false;
      var r = resolveDimRef(it.ref);
      if (r.error || r.value == null) return false;
      var target = r.value * (data.pxPerMm || 3), changedGeo = false;
      var bound = it.boundId ? findItemById(it.boundId) : null;
      if (bound && bound.item !== it) {
        if (scaleItemSpan(bound.item, it.dir, target, it)) changedGeo = true;
      }
      if (Math.abs(dimSpanPx(it) - target) > 0.01) { setDimSpanPx(it, target); changedGeo = true; }
      return changedGeo;
    }
    function applyDimBindings() {
      var any = false;
      data.layers.forEach(function (lay) {
        (lay.items || []).forEach(function (it) {
          if (it.kind === 'dim' && it.ref && driveDim(it)) any = true;
        });
      });
      if (any) touchEl(el);
      return any;
    }
    /* The bind target for a dimension drag: the topmost stroke/shape/
       image whose bbox contains the drag's start, end or midpoint. */
    function itemUnderForBind(pts) {
      for (var li = data.layers.length - 1; li >= 0; li--) {
        var L = data.layers[li]; if (!L.visible) continue;
        for (var ii = L.items.length - 1; ii >= 0; ii--) {
          var cand = L.items[ii];
          if (cand.kind !== 'stroke' && cand.kind !== 'shape' && cand.kind !== 'image') continue;
          var b = itemBBox(cand);
          for (var k = 0; k < pts.length; k++) {
            if (pts[k].x >= b.x - 6 && pts[k].x <= b.x + b.w + 6 &&
                pts[k].y >= b.y - 6 && pts[k].y <= b.y + b.h + 6) return cand;
          }
        }
      }
      return null;
    }
    /* Resolve (and cache) the bitmap for an 'image' item. Folder mode
       reads the asset file through MPStore; browser mode uses the stored
       data URL. A finished load repaints so the picture pops in. */
    function imageFor(it) {
      var key = it.assetFile || (it.dataUrl ? 'data:' + it.dataUrl.length + ':' + it.dataUrl.slice(-24) : null);
      if (!key) return null;
      var ent = imgCache[key];
      if (ent) return ent.ok ? ent.img : null;
      ent = imgCache[key] = { img: new Image(), ok: false };
      ent.img.onload = function () { ent.ok = true; paint(); };
      if (it.dataUrl) ent.img.src = it.dataUrl;
      else {
        var shim = { home: el.home, data: { assetFile: it.assetFile } };
        MPStore.readAsset(shim).then(function (blob) {
          if (blob) ent.img.src = URL.createObjectURL(blob);
        }).catch(function () {});
      }
      return null;
    }
    function drawItem(c, it) {
      c.save();
      if (it.rot) {
        // Rotate about the item's own (unrotated) bbox centre.
        var rb = itemBBoxRaw(it);
        var rcx = rb.x + rb.w / 2, rcy = rb.y + rb.h / 2;
        c.translate(rcx, rcy); c.rotate(it.rot * Math.PI / 180); c.translate(-rcx, -rcy);
      }
      if (it.kind === 'image') {
        var im = imageFor(it);
        if (im) c.drawImage(im, it.x, it.y, it.w, it.h);
        else {
          c.strokeStyle = 'rgba(90,110,140,0.8)'; c.lineWidth = 1.4;
          c.strokeRect(it.x, it.y, it.w, it.h);
          c.fillStyle = 'rgba(90,110,140,0.9)'; c.font = '600 13px system-ui'; c.textAlign = 'center';
          c.fillText('Image…', it.x + it.w / 2, it.y + it.h / 2 + 4);
        }
      } else if (it.kind === 'stroke') {
        c.strokeStyle = it.tool === 'highlight' ? 'rgba(232,200,50,0.55)' : it.color;
        c.lineJoin = 'round'; c.lineCap = 'round';
        var hmul = it.tool === 'highlight' ? 3 : 1, pts = it.points || [];
        function pf(pt) { return (pt && pt[2] != null) ? pt[2] : 1; }
        if (pts.length === 1) {
          c.fillStyle = c.strokeStyle;
          c.beginPath(); c.arc(pts[0][0], pts[0][1], Math.max(0.4, it.width * pf(pts[0]) * hmul / 2), 0, 7); c.fill();
        }
        var sp = pts;
        if (it.smooth && pts.length > 2) {
          // Smoothing strength is a 0–10 value: three blend passes toward
          // the [0.25, 0.5, 0.25] neighbour average, each pass lerping by
          // value/10. 0 never reaches here (raw points); 10 = three full
          // passes, the old maximum; everything between is monotonic.
          var st = Math.min(1, it.smooth / 10);
          sp = pts.map(function (pt) { return pt.slice(); });
          for (var pass = 0; pass < 3; pass++) {
            var out = [sp[0]];
            for (var mi = 1; mi < sp.length - 1; mi++) {
              var pa = sp[mi - 1], cu = sp[mi], ne = sp[mi + 1];
              out.push([
                cu[0] + (pa[0] * 0.25 + cu[0] * 0.5 + ne[0] * 0.25 - cu[0]) * st,
                cu[1] + (pa[1] * 0.25 + cu[1] * 0.5 + ne[1] * 0.25 - cu[1]) * st,
                pf(cu) + (pf(pa) * 0.25 + pf(cu) * 0.5 + pf(ne) * 0.25 - pf(cu)) * st
              ]);
            }
            out.push(sp[sp.length - 1]); sp = out;
          }
        }
        if (it.smooth && sp.length > 2) {
          var sx = sp[0][0], sy = sp[0][1];
          for (var qi = 1; qi < sp.length - 1; qi++) {
            var ex = (sp[qi][0] + sp[qi + 1][0]) / 2, ey = (sp[qi][1] + sp[qi + 1][1]) / 2;
            c.lineWidth = Math.max(0.3, it.width * pf(sp[qi]) * hmul);
            c.beginPath(); c.moveTo(sx, sy); c.quadraticCurveTo(sp[qi][0], sp[qi][1], ex, ey); c.stroke();
            sx = ex; sy = ey;
          }
          c.lineWidth = Math.max(0.3, it.width * pf(sp[sp.length - 1]) * hmul);
          c.beginPath(); c.moveTo(sx, sy); c.lineTo(sp[sp.length - 1][0], sp[sp.length - 1][1]); c.stroke();
        } else {
          for (var si = 1; si < sp.length; si++) {
            c.lineWidth = Math.max(0.3, it.width * ((pf(sp[si - 1]) + pf(sp[si])) / 2) * hmul);
            c.beginPath(); c.moveTo(sp[si - 1][0], sp[si - 1][1]); c.lineTo(sp[si][0], sp[si][1]); c.stroke();
          }
        }
      } else if (it.kind === 'shape') {
        c.strokeStyle = it.color; c.lineWidth = it.width || 2;
        c.beginPath();
        var x = it.x, y = it.y, w = it.w, h = it.h;
        if (it.shape === 'rectangle') c.rect(x, y, w, h);
        else if (it.shape === 'circle') c.ellipse(x + w / 2, y + h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, 7);
        else if (it.shape === 'line') { c.moveTo(x, y); c.lineTo(x + w, y + h); }
        else {
          var n = it.shape === 'hexagon' ? 6 : 3;
          var cx = x + w / 2, cy = y + h / 2, rx = Math.abs(w / 2), ry = Math.abs(h / 2);
          for (var i = 0; i < n; i++) {
            var a = (Math.PI * 2 * i / n) - Math.PI / 2;
            var px = cx + rx * Math.cos(a), py = cy + ry * Math.sin(a);
            if (i === 0) c.moveTo(px, py); else c.lineTo(px, py);
          }
          c.closePath();
        }
        c.stroke();
      } else if (it.kind === 'dim') {
        c.strokeStyle = '#2b2f36'; c.fillStyle = '#2b2f36'; c.lineWidth = 1.4;
        if (it.dir === 'v') {
          // Vertical lock: x,y is the top point, h is the extent, w the stamp width.
          var midX = it.x + it.w / 2;
          c.beginPath();
          c.moveTo(it.x, it.y); c.lineTo(it.x + it.w, it.y);
          c.moveTo(it.x, it.y + it.h); c.lineTo(it.x + it.w, it.y + it.h);
          c.moveTo(midX, it.y); c.lineTo(midX, it.y + it.h);
          c.stroke();
          c.beginPath();
          c.moveTo(midX, it.y); c.lineTo(midX - 3.5, it.y + 9); c.lineTo(midX + 3.5, it.y + 9); c.closePath();
          c.moveTo(midX, it.y + it.h); c.lineTo(midX - 3.5, it.y + it.h - 9); c.lineTo(midX + 3.5, it.y + it.h - 9); c.closePath();
          c.fill();
          c.save();
          c.translate(midX - 6, it.y + it.h / 2); c.rotate(-Math.PI / 2);
          c.font = '600 14px system-ui'; c.textAlign = 'center';
          c.fillText(dimText(it), 0, 0);
          c.restore();
        } else if (it.dir === 'free') {
          // Free: the measured line runs corner to corner along the drag.
          var fx2 = it.x + it.w, fy2 = it.y + it.h;
          var flen = Math.sqrt(it.w * it.w + it.h * it.h) || 1;
          var ux = it.w / flen, uy = it.h / flen, nx = -uy, ny = ux;
          c.beginPath();
          c.moveTo(it.x + nx * 8, it.y + ny * 8); c.lineTo(it.x - nx * 8, it.y - ny * 8);
          c.moveTo(fx2 + nx * 8, fy2 + ny * 8); c.lineTo(fx2 - nx * 8, fy2 - ny * 8);
          c.moveTo(it.x, it.y); c.lineTo(fx2, fy2);
          c.stroke();
          c.beginPath();
          c.moveTo(it.x, it.y); c.lineTo(it.x + ux * 9 + nx * 3.5, it.y + uy * 9 + ny * 3.5); c.lineTo(it.x + ux * 9 - nx * 3.5, it.y + uy * 9 - ny * 3.5); c.closePath();
          c.moveTo(fx2, fy2); c.lineTo(fx2 - ux * 9 + nx * 3.5, fy2 - uy * 9 + ny * 3.5); c.lineTo(fx2 - ux * 9 - nx * 3.5, fy2 - uy * 9 - ny * 3.5); c.closePath();
          c.fill();
          c.font = '600 14px system-ui'; c.textAlign = 'center';
          c.fillText(dimText(it), (it.x + fx2) / 2 + nx * 11, (it.y + fy2) / 2 + ny * 11);
        } else {
          var midY = it.y + it.h / 2;
          c.beginPath();
          c.moveTo(it.x, it.y); c.lineTo(it.x, it.y + it.h);
          c.moveTo(it.x + it.w, it.y); c.lineTo(it.x + it.w, it.y + it.h);
          c.moveTo(it.x, midY); c.lineTo(it.x + it.w, midY);
          c.stroke();
          c.beginPath();
          c.moveTo(it.x, midY); c.lineTo(it.x + 9, midY - 3.5); c.lineTo(it.x + 9, midY + 3.5); c.closePath();
          c.moveTo(it.x + it.w, midY); c.lineTo(it.x + it.w - 9, midY - 3.5); c.lineTo(it.x + it.w - 9, midY + 3.5); c.closePath();
          c.fill();
          c.font = '600 14px system-ui'; c.textAlign = 'center';
          c.fillText(dimText(it), it.x + it.w / 2, it.y - 5);
        }
      } else if (it.kind === 'label') {
        c.fillStyle = '#2b2f36'; c.font = '700 15px system-ui'; c.textAlign = 'left';
        c.fillText(it.text, it.x, it.y);
      } else if (it.kind === 'text') {
        // Free typed text (Text tool): x,y is the top-left anchor; size
        // is the font size in world units; lines split on \n.
        var tsize = it.size || 16;
        c.fillStyle = it.color || '#2b2f36';
        c.font = '600 ' + tsize + 'px system-ui';
        c.textAlign = 'left'; c.textBaseline = 'top';
        String(it.text || '').split('\n').forEach(function (ln, li2) {
          c.fillText(ln, it.x, it.y + li2 * tsize * 1.25);
        });
        c.textBaseline = 'alphabetic';
      }
      c.restore();
    }
    /* paint() redraws only the canvas, refitting the backing store to the
       canvas box's current size (the box is fluid, so panels opening,
       closing or being dragged resize it — a ResizeObserver below calls
       paint). The world mapping unit = canvas.width / W is unchanged, so
       saved coordinates mean the same thing at any box size; the surface
       is infinite and the visible world rect follows the view. */
    function paint() {
      var dpr = window.devicePixelRatio || 1;
      var cssW = canvas.clientWidth || 960;
      var cssH = canvas.clientHeight || 660;
      canvas.width = Math.round(cssW * dpr); canvas.height = Math.round(cssH * dpr);
      var unit = canvas.width / W;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = paperColor(); ctx.fillRect(0, 0, canvas.width, canvas.height);
      var vcos = Math.cos(view.rot), vsin = Math.sin(view.rot);
      ctx.setTransform(unit * view.z * vcos, unit * view.z * vsin,
        -unit * view.z * vsin, unit * view.z * vcos, unit * view.tx, unit * view.ty);
      // Visible world rect: unproject the four screen corners (in unit
      // space) and take their bounding box — correct at any rotation.
      var corners = [[0, 0], [canvas.width / unit, 0], [0, canvas.height / unit],
        [canvas.width / unit, canvas.height / unit]].map(function (pt) {
          return worldFromUnit(pt[0], pt[1]);
        });
      var cxs = corners.map(function (pt) { return pt.x; }), cys = corners.map(function (pt) { return pt.y; });
      var vx0 = Math.min.apply(null, cxs), vx1 = Math.max.apply(null, cxs);
      var vy0 = Math.min.apply(null, cys), vy1 = Math.max.apply(null, cys);
      drawGrid(ctx, unit * view.z, vx0, vy0, vx1, vy1);
      // The original sheet, kept as a frame of reference: the title block
      // and Export still belong to this region.
      ctx.save();
      ctx.strokeStyle = 'rgba(90,110,140,0.65)'; ctx.setLineDash([10, 6]);
      ctx.lineWidth = 1.2 / (unit * view.z);
      ctx.strokeRect(0, 0, W, H);
      ctx.restore();
      data.layers.forEach(function (lay) {
        if (!lay.visible) return;
        (lay.items || []).forEach(function (it) { drawItem(ctx, it); });
      });
      selGeom = null;
      // Every selected item gets the dashed box (multi-selection,
      // item 2); the rotate/resize handles belong to a single selection.
      selList().forEach(function (ref) {
        var bit = itemAt(ref.layerId, ref.index);
        if (!bit) return;
        var bb = itemBBox(bit);
        ctx.save(); ctx.strokeStyle = '#2456c8'; ctx.setLineDash([6, 4]); ctx.lineWidth = 1.5 / (unit * view.z) * unit;
        ctx.strokeRect(bb.x - 4, bb.y - 4, bb.w + 8, bb.h + 8);
        ctx.restore();
      });
      if (selected) {
        var it2 = itemAt(selected.layerId, selected.index);
        if (it2) {
          var b = itemBBox(it2);
          var cen = itemCenter(it2);
          var hr = 9 / (unit * view.z); // handle radius, ~constant on screen
          ctx.save(); ctx.strokeStyle = '#2456c8'; ctx.setLineDash([6, 4]); ctx.lineWidth = 1.5 / (unit * view.z) * unit;
          // Rotate handle: a circle floating above the box, joined to it.
          var hy = b.y - 4 - 26 / (unit * view.z);
          ctx.setLineDash([]);
          ctx.beginPath(); ctx.moveTo(cen.x, b.y - 4); ctx.lineTo(cen.x, hy); ctx.stroke();
          ctx.beginPath(); ctx.arc(cen.x, hy, hr, 0, 7);
          ctx.fillStyle = '#fff'; ctx.fill(); ctx.stroke();
          ctx.fillStyle = '#2456c8'; ctx.font = '700 ' + (13 / (unit * view.z)) + 'px system-ui';
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText('⟳', cen.x, hy + 0.5);
          selGeom = { rotate: { x: cen.x, y: hy, r: hr + 4 / (unit * view.z) }, center: cen, corners: [] };
          if (it2.kind === 'image') {
            // Corner resize handles (drawn on the rotated box corners).
            var rad2 = (it2.rot || 0) * Math.PI / 180, cos2 = Math.cos(rad2), sin2 = Math.sin(rad2);
            var rb2 = itemBBoxRaw(it2);
            [['nw', rb2.x, rb2.y], ['ne', rb2.x + rb2.w, rb2.y],
             ['sw', rb2.x, rb2.y + rb2.h], ['se', rb2.x + rb2.w, rb2.y + rb2.h]].forEach(function (cn) {
              var dx = cn[1] - cen.x, dy = cn[2] - cen.y;
              var px = cen.x + dx * cos2 - dy * sin2, py = cen.y + dx * sin2 + dy * cos2;
              ctx.fillStyle = '#fff';
              ctx.fillRect(px - hr * 0.7, py - hr * 0.7, hr * 1.4, hr * 1.4);
              ctx.strokeRect(px - hr * 0.7, py - hr * 0.7, hr * 1.4, hr * 1.4);
              selGeom.corners.push({ id: cn[0], x: px, y: py, r: hr + 4 / (unit * view.z) });
            });
          }
          ctx.restore();
        }
      }
      if (tool === 'eraser' && eraserMode === 'traditional' && hoverP) {
        ctx.save();
        ctx.strokeStyle = 'rgba(90,110,140,0.8)'; ctx.lineWidth = 1.2 / (unit * view.z);
        ctx.beginPath(); ctx.arc(hoverP.x, hoverP.y, eraserSize, 0, 7); ctx.stroke();
        ctx.restore();
      }
      drawTitleBlock(ctx);
    }
    function draw() {
      paint();
      drawOpts(); drawLayers(); drawSelBar();
    }
    function drawTitleBlock(c) {
      var bx = W - 316, by = H - 76;
      c.save();
      c.strokeStyle = '#2b2f36'; c.fillStyle = '#2b2f36'; c.lineWidth = 1.4;
      c.strokeRect(bx, by, 308, 68);
      c.beginPath(); c.moveTo(bx, by + 34); c.lineTo(bx + 308, by + 34); c.stroke();
      c.textAlign = 'left';
      var home = el.home === 'idea' ? 'Idea' : ((ws().projects[el.home] || {}).name || 'Project');
      fitFont(c, home + ' — ' + (data.titleBlock.sheet || el.title), 292, 13, '700');
      c.fillText(home + ' — ' + (data.titleBlock.sheet || el.title), bx + 8, by + 21);
      fitFont(c, 'Rev: ' + (data.titleBlock.rev || el.version) +
        '   ' + new Date().toLocaleDateString(), 292, 12, '');
      c.fillText('Rev: ' + (data.titleBlock.rev || el.version) +
        '   ' + new Date().toLocaleDateString(), bx + 8, by + 55);
      c.restore();
    }
    function itemAt(layerId, index) {
      var lay = data.layers.filter(function (l) { return l.id === layerId; })[0];
      return lay ? lay.items[index] : null;
    }
    /* The item's box in its own unrotated geometry. */
    function itemBBoxRaw(it) {
      if (it.kind === 'stroke') {
        var xs = it.points.map(function (p) { return p[0]; }), ys = it.points.map(function (p) { return p[1]; });
        return { x: Math.min.apply(null, xs), y: Math.min.apply(null, ys),
          w: Math.max.apply(null, xs) - Math.min.apply(null, xs) || 4, h: Math.max.apply(null, ys) - Math.min.apply(null, ys) || 4 };
      }
      if (it.kind === 'label') return { x: it.x, y: it.y - 14, w: 90, h: 18 };
      if (it.kind === 'text') {
        var tsize2 = it.size || 16, tw = 0, tlines = String(it.text || '').split('\n');
        try {
          ctx.font = '600 ' + tsize2 + 'px system-ui';
          tlines.forEach(function (ln) { tw = Math.max(tw, ctx.measureText(ln).width); });
        } catch (e) { /* fall through to the estimate */ }
        if (!tw) tw = String(it.text || '').length * tsize2 * 0.55;
        return { x: it.x, y: it.y, w: Math.max(4, tw), h: tsize2 * 1.25 * tlines.length };
      }
      if (it.kind === 'dim' && it.dir === 'v') {
        return { x: it.x, y: it.y, w: Math.abs(it.w), h: Math.abs(it.h) };
      }
      // Shapes and dims can carry signed w/h (dragged up or left); the box
      // must start at the min corner. Returning {x, y, |w|, |h|} here is
      // what displaced the selection outline down-right of such shapes.
      return {
        x: Math.min(it.x, it.x + (it.w || 0)), y: Math.min(it.y, it.y + (it.h || 0)),
        w: Math.abs(it.w) || 4, h: Math.abs(it.h) || 4
      };
    }
    /* The item's axis-aligned box as actually seen — the raw box's corners
       rotated about its centre when the item carries a rotation. Hit
       tests, the eraser and the selection outline all use this. */
    function itemBBox(it) {
      var b = itemBBoxRaw(it);
      if (!it.rot) return b;
      var cx = b.x + b.w / 2, cy = b.y + b.h / 2;
      var rad = it.rot * Math.PI / 180, cos = Math.cos(rad), sin = Math.sin(rad);
      var xs = [], ys = [];
      [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]].forEach(function (pt) {
        var dx = pt[0] - cx, dy = pt[1] - cy;
        xs.push(cx + dx * cos - dy * sin);
        ys.push(cy + dx * sin + dy * cos);
      });
      return {
        x: Math.min.apply(null, xs), y: Math.min.apply(null, ys),
        w: Math.max.apply(null, xs) - Math.min.apply(null, xs),
        h: Math.max.apply(null, ys) - Math.min.apply(null, ys)
      };
    }
    function itemCenter(it) {
      var b = itemBBoxRaw(it);
      return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    }
    /* ---- selection geometry (item 2) ---- */
    function rectsIntersect(a, b) {
      return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    }
    function rectContains(a, b) {
      return b.x >= a.x && b.y >= a.y && b.x + b.w <= a.x + a.w && b.y + b.h <= a.y + a.h;
    }
    function pointInPoly(x, y, poly) {
      var inside = false;
      for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        var xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
        if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
      }
      return inside;
    }
    /* Freeform include-rule geometry (Queue #5 item 2), working on the
       item's axis-aligned bbox — the same box every other selection
       test uses. */
    function orientSign(px, py, qx, qy, rx, ry) {
      var v = (qy - py) * (rx - qx) - (qx - px) * (ry - qy);
      return v === 0 ? 0 : (v > 0 ? 1 : 2);
    }
    function onSegment(px, py, qx, qy, rx, ry) {
      return qx <= Math.max(px, rx) && qx >= Math.min(px, rx) &&
             qy <= Math.max(py, ry) && qy >= Math.min(py, ry);
    }
    function segsCross(ax, ay, bx, by, cx, cy, dx, dy) {
      var o1 = orientSign(ax, ay, bx, by, cx, cy), o2 = orientSign(ax, ay, bx, by, dx, dy);
      var o3 = orientSign(cx, cy, dx, dy, ax, ay), o4 = orientSign(cx, cy, dx, dy, bx, by);
      if (o1 !== o2 && o3 !== o4) return true;
      if (o1 === 0 && onSegment(ax, ay, cx, cy, bx, by)) return true;
      if (o2 === 0 && onSegment(ax, ay, dx, dy, bx, by)) return true;
      if (o3 === 0 && onSegment(cx, cy, ax, ay, dx, dy)) return true;
      if (o4 === 0 && onSegment(cx, cy, bx, by, dx, dy)) return true;
      return false;
    }
    function bboxCorners(b) {
      return [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]];
    }
    function pointInRectIncl(x, y, b) {
      return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
    }
    function polyEdgesCrossRect(poly, b) {
      var cs = bboxCorners(b);
      for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        for (var k = 0; k < 4; k++) {
          if (segsCross(poly[j][0], poly[j][1], poly[i][0], poly[i][1],
                        cs[k][0], cs[k][1], cs[(k + 1) % 4][0], cs[(k + 1) % 4][1])) return true;
        }
      }
      return false;
    }
    /* Freeform · Touching: box and outline overlap at all — a box
       corner inside the outline, an outline vertex inside the box, or
       any edge crossing. */
    function bboxTouchPoly(b, poly) {
      var cs = bboxCorners(b), i;
      for (i = 0; i < 4; i++) if (pointInPoly(cs[i][0], cs[i][1], poly)) return true;
      for (i = 0; i < poly.length; i++) if (pointInRectIncl(poly[i][0], poly[i][1], b)) return true;
      return polyEdgesCrossRect(poly, b);
    }
    /* Freeform · Contained: the whole box inside the outline — every
       corner in, and the outline never dips into or across the box
       (a vertex inside the box, or an edge crossing it, breaks
       containment even when all four corners are in). */
    function bboxInPoly(b, poly) {
      var cs = bboxCorners(b), i;
      for (i = 0; i < 4; i++) if (!pointInPoly(cs[i][0], cs[i][1], poly)) return false;
      for (i = 0; i < poly.length; i++) if (pointInRectIncl(poly[i][0], poly[i][1], b)) return false;
      return !polyEdgesCrossRect(poly, b);
    }
    /* ---- inline text editing (item 5) ----
       A textarea floats over the canvas at the tapped spot, sized to
       the current view so the text looks the size it will be. Enter
       commits, Shift+Enter adds a line, Escape cancels, blur commits.
       Committing an edit with the text emptied removes the item. */
    function closeTextEditorEl() {
      if (textEdit && textEdit.ta && textEdit.ta.parentNode) textEdit.ta.parentNode.removeChild(textEdit.ta);
      textEdit = null;
    }
    function commitTextEditor() {
      if (!textEdit || textEdit.done) return;
      textEdit.done = true;
      var te = textEdit, text = te.ta.value;
      closeTextEditorEl();
      if (te.ref) {
        var it = itemAt(te.ref.layerId, te.ref.index);
        if (!it) { paint(); return; }
        if (!text.trim()) { setSel([te.ref]); deleteSelection(); return; }
        it.text = text;
        touchEl(el); paint(); drawSelBar();
      } else if (text.trim()) {
        var lay = activeLayer();
        pushUndo();
        lay.items.push({ kind: 'text', x: Math.round(te.wp.x), y: Math.round(te.wp.y), text: text, size: textSize, color: color, rot: 0 });
        setSel([{ layerId: lay.id, index: lay.items.length - 1 }]);
        changed();
      } else paint();
    }
    function cancelTextEditor() {
      if (!textEdit) return;
      textEdit.done = true;
      closeTextEditorEl();
      paint();
    }
    function openTextEditor(wp, ref) {
      if (textEdit) commitTextEditor();
      var box = $('.sketch-canvas-box', main);
      if (!box) return;
      var ta = document.createElement('textarea');
      ta.className = 'sk-textedit'; ta.id = 'sk-textedit'; ta.rows = 1;
      var u = unitFromWorld(wp.x, wp.y);
      var scale = (canvas.clientWidth || W) / W;
      ta.style.left = (u.x * scale) + 'px';
      ta.style.top = (u.y * scale) + 'px';
      var existing = ref ? itemAt(ref.layerId, ref.index) : null;
      var sz = existing ? (existing.size || 16) : textSize;
      ta.style.fontSize = Math.max(10, sz * view.z * scale) + 'px';
      if (view.rot) ta.style.transform = 'rotate(' + (view.rot * 180 / Math.PI) + 'deg)';
      ta.value = existing ? (existing.text || '') : '';
      box.appendChild(ta);
      textEdit = { ref: ref || null, wp: wp, ta: ta, done: false };
      ta.addEventListener('keydown', function (e) {
        e.stopPropagation();
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commitTextEditor(); }
        else if (e.key === 'Escape') { e.preventDefault(); cancelTextEditor(); }
      });
      ta.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
      ta.addEventListener('blur', function () { commitTextEditor(); });
      ta.focus();
      try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch (e) {}
    }
    /* Snap an angle to the nearest 45° step when within 6° of it. */
    function snapAngle(deg) {
      var n = ((deg % 360) + 360) % 360;
      var m = Math.round(n / 45) * 45;
      if (Math.abs(n - m) <= 6) n = m % 360;
      return Math.round(n * 10) / 10;
    }
    /* Segmented toggle: a row of small buttons, exactly one on. The on
       state uses .toggle-on — the filled-marker style in every theme. */
    function segHTML(label, name, opts, cur) {
      return '<span class="seg-label">' + label + '</span><span class="seg" data-seg="' + name + '">' +
        opts.map(function (o) {
          return '<button data-v="' + o[0] + '"' + (String(cur) === String(o[0]) ? ' class="toggle-on"' : '') + '>' + o[1] + '</button>';
        }).join('') + '</span>';
    }
    function bindSeg(box, name, cb) {
      var seg = $('[data-seg="' + name + '"]', box);
      if (!seg) return;
      $$('button', seg).forEach(function (b) {
        b.addEventListener('click', function () {
          $$('button', seg).forEach(function (x) { x.classList.remove('toggle-on'); });
          b.classList.add('toggle-on');
          cb(b.getAttribute('data-v'));
        });
      });
    }
    function thickHTML() {
      return '<label style="margin:0">Thickness</label>' +
        '<input type="number" id="so-thick" class="narrow" min="0.5" max="20" step="0.5" value="' + thickness + '">';
    }
    function colorHTML() {
      return '<select id="so-color">' + [['#2b2f36', 'Black'], ['#2456c8', 'Blue'], ['#c22f1d', 'Red'],
        ['#1e7a1e', 'Green'], ['#8a6100', 'Brown']].map(function (o) {
          return '<option value="' + o[0] + '"' + (o[0] === color ? ' selected' : '') + '>' + o[1] + '</option>';
        }).join('') + '</select>';
    }
    function bindThickColor(box) {
      var th = $('#so-thick', box), co = $('#so-color', box);
      if (th) th.addEventListener('change', function (e) {
        thickness = Math.max(0.5, parseFloat(e.target.value) || 4);
        saveSketchSettings();
      });
      if (co) co.addEventListener('change', function (e) { color = e.target.value; saveSketchSettings(); });
    }
    function drawOpts() {
      var box = $('#sk-opts', main);
      $$('#sk-tools [data-tool]', main).forEach(function (b) {
        b.classList.toggle('toggle-on', b.getAttribute('data-tool') === tool);
      });
      if (tool === 'pen' || tool === 'highlight') {
        // The Pen reveal: toggles for the on/off-shaped settings, and
        // 0–10 slider + number pairs for Smooth and Stabilizer.
        var scaleRow = function (label, id, val) {
          return '<span class="seg-label">' + label + '</span>' +
            '<input type="range" class="mini" id="' + id + '" min="0" max="10" step="1" value="' + val + '">' +
            '<input type="number" class="pp-num" id="' + id + '-n" min="0" max="10" step="1" value="' + val + '">';
        };
        box.innerHTML = thickHTML() + colorHTML() +
          segHTML('Pressure', 'pressure', [['on', 'On'], ['off', 'Off']], pressureOn ? 'on' : 'off') +
          segHTML('Ink', 'ink', [['off', 'Off'], ['on', 'On']], inkMode ? 'on' : 'off') +
          scaleRow('Smooth', 'pp-smooth', smoothLevel) +
          scaleRow('Stabilizer', 'pp-stab', stabLevel) +
          segHTML('Ramp', 'ramp', [['soft', 'Soft'], ['normal', 'Normal'], ['firm', 'Firm']], pressRamp) +
          '<span class="seg-label">Gate</span>' +
          '<input type="range" class="mini" id="pp-gate" min="0" max="0.4" step="0.05" value="' + pressGate + '">' +
          '<span class="muted" id="pp-gate-v">' + pressGate.toFixed(2) + '</span>' +
          '<span class="seg-label">Gain</span>' +
          '<input type="range" class="mini" id="pp-gain" min="0.5" max="1.5" step="0.1" value="' + pressGain + '">' +
          '<span class="muted" id="pp-gain-v">' + pressGain.toFixed(1) + '</span>' +
          '<p class="muted pp-help">Gate: the lightest press that counts. Higher = faint touches are ignored, so lines start clean.<br>' +
          'Gain: how fast line width grows with pressure. Higher = thicker lines with less press.<br>' +
          'Ramp: Soft reaches full width sooner; Firm needs a harder press.<br>' +
          'Smooth and Stabilizer run 0–10: 0 is off, 10 is the strongest.<br>' +
          'Ink: while you draw you get a plain fast line; pressure and smoothing render when you lift the pen.</p>';
        bindThickColor(box);
        bindSeg(box, 'pressure', function (v) {
          pressureOn = v === 'on'; ws().settings.sketchPressure = pressureOn; MPStore.touch(); saveSketchSettings();
        });
        bindSeg(box, 'ink', function (v) {
          inkMode = v === 'on'; ws().settings.inkMode = inkMode; MPStore.touch(); saveSketchSettings();
        });
        var bindScale = function (id, apply, save) {
          var rg = $('#' + id, box), nm = $('#' + id + '-n', box);
          var set = function (v, from) {
            v = Math.min(10, Math.max(0, Math.round(v) || 0));
            apply(v);
            if (from !== rg) rg.value = v;
            if (from !== nm) nm.value = v;
          };
          rg.addEventListener('input', function () { set(parseFloat(rg.value), rg); });
          rg.addEventListener('change', function () { set(parseFloat(rg.value), rg); save(); });
          nm.addEventListener('input', function () { set(parseFloat(nm.value), nm); });
          nm.addEventListener('change', function () { set(parseFloat(nm.value), nm); save(); });
        };
        bindScale('pp-smooth', function (v) { smoothLevel = v; }, function () {
          ws().settings.sketchSmooth = smoothLevel; MPStore.touch(); saveSketchSettings();
        });
        bindScale('pp-stab', function (v) { stabLevel = v; }, function () {
          ws().settings.sketchStab = stabLevel; MPStore.touch(); saveSketchSettings();
        });
        bindSeg(box, 'ramp', function (v) {
          pressRamp = v; ws().settings.sketchRamp = v; MPStore.touch(); saveSketchSettings();
        });
        var gate = $('#pp-gate', box), gain = $('#pp-gain', box);
        gate.addEventListener('input', function () {
          pressGate = parseFloat(gate.value) || 0;
          $('#pp-gate-v', box).textContent = pressGate.toFixed(2);
        });
        gate.addEventListener('change', function () {
          ws().settings.sketchGate = pressGate; MPStore.touch(); saveSketchSettings();
        });
        gain.addEventListener('input', function () {
          pressGain = parseFloat(gain.value) || 1;
          $('#pp-gain-v', box).textContent = pressGain.toFixed(1);
        });
        gain.addEventListener('change', function () {
          ws().settings.sketchGain = pressGain; MPStore.touch(); saveSketchSettings();
        });
      } else if (tool === 'shape') {
        box.innerHTML = thickHTML() + colorHTML() + '<label style="margin:0">Stencil</label><select id="so-shape">' +
          ['circle', 'rectangle', 'hexagon', 'triangle', 'line'].map(function (s) {
            return '<option' + (s === shapeKind ? ' selected' : '') + '>' + s + '</option>';
          }).join('') + '</select>' +
          '<label style="margin:0"><input type="checkbox" id="so-eq" ' + (equalLock ? 'checked' : '') + '> Equal / uniform</label>' +
          '<label style="margin:0">Size by</label><select id="so-mode">' +
          [['edge', 'Edge'], ['radius-side', 'Radius to side'], ['radius-point', 'Radius to point']].map(function (o) {
            return '<option value="' + o[0] + '"' + (o[0] === sizeMode ? ' selected' : '') + '>' + o[1] + '</option>';
          }).join('') + '</select>' +
          '<input type="number" id="so-size" class="narrow" placeholder="mm" value="' + esc(sizeVal) + '"><span class="muted">mm (optional — click to place at this size)</span>';
        $('#so-shape', box).addEventListener('change', function (e) { shapeKind = e.target.value; saveSketchSettings(); });
        $('#so-eq', box).addEventListener('change', function (e) { equalLock = e.target.checked; saveSketchSettings(); });
        $('#so-mode', box).addEventListener('change', function (e) { sizeMode = e.target.value; saveSketchSettings(); });
        $('#so-size', box).addEventListener('change', function (e) { sizeVal = e.target.value; });
        bindThickColor(box);
      } else if (tool === 'eraser') {
        box.innerHTML = '<label style="margin:0">Eraser</label><select id="so-eramode">' +
          [['whole', 'Whole item'], ['segment', 'Segment'], ['traditional', 'Traditional']].map(function (o) {
            return '<option value="' + o[0] + '"' + (o[0] === eraserMode ? ' selected' : '') + '>' + o[1] + '</option>';
          }).join('') + '</select>' +
          (eraserMode === 'traditional'
            ? '<label style="margin:0">Size</label><input type="number" id="so-erasize" class="narrow" min="2" max="80" step="1" value="' + eraserSize + '">'
            : '') +
          '<span class="muted">' +
          (eraserMode === 'whole' ? 'Click or drag over an item to delete the whole item.' :
           eraserMode === 'segment' ? 'Click or drag over a stroke to cut the segments touched; the rest stays as separate strokes.' :
           'Drag to rub out: points inside the circle are removed and strokes split; shapes, dimensions and labels under it are deleted whole.') +
          '</span>';
        $('#so-eramode', box).addEventListener('change', function (e) { eraserMode = e.target.value; saveSketchSettings(); drawOpts(); paint(); });
        var esz = $('#so-erasize', box);
        if (esz) esz.addEventListener('change', function (e) {
          eraserSize = Math.min(80, Math.max(2, parseFloat(e.target.value) || 14)); saveSketchSettings(); paint();
        });
      } else if (tool === 'dim') {
        box.innerHTML = '<label style="margin:0">Direction</label><select id="so-dimdir">' +
          [['h', 'Horizontal lock'], ['v', 'Vertical lock'], ['free', 'Free']].map(function (o) {
            return '<option value="' + o[0] + '"' + (o[0] === dimDir ? ' selected' : '') + '>' + o[1] + '</option>';
          }).join('') + '</select>' +
          '<span class="muted">Drag to place the dimension. Value is measured, or set it after placing — free-typed values are allowed — or give it a measurement name to drive it.</span>';
        $('#so-dimdir', box).addEventListener('change', function (e) { dimDir = e.target.value; saveSketchSettings(); });
      } else if (tool === 'select') {
        // Selection modes (Queue #4 item 2, restructured by Queue #5
        // item 2): the gesture — Individual is the original tap-one
        // behaviour; Box and Freeform make a multi-selection — plus one
        // shared Include rule for Box and Freeform: Touching takes
        // everything the dragged shape overlaps, Contained only what
        // lies completely inside it.
        box.innerHTML =
          segHTML('Mode', 'selmode', [['single', 'Individual'], ['box', 'Box'], ['free', 'Freeform']], selTool) +
          (selTool !== 'single'
            ? segHTML('Include', 'selrule', [['touch', 'Touching'], ['contain', 'Contained']], selRule)
            : '') +
          '<span class="muted">' +
          (selTool === 'single' ? 'Tap one item to select it; drag to move it.' :
           selTool === 'box' && selRule === 'touch' ? 'Drag a square: everything it touches is selected.' :
           selTool === 'box' ? 'Drag a square: only items completely inside it are selected.' :
           selRule === 'touch' ? 'Draw a closed outline: everything it touches is selected.' :
           'Draw a closed outline: only items completely inside it are selected.') +
          ' Dragging any selected item moves the whole selection; Delete removes them all.</span>';
        bindSeg(box, 'selmode', function (v) { selTool = v; saveSketchSettings(); drawOpts(); });
        bindSeg(box, 'selrule', function (v) { selRule = v; saveSketchSettings(); drawOpts(); });
      } else if (tool === 'text') {
        box.innerHTML = colorHTML() +
          '<label style="margin:0">Text size</label>' +
          '<input type="number" id="so-textsize" class="narrow" min="6" max="120" step="1" value="' + textSize + '">' +
          '<span class="muted">Click the canvas and type. Enter places the text, Shift+Enter starts a new line. Double-click a text item with the Select tool to edit it.</span>';
        bindThickColor(box);
        $('#so-textsize', box).addEventListener('change', function (e) {
          textSize = Math.min(120, Math.max(6, parseFloat(e.target.value) || 16));
          e.target.value = textSize;
          saveSketchSettings();
        });
      } else if (tool === 'label') {
        box.innerHTML = '<label style="margin:0">Label</label><select id="so-label">' +
          ['TOP', 'SIDE', 'FRONT', 'BACK', 'SECTION A–A', 'DETAIL'].map(function (s) { return '<option>' + s + '</option>'; }).join('') +
          '</select><input type="text" id="so-label-custom" class="narrow" placeholder="or type your own"><span class="muted">Click the canvas to place.</span>';
      } else box.innerHTML = '';
    }
    function drawLayers() {
      var box = $('#sk-layers', main);
      box.innerHTML = '';
      data.layers.slice().reverse().forEach(function (lay) {
        var row = document.createElement('div');
        row.className = 'layer-row' + (lay.id === data.activeLayerId ? ' active' : '');
        row.innerHTML = '<button class="small">' + (lay.visible ? '👁' : '—') + '</button>' +
          '<button class="small">' + (lay.locked ? '🔒' : '🔓') + '</button>' +
          '<span class="grow" style="cursor:pointer">' + esc(lay.name) + (lay.id === data.activeLayerId ? ' (active)' : '') + '</span>' +
          '<button class="small" data-mv="-1">↑</button><button class="small" data-mv="1">↓</button>' +
          '<button class="small danger">×</button>';
        var btns = $$('button', row);
        btns[0].addEventListener('click', function () { lay.visible = !lay.visible; changed(); });
        btns[1].addEventListener('click', function () { lay.locked = !lay.locked; changed(); });
        $('span', row).addEventListener('click', function () { data.activeLayerId = lay.id; draw(); });
        btns[2].addEventListener('click', function () { moveLayer(lay, -1); });
        btns[3].addEventListener('click', function () { moveLayer(lay, 1); });
        btns[4].addEventListener('click', function () {
          if (data.layers.length <= 1) { toast('A sketch keeps at least one layer.'); return; }
          pushUndo();
          data.layers = data.layers.filter(function (l) { return l.id !== lay.id; });
          if (data.activeLayerId === lay.id) data.activeLayerId = data.layers[0].id;
          changed();
        });
        box.appendChild(row);
      });
      var add = document.createElement('button');
      add.className = 'small'; add.textContent = '+ Add layer';
      add.addEventListener('click', function () {
        pushUndo();
        var lay = { id: MPStore.uid('lay'), name: 'Layer ' + (data.layers.length + 1), visible: true, locked: false, items: [] };
        data.layers.push(lay); data.activeLayerId = lay.id; changed();
      });
      box.appendChild(add);
    }
    function moveLayer(lay, dir) {
      var i = data.layers.indexOf(lay), j = i + dir;
      if (j < 0 || j >= data.layers.length) return;
      pushUndo();
      data.layers.splice(i, 1); data.layers.splice(j, 0, lay); changed();
    }
    /* Remove every selected item (single or multi). Highest indices
       first per layer, so the refs stay valid while splicing. */
    function deleteSelection() {
      var refs = selList();
      if (!refs.length) return;
      pushUndo();
      var byLayer = {};
      refs.forEach(function (r) { (byLayer[r.layerId] = byLayer[r.layerId] || []).push(r.index); });
      Object.keys(byLayer).forEach(function (lid) {
        var lay = data.layers.filter(function (l) { return l.id === lid; })[0];
        if (!lay) return;
        byLayer[lid].sort(function (a, b) { return b - a; }).forEach(function (ix) { lay.items.splice(ix, 1); });
      });
      setSel([]);
      changed();
    }
    function drawSelBar() {
      var bar = $('#sk-selbar', main);
      var refs = selList();
      if (!refs.length) { bar.innerHTML = ''; return; }
      if (refs.length > 1) {
        bar.innerHTML = '<div class="toolbar"><span>' + refs.length + ' items selected</span>' +
          '<button class="small danger" id="sb-del-multi">Delete all</button></div>';
        $('#sb-del-multi', bar).addEventListener('click', deleteSelection);
        return;
      }
      var it = itemAt(selected.layerId, selected.index);
      if (!it) { bar.innerHTML = ''; return; }
      var rotHTML = '<label style="margin:0">Rotate°</label>' +
        '<input type="number" id="sb-rot" class="narrow" step="1" value="' +
        Math.round((((it.rot || 0) % 360) + 360) % 360) + '">';
      if (it.kind === 'dim') {
        bar.innerHTML = '<div class="toolbar"><span>Dimension:</span>' +
          '<span class="muted">' + (it.dir === 'v' ? 'Vertical' : it.dir === 'free' ? 'Free' : 'Horizontal') + '</span>' +
          '<label style="margin:0">Value</label><input type="text" id="sb-val" class="narrow" value="' + esc(it.value || '') + '" placeholder="measured" autocomplete="off">' +
          '<label style="margin:0">Measurement name</label><input type="text" id="sb-ref" class="narrow" value="' + esc(it.ref || '') + '" placeholder="e.g. base_width" autocomplete="off">' +
          '<span class="muted">Shows: <span id="sb-shows">' + esc(dimText(it)) + '</span></span>' +
          rotHTML +
          '<button class="small danger" id="sb-del">Delete</button>' +
          '<div class="sk-suggest hidden" id="sb-suggest"></div></div>';
        // Commit in place (canvas repaint only): rebuilding this bar on
        // change would destroy the focused field. Committing a ref (or a
        // non-numeric value) drives the geometry first (item 7).
        var patchShows = function () {
          driveDim(it);
          var s = $('#sb-shows', bar); if (s) s.textContent = dimText(it);
          var vi = $('#sb-val', bar); if (vi && document.activeElement !== vi) vi.value = it.value || '';
          var ri2 = $('#sb-ref', bar); if (ri2 && document.activeElement !== ri2) ri2.value = it.ref || '';
          touchEl(el); paint();
        };
        var sug = $('#sb-suggest', bar);
        var hideSug = function () { sug.classList.add('hidden'); sug.innerHTML = ''; };
        var pickRef = function (refName) {
          it.ref = refName; it.value = '';
          var ri3 = $('#sb-ref', bar); if (ri3) ri3.value = refName;
          var vi3 = $('#sb-val', bar); if (vi3) vi3.value = '';
          hideSug(); patchShows();
        };
        var showSug = function (inp) {
          var list = dimSuggestions(inp.value);
          if (!list.length) { hideSug(); return; }
          sug.innerHTML = list.map(function (s2, i2) {
            return '<button data-ref="' + esc(s2.ref) + '">' + esc(s2.label) + '</button>';
          }).join('');
          sug.style.left = inp.offsetLeft + 'px';
          sug.style.top = (inp.offsetTop + inp.offsetHeight + 2) + 'px';
          sug.classList.remove('hidden');
          $$('button', sug).forEach(function (b) {
            b.addEventListener('mousedown', function (ev) { ev.preventDefault(); pickRef(b.getAttribute('data-ref')); });
          });
        };
        [$('#sb-val', bar), $('#sb-ref', bar)].forEach(function (inp) {
          if (!inp) return;
          inp.addEventListener('input', function () { showSug(inp); });
          inp.addEventListener('focus', function () { showSug(inp); });
          inp.addEventListener('blur', function () { setTimeout(hideSug, 150); });
        });
        $('#sb-val', bar).addEventListener('change', function (e) {
          var v = e.target.value.trim();
          // A plain number stays a free-typed label, exactly as before;
          // anything else is taken as a measurement reference and drives.
          if (v !== '' && !/^-?[0-9]*\.?[0-9]+$/.test(v)) { pickRef(v); return; }
          it.value = v; patchShows();
        });
        $('#sb-ref', bar).addEventListener('change', function (e) { it.ref = e.target.value.trim(); hideSug(); patchShows(); });
      } else if (it.kind === 'text') {
        bar.innerHTML = '<div class="toolbar"><span>Text:</span>' +
          '<label style="margin:0">Size</label><input type="number" id="sb-textsize" class="narrow" min="6" max="120" step="1" value="' + (it.size || 16) + '">' +
          '<button class="small" id="sb-textedit-btn">Edit text</button>' +
          rotHTML +
          '<button class="small danger" id="sb-del">Delete</button></div>';
        // Item 10: the Select tool resizes text from this field, live.
        $('#sb-textsize', bar).addEventListener('change', function (e) {
          var v = parseFloat(e.target.value);
          if (isNaN(v)) { e.target.value = it.size || 16; return; }
          it.size = Math.min(120, Math.max(6, v));
          e.target.value = it.size;
          touchEl(el); paint();
        });
        $('#sb-textedit-btn', bar).addEventListener('click', function () {
          openTextEditor({ x: it.x, y: it.y }, selected);
        });
      } else if (it.kind === 'shape') {
        var ppm = data.pxPerMm || 3;
        bar.innerHTML = '<div class="toolbar"><span>Stencil size (mm):</span>' +
          '<label style="margin:0">W</label><input type="number" id="sb-w" class="narrow" value="' + MPFormula.fmt(Math.abs(it.w) / ppm) + '">' +
          '<label style="margin:0">H</label><input type="number" id="sb-h" class="narrow" value="' + MPFormula.fmt(Math.abs(it.h) / ppm) + '">' +
          rotHTML +
          '<button class="small danger" id="sb-del">Delete</button></div>';
        $('#sb-w', bar).addEventListener('change', function (e) {
          var v = parseFloat(e.target.value); if (!isNaN(v)) { it.w = v * ppm * Math.sign(it.w || 1); touchEl(el); paint(); }
        });
        $('#sb-h', bar).addEventListener('change', function (e) {
          var v = parseFloat(e.target.value); if (!isNaN(v)) { it.h = v * ppm * Math.sign(it.h || 1); touchEl(el); paint(); }
        });
      } else {
        bar.innerHTML = '<div class="toolbar">' + rotHTML +
          '<button class="small danger" id="sb-del">Delete selected</button></div>';
      }
      var rotInp = $('#sb-rot', bar);
      if (rotInp) rotInp.addEventListener('change', function () {
        var v = parseFloat(rotInp.value);
        if (isNaN(v)) { rotInp.value = Math.round((((it.rot || 0) % 360) + 360) % 360); return; }
        it.rot = snapAngle(v);
        rotInp.value = it.rot;
        touchEl(el); paint();
      });
      var del = $('#sb-del', bar);
      if (del) del.addEventListener('click', deleteSelection);
    }
    /* The view transform, in unit space (1 unit = W across the canvas):
         screen = T + R(rot) · (z · world)
       worldFromUnit / unitFromWorld are exact inverses; toWorld is the
       single choke point every pointer handler goes through, and paint()
       sets the canvas transform from the same formulas. */
    function unitFromWorld(wx, wy) {
      var cos = Math.cos(view.rot), sin = Math.sin(view.rot);
      var x = wx * view.z, y = wy * view.z;
      return { x: view.tx + x * cos - y * sin, y: view.ty + x * sin + y * cos };
    }
    function worldFromUnit(sx, sy) {
      var cos = Math.cos(-view.rot), sin = Math.sin(-view.rot);
      var dx = sx - view.tx, dy = sy - view.ty;
      return { x: (dx * cos - dy * sin) / view.z, y: (dx * sin + dy * cos) / view.z };
    }
    function toWorld(e) {
      var r = canvas.getBoundingClientRect();
      var unit = r.width / W;
      return worldFromUnit((e.clientX - r.left) / unit, (e.clientY - r.top) / unit);
    }
    function clientToUnit(cx, cy) {
      var r = canvas.getBoundingClientRect();
      var unit = r.width / W;
      return { x: (cx - r.left) / unit, y: (cy - r.top) / unit };
    }
    /* ---- pen pipeline + inertia: one shared rAF loop ----
       While a stroke is live, pointermove only feeds samples and asks
       for a frame; the frame composites the live stroke (plus its
       predicted tail) over a snapshot of the rest of the scene, so the
       grid, other layers and the title block are not repainted per pen
       sample. The same loop drives the two-finger inertia glide. */
    function scheduleFrame() {
      if (rafId != null) return;
      rafId = requestAnimationFrame(frameStep);
    }
    function frameStep() {
      rafId = null;
      if (glide) stepGlide();
      if (drawing) paintLive();
      if (glide) scheduleFrame();
    }
    function cancelGlide() { glide = null; pendingGlide = null; }
    function stepGlide() {
      view.tx += glide.vx; view.ty += glide.vy;
      glide.vx *= INERTIA_DECAY; glide.vy *= INERTIA_DECAY;
      if (Math.sqrt(glide.vx * glide.vx + glide.vy * glide.vy) < 0.02) glide = null;
      paint();
    }
    function snapshotBase() {
      // Render the scene without the live stroke and copy it aside.
      var lay = activeLayer();
      var idx = lay.items.indexOf(drawing);
      if (idx >= 0) lay.items.splice(idx, 1);
      paint();
      if (idx >= 0) lay.items.splice(idx, 0, drawing);
      if (!baseCanvas) baseCanvas = document.createElement('canvas');
      baseCanvas.width = canvas.width; baseCanvas.height = canvas.height;
      var bctx = baseCanvas.getContext('2d');
      bctx.setTransform(1, 0, 0, 1, 0, 0);
      bctx.clearRect(0, 0, baseCanvas.width, baseCanvas.height);
      bctx.drawImage(canvas, 0, 0);
    }
    /* Ink mode's live stroke: one plain polyline through the captured
       points — fixed width, round caps/joins, no pressure, no smoothing,
       no predicted tail. Deliberately the cheapest thing that tracks the
       pen; the real rendering happens once, at pen-up. */
    function drawInkStroke(c) {
      var pts = drawing.points || [];
      if (!pts.length) return;
      c.save();
      c.lineJoin = 'round'; c.lineCap = 'round';
      if (drawing.tool === 'highlight') {
        c.strokeStyle = 'rgba(232,200,50,0.55)';
        c.lineWidth = Math.max(0.3, drawing.width * 3);
      } else {
        c.strokeStyle = drawing.color;
        var unit = canvas.width / W;
        // ~60% of the set thickness, and never under one device pixel.
        c.lineWidth = Math.max(drawing.width * 0.6, 1 / (unit * view.z));
      }
      if (pts.length === 1) {
        c.fillStyle = c.strokeStyle;
        c.beginPath(); c.arc(pts[0][0], pts[0][1], c.lineWidth / 2, 0, 7); c.fill();
      } else {
        c.beginPath();
        c.moveTo(pts[0][0], pts[0][1]);
        for (var i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]);
        c.stroke();
      }
      c.restore();
    }
    function paintLive() {
      if (!drawing) return;
      if (!baseCanvas || baseCanvas.width !== canvas.width || baseCanvas.height !== canvas.height) {
        snapshotBase();
      }
      var unit = canvas.width / W;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(baseCanvas, 0, 0);
      var vcos = Math.cos(view.rot), vsin = Math.sin(view.rot);
      ctx.setTransform(unit * view.z * vcos, unit * view.z * vsin,
        -unit * view.z * vsin, unit * view.z * vcos, unit * view.tx, unit * view.ty);
      if (inkMode) { drawInkStroke(ctx); return; }
      drawItem(ctx, drawing);
      if (predictedPts.length && drawing.points.length) {
        // Predicted tail: drawn at reduced alpha, replaced by real
        // points as they arrive, and never written into the stroke.
        ctx.save();
        ctx.globalAlpha = 0.45;
        drawItem(ctx, {
          kind: 'stroke', tool: drawing.tool, color: drawing.color,
          width: drawing.width, smooth: 0,
          points: [drawing.points[drawing.points.length - 1]].concat(predictedPts)
        });
        ctx.restore();
      }
    }
    function beginLiveStroke() {
      predictedPts = [];
      snapshotBase();
      scheduleFrame();
    }
    function endLiveStroke() {
      predictedPts = [];
      baseCanvas = null;
    }
    /* Feed one pointer sample (a coalesced event, or the move event
       itself) into the live stroke: stabilizer anchor first, then the
       minimum-move threshold, with the sample's own pressure factor. */
    function feedPoint(e) {
      var p = toWorld(e);
      var last = drawing.points[drawing.points.length - 1];
      var px = p.x, py = p.y;
      if (drawing.anchor) {
        var an = drawing.anchor, adx = px - an.x, ady = py - an.y;
        var ad = Math.sqrt(adx * adx + ady * ady), alen = stabLevel * 4;
        if (ad > alen) { an.x = px - adx / ad * alen; an.y = py - ady / ad * alen; }
        px = an.x; py = an.y;
      }
      if (Math.abs(px - last[0]) + Math.abs(py - last[1]) > 1.2) {
        drawing.points.push([px, py, pressFactor(e)]);
      }
    }
    function sizedShape(x, y, w, h) {
      // Apply the prefilled size (mm) if one was entered.
      if (sizeVal !== '' && !isNaN(parseFloat(sizeVal))) {
        var mm = parseFloat(sizeVal) * (data.pxPerMm || 3);
        var d;
        if (sizeMode === 'edge') {
          if (shapeKind === 'circle' || shapeKind === 'hexagon') d = mm * (shapeKind === 'hexagon' ? 2 : 1);
          else d = mm;
          w = d; h = shapeKind === 'line' ? 0 : d;
          if (shapeKind === 'hexagon') { w = mm * 2; h = mm * 2; }
          if (shapeKind === 'circle') { w = mm; h = mm; }
        } else {
          var R = mm;
          if (sizeMode === 'radius-side' && shapeKind === 'hexagon') R = mm / Math.cos(Math.PI / 6);
          if (sizeMode === 'radius-side' && shapeKind === 'triangle') R = mm * 2;
          w = R * 2; h = R * 2;
        }
        return { x: x - w / 2, y: y - h / 2, w: w, h: h };
      }
      if (equalLock) { var m = Math.max(Math.abs(w), Math.abs(h)); w = m * Math.sign(w || 1); h = m * Math.sign(h || 1); }
      return { x: x, y: y, w: w, h: h };
    }
    /* ---- two-finger touch gestures: pinch zoom, drag pan, twist ----
       Gestures are touch-only. A pen counts as a pointer only when it is
       the sole pointer, so pen events are never tracked here; when a
       second touch finger lands mid-stroke, the stroke is cancelled
       cleanly (its item is removed — the undo snapshot taken at stroke
       start still matches) and the gesture takes over. */
    var rotChip = $('#sk-rotchip', main);
    var chipUntil = 0;
    function viewRotDeg() {
      return ((Math.round(view.rot * 180 / Math.PI) % 360) + 360) % 360;
    }
    function updateRotChip() {
      if (!rotChip) return;
      var deg = viewRotDeg();
      var lingering = Date.now() < chipUntil;
      if (!gesture && !lingering && deg === 0) { rotChip.classList.add('hidden'); return; }
      rotChip.classList.remove('hidden');
      rotChip.classList.toggle('snapped', !!(gesture && gesture.snapped));
      rotChip.classList.toggle('subtle', !gesture && !lingering);
      rotChip.textContent = '⟳ ' + deg + '°' + ((gesture && gesture.snapped) ? ' ⊙ snapped' : '') + (rotLock ? ' 🔒' : '');
    }
    var rotLockBtn = $('#sk-rotlock', main);
    function updateRotLockUI() {
      if (rotLockBtn) {
        rotLockBtn.textContent = rotLock ? '🔒' : '🔓';
        rotLockBtn.classList.toggle('toggle-on', rotLock);
      }
      var cb = $('#sk-rotlock2', main);
      if (cb) cb.checked = rotLock;
    }
    function setRotLock(v) {
      rotLock = !!v;
      saveSketchSettings();
      updateRotLockUI();
      updateRotChip();
    }
    if (rotLockBtn) rotLockBtn.addEventListener('click', function () { setRotLock(!rotLock); });
    function resetViewRotation() {
      if (view.rot) {
        // Keep the world point at the canvas centre fixed while unwinding.
        var r = canvas.getBoundingClientRect();
        var cu = clientToUnit(r.left + r.width / 2, r.top + r.height / 2);
        var wc = worldFromUnit(cu.x, cu.y);
        view.rot = 0;
        view.tx = cu.x - wc.x * view.z;
        view.ty = cu.y - wc.y * view.z;
      }
      chipUntil = 0;
      paint(); updateRotChip();
    }
    if (rotChip) rotChip.addEventListener('click', resetViewRotation);
    function cancelInProgress() {
      if (drawing) {
        data.layers.forEach(function (lay) {
          var i = lay.items.indexOf(drawing);
          if (i >= 0) lay.items.splice(i, 1);
        });
        drawing = null;
        endLiveStroke();
      }
      dragStart = null; moveOff = null; moveGroup = null; marquee = null; rotating = null; resizing = null; panning = null;
      paint();
    }
    function gesturePoints() {
      return Object.keys(touchPtrs).map(function (k) {
        return clientToUnit(touchPtrs[k].x, touchPtrs[k].y);
      });
    }
    function startGesture() {
      cancelInProgress();
      cancelGlide();
      gestureVel = [];
      var pts = gesturePoints();
      var mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      gesture = {
        d0: Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)),
        a0: Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x),
        z0: view.z, rot0: view.rot,
        w: worldFromUnit(mid.x, mid.y),
        snapped: false
      };
      if (chipTimer) { clearTimeout(chipTimer); chipTimer = null; }
      updateRotChip();
    }
    function gestureMove() {
      var pts = gesturePoints();
      if (pts.length < 2) return;
      var mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      var d = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
      view.z = Math.min(3, Math.max(0.2, gesture.z0 * d / gesture.d0));
      var da = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x) - gesture.a0;
      while (da > Math.PI) da -= 2 * Math.PI;
      while (da < -Math.PI) da += 2 * Math.PI;
      var rot = gesture.rot0 + da;
      var deg = rot * 180 / Math.PI;
      var nearest = Math.round(deg / 45) * 45;
      gesture.snapped = Math.abs(deg - nearest) <= 7;
      if (gesture.snapped) rot = nearest * Math.PI / 180;
      // Rotation lock (item 8): the twist component is discarded; zoom
      // and pan (below) still apply. Item rotation handles are separate
      // and keep working — the lock is view-only.
      if (rotLock) { rot = gesture.rot0; gesture.snapped = false; }
      view.rot = rot;
      // Pan + zoom + twist in one step: the anchor world point (under the
      // fingers when the gesture began) stays under the current midpoint.
      var cos = Math.cos(view.rot), sin = Math.sin(view.rot);
      var gx = gesture.w.x * view.z, gy = gesture.w.y * view.z;
      view.tx = mid.x - (gx * cos - gy * sin);
      view.ty = mid.y - (gx * sin + gy * cos);
      // Sample the pan velocity (midpoint, unit space) for inertia.
      gestureVel.push({ t: performance.now(), x: mid.x, y: mid.y });
      if (gestureVel.length > 8) gestureVel.shift();
      paint(); updateRotChip();
    }
    function endGesture() {
      gesture = null;
      gestureBlock = true; // the remaining finger must not resume drawing
      // Inertia: turn the recent pan velocity into a glide that starts
      // when the last finger lifts (see pointerup). Pan only — the zoom
      // and twist components are discarded.
      pendingGlide = null;
      if (inertiaOn && gestureVel.length >= 2) {
        var last = gestureVel[gestureVel.length - 1], old = gestureVel[0];
        for (var gi = gestureVel.length - 1; gi >= 0; gi--) {
          if (last.t - gestureVel[gi].t <= 110) old = gestureVel[gi]; else break;
        }
        var dt = last.t - old.t;
        if (dt >= 24) {
          var vx = (last.x - old.x) / dt * 16.7, vy = (last.y - old.y) / dt * 16.7;
          if (Math.sqrt(vx * vx + vy * vy) > 0.25) pendingGlide = { vx: vx, vy: vy };
        }
      }
      gestureVel = [];
      chipUntil = Date.now() + 1600;
      if (chipTimer) clearTimeout(chipTimer);
      chipTimer = setTimeout(function () { chipTimer = null; updateRotChip(); }, 1650);
      updateRotChip();
    }
    canvas.addEventListener('pointerdown', function (e) {
      cancelGlide(); // any press on the canvas stops an inertia glide cold
      // Palm rejection: while the pen is down, touch contacts (a resting
      // palm, a stray finger) are not input — they must not draw, pan,
      // erase, or start a gesture. Two-finger gestures only ever begin
      // when no pen is down.
      if (e.pointerType === 'pen') penDownId = e.pointerId;
      else if (e.pointerType === 'touch' && penDownId != null) return;
      if (e.pointerType === 'touch') {
        touchPtrs[e.pointerId] = { x: e.clientX, y: e.clientY };
        var n = Object.keys(touchPtrs).length;
        if (n === 2 && !gesture) { startGesture(); return; }
        if (n !== 1 || gesture || gestureBlock) return;
      }
      if (gesture) return; // a pen/mouse press mid-gesture does not draw
      canvas.setPointerCapture(e.pointerId);
      if (textEdit) commitTextEditor(); // a press elsewhere places any open text first
      var p = toWorld(e);
      var lay = activeLayer();
      if (e.button === 1 || e.shiftKey) { panning = { x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty }; return; }
      if (tool === 'pen' || tool === 'highlight') {
        if (lay.locked) { toast('Layer is locked.'); return; }
        pushUndo();
        drawing = { kind: 'stroke', tool: tool === 'highlight' ? 'highlight' : 'pen', color: color, width: thickness, smooth: smoothLevel, anchor: stabLevel > 0 ? { x: p.x, y: p.y } : null, points: [[p.x, p.y, pressFactor(e)]] };
        lay.items.push(drawing);
        beginLiveStroke();
      } else if (tool === 'eraser') {
        if (lay.locked) return;
        pushUndo(); eraseAt(lay, p);
      } else if (tool === 'shape') {
        if (lay.locked) { toast('Layer is locked.'); return; }
        dragStart = p;
      } else if (tool === 'dim') {
        if (lay.locked) { toast('Layer is locked.'); return; }
        dragStart = p;
      } else if (tool === 'label') {
        if (lay.locked) { toast('Layer is locked.'); return; }
        var sel = $('#so-label', main), custom = $('#so-label-custom', main);
        var text = (custom && custom.value.trim()) || (sel ? sel.value : 'TOP');
        pushUndo();
        lay.items.push({ kind: 'label', x: p.x, y: p.y, text: text });
        changed();
      } else if (tool === 'select') {
        // Selection handles first: the rotate handle, then (for images)
        // the corner resize handles.
        if (selected && selGeom) {
          var sit = itemAt(selected.layerId, selected.index);
          if (sit) {
            var rdx = p.x - selGeom.rotate.x, rdy = p.y - selGeom.rotate.y;
            if (rdx * rdx + rdy * rdy <= selGeom.rotate.r * selGeom.rotate.r) {
              pushUndo();
              rotating = {
                cx: selGeom.center.x, cy: selGeom.center.y,
                a0: Math.atan2(p.y - selGeom.center.y, p.x - selGeom.center.x),
                rot0: sit.rot || 0
              };
              draw(); return;
            }
            if (sit.kind === 'image') {
              for (var ci = 0; ci < selGeom.corners.length; ci++) {
                var cnr = selGeom.corners[ci];
                var cdx = p.x - cnr.x, cdy = p.y - cnr.y;
                if (cdx * cdx + cdy * cdy <= cnr.r * cnr.r) {
                  pushUndo();
                  resizing = { corner: cnr.id, orig: MPStore.deepCopy(sit) };
                  draw(); return;
                }
              }
            }
          }
        }
        var hit = null;
        for (var li = data.layers.length - 1; li >= 0 && !hit; li--) {
          var L = data.layers[li]; if (!L.visible) continue;
          for (var ii = L.items.length - 1; ii >= 0; ii--) {
            var b = itemBBox(L.items[ii]);
            if (p.x >= b.x - 4 && p.x <= b.x + b.w + 4 && p.y >= b.y - 4 && p.y <= b.y + b.h + 4) {
              hit = { layerId: L.id, index: ii, item: L.items[ii] }; break;
            }
          }
        }
        if (hit) {
          // Pressing an item that is already part of the selection
          // keeps the whole selection and moves it together; pressing
          // anything else selects just that item.
          var inSel = selList().some(function (r) { return r.layerId === hit.layerId && r.index === hit.index; });
          if (!inSel) setSel([{ layerId: hit.layerId, index: hit.index }]);
          moveGroup = selList().map(function (r) {
            return { ref: r, orig: MPStore.deepCopy(itemAt(r.layerId, r.index)) };
          });
          moveOff = { x: p.x, y: p.y };
          pushUndo();
        } else if (selTool !== 'single') {
          // Empty canvas in a box/freeform mode: start the marquee.
          marquee = { mode: selTool, rule: selRule, x0: p.x, y0: p.y, pts: [[p.x, p.y]] };
        } else setSel([]);
        draw();
      } else if (tool === 'text') {
        if (lay.locked) { toast('Layer is locked.'); return; }
        openTextEditor(p, null);
      }
    });
    canvas.addEventListener('pointermove', function (e) {
      // Palm rejection (move side): while the pen is down, touch moves
      // are ignored wholesale — they were never registered as gesture
      // fingers, and they must not feed the stroke or the eraser.
      if (e.pointerType === 'touch' && penDownId != null) return;
      if (e.pointerType === 'touch' && touchPtrs[e.pointerId]) {
        touchPtrs[e.pointerId] = { x: e.clientX, y: e.clientY };
        if (gesture) { gestureMove(); return; }
        if (gestureBlock) return;
      }
      var p = toWorld(e);
      if (tool === 'eraser') hoverP = p;
      if (panning) {
        var r = canvas.getBoundingClientRect(), unit = r.width / W;
        view.tx = panning.tx + (e.clientX - panning.x) / unit;
        view.ty = panning.ty + (e.clientY - panning.y) / unit;
        paint(); return;
      }
      if (rotating && selected) {
        var rit = itemAt(selected.layerId, selected.index);
        if (rit) {
          var ang = Math.atan2(p.y - rotating.cy, p.x - rotating.cx);
          rit.rot = snapAngle(rotating.rot0 + (ang - rotating.a0) * 180 / Math.PI);
          paint();
          var ri = $('#sb-rot', main);
          if (ri && document.activeElement !== ri) ri.value = rit.rot;
        }
        return;
      }
      if (resizing && selected) {
        var iit = itemAt(selected.layerId, selected.index);
        if (iit && iit.kind === 'image') {
          var o = resizing.orig, aspect = (o.w || 1) / (o.h || 1);
          // Pointer in the item's unrotated frame (rotate by -rot about
          // the centre), so resizing works the same at any rotation.
          var cen2 = { x: o.x + o.w / 2, y: o.y + o.h / 2 };
          var rr = -(iit.rot || 0) * Math.PI / 180;
          var qx = cen2.x + (p.x - cen2.x) * Math.cos(rr) - (p.y - cen2.y) * Math.sin(rr);
          var qy = cen2.y + (p.x - cen2.x) * Math.sin(rr) + (p.y - cen2.y) * Math.cos(rr);
          var w2 = (resizing.corner === 'se' || resizing.corner === 'ne') ? qx - o.x : (o.x + o.w) - qx;
          w2 = Math.max(12, w2);
          var h2 = w2 / aspect;
          iit.w = w2; iit.h = h2;
          iit.x = (resizing.corner === 'se' || resizing.corner === 'ne') ? o.x : (o.x + o.w) - w2;
          iit.y = (resizing.corner === 'se' || resizing.corner === 'sw') ? o.y : (o.y + o.h) - h2;
          paint();
        }
        return;
      }
      if (drawing) {
        // Pen pipeline: feed EVERY sample the browser batched into this
        // event (getCoalescedEvents), not just the latest, and keep the
        // predicted samples as a display-only tail. Repainting is left
        // to the rAF loop (paintLive) — no full-canvas paint per event.
        var evs = [e];
        if (e.getCoalescedEvents) {
          var ce = e.getCoalescedEvents();
          if (ce && ce.length) evs = ce;
        }
        for (var ei = 0; ei < evs.length; ei++) feedPoint(evs[ei]);
        if (!inkMode && e.getPredictedEvents) {
          var pe = e.getPredictedEvents() || [];
          predictedPts = pe.map(function (ev) {
            var wp = toWorld(ev);
            return [wp.x, wp.y, pressFactor(ev)];
          });
        }
        scheduleFrame();
      } else if (dragStart && (tool === 'shape' || tool === 'dim')) {
        paint();
        var c = ctx;
        c.save();
        c.strokeStyle = '#2456c8'; c.setLineDash([5, 4]); c.lineWidth = 1.4;
        if (tool === 'dim' && dimDir === 'v') {
          c.strokeRect(dragStart.x, dragStart.y, Math.max(20, Math.abs(p.y - dragStart.y) * 0.18), p.y - dragStart.y);
        } else if (tool === 'dim' && dimDir === 'free') {
          c.beginPath(); c.moveTo(dragStart.x, dragStart.y); c.lineTo(p.x, p.y); c.stroke();
        } else if (tool === 'dim') {
          c.strokeRect(dragStart.x, dragStart.y, p.x - dragStart.x, Math.max(20, Math.abs(p.x - dragStart.x) * 0.18));
        } else {
          c.strokeRect(dragStart.x, dragStart.y, p.x - dragStart.x, p.y - dragStart.y);
        }
        c.restore();
      } else if (marquee) {
        // Box/freeform selection drag: repaint the scene, then draw the
        // marquee over it (same preview pattern as shape/dim drags).
        if (marquee.mode === 'free') marquee.pts.push([p.x, p.y]);
        paint();
        var mc = ctx;
        mc.save();
        mc.strokeStyle = '#2456c8'; mc.setLineDash([5, 4]); mc.lineWidth = 1.4;
        if (marquee.mode === 'free') {
          mc.beginPath();
          marquee.pts.forEach(function (pt, pi) { if (pi) mc.lineTo(pt[0], pt[1]); else mc.moveTo(pt[0], pt[1]); });
          mc.closePath(); mc.stroke();
        } else {
          mc.strokeRect(marquee.x0, marquee.y0, p.x - marquee.x0, p.y - marquee.y0);
        }
        mc.restore();
      } else if (moveOff && moveGroup) {
        // Move the whole selection together (one item in Individual
        // mode, many after a box/freeform selection).
        var dx = p.x - moveOff.x, dy = p.y - moveOff.y;
        moveGroup.forEach(function (g) {
          var it = itemAt(g.ref.layerId, g.ref.index);
          if (!it) return;
          var o = g.orig;
          if (it.kind === 'stroke') {
            it.points = o.points.map(function (pt) { var np = [pt[0] + dx, pt[1] + dy]; if (pt[2] != null) np.push(pt[2]); return np; });
          } else { it.x = o.x + dx; it.y = o.y + dy; }
        });
        paint();
      } else if (tool === 'eraser' && e.buttons) {
        eraseAt(activeLayer(), p);
      } else if (tool === 'eraser' && eraserMode === 'traditional') {
        paint();
      }
    });
    canvas.addEventListener('pointerleave', function () {
      if (hoverP) { hoverP = null; if (tool === 'eraser') paint(); }
    });
    /* Finish a box/freeform selection drag: compute the selected set
       from the marquee geometry and the shared include rule
       (Queue #5 item 2). Touching takes every item whose bbox the
       dragged shape overlaps; Contained only items lying completely
       inside it — for the box that's rect-vs-bbox, for the freeform
       outline it's the polygon tests above. */
    function finishMarquee(p) {
      var mq = marquee; marquee = null;
      var refs = [];
      if (mq.mode === 'free') {
        if (mq.pts.length >= 3) {
          data.layers.forEach(function (L) {
            if (!L.visible) return;
            (L.items || []).forEach(function (it, ii) {
              var b = itemBBox(it);
              var hit = mq.rule === 'contain' ? bboxInPoly(b, mq.pts) : bboxTouchPoly(b, mq.pts);
              if (hit) refs.push({ layerId: L.id, index: ii });
            });
          });
        }
      } else {
        var rect = {
          x: Math.min(mq.x0, p.x), y: Math.min(mq.y0, p.y),
          w: Math.abs(p.x - mq.x0), h: Math.abs(p.y - mq.y0)
        };
        if (rect.w < 3 && rect.h < 3) { setSel([]); draw(); return; } // a tap clears
        data.layers.forEach(function (L) {
          if (!L.visible) return;
          (L.items || []).forEach(function (it, ii) {
            var b = itemBBox(it);
            var hit = mq.rule === 'contain' ? rectContains(rect, b) : rectsIntersect(rect, b);
            if (hit) refs.push({ layerId: L.id, index: ii });
          });
        });
      }
      setSel(refs);
      draw();
    }
    canvas.addEventListener('pointerup', function (e) {
      if (e.pointerType === 'pen' && penDownId === e.pointerId) penDownId = null;
      if (e.pointerType === 'touch') {
        var wasGesture = !!gesture || gestureBlock;
        delete touchPtrs[e.pointerId];
        if (gesture && Object.keys(touchPtrs).length < 2) endGesture();
        if (!Object.keys(touchPtrs).length) {
          gestureBlock = false;
          // Last finger up: hand the gesture's pan velocity to the glide.
          if (pendingGlide) { glide = pendingGlide; pendingGlide = null; scheduleFrame(); }
        }
        if (wasGesture) return; // this finger was gesturing, not drawing
      }
      var p = toWorld(e);
      if (panning) { panning = null; return; }
      if (rotating) { rotating = null; changed(); return; }
      if (resizing) { resizing = null; changed(); return; }
      if (marquee) { finishMarquee(p); return; }
      if (drawing) {
        if (drawing.anchor) {
          var lp = drawing.points[drawing.points.length - 1];
          if (Math.abs(p.x - lp[0]) + Math.abs(p.y - lp[1]) > 1.2) {
            drawing.points.push([p.x, p.y, pressFactor(e)]);
          }
        }
        delete drawing.anchor;
        drawing = null;
        endLiveStroke(); // predicted tail dies with the stroke; full repaint commits it
        changed(); return;
      }
      if (dragStart && tool === 'shape') {
        var lay = activeLayer();
        var r = sizedShape(dragStart.x, dragStart.y, p.x - dragStart.x, p.y - dragStart.y);
        // Repaint on this early return too: the drag preview was painted
        // straight onto the canvas, and skipping the repaint is what left
        // a stray dashed blue line behind after a shape attempt.
        if (Math.abs(r.w) < 3 && sizeVal === '') { dragStart = null; paint(); return; }
        // Normalise to positive w/h with x,y at the min corner, so the
        // stored geometry, its bbox and its selection outline all agree
        // (a shape dragged up/left otherwise kept negative w/h while its
        // bbox assumed positive, displacing the outline down-right).
        if (r.w < 0) { r.x += r.w; r.w = -r.w; }
        if (r.h < 0) { r.y += r.h; r.h = -r.h; }
        pushUndo();
        lay.items.push({ kind: 'shape', shape: shapeKind, x: r.x, y: r.y, w: r.w, h: r.h, color: color, width: thickness });
        setSel([{ layerId: lay.id, index: lay.items.length - 1 }]);
        dragStart = null; changed(); return;
      }
      if (dragStart && tool === 'dim') {
        var lay2 = activeLayer();
        var ddx = p.x - dragStart.x, ddy = p.y - dragStart.y;
        var dimItem = null;
        if (dimDir === 'v') {
          var hh = Math.abs(ddy);
          if (hh >= 12) dimItem = { kind: 'dim', dir: 'v', x: dragStart.x, y: Math.min(p.y, dragStart.y), w: Math.max(22, hh * 0.18), h: hh, value: '', ref: '' };
        } else if (dimDir === 'free') {
          if (Math.sqrt(ddx * ddx + ddy * ddy) >= 12) {
            dimItem = { kind: 'dim', dir: 'free', x: dragStart.x, y: dragStart.y, w: ddx, h: ddy, value: '', ref: '' };
          }
        } else {
          var w = Math.abs(ddx);
          if (w >= 12) dimItem = { kind: 'dim', dir: 'h', x: Math.min(p.x, dragStart.x), y: dragStart.y, w: w, h: Math.max(22, w * 0.18), value: '', ref: '' };
        }
        if (!dimItem) { dragStart = null; paint(); return; }
        // Bind to the item the dimension was placed on, if any (item 7):
        // the topmost item under the drag's start, end or midpoint.
        var bindT = itemUnderForBind([dragStart, p, { x: (dragStart.x + p.x) / 2, y: (dragStart.y + p.y) / 2 }]);
        if (bindT) {
          if (!bindT.id) bindT.id = MPStore.uid('it');
          dimItem.boundId = bindT.id;
        }
        pushUndo();
        lay2.items.push(dimItem);
        setSel([{ layerId: lay2.id, index: lay2.items.length - 1 }]);
        dragStart = null; changed(); return;
      }
      if (moveOff) { moveOff = null; moveGroup = null; touchEl(el); }
    });
    canvas.addEventListener('pointercancel', function (e) {
      if (e && e.pointerType === 'pen' && penDownId === e.pointerId) penDownId = null;
      if (e && e.pointerType === 'touch' && touchPtrs[e.pointerId]) {
        var wasGesture = !!gesture || gestureBlock;
        delete touchPtrs[e.pointerId];
        if (gesture && Object.keys(touchPtrs).length < 2) endGesture();
        if (!Object.keys(touchPtrs).length) gestureBlock = false;
        if (wasGesture) return;
      }
      // An interrupted gesture must not leave a preview painted or a
      // half-finished stroke dangling.
      panning = null; moveOff = null; moveGroup = null; marquee = null; rotating = null; resizing = null;
      if (drawing) { delete drawing.anchor; drawing = null; endLiveStroke(); changed(); return; }
      if (dragStart) { dragStart = null; paint(); }
    });
    function segDist(px, py, ax, ay, bx, by) {
      var dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
      var t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      var ex = px - (ax + t * dx), ey = py - (ay + t * dy);
      return Math.sqrt(ex * ex + ey * ey);
    }
    /* Split a stroke's points into runs of >= 2 around cut segments.
       Returns null when nothing is cut. */
    function splitBySegments(pts, isCut) {
      var runs = [], cur = [], any = false;
      for (var i = 1; i < pts.length; i++) {
        if (isCut(pts[i - 1], pts[i])) {
          any = true;
          if (cur.length >= 2) runs.push(cur);
          cur = [];
        } else {
          if (!cur.length) cur.push(pts[i - 1]);
          cur.push(pts[i]);
        }
      }
      if (cur.length >= 2) runs.push(cur);
      return any ? runs : null;
    }
    /* Same, but cutting individual points (traditional eraser). */
    function splitByPoints(pts, isHit) {
      var runs = [], cur = [], any = false;
      pts.forEach(function (pt) {
        if (isHit(pt)) {
          any = true;
          if (cur.length >= 2) runs.push(cur);
          cur = [];
        } else cur.push(pt);
      });
      if (cur.length >= 2) runs.push(cur);
      return any ? runs : null;
    }
    function eraseAt(lay, p) {
      var changedAny = false;
      var out = [];
      lay.items.forEach(function (it) {
        if (it.kind !== 'stroke' || eraserMode === 'whole') {
          // Whole-item mode (and every non-stroke item in any mode):
          // delete the item when the pointer touches its bbox.
          var b = itemBBox(it);
          var pad = (it.kind !== 'stroke' && eraserMode === 'traditional') ? eraserSize : 3;
          if (p.x >= b.x - pad && p.x <= b.x + b.w + pad && p.y >= b.y - pad && p.y <= b.y + b.h + pad) {
            changedAny = true; return;
          }
          out.push(it); return;
        }
        var pts = it.points || [];
        if (pts.length <= 1) {
          if (!pts.length) { out.push(it); return; }
          var rr = eraserMode === 'traditional' ? eraserSize : Math.max(6, it.width || 2);
          var ex = pts[0][0] - p.x, ey = pts[0][1] - p.y;
          if (ex * ex + ey * ey <= rr * rr) { changedAny = true; return; }
          out.push(it); return;
        }
        var runs = null;
        if (eraserMode === 'segment') {
          var tol = Math.max(6, it.width || 2);
          runs = splitBySegments(pts, function (a, bb) {
            return segDist(p.x, p.y, a[0], a[1], bb[0], bb[1]) <= tol;
          });
        } else { // traditional
          runs = splitByPoints(pts, function (pt) {
            var qx = pt[0] - p.x, qy = pt[1] - p.y;
            return qx * qx + qy * qy <= eraserSize * eraserSize;
          });
        }
        if (!runs) { out.push(it); return; }
        changedAny = true;
        runs.forEach(function (run) {
          var c = MPStore.deepCopy(it);
          c.points = run;
          out.push(c);
        });
      });
      if (changedAny) {
        lay.items = out;
        setSel([]);
        touchEl(el);
        paint();
      }
    }
    $$('#sk-tools [data-tool]', main).forEach(function (b) {
      b.addEventListener('click', function () { tool = b.getAttribute('data-tool'); saveSketchSettings(); draw(); });
    });
    // Double-click a text item with the Select tool reopens its inline
    // editor (item 5 re-edit).
    canvas.addEventListener('dblclick', function (e) {
      if (tool !== 'select') return;
      var p = toWorld(e);
      for (var li = data.layers.length - 1; li >= 0; li--) {
        var L = data.layers[li]; if (!L.visible) continue;
        for (var ii = L.items.length - 1; ii >= 0; ii--) {
          var it = L.items[ii];
          if (it.kind !== 'text') continue;
          var b = itemBBox(it);
          if (p.x >= b.x - 4 && p.x <= b.x + b.w + 4 && p.y >= b.y - 4 && p.y <= b.y + b.h + 4) {
            setSel([{ layerId: L.id, index: ii }]);
            draw();
            openTextEditor({ x: it.x, y: it.y }, { layerId: L.id, index: ii });
            return;
          }
        }
      }
    });
    // Delete / Backspace removes the whole selection (item 2), unless
    // the keystroke is going into a field or the text editor.
    function onSelKey(e) {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      if (!selList().length || textEdit) return;
      var t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      e.preventDefault();
      deleteSelection();
    }
    document.addEventListener('keydown', onSelKey);
    // Thickness, colour and the pressure/smooth/stabilizer controls live
    // in the per-tool option rows now (see drawOpts — the Pen reveal).
    /* ---- images on the canvas (paste / drag & drop / Insert image) ----
       An image item stores its file the same way Asset elements do: in
       folder mode a real file next to the project (via an MPStore shim
       keyed to this sketch), in browser mode a data URL on the item. */
    function viewCenterWorld() {
      var r = canvas.getBoundingClientRect();
      return toWorld({ clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 });
    }
    function insertImageBlob(blob, at) {
      if (uploadBlocked()) { toast('File upload is disabled in Privacy settings.'); return; }
      var lay = activeLayer();
      if (lay.locked) { toast('Layer is locked.'); return; }
      var url = URL.createObjectURL(blob);
      var probe = new Image();
      probe.onload = function () {
        var nw = probe.naturalWidth || 200, nh = probe.naturalHeight || 150;
        URL.revokeObjectURL(url);
        var w = Math.min(320, nw), h = w * nh / nw;
        var c = at || viewCenterWorld();
        var item = {
          kind: 'image', x: Math.round(c.x - w / 2), y: Math.round(c.y - h / 2),
          w: Math.round(w), h: Math.round(h), assetFile: null, dataUrl: null
        };
        var ext = (blob.type && blob.type.split('/')[1]) || 'png';
        item.assetFile = el.id + '-img-' + MPStore.uid('im') + '.' + ext.replace(/[^a-z0-9]/gi, '');
        var finish = function () {
          pushUndo();
          lay.items.push(item);
          setSel([{ layerId: lay.id, index: lay.items.length - 1 }]);
          changed();
        };
        if (S.mode === 'folder') {
          var shim = { home: el.home, data: { assetFile: item.assetFile } };
          MPStore.saveAsset(shim, blob).then(function () { item.dataUrl = null; finish(); })
            .catch(function () { toast('Could not save the image file.'); });
        } else if (blob.size > 3.5 * 1024 * 1024) {
          toast('That image is ' + fmtBytes(blob.size) + ' — too large for browser storage. Connect a folder to store big files.');
        } else {
          item.assetFile = null;
          fileToDataUrl(blob).then(function (du) { item.dataUrl = du; finish(); });
        }
      };
      probe.onerror = function () { URL.revokeObjectURL(url); toast('That file could not be read as an image.'); };
      probe.src = url;
    }
    function insertImageFromClipboard() {
      if (!navigator.clipboard || !navigator.clipboard.read) {
        toast('This browser cannot read images from the clipboard — use “From file” instead, or copy the image and press Ctrl+V on the canvas.');
        return;
      }
      navigator.clipboard.read().then(function (items) {
        for (var i = 0; i < items.length; i++) {
          var types = items[i].types || [];
          for (var j = 0; j < types.length; j++) {
            if (types[j].indexOf('image/') === 0) {
              items[i].getType(types[j]).then(function (blob) {
                closeModal();
                insertImageBlob(blob, null);
              });
              return;
            }
          }
        }
        toast('No image on the clipboard. Copy an image first, or use “From file”.');
      }).catch(function () {
        toast('Clipboard access was refused — use “From file”, or copy the image and press Ctrl+V on the canvas.');
      });
    }
    $('#sk-img', main).addEventListener('click', function () {
      openModal('Insert image', '<p class="muted">Where should the image come from?</p>', [
        { label: 'Cancel' },
        { label: 'From file', onClick: function () { $('#sk-imgfile', main).click(); } },
        { label: 'From clipboard', cls: 'primary', onClick: function () { insertImageFromClipboard(); return false; } }
      ]);
    });
    $('#sk-imgfile', main).addEventListener('change', function (e) {
      if (e.target.files[0]) insertImageBlob(e.target.files[0], null);
      e.target.value = '';
    });
    canvas.addEventListener('dragover', function (e) { e.preventDefault(); });
    canvas.addEventListener('drop', function (e) {
      e.preventDefault();
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f && f.type && f.type.indexOf('image/') === 0) insertImageBlob(f, toWorld(e));
      else if (f) toast('Only image files can be dropped on the canvas.');
    });
    function onPaste(e) {
      var t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      var items = (e.clipboardData && e.clipboardData.items) || [];
      for (var i = 0; i < items.length; i++) {
        if (items[i].type && items[i].type.indexOf('image/') === 0) {
          var f = items[i].getAsFile();
          if (f) { e.preventDefault(); insertImageBlob(f, null); }
          return;
        }
      }
    }
    document.addEventListener('paste', onPaste);
    $('#sk-undo', main).addEventListener('click', function () {
      if (!undoStack.length) return;
      redoStack.push(JSON.stringify(data.layers));
      data.layers = JSON.parse(undoStack.pop());
      setSel([]); applyDimBindings(); changed();
    });
    $('#sk-redo', main).addEventListener('click', function () {
      if (!redoStack.length) return;
      undoStack.push(JSON.stringify(data.layers));
      data.layers = JSON.parse(redoStack.pop());
      setSel([]); applyDimBindings(); changed();
    });
    $('#sk-zin', main).addEventListener('click', function () { cancelGlide(); view.z = Math.min(3, view.z * 1.2); paint(); });
    $('#sk-zout', main).addEventListener('click', function () { cancelGlide(); view.z = Math.max(0.2, view.z / 1.2); paint(); });
    $('#sk-zfit', main).addEventListener('click', function () {
      cancelGlide();
      view = { z: 1, tx: 0, ty: 0, rot: 0 };
      chipUntil = 0; updateRotChip(); paint();
    });
    $('#sk-toolsside', main).addEventListener('change', function (e) {
      ws().settings.toolsSide = e.target.value;
      MPStore.touch();
      var body = $('.sketch-body', main);
      if (body) body.classList.toggle('tools-right', e.target.value === 'right');
      paint();
    });
    $('#sk-unit', main).addEventListener('change', function (e) {
      var v = parseFloat(e.target.value);
      data.unitMm = (!isNaN(v) && v > 0) ? v : 10;
      e.target.value = data.unitMm;
      touchEl(el); paint();
      saveSketchSettings();
    });
    $('#sk-inertia', main).addEventListener('change', function (e) {
      inertiaOn = e.target.checked;
      ws().settings.gestureInertia = inertiaOn;
      MPStore.touch();
      if (!inertiaOn) cancelGlide();
    });
    $('#sk-rotlock2', main).addEventListener('change', function (e) { setRotLock(e.target.checked); });
    (function () {
      var col = $('#sk-settings', main), tgl = $('#sk-settoggle', main);
      tgl.addEventListener('click', function () {
        var hidden = col.classList.toggle('collapsed');
        tgl.textContent = hidden ? '‹' : '›';
        paint(); // the canvas box changed size — refit now, not on the next event
      });
    })();
    $('#sk-template', main).addEventListener('change', function (e) { data.template = e.target.value; changed(); });
    $('#sk-export', main).addEventListener('click', function () {
      var off = document.createElement('canvas');
      off.width = W * 2; off.height = H * 2;
      var c2 = off.getContext('2d');
      var keep = canvas;
      c2.fillStyle = paperColor(); c2.fillRect(0, 0, off.width, off.height);
      c2.setTransform(2, 0, 0, 2, 0, 0);
      var savedCtx = ctx;
      // render into offscreen by temporarily swapping context target
      (function () {
        var realCtx = ctx;
        // drawGrid/drawItem take a context argument, so render manually:
        // Export always renders the original sheet region.
        drawGrid(c2, 2, 0, 0, W, H);
        data.layers.forEach(function (lay) {
          if (!lay.visible) return;
          (lay.items || []).forEach(function (it) { drawItem(c2, it); });
        });
        var bx = W - 316, by = H - 76;
        c2.save(); c2.strokeStyle = '#2b2f36'; c2.fillStyle = '#2b2f36'; c2.lineWidth = 1.4;
        c2.strokeRect(bx, by, 308, 68);
        c2.beginPath(); c2.moveTo(bx, by + 34); c2.lineTo(bx + 308, by + 34); c2.stroke();
        var home = el.home === 'idea' ? 'Idea' : ((ws().projects[el.home] || {}).name || 'Project');
        fitFont(c2, home + ' — ' + (data.titleBlock.sheet || el.title), 292, 13, '700');
        c2.fillText(home + ' — ' + (data.titleBlock.sheet || el.title), bx + 8, by + 21);
        fitFont(c2, 'Rev: ' + (data.titleBlock.rev || el.version) + '   ' + new Date().toLocaleDateString(), 292, 12, '');
        c2.fillText('Rev: ' + (data.titleBlock.rev || el.version) + '   ' + new Date().toLocaleDateString(), bx + 8, by + 55);
        c2.restore();
      })();
      var img = off.toDataURL('image/png');
      var m = openModal('Export preview',
        '<p class="muted">Preview of the sheet with its title block. Browsers cannot guarantee true size on paper — check the printed sheet against a ruler.</p>' +
        '<div id="print-area"><img src="' + img + '" style="width:100%;border:1px solid var(--line)"></div>',
        [{ label: 'Close' }, { label: 'Print / Save as PDF', cls: 'primary', onClick: function () { window.print(); return false; } }]);
    });
    $('#sk-copy', main).addEventListener('click', function () {
      canvas.toBlob(function (blob) {
        if (!blob) { toast('Copy failed.'); return; }
        if (navigator.clipboard && window.ClipboardItem) {
          var item = {}; item[blob.type] = blob;
          navigator.clipboard.write([new ClipboardItem(item)])
            .then(function () { toast('Sketch image copied.'); })
            .catch(function () { downloadBlob(blob, 'sketch.png'); toast('Clipboard blocked; image downloaded.'); });
        } else { downloadBlob(blob, 'sketch.png'); toast('Image downloaded.'); }
      }, 'image/png');
    });
    var onResize = function () { paint(); };
    window.addEventListener('resize', onResize);
    // The canvas box is fluid: refit + repaint whenever it changes size
    // (panels opening/closing, panel drag-resize, inspector toggling).
    var canvasBox = $('.sketch-canvas-box', main);
    var ro = (window.ResizeObserver && canvasBox) ? new ResizeObserver(function () { paint(); }) : null;
    if (ro) ro.observe(canvasBox);
    ui.editorCleanup = function () {
      if (textEdit) commitTextEditor();
      saveSketchSettings();
      window.removeEventListener('resize', onResize);
      document.removeEventListener('paste', onPaste);
      document.removeEventListener('keydown', onSelKey);
      if (chipTimer) { clearTimeout(chipTimer); chipTimer = null; }
      if (rafId != null) { cancelAnimationFrame(rafId); rafId = null; }
      glide = null; pendingGlide = null; penDownId = null;
      if (ro) ro.disconnect();
    };
    // Parametric bindings land before the first paint, so a sketch
    // whose Measurements changed while it was closed opens with its
    // driven geometry already at size (item 7).
    applyDimBindings();
    updateRotLockUI();
    draw();
  };

  /* ---------------- service worker + update banner ----------------
     The worker no longer skips waiting on install, so when an update is
     downloaded it sits in the "waiting" state. We surface that with a
     small banner; Reload posts SKIP_WAITING to the waiting worker and
     the page reloads once the new worker takes control. The banner only
     appears when a controller already exists — never on first install. */
  var swRegistration = null;
  function showUpdateBanner() {
    if ($('#update-banner')) return;
    var bar = document.createElement('div');
    bar.id = 'update-banner';
    bar.innerHTML = '<span>A new version of Maker Place is ready.</span>' +
      '<button class="small primary" id="ub-reload">Reload</button>' +
      '<button class="small" id="ub-dismiss" title="Dismiss">×</button>';
    document.body.appendChild(bar);
    $('#ub-dismiss', bar).addEventListener('click', function () { bar.remove(); });
    $('#ub-reload', bar).addEventListener('click', function () {
      var w = swRegistration && swRegistration.waiting;
      if (w) {
        updateReloadArmed = true;
        w.postMessage({ type: 'SKIP_WAITING' });
        // If controllerchange somehow doesn't follow, fall back to a
        // plain reload after a moment (the new worker will be active).
        setTimeout(function () { window.location.reload(); }, 1500);
      } else window.location.reload();
    });
  }
  var updateReloadArmed = false;
  function watchForUpdates() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (updateReloadArmed) window.location.reload();
    });
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').then(function (reg) {
        swRegistration = reg;
        if (reg.waiting && navigator.serviceWorker.controller) showUpdateBanner();
        reg.addEventListener('updatefound', function () {
          var nw = reg.installing;
          if (!nw) return;
          nw.addEventListener('statechange', function () {
            if (nw.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner();
          });
        });
        var check = function () { reg.update().catch(function () {}); };
        document.addEventListener('visibilitychange', function () {
          if (document.visibilityState === 'visible') check();
        });
        window.addEventListener('focus', check);
      }).catch(function () {});
    });
  }

  /* Queue #3 pen-scale migration (items 4 + 5): settings used to store
     Smooth as 0–3 passes and Stabilizer as 0–2 lengths. Both are 0–10
     now. Runs once, guarded by a flag on the settings object. Per-stroke
     smooth values are migrated lazily when a sketch is opened (the
     sketch data carries its own _smoothV2 flag). */
  function migratePenScales() {
    var st = ws().settings;
    if (st._penScaleV2) return;
    var sm = [0, 3, 6, 10], sb = [0, 4, 10];
    var sOld = parseInt(st.sketchSmooth, 10);
    var tOld = parseInt(st.sketchStab, 10);
    st.sketchSmooth = sm[Math.min(3, Math.max(0, isNaN(sOld) ? 0 : sOld))];
    st.sketchStab = sb[Math.min(2, Math.max(0, isNaN(tOld) ? 0 : tOld))];
    st._penScaleV2 = 1;
    MPStore.touch();
  }

  /* ---------------- boot ---------------- */
  function renderAll() {
    applyTheme();
    renderStatus(); renderRail(); renderTabs(); renderPanel(); renderMain(); renderInspector();
  }
  MPStore.S.onStatus = function () { renderStatus(); };

  document.addEventListener('keydown', function (e) {
    var mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); openSearch(); }
    else if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      MPStore.flushSave().then(function () { toast('Saved.'); });
    } else if (mod && e.key === 'Tab') {
      // Queue #4: the Settings toggle can hand Ctrl+Tab back to the
      // browser entirely — the handler then ignores the combo.
      if (ws().settings.ctrlTab === false) return;
      e.preventDefault();
      if (ui.tabs.length > 1) {
        var i = ui.tabs.findIndex(function (t) { return t.eid === ui.activeEid; });
        var n = ui.tabs[(i + (e.shiftKey ? -1 : 1) + ui.tabs.length) % ui.tabs.length];
        if (n) activateTab(n.eid);
      }
    }
  });
  $('#tab-add').addEventListener('click', function () {
    typePicker(function (t) {
      var home = (ui.mainView.kind === 'project') ? ui.mainView.id : 'idea';
      var el = createElement(t, home);
      openElement(el.id);
    }, 'New element');
  });
  $('#tab-reopen').addEventListener('click', reopenClosed);

  watchForUpdates();

  MPStore.init().then(function () {
    migratePenScales();
    var w = ws();
    var isEmpty = !Object.keys(w.elements).length && !w.projectOrder.length;
    if (isEmpty) {
      openModal('Welcome to Maker Place',
        '<p>This workspace is empty. Load the built-in sample — a fictional ' +
        '<strong>Desk Lamp Build</strong> project with every element type, plus a few loose ideas — ' +
        'or start blank on a fresh canvas. The sample can be deleted at any time.</p>' +
        '<p class="muted">Storage: your work is saved in this browser. On desktop Chrome/Edge you can ' +
        'connect a real folder in Settings, and sync it between devices with Syncthing.</p>',
        [
          { label: 'Start blank', onClick: function () { startBlank(); } },
          { label: 'Load sample data', cls: 'primary', onClick: function () {
              var keep = ws().settings;
              S.ws = MPSample.build(); S.ws.settings = keep;
              MPStore.flushSave(); renderAll();
              var first = getEl('el-enclosure-v2') || allElements()[0];
              if (first) openElement(first.id);
            } }
        ]);
      renderAll();
      return;
    }
    renderAll();
    // Reopen the most recent element, or a blank canvas.
    var recent = w.recent.map(getEl).filter(Boolean)[0];
    if (recent) openElement(recent.id);
  });
  function startBlank() {
    var el = createElement('sketch', 'idea', { title: 'Blank canvas' });
    renderAll();
    openElement(el.id);
  }
  // First ever run with an existing-but-empty workspace still lands on a canvas.
  setTimeout(function () {
    if (!ui.tabs.length && ui.mainView.kind === 'home' && !$('#modal-root').innerHTML) {
      var anySketch = allElements().filter(function (e) { return e.type === 'sketch'; })[0];
      if (anySketch) openElement(anySketch.id);
    }
  }, 600);
})();
