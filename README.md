# Maker Place

A maker's hub: one place for everything that makes up a project.

A project in Maker Place is a collection of **elements** — sketches, notes,
bills of materials, measurement tables, timelines, checklists, links, code,
references, assets and 3D models. Every element carries properties (version,
date, tags, status) that are searchable and can group the collection. Loose
items that are not in a project yet live as **Ideas**, and an idea can graduate
into a project or be attached to one.

## Planned features

- Canvas-first dotted sketching with pen and touch, layers, stencils,
  dimension marks with to-scale / not-to-scale handling, and view labels
- Measurement tables (like CAD parameters): named values and formulas whose
  results flow into BoM quantities and dimension stamps
- Bills of materials with per-item links and per-status totals
- 3D model import (STL / 3MF / OBJ / STEP) with preview and slicer hand-off
- Browser and video panel with notes pinned to each page or video
- Privacy and parental controls, including an optional PIN
- Themes with identical layout geometry, including an E Ink theme
- Desktop, phone and E Ink device layouts

## Data and sync

Your data is yours: projects are plain folders of files on your own devices.
Maker Place is designed to sync those folders with
[Syncthing](https://syncthing.net/) — free, open source, peer-to-peer, no
account and no server.

## Status

Web V1 is built and live. The app in this repository is a plain static web
app (no build step, no server): open `index.html`, or use the published site.
It installs as a PWA and works offline after the first load.

Your workspace is stored either in a folder you choose (desktop Chrome/Edge,
via the File System Access API — one file per element, ready for Syncthing)
or, where folder access is unavailable (E Ink readers, phones, other
browsers), in the browser itself, with dated zip backups and per-project
zip export/import to move work between devices.

Live site: https://asherao.github.io/Maker-Place/

## License

MIT — see [LICENSE](LICENSE).
