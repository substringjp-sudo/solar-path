/**
 * customCloudSunBake.ts — 해 쪽 **먼** 광학두께 미리 굽기 (2026-12-23, 옛 takram 시절 sunBake 를 자체 행진기에 다시 만든 것).
 *
 * 해 쪽 걸음은 세계 좌표 · 해 방향만의 함수라 카메라가 어디를 보든 같은데, 화소 · 표본마다 매 프레임 다시 걸었음(정오 구름 패스의 1/3 이상).
 * 굽는 것: 관측점 둘레 접평면 ±SUN_BAKE_HALF_M 의 (x, y, 층 안 높이) 격자에서 해 쪽 광학두께 중 **첫 K 걸음을 뺀 나머지**(먼 걸음 + 상층 투영 그늘).
 *   RGBA16F 2D 아틀라스(채널 = 레인 0..3, 칸 = 높이 조각). 가로 좌표는 √ 간격이라 가까운 곳일수록 촘촘함.
 * 읽는 것: 행진 표본마다 첫 K 걸음만 정확히(자기 그늘의 세부) + 굽은 값 읽기 2번. 범위 밖 · 굽기 전에는 예전처럼 전부 걸음.
 * 굽는 법: 행진 셰이더의 같은 GLSL 조각(evalSunDensity · marchSunOpticalDepth)을 `SUN_BAKE_PASS` 로 컴파일 — 밀도 식이 한 벌이라 어긋나지 않음.
 *
 * 컴파일: 비동기 컴파일이 되는 곳(웹)은 첫 화면 뒤 처음 필요할 때 뒤에서 링크(Windows FXC 시작 시간을 늘리지 않음), 그동안 정확 행진.
 * 네이티브는 시작 분할 컴파일 목록에 넣음.
 *
 * 다시 굽기: 층 · 운종 · 원점이 바뀌거나 새 장면이면 처음부터(값이 잠깐 안정된 뒤, 프레임당 한 조각 · 그동안은 정확 행진).
 * 해 · 바람 이동만 바뀌면 프레임당 조각의 1/SUN_BAKE_STRIPS 씩 뒤 버퍼에 굽고 바꿔 끼움.
 * 해가 빠르게 움직이는 동안(시간 재생 · 스크럽)은 굽지도 읽지도 않음 — 굽은 값이 뒤처지고 굽기 비용(프레임당 약 9 ms)이 아낀 것보다 컸음.
 */
import {
  Camera,
  GLSL3,
  HalfFloatType,
  LinearFilter,
  Mesh,
  NoColorSpace,
  PlaneGeometry,
  RawShaderMaterial,
  RGBAFormat,
  Scene,
  Texture,
  Vector3,
  Vector4,
  WebGLRenderer,
  WebGLRenderTarget,
  type IUniform,
} from 'three';
import { FULLSCREEN_VERT } from './customCloudPassGlsl';
import { compileSingleMaterialAsync, isMaterialCompiled, isMaterialCompiling } from '../../utils/perf/staggeredShaderCompiler';
import { getDefaultEngineProfile } from './engineProfile';
import { RAYMARCH_PART_1 } from './customCloudRaymarch1';
import { RAYMARCH_PART_2 } from './customCloudRaymarch2';
import { RAYMARCH_PART_3 } from './customCloudRaymarch3';

export const SUN_BAKE_HALF_M = 48000;
export const SUN_BAKE_N = 384;
export const SUN_BAKE_SLICES = 12;
export const SUN_BAKE_TILES_X = 4;
/** 표본마다 정확히 걷는 가까운 걸음 수 · 걸음 배치의 전체 걸음 수.
 *  2026-12-23 하네스(걸음 24 기준): 8걸음 배치는 굽기 없는 4걸음 판보다 기준에 가깝고, 높이 12조각이 8조각보다 차이를 절반으로 줄임. */
export const SUN_BAKE_NEAR = 1;
export const SUN_BAKE_STEPS = 8;
/** 한 조각을 나눠 굽는 띠 수(N 의 약수). 느린 갱신은 프레임당 띠 하나, 처음부터 구울 때는 프레임당 조각 하나. */
export const SUN_BAKE_STRIPS = 4;
/** 해 · 바람 이동만 바뀐 경우 다시 굽기 주기 하한. */
const REBAKE_MIN_MS = 350;
/** 층 · 날씨가 바뀐 뒤 이만큼 그대로면 굽기 시작(계속 바뀌는 동안 헛굽지 않음). */
const STRUCT_SETTLE_MS = 200;
/** 해가 FAST_WINDOW_MS 안에 0.5° 넘게 움직이면 빠른 변화(평소 0.004°/초, 시간 재생은 수 °/초). */
const FAST_WINDOW_MS = 250;
const FAST_COS = Math.cos(0.5 * Math.PI / 180);
/** 쓰고 있는 굽기가 이보다 오래된 해 방향이면 버림. */
const STALE_COS = Math.cos(1.0 * Math.PI / 180);

const before = (src: string, marker: string): number => {
  const i = src.indexOf(marker);
  if (i < 0) throw new Error('sunBake: GLSL marker missing — ' + marker);
  return i;
};

const BAKE_MAIN = /* glsl */ `
uniform vec4 uSunBakeTile; // (높이 조각 번호, 칸 원점 x px, 칸 원점 y px, 0)

void main() {
  float H = uSunBake.y;
  vec2 s = (gl_FragCoord.xy - uSunBakeTile.yz) / uSunBake.z * 2.0 - 1.0;
  vec2 xy = sign(s) * s * s * H; // √ 간격: 가까운 곳 촘촘
  float hf = uSunBakeTile.x / max(uSunBakeV.x - 1.0, 1.0);
  float maxAlt = -1e9;
  for (int k = 0; k < 4; k++) {
    float ds = k == 0 ? uDensityScales.x : k == 1 ? uDensityScales.y : k == 2 ? uDensityScales.z : uDensityScales.w;
    float lo = k == 0 ? uMinHeightsM.x : k == 1 ? uMinHeightsM.y : k == 2 ? uMinHeightsM.z : uMinHeightsM.w;
    float hi = k == 0 ? uMaxHeightsM.x : k == 1 ? uMaxHeightsM.y : k == 2 ? uMaxHeightsM.z : uMaxHeightsM.w;
    if (ds > 1e-6 && hi > lo) maxAlt = max(maxAlt, hi);
  }
  if (uOrographicP.x > 0.001) maxAlt = max(maxAlt, max(uOrographicP.y, 120.0));
  float muSun = dot(normalize(uCamPosEcef), uSunDir);
  vec3 up = normalize(uOriginM);
  float r0 = length(uOriginM);
  vec4 tau = vec4(0.0);
  for (int k = 0; k < 4; k++) {
    float ds = k == 0 ? uDensityScales.x : k == 1 ? uDensityScales.y : k == 2 ? uDensityScales.z : uDensityScales.w;
    float lo = k == 0 ? uMinHeightsM.x : k == 1 ? uMinHeightsM.y : k == 2 ? uMinHeightsM.z : uMinHeightsM.w;
    float hi = k == 0 ? uMaxHeightsM.x : k == 1 ? uMaxHeightsM.y : k == 2 ? uMaxHeightsM.z : uMaxHeightsM.w;
    if (ds <= 1e-6 || hi <= lo) continue;
    float R = uEarthRadiusM + mix(lo, hi, hf);
    float z = sqrt(max(R * R - dot(xy, xy), 0.0)) - r0;
    vec3 p = uOriginM + uEast * xy.x + uNorth * xy.y + up * z;
    mediump float hasUpper;
    float t = marchSunOpticalDepth(p, length(p) - uEarthRadiusM, maxAlt, muSun, 0.5, 4, hasUpper);
    tau[k] = volBadF(t) ? 0.0 : t;
  }
  fragColor = tau;
}
`;

export const CLOUD_SUN_BAKE_FRAG =
  RAYMARCH_PART_1.slice(0, before(RAYMARCH_PART_1, '// 4층 통합 밀도 평가')) +
  RAYMARCH_PART_2.slice(before(RAYMARCH_PART_2, '// 태양 행진 전용 밀도 평가')) +
  RAYMARCH_PART_3.slice(0, before(RAYMARCH_PART_3, 'void main() {')) +
  BAKE_MAIN;

/** 행진 셰이더가 읽는 균일변수(행진 재질에 그대로 펼쳐 넣음). */
export function createSunBakeUniforms(fallback: Texture): Record<string, IUniform> {
  return {
    tSunBake: { value: fallback },
    uSunBake: { value: new Vector4(0, SUN_BAKE_HALF_M, SUN_BAKE_N, SUN_BAKE_TILES_X) },
    uSunBakeV: { value: new Vector4(SUN_BAKE_SLICES, SUN_BAKE_NEAR, SUN_BAKE_STEPS, 0) },
    uSunBakeTile: { value: new Vector4() },
  };
}

// 다시 굽기 판단에 쓰는 균일변수 — 처음부터(구조) / 뒤 버퍼로 천천히(움직임).
const STRUCT_KEYS = [
  'uMinHeightsM', 'uMaxHeightsM', 'uDensityScales', 'uExtUnit', 'uDensPow', 'uIceFrac', 'uWisp',
  'uProfExpTerms', 'uProfExponents', 'uProfLinearTerms', 'uProfConstTerms',
  'uThin', 'uTauVar', 'uCellAmp', 'uCellLamKm', 'uCellDir', 'uTurbulence', 'uCycleAmp', 'uLsAmt', 'uAnvilLanes', 'uCarve', 'uErode',
  'uGenusOn', 'uGenusMode', 'uGenusBase', 'uGenusTop', 'uGenusEdge', 'uGenusFloor',
  'uMacroOn', 'uMacroBandIdx', 'uMacroExtentM', 'uTileM', 'uSheetOn', 'uWaveOn', 'uWaveBox', 'uWaveP',
  'uGrowthOn', 'uGrowthExtentM', 'uGrowthStrength', 'uOrographicP', 'tWeather', 'tWave', 'tMacroLut',
] as const;
// [이름, 배율] — 값 × 배율을 반올림한 것이 바뀌면 다시 구움.
const MOTION_KEYS: readonly [string, number][] = [
  ['uSunDir', 573],        // 약 0.1°
  ['uDriftU', 500], ['uDriftV', 500], ['uLife', 500], ['uLifeW', 50], ['uCycle', 100], ['uConvectionPhase', 50],   // 날씨 타일 UV(24 km × 0.002 ≈ 50 m)
  ['uDriftKmU', 20], ['uDriftKmV', 20], ['uWaveDriftM', 0.02],
  ['uMacroDriftU', 10], ['uMacroDriftV', 10], ['uMacroMix', 50],
];

export interface CloudSunBake {
  /** 시작 분할 컴파일에 넣을 대상(비동기 컴파일 환경 · 굽기를 안 쓰는 기기는 null). */
  getCompileTarget(): { label: string; scene: Scene; camera: Camera; material: RawShaderMaterial } | null;
  /** 새 장면 — 다음 프레임부터 처음부터 다시 굽고, 다 구울 때까지는 정확 행진. */
  invalidate(): void;
  /** 행진 균일변수를 이번 프레임 값으로 채운 뒤, 행진 패스 전에 부릅니다. autoClear 는 호출 측이 끔. */
  /** `distVersion`: 분포 지도를 다 구운 횟수(0 = 아직 없음 — 새로 굽지 않고 기다림). 지도를 안 쓰는 기기는 넘기지 않음. */
  update(renderer: WebGLRenderer, enabled: boolean, distVersion?: number): void;
  dispose(): void;
}

/** `allowed`: 이 기기에서 굽기를 쓸 수 있는가 — 아니면 시작 분할 컴파일에도 넣지 않음. `distMap`: 구름 분포를 분포 지도(customCloudDistBake)에서 읽음. */
export function createCloudSunBake(uniforms: Record<string, IUniform>, camera: Camera, allowed: boolean, distMap: boolean): CloudSunBake {
  const material = new RawShaderMaterial({
    glslVersion: GLSL3,
    defines: distMap ? { SUN_BAKE_PASS: 1, DIST_BAKE: 1 } : { SUN_BAKE_PASS: 1 },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: CLOUD_SUN_BAKE_FRAG,
    depthTest: false,
    depthWrite: false,
    uniforms,   // 행진 재질과 같은 객체 — 값이 늘 같음
  });
  const quad = new PlaneGeometry(2, 2);
  const scene = new Scene();
  scene.add(new Mesh(quad, material));
  const fallback = uniforms.tSunBake.value as Texture;
  const rows = Math.ceil(SUN_BAKE_SLICES / SUN_BAKE_TILES_X);
  let rts: [WebGLRenderTarget, WebGLRenderTarget] | null = null;
  let front = 0;
  let ready = false;
  let unit = -1;            // 다음에 구울 띠(조각 × SUN_BAKE_STRIPS), -1 = 굽는 중 아님
  let structSig = '';
  let motionSig = '';
  let lastStart = 0;
  let structAt = 0;
  let fast = false;
  let refAt = 0;
  let mapVersion = 0;
  const refSun = new Vector3(), bakeSun = new Vector3(), frontSun = new Vector3();

  const lazy = getDefaultEngineProfile().capabilities.useAsyncCompile;
  /** 비동기 컴파일 환경: 링크가 끝나기 전에는 false(처음 부를 때 링크를 겁니다). */
  const programReady = (renderer: WebGLRenderer, rt: WebGLRenderTarget): boolean => {
    if (!lazy) return true;
    if (isMaterialCompiling(renderer, material)) return false;
    if (isMaterialCompiled(renderer, material)) return true;
    compileSingleMaterialAsync(renderer, scene, camera, scene, material, rt, 'vol:customCloudSunBake');
    return false;
  };

  const makeRT = () => {
    const rt = new WebGLRenderTarget(SUN_BAKE_N * SUN_BAKE_TILES_X, SUN_BAKE_N * rows, {
      format: RGBAFormat, type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false, stencilBuffer: false,
    });
    rt.texture.generateMipmaps = false;
    rt.texture.colorSpace = NoColorSpace;
    rt.scissorTest = true;
    return rt;
  };

  const text = (v: unknown, scale: number): string => {
    if (typeof v === 'number') return String(Math.round(v * scale));
    const o = v as { uuid?: string; version?: number; toArray?: () => number[] } | null;
    if (!o) return '-';
    if (o.uuid) return o.uuid + ':' + (o.version ?? 0);
    return o.toArray ? o.toArray().map(n => Math.round(n * scale)).join(',') : '-';
  };
  const signature = () => {
    const origin = uniforms.uOriginM.value as Vector3;
    let s = text(origin, 0.01);
    for (const k of STRUCT_KEYS) s += '|' + text(uniforms[k].value, 1000);
    let m = '';
    for (const [k, scale] of MOTION_KEYS) m += '|' + text(uniforms[k].value, scale);
    return { s, m: m + '|' + text(uniforms.tMacro.value, 1) };
  };

  return {
    getCompileTarget() {
      return lazy || !allowed ? null : { label: 'vol:customCloudSunBake', scene, camera, material };
    },

    invalidate() {
      ready = false;
      unit = -1;
      structSig = '';
      refAt = 0;
    },

    update(renderer, enabled, distVersion = 1) {
      const flag = uniforms.uSunBake.value as Vector4;
      const sun = uniforms.uSunDir.value as Vector3;
      const sunUp = sun.dot(uniforms.uCamPosEcef.value as Vector3) >
        -0.1 * (uniforms.uCamPosEcef.value as Vector3).length();
      const now = Date.now();
      if (!refAt) {
        fast = false; refSun.copy(sun); refAt = now;
      } else if (sun.dot(refSun) < FAST_COS) {
        fast = true; refSun.copy(sun); refAt = now;
      } else if (now - refAt >= FAST_WINDOW_MS) {
        fast = false; refSun.copy(sun); refAt = now;
      }
      if (!enabled || !sunUp || fast) {
        flag.x = 0;
        uniforms.tSunBake.value = fallback;
        ready = false; unit = -1; structSig = '';
        return;
      }
      if (ready && sun.dot(frontSun) < STALE_COS) { ready = false; unit = -1; }
      const sig = signature();
      if (distVersion > 0) mapVersion = distVersion;
      sig.m += '|' + mapVersion;
      if (sig.s !== structSig) {
        // 층 · 날씨 자체가 바뀜 — 옛 값을 쓰지 않음.
        structAt = structSig ? now : now - STRUCT_SETTLE_MS;
        structSig = sig.s;
        ready = false;
        unit = -1;
      }
      if (unit < 0 && distVersion > 0 && (ready ? sig.m !== motionSig && now - lastStart >= REBAKE_MIN_MS : now - structAt >= STRUCT_SETTLE_MS)) {
        motionSig = sig.m;
        unit = 0;
      }
      if (unit >= 0 && !rts) rts = [makeRT(), makeRT()];
      if (unit >= 0 && rts && programReady(renderer, rts[0])) {
        if (unit === 0) { lastStart = now; bakeSun.copy(sun); }
        const rt = rts[ready ? 1 - front : front];
        const tile = uniforms.uSunBakeTile.value as Vector4;
        const prev = renderer.getRenderTarget();
        const strip = SUN_BAKE_N / SUN_BAKE_STRIPS;
        const total = SUN_BAKE_SLICES * SUN_BAKE_STRIPS;
        const count = ready ? 1 : SUN_BAKE_STRIPS;
        for (let i = 0; i < count && unit < total; i++, unit++) {
          const slice = Math.floor(unit / SUN_BAKE_STRIPS);
          const x = (slice % SUN_BAKE_TILES_X) * SUN_BAKE_N;
          const y = Math.floor(slice / SUN_BAKE_TILES_X) * SUN_BAKE_N;
          tile.set(slice, x, y, 0);
          rt.viewport.set(x, y, SUN_BAKE_N, SUN_BAKE_N);
          rt.scissor.set(x, y + (unit % SUN_BAKE_STRIPS) * strip, SUN_BAKE_N, strip);
          renderer.setRenderTarget(rt);
          renderer.render(scene, camera);
        }
        renderer.setRenderTarget(prev);
        if (unit >= total) {
          if (ready) front = 1 - front;
          ready = true;
          unit = -1;
          frontSun.copy(bakeSun);
        }
      }
      uniforms.tSunBake.value = ready && rts ? rts[front].texture : fallback;
      flag.x = ready ? 1 : 0;
    },

    dispose() {
      rts?.[0].dispose();
      rts?.[1].dispose();
      rts = null;
      quad.dispose();
      material.dispose();
    },
  };
}
