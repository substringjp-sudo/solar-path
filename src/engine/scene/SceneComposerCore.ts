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
 * 알베도(선형 rgb)와 햇빛 몫(a = ndl × 산·구름 그림자)을 적고, 볼륨 하늘(legacy)이 그 위에 해·하늘 조도와 대기 원근,
 * 하늘과 같은 노출·표시 곡선을 입혀 지형 화소를 통째로 칠합니다. 거리 판처럼 화면에 직접 그리지 않습니다.
 */
export const LAYER_TERRAIN_LIT = 8;

import { TERRAIN_DIST_GLSL, makeBlitFrag, makeExtMaskFrag, makeExtFrontFrag, makeUpscaleFrag } from './SceneComposerShaders';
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

export const BLIT_FRAG = makeBlitFrag(CATMULL_GLSL);
export const EXT_MASK_FRAG = makeExtMaskFrag(CATMULL_GLSL, DENOISE_GLSL);
export const EXT_FRONT_FRAG = makeExtFrontFrag(CATMULL_GLSL, DENOISE_GLSL);
export const UPSCALE_FRAG = makeUpscaleFrag(CATMULL_GLSL, DENOISE_GLSL);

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
export const RAY_ALT_OFF = -8;
export const RAY_ALT_FULL = -2;
export const RAY_ALT_HIGH_FULL = 6;
export const RAY_ALT_HIGH_OFF = 12;

/**
 * 태양이 화면 밖으로 나가도 광선은 남습니다 — 실제로 화면 밖 태양의 광선이
 * 가장 흔한 구도입니다. 다만 무한정 두면 태양이 등 뒤로 갈 때까지 남으므로,
 * NDC로 이만큼 벗어나는 동안 잦아들게 합니다 (1.0 = 반화면).
 */
export const RAY_OFFSCREEN_MARGIN = 1.0;

/**
 * 디더 세기 (1/255 단위). 1이면 ±0.5단계 — 밴딩을 흩기에는 충분하고
 * 잡음으로 보이기에는 모자란 크기입니다.
 */
export const DEFAULT_DITHER = 1;

/** 0~1 구간으로 부드럽게 올리는 램프. 문턱으로 자르면 툭 튑니다. */
export function ramp(x: number, edge0: number, edge1: number): number {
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
  /** 전체 내부 캔버스 해상도 배율(0.25~1.0). 1 미만이면 전체 씬을 축소 캔버스에 그린 뒤 Bayer 지터로 화면에 확대합니다. */
  setRenderScale?: (scale: number) => void;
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
  setTerrainScale?: (scale: number) => void;
  /**
   * §126.7 — 하늘 층을 밖에서 그린 텍스처(legacy 볼륨 하늘+구름, **선형** 색 — 합성기가 sRGB 로 부호화, §127)로 바꿉니다. null 이면 하늘돔.
   * 켜져 있으면 LAYER_SOFT_SKY 를 그리지 않고 이 텍스처를 배경으로 깝니다(구름 슬랩 층은 호출자가 숨깁니다).
   */
  setExternalSky: (tex: THREE.Texture | null) => void;
  /** 하늘용 회전·줌 재투영 호모그래피(null 이면 꺼짐). */
  setExternalSkyTimewarp?: (mat: THREE.Matrix3 | null) => void;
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
