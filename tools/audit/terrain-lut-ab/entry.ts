/**
 * 지형 공기원근 LUT A/B 하네스 진입점 — 합성 산맥 DEM(Terrarium 타일을 캔버스로 만듦) 위에 실제 TerrainField 를 그리고
 * `uUseLutAerial` 0(옛 atm_* 해석식) 대 1(Bruneton LUT)을 같은 시점에서 비교합니다. 실제 앱 셰이더 문자열 그대로.
 * 결과는 window.__out = [{ label, a(dataURL), b(dataURL), stats }].
 */
import * as THREE from 'three';
import { clearDemCache, loadDemPatch } from '../../../src/utils/terrain/demTiles';
import { createTerrainField, updateTerrainFieldEye, FAR_FIELD_FAR_M, FAR_FIELD_RINGS, FIELD_RINGS, FIELD_SPOKES } from '../../../src/engine/scene/TerrainField';
import { NativeAtmosphereLutGenerator } from '../../../src/engine/atmosphere/atmosphereLutGenerator';
import { AtmosphereParameters } from '../../../src/engine/atmosphere/atmosphereParameters';
import { createSeaPlane } from '../../../src/engine/scene/SeaPlane';
import { createBuildingField } from '../../../src/engine/scene/BuildingField';
import { createFarHorizonField } from '../../../src/engine/scene/FarHorizonField';
import { ATMOSPHERE_GLSL, makeTuningUniforms } from '../../../src/utils/weather/atmosphere';
import { brunetonLutGlsl } from '../../../src/engine/atmosphere/brunetonLutGlsl';
import { getTerrainAerialLut } from '../../../src/engine/atmosphere/terrainAerialLut';

const LAT = 37.0, LON = 127.0, EYE = 1.6;
const q = new URLSearchParams(location.search);
const W = Number(q.get('w') || 360), H = Number(q.get('h') || 240);
const errors: string[] = [];
const oe = console.error; console.error = (...a: unknown[]) => { errors.push(a.join(' ')); oe(...a); };
window.addEventListener('error', e => errors.push(String(e.message)));

// ── 합성 DEM: 관측자 주변은 완만, 3~45 km 에 산맥(여러 겹 능선) ───────────────
const TILE_PX = 256;
function mercTile(lat: number, lon: number, z: number) {
  const n = 2 ** z, r = lat * Math.PI / 180;
  return { x: (lon + 180) / 360 * n, y: (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n };
}
const hash = (x: number, y: number) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); };
const vnoise = (x: number, y: number) => {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  return (hash(xi, yi) * (1 - u) + hash(xi + 1, yi) * u) * (1 - v) + (hash(xi, yi + 1) * (1 - u) + hash(xi + 1, yi + 1) * u) * v;
};
function heightAt(xm: number, ym: number): number {
  const d = Math.hypot(xm, ym);
  const ridge = 1 - Math.abs(2 * vnoise(xm / 9000 + 7, ym / 9000 + 3) - 1);
  const fine = vnoise(xm / 1500, ym / 1500) * 0.35 + vnoise(xm / 400, ym / 400) * 0.1;
  const rise = Math.min(1, Math.max(0, (d - 2500) / 14000));
  return 30 + rise * (260 + ridge * ridge * 1500 + fine * 500) + (1 - rise) * fine * 25;
}
const tileCache = new Map<string, string>();
function tileUrl(z: number, tx: number, ty: number): string {
  const key = `${z}/${tx}/${ty}`;
  const hit = tileCache.get(key); if (hit) return hit;
  const c = document.createElement('canvas'); c.width = c.height = TILE_PX;
  const g = c.getContext('2d')!; const img = g.createImageData(TILE_PX, TILE_PX);
  const o = mercTile(LAT, LON, z);
  const spanM = 40075016.686 * Math.cos(LAT * Math.PI / 180) / 2 ** z;
  for (let j = 0; j < TILE_PX; j++) for (let i = 0; i < TILE_PX; i++) {
    const xm = (tx + (i + 0.5) / TILE_PX - o.x) * spanM, ym = (ty + (j + 0.5) / TILE_PX - o.y) * spanM;
    const v = heightAt(xm, ym) + 32768;
    const k = (j * TILE_PX + i) * 4;
    img.data[k] = Math.floor(v / 256); img.data[k + 1] = Math.floor(v) % 256; img.data[k + 2] = Math.floor((v - Math.floor(v)) * 256); img.data[k + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const url = c.toDataURL('image/png'); tileCache.set(key, url); return url;
}

async function main() {
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1); renderer.setSize(W, H, false);
  const loadTexture = (u: string) => new Promise<THREE.Texture>((res, rej) => { new THREE.TextureLoader().load(u, res, undefined, rej); });

  clearDemCache();
  const patch = await loadDemPatch(LAT, LON, 3000, { renderer, loadTexture, block: 3, tileUrl });
  const maskPatch = await loadDemPatch(LAT, LON, 60000, { renderer, loadTexture, block: 3, tileUrl });
  if (!patch || !maskPatch) throw new Error('DEM 패치 없음');

  const params = new AtmosphereParameters();
  const gen = new NativeAtmosphereLutGenerator(renderer);
  await gen.update();
  const t = gen.textures;
  const luts = { transmittance: t.transmittanceTexture, irradiance: t.irradianceTexture, scattering: t.scatteringTexture, singleMie: t.singleMieScatteringTexture, earthRadiusM: params.bottomRadiusM, atmosTopM: params.topRadiusM };

  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(50, W / H, 0.1, 2000); cam.position.set(0, 0, 0);
  const field = createTerrainField({ patch, eyePatch: patch, farPatch: maskPatch, eyeHeightM: EYE, farM: FAR_FIELD_FAR_M, rings: FIELD_RINGS + FAR_FIELD_RINGS, spokes: FIELD_SPOKES });
  field.mesh.renderOrder = -0.48; scene.add(field.mesh); updateTerrainFieldEye(field, cam);
  const atmosphere = { betaMie: 0.08, angstrom: 1.3, elevScale: 1.0, ozoneDU: 330 };

  const grab = () => canvas.toDataURL('image/png');
  const readPix = () => {
    const gl = renderer.getContext() as WebGL2RenderingContext; const b = new Uint8Array(W * H * 4);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, b); return b;
  };
  const SCEN = [
    { label: '한낮 45° · 해 쪽', alt: 45, az: 100, look: 100, expo: 6.0, irr: [1.0, 1.0, 1.0] },
    { label: '한낮 45° · 해 반대', alt: 45, az: 100, look: 280, expo: 6.0, irr: [1.0, 1.0, 1.0] },
    { label: '새벽 3° · 해 쪽', alt: 3, az: 100, look: 100, expo: 1.0, irr: [0.169, 0.18, 0.154] },
    { label: '새벽 3° · 해 반대', alt: 3, az: 100, look: 280, expo: 1.0, irr: [0.169, 0.18, 0.154] },
    { label: '일몰 직후 -2° · 해 쪽', alt: -2, az: 100, look: 100, expo: 1.0, irr: [0.02, 0.025, 0.04] },
  ];
  // 구운 표 직접 점검(해 45°, 눈 1.6m): mu 층 하나의 거리별 T / frac
  const dbg: Record<string, unknown> = {};
  {
    const bk = getTerrainAerialLut(renderer); bk.update(luts, 45, EYE);
    const tgt = (bk as unknown as { target: THREE.WebGLRenderTarget }).target;
    for (const z of [2, 5, 9]) {
      renderer.setRenderTarget(tgt, z);
      const px = new Uint16Array(96 * 24 * 4);
      renderer.readRenderTargetPixels(tgt, 0, 0, 96, 24, px as unknown as Uint8Array);
      const half = (h: number) => { const e = (h >> 10) & 31, m = h & 1023, sg = h >> 15 ? -1 : 1; return e === 0 ? sg * m * 2 ** -24 : sg * (1 + m / 1024) * 2 ** (e - 15); };
      const row = (y: number, x: number) => [0, 1, 2].map(c => +half(px[(y * 96 + x) * 4 + c]).toFixed(3));
      dbg['z' + z] = { T_d: [0, 5, 15, 30, 47].map(x => ({ x, T: row(12, x), F: row(12, x + 48) })) };
      renderer.setRenderTarget(null);
    }
  }
  // 같은 표를 읽는 나머지 지면 셰이더(바다 · 건물 · 먼 수평선) 컴파일·링크 점검 — 샘플러 한도 초과 같은 오류를 잡습니다.
  const compileCheck: Record<string, string> = {};
  {
    const bk = getTerrainAerialLut(renderer); bk.update(luts, 45, EYE);
    const handles: Record<string, { mesh: THREE.Mesh; distMesh: THREE.Mesh; litMesh: THREE.Mesh; material: THREE.ShaderMaterial }> = {
      바다: createSeaPlane({ patch, maskPatch, eyeHeightM: EYE }) as never,
      건물: createBuildingField({ eyeHeightM: EYE }) as never,
      먼수평선: createFarHorizonField() as never,
    };
    for (const [name, h] of Object.entries(handles)) {
      const before = errors.length;
      h.material.uniforms.uUseLutAerial.value = 1; h.material.uniforms.tTerrainAerial.value = bk.texture;
      const sc = new THREE.Scene();
      for (const m of [h.mesh, h.distMesh, h.litMesh]) { m.visible = true; sc.add(m); }
      renderer.compile(sc, cam);
      renderer.render(sc, cam);   // 지연 컴파일·링크 오류까지 확정
      const info = renderer.info.programs?.filter(p => p.diagnostics) ?? [];
      if (info.length) errors.push('programs diagnostics: ' + JSON.stringify(info.map(p => p.diagnostics)).slice(0, 300));
      compileCheck[name] = errors.length === before ? 'OK' : errors.slice(before).map(e => e.slice(0, 300)).join(' | ');
    }
  }
  // ── 하늘 모델 대 하늘 모델: 지면 끝색(atm_skyRadiance) vs 하늘·구름이 읽는 Bruneton LUT 하늘 ─────────────
  const skyCompare: Record<string, unknown> = {};
  {
    const GW = 24, GH = 20;
    const names = { earthRadiusM: 'uEarthRadiusM', atmosTopM: 'uAtmosTopM', transmittance: 'tTransmittance', irradiance: 'tIrradiance' };
    const frag = `precision highp float;
precision highp sampler3D;
uniform float uEarthRadiusM; uniform float uAtmosTopM;
uniform sampler2D tTransmittance; uniform sampler2D tIrradiance;
uniform sampler3D tScat; uniform sampler3D tMie;
uniform float uMode; uniform float uSunAlt; uniform vec3 uSkyRadToLum;
uniform float uBeta; uniform float uAngstrom; uniform float uElevScale; uniform float uOzone;
layout(location = 0) out vec4 outColor;
${ATMOSPHERE_GLSL}
${brunetonLutGlsl(names)}
void main() {
  float e = radians(0.5) * pow(70.0 / 0.5, (floor(gl_FragCoord.y) + 0.5) / ${GH}.0);   // 0.5°~70° 로그 간격
  float phi = radians(180.0) * (floor(gl_FragCoord.x) + 0.5) / ${GW}.0;
  float sa = radians(uSunAlt);
  vec3 dir = vec3(cos(e) * sin(phi), sin(e), -cos(e) * cos(phi));
  vec3 sun = vec3(0.0, sin(sa), -cos(sa));
  float cosG = clamp(dot(dir, sun), -1.0, 1.0);
  vec3 c;
  if (uMode < 0.5) {
    c = max(atm_skyRadiance(degrees(e), cosG, uSunAlt, uBeta, uAngstrom, uElevScale, uOzone), vec3(0.0));
  } else {
    float R = uEarthRadiusM * 0.001; float rCam = R + 0.0016;
    float nu = cosG;
    float phR = (3.0 / (16.0 * 3.14159265)) * (1.0 + nu * nu);
    float phM = (3.0 / (8.0 * 3.14159265)) * (1.0 - 0.64) * (1.0 + nu * nu) / ((2.0 + 0.64) * pow(max(1.0 + 0.64 - 1.6 * nu, 1e-2), 1.5));
    c = (sampleScattering4D(tScat, rCam, sin(e), sin(sa), nu, false) * phR + sampleScattering4D(tMie, rCam, sin(e), sin(sa), nu, false) * phM) * uSkyRadToLum;
  }
  outColor = vec4(c, 1.0);
}`;
    const mat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: 'precision highp float;\nin vec2 position;\nvoid main(){ gl_Position = vec4(position, 0.0, 1.0); }\n',
      fragmentShader: frag,
      uniforms: {
        ...makeTuningUniforms(),
        uEarthRadiusM: { value: params.bottomRadiusM }, uAtmosTopM: { value: params.topRadiusM },
        tTransmittance: { value: luts.transmittance }, tIrradiance: { value: luts.irradiance }, tScat: { value: luts.scattering }, tMie: { value: luts.singleMie },
        uMode: { value: 0 }, uSunAlt: { value: 45 }, uSkyRadToLum: { value: params.skyRadianceToRelativeLuminance },
        uBeta: { value: atmosphere.betaMie }, uAngstrom: { value: atmosphere.angstrom }, uElevScale: { value: atmosphere.elevScale }, uOzone: { value: atmosphere.ozoneDU },
      },
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    });
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 3, -1, -1, 3]), 2));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);
    const msh = new THREE.Mesh(geo, mat); msh.frustumCulled = false;
    const sc = new THREE.Scene(); sc.add(msh); const oc = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const rt = new THREE.WebGLRenderTarget(GW, GH, { type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false });
    const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
    for (const alt of [45, 20, 10, 3, 0, -3]) {
      const px: Float32Array[] = [];
      for (const mode of [0, 1]) {
        mat.uniforms.uMode.value = mode; mat.uniforms.uSunAlt.value = alt;
        renderer.setRenderTarget(rt); renderer.render(sc, oc);
        const b = new Float32Array(GW * GH * 4); renderer.readRenderTargetPixels(rt, 0, 0, GW, GH, b); px.push(b);
      }
      renderer.setRenderTarget(null);
      let n = 0, sl = 0, sl2 = 0, cg = 0, cr = 0, cgLow = 0, nLow = 0;
      const lowL: number[] = [], hiL: number[] = [];
      for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
        const k = (y * GW + x) * 4; const A = [px[0][k], px[0][k + 1], px[0][k + 2]], B = [px[1][k], px[1][k + 1], px[1][k + 2]];
        if (!(lum(...(A as [number, number, number])) > 1e-9 && lum(...(B as [number, number, number])) > 1e-12)) continue;
        const lr = Math.log(lum(B[0], B[1], B[2]) / lum(A[0], A[1], A[2]));
        const dBG = Math.abs(Math.log((B[2] / Math.max(B[1], 1e-12)) / (A[2] / Math.max(A[1], 1e-12))));
        const dRG = Math.abs(Math.log((B[0] / Math.max(B[1], 1e-12)) / (A[0] / Math.max(A[1], 1e-12))));
        n++; sl += lr; sl2 += lr * lr; cg += dBG; cr += dRG;
        if (y < 8) { nLow++; cgLow += dBG; lowL.push(lr); } else hiL.push(lr);
      }
      const mean = sl / Math.max(1, n);
      const avg = (a: number[]) => a.reduce((s2, v) => s2 + v, 0) / Math.max(1, a.length);
      skyCompare['해 ' + alt + '°'] = {
        표본: n, LUT대atm_휘도비_기하평균: +Math.exp(mean).toFixed(4), 로그표준편차: +Math.sqrt(Math.max(0, sl2 / Math.max(1, n) - mean * mean)).toFixed(3),
        색차_파랑대초록: +(cg / Math.max(1, n)).toFixed(3), 색차_빨강대초록: +(cr / Math.max(1, n)).toFixed(3),
        지평선근처_휘도비: +Math.exp(avg(lowL)).toFixed(4), 고고도_휘도비: +Math.exp(avg(hiL)).toFixed(4), 지평선근처_파랑초록차: +(cgLow / Math.max(1, nLow)).toFixed(3),
      };
    }
  }
  const out: unknown[] = [];
  for (const s of SCEN) {
    const u = field.material.uniforms;
    u.uSurfaceIrr.value.set(s.irr[0], s.irr[1], s.irr[2]);
    u.uSunRadiance.value.set(s.alt > 0 ? 0.12 * s.expo : 0, s.alt > 0 ? 0.1 * s.expo : 0, s.alt > 0 ? 0.08 * s.expo : 0);
    u.uExposure.value = s.expo / 6.0 > 0 ? 1.0 : 1.0;
    u.uSunAltDeg.value = s.alt; u.uSunAltRad.value = s.alt * Math.PI / 180; u.uSunAzRad.value = s.az * Math.PI / 180;
    u.uBeta.value = atmosphere.betaMie; u.uAngstrom.value = atmosphere.angstrom; u.uElevScale.value = atmosphere.elevScale; u.uOzoneDU.value = atmosphere.ozoneDU;
    u.uAerial.value = 1;
    const ar = s.look * Math.PI / 180, pr = 2 * Math.PI / 180;
    cam.up.set(0, 1, 0); cam.lookAt(Math.sin(ar) * Math.cos(pr), Math.sin(pr), -Math.cos(ar) * Math.cos(pr)); cam.updateMatrixWorld(true);
    field.bakeSunShadow(renderer);
    const shots: { url: string; px: Uint8Array }[] = [];
    for (const on of [false, true]) {
      if (on) { const bk = getTerrainAerialLut(renderer); bk.update(luts, s.alt, EYE); field.setLutAerial(true, bk.texture); } else field.setLutAerial(false, null);
      renderer.setClearColor(0x808080, 1); renderer.clear(); renderer.render(scene, cam);
      shots.push({ url: grab(), px: readPix() });
    }
    // 통계: 바뀐 화소 비율, 바뀐 화소의 평균 |ΔRGB|, 평균 휘도 변화, 파랑/빨강 비 변화(색조)
    const [A, B] = [shots[0].px, shots[1].px];
    let changed = 0, d = 0, la = 0, lb = 0, ra = 0, ba = 0, rb = 0, bb = 0, n = 0;
    for (let i = 0; i < W * H; i++) {
      const k = i * 4; const isTerrain = !(A[k] === 128 && A[k + 1] === 128 && A[k + 2] === 128) || !(B[k] === 128 && B[k + 1] === 128 && B[k + 2] === 128);
      if (!isTerrain) continue; n++;
      const dd = Math.abs(A[k] - B[k]) + Math.abs(A[k + 1] - B[k + 1]) + Math.abs(A[k + 2] - B[k + 2]);
      if (dd > 3) { changed++; d += dd / 3; }
      la += 0.2126 * A[k] + 0.7152 * A[k + 1] + 0.0722 * A[k + 2]; lb += 0.2126 * B[k] + 0.7152 * B[k + 1] + 0.0722 * B[k + 2];
      ra += A[k]; ba += A[k + 2]; rb += B[k]; bb += B[k + 2];
    }
    out.push({ label: s.label, a: shots[0].url, b: shots[1].url, stats: {
      지형화소: n, 바뀐비율: +(changed / Math.max(1, n)).toFixed(3), 바뀐화소_평균차: +(d / Math.max(1, changed)).toFixed(2),
      휘도A: +(la / Math.max(1, n)).toFixed(1), 휘도B: +(lb / Math.max(1, n)).toFixed(1),
      색조A_BR: +(ba / Math.max(1, ra)).toFixed(3), 색조B_BR: +(bb / Math.max(1, rb)).toFixed(3),
    } });
  }
  const gl = renderer.getContext();
  (window as unknown as Record<string, unknown>).__out = { glError: gl.getError(), errors, dbg, compileCheck, skyCompare, scen: out };
  document.title = 'DONE::' + (errors.length ? 'ERR' : 'OK');
}
main().catch(e => { (window as unknown as Record<string, unknown>).__out = { fatal: String(e && (e as Error).stack || e), errors }; document.title = 'DONE::FATAL'; });
