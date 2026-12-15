/**
 * ChamferBorder.tsx — 안쪽은 90° 직각 사각형이고 바깥 4개 모서리의 끝 2px만 비우는 픽셀 계기판 테두리 오버레이와
 * 2px 픽셀 격자 기반 닫기(X) 아이콘.
 *
 * 순수 React Native View 절대배치로 그려 onLayout/SVG 재측정 없이 폭 애니메이션 중에도 깜빡임이 없습니다.
 */
import React from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Rect } from 'react-native-svg';

export type ChamferBevel = 'raised' | 'inset' | 'flat';

export interface ChamferBorderProps {
  /** (호환용 유지 — 실제 모서리 비움 크기는 외곽선 두께 2px에 맞춰 자동 결정됩니다) */
  cut?: number;
  /** 외곽선 두께(px). 기본 2. 0이면 외곽선 없이 채우기만 그립니다. */
  strokeWidth?: number;
  /** 외곽선 기준 색 */
  color: string;
  /** 입체 베벨 방향: 'raised'(위·왼쪽 밝음, 기본) | 'inset'(위·왼쪽 어두움) | 'flat'(단색) */
  bevel?: ChamferBevel;
  /** 모서리 2px가 빠진 직교 다각형 내부 채우기 색(선택). 컨테이너 backgroundColor를 transparent로 두고 넘기면 모서리 밖으로 배경이 삐져나오지 않습니다. */
  fill?: string;
  /** 상단 모서리만 비울지 여부 (하단 시트·도크용). 기본 false (4면 모두 비움). */
  topOnly?: boolean;
  /** (미사용, 호환용 유지) */
  cornerMaskColor?: string;
}

function parseRgba(c: string): [number, number, number, number] | null {
  const s = c.trim();
  if (s.startsWith('#')) {
    const h = s.slice(1);
    if (h.length === 3) {
      return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16), 1];
    }
    if (h.length === 6 || h.length === 8) {
      const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), a];
    }
    return null;
  }
  const m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] != null ? Number(m[4]) : 1];
}

function deriveBevelColors(color: string, bevel: ChamferBevel): { tl: string; br: string } {
  if (bevel === 'flat') return { tl: color, br: color };
  const parsed = parseRgba(color);
  if (!parsed) return { tl: color, br: color };
  const [r, g, b, a] = parsed;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

  let hi: string;
  let lo: string;
  if (lum < 0.35) {
    // 밝은 활성 버튼에 어두운 외곽선이 넘어온 경우: 위·왼쪽 밝은 하이라이트, 아래·오른쪽 깊은 그림자
    hi = 'rgba(255,255,255,0.56)';
    lo = color;
  } else if (a >= 0.5) {
    // 어두운 활성 버튼(예: 행성)에 밝은 외곽선이 넘어온 경우: 위·왼쪽 유지, 아래·오른쪽 어두운 그림자
    hi = color;
    lo = 'rgba(4,10,20,0.54)';
  } else {
    // 다크 카드·비활성 버튼·모달의 반투명 테두리: 위·왼쪽 밝은 은회색, 아래·오른쪽 어두운 슬레이트
    const hr = Math.min(255, Math.round(r + 24));
    const hg = Math.min(255, Math.round(g + 24));
    const hb = Math.min(255, Math.round(b + 24));
    const ha = Math.min(0.54, Math.max(0.24, a * 1.48));
    const lr = Math.round(r * 0.42);
    const lg = Math.round(g * 0.45);
    const lb = Math.round(b * 0.52);
    const la = Math.min(0.38, Math.max(0.20, a * 0.95));
    hi = `rgba(${hr},${hg},${hb},${ha.toFixed(2)})`;
    lo = `rgba(${lr},${lg},${lb},${la.toFixed(2)})`;
  }

  return bevel === 'inset' ? { tl: lo, br: hi } : { tl: hi, br: lo };
}

export const ChamferBorder: React.FC<ChamferBorderProps> = React.memo(({
  strokeWidth = 2,
  color,
  bevel = 'raised',
  fill = 'none',
  topOnly = false,
}) => {
  const s = strokeWidth > 0 ? Math.max(2, Math.round(strokeWidth)) : 0;
  const n = s > 0 ? s : 2;
  const hasFill = Boolean(fill && fill !== 'none');
  const { tl, br } = s > 0 ? deriveBevelColors(color, bevel) : { tl: color, br: color };

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {hasFill ? (
        <>
          {/* 겹침 없는 3조각 직교 채우기 (반투명 fill에서도 겹침 음영 없음) */}
          <View style={[styles.abs, { top: 0, left: n, right: n, height: n, backgroundColor: fill }]} />
          <View style={[styles.abs, { top: n, bottom: topOnly ? 0 : n, left: 0, right: 0, backgroundColor: fill }]} />
          {!topOnly ? (
            <View style={[styles.abs, { bottom: 0, left: n, right: n, height: n, backgroundColor: fill }]} />
          ) : null}
        </>
      ) : null}
      {s > 0 ? (
        <>
          {/* 상단 2px (좌상단 광원 하이라이트 / 양끝 2px 비움) */}
          <View style={[styles.abs, { top: 0, left: n, right: n, height: s, backgroundColor: tl }]} />
          {/* 하단 2px (우하단 그림자 / topOnly면 양끝 포함, 아니면 양끝 2px 비움) */}
          <View style={[styles.abs, { bottom: 0, left: topOnly ? 0 : n, right: topOnly ? 0 : n, height: s, backgroundColor: br }]} />
          {/* 좌측 2px (좌상단 광원 하이라이트 / 안쪽 90° 직각) */}
          <View style={[styles.abs, { left: 0, top: n, bottom: topOnly ? 0 : n, width: s, backgroundColor: tl }]} />
          {/* 우측 2px (우하단 그림자 / 안쪽 90° 직각) */}
          <View style={[styles.abs, { right: 0, top: n, bottom: topOnly ? 0 : n, width: s, backgroundColor: br }]} />
        </>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  abs: { position: 'absolute' },
});

/** 16×16 픽셀 격자 기반 도트 X 닫기 아이콘 — Lucide <X />와 동일한 props 인터페이스. */
export const PixelCloseIcon: React.FC<{
  size?: number;
  color?: string;
  strokeWidth?: number;
}> = ({ size = 16, color = '#F1F5F9' }) => (
  <Svg width={size} height={size} viewBox="0 0 16 16">
    {/* 2×2 픽셀 블록 대각선 X */}
    <Rect x={2} y={2} width={2} height={2} fill={color} />
    <Rect x={4} y={4} width={2} height={2} fill={color} />
    <Rect x={6} y={6} width={4} height={4} fill={color} />
    <Rect x={10} y={10} width={2} height={2} fill={color} />
    <Rect x={12} y={12} width={2} height={2} fill={color} />
    <Rect x={12} y={2} width={2} height={2} fill={color} />
    <Rect x={10} y={4} width={2} height={2} fill={color} />
    <Rect x={4} y={10} width={2} height={2} fill={color} />
    <Rect x={2} y={12} width={2} height={2} fill={color} />
  </Svg>
);
