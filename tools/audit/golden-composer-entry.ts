/**
 * golden-composer-entry.ts — `createSceneComposer`(SceneComposer.ts)의 **그림 고정 시험** 장면(브라우저에서 돎).
 * 설정을 여러 가지로 바꿔 가며 화면 화소를 읽어 해시로 남깁니다. 같은 기계 · 같은 코드 → 같은 해시여야 함.
 * `golden-composer.js` 가 묶고 크롬으로 열어 `window.__golden` 을 거둡니다.
 */
import * as THREE from 'three';
import { createSceneComposer, assignLayer, LAYER_CELESTIAL, LAYER_MID, LAYER_TERRAIN_DIST, TERRAIN_DIST_GLSL, LAYER_SOFT_SKY, LAYER_SOFT_CLOUD, LAYER_SOFT_CLOUD_BELOW, LAYER_FRONT } from '../../src/engine/scene/SceneComposer';

const W = 96, H = 72;
const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H; document.body.appendChild(canvas);
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, preserveDrawingBuffer: true });
renderer.setPixelRatio(1); renderer.setSize(W, H, false);
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;

function makeExt(w: number, h: number): THREE.DataTexture {
  const d = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, a = x < w * 0.4 ? 1 : x < w * 0.6 ? 0.5 : 0, terr = y < h / 3;
    const sky = terr ? [0, 0, 0] : [0.2 + 0.2 * (y / h), 0.4, 0.8 - 0.3 * (x / w)];
    for (let k = 0; k < 3; k++) d[i + k] = Math.round((sky[k] * (1 - a) + 0.9 * a) * 255);
    d[i + 3] = Math.round(a * 255);
  }
  const t = new THREE.DataTexture(d, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.needsUpdate = true;
  return t;
}
const extTex = makeExt(W, H);

const cam = new THREE.PerspectiveCamera(60, W / H, 0.1, 50); cam.position.set(0, 0, 0); cam.lookAt(0, 0, -1); cam.updateMatrixWorld(true);
function makeScene(): THREE.Scene {
  const scene = new THREE.Scene();
  const star = new THREE.Mesh(new THREE.PlaneGeometry(6, 6), new THREE.MeshBasicMaterial({ color: 0x909090, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false }));
  star.position.z = -1.2; assignLayer(star, LAYER_CELESTIAL); scene.add(star);
  const sunDisc = new THREE.Mesh(new THREE.CircleGeometry(0.08, 24), new THREE.MeshBasicMaterial({ color: 0xffffff, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false }));
  sunDisc.position.set(0.1, 0.15, -1.1); assignLayer(sunDisc, LAYER_CELESTIAL); scene.add(sunDisc);
  const tg = new THREE.PlaneGeometry(6, 0.42); tg.translate(0, -0.37, 0);
  const terr = new THREE.Mesh(tg, new THREE.MeshBasicMaterial({ color: 0x804020 }));
  terr.position.z = -1; assignLayer(terr, LAYER_MID); scene.add(terr);
  const twin = new THREE.Mesh(tg, new THREE.ShaderMaterial({ vertexShader: 'void main(){ gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }', fragmentShader: TERRAIN_DIST_GLSL ? `void main(){ gl_FragColor = vec4(0.3, 0.0, 0.0, 1.0); }` : 'void main(){ gl_FragColor = vec4(0.3,0.0,0.0,1.0); }' }));
  twin.position.z = -1; assignLayer(twin, LAYER_TERRAIN_DIST); scene.add(twin);
  const box = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3), new THREE.MeshBasicMaterial({ color: 0x40a0ff }));
  box.position.set(-0.3, 0.05, -1); box.rotation.set(0.4, 0.6, 0); assignLayer(box, LAYER_MID); scene.add(box);
  const mkPlane = (w: number, h: number, x: number, y: number, z: number, color: number, op: number, layer: number) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color, transparent: op < 1, opacity: op, depthWrite: false }));
    m.position.set(x, y, z); assignLayer(m, layer); scene.add(m);
  };
  mkPlane(8, 8, 0, 0, -4, 0x3060c0, 1, LAYER_SOFT_SKY);
  mkPlane(0.9, 0.3, 0.25, 0.18, -2, 0xffffff, 0.7, LAYER_SOFT_CLOUD);
  mkPlane(0.7, 0.25, -0.35, 0.3, -2.5, 0xffd0a0, 0.5, LAYER_SOFT_CLOUD_BELOW);
  mkPlane(0.5, 0.2, 0.0, -0.05, -0.8, 0xe0e0f0, 0.4, LAYER_FRONT);
  return scene;
}
const scene = makeScene();

const gl = renderer.getContext() as WebGL2RenderingContext;
function hashPixels(): string {
  const px = new Uint8Array(W * H * 4);
  gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0xdeadbeef;
  for (let i = 0; i < px.length; i++) { h1 = Math.imul(h1 ^ px[i], 0x01000193) >>> 0; h2 = Math.imul(h2 + px[i] + i, 0x85ebca6b) >>> 0; }
  let nz = 0; for (let i = 0; i < px.length; i += 4) if (px[i] | px[i + 1] | px[i + 2]) nz++;
  return h1.toString(16) + h2.toString(16) + ':' + nz;
}

const golden: Record<string, unknown> = {};
type Cfg = { name: string; scale: number; bloom?: number; rays?: number; setup?: (c: ReturnType<typeof createSceneComposer>) => void; frames?: number };
const bloomOf = (s: number) => ({ strength: s, threshold: 0.2, knee: 0.3, scale: 2 } as never);
const rayOf = (s: number) => ({ strength: s } as never);
const CFGS: Cfg[] = [
  { name: 'scale1', scale: 1 },
  { name: 'scale2', scale: 2 },
  { name: 'scale3-bilinear', scale: 3, setup: c => c.setReconstruct('bilinear') },
  { name: 'scale2-catmull', scale: 2, setup: c => c.setReconstruct('catmull') },
  { name: 'scale2-ext', scale: 2, setup: c => { c.setTerrainDistance(true); c.setExternalSky(extTex); c.prepareTerrainDistance(renderer, scene, cam); } },
  { name: 'scale1-ext', scale: 1, setup: c => { c.setTerrainDistance(true); c.setExternalSky(extTex); c.prepareTerrainDistance(renderer, scene, cam); } },
  { name: 'scale2-ext-denoise', scale: 2, setup: c => { c.setTerrainDistance(true); c.setExternalSky(extTex); c.setVolumetricDenoise(true); c.prepareTerrainDistance(renderer, scene, cam); } },
  { name: 'bloom1', scale: 1, bloom: 0.9 },
  { name: 'bloom2', scale: 2, bloom: 0.9 },
  { name: 'rays-alt1', scale: 2, bloom: 0.6, rays: 0.8, setup: c => c.setSun(new THREE.Vector3(0.1, 0.15, -1.1).normalize(), 1) },
  { name: 'rays-alt0', scale: 2, bloom: 0.6, rays: 0.8, setup: c => c.setSun(new THREE.Vector3(0.1, 0.15, -1.1).normalize(), 0) },
  { name: 'rays-alt20', scale: 2, bloom: 0.6, rays: 0.8, setup: c => c.setSun(new THREE.Vector3(0.1, 0.15, -1.1).normalize(), 20) },
  { name: 'rays2-bloom', scale: 2, bloom: 0.6, rays: 0.8, setup: c => c.setSun(new THREE.Vector3(0.1, 0.15, -1.1).normalize(), 5) },
  { name: 'aa-scale1', scale: 1, setup: c => c.setAntiAlias(true) },
  { name: 'aa-scale2', scale: 2, setup: c => c.setAntiAlias(true) },
  { name: 'pixelArt24', scale: 1, setup: c => c.setPixelArt(24) },
  { name: 'pixelArt24-scale2', scale: 2, setup: c => c.setPixelArt(24) },
  { name: 'dither1', scale: 1, setup: c => c.setDither(1) },
  { name: 'shimmer', scale: 2, bloom: 0.6, rays: 0.8, setup: c => { c.setSun(new THREE.Vector3(0, 0.3, -1).normalize(), 3); c.setShimmer(0.6, 1.7); } },
  { name: 'interacting', scale: 2, bloom: 0.6, rays: 0.8, setup: c => c.setInteracting(true) },
  { name: 'softScale-change', scale: 1, setup: c => c.setSoftScale(2) },
  { name: 'resize', scale: 2, setup: c => { c.setSize(64, 48); c.setSize(W, H); } },
  { name: 'staggered', scale: 2, frames: 6, setup: c => { c.setStaggeredCompile(true); for (let i = 0; i < 3; i++) c.prewarmShadersStep(renderer, 1); } },
];
for (const cfg of CFGS) {
  const comp = createSceneComposer(W, H, cfg.scale, bloomOf(cfg.bloom ?? 0), rayOf(cfg.rays ?? 0), 0);
  cfg.setup?.(comp);
  const deferred: boolean[] = [];
  for (let f = 0; f < (cfg.frames ?? 1); f++) { comp.render(renderer, scene, cam); deferred.push(comp.wasDeferredForCompile()); }
  golden[cfg.name] = { px: hashPixels(), softActive: comp.softActive(), render: comp.renderSize(), soft: comp.softSize(), rayGain: comp.lastRayGain(), deferred: deferred.join(','), dither: comp.getDither(), bloom: comp.getBloom(), rays: comp.getGodRays() };
  comp.dispose();
}

// 장노출 누적: 세 걸음(무게 다름) → 풀기. 고정 바닥(captureAsFixedBase) 경로도.
for (const variant of ['plain', 'fixedGround', 'lighten']) {
  const comp = createSceneComposer(W, H, 1, bloomOf(0), rayOf(0), 0);
  comp.beginAccumulation(renderer);
  const steps = [{ weight: 1, captureAsFixedBase: variant === 'fixedGround' }, { weight: 0.5, lighten: variant === 'lighten' }, { weight: 2 }];
  for (const s of steps) comp.renderAccumStep(renderer, scene, cam, s);
  comp.resolveAccumulation(renderer, { exposureGain: 1.7, shadowLift: 0.2, useFixedGround: variant === 'fixedGround', asinhStrength: 8 });
  golden['accum-' + variant] = { px: hashPixels() };
  comp.endAccumulation();
  comp.dispose();
}
golden.__api = Object.keys(createSceneComposer(8, 8, 1, bloomOf(0), rayOf(0), 0)).sort().join(',');
(window as unknown as Record<string, unknown>).__golden = golden;
document.title = 'DONE';
