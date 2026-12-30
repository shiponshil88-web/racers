/*
 * The road itself: a deterministic spline with horizontal curves, elevation and banking,
 * plus the stage layout (highway -> transition -> dirt rally).
 *
 * The simulation stays in "road space" (distance along the road `d`, lateral offset `lat`).
 * This module maps road space into world space for rendering.
 */
import * as THREE from 'three';

export const SLOT = 40;
export const HIGHWAY_END = 2500;
export const RALLY_START = 3000;
export const RAIL_END = 2560;           // guard rails stop shortly into the transition
export const LAMP_END = 2620;           // last street lamp
export const HIGHWAY_HALF = 8.9;
export const RALLY_HALF = 4.2;          // two lanes
export const VIADUCT_MIN = 3.5;         // above this rise the road is carried on piers, below on fill
const DECK_HEIGHT = 12;
const RAMP = 150;

const smooth = THREE.MathUtils.smoothstep;
const lerp = THREE.MathUtils.lerp;
export const hash = (k, s) => { const v = Math.sin(k * 127.1 + s * 311.7) * 43758.5453; return v - Math.floor(v); };

/* ---------- zone layout ---------- */
const PATTERN = [['ground', 8], ['under', 4], ['bridge', 12], ['ground', 11], ['bridge', 9], ['under', 3], ['ground', 10], ['under', 5]];
const zones = [];
let patternI = 0;
export function zone(k) {
  if (k < 0 || k * SLOT > HIGHWAY_END - 60) return 'ground';
  while (zones.length <= k) {
    const [type, len] = PATTERN[patternI % PATTERN.length];
    for (let i = 0; i < len; i++) zones.push(type);
    patternI++;
  }
  return zones[k];
}

/* contiguous viaduct runs along the highway */
const bridges = [];
for (let k = 0; k * SLOT < HIGHWAY_END; k++) {
  if (zone(k) !== 'bridge') continue;
  const d0 = k * SLOT - SLOT / 2;
  while (zone(k + 1) === 'bridge') k++;
  bridges.push({ d0, d1: k * SLOT + SLOT / 2, dir: bridges.length % 2 ? -1 : 1 });
}

/* ---------- stage blends ---------- */
export const rallyFactor = d => smooth(d, 2750, 3050);
export const stageAt = d => d < HIGHWAY_END ? 'HIGHWAY' : d < RALLY_START ? 'TRANSITION' : 'DIRT RALLY';
export const halfWidth = d => lerp(HIGHWAY_HALF, RALLY_HALF, smooth(d, HIGHWAY_END, RALLY_START));
export const shoulderWidth = d => lerp(2.8, 1.6, smooth(d, 2800, RALLY_START));
/* furthest the car centre may travel from the road centre */
export const lateralLimit = d => d < RAIL_END ? halfWidth(d) - 1.02 : halfWidth(d) + .7;

/* ---------- elevation ---------- */
export function rise(d) {
  for (const b of bridges) {
    if (d > b.d0 && d < b.d1) return DECK_HEIGHT * smooth(d, b.d0, b.d0 + RAMP) * (1 - smooth(d, b.d1 - RAMP, b.d1));
  }
  return 0;
}
export function groundY(d) {
  const rolling = 3 * Math.sin(d / 131) + 1.5 * Math.sin(d / 59 + 2);
  const crests = rallyFactor(d) * (2.4 * Math.sin(d / 43) + .8 * Math.sin(d / 21 + 1));
  return (rolling + crests) * smooth(d, 0, 220);
}
export const roadY = d => groundY(d) + rise(d);

/* ---------- horizontal curve ---------- */
function heading(d) {                    // positive = turning right
  let h = .3 * Math.sin(d / 173) + .16 * Math.sin(d / 97 + 1.7);
  h += rallyFactor(d) * (.5 * Math.sin(d / 46) + .24 * Math.sin(d / 27 + 2));
  for (const b of bridges) {             // viaducts sweep out over the lower ground and back
    if (d > b.d0 && d < b.d1) h += b.dir * .5 * Math.sin(Math.PI * (d - b.d0) / (b.d1 - b.d0)) ** 2;
  }
  return h * smooth(d, 0, 180);
}
export const curvature = d => (heading(d + 2) - heading(d - 2)) / 4;
export const bankAt = d => {
  const r = rallyFactor(d);
  return THREE.MathUtils.clamp(curvature(d) * lerp(15, 4.5, r), -.075, .075);
};

/* integrate heading into an x/z polyline, extended on demand */
const STEP = 2, ORIGIN = -600;
const xs = [0], zs = [-ORIGIN];
function sample(i) {
  while (xs.length <= i) {
    const n = xs.length, h = heading(ORIGIN + (n - .5) * STEP);
    xs.push(xs[n - 1] + Math.sin(h) * STEP);
    zs.push(zs[n - 1] - Math.cos(h) * STEP);
  }
}
export function center(d, out) {
  const f = Math.max(0, (d - ORIGIN) / STEP), i = Math.floor(f), t = f - i;
  sample(i + 1);
  return out.set(lerp(xs[i], xs[i + 1], t), roadY(d), lerp(zs[i], zs[i + 1], t));
}

const euler = new THREE.Euler(0, 0, 0, 'YXZ');
/* orientation of the road surface at d (tangent + banking) */
export function orientation(d, out) {
  const pitch = Math.atan((roadY(d + 1.5) - roadY(d - 1.5)) / 3);
  return out.setFromEuler(euler.set(pitch, -heading(d), -bankAt(d)));
}

const q = new THREE.Quaternion(), c = new THREE.Vector3();
/* world position of a point `h` above the banked road surface, `lat` metres right of the centre line */
export function roadPoint(d, lat, h, out) {
  orientation(d, q);
  out.set(lat, h, 0).applyQuaternion(q);
  return out.add(center(d, c));
}
/* world position at an absolute height `y`, ignoring banking (terrain and buildings) */
export function flatPoint(d, lat, y, out) {
  const h = heading(d);
  center(d, out);
  out.x += Math.cos(h) * lat;
  out.z += Math.sin(h) * lat;
  out.y = y;
  return out;
}
export const headingAt = heading;
