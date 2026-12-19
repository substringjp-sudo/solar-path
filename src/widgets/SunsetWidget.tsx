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

/** N/E/S/W 부채꼴 링 경로(45° 대각선 경계, 내반경 ZENITH_R ~ 외반경 DOME_R) */
function sectorRingPath(key: Exclude<SectorKey, 'center'>): string {
  const startDeg = SECTOR_AZIMUTH[key] - 45;
  const endDeg = SECTOR_AZIMUTH[key] + 45;
  const pt = (r: number, deg: number) => {
    const rad = (deg * Math.PI) / 180;
    return `${(HALF + Math.sin(rad) * r).toFixed(1)} ${(HALF - Math.cos(rad) * r).toFixed(1)}`;
  };
  return (
    `M${pt(DOME_R, startDeg)} ` +
    `A${DOME_R} ${DOME_R} 0 0 1 ${pt(DOME_R, endDeg)} ` +
    `L${pt(ZENITH_R, endDeg)} ` +
    `A${ZENITH_R} ${ZENITH_R} 0 0 0 ${pt(ZENITH_R, startDeg)} Z`
  );
}

function sectorAtPoint(x: number, y: number): SectorKey | null {
  const dx = x - HALF;
  const dy = y - HALF;
  const dist2 = dx * dx + dy * dy;
  if (dist2 > (DOME_R - 1) * (DOME_R - 1)) return null;
  if (dist2 <= ZENITH_R * ZENITH_R) return 'center';
  if (Math.abs(dy) >= Math.abs(dx)) return dy < 0 ? 'N' : 'S';
  return dx > 0 ? 'E' : 'W';
}

function buildDotDitherOverlay(paints: Record<SectorKey, SectorPaint>): string {
  const step = 3;
  const dot = 2;
  const cloudByStyle = new Map<string, { color: string; opacity: string; d: string }>();
  let rainD = '';
  let starD = '';

  const minC = HALF - DOME_R;
  const maxC = HALF + DOME_R;
  for (let y = minC; y <= maxC; y += step) {
    for (let x = minC; x <= maxC; x += step) {
      const key = sectorAtPoint(x + 1, y + 1);
      if (!key) continue;
      const paint = paints[key];
      const gx = Math.floor(x / step);
      const gy = Math.floor(y / step);
      const threshold = bayer4(gx, gy);

      if (paint.cloudColor && paint.cloudDensity > 0) {
        // 저주파 패치 + 미세 결 합성으로 적은 운량(5~30%)에서도 구름 덩어리/실타래 분포가 한눈에 읽히도록 집중
        const patch = paint.highOnly
          ? 0.5 + 0.5 * Math.sin(gx * 0.14 + gy * 0.30 + 0.4) * Math.cos(gx * 0.08 - gy * 0.22)
          : 0.5 + 0.5 * Math.sin(gx * 0.19 + gy * 0.15 + 0.7) * Math.cos(gx * 0.16 - gy * 0.21);
        const detail = 0.5 + 0.5 * Math.sin(gx * 0.46 - gy * 0.31);
        const envelope = patch * 0.78 + detail * 0.22;
        const local = paint.cloudDensity * (0.28 + envelope * 1.48);
        if (local > threshold) {
          const opacity = paint.highOnly ? '0.58' : '0.80';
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

function renderSunAndMoon(
  now: Date,
  lat: number,
  lon: number,
  sunAltDeg: number,
  sunAzDeg: number,
): { defs: string; markers: string } {
  let defs = '';
  let markers = '';

  // 달(지평선 위일 때 은은하게 표시 — 특히 야간에 유용)
  const moonPos = SunCalc.getMoonPosition(now, lat, lon);
  const moonAltDeg = (moonPos.altitude * 180) / Math.PI;
  if (moonAltDeg > 0) {
    const moonAzDeg = ((moonPos.azimuth * 180) / Math.PI + 180 + 360) % 360;
    const mp = projectDome(moonAltDeg, moonAzDeg, DOME_R - 3);
    const moonOp = sunAltDeg < -6 ? 0.92 : 0.45;
    markers +=
      `<circle cx="${mp.x}" cy="${mp.y}" r="5.5" fill="#A5B4FC" fill-opacity="${(moonOp * 0.24).toFixed(2)}"/>` +
      `<circle cx="${mp.x}" cy="${mp.y}" r="2.4" fill="#E0E7FF" fill-opacity="${moonOp.toFixed(2)}"/>`;
  }

  // 태양(-6° 이상일 때 표시)
  if (sunAltDeg >= -6) {
    const sp = projectDome(Math.max(0, sunAltDeg), sunAzDeg, DOME_R - 2);
    const isTwilight = sunAltDeg <= 10;
    const glowColor = isTwilight ? '#F97316' : '#FBBF24';
    const coreColor = isTwilight ? '#FDE68A' : '#FFFDF5';

    defs +=
      `<radialGradient id="sunWash" cx="${sp.x}" cy="${sp.y}" r="42" gradientUnits="userSpaceOnUse">` +
      `<stop offset="0%" stop-color="${glowColor}" stop-opacity="${isTwilight ? '0.42' : '0.26'}"/>` +
      `<stop offset="100%" stop-color="${glowColor}" stop-opacity="0"/>` +
      `</radialGradient>` +
      `<radialGradient id="sunHalo" cx="${sp.x}" cy="${sp.y}" r="11" gradientUnits="userSpaceOnUse">` +
      `<stop offset="0%" stop-color="${glowColor}" stop-opacity="0.72"/>` +
      `<stop offset="100%" stop-color="${glowColor}" stop-opacity="0"/>` +
      `</radialGradient>`;

    if (sunAltDeg < -1) {
      markers +=
        `<circle cx="${sp.x}" cy="${sp.y}" r="7" fill="url(#sunHalo)"/>` +
        `<circle cx="${sp.x}" cy="${sp.y}" r="2.2" fill="#F97316" fill-opacity="0.9"/>`;
    } else {
      markers +=
        `<circle cx="${sp.x}" cy="${sp.y}" r="11" fill="url(#sunHalo)"/>` +
        `<circle cx="${sp.x}" cy="${sp.y}" r="4.2" fill="${glowColor}"/>` +
        `<circle cx="${sp.x}" cy="${sp.y}" r="2.1" fill="${coreColor}"/>`;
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

  let sectorsSvg = '';
  for (const k of ['N', 'E', 'S', 'W'] as const) {
    sectorsSvg += `<path d="${sectorRingPath(k)}" fill="${paints[k].base}"/>`;
  }
  sectorsSvg += `<circle cx="${HALF}" cy="${HALF}" r="${ZENITH_R}" fill="${paints.center.base}"/>`;

  const ditherOverlay = buildDotDitherOverlay(paints);
  const solarArc = renderSolarArc(now, data.lat, data.lon);
  const { defs: bodyDefs, markers: bodyMarkers } = renderSunAndMoon(now, data.lat, data.lon, sunAltDeg, sunAzDeg);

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
  const reticle =
    `<path d="${diag(45)} ${diag(135)} ${diag(225)} ${diag(315)}" stroke="#F1F5F9" stroke-opacity="0.16" stroke-width="0.9"/>` +
    `<circle cx="${HALF}" cy="${HALF}" r="${ZENITH_R}" fill="none" stroke="#F1F5F9" stroke-opacity="0.24" stroke-width="0.9" stroke-dasharray="2 2.5"/>` +
    `<path d="M${HALF - 2.5} ${HALF}H${HALF + 2.5} M${HALF} ${HALF - 2.5}V${HALF + 2.5}" stroke="#F1F5F9" stroke-opacity="0.28" stroke-width="0.9"/>` +
    `<path d="${ticks}" stroke="#F1F5F9" stroke-opacity="0.34" stroke-width="1"/>` +
    `<circle cx="${HALF}" cy="${HALF}" r="${DOME_R}" fill="none" stroke="#F1F5F9" stroke-opacity="0.30" stroke-width="1"/>`;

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
    `<g clip-path="url(#domeClip)">` +
    sectorsSvg +
    ditherOverlay +
    sunWashCircle +
    solarArc +
    `</g>` +
    reticle +
    bodyMarkers +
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
