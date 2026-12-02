/* Miniature site objects for construction site layout: tower crane, site office trailer, dump
   truck, mobile crane, fence, gate, entrance sign and traffic cones.
   Each is built at real size in metres (ground at y = 0, centred, front facing +Z), from simple
   boxes and cylinders merged into one mesh per colour, so even dozens of them stay cheap to draw
   on a headset. Placed on a model, they take on the model's scale. */
(function () {
  const THREE = AFRAME.THREE;
  const TYPES = [
    { t: 'tower-crane', name: 'Tower crane', note: '50 m jib, 40 m under the hook' },
    { t: 'mobile-crane', name: 'Mobile crane', note: '4 axles, 30 m boom' },
    { t: 'trailer', name: 'Site office trailer', note: '12 x 3 m' },
    { t: 'truck', name: 'Dump truck', note: '8.5 m' },
    { t: 'fence', name: 'Fence', note: '6 m of temporary fence' },
    { t: 'gate', name: 'Gate', note: '6 m double gate' },
    { t: 'entrance', name: 'Entrance sign', note: 'Site entrance post and sign' },
    { t: 'cones', name: 'Traffic cones', note: 'A row of 5' }
  ];

  const C = {
    yellow: '#f2b705', steel: '#6b7179', dark: '#2a2d33', concrete: '#a3a39e', white: '#eceae4',
    glass: '#29435f', black: '#1b1c1f', red: '#c8372d', orange: '#ff6a13', galv: '#9aa3ab', tan: '#b49a6c'
  };

  // ---- a small builder: parts are collected per colour, then merged ----
  function Builder() {
    this.buckets = new Map();
    this.extra = [];
  }
  Builder.prototype.add = function (geo, color, matrix, opts) {
    const key = color + (opts && opts.see ? '|see' : '');
    if (!this.buckets.has(key)) this.buckets.set(key, { color, see: !!(opts && opts.see), geos: [] });
    const g = geo.clone();
    g.deleteAttribute('uv');
    g.applyMatrix4(matrix);
    this.buckets.get(key).geos.push(g);
    return this;
  };
  const M = (x, y, z, rx, ry, rz) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx || 0, ry || 0, rz || 0)), new THREE.Vector3(1, 1, 1));
  // box centred at (x, y, z)
  Builder.prototype.box = function (w, h, d, x, y, z, color, rot, opts) {
    return this.add(new THREE.BoxGeometry(w, h, d), color, M(x, y, z, rot && rot[0], rot && rot[1], rot && rot[2]), opts);
  };
  // square beam from point a to point b
  Builder.prototype.beam = function (a, b, t, color) {
    const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b);
    const dir = B.clone().sub(A), len = dir.length();
    if (len < 1e-4) return this;
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    const m = new THREE.Matrix4().compose(A.clone().add(B).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1));
    return this.add(new THREE.BoxGeometry(t, len, t), color, m);
  };
  Builder.prototype.cyl = function (rt, rb, h, x, y, z, color, seg, rot) {
    return this.add(new THREE.CylinderGeometry(rt, rb, h, seg || 12), color, M(x, y, z, rot && rot[0], rot && rot[1], rot && rot[2]));
  };
  // wheel lying across Z, centred at (x, r, z)
  Builder.prototype.wheel = function (r, w, x, z) {
    this.cyl(r, r, w, x, r, z, C.black, 14, [Math.PI / 2, 0, 0]);
    return this.cyl(r * 0.5, r * 0.5, w + 0.02, x, r, z, C.galv, 10, [Math.PI / 2, 0, 0]);
  };

  const mats = new Map();
  function mat(color, see) {
    const k = color + (see ? '|see' : '');
    if (!mats.has(k)) {
      const m = new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.05 });
      if (see) { m.transparent = true; m.opacity = 0.4; m.side = THREE.DoubleSide; m.depthWrite = false; }
      mats.set(k, m);
    }
    return mats.get(k);
  }
  function mergeGeos(list) {
    let nv = 0, ni = 0;
    list.forEach((g) => { nv += g.attributes.position.count; ni += g.index ? g.index.count : g.attributes.position.count; });
    const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3);
    const idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
    let ov = 0, oi = 0;
    list.forEach((g) => {
      pos.set(g.attributes.position.array, ov * 3);
      nor.set(g.attributes.normal.array, ov * 3);
      const n = g.attributes.position.count;
      if (g.index) { const a = g.index.array; for (let i = 0; i < a.length; i++) idx[oi + i] = a[i] + ov; oi += a.length; }
      else { for (let i = 0; i < n; i++) idx[oi + i] = ov + i; oi += n; }
      ov += n;
      g.dispose();
    });
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    out.setIndex(new THREE.BufferAttribute(idx, 1));
    out.computeBoundingBox(); out.computeBoundingSphere();
    return out;
  }
  Builder.prototype.done = function () {
    const group = new THREE.Group();
    for (const b of this.buckets.values()) {
      const mesh = new THREE.Mesh(mergeGeos(b.geos), mat(b.color, b.see));
      mesh.castShadow = !b.see; mesh.receiveShadow = true;
      group.add(mesh);
    }
    this.extra.forEach((m) => group.add(m));
    return group;
  };

  // ---- the objects ----
  function towerCrane() {
    const b = new Builder(), H = 40, a = 0.8, y = C.yellow;
    b.box(6, 1, 6, 0, 0.5, 0, C.concrete);
    for (const [x, z] of [[-a, -a], [a, -a], [a, a], [-a, a]]) b.box(0.22, H, 0.22, x, 1 + H / 2, z, y);
    for (let k = 0; k < H / 4; k++) {
      const y0 = 1 + k * 4, y1 = y0 + 4;
      for (const s of [-a, a]) {
        b.box(2 * a, 0.14, 0.14, 0, y0, s, y); b.box(0.14, 0.14, 2 * a, s, y0, 0, y);
        b.beam([-a, y0, s], [a, y1, s], 0.12, y); b.beam([s, y0, -a], [s, y1, a], 0.12, y);
      }
    }
    const top = 1 + H;
    b.box(2.6, 1, 2.6, 0, top + 0.5, 0, C.steel); // slewing ring
    b.box(2.2, 2.3, 2, 1.9, top + 1.6, 1.6, C.white); // cab
    b.box(0.05, 1.2, 1.7, 3.01, top + 1.9, 1.6, C.glass);
    // tower head
    const apex = [0, top + 9, 0];
    for (const [x, z] of [[-a, -a], [a, -a], [a, a], [-a, a]]) b.beam([x, top + 1, z], apex, 0.2, y);
    // jib (+X, 50 m): two bottom chords, one top chord, zig-zag lacing
    const J = 50, jy = top + 1.1, w = 0.75;
    b.box(J, 0.2, 0.2, J / 2 + 1, jy, -w, y); b.box(J, 0.2, 0.2, J / 2 + 1, jy, w, y); b.box(J, 0.2, 0.2, J / 2 + 1, jy + 1.5, 0, y);
    for (let x = 1; x < J; x += 2.5) {
      b.beam([x, jy, -w], [x + 1.25, jy + 1.5, 0], 0.1, y); b.beam([x + 1.25, jy + 1.5, 0], [x + 2.5, jy, -w], 0.1, y);
      b.beam([x, jy, w], [x + 1.25, jy + 1.5, 0], 0.1, y); b.beam([x + 1.25, jy + 1.5, 0], [x + 2.5, jy, w], 0.1, y);
      b.box(0.1, 0.1, 2 * w, x, jy, 0, y);
    }
    // counter-jib (-X, 15 m) with counterweights
    b.box(15, 0.3, 1.8, -8.5, jy, 0, y);
    b.box(3, 3.6, 1.8, -13.5, jy - 1.6, 0, C.concrete);
    // pendant ties
    b.beam(apex, [30, jy + 1.5, 0], 0.08, C.steel); b.beam(apex, [-15, jy, 0], 0.08, C.steel);
    // trolley, rope and hook
    const tx = 24;
    b.box(1.4, 0.5, 1.7, tx, jy - 0.35, 0, C.steel);
    b.box(0.05, 18, 0.05, tx, jy - 9.6, 0, C.dark);
    b.box(0.8, 1.2, 0.6, tx, jy - 19.2, 0, y);
    b.cyl(0.25, 0.05, 0.5, tx, jy - 20.05, 0, C.dark, 8);
    return b.done();
  }

  function trailer() {
    const b = new Builder(), L = 12.2, D = 3, y0 = 0.8, Hb = 2.8;
    b.box(L - 0.4, y0, D - 0.3, 0, y0 / 2, 0, C.dark); // skirting
    b.box(L, Hb, D, 0, y0 + Hb / 2, 0, C.white);
    b.box(L + 0.2, 0.15, D + 0.2, 0, y0 + Hb + 0.08, 0, C.steel); // roof
    const zf = D / 2 + 0.01;
    for (const x of [-4.6, -2.4, 2.4, 4.6]) b.box(1.3, 0.9, 0.04, x, y0 + 1.75, zf, C.glass);
    b.box(0.95, 2.05, 0.04, 0, y0 + 1.05, zf, C.tan); // door
    // steps and landing with a rail
    for (let i = 0; i < 3; i++) b.box(1.3, 0.2, 0.3, 0, 0.1 + i * 0.27 + (2 - i) * 0, D / 2 + 1.05 - i * 0.3, C.galv);
    b.box(1.5, 0.08, 1.0, 0, y0 - 0.04, D / 2 + 0.5, C.galv);
    for (const x of [-0.72, 0.72]) { b.box(0.05, 1.0, 0.05, x, y0 + 0.5, D / 2 + 0.98, C.galv); b.beam([x, y0 + 1, D / 2 + 0.98], [x, 1.0, D / 2 + 1.95], 0.05, C.galv); }
    b.box(0.9, 0.7, 0.5, -L / 2 + 1.2, y0 + 1.9, -D / 2 - 0.25, C.galv); // AC unit at the back
    b.box(0.6, 0.15, 0.6, L / 2 - 0.6, 0.1, D / 2 - 0.6, C.concrete); b.box(0.6, 0.15, 0.6, -L / 2 + 0.6, 0.1, D / 2 - 0.6, C.concrete);
    return b.done();
  }

  function truck() {
    const b = new Builder();
    b.box(7.6, 0.35, 1.1, 0, 1.0, 0, C.dark); // chassis
    b.box(2.1, 2.1, 2.45, 3.1, 2.15, 0, C.red); // cab
    b.box(0.04, 0.9, 2.1, 4.16, 2.65, 0, C.glass); // windscreen
    b.box(1.0, 0.75, 0.04, 3.0, 2.65, 1.23, C.glass); b.box(1.0, 0.75, 0.04, 3.0, 2.65, -1.23, C.glass);
    b.box(0.25, 0.35, 2.5, 4.25, 1.15, 0, C.dark); // bumper
    b.box(5.0, 1.5, 2.45, -0.85, 2.0, 0, C.steel); // tipper body
    b.box(5.0, 0.12, 2.45, -0.85, 1.28, 0, C.dark);
    b.box(0.7, 0.7, 2.3, 2.0, 1.6, 0, C.dark); // between cab and body
    for (const z of [-1.0, 1.0]) for (const x of [3.1, -1.3, -2.7]) b.wheel(0.55, 0.45, x, z);
    return b.done();
  }

  function mobileCrane() {
    const b = new Builder(), y = C.yellow;
    b.box(12.5, 1.0, 2.6, 0, 1.4, 0, y); // carrier
    b.box(12.0, 0.3, 2.2, 0, 0.85, 0, C.dark);
    b.box(1.6, 1.7, 2.5, 5.6, 2.75, 0, y); // driver's cab
    b.box(0.04, 0.8, 2.2, 6.41, 3.0, 0, C.glass);
    for (const z of [-1.1, 1.1]) for (const x of [4.2, 2.6, -2.6, -4.2]) b.wheel(0.62, 0.5, x, z);
    // outriggers with pads
    for (const x of [4.9, -4.9]) for (const s of [-1, 1]) {
      b.box(0.35, 0.35, 2.4, x, 1.2, s * 2.3, y);
      b.box(0.25, 1.1, 0.25, x, 0.65, s * 3.4, C.dark);
      b.box(0.8, 0.12, 0.8, x, 0.06, s * 3.4, C.dark);
    }
    // superstructure, operator cab, counterweight
    b.cyl(1.2, 1.2, 0.5, -1.4, 2.15, 0, C.dark, 18);
    b.box(4.6, 1.3, 2.5, -2.0, 3.05, 0, y);
    b.box(1.6, 1.7, 1.0, -0.4, 4.0, 1.1, y);
    b.box(0.04, 1.0, 0.9, 0.41, 4.1, 1.1, C.glass);
    b.box(1.4, 1.6, 2.5, -4.5, 4.4, 0, C.concrete);
    // telescopic boom at 60 degrees
    const piv = new THREE.Vector3(-1.6, 3.9, -0.3), dir = new THREE.Vector3(Math.cos(Math.PI / 3), Math.sin(Math.PI / 3), 0);
    const at = (d) => piv.clone().addScaledVector(dir, d).toArray();
    b.beam(at(0), at(12), 1.3, y); b.beam(at(10.5), at(21.5), 1.0, y); b.beam(at(20), at(30), 0.75, y);
    b.beam([-0.6, 3.6, -0.3], at(4.5), 0.35, C.dark); // luffing cylinder
    const tip = new THREE.Vector3(...at(30.3));
    b.box(0.05, 12, 0.05, tip.x, tip.y - 6, tip.z, C.dark);
    b.box(0.7, 1.0, 0.5, tip.x, tip.y - 12.4, tip.z, y);
    return b.done();
  }

  // a run of temporary fence panels: posts on concrete feet, galvanised frame, see-through mesh
  function fenceRun(b, x0, x1, H) {
    const n = Math.max(1, Math.round((x1 - x0) / 3));
    const step = (x1 - x0) / n;
    for (let i = 0; i <= n; i++) {
      const x = x0 + i * step;
      b.box(0.65, 0.15, 0.22, x, 0.075, 0, C.concrete);
      b.box(0.05, H, 0.05, x, 0.15 + H / 2, 0, C.galv);
    }
    for (let i = 0; i < n; i++) {
      const xm = x0 + (i + 0.5) * step;
      b.box(step, 0.04, 0.04, xm, 0.15 + H - 0.02, 0, C.galv);
      b.box(step, 0.04, 0.04, xm, 0.2, 0, C.galv);
      b.box(step - 0.06, H - 0.1, 0.01, xm, 0.15 + H / 2, 0, C.galv, null, { see: true });
    }
  }
  function fence() { const b = new Builder(); fenceRun(b, -3, 3, 2.0); return b.done(); }

  function gate() {
    const b = new Builder(), H = 2.0, W = 6;
    for (const x of [-W / 2 - 0.1, W / 2 + 0.1]) { b.box(0.2, H + 0.4, 0.2, x, (H + 0.4) / 2, 0, C.dark); b.box(0.7, 0.2, 0.7, x, 0.1, 0, C.concrete); }
    for (const s of [-1, 1]) {
      const xa = s * 0.02, xb = s * (W / 2), xm = (xa + xb) / 2, w = Math.abs(xb - xa);
      b.box(w, 0.06, 0.06, xm, 0.15, 0, C.galv); b.box(w, 0.06, 0.06, xm, H, 0, C.galv);
      b.box(0.06, H - 0.1, 0.06, xa, (H + 0.15) / 2, 0, C.galv); b.box(0.06, H - 0.1, 0.06, xb, (H + 0.15) / 2, 0, C.galv);
      b.beam([xa, 0.18, 0], [xb, H - 0.03, 0], 0.05, C.galv);
      b.box(w - 0.08, H - 0.2, 0.01, xm, (H + 0.15) / 2, 0, C.galv, null, { see: true });
    }
    b.box(0.9, 0.6, 0.03, 0, H - 0.5, 0.05, C.red); // keep-shut sign
    return b.done();
  }

  function signTexture() {
    const c = document.createElement('canvas'); c.width = 512; c.height = 300;
    const x = c.getContext('2d');
    x.fillStyle = '#ffffff'; x.fillRect(0, 0, 512, 300);
    x.fillStyle = '#1f5e2e'; x.fillRect(0, 0, 512, 92);
    x.fillStyle = '#ffffff'; x.font = '700 58px Archivo, Arial, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText('SITE ENTRANCE', 256, 48);
    x.fillStyle = '#1b1c1f'; x.font = '600 30px Archivo, Arial, sans-serif';
    x.fillText('All visitors report to', 256, 140); x.fillText('the site office', 256, 176);
    x.fillStyle = '#c8372d'; x.font = '700 30px Archivo, Arial, sans-serif';
    x.fillText('Hard hat and hi-vis required', 256, 240);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    return t;
  }
  let signTex = null;
  function entrance() {
    const b = new Builder();
    for (const x of [-1.25, 1.25]) { b.box(0.15, 3.2, 0.15, x, 1.6, 0, C.dark); b.box(0.5, 0.25, 0.5, x, 0.125, 0, C.concrete); }
    b.box(2.5, 1.5, 0.06, 0, 2.35, -0.04, C.dark); // board back
    const g = b.done();
    signTex = signTex || signTexture();
    const face = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.4), new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.6 }));
    face.position.set(0, 2.35, 0.0); face.castShadow = false; face.receiveShadow = true;
    g.add(face);
    return g;
  }

  function cones() {
    const b = new Builder();
    for (let i = 0; i < 5; i++) {
      const x = (i - 2) * 1.5;
      b.box(0.38, 0.03, 0.38, x, 0.015, 0, C.black);
      b.cyl(0.03, 0.16, 0.7, x, 0.38, 0, C.orange, 14);
      b.cyl(0.072, 0.098, 0.13, x, 0.45, 0, C.white, 14);
    }
    return b.done();
  }

  const BUILD = { 'tower-crane': towerCrane, trailer, truck, 'mobile-crane': mobileCrane, fence, gate, entrance, cones };
  const cache = new Map();
  // A copy of the object, sharing its geometry and materials with the others of its type.
  function build(t) {
    if (!BUILD[t]) return null;
    if (!cache.has(t)) cache.set(t, BUILD[t]());
    return cache.get(t).clone();
  }
  // A see-through copy, for showing where the object will go before it is placed.
  function ghost(t) {
    const g = build(t);
    if (!g) return null;
    g.traverse((o) => {
      if (!o.isMesh) return;
      o.material = new THREE.MeshBasicMaterial({ color: '#4d8fe0', transparent: true, opacity: 0.45, depthWrite: false });
      o.castShadow = false; o.raycast = () => {};
    });
    return g;
  }
  window.VSNProps = { TYPES, build, ghost };
})();
