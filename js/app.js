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
    model3d: { label: '3D Model', icon: '⬡' },
    printlog: { label: 'Print Log', icon: '🖨' }
  };
  var STATUSES = ['Draft', 'Active', 'Done'];

  /* App release version — single source of truth. Shown at the bottom of
     Settings (with the build date) and bumped once per pushed build:
     V1 was 1.0, Queue #1 1.1, Queue #2 1.2, this Queue #3 build is 1.3.0. */
  var VERSION = '1.17.0';
  var BUILD_DATE = 'Dec 12, 2026';

  /* ---- Route 2: BOOX hybrid Android shell (window.MPAndroid) ----
     Feature-detected everywhere: without the bridge none of this runs
     and web/desktop behaviour is untouched. The native shell draws pen
     ink in an overlay above the WebView while the sketch editor's Pen
     tool is active, then hands each finished stroke back through
     MPAndroidEvents.onStroke in sketch world coordinates. The open
     sketch editor registers itself as the stroke/error handler; the
     store adds onFolderPicked to the same MPAndroidEvents object. */
  function mpBridge() {
    var b = (typeof window !== 'undefined') ? window.MPAndroid : null;
    return (b && typeof b.folderStatus === 'function') ? b : null;
  }
  var mpInkFailed = false;       // fallback toast already shown this session
  var mpStrokeHandler = null;    // open sketch editor's onStroke sink
  var mpInkErrorHandler = null;  // open sketch editor's ink-failed hook
  var mpInkReadyHandler = null;  // open sketch editor's ink-armed hook
  var mpAppResumeHandler = null; // v0.5.2: shell force-disarmed ink on pause
  if (mpBridge()) {
    window.MPAndroidEvents = window.MPAndroidEvents || {};
    window.MPAndroidEvents.onStroke = function (json) {
      if (mpStrokeHandler) mpStrokeHandler(json);
      else if (window.console) console.warn('MPAndroid onStroke with no sketch editor open; dropped.');
    };
    window.MPAndroidEvents.onInkError = function (message) {
      if (window.console) console.error('MPAndroid ink error:', message);
      if (mpInkErrorHandler) { try { mpInkErrorHandler(message); } catch (e) {} }
      if (!mpInkFailed) {
        mpInkFailed = true;
        toast('Native ink unavailable — drawing in the WebView instead.');
      }
    };
    /* Handshake: the shell confirms raw drawing is genuinely armed
       (openRawDrawing + enabled readback) before JS suppresses its own
       ink. No confirmation within ~1s, or an ink error, and WebView ink
       stays in charge so the Pen tool always draws something. */
    window.MPAndroidEvents.onInkReady = function () {
      if (mpInkReadyHandler) { try { mpInkReadyHandler(); } catch (e) {} }
    };
    /* v0.3.0 phone-companion callbacks (feature-detected native side;
       registering handlers for methods an older shell lacks is inert). */
    window.MPAndroidEvents.onPhotoPicked = function (json) {
      var cb = pendingPhotoCb; pendingPhotoCb = null;
      var info = null;
      try { info = JSON.parse(json || 'null'); } catch (e) { info = null; }
      if (info && info.ok && info.base64) {
        var file = null;
        try { file = base64ToFile(info.name, info.mime, info.base64); } catch (e) { file = null; }
        if (cb) cb(file);
        if (!file) toast('Could not read that photo.');
      } else {
        if (info && info.error && !/cancel/i.test(info.error)) toast('Photo: ' + info.error);
        if (cb) cb(null);
      }
    };
    window.MPAndroidEvents.onDownloadSaved = function (json) {
      var info = null;
      try { info = JSON.parse(json || 'null'); } catch (e) { info = null; }
      if (info && info.ok) toast('Saved ' + (info.name || 'download') + '.');
      else toast('Save failed' + (info && info.error ? ': ' + info.error : '.'));
    };
    window.MPAndroidEvents.onVoiceRecorded = function (json) {
      var cb = pendingVoiceCb; pendingVoiceCb = null;
      var info = null;
      try { info = JSON.parse(json || 'null'); } catch (e) { info = null; }
      if (cb) cb(info || { ok: false, error: 'no recording returned' });
    };
    window.MPAndroidEvents.onShareReady = function () {
      shareQueued = true; queueIntake();
    };
    window.MPAndroidEvents.onActionReady = function () {
      actionQueued = true; queueIntake();
    };
    window.MPAndroidEvents.onAppResume = function () {
      if (mpAppResumeHandler) { try { mpAppResumeHandler(); } catch (e) {} }
    };
    window.MPAndroidEvents.onBackPressed = function () {
      try { return handleBackPressed(); } catch (e) { return false; }
    };
  }
  /* ---- v0.3.0 phone companion: device class, photo/share/action ----
     One APK serves BOOX (E Ink + native ink) and phone (capacitive
     stylus, web ink). The native shell reports its class through
     MPAndroid.deviceInfo(); every new bridge method below is
     feature-detected so web/desktop and older shells are unchanged. */
  var mpDeviceInfoCache; // undefined = not read yet; null = unavailable
  function mpDeviceInfo() {
    if (mpDeviceInfoCache !== undefined) return mpDeviceInfoCache;
    mpDeviceInfoCache = null;
    var b = mpBridge();
    if (b && typeof b.deviceInfo === 'function') {
      try {
        var info = JSON.parse(b.deviceInfo() || 'null');
        if (info && typeof info === 'object') mpDeviceInfoCache = info;
      } catch (e) { /* stay null: class 'other', no native ink */ }
    }
    return mpDeviceInfoCache;
  }
  function deviceClass() {
    if (!mpBridge()) return 'web';
    var info = mpDeviceInfo();
    var cls = info && info.deviceClass;
    return (cls === 'boox' || cls === 'phone' || cls === 'other') ? cls : 'other';
  }
  function phoneUI() {
    if (deviceClass() === 'phone') return true;
    return !mpBridge() && typeof window !== 'undefined' && !!window.matchMedia &&
      window.matchMedia('(max-width: 760px)').matches;
  }
  var lastPhoneUI = null;
  function applyDeviceClasses() {
    if (!document.body) return;
    var phone = phoneUI();
    document.body.classList.toggle('phone-ui', phone);
    document.body.classList.toggle('boox-ui', deviceClass() === 'boox');
    // Breakout floats do not exist on phone: dock any that are open
    // (e.g. the browser window narrowed past the breakpoint).
    if (phone && typeof floats !== 'undefined' && floats) {
      Object.keys(floats).forEach(function (id) { closeFloat(id); });
    }
    updateCaptureFab();
    // Crossing the phone breakpoint in a plain browser re-lays Home
    // (quick capture/search bar) — only that view, nothing else.
    if (lastPhoneUI !== null && lastPhoneUI !== phone &&
        typeof ui !== 'undefined' && ui.mainView && ui.mainView.kind === 'home') {
      renderMain();
    }
    lastPhoneUI = phone;
  }
  var deviceResizeTimer = null;
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('resize', function () {
      if (mpBridge()) return; // shell class is fixed; only web reflows
      clearTimeout(deviceResizeTimer);
      deviceResizeTimer = setTimeout(applyDeviceClasses, 150);
    });
  }
  /* Per-device theme override (shell only): Settings theme clicks in
     the shell write localStorage, never settings.theme, so a phone in
     Dark Pro and a BOOX in E Ink do not fight via Syncthing. With no
     override on THIS device (first run here) the theme is seeded by
     device class alone — the synced settings.theme must not force a
     phone into E Ink (or a BOOX into Dark Pro) before the user picks.
     store.js seeds the same value before first paint. */
  var THEMES = ['dark', 'light', 'pastel', 'eink'];
  function themeOverride() {
    try {
      var v = localStorage.getItem('makerplace.themeOverride');
      return THEMES.indexOf(v) >= 0 ? v : null;
    } catch (e) { return null; }
  }
  function deviceDefaultTheme() {
    return deviceClass() === 'boox' ? 'eink' : 'dark';
  }
  function effectiveTheme() {
    if (mpBridge()) return themeOverride() || deviceDefaultTheme();
    var t = ws().settings.theme;
    return THEMES.indexOf(t) >= 0 ? t : 'dark';
  }
  /* Per-device ink style (like the theme override): the BOOX live-ink
     style is a property of the BOOX, not of the synced workspace.
     The picker writes a localStorage override keyed by device class;
     a phone/web/desktop pen therefore commits pencil (never the
     synced BOOX style, e.g. charcoal) unless a style was stored for
     its own class. BOOX with no override yet falls back to the
     synced value once, so an existing BOOX setup keeps its style
     until the picker is touched (which then pins the override).
     Existing strokes keep their stored inkStyle rendering either way. */
  var INK_STYLES = ['pencil', 'fountain', 'brush', 'marker', 'charcoal', 'charcoal2', 'square', 'dash'];
  function inkStyleOverride() {
    try {
      var v = localStorage.getItem('makerplace.inkStyleOverride.' + deviceClass());
      return INK_STYLES.indexOf(v) >= 0 ? v : null;
    } catch (e) { return null; }
  }
  function setInkStyleOverride(style) {
    if (INK_STYLES.indexOf(style) < 0) return;
    try { localStorage.setItem('makerplace.inkStyleOverride.' + deviceClass(), style); }
    catch (e) { /* private mode etc.: session value still applies */ }
  }
  function resolveInkStyle(syncedStyle) {
    var ov = inkStyleOverride();
    if (ov) return ov;
    if (deviceClass() === 'boox' && INK_STYLES.indexOf(syncedStyle) >= 0) return syncedStyle;
    return 'pencil';
  }
  /* Pen-mode touch classification thresholds (CSS px contact size,
     Chrome Android e.width/e.height), shared by the sketch editor's
     palm rejection and the Settings calibration readout so the two
     can never disagree. */
  var PEN_TOUCH = { stylusMax: 28, palmMin: 56, edgePx: 12 };
  function penTouchKindFor(contact) {
    if (!(contact > 1)) return 'finger'; // unknown size
    if (contact >= PEN_TOUCH.palmMin) return 'palm';
    if (contact <= PEN_TOUCH.stylusMax) return 'stylus';
    return 'finger';
  }
  /* Floating breakout windows: never on phone (in-panel/sheet only),
     and Calc never breaks out inside the Android shell at all. */
  function breakOutAllowed(id) {
    if (phoneUI()) return false;
    if (id === 'calc' && mpBridge()) return false;
    return true;
  }
  /* Bottom-sheet drag-to-dismiss (phone): drag down on the handle or
     header; past the threshold dismisses, anything less snaps back.
     Only the sheet's own transform moves (partial redraw). */
  var SHEET_DISMISS_PX = 72;
  function attachSheetDrag(sheet, handles, onDismiss) {
    if (!sheet || !phoneUI()) return;
    (handles || []).forEach(function (h) {
      if (!h) return;
      h.classList.add('sheet-drag');
      h.addEventListener('pointerdown', function (e) {
        if (e.target.closest && e.target.closest('button, input, select, textarea, a')) return;
        var startY = e.clientY, dy = 0, id = e.pointerId;
        try { h.setPointerCapture(id); } catch (err) {}
        sheet.style.transition = 'none';
        var move = function (ev) {
          if (ev.pointerId !== id) return;
          dy = Math.max(0, ev.clientY - startY);
          sheet.style.transform = dy ? 'translateY(' + dy + 'px)' : '';
        };
        var up = function (ev) {
          if (ev.pointerId !== id) return;
          h.removeEventListener('pointermove', move);
          h.removeEventListener('pointerup', up);
          h.removeEventListener('pointercancel', up);
          sheet.style.transition = 'transform 0.18s ease-out';
          if (dy > SHEET_DISMISS_PX) { onDismiss(); return; }
          sheet.style.transform = ''; // snap back
        };
        h.addEventListener('pointermove', move);
        h.addEventListener('pointerup', up);
        h.addEventListener('pointercancel', up);
      });
    });
  }
  /* Haptics (phone shell only): native bridge kind first, then the
     vibrate API (needs native VIBRATE permission — no-op if absent). */
  function haptic(kind) {
    if (!mpBridge() || !phoneUI()) return;
    try {
      var b = mpBridge();
      if (typeof b.haptic === 'function') { b.haptic(kind || 'click'); return; }
      if (navigator && typeof navigator.vibrate === 'function') {
        navigator.vibrate(kind === 'long' ? 30 : 10);
      }
    } catch (e) { /* haptics are decoration; never break the action */ }
  }
  /* ---------------- Stage B: sync line, conflicts, pins, paper,
     trash auto-empty, phone update check ---------------- */
  /* (13) Honest sync indicator: the app can see whether its storage
     folder is connected and when content last changed; it cannot see
     the Syncthing daemon, so the wording says folder + last change
     and never claims "synced". */
  function lastChangeISO() {
    var t = '';
    allElements().forEach(function (e) { if ((e.modified || '') > t) t = e.modified; });
    Object.keys(ws().projects).forEach(function (pid) {
      var pr = ws().projects[pid];
      var m = (pr && (pr.modified || pr.created)) || '';
      if (m > t) t = m;
    });
    return t;
  }
  function syncStatusText() {
    var st = MPStore.statusInfo();
    var last = lastChangeISO();
    var head = st.mode === 'folder'
      ? '📁 Folder "' + (st.folderName || '') + '" connected'
      : '📁 No folder connected — this device only';
    return head + ' · last change seen ' + (last ? fmtDate(last) : '—') +
      (st.mode === 'folder'
        ? ' · sync itself is handled by Syncthing (not shown here)'
        : ' · connect a folder in Settings to sync via Syncthing');
  }
  function syncLineHTML() {
    return '<p class="muted sync-line" id="home-sync">' + esc(syncStatusText()) + '</p>';
  }
  /* Partial redraw: only the sync line's text, only when it changed. */
  function updateSyncIndicator() {
    var n = $('#home-sync');
    if (!n) return;
    var t = syncStatusText();
    if (n.textContent !== t) n.textContent = t;
  }
  /* (14) Sync conflicts are parked in element History by the store
     with the label 'Parked local copy (sync conflict)'. Count those
     entries per project; the badge opens the element's History. */
  function conflictEntries(el) {
    return (el.history || []).filter(function (h) {
      return /sync conflict/i.test(h.label || '');
    });
  }
  function conflictElementsForProject(pid) {
    return allElements().filter(function (e) {
      return e.home === pid && conflictEntries(e).length;
    });
  }
  function conflictCountForProject(pid) {
    return conflictElementsForProject(pid).reduce(function (n, e) {
      return n + conflictEntries(e).length;
    }, 0);
  }
  function openConflictHistory(el) {
    openElement(el.id);
    ui.inspectorEid = el.id; ui.inspectorOpen = true;
    renderInspector();
    var hs = $('#ins-history');
    if (hs && hs.scrollIntoView) {
      setTimeout(function () { try { hs.scrollIntoView(); } catch (e) {} }, 30);
    }
  }
  function showProjectConflicts(pid) {
    var els = conflictElementsForProject(pid);
    if (!els.length) return;
    if (els.length === 1) { openConflictHistory(els[0]); return; }
    var m = openModal('Sync conflicts',
      '<p class="muted">These elements have a parked local copy in History ' +
      'from a sync conflict. Open one to review or restore it.</p><div id="cf-list"></div>',
      [{ label: 'Close' }], { sheet: true });
    var box = $('#cf-list', m);
    els.forEach(function (el) {
      box.appendChild(elementListItem(el, {
        onClick: function () { closeModal(); openConflictHistory(el); }
      }));
    });
  }
  /* (15) Pinned projects: project.pinned, stored in project.json so
     it round-trips through the synced folder to every device. */
  function isPinned(pid) {
    var pr = ws().projects[pid];
    return !!(pr && pr.pinned);
  }
  function togglePin(pid) {
    var pr = ws().projects[pid];
    if (!pr) return;
    pr.pinned = !pr.pinned;
    MPStore.touch();
    haptic('click');
    if (ui.mainView.kind === 'home') renderMain();
    if (ui.panel === 'projects') renderPanel();
    var pv = $('#pv-pin');
    if (pv && ui.mainView.kind === 'project' && ui.mainView.id === pid) {
      pv.textContent = pr.pinned ? '📌 Pinned' : '📌 Pin';
      pv.classList.toggle('toggle-on', !!pr.pinned);
      pv.setAttribute('aria-pressed', pr.pinned ? 'true' : 'false');
    }
  }
  /* Pinned first, stable within each group (caller supplies order). */
  function pinnedFirst(pids) {
    var pin = [], rest = [];
    pids.forEach(function (pid) { (isPinned(pid) ? pin : rest).push(pid); });
    return pin.concat(rest);
  }
  function projectTile(pid, meta) {
    var pr = ws().projects[pid];
    var d = document.createElement('div');
    d.className = 'list-item card' + (pid === selectedProjectPid() ? ' selected' : '');
    d.setAttribute('data-pid', pid);
    var conflicts = conflictCountForProject(pid);
    d.innerHTML = '<span class="type-ic">🗂</span><span class="grow"><span class="t">' +
      esc(pr.name) + '</span><br><span class="meta">' + meta + '</span></span>' +
      (conflicts
        ? '<button class="small conflict-badge" data-conflict="' + pid +
          '" title="Sync conflicts parked in History — tap to review" ' +
          'aria-label="' + conflicts + ' sync conflict' + (conflicts === 1 ? '' : 's') +
          ' in ' + esc(pr.name) + '">⚠ ' + conflicts + '</button>'
        : '') +
      '<button class="small dup-btn" data-dup="' + pid +
      '" title="Duplicate project" aria-label="Duplicate ' + esc(pr.name) + '">⧉</button>' +
      '<button class="small pin-btn' + (pr.pinned ? ' toggle-on' : '') +
      '" data-pin="' + pid + '" aria-pressed="' + (pr.pinned ? 'true' : 'false') +
      '" title="' + (pr.pinned ? 'Unpin project' : 'Pin project to the top') +
      '" aria-label="' + (pr.pinned ? 'Unpin ' : 'Pin ') + esc(pr.name) + '">📌</button>';
    d.addEventListener('click', function (e) {
      if (e.target.closest('[data-pin]') || e.target.closest('[data-conflict]') ||
          e.target.closest('[data-dup]')) return;
      showProject(pid);
    });
    $('[data-pin]', d).addEventListener('click', function (e) {
      e.stopPropagation(); togglePin(pid);
    });
    $('[data-dup]', d).addEventListener('click', function (e) {
      e.stopPropagation(); duplicateProject(pid);
    });
    var cb = $('[data-conflict]', d);
    if (cb) cb.addEventListener('click', function (e) {
      e.stopPropagation(); showProjectConflicts(pid);
    });
    return d;
  }
  /* Project list with a Pinned section on top when any pin exists. */
  function renderProjectListInto(box, pids, metaFn) {
    box.innerHTML = '';
    if (!pids.length) { box.innerHTML = '<span class="muted">No projects yet.</span>'; return; }
    var pinned = pids.filter(isPinned), rest = pids.filter(function (p) { return !isPinned(p); });
    var sub = function (text) {
      var h = document.createElement('div');
      h.className = 'proj-subhead muted'; h.textContent = text;
      box.appendChild(h);
    };
    if (pinned.length) {
      sub('📌 Pinned');
      pinned.forEach(function (pid) { box.appendChild(projectTile(pid, metaFn(pid))); });
      if (rest.length) sub('Projects');
    }
    rest.forEach(function (pid) { box.appendChild(projectTile(pid, metaFn(pid))); });
  }
  /* (18) Sketch paper colour. Auto follows the theme (Dark Pro gets
     dark paper, no longer cream); the setting overrides with a fixed
     swatch. E Ink paper is always white, whatever is chosen — the
     panel is monochrome and the grid/ink contrast is tuned for it.
     Export/print render the same paper the canvas shows (WYSIWYG):
     a dark-paper sketch with light ink would vanish on forced white,
     so printing dark paper is the user's call via this setting. */
  var PAPER_SWATCHES = { light: '#ffffff', dark: '#23272f', cream: '#f4f2ec' };
  var PAPER_AUTO = { dark: '#23272f', light: '#ffffff', pastel: '#fffafc', eink: '#ffffff' };
  function paperColorFor(theme, setting) {
    if (theme === 'eink') return '#ffffff';
    if (setting && PAPER_SWATCHES[setting]) return PAPER_SWATCHES[setting];
    return PAPER_AUTO[theme] || '#ffffff';
  }
  function resolvedPaperColor() {
    return paperColorFor(effectiveTheme(), ws().settings.paperColor || 'auto');
  }
  /* (20) Trash auto-empty (opt-in, off by default): on launch,
     throttled to once a day, permanently delete Trash entries older
     than 30 days. Enabling it is the owner's standing instruction, so
     it does not re-ask the parental PIN per launch. */
  var TRASH_AUTO_DAYS = 30;
  function trashEligible(nowMs) {
    var cut = (nowMs || Date.now()) - TRASH_AUTO_DAYS * 86400000;
    return ws().trash.filter(function (entry) {
      var t = Date.parse(entry.at || '');
      return isFinite(t) && t < cut;
    });
  }
  function trashNextExpiry() {
    var times = ws().trash.map(function (e) { return Date.parse(e.at || ''); })
      .filter(isFinite).sort(function (a, b) { return a - b; });
    if (!times.length) return null;
    return new Date(times[0] + TRASH_AUTO_DAYS * 86400000);
  }
  function runTrashAutoEmpty(force) {
    if (ws().settings.trashAutoEmpty30 !== true) return 0;
    var now = Date.now();
    if (!force) {
      try {
        var last = parseInt(localStorage.getItem('makerplace.trashAutoLast') || '0', 10);
        if (last && now - last < 86400000) return 0;
        localStorage.setItem('makerplace.trashAutoLast', String(now));
      } catch (e) { /* storage unavailable: still run, launch is the throttle */ }
    }
    var eligible = trashEligible(now);
    if (!eligible.length) return 0;
    ws().trash = ws().trash.filter(function (e) { return eligible.indexOf(e) < 0; });
    MPStore.touch();
    return eligible.length;
  }
  /* (21) Phone update check. The shell (phone class only) asks the
     GitHub Releases API for asherao/Maker-Place — network goes to
     api.github.com and nowhere else — and compares the release tag
     semver against the shell's APP_VERSION (reported through
     deviceInfo().version). Reading Releases can only find versions
     the owner designated as releases. Nothing downloads or installs
     silently: Update now opens the release page in the browser.
     Per-device state (disable / skipped version / last check) lives
     in localStorage, like the theme override — it is a property of
     this phone, not of the synced workspace. */
  var UPDATE_REPO = 'asherao/Maker-Place';
  var UPDATE_API = 'https://api.github.com/repos/' + UPDATE_REPO + '/releases/latest';
  var UPDATE_PAGE = 'https://github.com/' + UPDATE_REPO + '/releases';
  function parseSemver(v) {
    var m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v || '').trim());
    return m ? [parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10)] : null;
  }
  function semverNewer(candidate, current) {
    var a = parseSemver(candidate), b = parseSemver(current);
    if (!a || !b) return false;
    for (var i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    return false;
  }
  function shellVersion() {
    var info = mpDeviceInfo();
    return (info && info.version) || null;
  }
  function updatePref(key) {
    try { return localStorage.getItem('makerplace.' + key); } catch (e) { return null; }
  }
  function setUpdatePref(key, val) {
    try {
      if (val == null) localStorage.removeItem('makerplace.' + key);
      else localStorage.setItem('makerplace.' + key, String(val));
    } catch (e) {}
  }
  function openReleasePage(url) {
    if (extLinksBlocked()) {
      toast('External links are disabled in Privacy settings.');
      return;
    }
    var target = (typeof url === 'string' &&
      url.indexOf('https://github.com/' + UPDATE_REPO + '/') === 0) ? url : UPDATE_PAGE;
    var b = mpBridge();
    if (b && typeof b.openExternal === 'function') {
      try { b.openExternal(target); return; } catch (e) {}
    }
    window.open(target, '_blank', 'noopener');
  }
  function promptPhoneUpdate(version, url) {
    openModal('Update available',
      '<p>Maker Place <strong>' + esc(version) + '</strong> is available ' +
      '(this phone has ' + esc(shellVersion() || '?') + ').</p>' +
      '<p class="muted">Update now opens the release page in your browser; ' +
      'nothing is downloaded or installed automatically.</p>',
      [
        { label: 'Skip this version', onClick: function () {
            setUpdatePref('updateSkippedVersion', version);
          } },
        { label: 'Later' },
        { label: 'Update now', cls: 'primary', onClick: function () {
            openReleasePage(url);
          } }
      ], { sheet: true });
  }
  /* manual=true (Settings button): bypasses the daily throttle and
     the skipped-version silence, and reports up-to-date / failure.
     Automatic launch checks are silent on failure, no release, a
     skipped version, or when disabled. */
  function checkPhoneUpdate(manual) {
    if (!mpBridge() || deviceClass() !== 'phone') return Promise.resolve('not-phone');
    if (!manual && updatePref('updateCheckDisabled') === '1') {
      return Promise.resolve('disabled');
    }
    var now = Date.now();
    if (!manual) {
      var last = parseInt(updatePref('updateLastCheck') || '0', 10);
      if (last && now - last < 86400000) return Promise.resolve('throttled');
    }
    setUpdatePref('updateLastCheck', now);
    var current = shellVersion();
    if (!current || typeof fetch !== 'function') {
      if (manual) toast('Update check unavailable in this shell.');
      return Promise.resolve('unavailable');
    }
    var fail = function () {
      if (manual) toast('Update check failed — try again later.');
      return 'error';
    };
    return fetch(UPDATE_API, { headers: { 'Accept': 'application/vnd.github+json' } })
      .then(function (res) {
        if (!res || !res.ok) return fail();
        return res.json();
      })
      .then(function (rel) {
        if (rel === 'error') return rel;
        var version = rel && rel.tag_name ? String(rel.tag_name).replace(/^v/, '') : null;
        if (!version || !parseSemver(version)) {
          if (manual) toast('No release found.');
          return 'no-release';
        }
        // Stage D refinement: only prompt when the release actually
        // carries an installable .apk asset — a web/desktop-only
        // release must never nag the phone.
        var hasApk = Array.isArray(rel.assets) && rel.assets.some(function (a) {
          return a && /\.apk$/i.test(a.name || '');
        });
        if (!hasApk) {
          if (manual) toast('Latest release has no APK download.');
          return 'no-apk';
        }
        if (!semverNewer(version, current)) {
          if (manual) toast('Maker Place is up to date (' + current + ').');
          return 'up-to-date';
        }
        if (!manual && updatePref('updateSkippedVersion') === version) return 'skipped';
        promptPhoneUpdate(version, rel.html_url);
        return 'prompted';
      })
      .catch(fail);
  }

  function base64ToFile(name, mime, base64) {
    var bin = atob(base64 || '');
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    var type = mime || 'image/jpeg';
    var fname = name || ('photo-' + Date.now() + '.jpg');
    try { return new File([bytes], fname, { type: type }); }
    catch (e) {
      var blob = new Blob([bytes], { type: type });
      blob.name = fname;
      return blob;
    }
  }
  function blobToBase64(blob) {
    return new Promise(function (res, rej) {
      var fr = new FileReader();
      fr.onload = function () {
        var s = String(fr.result || '');
        res(s.slice(s.indexOf(',') + 1));
      };
      fr.onerror = function () { rej(fr.error || new Error('read failed')); };
      fr.readAsDataURL(blob);
    });
  }
  /* Photo capture/pick. Bridge: Camera/Gallery chooser sheet, result
     via onPhotoPicked. Web/no-bridge-method: plain file input. The
     callback receives a File; cancellation calls back with null. */
  var pendingPhotoCb = null;
  function pickPhotoFile(cb) {
    var b = mpBridge();
    if (b && (typeof b.pickPhoto === 'function' || typeof b.takePhoto === 'function')) {
      var actions = [{ label: 'Cancel', onClick: function () { cb(null); } }];
      if (typeof b.takePhoto === 'function') actions.push({ label: 'Camera', cls: 'primary',
        onClick: function () { pendingPhotoCb = cb; try { b.takePhoto(); } catch (e) { pendingPhotoCb = null; toast('Camera unavailable.'); cb(null); } } });
      if (typeof b.pickPhoto === 'function') actions.push({ label: 'Gallery',
        onClick: function () { pendingPhotoCb = cb; try { b.pickPhoto(); } catch (e) { pendingPhotoCb = null; toast('Gallery unavailable.'); cb(null); } } });
      openModal('Add photo', '<p class="muted">Take a new photo, or pick one from the gallery.</p>',
        actions, { sheet: true });
      return;
    }
    var inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/*'; inp.className = 'hidden';
    document.body.appendChild(inp);
    inp.addEventListener('change', function () {
      var f = inp.files && inp.files[0];
      inp.remove();
      cb(f || null);
    });
    inp.click();
  }
  function createPhotoAsset(home) {
    if (uploadBlocked()) { toast('File upload is disabled in Privacy settings.'); return; }
    pickPhotoFile(function (file) {
      if (!file) return;
      var el = createElement('asset', home);
      el.title = String(file.name || 'Photo').replace(/\.[^.]+$/, '') || 'Photo';
      attachFile(el, file).then(function () {
        haptic('confirm');
        openElement(el.id); minimisePanes(); renderPanel();
      });
    });
  }
  function quickCapture(type) {
    haptic('click');
    if (type === 'photo') { createPhotoAsset('idea'); return; }
    if (type === 'voice') { startVoiceCapture('idea'); return; }
    if (type === 'printlog') { openPrintLogForm(); return; }
    var el = createElement(type, 'idea');
    openElement(el.id); minimisePanes();
  }
  function captureOptions() {
    // Voice is hidden where recording cannot work (BOOX / no mic
    // path); print log is a form, not an element type.
    var opts = [['note', '☰', 'Note'], ['photo', '📷', 'Photo'],
      ['sketch', '✎', 'Sketch'], ['checklist', '☑', 'Checklist']];
    if (voiceRecordAvailable()) opts.push(['voice', '🎙', 'Voice']);
    opts.push(['printlog', '🖨', 'Print log']);
    return opts;
  }
  function openCaptureSheet() {
    var m = openModal('Capture',
      '<div class="capture-grid">' +
      captureOptions().map(function (o) {
        return '<button class="capture-btn" data-cap="' + o[0] + '">' +
          '<span class="capture-ic">' + o[1] + '</span>' + o[2] + '</button>';
      }).join('') + '</div>',
      [{ label: 'Cancel' }], { sheet: true });
    $$('[data-cap]', m).forEach(function (btn) {
      btn.addEventListener('click', function () {
        closeModal();
        quickCapture(btn.getAttribute('data-cap'));
      });
    });
  }
  function updateCaptureFab() {
    var fab = $('#capture-fab');
    if (!fab) return;
    var show = phoneUI() && typeof ui !== 'undefined' && ui.mainView &&
      ui.mainView.kind !== 'element';
    fab.classList.toggle('hidden', !show);
  }
  /* Share-sheet + app-shortcut intake. Payloads are consumed after
     MPStore.init() completes; warm arrivals (onShareReady /
     onActionReady) queue until the workspace is ready and no modal
     (e.g. first-run welcome) is in the way. */
  var workspaceReady = false;
  var shareQueued = false, actionQueued = false, intakeBusy = false;
  function queueIntake() {
    if (!workspaceReady || intakeBusy) return;
    if ($('#modal-root') && $('#modal-root').innerHTML) return; // retry on closeModal
    if (shareQueued) { shareQueued = false; consumeShareNow(); }
    if (actionQueued) { actionQueued = false; consumeActionNow(); }
  }
  function consumeShareNow() {
    var b = mpBridge();
    if (!b || typeof b.consumeShare !== 'function') return;
    var payload = null;
    try {
      var raw = b.consumeShare();
      payload = raw ? JSON.parse(raw) : null;
    } catch (e) { payload = null; }
    if (payload) handleShare(payload);
  }
  function consumeActionNow() {
    var b = mpBridge();
    if (!b || typeof b.consumeAction !== 'function') return;
    var action = null;
    try { action = b.consumeAction(); } catch (e) { action = null; }
    if (action === 'quick-note') quickCapture('note');
    else if (action === 'quick-photo') createPhotoAsset('idea');
  }
  function handleShare(payload) {
    intakeBusy = true;
    var done = function (els) {
      intakeBusy = false;
      if (!els.length) return;
      haptic('confirm');
      var first = els[0];
      var label = els.length === 1 ? '"' + first.title + '"'
        : els.length + ' items (first: "' + first.title + '")';
      openModal('Shared to Maker Place',
        '<p>' + esc(label) + ' saved as ' + (els.length === 1 ? 'an idea' : 'ideas') + '.</p>',
        [
          { label: 'Keep as idea' },
          { label: 'Attach to project', onClick: function () { attachToProjectDlg(first); } },
          { label: 'Open', cls: 'primary', onClick: function () { openElement(first.id); minimisePanes(); } }
        ], { sheet: true });
      renderPanel();
      if (ui.mainView.kind === 'home') renderMain();
    };
    if (payload.kind === 'text') {
      var text = String(payload.text || '').trim();
      var subject = String(payload.subject || '').trim();
      if (!text && !subject) { intakeBusy = false; return; }
      var el;
      if (/^https?:\/\/\S+$/i.test(text)) {
        el = createElement('link', 'idea', { title: subject || text.slice(0, 60) });
        el.data.url = text;
        el.data.note = subject;
      } else {
        var firstLine = (text.split('\n')[0] || '').trim();
        el = createElement('note', 'idea',
          { title: (subject || firstLine).slice(0, 60) || 'Shared note' });
        el.data.text = text;
      }
      touchEl(el);
      done([el]);
      return;
    }
    if (payload.kind === 'booxnote' || payload.kind === 'booxnotes') {
      var noteItems = payload.kind === 'booxnotes'
        ? (payload.items || []) : [payload];
      var nchain = Promise.resolve(), nels = [];
      noteItems.forEach(function (it) {
        nchain = nchain.then(function () {
          var file;
          try {
            file = base64ToFile(it.name || 'note.note',
              'application/octet-stream', it.base64);
          } catch (e) { return null; }
          return importBooxNote(file, {}).then(function (els) {
            nels = nels.concat(els || []);
          });
        });
      });
      nchain.then(function () {
        intakeBusy = false;
        renderPanel();
        if (ui.mainView.kind === 'home') renderMain();
      });
      return;
    }
    var items = payload.kind === 'images' ? (payload.items || [])
      : payload.kind === 'image' ? [payload] : [];
    if (!items.length) { intakeBusy = false; return; }
    if (uploadBlocked()) {
      intakeBusy = false;
      toast('Shared image skipped — file upload is disabled in Privacy settings.');
      return;
    }
    var els = [], chain = Promise.resolve();
    items.forEach(function (it) {
      chain = chain.then(function () {
        var file;
        try { file = base64ToFile(it.name, it.mime, it.base64); }
        catch (e) { return null; }
        var el2 = createElement('asset', 'idea');
        el2.title = String(file.name || 'Shared photo').replace(/\.[^.]+$/, '') || 'Shared photo';
        els.push(el2);
        return attachFile(el2, file);
      });
    });
    chain.then(function () { done(els); }, function () { done(els); });
  }
  /* ================= BOOX .note import + Boox tag (web 1.9.0) =================
     A .note shared/picked from BOOX Notes becomes one sketch element
     per page with editable vector strokes (js/booxnote.js parses the
     zip+protobuf container). The original .note is kept as an asset
     on each page element; the Boox tag on the element offers the
     Storage-restore path back into BOOX Notes on the BOOX shell
     (device evidence Dec 12, 2026: Notes exports no .note handler --
     the only exported com.onyx* VIEW handler is kreader, the ebook
     reader -- so direct open is impossible on this firmware), and
     shows provenance elsewhere.
     Re-importing the same note offers update-in-place (element
     identity, home, tags and attachments preserved; strokes refresh
     from the new file; the old content is parked in History). */

  /* Pen type -> Maker Place rendering, verified against the owner's
     labelled battery notebook (Dec 12, 2026, page 1 rows + PDF):
       60 Calligraphy 1.00 -> square (flat nib)
       21 Brush Pen 0.25   -> brush (also his default writing pen)
        2 Ballpoint 0.40   -> pencil, constant width (no pressure)
       22 Pencil Texture   -> charcoal (textures 1+2 share the type)
       15 Marker 1.50      -> marker (NOT the highlighter tool)
        5 Pen 0.50         -> pencil
       61 Fountain 0.50    -> fountain
     Supersedes the v0.5.0 guesses (21 pencil / 15 highlight / 60+61
     brush), which the battery labels disproved. */
  var BOOX_PEN_MAP = {
    2:  { style: 'pencil',   pressure: false }, // Ballpoint
    5:  { style: 'pencil',   pressure: true },  // Pen
    15: { style: 'marker',   pressure: false }, // Marker
    21: { style: 'brush',    pressure: true },  // Brush Pen
    22: { style: 'charcoal', pressure: true },  // Pencil Texture
    60: { style: 'square',   pressure: true },  // Calligraphy
    61: { style: 'fountain', pressure: true }   // Fountain
  };
  /* ARGB (alpha in top byte) -> CSS colour, alpha preserved. */
  function booxColorCss(argb) {
    var a = ((argb >>> 24) & 0xff) / 255;
    if (a >= 0.999) return booxColorHex(argb);
    return 'rgba(' + ((argb >>> 16) & 0xff) + ',' +
      ((argb >>> 8) & 0xff) + ',' + (argb & 0xff) + ',' +
      (Math.round(a * 100) / 100) + ')';
  }
  function booxColorHex(argb) {
    var n = (argb >>> 0) & 0xffffff;
    return '#' + ('000000' + n.toString(16)).slice(-6);
  }
  function booxSourceOf(el) {
    return (el && el.data && el.data.booxSource) || null;
  }
  function booxAssetRel(el) {
    var src = booxSourceOf(el);
    if (!src || !src.assetFile) return null;
    if (el.home === 'idea') return 'ideas/assets/' + src.assetFile;
    return 'projects/' + el.home + '/assets/' + src.assetFile;
  }

  /* Boox Sketches folder (v0.5.8, owner direction): source .note
     files live in <sync folder>/Boox Sketches/<title>.note so they
     sync via Syncthing and are always manually openable in BOOX
     Storage (Storage tab -> sync folder -> Boox Sketches -> tap). */
  function booxNoteFileName(title) {
    var n = String(title || 'Boox note')
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
      .replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
    if (!n) n = 'Boox note';
    if (/\.note$/i.test(n)) n = n.slice(0, -5);
    return n.slice(0, 100) + '.note';
  }
  function booxDiag(msg) {
    var b = mpBridge();
    try {
      if (b && typeof b.noteBooxDiag === 'function') b.noteBooxDiag(msg);
    } catch (e) {}
  }
  /* Write bytes to Boox Sketches, overwriting the same note's file.
     A same-name file belonging to a different noteId is uniquified
     ("Title (2).note") after parsing the existing file's noteId. */
  function saveToBooxSketches(title, noteId, blob) {
    if (!MPStore.folderReady || !MPStore.folderReady()) {
      return Promise.reject(new Error('no storage folder'));
    }
    var base = booxNoteFileName(title);
    var stem = base.slice(0, -5);
    function tryName(name, n) {
      return MPStore.readFolderFile(['Boox Sketches', name]).then(function (existing) {
        if (!existing || !noteId || !window.MPBooxNote) return name;
        return existing.arrayBuffer().then(function (buf) {
          return window.MPBooxNote.parse(buf);
        }).then(function (parsed) {
          var ids = (parsed.notes || []).map(function (x) { return x.noteId; });
          if (ids.indexOf(noteId) >= 0) return name;
          return tryName(stem + ' (' + (n + 1) + ').note', n + 1);
        }).catch(function () { return name; });
      });
    }
    return tryName(base, 1).then(function (name) {
      return MPStore.writeFolderFile(['Boox Sketches', name], blob)
        .then(function () {
          booxDiag('save-boox-sketches:ok:Boox Sketches/' + name);
          return name;
        });
    }).catch(function (err) {
      booxDiag('save-boox-sketches:threw:' +
        String(err && err.message || err).slice(0, 120));
      throw err;
    });
  }
  function booxSketchesSteps(name) {
    var folder = S.folderName || 'your sync folder';
    return 'In Storage (BOOX):<br>' +
      '1. Tap the Storage tab.<br>' +
      '2. Go to ' + esc(folder) + ' → Boox Sketches.<br>' +
      '3. Tap ' + esc(name) + ' to restore it in Notes.<br>' +
      'Don’t use Files — it hands .note files to NeoReader. ' +
      'After editing, share the .note back to Maker Place to ' +
      'update this sketch.';
  }


  /* Boox Sketches index (v0.5.8 linkage): Boox Sketches/
     boox-sketches.json maps filename -> {noteId, elementIds,
     elementNames, home, projectId, projectName, idea, orphaned,
     updatedAt}. Synced with the folder. Additive/defensive:
     missing/corrupt index rebuilds from elements; entries whose
     element is gone are kept, marked orphaned — the .note file
     itself is NEVER auto-deleted (owner's manual-open copy). */
  function booxHomeLabel(el) {
    if (!el || el.home === 'idea') return 'Idea';
    var p = ws().projects[el.home];
    return 'Project: ' + (p ? p.name : el.home);
  }
  function syncBooxSketchesIndex() {
    if (!(MPStore.folderReady && MPStore.folderReady())) {
      return Promise.resolve(false);
    }
    return Promise.all([
      MPStore.readFolderFile(['Boox Sketches', 'boox-sketches.json']),
      MPStore.listFolderDir(['Boox Sketches'])
    ]).then(function (res) {
      var prev = {};
      if (res[0]) {
        return res[0].text().then(function (t) {
          try { prev = (JSON.parse(t) || {}).entries || {}; }
          catch (e) { prev = {}; }
          return { prev: prev, listing: res[1] || [] };
        }).catch(function () { return { prev: {}, listing: res[1] || [] }; });
      }
      return { prev: prev, listing: res[1] || [] };
    }).then(function (ctx) {
      var entries = {};
      allElements().forEach(function (el) {
        var src = booxSourceOf(el);
        if (!src || !src.sketchesPath) return;
        var name = src.sketchesPath.split('/').pop();
        var e = entries[name] || (entries[name] = {
          noteId: src.noteId || null, elementIds: [],
          elementNames: [], home: el.home,
          projectId: el.home === 'idea' ? null : el.home,
          projectName: el.home === 'idea' ? null
            : ((ws().projects[el.home] || {}).name || null),
          idea: el.home === 'idea', orphaned: false,
          updatedAt: MPStore.nowISO()
        });
        if (e.elementIds.indexOf(el.id) < 0) {
          e.elementIds.push(el.id);
          e.elementNames.push(el.title || src.title || '');
        }
      });
      var onDisk = {};
      ctx.listing.forEach(function (f) { onDisk[f.name] = true; });
      Object.keys(ctx.prev).forEach(function (name) {
        if (entries[name] || !onDisk[name]) return;
        var old = ctx.prev[name];
        old.orphaned = true;
        old.elementIds = [];
        old.updatedAt = MPStore.nowISO();
        entries[name] = old;
      });
      var blob = new Blob([JSON.stringify(
        { format: 1, entries: entries }, null, 2)],
        { type: 'application/json' });
      return MPStore.writeFolderFile(
        ['Boox Sketches', 'boox-sketches.json'], blob)
        .then(function () { return true; });
    }).catch(function () { return false; });
  }

  function booxTagHTML(el) {
    var src = booxSourceOf(el);
    if (!src) return '';
    var canOpen = deviceClass() === 'boox';
    return '<button class="small boox-tag" data-boox-tag="' + el.id + '" ' +
      'title="' + (canOpen
        ? 'Restore the source note in BOOX Notes via Storage'
        : 'Imported from BOOX Notes — tap for details') + '">' +
      'BOOX' + (src.pageCount > 1
        ? ' p.' + (src.pageIndex + 1) + '/' + src.pageCount : '') +
      '</button>';
  }
  /* Tag tap: BOOX shell goes straight to the Storage-restore sheet
     (Notes accepts no direct .note open on this firmware); elsewhere
     a provenance sheet with a download of the source file. */
  function openBooxSource(el) {
    var src = booxSourceOf(el);
    if (!src) return;
    var b = mpBridge();
    if (deviceClass() === 'boox' && b &&
        typeof b.copyBooxNoteToDownloads === 'function') {
      var rel = booxAssetRel(el);
      if (S.mode === 'folder' && rel) booxFallbackSheet(el, rel, null);
      else if (src.dataUrl) {
        booxFallbackSheet(el, rel,
          src.dataUrl.slice(src.dataUrl.indexOf(',') + 1));
      } else booxFallbackSheet(el, rel, null);
      return;
    }
    openModal('BOOX source note',
      '<p><strong>' + esc(src.title || 'Boox note') + '</strong>' +
      (src.pageCount > 1 ? ' · page ' + (src.pageIndex + 1) + ' of ' + src.pageCount : '') +
      '</p><p class="muted">Imported from BOOX Notes' +
      (src.device ? ' on ' + esc(src.device) : '') +
      (src.importedAt ? ' · ' + esc(fmtDate(src.importedAt)) : '') +
      '. The strokes here are editable; re-editing in BOOX Notes ' +
      'happens on the BOOX (tap the BOOX tag there), then share the ' +
      '.note back to update this sketch.</p>',
      [
        { label: 'Close' },
        { label: 'Download .note', onClick: function () {
            var shim = { home: el.home, data: { assetFile: src.assetFile, dataUrl: src.dataUrl || null } };
            MPStore.readAsset(shim).then(function (blob) {
              if (blob) downloadBlob(blob, src.fileName || 'note.note');
              else toast('The source .note is not stored on this device.');
            });
          } }
      ], { sheet: true });
  }
  /* Boox tag sheet (primary UX, not a failure): Notes does not
     accept .note files directly from other apps on this firmware
     (no exported Notes handler; only kreader). Documented BOOX
     path: copy the .note to Downloads, open it from Storage to
     restore in Notes, re-export/share back to update the sketch. */
  function booxFallbackSheet(el, rel, b64) {
    var src = booxSourceOf(el);
    var b = mpBridge();
    if (!src || !b || typeof b.copyBooxNoteToDownloads !== 'function') return;
    var hasFolder = !!(MPStore.folderReady && MPStore.folderReady());
    function openNotes() {
      var r = null;
      try {
        if (typeof b.openNotesApp === 'function') r = b.openNotesApp();
      } catch (e) { r = null; }
      toast(r && r.indexOf('notes-launch:') === 0
        ? 'Opening BOOX Notes…'
        : 'Could not open BOOX Notes from here.');
    }
    function openStorage() {
      var r = null;
      try {
        if (typeof b.openStorageApp === 'function') r = b.openStorageApp();
      } catch (e) { r = null; }
      if (!(r && r.indexOf('storage:') === 0)) {
        toast('Open Storage (BOOX), then Boox Sketches.');
      }
    }
    function sourceBlob() {
      if (b64) {
        var bin = atob(b64), bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return Promise.resolve(new Blob([bytes],
          { type: 'application/octet-stream' }));
      }
      var shim = { home: el.home, data: { assetFile: src.assetFile,
        dataUrl: src.dataUrl || null } };
      return MPStore.readAsset(shim);
    }
    function savedSheet(name) {
      openModal('Saved — restore in BOOX Notes',
        '<p>Saved to <strong>' + esc(S.folderName || 'sync folder') +
        '/Boox Sketches/' + esc(name) + '</strong>. It stays there ' +
        'and syncs with your folder.</p>' +
        '<p class="muted">' + booxSketchesSteps(name) + '</p>',
        [
          { label: 'Close' },
          { label: 'Open Notes app', onClick: openNotes },
          { label: 'Open Storage', cls: 'primary', onClick: openStorage }
        ], { sheet: true });
    }
    function copiedSheet(name) {
      openModal('Copied — restore in BOOX Notes',
        '<p>Copied to <strong>Download/MakerPlace/' + esc(name) +
        '</strong>.</p>' +
        '<p class="muted">In Storage (BOOX):<br>' +
        '1. Tap the Storage tab.<br>' +
        '2. Go to Download → MakerPlace.<br>' +
        '3. Tap ' + esc(name) + ' to restore it in Notes.<br>' +
        'Don’t use Files — it hands .note files to NeoReader. ' +
        'After editing, share the .note back to Maker Place to ' +
        'update this sketch.</p>',
        [
          { label: 'Close' },
          { label: 'Open Notes app', onClick: openNotes },
          { label: 'Open Storage', cls: 'primary', onClick: openStorage }
        ], { sheet: true });
    }
    function doDownloadsCopy() {
      var doCopy = function (data) {
        var r = null;
        try { r = b.copyBooxNoteToDownloads(rel || '', data || '',
          src.fileName || 'note.note'); } catch (e) { r = null; }
        if (r && r.indexOf('downloads:') === 0) {
          copiedSheet(r.slice('downloads:'.length));
        } else {
          toast('Copy failed: ' + (r || 'unknown'));
        }
      };
      if (b64) doCopy(b64);
      else if (S.mode === 'folder' && rel) doCopy(null);
      else sourceBlob().then(function (blob) {
        if (!blob) { toast('The source .note is not stored on this device.'); return; }
        blobToBase64(blob).then(doCopy);
      });
    }
    var buttons = [{ label: 'Cancel' },
      { label: 'Open Notes app', onClick: openNotes }];
    if (hasFolder) {
      buttons.push({ label: 'Save to Boox Sketches', cls: 'primary',
        onClick: function () {
          sourceBlob().then(function (blob) {
            if (!blob) throw new Error('source .note not stored');
            return saveToBooxSketches(src.title, src.noteId, blob);
          }).then(function (name) {
            src.sketchesPath = 'Boox Sketches/' + name;
            touchEl(el);
            syncBooxSketchesIndex();
            savedSheet(name);
          }).catch(function (err) {
            toast('Save failed: ' + (err && err.message || err) +
              ' — copying to Downloads instead.');
            doDownloadsCopy();
          });
          return false;
        } });
    } else {
      buttons.push({ label: 'Copy .note to Downloads', cls: 'primary',
        onClick: doDownloadsCopy });
    }
    openModal('Open in BOOX Notes',
      '<p>Linked to <strong>' + esc(el.title || src.title || 'sketch') +
      '</strong> · ' + esc(booxHomeLabel(el)) +
      (src.sketchesPath
        ? '<br><span class="muted">' + esc(src.sketchesPath) + '</span>'
        : '') + '</p>' +
      '<p class="muted">BOOX Notes does not accept .note files ' +
      'directly from other apps on this firmware. ' +
      (hasFolder
        ? 'Save “' + esc(src.title || 'the note') + '” into ' +
          '<strong>Boox Sketches</strong> in your sync folder, then ' +
          'open it in Storage (BOOX) to restore it in Notes. The ' +
          'file stays there, synced and always openable. '
        : 'Copy “' + esc(src.title || 'the note') + '” to Downloads, ' +
          'then open it in Storage (BOOX) at Download/MakerPlace to ' +
          'restore it in Notes. (Set a storage folder in Settings ' +
          'to keep notes in a synced Boox Sketches folder instead.) ') +
      'Don’t use Files — it hands .note files to NeoReader. ' +
      'Re-export and share it back here to update this sketch.</p>',
      buttons, { sheet: true });
  }
  function bindBooxTags(root) {
    $$('[data-boox-tag]', root).forEach(function (btn) {
      if (btn.getAttribute('data-bound')) return;
      btn.setAttribute('data-bound', '1');
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        var el = getEl(btn.getAttribute('data-boox-tag'));
        if (el) openBooxSource(el);
      });
    });
  }

  /* Convert one parsed page into sketch data. Page coordinates are
     device units; the page is fitted into the 960x660 sheet with a
     margin, strokes scaled with it.
     Width (calibrated web 1.10.0, battery test): stored width is
     exact — size setting x 11.811 device units (0.25->2.95,
     0.50->5.91, 1.50->17.72) — so world width = storedWidth x scale,
     no fudge factor; width ratios match the BOOX PDF exactly
     (marker:pen = 3:1). One compensation: the marker ink-style hint
     multiplies width ~1.95x at render, so imported marker width is
     divided by 1.95 to land at true size. Pressure factor =
     0.5 + p/maxPressure, constant for ballpoint and marker. */
  function booxPageToSketchData(note, page, report) {
    var W = 960, H = 660, MARGIN = 20;
    var scale = Math.min((W - MARGIN * 2) / page.width,
      (H - MARGIN * 2) / page.height);
    var ox = (W - page.width * scale) / 2;
    var oy = (H - page.height * scale) / 2;
    var X = function (x) { return Math.round((ox + x * scale) * 10) / 10; };
    var Y = function (y) { return Math.round((oy + y * scale) * 10) / 10; };
    var W2 = function (stored) {
      return Math.round(Math.max(0.4, (stored || 3) * scale) * 100) / 100;
    };
    var data = newElementData('sketch');
    data.template = page.templateSvg ? 'blank'
      : (/dot/i.test(page.backgroundTitle || '') ? 'dots'
        : /grid|graph/i.test(page.backgroundTitle || '') ? 'grid' : 'blank');
    data.booxPage = { width: page.width, height: page.height,
      scale: scale, ox: ox, oy: oy };
    var layers = [];
    var layerByBooxId = {};
    (page.layers || [{ id: 0 }]).forEach(function (l, i) {
      var lay = {
        id: MPStore.uid('lay'),
        name: 'Layer ' + (i + 1),
        visible: l.show !== false,
        locked: !!l.lock,
        items: []
      };
      layers.push(lay);
      layerByBooxId[l.id] = lay;
    });
    if (!layers.length) {
      layers.push({ id: MPStore.uid('lay'), name: 'Layer 1',
        visible: true, locked: false, items: [] });
    }
    var fallbackLayer = layers[layers.length - 1];
    function layerFor(id) { return layerByBooxId[id] || fallbackLayer; }

    if (page.templateSvg) {
      var bgLayer = { id: MPStore.uid('lay'), name: 'Boox template',
        visible: true, locked: true, items: [{
          kind: 'image', x: X(0), y: Y(0),
          w: Math.round(page.width * scale), h: Math.round(page.height * scale),
          assetFile: null,
          dataUrl: 'data:image/svg+xml;charset=utf-8,' +
            encodeURIComponent(page.templateSvg)
        }] };
      layers.unshift(bgLayer);
      report.template = true;
    }

    page.shapes.forEach(function (sh) {
      var lay = layerFor(sh.layerId);
      // Text boxes (pen 6/16): plain text or stripped rich text.
      if (sh.penType === 6 || sh.penType === 16 || (!sh.points && (sh.text || sh.richText))) {
        var text = String(sh.text || '').replace(/\s+$/, '') ||
          String(sh.richText || '').replace(/<[^>]*>/g, ' ').trim();
        if (text && sh.bbox) {
          lay.items.push({
            kind: 'text', text: text,
            x: X(sh.bbox.left || 0), y: Y(sh.bbox.top || 0),
            size: Math.max(10, Math.round(((sh.bbox.bottom || 0) - (sh.bbox.top || 0)) * scale * 0.8)),
            color: booxColorHex(sh.colorARGB), rot: 0
          });
          report.texts++;
        } else report.skipped++;
        return;
      }
      // Inserted image (pen 19): bytes in resource/data/, bbox place.
      if (sh.penType === 19) {
        var res = sh.resourceName && note.resources &&
          note.resources[sh.resourceName];
        if (res && sh.bbox) {
          var bin = '';
          for (var bi = 0; bi < res.bytes.length; bi += 32768) {
            bin += String.fromCharCode.apply(null,
              res.bytes.subarray(bi, bi + 32768));
          }
          lay.items.push({
            kind: 'image',
            x: X(sh.bbox.left || 0), y: Y(sh.bbox.top || 0),
            w: Math.round(((sh.bbox.right || 0) - (sh.bbox.left || 0)) * scale),
            h: Math.round(((sh.bbox.bottom || 0) - (sh.bbox.top || 0)) * scale),
            assetFile: null, booxImageName: sh.resourceName,
            dataUrl: 'data:' + res.mime + ';base64,' + btoa(bin)
          });
          report.images++;
        } else report.skipped++;
        return;
      }
      // Fill (pen 37): closed outline points + fill colour. Imports
      // as a stroke item carrying `fill`; drawItem fills the path.
      if (sh.penType === 37 && sh.points && sh.points.length > 2) {
        lay.items.push({
          kind: 'stroke', tool: 'pen',
          color: booxColorHex(sh.colorARGB),
          fill: booxColorCss(sh.fillARGB != null ? sh.fillARGB : sh.colorARGB),
          width: W2(sh.width), smooth: 0, inkStyle: 'pencil',
          points: sh.points.map(function (p) { return [X(p.x), Y(p.y), 1]; })
        });
        report.fills++;
        return;
      }
      // Geometric shapes (pen 40): outline points are page coords;
      // GeoJSON geometry is relative, but carries fill colour, dash
      // (lineStyle) and arrow kinds. Compound/3D shapes import as
      // their outline polyline (degradation noted in report).
      if (sh.penType === 40) {
        if (!sh.points || sh.points.length < 2) { report.skipped++; return; }
        var feats = (sh.geojson && sh.geojson.features) || [];
        var fillCss = null, arrowStart = false, arrowEnd = false;
        feats.forEach(function (f) {
          if (!f) return;
          var fc = f.displayFillColor;
          if (fc && ((fc >>> 24) & 0xff)) fillCss = booxColorCss(fc >>> 0);
          var gt = f.geometry && f.geometry.type;
          if (gt === 'DirectionLine') arrowEnd = true;
          if (gt === 'BidirectionalLine') { arrowStart = true; arrowEnd = true; }
          if (f.drawStartArrow) arrowStart = true;
          if (f.drawEndArrow) arrowEnd = true;
        });
        if (!fillCss && sh.fillARGB && ((sh.fillARGB >>> 24) & 0xff)) {
          fillCss = booxColorCss(sh.fillARGB);
        }
        var dash = null;
        var ls = sh.lineStyle && sh.lineStyle.lineStyle;
        if (ls && ls.type === 1 && ls.dashLineIntervals &&
            ls.dashLineIntervals.length >= 2) {
          dash = [Math.max(1, ls.dashLineIntervals[0] * scale * 2),
                  Math.max(1, ls.dashLineIntervals[1] * scale * 2)];
        }
        var gpts = sh.points.map(function (p) { return [X(p.x), Y(p.y), 1]; });
        if (fillCss && gpts.length > 2) gpts.push(gpts[0].slice());
        var gitem = {
          kind: 'stroke', tool: 'pen', color: booxColorHex(sh.colorARGB),
          width: W2(sh.width), smooth: 0, inkStyle: 'pencil',
          points: gpts
        };
        if (fillCss) gitem.fill = fillCss;
        if (dash) gitem.dash = dash;
        lay.items.push(gitem);
        // Arrowheads as short strokes at the outline ends.
        var head = function (tip, from) {
          var ang = Math.atan2(tip[1] - from[1], tip[0] - from[0]);
          var L = Math.max(8, gitem.width * 3);
          [2.6, -2.6].forEach(function (off) {
            lay.items.push({
              kind: 'stroke', tool: 'pen', color: gitem.color,
              width: gitem.width, smooth: 0, inkStyle: 'pencil',
              points: [[tip[0], tip[1], 1],
                [Math.round((tip[0] + L * Math.cos(ang + off)) * 10) / 10,
                 Math.round((tip[1] + L * Math.sin(ang + off)) * 10) / 10, 1]]
            });
          });
        };
        if (arrowEnd) head(gpts[gpts.length - 1], gpts[gpts.length - 2]);
        if (arrowStart) head(gpts[0], gpts[1]);
        report.shapes++;
        return;
      }
      if (!sh.points || !sh.points.length) { report.skipped++; return; }
      var map = BOOX_PEN_MAP[sh.penType];
      if (!map) {
        map = { style: 'pencil', pressure: true };
        report.unknownPens[sh.penType] = (report.unknownPens[sh.penType] || 0) + 1;
      }
      var maxP = (sh.penConfig && sh.penConfig.maxPressure) || 4095;
      var pts = sh.points.map(function (p) {
        var f = map.pressure
          ? Math.max(0.5, Math.min(1.5, 0.5 + (p.pressure / maxP)))
          : 1;
        return [X(p.x), Y(p.y), Math.round(f * 1000) / 1000];
      });
      // Drop consecutive duplicates the rounding created.
      pts = pts.filter(function (p, i) {
        return i === 0 || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1];
      });
      if (!pts.length) { report.skipped++; return; }
      var width = W2(sh.width);
      // Marker hint renders ~1.95x width; compensate to true size.
      if (map.style === 'marker') {
        width = Math.round(Math.max(0.4, width / 1.95) * 100) / 100;
      }
      lay.items.push({
        kind: 'stroke',
        tool: 'pen',
        color: booxColorHex(sh.colorARGB),
        width: width,
        smooth: (sh.penConfig && sh.penConfig.smoothLevel > 0) ? 3 : 0,
        inkStyle: map.style,
        points: pts
      });
      report.strokes++;
      report.points += pts.length;
    });

    data.layers = layers;
    var firstVisible = layers.filter(function (l) { return !l.locked; })[0] || layers[0];
    data.activeLayerId = firstVisible.id;
    return data;
  }

  /* Store the source .note bytes on an element: folder mode as an
     asset file beside the element (syncs via Syncthing, rides zip
     backup/export via elementAssetFiles), browser mode as a data URL
     with a size cap. */
  function storeBooxSource(el, note, page, file, bytes) {
    var src = {
      noteId: note.noteId, title: note.title,
      pageIndex: page.index, pageCount: note.pages.length,
      device: note.device || null,
      fileName: file.name || (note.title + '.note'),
      importedAt: MPStore.nowISO(),
      assetFile: null, dataUrl: null
    };
    el.data.booxSource = src;
    var blob = new Blob([bytes], { type: 'application/octet-stream' });
    if (S.mode === 'folder') {
      src.assetFile = el.id + '-boox-' +
        String(src.fileName).replace(/[^A-Za-z0-9._-]+/g, '_');
      var shim = { home: el.home, data: { assetFile: src.assetFile } };
      return MPStore.saveAsset(shim, blob).then(function () { return src; })
        .catch(function () { src.assetFile = null; return src; });
    }
    if (bytes.byteLength <= 2 * 1024 * 1024) {
      return blobToBase64(blob).then(function (b64) {
        src.dataUrl = 'data:application/octet-stream;base64,' + b64;
        return src;
      }).catch(function () { return src; });
    }
    return Promise.resolve(src);
  }

  /* Import a .note File/Blob. opts: { home } default 'idea'.
     Resolves to the created/updated elements (possibly empty). */
  function importBooxNote(file, opts) {
    opts = opts || {};
    if (uploadBlocked()) {
      toast('File upload is disabled in Privacy settings.');
      return Promise.resolve([]);
    }
    if (!window.MPBooxNote) {
      toast('Boox note parser unavailable in this build.');
      return Promise.resolve([]);
    }
    var readBytes = file.arrayBuffer ? file.arrayBuffer()
      : new Promise(function (res, rej) {
          var fr = new FileReader();
          fr.onload = function () { res(fr.result); };
          fr.onerror = rej;
          fr.readAsArrayBuffer(file);
        });
    return readBytes.then(function (buf) {
      return window.MPBooxNote.parse(buf).then(function (parsed) {
        return { buf: buf, parsed: parsed };
      });
    }).then(function (res) {
      var parsed = res.parsed, buf = res.buf;
      // Existing elements from the same note(s)?
      var existing = [];
      parsed.notes.forEach(function (note) {
        allElements().forEach(function (el) {
          var s = booxSourceOf(el);
          if (s && s.noteId === note.noteId) existing.push(el);
        });
      });
      var doImport = function (updateExisting) {
        var report = { strokes: 0, points: 0, texts: 0, shapes: 0,
          fills: 0, images: 0,
          skipped: 0, unknownPens: {}, template: false, pages: 0,
          updated: 0, created: 0 };
        var els = [];
        var chain = Promise.resolve();
        parsed.notes.forEach(function (note) {
          note.pages.forEach(function (page) {
            chain = chain.then(function () {
              report.pages++;
              var data = booxPageToSketchData(note, page, report);
              var el = null;
              if (updateExisting) {
                el = existing.filter(function (e) {
                  var s = booxSourceOf(e);
                  return s && s.noteId === note.noteId &&
                    s.pageIndex === page.index;
                })[0] || null;
              }
              if (el) {
                // Park the current content explicitly: parkHistory's
                // baseline semantics would skip an unedited element
                // and park the at-open snapshot of an edited one.
                el.history = el.history || [];
                el.history.push({
                  at: MPStore.nowISO(), label: 'Before Boox note update',
                  data: JSON.parse(JSON.stringify(el.data))
                });
                if (typeof snapshotBaseline === 'function') snapshotBaseline(el);
                el.data = data;
                report.updated++;
              } else {
                el = createElement('sketch', opts.home || 'idea', {
                  title: note.title + (note.pages.length > 1
                    ? ' — page ' + (page.index + 1) : '')
                });
                el.data = data;
                if (!el.tags.includes('boox')) el.tags.push('boox');
                report.created++;
              }
              els.push(el);
              return storeBooxSource(el, note, page, file, buf)
                .then(function () {
                  // Folder mode: inserted images become synced asset
                  // files instead of inline data URLs.
                  if (S.mode !== 'folder') return null;
                  var jobs = [];
                  (el.data.layers || []).forEach(function (lay) {
                    (lay.items || []).forEach(function (it) {
                      if (it.kind !== 'image' || !it.booxImageName ||
                          !it.dataUrl) return;
                      var name = el.id + '-booximg-' +
                        String(it.booxImageName)
                          .replace(/[^A-Za-z0-9._-]+/g, '_');
                      var b64 = it.dataUrl.slice(it.dataUrl.indexOf(',') + 1);
                      var binStr = atob(b64);
                      var bytes = new Uint8Array(binStr.length);
                      for (var i2 = 0; i2 < binStr.length; i2++) {
                        bytes[i2] = binStr.charCodeAt(i2);
                      }
                      var mime = it.dataUrl.slice(5, it.dataUrl.indexOf(';'));
                      jobs.push(MPStore.saveAsset(
                        { home: el.home, data: { assetFile: name } },
                        new Blob([bytes], { type: mime })
                      ).then(function () {
                        it.assetFile = name; it.dataUrl = null;
                        delete it.booxImageName;
                      }).catch(function () { /* keep dataUrl */ }));
                    });
                  });
                  return Promise.all(jobs);
                })
                .then(function () { touchEl(el); });
            });
          });
        });
        return chain.then(function () {
          /* Auto-save source into Boox Sketches (v0.5.8) so the
             .note is always manually openable via BOOX Storage.
             Failure never fails the import. */
          if (!(MPStore.folderReady && MPStore.folderReady())) return null;
          var jobs = parsed.notes.map(function (note) {
            return saveToBooxSketches(note.title, note.noteId,
              new Blob([buf], { type: 'application/octet-stream' }))
              .then(function (name) {
                (report.booxSketches = report.booxSketches || []).push(name);
                els.forEach(function (e2) {
                  var s2 = booxSourceOf(e2);
                  if (s2 && s2.noteId === note.noteId) {
                    s2.sketchesPath = 'Boox Sketches/' + name;
                    touchEl(e2);
                  }
                });
              }).catch(function () {
                report.booxSketchesFailed = true;
              });
          });
          return Promise.all(jobs).then(function () {
            return syncBooxSketchesIndex();
          });
        }).then(function () {
          MPStore.touch();
          var notes = [];
          if (report.skipped) notes.push(report.skipped + ' item(s) could not be converted');
          var unk = Object.keys(report.unknownPens);
          if (unk.length) notes.push('unknown pen type(s) ' + unk.join(', ') + ' drawn as pencil');
          (parsed.warnings || []).forEach(function (w) { notes.push(w); });
          var summary = report.pages + ' page(s), ' + report.strokes +
            ' editable stroke(s)' +
            (report.texts ? ', ' + report.texts + ' text box(es)' : '') +
            (report.shapes ? ', ' + report.shapes + ' shape(s)' : '') +
            (report.fills ? ', ' + report.fills + ' fill(s)' : '') +
            (report.images ? ', ' + report.images + ' image(s)' : '') +
            (report.updated ? ' · ' + report.updated + ' updated' : '') +
            (report.booxSketches && report.booxSketches.length
              ? ' · saved to Boox Sketches/' + report.booxSketches.join(', ')
              : '') +
            (report.booxSketchesFailed
              ? ' · Boox Sketches save failed (import unaffected)' : '') +
            (notes.length ? '. Note: ' + notes.join('; ') + '.' : '.');
          return { els: els, summary: summary };
        });
      };
      var finish = function (result) {
        haptic('confirm');
        renderPanel();
        if (ui.mainView.kind === 'home') renderMain();
        var first = result.els[0];
        if (!first) return result.els;
        openModal('Boox note imported',
          '<p><strong>' + esc(parsed.notes[0].title) + '</strong> — ' +
          esc(result.summary) + '</p>' +
          '<p class="muted">The original .note is kept with the sketch; ' +
          'the BOOX tag restores it in BOOX Notes via Storage on the BOOX ' +
          '(Storage tab → sync folder → Boox Sketches).</p>',
          [
            { label: 'Keep as idea' },
            { label: 'Attach to project', onClick: function () { attachToProjectDlg(first); } },
            { label: 'Open', cls: 'primary', onClick: function () { openElement(first.id); minimisePanes(); } }
          ], { sheet: true });
        return result.els;
      };
      if (existing.length) {
        return new Promise(function (resolve) {
          openModal('Boox note already imported',
            '<p><strong>' + esc(parsed.notes[0].title) + '</strong> is ' +
            'already in Maker Place (' + existing.length + ' page ' +
            'element(s)). Update those sketches from this file, or ' +
            'import a separate copy?</p>' +
            '<p class="muted">Update keeps each element where it lives ' +
            'and parks the old content in its History.</p>',
            [
              { label: 'Cancel', onClick: function () { resolve([]); } },
              { label: 'Import as new copy', onClick: function () {
                  doImport(false).then(finish).then(resolve);
                  return false;
                } },
              { label: 'Update existing', cls: 'primary', onClick: function () {
                  doImport(true).then(finish).then(resolve);
                  return false;
                } }
            ], { sheet: true });
        });
      }
      return doImport(false).then(finish);
    }).catch(function (err) {
      // Honest failure: offer keeping the file as a plain asset.
      return new Promise(function (resolve) {
        openModal('Could not read that .note',
          '<p>' + esc(err && err.message || 'Unknown error') + '</p>' +
          '<p class="muted">The file may be from a newer BOOX firmware ' +
          'than this parser understands. You can keep it as a plain ' +
          'asset file instead — nothing is imported as a sketch.</p>',
          [
            { label: 'Cancel', onClick: function () { resolve([]); } },
            { label: 'Keep as asset file', cls: 'primary', onClick: function () {
                var el = createElement('asset', opts.home || 'idea');
                el.title = String(file.name || 'Boox note').replace(/\.note$/i, '');
                attachFile(el, file).then(function () {
                  renderPanel();
                  resolve([el]);
                });
                return false;
              } }
          ], { sheet: true });
      });
    });
  }
  function pickBooxNoteFile() {
    var inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.note,application/octet-stream';
    inp.className = 'hidden';
    document.body.appendChild(inp);
    inp.addEventListener('change', function () {
      var f = inp.files && inp.files[0];
      inp.remove();
      if (f) importBooxNote(f, {});
    });
    inp.click();
  }

  /* Android back contract: native calls onBackPressed() and only
     exits on false. Consume in order: modal -> find/search ->
     panel/inspector/float -> mainView history -> false. Sketch state
     is safe: leaving an element runs the normal editor cleanup/save
     through renderMain, exactly like a tab switch. */
  var navStack = [], navCurrent = null, navSuppress = false;
  function navKey(view) {
    return view.kind + ':' + (view.id || '');
  }
  function navTrack(view) {
    var key = navKey(view);
    if (navCurrent && navCurrent !== key && !navSuppress) {
      navStack.push(navCurrent);
      if (navStack.length > 40) navStack.shift();
    }
    navCurrent = key;
    navSuppress = false;
  }
  function goHome() {
    ui.mainView = { kind: 'home' };
    ui.activeEid = null;
    renderTabs(); renderMain(); syncPanelSelection();
  }
  function handleBackPressed() {
    if (typeof presentState !== 'undefined' && presentState) { closePresentation(); return true; }
    if (typeof paletteState !== 'undefined' && paletteState) { closeCommandPalette(); return true; }
    if ($('#modal-root') && $('#modal-root').innerHTML) { closeModal(); return true; }
    if ($('#find-bar')) { closeFind(); return true; }
    if ($('#search-root') && $('#search-root').innerHTML) {
      $('#search-root').innerHTML = ''; return true;
    }
    var floatIds = Object.keys(floats || {});
    if (floatIds.length) { closeFloat(floatIds[floatIds.length - 1]); return true; }
    if (ui.inspectorOpen) { ui.inspectorOpen = false; renderInspector(); return true; }
    if (ui.panel) { openPanel(null); return true; }
    while (navStack.length) {
      var target = navStack.pop();
      if (target === navCurrent) continue;
      var parts = target.split(':');
      navSuppress = true;
      if (parts[0] === 'element' && getEl(parts[1])) { openElement(parts[1]); return true; }
      if (parts[0] === 'project' && ws().projects[parts[1]]) { showProject(parts[1]); return true; }
      if (parts[0] === 'home') { goHome(); return true; }
      navSuppress = false; // stale target; keep looking
    }
    if (ui.mainView.kind !== 'home') { goHome(); return true; }
    return false;
  }


  /* Queue #6 item 2: internal sketch-item clipboard. Lives at app
     level so copy in one sketch pastes into another; items are deep
     copies, source home remembered for image asset copying. */
  var sketchClipboard = null; // {items:[], sourceEid, sourceHome}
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

  /* Queue #6 item 3: spellcheck where prose is typed, never where
     identifiers/URLs/code/formulas are. Editors re-render constantly,
     so a MutationObserver tags new fields as they appear instead of
     every render site remembering the attribute. The desktop shell
     provides the right-click suggestion menu; Android WebView shows
     its own limited suggestion UI. */
  function tagSpellcheck(root) {
    var scope = root && root.querySelectorAll ? root : document;
    $$('input, textarea, [contenteditable]', scope).forEach(function (f) {
      var want = null;
      if (f.isContentEditable) want = true;
      else if (f.tagName === 'TEXTAREA') want = f.id !== 'ed-code';
      else {
        var type = (f.getAttribute('type') || 'text').toLowerCase();
        var df = f.getAttribute('data-f') || '';
        if (type !== 'text') want = false;
        else if (['qty', 'link', 'name', 'value', 'unit'].indexOf(df) >= 0) want = false;
        else if (/url|ver|ref|val|code|pin|allow|expr|calc/i.test(f.id || '')) want = false;
        else want = true;
      }
      var v = want ? 'true' : 'false';
      if (f.getAttribute('spellcheck') !== v) f.setAttribute('spellcheck', v);
    });
  }
  if (window.MutationObserver) {
    var spellTimer = null;
    new MutationObserver(function () {
      if (spellTimer) return;
      spellTimer = setTimeout(function () { spellTimer = null; tagSpellcheck(document); }, 60);
    }).observe(document.documentElement, { childList: true, subtree: true });
  }

  /* ---------------- modal helpers ---------------- */
  var modalReturnFocus = null;
  function openModal(title, bodyHTML, actions, opts) {
    opts = opts || {};
    var root = $('#modal-root');
    if (!root.innerHTML && document.activeElement &&
        !root.contains(document.activeElement)) {
      modalReturnFocus = document.activeElement;
    }
    var sheet = !!opts.sheet && phoneUI();
    root.innerHTML = '<div class="modal-back' + (sheet ? ' sheet-back' : '') + '">' +
      '<div class="modal' + (sheet ? ' sheet' : '') + '" role="dialog" aria-modal="true" aria-label="' + esc(title) + '">' +
      (sheet ? '<div class="sheet-handle" aria-hidden="true"></div>' +
        '<button class="small sheet-close" aria-label="Close">×</button>' : '') +
      '<h3>' + esc(title) +
      '</h3><div class="modal-body">' + bodyHTML + '</div><div class="actions"></div></div></div>';
    var sheetClose = $('.sheet-close', root);
    if (sheetClose) sheetClose.addEventListener('click', closeModal);
    if (sheet) {
      attachSheetDrag($('.modal.sheet', root),
        [$('.sheet-handle', root), $('.modal.sheet h3', root)], closeModal);
    }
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
    var modalEl = $('.modal', root);
    // Focus moves into the dialog (callers that focus a field, e.g.
    // promptDlg, run after this and win).
    var firstFocus = $('input, select, textarea, .modal-body button, .actions button', modalEl);
    if (firstFocus) { try { firstFocus.focus(); } catch (e) {} }
    return modalEl;
  }
  function closeModal() {
    $('#modal-root').innerHTML = '';
    if (modalReturnFocus && document.contains(modalReturnFocus)) {
      try { modalReturnFocus.focus(); } catch (e) {}
    }
    modalReturnFocus = null;
    queueIntake(); // a queued share/action may have waited on this modal
  }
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
      case 'printlog': return { entries: [] };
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
    /* Boox Sketches .note is never auto-deleted; index entry is
       marked orphaned by the sync (file remains manually openable). */
    if (booxSourceOf(el)) syncBooxSketchesIndex();
    closeTab(el.id, true);
    if (ui.inspectorEid === el.id) { ui.inspectorEid = null; ui.inspectorOpen = false; renderInspector(); }
    MPStore.touch();
  }

  /* ================= Stage C (items 23-32) =================
     Voice notes, barcode-to-BoM, honest OCR fallback, due dates +
     phone reminders, project PDF export, duplicate project, element
     backlinks, project templates, print-log quick-add, sketch shape
     cleanup. All data additions are additive fields; every bridge
     call is feature-detected so web/desktop/older shells degrade
     honestly instead of breaking. */

  /* ---- (23) Voice notes ----
     Reliable path in the shell is native MediaRecorder (AAC in an
     .m4a) behind MPAndroid.startVoiceRecording/stopVoiceRecording;
     RECORD_AUDIO is requested by the shell only when recording
     first starts. getUserMedia inside the shell WebView would need
     a WebChromeClient permission grant plus the same manifest
     permission, and BOOX mic behaviour is unverified, so the record
     entry is hidden on BOOX (playback still works everywhere). On
     the open web, getUserMedia + MediaRecorder is used. There is
     NO transcription: no clean on-device speech recogniser can be
     bundled offline, so the UI says so and offers a manual
     transcript field instead of faking one. */
  var pendingVoiceCb = null;
  function isAudioAsset(el) {
    if (!el || el.type !== 'asset') return false;
    var d = el.data || {};
    return d.kind === 'voice' || /^audio\//.test(d.fileType || '') ||
      /\.(m4a|mp3|ogg|oga|wav|webm|aac)$/i.test(d.fileName || '');
  }
  function isImageAsset(el) {
    if (!el || el.type !== 'asset') return false;
    var d = el.data || {};
    return /^image\//.test(d.fileType || '') ||
      /\.(png|jpe?g|gif|webp|bmp)$/i.test(d.fileName || '');
  }
  function voiceRecordAvailable() {
    if (deviceClass() === 'boox') return false;
    var b = mpBridge();
    if (b) return typeof b.startVoiceRecording === 'function' &&
      typeof b.stopVoiceRecording === 'function';
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia &&
      typeof window.MediaRecorder === 'function');
  }
  function createVoiceAsset(home, file, durationMs) {
    var el = createElement('asset', home);
    el.title = 'Voice note ' + new Date().toLocaleString([], {
      month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    el.data.kind = 'voice';
    el.data.durationMs = durationMs || 0;
    el.data.transcript = '';
    return attachFile(el, file).then(function (ok) {
      if (!ok) { delete ws().elements[el.id]; MPStore.touch(); return null; }
      haptic('confirm');
      openElement(el.id); minimisePanes(); renderPanel();
      return el;
    });
  }
  function startVoiceCapture(home) {
    home = home || 'idea';
    if (uploadBlocked()) { toast('File upload is disabled in Privacy settings.'); return; }
    if (!voiceRecordAvailable()) {
      toast(deviceClass() === 'boox'
        ? 'Voice recording is not offered on this device; voice notes recorded elsewhere still play here.'
        : 'Voice recording is not available here (no microphone access).');
      return;
    }
    var state = 'idle'; // idle | recording | stopping
    var startedAt = 0, timer = null, discard = false;
    var webStream = null, webRec = null, webChunks = [];
    var m = openModal('Voice note',
      '<p class="muted">Record a short voice note. It is saved as an audio ' +
      'idea you can play here and attach to a project. No transcription — ' +
      'on-device speech recognition is not bundled, so nothing is sent to ' +
      'a server; you can type a transcript on the note afterwards.</p>' +
      '<div class="voice-timer" id="vc-time">0:00</div>' +
      '<div class="row" style="justify-content:center">' +
      '<button class="primary" id="vc-rec">● Record</button>' +
      '<button id="vc-stop" disabled>■ Stop &amp; save</button></div>' +
      '<p class="muted" id="vc-status">Microphone permission is asked only when you first record.</p>',
      [{ label: 'Cancel', onClick: function () {
          discard = true;
          if (state === 'recording') stopRecording();
          if (timer) clearInterval(timer);
        } }], { sheet: true });
    var recBtn = $('#vc-rec', m), stopBtn = $('#vc-stop', m),
        timeEl = $('#vc-time', m), statusEl = $('#vc-status', m);
    function fmtDur(ms) {
      var s = Math.floor(ms / 1000);
      return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
    }
    function setUi() {
      recBtn.disabled = state !== 'idle';
      stopBtn.disabled = state !== 'recording';
      recBtn.textContent = state === 'recording' ? '● Recording…' : '● Record';
    }
    function beginTimer() {
      startedAt = Date.now();
      timer = setInterval(function () {
        // Partial redraw: only the timer text changes.
        if (timeEl) timeEl.textContent = fmtDur(Date.now() - startedAt);
      }, 250);
    }
    function finish(file, durationMs) {
      if (timer) clearInterval(timer);
      state = 'idle'; setUi();
      if (discard || !file) return;
      closeModal();
      createVoiceAsset(home, file, durationMs || (Date.now() - startedAt));
    }
    function fail(msg) {
      if (timer) clearInterval(timer);
      state = 'idle'; setUi();
      if (statusEl) statusEl.textContent = msg;
      toast(msg);
    }
    function stopRecording() {
      if (state !== 'recording') return;
      state = 'stopping'; setUi();
      var b = mpBridge();
      if (b && typeof b.stopVoiceRecording === 'function') {
        try { b.stopVoiceRecording(); } catch (e) { fail('Could not stop recording.'); }
      } else if (webRec) {
        try { webRec.stop(); } catch (e) { fail('Could not stop recording.'); }
      }
    }
    recBtn.addEventListener('click', function () {
      if (state !== 'idle') return;
      discard = false;
      var b = mpBridge();
      if (b && typeof b.startVoiceRecording === 'function') {
        state = 'recording'; setUi(); beginTimer();
        pendingVoiceCb = function (info) {
          if (info && info.ok && info.base64) {
            var file = null;
            try { file = base64ToFile(info.name || 'voice-note.m4a',
              info.mime || 'audio/mp4', info.base64); } catch (e) { file = null; }
            if (file) finish(file, info.durationMs);
            else fail('Could not read that recording.');
          } else if (info && /permission/i.test(info.error || '')) {
            fail('Microphone permission was not granted, so nothing was recorded.');
          } else {
            fail('Recording failed' + (info && info.error ? ': ' + info.error : '.'));
          }
        };
        try { b.startVoiceRecording(); }
        catch (e) { pendingVoiceCb = null; fail('Microphone unavailable.'); }
        return;
      }
      // Web path.
      navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
        webStream = stream; webChunks = [];
        var mime = '';
        ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm']
          .forEach(function (cand) {
            if (!mime && window.MediaRecorder.isTypeSupported &&
                window.MediaRecorder.isTypeSupported(cand)) mime = cand;
          });
        webRec = mime ? new window.MediaRecorder(stream, { mimeType: mime })
                      : new window.MediaRecorder(stream);
        webRec.addEventListener('dataavailable', function (e) {
          if (e.data && e.data.size) webChunks.push(e.data);
        });
        webRec.addEventListener('stop', function () {
          var type = (webRec && webRec.mimeType) || mime || 'audio/webm';
          var ext = /ogg/.test(type) ? 'ogg' : /mp4/.test(type) ? 'm4a' : 'webm';
          var blob = new Blob(webChunks, { type: type });
          if (webStream) webStream.getTracks().forEach(function (t) { t.stop(); });
          webStream = null; webRec = null;
          var file;
          try { file = new File([blob], 'voice-note.' + ext, { type: type }); }
          catch (e) { file = blob; file.name = 'voice-note.' + ext; }
          finish(file, Date.now() - startedAt);
        });
        state = 'recording'; setUi(); beginTimer();
        webRec.start();
      }).catch(function () {
        fail('Microphone permission was not granted, so nothing was recorded.');
      });
    });
    stopBtn.addEventListener('click', stopRecording);
    setUi();
  }

  /* ---- (24) Barcode scan to BoM ----
     Offline JS decoder for EAN-13 / UPC-A / EAN-8 from a camera
     photo (the shell's existing photo intent — no CAMERA
     permission, no Play-services ML Kit, works on BOOX too for
     gallery photos). Live getUserMedia scanning in the shell
     would need a CAMERA manifest permission plus a
     WebChromeClient permission grant; photo-decode + manual entry
     is the honest core within the permission budget. Other
     symbologies (Code 128, QR, …) fall back to manual entry. */
  var EAN_L = ['0001101','0011001','0010011','0111101','0100011',
               '0110001','0101111','0111011','0110111','0001011'];
  var EAN_G = ['0100111','0110011','0011011','0100001','0011101',
               '0111001','0000101','0010001','0001001','0010111'];
  var EAN_R = ['1110010','1100110','1101100','1000010','1011100',
               '1001110','1010000','1000100','1001000','1110100'];
  var EAN_PARITY = ['LLLLLL','LLGLGG','LLGGLG','LLGGGL','LGLLGG',
                    'LGGLLG','LGGGLL','LGLGLG','LGLGGL','LGGLGL'];
  function eanCheckOk(digits) {
    var sum = 0, n = digits.length;
    for (var i = 0; i < n - 1; i++) {
      var d = digits.charCodeAt(i) - 48;
      // Weight from the right: the digit left of the check digit ×3.
      sum += d * (((n - 1 - i) % 2 === 1) ? 3 : 1);
    }
    return (10 - (sum % 10)) % 10 === (digits.charCodeAt(n - 1) - 48);
  }
  function decodeEanBits(bits) {
    // bits: string of '0'/'1', length 95 (EAN-13) or 67 (EAN-8).
    function digitAt(off, table) {
      var pat = bits.slice(off, off + 7);
      for (var d = 0; d < 10; d++) if (table[d] === pat) return d;
      return -1;
    }
    if (bits.length === 95) {
      if (bits.slice(0, 3) !== '101' || bits.slice(45, 50) !== '01010' ||
          bits.slice(92) !== '101') return null;
      var left = [], parity = '';
      for (var i = 0; i < 6; i++) {
        var dl = digitAt(3 + i * 7, EAN_L), dg = digitAt(3 + i * 7, EAN_G);
        if (dl >= 0) { left.push(dl); parity += 'L'; }
        else if (dg >= 0) { left.push(dg); parity += 'G'; }
        else return null;
      }
      var first = EAN_PARITY.indexOf(parity);
      if (first < 0) return null;
      var digits = String(first) + left.join('');
      for (var j = 0; j < 6; j++) {
        var dr = digitAt(50 + j * 7, EAN_R);
        if (dr < 0) return null;
        digits += dr;
      }
      if (!eanCheckOk(digits)) return null;
      return { code: digits, format: digits.charAt(0) === '0' ? 'UPC-A/EAN-13' : 'EAN-13' };
    }
    if (bits.length === 67) {
      if (bits.slice(0, 3) !== '101' || bits.slice(31, 36) !== '01010' ||
          bits.slice(64) !== '101') return null;
      var d8 = '';
      for (var a = 0; a < 4; a++) {
        var da = digitAt(3 + a * 7, EAN_L);
        if (da < 0) return null;
        d8 += da;
      }
      for (var b2 = 0; b2 < 4; b2++) {
        var db = digitAt(36 + b2 * 7, EAN_R);
        if (db < 0) return null;
        d8 += db;
      }
      if (!eanCheckOk(d8)) return null;
      return { code: d8, format: 'EAN-8' };
    }
    return null;
  }
  function decodeBarcodeLine(gray) {
    // gray: array-like of 0..255 along one scanline.
    var n = gray.length;
    if (n < 60) return null;
    var mn = 255, mx = 0, i;
    for (i = 0; i < n; i++) { if (gray[i] < mn) mn = gray[i]; if (gray[i] > mx) mx = gray[i]; }
    if (mx - mn < 40) return null; // no contrast on this line
    var thr = (mn + mx) / 2;
    var runs = []; // {dark, start, len}
    var curDark = gray[0] < thr, curStart = 0;
    for (i = 1; i < n; i++) {
      var dark = gray[i] < thr;
      if (dark !== curDark) {
        runs.push({ dark: curDark, start: curStart, len: i - curStart });
        curDark = dark; curStart = i;
      }
    }
    runs.push({ dark: curDark, start: curStart, len: n - curStart });
    // Candidate windows: 59 runs (EAN-13) or 43 runs (EAN-8),
    // starting and ending on a dark guard bar.
    var shapes = [{ runs: 59, modules: 95 }, { runs: 43, modules: 67 }];
    for (var s = 0; s < shapes.length; s++) {
      var want = shapes[s].runs, modules = shapes[s].modules;
      for (var r0 = 0; r0 + want <= runs.length; r0++) {
        if (!runs[r0].dark) continue;
        var start = runs[r0].start;
        var endRun = runs[r0 + want - 1];
        var total = endRun.start + endRun.len - start;
        var mod = total / modules;
        if (mod < 1) continue;
        // Guard bars are one module wide; reject wild windows early.
        var g1 = runs[r0].len / mod, g2 = endRun.len / mod;
        if (g1 < 0.4 || g1 > 2.2 || g2 < 0.4 || g2 > 2.2) continue;
        var bits = '';
        for (var k = 0; k < modules; k++) {
          var x = Math.min(n - 1, Math.floor(start + (k + 0.5) * mod));
          bits += gray[x] < thr ? '1' : '0';
        }
        var hit = decodeEanBits(bits) ||
          decodeEanBits(bits.split('').reverse().join(''));
        if (hit) return hit;
      }
    }
    return null;
  }
  function decodeBarcodePixels(gray, w, h) {
    if (!gray || !w || !h) return null;
    var fracs = [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.18, 0.82, 0.1, 0.9];
    var i, x, y, line;
    for (i = 0; i < fracs.length; i++) {
      y = Math.min(h - 1, Math.floor(fracs[i] * h));
      line = [];
      for (x = 0; x < w; x++) line.push(gray[y * w + x]);
      var hit = decodeBarcodeLine(line);
      if (hit) return hit;
    }
    // Barcode held sideways: scan columns the same way.
    for (i = 0; i < fracs.length; i++) {
      x = Math.min(w - 1, Math.floor(fracs[i] * w));
      line = [];
      for (y = 0; y < h; y++) line.push(gray[y * w + x]);
      var hit2 = decodeBarcodeLine(line);
      if (hit2) return hit2;
    }
    return null;
  }
  function decodeBarcodeFile(file) {
    return new Promise(function (res) {
      var url;
      try { url = URL.createObjectURL(file); } catch (e) { res(null); return; }
      var img = new Image();
      img.onload = function () {
        try {
          var scale = Math.min(1, 1600 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
          var w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
          var h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
          var cv = document.createElement('canvas');
          cv.width = w; cv.height = h;
          var cx = cv.getContext('2d');
          cx.drawImage(img, 0, 0, w, h);
          var data = cx.getImageData(0, 0, w, h).data;
          var gray = new Uint8Array(w * h);
          for (var i = 0; i < w * h; i++) {
            gray[i] = (data[i * 4] * 299 + data[i * 4 + 1] * 587 + data[i * 4 + 2] * 114) / 1000;
          }
          URL.revokeObjectURL(url);
          res(decodeBarcodePixels(gray, w, h));
        } catch (e) { URL.revokeObjectURL(url); res(null); }
      };
      img.onerror = function () { URL.revokeObjectURL(url); res(null); };
      img.src = url;
    });
  }
  function addBarcodeRow(el, code, name) {
    el.data.rows = el.data.rows || [];
    var row = { item: name || code, qty: '1', price: '', status: 'To buy',
      link: '', note: 'Barcode: ' + code, barcode: code };
    el.data.rows.push(row);
    touchEl(el);
    return row;
  }
  function barcodeToBom(el) {
    function askName(code, format) {
      promptDlg('Barcode ' + code + (format ? ' (' + format + ')' : ''),
        'Item name for this BoM row', '', { okLabel: 'Add row' })
        .then(function (name) {
          if (name == null) return;
          addBarcodeRow(el, code, name.trim() || code);
          toast('Added BoM row for ' + code + '.');
          if (ui.mainView.kind === 'element' && ui.mainView.id === el.id) renderMain();
        });
    }
    function manual() {
      promptDlg('Enter barcode', 'Code (any symbology, typed or pasted)', '',
        { okLabel: 'Continue' }).then(function (code) {
          if (code == null || !code.trim()) return;
          askName(code.trim(), 'manual entry');
        });
    }
    openModal('Scan barcode',
      '<p class="muted">Photograph the barcode close-up, straight-on and ' +
      'well lit. EAN-13, UPC-A and EAN-8 codes are decoded on this device; ' +
      'anything else can be typed in. No image leaves the device.</p>',
      [
        { label: 'Cancel' },
        { label: 'Type code instead', onClick: function () { manual(); } },
        { label: 'Photograph barcode', cls: 'primary', onClick: function () {
            pickPhotoFile(function (file) {
              if (!file) return;
              toast('Reading barcode…');
              decodeBarcodeFile(file).then(function (hit) {
                if (hit) askName(hit.code, hit.format);
                else {
                  toast('No EAN/UPC barcode found in that photo — try closer, or type the code.');
                  manual();
                }
              });
            });
          } }
      ], { sheet: true });
  }

  /* ---- (25) Photo OCR: honest fallback ----
     Vendoring Tesseract.js was evaluated and rejected for this
     build: the offline bundle is a multi-megabyte WASM core plus
     per-language traineddata (several MB more) driven from a Web
     Worker — it would bloat the APK and the PWA offline cache,
     and worker/WASM behaviour inside the Android WebView (served
     from the intercepted makerplace.local origin) is unverified.
     So: plumbing + honest message + manual transcription note.
     No fake OCR output, nothing sent to a server. */
  function extractTextDlg(el) {
    var m = openModal('Extract text from photo',
      '<p class="muted">Automatic text recognition is <strong>not bundled</strong>: ' +
      'the usual offline engine needs a multi-megabyte WebAssembly core plus ' +
      'language data and a worker, which is heavy for the offline app and ' +
      'unreliable in the Android WebView. Nothing is sent to a server.</p>' +
      '<p class="muted">Type or paste the text from the photo below and it ' +
      'becomes a note linked to this photo.</p>' +
      '<label>Text from the photo</label>' +
      '<textarea id="ocr-text" rows="7" placeholder="Type the text you can see…"></textarea>',
      [
        { label: 'Cancel' },
        { label: 'Create note', cls: 'primary', onClick: function () {
            var text = ($('#ocr-text', m).value || '').trim();
            if (!text) { toast('Type the text first — there is no automatic extraction.'); return false; }
            var note = createElement('note', el.home,
              { title: 'Text from ' + el.title });
            note.data.text = text;
            note.data.sourceId = el.id; // additive backlink source
            touchEl(note);
            el.data.ocrNoteId = note.id;
            touchEl(el);
            openElement(note.id); minimisePanes(); renderPanel();
          } }
      ], { sheet: true });
    var ta = $('#ocr-text', m);
    if (ta) ta.focus();
  }

  /* ---- (26) Due dates + phone reminders ----
     Additive `due` (YYYY-MM-DD) on checklist items and timeline
     entries, plus a stable additive `id` on those rows so a
     reminder survives reordering. Phone shell only: inexact
     AlarmManager alarms (no exact-alarm permission) at 09:00
     local on the due date, POST_NOTIFICATIONS requested by the
     shell only when the first reminder is scheduled. BOOX and
     desktop/web show due dates and overdue state, no alarms. */
  function todayStr() {
    var d = new Date();
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) +
      '-' + ('0' + d.getDate()).slice(-2);
  }
  function isOverdue(due, done) {
    return !!due && !done && due < todayStr();
  }
  function dueLabel(due, done) {
    if (!due) return '';
    if (isOverdue(due, done)) return '⚠ Overdue · due ' + due;
    if (due === todayStr() && !done) return 'Due today';
    return 'Due ' + due;
  }
  function ensureRowId(item) {
    if (!item.id) item.id = MPStore.uid('row');
    return item.id;
  }
  function reminderKey(el, item) { return el.id + ':' + ensureRowId(item); }
  function remindersAvailable() {
    var b = mpBridge();
    return deviceClass() === 'phone' && !!b &&
      typeof b.scheduleReminder === 'function' &&
      typeof b.cancelReminder === 'function';
  }
  function syncReminder(el, item, label) {
    if (!remindersAvailable()) return;
    var b = mpBridge(), key = reminderKey(el, item);
    var at = item.due && !item.done
      ? new Date(item.due + 'T09:00:00').getTime() : 0;
    try {
      if (at > Date.now()) {
        b.scheduleReminder(key, at, 'Maker Place — due today',
          (label || item.text || el.title) + ' (' + el.title + ')');
      } else {
        b.cancelReminder(key);
      }
    } catch (e) { /* older shell: due dates still show in-app */ }
  }
  function cancelReminder(el, item) {
    if (!remindersAvailable() || !item.id) return;
    try { mpBridge().cancelReminder(el.id + ':' + item.id); } catch (e) {}
  }
  /* Re-arm every future reminder on launch. Alarms do not survive
     a reboot and a boot receiver would need the
     RECEIVE_BOOT_COMPLETED permission (outside this build's
     permission budget), so opening the app is the reschedule
     point; the shell also re-arms its stored set on launch. */
  function syncAllReminders() {
    if (!remindersAvailable()) return;
    allElements().forEach(function (el) {
      if (el.type === 'checklist') (el.data.items || []).forEach(function (it) {
        if (it.due) syncReminder(el, it, it.text);
      });
      if (el.type === 'timeline') (el.data.entries || []).forEach(function (en) {
        if (en.due) syncReminder(el, en, en.text);
      });
    });
  }

  /* ---- (28)+(30) Duplicate project / project templates ----
     Cloning deep-copies elements under new ids, remaps internal
     references (checklist/timeline refs, sketch dimension
     bindings) and copies asset bytes into the new home's assets
     folder (folder mode) under renamed files; browser-mode data
     URLs are copied inside the JSON, so the copy is independent
     either way. Templates snapshot the same clone into
     ws.templates (templates.json in folder mode, asset bytes
     under templates/<id>/assets) and instantiate through the
     identical path. */
  function cloneElements(sourceEls, newHome, sourceHome) {
    var idMap = {}, itemIdMap = {};
    var copies = sourceEls.map(function (src) {
      var c = MPStore.deepCopy(src);
      idMap[src.id] = MPStore.uid('el');
      c.id = idMap[src.id];
      c.home = newHome;
      c.created = MPStore.nowISO(); c.modified = MPStore.nowISO();
      c.history = [];
      return { src: src, copy: c };
    });
    copies.forEach(function (pair) {
      var c = pair.copy;
      var remapRefs = function (holder) {
        (holder || []).forEach(function (it) {
          if (it.refs) it.refs = it.refs.map(function (r) { return idMap[r] || r; });
          if (it.id) { var nid = MPStore.uid('row'); itemIdMap[it.id] = nid; it.id = nid; }
        });
      };
      if (c.type === 'checklist') remapRefs(c.data.items);
      if (c.type === 'timeline') remapRefs(c.data.entries);
      if (c.type === 'printlog') remapRefs(c.data.entries);
      if (c.data && c.data.sourceId && idMap[c.data.sourceId]) {
        c.data.sourceId = idMap[c.data.sourceId];
      }
      if (c.data && c.data.ocrNoteId && idMap[c.data.ocrNoteId]) {
        c.data.ocrNoteId = idMap[c.data.ocrNoteId];
      }
      if (c.type === 'sketch') {
        (c.data.layers || []).forEach(function (lay) {
          lay.id = MPStore.uid('lay');
          (lay.items || []).forEach(function (it) {
            if (it.id) { var nid2 = MPStore.uid('it'); itemIdMap[it.id] = nid2; it.id = nid2; }
          });
        });
        if (c.data.layers && c.data.layers.length) {
          c.data.activeLayerId = c.data.layers[0].id;
        }
        (c.data.layers || []).forEach(function (lay) {
          (lay.items || []).forEach(function (it) {
            if (it.boundId && itemIdMap[it.boundId]) it.boundId = itemIdMap[it.boundId];
          });
        });
      }
    });
    // Asset bytes: rename per copy, read from the source home,
    // write into the new home. Missing bytes are counted, never
    // silently shared.
    var missing = 0, chain = Promise.resolve();
    copies.forEach(function (pair) {
      var src = pair.src, c = pair.copy;
      var names = elementAssetFiles(src);
      var rename = {};
      names.forEach(function (name) {
        rename[name] = name.indexOf(src.id + '-') === 0
          ? c.id + name.slice(src.id.length)
          : c.id + '-' + name;
      });
      if (c.data && c.data.assetFile && rename[c.data.assetFile]) {
        c.data.assetFile = rename[c.data.assetFile];
      }
      if (c.data && c.data.booxSource && c.data.booxSource.assetFile &&
          rename[c.data.booxSource.assetFile]) {
        c.data.booxSource.assetFile = rename[c.data.booxSource.assetFile];
      }
      if (c.type === 'sketch') {
        (c.data.layers || []).forEach(function (lay) {
          (lay.items || []).forEach(function (it) {
            if (it.kind === 'image' && it.assetFile && rename[it.assetFile]) {
              it.assetFile = rename[it.assetFile];
            }
            if (it.kind === 'stroke' && it.bmp && it.bmp.file && rename[it.bmp.file]) {
              it.bmp.file = rename[it.bmp.file];
            }
          });
        });
      }
      names.forEach(function (name) {
        chain = chain.then(function () {
          var from = { home: sourceHome || src.home, data: { assetFile: name } };
          return MPStore.readAsset(from).then(function (blob) {
            if (!blob) {
              // Browser mode carries bytes as data URLs in the JSON
              // (already deep-copied); only folder mode can miss.
              if (S.mode === 'folder') missing++;
              return null;
            }
            if (S.mode !== 'folder') return null; // dataUrl copy suffices
            var to = { home: newHome, data: { assetFile: rename[name] } };
            return MPStore.saveAsset(to, blob);
          }).catch(function () { if (S.mode === 'folder') missing++; });
        });
      });
      ws().elements[c.id] = c;
    });
    return chain.then(function () {
      MPStore.touch();
      return { elements: copies.map(function (p) { return p.copy; }),
        idMap: idMap, missingAssets: missing };
    });
  }
  function duplicateProject(pid) {
    var pr = ws().projects[pid];
    if (!pr) return Promise.resolve(null);
    var npid = MPStore.uid('proj');
    var copy = MPStore.deepCopy(pr);
    copy.id = npid;
    copy.name = 'Copy of ' + pr.name;
    copy.created = MPStore.nowISO(); copy.modified = MPStore.nowISO();
    copy.pinned = false;
    ws().projects[npid] = copy;
    ws().projectOrder.push(npid);
    var els = allElements().filter(function (e) { return e.home === pid; });
    return cloneElements(els, npid, pid).then(function (res) {
      MPStore.touch(); renderPanel();
      toast('Duplicated as “' + copy.name + '” (' + res.elements.length +
        ' elements' + (res.missingAssets
          ? ', ' + res.missingAssets + ' asset file(s) could not be copied'
          : '') + ').');
      showProject(npid);
      return npid;
    });
  }
  function templatesList() {
    if (!Array.isArray(ws().templates)) ws().templates = [];
    return ws().templates;
  }
  function saveProjectAsTemplate(pid, name) {
    var pr = ws().projects[pid];
    if (!pr) return Promise.resolve(null);
    var doSave = function (tplName) {
      var tid = MPStore.uid('tpl');
      var els = allElements().filter(function (e) { return e.home === pid; });
      var tpl = {
        id: tid, name: tplName || pr.name, created: MPStore.nowISO(),
        project: { name: pr.name, status: pr.status,
          description: pr.description || '', nextAction: pr.nextAction || '',
          palette: pr.palette ? MPStore.deepCopy(pr.palette) : undefined },
        elements: els.map(function (e) { return MPStore.deepCopy(e); })
      };
      templatesList().push(tpl);
      // Copy asset bytes under templates/<tid>/assets so the
      // template survives the source project being deleted.
      var chain = Promise.resolve(), missing = 0;
      els.forEach(function (src) {
        elementAssetFiles(src).forEach(function (fname) {
          chain = chain.then(function () {
            return MPStore.readAsset({ home: pid, data: { assetFile: fname } })
              .then(function (blob) {
                if (!blob) { if (S.mode === 'folder') missing++; return null; }
                if (S.mode !== 'folder') return null;
                return MPStore.saveAsset(
                  { home: 'template:' + tid, data: { assetFile: fname } }, blob);
              }).catch(function () { if (S.mode === 'folder') missing++; });
          });
        });
      });
      return chain.then(function () {
        MPStore.touch();
        toast('Saved template “' + tpl.name + '” (' + tpl.elements.length +
          ' elements' + (missing ? ', ' + missing + ' asset file(s) missing' : '') + ').');
        return tpl;
      });
    };
    if (name) return doSave(name);
    return promptDlg('Save as template', 'Template name', pr.name,
      { okLabel: 'Save template' }).then(function (v) {
        if (v == null || !v.trim()) return null;
        return doSave(v.trim());
      });
  }
  function instantiateTemplate(tid, name) {
    var tpl = templatesList().filter(function (t) { return t.id === tid; })[0];
    if (!tpl) return Promise.resolve(null);
    var pid = MPStore.uid('proj');
    ws().projects[pid] = {
      id: pid, name: name || tpl.project.name || tpl.name,
      status: tpl.project.status || 'Draft',
      description: tpl.project.description || '',
      created: MPStore.nowISO(), modified: MPStore.nowISO(),
      nextAction: tpl.project.nextAction || '', pinned: false,
      palette: tpl.project.palette ? MPStore.deepCopy(tpl.project.palette) : undefined
    };
    ws().projectOrder.push(pid);
    return cloneElements(tpl.elements || [], pid, 'template:' + tid)
      .then(function (res) {
        MPStore.touch(); renderPanel();
        toast('Created “' + ws().projects[pid].name + '” from template (' +
          res.elements.length + ' elements' + (res.missingAssets
            ? ', ' + res.missingAssets + ' asset file(s) could not be copied'
            : '') + ').');
        showProject(pid);
        return pid;
      });
  }
  function templatePickerDlg() {
    var tpls = templatesList();
    if (!tpls.length) {
      openModal('New project from template',
        '<p class="muted">No templates yet. Open a project and use ' +
        '“Save as template”, then new projects can start from it.</p>',
        [{ label: 'Close' }], { sheet: true });
      return;
    }
    var m = openModal('New project from template',
      '<div id="tpl-list"></div>', [{ label: 'Cancel' }], { sheet: true });
    var box = $('#tpl-list', m);
    tpls.forEach(function (tpl) {
      var row = document.createElement('div');
      row.className = 'list-item card';
      row.innerHTML = '<span class="type-ic">🗂</span><span class="grow">' +
        '<span class="t">' + esc(tpl.name) + '</span><br><span class="meta">' +
        (tpl.elements || []).length + ' elements · saved ' + fmtDate(tpl.created) +
        '</span></span>' +
        '<button class="small primary" data-use="1">Use</button>' +
        '<button class="small danger" data-del="1">Delete</button>';
      $('[data-use]', row).addEventListener('click', function () {
        closeModal();
        promptDlg('New project', 'Project name', tpl.project.name || tpl.name,
          { okLabel: 'Create project' }).then(function (v) {
            if (v == null || !v.trim()) return;
            instantiateTemplate(tpl.id, v.trim());
          });
      });
      $('[data-del]', row).addEventListener('click', function () {
        confirmDlg('Delete template', 'Delete template “' + tpl.name +
          '”? Projects already created from it are untouched.', 'Delete template')
          .then(function (yes) {
            if (!yes) return;
            ws().templates = templatesList().filter(function (t) { return t.id !== tpl.id; });
            MPStore.touch();
            closeModal(); templatePickerDlg();
          });
      });
      box.appendChild(row);
    });
  }

  /* ---- (29) Element backlinks ("Referenced by") ----
     Computed on open by scanning the workspace; no stored index.
     Covers checklist/timeline/print-log reference chips, sketch
     dimension bindings and parametric measurement refs (formula
     rows, BoM quantities, dimension stamps), BoM rows pointing at
     the element, and additive source links (OCR note, voice
     transcript source). */
  function computeBacklinks(el) {
    var out = [], seen = {};
    function add(src, why) {
      if (!src || src.id === el.id) return;
      var key = src.id + '|' + why;
      if (seen[key]) return;
      seen[key] = 1;
      out.push({ element: src, why: why });
    }
    var rowNames = [];
    if (el.type === 'measurement') {
      rowNames = (el.data.rows || []).map(function (r) {
        return { bare: MPFormula.normKey(r.name),
          full: MPFormula.normKey(el.title + '.' + r.name), name: r.name };
      });
    }
    function formulaHits(expr) {
      if (!rowNames.length || !expr) return null;
      var refs = MPFormula.extractRefs(String(expr).replace(/^=/, ''));
      for (var i = 0; i < refs.length; i++) {
        var k = MPFormula.normKey(refs[i]);
        for (var j = 0; j < rowNames.length; j++) {
          if (k === rowNames[j].bare || k === rowNames[j].full) return rowNames[j].name;
        }
      }
      return null;
    }
    var myItemIds = {};
    if (el.type === 'sketch') {
      (el.data.layers || []).forEach(function (lay) {
        (lay.items || []).forEach(function (it) { if (it.id) myItemIds[it.id] = 1; });
      });
    }
    allElements().forEach(function (e) {
      var d = e.data || {};
      var refHolders = e.type === 'checklist' ? (d.items || [])
        : (e.type === 'timeline' || e.type === 'printlog') ? (d.entries || [])
        : [];
      refHolders.forEach(function (it) {
        if ((it.refs || []).indexOf(el.id) >= 0) {
          add(e, TYPES[e.type].label + ' item “' +
            String(it.text || it.notes || '').slice(0, 40) + '” references it');
        }
      });
      if (d.sourceId === el.id) add(e, 'Created from it (extracted text)');
      if (d.ocrNoteId === el.id) add(e, 'Its extracted-text note');
      if (e.type === 'measurement') {
        (d.rows || []).forEach(function (r) {
          var hit = formulaHits(r.value);
          if (hit && !(e.id === el.id && MPFormula.normKey(r.name) === MPFormula.normKey(hit))) {
            add(e, 'Formula for ' + r.name + ' uses ' + hit);
          }
        });
      } else if (e.type === 'bom') {
        (d.rows || []).forEach(function (r, i) {
          var hit = formulaHits(r.qty);
          if (hit) add(e, 'BoM row “' + (r.item || ('#' + (i + 1))) +
            '” quantity uses ' + hit);
          if (r.refId === el.id || r.link === el.id ||
              (r.link && String(r.link).indexOf(el.id) >= 0)) {
            add(e, 'BoM row “' + (r.item || ('#' + (i + 1))) + '” links to it');
          }
        });
      } else if (e.type === 'sketch') {
        (d.layers || []).forEach(function (lay) {
          (lay.items || []).forEach(function (it) {
            if (it.kind === 'dim' && it.ref) {
              var k = MPFormula.normKey(it.ref);
              rowNames.forEach(function (rn) {
                if (k === rn.bare || k === rn.full) {
                  add(e, 'Dimension stamp uses ' + rn.name);
                }
              });
            }
            if (it.kind === 'dim' && it.boundId && myItemIds[it.boundId]) {
              add(e, 'Dimension is bound to an item in it');
            }
          });
        });
      } else if (e.type === 'reference' || e.type === 'link') {
        var hay = String(d.url || '') + '\n' + String(d.text || d.note || '');
        if (hay.indexOf(el.id) >= 0) add(e, TYPES[e.type].label + ' points at it');
      }
    });
    return out;
  }

  /* ---- (31) Print-log quick-add ----
     Audit: no print-log/filament structure existed (only the
     filament cost calculator), so this is a new additive element
     type with entries {at, result, filament, grams, notes}. */
  function printLogFor(home, create) {
    var found = allElements().filter(function (e) {
      return e.type === 'printlog' && e.home === home;
    })[0];
    if (found || !create) return found || null;
    var el = createElement('printlog', home, { title: 'Print log' });
    return el;
  }
  function addPrintLogEntry(home, entry) {
    var el = printLogFor(home, true);
    el.data.entries = el.data.entries || [];
    var rec = {
      id: MPStore.uid('row'), at: entry.at || MPStore.nowISO(),
      result: entry.result === 'fail' ? 'fail' : 'success',
      filament: entry.filament || '', grams: Number(entry.grams) || 0,
      notes: entry.notes || '', refs: []
    };
    el.data.entries.push(rec);
    touchEl(el);
    return { element: el, entry: rec };
  }
  function openPrintLogForm() {
    var pids = ws().projectOrder.filter(function (pid) { return ws().projects[pid]; });
    var m = openModal('Print log',
      '<label>Project</label><select id="pl-proj">' +
      '<option value="idea">No project (loose idea)</option>' +
      pids.map(function (pid) {
        return '<option value="' + pid + '">' + esc(ws().projects[pid].name) + '</option>';
      }).join('') + '</select>' +
      '<label>Result</label><div class="row">' +
      '<button class="small toggle-on" data-res="success" aria-pressed="true">✓ Success</button>' +
      '<button class="small" data-res="fail" aria-pressed="false">✗ Failed</button></div>' +
      '<label>Filament type</label><input type="text" id="pl-fil" placeholder="e.g. PLA, PETG, TPU">' +
      '<label>Filament used (grams)</label><input type="number" id="pl-grams" min="0" step="0.1" placeholder="0">' +
      '<label>Notes</label><textarea id="pl-notes" rows="3" placeholder="Settings, what happened…"></textarea>',
      [
        { label: 'Cancel' },
        { label: 'Add to print log', cls: 'primary', onClick: function () {
            var home = $('#pl-proj', m).value;
            var res = addPrintLogEntry(home, {
              result: result, filament: $('#pl-fil', m).value.trim(),
              grams: $('#pl-grams', m).value, notes: $('#pl-notes', m).value.trim()
            });
            haptic('confirm');
            toast('Print log entry added.');
            openElement(res.element.id); minimisePanes(); renderPanel();
          } }
      ], { sheet: true });
    var result = 'success';
    $$('[data-res]', m).forEach(function (b) {
      b.addEventListener('click', function () {
        result = b.getAttribute('data-res');
        $$('[data-res]', m).forEach(function (x) {
          var on = x === b;
          x.classList.toggle('toggle-on', on);
          x.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
      });
    });
  }

  /* ---- (32) Sketch shape cleanup on lift ----
     Simple geometric recognition, off by default: straightness
     (max deviation from the chord) for lines, closure + corner
     count + radial variance to separate rectangles from circles.
     Anything ambiguous stays a freehand stroke. The recognised
     shape replaces the stroke item (same colour/width); the
     existing pushUndo before the stroke makes it undoable. */
  function recognizeStrokeShape(points, color, width) {
    var pts = (points || []).filter(function (p) {
      return p && isFinite(p[0]) && isFinite(p[1]);
    });
    if (pts.length < 4) return null;
    var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    var pathLen = 0, i;
    pts.forEach(function (p, idx) {
      x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]);
      x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]);
      if (idx) pathLen += Math.hypot(p[0] - pts[idx - 1][0], p[1] - pts[idx - 1][1]);
    });
    var bw = x1 - x0, bh = y1 - y0, diag = Math.hypot(bw, bh);
    if (diag < 24 || pathLen < 24) return null;
    var first = pts[0], last = pts[pts.length - 1];
    var closure = Math.hypot(last[0] - first[0], last[1] - first[1]);
    var closed = closure < Math.max(14, diag * 0.22);
    if (!closed) {
      // Line: chord long relative to path, small deviation.
      var chord = closure;
      if (chord < diag * 0.82 || pathLen > chord * 1.18) return null;
      var dx = last[0] - first[0], dy = last[1] - first[1];
      var maxDev = 0;
      pts.forEach(function (p) {
        var dev = Math.abs((p[0] - first[0]) * dy - (p[1] - first[1]) * dx) / chord;
        if (dev > maxDev) maxDev = dev;
      });
      if (maxDev > Math.max(5, chord * 0.055)) return null;
      return { kind: 'shape', shape: 'line', x: first[0], y: first[1],
        w: dx, h: dy, color: color, width: width };
    }
    // Closed: resample by arc length, then corner/radial tests.
    var N = 48, samples = [], target = 0, acc = 0, seg = 1;
    for (i = 0; i < N; i++) {
      target = pathLen * i / N;
      while (seg < pts.length - 1) {
        var segLen = Math.hypot(pts[seg][0] - pts[seg - 1][0],
          pts[seg][1] - pts[seg - 1][1]);
        if (acc + segLen >= target) break;
        acc += segLen; seg++;
      }
      var a = pts[seg - 1], b = pts[seg];
      var sl = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      var t = Math.min(1, Math.max(0, (target - acc) / sl));
      samples.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
    var cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    var radii = samples.map(function (p) {
      // Normalised radius: 1.0 on the bbox ellipse.
      var nx = bw ? (p[0] - cx) / (bw / 2) : 0;
      var ny = bh ? (p[1] - cy) / (bh / 2) : 0;
      return Math.hypot(nx, ny);
    });
    var meanR = radii.reduce(function (s, r) { return s + r; }, 0) / N;
    var varR = radii.reduce(function (s, r) { return s + (r - meanR) * (r - meanR); }, 0) / N;
    var cvR = meanR ? Math.sqrt(varR) / meanR : 1;
    // Corners: direction change over a +-3 sample window.
    var corners = 0, cornerIdx = [];
    for (i = 0; i < N; i++) {
      var p0 = samples[(i - 3 + N) % N], p1 = samples[i], p2 = samples[(i + 3) % N];
      var v1x = p1[0] - p0[0], v1y = p1[1] - p0[1];
      var v2x = p2[0] - p1[0], v2y = p2[1] - p1[1];
      var m1 = Math.hypot(v1x, v1y), m2 = Math.hypot(v2x, v2y);
      if (!m1 || !m2) continue;
      var cos = (v1x * v2x + v1y * v2y) / (m1 * m2);
      if (cos < 0.55) { // > ~57 degrees of turn
        if (!cornerIdx.length || i - cornerIdx[cornerIdx.length - 1] > 4) {
          corners++; cornerIdx.push(i);
        }
      }
    }
    var aspect = bw && bh ? Math.max(bw, bh) / Math.min(bw, bh) : 99;
    // Rectangle: ~4 corners and points hug the bbox perimeter.
    var perimFit = samples.filter(function (p) {
      var dEdge = Math.min(p[0] - x0, x1 - p[0], p[1] - y0, y1 - p[1]);
      return dEdge < diag * 0.07;
    }).length / N;
    if (corners >= 3 && corners <= 5 && perimFit > 0.72 && aspect < 4) {
      return { kind: 'shape', shape: 'rectangle', x: x0, y: y0,
        w: bw, h: bh, color: color, width: width };
    }
    if (cvR < 0.16 && corners <= 2 && aspect < 2.2 && meanR > 0.8 && meanR < 1.15) {
      return { kind: 'shape', shape: 'circle', x: x0, y: y0,
        w: bw, h: bh, color: color, width: width };
    }
    return null;
  }

  /* ---- (27) Project PDF export ----
     Hand-rolled minimal PDF writer (no vendored library: jsPDF
     would add ~350 KB for text + JPEG embedding this does in
     ~200 lines). Helvetica text, DCTDecode JPEG images: sketches
     rasterised from their items, photo assets embedded (JPEG
     directly, other formats re-encoded through a canvas).
     Multi-page, title page, then sections grouped by element
     type. Downloads through the existing downloadBlob path
     (shell saveDownload / web blob). */
  function pdfEscapeText(s) {
    return String(s == null ? '' : s)
      .replace(/[^\x20-\x7E\xA0-\xFF]/g, '?')
      .replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  }
  function wrapPdfText(text, maxChars) {
    var out = [];
    String(text == null ? '' : text).split('\n').forEach(function (para) {
      var words = para.split(/\s+/).filter(Boolean);
      if (!words.length) { out.push(''); return; }
      var line = '';
      words.forEach(function (w) {
        while (w.length > maxChars) {
          if (line) { out.push(line); line = ''; }
          out.push(w.slice(0, maxChars)); w = w.slice(maxChars);
        }
        if (line && line.length + 1 + w.length > maxChars) {
          out.push(line); line = w;
        } else line = line ? line + ' ' + w : w;
      });
      if (line) out.push(line);
    });
    return out;
  }
  function sketchJpeg(el) {
    // Rasterise sketch items (strokes/shapes/text/labels/dims) on
    // white paper, fitted to the items' bounding box.
    try {
      var items = [];
      (el.data.layers || []).forEach(function (lay) {
        if (lay.visible === false) return;
        (lay.items || []).forEach(function (it) { items.push(it); });
      });
      var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      var grow = function (x, y) {
        x0 = Math.min(x0, x); y0 = Math.min(y0, y);
        x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      };
      items.forEach(function (it) {
        if (it.kind === 'stroke') (it.points || []).forEach(function (p) { grow(p[0], p[1]); });
        else if (typeof it.x === 'number') {
          grow(it.x, it.y); grow(it.x + (it.w || 60), it.y + (it.h || 20));
        }
      });
      if (!isFinite(x0)) { x0 = 0; y0 = 0; x1 = 960; y1 = 660; }
      var pad = 24; x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
      var scale = Math.min(1400 / (x1 - x0), 1000 / (y1 - y0), 2);
      var cv = document.createElement('canvas');
      cv.width = Math.max(2, Math.round((x1 - x0) * scale));
      cv.height = Math.max(2, Math.round((y1 - y0) * scale));
      var c = cv.getContext('2d');
      c.fillStyle = '#ffffff'; c.fillRect(0, 0, cv.width, cv.height);
      c.setTransform(scale, 0, 0, scale, -x0 * scale, -y0 * scale);
      items.forEach(function (it) {
        c.save();
        if (it.kind === 'stroke') {
          c.strokeStyle = it.color || '#2b2f36';
          c.lineWidth = it.width || 3;
          c.lineJoin = 'round'; c.lineCap = 'round';
          c.beginPath();
          (it.points || []).forEach(function (p, i) {
            if (i === 0) c.moveTo(p[0], p[1]); else c.lineTo(p[0], p[1]);
          });
          c.stroke();
        } else if (it.kind === 'shape') {
          c.strokeStyle = it.color || '#2b2f36';
          c.lineWidth = it.width || 2;
          c.beginPath();
          if (it.shape === 'rectangle') c.rect(it.x, it.y, it.w, it.h);
          else if (it.shape === 'circle') {
            c.ellipse(it.x + it.w / 2, it.y + it.h / 2,
              Math.abs(it.w / 2), Math.abs(it.h / 2), 0, 0, 7);
          } else if (it.shape === 'line') {
            c.moveTo(it.x, it.y); c.lineTo(it.x + it.w, it.y + it.h);
          } else c.rect(it.x, it.y, it.w, it.h);
          c.stroke();
        } else if (it.kind === 'text' || it.kind === 'label') {
          c.fillStyle = it.color || '#2b2f36';
          c.font = (it.size || 14) + 'px sans-serif';
          String(it.text || '').split('\n').forEach(function (ln, i) {
            c.fillText(ln, it.x, it.y + (i + 1) * (it.size || 14) * 1.25);
          });
        } else if (it.kind === 'dim') {
          c.strokeStyle = '#2b2f36'; c.lineWidth = 1.2;
          c.beginPath();
          c.moveTo(it.x, it.y); c.lineTo(it.x + (it.w || 0), it.y + (it.h || 0));
          c.stroke();
          if (it.value || it.ref) {
            c.fillStyle = '#2b2f36'; c.font = '12px sans-serif';
            c.fillText(String(it.value || it.ref), it.x, it.y - 4);
          }
        }
        c.restore();
      });
      var url = cv.toDataURL('image/jpeg', 0.85);
      var m = /^data:image\/jpeg;base64,(.+)$/.exec(url || '');
      if (!m) return null;
      var bin = atob(m[1]), bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      if (bytes[0] !== 0xFF || bytes[1] !== 0xD8) return null;
      return { bytes: bytes, w: cv.width, h: cv.height };
    } catch (e) { return null; }
  }
  function imageAssetJpeg(el) {
    return MPStore.readAsset(el).then(function (blob) {
      if (!blob) return null;
      return new Promise(function (res) {
        var url;
        try { url = URL.createObjectURL(blob); } catch (e) { res(null); return; }
        var img = new Image();
        img.onload = function () {
          try {
            var scale = Math.min(1, 1400 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
            var cv = document.createElement('canvas');
            cv.width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
            cv.height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
            var cx = cv.getContext('2d');
            cx.fillStyle = '#ffffff'; cx.fillRect(0, 0, cv.width, cv.height);
            cx.drawImage(img, 0, 0, cv.width, cv.height);
            var du = cv.toDataURL('image/jpeg', 0.85);
            URL.revokeObjectURL(url);
            var m = /^data:image\/jpeg;base64,(.+)$/.exec(du || '');
            if (!m) { res(null); return; }
            var bin = atob(m[1]), bytes = new Uint8Array(bin.length);
            for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            res(bytes[0] === 0xFF && bytes[1] === 0xD8
              ? { bytes: bytes, w: cv.width, h: cv.height } : null);
          } catch (e) { URL.revokeObjectURL(url); res(null); }
        };
        img.onerror = function () { URL.revokeObjectURL(url); res(null); };
        img.src = url;
      });
    }).catch(function () { return null; });
  }
  function elementPdfLines(el) {
    var d = el.data || {}, lines = [];
    var push = function (t) { lines.push(t); };
    if (el.description) push(el.description);
    switch (el.type) {
      case 'note': push(d.text || ''); break;
      case 'link': push(d.url || ''); if (d.note) push(d.note); break;
      case 'reference':
        if (d.url) push(d.url);
        push(d.text || ''); break;
      case 'code': push('Language: ' + (d.language || '')); push(d.code || ''); break;
      case 'checklist':
        (d.items || []).forEach(function (it) {
          push((it.done ? '[x] ' : '[ ] ') + it.text +
            (it.due ? '  (due ' + it.due + ')' : ''));
        });
        break;
      case 'timeline':
        (d.entries || []).slice().sort(function (a, b) {
          return String(a.date).localeCompare(String(b.date));
        }).forEach(function (en) {
          push(en.date + (en.time ? ' ' + en.time : '') + '  ' + en.text +
            (en.due ? '  (due ' + en.due + ')' : ''));
        });
        break;
      case 'bom':
        (d.rows || []).forEach(function (r) {
          push('- ' + (r.item || '') + '  x' + (r.qty || '') +
            (r.price !== '' && r.price != null ? '  $' + r.price : '') +
            '  [' + (r.status || '') + ']' +
            (r.barcode ? '  barcode ' + r.barcode : '') +
            (r.note ? '  — ' + r.note : '') +
            (r.link ? '  ' + r.link : ''));
        });
        break;
      case 'measurement': {
        var ctx = computeMeasurements();
        var results = ctx.tables[el.id] || {};
        (d.rows || []).forEach(function (r) {
          var res = results[MPFormula.normKey(r.name)] || {};
          push(r.name + ' = ' + r.value + (r.unit ? ' ' + r.unit : '') +
            (res.error ? '  (error: ' + res.error + ')'
              : '  -> ' + MPFormula.fmt(res.value) + (r.unit ? ' ' + r.unit : '')) +
            (r.note ? '  — ' + r.note : ''));
        });
        break;
      }
      case 'asset':
        push('File: ' + (d.fileName || '(none)') +
          (d.fileSize ? ' (' + fmtBytes(d.fileSize) + ')' : ''));
        if (d.kind === 'voice') {
          push('Voice note' + (d.durationMs
            ? ', ' + Math.round(d.durationMs / 1000) + ' seconds' : '') +
            ' — audio is not embedded in this PDF.');
          if (d.transcript) push('Transcript: ' + d.transcript);
        }
        break;
      case 'model3d':
        push('Model file: ' + (d.fileName || '(none)') +
          (d.fileSize ? ' (' + fmtBytes(d.fileSize) + ')' : '') +
          ' — 3D models are not embedded in this PDF.');
        if (d.note) push(d.note);
        break;
      case 'printlog':
        (d.entries || []).forEach(function (en) {
          push(String(en.at || '').slice(0, 10) + '  ' +
            (en.result === 'fail' ? 'FAILED' : 'Success') +
            (en.filament ? '  ' + en.filament : '') +
            (en.grams ? '  ' + en.grams + ' g' : '') +
            (en.notes ? '  — ' + en.notes : ''));
        });
        break;
      case 'sketch':
        push('Sketch image on the following page area.');
        break;
    }
    return lines;
  }
  function buildProjectPdf(pid) {
    var pr = ws().projects[pid];
    if (!pr) return Promise.reject(new Error('No such project.'));
    var els = allElements().filter(function (e) { return e.home === pid; });
    // Preload images (sketch rasters are synchronous canvas work).
    var images = {}; // eid -> {bytes,w,h}
    var chain = Promise.resolve();
    els.forEach(function (el) {
      if (el.type === 'sketch') {
        var sj = sketchJpeg(el);
        if (sj) images[el.id] = sj;
      } else if (isImageAsset(el)) {
        chain = chain.then(function () {
          return imageAssetJpeg(el).then(function (ij) {
            if (ij) images[el.id] = ij;
          });
        });
      }
    });
    return chain.then(function () {
      // Flow layout: A4-ish Letter page, 612x792 pt, 48 pt margins.
      var PW = 612, PH = 792, M = 48, CW = PW - M * 2;
      var pages = []; // {ops: [string], imgs: [{name, img, x,y,w,h}]}
      var page = null, y = 0;
      function newPage() {
        page = { ops: [], imgs: [] };
        pages.push(page);
        y = PH - M;
      }
      function ensure(space) { if (y - space < M) newPage(); }
      function textLine(str, size, bold, gapAfter) {
        ensure(size + 6);
        y -= size;
        page.ops.push('BT /' + (bold ? 'F2' : 'F1') + ' ' + size +
          ' Tf ' + M + ' ' + Math.round(y) + ' Td (' +
          pdfEscapeText(str) + ') Tj ET');
        y -= (gapAfter == null ? 4 : gapAfter);
      }
      function para(str, size, bold) {
        var maxChars = Math.floor(CW / (size * 0.52));
        wrapPdfText(str, maxChars).forEach(function (ln) {
          textLine(ln, size, bold, 3);
        });
      }
      function imageBlock(img) {
        var w = Math.min(CW, img.w);
        var h = w * img.h / img.w;
        if (h > PH - M * 2 - 60) { h = PH - M * 2 - 60; w = h * img.w / img.h; }
        ensure(h + 10);
        y -= h;
        page.imgs.push({ img: img, x: M, y: y, w: w, h: h });
        y -= 10;
      }
      // Title page.
      newPage();
      y -= 120;
      para(pr.name, 28, true);
      para('Maker Place project export', 13, false);
      para('Status: ' + (pr.status || '') +
        (pr.nextAction ? '   Next: ' + pr.nextAction : ''), 11, false);
      if (pr.description) para(pr.description, 11, false);
      para(els.length + ' elements · exported ' +
        new Date().toISOString().slice(0, 10), 11, false);
      // Sections grouped by element type, in TYPES order.
      Object.keys(TYPES).forEach(function (type) {
        var group = els.filter(function (e) { return e.type === type; })
          .sort(function (a, b) { return a.title.localeCompare(b.title); });
        if (!group.length) return;
        newPage();
        para(TYPES[type].label + (group.length > 1 ? 's' : ''), 18, true);
        group.forEach(function (el) {
          ensure(70);
          para(el.title + '  (' + el.version + ' · ' + el.status + ')', 13, true);
          elementPdfLines(el).forEach(function (ln) { para(ln, 10.5, false); });
          if (images[el.id]) imageBlock(images[el.id]);
          y -= 8;
        });
      });
      // Assemble objects: 1 catalog, 2 pages, 3/4 fonts, then per
      // page: page obj, content obj, image objs.
      var objects = []; // {body: string|Uint8Array, stream?: Uint8Array}
      function addObj(body, stream) {
        objects.push({ body: body, stream: stream || null });
        return objects.length; // 1-based object number
      }
      var catalogId = 1, pagesId = 2, fontId = 3, boldId = 4;
      objects.length = 4;
      var pageIds = [];
      pages.forEach(function (pg, pi) {
        var imgNames = {};
        var xobjects = [];
        pg.imgs.forEach(function (im, ii) {
          var name = 'Im' + pi + '_' + ii;
          var oid = addObj('<< /Type /XObject /Subtype /Image /Width ' +
            im.img.w + ' /Height ' + im.img.h +
            ' /ColorSpace /DeviceRGB /BitsPerComponent 8 ' +
            '/Filter /DCTDecode /Length ' + im.img.bytes.length + ' >>',
            im.img.bytes);
          imgNames[name] = oid;
          xobjects.push('/' + name + ' ' + oid + ' 0 R');
          im.name = name;
        });
        var content = pg.ops.slice();
        pg.imgs.forEach(function (im) {
          content.push('q ' + Math.round(im.w) + ' 0 0 ' + Math.round(im.h) +
            ' ' + Math.round(im.x) + ' ' + Math.round(im.y) +
            ' cm /' + im.name + ' Do Q');
        });
        content.push('BT /F1 9 Tf ' + M + ' 28 Td (' +
          pdfEscapeText(pr.name + ' — page ' + (pi + 1) + ' of ' + pages.length) +
          ') Tj ET');
        var contentBytes = new Uint8Array(content.join('\n').split('')
          .map(function (ch) { return ch.charCodeAt(0) & 0xFF; }));
        var contentId = addObj('<< /Length ' + contentBytes.length + ' >>',
          contentBytes);
        var pageId = addObj('<< /Type /Page /Parent ' + pagesId + ' 0 R ' +
          '/MediaBox [0 0 ' + PW + ' ' + PH + '] /Contents ' + contentId +
          ' 0 R /Resources << /Font << /F1 ' + fontId + ' 0 R /F2 ' +
          boldId + ' 0 R >>' +
          (xobjects.length ? ' /XObject << ' + xobjects.join(' ') + ' >>' : '') +
          ' >> >>');
        pageIds.push(pageId);
      });
      objects[catalogId - 1] = { body: '<< /Type /Catalog /Pages ' +
        pagesId + ' 0 R >>', stream: null };
      objects[pagesId - 1] = { body: '<< /Type /Pages /Kids [' +
        pageIds.map(function (id) { return id + ' 0 R'; }).join(' ') +
        '] /Count ' + pageIds.length + ' >>', stream: null };
      objects[fontId - 1] = { body: '<< /Type /Font /Subtype /Type1 ' +
        '/BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', stream: null };
      objects[boldId - 1] = { body: '<< /Type /Font /Subtype /Type1 ' +
        '/BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>', stream: null };
      // Serialise with a byte-accurate xref table.
      var chunks = [], offsets = [0], pos = 0;
      function pushBytes(bytes) { chunks.push(bytes); pos += bytes.length; }
      function pushStr(s) {
        var b = new Uint8Array(s.length);
        for (var i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xFF;
        pushBytes(b);
      }
      pushStr('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
      objects.forEach(function (obj, idx) {
        offsets[idx + 1] = pos;
        pushStr((idx + 1) + ' 0 obj\n' + obj.body + '\n');
        if (obj.stream) {
          pushStr('stream\n');
          pushBytes(obj.stream);
          pushStr('\nendstream\n');
        }
        pushStr('endobj\n');
      });
      var xrefPos = pos;
      var xref = 'xref\n0 ' + (objects.length + 1) + '\n' +
        '0000000000 65535 f \n';
      for (var oi = 1; oi <= objects.length; oi++) {
        xref += ('0000000000' + offsets[oi]).slice(-10) + ' 00000 n \n';
      }
      xref += 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root ' +
        catalogId + ' 0 R >>\nstartxref\n' + xrefPos + '\n%%EOF\n';
      pushStr(xref);
      var total = chunks.reduce(function (s, c) { return s + c.length; }, 0);
      var out = new Uint8Array(total), at = 0;
      chunks.forEach(function (c) { out.set(c, at); at += c.length; });
      return out;
    });
  }
  function exportProjectPdf(pid) {
    var pr = ws().projects[pid];
    if (!pr) return;
    toast('Building PDF…');
    buildProjectPdf(pid).then(function (bytes) {
      var name = pr.name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') +
        '.pdf';
      downloadBlob(new Blob([bytes], { type: 'application/pdf' }), name);
      toast('PDF exported (' + fmtBytes(bytes.length) + ').');
    }).catch(function (e) { toast('PDF export failed: ' + e.message); });
  }

  /* Diagnostics/test surface for Stage C pure logic. */
  if (typeof window !== 'undefined') {
    window.MPStageC = {
      decodeBarcodePixels: decodeBarcodePixels,
      recognizeStrokeShape: recognizeStrokeShape,
      buildProjectPdf: buildProjectPdf,
      computeBacklinks: function (eid) {
        var el = getEl(eid);
        return el ? computeBacklinks(el).map(function (b) {
          return { eid: b.element.id, title: b.element.title, why: b.why };
        }) : [];
      },
      duplicateProject: duplicateProject,
      saveProjectAsTemplate: saveProjectAsTemplate,
      instantiateTemplate: instantiateTemplate,
      addPrintLogEntry: addPrintLogEntry,
      addBarcodeRow: addBarcodeRow,
      isOverdue: isOverdue,
      voiceRecordAvailable: voiceRecordAvailable
    };
  }


  /* ================= Stage D (items 33-42) =================
     Command palette, fill bucket, eyedropper, per-project colour
     palettes, ruler/angle, storage usage, image compression setting,
     history diff, shortcuts overlay, presentation mode. Data
     additions are additive (project.palette, settings.palette,
     settings.imageImport, sketch fill items as image items with a
     fill flag). Sketch-side tool handling lives in EDITORS.sketch;
     the pure logic + app-level UI lives here. */

  /* ---- (33) Command palette ---- */
  function fuzzyScore(query, text) {
    var q = String(query || '').toLowerCase().trim();
    var t = String(text || '').toLowerCase();
    if (!q) return 0;
    var ti = 0, score = 0, prevMatch = -2, firstAt = -1;
    for (var qi = 0; qi < q.length; qi++) {
      var ch = q[qi];
      if (ch === ' ') continue;
      var found = -1;
      for (var i = ti; i < t.length; i++) {
        if (t[i] === ch) { found = i; break; }
      }
      if (found < 0) return null;
      if (firstAt < 0) firstAt = found;
      score += 10;
      if (found === prevMatch + 1) score += 8;              // consecutive run
      if (found === 0 || /[\s\-_/·]/.test(t[found - 1])) score += 6; // word start
      score -= Math.min(6, found - ti);                     // gap penalty
      prevMatch = found;
      ti = found + 1;
    }
    score -= Math.min(10, firstAt);                         // late first hit
    score -= Math.min(8, Math.max(0, t.length - q.length) / 8);
    return score;
  }
  function currentProjectPid() {
    if (ui.mainView.kind === 'project') return ui.mainView.id;
    if (ui.mainView.kind === 'element') {
      var el = getEl(ui.mainView.id);
      if (el && el.home !== 'idea') return el.home;
    }
    return null;
  }
  function paletteEntries() {
    var pid = currentProjectPid();
    var entries = [];
    var act = function (id, label, sub, run) {
      entries.push({ kind: 'action', id: id, title: label, sub: sub || 'Action', run: run });
    };
    act('new-project', 'New project', 'Action', function () { newProjectFlow(null); });
    act('new-idea', 'New idea…', 'Action', function () {
      typePicker(function (t) {
        var el = createElement(t, 'idea'); openElement(el.id); minimisePanes();
      }, 'New idea');
    });
    act('new-note', 'New note idea', 'Action', function () { quickCapture('note'); });
    act('new-sketch', 'New sketch idea', 'Action', function () { quickCapture('sketch'); });
    act('capture-photo', 'Capture photo', 'Action', function () { createPhotoAsset('idea'); });
    act('print-log', 'Add print log entry', 'Action', function () { openPrintLogForm(); });
    act('templates', 'New project from template', 'Action', function () { templatePickerDlg(); });
    act('go-home', 'Go home', 'Action', function () { goHome(); });
    act('open-settings', 'Open settings', 'Action', function () { openPanel('settings'); });
    act('find', 'Find in workspace', 'Action · Ctrl+F', function () { openFind(); });
    act('shortcuts', 'Keyboard shortcuts', 'Action · ?', function () { openShortcuts(); });
    act('present', pid ? 'Present project' : 'Present current element', 'Action',
      function () { startPresentation(); });
    act('backup', 'Backup snapshot (zip)', 'Action · export', function () { backupZip(); });
    if (pid) {
      act('export-project', 'Export project zip', 'Action · export',
        function () { exportProject(pid); });
      act('export-pdf', 'Export project PDF', 'Action · export',
        function () { exportProjectPdf(pid); });
    }
    ws().projectOrder.forEach(function (p) {
      var pr = ws().projects[p];
      if (!pr) return;
      entries.push({ kind: 'project', pid: p, title: pr.name,
        sub: 'Project · ' + (pr.status || ''),
        run: function () { showProject(p); } });
    });
    allElements().forEach(function (el) {
      entries.push({ kind: 'element', eid: el.id, title: el.title,
        sub: homeLabel(el) + ' · ' + TYPES[el.type].label,
        search: el.title + ' ' + homeLabel(el) + ' ' + TYPES[el.type].label +
          ' ' + (el.tags || []).join(' '),
        run: function () { openElement(el.id); minimisePanes(); } });
    });
    return entries;
  }
  function filterPalette(query) {
    var q = String(query || '').trim();
    var all = paletteEntries();
    if (!q) {
      // Empty query: actions first, then most recent elements.
      var acts = all.filter(function (e) { return e.kind === 'action'; });
      var recent = ws().recent.map(getEl).filter(Boolean).slice(0, 8).map(function (el) {
        return all.filter(function (e) { return e.eid === el.id; })[0];
      }).filter(Boolean);
      return acts.concat(recent);
    }
    var scored = [];
    all.forEach(function (e) {
      var sTitle = fuzzyScore(q, e.title);
      var sSearch = fuzzyScore(q, e.search || (e.title + ' ' + e.sub));
      var s = null;
      if (sTitle != null) s = sTitle * 2 + 20;
      if (sSearch != null) s = Math.max(s == null ? -Infinity : s, sSearch);
      if (s != null && isFinite(s)) scored.push({ entry: e, score: s });
    });
    scored.sort(function (a, b) { return b.score - a.score; });
    return scored.slice(0, 30).map(function (x) { return x.entry; });
  }
  var paletteState = null; // {items, idx}
  function closeCommandPalette() {
    paletteState = null;
    var root = $('#search-root');
    if (root) root.innerHTML = '';
  }
  function openCommandPalette() {
    var root = $('#search-root');
    if (!root) return;
    root.innerHTML = '<div class="search-back"><div class="search-box pal-box" role="dialog" aria-label="Command palette">' +
      '<input type="search" id="pal-q" placeholder="Type a command, element or project…" ' +
      'style="width:100%" autocomplete="off" aria-label="Command palette">' +
      '<div id="pal-list" style="margin-top:0.5rem"></div>' +
      '<p class="muted pal-hint">↑↓ move · Enter open · Esc close</p></div></div>';
    var inp = $('#pal-q', root);
    paletteState = { items: [], idx: 0 };
    var drawList = function () {
      // Partial redraw: only the result list changes per keystroke.
      paletteState.items = filterPalette(inp.value);
      if (paletteState.idx >= paletteState.items.length) paletteState.idx = 0;
      var list = $('#pal-list', root);
      if (!paletteState.items.length) {
        list.innerHTML = '<p class="muted">No matches.</p>';
        return;
      }
      list.innerHTML = paletteState.items.map(function (e, i) {
        var ic = e.kind === 'action' ? '⌘' : e.kind === 'project' ? '🗂'
          : TYPES[(getEl(e.eid) || {}).type] ? TYPES[getEl(e.eid).type].icon : '•';
        return '<button class="pal-item' + (i === paletteState.idx ? ' active' : '') +
          '" data-pal-i="' + i + '"><span class="type-ic" aria-hidden="true">' + ic +
          '</span><span class="t">' + esc(e.title) + '</span>' +
          '<span class="meta muted">' + esc(e.sub) + '</span></button>';
      }).join('');
      $$('.pal-item', list).forEach(function (b) {
        b.addEventListener('click', function () {
          runPaletteEntry(paletteState.items[parseInt(b.getAttribute('data-pal-i'), 10)]);
        });
      });
      var actEl = $('.pal-item.active', list);
      if (actEl && actEl.scrollIntoView) actEl.scrollIntoView({ block: 'nearest' });
    };
    var runPaletteEntry = function (entry) {
      if (!entry) return;
      closeCommandPalette();
      entry.run();
    };
    paletteState.drawList = drawList;
    paletteState.run = runPaletteEntry;
    inp.addEventListener('input', function () { paletteState.idx = 0; drawList(); });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); closeCommandPalette(); }
      else if (e.key === 'ArrowDown') {
        e.preventDefault();
        paletteState.idx = Math.min(paletteState.items.length - 1, paletteState.idx + 1);
        drawList();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        paletteState.idx = Math.max(0, paletteState.idx - 1);
        drawList();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        runPaletteEntry(paletteState.items[paletteState.idx]);
      }
    });
    $('.search-back', root).addEventListener('click', function (e) {
      if (e.target === e.currentTarget) closeCommandPalette();
    });
    drawList();
    inp.focus();
  }

  /* ---- (41) Keyboard shortcuts overlay ---- */
  var SHORTCUTS = [
    ['Ctrl/⌘ + K', 'Command palette (actions, elements, projects)'],
    ['Ctrl/⌘ + F', 'Find in workspace'],
    ['Ctrl/⌘ + S', 'Save now'],
    ['Ctrl + Tab / Ctrl + Shift + Tab', 'Cycle open element tabs (Settings can hand this back to the browser)'],
    ['?', 'This shortcuts list'],
    ['Esc', 'Close dialog / palette / find bar; exit presentation; clear ruler points'],
    ['Enter / Shift + Enter', 'Next / previous match in Find; open the highlighted palette entry'],
    ['↑ / ↓', 'Move in the command palette; previous / next element in presentation'],
    ['→ / Space / Page Down', 'Next element in presentation'],
    ['← / Page Up', 'Previous element in presentation'],
    ['Delete / Backspace', 'Delete the selected sketch item(s)'],
    ['Ctrl/⌘ + C / Ctrl/⌘ + V', 'Copy / paste selected sketch item(s)']
  ];
  function openShortcuts() {
    openModal('Keyboard shortcuts',
      '<table class="grid shortcuts-table"><tbody>' +
      SHORTCUTS.map(function (s) {
        return '<tr><td><kbd>' + esc(s[0]) + '</kbd></td><td>' + esc(s[1]) + '</td></tr>';
      }).join('') + '</tbody></table>' +
      '<p class="muted">Shortcuts do not fire while typing in a text field, ' +
      'except Ctrl/⌘ combos. On phone and BOOX, use the search entry for the ' +
      'command palette and tap through presentation.</p>',
      [{ label: 'Close', cls: 'primary' }], { sheet: true });
  }
  function isTextFieldTarget(t) {
    return !!(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' ||
      t.tagName === 'SELECT' || t.isContentEditable));
  }

  /* ---- (36) Custom colour palettes (per project + workspace) ---- */
  function normalizeHex(c) {
    var s = String(c || '').trim().toLowerCase();
    var m = /^#([0-9a-f]{3})$/.exec(s);
    if (m) return '#' + m[1].split('').map(function (x) { return x + x; }).join('');
    return /^#[0-9a-f]{6}$/.test(s) ? s : null;
  }
  function paletteHolder(home) {
    // Returns {obj, isProject} where obj is the project or settings
    // object that carries .palette, or null for a missing project.
    if (home && home !== 'idea') {
      var pr = ws().projects[home];
      return pr ? { obj: pr, isProject: true } : null;
    }
    return { obj: ws().settings, isProject: false };
  }
  function paletteForHome(home) {
    var h = paletteHolder(home);
    var fallbackName = h && h.isProject
      ? ((ws().projects[home] || {}).name || 'Project') + ' palette'
      : 'Workspace palette';
    var pal = h && h.obj.palette;
    if (!pal || typeof pal !== 'object') return { name: fallbackName, colors: [] };
    return {
      name: typeof pal.name === 'string' && pal.name ? pal.name : fallbackName,
      colors: (Array.isArray(pal.colors) ? pal.colors : [])
        .map(normalizeHex).filter(Boolean)
    };
  }
  function ensurePalette(home) {
    var h = paletteHolder(home);
    if (!h) return null;
    if (!h.obj.palette || typeof h.obj.palette !== 'object') {
      h.obj.palette = paletteForHome(home);
    }
    if (!Array.isArray(h.obj.palette.colors)) h.obj.palette.colors = [];
    return h.obj.palette;
  }
  function addPaletteColor(home, color) {
    var hex = normalizeHex(color);
    var pal = ensurePalette(home);
    if (!hex || !pal) return false;
    if (pal.colors.indexOf(hex) >= 0) return false;
    pal.colors.push(hex);
    MPStore.touch();
    return true;
  }
  function removePaletteColor(home, color) {
    var hex = normalizeHex(color);
    var pal = ensurePalette(home);
    if (!hex || !pal) return false;
    var before = pal.colors.length;
    pal.colors = pal.colors.filter(function (c) { return normalizeHex(c) !== hex; });
    if (pal.colors.length === before) return false;
    MPStore.touch();
    return true;
  }
  function renamePalette(home, name) {
    var pal = ensurePalette(home);
    if (!pal || !String(name || '').trim()) return false;
    pal.name = String(name).trim().slice(0, 60);
    MPStore.touch();
    return true;
  }

  /* ---- (34/35) Fill + eyedropper pure pixel logic ---- */
  function hexToRgba(hex) {
    var n = normalizeHex(hex);
    if (!n) return [0, 0, 0, 255];
    var v = parseInt(n.slice(1), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255, 255];
  }
  function rgbaToHex(r, g, b) {
    var p = function (x) { return ('0' + Math.max(0, Math.min(255, Math.round(x))).toString(16)).slice(-2); };
    return '#' + p(r) + p(g) + p(b);
  }
  /* Flood fill in an RGBA buffer (mutated in place). A pixel joins
     the region when every channel is within `tolerance` of the SEED
     pixel (not of its neighbour, so gradients do not creep). Returns
     {count, bbox:{x,y,w,h}, touchesEdge} — touchesEdge is how the UI
     honestly reports a leak out of an open region. */
  function floodFillPixels(data, w, h, sx, sy, fill, tolerance, wantMask) {
    sx = Math.floor(sx); sy = Math.floor(sy);
    if (!(w > 0) || !(h > 0) || sx < 0 || sy < 0 || sx >= w || sy >= h) {
      return { count: 0, bbox: null, touchesEdge: false };
    }
    var tol = Math.max(0, Math.min(255, tolerance == null ? 32 : tolerance));
    var seedAt = (sy * w + sx) * 4;
    var sr = data[seedAt], sg = data[seedAt + 1], sb = data[seedAt + 2], sa = data[seedAt + 3];
    if (sr === fill[0] && sg === fill[1] && sb === fill[2] && sa === fill[3] && tol === 0) {
      return { count: 0, bbox: null, touchesEdge: false, already: true };
    }
    var seen = new Uint8Array(w * h);
    var stack = [sx, sy];
    var count = 0, x0 = sx, y0 = sy, x1 = sx, y1 = sy, touchesEdge = false;
    var matches = function (x, y) {
      var at = (y * w + x) * 4;
      return Math.abs(data[at] - sr) <= tol &&
        Math.abs(data[at + 1] - sg) <= tol &&
        Math.abs(data[at + 2] - sb) <= tol &&
        Math.abs(data[at + 3] - sa) <= Math.max(tol, 16);
    };
    while (stack.length) {
      var y = stack.pop(), x = stack.pop();
      // Scanline span expansion keeps the stack small on big regions.
      var lx = x;
      while (lx > 0 && !seen[y * w + lx - 1] && matches(lx - 1, y)) lx--;
      var rx = x;
      while (rx < w - 1 && !seen[y * w + rx + 1] && matches(rx + 1, y)) rx++;
      for (var cx = lx; cx <= rx; cx++) {
        if (seen[y * w + cx] || !matches(cx, y)) continue;
        seen[y * w + cx] = 1;
        var at2 = (y * w + cx) * 4;
        data[at2] = fill[0]; data[at2 + 1] = fill[1];
        data[at2 + 2] = fill[2]; data[at2 + 3] = fill[3];
        count++;
        if (cx < x0) x0 = cx; if (cx > x1) x1 = cx;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (cx === 0 || cyEdge(y, h) || cx === w - 1) touchesEdge = true;
        if (y > 0 && !seen[(y - 1) * w + cx] && matches(cx, y - 1)) stack.push(cx, y - 1);
        if (y < h - 1 && !seen[(y + 1) * w + cx] && matches(cx, y + 1)) stack.push(cx, y + 1);
      }
    }
    function cyEdge(yy, hh) { return yy === 0 || yy === hh - 1; }
    if (!count) return { count: 0, bbox: null, touchesEdge: false };
    var out = { count: count, touchesEdge: touchesEdge,
      bbox: { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } };
    if (wantMask) out.mask = seen; // exact reached set, for alpha-masking
    return out;
  }

  /* ---- (37) Ruler + angle pure math ---- */
  function rulerMeasure(pts, pxPerMm, unitMm) {
    var ppm = pxPerMm > 0 ? pxPerMm : 3;
    var step = (unitMm > 0 ? unitMm : 10) * ppm; // world units per grid square
    var legs = [];
    for (var i = 1; i < (pts || []).length; i++) {
      var dx = pts[i].x - pts[i - 1].x, dy = pts[i].y - pts[i - 1].y;
      var dist = Math.hypot(dx, dy);
      // Bearing: 0 = up (north on the sheet), clockwise.
      var bearing = (Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360;
      legs.push({ world: dist, mm: dist / ppm, grid: dist / step, bearing: bearing });
    }
    var angle = null;
    if (pts && pts.length >= 3) {
      var ax = pts[0].x - pts[1].x, ay = pts[0].y - pts[1].y;
      var bx = pts[2].x - pts[1].x, by = pts[2].y - pts[1].y;
      var la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
      if (la > 0 && lb > 0) {
        var cos = Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb)));
        angle = Math.acos(cos) * 180 / Math.PI;
      }
    }
    return { legs: legs, angleDeg: angle,
      totalMm: legs.reduce(function (s, l) { return s + l.mm; }, 0) };
  }
  function rulerReadout(pts, pxPerMm, unitMm) {
    if (!pts || !pts.length) return '';
    if (pts.length === 1) return 'Ruler: tap the second point';
    var m = rulerMeasure(pts, pxPerMm, unitMm);
    var parts = m.legs.map(function (l, i) {
      return (m.legs.length > 1 ? 'Leg ' + (i + 1) + ': ' : '') +
        l.mm.toFixed(1) + ' mm (' + l.grid.toFixed(2) + ' grid) · ' +
        Math.round(l.bearing) + '°';
    });
    if (m.angleDeg != null) parts.push('Angle ' + m.angleDeg.toFixed(1) + '°');
    if (pts.length === 2) parts.push('tap a third point for the angle');
    return parts.join(' · ');
  }

  /* ---- (39) Image compression setting ---- */
  function imageImportSettings() {
    var raw = (ws().settings && ws().settings.imageImport) || {};
    var maxDim = parseInt(raw.maxDim, 10);
    if (isNaN(maxDim)) maxDim = 2048;
    if (maxDim !== 0) maxDim = Math.max(256, Math.min(8192, maxDim));
    var quality = parseInt(raw.quality, 10);
    if (isNaN(quality)) quality = 88;
    quality = Math.max(40, Math.min(100, quality));
    return { maxDim: maxDim, quality: quality };
  }
  function pushImageImportSettings() {
    var b = mpBridge();
    if (b && typeof b.setImageImportSettings === 'function') {
      var s = imageImportSettings();
      try { b.setImageImportSettings(s.maxDim, s.quality); } catch (e) {}
    }
  }
  function setImageImportSettings(patch) {
    var cur = imageImportSettings();
    if (patch && patch.maxDim !== undefined) cur.maxDim = patch.maxDim;
    if (patch && patch.quality !== undefined) cur.quality = patch.quality;
    ws().settings.imageImport = cur;
    // Re-sanitise through the getter so stored values are always sane.
    ws().settings.imageImport = imageImportSettings();
    MPStore.touch();
    pushImageImportSettings();
    return ws().settings.imageImport;
  }
  function planImageResize(w, h, maxDim) {
    w = Math.max(1, Math.round(w) || 1); h = Math.max(1, Math.round(h) || 1);
    if (!maxDim || Math.max(w, h) <= maxDim) return { w: w, h: h, scaled: false };
    var s = maxDim / Math.max(w, h);
    return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)), scaled: true };
  }
  /* Web-side import compression. The Android shell already encoded
     camera/gallery/share images natively (same setting, pushed via
     the bridge); this covers web/desktop file picks, drag-drop and
     paste, and re-checks shell files harmlessly (already within the
     cap + JPEG at/below quality settings still re-encode only when
     scaled or quality < 100 and the source is not PNG). Any failure
     resolves the original file — an import never dies here. */
  function compressImageFile(file) {
    if (!file || !/^image\//.test(file.type || '')) return Promise.resolve(file);
    var cfg = imageImportSettings();
    return new Promise(function (resolve) {
      var url;
      try { url = URL.createObjectURL(file); } catch (e) { resolve(file); return; }
      var img = new Image();
      img.onload = function () {
        var nw = img.naturalWidth || img.width, nh = img.naturalHeight || img.height;
        var plan = planImageResize(nw, nh, cfg.maxDim);
        var isPng = file.type === 'image/png';
        var done = function (out) {
          try { URL.revokeObjectURL(url); } catch (e) {}
          resolve(out || file);
        };
        if (!nw || !nh) { done(file); return; }
        if (!plan.scaled && (isPng || cfg.quality >= 100)) { done(file); return; }
        try {
          var c = document.createElement('canvas');
          c.width = plan.w; c.height = plan.h;
          var cx = c.getContext('2d');
          if (!isPng) { cx.fillStyle = '#ffffff'; cx.fillRect(0, 0, plan.w, plan.h); }
          cx.drawImage(img, 0, 0, plan.w, plan.h);
          var type = isPng ? 'image/png' : 'image/jpeg';
          var finish = function (blob) {
            if (!blob) { done(file); return; }
            var name = String(file.name || 'image');
            if (type === 'image/jpeg') name = name.replace(/\.[^.]+$/, '') + '.jpg';
            try { blob = new File([blob], name, { type: type }); }
            catch (e) { blob.name = name; }
            done(blob);
          };
          if (c.toBlob) c.toBlob(finish, type, cfg.quality / 100);
          else done(file);
        } catch (e) { done(file); }
      };
      img.onerror = function () {
        try { URL.revokeObjectURL(url); } catch (e) {}
        resolve(file);
      };
      img.src = url;
    });
  }

  /* ---- (38) Storage usage ---- */
  function dataUrlBytes(u) {
    if (typeof u !== 'string') return 0;
    var comma = u.indexOf(',');
    var b64 = comma >= 0 ? u.slice(comma + 1) : u;
    var pad = /==$/.test(b64) ? 2 : /=$/.test(b64) ? 1 : 0;
    return Math.max(0, Math.floor(b64.length * 3 / 4) - pad);
  }
  function jsonBytes(obj) {
    try {
      var s = JSON.stringify(obj, function (k, v) {
        // Inline image payloads are counted decoded, separately.
        if ((k === 'dataUrl' || k === 'data') && typeof v === 'string' &&
            v.indexOf('data:') === 0) return '';
        return v;
      }) || '';
      try { return unescape(encodeURIComponent(s)).length; }
      catch (e) { return s.length; }
    } catch (e) { return 0; }
  }
  function computeStorageUsage(assetFiles) {
    var fileByHome = {}, fileByName = {};
    (assetFiles || []).forEach(function (a) {
      var size = typeof a.size === 'number' && a.size >= 0 ? a.size : 0;
      fileByHome[a.home] = (fileByHome[a.home] || 0) + size;
      fileByName[a.home + '/' + a.name] = size;
    });
    var buckets = {}; // home -> bucket
    var bucketFor = function (home) {
      if (!buckets[home]) {
        buckets[home] = { home: home,
          label: home === 'idea' ? 'Ideas'
            : ((ws().projects[home] || {}).name || 'Project'),
          elements: 0, jsonBytes: 0, inlineBytes: 0,
          fileBytes: fileByHome[home] || 0, bitmapCount: 0, bitmapBytes: 0,
          total: 0 };
      }
      return buckets[home];
    };
    ws().projectOrder.forEach(function (pid) { if (ws().projects[pid]) bucketFor(pid); });
    bucketFor('idea');
    var largest = [];
    var noteAsset = function (label, bytes, home) {
      if (bytes > 0) largest.push({ label: label, bytes: bytes, home: home });
    };
    allElements().forEach(function (el) {
      var b = bucketFor(el.home);
      b.elements++;
      b.jsonBytes += jsonBytes(el);
      var d = el.data || {};
      if (d.dataUrl) {
        var db = dataUrlBytes(d.dataUrl);
        b.inlineBytes += db;
        noteAsset(el.title + ' (' + (d.fileName || 'image') + ')', db, el.home);
      } else if (d.assetFile) {
        var fb = fileByName[el.home + '/' + d.assetFile];
        noteAsset(el.title + ' (' + (d.fileName || d.assetFile) + ')',
          fb != null ? fb : (d.fileSize || 0), el.home);
      } else if (d.fileSize) {
        noteAsset(el.title + ' (' + (d.fileName || 'file') + ')', d.fileSize, el.home);
      }
      (d.layers || []).forEach(function (lay) {
        (lay.items || []).forEach(function (it) {
          if (it.kind === 'image') {
            var ib = it.dataUrl ? dataUrlBytes(it.dataUrl)
              : (fileByName[el.home + '/' + it.assetFile] || 0);
            if (it.dataUrl) b.inlineBytes += ib;
            if (it.fill) { b.bitmapCount++; b.bitmapBytes += ib; }
            noteAsset(el.title + (it.fill ? ' (fill)' : ' (sketch image)'), ib, el.home);
          }
          if (it.kind === 'stroke' && it.bmp) {
            var bb = it.bmp.data ? dataUrlBytes(it.bmp.data)
              : (fileByName[el.home + '/' + it.bmp.file] || 0);
            if (it.bmp.data) b.inlineBytes += bb;
            b.bitmapCount++; b.bitmapBytes += bb;
            noteAsset(el.title + ' (ink bitmap)', bb, el.home);
          }
        });
      });
    });
    var otherBytes = jsonBytes(ws().settings) + jsonBytes(ws().trash || []) +
      jsonBytes(ws().templates || []);
    var total = otherBytes, bitmapCount = 0, bitmapBytes = 0;
    Object.keys(buckets).forEach(function (home) {
      var b = buckets[home];
      b.total = b.jsonBytes + b.inlineBytes + b.fileBytes;
      total += b.total;
      bitmapCount += b.bitmapCount; bitmapBytes += b.bitmapBytes;
    });
    largest.sort(function (a, b) { return b.bytes - a.bytes; });
    return {
      mode: S.mode, total: total, otherBytes: otherBytes,
      buckets: Object.keys(buckets).map(function (h) { return buckets[h]; })
        .sort(function (a, b) { return b.total - a.total; }),
      largest: largest.slice(0, 10),
      bitmapCount: bitmapCount, bitmapBytes: bitmapBytes,
      assetFileCount: (assetFiles || []).length
    };
  }
  function refreshStorageUsage() {
    if (S.mode !== 'folder') return Promise.resolve(computeStorageUsage([]));
    var homes = ['idea'].concat(ws().projectOrder.slice());
    return MPStore.listAssets(homes)
      .then(function (assets) { return computeStorageUsage(assets || []); })
      .catch(function () { return computeStorageUsage([]); });
  }
  function renderStorageSection(p) {
    var slot = $('#set-storage-slot', p);
    if (!slot) return;
    slot.innerHTML = '<h3>Storage usage</h3>' +
      '<p class="muted" id="storage-out">Measuring…</p>' +
      '<div id="storage-detail"></div>' +
      '<div class="row"><button class="small" id="storage-refresh">Refresh</button></div>';
    var draw = function () {
      refreshStorageUsage().then(function (u) {
        var out = $('#storage-out', slot), detail = $('#storage-detail', slot);
        if (!out || !detail || !document.contains(slot)) return;
        out.textContent = 'Total ≈ ' + fmtBytes(u.total) + ' (' +
          (u.mode === 'folder'
            ? 'folder files + element data; ' + u.assetFileCount + ' asset files'
            : 'browser storage estimate from inline data') + ') · ' +
          u.bitmapCount + ' ink/fill bitmap' + (u.bitmapCount === 1 ? '' : 's') +
          ' ≈ ' + fmtBytes(u.bitmapBytes) + ' · settings/trash/templates ≈ ' +
          fmtBytes(u.otherBytes) + '.';
        var rows = u.buckets.map(function (b) {
          return '<div class="storage-row"><span>' + esc(b.label) +
            ' <span class="muted">(' + b.elements + ' elements)</span></span>' +
            '<strong>' + fmtBytes(b.total) + '</strong></div>' +
            '<div class="muted storage-sub">data ' + fmtBytes(b.jsonBytes + b.inlineBytes) +
            (b.fileBytes ? ' · asset files ' + fmtBytes(b.fileBytes) : '') +
            (b.bitmapCount ? ' · bitmaps ' + b.bitmapCount + ' ≈ ' + fmtBytes(b.bitmapBytes) : '') +
            '</div>';
        }).join('');
        var big = u.largest.length
          ? '<p class="muted" style="margin:0.5rem 0 0.2rem">Largest assets</p>' +
            u.largest.map(function (a) {
              return '<div class="storage-row"><span>' + esc(a.label) + '</span>' +
                '<span>' + fmtBytes(a.bytes) + '</span></div>';
            }).join('')
          : '';
        detail.innerHTML = rows + big;
      }).catch(function () {
        var out = $('#storage-out', slot);
        if (out) out.textContent = 'Storage usage could not be measured.';
      });
    };
    $('#storage-refresh', slot).addEventListener('click', draw);
    draw(); // refresh on open
  }

  /* ---- (40) History diff ---- */
  function diffLines(oldText, newText) {
    var a = String(oldText || '').split('\n');
    var b = String(newText || '').split('\n');
    if (a.length === 1 && a[0] === '') a = [];
    if (b.length === 1 && b[0] === '') b = [];
    var added = [], removed = [], unchanged = 0;
    if (a.length > 300 || b.length > 300) {
      // Line-set fallback for very long bodies (bounded work).
      var inB = {}, inA = {};
      b.forEach(function (l) { inB[l] = (inB[l] || 0) + 1; });
      a.forEach(function (l) {
        if (inB[l]) { inB[l]--; unchanged++; } else removed.push(l);
      });
      a.forEach(function (l) { inA[l] = (inA[l] || 0) + 1; });
      b.forEach(function (l) {
        if (inA[l]) inA[l]--; else added.push(l);
      });
      return { added: added, removed: removed, unchanged: unchanged, fallback: true };
    }
    var dp = [];
    for (var i = 0; i <= a.length; i++) dp.push(new Array(b.length + 1).fill(0));
    for (var x = a.length - 1; x >= 0; x--) {
      for (var y = b.length - 1; y >= 0; y--) {
        dp[x][y] = a[x] === b[y] ? dp[x + 1][y + 1] + 1
          : Math.max(dp[x + 1][y], dp[x][y + 1]);
      }
    }
    var i2 = 0, j2 = 0;
    while (i2 < a.length && j2 < b.length) {
      if (a[i2] === b[j2]) { unchanged++; i2++; j2++; }
      else if (dp[i2 + 1][j2] >= dp[i2][j2 + 1]) removed.push(a[i2++]);
      else added.push(b[j2++]);
    }
    while (i2 < a.length) removed.push(a[i2++]);
    while (j2 < b.length) added.push(b[j2++]);
    return { added: added, removed: removed, unchanged: unchanged, fallback: false };
  }
  function elementDataCounts(type, d) {
    d = d || {};
    var out = {};
    if (type === 'note') {
      out.lines = String(d.text || '').split('\n').filter(Boolean).length;
      out.characters = String(d.text || '').length;
    } else if (type === 'checklist') {
      out.items = (d.items || []).length;
      out.done = (d.items || []).filter(function (i) { return i.done; }).length;
    } else if (type === 'timeline') out.entries = (d.entries || []).length;
    else if (type === 'bom' || type === 'measurement') out.rows = (d.rows || []).length;
    else if (type === 'printlog') out.entries = (d.entries || []).length;
    else if (type === 'code') out.lines = String(d.code || '').split('\n').length;
    else if (type === 'sketch') {
      out.layers = (d.layers || []).length;
      out.items = 0; out.strokes = 0; out.images = 0; out.fills = 0;
      (d.layers || []).forEach(function (lay) {
        (lay.items || []).forEach(function (it) {
          out.items++;
          if (it.kind === 'stroke') out.strokes++;
          if (it.kind === 'image') { out.images++; if (it.fill) out.fills++; }
        });
      });
    } else if (type === 'asset' || type === 'model3d') {
      out.fileBytes = d.fileSize || 0;
    }
    return out;
  }
  var DIFF_TEXT_FIELDS = {
    note: [['Text', 'text']], code: [['Code', 'code']],
    reference: [['Text', 'text'], ['URL', 'url']],
    link: [['URL', 'url'], ['Note', 'note']],
    asset: [['Transcript', 'transcript'], ['Note', 'note']],
    checklist: [], timeline: [], bom: [], measurement: [], sketch: [], printlog: []
  };
  function historyDiff(el, snapData, otherData) {
    var from = snapData || {}, to = otherData || el.data || {};
    var texts = (DIFF_TEXT_FIELDS[el.type] || []).map(function (f) {
      var d = diffLines(from[f[1]] || '', to[f[1]] || '');
      return { label: f[0], added: d.added, removed: d.removed, unchanged: d.unchanged };
    }).filter(function (t) { return t.added.length || t.removed.length; });
    // Row-list types: diff the human-readable row lines.
    var rowLines = function (d) {
      if (el.type === 'checklist') return (d.items || []).map(function (i) {
        return (i.done ? '[x] ' : '[ ] ') + (i.text || '') + (i.due ? ' (due ' + i.due + ')' : '');
      }).join('\n');
      if (el.type === 'timeline') return (d.entries || []).map(function (e) {
        return [e.date, e.time, e.text].filter(Boolean).join(' ');
      }).join('\n');
      if (el.type === 'bom') return (d.rows || []).map(function (r) {
        return [r.item, r.qty, r.price, r.status].join(' · ');
      }).join('\n');
      if (el.type === 'measurement') return (d.rows || []).map(function (r) {
        return [r.name, r.value, r.unit].filter(Boolean).join(' ');
      }).join('\n');
      if (el.type === 'printlog') return (d.entries || []).map(function (e) {
        return [e.date, e.filament, e.result].filter(Boolean).join(' · ');
      }).join('\n');
      return null;
    };
    var rlFrom = rowLines(from), rlTo = rowLines(to);
    if (rlFrom != null && rlTo != null && rlFrom !== rlTo) {
      var rd = diffLines(rlFrom, rlTo);
      texts.push({ label: 'Rows', added: rd.added, removed: rd.removed, unchanged: rd.unchanged });
    }
    var countsFrom = elementDataCounts(el.type, from);
    var countsTo = elementDataCounts(el.type, to);
    var counts = [];
    Object.keys(countsTo).concat(Object.keys(countsFrom)).forEach(function (k) {
      if (counts.some(function (c) { return c.label === k; })) return;
      counts.push({ label: k, from: countsFrom[k] || 0, to: countsTo[k] || 0 });
    });
    var scalars = [];
    ['template', 'unitMm', 'fileName', 'language'].forEach(function (k) {
      if (from[k] !== undefined && to[k] !== undefined && from[k] !== to[k]) {
        scalars.push({ label: k, from: String(from[k]), to: String(to[k]) });
      }
    });
    return { texts: texts, counts: counts, scalars: scalars,
      changed: !!(texts.length || scalars.length ||
        counts.some(function (c) { return c.from !== c.to; })) };
  }
  function openHistoryDiff(el, idx) {
    var snap = (el.history || [])[idx];
    if (!snap) return;
    var mode = 'current'; // or 'previous'
    var bodyHTML = function () {
      var other = mode === 'previous' && el.history[idx - 1]
        ? el.history[idx - 1].data : el.data;
      var otherLabel = mode === 'previous' && el.history[idx - 1]
        ? 'previous snapshot (' + fmtDate(el.history[idx - 1].at) + ')'
        : 'current content';
      var d = historyDiff(el, snap.data, other);
      var html = '<p class="muted">Snapshot “' + esc(snap.label || 'Snapshot') +
        '” · ' + fmtDate(snap.at) + ' → ' + esc(otherLabel) + '. ' +
        'Lines with − were in the snapshot; lines with + are in the ' +
        esc(mode === 'previous' ? 'previous snapshot' : 'current content') + '.</p>';
      if (!d.changed) html += '<p>No differences in the compared fields.</p>';
      d.scalars.forEach(function (s) {
        html += '<div class="diff-line"><span class="muted">' + esc(s.label) +
          ':</span> ' + esc(s.from) + ' → ' + esc(s.to) + '</div>';
      });
      if (d.counts.length) {
        html += '<div class="diff-counts">' + d.counts.map(function (c) {
          return '<span class="chip">' + esc(c.label) + ': ' + c.from +
            (c.from !== c.to ? ' → ' + c.to : '') + '</span>';
        }).join('') + '</div>';
      }
      d.texts.forEach(function (t) {
        html += '<h4>' + esc(t.label) + ' (+' + t.added.length +
          ' / −' + t.removed.length + ')</h4>';
        t.removed.slice(0, 60).forEach(function (l) {
          html += '<div class="diff-line diff-del">− ' + esc(l || '(blank)') + '</div>';
        });
        t.added.slice(0, 60).forEach(function (l) {
          html += '<div class="diff-line diff-add">+ ' + esc(l || '(blank)') + '</div>';
        });
        if (t.added.length > 60 || t.removed.length > 60) {
          html += '<p class="muted">…diff truncated for display.</p>';
        }
      });
      return html;
    };
    var m = openModal('History diff — ' + el.title,
      '<div class="row" id="hd-modes">' +
      '<button class="small toggle-on" data-hd="current">vs current</button>' +
      (idx > 0 ? '<button class="small" data-hd="previous">vs previous snapshot</button>' : '') +
      '</div><div id="hd-body">' + bodyHTML() + '</div>',
      [{ label: 'Close', cls: 'primary' }], { sheet: true });
    $$('#hd-modes [data-hd]', m).forEach(function (b) {
      b.addEventListener('click', function () {
        mode = b.getAttribute('data-hd');
        $$('#hd-modes [data-hd]', m).forEach(function (x) {
          x.classList.toggle('toggle-on', x === b);
        });
        $('#hd-body', m).innerHTML = bodyHTML(); // partial: body only
      });
    });
  }

  /* ---- (42) Presentation mode ---- */
  var presentState = null; // {eids, idx, pid}
  function presentListFor(pid) {
    var order = Object.keys(TYPES);
    return allElements().filter(function (e) { return e.home === pid; })
      .sort(function (a, b) {
        var d = order.indexOf(a.type) - order.indexOf(b.type);
        return d || a.title.localeCompare(b.title);
      });
  }
  function startPresentation(target) {
    var eids = [], idx = 0, pid = null;
    target = target || {};
    if (target.pid && ws().projects[target.pid]) {
      pid = target.pid;
      eids = presentListFor(pid).map(function (e) { return e.id; });
    } else {
      var eid = target.eid ||
        (ui.mainView.kind === 'element' ? ui.mainView.id : null);
      var el = eid ? getEl(eid) : null;
      if (el && el.home !== 'idea') {
        pid = el.home;
        eids = presentListFor(pid).map(function (e) { return e.id; });
        idx = Math.max(0, eids.indexOf(el.id));
      } else if (el) {
        eids = [el.id];
      } else if (currentProjectPid()) {
        pid = currentProjectPid();
        eids = presentListFor(pid).map(function (e) { return e.id; });
      }
    }
    if (!eids.length) { toast('Nothing to present here yet.'); return false; }
    presentState = { eids: eids, idx: idx, pid: pid };
    renderPresent();
    // Best-effort true fullscreen on desktop/web; the overlay is
    // already full-screen in the shell, and E Ink gets no animation.
    try {
      var rootEl = $('#present-root');
      if (rootEl && rootEl.requestFullscreen && !mpBridge()) {
        var p = rootEl.requestFullscreen();
        if (p && p.catch) p.catch(function () {});
      }
    } catch (e) {}
    return true;
  }
  function closePresentation() {
    presentState = null;
    var root = $('#present-root');
    if (root) root.remove();
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen();
      }
    } catch (e) {}
  }
  function presentStep(dir) {
    if (!presentState) return;
    var n = presentState.eids.length;
    presentState.idx = Math.max(0, Math.min(n - 1, presentState.idx + dir));
    renderPresent(); // partial: overlay body/header only
  }
  function presentBodyHTML(el) {
    var d = el.data || {};
    var escLines = function (t) {
      return esc(t || '').split('\n').map(function (l) {
        return l ? '<p>' + l + '</p>' : '';
      }).join('') || '<p class="muted">(empty)</p>';
    };
    switch (el.type) {
      case 'note': return '<div class="present-text">' + escLines(d.text) + '</div>';
      case 'checklist': return '<ul class="present-list">' + (d.items || []).map(function (i) {
        return '<li>' + (i.done ? '☑' : '☐') + ' ' + esc(i.text) +
          (i.due ? ' <span class="muted">(due ' + esc(i.due) + ')</span>' : '') + '</li>';
      }).join('') + '</ul>';
      case 'timeline': return '<ul class="present-list">' + (d.entries || []).slice()
        .sort(function (a, b) { return String(a.date).localeCompare(String(b.date)); })
        .map(function (e) {
          return '<li><strong>' + esc(e.date || '') + '</strong> ' + esc(e.text || '') + '</li>';
        }).join('') + '</ul>';
      case 'bom': return '<table class="grid"><thead><tr><th>Item</th><th>Qty</th>' +
        '<th>Price</th><th>Status</th></tr></thead><tbody>' + (d.rows || []).map(function (r) {
          return '<tr><td>' + esc(r.item) + '</td><td>' + esc(r.qty) + '</td><td>' +
            esc(r.price) + '</td><td>' + esc(r.status) + '</td></tr>';
        }).join('') + '</tbody></table>';
      case 'measurement': return '<table class="grid"><thead><tr><th>Name</th>' +
        '<th>Value</th><th>Unit</th></tr></thead><tbody>' + (d.rows || []).map(function (r) {
          return '<tr><td>' + esc(r.name) + '</td><td>' + esc(r.value) + '</td><td>' +
            esc(r.unit || '') + '</td></tr>';
        }).join('') + '</tbody></table>';
      case 'sketch': return '<canvas id="present-canvas" aria-label="Sketch"></canvas>';
      case 'asset':
        if (isImageAsset(el)) return '<div id="present-img" class="present-img muted">Loading image…</div>';
        return '<div class="present-text"><p>' + esc(d.fileName || 'File') + '</p>' +
          (d.transcript ? escLines(d.transcript) : '') + '</div>';
      case 'link': return '<div class="present-text"><p>' + esc(d.url || '') + '</p>' +
        escLines(d.note) + '</div>';
      case 'reference': return '<div class="present-text"><p class="muted">' +
        esc(d.url || '') + '</p>' + escLines(d.text) + '</div>';
      case 'code': return '<pre class="codeview present-code">' + esc(d.code || '') + '</pre>';
      case 'printlog': return '<ul class="present-list">' + (d.entries || []).map(function (e) {
        return '<li>' + esc([e.date, e.filament, e.result].filter(Boolean).join(' · ')) + '</li>';
      }).join('') + '</ul>';
      case 'model3d': return '<div class="present-text"><p>⬡ ' +
        esc(d.fileName || '3D model') + '</p>' + escLines(d.note) +
        '<p class="muted">Open the element to orbit the model.</p></div>';
      default: return '<p class="muted">' + esc(TYPES[el.type].label) + '</p>';
    }
  }
  function presentItemBBox(it) {
    if (it.kind === 'stroke') {
      var xs = (it.points || []).map(function (p) { return p[0]; });
      var ys = (it.points || []).map(function (p) { return p[1]; });
      if (!xs.length) return null;
      return { x: Math.min.apply(null, xs), y: Math.min.apply(null, ys),
        w: Math.max.apply(null, xs) - Math.min.apply(null, xs),
        h: Math.max.apply(null, ys) - Math.min.apply(null, ys) };
    }
    if (it.kind === 'label' || it.kind === 'text') {
      return { x: it.x || 0, y: (it.y || 0) - 16, w: 160, h: 40 };
    }
    return { x: Math.min(it.x || 0, (it.x || 0) + (it.w || 0)),
      y: Math.min(it.y || 0, (it.y || 0) + (it.h || 0)),
      w: Math.abs(it.w || 0), h: Math.abs(it.h || 0) };
  }
  function presentDrawSketch(canvas, el) {
    var d = el.data || {};
    var box = { x: 0, y: 0, w: 960, h: 660 }; // the sheet, fit-to-screen
    (d.layers || []).forEach(function (lay) {
      if (!lay.visible) return;
      (lay.items || []).forEach(function (it) {
        var b = presentItemBBox(it);
        if (!b) return;
        var x1 = Math.max(box.x + box.w, b.x + b.w), y1 = Math.max(box.y + box.h, b.y + b.h);
        box.x = Math.min(box.x, b.x); box.y = Math.min(box.y, b.y);
        box.w = x1 - box.x; box.h = y1 - box.y;
      });
    });
    var availW = Math.max(280, (canvas.parentNode && canvas.parentNode.clientWidth) || 960);
    var availH = Math.max(220, window.innerHeight - 170);
    var scale = Math.min(availW / box.w, availH / box.h);
    var dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(box.w * scale * dpr);
    canvas.height = Math.round(box.h * scale * dpr);
    canvas.style.width = Math.round(box.w * scale) + 'px';
    canvas.style.height = Math.round(box.h * scale) + 'px';
    var c = canvas.getContext('2d');
    c.setTransform(scale * dpr, 0, 0, scale * dpr, -box.x * scale * dpr, -box.y * scale * dpr);
    c.fillStyle = resolvedPaperColor();
    c.fillRect(box.x, box.y, box.w, box.h);
    var drawImageItem = function (it, src) {
      var img = new Image();
      img.onload = function () {
        if (!document.contains(canvas)) return;
        c.save();
        if (it.rot) {
          var cx = it.x + it.w / 2, cy = it.y + it.h / 2;
          c.translate(cx, cy); c.rotate(it.rot * Math.PI / 180); c.translate(-cx, -cy);
        }
        c.drawImage(img, it.x, it.y, it.w, it.h);
        c.restore();
      };
      img.src = src;
    };
    (d.layers || []).forEach(function (lay) {
      if (!lay.visible) return;
      (lay.items || []).forEach(function (it) {
        c.save();
        if (it.rot && it.kind !== 'image') {
          var b = presentItemBBox(it);
          if (b) {
            var cx = b.x + b.w / 2, cy = b.y + b.h / 2;
            c.translate(cx, cy); c.rotate(it.rot * Math.PI / 180); c.translate(-cx, -cy);
          }
        }
        if (it.kind === 'stroke') {
          var bmpSrc = it.bmp && it.bmp.data;
          if (bmpSrc) {
            drawImageItem({ x: it.bmp.x, y: it.bmp.y, w: it.bmp.w, h: it.bmp.h, rot: it.rot }, bmpSrc);
          } else {
            c.strokeStyle = it.tool === 'highlight' ? 'rgba(232,200,50,0.55)' : (it.color || '#2b2f36');
            c.lineWidth = (it.width || 2) * (it.tool === 'highlight' ? 3 : 1);
            c.lineJoin = 'round'; c.lineCap = 'round';
            var pts = it.points || [];
            if (it.fill && pts.length > 2) {
              c.fillStyle = it.fill; c.beginPath();
              pts.forEach(function (p, i) { if (i) c.lineTo(p[0], p[1]); else c.moveTo(p[0], p[1]); });
              c.closePath(); c.fill();
            }
            if (it.dash && c.setLineDash) c.setLineDash(it.dash);
            c.beginPath();
            pts.forEach(function (p, i) { if (i) c.lineTo(p[0], p[1]); else c.moveTo(p[0], p[1]); });
            if (pts.length === 1) c.arc(pts[0][0], pts[0][1], c.lineWidth / 2, 0, 7);
            c.stroke();
            if (it.dash && c.setLineDash) c.setLineDash([]);
          }
        } else if (it.kind === 'shape') {
          c.strokeStyle = it.color || '#2b2f36'; c.lineWidth = it.width || 2;
          c.beginPath();
          if (it.shape === 'circle') c.ellipse(it.x + it.w / 2, it.y + it.h / 2, Math.abs(it.w / 2), Math.abs(it.h / 2), 0, 0, 7);
          else if (it.shape === 'line') { c.moveTo(it.x, it.y); c.lineTo(it.x + it.w, it.y + it.h); }
          else if (it.shape === 'rectangle') c.rect(it.x, it.y, it.w, it.h);
          else {
            var n = it.shape === 'hexagon' ? 6 : 3;
            for (var i = 0; i < n; i++) {
              var a = Math.PI * 2 * i / n - Math.PI / 2;
              var px = it.x + it.w / 2 + Math.abs(it.w / 2) * Math.cos(a);
              var py = it.y + it.h / 2 + Math.abs(it.h / 2) * Math.sin(a);
              if (i) c.lineTo(px, py); else c.moveTo(px, py);
            }
            c.closePath();
          }
          c.stroke();
        } else if (it.kind === 'dim') {
          c.strokeStyle = '#2b2f36'; c.fillStyle = '#2b2f36'; c.lineWidth = 1.4;
          c.beginPath(); c.moveTo(it.x, it.y); c.lineTo(it.x + it.w, it.y + it.h); c.stroke();
          c.font = '600 14px system-ui'; c.textAlign = 'center';
          c.fillText(it.value || it.ref || '', it.x + it.w / 2, it.y + it.h / 2 - 6);
        } else if (it.kind === 'label') {
          c.fillStyle = '#2b2f36'; c.font = '700 15px system-ui'; c.textAlign = 'left';
          c.fillText(it.text || '', it.x, it.y);
        } else if (it.kind === 'text') {
          var ts = it.size || 16;
          c.fillStyle = it.color || '#2b2f36';
          c.font = '600 ' + ts + 'px system-ui'; c.textAlign = 'left'; c.textBaseline = 'top';
          String(it.text || '').split('\n').forEach(function (ln, li) {
            c.fillText(ln, it.x, it.y + li * ts * 1.25);
          });
        } else if (it.kind === 'image') {
          if (it.dataUrl) drawImageItem(it, it.dataUrl);
          else if (it.assetFile) {
            MPStore.readAsset({ home: el.home, data: { assetFile: it.assetFile } })
              .then(function (blob) {
                if (blob) drawImageItem(it, URL.createObjectURL(blob));
              }).catch(function () {});
          }
        }
        c.restore();
      });
    });
  }
  function renderPresent() {
    if (!presentState) return;
    var el = getEl(presentState.eids[presentState.idx]);
    if (!el) { closePresentation(); return; }
    var root = $('#present-root');
    if (!root) {
      root = document.createElement('div');
      root.id = 'present-root';
      root.setAttribute('role', 'dialog');
      root.setAttribute('aria-label', 'Presentation');
      document.body.appendChild(root);
    }
    var projName = presentState.pid
      ? ((ws().projects[presentState.pid] || {}).name || '') : 'Idea';
    root.innerHTML =
      '<div class="present-head">' +
      '<span class="present-proj muted">' + esc(projName) + '</span>' +
      '<strong class="present-title">' + esc(el.title) + '</strong>' +
      '<span class="muted">' + TYPES[el.type].label + ' · ' +
      (presentState.idx + 1) + ' / ' + presentState.eids.length + '</span>' +
      '<span class="grow"></span>' +
      '<button class="small" id="present-prev" aria-label="Previous element"' +
      (presentState.idx === 0 ? ' disabled' : '') + '>‹ Prev</button>' +
      '<button class="small" id="present-next" aria-label="Next element"' +
      (presentState.idx >= presentState.eids.length - 1 ? ' disabled' : '') + '>Next ›</button>' +
      '<button class="small" id="present-close" aria-label="Exit presentation">✕ Exit</button>' +
      '</div><div class="present-body" id="present-body">' + presentBodyHTML(el) + '</div>';
    $('#present-close', root).addEventListener('click', closePresentation);
    $('#present-prev', root).addEventListener('click', function () { presentStep(-1); });
    $('#present-next', root).addEventListener('click', function () { presentStep(1); });
    // Tap zones: left/right thirds step; the header buttons (incl.
    // tap-exit) stay the explicit way out, so a stray tap never
    // throws the presenter out mid-talk.
    $('#present-body', root).addEventListener('click', function (e) {
      if (e.target.closest('button, a, input, textarea, select')) return;
      var r = root.getBoundingClientRect();
      var x = r.width ? (e.clientX - r.left) / r.width : 0.5;
      if (x < 0.25) presentStep(-1);
      else if (x > 0.75) presentStep(1);
    });
    if (el.type === 'sketch') {
      var cv = $('#present-canvas', root);
      if (cv) presentDrawSketch(cv, el);
    }
    if (el.type === 'asset' && isImageAsset(el)) {
      var slot = $('#present-img', root);
      MPStore.readAsset(el).then(function (blob) {
        if (!slot || !document.contains(slot)) return;
        if (!blob) { slot.textContent = 'Image unavailable.'; return; }
        slot.innerHTML = '';
        var img = document.createElement('img');
        img.alt = el.title;
        img.src = URL.createObjectURL(blob);
        slot.appendChild(img);
      }).catch(function () {
        if (slot && document.contains(slot)) slot.textContent = 'Image unavailable.';
      });
    }
  }

  /* Diagnostics/test surface for Stage D pure logic + entry points. */
  if (typeof window !== 'undefined') {
    window.MPStageD = {
      fuzzyScore: fuzzyScore,
      filterPalette: function (q) {
        return filterPalette(q).map(function (e) {
          return { kind: e.kind, id: e.id || e.eid || e.pid, title: e.title, sub: e.sub };
        });
      },
      openCommandPalette: openCommandPalette,
      closeCommandPalette: closeCommandPalette,
      paletteForHome: paletteForHome,
      addPaletteColor: addPaletteColor,
      removePaletteColor: removePaletteColor,
      renamePalette: renamePalette,
      normalizeHex: normalizeHex,
      floodFillPixels: floodFillPixels,
      hexToRgba: hexToRgba,
      rgbaToHex: rgbaToHex,
      rulerMeasure: rulerMeasure,
      rulerReadout: rulerReadout,
      imageImportSettings: imageImportSettings,
      setImageImportSettings: setImageImportSettings,
      planImageResize: planImageResize,
      compressImageFile: compressImageFile,
      computeStorageUsage: computeStorageUsage,
      refreshStorageUsage: refreshStorageUsage,
      dataUrlBytes: dataUrlBytes,
      diffLines: diffLines,
      historyDiff: function (eid, snapData, otherData) {
        var el = getEl(eid);
        return el ? historyDiff(el, snapData, otherData) : null;
      },
      openHistoryDiff: function (eid, idx) {
        var el = getEl(eid);
        if (el) openHistoryDiff(el, idx);
      },
      openShortcuts: openShortcuts,
      attachFile: function (eid, file) {
        var el = getEl(eid);
        return el ? attachFile(el, file) : Promise.resolve(false);
      },
      startPresentation: startPresentation,
      closePresentation: closePresentation,
      presentStep: presentStep,
      presentState: function () {
        return presentState ? { eids: presentState.eids.slice(),
          idx: presentState.idx, pid: presentState.pid } : null;
      }
    };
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
      b.innerHTML = '<span class="ic" aria-hidden="true">' + r.icon + '</span>' + esc(r.label);
      b.setAttribute('aria-label', r.label);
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
  /* Queue #6 item 1: a freshly created idea/element gets the full
     display — the main panel (Projects/Ideas/…) and the Properties
     sub pane minimise; the rail stays. Either reopens manually. */
  function minimisePanes() {
    if (ui.panel) openPanel(null);
    if (ui.inspectorOpen) { ui.inspectorOpen = false; renderInspector(); }
  }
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
    var scrim = $('#panel-scrim');
    if (!ui.panel) {
      p.classList.add('hidden'); p.innerHTML = '';
      if (scrim) scrim.classList.add('hidden');
      return;
    }
    p.classList.remove('hidden');
    renderPanelContent(ui.panel, p);
    if (phoneUI()) {
      // Phone: the panel is a modal bottom sheet covering the rail,
      // so it needs its own visible close + a scrim to tap away.
      if (!scrim) {
        scrim = document.createElement('div');
        scrim.id = 'panel-scrim';
        scrim.addEventListener('click', function () { openPanel(null); });
        document.body.appendChild(scrim);
      }
      scrim.classList.remove('hidden');
      var handle = document.createElement('div');
      handle.className = 'sheet-handle panel-sheet-handle';
      handle.setAttribute('aria-hidden', 'true');
      p.insertBefore(handle, p.firstChild);
      var closeBtn = document.createElement('button');
      closeBtn.className = 'small panel-close';
      closeBtn.textContent = '× Close';
      closeBtn.setAttribute('aria-label', 'Close panel');
      closeBtn.addEventListener('click', function () { openPanel(null); });
      p.insertBefore(closeBtn, handle.nextSibling);
      attachSheetDrag(p, [handle, $('h2', p)], function () { openPanel(null); });
    } else if (scrim) scrim.classList.add('hidden');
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
    if (!breakOutAllowed(id)) { openPanel(id); return; } // in-panel only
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
      ' · ' + fmtDate(el.modified) + '</span></span>' + booxTagHTML(el);
    d.addEventListener('click', function (e) {
      if (e.target.closest('.bulk-chk')) return;
      if (opts.onClick) opts.onClick(el); else openElement(el.id);
    });
    bindBooxTags(d);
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
      '<button class="primary" id="np-btn" style="width:100%;margin-bottom:0.4rem">+ New Project</button>' +
      '<button id="np-tpl" style="width:100%;margin-bottom:0.6rem">New from template</button>' +
      '<div id="proj-list"></div><h2 style="margin-top:1rem">Open</h2>' +
      '<div class="row"><button class="small" id="open-recent">Recent</button>' +
      '<button class="small" id="open-bytype">Elements by type</button></div>';
    $('#np-btn', p).addEventListener('click', function () { newProjectFlow(null); });
    $('#np-tpl', p).addEventListener('click', templatePickerDlg);
    $('#open-recent', p).addEventListener('click', openRecentDlg);
    $('#open-bytype', p).addEventListener('click', openByTypeDlg);
    var list = $('#proj-list', p);
    var pids = ws().projectOrder.filter(function (pid) { return ws().projects[pid]; })
      .sort(function (a, b) { return projectRecency(b).localeCompare(projectRecency(a)); });
    if (!pids.length) list.innerHTML = '<p class="muted">No projects yet.</p>';
    else renderProjectListInto(list, pids, function (pid) {
      var pr = ws().projects[pid];
      var count = allElements().filter(function (e) { return e.home === pid; }).length;
      return count + ' elements · ' + esc(pr.status);
    });
  }
  function renderIdeasPanel(p) {
    p.innerHTML = '<h2>Ideas</h2>' +
      '<button class="primary" id="ni-btn" style="width:100%;margin-bottom:0.6rem">+ New Idea</button>' +
      '<input type="search" id="idea-q" placeholder="Search ideas…" style="width:100%;margin-bottom:0.5rem">' +
      '<div id="idea-list"></div>';
    $('#ni-btn', p).addEventListener('click', function () { typePicker(function (t) {
      var el = createElement(t, 'idea'); openElement(el.id);
      minimisePanes(); // Queue #6 item 1: fresh idea gets the full display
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
      '<p class="muted">Empty Trash is the only permanent delete.' +
      (ws().settings.trashAutoEmpty30
        ? ' Auto-empty is on: items older than 30 days are permanently deleted on launch.'
        : '') + '</p>';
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
    var m = openModal(title || 'Choose element type', html, [{ label: 'Cancel' }], { sheet: true });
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
        modified: MPStore.nowISO(), nextAction: '', pinned: false
      };
      ws().projectOrder.push(pid);
      MPStore.touch();
      if (ui.panel) renderPanel(); // the new project shows in the panel list at once
      if (firstIdeaEl) {
        firstIdeaEl.home = pid; touchEl(firstIdeaEl); if (booxSourceOf(firstIdeaEl)) syncBooxSketchesIndex();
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
          if (cur && cur.type === 'sketch' && cur.home === 'idea') { cur.home = pid; touchEl(cur); if (booxSourceOf(cur)) syncBooxSketchesIndex(); openElement(cur.id); minimisePanes(); return; }
          t = 'sketch';
        }
        var el = createElement(t, pid); openElement(el.id); minimisePanes();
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
    navTrack(ui.mainView);
    updateCaptureFab();
    var main = $('#main');
    if (ui.mainView.kind === 'element') {
      var el = getEl(ui.mainView.id);
      if (!el) { ui.mainView = { kind: 'home' }; renderHome(main); return; }
      renderEditor(main, el);
    } else if (ui.mainView.kind === 'project') renderProjectView(main, ui.mainView.id);
    else renderHome(main);
  }
  function renderHome(main) {
    if (phoneUI()) { renderPhoneHome(main); return; }
    var recent = ws().recent.map(getEl).filter(Boolean).slice(0, 6);
    main.innerHTML = '<h2 style="margin-top:0">Home</h2>' + syncLineHTML() +
      '<div class="card"><strong>Continue</strong><div id="home-recent" style="margin-top:0.5rem"></div></div>' +
      '<div class="card"><strong>Projects</strong><div id="home-projects" style="margin-top:0.5rem"></div></div>' +
      '<p class="muted">Tip: Ctrl+K opens the command palette; ? lists shortcuts. The app opens on a blank canvas idea — use the Ideas panel for a fresh sketch.</p>';
    var rl = $('#home-recent', main);
    if (!recent.length) rl.innerHTML = '<span class="muted">Nothing yet — open the Ideas panel and start a sketch.</span>';
    recent.forEach(function (el) { rl.appendChild(elementListItem(el)); });
    renderProjectListInto($('#home-projects', main),
      ws().projectOrder.filter(function (pid) { return ws().projects[pid]; }),
      function (pid) {
        var pr = ws().projects[pid];
        return esc(pr.status) + (pr.nextAction ? ' · next: ' + esc(pr.nextAction) : '');
      });
  }

  /* Phone home: MD3 search bar + quick-capture row up top, then
     Recent / Projects / recent Ideas. The extended Capture FAB (above
     the bottom nav) offers the same capture sheet from Home/Project. */
  function renderPhoneHome(main) {
    var recent = ws().recent.map(getEl).filter(Boolean).slice(0, 6);
    var ideas = allElements().filter(function (e) { return e.home === 'idea'; })
      .sort(function (a, b) { return (b.modified || '').localeCompare(a.modified || ''); })
      .slice(0, 6);
    main.innerHTML = '<h2 style="margin-top:0">Home</h2>' +
      '<button id="home-search" aria-label="Search">' +
      '<span aria-hidden="true">🔍</span><span class="muted">Search Maker Place</span></button>' +
      '<div class="capture-grid" id="home-capture">' +
      captureOptions().map(function (o) {
        return '<button class="capture-btn" data-cap="' + o[0] + '">' +
          '<span class="capture-ic">' + o[1] + '</span>' + o[2] + '</button>';
      }).join('') + '</div>' +
      syncLineHTML() +
      '<div class="card"><strong>Recent</strong><div id="home-recent" style="margin-top:0.5rem"></div></div>' +
      '<div class="card"><strong>Projects</strong><div id="home-projects" style="margin-top:0.5rem"></div></div>' +
      '<div class="card"><strong>Ideas</strong><div id="home-ideas" style="margin-top:0.5rem"></div></div>';
    $('#home-search', main).addEventListener('click', openCommandPalette);
    $$('#home-capture [data-cap]', main).forEach(function (b) {
      b.addEventListener('click', function () { quickCapture(b.getAttribute('data-cap')); });
    });
    var rl = $('#home-recent', main);
    if (!recent.length) rl.innerHTML = '<span class="muted">Nothing yet — capture a note, photo, sketch or checklist above.</span>';
    recent.forEach(function (el) { rl.appendChild(elementListItem(el)); });
    renderProjectListInto($('#home-projects', main),
      ws().projectOrder.filter(function (pid) { return ws().projects[pid]; }),
      function (pid) {
        var pr = ws().projects[pid];
        return esc(pr.status) + (pr.nextAction ? ' · next: ' + esc(pr.nextAction) : '');
      });
    var il = $('#home-ideas', main);
    if (!ideas.length) il.innerHTML = '<span class="muted">No ideas yet.</span>';
    ideas.forEach(function (el) { il.appendChild(elementListItem(el)); });
  }
  function renderProjectView(main, pid) {
    var pr = ws().projects[pid];
    if (!pr) { ui.mainView = { kind: 'home' }; renderHome(main); return; }
    var els = allElements().filter(function (e) { return e.home === pid; });
    var sel = ui.projectSel[pid] || (ui.projectSel[pid] = {});
    main.innerHTML =
      '<div class="row spread"><h2 style="margin:0">' + esc(pr.name) + '</h2>' +
      '<span class="row"><button class="small' + (pr.pinned ? ' toggle-on' : '') +
      '" id="pv-pin" aria-pressed="' + (pr.pinned ? 'true' : 'false') +
      '" title="Pin this project to the top of project lists">' +
      (pr.pinned ? '📌 Pinned' : '📌 Pin') + '</button>' +
      '<button class="small" id="pv-add">+ Element</button>' +
      '<button class="small" id="pv-photo">+ Photo</button>' +
      '<button class="small" id="pv-import">Import idea</button>' +
      '<button class="small" id="pv-export">Export zip</button>' +
      '<button class="small" id="pv-pdf">Export PDF</button>' +
      '<button class="small" id="pv-present">Present</button>' +
      '<button class="small" id="pv-dup">Duplicate</button>' +
      '<button class="small" id="pv-tpl">Save as template</button>' +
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
    $('#pv-pin', main).addEventListener('click', function () { togglePin(pid); });
    $('#pv-add', main).addEventListener('click', function () {
      typePicker(function (t) { var el = createElement(t, pid); openElement(el.id); minimisePanes(); }, 'Add element to ' + pr.name);
    });
    $('#pv-photo', main).addEventListener('click', function () { createPhotoAsset(pid); });
    $('#pv-import', main).addEventListener('click', function () { importIdeasDlg(pid); });
    $('#pv-export', main).addEventListener('click', function () { exportProject(pid); });
    $('#pv-pdf', main).addEventListener('click', function () { exportProjectPdf(pid); });
    $('#pv-present', main).addEventListener('click', function () { startPresentation({ pid: pid }); });
    $('#pv-dup', main).addEventListener('click', function () { duplicateProject(pid); });
    $('#pv-tpl', main).addEventListener('click', function () { saveProjectAsTemplate(pid); });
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
      return wchain.then(function () {
        if (booxSourceOf(el)) syncBooxSketchesIndex();
      });
    });
  }
  /* Attach a loose idea to an EXISTING project (from the inspector).
     "Launch Project from this idea" is the separate new-project flow. */
  function attachToProjectDlg(el) {
    var pids = ws().projectOrder.filter(function (pid) { return ws().projects[pid]; });
    if (!pids.length) {
      openModal('Attach to project',
        '<p class="muted">No projects yet. Create a project first, then attach this idea to it.</p>',
        [{ label: 'Close' }], { sheet: true });
      return;
    }
    var body = (pids.length > 5
      ? '<input type="search" id="at-q" placeholder="Search projects…" style="width:100%;margin-bottom:0.5rem">'
      : '') + '<div id="at-list"></div>';
    var m = openModal('Attach "' + el.title + '" to a project', body, [{ label: 'Cancel' }], { sheet: true });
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
      (phoneUI() ? '<div class="sheet-handle" aria-hidden="true"></div>' : '') +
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
      (booxSourceOf(el)
        ? '<label>BOOX source</label><div>' + booxTagHTML(el) +
          ' <span class="muted">' + esc(booxSourceOf(el).title || '') +
          (booxSourceOf(el).pageCount > 1
            ? ' · page ' + (booxSourceOf(el).pageIndex + 1) + '/' +
              booxSourceOf(el).pageCount : '') +
          (booxSourceOf(el).importedAt
            ? ' · imported ' + esc(fmtDate(booxSourceOf(el).importedAt)) : '') +
          '</span></div>'
        : '') +
      '<div class="muted" style="margin-top:0.4rem">Created ' + fmtDate(el.created) + '<br>Modified ' + fmtDate(el.modified) + '</div>' +
      '<div class="row" style="margin-top:0.6rem">' +
      // No Open button for the element that is already open and active — it would do nothing.
      ((ui.mainView.kind === 'element' && ui.mainView.id === el.id) ? '' : '<button class="small" id="ins-open">Open</button>') +
      (el.home === 'idea' ? '<button class="small" id="ins-launch">Launch Project from this idea</button>' : '') +
      (el.home === 'idea' ? '<button class="small" id="ins-attach">Attach to project</button>' : '') +
      '<button class="small" id="ins-dup">Duplicate</button>' +
      '<button class="small danger" id="ins-del">Delete</button></div>' +
      '<h3 style="margin-bottom:0.3rem">Referenced by</h3><div id="ins-backlinks"></div>' +
      '<h3 style="margin-bottom:0.3rem">Linked elements</h3><div id="ins-linked">' +
      (linked.length ? '' : '<span class="muted">None yet. Checklist and timeline items can attach references.</span>') + '</div>' +
      '<h3 style="margin-bottom:0.3rem">History</h3><div id="ins-history">' +
      ((el.history && el.history.length) ? '' : '<span class="muted">No snapshots yet.</span>') + '</div>';
    bindBooxTags(ins);
    $('#ins-close', ins).addEventListener('click', function () { ui.inspectorOpen = false; renderInspector(); });
    if (phoneUI()) {
      attachSheetDrag(ins, [$('.sheet-handle', ins), $('h2', ins)],
        function () { ui.inspectorOpen = false; renderInspector(); });
    }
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
      ws().elements[c.id] = c; MPStore.touch(); openElement(c.id); minimisePanes(); toast('Duplicated.');
    });
    $('#ins-del', ins).addEventListener('click', function () {
      confirmDlg('Delete element', 'Move "' + el.title + '" to Trash?', 'Move to Trash').then(function (yes) {
        if (yes) { deleteElementToTrash(el); renderMain(); renderPanel(); }
      });
    });
    var bk = $('#ins-backlinks', ins);
    var backlinks = computeBacklinks(el);
    if (!backlinks.length) {
      bk.innerHTML = '<span class="muted">Nothing references this element yet.</span>';
    }
    backlinks.forEach(function (bl) {
      var chip = document.createElement('button');
      chip.className = 'chip';
      chip.title = bl.why;
      chip.innerHTML = TYPES[bl.element.type].icon + ' ' + esc(bl.element.title) +
        ' <span class="muted">— ' + esc(bl.why) + '</span>';
      chip.addEventListener('click', function () { openElement(bl.element.id); });
      bk.appendChild(chip);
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
        '<span class="row"><button class="small" data-hist-diff>Diff</button>' +
        '<button class="small" data-hist-restore>Restore</button></span>';
      $('[data-hist-diff]', d).addEventListener('click', function () {
        openHistoryDiff(el, idx);
      });
      $('[data-hist-restore]', d).addEventListener('click', function () {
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


  /* Queue #6 item 4: Ctrl+F find across the workspace. Searches element
     titles and text content (notes, checklist/timeline entries, BoM
     items, code, references, measurements, sketch text/labels, file
     names), lists matches with their home, Enter/Shift+Enter jump to
     next/previous match (opening it), click opens and closes, Esc
     closes. The matched text is marked in the snippet and, where the
     editor is a text field, selected in place. */
  var findState = null; // {matches:[{eid,label,snippet,at}], idx, query}
  function elementSearchFields(el) {
    var d = el.data || {}, out = [['Title', el.title], ['Description', el.description],
      ['Tags', (el.tags || []).join(' ')]];
    var push = function (label, text) { if (text) out.push([label, String(text)]); };
    if (el.type === 'note') push('Note', d.text);
    else if (el.type === 'checklist') (d.items || []).forEach(function (it) { push('Checklist', it.text); });
    else if (el.type === 'timeline') (d.entries || []).forEach(function (en) { push('Timeline', en.text); });
    else if (el.type === 'bom') (d.rows || []).forEach(function (r) { push('BoM item', r.item); push('BoM note', r.note); push('Barcode', r.barcode); });
    else if (el.type === 'code') push('Code', d.code);
    else if (el.type === 'reference') push('Reference', d.text);
    else if (el.type === 'link') push('Link note', d.note);
    else if (el.type === 'measurement') (d.rows || []).forEach(function (r) {
      push('Measurement', r.name); push('Measurement note', r.note);
    });
    else if (el.type === 'sketch') (d.layers || []).forEach(function (lay) {
      (lay.items || []).forEach(function (it) {
        if (it.kind === 'text' || it.kind === 'label') push('Sketch text', it.text);
        else if (it.kind === 'dim') push('Dimension', it.value || it.ref);
      });
    });
    else if (el.type === 'printlog') (d.entries || []).forEach(function (en) {
      push('Print log', en.filament); push('Print log', en.notes);
    });
    else if (el.type === 'asset' || el.type === 'model3d') {
      push('File', d.fileName); push('Note', d.note); push('Transcript', d.transcript);
    }
    return out;
  }
  function findMatches(query) {
    var q = query.toLowerCase(), out = [];
    if (!q) return out;
    allElements().forEach(function (el) {
      var fields = elementSearchFields(el);
      for (var i = 0; i < fields.length; i++) {
        var text = fields[i][1] || '';
        var at = text.toLowerCase().indexOf(q);
        if (at >= 0) {
          var from = Math.max(0, at - 28);
          out.push({ eid: el.id, label: fields[i][0], at: at,
            snippet: (from ? '…' : '') + text.slice(from, at + q.length + 28) +
              (at + q.length + 28 < text.length ? '…' : '') });
          break; // one match row per element, first field that hits
        }
      }
    });
    return out.slice(0, 50);
  }
  function closeFind() {
    findState = null;
    var bar = $('#find-bar');
    if (bar) bar.remove();
  }
  function highlightFindInEditor(query) {
    // Best effort: select the matched text in the first editor field
    // that contains it. Focus returns to the find input afterwards so
    // Enter keeps cycling.
    var fields = $$('#main textarea, #main input[type="text"]');
    for (var i = 0; i < fields.length; i++) {
      var at = (fields[i].value || '').toLowerCase().indexOf(query.toLowerCase());
      if (at >= 0) {
        try {
          fields[i].scrollIntoView({ block: 'center' });
          fields[i].focus();
          fields[i].setSelectionRange(at, at + query.length);
        } catch (e) {}
        return true;
      }
    }
    return false;
  }
  function openFindMatch(m, keepBar) {
    if (!m) return;
    openElement(m.eid);
    var q = findState ? findState.query : '';
    setTimeout(function () {
      highlightFindInEditor(q);
      if (keepBar) { var inp = $('#find-q'); if (inp) inp.focus(); }
    }, 60);
  }
  function renderFindList() {
    var list = $('#find-list'); if (!list || !findState) return;
    var q = findState.query;
    if (!q) { list.innerHTML = ''; return; }
    if (!findState.matches.length) {
      list.innerHTML = '<p class="muted" style="margin:0.3rem 0">No matches.</p>'; return;
    }
    list.innerHTML = findState.matches.map(function (m, i) {
      var el = getEl(m.eid);
      var at = m.snippet.toLowerCase().indexOf(q.toLowerCase());
      var snip = at >= 0
        ? esc(m.snippet.slice(0, at)) + '<mark>' + esc(m.snippet.slice(at, at + q.length)) +
          '</mark>' + esc(m.snippet.slice(at + q.length))
        : esc(m.snippet);
      return '<div class="find-item' + (i === findState.idx ? ' active' : '') +
        '" data-find-i="' + i + '"><span class="t">' + esc(el ? el.title : '') +
        '</span> <span class="meta muted">' + esc(el ? homeLabel(el) : '') + ' · ' +
        esc(m.label) + '</span><div class="find-snip muted">' + snip + '</div></div>';
    }).join('');
    $$('.find-item', list).forEach(function (d) {
      d.addEventListener('click', function () {
        var m = findState.matches[parseInt(d.getAttribute('data-find-i'), 10)];
        openFindMatch(m, false);
        closeFind();
      });
    });
    var act = $('.find-item.active', list);
    if (act && act.scrollIntoView) act.scrollIntoView({ block: 'nearest' });
  }
  function stepFind(dir) {
    if (!findState || !findState.matches.length) return;
    var n = findState.matches.length;
    findState.idx = ((findState.idx + dir) % n + n) % n;
    renderFindList();
    openFindMatch(findState.matches[findState.idx], true);
  }
  function openFind() {
    var existing = $('#find-bar');
    if (existing) { var qi = $('#find-q'); if (qi) { qi.focus(); qi.select(); } return; }
    var bar = document.createElement('div');
    bar.id = 'find-bar';
    bar.innerHTML = '<div class="row" style="flex-wrap:nowrap">' +
      '<input type="search" id="find-q" placeholder="Find in workspace…" class="grow" autocomplete="off">' +
      '<span class="muted" id="find-count"></span>' +
      '<button class="small" id="find-prev" title="Previous match (Shift+Enter)">↑</button>' +
      '<button class="small" id="find-next" title="Next match (Enter)">↓</button>' +
      '<button class="small" id="find-close" title="Close (Esc)">✕</button></div>' +
      '<div id="find-list"></div>';
    document.body.appendChild(bar);
    findState = { matches: [], idx: -1, query: '' };
    var inp = $('#find-q', bar);
    inp.addEventListener('input', function () {
      findState.query = inp.value.trim();
      findState.matches = findMatches(findState.query);
      findState.idx = -1;
      $('#find-count', bar).textContent = findState.query
        ? findState.matches.length + ' match' + (findState.matches.length === 1 ? '' : 'es') : '';
      renderFindList();
    });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); }
      else if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); stepFind(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); stepFind(-1); }
    });
    $('#find-next', bar).addEventListener('click', function () { stepFind(1); inp.focus(); });
    $('#find-prev', bar).addEventListener('click', function () { stepFind(-1); inp.focus(); });
    $('#find-close', bar).addEventListener('click', closeFind);
    inp.focus();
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
    // Shell: settings that cannot apply there are hidden (stored
    // values untouched — they round-trip to desktop via Syncthing).
    // Ctrl+Tab is a browser/desktop combo with no meaning in the app.
    // Backup zip (blob download via MPAndroid.saveDownload) and Import
    // (native file chooser) work in the shell now, so both show.
    // Phone UI hides inspector-side / menu-bar rows (sheet + bottom
    // nav make them meaningless there).
    var inShell = !!mpBridge();
    var isPhone = phoneUI();
    var effTheme = effectiveTheme();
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
        return '<button class="small' + (effTheme === t[0] ? ' toggle-on' : '') + '" data-theme="' + t[0] + '">' + t[1] + '</button>';
      }).join('') + '</div>' +
      '<label>Sketch paper colour</label><div class="row">' +
      [['auto', 'Auto (theme)'], ['light', 'Light'], ['dark', 'Dark'], ['cream', 'Cream']].map(function (o) {
        return '<button class="small' + ((st.paperColor || 'auto') === o[0] ? ' toggle-on' : '') +
          '" data-paper="' + o[0] + '">' + o[1] + '</button>';
      }).join('') + '</div>' +
      '<p class="muted">Auto follows the theme (Dark Pro paper is dark). ' +
      'E Ink paper is always white. Export and print use the same paper ' +
      'colour the canvas shows — pick Light or Cream before printing to save ink.</p>' +
      (isPhone
        ? '<label>Left-handed sketch toolbar</label><div class="row">' +
          '<button class="small' + (st.phoneLeftHand ? ' toggle-on' : '') + '" data-lefthand="on">On</button>' +
          '<button class="small' + (!st.phoneLeftHand ? ' toggle-on' : '') + '" data-lefthand="off">Off</button></div>' +
          '<p class="muted">Mirrors the sketch tool row and the rotation chips to the other side.</p>' +
          '<label>Checklist tick vibration</label><div class="row">' +
          '<button class="small' + (st.checklistHaptics !== false ? ' toggle-on' : '') + '" data-clhaptic="on">On</button>' +
          '<button class="small' + (st.checklistHaptics === false ? ' toggle-on' : '') + '" data-clhaptic="off">Off</button></div>'
        : '') +
      '<label>Font size</label><div class="row">' +
      [90, 100, 112, 125].map(function (f) {
        return '<button class="small' + (st.fontSize === f ? ' toggle-on' : '') + '" data-font="' + f + '">' + f + '%</button>';
      }).join('') + '</div>' +
      '<label>Links open in</label><div class="row">' +
      '<button class="small' + (st.linkHandling === 'external' ? ' toggle-on' : '') + '" data-link="external">External browser</button>' +
      '<button class="small' + (st.linkHandling === 'internal' ? ' toggle-on' : '') + '" data-link="internal">In-app Browser panel</button></div>' +
      (isPhone ? '' :
      '<label>Properties (inspector) panel side</label><div class="row">' +
      '<button class="small' + (st.inspectorSide !== 'left' ? ' toggle-on' : '') + '" data-insp="right">Right</button>' +
      '<button class="small' + (st.inspectorSide === 'left' ? ' toggle-on' : '') + '" data-insp="left">Left</button></div>' +
      '<label>Menu bar position</label><div class="row">' +
      [['left', 'Left'], ['right', 'Right']].map(function (o) {
        return '<button class="small' + ((st.railPos || 'left') === o[0] ? ' toggle-on' : '') +
          '" data-railpos="' + o[0] + '">' + o[1] + '</button>';
      }).join('') + '</div>') +
      (inShell ? '' :
        '<label>Ctrl+Tab cycles app tabs</label><div class="row">' +
        '<button class="small' + (st.ctrlTab !== false ? ' toggle-on' : '') + '" data-ctrltab="on">On</button>' +
        '<button class="small' + (st.ctrlTab === false ? ' toggle-on' : '') + '" data-ctrltab="off">Off</button></div>' +
        '<p class="muted">Off hands Ctrl+Tab back to the browser (it switches browser tabs instead of app tabs).</p>') +
      '<p class="muted">For left-handed use, the inspector can sit on the left; in a sketch, the tool bar can be mirrored to the right from its own top row. The Projects and Ideas panels resize by dragging their free edge.</p>' +
      '<h3>Storage</h3>' +
      '<p class="muted" id="set-storage-mode"></p>' +
      (S.fsSupported ? '<button class="small" id="set-folder">Choose / connect a folder…</button>' :
        '<p class="muted">This browser cannot open local folders; the workspace lives in this browser. Use Backup / Export to move it.</p>') +
      '<div class="row" style="margin-top:0.5rem"><button class="small" id="set-backup">Backup snapshot (zip)</button>' +
      '<button class="small" id="set-import">Import project zip</button>' +
      '<input type="file" id="set-import-file" accept=".zip" class="hidden">' +
      '<button class="small" id="set-boox-import">Import Boox note (.note)</button></div>' +
      '<p class="muted">A .note exported or shared from BOOX Notes becomes ' +
      'an editable sketch per page, with the source file kept for the ' +
      'BOOX tag (restore in Notes via Storage on the BOOX). Re-importing the same ' +
      'note offers to update the existing sketch.</p>' +
      '<div id="set-storage-slot"></div>' +
      '<h3>Image import</h3>' +
      '<label>Photo / camera / share imports: max dimension</label>' +
      '<select id="set-imgdim">' +
      [[1024, '1024 px'], [1600, '1600 px'], [2048, '2048 px (default)'],
       [3072, '3072 px'], [4096, '4096 px'], [0, 'Original size']].map(function (o) {
        return '<option value="' + o[0] + '"' +
          (imageImportSettings().maxDim === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
      }).join('') + '</select>' +
      '<label>JPEG quality</label><div class="row">' +
      '<input type="range" id="set-imgq" min="40" max="100" step="1" value="' +
      imageImportSettings().quality + '">' +
      '<span class="muted" id="set-imgq-v">' + imageImportSettings().quality + '</span></div>' +
      '<p class="muted">Applies to photo, camera and share imports on every ' +
      'device (synced setting). PNGs keep their format; only oversized ' +
      'images are scaled down.</p>' +
      '<h3>Keyboard</h3>' +
      '<div class="row"><button class="small" id="set-shortcuts">Keyboard shortcuts (?)</button>' +
      '<button class="small" id="set-palette">Command palette (Ctrl+K)</button></div>' +
      '<div id="set-desktop-slot"></div>' +
      '<div id="set-android-slot"></div>' +
      '<div id="set-cal-slot"></div>' +
      '<div id="set-orphan-slot"></div>' +
      '<h3>Trash</h3>' +
      '<label>Auto-empty Trash after 30 days</label><div class="row">' +
      '<button class="small' + (st.trashAutoEmpty30 ? ' toggle-on' : '') + '" data-trashauto="on">On</button>' +
      '<button class="small' + (!st.trashAutoEmpty30 ? ' toggle-on' : '') + '" data-trashauto="off">Off</button></div>' +
      '<p class="muted" id="set-trash-info"></p>' +
      '<h3>Privacy and Parental Controls</h3><div id="pv-body">' + privacyBody + '</div>' +
      '<h3>Data</h3>' +
      '<div class="row"><button class="small" id="set-sample">Reset to sample data</button>' +
      '<button class="small danger" id="set-wipe">Erase everything</button></div>' +
      '<p class="muted" id="set-version" style="text-align:center;margin-top:1.2rem;font-size:0.85em">Maker Place v' +
      VERSION + ' · ' + BUILD_DATE + '</p>';
    $('#set-storage-mode', p).textContent = S.mode === 'folder'
      ? 'Folder: "' + S.folderName + '" (synced by ' +
        (deviceClass() === 'phone' ? 'Syncthing-Fork' : 'Syncthing') +
        ' if the folder is shared).'
      : (deviceClass() === 'phone'
        ? 'This device only — connect a folder above and share it with Syncthing-Fork to sync.'
        : 'This browser only.');
    $$('[data-theme]', p).forEach(function (b) {
      b.addEventListener('click', function () {
        if (inShell) {
          // Per-device override only — settings.theme is shared via
          // Syncthing and must not be fought over by phone vs BOOX.
          try { localStorage.setItem('makerplace.themeOverride', b.getAttribute('data-theme')); } catch (e) {}
          applyTheme(); renderSettingsPanel(p);
        } else {
          st.theme = b.getAttribute('data-theme'); applyTheme(); MPStore.touch(); renderSettingsPanel(p);
        }
      });
    });
    $$('[data-paper]', p).forEach(function (b) {
      b.addEventListener('click', function () {
        st.paperColor = b.getAttribute('data-paper');
        applyTheme(); MPStore.touch(); renderSettingsPanel(p);
        // Repaint an open sketch canvas with the new paper (its
        // ResizeObserver/resize path repaints; view transform kept).
        try { window.dispatchEvent(new Event('resize')); } catch (e) {}
      });
    });
    $$('[data-lefthand]', p).forEach(function (b) {
      b.addEventListener('click', function () {
        st.phoneLeftHand = b.getAttribute('data-lefthand') === 'on';
        applyTheme(); MPStore.touch(); renderSettingsPanel(p);
      });
    });
    $$('[data-clhaptic]', p).forEach(function (b) {
      b.addEventListener('click', function () {
        st.checklistHaptics = b.getAttribute('data-clhaptic') === 'on';
        MPStore.touch(); renderSettingsPanel(p);
        if (st.checklistHaptics) haptic('click');
      });
    });
    $$('[data-trashauto]', p).forEach(function (b) {
      b.addEventListener('click', function () {
        st.trashAutoEmpty30 = b.getAttribute('data-trashauto') === 'on';
        MPStore.touch(); renderSettingsPanel(p);
      });
    });
    var trashInfo = $('#set-trash-info', p);
    if (trashInfo) {
      var eligible = trashEligible().length, nextExp = trashNextExpiry();
      trashInfo.textContent = ws().trash.length + ' item' +
        (ws().trash.length === 1 ? '' : 's') + ' in Trash' +
        (eligible ? ' · ' + eligible + ' older than 30 days' +
          (st.trashAutoEmpty30 ? ' (removed on next launch)' : '') : '') +
        (nextExp && !eligible ? ' · oldest reaches 30 days on ' +
          nextExp.toLocaleDateString() : '') +
        (st.trashAutoEmpty30
          ? '. Auto-empty runs on launch (at most once a day) and deletes permanently.'
          : '. Off by default; nothing is deleted automatically.');
    }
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
    var bkBtn = $('#set-backup', p), imBtn = $('#set-import', p), imFile = $('#set-import-file', p);
    var booxImBtn = $('#set-boox-import', p);
    if (booxImBtn) booxImBtn.addEventListener('click', pickBooxNoteFile);
    if (bkBtn) bkBtn.addEventListener('click', backupZip);
    if (imBtn && imFile) imBtn.addEventListener('click', function () { imFile.click(); });
    if (imFile) imFile.addEventListener('change', function (e) {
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
    var imgDim = $('#set-imgdim', p), imgQ = $('#set-imgq', p);
    if (imgDim) imgDim.addEventListener('change', function () {
      setImageImportSettings({ maxDim: parseInt(imgDim.value, 10) });
      toast('Image import size updated.');
    });
    if (imgQ) {
      imgQ.addEventListener('input', function () {
        var v = $('#set-imgq-v', p); if (v) v.textContent = imgQ.value;
      });
      imgQ.addEventListener('change', function () {
        setImageImportSettings({ quality: parseInt(imgQ.value, 10) });
        toast('Image import quality updated.');
      });
    }
    var scBtn = $('#set-shortcuts', p);
    if (scBtn) scBtn.addEventListener('click', openShortcuts);
    var palBtn = $('#set-palette', p);
    if (palBtn) palBtn.addEventListener('click', openCommandPalette);
    renderStorageSection(p);
    renderDesktopSection(p);
    renderAndroidSection(p);
    renderCalibrationSection(p);
    renderOrphanSection(p);
  }
  /* Stylus contact calibration (phone): a test pad reporting the live
     contact size from pointer events, the current palm/stylus
     thresholds, and how the last touches classified — the same
     PEN_TOUCH thresholds pen mode uses on the canvas, so what reads
     'stylus' here draws there. Readout only; thresholds are fixed. */
  function classifyContact(e, rect) {
    var contact = Math.max(e.width || 0, e.height || 0);
    var kind = e.pointerType === 'pen' ? 'stylus'
      : e.pointerType === 'mouse' ? 'mouse' : penTouchKindFor(contact);
    var edge = rect && e.pointerType === 'touch' && kind !== 'stylus' &&
      (e.clientX - rect.left < PEN_TOUCH.edgePx || rect.right - e.clientX < PEN_TOUCH.edgePx);
    return { contact: contact, kind: kind, edge: !!edge };
  }
  function renderCalibrationSection(p) {
    var slot = $('#set-cal-slot', p);
    if (!slot) return;
    if (!phoneUI()) { slot.innerHTML = ''; return; }
    slot.innerHTML = '<h3>Stylus contact calibration</h3>' +
      '<p class="muted">Pen mode classifies a touch by contact size: ' +
      'stylus ≤ ' + PEN_TOUCH.stylusMax + ' px, palm ≥ ' + PEN_TOUCH.palmMin +
      ' px, finger in between (unknown size counts as finger). A non-stylus ' +
      'touch within ' + PEN_TOUCH.edgePx + ' px of the canvas edge is ignored ' +
      'as an edge grip. Touch the pad with stylus, finger and palm to check.</p>' +
      '<div id="cal-pad" role="application" aria-label="Stylus contact test pad">' +
      'Touch here</div>' +
      '<p class="muted" id="cal-out">No touches yet.</p>' +
      '<div id="cal-last" class="muted"></div>';
    var pad = $('#cal-pad', slot), out = $('#cal-out', slot), last = $('#cal-last', slot);
    var history = [];
    var show = function (e, phase) {
      var c = classifyContact(e, pad.getBoundingClientRect());
      var line = phase + ': ' + (e.pointerType || 'touch') +
        ' · contact ' + (c.contact > 1 ? Math.round(c.contact) + ' px' : 'unknown') +
        ' (' + Math.round(e.width || 0) + '×' + Math.round(e.height || 0) + ')' +
        ' · pressure ' + (e.pressure != null ? Number(e.pressure).toFixed(2) : '—') +
        ' → ' + c.kind + (c.edge ? ' (edge grip — ignored in pen mode)' : '');
      out.textContent = line;
      if (phase === 'down') {
        history.unshift(line);
        history = history.slice(0, 6);
        last.innerHTML = history.map(function (h) {
          return '<div>' + esc(h) + '</div>';
        }).join('');
      }
    };
    pad.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      try { pad.setPointerCapture(e.pointerId); } catch (err) {}
      show(e, 'down');
    });
    pad.addEventListener('pointermove', function (e) {
      if (e.buttons) show(e, 'move');
    });
    pad.addEventListener('pointerup', function (e) { show(e, 'up'); });
  }
  /* Orphan ink-bitmap cleanup: native strokes persist a PNG asset
     (<element>-ink-<uid>.png); undo splits, deletes and re-captures
     can leave PNGs no stroke references. Scan lists only those
     files, in known homes (ideas + current projects), that are not
     referenced ANYWHERE in the workspace — elements, history
     snapshots, Trash, and the sketch clipboard all count as
     references, by file name, so a referenced bitmap is never
     offered for deletion. Browser mode stores bitmaps inline as
     data URLs, so there is nothing on disk to clean. */
  function referencedAssetNames() {
    var names = {}, seen = new Set();
    var walk = function (o) {
      if (!o || typeof o !== 'object' || seen.has(o)) return;
      seen.add(o);
      Object.keys(o).forEach(function (k) {
        if (k === 'points') return; // stroke geometry holds no references
        var v = o[k];
        if ((k === 'assetFile' || k === 'file') && typeof v === 'string' && v) names[v] = true;
        else walk(v);
      });
    };
    walk(ws());
    if (sketchClipboard) walk(sketchClipboard);
    return names;
  }
  function scanOrphanBitmaps() {
    if (S.mode !== 'folder') {
      return Promise.resolve({ browserMode: true, orphans: [], totalBytes: 0 });
    }
    var homes = ['idea'].concat(ws().projectOrder.slice());
    return MPStore.listAssets(homes).then(function (assets) {
      var referenced = referencedAssetNames();
      var orphans = (assets || []).filter(function (a) {
        return /-ink-[^/]+\.png$/i.test(a.name) && !referenced[a.name];
      });
      var chain = Promise.resolve();
      orphans.forEach(function (a) {
        if (typeof a.size === 'number') return;
        chain = chain.then(function () {
          return MPStore.readAsset({ home: a.home, data: { assetFile: a.name } })
            .then(function (blob) { a.size = blob ? blob.size : 0; })
            .catch(function () { a.size = 0; });
        });
      });
      return chain.then(function () {
        var total = orphans.reduce(function (n, a) { return n + (a.size || 0); }, 0);
        return { browserMode: false, orphans: orphans, totalBytes: total };
      });
    });
  }
  function renderOrphanSection(p) {
    var slot = $('#set-orphan-slot', p);
    if (!slot) return;
    slot.innerHTML = '<h3>Ink bitmap cleanup</h3>' +
      '<p class="muted">Finds stroke bitmap PNGs in the storage folder that ' +
      'no stroke references any more (referenced bitmaps are never touched).</p>' +
      '<div class="row"><button class="small" id="orphan-scan">Scan for orphan bitmaps</button>' +
      '<button class="small danger hidden" id="orphan-delete">Delete orphans</button></div>' +
      '<p class="muted" id="orphan-out"></p>';
    var out = $('#orphan-out', slot), delBtn = $('#orphan-delete', slot);
    var found = null;
    var showResult = function (res) {
      found = res;
      if (res.browserMode) {
        out.textContent = 'Browser storage: ink bitmaps are stored inline, ' +
          'so there are no orphan files to clean.';
        delBtn.classList.add('hidden');
        return;
      }
      if (!res.orphans.length) {
        out.textContent = 'No orphan ink bitmaps found.';
        delBtn.classList.add('hidden');
        return;
      }
      out.textContent = res.orphans.length + ' orphan ink bitmap' +
        (res.orphans.length === 1 ? '' : 's') + ' · ' + fmtBytes(res.totalBytes) +
        ' total.';
      delBtn.textContent = 'Delete ' + res.orphans.length + ' orphan' +
        (res.orphans.length === 1 ? '' : 's');
      delBtn.classList.remove('hidden');
    };
    $('#orphan-scan', slot).addEventListener('click', function () {
      out.textContent = 'Scanning…';
      scanOrphanBitmaps().then(showResult).catch(function (e) {
        out.textContent = 'Scan failed: ' + (e && e.message || e);
      });
    });
    delBtn.addEventListener('click', function () {
      if (!found || !found.orphans.length) return;
      guardPermanent().then(function (ok) {
        if (!ok) return;
        confirmDlg('Delete orphan bitmaps',
          'Permanently delete ' + found.orphans.length + ' unreferenced ink ' +
          'bitmap PNG' + (found.orphans.length === 1 ? '' : 's') + ' (' +
          fmtBytes(found.totalBytes) + ')? Referenced bitmaps are kept.',
          'Delete').then(function (yes) {
          if (!yes) return;
          // Re-scan at delete time: anything referenced since the
          // first scan (sync, undo, restore) drops out of the list.
          scanOrphanBitmaps().then(function (fresh) {
            var chain = Promise.resolve(), deleted = 0;
            fresh.orphans.forEach(function (a) {
              chain = chain.then(function () {
                return MPStore.deleteAssetFile(a.home, a.name)
                  .then(function (done) { if (done) deleted++; });
              });
            });
            return chain.then(function () {
              toast('Deleted ' + deleted + ' orphan bitmap' + (deleted === 1 ? '' : 's') + '.');
              return scanOrphanBitmaps().then(showResult);
            });
          }).catch(function (e) {
            out.textContent = 'Cleanup failed: ' + (e && e.message || e);
          });
        });
      });
    });
  }
  /* Android shell diagnostics (Route 2): rendered ONLY inside the BOOX
     hybrid app, where window.MPAndroid exists. One line from
     MPAndroid.diagnostics(); defensive like the desktop section. */
  function renderAndroidSection(p) {
    var slot = $('#set-android-slot', p);
    if (!slot) return;
    var b = mpBridge();
    if (!b) { slot.innerHTML = ''; return; }
    var d = null;
    if (typeof b.diagnostics === 'function') {
      try { d = JSON.parse(b.diagnostics() || '{}'); } catch (e) { d = null; }
    }
    if (deviceClass() !== 'boox') {
      // Phone/other: short line only (the full ink diagnostics are
      // BOOX-specific). Prefer diagnostics fields, fall back to
      // deviceInfo() so an older shell still says something useful.
      var info = mpDeviceInfo() || {};
      var cls = (d && d.deviceClass) || info.deviceClass || deviceClass();
      var model = (d && d.model) || info.model || 'unknown device';
      var folder = d ? (d.folder ? 'yes' + (d.folderName ? ' ("' + d.folderName + '")' : '') : 'no')
        : (S.mode === 'folder' ? 'yes ("' + S.folderName + '")' : 'no');
      slot.innerHTML = '<h3>Android app</h3>' +
        '<p class="muted" id="set-android-diag">Device: ' + esc(cls) +
        (info.onyxProbe ? ' (Onyx probe: ' + esc(info.onyxProbe) + ')' : '') +
        ' · ' + esc(model) +
        ' · Storage folder: ' + esc(folder) +
        ' · App version: ' + esc((d && d.version) || info.version || 'unknown') + '</p>' +
        (deviceClass() === 'phone'
          ? '<label>Check for app updates on launch</label><div class="row">' +
            '<button class="small' + (updatePref('updateCheckDisabled') === '1' ? '' : ' toggle-on') +
            '" data-updcheck="on">On</button>' +
            '<button class="small' + (updatePref('updateCheckDisabled') === '1' ? ' toggle-on' : '') +
            '" data-updcheck="off">Off</button></div>' +
            '<div class="row" style="margin-top:0.5rem">' +
            '<button class="small" id="upd-check-now">Check for updates now</button></div>' +
            (updatePref('updateSkippedVersion')
              ? '<p class="muted">Version ' + esc(updatePref('updateSkippedVersion')) +
                ' was skipped; a newer version will still prompt. ' +
                'Checking manually shows it again.</p>'
              : '') +
            '<p class="muted">Checks GitHub Releases for Maker Place (at most ' +
            'once a day). Update opens the release page in your browser — ' +
            'nothing downloads or installs automatically.</p>'
          : '');
      $$('[data-updcheck]', slot).forEach(function (b) {
        b.addEventListener('click', function () {
          setUpdatePref('updateCheckDisabled',
            b.getAttribute('data-updcheck') === 'off' ? '1' : null);
          renderAndroidSection(p);
        });
      });
      var updNow = $('#upd-check-now', slot);
      if (updNow) updNow.addEventListener('click', function () {
        updNow.disabled = true;
        checkPhoneUpdate(true).then(function () { updNow.disabled = false; });
      });
      return;
    }
    if (!d) { slot.innerHTML = ''; return; }
    var yn = function (v) { return v ? 'yes' : 'no'; };
    var probeInfo = mpDeviceInfo() || {};
    slot.innerHTML = '<h3>Android app</h3>' +
      '<p class="muted" id="set-android-diag">Onyx SDK detected: ' + yn(d.onyxSdk) +
      (probeInfo.onyxProbe ? ' · Device probe: ' + esc(probeInfo.onyxProbe) : '') +
      ' · Raw ink: ' + esc(d.rawInkState || (d.rawInk ? 'armed' : 'not armed')) +
      ' · Strokes begun/ended: ' + (d.strokesBegun || 0) + '/' + (d.strokesEnded || 0) +
      ' · Points: ' + (d.pointsReceived || 0) +
      (d.avgPointsPerStroke !== undefined
        ? ' · Avg pts/stroke: ' + d.avgPointsPerStroke : '') +
      (d.lastCommitMs !== undefined && d.lastCommitMs >= 0
        ? ' · Last commit: ' + d.lastCommitMs + ' ms' : '') +
      (d.scribbleMode !== undefined
        ? ' · Scribble mode: ' + esc(d.scribbleMode) : '') +
      (d.scribbleTarget !== undefined
        ? ' · Scribble target: ' + esc(d.scribbleTarget) : '') +
      (d.overlayIntercepting !== undefined
        ? ' · Overlay intercepting: ' + yn(d.overlayIntercepting) : '') +
      (d.outsideTapsPassedThrough !== undefined
        ? ' · Outside taps passed: ' + d.outsideTapsPassedThrough : '') +
      (d.lastDispatchDecision
        ? ' · Last dispatch: ' + esc(d.lastDispatchDecision) : '') +
      (d.duplicatePointsDropped !== undefined
        ? ' · Duplicate points dropped: ' + d.duplicatePointsDropped : '') +
      (d.configRearms !== undefined
        ? ' · Config re-arms: ' + d.configRearms : '') +
      (d.appliedLiveWidthPx !== undefined && d.appliedLiveWidthPx > 0
        ? ' · Live ink width: ' + Number(d.appliedLiveWidthPx).toFixed(2) +
          ' px (thickness ' +
          (d.configThickness !== undefined ? d.configThickness : '?') + ')' : '') +
      (d.excludeTapsPassedThrough !== undefined
        ? ' · Chip taps passed: ' + d.excludeTapsPassedThrough : '') +
      (d.excludeRectCount !== undefined
        ? ' · Exclude rects: ' + d.excludeRectCount : '') +
      (d.inkStyle ? ' · Live ink style: ' + esc(d.inkStyle) : '') +
      (d.bitmapsCaptured !== undefined
        ? ' · Ink bitmaps captured: ' + d.bitmapsCaptured : '') +
      (d.lastBitmapKb !== undefined
        ? ' · Last bitmap: ' + d.lastBitmapKb + ' KB' : '') +
      (d.bitmapErrors !== undefined
        ? ' · Bitmap errors: ' + d.bitmapErrors +
          (d.lastBitmapError ? ' (' + esc(d.lastBitmapError) + ')' : '')
        : (d.lastBitmapError
          ? ' · Last bitmap error: ' + esc(d.lastBitmapError) : '')) +
      (d.lastFactorMin !== undefined && d.lastFactorMin >= 0
        ? ' · Last stroke factor min/avg/max: ' + d.lastFactorMin + '/' +
          d.lastFactorAvg + '/' + d.lastFactorMax +
          ' (raw norm ' + d.lastRawNormMin + '–' + d.lastRawNormMax +
          ', maxPressure ' + d.maxTouchPressure +
          (d.pressureSettings ? ', ' + esc(d.pressureSettings) : '') + ')' : '') +
      (d.scribbleRefreshExits !== undefined
        ? ' · Scribble refresh exits: ' + d.scribbleRefreshExits : '') +
      (d.rectOnlyApplies !== undefined
        ? ' · Rect-only applies: ' + d.rectOnlyApplies : '') +
      (d.coalescedConfigUpdates !== undefined
        ? ' · Coalesced updates: ' + d.coalescedConfigUpdates : '') +
      (d.lastCycleMs !== undefined && d.lastCycleMs >= 0
        ? ' · Last cycle: ' + d.lastCycleMs + ' ms (' +
          esc(d.lastCycleReason || '?') + ')' : '') +
      (d.qualityRefreshes !== undefined
        ? ' · Quality refreshes: ' + d.qualityRefreshes : '') +
      (d.refreshAttempts !== undefined
        ? ' · Refresh attempts/executed/skipped: ' + d.refreshAttempts +
          '/' + (d.qualityRefreshes || 0) + '/' + (d.refreshSkipped || 0) +
          (d.lastRefreshSkipReason && d.lastRefreshSkipReason !== 'none'
            ? ' (last skip: ' + esc(d.lastRefreshSkipReason) + ')' : '') : '') +
      (d.ackCount !== undefined ? ' · Commit acks: ' + d.ackCount : '') +
      (d.lastAckToRefreshMs !== undefined && d.lastAckToRefreshMs >= 0
        ? ' · Ack→refresh: ' + d.lastAckToRefreshMs + ' ms' : '') +
      (d.lastRefreshBbox
        ? ' · Refresh bbox: ' + esc(d.lastRefreshBbox) : '') +
      (d.canvasRectDevice
        ? ' · Canvas rect: ' + esc(d.canvasRectDevice) : '') +
      (d.rootLocationOnScreen
        ? ' · Root on screen: ' + esc(d.rootLocationOnScreen) : '') +
      (d.lastRefreshModes
        ? ' · Modes at refresh: ' + esc(d.lastRefreshModes) : '') +
      (d.refreshMethodProbe
        ? ' · Firmware refreshScreen: ' + esc(d.refreshMethodProbe) : '') +
      (d.lastRefreshError
        ? ' · Last refresh error: ' + esc(d.lastRefreshError) : '') +
      (d.epdSystemMode ? ' · EPD system: ' + esc(d.epdSystemMode) : '') +
      (d.epdViewMode ? ' · EPD view: ' + esc(d.epdViewMode) : '') +
      (d.lastInkError ? ' · Last ink error: ' + esc(d.lastInkError) : '') +
      (d.hiddenApiBypass !== undefined
        ? ' · Hidden-API bypass: ' + yn(d.hiddenApiBypass) : '') +
      (d.booxTagOpens !== undefined
        ? ' · Boox tag opens: ' + d.booxTagOpens +
          (d.lastBooxOpenPath ? ' (last: ' + esc(d.lastBooxOpenPath) + ')' : '') +
          (d.lastBooxOpenAttempts ? ' · Attempts: ' + esc(d.lastBooxOpenAttempts) : '') +
          (d.lastBooxOpenError ? ' · Open error: ' + esc(d.lastBooxOpenError) : '')
        : '') +
      ' · Storage folder: ' + (d.folder
        ? 'yes' + (d.folderName ? ' ("' + esc(d.folderName) + '")' : '')
        : 'no') +
      ' · App version: ' + esc(d.version || 'unknown') + '</p>' +
      (typeof b.resetInkOverlay === 'function'
        ? '<p><button class="small" id="set-reset-ink">Reset pen overlay</button> ' +
          '<span class="muted">If the pen draws over menus or taps stop ' +
          'registering, tap this, then reopen the sketch.</span></p>'
        : '');
    var rb = $('#set-reset-ink', slot);
    if (rb) rb.addEventListener('click', function () {
      try { b.resetInkOverlay(); toast('Pen overlay reset.'); } catch (e) {}
    });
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
    document.documentElement.setAttribute('data-theme', effectiveTheme());
    // Sketch paper: resolved from theme + setting (E Ink stays white).
    document.documentElement.style.setProperty('--canvas-bg', resolvedPaperColor());
    if (document.body) {
      document.body.classList.toggle('phone-left-hand',
        phoneUI() && st.phoneLeftHand === true);
    }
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
    var b = mpBridge();
    if (b && typeof b.saveDownload === 'function') {
      // Shell: blob -> base64 -> native save; result toasts via
      // onDownloadSaved. Large blobs can fail on conversion/bridge
      // limits — catch and say so instead of dying silently.
      blobToBase64(blob).then(function (b64) {
        try { b.saveDownload(name, blob.type || 'application/octet-stream', b64); }
        catch (e) { toast('Save failed — the file may be too large for the app bridge.'); }
      }).catch(function () {
        toast('Save failed — the file may be too large for the app bridge.');
      });
      return;
    }
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 400);
  }
  /* Asset files an element depends on: its own data.assetFile (Asset /
     3D Model elements) plus every folder-mode image item and ink-bitmap
     stroke in a sketch. Browser-mode sketch images/bitmaps are data URLs
     inside the JSON and travel on their own — only file-backed ones need
     embedding. Zip backup/export and setElementHome ride on this list,
     so bitmap PNGs are carried automatically. */
  function elementAssetFiles(el) {
    var names = [];
    if (el.data && el.data.assetFile) names.push(el.data.assetFile);
    if (el.data && el.data.booxSource && el.data.booxSource.assetFile &&
        names.indexOf(el.data.booxSource.assetFile) < 0) {
      names.push(el.data.booxSource.assetFile);
    }
    if (el.type === 'sketch' && el.data && el.data.layers) {
      el.data.layers.forEach(function (lay) {
        (lay.items || []).forEach(function (it) {
          if (it.kind === 'image' && it.assetFile && names.indexOf(it.assetFile) < 0) names.push(it.assetFile);
          if (it.kind === 'stroke' && it.bmp && it.bmp.file && names.indexOf(it.bmp.file) < 0) names.push(it.bmp.file);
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
    zip.file('templates.json', JSON.stringify(templatesList(), null, 2));
    var chain = Promise.resolve();
    templatesList().forEach(function (tpl) {
      (tpl.elements || []).forEach(function (el) {
        elementAssetFiles(el).forEach(function (name) {
          chain = chain.then(function () {
            return MPStore.readAsset({ home: 'template:' + tpl.id, data: { assetFile: name } })
              .then(function (blob) {
                if (blob) zip.file('templates/' + tpl.id + '/assets/' + name, blob);
              });
          });
        });
      });
    });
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
                          // Ink bitmaps fold back the same way: bytes
                          // become bmp.data, the file reference goes.
                          if (it.kind === 'stroke' && it.bmp && it.bmp.file === name) {
                            it.bmp.data = du; delete it.bmp.file;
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
          /* Auto-save source into Boox Sketches (v0.5.8) so the
             .note is always manually openable via BOOX Storage.
             Failure never fails the import. */
          if (!(MPStore.folderReady && MPStore.folderReady())) return null;
          var jobs = parsed.notes.map(function (note) {
            return saveToBooxSketches(note.title, note.noteId,
              new Blob([buf], { type: 'application/octet-stream' }))
              .then(function (name) {
                (report.booxSketches = report.booxSketches || []).push(name);
                els.forEach(function (e2) {
                  var s2 = booxSourceOf(e2);
                  if (s2 && s2.noteId === note.noteId) {
                    s2.sketchesPath = 'Boox Sketches/' + name;
                    touchEl(e2);
                  }
                });
              }).catch(function () {
                report.booxSketchesFailed = true;
              });
          });
          return Promise.all(jobs).then(function () {
            return syncBooxSketchesIndex();
          });
        }).then(function () {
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
      (p.getAttribute('data-float') || !breakOutAllowed('browser') ? '' : '<button class="small" id="br-break">Break out ⧉</button>') + '</div>' +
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
    // Android shell: Calc stays in-panel and the on-screen keypad is
    // the only input — the display is read-only with inputmode=none
    // so no soft keyboard ever appears for it. Web/desktop keep
    // typing (and breakout, except on phone-width layouts).
    var inShell = !!mpBridge();
    p.innerHTML = '<div class="row spread"><h2>Calc</h2>' +
      (p.getAttribute('data-float') || !breakOutAllowed('calc') ? '' : '<button class="small" id="calc-break">Break out ⧉</button>') + '</div>' +
      '<div class="card"><strong>Calculator</strong>' +
      '<input type="text" id="calc-expr" class="calc-display" style="margin-top:0.4rem" placeholder="e.g. (12.5*4)/2 + 3^2"' +
      (inShell ? ' readonly inputmode="none" autocomplete="off"' : '') + '>' +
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
          if (!inShell) expr.focus(); // shell: never summon the keyboard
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
      (p.getAttribute('data-float') || !breakOutAllowed('conv') ? '' : '<button class="small" id="conv-break">Break out ⧉</button>') + '</div>' +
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
      booxTagHTML(el) +
      '<select id="eh-status" title="Status">' + STATUSES.map(function (s) {
        return '<option' + (s === el.status ? ' selected' : '') + '>' + s + '</option>';
      }).join('') + '</select>' +
      '<input type="text" id="eh-ver" class="eh-ver" value="' + esc(el.version) + '" title="Version">' +
      '<button class="small" id="eh-present" title="Present (full-screen clean view)">Present</button>' +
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
    bindBooxTags(main);
    var presentBtn = $('#eh-present', main);
    if (presentBtn) presentBtn.addEventListener('click', function () {
      startPresentation({ eid: el.id });
    });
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
        '<input type="date" id="cl-new-due" title="Optional due date" aria-label="Optional due date">' +
        '<button class="small primary" id="cl-add">Add</button></div>' +
        (remindersAvailable()
          ? '<p class="muted">Due dates remind you on this phone at 9:00 AM on the day.</p>' : '') +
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
        row.className = 'card cl-row' + (isOverdue(item.due, item.done) ? ' overdue' : '');
        row.setAttribute('data-i', i);
        row.innerHTML = '<div class="row">' +
          (sortMode === 'manual' ? '<button class="cl-drag" title="Drag to reorder">⠿</button>' : '') +
          '<input type="checkbox" ' + (item.done ? 'checked' : '') + '>' +
          '<input type="text" class="grow" value="' + esc(item.text) + '"' +
          (item.done ? ' style="text-decoration:line-through"' : '') + '>' +
          '<button class="small danger">Delete</button></div>' +
          '<div class="row due-row"><label style="margin:0">Due</label>' +
          '<input type="date" class="cl-due" value="' + esc(item.due || '') +
          '" aria-label="Due date">' +
          '<span class="due-badge' + (isOverdue(item.due, item.done) ? ' warn-text' : ' muted') +
          '">' + esc(dueLabel(item.due, item.done)) + '</span></div>' +
          '<div class="cl-refs" style="margin-top:0.35rem"></div>';
        var refs = refChips(el, item, function () { touchEl(el); draw(); });
        $('.cl-refs', row).appendChild(refs);
        var handle = $('.cl-drag', row);
        if (handle) handle.addEventListener('pointerdown', function (e) { startClDrag(e, row, handle); });
        $('input[type="checkbox"]', row).addEventListener('change', function (e) {
          item.done = e.target.checked; touchEl(el);
          if (item.due) syncReminder(el, item, item.text);
          row.classList.toggle('overdue', isOverdue(item.due, item.done));
          var db = $('.due-badge', row);
          if (db) {
            db.textContent = dueLabel(item.due, item.done);
            db.className = 'due-badge' + (isOverdue(item.due, item.done) ? ' warn-text' : ' muted');
          }
          if (ws().settings.checklistHaptics !== false) haptic('click');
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
        $('.cl-due', row).addEventListener('change', function (e) {
          // Partial redraw: only this row's badge/overdue state.
          item.due = e.target.value || '';
          if (item.due) ensureRowId(item);
          touchEl(el);
          syncReminder(el, item, item.text);
          row.classList.toggle('overdue', isOverdue(item.due, item.done));
          var db2 = $('.due-badge', row);
          if (db2) {
            db2.textContent = dueLabel(item.due, item.done);
            db2.className = 'due-badge' + (isOverdue(item.due, item.done) ? ' warn-text' : ' muted');
          }
        });
        $('button.danger', row).addEventListener('click', function () {
          cancelReminder(el, item);
          el.data.items.splice(i, 1); touchEl(el); draw();
        });
        box.appendChild(row);
      });
      var add = function () {
        var v = $('#cl-new', main).value.trim(); if (!v) return;
        var due = ($('#cl-new-due', main) || {}).value || '';
        var newItem = { text: v, done: false, refs: [] };
        if (due) { newItem.due = due; ensureRowId(newItem); }
        el.data.items.push(newItem);
        if (due) syncReminder(el, newItem, v);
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
        '<label style="margin:0">Due <input type="date" id="tl-new-due"></label>' +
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
        row.className = 'card' + (isOverdue(entry.due, false) ? ' overdue' : '');
        row.setAttribute('data-eidx', i);
        row.innerHTML = '<div class="row"><input type="date" value="' + esc(entry.date) + '">' +
          '<input type="time" value="' + esc(entry.time || '') + '">' +
          '<span class="muted">' + esc(fmtTimeOfDay(entry.time)) + '</span>' +
          '<input type="text" class="grow" value="' + esc(entry.text) + '">' +
          '<button class="small danger">Delete</button></div>' +
          '<div class="row due-row"><label style="margin:0">Due</label>' +
          '<input type="date" class="tl-due" value="' + esc(entry.due || '') +
          '" aria-label="Due date">' +
          '<span class="due-badge' + (isOverdue(entry.due, false) ? ' warn-text' : ' muted') +
          '">' + esc(dueLabel(entry.due, false)) + '</span></div>' +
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
        $('.tl-due', row).addEventListener('change', function (e) {
          entry.due = e.target.value || '';
          if (entry.due) ensureRowId(entry);
          touchEl(el);
          syncReminder(el, entry, entry.text);
          row.classList.toggle('overdue', isOverdue(entry.due, false));
          var db = $('.due-badge', row);
          if (db) {
            db.textContent = dueLabel(entry.due, false);
            db.className = 'due-badge' + (isOverdue(entry.due, false) ? ' warn-text' : ' muted');
          }
        });
        $('button.danger', row).addEventListener('click', function () {
          cancelReminder(el, entry);
          el.data.entries.splice(i, 1); touchEl(el); draw();
        });
        box.appendChild(row);
      });
      var addEntry = function () {
        var text = $('#tl-text', main).value.trim(); if (!text) return;
        var newEntry = {
          date: $('#tl-date', main).value || new Date().toISOString().slice(0, 10),
          time: $('#tl-time', main).value || '', text: text, refs: []
        };
        var tlDue = ($('#tl-new-due', main) || {}).value || '';
        if (tlDue) { newEntry.due = tlDue; ensureRowId(newEntry); }
        el.data.entries.push(newEntry);
        if (tlDue) syncReminder(el, newEntry, text);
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
          '<td><input type="text" data-f="item" data-i="' + i + '" value="' + esc(r.item) + '">' +
          (r.barcode ? '<div class="muted">▦ ' + esc(r.barcode) + '</div>' : '') + '</td>' +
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
        '<div class="row spread" style="margin-top:0.5rem"><span class="row">' +
        '<button class="small primary" id="bom-add">+ Add row</button>' +
        '<button class="small" id="bom-scan">Scan barcode</button></span>' +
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
      $('#bom-scan', main).addEventListener('click', function () { barcodeToBom(el); });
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
  function attachFileRaw(el, file) {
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
  /* Every photo/camera/share/asset import funnels through here, so
     the Stage D compression setting applies in exactly one place
     (the shell also encodes natively with the same setting). */
  function attachFile(el, file) {
    if (uploadBlocked()) { toast('File upload is disabled in Privacy settings.'); return Promise.resolve(false); }
    return compressImageFile(file).then(function (f2) { return attachFileRaw(el, f2); });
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
        '<div id="as-preview"></div>' +
        '<div class="row" style="justify-content:center;margin-top:0.6rem">' +
        '<button class="small primary" id="as-pick"' + (blocked ? ' disabled' : '') + '>Choose file…</button>' +
        (el.data.fileName ? '<button class="small" id="as-dl">Download</button>' : '') +
        (isImageAsset(el) ? '<button class="small" id="as-ocr">Extract text</button>' : '') +
        '<input type="file" id="as-file" class="hidden"></div></div>' +
        (el.data.kind === 'voice'
          ? '<div class="card"><strong>Transcript</strong>' +
            '<p class="muted">Not automatic — on-device speech recognition is not ' +
            'bundled and nothing is sent to a server. Type what you said here if ' +
            'you want it searchable.</p>' +
            '<textarea id="as-transcript" rows="4" placeholder="Type the transcript…">' +
            esc(el.data.transcript || '') + '</textarea></div>'
          : '');
      $('#as-pick', main).addEventListener('click', function () { $('#as-file', main).click(); });
      $('#as-file', main).addEventListener('change', function (e) {
        if (e.target.files[0]) attachFile(el, e.target.files[0]).then(function (ok) { if (ok) draw(); });
      });
      var dl = $('#as-dl', main);
      if (dl) dl.addEventListener('click', function () { downloadElementFile(el); });
      var ocr = $('#as-ocr', main);
      if (ocr) ocr.addEventListener('click', function () { extractTextDlg(el); });
      var tr = $('#as-transcript', main);
      if (tr) tr.addEventListener('input', function (e) {
        el.data.transcript = e.target.value; touchEl(el);
      });
      // Preview: audio player for voice/audio assets, image for
      // photos. Only the preview node is filled once bytes load.
      var preview = $('#as-preview', main);
      if (preview && el.data.fileName && (isAudioAsset(el) || isImageAsset(el))) {
        var fillPreview = function (src) {
          if (!src || !preview.isConnected) return;
          preview.innerHTML = isAudioAsset(el)
            ? '<audio controls preload="metadata" src="' + src +
              '" style="width:100%;margin-top:0.6rem"></audio>' +
              (el.data.durationMs ? '<div class="muted">' +
                Math.round(el.data.durationMs / 1000) + ' seconds</div>' : '')
            : '<img alt="" src="' + src +
              '" style="max-width:100%;max-height:420px;margin-top:0.6rem;border-radius:8px">';
        };
        if (el.data.dataUrl) fillPreview(el.data.dataUrl);
        else MPStore.readAsset(el).then(function (blob) {
          if (blob) fillPreview(URL.createObjectURL(blob));
        }).catch(function () {});
      }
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
  EDITORS.printlog = function (main, el) {
    function draw() {
      var entries = (el.data.entries || []).slice().reverse();
      var okCount = entries.filter(function (e) { return e.result !== 'fail'; }).length;
      var grams = entries.reduce(function (sum, e) { return sum + (Number(e.grams) || 0); }, 0);
      main.innerHTML = editorHead(el) +
        '<div class="toolbar"><button class="small primary" id="pl-add">+ Log a print</button>' +
        '<span class="muted">' + entries.length + ' prints · ' + okCount + ' succeeded' +
        (entries.length ? ' (' + Math.round(okCount / entries.length * 100) + '%)' : '') +
        ' · ' + grams.toFixed(1) + ' g filament</span></div>' +
        '<div id="pl-entries">' +
        (entries.length ? '' : '<p class="muted">No prints logged yet.</p>') + '</div>';
      $('#pl-add', main).addEventListener('click', openPrintLogForm);
      var box = $('#pl-entries', main);
      entries.forEach(function (en) {
        var row = document.createElement('div');
        row.className = 'card';
        row.innerHTML = '<div class="row spread"><span><strong>' +
          (en.result === 'fail' ? '✗ Failed' : '✓ Success') + '</strong> ' +
          '<span class="muted">' + esc(fmtDate(en.at)) + '</span></span>' +
          '<button class="small danger">Delete</button></div>' +
          '<div>' + esc([en.filament, en.grams ? en.grams + ' g' : '']
            .filter(Boolean).join(' · ')) + '</div>' +
          (en.notes ? '<div class="muted">' + esc(en.notes) + '</div>' : '');
        $('button.danger', row).addEventListener('click', function () {
          el.data.entries = (el.data.entries || []).filter(function (x) { return x !== en; });
          touchEl(el); draw();
        });
        box.appendChild(row);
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
      pressGate: 0, smooth: 0, stab: 0, inkMode: false, inkStyle: 'pencil', penMode: false,
      selMode: 'single', rotLock: false, textSize: 16, unitMm: 0, snapGrid: false,
      shapeCleanup: false, fillTolerance: 32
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
      // inkStyle is per-device (see resolveInkStyle): only BOOX writes
      // the synced copy (older BOOX builds read it); phone/web preserve
      // whatever is synced instead of clobbering it with pencil.
      var syncedInkStyle = deviceClass() === 'boox' ? inkStyle
        : ((ws().settings.sketch || {}).inkStyle || 'pencil');
      ws().settings.sketch = {
        tool: tool, thickness: thickness, color: color, shapeKind: shapeKind,
        equalLock: equalLock, sizeMode: sizeMode, dimDir: dimDir,
        eraserMode: eraserMode, eraserSize: eraserSize,
        pressureOn: pressureOn, pressRamp: pressRamp, pressGain: pressGain,
        pressGate: pressGate, smooth: smoothLevel, stab: stabLevel,
        inkMode: inkMode, inkStyle: syncedInkStyle, penMode: penMode, selMode: selModeLegacy(), selTool: selTool, selRule: selRule,
        rotLock: rotLock, textSize: textSize, unitMm: data.unitMm || 10,
        snapGrid: snapGrid, shapeCleanup: shapeCleanup, fillTolerance: fillTolerance
      };
      var st = ws().settings;
      st.sketchPressure = pressureOn; st.sketchSmooth = smoothLevel; st.sketchStab = stabLevel;
      st.sketchGate = pressGate; st.sketchRamp = pressRamp; st.sketchGain = pressGain; st.inkMode = inkMode;
      MPStore.touch();
      syncNativeInk(); // thickness/colour/pressure may have changed (Android shell only)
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
    var snapGrid = SK.snapGrid === true;    // shape/dim endpoints snap to grid (Stage B 22)
    var shapeCleanup = SK.shapeCleanup === true; // pen stroke -> clean shape on lift (Stage C 32, default off)
    var fillTolerance = Math.max(0, Math.min(128, parseInt(SK.fillTolerance, 10) || 32)); // Stage D 34
    var toolBeforeDropper = null; // Stage D 35: eyedropper returns to this tool
    var rulerPts = [];            // Stage D 37: temporary measure points (never stored)
    var textSize = SK.textSize || 16;       // Text tool font size, world units (item 5)
    if (SK.unitMm) data.unitMm = SK.unitMm; // last-used grid unit wins (item 6)
    /* View transform (session-only, never saved into the drawing):
       screen = T + R(rot) · (z · world), T = (tx, ty) in unit space.
       Export ignores the view entirely and renders the sheet unrotated. */
    var view = { z: 1, tx: 0, ty: 0, rot: 0 };
    var touchPtrs = {};      // pointerId -> {x, y} client coords (touch only)
    /* Pen-mode touch classification state (see pointerdown): ignored
       pointers (palm/edge/secondary) are tracked so their move/up are
       ignored too; stylusSeenAt drives finger-pan; drawingId /
       eraserDownId identify the primary touch so secondaries can be
       told apart from it. */
    var penIgnored = new Set();
    var stylusSeenAt = 0;
    var drawingId = null, eraserDownId = null;
    function penModeActive() {
      return penMode && (tool === 'pen' || tool === 'highlight' || tool === 'eraser');
    }
    function penTouchKind(e) {
      // Contact size in CSS px (Chrome Android e.width/e.height);
      // thresholds shared with the Settings calibration readout.
      return penTouchKindFor(Math.max(e.width || 0, e.height || 0));
    }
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
    var imgCache = {};  // image source key -> {img, ok} for 'image' items + ink bitmaps
    /* ---- ink bitmaps (v0.2.0 native / web 1.6.0) ----
       A native stroke may carry a rendered PNG of itself (payload.bitmap:
       {png base64, x, y, w, h, scale}, rect in world coordinates, scale =
       bitmap px per world unit; absent for pencil/dash/render failure).
       It is stored on the item as it.bmp = {file|data, x, y, w, h, scale,
       color, bx, by, bw, bh, sig}: bx/by/bw/bh is the points bbox at
       capture and sig a signature of the RELATIVE geometry, so the bitmap
       survives move/resize (drawn mapped from capture bbox to current
       bbox) but never survives a recolour, width/style change, or a
       geometry-shape change such as an eraser split — those fall back to
       the vector hint. Undo/redo restore layers JSON including bmp, and
       the store never deletes asset files, so the bitmap returns too. */
    function pointsBBox(pts) {
      var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      (pts || []).forEach(function (pt) {
        if (pt[0] < x0) x0 = pt[0]; if (pt[0] > x1) x1 = pt[0];
        if (pt[1] < y0) y0 = pt[1]; if (pt[1] > y1) y1 = pt[1];
      });
      if (!isFinite(x0)) return { x: 0, y: 0, w: 0, h: 0 };
      return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    /* Signature of relative geometry: up to 24 sampled points normalized
       by the points bbox (translation/scale invariant, so move/resize
       keep it), their pressure factors, the point count (an eraser-split
       run is a proper subset, so its count alone already differs), plus
       width and inkStyle. Hashed (cyrb53, two seeds) to keep the stored
       JSON small. Used identically at capture and at draw. */
    function bmpSig(it) {
      var pts = it.points || [], n = pts.length, b = pointsBBox(pts);
      var m = Math.min(n, 24), parts = [n, it.width, it.inkStyle || 'pencil'];
      for (var k = 0; k < m; k++) {
        var pt = pts[m === 1 ? 0 : Math.round(k * (n - 1) / (m - 1))];
        parts.push(
          (b.w ? (pt[0] - b.x) / b.w : 0).toFixed(3),
          (b.h ? (pt[1] - b.y) / b.h : 0).toFixed(3),
          (pt[2] != null ? pt[2] : 1).toFixed(2));
      }
      var s = parts.join(','), h1 = 0xdeadbeef, h2 = 0x41c6ce57;
      for (var i = 0; i < s.length; i++) {
        var ch = s.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
      }
      h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
      h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
      return (h2 >>> 0).toString(16) + '-' + (h1 >>> 0).toString(16);
    }
    function bmpKey(bmp) {
      if (bmp.file) return 'bmp:' + bmp.file;
      if (bmp.data) return 'bmp:data:' + bmp.data.length + ':' + bmp.data.slice(-24);
      return null;
    }
    /* Seed the cache with the just-captured PNG (as a data URL) marked
       ready, so the commit paint draws the bitmap immediately instead of
       flashing the vector hint and swapping. If the decode has not
       actually finished by that first drawImage (a no-op in browsers),
       onload repaints once it has. */
    function seedBmpCache(bmp, dataUrl) {
      var key = bmpKey(bmp);
      if (!key || !dataUrl) return;
      var ent = { img: new Image(), ok: true };
      ent.ready = new Promise(function (res) { ent._readyRes = res; });
      ent.img.onload = function () { ent.ok = true; ent._readyRes(true); paint(); };
      ent.img.onerror = function () { ent.ok = false; ent._readyRes(false); paint(); };
      imgCache[key] = ent;
      ent.img.src = dataUrl;
      // Already decoded (small/cached PNG): the commit paint's drawImage
      // will land, so drop the onload repaint — no redundant refresh.
      if (ent.img.complete && ent.img.naturalWidth) { ent.img.onload = null; ent._readyRes(true); }
    }
    /* Resolve (and cache) a stroke's ink bitmap, imageFor-style: folder
       mode reads the asset file through MPStore, browser mode uses the
       stored data URL. Null while loading / on failure — the caller
       draws the vector hint meanwhile, and a finished load repaints. */
    function bmpImage(it) {
      var key = bmpKey(it.bmp);
      if (!key) return null;
      var ent = imgCache[key];
      if (ent) return ent.ok ? ent.img : null;
      ent = imgCache[key] = { img: new Image(), ok: false };
      // ent.ready settles when the bitmap is decoded (or has failed);
      // export preloads through it so the print render carries the
      // bitmap, not the vector hint, even on a cold cache.
      ent.ready = new Promise(function (res) { ent._readyRes = res; });
      ent.img.onload = function () { ent.ok = true; ent._readyRes(true); paint(); };
      ent.img.onerror = function () { ent.ok = false; ent._readyRes(false); };
      if (it.bmp.data) ent.img.src = it.bmp.data;
      else {
        var shim = { home: el.home, data: { assetFile: it.bmp.file } };
        MPStore.readAsset(shim).then(function (blob) {
          if (blob) ent.img.src = URL.createObjectURL(blob);
          else ent._readyRes(false);
        }).catch(function () { ent._readyRes(false); });
      }
      return null;
    }
    /* Preload every visible stroke bitmap (valid ones only — the same
       colour/sig guards drawStrokeBitmap applies) and settle when all
       have decoded or failed. A failed bitmap still exports as its
       vector hint; it just must not race the render. */
    function preloadStrokeBitmaps() {
      var waits = [];
      data.layers.forEach(function (lay) {
        if (!lay.visible) return;
        (lay.items || []).forEach(function (it) {
          if (it.kind !== 'stroke' || it.tool === 'highlight' || !it.bmp) return;
          if (!(it.bmp.file || it.bmp.data) || it.bmp.color !== it.color) return;
          if (it.bmp.sig !== bmpSig(it)) return;
          bmpImage(it); // starts the load / fills the cache entry
          var ent = imgCache[bmpKey(it.bmp)];
          if (ent && ent.ready) waits.push(ent.ready);
          else if (ent && !ent.ok) {
            // Cache entry from before ready promises existed (seeded
            // entries always have one now): wait for decode directly.
            waits.push(new Promise(function (res) {
              if (ent.img.complete) { res(!!ent.img.naturalWidth); return; }
              ent.img.addEventListener('load', function () { res(true); });
              ent.img.addEventListener('error', function () { res(false); });
            }));
          }
        });
      });
      return Promise.all(waits);
    }
    /* Draw the stroke's ink bitmap if it is still valid for the item as
       it stands now; returns false (caller draws the vector hint) when
       there is no bitmap, it is stale (recolour / width / style / shape
       change — colour + sig guard), or the image has not loaded yet.
       The capture rect is mapped from the capture points bbox to the
       current points bbox, so translation and resize carry the bitmap
       along; rotation is already applied by drawItem about the centre. */
    function drawStrokeBitmap(c, it) {
      var bmp = it.bmp;
      if (!bmp || it.tool === 'highlight') return false;
      if (!(bmp.file || bmp.data) || bmp.color !== it.color) return false;
      if (!isFinite(bmp.x) || !isFinite(bmp.y) ||
          !(bmp.w > 0) || !(bmp.h > 0) || bmp.sig !== bmpSig(it)) return false;
      var img = bmpImage(it);
      if (!img) return false;
      var cb = pointsBBox(it.points || []);
      var sx = bmp.bw > 0 ? cb.w / bmp.bw : 1;
      var sy = bmp.bh > 0 ? cb.h / bmp.bh : 1;
      c.drawImage(img,
        cb.x + (bmp.x - bmp.bx) * sx, cb.y + (bmp.y - bmp.by) * sy,
        bmp.w * sx, bmp.h * sy);
      return true;
    }
    var pressureOn = SK.pressureOn !== false;
    // Live ink style (BOOX native pen styles, v0.1.9), per-device:
    // the picker (BOOX only) pins a localStorage override for the
    // BOOX class; phone/web/desktop resolve to pencil unless a style
    // was stored for their own class, so a synced charcoal never
    // leaks into their strokes (live preview or committed hint).
    // Existing strokes render from their own stored inkStyle.
    var inkStyle = resolveInkStyle(SK.inkStyle);
    // Smooth and Stabilizer are 0–10 scales (Queue #3). The settings were
    // migrated at boot; per-stroke smooth values are migrated just below.
    var smoothLevel = Math.min(10, Math.max(0, parseInt(SK.smooth, 10) || 0));
    var stabLevel = Math.min(10, Math.max(0, parseInt(SK.stab, 10) || 0));
    // Pen mode (phone companion): capacitive-stylus palm rejection for
    // web ink. Persisted in settings.sketch.penMode via SKDEF above.
    var penMode = SK.penMode === true;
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
    /* Native ink overlay state (Android shell only; inert on web):
       inkState off -> requested -> armed (shell confirmed via
       onInkReady) or failed (error/timeout: WebView ink, retry on the
       next Pen-tool activation). inkActive mirrors armed only — it is
       the suppression gate, so it must never be set on request. */
    var inkState = 'off';
    var inkActive = false;
    var inkNativeOn = false; // inkSetActive(true) sent, false not yet sent
    var inkTimer = null;
    var inkClosed = false; // editor closing: never reactivate (cleanup saves settings)
    var lastInkConfigJson = null;
    var lastPaintW = 0, lastPaintH = 0; // canvas backing size at last full paint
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
    var lastTouchFactor = null; // pen-mode factor EMA state (per stroke)
    function pressFactor(e, peek) {
      if (!pressureOn) return 1;
      var pr;
      if (penMode && e && e.pointerType === 'touch') {
        // Chrome Android touch pressure is usually a fixed 0 or 0.5
        // (no real sensor behind it); e.width/e.height carry the
        // contact geometry in CSS px instead. Prefer a genuinely
        // varying pressure when the device reports one, else derive
        // pseudo-pressure from contact size: a fine stylus tip maps
        // low, a pressed/wide contact maps to full. Unknown size
        // falls back to the usual touch default. The result still
        // runs through the gate/ramp/gain below.
        if (e.pressure > 0 && e.pressure !== 0.5) pr = e.pressure;
        else {
          var contact = Math.max(e.width || 0, e.height || 0);
          pr = contact > 1
            ? Math.min(1, Math.max(0.25, 0.25 + (contact - 8) * (0.75 / 20)))
            : 0.6;
        }
      } else {
        pr = (e && e.pressure && e.pressure > 0) ? e.pressure : 0.6;
      }
      if (pr <= pressGate) pr = 0;
      else pr = (pr - pressGate) / (1 - pressGate);
      pr = Math.pow(pr, RAMP_EXP[pressRamp] || 1);
      var factor = 0.5 + pr * pressGain;
      /* Pen-mode contact size is noisy sample to sample; raw factors
         bead the line (width jumps per segment). Smooth with an EMA
         across the stroke. Predicted-tail samples peek without
         mutating the state. */
      if (penMode && e && e.pointerType === 'touch') {
        if (lastTouchFactor == null) {
          if (!peek) lastTouchFactor = factor;
          return factor;
        }
        var smoothed = lastTouchFactor * 0.55 + factor * 0.45;
        if (!peek) lastTouchFactor = smoothed;
        return smoothed;
      }
      return factor;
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
      [['select', 'Select'], ['pen', 'Pen'], ['highlight', 'Highlight'],
       ['eraser', 'Eraser'], ['shape', 'Shape'], ['dim', 'Dim'], ['label', 'Label'],
       ['text', 'Text'], ['fill', 'Fill'], ['dropper', 'Eyedropper'],
       ['ruler', 'Ruler']].map(function (t) {
        return '<button class="small" data-tool="' + t[0] + '">' + t[1] + '</button>';
      }).join('') +
      '</div>' +
      '<div class="sketch-main"><div class="sketch-canvas-box"><canvas class="sketch" id="sk-canvas" width="960" height="660"></canvas>' +
      '<button id="sk-rotlock" class="sk-rotchip sk-rotlock" aria-label="Rotation lock" title="Rotation lock: two-finger twist will not rotate the view">🔓</button>' +
      '<div id="sk-rotchip" class="sk-rotchip hidden" title="View rotation — tap to reset"></div>' +
      '<div id="sk-rulerchip" class="sk-rulerchip hidden" role="status"></div></div></div>' +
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
      '<label style="margin:0"><input type="checkbox" id="sk-snap"' + (snapGrid ? ' checked' : '') + '> Snap to grid — shape and dimension endpoints land on grid points</label>' +
      '<label style="margin:0"><input type="checkbox" id="sk-cleanup"' + (shapeCleanup ? ' checked' : '') + '> Shape cleanup — a pen stroke that looks like a line, circle or rectangle becomes that shape on lift (undoable)</label>' +
      '<div class="row"><button class="small" id="sk-export">Export preview</button>' +
      '<button class="small" id="sk-copy">Copy image</button></div></div>' +
      '<div class="sk-set-block"><strong>Layers</strong><div id="sk-layers"></div></div>' +
      '</div>' +
      '<button id="sk-settoggle" title="Show or hide the tool settings column">›</button>' +
      '</div></div>';
    var canvas = $('#sk-canvas', main), ctx = canvas.getContext('2d');

    /* ---- native ink overlay (Route 2, Android shell only) ----
       Active only while: bridge present, no ink error this session, Pen
       tool selected (highlight/eraser/etc. stay WebView-handled), and
       the active layer is unlocked. syncNativeInk() is called from
       paint() (covers view transform + canvas rect changes, including
       ResizeObserver refits and gesture/glide frames) and from
       saveSketchSettings() (tool settings); identical configs are
       deduped so paint-heavy paths do not spam the bridge.

       Transform conversion: internally, in unit space (1 unit = W
       across the canvas CSS width),
           unit = T + R(rot) . (z . world),   T = (view.tx, view.ty)
       and CSS px relative to the canvas = unit * unitCss where
       unitCss = canvasCssWidth / W. So
           css = unitCss.T + R(rot) . (unitCss.z . world).
       The bridge contract applies its offset BEFORE rotation:
           css = R(rotationDeg) . (scale . world + offset)
       Matching terms: scale = unitCss * z, rotationDeg = rot in
       degrees, and R(rot) . offset = unitCss . T, i.e.
           offset = R(-rot) . (unitCss . T).                        */
    function inkColorGray(hex) {
      var m = /^#([0-9a-f]{6})$/i.exec(String(hex || ''));
      if (!m) {
        var m3 = /^#([0-9a-f]{3})$/i.exec(String(hex || ''));
        if (!m3) return 0;
        m = [null, m3[1].split('').map(function (c) { return c + c; }).join('')];
      }
      var n = parseInt(m[1], 16);
      var gray = 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
      return Math.max(0, Math.min(255, Math.round(gray)));
    }
    var excludeScanCache = null; // { t, key, rects }
    function collectExcludeRects(canvasRect) {
      var now = Date.now();
      var key = [canvasRect.left, canvasRect.top,
        canvasRect.width, canvasRect.height].join(',');
      if (excludeScanCache && excludeScanCache.key === key &&
          now - excludeScanCache.t < 200) {
        return excludeScanCache.rects;
      }
      var rects = [];
      try {
        // Interactive leaves AND overlay surfaces: a modal/search/
        // toast/float surface over the canvas must pass pen taps
        // through even where the tap lands on the surface itself,
        // not a control (v0.1.9 — the new-idea type picker is a
        // .modal-back over the canvas; its buttons were scanned in
        // v0.1.8 but the surface was not, and nothing re-synced the
        // config when the modal opened). Panel/rail/inspector/tool
        // columns are included too: they normally sit beside the
        // canvas and clip away, but any layout state that floats
        // them over it is then covered.
        var els = document.querySelectorAll(
          'button, select, input, textarea, a[href], [role="button"], ' +
          '.sk-rotchip, .sk-suggest, .sk-textedit, .float-win, ' +
          '.modal-back, .modal, .search-back, .search-box, ' +
          '#toast, #update-banner, #find-bar, ' +
          '.tab, .chip, .list-item, .layer-row, .cl-drag, ' +
          '#rail, #panel, #inspector, #topbar, #statusline, ' +
          '.sketch-tools-v, .sketch-settings, #sk-controls');
        for (var i = 0; i < els.length; i++) {
          var elx = els[i];
          if (elx === canvas || elx.closest('.hidden')) continue;
          var er = elx.getBoundingClientRect();
          if (!(er.width > 0 && er.height > 0)) continue;
          var x0 = Math.max(er.left, canvasRect.left);
          var y0 = Math.max(er.top, canvasRect.top);
          var x1 = Math.min(er.right, canvasRect.right);
          var y1 = Math.min(er.bottom, canvasRect.bottom);
          if (x1 - x0 < 4 || y1 - y0 < 4) continue; // no real overlap
          rects.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
        }
        // Merge: drop rects contained in another (modal buttons
        // inside .modal-back, chips inside panels) and exact
        // duplicates, largest first so surfaces win the cap.
        rects.sort(function (a, b) {
          return (b.w * b.h - a.w * a.h) || (a.y - b.y) || (a.x - b.x);
        });
        var merged = [];
        rects.forEach(function (r) {
          var contained = merged.some(function (m) {
            return r.x >= m.x - 0.5 && r.y >= m.y - 0.5 &&
              r.x + r.w <= m.x + m.w + 0.5 && r.y + r.h <= m.y + m.h + 0.5;
          });
          if (!contained && merged.length < 64) merged.push(r);
        });
        // Deterministic order: native compares exclude lists
        // positionally, so scan order must not churn cycles.
        merged.sort(function (a, b) {
          return (a.y - b.y) || (a.x - b.x) || (a.w - b.w) || (a.h - b.h);
        });
        rects = merged;
      } catch (e) { rects = []; }
      excludeScanCache = { t: now, key: key, rects: rects };
      return rects;
    }
    function inkConfig() {
      var r = canvas.getBoundingClientRect();
      var cssW = r.width || canvas.clientWidth || W;
      var cssH = r.height || canvas.clientHeight || H;
      var unitCss = cssW / W;
      var cos = Math.cos(view.rot), sin = Math.sin(view.rot);
      var deg = view.rot * 180 / Math.PI;
      deg = ((deg + 180) % 360 + 360) % 360 - 180;
      // Floating controls over the canvas must stay pen-tappable
      // while native ink is armed: send their rects as exclude
      // rects so native passes stylus taps there through to the
      // WebView instead of capturing them as stroke dots. v0.1.4
      // covered only the rotation chips; owner report (v0.1.7):
      // after making a new idea, buttons overlapping the canvas
      // were drawn on instead of tapped. So scan ALL visible
      // interactive elements and keep those overlapping the canvas
      // rect — chips, selection-bar/floating-window/modal controls,
      // the inline text editor, anything a layout state floats
      // over the canvas. Rects are clipped to the canvas (dispatch
      // only matters inside it). The scan is cached for 200 ms
      // (inkConfig runs from paint(), including gesture frames)
      // and invalidated early if the canvas rect itself moves.
      var excludeRects = collectExcludeRects(r);
      return {
        rect: { x: r.left || 0, y: r.top || 0, w: cssW, h: cssH },
        excludeRects: excludeRects,
        dpr: window.devicePixelRatio || 1,
        scale: unitCss * view.z,
        offsetX: unitCss * (cos * view.tx + sin * view.ty),
        offsetY: unitCss * (-sin * view.tx + cos * view.ty),
        rotationDeg: deg,
        thickness: thickness,
        color: color,
        colorGray: inkColorGray(color),
        pressure: pressureOn,
        ramp: pressRamp,
        gain: pressGain,
        gate: pressGate,
        style: inkStyle
      };
    }
    function inkWanted() {
      // Native ink arms on BOOX class only; bridge present but class
      // phone/other/unknown never arms it (web ink instead).
      if (!mpBridge() || deviceClass() !== 'boox' || inkClosed || tool !== 'pen' || !canvas) return false;
      var lay = activeLayer();
      return !(lay && lay.locked);
    }
    function inkSendOff() {
      if (!inkNativeOn) return;
      inkNativeOn = false;
      var cfg = lastInkConfigJson;
      lastInkConfigJson = null;
      var b = mpBridge();
      if (b && typeof b.inkSetActive === 'function') {
        try { b.inkSetActive(false, cfg || JSON.stringify(inkConfig())); } catch (e) {}
      }
    }
    function deactivateNativeInk() {
      if (inkTimer) { clearTimeout(inkTimer); inkTimer = null; }
      inkState = 'off';
      inkActive = false;
      inkSendOff();
    }
    function onNativeInkReady() {
      if (inkState !== 'requested') return; // late/duplicate: ignore
      if (inkTimer) { clearTimeout(inkTimer); inkTimer = null; }
      inkState = 'armed';
      inkActive = true; // only now may WebView ink be suppressed
    }
    function onNativeInkError() {
      if (inkTimer) { clearTimeout(inkTimer); inkTimer = null; }
      if (inkState === 'requested' || inkState === 'armed') inkState = 'failed';
      inkActive = false;
      inkSendOff();
    }
    function onNativeAppResume() {
      // v0.5.2: shell disarmed raw ink on pause (external activity).
      // Reset handshake so syncNativeInk re-arms from scratch with
      // current rect/excludes, or stays off if ink no longer wanted.
      if (inkTimer) { clearTimeout(inkTimer); inkTimer = null; }
      inkState = 'off'; inkActive = false; inkNativeOn = false;
      lastInkConfigJson = null;
      syncNativeInk();
    }
    function syncNativeInk() {
      var b = mpBridge();
      if (!b || typeof b.inkSetActive !== 'function' || !canvas) return;
      if (!inkWanted()) { deactivateNativeInk(); return; }
      if (inkState === 'failed') return; // retry on next activation toggle
      var cfgJson = JSON.stringify(inkConfig());
      try {
        if (inkState === 'off') {
          inkState = 'requested';
          lastInkConfigJson = cfgJson;
          inkNativeOn = true;
          b.inkSetActive(true, cfgJson);
          if (inkState === 'requested') {
            inkTimer = setTimeout(function () {
              inkTimer = null;
              if (inkState !== 'requested') return;
              inkState = 'failed';
              inkActive = false;
              inkSendOff();
              if (!mpInkFailed) {
                mpInkFailed = true;
                toast('Native ink unavailable — drawing in the WebView instead.');
              }
            }, 1000);
          }
        } else if (cfgJson !== lastInkConfigJson) {
          lastInkConfigJson = cfgJson;
          if (typeof b.inkUpdateConfig === 'function') b.inkUpdateConfig(cfgJson);
          else b.inkSetActive(true, cfgJson);
        }
      } catch (e) {
        if (window.MPAndroidEvents && window.MPAndroidEvents.onInkError) {
          window.MPAndroidEvents.onInkError(String(e && e.message || e));
        } else { inkState = 'failed'; inkActive = false; inkNativeOn = false; }
      }
    }
    /* A finished native stroke arrives in world coordinates with a
       per-point pressure factor. Commit it exactly like a WebView pen
       stroke: same item shape, current colour/width/smooth, pushUndo
       first, then changed() (touchEl save + repaint). */
    function onNativeStroke(json) {
      var payload = json;
      if (typeof json === 'string') {
        try { payload = JSON.parse(json); } catch (e) { return; }
      }
      if (!payload || !Array.isArray(payload.points) || !payload.points.length) return;
      var pts = [];
      for (var i = 0; i < payload.points.length; i++) {
        var pt = payload.points[i];
        if (!pt || !isFinite(pt[0]) || !isFinite(pt[1])) continue;
        var prev = pts[pts.length - 1];
        if (prev && prev[0] === pt[0] && prev[1] === pt[1]) continue; // exact repeat
        pts.push([pt[0], pt[1], isFinite(pt[2]) ? pt[2] : 1]);
      }
      // Part A2 guard: a stroke must never gain a closing segment back
      // to its start. The native pipeline is fixed to deliver each
      // point once (monotonic timestamps); this drops a trailing point
      // that exactly duplicates the first, belt-and-braces.
      if (pts.length > 2) {
        var first = pts[0], last = pts[pts.length - 1];
        if (last[0] === first[0] && last[1] === first[1]) pts.pop();
      }
      if (!pts.length) return;
      var lay = activeLayer();
      if (lay.locked) { toast('Layer is locked.'); ackInkCommit(); return; }
      pushUndo();
      if (shapeCleanup) {
        var cleanShape = recognizeStrokeShape(pts, color, thickness);
        if (cleanShape) {
          lay.items.push(cleanShape);
          touchEl(el);
          paint(); // native ink floated above; repaint shows the shape
          ackInkCommit();
          return;
        }
      }
      var item = {
        kind: 'stroke', tool: 'pen', color: color, width: thickness,
        smooth: smoothLevel, inkStyle: inkStyle, points: pts
      };
      // Ink bitmap (native v0.2.0): optional rendered PNG of this stroke.
      // Folder mode persists it as an asset file beside the sketch;
      // browser mode keeps the data URL in the JSON, but only up to
      // ~350k base64 chars — beyond that the stroke keeps just its
      // vector hint rather than bloating browser storage. Either way
      // the cache is seeded from the payload so the commit paint below
      // already shows the bitmap. A folder write failure drops bmp and
      // repaints onto the hint; the stroke itself is never lost.
      var bm = payload.bitmap;
      if (bm && typeof bm.png === 'string' && bm.png &&
          isFinite(bm.x) && isFinite(bm.y) && bm.w > 0 && bm.h > 0) {
        var bb = pointsBBox(pts);
        var bmp = {
          x: bm.x, y: bm.y, w: bm.w, h: bm.h,
          scale: isFinite(bm.scale) ? bm.scale : 1,
          color: color, bx: bb.x, by: bb.y, bw: bb.w, bh: bb.h,
          sig: bmpSig(item)
        };
        var dataUrl = 'data:image/png;base64,' + bm.png;
        if (S.mode === 'folder') {
          bmp.file = el.id + '-ink-' + MPStore.uid('ink') + '.png';
          item.bmp = bmp;
          seedBmpCache(bmp, dataUrl);
          var dropBmp = function () {
            if (item.bmp === bmp) { delete item.bmp; touchEl(el); paint(); }
          };
          try {
            var bin = atob(bm.png), bytes = new Uint8Array(bin.length);
            for (var bi = 0; bi < bin.length; bi++) bytes[bi] = bin.charCodeAt(bi);
            MPStore.saveAsset(
              { home: el.home, data: { assetFile: bmp.file } },
              new Blob([bytes], { type: 'image/png' })
            ).catch(dropBmp);
          } catch (e) { dropBmp(); }
        } else if (bm.png.length <= 350000) {
          bmp.data = dataUrl;
          item.bmp = bmp;
          seedBmpCache(bmp, dataUrl);
        }
      }
      lay.items.push(item);
      touchEl(el);
      // Partial redraw: the canvas already shows the scene (native ink
      // floated above it), so draw only the new stroke instead of a
      // full repaint + options/layers/selection DOM rebuilds. Falls
      // back to a full paint if the canvas size moved since last paint.
      if (!paintStrokeOnly(item)) paint();
      ackInkCommit();
    }
    function ackInkCommit() {
      var b = mpBridge();
      if (!b || typeof b.inkCommitAck !== 'function') return;
      // Double rAF: ack only after the compositor has presented the
      // committed stroke, so the native quality region refresh
      // reveals the new pixels instead of the previous DU frame
      // (v0.1.7 pressure-reveal troubleshooting).
      var send = function () { try { b.inkCommitAck(); } catch (e) {} };
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(function () { requestAnimationFrame(send); });
      } else send();
    }
    function paintStrokeOnly(item) {
      var dpr = window.devicePixelRatio || 1;
      var cssW = canvas.clientWidth || 960;
      var cssH = canvas.clientHeight || 660;
      if (Math.round(cssW * dpr) !== lastPaintW ||
          Math.round(cssH * dpr) !== lastPaintH || !lastPaintW) return false;
      var unit = canvas.width / W;
      var vcos = Math.cos(view.rot), vsin = Math.sin(view.rot);
      ctx.setTransform(unit * view.z * vcos, unit * view.z * vsin,
        -unit * view.z * vsin, unit * view.z * vcos, unit * view.tx, unit * view.ty);
      drawItem(ctx, item);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      return true;
    }
    if (mpBridge()) {
      mpStrokeHandler = onNativeStroke;
      mpInkErrorHandler = onNativeInkError;
      mpInkReadyHandler = onNativeInkReady;
      mpAppResumeHandler = onNativeAppResume;
    }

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
      // Theme + paper setting (E Ink always white). Export/copy use
      // this same colour — what you see is what prints.
      return resolvedPaperColor();
    }
    /* Snap-to-grid (Stage B 22): one grid square is unitMm x pxPerMm
       world units, anchored at the world origin like the drawn grid. */
    function gridStep() { return (data.unitMm || 10) * (data.pxPerMm || 3); }
    function snapPoint(p) {
      if (!snapGrid) return p;
      var step = gridStep();
      if (!(step > 0)) return p;
      return { x: Math.round(p.x / step) * step, y: Math.round(p.y / step) * step };
    }
    /* Tiles the template over the visible world rectangle [x0,y0]-[x1,y1].
       The canvas is infinite, so the pattern is anchored to the world
       origin and drawn wherever the view currently is. One square is
       unitMm millimetres: step (world px) = unitMm × pxPerMm, the same
       conversion the dimension auto-measure uses. */
    function drawGrid(c, unit, x0, y0, x1, y1) {
      if (data.template === 'blank') return;
      // BOOX Queue item 1: on E Ink the desktop-tuned dots (1.6 device-px
      // radius at 50% blue-grey) wash out to invisibility in greyscale.
      // The E Ink theme gets bigger, near-black dots/lines with sizes
      // floored in DEVICE pixels (radius/width below are divided by
      // `unit`, which is device px per world unit, so they hold at any
      // zoom/DPR). Other themes keep the original values exactly.
      var eink = document.documentElement.getAttribute('data-theme') === 'eink';
      // Dark paper (Dark Pro auto / Dark swatch): lighten the grid so
      // it stays visible; light-paper values are unchanged.
      var darkPaper = !eink && resolvedPaperColor() === PAPER_SWATCHES.dark;
      c.save();
      c.strokeStyle = eink ? 'rgba(0,0,0,0.55)'
        : darkPaper ? 'rgba(160,175,200,0.35)' : 'rgba(90,110,140,0.35)';
      c.fillStyle = eink ? 'rgba(0,0,0,0.8)'
        : darkPaper ? 'rgba(160,175,200,0.55)' : 'rgba(90,110,140,0.5)';
      c.lineWidth = (eink ? 1.6 : 1) / unit;
      var step = (data.unitMm || 10) * (data.pxPerMm || 3);
      while (step * unit < 4) step *= 5; // keep loops bounded when zoomed far out
      var gx0 = Math.floor(x0 / step) * step, gy0 = Math.floor(y0 / step) * step;
      if (data.template === 'dots') {
        for (var x = gx0; x <= x1; x += step) for (var y = gy0; y <= y1; y += step) {
          c.beginPath(); c.arc(x, y, (eink ? 2.8 : 1.6) / unit, 0, 7); c.fill();
        }
      } else {
        var major = step * 5;
        for (var gx = gx0; gx <= x1; gx += step) {
          c.beginPath(); c.moveTo(gx, y0); c.lineTo(gx, y1);
          c.strokeStyle = (data.template === 'graph' && Math.round(gx / step) % 5 === 0)
            ? (eink ? 'rgba(0,0,0,0.9)' : darkPaper ? 'rgba(160,175,200,0.7)' : 'rgba(90,110,140,0.7)')
            : (eink ? 'rgba(0,0,0,0.55)' : darkPaper ? 'rgba(160,175,200,0.3)' : 'rgba(90,110,140,0.3)');
          c.stroke();
        }
        for (var gy = gy0; gy <= y1; gy += step) {
          c.beginPath(); c.moveTo(x0, gy); c.lineTo(x1, gy);
          c.strokeStyle = (data.template === 'graph' && Math.round(gy / step) % 5 === 0)
            ? (eink ? 'rgba(0,0,0,0.9)' : darkPaper ? 'rgba(160,175,200,0.7)' : 'rgba(90,110,140,0.7)')
            : (eink ? 'rgba(0,0,0,0.55)' : darkPaper ? 'rgba(160,175,200,0.3)' : 'rgba(90,110,140,0.3)');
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
        /* Ink bitmap first: a still-valid native-rendered PNG replaces
           the vector hint entirely (export and paintStrokeOnly share
           this renderer, so they agree). Stale/unloaded -> hint below. */
        if (!drawStrokeBitmap(c, it)) {
        c.strokeStyle = it.tool === 'highlight' ? 'rgba(232,200,50,0.55)' : it.color;
        /* Live-ink style hint (v0.1.9, strengthened web 1.6.0): strokes
           drawn with a BOOX native style keep a clear hint of its feel
           when committed and on every platform — an approximation, not
           SDK emulation. Pencil/highlight/old strokes render exactly as
           before; dash keeps its pattern. All randomness is seeded
           (index+coords) so repaints are identical, no flicker, and
           grain work is capped/stride-sampled so a 500-point charcoal
           stroke stays cheap. */
        var inkSt = it.tool === 'highlight' ? 'pencil' : (it.inkStyle || 'pencil');
        /* Phone clean-lines rule (v0.5.0 dotted-line audit): strokes
           stamped charcoal/brush on the BOOX (or by pre-v0.4.0 phone
           builds that inherited the synced style) render their grain /
           dry-brush breaks on every platform — on the phone that reads
           as a dotted, beaded path, which the owner flagged twice.
           Rendering-side only, data untouched: on the phone class,
           charcoal renders as clean pencil and brush as fountain
           (taper kept, breaks dropped). BOOX/desktop/web keep the
           faithful hint; dash stays dash everywhere (it was chosen). */
        if (deviceClass() === 'phone') {
          if (inkSt === 'charcoal' || inkSt === 'charcoal2') inkSt = 'pencil';
          else if (inkSt === 'brush') inkSt = 'fountain';
        }
        /* Imported fill (BOOX pen 37 / geo shapes): fill the closed
           outline under the stroke rendering below. */
        if (it.fill && (it.points || []).length > 2) {
          c.fillStyle = it.fill;
          c.beginPath();
          it.points.forEach(function (p, i) {
            if (i) c.lineTo(p[0], p[1]); else c.moveTo(p[0], p[1]);
          });
          c.closePath(); c.fill();
        }
        var isChar = inkSt === 'charcoal' || inkSt === 'charcoal2';
        c.lineJoin = (inkSt === 'square' || inkSt === 'marker') ? 'miter' : 'round';
        c.lineCap = (inkSt === 'square' || inkSt === 'marker') ? 'square' : 'round';
        if (inkSt === 'marker') c.globalAlpha = 0.55;
        var hmul = it.tool === 'highlight' ? 3 : 1, pts = it.points || [];
        function pf(pt) { return (pt && pt[2] != null) ? pt[2] : 1; }
        function jit(i, pt) {
          var s = Math.sin(i * 127.1 + pt[0] * 311.7 + pt[1] * 74.7) * 43758.5453;
          return s - Math.floor(s);
        }
        var sp = pts;
        if (!it.smooth && pts.length > 2 &&
            (inkSt === 'pencil' || it.tool === 'highlight')) {
          sp = pts.map(function (pt, i2) {
            var pa = pts[Math.max(0, i2 - 1)], ne = pts[Math.min(pts.length - 1, i2 + 1)];
            return [pt[0], pt[1],
              pf(pa) * 0.25 + pf(pt) * 0.5 + pf(ne) * 0.25];
          });
        }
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
        /* Arc position per point, for end tapers: taperK runs 0 at the
           very ends to 1 once taperWorld units in from either end (brush
           long and near-total, fountain short and slight). */
        var n = sp.length, cum = [0], totalArc = 0;
        for (var ai = 1; ai < n; ai++) {
          totalArc += Math.hypot(sp[ai][0] - sp[ai - 1][0], sp[ai][1] - sp[ai - 1][1]);
          cum.push(totalArc);
        }
        var taperWorld = inkSt === 'brush'
          ? Math.min(Math.max(totalArc * 0.14, it.width * 2), it.width * 16 + 24)
          : Math.min(Math.max(totalArc * 0.06, it.width), it.width * 6 + 10);
        function taperKAt(arc) {
          if (n <= 1 || !totalArc) return 1;
          return Math.min(1, Math.min(arc, totalArc - arc) / Math.max(0.001, taperWorld));
        }
        function taperK(i) { return taperKAt(cum[i]); }
        // Width multiplier for a pressure factor f under the style hint.
        // i/pt/ang/k: point index, point, segment angle, taper 0..1.
        function wf(f, i, pt, ang, k) {
          if (inkSt === 'brush') {
            // Exaggerated pressure range, tapering to near-zero at both
            // ends (scaled by arc position and pressure together).
            var bf = Math.max(0.05, Math.min(3.4, 0.12 + (f - 0.5) * 2.3));
            return bf * (0.04 + 0.96 * Math.pow(k, 0.65));
          }
          if (inkSt === 'fountain') {
            // Smooth pressure width with a slight end taper — visibly
            // not pencil, which is flat f with no taper.
            var ff = Math.max(0.35, Math.min(2, 0.5 + (f - 0.5) * 0.95));
            return ff * (0.5 + 0.5 * k);
          }
          if (inkSt === 'marker') {
            // Flat, wide, barely pressure-responsive.
            return Math.max(1.6, 1.85 + 0.2 * (f - 0.5));
          }
          if (inkSt === 'charcoal') return f * (0.75 + 0.55 * jit(i, pt));
          if (inkSt === 'charcoal2') return f * 1.18 * (0.68 + 0.7 * jit(i, pt));
          if (inkSt === 'square') {
            // Flat nib: strong direction modulation (thin along the nib,
            // broad across it).
            return f * (0.3 + 1.6 * Math.abs(Math.sin(ang || 0)));
          }
          return f; // pencil / highlight / dash baseline, unchanged
        }
        if (n === 1) {
          c.fillStyle = c.strokeStyle;
          if (isChar) c.globalAlpha = inkSt === 'charcoal' ? 0.75 : 0.9;
          c.beginPath(); c.arc(sp[0][0], sp[0][1],
            Math.max(0.4, it.width * wf(pf(sp[0]), 0, sp[0],
              inkSt === 'square' ? Math.PI / 4 : 0, 1) * hmul / 2), 0, 7); c.fill();
          if (isChar) {
            // A tap of charcoal is a grainy blot, not a clean disc.
            c.globalAlpha = 0.5;
            c.beginPath();
            for (var gi = 0; gi < 14; gi++) {
              var ga = jit(gi + 500, sp[0]) * 6.283, gr = it.width * (0.5 + jit(gi + 600, sp[0]));
              c.moveTo(sp[0][0] + Math.cos(ga) * gr, sp[0][1] + Math.sin(ga) * gr);
              c.arc(sp[0][0] + Math.cos(ga) * gr, sp[0][1] + Math.sin(ga) * gr,
                Math.max(0.35, it.width * 0.09), 0, 7);
            }
            c.fill();
          }
        } else if ((inkSt === 'dash' || it.dash) && n > 1) {
          // One path so the dash pattern runs continuously (per-
          // segment stroking would restart it every segment).
          var avgF = 0;
          sp.forEach(function (pt) { avgF += pf(pt); });
          avgF /= n;
          c.lineWidth = Math.max(0.3, it.width * avgF * hmul);
          if (c.setLineDash) c.setLineDash(it.dash ||
            [it.width * 2.4, it.width * 1.7]);
          c.beginPath(); c.moveTo(sp[0][0], sp[0][1]);
          for (var di = 1; di < n; di++) c.lineTo(sp[di][0], sp[di][1]);
          c.stroke();
          if (c.setLineDash) c.setLineDash([]);
        } else if (n > 1) {
          /* Segment list shared by the smooth (midpoint quadratics) and
             raw (straight) paths, so every hint applies to both. Pencil
             widths/alphas/order are exactly the pre-hint rendering. */
          var segs = [];
          if (it.smooth && n > 2) {
            var sx = sp[0][0], sy = sp[0][1];
            for (var qi = 1; qi < n - 1; qi++) {
              var ex = (sp[qi][0] + sp[qi + 1][0]) / 2, ey = (sp[qi][1] + sp[qi + 1][1]) / 2;
              segs.push({ x0: sx, y0: sy, cx: sp[qi][0], cy: sp[qi][1], x1: ex, y1: ey,
                i: qi, i0: qi, i1: qi, pt: sp[qi], arc: cum[qi],
                ang: Math.atan2(sp[qi + 1][1] - sp[qi - 1][1], sp[qi + 1][0] - sp[qi - 1][0]) });
              sx = ex; sy = ey;
            }
            segs.push({ x0: sx, y0: sy, cx: null, cy: null,
              x1: sp[n - 1][0], y1: sp[n - 1][1], i: n - 1, i0: n - 1, i1: n - 1,
              pt: sp[n - 1], arc: (cum[n - 2] + cum[n - 1]) / 2,
              ang: Math.atan2(sp[n - 1][1] - sp[n - 2][1], sp[n - 1][0] - sp[n - 2][0]) });
          } else {
            for (var si = 1; si < n; si++) {
              segs.push({ x0: sp[si - 1][0], y0: sp[si - 1][1], cx: null, cy: null,
                x1: sp[si][0], y1: sp[si][1], i: si, i0: si - 1, i1: si, pt: sp[si],
                arc: (cum[si - 1] + cum[si]) / 2,
                ang: Math.atan2(sp[si][1] - sp[si - 1][1], sp[si][0] - sp[si - 1][0]) });
            }
          }
          function segPath(sg) {
            c.beginPath(); c.moveTo(sg.x0, sg.y0);
            if (sg.cx != null) c.quadraticCurveTo(sg.cx, sg.cy, sg.x1, sg.y1);
            else c.lineTo(sg.x1, sg.y1);
          }
          if (isChar) {
            // Soft light edge: one wide, faint pass under everything
            // (single path, constant width — cheap at any point count).
            var avgPf = 0;
            sp.forEach(function (pt) { avgPf += pf(pt); });
            avgPf /= n;
            c.globalAlpha = inkSt === 'charcoal' ? 0.14 : 0.2;
            c.lineWidth = Math.max(0.3, it.width * avgPf *
              (inkSt === 'charcoal' ? 1.9 : 2.2) * hmul);
            c.beginPath(); c.moveTo(sp[0][0], sp[0][1]);
            if (it.smooth && n > 2) {
              for (var ui = 1; ui < n - 1; ui++) {
                c.quadraticCurveTo(sp[ui][0], sp[ui][1],
                  (sp[ui][0] + sp[ui + 1][0]) / 2, (sp[ui][1] + sp[ui + 1][1]) / 2);
              }
              c.lineTo(sp[n - 1][0], sp[n - 1][1]);
            } else {
              for (var uj = 1; uj < n; uj++) c.lineTo(sp[uj][0], sp[uj][1]);
            }
            c.stroke();
          }
          segs.forEach(function (sg) {
            var fAvg = (pf(sp[sg.i0]) + pf(sp[sg.i1])) / 2;
            var kAvg = taperKAt(sg.arc);
            var wmul;
            if (inkSt === 'brush' || inkSt === 'fountain') {
              // Midpoint arc position: taper reads along the stroke even
              // for a two-point flick (endpoint averaging would kill it).
              wmul = wf(fAvg, sg.i, sg.pt, sg.ang, kAvg);
            } else if (sg.i0 === sg.i1) {
              wmul = wf(pf(sg.pt), sg.i, sg.pt, sg.ang, taperK(sg.i));
            } else {
              wmul = (wf(pf(sp[sg.i0]), sg.i0, sp[sg.i0], sg.ang, taperK(sg.i0)) +
                      wf(pf(sp[sg.i1]), sg.i1, sp[sg.i1], sg.ang, taperK(sg.i1))) / 2;
            }
            if (inkSt === 'brush') {
              // Dry brush: below a pressure threshold the stroke breaks
              // up deterministically — more and fainter gaps the lighter
              // the touch. Normal pressure never breaks.
              if (fAvg < 0.85) {
                var keep = Math.max(0.08, Math.min(1, (fAvg - 0.4) / 0.45));
                if (jit(sg.i + 900, sg.pt) > keep) return; // skipped segment = break
                c.globalAlpha = 0.3 + 0.7 * keep;
              } else c.globalAlpha = 1;
            } else if (isChar) {
              // Grainy body: alpha jitter per segment; charcoal2 sits
              // darker/heavier than charcoal throughout.
              c.globalAlpha = inkSt === 'charcoal'
                ? 0.5 + 0.35 * jit(sg.i + 40, sg.pt)
                : 0.68 + 0.32 * jit(sg.i + 40, sg.pt);
            }
            c.lineWidth = Math.max(0.3, it.width * wmul * hmul);
            segPath(sg); c.stroke();
          });
          if (isChar) {
            /* Heavy grain: seeded speckle dots offset perpendicular to
               the path, batched into three alpha buckets (one fill
               each). Stride-sampled with a hard cap, so cost is bounded
               however many points the stroke has. */
            var heavy = inkSt === 'charcoal2';
            var per = heavy ? 4 : 3, cap = heavy ? 1080 : 720;
            var stride = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(cap / per))));
            var buckets = heavy ? [0.35, 0.65, 0.95] : [0.25, 0.5, 0.8];
            c.fillStyle = c.strokeStyle;
            buckets.forEach(function (alpha, bi2) {
              c.globalAlpha = alpha;
              c.beginPath();
              for (var pi = 0; pi < n; pi += stride) {
                var pa2 = sp[Math.max(0, pi - 1)], pb2 = sp[Math.min(n - 1, pi + 1)];
                var dx = pb2[0] - pa2[0], dy = pb2[1] - pa2[1];
                var dl = Math.hypot(dx, dy) || 1;
                var nx = -dy / dl, ny = dx / dl; // perpendicular
                for (var kk = 0; kk < per; kk++) {
                  var seed = pi * 7 + kk * 131 + bi2 * 17;
                  if (Math.floor(jit(seed + 2000, sp[pi]) * 3) !== bi2) continue;
                  var off = (jit(seed + 2100, sp[pi]) * 2 - 1) *
                    it.width * (heavy ? 0.85 : 0.75) * pf(sp[pi]);
                  var along = (jit(seed + 2200, sp[pi]) * 2 - 1) * it.width * 0.6;
                  var gx = sp[pi][0] + nx * off + (dx / dl) * along;
                  var gy = sp[pi][1] + ny * off + (dy / dl) * along;
                  var gr2 = Math.max(0.35,
                    it.width * (0.05 + 0.11 * jit(seed + 2300, sp[pi])));
                  c.moveTo(gx + gr2, gy);
                  c.arc(gx, gy, gr2, 0, 7);
                }
              }
              c.fill();
            });
          }
        }
        c.globalAlpha = 1;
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
      // Setting canvas.width reallocates + clears the backing store;
      // only do it when the size actually changed (per-commit realloc
      // is a visible stall on the BOOX WebView).
      var wantW = Math.round(cssW * dpr), wantH = Math.round(cssH * dpr);
      if (canvas.width !== wantW || canvas.height !== wantH) {
        canvas.width = wantW; canvas.height = wantH;
      }
      lastPaintW = canvas.width; lastPaintH = canvas.height;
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
      if (tool === 'ruler' && rulerPts.length) {
        ctx.save();
        ctx.strokeStyle = '#2456c8'; ctx.fillStyle = '#2456c8';
        ctx.lineWidth = 1.6 / (unit * view.z);
        ctx.setLineDash([6 / (unit * view.z), 4 / (unit * view.z)]);
        ctx.beginPath();
        rulerPts.forEach(function (pt, i) {
          if (i) ctx.lineTo(pt.x, pt.y); else ctx.moveTo(pt.x, pt.y);
        });
        ctx.stroke();
        ctx.setLineDash([]);
        rulerPts.forEach(function (pt) {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 4 / (unit * view.z), 0, 7);
          ctx.fill();
        });
        ctx.restore();
      }
      syncNativeInk(); // view transform / canvas rect may have moved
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
      ta.className = 'sk-textedit'; ta.id = 'sk-textedit'; ta.rows = 1; ta.setAttribute('spellcheck', 'true');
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
    function paletteHTML() {
      var pal = paletteForHome(el.home);
      var sw = pal.colors.map(function (c) {
        return '<button class="swatch' + (normalizeHex(color) === c ? ' toggle-on' : '') +
          '" data-swatch="' + c + '" style="background:' + c + '" title="' + c +
          ' — tap to use, long-press / right-click to remove" aria-label="Palette colour ' + c + '"></button>';
      }).join('');
      return '<div class="palette-box"><div class="row spread">' +
        '<span class="seg-label">' + esc(pal.name) + '</span>' +
        '<span class="row"><button class="small" id="pal-add" title="Add the current colour to this palette">+ Colour</button>' +
        '<button class="small" id="pal-rename" title="Rename this palette">Rename</button></span></div>' +
        '<div class="swatches">' + (sw || '<span class="muted">No saved colours yet.</span>') + '</div></div>';
    }
    function colorHTML() {
      var presets = [['#2b2f36', 'Black'], ['#e8eaed', 'Light'], ['#2456c8', 'Blue'], ['#c22f1d', 'Red'],
        ['#1e7a1e', 'Green'], ['#8a6100', 'Brown']];
      var cur = normalizeHex(color) || '#2b2f36';
      if (!presets.some(function (o) { return o[0] === cur; })) {
        presets.push([cur, 'Custom ' + cur]);
      }
      return '<span class="row" style="flex-wrap:nowrap"><select id="so-color">' +
        presets.map(function (o) {
          return '<option value="' + o[0] + '"' + (o[0] === cur ? ' selected' : '') + '>' + o[1] + '</option>';
        }).join('') + '</select>' +
        '<input type="color" id="so-customcolor" value="' + cur + '" title="Custom colour" aria-label="Custom colour">' +
        '<button class="small" id="so-dropper" title="Eyedropper: tap the canvas to sample a colour">💧</button></span>' +
        paletteHTML();
    }
    function setSketchColor(hex, redraw) {
      var n = normalizeHex(hex);
      if (!n) return false;
      color = n;
      saveSketchSettings();
      if (redraw) drawOpts();
      return true;
    }
    function bindThickColor(box) {
      var th = $('#so-thick', box), co = $('#so-color', box);
      if (th) {
        // 'input' as well as 'change': on the BOOX WebView a number
        // field only fires 'change' on blur, so typing a new thickness
        // and drawing straight away kept the old value in both the
        // native ink config and the committed stroke (v0.1.5).
        var onThick = function (e) {
          var v = parseFloat(e.target.value);
          if (!isFinite(v) || v <= 0) return; // mid-typing: keep last good
          thickness = Math.min(20, Math.max(0.5, v));
          saveSketchSettings();
        };
        th.addEventListener('input', onThick);
        th.addEventListener('change', onThick);
      }
      if (co) co.addEventListener('change', function (e) { setSketchColor(e.target.value, true); });
      var cc = $('#so-customcolor', box);
      if (cc) {
        cc.addEventListener('input', function (e) { color = e.target.value; });
        cc.addEventListener('change', function (e) { setSketchColor(e.target.value, true); });
      }
      var dr = $('#so-dropper', box);
      if (dr) dr.addEventListener('click', function () {
        if (tool !== 'dropper') toolBeforeDropper = tool;
        tool = 'dropper'; saveSketchSettings(); draw();
        toast('Eyedropper: tap the canvas to sample a colour.');
      });
      $$('[data-swatch]', box).forEach(function (b) {
        var hex = b.getAttribute('data-swatch');
        var pressTimer = null, longPressed = false;
        b.addEventListener('click', function () {
          if (longPressed) { longPressed = false; return; }
          setSketchColor(hex, true);
        });
        b.addEventListener('contextmenu', function (e) {
          e.preventDefault();
          if (removePaletteColor(el.home, hex)) { toast('Removed ' + hex + ' from the palette.'); drawOpts(); }
        });
        b.addEventListener('pointerdown', function () {
          longPressed = false;
          pressTimer = setTimeout(function () {
            longPressed = true;
            if (removePaletteColor(el.home, hex)) { toast('Removed ' + hex + ' from the palette.'); drawOpts(); }
          }, 550);
        });
        ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (ev) {
          b.addEventListener(ev, function () { if (pressTimer) clearTimeout(pressTimer); });
        });
      });
      var palAdd = $('#pal-add', box);
      if (palAdd) palAdd.addEventListener('click', function () {
        if (addPaletteColor(el.home, color)) toast('Added ' + normalizeHex(color) + ' to the palette.');
        else toast('That colour is already in the palette.');
        drawOpts();
      });
      var palRename = $('#pal-rename', box);
      if (palRename) palRename.addEventListener('click', function () {
        promptDlg('Rename palette', 'Palette name', paletteForHome(el.home).name,
          { okLabel: 'Rename' }).then(function (v) {
            if (v != null && renamePalette(el.home, v)) drawOpts();
          });
      });
    }
    function drawOpts() {
      var box = $('#sk-opts', main);
      updateRulerChip();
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
        // BOOX shell + Pen tool: native ink replaces the web live
        // render, so Ink mode does nothing, and Stabilizer only ever
        // filtered the web pointer path (native points commit raw).
        // Hide both there (stored values untouched — they round-trip
        // to desktop via Syncthing). Highlight still draws web-side
        // even in the shell, so it keeps both controls.
        var hideWebInkOpts = deviceClass() === 'boox' && tool === 'pen';
        box.innerHTML = thickHTML() + colorHTML() +
          (hideWebInkOpts
            ? '<span class="seg-label">Live ink style</span>' +
              '<select id="pp-inkstyle">' +
              [['pencil', 'Pencil'], ['fountain', 'Fountain'], ['brush', 'Brush'],
               ['marker', 'Marker'], ['charcoal', 'Charcoal'], ['charcoal2', 'Charcoal 2'],
               ['square', 'Square'], ['dash', 'Dash']].map(function (o) {
                return '<option value="' + o[0] + '"' +
                  (o[0] === inkStyle ? ' selected' : '') + '>' + o[1] + '</option>';
              }).join('') + '</select>'
            : '') +
          segHTML('Pressure', 'pressure', [['on', 'On'], ['off', 'Off']], pressureOn ? 'on' : 'off') +
          (hideWebInkOpts ? '' :
            segHTML('Pen mode', 'penmode', [['off', 'Off'], ['on', 'On']], penMode ? 'on' : 'off')) +
          (hideWebInkOpts ? '' :
            segHTML('Ink', 'ink', [['off', 'Off'], ['on', 'On']], inkMode ? 'on' : 'off')) +
          scaleRow('Smooth', 'pp-smooth', smoothLevel) +
          (hideWebInkOpts ? '' : scaleRow('Stabilizer', 'pp-stab', stabLevel)) +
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
          (hideWebInkOpts
            ? 'Smooth runs 0–10: 0 is off, 10 is the strongest.</p>'
            : 'Smooth and Stabilizer run 0–10: 0 is off, 10 is the strongest.<br>' +
              'Pen mode: capacitive stylus + palm rest; finger pans once a stylus is seen.<br>' +
              'Ink: while you draw you get a plain fast line; pressure and smoothing render when you lift the pen.</p>');
        bindThickColor(box);
        var inkStyleSel = $('#pp-inkstyle', box);
        if (inkStyleSel) inkStyleSel.addEventListener('change', function (e) {
          inkStyle = e.target.value;
          setInkStyleOverride(inkStyle); // BOOX-class style, this device
          saveSketchSettings(); // syncs native config; style cycles raw drawing
        });
        bindSeg(box, 'pressure', function (v) {
          pressureOn = v === 'on'; ws().settings.sketchPressure = pressureOn; MPStore.touch(); saveSketchSettings();
        });
        bindSeg(box, 'ink', function (v) {
          inkMode = v === 'on'; ws().settings.inkMode = inkMode; MPStore.touch(); saveSketchSettings();
        });
        bindSeg(box, 'penmode', function (v) {
          penMode = v === 'on';
          if (penMode) {
            // One-time defaults for a capacitive stylus; the user can
            // change either afterwards and they stay changed.
            if (stabLevel === 0) stabLevel = 3;
            if (smoothLevel === 0) smoothLevel = 2;
          }
          saveSketchSettings();
          drawOpts(); // reflect any stab/smooth defaults in the sliders
        });
        var bindScale = function (id, apply, save) {
          var rg = $('#' + id, box), nm = $('#' + id + '-n', box);
          if (!rg || !nm) return; // control hidden (BOOX pen options)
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
          syncNativeInk();
        });
        gate.addEventListener('change', function () {
          ws().settings.sketchGate = pressGate; MPStore.touch(); saveSketchSettings();
        });
        gain.addEventListener('input', function () {
          pressGain = parseFloat(gain.value) || 1;
          $('#pp-gain-v', box).textContent = pressGain.toFixed(1);
          syncNativeInk();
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
      } else if (tool === 'fill') {
        box.innerHTML = colorHTML() +
          '<span class="seg-label">Tolerance</span>' +
          '<input type="range" class="mini" id="so-filltol" min="0" max="128" step="1" value="' + fillTolerance + '">' +
          '<input type="number" class="pp-num" id="so-filltol-n" min="0" max="128" step="1" value="' + fillTolerance + '">' +
          '<span class="muted">Tap inside a closed outline to flood-fill it. ' +
          'The fill lands as its own item on the active layer — select, move, ' +
          'resize or delete it like an image; Undo removes it. Higher tolerance ' +
          'fills across softer edges. If the region is open, the fill runs to ' +
          'the edge of the current view.</span>';
        bindThickColor(box);
        var ft = $('#so-filltol', box), ftn = $('#so-filltol-n', box);
        var setTol = function (v, from) {
          fillTolerance = Math.max(0, Math.min(128, Math.round(parseFloat(v) || 0)));
          if (from !== ft) ft.value = fillTolerance;
          if (from !== ftn) ftn.value = fillTolerance;
        };
        ft.addEventListener('input', function () { setTol(ft.value, ft); });
        ft.addEventListener('change', function () { setTol(ft.value, ft); saveSketchSettings(); });
        ftn.addEventListener('change', function () { setTol(ftn.value, ftn); saveSketchSettings(); });
      } else if (tool === 'dropper') {
        box.innerHTML = colorHTML() +
          '<span class="muted">Tap anywhere on the canvas — including an ' +
          'imported image or ink bitmap — to sample its colour as the ' +
          'current colour.</span>';
        bindThickColor(box);
      } else if (tool === 'ruler') {
        box.innerHTML = '<span class="seg-label">Ruler + angle</span>' +
          '<div id="so-ruler-out" class="muted">' +
          esc(rulerReadout(rulerPts, data.pxPerMm, data.unitMm) || 'Tap two points to measure; a third point gives the angle at the second.') +
          '</div>' +
          '<div class="row"><button class="small" id="so-ruler-stamp"' +
          (rulerPts.length >= 2 ? '' : ' disabled') + '>Stamp as text</button>' +
          '<button class="small" id="so-ruler-clear">Clear</button></div>' +
          '<span class="muted">Distance uses the grid scale (1 square = ' +
          (data.unitMm || 10) + ' mm). Bearing is clockwise from up. ' +
          'Measurements are temporary unless stamped.</span>';
        $('#so-ruler-stamp', box).addEventListener('click', stampRuler);
        $('#so-ruler-clear', box).addEventListener('click', function () {
          rulerPts = []; updateRulerChip(); drawOpts(); paint();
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
    /* Queue #6 item 2: copy/paste the Select-tool selection. Paste
       duplicates offset by (+20,+20) world units with fresh item ids,
       becomes the new selection, and is one undo step. Parametric
       dimensions paste as plain stamps (boundId/ref stripped, current
       displayed value frozen as the label) so two dims never drive
       one item. Folder-mode images get their asset file copied so a
       cross-sketch paste keeps its picture. */
    function copySelection() {
      var refs = selList();
      if (!refs.length) return false;
      var items = [];
      refs.forEach(function (r) {
        var it = itemAt(r.layerId, r.index);
        if (it) items.push(MPStore.deepCopy(it));
      });
      if (!items.length) return false;
      sketchClipboard = { items: items, sourceEid: el.id, sourceHome: el.home };
      toast('Copied ' + items.length + ' item' + (items.length === 1 ? '' : 's') + '.');
      drawSelBar(); // Paste button appears even after deselecting
      return true;
    }
    function pasteClipboard() {
      if (!sketchClipboard || !sketchClipboard.items.length) return false;
      var lay = activeLayer();
      if (lay.locked) { toast('Layer is locked.'); return false; }
      pushUndo();
      var newRefs = [];
      sketchClipboard.items.forEach(function (src) {
        var it = MPStore.deepCopy(src);
        if (it.id) it.id = MPStore.uid('it');
        if (it.kind === 'stroke') {
          it.points = (it.points || []).map(function (pt) {
            var np = [pt[0] + 20, pt[1] + 20];
            if (pt[2] != null) np.push(pt[2]);
            return np;
          });
        } else { it.x = (it.x || 0) + 20; it.y = (it.y || 0) + 20; }
        if (it.kind === 'dim') {
          if (it.ref && !it.value) it.value = dimText(it);
          delete it.ref; delete it.boundId;
        }
        lay.items.push(it);
        newRefs.push({ layerId: lay.id, index: lay.items.length - 1 });
        if (it.kind === 'image' && it.assetFile && S.mode === 'folder') {
          var oldName = it.assetFile;
          var ext = oldName.indexOf('.') >= 0 ? oldName.slice(oldName.lastIndexOf('.')) : '.png';
          var newName = el.id + '-img-' + MPStore.uid('im') + ext;
          it.assetFile = newName;
          MPStore.readAsset({ home: sketchClipboard.sourceHome, data: { assetFile: oldName } })
            .then(function (blob) {
              if (blob) return MPStore.saveAsset({ home: el.home, data: { assetFile: newName } }, blob);
            }).then(function () { paint(); }).catch(function () {});
        }
        // Folder-mode ink bitmaps copy their PNG the same way. The
        // (+20,+20) point offset needs no bmp adjustment: sig is
        // translation-invariant and the draw rect maps from the capture
        // bbox to the (shifted) current bbox. Browser-mode bmp.data
        // already travelled inside the deep-copied JSON.
        if (it.kind === 'stroke' && it.bmp && it.bmp.file && S.mode === 'folder') {
          var oldBmp = it.bmp.file;
          var newBmp = el.id + '-ink-' + MPStore.uid('ink') + '.png';
          it.bmp.file = newBmp;
          var cachedBmp = imgCache['bmp:' + oldBmp];
          if (cachedBmp && cachedBmp.ok) imgCache['bmp:' + newBmp] = cachedBmp;
          MPStore.readAsset({ home: sketchClipboard.sourceHome, data: { assetFile: oldBmp } })
            .then(function (blob) {
              if (blob) return MPStore.saveAsset({ home: el.home, data: { assetFile: newBmp } }, blob);
            }).then(function () { paint(); }).catch(function () {});
        }
      });
      setSel(newRefs);
      changed();
      return true;
    }
    function drawSelBar() {
      var bar = $('#sk-selbar', main);
      var refs = selList();
      if (!refs.length) {
        bar.innerHTML = (sketchClipboard && sketchClipboard.items.length)
          ? '<div class="toolbar"><button class="small" id="sb-paste">Paste ' +
            sketchClipboard.items.length + ' item' +
            (sketchClipboard.items.length === 1 ? '' : 's') + '</button></div>'
          : '';
        var pb0 = $('#sb-paste', bar);
        if (pb0) pb0.addEventListener('click', pasteClipboard);
        return;
      }
      if (refs.length > 1) {
        bar.innerHTML = '<div class="toolbar"><span>' + refs.length + ' items selected</span>' +
          '<button class="small" id="sb-copy">Copy</button>' +
          (sketchClipboard && sketchClipboard.items.length
            ? '<button class="small" id="sb-paste">Paste</button>' : '') +
          '<button class="small danger" id="sb-del-multi">Delete all</button></div>';
        $('#sb-copy', bar).addEventListener('click', copySelection);
        var pb1 = $('#sb-paste', bar);
        if (pb1) pb1.addEventListener('click', pasteClipboard);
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
      var tb = $('.toolbar', bar);
      if (tb) {
        var cpBtn = document.createElement('button');
        cpBtn.className = 'small'; cpBtn.id = 'sb-copy'; cpBtn.textContent = 'Copy';
        cpBtn.addEventListener('click', copySelection);
        tb.appendChild(cpBtn);
        if (sketchClipboard && sketchClipboard.items.length) {
          var paBtn = document.createElement('button');
          paBtn.className = 'small'; paBtn.id = 'sb-paste'; paBtn.textContent = 'Paste';
          paBtn.addEventListener('click', pasteClipboard);
          tb.appendChild(paBtn);
        }
      }
    }
    /* The view transform, in unit space (1 unit = W across the canvas):
         screen = T + R(rot) · (z · world)
       worldFromUnit / unitFromWorld are exact inverses; toWorld is the
       single choke point every pointer handler goes through, and paint()
       sets the canvas transform from the same formulas. */

    /* ---- Stage D sketch tools: fill (34), eyedropper (35), ruler (37) ----
       Fill/eyedropper rasterise the visible scene (paper + visible
       layers, no grid/selection/title block) at canvas resolution,
       so imported images and ink bitmaps sample/fill exactly as seen.
       Native ink never arms for these tools (inkWanted is Pen-only),
       so BOOX taps arrive as ordinary WebView pointer events. */
    function visibleWorldRect() {
      var unit = canvas.width / W;
      var corners = [[0, 0], [canvas.width / unit, 0], [0, canvas.height / unit],
        [canvas.width / unit, canvas.height / unit]].map(function (pt) {
          return worldFromUnit(pt[0], pt[1]);
        });
      var xs = corners.map(function (pt) { return pt.x; });
      var ys = corners.map(function (pt) { return pt.y; });
      var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
      var y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
      return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
    }
    function preloadSceneImages() {
      var waits = [];
      var waitImg = function (img) {
        if (!img || (img.complete && img.naturalWidth)) return;
        waits.push(new Promise(function (res) {
          var done = function () { res(true); };
          if (img.addEventListener) {
            img.addEventListener('load', done);
            img.addEventListener('error', done);
          }
          setTimeout(done, 900); // never hang a tap on a stuck decode
        }));
      };
      data.layers.forEach(function (lay) {
        if (!lay.visible) return;
        (lay.items || []).forEach(function (it) {
          if (it.kind === 'image') {
            imageFor(it);
            var key = it.assetFile || (it.dataUrl ? 'data:' + it.dataUrl.length + ':' + it.dataUrl.slice(-24) : null);
            if (key && imgCache[key]) waitImg(imgCache[key].img);
          }
          if (it.kind === 'stroke' && it.bmp && (it.bmp.file || it.bmp.data)) {
            bmpImage(it);
            var bk = bmpKey(it.bmp);
            if (bk && imgCache[bk]) waitImg(imgCache[bk].img);
          }
        });
      });
      return Promise.all(waits);
    }
    function rasterizeScene() {
      var rect = visibleWorldRect();
      var scale = (canvas.width / W) * view.z; // device px per world unit
      var MAXPX = 2600000;
      if (rect.w * scale * rect.h * scale > MAXPX) {
        scale = Math.sqrt(MAXPX / (rect.w * rect.h));
      }
      var rw = Math.max(1, Math.round(rect.w * scale));
      var rh = Math.max(1, Math.round(rect.h * scale));
      var off = document.createElement('canvas');
      off.width = rw; off.height = rh;
      var c = off.getContext('2d');
      c.fillStyle = paperColor();
      c.fillRect(0, 0, rw, rh);
      c.setTransform(scale, 0, 0, scale, -rect.x * scale, -rect.y * scale);
      data.layers.forEach(function (lay) {
        if (!lay.visible) return;
        (lay.items || []).forEach(function (it) { drawItem(c, it); });
      });
      c.setTransform(1, 0, 0, 1, 0, 0);
      return { canvas: off, ctx: c, rect: rect, scale: scale, w: rw, h: rh };
    }
    function doEyedropper(p) {
      preloadSceneImages().then(function () {
        var ras = rasterizeScene();
        var px = Math.floor((p.x - ras.rect.x) * ras.scale);
        var py = Math.floor((p.y - ras.rect.y) * ras.scale);
        if (px < 0 || py < 0 || px >= ras.w || py >= ras.h) return;
        var dataPx;
        try { dataPx = ras.ctx.getImageData(px, py, 1, 1).data; }
        catch (e) { toast('Could not sample that colour.'); return; }
        var hex = rgbaToHex(dataPx[0], dataPx[1], dataPx[2]);
        setSketchColor(hex, false);
        toast('Sampled ' + hex + '.');
        if (toolBeforeDropper && toolBeforeDropper !== 'dropper') {
          tool = toolBeforeDropper;
          toolBeforeDropper = null;
          saveSketchSettings();
        }
        draw(); // tool buttons + opts reflect the sampled colour
      });
    }
    function doFill(p) {
      var lay = activeLayer();
      if (lay.locked) { toast('Layer is locked.'); return; }
      preloadSceneImages().then(function () {
        if (activeLayer().locked) { toast('Layer is locked.'); return; }
        var ras = rasterizeScene();
        var px = Math.floor((p.x - ras.rect.x) * ras.scale);
        var py = Math.floor((p.y - ras.rect.y) * ras.scale);
        if (px < 0 || py < 0 || px >= ras.w || py >= ras.h) return;
        var imgData;
        try { imgData = ras.ctx.getImageData(0, 0, ras.w, ras.h); }
        catch (e) { toast('Could not fill here.'); return; }
        var res = floodFillPixels(imgData.data, ras.w, ras.h, px, py,
          hexToRgba(color), fillTolerance, true);
        if (!res.count || !res.bbox) {
          toast(res.already ? 'That area is already this colour.'
            : 'Nothing to fill there.');
          return;
        }
        // Crop to the filled bbox and keep ONLY the flood mask
        // (everything else transparent), so the fill item composites
        // over the drawing instead of covering it with a rectangle.
        var bb = res.bbox;
        var crop = document.createElement('canvas');
        crop.width = bb.w; crop.height = bb.h;
        var cc = crop.getContext('2d');
        var cropData = cc.createImageData(bb.w, bb.h);
        var fillRgba = hexToRgba(color);
        for (var yy = 0; yy < bb.h; yy++) {
          for (var xx = 0; xx < bb.w; xx++) {
            if (!res.mask[(bb.y + yy) * ras.w + (bb.x + xx)]) continue;
            var dst = (yy * bb.w + xx) * 4;
            cropData.data[dst] = fillRgba[0];
            cropData.data[dst + 1] = fillRgba[1];
            cropData.data[dst + 2] = fillRgba[2];
            cropData.data[dst + 3] = 255;
          }
        }
        cc.putImageData(cropData, 0, 0);
        var item = {
          kind: 'image', fill: true, color: normalizeHex(color) || color,
          x: ras.rect.x + bb.x / ras.scale, y: ras.rect.y + bb.y / ras.scale,
          w: bb.w / ras.scale, h: bb.h / ras.scale,
          assetFile: null, dataUrl: null
        };
        var finish = function () {
          pushUndo();
          lay.items.push(item);
          setSel([{ layerId: lay.id, index: lay.items.length - 1 }]);
          changed();
          if (res.touchesEdge) {
            toast('Fill reached the edge of the view — the region may be open. Undo if that was not intended.');
          }
        };
        if (S.mode === 'folder') {
          item.assetFile = el.id + '-fill-' + MPStore.uid('fill') + '.png';
          crop.toBlob(function (blob) {
            if (!blob) { toast('Fill failed.'); return; }
            // Seed the cache so the commit paint shows the fill now.
            try {
              var du = crop.toDataURL('image/png');
              imgCache[item.assetFile] = { img: new Image(), ok: true };
              imgCache[item.assetFile].img.src = du;
            } catch (e) {}
            MPStore.saveAsset({ home: el.home, data: { assetFile: item.assetFile } }, blob)
              .then(finish)
              .catch(function () { toast('Could not save the fill.'); });
          }, 'image/png');
        } else {
          var dataUrl;
          try { dataUrl = crop.toDataURL('image/png'); }
          catch (e) { toast('Fill failed.'); return; }
          if (dataUrl.length > 3500000) {
            toast('That fill is too large for browser storage. Zoom in and fill a smaller area, or connect a folder.');
            return;
          }
          item.dataUrl = dataUrl;
          var key = 'data:' + dataUrl.length + ':' + dataUrl.slice(-24);
          imgCache[key] = { img: new Image(), ok: true };
          imgCache[key].img.src = dataUrl;
          finish();
        }
      });
    }
    function updateRulerChip() {
      var chip = $('#sk-rulerchip', main);
      if (!chip) return;
      var show = tool === 'ruler' && rulerPts.length > 0;
      chip.classList.toggle('hidden', !show);
      if (show) chip.textContent = rulerReadout(rulerPts, data.pxPerMm, data.unitMm);
      var out = $('#so-ruler-out', main);
      if (out && tool === 'ruler') {
        out.textContent = rulerReadout(rulerPts, data.pxPerMm, data.unitMm) ||
          'Tap two points to measure; a third point gives the angle at the second.';
      }
    }
    function stampRuler() {
      if (rulerPts.length < 2) return;
      var lay = activeLayer();
      if (lay.locked) { toast('Layer is locked.'); return; }
      var mid = rulerPts[Math.floor(rulerPts.length / 2)];
      pushUndo();
      lay.items.push({ kind: 'text', x: mid.x + 8, y: mid.y - 20,
        text: rulerReadout(rulerPts, data.pxPerMm, data.unitMm),
        size: textSize, color: color });
      setSel([{ layerId: lay.id, index: lay.items.length - 1 }]);
      changed();
      toast('Measurement stamped as text.');
    }
    function rulerTap(p) {
      var pt = snapPoint(p);
      if (rulerPts.length >= 3) rulerPts = [pt];
      else rulerPts.push(pt);
      updateRulerChip();
      drawOpts(); // stamp button enablement + readout (partial)
      paint();    // overlay lines only repaint the canvas
    }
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
      drawingId = null; eraserDownId = null;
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
      /* Pen mode (capacitive stylus, web ink): classify touch before
         anything else so palm/edge/secondary contacts are ignored
         completely — no gesture registration, no draw, and they never
         cancel a live stroke. Two-finger gestures therefore only
         start when not drawing. */
      if (e.pointerType === 'touch' && penIgnored.has(e.pointerId)) return;
      if (e.pointerType === 'touch' && penModeActive()) {
        var kind = penTouchKind(e);
        var rect = canvas.getBoundingClientRect();
        var edgeGrip = (e.clientX - rect.left < PEN_TOUCH.edgePx) || (rect.right - e.clientX < PEN_TOUCH.edgePx);
        if (kind === 'palm' || (edgeGrip && kind !== 'stylus')) {
          penIgnored.add(e.pointerId); return;
        }
        if (kind === 'stylus') stylusSeenAt = Date.now();
        if ((drawing || eraserDownId != null) &&
            e.pointerId !== drawingId && e.pointerId !== eraserDownId) {
          penIgnored.add(e.pointerId); return; // secondary while drawing/erasing
        }
        if (panning && panning.id != null) {
          // A finger is one-finger panning (stylus seen recently).
          if (kind === 'stylus') {
            // Stylus takes over: the panning finger becomes ignored
            // and the stylus falls through to draw/erase below.
            penIgnored.add(panning.id);
            delete touchPtrs[panning.id];
            panning = null;
          } else {
            // Second finger converts the pan into the usual
            // two-finger gesture (pinch/twist/pan).
            touchPtrs[panning.id] = { x: panning.cx, y: panning.cy };
            touchPtrs[e.pointerId] = { x: e.clientX, y: e.clientY };
            panning = null;
            startGesture();
            return;
          }
        } else if (kind === 'finger' && Date.now() - stylusSeenAt < 60000 &&
                   !gesture && !gestureBlock && !Object.keys(touchPtrs).length) {
          // Finger pans once a stylus has been seen (last 60 s)
          // instead of drawing/erasing. Not registered in touchPtrs:
          // a stylus landing must draw, a second finger gestures.
          try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
          panning = { id: e.pointerId, x: e.clientX, y: e.clientY,
            cx: e.clientX, cy: e.clientY, tx: view.tx, ty: view.ty };
          return;
        }
      }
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
      /* Native ink overlay owns pen input (Android shell): never start
         a WebView stroke for pen/touch presses with the Pen tool — the
         stroke comes back via onStroke. Touch presses are still
         registered above, so two-finger pan/zoom/twist keep working
         (and a resting palm cannot draw). Mouse drawing is unaffected,
         as are all other tools (overlay inactive then). */
      if (inkActive && tool === 'pen' &&
          (e.pointerType === 'pen' || e.pointerType === 'touch')) return;
      canvas.setPointerCapture(e.pointerId);
      if (textEdit) commitTextEditor(); // a press elsewhere places any open text first
      var p = toWorld(e);
      var lay = activeLayer();
      if (e.button === 1 || e.shiftKey) { panning = { x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty }; return; }
      if (tool === 'pen' || tool === 'highlight') {
        if (lay.locked) { toast('Layer is locked.'); return; }
        pushUndo();
        drawingId = e.pointerId;
        lastTouchFactor = null;
        drawing = { kind: 'stroke', tool: tool === 'highlight' ? 'highlight' : 'pen', color: color, width: thickness, smooth: smoothLevel, inkStyle: inkStyle, anchor: stabLevel > 0 ? { x: p.x, y: p.y } : null, points: [[p.x, p.y, pressFactor(e)]] };
        lay.items.push(drawing);
        beginLiveStroke();
      } else if (tool === 'eraser') {
        if (lay.locked) return;
        eraserDownId = e.pointerId;
        pushUndo(); eraseAt(lay, p);
      } else if (tool === 'shape') {
        if (lay.locked) { toast('Layer is locked.'); return; }
        dragStart = snapPoint(p);
      } else if (tool === 'dim') {
        if (lay.locked) { toast('Layer is locked.'); return; }
        dragStart = snapPoint(p);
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
      } else if (tool === 'fill') {
        doFill(p);
      } else if (tool === 'dropper') {
        doEyedropper(p);
      } else if (tool === 'ruler') {
        rulerTap(p);
      }
    });
    canvas.addEventListener('pointermove', function (e) {
      if (e.pointerType === 'touch' && penIgnored.has(e.pointerId)) return;
      if (e.pointerType === 'touch' && penModeActive() && penTouchKind(e) === 'stylus') {
        stylusSeenAt = Date.now();
      }
      if (drawing && e.pointerType === 'touch' && drawingId != null &&
          e.pointerId !== drawingId) return; // secondary while drawing
      if (eraserDownId != null && e.pointerType === 'touch' &&
          e.pointerId !== eraserDownId) return; // secondary while erasing
      if (inkActive && tool === 'pen' && e.pointerType === 'pen') return;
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
        if (panning.id != null && e.pointerId !== panning.id) return;
        panning.cx = e.clientX; panning.cy = e.clientY;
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
            return [wp.x, wp.y, pressFactor(ev, true)];
          });
        }
        scheduleFrame();
      } else if (dragStart && (tool === 'shape' || tool === 'dim')) {
        p = snapPoint(p); // preview shows the snapped endpoint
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
        if (snapGrid) { // marker on the grid point the endpoint will land on
          c.setLineDash([]);
          c.beginPath(); c.arc(p.x, p.y, 4, 0, 7); c.stroke();
          c.beginPath(); c.arc(dragStart.x, dragStart.y, 4, 0, 7); c.stroke();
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
      if (e.pointerType === 'touch' && penIgnored.has(e.pointerId)) {
        penIgnored.delete(e.pointerId); return;
      }
      if (drawing && e.pointerType === 'touch' && drawingId != null &&
          e.pointerId !== drawingId) return; // secondary while drawing
      if (panning && panning.id != null && e.pointerId !== panning.id) return;
      if (e.pointerId === eraserDownId) eraserDownId = null;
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
        if (shapeCleanup && drawing.tool === 'pen') {
          var clean = recognizeStrokeShape(drawing.points, drawing.color, drawing.width);
          if (clean) {
            var layC = activeLayer();
            var idxC = layC.items.indexOf(drawing);
            if (idxC >= 0) layC.items[idxC] = clean;
          }
        }
        drawing = null; drawingId = null;
        endLiveStroke(); // predicted tail dies with the stroke; full repaint commits it
        changed(); return;
      }
      if (dragStart && tool === 'shape') {
        p = snapPoint(p);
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
        p = snapPoint(p);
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
      if (e && e.pointerType === 'touch' && penIgnored.has(e.pointerId)) {
        penIgnored.delete(e.pointerId); return;
      }
      if (e && drawing && e.pointerType === 'touch' && drawingId != null &&
          e.pointerId !== drawingId) return; // secondary must not cancel the stroke
      if (e && e.pointerId === eraserDownId) eraserDownId = null;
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
      if (drawing) { delete drawing.anchor; drawing = null; drawingId = null; endLiveStroke(); changed(); return; }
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
      var t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (textEdit) return;
      // Queue #6 item 2: Ctrl+C copies the selection, Ctrl+V pastes it
      // (preventDefault also stops the browser paste event, so an
      // internal paste never double-fires the image-paste handler).
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        if (copySelection()) e.preventDefault();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
        if (pasteClipboard()) e.preventDefault();
        return;
      }
      if (e.key === 'Escape' && rulerPts.length) {
        rulerPts = []; updateRulerChip(); drawOpts(); paint(); return;
      }
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      if (!selList().length) return;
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
      // Stage D 39: sketch image imports obey the same setting.
      compressImageFile(blob).then(function (b2) { insertImageBlobRaw(b2, at); });
    }
    function insertImageBlobRaw(blob, at) {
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
    $('#sk-snap', main).addEventListener('change', function (e) {
      snapGrid = e.target.checked; saveSketchSettings();
    });
    $('#sk-cleanup', main).addEventListener('change', function (e) {
      shapeCleanup = e.target.checked; saveSketchSettings();
    });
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
      // Preload stroke bitmaps first: a cold-cache bitmap would
      // otherwise export as its vector hint. Rendering itself is
      // unchanged once the images are decoded.
      preloadStrokeBitmaps().then(function () { renderExportPreview(); });
    });
    function renderExportPreview() {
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
    }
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
    var onScroll = function () { syncNativeInk(); };
    window.addEventListener('scroll', onScroll, true);
    // The canvas box is fluid: refit + repaint whenever it changes size
    // (panels opening/closing, panel drag-resize, inspector toggling).
    var canvasBox = $('.sketch-canvas-box', main);
    var ro = (window.ResizeObserver && canvasBox) ? new ResizeObserver(function () { paint(); }) : null;
    if (ro) ro.observe(canvasBox);
    /* Overlay open/close must re-sync the native exclude map at
       once: opening a modal/search/float/toast over the canvas
       does not repaint the sketch, so paint()-driven syncNativeInk
       never fired and the pen drew over the new-idea type picker
       (v0.1.8 owner report). Watch the overlay roots; childList
       changes (open/close) sync on the next tick, attribute/style
       changes (float drag/resize) sync after they settle so a
       drag does not fire a re-arm cycle per move. */
    var overlayObs = null, overlayTimer = null;
    if (mpBridge() && window.MutationObserver) {
      var overlaySync = function (delay) {
        if (overlayTimer) clearTimeout(overlayTimer);
        overlayTimer = setTimeout(function () {
          overlayTimer = null;
          excludeScanCache = null;
          syncNativeInk();
        }, delay);
      };
      overlayObs = new MutationObserver(function (records) {
        var structural = records.some(function (r) {
          return r.type === 'childList';
        });
        overlaySync(structural ? 0 : 250);
      });
      ['#modal-root', '#search-root', '#float-root'].forEach(function (sel) {
        var n = $(sel);
        if (n) overlayObs.observe(n, {
          childList: true, subtree: true,
          attributes: true, attributeFilter: ['class', 'style']
        });
      });
      var toastEl = $('#toast');
      if (toastEl) overlayObs.observe(toastEl, {
        attributes: true, attributeFilter: ['class']
      });
      // Find bar / update banner append straight to body.
      if (document.body) overlayObs.observe(document.body, { childList: true });
    }
    ui.editorCleanup = function () {
      inkClosed = true;
      if (overlayObs) { overlayObs.disconnect(); overlayObs = null; }
      if (overlayTimer) { clearTimeout(overlayTimer); overlayTimer = null; }
      deactivateNativeInk();
      if (mpStrokeHandler === onNativeStroke) mpStrokeHandler = null;
      if (mpInkErrorHandler === onNativeInkError) mpInkErrorHandler = null;
      if (mpInkReadyHandler === onNativeInkReady) mpInkReadyHandler = null;
      if (mpAppResumeHandler === onNativeAppResume) mpAppResumeHandler = null;
      if (textEdit) commitTextEditor();
      saveSketchSettings();
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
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
    draw(); // paint() activates native ink when the Pen tool is selected
    if (mpBridge() && window.requestAnimationFrame) {
      requestAnimationFrame(function () { syncNativeInk(); });
    }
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
  MPStore.S.onStatus = function () { renderStatus(); updateSyncIndicator(); };

  document.addEventListener('keydown', function (e) {
    var modalOpen = !!($('#modal-root') && $('#modal-root').innerHTML);
    if (presentState && !modalOpen && !paletteState) {
      if (e.key === 'Escape') { e.preventDefault(); closePresentation(); return; }
      if (e.key === 'ArrowRight' || e.key === 'PageDown' ||
          (e.key === ' ' && !isTextFieldTarget(e.target))) {
        e.preventDefault(); presentStep(1); return;
      }
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault(); presentStep(-1); return;
      }
      if (e.key === 'Home') { e.preventDefault(); presentState.idx = 0; renderPresent(); return; }
      if (e.key === 'End') {
        e.preventDefault();
        presentState.idx = presentState.eids.length - 1; renderPresent(); return;
      }
    }
    if (e.key === 'Escape' && paletteState) { closeCommandPalette(); return; }
    if (e.key === 'Escape' && findState) { closeFind(); return; }
    var mod = e.ctrlKey || e.metaKey;
    if (!mod && !e.altKey && e.key === '?' && !isTextFieldTarget(e.target) && !modalOpen) {
      e.preventDefault(); openShortcuts(); return;
    }
    if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); openFind(); }
    else if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); openCommandPalette(); }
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
  $('#brand').addEventListener('click', goHome);
  $('#brand').addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goHome(); }
  });
  var topSearch = $('#top-search');
  if (topSearch) topSearch.addEventListener('click', openCommandPalette);
  var captureFab = $('#capture-fab');
  if (captureFab) captureFab.addEventListener('click', openCaptureSheet);
  applyDeviceClasses();
  $('#tab-add').addEventListener('click', function () {
    typePicker(function (t) {
      var home = (ui.mainView.kind === 'project') ? ui.mainView.id : 'idea';
      var el = createElement(t, home);
      openElement(el.id); minimisePanes();
    }, 'New element');
  });
  $('#tab-reopen').addEventListener('click', reopenClosed);

  watchForUpdates();

  MPStore.init().then(function () {
    migratePenScales();
    pushImageImportSettings(); // shell encodes camera/share with the synced setting
    var w = ws();
    var isEmpty = !Object.keys(w.elements).length && !w.projectOrder.length;
    if (isEmpty) {
      var phoneWelcome = deviceClass() === 'phone';
      openModal('Welcome to Maker Place',
        '<p>This workspace is empty. Load the built-in sample — a fictional ' +
        '<strong>Desk Lamp Build</strong> project with every element type, plus a few loose ideas — ' +
        'or start blank on a fresh canvas. The sample can be deleted at any time.</p>' +
        (phoneWelcome
          ? '<p class="muted">Storage: connect a folder in Settings, then share that folder ' +
            'with Syncthing-Fork to sync with your other devices.</p>'
          : '<p class="muted">Storage: your work is saved in this browser. On desktop Chrome/Edge you can ' +
            'connect a real folder in Settings, and sync it between devices with Syncthing.</p>'),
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
      workspaceReady = true;
      runTrashAutoEmpty();
      shareQueued = true; actionQueued = true; queueIntake();
      return;
    }
    renderAll();
    // Phone boot lands on Home (quick capture first); BOOX/desktop
    // reopen the most recent element as before.
    if (!phoneUI()) {
      var recent = w.recent.map(getEl).filter(Boolean)[0];
      if (recent) openElement(recent.id);
    }
    workspaceReady = true;
    syncAllReminders();
    var autoEmptied = runTrashAutoEmpty();
    if (autoEmptied) {
      toast('Trash auto-empty removed ' + autoEmptied + ' item' +
        (autoEmptied === 1 ? '' : 's') + ' older than 30 days.');
      if (ui.panel === 'trash') renderPanel();
    }
    shareQueued = true; actionQueued = true; queueIntake();
    // Phone update check: after intake so a quick-note/photo launch
    // is never blocked behind the update prompt; silent on failure.
    setTimeout(function () { checkPhoneUpdate(false); }, 1500);
  });
  function startBlank() {
    var el = createElement('sketch', 'idea', { title: 'Blank canvas' });
    renderAll();
    openElement(el.id);
  }
  // First ever run with an existing-but-empty workspace still lands on a canvas.
  setTimeout(function () {
    if (phoneUI()) return; // phone stays on Home
    if (!ui.tabs.length && ui.mainView.kind === 'home' && !$('#modal-root').innerHTML) {
      var anySketch = allElements().filter(function (e) { return e.type === 'sketch'; })[0];
      if (anySketch) openElement(anySketch.id);
    }
  }, 600);
})();
