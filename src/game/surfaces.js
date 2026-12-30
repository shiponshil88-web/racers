/* Road surfaces and signage for the transition and dirt rally stages. */
import * as THREE from 'three';

export function createSurfaces({ roadMat, noiseField, makeCanvas, tex, normalFromHeight }) {
  const rand = (a, b) => a + Math.random() * (b - a);

  /* ---------- cracked, patched asphalt with worn-off markings ---------- */
  function crackedMat() {
    const src = roadMat.map.image, W = src.width, H = src.height;
    const [c, x] = makeCanvas(W, H);
    x.drawImage(src, 0, 0);
    for (let n = 0; n < 2600; n++) {            // wear away paint and surface
      x.fillStyle = `rgba(36,34,34,${rand(.25, .7)})`;
      x.fillRect(rand(0, W), rand(0, H), rand(4, 34), rand(3, 16));
    }
    for (let n = 0; n < 16; n++) {              // tar patches
      x.fillStyle = `rgba(14,13,14,${rand(.4, .75)})`;
      x.fillRect(rand(0, W - 160), rand(0, H - 220), rand(40, 160), rand(50, 220));
    }
    x.lineCap = 'round';
    for (let n = 0; n < 210; n++) {             // branching cracks
      let px = rand(0, W), py = rand(60, H - 260);
      x.strokeStyle = `rgba(4,3,3,${rand(.6, .95)})`; x.lineWidth = rand(1.5, 5);
      x.beginPath(); x.moveTo(px, py);
      for (let s = 0; s < 9; s++) { px += rand(-24, 24); py += rand(-6, 26); x.lineTo(px, py); }
      x.stroke();
    }
    for (let n = 0; n < 9000; n++) {            // gravel dragged in from the edges
      const side = Math.random() < .5, off = Math.random() ** 2.4 * W * .28;
      const v = rand(45, 110) | 0;
      x.fillStyle = `rgba(${v + 14},${v},${v - 14},.8)`;
      x.fillRect(side ? off : W - off, rand(0, H), rand(2, 7), rand(2, 6));
    }
    const m = roadMat.clone();
    m.map = tex(c, true);
    return m;
  }

  /* ---------- rutted gravel / dirt ---------- */
  function dirtMat() {
    const W = 512, H = 1024, WIDTH = 8.4, ppm = W / WIDTH, ppmV = H / 40;
    const big = noiseField(W, H, 8), mid = noiseField(W, H, 48), wob = noiseField(W, H, 5);
    const [c, x] = makeCanvas(W, H);
    const img = x.createImageData(W, H), hgt = new Float32Array(W * H);
    const ruts = [-2.75, -1.25, 1.25, 2.75];
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const k = j * W + i;
      const m = i / ppm - WIDTH / 2 + (wob[j * W] - .5) * .7;
      let rut = 0;
      for (const r of ruts) rut = Math.max(rut, Math.exp(-(((m - r) / .3) ** 2)));
      const g = (big[k] - .5) * 34 + (mid[k] - .5) * 26 + (Math.random() - .5) * 30 * (1 - rut * .6) - rut * 24;
      const p = k * 4;
      img.data[p] = 122 + g; img.data[p + 1] = 88 + g * .88; img.data[p + 2] = 57 + g * .7; img.data[p + 3] = 255;
      hgt[k] = -rut * 2.6 + mid[k] * .9 + big[k] * .6 + Math.random() * .3;
    }
    x.putImageData(img, 0, 0);
    for (let n = 0; n < 3200; n++) {            // loose stones, mostly between the ruts
      const px = rand(0, W), py = rand(0, H - 8), m = px / ppm - WIDTH / 2;
      if (ruts.some(r => Math.abs(m - r) < .34) && Math.random() < .85) continue;
      const rx = rand(.02, .07) * ppm, ry = rand(.03, .09) * ppmV, v = rand(70, 150) | 0;
      x.fillStyle = 'rgba(25,18,12,.6)'; x.beginPath(); x.ellipse(px + 2, py + 2, rx, ry, 0, 0, 7); x.fill();
      x.fillStyle = `rgb(${v},${v * .88 | 0},${v * .72 | 0})`; x.beginPath(); x.ellipse(px, py, rx, ry, 0, 0, 7); x.fill();
      for (let yy = Math.max(0, py - ry | 0); yy < Math.min(H, py + ry); yy++)
        for (let xx = Math.max(0, px - rx | 0); xx < Math.min(W, px + rx); xx++) hgt[yy * W + xx] += .9;
    }
    return new THREE.MeshStandardMaterial({
      map: tex(c, true), normalMap: tex(normalFromHeight(hgt, W, H, 2.2)),
      normalScale: new THREE.Vector2(.9, .9), roughness: .98, metalness: 0, envMapIntensity: .1
    });
  }

  /* ---------- yellow / black chevron board ---------- */
  function chevronTex(dir) {
    const [c, x] = makeCanvas(256, 256);
    x.fillStyle = '#f2b705'; x.fillRect(0, 0, 256, 256);
    x.translate(128, 128); x.scale(dir, 1);
    x.fillStyle = '#0b0a08';
    x.beginPath();
    x.moveTo(-70, -108); x.lineTo(10, -108); x.lineTo(84, 0); x.lineTo(10, 108); x.lineTo(-70, 108); x.lineTo(4, 0);
    x.fill();
    x.strokeStyle = '#0b0a08'; x.lineWidth = 14; x.strokeRect(-128, -128, 256, 256);
    return tex(c, true, false);
  }

  const cracked = crackedMat(), dirt = dirtMat();
  const dirtFade = dirt.clone();
  Object.assign(dirtFade, { vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  return { cracked, dirt, dirtFade, chevronTex };
}
