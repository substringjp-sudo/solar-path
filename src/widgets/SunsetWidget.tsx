import React from 'react';
import SunCalc from 'suncalc';
import { FlexWidget, SvgWidget } from 'react-native-android-widget';

export interface SkySector {
  /** 운량 (0~100%) */
  cloudPct: number;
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
const IN = 4;
const OUT = SIZE - IN;
const C_IN = 50;
const C_OUT = SIZE - C_IN;

const SECTOR_POLYGONS: Record<SectorKey, string> = {
  N: `${IN},${IN} ${OUT},${IN} ${C_OUT},${C_IN} ${C_IN},${C_IN}`,
  E: `${OUT},${IN} ${OUT},${OUT} ${C_OUT},${C_OUT} ${C_OUT},${C_IN}`,
  S: `${OUT},${OUT} ${IN},${OUT} ${C_IN},${C_OUT} ${C_OUT},${C_OUT}`,
  W: `${IN},${OUT} ${IN},${IN} ${C_IN},${C_IN} ${C_IN},${C_OUT}`,
  center: `${C_IN},${C_IN} ${C_OUT},${C_IN} ${C_OUT},${C_OUT} ${C_IN},${C_OUT}`,
};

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

interface SectorPaint {
  base: string;
  cloudColor: string | null;
  cloudDensity: number; // 0~1
  rain: boolean;
  stars: boolean;
}

function computeSectorPaint(
  key: SectorKey,
  sector: SkySector,
  sunAltDeg: number,
  sunAzDeg: number,
): SectorPaint {
  const cloud = Math.max(0, Math.min(100, sector.cloudPct));
  const rain = sector.precipMm >= 0.15;
  const isNight = sunAltDeg < -6;
  const isSunset = sunAltDeg >= -6 && sunAltDeg <= 10;

  const sunAlign =
    key === 'center'
      ? 0.45
      : Math.max(0, Math.cos((angularDiffDeg(SECTOR_AZIMUTH[key], sunAzDeg) * Math.PI) / 180));

  // 1) 비 / 눈
  if (rain) {
    if (isNight) return { base: '#161C29', cloudColor: '#252E40', cloudDensity: 0.35, rain: true, stars: false };
    if (isSunset) return { base: '#3E394C', cloudColor: '#564E66', cloudDensity: 0.35, rain: true, stars: false };
    return { base: '#505B6B', cloudColor: '#697587', cloudDensity: 0.35, rain: true, stars: false };
  }

  // 2) 흐림 (운량 75% 이상)
  if (cloud >= 75) {
    if (isNight) return { base: '#1E2536', cloudColor: '#2C354A', cloudDensity: 0.3, rain: false, stars: false };
    if (isSunset) {
      const base = sunAlign >= 0.5 ? '#7E5458' : '#4C4A5E';
      const cloudColor = sunAlign >= 0.5 ? '#B87662' : '#65637A';
      return { base, cloudColor, cloudDensity: 0.35, rain: false, stars: false };
    }
    return { base: '#8B97A8', cloudColor: '#ABB5C4', cloudDensity: 0.3, rain: false, stars: false };
  }

  // 3) 노을 / 여명 (-6° ~ 10°)
  if (isSunset) {
    const hasPartly = cloud >= 22;
    const density = hasPartly ? 0.18 + ((cloud - 22) / 53) * 0.45 : 0;
    if (sunAlign >= 0.55) {
      return {
        base: '#F06A3E',
        cloudColor: hasPartly ? '#FFD28A' : null,
        cloudDensity: density,
        rain: false,
        stars: false,
      };
    }
    if (key === 'center' || sunAlign >= 0.2) {
      return {
        base: key === 'center' ? '#584B7D' : '#A6546C',
        cloudColor: hasPartly ? '#F2A988' : null,
        cloudDensity: density,
        rain: false,
        stars: false,
      };
    }
    return {
      base: '#283663',
      cloudColor: hasPartly ? '#7D7AA3' : null,
      cloudDensity: density,
      rain: false,
      stars: false,
    };
  }

  // 4) 밤 (-6° 미만)
  if (isNight) {
    const hasPartly = cloud >= 25;
    const density = hasPartly ? 0.16 + ((cloud - 25) / 50) * 0.4 : 0;
    return {
      base: key === 'center' ? '#091024' : '#101A36',
      cloudColor: hasPartly ? '#2D3A57' : null,
      cloudDensity: density,
      rain: false,
      stars: cloud < 35,
    };
  }

  // 5) 낮 (맑음 vs 조각구름)
  const hasPartly = cloud >= 22;
  const density = hasPartly ? 0.18 + ((cloud - 22) / 53) * 0.48 : 0;
  return {
    base: key === 'center' ? '#2A84EA' : '#4BA7FF',
    cloudColor: hasPartly ? '#F4F8FF' : null,
    cloudDensity: density,
    rain: false,
    stars: false,
  };
}

function pointInSector(key: SectorKey, x: number, y: number): boolean {
  if (x < IN || x >= OUT || y < IN || y >= OUT) return false;
  const inCenter = x >= C_IN && x < C_OUT && y >= C_IN && y < C_OUT;
  if (key === 'center') return inCenter;
  if (inCenter) return false;

  const dx = x - HALF;
  const dy = y - HALF;
  if (Math.abs(dy) >= Math.abs(dx)) {
    return dy < 0 ? key === 'N' : key === 'S';
  }
  return dx > 0 ? key === 'E' : key === 'W';
}

function buildDitherOverlay(key: SectorKey, paint: SectorPaint): string {
  const step = 4;
  let cloudD = '';
  let rainD = '';
  let starD = '';

  for (let y = IN; y < OUT; y += step) {
    for (let x = IN; x < OUT; x += step) {
      if (!pointInSector(key, x + 2, y + 2)) continue;
      const gx = x >> 2;
      const gy = y >> 2;
      const threshold = bayer4(gx, gy);

      if (paint.cloudColor && paint.cloudDensity > 0) {
        // 구름 덩어리감을 주기 위해 완만한 파동 모듈레이션 적용
        const wave = 0.5 + 0.5 * Math.sin(gx * 0.45 + gy * 0.32) * Math.cos(gx * 0.27 - gy * 0.41);
        const local = paint.cloudDensity * (0.65 + wave * 0.7);
        if (local > threshold) {
          cloudD += `M${x} ${y}h${step}v${step}h-${step}z`;
        }
      }

      if (paint.rain && ((gx * 7 + gy * 13) % 11 === 0)) {
        rainD += `M${x + 1} ${y}h2v4h-2z`;
      }

      if (paint.stars && ((gx * 17 + gy * 31) % 29 === 0)) {
        starD += `M${x + 1} ${y + 1}h2v2h-2z`;
      }
    }
  }

  let out = '';
  if (cloudD && paint.cloudColor) {
    out += `<path d="${cloudD}" fill="${paint.cloudColor}" fill-opacity="0.86"/>`;
  }
  if (rainD) {
    out += `<path d="${rainD}" fill="#B8D4F5" fill-opacity="0.72"/>`;
  }
  if (starD) {
    out += `<path d="${starD}" fill="#E6F0FF" fill-opacity="0.78"/>`;
  }
  return out;
}

// 3×5 픽셀 방위 글리프 (AndroidSVG 폰트 의존성 제거)
const COMPASS_GLYPHS: Record<'N' | 'E' | 'S' | 'W', string[]> = {
  N: ['101', '111', '111', '101', '101'],
  E: ['111', '100', '110', '100', '111'],
  S: ['111', '100', '111', '001', '111'],
  W: ['101', '101', '111', '111', '101'],
};

function renderCompassGlyph(letter: 'N' | 'E' | 'S' | 'W', cx: number, cy: number): string {
  const rows = COMPASS_GLYPHS[letter];
  const px = 2;
  const w = 3 * px;
  const h = 5 * px;
  const x0 = Math.round(cx - w / 2);
  const y0 = Math.round(cy - h / 2);

  let d = '';
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < rows[r].length; c++) {
      if (rows[r][c] === '1') {
        d += `M${x0 + c * px} ${y0 + r * px}h${px}v${px}h-${px}z`;
      }
    }
  }

  return (
    `<rect x="${x0 - 2}" y="${y0 - 2}" width="${w + 4}" height="${h + 4}" fill="#090C16" fill-opacity="0.58"/>` +
    `<path d="${d}" fill="#F4F7FF" fill-opacity="0.95"/>`
  );
}

function renderSunMarker(sunAltDeg: number, sunAzDeg: number): string {
  if (sunAltDeg < -6) return '';

  const azRad = (sunAzDeg * Math.PI) / 180;
  const altClamped = Math.max(0, Math.min(90, sunAltDeg));
  // 고도 90° → 중심(r=0), 고도 0° → 가장자리(r=1)
  const r = 1 - altClamped / 90;
  const maxRadius = HALF - IN - 12;
  const sx = Math.round(HALF + Math.sin(azRad) * r * maxRadius);
  const sy = Math.round(HALF - Math.cos(azRad) * r * maxRadius);

  // 박명 직후(-6° ~ -1°): 지평선 가장자리에 작은 잔광 점만 표시
  if (sunAltDeg < -1) {
    return (
      `<rect x="${sx - 4}" y="${sy - 4}" width="8" height="8" fill="#120B18" fill-opacity="0.8"/>` +
      `<rect x="${sx - 2}" y="${sy - 2}" width="4" height="4" fill="#FF8442"/>`
    );
  }

  const isSunset = sunAltDeg <= 10;
  const outerGlow = isSunset ? '#FF7B3B' : '#FFD84D';
  const core = isSunset ? '#FFE6A8' : '#FFFDF2';

  // ForeScape 픽셀 태양 마커 (어두운 외곽 + 밝은 코어 + 4방향 도트 광선)
  return (
    `<rect x="${sx - 8}" y="${sy - 6}" width="16" height="12" fill="#0B0914" fill-opacity="0.88"/>` +
    `<rect x="${sx - 6}" y="${sy - 8}" width="12" height="16" fill="#0B0914" fill-opacity="0.88"/>` +
    `<rect x="${sx - 6}" y="${sy - 4}" width="12" height="8" fill="${outerGlow}"/>` +
    `<rect x="${sx - 4}" y="${sy - 6}" width="8" height="12" fill="${outerGlow}"/>` +
    `<rect x="${sx - 3}" y="${sy - 3}" width="6" height="6" fill="${core}"/>` +
    `<rect x="${sx - 1}" y="${sy - 12}" width="2" height="2" fill="${core}"/>` +
    `<rect x="${sx - 1}" y="${sy + 10}" width="2" height="2" fill="${core}"/>` +
    `<rect x="${sx - 12}" y="${sy - 1}" width="2" height="2" fill="${core}"/>` +
    `<rect x="${sx + 10}" y="${sy - 1}" width="2" height="2" fill="${core}"/>`
  );
}

function buildSkyBoardSvg(data: WidgetData): string {
  const now = new Date();
  const pos = SunCalc.getPosition(now, data.lat, data.lon);
  const sunAltDeg = (pos.altitude * 180) / Math.PI;
  const sunAzDeg = ((pos.azimuth * 180) / Math.PI + 180 + 360) % 360;

  const keys: SectorKey[] = ['N', 'E', 'S', 'W', 'center'];
  let sectorsSvg = '';

  for (const key of keys) {
    const paint = computeSectorPaint(key, data.sectors[key], sunAltDeg, sunAzDeg);
    sectorsSvg += `<polygon points="${SECTOR_POLYGONS[key]}" fill="${paint.base}"/>`;
    sectorsSvg += buildDitherOverlay(key, paint);
  }

  // 구역 구분선 (얇고 절제된 어두운 선)
  const dividers =
    `<path d="M${IN} ${IN}L${C_IN} ${C_IN} M${OUT} ${IN}L${C_OUT} ${C_IN} M${OUT} ${OUT}L${C_OUT} ${C_OUT} M${IN} ${OUT}L${C_IN} ${C_OUT}" stroke="#090D18" stroke-opacity="0.34" stroke-width="1.5"/>` +
    `<rect x="${C_IN}" y="${C_IN}" width="${C_OUT - C_IN}" height="${C_OUT - C_IN}" fill="none" stroke="#090D18" stroke-opacity="0.38" stroke-width="1.5"/>`;

  // 방위 픽셀 라벨
  const compass =
    renderCompassGlyph('N', HALF, 16) +
    renderCompassGlyph('E', SIZE - 16, HALF) +
    renderCompassGlyph('S', HALF, SIZE - 16) +
    renderCompassGlyph('W', 16, HALF);

  const sunMarker = renderSunMarker(sunAltDeg, sunAzDeg);

  // ForeScape 2px 직각 노치 외곽선 (모서리 2×2px 비움)
  const borderColor = sunAltDeg < -6 ? '#495678' : '#E8EEF8';
  const frame =
    `<rect x="2" y="0" width="${SIZE - 4}" height="2" fill="${borderColor}" fill-opacity="0.85"/>` +
    `<rect x="2" y="${SIZE - 2}" width="${SIZE - 4}" height="2" fill="${borderColor}" fill-opacity="0.85"/>` +
    `<rect x="0" y="2" width="2" height="${SIZE - 4}" fill="${borderColor}" fill-opacity="0.85"/>` +
    `<rect x="${SIZE - 2}" y="2" width="2" height="${SIZE - 4}" fill="${borderColor}" fill-opacity="0.85"/>`;

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">` +
    `<rect x="2" y="2" width="${SIZE - 4}" height="${SIZE - 4}" fill="#0B0F1A"/>` +
    sectorsSvg +
    dividers +
    compass +
    sunMarker +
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
