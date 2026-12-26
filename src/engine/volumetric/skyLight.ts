/**
 * skyLight.ts — 하늘빛의 세기 · 구름 그늘 · 노출을 정하는 **한 곳**. WebGL2 장면(volumetricScene*)과 WebGPU 엔진(WebGpuSkyLight)이 같은 함수를 부름.
 * 여기 값을 바꾸면 폰 · 맥 웹 · 윈도우 웹이 함께 바뀜. 엔진별로 식을 따로 적지 말 것.
 *
 *   physLightingOf   해 + 달 + 별빛 · 도시의 물리 조도 → 장면 휘도와 HDR 버퍼 이득
 *   deckTransOf      구름층을 지난 확산빛 비율 T
 *   overcastGainOf   T 와 해 고도 → 흐린 날 노출 보정
 *   cloudShadeOf       구름 아래 공기 그늘(1 − T)과 구름 밑면 · 꼭대기
 *   moonIrrRatioOf   달빛 ÷ 햇빛
 *   cityArtCdOf      도시 하늘 휘도(cd/m²)
 */
import { GENUS } from './cloudGenusParams';
import { hdrAutoExposure } from './exposureMeter';
import { horizontalIlluminance, NOON_SCENE_LUM, type VolumetricSceneInput } from './volumetricSceneCore';

type Layers = VolumetricSceneInput['layers'];

/** HDR 버퍼가 반정밀도에서 뭉개지지 않게 맞추는 최소 장면 휘도. */
export const BUF_TARGET_LUM = 5e-4;
/** cd/m² → 렌더 단위 */
export const CD_TO_RENDER = 4.3e-6;
/** 자연 야간 대기광(OH/O₂ airglow) + 별빛 하늘 기본 휘도(cd/m²) */
export const STAR_SKY_CD = 0.00032;

export interface PhysLighting { sunSkyLum: number; moonSkyLum: number; nightFloorLum: number; totalPhysLum: number; bufGain: number }

/** 물리 총 조도(해 + 달 + 별빛·도시)와 fp16 언더플로 방지용 연속 HDR 버퍼 이득(bufGain >= 1). 각도 문턱 없음. */
export function physLightingOf(sunAlt: number, moonAlt: number, moonGain: number, cityArtCd: number): PhysLighting {
  const e0 = horizontalIlluminance(75);
  const eSun = horizontalIlluminance(Math.max(-18, Math.min(90, sunAlt)));
  const sunSkyLum = eSun && e0 && e0.sky > 0
    ? NOON_SCENE_LUM * (eSun.sky / e0.sky)
    : (sunAlt > -6 ? NOON_SCENE_LUM * Math.max(0, Math.sin((Math.max(0, sunAlt) * Math.PI) / 180)) : 0);
  const eMoon = moonGain > 0 ? horizontalIlluminance(Math.max(-18, Math.min(90, moonAlt))) : null;
  const moonSkyLum = eMoon && e0 && e0.sky > 0 ? NOON_SCENE_LUM * (eMoon.sky / e0.sky) * moonGain : 0;
  const nightFloorLum = (STAR_SKY_CD + cityArtCd * 0.5) * CD_TO_RENDER;
  const totalPhysLum = Math.max(1e-12, sunSkyLum + moonSkyLum + nightFloorLum);
  const r = BUF_TARGET_LUM / totalPhysLum;
  const r2 = r * r;
  const bufGain = Math.pow(1 + r2 * r2, 0.25);
  return { sunSkyLum, moonSkyLum, nightFloorLum, totalPhysLum, bufGain };
}

/** 측광 전 기본 노출(흐림 보정 포함) — 버퍼 이득이 곱해진 HDR 값에 곱하는 배율. */
export function tableExposureOf(pl: PhysLighting, overcastGain: number): number {
  return hdrAutoExposure(pl.totalPhysLum * pl.bufGain, 1 / pl.bufGain) * overcastGain;
}

/** 종류별 확산 투과율(두께를 모를 때만) */
const TD_GENUS: Record<string, number> = { ns: 0.12, cb: 0.08, cbanvil: 0.3, cg: 0.3, st: 0.3, as: 0.35, sc: 0.45, cu: 0.5, ac: 0.6, cs: 0.8, ci: 0.9 };

/** 구름층을 지난 확산빛 비율 T = Π(1 − 운량·(1 − T_층)), T_층 = 1/(1 + 0.75·0.15·τ). waveTau: 채우기 덱(0번 층)의 광학두께. */
export function deckTransOf(layers: Layers, waveTau?: number): number {
  let T = 1;
  layers.forEach((L, i) => {
    if (!L || !L.genus || !(L.cover > 0)) return;
    const wave = i === 0 && (L.opts as { wave?: unknown } | undefined)?.wave ? waveTau : undefined;
    const explicitTau = L.opts?.densityScale != null
      ? L.opts.densityScale * (L.thicknessM ?? GENUS[L.genus].height) * 0.04
      : undefined;
    const tau = wave ?? explicitTau;
    const tdGenus = TD_GENUS[L.genus] ?? 0.5;
    const td = tau != null && Number.isFinite(tau)
      ? Math.max(0.05, 1 / (1 + 0.1125 * tau))
      : tdGenus;
    T *= 1 - Math.min(1, L.cover) * (1 - td);
  });
  return T;
}

/**
 * 흐린 날 노출 보정. 직사광 비중 wDir(α) = sin(α)/(sin(α) + 0.015) 와 구름 차폐율 (1 - T)^2 를 결합:
 * 맑음·조각구름(T 0.65~1.0)은 직사광이 지면에 닿으므로 1.0~1.1× 로 두고, 두꺼운 전천 흐림(T < 0.3)에서만 연속적으로 올림.
 */
export function overcastGainOf(T: number, sunAlt: number): number {
  const sinSun = Math.max(0, Math.sin((sunAlt * Math.PI) / 180));
  const wDir = sinSun / (sinSun + 0.015);
  const occ = Math.pow(Math.max(0, 1 - Math.max(0.05, Math.min(1, T))), 2.0);
  const tEff = Math.max(0.05, 1 - wDir * occ);
  return Math.min(7, Math.pow(tEff, -0.78));
}

const AIR_OPACITY: Record<string, number> = { cu: 0.9, cg: 0.95, cb: 1, sc: 0.85, st: 0.95, ns: 1, ac: 0.6, as: 0.85, ci: 0.1, cs: 0.3, cbanvil: 0.8 };

/** 구름 아래 공기 그늘: 층마다 운량 × 불투명도로 햇빛이 공기에 닿는 비율 T 를 곱함. shade = 1 − T, topKm · baseKm · repBaseKm(해발 km, 구름이 없으면 base 50). */
export function cloudShadeOf(layers: Layers): { shade: number; topKm: number; baseKm: number; repBaseKm: number } {
  let T = 1, top = 0, base = 50, baseW = 0, baseSum = 0, gapW = 0, gapSum = 0;
  for (const L of layers) {
    if (!L || !(L.cover > 0)) continue;
    const baseOp = L.genus ? AIR_OPACITY[L.genus] ?? 0.7 : 0.7;
    const ds = L.opts?.densityScale ?? (L.genus ? GENUS[L.genus].densityScale : undefined);
    const th = L.thicknessM ?? (L.genus ? GENUS[L.genus].height : 1000);
    const tauEst = typeof ds === 'number' && Number.isFinite(ds) ? ds * th * 0.04 : undefined;
    // 얇은 densityScale(박무·연한 구름)이 지정된 층은 실제 광학두께(1 - exp(-tau))를 상한으로 반영해 τ=0.04 박무가 불투명도 0.95 층운 천장으로 둔갑하지 않게 합니다.
    const effOp = L.genus === 'ci' || L.genus === 'cs'
      ? Math.min(L.genus === 'ci' ? 0.14 : 0.28, tauEst != null ? 1 - Math.exp(-tauEst * 0.22) : baseOp)
      : tauEst != null && L.opts?.densityScale != null
        ? Math.min(baseOp, 1 - Math.exp(-tauEst * 1.15))
        : baseOp;
    // 2026-12-03: 일사로 두께를 잰 파동 덱(wave.tauTarget)은 그 τ 를 "예보·위성 일사 = 전부 확산광"으로 되짚은 값이라 직사광 틈이 0 이라는 뜻이고,
    //   채우기 층이 틈도 메움 — 층 운량(0.83 등)으로 17 % 해빛을 공기에 남기면 일사 10 % 예보와 모순되어 해 쪽 연무가 번졌음(기기 12-03 08:52 분당, 빔 68 %).
    const wv = (L.opts as { wave?: { cover?: number; tauTarget?: number; baseM?: number } } | undefined)?.wave;
    const covAir = wv ? (typeof wv.tauTarget === 'number' && Number.isFinite(wv.tauTarget) ? 1 : Math.max(L.cover, wv.cover ?? 0)) : L.cover;
    const o = Math.min(1, covAir) * effOp;
    if (o <= 0.02) continue;
    T *= 1 - o;
    // 상층 얇은 권운(o < 0.15)이 cloudAirTopKm 를 9~10km 로 끌어올려 저층 연무 그림자 길이를 100km 이상 부풀리지 않도록 실질 차폐 층만 꼭대기 고도에 반영합니다.
    // 파동 덱(채우기)은 층 baseKm 가 0 이고 실제 밑면은 wave.baseM — 0 을 쓰면 눈이 늘 구름 속으로 판정돼 하늘 전체가 안개 막이었음(2026-12-03).
    const bKm = wv && typeof wv.baseM === 'number' && Number.isFinite(wv.baseM) ? Math.max(L.baseKm, wv.baseM / 1000) : L.baseKm;
    if (o >= 0.12 || top === 0) top = Math.max(top, L.baseKm + (L.thicknessM ?? 1000) / 1000);
    base = Math.min(base, bKm);
    baseSum += bKm * o;
    baseW += o;
    const sg = (L.opts as { sunGap?: number } | undefined)?.sunGap;
    if (typeof sg === 'number' && Number.isFinite(sg)) { gapSum += sg * o; gapW += o; }
  }
  const avgGap = gapW > 0 ? Math.min(1, Math.max(0, gapSum / gapW)) : 0;
  const gapEase = T > 0.25 ? 1 - 0.35 * avgGap * Math.min(1, (T - 0.25) / 0.45) : 1;
  return { shade: (1 - T) * gapEase, topKm: top, baseKm: base, repBaseKm: baseW > 0 ? baseSum / baseW : base };
}

/** 달빛 ÷ 햇빛(보름 2.5e-6) — 위상 · 거리 · 월식 · 지평선. elongDeg: 해와 달 사이 각. 보이지 않으면 0. */
export function moonIrrRatioOf(elongDeg: number, distKm: number, moonAltDeg: number, horizonDipDeg: number): number {
  const a = 180 - elongDeg;
  const distScale = Math.pow(384400 / Math.max(350000, distKm), 2);
  const earthR = (Math.asin(Math.min(1, 6371 / distKm)) * 180) / Math.PI, moonR = (Math.asin(Math.min(1, 1737.4 / distKm)) * 180) / Math.PI;
  const ruDeg = Math.max(0.1, earthR * 1.02 - 0.267), rpDeg = earthR + 0.267 + moonR;
  const ecT = Math.max(0, Math.min(1, (a - ruDeg) / Math.max(0.1, rpDeg - ruDeg)));
  const rawGain = 2.5e-6 * Math.pow(10, -0.4 * (0.026 * a + 4e-9 * a ** 4)) * distScale * (0.004 + 0.996 * ecT * ecT * (3 - 2 * ecT));
  const horT = Math.max(0, Math.min(1, (moonAltDeg + horizonDipDeg + 1.5) / 1.4));
  const horVis = horT * horT * (3 - 2 * horT);
  const phT = Math.max(0, Math.min(1, (150 - a) / 25));
  const phaseVis = phT * phT * (3 - 2 * phT);
  const gain = rawGain * horVis * phaseVis;
  return gain > 1e-10 ? gain : 0;
}

/** 도시 불빛 세기(0..1) → 가장 밝은 시각의 하늘 휘도(cd/m²): SQM ≈ 14.5 + 1.08·(6.5 − 3.5c), 자연 하늘 21.6 을 뺌. */
export function cityPeakArtCdOf(cityLight: number): number {
  const m = 6.5 - 3.5 * cityLight, sqm = 14.5 + 1.08 * m;
  return Math.max(0, 10.8e4 * (Math.pow(10, -0.4 * sqm) - Math.pow(10, -0.4 * 21.6)));
}

/** 설정 "톤 색 유지"를 켰을 때의 세기. */
export const TONE_CHROMA_ON = 0.5;

/** 해를 크게 당겨 볼 때의 점측광 배율(1 → 0.3): 화각(18° → 4°) · 해와 시선의 각 · 해 고도 · 구름 투과율의 부드러운 함수. */
const SPOT_MIN = 0.3;
export function sunSpotGainOf(fovDeg: number, sunViewAngleDeg: number, sunAltDeg: number, deckT: number): number {
  const tz = Math.max(0, Math.min(1, (18 - fovDeg) / 14));
  const t = tz * tz * (3 - 2 * tz);
  const wAng = Math.exp(-0.5 * Math.pow(sunViewAngleDeg / Math.max(0.5, 0.5 * fovDeg), 2));
  const wSun = Math.max(0, Math.min(1, (sunAltDeg + 2) / 4));
  const wClearSky = Math.max(0, Math.min(1, (deckT - 0.15) / 0.55));
  return Math.exp(Math.log(SPOT_MIN) * t * wAng * wSun * wClearSky);
}
