# Maker Place — Windows desktop app

An Electron wrap of the Maker Place web app. The web app itself is
unchanged: this folder is just the shell that packages it as a Windows
program.

`main.js` starts a small built-in static server on `http://127.0.0.1`
(random port) and opens the app in a window pointed at it. Serving over
localhost — a secure context — means the app's service worker and its
folder access (File System Access API) work exactly as they do on the
hosted site. Downloads (backups, exports, 3D models for the slicer) save
to your Downloads folder, and links that leave the app open in your
regular browser.

## Build it in the cloud (the normal way)

Pushing a change under `desktop/` to `main` runs the
**Windows build** GitHub Actions workflow, which builds on a Windows
runner. When it finishes, download the **Maker-Place-Windows** artifact
from the run's page — it contains:

- `Maker Place Setup 1.4.0.exe` — the installer
- `Maker Place 1.4.0.exe` — a portable exe, no install needed

Pushing a version tag (e.g. `v1.4.0`) also attaches both exes to a
GitHub Release for that tag.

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
