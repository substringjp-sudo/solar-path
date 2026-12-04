/**
 * SimWeatherStrip.tsx — 시뮬레이션 아래 막대(날짜·시간 탭 옆)의 "지금 날씨 · 미세먼지" 칸.
 * 글자만 · 수치는 미세먼지(µg/m³)만. 값이 없으면 줄을 비웁니다.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Sun, CloudSun, Cloud, CloudRain, Snowflake, CloudFog, Wind } from 'lucide-react-native';
import { L3 } from '../../utils/i18n';
import { TEXT } from '../../theme/glassTokens';
import { weatherKind, dustGrade, type WeatherKind, type DustGrade, type WeatherObs } from '../../utils/weatherSummary';

type Lang = 'ko' | 'en' | 'ja';

const KIND: Record<WeatherKind, { ko: string; en: string; ja: string; Icon: typeof Sun }> = {
  clear: { ko: '맑음', en: 'Clear', ja: '晴れ', Icon: Sun },
  partly: { ko: '구름 조금', en: 'Partly cloudy', ja: '薄曇り', Icon: CloudSun },
  cloudy: { ko: '흐림', en: 'Cloudy', ja: '曇り', Icon: Cloud },
  rain: { ko: '비', en: 'Rain', ja: '雨', Icon: CloudRain },
  snow: { ko: '눈', en: 'Snow', ja: '雪', Icon: Snowflake },
  fog: { ko: '안개', en: 'Fog', ja: '霧', Icon: CloudFog },
};
const GRADE: Record<DustGrade, { ko: string; en: string; ja: string; color: string }> = {
  good: { ko: '좋음', en: 'Good', ja: '良い', color: '#7DD3FC' },
  normal: { ko: '보통', en: 'Fair', ja: '普通', color: '#86EFAC' },
  bad: { ko: '나쁨', en: 'Poor', ja: '悪い', color: '#FDBA74' },
  veryBad: { ko: '매우 나쁨', en: 'Very poor', ja: '非常に悪い', color: '#FCA5A5' },
};

export const SimWeatherStrip: React.FC<{ language: Lang; obs: WeatherObs | null | undefined }> = ({ language, obs }) => {
  const kind = weatherKind(obs);
  const grade = dustGrade(obs?.pm25, obs?.pm10);
  if (!kind && !grade) return null;
  const k = kind ? KIND[kind] : null;
  const g = grade ? GRADE[grade] : null;
  const pm = obs?.pm25 != null && Number.isFinite(obs.pm25) ? `PM2.5 ${Math.round(obs.pm25)}` : obs?.pm10 != null && Number.isFinite(obs.pm10) ? `PM10 ${Math.round(obs.pm10)}` : null;
  return (
    <View testID="sim-weather-strip" style={styles.box}>
      {k ? (
        <View style={styles.cell}>
          <k.Icon size={15} color={TEXT} />
          <Text numberOfLines={1} style={styles.main}>{L3(language, k.ko, k.en, k.ja)}</Text>
        </View>
      ) : null}
      {g ? (
        <View style={styles.cell}>
          <Wind size={13} color={g.color} />
          <Text numberOfLines={1} style={[styles.sub, { color: g.color }]}>
            {`${L3(language, '미세먼지', 'Dust', '微粒子')} ${L3(language, g.ko, g.en, g.ja)}${pm ? ` · ${pm}` : ''}`}
          </Text>
        </View>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  box: { flex: 1, minWidth: 0, justifyContent: 'center', gap: 2, paddingLeft: 10, paddingVertical: 2 },
  cell: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  main: { color: TEXT, fontSize: 13, fontWeight: '700' },
  sub: { fontSize: 11.5, fontWeight: '600', flexShrink: 1 },
});
