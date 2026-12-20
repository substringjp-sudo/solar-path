import React from 'react';
import SunCalc from 'suncalc';
import { FlexWidget, SvgWidget, TextWidget } from 'react-native-android-widget';

export interface SkySector {
  /** 실효 운량 (0~100%) */
  cloudPct: number;
  /** 저층·중층·상층 운량 (0~100%, 선택) */
  lowPct?: number;
  midPct?: number;
  highPct?: number;
  /** 강수량 (mm/h) */
  precipMm: number;
  /** 지상 상대습도 (0~100%, 선택) */
  humidityPct?: number;
  /** 지상 시정 (m, 선택) */
  visibilityM?: number;
}

export interface SkySectors {
  center: SkySector;
  N: SkySector;
  E: SkySector;
  S: SkySector;
  W: SkySector;
}

export interface WidgetData {
  lat: number;
  lon: number;
  updatedAtMs: number;
  sectors: SkySectors;
}

interface SunsetWidgetProps {
  data: WidgetData;
  widgetWidth?: number;
  widgetHeight?: number;
}

type SectorKey = keyof SkySectors;

const SIZE = 160;
const HALF = SIZE / 2;
const DOME_R = 54;
const ZENITH_R = 23;

const SECTOR_AZIMUTH: Record<Exclude<SectorKey, 'center'>, number> = {
  N: 0,
  E: 90,
  S: 180,
  W: 270,
};

const BAYER4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];

function bayer4(x: number, y: number): number {
  return (BAYER4[((y & 3) << 2) | (x & 3)] + 0.5) / 16;
}

function hash2(x: number, y: number): number {
  const v = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return v - Math.floor(v);
}

function angularDiffDeg(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** 고도(0°=지평선, 90°=천정)·방위(북 0° 시계)를 전천구 돔 좌표로 투영 */
function projectDome(altDeg: number, azDeg: number, maxR = DOME_R - 2): { x: number; y: number } {
  const azRad = (azDeg * Math.PI) / 180;
  const altClamped = Math.max(0, Math.min(90, altDeg));
  const r = (1 - altClamped / 90) * maxR;
  return {
    x: Number((HALF + Math.sin(azRad) * r).toFixed(1)),
    y: Number((HALF - Math.cos(azRad) * r).toFixed(1)),
  };
}

interface SectorPaint {
  base: string;
  /** 원 테두리(지평선) 쪽으로 갈수록 섞이는 지평선 산란 색 */
  horizon: string;
  cloudColor: string | null;
  cloudDensity: number;
  /** 상층 얇은 권운 위주일 때 반투명·실타래 느낌으로 표현 */
  highOnly: boolean;
  rain: boolean;
  stars: boolean;
}

function lerpHex(hexA: string, hexB: string, t: number): string {
  const k = Math.max(0, Math.min(1, t));
  const a = parseInt(hexA.slice(1), 16);
  const b = parseInt(hexB.slice(1), 16);
  const ar = (a >> 16) & 255, ag = (a >> 8) & 255, ab = a & 255;
  const br = (b >> 16) & 255, bg = (b >> 8) & 255, bb = b & 255;
  const r = Math.round(ar + (br - ar) * k);
  const g = Math.round(ag + (bg - ag) * k);
  const bl = Math.round(ab + (bb - ab) * k);
  return `#${((1 << 24) | (r << 16) | (g << 8) | bl).toString(16).slice(1)}`;
}

/** 시정(m)·상대습도(%) 기반 미(Mie) 산란 혼탁도 (0=극맑음, 1=짙은 연무/습윤) */
function computeHazeFactor(sector: SkySector): number {
  const hasVis = sector.visibilityM != null && sector.visibilityM > 0;
  const hasRh = sector.humidityPct != null;
  if (!hasVis && !hasRh) return 0.28; // 관측치 미수신 시 도심 보통 맑음 기준
  const visKm = hasVis ? sector.visibilityM! / 1000 : 18;
  const visHaze = Math.max(0, Math.min(1, (26 - visKm) / 23));
  const rh = hasRh ? sector.humidityPct! : 52;
  const rhHaze = Math.max(0, Math.min(1, (rh - 38) / 54));
  return Math.max(0, Math.min(1, Math.max(visHaze, rhHaze * 0.85) + 0.14 * Math.min(visHaze, rhHaze)));
}

function computeSectorPaint(
  key: SectorKey,
  sector: SkySector,
  sunAltDeg: number,
  sunAzDeg: number,
  moonLit: number,
): SectorPaint {
  const high = Math.max(0, Math.min(100, sector.highPct ?? 0));
  const lowMid = Math.max(sector.lowPct ?? 0, sector.midPct ?? 0);
  const cloud = Math.max(0, Math.min(100, Math.max(sector.cloudPct, lowMid, Math.round(high * 0.75))));
  const highOnly = sector.highPct != null && high >= 10 && lowMid < 15;
  const rain = sector.precipMm >= 0.15;
  const isNight = sunAltDeg < -6;
  const isTwilight = sunAltDeg >= -6 && sunAltDeg <= 10;
  const haze = computeHazeFactor(sector);

  const sunAlign =
    key === 'center'
      ? 0.4
      : Math.max(0, Math.cos((angularDiffDeg(SECTOR_AZIMUTH[key], sunAzDeg) * Math.PI) / 180));

  // 1) 강수
  if (rain) {
    if (isNight) {
      return {
        base: '#141C2B',
        horizon: '#2C3B54',
        cloudColor: lerpHex('#354561', '#4C6082', moonLit),
        cloudDensity: 0.48,
        highOnly: false,
        rain: true,
        stars: false,
      };
    }
    if (isTwilight) return { base: '#2D2C3E', horizon: '#77718C', cloudColor: '#4B4861', cloudDensity: 0.48, highOnly: false, rain: true, stars: false };
    return { base: '#4C5C72', horizon: '#B8C4D2', cloudColor: '#6E7F96', cloudDensity: 0.48, highOnly: false, rain: true, stars: false };
  }

  // 2) 흐림 (75%+, 상층 얇은 권운만 있는 경우는 파란 하늘이 비치도록 아래 분기로 통과)
  if (cloud >= 75 && !highOnly) {
    if (isNight) {
      return {
        base: '#1B253A',
        horizon: '#3B4D6E',
        cloudColor: lerpHex('#4B5E80', '#6980A6', moonLit),
        cloudDensity: 0.44,
        highOnly: false,
        rain: false,
        stars: false,
      };
    }
    if (isTwilight) {
      return sunAlign >= 0.5
        ? { base: '#5A3E48', horizon: '#D19382', cloudColor: '#9E6A60', cloudDensity: 0.44, highOnly: false, rain: false, stars: false }
        : { base: '#34384E', horizon: '#8E94AE', cloudColor: '#525872', cloudDensity: 0.42, highOnly: false, rain: false, stars: false };
    }
    return { base: '#6D7D92', horizon: '#D8E1EC', cloudColor: '#95A3B6', cloudDensity: 0.42, highOnly: false, rain: false, stars: false };
  }

  // 3) 노을 / 여명 (-6° ~ 10°): 태양 고도에 따라 오후 하늘 → 블루아워·노을로 연속 전환
  if (isTwilight) {
    const hasCloud = cloud >= 5;
    const density = hasCloud ? 0.16 + ((cloud - 5) / 70) * 0.56 : 0;
    const twDepth = Math.max(0, Math.min(1, (10 - sunAltDeg) / 16)); // 10°→0, -6°→1
    if (sunAlign >= 0.55) {
      return {
        base: lerpHex('#5B7EA8', '#A84E3B', 0.35 + 0.65 * twDepth),
        horizon: lerpHex('#F4D6B8', '#FFA15E', 0.35 + 0.65 * twDepth),
        cloudColor: hasCloud ? '#FCD19C' : null,
        cloudDensity: density,
        highOnly,
        rain: false,
        stars: false,
      };
    }
    if (key === 'center' || sunAlign >= 0.2) {
      return {
        base: lerpHex('#4F82BC', '#25325E', twDepth),
        horizon: lerpHex('#DCE8F7', '#E3A498', 0.25 + 0.75 * twDepth),
        cloudColor: hasCloud ? lerpHex('#F2F6FC', '#E4A494', twDepth) : null,
        cloudDensity: density,
        highOnly,
        rain: false,
        stars: false,
      };
    }
    return {
      base: lerpHex('#4574AE', '#1B2952', twDepth),
      horizon: lerpHex('#CFE0F5', '#95A2CC', 0.25 + 0.75 * twDepth),
      cloudColor: hasCloud ? lerpHex('#E6EEF8', '#7C88AD', twDepth) : null,
      cloudDensity: density,
      highOnly,
      rain: false,
      stars: false,
    };
  }

  // 4) 밤 (-6° 미만): 달빛·도시광에 은은히 비치는 밤구름과 별밤 구분 강화
  if (isNight) {
    const hasCloud = cloud >= 8;
    const density = hasCloud ? 0.16 + ((cloud - 8) / 67) * 0.50 : 0;
    return {
      base: lerpHex('#081024', '#101D3D', moonLit * 0.65),
      horizon: lerpHex('#1F335C', '#314C7E', moonLit * 0.65),
      cloudColor: hasCloud ? lerpHex('#475A7A', '#6D85AD', moonLit) : null,
      cloudDensity: density,
      highOnly,
      rain: false,
      stars: cloud < 55 || highOnly,
    };
  }

  // 5) 낮: 태양 고도 + 연무/습도(Mie 탈색) + 상층 박막 베일에 맞춰 천정~지평선 색을 물리적으로 결정
  const hasCloud = cloud >= 5;
  const density = hasCloud ? 0.16 + ((cloud - 5) / 70) * 0.56 : 0;
  // 태양 고도가 높을수록(10°→65°) 레일리 파랑이 선명하고, 겨울/오후 저고도는 차분하고 연해짐
  const sunHighW = Math.max(0, Math.min(1, (sunAltDeg - 10) / 50));
  const clearDeep = lerpHex('#5B95D1', '#387EC7', sunHighW);
  // 연무·습도(haze)와 상층 박막 권운(highPct)이 많을수록 미 산란으로 하얗게 탈색
  const veilWash = highOnly ? (high / 100) * 0.24 : (cloud / 100) * 0.14;
  const wash = Math.max(0, Math.min(0.68, haze * 0.52 + veilWash));
  const base = lerpHex(clearDeep, '#B9D4EE', wash);
  const horizon = lerpHex('#E4F1FC', '#F3F7FB', Math.min(1, 0.35 + haze * 0.55));
  return {
    base,
    horizon,
    cloudColor: hasCloud ? '#FFFFFF' : null,
    cloudDensity: density,
    highOnly,
    rain: false,
    stars: false,
  };
}

const GRID_STEP = 3;
type RGB = [number, number, number];

function hexToRgb(hex: string): RGB {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToQuantizedHex(r: number, g: number, b: number, dither: number, q = 16): string {
  const jitter = (dither - 0.5) * (q * 0.85);
  const quant = (v: number) => Math.max(0, Math.min(255, Math.round((v + jitter) / q) * q));
  return `#${((1 << 24) | (quant(r) << 16) | (quant(g) << 8) | quant(b)).toString(16).slice(1)}`;
}

function smoothstep01(t: number): number {
  const k = Math.max(0, Math.min(1, t));
  return k * k * (3 - 2 * k);
}

/** 돔 좌표(dx, dy, r)에 대한 center + 인접 2방위 연속 가중치 (합 = 1) */
function sectorWeightsAt(dx: number, dy: number, r: number): Array<[SectorKey, number]> {
  const radialT = smoothstep01((r - ZENITH_R * 0.55) / (DOME_R * 0.72 - ZENITH_R * 0.55));
  const wCenter = 1 - radialT;
  if (radialT <= 0.001) return [['center', 1]];

  const az = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
  const ringOrder: Array<Exclude<SectorKey, 'center'>> = ['N', 'E', 'S', 'W'];
  const qIdx = Math.floor(az / 90) % 4;
  const frac = smoothstep01((az - qIdx * 90) / 90);
  const kA = ringOrder[qIdx];
  const kB = ringOrder[(qIdx + 1) % 4];

  const out: Array<[SectorKey, number]> = [];
  if (wCenter > 0.001) out.push(['center', wCenter]);
  const wA = radialT * (1 - frac);
  const wB = radialT * frac;
  if (wA > 0.001) out.push([kA, wA]);
  if (wB > 0.001) out.push([kB, wB]);
  return out;
}

function sampleRampRgb(ramp: readonly RGB[], t: number): RGB {
  const pos = Math.max(0, Math.min(1, t)) * (ramp.length - 1);
  const i0 = Math.floor(pos);
  const i1 = Math.min(ramp.length - 1, i0 + 1);
  const f = pos - i0;
  const a = ramp[i0];
  const b = ramp[i1];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

function sectorOfDirection(dx: number, dy: number, dist2: number): SectorKey {
  if (dist2 <= ZENITH_R * ZENITH_R) return 'center';
  if (Math.abs(dy) >= Math.abs(dx)) return dy < 0 ? 'N' : 'S';
  return dx > 0 ? 'E' : 'W';
}

/** 픽셀 격자 기반 전천구 돔 베이스(5구역 연속 보간 + 고도·산란각 물리 그라데이션) + 배경과 분리되는 어두운 픽셀·지터 테두리 */
function buildPixelDomeBaseAndRim(
  paints: Record<SectorKey, SectorPaint>,
  sectors: SkySectors,
  sunAltDeg: number,
  sunAzDeg: number,
  rimColor: string,
): { baseSvg: string; rimSvg: string } {
  // 구역별 5단계(90° 편광대 가장 깊은 파랑 → 천정/상공 → 중공 → 하공 → 지평선) RGB 팔레트 사전 계산
  const rampsRgb = {} as Record<SectorKey, [RGB, RGB, RGB, RGB, RGB]>;
  const hazeBySector = {} as Record<SectorKey, number>;
  const overcastBySector = {} as Record<SectorKey, number>;
  const isDayClear = sunAltDeg > 10;
  (['N', 'E', 'S', 'W', 'center'] as SectorKey[]).forEach(k => {
    const p = paints[k];
    const h = computeHazeFactor(sectors[k]);
    hazeBySector[k] = h;
    const isOv = p.rain || (sectors[k].cloudPct >= 75 && !p.highOnly);
    overcastBySector[k] = isOv ? 1 : 0;
    const bandDeep = isDayClear && !isOv
      ? lerpHex(p.base, '#2E6CB5', 0.20 * (1 - h * 0.85))
      : p.base;
    rampsRgb[k] = [
      hexToRgb(bandDeep),
      hexToRgb(p.base),
      hexToRgb(lerpHex(p.base, p.horizon, 0.34)),
      hexToRgb(lerpHex(p.base, p.horizon, 0.68)),
      hexToRgb(p.horizon),
    ];
  });

  // 태양 3D 단위벡터 (동=+x, 북=+y, 위=+z)
  const sunAltRad = (Math.max(-6, sunAltDeg) * Math.PI) / 180;
  const sunAzRad = (sunAzDeg * Math.PI) / 180;
  const sx = Math.cos(sunAltRad) * Math.sin(sunAzRad);
  const sy = Math.cos(sunAltRad) * Math.cos(sunAzRad);
  const sz = Math.sin(sunAltRad);

  const baseByColor = new Map<string, string>();
  const minC = Math.floor((HALF - DOME_R - 2) / GRID_STEP) * GRID_STEP;
  const maxC = Math.ceil((HALF + DOME_R + 2) / GRID_STEP) * GRID_STEP;
  const fillR = DOME_R + 2;

  for (let y = minC; y <= maxC; y += GRID_STEP) {
    for (let x = minC; x <= maxC; x += GRID_STEP) {
      const cx = x + GRID_STEP * 0.5;
      const cy = y + GRID_STEP * 0.5;
      const dx = cx - HALF;
      const dy = cy - HALF;
      const r = Math.hypot(dx, dy);
      if (r > fillR) continue;

      const gx = Math.floor(x / GRID_STEP);
      const gy = Math.floor(y / GRID_STEP);
      const dither = bayer4(gx, gy) * 0.65 + hash2(gx, gy) * 0.35;

      // 동·서·남·북과 천정(center) 사이를 연속 가중치로 블렌딩해 경계 단절 제거
      const weights = sectorWeightsAt(dx, dy, r);
      let h = 0;
      let overcastW = 0;
      for (let i = 0; i < weights.length; i++) {
        const [k, w] = weights[i];
        h += hazeBySector[k] * w;
        overcastW += overcastBySector[k] * w;
      }

      // 연속 시선 고도 + 태양 산란각(90° 편광대 심화 & 태양 주변 전방산란 백화)
      const radFrac = Math.min(1, r / DOME_R);
      const viewAltRad = ((1 - radFrac) * Math.PI) / 2;
      const cosView = Math.cos(viewAltRad);
      const invR = r > 1e-3 ? 1 / r : 0;
      const vx = cosView * (dx * invR);
      const vy = cosView * (-dy * invR);
      const vz = Math.sin(viewAltRad);
      const cosGamma = Math.max(-1, Math.min(1, vx * sx + vy * sy + vz * sz));

      // 지평선으로 갈수록 대기질량 증가 → 연속적으로 밝아짐 (흐림 가중치에 따라 편광대·광휘도 완만히 감쇠)
      const baseT = Math.pow(radFrac, 1.55 - 0.35 * h);
      const clearW = sunAltDeg >= -6 ? 1 - overcastW : 0;
      let skyT = Math.max(0, Math.min(1, 0.22 + baseT * 0.78));
      if (clearW > 0.001) {
        const band90 = Math.exp(-(cosGamma * cosGamma) / 0.22) * (1 - radFrac * 0.65) * (1 - h * 0.75);
        const aureole = Math.pow(Math.max(0, cosGamma), 3.0) * (0.24 + 0.36 * h);
        const clearT = Math.max(0, Math.min(1, baseT * 0.78 + 0.22 - 0.24 * band90 + 0.42 * aureole));
        skyT = skyT * (1 - clearW) + clearT * clearW;
      }

      let fr = 0, fg = 0, fb = 0;
      for (let i = 0; i < weights.length; i++) {
        const [k, w] = weights[i];
        const rgb = sampleRampRgb(rampsRgb[k], skyT);
        fr += rgb[0] * w;
        fg += rgb[1] * w;
        fb += rgb[2] * w;
      }
      const col = rgbToQuantizedHex(fr, fg, fb, dither, 14);
      const seg = `M${x} ${y}h${GRID_STEP + 0.15}v${GRID_STEP + 0.15}h-${GRID_STEP + 0.15}z`;
      baseByColor.set(col, (baseByColor.get(col) ?? '') + seg);
    }
  }

  let baseSvg = '';
  baseByColor.forEach((d, fill) => {
    baseSvg += `<path d="${d}" fill="${fill}"/>`;
  });
  // 흰색 배경과 하늘 원이 깔끔하고 명확하게 구분되는 단단한 원형 테두리
  const rimSvg = `<circle cx="${HALF}" cy="${HALF}" r="${DOME_R}" fill="none" stroke="${rimColor}" stroke-opacity="0.65" stroke-width="1.8"/>`;
  return { baseSvg, rimSvg };
}

function buildDotDitherOverlay(paints: Record<SectorKey, SectorPaint>, sectors: SkySectors): string {
  const step = GRID_STEP;
  const cloudRgbMap = {} as Record<SectorKey, RGB | null>;
  (['N', 'E', 'S', 'W', 'center'] as SectorKey[]).forEach(k => {
    cloudRgbMap[k] = paints[k].cloudColor ? hexToRgb(paints[k].cloudColor!) : null;
  });

  const cloudByStyle = new Map<string, { color: string; opacity: string; d: string }>();
  let rainD = '';
  let starDimD = '';
  let starBrightD = '';

  const minC = Math.floor((HALF - DOME_R - 2) / step) * step;
  const maxC = Math.ceil((HALF + DOME_R + 2) / step) * step;
  for (let y = minC; y <= maxC; y += step) {
    for (let x = minC; x <= maxC; x += step) {
      const cx = x + step * 0.5;
      const cy = y + step * 0.5;
      const dx = cx - HALF;
      const dy = cy - HALF;
      const r = Math.hypot(dx, dy);
      if (r > DOME_R + 1.5) continue;

      const gx = Math.floor(x / step);
      const gy = Math.floor(y / step);
      const threshold = bayer4(gx, gy);
      const edgeDither = threshold * 0.65 + hash2(gx, gy) * 0.35;

      // 5구역 구름 밀도·색·강수·별 가중치를 연속 보간해 경계 단절 제거
      const weights = sectorWeightsAt(dx, dy, r);
      let cloudDensity = 0;
      let overcastW = 0;
      let highOnlyW = 0;
      let rainW = 0;
      let starsW = 0;
      let cr = 0, cg = 0, cb = 0, cW = 0;

      for (let i = 0; i < weights.length; i++) {
        const [k, w] = weights[i];
        const p = paints[k];
        const sec = sectors[k];
        const isOv = p.rain || (sec.cloudPct >= 75 && !p.highOnly);
        cloudDensity += p.cloudDensity * w;
        if (isOv) overcastW += w;
        if (p.highOnly) highOnlyW += w;
        if (p.rain) rainW += w;
        if (p.stars) starsW += w;
        const rgb = cloudRgbMap[k];
        if (rgb && p.cloudDensity > 0) {
          const cw = w * p.cloudDensity;
          cr += rgb[0] * cw; cg += rgb[1] * cw; cb += rgb[2] * cw; cW += cw;
        }
      }

      let cloudHit = false;
      if (cW > 0.001 && cloudDensity > 0.02) {
        const isHighDominant = highOnlyW > 0.55;
        const patch = isHighDominant
          ? 0.5 + 0.5 * Math.sin(gx * 0.14 + gy * 0.30 + 0.4) * Math.cos(gx * 0.08 - gy * 0.22)
          : 0.5 + 0.5 * Math.sin(gx * 0.19 + gy * 0.15 + 0.7) * Math.cos(gx * 0.16 - gy * 0.21);
        const detail = 0.5 + 0.5 * Math.sin(gx * 0.46 - gy * 0.31);
        const envelope = patch * 0.78 + detail * 0.22;
        const baseLocal = cloudDensity * (0.28 + envelope * 1.48);
        const ovLocal = 0.58 + envelope * 0.65;
        const local = baseLocal * (1 - overcastW) + ovLocal * overcastW;

        if (local > threshold) {
          cloudHit = true;
          const opacity = isHighDominant ? '0.58' : overcastW > 0.5 ? '0.94' : '0.84';
          const dot = Number((2.1 + overcastW * 0.7).toFixed(1));
          const col = rgbToQuantizedHex(cr / cW, cg / cW, cb / cW, edgeDither, 24);
          const styleKey = `${col}|${opacity}`;
          const prev = cloudByStyle.get(styleKey);
          const seg = `M${x} ${y}h${dot}v${dot}h-${dot}z`;
          if (prev) prev.d += seg;
          else cloudByStyle.set(styleKey, { color: col, opacity, d: seg });
        }
      }

      if (rainW > 0.35 && ((gx * 7 + gy * 13) % 13 === 0)) {
        rainD += `M${x} ${y}l-1 3`;
      }

      // 맑은 밤하늘 2단계 별 도트 (구름이 덮인 셀에는 별을 생략해 구름에 자연스럽게 가려짐)
      if (!cloudHit && starsW > 0.45) {
        if ((gx * 31 + gy * 53) % 67 === 0) {
          starBrightD += `M${x + 0.4} ${y + 0.4}h1.8v1.8h-1.8z`;
        } else if ((gx * 19 + gy * 37) % 23 === 0) {
          starDimD += `M${x + 0.8} ${y + 0.8}h1.2v1.2h-1.2z`;
        }
      }
    }
  }

  let out = '';
  if (starDimD) {
    out += `<path d="${starDimD}" fill="#CBD5E1" fill-opacity="0.65"/>`;
  }
  if (starBrightD) {
    out += `<path d="${starBrightD}" fill="#F8FAFC" fill-opacity="0.95"/>`;
  }
  cloudByStyle.forEach(({ color, opacity, d }) => {
    out += `<path d="${d}" fill="${color}" fill-opacity="${opacity}"/>`;
  });
  if (rainD) {
    out += `<path d="${rainD}" stroke="#93C5FD" stroke-width="1" stroke-opacity="0.65" fill="none"/>`;
  }
  return out;
}

/** 오늘 하루 태양 궤적(지평선 위 구간)을 밝은 하늘·구름 위에서도 또렷한 이중 점선 호로 투영 */
function renderSolarArc(now: Date, lat: number, lon: number, sunAltDeg: number): string {
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const startMs = dayStart.getTime();
  const pts: string[] = [];
  for (let m = 0; m <= 24 * 60; m += 20) {
    const p = SunCalc.getPosition(new Date(startMs + m * 60_000), lat, lon);
    const altDeg = (p.altitude * 180) / Math.PI;
    if (altDeg < 0) continue;
    const azDeg = ((p.azimuth * 180) / Math.PI + 180 + 360) % 360;
    const pt = projectDome(altDeg, azDeg, DOME_R - 2);
    pts.push(`${pts.length === 0 ? 'M' : 'L'}${pt.x} ${pt.y}`);
  }
  if (pts.length < 2) return '';
  const d = pts.join(' ');
  const lineColor = sunAltDeg <= 10 ? '#F97316' : '#F59E0B';
  return (
    `<path d="${d}" fill="none" stroke="#0F172A" stroke-opacity="0.32" stroke-width="2.1" stroke-dasharray="2.4 2.4" stroke-linecap="round"/>` +
    `<path d="${d}" fill="none" stroke="${lineColor}" stroke-opacity="0.88" stroke-width="1.25" stroke-dasharray="2.4 2.4" stroke-linecap="round"/>`
  );
}

/** 야간용 달 궤적(현재 시각 앞뒤 12시간 중 지평선 위 구간)을 은청색 이중 점선 호로 투영 */
function renderLunarArc(now: Date, lat: number, lon: number): string {
  const baseMs = now.getTime();
  const segs: string[] = [];
  let cur: string[] = [];
  for (let m = -12 * 60; m <= 12 * 60; m += 20) {
    const p = SunCalc.getMoonPosition(new Date(baseMs + m * 60_000), lat, lon);
    const altDeg = (p.altitude * 180) / Math.PI;
    if (altDeg < 0) {
      if (cur.length >= 2) segs.push(cur.join(' '));
      cur = [];
      continue;
    }
    const azDeg = ((p.azimuth * 180) / Math.PI + 180 + 360) % 360;
    const pt = projectDome(altDeg, azDeg, DOME_R - 2);
    cur.push(`${cur.length === 0 ? 'M' : 'L'}${pt.x} ${pt.y}`);
  }
  if (cur.length >= 2) segs.push(cur.join(' '));
  if (segs.length === 0) return '';
  const d = segs.join(' ');
  return (
    `<path d="${d}" fill="none" stroke="#050814" stroke-opacity="0.45" stroke-width="2.1" stroke-dasharray="2.4 2.4" stroke-linecap="round"/>` +
    `<path d="${d}" fill="none" stroke="#A5B4FC" stroke-opacity="0.82" stroke-width="1.2" stroke-dasharray="2.4 2.4" stroke-linecap="round"/>`
  );
}

/** 방위 글리프 (주간 다크 잉크 / 야간 라이트 잉크) */
function renderCardinal(
  letter: 'N' | 'E' | 'S' | 'W',
  cx: number,
  cy: number,
  accentColor: string,
  baseColor: string,
): string {
  const stroke = letter === 'N' ? accentColor : baseColor;
  const op = letter === 'N' ? '0.96' : '0.84';
  const paths: Record<'N' | 'E' | 'S' | 'W', string> = {
    N: `M${cx - 2.4} ${cy + 3}V${cy - 3}L${cx + 2.4} ${cy + 3}V${cy - 3}`,
    E: `M${cx + 2.2} ${cy - 3}H${cx - 2.2}V${cy + 3}H${cx + 2.2} M${cx - 2.2} ${cy}H${cx + 1.5}`,
    S: `M${cx + 2.2} ${cy - 2.5}H${cx - 2.2}V${cy}H${cx + 2.2}V${cy + 2.8}H${cx - 2.2}`,
    W: `M${cx - 3.2} ${cy - 3}L${cx - 1.8} ${cy + 3}L${cx} ${cy - 0.8}L${cx + 1.8} ${cy + 3}L${cx + 3.2} ${cy - 3}`,
  };
  return `<path d="${paths[letter]}" fill="none" stroke="${stroke}" stroke-opacity="${op}" stroke-width="1.35" stroke-linecap="square" stroke-linejoin="miter"/>`;
}

/** 구름·궤적 위에서 달의 위치와 위상(초승·반달·보름·그믐)을 깔끔하게 보여 주는 원형 마커 */
function renderMoonPhaseOverlay(cx: number, cy: number, phase: number, fraction: number): string {
  const r = 3.9;
  const topY = (cy - r).toFixed(1);
  const botY = (cy + r).toFixed(1);
  let litSvg = '';
  if (fraction >= 0.96) {
    litSvg = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#EEF2FF"/>`;
  } else if (fraction > 0.04) {
    const waxing = phase < 0.5;
    const rx = Math.max(0.15, Math.abs(Math.cos(phase * 2 * Math.PI)) * r).toFixed(2);
    const outerSweep = waxing ? 1 : 0;
    const innerSweep = waxing ? (phase < 0.25 ? 0 : 1) : (phase < 0.75 ? 1 : 0);
    litSvg =
      `<path d="M${cx} ${topY} A${r} ${r} 0 0 ${outerSweep} ${cx} ${botY} ` +
      `A${rx} ${r} 0 0 ${innerSweep} ${cx} ${topY} Z" fill="#EEF2FF"/>`;
  }
  return (
    `<circle cx="${cx}" cy="${cy}" r="5.0" fill="#050814" fill-opacity="0.78"/>` +
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#1E293B"/>` +
    litSvg +
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#C7D2FE" stroke-opacity="0.65" stroke-width="0.6"/>`
  );
}

/** 태양·달을 구름 아래 3px 픽셀 도트 + Bayer 지터 광휘로 렌더링하고, 구름 위 태양 원형 마커도 함께 생성 */
function renderSunAndMoon(
  now: Date,
  lat: number,
  lon: number,
  sunAltDeg: number,
  sunAzDeg: number,
  sectors: SkySectors,
  paints: Record<SectorKey, SectorPaint>,
): { defs: string; markers: string; overlaySun: string; washId: 'sunWash' | 'moonWash' | null } {
  let defs = '';
  let markers = '';
  let overlaySun = '';

  const drawPixelHalo = (
    cx: number,
    cy: number,
    coreR: number,
    innerR: number,
    outerR: number,
    coreColor: string,
    glowColor: string,
    baseOpacity: number,
  ) => {
    let coreD = '';
    let innerD = '';
    let outerD = '';
    const xMin = Math.floor((cx - outerR) / GRID_STEP) * GRID_STEP;
    const xMax = Math.ceil((cx + outerR) / GRID_STEP) * GRID_STEP;
    const yMin = Math.floor((cy - outerR) / GRID_STEP) * GRID_STEP;
    const yMax = Math.ceil((cy + outerR) / GRID_STEP) * GRID_STEP;

    for (let y = yMin; y <= yMax; y += GRID_STEP) {
      for (let x = xMin; x <= xMax; x += GRID_STEP) {
        const px = x + GRID_STEP * 0.5;
        const py = y + GRID_STEP * 0.5;
        // 돔 밖은 생략
        if (Math.hypot(px - HALF, py - HALF) > DOME_R + 0.5) continue;
        const d = Math.hypot(px - cx, py - cy);
        if (d > outerR) continue;
        if (d <= coreR) {
          coreD += `M${x} ${y}h2.6v2.6h-2.6z`;
        } else if (d <= innerR) {
          innerD += `M${x + 0.2} ${y + 0.2}h2.3v2.3h-2.3z`;
        } else {
          const gx = Math.floor(x / GRID_STEP);
          const gy = Math.floor(y / GRID_STEP);
          const u = (d - innerR) / Math.max(1, outerR - innerR);
          const strength = Math.pow(1 - u, 1.35);
          if (strength > bayer4(gx, gy) * 0.88) {
            outerD += `M${x + 0.4} ${y + 0.4}h2v2h-2z`;
          }
        }
      }
    }

    let out = '';
    if (outerD) out += `<path d="${outerD}" fill="${glowColor}" fill-opacity="${(baseOpacity * 0.58).toFixed(2)}"/>`;
    if (innerD) out += `<path d="${innerD}" fill="${glowColor}" fill-opacity="${(baseOpacity * 0.90).toFixed(2)}"/>`;
    if (coreD) out += `<path d="${coreD}" fill="${coreColor}" fill-opacity="${baseOpacity.toFixed(2)}"/>`;
    return out;
  };

  // 달(지평선 위일 때 구름 아래 픽셀 도트 + 야간 달빛 광휘 & 구름 위 달 위상 마커)
  const moonPos = SunCalc.getMoonPosition(now, lat, lon);
  const moonAltDeg = (moonPos.altitude * 180) / Math.PI;
  const moonIllum = SunCalc.getMoonIllumination(now);
  const isNight = sunAltDeg < -6;
  let washId: 'sunWash' | 'moonWash' | null = null;

  if (moonAltDeg > 0) {
    const moonAzDeg = ((moonPos.azimuth * 180) / Math.PI + 180 + 360) % 360;
    const mp = projectDome(moonAltDeg, moonAzDeg, DOME_R - 4);
    const moonKey = sectorOfDirection(mp.x - HALF, mp.y - HALF, (mp.x - HALF) ** 2 + (mp.y - HALF) ** 2);
    const moonCloud = sectors[moonKey].cloudPct;
    const moonOvercast = paints[moonKey].rain || (moonCloud >= 75 && !paints[moonKey].highOnly);
    const moonVis = paints[moonKey].rain ? 0.22 : moonOvercast ? 0.42 : 1.0;
    const fracBoost = 0.55 + 0.45 * moonIllum.fraction;
    const moonOp = (isNight ? 0.94 : 0.46) * moonVis * fracBoost;
    const haloR = isNight ? 10 + 7 * moonIllum.fraction : 8.5;
    markers += drawPixelHalo(mp.x, mp.y, 2.4, 4.6, haloR, '#F8FAFC', '#A5B4FC', moonOp);

    if (isNight) {
      const washOp = (0.14 + 0.24 * moonIllum.fraction) * (moonOvercast ? 0.45 : 1.0);
      defs +=
        `<radialGradient id="moonWash" cx="${mp.x}" cy="${mp.y}" r="44" gradientUnits="userSpaceOnUse">` +
        `<stop offset="0%" stop-color="#A5B4FC" stop-opacity="${washOp.toFixed(2)}"/>` +
        `<stop offset="100%" stop-color="#A5B4FC" stop-opacity="0"/>` +
        `</radialGradient>`;
      washId = 'moonWash';
      overlaySun = renderMoonPhaseOverlay(mp.x, mp.y, moonIllum.phase, moonIllum.fraction);
    }
  }

  // 태양(-6° 이상일 때 구름 아래 픽셀 도트 + 지터 광휘로 표시)
  if (sunAltDeg >= -6) {
    const sp = projectDome(Math.max(0, sunAltDeg), sunAzDeg, DOME_R - 3);
    const sunKey = sectorOfDirection(sp.x - HALF, sp.y - HALF, (sp.x - HALF) ** 2 + (sp.y - HALF) ** 2);
    const sunSec = sectors[sunKey];
    const sunPaint = paints[sunKey];
    const overcast = sunPaint.rain || (sunSec.cloudPct >= 75 && !sunPaint.highOnly);
    const sunVis = sunPaint.rain ? 0.22 : overcast ? 0.42 : 1.0;

    const isTwilight = sunAltDeg <= 10;
    const glowColor = isTwilight ? '#F97316' : '#FBBF24';
    const coreColor = isTwilight ? '#FDE68A' : '#FFFDF5';

    // 구름 뒤에서 번지는 태양 대기빛(흐리거나 비 오면 약해짐)
    const washOp = (isTwilight ? 0.40 : 0.26) * (overcast ? 0.35 : 1.0);
    defs +=
      `<radialGradient id="sunWash" cx="${sp.x}" cy="${sp.y}" r="40" gradientUnits="userSpaceOnUse">` +
      `<stop offset="0%" stop-color="${glowColor}" stop-opacity="${washOp.toFixed(2)}"/>` +
      `<stop offset="100%" stop-color="${glowColor}" stop-opacity="0"/>` +
      `</radialGradient>`;
    washId = 'sunWash';

    if (sunAltDeg < -1) {
      markers += drawPixelHalo(sp.x, sp.y, 2.2, 4.2, 10.5, '#FDE68A', '#F97316', 0.85 * sunVis);
      overlaySun =
        `<circle cx="${sp.x}" cy="${sp.y}" r="3.2" fill="#0F172A" fill-opacity="0.52"/>` +
        `<circle cx="${sp.x}" cy="${sp.y}" r="2.1" fill="#F97316" fill-opacity="0.92"/>`;
    } else {
      markers += drawPixelHalo(sp.x, sp.y, 3.0, 5.8, 16.0, coreColor, glowColor, 0.96 * sunVis);
      // 구름·경로 점선 위에서 현재 태양 위치를 한눈에 읽히게 하는 깔끔한 원형 인디케이터
      overlaySun =
        `<circle cx="${sp.x}" cy="${sp.y}" r="4.6" fill="#0F172A" fill-opacity="0.58"/>` +
        `<circle cx="${sp.x}" cy="${sp.y}" r="3.5" fill="${glowColor}" fill-opacity="0.96"/>` +
        `<circle cx="${sp.x}" cy="${sp.y}" r="1.7" fill="${coreColor}"/>`;
    }
  }

  return { defs, markers, overlaySun, washId };
}

/** 좌상단 3칸 운량/강수 도트 인디케이터 (주간 다크 / 야간 라이트 자동 전환) */
function renderCornerCloudDots(sectors: SkySectors, isDarkBg: boolean): string {
  const all = [sectors.center, sectors.N, sectors.E, sectors.S, sectors.W];
  const anyRain = all.some(s => s.precipMm >= 0.15);
  const hasLayers = all.some(s => s.highPct != null || s.midPct != null || s.lowPct != null);
  const activeColor = anyRain ? (isDarkBg ? '#38BDF8' : '#0284C7') : (isDarkBg ? '#E2E8F0' : '#334155');
  const offColor = isDarkBg ? '#F1F5F9' : '#0F172A';
  let out = '';
  if (hasLayers) {
    const avgLow = all.reduce((a, s) => a + (s.lowPct ?? 0), 0) / all.length;
    const avgMid = all.reduce((a, s) => a + (s.midPct ?? 0), 0) / all.length;
    const avgHigh = all.reduce((a, s) => a + (s.highPct ?? 0), 0) / all.length;
    const layers = [avgLow, avgMid, avgHigh];
    for (let i = 0; i < 3; i++) {
      const pct = layers[i];
      const on = pct >= 10 || (anyRain && i === 0);
      const op = !on ? '0.16' : pct >= 50 ? '0.88' : '0.54';
      out += `<rect x="${9 + i * 5}" y="9" width="3" height="3" fill="${on ? activeColor : offColor}" fill-opacity="${op}"/>`;
    }
    return out;
  }
  const avgCloud = all.reduce((acc, s) => acc + s.cloudPct, 0) / all.length;
  const level = avgCloud >= 70 ? 3 : avgCloud >= 35 ? 2 : avgCloud >= 5 ? 1 : 0;
  for (let i = 0; i < 3; i++) {
    const on = i < level || (anyRain && i === 0);
    out += `<rect x="${9 + i * 5}" y="9" width="3" height="3" fill="${on ? activeColor : offColor}" fill-opacity="${on ? '0.84' : '0.16'}"/>`;
  }
  return out;
}

/** 시간대·하늘 테두리 색에 맞춘 위젯 배경 그라데이션 & 테마 잉크 계산 (주간: 흰색 기반, 야간: 성야·달빛 다크) */
function computeWidgetTheme(
  sectors: SkySectors,
  sunAltDeg: number,
  sunAzDeg: number,
  moonAltDeg: number,
  moonAzDeg: number,
) {
  const all = [sectors.center, sectors.N, sectors.E, sectors.S, sectors.W];
  const anyRain = all.some(s => s.precipMm >= 0.15);
  const avgCloud = all.reduce((a, s) => a + s.cloudPct, 0) / all.length;
  const isNight = sunAltDeg < -6;
  const isTwilight = sunAltDeg >= -6 && sunAltDeg <= 10;

  const axisOf = (azDeg: number) => {
    const rad = (azDeg * Math.PI) / 180;
    const dx = Math.sin(rad) * 0.5;
    const dy = -Math.cos(rad) * 0.5;
    return {
      gx1: `${Math.round((0.5 - dx) * 100)}%`,
      gy1: `${Math.round((0.5 - dy) * 100)}%`,
      gx2: `${Math.round((0.5 + dx) * 100)}%`,
      gy2: `${Math.round((0.5 + dy) * 100)}%`,
    };
  };

  if (isNight) {
    const moonUp = moonAltDeg > 0;
    const axis = moonUp ? axisOf(moonAzDeg) : { gx1: '0%', gy1: '0%', gx2: '0%', gy2: '100%' };
    return {
      isDarkBg: true,
      bgStart: moonUp ? '#0B1222' : '#070C17',
      bgEnd: anyRain ? '#172033' : moonUp ? '#1D2D4F' : '#152038',
      rimColor: '#94A3B8',
      cardinalColor: '#CBD5E1',
      accentColor: anyRain ? '#38BDF8' : moonUp ? '#A5B4FC' : '#38BDF8',
      reticleColor: '#E2E8F0',
      ...axis,
    };
  }

  const sunAxis = axisOf(sunAzDeg);
  if (anyRain || avgCloud >= 75) {
    return {
      isDarkBg: false,
      bgStart: '#F8FAFC',
      bgEnd: isTwilight ? '#EBDCD8' : '#DCE4EE',
      rimColor: '#334155',
      cardinalColor: '#334155',
      accentColor: anyRain ? '#0284C7' : '#475569',
      reticleColor: '#1E293B',
      gx1: '0%', gy1: '0%', gx2: '0%', gy2: '100%',
    };
  }
  if (isTwilight) {
    return {
      isDarkBg: false,
      bgStart: '#FFFDF9',
      bgEnd: '#FAD2B4',
      rimColor: '#5A221E',
      cardinalColor: '#4A2C2A',
      accentColor: '#EA580C',
      reticleColor: '#F8FAFC',
      ...sunAxis,
    };
  }
  // 낮(맑음·조각구름): 깨끗한 흰색에서 지평선 하늘빛 화이트로
  return {
    isDarkBg: false,
    bgStart: '#FFFFFF',
    bgEnd: '#E2EFFD',
    rimColor: '#1E3A5F',
    cardinalColor: '#334155',
    accentColor: '#0284C7',
    reticleColor: '#0F172A',
    ...sunAxis,
  };
}

interface SkyBoardOptions {
  /** 1×1 초소형이나 얇은 직사각형용: 바깥 여백·방위 글자·운량 도트 생략하고 하늘 원만 꽉 채움 */
  compact?: boolean;
  /** 직사각형 컨테이너 안에 얹을 때 SVG 배경·외곽 프레임을 투명 처리 */
  transparentBg?: boolean;
}

function detectWidgetLang(): 'ko' | 'en' | 'ja' {
  try {
    const loc = Intl.DateTimeFormat().resolvedOptions().locale || '';
    return loc.startsWith('ko') ? 'ko' : loc.startsWith('ja') ? 'ja' : 'en';
  } catch {
    return 'en';
  }
}

function fmtHM(d: Date | undefined): string {
  if (!d || Number.isNaN(d.getTime())) return '--:--';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

interface SunSchedule {
  sunriseStr: string;
  sunsetStr: string;
  dawnStr: string;
  duskStr: string;
  noonStr: string;
  goldenStr: string;
  nextLabel: string;
  nextShortLabel: string;
  sunriseTitle: string;
  sunsetTitle: string;
  dawnTitle: string;
  duskTitle: string;
  noonTitle: string;
  goldenTitle: string;
}

interface SkyMetrics {
  stateLabel: string;
  cloudStr: string;
  cloudTitle: string;
  layersStr: string | null;
  layersTitle: string;
  humidityStr: string | null;
  humidityTitle: string;
  visStr: string | null;
  visTitle: string;
  moonPctStr: string;
  moonPhaseLabel: string;
  moonTitle: string;
  dirCloud: Array<{ label: string; pctStr: string }>;
  dirTitle: string;
}

function getMoonPhaseLabel(phase: number, L: (ko: string, en: string, ja: string) => string): string {
  if (phase < 0.06 || phase >= 0.94) return L('삭', 'New', '新月');
  if (phase < 0.22) return L('초승달', 'Waxing', '三日月');
  if (phase < 0.28) return L('상현달', '1st Qtr', '上弦');
  if (phase < 0.44) return L('상현망간', 'Gibbous', '十三夜');
  if (phase < 0.56) return L('보름달', 'Full', '満月');
  if (phase < 0.72) return L('하현망간', 'Gibbous', '寝待月');
  if (phase < 0.78) return L('하현달', '3rd Qtr', '下弦');
  return L('그믐달', 'Waning', '有明月');
}

function computeSkyMetrics(now: Date, data: WidgetData): SkyMetrics {
  const lang = detectWidgetLang();
  const L = (ko: string, en: string, ja: string) => (lang === 'ko' ? ko : lang === 'ja' ? ja : en);
  const c = data.sectors.center;
  const cloud = Math.round(Math.max(0, Math.min(100, c.cloudPct)));

  let stateLabel: string;
  if (c.precipMm >= 0.15) {
    stateLabel = L(`비 ${c.precipMm.toFixed(1)}mm`, `Rain ${c.precipMm.toFixed(1)}mm`, `雨 ${c.precipMm.toFixed(1)}mm`);
  } else if (cloud >= 75) {
    stateLabel = L('흐림', 'Overcast', '曇り');
  } else if (cloud >= 45) {
    stateLabel = L('구름 많음', 'Cloudy', '曇りがち');
  } else if (cloud >= 15) {
    stateLabel = L('구름 조금', 'Partly', '晴れ時々曇');
  } else {
    stateLabel = L('맑음', 'Clear', '快晴');
  }

  const hasLayers = c.lowPct != null || c.midPct != null || c.highPct != null;
  const layersStr = hasLayers
    ? `${Math.round(c.lowPct ?? 0)}/${Math.round(c.midPct ?? 0)}/${Math.round(c.highPct ?? 0)}`
    : null;

  const humidityStr = c.humidityPct != null ? `${Math.round(c.humidityPct)}%` : null;
  const visStr = c.visibilityM != null && c.visibilityM > 0 ? `${Math.round(c.visibilityM / 1000)}km` : null;

  const moon = SunCalc.getMoonIllumination(now);
  const moonPctStr = `${Math.round(moon.fraction * 100)}%`;
  const moonPhaseLabel = getMoonPhaseLabel(moon.phase, L);

  return {
    stateLabel,
    cloudStr: `${cloud}%`,
    cloudTitle: L('운량', 'Cloud', '雲量'),
    layersStr,
    layersTitle: L('저·중·상층', 'L/M/H', '低·中·上層'),
    humidityStr,
    humidityTitle: L('습도', 'RH', '湿度'),
    visStr,
    visTitle: L('시정', 'Vis', '視程'),
    moonPctStr,
    moonPhaseLabel,
    moonTitle: L('달', 'Moon', '月'),
    dirTitle: L('방위별 운량', 'Sky by Dir', '方位別雲量'),
    dirCloud: [
      { label: L('북', 'N', '北'), pctStr: `${Math.round(data.sectors.N.cloudPct)}%` },
      { label: L('동', 'E', '東'), pctStr: `${Math.round(data.sectors.E.cloudPct)}%` },
      { label: L('남', 'S', '南'), pctStr: `${Math.round(data.sectors.S.cloudPct)}%` },
      { label: L('서', 'W', '西'), pctStr: `${Math.round(data.sectors.W.cloudPct)}%` },
    ],
  };
}

function computeSunSchedule(now: Date, lat: number, lon: number): SunSchedule {
  const lang = detectWidgetLang();
  const L = (ko: string, en: string, ja: string) => (lang === 'ko' ? ko : lang === 'ja' ? ja : en);
  const today = SunCalc.getTimes(now, lat, lon);
  const tomorrow = SunCalc.getTimes(new Date(now.getTime() + 24 * 3600_000), lat, lon);

  const nowMs = now.getTime();
  const srMs = today.sunrise?.getTime() ?? NaN;
  const ssMs = today.sunset?.getTime() ?? NaN;
  const nextSrMs = tomorrow.sunrise?.getTime() ?? NaN;

  // 해가 진 뒤에는 내일 일출을 다음 이벤트로 표시
  const passedSunset = Number.isFinite(ssMs) && nowMs > ssMs;
  const beforeSunrise = Number.isFinite(srMs) && nowMs < srMs;

  let targetIsSunrise = false;
  let diffMs = NaN;
  if (beforeSunrise) {
    targetIsSunrise = true;
    diffMs = srMs - nowMs;
  } else if (!passedSunset && Number.isFinite(ssMs)) {
    targetIsSunrise = false;
    diffMs = ssMs - nowMs;
  } else if (Number.isFinite(nextSrMs)) {
    targetIsSunrise = true;
    diffMs = nextSrMs - nowMs;
  }

  let nextLabel = '';
  let nextShortLabel = '';
  if (Number.isFinite(diffMs) && diffMs > 0) {
    const totalMin = Math.max(1, Math.round(diffMs / 60_000));
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    const dur =
      h > 0
        ? L(`${h}시간 ${m}분`, `${h}h ${m}m`, `${h}時間${m}分`)
        : L(`${m}분`, `${m}m`, `${m}分`);
    const shortDur = h > 0 ? `${h}h ${m}m` : `${m}m`;
    nextLabel = targetIsSunrise
      ? L(`일출까지 ${dur}`, `Sunrise in ${dur}`, `日の出まで ${dur}`)
      : L(`일몰까지 ${dur}`, `Sunset in ${dur}`, `日の入りまで ${dur}`);
    nextShortLabel = targetIsSunrise
      ? L(`일출 ${shortDur}`, `Rise ${shortDur}`, `日出 ${shortDur}`)
      : L(`일몰 ${shortDur}`, `Set ${shortDur}`, `日没 ${shortDur}`);
  }

  const showSunrise = passedSunset ? tomorrow.sunrise : today.sunrise;
  const showDawn = passedSunset ? tomorrow.dawn : today.dawn;
  const goldenTime = passedSunset ? tomorrow.goldenHourEnd : today.goldenHour;

  return {
    sunriseStr: fmtHM(showSunrise),
    sunsetStr: fmtHM(today.sunset),
    dawnStr: fmtHM(showDawn),
    duskStr: fmtHM(today.dusk),
    noonStr: fmtHM(today.solarNoon),
    goldenStr: fmtHM(goldenTime),
    nextLabel,
    nextShortLabel,
    sunriseTitle: passedSunset ? L('내일 일출', 'Next rise', '明日日の出') : L('일출', 'Sunrise', '日の出'),
    sunsetTitle: L('일몰', 'Sunset', '日の入り'),
    dawnTitle: L('여명', 'Dawn', '薄明'),
    duskTitle: L('박명', 'Dusk', '薄暮'),
    noonTitle: L('남중', 'Noon', '南中'),
    goldenTitle: L('골든', 'Golden', '黄金'),
  };
}

function buildSkyBoardSvg(data: WidgetData, opts: SkyBoardOptions = {}) {
  const { compact = false, transparentBg = false } = opts;
  const now = new Date();
  const pos = SunCalc.getPosition(now, data.lat, data.lon);
  const sunAltDeg = (pos.altitude * 180) / Math.PI;
  const sunAzDeg = ((pos.azimuth * 180) / Math.PI + 180 + 360) % 360;
  const isNight = sunAltDeg < -6;

  const moonPos = SunCalc.getMoonPosition(now, data.lat, data.lon);
  const moonAltDeg = (moonPos.altitude * 180) / Math.PI;
  const moonAzDeg = ((moonPos.azimuth * 180) / Math.PI + 180 + 360) % 360;
  const moonIllum = SunCalc.getMoonIllumination(now);
  const moonLit = moonAltDeg > 0 ? Math.min(1, moonIllum.fraction * Math.sin((Math.max(5, moonAltDeg) * Math.PI) / 180) * 1.4) : 0;

  const keys: SectorKey[] = ['N', 'E', 'S', 'W', 'center'];
  const paints = {} as Record<SectorKey, SectorPaint>;
  for (const k of keys) {
    paints[k] = computeSectorPaint(k, data.sectors[k], sunAltDeg, sunAzDeg, moonLit);
  }

  const theme = computeWidgetTheme(data.sectors, sunAltDeg, sunAzDeg, moonAltDeg, moonAzDeg);
  const { baseSvg, rimSvg } = buildPixelDomeBaseAndRim(paints, data.sectors, sunAltDeg, sunAzDeg, theme.rimColor);
  const ditherOverlay = buildDotDitherOverlay(paints, data.sectors);
  const celestialArc = isNight ? renderLunarArc(now, data.lat, data.lon) : renderSolarArc(now, data.lat, data.lon, sunAltDeg);
  const { defs: bodyDefs, markers: bodyMarkers, overlaySun, washId } = renderSunAndMoon(
    now,
    data.lat,
    data.lon,
    sunAltDeg,
    sunAzDeg,
    data.sectors,
    paints,
  );

  // 지평선 눈금(30° 간격) + 45° 고도 점선 원 + 구역 대각선 + 천정 십자선
  let ticks = '';
  for (let deg = 0; deg < 360; deg += 30) {
    const rad = (deg * Math.PI) / 180;
    const isCard = deg % 90 === 0;
    const r0 = DOME_R - (isCard ? 3.5 : 2);
    const r1 = DOME_R;
    ticks +=
      `M${(HALF + Math.sin(rad) * r0).toFixed(1)} ${(HALF - Math.cos(rad) * r0).toFixed(1)}` +
      `L${(HALF + Math.sin(rad) * r1).toFixed(1)} ${(HALF - Math.cos(rad) * r1).toFixed(1)} `;
  }
  const diag = (deg: number) => {
    const rad = (deg * Math.PI) / 180;
    return (
      `M${(HALF + Math.sin(rad) * ZENITH_R).toFixed(1)} ${(HALF - Math.cos(rad) * ZENITH_R).toFixed(1)}` +
      `L${(HALF + Math.sin(rad) * DOME_R).toFixed(1)} ${(HALF - Math.cos(rad) * DOME_R).toFixed(1)}`
    );
  };
  const rc = theme.reticleColor;
  const reticle =
    `<path d="${diag(45)} ${diag(135)} ${diag(225)} ${diag(315)}" stroke="${rc}" stroke-opacity="0.10" stroke-width="0.9"/>` +
    `<circle cx="${HALF}" cy="${HALF}" r="${ZENITH_R}" fill="none" stroke="${rc}" stroke-opacity="0.15" stroke-width="0.9" stroke-dasharray="2 2.5"/>` +
    `<path d="M${HALF - 2.5} ${HALF}H${HALF + 2.5} M${HALF} ${HALF - 2.5}V${HALF + 2.5}" stroke="${rc}" stroke-opacity="0.24" stroke-width="0.9"/>` +
    `<path d="${ticks}" stroke="${theme.rimColor}" stroke-opacity="0.45" stroke-width="1"/>` +
    rimSvg;

  // 방위 라벨 · 운량 도트 (1×1 초소형에서는 생략해 하늘 원을 꽉 채움)
  const compass = compact
    ? ''
    : renderCardinal('N', HALF, 12.5, theme.accentColor, theme.cardinalColor) +
      renderCardinal('E', SIZE - 12.5, HALF, theme.accentColor, theme.cardinalColor) +
      renderCardinal('S', HALF, SIZE - 12.5, theme.accentColor, theme.cardinalColor) +
      renderCardinal('W', 12.5, HALF, theme.accentColor, theme.cardinalColor);

  const cloudDots = compact ? '' : renderCornerCloudDots(data.sectors, theme.isDarkBg);

  // compact 모드에서는 원(DOME_R=54) 바깥 여백을 8px만 남기고 크롭해 1×1 칸에 꽉 차게 확대
  const vbMin = compact ? HALF - (DOME_R + 8) : 0;
  const vbSpan = compact ? (DOME_R + 8) * 2 : SIZE;
  const f0 = vbMin + 1;
  const fSpan = vbSpan - 2;
  const fMax = vbMin + vbSpan - 1;

  // ForeScape 0px 직각 프레임 + 4모서리 정밀 틱 (직사각형 내부 삽입 시 생략)
  const frame = transparentBg
    ? ''
    : `<rect x="${f0}" y="${f0}" width="${fSpan}" height="${fSpan}" fill="none" stroke="${theme.rimColor}" stroke-opacity="0.26" stroke-width="1"/>` +
      `<path d="M${f0} ${f0 + 6}V${f0}H${f0 + 6} M${fMax - 6} ${f0}H${fMax}V${f0 + 6} M${fMax} ${fMax - 6}V${fMax}H${fMax - 6} M${f0 + 6} ${fMax}H${f0}V${fMax - 6}" fill="none" stroke="${theme.accentColor}" stroke-opacity="0.72" stroke-width="1.3"/>`;

  const bgRect = transparentBg
    ? ''
    : `<rect x="${f0}" y="${f0}" width="${fSpan}" height="${fSpan}" fill="url(#widgetBg)"/>`;

  const washCircle = washId ? `<circle cx="${HALF}" cy="${HALF}" r="${DOME_R}" fill="url(#${washId})"/>` : '';

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${vbSpan}" height="${vbSpan}" viewBox="${vbMin} ${vbMin} ${vbSpan} ${vbSpan}">` +
    `<defs>` +
    `<clipPath id="domeClip"><circle cx="${HALF}" cy="${HALF}" r="${DOME_R}"/></clipPath>` +
    `<linearGradient id="widgetBg" x1="${theme.gx1}" y1="${theme.gy1}" x2="${theme.gx2}" y2="${theme.gy2}">` +
    `<stop offset="0%" stop-color="${theme.bgStart}"/>` +
    `<stop offset="100%" stop-color="${theme.bgEnd}"/>` +
    `</linearGradient>` +
    bodyDefs +
    `</defs>` +
    bgRect +
    `<g clip-path="url(#domeClip)">` +
    baseSvg +
    washCircle +
    bodyMarkers +
    ditherOverlay +
    celestialArc +
    `</g>` +
    reticle +
    overlaySun +
    compass +
    cloudDots +
    frame +
    `</svg>`;

  return { svg, theme, now };
}

function MetricRow({
  label,
  value,
  textMuted,
  textPrimary,
  labelSize = 10,
  valueSize = 11,
  bold = false,
  marginBottom = 0,
}: {
  label: string;
  value: string;
  textMuted: `#${string}`;
  textPrimary: `#${string}`;
  labelSize?: number;
  valueSize?: number;
  bold?: boolean;
  marginBottom?: number;
}) {
  return (
    <FlexWidget
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        width: 'match_parent',
        marginBottom,
      }}
    >
      <TextWidget
        text={label}
        maxLines={1}
        truncate="END"
        allowFontScaling={false}
        style={{ fontSize: labelSize, color: textMuted }}
      />
      <TextWidget
        text={value}
        maxLines={1}
        truncate="END"
        allowFontScaling={false}
        style={{
          fontSize: valueSize,
          fontWeight: bold ? 'bold' : 'normal',
          color: textPrimary,
        }}
      />
    </FlexWidget>
  );
}

export function SunsetWidget({ data, widgetWidth = 160, widgetHeight = 160 }: SunsetWidgetProps) {
  const safeData: WidgetData = data && data.sectors
    ? data
    : {
        lat: 37.5665,
        lon: 126.978,
        updatedAtMs: 0,
        sectors: {
          center: { cloudPct: 20, precipMm: 0 },
          N: { cloudPct: 20, precipMm: 0 },
          E: { cloudPct: 20, precipMm: 0 },
          S: { cloudPct: 20, precipMm: 0 },
          W: { cloudPct: 20, precipMm: 0 },
        },
      };

  const w = Math.max(40, widgetWidth || 160);
  const h = Math.max(40, widgetHeight || 160);
  const minSide = Math.min(w, h);
  const ratio = w / h;

  const isWide = ratio >= 1.32 && w >= 145;
  const isTall = ratio <= 0.76 && h >= 145;
  const isTiny = minSide < 105;

  // 1×1 초소형 또는 2×2 정사각형: 단일 SVG로 꽉 채워 렌더링
  if (!isWide && !isTall) {
    const { svg } = buildSkyBoardSvg(safeData, { compact: isTiny, transparentBg: false });
    return (
      <FlexWidget
        style={{
          height: 'match_parent',
          width: 'match_parent',
          justifyContent: 'center',
          alignItems: 'center',
          backgroundColor: '#00000000',
        }}
        clickAction="OPEN_APP"
      >
        <SvgWidget
          svg={svg}
          style={{
            width: 'match_parent',
            height: 'match_parent',
          }}
          clickAction="OPEN_APP"
        />
      </FlexWidget>
    );
  }

  // 가로/세로 직사각형: 전천구 하늘 원 + 비율별 최적화 정보 레이아웃
  const { svg, theme, now } = buildSkyBoardSvg(safeData, {
    compact: isTiny || (isTall && w < 120),
    transparentBg: true,
  });
  const sched = computeSunSchedule(now, safeData.lat, safeData.lon);
  const sky = computeSkyMetrics(now, safeData);
  const panelBg = lerpHex(theme.bgStart, theme.bgEnd, 0.42) as `#${string}`;
  const borderCol = (theme.isDarkBg ? '#334155' : '#CBD5E1') as `#${string}`;
  const textPrimary = (theme.isDarkBg ? '#F8FAFC' : '#0F172A') as `#${string}`;
  const textMuted = (theme.isDarkBg ? '#94A3B8' : '#475569') as `#${string}`;
  const accent = theme.accentColor as `#${string}`;
  const dividerCol = (theme.isDarkBg ? '#1E293B' : '#CBD5E1') as `#${string}`;

  if (isWide) {
    const isExtraWide = w >= 265 && h >= 120;
    const isCompactWide = !isExtraWide && (w < 210 || h < 115);

    if (isExtraWide) {
      // 4×2 등 와이드 대형: 왼쪽 돔 + 오른쪽 2열(일출·일몰 스케줄 | 하늘·기상 정보)
      const domeSize = Math.max(56, Math.min(h - 14, Math.floor(w * 0.35)));
      return (
        <FlexWidget
          style={{
            height: 'match_parent',
            width: 'match_parent',
            flexDirection: 'row',
            alignItems: 'center',
            backgroundColor: panelBg,
            borderColor: borderCol,
            borderWidth: 1,
            borderRadius: 0,
            padding: 8,
          }}
          clickAction="OPEN_APP"
        >
          <SvgWidget
            svg={svg}
            style={{ width: domeSize, height: domeSize }}
            clickAction="OPEN_APP"
          />
          <FlexWidget
            style={{
              flex: 1,
              height: 'match_parent',
              flexDirection: 'row',
              alignItems: 'center',
              paddingLeft: 10,
            }}
            clickAction="OPEN_APP"
          >
            {/* 1열: 태양 스케줄 */}
            <FlexWidget
              style={{
                flex: 1,
                flexDirection: 'column',
                justifyContent: 'center',
                paddingRight: 10,
              }}
            >
              {!!sched.nextLabel && (
                <TextWidget
                  text={sched.nextLabel}
                  maxLines={1}
                  truncate="END"
                  allowFontScaling={false}
                  style={{ fontSize: 11, fontWeight: 'bold', color: accent, marginBottom: 6 }}
                />
              )}
              <MetricRow label={sched.sunriseTitle} value={sched.sunriseStr} textMuted={textMuted} textPrimary={textPrimary} labelSize={11} valueSize={14} bold marginBottom={1} />
              <MetricRow label={sched.dawnTitle} value={sched.dawnStr} textMuted={textMuted} textPrimary={textMuted} labelSize={10} valueSize={10} marginBottom={5} />
              <FlexWidget style={{ width: 'match_parent', height: 1, backgroundColor: dividerCol, marginBottom: 5 }} />
              <MetricRow label={sched.sunsetTitle} value={sched.sunsetStr} textMuted={textMuted} textPrimary={textPrimary} labelSize={11} valueSize={14} bold marginBottom={1} />
              <MetricRow label={sched.duskTitle} value={sched.duskStr} textMuted={textMuted} textPrimary={textMuted} labelSize={10} valueSize={10} marginBottom={5} />
              <MetricRow label={`${sched.noonTitle} · ${sched.goldenTitle}`} value={`${sched.noonStr} · ${sched.goldenStr}`} textMuted={textMuted} textPrimary={textMuted} labelSize={9} valueSize={9} />
            </FlexWidget>

            <FlexWidget style={{ width: 1, height: 'match_parent', backgroundColor: dividerCol, marginVertical: 10 }} />

            {/* 2열: 하늘·기상·달 정보 */}
            <FlexWidget
              style={{
                flex: 1,
                flexDirection: 'column',
                justifyContent: 'center',
                paddingLeft: 10,
                paddingRight: 2,
              }}
            >
              <TextWidget
                text={`${sky.stateLabel} · ${sky.cloudStr}`}
                maxLines={1}
                truncate="END"
                allowFontScaling={false}
                style={{ fontSize: 11, fontWeight: 'bold', color: textPrimary, marginBottom: 6 }}
              />
              {!!sky.layersStr && (
                <MetricRow label={sky.layersTitle} value={sky.layersStr} textMuted={textMuted} textPrimary={textPrimary} labelSize={10} valueSize={11} marginBottom={4} />
              )}
              {!!sky.humidityStr && (
                <MetricRow label={sky.humidityTitle} value={sky.humidityStr} textMuted={textMuted} textPrimary={textPrimary} labelSize={10} valueSize={11} marginBottom={4} />
              )}
              {!!sky.visStr && (
                <MetricRow label={sky.visTitle} value={sky.visStr} textMuted={textMuted} textPrimary={textPrimary} labelSize={10} valueSize={11} marginBottom={4} />
              )}
              <FlexWidget style={{ width: 'match_parent', height: 1, backgroundColor: dividerCol, marginBottom: 5 }} />
              <MetricRow label={sky.moonTitle} value={`${sky.moonPhaseLabel} ${sky.moonPctStr}`} textMuted={textMuted} textPrimary={textPrimary} labelSize={10} valueSize={10} marginBottom={4} />
              <TextWidget
                text={sky.dirCloud.map(d => `${d.label} ${d.pctStr}`).join('  ')}
                maxLines={1}
                truncate="END"
                allowFontScaling={false}
                style={{ fontSize: 9, color: textMuted }}
              />
            </FlexWidget>
          </FlexWidget>
        </FlexWidget>
      );
    }

    // 2×1 콤팩트 와이드 / 3×2 미디엄 와이드
    const domeSize = Math.max(48, Math.min(h - 12, Math.floor(w * (isCompactWide ? 0.44 : 0.47))));
    const showTwilight = !isCompactWide && h >= 105;
    const showSkyRow = !isCompactWide && h >= 135;
    const statusLine = [sky.stateLabel, `${sky.cloudTitle} ${sky.cloudStr}`, sky.visStr].filter(Boolean).join(' · ');

    return (
      <FlexWidget
        style={{
          height: 'match_parent',
          width: 'match_parent',
          flexDirection: 'row',
          alignItems: 'center',
          backgroundColor: panelBg,
          borderColor: borderCol,
          borderWidth: 1,
          borderRadius: 0,
          padding: 6,
        }}
        clickAction="OPEN_APP"
      >
        <SvgWidget
          svg={svg}
          style={{ width: domeSize, height: domeSize }}
          clickAction="OPEN_APP"
        />
        <FlexWidget
          style={{
            flex: 1,
            height: 'match_parent',
            flexDirection: 'column',
            justifyContent: 'center',
            paddingLeft: isCompactWide ? 6 : 8,
            paddingRight: 4,
          }}
          clickAction="OPEN_APP"
        >
          {(isCompactWide ? !!sched.nextShortLabel : !!sched.nextLabel) && (
            <TextWidget
              text={isCompactWide ? sched.nextShortLabel : sched.nextLabel}
              maxLines={1}
              truncate="END"
              allowFontScaling={false}
              style={{
                fontSize: showTwilight ? 11 : 10,
                fontWeight: 'bold',
                color: accent,
                marginBottom: showTwilight ? 5 : 4,
              }}
            />
          )}

          {/* 일출 시각 */}
          <MetricRow
            label={sched.sunriseTitle}
            value={sched.sunriseStr}
            textMuted={textMuted}
            textPrimary={textPrimary}
            labelSize={isCompactWide ? 10 : 11}
            valueSize={isCompactWide ? 13 : 14}
            bold
            marginBottom={showTwilight ? 1 : 3}
          />
          {showTwilight && (
            <MetricRow label={sched.dawnTitle} value={sched.dawnStr} textMuted={textMuted} textPrimary={textMuted} labelSize={10} valueSize={10} marginBottom={4} />
          )}

          <FlexWidget
            style={{
              width: 'match_parent',
              height: 1,
              backgroundColor: dividerCol,
              marginBottom: showTwilight ? 4 : 3,
            }}
          />

          {/* 일몰 시각 */}
          <MetricRow
            label={sched.sunsetTitle}
            value={sched.sunsetStr}
            textMuted={textMuted}
            textPrimary={textPrimary}
            labelSize={isCompactWide ? 10 : 11}
            valueSize={isCompactWide ? 13 : 14}
            bold
            marginBottom={showTwilight ? 1 : 0}
          />
          {showTwilight && (
            <MetricRow label={sched.duskTitle} value={sched.duskStr} textMuted={textMuted} textPrimary={textMuted} labelSize={10} valueSize={10} />
          )}

          {showSkyRow && (
            <FlexWidget style={{ flexDirection: 'column', width: 'match_parent', marginTop: 6 }}>
              <FlexWidget style={{ width: 'match_parent', height: 1, backgroundColor: dividerCol, marginBottom: 4 }} />
              <TextWidget
                text={statusLine}
                maxLines={1}
                truncate="END"
                allowFontScaling={false}
                style={{ fontSize: 10, color: textMuted }}
              />
            </FlexWidget>
          )}
        </FlexWidget>
      </FlexWidget>
    );
  }

  // 세로 직사각형 (isTall)
  const isNarrowTall = w < 120;

  // 1×2 좁은 세로형: 좌우 2열 대신 수직 스택으로 배치해 글자 잘림 원천 차단
  if (isNarrowTall) {
    const domeSize = Math.max(46, Math.min(w - 10, Math.floor(h * 0.44)));
    const showCloud = h >= 205;
    return (
      <FlexWidget
        style={{
          height: 'match_parent',
          width: 'match_parent',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'space-between',
          backgroundColor: panelBg,
          borderColor: borderCol,
          borderWidth: 1,
          borderRadius: 0,
          padding: 5,
        }}
        clickAction="OPEN_APP"
      >
        <SvgWidget
          svg={svg}
          style={{ width: domeSize, height: domeSize }}
          clickAction="OPEN_APP"
        />
        <FlexWidget
          style={{
            flex: 1,
            width: 'match_parent',
            flexDirection: 'column',
            justifyContent: 'center',
            alignItems: 'center',
            paddingHorizontal: 2,
          }}
          clickAction="OPEN_APP"
        >
          {!!sched.nextShortLabel && (
            <TextWidget
              text={sched.nextShortLabel}
              maxLines={1}
              truncate="END"
              allowFontScaling={false}
              style={{ fontSize: 9, fontWeight: 'bold', color: accent, marginBottom: 4 }}
            />
          )}
          <FlexWidget style={{ width: 'match_parent', height: 1, backgroundColor: dividerCol, marginBottom: 4 }} />
          <TextWidget text={sched.sunriseTitle} maxLines={1} allowFontScaling={false} style={{ fontSize: 9, color: textMuted }} />
          <TextWidget text={sched.sunriseStr} maxLines={1} allowFontScaling={false} style={{ fontSize: 13, fontWeight: 'bold', color: textPrimary, marginBottom: 3 }} />
          <TextWidget text={sched.sunsetTitle} maxLines={1} allowFontScaling={false} style={{ fontSize: 9, color: textMuted }} />
          <TextWidget text={sched.sunsetStr} maxLines={1} allowFontScaling={false} style={{ fontSize: 13, fontWeight: 'bold', color: textPrimary }} />
          {showCloud && (
            <FlexWidget style={{ flexDirection: 'column', alignItems: 'center', width: 'match_parent', marginTop: 4 }}>
              <FlexWidget style={{ width: 'match_parent', height: 1, backgroundColor: dividerCol, marginBottom: 3 }} />
              <TextWidget
                text={`${sky.cloudTitle} ${sky.cloudStr}`}
                maxLines={1}
                truncate="END"
                allowFontScaling={false}
                style={{ fontSize: 9, color: textMuted }}
              />
            </FlexWidget>
          )}
        </FlexWidget>
      </FlexWidget>
    );
  }

  // 2×3 미디엄 세로 / 2×4 대형 세로: 남는 수직 공간에 기상·남중·방위별 운량 정보를 자연스럽게 배치
  const isExtraTall = h >= 310;
  const showDetails = h >= 245;
  const domeSize = Math.max(56, Math.min(w - 14, Math.floor(h * (isExtraTall ? 0.36 : 0.44))));
  const showTwilight = h >= 210;

  return (
    <FlexWidget
      style={{
        height: 'match_parent',
        width: 'match_parent',
        flexDirection: 'column',
        alignItems: 'center',
        backgroundColor: panelBg,
        borderColor: borderCol,
        borderWidth: 1,
        borderRadius: 0,
        padding: 8,
      }}
      clickAction="OPEN_APP"
    >
      <SvgWidget
        svg={svg}
        style={{ width: domeSize, height: domeSize }}
        clickAction="OPEN_APP"
      />
      <FlexWidget
        style={{
          flex: 1,
          width: 'match_parent',
          flexDirection: 'column',
          justifyContent: showDetails ? 'space-between' : 'center',
          alignItems: 'center',
          paddingTop: 6,
          paddingHorizontal: 2,
        }}
        clickAction="OPEN_APP"
      >
        <FlexWidget style={{ width: 'match_parent', flexDirection: 'column', alignItems: 'center' }}>
          {!!sched.nextLabel && (
            <TextWidget
              text={sched.nextLabel}
              maxLines={1}
              truncate="END"
              allowFontScaling={false}
              style={{ fontSize: 11, fontWeight: 'bold', color: accent, marginBottom: 6 }}
            />
          )}
          <FlexWidget
            style={{
              flexDirection: 'row',
              width: 'match_parent',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <FlexWidget style={{ flexDirection: 'column', alignItems: 'center', flex: 1 }}>
              <TextWidget text={sched.sunriseTitle} maxLines={1} allowFontScaling={false} style={{ fontSize: 10, color: textMuted }} />
              <TextWidget text={sched.sunriseStr} maxLines={1} allowFontScaling={false} style={{ fontSize: 14, fontWeight: 'bold', color: textPrimary }} />
              {showTwilight && (
                <TextWidget text={`${sched.dawnTitle} ${sched.dawnStr}`} maxLines={1} truncate="END" allowFontScaling={false} style={{ fontSize: 9, color: textMuted }} />
              )}
            </FlexWidget>
            <FlexWidget style={{ width: 1, height: showTwilight ? 30 : 22, backgroundColor: dividerCol }} />
            <FlexWidget style={{ flexDirection: 'column', alignItems: 'center', flex: 1 }}>
              <TextWidget text={sched.sunsetTitle} maxLines={1} allowFontScaling={false} style={{ fontSize: 10, color: textMuted }} />
              <TextWidget text={sched.sunsetStr} maxLines={1} allowFontScaling={false} style={{ fontSize: 14, fontWeight: 'bold', color: textPrimary }} />
              {showTwilight && (
                <TextWidget text={`${sched.duskTitle} ${sched.duskStr}`} maxLines={1} truncate="END" allowFontScaling={false} style={{ fontSize: 9, color: textMuted }} />
              )}
            </FlexWidget>
          </FlexWidget>
        </FlexWidget>

        {showDetails && (
          <FlexWidget style={{ width: 'match_parent', flexDirection: 'column', paddingHorizontal: 4 }}>
            <FlexWidget style={{ width: 'match_parent', height: 1, backgroundColor: dividerCol, marginBottom: 6 }} />
            <MetricRow label={sched.noonTitle} value={sched.noonStr} textMuted={textMuted} textPrimary={textPrimary} labelSize={10} valueSize={11} marginBottom={3} />
            <MetricRow label={sky.stateLabel} value={`${sky.cloudTitle} ${sky.cloudStr}`} textMuted={textMuted} textPrimary={textPrimary} labelSize={10} valueSize={11} marginBottom={sky.humidityStr ? 3 : 0} />
            {!!sky.humidityStr && (
              <MetricRow label={sky.humidityTitle} value={sky.humidityStr} textMuted={textMuted} textPrimary={textPrimary} labelSize={10} valueSize={11} />
            )}
          </FlexWidget>
        )}

        {isExtraTall && (
          <FlexWidget style={{ width: 'match_parent', flexDirection: 'column', paddingHorizontal: 4 }}>
            <FlexWidget style={{ width: 'match_parent', height: 1, backgroundColor: dividerCol, marginBottom: 6 }} />
            <TextWidget text={sky.dirTitle} maxLines={1} allowFontScaling={false} style={{ fontSize: 9, color: textMuted, marginBottom: 3 }} />
            <FlexWidget style={{ flexDirection: 'row', width: 'match_parent', justifyContent: 'space-between', marginBottom: 3 }}>
              <TextWidget text={`${sky.dirCloud[0].label} ${sky.dirCloud[0].pctStr}`} maxLines={1} allowFontScaling={false} style={{ fontSize: 10, color: textPrimary }} />
              <TextWidget text={`${sky.dirCloud[1].label} ${sky.dirCloud[1].pctStr}`} maxLines={1} allowFontScaling={false} style={{ fontSize: 10, color: textPrimary }} />
            </FlexWidget>
            <FlexWidget style={{ flexDirection: 'row', width: 'match_parent', justifyContent: 'space-between', marginBottom: 6 }}>
              <TextWidget text={`${sky.dirCloud[2].label} ${sky.dirCloud[2].pctStr}`} maxLines={1} allowFontScaling={false} style={{ fontSize: 10, color: textPrimary }} />
              <TextWidget text={`${sky.dirCloud[3].label} ${sky.dirCloud[3].pctStr}`} maxLines={1} allowFontScaling={false} style={{ fontSize: 10, color: textPrimary }} />
            </FlexWidget>
            <FlexWidget style={{ width: 'match_parent', height: 1, backgroundColor: dividerCol, marginBottom: 5 }} />
            {!!sky.visStr && (
              <MetricRow label={sky.visTitle} value={sky.visStr} textMuted={textMuted} textPrimary={textPrimary} labelSize={10} valueSize={10} marginBottom={3} />
            )}
            <MetricRow label={sky.moonTitle} value={`${sky.moonPhaseLabel} ${sky.moonPctStr}`} textMuted={textMuted} textPrimary={textPrimary} labelSize={10} valueSize={10} />
          </FlexWidget>
        )}
      </FlexWidget>
    </FlexWidget>
  );
}
