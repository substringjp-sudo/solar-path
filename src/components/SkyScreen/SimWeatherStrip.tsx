/**
 * SimWeatherStrip.tsx — 시뮬레이션 아래 막대(날짜·시간 탭 옆)의 도트 기상 지표.
 * - 구름: 저층 · 중층 · 고층 3도트 (왼쪽→오른쪽 = 저·중·고, 채움 농도로 운량 표현)
 * - 미세(PM10) · 초미(PM2.5): 각각 3도트 (환경부 4단계 등급을 채움 칸 수 + 등급색으로 표현)
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { L3 } from '../../utils/ui/i18n';
import { useGlassInk } from '../glass/useGlassTone';
import { dustGradeOf, type DustGrade, type WeatherObs } from '../../utils/weather/weatherSummary';

type Lang = 'ko' | 'en' | 'ja';

const DUST_STYLE: Record<DustGrade, { count: 1 | 2 | 3; dark: string; light: string }> = {
  good: { count: 1, dark: '#7DD3FC', light: '#0369A1' },
  normal: { count: 2, dark: '#86EFAC', light: '#15803D' },
  bad: { count: 3, dark: '#FDBA74', light: '#C2410C' },
  veryBad: { count: 3, dark: '#FCA5A5', light: '#DC2626' },
};

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function cloudDotOpacity(pct: number | undefined): number {
  if (!fin(pct) || pct < 15) return 0;
  if (pct < 50) return 0.45;
  if (pct < 80) return 0.78;
  return 1;
}

const DotBar3: React.FC<{
  fills: [number, number, number];
  fillColor: string;
  emptyBorderColor: string;
}> = ({ fills, fillColor, emptyBorderColor }) => (
  <View style={styles.dots}>
    {fills.map((alpha, i) => (
      <View
        key={i}
        style={[
          styles.dot,
          alpha > 0
            ? { backgroundColor: fillColor, borderColor: fillColor, opacity: alpha }
            : { backgroundColor: 'transparent', borderColor: emptyBorderColor, opacity: 0.32 },
        ]}
      />
    ))}
  </View>
);

export const SimWeatherStrip: React.FC<{ language: Lang; obs: WeatherObs | null | undefined }> = ({ language, obs }) => {
  const ink = useGlassInk();
  const TEXT = ink.text;
  const isLight = ink.scheme === 'light';

  const hasLayers = fin(obs?.low) || fin(obs?.mid) || fin(obs?.high);
  const hasCloud = hasLayers || fin(obs?.total);
  const cloudFills: [number, number, number] = hasLayers
    ? [cloudDotOpacity(obs?.low), cloudDotOpacity(obs?.mid), cloudDotOpacity(obs?.high)]
    : [cloudDotOpacity(obs?.total), cloudDotOpacity(obs?.total), cloudDotOpacity(obs?.total)];

  const g10 = dustGradeOf(obs?.pm10, [30, 80, 150]);
  const g25 = dustGradeOf(obs?.pm25, [15, 35, 75]);

  if (!hasCloud && !g10 && !g25) return null;

  const dustFills = (grade: DustGrade): [number, number, number] => {
    const n = DUST_STYLE[grade].count;
    return [n >= 1 ? 1 : 0, n >= 2 ? 1 : 0, n >= 3 ? 1 : 0];
  };
  const dustColor = (grade: DustGrade) => (isLight ? DUST_STYLE[grade].light : DUST_STYLE[grade].dark);

  return (
    <View testID="sim-weather-strip" style={styles.box}>
      {hasCloud ? (
        <View style={styles.row}>
          <Text numberOfLines={1} style={[styles.label, { color: TEXT }]}>
            {L3(language, '구름', 'CLD', '雲')}
          </Text>
          <DotBar3 fills={cloudFills} fillColor={TEXT} emptyBorderColor={TEXT} />
        </View>
      ) : null}
      {g10 ? (
        <View style={styles.row}>
          <Text numberOfLines={1} style={[styles.label, { color: TEXT }]}>
            {L3(language, '미세', 'P10', 'P10')}
          </Text>
          <DotBar3 fills={dustFills(g10)} fillColor={dustColor(g10)} emptyBorderColor={TEXT} />
        </View>
      ) : null}
      {g25 ? (
        <View style={styles.row}>
          <Text numberOfLines={1} style={[styles.label, { color: TEXT }]}>
            {L3(language, '초미', 'P2.5', 'P2.5')}
          </Text>
          <DotBar3 fills={dustFills(g25)} fillColor={dustColor(g25)} emptyBorderColor={TEXT} />
        </View>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  box: { alignItems: 'flex-end', justifyContent: 'center', gap: 3 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  label: { fontSize: 9, lineHeight: 11, fontWeight: '700', opacity: 0.85, includeFontPadding: false },
  dots: { flexDirection: 'row', alignItems: 'center', gap: 2.5 },
  dot: { width: 5, height: 5, borderWidth: 1, borderRadius: 0 },
});
