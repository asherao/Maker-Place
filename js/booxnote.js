/* Maker Place — BOOX Notes (.note) import parser (web 1.10.0).
 *
 * A .note export is a zip archive rooted at <noteId>/:
 *   note/pb/note_info            protobuf: title, pen config JSON,
 *                                canvas/background/device JSON,
 *                                pageNameList JSON (page order)
 *   pageModel/pb/<uuid>          protobuf: per-page layer list + dims
 *   shape/<pageId>#<doc>#<ts>.zip nested zip -> protobuf, one repeated
 *                                field-1 submessage per shape (pen type,
 *                                colour, width, bbox, layer, pen config)
 *   point/<pageId>/<pageId>#<doc>#points
 *                                binary stroke points: 76-byte header,
 *                                per-stroke 4-byte pad + 16-byte records
 *                                (x/y f32 BE, tilt bytes, pressure u16
 *                                BE 0..4095, cumulative ms u32 BE), then
 *                                a 44-byte-per-stroke index keyed by the
 *                                shape UUID, index offset in the last
 *                                4 bytes (BE).
 *   template/json/<pageId>.template_json + note/templateRes/*.svg
 *                                page template (SVG embedded in the file)
 *   resource/content/*           embedded resources (backgrounds/images)
 *   stash/**                     undo history — ignored (erased strokes
 *                                must not resurrect; points with no shape
 *                                record are skipped for the same reason)
 *
 * The format is undocumented; structure cross-checked against the
 * owner's NoteAir3C sample (Notebook-16) and community format notes
 * (inkterop). Everything is defensive: unknown fields are skipped,
 * per-shape failures become warnings, and only a file with no
 * recognisable note root (or no pages) is a hard error.
 *
 * parse(data, JSZipCtor) -> Promise<{
 *   notes: [{ noteId, title, device, pages: [{ pageId, width, height,
 *     layers: [{id, lock, show}], templateSvg, templateName,
 *     shapes: [{ uuid, penType, colorARGB, fillARGB, width, bbox,
 *       layerId, created, text, geojson, penConfig, lineStyle,
 *       points: [{x, y, pressure, tiltX, tiltY, t}] }] }] }],
 *   warnings: [string]
 * }>
 * data: ArrayBuffer / Uint8Array / Blob / File (whatever JSZip eats).
 */
(function (root) {
  'use strict';

  /* ---------- tiny protobuf reader (wire types 0/1/2/5) ---------- */
  function readVarint(b, p) {
    var result = 0, shift = 0, byte;
    // Values can exceed 2^53 only for sign-extended int64 colours;
    // accumulate with BigInt when available, else lose low bits of
    // huge values (colours are masked to u32 by the caller via the
    // low-word path below, so keep the low 32 bits exactly).
    var low = 0;
    do {
      if (p >= b.length) throw new Error('truncated varint');
      byte = b[p++];
      if (shift < 32) {
        low = (low | ((byte & 0x7f) << shift)) >>> 0;
        if (shift === 28) {
          // bits 28..34: keep only the low 4 in `low`
          low = (low & 0x0fffffff) | (((byte & 0x0f) << 28) >>> 0);
          low = low >>> 0;
        }
      }
      result += (byte & 0x7f) * Math.pow(2, shift);
      shift += 7;
    } while (byte & 0x80);
    return { value: result, low32: low >>> 0, next: p };
  }

  /* Decode one protobuf message into { fieldNo: [values] } where a
     value is { wt, num } for varint/fixed, { wt, bytes } for
     length-delimited. Throws on structural nonsense; callers catch. */
  function decodeProto(bytes) {
    var out = {}, p = 0, b = bytes;
    var dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    while (p < b.length) {
      var tag = readVarint(b, p); p = tag.next;
      var field = Math.floor(tag.value / 8), wt = tag.value % 8;
      if (field <= 0 || field > 100000) throw new Error('bad field ' + field);
      var v;
      if (wt === 0) {
        var r = readVarint(b, p); p = r.next;
        v = { wt: wt, num: r.value, low32: r.low32 };
      } else if (wt === 1) {
        if (p + 8 > b.length) throw new Error('truncated fixed64');
        v = { wt: wt, num: dv.getFloat64(p, true) }; p += 8;
      } else if (wt === 5) {
        if (p + 4 > b.length) throw new Error('truncated fixed32');
        v = { wt: wt, num: dv.getFloat32(p, true) }; p += 4;
      } else if (wt === 2) {
        var lr = readVarint(b, p); p = lr.next;
        var n = lr.value;
        if (n < 0 || p + n > b.length) throw new Error('truncated bytes field');
        v = { wt: wt, bytes: b.subarray(p, p + n) }; p += n;
      } else {
        throw new Error('unsupported wire type ' + wt);
      }
      (out[field] = out[field] || []).push(v);
    }
    return out;
  }

  function utf8(bytes) {
    try {
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    } catch (e) {
      var s = '';
      for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
      return s;
    }
  }
  function fieldStr(msg, n) {
    var v = msg && msg[n] && msg[n][0];
    return v && v.bytes ? utf8(v.bytes) : null;
  }
  function fieldNum(msg, n, dflt) {
    var v = msg && msg[n] && msg[n][0];
    return v && typeof v.num === 'number' ? v.num : (dflt === undefined ? null : dflt);
  }
  function fieldJson(msg, n) {
    var s = fieldStr(msg, n);
    if (!s) return null;
    try { return JSON.parse(s); } catch (e) { return null; }
  }
  /* Unwrap a message whose every top-level field is field 1
     (note_info and shape docs wrap their payload that way). */
  function unwrap(msg) {
    var keys = Object.keys(msg);
    if (keys.length === 1 && keys[0] === '1' &&
        msg[1].every(function (v) { return !!v.bytes; })) {
      return msg[1].map(function (v) { return decodeProto(v.bytes); });
    }
    return [msg];
  }

  /* ---------- #points blob ---------- */
  function parsePointsBlob(b, warnings) {
    // Returns { shapeUuid: [{x,y,pressure,tiltX,tiltY,t}] }
    var out = {};
    if (!b || b.length < 80) return out;
    var dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    var indexAt = dv.getUint32(b.length - 4, false); // big-endian
    if (indexAt < 76 || indexAt > b.length - 4) {
      warnings.push('points index offset out of range; stroke points skipped');
      return out;
    }
    var count = Math.floor((b.length - 4 - indexAt) / 44);
    for (var e = 0; e < count; e++) {
      var at = indexAt + e * 44;
      var uuid = utf8(b.subarray(at, at + 36)).trim();
      var off = dv.getUint32(at + 36, false);
      var size = dv.getUint32(at + 40, false);
      if (!uuid || off < 76 || off + size > b.length || size < 4) {
        warnings.push('points index entry skipped (bad offset/size)');
        continue;
      }
      var n = Math.floor((size - 4) / 16);
      var pts = [];
      for (var i = 0; i < n; i++) {
        var r = off + 4 + i * 16;
        pts.push({
          x: dv.getFloat32(r, false),
          y: dv.getFloat32(r + 4, false),
          tiltX: b[r + 8], tiltY: b[r + 9],
          pressure: dv.getUint16(r + 10, false),
          t: dv.getUint32(r + 12, false)
        });
      }
      out[uuid] = pts;
    }
    return out;
  }

  /* Legacy field-25 point list: 4-byte header + 16-byte records. */
  function parseLegacyPoints(b) {
    var pts = [];
    if (!b || b.length < 20) return pts;
    var dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    var n = Math.floor((b.length - 4) / 16);
    for (var i = 0; i < n; i++) {
      var r = 4 + i * 16;
      pts.push({
        x: dv.getFloat32(r, false), y: dv.getFloat32(r + 4, false),
        tiltX: b[r + 8], tiltY: b[r + 9],
        pressure: dv.getUint16(r + 10, false),
        t: dv.getUint32(r + 12, false)
      });
    }
    return pts;
  }

  function parseShape(msg) {
    var penConfig = fieldJson(msg, 11);
    // Field 14 (inserted image, pen 19): JSON with localPath pointing
    // at resource/data/<file> inside the archive.
    var resInfo = fieldJson(msg, 14);
    var resourceName = null;
    if (resInfo && resInfo.localPath) {
      resourceName = String(resInfo.localPath).split('/').pop() || null;
    }
    // Field 20 geo shapes: {featureCollection: "<json string>"}.
    var geo = fieldJson(msg, 20);
    if (geo && typeof geo.featureCollection === 'string') {
      try { geo = JSON.parse(geo.featureCollection); } catch (e) { /* keep raw */ }
    }
    var colorV = msg[4] && msg[4][0];
    var fillV = msg[23] && msg[23][0];
    return {
      uuid: fieldStr(msg, 1) || '',
      created: fieldNum(msg, 2, 0),
      modified: fieldNum(msg, 3, 0),
      // ARGB, sign-extended int64 on the wire: low32 is exact.
      colorARGB: colorV ? (colorV.low32 >>> 0) : 0xff000000,
      width: fieldNum(msg, 5, 0) || 0,
      layerId: fieldNum(msg, 6, 0) || 0,
      bbox: fieldJson(msg, 7),
      transform: fieldJson(msg, 8),
      text: fieldStr(msg, 10),
      richText: fieldStr(msg, 22),
      penConfig: penConfig,
      penType: fieldNum(msg, 12, -1),
      pointsDocId: fieldStr(msg, 16),
      lineStyle: fieldJson(msg, 17),
      geojson: geo,
      resourceName: resourceName,
      fillARGB: fillV ? (fillV.low32 >>> 0) : null,
      legacyPoints: msg[25] && msg[25][0] && msg[25][0].bytes
        ? parseLegacyPoints(msg[25][0].bytes) : null,
      points: null
    };
  }

  function applyTransform(shape) {
    var tr = shape.transform;
    var vals = tr && (Array.isArray(tr) ? tr : tr.values);
    if (!vals || vals.length < 6 || !shape.points) return;
    var a = vals[0], bb = vals[1], tx = vals[2],
        c = vals[3], d = vals[4], ty = vals[5];
    if (a === 1 && bb === 0 && c === 0 && d === 1 && tx === 0 && ty === 0) return;
    shape.points = shape.points.map(function (p) {
      return {
        x: a * p.x + bb * p.y + tx,
        y: c * p.x + d * p.y + ty,
        pressure: p.pressure, tiltX: p.tiltX, tiltY: p.tiltY, t: p.t
      };
    });
    var axisScale = (Math.abs(a) + Math.abs(d)) / 2;
    if (axisScale > 0) shape.width = shape.width * axisScale;
  }

  function parse(data, JSZipCtor) {
    var Zip = JSZipCtor || root.JSZip;
    if (!Zip) return Promise.reject(new Error('JSZip unavailable'));
    var warnings = [];
    return Zip.loadAsync(data).then(function (zip) {
      var names = Object.keys(zip.files).filter(function (n) {
        return !zip.files[n].dir;
      });
      // Note roots: <noteId>/note/pb/note_info (or bare note/pb/...).
      var roots = [];
      names.forEach(function (n) {
        var m = /^(.*?)note\/pb\/note_info$/.exec(n);
        if (m && roots.indexOf(m[1]) < 0) roots.push(m[1]);
      });
      if (!roots.length) {
        throw new Error('not a BOOX .note file (no note_info found)');
      }
      function readBytes(name) {
        var f = zip.files[name];
        return f ? f.async('uint8array') : Promise.resolve(null);
      }
      function readText(name) {
        var f = zip.files[name];
        return f ? f.async('string') : Promise.resolve(null);
      }

      function parseNote(rootPrefix) {
        var note = { noteId: rootPrefix.replace(/\/$/, ''), title: '',
          device: null, pages: [], warnings: [] };
        return readBytes(rootPrefix + 'note/pb/note_info').then(function (infoBytes) {
          var info = unwrap(decodeProto(infoBytes))[0];
          note.noteId = fieldStr(info, 1) || note.noteId;
          note.title = fieldStr(info, 6) || 'Boox note';
          note.penConfig = fieldJson(info, 11);
          var canvas = fieldJson(info, 12) || {};
          var background = fieldJson(info, 13) || {};
          var device = fieldJson(info, 14);
          note.device = device && device.deviceName || null;
          var pageList = fieldJson(info, 20);
          var pageIds = (pageList && pageList.pageNameList) || [];
          var pageInfoMap = canvas.pageInfoMap || {};
          var pageBgMap = background.pageBKGroundMap || {};
          if (!pageIds.length) pageIds = Object.keys(pageInfoMap);
          if (!pageIds.length) throw new Error('note has no pages');

          // pageModel: layer lists + dims per page.
          var pageModels = {};
          var pmNames = names.filter(function (n) {
            return n.indexOf(rootPrefix + 'pageModel/pb/') === 0;
          });
          var chain = Promise.resolve();
          pmNames.forEach(function (n) {
            chain = chain.then(function () {
              return readBytes(n).then(function (b) {
                if (!b) return;
                try {
                  unwrap(decodeProto(b)).forEach(function (pm) {
                    var pid = fieldStr(pm, 1);
                    if (!pid) return;
                    var layers = fieldJson(pm, 2);
                    pageModels[pid] = {
                      layers: (layers && layers.layerList) || null,
                      dims: fieldJson(pm, 7)
                    };
                  });
                } catch (e) {
                  note.warnings.push('pageModel unreadable: ' + e.message);
                }
              });
            });
          });

          // Embedded image resources (inserted images, pen 19):
          // resource/data/<file>, referenced by shape field 14.
          note.resources = {};
          names.filter(function (n) {
            return n.indexOf(rootPrefix + 'resource/data/') === 0 &&
              /\.(jpe?g|png|gif|webp|bmp)$/i.test(n);
          }).forEach(function (n) {
            chain = chain.then(function () {
              return readBytes(n).then(function (b) {
                if (!b) return;
                var ext = n.split('.').pop().toLowerCase();
                note.resources[n.split('/').pop()] = {
                  bytes: b,
                  mime: ext === 'jpg' ? 'image/jpeg' : 'image/' + ext
                };
              });
            });
          });

          return chain.then(function () {
            var pageChain = Promise.resolve();
            pageIds.forEach(function (pageId, pageIndex) {
              pageChain = pageChain.then(function () {
                return parsePage(pageId, pageIndex);
              });
            });
            return pageChain;
          });

          function parsePage(pageId, pageIndex) {
            var info2 = pageInfoMap[pageId] || {};
            var model = pageModels[pageId] || {};
            var dims = model.dims || {};
            var page = {
              pageId: pageId, index: pageIndex,
              width: info2.width || (dims.right - dims.left) ||
                fieldNum(info, 22, 1860),
              height: info2.height || (dims.bottom - dims.top) ||
                fieldNum(info, 23, 2480),
              layers: model.layers || info2.layerList ||
                [{ id: 0, lock: false, show: true }],
              backgroundTitle: (pageBgMap[pageId] || {}).title || null,
              templateSvg: null, templateName: null,
              shapes: []
            };
            note.pages.push(page);

            // Template SVG, resolved PER PAGE from this page's own
            // template_json only (battery test, web 1.10.0): the old
            // scan-any-svg fallback stamped the notebook dots onto
            // blank pages. Three shapes seen on NoteAir3C:
            //   imageAttr.relativePath present -> that embedded svg
            //   resourceAttr name only (no imageAttr) -> same template,
            //     svg under note/templateRes/ or resource/content/
            //   resourceAttr names empty -> Blank template, no svg
            var tplChain = readText(
              rootPrefix + 'template/json/' + pageId + '.template_json'
            ).then(function (tj) {
              var candidates = [];
              if (tj) {
                try {
                  var parsed = JSON.parse(tj);
                  var props = parsed.properties || {};
                  var rel = props.imageAttr &&
                    props.imageAttr.relativePath;
                  var resName = props.resourceAttr &&
                    (props.resourceAttr.assetsResName ||
                     props.resourceAttr.resName);
                  if (rel) {
                    candidates.push(rootPrefix + rel);
                  } else if (resName) {
                    candidates.push(rootPrefix + 'note/templateRes/' +
                      resName + '.svg');
                    candidates.push(rootPrefix + 'resource/content/' +
                      resName + '.svg');
                  } else {
                    page.templateBlank = true;
                  }
                } catch (e) { /* unreadable json: no template */ }
              }
              var tryNext = function (i) {
                if (i >= candidates.length) return Promise.resolve();
                return readText(candidates[i]).then(function (svg) {
                  if (svg && svg.indexOf('<svg') >= 0) {
                    page.templateSvg = svg;
                    page.templateName =
                      candidates[i].split('/').pop();
                    return null;
                  }
                  return tryNext(i + 1);
                });
              };
              return tryNext(0);
            }).catch(function () { /* template is optional */ });

            // Shapes for this page.
            var shapeNames = names.filter(function (n) {
              return n.indexOf(rootPrefix + 'shape/' + pageId + '#') === 0;
            });
            var shapes = [];
            var shapeChain = Promise.resolve();
            shapeNames.forEach(function (n) {
              shapeChain = shapeChain.then(function () {
                var docs = [];
                return readBytes(n).then(function (b) {
                  if (!b) return;
                  if (/\.zip$/i.test(n)) {
                    return Zip.loadAsync(b).then(function (inner) {
                      var innerChain = Promise.resolve();
                      Object.keys(inner.files).forEach(function (iname) {
                        if (inner.files[iname].dir) return;
                        innerChain = innerChain.then(function () {
                          return inner.files[iname].async('uint8array')
                            .then(function (ib) { docs.push(ib); });
                        });
                      });
                      return innerChain;
                    });
                  }
                  docs.push(b);
                  return null;
                }).then(function () {
                  docs.forEach(function (doc) {
                    try {
                      unwrap(decodeProto(doc)).forEach(function (msg) {
                        shapes.push(parseShape(msg));
                      });
                    } catch (e) {
                      note.warnings.push('shape doc unreadable: ' + e.message);
                    }
                  });
                }).catch(function (e) {
                  note.warnings.push('shape file unreadable: ' + e.message);
                });
              });
            });

            // Points for this page (may be several #points blobs).
            var pointNames = names.filter(function (n) {
              return n.indexOf(rootPrefix + 'point/' + pageId + '/') === 0 &&
                /#points$/.test(n);
            });
            var pointsByUuid = {};
            var pointChain = Promise.resolve();
            pointNames.forEach(function (n) {
              pointChain = pointChain.then(function () {
                return readBytes(n).then(function (b) {
                  if (!b) return;
                  var got = parsePointsBlob(b, note.warnings);
                  Object.keys(got).forEach(function (u) {
                    pointsByUuid[u] = got[u];
                  });
                });
              });
            });

            return tplChain.then(function () { return shapeChain; })
              .then(function () { return pointChain; })
              .then(function () {
                var matched = {};
                shapes.forEach(function (sh) {
                  if (pointsByUuid[sh.uuid]) {
                    sh.points = pointsByUuid[sh.uuid];
                    matched[sh.uuid] = true;
                  } else if (sh.legacyPoints) {
                    sh.points = sh.legacyPoints;
                  }
                  delete sh.legacyPoints;
                  applyTransform(sh);
                });
                var orphans = Object.keys(pointsByUuid).filter(function (u) {
                  return !matched[u];
                }).length;
                if (orphans) {
                  // Erased strokes can leave points behind; importing
                  // them would resurrect deleted ink, so skip + say so.
                  note.warnings.push(orphans +
                    ' orphan stroke(s) skipped (points with no shape ' +
                    'record — likely erased ink)');
                }
                // Z-order: layer order, then created time.
                var layerOrder = {};
                page.layers.forEach(function (l, i) { layerOrder[l.id] = i; });
                shapes.sort(function (a, b2) {
                  var la = layerOrder[a.layerId] === undefined ? 99 : layerOrder[a.layerId];
                  var lb = layerOrder[b2.layerId] === undefined ? 99 : layerOrder[b2.layerId];
                  if (la !== lb) return la - lb;
                  return (a.created || 0) - (b2.created || 0);
                });
                page.shapes = shapes;
              });
          }
        }).then(function () { return note; });
      }

      var notes = [];
      var chain = Promise.resolve();
      roots.forEach(function (r) {
        chain = chain.then(function () {
          return parseNote(r).then(function (note) {
            notes.push(note);
            warnings = warnings.concat(note.warnings || []);
          });
        });
      });
      return chain.then(function () {
        if (!notes.length) throw new Error('no readable notes in file');
        return { notes: notes, warnings: warnings };
      });
    });
  }

  var api = { parse: parse, _decodeProto: decodeProto,
    _parsePointsBlob: parsePointsBlob };
  root.MPBooxNote = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
