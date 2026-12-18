/**
 * JitterTitle.tsx — 오프닝 화면용 깔끔한 산세리프 앱 이름 + 내부 지터(Bayer 4×4 + 해시) 그라데이션 채우기.
 *
 * - 외곽 형태는 선명한 굵은 산세리프 + 어두운 테두리/그림자로 노을 배경과 확실히 분리합니다.
 * - 글자 안쪽만 SVG Mask 로 잘라내어 5단계 고대비 그라데이션을 Bayer 4×4 + 공간 해시 지터 셀로 칠합니다.
 */
import React, { useMemo } from 'react';
import { Platform } from 'react-native';
import Svg, { Defs, G, Mask, Path, Rect, Text as SvgText } from 'react-native-svg';

export interface JitterTitleProps {
  text: string;
  /** 최대 표시 폭(dp). 화면 폭에 맞춰 글자 크기를 자동 조정합니다. */
  maxWidth: number;
  /** 기본 글자 크기(dp). */
  fontSize?: number;
  /** 지터 셀 한 변 크기(dp). */
  cellSize?: number;
}

// 어두운 박명·주황 노을 어느 배경 위에서도 또렷하게 대비되는 5단계 상→하 그라데이션 팔레트
const PALETTE = [
  '#FFFFFF', // 최상단: 순백 하이라이트
  '#E4F2FF', // 상단: 차가운 하늘빛 아이스 화이트 (따뜻한 노을과 보색 대비)
  '#FFF2D9', // 중단: 밝은 아이보리 크림
  '#FFD996', // 하단: 햇빛 골드
  '#FFB463', // 최하단: 선명한 노을 앰버
] as const;

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

function bayer4(x: number, y: number): number {
  return (BAYER4[((y & 3) << 2) | (x & 3)] + 0.5) / 16;
}

function hash2(x: number, y: number): number {
  const v = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return v - Math.floor(v);
}

function buildJitterGradientPaths(
  width: number,
  topY: number,
  bottomY: number,
  cell: number,
): Array<{ color: string; d: string }> {
  const buckets = PALETTE.map(() => '');
  const cols = Math.ceil(width / cell);
  const startRow = Math.max(0, Math.floor(topY / cell));
  const endRow = Math.ceil(bottomY / cell);
  const span = Math.max(1, bottomY - topY);
  const maxIdx = PALETTE.length - 1;
  // 셀 사이 미세한 안티앨리어싱 틈이 생기지 않도록 0.15dp 겹침
  const s = (cell + 0.15).toFixed(2);

  for (let gy = startRow; gy <= endRow; gy++) {
    const y = gy * cell;
    const t = Math.min(1, Math.max(0, (y + cell * 0.5 - topY) / span));
    for (let gx = 0; gx < cols; gx++) {
      // 배경 Skia 셰이더와 동일한 결의 Bayer 4×4 + 공간 해시 지터 임계값
      const jitter = (bayer4(gx, gy) * 0.65 + hash2(gx, gy) * 0.35) - 0.5;
      const idx = Math.min(maxIdx, Math.max(0, Math.round(t * maxIdx + jitter * 1.15)));
      buckets[idx] += `M${(gx * cell).toFixed(2)} ${y.toFixed(2)}h${s}v${s}h-${s}z`;
    }
  }

  return PALETTE.map((color, i) => ({ color, d: buckets[i] })).filter(p => p.d.length > 0);
}

export const JitterTitle: React.FC<JitterTitleProps> = React.memo(({
  text,
  maxWidth,
  fontSize = 46,
  cellSize = 2.5,
}) => {
  const layout = useMemo(() => {
    const estRatio = 0.64; // 굵은 산세리프 평균 자폭 비율
    const fittedSize = Math.min(fontSize, Math.floor(maxWidth / Math.max(1, text.length * estRatio)));
    const width = Math.ceil(Math.min(maxWidth, fittedSize * text.length * 0.72 + 24));
    const height = Math.ceil(fittedSize * 1.38);
    const baselineY = Math.round(fittedSize * 1.02);
    const capTopY = Math.max(0, baselineY - fittedSize * 0.76);
    const capBotY = Math.min(height, baselineY + fittedSize * 0.18);
    const paths = buildJitterGradientPaths(width, capTopY, capBotY, cellSize);
    return { fittedSize, width, height, baselineY, paths };
  }, [text, maxWidth, fontSize, cellSize]);

  const fontFamily = Platform.OS === 'ios' ? 'System' : 'sans-serif';
  const letterSpacing = Math.max(0.8, layout.fittedSize * 0.03);
  const cx = layout.width / 2;

  return (
    <Svg
      width={layout.width}
      height={layout.height}
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      accessibilityLabel={text}
    >
      <Defs>
        <Mask
          id="foreScapeTitleMask"
          x="0"
          y="0"
          width={layout.width}
          height={layout.height}
          maskUnits="userSpaceOnUse"
        >
          <Rect x="0" y="0" width={layout.width} height={layout.height} fill="#000000" />
          <SvgText
            x={cx}
            y={layout.baselineY}
            textAnchor="middle"
            fontSize={layout.fittedSize}
            fontWeight="800"
            letterSpacing={letterSpacing}
            fontFamily={fontFamily}
            fill="#FFFFFF"
          >
            {text}
          </SvgText>
        </Mask>
      </Defs>

      {/* 배경 노을·구름과 확실히 분리되는 깔끔한 그림자 + 외곽선 */}
      <SvgText
        x={cx}
        y={layout.baselineY + 2.5}
        textAnchor="middle"
        fontSize={layout.fittedSize}
        fontWeight="800"
        letterSpacing={letterSpacing}
        fontFamily={fontFamily}
        fill="rgba(12, 9, 24, 0.56)"
      >
        {text}
      </SvgText>
      <SvgText
        x={cx}
        y={layout.baselineY}
        textAnchor="middle"
        fontSize={layout.fittedSize}
        fontWeight="800"
        letterSpacing={letterSpacing}
        fontFamily={fontFamily}
        fill="none"
        stroke="rgba(16, 12, 30, 0.86)"
        strokeWidth={3.6}
        strokeLinejoin="round"
      >
        {text}
      </SvgText>

      {/* 글자 안쪽을 5단계 지터 그라데이션으로 채우기 */}
      <G mask="url(#foreScapeTitleMask)">
        {layout.paths.map(p => (
          <Path key={p.color} d={p.d} fill={p.color} />
        ))}
      </G>
    </Svg>
  );
});

JitterTitle.displayName = 'JitterTitle';
