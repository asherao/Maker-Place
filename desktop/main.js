'use strict';

/*
 * Maker Place — Electron main process.
 *
 * This is only a shell around the unchanged Maker Place web app. It serves
 * the bundled app files from a small built-in static server bound to
 * http://127.0.0.1 on a FIXED port (47832 — the origin must be stable
 * across launches or Chromium partitions the app's storage by port and
 * the saved workspace appears to vanish), then opens a BrowserWindow on
 * it. The shell also remembers the window's bounds, snapshots the
 * profile's browser storage at startup, and offers in-app updates via
 * electron-updater (see the update-settings store and README).
 * Serving over http://127.0.0.1 (instead of file://) matters:
 *   - 127.0.0.1 is a secure context, so the service worker registers and
 *     the File System Access API (showDirectoryPicker) is available,
 *     exactly as on the hosted site;
 *   - the app origin is a normal http origin, so localStorage/IndexedDB
 *     behave the same way they do on https://asherao.github.io.
 *
 * The static-server half uses only Node's http/fs/path and is exported, so
 * it can be smoke-tested under plain Node (see the guard at the bottom:
 * the Electron bootstrap only runs when require('electron') yields the
 * real Electron API, which it does not under plain Node).
 */

const fs = require('fs');
const http = require('http');
const path = require('path');

/* ------------------------------------------------------------------ */
/* Static file server (pure Node — no Electron dependency)             */
/* ------------------------------------------------------------------ */

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8'
};

function contentTypeFor(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] ||
    'application/octet-stream';
}

/*
 * createStaticServer(rootDir) -> http.Server (not yet listening).
 * Serves files under rootDir; '/' maps to index.html. Anything that
 * would escape rootDir (.., encoded or not) is refused.
 */
function createStaticServer(rootDir) {
  const root = path.resolve(rootDir);

  return http.createServer(function (req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method not allowed');
      return;
    }

    let urlPath;
    try {
      urlPath = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad request');
      return;
    }
    if (urlPath.endsWith('/')) urlPath += 'index.html';

    const filePath = path.resolve(root, '.' + urlPath);
    if (filePath !== root && !filePath.startsWith(root + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    fs.stat(filePath, function (statErr, stat) {
      if (statErr || !stat.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': contentTypeFor(filePath),
        'Content-Length': stat.size,
        // The files are bundled with the app and never change in place;
        // no-cache keeps the app's own service-worker update flow in
        // charge of freshness.
        'Cache-Control': 'no-cache'
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const stream = fs.createReadStream(filePath);
      stream.on('error', function () {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
      stream.pipe(res);
    });
  });
}

/* ------------------------------------------------------------------ */
/* App-file location                                                   */
/* ------------------------------------------------------------------ */

/*
 * Packaged app: electron-builder copies the staged web app to
 * <resources>/app via extraResources (see package.json "build").
 * Unpackaged (dev): prefer desktop/app/ when it has been staged, and
 * fall back to the repo root (../ relative to desktop/) so a plain
 * `npx electron .` during development serves the live web app files.
 */
function resolveAppDir(electronApp) {
  const candidates = [];
  if (electronApp && electronApp.isPackaged) {
    candidates.push(path.join(process.resourcesPath, 'app'));
  }
  candidates.push(path.join(__dirname, 'app'));
  candidates.push(path.join(__dirname, '..'));
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) return dir;
  }
  return candidates[0];
}

/* ------------------------------------------------------------------ */
/* Small JSON state files (pure Node)                                  */
/* ------------------------------------------------------------------ */

function readJsonFile(file) {
  try {
    var data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return (data && typeof data === 'object') ? data : null;
  } catch (e) {
    return null;
  }
}

function writeJsonFile(file, obj) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(obj, null, 2));
    return true;
  } catch (e) {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Window-state validation (item A — pure, testable)                   */
/* ------------------------------------------------------------------ */

function rectsIntersect(a, b) {
  return a.x < b.x + b.width && b.x < a.x + a.width &&
         a.y < b.y + b.height && b.y < a.y + a.height;
}

/*
 * A saved window rect is only restored when it is a sane size and at
 * least partly on one of the CURRENT displays — a rect saved on a
 * monitor that has since been unplugged must not strand the window
 * off-screen.
 */
function windowStateIsOnScreen(bounds, displays) {
  if (!bounds || !(bounds.width >= 200) || !(bounds.height >= 150)) return false;
  return (displays || []).some(function (d) { return rectsIntersect(bounds, d); });
}

/* ------------------------------------------------------------------ */
/* Storage safety snapshot (item B — pure, testable)                   */
/* ------------------------------------------------------------------ */

/*
 * Browser-mode workspaces (no folder picked) live in the profile's
 * IndexedDB / Local Storage. At startup, before any window exists,
 * copy the previous session's storage into
 * <userData>/storage-backups/<ISO-timestamp>/ and keep only the
 * newest few, so a corrupted profile can be rolled back by hand
 * (see README). Best-effort: any failure returns null and must never
 * block startup.
 */
var SNAPSHOT_SOURCES = ['IndexedDB', 'Local Storage'];
var SNAPSHOT_KEEP = 3;

function pruneSnapshots(root, keep) {
  try {
    var dirs = fs.readdirSync(root, { withFileTypes: true })
      .filter(function (d) { return d.isDirectory(); })
      .map(function (d) { return d.name; })
      .sort(); // ISO-style stamps sort chronologically
    while (dirs.length > keep) {
      fs.rmSync(path.join(root, dirs.shift()), { recursive: true, force: true });
    }
  } catch (e) { /* pruning is housekeeping; never fatal */ }
}

function snapshotStorage(userDataDir, stamp) {
  try {
    var present = SNAPSHOT_SOURCES.filter(function (name) {
      return fs.existsSync(path.join(userDataDir, name));
    });
    if (!present.length) return null;
    var root = path.join(userDataDir, 'storage-backups');
    var dest = path.join(root, stamp || new Date().toISOString().replace(/[:.]/g, '-'));
    fs.mkdirSync(dest, { recursive: true });
    present.forEach(function (name) {
      fs.cpSync(path.join(userDataDir, name), path.join(dest, name), { recursive: true });
    });
    pruneSnapshots(root, SNAPSHOT_KEEP);
    return dest;
  } catch (e) {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Electron bootstrap (only when running inside Electron)              */
/* ------------------------------------------------------------------ */

let electron = null;
try {
  const candidate = require('electron');
  // Under plain Node, require('electron') returns the binary path string
  // (or throws when the package is absent) — only treat it as the API
  // when it really is one.
  if (candidate && candidate.app && candidate.BrowserWindow) {
    electron = candidate;
  }
} catch (e) {
  electron = null;
}

if (electron) {
  const { app, BrowserWindow, shell, session, screen, ipcMain, dialog, Menu } = electron;

  let mainWindow = null;
  let server = null;
  let appOrigin = null;

  /* ---------------- shell-owned state files (in userData) -------- */
  function windowStateFile() { return path.join(app.getPath('userData'), 'window-state.json'); }
  function updateSettingsFile() { return path.join(app.getPath('userData'), 'update-settings.json'); }

  var UPDATE_SETTINGS_DEFAULTS = { checkOnLaunch: true, updatesDisabled: false, skippedVersion: null };
  let updateSettings = (function () {
    var saved = readJsonFile(updateSettingsFile()) || {};
    return {
      checkOnLaunch: saved.checkOnLaunch !== false,
      updatesDisabled: saved.updatesDisabled === true,
      skippedVersion: typeof saved.skippedVersion === 'string' ? saved.skippedVersion : null
    };
  })();
  function persistUpdateSettings() { writeJsonFile(updateSettingsFile(), updateSettings); }

  /* ---------------- in-app updates (item C) -----------------------
     electron-updater is lazy-required here, inside the Electron-only
     path, so requiring main.js under plain Node never touches it.
     The updater reads the GitHub Releases of asherao/Maker-Place
     (the publish coordinates baked in at build time); it can only
     find versions the owner has actually published as releases. */
  let autoUpdater = null;
  try {
    autoUpdater = require('electron-updater').autoUpdater;
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
  } catch (e) {
    autoUpdater = null;
  }

  let pendingManualCheck = null;   // resolve() of an IPC check in flight
  let installAfterDownload = false;
  let promptDrivenDownload = false;

  function sendUpdateStatus(obj) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      try { mainWindow.webContents.send('mp:update-status', obj); } catch (e) {}
    }
  }
  function settleManualCheck(result) {
    if (!pendingManualCheck) return;
    var resolve = pendingManualCheck;
    pendingManualCheck = null;
    if (result) resolve(result);
  }

  function promptForUpdate(info) {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    var version = info && info.version;
    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'Maker Place update',
      message: 'Maker Place ' + version + ' is available.',
      detail: 'You are running ' + app.getVersion() + '. Download and install it now, ' +
              'install it when you close the app, or skip this version.',
      buttons: ['Restart now', 'Update after I close', 'Not at all'],
      defaultId: 0,
      cancelId: 2,
      noLink: true
    }).then(function (res) {
      var choice = res && res.response;
      if (choice === 0) {
        installAfterDownload = true;
        promptDrivenDownload = true;
        autoUpdater.downloadUpdate().catch(function () {});
      } else if (choice === 1) {
        autoUpdater.autoInstallOnAppQuit = true;
        promptDrivenDownload = true;
        autoUpdater.downloadUpdate().catch(function () {});
      } else {
        // "Not at all": skip THIS version only — a later, different
        // version still prompts.
        if (version) {
          updateSettings.skippedVersion = version;
          persistUpdateSettings();
        }
      }
    }).catch(function () {});
  }

  function wireUpdater() {
    if (!autoUpdater) return;
    autoUpdater.on('update-available', function (info) {
      var manual = !!pendingManualCheck;
      // A skipped version stays silent on automatic checks. A manual
      // check is an explicit user action, so it prompts anyway.
      if (!manual && info && updateSettings.skippedVersion &&
          info.version === updateSettings.skippedVersion) {
        return;
      }
      sendUpdateStatus({ status: 'update-available', version: info && info.version });
      settleManualCheck({ status: 'update-available', version: info && info.version });
      promptForUpdate(info);
    });
    autoUpdater.on('update-not-available', function () {
      sendUpdateStatus({ status: 'up-to-date' });
      settleManualCheck({ status: 'up-to-date' });
    });
    autoUpdater.on('download-progress', function (prog) {
      sendUpdateStatus({ status: 'downloading', percent: Math.round((prog && prog.percent) || 0) });
    });
    autoUpdater.on('update-downloaded', function (info) {
      sendUpdateStatus({ status: 'downloaded', version: info && info.version });
      promptDrivenDownload = false;
      if (installAfterDownload) {
        installAfterDownload = false;
        autoUpdater.quitAndInstall();
      }
    });
    autoUpdater.on('error', function (err) {
      var message = String((err && err.message) || err || 'unknown error');
      if (pendingManualCheck) {
        sendUpdateStatus({ status: 'error', message: message });
        settleManualCheck({ status: 'error', message: message });
      } else if (promptDrivenDownload) {
        // A download the user asked for via the prompt failed: report
        // it through the bridge (Settings shows it), but no dialog —
        // the user already made their choice once.
        sendUpdateStatus({ status: 'error', message: message });
        promptDrivenDownload = false;
        installAfterDownload = false;
      }
      // Errors from the automatic launch check are silent by design.
    });
  }

  function maybeCheckOnLaunch() {
    if (!autoUpdater || !app.isPackaged) return;
    if (updateSettings.checkOnLaunch === false || updateSettings.updatesDisabled) return;
    autoUpdater.checkForUpdates().catch(function () {});
  }

  function registerUpdateIpc() {
    ipcMain.handle('mp:get-update-settings', function () {
      return {
        checkOnLaunch: updateSettings.checkOnLaunch,
        updatesDisabled: updateSettings.updatesDisabled,
        skippedVersion: updateSettings.skippedVersion
      };
    });
    ipcMain.handle('mp:set-update-settings', function (event, patch) {
      if (patch && typeof patch === 'object') {
        if (typeof patch.checkOnLaunch === 'boolean') updateSettings.checkOnLaunch = patch.checkOnLaunch;
        if (typeof patch.updatesDisabled === 'boolean') updateSettings.updatesDisabled = patch.updatesDisabled;
        if (patch.skippedVersion === null || typeof patch.skippedVersion === 'string') {
          updateSettings.skippedVersion = patch.skippedVersion;
        }
        persistUpdateSettings();
      }
      return {
        checkOnLaunch: updateSettings.checkOnLaunch,
        updatesDisabled: updateSettings.updatesDisabled,
        skippedVersion: updateSettings.skippedVersion
      };
    });
    ipcMain.handle('mp:get-version', function () { return app.getVersion(); });
    ipcMain.handle('mp:check-for-updates', function () {
      if (updateSettings.updatesDisabled) return { status: 'disabled' };
      if (!autoUpdater) return { status: 'error', message: 'The updater is unavailable in this build.' };
      if (!app.isPackaged) return { status: 'error', message: 'Update checks need the packaged app.' };
      return new Promise(function (resolve) {
        settleManualCheck({ status: 'error', message: 'Superseded by a newer check.' });
        pendingManualCheck = resolve;
        var timer = setTimeout(function () {
          settleManualCheck({ status: 'error', message: 'The update check timed out.' });
        }, 45000);
        var origResolve = resolve;
        pendingManualCheck = function (result) { clearTimeout(timer); origResolve(result); };
        autoUpdater.checkForUpdates().catch(function (err) {
          settleManualCheck({ status: 'error', message: String((err && err.message) || err) });
        });
      });
    });
  }

  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', function () {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
    });

    function isAppUrl(url) {
      return appOrigin !== null && url.startsWith(appOrigin);
    }

    function openExternalSafe(url) {
      if (/^https?:\/\//i.test(url)) {
        shell.openExternal(url);
      }
    }

    function createWindow(port) {
      appOrigin = 'http://127.0.0.1:' + port;

      // Item A: restore the previous window bounds when they still
      // land on a current display; remember the normal (unmaximized)
      // bounds on move/resize and the maximized flag on close.
      var savedWin = readJsonFile(windowStateFile());
      var savedBounds = savedWin && savedWin.bounds;
      var displays = screen.getAllDisplays().map(function (d) { return d.bounds; });
      var useSaved = windowStateIsOnScreen(savedBounds, displays);
      var winOpts = {
        width: useSaved ? savedBounds.width : 1400,
        height: useSaved ? savedBounds.height : 900,
        minWidth: 900,
        minHeight: 600,
        title: 'Maker Place',
        icon: path.join(__dirname, 'icon.png'),
        autoHideMenuBar: true,
        webPreferences: {
          preload: path.join(__dirname, 'preload.js'),
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          // Spellcheck underlines in editable fields; the
          // 'context-menu' handler below turns a right-click on a
          // misspelling into suggestions / add-to-dictionary.
          spellcheck: true
        }
      };
      if (useSaved) { winOpts.x = savedBounds.x; winOpts.y = savedBounds.y; }

      mainWindow = new BrowserWindow(winOpts);
      if (savedWin && savedWin.isMaximized) mainWindow.maximize();

      var normalBounds = useSaved ? savedBounds : null;
      var winSaveTimer = null;
      function captureBounds() {
        if (mainWindow && !mainWindow.isDestroyed() &&
            !mainWindow.isMaximized() && !mainWindow.isMinimized()) {
          normalBounds = mainWindow.getBounds();
        }
      }
      function persistWindowState() {
        if (!normalBounds) return;
        writeJsonFile(windowStateFile(), {
          bounds: normalBounds,
          isMaximized: !!(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized())
        });
      }
      ['resize', 'move'].forEach(function (ev) {
        mainWindow.on(ev, function () {
          captureBounds();
          if (winSaveTimer) clearTimeout(winSaveTimer);
          winSaveTimer = setTimeout(persistWindowState, 300);
        });
      });
      mainWindow.on('close', function () {
        captureBounds();
        if (winSaveTimer) clearTimeout(winSaveTimer);
        persistWindowState();
      });

      // Links that would open a new window (the app's Link/Reference
      // "open" actions use window.open(..., '_blank')) go to the system
      // browser instead; the app window stays on the app.
      mainWindow.webContents.setWindowOpenHandler(function (details) {
        if (!isAppUrl(details.url)) openExternalSafe(details.url);
        return { action: 'deny' };
      });

      // Same for top-level navigations away from the local app origin.
      mainWindow.webContents.on('will-navigate', function (event, url) {
        if (!isAppUrl(url)) {
          event.preventDefault();
          openExternalSafe(url);
        }
      });

      // Right-click menu: Electron has no default one, so without
      // this a right-click on a spellcheck underline did nothing.
      // Spelling suggestions first (when the click is on a
      // misspelling), then the standard edit roles gated on what
      // Chromium says is currently possible.
      mainWindow.webContents.on('context-menu', function (event, params) {
        var template = [];
        var suggestions = params.dictionarySuggestions || [];
        if (params.misspelledWord && suggestions.length) {
          suggestions.forEach(function (suggestion) {
            template.push({
              label: suggestion,
              click: function () {
                if (mainWindow && !mainWindow.isDestroyed()) {
                  mainWindow.webContents.replaceMisspelling(suggestion);
                }
              }
            });
          });
        }
        if (params.misspelledWord) {
          var word = params.misspelledWord;
          template.push({
            label: 'Add to dictionary',
            click: function () {
              try {
                session.defaultSession.addWordToSpellCheckerDictionary(word);
              } catch (e) {}
            }
          });
        }
        var flags = params.editFlags || {};
        var editItems = [];
        if (params.isEditable) {
          if (flags.canCut) editItems.push({ role: 'cut' });
          if (flags.canCopy) editItems.push({ role: 'copy' });
          if (flags.canPaste) editItems.push({ role: 'paste' });
          if (flags.canSelectAll) editItems.push({ role: 'selectAll' });
        } else if (params.selectionText && flags.canCopy) {
          editItems.push({ role: 'copy' });
        }
        if (template.length && editItems.length) {
          template.push({ type: 'separator' });
        }
        template = template.concat(editItems);
        if (!template.length) return;
        Menu.buildFromTemplate(template).popup({ window: mainWindow });
      });

      mainWindow.on('closed', function () {
        mainWindow = null;
      });

      mainWindow.loadURL(appOrigin + '/');
    }

    app.whenReady().then(function () {
      // Spellcheck language for editable fields (see the
      // 'context-menu' handler in createWindow). Guarded: some
      // platforms/builds lack a spellchecker, and that must never
      // block startup.
      try {
        if (session.defaultSession &&
            typeof session.defaultSession.setSpellCheckerLanguages === 'function') {
          session.defaultSession.setSpellCheckerLanguages(['en-US']);
        }
      } catch (e) {}

      // Item B: snapshot the previous session's browser storage
      // BEFORE the window (and its profile activity) exists. Never
      // let a snapshot problem block startup.
      try { snapshotStorage(app.getPath('userData')); } catch (e) {}

      wireUpdater();
      registerUpdateIpc();

      // Downloads (backup zips, exports, the 3D model's slicer hand-off):
      // let them proceed, saving into the user's Downloads folder with a
      // uniquified name instead of prompting or overwriting.
      session.defaultSession.on('will-download', function (event, item) {
        const downloadsDir = app.getPath('downloads');
        const suggested = item.getFilename();
        let target = path.join(downloadsDir, suggested);
        if (fs.existsSync(target)) {
          const ext = path.extname(suggested);
          const base = suggested.slice(0, suggested.length - ext.length);
          let n = 1;
          do {
            target = path.join(downloadsDir, base + ' (' + n + ')' + ext);
            n += 1;
          } while (fs.existsSync(target));
        }
        item.setSavePath(target);
      });

      const appDir = resolveAppDir(app);
      server = createStaticServer(appDir);
      // The port MUST be stable across launches: Chromium partitions
      // localStorage/IndexedDB by origin, so an ephemeral port makes every
      // launch a brand-new origin and the saved workspace (and the stored
      // folder handle) appears to vanish. Use a fixed port, stepping to
      // the next one only if something else already holds it.
      var BASE_PORT = 47832;
      var portAttempt = 0;
      server.on('error', function (err) {
        if (err && err.code === 'EADDRINUSE' && portAttempt < 10) {
          portAttempt += 1;
          server.listen(BASE_PORT + portAttempt, '127.0.0.1');
        } else {
          console.error('Maker Place static server failed:', err);
          app.quit();
        }
      });
      server.listen(BASE_PORT, '127.0.0.1', function () {
        createWindow(server.address().port);
        maybeCheckOnLaunch();
      });
    });

    app.on('window-all-closed', function () {
      if (process.platform !== 'darwin') app.quit();
    });

    app.on('quit', function () {
      if (server) server.close();
    });
  }
}

module.exports = {
  createStaticServer: createStaticServer,
  resolveAppDir: resolveAppDir,
  MIME_TYPES: MIME_TYPES,
  readJsonFile: readJsonFile,
  writeJsonFile: writeJsonFile,
  windowStateIsOnScreen: windowStateIsOnScreen,
  snapshotStorage: snapshotStorage,
  pruneSnapshots: pruneSnapshots
};
