/*
 * Segmented, fully instanced highway world.
 *
 * The road is divided into 40 m "slots". Slot k sits at local z = -(k - base) * SLOT inside a
 * single group that slides by `phase` each frame. Matrices are only rewritten when the player
 * crosses a slot boundary, and everything about a slot is derived from its index, so nothing
 * ever changes appearance while visible.
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

export const SLOT = 40;
const BEHIND = 3, AHEAD = 13;           // slots kept alive behind / ahead of the player
const COUNT = BEHIND + AHEAD + 1;
const CITY_Y = -28;                     // ground level below the elevated sections

export function createWorld({ scene, renderer, roadMat, ROAD_W, RAIL_X, noiseField, fieldToCanvas, makeCanvas, tex, addMat, poolTex, glowTex }) {
  const smooth = THREE.MathUtils.smoothstep;

  /* ---------- deterministic randomness ---------- */
  const hash = (k, s) => { const v = Math.sin(k * 127.1 + s * 311.7) * 43758.5453; return v - Math.floor(v); };

  /* ---------- zone layout ---------- */
  const PATTERN = [['ground', 8], ['under', 4], ['bridge', 12], ['ground', 11], ['bridge', 9], ['under', 3], ['ground', 10], ['under', 5]];
  const zones = [];
  let patternI = 0;
  function zone(k) {
    if (k < 0) return 'ground';
    while (zones.length <= k) {
      const [type, len] = PATTERN[patternI % PATTERN.length];
      const n = len + (patternI >= PATTERN.length ? Math.floor(hash(patternI, 9) * 5) - 1 : 0);
      for (let i = 0; i < n; i++) zones.push(type);
      patternI++;
    }
    return zones[k];
  }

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

  /* ---------- instanced batches ---------- */
  const root = new THREE.Group(); scene.add(root);
  const batches = [];
  const dummy = new THREE.Object3D();
  function batch(geo, mat, perSlot) {
    const m = new THREE.InstancedMesh(geo, mat, perSlot * COUNT);
    m.frustumCulled = false; m.count = 0; root.add(m); batches.push(m);
    return m;
  }
  function put(mesh, x, y, z, ry = 0, sx = 1, sy = 1, sz = 1, rz = 0) {
    if (mesh.count >= mesh.instanceMatrix.count) return;
    dummy.position.set(x, y, z); dummy.rotation.set(0, ry, rz); dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix(); mesh.setMatrixAt(mesh.count++, dummy.matrix);
  }

  const flat = (w, l) => new THREE.PlaneGeometry(w, l).rotateX(-Math.PI / 2);
  const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
  const unitBox = box(1, 1, 1);

  // road
  const road = batch(flat(ROAD_W, SLOT), roadMat, 1);

  // ground level
  const earth = batch(unitBox, groundMat, 4);
  const gravel = batch(flat(2.8, SLOT), gravelMat, 2);
  const bush = batch(new THREE.IcosahedronGeometry(1, 0), bushMat, 26);
  const tree = batch(new THREE.ConeGeometry(1, 1, 7).translate(0, .5, 0), treeMat, 14);

  // W-beam guard rail
  const railShape = new THREE.Shape();
  const prof = [[0, 0], [.07, .05], [.02, .12], [.02, .17], [.07, .24], [0, .31]];
  prof.forEach((p, i) => i ? railShape.lineTo(p[0], p[1]) : railShape.moveTo(p[0], p[1]));
  for (let i = prof.length - 1; i >= 0; i--) railShape.lineTo(prof[i][0] - .018, prof[i][1]);
  const rail = batch(new THREE.ExtrudeGeometry(railShape, { depth: SLOT, bevelEnabled: false }).translate(0, 0, -SLOT / 2), railMat, 2);
  const post = batch(box(.09, .85, .13), railMat, 20);
  const reflAmber = batch(box(.04, .07, .02), reflMat, 10);
  const reflW = batch(box(.04, .07, .02), reflWhite, 10);

  // concrete safety barrier (inner face at local x = 0, body toward -x)
  const bs = new THREE.Shape();
  bs.moveTo(0, 0); bs.lineTo(-.02, .22); bs.lineTo(-.14, .38); bs.lineTo(-.18, .95); bs.lineTo(-.4, .95); bs.lineTo(-.46, 0); bs.closePath();
  const barrier = batch(new THREE.ExtrudeGeometry(bs, { depth: SLOT - .12, bevelEnabled: false }).translate(0, 0, -SLOT / 2), concreteMat, 4);

  // bridge structure
  const slab = batch(unitBox, darkConcrete, 12);
  const handrail = batch(box(.08, .08, SLOT), railMat, 2);
  const stanchion = batch(box(.05, .3, .05), railMat, 20);

  // underpass
  const wall = batch(unitBox, concreteMat, 8);
  const strip = batch(unitBox, stripMat, 8);

  // street lamps
  const pole = batch(new THREE.CylinderGeometry(.09, .17, 9, 8).translate(0, 4.5, 0), poleMat, 3);
  const armCurve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, 8.9, 0), new THREE.Vector3(-.5, 10, 0), new THREE.Vector3(-3.2, 9.7, 0));
  const arm = batch(new THREE.TubeGeometry(armCurve, 12, .07, 6), poleMat, 1);
  const head = batch(new RoundedBoxGeometry(1, .22, .42, 2, .1), poleMat, 1);
  const lens = batch(new THREE.SphereGeometry(.22, 12, 8).scale(1.5, .45, .8), lensMat, 6);
  const pool = batch(flat(15, 22), poolMat, 1);
  const spill = batch(flat(5, 11), spillMat, 4);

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
    return {
      reset() { n = 0; },
      add(x, y, z) { if (n < max) geo.attributes.position.setXYZ(n++, x, y, z); },
      commit() { geo.setDrawRange(0, n); geo.attributes.position.needsUpdate = true; }
    };
  }
  const halos = glowPoints(4, 2.3, 0xff8c2a, .55, .0038);
  const cityLights = glowPoints(80, 2.2, 0xffa54a, .9, .0022);

  /* ---------- lamp placement ---------- */
  const lampSide = k => (((k % 2) + 2) % 2 ? 1 : -1);
  function lampInfo(k) {
    const s = lampSide(k), under = zone(k) === 'under';
    return under ? { x: s * 8.2, y: 4.9, power: .42 } : { x: s * 6.3, y: 9.2, power: 1 };
  }

  /* ---------- slot builders ---------- */
  function addBuilding(k, salt, x, baseY, z, maxH) {
    let i = Math.floor(hash(k, salt) * B.length);
    if (buildings[i].h > maxH) i = hash(k, salt + 1) < .5 ? 0 : 2;
    const sc = .8 + hash(k, salt + 2) * .4;
    const ry = hash(k, salt + 3) < .5 ? 0 : Math.PI / 2;
    put(buildings[i].mesh, x, baseY, z, ry, sc, sc, sc);
    if (buildings[i].h >= 34 && hash(k, salt + 4) < .6) put(beacon, x, baseY + buildings[i].h * sc + .3, z);
  }

  function lampPost(k, z) {
    const s = lampSide(k), ry = s < 0 ? Math.PI : 0, x = s * 9.8;
    put(pole, x, 0, z);
    put(arm, x, 0, z, ry);
    put(head, x - s * 3.4, 9.68, z);
    put(lens, x - s * 3.5, 9.54, z);
    halos.add(x - s * 3.5, 9.5, z);
    put(cone, x - s * 3.5, 9.5, z);
    put(pool, s * 5.2, .015, z);
  }

  function guardRails(z) {
    for (const s of [-1, 1]) {
      put(rail, s * RAIL_X, .45, z, s > 0 ? Math.PI : 0);
      for (let i = 0; i < 10; i++) {
        const pz = z - 18 + i * 4;
        put(post, s * (RAIL_X + .09), .42, pz);
        if (i % 2 === 0) put(s < 0 ? reflAmber : reflW, s * (RAIL_X - .09), .62, pz);
      }
    }
  }

  function groundSlot(k, z) {
    for (const s of [-1, 1]) {
      // embankment block: its end faces close the gap where a bridge begins
      put(earth, s * (RAIL_X + 55), CITY_Y / 2 - .02, z, 0, 110, -CITY_Y, SLOT);
      put(gravel, s * (RAIL_X + 1.4), -.008, z);
      const o = s < 0 ? 0 : 500;
      for (let i = 0; i < 13; i++) {
        const near = i < 5;
        const x = near ? 10.6 + hash(k, o + i) * 3 : 13 + hash(k, o + i) * 18;
        const size = near ? .18 + hash(k, o + i + 40) * .35 : .45 + hash(k, o + i + 40) * 1.1;
        put(bush, s * x, size * .45, z - 20 + (i * 3.1 + hash(k, o + i + 80) * 6) % SLOT, hash(k, o + i + 9) * 6, size * 1.4, size * .8, size * 1.2);
      }
      for (let i = 0; i < 7; i++) if (hash(k, o + i + 130) < .65) {
        const h = 3 + hash(k, o + i + 140) * 5;
        put(tree, s * (19 + hash(k, o + i + 150) * 28), -.1, z - 20 + i * 5.7 + hash(k, o + i + 160) * 3, hash(k, i) * 6, h * .28, h, h * .28);
      }
      // occasional concrete barrier run behind the shoulder
      if (hash(Math.floor(k / 3), o + 7) < .3) put(barrier, s * 11.7, 0, z, s > 0 ? Math.PI : 0, 1, .85, 1);
      for (let i = 0; i < 3; i++) if (hash(k, o + i + 200) < .6)
        addBuilding(k, o + 210 + i * 7, s * (52 + hash(k, o + i + 220) * 55), -1, z - 13 + i * 13, 34);
    }
    guardRails(z);
    lampPost(k, z);
  }

  function bridgeSlot(k, z) {
    // deck and fascia
    put(slab, 0, -.75, z, 0, ROAD_W + 2.4, 1.4, SLOT);
    put(slab, 0, -1.9, z, 0, 8, .9, SLOT);
    // pier with cap
    put(slab, 0, -2.8, z, 0, 14, 1, 2.6);
    for (const x of [-4.5, 4.5]) put(slab, x, (CITY_Y - 3) / 2, z, 0, 1.8, -CITY_Y - 3, 1.8);
    for (const s of [-1, 1]) {
      put(barrier, s * RAIL_X, 0, z, s > 0 ? Math.PI : 0, 1, .74, 1);
      put(slab, s * (ROAD_W / 2 + 1.05), -.1, z, 0, .35, .5, SLOT);
      put(handrail, s * (RAIL_X + .29), 1.0, z);
      for (let i = 0; i < 10; i++) put(stanchion, s * (RAIL_X + .29), .85, z - 18 + i * 4);
      for (let i = 0; i < 5; i++) put(s < 0 ? reflAmber : reflW, s * (RAIL_X - .06), .5, z - 16 + i * 8);
    }
    // city below
    put(earth, 0, CITY_Y - .5, z, 0, 1200, 1, SLOT);
    for (const s of [-1, 1]) {
      const o = s < 0 ? 0 : 500;
      for (let i = 0; i < 3; i++) // low and mid rise close to the deck
        addBuilding(k, o + 300 + i * 7, s * (19 + hash(k, o + i + 310) * 14), CITY_Y, z - 13 + i * 13 + hash(k, o + i + 320) * 3, 28);
      for (let i = 0; i < 4; i++)
        addBuilding(k, o + 340 + i * 7, s * (42 + hash(k, o + i + 350) * 80), CITY_Y, z - 15 + i * 10, 52);
      for (let i = 0; i < 15; i++)
        cityLights.add(s * (11 + hash(k, o + i + 400) * 110), CITY_Y + 1 + hash(k, o + i + 430) * 2, z - 20 + hash(k, o + i + 460) * SLOT);
      for (let i = 0; i < 24; i++) // the wider city, visible out over the parapet
        cityLights.add(s * (130 + hash(k, o + i + 700) * 430), CITY_Y + 2 + hash(k, o + i + 730) * 14, z - 20 + hash(k, o + i + 760) * SLOT);
    }
    lampPost(k, z);
  }

  function underSlot(k, z) {
    for (const s of [-1, 1]) {
      put(earth, s * (RAIL_X + 55), CITY_Y / 2 - .02, z, 0, 110, -CITY_Y, SLOT);
      put(gravel, s * (RAIL_X + 1.4), -.008, z);
      put(barrier, s * RAIL_X, 0, z, s > 0 ? Math.PI : 0);
      // retaining wall, coping and ribs
      put(wall, s * 10.6, 2.9, z, 0, 1, 5.8, SLOT);
      put(slab, s * 10.5, 5.95, z, 0, 1.4, .3, SLOT);
      for (let i = 0; i < 5; i++) {
        put(slab, s * 10.07, 2.9, z - 16 + i * 8, 0, .12, 5.8, .5);
        put(s < 0 ? reflAmber : reflW, s * (RAIL_X - .06), .6, z - 16 + i * 8);
      }
      put(strip, s * 10.02, 1.55, z, 0, .04, .07, SLOT * .96);
      // wall lamps
      for (const dz of [-10, 10]) {
        put(lens, s * 9.95, 4.9, z + dz, Math.PI / 2);
        halos.add(s * 9.7, 4.85, z + dz);
        put(spill, s * 7.6, .018, z + dz);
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
    put(slab, 0, 7.7, z + 8, 0, 19.6, .3, .3);
    for (const s of [-1, 1]) put(pole, s * 9.8, 0, z + 8, 0, 1, .87, 1);
    const first = (Math.floor(k / 9) % 2) * 2;
    put(signs[first], -3.8, 7, z + 8.25);
    put(signs[first + 1], 3.8, 7, z + 8.25);
  }

  /* ---------- rebuild on slot change ---------- */
  let base = null;
  function rebuild() {
    batches.forEach(b => b.count = 0);
    halos.reset(); cityLights.reset();
    for (let j = -BEHIND; j <= AHEAD; j++) {
      const k = base + j, z = -j * SLOT, t = zone(k);
      put(road, 0, 0, z);
      if (t === 'bridge') bridgeSlot(k, z);
      else if (t === 'under') underSlot(k, z);
      else groundSlot(k, z);
      // signs announce each underpass, plus a regular gantry on open road
      if (t !== 'under' && (zone(k + 1) === 'under' || ((k % 9) + 9) % 9 === 5)) gantry(k, z);
    }
    batches.forEach(b => { b.instanceMatrix.needsUpdate = true; });
    halos.commit(); cityLights.commit();
  }

  /* ---------- fixed light pool ---------- */
  // The light count never changes (no shader recompiles). Each light tracks a slot, and the
  // envelope is zero at both ends of the range, so hand-overs are invisible.
  const lights = Array.from({ length: 6 }, () => {
    const l = new THREE.PointLight(0xff9230, 0, 48, 1.7); scene.add(l); return l;
  });

  const size = new THREE.Vector2();
  function update(dist) {
    const b = Math.floor(dist / SLOT), phase = dist - b * SLOT;
    if (b !== base) { base = b; rebuild(); }
    root.position.z = phase;
    uH.value = renderer.getDrawingBufferSize(size).y;
    for (let i = 0; i < lights.length; i++) {
      const z = phase - i * SLOT, info = lampInfo(base + i);
      lights[i].position.set(info.x, info.y - .2, z);
      lights[i].intensity = 250 * info.power * smooth(z, -200, -140) * (1 - smooth(z, 0, 40));
    }
  }

  function forEachLamp(cb) {
    for (let j = 0; j < 7; j++) {
      const k = base + j;
      if (zone(k) === 'under') continue;
      const l = lampInfo(k);
      cb(l.x, l.y, root.position.z - j * SLOT);
    }
  }

  return { update, forEachLamp, zoneAt: dist => zone(Math.round(dist / SLOT)), gritTex, railMat, reflMat };
}
