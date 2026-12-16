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
import { createGpuGroundShadow } from '../../../src/engine/volumetric/gpuGroundShadow';
import { createSeaPlane } from '../../../src/engine/scene/SeaPlane';
import { createBuildingField } from '../../../src/engine/scene/BuildingField';
import { createFarHorizonField } from '../../../src/engine/scene/FarHorizonField';
import { FAR_HORIZON_AZ_BINS } from '../../../src/utils/terrain/farHorizonScanner';
import { ATMOSPHERE_GLSL, GROUND_DISPLAY_GLSL, makeTuningUniforms } from '../../../src/utils/weather/atmosphere';
import { brunetonLutGlsl } from '../../../src/engine/atmosphere/brunetonLutGlsl';
import { getTerrainAerialLut } from '../../../src/engine/atmosphere/terrainAerialLut';
import { hdrAutoExposure } from '../../../src/engine/volumetric/exposureMeter';
import { getTuning } from '../../../src/utils/weather/skyTuning';
import { NOON_SCENE_LUM } from '../../../src/engine/volumetric/volumetricSceneCore';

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
let SEA = false;
function heightAt(xm: number, ym: number): number {
  if (SEA) return -3;
  const d = Math.hypot(xm, ym);
  const ridge = 1 - Math.abs(2 * vnoise(xm / 9000 + 7, ym / 9000 + 3) - 1);
  const fine = vnoise(xm / 1500, ym / 1500) * 0.35 + vnoise(xm / 400, ym / 400) * 0.1;
  const rise = Math.min(1, Math.max(0, (d - 2500) / 14000));
  return 30 + rise * (260 + ridge * ridge * 1500 + fine * 500) + (1 - rise) * fine * 25;
}
const tileCache = new Map<string, string>();
function tileUrl(z: number, tx: number, ty: number): string {
  const key = `${SEA ? 's' : ''}${z}/${tx}/${ty}`;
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
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1); renderer.setSize(W, H, false);
  const loadTexture = (u: string) => new Promise<THREE.Texture>((res, rej) => { new THREE.TextureLoader().load(u, res, undefined, rej); });

  clearDemCache();
  const patch = await loadDemPatch(LAT, LON, 3000, { renderer, loadTexture, block: 3, tileUrl });
  const maskPatch = await loadDemPatch(LAT, LON, 60000, { renderer, loadTexture, block: 3, tileUrl });
  if (!patch || !maskPatch) throw new Error('DEM 패치 없음');

  const params = new AtmosphereParameters();
  { const q = new URLSearchParams(location.search); if (q.has('oz')) params.absorptionExtinction.multiplyScalar(+q.get('oz')!); if (q.has('mie')) { params.mieScattering.multiplyScalar(+q.get('mie')!); params.mieExtinction.multiplyScalar(+q.get('mie')!); } }   // LUT 항 훑기(§23)
  const gen = new NativeAtmosphereLutGenerator(renderer, { parameters: params });
  await gen.update();
  const t = gen.textures;
  const luts = { transmittance: t.transmittanceTexture, irradiance: t.irradianceTexture, scattering: t.scatteringTexture, singleMie: t.singleMieScatteringTexture, earthRadiusM: params.bottomRadiusM, atmosTopM: params.topRadiusM };

  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(50, W / H, 0.1, 2000); cam.position.set(0, 0, 0);
  const field = createTerrainField({ patch, eyePatch: patch, farPatch: maskPatch, eyeHeightM: EYE, farM: FAR_FIELD_FAR_M, rings: FIELD_RINGS + FAR_FIELD_RINGS, spokes: FIELD_SPOKES });
  field.mesh.renderOrder = -0.48; scene.add(field.mesh); updateTerrainFieldEye(field, cam);
  const atmosphere = { betaMie: 0.08, angstrom: 1.3, elevScale: 1.0, ozoneDU: 330 };
  { const q = new URLSearchParams(location.search); if (q.has('ozone')) atmosphere.ozoneDU = +q.get('ozone')!; if (q.has('beta')) atmosphere.betaMie = +q.get('beta')!; if (q.has('ang')) atmosphere.angstrom = +q.get('ang')!; }   // 대기 항 훑기(§23)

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
  // ── 끝색 환산 점검: 해 고도별 전하늘 평균 skyGain 대 고도각 행별 배율 ──
  const gainChk: Record<string, unknown> = {};
  for (const alt of [-3, -1.5, 0, 1.5, 3, 4.5, 6, 10, 20, 45]) {
    const bk = getTerrainAerialLut(renderer); bk.update(luts, alt, EYE, { wantSkyGain: true });
    for (const row of [2, 5, 8]) gainChk[`해${alt}_행${row}(${(0.5 * Math.pow(140, (row + 0.5) / 20)).toFixed(1)}°)`] = { 전하늘: 0, 고도별: bk.gainGrid[row].filter((_, i) => i % 3 === 0).map((v, i) => `az${i * 3 * 7.5}:${v.toFixed(1)}`).join(' ') };
    gainChk['해' + alt] = { 전하늘: +bk.skyGain.toFixed(3), 고도별: bk.gainByElev.filter((_, i) => i % 2 === 0).map(r => `${r.elevDeg.toFixed(1)}°:${r.gain.toFixed(2)}`).join(' ') };
  }
  // ── D0 표시 노출 측정(display-path-design.md): 하늘 노출 E_sky(alt) 대 지면 노출 G(alt)=DISP_EXPO·순응·눈순응, 그 비 대 skyGain ──
  const dispChk: Record<string, unknown>[] = [];
  let sharedGainOf = (_alt: number) => 0;
  {
    const irr = gen.irradianceRenderTarget, IW = irr.width, IH = irr.height;
    const half = (h: number) => { const e = (h >> 10) & 31, m = h & 1023, sg = h >> 15 ? -1 : 1; return e === 0 ? sg * m * 2 ** -24 : sg * (1 + m / 1024) * 2 ** (e - 15); };
    const isF = irr.texture.type === THREE.FloatType;
    const buf: ArrayBufferView = isF ? new Float32Array(IW * IH * 4) : new Uint16Array(IW * IH * 4);
    renderer.readRenderTargetPixels(irr, 0, 0, IW, IH, buf as unknown as Uint8Array);
    const val = (x: number, c: number) => isF ? (buf as Float32Array)[x * 4 + c] : half((buf as Uint16Array)[x * 4 + c]);
    const skyE = (alt: number) => {
      const mu = Math.sin(alt * Math.PI / 180), xf = (0.5 + 0.5 * mu) * (IW - 1), x0 = Math.floor(xf), x1 = Math.min(IW - 1, x0 + 1), f = xf - x0;
      const l = (x: number) => 0.2126 * val(x, 0) + 0.7152 * val(x, 1) + 0.0722 * val(x, 2);
      return l(x0) * (1 - f) + l(x1) * f;
    };
    const t = getTuning(), ss = (a: number, b: number, x: number) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };
    const e75 = skyE(75);
    const eSkyOf = (alt: number) => hdrAutoExposure(NOON_SCENE_LUM * skyE(alt) / e75);
    sharedGainOf = (alt: number) => eSkyOf(alt) / eSkyOf(45);   // 앱 D1 의 autoExposure(해)/autoExposure(45°)
    let ref = 0;
    const rows: Record<string, number>[] = [];
    for (const alt of [-12, -6, -3, 0, 3, 6, 10, 20, 35, 45, 60, 75]) {
      const eSky = hdrAutoExposure(NOON_SCENE_LUM * skyE(alt) / e75);
      const rod = 1 - ss(-18, -12, alt);
      const adapt = (1 + (t.adaptMax - 1) * ss(t.adaptStartAlt, t.adaptEndAlt, alt)) * (1 + (t.rodAdaptGain - 1) * rod);   // 도시광 0 가정(ADAPT_ROD=rodAdaptGain)
      const eye = 1 + 2 * ss(18, -3, alt);
      const G = t.displayExposure * adapt * eye;
      const bk = getTerrainAerialLut(renderer); bk.update(luts, alt, EYE, { wantSkyGain: true });
      const R = eSky / G;
      if (alt === 45) ref = bk.skyGain / R;
      rows.push({ alt, eSky: +eSky.toFixed(4), G: +G.toFixed(4), 비R: +R.toExponential(3) as unknown as number, skyGain: +bk.skyGain.toFixed(3), E: skyE(alt) });
    }
    for (const r of rows) dispChk.push({ ...r, 'skyGain÷(R·기준)': +(r.skyGain / (r.비R * ref)).toFixed(3) });
  }
  // ── frac 기준 점검: 구운 표의 산란 비율 frac · 투과율 T 대 옛 식 1−exp(−τ·d) (같은 거리 · 시선 고도) ──
  const fracChk: Record<string, unknown> = {};
  {
    const DS = [2, 5, 10, 20, 30, 50, 64];
    const oldFrag = `precision highp float;
uniform float uBeta; uniform float uAngstrom; uniform float uElevScale;
layout(location = 0) out vec4 outColor;
${ATMOSPHERE_GLSL}
void main() {
  float d[7] = float[7](${DS.map(v => v.toFixed(1)).join(',')});
  float k = floor(gl_FragCoord.x);
  vec3 T = atm_aerialTransmittance(d[int(k)], 0.0, uBeta, uAngstrom, uElevScale);
  outColor = vec4(T, 1.0);
}`;
    const oldMat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: 'precision highp float;\nin vec2 position;\nvoid main(){ gl_Position = vec4(position, 0.0, 1.0); }\n', fragmentShader: oldFrag,
      uniforms: { ...makeTuningUniforms(), uBeta: { value: 0.08 }, uAngstrom: { value: 1.3 }, uElevScale: { value: 1.0 } }, depthTest: false, depthWrite: false });
    const oldRT = new THREE.WebGLRenderTarget(7, 1, { type: THREE.FloatType, format: THREE.RGBAFormat, depthBuffer: false });
    const g2 = new THREE.BufferGeometry(); g2.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 3, -1, -1, 3]), 2)); g2.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);
    const sc2 = new THREE.Scene(); const ms = new THREE.Mesh(g2, oldMat); ms.frustumCulled = false; sc2.add(ms);
    renderer.setRenderTarget(oldRT); renderer.render(sc2, cam);
    const op = new Float32Array(7 * 4); renderer.readRenderTargetPixels(oldRT, 0, 0, 7, 1, op); renderer.setRenderTarget(null);
    fracChk['옛식_1-T_rgb'] = DS.map((d, i) => ({ d, 비율: [0, 1, 2].map(c => +(1 - op[i * 4 + c]).toFixed(3)) }));
    const half = (h: number) => { const e = (h >> 10) & 31, m = h & 1023, sg = h >> 15 ? -1 : 1; return e === 0 ? sg * m * 2 ** -24 : sg * (1 + m / 1024) * 2 ** (e - 15); };
    for (const alt of [3, 45]) {
      const bk = getTerrainAerialLut(renderer); bk.update(luts, alt, EYE);
      const tgt = (bk as unknown as { target: THREE.WebGLRenderTarget }).target;
      for (const [z, muTxt] of [[12, 'mu≈0.003(지평선 바로 위)'], [14, 'mu≈0.03(능선 눈높이)'], [17, 'mu≈0.09']] as const) {
        renderer.setRenderTarget(tgt, z);
        const px = new Uint16Array(144 * 24 * 4);
        renderer.readRenderTargetPixels(tgt, 0, 0, 144, 24, px as unknown as Uint8Array);
        const rd = (y: number, x: number) => [0, 1, 2].map(c => +half(px[(y * 144 + x) * 4 + c]).toFixed(3));
        for (const [row, nuTxt] of [[23, '해 쪽 nu≈+1'], [0, '해 반대 nu≈−1']] as const) {
          fracChk[`해${alt}°_${muTxt}_${nuTxt}`] = DS.map(d => { const x = Math.min(47, Math.round(Math.sqrt(d / 64) * 47)); return { d, frac: rd(row, 48 + x), T: rd(row, x) }; });
        }
      }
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
  // 땅 구름 그림자 GPU 지도(gpuGroundShadow) 컴파일·실행 점검
  {
    const before = errors.length;
    const gs = createGpuGroundShadow(renderer, 96);
    const macro = new THREE.DataTexture(new Float32Array(16 * 16 * 4).map((_, i) => (i % 4 === 3 ? 1 : ((i >> 2) % 16) / 16)), 16, 16, THREE.RGBAFormat, THREE.FloatType);
    macro.needsUpdate = true;
    const tex = gs.render(renderer, { macroTex: macro, macroMix: 0, macroExtentKm: 768, obsCover: [0, 0, 0], layerKm: [1.5, 4.2, 9], tau: [8, 4, 0.5], sunAzDeg: 120, sunAltDeg: 20, halfM: 12000 });
    compileCheck['땅구름그림자GPU'] = gs.active && tex && errors.length === before ? 'OK' : (errors.slice(before).join(' | ').slice(0, 300) || 'inactive');
    gs.dispose();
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
  // ── 해 −3°~3° 능선–하늘 앞뒤 비교(A안 프로토타입) ─────────────────────────────
  // 하늘 배경 = Bruneton LUT 하늘 × 해 고도별 환산 배율 → 지면과 같은 표시 변환(앱에서 하늘·구름이 이 모델을 읽음).
  // 앞(현재 앱) = 지면 끝색 atm 하늘 · LUT 끔 / 중간 = LUT 공기원근만 / 뒤(A안) = 끝색도 LUT 하늘.
  const ridge: unknown[] = [];
  {
    const names = { earthRadiusM: 'uEarthRadiusM', atmosTopM: 'uAtmosTopM', transmittance: 'tTransmittance', irradiance: 'tIrradiance' };
    const bgFrag = `precision highp float;
precision highp sampler3D;
uniform float uEarthRadiusM; uniform float uAtmosTopM;
uniform sampler2D tTransmittance; uniform sampler2D tIrradiance;
uniform sampler3D tScat; uniform sampler3D tMie;
uniform float uSunAlt; uniform vec3 uSkyRadToLum; uniform float uGain;
uniform vec3 uRight; uniform vec3 uUp; uniform vec3 uFwd; uniform vec2 uTan;
in vec2 vNdc;
layout(location = 0) out vec4 outColor;
${ATMOSPHERE_GLSL}
${GROUND_DISPLAY_GLSL}
${brunetonLutGlsl(names)}
void main() {
  vec3 dir = normalize(uFwd + uRight * vNdc.x * uTan.x + uUp * vNdc.y * uTan.y);
  float sa = radians(uSunAlt);
  vec3 sun = vec3(0.0, sin(sa), -cos(sa));
  vec3 sunW = vec3(sin(radians(100.0)) * cos(sa), sin(sa), -cos(radians(100.0)) * cos(sa));
  float nu = clamp(dot(dir, sunW), -1.0, 1.0);
  float mu = max(dir.y, 0.0087);
  float rCam = uEarthRadiusM * 0.001 + 0.0016;
  float phR = (3.0 / (16.0 * 3.14159265)) * (1.0 + nu * nu);
  float phM = (3.0 / (8.0 * 3.14159265)) * (1.0 - 0.64) * (1.0 + nu * nu) / ((2.0 + 0.64) * pow(max(1.0 + 0.64 - 1.6 * nu, 1e-2), 1.5));
  vec3 sky = (sampleScattering4D(tScat, rCam, mu, sin(sa), nu, false) * phR + sampleScattering4D(tMie, rCam, mu, sin(sa), nu, false) * phM) * uSkyRadToLum * uGain;
  outColor = vec4(atm_display_ground(max(sky, vec3(0.0)) / atm_groundEyeAdaptEff(uSunAlt), 1.0, uSunAlt), 1.0);
}`;
    const bgMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: 'precision highp float;\nin vec2 position;\nout vec2 vNdc;\nvoid main(){ vNdc = position; gl_Position = vec4(position, 0.0, 1.0); }\n',
      fragmentShader: bgFrag,
      uniforms: {
        ...makeTuningUniforms(),
        uEarthRadiusM: { value: params.bottomRadiusM }, uAtmosTopM: { value: params.topRadiusM },
        tTransmittance: { value: luts.transmittance }, tIrradiance: { value: luts.irradiance }, tScat: { value: luts.scattering }, tMie: { value: luts.singleMie },
        uSunAlt: { value: 0 }, uSkyRadToLum: { value: params.skyRadianceToRelativeLuminance }, uGain: { value: 1 },
        uRight: { value: new THREE.Vector3() }, uUp: { value: new THREE.Vector3() }, uFwd: { value: new THREE.Vector3() }, uTan: { value: new THREE.Vector2() },
      },
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    });
    const bgGeo = new THREE.BufferGeometry(); bgGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 3, -1, -1, 3]), 2));
    bgGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);
    const bg = new THREE.Mesh(bgGeo, bgMat); bg.frustumCulled = false; bg.renderOrder = -10;
    scene.add(bg);
    const lum3 = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
    // 선형 휘도(sRGB 부호화 해제 후 Rec.709 가중): 색이 진할수록 부호화 값의 휘도가 낮게 나오는 척도 왜곡을 없앰(§21)
    const dec = (v: number) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
    const linLum = (r: number, g: number, b: number) => 0.2126 * dec(r) + 0.7152 * dec(g) + 0.0722 * dec(b);
    const VARS = [['앞_현재앱', 0], ['중간_LUT공기원근', 1], ['뒤_A안', 2]] as const;
    for (const alt of [-3, -1.5, 0, 1.5, 3]) for (const look of [100, 280]) {
      const bk = getTerrainAerialLut(renderer); bk.update(luts, alt, EYE, { wantSkyGain: true });
      const gain = bk.skyGain; const mean = bk.atmSkyMean;
      const u = field.material.uniforms;
      const sinA = Math.max(0, Math.sin(alt * Math.PI / 180));
      u.uSurfaceIrr.value.set(mean[0] * 3.14, mean[1] * 3.14, mean[2] * 3.14);
      u.uSunRadiance.value.set(mean[0] * 6 * sinA, mean[1] * 5 * sinA, mean[2] * 4 * sinA);
      u.uExposure.value = 1.0;
      u.uSunAltDeg.value = alt; u.uSunAltRad.value = alt * Math.PI / 180; u.uSunAzRad.value = 100 * Math.PI / 180;
      u.uBeta.value = atmosphere.betaMie; u.uAngstrom.value = atmosphere.angstrom; u.uElevScale.value = atmosphere.elevScale; u.uOzoneDU.value = atmosphere.ozoneDU; u.uAerial.value = 1;
      const ar = look * Math.PI / 180, pr = 3 * Math.PI / 180;
      cam.up.set(0, 1, 0); cam.lookAt(Math.sin(ar) * Math.cos(pr), Math.sin(pr), -Math.cos(ar) * Math.cos(pr)); cam.updateMatrixWorld(true);
      const rr = new THREE.Vector3(), uu = new THREE.Vector3(), ff = new THREE.Vector3();
      cam.matrixWorld.extractBasis(rr, uu, ff); ff.multiplyScalar(-1);
      const bu = bgMat.uniforms; bu.uSunAlt.value = alt; bu.uGain.value = gain; bu.uRight.value.copy(rr); bu.uUp.value.copy(uu); bu.uFwd.value.copy(ff);
      const th = Math.tan(cam.fov * Math.PI / 360); bu.uTan.value.set(th * cam.aspect, th);
      field.bakeSunShadow(renderer);
      const imgs: Record<string, string> = {}; const st: Record<string, unknown> = {};
      // 지형 가림(마스크) — 배경 없이 알파로
      bg.visible = false; field.setLutAerial(false, null);
      renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(scene, cam);
      const maskPx = readPix(); bg.visible = true;
      for (const [name, mode] of VARS) {
        if (mode === 0) field.setLutAerial(false, null); else field.setLutAerial(true, bk.texture, mode === 2 ? gain : 0);
        renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam);
        const P = readPix(); imgs[name] = grab();
        let cnt = 0, sL = 0, sBR = 0, sRG = 0; const lr: number[] = [];
        for (let x = 0; x < W; x++) {
          let edge = -1;
          for (let y = H - 1; y >= 0; y--) if (maskPx[(y * W + x) * 4 + 3] > 128) { edge = y; break; }
          if (edge < 8 || edge > H - 8) continue;
          let tr = 0, tg = 0, tb = 0, sr = 0, sg = 0, sb = 0;
          for (let k = 2; k <= 6; k++) {
            const a2 = ((edge - k) * W + x) * 4, b2 = ((edge + k) * W + x) * 4;
            tr += P[a2]; tg += P[a2 + 1]; tb += P[a2 + 2]; sr += P[b2]; sg += P[b2 + 1]; sb += P[b2 + 2];
          }
          const TL = lum3(tr, tg, tb) + 1e-3, SL = lum3(sr, sg, sb) + 1e-3;
          cnt++; lr.push(Math.log(TL / SL));
          sBR += Math.abs(Math.log((tb / Math.max(tr, 1)) / (sb / Math.max(sr, 1))));
          sRG += Math.abs(Math.log((tr / Math.max(tg, 1)) / (sr / Math.max(sg, 1))));
        }
        const m = lr.reduce((p2, v) => p2 + v, 0) / Math.max(1, lr.length);
        st[name] = { 열: cnt, 능선_하늘_휘도비: +Math.exp(m).toFixed(3), 휘도비_산포: +Math.sqrt(lr.reduce((p2, v) => p2 + (v - m) * (v - m), 0) / Math.max(1, lr.length)).toFixed(3), 색차_파랑대빨강: +(sBR / Math.max(1, cnt)).toFixed(3), 색차_빨강대초록: +(sRG / Math.max(1, cnt)).toFixed(3) };
      }
      ridge.push({ label: `해 ${alt}° · ${look === 100 ? '해 쪽' : '해 반대'}`, gain: +gain.toFixed(4), imgs, stats: st });
    }
    // ── 4면(지형 · 바다 · 먼 수평선 · 건물) 켜기/끄기: 같은 하늘 배경 위에 각 면을 실제 셰이더로 그려 앞(끔)/뒤(켬: LUT 공기원근 + A안 끝색) 비교 ──
    SEA = true; clearDemCache();
    const seaPatch = await loadDemPatch(LAT, LON, 3000, { renderer, loadTexture, block: 3, tileUrl });
    const seaMask = await loadDemPatch(LAT, LON, 60000, { renderer, loadTexture, block: 3, tileUrl });
    SEA = false;
    const sea = createSeaPlane({ patch: seaPatch, maskPatch: seaMask, eyeHeightM: EYE }) as never as { mesh: THREE.Mesh; material: THREE.ShaderMaterial };
    const bld = createBuildingField({ eyeHeightM: EYE }) as never as { mesh: THREE.Mesh; material: THREE.ShaderMaterial; setBuildings: (d: unknown) => void; setPatch: (a: unknown, b: unknown, c: unknown) => void; setObserver: (a: number, b: number) => void };
    bld.setPatch(patch, patch, maskPatch); bld.setObserver(LAT, LON);
    const far = createFarHorizonField() as never as { mesh: THREE.Mesh; material: THREE.ShaderMaterial; setProfile: (p: unknown) => void };
    // 합성 먼 능선(방위마다 높이 · 거리 변화)
    {
      const nb = 3, nAz = FAR_HORIZON_AZ_BINS;
      const bands = [] as unknown[];
      for (let b = 0; b < nb; b++) {
        const elevM = new Float32Array(nAz), distM = new Float32Array(nAz), gradE = new Float32Array(nAz), gradS = new Float32Array(nAz);
        for (let i = 0; i < nAz; i++) { elevM[i] = 1400 + 700 * Math.sin(i * 0.045 + b) + 300 * Math.sin(i * 0.15); distM[i] = 30000 + b * 25000 + 8000 * Math.sin(i * 0.02); gradE[i] = 0.2 * Math.sin(i * 0.2); gradS[i] = 0.2 * Math.cos(i * 0.2); }
        bands.push({ minDistKm: 20 + b * 25, maxDistKm: 45 + b * 25, elevM, distM, gradE, gradS });
      }
      far.setProfile({ lat: LAT, lon: LON, observerGroundElevM: 0, azBins: nAz, startDistKm: 20, maxDistKm: 120, bands, stats: {} });
    }
    // 합성 건물 열: 상자(동 −1500..+1500 m, 남 −2500 m 쪽, 높이 40 m)
    {
      const pos: number[] = [], nor: number[] = [], gp: number[] = [], wc: number[] = [];
      let nBld = 0;
      const quad = (a: number[], b: number[], c: number[], d: number[], n: number[], cx: number, cz: number, roof: boolean) => {
        for (const v of [a, b, c, a, c, d]) { pos.push(...v); nor.push(...n); gp.push(cx, cz); if (roof) wc.push(-1, -1, 0, 0); else wc.push(0.5, 0.5, 6, 10); }
      };
      for (let k = 0; k < 14; k++) {
        const dist = 900 + k * 260, lat = ((k % 5) - 2) * 140, ca = Math.cos(100 * Math.PI / 180), sa2 = Math.sin(100 * Math.PI / 180);
        // 카메라 전방(방위 100°): 전방 = (동 sin, 남 −cos), 좌우 = 전방에 수직
        const e = dist * sa2 + lat * -ca, so = -dist * ca + lat * sa2, w = 90, h = 40 + (k % 3) * 25;
        const x0 = e - w / 2, x1 = e + w / 2, z0 = so - w / 2, z1 = so + w / 2;
        quad([x0, 0, z1], [x1, 0, z1], [x1, h, z1], [x0, h, z1], [0, 0, 1], e, so, false);
        quad([x1, 0, z0], [x0, 0, z0], [x0, h, z0], [x1, h, z0], [0, 0, -1], e, so, false);
        quad([x1, 0, z1], [x1, 0, z0], [x1, h, z0], [x1, h, z1], [1, 0, 0], e, so, false);
        quad([x0, 0, z0], [x0, 0, z1], [x0, h, z1], [x0, h, z0], [-1, 0, 0], e, so, false);
        quad([x0, h, z1], [x1, h, z1], [x1, h, z0], [x0, h, z0], [0, 1, 0], e, so, true);
        nBld++;
      }
      bld.setBuildings({ positions: new Float32Array(pos), normals: new Float32Array(nor), groundPos: new Float32Array(gp), wallCoords: new Float32Array(wc), buildingCount: nBld, vertexCount: pos.length / 3 });
    }
    const surfaces: Record<string, THREE.Mesh | null> = { 지형: field.mesh, 바다: sea.mesh, 먼수평선: far.mesh, 건물: bld.mesh };
    const mats: Record<string, THREE.ShaderMaterial | null> = { 지형: field.material as THREE.ShaderMaterial, 바다: sea.material, 먼수평선: far.material, 건물: bld.material };
    for (const m of [sea.mesh, far.mesh, bld.mesh]) { m.visible = true; m.frustumCulled = false; m.layers.set(0); scene.add(m); }
    const surfaceOut: unknown[] = [];
    for (const alt of [45, 3, 0, -2]) {
      const bk = getTerrainAerialLut(renderer); bk.update(luts, alt, EYE, { wantSkyGain: true });
      const gain = bk.skyGain; const mean = bk.atmSkyMean;
      const look = 100, ar = look * Math.PI / 180, pr = 3 * Math.PI / 180;
      cam.up.set(0, 1, 0); cam.lookAt(Math.sin(ar) * Math.cos(pr), Math.sin(pr), -Math.cos(ar) * Math.cos(pr)); cam.updateMatrixWorld(true);
      const rr = new THREE.Vector3(), uu = new THREE.Vector3(), ff = new THREE.Vector3();
      cam.matrixWorld.extractBasis(rr, uu, ff); ff.multiplyScalar(-1);
      const bu = bgMat.uniforms; bu.uSunAlt.value = alt; bu.uGain.value = gain; bu.uRight.value.copy(rr); bu.uUp.value.copy(uu); bu.uFwd.value.copy(ff);
      const th = Math.tan(cam.fov * Math.PI / 360); bu.uTan.value.set(th * cam.aspect, th);
      const sinA = Math.max(0, Math.sin(alt * Math.PI / 180));
      const expo = alt >= 10 ? 6.0 : 1.0;
      for (const m of Object.values(mats)) {
        const u = m!.uniforms; const set = (k: string, f: (v: { value: unknown }) => void) => { if (u[k]) f(u[k]); };
        set('uSurfaceIrr', v => (v.value as THREE.Vector3).set(mean[0] * 3.14, mean[1] * 3.14, mean[2] * 3.14));
        set('uSunRadiance', v => (v.value as THREE.Vector3).set(mean[0] * 6 * sinA, mean[1] * 5 * sinA, mean[2] * 4 * sinA));
        set('uHazeRadiance', v => (v.value as THREE.Vector3).set(mean[0], mean[1], mean[2]));
        set('uExposure', v => { v.value = expo; });
        set('uSunAltDeg', v => { v.value = alt; }); set('uSunAltRad', v => { v.value = alt * Math.PI / 180; }); set('uSunAzRad', v => { v.value = 100 * Math.PI / 180; });
        set('uBeta', v => { v.value = atmosphere.betaMie; }); set('uAngstrom', v => { v.value = atmosphere.angstrom; }); set('uElevScale', v => { v.value = atmosphere.elevScale; }); set('uOzoneDU', v => { v.value = atmosphere.ozoneDU; });
        set('uAerial', v => { v.value = 1; });
      }
      const imgs: Record<string, string> = {}; const st: Record<string, Record<string, unknown>> = {};
      for (const [name, mesh] of Object.entries(surfaces)) {
        for (const m of Object.values(surfaces)) if (m) m.visible = false;
        mesh!.visible = true;
        const um = mats[name]!.uniforms;
        // 가림 마스크(배경 없이 알파로)
        // mode 0 = 끔(현재 앱) · 1 = LUT 공기원근만 · 2 = LUT + A안 끝색
        const setMode = (mode: number) => {
          const g = mode >= 2 ? gain : 0;
          um.uLutHazeSrc.value = mode >= 3 ? 1 : 0; um.uLutFogExtKm.value = mode >= 8 ? [0.1, 0.15, 0.2, 0.3, 0.08, 0.08, 0.08, 0.08, 0.08, 0.08, 0.08, 0.08, 0.08, 0.08][mode - 8] : mode >= 4 ? 0.07 : 0;   // 모드 8~11: 컴포저 톤 모드의 연무 소광 훑기(0 · .02 · .035 · .05)
          if (um.DISP_SHARED_GAIN) um.DISP_SHARED_GAIN.value = mode === 5 ? sharedGainOf(alt) : mode >= 6 ? sharedGainOf(alt) * (12.78 / gain) : 0;
          if (um.DISP_TONE_COMPOSER) um.DISP_TONE_COMPOSER.value = mode >= 7 ? 1 : 0;
          { const tc = mode === 19 ? 1 : mode === 20 ? 0.5 : mode === 21 ? 0.25 : 0; if (um.DISP_TONE_CHROMA) um.DISP_TONE_CHROMA.value = tc; if (bgMat.uniforms.DISP_TONE_CHROMA) bgMat.uniforms.DISP_TONE_CHROMA.value = tc; }
          if (um.uLutSeaReflLut) um.uLutSeaReflLut.value = mode >= 16 ? 1 : 0;   // 16 이상: 바다 되비침 LUT
          if (um.DISP_CHROMA_FLOOR) um.DISP_CHROMA_FLOOR.value = mode === 13 || mode === 17 || mode === 18 ? 0.35 : mode === 14 ? 0.5 : mode === 15 ? 0.25 : 0;
          if (bgMat.uniforms.DISP_CHROMA_FLOOR) bgMat.uniforms.DISP_CHROMA_FLOOR.value = mode === 18 ? 1 : mode === 13 || mode === 17 ? 0.35 : mode === 14 ? 0.5 : mode === 15 ? 0.25 : 0;
          // 하늘 백드롭도 앱처럼 같은 노출 · 같은 톤으로 표시(앱의 하늘 = LUT × 하늘 노출 → 컴포저 ACES). 안 그러면 면과 하늘이 다른 곡선이라 이음 척도가 거짓말을 한다.
          if (bgMat.uniforms.DISP_SHARED_GAIN) { bgMat.uniforms.DISP_SHARED_GAIN.value = um.DISP_SHARED_GAIN ? um.DISP_SHARED_GAIN.value : 0; bgMat.uniforms.DISP_TONE_COMPOSER.value = um.DISP_TONE_COMPOSER ? um.DISP_TONE_COMPOSER.value : 0; }
          if (name === '지형') field.setLutAerial(mode > 0, mode > 0 ? bk.texture : null, g);
          else { um.uUseLutAerial.value = mode > 0 ? 1 : 0; if (mode > 0) um.tTerrainAerial.value = bk.texture; um.uLutSkyGain.value = g; }
        };
        setMode(0); bg.visible = false;
        renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(scene, cam);
        const maskPx = readPix(); bg.visible = true;
        { const col: number[] = []; for (let y = 0; y < H; y += 8) col.push(maskPx[(y * W + 180) * 4 + 3]); dbg['mask_' + name + '_' + alt] = col.join(','); }
        dbg['surf_' + name + '_' + alt] = { visible: mesh!.visible, verts: (mesh!.geometry.getAttribute('position') as THREE.BufferAttribute | undefined)?.count ?? -1, calls: renderer.info.render.calls, tris: renderer.info.render.triangles, layers: mesh!.layers.mask, ro: mesh!.renderOrder, hasPos: mesh!.position.toArray() };
        for (const mode of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]) {
          const tag = ['끔', 'LUT만', 'A안', 'A안_엔진연무0', 'A안_엔진연무.07', 'A안_연무.07_노출공유', 'A안_연무.07_노출공유+LUT단위', 'A안_연무.07_노출공유+LUT단위+컴포저톤', '컴포저_소광.1', '컴포저_소광.15', '컴포저_소광.2', '컴포저_소광.3', '컴포저_소광.08(엔진 맑은날)', '컴포저_소광.08+채도바닥.35', '컴포저_소광.08+채도바닥.5', '컴포저_소광.08+채도바닥.25', '컴포저_소광.08+바다되비침LUT', '컴포저_소광.08+바다되비침LUT+채도바닥.35', '분리_하늘바닥1_면바닥.35', '톤색도보존1', '톤색도보존.5', '톤색도보존.25'][mode];
          setMode(mode);
          renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam);
          const P = readPix(); imgs[`${name}_${tag}`] = grab();
          let n = 0, sl = 0, sr = 0, sg = 0, sb = 0, nearL = 0, nearN = 0, skyL = 0, skyN = 0, nearLin = 0, skyLin = 0;
          const nearC = [0, 0, 0], skyC = [0, 0, 0], nearC2 = [0, 0, 0], skyC2 = [0, 0, 0], skyC6 = [0, 0, 0];   // 새 척도: 이음 띠의 RGB 합(면 · 하늘)
          for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            const o = (y * W + x) * 4;
            if (maskPx[o + 3] > 128) { n++; const l = lum3(P[o], P[o + 1], P[o + 2]); sl += l; sr += P[o]; sg += P[o + 1]; sb += P[o + 2]; }
          }
          // 면 위쪽 가장자리 바로 위(하늘)와 아래(면)의 휘도 이음
          for (let x = 0; x < W; x++) {
            // 면이 GL 아래쪽(지형 · 먼 수평선 띠)인지 위쪽(바다: 마스크가 맨 위 행에서 켜지고 맨 아래 행은 꺼짐)인지 열마다 판별
            const s = maskPx[((H - 1) * W + x) * 4 + 3] > 128 && !(maskPx[x * 4 + 3] > 128) ? -1 : 1; let edge = -1;
            if (s > 0) { for (let y = H - 1; y >= 0; y--) if (maskPx[(y * W + x) * 4 + 3] > 128) { edge = y; break; } } else { for (let y = 0; y < H; y++) if (maskPx[(y * W + x) * 4 + 3] > 128) { edge = y; break; } }
            if (edge < 8 || edge > H - 8) continue;
            for (let k = 2; k <= 6; k++) { const a2 = ((edge - s * k) * W + x) * 4, b2 = ((edge + s * k) * W + x) * 4; nearL += lum3(P[a2], P[a2 + 1], P[a2 + 2]); skyL += lum3(P[b2], P[b2 + 1], P[b2 + 2]); nearLin += linLum(P[a2], P[a2 + 1], P[a2 + 2]); skyLin += linLum(P[b2], P[b2 + 1], P[b2 + 2]); for (let c = 0; c < 3; c++) { nearC[c] += P[a2 + c]; skyC[c] += P[b2 + c]; if (k === 2) { nearC2[c] += P[a2 + c]; skyC2[c] += P[b2 + c]; } if (k === 6) skyC6[c] += P[b2 + c]; } }
            nearN++; skyN++;
          }
          st[`${name}_${tag}`] = { 화소: n, 평균휘도: +(sl / Math.max(1, n)).toFixed(1), 평균RGB: [sr, sg, sb].map(v => +(v / Math.max(1, n)).toFixed(1)), 면_하늘_선형휘도비: nearN ? +((nearLin / (nearN * 5) + 1e-6) / (skyLin / (skyN * 5) + 1e-6)).toFixed(3) : null, 면_하늘_휘도비: nearN ? +((nearL / (nearN * 5) + 1e-3) / (skyL / (skyN * 5) + 1e-3)).toFixed(3) : null,
            // 새 척도(display-path-design.md §14): 이음 띠의 색조(B/R) — 면 · 하늘 · 차이. 하늘 위로 면이 더 파랗거나 밝으면 안 된다.
            이음띠: nearN ? { 면BR: +(nearC[2] / Math.max(1, nearC[0])).toFixed(3), 하늘BR: +(skyC[2] / Math.max(1, skyC[0])).toFixed(3), 띠수: nearN, 가까이_면BR: +(nearC2[2] / Math.max(1, nearC2[0])).toFixed(3), 가까이_하늘BR: +(skyC2[2] / Math.max(1, skyC2[0])).toFixed(3), 멀리_하늘BR: +(skyC6[2] / Math.max(1, skyC6[0])).toFixed(3) } : null };
        }
        setMode(0);
      }
      for (const m of Object.values(surfaces)) if (m) m.visible = false;
      surfaceOut.push({ label: `해 ${alt}° · 해 쪽`, gain: +gain.toFixed(4), imgs, stats: st });
    }
    // ── 해 곁 하늘 채도(§19): 하늘 백드롭만 그려 해와의 각 구간별 표시 채도((max−min)/max, sRGB)를 잰다. 옛 verify-sun-angle-sat 의 대체 ──
    {
      const SBINS: [number, number][] = [[3, 8], [8, 14], [14, 20], [20, 28], [28, 36], [36, 46]];
      const cfgs: { name: string; comp: number; shared: boolean; floor: number; tc?: number }[] = [
        { name: '끔(옛 곡선)', comp: 0, shared: false, floor: 0 },
        { name: '컴포저 톤+공유 노출', comp: 1, shared: true, floor: 0 },
        { name: '컴포저 톤+채도바닥.35', comp: 1, shared: true, floor: 0.35 },
        { name: '컴포저 톤+채도바닥.5', comp: 1, shared: true, floor: 0.5 },
        { name: '컴포저 톤+채도바닥.75', comp: 1, shared: true, floor: 0.75 },
        { name: '컴포저 톤+채도바닥1', comp: 1, shared: true, floor: 1 },
        { name: '톤 색도 보존 1', comp: 1, shared: true, floor: 0, tc: 1 },
        { name: '톤 색도 보존 .5', comp: 1, shared: true, floor: 0, tc: 0.5 },
        { name: '톤 색도 보존 .25', comp: 1, shared: true, floor: 0, tc: 0.25 },
      ];
      const sunSat: unknown[] = [];
      for (const alt of [35, 1]) {
        const bk = getTerrainAerialLut(renderer); bk.update(luts, alt, EYE, { wantSkyGain: true });
        const gain = bk.skyGain;
        const ar = 100 * Math.PI / 180, pr = alt * Math.PI / 180;
        cam.up.set(0, 1, 0); cam.lookAt(Math.sin(ar) * Math.cos(pr), Math.sin(pr), -Math.cos(ar) * Math.cos(pr)); cam.updateMatrixWorld(true);
        const rr = new THREE.Vector3(), uu = new THREE.Vector3(), ff = new THREE.Vector3();
        cam.matrixWorld.extractBasis(rr, uu, ff); ff.multiplyScalar(-1);
        const bu = bgMat.uniforms; bu.uSunAlt.value = alt; bu.uGain.value = gain; bu.uRight.value.copy(rr); bu.uUp.value.copy(uu); bu.uFwd.value.copy(ff);
        const tn = Math.tan(48 * Math.PI / 180); bu.uTan.value.set(tn, tn);   // 정사각 ±48° (화소 비율은 NDC 로 직접 계산)
        const sunW = new THREE.Vector3(Math.sin(100 * Math.PI / 180) * Math.cos(pr), Math.sin(pr), -Math.cos(100 * Math.PI / 180) * Math.cos(pr));
        for (const cf of cfgs) {
          bu.DISP_TONE_COMPOSER.value = cf.comp; bu.DISP_SHARED_GAIN.value = cf.shared ? sharedGainOf(alt) * (12.78 / gain) : 0; bu.DISP_CHROMA_FLOOR.value = cf.floor; bu.DISP_TONE_CHROMA.value = cf.tc ?? 0;
          bg.visible = true; renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam);
          const P = readPix();
          const sum = SBINS.map(() => 0), cnt = SBINS.map(() => 0);
          for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            const nx = ((x + 0.5) / W) * 2 - 1, ny = ((y + 0.5) / H) * 2 - 1;
            const d = ff.clone().addScaledVector(rr, nx * tn).addScaledVector(uu, ny * tn).normalize();
            if (d.y < Math.sin(2 * Math.PI / 180)) continue;   // 지평선 아래 · 바로 위는 제외
            const th = Math.acos(Math.max(-1, Math.min(1, d.dot(sunW)))) * 180 / Math.PI;
            const bi = SBINS.findIndex(([a, b]) => th >= a && th < b); if (bi < 0) continue;
            const o = (y * W + x) * 4, mx = Math.max(P[o], P[o + 1], P[o + 2]), mn = Math.min(P[o], P[o + 1], P[o + 2]);
            sum[bi] += mx > 0 ? (mx - mn) / mx : 0; cnt[bi]++;
          }
          sunSat.push({ 해: alt, 모드: cf.name, 채도: sum.map((s, i) => (cnt[i] > 30 ? +(s / cnt[i]).toFixed(3) : null)), 화소: cnt });
        }
      }
      // 박명 하늘 사진(§23): 해 고도별로 해 쪽 · 천정 쪽 두 시야를 앱 곡선(컴포저 톤 + 색도 보존 .5 / 끔)으로 저장
      const skyShots: { alt: number; view: string; cfg: string; url: string }[] = [];
      for (const alt of [35, 10, 5, 3, 1, -2, -5]) {
        const bk = getTerrainAerialLut(renderer); bk.update(luts, alt, EYE, { wantSkyGain: true });
        const gain = bk.skyGain;
        for (const [view, az, pitch] of [['해 쪽', 100, Math.max(alt, 8) + 6], ['천정 쪽', 280, 62]] as [string, number, number][]) {
          const ar = az * Math.PI / 180, pr = pitch * Math.PI / 180;
          cam.up.set(0, 1, 0); cam.lookAt(Math.sin(ar) * Math.cos(pr), Math.sin(pr), -Math.cos(ar) * Math.cos(pr)); cam.updateMatrixWorld(true);
          const rr = new THREE.Vector3(), uu = new THREE.Vector3(), ff = new THREE.Vector3();
          cam.matrixWorld.extractBasis(rr, uu, ff); ff.multiplyScalar(-1);
          const bu = bgMat.uniforms; bu.uSunAlt.value = alt; bu.uGain.value = gain; bu.uRight.value.copy(rr); bu.uUp.value.copy(uu); bu.uFwd.value.copy(ff);
          const tn = Math.tan(40 * Math.PI / 180); bu.uTan.value.set(tn * W / H, tn);
          for (const [cfg, comp, tc] of [['컴포저 톤', 1, 0], ['색도 보존 .5', 1, 0.5]] as [string, number, number][]) {
            bu.DISP_TONE_COMPOSER.value = comp; bu.DISP_SHARED_GAIN.value = sharedGainOf(alt) * (12.78 / gain); bu.DISP_CHROMA_FLOOR.value = 0; bu.DISP_TONE_CHROMA.value = tc;
            bg.visible = true; renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam);
            skyShots.push({ alt, view, cfg, url: grab() });
          }
        }
      }
      (window as unknown as Record<string, unknown>).__skyShots = skyShots;
      (window as unknown as Record<string, unknown>).__sunSat = sunSat;
      bg.visible = true;
    }
    (window as unknown as Record<string, unknown>).__surfaces = surfaceOut;
    bg.visible = false;
  }
  const gl = renderer.getContext();
  (window as unknown as Record<string, unknown>).__out = { glError: gl.getError(), errors, sunSat: (window as unknown as Record<string, unknown>).__sunSat, skyShots: (window as unknown as Record<string, unknown>).__skyShots, dbg, fracChk, gainChk, dispChk, compileCheck, skyCompare, ridge, surfaces: (window as unknown as Record<string, unknown>).__surfaces, scen: out };
  document.title = 'DONE::' + (errors.length ? 'ERR' : 'OK');
}
main().catch(e => { (window as unknown as Record<string, unknown>).__out = { fatal: String(e && (e as Error).stack || e), errors }; document.title = 'DONE::FATAL'; });
