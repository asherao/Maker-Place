/* Writes release/latest.yml for electron-updater after a build.
   electron-builder only emits this file when it publishes, and CI builds
   here run with --publish never (no token, no implicit publishing), so the
   metadata is generated locally instead: version from package.json, the
   portable exe's size and base64 sha512. The release workflow attaches
   release/*.yml to tag releases alongside the exe. */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
const releaseDir = path.join(__dirname, 'release');
const exe = fs.readdirSync(releaseDir)
  .filter((f) => f.toLowerCase().endsWith('.exe'))
  .map((f) => ({ f, t: fs.statSync(path.join(releaseDir, f)).mtimeMs }))
  .sort((a, b) => b.t - a.t)[0];
if (!exe) { console.error('gen-update-yml: no .exe found in release/'); process.exit(1); }
const filePath = path.join(releaseDir, exe.f);
const buf = fs.readFileSync(filePath);
const sha512 = crypto.createHash('sha512').update(buf).digest('base64');
const yml = [
  `version: ${pkg.version}`,
  'files:',
  `  - url: ${exe.f}`,
  `    sha512: ${sha512}`,
  `    size: ${buf.length}`,
  `path: ${exe.f}`,
  `sha512: ${sha512}`,
  `releaseDate: '${new Date().toISOString()}'`,
  '',
].join('\n');
fs.writeFileSync(path.join(releaseDir, 'latest.yml'), yml);
console.log('gen-update-yml: wrote latest.yml for', exe.f, buf.length, 'bytes');
