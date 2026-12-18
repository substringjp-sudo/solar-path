/**
 * DotMatrixText.tsx — ForeScape의 도트 룩(pixelIcons · ShutterDitherDome)과 맞춘 5×7/5×9 점행렬(SVG) 텍스트.
 *
 * 외부 폰트 파일 비동기 로드 없이 첫 프레임부터 즉시 렌더링되며 iOS · Android · Web 모두 동일하게 그려집니다.
 * 모든 점을 단일 SVG Path로 묶어 렌더 비용을 최소화합니다.
 */
import React, { useMemo } from 'react';
import Svg, { Path } from 'react-native-svg';

/** 5열 기준 비트맵. 대문자·숫자는 7행(0..6), 소문자 하강부(g·j·p·q·y)는 9행(0..8)까지 사용. */
const GLYPHS: Record<string, readonly string[]> = {
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.####', '#....', '#....', '#....', '#....', '#....', '.####'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.####', '#....', '#....', '#.###', '#...#', '#...#', '.####'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  I: ['###', '.#.', '.#.', '.#.', '.#.', '.#.', '###'],
  J: ['..###', '...#.', '...#.', '...#.', '#..#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#...#', '#...#', '#...#', '#...#'],
  N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#...#', '#...#', '#.#.#', '##.##', '#...#'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],

  a: ['.....', '.....', '.###.', '....#', '.####', '#...#', '.####'],
  b: ['#....', '#....', '####.', '#...#', '#...#', '#...#', '####.'],
  c: ['.....', '.....', '.####', '#....', '#....', '#....', '.####'],
  d: ['....#', '....#', '.####', '#...#', '#...#', '#...#', '.####'],
  e: ['.....', '.....', '.###.', '#...#', '#####', '#....', '.####'],
  f: ['..##.', '.#..#', '.#...', '####.', '.#...', '.#...', '.#...'],
  g: ['.....', '.....', '.####', '#...#', '#...#', '.####', '....#', '#...#', '.###.'],
  h: ['#....', '#....', '####.', '#...#', '#...#', '#...#', '#...#'],
  i: ['.#.', '...', '##.', '.#.', '.#.', '.#.', '###'],
  j: ['..#.', '....', '.##.', '..#.', '..#.', '..#.', '..#.', '#.#.', '.#..'],
  k: ['#....', '#....', '#..#.', '#.#..', '##...', '#.#..', '#..#.'],
  l: ['##.', '.#.', '.#.', '.#.', '.#.', '.#.', '###'],
  m: ['.....', '.....', '##.#.', '#.#.#', '#.#.#', '#...#', '#...#'],
  n: ['.....', '.....', '####.', '#...#', '#...#', '#...#', '#...#'],
  o: ['.....', '.....', '.###.', '#...#', '#...#', '#...#', '.###.'],
  p: ['.....', '.....', '####.', '#...#', '#...#', '#...#', '####.', '#....', '#....'],
  q: ['.....', '.....', '.####', '#...#', '#...#', '#...#', '.####', '....#', '....#'],
  r: ['.....', '.....', '#.###', '##...', '#....', '#....', '#....'],
  s: ['.....', '.....', '.####', '#....', '.###.', '....#', '####.'],
  t: ['.#...', '.#...', '####.', '.#...', '.#...', '.#..#', '..##.'],
  u: ['.....', '.....', '#...#', '#...#', '#...#', '#...#', '.####'],
  v: ['.....', '.....', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  w: ['.....', '.....', '#...#', '#...#', '#.#.#', '#.#.#', '.#.#.'],
  x: ['.....', '.....', '#...#', '.#.#.', '..#..', '.#.#.', '#...#'],
  y: ['.....', '.....', '#...#', '#...#', '#...#', '.####', '....#', '#...#', '.###.'],
  z: ['.....', '.....', '#####', '...#.', '..#..', '.#...', '#####'],

  '0': ['.###.', '#..##', '#.#.#', '#.#.#', '##..#', '#...#', '.###.'],
  '1': ['.#.', '##.', '.#.', '.#.', '.#.', '.#.', '###'],
  '2': ['.###.', '#...#', '....#', '..##.', '.#...', '#....', '#####'],
  '3': ['####.', '....#', '....#', '.###.', '....#', '....#', '####.'],
  '4': ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  '5': ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  '6': ['.###.', '#....', '#....', '####.', '#...#', '#...#', '.###.'],
  '7': ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  '8': ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  '9': ['.###.', '#...#', '#...#', '.####', '....#', '....#', '.###.'],

  '&': ['.##..', '#..#.', '#.#..', '.#.#.', '#..#.', '#..#.', '.##.#'],
  '.': ['.', '.', '.', '.', '.', '.', '#'],
  ',': ['..', '..', '..', '..', '..', '.#', '#.'],
  '-': ['...', '...', '...', '###', '...', '...', '...'],
  ':': ['.', '.', '#', '.', '#', '.', '.'],
  '%': ['##..#', '##.#.', '..#..', '.#...', '#..##', '...##', '.....'],
  '/': ['....#', '...#.', '...#.', '..#..', '.#...', '.#...', '#....'],
  '(': ['..#', '.#.', '#..', '#..', '#..', '.#.', '..#'],
  ')': ['#..', '.#.', '..#', '..#', '..#', '.#.', '#..'],
  ' ': ['...', '...', '...', '...', '...', '...', '...'],
};

export interface DotMatrixTextProps {
  text: string;
  /** 점 한 변 크기(dp). */
  dotSize?: number;
  /** 같은 글자 안 점 사이 간격(dp). */
  gap?: number;
  /** 글자 사이 간격(칸 단위, 기본 1.35). */
  letterGapCols?: number;
  color: string;
  /** 은은한 도트 그림자/강조 레이어 색 (선택). */
  glowColor?: string;
  /** 주면 글자 전체 폭이 이 값(dp)을 넘지 않게 점 크기 · 간격을 같은 비율로 줄입니다(작은 화면에서 잘림 방지). */
  maxWidth?: number;
  /**
   * 주면 배경 모자이크(지터 + Bayer 디더)와 같은 결로 그립니다: 글자 점을 이 칸 크기(dp)로 쪼개 칸마다 위치를 해시로 흩뜨리고,
   * 윤곽 칸은 Bayer 임계로 일부 빼고 바깥에 흩뿌리며(들쭉날쭉한 윤곽·번짐), 칸별 투명도를 달리해 배경이 비칩니다. 해시 고정 → 깜빡임 없음.
   */
  grain?: number;
}

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const bayer = (x: number, y: number) => (BAYER4[((y & 3) << 2) | (x & 3)] + 0.5) / 16;
const hash2 = (x: number, y: number, k: number) => { const v = Math.sin(x * 127.1 + y * 311.7 + k * 74.7) * 43758.5453; return v - Math.floor(v); };

/** 점 목록 → 칸 모자이크 3겹(불투명도 1 · .8 · .62) + 그림자 한 겹 SVG path. */
function buildGrain(dots: Array<[number, number]>, dotSize: number, grain: number) {
  const sub = Math.max(1, Math.round(dotSize / grain)), cd = dotSize / sub;
  const occ = new Set<number>();
  const key = (gx: number, gy: number) => gx * 2048 + gy;
  for (const [x, y] of dots) {
    const bx = Math.round(x / dotSize) * sub, by = Math.round(y / dotSize) * sub;
    for (let i = 0; i < sub; i++) for (let j = 0; j < sub; j++) occ.add(key(bx + i, by + j));
  }
  const lay: [string, string, string] = ['', '', ''];
  let shadow = '';
  // 지터는 칸을 쪼갠 큰 글자(제목)에만 약하게 — 작은 부제는 읽히도록 거의 흩뜨리지 않습니다. 그림자는 격자 그대로(흩뜨리면 구름처럼 번짐).
  const jit = sub >= 2 ? 0.38 : 0.12;
  const rect = (gx: number, gy: number, layer: number, noShadow = false) => {
    const x = gx * cd + (hash2(gx, gy, 1) - 0.5) * cd * jit, y = gy * cd + (hash2(gx, gy, 2) - 0.5) * cd * jit;
    lay[layer] += `M${x.toFixed(2)} ${y.toFixed(2)}h${cd.toFixed(2)}v${cd.toFixed(2)}h${(-cd).toFixed(2)}z`;
    if (!noShadow) shadow += `M${((gx + 1) * cd).toFixed(2)} ${((gy + 1) * cd).toFixed(2)}h${cd.toFixed(2)}v${cd.toFixed(2)}h${(-cd).toFixed(2)}z`;
  };
  const layerOf = (gx: number, gy: number) => { const h = hash2(gx, gy, 3); return h < 0.62 ? 0 : h < 0.88 ? 1 : 2; };
  const nb = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const fringe = new Set<number>();
  occ.forEach(k => {
    const gx = Math.floor(k / 2048), gy = k - gx * 2048;
    let edge = false;
    for (const [dx, dy] of nb) if (!occ.has(key(gx + dx, gy + dy))) {
      edge = true;
      if (sub >= 2 && bayer(gx + dx, gy + dy) < 0.09) fringe.add(key(gx + dx, gy + dy));   // 바깥으로 흩뿌려진 번짐 칸
    }
    if (edge && sub >= 2 && bayer(gx, gy) >= 0.88) return;   // 윤곽 칸 일부 탈락 → 들쭉날쭉
    rect(gx, gy, layerOf(gx, gy));
  });
  fringe.forEach(k => { const gx = Math.floor(k / 2048), gy = k - gx * 2048; rect(gx, gy, 2, true); });
  return { lay, shadow, margin: cd };
}

export const DotMatrixText: React.FC<DotMatrixTextProps> = React.memo(({
  text,
  dotSize = 4,
  gap = 1,
  letterGapCols = 1.35,
  color,
  glowColor,
  maxWidth,
  grain,
}) => {
  const { width, height, pathD, glowOffset, gr } = useMemo(() => {
    // 첫 걸음: 글자 폭(칸 수)을 세어 maxWidth 에 맞는 배율을 구합니다.
    const chars = Array.from(text);
    let colsTotal = 0;
    chars.forEach((ch, i) => { colsTotal += (GLYPHS[ch] ?? GLYPHS[ch.toUpperCase()] ?? GLYPHS[' '])[0]?.length ?? 3; if (i < chars.length - 1) colsTotal += letterGapCols; });
    const natW = colsTotal * (dotSize + gap) - gap;
    const k = maxWidth && natW > maxWidth ? maxWidth / natW : 1;
    dotSize *= k; gap *= k;
    const pitch = dotSize + gap;
    let cursorX = 0;
    let maxRows = 7;
    let d = '';
    const dots: Array<[number, number]> = [];

    for (let idx = 0; idx < chars.length; idx++) {
      const ch = chars[idx];
      const glyph = GLYPHS[ch] ?? GLYPHS[ch.toUpperCase()] ?? GLYPHS[' '];
      const cols = glyph[0]?.length ?? 3;
      if (glyph.length > maxRows) maxRows = glyph.length;

      for (let r = 0; r < glyph.length; r++) {
        const row = glyph[r];
        for (let c = 0; c < row.length; c++) {
          if (row[c] === '#') {
            const x = cursorX + c * pitch;
            const y = r * pitch;
            dots.push([x, y]);
            d += `M${x.toFixed(2)} ${y.toFixed(2)}h${dotSize.toFixed(2)}v${dotSize.toFixed(2)}h${(-dotSize).toFixed(2)}z`;
          }
        }
      }
      cursorX += cols * pitch;
      if (idx < chars.length - 1) {
        cursorX += letterGapCols * pitch;
      }
    }

    const totalW = Math.max(1, cursorX - gap);
    const totalH = Math.max(1, maxRows * pitch - gap);
    return {
      width: totalW,
      height: totalH,
      pathD: d,
      glowOffset: Math.max(1, Math.round(pitch * 0.5)),   // 딱딱한 픽셀 그림자(반 칸 비껴 찍기)
      gr: grain && grain > 0 ? buildGrain(dots, dotSize, grain) : null,
    };
  }, [text, dotSize, gap, letterGapCols, maxWidth, grain]);

  if (gr) {
    const m = gr.margin, w = width + 3 * m, h = height + 3 * m;   // 칸 지터 · 번짐 · 그림자 여유
    return (
      <Svg width={w} height={h} viewBox={`${-m} ${-m} ${w} ${h}`} accessibilityLabel={text}>
        {glowColor && gr.shadow ? <Path d={gr.shadow} fill={glowColor} /> : null}
        {gr.lay[2] ? <Path d={gr.lay[2]} fill={color} fillOpacity={0.7} /> : null}
        {gr.lay[1] ? <Path d={gr.lay[1]} fill={color} fillOpacity={0.88} /> : null}
        {gr.lay[0] ? <Path d={gr.lay[0]} fill={color} /> : null}
      </Svg>
    );
  }
  const pad = glowColor ? glowOffset : 0;

  return (
    <Svg
      width={width + pad}
      height={height + pad}
      viewBox={`0 0 ${width + pad} ${height + pad}`}
      accessibilityLabel={text}
    >
      {glowColor && pathD ? (
        <Path d={pathD} fill={glowColor} x={glowOffset} y={glowOffset} />
      ) : null}
      {pathD ? <Path d={pathD} fill={color} /> : null}
    </Svg>
  );
});

DotMatrixText.displayName = 'DotMatrixText';
