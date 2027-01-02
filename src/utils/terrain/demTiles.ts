/**
 * **DEM 타일** — 진짜 높이장을 받아 GPU 로 올립니다 (docs/COASTLINE_PLAN.md 1단계).
 *
 * 지금까지 지형 자료는 31방위 × 3거리 = **93점** 이었습니다. 그건 실루엣이지
 * 높이장이 아니라, 물가·수심·가려짐을 만들 수 없었습니다. 여기서 바꿉니다.
 *
 * ## 자료
 *
 * AWS Terrain Tiles (Registry of Open Data on AWS, Mapzen 파생):
 *
 *     https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png
 *
 * 인증이 없고, 256×256 PNG 한 장이 **65,536점** 입니다. 해상도 약 30m,
 * 전 지구, **얕은 수심 포함**(근해가 음수로 옵니다 — 물가 표현의 재료).
 *
 * ## Terrarium 인코딩
 *
 *     고도(m) = R·256 + G + B/256 − 32768
 *
 * ⚠ **하드웨어 선형보간에 맡기면 안 됩니다** (2026-10-15 실기 — 바닷가 가시 울타리).
 * 위 식이 채널에 대해 선형이라 **수학으로는** 채널별 보간과 디코드가 교환되고,
 * 하네스(SwiftShader — 32비트로 거릅니다)에서 잰 오차도 0.0m 였습니다. 그래서
 * 예전에는 텍스처에 선형보간을 켜고 한 번 읽어 풀었습니다.
 *
 * 휴대폰 GPU 는 다릅니다. 8비트 텍스처를 거른 값을 **fp16**(유효숫자 11비트)으로
 * 돌려줍니다. R 은 한 단계가 256m 인 자리라, 이웃 화소의 R 이 다르면 섞인 R 의
 * 반올림 오차가 256배로 불어 **최대 ±16m** 가 됩니다. 그리고 **0m 가 바로 R 이
 * 127 → 128 로 넘어가는 자리**입니다. 오차가 물가에만 몰리고, 발밑 수십 m 앞에서
 * 16m 는 고도각 수십 도라 해안선을 따라 가는 가시가 줄지어 섭니다. 지형이
 * 복잡할수록(물가 화소가 많을수록) 가시도 많습니다.
 *
 * 원자료 탓이 아닙니다. 대부도·가로림만·통영·성산 줌 13 블록에서 0m 근처에 이웃보다
 * 20m 넘게 홀로 솟은 화소는 **0개**였고, 같은 블록을 fp16 거름으로 흉내 내면 근거리
 * 격자 정점이 1° 넘게 솟는 것이 곳마다 175~737개(최대 22.7°) 나왔습니다.
 *
 * 그래서 Mapbox·MapLibre 의 DEM 처럼 **화소 넷을 따로 읽어 각각 정확히 푼 뒤
 * 셰이더에서 섞습니다**(`dem_elevation`). 화소 하나를 읽을 때 채널을 정수로
 * 반올림하므로(Terrarium 채널은 원래 0~255 정수) 표본이 fp16 이든 무엇이든 정확히
 * 되살아납니다. 텍스처는 NearestFilter 입니다 — 섞는 일은 셰이더가 합니다.
 * `tools/shader-preview/verify-dem-precision.js` 가 휴대폰 표본을 흉내 내 잽니다.
 *
 * ⚠ **sRGB 로 읽으면 안 됩니다.** 감마가 걸리면 고도가 통째로 어긋납니다.
 * 이쪽이 진짜 함정이라 `NoColorSpace` 를 못박아 둡니다.
 *
 * ## 왜 CPU 로 디코드하지 않나
 *
 * PNG 를 그대로 텍스처로 올리고 **셰이더에서 디코드**합니다. RN 에 PNG
 * 디코더를 붙이는 문제가 통째로 사라지고, 65,536점이 JS 를 거치지 않습니다.
 */
import * as THREE from 'three';
import { getDemTileUri, demTileUrl, invalidateDemTileCache } from './demTileCache';
import { loadFarDemBlock } from './farDemTiles';
import { isDemStandIn } from '../geo/geoTileRouter';
import { createTerrariumDataTexture, isWebBrowserEnv, loadWebDemStitched } from './webDemLoader';
export { demTileUrl };

// 경위도 ↔ 타일 좌표와 타일의 지상 거리는 순수 기하라 `demGeometry.ts` 에 있습니다(Node 판정이 불러올 수 있게). 여기서는 같은 이름으로 다시 내보냅니다.
import { lonLatToTileFloat, moveObserver, tileSpanMetres } from './demGeometry';
import { perfStart, perfEnd } from '../perf/perfTrace';
import {
  hasNativeStitchDemTiles,
  nativeConnectedSeaMaskSync,
  nativeStitchDemTilesFromPathsAsync,
} from '../../../modules/native-bake';
import { DEM_RING_BLOCK, loadDemRing, type DemStitcher } from './demRing';
export { lonLatToTileFloat, tileSpanMetres };

export const DEM_TILE_SIZE_PX = 256;


/**
 * 블록 한 변의 타일 수. **홀수여야** 관측자 타일이 정중앙에 옵니다.
 *
 * 3 이면 관측자에서 어느 방향으로도 타일 한 장(줌 13 에서 약 3.9km)이
 * 보장되고, 텍스처는 768×768 입니다.
 */
export const DEM_BLOCK_TILES = 3;

/** 짝수가 들어오면 하나 키워 홀수로 만듭니다 — 중앙 정렬을 지키려고. */
const oddBlock = (n: number): number => Math.max(1, n % 2 === 1 ? n : n + 1);

/**
 * 반경 `radiusM` 를 덮으면서 **가장 촘촘한** 줌을 고릅니다.
 *
 * ⚠ 보장되는 여유는 블록 한 변이 아니라 **(한 변 − 1) / 2 타일** 입니다.
 * 관측자 타일이 가운데 한 칸을 차지하고 양옆으로 나눠 갖기 때문입니다.
 * 여기를 "2×2 면 한 장은 남는다"로 잘못 읽어 바깥 표본이 가장자리로
 * 뭉개졌고, 판정에서 최대 50.6m 오차로 잡혔습니다.
 */
export function demZoomForRadius(
  radiusM: number,
  lat: number,
  opts: { block?: number; maxZoom?: number } = {},
): number {
  const margin = (oddBlock(opts.block ?? DEM_BLOCK_TILES) - 1) / 2;
  const minZoom = 4;
  if (margin <= 0) return minZoom;
  for (let z = opts.maxZoom ?? 14; z >= minZoom; z--) {
    if (tileSpanMetres(z, lat) * margin >= radiusM) return z;
  }
  return minZoom;
}

export interface DemPatch {
  /** block×block 을 하나로 합친 높이장. 셰이더에서 디코드합니다. */
  texture: THREE.Texture;
  /** 블록 왼쪽 위 **정수** 타일 좌표 */
  originTileX: number;
  originTileY: number;
  zoom: number;
  /** 블록 한 변의 타일 수 */
  blockTiles: number;
  /** 타일 한 장이 덮는 지상 거리 (m) */
  tileSpanM: number;
  /** 관측자의 소수 타일 좌표 (블록 원점 기준 0~blockTiles) */
  observerU: number;
  observerV: number;
  /** 받아 온 타일 수 / 요청한 타일 수 — 1 이 아니면 구멍이 있습니다 */
  coverage: number;
  /** 광역 패치(zoom ≤ 10)의 외해 연결 바다 마스크가 `texture.a`에 패킹됐는지 여부 (0=결측, 160=내륙, 255=외해) */
  hasSeaMask?: boolean;
  /** CPU/네이티브에서 직접 디코드·스티칭한 원본 Terrarium RGBA 버퍼(GPU readRenderTargetPixels 회피용). */
  rawRgba?: Uint8Array;
  /** 합친 높이장의 렌더 타깃(읽기용, WebGL 폴백 경로 전용). */
  target?: THREE.WebGLRenderTarget;
  /** 건물 자리를 깎은 높이장(있으면 texture 가 이것). 깎을 때 쓴 건물 덮개(같은 덮개로 두 번 깎지 않음). */
  flattenedTexture?: THREE.DataTexture;
  /** 도로 노면 줄(`roadSurfaceMesh.ts` 의 heights). `flattenedBy` 를 만든 자리 기준 동 · 남 m. */
  solidRoads?: Float32Array;
  flattenedBy?: object;
  dispose: () => void;
}

/**
 * 관측자 타일이 블록 **정중앙**에 오도록 원점 타일을 고릅니다.
 *
 * 한 변이 홀수라 치우침을 따질 필요가 없습니다 — 양옆으로 똑같이
 * `(block − 1) / 2` 장씩 붙습니다.
 */
export function pickBlockOrigin(
  tileX: number,
  tileY: number,
  block: number = DEM_BLOCK_TILES,
): { originX: number; originY: number } {
  const half = (oddBlock(block) - 1) / 2;
  return {
    originX: Math.floor(tileX) - half,
    originY: Math.floor(tileY) - half,
  };
}

/**
 * 높이장을 읽는 GLSL 을 **접두사를 갈아 끼워** 찍어 냅니다.
 *
 * `uDemTex` 는 block×block 을 합친 높이장, `uDemSpanM` 은 타일 한 장의 지상
 * 거리, `uDemObs` 는 관측자의 블록 내 소수 타일 좌표(0~block)입니다.
 *
 * 씬 좌표 규약: **+x = 동, −z = 북** (`dirX = sin(az)`, `dirZ = -cos(az)` 와
 * 같은 규약). Web Mercator 는 x 가 동, y 가 **남**으로 증가하므로 +z 와
 * 그대로 맞아떨어집니다 — 뒤집을 것이 없습니다.
 *
 * ## 왜 접두사를 받나
 *
 * 해수면은 높이장을 **두 벌** 씁니다: 물가의 수심을 재는 촘촘한 것(3km)과,
 * 물이 있는지 없는지만 가리는 성긴 것(60km). 하나만 쓰면 촘촘한 패치 밖은
 * "모른다" 가 되고, 그때 물을 그려 버리면 **내륙 한복판에도 수평선까지
 * 바다가 깔립니다** — 실기에서 그렇게 났습니다(서울 도곡동, 해발 70m).
 */
export interface DemGlslOptions {
  /** true 이면 외해 연결 마스크(`seaAt` + `uv`/`inside`)만 내보냅니다 (거리 판·가로등 패스용). */
  seaOnly?: boolean;
  /** false 이면 `u*SeaTex`/`u*SeaValid`/`*_seaAt` 선언을 생략합니다 (정점 셰이더 샘플러·AST 절감). */
  sea?: boolean;
  /** 3차 B-스플라인 기울기(`gradientBicubic`) 포함 여부 (기본 true) */
  bicubic?: boolean;
  /** 저줌 스파이크 제거(`elevationDespiked`) 포함 여부 (기본 true) */
  despike?: boolean;
  /** 물가 4×4 B-스플라인(`shoreField`) 포함 여부 (기본 true) */
  shore?: boolean;
  /** 블록 밖 연장 고도(`elevationExtended`) 포함 여부 (기본 true) */
  extended?: boolean;
}

export function demGlsl(prefix: string = 'dem', opts: DemGlslOptions = {}): string {
  const p = prefix;
  const U = p.charAt(0).toUpperCase() + p.slice(1);
  const seaOnly = opts.seaOnly === true;
  const includeSea = seaOnly || opts.sea !== false;
  const includeBicubic = !seaOnly && opts.bicubic !== false;
  const includeDespike = !seaOnly && opts.despike !== false;
  const includeShore = !seaOnly && opts.shore !== false;
  const includeExtended = !seaOnly && opts.extended !== false;

  const seaDecl = includeSea ? /* glsl */ `uniform float u${U}SeaValid;   // 1 이면 u${U}Tex.a 에 외해 마스크가 패킹됨 (0=결측, ~0.63=내륙, 0.82~1.0=바다 — 강물 → 바닷물)
` : '';
  const seaFn = includeSea ? /* glsl */ `
/** 화소 하나의 외해 연결 바다 여부 (1 = 바다, 0 = 내륙). */
float ${p}_seaTexel(vec2 t) {
  float n = u${U}Block * 256.0;
  vec2 tc = clamp(t, vec2(0.0), vec2(n - 1.0));
  return step(0.8, texture2D(u${U}Tex, (tc + 0.5) / n).a);
}
/** 알파에 적힌 바다 표시 (0..1 연속, 4화소 쌍선형 보간). 땅 다듬기가 지도의 물로 적고, 그 전에는 전부 1. */
float ${p}_seaFlag(vec2 groundM) {
  vec2 t = clamp(${p}_uv(groundM), 0.0, 1.0) * (u${U}Block * 256.0) - 0.5;
  vec2 i = floor(t);
  vec2 f = t - i;
  float s00 = ${p}_seaTexel(i);
  float s10 = ${p}_seaTexel(i + vec2(1.0, 0.0));
  float s01 = ${p}_seaTexel(i + vec2(0.0, 1.0));
  float s11 = ${p}_seaTexel(i + vec2(1.0, 1.0));
  return mix(mix(s00, s10, f.x), mix(s01, s11, f.x), f.y);
}
/** 외해와 연결된 해역 가중치 (0..1 연속). 마스크 없으면 1. */
float ${p}_seaSoft(vec2 groundM) {
  return u${U}SeaValid < 0.5 ? 1.0 : ${p}_seaFlag(groundM);
}
/** 외해와 연결된 해역인가 (1 = 바다 구역, 0 = 내륙 저지대). 마스크 없으면 1. */
float ${p}_seaAt(vec2 groundM) {
  return step(0.5, ${p}_seaSoft(groundM));
}
` : '';

  const clearFn = includeSea && includeShore ? /* glsl */ `
/** 바닷물의 맑기 (0 = 강물이 막 나온 자리, 1 = 바닷물). 바다 칸끼리만 섞어 물가의 땅 칸에 끌려 탁해지지 않게 함. */
float ${p}_seaClear(vec2 groundM) {
  if (u${U}Valid < 0.5 || ${p}_inside(groundM) < 0.5) return 1.0;
  float n = u${U}Block * 256.0;
  vec2 t = ${p}_uv(groundM) * n - 0.5;
  vec2 i = floor(t);
  vec2 f = t - i;
  vec2 acc = vec2(0.0);
  for (int q = 0; q < 4; q++) {
    vec2 o = vec2(mod(float(q), 2.0), floor(float(q) * 0.5));
    vec2 w = mix(1.0 - f, f, o);
    float a = texture2D(u${U}Tex, (clamp(i + o, vec2(0.0), vec2(n - 1.0)) + 0.5) / n).a;
    acc += w.x * w.y * step(0.8, a) * vec2(clamp((a * 255.0 - 208.0) / 47.0, 0.0, 1.0), 1.0);
  }
  return acc.y > 0.001 ? acc.x / acc.y : 1.0;
}
` : '';

  const header = /* glsl */ `
uniform sampler2D u${U}Tex;
uniform vec2  u${U}Obs;      // 관측자의 블록 내 타일 좌표 (0~u${U}Block)
uniform float u${U}SpanM;    // 타일 한 장의 지상 거리 (m)
uniform float u${U}Block;    // 블록 한 변의 타일 수
uniform float u${U}Valid;    // 0 이면 자료 없음 — 호출부가 물러날 수 있게
${seaOnly ? '' : `uniform float u${U}Despike;  // 1 이면 튀는 화소를 걷어냅니다 (저줌 타일용)\n`}${seaDecl}
/** 씬의 지상 좌표(m, 관측자 원점) → 블록 UV (0~1) */
vec2 ${p}_uv(vec2 groundM) {
  return (u${U}Obs + groundM / u${U}SpanM) / u${U}Block;
}

/** 그 지점이 받아 둔 블록 **안**인가 (1/0). 밖은 가장자리 값이 늘어납니다. */
float ${p}_inside(vec2 groundM) {
  vec2 uv = ${p}_uv(groundM);
  vec2 k = step(vec2(0.0), uv) * step(uv, vec2(1.0));
  return k.x * k.y;
}
${seaFn}${clearFn}`;
  if (seaOnly) return header;

  const coreElev = /* glsl */ `
/** 관측자에서 **어느 방향으로도 보장되는** 블록 안쪽 반지름 (m). */
float ${p}_probeRadiusM() {
  return 0.98 * 0.5 * (u${U}Block - 1.0) * u${U}SpanM;
}

/** **화소 하나**의 고도 (m) — 정수 텍셀 좌표, 블록 밖은 가장자리 화소로 붙입니다. */
float ${p}_elevTexel(vec2 t) {
  float n = u${U}Block * 256.0;
  vec2 tc = clamp(t, vec2(0.0), vec2(n - 1.0));
  vec4 raw = texture2D(u${U}Tex, (tc + 0.5) / n);
  vec3 c = floor(raw.rgb * 255.0 + 0.5);
  return step(0.5, raw.a) * (c.r * 256.0 + c.g + c.b / 256.0 - 32768.0);
}

/** 블록 UV(0~1) → 쌍선형이 쓸 **왼쪽 위 화소**(xy)와 그 안의 위치(zw, 0~1). */
vec4 ${p}_cell(vec2 uv) {
  vec2 t = clamp(uv, 0.0, 1.0) * (u${U}Block * 256.0) - 0.5;
  vec2 i = floor(t);
  return vec4(i, t - i);
}

float ${p}_bilerp(float h00, float h10, float h01, float h11, vec2 f) {
  return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
}

/** 블록 밖 지상 좌표를 같은 방위의 보장 반지름 가장자리로 붙입니다. */
vec2 ${p}_clampGround(vec2 groundM) {
  float r = length(groundM);
  float rp = ${p}_probeRadiusM();
  return r > rp ? groundM * (rp / max(r, 1e-4)) : groundM;
}

/** 높이장 표본 (m, 해수면 기준) — 화소 넷을 **각각 풀어서** 섞습니다. */
float ${p}_elevation(vec2 uv) {
  vec4 k = ${p}_cell(uv);
  float h00 = ${p}_elevTexel(k.xy);
  float h10 = ${p}_elevTexel(k.xy + vec2(1.0, 0.0));
  float h01 = ${p}_elevTexel(k.xy + vec2(0.0, 1.0));
  float h11 = ${p}_elevTexel(k.xy + vec2(1.0, 1.0));
  return mix(mix(h00, h10, k.z), mix(h01, h11, k.z), k.w);
}

float ${p}_elevationAt(vec2 groundM) {
  return ${p}_elevation(${p}_uv(groundM));
}
`;

  const bsplineBasis = (includeBicubic || includeShore) ? /* glsl */ `
/** 3차 B-스플라인 기저 (t ∈ [0,1), 제어점 i−1·i·i+1·i+2) */
vec4 ${p}_bs(float t) {
  float t2 = t * t, t3 = t2 * t;
  return vec4(1.0 - 3.0 * t + 3.0 * t2 - t3,
              4.0 - 6.0 * t2 + 3.0 * t3,
              1.0 + 3.0 * t + 3.0 * t2 - 3.0 * t3,
              t3) / 6.0;
}

/** 그 기저의 도함수. 넷의 합은 항상 0 입니다(상수를 기울이지 않음). */
vec4 ${p}_bsD(float t) {
  float t2 = t * t;
  return vec4(-3.0 + 6.0 * t - 3.0 * t2,
              -12.0 * t + 9.0 * t2,
               3.0 + 6.0 * t - 9.0 * t2,
               3.0 * t2) / 6.0;
}
` : '';

  const bicubicFn = includeBicubic ? /* glsl */ `
/** **3차 B-스플라인으로 재구성한 기울기** (m/m, x = 동 · y = 남). */
vec2 ${p}_gradientBicubic(vec2 groundM) {
  vec2 T = (u${U}Obs + groundM / u${U}SpanM) * 256.0 - 0.5;
  vec2 fi = floor(T);
  vec2 f = T - fi;
  vec4 wx = ${p}_bs(f.x), dwx = ${p}_bsD(f.x);
  vec4 wy = ${p}_bs(f.y), dwy = ${p}_bsD(f.y);

  vec4 h0 = vec4(${p}_elevTexel(fi + vec2(-1.0, -1.0)),
                 ${p}_elevTexel(fi + vec2( 0.0, -1.0)),
                 ${p}_elevTexel(fi + vec2( 1.0, -1.0)),
                 ${p}_elevTexel(fi + vec2( 2.0, -1.0)));
  vec4 h1 = vec4(${p}_elevTexel(fi + vec2(-1.0,  0.0)),
                 ${p}_elevTexel(fi + vec2( 0.0,  0.0)),
                 ${p}_elevTexel(fi + vec2( 1.0,  0.0)),
                 ${p}_elevTexel(fi + vec2( 2.0,  0.0)));
  vec4 h2 = vec4(${p}_elevTexel(fi + vec2(-1.0,  1.0)),
                 ${p}_elevTexel(fi + vec2( 0.0,  1.0)),
                 ${p}_elevTexel(fi + vec2( 1.0,  1.0)),
                 ${p}_elevTexel(fi + vec2( 2.0,  1.0)));
  vec4 h3 = vec4(${p}_elevTexel(fi + vec2(-1.0,  2.0)),
                 ${p}_elevTexel(fi + vec2( 0.0,  2.0)),
                 ${p}_elevTexel(fi + vec2( 1.0,  2.0)),
                 ${p}_elevTexel(fi + vec2( 2.0,  2.0)));

  vec4 rowV = vec4(dot(h0, wx),  dot(h1, wx),  dot(h2, wx),  dot(h3, wx));
  vec4 rowD = vec4(dot(h0, dwx), dot(h1, dwx), dot(h2, dwx), dot(h3, dwx));

  float texelM = u${U}SpanM / 256.0;
  return vec2(dot(rowD, wy), dot(rowV, dwy)) / texelM;
}
` : '';

  const despikeFn = includeDespike ? /* glsl */ `
/**
 * **튀는 화소를 걷어내는 보조 함수** (저줌 Terrarium R 채널 256m 스파이크 제거).
 *
 * 이미 구한 2×2 쌍선형 고도 h 를 바깥 4점((-1,-1), (2,-2), (-2,2), (3,3))의 중앙값과
 * 비교해 200m 넘게 튀는 결함 화소 줄만 걷어냅니다 (추가 4샘플, 분기·중첩 최소화).
 */
float ${p}_despikeApply(vec2 uv, float h) {
  vec4 k = ${p}_cell(uv);
  vec2 i = k.xy;
  float mm = ${p}_elevTexel(i + vec2(-1.0, -1.0));
  float pm = ${p}_elevTexel(i + vec2( 2.0, -2.0));
  float mp = ${p}_elevTexel(i + vec2(-2.0,  2.0));
  float pp = ${p}_elevTexel(i + vec2( 3.0,  3.0));
  float loA = min(pp, pm);
  float hiA = max(pp, pm);
  float loB = min(mp, mm);
  float hiB = max(mp, mm);
  float m = 0.5 * (max(loA, loB) + min(hiA, hiB));
  return abs(h - m) > 200.0 ? m : h;
}

float ${p}_elevationDespiked(vec2 groundM) {
  vec2 uv = ${p}_uv(groundM);
  float h = ${p}_elevation(uv);
  return u${U}Despike > 0.5 ? ${p}_despikeApply(uv, h) : h;
}
` : '';

  const shoreFn = includeShore ? /* glsl */ `
/** **물가 근처를 칠하는 값** (§157) — 4×4 화소를 한 번 읽어 흐린 고도·쌍선형 고도·기울기를 냅니다. */
float ${p}_shoreField(vec2 groundM, out float hb, out vec2 grad) {
  vec4 k = ${p}_cell(${p}_uv(groundM));
  vec2 i = k.xy;
  vec4 wx = ${p}_bs(k.z), dwx = ${p}_bsD(k.z);
  vec4 wy = ${p}_bs(k.w), dwy = ${p}_bsD(k.w);
  vec4 ha = vec4(${p}_elevTexel(i + vec2(-1.0, -1.0)), ${p}_elevTexel(i + vec2(0.0, -1.0)),
                 ${p}_elevTexel(i + vec2( 1.0, -1.0)), ${p}_elevTexel(i + vec2(2.0, -1.0)));
  vec4 hr = vec4(${p}_elevTexel(i + vec2(-1.0,  0.0)), ${p}_elevTexel(i + vec2(0.0,  0.0)),
                 ${p}_elevTexel(i + vec2( 1.0,  0.0)), ${p}_elevTexel(i + vec2(2.0,  0.0)));
  vec4 hc = vec4(${p}_elevTexel(i + vec2(-1.0,  1.0)), ${p}_elevTexel(i + vec2(0.0,  1.0)),
                 ${p}_elevTexel(i + vec2( 1.0,  1.0)), ${p}_elevTexel(i + vec2(2.0,  1.0)));
  vec4 hd = vec4(${p}_elevTexel(i + vec2(-1.0,  2.0)), ${p}_elevTexel(i + vec2(0.0,  2.0)),
                 ${p}_elevTexel(i + vec2( 1.0,  2.0)), ${p}_elevTexel(i + vec2(2.0,  2.0)));
  hb = ${p}_bilerp(hr.y, hr.z, hc.y, hc.z, k.zw);
  vec4 rowV = vec4(dot(ha, wx),  dot(hr, wx),  dot(hc, wx),  dot(hd, wx));
  vec4 rowD = vec4(dot(ha, dwx), dot(hr, dwx), dot(hc, dwx), dot(hd, dwx));
  grad = vec2(dot(rowD, wy), dot(rowV, dwy)) / (u${U}SpanM / 256.0);
  return dot(rowV, wy);
}
` : '';

  const extendedFn = includeExtended ? /* glsl */ `
/** 블록 **밖**은 같은 방위의 가장자리 값으로 잇습니다. */
float ${p}_elevationExtended(vec2 groundM) {
  return ${p}_elevationAt(${p}_clampGround(groundM));
}
` : '';

  return header + coreElev + bsplineBasis + bicubicFn + despikeFn + shoreFn + extendedFn;
}

/** 기본 접두사(`dem`) 판. 예전 그대로입니다. */
export const DEM_GLSL = demGlsl('dem');

/**
 * block×block 타일을 받아 **GPU 에서** 한 장으로 합칩니다.
 *
 * CPU 로 합치려면 PNG 디코더가 필요합니다. 대신 렌더 타깃에 타일을 그대로
 * 붙입니다 — 화소 대 화소 1:1 이라 값이 하나도 안 변합니다.
 *
 * ⚠ 붙일 때는 **반드시 NearestFilter** 입니다. 여기서 한 번이라도 리샘플되면
 * 고도가 흐려지고, 그건 해안선이 흐려진다는 뜻입니다. 완성된 텍스처도
 * NearestFilter 입니다 — 셰이더가 화소 넷을 각각 풀어 섞습니다(위 주석 참고).
 */
/**
 * 받아 둔 패치들.
 *
 * ⚠ 예전에는 **한 칸짜리** 캐시였습니다. 그때는 부르는 데가 하나뿐이라
 * 괜찮았지만, 이제 해수면이 성긴 물 마스크(60km)를 따로 씁니다 — 한 칸이면
 * 두 패치가 서로를 밀어내며 매 프레임 타일을 다시 받습니다. 그래서 작은
 * 키 맵으로 바꾸고 개수만 묶어 둡니다.
 */
/**
 * ⚠ **렌더러(GL 컨텍스트)마다 따로** 둡니다. 패치는 렌더 타깃 — GPU 에만 있는 화소라
 *   만든 컨텍스트 밖에서는 빈 텍스처입니다. 예전에는 모듈 하나에 공유해서
 *   (1) 카메라 화면의 씬이 하늘 탭이 만든 패치를 그대로 받아 빈 높이장을 그렸고,
 *   (2) 카메라를 닫을 때 `clearDemCache()` 가 하늘 탭이 쓰던 패치까지 지웠고,
 *   (3) 앱을 내렸다 올려 GL 컨텍스트가 새로 생기면 죽은 컨텍스트의 패치를 돌려받았습니다.
 *   셋 다 "지형이 사라진다" 로 보였습니다(§100).
 */
const caches = new Map<object, Map<string, DemPatch>>();
const CACHE_MAX = 4;

function cacheFor(renderer: object): Map<string, DemPatch> {
  let c = caches.get(renderer);
  if (!c) { c = new Map(); caches.set(renderer, c); }
  return c;
}

/**
 * 캐시를 버립니다. 렌더러를 주면 **그 렌더러의 것만**, 안 주면 전부(시험용).
 * 씬이 내려가거나 GL 컨텍스트를 새로 받을 때 그 렌더러 몫만 버립니다.
 */
export function clearDemCache(renderer?: object): void {
  const maps = renderer ? [caches.get(renderer)] : [...caches.values()];
  if (renderer) caches.delete(renderer); else caches.clear();
  for (const m of maps) {
    if (!m) continue;
    const all = [...m.values()];
    m.clear();
    // 죽은 컨텍스트에서는 지우기가 던질 수 있습니다 — 어차피 그 GL 자원은 사라졌습니다.
    all.forEach((p) => { try { p.dispose(); } catch { /* 이미 사라진 컨텍스트 */ } });
  }
}

/** 타일 묶음 한 장을 RGBA 로(앱은 네이티브, 웹은 캔버스). 줌이 낮지 않아 바다 마스크는 없음. */
export const stitchDemBlock = (signal?: AbortSignal): DemStitcher => async (zoom, originX, originY, block) => {
  const urls = await Promise.all(Array.from({ length: block * block }, (_, i) =>
    getDemTileUri(zoom, originX + (i % block), originY + Math.floor(i / block)).catch(() => null)));
  if (signal?.aborted) return null;
  if (isWebBrowserEnv()) return loadWebDemStitched(urls, block, zoom, computeConnectedSeaMask, signal);
  return hasNativeStitchDemTiles() ? nativeStitchDemTilesFromPathsAsync(block, zoom, urls.map((u) => u ?? '')) : null;
};

async function loadRingPatch(lat: number, lon: number, radiusM: number, renderer: THREE.WebGLRenderer, signal?: AbortSignal): Promise<DemPatch | null> {
  const zoom = demZoomForRadius(radiusM, lat);
  const t = lonLatToTileFloat(lon, lat, zoom);
  const { originX, originY } = pickBlockOrigin(t.x, t.y, DEM_RING_BLOCK);
  const key = `${zoom}/${originX}/${originY}/${DEM_RING_BLOCK}`, cache = cacheFor(renderer), hit = cache.get(key);
  if (hit) {
    moveObserver(hit, lat, lon);
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const r = await loadDemRing(lat, lon, zoom, stitchDemBlock(signal));
  if (!r || signal?.aborted) return null;
  const texture = createTerrariumDataTexture(r.rgba, DEM_TILE_SIZE_PX * r.block);
  const patch: DemPatch = {
    texture, originTileX: r.originX, originTileY: r.originY, zoom, blockTiles: r.block, tileSpanM: tileSpanMetres(zoom, lat),
    observerU: t.x - r.originX, observerV: t.y - r.originY, coverage: 1, hasSeaMask: false, rawRgba: r.rgba,
    dispose: () => { if (cache.get(key) === patch) cache.delete(key); patch.flattenedTexture?.dispose(); texture.dispose(); },
  };
  cache.set(key, patch);
  while (cache.size > CACHE_MAX) { const k0 = cache.keys().next().value as string; const o = cache.get(k0); cache.delete(k0); o?.dispose(); }
  return patch;
}

export async function loadDemPatch(
  lat: number,
  lon: number,
  radiusM: number,
  deps: {
    renderer: THREE.WebGLRenderer;
    /** 원격 PNG → THREE.Texture. RN 은 expo-three 의 loadTextureAsync. */
    loadTexture: (url: string) => Promise<THREE.Texture>;
    /**
     * URL 을 바꿔 끼우는 자리. 판정 하네스가 **미리 내려받은 로컬 타일**을
     * 쓰게 하려고 열어 둡니다 — 그래야 시험이 망 상태와 CORS 에 안 휘둘립니다.
     */
    tileUrl?: (z: number, x: number, y: number) => string;
    /** 타일 로컬 캐시/비동기 URI 리졸버 */
    tileUri?: (z: number, x: number, y: number) => Promise<string> | string;
    /** 블록 한 변의 타일 수 (홀수). 기본 `DEM_BLOCK_TILES`. */
    block?: number;
    /** 위치 변경·언마운트 시 진행 중인 타일 패치 중단 신호 */
    signal?: AbortSignal;
    /** 둘레에 한 단계 성긴 고리를 붙인 5×5 묶음으로(시험, `demRing.ts`) */
    ring?: boolean;
  },
): Promise<DemPatch | null> {
  if (deps.signal?.aborted) return null;
  if (deps.ring && !deps.block && !deps.tileUrl && !deps.tileUri) {
    const ringed = await loadRingPatch(lat, lon, radiusM, deps.renderer, deps.signal);
    if (ringed || deps.signal?.aborted) return ringed;
  }
  const block = oddBlock(deps.block ?? DEM_BLOCK_TILES);
  const zoom = demZoomForRadius(radiusM, lat, { block });
  const tileSpanM = tileSpanMetres(zoom, lat);
  const t = lonLatToTileFloat(lon, lat, zoom);
  const { originX, originY } = pickBlockOrigin(t.x, t.y, block);

  // 같은 블록이면 다시 받지 않습니다. 관측지가 한 타일 안에서 움직이는 동안
  // (걸어다니는 정도) 계속 재사용됩니다.
  const key = `${zoom}/${originX}/${originY}/${block}`;
  const cache = cacheFor(deps.renderer);
  const hit = cache.get(key);
  if (hit) {
    // 같은 객체를 돌려줍니다 (복사본이 아니라). 텍스처가 그대로이므로 호출부가
    // 유니폼을 다시 꽂을 필요가 없고, 객체 동일성으로 비교하는 쪽도 안 흔들립니다.
    hit.observerU = t.x - originX;
    hit.observerV = t.y - originY;
    // 방금 쓴 것을 맨 뒤로 — 아래에서 가장 오래된 것부터 버립니다.
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }

  const size = DEM_TILE_SIZE_PX * block;
  // 공개 자료로 대신 받은 타일은 못 받은 것으로 셈(부르는 쪽이 다시 받고, 캐시에 굳지 않음)
  const covered = (got: number): number => {
    let n = got;
    if (!deps.tileUrl && !deps.tileUri) for (let i = 0; i < block * block; i++) if (isDemStandIn(zoom, originX + (i % block), originY + Math.floor(i / block))) n--;
    return Math.max(0, n) / (block * block);
  };
  const keepStitched = (stitched: { rgba: Uint8Array; got: number; seaMask: Uint8Array | null }): DemPatch => {
    const hasSeaMask = Boolean(stitched.seaMask);
    if (stitched.seaMask) packSeaMaskIntoDemAlpha(stitched.rgba, stitched.seaMask, size);
    const dataTex = createTerrariumDataTexture(stitched.rgba, size);
    const patch: DemPatch = {
      texture: dataTex, originTileX: originX, originTileY: originY, zoom, blockTiles: block, tileSpanM,
      observerU: t.x - originX, observerV: t.y - originY, coverage: covered(stitched.got), hasSeaMask, rawRgba: stitched.rgba,
      dispose: () => { if (cache.get(key) === patch) cache.delete(key); patch.flattenedTexture?.dispose(); dataTex.dispose(); },
    };
    if (patch.coverage >= 1) {
      cache.set(key, patch);
      while (cache.size > CACHE_MAX) { const k0 = cache.keys().next().value as string; const o = cache.get(k0); cache.delete(k0); o?.dispose(); }
    }
    return patch;
  };
  // 먼 땅은 작은 바이너리 층이 있으면 그것으로(없으면 아래 PNG)
  const far = deps.tileUrl || deps.tileUri ? null : await loadFarDemBlock(zoom, originX, originY, block, computeConnectedSeaMask, deps.signal);
  if (deps.signal?.aborted) return null;
  if (far) return keepStitched(far);

  // block * block 개의 타일을 병렬(Promise.all)로 동시 로드하여 초기 기동 시간 단축
  const tileIndices: { dx: number; dy: number }[] = [];
  for (let dy = 0; dy < block; dy++) {
    for (let dx = 0; dx < block; dx++) {
      tileIndices.push({ dx, dy });
    }
  }

  const tFetch = perfStart('DEM', `loadTiles(z=${zoom}, ${block}x${block})`);
  const resolvedUrls = await Promise.all(
    tileIndices.map(async ({ dx, dy }) => {
      try {
        const tx = originX + dx;
        const ty = originY + dy;
        return deps.tileUrl
          ? deps.tileUrl(zoom, tx, ty)
          : deps.tileUri
          ? await deps.tileUri(zoom, tx, ty)
          : await getDemTileUri(zoom, tx, ty);
      } catch {
        return null;
      }
    }),
  );
  if (deps.signal?.aborted) return null;

  const canNativeStitch = !deps.tileUrl && hasNativeStitchDemTiles() && resolvedUrls.some((u) => typeof u === 'string' && u.startsWith('file://')) && resolvedUrls.every((u) => u === null || u.startsWith('file://'));
  const canWebStitch = !canNativeStitch && !deps.tileUrl && isWebBrowserEnv();
  if (canNativeStitch || canWebStitch) {
    const stitched = canNativeStitch
      ? await nativeStitchDemTilesFromPathsAsync(block, zoom, resolvedUrls.map((u) => u ?? ''))
      : await loadWebDemStitched(resolvedUrls, block, zoom, computeConnectedSeaMask, deps.signal);
    if (deps.signal?.aborted) return null;
    if (stitched && stitched.got > 0) {
      perfEnd(tFetch, `${canNativeStitch ? 'nativeStitch' : 'webCanvas'} got=${stitched.got}/${block * block}`);
      return keepStitched(stitched);
    }
    if (canWebStitch) { perfEnd(tFetch, 'webCanvas got=0'); return null; }
  }

  const tiles = await Promise.all(
    tileIndices.map(async ({ dx, dy }, idx) => {
      const url = resolvedUrls[idx];
      if (!url) return null;
      try {
        const tx = originX + dx;
        const ty = originY + dy;
        let tex: THREE.Texture;
        try {
          tex = await deps.loadTexture(url);
        } catch (err) {
          if (!deps.tileUrl && !deps.tileUri && url.startsWith('file://')) {
            await invalidateDemTileCache(zoom, tx, ty);
            const retryUrl = await getDemTileUri(zoom, tx, ty);
            tex = await deps.loadTexture(retryUrl);
          } else {
            throw err;
          }
        }
        // ⚠ 고도 자료입니다 — 색이 아닙니다. 감마를 걸면 안 됩니다.
        tex.colorSpace = THREE.NoColorSpace;
        tex.minFilter = THREE.NearestFilter;
        tex.magFilter = THREE.NearestFilter;
        tex.generateMipmaps = false;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.flipY = false;
        tex.needsUpdate = true;
        return tex;
      } catch {
        return null;
      }
    }),
  );
  if (deps.signal?.aborted) {
    tiles.forEach((x) => x?.dispose());
    return null;
  }
  const got = tiles.filter((x) => x !== null).length;
  perfEnd(tFetch, `got=${got}/${block * block}`);
  if (got === 0) return null;

  // ⚠ NearestFilter — 화소 중심을 찍으면 그 화소만 오게 합니다. 쌍선형은 셰이더가
  //   **푼 뒤에** 합니다(dem_elevation). 하드웨어가 채널을 섞으면 휴대폰의 fp16
  //   표본에서 바닷가에 ±16m 가시가 섭니다.
  const target = new THREE.WebGLRenderTarget(size, size, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: false,
    stencilBuffer: false,
  });
  target.texture.colorSpace = THREE.NoColorSpace;
  target.texture.generateMipmaps = false;
  target.texture.wrapS = THREE.ClampToEdgeWrapping;
  target.texture.wrapT = THREE.ClampToEdgeWrapping;

  const scene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(0, block, block, 0, -1, 1);
  tiles.forEach((tex, i) => {
    if (!tex) return;
    const dx = i % block;
    const dy = Math.floor(i / block);
    const quad = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: tex, depthTest: false }),
    );
    // ⚠ 뒤집지 않습니다. 이 텍스처의 v 는 `dem_uv` 의 약속대로 **남쪽으로**
    // 증가해야 합니다(= 타일 y 방향). 카메라 아래쪽이 y=0 → v=0 이고,
    // flipY=false 라 판 아래쪽(uv v=0)이 PNG 첫 줄(북쪽)이므로, 타일 dy 를
    // 그대로 y=dy+0.5 에 놓으면 v = 블록내y / block 이 됩니다.
    // (한 번 뒤집었다가 타일 줄이 통째로 뒤바뀌어 최대 137m 틀렸습니다.)
    quad.position.set(dx + 0.5, dy + 0.5, 0);
    scene.add(quad);
  });

  const prevTarget = deps.renderer.getRenderTarget(), prevCol = new THREE.Color(), prevA = deps.renderer.getClearAlpha();
  deps.renderer.getClearColor(prevCol); deps.renderer.setRenderTarget(target);
  deps.renderer.setClearColor(new THREE.Color(128 / 255, 0, 0), 0); deps.renderer.clear(true, false, false); deps.renderer.render(scene, cam); deps.renderer.setClearColor(prevCol, prevA);
  const seaRes = buildConnectedSeaAlpha(deps.renderer, target, size, zoom);
  deps.renderer.setRenderTarget(prevTarget);

  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.geometry) m.geometry.dispose();
    if (m.material) (m.material as THREE.Material).dispose();
  });
  // 합치고 나면 원본 타일은 필요 없습니다 — 화소는 렌더 타깃(또는 알파 패킹 DataTexture)에 들어갔습니다.
  tiles.forEach((x) => x?.dispose());
  if (seaRes.dataTex) target.dispose();

  const patch: DemPatch = {
    texture: seaRes.dataTex ?? target.texture,
    originTileX: originX,
    originTileY: originY,
    zoom,
    blockTiles: block,
    tileSpanM,
    observerU: t.x - originX,
    observerV: t.y - originY,
    coverage: covered(got),
    hasSeaMask: seaRes.hasSeaMask,
    rawRgba: seaRes.rawRgba,
    target: seaRes.dataTex ? undefined : target,
    dispose: () => {
      if (cache.get(key) === patch) cache.delete(key);
      patch.flattenedTexture?.dispose();
      if (seaRes.dataTex) seaRes.dataTex.dispose();
      else target.dispose();
    },
  };
  if (patch.coverage >= 1) {
    cache.set(key, patch);
    while (cache.size > CACHE_MAX) { const k0 = cache.keys().next().value as string; const o = cache.get(k0); cache.delete(k0); o?.dispose(); }
  }
  return patch;
}

const SEA_MASK_MAX_ZOOM = 10;
const SEA_FLOOD_MAX_ELEV_M = 0.05;
const SEA_BORDER_MIN_DEPTH_M = -2.0;
const SEA_ENCLOSED_MIN_DEPTH_M = -15.0;
const SEA_ENCLOSED_MIN_PIXELS = 400;

function decodeTerrariumPixel(rgba: Uint8Array, idx4: number): number | null {
  const a = rgba[idx4 + 3];
  const r = rgba[idx4];
  const g = rgba[idx4 + 1];
  const b = rgba[idx4 + 2];
  // 결측 타일(알파 0)이나 클리어된 빈 화소(-32768m)는 통과 불가로 막아 가짜 외해 시드를 차단합니다.
  if (a < 128 || (r === 0 && g === 0 && b === 0)) return null;
  return r * 256 + g + b / 256 - 32768;
}

function dilateMask3x3(src: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(src.length);
  for (let y = 0; y < size; y++) {
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(size - 1, y + 1);
    for (let x = 0; x < size; x++) {
      if (src[y * size + x] > 0) {
        out[y * size + x] = 255;
        continue;
      }
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(size - 1, x + 1);
      let hit = false;
      for (let ny = y0; ny <= y1 && !hit; ny++) {
        const row = ny * size;
        for (let nx = x0; nx <= x1; nx++) {
          if (src[row + nx] > 0) {
            hit = true;
            break;
          }
        }
      }
      if (hit) out[y * size + x] = 255;
    }
  }
  return out;
}

/**
 * Terrarium RGBA 렌더 타깃 화소에서 외해와 연결된 바다 영역 마스크(0/255)를 계산합니다.
 *
 * 저줌 광역 패치(줌 ≤ 10)는 해저 수심(GEBCO 음수 고도)을 포함하므로, 고도 0.05m 이하
 * 연결 요소를 BFS 로 묶어 패치 외곽에 닿는 심해(≤ -2m) 또는 깊은 내해만 바다(255)로 두고,
 * 고립된 내륙 0m 저지대·간척지는 0 으로 남깁니다. 고해상도 해안선 경계가 잘리지 않게 1 texel 만 팽창합니다.
 */
export function computeConnectedSeaMask(rgba: Uint8Array, size: number): Uint8Array | null {
  if (size <= 0 || rgba.length < size * size * 4) return null;
  const nativeMask = nativeConnectedSeaMaskSync(rgba, size);
  if (nativeMask) return nativeMask;
  const total = size * size;
  const passable = new Uint8Array(total);
  let validCount = 0;
  for (let i = 0; i < total; i++) {
    const elev = decodeTerrariumPixel(rgba, i * 4);
    if (elev === null) continue;
    validCount++;
    if (elev <= SEA_FLOOD_MAX_ELEV_M) passable[i] = 1;
  }
  if (validCount === 0) return null;

  const visited = new Uint8Array(total);
  const sea = new Uint8Array(total);
  const queue = new Int32Array(total);
  const component = new Int32Array(total);
  let hasAnySea = false;

  for (let start = 0; start < total; start++) {
    if (passable[start] === 0 || visited[start] === 1) continue;
    visited[start] = 1;
    let head = 0;
    let tail = 0;
    let compLen = 0;
    let touchesBorder = false;
    let minElev = Infinity;
    queue[tail++] = start;

    while (head < tail) {
      const curr = queue[head++];
      component[compLen++] = curr;
      const elev = rgba[curr * 4] * 256 + rgba[curr * 4 + 1] + rgba[curr * 4 + 2] / 256 - 32768;
      if (elev < minElev) minElev = elev;

      const x = curr % size;
      const y = (curr / size) | 0;
      if (x === 0 || x === size - 1 || y === 0 || y === size - 1) touchesBorder = true;

      if (x > 0) {
        const n = curr - 1;
        if (passable[n] && !visited[n]) { visited[n] = 1; queue[tail++] = n; }
      }
      if (x + 1 < size) {
        const n = curr + 1;
        if (passable[n] && !visited[n]) { visited[n] = 1; queue[tail++] = n; }
      }
      if (y > 0) {
        const n = curr - size;
        if (passable[n] && !visited[n]) { visited[n] = 1; queue[tail++] = n; }
      }
      if (y + 1 < size) {
        const n = curr + size;
        if (passable[n] && !visited[n]) { visited[n] = 1; queue[tail++] = n; }
      }
    }

    const isOcean =
      (touchesBorder && minElev <= SEA_BORDER_MIN_DEPTH_M) ||
      (compLen >= SEA_ENCLOSED_MIN_PIXELS && minElev <= SEA_ENCLOSED_MIN_DEPTH_M);
    if (!isOcean) continue;

    hasAnySea = true;
    for (let k = 0; k < compLen; k++) sea[component[k]] = 255;
  }

  return hasAnySea ? dilateMask3x3(sea, size) : sea;
}

/**
 * 외해 연결 바다 마스크(1칸 추가 팽창)를 Terrarium RGBA 버퍼의 알파 채널에 패킹합니다.
 *   0   = 결측 타일(invalid)
 *   160 = 유효·내륙 (0.627: step(0.5, a)=1 유지, step(0.8, a)=0)
 *   255 = 유효·외해 바다 (1.0: step(0.5, a)=1, step(0.8, a)=1)
 */
function packSeaMaskIntoDemAlpha(rgba: Uint8Array, mask: Uint8Array, size: number): void {
  const expanded = dilateMask3x3(mask, size);
  const total = size * size;
  for (let i = 0; i < total; i++) {
    const o = i * 4;
    if (rgba[o + 3] >= 128) {
      rgba[o + 3] = expanded[i] > 0 ? 255 : 160;
    }
  }
}

function buildConnectedSeaAlpha(
  renderer: THREE.WebGLRenderer,
  target: THREE.WebGLRenderTarget,
  size: number,
  zoom: number,
): { hasSeaMask: boolean; dataTex?: THREE.DataTexture; rawRgba?: Uint8Array } {
  if (zoom > SEA_MASK_MAX_ZOOM || typeof renderer.readRenderTargetPixels !== 'function') {
    return { hasSeaMask: false };
  }
  const tSea = perfStart('DEM', `readPixels+seaBFS(z=${zoom}, ${size}x${size})`);
  const rgba = new Uint8Array(size * size * 4);
  try {
    renderer.readRenderTargetPixels(target, 0, 0, size, size, rgba);
  } catch {
    perfEnd(tSea, 'readFailed');
    return { hasSeaMask: false };
  }
  const mask = computeConnectedSeaMask(rgba, size);
  perfEnd(tSea, mask ? 'ok' : 'null');
  if (!mask) return { hasSeaMask: false, rawRgba: rgba };
  packSeaMaskIntoDemAlpha(rgba, mask, size);
  return { hasSeaMask: true, dataTex: createTerrariumDataTexture(rgba, size), rawRgba: rgba };
}

/**
 * 눈이 (lat, lon) 으로 옮겨 갔을 때, 재질이 쓰는 패치의 눈 좌표(`u{Prefix}Obs`)를 그 자리로 옮깁니다(연속 이동 조이스틱 2단계).
 * 패치의 `observerU/V` 도 같이 고쳐서(`moveObserver`), 고르기 · 땅 프로필 같은 CPU 쪽 읽기가 같은 눈을 봅니다.
 * 패치마다 줌이 달라(촘촘한 것 13, 성긴 것 9 …) 접두사별로 따로 부릅니다.
 */
export function setDemObserver(
  uniforms: Record<string, { value: unknown }>,
  prefix: string,
  patch: DemPatch | null | undefined,
  lat: number,
  lon: number,
): void {
  if (!patch) return;
  const o = moveObserver(patch, lat, lon);
  const U = prefix.charAt(0).toUpperCase() + prefix.slice(1);
  const v = uniforms[`u${U}Obs`]?.value as THREE.Vector2 | undefined;
  if (v && typeof v.set === 'function') v.set(o.u, o.v);
}

/** `demGlsl(prefix)` 가 기대하는 유니폼을 만듭니다 (기본 접두사 `dem`). */
export function makeDemUniforms(
  patch: DemPatch | null,
  prefix: string = 'dem',
): Record<string, { value: unknown }> {
  const block = patch?.blockTiles ?? DEM_BLOCK_TILES;
  const U = prefix.charAt(0).toUpperCase() + prefix.slice(1);
  return {
    [`u${U}Tex`]: { value: patch?.texture ?? null },
    [`u${U}Obs`]: {
      value: new THREE.Vector2(
        patch?.observerU ?? block / 2,
        patch?.observerV ?? block / 2,
      ),
    },
    [`u${U}SpanM`]: { value: patch?.tileSpanM ?? 1 },
    [`u${U}Block`]: { value: block },
    [`u${U}Valid`]: { value: patch ? 1 : 0 },
    [`u${U}Despike`]: { value: 0 },
    [`u${U}SeaValid`]: { value: patch?.hasSeaMask ? 1 : 0 },
  };
}
