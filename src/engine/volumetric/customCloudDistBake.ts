/**
 * customCloudDistBake.ts — **먼 표본**의 구름 분포(2D 운량) 미리 굽기(2026-12-23). 웹은 `distBake: 'auto'`(Adreno 아니면 켬), 네이티브는 끔.
 *
 * 분포 계산(날씨 타일 · 흐름 왜곡 · 시트 · 거시 문턱 · 구멍 파쇄 · 뭉침)은 수평 위치의 함수라, 관측점에서 DIST_BAKE_SWITCH_M 보다 먼 표본은
 * 미리 구운 격자를 읽음. 가까운 표본은 지금처럼 정확히 계산.
 *   격자: 방위각 DIST_BAKE_NT × 로그 거리 DIST_BAKE_NR (관측점에서 본 화소 크기와 거리별로 거의 같은 비율). 3장을 세로로 쌓은 RGBA8(버퍼당 9 MB, 두 장):
 *   높이 비율 0.2 · 0.8 의 운량(레인 0..3, 표본 높이로 섞음), 시트 차이 gSheetDiff(×0.5+0.5).
 * 2026-12-23 하네스: 읽기 시작 12 → 8 → 4 → 3 km 순으로 빨라지고(−4 · −8 · −16 · −19 %), 2 km 까지의 차이가 표본 잡음(프레임 40 ↔ 48)보다 작음.
 * 다시 굽기: 새 장면 · 층 · 날씨 · 화소 각이 바뀌면 STRUCT_SETTLE_MS 동안 안정된 뒤 처음부터(그동안 정확 계산 — 줌 중에는 안 구움),
 * 이동만 바뀌면 조금씩 뒤 버퍼에 굽고 바꿔 끼움. 그리기가 뜸하면(정지 화면) 한 프레임에 다 구움 — 낡은 먼 구름과 새 가까운 구름이 어긋나지 않게.
 * 이동이 연달아 빠르게 바뀌면(시간 재생 · 스크럽) 굽지도 읽지도 않음.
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
import { compileSingleMaterialAsync, isMaterialCompiled, isMaterialCompiling } from '../../utils/perf/staggeredShaderCompiler';
import { getDefaultEngineProfile } from './engineProfile';
import { RAYMARCH_PART_1 } from './customCloudRaymarch1';
import { DIST_BODY, DIST_PRELUDE } from './customCloudDistGlsl';

export const DIST_BAKE_NT = 2048;
export const DIST_BAKE_NR = 384;
/** 이 수평 거리보다 먼 표본만 구운 값을 읽음. */
export const DIST_BAKE_SWITCH_M = 4000;
export const DIST_BAKE_MAX_M = 130000;
const DIST_BAKE_MIN_M = DIST_BAKE_SWITCH_M * 0.9;
const TILES = 3;
const STRIPS = 8;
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
uniform vec4 uDistBakeGrid; // (R0 m, ln(R1/R0), 0, 0)

void main() {
  float theta = gl_FragCoord.x / uDistBakeTile.y * 6.28318531;
  float r = uDistBakeGrid.x * exp((gl_FragCoord.y - uDistBakeTile.w) / uDistBakeTile.z * uDistBakeGrid.y);
  vec2 planeM = vec2(sin(theta), cos(theta)) * r;
  vec2 pKm = planeM * 0.001;
  float invTileM = 1.0 / max(uTileM, 500.0);
  vec2 baseUv = planeM * invTileM;
  float footM = max(1.0, r * uPixelAngle);
  vec4 inLayer = step(vec4(1e-6), uDensityScales);
  mediump vec4 hf = vec4(uDistBakeTile.x < 0.5 ? 0.2 : uDistBakeTile.x < 1.5 ? 0.8 : 0.5);
` + DIST_PRELUDE + DIST_BODY + /* glsl */ `
  fragColor = uDistBakeTile.x < 1.5 ? cov * inLayer : gSheetDiff * 0.5 + 0.5;
}
`;

/** 행진 셰이더가 읽는 균일변수(행진 재질에 그대로 펼쳐 넣음). */
export function createDistBakeUniforms(fallback: Texture): Record<string, IUniform> {
  const span = Math.log(DIST_BAKE_MAX_M / DIST_BAKE_MIN_M);
  return {
    tDistBake: { value: fallback },
    uDistBake: { value: new Vector4(0, DIST_BAKE_SWITCH_M, DIST_BAKE_MAX_M, DIST_BAKE_MIN_M) },
    uDistBakeV: { value: new Vector4(1 / span, DIST_BAKE_NR, 0, 0) },
    uDistBakeTile: { value: new Vector4() },
    uDistBakeGrid: { value: new Vector4(DIST_BAKE_MIN_M, span, 0, 0) },
  };
}

const STRUCT_KEYS = [
  'uMinHeightsM', 'uMaxHeightsM', 'uDensityScales', 'uIceFrac', 'uWisp', 'uGenusOn', 'uGenusFloor',
  'uMacroOn', 'uMacroBandIdx', 'uMacroExtentM', 'uTileM', 'uSheetOn', 'uWaveOn', 'uLsAmt', 'uCycleAmp', 'uCellLamKm', 'tWeather', 'tMacroLut',
] as const;
const MOTION_KEYS: readonly [string, number][] = [
  ['uDriftU', 500], ['uDriftV', 500], ['uLife', 500], ['uLifeW', 50], ['uCycle', 100],
  ['uDriftKmU', 20], ['uDriftKmV', 20], ['uMacroDriftU', 10], ['uMacroDriftV', 10], ['uMacroMix', 50],
];

export interface CloudDistBake {
  getCompileTarget(): { label: string; scene: Scene; camera: Camera; material: RawShaderMaterial } | null;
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
  const fallback = uniforms.tDistBake.value as Texture;
  let rts: [WebGLRenderTarget, WebGLRenderTarget] | null = null;
  let front = 0;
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

  const lazy = getDefaultEngineProfile().capabilities.useAsyncCompile;
  const programReady = (renderer: WebGLRenderer, rt: WebGLRenderTarget): boolean => {
    if (!lazy) return true;
    if (isMaterialCompiling(renderer, material)) return false;
    if (isMaterialCompiled(renderer, material)) return true;
    compileSingleMaterialAsync(renderer, scene, camera, scene, material, rt, 'vol:customCloudDistBake');
    return false;
  };

  const makeRT = () => {
    const rt = new WebGLRenderTarget(DIST_BAKE_NT, DIST_BAKE_NR * TILES, {
      format: RGBAFormat, type: UnsignedByteType, minFilter: LinearFilter, magFilter: LinearFilter,
      wrapS: RepeatWrapping, wrapT: ClampToEdgeWrapping, depthBuffer: false, stencilBuffer: false,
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

  return {
    getCompileTarget() {
      return lazy || !allowed ? null : { label: 'vol:customCloudDistBake', scene, camera, material };
    },

    invalidate() {
      ready = false;
      unit = -1;
      structSig = '';
      seenMotion = '';
      fast = false;
    },

    update(renderer) {
      const flag = uniforms.uDistBake.value as Vector4;
      if (!allowed) { flag.x = 0; return; }
      const now = Date.now();
      // 화소 각은 5 % 단위(로그)로.
      let s = text(uniforms.uOriginM.value as Vector3, 0.01) + '|' + Math.round(Math.log((uniforms.uPixelAngle.value as number) || 1e-3) * 20);
      for (const k of STRUCT_KEYS) s += '|' + text(uniforms[k].value, 1000);
      let m = text(uniforms.tMacro.value, 1);
      for (const [k, scale] of MOTION_KEYS) m += '|' + text(uniforms[k].value, scale);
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
        flag.x = 0;
        uniforms.tDistBake.value = fallback;
        ready = false; unit = -1; structSig = '';
        return;
      }
      const idle = now - lastUpdate > IDLE_GAP_MS;
      lastUpdate = now;
      if (s !== structSig) { structSig = s; structAt = now; ready = false; unit = -1; }
      if (unit < 0 && now - structAt >= STRUCT_SETTLE_MS && (!ready || (m !== bakedMotion && now - lastStart >= REBAKE_MIN_MS))) {
        bakedMotion = m;
        unit = 0;
      }
      if (unit >= 0 && !rts) rts = [makeRT(), makeRT()];
      if (unit >= 0 && rts && programReady(renderer, rts[0])) {
        if (unit === 0) lastStart = now;
        const rt = rts[ready ? 1 - front : front];
        const tile = uniforms.uDistBakeTile.value as Vector4;
        const prev = renderer.getRenderTarget();
        const strip = DIST_BAKE_NR / STRIPS;
        const total = TILES * STRIPS;
        const count = idle ? total : ready ? 1 : STRIPS;
        for (let i = 0; i < count && unit < total; i++, unit++) {
          const t = Math.floor(unit / STRIPS);
          const y = t * DIST_BAKE_NR;
          tile.set(t, DIST_BAKE_NT, DIST_BAKE_NR, y);
          rt.viewport.set(0, y, DIST_BAKE_NT, DIST_BAKE_NR);
          rt.scissor.set(0, y + (unit % STRIPS) * strip, DIST_BAKE_NT, strip);
          renderer.setRenderTarget(rt);
          renderer.render(scene, camera);
        }
        renderer.setRenderTarget(prev);
        if (unit >= total) {
          if (ready) front = 1 - front;
          ready = true;
          unit = -1;
        }
      }
      uniforms.tDistBake.value = ready && rts ? rts[front].texture : fallback;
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
