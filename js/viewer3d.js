/* Maker Place — small 3D viewer on vendored Three.js (r128 UMD).
   Supports STL and OBJ via the vendored loaders, 3MF by unzipping the
   model XML with JSZip, and STEP only as a stored file (no preview). */
(function (global) {
  'use strict';

  function parse3MF(arrayBuffer) {
    return global.JSZip.loadAsync(arrayBuffer).then(function (zip) {
      var name = Object.keys(zip.files).filter(function (n) {
        return /3dmodel\.model$/i.test(n);
      })[0] || Object.keys(zip.files).filter(function (n) { return /\.model$/i.test(n); })[0];
      if (!name) throw new Error('No model file inside 3MF');
      return zip.files[name].async('text');
    }).then(function (xmlText) {
      var doc = new DOMParser().parseFromString(xmlText, 'application/xml');
      var verts = doc.getElementsByTagName('vertex');
      var tris = doc.getElementsByTagName('triangle');
      if (!verts.length || !tris.length) throw new Error('No mesh in 3MF');
      var pos = new Float32Array(tris.length * 9);
      for (var i = 0; i < tris.length; i++) {
        var t = tris[i];
        [t.getAttribute('v1'), t.getAttribute('v2'), t.getAttribute('v3')].forEach(function (vi, k) {
          var v = verts[parseInt(vi, 10)];
          pos[i * 9 + k * 3] = parseFloat(v.getAttribute('x'));
          pos[i * 9 + k * 3 + 1] = parseFloat(v.getAttribute('y'));
          pos[i * 9 + k * 3 + 2] = parseFloat(v.getAttribute('z'));
        });
      }
      var g = new global.THREE.BufferGeometry();
      g.setAttribute('position', new global.THREE.BufferAttribute(pos, 3));
      g.computeVertexNormals();
      return g;
    });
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
    var ext = (fileName.split('.').pop() || '').toLowerCase();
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
      if (ext === 'stl') {
        var geo = new THREE.STLLoader().parse(buf);
        return addMesh(new THREE.Mesh(geo, mat));
      }
      if (ext === 'obj') {
        var text = new TextDecoder().decode(buf);
        var obj = new THREE.OBJLoader().parse(text);
        obj.traverse(function (c) { if (c.isMesh) c.material = mat; });
        return addMesh(obj);
      }
      if (ext === '3mf') {
        return parse3MF(buf).then(function (g) { return addMesh(new THREE.Mesh(g, mat)); });
      }
      throw new Error('Unsupported model type: ' + ext);
    });
  }

  global.MPViewer3D = { mount: mount };
})(window);
