/* Maker Place — built-in sample data: the fictional "Desk Lamp Build"
   project (elements across v1 and v2, every element type) plus loose ideas.
   Fictional only; safe to delete. */
(function (global) {
  'use strict';
  var D = '2026-11-20T10:00:00.000Z';
  function el(id, type, title, version, status, tags, home, data, desc) {
    return {
      id: id, type: type, title: title, version: version, status: status,
      tags: tags, created: D, modified: D, home: home,
      description: desc || '', data: data, history: []
    };
  }
  function stroke(pts, w) {
    return { kind: 'stroke', tool: 'pen', color: '#2b2f36', width: w || 2, points: pts };
  }
  function build() {
    var ws = global.MPStore.emptyWorkspace();
    var P = 'proj-desk-lamp';
    ws.projects[P] = {
      id: P, name: 'Desk Lamp Build', status: 'Active',
      description: 'A small desk lamp: printed enclosure, E27 socket, dimmer.',
      created: D, modified: D, nextAction: 'Print v2 enclosure'
    };
    ws.projectOrder = [P];
    var E = ws.elements;

    E['el-enclosure-v1'] = el('el-enclosure-v1', 'sketch', 'Enclosure sketch', 'v1', 'Done',
      ['enclosure', 'print'], P, {
        template: 'dots', scaleMode: 'NTS', pxPerMm: 3,
        titleBlock: { sheet: 'Enclosure', scale: 'NTS', rev: 'v1' },
        activeLayerId: 'lay-1',
        layers: [{ id: 'lay-1', name: 'Outline', visible: true, locked: false, items: [
          stroke([[40, 40], [220, 40], [220, 160], [40, 160], [40, 40]], 3),
          stroke([[70, 190], [190, 190]], 2),
          { kind: 'shape', shape: 'circle', x: 100, y: 70, w: 60, h: 60, color: '#2b2f36', width: 2 },
          { kind: 'label', x: 46, y: 22, text: 'FRONT' },
          { kind: 'dim', x: 40, y: 215, w: 180, h: 34, value: '120', ref: '' }
        ] }]
      }, 'First pass at the enclosure outline.');
    E['el-enclosure-v2'] = el('el-enclosure-v2', 'sketch', 'Enclosure sketch — wider base', 'v2', 'Active',
      ['enclosure', 'print'], P, {
        template: 'dots', scaleMode: 'NTS', pxPerMm: 3,
        titleBlock: { sheet: 'Enclosure', scale: 'NTS', rev: 'v2' },
        activeLayerId: 'lay-1',
        layers: [{ id: 'lay-1', name: 'Outline', visible: true, locked: false, items: [
          stroke([[30, 50], [250, 50], [250, 170], [30, 170], [30, 50]], 3),
          { kind: 'shape', shape: 'hexagon', x: 105, y: 75, w: 70, h: 70, color: '#2b2f36', width: 2 },
          { kind: 'label', x: 36, y: 32, text: 'FRONT' },
          { kind: 'dim', x: 30, y: 200, w: 220, h: 34, value: '', ref: 'base_width' }
        ] }]
      }, 'Wider base for stability; base width driven by the Lamp dimensions table.');
    E['el-lamp-notes'] = el('el-lamp-notes', 'note', 'Design notes', 'v1', 'Active',
      ['notes'], P, {
        text: 'E27 socket, inline dimmer on the cord.\nShade should clear the bulb by at least 15 mm all round.\nBase needs weight — add a steel washer stack or fill with sand.'
      });
    E['el-lamp-bom'] = el('el-lamp-bom', 'bom', 'Parts list', 'v2', 'Active',
      ['buy', 'parts'], P, {
        countInTotal: { 'To buy': true, 'Ordered': true, 'Have': true, 'N/A': false, 'Optional': false },
        rows: [
          { item: 'E27 socket', qty: '1', price: 6.50, status: 'Have', link: '', note: 'From the parts bin' },
          { item: 'M3 × 8 mm screws', qty: '=inserts*2', price: 0.12, status: 'To buy', link: 'https://example.com/screws', note: 'Two per threaded insert' },
          { item: 'Threaded inserts M3', qty: '6', price: 0.35, status: 'Ordered', link: '', note: '' },
          { item: 'Inline dimmer', qty: '1', price: 9.99, status: 'To buy', link: '', note: '' },
          { item: 'PLA filament, black', qty: '1', price: 18.00, status: 'Have', link: '', note: 'Spool 3' },
          { item: 'Felt pads', qty: '4', price: 0.50, status: 'Optional', link: '', note: 'Only if it slides' }
        ]
      }, 'Screw quantity is a formula: =inserts*2 from the Lamp dimensions table.');
    E['el-lamp-dims'] = el('el-lamp-dims', 'measurement', 'Lamp dimensions', 'v2', 'Active',
      ['dimensions'], P, {
        rows: [
          { name: 'base_width', value: '120', unit: 'mm', note: 'Drives the v2 enclosure dimension stamp' },
          { name: 'base_depth', value: '90', unit: 'mm', note: '' },
          { name: 'inserts', value: '6', unit: '', note: 'Threaded inserts in the base' },
          { name: 'wall', value: '2.4', unit: 'mm', note: 'Enclosure wall thickness' },
          { name: 'shade_clearance', value: 'base_width/8', unit: 'mm', note: 'Bulb clearance, derived' }
        ]
      });
    E['el-lamp-checklist'] = el('el-lamp-checklist', 'checklist', 'Build checklist', 'v2', 'Active',
      ['build'], P, {
        items: [
          { text: 'Print the v2 enclosure', done: false, refs: ['el-enclosure-v2'] },
          { text: 'Fit threaded inserts', done: false, refs: [] },
          { text: 'Wire socket and dimmer', done: true, refs: [] },
          { text: 'Test shade clearance against the dimensions', done: false, refs: ['el-lamp-dims'] }
        ]
      });
    E['el-lamp-timeline'] = el('el-lamp-timeline', 'timeline', 'Build log', 'v2', 'Active',
      ['log'], P, {
        entries: [
          { date: '2026-11-21', time: '09:00', text: 'Started the v1 print', refs: [] },
          { date: '2026-11-21', time: '14:30', text: 'Shade model finished — check the fit', refs: ['el-lamp-model'] },
          { date: '2026-11-22', time: '', text: 'v1 base too narrow; v2 sketch started', refs: ['el-enclosure-v2'] }
        ]
      });
    E['el-lamp-model'] = el('el-lamp-model', 'model3d', 'Lamp shade model', 'v1', 'Draft',
      ['3d', 'print'], P, {
        fileName: 'lamp-shade.stl', fileSize: 0, assetFile: null, dataUrl: null,
        note: 'Sample entry — import the real STL with the picker to view it here.'
      }, 'Shade as modelled; hand off to the slicer when ready.');
    E['el-lamp-link'] = el('el-lamp-link', 'link', 'Dimmer wiring guide', 'v1', 'Active',
      ['reference'], P, { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', note: 'Wiring section starts halfway through.' });
    E['el-lamp-code'] = el('el-lamp-code', 'code', 'Dimmer test sketch', 'v1', 'Draft',
      ['arduino'], P, {
        language: 'arduino',
        code: [
          '// Desk lamp touch dimmer — ESP32 test sketch',
          '// Tap the brass strip to toggle, hold to fade up/down.',
          '// LED strip is driven by PWM on GPIO 25; touch on GPIO 4 (T0).',
          '',
          '#include <Arduino.h>',
          '',
          'const int LED_PIN = 25;',
          'const int TOUCH_PIN = T0;      // GPIO 4, capacitive touch',
          'const int TOUCH_THRESHOLD = 40;',
          'const int FADE_STEP_MS = 12;',
          '',
          'int brightness = 0;            // 0..255',
          'int fadeDir = 1;               // +1 fading up, -1 fading down',
          'bool lampOn = false;',
          'unsigned long touchStart = 0;',
          'bool touching = false;',
          '',
          'void setBrightness(int b) {',
          '  brightness = constrain(b, 0, 255);',
          '  analogWrite(LED_PIN, brightness);',
          '}',
          '',
          'void setup() {',
          '  Serial.begin(115200);',
          '  pinMode(LED_PIN, OUTPUT);',
          '  setBrightness(0);',
          '  Serial.println("Lamp dimmer ready");',
          '}',
          '',
          'void loop() {',
          '  int reading = touchRead(TOUCH_PIN);',
          '  bool nowTouching = reading < TOUCH_THRESHOLD;',
          '',
          '  if (nowTouching && !touching) {',
          '    touching = true;',
          '    touchStart = millis();',
          '  }',
          '',
          '  if (nowTouching && millis() - touchStart > 350) {',
          '    // Holding: fade, reversing at the ends.',
          '    setBrightness(brightness + fadeDir * 2);',
          '    if (brightness >= 255 || brightness <= 0) fadeDir = -fadeDir;',
          '    lampOn = brightness > 0;',
          '    delay(FADE_STEP_MS);',
          '  }',
          '',
          '  if (!nowTouching && touching) {',
          '    touching = false;',
          '    if (millis() - touchStart <= 350) {',
          '      // Short tap: toggle on/off, restoring the last level.',
          '      lampOn = !lampOn;',
          '      setBrightness(lampOn ? 180 : 0);',
          '      Serial.println(lampOn ? "Lamp on" : "Lamp off");',
          '    }',
          '  }',
          '',
          '  delay(10);',
          '}'
        ].join('\n')
      });
    E['el-lamp-ref'] = el('el-lamp-ref', 'reference', 'E27 socket datasheet notes', 'v1', 'Active',
      ['datasheet'], P, {
        url: '', text: 'Rated 250 V / 4 A. Max bulb 60 W incandescent; LED fine.\nTerminal screws take up to 1.5 mm² wire.'
      });
    E['el-lamp-asset'] = el('el-lamp-asset', 'asset', 'Shade print settings', 'v1', 'Active',
      ['print'], P, {
        fileName: 'shade-settings.txt', fileType: 'text/plain', fileSize: 68,
        assetFile: null,
        dataUrl: 'data:text/plain;base64,MyBwZXJpbWV0ZXJzLCAwLjQgbW0gbm96emxlLCAxNSUgaW5maWxsLCBzdXBwb3J0cyBvbmx5IG9uIHRoZSBsaXAu'
      }, 'Settings that worked for the shade print.');

    /* ---- loose ideas ---- */
    E['idea-shelf-dims'] = el('idea-shelf-dims', 'measurement', 'Shelf measurements', 'v1', 'Draft',
      ['shelf'], 'idea', {
        rows: [
          { name: 'gap', value: '2', unit: 'mm', note: 'Clearance between shelf boards' },
          { name: 'double_gap', value: 'gap*2', unit: 'mm', note: 'Both sides together' },
          { name: 'board', value: '180', unit: 'mm', note: '' },
          { name: 'total_run', value: 'board*4 + double_gap*3', unit: 'mm', note: 'Four boards, three gaps' }
        ]
      }, 'For the workshop shelf run.');
    E['idea-clock-note'] = el('idea-clock-note', 'note', 'Gift idea — desk clock', 'v1', 'Draft',
      ['gift'], 'idea', { text: 'Small clock for the desk: printed case, cheap movement, the lamp base shape scaled down would work.' });
    E['idea-kite-sketch'] = el('idea-kite-sketch', 'sketch', 'Kite brake doodle', 'v1', 'Draft',
      ['kite'], 'idea', {
        template: 'dots', scaleMode: 'NTS', pxPerMm: 3,
        titleBlock: { sheet: 'Doodle', scale: 'NTS', rev: '' },
        activeLayerId: 'lay-1',
        layers: [{ id: 'lay-1', name: 'Sketch', visible: true, locked: false, items: [
          stroke([[50, 120], [90, 60], [130, 120], [90, 100], [50, 120]], 2),
          { kind: 'label', x: 56, y: 140, text: 'TOP' }
        ] }]
      });
    E['idea-bambu-link'] = el('idea-bambu-link', 'link', 'Bambu Studio wiki', 'v1', 'Draft',
      ['3d'], 'idea', { url: 'https://wiki.bambulab.com/en/software/bambu-studio', note: 'Support settings page is the useful part.' });
    E['idea-blink-code'] = el('idea-blink-code', 'code', 'Blink test', 'v1', 'Draft',
      ['test'], 'idea', {
        language: 'arduino',
        code: 'void setup() { pinMode(LED_BUILTIN, OUTPUT); }\nvoid loop() { digitalWrite(LED_BUILTIN, HIGH); delay(500); digitalWrite(LED_BUILTIN, LOW); delay(500); }'
      });

    ws.browserDests = [
      { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', label: 'Sample video' },
      { url: 'https://wiki.bambulab.com/en/software/bambu-studio', label: 'Bambu Studio wiki' }
    ];
    ws.browserNotes = {};
    ws.browserNotes['https://www.youtube.com/watch?v=dQw4w9WgXcQ'] = [
      { at: D, ts: '1:24', text: 'Wiring order shown here.' }
    ];
    ws.browserNotes['https://wiki.bambulab.com/en/software/bambu-studio'] = [
      { at: D, ts: '', text: 'Support settings are under the Strength tab.' }
    ];
    return ws;
  }
  global.MPSample = { build: build };
})(typeof window !== 'undefined' ? window : globalThis);
