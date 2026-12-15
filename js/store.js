/* Maker Place — workspace state + storage.
   Workspace: projects + loose ideas; everything is an Element.
   Backends: (1) a user-chosen folder via the File System Access API,
   (2) browser localStorage fallback. On-disk layout (folder mode):
     maker-place.json {"format":1,"app":"Maker Place"}
     settings.json
     trash.json
     projects/<pid>/project.json
     projects/<pid>/elements/<eid>.json
     projects/<pid>/assets/<file>
     ideas/<eid>.json        ideas/assets/<file>
     templates.json          templates/<tid>/assets/<file>
   Saves are debounced; folder writes go to a temp file then move over the
   target where the platform supports it, else write in place.
   Route 2 (BOOX hybrid Android app): when the native shell exposes the
   synchronous window.MPAndroid bridge, the SAME folder layout is read and
   written through the bridge instead of the File System Access API.
   Everything bridge-related is feature-detected; without MPAndroid the
   web/desktop behaviour is unchanged. */
(function (global) {
  'use strict';
  var LS_KEY = 'makerplace.workspace.v1';
  var FORMAT = 1;

  function uid(prefix) {
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' +
      Math.random().toString(36).slice(2, 8);
  }
  function nowISO() { return new Date().toISOString(); }
  function deepCopy(o) { return JSON.parse(JSON.stringify(o)); }

  /* The Android shell bridge, or null on web/desktop. Checked on every
     call (not cached at load) so feature detection stays honest. */
  function bridge() {
    var b = global.MPAndroid;
    return (b && typeof b.folderStatus === 'function') ? b : null;
  }

  /* Native device class from the bridge contract (v0.3.0 shell):
     'boox' | 'phone' | 'other'; null without the bridge or on an older
     shell without deviceInfo(). Feature-detected, never assumed. */
  function deviceInfo() {
    var b = bridge();
    if (!b || typeof b.deviceInfo !== 'function') return null;
    try {
      var info = JSON.parse(b.deviceInfo() || 'null');
      return (info && typeof info === 'object') ? info : null;
    } catch (e) { return null; }
  }
  function deviceClass() {
    if (!bridge()) return 'web';
    var info = deviceInfo();
    var cls = info && info.deviceClass;
    return (cls === 'boox' || cls === 'phone' || cls === 'other') ? cls : 'other';
  }
  function themeOverride() {
    try {
      var v = localStorage.getItem('makerplace.themeOverride');
      return ['dark', 'light', 'pastel', 'eink'].indexOf(v) >= 0 ? v : null;
    } catch (e) { return null; }
  }

  function defaultSettings() {
    return {
      // First run: BOOX (E Ink) shell defaults to the E Ink theme;
      // phone/other/web default to Dark Pro (owner dark-mode default —
      // deviceInfo().systemDark is deliberately NOT consulted). A saved
      // workspace/settings always wins over this default.
      theme: deviceClass() === 'boox' ? 'eink' : 'dark', fontSize: 100, linkHandling: 'external',
      panelWidth: 292, inspectorSide: 'right', toolsSide: 'left',
      railPos: 'left',           // left | right (top/bottom were removed in Queue #3)
      floats: {},                // tool id -> {x, y, w, h} for broken-out windows
      sketchGate: 0,             // pen pressure gate (0–0.4)
      sketchRamp: 'normal',      // soft | normal | firm
      sketchGain: 1,             // pen pressure gain (0.5–1.5)
      sketchSmooth: 0,           // pen smoothing, 0–10 (Queue #3 scale)
      sketchStab: 0,             // pen stabilizer, 0–10 (string = value × 4 world units)
      gestureInertia: true,      // two-finger pan glides to a stop after release
      paperColor: 'auto',        // sketch paper: auto (follows theme) | light | dark | cream
      phoneLeftHand: false,      // phone: mirror sketch toolbar/chips for left hand
      checklistHaptics: true,    // phone shell: tick vibration on checklist check
      trashAutoEmpty30: false,   // opt-in: permanently delete Trash older than 30 days
      inkMode: false,            // Boox-style: plain fast live stroke, full render on pen-up
      ctrlTab: true,             // Ctrl+Tab cycles app tabs (Queue #4); off = the browser keeps the keys
      imageImport: { maxDim: 2048, quality: 88 }, // Stage D 39: photo/camera/share cap + JPEG quality (synced)
      palette: null,             // Stage D 36: workspace colour palette {name, colors[]} for loose ideas
      sketch: null,              // remembered sketch workspace setup (Queue #4 item 6); null until first saved
      customConverters: [],      // [{id, name, from, to, factor}] for the Conv panel
      privacy: {
        pin: null,
        browser: 'enabled',      // enabled | allowlist | disabled | disabled_pin
        allowlist: ['youtube.com'],
        upload: 'allowed',       // allowed | blocked | blocked_pin
        extLinks: 'allowed',     // allowed | blocked | blocked_pin
        video: 'allowed'         // allowed | blocked | blocked_pin
      }
    };
  }

  function emptyWorkspace() {
    return {
      format: FORMAT,
      settings: defaultSettings(),
      projects: {}, projectOrder: [],
      elements: {},               // every element, keyed by id
      trash: [],                  // {kind:'element'|'project', at, element?|project?, elements?}
      templates: [],              // [{id, name, created, project:{...}, elements:[...]}] (Stage C 30)
      recent: [],                 // element ids, most recent first
      browserNotes: {},           // url -> [{at, ts, text}]
      browserDests: []            // [{url, label}]
    };
  }

  var S = {
    ws: emptyWorkspace(),
    mode: 'browser',              // 'browser' | 'folder'
    folderName: null,
    rootHandle: null,
    lastSavedAt: null,
    conflictNote: null,           // string set when a conflict was parked
    _mtimes: {},                  // relPath -> lastModified seen at load/last save
    _written: {},                 // relPath -> text last written/loaded (skip unchanged writes)
    _lastMirror: 0,               // last localStorage mirror write (folder mode throttle)
    _lastEmit: 0, _lastEmitSig: '',
    _knownFiles: {},              // relPath -> true (for deletion cleanup)
    _saveTimer: null,
    _saving: false,
    onStatus: function () {},
    fsSupported: !!bridge() || typeof global.showDirectoryPicker === 'function',
    _bridgeFolder: false,         // MPAndroid folder connected (bridge mode)
    _pickPending: null            // {resolve, reject, promise} while the native picker is open
  };

  /* Seed the theme before first paint inside the Android shell. The
     per-device override (localStorage 'makerplace.themeOverride', set
     from Settings in the shell) wins first, so phone and BOOX themes
     never fight through the Syncthing-shared settings.json. With no
     override on this device (first run here) the seed is the device
     class alone — BOOX -> E Ink, phone/other -> Dark Pro — and the
     synced settings.theme is deliberately NOT consulted, so a phone
     connecting to a BOOX-written folder never boots into E Ink.
     app.js effectiveTheme() applies the same rule after init. */
  (function seedAndroidTheme() {
    var b = bridge();
    if (!b || typeof document === 'undefined' || !document.documentElement) return;
    try {
      var theme = themeOverride() || (deviceClass() === 'boox' ? 'eink' : 'dark');
      document.documentElement.setAttribute('data-theme', theme);
    } catch (e) { /* app.js applyTheme() will settle it after init */ }
  })();

  /* Native -> JS callbacks. The folder-picker result lands here; app.js
     adds onStroke / onInkError to the SAME object (never replaces it). */
  if (bridge()) {
    global.MPAndroidEvents = global.MPAndroidEvents || {};
    global.MPAndroidEvents.onFolderPicked = function (json) {
      var info = {};
      try { info = JSON.parse(json || '{}') || {}; } catch (e) {}
      var pending = S._pickPending;
      S._pickPending = null;
      if (info.connected) {
        S._bridgeFolder = true;
        S.folderName = info.name || S.folderName;
        var loaded = connectLoaded();
        if (pending) loaded.then(pending.resolve, pending.reject);
      } else if (pending) {
        pending.reject(new Error('Folder selection cancelled.'));
      }
    };
  }

  /* ---------- tiny IndexedDB for the folder handle ---------- */
  function idbOpen() {
    return new Promise(function (res, rej) {
      var rq = indexedDB.open('makerplace', 1);
      rq.onupgradeneeded = function () { rq.result.createObjectStore('kv'); };
      rq.onsuccess = function () { res(rq.result); };
      rq.onerror = function () { rej(rq.error); };
    });
  }
  function idbSet(key, val) {
    return idbOpen().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(val, key);
        tx.oncomplete = res; tx.onerror = function () { rej(tx.error); };
      });
    }).catch(function () {});
  }
  function idbGet(key) {
    return idbOpen().then(function (db) {
      return new Promise(function (res, rej) {
        var rq = db.transaction('kv').objectStore('kv').get(key);
        rq.onsuccess = function () { res(rq.result); };
        rq.onerror = function () { rej(rq.error); };
      });
    }).catch(function () { return undefined; });
  }

  /* ---------- localStorage backend ---------- */
  function saveBrowser() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(S.ws));
      S.lastSavedAt = new Date();
    } catch (e) { /* quota: asset data may be large; state still in memory */ }
    emitStatus();
  }
  function loadBrowser() {
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (!raw) return false;
      var ws = JSON.parse(raw);
      if (!ws || ws.format !== FORMAT) return false;
      S.ws = migrate(ws);
      return true;
    } catch (e) { return false; }
  }
  function migrate(ws) {
    var d = emptyWorkspace();
    Object.keys(d).forEach(function (k) { if (ws[k] === undefined) ws[k] = d[k]; });
    var ds = defaultSettings();
    Object.keys(ds).forEach(function (k) { if (ws.settings[k] === undefined) ws.settings[k] = ds[k]; });
    var dp = defaultSettings().privacy;
    Object.keys(dp).forEach(function (k) { if (ws.settings.privacy[k] === undefined) ws.settings.privacy[k] = dp[k]; });
    // Queue #3 removed the top/bottom rail positions: fold saved values back to left.
    if (ws.settings.railPos === 'top' || ws.settings.railPos === 'bottom') ws.settings.railPos = 'left';
    return ws;
  }

  /* ---------- folder backend ---------- */
  function relJoin() { return Array.prototype.slice.call(arguments).join('/'); }

  function dirAt(pathParts, create) {
    var dir = S.rootHandle, p = Promise.resolve(dir);
    pathParts.forEach(function (part) {
      p = p.then(function (d) { return d.getDirectoryHandle(part, { create: !!create }); });
    });
    return p;
  }
  function readTextFile(parts) {
    var b = bridge();
    if (b) {
      var rel = parts.join('/');
      return Promise.resolve().then(function () {
        var text = b.readText(rel);
        if (text == null) throw new Error('Missing file: ' + rel);
        var mt = (typeof b.fileMtime === 'function') ? b.fileMtime(rel) : -1;
        S._mtimes[rel] = mt >= 0 ? mt : Date.now();
        S._knownFiles[rel] = true;
        S._written[rel] = text;
        return text;
      });
    }
    return dirAt(parts.slice(0, -1), false).then(function (d) {
      return d.getFileHandle(parts[parts.length - 1]);
    }).then(function (h) { return h.getFile(); }).then(function (f) {
      S._mtimes[parts.join('/')] = f.lastModified;
      S._knownFiles[parts.join('/')] = true;
      return f.text().then(function (t) { S._written[parts.join('/')] = t; return t; });
    });
  }
  function readJSON(parts) {
    return readTextFile(parts).then(function (t) { return JSON.parse(t); })
      .catch(function () { return null; });
  }
  function writeTextFile(parts, text) {
    var rel = parts.join('/');
    var b = bridge();
    if (b) {
      return Promise.resolve().then(function () {
        // Same conflict rule as the File System Access path: disk newer
        // than what we loaded (e.g. Syncthing) -> handleConflict parks
        // our copy, then the write proceeds and the parked merge is
        // re-saved by the touch() handleConflict schedules.
        var mt = (typeof b.fileMtime === 'function') ? b.fileMtime(rel) : -1;
        if (mt >= 0 && S._mtimes[rel] && mt > S._mtimes[rel] + 1500) {
          var diskText = b.readText(rel);
          if (diskText != null) handleConflict(rel, diskText, text);
        }
        if (!b.writeText(rel, text)) throw new Error('Could not write ' + rel);
        var mt2 = (typeof b.fileMtime === 'function') ? b.fileMtime(rel) : -1;
        S._mtimes[rel] = mt2 >= 0 ? mt2 : Date.now();
        S._knownFiles[rel] = true;
        S._written[rel] = text;
      });
    }
    return dirAt(parts.slice(0, -1), true).then(function (d) {
      var name = parts[parts.length - 1];
      // conflict check: disk newer than what we loaded?
      return d.getFileHandle(name).then(function (h) { return h.getFile(); })
        .catch(function () { return null; })
        .then(function (existing) {
          var conflict = null;
          if (existing && S._mtimes[rel] && existing.lastModified > S._mtimes[rel] + 1500) {
            conflict = existing;
          }
          var writeVia = function (handle) {
            return handle.createWritable().then(function (w) {
              return w.write(text).then(function () { return w.close(); });
            });
          };
          var done = function () {
            return d.getFileHandle(name).then(function (h) { return h.getFile(); })
              .then(function (f) { S._mtimes[rel] = f.lastModified; S._knownFiles[rel] = true; S._written[rel] = text; })
              .catch(function () { S._mtimes[rel] = Date.now(); S._knownFiles[rel] = true; S._written[rel] = text; });
          };
          if (conflict) {
            return conflict.text().then(function (diskText) {
              handleConflict(rel, diskText, text);
              return writeVia2();
            });
          }
          return writeVia2();
          function writeVia2() {
            // atomic-ish: write tmp then move when supported
            return d.getFileHandle(name + '.tmp', { create: true }).then(function (tmpH) {
              return writeVia(tmpH).then(function () {
                if (tmpH.move) {
                  return tmpH.move(name).then(done, function () {
                    // move failed: write directly
                    return d.getFileHandle(name, { create: true }).then(writeVia).then(function () {
                      return d.removeEntry(name + '.tmp').catch(function () {}).then(done);
                    });
                  });
                }
                return d.getFileHandle(name, { create: true }).then(writeVia).then(function () {
                  return d.removeEntry(name + '.tmp').catch(function () {}).then(done);
                });
              });
            }).catch(function () {
              return d.getFileHandle(name, { create: true }).then(writeVia).then(done);
            });
          }
        });
    });
  }
  /* When the on-disk file changed since we loaded it (e.g. Syncthing brought
     a newer copy), keep the newer disk version as current and park our
     in-memory version into that element's History. Only element files get
     the park treatment; other files just take the disk version next load. */
  function handleConflict(rel, diskText, ourText) {
    S.conflictNote = 'A newer copy of ' + rel + ' arrived on disk (sync). Your loaded copy was parked in History.';
    var m = rel.match(/elements\/([^\/]+)\.json$/) || rel.match(/ideas\/([^\/]+)\.json$/);
    if (!m) return;
    try {
      var diskEl = JSON.parse(diskText), ourEl = JSON.parse(ourText);
      if (diskEl && diskEl.id && S.ws.elements[diskEl.id]) {
        var parked = deepCopy(S.ws.elements[diskEl.id]);
        diskEl.history = diskEl.history || [];
        diskEl.history.push({
          at: nowISO(), label: 'Parked local copy (sync conflict)',
          data: parked.data
        });
        S.ws.elements[diskEl.id] = diskEl;
        // write the merged disk version (with parked history) instead of ours
        setTimeout(function () { touch(); }, 50);
      }
    } catch (e) { /* leave as-is */ }
  }
  function deleteFile(parts) {
    var rel = parts.join('/');
    var b = bridge();
    if (b) {
      return Promise.resolve().then(function () {
        var ok = !!b.deleteFile(rel);
        if (ok) { delete S._knownFiles[rel]; delete S._mtimes[rel]; delete S._written[rel]; }
        return ok;
      }).catch(function () { return false; });
    }
    return dirAt(parts.slice(0, -1), false).then(function (d) {
      return d.removeEntry(parts[parts.length - 1]);
    }).then(function () {
      delete S._knownFiles[rel]; delete S._mtimes[rel]; delete S._written[rel];
      return true;
    }).catch(function () { return false; });
  }
  function listDir(parts) {
    var b = bridge();
    if (b) {
      return Promise.resolve().then(function () {
        var arr = JSON.parse(b.listDir(parts.join('/')) || '[]');
        return Array.isArray(arr) ? arr : [];
      }).catch(function () { return []; });
    }
    return dirAt(parts, false).then(function (d) {
      var names = [], it = d.values();
      function step() {
        return it.next().then(function (r) {
          if (r.done) return names;
          var entry = { name: r.value.name, kind: r.value.kind };
          names.push(entry);
          if (entry.kind === 'file' && r.value.getFile) {
            return r.value.getFile().then(function (f) {
              entry.size = f.size;
              return step();
            }).catch(step);
          }
          return step();
        });
      }
      return step();
    }).catch(function () { return []; });
  }

  function folderPaths() {
    var files = {}; // relPath -> text content
    files['maker-place.json'] = JSON.stringify({ format: FORMAT, app: 'Maker Place' }, null, 2);
    files['settings.json'] = JSON.stringify({
      settings: S.ws.settings, browserNotes: S.ws.browserNotes,
      browserDests: S.ws.browserDests, recent: S.ws.recent
    }, null, 2);
    files['trash.json'] = JSON.stringify(S.ws.trash, null, 2);
    files['templates.json'] = JSON.stringify(S.ws.templates || [], null, 2);
    S.ws.projectOrder.forEach(function (pid) {
      var p = S.ws.projects[pid]; if (!p) return;
      files[relJoin('projects', pid, 'project.json')] = JSON.stringify(p, null, 2);
    });
    Object.keys(S.ws.elements).forEach(function (eid) {
      var e = S.ws.elements[eid];
      if (e.home === 'idea') files[relJoin('ideas', eid + '.json')] = JSON.stringify(e, null, 2);
      else files[relJoin('projects', e.home, 'elements', eid + '.json')] = JSON.stringify(e, null, 2);
    });
    return files;
  }

  function saveFolder() {
    if (!S.rootHandle && !S._bridgeFolder) return Promise.resolve();
    var files = folderPaths();
    var chain = Promise.resolve();
    // Only write files whose content actually changed. A stroke commit
    // used to rewrite the whole workspace (every element/project file)
    // through the synchronous SAF bridge — hundreds of provider IPCs
    // blocking the JS thread. Unchanged files are skipped entirely;
    // if sync updated one on disk, not overwriting it is also correct.
    Object.keys(files).forEach(function (rel) {
      if (S._written[rel] === files[rel]) return;
      chain = chain.then(function () { return writeTextFile(rel.split('/'), files[rel]); });
    });
    // remove files that existed before but are gone now (deleted elements/projects)
    Object.keys(S._knownFiles).forEach(function (rel) {
      if (!files[rel] && rel.indexOf('assets/') === -1 && rel.slice(-5) === '.json') {
        chain = chain.then(function () { return deleteFile(rel.split('/')); });
      }
    });
    return chain.then(function () {
      S.lastSavedAt = new Date();
      emitStatus();
    }).catch(function (err) {
      S.conflictNote = 'Folder save failed: ' + (err && err.message || err);
      emitStatus();
    });
  }

  function loadFolderWorkspace() {
    var ws = emptyWorkspace();
    return readJSON(['maker-place.json']).then(function (meta) {
      if (!meta || meta.format !== FORMAT) return null;
      return readJSON(['settings.json']).then(function (sj) {
        if (sj) {
          ws.settings = migrate({ settings: sj.settings }).settings;
          ws.browserNotes = sj.browserNotes || {};
          ws.browserDests = sj.browserDests || [];
          ws.recent = sj.recent || [];
        }
        return readJSON(['trash.json']);
      }).then(function (tj) {
        ws.trash = tj || [];
        return readJSON(['templates.json']);
      }).then(function (tpl) {
        ws.templates = Array.isArray(tpl) ? tpl : [];
        return listDir(['projects']);
      }).then(function (dirs) {
        var chain = Promise.resolve();
        dirs.filter(function (d) { return d.kind === 'directory'; }).forEach(function (d) {
          chain = chain.then(function () {
            return readJSON(['projects', d.name, 'project.json']).then(function (p) {
              if (p) { ws.projects[p.id] = p; ws.projectOrder.push(p.id); }
              return listDir(['projects', d.name, 'elements']);
            }).then(function (els) {
              var c2 = Promise.resolve();
              els.filter(function (f) { return f.name.slice(-5) === '.json'; }).forEach(function (f) {
                c2 = c2.then(function () {
                  return readJSON(['projects', d.name, 'elements', f.name]).then(function (e) {
                    if (e) ws.elements[e.id] = e;
                  });
                });
              });
              return c2;
            });
          });
        });
        return chain.then(function () { return listDir(['ideas']); });
      }).then(function (ideaFiles) {
        var chain = Promise.resolve();
        ideaFiles.filter(function (f) { return f.name.slice(-5) === '.json'; }).forEach(function (f) {
          chain = chain.then(function () {
            return readJSON(['ideas', f.name]).then(function (e) {
              if (e) ws.elements[e.id] = e;
            });
          });
        });
        return chain.then(function () { return ws; });
      });
    });
  }

  /* ---------- assets ---------- */
  function assetDirParts(el) {
    if (el.home === 'idea') return ['ideas', 'assets'];
    // Template asset bytes live beside templates.json (Stage C 30);
    // the synthetic home 'template:<tid>' routes through the same
    // save/read/list asset API as projects and ideas.
    if (typeof el.home === 'string' && el.home.indexOf('template:') === 0) {
      return ['templates', el.home.slice('template:'.length), 'assets'];
    }
    return ['projects', el.home, 'assets'];
  }
  function blobToBase64(blob) {
    var toB64 = function (buf) {
      var bytes = new Uint8Array(buf), bin = '', CH = 0x8000;
      for (var i = 0; i < bytes.length; i += CH) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
      }
      return btoa(bin);
    };
    if (blob && typeof blob.arrayBuffer === 'function') {
      return blob.arrayBuffer().then(toB64);
    }
    return new Promise(function (res, rej) {
      var fr = new FileReader();
      fr.onload = function () { res(toB64(fr.result)); };
      fr.onerror = function () { rej(fr.error); };
      fr.readAsArrayBuffer(blob);
    });
  }
  function base64ToBlob(b64, name) {
    var bin = atob(b64), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    var ext = String(name || '').split('.').pop().toLowerCase();
    var mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
      gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
      pdf: 'application/pdf', txt: 'text/plain',
      m4a: 'audio/mp4', mp3: 'audio/mpeg', ogg: 'audio/ogg',
      wav: 'audio/wav', webm: 'audio/webm', aac: 'audio/aac' }[ext] || '';
    return new Blob([bytes], mime ? { type: mime } : undefined);
  }
  function folderReady() { return S.mode === 'folder' && (S.rootHandle || S._bridgeFolder); }
  function saveAsset(el, blob) {
    var b = bridge();
    if (b && folderReady()) {
      var bparts = assetDirParts(el).concat([el.data.assetFile]);
      var brel = bparts.join('/');
      return blobToBase64(blob).then(function (b64) {
        // writeText creates parent dirs per the bridge contract;
        // writeBase64 is not promised to, so mkdirs first.
        if (typeof b.mkdirs === 'function') b.mkdirs(bparts.slice(0, -1).join('/'));
        if (!b.writeBase64(brel, b64)) throw new Error('Could not write asset ' + brel);
        S._knownFiles[brel] = true;
      });
    }
    if (S.mode === 'folder' && S.rootHandle) {
      var parts = assetDirParts(el).concat([el.data.assetFile]);
      return dirAt(parts.slice(0, -1), true).then(function (d) {
        return d.getFileHandle(parts[parts.length - 1], { create: true });
      }).then(function (h) { return h.createWritable(); }).then(function (w) {
        return w.write(blob).then(function () { return w.close(); });
      }).then(function () { S._knownFiles[parts.join('/')] = true; });
    }
    return Promise.resolve();
  }
  function readAsset(el) {
    var b = bridge();
    if (b && folderReady() && el.data.assetFile) {
      var brel = assetDirParts(el).concat([el.data.assetFile]).join('/');
      return Promise.resolve().then(function () {
        var b64 = b.readBase64(brel);
        return b64 == null ? null : base64ToBlob(b64, el.data.assetFile);
      }).catch(function () { return null; });
    }
    if (S.mode === 'folder' && S.rootHandle && el.data.assetFile) {
      var parts = assetDirParts(el).concat([el.data.assetFile]);
      return dirAt(parts.slice(0, -1), false).then(function (d) {
        return d.getFileHandle(parts[parts.length - 1]);
      }).then(function (h) { return h.getFile(); }).catch(function () { return null; });
    }
    if (el.data.dataUrl) {
      return fetch(el.data.dataUrl).then(function (r) { return r.blob(); }).catch(function () { return null; });
    }
    return Promise.resolve(null);
  }
  function deleteAsset(el) {
    if (folderReady() && el.data && el.data.assetFile) {
      return deleteFile(assetDirParts(el).concat([el.data.assetFile]));
    }
    return Promise.resolve(false);
  }
  /* List asset files for the given homes ('idea' and/or project ids):
     [{home, name, size}] — size null when the backend does not report
     it (older shell bridge). Folder mode only; browser mode has no
     asset files (bitmaps/data URLs live in the JSON). */
  function listAssets(homes) {
    if (!folderReady()) return Promise.resolve([]);
    var out = [], chain = Promise.resolve();
    (homes || []).forEach(function (home) {
      chain = chain.then(function () {
        return listDir(assetDirParts({ home: home })).then(function (entries) {
          (entries || []).forEach(function (e) {
            if (e.kind === 'file') {
              out.push({ home: home, name: e.name,
                size: (typeof e.size === 'number' && e.size >= 0) ? e.size : null });
            }
          });
        });
      });
    });
    return chain.then(function () { return out; });
  }
  /* Delete one named asset file in a home. The name must be a plain
     file name (no path separators) — this is only ever called with
     names listAssets returned, for orphan cleanup. */
  function deleteAssetFile(home, name) {
    if (!folderReady() || !name || /[\\/]/.test(name)) return Promise.resolve(false);
    return deleteFile(assetDirParts({ home: home }).concat([name]));
  }


  /* Raw folder file access (v0.5.8, Boox Sketches): files outside the
     workspace model. Deliberately NOT added to _knownFiles — the
     save cleanup deletes known files absent from the workspace set,
     and these must persist. Folder mode only. */
  function writeFolderFile(parts, blob) {
    if (!folderReady()) return Promise.reject(new Error('no storage folder'));
    var b = bridge(), rel = parts.join('/');
    if (b) {
      return blobToBase64(blob).then(function (b64) {
        if (typeof b.mkdirs === 'function') b.mkdirs(parts.slice(0,-1).join('/'));
        if (!b.writeBase64(rel, b64)) throw new Error('Could not write ' + rel);
      });
    }
    return dirAt(parts.slice(0,-1), true).then(function(d){
      return d.getFileHandle(parts[parts.length-1], {create:true});
    }).then(function(h){ return h.createWritable(); })
      .then(function(w){ return w.write(blob).then(function(){return w.close();}); });
  }
  function readFolderFile(parts) {
    if (!folderReady()) return Promise.resolve(null);
    var b = bridge(), rel = parts.join('/');
    if (b) return Promise.resolve().then(function(){
      var b64 = b.readBase64(rel);
      return b64 == null ? null : base64ToBlob(b64, parts[parts.length-1]);
    }).catch(function(){ return null; });
    return dirAt(parts.slice(0,-1), false).then(function(d){
      return d.getFileHandle(parts[parts.length-1]);
    }).then(function(h){ return h.getFile(); }).catch(function(){ return null; });
  }
  function listFolderDir(parts) {
    if (!folderReady()) return Promise.resolve([]);
    return listDir(parts);
  }

  /* ---------- public API ---------- */
  function emitStatus() {
    // Throttled: every touch() used to repaint the status line, and on
    // E Ink each DOM change can trigger a panel refresh mid-drawing.
    var info = statusInfo();
    var sig = info.mode + '|' + info.folderName + '|' + info.conflictNote + '|' +
      (info.lastSavedAt ? info.lastSavedAt.getTime() : 0);
    var now = Date.now();
    if (sig === S._lastEmitSig && now - S._lastEmit < 1000) return;
    S._lastEmitSig = sig; S._lastEmit = now;
    try { S.onStatus(info); } catch (e) {}
  }
  function statusInfo() {
    return {
      mode: S.mode,
      folderName: S.folderName,
      lastSavedAt: S.lastSavedAt,
      conflictNote: S.conflictNote,
      fsSupported: S.fsSupported,
      android: !!bridge()
    };
  }
  function touch() {
    // Debounced in both modes: a stroke commit must never synchronously
    // serialize/write the workspace on the drawing thread. flushSave()
    // (Ctrl+S, page hide) still saves immediately.
    clearTimeout(S._saveTimer);
    if (S.mode === 'browser') {
      S._saveTimer = setTimeout(function () { saveBrowser(); }, 600);
      return;
    }
    S._saveTimer = setTimeout(function () {
      if (S._saving) { touch(); return; }
      S._saving = true;
      saveFolder().then(function () {
        S._saving = false;
        // localStorage mirror is only a fallback copy; rewriting it
        // (whole-workspace stringify) after every save is wasteful.
        if (Date.now() - S._lastMirror > 30000) {
          S._lastMirror = Date.now();
          saveBrowser();
        }
      });
    }, 1200);
    emitStatus();
  }
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') flushSave();
    });
  }
  function flushSave() {
    clearTimeout(S._saveTimer);
    if (S.mode === 'folder') return saveFolder().then(saveBrowser);
    saveBrowser(); return Promise.resolve();
  }

  function init() {
    loadBrowser();
    var b = bridge();
    if (b) {
      // Bridge mode: no IndexedDB handle, no permission dance — the
      // native shell remembers the picked folder across launches.
      return Promise.resolve().then(function () {
        var st = JSON.parse(b.folderStatus() || '{}');
        if (!st || !st.connected) return null; // stay in browser mode
        S._bridgeFolder = true;
        S.folderName = st.name || null;
        return connectLoaded();
      }).catch(function () { return null; });
    }
    return idbGet('rootHandle').then(function (h) {
      if (!h) return null;
      S.rootHandle = h; S.folderName = h.name;
      return h.queryPermission({ mode: 'readwrite' }).then(function (perm) {
        if (perm === 'granted') return connectLoaded();
        S.rootHandle = h; // keep for one-click reconnect; stay in browser mode
        S.pendingFolder = h;
        return null;
      }).catch(function () { return null; });
    }).catch(function () { return null; });
  }
  function connectLoaded() {
    var name = S.folderName || (S.rootHandle && S.rootHandle.name) || null;
    return loadFolderWorkspace().then(function (ws) {
      if (ws) {
        S.ws = ws; S.mode = 'folder'; S.folderName = name;
        emitStatus();
        return true;
      }
      // empty folder: write current workspace into it
      S.mode = 'folder'; S.folderName = name;
      return saveFolder().then(function () { emitStatus(); return true; });
    });
  }
  function connectFolder() {
    var b = bridge();
    if (b) {
      if (S._pickPending) return S._pickPending.promise;
      var pending = {};
      pending.promise = new Promise(function (res, rej) {
        pending.resolve = res; pending.reject = rej;
      });
      S._pickPending = pending;
      try { b.pickFolder(); }
      catch (e) { S._pickPending = null; pending.reject(e); }
      return pending.promise;
    }
    if (!S.fsSupported) return Promise.reject(new Error('Folder access is not supported in this browser.'));
    return global.showDirectoryPicker({ id: 'makerplace' }).then(function (h) {
      S.rootHandle = h;
      return idbSet('rootHandle', h).then(function () { return connectLoaded(); });
    });
  }
  function reconnectFolder() {
    if (bridge()) return connectFolder();
    var h = S.pendingFolder || S.rootHandle;
    if (!h) return connectFolder();
    return h.requestPermission({ mode: 'readwrite' }).then(function (perm) {
      if (perm !== 'granted') throw new Error('Permission not granted.');
      S.rootHandle = h;
      return idbSet('rootHandle', h).then(connectLoaded);
    });
  }

  global.MPStore = {
    S: S, uid: uid, nowISO: nowISO, deepCopy: deepCopy,
    emptyWorkspace: emptyWorkspace, defaultSettings: defaultSettings,
    init: init, touch: touch, flushSave: flushSave,
    connectFolder: connectFolder, reconnectFolder: reconnectFolder,
    saveAsset: saveAsset, readAsset: readAsset, deleteAsset: deleteAsset,
    listAssets: listAssets, deleteAssetFile: deleteAssetFile,
    writeFolderFile: writeFolderFile, readFolderFile: readFolderFile,
    listFolderDir: listFolderDir, folderReady: folderReady,
    statusInfo: statusInfo, emitStatus: emitStatus
  };
})(typeof window !== 'undefined' ? window : globalThis);
