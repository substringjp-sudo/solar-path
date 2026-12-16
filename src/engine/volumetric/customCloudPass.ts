/**
 * customCloudPass.ts — ForeScape 자체 모바일 최적화 볼륨 구름 렌더러 (1~2단계).
 *
 * `@takram/three-clouds` 의 문자열 치환 패치와 무거운 4패스(ShadowPass + ShadowResolve + CloudsPass + CloudsResolve)
 * 구조를 대체하기 위한 네이티브 WebGL2/GLSL3 2패스 엔진입니다.
 *
 * 설계 핵심:
 *  1. **ShadowPass 완전 제거**: 경량 3~4스텝 태양 행진 + 원거리 일사 맵(`farSun`) + 6옥타브 해석 다중산란으로
 *     모바일 TBDR GPU(Adreno / Apple GPU)의 프레임버퍼 대역폭을 절반 이하로 축소.
 *  2. **샘플러 14개 고정**: 모바일 WebGL2 한도(16개) 대비 2유닛 여유 확보
 *     (tWeather, tMacro, tMacroLut, tShape, tTerrainDist, tFarSun, tTransmittance, tIrradiance, tNoiseTile, tWave, tGrowth, tCity, tScattering, tSingleMieScattering).
 *     매크로 문턱 LUT(64×1 RGBA DataTexture)를 하드웨어 선형 보간 텍스처로 직결해 동적 배열 인덱싱 컴파일 폭증 제거.
 *  3. **네이티브 형태 물리 1:1 이식**: 2중 시트(genusSheetB 37°·1.618× + 3D 높이 전이) + 장파장 비주기 변조(genusLsField)
 *     → 매크로 히스토그램 문턱 LUT 컷 + A|B 쌍 보간 → 고적운·층적운 세포 무늬(cells) → 운종별 수직 단면(gDome/gLens/gDomeL)
 *     → 적운 꽃양배추 표면 혹(billow, 2옥타브×9방향) / 파동장(wave) → 3D 침식·카빙·권운 실타래
 *     → `densityProfile` + `scatteringCoefficient` 소광 계수 1:1 일치.
 *  4. **해석적 층간 빈 공간 점프(Analytical Shell Skipping) + 기본 highp / 부분 mediump 정밀도 지정**:
 *     층 사이 수 km 빈 공기를 1스텝에 건너뛰어 3층 복합 장면에서도 구름 내부 보폭을 정밀 유지.
 *  5. **네이티브 2×2(1/4) 체커보드 시간 업스케일 + 시간 수렴 TAA**:
 *     정지 화면에서도 활성 셀을 히스토리와 시간 누적 블렌딩해 2×2 체커보드 격자 없이 16프레임 내 매끄럽게 수렴.
 */
import {
  ClampToEdgeWrapping,
  Data3DTexture,
  DataTexture,
  GLSL3,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  Mesh,
  NearestFilter,
  NoColorSpace,
  OrthographicCamera,
  PlaneGeometry,
  RawShaderMaterial,
  RedFormat,
  RGBAFormat,
  Scene,
  Texture,
  UnsignedByteType,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { mulberry32 as rng } from '../../utils/math';

/** 2×2 Bayer 체커보드 순서 (4프레임에 걸쳐 전체 격자 완전 수렴). */
const BAYER_2X2: readonly [number, number][] = [
  [0, 0], [1, 1], [1, 0], [0, 1],
];

/** 모바일 경량 뭉게구름 혹(billow): 2옥타브 × 9방향 = 18개 (Takram 패치 36개 대비 삼각함수 절반). */
const BILLOW_PER = 9;
const BILLOW_OCT = 2;
const BILLOW_DIR_COUNT = BILLOW_PER * BILLOW_OCT;

function makeBillowDirections(seed = 1): Vector4[] {
  const r = rng(seed * 104729 + 7);
  const out: Vector4[] = [];
  for (let i = 0; i < BILLOW_DIR_COUNT; i++) {
    const u = 2 * r() - 1;
    const th = 2 * Math.PI * r();
    const s = Math.sqrt(Math.max(0, 1 - u * u));
    out.push(new Vector4(s * Math.cos(th), s * Math.sin(th), u, 2 * Math.PI * r()));
  }
  return out;
}

const FULLSCREEN_VERT = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/**
 * Pass 1: 모바일 최적화 구면 볼륨 레이마처 (GLSL 300 es).
 * - 구면 교차 및 지구 좌표: highp
 * - 밀도 평가, 2중 시트/장파장, 매크로 LUT 컷, 세포/혹/파동장 형태, 3D 침식/권운 결, 다중산란: mediump
 */
const CLOUD_RAYMARCH_FRAG = /* glsl */ `
precision highp float;
precision mediump int;
precision mediump sampler3D;

in vec2 vUv;
layout(location = 0) out vec4 fragColor;
layout(location = 1) out vec4 fragDepth;

// ── 14개 고정 샘플러 (모바일 16유닛 한도 대비 2유닛 여유, 하늘과 동일한 Bruneton 4D 산란 LUT 공유) ──
uniform sampler2D tWeather;       // 1. 4층 로컬 날씨 타일 (RGBA)
uniform sampler2D tMacro;         // 2. 256x256 GPU PDE 또는 2N×N A|B 거시 기상장 (RGBA)
uniform sampler2D tMacroLut;      // 3. 64×1 매크로 히스토그램 문턱 LUT (RGBA, LinearFilter)
uniform sampler3D tShape;         // 4. 3D Worley-Perlin 구름 셰이프 노이즈 (평균 0.7906, SD 0.0785)
uniform sampler2D tTerrainDist;   // 5. 지형 거리 버퍼 (log2 인코딩)
uniform sampler2D tFarSun;        // 6. 원거리 일사 투과율 맵
uniform sampler2D tTransmittance; // 7. Bruneton 대기 태양 투과율 LUT
uniform sampler2D tIrradiance;    // 8. Bruneton 대기 하늘 조도 LUT
uniform sampler2D tNoiseTile;     // 9. 세포 무늬(RGB) + 가장자리 거칠기(A) 256² 타일
uniform sampler3D tWave;          // 10. 흐린 날/비구름 3D 파동장 (R16F, 레인 0)
uniform sampler2D tGrowth;        // 11. 4층 근거리 구름 성장 PDE 2x2 아틀라스 (R=qv, G=qc, B=w, A=m)
uniform sampler2D tCity;          // 12. 관측점 주변 ±60km 야간 도시광 지도 (R16F, 바다/암천=0)
uniform sampler3D tScattering;           // 13. Bruneton 4D Rayleigh+다중산란 LUT (256x128x32)
uniform sampler3D tSingleMieScattering;  // 14. Bruneton 4D 단일 Mie 산란 LUT (256x128x32)
uniform float uHasScatteringLut;
uniform float uGrowthOn;
uniform float uGrowthExtentM;
uniform float uGrowthStrength;

// ── 카메라 · 구면 지구 · 시간 업스케일 ──
uniform mat4 uInvProj;
uniform mat4 uCamToEcef;
uniform vec3 uCamPosEcef;         // 고도 보정된 카메라 위치 (m)
uniform vec3 uSunDir;             // 정규화 주광원 방향 (ECEF)
uniform vec3 uMoonDir;            // 정규화 달 방향 (ECEF, 동시 복사 전달)
uniform float uMoonIrrRatio;      // 태양 대비 달의 물리 복사조도 비 (연속 위상함수)
uniform float uEarthRadiusM;      // 6360000.0
uniform float uAtmosTopM;         // 6420000.0
uniform vec2 uFullSize;           // 풀해상도 구름 버퍼 크기 (px)
uniform vec2 uActiveCell;         // 2x2 체커보드 활성 셀 (0..1)
uniform float uUpscaleOn;         // 2x2 체커보드 업스케일 활성 (0/1)
uniform float uFrameIdx;          // 시간 지터용 프레임 인덱스
uniform vec2 uJitterGrid;         // 화면 비례 통일 지터 격자
uniform float uMaxRayM;           // 최대 레이마칭 거리 (m)
uniform float uMinStepM;          // 기본 1차 보폭 (m)
uniform float uPixelAngle;        // 화소 각 (rad, 세포/혹/세부 노이즈 원거리 LOD 감쇠용)
uniform int uMaxSteps;            // 1차 최대 스텝 수
uniform int uSunSteps;            // 2차 태양 행진 스텝 수 (3~4)

// ── 기상 · 접평면 좌표계 · 매크로 ──
uniform vec3 uOriginM;            // 접평면 원점 (ECEF m)
uniform vec3 uEast;               // 정규화 동쪽 벡터
uniform vec3 uNorth;              // 정규화 북쪽 벡터
uniform float uTileM;             // 로컬 날씨 타일 폭 (m, 기본 24000)
uniform float uMacroExtentM;      // 매크로 장 전체 폭 (m, 기본 768000)
uniform float uMacroOn;
uniform float uMacroMix;
uniform vec2 uMacroTexInfo;       // (isPair 0/1, halfTexel 0.5/H)
uniform vec4 uMacroDriftU;        // 매크로 격자 이류 (km)
uniform vec4 uMacroDriftV;
uniform float uTerrainOn;
uniform float uFarSunOn;
uniform float uFarSunWeight;
uniform float uFarSunHalfM;
uniform float uFarHorizonOn;
uniform vec4 uFarOrder;

// ── 4개 구름층 파라미터 · 밀도 프로파일 · 산란 소광 ──
uniform vec4 uMinHeightsM;        // 층 밑면 고도 (m)
uniform vec4 uMaxHeightsM;        // 층 꼭대기 고도 (m)
uniform vec4 uDensityScales;      // 층별 밀도 스케일
uniform vec4 uProfExpTerms;       // Takram densityProfile.expTerms
uniform vec4 uProfExponents;      // Takram densityProfile.exponents
uniform vec4 uProfLinearTerms;    // Takram densityProfile.linearTerms
uniform vec4 uProfConstTerms;     // Takram densityProfile.constantTerms
uniform float uExtUnit;           // scatteringCoefficient + absorptionCoefficient
uniform vec3 uShapeRepeat;        // Takram shapeRepeat (기본 3e-4)
uniform vec3 uShapeOffset;        // Takram shapeOffset
uniform vec4 uDensPow;            // 운종별 밀도 지수
uniform vec4 uThin;               // 굵은 규모 투명도 다양화 (genusThin)
uniform vec4 uTauVar;             // 로그정규 광학두께 분산 (genusTauVar)
uniform vec4 uIceFrac;            // 빙정 비율 (0=물방울, 1=권운/빙정)
uniform vec4 uDriftU;
uniform vec4 uDriftV;
uniform vec4 uDriftKmU;
uniform vec4 uDriftKmV;
uniform vec4 uMacroBandIdx;       // -1=없음, 0=low, 1=mid, 2=high
uniform vec4 uLife;               // xy=현재 무늬 오프셋, zw=다음 무늬 오프셋
uniform float uLifeW;
uniform float uSheetOn;           // 둘째 무늬판 B 활성 (0/1)
uniform float uLsAmt;             // 장파장 비주기 변조 세기 (기본 0.45)

// ── 운종 수직 단면 · 흐름 침식/카빙/권운 결 · 조명 감쇠 ──
uniform vec4 uGenusOn;
uniform vec4 uGenusMode;          // 0=dome, 1=lens, 2=LWP dome
uniform vec4 uGenusBase;          // 밑면 램프 비율
uniform vec4 uGenusTop;           // 상부 감쇠 지수
uniform vec4 uGenusEdge;          // 가장자리 기울기
uniform vec4 uGenusAO;            // 하늘빛 AO 세기
uniform vec4 uGenusFloor;         // 층 내부 바닥 밀도
uniform vec4 uBeamTrans;          // 층별 직사광 상층 투과율
uniform vec4 uErode;              // 평균 보존 3D 노이즈 변조 세기
uniform vec4 uCarve;              // 3D 가장자리 카빙 세기
uniform vec4 uWisp;               // 권운/상층 바람결 실타래 세기
uniform vec4 uGrain;              // 바람 방향 늘어짐 배율
uniform vec4 uGrainDir;           // 바람 방향 (rad)

// ── 네이티브 형태 물리: 세포(cells) · 뭉게 혹(billow) · 파동장(wave) ──
uniform vec4 uCellAmp;            // 레인별 세포 세기 (0=끔)
uniform vec4 uCellLamKm;          // 레인별 세포 파장 (km)
uniform vec4 uCellDir;            // 레인별 바람 방향 (rad)
uniform vec4 uTurbulence;         // 레인별 대기 불안정·시어 기반 난류 강도 [0..1]
uniform float uBillowOn;          // 뭉게구름 혹 활성 (0/1)
uniform vec4 uBillowLanes;        // 레인별 혹 활성 (0/1)
uniform vec4 uBillowP;            // (lambdaM, amp, bias, carve)
uniform vec4 uBillowDir[${BILLOW_DIR_COUNT}];
uniform float uWaveOn;            // 레인 0 파동장 활성 (0/1)
uniform vec4 uWaveBox;            // (halfM, baseM, thickM, baseBump)
uniform vec4 uWaveP;              // (tau, chi, edge, detail)
uniform vec2 uWaveDriftM;         // 파동장 바람 이동 (m)

// ── 광학 · 연무 · 야간 도시광 ──
uniform vec3 uSolarIrradiance;
uniform vec3 uSunRadToLum;
uniform vec3 uSkyRadToLum;
uniform vec3 uCityUp;
uniform vec3 uNightCloudAmb;
uniform float uCityTexOn;
uniform float uCityExtentM;
uniform vec2 uCityShiftM;
uniform float uCityFallback;
uniform vec2 uHazeP;              // (aod, alpha)
uniform float uCloudAirShade;
uniform float uCloudSkyT;
uniform float uDiff3D;
uniform float uSkyLightScale;
uniform float uGroundBounceScale;

// ── 네이티브 +@ 볼륨 물리 확장 (샘플러 추가 0개) ──
uniform vec4 uLightningPos;       // (ecefX, ecefY, ecefZ, radiusM)
uniform vec4 uLightningColor;     // (r, g, b, intensity)
uniform float uGodRayIntensity;   // 구름 틈 빛내림(Crepuscular Shafts) 세기
uniform float uRainShaftIntensity;// 구름 아래 비기둥/미류운(Rain/Virga) 세기
uniform float uRainBaseM;         // 강수 커튼 상단 고도 (m)
uniform vec4 uOrographicP;        // (seaIntensity, seaCeilingM, capIntensity, capThickM)
uniform vec4 uAnvilLanes;         // 레인별 3D 적란운 모루(Anvil) 세기
uniform float uConvectionPhase;   // 일중 대류 위상 (0..1, 0.5=중립)

const float PI = 3.14159265359;
const float RECIPROCAL_PI = 0.31830988618;
const float RECIPROCAL_PI4 = 0.07957747155;

// 지형 거리 디코딩 (SceneComposer TERRAIN_DIST_GLSL 호환)
float decodeTerrainDistM(vec4 enc) {
  if (enc.r <= 0.0001 && enc.g <= 0.0001) return 1e12;
  float v = enc.r + enc.g * (1.0 / 255.0);
  if (v >= 0.999) return 1e12;
  float km = pow(2.0, v * 10.0 - 4.0);
  return km * 1000.0;
}

// 구면 교차 (원점 = 지구 중심)
vec2 intersectSphere(vec3 ro, vec3 rd, float radius) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - radius * radius;
  float disc = b * b - c;
  if (disc < 0.0) return vec2(-1.0);
  float s = sqrt(disc);
  return vec2(-b - s, -b + s);
}

// 해석적 층간 빈 공간 점프: 현재 고도 hCur가 모든 활성 층 밖일 때, 전방 다음 활성 층 구면 경계 t 반환
float nextActiveLayerEntryT(vec3 ro, vec3 rd, float tCur, float hCur, float tEnd) {
  float bestT = tEnd + 10.0;
  for (int k = 0; k < 4; k++) {
    float ds = k == 0 ? uDensityScales.x : k == 1 ? uDensityScales.y : k == 2 ? uDensityScales.z : uDensityScales.w;
    if (ds <= 1e-6) continue;
    float lo = k == 0 ? uMinHeightsM.x : k == 1 ? uMinHeightsM.y : k == 2 ? uMinHeightsM.z : uMinHeightsM.w;
    float hi = k == 0 ? uMaxHeightsM.x : k == 1 ? uMaxHeightsM.y : k == 2 ? uMaxHeightsM.z : uMaxHeightsM.w;
    if (hi <= lo) continue;
    if (hCur < lo) {
      vec2 hit = intersectSphere(ro, rd, uEarthRadiusM + lo);
      if (hit.y > tCur + 2.0) bestT = min(bestT, hit.y);
    } else if (hCur > hi) {
      vec2 hit = intersectSphere(ro, rd, uEarthRadiusM + hi);
      if (hit.x > tCur + 2.0) bestT = min(bestT, hit.x);
    }
  }
  return bestT;
}

// Takram getLayerDensity(hf) 정확 일치
mediump vec4 getLayerDensity(mediump vec4 hf) {
  return uProfExpTerms * exp(uProfExponents * hf) + uProfLinearTerms * hf + uProfConstTerms;
}

// 매크로 A|B 쌍(2N×N) 또는 단일 GPU PDE(N×N) 텍스처 샘플 (textureSize 제거로 컴파일 IR 축소)
mediump vec4 sampleMacroPair(vec2 muv, float m) {
  vec2 c = clamp(muv, vec2(uMacroTexInfo.y), vec2(1.0 - uMacroTexInfo.y));
  if (uMacroTexInfo.x < 0.5) return texture(tMacro, c);
  return mix(texture(tMacro, vec2(c.x * 0.5, c.y)), texture(tMacro, vec2(c.x * 0.5 + 0.5, c.y)), m);
}

// 4층 근거리 구름 성장 PDE 2x2 아틀라스 샘플 (R=qv, G=qc, B=w, A=m)
mediump vec4 sampleGrowthLane(vec2 planeM, int lane) {
  float col = (lane == 1 || lane == 3) ? 1.0 : 0.0;
  float row = (lane >= 2) ? 1.0 : 0.0;
  vec2 localUv = fract(planeM / max(uGrowthExtentM, 1000.0) + 0.5);
  vec2 atlasUv = vec2(col, row) * 0.5 + (vec2(0.5 / 128.0) + localUv * (127.0 / 128.0)) * 0.5;
  return texture(tGrowth, atlasUv);
}

// 둘째 무늬판 B(37° 회전 · 1.618× 스케일) 및 분산 보존 혼합 (cloudFlowShader.ts 정확 일치)
vec2 genusSheetB(vec2 uvT) {
  return mat2(0.7986355, 0.6018150, -0.6018150, 0.7986355) * uvT * 0.6180340 + vec2(0.3712, 0.7139);
}

mediump float genusSheetW(vec2 pKm) {
  float a = sin(dot(pKm, vec2(0.2588, 0.9659)) * (6.2831853 / 37.0) + 0.7);
  float b = sin(dot(pKm, vec2(0.9063, -0.4226)) * (6.2831853 / 61.0) + 2.2);
  return smoothstep(-0.45, 0.45, 0.6 * a + 0.4 * b);
}

mediump vec4 genusSheetMix(mediump vec4 aIn, mediump vec4 bIn, mediump vec4 wIn) {
  vec4 a = clamp(vec4(aIn), vec4(0.0), vec4(1.0));
  vec4 b = clamp(vec4(bIn), vec4(0.0), vec4(1.0));
  vec4 w = clamp(vec4(wIn), vec4(0.0), vec4(1.0));
  vec4 m = mix(a, b, w);
  vec4 s = max(sqrt((vec4(1.0) - w) * (vec4(1.0) - w) + w * w), vec4(1e-3));
  vec4 dryMix = clamp(vec4(0.5) + (m - vec4(0.5)) / s, vec4(0.0), vec4(1.0));
  vec4 ua = sqrt(a);
  vec4 ub = sqrt(b);
  vec4 mu = clamp(mix(ua, ub, w), vec4(0.0), vec4(1.0));
  vec4 al = min(w, vec4(1.0) - w);
  vec4 be = max(vec4(1.0) - al, vec4(1e-3));
  vec4 denom = max(2.0 * al * be, vec4(1e-3));
  vec4 fLo = clamp((mu * mu) / denom, vec4(0.0), vec4(1.0));
  vec4 fMid = clamp((mu - 0.5 * al) / be, vec4(0.0), vec4(1.0));
  vec4 fHi = clamp(vec4(1.0) - ((vec4(1.0) - mu) * (vec4(1.0) - mu)) / denom, vec4(0.0), vec4(1.0));
  vec4 uCdf = mix(mix(fLo, fMid, step(al, mu)), fHi, step(be, mu));
  vec4 uSat = mix(mu, uCdf, step(vec4(1e-3), al));
  vec4 satMix = max(uSat * uSat, min(a, b) * vec4(0.85));
  vec4 bothSat = smoothstep(vec4(0.0), vec4(1.5 / 255.0), min(a, b));
  return clamp(mix(dryMix, satMix, bothSat), vec4(0.0), vec4(1.0));
}

// 비주기 장파장 변조 (cloudFlowShader.ts genusLsField 정확 일치)
mediump float genusLsField(vec2 pKm) {
  float a = sin(dot(pKm, vec2(0.8090, 0.5878)) * (6.2831853 / 55.0) + 1.3);
  float b = sin(dot(pKm, vec2(-0.3420, 0.9397)) * (6.2831853 / 89.0) + 4.1);
  float c = sin(dot(pKm, vec2(0.9945, -0.1045)) * (6.2831853 / 144.0) + 2.7);
  float d = sin(dot(pKm, vec2(0.4695, -0.8829)) * (6.2831853 / 37.0) + 0.6);
  return 0.5 + 0.5 * (0.38 * a + 0.28 * b + 0.18 * c + 0.16 * d);
}


// Bruneton LUT UV 매핑 (tTransmittance: [mu, r] -> 256x64)
mediump vec3 sampleTransmittanceLut(float rKm, float mu) {
  float R = uEarthRadiusM * 0.001;
  float Rt = uAtmosTopM * 0.001;
  float H = sqrt(max(0.0, Rt * Rt - R * R));
  float rho = sqrt(max(0.0, rKm * rKm - R * R));
  float d = max(0.0, -rKm * mu + sqrt(max(0.0, rKm * rKm * (mu * mu - 1.0) + Rt * Rt)));
  float dMin = Rt - rKm;
  float dMax = rho + H;
  float xMu = (d - dMin) / max(dMax - dMin, 1e-4);
  float xR = rho / max(H, 1e-4);
  vec2 uv = vec2(clamp(xMu, 0.002, 0.998), clamp(xR, 0.002, 0.998));
  return texture(tTransmittance, uv).rgb;
}

mediump vec3 sampleIrradianceLut(float rKm, float muS) {
  float R = uEarthRadiusM * 0.001;
  float Rt = uAtmosTopM * 0.001;
  float xR = clamp((rKm - R) / max(Rt - R, 1e-3), 0.008, 0.992);
  float xMuS = clamp(muS * 0.5 + 0.5, 0.008, 0.992);
  return texture(tIrradiance, vec2(xMuS, xR)).rgb;
}

// Bruneton 4D 산란 LUT (32x128x32x8 -> 256x128x32 3D 텍스처) 조회 — 하늘/지형과 동일한 대기 원근 통합
mediump vec3 sampleScattering4D(sampler3D tex, float rKm, float mu, float muS, float nu, bool rayIntersectsGround) {
  float R = uEarthRadiusM * 0.001;
  float Rt = uAtmosTopM * 0.001;
  float r = clamp(rKm, R + 0.001, Rt - 0.001);
  float H = sqrt(max(0.0, Rt * Rt - R * R));
  float rho = sqrt(max(0.0, r * r - R * R));
  float uR = 0.5 / 32.0 + (rho / max(H, 1e-4)) * (31.0 / 32.0);
  float rMu = r * clamp(mu, -1.0, 1.0);
  float disc = rMu * rMu - r * r + R * R;
  float uMu;
  if (rayIntersectsGround) {
    float d = -rMu - sqrt(max(0.0, disc));
    float dMin = r - R;
    float dMax = rho;
    uMu = 0.5 - 0.5 * (0.5 / 64.0 + (dMax <= dMin + 1e-5 ? 0.0 : (d - dMin) / (dMax - dMin)) * (63.0 / 64.0));
  } else {
    float d = -rMu + sqrt(max(0.0, disc + H * H));
    float dMin = Rt - r;
    float dMax = rho + H;
    uMu = 0.5 + 0.5 * (0.5 / 64.0 + ((d - dMin) / max(dMax - dMin, 1e-4)) * (63.0 / 64.0));
  }
  float dS = max(0.0, -R * muS + sqrt(max(0.0, R * R * (muS * muS - 1.0) + Rt * Rt)));
  float dSMin = Rt - R;
  float dSMax = H;
  float a = (dS - dSMin) / max(dSMax - dSMin, 1e-4);
  float muSMin = -0.20791169081775934;
  float D = max(0.0, -R * muSMin + sqrt(max(0.0, R * R * (muSMin * muSMin - 1.0) + Rt * Rt)));
  float A = (D - dSMin) / max(dSMax - dSMin, 1e-4);
  float uMuS = 0.5 / 32.0 + (clamp(1.0 - a / max(A, 1e-4), 0.0, 1.0) / (1.0 + a)) * (31.0 / 32.0);
  float texCoordX = clamp((nu + 1.0) * 0.5, 0.0, 1.0) * 7.0;
  float texX = floor(texCoordX);
  float lerpX = texCoordX - texX;
  vec3 uv0 = vec3((texX + uMuS) / 8.0, clamp(uMu, 0.004, 0.996), clamp(uR, 0.015, 0.985));
  vec3 uv1 = vec3((min(texX + 1.0, 7.0) + uMuS) / 8.0, clamp(uMu, 0.004, 0.996), clamp(uR, 0.015, 0.985));
  return mix(texture(tex, uv0).rgb, texture(tex, uv1).rgb, lerpX);
}

void computeBrunetonAerial(
  vec3 camPosM,
  float camH,
  vec3 rayDir,
  float distM,
  float hitH,
  vec3 sunDir,
  float muSun,
  mediump vec3 sunIrrBase,
  mediump vec3 skyIrr,
  mediump float cosTheta,
  mediump float alpha,
  float maxDistKm,
  out mediump vec3 outTrans,
  out mediump vec3 outInscatter
) {
  float distKm = min(distM * 0.001, maxDistKm);
  float hMidKm = max(0.0, (max(camH, 0.0) + max(hitH, 0.0)) * 0.0005);
  mediump float airShade = clamp(uCloudAirShade, 0.0, 1.0);
  mediump float localSunOcc = smoothstep(0.65, 0.985, cosTheta) * smoothstep(0.28, 0.88, alpha);
  mediump float phaseR = (3.0 / (16.0 * PI)) * (1.0 + cosTheta * cosTheta);
  mediump float phaseM = (3.0 / (8.0 * PI)) * (1.0 - 0.64) * (1.0 + cosTheta * cosTheta) / ((2.0 + 0.64) * pow(max(1.0 + 0.64 - 1.6 * cosTheta, 1e-2), 1.5));

  if (uHasScatteringLut > 0.5) {
    float R = uEarthRadiusM * 0.001;
    vec3 camKm = camPosM * 0.001;
    vec3 hitKm = (camPosM + rayDir * (distKm * 1000.0)) * 0.001;
    float rCam = max(length(camKm), R + 0.001);
    float rHit = max(length(hitKm), R + 0.001);
    vec3 upCam = camKm / rCam;
    vec3 upHit = hitKm / rHit;
    float mu = clamp(dot(upCam, rayDir), -1.0, 1.0);
    float muHit = clamp(dot(upHit, rayDir), -1.0, 1.0);
    float muS = clamp(dot(upCam, sunDir), -1.0, 1.0);
    float muSHit = clamp(dot(upHit, sunDir), -1.0, 1.0);
    bool groundHit = (mu < 0.0) && (rCam * rCam * (mu * mu - 1.0) + R * R >= 0.0);

    mediump vec3 tSeg;
    if (groundHit) {
      tSeg = min(sampleTransmittanceLut(rHit, -muHit) / max(sampleTransmittanceLut(rCam, -mu), vec3(1e-4)), vec3(1.0));
    } else {
      tSeg = min(sampleTransmittanceLut(rCam, mu) / max(sampleTransmittanceLut(rHit, muHit), vec3(1e-4)), vec3(1.0));
    }
    mediump vec3 sCam = sampleScattering4D(tScattering, rCam, mu, muS, cosTheta, groundHit);
    mediump vec3 sHit = sampleScattering4D(tScattering, rHit, muHit, muSHit, cosTheta, groundHit);
    mediump vec3 mCam = sampleScattering4D(tSingleMieScattering, rCam, mu, muS, cosTheta, groundHit);
    mediump vec3 mHit = sampleScattering4D(tSingleMieScattering, rHit, muHit, muSHit, cosTheta, groundHit);
    mediump vec3 inR = max(vec3(0.0), sCam - tSeg * sHit);
    mediump vec3 inM = max(vec3(0.0), mCam - tSeg * mHit);
    mediump vec3 lutInscatter = (inR * phaseR + inM * phaseM) * uSkyRadToLum;

    // 추가 에어로졸 연무 감쇠(uHazeP.x) 반영
    mediump float extraM = (uHazeP.x > 0.005) ? (0.003996 * uHazeP.x * 2.5 * distKm * exp(-hMidKm / 1.2)) : 0.0;
    outTrans = clamp(tSeg * exp(-extraM * 1.11), vec3(0.0), vec3(1.0));
    // 구름 하부 공기 그늘(airShade) 및 태양 직광 차폐(localSunOcc) 시 직사 산란 완화
    mediump float shadeScale = mix(1.0, uCloudSkyT, airShade) * (1.0 - 0.82 * localSunOcc * (1.0 - airShade));
    outInscatter = max(vec3(0.0), lutInscatter * shadeScale);
    return;
  }

  // Fallback: LUT 미제공 시 기존 해석적 Rayleigh + Mie 대기 원근
  mediump vec3 optR = vec3(0.005802, 0.013558, 0.033100) * (distKm * exp(-hMidKm / 8.0));
  mediump float betaM = 0.003996 * (1.0 + uHazeP.x * 2.5);
  mediump float optM = betaM * distKm * exp(-hMidKm / 1.2);
  outTrans = exp(-(optR + vec3(optM * 1.11)));
  float airHorMu = -sqrt(max(0.0, 2.0 * hMidKm / (uEarthRadiusM * 0.001)));
  mediump float airSunVis = smoothstep(airHorMu - 0.009, airHorMu + 0.009, muSun);
  mediump vec3 inscatterDirect = sunIrrBase * ((vec3(1.0) - exp(-optR)) * phaseR + vec3(1.0 - exp(-optM)) * phaseM)
                               * (airSunVis * (1.0 - airShade) * (1.0 - 0.94 * localSunOcc));
  mediump vec3 inscatterDiffuse = skyIrr * (RECIPROCAL_PI4 * 0.65) * (vec3(1.0) - exp(-optR))
                                * mix(1.0, uCloudSkyT, airShade);
  outInscatter = inscatterDirect + inscatterDiffuse;
}

// 구면 지수 연무층(경계층 H=1.5km 72% + 하부 대류권 H=3.2km 28%, 굴절 유효 반지름 Re=7320km)의 태양 입사 경로 Chapman 투과율
// volSurfaceHazeGlsl.ts 의 volSunHazeT 와 1:1 일치 — 평면대기 1/max(mu, 0.04) 과다 적색화 및 mu > 0.01 불연속 문턱 제거
mediump vec3 cloudSunHazeT(float hKm, float sinA, vec2 hp) {
  if (hp.x <= 0.005) return vec3(1.0);
  float h = max(0.0, hKm);
  float sa = abs(sinA);
  float ch1 = 1.0 / (sa + 0.0114 * exp(-2440.0 * sa * sa));
  float ch2 = 1.0 / (sa + 0.0165 * exp(-1145.0 * sa * sa));
  float m1 = exp(-h / 1.5) * ch1;
  float m2 = exp(-h / 3.2) * ch2;
  mediump vec3 tau0 = hp.x * pow(vec3(640.0, 550.0, 460.0) / 550.0, vec3(-hp.y));
  if (sinA < 0.0) {
    float hMin = h - 0.5 * 7320.0 * sinA * sinA;
    float hPenumbra = smoothstep(0.0, 0.18, hMin);
    if (hPenumbra <= 0.0) return vec3(0.0);
    float hSafe = max(hMin, 0.02);
    m1 = max(0.0, 2.0 * exp(-hSafe / 1.5) * 87.7 - m1);
    m2 = max(0.0, 2.0 * exp(-hSafe / 3.2) * 60.6 - m2);
    return exp(-min(tau0 * (0.72 * m1 + 0.28 * m2), vec3(40.0))) * hPenumbra;
  }
  return exp(-min(tau0 * (0.72 * m1 + 0.28 * m2), vec3(40.0)));
}

// Interleaved Gradient Noise + 황금비 시간 오프셋 (STBN 3D 텍스처 불필요)
mediump float ignJitter(vec2 fragXY) {
  float f = mod(uFrameIdx, 64.0);
  vec2 p = fragXY + vec2(f * 5.588238, f * 3.719231);
  return fract(52.9829189 * fract(0.06711056 * p.x + 0.00583715 * p.y));
}

// Henyey-Greenstein 위상함수 + Oz Volumes 8옥타브 다중산란 (전역 배열 제거 + 1 exp + 7 sqrt 등가식)
mediump float hgPhase(mediump float cosTheta, mediump float g) {
  mediump float g2 = g * g;
  return RECIPROCAL_PI4 * (1.0 - g2) / pow(max(1.0 + g2 - 2.0 * g * cosTheta, 1e-2), 1.5);
}

mediump float cloudPhase(mediump float cosTheta, mediump float atten, mediump float iceF) {
  // 물방울·빙정의 Mie 산란 위상함수는 광원(태양/달) 종류와 무관한 순수 매질 고유 특성
  mediump float g1 = mix(0.85, 0.78, iceF) * atten;
  mediump float g2 = mix(-0.32, -0.24, iceF) * atten;
  mediump float mixW = mix(0.28, 0.32, iceF);
  return mix(hgPhase(cosTheta, g1), hgPhase(cosTheta, g2), mixW);
}

mediump float approxMS(mediump float tauIn, mediump float cosTheta, mediump vec4 ph0, mediump vec4 ph1) {
  // ForeScape MULTI_SCATTER_FAST: exp(-tau * 0.5^o) = sqrt 체인으로 exp 8회 → 1회 축소 (수치 완전 동일)
  mediump float tau = clamp(tauIn, 0.0, 64.0);
  mediump float gC1 = mix(1.25, 2.15, smoothstep(-0.45, 0.75, cosTheta));
  mediump float gC2 = mix(0.28, 0.62, smoothstep(-0.45, 0.75, cosTheta));
  mediump float gSimT = 1.0 / (1.0 + gC1 * tau + gC2 * tau * tau);
  mediump float e0 = exp(-tau);
  mediump float e1 = sqrt(e0);
  mediump float e2 = sqrt(e1);
  mediump float e3 = sqrt(e2);
  mediump float e4 = sqrt(e3);
  mediump float e5 = sqrt(e4);
  mediump float e6 = sqrt(e5);
  mediump float e7 = sqrt(e6);
  mediump vec4 b0 = vec4(e0, min(e1, gSimT), min(e2, gSimT), min(e3, gSimT));
  mediump vec4 b1 = vec4(min(e4, gSimT), min(e5, gSimT), min(e6, gSimT), min(e7, gSimT));
  return dot(b0 * vec4(1.0, 0.5, 0.25, 0.125), ph0) + dot(b1 * vec4(0.0625, 0.03125, 0.015625, 0.0078125), ph1);
}

// ForeScape cloudDiffuse.ts 두-흐름 확산장 (g=0.85, K=0.75)
mediump float genusDiffuseField(mediump float tauAbove, mediump float tauTotal, mediump float k) {
  mediump float ta = max(0.0, tauAbove) * 0.15;
  mediump float tt = max(ta, max(0.0, tauTotal) * 0.15);
  if (tt <= 1e-4) return 0.0;
  mediump float T = 1.0 / (1.0 + 0.75 * tt);
  mediump float x = clamp(ta / tt, 0.0, 1.0);
  return max(0.0, (2.0 - T) * (1.0 - x) + T * x - exp(-ta * k));
}

// 고적운·층적운 Voronoi 세포 변조 (난류 강도에 따라 풍향 연신 완화 및 등방성 붕괴)
mediump float evalCellLane(vec2 pKm, float lam, float dir, mediump float lw, float footM, float turb) {
  vec2 w = vec2(sin(dir), cos(dir));
  vec2 n = vec2(-w.y, w.x);
  float aniso = mix(1.42, 1.03, clamp(turb, 0.0, 1.0));
  vec2 q = vec2(dot(pKm, w) / aniso, dot(pKm, n)) / (8.0 * max(lam, 0.25));
  float texelM = 8.0 * max(lam, 0.25) * 1000.0 / 256.0;
  float lod = max(0.0, log2(max(footM, 1.0) / max(texelM, 1.0)) - 1.0);
  mediump vec3 t = textureLod(tNoiseTile, q, lod).rgb;
  mediump float inner = clamp((t.r * 0.6 + (t.b - 0.5) * 0.44 - 0.2) / 0.12, 0.0, 1.0);
  mediump float dome = sqrt(clamp(1.0 - t.g * 0.8 / 0.9, 0.0, 1.0));
  mediump float farW = smoothstep(0.35 * lam * 1000.0, 1.2 * lam * 1000.0, footM);
  mediump float g = min(1.0, lw * 1.8);
  return g * mix(inner * (0.55 + 0.45 * dome), 0.42, farW);
}

// 모바일 경량 뭉게구름 표면 혹 (2옥타브 × 9방향, mediump)
mediump float evalBillowField(vec3 qM, float footM) {
  mediump float b = 0.0;
  float lam = max(uBillowP.x, 80.0);
  mediump float amp = 0.65;
  for (int j = 0; j < ${BILLOW_OCT}; j++) {
    mediump float fade = 1.0 - smoothstep(0.25 * lam, 0.5 * lam, footM);
    if (fade > 0.01) {
      float k = 6.2831853 / lam;
      mediump float f = 0.0;
      for (int m = 0; m < ${BILLOW_PER}; m++) {
        vec4 d = uBillowDir[j * ${BILLOW_PER} + m];
        f += cos(k * dot(d.xyz, qM) + d.w);
      }
      b += fade * amp * (2.0 * abs(f) * ${(1 / Math.sqrt(BILLOW_PER / 2)).toFixed(6)} - 1.5958);
    }
    lam *= 0.5;
    amp *= 0.55;
  }
  return b;
}

// 관측점 기준 2D 야간 도시광 지도 샘플링 (바다·암천·60km 밖은 0으로 자연 감쇠)
mediump float sampleCityLight(vec2 planeM) {
  vec2 relM = planeM - uCityShiftM;
  if (uCityTexOn > 0.5) {
    vec2 cUv = relM / max(uCityExtentM, 1000.0) + 0.5;
    mediump float edgeFade = smoothstep(0.50, 0.42, max(abs(cUv.x - 0.5), abs(cUv.y - 0.5)));
    if (edgeFade <= 0.001) return 0.0;
    return clamp(texture(tCity, clamp(cUv, vec2(0.0), vec2(1.0))).r, 0.0, 1.5) * edgeFade;
  }
  return uCityFallback * exp(-length(relM) / 25000.0);
}

// 4층 통합 밀도 평가 (ForeScape Takram 패치 체인 순서 1:1 일치:
//   2중 시트 A+B → 장파장 genusLsField → 매크로 LUT 컷 → 세포 cells → 운종 단면 gHs → billow/wave → 3D 침식/카빙 → densityProfile × extUnit)
mediump float evalCloudDensity(
  vec3 posEcef,
  float heightM,
  float footM,
  bool detailed,
  out mediump float outIce,
  out mediump float outHFrac,
  out mediump float outDepth,
  out mediump float outAO,
  out mediump float outBeamT
) {
  outIce = 0.0;
  outHFrac = 0.5;
  outDepth = 0.0;
  outAO = 0.0;
  outBeamT = 1.0;

  // 빠른 고도 범위 체크 (4층 및 계곡 운해 모두 밖이면 텍스처 조회 생략)
  vec4 thick = max(uMaxHeightsM - uMinHeightsM, vec4(1.0));
  vec4 hFrac = (vec4(heightM) - uMinHeightsM) / thick;
  vec4 inLayer = step(vec4(0.0), hFrac) * step(hFrac, vec4(1.0)) * step(vec4(1e-6), uDensityScales);
  bool inOroSea = uOrographicP.x > 0.001 && heightM >= 0.0 && heightM <= uOrographicP.y;
  if (dot(inLayer, vec4(1.0)) < 0.5 && !inOroSea) return 0.0;

  vec3 dRel = posEcef - uOriginM;
  vec2 planeM = vec2(dot(dRel, uEast), dot(dRel, uNorth));
  vec2 pKm = planeM * 0.001;
  float invTileM = 1.0 / max(uTileM, 500.0);
  vec2 baseUv = planeM * invTileM;
  mediump vec4 hf = clamp(hFrac, vec4(0.0), vec4(1.0));

  // 1) 로컬 날씨 타일 A + 둘째 무늬판 B(37°·1.618×, 3D 높이 전이) + 차등 컬 난류 변형
  mediump vec4 gLA = vec4(0.0);
  mediump vec4 gSheetDiff = vec4(0.0);
  bool lane0Wave = uWaveOn > 0.5 && inLayer.x > 0.5;
  float mipW = max(0.0, log2(max(footM, 1.0) / max(uTileM / 512.0, 1.0)));
  float invTileKm = 1000.0 * invTileM;
  vec2 k0 = vec2(uDriftKmU.x, uDriftKmV.x);
  vec2 k1 = vec2(uDriftKmU.y, uDriftKmV.y);
  vec2 k2 = vec2(uDriftKmU.z, uDriftKmV.z);
  vec2 k3 = vec2(uDriftKmU.w, uDriftKmV.w);
  float d0 = length(k0), d1 = length(k1), d2 = length(k2), d3 = length(k3);
  vec2 u0 = baseUv + vec2(uDriftU.x, uDriftV.x);
  vec2 u1 = baseUv + vec2(uDriftU.y, uDriftV.y);
  vec2 u2 = baseUv + vec2(uDriftU.z, uDriftV.z);
  vec2 u3 = baseUv + vec2(uDriftU.w, uDriftV.w);
  if (inLayer.x > 0.5 && !lane0Wave) gLA.x = textureLod(tWeather, u0 + uLife.xy, mipW).r;
  if (inLayer.y > 0.5) gLA.y = textureLod(tWeather, u1 + uLife.xy, mipW).g;
  if (inLayer.z > 0.5) gLA.z = textureLod(tWeather, u2 + uLife.xy, mipW).b;
  if (inLayer.w > 0.5) gLA.w = textureLod(tWeather, u3 + uLife.xy, mipW).a;
  if (uLifeW > 0.002) {
    mediump vec4 gLA2 = vec4(0.0);
    if (inLayer.x > 0.5 && !lane0Wave) gLA2.x = textureLod(tWeather, u0 + uLife.zw, mipW).r;
    if (inLayer.y > 0.5) gLA2.y = textureLod(tWeather, u1 + uLife.zw, mipW).g;
    if (inLayer.z > 0.5) gLA2.z = textureLod(tWeather, u2 + uLife.zw, mipW).b;
    if (inLayer.w > 0.5) gLA2.w = textureLod(tWeather, u3 + uLife.zw, mipW).a;
    gLA = mix(gLA, gLA2, uLifeW);
  }

  if (uSheetOn > 0.5) {
    mediump vec4 gLB = vec4(0.0);
    mediump vec4 gSw = vec4(0.0);
    vec2 b0 = genusSheetB(baseUv + k0 * invTileKm);
    vec2 b1 = genusSheetB(baseUv + k1 * invTileKm);
    vec2 b2 = genusSheetB(baseUv + k2 * invTileKm);
    vec2 b3 = genusSheetB(baseUv + k3 * invTileKm);
    if (inLayer.x > 0.5 && !lane0Wave) { gLB.x = textureLod(tWeather, b0 + uLife.xy, mipW).r; gSw.x = genusSheetW(pKm + k0); }
    if (inLayer.y > 0.5) { gLB.y = textureLod(tWeather, b1 + uLife.xy, mipW).g; gSw.y = genusSheetW(pKm + k1); }
    if (inLayer.z > 0.5) { gLB.z = textureLod(tWeather, b2 + uLife.xy, mipW).b; gSw.z = genusSheetW(pKm + k2); }
    if (inLayer.w > 0.5) { gLB.w = textureLod(tWeather, b3 + uLife.xy, mipW).a; gSw.w = genusSheetW(pKm + k3); }
    if (uLifeW > 0.002) {
      mediump vec4 gLB2 = vec4(0.0);
      if (inLayer.x > 0.5 && !lane0Wave) gLB2.x = textureLod(tWeather, b0 + uLife.zw, mipW).r;
      if (inLayer.y > 0.5) gLB2.y = textureLod(tWeather, b1 + uLife.zw, mipW).g;
      if (inLayer.z > 0.5) gLB2.z = textureLod(tWeather, b2 + uLife.zw, mipW).b;
      if (inLayer.w > 0.5) gLB2.w = textureLod(tWeather, b3 + uLife.zw, mipW).a;
      gLB = mix(gLB, gLB2, uLifeW);
    }
    gSheetDiff = clamp(gLA - gLB, vec4(-1.0), vec4(1.0));
    mediump vec4 gSw3D = clamp(mix(gSw, clamp(gSw * 0.44 + 0.56 * hf + 0.14 * gSheetDiff, vec4(0.0), vec4(1.0)), 0.74 * uGenusOn), vec4(0.0), vec4(1.0));
    gLA = genusSheetMix(gLA, gLB, gSw3D);
  }

  mediump vec4 cov = gLA;

  // 2) 장파장 비주기 변조 (genusLsField)
  if (uLsAmt > 0.001) {
    mediump vec4 gLs = vec4(
      inLayer.x > 0.5 ? genusLsField(pKm + k0) : 0.5,
      inLayer.y > 0.5 ? genusLsField(pKm + k1) : 0.5,
      inLayer.z > 0.5 ? genusLsField(pKm + k2) : 0.5,
      inLayer.w > 0.5 ? genusLsField(pKm + k3) : 0.5
    );
    mediump vec4 gLsExp = exp(-uLsAmt * (vec4(1.0) - 0.65 * uGenusFloor) * 0.75 * (2.0 * gLs - 1.0));
    mediump vec4 covC = clamp(cov, vec4(0.0), vec4(1.0));
    cov = pow(max(covC, vec4(1e-4)), gLsExp) * step(vec4(1e-4), covC);
  }

  // 3) 매크로 히스토그램 문턱 LUT 컷 + 컬 왜곡·구멍 경계 다중스케일 프랙탈 파쇄 (3km 텍셀 매끈한 타원 제거)
  if (uMacroOn > 0.5) {
    float extKm = max(uMacroExtentM * 0.001, 1.0);
    mediump vec4 gMC = vec4(1.0);
    mediump vec4 gMS = vec4(0.0);
    if (inLayer.x > 0.5 && uMacroBandIdx.x >= -0.5) {
      vec2 mUv = clamp((pKm + vec2(uMacroDriftU.x, uMacroDriftV.x)) / extKm + 0.5, vec2(0.0), vec2(1.0));
      mediump vec4 ms = sampleMacroPair(mUv, uMacroMix);
      gMC.x = uMacroBandIdx.x < 0.5 ? ms.r : uMacroBandIdx.x < 1.5 ? ms.g : ms.b;
      gMS.x = texture(tMacroLut, vec2(clamp(gMC.x, 0.0, 1.0), 0.5)).r;
      if (gMS.x > 0.015 && gMS.x < 0.985) {
        mediump float rimW = smoothstep(0.015, 0.14, gMS.x) * (1.0 - smoothstep(0.84, 0.985, gMS.x));
        vec2 eUv = (pKm + k0) * 0.26 + vec2(d0 * 0.014, -d0 * 0.011);
        mediump float eN = (textureLod(tNoiseTile, eUv, 0.0).a - 0.5) * 0.70 + (textureLod(tNoiseTile, eUv * 2.75 + vec2(0.31, 0.67), 0.0).a - 0.5) * 0.45;
        gMS.x = clamp(gMS.x + rimW * (eN * 0.44), 0.0, 1.0);
      }
    }
    if (inLayer.y > 0.5 && uMacroBandIdx.y >= -0.5) {
      vec2 mUv = clamp((pKm + vec2(uMacroDriftU.y, uMacroDriftV.y)) / extKm + 0.5, vec2(0.0), vec2(1.0));
      mediump vec4 ms = sampleMacroPair(mUv, uMacroMix);
      gMC.y = uMacroBandIdx.y < 0.5 ? ms.r : uMacroBandIdx.y < 1.5 ? ms.g : ms.b;
      gMS.y = texture(tMacroLut, vec2(clamp(gMC.y, 0.0, 1.0), 0.5)).g;
      if (gMS.y > 0.015 && gMS.y < 0.985) {
        mediump float rimW = smoothstep(0.015, 0.14, gMS.y) * (1.0 - smoothstep(0.84, 0.985, gMS.y));
        vec2 eUv = (pKm + k1) * 0.26 + vec2(d1 * 0.014, -d1 * 0.011);
        mediump float eN = (textureLod(tNoiseTile, eUv, 0.0).a - 0.5) * 0.70 + (textureLod(tNoiseTile, eUv * 2.75 + vec2(0.31, 0.67), 0.0).a - 0.5) * 0.45;
        gMS.y = clamp(gMS.y + rimW * (eN * 0.44), 0.0, 1.0);
      }
    }
    if (inLayer.z > 0.5 && uMacroBandIdx.z >= -0.5) {
      vec2 mUv = clamp((pKm + vec2(uMacroDriftU.z, uMacroDriftV.z)) / extKm + 0.5, vec2(0.0), vec2(1.0));
      mediump vec4 ms = sampleMacroPair(mUv, uMacroMix);
      gMC.z = uMacroBandIdx.z < 0.5 ? ms.r : uMacroBandIdx.z < 1.5 ? ms.g : ms.b;
      gMS.z = texture(tMacroLut, vec2(clamp(gMC.z, 0.0, 1.0), 0.5)).b;
      if (gMS.z > 0.015 && gMS.z < 0.985) {
        mediump float rimW = smoothstep(0.015, 0.14, gMS.z) * (1.0 - smoothstep(0.84, 0.985, gMS.z));
        vec2 eUv = (pKm + k2) * 0.26 + vec2(d2 * 0.014, -d2 * 0.011);
        mediump float eN = (textureLod(tNoiseTile, eUv, 0.0).a - 0.5) * 0.70 + (textureLod(tNoiseTile, eUv * 2.75 + vec2(0.31, 0.67), 0.0).a - 0.5) * 0.45;
        gMS.z = clamp(gMS.z + rimW * (eN * 0.44), 0.0, 1.0);
      }
    }
    if (inLayer.w > 0.5 && uMacroBandIdx.w >= -0.5) {
      vec2 mUv = clamp((pKm + vec2(uMacroDriftU.w, uMacroDriftV.w)) / extKm + 0.5, vec2(0.0), vec2(1.0));
      mediump vec4 ms = sampleMacroPair(mUv, uMacroMix);
      gMC.w = uMacroBandIdx.w < 0.5 ? ms.r : uMacroBandIdx.w < 1.5 ? ms.g : ms.b;
      gMS.w = texture(tMacroLut, vec2(clamp(gMC.w, 0.0, 1.0), 0.5)).a;
      if (gMS.w > 0.015 && gMS.w < 0.985) {
        mediump float rimW = smoothstep(0.015, 0.14, gMS.w) * (1.0 - smoothstep(0.84, 0.985, gMS.w));
        vec2 eUv = (pKm + k3) * 0.26 + vec2(d3 * 0.014, -d3 * 0.011);
        mediump float eN = (textureLod(tNoiseTile, eUv, 0.0).a - 0.5) * 0.70 + (textureLod(tNoiseTile, eUv * 2.75 + vec2(0.31, 0.67), 0.0).a - 0.5) * 0.45;
        gMS.w = clamp(gMS.w + rimW * (eN * 0.44), 0.0, 1.0);
      }
    }
    mediump vec4 gLin = clamp((cov - gMS) / max(vec4(1.0) - gMS, vec4(1e-3)), vec4(0.0), vec4(1.0));
    mediump vec4 gEdgeTargetPow = mix(vec4(1.85), vec4(1.12), clamp(uWisp, vec4(0.0), vec4(1.0)));
    mediump vec4 gMacroEdgePow = mix(vec4(1.0), gEdgeTargetPow, clamp(gMS * 1.25, 0.0, 1.0) * (vec4(1.0) - smoothstep(vec4(0.72), vec4(0.96), gMC)));
    mediump vec4 cutCov = pow(max(gLin, vec4(1e-4)), gMacroEdgePow) * step(vec4(1e-4), gLin);
    mediump vec4 hasMacro = step(vec4(-0.5), uMacroBandIdx);
    cov = mix(cov, cutCov, hasMacro);
  }

  // 4) 네이티브 세포 무늬 (ac/sc): 매크로 LUT 컷 **직후** 적용 (난류 강도 기반 등방성 완화)
  if (dot(uCellAmp, inLayer) > 0.001) {
    if (inLayer.x > 0.5 && !lane0Wave && uCellAmp.x > 0.001) {
      cov.x = mix(cov.x, evalCellLane(pKm + vec2(uDriftKmU.x, uDriftKmV.x), uCellLamKm.x, uCellDir.x, cov.x, footM, uTurbulence.x), uCellAmp.x);
    }
    if (inLayer.y > 0.5 && uCellAmp.y > 0.001) {
      cov.y = mix(cov.y, evalCellLane(pKm + vec2(uDriftKmU.y, uDriftKmV.y), uCellLamKm.y, uCellDir.y, cov.y, footM, uTurbulence.y), uCellAmp.y);
    }
    if (inLayer.z > 0.5 && uCellAmp.z > 0.001) {
      cov.z = mix(cov.z, evalCellLane(pKm + vec2(uDriftKmU.z, uDriftKmV.z), uCellLamKm.z, uCellDir.z, cov.z, footM, uTurbulence.z), uCellAmp.z);
    }
    if (inLayer.w > 0.5 && uCellAmp.w > 0.001) {
      cov.w = mix(cov.w, evalCellLane(pKm + vec2(uDriftKmU.w, uDriftKmV.w), uCellLamKm.w, uCellDir.w, cov.w, footM, uTurbulence.w), uCellAmp.w);
    }
  }

  // 4.5) GPU 4층 근거리 구름 성장 PDE 변조 (응결 질량 qc, 상승기류 w, 성숙도 m, 가장자리 증발 qv)
  mediump vec4 gGrowW = vec4(0.5);
  mediump vec4 gGrowM = vec4(0.0);
  if (uGrowthOn > 0.5 && uGrowthStrength > 0.001) {
    mediump float gEnv = 1.0 - smoothstep(0.65 * uGrowthExtentM, 1.35 * uGrowthExtentM, length(planeM));
    mediump float gMix = clamp(uGrowthStrength * gEnv, 0.0, 0.85);
    if (gMix > 0.001) {
      if (inLayer.x > 0.5 && !lane0Wave) {
        mediump vec4 gr = sampleGrowthLane(planeM, 0);
        mediump float dryCut = mix(0.84, 1.08, smoothstep(0.22, 0.78, gr.r));
        cov.x = clamp(mix(cov.x, mix(cov.x, gr.g, 0.58) * dryCut, gMix), 0.0, 1.0);
        gGrowW.x = gr.b; gGrowM.x = gr.a;
      }
      if (inLayer.y > 0.5) {
        mediump vec4 gr = sampleGrowthLane(planeM, 1);
        mediump float dryCut = mix(0.84, 1.08, smoothstep(0.22, 0.78, gr.r));
        cov.y = clamp(mix(cov.y, mix(cov.y, gr.g, 0.58) * dryCut, gMix), 0.0, 1.0);
        gGrowW.y = gr.b; gGrowM.y = gr.a;
      }
      if (inLayer.z > 0.5) {
        mediump vec4 gr = sampleGrowthLane(planeM, 2);
        mediump float dryCut = mix(0.84, 1.08, smoothstep(0.22, 0.78, gr.r));
        cov.z = clamp(mix(cov.z, mix(cov.z, gr.g, 0.58) * dryCut, gMix), 0.0, 1.0);
        gGrowW.z = gr.b; gGrowM.z = gr.a;
      }
      if (inLayer.w > 0.5) {
        mediump vec4 gr = sampleGrowthLane(planeM, 3);
        mediump float dryCut = mix(0.84, 1.08, smoothstep(0.22, 0.78, gr.r));
        cov.w = clamp(mix(cov.w, mix(cov.w, gr.g, 0.58) * dryCut, gMix), 0.0, 1.0);
        gGrowW.w = gr.b; gGrowM.w = gr.a;
      }
    }
  }

  // 5) 운종별 수직 단면 (gDome / gLens / gDomeL, cloudFlowShader.ts 일치)
  mediump float gTn = clamp((texture(tShape, vec3(baseUv.x * 2.0, heightM * 0.0022 + 0.31, baseUv.y * 2.0)).r - 0.7906) / 0.157, -1.5, 1.5);
  mediump vec4 gCloudMask = smoothstep(vec4(0.0), vec4(1.5 / 255.0), cov);
  mediump vec4 gRamp = smoothstep(vec4(0.0), max(uGenusBase, vec4(1e-4)), hf);
  mediump vec4 gDome = gRamp * pow(max(vec4(1.0) - hf, vec4(1e-4)), max(uGenusTop, vec4(0.05)));
  mediump vec4 gCoreH = clamp(uGenusBase * 1.08 + (vec4(1.0) - cov) * 0.28 + (0.18 * gSheetDiff + 0.10 * gTn), vec4(0.16), vec4(0.72));
  mediump vec4 gCoreElevW = exp(-6.5 * (hf - gCoreH) * (hf - gCoreH));
  cov = mix(cov, mix(uGenusFloor, vec4(1.0), cov), smoothstep(vec4(0.06), vec4(0.46), cov) * gCoreElevW * uGenusOn);

  mediump vec4 gCenter1 = clamp(vec4(0.50) + (0.24 * gSheetDiff + 0.12 * gTn), vec4(0.20), vec4(0.80));
  mediump vec4 gHalfSpan1 = max(vec4(0.20) + vec4(0.32) * cov, vec4(0.14));
  mediump vec4 gDist1 = clamp(abs(hf - gCenter1) / gHalfSpan1, vec4(0.0), vec4(1.0));
  mediump vec4 gLens = clamp(vec4(1.0) - pow(max(gDist1, vec4(1e-4)), vec4(0.80)) + 0.10 * gTn * (vec4(1.0) - cov * 0.5), vec4(0.0), vec4(1.0));

  mediump vec4 gUp = clamp((hf - gCoreH) / max(vec4(1.0) - gCoreH, vec4(1e-3)), vec4(0.0), vec4(1.0));
  mediump vec4 gDn = clamp((gCoreH - hf) / max(gCoreH, vec4(1e-3)), vec4(0.0), vec4(1.0));
  mediump vec4 gWedge = vec4(1.0) - max(pow(max(gUp, vec4(1e-4)), vec4(0.78)), pow(max(gDn, vec4(1e-4)), vec4(0.86)) * 0.96) + 0.12 * gTn * (vec4(1.0) - cov * 0.45);
  mediump vec4 gDomeL = gRamp * clamp(gWedge, vec4(0.0), vec4(1.0));
  mediump vec4 gHs = mix(mix(gDome, gLens, clamp(uGenusMode, vec4(0.0), vec4(1.0))), gDomeL, clamp(uGenusMode - vec4(1.0), vec4(0.0), vec4(1.0)));

  // 상승기류(w)와 성장 성숙도(m)에 따른 연직 돔/탑 솟구침 및 상부 모루 확산
  if (uGrowthOn > 0.5 && uGrowthStrength > 0.001) {
    mediump vec4 wLift = clamp((gGrowW - vec4(0.5)) * 2.0, vec4(-0.6), vec4(1.0));
    mediump vec4 topEnv = smoothstep(vec4(0.30), vec4(0.85), hf);
    mediump vec4 upBoost = (wLift * 0.24 + gGrowM * 0.28 * topEnv) * uGrowthStrength;
    gHs = clamp(gHs + upBoost * gRamp, vec4(0.0), vec4(1.0));
  }

  // 3D 적란운(Cb) 모루(Anvil) 상층 확산 + 중층 잘록한 허리 + 일중 대류 위상 변조
  if (dot(uAnvilLanes, inLayer) > 0.001) {
    mediump vec4 anvilTop = smoothstep(vec4(0.60), vec4(0.84), hf) * (vec4(1.0) - smoothstep(vec4(0.90), vec4(1.0), hf));
    mediump vec4 waistPinch = smoothstep(vec4(0.28), vec4(0.50), hf) * (vec4(1.0) - smoothstep(vec4(0.54), vec4(0.76), hf));
    mediump float convBoost = (uConvectionPhase - 0.5) * 0.26;
    mediump vec4 gAnvil = clamp(gHs * (vec4(1.0) - 0.22 * waistPinch) + anvilTop * (0.42 + convBoost) + convBoost * 0.16 * gRamp, vec4(0.0), vec4(1.0));
    gHs = mix(gHs, gAnvil, clamp(uAnvilLanes, vec4(0.0), vec4(1.0)));
  }

  mediump vec4 covPow = pow(max(cov, vec4(1e-4)), uDensPow);
  mediump vec4 gSd = (cov - (vec4(1.0) - gHs)) * max(uGenusEdge, vec4(1.0));
  mediump vec4 gDens = clamp(gSd, vec4(0.0), vec4(1.0)) * covPow * smoothstep(vec4(0.0), vec4(2.0 / 255.0), cov);
  // 투명도 다양화 (genusThin + genusTauVar)
  if (dot(uThin, inLayer) > 0.001) {
    mediump vec4 coarseCov = textureLod(tWeather, baseUv, mipW + 3.0);
    gDens *= mix(vec4(1.0), mix(vec4(1.0) - uThin, vec4(1.0), smoothstep(vec4(0.08), vec4(0.6), coarseCov)), step(vec4(1e-3), uThin));
  }
  if (dot(uTauVar, inLayer) > 0.001) {
    gDens *= mix(vec4(1.0), exp(uTauVar * (gTn - 0.35)), step(vec4(1e-3), uTauVar));
  }
  mediump vec4 vBox = smoothstep(vec4(0.0), vec4(0.18), hf) * (1.0 - smoothstep(vec4(0.68), vec4(1.0), hf));
  mediump vec4 boxDens = covPow * step(vec4(1e-4), cov) * vBox;
  mediump vec4 rawDens = mix(boxDens, gDens, uGenusOn) * inLayer;

  // S6 광학두께 대리 깊이 (하늘빛 AO용)
  mediump vec4 gColDens = clamp(cov * max(uGenusEdge, vec4(1.0)), vec4(0.0), vec4(1.0)) * covPow * gCloudMask;
  mediump vec4 gSpanUp = max((vec4(1.0) - hf) * 0.72, vec4(0.0));
  mediump vec4 depthVec = (0.95 * gColDens * gSpanUp * thick * uDensityScales * 0.25) * inLayer;

  // 6) 네이티브 3D 파동장 (레인 0 흐린 날/비구름 채우기) + 컬 변형·연직 시어·구멍 호흡·다중스케일 너덜경계
  if (lane0Wave) {
    vec2 wWindDir = d0 > 1e-3 ? (k0 / d0) : vec2(1.0, 0.0);
    vec2 wShearM = wWindDir * ((hf.x - 0.5) * 520.0);
    vec2 wxy = planeM + uWaveDriftM + wShearM;
    vec3 wuv = vec3(wxy / max(2.0 * uWaveBox.x, 1000.0) + 0.5, hf.x);
    mediump float wv = texture(tWave, wuv).r;
    mediump float ws = wv - uWaveP.x;
    if (detailed && abs(ws) < 1.8) {
      vec3 rPos1 = vec3(wxy.x, heightM * 1.15, wxy.y) * 0.00038 + vec3(d0 * 0.055, 0.0, -d0 * 0.041);
      mediump float wr1 = clamp((texture(tShape, rPos1).r - 0.7906) / 0.157, -1.5, 1.5);
      mediump float wr2 = (textureLod(tNoiseTile, wxy * 0.00042 + vec2(d0 * 0.028, -d0 * 0.022), 0.0).a - 0.5) * 2.0;
      mediump float wr3 = clamp((texture(tShape, rPos1 * 2.35 + vec3(0.37, 0.61, 0.23)).r - 0.7906) / 0.157, -1.5, 1.5);
      ws += (0.42 * wr1 + 0.26 * wr2 + 0.20 * wr3) / max(sqrt(max(uWaveP.z, 1.0)), 1.0) * exp(-ws * ws * 1.15);
    }
    mediump float wfb = clamp((heightM - uWaveBox.y) / max(uWaveBox.z, 1.0), 0.0, 1.0);
    mediump float wprof = 0.25 + 0.75 * pow(max(wfb, 1e-4), 0.6667) * step(1e-4, wfb);
    mediump float wc = clamp(uWaveP.z * ws, 0.0, 1.0);
    if (detailed && wc > 0.001 && wc < 0.999) {
      mediump float wshRaw = texture(tShape, vec3(wxy.x, heightM * 1.15, wxy.y) * 0.00022 + vec3(d0 * 0.032, 0.0, d0 * 0.024)).r;
      mediump float wshN = clamp(0.5 + (wshRaw - 0.7906) / 0.24, 0.0, 1.0);
      mediump float wFine = textureLod(tNoiseTile, wxy * 0.00032 + vec2(d0 * 0.018, -d0 * 0.013), 0.0).a;
      mediump float wshMix = mix(wshN, wFine, 0.38);
      mediump float wCarveFloor = clamp(uWaveP.z * 0.26, 0.24, 0.56);
      mediump float carve = (1.0 - wshMix) * mix(wCarveFloor, 1.0, uWaveP.y);
      wc = clamp((wc - carve) / max(1.0 - carve, 0.15), 0.0, 1.0);
    }
    rawDens.x = wprof * wc * (1.0 + 0.3 * (1.0 - uWaveP.y) * tanh(clamp(wv, -4.0, 4.0)));
    depthVec.x = wc * (1.0 - wfb);
  }

  mediump float rawSum = dot(rawDens, vec4(1.0));
  if (rawSum <= 0.001 && !inOroSea) return 0.0;

  // 7) 네이티브 뭉게구름 표면 혹(billow): cloudBillow.ts 수식 일치 (깎기 꼴)
  if (detailed && uBillowOn > 0.5 && dot(uBillowLanes, inLayer) > 0.5) {
    mediump vec4 bNear = uBillowLanes * inLayer * step(vec4(-uBillowP.y), gSd) * step(gSd, vec4(1.0 + uBillowP.y));
    if (dot(bNear, vec4(1.0)) > 0.5) {
      mediump float bField = evalBillowField(vec3(planeM.x, planeM.y, heightM), footM);
      mediump float bV = uBillowP.w > 0.5 ? min(bField, 0.0) : bField;
      mediump vec4 bH = smoothstep(vec4(0.05), vec4(0.30), hf);
      mediump vec4 bBaseScale = rawDens / max(clamp(gSd, vec4(0.0), vec4(1.0)), vec4(1e-4));
      rawDens = mix(rawDens, clamp(gSd + uBillowP.y * bV * bH - uBillowP.z, vec4(0.0), vec4(1.0)) * clamp(bBaseScale, vec4(0.0), vec4(1.0)), bNear);
      rawSum = dot(rawDens, vec4(1.0));
      if (rawSum <= 0.001) return 0.0;
    }
  }

  // 8) Takram shapeRepeat 기반 영점 정규화(0.7906) 3D 침식 + 조건부 카빙 + 권운 바람결 실타래
  if (detailed && (!lane0Wave || dot(rawDens.yzw, vec3(1.0)) > 0.001)) {
    mediump vec4 dw = rawDens / max(rawSum, 1e-4);
    mediump float wispW = clamp(dot(uWisp, dw), 0.0, 1.0);
    mediump float highDeckW = smoothstep(5200.0, 8200.0, heightM);

    vec3 shapePos = posEcef * uShapeRepeat + uShapeOffset;
    mediump float sMain = texture(tShape, shapePos).r;
    mediump float shapeZero = clamp(0.5 + (sMain - 0.7906) / 0.314, 0.0, 1.0);
    mediump vec4 shapeN = vec4(shapeZero);

    // 권운/상층 바람결 실타래 (uWisp > 0)
    if (wispW > 0.02) {
      vec2 dirV = dw.x * vec2(sin(uGrainDir.x), cos(uGrainDir.x))
                + dw.y * vec2(sin(uGrainDir.y), cos(uGrainDir.y))
                + dw.z * vec2(sin(uGrainDir.z), cos(uGrainDir.z))
                + dw.w * vec2(sin(uGrainDir.w), cos(uGrainDir.w));
      vec2 ww = length(dirV) > 1e-4 ? normalize(dirV) : vec2(0.0, 1.0);
      vec2 wn = vec2(-ww.y, ww.x);
      float gA = dot(planeM, ww);
      float gC = dot(planeM, wn);
      mediump float hfAct = dot(hf, dw);
      float bend = clamp((texture(tShape, vec3(gA * 0.22, hfAct * 1650.0 + 37.0, gC * 0.22) * uShapeRepeat + uShapeOffset).r - 0.7906) / 0.157, -1.0, 1.0);
      float cw = gC + bend * (620.0 + 520.0 * highDeckW);
      float sW1 = clamp((texture(tShape, vec3(gA / (6.0 + 5.0 * highDeckW), hfAct * 1850.0, cw) * uShapeRepeat * 2.8 + uShapeOffset).r - 0.7906) / 0.157, -1.0, 1.0);
      mediump float rBase = clamp(1.0 - abs(sW1), 0.0, 1.0);
      mediump float ridge = pow(max(rBase, 1e-4), 1.42) * step(1e-4, rBase);
      shapeN = mix(shapeN, vec4(clamp(0.68 * ridge + 0.32 * shapeZero, 0.0, 1.0)), clamp(uWisp, vec4(0.0), vec4(1.0)));
    }

    // 평균 보존 침식 (cloudFlowShader.ts S7 일치 — 강제 최소값 없음)
    mediump vec4 erodeFade = max(
      mix(vec4(1.0 - smoothstep(400.0, 2200.0, footM)), vec4(1.0 - smoothstep(8000.0, 45000.0, footM)), clamp(uWisp, vec4(0.0), vec4(1.0))),
      vec4(0.52 * (1.0 - smoothstep(12000.0, 65000.0, footM)))
    );
    mediump vec4 erodeAmt = uErode * erodeFade;
    mediump vec4 carved = rawDens * clamp(vec4(1.0) + erodeAmt * (2.0 * shapeN - 1.0), vec4(0.0), vec4(2.0));

    // 조건부 카빙: 고체 구름 내부(rawSum > 0.78)는 건드리지 않고, 구름·구멍 경계(rimMask)에만 3D 너덜 카빙 자동 적용
    mediump float rimMask = smoothstep(0.01, 0.14, rawSum) * (1.0 - smoothstep(0.32, 0.78, rawSum));
    mediump float carveFade = max(highDeckW, max(1.0 - smoothstep(4500.0, 22000.0, footM), 0.44 * exp(-max(footM - 2200.0, 0.0) / 14000.0)));
    mediump vec4 carveAmt = max(uCarve, vec4(max(0.32 * highDeckW, 0.34 * rimMask))) * carveFade;
    if (dot(carveAmt, dw) > 0.01) {
      mediump float hfAct = dot(hf, dw);
      mediump float vertEdge = smoothstep(0.38, 0.0, hfAct) * 0.98 + smoothstep(0.34, 0.98, hfAct) * 1.15;
      mediump vec4 invShape = clamp(vec4(1.0) - shapeN, vec4(0.0), vec4(1.0));
      mediump vec4 gLo = carveAmt * (0.82 + 0.48 * vertEdge) * pow(max(invShape, vec4(1e-4)), vec4(1.12)) * step(vec4(1e-4), invShape);
      carved *= smoothstep(gLo * 0.28, gLo * 0.94 + vec4(1e-3), carved);
    }

    rawDens = lane0Wave ? vec4(rawDens.x, carved.yzw) : carved;
    rawSum = dot(rawDens, vec4(1.0));
    if (rawSum <= 0.001) return 0.0;
  }

  // 9) Takram sampleMedia 1:1 소광 계산: saturate(rawDens * densityScales * getLayerDensity(hf)) * extUnit
  //    단, 파동장 덱(lane0Wave)은 wprof가 수직 프로파일을 대체하므로 getLayerDensity.x 중복 곱셈 차단 (cloudWave.ts:446 일치)
  mediump vec4 ld = getLayerDensity(hf);
  if (lane0Wave) ld.x = 1.0;
  mediump vec4 layerDens = clamp(rawDens * uDensityScales * ld, vec4(0.0), vec4(1.0));
  mediump float densSum = dot(layerDens, vec4(1.0));

  // 지형 계곡 운해(Sea of Clouds): 저고도(0..uOrographicP.y) 부드러운 뭉게 운해
  mediump float seaDens = 0.0;
  mediump float seaHf = 0.5;
  if (inOroSea) {
    seaHf = clamp(heightM / max(uOrographicP.y, 60.0), 0.0, 1.0);
    mediump float seaTopWave = texture(tNoiseTile, pKm * 0.065).r * 0.22;
    mediump float seaVert = smoothstep(0.0, 0.14, seaHf) * (1.0 - smoothstep(0.62 + seaTopWave, 0.98, seaHf));
    mediump float seaBillow = detailed ? clamp(0.45 + (texture(tShape, vec3(planeM.x, heightM * 1.8, planeM.y) * 0.00024).r - 0.7906) * 4.5, 0.15, 1.0) : 0.72;
    seaDens = uOrographicP.x * seaVert * seaBillow * 0.12;
  }

  float totalDens = float(densSum) + float(seaDens);
  if (isnan(totalDens) || isinf(totalDens) || totalDens <= 1e-5) return 0.0;

  float invSum = 1.0 / max(totalDens, 1e-5);
  outIce = clamp(float(dot(layerDens, uIceFrac)) * invSum, 0.0, 1.0);
  outHFrac = clamp((float(dot(layerDens, hf)) + float(seaDens * seaHf)) * invSum, 0.0, 1.0);
  outDepth = clamp((float(dot(layerDens, depthVec)) + float(seaDens * (1.0 - seaHf) * 0.6)) * invSum, 0.0, 1.0);
  outAO = clamp((float(dot(layerDens, uGenusAO)) + float(seaDens) * 0.85) * invSum, 0.0, 1.0);
  outBeamT = clamp((float(dot(layerDens, max(uBeamTrans, vec4(0.0)))) + float(seaDens)) * invSum, 0.0, 1.0);

  return float(totalDens) * uExtUnit;
}

// 태양 행진 전용 밀도 평가 (단일 매크로 샘플로 IR 축소, 분산 보존 genusSheetMix·3종 운종 단면 유지)
mediump float evalSunDensity(vec3 posEcef, float heightM) {
  vec4 thick = max(uMaxHeightsM - uMinHeightsM, vec4(1.0));
  vec4 hFrac = (vec4(heightM) - uMinHeightsM) / thick;
  vec4 inLayer = step(vec4(0.0), hFrac) * step(hFrac, vec4(1.0)) * step(vec4(1e-6), uDensityScales);
  if (dot(inLayer, vec4(1.0)) < 0.5) return 0.0;

  vec3 dRel = posEcef - uOriginM;
  vec2 planeM = vec2(dot(dRel, uEast), dot(dRel, uNorth));
  vec2 pKm = planeM * 0.001;
  float invTileM = 1.0 / max(uTileM, 500.0);
  vec2 baseUv = planeM * invTileM;
  mediump vec4 hf = clamp(hFrac, vec4(0.0), vec4(1.0));
  bool lane0Wave = uWaveOn > 0.5 && inLayer.x > 0.5;

  float invTileKm = 1000.0 * invTileM;
  vec2 k0 = vec2(uDriftKmU.x, uDriftKmV.x);
  vec2 k1 = vec2(uDriftKmU.y, uDriftKmV.y);
  vec2 k2 = vec2(uDriftKmU.z, uDriftKmV.z);
  vec2 k3 = vec2(uDriftKmU.w, uDriftKmV.w);
  float d0 = length(k0);

  mediump vec4 cov = vec4(0.0);
  if (inLayer.x > 0.5 && !lane0Wave) cov.x = textureLod(tWeather, baseUv + vec2(uDriftU.x, uDriftV.x) + uLife.xy, 2.0).r;
  if (inLayer.y > 0.5) cov.y = textureLod(tWeather, baseUv + vec2(uDriftU.y, uDriftV.y) + uLife.xy, 2.0).g;
  if (inLayer.z > 0.5) cov.z = textureLod(tWeather, baseUv + vec2(uDriftU.z, uDriftV.z) + uLife.xy, 2.0).b;
  if (inLayer.w > 0.5) cov.w = textureLod(tWeather, baseUv + vec2(uDriftU.w, uDriftV.w) + uLife.xy, 2.0).a;

  if (uSheetOn > 0.5) {
    mediump vec4 gLB = vec4(0.0);
    mediump vec4 gSw = vec4(0.0);
    if (inLayer.x > 0.5 && !lane0Wave) { gLB.x = textureLod(tWeather, genusSheetB(baseUv + k0 * invTileKm) + uLife.xy, 2.0).r; gSw.x = genusSheetW(pKm + k0); }
    if (inLayer.y > 0.5) { gLB.y = textureLod(tWeather, genusSheetB(baseUv + k1 * invTileKm) + uLife.xy, 2.0).g; gSw.y = genusSheetW(pKm + k1); }
    if (inLayer.z > 0.5) { gLB.z = textureLod(tWeather, genusSheetB(baseUv + k2 * invTileKm) + uLife.xy, 2.0).b; gSw.z = genusSheetW(pKm + k2); }
    if (inLayer.w > 0.5) { gLB.w = textureLod(tWeather, genusSheetB(baseUv + k3 * invTileKm) + uLife.xy, 2.0).a; gSw.w = genusSheetW(pKm + k3); }
    mediump vec4 gSheetDiff = clamp(cov - gLB, vec4(-1.0), vec4(1.0));
    mediump vec4 gSw3D = clamp(mix(gSw, clamp(gSw * 0.44 + 0.56 * hf + 0.14 * gSheetDiff, vec4(0.0), vec4(1.0)), 0.74 * uGenusOn), vec4(0.0), vec4(1.0));
    cov = genusSheetMix(cov, gLB, gSw3D);
  }

  if (uMacroOn > 0.5) {
    float invExtKm = 1.0 / max(uMacroExtentM * 0.001, 1.0);
    mediump vec4 ms = sampleMacroPair(clamp((pKm + vec2(uMacroDriftU.x, uMacroDriftV.x)) * invExtKm + 0.5, vec2(0.0), vec2(1.0)), uMacroMix);
    mediump vec4 gMC = vec4(
      uMacroBandIdx.x < 0.5 ? ms.r : uMacroBandIdx.x < 1.5 ? ms.g : ms.b,
      uMacroBandIdx.y < 0.5 ? ms.r : uMacroBandIdx.y < 1.5 ? ms.g : ms.b,
      uMacroBandIdx.z < 0.5 ? ms.r : uMacroBandIdx.z < 1.5 ? ms.g : ms.b,
      uMacroBandIdx.w < 0.5 ? ms.r : uMacroBandIdx.w < 1.5 ? ms.g : ms.b
    );
    mediump vec4 gMS = vec4(
      texture(tMacroLut, vec2(clamp(gMC.x, 0.0, 1.0), 0.5)).r,
      texture(tMacroLut, vec2(clamp(gMC.y, 0.0, 1.0), 0.5)).g,
      texture(tMacroLut, vec2(clamp(gMC.z, 0.0, 1.0), 0.5)).b,
      texture(tMacroLut, vec2(clamp(gMC.w, 0.0, 1.0), 0.5)).a
    );
    mediump vec4 gLin = clamp((cov - gMS) / max(vec4(1.0) - gMS, vec4(1e-3)), vec4(0.0), vec4(1.0));
    mediump vec4 gEdgeTargetPow = mix(vec4(1.85), vec4(1.12), clamp(uWisp, vec4(0.0), vec4(1.0)));
    mediump vec4 gMacroEdgePow = mix(vec4(1.0), gEdgeTargetPow, clamp(gMS * 1.25, 0.0, 1.0) * (vec4(1.0) - smoothstep(vec4(0.72), vec4(0.96), gMC)));
    cov = mix(cov, pow(max(gLin, vec4(1e-4)), gMacroEdgePow) * step(vec4(1e-4), gLin), step(vec4(-0.5), uMacroBandIdx));
  }

  mediump vec4 sGrowW = vec4(0.5);
  mediump vec4 sGrowM = vec4(0.0);
  if (uGrowthOn > 0.5 && uGrowthStrength > 0.001) {
    mediump float gEnv = 1.0 - smoothstep(0.65 * uGrowthExtentM, 1.35 * uGrowthExtentM, length(planeM));
    mediump float gMix = clamp(uGrowthStrength * gEnv, 0.0, 0.85);
    if (gMix > 0.001) {
      if (inLayer.x > 0.5 && !lane0Wave) { mediump vec4 gr = sampleGrowthLane(planeM, 0); mediump float dryCut = mix(0.84, 1.08, smoothstep(0.22, 0.78, gr.r)); cov.x = clamp(mix(cov.x, mix(cov.x, gr.g, 0.58) * dryCut, gMix), 0.0, 1.0); sGrowW.x = gr.b; sGrowM.x = gr.a; }
      if (inLayer.y > 0.5) { mediump vec4 gr = sampleGrowthLane(planeM, 1); mediump float dryCut = mix(0.84, 1.08, smoothstep(0.22, 0.78, gr.r)); cov.y = clamp(mix(cov.y, mix(cov.y, gr.g, 0.58) * dryCut, gMix), 0.0, 1.0); sGrowW.y = gr.b; sGrowM.y = gr.a; }
      if (inLayer.z > 0.5) { mediump vec4 gr = sampleGrowthLane(planeM, 2); mediump float dryCut = mix(0.84, 1.08, smoothstep(0.22, 0.78, gr.r)); cov.z = clamp(mix(cov.z, mix(cov.z, gr.g, 0.58) * dryCut, gMix), 0.0, 1.0); sGrowW.z = gr.b; sGrowM.z = gr.a; }
      if (inLayer.w > 0.5) { mediump vec4 gr = sampleGrowthLane(planeM, 3); mediump float dryCut = mix(0.84, 1.08, smoothstep(0.22, 0.78, gr.r)); cov.w = clamp(mix(cov.w, mix(cov.w, gr.g, 0.58) * dryCut, gMix), 0.0, 1.0); sGrowW.w = gr.b; sGrowM.w = gr.a; }
    }
  }

  mediump vec4 gRamp = smoothstep(vec4(0.0), max(uGenusBase, vec4(1e-4)), hf);
  mediump vec4 gDome = gRamp * pow(max(vec4(1.0) - hf, vec4(1e-4)), max(uGenusTop, vec4(0.05)));
  mediump vec4 gCoreH = clamp(uGenusBase * 1.08 + (vec4(1.0) - cov) * 0.28, vec4(0.16), vec4(0.72));
  cov = mix(cov, mix(uGenusFloor, vec4(1.0), cov), smoothstep(vec4(0.06), vec4(0.46), cov) * exp(-6.5 * (hf - gCoreH) * (hf - gCoreH)) * uGenusOn);
  mediump vec4 gDist1 = clamp(abs(hf - vec4(0.50)) / max(vec4(0.20) + vec4(0.32) * cov, vec4(0.14)), vec4(0.0), vec4(1.0));
  mediump vec4 gLens = clamp(vec4(1.0) - pow(max(gDist1, vec4(1e-4)), vec4(0.80)), vec4(0.0), vec4(1.0));
  mediump vec4 gUp = clamp((hf - gCoreH) / max(vec4(1.0) - gCoreH, vec4(1e-3)), vec4(0.0), vec4(1.0));
  mediump vec4 gDn = clamp((gCoreH - hf) / max(gCoreH, vec4(1e-3)), vec4(0.0), vec4(1.0));
  mediump vec4 gDomeL = gRamp * clamp(vec4(1.0) - max(pow(max(gUp, vec4(1e-4)), vec4(0.78)), pow(max(gDn, vec4(1e-4)), vec4(0.86)) * 0.96), vec4(0.0), vec4(1.0));
  mediump vec4 gHs = mix(mix(gDome, gLens, clamp(uGenusMode, vec4(0.0), vec4(1.0))), gDomeL, clamp(uGenusMode - vec4(1.0), vec4(0.0), vec4(1.0)));
  if (uGrowthOn > 0.5 && uGrowthStrength > 0.001) {
    mediump vec4 wLift = clamp((sGrowW - vec4(0.5)) * 2.0, vec4(-0.6), vec4(1.0));
    mediump vec4 topEnv = smoothstep(vec4(0.30), vec4(0.85), hf);
    gHs = clamp(gHs + (wLift * 0.24 + sGrowM * 0.28 * topEnv) * uGrowthStrength * gRamp, vec4(0.0), vec4(1.0));
  }

  mediump vec4 covPow = pow(max(cov, vec4(1e-4)), uDensPow);
  mediump vec4 gDens = clamp((cov - (vec4(1.0) - gHs)) * max(uGenusEdge, vec4(1.0)), vec4(0.0), vec4(1.0)) * covPow * smoothstep(vec4(0.0), vec4(2.0 / 255.0), cov);
  mediump vec4 vBox = smoothstep(vec4(0.0), vec4(0.18), hf) * (1.0 - smoothstep(vec4(0.68), vec4(1.0), hf));
  mediump vec4 rawDens = mix(covPow * step(vec4(1e-4), cov) * vBox, gDens, uGenusOn) * inLayer;

  if (lane0Wave) {
    vec2 wWindDir = d0 > 1e-3 ? (k0 / d0) : vec2(1.0, 0.0);
    vec2 wxy = planeM + uWaveDriftM + wWindDir * ((hf.x - 0.5) * 520.0);
    mediump float wv = texture(tWave, vec3(wxy / max(2.0 * uWaveBox.x, 1000.0) + 0.5, hf.x)).r;
    mediump float ws = wv - uWaveP.x;
    mediump float wfb = clamp((heightM - uWaveBox.y) / max(uWaveBox.z, 1.0), 0.0, 1.0);
    rawDens.x = (0.25 + 0.75 * pow(max(wfb, 1e-4), 0.6667) * step(1e-4, wfb)) * clamp(uWaveP.z * ws, 0.0, 1.0);
  }

  mediump vec4 ld = getLayerDensity(hf);
  if (lane0Wave) ld.x = 1.0;
  mediump float sunDens = dot(clamp(rawDens * uDensityScales * ld, vec4(0.0), vec4(1.0)), vec4(1.0)) * uExtUnit;
  return (isnan(sunDens) || isinf(sunDens)) ? 0.0 : max(0.0, sunDens);
}

// 3~4스텝 미세 자기음영 기하 보폭 태양 행진 + 상층 구름 3D 투영 그림자 (추가 샘플러 0개)
mediump float marchSunOpticalDepth(vec3 startPos, float startH, float maxAlt, float muSun, mediump float jitter, int maxSunSteps, out mediump float outHasUpper) {
  outHasUpper = 0.0;
  float localTop = -1.0;
  for (int k = 0; k < 4; k++) {
    float ds = k == 0 ? uDensityScales.x : k == 1 ? uDensityScales.y : k == 2 ? uDensityScales.z : uDensityScales.w;
    if (ds <= 1e-6) continue;
    float lo = k == 0 ? uMinHeightsM.x : k == 1 ? uMinHeightsM.y : k == 2 ? uMinHeightsM.z : uMinHeightsM.w;
    float hi = k == 0 ? uMaxHeightsM.x : k == 1 ? uMaxHeightsM.y : k == 2 ? uMaxHeightsM.z : uMaxHeightsM.w;
    if (startH >= lo - 20.0 && startH <= hi + 20.0) localTop = max(localTop, hi);
  }
  if (localTop < 0.0) localTop = maxAlt;

  int sunN = clamp(min(uSunSteps, maxSunSteps), 1, 4);
  float nF = float(sunN);
  float dTop = clamp((localTop - startH) / max(muSun, 0.16), 80.0, 4200.0);
  // 첫 걸음을 24m 대로 조여 뭉게구름 표면 주름과 혹(billow)의 미세 자기음영(micro-occlusion)을 포착
  float ratio = sunN > 1 ? max(1.85, pow(dTop / 24.0, 1.0 / (nF - 1.0))) : 1.0;
  float stepM = sunN > 1 ? dTop * (ratio - 1.0) / max(pow(ratio, nF) - 1.0, 1e-4) : dTop;
  float dStart = 0.0;
  float tau = 0.0;
  for (int i = 0; i < sunN; i++) {
    float dSample = dStart + stepM * (0.25 + 0.50 * jitter);
    vec3 p = startPos + uSunDir * dSample;
    float h = length(p) - uEarthRadiusM;
    if (h < 0.0 || h > 18000.0) break;
    float sd = float(evalSunDensity(p, h));
    if (!isnan(sd) && !isinf(sd)) tau += max(0.0, sd) * stepM;
    if (tau > 32.0) break;
    dStart += stepM;
    stepM *= ratio;
  }

  // 상층 구름의 3D 하층 투영 그림자 (해석적 상층 교차 탭, 단일 층 장면에서는 비용 0)
  if (muSun > 0.03) {
    float invTileM = 1.0 / max(uTileM, 500.0);
    float invExtKm = 1.0 / max(uMacroExtentM * 0.001, 1.0);
    for (int k = 0; k < 4; k++) {
      float ds = k == 0 ? uDensityScales.x : k == 1 ? uDensityScales.y : k == 2 ? uDensityScales.z : uDensityScales.w;
      if (ds <= 1e-6) continue;
      float lo = k == 0 ? uMinHeightsM.x : k == 1 ? uMinHeightsM.y : k == 2 ? uMinHeightsM.z : uMinHeightsM.w;
      float hi = k == 0 ? uMaxHeightsM.x : k == 1 ? uMaxHeightsM.y : k == 2 ? uMaxHeightsM.z : uMaxHeightsM.w;
      if (lo <= localTop + 30.0 || hi <= lo) continue;
      outHasUpper = 1.0;
      if (tau > 28.0) continue;
      float hUpperMid = 0.5 * (lo + hi);
      float dUpper = clamp((hUpperMid - startH) / max(muSun, 0.06), 60.0, 48000.0);
      vec3 pUp = startPos + uSunDir * dUpper;
      vec3 dRelU = pUp - uOriginM;
      vec2 planeU = vec2(dot(dRelU, uEast), dot(dRelU, uNorth));
      vec2 pKmU = planeU * 0.001;
      vec2 wDr = k == 0 ? vec2(uDriftU.x, uDriftV.x) : k == 1 ? vec2(uDriftU.y, uDriftV.y) : k == 2 ? vec2(uDriftU.z, uDriftV.z) : vec2(uDriftU.w, uDriftV.w);
      mediump vec4 wMask = vec4(k == 0 ? 1.0 : 0.0, k == 1 ? 1.0 : 0.0, k == 2 ? 1.0 : 0.0, k == 3 ? 1.0 : 0.0);
      mediump float uCov = dot(textureLod(tWeather, planeU * invTileM + wDr + uLife.xy, 2.0), wMask);
      float mBand = k == 0 ? uMacroBandIdx.x : k == 1 ? uMacroBandIdx.y : k == 2 ? uMacroBandIdx.z : uMacroBandIdx.w;
      if (uMacroOn > 0.5 && mBand >= -0.5) {
        vec2 mDr = k == 0 ? vec2(uMacroDriftU.x, uMacroDriftV.x) : k == 1 ? vec2(uMacroDriftU.y, uMacroDriftV.y) : k == 2 ? vec2(uMacroDriftU.z, uMacroDriftV.z) : vec2(uMacroDriftU.w, uMacroDriftV.w);
        mediump vec4 ms = sampleMacroPair(clamp((pKmU + mDr) * invExtKm + 0.5, vec2(0.0), vec2(1.0)), uMacroMix);
        mediump float mCov = mBand < 0.5 ? ms.r : mBand < 1.5 ? ms.g : ms.b;
        mediump float gMS = dot(texture(tMacroLut, vec2(clamp(mCov, 0.0, 1.0), 0.5)), wMask);
        uCov = clamp((uCov - gMS) / max(1.0 - gMS, 1e-3), 0.0, 1.0);
      }
      mediump float uGrowMul = 1.0;
      if (uGrowthOn > 0.5 && uGrowthStrength > 0.001) {
        mediump float gEnvU = 1.0 - smoothstep(0.65 * uGrowthExtentM, 1.35 * uGrowthExtentM, length(planeU));
        mediump float gMixU = clamp(uGrowthStrength * gEnvU, 0.0, 0.85);
        if (gMixU > 0.001) {
          mediump vec4 grU = sampleGrowthLane(planeU, k);
          mediump float dryCutU = mix(0.84, 1.08, smoothstep(0.22, 0.78, grU.r));
          uCov = clamp(mix(uCov, mix(uCov, grU.g, 0.58) * dryCutU, gMixU), 0.0, 1.0);
          mediump float wLiftU = max(0.0, (grU.b - 0.5) * 2.0);
          uGrowMul = 1.0 + (0.20 * wLiftU + 0.32 * grU.a) * gMixU;
        }
      }
      if (uCov > 0.02) {
        mediump float dpU = k == 0 ? uDensPow.x : k == 1 ? uDensPow.y : k == 2 ? uDensPow.z : uDensPow.w;
        mediump float iceU = k == 0 ? uIceFrac.x : k == 1 ? uIceFrac.y : k == 2 ? uIceFrac.z : uIceFrac.w;
        float uThickPath = (hi - lo) / max(muSun, 0.22);
        float iceSoft = mix(0.42, 0.16, float(iceU));
        float uAdd = pow(max(float(uCov), 1e-4), float(dpU)) * float(ds) * float(uExtUnit) * uThickPath * iceSoft * float(uGrowMul);
        if (!isnan(uAdd) && !isinf(uAdd)) tau += max(0.0, uAdd);
      }
    }
  }
  return clamp(tau, 0.0, 64.0);
}

void main() {
  vec2 uv = uUpscaleOn > 0.5
    ? clamp((floor(gl_FragCoord.xy) * 2.0 + uActiveCell + 0.5) / max(uFullSize, vec2(1.0)), vec2(0.0005), vec2(0.9995))
    : clamp(vUv, vec2(0.0005), vec2(0.9995));
  vec4 ndc = vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  vec4 viewPos = uInvProj * ndc;
  vec3 viewDir = normalize(viewPos.xyz / max(abs(viewPos.w), 1e-6));
  vec3 rayDir = normalize((uCamToEcef * vec4(viewDir, 0.0)).xyz);

  vec3 camUp = normalize(uCamPosEcef);
  float rayUp = abs(dot(rayDir, camUp));

  // 활성 구름층 전체 수직 범위 및 실제 구름층 두께 합산 (+ 상층 순수 빙정 권운 여부 판별)
  float minAlt = 1e9;
  float maxAlt = -1e9;
  float activeSpan = 0.0;
  bool hasActiveLayer = false;
  bool isHighIceOnly = uOrographicP.x <= 0.001;
  for (int i = 0; i < 4; i++) {
    float ds = i == 0 ? uDensityScales.x : i == 1 ? uDensityScales.y : i == 2 ? uDensityScales.z : uDensityScales.w;
    if (ds > 1e-6) {
      float lo = i == 0 ? uMinHeightsM.x : i == 1 ? uMinHeightsM.y : i == 2 ? uMinHeightsM.z : uMinHeightsM.w;
      float hi = i == 0 ? uMaxHeightsM.x : i == 1 ? uMaxHeightsM.y : i == 2 ? uMaxHeightsM.z : uMaxHeightsM.w;
      float iceL = i == 0 ? uIceFrac.x : i == 1 ? uIceFrac.y : i == 2 ? uIceFrac.z : uIceFrac.w;
      if (hi > lo) {
        hasActiveLayer = true;
        if (lo < 5200.0 || iceL < 0.65) isHighIceOnly = false;
        minAlt = min(minAlt, lo);
        maxAlt = max(maxAlt, hi);
        activeSpan += min((hi - lo) / max(rayUp, 0.14), 16000.0);
      }
    }
  }
  if (!hasActiveLayer) isHighIceOnly = false;
  float cloudBaseAlt = minAlt;
  if (uOrographicP.x > 0.001) {
    minAlt = min(minAlt, 0.0);
    maxAlt = max(maxAlt, max(uOrographicP.y, 120.0));
    activeSpan += min(max(uOrographicP.y, 120.0) / max(rayUp, 0.14), 8000.0);
  }
  if (maxAlt <= minAlt) {
    fragColor = vec4(0.0);
    fragDepth = vec4(250.0, 1.0, 0.0, 0.0);
    return;
  }

  float camR = length(uCamPosEcef);
  float camH = camR - uEarthRadiusM;
  vec2 hitOuter = intersectSphere(uCamPosEcef, rayDir, uEarthRadiusM + maxAlt);
  if (hitOuter.y <= 0.0) {
    fragColor = vec4(0.0);
    fragDepth = vec4(250.0, 1.0, 0.0, 0.0);
    return;
  }
  vec2 hitInner = intersectSphere(uCamPosEcef, rayDir, uEarthRadiusM + minAlt);
  vec2 hitGround = intersectSphere(uCamPosEcef, rayDir, uEarthRadiusM);

  float tStart = 0.0;
  float tEnd = hitOuter.y;
  if (camH < minAlt) {
    if (hitGround.x > 0.0 && hitGround.x < hitInner.y) {
      fragColor = vec4(0.0);
      fragDepth = vec4(250.0, 1.0, 0.0, 0.0);
      return;
    }
    tStart = max(0.0, hitInner.y);
    tEnd = hitOuter.y;
  } else if (camH > maxAlt) {
    tStart = max(0.0, hitOuter.x);
    tEnd = hitInner.x > 0.0 ? hitInner.x : hitOuter.y;
  } else {
    tStart = 0.0;
    tEnd = hitGround.x > 0.0 ? min(hitOuter.y, hitGround.x) : hitOuter.y;
  }

  // 지형 거리 및 최대 레이마칭 거리로 상한 자르기 (terM은 소프트 지형 접촉 및 원거리 지평선 분기에도 재사용)
  float terM = 1e12;
  if (uTerrainOn > 0.5) {
    terM = decodeTerrainDistM(texture(tTerrainDist, uv));
  }
  float maxAllowed = min(uMaxRayM, terM);
  tEnd = min(tEnd, maxAllowed);
  bool wantSubCloud = (uGodRayIntensity > 0.001 || uRainShaftIntensity > 0.001) && camH < max(cloudBaseAlt, uRainBaseM);
  if (tEnd <= tStart + 1.0 && !wantSubCloud && (uFarHorizonOn < 0.5 || terM < 1e11)) {
    fragColor = vec4(0.0);
    fragDepth = vec4(250.0, 1.0, 0.0, 0.0);
    return;
  }

  // 관측점 기준 대표 태양/하늘 조도 (행진당 1회 LUT 조회로 모바일 텍스처 대역폭 절감)
  float midAltKm = clamp((minAlt + maxAlt) * 0.0005, 0.5, 14.0);
  float rMidKm = uEarthRadiusM * 0.001 + midAltKm;
  float muSun = dot(camUp, uSunDir);
  float baseHorMu = -sqrt(max(0.0, 2.0 * midAltKm / (uEarthRadiusM * 0.001)));
  mediump float baseSunVis = smoothstep(baseHorMu - 0.009, baseHorMu + 0.009, muSun);
  mediump vec3 sunTrans = sampleTransmittanceLut(rMidKm, muSun) * cloudSunHazeT(midAltKm, muSun, uHazeP);
  mediump vec3 sunIrrBase = uSolarIrradiance * sunTrans * uSunRadToLum * baseSunVis;
  // Takram GetSunAndSkyScalarIrradiance 일치: 평면 irradiance_texture × 2π = 스칼라 하늘 조도
  mediump vec3 skyIrr = sampleIrradianceLut(rMidKm, muSun) * (2.0 * PI) * uSkyRadToLum;

  mediump float cosTheta = dot(rayDir, uSunDir);
  mediump float fwdW = smoothstep(0.05, 0.85, cosTheta);
  mediump float jit = ignJitter(uv * uJitterGrid);

  // 동시 복사 전달: 달빛(uMoonDir, uMoonIrrRatio)을 각도 문턱 없이 물리 조도비로 연속 합산
  float muMoon = dot(camUp, uMoonDir);
  mediump vec3 moonIrrBase = vec3(0.0);
  mediump vec3 moonSkyIrr = vec3(0.0);
  mediump float moonPhaseW = RECIPROCAL_PI4;
  if (uMoonIrrRatio > 1e-9 && muMoon > -0.08) {
    mediump vec3 mTrans = sampleTransmittanceLut(rMidKm, muMoon) * cloudSunHazeT(midAltKm, muMoon, uHazeP);
    mediump float mVis = smoothstep(baseHorMu - 0.009, baseHorMu + 0.009, muMoon);
    moonIrrBase = uSolarIrradiance * (uMoonIrrRatio * mVis) * mTrans * uSunRadToLum;
    moonSkyIrr = sampleIrradianceLut(rMidKm, muMoon) * (2.0 * PI * uMoonIrrRatio * mVis) * uSkyRadToLum;
    mediump float cosMoon = dot(rayDir, uMoonDir);
    moonPhaseW = mix(RECIPROCAL_PI4, hgPhase(cosMoon, 0.55), 0.52);
  }

  // 화소당 8옥타브 물방울/빙정 위상함수 레지스터 사전 계산 (전역 배열 제거)
  mediump vec4 phW0 = vec4(cloudPhase(cosTheta, 1.0, 0.0), cloudPhase(cosTheta, 0.5, 0.0), cloudPhase(cosTheta, 0.25, 0.0), cloudPhase(cosTheta, 0.125, 0.0));
  mediump vec4 phW1 = vec4(cloudPhase(cosTheta, 0.0625, 0.0), cloudPhase(cosTheta, 0.03125, 0.0), cloudPhase(cosTheta, 0.015625, 0.0), cloudPhase(cosTheta, 0.0078125, 0.0));
  mediump vec4 phI0 = vec4(cloudPhase(cosTheta, 1.0, 1.0), cloudPhase(cosTheta, 0.5, 1.0), cloudPhase(cosTheta, 0.25, 1.0), cloudPhase(cosTheta, 0.125, 1.0));
  mediump vec4 phI1 = vec4(cloudPhase(cosTheta, 0.0625, 1.0), cloudPhase(cosTheta, 0.03125, 1.0), cloudPhase(cosTheta, 0.015625, 1.0), cloudPhase(cosTheta, 0.0078125, 1.0));

  mediump vec3 accumLight = vec3(0.0);
  mediump float transmittance = 1.0;
  float firstHitDist = -1.0;
  float firstHitH = minAlt;

  if (tEnd > tStart + 1.0) {
    // 해석적 층간 점프 + 지평선 저각(rain_wave_deck 등 40~100km) 장거리 보폭 보장
    // 순수 상층 빙정 권운(cirrus)은 광학적으로 얇아 투과율 조기 종료가 드물므로 스텝 상한을 44로 제한하고 보폭을 2.2× 확장
    float raySpan = tEnd - tStart;
    int maxStepsClamped = clamp(uMaxSteps, 16, 128);
    if (isHighIceOnly) maxStepsClamped = min(maxStepsClamped, 44);
    float stepsF = float(max(maxStepsClamped, 24));
    float longRayW = smoothstep(18000.0, 75000.0, raySpan);
    float maxBaseStep = mix(240.0, 720.0, longRayW);
    float spanForStep = max(activeSpan, raySpan * 0.55);
    float minStepEff = min(uMinStepM, 18.0);
    float baseStep = clamp(spanForStep / stepsF, minStepEff, maxBaseStep);
    if (isHighIceOnly) baseStep = max(baseStep * 2.2, 260.0);
    float distGrow = mix(0.000032, 0.000058, longRayW);
    float t = tStart + baseStep * jit;
    int emptyStreak = 0;
    bool inCloud = false;

    for (int i = 0; i < maxStepsClamped; i++) {
      if (t >= tEnd || transmittance < 0.015) break;

      vec3 pos = uCamPosEcef + rayDir * t;
      float h = length(pos) - uEarthRadiusM;

      // 4개 활성 층 및 계곡 운해 고도 범위 밖이면 다음 활성 층 경계로 1스텝에 점프
      vec4 hChk = step(uMinHeightsM, vec4(h)) * step(vec4(h), uMaxHeightsM) * step(vec4(1e-6), uDensityScales);
      bool inSeaBand = uOrographicP.x > 0.001 && h >= 0.0 && h <= uOrographicP.y;
      if (dot(hChk, vec4(1.0)) < 0.5 && !inSeaBand) {
        inCloud = false;
        emptyStreak = 0;
        float tJump = nextActiveLayerEntryT(uCamPosEcef, rayDir, t, h, tEnd);
        if (tJump >= tEnd) break;
        t = tJump + baseStep * jit;
        continue;
      }

      // 카메라 실거리(t) 기반 보폭 확장: 30km+ 고층 권운(cirrus_only)이 50m 미세 보폭으로 과다 행진하는 현상 방지
      float distScale = 1.0 + t * distGrow;
      float fineStep = baseStep * distScale;

      // 빈 공간 가속(Empty-Space Acceleration): 구름 밖에서 활성 층의 거시 기상장(tMacro)이 모두 비어 있으면 evalCloudDensity 생략 후 4× 보폭 도약
      if (!inCloud && !inSeaBand && uMacroOn > 0.5 && !(uWaveOn > 0.5 && hChk.x > 0.5)) {
        vec3 dRelM = pos - uOriginM;
        vec2 pKmM = vec2(dot(dRelM, uEast), dot(dRelM, uNorth)) * 0.001;
        float invExtKm = 1.0 / max(uMacroExtentM * 0.001, 1.0);
        bool anyMacro = false;
        if (hChk.x > 0.5) {
          if (uMacroBandIdx.x < -0.5) anyMacro = true;
          else {
            mediump vec4 ms = sampleMacroPair(clamp((pKmM + vec2(uMacroDriftU.x, uMacroDriftV.x)) * invExtKm + 0.5, vec2(0.0), vec2(1.0)), uMacroMix);
            mediump float mc = uMacroBandIdx.x < 0.5 ? ms.r : uMacroBandIdx.x < 1.5 ? ms.g : ms.b;
            if (mc >= 0.004) anyMacro = true;
          }
        }
        if (!anyMacro && hChk.y > 0.5) {
          if (uMacroBandIdx.y < -0.5) anyMacro = true;
          else {
            mediump vec4 ms = sampleMacroPair(clamp((pKmM + vec2(uMacroDriftU.y, uMacroDriftV.y)) * invExtKm + 0.5, vec2(0.0), vec2(1.0)), uMacroMix);
            mediump float mc = uMacroBandIdx.y < 0.5 ? ms.r : uMacroBandIdx.y < 1.5 ? ms.g : ms.b;
            if (mc >= 0.004) anyMacro = true;
          }
        }
        if (!anyMacro && hChk.z > 0.5) {
          if (uMacroBandIdx.z < -0.5) anyMacro = true;
          else {
            mediump vec4 ms = sampleMacroPair(clamp((pKmM + vec2(uMacroDriftU.z, uMacroDriftV.z)) * invExtKm + 0.5, vec2(0.0), vec2(1.0)), uMacroMix);
            mediump float mc = uMacroBandIdx.z < 0.5 ? ms.r : uMacroBandIdx.z < 1.5 ? ms.g : ms.b;
            if (mc >= 0.004) anyMacro = true;
          }
        }
        if (!anyMacro && hChk.w > 0.5) {
          if (uMacroBandIdx.w < -0.5) anyMacro = true;
          else {
            mediump vec4 ms = sampleMacroPair(clamp((pKmM + vec2(uMacroDriftU.w, uMacroDriftV.w)) * invExtKm + 0.5, vec2(0.0), vec2(1.0)), uMacroMix);
            mediump float mc = uMacroBandIdx.w < 0.5 ? ms.r : uMacroBandIdx.w < 1.5 ? ms.g : ms.b;
            if (mc >= 0.004) anyMacro = true;
          }
        }
        if (!anyMacro) {
          t += fineStep * 4.0;
          continue;
        }
      }

      // 비행 통과(Fly-Through) 근접 마이크로 스텝: 카메라 550m 이내에서는 보폭을 18m까지 축소해 몰입감 확보
      float nearStep = mix(min(18.0, fineStep), fineStep, smoothstep(60.0, 550.0, t));
      float curStep = inCloud ? nearStep : fineStep * 1.8;
      float footM = max(1.0, t * uPixelAngle);

      mediump float iceF, hFrac, cDepth, cAO, cBeamT;
      mediump float density = evalCloudDensity(pos, h, footM, inCloud, iceF, hFrac, cDepth, cAO, cBeamT);
      if (isnan(density) || isinf(density)) density = 0.0;

      // 산악 지형성 모자구름(Orographic Cap): 산 능선·사면 직전 응결대
      if (uOrographicP.z > 0.001 && uTerrainOn > 0.5 && terM < 1e11 && h > 280.0) {
        float dTer = terM - t;
        float capW = max(uOrographicP.w, 120.0);
        if (dTer > 0.0 && dTer < capW) {
          mediump float capEnv = smoothstep(0.0, capW * 0.28, dTer) * (1.0 - smoothstep(capW * 0.42, capW, dTer));
          mediump float capN = clamp(0.45 + (texture(tShape, pos * 0.00035 + uShapeOffset).r - 0.7906) * 4.2, 0.0, 1.0);
          mediump float capD = uOrographicP.z * capEnv * capN * 0.14 * uExtUnit;
          if (capD > 1e-6) {
            if (density <= 1e-6) { iceF = 0.0; hFrac = 0.45; cDepth = 0.25; cAO = 0.65; cBeamT = 0.85; }
            density += capD;
          }
        }
      }

      if (density > 1e-6) {
        if (!inCloud) {
          inCloud = true;
          emptyStreak = 0;
          t = max(tStart + nearStep * jit, t - curStep);
          continue;
        }
        // 근접 비행 통과 몰입 페이드 (t < 95m 에서 클리핑 없이 부드럽게 감싸임)
        if (t < 95.0) {
          density *= smoothstep(10.0, 95.0, t);
          if (density <= 1e-6) { t += curStep; continue; }
        }
        // 소프트 지형 접촉 페이드: 산 사면/능선과 구름이 만날 때 하드 클리핑 경계선 제거
        if (uTerrainOn > 0.5 && terM < 1e11) {
          density *= smoothstep(0.0, clamp(curStep * 2.5, 120.0, 380.0), terM - t);
          if (density <= 1e-6) {
            t += curStep;
            continue;
          }
        }
        emptyStreak = 0;
        if (firstHitDist < 0.0) {
          firstHitDist = t;
          firstHitH = h;
        }

        // 고도별 지평선 딥(dip) 및 골든아워/저고도(~16°) 위치별 태양 투과율 LUT 정밀 조회 (물리 태양 시지름+대기굴절 반음영 ±0.5°)
        float horizonMu = -sqrt(max(0.0, 2.0 * max(h, 0.0) / uEarthRadiusM));
        float muLocal = muSun < 0.28 ? dot(normalize(pos), uSunDir) : muSun;
        mediump float sunAltVis = smoothstep(horizonMu - 0.009, horizonMu + 0.009, muLocal);
        mediump vec3 sunIrr;
        if (muSun < 0.28 && sunAltVis > 0.001) {
          float hKm = max(0.0, h * 0.001);
          mediump vec3 localTrans = sampleTransmittanceLut(uEarthRadiusM * 0.001 + hKm, muLocal) * cloudSunHazeT(hKm, muLocal, uHazeP);
          sunIrr = uSolarIrradiance * localTrans * uSunRadToLum * sunAltVis;
        } else {
          sunIrr = sunIrrBase * sunAltVis;
        }

        // 태양 방향 광학두께: 광학적으로 얇은 상층 빙정 권운은 1스텝 해석 근사로 태양 행진 생략 (권운 4배 병목 해소)
        mediump float hasUpperShadow = 0.0;
        mediump float sunTau = 0.0;
        if (iceF > 0.7 && density * curStep < 0.025) {
          sunTau = density * max(0.0, maxAlt - h) * 0.45 / max(muSun, 0.18);
        } else {
          int sunStepCap = (iceF > 0.7 && density * curStep < 0.06) ? 2 : 4;
          sunTau = marchSunOpticalDepth(pos, h, maxAlt, muSun, jit, sunStepCap, hasUpperShadow);
        }
        sunTau = (isnan(sunTau) || isinf(sunTau)) ? 8.0 : clamp(sunTau, 0.0, 64.0);
        // 상층 3D 투영 그림자가 작동하면 균일 스칼라 감쇠(cBeamT)를 완화해 햇빛 틈새와 그림자 대비를 자연스럽게 유지
        mediump float effBeamT = hasUpperShadow > 0.5 ? mix(cBeamT, 1.0, 0.72) : cBeamT;

        // 고도별 원거리 태양 투과율(tFarSun R=저층, G=중층, B=상층) 보간
        mediump float farT = 1.0;
        if (uFarSunOn > 0.5 && uFarSunWeight > 0.001) {
          vec3 dRel = pos - uOriginM;
          vec2 fUv = clamp(vec2(dot(dRel, uEast), dot(dRel, uNorth)) / max(2.0 * uFarSunHalfM, 1000.0) + 0.5, vec2(0.0), vec2(1.0));
          mediump vec4 fSample = texture(tFarSun, fUv);
          mediump float midW = smoothstep(2200.0, 3800.0, h);
          mediump float hiW = max(iceF, smoothstep(6000.0, 7800.0, h));
          mediump float fChan = mix(mix(fSample.r, fSample.g, midW), fSample.b, hiW);
          farT = mix(1.0, clamp(fChan, 0.04, 1.0), uFarSunWeight);
        }

        // Bruneton 15파장 유효 투과 LUT 자체가 단파장 선소광을 물리적으로 반영하므로 인위적 적색 보정 제거
        mediump vec3 sunIrrDirect = sunIrr;

        // 수직 기둥 광학두께 추정 (조각구름 vs 파동장 덱)
        mediump float isWaveDeck = (uWaveOn > 0.5 && h <= uMaxHeightsM.x + 20.0) ? 1.0 : 0.0;
        mediump float hClamped = clamp(hFrac, 0.0, 0.96);
        mediump float tauAbove = isWaveDeck > 0.5
          ? max(0.0, cDepth * uWaveBox.z * uDensityScales.x * uExtUnit)
          : max(0.0, cDepth * uExtUnit * 4.0);
        mediump float tauTotal = tauAbove / max(1.0 - hClamped, 0.12);

        // 복사전달 확산 극한(Diffusion Limit): 광학두께가 두꺼워질수록 다중산란 위상함수가 연속적으로 등방(1/4π)화되어 두꺼운 구름 중심의 역광 핫스팟을 막고 얇은 가장자리 은테(silver lining)만 살림
        mediump float viewTau = -log(max(transmittance, 1e-4));
        mediump float tauPath = sunTau + viewTau + 0.35 * tauTotal;
        mediump float dirFrac = exp(-mix(0.18, 0.34, fwdW) * tauPath);
        mediump vec4 effPh0 = mix(vec4(RECIPROCAL_PI4), mix(phW0, phI0, iceF), dirFrac);
        mediump vec4 effPh1 = mix(vec4(RECIPROCAL_PI4), mix(phW1, phI1, iceF), dirFrac);

        // Oz Volumes 8옥타브 다중산란(gSimT 클램프) + 역광/자기 그늘 대비(THRU_BLOCK 1:1) + Takram 파우더
        mediump float ms = approxMS(sunTau, cosTheta, effPh0, effPh1);
        mediump float thinRim = exp(-0.55 * sunTau) * exp(-0.45 * viewTau);
        mediump float frontShadow = 1.0 / (1.0 + 0.14 * sunTau + 0.010 * sunTau * sunTau);
        // approxMS 내부 gSimT가 이미 2차 감쇠를 수행하므로 역광 자기음영은 과도한 이중 제곱 감쇠를 피해 밑면 흑화를 방지
        mediump float backShadow = mix(
          max(0.24, 1.0 / (1.0 + 0.24 * sunTau + 0.14 * viewTau)),
          1.0 / (1.0 + 0.12 * sunTau),
          thinRim
        );
        mediump float sunSelfAtten = mix(frontShadow, backShadow, fwdW) * mix(1.0, max(0.48, exp(-0.05 * max(0.0, tauTotal - 2.0))), fwdW * (1.0 - dirFrac));
        mediump float powderMask = 1.0 - smoothstep(0.90, 0.99, cosTheta) * exp(-1.2 * sunTau) * exp(-0.8 * viewTau);
        mediump float powder = mix(1.0, 1.0 - 0.80 * powderMask * exp(-density * 150.0), 1.0 - iceF);

        // ForeScape DIFF3D (두-흐름 다중산란 투과광은 구름 내부에서 등방화되므로 역광 시에도 밑면 확산광 바닥을 유지)
        mediump vec3 diff3DTerm = vec3(0.0);
        if (uDiff3D > 0.0 && isWaveDeck < 0.5) {
          mediump float gT3 = 1.0 / (1.0 + 0.1125 * sunTau);
          mediump float gMu3D = smoothstep(-0.015, 0.20, muLocal);
          mediump float gDiff3DBack = mix(1.0, 0.52 + 0.48 * exp(-0.28 * sunTau), smoothstep(0.10, 0.85, cosTheta));
          diff3DTerm = sunIrrDirect * (uDiff3D * 0.159155 * farT * effBeamT * gMu3D * gDiff3DBack * gT3 * (1.0 - exp(-sunTau)));
        }

        // 파동장 덱(rain_wave_deck) 전용 두-흐름 확산장 gJ (경사 광학두께 보정으로 저고도 태양 밑면 과암화 방지)
        mediump vec3 deckDiffTerm = vec3(0.0);
        if (isWaveDeck > 0.5 && tauTotal > 0.01) {
          mediump float muPos = max(0.0, muLocal);
          mediump float gMu0 = sqrt(muPos * muPos + 0.0625 * smoothstep(-0.015, 0.14, muLocal)) * smoothstep(-0.018, 0.035, muLocal);
          mediump float gDsun = genusDiffuseField(tauAbove, tauTotal, 1.0 / max(gMu0, 0.03));
          mediump float gDsky = genusDiffuseField(tauAbove, tauTotal, 2.0);
          mediump float gSunW = 0.428571 * (1.0 + 2.0 * max(0.05, gMu0));
          // sunTau는 경사 경로이므로 수직 tauAbove를 경사 보정(1/mu)한 값과 비교해 외부 구름 그림자만 분리
          mediump float selfSlantTau = tauAbove / max(gMu0, 0.22);
          mediump float gExtShadow = max(0.32, exp(-min(max(0.0, sunTau - selfSlantTau * 0.95) * 0.25, 6.0)));
          mediump float gDiffBacklit = mix(1.0, 0.58 + 0.42 * exp(-0.18 * max(0.0, tauTotal - 1.5)), smoothstep(0.15, 0.88, cosTheta));
          mediump vec3 gJ = (sunIrrDirect * (effBeamT * gExtShadow * gDiffBacklit * gMu0 * gSunW * gDsun) + skyIrr * (0.159155 * gDsky)) * 0.159155;
          mediump float gTn = 1.0 / (1.0 + 0.1125 * tauTotal);
          mediump float gDir = max(0.0, 1.0 + clamp(gTn / max(gDsun, 1e-3), 0.0, 1.0) * dot(rayDir, camUp));
          deckDiffTerm = gJ * gDir;
        }

        // 하늘 확산광 (밑면 AO·반태양 감쇠 바닥을 완화해 두꺼운 구름 아래 과도한 검푸른 그림자 방지)
        mediump float gAoTerm = max(0.48, exp(-0.34 * cAO * cDepth));
        mediump float gVertAmb = mix(0.58, 1.08, smoothstep(0.04, 0.82, hClamped)) * mix(0.65, 1.0, gAoTerm);
        mediump float gAntiSolarAmb = mix(0.62, 1.0, exp(-0.18 * sunTau));
        mediump float gSkyPhys = (genusDiffuseField(tauAbove, tauTotal, 2.0) + exp(-0.3 * tauAbove)) * 0.025330 * gVertAmb * gAntiSolarAmb;
        mediump float skyGrad = (0.58 + 0.42 * hClamped) * max(0.50, exp(-0.75 * cAO * cDepth));
        mediump float gSkyOld = mix(RECIPROCAL_PI4, 0.079577 * exp(-0.24 * tauAbove), isWaveDeck) * skyGrad * gAntiSolarAmb;
        mediump float gOverSkyT = mix(0.48, 1.0, cBeamT);
        mediump float gSkyBr = max(gSkyPhys, gSkyOld * gOverSkyT);
        mediump vec3 skyTerm = skyIrr * mix(gSkyBr, gSkyOld, isWaveDeck) * uSkyLightScale;

        // 지표면 반사 상향광 (구름 밑면은 지표에서 직접 조사되므로 위쪽 tauAbove가 아닌 아래쪽 gTbS로만 감쇠, 파동 덱에도 반영)
        mediump float gTbS = tauAbove * (hClamped / max(1.0 - hClamped, 0.12));
        mediump float gGndTrans = (genusDiffuseField(gTbS, max(gTbS, tauTotal), 2.0) + exp(-0.35 * gTbS)) * 0.5;
        mediump vec3 gGndIrr = 0.14 * (sunIrr * max(0.0, muLocal) * (0.25 + 0.55 * cBeamT) + skyIrr * 0.22) * 0.159155;
        mediump vec3 groundBounce = gGndIrr * (gGndTrans * mix(1.0, 0.65, isWaveDeck) * uSkyLightScale * uGroundBounceScale);
        mediump vec3 cityTerm = vec3(0.0);
        if (dot(uCityUp, vec3(1.0)) > 1e-6) {
          vec3 cRel = pos - uOriginM;
          mediump float cMap = sampleCityLight(vec2(dot(cRel, uEast), dot(cRel, uNorth)));
          mediump float cAltFade = exp(-max(h - 1000.0, 0.0) / 4500.0);
          mediump float cBaseFade = exp(-min(0.12 * gTbS, 3.5)) * (1.0 - 0.55 * hClamped);
          cityTerm = uCityUp * (cMap * cAltFade * cBaseFade);
        }
        mediump vec3 nightAmbTerm = uNightCloudAmb * (0.65 + 0.35 * hClamped);
        // 동시 달빛 복사 항 (박명·야간 연속 전이; 낮에는 uMoonIrrRatio <= 2.5e-6 으로 자연 묻힘)
        mediump vec3 moonTerm = vec3(0.0);
        if (uMoonIrrRatio > 1e-9 && muMoon > -0.08) {
          mediump float mTau = tauAbove / max(muMoon, 0.14);
          mediump float mAtten = exp(-min(mTau * 0.45, 6.0));
          moonTerm = moonIrrBase * (moonPhaseW * mAtten * powder * effBeamT) + moonSkyIrr * (RECIPROCAL_PI4 * gVertAmb * uSkyLightScale);
        }
        mediump vec3 sampleLit = sunIrrDirect * (ms * powder * farT * effBeamT * sunSelfAtten) + diff3DTerm + deckDiffTerm + skyTerm + groundBounce + cityTerm + nightAmbTerm + moonTerm;

        // 구름 내부 번개 3D 볼륨 점광원 산란 (In-Cloud Lightning)
        if (uLightningColor.w > 0.001) {
          vec3 toBolt = uLightningPos.xyz - pos;
          float dBolt = length(toBolt);
          float rBolt = max(uLightningPos.w, 600.0);
          float nD = dBolt / rBolt;
          mediump float boltAtten = exp(-nD * 1.15) / (1.0 + nD * nD * 2.5);
          mediump float boltPhase = mix(RECIPROCAL_PI4, hgPhase(dot(rayDir, toBolt / max(dBolt, 1.0)), 0.45), 0.45);
          sampleLit += uLightningColor.rgb * (uLightningColor.w * boltAtten * (0.65 + 3.2 * boltPhase) * (0.45 + 0.55 * clamp(density * 140.0, 0.0, 1.0)));
        }

        // 에너지 보존형 Beer-Lambert 적분
        if (any(isnan(sampleLit)) || any(isinf(sampleLit))) sampleLit = vec3(0.0);
        mediump float stepTrans = exp(-density * curStep);
        accumLight += transmittance * sampleLit * (1.0 - stepTrans);
        transmittance *= stepTrans;
      } else if (inCloud) {
        emptyStreak++;
        if (emptyStreak >= 3) inCloud = false;
      }

      t += curStep;
    }
  }

  // 3D 구름 대기 원근(Aerial Perspective) — 하늘/지형과 동일한 Bruneton 4D 산란 LUT 통합 적용
  mediump float alpha = clamp(1.0 - transmittance, 0.0, 1.0);
  if (alpha > 0.002 && firstHitDist > 0.0) {
    mediump vec3 atmTrans, atmInscatter;
    computeBrunetonAerial(uCamPosEcef, camH, rayDir, firstHitDist, firstHitH, uSunDir, muSun, sunIrrBase, skyIrr, cosTheta, alpha, 120.0, atmTrans, atmInscatter);
    accumLight = accumLight * atmTrans + atmInscatter * alpha;
  }

  // 구름 하부 볼륨 빛내림(Crepuscular Rays: 8스텝, 활성 구름층+매크로 LUT 틈새 정렬) + 비기둥/미류운(Rain Shafts/Virga) (추가 샘플러 0개)
  if (wantSubCloud) {
    bool doGodRay = uGodRayIntensity > 0.001 && muSun > 0.02 && cosTheta > 0.15;
    bool doRain = uRainShaftIntensity > 0.001;
    float tSubCap = min(terM, 26000.0);
    float tSubEnd = tStart > 120.0 ? min(tStart, tSubCap) : tSubCap;
    if ((doGodRay || doRain) && tSubEnd > 120.0) {
      mediump vec3 subLight = vec3(0.0);
      mediump float subTrans = 1.0;
      int subN = doGodRay ? 8 : 6;
      float dsSub = tSubEnd / float(subN);
      float invTileSub = 1.0 / max(uTileM, 500.0);
      float invExtKmSub = 1.0 / max(uMacroExtentM * 0.001, 1.0);
      mediump float shaftPhase = (min(hgPhase(cosTheta, 0.76), 1.65) * 0.86 + RECIPROCAL_PI4 * 0.14) * smoothstep(0.15, 0.72, cosTheta);
      mediump float rainPhase = hgPhase(cosTheta, 0.55) * 0.18 + 0.06;
      for (int s = 0; s < 8; s++) {
        if (s >= subN) break;
        float tS = dsSub * (float(s) + 0.25 + 0.50 * jit);
        vec3 pS = uCamPosEcef + rayDir * tS;
        float hS = length(pS) - uEarthRadiusM;
        if (hS < -50.0) break;
        if (doGodRay) {
          mediump float sunBeamT = 1.0;
          for (int k = 0; k < 4; k++) {
            float dsK = k == 0 ? uDensityScales.x : k == 1 ? uDensityScales.y : k == 2 ? uDensityScales.z : uDensityScales.w;
            if (dsK <= 1e-6) continue;
            float loK = k == 0 ? uMinHeightsM.x : k == 1 ? uMinHeightsM.y : k == 2 ? uMinHeightsM.z : uMinHeightsM.w;
            float hiK = k == 0 ? uMaxHeightsM.x : k == 1 ? uMaxHeightsM.y : k == 2 ? uMaxHeightsM.z : uMaxHeightsM.w;
            if (hiK <= loK) continue;
            float hCloudK = loK + 0.22 * (hiK - loK);
            if (hCloudK <= hS + 20.0) continue;
            float dToK = clamp((hCloudK - hS) / max(muSun, 0.07), 0.0, 48000.0);
            vec3 pC = pS + uSunDir * dToK;
            vec3 dRelC = pC - uOriginM;
            vec2 planeC = vec2(dot(dRelC, uEast), dot(dRelC, uNorth));
            vec2 wDrK = k == 0 ? vec2(uDriftU.x, uDriftV.x) : k == 1 ? vec2(uDriftU.y, uDriftV.y) : k == 2 ? vec2(uDriftU.z, uDriftV.z) : vec2(uDriftU.w, uDriftV.w);
            mediump vec4 wMaskK = vec4(k == 0 ? 1.0 : 0.0, k == 1 ? 1.0 : 0.0, k == 2 ? 1.0 : 0.0, k == 3 ? 1.0 : 0.0);
            mediump float covK = dot(textureLod(tWeather, planeC * invTileSub + wDrK + uLife.xy, 1.5), wMaskK);
            float mBandK = k == 0 ? uMacroBandIdx.x : k == 1 ? uMacroBandIdx.y : k == 2 ? uMacroBandIdx.z : uMacroBandIdx.w;
            if (uMacroOn > 0.5 && mBandK >= -0.5) {
              vec2 mDrK = k == 0 ? vec2(uMacroDriftU.x, uMacroDriftV.x) : k == 1 ? vec2(uMacroDriftU.y, uMacroDriftV.y) : k == 2 ? vec2(uMacroDriftU.z, uMacroDriftV.z) : vec2(uMacroDriftU.w, uMacroDriftV.w);
              mediump vec4 msK = sampleMacroPair(clamp((planeC * 0.001 + mDrK) * invExtKmSub + 0.5, vec2(0.0), vec2(1.0)), uMacroMix);
              mediump float mCovK = mBandK < 0.5 ? msK.r : mBandK < 1.5 ? msK.g : msK.b;
              mediump float gMSK = dot(texture(tMacroLut, vec2(clamp(mCovK, 0.0, 1.0), 0.5)), wMaskK);
              covK = clamp((covK - gMSK) / max(1.0 - gMSK, 1e-3), 0.0, 1.0);
            }
            if (covK > 0.02) {
              mediump float iceK = k == 0 ? uIceFrac.x : k == 1 ? uIceFrac.y : k == 2 ? uIceFrac.z : uIceFrac.w;
              mediump float tauK = covK * covK * mix(3.4, 0.85, iceK) * min(2.2, (hiK - loK) / 1400.0 + 0.55);
              sunBeamT *= exp(-tauK);
              if (sunBeamT < 0.02) break;
            }
          }
          if (uFarSunOn > 0.5 && uFarSunWeight > 0.01 && sunBeamT > 0.02) {
            float dToBase = clamp((max(cloudBaseAlt, 600.0) - hS) / max(muSun, 0.08), 0.0, 45000.0);
            vec3 dRelBase = (pS + uSunDir * dToBase) - uOriginM;
            vec2 fUvS = clamp(vec2(dot(dRelBase, uEast), dot(dRelBase, uNorth)) / max(2.0 * uFarSunHalfM, 1000.0) + 0.5, vec2(0.0), vec2(1.0));
            sunBeamT *= mix(1.0, texture(tFarSun, fUvS).r, uFarSunWeight * 0.55);
          }
          mediump float rayHaze = exp(-max(hS, 0.0) / 2600.0) * exp(-tS / 22000.0);
          subLight += subTrans * sunIrrBase * (uGodRayIntensity * 0.000018 * sunBeamT * rayHaze * shaftPhase * dsSub);
        }
        if (doRain && hS < uRainBaseM) {
          vec3 dRelR = pS - uOriginM;
          vec2 pMR = vec2(dot(dRelR, uEast), dot(dRelR, uNorth));
          mediump vec4 wR = textureLod(tWeather, pMR * invTileSub + vec2(uDriftU.x, uDriftV.x) + uLife.xy, 1.5);
          mediump float rainMask = uWaveOn > 0.5 ? 0.85 : smoothstep(0.42, 0.82, max(wR.r, wR.g));
          // 성숙한 응결 구름(tGrowth: qc * m) 아래에 국지적 강수 기둥/비꼬리(virga) 집중
          if (uGrowthOn > 0.5) {
            mediump vec4 gr0 = sampleGrowthLane(pMR, 0);
            mediump vec4 gr1 = sampleGrowthLane(pMR, 1);
            mediump float growthRain = max(gr0.g * (0.35 + 0.65 * gr0.a), gr1.g * (0.35 + 0.65 * gr1.a));
            rainMask = mix(rainMask, clamp(growthRain * 1.35, 0.0, 1.0), 0.65);
          }
          if (rainMask > 0.01) {
            mediump float streak = 0.62 + 0.38 * textureLod(tNoiseTile, vec2((pMR.x + pMR.y) * 0.00055, hS * 0.00012), 0.0).r;
            mediump float baseFade = smoothstep(uRainBaseM, uRainBaseM * 0.76, hS) * smoothstep(0.0, max(uRainBaseM * 0.12, 80.0), hS);
            mediump float rExt = uRainShaftIntensity * rainMask * streak * baseFade * 0.00013;
            mediump float rTrans = exp(-rExt * dsSub);
            mediump vec3 rLit = (sunIrrBase * rainPhase * 0.45 + skyIrr * RECIPROCAL_PI4 * 0.42) * 0.55;
            subLight += subTrans * rLit * (1.0 - rTrans);
            subTrans *= rTrans;
          }
        }
      }
      accumLight = subLight + subTrans * accumLight;
      transmittance *= subTrans;
      alpha = clamp(1.0 - transmittance, 0.0, 1.0);
    }
  }

  // 원거리 지평선 2D 구름 연속 연장(uMaxRayM ~ 385km): 추가 샘플러 0개(기존 tWeather/tMacro/tMacroLut/LUT 재사용)
  float farFirstHitOut = -1.0;
  if (uFarHorizonOn > 0.5 && transmittance > 0.02 && terM > 1e11) {
    mediump vec3 farRgb = vec3(0.0);
    mediump float farAccA = 0.0;
    float farFirstHit = 0.0;
    float farFirstH = minAlt;
    float invTileM = 1.0 / max(uTileM, 500.0);
    float invTileKm = 1000.0 * invTileM;
    float invExtKm = 1.0 / max(uMacroExtentM * 0.001, 1.0);
    for (int s = 0; s < 4; s++) {
      int k = int(s == 0 ? uFarOrder.x : s == 1 ? uFarOrder.y : s == 2 ? uFarOrder.z : uFarOrder.w);
      float ds = k == 0 ? uDensityScales.x : k == 1 ? uDensityScales.y : k == 2 ? uDensityScales.z : uDensityScales.w;
      if (ds <= 1e-6) continue;
      float lo = k == 0 ? uMinHeightsM.x : k == 1 ? uMinHeightsM.y : k == 2 ? uMinHeightsM.z : uMinHeightsM.w;
      float hi = k == 0 ? uMaxHeightsM.x : k == 1 ? uMaxHeightsM.y : k == 2 ? uMaxHeightsM.z : uMaxHeightsM.w;
      if (hi <= lo) continue;
      float hMidM = 0.5 * (lo + hi);
      vec2 fHit = intersectSphere(uCamPosEcef, rayDir, uEarthRadiusM + hMidM);
      float d = camH < hMidM ? fHit.y : (fHit.x > 0.0 ? fHit.x : fHit.y);
      if (d <= 0.0) continue;
      float cutFade = smoothstep(uMaxRayM - 8000.0, uMaxRayM + 12000.0, d) * (1.0 - smoothstep(325000.0, 385000.0, d));
      if (cutFade <= 0.005) continue;

      vec3 hitPos = uCamPosEcef + rayDir * d;
      vec3 hitUp = normalize(hitPos);
      vec3 dRel = hitPos - uOriginM;
      vec2 planeM = vec2(dot(dRel, uEast), dot(dRel, uNorth));
      vec2 pKm = planeM * 0.001;
      vec2 wDr = k == 0 ? vec2(uDriftU.x, uDriftV.x) : k == 1 ? vec2(uDriftU.y, uDriftV.y) : k == 2 ? vec2(uDriftU.z, uDriftV.z) : vec2(uDriftU.w, uDriftV.w);
      vec2 kDr = k == 0 ? vec2(uDriftKmU.x, uDriftKmV.x) : k == 1 ? vec2(uDriftKmU.y, uDriftKmV.y) : k == 2 ? vec2(uDriftKmU.z, uDriftKmV.z) : vec2(uDriftKmU.w, uDriftKmV.w);
      vec2 baseUv = planeM * invTileM;
      vec2 wUv = baseUv + wDr;
      mediump vec4 wMask = vec4(k == 0 ? 1.0 : 0.0, k == 1 ? 1.0 : 0.0, k == 2 ? 1.0 : 0.0, k == 3 ? 1.0 : 0.0);
      mediump float fA = dot(textureLod(tWeather, wUv + uLife.xy, 2.0), wMask);
      mediump float fB = uLifeW > 0.002 ? dot(textureLod(tWeather, wUv + uLife.zw, 2.0), wMask) : fA;
      mediump float dens = uLifeW > 0.002 ? genusSheetMix(vec4(fA), vec4(fB), vec4(uLifeW)).x : fA;
      if (uSheetOn > 0.5) {
        vec2 wUvB = genusSheetB(baseUv + kDr * invTileKm);
        mediump float fBA = dot(textureLod(tWeather, wUvB + uLife.xy, 2.0), wMask);
        mediump float fBB = uLifeW > 0.002 ? dot(textureLod(tWeather, wUvB + uLife.zw, 2.0), wMask) : fBA;
        mediump float densB = uLifeW > 0.002 ? genusSheetMix(vec4(fBA), vec4(fBB), vec4(uLifeW)).x : fBA;
        dens = genusSheetMix(vec4(dens), vec4(densB), vec4(genusSheetW(pKm + kDr))).x;
      }
      if (uLsAmt > 0.001) {
        mediump float densC = clamp(dens, 0.0, 1.0);
        dens = pow(max(densC, 1e-4), exp(-uLsAmt * 0.85 * (2.0 * genusLsField(pKm + kDr) - 1.0))) * step(1e-4, densC);
      }
      mediump float covRef = 0.5;
      float mBand = k == 0 ? uMacroBandIdx.x : k == 1 ? uMacroBandIdx.y : k == 2 ? uMacroBandIdx.z : uMacroBandIdx.w;
      if (uMacroOn > 0.5 && mBand >= -0.5) {
        vec2 mDr = k == 0 ? vec2(uMacroDriftU.x, uMacroDriftV.x) : k == 1 ? vec2(uMacroDriftU.y, uMacroDriftV.y) : k == 2 ? vec2(uMacroDriftU.z, uMacroDriftV.z) : vec2(uMacroDriftU.w, uMacroDriftV.w);
        vec2 mUv = clamp((pKm + mDr) * invExtKm + 0.5, vec2(0.0), vec2(1.0));
        mediump vec4 ms = sampleMacroPair(mUv, uMacroMix);
        mediump float mCov = mBand < 0.5 ? ms.r : mBand < 1.5 ? ms.g : ms.b;
        covRef = mCov;
        mediump float gMS = dot(texture(tMacroLut, vec2(clamp(mCov, 0.0, 1.0), 0.5)), wMask);
        dens = clamp((dens - gMS) / max(1.0 - gMS, 1e-3), 0.0, 1.0);
        dens = pow(max(dens, 1e-4), mix(1.0, 1.85, clamp(gMS * 1.25, 0.0, 1.0) * (1.0 - smoothstep(0.72, 0.96, mCov)))) * step(1e-4, dens);
      }
      if (dens <= 0.005) continue;
      mediump float fErode = mix(0.26, 0.02, smoothstep(0.60, 0.94, covRef));
      dens = smoothstep(fErode, 1.0, dens);
      if (dens <= 0.005) continue;
      mediump float dp = k == 0 ? uDensPow.x : k == 1 ? uDensPow.y : k == 2 ? uDensPow.z : uDensPow.w;
      mediump float effDp = mix(max(1.15, clamp(dp, 0.35, 2.2)), clamp(dp, 0.65, 2.2), smoothstep(0.55, 0.94, dens));
      dens = pow(max(dens, 1e-4), effDp);
      mediump float tauV = min(8.0, uExtUnit * ds * (hi - lo));
      mediump float sinEl = max(abs(dot(rayDir, hitUp)), 0.16);
      mediump float tauRay = tauV * dens * min(3.2, 0.65 / sinEl);
      mediump float farA = (1.0 - exp(-tauRay)) * cutFade;
      if (farA <= 0.005) continue;

      float muHit = dot(hitUp, uSunDir);
      float hHitKm = max(0.0, hMidM * 0.001);
      mediump vec3 fSunTrans = sampleTransmittanceLut(uEarthRadiusM * 0.001 + hHitKm, muHit) * cloudSunHazeT(hHitKm, muHit, uHazeP);
      mediump vec3 fSunE = uSolarIrradiance * fSunTrans * uSunRadToLum;
      mediump vec3 fSkyE = sampleIrradianceLut(uEarthRadiusM * 0.001 + hHitKm, muHit) * (2.0 * PI) * uSkyRadToLum;
      float fHorMu = -sqrt(max(0.0, 2.0 * hHitKm / (uEarthRadiusM * 0.001)));
      mediump float sunLit = smoothstep(fHorMu - 0.009, fHorMu + 0.009, muHit);
      mediump float isIce = k == 0 ? uIceFrac.x : k == 1 ? uIceFrac.y : k == 2 ? uIceFrac.z : uIceFrac.w;
      mediump float gP = mix(0.45, 0.65, isIce);
      mediump float phF = hgPhase(cosTheta, gP);
      mediump float fDirFrac = exp(-0.22 * tauRay) * (1.0 - clamp(uCloudAirShade, 0.0, 1.0));
      mediump float ph = mix(RECIPROCAL_PI4, phF, 0.55 * fDirFrac);
      mediump float fMs = exp(-min(tauRay * 0.22, 2.2));
      mediump float fBackT = mix(1.0, max(0.32, exp(-min(tauRay * 0.26, 3.2))), fwdW);
      mediump float fBacklit = exp(-min(tauRay * 0.20, 2.4)) * mix(1.0, 0.50 + 0.50 * exp(-0.28 * tauRay), fwdW);
      mediump float fUnder = mix(0.52, 0.90, exp(-min(tauV * dens * 0.35, 2.5)));
      mediump vec3 fSunTerm = fSunE * sunLit * mix(0.022, ph, clamp(fMs * fBacklit * fBackT, 0.0, 1.0)) * (1.0 - clamp(uCloudAirShade, 0.0, 1.0));
      mediump vec3 fSkyTerm = fSkyE * (RECIPROCAL_PI4 * fUnder * uSkyLightScale);
      mediump float fCityW = dot(uCityUp, vec3(1.0)) > 1e-6 ? sampleCityLight(planeM) : 0.0;
      mediump float fCityFade = exp(-max(hHitKm - 1.0, 0.0) / 4.5);
      mediump vec3 cloudLit = (fSunTerm + fSkyTerm) * (0.72 + 0.28 * fMs) + uCityUp * (fCityW * 0.28 * fCityFade) + uNightCloudAmb * 0.55;
      farRgb = mix(farRgb, cloudLit, farA);
      farAccA = 1.0 - (1.0 - farAccA) * (1.0 - farA);
      if (farFirstHit <= 0.0 || d < farFirstHit) {
        farFirstHit = d;
        farFirstH = hMidM;
      }
    }
    if (farAccA > 0.004 && farFirstHit > 0.0) {
      mediump vec3 fAtmT, fAtmInscatter;
      computeBrunetonAerial(uCamPosEcef, camH, rayDir, farFirstHit, farFirstH, uSunDir, muSun, sunIrrBase, skyIrr, cosTheta, farAccA, 240.0, fAtmT, fAtmInscatter);
      farRgb = farRgb * fAtmT + fAtmInscatter * farAccA;
      if (any(isnan(farRgb)) || any(isinf(farRgb))) farRgb = vec3(0.0);
      accumLight += transmittance * farRgb;
      transmittance *= (1.0 - farAccA);
      alpha = clamp(1.0 - transmittance, 0.0, 1.0);
      farFirstHitOut = farFirstHit;
    }
  }

  vec4 outCol = vec4(max(accumLight, vec3(0.0)), alpha);
  if (any(isnan(outCol)) || any(isinf(outCol))) outCol = vec4(0.0);
  fragColor = outCol;
  float outDistKm = firstHitDist > 0.0 ? min(firstHitDist * 0.001, 250.0) : (farFirstHitOut > 0.0 ? min(farFirstHitOut * 0.001, 250.0) : 250.0);
  float outHit = (firstHitDist > 0.0 || farFirstHitOut > 0.0) ? 1.0 : 0.0;
  float outTauProxy = clamp(-log(max(transmittance, 1e-4)) * 0.125, 0.0, 1.0);
  fragDepth = vec4(outDistKm, transmittance, outTauProxy, outHit);
}
`;

/**
 * Pass 2: 네이티브 2×2 체커보드 시간 업스케일 + 시간 수렴 TAA.
 * - 정지 화면에서 활성 셀도 히스토리와 시간 누적 블렌딩해 IGN 지터 노이즈와 2×2 체커보드 격자를 완전히 제거.
 */
const CLOUD_RESOLVE_FRAG = /* glsl */ `
precision highp float;

in vec2 vUv;
layout(location = 0) out vec4 fragColor;
layout(location = 1) out vec4 fragDepth;

uniform sampler2D tCurrent;
uniform sampler2D tHistory;
uniform sampler2D tCurrentDepth;
uniform sampler2D tHistoryDepth;
uniform mat4 uInvProj;
uniform mat4 uCamToEcef;
uniform mat4 uPrevViewProj;
uniform vec3 uCamPosEcef;
uniform float uEarthRadiusM;
uniform float uReprojAltM;
uniform vec2 uFullSize;
uniform vec2 uCurSize;
uniform vec2 uCurrentScale;
uniform vec2 uActiveCell;
uniform float uUpscaleOn;
uniform float uHasHistory;
uniform float uTemporalAlpha;
uniform float uCamMotion;
uniform float uFastScrub;

vec4 clean4(vec4 v) {
  return (any(isnan(v)) || any(isinf(v))) ? vec4(0.0) : v;
}

vec4 cleanDepth(vec4 v) {
  return (any(isnan(v)) || any(isinf(v))) ? vec4(250.0, 1.0, 0.0, 0.0) : v;
}

void main() {
  ivec2 fullCoord = ivec2(gl_FragCoord.xy);
  ivec2 curSize = max(ivec2(uCurSize), ivec2(1));
  ivec2 lowCoord = clamp(fullCoord / 2, ivec2(0), curSize - ivec2(1));
  vec2 allocSize = max(vec2(textureSize(tCurrent, 0)), vec2(1.0));
  vec2 halfTexel = 0.5 / allocSize;
  vec2 curUvMax = max(halfTexel, uCurrentScale - halfTexel);
  vec2 curUv = clamp(vUv * uCurrentScale, halfTexel, curUvMax);
  vec4 curExactRaw = uUpscaleOn > 0.5 ? texelFetch(tCurrent, lowCoord, 0) : texture(tCurrent, curUv);
  bool curExactBad = any(isnan(curExactRaw)) || any(isinf(curExactRaw));
  vec4 curExact = curExactBad ? vec4(0.0) : curExactRaw;
  vec4 curSmooth = clean4(texture(tCurrent, curUv));
  vec4 curDExact = uUpscaleOn > 0.5 ? cleanDepth(texelFetch(tCurrentDepth, lowCoord, 0)) : cleanDepth(texture(tCurrentDepth, curUv));
  vec4 curDSmooth = cleanDepth(texture(tCurrentDepth, curUv));
  if (uHasHistory < 0.5) {
    fragColor = curSmooth;
    fragDepth = curDSmooth;
    return;
  }

  vec4 ndc = vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec4 vp = uInvProj * ndc;
  vec3 rd = normalize((uCamToEcef * vec4(normalize(vp.xyz / max(abs(vp.w), 1e-6)), 0.0)).xyz);
  // 픽셀별 MRT 구름 전면 거리(tCurrentDepth.r km, .a hitValid)를 우선 사용해 이동·고도 변경 시 잔상 제거
  float hitD = -1.0;
  if (curDExact.a > 0.5 && curDExact.r > 0.05 && curDExact.r < 249.0) {
    hitD = curDExact.r * 1000.0;
  } else if (curDSmooth.a > 0.5 && curDSmooth.r > 0.05 && curDSmooth.r < 249.0) {
    hitD = curDSmooth.r * 1000.0;
  } else {
    float rTarget = uEarthRadiusM + max(uReprojAltM, 300.0);
    float camR = length(uCamPosEcef);
    float b = dot(uCamPosEcef, rd);
    float c = dot(uCamPosEcef, uCamPosEcef) - rTarget * rTarget;
    float disc = max(0.0, b * b - c);
    float sDisc = sqrt(disc);
    hitD = (camR > rTarget && -b - sDisc > 0.0) ? max(150.0, -b - sDisc) : max(150.0, -b + sDisc);
  }
  vec3 worldPos = uCamPosEcef + rd * min(max(hitD, 50.0), 250000.0);

  vec4 prevClip = uPrevViewProj * vec4(worldPos, 1.0);
  vec2 prevUv = (prevClip.xy / max(abs(prevClip.w), 1e-5)) * 0.5 + 0.5;
  bool inBounds = prevClip.w > 0.0 && all(greaterThanEqual(prevUv, vec2(0.0))) && all(lessThanEqual(prevUv, vec2(1.0)));
  if (!inBounds) {
    fragColor = curSmooth;
    fragDepth = curDSmooth;
    return;
  }

  vec4 hist = clean4(texture(tHistory, prevUv));
  vec4 histD = cleanDepth(texture(tHistoryDepth, prevUv));
  float motion = clamp(uCamMotion, 0.0, 1.0);
  bool scrubOn = uFastScrub > 0.5;

  if (uUpscaleOn > 0.5) {
    vec2 cell = mod(floor(gl_FragCoord.xy), 2.0);
    bool isUpdated = abs(cell.x - uActiveCell.x) < 0.5 && abs(cell.y - uActiveCell.y) < 0.5;
    if (isUpdated) {
      if (curExactBad) {
        fragColor = hist;
        fragDepth = histD;
        return;
      }
      // 정지 화면에서는 히스토리와 시간 누적 블렌딩해 IGN 지터/체커보드 격자를 수렴시키고, 이동·스크럽 시 즉시 갱신
      float blendW = scrubOn ? 0.92 : (motion < 0.05 ? mix(0.38, 0.90, motion / 0.05) : 1.0);
      fragColor = clean4(mix(hist, curExact, blendW));
      fragDepth = cleanDepth(mix(histD, curDExact, blendW));
      return;
    }
    if (!scrubOn && motion < 0.005) {
      fragColor = hist;
      fragDepth = histD;
      return;
    }
  }

  vec2 texel = 1.0 / allocSize;
  vec4 m1 = curSmooth;
  vec4 m2 = curSmooth * curSmooth;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      if (dx == 0 && dy == 0) continue;
      vec4 s = clean4(texture(tCurrent, clamp(curUv + vec2(float(dx), float(dy)) * texel, halfTexel, curUvMax)));
      m1 += s;
      m2 += s * s;
    }
  }
  vec4 mean = m1 / 9.0;
  vec4 stddev = sqrt(max(m2 / 9.0 - mean * mean, vec4(0.0)));
  float gamma = mix(3.2, 0.85, scrubOn ? 1.0 : motion);
  vec4 clippedHist = clamp(hist, mean - gamma * stddev, mean + gamma * stddev);

  if (uUpscaleOn > 0.5) {
    float w = scrubOn ? 0.72 : clamp(motion * 0.45, 0.0, 0.45);
    fragColor = clean4(mix(clippedHist, curSmooth, w));
    fragDepth = cleanDepth(mix(histD, curDSmooth, w));
  } else {
    if (curExactBad) {
      fragColor = hist;
      fragDepth = histD;
      return;
    }
    float alpha = scrubOn ? 0.72 : clamp(mix(uTemporalAlpha, 0.65, motion), 0.04, 1.0);
    fragColor = clean4(mix(clippedHist, curExact, alpha));
    fragDepth = cleanDepth(mix(histD, curDExact, alpha));
  }
}
`;

export interface CustomCloudRenderInput {
  camPosEcef: Vector3;
  camToEcef: Matrix4;
  invProj: Matrix4;
  viewProjEcef: Matrix4;
  sunDir: Vector3;
  moonDir?: Vector3;
  moonIrrRatio?: number;
  earthRadiusM: number;
  atmosTopM: number;
  originM: Vector3;
  east: Vector3;
  north: Vector3;
  tileM: number;
  macroExtentM: number;
  macroOn: boolean;
  macroMix: number;
  macroLutTex?: Texture | null;
  macroDriftU?: Vector4;
  macroDriftV?: Vector4;
  weatherTex: Texture | null;
  macroTex: Texture | null;
  shapeTex: Texture | null;
  terrainDistTex: Texture | null;
  farSunTex: Texture | null;
  farSunWeight: number;
  farSunHalfM: number;
  transmittanceTex: Texture | null;
  irradianceTex: Texture | null;
  scatteringTex?: Texture | null;
  singleMieScatteringTex?: Texture | null;
  noiseTileTex?: Texture | null;
  waveTex?: Texture | null;
  minHeightsM: Vector4;
  maxHeightsM: Vector4;
  densityScales: Vector4;
  profExpTerms?: Vector4;
  profExponents?: Vector4;
  profLinearTerms?: Vector4;
  profConstTerms?: Vector4;
  extUnit?: number;
  shapeRepeat?: Vector3;
  shapeOffset?: Vector3;
  densPow: Vector4;
  thin?: Vector4;
  tauVar?: Vector4;
  iceFrac: Vector4;
  driftU: Vector4;
  driftV: Vector4;
  driftKmU?: Vector4;
  driftKmV?: Vector4;
  macroBandIdx: Vector4;
  life?: Vector4;
  lifeW?: number;
  sheetOn?: boolean;
  lsAmt?: number;
  genusOn?: Vector4;
  genusMode?: Vector4;
  genusBase?: Vector4;
  genusTop?: Vector4;
  genusEdge?: Vector4;
  genusAO?: Vector4;
  genusFloor?: Vector4;
  beamTrans?: Vector4;
  erode?: Vector4;
  carve?: Vector4;
  wisp?: Vector4;
  grain?: Vector4;
  grainDir?: Vector4;
  cellAmp?: Vector4;
  cellLamKm?: Vector4;
  cellDir?: Vector4;
  turbulence?: Vector4;
  billowOn?: boolean;
  billowLanes?: Vector4;
  billowP?: Vector4;
  waveOn?: boolean;
  waveBox?: Vector4;
  waveP?: Vector4;
  waveDriftM?: Vector2;
  pixelAngleRad?: number;
  solarIrradiance: Vector3;
  sunRadToLum?: Vector3;
  skyRadToLum?: Vector3;
  cityUp: Vector3;
  nightCloudAmb?: Vector3;
  cityTex?: Texture | null;
  cityTexOn?: boolean;
  cityExtentM?: number;
  cityShiftM?: Vector2;
  cityFallback?: number;
  hazeP: Vector2;
  cloudAirShade: number;
  cloudSkyT: number;
  moonLightW?: number;
  diff3D?: number;
  skyLightScale?: number;
  groundBounceScale?: number;
  maxRayM: number;
  minStepM: number;
  maxSteps: number;
  sunSteps: number;
  temporalUpscale: boolean;
  temporalAlpha: number;
  camMotion: number;
  // ── 네이티브 +@ 볼륨 물리 확장 ──
  lightningPos?: Vector4;
  lightningColor?: Vector4;
  godRayIntensity?: number;
  rainShaftIntensity?: number;
  rainBaseM?: number;
  orographicP?: Vector4;
  anvilLanes?: Vector4;
  convectionPhase?: number;
  growthTex?: Texture | null;
  growthOn?: boolean;
  growthExtentM?: number;
  growthStrength?: number;
  fastScrub?: boolean;
  jitterGrid?: Vector2;
}

export interface CustomCloudCompileTarget {
  label: string;
  scene: Scene;
  camera: OrthographicCamera;
  material: RawShaderMaterial;
}

export interface CustomCloudPass {
  /** `AerialPerspectiveEffect.overlay.map` 에 연결할 premultiplied HDR RGBA 텍스처. */
  readonly texture: Texture;
  /** MRT 1번 출력: (frontDistKm, transmittance, opticalDepthProxy, hitValid). */
  readonly depthTexture: Texture;
  readonly active: boolean;
  setActive(active: boolean): void;
  getCompileTargets(): CustomCloudCompileTarget[];
  render(renderer: WebGLRenderer, input: CustomCloudRenderInput): Texture;
  setSize(width: number, height: number, resolutionScale?: number): void;
  resetHistory(): void;
  dispose(): void;
}

function makeFallback2D(r = 0, g = 0, b = 0, a = 0): DataTexture {
  const t = new DataTexture(new Uint8Array([r, g, b, a]), 1, 1, RGBAFormat, UnsignedByteType);
  t.minFilter = NearestFilter;
  t.magFilter = NearestFilter;
  t.wrapS = ClampToEdgeWrapping;
  t.wrapT = ClampToEdgeWrapping;
  t.colorSpace = NoColorSpace;
  t.needsUpdate = true;
  return t;
}

function makeFallback3D(): Data3DTexture {
  const t = new Data3DTexture(new Uint16Array([0]), 1, 1, 1);
  t.format = RedFormat;
  t.type = HalfFloatType;
  t.minFilter = NearestFilter;
  t.magFilter = NearestFilter;
  t.wrapS = ClampToEdgeWrapping;
  t.wrapT = ClampToEdgeWrapping;
  t.wrapR = ClampToEdgeWrapping;
  t.needsUpdate = true;
  return t;
}

function makeCloudRT(w: number, h: number): WebGLRenderTarget {
  const rt = new WebGLRenderTarget(Math.max(1, w), Math.max(1, h), {
    count: 2,
    format: RGBAFormat,
    type: HalfFloatType,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    depthBuffer: false,
    stencilBuffer: false,
  });
  for (const tex of rt.textures) {
    tex.generateMipmaps = false;
    tex.colorSpace = NoColorSpace;
  }
  return rt;
}

export function createCustomCloudPass(
  width: number,
  height: number,
  initialScale = 0.5,
  initialActive = true,
): CustomCloudPass {
  let active = initialActive;
  let fullW = Math.max(1, Math.round(width * initialScale));
  let fullH = Math.max(1, Math.round(height * initialScale));
  let allocFullW = active ? fullW : 1;
  let allocFullH = active ? fullH : 1;
  let curW = active ? Math.max(1, Math.ceil(fullW / 2)) : 1;
  let curH = active ? Math.max(1, Math.ceil(fullH / 2)) : 1;
  let allocCurW = curW;
  let allocCurH = curH;
  let resScale = initialScale;
  let lastUpscale = true;
  const farOrderIdx = [0, 1, 2, 3];

  let currentRT = makeCloudRT(allocCurW, allocCurH);
  let historyRTs: [WebGLRenderTarget, WebGLRenderTarget] = [
    makeCloudRT(allocFullW, allocFullH),
    makeCloudRT(allocFullW, allocFullH),
  ];
  let histIdx = 0;
  let hasHistory = false;
  let frameCount = 0;
  const prevViewProj = new Matrix4();

  const fallbackZero = makeFallback2D(0, 0, 0, 0);
  const fallbackOne = makeFallback2D(255, 255, 255, 255);
  const fallbackWave3D = makeFallback3D();

  const quadGeo = new PlaneGeometry(2, 2);
  const orthoCam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const marchMat = new RawShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: CLOUD_RAYMARCH_FRAG,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      tWeather: { value: fallbackZero },
      tMacro: { value: fallbackOne },
      tMacroLut: { value: fallbackZero },
      tShape: { value: null },
      tTerrainDist: { value: fallbackZero },
      tFarSun: { value: fallbackOne },
      tTransmittance: { value: fallbackOne },
      tIrradiance: { value: fallbackZero },
      tNoiseTile: { value: fallbackOne },
      tWave: { value: fallbackWave3D },
      tGrowth: { value: fallbackZero },
      tCity: { value: fallbackZero },
      tScattering: { value: fallbackWave3D },
      tSingleMieScattering: { value: fallbackWave3D },
      uHasScatteringLut: { value: 0 },
      uGrowthOn: { value: 0 },
      uGrowthExtentM: { value: 24000 },
      uGrowthStrength: { value: 0.55 },
      uInvProj: { value: new Matrix4() },
      uCamToEcef: { value: new Matrix4() },
      uCamPosEcef: { value: new Vector3() },
      uSunDir: { value: new Vector3(0, 1, 0) },
      uMoonDir: { value: new Vector3(0, -1, 0) },
      uMoonIrrRatio: { value: 0 },
      uEarthRadiusM: { value: 6360000 },
      uAtmosTopM: { value: 6420000 },
      uFullSize: { value: new Vector2(fullW, fullH) },
      uActiveCell: { value: new Vector2(0, 0) },
      uUpscaleOn: { value: 1 },
      uFrameIdx: { value: 0 },
      uJitterGrid: { value: new Vector2(480, 480) },
      uMaxRayM: { value: 100000 },
      uMinStepM: { value: 50 },
      uPixelAngle: { value: 0.0015 },
      uMaxSteps: { value: 96 },
      uSunSteps: { value: 4 },
      uOriginM: { value: new Vector3() },
      uEast: { value: new Vector3(1, 0, 0) },
      uNorth: { value: new Vector3(0, 1, 0) },
      uTileM: { value: 24000 },
      uMacroExtentM: { value: 768000 },
      uMacroOn: { value: 0 },
      uMacroMix: { value: 0 },
      uMacroTexInfo: { value: new Vector2(0, 0.004) },
      uMacroDriftU: { value: new Vector4() },
      uMacroDriftV: { value: new Vector4() },
      uTerrainOn: { value: 0 },
      uFarSunOn: { value: 0 },
      uFarSunWeight: { value: 0 },
      uFarSunHalfM: { value: 150000 },
      uFarHorizonOn: { value: 1 },
      uFarOrder: { value: new Vector4(0, 1, 2, 3) },
      uMinHeightsM: { value: new Vector4() },
      uMaxHeightsM: { value: new Vector4() },
      uDensityScales: { value: new Vector4() },
      uProfExpTerms: { value: new Vector4(0, 0, 0, 0) },
      uProfExponents: { value: new Vector4(0, 0, 0, 0) },
      uProfLinearTerms: { value: new Vector4(0.75, 0.75, 0.75, 0.75) },
      uProfConstTerms: { value: new Vector4(0.25, 0.25, 0.25, 0.25) },
      uExtUnit: { value: 0.04 },
      uShapeRepeat: { value: new Vector3(3e-4, 3e-4, 3e-4) },
      uShapeOffset: { value: new Vector3() },
      uDensPow: { value: new Vector4(0.7, 0.7, 0.7, 0.7) },
      uThin: { value: new Vector4() },
      uTauVar: { value: new Vector4() },
      uIceFrac: { value: new Vector4() },
      uDriftU: { value: new Vector4() },
      uDriftV: { value: new Vector4() },
      uDriftKmU: { value: new Vector4() },
      uDriftKmV: { value: new Vector4() },
      uMacroBandIdx: { value: new Vector4(-1, -1, -1, -1) },
      uLife: { value: new Vector4() },
      uLifeW: { value: 0 },
      uSheetOn: { value: 1 },
      uLsAmt: { value: 0.45 },
      uGenusOn: { value: new Vector4() },
      uGenusMode: { value: new Vector4() },
      uGenusBase: { value: new Vector4(0.15, 0.15, 0.15, 0.15) },
      uGenusTop: { value: new Vector4(1, 1, 1, 1) },
      uGenusEdge: { value: new Vector4(4, 4, 4, 4) },
      uGenusAO: { value: new Vector4(1, 1, 1, 1) },
      uGenusFloor: { value: new Vector4() },
      uBeamTrans: { value: new Vector4(1, 1, 1, 1) },
      uErode: { value: new Vector4(0.45, 0.45, 0.45, 0.45) },
      uCarve: { value: new Vector4() },
      uWisp: { value: new Vector4() },
      uGrain: { value: new Vector4(1, 1, 1, 1) },
      uGrainDir: { value: new Vector4() },
      uCellAmp: { value: new Vector4() },
      uCellLamKm: { value: new Vector4(1, 1, 1, 1) },
      uCellDir: { value: new Vector4() },
      uTurbulence: { value: new Vector4(0.45, 0.45, 0.45, 0.45) },
      uBillowOn: { value: 0 },
      uBillowLanes: { value: new Vector4() },
      uBillowP: { value: new Vector4(400, 0.3, 0, 1) },
      uBillowDir: { value: makeBillowDirections(1) },
      uWaveOn: { value: 0 },
      uWaveBox: { value: new Vector4(15000, 0, 1000, 0) },
      uWaveP: { value: new Vector4(0, 0, 3, 0) },
      uWaveDriftM: { value: new Vector2() },
      uSolarIrradiance: { value: new Vector3(1.474, 1.8504, 1.91198) },
      uSunRadToLum: { value: new Vector3(1.2974946, 0.9238893, 0.8779369) },
      uSkyRadToLum: { value: new Vector3(1.5184762, 0.9417393, 0.8625578) },
      uCityUp: { value: new Vector3() },
      uNightCloudAmb: { value: new Vector3() },
      uCityTexOn: { value: 0 },
      uCityExtentM: { value: 120000 },
      uCityShiftM: { value: new Vector2() },
      uCityFallback: { value: 0 },
      uHazeP: { value: new Vector2(0, 1) },
      uCloudAirShade: { value: 0 },
      uCloudSkyT: { value: 1 },
      uDiff3D: { value: 0 },
      uSkyLightScale: { value: 1 },
      uGroundBounceScale: { value: 1 },
      uLightningPos: { value: new Vector4(0, 0, 0, 1200) },
      uLightningColor: { value: new Vector4(0.82, 0.90, 1.0, 0) },
      uGodRayIntensity: { value: 0 },
      uRainShaftIntensity: { value: 0 },
      uRainBaseM: { value: 1200 },
      uOrographicP: { value: new Vector4(0, 450, 0, 320) },
      uAnvilLanes: { value: new Vector4() },
      uConvectionPhase: { value: 0.5 },
    },
  });

  const resolveMat = new RawShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: CLOUD_RESOLVE_FRAG,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      tCurrent: { value: currentRT.textures[0] },
      tHistory: { value: historyRTs[0].textures[0] },
      tCurrentDepth: { value: currentRT.textures[1] },
      tHistoryDepth: { value: historyRTs[0].textures[1] },
      uInvProj: { value: new Matrix4() },
      uCamToEcef: { value: new Matrix4() },
      uPrevViewProj: { value: new Matrix4() },
      uCamPosEcef: { value: new Vector3() },
      uEarthRadiusM: { value: 6360000 },
      uReprojAltM: { value: 3000 },
      uFullSize: { value: new Vector2(fullW, fullH) },
      uCurSize: { value: new Vector2(curW, curH) },
      uCurrentScale: { value: new Vector2(1, 1) },
      uActiveCell: { value: new Vector2(0, 0) },
      uUpscaleOn: { value: 1 },
      uHasHistory: { value: 0 },
      uTemporalAlpha: { value: 0.25 },
      uCamMotion: { value: 0 },
      uFastScrub: { value: 0 },
    },
  });

  const marchScene = new Scene();
  marchScene.add(new Mesh(quadGeo, marchMat));
  const resolveScene = new Scene();
  resolveScene.add(new Mesh(quadGeo, resolveMat));

  // 고수위(high-water-mark) 버퍼 유지: 업스케일 전환이나 해상도 축소 시 GPU FBO 재할당(0회) 없이 뷰포트 스케일만 갱신
  const syncCurrentSize = (upscale: boolean) => {
    lastUpscale = upscale;
    if (!active) return;
    const nextW = upscale ? Math.max(1, Math.ceil(fullW / 2)) : fullW;
    const nextH = upscale ? Math.max(1, Math.ceil(fullH / 2)) : fullH;
    curW = nextW;
    curH = nextH;
    if (nextW > allocCurW || nextH > allocCurH) {
      allocCurW = Math.max(allocCurW, nextW);
      allocCurH = Math.max(allocCurH, nextH);
      currentRT.setSize(allocCurW, allocCurH);
    }
  };

  const applyActiveStorage = (nextActive: boolean) => {
    active = nextActive;
    if (!active) {
      if (allocFullW !== 1 || allocFullH !== 1) {
        allocFullW = 1;
        allocFullH = 1;
        historyRTs[0].setSize(1, 1);
        historyRTs[1].setSize(1, 1);
      }
      if (allocCurW !== 1 || allocCurH !== 1) {
        allocCurW = 1;
        allocCurH = 1;
        curW = 1;
        curH = 1;
        currentRT.setSize(1, 1);
      }
      hasHistory = false;
      return;
    }
    if (allocFullW !== fullW || allocFullH !== fullH) {
      allocFullW = fullW;
      allocFullH = fullH;
      historyRTs[0].setSize(fullW, fullH);
      historyRTs[1].setSize(fullW, fullH);
    }
    syncCurrentSize(lastUpscale);
    hasHistory = false;
  };

  return {
    get texture(): Texture {
      return historyRTs[histIdx].textures[0];
    },

    get depthTexture(): Texture {
      return historyRTs[histIdx].textures[1];
    },

    get active(): boolean {
      return active;
    },

    setActive(nextActive: boolean) {
      if (active === nextActive) return;
      applyActiveStorage(nextActive);
    },

    getCompileTargets(): CustomCloudCompileTarget[] {
      return [
        { label: 'vol:customCloudMarch', scene: marchScene, camera: orthoCam, material: marchMat },
        { label: 'vol:customCloudResolve', scene: resolveScene, camera: orthoCam, material: resolveMat },
      ];
    },

    setSize(w: number, h: number, scale?: number) {
      if (scale != null && Number.isFinite(scale)) resScale = Math.max(0.2, Math.min(1, scale));
      const nw = Math.max(1, Math.round(w * resScale));
      const nh = Math.max(1, Math.round(h * resScale));
      if (nw === fullW && nh === fullH) return;
      fullW = nw;
      fullH = nh;
      if (!active) {
        hasHistory = false;
        return;
      }
      allocFullW = fullW;
      allocFullH = fullH;
      historyRTs[0].setSize(fullW, fullH);
      historyRTs[1].setSize(fullW, fullH);
      syncCurrentSize(lastUpscale);
      hasHistory = false;
    },

    resetHistory() {
      hasHistory = false;
    },

    render(renderer: WebGLRenderer, input: CustomCloudRenderInput): Texture {
      if (!input.shapeTex) return historyRTs[histIdx].textures[0];
      if (!active) applyActiveStorage(true);
      syncCurrentSize(input.temporalUpscale);

      const cell = BAYER_2X2[frameCount & 3];
      const u = marchMat.uniforms;
      u.tWeather.value = input.weatherTex ?? fallbackZero;
      u.tMacro.value = input.macroTex ?? fallbackOne;
      u.tMacroLut.value = input.macroLutTex ?? fallbackZero;
      u.tShape.value = input.shapeTex;
      u.tTerrainDist.value = input.terrainDistTex ?? fallbackZero;
      u.tFarSun.value = input.farSunTex ?? fallbackOne;
      u.tTransmittance.value = input.transmittanceTex ?? fallbackOne;
      u.tIrradiance.value = input.irradianceTex ?? fallbackZero;
      u.tNoiseTile.value = input.noiseTileTex ?? fallbackOne;
      u.tWave.value = input.waveTex ?? fallbackWave3D;
      u.tGrowth.value = input.growthTex ?? fallbackZero;
      u.tCity.value = input.cityTex ?? fallbackZero;
      u.tScattering.value = input.scatteringTex ?? fallbackWave3D;
      u.tSingleMieScattering.value = input.singleMieScatteringTex ?? fallbackWave3D;
      u.uHasScatteringLut.value = input.scatteringTex && input.singleMieScatteringTex ? 1 : 0;
      u.uGrowthOn.value = input.growthOn && input.growthTex ? 1 : 0;
      u.uGrowthExtentM.value = input.growthExtentM ?? 24000;
      u.uGrowthStrength.value = input.growthStrength ?? 0.55;
      (u.uInvProj.value as Matrix4).copy(input.invProj);
      (u.uCamToEcef.value as Matrix4).copy(input.camToEcef);
      (u.uCamPosEcef.value as Vector3).copy(input.camPosEcef);
      (u.uSunDir.value as Vector3).copy(input.sunDir);
      if (input.moonDir) (u.uMoonDir.value as Vector3).copy(input.moonDir);
      u.uMoonIrrRatio.value = input.moonIrrRatio ?? 0;
      u.uEarthRadiusM.value = input.earthRadiusM;
      u.uAtmosTopM.value = input.atmosTopM;
      (u.uFullSize.value as Vector2).set(fullW, fullH);
      (u.uActiveCell.value as Vector2).set(cell[0], cell[1]);
      u.uUpscaleOn.value = input.temporalUpscale ? 1 : 0;
      u.uFrameIdx.value = frameCount;
      if (input.jitterGrid) (u.uJitterGrid.value as Vector2).copy(input.jitterGrid); else (u.uJitterGrid.value as Vector2).set(480, 480);
      u.uMaxRayM.value = input.maxRayM;
      u.uMinStepM.value = input.minStepM;
      u.uPixelAngle.value = input.pixelAngleRad ?? 0.0015;
      u.uMaxSteps.value = Math.max(16, Math.min(128, Math.round(input.maxSteps)));
      u.uSunSteps.value = Math.max(1, Math.min(4, Math.round(input.sunSteps)));
      (u.uOriginM.value as Vector3).copy(input.originM);
      (u.uEast.value as Vector3).copy(input.east);
      (u.uNorth.value as Vector3).copy(input.north);
      u.uTileM.value = input.tileM;
      u.uMacroExtentM.value = input.macroExtentM;
      u.uMacroOn.value = input.macroOn && input.macroTex && input.macroLutTex ? 1 : 0;
      u.uMacroMix.value = input.macroMix;
      const mImg = input.macroTex?.image as { width?: number; height?: number } | undefined;
      const mW = mImg?.width ?? 1;
      const mH = Math.max(1, mImg?.height ?? 1);
      (u.uMacroTexInfo.value as Vector2).set(mW > mH ? 1 : 0, 0.5 / mH);
      if (input.macroDriftU) (u.uMacroDriftU.value as Vector4).copy(input.macroDriftU);
      else (u.uMacroDriftU.value as Vector4).set(0, 0, 0, 0);
      if (input.macroDriftV) (u.uMacroDriftV.value as Vector4).copy(input.macroDriftV);
      else (u.uMacroDriftV.value as Vector4).set(0, 0, 0, 0);
      u.uTerrainOn.value = input.terrainDistTex ? 1 : 0;
      u.uFarSunOn.value = input.farSunTex ? 1 : 0;
      u.uFarSunWeight.value = input.farSunWeight;
      u.uFarSunHalfM.value = input.farSunHalfM;
      (u.uMinHeightsM.value as Vector4).copy(input.minHeightsM);
      (u.uMaxHeightsM.value as Vector4).copy(input.maxHeightsM);
      (u.uDensityScales.value as Vector4).copy(input.densityScales);
      if (input.profExpTerms) (u.uProfExpTerms.value as Vector4).copy(input.profExpTerms);
      else (u.uProfExpTerms.value as Vector4).set(0, 0, 0, 0);
      if (input.profExponents) (u.uProfExponents.value as Vector4).copy(input.profExponents);
      else (u.uProfExponents.value as Vector4).set(0, 0, 0, 0);
      if (input.profLinearTerms) (u.uProfLinearTerms.value as Vector4).copy(input.profLinearTerms);
      else (u.uProfLinearTerms.value as Vector4).set(0.75, 0.75, 0.75, 0.75);
      if (input.profConstTerms) (u.uProfConstTerms.value as Vector4).copy(input.profConstTerms);
      else (u.uProfConstTerms.value as Vector4).set(0.25, 0.25, 0.25, 0.25);
      u.uExtUnit.value = input.extUnit ?? 0.04;
      if (input.shapeRepeat) (u.uShapeRepeat.value as Vector3).copy(input.shapeRepeat);
      else (u.uShapeRepeat.value as Vector3).set(3e-4, 3e-4, 3e-4);
      if (input.shapeOffset) (u.uShapeOffset.value as Vector3).copy(input.shapeOffset);
      else (u.uShapeOffset.value as Vector3).set(0, 0, 0);
      (u.uDensPow.value as Vector4).copy(input.densPow);
      if (input.thin) (u.uThin.value as Vector4).copy(input.thin);
      else (u.uThin.value as Vector4).set(0, 0, 0, 0);
      if (input.tauVar) (u.uTauVar.value as Vector4).copy(input.tauVar);
      else (u.uTauVar.value as Vector4).set(0, 0, 0, 0);
      (u.uIceFrac.value as Vector4).copy(input.iceFrac);
      (u.uDriftU.value as Vector4).copy(input.driftU);
      (u.uDriftV.value as Vector4).copy(input.driftV);
      if (input.driftKmU) (u.uDriftKmU.value as Vector4).copy(input.driftKmU);
      else (u.uDriftKmU.value as Vector4).set(0, 0, 0, 0);
      if (input.driftKmV) (u.uDriftKmV.value as Vector4).copy(input.driftKmV);
      else (u.uDriftKmV.value as Vector4).set(0, 0, 0, 0);
      (u.uMacroBandIdx.value as Vector4).copy(input.macroBandIdx);
      if (input.life) (u.uLife.value as Vector4).copy(input.life);
      else (u.uLife.value as Vector4).set(0, 0, 0, 0);
      u.uLifeW.value = input.lifeW ?? 0;
      u.uSheetOn.value = input.sheetOn === false ? 0 : 1;
      u.uLsAmt.value = input.lsAmt ?? 0.45;
      if (input.genusOn) (u.uGenusOn.value as Vector4).copy(input.genusOn);
      else (u.uGenusOn.value as Vector4).set(0, 0, 0, 0);
      if (input.genusMode) (u.uGenusMode.value as Vector4).copy(input.genusMode);
      else (u.uGenusMode.value as Vector4).set(0, 0, 0, 0);
      if (input.genusBase) (u.uGenusBase.value as Vector4).copy(input.genusBase);
      else (u.uGenusBase.value as Vector4).set(0.15, 0.15, 0.15, 0.15);
      if (input.genusTop) (u.uGenusTop.value as Vector4).copy(input.genusTop);
      else (u.uGenusTop.value as Vector4).set(1, 1, 1, 1);
      if (input.genusEdge) (u.uGenusEdge.value as Vector4).copy(input.genusEdge);
      else (u.uGenusEdge.value as Vector4).set(4, 4, 4, 4);
      if (input.genusAO) (u.uGenusAO.value as Vector4).copy(input.genusAO);
      else (u.uGenusAO.value as Vector4).set(1, 1, 1, 1);
      if (input.genusFloor) (u.uGenusFloor.value as Vector4).copy(input.genusFloor);
      else (u.uGenusFloor.value as Vector4).set(0, 0, 0, 0);
      if (input.beamTrans) (u.uBeamTrans.value as Vector4).copy(input.beamTrans);
      else (u.uBeamTrans.value as Vector4).set(1, 1, 1, 1);
      if (input.erode) (u.uErode.value as Vector4).copy(input.erode);
      else (u.uErode.value as Vector4).set(0.45, 0.45, 0.45, 0.45);
      if (input.carve) (u.uCarve.value as Vector4).copy(input.carve);
      else (u.uCarve.value as Vector4).set(0, 0, 0, 0);
      if (input.wisp) (u.uWisp.value as Vector4).copy(input.wisp);
      else (u.uWisp.value as Vector4).set(0, 0, 0, 0);
      if (input.grain) (u.uGrain.value as Vector4).copy(input.grain);
      else (u.uGrain.value as Vector4).set(1, 1, 1, 1);
      if (input.grainDir) (u.uGrainDir.value as Vector4).copy(input.grainDir);
      else (u.uGrainDir.value as Vector4).set(0, 0, 0, 0);
      if (input.cellAmp) (u.uCellAmp.value as Vector4).copy(input.cellAmp);
      else (u.uCellAmp.value as Vector4).set(0, 0, 0, 0);
      if (input.cellLamKm) (u.uCellLamKm.value as Vector4).copy(input.cellLamKm);
      else (u.uCellLamKm.value as Vector4).set(1, 1, 1, 1);
      if (input.cellDir) (u.uCellDir.value as Vector4).copy(input.cellDir);
      else (u.uCellDir.value as Vector4).set(0, 0, 0, 0);
      if (input.turbulence) (u.uTurbulence.value as Vector4).copy(input.turbulence);
      else (u.uTurbulence.value as Vector4).set(0.45, 0.45, 0.45, 0.45);
      u.uBillowOn.value = input.billowOn ? 1 : 0;
      if (input.billowLanes) (u.uBillowLanes.value as Vector4).copy(input.billowLanes);
      else (u.uBillowLanes.value as Vector4).set(0, 0, 0, 0);
      if (input.billowP) (u.uBillowP.value as Vector4).copy(input.billowP);
      else (u.uBillowP.value as Vector4).set(400, 0.3, 0, 1);
      u.uWaveOn.value = input.waveOn && input.waveTex ? 1 : 0;
      if (input.waveBox) (u.uWaveBox.value as Vector4).copy(input.waveBox);
      else (u.uWaveBox.value as Vector4).set(15000, 0, 1000, 0);
      if (input.waveP) (u.uWaveP.value as Vector4).copy(input.waveP);
      else (u.uWaveP.value as Vector4).set(0, 0, 3, 0);
      if (input.waveDriftM) (u.uWaveDriftM.value as Vector2).copy(input.waveDriftM);
      else (u.uWaveDriftM.value as Vector2).set(0, 0);
      (u.uSolarIrradiance.value as Vector3).copy(input.solarIrradiance);
      if (input.sunRadToLum) (u.uSunRadToLum.value as Vector3).copy(input.sunRadToLum);
      if (input.skyRadToLum) (u.uSkyRadToLum.value as Vector3).copy(input.skyRadToLum);
      (u.uCityUp.value as Vector3).copy(input.cityUp);
      if (input.nightCloudAmb) (u.uNightCloudAmb.value as Vector3).copy(input.nightCloudAmb);
      else (u.uNightCloudAmb.value as Vector3).set(0, 0, 0);
      u.uCityTexOn.value = input.cityTexOn && input.cityTex ? 1 : 0;
      u.uCityExtentM.value = input.cityExtentM ?? 120000;
      if (input.cityShiftM) (u.uCityShiftM.value as Vector2).copy(input.cityShiftM);
      else (u.uCityShiftM.value as Vector2).set(0, 0);
      u.uCityFallback.value = input.cityFallback ?? 0;
      (u.uHazeP.value as Vector2).copy(input.hazeP);
      u.uCloudAirShade.value = input.cloudAirShade;
      u.uCloudSkyT.value = input.cloudSkyT;
      u.uDiff3D.value = input.diff3D ?? 0;
      u.uSkyLightScale.value = input.skyLightScale ?? 1;
      u.uGroundBounceScale.value = input.groundBounceScale ?? 1;
      if (input.lightningPos) (u.uLightningPos.value as Vector4).copy(input.lightningPos);
      else (u.uLightningPos.value as Vector4).set(0, 0, 0, 1200);
      if (input.lightningColor) (u.uLightningColor.value as Vector4).copy(input.lightningColor);
      else (u.uLightningColor.value as Vector4).set(0.82, 0.90, 1.0, 0);
      u.uGodRayIntensity.value = input.godRayIntensity ?? 0;
      u.uRainShaftIntensity.value = input.rainShaftIntensity ?? 0;
      u.uRainBaseM.value = input.rainBaseM ?? 1200;
      if (input.orographicP) (u.uOrographicP.value as Vector4).copy(input.orographicP);
      else (u.uOrographicP.value as Vector4).set(0, 450, 0, 320);
      if (input.anvilLanes) (u.uAnvilLanes.value as Vector4).copy(input.anvilLanes);
      else (u.uAnvilLanes.value as Vector4).set(0, 0, 0, 0);
      u.uConvectionPhase.value = input.convectionPhase ?? 0.5;

      // 원거리 지평선 2D 적층용 높은 층→낮은 층(원→근) 인덱스 정렬 (Zero-GC)
      farOrderIdx[0] = 0; farOrderIdx[1] = 1; farOrderIdx[2] = 2; farOrderIdx[3] = 3;
      for (let a = 0; a < 3; a++) {
        for (let b = a + 1; b < 4; b++) {
          const ia = farOrderIdx[a], ib = farOrderIdx[b];
          if (input.minHeightsM.getComponent(ib) > input.minHeightsM.getComponent(ia)) {
            farOrderIdx[a] = ib;
            farOrderIdx[b] = ia;
          }
        }
      }
      (u.uFarOrder.value as Vector4).set(farOrderIdx[0], farOrderIdx[1], farOrderIdx[2], farOrderIdx[3]);
      u.uFarHorizonOn.value = input.weatherTex ? 1 : 0;

      // 대표 재투영 고도 계산 (활성 층의 평균 밑면 + 두께의 30%)
      let reprojSum = 0;
      let reprojW = 0;
      for (let i = 0; i < 4; i++) {
        const ds = input.densityScales.getComponent(i);
        if (ds > 1e-6) {
          const lo = input.minHeightsM.getComponent(i);
          const hi = input.maxHeightsM.getComponent(i);
          reprojSum += (lo + 0.3 * Math.max(0, hi - lo)) * ds;
          reprojW += ds;
        }
      }
      const reprojAltM = reprojW > 0 ? reprojSum / reprojW : 3000;

      const prevTarget = renderer.getRenderTarget();
      const prevAutoClear = renderer.autoClear;
      renderer.autoClear = false;
      try {
        // Pass 1: Raymarch (고수위 할당 버퍼의 활성 영역 뷰포트에만 렌더)
        currentRT.viewport.set(0, 0, curW, curH);
        renderer.setRenderTarget(currentRT);
        renderer.render(marchScene, orthoCam);

        // Pass 2: Temporal Resolve & Reprojection TAA (MRT Color + Front-Depth)
        const readHist = historyRTs[histIdx];
        const writeHist = historyRTs[1 - histIdx];
        const ru = resolveMat.uniforms;
        ru.tCurrent.value = currentRT.textures[0];
        ru.tHistory.value = readHist.textures[0];
        ru.tCurrentDepth.value = currentRT.textures[1];
        ru.tHistoryDepth.value = readHist.textures[1];
        (ru.uInvProj.value as Matrix4).copy(input.invProj);
        (ru.uCamToEcef.value as Matrix4).copy(input.camToEcef);
        (ru.uPrevViewProj.value as Matrix4).copy(hasHistory ? prevViewProj : input.viewProjEcef);
        (ru.uCamPosEcef.value as Vector3).copy(input.camPosEcef);
        ru.uEarthRadiusM.value = input.earthRadiusM;
        ru.uReprojAltM.value = reprojAltM;
        (ru.uFullSize.value as Vector2).set(fullW, fullH);
        (ru.uCurSize.value as Vector2).set(curW, curH);
        (ru.uCurrentScale.value as Vector2).set(curW / Math.max(1, allocCurW), curH / Math.max(1, allocCurH));
        (ru.uActiveCell.value as Vector2).set(cell[0], cell[1]);
        ru.uUpscaleOn.value = input.temporalUpscale ? 1 : 0;
        ru.uHasHistory.value = hasHistory ? 1 : 0;
        ru.uTemporalAlpha.value = input.temporalAlpha;
        ru.uCamMotion.value = input.camMotion;
        ru.uFastScrub.value = input.fastScrub ? 1 : 0;

        renderer.setRenderTarget(writeHist);
        renderer.render(resolveScene, orthoCam);
        histIdx = 1 - histIdx;
        hasHistory = true;
        prevViewProj.copy(input.viewProjEcef);
        frameCount++;
      } finally {
        renderer.setRenderTarget(prevTarget);
        renderer.autoClear = prevAutoClear;
      }

      return historyRTs[histIdx].textures[0];
    },

    dispose() {
      currentRT.dispose();
      historyRTs[0].dispose();
      historyRTs[1].dispose();
      marchMat.dispose();
      resolveMat.dispose();
      quadGeo.dispose();
      fallbackZero.dispose();
      fallbackOne.dispose();
      fallbackWave3D.dispose();
    },
  };
}
