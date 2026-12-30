/* Faint dust: trails from the rear wheels, wisps off the front ones and motes hanging in the beams. */
import * as THREE from 'three';

const MAX = 420;

export function createDust({ scene, renderer, world }) {
  const geo = new THREE.BufferGeometry();
  const pos = new THREE.BufferAttribute(new Float32Array(MAX * 3), 3);
  const look = new THREE.BufferAttribute(new Float32Array(MAX * 2), 2); // size, alpha
  geo.setAttribute('position', pos); geo.setAttribute('look', look);
  const uH = { value: 800 };
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: { uH },
    vertexShader: `attribute vec2 look; uniform float uH; varying float a;
      void main(){ vec4 mv=modelViewMatrix*vec4(position,1.); float d=-mv.z;
        a=look.y*smoothstep(1.5,6.,d)*exp(-pow(max(d,0.)*.012,2.));
        gl_PointSize=min(look.x*projectionMatrix[1][1]*uH*.5/max(d,1.),220.); gl_Position=projectionMatrix*mv; }`,
    fragmentShader: `varying float a;
      void main(){ float r=length(gl_PointCoord-.5)*2.; gl_FragColor=vec4(.2,.145,.095,a*smoothstep(1.,.1,r)); }`
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false; scene.add(points);

  // particles live in road space so they stay on the road through bends and crests
  const parts = Array.from({ length: MAX }, () => ({ age: 1, life: 0 }));
  const v = new THREE.Vector3(), size = new THREE.Vector2();
  const rand = (a, b) => a + Math.random() * (b - a);
  let next = 0, owed = 0, motes = 0;
  function emit(p) { Object.assign(parts[next], p, { age: 0 }); next = (next + 1) % MAX; }

  function update(dt, S, loose) {
    if (loose > .01) {
      owed += dt * loose * Math.min(S.speed, 45) * 2.2;
      for (; owed >= 1; owed--) {
        const s = Math.random() < .5 ? -1 : 1, front = Math.random() < .25;
        emit({
          d: S.dist + (front ? rand(1.5, 2.5) : rand(-2.6, -1.8)), lat: S.x + s * (front ? 1.05 : .8), h: rand(.1, .35),
          vd: S.speed * (front ? rand(.75, .95) : rand(.1, .3)), vl: s * rand(.4, front ? 2.2 : 1.4) - S.slip * .25,
          vh: rand(.2, .9), size: rand(.5, 1.1), grow: rand(1, 2.4), life: rand(.7, front ? 1.1 : 1.8), alpha: front ? .13 : .22
        });
      }
      motes += dt * loose * Math.min(S.speed, 40) * .7;
      for (; motes >= 1; motes--) emit({
        d: S.dist + rand(14, 55), lat: rand(-4.5, 4.5), h: rand(.1, 1.1),
        vd: 0, vl: rand(-.3, .3), vh: rand(0, .2), size: rand(.8, 2), grow: .5, life: rand(1, 2), alpha: .09
      });
    }
    uH.value = renderer.getDrawingBufferSize(size).y;
    for (let i = 0; i < MAX; i++) {
      const p = parts[i];
      if (p.age >= p.life) { look.setXY(i, 0, 0); continue; }
      p.age += dt;
      const drag = Math.exp(-1.6 * dt);
      p.d += p.vd * dt; p.lat += p.vl * dt; p.h += p.vh * dt;
      p.vd *= drag; p.vl *= drag; p.vh *= drag;
      world.toLocal(p.d - S.dist, p.lat, p.h, v);
      pos.setXYZ(i, v.x, v.y, v.z);
      const t = Math.min(1, p.age / p.life);
      look.setXY(i, p.size + p.grow * t, p.alpha * Math.min(1, t * 6) * (1 - t));
    }
    pos.needsUpdate = true; look.needsUpdate = true;
  }
  return { update };
}
