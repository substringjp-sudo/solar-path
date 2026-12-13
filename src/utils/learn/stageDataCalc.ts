/**
 * stageDataCalc.ts — 위성 지도 · 우주(지구본) 데이터 페이지 및 DEM 지형 텔레메트리 계산 유틸.
 *
 * 순수 TypeScript 계산 모듈(react-native 미참조).
 */
import SunCalc from 'suncalc';
import {
  getCelestialEvents,
  getMoonPhase,
  getSeasonMarkers,
  getSublunarPoint,
  getSubsolarPoint,
  getSunDeclinationAndEquationOfTime,
  getSunPosition,
} from '../astronomy/celestial';
import { sunAngularRadiusRad } from '../sunAngularRadius';
import { D2R } from '../math';
import { L3, type Language } from '../ui/i18n';
import type { KpInfo } from '../astronomy/auroraModel';

export interface DemTelemetrySample {
  groundElevM: number;
  peakElevM: number | null;
  peakDistKm: number | null;
  peakAzDeg: number | null;
  westHorizonDeg: number | null;
}

function decodeTerrariumPx(rgba: Uint8Array, w: number, h: number, x: number, y: number): number {
  const cx = x < 0 ? 0 : x >= w ? w - 1 : x;
  const cy = y < 0 ? 0 : y >= h ? h - 1 : y;
  const off = (cy * w + cx) * 4;
  const a = rgba[off + 3];
  const r = rgba[off];
  const g = rgba[off + 1];
  const b = rgba[off + 2];
  if (a < 128 || (r === 0 && g === 0 && b === 0)) return 0;
  return r * 256 + g + b / 256 - 32768;
}

/**
 * 캐시된 Terrarium DEM RGBA 버퍼에서 화면 중심(u, v)의 지면 고도,
 * 주변 최고봉(고도·거리·방위), 서쪽 지평선 차단 각도를 샘플링합니다.
 */
export function sampleDemTelemetry(
  spanKm: number,
  centerU: number,
  centerV: number,
  demW: number,
  demH: number,
  demRgba: Uint8Array,
): DemTelemetrySample | null {
  if (demW <= 2 || demH <= 2 || spanKm <= 0) return null;
  if (centerU < 0.05 || centerU > 0.95 || centerV < 0.05 || centerV > 0.95) return null;

  const sampleAtUv = (u: number, v: number): number => {
    const px = Math.round(Math.max(0, Math.min(1, u)) * (demW - 1));
    const py = Math.round(Math.max(0, Math.min(1, v)) * (demH - 1));
    return decodeTerrariumPx(demRgba, demW, demH, px, py);
  };

  const groundElevM = Math.max(0, Math.round(sampleAtUv(centerU, centerV)));
  const searchKm = Math.max(6, Math.min(28, spanKm * 0.24));
  const halfUv = searchKm / spanKm;
  const gridN = 15;

  let peakElevM = groundElevM;
  let peakDistKm = 0;
  let peakAzDeg = 0;
  let foundPeak = false;

  for (let iy = -gridN; iy <= gridN; iy++) {
    const dv = (iy / gridN) * halfUv;
    const v = centerV + dv;
    if (v < 0.02 || v > 0.98) continue;
    for (let ix = -gridN; ix <= gridN; ix++) {
      const du = (ix / gridN) * halfUv;
      const u = centerU + du;
      if (u < 0.02 || u > 0.98) continue;
      const distKm = Math.hypot(du * spanKm, dv * spanKm);
      if (distKm > searchKm) continue;
      const elev = sampleAtUv(u, v);
      if (elev > peakElevM + 5) {
        peakElevM = elev;
        peakDistKm = distKm;
        // +du = 동(+X), +dv = 남(+Z) → 북쪽 기준 시계방향 방위각
        peakAzDeg = ((Math.atan2(du, -dv) * 180) / Math.PI + 360) % 360;
        foundPeak = true;
      }
    }
  }

  // 서쪽(방위 240°~300°) 5개 광선으로 일몰 산 그림자 차단각 계산
  let maxWestAngle = 0;
  const westAzList = [240, 255, 270, 285, 300];
  for (const az of westAzList) {
    const rad = az * D2R;
    const sinA = Math.sin(rad);
    const cosA = Math.cos(rad);
    for (let s = 1; s <= 12; s++) {
      const distKm = (searchKm * s) / 12;
      if (distKm < 0.8) continue;
      const u = centerU + (sinA * distKm) / spanKm;
      const v = centerV - (cosA * distKm) / spanKm;
      if (u < 0.01 || u > 0.99 || v < 0.01 || v > 0.99) break;
      const elev = sampleAtUv(u, v);
      const curvDropM = (distKm * distKm * 1000) / (2 * 6371);
      const diffM = elev - groundElevM - curvDropM;
      if (diffM > 0) {
        const angDeg = (Math.atan2(diffM, distKm * 1000) * 180) / Math.PI;
        if (angDeg > maxWestAngle) maxWestAngle = angDeg;
      }
    }
  }

  return {
    groundElevM,
    peakElevM: foundPeak ? Math.round(peakElevM) : null,
    peakDistKm: foundPeak ? Number(peakDistKm.toFixed(1)) : null,
    peakAzDeg: foundPeak ? Math.round(peakAzDeg) : null,
    westHorizonDeg: Number(maxWestAngle.toFixed(2)),
  };
}

export function fmtLocalClock(date: Date | null | undefined, tzHours: number): string {
  if (!date || Number.isNaN(date.getTime())) return '--:--';
  const d = new Date(date.getTime() + tzHours * 3600_000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

export function fmtCoordPair(lat: number, lon: number): string {
  const latStr = `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'}`;
  const wLon = ((((lon + 180) % 360) + 360) % 360) - 180;
  const lonStr = `${Math.abs(wLon).toFixed(2)}°${wLon >= 0 ? 'E' : 'W'}`;
  return `${latStr}, ${lonStr}`;
}

export function cardinalLabel(azDeg: number, language: Language): string {
  const dirsKo = ['북', '북동', '동', '남동', '남', '남서', '서', '북서'];
  const dirsEn = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const dirsJa = ['北', '北東', '東', '南東', '南', '南西', '西', '北西'];
  const idx = Math.round((((azDeg % 360) + 360) % 360) / 45) % 8;
  return L3(language, dirsKo[idx], dirsEn[idx], dirsJa[idx]);
}

export interface SatelliteDataReport {
  sunAltDeg: number;
  sunAzDeg: number;
  sunriseStr: string;
  sunsetStr: string;
  civilDawnStr: string;
  civilDuskStr: string;
  nauticalDuskStr: string;
  astroDuskStr: string;
  localSolarTimeStr: string;
  shadowOnsetStr: string | null;
  shadowLeadMin: number | null;
  imageryMPerPx: number;
  demMPerPx: number;
}

export function computeSatelliteData(args: {
  lat: number;
  lon: number;
  blockZoom: number;
  westHorizonDeg: number | null;
  date: Date;
  tzHours: number;
}): SatelliteDataReport {
  const { lat, lon, blockZoom, westHorizonDeg, date, tzHours } = args;
  const sun = getSunPosition(date, lat, lon);
  const events = getCelestialEvents(date, lat, lon);
  const sc = SunCalc.getTimes(date, lat, lon);

  // 현지 진태양시(Local True Solar Time)
  const { equationOfTimeMinutes } = getSunDeclinationAndEquationOfTime(date);
  const utcMin = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
  const solarMin = (((utcMin + lon * 4 + equationOfTimeMinutes) % 1440) + 1440) % 1440;
  const solarH = Math.floor(solarMin / 60);
  const solarM = Math.floor(solarMin % 60);
  const localSolarTimeStr = `${String(solarH).padStart(2, '0')}:${String(solarM).padStart(2, '0')}`;

  // 해 질 무렵 서쪽 산 그림자가 덮이기 시작하는 시각 추정
  let shadowOnsetStr: string | null = null;
  let shadowLeadMin: number | null = null;
  if (westHorizonDeg != null && westHorizonDeg > 0.4 && events.sunset && !Number.isNaN(events.sunset.getTime())) {
    const sunsetMs = events.sunset.getTime();
    for (let m = 2; m <= 90; m += 2) {
      const probe = new Date(sunsetMs - m * 60_000);
      const pos = getSunPosition(probe, lat, lon);
      if (pos.altitude >= westHorizonDeg) {
        shadowOnsetStr = fmtLocalClock(probe, tzHours);
        shadowLeadMin = m;
        break;
      }
    }
  }

  const z = Math.max(6, Math.min(13, Math.round(blockZoom || 10)));
  const cosLat = Math.max(0.15, Math.cos(lat * D2R));
  const mPerPx = (156543.03392 * cosLat) / Math.pow(2, z);

  return {
    sunAltDeg: sun.altitude,
    sunAzDeg: sun.azimuth,
    sunriseStr: fmtLocalClock(events.sunrise, tzHours),
    sunsetStr: fmtLocalClock(events.sunset, tzHours),
    civilDawnStr: fmtLocalClock(sc.dawn, tzHours),
    civilDuskStr: fmtLocalClock(sc.dusk, tzHours),
    nauticalDuskStr: fmtLocalClock(sc.nauticalDusk, tzHours),
    astroDuskStr: fmtLocalClock(sc.night, tzHours),
    localSolarTimeStr,
    shadowOnsetStr,
    shadowLeadMin,
    imageryMPerPx: mPerPx,
    demMPerPx: mPerPx,
  };
}

export interface SpaceDataReport {
  subsolarCoord: string;
  sublunarCoord: string;
  daylightAreaPct: number;
  earthSunDistAU: number;
  earthSunDistMKm: number;
  sunAngularDiamArcmin: number;
  sunDeclinationDeg: number;
  nextSeasonLabel: string;
  nextSeasonDateStr: string;
  nextSeasonDaysLeft: number;
  auroraKp: number;
  auroraMinLatDeg: number;
  auroraLevelLabel: string;
  auroraSourceLabel: string;
  moonPhaseLabel: string;
  moonIllumPct: number;
  moonAgeDays: number;
  moonriseStr: string;
  moonsetStr: string;
  globalCloudLayerOn: boolean;
  globalCloudMeanPct: number;
}

function moonPhaseName(phase01: number, language: Language): string {
  if (phase01 < 0.03 || phase01 >= 0.97) return L3(language, '삭 (신월)', 'New Moon', '新月');
  if (phase01 < 0.22) return L3(language, '초승달', 'Waxing Crescent', '三日月');
  if (phase01 < 0.28) return L3(language, '상현달', 'First Quarter', '上弦の月');
  if (phase01 < 0.47) return L3(language, '상현망간달', 'Waxing Gibbous', '十三夜月');
  if (phase01 < 0.53) return L3(language, '보름달 (망)', 'Full Moon', '満月');
  if (phase01 < 0.72) return L3(language, '하현망간달', 'Waning Gibbous', '更待月');
  if (phase01 < 0.78) return L3(language, '하현달', 'Last Quarter', '下弦の月');
  return L3(language, '그믐달', 'Waning Crescent', '有明月');
}

export function computeSpaceData(args: {
  date: Date;
  lat: number;
  lon: number;
  tzHours: number;
  auroraInfo: KpInfo | null;
  globalCloudLayerOn: boolean;
  language: Language;
}): SpaceDataReport {
  const { date, lat, lon, tzHours, auroraInfo, globalCloudLayerOn, language } = args;
  const subsolar = getSubsolarPoint(date);
  const sublunar = getSublunarPoint(date);

  // 대기 굴절 + 태양 시반경(90.833°) 반영 시 지구 표면 중 낮(햇빛이 닿는) 면적 비율
  const daylightAreaPct = ((1 - Math.cos(90.833 * D2R)) / 2) * 100;

  // 지구–태양 거리 (AU 및 백만 km) — J2000 평균근점이각 기반
  const jd = date.getTime() / 86400000 + 2440587.5;
  const n = jd - 2451545.0;
  const gRad = ((357.528 + 0.9856003 * n) % 360) * D2R;
  const earthSunDistAU = 1.00014 - 0.01671 * Math.cos(gRad) - 0.00014 * Math.cos(2 * gRad);
  const earthSunDistMKm = earthSunDistAU * 149.59787;

  const sunAngularDiamArcmin = (sunAngularRadiusRad(date.getTime()) * 2 * (180 / Math.PI)) * 60;
  const { declination } = getSunDeclinationAndEquationOfTime(date);
  const sunDeclinationDeg = declination * (180 / Math.PI);

  // 다음 분점 · 지점 계산
  const year = date.getUTCFullYear();
  const buildMarkers = (y: number) => {
    const m = getSeasonMarkers(y);
    return [
      { label: L3(language, '춘분', 'Vernal Equinox', '春分'), date: m.springEquinox },
      { label: L3(language, '하지', 'Summer Solstice', '夏至'), date: m.summerSolstice },
      { label: L3(language, '추분', 'Autumnal Equinox', '秋分'), date: m.autumnEquinox },
      { label: L3(language, '동지', 'Winter Solstice', '冬至'), date: m.winterSolstice },
    ];
  };
  const candidates = [...buildMarkers(year), ...buildMarkers(year + 1)];
  const nowMs = date.getTime();
  const next = candidates.find((c) => c.date.getTime() > nowMs) ?? candidates[0];
  const nextSeasonDaysLeft = Math.max(0, Math.ceil((next.date.getTime() - nowMs) / 86400_000));
  const nextSeasonDateStr = `${next.date.getUTCFullYear()}.${String(next.date.getUTCMonth() + 1).padStart(2, '0')}.${String(next.date.getUTCDate()).padStart(2, '0')}`;

  // 오로라 Kp 및 관측 가능 최저 위도
  const kp = auroraInfo?.kp ?? 2.0;
  const auroraMinLatDeg = Math.max(40, Math.min(72, Math.round(67 - kp * 2.2)));
  const auroraLevelLabel = kp >= 7
    ? L3(language, '강한 지자기 폭풍', 'Strong Storm', '強い磁気嵐')
    : kp >= 5
      ? L3(language, '지자기 폭풍', 'Geomagnetic Storm', '磁気嵐')
      : kp >= 4
        ? L3(language, '활발', 'Active', '活発')
        : L3(language, '평온', 'Quiet', '静穏');
  const auroraSourceLabel = auroraInfo?.source === 'observed'
    ? L3(language, 'NOAA 실측', 'NOAA Observed', 'NOAA実測')
    : auroraInfo?.source === 'estimated'
      ? L3(language, 'NOAA 추정', 'NOAA Estimated', 'NOAA推定')
      : auroraInfo?.source === 'predicted'
        ? L3(language, 'NOAA 예보', 'NOAA Forecast', 'NOAA予報')
        : L3(language, '계절 평균', 'Seasonal Mean', '季節平均');

  // 달 위상 · 월령 · 월출/월몰
  const moonIllum = SunCalc.getMoonIllumination(date);
  const mp = getMoonPhase(date);
  const events = getCelestialEvents(date, lat, lon);

  return {
    subsolarCoord: fmtCoordPair(subsolar.latitude, subsolar.longitude),
    sublunarCoord: fmtCoordPair(sublunar.latitude, sublunar.longitude),
    daylightAreaPct: Number(daylightAreaPct.toFixed(1)),
    earthSunDistAU: Number(earthSunDistAU.toFixed(4)),
    earthSunDistMKm: Number(earthSunDistMKm.toFixed(1)),
    sunAngularDiamArcmin: Number(sunAngularDiamArcmin.toFixed(1)),
    sunDeclinationDeg: Number(sunDeclinationDeg.toFixed(1)),
    nextSeasonLabel: next.label,
    nextSeasonDateStr,
    nextSeasonDaysLeft,
    auroraKp: Number(kp.toFixed(1)),
    auroraMinLatDeg,
    auroraLevelLabel,
    auroraSourceLabel,
    moonPhaseLabel: moonPhaseName(moonIllum.phase, language),
    moonIllumPct: Math.round(mp.fraction * 100),
    moonAgeDays: Number((moonIllum.phase * 29.530588).toFixed(1)),
    moonriseStr: fmtLocalClock(events.moonrise, tzHours),
    moonsetStr: fmtLocalClock(events.moonset, tzHours),
    globalCloudLayerOn,
    globalCloudMeanPct: 67,
  };
}
