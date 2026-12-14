/**
 * globalWindCirculation.ts — 월별·계절별 전지구 대기 대순환(General Circulation) 및 기후 온난화 추세 바람장 아틀라스 생성기.
 *
 * EarthGlobeGL의 `uWindTex` 규격(4×3 월별 아틀라스, 각 월 360×180 = 전체 1440×540 RGBA):
 * - R: 풍속 크기 (0~1 ↔ 0~25 m/s)
 * - G: 동서(Zonal, u) 성분 (0.5 = 0 m/s, 0~1 ↔ -25~+25 m/s, +동풍→서풍 방향: +u는 서풍/동향류)
 * - B: 남북(Meridional, v) 성분 (0.5 = 0 m/s, 0~1 ↔ -25~+25 m/s, +v는 남풍/북향류)
 *
 * 포함 물리계:
 * 1) 3세포 대기 대순환 (해들리·페렐·극순환) 및 계절별 열적 적도(ITCZ) 남북 이동(대륙·해양 비대칭)
 * 2) 지구 온난화 추세 반영 (1980년 대비 연도별 해들리 세포 및 아열대 고기압대·중위도 제트기류 극방향 확장 ~0.55°/10년, 몬순 및 정체 로스비 파동 진폭 강화)
 * 3) 반영구적 대기 활동 중심(Action Centers, 3,000~6,000 km 규모의 대양·대륙 순환 고리):
 *    - 아열대 고기압 지균 회전: 북태평양(하와이) 고기압, 북대서양(아조레스·버뮤다) 고기압, 남태평양·남대서양·남인도양(마스카렌) 고기압, 겨울 시베리아 고기압
 *    - 아한대 저기압 및 폭풍 궤적(Storm Tracks): 알류샨 저기압, 알래스카만 저기압, 아이슬란드 저기압, 남극 순환 폭풍대(45°S~62°S)
 * 4) 계절풍(Monsoon) 순환: 남아시아·동아시아 여름 남서풍(소말리 제트 ~ 장마·메이유 전선대) 및 겨울 북동풍, 호주 북부 여름 몬순, 서아프리카 몬순
 * 5) 행성 규모 정체 로스비 파동 (파수 k = 2, 3, 4; 로키산맥·동아시아 기압골 사행)
 */
import * as THREE from 'three';
import { readAuxBinaryCache, writeAuxBinaryCache } from '../cache/binaryCache';
import { nativeBuildGlobalWindAtlasSync, nativeBuildGlobalWindAtlasAsync } from '../../../modules/native-bake';

const ATLAS_CELL_W = 360;
const ATLAS_CELL_H = 180;
const ATLAS_COLS = 4;
const ATLAS_ROWS = 3;
const ATLAS_W = ATLAS_CELL_W * ATLAS_COLS; // 1440
const ATLAS_H = ATLAS_CELL_H * ATLAS_ROWS; // 540
const DEG2RAD = Math.PI / 180;

interface ActionCenter {
  /** 중심 위도 (deg, +N / -S) */
  lat: number;
  /** 중심 경도 (deg, -180 ~ +180) */
  lon: number;
  /** 경도 반경 (deg) */
  rxLon: number;
  /** 위도 반경 (deg) */
  ryLat: number;
  /** 회전 강도 (m/s): 양수(+) = 저기압성(북반구 반시계·남반구 시계), 음수(-) = 고기압성(북반구 시계·남반구 반시계) */
  vMax: number;
  /** 수렴(+) 또는 발산(-) 비율 */
  inflow: number;
}

let cachedWindTex: THREE.DataTexture | null = null;
let cachedDecadeKey = -9999;

function wrapLonDeg(dlon: number): number {
  let d = ((dlon + 180) % 360 + 360) % 360 - 180;
  return d;
}

function gauss(x: number, sigma: number): number {
  const t = x / sigma;
  return Math.exp(-0.5 * t * t);
}

/**
 * 연도 기반 지구 온난화 대기 순환 변위 계수:
 * - ERA5/IPCC 관측 기준 1980년 이후 10년당 약 0.55° 해들리 세포 극방향 확장 및 제트기류 극 이동
 * - 온난화 진행에 따라 아열대 고기압 및 여름 몬순 수분 수송류 강화
 */
export function computeWarmingCirculationParams(year: number): {
  hadleyExpandDeg: number;
  monsoonBoost: number;
  rossbyAmpBoost: number;
} {
  const clampedYear = Math.max(1960, Math.min(2100, year));
  const decadesSince1980 = (clampedYear - 1980) / 10;
  return {
    hadleyExpandDeg: decadesSince1980 * 0.55,
    monsoonBoost: 1.0 + Math.max(-0.08, Math.min(0.35, decadesSince1980 * 0.045)),
    rossbyAmpBoost: 1.0 + Math.max(-0.05, Math.min(0.30, decadesSince1980 * 0.038)),
  };
}

/**
 * 경도·월별 열적 적도(ITCZ) 위도(deg) 계산.
 * 대양 위에서는 연중 2°N~10°N 사이를 완만하게 오가고, 인도양·아시아·아프리카·호주 대륙 구간에서는 계절에 따라 -12°S ~ +21°N까지 크게 남북 이동.
 */
function computeItczLatDeg(lonDeg: number, seasonNH: number): number {
  // 기본 해양 평균 ITCZ (북반구 대륙 분포로 연평균 +5°N 편향)
  const baseOceanItcz = 5.0 + 4.5 * seasonNH;
  // 인도양~동남아(55°E ~ 145°E): 여름에 북위 20°N까지 북상, 겨울에 남위 10°S로 남하
  const asiaMonsoonSector = gauss(wrapLonDeg(lonDeg - 95.0), 34.0);
  // 서아프리카~중앙아프리카(-15°W ~ 35°E): 여름 16°N, 겨울 3°N
  const africaSector = gauss(wrapLonDeg(lonDeg - 10.0), 22.0);
  // 아메리카·동태평양(-110°W ~ -60°W)
  const americaSector = gauss(wrapLonDeg(lonDeg + 82.0), 24.0);

  return (
    baseOceanItcz +
    asiaMonsoonSector * (11.5 * seasonNH - 1.5) +
    africaSector * (6.5 * seasonNH + 2.0) +
    americaSector * (4.0 * seasonNH - 1.0)
  );
}

/**
 * 해당 월(0=1월 .. 11=12월)과 연도(온난화 반영)의 반영구적 기단 활동 중심(고기압·저기압 순환 고리) 목록을 생성합니다.
 */
function buildMonthlyActionCenters(monthIndex: number, hadleyExpandDeg: number): ActionCenter[] {
  // seasonNH: +1 = 북반구 한여름(7월 중순), -1 = 북반구 한겨울(1월 중순)
  const phase = ((monthIndex + 0.5 - 6.5) / 12.0) * 2.0 * Math.PI;
  const seasonNH = Math.cos(phase);
  const winterNH = Math.max(0, -seasonNH);
  const summerNH = Math.max(0, seasonNH);
  const winterSH = summerNH;
  const summerSH = winterNH;

  const nhSubtropShift = 4.5 * seasonNH + hadleyExpandDeg;
  const shSubtropShift = 4.0 * seasonNH - hadleyExpandDeg;

  return [
    // 1. 북태평양(하와이) 아열대 고기압 — 북반구 여름에 거대하게 발달해 무역풍과 동아시아·북미 서해안 흐름을 지배
    {
      lat: 31.0 + nhSubtropShift,
      lon: -145.0 - 8.0 * seasonNH,
      rxLon: 38.0 + 8.0 * summerNH,
      ryLat: 16.0 + 3.0 * summerNH,
      vMax: -(7.5 + 4.5 * summerNH),
      inflow: -0.22,
    },
    // 2. 북대서양(아조레스·버뮤다) 아열대 고기압
    {
      lat: 32.0 + nhSubtropShift,
      lon: -36.0 - 6.0 * seasonNH,
      rxLon: 30.0 + 6.0 * summerNH,
      ryLat: 15.0 + 2.5 * summerNH,
      vMax: -(7.0 + 4.0 * summerNH),
      inflow: -0.22,
    },
    // 3. 알류샨 저기압 & 북태평양 폭풍 궤적 — 북반구 가을·겨울·봄에 캄차카~알래스카만에서 거대한 반시계 방향 콤마 구름대를 감아올림
    {
      lat: 51.5 + 3.0 * seasonNH + hadleyExpandDeg * 0.7,
      lon: 176.0 + 10.0 * seasonNH,
      rxLon: 34.0,
      ryLat: 14.5,
      vMax: 8.5 + 7.5 * winterNH,
      inflow: 0.28,
    },
    // 4. 알래스카만·북미 북서부 부저기압 순환 (북미 서해안으로 휘어 들어가는 거대 편서풍 소용돌이)
    {
      lat: 50.0 + 2.5 * seasonNH + hadleyExpandDeg * 0.7,
      lon: -140.0,
      rxLon: 24.0,
      ryLat: 13.0,
      vMax: 7.5 + 4.5 * winterNH,
      inflow: 0.26,
    },
    // 5. 아이슬란드 저기압 (북대서양~유럽 폭풍 궤적)
    {
      lat: 61.0 + 2.0 * seasonNH + hadleyExpandDeg * 0.6,
      lon: -28.0,
      rxLon: 28.0,
      ryLat: 13.5,
      vMax: 8.5 + 6.8 * winterNH,
      inflow: 0.28,
    },
    // 6. 시베리아 대륙 고기압 (북반구 겨울철 한랭 북서계절풍 발원지)
    {
      lat: 49.0,
      lon: 96.0,
      rxLon: 28.0,
      ryLat: 14.0,
      vMax: -8.5 * winterNH,
      inflow: -0.32,
    },
    // 7. 아시아 여름 몬순 저기압 트로프 (북반구 여름 인도~동남아~동아시아 수렴대)
    {
      lat: 24.0 + hadleyExpandDeg * 0.5,
      lon: 82.0,
      rxLon: 32.0,
      ryLat: 12.5,
      vMax: 8.0 * summerNH,
      inflow: 0.35,
    },
    // 8. 남태평양 아열대 고기압 (남반구 반시계 회전)
    {
      lat: -28.5 + shSubtropShift,
      lon: -105.0,
      rxLon: 36.0 + 5.0 * summerSH,
      ryLat: 15.5,
      vMax: -(8.0 + 3.0 * summerSH),
      inflow: -0.22,
    },
    // 9. 남대서양(세인트헬레나) 아열대 고기압
    {
      lat: -26.5 + shSubtropShift,
      lon: -14.0,
      rxLon: 26.0,
      ryLat: 14.5,
      vMax: -(7.5 + 2.5 * summerSH),
      inflow: -0.22,
    },
    // 10. 남인도양(마스카렌) 아열대 고기압
    {
      lat: -30.0 + shSubtropShift,
      lon: 74.0,
      rxLon: 30.0,
      ryLat: 14.5,
      vMax: -(8.5 + 3.5 * winterSH),
      inflow: -0.22,
    },
    // 11~14. 남극 순환 폭풍대(Southern Ocean Storm Track, 54°S~62°S) 4대 종관 저기압 파동 중심
    {
      lat: -56.0 - hadleyExpandDeg * 0.6,
      lon: 25.0 + monthIndex * 12.0,
      rxLon: 28.0,
      ryLat: 12.0,
      vMax: 9.5 + 3.5 * winterSH,
      inflow: 0.25,
    },
    {
      lat: -57.5 - hadleyExpandDeg * 0.6,
      lon: 118.0 + monthIndex * 12.0,
      rxLon: 28.0,
      ryLat: 12.0,
      vMax: 9.5 + 3.5 * winterSH,
      inflow: 0.25,
    },
    {
      lat: -56.5 - hadleyExpandDeg * 0.6,
      lon: -152.0 + monthIndex * 12.0,
      rxLon: 30.0,
      ryLat: 12.5,
      vMax: 10.0 + 3.5 * winterSH,
      inflow: 0.25,
    },
    {
      lat: -58.0 - hadleyExpandDeg * 0.6,
      lon: -58.0 + monthIndex * 12.0,
      rxLon: 28.0,
      ryLat: 12.0,
      vMax: 9.5 + 3.5 * winterSH,
      inflow: 0.25,
    },
  ];
}

/**
 * 한 지점(latDeg, lonDeg)과 월(monthIndex 0..11)에서의 전지구 대기 순환 바람 벡터 (u: 동향 m/s, v: 북향 m/s)를 계산합니다.
 */
export function evaluateMonthlyGlobalWind(
  latDeg: number,
  lonDeg: number,
  monthIndex: number,
  warming: { hadleyExpandDeg: number; monsoonBoost: number; rossbyAmpBoost: number },
  centers: ActionCenter[],
): [number, number] {
  const phase = ((monthIndex + 0.5 - 6.5) / 12.0) * 2.0 * Math.PI;
  const seasonNH = Math.cos(phase); // +1 JJA, -1 DJF
  const winterNH = Math.max(0, -seasonNH);
  const summerNH = Math.max(0, seasonNH);

  const itczLat = computeItczLatDeg(lonDeg, seasonNH);
  // 열적 적도 기준 상대 위도
  const dLatItcz = latDeg - itczLat;

  // 해들리 세포 아열대 고기압 능선 위도 (온난화 시 극방향 확장)
  const nhSubtropLat = 29.0 + 4.5 * seasonNH + warming.hadleyExpandDeg;
  const shSubtropLat = -28.5 + 3.8 * seasonNH - warming.hadleyExpandDeg;

  // ── 1. 무역풍(Trade Winds) 및 해들리 수렴류 ──
  // ITCZ와 아열대 고기압 사이에서 동풍(u < 0)과 적도 수렴(v → ITCZ)이 지배적
  const tradeEnvNH =
    latDeg >= itczLat - 4.0
      ? gauss(latDeg - 0.5 * (itczLat + nhSubtropLat), 0.55 * (nhSubtropLat - itczLat))
      : 0.0;
  const tradeEnvSH =
    latDeg <= itczLat + 4.0
      ? gauss(latDeg - 0.5 * (itczLat + shSubtropLat), 0.55 * (itczLat - shSubtropLat))
      : 0.0;
  const uTrade = -(8.8 + 1.8 * winterNH) * tradeEnvNH - (9.4 + 1.8 * summerNH) * tradeEnvSH;
  // 해들리 적도 수렴(북반구 무역풍은 남서향 v < 0, 남반구 무역풍은 북서향 v > 0)
  const vHadley =
    -3.8 * Math.tanh(dLatItcz / 7.5) * Math.exp(-Math.pow(dLatItcz / 24.0, 2.0));

  // ── 2. 중위도 편서풍 제트(Westerlies & Storm Tracks) ──
  const nhJetLat = 45.5 + 5.5 * seasonNH + warming.hadleyExpandDeg;
  const shJetLat = -48.5 + 3.0 * seasonNH - warming.hadleyExpandDeg;
  const nhJetEnv = gauss(latDeg - nhJetLat, 13.5);
  const shJetEnv = gauss(latDeg - shJetLat, 13.5);
  const uWesterly =
    (13.2 + 4.8 * winterNH) * nhJetEnv +
    (15.8 + 2.8 * summerNH) * shJetEnv;
  // 페렐 세포 중위도 극향 수송
  const vFerrel = 1.6 * nhJetEnv - 1.6 * shJetEnv;

  // ── 3. 극동풍(Polar Easterlies) ──
  const nhPolarEnv = gauss(latDeg - 74.0, 9.5);
  const shPolarEnv = gauss(latDeg + 73.0, 9.5);
  const uPolar = -5.2 * (nhPolarEnv + shPolarEnv);
  const vPolar = -1.2 * nhPolarEnv + 1.2 * shPolarEnv;

  let u = uTrade + uWesterly + uPolar;
  let v = vHadley + vFerrel + vPolar;

  // ── 4. 행성 규모 정체 로스비 파동 (Stationary Planetary Rossby Waves, k = 2, 3, 4) ──
  // 대륙·산맥(로키·안데스·티베트)과 해류 온도차에 의해 연중/계절별로 형성되는 수천 km 파장의 제트기류 사행
  const lonRad = lonDeg * DEG2RAD;
  const nhWave =
    (Math.sin(2.0 * lonRad - 0.8 + seasonNH * 0.35) * 0.55 +
      Math.cos(3.0 * lonRad + 1.15 - seasonNH * 0.4) * 0.65 +
      Math.sin(4.0 * lonRad - 0.45) * 0.32) *
    (3.8 + 2.4 * winterNH) *
    warming.rossbyAmpBoost *
    nhJetEnv;
  const shWave =
    (Math.sin(3.0 * lonRad + 0.6 - seasonNH * 0.3) * 0.55 +
      Math.cos(4.0 * lonRad - 1.1 + seasonNH * 0.4) * 0.62) *
    4.6 *
    warming.rossbyAmpBoost *
    shJetEnv;
  v += nhWave + shWave;

  // ── 5. 반영구적 대기 활동 중심(Action Centers: 아열대 고기압 & 아한대 저기압 거대 순환 고리) ──
  const hemiSign = latDeg >= 0 ? 1.0 : -1.0;
  for (let i = 0; i < centers.length; i++) {
    const c = centers[i];
    if (Math.abs(c.vMax) < 0.05) continue;
    const dx = wrapLonDeg(lonDeg - c.lon) / c.rxLon;
    const dy = (latDeg - c.lat) / c.ryLat;
    const r2 = dx * dx + dy * dy;
    if (r2 > 5.5) continue;
    const r = Math.sqrt(r2 + 0.08);
    // 중심에서 반경 r≈1 부근에서 최대 풍속을 내고 바깥으로 부드럽게 감쇠하는 와류 프로파일
    const env = (r / 0.85) * Math.exp(-0.55 * r2);
    const tx = -dy / r;
    const ty = dx / r;
    // 코리올리 부호 반영: 북반구(hemiSign > 0)에서 vMax > 0(저기압)이면 반시계(+tx, +ty), 남반구에서는 시계 방향
    const rot = c.vMax * hemiSign * env;
    const radIn = -c.inflow * Math.abs(c.vMax) * env;
    u += rot * tx + radIn * (dx / r);
    v += rot * ty + radIn * (dy / r);
  }

  // ── 6. 계절풍(Monsoon) 대구모 기류 ──
  // (a) 인도양·남아시아·동아시아 여름 남서계절풍(소말리 제트 ~ 벵골만 ~ 동아시아 장마/태풍 수송대)
  if (summerNH > 0.05) {
    const somaliJet =
      gauss(wrapLonDeg(lonDeg - 56.0), 12.0) *
      gauss(latDeg - 6.0, 11.0) *
      summerNH *
      warming.monsoonBoost;
    u += 7.5 * somaliJet;
    v += 9.5 * somaliJet;

    const southAsiaSw =
      gauss(wrapLonDeg(lonDeg - 82.0), 24.0) *
      gauss(latDeg - 15.0, 10.0) *
      summerNH *
      warming.monsoonBoost;
    u += 9.2 * southAsiaSw;
    v += 4.8 * southAsiaSw;

    const eastAsiaSw =
      gauss(wrapLonDeg(lonDeg - 122.0), 18.0) *
      gauss(latDeg - 26.0, 12.0) *
      summerNH *
      warming.monsoonBoost;
    u += 5.2 * eastAsiaSw;
    v += 6.4 * eastAsiaSw;
  }

  // (b) 동아시아·남중국해 겨울 북동/북서 계절풍
  if (winterNH > 0.05) {
    const eastAsiaWinter =
      gauss(wrapLonDeg(lonDeg - 124.0), 18.0) *
      gauss(latDeg - 34.0, 12.0) *
      winterNH *
      warming.monsoonBoost;
    u += 5.5 * eastAsiaWinter;
    v -= 6.8 * eastAsiaWinter;

    const scsNeMonsoon =
      gauss(wrapLonDeg(lonDeg - 114.0), 16.0) *
      gauss(latDeg - 12.0, 10.0) *
      winterNH *
      warming.monsoonBoost;
    u -= 6.5 * scsNeMonsoon;
    v -= 5.8 * scsNeMonsoon;

    // 호주 북부·인도네시아 여름(12~2월) 북서 몬순
    const ausNwMonsoon =
      gauss(wrapLonDeg(lonDeg - 128.0), 22.0) *
      gauss(latDeg + 11.0, 8.0) *
      winterNH *
      warming.monsoonBoost;
    u += 6.8 * ausNwMonsoon;
    v -= 4.2 * ausNwMonsoon;
  }

  return [u, v];
}

/**
 * 12개월 전지구 대기 순환 아틀라스 DataTexture (1440×540 RGBA)를 생성·캐싱합니다.
 * 연도(온난화 추세)가 5년 이상 바뀌면 재계산합니다.
 */
type WarmingParams = ReturnType<typeof computeWarmingCirculationParams>;

/** 한 달(m)의 아틀라스 칸 중 위도 줄 [iy0, iy1) 만 채웁니다(동기·비동기 경로가 같은 식을 씁니다). */
function fillWindAtlasRows(rgba: Uint8Array, m: number, warming: WarmingParams, iy0: number, iy1: number): void {
  const cellCol = m % ATLAS_COLS;
  const cellRow = Math.floor(m / ATLAS_COLS);
  const xOffset = cellCol * ATLAS_CELL_W;
  const yOffset = cellRow * ATLAS_CELL_H;
  const centers = buildMonthlyActionCenters(m, warming.hadleyExpandDeg);

  for (let iy = iy0; iy < iy1; iy++) {
    // v = 0 (북극 +90°) ~ v = 1 (남극 -90°)
    const latDeg = 90.0 - (iy + 0.5);
    const rowBase = (yOffset + iy) * ATLAS_W;

    for (let ix = 0; ix < ATLAS_CELL_W; ix++) {
      // u = 0 (-180°) ~ u = 1 (+180°)
      const lonDeg = -180.0 + (ix + 0.5);
      const [u, v] = evaluateMonthlyGlobalWind(latDeg, lonDeg, m, warming, centers);
      const spd = Math.hypot(u, v);

      const rByte = Math.max(0, Math.min(255, Math.round((spd / 25.0) * 255.0)));
      const gByte = Math.max(0, Math.min(255, Math.round((0.5 + u / 50.0) * 255.0)));
      const bByte = Math.max(0, Math.min(255, Math.round((0.5 + v / 50.0) * 255.0)));

      const dst = (rowBase + xOffset + ix) * 4;
      rgba[dst] = rByte;
      rgba[dst + 1] = gByte;
      rgba[dst + 2] = bByte;
      rgba[dst + 3] = 255;
    }
  }
}

function windAtlasTextureOf(rgba: Uint8Array, decadeKey: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(rgba, ATLAS_W, ATLAS_H, THREE.RGBAFormat);
  tex.flipY = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;

  cachedWindTex = tex;
  cachedDecadeKey = decadeKey;
  return tex;
}

/**
 * 12개월 전지구 대기 순환 아틀라스 DataTexture (1440×540 RGBA)를 생성·캐싱합니다.
 * 연도(온난화 추세)가 5년 이상 바뀌면 재계산합니다.
 * 동기 계산(폰 Hermes 에서 약 3.4 s)이라 앱에서는 `loadGlobalWindAtlasTexture` 를 쓰고, 이것은 하네스 · 시험용입니다.
 */
export function getGlobalWindAtlasTexture(year = 2026): THREE.DataTexture {
  const decadeKey = Math.round(year / 5);
  if (cachedWindTex && cachedDecadeKey === decadeKey) {
    return cachedWindTex;
  }

  const nativeRgba = nativeBuildGlobalWindAtlasSync(year);
  if (nativeRgba && nativeRgba.length === ATLAS_W * ATLAS_H * 4) {
    return windAtlasTextureOf(nativeRgba, decadeKey);
  }

  const rgba = new Uint8Array(ATLAS_W * ATLAS_H * 4);
  const warming = computeWarmingCirculationParams(year);
  for (let m = 0; m < 12; m++) fillWindAtlasRows(rgba, m, warming, 0, ATLAS_CELL_H);
  return windAtlasTextureOf(rgba, decadeKey);
}

/** 이미 만들어 둔 아틀라스(없으면 null). 렌더 루프에서 부르는 용. */
export function peekGlobalWindAtlasTexture(year = 2026): THREE.DataTexture | null {
  return cachedWindTex && cachedDecadeKey === Math.round(year / 5) ? cachedWindTex : null;
}

/** 물리식이 바뀌면 디스크 캐시 이름이 달라지도록, 고정 지점 몇 곳의 바람값으로 만든 지문. */
function windAtlasFingerprint(year: number): string {
  const warming = computeWarmingCirculationParams(year);
  const pts: [number, number, number][] = [
    [0, 10, -150], [3, -35, 20], [6, 25, 90], [9, 60, -30],
    [11, -5, 130], [1, 45, 170], [7, 0, 0], [5, -60, -90],
  ];
  let h = 0;
  for (const [m, lat, lon] of pts) {
    const centers = buildMonthlyActionCenters(m, warming.hadleyExpandDeg);
    const [u, v] = evaluateMonthlyGlobalWind(lat, lon, m, warming, centers);
    h = (Math.imul(h, 31) + Math.round(u * 1000)) | 0;
    h = (Math.imul(h, 31) + Math.round(v * 1000)) | 0;
  }
  return (h >>> 0).toString(36);
}

let windAtlasPromise: Promise<THREE.DataTexture> | null = null;
let windAtlasPromiseKey = -9999;

/**
 * 아틀라스를 디스크 캐시에서 읽고, 없으면 C++ 멀티스레드(미지원 시 위도 줄 조각 JS 폴백)로 계산한 뒤 디스크에 저장합니다.
 */
export function loadGlobalWindAtlasTexture(year = 2026): Promise<THREE.DataTexture> {
  const decadeKey = Math.round(year / 5);
  const hit = peekGlobalWindAtlasTexture(year);
  if (hit) return Promise.resolve(hit);
  if (windAtlasPromise && windAtlasPromiseKey === decadeKey) return windAtlasPromise;
  windAtlasPromiseKey = decadeKey;
  windAtlasPromise = (async () => {
    const need = ATLAS_W * ATLAS_H * 4;
    const key = `wind_atlas_v1_${year}_${windAtlasFingerprint(year)}`;
    const bytes = await readAuxBinaryCache(key);
    if (bytes && bytes.length === need) return windAtlasTextureOf(bytes, decadeKey);

    const nativeRgba = await nativeBuildGlobalWindAtlasAsync(year);
    if (nativeRgba && nativeRgba.length === need) {
      writeAuxBinaryCache(key, nativeRgba);
      return windAtlasTextureOf(nativeRgba, decadeKey);
    }

    const rgba = new Uint8Array(need);
    const warming = computeWarmingCirculationParams(year);
    const SLICE = 30; // 위도 줄 30 개 ≈ 70 ms
    for (let m = 0; m < 12; m++) {
      for (let iy = 0; iy < ATLAS_CELL_H; iy += SLICE) {
        fillWindAtlasRows(rgba, m, warming, iy, Math.min(ATLAS_CELL_H, iy + SLICE));
        await new Promise<void>((r) => setTimeout(r, 0));
      }
    }
    writeAuxBinaryCache(key, rgba);
    return windAtlasTextureOf(rgba, decadeKey);
  })();
  return windAtlasPromise;
}
