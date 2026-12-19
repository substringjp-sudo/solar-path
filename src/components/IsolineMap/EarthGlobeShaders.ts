/**
 * EarthGlobeShaders.ts — 우주 모드 3D 지구본 · 해양 · 대기 껍질 GLSL 셰이더 모음.
 * EarthGlobeGL.tsx 에서 GPU 셰이더 문자열을 분리해 관리합니다.
 */
import { GLOBE_ATMOS_KM, GLOBE_VERT_EXAG } from './globeScale'; import { LOCAL_DETAIL_GLSL } from './globeLocalDetail'; import { GLOBAL_CLOUD_GLSL } from '../../utils/weather/globalCloudGrid';

/**
 * 해빛의 대기 투과율(2026-12-02) — 우주에서 본 낮밤 경계(노을)를 지상 일몰 식이 아니라 광선 적분으로.
 *   높이 hKm 의 점에서 해 쪽 광선(그 점의 지평선 기준 고도각 elevDeg, 음수 = 지평선 아래로 처진 해)이 대기를 빠져나가는 길을
 *   구면 기하로 적분: 레일리(H 8 km) · 에어로졸(H 1.5 km) · 오존(고도 24 km 가우스 σ ≈ 8 km, 초록 · 빨강 흡수 — 박명 하늘의 푸른빛).
 *   지구에 가려진 광선은 0. 구름 꼭대기(8 km)는 지표가 어두워진 뒤에도 붉게 빛남.
 *   연직 광학두께(680/550/440 nm 대표): 레일리 (0.045, 0.097, 0.235) · 에어로졸 (0.046, 0.060, 0.080) · 오존(300 DU) (0.019, 0.034, 0.005).
 *   고도각 20° 이상은 닫힌 식(1/sin) — 적분은 낮은 해에서만.
 */
const SUN_TRANSMIT_GLSL = /* glsl */ `
const float TW_R = 6371.0;
const vec3 TW_TAU_R = vec3(0.045, 0.097, 0.235);
const vec3 TW_TAU_A = vec3(0.046, 0.060, 0.080);
const vec3 TW_TAU_O = vec3(0.019, 0.034, 0.005);
vec3 sunTransmitLod(float hKm, float elevDeg, float lod) {
  float a = radians(elevDeg);
  float sa = sin(a), ca = cos(a);
  float r0 = TW_R + hKm;
  vec3 tauZen = TW_TAU_R * exp(-hKm / 8.0) + TW_TAU_A * exp(-hKm / 1.5) + TW_TAU_O;
  if (elevDeg >= 26.0) return exp(-tauZen / sa);
  // 지구에 가려짐: 해 쪽 광선의 가장 낮은 고도(근점) = r0 · cos a − R (a < 0 일 때만 지표 아래로 내려감).
  float perigee = sa < 0.0 ? r0 * ca - TW_R : hKm;
  if (sa < 0.0 && perigee < -1.5) return vec3(0.0);
  float rTop = TW_R + 100.0;
  float b = r0 * sa;
  float sExit = -b + sqrt(max(b * b - (r0 * r0 - rTop * rTop), 0.0));
  float s = 0.0, cR = 0.0, cA = 0.0, cO = 0.0;
  bool fast = lod > 0.5;
  for (int i = 0; i < 48; i++) {
    if (s >= sExit || (fast && i >= 12)) break;
    float alt0 = length(vec2(s * ca, r0 + s * sa)) - TW_R;
    float ds = fast ? clamp(0.36 * sqrt(2.0 * TW_R * (max(alt0, 0.0) + 1.5)), 2.5, 95.0) : min(clamp(0.12 * sqrt(2.0 * TW_R * (max(alt0, 0.0) + 1.5)), 0.5, 45.0), max(0.8, (max(alt0, 0.0) + 0.6) / max(abs(sa), 0.04)));
    ds = min(ds, sExit - s);
    float sm = s + 0.5 * ds;
    float altM = max(length(vec2(sm * ca, r0 + sm * sa)) - TW_R, 0.0);
    cR += exp(-altM / 8.0) / 8.0 * ds;
    cA += exp(-altM / 1.5) / 1.5 * ds;
    float zo = (altM - 24.0) / 8.0;
    cO += exp(-zo * zo) / 14.18 * ds;
    s += ds;
  }
  vec3 tau = TW_TAU_R * cR + TW_TAU_A * cA + TW_TAU_O * cO;
  // 해가 지평선 위(sa >= 0)일 때는 지표 가림 없음(1.0); 아래일 때만 근점 부드럽게 페이드.
  float earthVis = sa < 0.0 ? smoothstep(-1.5, 0.0, perigee) : 1.0;
  vec3 rayT = exp(-tau) * earthVis;
  if (elevDeg <= 20.0) return rayT;
  float w = smoothstep(20.0, 26.0, elevDeg);
  return mix(rayT, exp(-tauZen / sa), w);
}
vec3 sunTransmit(float hKm, float elevDeg) { return sunTransmitLod(hKm, elevDeg, 0.0); }
// 같은 높이에서 해가 천정에 있을 때 대비 투과율(높은 해 = 흰색 1).
vec3 sunTintAtLod(float hKm, float elevDeg, float lod) {
  vec3 tauZen = TW_TAU_R * exp(-hKm / 8.0) + TW_TAU_A * exp(-hKm / 1.5) + TW_TAU_O;
  return sunTransmitLod(hKm, elevDeg, lod) / exp(-tauZen);
}
vec3 sunTintAt(float hKm, float elevDeg) { return sunTintAtLod(hKm, elevDeg, 0.0); }
`;

export const EARTH_VERT = /* glsl */ `
attribute vec3 aSphereNormal;
attribute float aElev;

varying vec3 vEarthPos;
varying vec3 vCamNormal;
varying vec3 vSphereCamNormal;
varying float vElev;
varying float vClipBack;

uniform float uMorph;
uniform vec2 uSizePx;
uniform vec2 uCenterPx;
uniform float uRadiusPx;
uniform vec3 uRotateDeg;
uniform mat3 uEarthToCam;
// 육지 고도(정거원통 2048, h = 9000 m · v²) · 높이 과장 — 정점을 실제 고도 × 과장만큼 솟게.
uniform sampler2D uElevTex;
uniform float uElevValid;
uniform float uVertExag;

const float V_RAD = 0.01745329252;
const float V_MAX_MERC_LAT = 1.483529864;

void main() {
  vEarthPos = normalize(aSphereNormal);
  vCamNormal = normalize(uEarthToCam * normal);
  vSphereCamNormal = normalize(uEarthToCam * aSphereNormal);
  vElev = aElev;
  vClipBack = 0.0;

  if (uMorph >= 0.999) {
    vec3 pos = position;
    if (uElevValid > 0.5) {
      float lat = asin(clamp(vEarthPos.y, -1.0, 1.0));
      float lon = atan(vEarthPos.x, vEarthPos.z);
      float ev = texture2D(uElevTex, vec2(fract(lon / 6.2831853 + 0.5), clamp(0.5 - lat / 3.1415927, 0.0, 1.0))).r;
      pos = vEarthPos * (1.0 + uVertExag * 9000.0 * ev * ev / 6371000.0);
    }
    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
    return;
  }

  // d3.geoProjection(morphRaw(uMorph, -r1)) 와 1:1 일치하는 정사영 <-> 메르카토르 보간
  float r0 = uRotateDeg.x * V_RAD;
  float c0 = cos(r0), s0 = sin(r0);
  // Y축 회전(+r0): aSphereNormal(x=동, y=북, z=앞)
  float rx = vEarthPos.x * c0 + vEarthPos.z * s0;
  float ry = vEarthPos.y;
  float rz = -vEarthPos.x * s0 + vEarthPos.z * c0;

  // X축 회전(-r1): phi0 = -uRotateDeg.y
  float p0 = -uRotateDeg.y * V_RAD;
  float cp0 = cos(p0), sp0 = sin(p0);
  float cx = rx;
  float cy = ry * cp0 - rz * sp0;
  float cz = ry * sp0 + rz * cp0;

  // 뒤쪽 반구(±180° 경도 래핑 구간) 삼각형 늘어짐 방지
  if (cz <= 0.02) {
    vClipBack = 1.0;
  }

  // 정사영(돌린 좌표 그대로)
  float xo = cx;
  float yo = cy;

  // 메르카토르(기울임 되돌린 원래 위도 · 경도차)
  float xUnrot = cz * cp0 - cy * sp0;
  float zUnrot = cz * sp0 + cy * cp0;
  if (xUnrot <= 0.02) {
    vClipBack = 1.0;
  }
  float phi = clamp(asin(clamp(zUnrot, -1.0, 1.0)), -V_MAX_MERC_LAT, V_MAX_MERC_LAT);
  // 뒤쪽 반구(xUnrot <= 0.02) 정점이 ±180° 경계에서 화면을 가로질러 래핑되지 않도록 max(0.02, xUnrot) 적용
  float dl = atan(cx, max(0.02, xUnrot));
  float m0 = log(tan(0.7853981634 + clamp(p0, -V_MAX_MERC_LAT, V_MAX_MERC_LAT) * 0.5));
  float k = max(0.1, cp0);
  float xm = k * dl;
  float ym = k * (log(tan(0.7853981634 + phi * 0.5)) - m0);

  float px = mix(xm, xo, uMorph);
  float py = mix(ym, yo, uMorph);

  // 롤(r2) 적용 후 픽셀 -> NDC 변환
  float r2 = uRotateDeg.z * V_RAD;
  float cr = cos(r2), sr = sin(r2);
  float rpx = px * cr - py * sr;
  float rpy = px * sr + py * cr;

  float screenX = uCenterPx.x + rpx * uRadiusPx;
  float screenY = uCenterPx.y - rpy * uRadiusPx;
  float ndcX = (screenX / max(1.0, uSizePx.x)) * 2.0 - 1.0;
  float ndcY = 1.0 - (screenY / max(1.0, uSizePx.y)) * 2.0;
  gl_Position = vec4(ndcX, ndcY, -clamp(cz, -1.0, 1.0) * 0.5, 1.0);
}
`;

export const EARTH_FRAG = /* glsl */ `
${SUN_TRANSMIT_GLSL}
precision highp float;

varying vec3 vEarthPos;
varying vec3 vCamNormal;
varying vec3 vSphereCamNormal;
varying float vElev;
varying float vClipBack;

uniform float uMorph;
uniform vec3 uSunDir;
uniform sampler2D uDemTex;
uniform float uDemValid;
uniform sampler2D uLandTex;
uniform float uLandValid;
uniform sampler2D uNightTex;
uniform float uNightValid;
uniform float uOpacity;
uniform float uSunDeclDeg;
uniform float uRadiusPx;   // 지구 반지름(화소) — 화소 하나가 몇 km 인지(구름 낱알 표시 여부)
uniform float uTimeHours;
// 원반 전체 대기 산란(2026-12-02, 기본 켬 — 앱 uniforms 초기값 1). 0 이면 옛 화면값 경로(대기 · 톤매핑 없음).
uniform float uAtmos;
// 대기를 켰을 때 카메라처럼: 선형 광량 × 노출 → ACES(하늘 화면과 같은 Narkowicz 근사) → 화면 감마. 우주 사진의 대비 · 검은점은 이 단계가 냄.
//   노출 1.4: 미리보기(플로리다 · 일본 · 영국 · 전체)에서 0.8 · 1.4 · 2.2 중 ISS 사진의 바다 색에 가장 가까움(2026-12-02).
uniform float uExposure;
// 위성 지표 색(Blue Marble). 이미지 위가 북쪽 · 왼쪽이 −180°(flipY=false 로 올려 v = eqV).
uniform sampler2D uAlbedoTex;
uniform float uAlbedoValid;
// 해저 깊이(정거원통 2048×1024, d = 8000 m · v², 0 = 육지). 내장 DEM(256 px)의 네모 얕은 바다 조각 대신.
uniform sampler2D uBathyTex;
uniform float uBathyValid;
// 월별 운량 스냅샷(NASA GIBS MODIS Terra + Aqua 일일 운량, 2024 년 달마다 15 일 하루, 4×3 칸 · 칸 360×180, 1 월 = 왼쪽 위). uCloudMonth = 0~12(월 + 일 비율).
uniform sampler2D uCloudClimTex;
uniform float uCloudClimValid;
uniform float uCloudMonth;
// 해 방향(지구 좌표 단위 벡터, 해 바로 아래 위도 · 경도) — 구름 음영 · 땅 그림자.
uniform vec3 uSunEarth;
uniform vec3 uMoonEarth;   // 달 방향(지구 좌표 단위 벡터)
uniform vec3 uMoonDir;     // 달 방향(카메라 좌표)
uniform float uMoonLit;    // 달의 밝은 면 비율 0~1
uniform float uMoonValid;
uniform float uAuroraKp;   // Kp 지수(0~9) — NOAA 관측 · 예보, 없으면 계절 평균
uniform float uAuroraOn;

// 지구 좌표 → 카메라 좌표 회전(메시 회전) — 바람 방향을 화면 쪽으로.
uniform mat3 uEarthToCam;
// 바다 바람(2026-12-02): 4×3 칸 아틀라스(칸 360×180, 1 월 왼쪽 위) — R = 풍속/25 m/s, G · B = 동 · 북 성분(0.5 = 0, ±25 m/s). 없으면 위도별 대표 바람.
uniform sampler2D uWindTex;
uniform float uWindValid;
// 구름 켬(기본 1). 0 은 바다 · 땅만 보는 대조용(미리보기).
uniform float uCloudsOn;
uniform float uShadowOn;
// 구름 줄이기 세기(0 = 위성 관측 그대로 ~ 1). 기본 0.6.
uniform float uCloudLess;
uniform float uLod;   // 1 = 움직이는 중(구름 단계 수 · 그림자 점 수를 줄임), 0 = 멈춤(전체 품질)
uniform float uCloudReveal;   // 0 = 이동 중 반투명 구름, 1 = 정지 후 불투명+입체 음영·그림자 서서히 복원
uniform float uGroundGrain;
uniform float uGroundGrainCell;
vec2 eg_grainHash2(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
vec2 eg_grainDeltaPx(float radiusCells, float salt) {
  if (uGroundGrain < 0.5) return vec2(0.0);
  float cs = max(1.0, uGroundGrainCell);
  vec2 cell = floor(gl_FragCoord.xy / cs);
  vec2 r = eg_grainHash2(cell + vec2(salt * 17.3, salt * 31.7)) * 2.0 - 1.0;
  vec2 samplePx = (cell + 0.5 + r * radiusCells) * cs;
  return samplePx - gl_FragCoord.xy;
}
float eg_grainCellNoise(float salt) {
  if (uGroundGrain < 0.5) return 0.0;
  float cs = max(1.0, uGroundGrainCell);
  vec2 cell = floor(gl_FragCoord.xy / cs);
  return eg_grainHash2(cell + vec2(salt * 11.1, salt * 23.7)).x - 0.5;
}
float cloudClimAt(float m, vec2 uv) {
  float mi = mod(floor(m), 12.0);
  vec2 cell = vec2(mod(mi, 4.0), floor(mi / 4.0));
  // 칸 가장자리에서 옆 칸이 번지지 않게 반 화소 안쪽으로.
  // 경도 방향은 날짜변경선에서 감겨(wrap) 이어지게 직접 쌍선형 보간 — 예전엔 가장자리 반 화소로 막아 ±180° 에서 운량이 한 칸 계단으로 끊겨 구름이 칼로 자른 듯 보였음.
  vec2 pT = uv * vec2(360.0, 180.0) - 0.5;
  vec2 i0 = floor(pT);
  vec2 fr = pT - i0;
  float xa = mod(i0.x, 360.0), xb = mod(i0.x + 1.0, 360.0);
  float ya = clamp(i0.y, 0.0, 179.0), yb = clamp(i0.y + 1.0, 0.0, 179.0);
  vec2 org = cell * vec2(360.0, 180.0) + 0.5;
  vec2 inv = vec2(1.0 / 1440.0, 1.0 / 540.0);
  float v00 = texture2D(uCloudClimTex, (org + vec2(xa, ya)) * inv).r;
  float v10 = texture2D(uCloudClimTex, (org + vec2(xb, ya)) * inv).r;
  float v01 = texture2D(uCloudClimTex, (org + vec2(xa, yb)) * inv).r;
  float v11 = texture2D(uCloudClimTex, (org + vec2(xb, yb)) * inv).r;
  return mix(mix(v00, v10, fr.x), mix(v01, v11, fr.x), fr.y);
}

const float PI = 3.14159265359;
const float RAD = 0.01745329252; ${LOCAL_DETAIL_GLSL} ${GLOBAL_CLOUD_GLSL}

float hash3(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}

float noise3(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(
      mix(hash3(i + vec3(0.0, 0.0, 0.0)), hash3(i + vec3(1.0, 0.0, 0.0)), f.x),
      mix(hash3(i + vec3(0.0, 1.0, 0.0)), hash3(i + vec3(1.0, 1.0, 0.0)), f.x),
      f.y
    ),
    mix(
      mix(hash3(i + vec3(0.0, 0.0, 1.0)), hash3(i + vec3(1.0, 0.0, 1.0)), f.x),
      mix(hash3(i + vec3(0.0, 1.0, 1.0)), hash3(i + vec3(1.0, 1.0, 1.0)), f.x),
      f.y
    ),
    f.z
  );
}

// 구름 줄이기(2026-12-02, 사용자 요청): MODIS 운량의 포화 구간을 정돈해 맑은 구역과 전선 구름대의 대비를 살림.
float cloudLess(float f, float k) {
  float lo = 0.52 * k, cap = 1.0 - 0.36 * k, gam = 1.0 + 0.28 * k;
  float t = clamp((f - lo) / max(1.0 - lo, 1e-3), 0.0, 1.0);
  return cap * pow(t * t * (3.0 - 2.0 * t), gam);
}

// 월별 전지구 대기 순환 바람 아틀라스(1440×540, 4×3 칸 · 칸 360×180)에서 날짜변경선(±180°) 연속 래핑 및 인접 월 보간 조회.
// 반환값: rgb = (풍속/25 m/s, 0.5 + u/50 m/s, 0.5 + v/50 m/s)
vec3 windAtlasCellAt(float mi, vec2 uv) {
  float mMod = mod(floor(mi), 12.0);
  vec2 cell = vec2(mod(mMod, 4.0), floor(mMod / 4.0));
  vec2 pT = uv * vec2(360.0, 180.0) - 0.5;
  vec2 i0 = floor(pT);
  vec2 fr = pT - i0;
  float xa = mod(i0.x, 360.0), xb = mod(i0.x + 1.0, 360.0);
  float ya = clamp(i0.y, 0.0, 179.0), yb = clamp(i0.y + 1.0, 0.0, 179.0);
  vec2 org = cell * vec2(360.0, 180.0) + 0.5;
  vec2 inv = vec2(1.0 / 1440.0, 1.0 / 540.0);
  vec3 v00 = texture2D(uWindTex, (org + vec2(xa, ya)) * inv).rgb;
  vec3 v10 = texture2D(uWindTex, (org + vec2(xb, ya)) * inv).rgb;
  vec3 v01 = texture2D(uWindTex, (org + vec2(xa, yb)) * inv).rgb;
  vec3 v11 = texture2D(uWindTex, (org + vec2(xb, yb)) * inv).rgb;
  return mix(mix(v00, v10, fr.x), mix(v01, v11, fr.x), fr.y);
}

vec3 windAtlasAt(float mCont, vec2 uv) {
  // 각 월의 아틀라스 값은 그 달 중순(m + 0.5) 기준이므로 연속 월(mCont - 0.5)로 앞뒤 달을 매끄럽게 보간
  float mShift = mCont - 0.5;
  float m0 = floor(mShift);
  float mf = mShift - m0;
  vec3 w0 = windAtlasCellAt(m0 + 12.0, uv);
  vec3 w1 = windAtlasCellAt(m0 + 13.0, uv);
  return mix(w0, w1, mf);
}

// 전지구 월별·계절별 대기 대순환 바람장(uWindTex: 3세포 순환·계절별 ITCZ 이동·아열대 고기압·알류샨/아이슬란드 저기압·남극 순환류·몬순·온난화 확장).
// xyz = 구면 접선 단위 바람 방향, w = 무차원 풍속·전단 세기(0.35 ~ 1.90).
vec4 cloudWindAt(vec3 pE, float mCont) {
  float lat = asin(clamp(pE.y, -1.0, 1.0));
  float lon = atan(pE.x, pE.z);
  vec2 uv = vec2(fract(lon / (2.0 * PI) + 0.5), clamp(0.5 - lat / PI, 0.0, 1.0));
  vec3 eastV = normalize(vec3(pE.z, 0.0, -pE.x) + vec3(1e-5, 0.0, 0.0));
  vec3 northV = normalize(cross(pE, eastV));

  // 기본 대기 대순환(폴백용)
  float uPlan = -cos(3.0 * lat);
  float midJet = exp(-pow((abs(lat / RAD) - 46.0) / 15.0, 2.0));
  float rossby = sin(lon * 3.0 - 0.6 + mCont * 0.52) * midJet * 0.45
               + cos(lon * 4.0 + 0.9) * midJet * 0.25;
  float vPlan = -0.24 * sign(lat) * (1.0 - abs(uPlan)) + rossby;
  vec2 wEN = vec2(uPlan * (1.0 + 0.45 * midJet), vPlan) * 11.5;

  // 월별·계절별 전지구 대기 대순환 아틀라스(uWindTex)를 주류 바람장(90%)으로 사용
  if (uWindValid > 0.5) {
    vec3 wt = windAtlasAt(mCont, uv);
    vec2 atlasEN = (wt.gb - 0.5) * 50.0;
    wEN = mix(wEN, atlasEN, 0.92);
  }

  // 행성·종관 규모(~1,100 km, 10° 간격) 운량 구배에서만 완만한 지균풍 회전(거대 온대 저기압 콤마 팔 휘어짐)을 더해,
  // 200~300 km 국소 구름 조각마다 잔소용돌이가 생기지 않고 대양 단위의 거시 흐름을 유지하도록 함
  if (uCloudClimValid > 0.5 && uLod < 0.5) {
    float mI = floor(mCont);
    float dU = 10.0 / 360.0;
    float dV = 10.0 / 180.0;
    float fE = cloudClimAt(mI, vec2(fract(uv.x + dU), uv.y));
    float fW = cloudClimAt(mI, vec2(fract(uv.x - dU), uv.y));
    float fN = cloudClimAt(mI, vec2(uv.x, clamp(uv.y - dV, 0.004, 0.996)));
    float fS = cloudClimAt(mI, vec2(uv.x, clamp(uv.y + dV, 0.004, 0.996)));
    vec2 gradF = vec2(fE - fW, fN - fS);
    float cori = clamp(lat / 0.25, -1.0, 1.0);
    vec2 cycTangent = vec2(-gradF.y * cori, gradF.x * cori);
    vec2 cycInflow = gradF * 0.25;
    wEN += (cycTangent + cycInflow) * 5.8;
  }

  float spd = length(wEN);
  vec2 dirEN = spd > 1e-4 ? (wEN / spd) : vec2(1.0, 0.0);
  vec3 dir3 = normalize(eastV * dirEN.x + northV * dirEN.y + vec3(1e-6));
  float strength = clamp(spd / 9.5, 0.38, 1.90);
  return vec4(dir3, strength);
}

// 전지구 대기 순환 유선을 따라 3단계 RK2 라그랑주 역추적(Streamline Back-Trajectory).
// 국소 잡음에 의한 좌표 왜곡을 넣지 않고 순수 거시 대기 흐름 유선을 따라 이동시켜 나무결·등고선 고리 아티팩트를 원천 방지.
vec3 cloudStreamAdvect(vec3 pE, float mCont, float timeHoursShift, out vec3 outWindV, out float outWindStr, out float outCurv) {
  vec4 w0 = cloudWindAt(pE, mCont);
  // 시간 스크롤(timeHoursShift)을 따라 대기 대순환 유선으로 이류 (실시간 스냅샷 활성 시 기준 시각 오프셋 0)
  float advStep = mix(0.052, 0.0, uGlobalCloudValid * uGlobalCloudWeight) + 0.0030 * timeHoursShift;
  if (uLod > 0.5) { outWindV = w0.xyz; outWindStr = w0.w; outCurv = 0.0; return normalize(pE - w0.xyz * (advStep * w0.w)); }
  vec3 pMid = normalize(pE - w0.xyz * (advStep * 0.55 * w0.w));
  vec4 w1 = cloudWindAt(pMid, mCont);
  vec3 pEnd = normalize(pE - w1.xyz * (advStep * w1.w));
  vec4 w2 = cloudWindAt(pEnd, mCont);

  outWindV = normalize(mix(w0.xyz, w1.xyz, 0.55));
  outWindStr = 0.5 * (w0.w + w1.w);
  // 유선의 곡률(대양 고기압·저기압 순환 고리를 따라 휘어지는 정도)
  vec3 c0 = normalize(cross(pE, outWindV) + vec3(1e-5));
  outCurv = clamp(dot(w2.xyz - w0.xyz, c0) * 1.8, -0.45, 0.45);
  return pEnd;
}

// 전지구 대기 흐름 유선을 따라 결이 뻗고 바람에 찢기는 비등방 유선 적분(Curved Streamline LIC) 구름 장:
// - 옥타브 간 좌표 피드백(shearCarry)을 제거하여 동심원 마블링/등고선 무늬(75934.jpg)가 절대 생기지 않음.
// - 대신 행성 규모(q = p * 8.5, ~1,500 km)부터 미세 규모까지 휘어진 대기 유선(w ± c·curv)을 따라 5점 선적분(LIC)하여
//   구름들이 수천 km의 무역풍·편서풍 제트·몬순 기류를 타고 길게 뻗어 나가며 바람결로 갈라지게 함.
float cloudFieldN(vec3 p, vec3 w, float windStr, float curv, float nOct, out float outTear) {
  float v = 0.0, a = 1.0, sa = 0.0;
  float tearAcc = 0.0, tearW = 0.0;
  vec3 c = normalize(cross(p, w) + vec3(1e-5));
  // 기본 주파수를 20.0 → 9.5로 넓혀 대양을 가로지르는 거시 구름 띠부터 시작
  vec3 q = p * 9.5;
  float str = clamp(windStr, 0.38, 1.90);
  bool fastLic = uLod > 0.5;
  for (int i = 0; i < 11; i++) {
    if (float(i) >= nOct) break;
    float fi = float(i);
    float fade = clamp(nOct - fi, 0.0, 1.0);
    // 거시 규모(i=0..4)일수록 대기 유선 방향으로 더 길게 적분해 행성 단위 구름 흐름을 형성
    float macroBoost = mix(1.45, 0.82, fi / 10.0);
    float span = (0.92 + 0.88 * str) * macroBoost;
    // 유선 곡률(curv)을 반영한 곡선 선적분 오프셋 (정지 5점 / 회전 3점)
    vec3 dW1 = w * (span * 0.55) + c * (curv * span * 0.16);
    float n0 = noise3(q);
    float n1 = noise3(q + dW1);
    float n2 = noise3(q - dW1);
    float nv = n0 * 0.40 + (n1 + n2) * 0.30, streamGrad = abs(n1 - n2) * 1.25;
    if (!fastLic) { vec3 dW2 = w * (span * 1.22) + c * (curv * span * 0.42); float n3 = noise3(q + dW2), n4 = noise3(q - dW2); nv = n0 * 0.28 + (n1 + n2) * 0.24 + (n3 + n4) * 0.12; streamGrad = abs(n1 - n2) + 0.6 * abs(n3 - n4); }
    // 유선 상·하류 전단 차이와 직각 능선으로부터 바람에 찢긴 섬유질 결(streak) 추출 (좌표 왜곡 없이 순수 값으로만 추출)
    float filament = clamp((nv - 0.36) * 1.35 + (0.32 - streamGrad) * 0.85, 0.0, 1.0);
    if (i >= 1 && i <= 7) {
      float tw = a * fade;
      tearAcc += tw * filament;
      tearW += tw;
    }
    v += a * fade * nv;
    sa += a * fade;
    q = q * 2.03 + w * (1.35 * str) + vec3(13.7, 29.1, 7.3);
    a *= 0.72;
  }
  outTear = tearW > 1e-4 ? clamp(tearAcc / tearW, 0.0, 1.0) : 0.5;
  return v / max(sa, 1e-4);
}

float cloudFieldU(float n, float sd) {
  float x = (n - 0.50) / sd;
  return 0.5 * (1.0 + tanh(0.7978845 * (x + 0.044715 * x * x * x)));
}

// 한 위치의 운량 조회 (인접 월 전환 + 실시간 전지구 84점 구면 보간 스냅샷 혼합)
float sampleCloudClimMonth(vec3 p, float mI, float wPrev, float wNext) {
  float lat = asin(clamp(p.y, -1.0, 1.0));
  vec2 uv = vec2(fract(atan(p.x, p.z) / (2.0 * PI) + 0.5), clamp(0.5 - lat / PI, 0.0, 1.0));
  float f = uCloudClimValid > 0.5 ? cloudClimAt(mI, uv) : 0.35;
  if (uCloudClimValid > 0.5 && wPrev > 0.001) f = mix(f, cloudClimAt(mI - 1.0 + 12.0, uv), 0.5 * wPrev);
  if (uCloudClimValid > 0.5 && wNext > 0.001) f = mix(f, cloudClimAt(mI + 1.0, uv), 0.5 * wNext);
  if (uGlobalCloudValid > 0.5 && uGlobalCloudWeight > 0.001) f = mix(f, sampleGlobalCloudRgbaAt(uv).a, uGlobalCloudWeight);
  return f;
}

// 지구 전체 단위의 대기 대순환 유선(~1,800 km 라그랑주 궤적)을 따라 운량을 4점 적분해 거시 기단·전선 구름띠로 연결
float cloudFAt(vec3 q, float mCont, float mI, float wPrev, float wNext) {
  float effLess = uCloudLess * (1.0 - 0.72 * uGlobalCloudValid * uGlobalCloudWeight), locCw = 0.0, locC = sampleLocalCloudAt(q, locCw);
  if (uLod > 0.5) return mix(cloudLess(sampleCloudClimMonth(q, mI, wPrev, wNext), effLess), locC, locCw);
  vec4 w0 = cloudWindAt(q, mCont);
  vec3 q1 = normalize(q - w0.xyz * (0.065 * w0.w));
  vec4 w1 = cloudWindAt(q1, mCont);
  vec3 q2 = normalize(q1 - w1.xyz * (0.080 * w1.w));
  vec4 w2 = cloudWindAt(q2, mCont);
  vec3 q3 = normalize(q2 - w2.xyz * (0.095 * w2.w));

  float f0 = sampleCloudClimMonth(q, mI, wPrev, wNext);
  float f1 = sampleCloudClimMonth(q1, mI, wPrev, wNext);
  float f2 = sampleCloudClimMonth(q2, mI, wPrev, wNext);
  float f3 = sampleCloudClimMonth(q3, mI, wPrev, wNext);
  // 대기 순환 유선 1,800 km 구간을 따라 가중 평균 + 최댓값 꼬리 보존으로 끊어진 구름 조각들을 전선 띠로 연결
  float fStreamAvg = f0 * 0.36 + f1 * 0.28 + f2 * 0.22 + f3 * 0.14;
  float fStreamPlume = max(fStreamAvg, max(f1, f2) * 0.78);
  float fq = mix(fStreamAvg, fStreamPlume, clamp((w0.w - 0.55) * 0.45, 0.0, 0.55));
  return mix(cloudLess(fq, effLess), locC, locCw);
}

// 한 점의 구름 (불투명도, 두께 0~1, 꼭대기 높이 0~1).
// 거시 대기 순환 유선을 따라 길게 뻗은 전선 구름대와 가장자리에서 바람결로 흩날리는 반투명 섬유질 꼬리를 표현.
vec3 cloudAT(vec3 pW, vec3 windV, float windStr, float curv, float nOct, float f, float wC) {
  float tear = 0.5;
  float n = cloudFieldN(pW, windV, windStr, curv, nOct, tear);
  float nU = cloudFieldU(n, 0.072 + 0.045 * exp(-0.55 * (nOct - 2.0)));
  // 바람이 강한 제트기류·무역풍·폭풍대일수록 유선 방향 섬유질 결(tear)을 따라 구름이 길게 찢어지며 스트릭을 형성
  float shred = (tear - 0.50) * (0.20 + 0.12 * clamp(windStr, 0.4, 1.8)) * (1.0 - 0.40 * f * f);
  float nTorn = clamp(nU + shred, 0.0, 1.0);
  float width = mix(0.28, 0.52, clamp(windStr * 0.52, 0.0, 1.0)) * max(0.32, f);
  float exRaw = (nTorn - (1.0 - f)) / max(width, 0.10);
  float ex = clamp(exRaw, 0.0, 1.0);
  float coreA = smoothstep(0.16, 0.76, ex);
  float wispA = pow(ex, 1.12) * smoothstep(0.25, 0.80, tear) * 0.86;
  float aFine = clamp(max(coreA, wispA), 0.0, 0.96);
  float tC = clamp((f - 0.22) / 0.66, 0.0, 1.0);
  float aCoarse = tC * tC * (3.0 - 2.0 * tC) * 0.92;
  float thick = clamp(mix(ex * (0.55 + 0.45 * tear), smoothstep(0.14, 0.90, ex), coreA), 0.0, 1.0);
  float hTop = mix(clamp(exRaw, 0.0, 2.2) / 2.2 * (0.75 + 0.25 * tear), f, wC);
  return vec3(mix(aFine, aCoarse, wC), mix(thick, smoothstep(0.35, 0.95, f), wC), hTop);
}

float fbm3(vec3 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise3(p);
    p = p * 2.03 + vec3(13.7, 29.1, 7.3);
    a *= 0.5;
  }
  return v;
}

float decodeTerrarium(vec3 rgb) {
  vec3 c = floor(rgb * 255.0 + 0.5);
  return (c.r * 256.0 + c.g + c.b / 256.0) - 32768.0;
}

// 육지 고도(정거원통 2048) · 높이 과장 — 산 음영.
uniform sampler2D uElevTex;
uniform float uElevValid;
uniform float uVertExag;
float sampleElevAt(float lonRad, float latRad) {
  float locW = 0.0, locH = sampleLocalDemAt(lonRad, latRad, locW); if (locW >= 0.995) return locH;
  if (uElevValid > 0.5) {
    vec2 uvE = vec2(fract(lonRad / (2.0 * PI) + 0.5), clamp(0.5 - latRad / PI, 0.0, 1.0)); float ev = texture2D(uElevTex, uvE).r;
    float baseH = ev > 0.0 ? 9000.0 * ev * ev : (uBathyValid > 0.5 ? -8000.0 * pow(texture2D(uBathyTex, uvE).r, 2.0) : 0.0);
    return locW > 0.001 ? mix(baseH, locH, locW) : baseH;
  }
  if (uDemValid < 0.5) return vElev;
  float u = fract(lonRad / (2.0 * PI) + 0.5);
  float latC = clamp(latRad, -1.48442, 1.48442);
  float v = clamp(0.5 - log(tan(PI * 0.25 + latC * 0.5)) / (2.0 * PI), 0.0, 0.996);

  float texSize = 256.0;
  vec2 st = vec2(u * texSize - 0.5, v * texSize - 0.5);
  vec2 i0 = floor(st);
  vec2 f = st - i0;
  float u0 = fract((i0.x + 0.5) / texSize);
  float u1 = fract((i0.x + 1.5) / texSize);
  float v0 = clamp((i0.y + 0.5) / texSize, 0.0, 1.0);
  float v1 = clamp((i0.y + 1.5) / texSize, 0.0, 1.0);

  float h00 = decodeTerrarium(texture2D(uDemTex, vec2(u0, v0)).rgb);
  float h10 = decodeTerrarium(texture2D(uDemTex, vec2(u1, v0)).rgb);
  float h01 = decodeTerrarium(texture2D(uDemTex, vec2(u0, v1)).rgb);
  float h11 = decodeTerrarium(texture2D(uDemTex, vec2(u1, v1)).rgb);
  float h = mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);

  // 남극(-78° ~ -84°) 이남은 메르카토르 절단선 대신 균일한 빙상 고원으로 수렴시켜 극점 방사형 핀휠 제거
  float antPole = smoothstep(-1.36, -1.46, latRad);
  return mix(h, 2200.0, antPole);
}



// 일식(2026-12-02): 달 그림자의 본영 · 반영 — 지구 좌표에서 해–달 축으로. 단위는 지구 반지름, 달까지 60.27, 해 반지름 109.2 · 거리 23455.
float eclipseObsc(vec3 P) {
  if (uMoonValid < 0.5) return 0.0;
  vec3 s = normalize(uSunEarth);
  vec3 d = P - uMoonEarth * 60.27;
  float Lm = -dot(d, s);                 // 달에서 해 반대쪽으로 잰 축 거리
  if (Lm <= 0.0) return 0.0;
  float dist = length(d + s * Lm);       // 축에서 이 점까지의 수직 거리
  float rU = 0.2725 - Lm * 0.004647;     // 본영 반지름(음수 = 금환일식)
  float rP = 0.2725 + Lm * 0.004659;     // 반영 반지름
  // 실제 본영은 폭 ~100–200 km(지구본에서 1 화소 미만) — 보이게 핵 반지름을 0.05 R(~320 km)로 키우고, 반영은 어둡기를 ~65 % 로 눌러 부드럽게.
  float r0 = max(rU, 0.05);
  float core = 1.0 - smoothstep(0.55 * r0, 1.7 * r0, dist);
  float pen = pow(1.0 - smoothstep(0.0, 1.0, dist / rP), 1.4) * 0.65;
  return max(core * (1.0 - clamp(-rU / rP * 2.0, 0.0, 0.3)), pen);
}
// 오로라(2026-12-02) — Kp 지수와 물리로(src/utils/auroraModel.ts 에 근거 정리).
//  위치: 지자기 위도 타원, 중심 = 69° − 1.6·Kp(한밤) + 8°(한낮 쪽일수록 높은 위도). 폭 2 + 0.35·Kp(한밤 ×1.25).
//  밝기: Kp 가 클수록 + 자기 지방시(MLT) 한밤 쪽이 가장 밝음. 해가 −5° 위인 곳은 안 보임(−13° 이하에서 완전).
//  색(고도 · 입자 에너지 · 햇빛): 초록 557.7 nm(산소 100–150 km, 기본) · 빨강 630 nm(산소 200 km 위, 낮은 에너지 — 타원 극 쪽 가장자리, 강한 폭풍엔 넓게 번짐) ·
//   분홍 아랫단(질소 100 km 아래, 높은 에너지 — Kp ≥ 5 에서 적도 쪽 가장자리) · 청보라(질소 이온, 햇빛 받는 높은 대기 — 박명 −16° ~ −2° 사이).
vec3 auroraEmission(vec3 nE, float sunAltDeg, float nzv, float tHours) {
  const vec3 MAGP = vec3(-0.15796, 0.98723, 0.04942);   // 지자기 북극(80.7°N, 72.7°W)의 지구 좌표
  if (uAuroraOn < 0.5) return vec3(0.0);
  float kp = clamp(uAuroraKp, 0.0, 9.0);
  float gm = degrees(asin(clamp(abs(dot(nE, MAGP)), 0.0, 1.0)));
  // 자기 지방시: 지자기 극 둘레의 해 방향과의 각 — n01 = 1 한밤, 0 한낮.
  vec3 pn = nE - MAGP * dot(nE, MAGP);
  vec3 sN = normalize(uSunEarth);
  vec3 ps = sN - MAGP * dot(sN, MAGP);
  float cosPhi = dot(pn, ps) / max(length(pn) * length(ps), 1e-4);
  float n01 = 0.5 * (1.0 - cosPhi);
  float center = 69.0 - 1.6 * kp + 8.0 * (1.0 - n01);
  float width = (2.0 + 0.35 * kp) * (0.8 + 0.45 * n01);
  float x = (gm - center) / width;               // −: 적도 쪽, +: 극 쪽
  float band = exp(-x * x);
  float dark = 1.0 - smoothstep(-13.0, -5.0, sunAltDeg);
  float redDiff = smoothstep(6.0, 9.0, kp) * exp(-pow((gm - (center - 9.0)) / 7.0, 2.0)) * n01;   // 강한 폭풍의 넓은 붉은 번짐
  if ((band + redDiff) < 0.01 || dark < 0.01) return vec3(0.0);
  float lonA = atan(nE.x, nE.z);
  float cur = noise3(nE * 22.0 + vec3(tHours * 3.0, 0.0, tHours * 1.7));
  float rays = noise3(vec3(lonA * 38.0, gm * 3.0, tHours * 5.0));
  float level = 0.20 + 0.80 * smoothstep(0.5, 6.0, kp);                       // 조용한 날도 옅은 타원은 있음
  float mlt = 0.30 + 0.70 * smoothstep(0.30, 1.0, n01);                       // 한밤 쪽이 밝음
  float strc = (0.30 + 0.70 * smoothstep(0.2, 0.7, cur)) * (0.45 + 0.9 * rays);
  float vis = dark * smoothstep(0.04, 0.3, nzv);
  float amp = band * level * mlt * strc * vis;
  float red = smoothstep(0.1, 1.6, x) * (0.18 + 0.62 * smoothstep(3.0, 8.0, kp));
  float pink = smoothstep(-0.1, -1.5, x) * smoothstep(4.5, 8.0, kp) * 0.85;
  float twBlue = smoothstep(-16.0, -9.0, sunAltDeg) * (1.0 - smoothstep(-9.0, -2.0, sunAltDeg));
  vec3 g = vec3(0.10, 1.0, 0.40);
  vec3 colA = g * (1.0 - 0.65 * clamp(red + pink, 0.0, 1.0)) + vec3(0.95, 0.10, 0.16) * red + vec3(1.0, 0.28, 0.62) * pink;
  colA = mix(colA, vec3(0.38, 0.40, 1.0), twBlue * 0.55);
  vec3 outA = colA * amp * 0.55;
  outA += vec3(0.85, 0.10, 0.14) * redDiff * level * mix(1.0, strc, 0.4) * vis * 0.30;
  return outA;
}

void main() {
  if (uOpacity <= 0.01 || vClipBack > 0.5) discard;

  vec3 nEarth = normalize(vEarthPos);
  vec3 nSphere = normalize(vSphereCamNormal);
  if (uGroundGrain > 0.5 && uMorph >= 0.999) {
    vec2 dSurfPx = eg_grainDeltaPx(0.24, 0.0);
    vec2 jSurfXY = nSphere.xy + dSurfPx / max(uRadiusPx, 1.0);
    if (dot(jSurfXY, jSurfXY) < 0.995) {
      vec3 jCam = normalize(vec3(jSurfXY, sqrt(max(1.0 - dot(jSurfXY, jSurfXY), 0.0))));
      nEarth = normalize(vec3(dot(uEarthToCam[0], jCam), dot(uEarthToCam[1], jCam), dot(uEarthToCam[2], jCam)));
    }
  }
  vec3 nMesh = normalize(vCamNormal);
  vec3 L = normalize(uSunDir);
  vec3 V = vec3(0.0, 0.0, 1.0);

  float latRad = asin(clamp(nEarth.y, -1.0, 1.0));
  float lonRad = atan(nEarth.x, nEarth.z);
  float absLat = abs(latRad) / RAD;

  float hRaw = sampleElevAt(lonRad, latRad);
  float eqU = fract(lonRad / (2.0 * PI) + 0.5);
  float eqV = clamp(0.5 - latRad / PI, 0.0, 1.0);
  float landSdf = uLandValid > 0.5 ? texture2D(uLandTex, vec2(eqU, eqV)).r : (hRaw >= 0.0 ? 0.6 : 0.4);
  float pxKm0 = 6371.0 / max(uRadiusPx, 1.0);
  float closeZoom = 1.0 - smoothstep(0.4, 16.0, pxKm0);
  bool fastLod = uLod > 0.5;
  float detailN = (fastLod && uAlbedoValid > 0.5) ? 0.5 : fbm3(nEarth * 16.0);
  float fineN = fastLod ? 0.5 : fbm3(nEarth * 46.0);
  float mesoN = (!fastLod && closeZoom > 0.001) ? fbm3(nEarth * 360.0) : 0.5;
  float microN = (!fastLod && closeZoom > 0.001) ? fbm3(nEarth * 1500.0) : 0.5;
  float sdfHalfW = clamp(pxKm0 / 9.8 * 0.007, 0.0012, 0.008);
  float coastMicro = ((mesoN - 0.5) * 0.0024 + (microN - 0.5) * 0.0012) * closeZoom;
  float locDemW = 0.0, locDemH = sampleLocalDemAt(lonRad, latRad, locDemW); float landMask = mix(smoothstep(0.5 - sdfHalfW, 0.5 + sdfHalfW, landSdf + coastMicro), smoothstep(-2.0, 2.5, locDemH), locDemW);
  float h = landMask >= 0.5 ? max(hRaw, 25.0) : min(hRaw, -25.0);

  float ndl = dot(nSphere, L);
  float nz = clamp(nSphere.z, 0.0, 1.0);
  // 실제 천문학 수치 기반 낮/박명/밤 경계:
  // - 태양 시반경(16') + 대기 굴절(34') = -0.833°, 고도 h 에 따른 지평선 부각 sqrt(2h/R) 반영
  float sunAltDeg = asin(clamp(ndl, -1.0, 1.0)) / RAD;
  float dipDeg = h > 0.0 ? sqrt(2.0 * h / 6371000.0) / RAD : 0.0;
  float effSunAlt = sunAltDeg + 0.833 + dipDeg;
  float day = smoothstep(-0.35, 1.4, effSunAlt);
  float civilTw = smoothstep(-5.5, -0.5, sunAltDeg);
  float twilightBell = exp(-pow((sunAltDeg + 1.5) / 2.8, 2.0));
  float nightDeep = smoothstep(0.0, -10.0, sunAltDeg);
  vec3 sunTint = sunTintAtLod(0.0, sunAltDeg, uLod);
  // 박명 하늘의 푸른 산란광(해가 진 뒤에도 땅 · 바다 · 구름 아랫면을 비춤) — 오존이 붉은 쪽을 먹어 청보라. 해 고도 −0.8° 에서 ~0.05, 약 3.7° 내려갈 때마다 10 배 줄어듦.
  vec3 ambTw = vec3(0.30, 0.42, 0.80) * 0.05 * exp(min(sunAltDeg + 0.8, 0.0) / 1.6);

  // 달빛: 밝은 면 비율 × 해가 진 정도. 실제 보름달 조도는 해의 1/40만 — 밤 지구본이 읽히게 크게 과장.
  vec3 Lm = normalize(uMoonDir);
  float moonK = uMoonValid * uMoonLit * (1.0 - day);
  vec3 moonTint = vec3(0.55, 0.66, 0.92);

  vec3 oceanCol = vec3(0.0);
  if (landMask < 0.99) {
    // ── 바다: 수심 Beer-Lambert 흡수 + 스넬 굴절 + 미세 파랑 프레넬 반사 + 산란 ──
    float depth = max(25.0, -hRaw);
    if (uBathyValid > 0.5) {
      float bv = texture2D(uBathyTex, vec2(eqU, eqV)).r;
      depth = max(10.0, 8000.0 * bv * bv);
    }

    // ── 바다 수면: 바람이 정하는 거칠기(2026-12-02) ──
    // 지구본 축척에선 파도 하나하나(수십~수백 m)가 화소보다 작음 — 보이는 것은 바람이 만든 수면 기울기 분포가 바꾸는 햇빛 반사(윤슬).
    //   고정 잡음 두 겹으로 법선을 흔들던 옛 판은 바람 · 지역과 무관하게 같은 질감이라 확대하면 뭉툭하게 티 났음.
    // 바람: 아틀라스(월별·계절별 전지구 대기 순환 + 온난화 반영) 또는 위도별 대표(무역풍 ~7 · 편서풍 ~9 · 무풍대 ~4 m/s, u = −cos 3φ 방향).
    float latDegO = latRad / RAD;
    vec3 eastE = normalize(vec3(nEarth.z, 0.0, -nEarth.x) + vec3(1e-5, 0.0, 0.0));
    vec3 northE = normalize(cross(nEarth, eastE));
    float uRep = -cos(3.0 * latRad);
    vec2 windEN = vec2(uRep, -0.25 * sign(latRad) * (1.0 - abs(uRep)));
    float windU = 3.5 + 5.5 * abs(uRep) + 2.0 * smoothstep(40.0, 55.0, -latDegO);
    if (uWindValid > 0.5) {
      vec3 wt = windAtlasAt(uCloudMonth, vec2(eqU, eqV));
      windU = wt.r * 25.0;
      windEN = (wt.gb - 0.5) * 50.0;
    }
    // 돌풍 · 잔잔한 띠(수십 km): 같은 바다 안에서도 바람이 오르내려 윤슬 속에 매끈한 띠와 거친 얼룩이 생김 — 확대했을 때의 지역 질감.
    float gust = fastLod ? 0.5 : fbm3(nEarth * 260.0 + vec3(5.3, 1.1, 7.7));
    windU = max(0.5, windU * (0.55 + 0.9 * gust));
    vec3 windCam = uEarthToCam * normalize(eastE * windEN.x + northE * windEN.y + vec3(1e-6));
    // 카메라 쪽 수면 접선 틀: 바람 방향(upwind) · 그 직각(crosswind).
    vec3 upW = normalize(windCam - nSphere * dot(windCam, nSphere) + vec3(1e-6));
    vec3 crW = cross(nSphere, upW);
    vec3 nWave = nSphere;

    // 스넬의 법칙 굴절 (공기 n=1.0 -> 해수 n=1.333)
    vec3 refrView = refract(-V, nWave, 1.0 / 1.333);
    float refrPath = 1.0 / max(0.28, abs(dot(refrView, nSphere)));

    // Beer-Lambert 스펙트럼 감쇠 (적색 빠르게 흡수, 청색 심층 투과)
    vec3 sigma = vec3(0.46, 0.125, 0.045);
    vec3 transmittance = exp(-sigma * (depth / 115.0) * refrPath);

    // 얕은 대륙붕 해저/플랑크톤 산란 -> 중층 코발트 -> 심해저 남색
    vec3 colShelfSand = vec3(0.14, 0.58, 0.62);
    vec3 colShallowScatter = vec3(0.05, 0.36, 0.52);
    vec3 colPelagic = vec3(0.018, 0.125, 0.32);
    vec3 colAbyss = vec3(0.005, 0.028, 0.09);

    // 해안 가까움(SDF)으로 얕은 바다를 칠하던 규칙 — 실제 깊이 지도가 있으면 해안선 바로 앞(약 2 화소)만 남김.
    float vecShallow = uBathyValid > 0.5 ? smoothstep(0.47, 0.498, landSdf) : smoothstep(0.32, 0.498, landSdf);
    float tCoastal = max(exp(-depth / 180.0), vecShallow * 0.72);
    float tAbyss = smoothstep(1600.0, 5200.0, depth) * (1.0 - vecShallow * 0.65);

    vec3 scatterCol = mix(colPelagic, colShallowScatter, tCoastal);
    scatterCol = mix(scatterCol, colAbyss, tAbyss);
    // 얕은 바다는 굴절 투과광(해저면 반사) 반영
    vec3 oceanBody = mix(scatterCol, colShelfSand, transmittance.r * tCoastal * 0.65);

    // 산란/일조량 (밤 바다는 깊은 심야 남색으로 가라앉혀 육지·야경과 대비)
    float oceanDiff = max(0.0, dot(nWave, L)) * day;
    float nightAmbient = mix(0.010, 0.003, nightDeep) + civilTw * 0.008;
    float oceanMoon = max(0.0, dot(nWave, Lm)) * moonK;
    vec3 litBody = oceanBody * (nightAmbient + ambTw * 0.7 + sunTint * oceanDiff * 0.98 + moonTint * oceanMoon * 0.16) + vec3(0.001, 0.003, 0.010) * (1.0 - day);

    // Schlick 프레넬 반사 (F0 = 0.02 for water)
    float cosThetaV = max(0.0, dot(nWave, V));
    float fresnel = 0.02 + 0.98 * pow(1.0 - cosThetaV, 5.0);

    // 햇빛 반사(윤슬) — Cox–Munk(1954) 깨끗한 수면: 기울기 분산 σu² = 0.00316·U(바람 방향), σc² = 0.003 + 0.00192·U(직각).
    //   반사율 R = π · F(θ) · p(ζu, ζc) / (4 μs μv cos⁴β), p = 두 방향 가우스. 화면값이 아니라 선형으로 더함(아래).
    vec3 H = normalize(L + V);
    float cosB = max(dot(nSphere, H), 1e-3);
    vec3 slopeV = (H - nSphere * cosB) / cosB;            // 이 반사를 내는 물결면의 기울기(접선)
    float zu = dot(slopeV, upW), zc = dot(slopeV, crW);
    float su2 = 0.00316 * windU + 1e-4, sc2 = 0.003 + 0.00192 * windU;
    float pSlope = exp(-0.5 * (zu * zu / su2 + zc * zc / sc2)) / (6.2832 * sqrt(su2 * sc2));
    float muS = max(dot(nSphere, L), 0.0), muV = max(dot(nSphere, V), 0.02);
    float cosRefl = max(dot(V, H), 0.0);
    float fGlint = 0.02 + 0.98 * pow(1.0 - cosRefl, 5.0);
    float rGlint = 3.14159 * fGlint * pSlope / (4.0 * max(muS, 0.02) * muV * cosB * cosB * cosB * cosB);
    vec3 glintLin = sunTint * min(rGlint * muS, 6.0) * day;
    // 달 윤슬(같은 Cox–Munk, 달 방향 · 달빛 세기)
    if (moonK > 0.002) {
      vec3 Hm = normalize(Lm + V);
      float cosBm = max(dot(nSphere, Hm), 1e-3);
      vec3 slopeM = (Hm - nSphere * cosBm) / cosBm;
      float zum = dot(slopeM, upW), zcm = dot(slopeM, crW);
      float pSlopeM = exp(-0.5 * (zum * zum / su2 + zcm * zcm / sc2)) / (6.2832 * sqrt(su2 * sc2));
      float muSm = max(dot(nSphere, Lm), 0.0);
      float fGm = 0.02 + 0.98 * pow(1.0 - max(dot(V, Hm), 0.0), 5.0);
      float rGm = 3.14159 * fGm * pSlopeM / (4.0 * max(muSm, 0.02) * muV * cosBm * cosBm * cosBm * cosBm);
      glintLin += moonTint * min(rGm * muSm, 6.0) * moonK * 0.10;
    }
    // 흰 물결(백파) 덮임 — Monahan & O'Muircheartaigh(1980) W = 3.84e−6 · U^3.41, 반사율 ~0.22(밝은 회백).
    float whitecap = clamp(3.84e-6 * pow(windU, 3.41), 0.0, 0.25);

    // 하늘/대기 프레넬 반사 — 태양이 비추는 낮쪽에서만 반사 (밤쪽은 0)
    vec3 skyReflect = vec3(0.24, 0.52, 0.86) * fresnel * (0.46 * smoothstep(0.0, 0.45, ndl));

    vec3 oceanBase = litBody * (1.0 - fresnel * 0.35 * day) + skyReflect;
    oceanBase = mix(oceanBase, vec3(0.62) * (nightAmbient + sunTint * oceanDiff), whitecap);
    // 윤슬은 선형 광량으로 더하고 화면값으로 되돌림(화면값에 그냥 더하면 넓은 약한 반사가 지나치게 밝아짐).
    oceanCol = pow(pow(max(oceanBase, vec3(0.0)), vec3(2.2)) + glintLin, vec3(1.0 / 2.2));
  }

  vec3 landCol = vec3(0.0);
  if (landMask > 0.01) {
    // ── 육지: 3D 폴리곤 지형 법선 + DEM 고해상도 기울기 + 위도/토질 기반 색상 ──
    float hLand = max(25.0, hRaw);
    float poleSafe = 1.0 - smoothstep(78.0, 86.0, absLat);
    float dStep = mix(uElevValid > 0.5 ? 0.004 : 0.012, 6.2831853 / (exp2(uLocalDemZoomBlock.x) * 256.0), locDemW);
    float hE = sampleElevAt(lonRad + dStep, latRad);
    float hW = sampleElevAt(lonRad - dStep, latRad);
    float hN = sampleElevAt(lonRad, min(1.48, latRad + dStep));
    float hS = sampleElevAt(lonRad, max(-1.48, latRad - dStep));

    // 동 · 북은 지구 기준(uEarthToCam) — 화면 위쪽을 북으로 잡던 옛 판은 지구를 돌리면 음영 방향이 틀어졌음.
    vec3 eastE0 = normalize(vec3(nEarth.z, 0.0, -nEarth.x) + vec3(1e-5, 0.0, 0.0));
    vec3 eastCam = normalize(uEarthToCam * eastE0);
    vec3 northCam = normalize(uEarthToCam * cross(nEarth, eastE0));
    float slopeE = clamp((hE - hW) / 2400.0, -1.0, 1.0) * poleSafe;
    float slopeN = clamp((hN - hS) / 2400.0, -1.0, 1.0) * poleSafe;
    float slopeMag = clamp(length(vec2(slopeE, slopeN)) * 1.4, 0.0, 1.0);

    // 실제 기울기(m/m) × 높이 과장 → 법선. 고도 지도가 없으면 옛 경험 기울기 + 메시 법선.
    vec3 nDetail = normalize(nSphere - eastCam * slopeE * 0.52 - northCam * slopeN * 0.52);
    vec3 nRelief = normalize(mix(nDetail, nMesh, 0.55 * poleSafe));
    if (uElevValid > 0.5) {
      float dM = 2.0 * dStep * 6371000.0;
      float effExag = mix(uVertExag, clamp(1.35 + pxKm0 * 1.4, 1.35, uVertExag), locDemW); float gE = (hE - hW) / (dM * max(cos(latRad), 0.05)) * effExag * poleSafe;
      float gN = (hN - hS) / dM * effExag * poleSafe;
      nRelief = normalize(nSphere - eastCam * gE - northCam * gN);
    }
    if (closeZoom > 0.001) {
      float mesoE = (mesoN - 0.5) * 0.22 + (microN - 0.5) * 0.14;
      float mesoN2 = (fineN - 0.5) * 0.16 + (microN - 0.5) * 0.12;
      nRelief = normalize(nRelief - (eastCam * mesoE + northCam * mesoN2) * closeZoom * poleSafe);
    }
    float diff = max(0.0, dot(nRelief, L)) * day;
    float nightAmbient = mix(0.022, 0.013, nightDeep) + civilTw * 0.012;

    // 지역별 토질·기후대 색상 (열대 우림 토양 / 적색 라테라이트·사막 사토 / 온대 양토 / 스텝·초원 / 한대 타이가 / 고산 암석·빙설)
    float lonDeg = lonRad / RAD;
    // 사하라·아라비아·중앙아시아·호주·미국 남서부 건조 지대 가중치
    float aridBelt = exp(-pow((absLat - 24.5) / 10.5, 2.0));
    float inlandArid = exp(-pow((absLat - 40.0) / 11.0, 2.0)) * smoothstep(35.0, 75.0, lonDeg) * (1.0 - smoothstep(105.0, 130.0, lonDeg));
    float ausArid = exp(-pow((latRad / RAD + 24.0) / 9.0, 2.0)) * smoothstep(112.0, 125.0, lonDeg) * (1.0 - smoothstep(142.0, 154.0, lonDeg));
    float wArid = clamp(max(aridBelt * (0.58 + 0.42 * detailN), max(inlandArid * 0.85, ausArid * 0.95)), 0.0, 1.0);

    vec3 colTropicalSoil = mix(vec3(0.07, 0.22, 0.09), vec3(0.15, 0.27, 0.11), detailN);
    vec3 colSandDesert   = mix(vec3(0.72, 0.58, 0.39), vec3(0.61, 0.44, 0.28), fineN);
    vec3 colRedSoil      = mix(vec3(0.62, 0.35, 0.21), vec3(0.51, 0.28, 0.18), detailN);
    vec3 colSteppeClay   = mix(vec3(0.43, 0.40, 0.24), vec3(0.33, 0.35, 0.19), fineN);
    vec3 colTemperate    = mix(vec3(0.14, 0.29, 0.15), vec3(0.24, 0.34, 0.18), detailN);
    vec3 colTaiga        = mix(vec3(0.10, 0.18, 0.13), vec3(0.19, 0.22, 0.16), detailN);
    vec3 colTundra       = mix(vec3(0.30, 0.28, 0.22), vec3(0.37, 0.34, 0.28), fineN);
    vec3 colRock         = mix(vec3(0.38, 0.35, 0.31), vec3(0.52, 0.48, 0.42), fineN);
    vec3 colSnow         = vec3(0.86, 0.90, 0.95);

    float wTemp = smoothstep(28.0, 42.0, absLat) * (1.0 - smoothstep(52.0, 64.0, absLat));
    float wTaiga = smoothstep(50.0, 62.0, absLat) * (1.0 - smoothstep(64.0, 72.0, absLat));
    float wTundra = smoothstep(61.0, 69.0, absLat);
    float wPolar = smoothstep(68.0, 77.0, absLat);

    // 적색 사토(호주/사하라 일부/고원)와 황토/모래 사막 블렌드
    vec3 aridMix = mix(colSandDesert, colRedSoil, smoothstep(0.45, 0.85, ausArid + detailN * 0.45));
    vec3 landBase = mix(colTropicalSoil, colSteppeClay, smoothstep(10.0, 22.0, absLat) * 0.55);
    landBase = mix(landBase, aridMix, wArid * 0.88);
    landBase = mix(landBase, colTemperate, wTemp * (1.0 - wArid * 0.65));
    landBase = mix(landBase, colTaiga, wTaiga);
    landBase = mix(landBase, colTundra, wTundra);

    // 연안 저지대 사질/충적토
    float coastalSand = (1.0 - smoothstep(0.0, 45.0, hLand)) * (0.25 + 0.35 * wArid);
    landBase = mix(landBase, vec3(0.58, 0.51, 0.37), coastalSand * 0.45);

    // 고원·산맥 암석 노출 (고도 + 경사도 모두 반영)
    float rockT = clamp(max(smoothstep(1250.0, 3400.0, hLand), slopeMag * 0.85), 0.0, 1.0);
    landBase = mix(landBase, colRock, rockT * 0.78);

    // 위도별 설선 및 극지 빙설 (겨울 반구는 설선이 낮아져 눈 덮인 영역이 넓어지고, 여름 반구는 설선이 높아져 원래 지표색 복원)
    float seasonSnowShift = clamp((latRad / RAD) * (uSunDeclDeg / 23.44) * 28.0, -1100.0, 1100.0);
    float snowLineMeander = (detailN - 0.5) * 620.0 + (fineN - 0.5) * 310.0 + (mesoN - 0.5) * 220.0 - slopeN * sign(latRad) * 340.0;
    float snowLine = max(450.0, 4500.0 - absLat * 48.0 + seasonSnowShift + snowLineMeander);
    float snowT = max(wPolar, smoothstep(snowLine - 380.0, snowLine + 1150.0, hLand) * (1.0 - slopeMag * 0.35));
    landBase = mix(landBase, colSnow, snowT);
    // 위성 지표 색이 있으면 위 규칙 색 대신(규칙 색은 자료가 없을 때의 대체).
    if (uAlbedoValid > 0.5) {
      vec3 alb = texture2D(uAlbedoTex, vec2(eqU, eqV)).rgb;
      // 해안: 위성 영상(2048)이 육지 SDF(4096)보다 거칠어 육지 화소가 물 색(아주 어둡고 빨강 0)을 집으면 규칙 색으로 메움 — 검은 해안 테 막음.
      float albWater = (1.0 - smoothstep(0.02, 0.06, alb.r)) * (1.0 - smoothstep(0.10, 0.16, alb.r + alb.g + alb.b));
      landBase = mix(alb, landBase, albWater);
    }
    if (closeZoom > 0.001) {
      float grain = 1.0 + ((mesoN - 0.5) * 0.16 + (microN - 0.5) * 0.11) * closeZoom * (1.0 - snowT * 0.65);
      landBase = clamp(landBase * grain, vec3(0.0), vec3(1.0));
    }

    landCol = landBase * (nightAmbient + ambTw + sunTint * diff * 0.96 + moonTint * max(0.0, dot(nRelief, Lm)) * moonK * 0.20);

    // 밤 영역 도시 불빛 (어두운 밤 배경 위로 또렷하게)
    if (uNightValid > 0.5 && day < 0.99) {
      float locNw = 0.0, locNq = sampleLocalNightAt(lonRad, latRad, locNw); float cityQ = mix(texture2D(uNightTex, vec2(eqU, eqV)).r, locNq, locNw);
      float cityL = cityQ * cityQ;
      float limbVis = smoothstep(0.05, 0.32, nz);
      landCol += vec3(1.0, 0.78, 0.42) * cityL * (1.0 - day) * limbVis * 0.98;
    }
  }

  vec3 col = mix(oceanCol, landCol, landMask);

  // ── 밤쪽 해안선(2026-12-02): 해안선 거리장(landSdf, 128 = 해안)으로 직접 — 예전에는 SVG 해안선을 '밤 반구 원'으로 잘라 덧그려 GL 낮밤 경계와 어긋나는
  //   영역에서 끊겼음. 호박색 넓은 번짐 + 크림색 가는 선, 해가 지평선 아래로 내려갈수록 · 가장자리(림)로 갈수록 옅게.
  if (uLandValid > 0.5) {
    float pxKmC = 6371.0 / max(uRadiusPx, 1.0);
    // SDF 한 화소(4096 지도 ≈ 9.8 km) = 4/255. 선 폭 ≈ 화면 1 화소(최소 3 km — 확대해도 얇은 선).
    float wS = max(pxKmC, 3.0) / 9.8 * 0.0157;
    float dC = abs(landSdf - 0.5);
    float coreC = 1.0 - smoothstep(0.0, wS * 0.8, dC);
    float haloC = 1.0 - smoothstep(0.0, wS * 2.6, dC);
    float nightC = (1.0 - smoothstep(-3.0, 5.0, sunAltDeg)) * smoothstep(0.05, 0.32, nz);
    col += (haloC * vec3(0.96, 0.62, 0.04) * 0.10 + coreC * vec3(0.99, 0.88, 0.67) * 0.30) * nightC;
  }

  // ── 절차적 전지구 구름층 (기후대 순환: ITCZ · 아열대 건조대 · 중위도 편서풍 소용돌이) ──
  if (uCloudsOn > 0.5) {
    // 구름 층 고도(2026-12-02): 시선이 구름 구면(지표 위 CLOUD_H × 높이 과장)과 만나는 점에서 구름을 읽음 → 지표보다 떠 있는 시차
    //   (가장자리로 갈수록 바깥으로 밀림). 정사영이라 화면 위치 = nSphere.xy, 구름 구면 위 z = √(Rc² − |xy|²).
    //   카메라 → 지구 좌표는 uEarthToCam 의 전치(회전 행렬).
    const float CLOUD_H_KM = 8.0;   // 구름 꼭대기 대표 높이(그림자를 드리우는 것은 꼭대기 — 층 중간 4 km 로 했던 첫 판은 시차 · 그림자 어긋남이 화소 미만)
    float Rc = 1.0 + uVertExag * CLOUD_H_KM / 6371.0;
    vec2 cloudXY = nSphere.xy;
    if (uGroundGrain > 0.5) {
      vec2 dCloudPx = eg_grainDeltaPx(0.42, 1.0);
      vec2 jXY = cloudXY + dCloudPx / max(uRadiusPx, 1.0);
      if (dot(jXY, jXY) < Rc * Rc * 0.996) cloudXY = jXY;
    }
    vec3 pcCam = normalize(vec3(cloudXY, sqrt(max(Rc * Rc - dot(cloudXY, cloudXY), 0.0))));
    vec3 nCloudE = normalize(vec3(dot(uEarthToCam[0], pcCam), dot(uEarthToCam[1], pcCam), dot(uEarthToCam[2], pcCam)));
    float latC = asin(clamp(nCloudE.y, -1.0, 1.0));
    float absLatC = abs(latC) / RAD;
    float latDeg = latC / RAD;
    // 구름 이동: 월별·계절별 전지구 2차원 대기 대순환 유선(uWindTex)을 따라 실시간 스냅샷(±24h) 또는 기후 구름이 연속 이류
    float tri = mix(abs(mod(uTimeHours, 144.0) - 72.0) - 36.0, uGlobalCloudAgeH, uGlobalCloudValid * uGlobalCloudWeight);
    float mCont = uCloudMonth;
    float mI0 = floor(mCont);
    vec3 windV = vec3(1.0, 0.0, 0.0);
    float windStr = 1.0;
    float windCurv = 0.0;
    vec3 pW = cloudStreamAdvect(nCloudE, mCont, tri, windV, windStr, windCurv);
    float cloudAlpha = 0.0, cloudThick = 1.0, cloudBump = 1.0, cloudShadow = 0.0;
    if (uCloudClimValid > 0.5 || (uGlobalCloudValid > 0.5 && uGlobalCloudWeight > 0.001)) {
      float mI = mI0, mF = mCont - mI, wPrev = 1.0 - smoothstep(0.0, 0.07, mF), wNext = smoothstep(0.93, 1.0, mF);
      float f = cloudFAt(pW, mCont, mI, wPrev, wNext);
      float pxKm = 6371.0 / max(uRadiusPx, 1.0);
      float nOctFull = clamp(log2(40030.0 / 9.5 / (2.2 * pxKm)) / log2(2.03) + 1.8, 7.0, 11.0);
      float nOct = fastLod ? min(nOctFull, 3.5) : nOctFull;
      float wC = 0.08 * clamp((7.0 - nOctFull) / 4.0, 0.0, 1.0);
      vec3 at = cloudAT(pW, windV, windStr, windCurv, nOct, f, wC);
      cloudAlpha = clamp(smoothstep(0.08, 0.88, at.x) * (0.72 + 0.28 * smoothstep(0.15, 0.70, at.y)), 0.0, 0.96);
      cloudThick = at.y;
      vec3 sunE = normalize(uSunEarth);
      float sinA = dot(sunE, nCloudE);
      if (fastLod) {
        if (uShadowOn > 0.5 && day > 0.01) cloudShadow = clamp(cloudAlpha * 0.45 * smoothstep(0.05, 0.35, sinA), 0.0, 0.45);
      } else {
        vec3 sT = sunE - nCloudE * sinA;
        float sTl = length(sT);
        if (sinA > -0.05 && sTl > 1e-4 && day > 0.01) {
          sT /= sTl;
          float cosA = sqrt(max(0.0, 1.0 - sinA * sinA)), nOctS = min(nOct, 7.0);
          if (cloudAlpha > 0.02) {
            float dKm = max(2.0 * pxKm, 4.0);
            float hHere = nOctS < nOct ? cloudAT(pW, windV, windStr, windCurv, nOctS, f, wC).z : at.z;
            vec3 wV2 = windV; float wS2 = windStr, wC2 = windCurv;
            vec3 pW2 = cloudStreamAdvect(normalize(nCloudE + sT * (dKm / 6371.0)), mCont, tri, wV2, wS2, wC2);
            vec3 at2 = cloudAT(pW2, wV2, wS2, wC2, nOctS, cloudFAt(pW2, mCont, mI, wPrev, wNext), wC);
            float slope = (at2.z - hHere) * min(uVertExag * CLOUD_H_KM, 4.5 + 0.28 * dKm) / dKm;
            float sinAe = max(sinA, 0.06);
            cloudBump = clamp((sinAe - slope * cosA) / (sqrt(1.0 + slope * slope) * sinAe), 0.42, 1.32);
          }
          if (uShadowOn > 0.5) {
            float offKm = min(CLOUD_H_KM * (1.0 + 0.15 * min(uVertExag, 6.0)) * cosA / max(sinA, 0.14), 45.0);
            vec3 wVs = windV; float wSs = windStr, wCs = windCurv;
            vec3 pGs = cloudStreamAdvect(normalize(nEarth + sT * (offKm / 6371.0)), mCont, tri, wVs, wSs, wCs);
            vec3 atS2 = cloudAT(pGs, wVs, wSs, wCs, nOctS, cloudFAt(pGs, mCont, mI, wPrev, wNext), wC);
            cloudShadow = clamp(atS2.x * (0.45 + 0.55 * atS2.y) * 1.15, 0.0, 0.72);
          }
        }
      }
    } else {
      float tearFallback = 0.5, cRaw = cloudFieldN(pW, windV, windStr, windCurv, fastLod ? 3.5 : 6.0, tearFallback);
      float itcz = exp(-pow((latDeg - uSunDeclDeg * 0.25) / 8.5, 2.0)) * 0.16;
      float subtropDry = exp(-pow((absLatC - 26.5) / 8.0, 2.0)) * 0.14, midStorm = exp(-pow((absLatC - 50.0) / 12.5, 2.0)) * 0.13;
      cloudAlpha = smoothstep(0.46, 0.78, clamp(cRaw + (tearFallback - 0.5) * 0.22 + itcz + midStorm - subtropDry, 0.0, 1.0)) * 0.88;
      cloudShadow = uShadowOn > 0.5 ? cloudAlpha * 0.55 : 0.0;
    }

    // 땅 · 바다 그림자: 직사광 몫(맑을 때 ~65 %)을 가린 구름만큼 뺌 — 하늘빛 몫은 남음.
    // 해가 낮은 가장자리(고도 ~25° 아래): 사진은 노출을 올려 땅이 붉게 밝게 찍히고 구름의 긴 그림자가 또렷이 보임 — 땅이 거의 검어 그림자가 안 읽히던 것을 보정.
    //   (구름 · 대기는 이 뒤에 따로 얹으므로 땅 · 바다만 밝아짐.)
    float lowSunGain = 1.0 + 1.65 * smoothstep(26.0, 6.0, sunAltDeg) * smoothstep(-3.0, 1.5, sunAltDeg);
    col *= lowSunGain;
    float cloudVis = clamp(uCloudReveal, 0.0, 1.0);
    // 그림자는 정지 후 서서히 드리워짐 — 바다 위에서도 그림자가 분명히 읽히도록 대비 복원.
    col *= (vec3(1.0) - cloudShadow * cloudVis * 0.85 * day * vec3(0.86, 0.78, 0.62));
    if (cloudAlpha > 0.005) {
      // (그림자는 위 — 구름이 없는 곳에도 드리우므로 이 블록 밖)

      // 구름이 받는 햇빛: 꼭대기(CLOUD_H_KM 실제 높이)에서 해 쪽 광선을 구면 기하로 적분한 투과율(sunTransmit) — 해가 지평선 아래로 처져도
      //   기하가 정함(옛 판은 지평선 처짐 2.5° 를 손으로 더했음). 지표가 어두워진 뒤에도 구름 꼭대기는 붉게 빛나다 꺼짐.
      //   색만 맞추고(높은 해 = 흰색) 밝기는 직접 투과율 · 해 받는 각(구름 옆면은 비스듬히도 받음).
      vec3 Tc = sunTintAtLod(CLOUD_H_KM, sunAltDeg, uLod);
      float cloudNdl = 0.6 + 0.4 * max(0.0, sin(radians(max(sunAltDeg + 2.9, 0.0))));
      float bump = mix(1.0, cloudBump, cloudVis);
      vec3 cloudDayCol = vec3(0.95, 0.97, 1.0) * Tc * cloudNdl * (0.80 + 0.20 * cloudThick) * bump;
      // 해가 완전히 진 뒤: 박명 하늘빛(푸른) + 아주 어두운 밤 색. 구름 아랫면 · 그늘진 쪽은 직사광 대신 이 빛.
      vec3 cloudNightCol = vec3(0.007, 0.011, 0.022) + ambTw * 0.9 + moonTint * max(0.0, dot(nSphere, Lm)) * moonK * 0.30 * (0.5 + 0.5 * cloudThick);
      vec3 cloudCol = cloudDayCol + cloudNightCol * (1.0 - clamp(max(Tc.r, Tc.g), 0.0, 1.0));
      // 이동 중(uCloudReveal=0)에는 반투명(0.32x)으로 보이고, 정지 후 서서히 하얀색·음영이 나타남
      col = mix(col, cloudCol, cloudAlpha * mix(0.32, 1.0, cloudVis));
    }
  }

  // 일식: 달 그림자가 지나는 곳은 직사광이 줄어듦(땅 · 바다 · 구름 모두 해빛을 받으므로 대기 앞에서 한 번에).
  float eclO = eclipseObsc(nEarth) * smoothstep(-0.05, 0.25, ndl);
  col *= vec3(1.0) - eclO * vec3(0.93, 0.91, 0.84);

  // ── 원반 전체 대기(2026-12-02): 수평 균질 판의 단일 산란(레일리 + 에어로졸 HG) ──
  // 우주에서 본 지구 사진의 푸른 안개 · 가장자리로 짙어짐 · 해 쪽 밝음을 물리로. 지표(구름 포함)는 시선 경로 투과율만큼 흐려지고,
  // 그 위에 경로 반사율 R = ω·P(Θ)/(4(μs+μv)) · (1 − e^(−τ(1/μs+1/μv))) × μs 를 더함(지표 색과 같은 "해 조도 1" 단위).
  // τ: 레일리 연직 광학두께(680/550/440 nm 대표) + 에어로졸(550 nm 0.06 — 맑은 바다 위, 옹스트롬 1.3). 공기 질량은 Kasten–Young(가장자리 발산 막음).
  if (uAtmos > 0.5) {
    const vec3 ATM_TAU_R = vec3(0.045, 0.097, 0.235);
    const vec3 ATM_TAU_A = vec3(0.046, 0.060, 0.080);
    const float ATM_OMEGA_A = 0.92;
    const float ATM_G_A = 0.70;
    float muV = max(nz, 0.0);
    float zV = degrees(acos(clamp(muV, 0.0, 1.0)));
    float mV = 1.0 / (muV + 0.50572 * pow(max(96.07995 - zV, 0.5), -1.6364));
    vec3 tauExt = ATM_TAU_R + ATM_TAU_A;
    vec3 tV = exp(-tauExt * mV);
    // 이 셰이더의 색은 화면값(감마 ~2.2)이라, 대기 계산(투과 곱 · 산란 더하기)만 선형으로 풀어서 하고 되돌림.
    //   화면값에 그대로 곱하면 파랑이 더 깎여 누렇게 됨(2026-12-02 첫 판).
    vec3 colLin = pow(max(col, vec3(0.0)), vec3(2.2));
    colLin *= tV;
    float muS = ndl;
    if (muS > -0.08) {
      float zS = degrees(acos(clamp(muS, -1.0, 1.0)));
      float mS = 1.0 / (max(muS, 0.0) + 0.50572 * pow(max(96.07995 - zS, 0.5), -1.6364));
      // 산란각: 빛 진행 방향(−L)과 눈으로 가는 방향(V) 사이.
      float cosT = dot(-L, V);
      float pR = 0.75 * (1.0 + cosT * cosT);
      float g2 = ATM_G_A * ATM_G_A;
      float pA = (1.0 - g2) / pow(max(1.0 + g2 - 2.0 * ATM_G_A * cosT, 1e-4), 1.5);
      vec3 wP = (ATM_TAU_R * pR + ATM_OMEGA_A * ATM_TAU_A * pA) / tauExt;
      // 1/(μs+μv) = mS·mV/(mS+mV), μs = 1/mS → R·μs = ωP/4 · mV/(mS+mV) · (1 − e^(−τ(mS+mV)))
      vec3 pathR = wP * 0.25 * (mV / (mS + mV)) * (1.0 - exp(-tauExt * (mS + mV)));
      // 다중 산란 몫(레일리 대기에서 단일 산란의 ~0.3~0.5배)을 상수로 — 하늘 화면 대기 표와 같은 계산으로 바꾸기 전 근사.
      pathR *= 1.15;
      float sunUp = smoothstep(-0.08, 0.06, muS);
      // 대기 빛의 색: 산란이 많이 일어나는 높이(~4 km)에 닿는 해빛의 색도만 — 밝기는 슬랩 식이 이미 해 쪽 경로 감쇠를 가짐(이중 감쇠 방지).
      vec3 Ta = sunTintAtLod(4.0, sunAltDeg, uLod);
      vec3 chroma = Ta / max(dot(Ta, vec3(0.3, 0.5, 0.2)), 1e-4);
      chroma = mix(chroma, vec3(1.0), smoothstep(12.0, 30.0, sunAltDeg));   // 높은 해: 흰색
      colLin += pathR * mix(vec3(1.0), clamp(chroma, vec3(0.0), vec3(4.0)), 0.85) * sunUp;
    }
    vec3 xE = colLin * uExposure;
    vec3 aces = clamp((xE * (2.51 * xE + 0.03)) / (xE * (2.43 * xE + 0.59) + 0.14), 0.0, 1.0);
    col = pow(aces, vec3(1.0 / 2.2));
  }

  // ── 우주 시점 대기 림 & 야간 산소 대기광(557.7nm Airglow) ──
  float limb = pow(1.0 - nz, 7.0);
  // 낮 쪽 파란 테는 위 원반 대기가 대신하므로 줄임(가장자리 접선 시선의 두꺼운 대기만 조금).
  vec3 rayleighRim = vec3(0.28, 0.60, 0.96) * limb * smoothstep(-1.0, 18.0, sunAltDeg) * (uAtmos > 0.5 ? 0.15 : 0.40);
  vec3 terminatorRim = vec3(0.90, 0.42, 0.16) * limb * twilightBell * 0.14;
  float airglowBand = exp(-pow((nz - 0.075) / 0.032, 2.0)) * smoothstep(-3.0, -14.0, sunAltDeg);
  vec3 airglowRim = vec3(0.16, 0.68, 0.42) * airglowBand * 0.12;
  col += rayleighRim + terminatorRim + airglowRim;
  col += auroraEmission(nEarth, sunAltDeg, nz, uTimeHours);
  if (uGroundGrain > 0.5) {
    col *= 1.0 + eg_grainCellNoise(2.3) * 0.055;
  }

  // 가장자리 안티에일리어싱 (정사영 구일 때만 가장자리 소프트 처리)
  float edgeAa = uMorph >= 0.999 ? smoothstep(0.0, 0.06, nz) : 1.0;
  gl_FragColor = vec4(col, uOpacity * edgeAa);
}
`;

/**
 * 대기 껍질(2026-12-02) — 지구 원반 바깥, 지평선 위로 떠 있는 대기의 빛(ISS 사진의 지평선 위 파란 띠).
 *   원반 셰이더는 원반 안쪽만 그려서 대기가 지표 위 ~100 km 까지 있는 것이 빠져 있었음.
 *   화소마다 접선 높이 h(km) → 그 높이를 스치는 시선의 레일리 광학두께 τt = τ연직 · √(2πR/H) · e^(−h/H)(H = 8 km),
 *   반사율 같은 단위의 빛 ω · P(Θ)/4 · (1 − e^(−τt)) — 지평선 바로 위는 파랑까지 포화돼 흰빛, 위로는 파랑만, 그 위는 사라짐.
 *   접선점이 해를 받는 쪽만 밝고, 낮밤 경계에선 해빛이 길게 지나 붉어짐. 원반과 같은 노출 · ACES · 감마.
 */
/**
 * 높이 과장(2026-12-02, 사용자 결정 B): 산 · 구름 높이 · 대기 두께를 모두 같은 배율로 — 실제 비율(에베레스트 0.14 % R)은 지구본에서 1 화소도 안 돼
 * 입체감이 없고, 산만 17 배로 솟던 옛 판은 산이 대기 껍질(110 km)을 뚫었음. 같은 배율이면 서로 어긋나지 않음.
 */
export const SHELL_TOP_KM = GLOBE_ATMOS_KM * GLOBE_VERT_EXAG;
export const SHELL_VERT = /* glsl */ `
varying vec2 vLocal;
void main() {
  vLocal = position.xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;
export const SHELL_FRAG = /* glsl */ `
${SUN_TRANSMIT_GLSL}
precision highp float;
varying vec2 vLocal;
uniform vec3 uSunDir;
uniform float uOpacity;
uniform float uExposure;
uniform float uMorph;
uniform float uGroundGrain;
uniform float uGroundGrainCell;
float shellGrainNoise() {
  if (uGroundGrain < 0.5) return 0.0;
  float cs = max(1.0, uGroundGrainCell);
  vec2 cell = floor(gl_FragCoord.xy / cs);
  vec3 p3 = fract(vec3(cell.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z) - 0.5;
}
void main() {
  float rho = length(vLocal);
  float hKm = (rho - 1.0) * 6371.0;
  if (hKm < -20.0 || hKm > ${SHELL_TOP_KM.toFixed(1)}) discard;
  hKm = max(hKm, 0.0) / ${GLOBE_VERT_EXAG.toFixed(1)};   // 화면 높이(과장) → 실제 높이
  const vec3 TAU_R = vec3(0.045, 0.097, 0.235);
  const float H_R = 8.0;
  // 접선 경로: 연직 두께 × √(2πR/H) ≈ 70 배.
  vec3 tauT = TAU_R * 70.0 * exp(-hKm / H_R);
  vec3 L = normalize(uSunDir);
  vec3 nT = normalize(vec3(vLocal, 0.0));            // 접선점의 바깥 방향
  float sunCos = dot(nT, L);
  // 그 높이에서 해가 지평선 아래로 처지는 각만큼 더 늦게까지 받음(√(2h/R)).
  float dip = sqrt(2.0 * hKm / 6371.0);
  float lit = 1.0;   // 가려짐은 sunTransmit 의 지구 그림자가 정함
  // 해빛이 접선점까지 오며 지나는 공기(낮은 해일수록 김) → 붉어짐.
  float zS = degrees(acos(clamp(sunCos, -1.0, 1.0)));
  float mS = 1.0 / (max(sunCos, 0.0) + 0.50572 * pow(max(96.07995 - zS, 0.5), -1.6364));
  vec3 sunT = sunTransmit(hKm, degrees(asin(clamp(sunCos, -1.0, 1.0))));
  float cosT = -L.z;                                  // 빛 진행(−L)과 눈 쪽(+z) 사이
  float pR = 0.75 * (1.0 + cosT * cosT);
  vec3 lin = pR * 0.25 * (1.0 - exp(-tauT)) * sunT * lit;
  // 대기광(557.7 nm 산소, ~95 km 띠): 해가 완전히 진 쪽 지평선 위의 녹색 띠. 접선 경로가 길어 지평선에서 보임.
  float nightL = 1.0 - smoothstep(-0.30, -0.10, sunCos);
  float agBand = exp(-pow((hKm - 92.0) / 10.5, 2.0)) * nightL;
  lin += vec3(0.07, 0.50, 0.19) * agBand * 0.15;
  // 반태양 박명호(지구 그림자 쐐기): 경계 너머 ~25° 까지, 그림자 위쪽은 다중 산란된 분홍 띠 · 아래쪽은 짙은 푸른 그늘.
  float psiDeg = degrees(asin(clamp(-sunCos, 0.0, 1.0)));
  float wedge = exp(-psiDeg / 9.0) * smoothstep(0.02, -0.02, sunCos);
  float pinkProf = smoothstep(8.0, 40.0, hKm) * (1.0 - smoothstep(55.0, 100.0, hKm));
  float blueProf = 1.0 - smoothstep(0.0, 28.0, hKm);
  lin += wedge * (1.0 - exp(-tauT.g * 1.5)) * (vec3(0.95, 0.45, 0.58) * 0.10 * pinkProf + vec3(0.10, 0.20, 0.55) * 0.12 * blueProf);
  if (uGroundGrain > 0.5) lin *= 1.0 + shellGrainNoise() * 0.06;
  vec3 xE = lin * uExposure;
  vec3 aces = clamp((xE * (2.51 * xE + 0.03)) / (xE * (2.43 * xE + 0.59) + 0.14), 0.0, 1.0);
  // 원반은 가장자리 ~11 km 를 투명해지게 그림(edgeAa) — 껍질을 안쪽 20 km 까지 깔아 그 틈(어두운 실선)을 메움.
  float edge = smoothstep(-20.0, -12.0, (rho - 1.0) * 6371.0);
  gl_FragColor = vec4(pow(aces, vec3(1.0 / 2.2)) * edge * uOpacity * smoothstep(0.5, 0.95, uMorph), 1.0);
}
`;
