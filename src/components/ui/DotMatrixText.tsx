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

/**
 * 점 목록 → 알갱이(스티플) 모양 글자. 글자 모양을 칸 해상도 "밀도 지도"로 만들어 살짝 번지게(3×3 가우시안) 한 뒤,
 * 배경 셰이더와 같은 방식(Bayer 임계 + 해시, 칸마다 위치 지터)으로 알갱이를 찍습니다 → 획 속은 알갱이가 빽빽해 꽉 차고,
 * 가장자리는 듬성해지며 알갱이가 뭉쳐 글자를 이루고, 바깥에는 몇 알이 떠돕니다. 불투명도 3겹(1 · .88 · .7) + 그림자 한 겹.
 */
function buildGrain(dots: Array<[number, number]>, dotSize: number, grain: number) {
  const sub = Math.max(1, Math.round(dotSize / grain)), cd = dotSize / sub;
  const R = 2;   // 번짐 반경(칸)
  const occ = new Map<number, number>();
  const key = (gx: number, gy: number) => gx * 4096 + gy;
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
  for (const [x, y] of dots) {
    const bx = Math.round(x / dotSize) * sub, by = Math.round(y / dotSize) * sub;
    for (let i = 0; i < sub; i++) for (let j = 0; j < sub; j++) occ.set(key(bx + i, by + j), 1);
    x0 = Math.min(x0, bx); x1 = Math.max(x1, bx + sub); y0 = Math.min(y0, by); y1 = Math.max(y1, by + sub);
  }
  const K = [1, 2, 1];
  const blur = (src: Map<number, number>, lx: number, hx: number, ly: number, hy: number) => {
    const out = new Map<number, number>();
    for (let gx = lx; gx <= hx; gx++) for (let gy = ly; gy <= hy; gy++) {
      let v = 0;
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) v += (src.get(key(gx + i, gy + j)) ?? 0) * K[i + 1] * K[j + 1];
      if (v > 0) out.set(key(gx, gy), v / 16);
    }
    return out;
  };
  const dens = sub >= 2 ? blur(sub >= 3 ? blur(occ, x0 - R, x1 + R, y0 - R, y1 + R) : occ, x0 - R, x1 + R, y0 - R, y1 + R) : occ;
  const lay: [string, string, string] = ['', '', ''];
  let shadow = '';
  const jit = sub >= 2 ? 0.4 : 0.1;
  const sm = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
  dens.forEach((d, k) => {
    const gx = Math.floor(k / 4096), gy = k - gx * 4096;
    const t = bayer(gx, gy) * 0.65 + hash2(gx, gy, 5) * 0.35;   // 배경 셰이더와 같은 임계(Bayer 65% + 해시 35%)
    const dd = sub >= 2 ? sm(0.1, 0.78, d) : d;
    if (dd <= t) return;
    const h = hash2(gx, gy, 3);
    const layer = dd >= 0.97 ? (h < 0.86 ? 0 : 1) : (h < 0.45 ? 1 : 2);
    const x = gx * cd + (hash2(gx, gy, 1) - 0.5) * cd * jit, y = gy * cd + (hash2(gx, gy, 2) - 0.5) * cd * jit;
    lay[layer] += `M${x.toFixed(2)} ${y.toFixed(2)}h${cd.toFixed(2)}v${cd.toFixed(2)}h${(-cd).toFixed(2)}z`;
    if (layer < 2) shadow += `M${(x + cd).toFixed(2)} ${(y + cd).toFixed(2)}h${cd.toFixed(2)}v${cd.toFixed(2)}h${(-cd).toFixed(2)}z`;
  });
  return { lay, shadow, margin: cd * (R + 0.5) };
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
    const m = gr.margin, w = width + 2 * m + m / 2, h = height + 2 * m + m / 2;   // 알갱이 번짐 · 지터 · 그림자 여유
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
