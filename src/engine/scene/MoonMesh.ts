/**
 * MoonMesh.ts
 *
 * 달의 실제 물리 각반지름(0.259°, 시직경 ~0.518°)으로 카메라 화각과 1:1 일치시키며,
 * 태양→달 실제 3D 방향 벡터 투영 · Lommel-Seeliger 구면 산란 · 3D 구면 바다/분화구 질감 ·
 * AdditiveBlending 기반 대기 투과/지구조(Earthshine)를 적용합니다.
 */
import * as THREE from 'three';
import { getMoonPosition, getSunPosition } from '../../utils/astronomy/celestial';
import { getMoonPositionPrecise, moonOpticalLibrationDeg } from '../../utils/astronomy/moonPosition';
import { beamAtAltitude, type AtmosphereParams } from '../../utils/weather/atmosphere';
import { seaHorizonDipDeg } from '../../utils/earth';

/** 태양(0.267°)과 동일한 순수 각반지름 기준(실제 평균 각반지름 0.259°, 시직경 ~0.518°) */
export const MOON_ANGULAR_RADIUS_DEG = 0.259;
const MOON_DISTANCE = 490;
const SUN_DISTANCE_KM = 149_598_000;
const MOON_MEAN_DIST_KM = 384_400;
const MOON_RADIUS_KM = 1737.4;
const EARTH_RADIUS_KM = 6378.14;
const SUN_RADIUS_KM = 696_340;

const VERT = `
varying vec2 vUv;
varying vec4 vClip;
void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  wp.xyz += cameraPosition;
  gl_Position = projectionMatrix * viewMatrix * wp;
  vClip = gl_Position;
}
`;

const FRAG = `
precision highp float;

uniform vec3  uLightDir;      // 달 원반 로컬 좌표 기준 달→태양 단위벡터 (+X=오른쪽, +Y=위, +Z=관측자 쪽)
uniform vec3  uColorBright;   // 대기 투과·고도 반영 햇빛 면 색 (Additive)
uniform vec3  uEarthshine;    // 밤 하늘 어두운 면 은은한 지구반사광 (낮에는 0)
uniform float uEdgeSoft;      // 가장자리 안티앨리어싱 폭
uniform float uParallactic;   // 시차각(rad) — 천정 기준 달 북극 회전
uniform vec2  uLibration;     // 광학 칭동(rad) — x=경도 l′, y=위도 b′
uniform vec2  uEclipseCenter; // 달 원반 단위(반지름=1) 지구 본영 중심 오프셋
uniform vec3  uEclipseRadii;  // x=본영 반지름, y=반영 반지름, z=월식 근접 활성(0/1)
uniform sampler2D uMoonTex;   // NASA LRO 달 앞면 바이너리 (RGB=LROC 알베도, A=LOLA 고도)
uniform float uMoonTexOn;
uniform float uMoonLonScale;  // 1.0 / lonSpanRad (앞면 크롭 215.86° 또는 전구 360°)
uniform sampler2D uCloudAlphaTex;
uniform float uCloudAlphaOn;
varying vec2  vUv;
varying vec4  vClip;

float hash3(vec3 p) {
  p = fract(p * vec3(443.897, 441.423, 437.195));
  p += dot(p, p.yzx + 19.19);
  return fract((p.x + p.y) * p.z);
}

vec3 hash33(vec3 p) {
  vec3 q = vec3(
    dot(p, vec3(127.1, 311.7, 74.7)),
    dot(p, vec3(269.5, 183.3, 246.1)),
    dot(p, vec3(113.5, 271.9, 124.6))
  );
  return fract(sin(q) * 43758.5453123);
}

float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash3(i);
  float n100 = hash3(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash3(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash3(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash3(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash3(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash3(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash3(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);
  return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);
}

float fbm3(vec3 p) {
  float s = 0.0;
  float a = 0.5;
  for (int k = 0; k < 4; k++) {
    s += a * noise3(p);
    p = p * 2.07 + vec3(1.3, 2.1, 0.7);
    a *= 0.5;
  }
  return s;
}

// 3D 구면 심리스 2x2x2 격자 기반 원형 크레이터 (림 + 오목한 사발 + 중앙봉)
float craterLayer(vec3 p, float scale, float depth, float hasPeak) {
  vec3 sp = p * scale;
  vec3 base = floor(sp - 0.5);
  float acc = 0.0;
  for (int ix = 0; ix <= 1; ix++) {
    for (int iy = 0; iy <= 1; iy++) {
      for (int iz = 0; iz <= 1; iz++) {
        vec3 cell = base + vec3(float(ix), float(iy), float(iz));
        vec3 h = hash33(cell);
        vec3 center = cell + vec3(0.26) + h * 0.48;
        float r = 0.24 + 0.28 * hash3(cell + 17.3);
        float d = length(sp - center) / r;
        if (d < 1.45) {
          // 오목한 사발 (d < 1) + 바깥 림 융기 (d ~ 0.92..1.35)
          float bowl = -depth * (1.0 - smoothstep(0.0, 0.96, d * d));
          float rim = depth * 0.42 * exp(-pow((d - 0.96) / 0.16, 2.0));
          float peak = hasPeak * depth * 0.36 * exp(-pow(d / 0.17, 2.0));
          acc += bowl + rim + peak;
        }
      }
    }
  }
  return acc;
}

// 개별 원형 크레이터 (지정 위치·반경·깊이)
float singleCrater(vec3 n, vec3 center, float rad, float depth, float hasPeak) {
  float d = length(n - center) / rad;
  if (d > 1.5) return 0.0;
  float bowl = -depth * (1.0 - smoothstep(0.0, 0.96, d * d));
  float rim = depth * 0.45 * exp(-pow((d - 0.96) / 0.15, 2.0));
  float peak = hasPeak * depth * 0.38 * exp(-pow(d / 0.16, 2.0));
  return bowl + rim + peak;
}

// 방사형 분출 광조 (Tycho, Copernicus 등)
float ejectaRays(vec3 n, vec3 c, float rad, float strength) {
  vec3 d = n - c * dot(n, c);
  float dist = length(n - c);
  if (dist > rad || dot(n, c) < 0.0) return 0.0;
  vec3 u = normalize(cross(abs(c.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0), c));
  vec3 v = cross(c, u);
  float ang = atan(dot(d, v), dot(d, u));
  float rayNoise = 0.5 + 0.5 * sin(ang * 11.0 + noise3(n * 18.0) * 3.2) * cos(ang * 7.0 - 1.1);
  float streaks = smoothstep(0.45, 0.92, rayNoise);
  float falloff = (1.0 - smoothstep(0.03, rad, dist)) * smoothstep(0.015, 0.07, dist);
  float halo = 1.0 - smoothstep(0.0, 0.085, dist);
  return strength * (halo * 0.85 + streaks * falloff * 0.65);
}

// 실제 달 앞면(Nearside) 바다(Mare) 분포와 다중 크기 크레이터 지형
// x: 반사율(albedo), y: 지형 높이(height)
vec2 lunarSurface(vec3 n) {
  vec3 w = vec3(
    fbm3(n * 4.2 + vec3(1.1, 2.3, 0.7)) - 0.5,
    fbm3(n * 4.2 + vec3(5.2, 1.4, 3.8)) - 0.5,
    fbm3(n * 4.2 + vec3(2.9, 6.1, 4.3)) - 0.5
  );
  vec3 nw = normalize(n + w * 0.11);

  // 주요 달의 바다 위치 (월면 경도·위도 근사 단위벡터)
  float m = 0.0;
  // 비의 바다 (Mare Imbrium)
  m = max(m, 1.0 - smoothstep(0.18, 0.34, length(nw - normalize(vec3(-0.23,  0.54,  0.81)))));
  // 평온의 바다 (Mare Serenitatis)
  m = max(m, 1.0 - smoothstep(0.12, 0.24, length(nw - normalize(vec3( 0.27,  0.47,  0.84)))));
  // 고요의 바다 (Mare Tranquillitatis)
  m = max(m, 1.0 - smoothstep(0.13, 0.26, length(nw - normalize(vec3( 0.51,  0.15,  0.85)))));
  // 위난의 바다 (Mare Crisium — 동쪽 독립 타원)
  vec3 dCris = nw - normalize(vec3(0.82, 0.29, 0.49));
  m = max(m, 1.0 - smoothstep(0.08, 0.15, length(dCris * vec3(1.15, 0.92, 1.0))));
  // 풍요의 바다 (Mare Fecunditatis)
  m = max(m, 1.0 - smoothstep(0.11, 0.23, length(nw - normalize(vec3( 0.77, -0.14,  0.62)))));
  // 감로의 바다 (Mare Nectaris)
  m = max(m, 1.0 - smoothstep(0.08, 0.16, length(nw - normalize(vec3( 0.55, -0.26,  0.79)))));
  // 폭풍의 대양 (Oceanus Procellarum — 서쪽 광역)
  m = max(m, (1.0 - smoothstep(0.22, 0.44, length(nw - normalize(vec3(-0.63,  0.31,  0.71))))) * 0.92);
  m = max(m, (1.0 - smoothstep(0.16, 0.34, length(nw - normalize(vec3(-0.61, -0.09,  0.79))))) * 0.85);
  // 구름의 바다 & 습기의 바다 (Mare Nubium / Humorum)
  m = max(m, (1.0 - smoothstep(0.12, 0.24, length(nw - normalize(vec3(-0.27, -0.36,  0.89))))) * 0.86);
  m = max(m, (1.0 - smoothstep(0.08, 0.17, length(nw - normalize(vec3(-0.56, -0.41,  0.72))))) * 0.90);
  // 추위의 바다 (Mare Frigoris — 북쪽 띠)
  vec3 dFrig = nw - normalize(vec3(-0.04, 0.83, 0.56));
  m = max(m, (1.0 - smoothstep(0.07, 0.16, length(dFrig * vec3(0.42, 1.45, 1.0)))) * 0.78);

  float mareTex = fbm3(n * 10.5 + vec3(2.1, 4.3, 1.7));
  float fine = fbm3(n * 24.0 + vec3(3.1, 1.7, 2.4));
  float mare = clamp(m * (0.78 + 0.32 * mareTex), 0.0, 1.0);

  // 대표 실제 크레이터 (Tycho, Copernicus, Kepler, Aristarchus, Plato)
  vec3 cTycho = normalize(vec3(-0.14, -0.68, 0.72));
  vec3 cCop   = normalize(vec3(-0.34,  0.17, 0.92));
  vec3 cKep   = normalize(vec3(-0.61,  0.14, 0.78));
  vec3 cArist = normalize(vec3(-0.67,  0.41, 0.62));
  vec3 cPlato = normalize(vec3(-0.10,  0.78, 0.62));

  float hCrater = 0.0;
  hCrater += singleCrater(n, cTycho, 0.055, 0.55, 1.0);
  hCrater += singleCrater(n, cCop,   0.060, 0.52, 1.0);
  hCrater += singleCrater(n, cKep,   0.032, 0.40, 0.5);
  hCrater += singleCrater(n, cPlato, 0.058, 0.48, 0.0);
  // 다중 스케일 절차적 크레이터 (대형 분지 + 중형 + 미세 크레이터, 고지대에 더 조밀)
  float highlandMask = 1.0 - 0.55 * mare;
  hCrater += craterLayer(n + vec3(0.3, -0.2, 0.5), 7.5,  0.34, 0.8) * highlandMask;
  hCrater += craterLayer(n + vec3(1.7,  2.1, 0.9), 16.0, 0.24, 0.3) * (0.65 + 0.35 * highlandMask);
  hCrater += craterLayer(n + vec3(4.1, -3.3, 2.2), 38.0, 0.14, 0.0);

  float rays = 0.0;
  rays += ejectaRays(n, cTycho, 0.78, 0.38);
  rays += ejectaRays(n, cCop,   0.46, 0.32);
  rays += ejectaRays(n, cKep,   0.26, 0.22);
  rays += (1.0 - smoothstep(0.0, 0.045, length(n - cArist))) * 0.35;

  float platoDark = 1.0 - 0.28 * (1.0 - smoothstep(0.02, 0.048, length(n - cPlato)));
  float highlandAlb = 0.94 + 0.16 * fine;
  float mareAlb = 0.46 + 0.14 * mareTex;
  float albedo = mix(highlandAlb, mareAlb, mare) * platoDark * (0.94 + 0.14 * hCrater) + rays;
  albedo = clamp(albedo, 0.34, 1.25);

  float height = (1.0 - mare) * 0.38 + (fine - 0.5) * 0.14 + hCrater * 0.65;
  return vec2(albedo, height);
}

// NASA LRO 정방형 텍스처 샘플 (RGB=LROC 실제 광물 알베도, A=LOLA 정규화 고도)
vec4 sampleLunarMap(vec3 sn) {
  float lon = atan(sn.x, sn.z);
  float lat = asin(clamp(sn.y, -1.0, 1.0));
  vec2 uv = vec2(clamp(0.5 + lon * uMoonLonScale, 0.0, 1.0), 0.5 - lat / 3.14159265);
  vec4 t = texture2D(uMoonTex, uv);
  vec3 alb = clamp(t.rgb * 1.48, vec3(0.28), vec3(1.30));
  float h = clamp((t.a - 0.12549) / 0.87451, 0.0, 1.0);
  return vec4(alb, h);
}

float sampleLunarHeight(vec3 sn) {
  if (uMoonTexOn > 0.5) {
    return sampleLunarMap(sn).a + (fbm3(sn * 48.0) - 0.5) * 0.045;
  }
  return lunarSurface(sn).y;
}

vec3 applyLibration(vec3 v, vec2 lib) {
  float cb = cos(lib.y), sb = sin(lib.y);
  vec3 v1 = vec3(v.x, v.y * cb + v.z * sb, -v.y * sb + v.z * cb);
  float cl = cos(lib.x), sl = sin(lib.x);
  return vec3(v1.x * cl + v1.z * sl, v1.y, -v1.x * sl + v1.z * cl);
}

void main() {
  vec2 st = (vUv - 0.5) * 2.0;
  float r2 = dot(st, st);
  if (r2 > 1.0) discard;

  float d = sqrt(r2);
  float z = sqrt(max(0.0, 1.0 - r2));
  vec3 viewN = vec3(st.x, st.y, z);
  vec3 L = normalize(uLightDir);

  // 시차각 + 광학 칭동 회전 적용 (월면 고정 좌표 sN, sL)
  float cp = cos(uParallactic);
  float sp = sin(uParallactic);
  vec3 pN = vec3(viewN.x * cp - viewN.y * sp, viewN.x * sp + viewN.y * cp, viewN.z);
  vec3 pL = vec3(L.x * cp - L.y * sp, L.x * sp + L.y * cp, L.z);
  vec3 normal = applyLibration(pN, uLibration);
  vec3 mL = applyLibration(pL, uLibration);

  // 실제 NASA LRO 알베도·LOLA 고도 (로드 전에는 절차적 지형으로 무깜빡임 폴백)
  vec3 surfAlb;
  float surfH;
  if (uMoonTexOn > 0.5) {
    vec4 lm = sampleLunarMap(normal);
    surfAlb = lm.rgb;
    surfH = lm.a + (fbm3(normal * 48.0) - 0.5) * 0.045;
  } else {
    vec2 surf = lunarSurface(normal);
    surfAlb = vec3(surf.x);
    surfH = surf.y;
  }

  // 고해상도 구면 접평면 법선 요철 (줌인 시 LOLA 크레이터·산맥 경사 음영)
  float eps = uMoonTexOn > 0.5 ? 0.0052 : 0.0045;
  vec3 tx = normalize(cross(abs(normal.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0), normal));
  vec3 ty = cross(normal, tx);
  float hX = sampleLunarHeight(normalize(normal + tx * eps)) - surfH;
  float hY = sampleLunarHeight(normalize(normal + ty * eps)) - surfH;
  float bumpScale = uMoonTexOn > 0.5 ? 0.042 : 0.032;
  vec3 bumpedN = normalize(normal - (tx * (hX / eps) + ty * (hY / eps)) * bumpScale);

  // 태양 방향 크레이터 자체 그림자 (4-step 높이장 레이마칭, 터미네이터 부근 극대화)
  vec3 lTan = mL - normal * dot(mL, normal);
  float lTanLen = length(lTan);
  float selfShadow = 1.0;
  float sinElev = max(0.0, dot(normal, mL));
  if (lTanLen > 1e-4 && sinElev > 0.0 && sinElev < 0.72) {
    vec3 lDirT = lTan / lTanLen;
    float raySlope = sinElev / lTanLen;
    float maxOcc = 0.0;
    float hGain = uMoonTexOn > 0.5 ? 0.072 : 0.055;
    for (int s = 1; s <= 4; s++) {
      float stepDist = float(s) * 0.011;
      float hAhead = sampleLunarHeight(normalize(normal + lDirT * stepDist));
      float occ = (hAhead - surfH) * hGain - raySlope * stepDist;
      maxOcc = max(maxOcc, occ);
    }
    selfShadow = 1.0 - smoothstep(0.0, 0.006, maxOcc) * 0.90;
  }

  // 달 레골리스 Lommel-Seeliger + Hapke 충효과(Opposition Surge)
  float cosI0 = dot(normal, mL);
  float cosI = max(0.0, dot(bumpedN, mL));
  float cosE = max(0.04, viewN.z);
  float termMask = smoothstep(-0.04, 0.055, cosI0);
  float lommel = (2.0 * cosI) / (cosI + cosE + 0.07);
  float opp = 0.80 + 0.24 * smoothstep(0.55, 1.0, max(0.0, L.z));
  float lit = clamp(lommel * opp * termMask * selfShadow, 0.0, 1.22);

  // 월식 지구 그림자 원뿔 투영 (반영 감광 + 본영 구릿빛 블러드문)
  vec3 eclipseTint = vec3(1.0);
  if (uEclipseRadii.z > 0.5) {
    float eDist = length(st - uEclipseCenter);
    float rUmb = uEclipseRadii.x;
    float rPen = uEclipseRadii.y;
    float pen = smoothstep(rUmb, rPen, eDist);
    float umb = 1.0 - smoothstep(rUmb - 0.11, rUmb + 0.11, eDist);
    float core = 0.42 + 0.58 * clamp(eDist / max(rUmb, 0.1), 0.0, 1.0);
    vec3 bloodMoon = vec3(0.115, 0.028, 0.008) * core;
    eclipseTint = mix(vec3(mix(0.42, 1.0, pen)), bloodMoon, umb);
  }

  // 볼륨 하늘의 구름·지형·건물 불투명도(uCloudAlphaTex.a)에 의한 차폐: 달이 구름이나 지형·건물 앞으로 뚫고 나오지 않게 가립니다.
  float T = 1.0;
  if (uCloudAlphaOn > 0.5) {
    vec2 suv = vClip.xy / max(abs(vClip.w), 1e-5) * 0.5 + 0.5;
    T = clamp(1.0 - texture2D(uCloudAlphaTex, suv).a, 0.0, 1.0);
  }
  if (T <= 0.005) discard;

  // 외곽 가장자리 미세 감쇠 + 부드러운 안티앨리어싱
  float limb = 0.90 + 0.10 * cosE;
  float alpha = smoothstep(1.0, max(0.84, 1.0 - uEdgeSoft), d) * T;

  vec3 bright = uColorBright * surfAlb * lit * limb * eclipseTint;
  float esAlb = dot(surfAlb, vec3(0.299, 0.587, 0.114));
  vec3 dark = uEarthshine * (0.72 + 0.28 * esAlb) * (1.0 - clamp(lit * 1.2, 0.0, 1.0));
  vec3 finalCol = (bright + dark) * alpha;

  gl_FragColor = vec4(finalCol, 1.0);
}
`;

export interface MoonHandle {
  group: THREE.Group;
  material: THREE.ShaderMaterial;
  dispose: () => void;
}

export interface MoonUpdateOptions {
  atmosphere?: AtmosphereParams;
  sunAltDeg?: number;
  fovDeg?: number;
}

/**
 * 실제 3D 태양·달 위치로 달 원반 로컬 기저(+X=화면 오른쪽, +Y=위, +Z=관측자 쪽) 기준 달→태양 단위벡터 계산
 */
export function computeMoonLocalLightDir(
  date: Date,
  lat: number,
  lng: number,
  precomputedMoonPos?: { azimuth: number; altitude: number; distanceKm?: number },
): THREE.Vector3 {
  const mp: { azimuth: number; altitude: number; distanceKm?: number } =
    precomputedMoonPos ?? getMoonPosition(date, lat, lng);
  const sp = getSunPosition(date, lat, lng);

  const mAlt = (mp.altitude * Math.PI) / 180;
  const mAz = (mp.azimuth * Math.PI) / 180;
  const moonDir = new THREE.Vector3(
    Math.cos(mAlt) * Math.sin(mAz),
    Math.sin(mAlt),
    -Math.cos(mAlt) * Math.cos(mAz),
  ).normalize();

  const sAlt = (sp.altitude * Math.PI) / 180;
  const sAz = (sp.azimuth * Math.PI) / 180;
  const sunDir = new THREE.Vector3(
    Math.cos(sAlt) * Math.sin(sAz),
    Math.sin(sAlt),
    -Math.cos(sAlt) * Math.cos(sAz),
  ).normalize();

  const parallax = (mp.distanceKm ?? 384_400) / SUN_DISTANCE_KM;
  const moonToSun = sunDir.addScaledVector(moonDir, -parallax).normalize();

  // group.lookAt(0, 0, 0) 와 동일한 원반 로컬 기저 (+Z=관측자 쪽, +X=오른쪽, +Y=위)
  const front = moonDir.clone().negate();
  const worldUp = Math.hypot(moonDir.x, moonDir.z) > 1e-5
    ? new THREE.Vector3(0, 1, 0)
    : new THREE.Vector3(0, 0, -1);
  const right = new THREE.Vector3().crossVectors(worldUp, front).normalize();
  const upDisk = new THREE.Vector3().crossVectors(front, right).normalize();

  return new THREE.Vector3(
    moonToSun.dot(right),
    moonToSun.dot(upDisk),
    moonToSun.dot(front),
  ).normalize();
}

/**
 * 3D 스카이씬 달 메쉬 및 위상 셰이더 생성
 */
export function createMoonGroup(): MoonHandle {
  const group = new THREE.Group();
  group.name = 'moonGroup';

  // 순수 각반지름(0.259°) 기반 기하 크기 (화면 비율 배율 없음)
  const radius = MOON_DISTANCE * Math.tan((MOON_ANGULAR_RADIUS_DEG * Math.PI) / 180);
  const moonGeo = new THREE.PlaneGeometry(radius * 2, radius * 2);

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uLightDir: { value: new THREE.Vector3(0, 0, 1) },
      uColorBright: { value: new THREE.Color(0xf4f3ef) },
      uEarthshine: { value: new THREE.Color(0x090f1d) },
      uEdgeSoft: { value: 0.08 },
      uParallactic: { value: 0 },
      uLibration: { value: new THREE.Vector2(0, 0) },
      uEclipseCenter: { value: new THREE.Vector2(10, 10) },
      uEclipseRadii: { value: new THREE.Vector3(2.6, 4.7, 0) },
      uMoonTex: { value: null },
      uMoonTexOn: { value: 0 },
      uMoonLonScale: { value: 1 / (2 * Math.PI) },
      uCloudAlphaTex: { value: null },
      uCloudAlphaOn: { value: 0 },
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
  });

  const moonMesh = new THREE.Mesh(moonGeo, material);
  moonMesh.name = 'moonDisk';
  // 지면(-0.45) 및 지형(-0.48)보다 뒤에 그려져 일출/월몰 시 지형 뒤로 가려지도록 설정
  moonMesh.renderOrder = -0.55;
  moonMesh.frustumCulled = false;
  group.add(moonMesh);

  return {
    group,
    material,
    dispose: () => {
      const tex = material.uniforms.uMoonTex.value as THREE.Texture | null;
      tex?.dispose();
      moonGeo.dispose();
      material.dispose();
    },
  };
}

/**
 * 실시간 달 위치 · 3D 태양 기준 위상 · 대기 소광 색 갱신
 */
export function updateMoonPosition(
  moonHandle: MoonHandle,
  date: Date,
  lat: number,
  lng: number,
  fovDegOrOpts?: number | MoonUpdateOptions,
  optsMaybe?: MoonUpdateOptions,
): void {
  const { group, material } = moonHandle;
  const opts: MoonUpdateOptions | undefined =
    typeof fovDegOrOpts === 'object' ? fovDegOrOpts : optsMaybe;
  const fovDeg = typeof fovDegOrOpts === 'number' ? fovDegOrOpts : opts?.fovDeg;

  const elevM = opts?.atmosphere?.observerElevM ?? 0;
  const horizonDipDeg = seaHorizonDipDeg(elevM);
  const rawPos = getMoonPositionPrecise(date, lat, lng, elevM);
  const moonAltDeg = (rawPos.altitude * 180) / Math.PI;
  const moonAzDeg = (rawPos.azimuth * 180) / Math.PI + 180;

  const altRad = rawPos.altitude;
  const azRad = (moonAzDeg * Math.PI) / 180;

  // 3D 구면 좌표계 변환 (Y=up, -Z=North, X=East)
  const x = MOON_DISTANCE * Math.cos(altRad) * Math.sin(azRad);
  const y = MOON_DISTANCE * Math.sin(altRad);
  const z = -MOON_DISTANCE * Math.cos(altRad) * Math.cos(azRad);

  group.position.set(x, y, z);
  group.lookAt(0, 0, 0);
  // 실제 지구-달 거리에 따른 겉보기 시직경 변화 (근지점 슈퍼문 ~1.08× ↔ 원지점 미니문 ~0.95×)
  const distKm = Math.max(350_000, Math.min(415_000, rawPos.distance || MOON_MEAN_DIST_KM));
  group.scale.setScalar(MOON_MEAN_DIST_KM / distKm);

  // 달 원반(-4.5° 이하, 고도 상승 시 수평선 낙차 감안) 완전히 지평선 아래로 내려가면 숨김
  group.visible = moonAltDeg > -4.5;

  const localLight = computeMoonLocalLightDir(date, lat, lng, {
    azimuth: moonAzDeg,
    altitude: moonAltDeg,
    distanceKm: distKm,
  });
  (material.uniforms.uLightDir.value as THREE.Vector3).copy(localLight);
  material.uniforms.uParallactic.value = Number.isFinite(rawPos.parallacticAngle) ? rawPos.parallacticAngle : 0;

  // 광학 칭동(Meeus Ch. 53)
  const lib = moonOpticalLibrationDeg(date);
  (material.uniforms.uLibration.value as THREE.Vector2).set((lib.lonDeg * Math.PI) / 180, (lib.latDeg * Math.PI) / 180);

  // 월식 지구 본영·반영 원뿔 투영 (대태양점 8° 이내에서만 활성)
  const eRadii = material.uniforms.uEclipseRadii.value as THREE.Vector3;
  if (localLight.z > 0.988) {
    const sp = getSunPosition(date, lat, lng);
    const mAltR = (moonAltDeg * Math.PI) / 180, mAzR = (moonAzDeg * Math.PI) / 180;
    const sAltR = (sp.altitude * Math.PI) / 180, sAzR = (sp.azimuth * Math.PI) / 180;
    const mDir = new THREE.Vector3(Math.cos(mAltR) * Math.sin(mAzR), Math.sin(mAltR), -Math.cos(mAltR) * Math.cos(mAzR));
    const shAxis = new THREE.Vector3(-Math.cos(sAltR) * Math.sin(sAzR), -Math.sin(sAltR), Math.cos(sAltR) * Math.cos(sAzR));
    const cosA = mDir.dot(shAxis);
    if (cosA > 0.99) {
      const front = mDir.clone().negate();
      const wUp = Math.hypot(mDir.x, mDir.z) > 1e-5 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, -1);
      const right = new THREE.Vector3().crossVectors(wUp, front).normalize();
      const upDisk = new THREE.Vector3().crossVectors(front, right).normalize();
      const offKm = shAxis.clone().multiplyScalar(distKm * cosA).addScaledVector(mDir, -distKm);
      (material.uniforms.uEclipseCenter.value as THREE.Vector2).set(offKm.dot(right) / MOON_RADIUS_KM, offKm.dot(upDisk) / MOON_RADIUS_KM);
      const rUmb = ((EARTH_RADIUS_KM - distKm * ((SUN_RADIUS_KM - EARTH_RADIUS_KM) / SUN_DISTANCE_KM)) * 1.02) / MOON_RADIUS_KM;
      const rPen = ((EARTH_RADIUS_KM + distKm * ((SUN_RADIUS_KM + EARTH_RADIUS_KM) / SUN_DISTANCE_KM)) * 1.02) / MOON_RADIUS_KM;
      eRadii.set(Math.max(0.5, rUmb), Math.max(1.5, rPen), 1);
    } else {
      eRadii.z = 0;
    }
  } else {
    eRadii.z = 0;
  }

  // FOV 에 맞춘 미세 가장자리 안티앨리어싱 폭 (고배율 줌에서는 선명한 원반 경계 유지)
  if (fovDeg != null && Number.isFinite(fovDeg)) {
    material.uniforms.uEdgeSoft.value = Math.min(0.14, Math.max(0.008, (fovDeg / 67) * 0.06));
  }

  // 대기 투과 색(월출/월몰 주황~고고도 은백) 및 낮/밤 지구조(Earthshine) 조절
  const brightCol = material.uniforms.uColorBright.value as THREE.Color;
  if (opts?.atmosphere) {
    const beamM = beamAtAltitude(moonAltDeg + horizonDipDeg, 0, opts.atmosphere);
    const mMax = Math.max(beamM.r, beamM.g, beamM.b, 1e-6);
    const tintR = beamM.r / mMax;
    const tintG = beamM.g / mMax;
    const tintB = beamM.b / mMax;
    const atten =
      Math.min(1, 0.34 + 0.66 * Math.pow(Math.min(1, mMax / 0.75), 0.5)) *
      Math.min(1, Math.max(0, (moonAltDeg + horizonDipDeg + 0.35) / 0.9));
    // 달 자체 고유 반사색(중성 은백)과 대기 투과 색 결합
    brightCol.setRGB(
      0.97 * (0.25 + 0.75 * tintR) * atten,
      0.96 * (0.22 + 0.78 * tintG) * atten,
      0.93 * (0.18 + 0.82 * tintB) * atten,
    );
  } else {
    const atten = Math.min(1, Math.max(0.15, (moonAltDeg + 0.4) / 3.0));
    brightCol.setRGB(0.96 * atten, 0.95 * atten, 0.92 * atten);
  }

  // 지구조(Earthshine)는 밤에만 은은히 더함 — 낮·박명 하늘에는 0이라 어두운 원판 스티커가 생기지 않음
  const sunAlt = opts?.sunAltDeg;
  const nightW = sunAlt == null
    ? 0.4
    : Math.min(1, Math.max(0, (-3.5 - sunAlt) / 5.5));
  const esCol = material.uniforms.uEarthshine.value as THREE.Color;
  esCol.setRGB(0.016 * nightW, 0.025 * nightW, 0.044 * nightW);
}

/**
 * 볼륨 하늘 텍스처(알파 = 화소마다 구름·지형·건물 불투명도)를 달 판에 겁니다.
 */
export function setMoonCloudAlpha(handle: MoonHandle, tex: THREE.Texture | null): void {
  const u = handle.material.uniforms;
  u.uCloudAlphaTex.value = tex;
  u.uCloudAlphaOn.value = tex ? 1 : 0;
}

/** NASA LRO 달 표면 텍스처(RGB=LROC 알베도, A=LOLA 고도)를 달 셰이더에 연결합니다. */
export function setMoonSurfaceTexture(
  handle: MoonHandle,
  tex: THREE.Texture | null,
  lonSpanRad?: number,
): void {
  const u = handle.material.uniforms;
  u.uMoonTex.value = tex;
  u.uMoonTexOn.value = tex ? 1 : 0;
  if (lonSpanRad && lonSpanRad > 0) {
    u.uMoonLonScale.value = 1 / lonSpanRad;
  }
}
