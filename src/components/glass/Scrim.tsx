/**
 * Scrim.tsx — 위 · 아래 어두운 막(밝은 하늘에서도 글자가 읽히게). 정지점은 `theme/glassTokens.ts` 의 SCRIM_TOP · SCRIM_BOTTOM.
 * 손가락을 받지 않습니다.
 */
import React, { useId } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { SCRIM_TOP, type ScrimStops } from '../../theme/glassTokens';
import { useGlassInk } from './useGlassTone';

interface Props {
  edge: 'top' | 'bottom';
  /** 막의 높이(px). 위쪽은 기본 150(SCRIM_TOP.heightPx). 아래쪽은 아래 묶음 높이에 맞춰 넘깁니다. */
  height?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const TOP_SMOOTH: ScrimStops = [
  [0, 1],
  [0.14, 0.78],
  [0.34, 0.48],
  [0.56, 0.24],
  [0.76, 0.08],
  [0.9, 0.02],
  [1, 0],
];

const BOTTOM_SMOOTH: ScrimStops = [
  [0, 0],
  [0.12, 0.14],
  [0.28, 0.48],
  [0.45, 0.82],
  [0.62, 0.97],
  [0.75, 1],
  [1, 1],
];

export const Scrim: React.FC<Props> = ({ edge, height, style, testID }) => {
  const ink = useGlassInk();
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const stops: ScrimStops = edge === 'top' ? TOP_SMOOTH : BOTTOM_SMOOTH;
  const h = height ?? (edge === 'top' ? SCRIM_TOP.heightPx : 380);
  const id = `scrim-${edge}-${uid}-${Math.round(ink.t * 25)}`;
  return (
    <View testID={testID} pointerEvents="none" style={[styles.base, edge === 'top' ? { top: 0 } : { bottom: 0 }, { height: h }, style]}>
      <Svg width="100%" height="100%" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            {stops.map(([p, a], i) => <Stop key={i} offset={p} stopColor={`rgb(${Math.round(ink.scrimRGB[0])},${Math.round(ink.scrimRGB[1])},${Math.round(ink.scrimRGB[2])})`} stopOpacity={a * ink.scrimK} />)}
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
};

const styles = StyleSheet.create({ base: { position: 'absolute', left: 0, right: 0 } });
