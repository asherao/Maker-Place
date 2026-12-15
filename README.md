# Maker Place

A maker's hub: one place for everything that makes up a project.

A project in Maker Place is a collection of **elements** — sketches, notes,
bills of materials, measurement tables, timelines, checklists, links, code,
references, assets and 3D models. Every element carries properties (version,
date, tags, status) that are searchable and can group the collection. Loose
items that are not in a project yet live as **Ideas**, and an idea can graduate
into a project or be attached to one.

## Features

- Canvas-first dotted sketching with pen and touch, layers, stencils,
  dimension marks with to-scale / not-to-scale handling, and view labels.
  Sketch tools also include a fill bucket (the fill lands as its own
  movable/deletable item), an eyedropper, a ruler/angle measure (temporary,
  stampable as text), shape cleanup, and per-project colour palettes
  (loose ideas use a workspace palette)
- Measurement tables (like CAD parameters): named values and formulas whose
  results flow into BoM quantities and dimension stamps
- Bills of materials with per-item links, per-status totals, and
  barcode-to-BoM (photograph a barcode, or type the code)
- Checklists and timelines with due dates; the phone app schedules
  reminders for them (see the Android README for the exact behaviour)
- Voice notes (phone/web recording), project PDF export, project
  templates and duplication, element backlinks, print-log quick-add
- Command palette (Ctrl+K, or the phone search entry), Ctrl+F find,
  a keyboard-shortcuts overlay (?), history snapshots with a field-level
  diff view, and a full-screen presentation mode for a project or sketch
- Storage usage view (totals, per-project sizes, largest assets, ink/fill
  bitmap totals) and an image-import compression setting (max dimension +
  JPEG quality, synced; default 2048px / q88)
- 3D model import (STL / 3MF / OBJ / STEP) with preview and slicer hand-off
- Browser and video panel with notes pinned to each page or video
- Privacy and parental controls, including an optional PIN
- Themes with identical layout geometry, including an E Ink theme
- Desktop, phone and E Ink device layouts

### Honest fallbacks

- **OCR is not bundled.** "Extract text from photo" explains why (the usual
  offline engine needs a multi-megabyte WASM core plus language data) and
  offers a type/paste field that becomes a note linked to the photo.
  Nothing is sent to a server.
- **Voice notes are not transcribed.** There is no clean on-device speech
  recogniser to bundle offline, so each voice note has a manual transcript
  field instead of a fake one.
- **Reminders re-arm on launch.** The Android app deliberately does not
  declare the boot-completed permission, so due-date reminders are
  re-scheduled when the app next opens rather than after a reboot.

### BOOX Notes bridge

A `.note` file shared or exported from BOOX Notes imports as an editable
sketch per page (share it to Maker Place, or Settings → Import Boox note):
strokes become vector ink with pressure, colour, pen style and layers, the
embedded template becomes the page background, and the original `.note` is
kept with the sketch and saved into a **Boox Sketches** folder inside the
sync folder, linked to its element, project or idea, so it can always be
opened manually from the BOOX Storage tab to restore/edit in BOOX Notes
(Notes does not accept direct opens from other apps). Re-importing the
same note afterwards offers to update the existing sketch in place.

## Data and sync

Your data is yours: projects are plain folders of files on your own devices.
Maker Place is designed to sync those folders with
[Syncthing](https://syncthing.net/) — free, open source, peer-to-peer, no
account and no server.

## Status

Web 1.17.0 / Android 0.5.8 (universal BOOX + phone APK; see
`android/README.md`) / Desktop 1.5.1 (Electron portable; see
`desktop/README.md`). The web app is built and live. The app in this repository is a plain static web
app (no build step, no server): open `index.html`, or use the published site.
It installs as a PWA and works offline after the first load.

Your workspace is stored either in a folder you choose (desktop Chrome/Edge,
via the File System Access API — one file per element, ready for Syncthing)
or, where folder access is unavailable (E Ink readers, phones, other
browsers), in the browser itself, with dated zip backups and per-project
zip export/import to move work between devices.

Live site: https://asherao.github.io/Maker-Place/

## AI disclaimer

Designed and written with an AI assistant (Muse by Meta) from the author's
specs and test reports, directed and hardware-tested by the author. Code
is AI-generated; no warranty — use at your own risk.

## License

MIT — see [LICENSE](LICENSE).
