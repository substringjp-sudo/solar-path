/**
 * SceneComposer.ts
 *
 * **층마다 다른 해상도로 그려서 합성합니다.**
 *
 * ## 왜
 *
 * 배율 훑기(`tools/shader-preview/build-scale-sweep.js`)에서 나온 결론:
 * 내부 렌더 해상도를 절반으로 낮추면 구름 덱의 잔 파편이 읽히는 덩어리로
 * 뭉치고(경계밀도 3.26% → 2.42%), **예보 운량은 ±0.05%p 안에서 보존**
 * 됩니다. 게다가 프래그먼트 부하가 1/4입니다.
 *
 * 그런데 화면 전체를 낮추면 **별이 대가를 치릅니다.** 별은 8,355개의 점
 * 광원이라 픽셀이 줄면 흐려지고 화면을 돌릴 때 깜빡입니다.
 *
 * 다행히 낮춰야 할 것과 지켜야 할 것이 깔끔하게 갈립니다:
 *
 *   낮춰도 되는 것   스카이돔, 구름 덱      — 크고 부드러운 것
 *   지켜야 할 것     별·은하수·태양·달·지형·빌보드 — 작고 날카로운 것
 *
 * ## 왜 이 네 층인가
 *
 * 씬은 깊이 버퍼가 아니라 **renderOrder(화가 알고리즘)** 로 쌓입니다.
 * 그 순서를 그대로 지켜야 하므로 부드러운 것과 날카로운 것이 번갈아
 * 나옵니다 — 별은 하늘 위·구름 아래니까요. 그래서 두 덩어리가 아니라
 * 네 층입니다:
 *
 *   1 SOFT_SKY    스카이돔                    저해상도 (불투명)
 *   2 MID         은하수·별·지면·지형·태양     원해상도
 *   3 SOFT_CLOUD  구름 덱                     저해상도 (투명)
 *   4 FRONT       빌보드·천체경로·달           원해상도
 *
 * ⚠ **실제 합성 순서는 위 목록과 다릅니다**(§94). 산 능선이 구름 앞을 가리게
 *   하려고 구름을 MID **앞에** 얹도록 바뀌었는데(하늘 → 구름 → MID → FRONT), 그러면서
 *   MID 에 있던 해·달·별이 구름 위로 올라갔습니다. 그래서 천체만 따로
 *   `LAYER_CELESTIAL`(5)로 떼어 하늘과 구름 사이에 그립니다:
 *
 *     하늘 → 천체(해·달·별·은하수) → 구름 → MID(지면·지형) → FRONT
 *
 * **빌보드는 일부러 원해상도에 둡니다.** 잔 파편을 만드는 것은 덱의 문턱
 * 절단이지 빌보드가 아니고, 빌보드는 `depthTest: true`라 지형과 깊이
 * 비교를 합니다 — 별도 버퍼로 빼면 그 깊이 정보를 잃습니다. 덱과 스카이돔은
 * 둘 다 `depthTest: false`라 이 문제가 없습니다.
 *
 * ## 알파 합성
 *
 * 구름을 투명 버퍼에 그린 뒤 화면에 얹으려면 **알파가 제대로 쌓여야**
 * 합니다. Three의 기본 NormalBlending은 색만 맞고 알파는
 * `a_src·a_src + (1−a_src)·a_dst` 로 틀립니다. 알파 쪽만 `(One,
 * OneMinusSrcAlpha)` 로 바꾸면 색은 미리곱해진(premultiplied) 형태로,
 * 알파는 올바른 누적으로 쌓입니다. 그래서 합성 패스는 미리곱 over
 * `(One, OneMinusSrcAlpha)` 를 씁니다.
 *
 * 기본 프레임버퍼에 직접 그릴 때는 목적지 알파가 무시되므로, 이 설정은
 * 합성을 안 쓰는 경로에서도 동작이 같습니다.
 */
import * as THREE from 'three';
import { isNativeBakeGenStale, nativeCanvasResolveAccum, nativeCanvasSkyPost } from '../../../modules/native-bake';
import {
  compileSingleMaterial,
  createStaggeredShaderCompiler,
  isMaterialCompiled,
} from '../../utils/perf/staggeredShaderCompiler';
/** 저해상도 · 불투명 배경 */
export const LAYER_SOFT_SKY = 1;
/** 원해상도 · 구름 아래 (별·은하수·지형·태양) */
export const LAYER_MID = 2;
/** 저해상도 · 투명 (구름 덱) */
export const LAYER_SOFT_CLOUD = 3;
/** 원해상도 · 구름 위 (빌보드·경로·달) */
export const LAYER_FRONT = 4;
/**
 * 원해상도 · **구름 아래** 천체 (해·달·별·은하수) — §94.
 *
 * 저해상도 경로는 하늘 → 구름 → MID 순서로 합성합니다(산이 구름 앞을 가리도록). 그런데
 * 해·달·별도 MID 에 있어서 **구름 위에** 그려졌습니다 — 흐린 새벽 해가 불투명한 구름(τ > 40)
 * 을 뚫고 보이고, 달이 구름 앞에 떴습니다. 천체는 하늘 바로 다음, 구름 전에 그립니다.
 * 한 번에 그리는 경로(배율 1)는 renderOrder(해 −0.55 · 별 −0.5 < 구름 0)가 이미 그 순서입니다.
 */
export const LAYER_CELESTIAL = 5;
/**
 * 저해상도 · 투명 · **산 다음** — 발밑 운해와 구름 속 안개(§96, `CloudSlab.meshBelow`).
 *
 * 구름을 산 앞에 얹으면(하늘 → 구름 → 산) 하늘 구름은 산 뒤로 잘 가지만 발밑 운해를 지형
 * 격자가 통째로 덮습니다. 산 뒤에 얹으면 반대입니다. 그래서 관측자 아래 층만 따로 떼어 산
 * 다음에 얹습니다 — 먼 골짜기 앞의 운해는 보이고, 가까운 사면은 슬랩의 DEM 가림(§83)이 비웁니다.
 */
export const LAYER_SOFT_CLOUD_BELOW = 6;
/**
 * **지형 거리 판** (§117) — 지형의 쌍둥이 메시(`TerrainField.distMesh`)만 여기 둡니다. 합성기가 구름 해상도로
 * 따로 그려, 화소마다 "눈에서 지형까지 거리(km)" 를 `TERRAIN_DIST_GLSL` 로 적습니다. 구름 슬랩은 그 값과 층마다
 * 구름까지 거리를 견줘 스스로 가립니다 — 그리는 순서로 겹침을 흉내 낼 필요가 없어집니다(§94·§96·§116 대체).
 * 화면에 직접 그려지면 안 되므로 어떤 합성 패스에도 이 층은 켜지 않습니다.
 */
export const LAYER_TERRAIN_DIST = 7;
/**
 * **지형 빛 판** (§129) — 볼륨 하늘이 켜졌을 때만 씁니다. 지형의 쌍둥이 메시(`TerrainField.litMesh`)가 화소마다
 * 알베도(선형 rgb)와 햇빛 몫(a = ndl × 산·구름 그림자)을 적고, 볼륨 하늘(takram)이 그 위에 해·하늘 조도와 대기 원근,
 * 하늘과 같은 노출·표시 곡선을 입혀 지형 화소를 통째로 칠합니다. 거리 판처럼 화면에 직접 그리지 않습니다.
 */
export const LAYER_TERRAIN_LIT = 8;

import {
  TERRAIN_DIST_GLSL,
  BLIT_VERT,
  makeBlitFrag,
  makeExtMaskFrag,
  makeExtFrontFrag,
  makeUpscaleFrag,
  BRIGHT_FRAG,
  BLUR_FRAG,
  RAY_FRAG,
  BLOOM_COMPOSITE_FRAG,
  PIXEL_COPY_FRAG,
  FXAA_FRAG,
  ACCUM_BLEND_FRAG,
  ACCUM_RESOLVE_FRAG,
} from './SceneComposerShaders';
export { TERRAIN_DIST_GLSL };

/**
 * 저해상도 배율의 기본값.
 *
 * 배율 훑기에서 고른 값입니다 (기준 폰 23.2 px/°):
 *
 *   ×1    23.2 px/°   경계밀도 3.26%   잔 파편이 흩뿌려짐
 *   ×2    11.6 px/°   경계밀도 2.42%   덩어리로 읽힘, 형태는 살아 있음  ← 채택
 *   ×3     7.7 px/°   경계밀도 2.19%   더 회화적이나 파란 틈이 무뎌짐
 *   ×4     5.8 px/°   경계밀도 1.85%   뭉갬
 */
export const DEFAULT_SOFT_SCALE = 2;

/**
 * **Catmull-Rom 재구성 (5탭)** — 저해상도 버퍼를 원해상도로 늘릴 때 씁니다.
 *
 * 왜 필요한가: 하늘과 구름은 절반 해상도로 그린 뒤 확대합니다. 그동안
 * 확대는 `texture2D` 한 번, 곧 **이중선형**이었습니다. 2배 확대에서
 * 이중선형은 삼각형 커널이라 원본에 있던 잔결을 그대로 뭉갭니다.
 *
 * 재봤습니다 (`build-app-vs-harness.js`, 세부 = 이웃 화소 밝기차 평균):
 *
 *   태양   원해상도   절반+이중선형   손실
 *    +25°    1.419        0.987       -30%
 *     +2°    1.834        1.355       -26%
 *      0°    2.145        1.532       -29%
 *     -3°    2.156        1.511       -30%
 *
 * 색·휘도·채도는 소수점까지 같았습니다. 앱 그림이 하네스 그림과 다른 것은
 * **오직 이 선명도 손실**이었습니다 (블룸·박명광선·디더는 거의 무해).
 *
 * Catmull-Rom 은 음의 로브가 있어 가장자리를 되살립니다. 5탭 근사는
 * 4×4 바이큐빅의 모서리 넷을 버리고 남은 무게로 정규화한 것으로,
 * 게임 엔진의 TAA 업스케일러가 쓰는 표준형입니다.
 *
 * ⚠ **highp 가 필요합니다.** 좌표 계산이 텍셀 단위(수백)로 올라가는데
 * mediump 는 그 크기에서 해상도가 0.5 텍셀이라 `floor(p - 0.5)` 가
 * 깨집니다.
 *
 * ⚠ 음의 로브 때문에 결과가 음수가 될 수 있습니다. 구름 버퍼는 **미리곱된**
 * 알파라 음수 알파가 그대로 합성에 들어가면 검은 테가 생깁니다. 0으로
 * 잘라 내보냅니다.
 */
const CATMULL_GLSL = `
uniform float uCatmull;   // 0 이면 이중선형 — 하네스가 기준선을 재는 스위치
vec4 catmullRom(sampler2D tex, vec2 uv, vec2 texSize){
  if (uCatmull < 0.5) return max(vec4(0.0), texture2D(tex, uv));
  vec2 samplePos = uv * texSize;
  vec2 texPos1 = floor(samplePos - 0.5) + 0.5;
  vec2 f = samplePos - texPos1;

  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);

  vec2 w12 = w1 + w2;
  vec2 off12 = w2 / w12;

  vec2 p0  = (texPos1 - 1.0) / texSize;
  vec2 p3  = (texPos1 + 2.0) / texSize;
  vec2 p12 = (texPos1 + off12) / texSize;

  vec4 acc = vec4(0.0);
  float wsum = 0.0;
  float wa = w12.x * w0.y;  acc += texture2D(tex, vec2(p12.x, p0.y))  * wa; wsum += wa;
  float wb = w0.x  * w12.y; acc += texture2D(tex, vec2(p0.x,  p12.y)) * wb; wsum += wb;
  float wc = w12.x * w12.y; acc += texture2D(tex, vec2(p12.x, p12.y)) * wc; wsum += wc;
  float wd = w3.x  * w12.y; acc += texture2D(tex, vec2(p3.x,  p12.y)) * wd; wsum += wd;
  float we = w12.x * w3.y;  acc += texture2D(tex, vec2(p12.x, p3.y))  * we; wsum += we;

  return max(vec4(0.0), acc / max(1e-4, wsum));
}
`;

/**
 * §140 볼륨 하늘 **알갱이 지우기** — 알파(구름 불투명도)·색 경계를 지키는 3×3 양방향 필터(저해상도 텍셀 격자에서, 표본 위치까지의 거리로 가중).
 * 알갱이(§135 ②)는 행진 잡음이 아니라 모양 잡음의 고주파 구조가 화소 하나 간격으로 찍힌 것이라, 프레임 누적·시간 해상·행진 간격·가루·투과항
 * 어느 것으로도 안 사라지고(하네스 ablation, §140), 이웃 평균으로만 가라앉습니다. 구름 가장자리(알파 차 큼)와 밝기 경계(색 차 큼)는 섞지 않습니다.
 * uDenoise 0 이면 캣멀롬 그대로(하늘돔 버퍼·하네스 기준선).
 */
const DENOISE_GLSL = `
uniform float uDenoise;
vec4 skyDenoise(sampler2D tex, vec2 uv, vec2 texSize){
  if (uDenoise < 0.5) return catmullRom(tex, uv, texSize);
  vec2 p = uv * texSize - 0.5;
  vec2 i0 = floor(p + 0.5);                 // 가장 가까운 텍셀
  vec4 c0 = texture2D(tex, (i0 + 0.5) / texSize);
  vec4 acc = vec4(0.0); float wsum = 0.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 ij = i0 + vec2(float(i), float(j));
    vec4 s = texture2D(tex, (ij + 0.5) / texSize);
    vec2 d = ij - p;                           // 표본 위치까지의 거리(텍셀)
    float da = s.a - c0.a, dc = length(s.rgb - c0.rgb);
    float w = exp(-dot(d, d) * 0.7) * exp(-da * da * 22.0) * exp(-dc * dc * 35.0);
    acc += s * w; wsum += w;
  }
  return max(vec4(0.0), acc / max(1e-4, wsum));
}
`;

const BLIT_FRAG = makeBlitFrag(CATMULL_GLSL);
const EXT_MASK_FRAG = makeExtMaskFrag(CATMULL_GLSL, DENOISE_GLSL);
const EXT_FRONT_FRAG = makeExtFrontFrag(CATMULL_GLSL, DENOISE_GLSL);
const UPSCALE_FRAG = makeUpscaleFrag(CATMULL_GLSL, DENOISE_GLSL);

/** 블룸 설정. `strength: 0`이면 체인 전체를 건너뜁니다. */
export interface BloomConfig {
  /** 더할 세기. 0 = 끔 */
  strength: number;
  /** 이 밝기를 넘는 부분만 번집니다 (0~1, 톤매핑 뒤 기준) */
  threshold: number;
  /** 문턱 전이 폭. 0이면 경계에서 깜빡입니다 */
  knee: number;
  /** 블룸 버퍼를 화면의 몇 분의 1로 잡을 것인가 */
  scale: number;
}

export const DEFAULT_BLOOM: BloomConfig = {
  // 세기·문턱을 함께 훑어서 골랐습니다(`build-bloom-sweep.js`, 태양 +2°).
  //
  // ⚠ **대기 흡수를 고친 뒤 다시 골랐습니다.** 시선 경로 오존과 고도별
  // 주변광이 들어오면서 하늘이 더 밝고 **평평해졌습니다** — 포화가 2.99%에서
  // 0.12%로 떨어진 대신 하위10이 129에서 147로 올라갔습니다. 그러면 화면
  // 대부분이 옛 문턱(0.72) 바로 아래에 몰려서, 블룸이 밝은 곳만 고르지
  // 못하고 통째로 들어올립니다 (선택도 23배 → 6배).
  //
  // 문턱을 0.88로 올려 다시 정말 밝은 것만 걸리게 했습니다. 태양 +2°에서
  // 세기 0.5일 때 상위10 +9.9 / 하위10 +0.8 / 포화 4.3% — 옛 하늘에서
  // 고른 지점과 같은 거래입니다.
  //
  // ⚠ 이 문턱은 **표시 공간**의 값입니다. 톤매핑을 바꾸면 같은 복사휘도가
  // 다른 표시값이 되므로 반드시 같이 옮겨야 합니다 — ACES(노출0.62)의
  // 0.88 은 AgX(노출0.90)에서 0.764 입니다. 42절에서 AgX 로 갈면서 이걸
  // 안 옮겼더니 블룸이 전 장면에서 한 번도 안 걸렸습니다(포화 0%).
  // (AgX 는 되돌렸으므로 값은 0.88 로 돌아왔습니다.)
  strength: 0.5,
  threshold: 0.88,
  knee: 0.22,
  scale: 4,
};

/**
 * 박명광선 설정. `strength: 0`이면 방사형 블러 패스를 건너뜁니다.
 *
 * 이 효과는 **태양이 화면 안(또는 근처)에 있고 충분히 높을 때만** 켜집니다.
 * 그 판정은 설정이 아니라 `render`가 매 프레임 카메라를 보고 합니다 —
 * 호출자가 잊어버릴 수 있는 것을 설정으로 두면 언젠가 잊습니다.
 */
export interface GodRayConfig {
  /** 더할 세기. 0 = 끔 */
  strength: number;
  /** 표본을 태양 쪽으로 얼마나 당길 것인가 (0~1). 광선의 길이입니다. */
  density: number;
  /** 표본마다 줄어드는 비율. 1에 가까울수록 멀리까지 뻗습니다. */
  decay: number;
  /** 태양에서 이 거리(화면 높이 기준)까지는 온전히 기여합니다 */
  maskInner: number;
  /** 이 거리를 넘으면 기여가 0 — 달·반대편 노을을 끌어오지 않게 합니다 */
  maskOuter: number;
}

export const DEFAULT_GOD_RAYS: GodRayConfig = {
  // 세기를 훑어서 골랐습니다(`build-godray-sweep.js`, 태양 +2°).
  // 이방성 1.129 → 1.144(0.2) → 1.148(0.35) → 1.153(0.5),
  // 포화 2.40% → 1.94% → 1.73% → 1.65%.
  // 0.35 위로는 이방성이 거의 안 오르는데 하늘 전체가 눈에 띄게 죽습니다
  // (중앙 190.3 → 188.8). 0.35가 그 무릎입니다.
  strength: 0.35,
  density: 0.6,
  decay: 0.94,
  maskInner: 0.12,
  maskOuter: 0.55,
};

/**
 * 광선이 사는 태양 고도 구간.
 *
 * 이름 그대로 **박명**광선입니다. 해가 낮을 때 대기를 길게 통과한 빛이
 * 구름에 잘려 생기는 현상이고, 그때만 살아 있어야 합니다. 측정도 같은
 * 말을 했습니다 — 태양이 6° 위로 올라가면 그늘 지도가 태양 둘레를 통째로
 * 덮어 광선이 아니라 **어두운 비네팅**이 되고, 화면에 고리 자국이 남습니다
 * (`build-godray-sweep.js`의 고도 훑기).
 *
 * 네 점 모두 램프로 넘깁니다. 문턱으로 자르면 시각이 흐를 때 광선이 한
 * 프레임에 툭 나타나거나 사라집니다.
 */
const RAY_ALT_OFF = -8;
const RAY_ALT_FULL = -2;
const RAY_ALT_HIGH_FULL = 6;
const RAY_ALT_HIGH_OFF = 12;

/**
 * 태양이 화면 밖으로 나가도 광선은 남습니다 — 실제로 화면 밖 태양의 광선이
 * 가장 흔한 구도입니다. 다만 무한정 두면 태양이 등 뒤로 갈 때까지 남으므로,
 * NDC로 이만큼 벗어나는 동안 잦아들게 합니다 (1.0 = 반화면).
 */
const RAY_OFFSCREEN_MARGIN = 1.0;

/**
 * 디더 세기 (1/255 단위). 1이면 ±0.5단계 — 밴딩을 흩기에는 충분하고
 * 잡음으로 보이기에는 모자란 크기입니다.
 */
export const DEFAULT_DITHER = 1;

/** 0~1 구간으로 부드럽게 올리는 램프. 문턱으로 자르면 툭 튑니다. */
function ramp(x: number, edge0: number, edge1: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export interface SceneComposerHandle {
  /** 저해상도 배율. 1이면 합성을 건너뛰고 한 번에 그립니다. */
  softScale: number;
  setSoftScale: (s: number) => void;
  /** 화면 크기가 바뀌면 호출 — 렌더 타깃을 다시 만듭니다. */
  setSize: (width: number, height: number) => void;
  /**
   * 도트 모드(§97). `rows` 는 내부 세로 화소 수 — 0 이면 끕니다. 화면에는 최근접으로 늘립니다.
   */
  setPixelArt: (rows: number) => void;
  /** 실제로 그리는 내부 크기 — 도트 모드면 화면보다 작습니다. 구름 슬랩 해상도가 이걸 씁니다. */
  renderSize: () => { width: number; height: number };
  /** 이번 설정에서 저해상도 층 경로를 쓰는가 — 구름 슬랩 해상도를 고를 때 씁니다. */
  softActive: () => boolean;
  render: (renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) => void;
  /**
   * §117 — 지형 거리 판을 켭니다. 켜면 매 프레임 `LAYER_TERRAIN_DIST` 를 원해상도로 그리고, 구름을
   * 지형 **다음에** 한 번 얹습니다(하늘 → 천체 → 지형 → 구름 → 앞). 구름 슬랩에는
   * `terrainDistanceTexture()` 를 넘겨 스스로 가리게 해야 합니다. 끄면 예전 순서(§94·§96) 그대로입니다.
   */
  setTerrainDistance: (on: boolean) => void;
  /**
   * §126.7 — 하늘 층을 밖에서 그린 텍스처(takram 볼륨 하늘+구름, **선형** 색 — 합성기가 sRGB 로 부호화, §127)로 바꿉니다. null 이면 하늘돔.
   * 켜져 있으면 LAYER_SOFT_SKY 를 그리지 않고 이 텍스처를 배경으로 깝니다(구름 슬랩 층은 호출자가 숨깁니다).
   */
  setExternalSky: (tex: THREE.Texture | null) => void;
  /**
   * §127 지형 거리 판을 **지금** 그립니다(합성 전에 다른 패스가 같은 프레임의 판을 읽어야 할 때 — 볼륨 하늘의 구름
   * 행진). 그린 프레임에는 `render` 가 다시 그리지 않습니다. 지형 거리 판이 꺼져 있으면 아무것도 안 합니다.
   * `cacheKey` 가 직전 프레임과 같으면(시선·태양·지형이 안 바뀜) FBO 재렌더를 건너뛰고 기존 버퍼를 재사용합니다.
   */
  prepareTerrainDistance: (renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, cacheKey?: string) => boolean;
  /** 카메라 드래그·슬라이더 조작 중 고비용 필터(9탭 양방향 디노이즈·캣멀롬·박명광선)를 잠시 우회합니다. */
  setInteracting?: (active: boolean) => void;
  /** 지형 거리 판의 텍스처(원해상도 — 구름 슬랩은 제 화소 가운데를 정규화 좌표로 읽습니다). */
  terrainDistanceTexture: () => THREE.Texture;
  /**
   * §129 지형 빛 판(`LAYER_TERRAIN_LIT`)을 거리 판과 함께 그립니다 — 볼륨 하늘이 지형 화소를 칠할 때만 켭니다.
   * 거리 판이 켜져 있어야 그려집니다.
   */
  setTerrainLit: (on: boolean) => void;
  /** §140 볼륨 하늘 알갱이 지우기(3×3 양방향) 켜고 끄기 — 기본 켬. 끄면 캣멀롬 재구성 그대로(하네스 기준선·비교용). */
  setVolumetricDenoise: (on: boolean) => void;
  /** 지형 빛 판의 텍스처(켜져 있을 때만, 아니면 null). */
  terrainLitTexture: () => THREE.Texture | null;
  /** §157 지형 빛 판의 둘째 출력(하늘빛 몫·젖음·구름 투과). 켜져 있을 때만, 아니면 null. */
  terrainLit2Texture: () => THREE.Texture | null;
  dispose: () => void;
  /** 검증용 — 실제로 쓰인 저해상도 버퍼 크기 */
  softSize: () => { width: number; height: number };
  /** 블룸 설정. `strength: 0`이면 체인 전체를 건너뜁니다. */
  setBloom: (cfg: Partial<BloomConfig>) => void;
  getBloom: () => BloomConfig;
  /** 박명광선 설정. `strength: 0`이면 방사형 블러를 건너뜁니다. */
  setGodRays: (cfg: Partial<GodRayConfig>) => void;
  getGodRays: () => GodRayConfig;
  /**
   * 광선의 기준점. 월드 좌표계의 **태양 방향**(정규화 여부 무관)과 고도를
   * 넘깁니다. `null`이면 광선을 끕니다.
   *
   * 화면 좌표는 여기서 저장만 하고 `render`가 그때의 카메라로 투영합니다 —
   * 카메라가 움직이는 프레임에 호출자가 다시 넣어 주기를 기대하면 언젠가
   * 한 프레임 늦은 광선이 나옵니다.
   */
  setSun: (dirWorld: THREE.Vector3 | null, altitudeDeg: number) => void;
  /** 해 둘레 아지랑이: 세기(0 = 끔, 0..1) · 시간(초). 해 화면 자리는 합성기가 카메라로 계산. */
  setShimmer: (amount: number, timeSec: number) => void;
  /**
   * 디더 세기 (1/255 단위). 0이면 끕니다.
   *
   * 저해상도 배경을 원해상도로 확대하는 패스에서 걸립니다 — 값이 아직
   * 연속이면서 해상도가 이미 원해상도인 유일한 지점입니다. 배율 1(한 번에
   * 그리는 경로)에는 그 패스가 없으므로 디더도 없습니다.
   */
  setDither: (amount: number) => void;
  getDither: () => number;
  /**
   * 저해상도 버퍼를 원해상도로 되돌릴 때 쓰는 재구성 필터.
   *
   * 앱은 늘 'catmull' 입니다 — 이 스위치는 하네스가 **기준선을 재기 위해**
   * 씁니다. "카트멀롬이 이중선형보다 세부를 몇 % 더 살리는가"를 상수로
   * 적어 두면 셰이더를 손볼 때마다 그 상수가 낡습니다. 두 경로를 같은
   * 프레임에서 나란히 재면 낡을 일이 없습니다.
   */
  setReconstruct: (mode: 'catmull' | 'bilinear') => void;
  /** 개발모드 안티앨리어싱(FXAA) ON/OFF. */ 
  setAntiAlias: (on: boolean) => void;
  /** 검증용 — 마지막 프레임에 실제로 들어간 광선 세기. 고도·화면 밖 감쇠가
   * 모두 곱해진 뒤의 값이라, 밤에 0인지 같은 것을 이걸로 잽니다.
   */
  lastRayGain: () => number;
  /** 장노출(4~10분) 시간 누적 시작 — 내부 HDR/선형 누적 버퍼를 초기화합니다. */
  beginAccumulation: (renderer: THREE.WebGLRenderer) => void;
  /** 한 타임스텝 장면을 선형 누적 버퍼에 합산합니다(render 와 동일한 씬 패스 재사용). */
  renderAccumStep: (
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    opts?: { weight?: number; captureAsFixedBase?: boolean; lighten?: boolean },
  ) => void;
  /** 누적된 선형 밝기에 노출 게인·천체 톤매핑(+선택 고정 지형)을 적용해 화면에 출력합니다. */
  resolveAccumulation: (
    renderer: THREE.WebGLRenderer,
    opts?: { exposureGain?: number; shadowLift?: number; useFixedGround?: boolean; asinhStrength?: number },
  ) => void;
  /** 장노출 누적 버퍼를 해제합니다. */
  endAccumulation: () => void;
  /** 분할 셰이더 컴파일 모드: 1프레임에 최대 1개만 링크하고 완료 전에는 이전 프레임 결과를 유지합니다. */
  setStaggeredCompile?: (enabled: boolean) => void;
  /** 합성기 내부 쿼드 셰이더를 프레임당 maxPerFrame 개씩 미리 링크합니다. */
  prewarmShadersStep?: (renderer: THREE.WebGLRenderer, maxPerFrame?: number) => { compiled: number; remaining: number; done: boolean };
  /** 직전 render 호출이 분할 링크 대기로 이전 프레임을 유지했는지 여부. */
  wasDeferredForCompile?: () => boolean;
}

/**
 * 물체와 그 자손을 한 층에 배정합니다.
 *
 * `layers.set`은 **덮어쓰기**입니다(기본 층 0에서 빠집니다). 합성 경로는
 * 카메라 층을 하나씩 켜므로, 배정되지 않은 물체는 아무 패스에서도 그려지지
 * 않습니다 — 새 물체를 씬에 넣을 때 여기에 함께 등록해야 합니다.
 */
export function assignLayer(obj: THREE.Object3D, layer: number): void {
  obj.traverse(o => o.layers.set(layer));
}

export function createSceneComposer(
  width: number,
  height: number,
  softScale: number = DEFAULT_SOFT_SCALE,
  bloomCfg: BloomConfig = DEFAULT_BLOOM,
  rayCfg: GodRayConfig = DEFAULT_GOD_RAYS,
  ditherAmount: number = DEFAULT_DITHER
): SceneComposerHandle {
  // 화면(드로잉 버퍼) 크기와, 실제로 그리는 **내부** 크기. 도트 모드(§97)가 꺼져 있으면 같습니다.
  let fullW = Math.max(1, Math.floor(width));
  let fullH = Math.max(1, Math.floor(height));
  let pixelRows = 0;
  let pixelFactor = 1;
  let w = fullW;
  let h = fullH;
  // 도트 한 칸 = 화면 **정수** 화소(pixelFactor). 화면 높이가 줄 수의 배수가 아니면 그냥 늘릴 때
  // 도트가 4·5화소로 섞여 줄무늬가 생깁니다. 줄 수는 요청에 가장 가까운 정수 배율에서 나옵니다.
  const fitInternal = () => {
    if (pixelRows > 0 && pixelRows < fullH) {
      pixelFactor = Math.max(2, Math.round(fullH / pixelRows));
      h = Math.ceil(fullH / pixelFactor);
      w = Math.ceil(fullW / pixelFactor);
    } else {
      pixelFactor = 1;
      w = fullW; h = fullH;
    }
  };
  let scale = Math.max(1, softScale);
  const bloom: BloomConfig = { ...bloomCfg };
  const rays: GodRayConfig = { ...rayCfg };
  let dither = Math.max(0, ditherAmount);
  let antiAlias = false;

  let sunDirWorld: THREE.Vector3 | null = null;
  let sunAltDeg = 90;
  let rayGain = 0;
  const sunPoint = new THREE.Vector3();
  const sunView = new THREE.Vector3();

  const rtOptions: THREE.RenderTargetOptions = {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: false,
    stencilBuffer: false,
  };

  const softW = () => Math.max(1, Math.round(w / scale));
  const softH = () => Math.max(1, Math.round(h / scale));

  const bloomW = () => Math.max(1, Math.round(w / Math.max(1, bloom.scale)));
  const bloomH = () => Math.max(1, Math.round(h / Math.max(1, bloom.scale)));

  const rtSky = new THREE.WebGLRenderTarget(softW(), softH(), rtOptions);
  const rtCloud = new THREE.WebGLRenderTarget(softW(), softH(), rtOptions);
  const rtCloudBelow = new THREE.WebGLRenderTarget(softW(), softH(), rtOptions);
  // §117 지형 거리 판 — 부호화한 거리를 담으므로 걸러 섞으면 안 됩니다(최근접). 지형 격자는 한 메시 안에서
  // 앞뒤 능선이 겹치므로 깊이 버퍼로 가장 가까운 것을 남깁니다. **원해상도**입니다 — 구름(저해상도)은 제 화소
  // 가운데에서 읽고, 구름을 늘리는 합성이 원해상도 화소마다 같은 쪽 표본을 고를 때도 씁니다.
  const rtDist = new THREE.WebGLRenderTarget(w, h, {
    ...rtOptions, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true,
  });
  let terrainDistOn = false;
  // §129 지형 빛 판(알베도·햇빛 몫, 8비트 — 값이 0~1). 거리 판과 같은 원해상도·최근접·깊이 버퍼(앞 능선이 이김).
  // §157 + TBDR 최적화: 출력이 **셋**입니다(count: 3) — 0: sqrt(알베도)·해 몫, 1: 하늘빛 몫·젖음·구름 투과(terrainLook.ts LIT2_ENCODE_GLSL),
  //   2: 지형 거리(terrainDistEncode). 볼륨 하늘에서 지형 빛 판을 켤 때 별도 rtDist 패스 없이 MRT×3 단일 패스로 거리까지 함께 그립니다.
  const rtLit = new THREE.WebGLRenderTarget(w, h, {
    ...rtOptions, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true, count: 3,
  });
  let terrainLitOn = false;
  const activeDistTex = () => (terrainLitOn ? rtLit.textures[2] : rtDist.texture);
  // §140 볼륨 하늘 알갱이 지우기 — 원해상도 externalSky 에서는 중복 필터를 건너뛰어 기본 끔.
  let volumetricDenoise = false;
  let interacting = false;
  let baseCatmull = 1;
  let lastTerrainPassKey = '';
  let lastTerrainLitState = false;
  /** §126.7 밖에서 그린 하늘(선형 색 + 알파 = 구름 불투명도, §127). null 이면 하늘돔 층을 그립니다. */
  let externalSky: THREE.Texture | null = null;
  /**
   * 블룸을 켜면 씬을 화면이 아니라 여기에 그립니다 — 밝은 부분을 뽑으려면
   * 완성된 그림을 **다시 읽어야** 하는데, 기본 프레임버퍼는 그럴 수
   * 없습니다. 블룸이 꺼져 있으면 이 버퍼는 쓰이지 않습니다.
   */
  /**
   * ⚠ **씬 버퍼만 깊이를 가집니다.**
   *
   * 나머지 버퍼는 전면 사각형을 한 번 칠할 뿐이라 깊이가 필요 없습니다.
   * 그런데 씬 버퍼는 다릅니다 — 여기에 지형·태양·달·별이 함께 그려집니다.
   *
   * 깊이 없이 두면 순서가 **화가 알고리즘뿐**인데, three.js 는 불투명을
   * 전부 그린 뒤 투명을 그리고 `renderOrder` 는 각 큐 안에서만 정렬합니다.
   * 태양은 `transparent: true` 이고 지형은 불투명이므로, 태양의
   * `renderOrder = -0.55`("지형보다 뒤에 그려야 땅 뒤에서 솟아오릅니다")가
   * **의도대로 동작한 적이 없었습니다.** 태양의 `depthTest: true` 도 깊이
   * 버퍼가 없어 무의미했습니다.
   *
   * 잰 것(`verify-terrain-occlusion.js`, 8° 능선 아래 5.98° 태양):
   * 산이 있으나 없으나 태양 밝기가 248.25 로 **같았습니다.**
   *
   * 깊이를 켜면 `depthTest: true` 인 것들(태양·달·빌보드·천체경로)이 지형과
   * 제대로 겨룹니다 — 이 파일 머리말이 원래 그렇게 적고 있습니다
   * ("빌보드는 `depthTest: true`라 지형과 깊이 비교를 합니다").
   */
  const rtSceneOptions: THREE.RenderTargetOptions = { ...rtOptions, depthBuffer: true };
  const rtScene = new THREE.WebGLRenderTarget(w, h, rtSceneOptions);
  const rtBloomA = new THREE.WebGLRenderTarget(bloomW(), bloomH(), rtOptions);
  const rtBloomB = new THREE.WebGLRenderTarget(bloomW(), bloomH(), rtOptions);
  /**
   * 광선 버퍼. 블룸의 흐리기가 `rtBloomA`를 덮어쓰기 때문에 따로 둡니다 —
   * 광선은 **흐려지기 전의** 밝은 부분에서 뽑아야 살이 살아 있습니다.
   */
  const rtRay = new THREE.WebGLRenderTarget(bloomW(), bloomH(), rtOptions);

  const quad = new THREE.PlaneGeometry(2, 2);
  const blitCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  // 배경 blit — 저해상도 하늘을 원해상도로 올리면서 디더를 겁니다.
  const opaqueMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null as THREE.Texture | null },
      uTexSize: { value: new THREE.Vector2(1, 1) },
      uCatmull: { value: 1 },
      uDenoise: { value: 0 },
      uDither: { value: dither },
      uEncodeSrgb: { value: 0 },
      uShimmer: { value: new THREE.Vector4(0.5, 0.5, 0, 0) },
    },
    vertexShader: BLIT_VERT,
    fragmentShader: UPSCALE_FRAG,
    depthTest: false,
    depthWrite: false,
  });
  // 구름 blit — **미리곱해진** 색을 얹습니다 (파일 상단 알파 합성 주석).
  const overMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null as THREE.Texture | null },
      uTexSize: { value: new THREE.Vector2(1, 1) },
      uCatmull: { value: 1 },
      uDist: { value: null as THREE.Texture | null },
      uDistOn: { value: 0 },
    },
    vertexShader: BLIT_VERT,
    fragmentShader: BLIT_FRAG,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  });

  // §127 볼륨 하늘 — 천체 가리기(보통 알파 합성, 목적지 알파는 그대로)와 LAYER_MID 앞 구름·안개 덮기(미리곱 over).
  const extMaskMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null as THREE.Texture | null },
      uTexSize: { value: new THREE.Vector2(1, 1) },
      uCatmull: { value: 1 },
      uDenoise: { value: 1 },
      uDist: { value: null as THREE.Texture | null },
      uDistOn: { value: 0 },
    },
    vertexShader: BLIT_VERT,
    fragmentShader: EXT_MASK_FRAG,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.SrcAlphaFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
  });
  const extFrontMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null as THREE.Texture | null },
      uTexSize: { value: new THREE.Vector2(1, 1) },
      uCatmull: { value: 1 },
      uDenoise: { value: 1 },
      uDist: { value: null as THREE.Texture | null },
      uTerrainLitOn: { value: 0 },
    },
    vertexShader: BLIT_VERT,
    fragmentShader: EXT_FRONT_FRAG,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
  });

  const brightMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null as THREE.Texture | null },
      uThreshold: { value: bloom.threshold },
      uKnee: { value: bloom.knee },
    },
    vertexShader: BLIT_VERT,
    fragmentShader: BRIGHT_FRAG,
    depthTest: false,
    depthWrite: false,
  });
  const blurMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null as THREE.Texture | null },
      uStep: { value: new THREE.Vector2() },
    },
    vertexShader: BLIT_VERT,
    fragmentShader: BLUR_FRAG,
    depthTest: false,
    depthWrite: false,
  });
  const rayMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null as THREE.Texture | null },
      uSunUv: { value: new THREE.Vector2(0.5, 0.5) },
      uAspect: { value: new THREE.Vector2(1, 1) },
      uDensity: { value: rays.density },
      uDecay: { value: rays.decay },
      uMaskInner: { value: rays.maskInner },
      uMaskOuter: { value: rays.maskOuter },
    },
    vertexShader: BLIT_VERT,
    fragmentShader: RAY_FRAG,
    depthTest: false,
    depthWrite: false,
  });
  const bloomMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null as THREE.Texture | null },
      uBloom: { value: null as THREE.Texture | null },
      uRay: { value: null as THREE.Texture | null },
      uStrength: { value: bloom.strength },
      uRayStrength: { value: 0 },
    },
    vertexShader: BLIT_VERT,
    fragmentShader: BLOOM_COMPOSITE_FRAG,
    depthTest: false,
    depthWrite: false,
  });
  const fxaaMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null as THREE.Texture | null },
      uInvRes: { value: new THREE.Vector2(1 / Math.max(1, w), 1 / Math.max(1, h)) },
    },
    vertexShader: BLIT_VERT,
    fragmentShader: FXAA_FRAG,
    depthTest: false,
    depthWrite: false,
  });

  const opaqueQuad = new THREE.Mesh(quad, opaqueMat);
  const overQuad = new THREE.Mesh(quad, overMat);
  const extMaskQuad = new THREE.Mesh(quad, extMaskMat);
  const extFrontQuad = new THREE.Mesh(quad, extFrontMat);
  const fxaaQuad = new THREE.Mesh(quad, fxaaMat);
  fxaaQuad.frustumCulled = false;
  extMaskQuad.frustumCulled = false;
  extFrontQuad.frustumCulled = false;

  /**
   * **도트 모드**(§97) — 장면 전체를 세로 `pixelRows` 화소로 그리고, 화면에는 **최근접**으로
   * 늘려 네모 화소 그대로 올립니다. 분석용 판(320px)을 크게 볼 때의 그 느낌입니다.
   * 합성 경로의 마지막 출력(원래 화면)을 이 버퍼로 돌리고, 끝에서 한 번 늘립니다.
   * 지형·태양이 여기 직접 그려질 수 있으므로 깊이가 필요합니다.
   */
  const rtPixel = new THREE.WebGLRenderTarget(w, h, {
    ...rtOptions, depthBuffer: true,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  });
  const copyMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null as THREE.Texture | null },
      uTexSize: { value: new THREE.Vector2(1, 1) },
      uFactor: { value: 1 },
    },
    vertexShader: BLIT_VERT,
    // 화면 화소를 배율로 나눈 칸의 **가운데**를 읽습니다 — 모든 도트가 정확히 배율 × 배율.
    fragmentShader: PIXEL_COPY_FRAG,
    depthTest: false,
    depthWrite: false,
  });
  const copyQuad = new THREE.Mesh(quad, copyMat);
  copyQuad.frustumCulled = false;
  const brightQuad = new THREE.Mesh(quad, brightMat);
  const blurQuad = new THREE.Mesh(quad, blurMat);
  const rayQuad = new THREE.Mesh(quad, rayMat);
  const bloomQuad = new THREE.Mesh(quad, bloomMat);
  rayQuad.frustumCulled = false;
  brightQuad.frustumCulled = false;
  blurQuad.frustumCulled = false;
  bloomQuad.frustumCulled = false;
  opaqueQuad.frustumCulled = false;
  overQuad.frustumCulled = false;

  // ── 장노출 시간 누적(Temporal Accumulation) 리소스 — 필요할 때만 지연 할당 ──
  const accumBlendMat = new THREE.ShaderMaterial({
    uniforms: {
      uPrev: { value: null as THREE.Texture | null },
      uTex: { value: null as THREE.Texture | null },
      uDist: { value: null as THREE.Texture | null },
      uAlpha: { value: 1 },
      uEncodePrev: { value: 0 },
      uPackGroundMask: { value: 0 },
      uLighten: { value: 0 },
    },
    vertexShader: BLIT_VERT,
    fragmentShader: ACCUM_BLEND_FRAG,
    depthTest: false,
    depthWrite: false,
  });
  const accumResolveMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null as THREE.Texture | null },
      uBase: { value: null as THREE.Texture | null },
      uEncodeAccum: { value: 0 },
      uGain: { value: 1 },
      uAsinhK: { value: 10 },
      uShadowLift: { value: 0 },
      uUseFixedGround: { value: 0 },
      uDither: { value: DEFAULT_DITHER },
    },
    vertexShader: BLIT_VERT,
    fragmentShader: ACCUM_RESOLVE_FRAG,
    depthTest: false,
    depthWrite: false,
  });
  const accumBlendQuad = new THREE.Mesh(quad, accumBlendMat);
  const accumResolveQuad = new THREE.Mesh(quad, accumResolveMat);
  accumBlendQuad.frustumCulled = false;
  accumResolveQuad.frustumCulled = false;

  let rtAccumFrame: THREE.WebGLRenderTarget | null = null;
  let rtAccumA: THREE.WebGLRenderTarget | null = null;
  let rtAccumB: THREE.WebGLRenderTarget | null = null;
  let rtFixedBase: THREE.WebGLRenderTarget | null = null;
  let accumHalfFloat = false;
  let accumPing = 0;
  let accumWeightSum = 0;

  const ensureAccumTargets = (renderer: THREE.WebGLRenderer) => {
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const hasFloatBuf = !!(
      gl.getExtension?.('EXT_color_buffer_float') ||
      gl.getExtension?.('EXT_color_buffer_half_float')
    );
    accumHalfFloat = renderer.capabilities.isWebGL2 && hasFloatBuf;
    const accumType = accumHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;
    const accumOpts: THREE.RenderTargetOptions = { ...rtOptions, type: accumType };
    if (!rtAccumFrame) rtAccumFrame = new THREE.WebGLRenderTarget(w, h, { ...rtOptions, depthBuffer: true });
    if (!rtAccumA || rtAccumA.texture.type !== accumType) {
      rtAccumA?.dispose();
      rtAccumB?.dispose();
      rtAccumA = new THREE.WebGLRenderTarget(w, h, accumOpts);
      rtAccumB = new THREE.WebGLRenderTarget(w, h, accumOpts);
    }
    if (!rtFixedBase) rtFixedBase = new THREE.WebGLRenderTarget(w, h, rtOptions);
    if (rtAccumFrame.width !== w || rtAccumFrame.height !== h) rtAccumFrame.setSize(w, h);
    if (rtAccumA.width !== w || rtAccumA.height !== h) rtAccumA.setSize(w, h);
    if (rtAccumB!.width !== w || rtAccumB!.height !== h) rtAccumB!.setSize(w, h);
    if (rtFixedBase.width !== w || rtFixedBase.height !== h) rtFixedBase.setSize(w, h);
  };

  const blitScene = new THREE.Scene();

  // 분할 컴파일(Staggered Shader Compilation): 11개 2D 합성·후처리 셰이더를 프레임당 1개씩 나누어 링크합니다.
  let staggeredCompile = false;
  let hasRenderedToScreen = false;
  let deferredLastFrame = false;
  const shaderPrewarmer = createStaggeredShaderCompiler('SceneComposer');
  shaderPrewarmer.enqueueMany([
    { id: 'opaque', label: 'composer:opaque', object: opaqueQuad, camera: blitCam, targetScene: blitScene, material: opaqueMat, renderTarget: rtScene, priority: 1 },
    { id: 'extMask', label: 'composer:extMask', object: extMaskQuad, camera: blitCam, targetScene: blitScene, material: extMaskMat, renderTarget: rtScene, priority: 2 },
    { id: 'extFront', label: 'composer:extFront', object: extFrontQuad, camera: blitCam, targetScene: blitScene, material: extFrontMat, renderTarget: rtScene, priority: 3 },
    { id: 'bright', label: 'composer:bright', object: brightQuad, camera: blitCam, targetScene: blitScene, material: brightMat, renderTarget: rtBloomA, priority: 4 },
    { id: 'blur', label: 'composer:blur', object: blurQuad, camera: blitCam, targetScene: blitScene, material: blurMat, renderTarget: rtBloomA, priority: 5 },
    { id: 'bloom', label: 'composer:bloom', object: bloomQuad, camera: blitCam, targetScene: blitScene, material: bloomMat, renderTarget: null, priority: 6 },
    { id: 'ray', label: 'composer:ray', object: rayQuad, camera: blitCam, targetScene: blitScene, material: rayMat, renderTarget: rtRay, priority: 7 },
    { id: 'over', label: 'composer:over', object: overQuad, camera: blitCam, targetScene: blitScene, material: overMat, renderTarget: rtScene, priority: 8 },
    { id: 'copy', label: 'composer:copy', object: copyQuad, camera: blitCam, targetScene: blitScene, material: copyMat, renderTarget: null, priority: 9 },
    { id: 'accumBlend', label: 'composer:accumBlend', object: accumBlendQuad, camera: blitCam, targetScene: blitScene, material: accumBlendMat, renderTarget: rtScene, priority: 10 },
    { id: 'accumResolve', label: 'composer:accumResolve', object: accumResolveQuad, camera: blitCam, targetScene: blitScene, material: accumResolveMat, renderTarget: null, priority: 11 },
  ]);

  const prewarmShadersStep = (renderer: THREE.WebGLRenderer, maxPerFrame = 1) => {
    const r = shaderPrewarmer.step(renderer, maxPerFrame);
    return { compiled: r.compiled, remaining: r.remaining, done: r.done };
  };

  const quadRenderTarget = (q: THREE.Mesh, postOn: boolean): THREE.WebGLRenderTarget | null => {
    if (q === brightQuad || q === blurQuad) return rtBloomA;
    if (q === rayQuad) return rtRay;
    if (q === bloomQuad || q === copyQuad || q === accumResolveQuad) return null;
    if (q === accumBlendQuad) return rtScene;
    return postOn ? rtScene : null;
  };

  /** 이번 renderTo 프레임에 필요한 합성기 쿼드 중 아직 링크되지 않은 셰이더 목록을 찾습니다. */
  const findPendingQuads = (
    renderer: THREE.WebGLRenderer,
    softPath: boolean,
    postOn: boolean,
  ): THREE.Mesh[] => {
    const needed: THREE.Mesh[] = [];
    if (externalSky) {
      needed.push(opaqueQuad, extMaskQuad);
      if (terrainDistOn) needed.push(extFrontQuad);
    } else if (softPath) {
      needed.push(opaqueQuad, overQuad);
    }
    if (postOn) {
      needed.push(brightQuad, bloomQuad);
      if (bloom.strength > 0.001) needed.push(blurQuad);
      if (softPath && !interacting && rays.strength > 0.001 && sunDirWorld !== null) needed.push(rayQuad);
    }
    if (pixelRows > 0) needed.push(copyQuad);
    const pending: THREE.Mesh[] = [];
    for (let i = 0; i < needed.length; i++) {
      const q = needed[i];
      if (!isMaterialCompiled(renderer, q.material as THREE.Material)) pending.push(q);
    }
    return pending;
  };

  const blit = (renderer: THREE.WebGLRenderer, mesh: THREE.Mesh, tex: THREE.Texture) => {
    const uni = (mesh.material as THREE.ShaderMaterial).uniforms;
    uni.uTex.value = tex;
    // 재구성 필터가 텍셀 격자를 알아야 합니다. 렌더 타깃 텍스처는
    // `image` 에 크기를 들고 있으므로 크기 변경에도 저절로 따라갑니다.
    if (uni.uTexSize) {
      const img = tex.image as { width?: number; height?: number } | undefined;
      (uni.uTexSize.value as THREE.Vector2).set(
        Math.max(1, img?.width ?? 1),
        Math.max(1, img?.height ?? 1)
      );
    }
    blitScene.clear();
    blitScene.add(mesh);
    // blit 자체는 층과 무관합니다 — 전용 씬이라 카메라 층 마스크를 되돌려 둡니다.
    blitCam.layers.enableAll();
    renderer.render(blitScene, blitCam);
    blitScene.remove(mesh);
  };

  const resize = () => {
    fitInternal();
    lastTerrainPassKey = '';
    rtPixel.setSize(w, h);
    rtSky.setSize(softW(), softH());
    rtCloud.setSize(softW(), softH());
    rtCloudBelow.setSize(softW(), softH());
    rtDist.setSize(w, h);
    rtLit.setSize(w, h);
    rtScene.setSize(w, h);
    rtBloomA.setSize(bloomW(), bloomH());
    rtBloomB.setSize(bloomW(), bloomH());
    rtRay.setSize(bloomW(), bloomH());
    rtAccumFrame?.setSize(w, h);
    rtAccumA?.setSize(w, h);
    rtAccumB?.setSize(w, h);
    rtFixedBase?.setSize(w, h);
  };

  /**
   * 이번 프레임에 광선이 실제로 얼마나 들어갈지. 세 가지를 곱합니다:
   * 설정 세기 × 태양 고도 감쇠 × 화면 밖 감쇠. 0이면 방사형 블러 패스를
   * 통째로 건너뜁니다.
   *
   * ⚠ **카메라 뒤의 태양은 반드시 걸러야 합니다.** 투영은 카메라 뒤의 점도
   * 화면 좌표를 내놓는데 그 좌표는 뒤집혀 있어서, 광선이 엉뚱한 점으로
   * 모여드는 그림이 나옵니다. 뷰 공간 z로 먼저 자릅니다.
   */
  const computeRayGain = (camera: THREE.Camera): number => {
    if (!sunDirWorld || rays.strength <= 0.001) return 0;

    const altFade =
      ramp(sunAltDeg, RAY_ALT_OFF, RAY_ALT_FULL) *
      (1 - ramp(sunAltDeg, RAY_ALT_HIGH_FULL, RAY_ALT_HIGH_OFF));
    if (altFade <= 0) return 0;

    sunView.copy(sunDirWorld).transformDirection(camera.matrixWorldInverse);
    if (sunView.z >= 0) return 0; // 카메라 뒤

    // 카메라 위치에서 태양 방향으로 멀리 찍은 점 — 방향만 쓰므로 거리는
    // 원근에 묻힐 만큼이면 됩니다.
    sunPoint.copy(sunDirWorld).normalize().multiplyScalar(1e4).add(camera.position);
    sunPoint.project(camera);
    (rayMat.uniforms.uSunUv.value as THREE.Vector2).set(
      sunPoint.x * 0.5 + 0.5,
      sunPoint.y * 0.5 + 0.5
    );

    const offX = Math.max(0, Math.abs(sunPoint.x) - 1);
    const offY = Math.max(0, Math.abs(sunPoint.y) - 1);
    const edgeFade = 1 - ramp(Math.hypot(offX, offY), 0, RAY_OFFSCREEN_MARGIN);

    return rays.strength * altFade * edgeFade;
  };

  let shimmerAmt = 0, shimmerTime = 0;
  const shimmerPoint = new THREE.Vector3();
  const applyShimmer = (camera: THREE.Camera) => {
    const u = opaqueMat.uniforms.uShimmer.value as THREE.Vector4;
    if (!sunDirWorld || shimmerAmt <= 0.001) { u.z = 0; return; }
    shimmerPoint.copy(sunDirWorld).transformDirection(camera.matrixWorldInverse);
    if (shimmerPoint.z >= 0) { u.z = 0; return; }   // 카메라 뒤
    shimmerPoint.copy(sunDirWorld).normalize().multiplyScalar(1e4).add(camera.position).project(camera);
    u.set(shimmerPoint.x * 0.5 + 0.5, shimmerPoint.y * 0.5 + 0.5, shimmerAmt, shimmerTime);
  };

  /**
   * 후처리 체인. 완성된 씬(rtScene)을 읽어 화면에 원본 + 번짐 + 광선을 씁니다.
   *
   * 밝은 부분 뽑기는 **한 번만** 합니다 — 블룸과 광선이 같은 것을 원하기
   * 때문입니다. 다만 광선은 흐려지기 **전**의 것을 써야 살이 살아 있어서,
   * 분리 블러가 `rtBloomA`를 덮어쓰기 전에 먼저 뽑아 둡니다.
   */
  const runPost = (
    renderer: THREE.WebGLRenderer,
    camera: THREE.Camera,
    softPathUsed: boolean,
    outputTarget?: THREE.WebGLRenderTarget | null
  ) => {
    const bloomOn = bloom.strength > 0.001;
    // 그늘 지도는 구름 덱 버퍼에서 나옵니다. 한 번에 그리는 경로(배율 1)에는
    // 그 버퍼가 없으므로 광선도 없습니다 — 틀린 그늘보다 없는 편이 낫습니다.
    rayGain = softPathUsed && !interacting ? computeRayGain(camera) : 0;

    // 1) 밝은 부분 뽑기 (1/4 해상도) — 둘이 함께 씁니다.
    brightMat.uniforms.uThreshold.value = bloom.threshold;
    brightMat.uniforms.uKnee.value = bloom.knee;
    renderer.setRenderTarget(rtBloomA);
    renderer.clear(true, false, false);
    blit(renderer, brightQuad, rtScene.texture);

    // 2) 광선 — 태양에서 바깥으로 방사형 블러. 블러 전 밝은 부분에서 뽑습니다.
    if (rayGain > 0) {
      rayMat.uniforms.uDensity.value = rays.density;
      rayMat.uniforms.uDecay.value = rays.decay;
      rayMat.uniforms.uMaskInner.value = rays.maskInner;
      rayMat.uniforms.uMaskOuter.value = rays.maskOuter;
      // 마스크를 화면비와 무관한 원으로 만듭니다 — 안 하면 가로로 찌그러진
      // 타원이 되어 좌우 그늘만 길어집니다.
      (rayMat.uniforms.uAspect.value as THREE.Vector2).set(w / Math.max(1, h), 1);
      renderer.setRenderTarget(rtRay);
      renderer.clear(true, false, false);
      // 그늘의 원천은 **구름 덱 버퍼의 알파**입니다. 밝은 부분이 아니라
      // 가린 부분에서 뽑습니다 (파일 위 RAY_FRAG 주석).
      blit(renderer, rayQuad, rtCloud.texture);
    }

    // 3) 블룸 — 가로 → 세로 분리 블러
    if (bloomOn) {
      const bw = bloomW(), bh = bloomH();
      (blurMat.uniforms.uStep.value as THREE.Vector2).set(1 / bw, 0);
      renderer.setRenderTarget(rtBloomB);
      renderer.clear(true, false, false);
      blit(renderer, blurQuad, rtBloomA.texture);

      (blurMat.uniforms.uStep.value as THREE.Vector2).set(0, 1 / bh);
      renderer.setRenderTarget(rtBloomA);
      renderer.clear(true, false, false);
      blit(renderer, blurQuad, rtBloomB.texture);
    }

    // 4) 화면에 원본 + 번짐 + 광선
    renderer.setRenderTarget(outputTarget !== undefined ? outputTarget : (pixelRows > 0 ? rtPixel : null));
    bloomMat.uniforms.uBloom.value = rtBloomA.texture;
    // 꺼져 있어도 샘플러는 묶어 둡니다 — 안 묶인 sampler2D 는 기기에 따라
    // 경고나 검정 이상의 것을 냅니다. 세기 0이라 결과에는 영향이 없습니다.
    bloomMat.uniforms.uRay.value = rtRay.texture;
    bloomMat.uniforms.uStrength.value = bloomOn ? bloom.strength : 0;
    bloomMat.uniforms.uRayStrength.value = rayGain;
    blit(renderer, bloomQuad, rtScene.texture);
  };

  /** §117 지형 거리 판을 그립니다(원해상도). 렌더 타깃·카메라 층·지움 색은 호출자가 되돌립니다(render·prepare). */
  let distPrepared = false;
  const distClear = new THREE.Color();
  const DIST_CLEAR_VEC = new Float32Array([1, 1, 1, 1]);
  const terrainMrtSize = (): [number, number] => {
    if (interacting && pixelRows === 0 && w * h > 360 * 640) {
      return [Math.max(1, Math.round(w * 0.5)), Math.max(1, Math.round(h * 0.5))];
    }
    return [w, h];
  };

  const drawTerrainDistance = (renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) => {
    renderer.getClearColor(distClear);
    const prevClearAlpha = renderer.getClearAlpha();
    const [terW, terH] = terrainMrtSize();
    if (terrainLitOn) {
      // TBDR 최적화: 지형 빛 판이 켜진 경우 MRT×3 단일 패스로 lit0(알베도/직달), lit1(AO/젖음/투과), lit2(지형 거리)를 한 번에 그립니다.
      if (rtLit.width !== terW || rtLit.height !== terH) rtLit.setSize(terW, terH);
      camera.layers.set(LAYER_TERRAIN_LIT);
      renderer.setRenderTarget(rtLit);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, true, true);
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (typeof gl.clearBufferfv === 'function') {
        gl.clearBufferfv(gl.COLOR, 2, DIST_CLEAR_VEC);
      }
      renderer.autoClear = false;
      renderer.render(scene, camera);
    } else {
      if (rtDist.width !== terW || rtDist.height !== terH) rtDist.setSize(terW, terH);
      camera.layers.set(LAYER_TERRAIN_DIST);
      renderer.setRenderTarget(rtDist);
      renderer.setClearColor(0xffffff, 1);
      renderer.clear(true, true, true);
      renderer.autoClear = false;
      renderer.render(scene, camera);
    }
    renderer.setClearColor(distClear, prevClearAlpha);
  };

  const prepareTerrainDistance = (
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    cacheKey?: string,
  ): boolean => {
    if (!terrainDistOn) return false;
    const [terW, terH] = terrainMrtSize();
    if (
      cacheKey &&
      cacheKey === lastTerrainPassKey &&
      lastTerrainLitState === terrainLitOn &&
      (terrainLitOn ? (rtLit.width === terW && rtLit.height === terH) : (rtDist.width === terW && rtDist.height === terH))
    ) {
      distPrepared = true;
      return false;
    }
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevMask = camera.layers.mask;
    drawTerrainDistance(renderer, scene, camera);
    lastTerrainPassKey = cacheKey ?? '';
    lastTerrainLitState = terrainLitOn;
    distPrepared = true;
    camera.layers.mask = prevMask;
    renderer.autoClear = prevAutoClear;
    renderer.setRenderTarget(prevTarget);
    return true;
  };

  const renderTo = (
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    targetOverride?: THREE.WebGLRenderTarget
  ) => {
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevMask = camera.layers.mask;

    // 블룸이든 광선이든 **완성된 그림을 다시 읽어야** 합니다. 기본
    // 프레임버퍼는 읽을 수 없으므로 후처리가 하나라도 켜져 있으면 씬을
    // 버퍼에 그립니다. 둘 다 꺼져 있으면 예전처럼 곧장 화면에 그립니다.
    // 도트 모드는 내부 해상도가 이미 작으므로 저해상도 층을 또 줄이지 않습니다 — 구름을 절반으로
    // 그려 늘리면 도트 안에서 번집니다(§97).
    const softPath = scale > 1.0001 && pixelRows === 0;
    const postOn =
      !externalSky &&
      (bloom.strength > 0.001 ||
        (softPath && rays.strength > 0.001 && sunDirWorld !== null));
    deferredLastFrame = false;
    // 분할 컴파일이 켜져 있고 직전 프레임 결과가 이미 화면에 있으면,
    // 새 패스 체인이 여러 셰이더를 한꺼번에 링크하려 할 때 이번 프레임에는 1개만 링크하고 이전 결과를 유지합니다.
    if (staggeredCompile && !targetOverride && hasRenderedToScreen) {
      const pending = findPendingQuads(renderer, softPath, postOn);
      if (pending.length > 1) {
        compileSingleMaterial(renderer, pending[0], blitCam, blitScene, pending[0].material as THREE.Material, quadRenderTarget(pending[0], postOn));
        deferredLastFrame = true;
        camera.layers.mask = prevMask;
        renderer.autoClear = prevAutoClear;
        renderer.setRenderTarget(prevTarget);
        return;
      }
    }
    // 도트 모드면 화면 대신 도트 버퍼가 마지막 출력입니다(끝에서 최근접으로 늘림).
    const finalTarget = targetOverride ?? (pixelRows > 0 ? rtPixel : null);
    const aaOn = antiAlias && pixelRows === 0;
    const sceneTarget = (postOn || aaOn) ? rtScene : finalTarget;

    // §117 — 지형 거리 판(원해상도). 이번 프레임에 이미 그렸으면(prepareTerrainDistance) 건너뜁니다.
    if (terrainDistOn && !distPrepared) drawTerrainDistance(renderer, scene, camera);
    distPrepared = false;

    if (!softPath) {
      // 층을 나눌 이득이 없으면 한 번에 그립니다 (패스 비용만 늘어납니다).
      // 지형 거리 판의 쌍둥이 메시는 화면에 그리면 안 됩니다.
      camera.layers.enableAll();
      camera.layers.disable(LAYER_TERRAIN_DIST);
      camera.layers.disable(LAYER_TERRAIN_LIT);
      renderer.setRenderTarget(sceneTarget);
      if (externalSky) {
        // 밖에서 그린 하늘을 먼저 깔고 → 천체 → 구름 불투명도로 천체 가리기(§127) → 하늘돔·천체·앞 층을 뺀 나머지
        // → 지형 앞 구름 → 앞 층(빌보드·경로).
        renderer.autoClear = true;
        renderer.clear(true, true, true);
        renderer.autoClear = false;
        applyShimmer(camera);
        opaqueMat.uniforms.uDither.value = dither;
        opaqueMat.uniforms.uEncodeSrgb.value = 1;
        opaqueMat.uniforms.uDenoise.value = pixelRows > 0 ? 0 : (volumetricDenoise ? 1 : 0);
        blit(renderer, opaqueQuad, externalSky);
        opaqueMat.uniforms.uEncodeSrgb.value = 0;
        opaqueMat.uniforms.uDenoise.value = 0;
        camera.layers.set(LAYER_CELESTIAL);
        renderer.render(scene, camera);
        extMaskMat.uniforms.uTex.value = externalSky;
        extMaskMat.uniforms.uDist.value = activeDistTex();
        extMaskMat.uniforms.uDistOn.value = terrainDistOn ? 1 : 0;
        blit(renderer, extMaskQuad, externalSky);
        camera.layers.enableAll();
        camera.layers.disable(LAYER_TERRAIN_DIST);
        camera.layers.disable(LAYER_TERRAIN_LIT);
        camera.layers.disable(LAYER_SOFT_SKY);
        camera.layers.disable(LAYER_CELESTIAL);
        camera.layers.disable(LAYER_FRONT);
        renderer.render(scene, camera);
        if (terrainDistOn) {
          extFrontMat.uniforms.uDist.value = activeDistTex();
          extFrontMat.uniforms.uTerrainLitOn.value = terrainLitOn ? 1 : 0;
          blit(renderer, extFrontQuad, externalSky);
        }
        camera.layers.set(LAYER_FRONT);
        renderer.render(scene, camera);
        renderer.autoClear = true;
      } else {
        renderer.autoClear = true;
        renderer.render(scene, camera);
      }
    } else {
      // ── 1) 배경 (저해상도, 불투명) ───────────────────────────────────
      if (!externalSky) {
        camera.layers.set(LAYER_SOFT_SKY);
        renderer.autoClear = true;
        renderer.setRenderTarget(rtSky);
        renderer.render(scene, camera);
      }

      // ── 2) 구름 덱 (저해상도, 투명) ──────────────────────────────────
      //
      // 볼륨 하늘(§126.7)이면 구름·지형빛·후처리가 externalSky 에 이미 들어 있고 구름 덱도 쓰지 않으므로 건너뜁니다.
      if (!externalSky) {
        renderer.setRenderTarget(rtCloud);
        renderer.setClearAlpha(0);
        renderer.clear(true, true, true);
        renderer.autoClear = false;
        camera.layers.set(LAYER_SOFT_CLOUD);
        renderer.render(scene, camera);
        renderer.setClearAlpha(1);
      }

      // ── 3) 합성 ──────────────────────────────────────────────────────
      renderer.setRenderTarget(sceneTarget);
      renderer.autoClear = true;
      applyShimmer(camera);
      opaqueMat.uniforms.uDither.value = dither;
      opaqueMat.uniforms.uEncodeSrgb.value = externalSky ? 1 : 0;
      opaqueMat.uniforms.uDenoise.value = externalSky && volumetricDenoise ? 1 : 0;
      blit(renderer, opaqueQuad, externalSky ?? rtSky.texture);
      opaqueMat.uniforms.uEncodeSrgb.value = 0;
      opaqueMat.uniforms.uDenoise.value = 0;

      renderer.autoClear = false;

      // 3-0) 해·달·별·은하수 — 구름 **아래**(§94). 원해상도.
      camera.layers.set(LAYER_CELESTIAL);
      renderer.render(scene, camera);
      // §127 볼륨 하늘: 하늘 텍스처에 구름이 이미 있으므로, 천체가 보탠 몫을 구름 투과율만큼만 남깁니다.
      if (externalSky) {
        extMaskMat.uniforms.uTex.value = externalSky;
        extMaskMat.uniforms.uDist.value = activeDistTex();
        extMaskMat.uniforms.uDistOn.value = terrainDistOn ? 1 : 0;
        blit(renderer, extMaskQuad, externalSky);
      }

      if (externalSky) {
        // §127 — LAYER_MID(원거리 건물 반투명 실루엣·가로등·창문·도시 불빛)를 원해상도로 그린 뒤,
        // 볼륨 하늘이 계산한 구름·경계층 연무·저층 안개 차폐율(externalSky.a)만큼 볼륨 안개·구름(externalSky.rgb)을 위에 덮습니다.
        camera.layers.set(LAYER_MID);
        renderer.render(scene, camera);
        if (terrainDistOn) {
          extFrontMat.uniforms.uDist.value = activeDistTex();
          extFrontMat.uniforms.uTerrainLitOn.value = terrainLitOn ? 1 : 0;
          blit(renderer, extFrontQuad, externalSky);
        }
      } else if (!terrainDistOn) {
        // 3-1) 구름 덱을 하늘 위에 먼저 얹습니다.
        blit(renderer, overQuad, rtCloud.texture);

        // 3-2) 별·은하수·태양·달·지면·산 능선(지형) — 원해상도.
        // ⚠ 산 능선이 불투명하게 구름 앞을 가려야 하므로 구름 위에 산을 그립니다.
        camera.layers.set(LAYER_MID);
        renderer.render(scene, camera);
      } else {
        // §117 — 지형을 먼저, 구름은 그 **다음에** 한 번. 구름 슬랩이 지형 거리 판으로 산 뒤 구름을
        // 스스로 비우므로, 산 앞 구름은 산 위에, 산 뒤 구름은 산 뒤에 저절로 놓입니다.
        camera.layers.set(LAYER_MID);
        renderer.render(scene, camera);
        overMat.uniforms.uDist.value = rtDist.texture;
        overMat.uniforms.uDistOn.value = 1;
        blit(renderer, overQuad, rtCloud.texture);
        overMat.uniforms.uDistOn.value = 0;
      }

      // 3-2b) 발밑 운해·구름 속 안개 — 산 **다음**(§96). 그릴 것이 없으면 판을 건너뜁니다.
      let belowVisible = false;
      scene.traverseVisible(o => { if (!belowVisible && o.layers.isEnabled(LAYER_SOFT_CLOUD_BELOW)) belowVisible = true; });
      if (belowVisible) {
        camera.layers.set(LAYER_SOFT_CLOUD_BELOW);
        renderer.setRenderTarget(rtCloudBelow);
        renderer.setClearAlpha(0);
        renderer.clear(true, true, true);
        renderer.render(scene, camera);
        renderer.setClearAlpha(1);
        renderer.setRenderTarget(sceneTarget);
        blit(renderer, overQuad, rtCloudBelow.texture);
      }

      // 3-3) 최상위 가이드/경로 — 원해상도.
      camera.layers.set(LAYER_FRONT);
      renderer.render(scene, camera);
    }

    if (postOn) {
      renderer.autoClear = false;
      runPost(renderer, camera, softPath, targetOverride ? finalTarget : undefined);
    } else if (aaOn) {
      rayGain = 0;
      renderer.setRenderTarget(finalTarget);
      renderer.autoClear = true;
      fxaaMat.uniforms.uInvRes.value.set(1 / Math.max(1, rtScene.width), 1 / Math.max(1, rtScene.height));
      blit(renderer, fxaaQuad, rtScene.texture);
    } else {
      rayGain = 0;
    }

    // 도트 모드 — 내부 해상도 그림을 최근접으로 화면에 늘립니다.
    if (pixelRows > 0 && !targetOverride) {
      renderer.setRenderTarget(null);
      renderer.autoClear = true;
      copyMat.uniforms.uFactor.value = pixelFactor;
      blit(renderer, copyQuad, rtPixel.texture);
    }

    if (!targetOverride) hasRenderedToScreen = true;

    camera.layers.mask = prevMask;
    renderer.autoClear = prevAutoClear;
    renderer.setRenderTarget(prevTarget);
  };

  const render = (
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera
  ) => renderTo(renderer, scene, camera);

  const clearAccumTargets = (renderer: THREE.WebGLRenderer) => {
    const prev = renderer.getRenderTarget();
    const prevAuto = renderer.autoClear;
    renderer.autoClear = true;
    for (const rt of [rtAccumA, rtAccumB, rtFixedBase]) {
      if (!rt) continue;
      renderer.setRenderTarget(rt);
      renderer.setClearColor(0x000000, 1);
      renderer.clear(true, false, false);
    }
    renderer.autoClear = prevAuto;
    renderer.setRenderTarget(prev);
  };

  const beginAccumulation = (renderer: THREE.WebGLRenderer) => {
    ensureAccumTargets(renderer);
    accumPing = 0;
    accumWeightSum = 0;
    clearAccumTargets(renderer);
  };

  const renderAccumStep = (
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    opts?: { weight?: number; captureAsFixedBase?: boolean; lighten?: boolean },
  ) => {
    ensureAccumTargets(renderer);
    const frameRt = rtAccumFrame!;
    const dst = accumPing === 0 ? rtAccumA! : rtAccumB!;
    const src = accumPing === 0 ? rtAccumB! : rtAccumA!;
    const wStep = Math.max(1e-4, opts?.weight ?? 1);
    const prevWeightSum = accumWeightSum;
    accumWeightSum += wStep;
    const alpha = prevWeightSum <= 0 ? 1 : wStep / accumWeightSum;

    renderTo(renderer, scene, camera, frameRt);

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevMask = camera.layers.mask;

    if (opts?.captureAsFixedBase && rtFixedBase) {
      renderer.setRenderTarget(rtFixedBase);
      renderer.autoClear = true;
      accumBlendMat.uniforms.uPrev.value = frameRt.texture;
      accumBlendMat.uniforms.uDist.value = activeDistTex();
      accumBlendMat.uniforms.uAlpha.value = 1;
      accumBlendMat.uniforms.uEncodePrev.value = 0;
      accumBlendMat.uniforms.uPackGroundMask.value = terrainDistOn ? 1 : 0;
      blit(renderer, accumBlendQuad, frameRt.texture);
      accumBlendMat.uniforms.uPackGroundMask.value = 0;
    }

    renderer.setRenderTarget(dst);
    renderer.autoClear = true;
    accumBlendMat.uniforms.uPrev.value = src.texture;
    accumBlendMat.uniforms.uDist.value = activeDistTex();
    accumBlendMat.uniforms.uAlpha.value = alpha;
    accumBlendMat.uniforms.uEncodePrev.value = accumHalfFloat ? 1 : 0;
    accumBlendMat.uniforms.uPackGroundMask.value = 0;
    accumBlendMat.uniforms.uLighten.value = opts?.lighten ? 1 : 0;
    blit(renderer, accumBlendQuad, frameRt.texture);

    accumPing = 1 - accumPing;
    camera.layers.mask = prevMask;
    renderer.autoClear = prevAutoClear;
    renderer.setRenderTarget(prevTarget);
  };

  const resolveAccumulation = (
    renderer: THREE.WebGLRenderer,
    opts?: { exposureGain?: number; shadowLift?: number; useFixedGround?: boolean; asinhStrength?: number },
  ) => {
    if (!rtAccumA || !rtAccumB) return;
    accumResolveMat.uniforms.uAsinhK.value = opts?.asinhStrength ?? 10;
    // 직전 step 에서 쓴 버퍼가 (1 - accumPing) 쪽에 놓임
    const latest = accumPing === 1 ? rtAccumA : rtAccumB;
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;

    renderer.setRenderTarget(null);
    renderer.autoClear = true;
    accumResolveMat.uniforms.uBase.value = (rtFixedBase ?? latest).texture;
    accumResolveMat.uniforms.uEncodeAccum.value = accumHalfFloat ? 1 : 0;
    accumResolveMat.uniforms.uGain.value = Math.max(0.1, opts?.exposureGain ?? 1);
    accumResolveMat.uniforms.uShadowLift.value = Math.max(0, opts?.shadowLift ?? 0);
    accumResolveMat.uniforms.uUseFixedGround.value = opts?.useFixedGround ? 1 : 0;
    accumResolveMat.uniforms.uDither.value = dither;
    blit(renderer, accumResolveQuad, latest.texture);

    renderer.autoClear = prevAutoClear;
    renderer.setRenderTarget(prevTarget);
  };

  const endAccumulation = () => {
    rtAccumFrame?.dispose(); rtAccumFrame = null;
    rtAccumA?.dispose(); rtAccumA = null;
    rtAccumB?.dispose(); rtAccumB = null;
    rtFixedBase?.dispose(); rtFixedBase = null;
    accumWeightSum = 0;
    accumPing = 0;
  };

  return {
    get softScale() {
      return scale;
    },
    set softScale(s: number) {
      scale = Math.max(1, s);
      resize();
    },
    setSoftScale: (s: number) => {
      scale = Math.max(1, s);
      resize();
    },
    setSize: (width: number, height: number) => {
      fullW = Math.max(1, Math.floor(width));
      fullH = Math.max(1, Math.floor(height));
      resize();
    },
    setPixelArt: (rows: number) => {
      const next = Number.isFinite(rows) && rows > 0 ? Math.round(rows) : 0;
      if (next === pixelRows) return;
      pixelRows = next;
      resize();
    },
    renderSize: () => ({ width: w, height: h }),
    softActive: () => scale > 1.0001 && pixelRows === 0,
    render,
    softSize: () => ({ width: softW(), height: softH() }),
    setBloom: (cfg: Partial<BloomConfig>) => {
      Object.assign(bloom, cfg);
      if (cfg.scale !== undefined) {
        rtBloomA.setSize(bloomW(), bloomH());
        rtBloomB.setSize(bloomW(), bloomH());
        rtRay.setSize(bloomW(), bloomH());
      }
    },
    getBloom: () => ({ ...bloom }),
    setGodRays: (cfg: Partial<GodRayConfig>) => {
      Object.assign(rays, cfg);
    },
    getGodRays: () => ({ ...rays }),
    setShimmer: (amount: number, timeSec: number) => {
      shimmerAmt = Math.max(0, Math.min(1, amount));
      shimmerTime = timeSec;
    },
    setSun: (dirWorld: THREE.Vector3 | null, altitudeDeg: number) => {
      if (dirWorld) {
        sunDirWorld = (sunDirWorld ?? new THREE.Vector3()).copy(dirWorld);
      } else {
        sunDirWorld = null;
      }
      sunAltDeg = altitudeDeg;
    },
    setDither: (amount: number) => {
      dither = Math.max(0, amount);
    },
    getDither: () => dither,
    setReconstruct: (mode: 'catmull' | 'bilinear') => {
      baseCatmull = mode === 'bilinear' ? 0 : 1;
      opaqueMat.uniforms.uCatmull.value = baseCatmull;
      overMat.uniforms.uCatmull.value = baseCatmull;
      extMaskMat.uniforms.uCatmull.value = baseCatmull;
      extFrontMat.uniforms.uCatmull.value = baseCatmull;
    },
    setAntiAlias: (on: boolean) => { antiAlias = !!on; },
    setInteracting: (active: boolean) => {
      if (interacting === active) return;
      interacting = active;
      // uCatmull/uDenoise 는 조작 중에도 켜 두어 temporalUpscale 로 생긴 빈 픽셀 구름이 사라져 보이지 않게 합니다.
      opaqueMat.uniforms.uCatmull.value = baseCatmull;
      overMat.uniforms.uCatmull.value = baseCatmull;
      extMaskMat.uniforms.uCatmull.value = baseCatmull;
      extFrontMat.uniforms.uCatmull.value = baseCatmull;
      const den = volumetricDenoise ? 1 : 0;
      extMaskMat.uniforms.uDenoise.value = den;
      extFrontMat.uniforms.uDenoise.value = den;
    },
    lastRayGain: () => rayGain,
    beginAccumulation,
    renderAccumStep,
    resolveAccumulation,
    endAccumulation,
    setStaggeredCompile: (enabled: boolean) => { staggeredCompile = !!enabled; },
    prewarmShadersStep,
    wasDeferredForCompile: () => deferredLastFrame,
    setTerrainDistance: (on: boolean) => {
      if (terrainDistOn !== !!on) lastTerrainPassKey = '';
      terrainDistOn = !!on;
    },
    setTerrainLit: (on: boolean) => { terrainLitOn = !!on; },
    setVolumetricDenoise: (on: boolean) => {
      volumetricDenoise = !!on;
      const den = volumetricDenoise ? 1 : 0;
      extMaskMat.uniforms.uDenoise.value = den;
      extFrontMat.uniforms.uDenoise.value = den;
    },
    terrainLitTexture: () => (terrainLitOn ? rtLit.texture : null),
    terrainLit2Texture: () => (terrainLitOn ? rtLit.textures[1] : null),
    setExternalSky: (tex: THREE.Texture | null) => { externalSky = tex; },
    prepareTerrainDistance,
    terrainDistanceTexture: () => activeDistTex(),
    dispose: () => {
      rtDist.dispose();
      rtLit.dispose();
      rtSky.dispose();
      rtCloud.dispose();
      rtCloudBelow.dispose();
      rtPixel.dispose();
      copyMat.dispose();
      rtScene.dispose();
      rtBloomA.dispose();
      rtBloomB.dispose();
      rtRay.dispose();
      quad.dispose();
      opaqueMat.dispose();
      overMat.dispose();
      extMaskMat.dispose();
      extFrontMat.dispose();
      brightMat.dispose();
      blurMat.dispose();
      rayMat.dispose();
      bloomMat.dispose();
      fxaaMat.dispose();
      accumBlendMat.dispose();
      accumResolveMat.dispose();
      endAccumulation();
    },
  };
}

// ── CPU/네이티브 2D 후처리 · 장노출 누적 해소 캔버스 (SceneComposerShaders.ts 동치) ──

function clampF32(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clampNum(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function ditherNoiseJs(px: number, py: number): number {
  const d = px * 0.06711056 + py * 0.00583715;
  const f1 = d - Math.floor(d);
  const p = 52.9829189 * f1;
  return p - Math.floor(p);
}

function linearToSrgbJs(c: number): number {
  const x = clampNum(c, 0, 1);
  return x < 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

function asinhJs(x: number): number {
  return Math.log(x + Math.sqrt(x * x + 1));
}

function acesFilmJs(x: number): number {
  const num = x * (2.51 * x + 0.03);
  const den = x * (2.43 * x + 0.59) + 0.14;
  return clampNum(num / den, 0, 1);
}

function sampleBilinearRgbaF32Js(
  img: Float32Array, w: number, h: number, uvX: number, uvY: number,
  out: [number, number, number],
): void {
  const cx = Math.fround(Math.fround(uvX * w) - 0.5);
  const cy = Math.fround(Math.fround(uvY * h) - 0.5);
  const fx0 = Math.floor(cx);
  const fy0 = Math.floor(cy);
  const tx = Math.fround(cx - fx0);
  const ty = Math.fround(cy - fy0);
  const x0 = fx0 < 0 ? 0 : fx0 >= w ? w - 1 : fx0;
  const x1 = fx0 + 1 < 0 ? 0 : fx0 + 1 >= w ? w - 1 : fx0 + 1;
  const y0 = fy0 < 0 ? 0 : fy0 >= h ? h - 1 : fy0;
  const y1 = fy0 + 1 < 0 ? 0 : fy0 + 1 >= h ? h - 1 : fy0 + 1;
  const o00 = (y0 * w + x0) * 4;
  const o10 = (y0 * w + x1) * 4;
  const o01 = (y1 * w + x0) * 4;
  const o11 = (y1 * w + x1) * 4;
  const itx = Math.fround(1 - tx);
  const ity = Math.fround(1 - ty);
  for (let c = 0; c < 3; c++) {
    const top = Math.fround(Math.fround(img[o00 + c] * itx) + Math.fround(img[o10 + c] * tx));
    const bot = Math.fround(Math.fround(img[o01 + c] * itx) + Math.fround(img[o11 + c] * tx));
    out[c] = Math.fround(Math.fround(top * ity) + Math.fround(bot * ty));
  }
}

export interface SkyPostCanvasParams {
  w: number;
  h: number;
  bloomW: number;
  bloomH: number;
  encodeSrgb: boolean;
  bloomStrength: number;
  threshold: number;
  knee: number;
  rayStrength: number;
  dither: number;
  sceneIn: Float32Array;
  rayIn?: Float32Array | null;
  gen?: number;
  cancelled?: () => boolean;
}

/** JS 참조 구현 — SceneComposerShaders 2D 후처리(BRIGHT → 5탭 가우시안 H+V → BLOOM+RAY → sRGB+DITHER). C++ canvasSkyPostProcess 와 바이트 동일. */
export function composeSkyPostCanvasJs(params: SkyPostCanvasParams): Float32Array {
  const { w, h, bloomW, bloomH, encodeSrgb, sceneIn, rayIn } = params;
  const out = new Float32Array(w * h * 4);
  const bloomStrength = Math.fround(params.bloomStrength);
  const threshold = Math.fround(params.threshold);
  const knee = Math.fround(params.knee);
  const rayStrength = Math.fround(params.rayStrength);
  const ditherD = params.dither;
  const bloomOn = params.bloomStrength > 0.001 && bloomW > 0 && bloomH > 0;
  const rayOn = !!rayIn && rayIn.length >= w * h && params.rayStrength > 0;

  let bloomA: Float32Array | null = null;
  const tmp0: [number, number, number] = [0, 0, 0];
  const tmp1p: [number, number, number] = [0, 0, 0];
  const tmp1m: [number, number, number] = [0, 0, 0];
  const tmp2p: [number, number, number] = [0, 0, 0];
  const tmp2m: [number, number, number] = [0, 0, 0];

  if (bloomOn) {
    bloomA = new Float32Array(bloomW * bloomH * 4);
    const bloomB = new Float32Array(bloomW * bloomH * 4);
    const twoKnee = Math.fround(2 * knee);
    const fourKneeEps = Math.fround(Math.fround(4 * knee) + Math.fround(1e-5));
    const eps1e5 = Math.fround(1e-5);

    for (let y = 0; y < bloomH; y++) {
      const uvY = Math.fround(Math.fround(y + 0.5) / bloomH);
      for (let x = 0; x < bloomW; x++) {
        const uvX = Math.fround(Math.fround(x + 0.5) / bloomW);
        sampleBilinearRgbaF32Js(sceneIn, w, h, uvX, uvY, tmp0);
        const r = tmp0[0], g = tmp0[1], b = tmp0[2];
        let l = r > g ? r : g;
        if (b > l) l = b;
        let soft = clampF32(Math.fround(Math.fround(l - threshold) + knee), 0, twoKnee);
        soft = Math.fround(Math.fround(soft * soft) / fourKneeEps);
        const diff = Math.fround(l - threshold);
        const num = soft > diff ? soft : diff;
        const den = l > eps1e5 ? l : eps1e5;
        const contrib = Math.fround(num / den);
        const o = (y * bloomW + x) * 4;
        bloomA[o] = Math.fround(r * contrib);
        bloomA[o + 1] = Math.fround(g * contrib);
        bloomA[o + 2] = Math.fround(b * contrib);
        bloomA[o + 3] = 1;
      }
    }

    const kW0 = Math.fround(0.2270270270);
    const kW1 = Math.fround(0.3162162162);
    const kW2 = Math.fround(0.0702702703);
    const kOff1 = Math.fround(1.3846153846);
    const kOff2 = Math.fround(3.2307692308);
    const stepX = Math.fround(1 / bloomW);
    const off1X = Math.fround(stepX * kOff1);
    const off2X = Math.fround(stepX * kOff2);

    for (let y = 0; y < bloomH; y++) {
      const uvY = Math.fround(Math.fround(y + 0.5) / bloomH);
      for (let x = 0; x < bloomW; x++) {
        const uvX = Math.fround(Math.fround(x + 0.5) / bloomW);
        sampleBilinearRgbaF32Js(bloomA, bloomW, bloomH, uvX, uvY, tmp0);
        sampleBilinearRgbaF32Js(bloomA, bloomW, bloomH, Math.fround(uvX + off1X), uvY, tmp1p);
        sampleBilinearRgbaF32Js(bloomA, bloomW, bloomH, Math.fround(uvX - off1X), uvY, tmp1m);
        sampleBilinearRgbaF32Js(bloomA, bloomW, bloomH, Math.fround(uvX + off2X), uvY, tmp2p);
        sampleBilinearRgbaF32Js(bloomA, bloomW, bloomH, Math.fround(uvX - off2X), uvY, tmp2m);
        const o = (y * bloomW + x) * 4;
        for (let c = 0; c < 3; c++) {
          let acc = Math.fround(tmp0[c] * kW0);
          acc = Math.fround(acc + Math.fround(tmp1p[c] * kW1));
          acc = Math.fround(acc + Math.fround(tmp1m[c] * kW1));
          acc = Math.fround(acc + Math.fround(tmp2p[c] * kW2));
          acc = Math.fround(acc + Math.fround(tmp2m[c] * kW2));
          bloomB[o + c] = acc;
        }
        bloomB[o + 3] = 1;
      }
    }

    const stepY = Math.fround(1 / bloomH);
    const off1Y = Math.fround(stepY * kOff1);
    const off2Y = Math.fround(stepY * kOff2);
    for (let y = 0; y < bloomH; y++) {
      const uvY = Math.fround(Math.fround(y + 0.5) / bloomH);
      for (let x = 0; x < bloomW; x++) {
        const uvX = Math.fround(Math.fround(x + 0.5) / bloomW);
        sampleBilinearRgbaF32Js(bloomB, bloomW, bloomH, uvX, uvY, tmp0);
        sampleBilinearRgbaF32Js(bloomB, bloomW, bloomH, uvX, Math.fround(uvY + off1Y), tmp1p);
        sampleBilinearRgbaF32Js(bloomB, bloomW, bloomH, uvX, Math.fround(uvY - off1Y), tmp1m);
        sampleBilinearRgbaF32Js(bloomB, bloomW, bloomH, uvX, Math.fround(uvY + off2Y), tmp2p);
        sampleBilinearRgbaF32Js(bloomB, bloomW, bloomH, uvX, Math.fround(uvY - off2Y), tmp2m);
        const o = (y * bloomW + x) * 4;
        for (let c = 0; c < 3; c++) {
          let acc = Math.fround(tmp0[c] * kW0);
          acc = Math.fround(acc + Math.fround(tmp1p[c] * kW1));
          acc = Math.fround(acc + Math.fround(tmp1m[c] * kW1));
          acc = Math.fround(acc + Math.fround(tmp2p[c] * kW2));
          acc = Math.fround(acc + Math.fround(tmp2m[c] * kW2));
          bloomA[o + c] = acc;
        }
        bloomA[o + 3] = 1;
      }
    }
  }

  for (let y = 0; y < h; y++) {
    const uvY = Math.fround(Math.fround(y + 0.5) / h);
    const py = y + 0.5;
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      let r = sceneIn[o], g = sceneIn[o + 1], b = sceneIn[o + 2];
      if (bloomA) {
        const uvX = Math.fround(Math.fround(x + 0.5) / w);
        sampleBilinearRgbaF32Js(bloomA, bloomW, bloomH, uvX, uvY, tmp0);
        r = Math.fround(r + Math.fround(tmp0[0] * bloomStrength));
        g = Math.fround(g + Math.fround(tmp0[1] * bloomStrength));
        b = Math.fround(b + Math.fround(tmp0[2] * bloomStrength));
      }
      const shade = rayOn ? rayIn![y * w + x] : 0;
      const mul = Math.fround(1 - Math.fround(shade * rayStrength));
      let rd: number = Math.fround(r * mul);
      let gd: number = Math.fround(g * mul);
      let bd: number = Math.fround(b * mul);
      if (encodeSrgb) {
        rd = linearToSrgbJs(rd);
        gd = linearToSrgbJs(gd);
        bd = linearToSrgbJs(bd);
      }
      if (ditherD > 0) {
        const dOff = (ditherNoiseJs(x + 0.5, py) - 0.5) * (ditherD / 255);
        rd += dOff; gd += dOff; bd += dOff;
      }
      out[o] = rd;
      out[o + 1] = gd;
      out[o + 2] = bd;
      out[o + 3] = 1;
    }
  }
  return out;
}

/** C++ 네이티브 우선 2D 후처리 합성(취소 시 null, 미지원/실패 시 JS 폴백, 결과 바이트 동일). */
export async function composeSkyPostCanvasAsync(params: SkyPostCanvasParams): Promise<Float32Array | null> {
  if (params.cancelled?.() || isNativeBakeGenStale('canvas', params.gen)) return null;
  const nativeOut = await nativeCanvasSkyPost(params);
  if (params.cancelled?.() || isNativeBakeGenStale('canvas', params.gen)) return null;
  return nativeOut ?? composeSkyPostCanvasJs(params);
}

export interface ResolveAccumCanvasParams {
  w: number;
  h: number;
  encodeAccum: boolean;
  useFixedGround: boolean;
  gain: number;
  asinhK: number;
  shadowLift: number;
  dither: number;
  accumIn: Float32Array;
  baseIn?: Float32Array | null;
  gen?: number;
  cancelled?: () => boolean;
}

/** JS 참조 구현 — SceneComposerShaders ACCUM_RESOLVE_FRAG 동치(Asinh/ACES + 고정 지형 + Jimenez 디더). C++ canvasResolveAccumF32 와 바이트 동일. */
export function resolveAccumCanvasJs(params: ResolveAccumCanvasParams): Float32Array {
  const { w, h, encodeAccum, useFixedGround, gain, asinhK, shadowLift, dither, accumIn, baseIn } = params;
  const out = new Float32Array(w * h * 4);
  const asinhS = asinhK > 0 ? asinhJs(asinhK) : 1;
  const invGamma = 1 / 2.2;
  const baseGain = Math.max(1, gain * 0.55);
  const baseLift = shadowLift * 0.5;
  const fixGnd = useFixedGround && !!baseIn;

  const tonemap = (c: number): number =>
    asinhK > 0
      ? Math.pow(clampNum(asinhJs(asinhK * c) / asinhS, 0, 1), invGamma)
      : Math.pow(acesFilmJs(c), invGamma);

  for (let y = 0; y < h; y++) {
    const py = y + 0.5;
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      let r: number, g: number, b: number;
      if (fixGnd && baseIn![o + 3] > 0.5) {
        const bR = Math.pow(baseIn![o] > 0 ? baseIn![o] : 0, 2.2);
        const bG = Math.pow(baseIn![o + 1] > 0 ? baseIn![o + 1] : 0, 2.2);
        const bB = Math.pow(baseIn![o + 2] > 0 ? baseIn![o + 2] : 0, 2.2);
        r = tonemap(bR * baseGain + baseLift * (1 - Math.exp(-bR * 4)));
        g = tonemap(bG * baseGain + baseLift * (1 - Math.exp(-bG * 4)));
        b = tonemap(bB * baseGain + baseLift * (1 - Math.exp(-bB * 4)));
      } else {
        const lR0 = (encodeAccum ? accumIn[o] : Math.pow(accumIn[o] > 0 ? accumIn[o] : 0, 2.2)) * gain;
        const lG0 = (encodeAccum ? accumIn[o + 1] : Math.pow(accumIn[o + 1] > 0 ? accumIn[o + 1] : 0, 2.2)) * gain;
        const lB0 = (encodeAccum ? accumIn[o + 2] : Math.pow(accumIn[o + 2] > 0 ? accumIn[o + 2] : 0, 2.2)) * gain;
        r = tonemap(lR0 + shadowLift * (1 - Math.exp(-lR0 * 4)));
        g = tonemap(lG0 + shadowLift * (1 - Math.exp(-lG0 * 4)));
        b = tonemap(lB0 + shadowLift * (1 - Math.exp(-lB0 * 4)));
      }
      const dOff = (ditherNoiseJs(x + 0.5, py) - 0.5) * (dither / 255);
      out[o] = r + dOff;
      out[o + 1] = g + dOff;
      out[o + 2] = b + dOff;
      out[o + 3] = 1;
    }
  }
  return out;
}

/** C++ 네이티브 우선 장노출 누적 해소(취소 시 null, 미지원/실패 시 JS 폴백, 결과 바이트 동일). */
export async function resolveAccumCanvasAsync(params: ResolveAccumCanvasParams): Promise<Float32Array | null> {
  if (params.cancelled?.() || isNativeBakeGenStale('canvas', params.gen)) return null;
  const nativeOut = await nativeCanvasResolveAccum(params);
  if (params.cancelled?.() || isNativeBakeGenStale('canvas', params.gen)) return null;
  return nativeOut ?? resolveAccumCanvasJs(params);
}
