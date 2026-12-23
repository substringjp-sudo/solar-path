/** customCloudPass 레이마치 GLSL 조각 1/4 — 이어 붙이면 원래 CLOUD_RAYMARCH_FRAG(customCloudPassGlsl.ts 가 조립). 조각 경계는 줄 단위라 문자열은 그대로. */
import { brunetonLutGlsl, CLOUD_PASS_LUT_NAMES } from '../atmosphere/brunetonLutGlsl';
import { BILLOW_PER, BILLOW_OCT, BILLOW_DIR_COUNT } from './customCloudBillow';
export const RAYMARCH_PART_1 = /* glsl */ `
precision highp float;
precision mediump int;
precision mediump sampler3D;

in vec2 vUv;
layout(location = 0) out vec4 fragColor;
layout(location = 1) out vec4 fragDepth;

// ── 15개 고정 샘플러 (14개 + 해 쪽 굽기 tSunBake 1개, 모바일 16유닛 한도 대비 1유닛 여유, 하늘과 동일한 Bruneton 4D 산란 LUT 공유) ──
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

// ── 해 쪽 먼 광학두께 미리 굽기 (customCloudSunBake.ts) ──
uniform vec4 uSunBake;            // (켬, 가로 반폭 m, 칸 한 변 텍셀 N, 가로 칸 수)
uniform vec4 uSunBakeV;           // (높이 조각 S, 표본마다 정확히 걷는 가까운 걸음 K, 걸음 배치 n, 0)
#ifndef SUN_BAKE_PASS
uniform sampler2D tSunBake;       // 15. RGBA = 레인 0..3 의 해 쪽 먼 광학두께 (√ 간격 접평면 × 높이 조각 아틀라스)
#endif

// ── 먼 표본의 구름 분포 미리 굽기 (customCloudDistBake.ts, 시험판 — 기본 끔) ──
#ifdef DIST_BAKE
uniform vec4 uDistBake;           // (켬, 읽기 시작 m, 끝 m = R1, 격자 시작 R0 m)
uniform vec4 uDistBakeV;          // (1 / ln(R1/R0), 반지름 텍셀 Nr, 0, 0)
uniform sampler2D tDistBake;      // 16. 방위각 × 로그 거리 격자 3장(세로로 쌓음): 높이 0.2 · 0.8 의 운량, 시트 차이
mediump vec4 distBakeTile(vec2 st, float tile) { return textureLod(tDistBake, vec2(st.x, (tile + st.y) / 3.0), 0.0); }
#endif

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
uniform vec4 uProfExpTerms;       // Legacy densityProfile.expTerms
uniform vec4 uProfExponents;      // Legacy densityProfile.exponents
uniform vec4 uProfLinearTerms;    // Legacy densityProfile.linearTerms
uniform vec4 uProfConstTerms;     // Legacy densityProfile.constantTerms
uniform float uExtUnit;           // scatteringCoefficient + absorptionCoefficient
uniform vec3 uShapeRepeat;        // Legacy shapeRepeat (기본 3e-4)
uniform vec3 uShapeOffset;        // Legacy shapeOffset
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
uniform vec4 uCycle;              // 레인별 덩어리 생애 시계(주기 수, 30일 감쌈) — setGenusLife
uniform vec4 uCycleAmp;           // 레인별 생애 진폭(0=끔): 대류운 크게, 판 구름 작게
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

// FXC(D3D11) warning X3577 회피용 유한성 가드 (isnan/isinf 대신 범위 비교)
bool volBadF(float x) { return !(x >= -1e20 && x <= 1e20); }
bool volBadV3(vec3 v) { return !(v.x >= -1e20 && v.x <= 1e20 && v.y >= -1e20 && v.y <= 1e20 && v.z >= -1e20 && v.z <= 1e20); }
bool volBadV4(vec4 v) { return !(v.x >= -1e20 && v.x <= 1e20 && v.y >= -1e20 && v.y <= 1e20 && v.z >= -1e20 && v.z <= 1e20 && v.w >= -1e20 && v.w <= 1e20); }

// 지형 거리 디코딩 (SceneComposer TERRAIN_DIST_GLSL 호환: 16비트 log2, 1m ~ 1048km)
float decodeTerrainDistM(vec4 enc) {
  float t = (floor(enc.r * 255.0 + 0.5) * 256.0 + floor(enc.g * 255.0 + 0.5)) / 65535.0;
  return t > 0.99995 ? 1e12 : exp2(t * 20.0);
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

// Legacy getLayerDensity(hf) 정확 일치
mediump vec4 getLayerDensity(mediump vec4 hf) {
  return uProfExpTerms * exp(uProfExponents * hf) + uProfLinearTerms * hf + uProfConstTerms;
}

// 매크로 A|B 쌍(2N×N) 또는 단일 GPU PDE(N×N) 텍스처 샘플 (textureSize 제거로 컴파일 IR 축소)
mediump vec4 sampleMacroPair(vec2 muv, float m) {
  vec2 c = clamp(muv, vec2(uMacroTexInfo.y), vec2(1.0 - uMacroTexInfo.y));
  if (uMacroTexInfo.x < 0.5) return textureLod(tMacro, c, 0.0);
  return mix(textureLod(tMacro, vec2(c.x * 0.5, c.y), 0.0), textureLod(tMacro, vec2(c.x * 0.5 + 0.5, c.y), 0.0), m);
}

// 성장 PDE 는 액체 응결 · 상승기류 대류 성장(qc, w) 모형 — 얼음 결정 층(권운 · 권층운)은 느린 승화 성장과 낙하 줄로 모양이 잡히므로
// 얼음 비율만큼 섞는 몫을 뺀다(뭉침 clumpW 와 같은 얼음 곡선). 2026-12-19 서울 12:37 권운이 솜털 덩어리로 보이던 원인.
mediump vec4 growthIceW() { return vec4(1.0) - smoothstep(vec4(0.45), vec4(0.85), uIceFrac); }

// 4층 근거리 구름 성장 PDE 2x2 아틀라스 샘플 (R=qv, G=qc, B=w, A=m)
mediump vec4 sampleGrowthLane(vec2 planeM, int lane) {
  float col = (lane == 1 || lane == 3) ? 1.0 : 0.0;
  float row = (lane >= 2) ? 1.0 : 0.0;
  vec2 localUv = fract(planeM / max(uGrowthExtentM, 1000.0) + 0.5);
  vec2 atlasUv = vec2(col, row) * 0.5 + (vec2(0.5 / 128.0) + localUv * (127.0 / 128.0)) * 0.5;
  return textureLod(tGrowth, atlasUv, 0.0);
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

// 덩어리 생애(2026-12-17): 하루 무늬 씨앗 하나 + 바람 이동만이면 같은 덩어리가 몇 시간 그대로 떠다님(적운 수명 10~30분).
// 세포 파장 λ(층 두께 × 2.75) 격자점마다 난수 위상 · 속도(0.7~1.3배)로 생애 곡선 sin 을 돌리고 매끈하게 보간 → 덩어리마다 다른 때에
// 생기고 자라고 흩어짐. 속도가 점마다 달라 전체 무늬가 주기적으로 되풀이되지 않음. 반환 −1..1(평균 0, 운량 문턱 둘레 대칭 이동).
uint cycleHash(uint x) { x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u; return x; }
mediump float cycleCorner(vec2 c, float clock) {
  uvec2 ic = uvec2(mod(c, 4096.0));
  uint h = cycleHash(ic.x * 1973u + ic.y * 9277u + 26699u);
  float ph = float(h & 0xffffu) / 65536.0;
  float rate = 0.7 + 0.6 * float(h >> 16u) / 65536.0;
  return sin(6.2831853 * fract(clock * rate + ph));
}
mediump float cycleField(vec2 pKm, float lamKm, float clock) {
  vec2 q = mat2(0.8660254, 0.5, -0.5, 0.8660254) * pKm / max(lamKm, 0.3) + vec2(0.37, 0.71);
  vec2 i = floor(q), f = fract(q);
  vec2 w = f * f * (3.0 - 2.0 * f);
  mediump float a = cycleCorner(i, clock), b = cycleCorner(i + vec2(1.0, 0.0), clock);
  mediump float c = cycleCorner(i + vec2(0.0, 1.0), clock), d = cycleCorner(i + vec2(1.0, 1.0), clock);
  return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}


${brunetonLutGlsl(CLOUD_PASS_LUT_NAMES)}void computeBrunetonAerial(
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
  mediump float nearUmbra = 1.0 - smoothstep(3.5, 16.0, distKm);
  mediump float cloudSunConeOcc = smoothstep(0.88, 0.995, cosTheta) * smoothstep(0.18, 0.85, alpha);
  mediump float localSunOcc = cloudSunConeOcc * mix(0.45, 1.0, nearUmbra);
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
    mediump vec3 lutInscatter = (inR * phaseR + inM * phaseM * (1.0 - 0.65 * cloudSunConeOcc)) * uSkyRadToLum;

    // 추가 에어로졸 연무 감쇠(uHazeP.x) 반영
    mediump float extraM = (uHazeP.x > 0.005) ? (0.003996 * uHazeP.x * 2.5 * distKm * exp(-hMidKm / 1.2)) : 0.0;
    outTrans = clamp(tSeg * exp(-extraM * 1.11), vec3(0.0), vec3(1.0));
    // 구름 하부 공기 그늘(airShade) 및 근거리 태양 직광 차폐(localSunOcc) 시 직사 산란 완화
    mediump float shadeScale = mix(1.0, uCloudSkyT, airShade) * (1.0 - 0.45 * localSunOcc * (1.0 - airShade));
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
                               * (airSunVis * (1.0 - airShade) * (1.0 - 0.45 * localSunOcc));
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
  // 해 원반이 이 점의 지평선(내림각 √(2h/Re)) 위에 남은 몫 — volSunHazeT 와 같음(옛 hPenumbra 는 해 0° 에서 끊겼음).
  float discVis = smoothstep(-0.00463, 0.00463, asin(clamp(sinA, -1.0, 1.0)) + sqrt(2.0 * h / 7320.0));
  if (discVis <= 0.0) return vec3(0.0);
  if (sinA < 0.0) {
    float hMin = h - 0.5 * 7320.0 * sinA * sinA;
    float hSafe = max(hMin, 0.02);
    m1 = max(0.0, 2.0 * exp(-hSafe / 1.5) * 87.7 - m1);
    m2 = max(0.0, 2.0 * exp(-hSafe / 3.2) * 60.6 - m2);
    return exp(-min(tau0 * (0.72 * m1 + 0.28 * m2), vec3(40.0))) * discVis;
  }
  return exp(-min(tau0 * (0.72 * m1 + 0.28 * m2), vec3(40.0))) * discVis;
}

// Interleaved Gradient Noise + 2D 고해상도 해시 혼합 + 황금비 시간 오프셋 (수평 줄무늬 주기성 제거)
float ignJitter(vec2 fragXY) {
  float f = mod(uFrameIdx, 64.0);
  vec2 p = fragXY + vec2(f * 5.588238, f * 3.719231);
  float ign = fract(52.9829189 * fract(0.06711056 * p.x + 0.00583715 * p.y));
  vec2 q = fract(p * vec2(0.1031, 0.1030));
  q += dot(q, q.yx + 33.33);
  float h = fract((q.x + q.y) * q.x);
  return fract(ign + h * 0.5);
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
    return clamp(textureLod(tCity, clamp(cUv, vec2(0.0), vec2(1.0)), 0.0).r, 0.0, 1.5) * edgeFade;
  }
  return uCityFallback * exp(-length(relM) / 25000.0);
}

// 2D 날씨 타일 UV 도메인 워프: 베이킹된 매끈한 타원 구멍 윤곽을 대류·전단 굽힘으로 찌그러뜨려 자연스러운 구름 틈으로 변형
vec2 warpWeatherUv(vec2 pKm, vec2 kKm, float distK, float invTileKm, float footM) {
  mediump float fade = 1.0 - smoothstep(180.0, 950.0, footM);
  if (fade <= 0.01) return vec2(0.0);
  vec2 pos = pKm + kKm;
  vec2 dr = vec2(distK * 0.011, -distK * 0.009);
  mediump vec4 n1 = textureLod(tNoiseTile, pos * 0.11 + dr * 0.5, 0.0);
  vec2 rPos = mat2(0.7986, 0.6018, -0.6018, 0.7986) * pos;
  mediump vec4 n2 = textureLod(tNoiseTile, rPos * 0.29 - dr, 0.0);
  return ((n1.ga - 0.5) * 2.1 + (n2.ba - 0.5) * 0.95) * (fade * invTileKm);
}

// 2D 운량(cov) 다중스케일 세포 뭉침·찢김: 구멍 가장자리를 뭉친 구름 덩어리·잔 조각으로 파쇄하고 평평한 판 내부도 뭉게 요철 부여
mediump float clumpCloudCov(vec2 pKm, vec2 kKm, float distK, mediump float c, mediump float wisp, float footM) {
  if (c <= 0.003) return c;
  mediump float fade = 1.0 - smoothstep(260.0, 1400.0, footM);
  if (fade <= 0.01) return c;
  vec2 pos = pKm + kKm;
  vec2 dr = vec2(distK * 0.013, -distK * 0.010);
  float lod1 = max(0.0, log2(max(footM, 1.0) / 18.0) - 1.0);
  mediump vec4 t1 = textureLod(tNoiseTile, pos * 0.24 + dr * 0.6, lod1);
  vec2 rPos = mat2(0.7986, 0.6018, -0.6018, 0.7986) * pos + (t1.ga - 0.5) * 0.85;
  mediump vec4 t2 = textureLod(tNoiseTile, rPos * 0.58 - dr, lod1);
  mediump float dome1 = clamp(t1.r * (0.65 + 0.35 * sqrt(clamp(1.0 - t1.g * 0.85, 0.0, 1.0))), 0.0, 1.0);
  mediump float dome2 = clamp(t2.r * (0.65 + 0.35 * sqrt(clamp(1.0 - t2.g * 0.85, 0.0, 1.0))), 0.0, 1.0);
  mediump float clump = (mix(dome1, t1.a, 0.25 + 0.50 * wisp) - 0.44) * 0.68 + (mix(dome2, t2.a, 0.30 + 0.48 * wisp) - 0.46) * 0.46;
  mediump float edgeW = smoothstep(0.003, 0.05, c) * (1.0 - smoothstep(0.42, 0.88, c));
  mediump float bodyW = smoothstep(0.32, 0.75, c) * (1.0 - smoothstep(0.92, 0.995, c));
  return clamp(c + clump * (0.58 * edgeW + 0.26 * bodyW) * fade, 0.0, 1.0);
}

// 고운량 매크로 구멍 경계 다중스케일 뭉침·찢어짐 파쇄 (매끈한 타원 펀치 구멍 → 뭉친 구름 덩어리 틈·잔 조각)
mediump float breakCloudHole(vec2 pKm, vec2 kKm, float distK, mediump float ms, mediump float wisp) {
  if (ms <= 0.002 || ms >= 0.992) return ms;
  // 고운량(ms가 작을 때: 0.03~0.15)에도 구멍 파쇄가 약해지지 않도록 하한을 낮춤
  mediump float rimW = smoothstep(0.002, 0.032, ms) * (1.0 - smoothstep(0.86, 0.992, ms));
  vec2 pos = pKm + kKm;
  vec2 drift = vec2(distK * 0.014, -distK * 0.011);
  // 1) 중규모 뭉침(파장 ~10km): 큰 타원 구멍을 불규칙한 갈래·덩어리 틈으로 분할
  mediump vec4 t1 = textureLod(tNoiseTile, pos * 0.095 + drift * 0.5, 0.0);
  // 2) 소규모 세포·찢김(파장 ~3.7km, 37° 회전 + 도메인 워프): 가장자리 뭉게 덩어리 및 구멍 안쪽 잔 조각 생성
  vec2 rotPos = mat2(0.7986, 0.6018, -0.6018, 0.7986) * pos;
  vec2 warp = (t1.ga - 0.5) * 0.32;
  mediump vec4 t2 = textureLod(tNoiseTile, rotPos * 0.27 + warp + drift, 0.0);
  // 3) 미세 실타래·너덜(파장 ~1.4km): 둥근 윤곽 잔여 제거
  mediump float t3 = textureLod(tNoiseTile, pos * 0.72 - drift * 1.3 + vec2(0.31, 0.67), 0.0).a;
  // 하·중층은 Voronoi 뭉침(r) 비중을, 상층 권운(wisp)은 섬유질 찢김(a) 비중을 높임
  mediump float c1 = mix(t1.r, t1.a, 0.42 + 0.38 * wisp);
  mediump float c2 = mix(t2.r, t2.a, 0.38 + 0.42 * wisp);
  mediump float clump = (c1 - 0.5) * 0.52 + (c2 - 0.5) * 0.44 + (t3 - 0.5) * 0.26;
  return clamp(ms + rimW * clump * 0.72, 0.0, 1.0);
}

// 4층 통합 밀도 평가 (ForeScape Legacy 패치 체인 순서 1:1 일치:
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
`;
