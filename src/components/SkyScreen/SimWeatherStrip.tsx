/**
 * SimWeatherStrip.tsx — 시뮬레이션 아래 막대(날짜·시간 탭 옆)의 "지금 날씨 · 미세먼지" 칸.
 * 글자만 · 수치는 미세먼지(µg/m³)만. 값이 없으면 줄을 비웁니다.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Sun, CloudSun, Cloud, CloudRain, Snowflake, CloudFog, Wind } from 'lucide-react-native';
import { L3 } from '../../utils/ui/i18n';
import { useGlassInk } from '../glass/useGlassTone';
import { weatherKind, dustGrade, type WeatherKind, type DustGrade, type WeatherObs } from '../../utils/weather/weatherSummary';

type Lang = 'ko' | 'en' | 'ja';

const KIND: Record<WeatherKind, { ko: string; en: string; ja: string; Icon: typeof Sun }> = {
  clear: { ko: '맑음', en: 'Clear', ja: '晴れ', Icon: Sun },
  partly: { ko: '구름 조금', en: 'Partly cloudy', ja: '薄曇り', Icon: CloudSun },
  cloudy: { ko: '흐림', en: 'Cloudy', ja: '曇り', Icon: Cloud },
  rain: { ko: '비', en: 'Rain', ja: '雨', Icon: CloudRain },
  snow: { ko: '눈', en: 'Snow', ja: '雪', Icon: Snowflake },
  fog: { ko: '안개', en: 'Fog', ja: '霧', Icon: CloudFog },
};
const GRADE: Record<DustGrade, { ko: string; en: string; ja: string; dark: string; light: string }> = {
  good: { ko: '좋음', en: 'Good', ja: '良い', dark: '#7DD3FC', light: '#0369A1' },
  normal: { ko: '보통', en: 'Fair', ja: '普通', dark: '#86EFAC', light: '#15803D' },
  bad: { ko: '나쁨', en: 'Poor', ja: '悪い', dark: '#FDBA74', light: '#C2410C' },
  veryBad: { ko: '매우 나쁨', en: 'Very poor', ja: '非常に悪い', dark: '#FCA5A5', light: '#DC2626' },
};

export const SimWeatherStrip: React.FC<{ language: Lang; obs: WeatherObs | null | undefined }> = ({ language, obs }) => {
  const ink = useGlassInk();
  const TEXT = ink.text;
  const kind = weatherKind(obs);
  const grade = dustGrade(obs?.pm25, obs?.pm10);
  if (!kind && !grade) return null;
  const k = kind ? KIND[kind] : null;
  const g = grade ? GRADE[grade] : null;
  const gColor = g ? (ink.scheme === 'light' ? g.light : g.dark) : undefined;
  return (
    <View testID="sim-weather-strip" style={styles.box}>
      {k ? (
        <View style={styles.cell}>
          <k.Icon size={11} color={TEXT} />
          <Text numberOfLines={1} style={[styles.main, { color: TEXT }]}>{L3(language, k.ko, k.en, k.ja)}</Text>
        </View>
      ) : null}
      {g && gColor ? (
        <View style={styles.cell}>
          <Wind size={10} color={gColor} />
          <Text numberOfLines={1} style={[styles.sub, { color: gColor }]}>
            {L3(language, g.ko, g.en, g.ja)}
          </Text>
        </View>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  box: { alignItems: 'flex-end', gap: 1 },
  cell: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  main: { fontSize: 10, fontWeight: '600' },
  sub: { fontSize: 10, fontWeight: '600' },
});
