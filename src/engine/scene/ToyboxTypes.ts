/**
 * ToyboxTypes.ts — 샌드박스 토이박스(주기적 3D 하늘 이벤트) 타입 · 기상/시간 활성 조건 · 다국어 라벨.
 */
import { L3, type Language } from '../../utils/ui/i18n';

export type ToyboxMode = 'meteor' | 'airplane' | 'fireworks' | 'lightning' | 'rainbow' | null;
export type ToyboxItemId = Exclude<ToyboxMode, null>;

export const TOYBOX_ITEMS: readonly ToyboxItemId[] = [
  'meteor',
  'airplane',
  'fireworks',
  'lightning',
  'rainbow',
] as const;

export interface ToyboxWeatherInput {
  precipitation?: number | null;
  total?: number | null;
  low?: number | null;
  mid?: number | null;
  high?: number | null;
  humidity?: number | null;
  t2mC?: number | null;
  windUHigh?: number | null;
  windVHigh?: number | null;
  windULow?: number | null;
  windVLow?: number | null;
}

export interface ToyboxItemStatus {
  available: boolean;
  reasonKey: 'none' | 'afterSunset' | 'duskNight' | 'stormCloud' | 'rainbowSunAlt' | 'rainbowMoisture';
}

export type ToyboxAvailabilityMap = Record<ToyboxItemId, ToyboxItemStatus>;

const num = (v: number | null | undefined, fallback = 0): number =>
  v != null && Number.isFinite(v) ? v : fallback;

/**
 * 현재 태양 고도 및 기상 조건에서 5가지 토이박스 이벤트의 활성 가능 여부를 판정합니다.
 */
export function evaluateToyboxAvailability(
  obs: ToyboxWeatherInput | null | undefined,
  sunAltDeg: number,
): ToyboxAvailabilityMap {
  const sun = Number.isFinite(sunAltDeg) ? sunAltDeg : 0;
  const precip = num(obs?.precipitation, 0);
  const totalCloud = num(obs?.total, 0);
  const lowCloud = num(obs?.low, 0);
  const midCloud = num(obs?.mid, 0);
  const humidity = num(obs?.humidity, 55);

  const meteorOk = sun <= 2;
  const fireworksOk = sun <= 6;
  const lightningOk = precip >= 0.05 || totalCloud >= 45 || lowCloud >= 40 || midCloud >= 45;

  const rainbowSunOk = sun > 0 && sun <= 42;
  const rainbowMoistureOk = precip >= 0.05 || (humidity >= 75 && totalCloud >= 20);
  const rainbowOk = rainbowSunOk && rainbowMoistureOk;

  return {
    meteor: {
      available: meteorOk,
      reasonKey: meteorOk ? 'none' : 'afterSunset',
    },
    airplane: {
      available: true,
      reasonKey: 'none',
    },
    fireworks: {
      available: fireworksOk,
      reasonKey: fireworksOk ? 'none' : 'duskNight',
    },
    lightning: {
      available: lightningOk,
      reasonKey: lightningOk ? 'none' : 'stormCloud',
    },
    rainbow: {
      available: rainbowOk,
      reasonKey: rainbowOk ? 'none' : (!rainbowSunOk ? 'rainbowSunAlt' : 'rainbowMoisture'),
    },
  };
}

/**
 * 상층 습도·운량·기온으로부터 비행운 형성 강도(0.25~1.0)를 계산합니다.
 */
export function computeContrailStrength(obs: ToyboxWeatherInput | null | undefined): number {
  const humidity = num(obs?.humidity, 55);
  const highCloud = num(obs?.high, 0);
  const totalCloud = num(obs?.total, 0);
  const t2m = num(obs?.t2mC, 15);

  let score = 0.28;
  if (humidity >= 45) score += Math.min(0.45, ((humidity - 45) / 40) * 0.45);
  if (highCloud >= 12) score += Math.min(0.32, (highCloud / 60) * 0.32);
  else if (totalCloud >= 25) score += Math.min(0.18, (totalCloud / 80) * 0.18);
  if (t2m <= 20) score += Math.min(0.18, ((20 - t2m) / 25) * 0.18);
  return Math.max(0.25, Math.min(1.0, score));
}

export function toyboxLabel(id: ToyboxItemId, lang: Language): string {
  switch (id) {
    case 'meteor':
      return L3(lang, '유성우', 'Meteors', '流星群');
    case 'airplane':
      return L3(lang, '비행기', 'Plane', '飛行機');
    case 'fireworks':
      return L3(lang, '불꽃놀이', 'Fireworks', '花火');
    case 'lightning':
      return L3(lang, '번개', 'Lightning', '稲妻');
    case 'rainbow':
      return L3(lang, '무지개', 'Rainbow', '虹');
  }
}

export function toyboxDisabledReason(reasonKey: ToyboxItemStatus['reasonKey'], lang: Language): string {
  switch (reasonKey) {
    case 'afterSunset':
      return L3(lang, '해 진 뒤 활성', 'Available after sunset', '日没後に有効');
    case 'duskNight':
      return L3(lang, '노을·야간에 활성', 'Available at dusk & night', '夕暮れ・夜間に有効');
    case 'stormCloud':
      return L3(lang, '흐림·비 조건에서 활성', 'Needs cloudy or rainy sky', '曇り・雨天時に有効');
    case 'rainbowSunAlt':
      return L3(lang, '태양 고도 0~42°에서 활성', 'Needs sun alt 0–42°', '太陽高度0〜42°で有効');
    case 'rainbowMoisture':
      return L3(lang, '비·높은 습도에서 활성', 'Needs rain or high humidity', '雨・高湿度時に有効');
    default:
      return '';
  }
}
