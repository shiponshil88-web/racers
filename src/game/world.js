/*
 * Segmented, instanced world laid along the road spline (see track.js).
 *
 * The road is divided into 40 m "slots". Each slot owns conforming ribbon meshes (road, shoulders,
 * terrain, viaduct deck, light pools) and contributes instances to shared batches. Everything is built
 * in world space; every frame the whole world is moved by the inverse of the player's road frame, so
 * the car, cockpit and camera stay where they always were. Everything about a slot is derived from its
 * index, so nothing ever changes appearance while visible.
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import * as track from './track.js';
import { createSurfaces } from './surfaces.js';

const { SLOT, hash, RAIL_END, LAMP_END, HIGHWAY_END, RALLY_START, VIADUCT_MIN } = track;
const BEHIND = 4, AHEAD = 13;           // slots kept alive behind / ahead of the player
const COUNT = BEHIND + AHEAD + 1;
const SEG = 8;                          // ribbon rows per slot (5 m)

export function createWorld({ scene, renderer, roadMat, noiseField, fieldToCanvas, makeCanvas, tex, normalFromHeight, addMat, poolTex, glowTex }) {
  const smooth = THREE.MathUtils.smoothstep;

  const zone = track.zone;
  const surfaces = createSurfaces({ roadMat, noiseField, makeCanvas, tex, normalFromHeight });

  /* ---------- textures & materials ---------- */
  const gritH = noiseField(256, 256, 64);
  const gritTex = tex(fieldToCanvas(256, 256, (i, j, k) => 40 + gritH[k] * 70 + Math.random() * 40), true);
  gritTex.repeat.set(20, 10);
  const fineTex = gritTex.clone(); fineTex.repeat.set(2, 2); fineTex.needsUpdate = true;
  const galv = tex(fieldToCanvas(256, 256, (i, j, k) => 140 + gritH[k] * 90 + Math.random() * 20));
  galv.repeat.set(3, .4);

  const std = o => new THREE.MeshStandardMaterial({ metalness: 0, roughness: .9, envMapIntensity: .15, ...o });
  const groundMat = std({ map: gritTex, color: 0x5a5f44, roughness: 1 });
  const gravelMat = std({ map: gritTex, color: 0xa39a8c, roughness: 1 });
  const concreteMat = std({ map: fineTex, color: 0x74767a });
  const darkConcrete = std({ map: fineTex, color: 0x45464b });
  const railMat = std({ color: 0x8d939b, metalness: .75, roughness: .6, roughnessMap: galv, envMapIntensity: .6 });
  const poleMat = std({ color: 0x3b3e42, metalness: .6, roughness: .55, envMapIntensity: .5 });
  const bushMat = std({ color: 0x4d6336, roughness: 1, flatShading: true });
  const treeMat = std({ color: 0x243b2c, roughness: 1, flatShading: true });
  const reflMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.5, .7, .1) });
  const reflWhite = new THREE.MeshBasicMaterial({ color: new THREE.Color(.85, .9, 1) });
  const lensMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3.2, 1.5, .42) });
  const beaconMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.6, .1, .05) });
  const stripMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(.6, .31, .1) });
  const poolMat = addMat(poolTex, 0xff8a28, .085, true);
  const spillMat = addMat(poolTex, 0xff8a28, .12, true);

  const vergeMat = std({ map: gritTex, color: 0x75593c, roughness: 1 });
  const rallyGround = std({ map: gritTex, color: 0x55503a, roughness: 1 });
  const fasciaMat = std({ map: fineTex, color: 0x45464b, side: THREE.DoubleSide });
  const postWhite = std({ color: 0xb9bcb6, roughness: .7 });
  const reflRed = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.5, .07, .04) });
  const pineMat = std({ vertexColors: true, roughness: 1, flatShading: true });
  const scrubMat = std({ color: 0x2f3520, roughness: 1, flatShading: true });

  /* ---------- instanced batches ---------- */
  const root = new THREE.Group(); scene.add(root);
  root.matrixAutoUpdate = false;
  const batches = [];
  const dummy = new THREE.Object3D();
  const origin = new THREE.Vector3();    // instance translations are stored relative to this
  let curK = 0;                          // slot currently being built; local z = 0 is its centre
  const at = z => curK * SLOT - z;       // local slot z -> distance along the road
  function batch(geo, mat, perSlot) {
    const m = new THREE.InstancedMesh(geo, mat, perSlot * COUNT);
    m.frustumCulled = false; m.count = 0; root.add(m); batches.push(m);
    return m;
  }
  const local = new THREE.Quaternion(), euler = new THREE.Euler();
  const va = new THREE.Vector3(), vb = new THREE.Vector3(), vx = new THREE.Vector3(), vy = new THREE.Vector3(), vz = new THREE.Vector3();
  const basis = new THREE.Matrix4();
  function commit(mesh, ry, rz, sx, sy, sz) {
    dummy.quaternion.multiply(local.setFromEuler(euler.set(0, ry, rz)));
    dummy.scale.set(sx, sy, sz);
    dummy.position.sub(origin);
    dummy.updateMatrix(); mesh.setMatrixAt(mesh.count++, dummy.matrix);
  }
  /* place on the banked road surface: x = lateral, y = height above road, z = local slot z */
  function put(mesh, x, y, z, ry = 0, sx = 1, sy = 1, sz = 1, rz = 0) {
    if (mesh.count >= mesh.instanceMatrix.count) return;
    const d = at(z);
    track.roadPoint(d, x, y, dummy.position);
    track.orientation(d, dummy.quaternion);
    commit(mesh, ry, rz, sx, sy, sz);
  }
  /* place upright at an absolute height (terrain objects) */
  function putAt(mesh, x, worldY, z, ry = 0, sx = 1, sy = 1, sz = 1) {
    if (mesh.count >= mesh.instanceMatrix.count) return;
    const d = at(z);
    track.flatPoint(d, x, worldY, dummy.position);
    dummy.quaternion.setFromAxisAngle(vy.set(0, 1, 0), -track.headingAt(d));
    commit(mesh, ry, 0, sx, sy, sz);
  }
  /* long pieces (rails, walls) are chained as chords that follow the curve; geometry is 1 m long */
  function putLong(mesh, x, y, z = 0, ry = 0, sx = 1, sy = 1, length = SLOT, pieces = 4) {
    const step = length / pieces;
    for (let i = 0; i < pieces; i++) {
      if (mesh.count >= mesh.instanceMatrix.count) return;
      const z0 = z + length / 2 - i * step;
      track.roadPoint(at(z0), x, y, va);
      track.roadPoint(at(z0 - step), x, y, vb);
      dummy.position.addVectors(va, vb).multiplyScalar(.5);
      vz.subVectors(va, vb);
      const len = vz.length();
      vz.divideScalar(len);
      vy.set(0, 1, 0).applyQuaternion(track.orientation(at(z0 - step / 2), dummy.quaternion));
      vx.crossVectors(vy, vz).normalize();
      vy.crossVectors(vz, vx);
      dummy.quaternion.setFromRotationMatrix(basis.makeBasis(vx, vy, vz));
      commit(mesh, ry, 0, sx, sy, len + .02);
    }
  }

  const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
  const unitBox = box(1, 1, 1);

  // ground level
  const bush = batch(new THREE.IcosahedronGeometry(1, 0), bushMat, 26);
  const tree = batch(new THREE.ConeGeometry(1, 1, 7).translate(0, .5, 0), treeMat, 14);

  // W-beam guard rail
  const railShape = new THREE.Shape();
  const prof = [[0, 0], [.07, .05], [.02, .12], [.02, .17], [.07, .24], [0, .31]];
  prof.forEach((p, i) => i ? railShape.lineTo(p[0], p[1]) : railShape.moveTo(p[0], p[1]));
  for (let i = prof.length - 1; i >= 0; i--) railShape.lineTo(prof[i][0] - .018, prof[i][1]);
  const rail = batch(new THREE.ExtrudeGeometry(railShape, { depth: 1, bevelEnabled: false }).translate(0, 0, -.5), railMat, 8);
  const post = batch(box(.09, .85, .13), railMat, 20);
  const reflAmber = batch(box(.04, .07, .02), reflMat, 10);
  const reflW = batch(box(.04, .07, .02), reflWhite, 10);

  // concrete safety barrier (inner face at local x = 0, body toward -x)
  const bs = new THREE.Shape();
  bs.moveTo(0, 0); bs.lineTo(-.02, .22); bs.lineTo(-.14, .38); bs.lineTo(-.18, .95); bs.lineTo(-.4, .95); bs.lineTo(-.46, 0); bs.closePath();
  const barrier = batch(new THREE.ExtrudeGeometry(bs, { depth: 1, bevelEnabled: false }).translate(0, 0, -.5), concreteMat, 16);

  // bridge structure
  const slab = batch(unitBox, darkConcrete, 24);
  const handrail = batch(box(.08, .08, 1), railMat, 8);
  const stanchion = batch(box(.05, .3, .05), railMat, 20);

  // underpass
  const wall = batch(unitBox, concreteMat, 10);
  const strip = batch(unitBox, stripMat, 16);

  // rally stage dressing
  const tint = (geo, hex) => {
    const g = geo.toNonIndexed(), col = new THREE.Color(hex), n = g.attributes.position.count;
    g.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: n }, () => [col.r, col.g, col.b]).flat(), 3));
    return g;
  };
  const pineGeo = mergeGeometries([
    tint(new THREE.CylinderGeometry(.04, .06, .3, 5).translate(0, .15, 0), 0x22170f),
    tint(new THREE.ConeGeometry(.3, .45, 7).translate(0, .42, 0), 0x0f2216),
    tint(new THREE.ConeGeometry(.23, .4, 7).translate(0, .63, 0), 0x132a1a),
    tint(new THREE.ConeGeometry(.15, .34, 7).translate(0, .83, 0), 0x18321f)
  ]);
  const pine = batch(pineGeo, pineMat, 64);
  const scrub = batch(new THREE.IcosahedronGeometry(1, 0), scrubMat, 72);
  const marker = batch(box(.1, 1, .07).translate(0, .5, 0), postWhite, 10);
  const markerRed = batch(box(.085, .2, .02), reflRed, 5);
  const markerWhite = batch(box(.085, .2, .02), reflWhite, 5);
  const chevronGeo = new THREE.PlaneGeometry(1.15, 1.15);
  const chevronMat = dir => new THREE.MeshBasicMaterial({ map: surfaces.chevronTex(dir), color: 0x9a9a9a, side: THREE.DoubleSide });
  const chevronR = batch(chevronGeo, chevronMat(1), 8), chevronL = batch(chevronGeo, chevronMat(-1), 8);
  const chevronPost = batch(box(.08, 1.2, .08).translate(0, .6, 0), poleMat, 8);

  // street lamps
  const pole = batch(new THREE.CylinderGeometry(.09, .17, 9, 8).translate(0, 4.5, 0), poleMat, 3);
  const armCurve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, 8.9, 0), new THREE.Vector3(-.5, 10, 0), new THREE.Vector3(-3.2, 9.7, 0));
  const arm = batch(new THREE.TubeGeometry(armCurve, 12, .07, 6), poleMat, 1);
  const head = batch(new RoundedBoxGeometry(1, .22, .42, 2, .1), poleMat, 1);
  const lens = batch(new THREE.SphereGeometry(.22, 12, 8).scale(1.5, .45, .8), lensMat, 6);

  const coneMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    vertexShader: `varying float h; varying vec3 n; varying vec3 v; varying float dist;
      void main(){ h=uv.y; vec4 mv=modelViewMatrix*instanceMatrix*vec4(position,1.); v=-mv.xyz; dist=-mv.z;
        n=normalMatrix*mat3(instanceMatrix)*normal; gl_Position=projectionMatrix*mv; }`,
    fragmentShader: `varying float h; varying vec3 n; varying vec3 v; varying float dist;
      void main(){ float f=pow(abs(dot(normalize(n),normalize(v))),2.5);
        float a=f*pow(h,2.2)*.055*exp(-dist*.008)*smoothstep(4.,28.,dist);
        gl_FragColor=vec4(vec3(1.,.5,.14)*a,1.); }`
  });
  const cone = batch(new THREE.CylinderGeometry(.25, 5.5, 9.5, 20, 1, true).translate(0, -4.75, 0), coneMat, 1);

  // overhead signs: unlit, so headlights can never blow them out
  function signTex(a, b) {
    const [c, x] = makeCanvas(1024, 384);
    x.fillStyle = '#0a3f8c'; x.fillRect(0, 0, 1024, 384);
    x.strokeStyle = '#e8eef5'; x.lineWidth = 10; x.strokeRect(18, 18, 988, 348);
    x.fillStyle = '#f2f6fa'; x.font = 'bold 110px Arial'; x.textAlign = 'center';
    x.fillText(a, 512, 150); x.font = 'bold 74px Arial'; x.fillText(b, 512, 260);
    x.font = 'bold 90px Arial'; x.fillText('↑        ↑', 512, 350);
    for (let i = 0; i < 5000; i++) { x.fillStyle = `rgba(0,0,0,${Math.random() * .18})`; x.fillRect(Math.random() * 1024, Math.random() * 384, 3, 3); }
    return tex(c, true, false);
  }
  const signGeo = new THREE.PlaneGeometry(6.4, 2.4);
  const signs = [['MÜNCHEN', '34 km'], ['FLUGHAFEN', 'Ausfahrt 8'], ['STUTTGART', '112 km'], ['ZENTRUM', 'Ausfahrt 12']]
    .map(n => batch(signGeo, new THREE.MeshBasicMaterial({ map: signTex(n[0], n[1]), color: 0x8c9096 }), 1));

  // buildings with lit windows
  function windowTex() {
    const [c, x] = makeCanvas(256, 512);
    x.fillStyle = '#000'; x.fillRect(0, 0, 256, 512);
    for (let j = 0; j < 32; j++) {
      const floorLit = Math.random();
      for (let i = 0; i < 12; i++) if (Math.random() < (floorLit > .85 ? .6 : .11)) {
        const cols = ['255,190,110', '255,220,170', '150,190,255', '255,160,80'];
        x.fillStyle = `rgba(${cols[Math.random() * 4 | 0]},${.25 + Math.random() * .75})`;
        x.fillRect(i * 21 + 6, j * 16 + 4, 13, 8);
      }
    }
    return tex(c, true);
  }
  const bMats = [0, 1, 2].map(() => std({ color: 0x14151a, roughness: .8, map: gritTex, emissive: 0xffffff, emissiveMap: windowTex(), emissiveIntensity: .8 }));
  const B = [[12, 18, 14], [10, 34, 10], [18, 10, 16], [9, 52, 12], [8, 24, 8], [14, 28, 12]];
  const buildings = B.map((d, i) => ({ h: d[1], mesh: batch(box(...d).translate(0, d[1] / 2, 0), bMats[i % 3], 14) }));
  const beacon = batch(box(.5, .5, .5), beaconMat, 8);

  /* ---------- billboard glows (halos + distant city lights) ---------- */
  const uH = { value: 800 };
  function glowPoints(perSlot, size, color, opacity, falloff) {
    const max = perSlot * COUNT;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(max * 3), 3));
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { map: { value: glowTex }, color: { value: new THREE.Color(color) }, size: { value: size }, opacity: { value: opacity }, uH, falloff: { value: falloff } },
      vertexShader: `uniform float size; uniform float uH; uniform float falloff; varying float a;
        void main(){ vec4 mv=modelViewMatrix*vec4(position,1.); float d=-mv.z;
          a=exp(-pow(max(d,0.)*falloff,2.))*smoothstep(2.,18.,d);
          gl_PointSize=size*projectionMatrix[1][1]*uH*.5/max(d,1.); gl_Position=projectionMatrix*mv; }`,
      fragmentShader: `uniform sampler2D map; uniform vec3 color; uniform float opacity; varying float a;
        void main(){ gl_FragColor=vec4(color, texture2D(map,gl_PointCoord).a*opacity*a); }`
    });
    const p = new THREE.Points(geo, mat);
    p.frustumCulled = false; root.add(p);
    let n = 0;
    const v = new THREE.Vector3();
    function push() { v.sub(origin); geo.attributes.position.setXYZ(n++, v.x, v.y, v.z); }
    return {
      reset() { n = 0; p.position.copy(origin); },
      add(x, y, z) { if (n < max) { track.roadPoint(at(z), x, y, v); push(); } },
      addAt(x, worldY, z) { if (n < max) { track.flatPoint(at(z), x, worldY, v); push(); } },
      commit() { geo.setDrawRange(0, n); geo.attributes.position.needsUpdate = true; }
    };
  }
  const halos = glowPoints(4, 2.3, 0xff8c2a, .55, .0038);
  const cityLights = glowPoints(80, 2.2, 0xffa54a, .9, .0022);

  /* ---------- lamp placement ---------- */
  const lampSide = k => (((k % 2) + 2) % 2 ? 1 : -1);
  const lampFade = d => 1 - smooth(d, HIGHWAY_END, LAMP_END);
  function lampInfo(k) {
    const s = lampSide(k), under = zone(k) === 'under', f = lampFade(k * SLOT);
    return under ? { x: s * 8.2, y: 4.9, power: .42 * f } : { x: s * 6.3, y: 9.2, power: f };
  }

  /* ---------- conforming ribbon meshes (one set per slot) ---------- */
  const point = new THREE.Vector3(), base_ = new THREE.Vector3();
  /* rows along the road, each row a left-to-right list of [world point, u, v, alpha] */
  function ribbon(group, mat, rows, d0, d1, row, alpha) {
    const pos = [], uv = [], col = [], idx = [];
    let cols = 0;
    for (let i = 0; i <= rows; i++) {
      const d = d0 + (d1 - d0) * i / rows, pts = row(d, i / rows);
      cols = pts.length;
      for (const [p, u, v] of pts) {
        pos.push(p.x - base_.x, p.y - base_.y, p.z - base_.z); uv.push(u, v);
        if (alpha) col.push(1, 1, 1, alpha(d));
      }
    }
    for (let i = 0; i < rows; i++) for (let j = 0; j < cols - 1; j++) {
      const a = i * cols + j, b = a + 1, c = a + cols, e = c + 1;
      idx.push(a, b, c, b, e, c);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    if (alpha) geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
    geo.setIndex(idx); geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, mat);
    group.add(mesh);
    return mesh;
  }
  const onRoad = (d, lat, h, u, v) => [track.roadPoint(d, lat, h, new THREE.Vector3()), u, v];
  const onFlat = (d, lat, y, u, v) => [track.flatPoint(d, lat, y, new THREE.Vector3()), u, v];
  /* light pool decal that hugs the road surface */
  function decal(group, mat, lat, dMid, width, length, h) {
    ribbon(group, mat, 6, dMid - length / 2, dMid + length / 2, (d, t) =>
      [0, 1, 2, 3].map(j => onRoad(d, lat + (j / 3 - .5) * width, h, j / 3, t)));
  }

  /* terrain cross-section on one side: [lateral, world height] from road edge outwards */
  function profile(d, s) {
    const G = track.groundY(d), rs = track.rise(d), hw = track.halfWidth(d), edge = hw + track.shoulderWidth(d);
    const w = smooth(d, 2600, RALLY_START);
    const bank = Math.max(0, 1.1 + 1.6 * Math.sin(d / 37 + s * 2) + Math.sin(d / 13 + s)) * w;
    let p0, p1;
    if (rs >= VIADUCT_MIN) { p0 = [hw, G]; p1 = [edge + 6, G]; }
    else {
      track.roadPoint(d, s * edge, -.02, point);
      p0 = [edge, point.y];
      p1 = [edge + .6 + rs * 1.6, rs > .05 ? G : point.y];
    }
    return [p0, p1, [Math.max(21, p1[0] + 1), G + bank], [42, G + bank * 1.6], [110 - w * 50, G - w * 2.5]];
  }
  function terrainY(d, s, lat) {
    const p = profile(d, s);
    for (let i = 1; i < p.length; i++) if (lat <= p[i][0])
      return THREE.MathUtils.lerp(p[i - 1][1], p[i][1], THREE.MathUtils.clamp((lat - p[i - 1][0]) / (p[i][0] - p[i - 1][0]), 0, 1));
    return p[p.length - 1][1];
  }
  /* on the inside of a bend, never reach past the centre of curvature (that would fold onto the road) */
  function reach(d, s) {
    const k = Math.max(Math.abs(track.curvature(d)), Math.abs(track.curvature(d + 25)), Math.abs(track.curvature(d - 25)));
    return track.curvature(d) * s > 0 && k > 0 ? Math.max(14, .8 / k) : 1e9;
  }

  function buildRibbons(k) {
    const group = new THREE.Group(), c = k * SLOT, d0 = c - SLOT / 2, d1 = c + SLOT / 2;
    track.center(c, base_); group.position.copy(base_); root.add(group);
    const V = d => (d - d0) / SLOT;

    // carriageway
    const surface = d0 >= RALLY_START - 20 ? surfaces.dirt : d0 >= HIGHWAY_END - 20 ? surfaces.cracked : roadMat;
    const carriage = (d, lift) => {
      const hw = track.halfWidth(d);
      return [0, 1, 2, 3, 4].map(j => onRoad(d, (j / 2 - 1) * hw, lift, j / 4, V(d)));
    };
    ribbon(group, surface, SEG, d0, d1, d => carriage(d, 0));
    if (surface !== surfaces.dirt && d1 > RALLY_START - 200)     // dirt creeps over the old asphalt
      ribbon(group, surfaces.dirtFade, SEG, d0, d1, d => carriage(d, .006), d => smooth(d, RALLY_START - 200, RALLY_START - 20));

    // shoulders and terrain
    const rally = c >= RALLY_START - 100;
    for (const s of [-1, 1]) ribbon(group, c >= RALLY_START ? vergeMat : gravelMat, SEG, d0, d1, d => {
      const hw = track.halfWidth(d), out = hw + track.shoulderWidth(d);
      const a = onRoad(d, s * hw, -.008, 0, V(d)), b = onRoad(d, s * out, -.02, 1, V(d));
      return s > 0 ? [a, b] : [b, a];
    });
    ribbon(group, rally ? rallyGround : groundMat, SEG, d0, d1, d => {
      const row = [], G = track.groundY(d);
      const side = s => {
        const max = reach(d, s);
        return profile(d, s).map(([lat, y]) => onFlat(d, s * Math.min(lat, max), y, s * Math.min(lat, max) / 110, V(d)));
      };
      row.push(...side(-1).reverse());
      row.push(onFlat(d, 0, track.rise(d) >= VIADUCT_MIN ? G : track.roadY(d) - .15, 0, V(d)));
      row.push(...side(1));
      return row;
    });

    // viaduct fascia and soffit
    if (track.rise(d0) >= VIADUCT_MIN || track.rise(d1) >= VIADUCT_MIN) {
      const hw = track.HIGHWAY_HALF + 1.2;
      const section = [[-hw, .12], [-hw, -.75], [-4, -1.45], [-4, -2.1], [4, -2.1], [4, -1.45], [hw, -.75], [hw, .12]];
      ribbon(group, fasciaMat, SEG, d0, d1, d => section.map(([lat, h], j) =>
        onRoad(d, lat, track.rise(d) >= VIADUCT_MIN ? h : Math.min(h, -.03), j, V(d) * 4)));
    }

    // light pools under the lamps
    if (c < LAMP_END) {
      if (zone(k) === 'under') {
        for (const s of [-1, 1]) for (const dz of [-10, 10]) decal(group, spillMat, s * 7.6, c - dz, 5, 11, .03);
      } else decal(group, poolMat, lampSide(k) * 5.2, c, 15, 22, .025);
    }
    return group;
  }

  /* ---------- slot builders ---------- */
  function addBuilding(k, salt, x, baseY, z, maxH) {
    const s = Math.sign(x);
    if (Math.abs(x) > reach(at(z), s) - 6) return;
    let i = Math.floor(hash(k, salt) * B.length);
    if (buildings[i].h > maxH) i = hash(k, salt + 1) < .5 ? 0 : 2;
    const sc = .8 + hash(k, salt + 2) * .4;
    const ry = hash(k, salt + 3) < .5 ? 0 : Math.PI / 2;
    const y = track.groundY(at(z)) + baseY;
    putAt(buildings[i].mesh, x, y, z, ry, sc, sc, sc);
    if (buildings[i].h >= 34 && hash(k, salt + 4) < .6) putAt(beacon, x, y + buildings[i].h * sc + .3, z);
  }

  function lampPost(k, z) {
    if (k * SLOT >= LAMP_END) return;
    const s = lampSide(k), ry = s < 0 ? Math.PI : 0, x = s * 9.8;
    put(pole, x, 0, z);
    put(arm, x, 0, z, ry);
    put(head, x - s * 3.4, 9.68, z);
    put(lens, x - s * 3.5, 9.54, z);
    halos.add(x - s * 3.5, 9.5, z);
    put(cone, x - s * 3.5, 9.5, z);
  }

  function guardRails(k, z) {
    if (k * SLOT + SLOT / 2 > RAIL_END + SLOT) return;
    const rx = d => track.halfWidth(d);
    for (const s of [-1, 1]) {
      putLong(rail, s * rx(at(z)), .45, z, s > 0 ? Math.PI : 0);
      for (let i = 0; i < 10; i++) {
        const pz = z - 18 + i * 4;
        put(post, s * (rx(at(pz)) + .09), .42, pz);
        if (i % 2 === 0) put(s < 0 ? reflAmber : reflW, s * (rx(at(pz)) - .09), .62, pz);
      }
    }
  }

  function groundSlot(k, z) {
    const c = k * SLOT;
    for (const s of [-1, 1]) {
      const o = s < 0 ? 0 : 500;
      if (c < 2850) {
        for (let i = 0; i < 13; i++) {
          const near = i < 5;
          const x = near ? 10.6 + hash(k, o + i) * 3 : 13 + hash(k, o + i) * 18;
          const size = near ? .18 + hash(k, o + i + 40) * .35 : .45 + hash(k, o + i + 40) * 1.1;
          const pz = z - 20 + (i * 3.1 + hash(k, o + i + 80) * 6) % SLOT, d = at(pz);
          const lat = x + track.rise(d) * 1.6;
          if (lat > reach(d, s)) continue;
          putAt(bush, s * lat, terrainY(d, s, lat) + size * .45, pz, hash(k, o + i + 9) * 6, size * 1.4, size * .8, size * 1.2);
        }
        for (let i = 0; i < 7; i++) if (hash(k, o + i + 130) < .65) {
          const h = 3 + hash(k, o + i + 140) * 5, lat = 24 + hash(k, o + i + 150) * 26;
          const pz = z - 20 + i * 5.7 + hash(k, o + i + 160) * 3, d = at(pz);
          if (lat > reach(d, s)) continue;
          putAt(tree, s * lat, terrainY(d, s, lat) - .1, pz, hash(k, i) * 6, h * .28, h, h * .28);
        }
      }
      // occasional concrete barrier run behind the shoulder
      if (c < 2400 && track.rise(c) === 0 && track.rise(c + 20) === 0 && track.rise(c - 20) === 0 && hash(Math.floor(k / 3), o + 7) < .3)
        putLong(barrier, s * 11.7, 0, z, s > 0 ? Math.PI : 0, 1, .85);
      if (c < HIGHWAY_END + 100) for (let i = 0; i < 3; i++) if (hash(k, o + i + 200) < .6)
        addBuilding(k, o + 210 + i * 7, s * (52 + hash(k, o + i + 220) * 55), -1, z - 13 + i * 13, 34);
    }
    guardRails(k, z);
    lampPost(k, z);
  }

  function bridgeSlot(k, z) {
    // piers with caps under the raised deck
    for (const dz of [-10, 10]) {
      const d = at(z + dz), h = track.rise(d);
      if (h < VIADUCT_MIN) continue;
      put(slab, 0, -2.5, z + dz, 0, 14, .9, 2.6);
      const top = track.roadY(d) - 2.8, bottom = track.groundY(d) - 1;
      for (const x of [-4.5, 4.5]) if (top > bottom) putAt(slab, x, (top + bottom) / 2, z + dz, 0, 1.8, top - bottom, 1.8);
    }
    for (const s of [-1, 1]) {
      putLong(barrier, s * track.HIGHWAY_HALF, 0, z, s > 0 ? Math.PI : 0, 1, .74);
      putLong(handrail, s * (track.HIGHWAY_HALF + .29), 1.0, z);
      for (let i = 0; i < 10; i++) put(stanchion, s * (track.HIGHWAY_HALF + .29), .85, z - 18 + i * 4);
      for (let i = 0; i < 5; i++) put(s < 0 ? reflAmber : reflW, s * (track.HIGHWAY_HALF - .06), .5, z - 16 + i * 8);
    }
    // city on the lower ground
    for (const s of [-1, 1]) {
      const o = s < 0 ? 0 : 500;
      for (let i = 0; i < 3; i++) // low and mid rise close to the deck
        addBuilding(k, o + 300 + i * 7, s * (25 + hash(k, o + i + 310) * 14), -1, z - 13 + i * 13 + hash(k, o + i + 320) * 3, 28);
      for (let i = 0; i < 4; i++)
        addBuilding(k, o + 340 + i * 7, s * (45 + hash(k, o + i + 350) * 62), -1, z - 15 + i * 10, 52);
      for (let i = 0; i < 15; i++)
        cityLights.addAt(s * Math.min(18 + hash(k, o + i + 400) * 100, reach(at(z), s)), track.groundY(at(z)) + 1 + hash(k, o + i + 430) * 2, z - 20 + hash(k, o + i + 460) * SLOT);
      for (let i = 0; i < 24; i++) // the wider city, visible out over the parapet
        cityLights.addAt(s * (130 + hash(k, o + i + 700) * 430), track.groundY(at(z)) + 2 + hash(k, o + i + 730) * 10, z - 20 + hash(k, o + i + 760) * SLOT);
    }
    lampPost(k, z);
  }

  function underSlot(k, z) {
    for (const s of [-1, 1]) {
      putLong(barrier, s * track.HIGHWAY_HALF, 0, z, s > 0 ? Math.PI : 0);
      // retaining wall, coping and ribs
      putLong(wall, s * 10.6, 2.9, z, 0, 1, 5.8);
      putLong(slab, s * 10.5, 5.95, z, 0, 1.4, .3);
      for (let i = 0; i < 5; i++) {
        put(slab, s * 10.07, 2.9, z - 16 + i * 8, 0, .12, 5.8, .5);
        put(s < 0 ? reflAmber : reflW, s * (track.HIGHWAY_HALF - .06), .6, z - 16 + i * 8);
      }
      putLong(strip, s * 10.02, 1.55, z, 0, .04, .07);
      // wall lamps
      for (const dz of [-10, 10]) {
        put(lens, s * 9.95, 4.9, z + dz, Math.PI / 2);
        halos.add(s * 9.7, 4.85, z + dz);
      }
      for (let i = 0; i < 2; i++)
        addBuilding(k, (s < 0 ? 600 : 650) + i * 7, s * (48 + hash(k, i + 610) * 40), 4, z - 10 + i * 20, 34);
    }
    // overpass deck crossing the highway
    const dz = z - 4;
    put(wall, 0, 7.15, dz, 0, 36, 1.1, 17);
    for (const e of [-8.3, -2.8, 2.8, 8.3]) put(slab, 0, 6.45, dz + e, 0, 21, .4, .6);
    for (const e of [-8.45, 8.45]) {
      put(slab, 0, 8.05, dz + e, 0, 36, .75, .3);
      for (let x = -8; x <= 8; x += 4) put(strip, x, 6.75, dz + e * 1.014, 0, .35, .12, .04);
    }
    for (const x of [-4, 4]) put(strip, x, 6.56, dz, 0, .3, .06, 3);
  }

  function gantry(k, z) {
    if (k * SLOT > HIGHWAY_END - 100) return;
    put(slab, 0, 7.7, z + 8, 0, 19.6, .3, .3);
    for (const s of [-1, 1]) put(pole, s * 9.8, 0, z + 8, 0, 1, .87, 1);
    const first = (Math.abs(Math.floor(k / 9)) % 2) * 2;
    put(signs[first], -3.8, 7, z + 8.25);
    put(signs[first + 1], 3.8, 7, z + 8.25);
  }

  function chevron(lat, z, dir) {
    const d = at(z), y = terrainY(d, Math.sign(lat), Math.abs(lat));
    putAt(chevronPost, lat, y - .1, z);
    putAt(dir > 0 ? chevronR : chevronL, lat, y + 1.45, z, Math.sign(lat) * -.25);
  }

  /* transition warnings, then forest, marker posts and bend chevrons */
  function stageDressing(k, z) {
    const c = k * SLOT;
    if (c + SLOT / 2 < HIGHWAY_END) return;
    // narrowing chevrons point back toward the centre
    if (c < RALLY_START) for (const dz of [-10, 10]) {
      const d = at(z + dz);
      if (d < HIGHWAY_END || d >= RALLY_START) continue;
      for (const s of [-1, 1]) chevron(s * (track.halfWidth(d) + 1.5), z + dz, -s);
    }
    // reflector posts: red on the left, white on the right
    for (let i = 0; i < 5; i++) {
      const pz = z - 16 + i * 8, d = at(pz);
      if (d < 2700) continue;
      for (const s of [-1, 1]) {
        const lat = s * (track.halfWidth(d) + 1.2);
        put(marker, lat, -.05, pz);
        put(s < 0 ? markerRed : markerWhite, lat, .82, pz + .045);
      }
    }
    // chevrons on the outside of tight bends
    for (let i = 0; i < 4; i++) {
      const pz = z - 15 + i * 10, d = at(pz), bend = track.curvature(d + 8);
      if (d < RALLY_START || Math.abs(bend) < .0105) continue;
      chevron(-Math.sign(bend) * (track.halfWidth(d) + 2.4), pz, Math.sign(bend));
    }
    // forest and scrub
    const density = smooth(c, 2600, 3080);
    for (const s of [-1, 1]) {
      const o = s < 0 ? 1000 : 2000;
      for (let i = 0; i < 32; i++) {
        if (hash(k, o + i) > density) continue;
        const pz = z - 20 + (i + hash(k, o + i + 40)) * SLOT / 32, d = at(pz);
        const lat = track.halfWidth(d) + (i % 3 === 0 ? 3.6 + hash(k, o + i + 80) * 4 : 6 + hash(k, o + i + 80) * 32);
        if (lat > reach(d, s)) continue;
        const h = 3.5 + hash(k, o + i + 120) * 6;
        putAt(pine, s * lat, terrainY(d, s, lat) - .2, pz, hash(k, o + i + 160) * 6, h * .85, h, h * .85);
      }
      for (let i = 0; i < 36; i++) {
        if (hash(k, o + i + 200) > density) continue;
        const pz = z - 20 + (i + hash(k, o + i + 240)) * SLOT / 36, d = at(pz);
        const lat = track.halfWidth(d) + 2.3 + hash(k, o + i + 280) ** 2 * 14;
        if (lat > reach(d, s)) continue;
        const size = .18 + hash(k, o + i + 320) * .5;
        putAt(scrub, s * lat, terrainY(d, s, lat) + size * .3, pz, hash(k, o + i + 360) * 6, size * 1.3, size * .8, size * 1.1);
      }
    }
  }

  /* ---------- rebuild on slot change ---------- */
  let base = null;
  const slots = new Map();
  function rebuild() {
    for (const [k, g] of slots) if (k < base - BEHIND || k > base + AHEAD) {
      g.children.forEach(m => m.geometry.dispose()); root.remove(g); slots.delete(k);
    }
    track.center(base * SLOT, origin);
    batches.forEach(b => { b.count = 0; b.position.copy(origin); });
    halos.reset(); cityLights.reset();
    for (let j = -BEHIND; j <= AHEAD; j++) {
      const k = base + j, z = 0, t = zone(k);
      curK = k;
      if (!slots.has(k)) slots.set(k, buildRibbons(k));
      if (t === 'bridge') bridgeSlot(k, z);
      else if (t === 'under') underSlot(k, z);
      else groundSlot(k, z);
      stageDressing(k, z);
      // signs announce each underpass, plus a regular gantry on open road
      if (t !== 'under' && (zone(k + 1) === 'under' || ((k % 9) + 9) % 9 === 5)) gantry(k, z);
    }
    batches.forEach(b => { b.instanceMatrix.needsUpdate = true; });
    halos.commit(); cityLights.commit();
  }

  /* ---------- player frame ---------- */
  let playerD = 0;
  const playerPos = new THREE.Vector3(), playerQuat = new THREE.Quaternion(), inverseQuat = new THREE.Quaternion();
  const one = new THREE.Vector3(1, 1, 1);
  /* road space (metres ahead of the player, lateral, height) -> scene space around the car */
  function toLocal(ahead, lat, h, outPos, outQuat) {
    track.roadPoint(playerD + ahead, lat, h, outPos).sub(playerPos).applyQuaternion(inverseQuat);
    if (outQuat) track.orientation(playerD + ahead, outQuat).premultiply(inverseQuat);
    return outPos;
  }

  /* ---------- fixed light pool ---------- */
  // The light count never changes (no shader recompiles). Each light tracks a slot, and the
  // envelope is zero at both ends of the range, so hand-overs are invisible.
  const lights = Array.from({ length: 6 }, () => {
    const l = new THREE.PointLight(0xff9230, 0, 48, 1.7); scene.add(l); return l;
  });

  const size = new THREE.Vector2();
  function update(dist) {
    const b = Math.floor(dist / SLOT);
    if (b !== base) { base = b; rebuild(); }
    playerD = dist;
    track.center(dist, playerPos);
    track.orientation(dist, playerQuat);
    inverseQuat.copy(playerQuat).invert();
    root.matrix.compose(playerPos, playerQuat, one).invert();
    root.matrixWorldNeedsUpdate = true;
    uH.value = renderer.getDrawingBufferSize(size).y;
    for (let i = 0; i < lights.length; i++) {
      const rel = (base + i) * SLOT - dist, z = -rel, info = lampInfo(base + i);
      toLocal(rel, info.x, info.y - .2, lights[i].position);
      lights[i].intensity = 250 * info.power * smooth(z, -200, -140) * (1 - smooth(z, 0, 40));
    }
  }

  function forEachLamp(cb) {
    for (let j = 0; j < 7; j++) {
      const k = base + j;
      if (zone(k) === 'under' || k * SLOT >= LAMP_END) continue;
      const l = lampInfo(k);
      cb(l.x, l.y, playerD - k * SLOT);
    }
  }

  const zoneAt = d => d >= RALLY_START ? 'rally' : d >= HIGHWAY_END ? 'transition' : zone(Math.round(d / SLOT));
  return { update, forEachLamp, toLocal, inverseQuat, zoneAt, gritTex, railMat, reflMat };
}
