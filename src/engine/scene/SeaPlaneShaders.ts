/**
 * SeaPlaneShaders.ts — 해수면 구면 투영 · 수심/포말 · 프레넬/윤슬 GLSL 셰이더 모음.
 * SeaPlane.ts 에서 GPU 셰이더 문자열을 분리해 관리합니다.
 */
import { DEM_GLSL, demGlsl } from '../../utils/terrain/demTiles';
import { GROUND_PROJECT_GLSL } from './groundProjection';
import { ATMOSPHERE_GLSL, GROUND_DISPLAY_GLSL } from '../../utils/weather/atmosphere';
import { CLOUD_SHADOW_GLSL } from '../../utils/weather/cloudShadowMap';
import { TERRAIN_DIST_GLSL } from './SceneComposer';
import { LIT2_ENCODE_GLSL } from './terrainLook';
import { GROUND_AERIAL_LUT_GLSL } from '../atmosphere/brunetonAerialGlsl';

export const SEA_VERT = /* glsl */ `
precision highp float;
${demGlsl('dem', { bicubic: false, despike: false, shore: false })}
${demGlsl('seaMask', { bicubic: false, despike: false, shore: false })}
${GROUND_PROJECT_GLSL}
uniform float uObsElevM;
uniform float uEyeHeightM;
uniform float uShoreLegacy;   // 1 이면 옛 물가 규칙 (판정이 A/B 로 씁니다)
uniform float uShoreOverlapM; // 물가에서 겹쳐 그릴 폭 (m)
uniform float uShoreMode;     // 1 이면 프래그먼트가 dem_shoreField 로 수심·기울기 계산 — 정점 4회 조회 생략
uniform float uDepthOnly;     // 1 이면 깊이만 기록(볼륨 하늘 시 LAYER_MID 용) — 바닥 기울기 DEM 조회 생략
varying float vDistM;
varying float vSlantM;   // 눈에서 수면까지 직선 경사거리 (m) — TerrainField 와 동일 기준
varying float vDepthM;   // 수심 (m) — 물가 표현의 재료 (5단계)
varying float vWater;    // 1 = 물, 0 = 뭍 (프래그먼트에서 버립니다)
varying float vSeaDeep;  // 1 = 광역 해저 DEM 수심 3m 이상 심해 (빈 MVT 타일이 바다를 자르지 못하게 보호)
varying float vElevM;    // 정점 기준 해발고도 (m) — 침수 해저에서 MVT 육지 보정 차단용
varying float vBedSlope; // 바닥 기울기 (rise/run) — 포말 폭을 정합니다
varying vec3  vGround;
// 눈(메시 원점)에서 이 점으로 가는 단위 방향. 하늘 되비침의 거울 방향을
// 여기서 뒤집어 씁니다 (프래그먼트 셰이더 주석 참고).
varying vec3  vViewDir;

/** ⚠ TerrainField 의 groundAtEye 와 **같은 식**이어야 합니다. */
float groundAtEye() {
  if (uDemValid > 0.5 && dem_inside(vec2(0.0)) > 0.5) return dem_elevationAt(vec2(0.0));
  return uObsElevM;
}

void main() {
  vec2  g = vec2(position.x, position.z);
  float r = position.y;
  float eye = groundAtEye() + uEyeHeightM;

  // 수평선 너머는 안 보입니다 — 거리를 잘라 정점을 수평선에 모읍니다.
  float dHor = sqrt(2.0 * GP_R_EARTH * max(eye, 0.01));
  float d = length(g);
  vec2 gc = d > dHor ? g * (dHor / max(d, 1e-4)) : g;

  vDistM = min(d, dHor);
  float dzM = -eye - vDistM * vDistM / (2.0 * GP_R_EARTH);
  vSlantM = sqrt(vDistM * vDistM + dzM * dzM);

  // ── 수심 ────────────────────────────────────────────────────────────────
  // ⚠ 여기에 함정이 둘 있고 **둘 다 "0 을 0m 로 믿는 것"** 입니다.
  //
  //  ① 패치 **밖**을 0 으로 두면 수심 0m, 즉 온 바다가 물가가 되어 포말이
  //     수평선까지 깔립니다.
  //  ② 패치 **안**이라도 Terrarium 은 **먼바다를 정확히 0 으로 자릅니다**
  //     (조사 때 표본 1024개 중 406개가 정확히 0). 그걸 0m 로 믿으면 바닥이
  //     그대로 다 비치고 포말이 1 이 되어, 만 전체가 밝은 모래펄로 그려집니다.
  //
  // 그래서 **모르는 곳은 깊다**고 둡니다. 쌍선형 보간 덕에 물가 근처는 0 이
  // 아닌 작은 값이 나오므로, 정확히 0 인 곳만 "자료 없음"으로 갈립니다.
  bool inside = uDemValid > 0.5 && dem_inside(gc) > 0.5;
  float hs = 0.0;
  if (inside) hs = dem_elevationAt(gc);

  // ── 수심, 그리고 "이 0 을 믿어도 되는가" ─────────────────────────────────
  //
  // Terrarium 은 먼바다를 **정확히 0** 으로 자릅니다. 대부도 근거리 자료는
  // 38.55% 가 정확히 0 이고, 10.21% 가 −0.5~0 입니다.
  //
  // ⚠ **이건 근거리(줌 13) 이야기입니다.** 광역 마스크 패치(줌 9)를 같은
  //   자로 재 보니 정확히 0 은 0.08% 뿐이고 43.87% 가 음수, 가장 깊은 곳이
  //   −648m — **수심이 들어 있습니다.** 낮은 줌의 바다는 육지 전용 SRTM 이
  //   아니라 해저 지형 자료에서 오기 때문입니다. 그래서 아래 "고원이라
  //   못 믿는다" 논리는 근거리에서만 필요하고, 마스크 쪽에서는 0 이하가
  //   그냥 바다입니다 (COASTLINE_PLAN 11.5절).
  //
  // 옛 규칙은 "정확히 0 = 모르는 곳 = 999m" 였습니다. 값 하나로 가르니
  // 화소 한 칸 차이로 수심이 999m 와 0.2m 를 오가고, 갯벌이 「깊은 바다 ·
  // 흰 포말 · 갈색 뭍」 격자무늬가 됐습니다.
  //
  // 가르는 **재료**를 바꿉니다: 잘린 먼바다는 값이 0 일 뿐 아니라 **기울기가
  // 0 인 고원**입니다. 반대로 진짜 얕은 바닥은 기울어져 있습니다. 그러니
  // 바닥 기울기로 "이 값을 믿을 만한가"를 정합니다 — 연속이라 격자무늬가
  // 안 생기고, **거리와 무관**합니다.
  //
  // ⚠ 두 가지를 먼저 시도했다가 판정에 걸렸습니다.
  //   ① "반경 150m 안에 뭍이 있으면 얕다" → 5단계에서 없앤 **거리 고리**를
  //      다시 들여온 것이라 물빛이 거리를 따라갔습니다(변동 69.44%).
  //   ② "값이 0 에 가까울수록 못 믿는다" → 진짜 얕은 물까지 깊게 만들어
  //      **얕을수록 밝다**가 뒤집혔습니다(0.488배).
  // 거리 판(SEA_DIST_OUT) 및 깊이 전용 패스(uDepthOnly)는 수심·포말을 안 쓰므로 4방향 DEM 조회를 건너뜁니다.
#ifdef SEA_DIST_OUT
  vBedSlope = 0.0;
  vDepthM = 30.0;
#else
#ifndef SEA_LIT_OUT
  if (uDepthOnly > 0.5) {
    vBedSlope = 0.0;
    vDepthM = 30.0;
  } else
#endif
  if (uShoreMode > 0.5) {
    vBedSlope = 0.0;
    vDepthM = uShoreLegacy > 0.5 ? 999.0 : 30.0;
  } else
  {
    float tx = max(8.0, uDemSpanM / 256.0);
    float bx = 0.0;
    float bz = 0.0;
    if (inside) {
      bx = dem_elevationAt(gc + vec2(tx, 0.0)) - dem_elevationAt(gc - vec2(tx, 0.0));
      bz = dem_elevationAt(gc + vec2(0.0, tx)) - dem_elevationAt(gc - vec2(0.0, tx));
    }
    vBedSlope = inside ? length(vec2(bx, bz)) / (2.0 * tx) : 0.0;

    // 기울기 0 인 고원이면 0(못 믿음), 조금이라도 기울어져 있으면 1(믿음).
    // 문턱 0.002 는 화소 한 칸(15m)에 3cm — 자료의 눈금(1/256m)보다 크고
    // 진짜 갯벌 기울기(약 0.0005~)보다 작은 자리입니다.
    float trust = smoothstep(0.0, 0.002, vBedSlope);
    // 먼바다는 30m 로 둡니다 — 흡수가 다 먹는 깊이라 999 와 같은 값이면서
    // 섞을 때 얌전합니다(999 와 섞으면 경계에서 수백 m 가 튑니다).
    if (uShoreLegacy > 0.5) {
      vDepthM = (inside && hs < 0.0) ? -hs : 999.0;
      vBedSlope = 1.0;   // 옛 규칙에는 기울기 개념이 없었습니다
    } else {
      vDepthM = inside ? mix(30.0, max(0.0, -hs), trust) : 30.0;
    }
  }
#endif

  vGround = vec3(gc.x, 0.0, gc.y);

  // ── 여기가 물이긴 한가 ──────────────────────────────────────────────────
  // 수심(위)은 **물빛**만 정합니다. 물이 **있는지**는 따로 물어야 합니다.
  // 예전에는 안 물었고, 그래서 해수면이 방위를 가리지 않고 수평선까지
  // 깔렸습니다. 3km 안에서는 지형 격자가 가려 주니 안 보였지만, 그 밖에는
  // 가려 줄 것이 없어 **내륙에서도 사방에 물 띠**가 났습니다(0.46°).
  //
  // ⚠ **촘촘한 것이 먼저** 입니다. 성긴 마스크를 앞에 두었더니 물가가
  // 통째로 죽었습니다 — 화소 한 칸이 243m 라 해안선이 뭍 쪽으로 뭉개지고,
  // 바닷가에 선 관측자의 발밑 물이 전부 뭍으로 읽혔습니다(대조 판정에서
  // 727화소 → 128화소). 그래서 3km 안은 30m 자료가 정하고, 성긴 마스크는
  // **그 밖에서만** 말합니다. 둘 다 없으면 예전처럼 전부 물 — 높이장이
  // 아예 없을 때의 평판 대체는 그대로 둡니다.
  float farSeaH = uSeaMaskValid > 0.5 ? seaMask_elevationExtended(gc) : 0.0;
  float hm = -1.0;
  if (inside) {
    hm = hs;
  } else if (uSeaMaskValid > 0.5) {
    hm = farSeaH;
  } else if (uDemValid > 0.5) {
    hm = dem_elevationExtended(gc);
  }
  // ⚠ 지형과 **조금 겹치게** 이어 그립니다(uShoreOverlapM) — TerrainField 의
  //   같은 이름 주석 참고. 뭍 쪽으로 조금 넘어가도 그 자리에는 지형이 위에
  //   그려지므로 보이지 않고, 두 면이 어긋나 생기던 구멍만 없어집니다.
  vWater = hm <= uShoreOverlapM ? 1.0 : 0.0;
  vSeaDeep = (uSeaMaskValid > 0.5 && farSeaH <= -3.0) ? 1.0 : 0.0;
  vElevM = hm;

  // 해수면 고도는 0 — 정의상 이것이 기준면입니다.
  vec3 p = gp_project(gc, 0.0, eye, r);
  // ⚠ 눈은 메시 원점(로컬 좌표계 원점)에 있습니다 — p 자체가 이미 "눈에서
  //   이 점으로"인 방향이라, normalize(p) 가 바로 시선 방향입니다. 카메라의
  //   실제 world Y(구 화면단위 dip 트릭 값)를 여기서 다시 읽으면 안
  //   됩니다 — 그러면 물리 눈높이(uEyeHeightM, 미터)와 화면단위 트릭이
  //   섞여 이중으로 셉니다.
  vViewDir = normalize(p);
  vec4 wp = modelMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

/**
 * 물빛 — **수심**과 **프레넬**에서 물가가 전부 따라옵니다 (5단계 + 3단계 연결).
 *
 * 49절에서 물빛을 조도 × 알베도로, 진짜 프레넬로 되돌렸습니다. 그때 고친
 * 로직(`TerrainRing.ts` 의 물 갈래)이 이 씬에는 아직 없었으므로, 여기서
 * **그 물리를 그대로 옮겨** 옵니다 — 옮기지 않으면 새 지형에 씬을 연결하는
 * 순간 노을에 하늘을 비추던 물이 다시 상수색 평면으로 되돌아갑니다.
 *
 * | 보이는 것 | 수심/각도에서 |
 * |---|---|
 * | 얕은 물의 청록 | 흡수 `exp(−k·2d)` — 붉은빛이 먼저 먹힙니다 |
 * | 바닥이 비침 | 같은 투과율로 바닥 알베도가 올라옵니다 |
 * | 물가 포말 띠 | 수심 < `uFoamDepthM` — 거리가 아니라 수심으로 재므로 폭이 경사를 따릅니다. 좁은 물길 · 내항은 끔(`seaSurfExposure`) |
 * | **노을 하늘이 비침 · 발밑은 짙은 청록** | `waterFresnel(cosV)` — 스치는 각(지평선 쪽)일수록 하늘이 이깁니다 |
 *
 * ## 시선 방향은 `vViewDir` 하나로 풉니다
 *
 * 거울 방향은 시선을 평균면(법선 = 수직) 기준으로 뒤집은 것뿐입니다 —
 * `reflect(dir,(0,1,0)) = (dir.x, −dir.y, dir.z)`. `vViewDir` 는 이미
 * "눈에서 이 점으로"인 단위벡터(버텍스 셰이더의 `normalize(p)`)라 그대로
 * 씁니다. **카메라의 world Y 는 여기서 절대 다시 읽지 않습니다** — 그건
 * 화면단위 dip 트릭 값이라, 물리 눈높이(미터)와 섞이면 이중으로 셉니다.
 *
 * ## 윤슬 — Cox-Munk 가 폭을 정합니다
 *
 * 프레넬 × 하늘만 있으면 태양 둘레가 통째로 뭉근하게 밝아질 뿐 **좁고
 * 반짝이는 길**이 안 생깁니다. 실기에서 "파도 진폭이 어마어마하게 큰지
 * 윤슬 폭이 너무 넓어 물 같지 않다"는 말이 나온 것이 이것입니다 —
 * 재 보니 밝은 길의 반높이 폭이 43~68°, 봉우리 대비는 겨우 1.06~1.19배
 * 였고, 풍속을 1 → 8 m/s 로 올려도 **꿈쩍도 안 했습니다**(항이 아예
 * 없었으니 당연합니다).
 *
 * 평균면(법선 수직) 기준으로 반각 벡터 H 를 세우면, 그 화소가 태양을 눈에
 * 보내려면 수면 조각이 얼마나 기울어야 하는지를 `H.y` 가 그대로 말해
 * 줍니다. Cox-Munk 의 경사 확률밀도
 *
 *     p = exp(−tan²θ / σ²) / (π σ² cos⁴θ),   σ² = 0.003 + 0.00512·U
 *
 * 를 그대로 씁니다 — **폭을 정하는 것은 이 σ 하나** 입니다. `TerrainRing`
 * 에서 여기에 풍속과 무관한 고정 로브를 얹었다가 폭이 29.8° 에 붙박여
 * 움직이지 않은 적이 있어, 여기서는 아예 얹지 않습니다.
 */
export const SEA_FRAG = /* glsl */ `
precision highp float;
#ifdef SEA_DIST_OUT
${demGlsl('dem', { bicubic: false, despike: false, shore: false, extended: false })}
${demGlsl('seaMask', { seaOnly: true })}
#else
${demGlsl('dem', { bicubic: false, despike: false, extended: false })}
${demGlsl('seaMask', { seaOnly: true })}
#endif
${TERRAIN_DIST_GLSL}
#ifndef SEA_DIST_OUT
${ATMOSPHERE_GLSL}
${GROUND_DISPLAY_GLSL}
${CLOUD_SHADOW_GLSL}
#endif
uniform vec3  uSurfaceIrr;
uniform vec3  uSunRadiance;
uniform float uSunAzRad;
uniform float uSunAltRad;
uniform vec3  uMoonRadiance;
uniform float uMoonAzRad;
uniform float uMoonAltRad;
uniform float uSeaDipRad;
uniform vec3  uWaterAlbedo;
uniform vec3  uBedAlbedo;     // 바닥(모래·펄) 알베도
uniform float uFoamDepthM;
uniform float uExposure;
uniform float uSaturation;
uniform float uSunAltDeg;
uniform float uLutSeaReflLut;   // 1 = 되비침을 LUT 하늘(끝색 × skyGain)로(공유 노출 모드에서만 켬)
uniform vec3  uHazeRadiance;
uniform float uAerial;
#ifndef SEA_DIST_OUT
${GROUND_AERIAL_LUT_GLSL}
#endif
uniform float uFresnel;       // 0 이면 하늘 되비침을 끕니다 (기하 판정용)
uniform float uShoreOverlapM;  // 물가에서 겹쳐 그릴 폭 (m)
uniform float uShoreLegacy;    // 1 이면 옛 물가 규칙 (정점 셰이더와 같은 값)
uniform float uShoreMode;      // §157 수심·포말 — 0 정점 보간(예전) · 1 화소마다 자료에서 (TerrainField 와 같은 값)
uniform float uSlopeVar;      // Cox-Munk 파면 경사 분산 σ² = 0.003 + 0.00512·U
uniform float uGlitter;       // 0 이면 윤슬을 끕니다 (대조 판정용)
uniform float uBeta;
uniform float uAngstrom;
uniform float uElevScale;
uniform float uOzoneDU;
uniform float uLookFill;      // §157 구름을 뚫은 햇빛 몫(terrainLook.ts) — 지형과 같은 값
uniform float uDepthOnly;     // 1 이면 깊이만 기록(볼륨 하늘 시 LAYER_MID 용) — 물빛·윤슬·포말 조기 종료
uniform sampler2D uWaterMaskTex;
uniform float uWaterMaskValid;
uniform float uWaterMaskHalfM;
uniform sampler2D uWaterMaskHiTex;
uniform float uWaterMaskHiValid;
uniform float uWaterMaskHiHalfM;
uniform float uWaterMaskHiVScale;
uniform vec2  uWaterMaskEyeOffset;
#ifdef SEA_LIT_OUT
layout(location = 1) out highp vec4 pc_fragColor1;
layout(location = 2) out highp vec4 pc_fragColor2;
${LIT2_ENCODE_GLSL}
#endif
varying float vDistM;
varying float vSlantM;
varying float vDepthM;
varying float vWater;
varying float vSeaDeep;
varying float vElevM;
varying float vBedSlope;
varying vec3  vGround;
varying vec3  vViewDir;

/** 청정 해수 흡수계수 (1/m). 붉은빛이 먼저 먹힙니다. */
const vec3 SEA_ABSORB = vec3(0.45, 0.09, 0.035);

/** 프레넬 반사율 (Schlick, 물 n=1.33 → F0 = 0.02). TerrainRing.ts 와 같은 식. */
float waterFresnel(float cosTheta) {
  float f = pow(1.0 - clamp(cosTheta, 0.0, 1.0), 5.0);
  return 0.02 + 0.98 * f;
}

#ifndef SEA_DIST_OUT
/** MVT 물 마스크(고해상도 우선, 없으면 광역)로 해당 지점의 물 비율(0~1, 범위 밖은 -1)을 읽습니다. */
float seaMvtWaterAt(vec2 g) {
  vec2 wUv = (g + uWaterMaskEyeOffset + uWaterMaskHalfM) / max(1.0, 2.0 * uWaterMaskHalfM);
  if (wUv.x <= 0.02 || wUv.x >= 0.98 || wUv.y <= 0.02 || wUv.y >= 0.98) return -1.0;
  float w = texture2D(uWaterMaskTex, wUv).g;
  if (uWaterMaskHiValid > 0.5) {
    vec2 pUv = (g + uWaterMaskEyeOffset + uWaterMaskHiHalfM) / max(1.0, 2.0 * uWaterMaskHiHalfM);
    if (pUv.x > 0.0 && pUv.x < 1.0 && pUv.y > 0.0 && pUv.y < 1.0) {
      float hiEdge = 1.0 - smoothstep(0.85, 0.99, max(abs(pUv.x * 2.0 - 1.0), abs(pUv.y * 2.0 - 1.0)));
      pUv.y *= uWaterMaskHiVScale;
      w = mix(w, texture2D(uWaterMaskHiTex, pUv).b, hiEdge);
    }
  }
  return w;
}

/** 실제 해안선 근접도(0=외해 한가운데, 1=육지 인접). 외해 DEM 링잉·양자화 단차에서 가짜 포말/얕은 물이 생기지 않게 합니다. */
float seaShoreMask(vec2 g) {
  if (uWaterMaskValid < 0.5) return 1.0;
  float wC = seaMvtWaterAt(g);
  if (wC < 0.0) return 1.0;
  float r = 45.0;
  float wE = seaMvtWaterAt(g + vec2(r, 0.0));
  float wW = seaMvtWaterAt(g - vec2(r, 0.0));
  float wS = seaMvtWaterAt(g + vec2(0.0, r));
  float wN = seaMvtWaterAt(g - vec2(0.0, r));
  float wMax = max(wC, max(max(wE, wW), max(wS, wN)));
  // 바다 폴리곤이 비어 있는 구형 타일(wMax < 0.25)이면 억제하지 않고 DEM 폴백으로 둡니다.
  if (wMax < 0.25) return 1.0;
  float wMin = wC;
  if (wE >= 0.0) wMin = min(wMin, wE);
  if (wW >= 0.0) wMin = min(wMin, wW);
  if (wS >= 0.0) wMin = min(wMin, wS);
  if (wN >= 0.0) wMin = min(wMin, wN);
  return 1.0 - smoothstep(0.35, 0.95, wMin);
}

/**
 * 파도가 들어올 만큼 트인 물가인가 (0=좁은 물길 · 내항, 1=열린 해변). 부서지는 파도는 트인 물을 달려와야 생기므로,
 * 둘레 200m 여덟 방향 가운데 지도의 물인 몫으로 잽니다(곧은 해변이면 절반, 폭 20m 물길이면 많아야 둘). 지도에 물이 빠진 곳은 1.
 */
float seaSurfExposure(vec2 g) {
  if (uWaterMaskValid < 0.5) return 1.0;
  float wC = seaMvtWaterAt(g);
  if (wC < 0.25) return 1.0;
  float open = 0.0;
  for (int i = 0; i < 8; i++) {
    float a = 0.3927 + 0.7854 * float(i);
    float w = seaMvtWaterAt(g + 200.0 * vec2(cos(a), sin(a)));
    open += w < 0.0 ? 1.0 : smoothstep(0.35, 0.65, w);
  }
  return smoothstep(0.25, 0.45, open / 8.0);
}
#endif

void main() {
  // 물이 아닌 곳에는 아무것도 안 그립니다 — 먼저 그린 옛 지면 원반이
  // 그 자리를 그대로 이어받습니다. 삼각형이 물가를 걸치면 0.5 등고선이
  // 경계가 되고, 그건 땅 격자가 vElevM <= 0 에서 버리는 자리와 같습니다.
  // 외해 연결 마스크가 있으면 바다와 단절된 내륙 0m 저지대 위에는 수면을 얹지 않습니다.
  // LinearFilter 연속 가중치(seaSoft)로 경계 0.45 까지 살짝 겹쳐 TerrainField(0.50 컷)와의 1화소 점선 틈을 막습니다.
  float seaFarSoft = seaMask_seaSoft(vGround.xz);
  float seaNearSoft = dem_seaSoft(vGround.xz);
  float seaSoft = uSeaMaskSeaValid > 0.5 ? seaFarSoft : (uDemSeaValid > 0.5 ? seaNearSoft : 1.0);
  // 정점이 성겨서(먼 쪽 수십 m) 정점 고도(vElevM)는 좁은 곶 · 가파른 물가에서 땅 위에 놓입니다 — 화소 고도로 다시 잽니다.
  float elevPx = uDemValid > 0.5 && dem_inside(vGround.xz) > 0.5 ? dem_elevationAt(vGround.xz) : vElevM;
  bool water = vWater >= 0.5 || elevPx <= uShoreOverlapM;
  if (uWaterMaskValid > 0.5 && vSeaDeep < 0.5 && (elevPx >= -0.45 || seaSoft < 0.45)) {
    vec2 wUv = (vGround.xz + uWaterMaskEyeOffset + uWaterMaskHalfM) / max(1.0, 2.0 * uWaterMaskHalfM);
    if (wUv.x > 0.02 && wUv.x < 0.98 && wUv.y > 0.02 && wUv.y < 0.98) {
      float wEdge = 1.0 - smoothstep(0.82, 0.96, max(abs(wUv.x * 2.0 - 1.0), abs(wUv.y * 2.0 - 1.0)));
      vec4 uSample = texture2D(uWaterMaskTex, wUv);
      float mvtWater = uSample.g;
      float mvtUrban = uSample.r * wEdge;
      if (uWaterMaskHiValid > 0.5) {
        vec2 pUv = (vGround.xz + uWaterMaskEyeOffset + uWaterMaskHiHalfM) / max(1.0, 2.0 * uWaterMaskHiHalfM);
        if (pUv.x > 0.0 && pUv.x < 1.0 && pUv.y > 0.0 && pUv.y < 1.0) {
          float hiEdge = 1.0 - smoothstep(0.85, 0.99, max(abs(pUv.x * 2.0 - 1.0), abs(pUv.y * 2.0 - 1.0)));
          pUv.y *= uWaterMaskHiVScale;
          mvtWater = mix(mvtWater, texture2D(uWaterMaskHiTex, pUv).b, hiEdge);
        }
      }
      // 지도의 물이고 땅 다듬기가 바다로 적은 칸은 성긴 정점 · 광역 마스크와 상관없이 바다(TerrainField 와 같은 규칙 — 땅이 더 높으면 땅이 가림).
      if (mvtWater >= 0.46 && dem_seaFlag(vGround.xz) > 0.45) { water = true; seaSoft = 1.0; }
      if (mvtWater < 0.46 && mvtUrban >= 0.45 && elevPx >= -0.45) discard;
    }
  }
  // 외해 연결 마스크가 있으면 그것만으로 정합니다. 고도까지 물이어야 한다고 하면 땅 격자가 버린 화소를 바다도 버려
  // 물가에 네모난 검은 구멍이 생깁니다(2027-01-01 누마즈). 땅이 더 높은 자리는 깊이 판정으로 땅이 가립니다.
  bool seaKnown = uSeaMaskSeaValid > 0.5 || uDemSeaValid > 0.5;
  if (seaSoft < 0.45 || !(water || seaKnown)) discard;
#ifdef SEA_DIST_OUT
  // §129 지형 거리 판에 바다도 적습니다 — B = 1 이 "바다" 표시(볼륨 하늘이 이 화소에 하늘 되비침을 칠함).
  vec4 seaDist = terrainDistEncode(vSlantM / 1000.0);
  seaDist.b = 1.0;
  gl_FragColor = seaDist;
  return;
#else
  float eyeAdapt = atm_groundEyeAdaptEff(uSunAltDeg);
#ifndef SEA_LIT_OUT
  if (uDepthOnly > 0.5) {
    gl_FragColor = vec4(0.0);
    return;
  }
#endif
  // §157 **수심·바닥 기울기(포말)는 화소마다 자료에서 읽습니다** — 어디를 그릴지(위)는 그대로 두고 칠하는 값만.
  //   거리(1.1~1.8km)·DEM 패치 가장자리·수심(-8~-16m) 모두 하드 분기 대신 연속 감쇠(smoothstep)로 풀어 직선/원형 잘림을 없애고,
  //   MVT 물 마스크가 있으면 실제 육지 인접 해안선(seaShoreMask)에서만 얕은 물·포말을 그려 외해 DEM 링잉·양자화 단차 얼룩을 차단합니다.
  float depthM = vDepthM;
  float bedSlope = vBedSlope;
  float shoreDistFade = 1.0 - smoothstep(1100.0, 1800.0, vDistM);
  if (uShoreMode > 0.5 && shoreDistFade > 0.001 && uDemValid > 0.5 && dem_inside(vGround.xz) > 0.5) {
    vec2 dUv = dem_uv(vGround.xz);
    float demEdgeFade = 1.0 - smoothstep(0.92, 0.99, max(abs(dUv.x * 2.0 - 1.0), abs(dUv.y * 2.0 - 1.0)));
    float hsFast = dem_elevationAt(vGround.xz);
    float elevFade = smoothstep(-16.0, -8.0, hsFast);
    float shoreFade = shoreDistFade * demEdgeFade * elevFade;
    if (shoreFade > 0.001) {
      float shoreMask = uShoreLegacy > 0.5 ? 1.0 : seaShoreMask(vGround.xz);
      float shoreW = shoreFade * shoreMask * smoothstep(0.45, 0.95, seaSoft);
      if (shoreW > 0.001) {
        float hbS; vec2 grS;
        float hsS = dem_shoreField(vGround.xz, hbS, grS);
        float rawSlope = length(grS);
        float trust = smoothstep(0.001, 0.006, rawSlope);
        if (uShoreLegacy > 0.5) {
          depthM = mix(999.0, hsS < 0.0 ? -hsS : 999.0, shoreW);
          bedSlope = shoreW;
        } else {
          float rawDepth = mix(30.0, max(0.0, -hsS), trust);
          depthM = mix(30.0, rawDepth, shoreW);
          bedSlope = rawSlope * shoreW;
        }
      }
    }
  }

  // 왕복 경로라 수심의 두 배를 지납니다.
  float seaEdgeBlend = smoothstep(0.45, 0.95, seaSoft);
  // 강물은 떠다니는 흙 · 유기물로 탁해 바닥이 비치지 않습니다. 강어귀에서 바다로 나가며 맑아지게 해, 강(TerrainField)과 만나는 자리의 색이 이어집니다.
  float seaClear = uDemValid > 0.5 ? dem_seaClear(vGround.xz) : 1.0;
  vec3 thru = exp(-SEA_ABSORB * 2.0 * clamp(depthM, 0.0, 40.0)) * seaEdgeBlend * seaClear;
  vec3 seaWaterAlb = mix(vec3(0.010, 0.036, 0.054), uWaterAlbedo, seaEdgeBlend * seaClear);

#ifdef SEA_LIT_OUT
  // §129 볼륨 하늘 — 색 대신 수체·바닥·포말의 알베도(rgb)만(구름 그늘은 합성이 그 자리 실제 구름으로 곱함). 하늘 되비침(프레넬)·윤슬·
  // 대기 원근·노출은 legacy 이 하늘과 같은 값으로 계산합니다(이전 대기 모형의 되비침은 박명에 하늘과 다른 색이었음).
  {
    float fd = max(0.02, uFoamDepthM);
    float fg = clamp(40.0 / (fd / max(bedSlope, 1e-5)), 0.0, 1.0);
    float fm = (1.0 - smoothstep(0.0, fd, depthM)) * fg * seaEdgeBlend * seaClear;
    if (fm > 0.004) fm *= seaSurfExposure(vGround.xz);
    // §157 알베도는 sqrt 로 적습니다(지형과 같은 규약 — TerrainField 주석). 하늘빛 몫 1(열린 바다) · 젖음 0(바다는 자기 되비침이 있음).
    gl_FragColor = vec4(sqrt(clamp(mix(seaWaterAlb + uBedAlbedo * thru, vec3(0.70, 0.71, 0.72), fm), 0.0, 1.0)), 1.0);
    pc_fragColor1 = lit2Encode(1.0, 0.0, uLookFill);
    vec4 seaDist = terrainDistEncode(vSlantM / 1000.0);
    seaDist.b = 1.0;
    pc_fragColor2 = seaDist;
    return;
  }
#endif

  // 수체가 되돌리는 몫 + 바닥이 비치는 몫. 둘 다 조도 × 알베도입니다.
  vec3 body = uSurfaceIrr * (mix(vec3(0.010, 0.036, 0.054), uWaterAlbedo, seaClear) + uBedAlbedo * thru);

  // ── 하늘 되비침 (프레넬) ─────────────────────────────────────────────────
  //
  // ⚠ uFresnel 로 끌 수 있습니다. 4단계 판정(verify-coastline.js)은
  // 화소를 R/B 우열로 땅/물을 가르는 **기하** 시험이라, 이 항을 켜 두면
  // 지평선 쪽 물이 하늘색(스치는 각 → Fv→1)으로 넘어가 파랑이 죽고 측정이
  // 무너집니다(다중 전환 측정이 986 → 821 로 떨어졌습니다). 색을 보는
  // 판정에서만 켭니다.
  vec3 col = body;
  if (uFresnel > 0.5) {
    vec3 dir = normalize(vViewDir);
    vec3 L = vec3(cos(uSunAltRad) * sin(uSunAzRad), sin(uSunAltRad),
                 -cos(uSunAltRad) * cos(uSunAzRad));
    // 평균면(법선 수직) 기준 거울 방향 — y 성분만 뒤집습니다.
    vec3 mirrorDir = vec3(dir.x, -dir.y, dir.z);
    float mirrorElevDeg = degrees(asin(clamp(mirrorDir.y, -1.0, 1.0)));
    float cosG = clamp(dot(mirrorDir, L), -1.0, 1.0);
    vec3 skyRefl = atm_skyRadiance(max(1.0, mirrorElevDeg), cosG, uSunAltDeg,
      max(0.001, uBeta), max(0.1, uAngstrom), max(0.1, uElevScale), max(50.0, uOzoneDU));
    // 바닥값은 가드이지 기여가 아닙니다 — 하늘 복사휘도가 이상할 때만
    // 검게 죽는 것을 막습니다 (49절: 상수를 깔면 태양 반대쪽 물이
    // 육지보다 밝아지는 결함이 났습니다).
    float sunWarmth = smoothstep(-2.0, 12.0, uSunAltDeg);
    // 해가 지평선 아래로 내려갈수록 반사 바닥값과 하늘 반사 휘도를 실제 하늘 어두워짐에 맞춰 감쇠합니다.
    float twilightRefl = smoothstep(-5.0, 2.0, uSunAltDeg);
    float cloudRefl = mix(0.45, 1.0, cloudShadowAt(vGround.xz));
    vec3 skyFallback = uSurfaceIrr * 0.05 * twilightRefl * mix(vec3(1.2, 0.8, 0.6), vec3(0.7, 0.95, 1.4), sunWarmth);
    skyRefl = clamp(max(skyFallback, skyRefl * mix(0.25, 1.0, twilightRefl) * cloudRefl), vec3(0.0), vec3(12.0));

    // 반사와 수체의 몫은 프레넬이 정합니다 — 발밑(cosV↑)은 수체, 지평선
    // 쪽(cosV↓)은 하늘이 이깁니다. 그 대비가 물을 물로 보이게 합니다.
    // LUT 끝색 모드(A안): 되비침 = 하늘이 쓰는 그 LUT 하늘(거울 방향) — 해석식 하늘(atm_skyRadiance)에 박명 감쇠(0.25→1)를 곱하던
    // 근사는 두 대기 모형 차이를 가리는 것이라(해 −2° 에서 바다가 하늘보다 31% 어둡고 붉었음) 이 모드에서는 쓰지 않는다.
    if (uUseLutAerial > 0.5 && uLutSkyGain > 0.0 && uLutSeaReflLut > 0.5) {
      skyRefl = clamp(max(skyFallback, terrainAerialSkyEnd(mirrorDir, L) * uLutSkyGain * cloudRefl), vec3(0.0), vec3(12.0));
    }
    float cosV = max(0.02, -dir.y);
    float Fv = waterFresnel(cosV);
    col = mix(body, skyRefl / eyeAdapt, Fv);
  }

  // ── 윤슬 (Cox-Munk) ─────────────────────────────────────────────────────
  //
  // ⚠ p 는 경사의 **확률분포**이므로 평균면(수직) 기준으로 재야 합니다.
  // 흔들린 법선에 대고 재면 같은 파도를 두 번 세는 셈입니다.
  if (uGlitter > 0.5) {
    vec3 dir = normalize(vViewDir);
    vec3 V = -dir;                       // 수면 → 눈
    vec3 L = vec3(cos(uSunAltRad) * sin(uSunAzRad), sin(uSunAltRad),
                 -cos(uSunAltRad) * cos(uSunAzRad));
    vec3 H = normalize(V + L + vec3(1e-5, 1e-4, 1e-5));
    float cosN = max(H.y, 1e-3);
    float tan2 = max(0.0, 1.0 - cosN * cosN) / (cosN * cosN);
    float sv = clamp(uSlopeVar, 1e-3, 0.025);
    float p = exp(-clamp(tan2 / sv, 0.0, 50.0)) / (3.14159265 * sv * pow(cosN, 4.0));
    p = clamp(p, 0.0, 220.0);
    float cosVg = max(0.02, V.y);
    float Fg = waterFresnel(clamp(dot(V, H), 0.0, 1.0));
    // 카메라 발밑(가파른 내려다봄·근거리)에서는 윤슬을 부드럽게 감쇠해 수평선 쪽에 집중시킵니다.
    float nearFade = smoothstep(0.45, 0.08, V.y) * smoothstep(40.0, 300.0, vDistM);
    // ⚠ 상한을 8 로 두면 윤슬이 **아예 안 보입니다.** 태양 쪽 하늘 되비침이
    // 이미 4 쯤이라 2배도 못 되고, 그 자리는 톤 곡선이 거의 평평해 화면에서
    // 251 → 255 로 끝납니다. 되비친 태양은 되비친 하늘보다 자릿수로 밝은
    // 것이 물리이므로, 잘리는 자리를 훨씬 위로 올립니다. 폭은 여전히 σ
    // 하나가 정합니다 — 상한은 봉우리 높이만 건드립니다.
    // 윤슬은 **직달광**입니다 — 구름이 가리면 같이 죽습니다. 그래야 구름이
    // 지나갈 때 물 위의 빛줄기가 함께 흐려집니다.
    vec3 glitter = uSunRadiance * cloudShadowAt(vGround.xz) * Fg
                 * (p / max(1.0, 4.0 * cosVg)) * 1.4 * nearFade;
    col += clamp(glitter, vec3(0.0), vec3(24.0)) / eyeAdapt;

    // 달빛 윤슬 (Moonlight Cox-Munk glitter)
    float moonUp = max(0.0, sin(uMoonAltRad + uSeaDipRad));
    if (moonUp > 0.0 && length(uMoonRadiance) > 1e-4) {
      vec3 Lm = vec3(cos(uMoonAltRad) * sin(uMoonAzRad), sin(uMoonAltRad),
                    -cos(uMoonAltRad) * cos(uMoonAzRad));
      vec3 Hm = normalize(V + Lm + vec3(1e-5, 1e-4, 1e-5));
      float cosNm = max(Hm.y, 1e-3);
      float tan2m = max(0.0, 1.0 - cosNm * cosNm) / (cosNm * cosNm);
      float pm = exp(-clamp(tan2m / sv, 0.0, 50.0)) / (3.14159265 * sv * pow(cosNm, 4.0));
      pm = clamp(pm, 0.0, 220.0);
      float Fgm = waterFresnel(clamp(dot(V, Hm), 0.0, 1.0));
      vec3 moonGlitter = uMoonRadiance * cloudShadowAt(vGround.xz) * Fgm
                       * (pm / max(1.0, 4.0 * cosVg)) * 1.4 * nearFade;
      col += clamp(moonGlitter, vec3(0.0), vec3(24.0)) / eyeAdapt;
    }
  }

  // ── 포말 ────────────────────────────────────────────────────────────────
  //
  // 파도가 부서지는 곳, 곧 수심이 파고에 견줄 만큼 얕은 자리입니다. 그런데
  // **수심만으로 재면 갯벌이 통째로 하얘집니다.** 바닥이 1/1000 로 완만하면
  // 수심 0.5m 인 띠가 500m 나 되기 때문입니다(대부도 근거리 자료의 10.21%가
  // 그 띠 안에 듭니다).
  //
  // 같은 파도 에너지가 넓게 퍼지면 옅어집니다. 부서지는 띠의 폭은
  // 수심 나누기 기울기라, 그 폭이 넓을수록 세기를 그만큼 나눕니다 —
  // 기준 폭 40m 는 잔파도의 쇄파대 폭입니다. 가파른 해변(기울기 0.05)이면
  // 띠가 10m 라 그대로 1, 갯벌(0.0005)이면 1000m 라 0.04 로 잦아듭니다.
  float foamDepth = max(0.02, uFoamDepthM);
  float surfWidthM = foamDepth / max(bedSlope, 1e-5);
  float foamGain = clamp(40.0 / surfWidthM, 0.0, 1.0);
  float foam = (1.0 - smoothstep(0.0, foamDepth, depthM)) * foamGain * seaClear;
  if (foam > 0.004) foam *= seaSurfExposure(vGround.xz);
  col = mix(col, uSurfaceIrr * vec3(0.70, 0.71, 0.72), foam);

  if (uAerial > 0.5) {
    vec3 T = atm_aerialTransmittance(vDistM / 1000.0, 0.0,
                                     uBeta, uAngstrom, uElevScale);
    // 연무는 하늘빛 — 되비침과 같이 지면 노출·순응을 미리 나눕니다(TerrainField 공기원근 주석, 2026-10-02).
    if (uUseLutAerial > 0.5) {
      vec3 tL, fracL;
      vec3 dirL = normalize(vViewDir);
      vec3 sunL = vec3(cos(uSunAltRad) * sin(uSunAzRad), sin(uSunAltRad), -cos(uSunAltRad) * cos(uSunAzRad));
      terrainAerialFetchW(dirL, vDistM * 0.001, sunL, max(0.001, uBeta), max(0.1, uAngstrom), max(0.1, uElevScale), tL, fracL);
      vec3 hazeL = uHazeRadiance;
      if (uLutSkyGain > 0.0) hazeL = max(terrainAerialSkyEnd(dirL, sunL) * uLutSkyGain, vec3(0.0));
      col = col * tL + hazeL * fracL / max(1e-4, uExposure * eyeAdapt);
    } else {
      col = col * T + uHazeRadiance * (1.0 - T) / max(1e-4, uExposure * eyeAdapt);
    }
  }

  gl_FragColor = vec4(atm_display_ground(col * uExposure, uSaturation, uSunAltDeg), 1.0);
#endif
}
`;

