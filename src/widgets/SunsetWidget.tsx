import React from 'react';
import SunCalc from 'suncalc';
import { FlexWidget, SvgWidget } from 'react-native-android-widget';

export interface SkySector {
  /** 실효 운량 (0~100%) */
  cloudPct: number;
  /** 저층·중층·상층 운량 (0~100%, 선택) */
  lowPct?: number;
  midPct?: number;
  highPct?: number;
  /** 강수량 (mm/h) */
  precipMm: number;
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
  cloudColor: string | null;
  cloudDensity: number;
  /** 상층 얇은 권운 위주일 때 반투명·실타래 느낌으로 표현 */
  highOnly: boolean;
  rain: boolean;
  stars: boolean;
}

function computeSectorPaint(
  key: SectorKey,
  sector: SkySector,
  sunAltDeg: number,
  sunAzDeg: number,
): SectorPaint {
  const high = Math.max(0, Math.min(100, sector.highPct ?? 0));
  const lowMid = Math.max(sector.lowPct ?? 0, sector.midPct ?? 0);
  const cloud = Math.max(0, Math.min(100, Math.max(sector.cloudPct, lowMid, Math.round(high * 0.75))));
  const highOnly = sector.highPct != null && high >= 10 && lowMid < 15;
  const rain = sector.precipMm >= 0.15;
  const isNight = sunAltDeg < -6;
  const isTwilight = sunAltDeg >= -6 && sunAltDeg <= 10;

  const sunAlign =
    key === 'center'
      ? 0.4
      : Math.max(0, Math.cos((angularDiffDeg(SECTOR_AZIMUTH[key], sunAzDeg) * Math.PI) / 180));

  // 1) 강수
  if (rain) {
    if (isNight) return { base: '#111826', cloudColor: '#253147', cloudDensity: 0.48, highOnly: false, rain: true, stars: false };
    if (isTwilight) return { base: '#2D2C3E', cloudColor: '#4B4861', cloudDensity: 0.48, highOnly: false, rain: true, stars: false };
    return { base: '#384659', cloudColor: '#5B6B82', cloudDensity: 0.48, highOnly: false, rain: true, stars: false };
  }

  // 2) 흐림 (75%+, 상층 얇은 권운만 있는 경우는 파란 하늘이 비치도록 아래 분기로 통과)
  if (cloud >= 75 && !highOnly) {
    if (isNight) return { base: '#161E2E', cloudColor: '#29354D', cloudDensity: 0.42, highOnly: false, rain: false, stars: false };
    if (isTwilight) {
      return sunAlign >= 0.5
        ? { base: '#5A3E48', cloudColor: '#9E6A60', cloudDensity: 0.44, highOnly: false, rain: false, stars: false }
        : { base: '#34384E', cloudColor: '#525872', cloudDensity: 0.42, highOnly: false, rain: false, stars: false };
    }
    return { base: '#576578', cloudColor: '#8B99AD', cloudDensity: 0.42, highOnly: false, rain: false, stars: false };
  }

  // 3) 노을 / 여명 (-6° ~ 10°)
  if (isTwilight) {
    const hasCloud = cloud >= 5;
    const density = hasCloud ? 0.16 + ((cloud - 5) / 70) * 0.56 : 0;
    if (sunAlign >= 0.55) {
      return {
        base: '#A84A38',
        cloudColor: hasCloud ? '#F6B87A' : null,
        cloudDensity: density,
        highOnly,
        rain: false,
        stars: false,
      };
    }
    if (key === 'center' || sunAlign >= 0.2) {
      return {
        base: key === 'center' ? '#2B3057' : '#5E3D58',
        cloudColor: hasCloud ? '#D99482' : null,
        cloudDensity: density,
        highOnly,
        rain: false,
        stars: false,
      };
    }
    return {
      base: '#192545',
      cloudColor: hasCloud ? '#697499' : null,
      cloudDensity: density,
      highOnly,
      rain: false,
      stars: false,
    };
  }

  // 4) 밤 (-6° 미만)
  if (isNight) {
    const hasCloud = cloud >= 8;
    const density = hasCloud ? 0.16 + ((cloud - 8) / 67) * 0.48 : 0;
    return {
      base: key === 'center' ? '#070D1D' : '#0D1730',
      cloudColor: hasCloud ? '#263452' : null,
      cloudDensity: density,
      highOnly,
      rain: false,
      stars: cloud < 45 || highOnly,
    };
  }

  // 5) 낮 (차분한 대기 블루 + 5% 이상 구름 분포 표시)
  const hasCloud = cloud >= 5;
  const density = hasCloud ? 0.16 + ((cloud - 5) / 70) * 0.56 : 0;
  return {
    base: key === 'center' ? '#1E4C85' : '#336BA8',
    cloudColor: hasCloud ? '#E8F1FC' : null,
    cloudDensity: density,
    highOnly,
    rain: false,
    stars: false,
  };
}

const GRID_STEP = 3;

function sectorOfDirection(dx: number, dy: number, dist2: number): SectorKey {
  if (dist2 <= ZENITH_R * ZENITH_R) return 'center';
  if (Math.abs(dy) >= Math.abs(dx)) return dy < 0 ? 'N' : 'S';
  return dx > 0 ? 'E' : 'W';
}

/** 픽셀 격자 기반 전천구 돔 베이스 + 가장자리 Bayer/해시 지터 테두리 마감 */
function buildPixelDomeBaseAndRim(paints: Record<SectorKey, SectorPaint>): { baseSvg: string; rimSvg: string } {
  const baseByColor = new Map<string, string>();
  let rimD = '';
  const minC = Math.floor((HALF - DOME_R - 4) / GRID_STEP) * GRID_STEP;
  const maxC = Math.ceil((HALF + DOME_R + 4) / GRID_STEP) * GRID_STEP;
  const innerR = DOME_R - 3;
  const outerR = DOME_R + 3;

  for (let y = minC; y <= maxC; y += GRID_STEP) {
    for (let x = minC; x <= maxC; x += GRID_STEP) {
      const cx = x + GRID_STEP * 0.5;
      const cy = y + GRID_STEP * 0.5;
      const dx = cx - HALF;
      const dy = cy - HALF;
      const dist2 = dx * dx + dy * dy;
      const r = Math.sqrt(dist2);
      if (r > outerR) continue;

      const gx = Math.floor(x / GRID_STEP);
      const gy = Math.floor(y / GRID_STEP);
      const dither = bayer4(gx, gy) * 0.65 + hash2(gx, gy) * 0.35;
      const key = sectorOfDirection(dx, dy, dist2);
      const col = paints[key].base;

      if (r <= innerR) {
        const seg = `M${x} ${y}h${GRID_STEP + 0.15}v${GRID_STEP + 0.15}h-${GRID_STEP + 0.15}z`;
        baseByColor.set(col, (baseByColor.get(col) ?? '') + seg);
      } else {
        // 원 가장자리(DOME_R - 3 ~ DOME_R + 3): 바깥으로 갈수록 지터 도트로 자연스럽게 흩어지며 마감
        const u = (r - innerR) / (outerR - innerR);
        if (1 - u > dither) {
          const sz = u > 0.55 ? 2 : GRID_STEP;
          const off = u > 0.55 ? 0.5 : 0;
          const seg = `M${(x + off).toFixed(1)} ${(y + off).toFixed(1)}h${sz}v${sz}h-${sz}z`;
          baseByColor.set(col, (baseByColor.get(col) ?? '') + seg);
        }
      }

      // 픽셀·지터 원형 테두리 링 (매끈한 원 선 대체)
      if (Math.abs(r - DOME_R) <= 2.0 && dither < 0.58) {
        rimD += `M${x + 0.5} ${y + 0.5}h2v2h-2z`;
      }
    }
  }

  let baseSvg = '';
  baseByColor.forEach((d, fill) => {
    baseSvg += `<path d="${d}" fill="${fill}"/>`;
  });
  const rimSvg = rimD ? `<path d="${rimD}" fill="#F1F5F9" fill-opacity="0.34"/>` : '';
  return { baseSvg, rimSvg };
}

function buildDotDitherOverlay(paints: Record<SectorKey, SectorPaint>, sectors: SkySectors): string {
  const step = GRID_STEP;
  const cloudByStyle = new Map<string, { color: string; opacity: string; d: string }>();
  let rainD = '';
  let starD = '';

  const minC = Math.floor((HALF - DOME_R - 2) / step) * step;
  const maxC = Math.ceil((HALF + DOME_R + 2) / step) * step;
  for (let y = minC; y <= maxC; y += step) {
    for (let x = minC; x <= maxC; x += step) {
      const cx = x + step * 0.5;
      const cy = y + step * 0.5;
      const dx = cx - HALF;
      const dy = cy - HALF;
      const dist2 = dx * dx + dy * dy;
      const r = Math.sqrt(dist2);
      if (r > DOME_R + 1.5) continue;

      const gx = Math.floor(x / step);
      const gy = Math.floor(y / step);
      const threshold = bayer4(gx, gy);
      const edgeDither = threshold * 0.65 + hash2(gx, gy) * 0.35;
      if (r > DOME_R - 2.5 && (DOME_R + 1.5 - r) / 4 <= edgeDither) continue;

      const key = sectorOfDirection(dx, dy, dist2);
      const paint = paints[key];
      const sec = sectors[key];
      const isOvercast = paint.rain || (sec.cloudPct >= 75 && !paint.highOnly);

      if (paint.cloudColor && paint.cloudDensity > 0) {
        // 저주파 패치 + 미세 결 합성으로 적은 운량(5~30%)에서도 구름 덩어리/실타래 분포가 한눈에 읽히도록 집중
        const patch = paint.highOnly
          ? 0.5 + 0.5 * Math.sin(gx * 0.14 + gy * 0.30 + 0.4) * Math.cos(gx * 0.08 - gy * 0.22)
          : 0.5 + 0.5 * Math.sin(gx * 0.19 + gy * 0.15 + 0.7) * Math.cos(gx * 0.16 - gy * 0.21);
        const detail = 0.5 + 0.5 * Math.sin(gx * 0.46 - gy * 0.31);
        const envelope = patch * 0.78 + detail * 0.22;
        // 흐림/비 구역은 구름 도트를 더 촘촘·불투명하게 채워 아래의 태양을 자연스럽게 가림
        const local = isOvercast
          ? 0.58 + envelope * 0.65
          : paint.cloudDensity * (0.28 + envelope * 1.48);
        if (local > threshold) {
          const opacity = paint.highOnly ? '0.58' : isOvercast ? '0.94' : '0.84';
          const dot = isOvercast ? 2.8 : 2.1;
          const styleKey = `${paint.cloudColor}|${opacity}`;
          const prev = cloudByStyle.get(styleKey);
          const seg = `M${x} ${y}h${dot}v${dot}h-${dot}z`;
          if (prev) prev.d += seg;
          else cloudByStyle.set(styleKey, { color: paint.cloudColor, opacity, d: seg });
        }
      }

      if (paint.rain && ((gx * 7 + gy * 13) % 13 === 0)) {
        rainD += `M${x} ${y}l-1 3`;
      }

      if (paint.stars && ((gx * 19 + gy * 37) % 41 === 0)) {
        starD += `M${x} ${y}h1.5v1.5h-1.5z`;
      }
    }
  }

  let out = '';
  cloudByStyle.forEach(({ color, opacity, d }) => {
    out += `<path d="${d}" fill="${color}" fill-opacity="${opacity}"/>`;
  });
  if (rainD) {
    out += `<path d="${rainD}" stroke="#93C5FD" stroke-width="1" stroke-opacity="0.65" fill="none"/>`;
  }
  if (starD) {
    out += `<path d="${starD}" fill="#F1F5F9" fill-opacity="0.82"/>`;
  }
  return out;
}

/** 오늘 하루 태양 궤적(지평선 위 구간)을 점선 호로 투영 */
function renderSolarArc(now: Date, lat: number, lon: number): string {
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const startMs = dayStart.getTime();
  const pts: string[] = [];
  for (let m = 0; m <= 24 * 60; m += 30) {
    const p = SunCalc.getPosition(new Date(startMs + m * 60_000), lat, lon);
    const altDeg = (p.altitude * 180) / Math.PI;
    if (altDeg < 0) continue;
    const azDeg = ((p.azimuth * 180) / Math.PI + 180 + 360) % 360;
    const pt = projectDome(altDeg, azDeg, DOME_R - 2);
    pts.push(`${pts.length === 0 ? 'M' : 'L'}${pt.x} ${pt.y}`);
  }
  if (pts.length < 2) return '';
  return `<path d="${pts.join(' ')}" fill="none" stroke="#FBBF24" stroke-opacity="0.52" stroke-width="1.2" stroke-dasharray="2 2.5"/>`;
}

/** 간결한 직선 기하 방위 글리프(AndroidSVG 폰트 의존성 제거) */
function renderCardinal(letter: 'N' | 'E' | 'S' | 'W', cx: number, cy: number): string {
  const stroke = letter === 'N' ? '#38BDF8' : '#94A3B8';
  const op = letter === 'N' ? '0.95' : '0.82';
  const paths: Record<'N' | 'E' | 'S' | 'W', string> = {
    N: `M${cx - 2.4} ${cy + 3}V${cy - 3}L${cx + 2.4} ${cy + 3}V${cy - 3}`,
    E: `M${cx + 2.2} ${cy - 3}H${cx - 2.2}V${cy + 3}H${cx + 2.2} M${cx - 2.2} ${cy}H${cx + 1.5}`,
    S: `M${cx + 2.2} ${cy - 2.5}H${cx - 2.2}V${cy}H${cx + 2.2}V${cy + 2.8}H${cx - 2.2}`,
    W: `M${cx - 3.2} ${cy - 3}L${cx - 1.8} ${cy + 3}L${cx} ${cy - 0.8}L${cx + 1.8} ${cy + 3}L${cx + 3.2} ${cy - 3}`,
  };
  return `<path d="${paths[letter]}" fill="none" stroke="${stroke}" stroke-opacity="${op}" stroke-width="1.35" stroke-linecap="square" stroke-linejoin="miter"/>`;
}

/** 태양·달을 구름 아래 3px 픽셀 도트 + Bayer 지터 광휘로 렌더링 (흐림·비 구역에서는 자동 감쇠/차폐) */
function renderSunAndMoon(
  now: Date,
  lat: number,
  lon: number,
  sunAltDeg: number,
  sunAzDeg: number,
  sectors: SkySectors,
  paints: Record<SectorKey, SectorPaint>,
): { defs: string; markers: string } {
  let defs = '';
  let markers = '';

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

  // 달(지평선 위일 때 구름 아래 픽셀 도트로 표시)
  const moonPos = SunCalc.getMoonPosition(now, lat, lon);
  const moonAltDeg = (moonPos.altitude * 180) / Math.PI;
  if (moonAltDeg > 0) {
    const moonAzDeg = ((moonPos.azimuth * 180) / Math.PI + 180 + 360) % 360;
    const mp = projectDome(moonAltDeg, moonAzDeg, DOME_R - 4);
    const moonKey = sectorOfDirection(mp.x - HALF, mp.y - HALF, (mp.x - HALF) ** 2 + (mp.y - HALF) ** 2);
    const moonCloud = sectors[moonKey].cloudPct;
    const moonVis = paints[moonKey].rain ? 0.15 : moonCloud >= 75 && !paints[moonKey].highOnly ? 0.30 : 1.0;
    const moonOp = (sunAltDeg < -6 ? 0.92 : 0.48) * moonVis;
    markers += drawPixelHalo(mp.x, mp.y, 2.2, 4.0, 8.5, '#EEF2FF', '#A5B4FC', moonOp);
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

    if (sunAltDeg < -1) {
      markers += drawPixelHalo(sp.x, sp.y, 2.2, 4.2, 10.5, '#FDE68A', '#F97316', 0.85 * sunVis);
    } else {
      markers += drawPixelHalo(sp.x, sp.y, 3.0, 5.8, 16.0, coreColor, glowColor, 0.96 * sunVis);
    }
  }

  return { defs, markers };
}

/** 좌상단 3칸 운량/강수 도트 인디케이터(앱 하단 독의 구름 저·중·상 □□■ 스타일과 통일) */
function renderCornerCloudDots(sectors: SkySectors): string {
  const all = [sectors.center, sectors.N, sectors.E, sectors.S, sectors.W];
  const anyRain = all.some(s => s.precipMm >= 0.15);
  const hasLayers = all.some(s => s.highPct != null || s.midPct != null || s.lowPct != null);
  const activeColor = anyRain ? '#38BDF8' : '#E2E8F0';
  let out = '';
  if (hasLayers) {
    const avgLow = all.reduce((a, s) => a + (s.lowPct ?? 0), 0) / all.length;
    const avgMid = all.reduce((a, s) => a + (s.midPct ?? 0), 0) / all.length;
    const avgHigh = all.reduce((a, s) => a + (s.highPct ?? 0), 0) / all.length;
    const layers = [avgLow, avgMid, avgHigh];
    for (let i = 0; i < 3; i++) {
      const pct = layers[i];
      const on = pct >= 10 || (anyRain && i === 0);
      const op = !on ? '0.16' : pct >= 50 ? '0.92' : '0.58';
      out += `<rect x="${9 + i * 5}" y="9" width="3" height="3" fill="${on ? activeColor : '#F1F5F9'}" fill-opacity="${op}"/>`;
    }
    return out;
  }
  const avgCloud = all.reduce((acc, s) => acc + s.cloudPct, 0) / all.length;
  const level = avgCloud >= 70 ? 3 : avgCloud >= 35 ? 2 : avgCloud >= 5 ? 1 : 0;
  for (let i = 0; i < 3; i++) {
    const on = i < level || (anyRain && i === 0);
    out += `<rect x="${9 + i * 5}" y="9" width="3" height="3" fill="${on ? activeColor : '#F1F5F9'}" fill-opacity="${on ? '0.9' : '0.16'}"/>`;
  }
  return out;
}

function buildSkyBoardSvg(data: WidgetData): string {
  const now = new Date();
  const pos = SunCalc.getPosition(now, data.lat, data.lon);
  const sunAltDeg = (pos.altitude * 180) / Math.PI;
  const sunAzDeg = ((pos.azimuth * 180) / Math.PI + 180 + 360) % 360;

  const keys: SectorKey[] = ['N', 'E', 'S', 'W', 'center'];
  const paints = {} as Record<SectorKey, SectorPaint>;
  for (const k of keys) {
    paints[k] = computeSectorPaint(k, data.sectors[k], sunAltDeg, sunAzDeg);
  }

  const { baseSvg, rimSvg } = buildPixelDomeBaseAndRim(paints);
  const ditherOverlay = buildDotDitherOverlay(paints, data.sectors);
  const solarArc = renderSolarArc(now, data.lat, data.lon);
  const { defs: bodyDefs, markers: bodyMarkers } = renderSunAndMoon(
    now,
    data.lat,
    data.lon,
    sunAltDeg,
    sunAzDeg,
    data.sectors,
    paints,
  );

  // 지평선 눈금(30° 간격) + 45° 고도 점선 원 + 구역 대각선 + 천정 십자선 (외곽 원은 rimSvg 픽셀 지터로 대체)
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
  const reticle =
    `<path d="${diag(45)} ${diag(135)} ${diag(225)} ${diag(315)}" stroke="#F1F5F9" stroke-opacity="0.16" stroke-width="0.9"/>` +
    `<circle cx="${HALF}" cy="${HALF}" r="${ZENITH_R}" fill="none" stroke="#F1F5F9" stroke-opacity="0.22" stroke-width="0.9" stroke-dasharray="2 2.5"/>` +
    `<path d="M${HALF - 2.5} ${HALF}H${HALF + 2.5} M${HALF} ${HALF - 2.5}V${HALF + 2.5}" stroke="#F1F5F9" stroke-opacity="0.28" stroke-width="0.9"/>` +
    `<path d="${ticks}" stroke="#F1F5F9" stroke-opacity="0.34" stroke-width="1"/>` +
    rimSvg;

  // 다크 글래스 여백 위의 방위 라벨
  const compass =
    renderCardinal('N', HALF, 12.5) +
    renderCardinal('E', SIZE - 12.5, HALF) +
    renderCardinal('S', HALF, SIZE - 12.5) +
    renderCardinal('W', 12.5, HALF);

  const cloudDots = renderCornerCloudDots(data.sectors);

  // ForeScape 0px 직각 글래스 프레임 + 4모서리 정밀 틱
  const accentTick = '#38BDF8';
  const frame =
    `<rect x="1" y="1" width="${SIZE - 2}" height="${SIZE - 2}" fill="none" stroke="#F1F5F9" stroke-opacity="0.22" stroke-width="1"/>` +
    `<path d="M1 7V1H7 M${SIZE - 7} 1H${SIZE - 1}V7 M${SIZE - 1} ${SIZE - 7}V${SIZE - 1}H${SIZE - 7} M7 ${SIZE - 1}H1V${SIZE - 7}" fill="none" stroke="${accentTick}" stroke-opacity="0.55" stroke-width="1.2"/>`;

  const sunWashCircle = sunAltDeg >= -6 ? `<circle cx="${HALF}" cy="${HALF}" r="${DOME_R}" fill="url(#sunWash)"/>` : '';

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">` +
    `<defs>` +
    `<clipPath id="domeClip"><circle cx="${HALF}" cy="${HALF}" r="${DOME_R}"/></clipPath>` +
    `<linearGradient id="glassSheen" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.08"/>` +
    `<stop offset="45%" stop-color="#FFFFFF" stop-opacity="0.01"/>` +
    `<stop offset="100%" stop-color="#000000" stop-opacity="0.16"/>` +
    `</linearGradient>` +
    bodyDefs +
    `</defs>` +
    `<rect x="1" y="1" width="${SIZE - 2}" height="${SIZE - 2}" fill="#0A0F1A" fill-opacity="0.86"/>` +
    `<rect x="1" y="1" width="${SIZE - 2}" height="${SIZE - 2}" fill="url(#glassSheen)"/>` +
    baseSvg +
    `<g clip-path="url(#domeClip)">` +
    sunWashCircle +
    `</g>` +
    bodyMarkers +
    ditherOverlay +
    `<g clip-path="url(#domeClip)">` +
    solarArc +
    `</g>` +
    reticle +
    compass +
    cloudDots +
    frame +
    `</svg>`
  );
}

export function SunsetWidget({ data }: SunsetWidgetProps) {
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

  const svg = buildSkyBoardSvg(safeData);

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
