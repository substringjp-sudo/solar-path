/**
 * 볼륨 하늘 측정 하네스(§127) — **앱의** volumetricScene.ts 를 그대로 묶어 브라우저에서 그립니다.
 * 대기 표는 한 번만 만들고(SwiftShader 60~70초), 장면은 `window.__job(job)` 으로 여러 개를 이어 그립니다.
 * 출력은 하늘 화면과 같은 길(renderToTexture → sRGB 부호화 복사, SceneComposer 와 같음): rgb = 표시 색, 알파 = 구름 불투명도.
 *
 * 묶기·돌리기: run.js 머리말.
 */
import { decodeGrayPng, type NightLights } from '../../../src/utils/buildings/cityLightMap';
import { DataTexture, Mesh, NearestFilter, OrthographicCamera, PerspectiveCamera, PlaneGeometry, RGBAFormat, Scene, ShaderMaterial, UnsignedByteType, Vector3, WebGLRenderer, type Texture } from 'three';
import { setExposureMeterGpu, isExposureMeterGpuActive } from '../../../src/engine/volumetric/exposureMeter';
import { autoExposure, createVolumetricScene, getIlluminanceTable, type VolumetricOptions, type VolumetricQuality, type VolumetricSceneInput } from '../../../src/engine/volumetric/volumetricScene';
import { sunPosition } from '../../../src/utils/astronomy/solarPosition';
import { volumetricStats } from '../../../src/utils/perf/volumetricGovernor';
import { applyNoiseSeed, checkGrainMaterial, grainBaseOptions, restoreGrainState, runGrain, type GrainJob } from '../grain/capture';

type Job = {
  input: Omit<VolumetricSceneInput, 'date'> & { date: string };
  frames?: number;
  /** true = 드래그 중 빠른 판(setSceneAsync S=128), false = 손 뗀 뒤 판(setSceneAsync S=256), 없으면 setScene */
  fast?: boolean;
  quality?: VolumetricQuality;
  res?: number;
  options?: Partial<VolumetricOptions>;
  /** 도시 불빛 0~1(앱 광공해 설정과 같은 값). 없으면 0. */
  cityLight?: number;
  /** 밤 불빛 지도(assets/nightlights) 쓰기. 없으면 끔. */
  cityMap?: boolean;
  /** 'rgb' 표시 색 · 'alpha' 구름 불투명도(회색) · 'both' 둘 다 · 'direct' 텍스처를 거치지 않고 화면에 바로(시제품과 같은 길)
   *  · 'cloud' 구름 패스 결과만(premultiplied HDR → 1−e^(−노출·L), 회색 바탕 합성) — 하늘 합성 없이 구름 빛 비교용. */
  out?: 'rgb' | 'alpha' | 'both' | 'direct' | 'cloud';
  /** 손으로 만든 지형 거리 판(§127 판정): 화면 아래 frac 만큼(물결 능선)을 km 거리의 지형으로 둡니다. */
  terrain?: { km: number; frac: number };
  /** 시정 판정용 무대: 평평한 땅 + 60·150·400·1000·3000 m 건물 줄 + 7·18 km 능선(알베도 · 해 비침 포함). 눈높이는 input.altitudeM(기본 2). */
  stage?: boolean;
  /**
   * 운량 → 면적 자(§127): 같은 장면을 여러 시선으로 그려, 지평선 위 화소 중 구름 불투명도 ≥ alphaMin 인 비율을 냅니다.
   * 주면 그림을 돌려주지 않고 views 마다 { area, sky } 만 돌려줍니다.
   */
  views?: { az: number; el: number }[];
  alphaMin?: number;
  /** 표시 곡선 바꾸기(postprocessing ToneMappingMode 번호) — 진단용 */
  tone?: number;
  /** §137 D1 진단: legacy 하늘빛·지면 반사 몫 배율(기본 1 = 손대지 않음). 잡마다 기본값으로 되돌립니다. */
  fill?: { skyLightScale?: number; groundBounceScale?: number };
  /** §138 노출 배율 — 장면 노출(input.exposure 또는 해 고도의 autoExposure)에 곱합니다. 후보 모두에 같은 값(RULER-physics3 §3). 기본 1. */
  exposureScale?: number;
  /** §140 조명 진단: legacy CloudsEffect 속성 덮어쓰기(powderScale 등). 잡마다 이전 잡의 덮어쓰기를 원래 값으로 되돌린 뒤 적용. */
  clouds?: Record<string, number>;
  /** §140 조명 진단: 시간 해상 셰이더 균일변수(varianceGamma·temporalAlpha 등) 덮어쓰기 — 잡마다 원래 값으로 되돌린 뒤 적용. */
  resolve?: Record<string, number>;
  /** §140 조명 진단: 구름 패스 재질 균일변수(minStepSize·maxIterationCount·shapeRepeat 배율 등) 덮어쓰기 — 숫자는 그대로, {scale} 는 벡터/숫자에 배율. 잡마다 되돌림. */
  material?: Record<string, number | { scale: number }>;
  /**
   * RULER-grain(§grain) 캡처 — **없으면 이 파일의 예전 길 그대로**(옛 잡 화소 동일, RULER-grain G0d). 있으면: 옵션 기본값 = 앱 기본값 전부 + 위 하네스 기본
   * (앞 잡 옵션이 새지 않음), 층 균일변수 덮어쓰기 금지, 잡음 씨앗(noiseSeed), frame0 리셋, 창 프레임마다 해석 전 구름 표본·표시 선형 값 읽기,
   * 기준 렌더(층화 화소 오프셋 평균)·비용 변형. 파일은 grain/run-grain.js 가 받습니다. 정의: grain/capture.ts.
   */
  grain?: GrainJob;
  name?: string;
};
const resolveDefaults: Record<string, number> = {};
const materialDefaults: Record<string, unknown> = {};
const cloudsDefaults: Record<string, unknown> = {};
const terrainTex = (km: number, frac: number) => {
  // SceneComposer TERRAIN_DIST_GLSL 의 부호화와 같음: t = log2(km/1e-3)/20 → 16비트(R 위·G 아래).
  const t = Math.min(0.9999, Math.max(0, Math.log2(Math.max(km, 1e-3) / 1e-3) / 20));
  const v = Math.floor(t * 65535 + 0.5), hi = Math.floor(v / 256), lo = v - hi * 256;
  const d = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const ridge = H * (frac + 0.06 * Math.sin((x / W) * Math.PI * 3));
    const i = (y * W + x) * 4, terr = y < ridge;   // 텍스처 v=0 이 화면 아래
    d[i] = terr ? hi : 255; d[i + 1] = terr ? lo : 255; d[i + 2] = 0; d[i + 3] = 255;
  }
  const tx = new DataTexture(d, W, H, RGBAFormat, UnsignedByteType);
  tx.minFilter = tx.magFilter = NearestFilter; tx.needsUpdate = true;
  return tx;
};

const stageTex = (cam: PerspectiveCamera, eyeM: number, sun: Vector3) => {
  const mk = () => new Uint8Array(W * H * 4), D = mk(), A = mk(), B = mk(), v = new Vector3(), e = eyeM / 1000;
  const f = new Vector3(0, 0, -1).applyQuaternion(cam.quaternion), az0 = Math.atan2(f.x, f.z);
  // [거리 km, 왼쪽°, 오른쪽°, 높이 km]
  const blds = [[0.06, -30, -23, 0.02], [0.15, -20, -14, 0.04], [0.4, -11, -7, 0.07], [1, -4, -1, 0.15], [3, 2, 4, 0.35], [0.1, 24, 31, 0.03], [0.6, 15, 19, 0.1]];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    v.set(((x + 0.5) / W) * 2 - 1, ((y + 0.5) / H) * 2 - 1, 0.5).unproject(cam).sub(cam.position).normalize();
    const h = Math.max(1e-4, Math.hypot(v.x, v.z)), s = v.y / h;
    let az = ((Math.atan2(v.x, v.z) - az0) * 180) / Math.PI; az -= 360 * Math.round(az / 360);
    let t = s < -1e-5 ? -e / s : 1e9, al = [0.16, 0.2, 0.1], n = 1, b = 0;
    if (t > 60) t = 1e9;
    for (const [d, l, rr, top] of blds) if (az < -l && az > -rr && d < t && s * d + e < top && s * d + e >= 0) { t = d; al = [0.45, 0.42, 0.38]; n = 0; b = 0.375; }
    for (const [d, a, k] of [[7, 0.35, 5], [18, 0.9, 3]]) { const top = a * (0.55 + 0.45 * Math.sin((az * k * Math.PI) / 180 + d)); if (d < t && s * d + e < top) { t = d; al = [0.08, 0.12, 0.05]; n = 0.7; b = 0; } }
    const i = (y * W + x) * 4, km = t < 1e8 ? t / h : 0;
    if (!km) { D[i] = D[i + 1] = D[i + 3] = 255; continue; }
    const q = Math.floor(Math.min(0.9999, Math.max(0, Math.log2(Math.max(km, 1e-3) / 1e-3) / 20)) * 65535 + 0.5);
    D[i] = q >> 8; D[i + 1] = q & 255; D[i + 2] = Math.round(b * 255); D[i + 3] = 255;
    const lit = n > 0 ? n * Math.max(0, sun.y) : Math.max(0, -(sun.x * v.x + sun.z * v.z) / h);
    for (let c = 0; c < 3; c++) A[i + c] = Math.round(Math.sqrt(al[c]) * 255);
    A[i + 3] = Math.round(lit * 255);
    B[i] = Math.round((n > 0 ? 1 : 0.6) / 1.25 * 255); B[i + 1] = b ? 128 : 0; B[i + 2] = 20;
  }
  return [D, A, B].map(d => { const tx = new DataTexture(d, W, H, RGBAFormat, UnsignedByteType); tx.minFilter = tx.magFilter = NearestFilter; tx.needsUpdate = true; return tx; });
};

const errors: string[] = [];
window.addEventListener('error', e => errors.push(String(e.message)));
// 폰 Chrome 진단: three.js 셰이더 컴파일 · 연결 오류는 console.error 로만 나오므로 따로 모음(?jobUrl= 화면에 표시).
const consoleErrors: string[] = [];
for (const k of ['error', 'warn'] as const) {
  const orig = console[k].bind(console);
  console[k] = (...a: unknown[]) => { consoleErrors.push(k + ': ' + a.map(x => String(x)).join(' ').slice(0, 1500)); orig(...a); };
}
const Q = new URLSearchParams(location.search);
if (Q.get('gpumeter') === '0') setExposureMeterGpu(false);   // CPU 읽기 경로(시험용 비교)
const W = Number(Q.get('w') ?? 390), H = Number(Q.get('h') ?? 584);
const canvas = document.createElement('canvas');
canvas.width = W; canvas.height = H;
document.body.style.margin = '0';
document.body.appendChild(canvas);
let contextLost = false;
canvas.addEventListener('webglcontextlost', e => {
  e.preventDefault();
  contextLost = true;
  errors.push('webglcontextlost');
  console.error('WebGL context lost');
});
const renderer = new WebGLRenderer({ canvas, antialias: false, depth: false, alpha: false, preserveDrawingBuffer: true });
renderer.setPixelRatio(1); renderer.setSize(W, H, false);

const blitScene = new Scene();
const blitCam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
const blitMat = new ShaderMaterial({
  uniforms: { uTex: { value: null }, uMode: { value: 0 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
  fragmentShader: 'precision highp float; uniform sampler2D uTex; uniform float uMode; varying vec2 vUv;'
    // 하늘 화면 합성기(SceneComposer)와 같게: 선형 rgb 를 sRGB 로 부호화(§127).
    + 'vec3 enc(vec3 c){ c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }'
    + 'void main(){ vec4 t = texture2D(uTex, vUv); gl_FragColor = uMode > 0.5 ? vec4(vec3(clamp(t.a, 0.0, 1.0)), 1.0) : vec4(enc(t.rgb), 1.0); }',
  depthTest: false, depthWrite: false,
});
const cloudMat = new ShaderMaterial({
  uniforms: { uTex: { value: null }, uExp: { value: 10 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
  fragmentShader: 'precision highp float; uniform sampler2D uTex; uniform float uExp; varying vec2 vUv;'
    + 'void main(){ vec4 t = texture2D(uTex, vUv); vec3 c = 1.0 - exp(-max(t.rgb, 0.0) * uExp * 0.1); c += vec3(0.18) * (1.0 - clamp(t.a, 0.0, 1.0)); gl_FragColor = vec4(pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0); }',
  depthTest: false, depthWrite: false,
});
const quad = new Mesh(new PlaneGeometry(2, 2), blitMat);
quad.frustumCulled = false;
blitScene.add(quad);
const show = (tex: Texture, mode: number) => {
  blitMat.uniforms.uTex.value = tex; blitMat.uniforms.uMode.value = mode;
  renderer.setRenderTarget(null); renderer.autoClear = true;
  renderer.render(blitScene, blitCam);
  return canvas.toDataURL('image/png');
};

(async () => {
  try {
    const t0 = performance.now();
    // 자체 Bruneton GPU 대기 표를 직접 생성합니다(?atmos=load 는 3파장 빠른 모드로 동작).
    const precomputed = undefined;
    // §128 분광 대기 표·유효 투과율(앱과 같이 기본 켬 — 미리 만든 표를 읽으면 꺼짐). ?spectral=0 으로 3파장, ?efft=0 으로 680·550·440nm 투과율.
    const vol = await createVolumetricScene(renderer, W, H, {
      genus: true, celestial: Q.get('celestial') === '1', precomputed, sunBake: Q.get('sunBake') === '1', distBake: Q.get('distBake') === '1', ...(Q.get('cloudSplit') ? { cloudSplit: Q.get('cloudSplit') === '1' } : null),
      spectral: Q.get('spectral') !== '0', effectiveTransmittance: Q.get('efft') !== '0', debugAtmosLut: (Q.get('atmosLut') as 'half' | 'nearest' | null) ?? undefined, debugSunMarch: (Number(Q.get('sunMarch') ?? 0) as 0 | 1 | 2 | 3 | 4),
    });
    (window as unknown as Record<string, unknown>).__spectral = vol.spectral;
    (window as unknown as Record<string, unknown>).__atmosMs = performance.now() - t0;
    (window as unknown as Record<string, unknown>).__vol = vol;
    (window as unknown as Record<string, unknown>).__illum = () => {
      const tb = getIlluminanceTable();
      return tb ? { altMin: tb.altMin, step: tb.step, sun: Array.from(tb.sun), sky: Array.from(tb.sky) } : null;
    };
    // 진단: 구름·그림자 패스 균일변수 중 NaN·무한대가 든 것의 이름.
    (window as unknown as Record<string, unknown>).__badUniforms = () => {
      const bad: string[] = [];
      const scan = (tag: string, u: Record<string, { value: unknown }>) => {
        for (const [k, { value: v }] of Object.entries(u)) {
          const nums: number[] = typeof v === 'number' ? [v]
            : v && typeof v === 'object' && 'toArray' in (v as object) ? ((v as { toArray(): number[] }).toArray())
            : v && typeof v === 'object' && 'elements' in (v as object) ? Array.from((v as { elements: number[] }).elements)
            : Array.isArray(v) ? (v as unknown[]).flatMap(x => (x && typeof x === 'object' && 'toArray' in (x as object) ? (x as { toArray(): number[] }).toArray() : typeof x === 'number' ? [x] : [])) : [];
          if (nums.some(n => !Number.isFinite(n))) bad.push(tag + '.' + k + '=' + JSON.stringify(nums.slice(0, 6)));
        }
      };
      const c = vol.debug.clouds as unknown as { cloudsPass: { currentMaterial: { uniforms: Record<string, { value: unknown }> } }; shadowPass: { currentMaterial: { uniforms: Record<string, { value: unknown }> } } };
      scan('clouds', c.cloudsPass.currentMaterial.uniforms);
      scan('shadow', c.shadowPass.currentMaterial.uniforms);
      return bad;
    };
    /** 잡이 안 준 옵션의 기본값(장면 생성 시와 같음). 새 옵션을 추가하면 여기에도 적습니다. */
    const JOB_BASE_OPTIONS: Partial<VolumetricOptions> = {
      cloudEngine: 'custom',
      genus: true, coverRemap: true, weatherLod: null, shadowMinSunDeg: 12, sunMarch: [6, 250, 1.6], accurateSunBelowDeg: null, maxRayKm: null,
      flow: false, flowDensity: true, flowUv: false, flowN: 64, flowSteps: 20, flowHours: 0.5, flowVrms: 2, flowPsiEvery: 2,
      flowQMode: 0, flowQN: 128, flowQH: 0.5, flowS90: 0, flowCamCell: true, physics: false, physicsIce: false, iceHalo: false, icePowderOff: false, debugLightFloors: null, diffuse: 0, skeleton: 0, skeletonTiltScale: 1, profileBase: null, macroGrad: false, billow: false, farSun: false, cloudAirShade: true, moonLight: true, legacySun: 'auto', legacySunLite: 'auto',
    };
    (window as unknown as Record<string, unknown>).__job = async (job: Job) => {
      // §grain 앞 grain 잡이 남긴 비용 변형·화소 오프셋만 되돌림(grain 잡이 없던 페이지에서는 아무것도 하지 않음).
      restoreGrainState(vol);
      const input = { ...job.input, date: new Date(job.input.date) } as VolumetricSceneInput;
      if (job.exposureScale != null && job.exposureScale !== 1) {
        const sunAltDeg = (sunPosition(input.date, input.lat, input.lon).altitude * 180) / Math.PI;
        input.exposure = (input.exposure ?? autoExposure(sunAltDeg)) * job.exposureScale;
      }
      // §130 잡마다 옵션을 기본값으로 되돌린 뒤 덮어씁니다 — 예전에는 options 없는 잡이 앞 잡의 옵션(flow 등)을 물려받았습니다.
      // reapply=false: 아래 setScene 이 장면을 걸므로 두 번 만들지 않습니다.
      vol.setOptions({ ...(job.grain ? grainBaseOptions(JOB_BASE_OPTIONS, Q.get('celestial') === '1') : JOB_BASE_OPTIONS), ...(job.options ?? {}) }, false);
      if (job.tone != null) vol.debug.toneMapping.mode = job.tone;
      // §137 잡마다 하늘빛·지면 반사 배율을 기본값 1 로 되돌린 뒤 덮어씁니다(앞 잡의 진단 값을 물려받지 않게).
      vol.debug.clouds.skyLightScale = job.fill?.skyLightScale ?? 1;
      vol.debug.clouds.groundBounceScale = job.fill?.groundBounceScale ?? 1;
      vol.setQuality(job.quality ?? 'low');
      // §140 품질 단계가 재질 균일변수(minStepSize·maxIterationCount…)를 덮어쓰므로 잡별 덮어쓰기는 setQuality **뒤**에 겁니다.
      {
        const ce = vol.debug.clouds as unknown as Record<string, unknown>;
        for (const [k, v] of Object.entries(cloudsDefaults)) { if (k.startsWith('clouds.')) (ce.clouds as Record<string, unknown>)[k.slice(7)] = v; else ce[k] = v; }
        for (const [k, v] of Object.entries(job.clouds ?? {})) {
          // 'clouds.이름' = CloudsEffect.clouds 의 재질 매개변수(multiScatteringOctaves 등, 셰이더 정의) — 잡마다 되돌림.
          const sub = k.startsWith('clouds.') ? (ce.clouds as Record<string, unknown>) : ce, kk = k.startsWith('clouds.') ? k.slice(7) : k;
          if (!(k in cloudsDefaults)) cloudsDefaults[k] = sub[kk];
          sub[kk] = v;
        }
        const ru = (vol.debug.clouds as unknown as { cloudsPass: { resolveMaterial: { uniforms: Record<string, { value: number }> } } }).cloudsPass.resolveMaterial.uniforms;
        for (const [k, v] of Object.entries(resolveDefaults)) if (ru[k]) ru[k].value = v;
        for (const [k, v] of Object.entries(job.resolve ?? {})) { if (!ru[k]) throw new Error('resolve uniform missing: ' + k); if (!(k in resolveDefaults)) resolveDefaults[k] = ru[k].value; ru[k].value = v; }
        if (job.grain) checkGrainMaterial(job.material);
        const mu = (vol.debug.clouds as unknown as { cloudsPass: { currentMaterial: { uniforms: Record<string, { value: unknown }>; needsUpdate: boolean } } }).cloudsPass.currentMaterial;
        const clone = (x: unknown) => (x && typeof x === 'object' && 'clone' in (x as object) ? (x as { clone(): unknown }).clone() : x);
        for (const [k, v] of Object.entries(materialDefaults)) if (mu.uniforms[k]) mu.uniforms[k].value = clone(v);
        for (const [k, v] of Object.entries(job.material ?? {})) {
          if (!mu.uniforms[k]) throw new Error('material uniform missing: ' + k);
          if (!(k in materialDefaults)) materialDefaults[k] = clone(mu.uniforms[k].value);
          const cur = mu.uniforms[k].value as { multiplyScalar?: (s: number) => unknown } | number;
          if (typeof v === 'number') mu.uniforms[k].value = v;
          else if (typeof cur === 'number') mu.uniforms[k].value = cur * v.scale;
          else if (cur && typeof cur.multiplyScalar === 'function') cur.multiplyScalar(v.scale);
          else throw new Error('material uniform not scalable: ' + k);
        }
      }
      // §grain 잡음 텍스처 씨앗(없으면 12345 = 앱; 지금 텍스처와 같으면 아무것도 안 함).
      applyNoiseSeed(vol, job.grain?.noiseSeed);
      vol.setResolutionScale(job.res ?? 0.5);
      vol.setCityLight(job.cityLight ?? 0);
      if (job.cityMap) {
        const w = window as unknown as { __nightLights?: NightLights };
        if (!w.__nightLights) w.__nightLights = decodeGrayPng(new Uint8Array(await (await fetch('assets/nightlights/lights_01deg.png')).arrayBuffer()));
        vol.setCityMap(w.__nightLights);
      } else vol.setCityMap(null);
      // fast: 앱의 시간 막대 드래그 중 빠른 판(S=128)과 같은 길 — 'async' 면 손을 뗀 뒤의 판(S=256)과 같은 비동기 길.
      if (job.fast === true) await vol.setSceneAsync(input, true);
      else if (job.fast === false) await vol.setSceneAsync(input, false);
      else vol.setScene(input);
      if (job.stage) {
        const sp = vol.lastScene() as { sunAltDeg?: number } | null, alt = ((sp?.sunAltDeg ?? 20) * Math.PI) / 180, az = ((input.sunAzDeg ?? 180) * Math.PI) / 180;
        const [d, l1, l2] = stageTex(vol.camera as PerspectiveCamera, Math.max(2, input.altitudeM ?? 2), new Vector3(Math.cos(az) * Math.cos(alt), Math.sin(alt), Math.sin(az) * Math.cos(alt)));
        vol.setTerrainDistance(d, l1, null, 0.03, l2);
      } else vol.setTerrainDistance(job.terrain ? terrainTex(job.terrain.km, job.terrain.frac) : null);
      vol.setToneChroma?.(job.toneChroma ?? 0);   // 채도 보존형 톤(display-path-design §20), 기본 0
      vol.setGroundBounceScale?.(job.groundBounceScale ?? 1);   // 구름 밑면 지표 반사 배율(평균 알베도/0.14), 기본 1
      if (job.grain) return runGrain({ renderer, vol, W, H, show }, job as never);
      const frames = job.frames ?? 48;
      if (job.views) {
        const gl = renderer.getContext(), px = new Uint8Array(W * H * 4), th = Math.round((job.alphaMin ?? 0.15) * 255);
        const cam = vol.camera as PerspectiveCamera, v = new Vector3();
        const res: { az: number; el: number; area: number; sky: number }[] = [];
        for (const vw of job.views) {
          vol.setView(vw.az, vw.el, input.fov);
          let tex: Texture | null = null;
          for (let i = 0; i < frames; i++) tex = vol.renderToTexture(1 / 60);
          show(tex as Texture, 1);
          gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
          let sky = 0, cl = 0;
          for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            // 화소 방향의 고도(장면 좌표 = 북·위·동, 위 = y) — 지평선 아래는 뺍니다.
            v.set(((x + 0.5) / W) * 2 - 1, ((y + 0.5) / H) * 2 - 1, 0.5).unproject(cam).sub(cam.position);
            if (v.y <= 0) continue;
            sky++; if (px[(y * W + x) * 4] >= th) cl++;
          }
          res.push({ az: vw.az, el: vw.el, area: sky ? cl / sky : 0, sky });
        }
        return { views: res, weatherMs: vol.weatherMs() };
      }
      const g = renderer.getContext();
      const px = new Uint8Array(4);
      let tex: Texture | null = null;
      if (job.out === 'direct') {
        for (let i = 0; i < frames; i++) vol.render(1 / 60);
        return { scene: vol.lastScene(), rgb: canvas.toDataURL('image/png') };
      }
      // 앞 잡의 GL 오류(예: Legacy CloudsResolveMaterial 컴파일 실패)가 다음 잡으로 누수되지 않게 큐를 비움.
      while (g.getError() !== 0) { /* drain prior GL errors */ }
      // 오프스크린 HalfFloat FBO(outTex)를 기본 캔버스 1×1 픽셀에 샘플링한 뒤 finish + readPixels 해야
      // ANGLE Metal 이 실제 오프스크린 GPU 렌더 완료까지 정확히 대기합니다(단순 null readPixels 는 미완료 조기 반환).
      const syncGpu = (outTex: Texture | null) => {
        if (outTex) {
          blitMat.uniforms.uTex.value = outTex;
          blitMat.uniforms.uMode.value = 0;
          renderer.setRenderTarget(null);
          renderer.setScissorTest(true);
          renderer.setScissor(0, 0, 1, 1);
          renderer.autoClear = false;
          renderer.render(blitScene, blitCam);
          renderer.setScissorTest(false);
        } else {
          renderer.setRenderTarget(null);
        }
        g.finish();
        g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, px);
      };
      // 0번 프레임(셰이더 컴파일 포함)과 1..N-1 프레임(순수 GPU 반복 렌더)을 분리 측정.
      const t0f = performance.now();
      tex = vol.renderToTexture(1 / 60);
      syncGpu(tex);
      const firstMs = performance.now() - t0f;
      // 뒤에서 링크하는 셰이더(해 쪽 굽기)가 끝나도록 한 번 양보 — 동기 루프에서는 링크 확인 타이머가 돌지 않음.
      await new Promise(r => setTimeout(r, 1500));
      const ts = performance.now();
      for (let i = 1; i < frames; i++) {
        tex = vol.renderToTexture(1 / 60);
        // 고해상도(780x1168 등)에서 연속 프레임이 단일 Metal 커맨드 버퍼에 몰려 GPU 워치독(webglcontextlost)에 걸리지 않도록 주기적 flush.
        if ((i & 3) === 0) g.flush();
      }
      if (frames > 1) syncGpu(tex);
      const warmMs = frames > 1 ? (performance.now() - ts) / (frames - 1) : firstMs;
      const ms = (firstMs + (frames > 1 ? warmMs * (frames - 1) : 0)) / frames;
      const out: Record<string, unknown> = { ms, firstMs, warmMs, scene: vol.lastScene(), weatherMs: vol.weatherMs(), flowInfo: vol.flowInfo(), waveInfo: vol.waveInfo(), farInfo: vol.farInfo(), airShade: vol.airShade(), city: vol.cityInfo(), physics: vol.physicsInfo(), glError: contextLost ? 0x9242 : g.getError(),
        bad: ((window as unknown as Record<string, unknown>).__badUniforms as () => string[])(),
        meter: { hdrLum: volumetricStats.hdrLum, meterGain: volumetricStats.meterGain } };
      // §139 진단: fetch 레인 균일변수(구름·그림자 패스)
      {
        const c = vol.debug.clouds as unknown as { cloudsPass: { currentMaterial: { uniforms: Record<string, { value: unknown }> } }; shadowPass: { currentMaterial: { uniforms: Record<string, { value: unknown }> } } };
        const dump = (u: Record<string, { value: unknown }>) => Object.fromEntries(['genusUvOn', 'genusTileM', 'genusTiltU', 'genusTiltV', 'genusDriftU', 'genusDriftV', 'genusSkel', 'genusMode', 'genusMacroTexOn', 'genusMacroMix', 'genusMacroExtentKm', 'genusMacroDriftU'].map(k => {
          const v = u[k]?.value as { toArray?: () => number[] } | number | undefined;
          return [k, v == null ? null : typeof v === 'number' ? v : (v.toArray ? v.toArray() : v)];
        }));
        out.uvLane = { clouds: dump(c.cloudsPass.currentMaterial.uniforms), shadow: dump(c.shadowPass.currentMaterial.uniforms) };
      }
      const o = job.out ?? 'rgb';
      if (o === 'cloud') {
        cloudMat.uniforms.uTex.value = (vol.debug as unknown as { cloudPass: { texture: Texture } }).cloudPass.texture;
        cloudMat.uniforms.uExp.value = vol.lastScene()?.exposure ?? 10;
        quad.material = cloudMat;
        renderer.setRenderTarget(null); renderer.autoClear = true;
        renderer.render(blitScene, blitCam);
        quad.material = blitMat;
        out.rgb = canvas.toDataURL('image/png');
      }
      if (o === 'rgb' || o === 'both') out.rgb = show(tex as Texture, 0);
      if (o === 'alpha' || o === 'both') out.alpha = show(tex as Texture, 1);
      return out;
    };
  } catch (e) { errors.push('예외: ' + ((e as Error)?.stack ?? e)); }
  (window as unknown as Record<string, unknown>).__errors = errors;
  (window as unknown as Record<string, unknown>).__gpuMeter = isExposureMeterGpuActive();
  document.title = 'READY::' + (errors.length ? 'ERR' : 'OK');
  // 폰 Chrome 진단(2026-11-30): ?jobUrl=jobs.json 이면 첫 잡을 그려 화면에 보이고 GL 정보를 아래에 적음.
  //   같은 Adreno GPU 에서 expo-gl · Hermes 만 뺀 경로 — 폰 앱과 맥북 하네스 사이의 차이를 반으로 가름(serve-phone.js).
  const jobUrl = Q.get('jobUrl');
  if (jobUrl) {
    const note = document.createElement('pre');
    note.style.cssText = 'white-space:pre-wrap;font:11px monospace;color:#ddd;background:#000;margin:0;padding:4px';
    document.body.appendChild(note);
    try {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const ext = gl.getSupportedExtensions() ?? [];
      const hp = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
      note.textContent = [
        'renderer: ' + (dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)),
        'version: ' + gl.getParameter(gl.VERSION) + ' / ' + gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
        'highp: ' + (hp ? `${hp.rangeMax}/${hp.precision}` : '?') + ' · frag uniforms ' + gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS),
        'float_linear ' + ext.includes('OES_texture_float_linear') + ' · float_blend ' + ext.includes('EXT_float_blend') + ' · color_buffer_float ' + ext.includes('EXT_color_buffer_float'),
        'errors: ' + (errors.join(' | ') || '없음'),
        '그리는 중…',
      ].join('\n');
      const jobs = await (await fetch(jobUrl)).json();
      const jobList = Array.isArray(jobs) ? jobs : [jobs];
      const benchParam = Q.get('bench');
      const curIdx = Number(Q.get('jobIndex') ?? 0);
      const job = jobList[curIdx];
      // 폰에서 URL 을 직접 고치지 않고 탭으로 비교 잡을 넘길 수 있는 상단 막대.
      const nav = document.createElement('div');
      nav.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;padding:6px 4px;background:#111';
      {
        const ba = document.createElement('a');
        const bu = new URL(location.href);
        bu.searchParams.set('bench', '26,27,28,29');
        ba.href = bu.toString();
        ba.textContent = '★연속벤치(26→29)';
        ba.style.cssText = `padding:5px 8px;border-radius:6px;font:12px monospace;text-decoration:none;${benchParam ? 'background:#16a34a;color:#fff;font-weight:700' : 'background:#14532d;color:#bbf7d0'}`;
        nav.appendChild(ba);
      }
      jobList.forEach((it, idx) => {
        if (!it || (!/^legacySun/.test(it.name) && idx !== curIdx)) return;
        const a = document.createElement('a');
        const u = new URL(location.href);
        u.searchParams.delete('bench');
        u.searchParams.set('jobIndex', String(idx));
        a.href = u.toString();
        a.textContent = `${idx}:${it.name}`;
        a.style.cssText = `padding:5px 8px;border-radius:6px;font:12px monospace;text-decoration:none;${!benchParam && idx === curIdx ? 'background:#2563eb;color:#fff;font-weight:700' : 'background:#222;color:#ccc'}`;
        nav.appendChild(a);
      });
      if (nav.childElementCount > 1) document.body.insertBefore(nav, note);
      const runJob = (window as unknown as { __job: (j: Job) => Promise<{ rgb?: string; ms?: number; firstMs?: number; warmMs?: number }> }).__job;
      let r: { rgb?: string; ms?: number; firstMs?: number; warmMs?: number } = {};
      if (benchParam) {
        const idxs = benchParam.split(',').map(Number).filter(i => jobList[i]);
        const lines: string[] = ['=== 연속 벤치 (컴파일 제외 순수 GPU steady ms/f) ==='];
        for (const i of idxs) {
          const bj = jobList[i];
          note.textContent = lines.join('\n') + `\n실행 중: ${i}:${bj.name}…`;
          const br = await runJob(bj);
          r = br;
          lines.push(`${i}:${bj.name.padEnd(16)} | frame0=${(br.firstMs ?? 0).toFixed(0).padStart(5)}ms | steady=${(br.warmMs ?? 0).toFixed(1).padStart(6)}ms/f`);
        }
        note.textContent = lines.join('\n') + `\nerrors: ${errors.length}`;
      } else {
        const t1 = performance.now();
        r = await runJob(job);
        const frameMsText = typeof r?.warmMs === 'number'
          ? ` · steady ${r.warmMs.toFixed(1)}ms/f (frame0 ${(r.firstMs ?? 0).toFixed(0)}ms, ${job.frames ?? 48}f)`
          : '';
        note.textContent = note.textContent.replace('그리는 중…', `${job.name} ${((performance.now() - t1) / 1000).toFixed(1)}s${frameMsText} · errors ${errors.length}`);
      }
      const progs = ((renderer.info as unknown as { programs?: { name?: string; diagnostics?: { runnable: boolean; programLog: string; vertexShader: { log: string }; fragmentShader: { log: string } } }[] }).programs ?? []);
      const bad = progs.filter(p => p.diagnostics && !p.diagnostics.runnable);
      note.textContent += `\nprograms ${progs.length} · 실패 ${bad.length}`;
      for (const p of bad) note.textContent += `\n[실패] ${p.name ?? '?'}\n  link: ${p.diagnostics!.programLog}\n  frag: ${p.diagnostics!.fragmentShader.log.slice(0, 800)}`;
      // 구름 패스 균일변수가 실제로 셰이더에 들어갔는지(폰 조각 균일변수 한도 256): 위치 · 읽어 온 값 · 활성 균일변수 vec4 합.
      try {
        const mat = ((window as unknown as { __vol: unknown }).__vol as unknown as { debug: { clouds: { cloudsPass: { currentMaterial: object } } } }).debug.clouds.cloudsPass.currentMaterial;
        const prog = (renderer.properties.get(mat) as { currentProgram?: { program: WebGLProgram } }).currentProgram?.program;
        if (prog) {
          const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS) as number;
          const SZ: Record<number, number> = { [gl.FLOAT]: 1, [gl.FLOAT_VEC2]: 1, [gl.FLOAT_VEC3]: 1, [gl.FLOAT_VEC4]: 1, [gl.INT]: 1, [gl.BOOL]: 1, [gl.FLOAT_MAT3]: 3, [gl.FLOAT_MAT4]: 4 };
          let vec4 = 0, samplers = 0;
          for (let i = 0; i < n; i++) { const u = gl.getActiveUniform(prog, i)!; if (/SAMPLER/.test(String(u.type)) || u.type >= 0x8B5D && u.type <= 0x8DD8 && !(u.type in SZ)) samplers += u.size; else vec4 += (SZ[u.type] ?? 1) * u.size; }
          note.textContent += `\n구름 패스 균일변수 ${n}개 · 약 vec4 ${vec4} · 샘플러 ${samplers}`;
          const sm: string[] = [];
          for (let i = 0; i < n; i++) { const u = gl.getActiveUniform(prog, i)!; if (!(u.type in SZ) && u.type !== gl.FLOAT_MAT2 && u.type !== gl.INT_VEC2 && u.type !== gl.INT_VEC3 && u.type !== gl.INT_VEC4 && u.type !== gl.UNSIGNED_INT) sm.push(u.name); }
          note.textContent += `\n  샘플러: ${sm.sort().join(',')}`;
          const fnv = (t: string) => { let h = 2166136261; for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h.toString(16); };
          for (const sh of gl.getAttachedShaders(prog) ?? []) { const src = gl.getShaderSource(sh) ?? ''; if (gl.getShaderParameter(sh, gl.SHADER_TYPE) === gl.FRAGMENT_SHADER) (window as unknown as { __fragSrc: string }).__fragSrc = src; note.textContent += `\n  셰이더 ${gl.getShaderParameter(sh, gl.SHADER_TYPE) === gl.FRAGMENT_SHADER ? '조각' : '정점'} 길이 ${src.length} 해시 ${fnv(src)}${gl.getShaderParameter(sh, gl.SHADER_TYPE) === gl.FRAGMENT_SHADER ? ` · legacySunLite:${src.includes('vec4 gSunDl') ? 'ON' : 'OFF'}` : ''}`; }
          gl.useProgram(prog);
          for (const name of ['genusDebugView', 'genusOn', 'genusSkyPhys', 'genusDeckOn', 'genusBeamTransmittance', 'genusThru', 'genusSunTopN', 'genusSunMaxM', 'maxIterationCountToSun', 'minSecondaryStepSize', 'secondaryStepScale', 'minLayerHeights', 'maxLayerHeights', 'densityScales', 'bottomRadius', 'maxHeight', 'farOn', 'genusPlanar', 'genusTileM', 'scatteringCoefficient', 'absorptionCoefficient']) {
            const loc = gl.getUniformLocation(prog, name);
            const v = loc ? gl.getUniform(prog, loc) : null;
            note.textContent += `\n  ${name}: ${loc ? JSON.stringify(v && (v as ArrayLike<number>).length ? Array.from(v as ArrayLike<number>).map(x => +(+x).toFixed(3)) : v) : '위치 없음'}`;
          }
        } else note.textContent += '\n구름 패스 프로그램 못 찾음';
        // 시간 업스케일 resolve 패스: frame · jitterOffset 이 실제로 바뀌는지(폰에서 4×4 칸 중 한 자리만 갱신되는 것, 2026-11-30).
        const rmat = ((window as unknown as { __vol: { debug: { clouds: { cloudsPass: { resolveMaterial: object } } } } }).__vol).debug.clouds.cloudsPass.resolveMaterial;
        const rprog = (renderer.properties.get(rmat) as { currentProgram?: { program: WebGLProgram } }).currentProgram?.program;
        if (rprog) {
          gl.useProgram(rprog);
          for (const name of ['frame', 'jitterOffset', 'varianceGamma', 'cloudAccum', 'texelSize']) {
            const loc = gl.getUniformLocation(rprog, name);
            const v = loc ? gl.getUniform(rprog, loc) : null;
            note.textContent += `\n  resolve.${name}: ${loc ? JSON.stringify(v && (v as ArrayLike<number>).length ? Array.from(v as ArrayLike<number>).map(x => +(+x).toFixed(4)) : v) : '위치 없음'}`;
          }
          const ru = (rmat as { uniforms: Record<string, { value: unknown }> }).uniforms;
          note.textContent += `\n  resolve.frame(JS): ${JSON.stringify(ru.frame?.value)}`;
        } else note.textContent += '\nresolve 프로그램 못 찾음';
      } catch (e) { note.textContent += '\n균일변수 검사 예외: ' + e; }
      note.textContent += '\nconsole(' + consoleErrors.length + '):\n' + consoleErrors.slice(0, 8).join('\n---\n');
      if (r?.rgb) { const img = document.createElement('img'); img.src = r.rgb; img.style.cssText = 'width:100%;display:block'; document.body.insertBefore(img, note); canvas.style.display = 'none'; }
    } catch (e) { note.textContent += '\n예외: ' + ((e as Error)?.stack ?? e); }
  }
})();
