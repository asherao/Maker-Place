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
   Saves are debounced; folder writes go to a temp file then move over the
   target where the platform supports it, else write in place. */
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

  function defaultSettings() {
    return {
      theme: 'dark', fontSize: 100, linkHandling: 'external',
      panelWidth: 292, inspectorSide: 'right', toolsSide: 'left',
      railPos: 'left',           // left | right (top/bottom were removed in Queue #3)
      floats: {},                // tool id -> {x, y, w, h} for broken-out windows
      sketchGate: 0,             // pen pressure gate (0–0.4)
      sketchRamp: 'normal',      // soft | normal | firm
      sketchGain: 1,             // pen pressure gain (0.5–1.5)
      sketchSmooth: 0,           // pen smoothing, 0–10 (Queue #3 scale)
      sketchStab: 0,             // pen stabilizer, 0–10 (string = value × 4 world units)
      gestureInertia: true,      // two-finger pan glides to a stop after release
      inkMode: false,            // Boox-style: plain fast live stroke, full render on pen-up
      ctrlTab: true,             // Ctrl+Tab cycles app tabs (Queue #4); off = the browser keeps the keys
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
    _knownFiles: {},              // relPath -> true (for deletion cleanup)
    _saveTimer: null,
    _saving: false,
    onStatus: function () {},
    fsSupported: typeof global.showDirectoryPicker === 'function'
  };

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
    return dirAt(parts.slice(0, -1), false).then(function (d) {
      return d.getFileHandle(parts[parts.length - 1]);
    }).then(function (h) { return h.getFile(); }).then(function (f) {
      S._mtimes[parts.join('/')] = f.lastModified;
      S._knownFiles[parts.join('/')] = true;
      return f.text();
    });
  }
  function readJSON(parts) {
    return readTextFile(parts).then(function (t) { return JSON.parse(t); })
      .catch(function () { return null; });
  }
  function writeTextFile(parts, text) {
    var rel = parts.join('/');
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
              .then(function (f) { S._mtimes[rel] = f.lastModified; S._knownFiles[rel] = true; })
              .catch(function () { S._mtimes[rel] = Date.now(); S._knownFiles[rel] = true; });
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
    return dirAt(parts.slice(0, -1), false).then(function (d) {
      return d.removeEntry(parts[parts.length - 1]);
    }).then(function () { delete S._knownFiles[rel]; delete S._mtimes[rel]; })
      .catch(function () {});
  }
  function listDir(parts) {
    return dirAt(parts, false).then(function (d) {
      var names = [], it = d.values();
      function step() {
        return it.next().then(function (r) {
          if (r.done) return names;
          names.push({ name: r.value.name, kind: r.value.kind });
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
    if (!S.rootHandle) return Promise.resolve();
    var files = folderPaths();
    var chain = Promise.resolve();
    Object.keys(files).forEach(function (rel) {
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
    return el.home === 'idea' ? ['ideas', 'assets'] : ['projects', el.home, 'assets'];
  }
  function saveAsset(el, blob) {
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
    if (S.mode === 'folder' && S.rootHandle && el.data && el.data.assetFile) {
      return deleteFile(assetDirParts(el).concat([el.data.assetFile]));
    }
    return Promise.resolve();
  }

  /* ---------- public API ---------- */
  function emitStatus() { try { S.onStatus(statusInfo()); } catch (e) {} }
  function statusInfo() {
    return {
      mode: S.mode,
      folderName: S.folderName,
      lastSavedAt: S.lastSavedAt,
      conflictNote: S.conflictNote,
      fsSupported: S.fsSupported
    };
  }
  function touch() {
    if (S.mode === 'browser') { saveBrowser(); return; }
    clearTimeout(S._saveTimer);
    S._saveTimer = setTimeout(function () {
      if (S._saving) { touch(); return; }
      S._saving = true;
      saveFolder().then(function () { S._saving = false; saveBrowser(); });
    }, 600);
    emitStatus();
  }
  function flushSave() {
    clearTimeout(S._saveTimer);
    if (S.mode === 'folder') return saveFolder().then(saveBrowser);
    saveBrowser(); return Promise.resolve();
  }

  function init() {
    loadBrowser();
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
    return loadFolderWorkspace().then(function (ws) {
      if (ws) {
        S.ws = ws; S.mode = 'folder'; S.folderName = S.rootHandle.name;
        emitStatus();
        return true;
      }
      // empty folder: write current workspace into it
      S.mode = 'folder'; S.folderName = S.rootHandle.name;
      return saveFolder().then(function () { emitStatus(); return true; });
    });
  }
  function connectFolder() {
    if (!S.fsSupported) return Promise.reject(new Error('Folder access is not supported in this browser.'));
    return global.showDirectoryPicker({ id: 'makerplace' }).then(function (h) {
      S.rootHandle = h;
      return idbSet('rootHandle', h).then(function () { return connectLoaded(); });
    });
  }
  function reconnectFolder() {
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
    statusInfo: statusInfo, emitStatus: emitStatus
  };
})(typeof window !== 'undefined' ? window : globalThis);
