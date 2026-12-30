import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { createWorld } from './world.js';
import * as track from './track.js';
import { createDust } from './dust.js';

let booted = false;
export function startGame(mount) {
if (booted) return;
booted = true;

/* ================= CONSTANTS ================= */
const LANES = [-5.4, -1.8, 1.8, 5.4];
const ROAD_W = 17.8;
const CHUNK = 40;
const EYE = new THREE.Vector3(-0.38, 1.22, 0);   // left-hand drive, cockpit origin
const SEAT_UP = 0.035, SEAT_BACK = 0.145;          // camera offset: relaxed, sporty seating
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches ? .3 : 1;
const FOG = 0x0a0b12;

const rand = (a, b) => a + Math.random() * (b - a);
const clamp = THREE.MathUtils.clamp;
const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));
const smooth = THREE.MathUtils.smoothstep;

/* The only spot lights are the headlights. Cap their near-field falloff so that a truck, wall or
   barrier right in front of the bumper cannot receive runaway energy and bloom into a white blob. */
THREE.ShaderChunk.lights_pars_begin = THREE.ShaderChunk.lights_pars_begin.replace(
  'getDistanceAttenuation( lightDistance, spotLight.distance, spotLight.decay )',
  'getDistanceAttenuation( max( lightDistance, 14.0 ), spotLight.distance, spotLight.decay )');

/* ================= RENDERER ================= */
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
let pixelRatio = Math.min(window.devicePixelRatio, 1.25);
renderer.setPixelRatio(pixelRatio);
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.22;
mount.appendChild(renderer.domElement);
const MAXANI = renderer.capabilities.getMaxAnisotropy();

const scene = new THREE.Scene();
scene.background = new THREE.Color(FOG);
scene.fog = new THREE.FogExp2(FOG, 0.0078);
const camera = new THREE.PerspectiveCamera(64, innerWidth / innerHeight, 0.05, 1200);

/* ================= TEXTURE HELPERS ================= */
function makeCanvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d')]; }
function tex(canvas, srgb = false, repeat = true) {
  const t = new THREE.CanvasTexture(canvas);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = MAXANI;
  return t;
}
// tileable value noise
function noiseField(w, h, cells, seedArr) {
  const g = seedArr || Array.from({ length: cells * cells }, Math.random);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const fy = y / h * cells, iy = fy | 0; let ty = fy - iy; ty = ty * ty * (3 - 2 * ty);
    for (let x = 0; x < w; x++) {
      const fx = x / w * cells, ix = fx | 0; let tx = fx - ix; tx = tx * tx * (3 - 2 * tx);
      const a = g[iy * cells + ix], b = g[iy * cells + (ix + 1) % cells];
      const c = g[((iy + 1) % cells) * cells + ix], d = g[((iy + 1) % cells) * cells + (ix + 1) % cells];
      out[y * w + x] = (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
    }
  }
  return out;
}
function fieldToCanvas(w, h, fn) {
  const [c, x] = makeCanvas(w, h);
  const img = x.createImageData(w, h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const v = fn(i, j, j * w + i), p = (j * w + i) * 4;
    img.data[p] = img.data[p + 1] = img.data[p + 2] = v; img.data[p + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  return c;
}
function normalFromHeight(h, w, ht, strength) {
  const [c, x] = makeCanvas(w, ht);
  const img = x.createImageData(w, ht);
  for (let j = 0; j < ht; j++) for (let i = 0; i < w; i++) {
    const l = h[j * w + (i - 1 + w) % w], r = h[j * w + (i + 1) % w];
    const u = h[((j - 1 + ht) % ht) * w + i], d = h[((j + 1) % ht) * w + i];
    let nx = (l - r) * strength, ny = (d - u) * -strength, nz = 1;
    const len = Math.hypot(nx, ny, nz), p = (j * w + i) * 4;
    img.data[p] = (nx / len * .5 + .5) * 255;
    img.data[p + 1] = (ny / len * .5 + .5) * 255;
    img.data[p + 2] = (nz / len * .5 + .5) * 255;
    img.data[p + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  return c;
}

/* ================= ASPHALT PBR ================= */
function makeRoadMaterial() {
  const W = 1024, H = 2048;
  const big = noiseField(W, H, 12), mid = noiseField(W, H, 64);
  const [cc, cx] = makeCanvas(W, H);
  const img = cx.createImageData(W, H);
  const pxm = W / ROAD_W;
  const tracks = [];
  LANES.forEach(l => tracks.push((l - .8 + ROAD_W / 2) * pxm, (l + .8 + ROAD_W / 2) * pxm));
  const trackX = new Float32Array(W);
  for (let i = 0; i < W; i++) for (const t of tracks) trackX[i] = Math.max(trackX[i], Math.exp(-(((i - t) / 16) ** 2)));
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const k = j * W + i;
    let v = 34 + (big[k] - .5) * 16 + (mid[k] - .5) * 12 + (Math.random() - .5) * 22 - trackX[i] * 7;
    const r = Math.random();
    if (r > .985) v += 38; else if (r < .02) v -= 18;
    const p = k * 4;
    img.data[p] = v; img.data[p + 1] = v; img.data[p + 2] = v + 3; img.data[p + 3] = 255;
  }
  cx.putImageData(img, 0, 0);
  // tar crack sealing
  cx.strokeStyle = 'rgba(6,6,8,.75)'; cx.lineCap = 'round';
  for (let n = 0; n < 26; n++) {
    let x = rand(40, W - 40), y = rand(100, H - 400); cx.lineWidth = rand(1.5, 4); cx.beginPath(); cx.moveTo(x, y);
    for (let s = 0; s < 14; s++) { x += rand(-9, 9); y += rand(8, 26); cx.lineTo(x, y); }
    cx.stroke();
  }
  // markings: white only — one-way highway
  const lineW = 0.16 * pxm, pym = H / CHUNK;
  function paint(xm, y0, len) {
    const x = (xm + ROAD_W / 2) * pxm - lineW / 2;
    cx.fillStyle = 'rgba(218,220,214,.93)'; cx.fillRect(x, y0, lineW, len);
    for (let n = 0; n < len * .7; n++) {
      cx.fillStyle = `rgba(30,30,34,${rand(.25, .8)})`;
      cx.fillRect(x + rand(-1, lineW), y0 + rand(0, len), rand(1, 3), rand(1, 4));
    }
  }
  [-3.6, 0, 3.6].forEach(x => { for (let d = 0; d < CHUNK; d += 10) paint(x, (d + 1) * pym, 4 * pym); });
  paint(-7.3, 0, H); paint(7.3, 0, H);

  // roughness: matte, slightly damp asphalt (0.65 - 0.85)
  const RW = 512, RH = 1024;
  const wet = noiseField(RW, RH, 9), wet2 = noiseField(RW, RH, 27);
  const rough = fieldToCanvas(RW, RH, (i, j, k) => {
    const damp_ = smooth(wet[k] * .7 + wet2[k] * .3, .52, .7);
    const v = .81 - damp_ * .11 - trackX[i * 2] * .05 + (Math.random() - .5) * .07;
    return clamp(v, .65, .85) * 255;
  });
  // grit normal (tiled finer than the colour map)
  const S = 512, a = noiseField(S, S, 128), b = noiseField(S, S, 48), hgt = new Float32Array(S * S);
  for (let k = 0; k < S * S; k++) hgt[k] = a[k] * .7 + b[k] * .5 + Math.random() * .35;
  const nrm = tex(normalFromHeight(hgt, S, S, 1.8)); nrm.repeat.set(5, 11);
    return new THREE.MeshStandardMaterial({
    map: tex(cc, true), roughnessMap: tex(rough), normalMap: nrm,
    normalScale: new THREE.Vector2(.55, .55), roughness: 1, metalness: 0, envMapIntensity: 0.18
  });
}

/* ================= LEATHER / GRAIN PBR ================= */
function makeLeather() {
  const S = 512, N = 42, pts = [];
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) pts.push([(i + Math.random()) / N, (j + Math.random()) / N]);
  const h = new Float32Array(S * S), fine = noiseField(S, S, 160), patch = noiseField(S, S, 7);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / S, v = y / S, ci = u * N | 0, cj = v * N | 0;
    let f1 = 9, f2 = 9;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const ni = (ci + di + N) % N, nj = (cj + dj + N) % N, p = pts[nj * N + ni];
      let dx = p[0] - u, dy = p[1] - v; dx -= Math.round(dx); dy -= Math.round(dy);
      const d = Math.sqrt(dx * dx + dy * dy) * N;
      if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) f2 = d;
    }
    h[y * S + x] = smooth(f2 - f1, 0, .45) * .8 + fine[y * S + x] * .3;
  }
  return {
    map: tex(fieldToCanvas(S, S, (i, j, k) => 40 + h[k] * 26 + (patch[k] - .5) * 16), true),
    normal: tex(normalFromHeight(h, S, S, 2.4)),
    rough: tex(fieldToCanvas(S, S, (i, j, k) => clamp(.95 - h[k] * .38 + (patch[k] - .5) * .45, .3, 1) * 255))
  };
}
const leather = makeLeather();
function leatherMat(rx, ry, color = 0xffffff, rough = 0.92, ns = 0.8) {
  const c = t => { const n = t.clone(); n.repeat.set(rx, ry); n.needsUpdate = true; return n; };
  return new THREE.MeshStandardMaterial({
    color, map: c(leather.map), normalMap: c(leather.normal), roughnessMap: c(leather.rough),
    roughness: rough, metalness: 0.04, normalScale: new THREE.Vector2(ns, ns), envMapIntensity: .35
  });
}

/* ================= GLOW / STREAK TEXTURES ================= */
function radialTex(stops) {
  const [c, x] = makeCanvas(256, 256);
  const g = x.createRadialGradient(128, 128, 0, 128, 128, 128);
  stops.forEach(s => g.addColorStop(s[0], `rgba(255,255,255,${s[1]})`));
  x.fillStyle = g; x.fillRect(0, 0, 256, 256);
  return tex(c, true, false);
}
const glowTex = radialTex([[0, 1], [.08, .6], [.3, .14], [1, 0]]);
const poolTex = radialTex([[0, .9], [.4, .4], [.75, .1], [1, 0]]);
const streakTex = (() => {
  const [c, x] = makeCanvas(128, 512);
  for (let j = 0; j < 512; j += 2) {
    const ay = Math.sin(Math.PI * j / 512) ** 2, w = rand(18, 62) * (0.4 + ay * .6), off = rand(-7, 7);
    const g = x.createLinearGradient(64 - w + off, 0, 64 + w + off, 0);
    g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(.5, `rgba(255,255,255,${ay * rand(.25, 1)})`); g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g; x.fillRect(0, j, 128, 2);
  }
  return tex(c, true, false);
})();
const addMat = (map, color, opacity, fog = false) => new THREE.MeshBasicMaterial({
  map, color, opacity, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog,
  polygonOffset: true, polygonOffsetFactor: -4
});
const flatPlane = (w, l) => new THREE.PlaneGeometry(w, l).rotateX(-Math.PI / 2);
function glowSprite(color, size, opacity = 1, fog = false) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color, opacity, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog }));
  s.scale.setScalar(size); return s;
}

/* ================= SKY + ENVIRONMENT ================= */
const sky = new THREE.Mesh(new THREE.SphereGeometry(900, 48, 24), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: { horizon: { value: new THREE.Color(FOG) } },
  vertexShader: `varying vec3 d; void main(){ d=normalize(position); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
  fragmentShader: `uniform vec3 horizon; varying vec3 d;
    float h(vec3 p){return fract(sin(dot(p,vec3(12.9898,78.233,37.719)))*43758.5453);}
    float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
      return mix(mix(h(vec3(i,1.)),h(vec3(i+vec2(1,0),1.)),f.x),mix(h(vec3(i+vec2(0,1),1.)),h(vec3(i+1.,1.)),f.x),f.y);}
    void main(){
      float y=max(d.y,0.);
      vec3 c=mix(horizon,vec3(.0012,.0018,.006),smoothstep(0.,.45,y));
      c+=vec3(.028,.011,.004)*exp(-pow((y-.06)*14.,2.))*(.5+.5*n(d.xz*5.));
      vec2 q=d.xz/(d.y+.25);
      float cl=n(q*2.)*.6+n(q*5.)*.3+n(q*13.)*.1;
      c+=vec3(.014,.010,.012)*smoothstep(.45,.85,cl)*smoothstep(.03,.2,y)*(1.-y);
      vec3 cell=floor(d*380.);
      c+=vec3(.6,.7,1.)*step(.9975,h(cell))*h(cell+3.)*smoothstep(.12,.4,y)*(1.-smoothstep(.4,.7,cl));
      gl_FragColor=vec4(c,1.);
    }`
}));
sky.renderOrder = -10;
scene.add(sky);

{ // environment map for wet / glossy reflections
  const es = new THREE.Scene();
  es.background = new THREE.Color(0x05060b);
  const panel = (col, mul, w, h, x, y, z) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(col).multiplyScalar(mul), side: THREE.DoubleSide }));
    m.position.set(x, y, z); m.lookAt(0, 0, 0); es.add(m);
  };
  for (let i = 0; i < 8; i++) {
    panel(0xff9a3c, 2.6, 1.2, .5, -9, 6, -30 + i * 8);
    panel(0xff9a3c, 2.6, 1.2, .5, 9, 6, -26 + i * 8);
  }
  panel(0x241a2a, 1, 80, 6, 0, 2, -40); panel(0x10131f, 1, 40, 40, 0, 30, 0);
  const pm = new THREE.PMREMGenerator(renderer);
  scene.environment = pm.fromScene(es, 0.02).texture;
  pm.dispose();
}

/* ================= WORLD ================= */
const roadMat = makeRoadMaterial();
const world = createWorld({ scene, renderer, roadMat, noiseField, fieldToCanvas, makeCanvas, tex, normalFromHeight, addMat, poolTex, glowTex });
const { gritTex, railMat, reflMat } = world;

/* ================= LIGHTING ================= */
scene.add(new THREE.HemisphereLight(0x46557c, 0x17100a, 0.8));

/* ================= PLAYER CAR ================= */
const car = new THREE.Group(); scene.add(car);
const cockpit = new THREE.Group(); cockpit.position.copy(EYE); car.add(cockpit);
car.add(camera);

const HEAD_POWER = 430;
const headlights = [];
for (const s of [-.65, .65]) {
  const sp = new THREE.SpotLight(0xe6ecff, HEAD_POWER, 190, 0.36, 0.9, 1.2);
  sp.position.set(s, .95, -2.6);
  sp.target.position.set(s * 2.2, 0, -45);
  car.add(sp, sp.target);
  headlights.push(sp);
}
// soft beam pool on the tarmac; its vertices are draped over the road each frame
const beamGeo = new THREE.PlaneGeometry(9, 34, 2, 12).rotateX(-Math.PI / 2);
const beamRest = beamGeo.attributes.position.array.slice();
const beamPool = new THREE.Mesh(beamGeo, addMat(poolTex, 0x9fb2d8, .022, true));
beamPool.frustumCulled = false; scene.add(beamPool);
const beamPoint = new THREE.Vector3();
function drapeBeam() {
  const p = beamGeo.attributes.position, skew = Math.sin(car.rotation.y);
  for (let i = 0; i < p.count; i++) {
    const ahead = 24 - beamRest[i * 3 + 2];
    world.toLocal(ahead, S.x + beamRest[i * 3] - skew * ahead, .035, beamPoint);
    p.setXYZ(i, beamPoint.x, beamPoint.y, beamPoint.z);
  }
  p.needsUpdate = true;
}

// wide, low fog lamps: only lit once the street lights are gone
const fogLamp = new THREE.SpotLight(0xffe2b0, 0, 70, .95, .9, 1.2);
fogLamp.position.set(0, .7, -2.6); fogLamp.target.position.set(0, -.6, -18);
car.add(fogLamp, fogLamp.target);

const gaugeLight = new THREE.PointLight(0xff7a18, 0.028, 1.1, 2);
gaugeLight.position.set(EYE.x, EYE.y - .25, -.64); car.add(gaugeLight);
const radioLight = new THREE.PointLight(0xff8a22, 0.01, .8, 2);
radioLight.position.set(EYE.x + .34, EYE.y - .33, -.6); car.add(radioLight);
const cabinFill = new THREE.PointLight(0x8796c0, 0.3, 2.6, 2);
cabinFill.position.set(EYE.x + .25, EYE.y + .2, -.25); car.add(cabinFill);

/* ================= COCKPIT ================= */
const dashMat = leatherMat(5, 5);
const padMat = leatherMat(3, 1.5, 0xdddddd, .85);
const rimMat = leatherMat(14, 1.5, 0xbbbbbb, .72, .6);
const trimMat = leatherMat(2, 2, 0x8a8a90, .7, .4);
const blackGloss = new THREE.MeshStandardMaterial({ color: 0x07070a, roughness: .25, metalness: .3 });
const chrome = new THREE.MeshStandardMaterial({ color: 0x8d9095, roughness: .25, metalness: 1 });
const stitchMat = new THREE.MeshStandardMaterial({ color: 0x565049, roughness: .9 });

function add(geo, mat, x = 0, y = 0, z = 0, parent = cockpit) {
  const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); parent.add(m); return m;
}
const rbox = (w, h, d, r = .01) => new RoundedBoxGeometry(w, h, d, 3, Math.min(r, w / 2.1, h / 2.1, d / 2.1));
function tube(points, r, mat, seg = 40) {
  const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)));
  return add(new THREE.TubeGeometry(curve, seg, r, 10), mat);
}

// main dashboard body: side profile extruded across the cabin
const dp = new THREE.Shape();
dp.moveTo(.73, -.75); dp.lineTo(.73, -.235); dp.quadraticCurveTo(.732, -.21, .77, -.207);
dp.quadraticCurveTo(.95, -.188, 1.08, -.212); dp.lineTo(1.12, -.75); dp.closePath();
const dashGeo = new THREE.ExtrudeGeometry(dp, { depth: 2.02, bevelEnabled: true, bevelSize: .006, bevelThickness: .006, bevelSegments: 2, curveSegments: 16 }).rotateY(Math.PI / 2);
add(dashGeo, dashMat, -.64, 0, 0);
tube([[-.64, -.228, -.728], [.0, -.23, -.727], [.7, -.228, -.728], [1.36, -.228, -.728]], .0016, stitchMat);
// windscreen cowl + defroster slots
add(rbox(2.05, .025, .07), blackGloss, .37, -.208, -1.1);
for (let i = 0; i < 22; i++) add(rbox(.045, .004, .008, .002), blackGloss, .12 + i * .048, -.19, -.96);

// instrument binnacle hood (sculpted arch)
const hs = new THREE.Shape();
hs.moveTo(-.232, -.4); hs.lineTo(-.228, -.26); hs.bezierCurveTo(-.22, -.175, -.15, -.166, 0, -.166);
hs.bezierCurveTo(.15, -.166, .22, -.175, .228, -.26); hs.lineTo(.232, -.4);
hs.lineTo(.192, -.4); hs.lineTo(.19, -.25); hs.bezierCurveTo(.186, -.207, .15, -.201, 0, -.201);
hs.bezierCurveTo(-.15, -.201, -.186, -.207, -.19, -.25); hs.lineTo(-.192, -.4); hs.closePath();
add(new THREE.ExtrudeGeometry(hs, { depth: .055, bevelEnabled: true, bevelSize: .007, bevelThickness: .008, bevelSegments: 4, curveSegments: 24 }), padMat, 0, 0, -.74);

/* ---- instrument cluster canvas ---- */
const [gc, g2] = makeCanvas(1440, 600);
const [bgc, bg] = makeCanvas(1440, 600);
const A0 = Math.PI * .75, SW = Math.PI * 1.5;
const AMBER = '#ff8a1e';
function dial(x, cx, cy, r, max, major, minor, label, fmt, red, a0 = A0, sw = SW) {
  const g = x.createRadialGradient(cx, cy, r * .2, cx, cy, r);
  g.addColorStop(0, '#0d0b0a'); g.addColorStop(1, '#030303');
  x.fillStyle = g; x.beginPath(); x.arc(cx, cy, r, 0, 7); x.fill();
  x.lineWidth = 7; x.strokeStyle = '#2c2a28'; x.stroke();
  x.lineWidth = 2; x.strokeStyle = 'rgba(255,190,130,.25)'; x.beginPath(); x.arc(cx, cy, r - 5, 0, 7); x.stroke();
  for (let v = 0; v <= max + 1e-6; v += minor) {
    const a = a0 + v / max * sw, isMaj = Math.abs(v / major - Math.round(v / major)) < 1e-6;
    const len = isMaj ? r * .13 : r * .065;
    x.strokeStyle = red && v >= red ? '#ff2a12' : AMBER; x.lineWidth = isMaj ? 6 : 3;
    x.beginPath(); x.moveTo(cx + Math.cos(a) * (r - 14), cy + Math.sin(a) * (r - 14));
    x.lineTo(cx + Math.cos(a) * (r - 14 - len), cy + Math.sin(a) * (r - 14 - len)); x.stroke();
    if (isMaj && fmt) {
      x.fillStyle = AMBER; x.font = `bold ${r * .13}px Arial`; x.textAlign = 'center'; x.textBaseline = 'middle';
      x.fillText(fmt(v), cx + Math.cos(a) * r * .67, cy + Math.sin(a) * r * .67);
    }
  }
  if (red) { x.strokeStyle = '#e8210c'; x.lineWidth = 12; x.beginPath(); x.arc(cx, cy, r - 12, a0 + red / max * sw, a0 + sw); x.stroke(); }
  x.fillStyle = '#e0a06a'; x.font = `${Math.max(22, r * .1)}px Arial`; x.textAlign = 'center';
  x.fillText(label, cx, cy - r * .28);
}
bg.fillStyle = '#060505'; bg.fillRect(0, 0, 1440, 600);
dial(bg, 135, 320, 118, 1, .5, .125, 'FUEL', v => v === 0 ? 'E' : v === 1 ? 'F' : '½', 0, Math.PI * .95, Math.PI * 1.1);
dial(bg, 462, 284, 240, 260, 20, 10, 'km/h', v => v % 40 === 0 ? v : '', 0);
dial(bg, 978, 284, 240, 7, 1, .25, '1/min x1000', v => v, 6.5);
dial(bg, 1305, 320, 118, 1, .5, .125, 'TEMP', v => v === 0 ? 'C' : v === 1 ? 'H' : '', 0, Math.PI * .95, Math.PI * 1.1);

function needle(cx, cy, len, a, w) {
  g2.save(); g2.translate(cx, cy); g2.rotate(a);
  g2.shadowColor = '#ff4a10'; g2.shadowBlur = 18; g2.fillStyle = '#ff5a1c';
  g2.beginPath(); g2.moveTo(-len * .18, -w); g2.lineTo(len, -w * .22); g2.lineTo(len, w * .22); g2.lineTo(-len * .18, w); g2.fill();
  g2.restore();
  g2.fillStyle = '#111'; g2.beginPath(); g2.arc(cx, cy, w * 3.1, 0, 7); g2.fill();
  g2.strokeStyle = '#38332f'; g2.lineWidth = 3; g2.stroke();
}
function lamp2(x, on, color, draw) {
  g2.save(); g2.translate(x, 562);
  g2.fillStyle = g2.strokeStyle = on ? color : '#201a16'; g2.lineWidth = 5;
  if (on) { g2.shadowColor = color; g2.shadowBlur = 16; }
  draw(); g2.restore();
}
const txt = s => () => { g2.font = 'bold 28px Arial'; g2.textAlign = 'center'; g2.textBaseline = 'middle'; g2.fillText(s, 0, 0); };
let odo = 184302.4, temp = .2, fuel = .72;
function drawCluster(S, time) {
  g2.drawImage(bgc, 0, 0);
  // odometer + gear window
  g2.fillStyle = '#140a04'; g2.fillRect(377, 372, 170, 44); g2.fillRect(920, 372, 116, 58);
  g2.fillStyle = '#ffa040'; g2.textAlign = 'center'; g2.textBaseline = 'middle';
  g2.font = 'bold 30px monospace'; g2.fillText(odo.toFixed(1).padStart(8, '0'), 462, 395);
  g2.font = 'bold 44px monospace'; g2.fillText(S.speed < .3 && S.throttle === 0 ? 'N' : 'D' + (S.gear + 1), 978, 402);
  g2.font = '24px Arial'; g2.fillText('km', 462, 440);
  needle(135, 320, 92, Math.PI * .95 + fuel * Math.PI * 1.1, 6);
  needle(462, 284, 205, A0 + clamp(S.speed * 3.6, 0, 268) / 260 * SW, 9);
  needle(978, 284, 205, A0 + clamp(S.rpm / 7000, 0, 1.03) * SW, 9);
  needle(1305, 320, 92, Math.PI * .95 + temp * Math.PI * 1.1, 6);
  const blink = (time * 2.6 % 1) < .5, boot = time < 1.6;
  lamp2(560, boot || (S.steer < -.5 && blink), '#35e06a', () => { g2.beginPath(); g2.moveTo(-22, 0); g2.lineTo(0, -16); g2.lineTo(0, -7); g2.lineTo(20, -7); g2.lineTo(20, 7); g2.lineTo(0, 7); g2.lineTo(0, 16); g2.fill(); });
  lamp2(880, boot || (S.steer > .5 && blink), '#35e06a', () => { g2.beginPath(); g2.moveTo(22, 0); g2.lineTo(0, -16); g2.lineTo(0, -7); g2.lineTo(-20, -7); g2.lineTo(-20, 7); g2.lineTo(0, 7); g2.lineTo(0, 16); g2.fill(); });
  lamp2(640, boot || S.handbrake, '#ff2a1a', () => { g2.beginPath(); g2.arc(0, 0, 17, 0, 7); g2.stroke(); txt('P')(); });
  lamp2(720, true, '#3a86ff', () => { g2.beginPath(); g2.arc(8, 0, 15, -Math.PI / 2, Math.PI / 2); g2.closePath(); g2.stroke(); for (let i = -10; i <= 10; i += 10) { g2.beginPath(); g2.moveTo(-24, i); g2.lineTo(-2, i); g2.stroke(); } });
  lamp2(800, boot || S.abs, '#ffb01e', txt('ABS'));
  lamp2(310, boot || S.damage > 0, '#ffb01e', txt('CHECK'));
  lamp2(1130, S.boost, '#ff5a1c', txt('BOOST'));
  lamp2(1220, S.rpm > 6000, '#ff2a1a', () => { g2.beginPath(); g2.arc(0, 0, 13, 0, 7); g2.fill(); });
  clusterTex.needsUpdate = true;
}
const clusterTex = tex(gc, true, false);
add(new THREE.PlaneGeometry(.37, .154), new THREE.MeshBasicMaterial({ map: clusterTex, color: new THREE.Color(1.3, 1.3, 1.3), fog: false }), 0, -.285, -.718);
add(rbox(.47, .035, .06), padMat, 0, -.387, -.71);

/* ---- steering wheel (clean, unobstructed) ---- */
const wheelMount = new THREE.Group(); wheelMount.position.set(0, -.322, -.52); wheelMount.rotation.x = -.3; cockpit.add(wheelMount);
const wheel = new THREE.Group(); wheelMount.add(wheel);
add(new THREE.TorusGeometry(.178, .0165, 24, 120), rimMat, 0, 0, 0, wheel);
add(new THREE.TorusGeometry(.178, .0022, 6, 120), stitchMat, 0, 0, .0158, wheel).scale.setScalar(.99);
for (const a of [.62, Math.PI - .62]) { // thumb grips
  const t = add(new THREE.TorusGeometry(.176, .02, 16, 20, .28), rimMat, 0, 0, 0, wheel); t.rotation.z = a - .5 * .28 - (a < 1.5 ? .25 : -.25);
}
function spoke(angle, wIn, wOut) {
  const s = new THREE.Shape();
  s.moveTo(.04, -wIn / 2); s.quadraticCurveTo(.1, -wOut / 2, .168, -wOut / 2);
  s.lineTo(.168, wOut / 2); s.quadraticCurveTo(.1, wOut / 2, .04, wIn / 2); s.closePath();
  const m = add(new THREE.ExtrudeGeometry(s, { depth: .012, bevelEnabled: true, bevelSize: .005, bevelThickness: .006, bevelSegments: 3 }), padMat, 0, -.008, -.012, wheel);
  m.rotation.z = angle; return m;
}
spoke(-.17, .075, .032); spoke(Math.PI + .17, .075, .032); spoke(-Math.PI / 2, .065, .04);
const hubS = new THREE.Shape();
hubS.moveTo(-.078, .025); hubS.quadraticCurveTo(-.075, .046, -.05, .047); hubS.lineTo(.05, .047); hubS.quadraticCurveTo(.075, .046, .078, .025);
hubS.lineTo(.062, -.047); hubS.quadraticCurveTo(.055, -.062, .035, -.063); hubS.lineTo(-.035, -.063); hubS.quadraticCurveTo(-.055, -.062, -.062, -.047); hubS.closePath();
add(new THREE.ExtrudeGeometry(hubS, { depth: .022, bevelEnabled: true, bevelSize: .008, bevelThickness: .01, bevelSegments: 4, curveSegments: 12 }), padMat, 0, -.005, -.008, wheel);
{
  const [c, x] = makeCanvas(256, 256);
  x.fillStyle = '#aaa'; x.beginPath(); x.arc(128, 128, 126, 0, 7); x.fill();
  x.fillStyle = '#0a0a0c'; x.beginPath(); x.arc(128, 128, 118, 0, 7); x.fill();
  [['#e9eef2', Math.PI], ['#1667b7', -Math.PI / 2], ['#e9eef2', 0], ['#1667b7', Math.PI / 2]].forEach(([col, a]) => { x.fillStyle = col; x.beginPath(); x.moveTo(128, 128); x.arc(128, 128, 76, a, a + Math.PI / 2); x.fill(); });
  x.fillStyle = '#ddd'; x.font = 'bold 34px Arial'; x.textAlign = 'center'; x.textBaseline = 'middle';
  [['B', -2.36], ['M', -1.57], ['W', -.78]].forEach(([l, a]) => x.fillText(l, 128 + Math.cos(a) * 97, 128 + Math.sin(a) * 97));
  add(new THREE.CircleGeometry(.022, 40), new THREE.MeshStandardMaterial({ map: tex(c, true, false), roughness: .2, metalness: .3 }), 0, -.008, .0245, wheel);
}
[0x2a8fd8, 0x1b2d78, 0xc4161c].forEach((col, i) => add(new THREE.BoxGeometry(.006, .02, .002), new THREE.MeshStandardMaterial({ color: col, roughness: .4 }), -.012 + i * .007, -.135, .0078, wheel));
// column + stalks
add(new THREE.CylinderGeometry(.04, .055, .2, 20).rotateX(Math.PI / 2 - .3), trimMat, 0, -.36, -.65);
for (const s of [-1, 1]) {
  const st = add(new THREE.CylinderGeometry(.008, .01, .14, 10), blackGloss, s * .15, -.345, -.64); st.rotation.z = s * 1.3;
}

/* ---- centre console (angled towards the driver) ---- */
const consoleG = new THREE.Group(); consoleG.position.set(.385, -.35, -.69); consoleG.rotation.y = -.3; cockpit.add(consoleG);
add(rbox(.27, .34, .07, .02), trimMat, 0, -.03, -.02, consoleG);
const [rc, rx] = makeCanvas(512, 600);
function drawRadio() {
  rx.fillStyle = '#08080a'; rx.fillRect(0, 0, 512, 600);
  const lcd = (x, y, w, h) => { rx.fillStyle = '#1c0b02'; rx.fillRect(x, y, w, h); rx.strokeStyle = '#333'; rx.lineWidth = 3; rx.strokeRect(x, y, w, h); };
  const d = new Date();
  lcd(96, 30, 320, 90);
  rx.fillStyle = '#ff9a2a'; rx.textAlign = 'center'; rx.textBaseline = 'middle';
  rx.font = 'bold 40px monospace'; rx.fillText('FM 101.9 ST', 256, 62);
  rx.font = '28px monospace'; rx.fillText(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}  RDS`, 256, 100);
  rx.font = 'bold 20px Arial';
  ['1', '2', '3', '4', '5', '6'].forEach((n, i) => { rx.fillStyle = '#1b1b1f'; rx.fillRect(60 + i * 66, 140, 58, 34); rx.fillStyle = '#e8812a'; rx.fillText(n, 89 + i * 66, 158); });
  for (const x of [48, 464]) { rx.fillStyle = '#222228'; rx.beginPath(); rx.arc(x, 76, 30, 0, 7); rx.fill(); rx.fillStyle = '#ff9a2a'; rx.fillRect(x - 2, 50, 4, 18); }
  rx.fillStyle = '#e8812a'; rx.fillText('BAVARIA  C  BUSINESS', 256, 200);
  lcd(60, 240, 392, 60); rx.fillStyle = '#ff9a2a'; rx.font = 'bold 32px monospace'; rx.fillText('OUT 7.5°C   AUTO', 256, 272);
  for (let i = 0; i < 3; i++) {
    const x = 110 + i * 146;
    rx.fillStyle = '#19191d'; rx.beginPath(); rx.arc(x, 400, 56, 0, 7); rx.fill(); rx.strokeStyle = '#3b3b42'; rx.lineWidth = 6; rx.stroke();
    for (let t = 0; t < 9; t++) { const a = Math.PI * .75 + t / 8 * Math.PI * 1.5; rx.fillStyle = t < 4 && i === 0 ? '#4a8cff' : '#ff8a2a'; rx.fillRect(x + Math.cos(a) * 68 - 2, 400 + Math.sin(a) * 68 - 2, 5, 5); }
    rx.fillStyle = '#ff9a2a'; rx.fillRect(x - 3, 350, 6, 26);
  }
  ['A/C', '⌂', '▲', '⟳', 'REAR'].forEach((n, i) => { rx.fillStyle = '#1b1b1f'; rx.fillRect(48 + i * 84, 500, 76, 50); rx.fillStyle = '#e8812a'; rx.font = 'bold 24px Arial'; rx.fillText(n, 86 + i * 84, 526); });
}
drawRadio();
const radioTex = tex(rc, true, false);
add(new THREE.PlaneGeometry(.23, .27), new THREE.MeshBasicMaterial({ map: radioTex, color: new THREE.Color(1.05, 1.05, 1.05) }), 0, -.055, .0165, consoleG);
function vent(w, x, y, z, parent) {
  add(rbox(w + .016, .062, .016, .008), blackGloss, x, y, z, parent);
  for (let i = 0; i < 4; i++) add(rbox(w, .005, .01, .002), trimMat, x, y - .019 + i * .013, z + .01, parent);
  add(rbox(.006, .05, .008, .002), chrome, x, y, z + .016, parent);
}
vent(.095, -.062, .115, .02, consoleG); vent(.095, .062, .115, .02, consoleG);
// tunnel + shifter
add(rbox(.24, .1, .5, .04), padMat, .4, -.66, -.45).rotation.x = .12;
add(new THREE.CylinderGeometry(.008, .012, .13, 10), chrome, .38, -.56, -.5);
add(new THREE.SphereGeometry(.033, 24, 16).scale(1, 1.15, 1), rimMat, .38, -.49, -.5);
// outer vents + passenger side trim
vent(.09, -.36, -.29, -.72, cockpit); vent(.11, 1.14, -.29, -.72, cockpit);
const [wc, wx] = makeCanvas(1024, 64);
wx.fillStyle = '#2a1308'; wx.fillRect(0, 0, 1024, 64);
for (let i = 0; i < 260; i++) { wx.strokeStyle = `rgba(${rand(60, 130) | 0},${rand(25, 55) | 0},10,${rand(.1, .5)})`; wx.lineWidth = rand(.5, 3); const y = rand(0, 64); wx.beginPath(); wx.moveTo(0, y); wx.bezierCurveTo(300, y + rand(-14, 14), 700, y + rand(-14, 14), 1024, y + rand(-8, 8)); wx.stroke(); }
const woodMat = new THREE.MeshStandardMaterial({ map: tex(wc, true), roughness: .18, metalness: .1 });
add(rbox(.76, .035, .012, .005), woodMat, .93, -.355, -.722);
add(rbox(.62, .2, .03, .012), dashMat, .92, -.49, -.722);
add(rbox(.07, .018, .012, .005), chrome, .92, -.42, -.702);
add(rbox(.24, .2, .03, .012), dashMat, -.45, -.5, -.722);

// doors
for (const s of [-1, 1]) {
  const x = s < 0 ? -.67 : 1.43;
  add(rbox(.1, .5, 1.3, .03), dashMat, x, -.52, -.42);
  add(rbox(.07, .045, 1.25, .02), padMat, x - s * .025, -.25, -.44);
  add(rbox(.02, .025, .9, .008), woodMat, x - s * .056, -.31, -.46);
}

// floor, extended headliner and B-pillars (visible from the further-back seat)
add(rbox(2.2, .05, 1.5, .01), trimMat, .38, -.82, -.35);
add(rbox(1.9, .08, .6, .03), trimMat, .38, .43, .18);
for (const x of [-.7, 1.46]) add(rbox(.08, .8, .1, .03), trimMat, x, .08, .34);
// A-pillars, roof header, windscreen seal
tube([[-.67, -.22, -1.1], [-.59, .04, -.85], [-.48, .3, -.56], [-.4, .4, -.36]], .038, trimMat);
tube([[-.63, -.21, -1.11], [-.55, .04, -.86], [-.445, .29, -.575], [-.36, .385, -.38]], .009, blackGloss);
tube([[1.43, -.22, -1.1], [1.35, .04, -.85], [1.24, .3, -.56], [1.16, .4, -.36]], .045, trimMat);
tube([[1.39, -.21, -1.11], [1.31, .04, -.86], [1.2, .29, -.575], [1.12, .385, -.38]], .009, blackGloss);
tube([[-.46, .3, -.56], [-.1, .3, -.58], [.38, .305, -.59], [.9, .3, -.58], [1.22, .3, -.56]], .035, trimMat);
add(rbox(1.9, .08, .5, .03), trimMat, .38, .41, -.34);
add(rbox(.34, .022, .13, .008), padMat, .0, .34, -.53).rotation.x = .5;
// wipers
tube([[-.35, -.195, -1.12], [.05, -.18, -1.13], [.42, -.165, -1.14]], .006, blackGloss);
tube([[.45, -.196, -1.12], [.85, -.182, -1.13], [1.2, -.168, -1.14]], .006, blackGloss);

/* ---- hood (sculpted, clear-coated) ---- */
{
  const geo = new THREE.PlaneGeometry(1.72, 1.55, 60, 24).rotateX(-Math.PI / 2);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i), t = (.775 - z) / 1.55, u = x / .86;
    const bulge = .045 * Math.exp(-((u / .38) ** 2)) + .014 * Math.exp(-(((Math.abs(u) - .43) / .035) ** 2)) + .03 * Math.exp(-(((Math.abs(u) - .9) / .08) ** 2));
    p.setY(i, bulge - t * t * .15 - u * u * u * u * .06);
    p.setX(i, x * (1 - t * .1));
  }
  geo.computeVertexNormals();
  add(geo, new THREE.MeshPhysicalMaterial({ color: 0x050a14, metalness: .65, roughness: .3, clearcoat: .8, clearcoatRoughness: .2, envMapIntensity: .55 }), .38, -.34, -1.9);
}

/* ---- mirrors (live reflection) ---- */
const mirrorRT = new THREE.WebGLRenderTarget(480, 150, { type: THREE.HalfFloatType });
const mirrorCam = new THREE.PerspectiveCamera(17, 3.2, 1.5, 600);
mirrorCam.position.set(0, 1.35, 2.4); mirrorCam.rotation.y = Math.PI; car.add(mirrorCam);
function mirrorMat(u0, uw) {
  const g = new THREE.PlaneGeometry(1, 1);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setX(i, u0 + (1 - uv.getX(i)) * uw);
  return [g, new THREE.MeshBasicMaterial({ map: mirrorRT.texture, color: 0xc8d0dc, fog: false })];
}
{
  const rv = new THREE.Group(); rv.position.set(.34, .175, -.6); rv.rotation.set(.1, -.35, 0); cockpit.add(rv);
  add(rbox(.25, .082, .035, .03), blackGloss, 0, 0, 0, rv);
  const [g, m] = mirrorMat(0, 1); add(g, m, 0, 0, .019, rv).scale.set(.228, .062, 1);
  tube([[.34, .19, -.62], [.37, .26, -.62], [.38, .34, -.6]], .007, blackGloss);
  for (const s of [-1, 1]) {
    const sm = new THREE.Group(); sm.position.set(s < 0 ? -.82 : 1.58, -.14, -.95); sm.rotation.y = -s * .5; cockpit.add(sm);
    add(rbox(.22, .13, .1, .045), blackGloss, 0, 0, -.02, sm);
    const [g3, m3] = mirrorMat(s < 0 ? .62 : .03, .35); add(g3, m3, 0, 0, .032, sm).scale.set(.18, .095, 1);
    add(rbox(.1, .025, .04, .01), blackGloss, -s * .12, -.065, -.02, sm);
  }
}

/* ================= TRAFFIC ================= */
function profileGeo(pts, width, bevel) {
  const s = new THREE.Shape();
  s.moveTo(...pts[0]);
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i];
    if (p.length === 4) s.quadraticCurveTo(...p); else s.lineTo(...p);
  }
  return new THREE.ExtrudeGeometry(s, { depth: width, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel * 1.6, bevelSegments: 4, curveSegments: 10 })
    .rotateY(Math.PI / 2).translate(-width / 2, 0, 0);
}
const carTypes = [
  { // sedan
    body: profileGeo([[-2.25, .38], [-2.32, .75], [-2.3, .98, -2.05, .99], [-1.4, 1.02], [1.0, .94], [2.1, .84, 2.25, .66], [2.28, .38]], 1.66, .08),
    glass: profileGeo([[-1.55, 1.0], [-.95, 1.42, -.55, 1.43], [.2, 1.43], [.55, 1.4, 1.15, .96]], 1.4, .06),
    roof: profileGeo([[-.95, 1.43], [-.6, 1.5, .0, 1.49], [.35, 1.45]], 1.34, .04), w: 1.8, rear: 2.42, ly: .8, len: 4.7 },
  { // touring wagon
    body: profileGeo([[-2.2, .38], [-2.28, 1.0], [-1.9, 1.04], [1.0, .95], [2.1, .84, 2.25, .66], [2.28, .38]], 1.66, .08),
    glass: profileGeo([[-2.14, 1.02], [-1.95, 1.45, -1.7, 1.47], [.25, 1.47], [1.15, .96]], 1.42, .06),
    roof: profileGeo([[-1.85, 1.48], [-.8, 1.55, .3, 1.49]], 1.34, .04), w: 1.8, rear: 2.37, ly: .84, len: 4.7 },
  { // SUV
    body: profileGeo([[-2.15, .5], [-2.22, 1.2], [-1.9, 1.24], [1.0, 1.18], [2.05, 1.05, 2.2, .85], [2.22, .5]], 1.76, .09),
    glass: profileGeo([[-2.1, 1.22], [-1.92, 1.78, -1.6, 1.8], [.35, 1.8], [1.15, 1.2]], 1.55, .06),
    roof: profileGeo([[-1.8, 1.81], [-.7, 1.9, .35, 1.82]], 1.48, .04), w: 1.92, rear: 2.32, ly: 1.02, len: 4.6 },
  { // box truck
    body: profileGeo([[-4, 1.05], [-4, 3.4], [1.9, 3.4], [1.9, 1.05]], 2.3, .06),
    glass: profileGeo([[2.3, 1.6], [2.3, 2.6], [3.0, 2.6], [3.45, 1.6]], 2.05, .08),
    roof: profileGeo([[2.15, .65], [2.15, 1.6], [3.55, 1.6], [3.6, .65]], 2.16, .09), w: 2.42, rear: 4.1, ly: 1.2, len: 8 }
];
const paints = [0x0c0d10, 0x6d7278, 0x2a0608, 0x081a34, 0xbfc3c6, 0x14221b, 0x3b3d42].map(c => new THREE.MeshPhysicalMaterial({ color: c, metalness: .7, roughness: .42, clearcoat: .7, clearcoatRoughness: .22, envMapIntensity: .8 }));
const trailerMat = new THREE.MeshStandardMaterial({ color: 0x66696d, map: gritTex, roughness: .6, metalness: .3 });
const glassMat = new THREE.MeshStandardMaterial({ color: 0x030508, roughness: .14, metalness: .85, envMapIntensity: .8 });
const tyreMat = new THREE.MeshStandardMaterial({ color: 0x08080a, roughness: .9 });
const tyreGeo = new THREE.CylinderGeometry(.34, .34, .26, 24).rotateZ(Math.PI / 2);
const hubGeo = new THREE.CylinderGeometry(.21, .21, .27, 16).rotateZ(Math.PI / 2);
const plateTex = (() => {
  const [c, x] = makeCanvas(256, 56);
  x.fillStyle = '#d8dcd8'; x.fillRect(0, 0, 256, 56); x.fillStyle = '#123c9c'; x.fillRect(0, 0, 26, 56);
  x.fillStyle = '#111'; x.font = 'bold 40px Arial'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('M · RV 3434', 140, 30);
  return tex(c, true, false);
})();
const plateMat = new THREE.MeshBasicMaterial({ map: plateTex, color: 0x777777 });
const headMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 2.35, 2.6) });

const traffic = [];
function makeTraffic(typeIdx) {
  const T = carTypes[typeIdx], g = new THREE.Group(), truck = typeIdx === 3;
  const paint = paints[Math.random() * paints.length | 0];
  g.add(new THREE.Mesh(T.body, truck ? trailerMat : paint), new THREE.Mesh(T.glass, glassMat), new THREE.Mesh(T.roof, paint));
  const tailMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, .06, .03) });
  const glows = [];
  for (const s of [-1, 1]) {
    const x = s * (T.w / 2 - .3);
    add(rbox(truck ? .26 : .42, .13, .05, .03), tailMat, x, T.ly, T.rear, g);
    const gl = glowSprite(0xff1408, .6, .3, false); gl.position.set(x, T.ly, T.rear + .1); g.add(gl); glows.push(gl);
    add(rbox(.34, .12, .04, .03), headMat, x, .7, truck ? -3.7 : -2.4, g);
    const hg = glowSprite(0xcfe0ff, .8, .22); hg.position.set(x, .7, truck ? -3.85 : -2.55); g.add(hg);
    for (const z of truck ? [-2.7, 3.0, 1.9] : [-1.45, 1.45]) {
      add(tyreGeo, tyreMat, s * (T.w / 2 - .14), .34, z, g);
      add(hubGeo, railMat, s * (T.w / 2 - .14), .34, z, g);
    }
  }
  add(new THREE.PlaneGeometry(.52, .115), plateMat, 0, T.ly - .14, T.rear + .012, g);
  if (truck) {
    for (const x of [-1.05, 0, 1.05]) add(rbox(.12, .06, .04, .02), tailMat, x, 3.35, T.rear, g);
    add(rbox(2.2, .14, .08), tyreMat, 0, .62, 4, g);
    for (let i = -2; i <= 2; i++) add(rbox(.3, .08, .02), reflMat, i * .48, .62, 4.05, g);
  } else add(rbox(.5, .05, .04, .02), tailMat, 0, T.ly + .18, T.rear - .05, g);
  const under = new THREE.Mesh(flatPlane(T.w + .5, T.len + .4), new THREE.MeshBasicMaterial({ map: poolTex, color: 0x000000, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3 }));
  under.position.y = .02; g.add(under);
  const red = new THREE.Mesh(flatPlane(4.2, 6), addMat(poolTex, 0xff1a0a, .09, true));
  red.position.set(0, .035, T.rear + 1.6); g.add(red);
  scene.add(g);
  return { g, T, tailMat, glows, lane: 0, speed: 25, base: 25, z: 0, x: 0, passed: false, change: rand(4, 14), braking: 0, active: true };
}
// inner lanes carry straight on as the two remaining lanes; outer ones squeeze in with the road
const laneX = (lane, d) => lane === 1 || lane === 2 ? LANES[lane] : LANES[lane] * track.halfWidth(d) / (ROAD_W / 2);
function placeTraffic(c, zMin, zMax, dist = 0) {
  // no traffic is spawned beyond the highway
  c.active = dist - (zMin + zMax) / 2 < track.HIGHWAY_END - 250;
  if (!c.active) { c.g.visible = false; c.z = -9999; return false; }
  for (let tries = 0; tries < 20; tries++) {
    const lane = Math.random() * 4 | 0, z = rand(zMin, zMax);
    if (traffic.some(o => o !== c && o.active && o.lane === lane && Math.abs(o.z - z) < 24)) continue;
    c.lane = lane; c.z = z;
    c.base = c.speed = c.T.len > 6 ? rand(21, 25) : [38, 33, 29, 25][lane] + rand(-3, 3);
    c.x = laneX(lane, dist - z); c.passed = z > 0; return true;
  }
  c.z = zMin; return false;
}
[0, 1, 2, 3, 0, 1, 0, 2, 1, 0, 3, 2, 0, 1, 0, 2].forEach((t, i) => {
  const c = makeTraffic(t); traffic.push(c); c.z = -9999;
  placeTraffic(c, -30 - i * 26, -55 - i * 26);
});

/* wet-road reflection streaks */
const streaks = Array.from({ length: 48 }, () => {
  const m = new THREE.Mesh(flatPlane(1, 1), addMat(streakTex, 0xffffff, 0));
  m.visible = false; scene.add(m); return m;
});
let streakI = 0;
const streakTurn = new THREE.Quaternion(), UP = new THREE.Vector3(0, 1, 0);
function streak(x, h, z, color, strength, width) {
  const D = -z; if (D < 8 || D > 260 || streakI >= streaks.length) return;
  const camX = car.position.x + EYE.x, t = EYE.y / (EYE.y + h);
  const zr = z * t; if (zr > -4.5) return;
  const m = streaks[streakI++];
  const lat = camX + (x - camX) * t;
  if (Math.abs(lat) > track.halfWidth(S.dist - zr)) { streakI--; return; }
  m.visible = true;
  const len = clamp(D * t * 1.1, 4, 38);
  m.scale.set(width, 1, len);
  let turn = Math.atan2(lat - camX, zr);
  if (turn > Math.PI / 2) turn -= Math.PI; else if (turn < -Math.PI / 2) turn += Math.PI;
  world.toLocal(-zr, lat, .05, m.position, m.quaternion);
  m.quaternion.multiply(streakTurn.setFromAxisAngle(UP, turn));
  m.material.color.set(color);
  m.material.opacity = strength * Math.exp(-((D * .006) ** 2)) * smooth(-zr, 4.5, 9);
}

/* ================= POST PROCESSING ================= */
const rt = new THREE.WebGLRenderTarget(innerWidth, innerHeight, { type: THREE.HalfFloatType, samples: 4 });
const composer = new EffectComposer(renderer, rt);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.32, 0.22, 1.05);
composer.addPass(bloom);
composer.addPass(new OutputPass());
const film = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, time: { value: 0 }, speed: { value: 0 } },
  vertexShader: `varying vec2 v; void main(){ v=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
  fragmentShader: `uniform sampler2D tDiffuse; uniform float time; uniform float speed; varying vec2 v;
    float h(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
    void main(){
      vec2 d=v-.5; float r2=dot(d,d);
      vec2 ab=d*r2*(.006+speed*.008);
      vec3 c=vec3(texture2D(tDiffuse,v-ab).r, texture2D(tDiffuse,v).g, texture2D(tDiffuse,v+ab).b);
      c=mix(c,c*c*(3.-2.*c),.12);
      float l=dot(c,vec3(.299,.587,.114));
      c+=vec3(-.004,.002,.012)*(1.-l);
      float g=h(gl_FragCoord.xy+fract(time*13.7)*971.)+h(gl_FragCoord.xy*1.7+fract(time*7.3)*613.)-1.;
      c+=g*.045*(1.-l*.7);
      c*=1.-smoothstep(.12,.62,r2)*.62;
      gl_FragColor=vec4(c,1.);
    }`
});
composer.addPass(film);

let baseFov = 70;
function resize() {
  renderer.setPixelRatio(pixelRatio); renderer.setSize(innerWidth, innerHeight);
  composer.setPixelRatio(pixelRatio); composer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  baseFov = clamp(2 * Math.atan(.9 / camera.aspect) * 180 / Math.PI, 70, 92);
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize); resize();

/* ================= AUDIO ================= */
let audio = null, muted = false;
function initAudio() {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const master = ctx.createGain(); master.gain.value = .55;
  const comp = ctx.createDynamicsCompressor(); master.connect(comp); comp.connect(ctx.destination);
  const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.Q.value = 3;
  const engGain = ctx.createGain(); engGain.gain.value = 0;
  const shaper = ctx.createWaveShaper();
  const curve = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) { const x = i / 511.5 - 1; curve[i] = Math.tanh(x * 2.4); }
  shaper.curve = curve;
  const pre = ctx.createGain(); pre.gain.value = .8;
  pre.connect(shaper); shaper.connect(filter); filter.connect(engGain); engGain.connect(master);
  // inline-six: firing frequency = rpm / 20
  const voices = [['sawtooth', 1, .38], ['square', .5, .24], ['sawtooth', 1.006, .26], ['triangle', 1.5, .16], ['sine', .25, .5], ['sawtooth', 2.01, .07]].map(([type, mul, g]) => {
    const o = ctx.createOscillator(), gn = ctx.createGain(); o.type = type; o.frequency.value = 40 * mul; gn.gain.value = g;
    o.connect(gn); gn.connect(pre); o.start(); return { o, mul };
  });
  const lfo = ctx.createOscillator(), lfoG = ctx.createGain(); lfo.frequency.value = 11; lfoG.gain.value = .05;
  lfo.connect(lfoG); lfoG.connect(engGain.gain); lfo.start();
  const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const noise = (type, f, q) => {
    const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true;
    const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q;
    const g = ctx.createGain(); g.gain.value = 0; s.connect(fl); fl.connect(g); g.connect(master); s.start(0, Math.random()); return { fl, g };
  };
  audio = { ctx, master, filter, engGain, voices, lfo, lfoG, buf, road: noise('lowpass', 420, .7), wind: noise('bandpass', 900, .5), skid: noise('bandpass', 1500, 7), scrape: noise('highpass', 2400, 1), rumble: noise('lowpass', 110, 1.4) };
}
function updateAudio(S) {
  if (!audio) return;
  const t = audio.ctx.currentTime, set = (p, v, k = .04) => p.setTargetAtTime(v, t, k);
  const f = S.rpm / 20, v = S.speed / 72, load = S.throttle * (S.shiftT > 0 ? .15 : 1);
  audio.voices.forEach(o => set(o.o.frequency, f * o.mul, .035));
  set(audio.filter.frequency, 160 + S.rpm * .2 + load * 900 + (S.boost ? 500 : 0));
  set(audio.engGain.gain, .16 + load * .15 + S.rpm / 60000, .06);
  set(audio.lfo.frequency, 7 + S.rpm / 180);
  set(audio.lfoG.gain, S.rpm < 1400 ? .07 : .012, .1);
  set(audio.road.g.gain, v * .5); set(audio.road.fl.frequency, 250 + v * 500);
  set(audio.wind.g.gain, v * v * .35); set(audio.wind.fl.frequency, 600 + v * 900);
  set(audio.skid.g.gain, S.skid * .16); set(audio.scrape.g.gain, S.scrape * .35, .02);
  set(audio.rumble.g.gain, S.rumble * (.75 + Math.random() * .5), .02);
  set(audio.master.gain, muted ? 0 : .55);
}
function burst(vol, freq, dur) {
  if (!audio || muted) return;
  const c = audio.ctx, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
  s.buffer = audio.buf; f.type = 'lowpass'; f.frequency.value = freq;
  g.gain.setValueAtTime(vol, c.currentTime); g.gain.exponentialRampToValueAtTime(.001, c.currentTime + dur);
  s.connect(f); f.connect(g); g.connect(audio.master); s.start(); s.stop(c.currentTime + dur);
}

/* ================= INPUT ================= */
const keys = {};
let started = false;
addEventListener('keydown', e => {
  keys[e.code] = true;
  if (e.code === 'KeyM' && !e.repeat) muted = !muted;
  if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
  if (!started && (e.code === 'Enter' || e.code === 'KeyW')) start();
});
addEventListener('keyup', e => keys[e.code] = false);
addEventListener('blur', () => Object.keys(keys).forEach(k => keys[k] = false));
function start() {
  if (started) return; started = true;
  const el = document.getElementById('start'); el.style.opacity = 0; el.style.pointerEvents = 'none';
  try { initAudio(); audio.ctx.resume(); burst(.3, 300, .7); } catch (e) { console.warn('Audio unavailable', e); }
  if ('ontouchstart' in window) document.getElementById('touch').style.display = 'flex';
}
document.getElementById('start').addEventListener('click', start);
document.querySelectorAll('[data-k]').forEach(b => {
  const k = b.dataset.k;
  b.addEventListener('pointerdown', e => { keys[k] = true; e.preventDefault(); });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => b.addEventListener(ev, () => keys[k] = false));
});

/* ================= SIMULATION ================= */
const S = { x: LANES[1], speed: 24, latV: 0, steer: 0, throttle: 0, brake: 0, gear: 2, rpm: 3200, shiftT: 0, handbrake: false, boost: false, abs: false, skid: 0, scrape: 0, shake: 0, damage: 0, nearMiss: 0, dist: 0, rumble: 0, slip: 0 };
const GEAR_TOP = [15, 27, 40, 55, 75], GEAR_ACC = [7.2, 5.8, 4.5, 3.5, 2.7];
const msgEl = document.getElementById('msg'), hudEl = document.getElementById('hud');
const speedEl = document.getElementById('kmh'), rpmEl = document.getElementById('rpmbar');
const ZONE_NAMES = { ground: 'OPEN HIGHWAY', bridge: 'CITY VIADUCT', under: 'UNDERPASS', transition: 'ROAD ENDS', rally: 'FOREST STAGE' };
const stageEl = document.getElementById('stage');
let msgT = 0;
function flash(t) { msgEl.textContent = t; msgEl.style.opacity = 1; msgT = 1.2; }

function drive(dt) {
  const key = (a, b) => keys[a] || keys[b] ? 1 : 0;
  S.throttle = started ? key('KeyW', 'ArrowUp') : 0;
  S.brake = started ? key('KeyS', 'ArrowDown') : 0;
  S.handbrake = !!keys.Space;
  S.boost = !!(keys.ShiftLeft || keys.ShiftRight) && S.throttle > 0;
  const input = key('KeyD', 'ArrowRight') - key('KeyA', 'ArrowLeft');
  S.steer = damp(S.steer, input, input ? 5 : 7, dt);

  // gearbox
  S.shiftT = Math.max(0, S.shiftT - dt);
  const ratio = g => S.speed / GEAR_TOP[g] * 6500;
  if (S.shiftT === 0) {
    const up = S.throttle ? (S.boost ? 6300 : 5700) : 4200;
    if (S.gear < 4 && ratio(S.gear) > up) { S.gear++; S.shiftT = .28; burst(.12, 500, .18); }
    else if (S.gear > 0 && (ratio(S.gear) < 2200 || (S.boost && ratio(S.gear - 1) < 5200))) { S.gear--; S.shiftT = .22; }
  }
  let target = Math.max(820, ratio(S.gear));
  if (S.gear === 0 && S.throttle) target = Math.max(target, 2600);
  if (S.handbrake && S.throttle && S.speed < 2) target = 4800;
  S.rpm = damp(S.rpm, clamp(target, 820, 6700), S.shiftT > 0 ? 8 : 13, dt);
  if (S.speed < 1 && !S.throttle) S.rpm += Math.sin(performance.now() * .019) * 6;

  // longitudinal
  let a = 0;
  if (S.throttle && S.shiftT < .12 && !S.handbrake) a += GEAR_ACC[S.gear] * (S.boost ? 1.45 : 1) * (1 - Math.max(0, S.rpm - 6300) / 500);
  a -= (S.speed > .05 ? .25 : 0) + .00045 * S.speed * S.speed;
  if (!S.throttle) a -= S.speed > 1 ? .7 : 0;
  if (S.brake) a -= 15;
  if (S.handbrake) a -= 9;
  // loose surface: the verge drags, the stage itself is slightly slower than tarmac
  const loose = track.rallyFactor(S.dist);
  const offRoad = Math.abs(S.x) + .8 > track.halfWidth(S.dist) && S.dist > track.RAIL_END;
  if (S.speed > 1) a -= loose * S.speed * .025 + (offRoad ? S.speed * .1 : 0);
  S.speed = clamp(S.speed + a * dt, 0, S.boost ? 74 : 71);
  S.abs = S.brake > 0 && S.speed > 25;

  // lateral
  const maxLat = Math.min(S.speed * .3, 9.5);
  const grip = S.handbrake ? 1.6 : THREE.MathUtils.lerp(7, 3.1, loose);
  const wantLat = S.steer * maxLat * (S.handbrake ? 1.35 : 1);
  S.latV = damp(S.latV, wantLat, grip, dt);
  S.x += S.latV * dt;
  S.slip = (wantLat - S.latV) * loose;
  // on the stage the car runs wide in bends, so they have to be driven
  S.x -= clamp(track.curvature(S.dist) * S.speed * S.speed * .16, -3.5, 3.5) * loose * dt;
  S.rumble = Math.min(1, S.speed / 30) * (loose * .5 + (offRoad ? .4 : 0));
  S.skid = clamp((S.handbrake && S.speed > 6 ? 1 : 0) + (S.speed > 40 && Math.abs(S.steer) > .9 ? .35 : 0) + (S.abs ? .2 : 0) + Math.abs(S.slip) * .06, 0, 1);

  // guardrails, or the earth bank once they end
  S.scrape = 0;
  const lim = track.lateralLimit(S.dist);
  if (Math.abs(S.x) > lim) {
    const s = Math.sign(S.x); S.x = s * lim;
    if (S.latV * s > 1.5) { burst(.5, 1800, .4); S.shake = Math.max(S.shake, .8); S.damage = 4; }
    S.latV = -s * Math.min(Math.abs(S.latV) * .35, 2);
    S.speed = Math.max(0, S.speed - (4 + S.speed * .12) * dt);
    S.scrape = Math.min(1, S.speed / 20); S.shake = Math.max(S.shake, .3 * S.scrape);
  }
  S.dist += S.speed * dt; odo += S.speed * dt / 1000;
}

function updateTraffic(dt) {
  for (const c of traffic) {
    if (!c.active) {
      // bring parked cars back only while there is still highway ahead
      if (S.dist + 360 < track.HIGHWAY_END - 250) placeTraffic(c, -460, -260, S.dist);
      continue;
    }
    let want = c.base;
    for (const o of traffic) {
      if (o === c || !o.active || Math.abs(o.x - c.x) > 2.4) continue;
      const gap = c.z - o.z - (c.T.len + o.T.len) / 2;
      if (o.z < c.z && gap < 16) want = Math.min(want, o.speed * (gap < 6 ? .8 : 1));
    }
    // vehicles behind the player slow rather than ram
    if (c.z > 3 && c.z < 26 && Math.abs(c.x - S.x) < 2.3 && c.speed > S.speed) want = Math.min(want, S.speed * .92);
    // nobody follows onto the stage: cars ahead pull away into the haze, cars behind drop back
    if (S.dist - c.z > track.HIGHWAY_END + 100) want = c.z < 0 ? Math.max(want, S.speed + 22) : Math.min(want, S.speed * .5);
    c.braking = want < c.speed - 1.5 ? .5 : Math.max(0, c.braking - dt);
    c.speed = damp(c.speed, want, want < c.speed ? 3.5 : .7, dt);
    // occasional lane change
    c.change -= dt;
    if (c.change < 0) {
      c.change = rand(6, 18);
      const nl = c.lane + (Math.random() < .5 ? -1 : 1);
      if (nl >= 0 && nl < 4 && S.dist - c.z < track.HIGHWAY_END - 100 && c.T.len < 6 && !(c.z > -35 && c.z < 30) &&
        !traffic.some(o => o !== c && o.active && (o.lane === nl) && Math.abs(o.z - c.z) < 20)) c.lane = nl;
    }
    const d = S.dist - c.z;
    if (d > track.HIGHWAY_END - 100) c.lane = clamp(c.lane, 1, 2); // lanes merge
    const tx = laneX(c.lane, d);
    c.x += clamp(tx - c.x, -1.6 * dt, 1.6 * dt);
    c.z += (S.speed - c.speed) * dt;

    // near miss
    if (!c.passed && c.z > 0) {
      c.passed = true;
      const dx = Math.abs(c.x - S.x);
      if (dx < 3.2 && S.speed - c.speed > 8 && started) { S.nearMiss++; flash('CLOSE PASS  +' + Math.round((S.speed - c.speed) * 3.6)); burst(.35, 650, .5); }
    }
    // collision
    const dx = S.x - c.x, hw = (c.T.w + 1.8) / 2 - .08, rear = c.z + c.T.rear, front = c.z - c.T.len + c.T.rear;
    if (Math.abs(dx) < hw && front < 1.6 && rear > -2.7) {
      if (c.z < -.5 && Math.abs(dx) < hw - .35) {
        if (S.speed > c.speed) {
          if (S.speed - c.speed > 3) { burst(.9, 900, .7); S.shake = 2; S.damage = 6; flash('IMPACT'); }
          S.speed = Math.max(0, c.speed * .75); c.speed += 4;
        }
        c.z = -2.75 - c.T.rear;
      } else {
        const s = Math.sign(dx) || 1;
        if (S.latV * s < -1) { burst(.6, 1400, .35); S.shake = 1; S.damage = 4; }
        S.x = c.x + s * hw; S.latV = s * 2.2; S.speed *= 1 - .25 * dt; S.scrape = .6;
      }
    }
    if (c.z > 90) placeTraffic(c, -460, -260, S.dist);
    else if (c.z < -500) placeTraffic(c, 35, 85, S.dist);
    // drop out of the world once lost in the haze past the end of the highway
    if (S.dist - c.z > 2850 && (c.z > 40 || c.z < -200)) { c.active = false; c.z = -9999; }

    world.toLocal(-c.z, c.x, 0, c.g.position, c.g.quaternion);
    c.g.visible = c.active && c.z > -420;
    const bright = c.braking > 0 ? 1.8 : 1;
    c.tailMat.color.setRGB(2.2 * bright, .06 * bright, .03 * bright);
    const far = smooth(-c.z, 40, 250);
    c.glows.forEach(gl => { gl.scale.setScalar((.6 + far * 1.1) * (bright > 1 ? 1.25 : 1)); gl.material.opacity = .3 * Math.exp(-((Math.max(0, -c.z) * .0042) ** 2)); });
  }
}

function updateWorld() {
  sky.quaternion.copy(world.inverseQuat);
  streakI = 0;
  world.forEachLamp((x, h, z) => streak(x, h, z, 0xff8a26, .07, 1.3));
  for (const c of traffic) {
    if (!c.active) continue;
    const zr = c.z + c.T.rear;
    for (const s of [-1, 1]) streak(c.x + s * (c.T.w / 2 - .3), c.T.ly, zr, 0xff1a0c, c.braking > 0 ? .16 : .08, .45);
  }
  for (let i = streakI; i < streaks.length; i++) streaks[i].visible = false;
}

/* ================= MAIN LOOP ================= */
const clock = new THREE.Clock();
let slow = 0, headPower = HEAD_POWER, hudKmh = -1, time = 0, frame = 0, fpsT = 0, fpsN = 0, yaw = 0, roll = 0, bumpY = 0;
function tick() {
  const dt = Math.min(clock.getDelta(), .05);
  time += dt; frame++;
  drive(dt);
  world.update(S.dist);
  updateTraffic(dt);
  S.damage = Math.max(0, S.damage - dt);
  car.position.x = S.x;
  yaw = damp(yaw, -Math.atan2(S.latV, Math.max(S.speed, 14)) * .55, 8, dt);
  car.rotation.y = yaw - clamp(S.slip * .035, -.16, .16); // tail steps out on loose gravel
  updateWorld();
  drapeBeam();
  const loose = track.rallyFactor(S.dist);
  fogLamp.intensity = 90 * track.rallyFactor(S.dist + 150);
  dust.update(dt, S, loose);

  // dim the headlights when something is close ahead, so it never blows out
  let gap = 30;
  for (const c of traffic) {
    const rear = c.z + c.T.rear;
    if (c.active && rear < 0 && Math.abs(c.x - S.x) < 3.2) gap = Math.min(gap, -rear - 2.4);
  }
  headPower = damp(headPower, HEAD_POWER * clamp(gap / 32, .08, 1), 7, dt);
  for (const h of headlights) h.intensity = headPower;

  // camera shake, roll and FOV
  const v = S.speed / 72;
  S.shake = Math.max(0, S.shake - dt * 2.2);
  if (Math.random() < dt * v * 2.2) bumpY = rand(-.006, .006);
  bumpY = damp(bumpY, 0, 9, dt);
  const n = (f, p) => Math.sin(time * f + p) * .6 + Math.sin(time * f * 2.37 + p * 3) * .4;
  // adrenaline vibration: builds with speed, throttle load and redline
  const rush = smooth(v, .22, 1);
  const redline = smooth(S.rpm, 5000, 6500) * S.throttle;
  const buzz = calm * (rush * rush * (.0022 + S.throttle * .0008 + (S.boost ? .0009 : 0)) + redline * .0013);
  const amp = v * v * .0012 + S.shake * .014 * calm + (S.speed < 1 ? .00035 : 0);
  const hf = (f, p) => Math.sin(time * f + p) * .65 + Math.sin(time * f * 1.73 + p * 2.1) * .35;
  camera.position.set(
    EYE.x + n(31, 1) * amp * .6 + hf(113, 2) * buzz * .6 - S.latV * .0016,
    EYE.y + SEAT_UP + n(43, 2) * amp + hf(131, 0) * buzz + bumpY,
    EYE.z + SEAT_BACK + hf(97, 4) * buzz * .4);
  roll = damp(roll, S.latV * .0042, 5, dt);
  camera.rotation.set(
    -.135 + n(27, 4) * amp * .25 + hf(149, 1) * buzz * .45,
    n(22, 5) * amp * .2 + hf(121, 3) * buzz * .22,
    roll + n(35, 6) * amp * .2 + hf(103, 5) * buzz * .3);
  const fov = baseFov + rush * 11 + (S.boost ? 3.5 : 0) + redline * 1.2;
  if (Math.abs(camera.fov - fov) > .01) { camera.fov = damp(camera.fov, fov, 3, dt); camera.updateProjectionMatrix(); }

  cockpit.position.y = EYE.y + bumpY * .55 + (S.rpm < 1500 ? Math.sin(time * 85) * .00035 : 0);
  wheel.rotation.z = -S.steer * 2.0;
  if (S.rumble > 0) { // chassis rumble over ruts and stones
    const r = S.rumble * calm;
    camera.position.x += hf(71, 2) * r * .004;
    camera.position.y += (hf(59, 0) * .007 + hf(167, 3) * .003) * r;
    camera.rotation.z += hf(47, 5) * r * .0035;
    cockpit.position.y += hf(67, 1) * r * .0025;
  }
  sky.position.x = car.position.x;

  temp = damp(temp, .5 + (S.boost ? .08 : 0), .08, dt);
  fuel = Math.max(.08, fuel - dt * S.throttle * .00025);
  if (frame % 2 === 0) drawCluster(S, time);
  if (frame % 1800 === 0) { drawRadio(); radioTex.needsUpdate = true; }
  gaugeLight.intensity = .028 + (S.rpm > 6000 ? .008 : 0);
  updateAudio(S);

  if (msgT > 0 && (msgT -= dt) <= 0) msgEl.style.opacity = 0;
  if (frame % 10 === 0) hudEl.innerHTML = `DISTANCE ${(S.dist / 1000).toFixed(2)} KM<br>CLOSE PASSES ${S.nearMiss}<br>${ZONE_NAMES[world.zoneAt(S.dist)]}${muted ? '<br>MUTED' : ''}`;
  { const stage = track.stageAt(S.dist); if (stageEl.textContent !== stage) stageEl.textContent = stage; }
  if (frame % 4 === 0) {
    const kmh = Math.round(S.speed * 3.6);
    if (kmh !== hudKmh) { hudKmh = kmh; speedEl.textContent = kmh; }
  }
  rpmEl.style.transform = `scaleX(${clamp(S.rpm / 7000, 0, 1)})`;
  rpmEl.style.background = S.rpm > 6000 ? '#ff2a12' : '#ff8a1e';

  // mirror pass (cockpit hidden, every 3rd frame)
  if (frame % 2 === 0) {
    cockpit.visible = false;
    renderer.setRenderTarget(mirrorRT);
    renderer.render(scene, mirrorCam);
    renderer.setRenderTarget(null);
    cockpit.visible = true;
  }
  film.uniforms.time.value = time;
  film.uniforms.speed.value = v;
  composer.render();

  // adaptive resolution to hold 60 FPS
  fpsT += dt; fpsN++;
  if (fpsT > 2) {
    const fps = fpsN / fpsT;
    slow = fps < 52 ? slow + 1 : 0; // only react to sustained slowness, resizing itself hitches
    if (slow >= 2 && pixelRatio > .65) { pixelRatio = Math.max(.65, pixelRatio - .15); resize(); slow = 0; }
    fpsT = 0; fpsN = 0;
  }
}
const dust = createDust({ scene, renderer, world });
drawCluster(S, 0);
world.update(0);
renderer.compile(scene, camera);
renderer.setAnimationLoop(tick);
}
