/* Maker Place — small 3D viewer on vendored Three.js (r128 UMD).
   Supports STL and OBJ via the vendored loaders, 3MF by unzipping the
   model XML with JSZip, and STEP only as a stored file (no preview). */
(function (global) {
  'use strict';

  function geometryFromModelXml(xmlText) {
    var doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) return null;
    function byTag(tag) {
      var list = doc.getElementsByTagName(tag);
      if (!list.length && doc.getElementsByTagNameNS) {
        list = doc.getElementsByTagNameNS('*', tag);
      }
      return list;
    }
    var verts = byTag('vertex');
    var tris = byTag('triangle');
    if (!verts.length || !tris.length) return null;
    var pos = new Float32Array(tris.length * 9);
    for (var i = 0; i < tris.length; i++) {
      var t = tris[i];
      [t.getAttribute('v1'), t.getAttribute('v2'), t.getAttribute('v3')].forEach(function (vi, k) {
        var v = verts[parseInt(vi, 10)];
        if (!v) return;
        pos[i * 9 + k * 3] = parseFloat(v.getAttribute('x'));
        pos[i * 9 + k * 3 + 1] = parseFloat(v.getAttribute('y'));
        pos[i * 9 + k * 3 + 2] = parseFloat(v.getAttribute('z'));
      });
    }
    var g = new global.THREE.BufferGeometry();
    g.setAttribute('position', new global.THREE.BufferAttribute(pos, 3));
    g.computeVertexNormals();
    return g;
  }

  /* A 3MF is a zip of XML parts. Slicers such as Bambu Studio keep the main
     3D/3dmodel.model as a table of contents and put the actual mesh in
     component parts (e.g. 3D/Objects/object_1.model), so every .model part
     is tried until one yields triangles. */
  function parse3MF(arrayBuffer) {
    return global.JSZip.loadAsync(arrayBuffer).then(function (zip) {
      var names = Object.keys(zip.files).filter(function (n) { return /\.model$/i.test(n); });
      names.sort(function (a, b) {
        var am = /3dmodel\.model$/i.test(a) ? 0 : 1, bm = /3dmodel\.model$/i.test(b) ? 0 : 1;
        return am - bm;
      });
      if (!names.length) throw new Error('3MF: no .model file inside this 3MF zip');
      var chain = Promise.resolve(null);
      names.forEach(function (name) {
        chain = chain.then(function (geo) {
          if (geo) return geo;
          return zip.files[name].async('text').then(function (xmlText) {
            return geometryFromModelXml(xmlText);
          }).catch(function () { return null; });
        });
      });
      return chain.then(function (geo) {
        if (!geo) throw new Error('3MF: no mesh (vertex/triangle data) found in any .model part of this 3MF');
        return geo;
      });
    }).catch(function (err) {
      if (/^3MF:/.test(err.message)) throw err;
      throw new Error('3MF: could not read the zip container (' + err.message + ')');
    });
  }

  function looksLikeZip(buf) {
    var b = new Uint8Array(buf.slice(0, 4));
    return b.length === 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
  }
  function looksLikeSTL(buf) {
    var head = new TextDecoder().decode(buf.slice(0, 5)).toLowerCase();
    if (head === 'solid') return true;
    if (buf.byteLength >= 84) {
      var n = new DataView(buf).getUint32(80, true);
      if (84 + n * 50 === buf.byteLength) return true;
    }
    return false;
  }

  function frameObject(camera, controls, obj) {
    var box = new global.THREE.Box3().setFromObject(obj);
    var center = box.getCenter(new global.THREE.Vector3());
    var size = box.getSize(new global.THREE.Vector3());
    var maxDim = Math.max(size.x, size.y, size.z) || 10;
    obj.position.sub(center);
    camera.position.set(maxDim * 1.2, maxDim * 0.9, maxDim * 1.4);
    camera.near = maxDim / 100; camera.far = maxDim * 100;
    camera.updateProjectionMatrix();
    controls.target.set(0, 0, 0);
    controls.update();
  }

  /* mount(container, blob, fileName) -> Promise<{snapshot(cb), dispose()}> */
  function mount(container, blob, fileName) {
    var THREE = global.THREE;
    if (!THREE) return Promise.reject(new Error('3D library not loaded'));
    var ext = (String(fileName || '').split('.').pop() || '').toLowerCase().trim();
    if (ext === 'step' || ext === 'stp') {
      return Promise.resolve({ step: true, snapshot: function (cb) { cb(null); }, dispose: function () {} });
    }
    container.innerHTML = '';
    var renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(container.clientWidth || 600, container.clientHeight || 400);
    container.appendChild(renderer.domElement);
    var scene = new THREE.Scene();
    scene.background = new THREE.Color(0x2a2e35);
    var camera = new THREE.PerspectiveCamera(45,
      (container.clientWidth || 600) / (container.clientHeight || 400), 0.1, 10000);
    var controls = new THREE.OrbitControls(camera, renderer.domElement);
    scene.add(new THREE.AmbientLight(0xffffff, 0.55));
    var key = new THREE.DirectionalLight(0xffffff, 0.8);
    key.position.set(50, 80, 60); scene.add(key);
    var fill = new THREE.DirectionalLight(0xaac4ff, 0.35);
    fill.position.set(-60, -20, -40); scene.add(fill);
    var mat = new THREE.MeshStandardMaterial({ color: 0x9db8dd, metalness: 0.1, roughness: 0.65, flatShading: true });
    var raf = 0, disposed = false;
    function loop() {
      if (disposed) return;
      raf = requestAnimationFrame(loop);
      controls.update();
      renderer.render(scene, camera);
    }
    function addMesh(obj) {
      scene.add(obj);
      frameObject(camera, controls, obj);
      loop();
      return {
        snapshot: function (cb) {
          renderer.render(scene, camera);
          if (renderer.domElement.toBlob) renderer.domElement.toBlob(cb, 'image/png');
          else cb(null);
        },
        dispose: function () {
          disposed = true; cancelAnimationFrame(raf);
          controls.dispose(); renderer.dispose();
          if (renderer.domElement.parentNode) renderer.domElement.parentNode.removeChild(renderer.domElement);
        }
      };
    }
    return blob.arrayBuffer().then(function (buf) {
      /* Dispatch strictly by file extension. If the name carries no usable
         extension, sniff the content instead: a zip container is a 3MF,
         STL has its own recognisable shape. (A misnamed file used to fall
         into whichever parser the stale name suggested and fail with a
         misleading message.) */
      var kind = ext;
      if (kind !== 'stl' && kind !== 'obj' && kind !== '3mf') {
        if (looksLikeZip(buf)) kind = '3mf';
        else if (looksLikeSTL(buf)) kind = 'stl';
      } else if (kind === 'stl' && looksLikeZip(buf)) {
        kind = '3mf'; // named .stl but actually a zip container: it is a 3MF
      }
      if (kind === 'stl') {
        var geo;
        try {
          geo = new THREE.STLLoader().parse(buf);
        } catch (e) {
          throw new Error('STL: could not parse this file (' + e.message + ')');
        }
        if (!geo || !geo.getAttribute('position') || !geo.getAttribute('position').count) {
          throw new Error('STL: no triangles found in this file');
        }
        return addMesh(new THREE.Mesh(geo, mat));
      }
      if (kind === 'obj') {
        var text = new TextDecoder().decode(buf);
        var obj = new THREE.OBJLoader().parse(text);
        var meshes = 0;
        obj.traverse(function (c) { if (c.isMesh) { c.material = mat; meshes++; } });
        if (!meshes) throw new Error('OBJ: no meshes found in this file');
        return addMesh(obj);
      }
      if (kind === '3mf') {
        return parse3MF(buf).then(function (g) { return addMesh(new THREE.Mesh(g, mat)); });
      }
      throw new Error('Unsupported model type: "' + (ext || fileName) + '" — expected .stl, .obj, .3mf or .step');
    });
  }

  global.MPViewer3D = { mount: mount };
})(window);
