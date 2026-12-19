/**
 * JitterTitle.tsx — 오프닝 화면용 수직·수평 직각 기하 폰트 + 내부 지터 그라데이션 + 배경 톤을 진하게 누르는 반투명 외곽 테두리.
 *
 * - 모든 글자를 곡선·사선 없는 100% 수직·수평(90°) 직각 막대로만 구성해 단단한 기하학적 인상을 줍니다.
 * - 글자 안쪽은 배경 노을과 확실히 구분되는 5단계 고대비 상→하 그라데이션을 Bayer 4×4 + 공간 해시 지터로 채웁니다.
 * - 글자 바깥쪽은 지터 노이즈 없이 따뜻한 딥 버건디 반투명 레이어를 4단계로 겹쳐 뒤 배경색을 자연스럽게 진하게 눌러 윤곽을 분리합니다.
 */
import React, { useMemo } from 'react';
import Svg, { Path } from 'react-native-svg';

export interface JitterTitleProps {
  text: string;
  /** 최대 표시 폭(dp). 화면 폭에 맞춰 글자 크기를 자동 조정합니다. */
  maxWidth: number;
  /** 기본 대문자 높이 기준 글자 크기(dp). */
  fontSize?: number;
  /** 지터 셀 한 변 크기(dp). */
  cellSize?: number;
}

// 어두운 박명·주황 노을 어느 배경 위에서도 또렷하게 대비되는 5단계 상→하 내부 그라데이션 팔레트
const FILL_PALETTE = [
  '#FFFFFF', // 최상단: 순백 하이라이트
  '#E4F2FF', // 상단: 차가운 하늘빛 아이스 화이트 (노을과 보색 대비)
  '#FFF2D9', // 중단: 밝은 아이보리 크림
  '#FFD996', // 하단: 햇빛 골드
  '#FFB463', // 최하단: 선명한 노을 앰버
] as const;

// 검은색 대신 뒤의 노을 배경을 자연스럽게 더 진하게 눌러주는 따뜻한 딥 와인/버건디 반투명 외곽 레이어 (바깥 → 안쪽)
const OUTLINE_LAYERS = [
  { expand: 7.5, color: '#331122', opacity: 0.12 },
  { expand: 5.0, color: '#2E0E1E', opacity: 0.20 },
  { expand: 3.0, color: '#290C1B', opacity: 0.32 },
  { expand: 1.5, color: '#240A18', opacity: 0.54 },
] as const;

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

function bayer4(x: number, y: number): number {
  return (BAYER4[((y & 3) << 2) | (x & 3)] + 0.5) / 16;
}

function hash2(x: number, y: number): number {
  const v = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return v - Math.floor(v);
}

/**
 * 100% 수직·수평 직각 막대 [x, y, w, h] 로만 정의한 기하학적 글꼴.
 * 기준 좌표: 대문자 높이 12 (y: 0..12), 소문자 x-height 9 (y: 3..12), 디센더 y: 12..15, 획 두께 2.
 */
type RectDef = readonly [number, number, number, number];
interface GlyphDef {
  w: number;
  rects: readonly RectDef[];
}

const CAP_H = 12;
const CHAR_GAP = 1.8;

const GLYPHS: Record<string, GlyphDef> = {
  // ForeScape 핵심 글자 (최적 비례)
  F: { w: 7, rects: [[0, 0, 2, 12], [0, 0, 7, 2], [0, 5, 5.5, 2]] },
  o: { w: 7, rects: [[0, 3, 7, 2], [0, 10, 7, 2], [0, 3, 2, 9], [5, 3, 2, 9]] },
  r: { w: 5.5, rects: [[0, 3, 2, 9], [0, 3, 5.5, 2]] },
  e: { w: 7, rects: [[0, 3, 7, 1.8], [0, 3, 2, 9], [5, 3, 2, 5.4], [0, 6.6, 7, 1.8], [0, 10.2, 7, 1.8]] },
  S: { w: 7, rects: [[0, 0, 7, 2], [0, 0, 2, 7], [0, 5, 7, 2], [5, 5, 2, 7], [0, 10, 7, 2]] },
  c: { w: 6.5, rects: [[0, 3, 6.5, 2], [0, 3, 2, 9], [0, 10, 6.5, 2]] },
  a: { w: 7, rects: [[0, 3, 7, 1.8], [5, 3, 2, 9], [0, 6.6, 7, 1.8], [0, 6.6, 2, 5.4], [0, 10.2, 7, 1.8]] },
  p: { w: 7, rects: [[0, 3, 2, 12], [0, 3, 7, 2], [5, 3, 2, 9], [0, 10, 7, 2]] },

  // 일반 영문 대문자 확장
  A: { w: 7, rects: [[0, 0, 7, 2], [0, 0, 2, 12], [5, 0, 2, 12], [0, 5, 7, 2]] },
  B: { w: 7, rects: [[0, 0, 2, 12], [0, 0, 6, 2], [0, 5, 7, 2], [0, 10, 7, 2], [4.5, 0, 2, 6], [5, 5, 2, 7]] },
  C: { w: 7, rects: [[0, 0, 7, 2], [0, 0, 2, 12], [0, 10, 7, 2]] },
  D: { w: 7, rects: [[0, 0, 2, 12], [0, 0, 6, 2], [0, 10, 6, 2], [5, 1.5, 2, 9]] },
  E: { w: 7, rects: [[0, 0, 2, 12], [0, 0, 7, 2], [0, 5, 5.5, 2], [0, 10, 7, 2]] },
  G: { w: 7, rects: [[0, 0, 7, 2], [0, 0, 2, 12], [0, 10, 7, 2], [5, 5, 2, 7], [3.5, 5, 3.5, 2]] },
  H: { w: 7, rects: [[0, 0, 2, 12], [5, 0, 2, 12], [0, 5, 7, 2]] },
  I: { w: 5, rects: [[0, 0, 5, 2], [1.5, 0, 2, 12], [0, 10, 5, 2]] },
  J: { w: 6.5, rects: [[4.5, 0, 2, 12], [0, 10, 6.5, 2], [0, 7, 2, 5]] },
  K: { w: 7, rects: [[0, 0, 2, 12], [2, 5, 3, 2], [5, 0, 2, 6], [5, 6, 2, 6]] },
  L: { w: 6.5, rects: [[0, 0, 2, 12], [0, 10, 6.5, 2]] },
  M: { w: 8, rects: [[0, 0, 2, 12], [6, 0, 2, 12], [0, 0, 8, 2], [3, 0, 2, 6]] },
  N: { w: 7, rects: [[0, 0, 2, 12], [5, 0, 2, 12], [0, 0, 7, 2]] },
  O: { w: 7, rects: [[0, 0, 7, 2], [0, 10, 7, 2], [0, 0, 2, 12], [5, 0, 2, 12]] },
  P: { w: 7, rects: [[0, 0, 2, 12], [0, 0, 7, 2], [5, 0, 2, 7], [0, 5, 7, 2]] },
  Q: { w: 7, rects: [[0, 0, 7, 2], [0, 9, 7, 2], [0, 0, 2, 11], [5, 0, 2, 12], [3, 10, 4, 2]] },
  R: { w: 7, rects: [[0, 0, 2, 12], [0, 0, 7, 2], [5, 0, 2, 6], [0, 5, 6, 2], [4.5, 6, 2.5, 6]] },
  T: { w: 7, rects: [[0, 0, 7, 2], [2.5, 0, 2, 12]] },
  U: { w: 7, rects: [[0, 0, 2, 12], [5, 0, 2, 12], [0, 10, 7, 2]] },
  V: { w: 7, rects: [[0, 0, 2, 10], [5, 0, 2, 10], [1.5, 10, 4, 2]] },
  W: { w: 8, rects: [[0, 0, 2, 12], [6, 0, 2, 12], [0, 10, 8, 2], [3, 6, 2, 6]] },
  X: { w: 7, rects: [[0, 0, 2, 5], [5, 0, 2, 5], [1.5, 5, 4, 2], [0, 7, 2, 5], [5, 7, 2, 5]] },
  Y: { w: 7, rects: [[0, 0, 2, 6], [5, 0, 2, 6], [0, 5, 7, 2], [2.5, 5, 2, 7]] },
  Z: { w: 7, rects: [[0, 0, 7, 2], [5, 0, 2, 6], [0, 5, 7, 2], [0, 5, 2, 7], [0, 10, 7, 2]] },
  ' ': { w: 4, rects: [] },
};

interface PlacedChar {
  minX: number;
  maxX: number;
  rects: Array<[number, number, number, number]>; // [x0, y0, x1, y1] in dp
}

function resolveGlyph(ch: string): GlyphDef {
  return GLYPHS[ch] ?? GLYPHS[ch.toUpperCase()] ?? GLYPHS[' '];
}

function buildJitterTitleGeometry(
  text: string,
  maxWidth: number,
  fontSize: number,
  cell: number,
) {
  const chars = Array.from(text);
  let totalUnits = 0;
  let maxYUnits = CAP_H;
  for (let i = 0; i < chars.length; i++) {
    const g = resolveGlyph(chars[i]);
    totalUnits += g.w + (i > 0 ? CHAR_GAP : 0);
    for (const r of g.rects) {
      if (r[1] + r[3] > maxYUnits) maxYUnits = r[1] + r[3];
    }
  }
  totalUnits = Math.max(1, totalUnits);

  // 외곽 지터 글로우가 잘리지 않도록 좌우·상하 여유 패딩 확보
  const baseGlow = Math.max(10, fontSize * 0.28);
  const availW = Math.max(40, maxWidth - baseGlow * 2);
  const unitPx = Math.min(fontSize / CAP_H, availW / totalUnits);
  const capPx = unitPx * CAP_H;
  const glowR = Math.max(9, capPx * 0.30);
  const padX = Math.ceil(glowR + cell);
  const padTop = Math.ceil(glowR + cell);
  const padBot = Math.ceil(glowR + cell);

  const textW = totalUnits * unitPx;
  const textH = maxYUnits * unitPx;
  const width = Math.ceil(textW + padX * 2);
  const height = Math.ceil(textH + padTop + padBot);

  const placed: PlacedChar[] = [];
  let cursor = padX;
  for (let i = 0; i < chars.length; i++) {
    const g = resolveGlyph(chars[i]);
    const rects: Array<[number, number, number, number]> = g.rects.map(([rx, ry, rw, rh]) => [
      cursor + rx * unitPx,
      padTop + ry * unitPx,
      cursor + (rx + rw) * unitPx,
      padTop + (ry + rh) * unitPx,
    ]);
    placed.push({ minX: cursor, maxX: cursor + g.w * unitPx, rects });
    cursor += (g.w + CHAR_GAP) * unitPx;
  }

  const fillBuckets = FILL_PALETTE.map(() => '');
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const capTopY = padTop;
  const capBotY = padTop + textH;
  const spanY = Math.max(1, capBotY - capTopY);
  const maxFillIdx = FILL_PALETTE.length - 1;
  // 셀 사이 미세한 틈을 없애는 0.15dp 겹침
  const s = (cell + 0.15).toFixed(2);

  for (let gy = 0; gy < rows; gy++) {
    const y0 = gy * cell;
    const cy = y0 + cell * 0.5;
    const t = Math.min(1, Math.max(0, (cy - capTopY) / spanY));

    for (let gx = 0; gx < cols; gx++) {
      const x0 = gx * cell;
      const cx = x0 + cell * 0.5;

      let inside = false;
      for (let i = 0; i < placed.length; i++) {
        const ch = placed[i];
        if (cx < ch.minX || cx > ch.maxX) continue;
        const rects = ch.rects;
        for (let j = 0; j < rects.length; j++) {
          const r = rects[j];
          if (cx >= r[0] && cx <= r[2] && cy >= r[1] && cy <= r[3]) {
            inside = true;
            break;
          }
        }
        if (inside) break;
      }

      if (!inside) continue;

      const dither = bayer4(gx, gy) * 0.65 + hash2(gx, gy) * 0.35;
      const cmd = `M${x0.toFixed(2)} ${y0.toFixed(2)}h${s}v${s}h-${s}z`;
      // 글자 내부: 5단계 고대비 상→하 지터 그라데이션
      const idx = Math.min(maxFillIdx, Math.max(0, Math.round(t * maxFillIdx + (dither - 0.5) * 1.15)));
      fillBuckets[idx] += cmd;
    }
  }

  // 글자 막대를 바깥으로 확장한 단일 Path 레이어 (막대 교차부가 중복 진해지지 않도록 한 Path로 병합)
  const outlinePaths = OUTLINE_LAYERS.map(layer => {
    const e = layer.expand;
    let d = '';
    for (let i = 0; i < placed.length; i++) {
      const rects = placed[i].rects;
      for (let j = 0; j < rects.length; j++) {
        const r = rects[j];
        const rx = r[0] - e;
        const ry = r[1] - e;
        const rw = (r[2] - r[0]) + e * 2;
        const rh = (r[3] - r[1]) + e * 2;
        d += `M${rx.toFixed(2)} ${ry.toFixed(2)}h${rw.toFixed(2)}v${rh.toFixed(2)}h-${rw.toFixed(2)}z`;
      }
    }
    return { color: layer.color, opacity: layer.opacity, d };
  }).filter(p => p.d.length > 0);

  const fillPaths = FILL_PALETTE.map((color, i) => ({
    color,
    d: fillBuckets[i],
  })).filter(p => p.d.length > 0);

  return { width, height, outlinePaths, fillPaths };
}

export const JitterTitle: React.FC<JitterTitleProps> = React.memo(({
  text,
  maxWidth,
  fontSize = 46,
  cellSize = 2.5,
}) => {
  const layout = useMemo(
    () => buildJitterTitleGeometry(text, maxWidth, fontSize, cellSize),
    [text, maxWidth, fontSize, cellSize],
  );

  return (
    <Svg
      width={layout.width}
      height={layout.height}
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      accessibilityLabel={text}
    >
      {/* 뒤 배경색을 자연스럽게 진하게 누르는 4단계 반투명 외곽 틴트 */}
      {layout.outlinePaths.map((p, idx) => (
        <Path key={`o-${idx}`} d={p.d} fill={p.color} fillOpacity={p.opacity} fillRule="nonzero" />
      ))}

      {/* 글자 내부 5단계 고대비 지터 그라데이션 */}
      {layout.fillPaths.map(p => (
        <Path key={p.color} d={p.d} fill={p.color} />
      ))}
    </Svg>
  );
});

JitterTitle.displayName = 'JitterTitle';
