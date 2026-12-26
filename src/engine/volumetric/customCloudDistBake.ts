/**
 * customCloudDistBake.ts — **구름 분포 지도**(2D 운량) 굽기. 보이는 구름 · 먼 지평선 구름 · 해 쪽 두께 · 상층 그늘 · 빛내림이 이 지도 하나를 읽음(2026-12-26).
 * 식은 customCloudDistGlsl.ts 의 DIST_EXACT 한 벌. 앱 · 웹 모두 켬(폰 Adreno 840 실측 2026-12-26). 웹 `?distBake=0` 이면 끔(같은 식을 그 자리에서 계산).
 *
 * 분포 계산은 수평 위치의 함수라 미리 구울 수 있음. 모든 계산이 지도만 읽음(가까운 구름도: 정확 계산과의 차 0.5/255, 2026-12-26).
 *   격자: 방위각 DIST_BAKE_NT × log(1 + 거리/Rc) DIST_BAKE_NR, 관측점 바로 위 ~ 420 km. 4장을 세로로 쌓은 RGBA8(버퍼당 17 MB, 두 장):
 *   높이 비율 0.2 · 0.8 의 운량(레인 0..3, 표본 높이로 섞음), 시트 차이 gSheetDiff(×0.5+0.5), 얇은 층의 투명도 자리 thinK.
 * 다시 굽기: 새 장면 · 층 · 날씨 · 화소 각이 바뀌면 STRUCT_SETTLE_MS 동안 안정된 뒤 처음부터,
 * 이동만 바뀌면 조금씩 뒤 버퍼에 굽고 바꿔 끼움. 그리기가 뜸하면(정지 화면) 한 프레임에 다 구움 — 낡은 먼 구름과 새 가까운 구름이 어긋나지 않게.
 * 고운 지도가 없는 동안(안정 전 · 줌 · 시간 재생 · 스크럽)은 1/4 크기의 거친 지도를 값이 바뀔 때마다 구워 읽음.
 */
import {
  Camera,
  ClampToEdgeWrapping,
  GLSL3,
  LinearFilter,
  Mesh,
  NoColorSpace,
  PlaneGeometry,
  RawShaderMaterial,
  RepeatWrapping,
  RGBAFormat,
  Scene,
  Texture,
  UnsignedByteType,
  Vector3,
  Vector4,
  WebGLRenderer,
  WebGLRenderTarget,
  type IUniform,
} from 'three';
import { FULLSCREEN_VERT } from './customCloudPassGlsl';
import { DIST_EXACT } from './customCloudDistGlsl';
import { RAYMARCH_PART_1 } from './customCloudRaymarch1';

export const DIST_BAKE_NT = 2048;
export const DIST_BAKE_NR = 512;
/** 먼 지평선 구름이 사라지는 거리(customCloudRaymarch4 의 420 km). */
export const DIST_BAKE_MAX_M = 420000;
/** 격자 간격 기준: 이보다 가까우면 거의 고른 간격, 멀면 거리에 비례(로그). */
export const DIST_BAKE_RC_M = 2000;
export const TILES = 4;
/** 거친 지도(고운 지도가 아직 없거나 급히 바뀌는 동안): 고운 지도의 1/4 크기라 값이 바뀔 때마다 통째로 구움. */
export const COARSE_NT = DIST_BAKE_NT / 2;
export const COARSE_NR = DIST_BAKE_NR / 2;
const STRIPS = 8;
export const DIST_BAKE_UNITS = TILES * STRIPS;
const REBAKE_MIN_MS = 350;
const STRUCT_SETTLE_MS = 200;
/** 앞 그리기와의 간격이 이보다 길면 나눠 굽지 않음. */
const IDLE_GAP_MS = 100;
/** 이동이 이 간격 안에 다시 바뀌면 빠른 변화(평소 '지금' 모드는 몇 초에 한 번). */
const FAST_GAP_MS = 400;

const before = (src: string, marker: string): number => {
  const i = src.indexOf(marker);
  if (i < 0) throw new Error('distBake: GLSL marker missing — ' + marker);
  return i;
};

export const CLOUD_DIST_BAKE_FRAG =
  RAYMARCH_PART_1.slice(0, before(RAYMARCH_PART_1, '// 4층 통합 밀도 평가')) +
  /* glsl */ `
uniform vec4 uDistBakeTile; // (장 번호 0..3, 방위각 텍셀 Nθ, 반지름 텍셀 Nr, 이 장의 원점 y px)
uniform vec4 uDistBakeGrid; // (Rc m, ln(1 + R1/Rc), 0, 0)

void main() {
  float theta = gl_FragCoord.x / uDistBakeTile.y * 6.28318531;
  float r = uDistBakeGrid.x * (exp((gl_FragCoord.y - uDistBakeTile.w) / uDistBakeTile.z * uDistBakeGrid.y) - 1.0);
  vec2 planeM = vec2(sin(theta), cos(theta)) * r;
  float footM = max(1.0, r * uPixelAngle);
  vec4 inLayer = step(vec4(1e-6), uDensityScales);
  mediump vec4 hf = vec4(uDistBakeTile.x < 0.5 ? 0.2 : uDistBakeTile.x < 1.5 ? 0.8 : 0.5);
  vec2 pKm = planeM * 0.001;
  float invTileM = 1.0 / max(uTileM, 500.0);
  vec2 baseUv = planeM * invTileM;
  bool lane0Wave = uWaveOn > 0.5 && inLayer.x > 0.5;
  vec2 k0 = vec2(uDriftKmU.x, uDriftKmV.x);
  float d0 = length(k0);
  mediump vec4 cov, gSheetDiff, gThinCut;
` + DIST_EXACT + /* glsl */ `  fragColor = uDistBakeTile.x < 1.5 ? cov * inLayer : uDistBakeTile.x < 2.5 ? gSheetDiff * 0.5 + 0.5 : cloudThinK(planeM, footM, gThinCut);
}
`;

/** 행진 셰이더가 읽는 균일변수(행진 재질에 그대로 펼쳐 넣음). */
export function createDistBakeUniforms(fallback: Texture): Record<string, IUniform> {
  const span = Math.log(1 + DIST_BAKE_MAX_M / DIST_BAKE_RC_M);
  return {
    tDistBake: { value: fallback },
    uDistBake: { value: new Vector4(0, 0, DIST_BAKE_MAX_M, DIST_BAKE_RC_M) },
    uDistBakeV: { value: new Vector4(1 / span, DIST_BAKE_NR, 0, 0) },
    uDistBakeTile: { value: new Vector4() },
    uDistBakeGrid: { value: new Vector4(DIST_BAKE_RC_M, span, 0, 0) },
  };
}

const STRUCT_KEYS = [
  'uMinHeightsM', 'uMaxHeightsM', 'uDensityScales', 'uIceFrac', 'uWisp', 'uGenusOn', 'uGenusFloor',
  'uMacroOn', 'uMacroBandIdx', 'uMacroExtentM', 'uTileM', 'uSheetOn', 'uWaveOn', 'uLsAmt', 'uCycleAmp', 'uCellLamKm', 'uThin', 'tWeather', 'tMacroLut',
] as const;
const MOTION_KEYS: readonly [string, number][] = [
  ['uDriftU', 500], ['uDriftV', 500], ['uLife', 500], ['uLifeW', 50], ['uCycle', 100],
  ['uDriftKmU', 100], ['uDriftKmV', 100], ['uMacroDriftU', 50], ['uMacroDriftV', 50], ['uMacroMix', 50],
];

const sigText = (v: unknown, scale: number): string => {
  if (typeof v === 'number') return String(Math.round(v * scale));
  const o = v as { uuid?: string; version?: number; toArray?: () => number[] } | null;
  if (!o) return '-';
  if (o.uuid) return o.uuid + ':' + (o.version ?? 0);
  return o.toArray ? o.toArray().map(n => Math.round(n * scale)).join(',') : '-';
};

/** 이번 프레임에 할 일. */
export interface DistBakeStep {
  /** 읽을 지도: 거친 것 · 고운 것(front). */
  coarse: boolean;
  /** 거친 지도를 다시 그림. */
  drawCoarse: boolean;
  /** 고운 지도의 띠 [from, to) 를 target 에 그림(띠 = 네 장을 이어 세로로 나눈 것). */
  draw: { target: 0 | 1; from: number; to: number } | null;
  front: 0 | 1;
}

/** 언제 무엇을 구울지 — WebGL2 · WebGPU 가 같이 씀. */
export function createDistBakeSchedule() {
  let coarseSig = '';
  let front: 0 | 1 = 0;
  let bakes = 0;
  let ready = false;
  let unit = -1;
  let structSig = '';
  let bakedMotion = '';
  let seenMotion = '';
  let changedAt = 0;
  let fast = false;
  let lastStart = 0;
  let lastUpdate = 0;
  let structAt = 0;
  const readCoarse = (sig: string, draw: DistBakeStep['draw']): DistBakeStep => {
    const drawCoarse = sig !== coarseSig;
    coarseSig = sig;
    return { coarse: true, drawCoarse, draw, front };
  };
  return {
    version: () => (ready ? bakes : 0),
    invalidate() {
      coarseSig = '';
      ready = false;
      unit = -1;
      structSig = '';
      seenMotion = '';
      fast = false;
    },
    next(uniforms: Record<string, { value: unknown }>): DistBakeStep {
      const now = Date.now();
      // 화소 각은 5 % 단위(로그)로.
      let s = sigText(uniforms.uOriginM.value, 0.01) + '|' + Math.round(Math.log((uniforms.uPixelAngle.value as number) || 1e-3) * 20);
      for (const k of STRUCT_KEYS) s += '|' + sigText(uniforms[k].value, 1000);
      let m = sigText(uniforms.tMacro.value, 1);
      for (const [k, scale] of MOTION_KEYS) m += '|' + sigText(uniforms[k].value, scale);
      if (!seenMotion) {
        seenMotion = m;
      } else if (m !== seenMotion) {
        fast = now - changedAt < FAST_GAP_MS;
        changedAt = now;
        seenMotion = m;
      } else if (now - changedAt >= FAST_GAP_MS) {
        fast = false;
      }
      if (fast) {
        ready = false; unit = -1; structSig = '';
        return readCoarse(s + m, null);
      }
      const idle = now - lastUpdate > IDLE_GAP_MS;
      lastUpdate = now;
      if (s !== structSig) { structSig = s; structAt = now; ready = false; unit = -1; }
      if (unit < 0 && now - structAt >= STRUCT_SETTLE_MS && (!ready || (m !== bakedMotion && now - lastStart >= REBAKE_MIN_MS))) {
        bakedMotion = m;
        unit = 0;
        lastStart = now;
      }
      let draw: DistBakeStep['draw'] = null;
      if (unit >= 0) {
        const target = (ready ? 1 - front : front) as 0 | 1;
        const to = Math.min(DIST_BAKE_UNITS, unit + (idle ? DIST_BAKE_UNITS : ready ? 1 : STRIPS));
        draw = { target, from: unit, to };
        unit = to;
        if (unit >= DIST_BAKE_UNITS) {
          front = target;
          ready = true;
          bakes++;
          unit = -1;
        }
      }
      return ready ? { coarse: false, drawCoarse: false, draw, front } : readCoarse(s + m, draw);
    },
  };
}

export interface CloudDistBake {
  getCompileTarget(): { label: string; scene: Scene; camera: Camera; material: RawShaderMaterial } | null;
  /** 고운 지도를 다 구운 횟수(아직 거친 지도면 0) — 지도를 읽어 굽는 해 쪽 두께가 다시 구울 때를 아는 표식. */
  version(): number;
  invalidate(): void;
  update(renderer: WebGLRenderer): void;
  dispose(): void;
}

export function createCloudDistBake(uniforms: Record<string, IUniform>, camera: Camera, allowed: boolean): CloudDistBake {
  const material = new RawShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: CLOUD_DIST_BAKE_FRAG,
    depthTest: false,
    depthWrite: false,
    uniforms,
  });
  const quad = new PlaneGeometry(2, 2);
  const scene = new Scene();
  scene.add(new Mesh(quad, material));
  let rts: [WebGLRenderTarget, WebGLRenderTarget] | null = null;
  let coarse: WebGLRenderTarget | null = null;
  const schedule = createDistBakeSchedule();

  const makeRT = (nt: number, nr: number) => {
    const rt = new WebGLRenderTarget(nt, nr * TILES, {
      format: RGBAFormat, type: UnsignedByteType, minFilter: LinearFilter, magFilter: LinearFilter,
      wrapS: RepeatWrapping, wrapT: ClampToEdgeWrapping, depthBuffer: false, stencilBuffer: false,
    });
    rt.texture.generateMipmaps = false;
    rt.texture.colorSpace = NoColorSpace;
    rt.scissorTest = true;
    return rt;
  };

  const draw = (renderer: WebGLRenderer, rt: WebGLRenderTarget, t: number, nt: number, nr: number, y0: number, h: number) => {
    (uniforms.uDistBakeTile.value as Vector4).set(t, nt, nr, t * nr);
    rt.viewport.set(0, t * nr, nt, nr);
    rt.scissor.set(0, y0, nt, h);
    renderer.setRenderTarget(rt);
    renderer.render(scene, camera);
  };

  return {
    getCompileTarget() {
      // 해 쪽이 지도만 읽으므로 구름 행진과 함께 시작 때 컴파일.
      return !allowed ? null : { label: 'vol:customCloudDistBake', scene, camera, material };
    },

    version: schedule.version,
    invalidate: schedule.invalidate,

    update(renderer) {
      const flag = uniforms.uDistBake.value as Vector4;
      if (!allowed) { flag.x = 0; return; }
      const step = schedule.next(uniforms);
      const prev = renderer.getRenderTarget();
      if (step.draw) {
        rts ??= [makeRT(DIST_BAKE_NT, DIST_BAKE_NR), makeRT(DIST_BAKE_NT, DIST_BAKE_NR)];
        const strip = DIST_BAKE_NR / STRIPS;
        for (let u = step.draw.from; u < step.draw.to; u++) draw(renderer, rts[step.draw.target], Math.floor(u / STRIPS), DIST_BAKE_NT, DIST_BAKE_NR, u * strip, strip);
      }
      if (step.drawCoarse) {
        coarse ??= makeRT(COARSE_NT, COARSE_NR);
        for (let t = 0; t < TILES; t++) draw(renderer, coarse, t, COARSE_NT, COARSE_NR, t * COARSE_NR, COARSE_NR);
      }
      renderer.setRenderTarget(prev);
      flag.x = step.coarse ? 0 : 1;
      (uniforms.uDistBakeV.value as Vector4).y = step.coarse ? COARSE_NR : DIST_BAKE_NR;
      uniforms.tDistBake.value = (step.coarse ? coarse! : rts![step.front]).texture;
    },

    dispose() {
      rts?.[0].dispose();
      rts?.[1].dispose();
      rts = null;
      coarse?.dispose();
      coarse = null;
      quad.dispose();
      material.dispose();
    },
  };
}
