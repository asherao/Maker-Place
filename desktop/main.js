'use strict';

/*
 * Maker Place — Electron main process.
 *
 * This is only a shell around the unchanged Maker Place web app. It serves
 * the bundled app files from a small built-in static server bound to
 * http://127.0.0.1 on an ephemeral port, then opens a BrowserWindow on it.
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
  const { app, BrowserWindow, shell, session } = electron;

  let mainWindow = null;
  let server = null;
  let appOrigin = null;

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

      mainWindow = new BrowserWindow({
        width: 1400,
        height: 900,
        minWidth: 900,
        minHeight: 600,
        title: 'Maker Place',
        icon: path.join(__dirname, 'icon.png'),
        autoHideMenuBar: true,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true
        }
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

      mainWindow.on('closed', function () {
        mainWindow = null;
      });

      mainWindow.loadURL(appOrigin + '/');
    }

    app.whenReady().then(function () {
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
  MIME_TYPES: MIME_TYPES
};
