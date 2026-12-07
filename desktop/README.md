# Maker Place — Windows desktop app

An Electron wrap of the Maker Place web app. The web app itself is
unchanged: this folder is just the shell that packages it as a Windows
program.

`main.js` starts a small built-in static server on `http://127.0.0.1`
(fixed port 47832 — the origin must be identical on every launch, or
Chromium partitions the app's storage by port and saved work appears
to vanish) and opens the app in a window pointed at it. Serving over
localhost — a secure context — means the app's service worker and its
folder access (File System Access API) work exactly as they do on the
hosted site. Downloads (backups, exports, 3D models for the slicer) save
to your Downloads folder, and links that leave the app open in your
regular browser. The shell also remembers the window's size, position
and maximized state between launches (`window-state.json` in the app's
user-data folder).

## Build it in the cloud (the normal way)

Pushing a change under `desktop/` to `main` runs the
**Windows build** GitHub Actions workflow, which builds on a Windows
runner. When it finishes, download the **Maker-Place-Windows** artifact
from the run's page — it contains:

- `Maker Place 1.5.0.exe` — a portable exe, no install needed
  (the version number in the name tracks the shell's version)

Pushing a version tag (e.g. `v1.5.0`) also attaches the exe — and the
`latest.yml` update metadata — to a GitHub Release for that tag.

## Updates

The desktop app can update itself (electron-updater). On launch it
checks the **GitHub Releases** of this repo — nothing else. When a
newer release is found, a prompt offers three choices:

- **Restart now** — downloads the update and restarts into it as soon
  as the download finishes.
- **Update after I close** — downloads in the background and installs
  the next time you quit the app normally. No more prompts.
- **Not at all** — skips that version. That exact version never prompts
  again, but a later, different version still will.

In the app, **Settings → Desktop updates** (this section only exists
in the desktop app) has:

- **Check for updates on launch** — On/Off.
- **Disable all updates** — On stops every check, automatic and
  manual, until you turn it back off.
- **Check for updates now** — a manual check. The result shows next to
  the button; if an update is found, the desktop prompt above takes
  over.

These settings live in the shell's own `update-settings.json` (in the
app's user-data folder), not in the web app's settings.

**Releases are published only when the owner says so.** The updater
can only find versions that have actually been published as GitHub
Releases — pushing a version tag (`v*`) is that signal: a tag build
attaches the exe and `latest.yml` to a Release, and only then can
running apps see (and offer) that update. Ordinary pushes to `main`
just produce downloadable build artifacts; they are not updates.

## Storage backups

If you use Maker Place in the desktop app *without* connecting a
folder, your workspace lives in the app's browser storage (IndexedDB /
Local Storage in the user-data folder). As a safety net, every launch
— before the window opens — copies the previous session's storage into
`storage-backups\<timestamp>\` inside the user-data folder
(`%APPDATA%\Maker Place` on Windows). Only the newest 3 snapshots are
kept. Folder-mode workspaces don't need this: their files are already
real files in the folder you picked.

To restore a snapshot:

1. Quit Maker Place completely.
2. Open `%APPDATA%\Maker Place` in Explorer.
3. In `storage-backups`, pick the snapshot folder you want.
4. Copy its `IndexedDB` and `Local Storage` folders over the ones in
   `%APPDATA%\Maker Place` itself, replacing them.
5. Start Maker Place again — it opens on the restored workspace.

## Build it locally (on a Windows PC)

```powershell
# 1. Stage the web app files next to the shell (from the repo root;
#    the workflow does this step automatically in the cloud):
New-Item -ItemType Directory -Force -Path desktop/app | Out-Null
Copy-Item index.html, style.css, manifest.webmanifest, sw.js -Destination desktop/app
Copy-Item js, vendor, icons -Destination desktop/app -Recurse

# 2. Build:
cd desktop
npm install
npm run dist
```

The exes land in `desktop\release\`.

For development you can skip step 1: `npm start` in `desktop/` serves
the web app straight from the repo root.

## First run: SmartScreen

The exes are not code-signed, so Windows SmartScreen will warn on first
run. Click **More info → Run anyway**. Code signing is the future fix
for that warning.
