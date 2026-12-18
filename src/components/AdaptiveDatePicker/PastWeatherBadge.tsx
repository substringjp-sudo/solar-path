import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { DotSpinner } from '../ui';
import {
  Cloud,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSun,
  Snowflake,
  Sun,
} from '../ui/icons';
import { radius, type } from '../../theme/tokens';
import { useThemeColors } from '../../theme/useTheme';
import { useCelestialStore } from '../../store/useCelestialStore';
import {
  fetchPastDayWeatherSummary,
  getCachedPastDayWeatherSummary,
  pastWeatherLabel,
  type PastDayWeatherSummary,
  type PastWeatherKind,
} from '../../utils/weather/pastDayWeather';

export const PAST_WEATHER_ICONS: Record<PastWeatherKind, { Icon: typeof Sun; color: string }> = {
  clear: { Icon: Sun, color: '#F59E0B' },
  partly_cloudy: { Icon: CloudSun, color: '#FBBF24' },
  cloudy: { Icon: Cloud, color: '#94A3B8' },
  fog: { Icon: CloudFog, color: '#94A3B8' },
  rain: { Icon: CloudRain, color: '#38BDF8' },
  snow: { Icon: Snowflake, color: '#93C5FD' },
  storm: { Icon: CloudLightning, color: '#A78BFA' },
};

export const PastWeatherBadge: React.FC<{
  visible: boolean;
  isPast: boolean;
  selected: Date;
  nowMs: number;
  summaryOverride?: PastDayWeatherSummary | null;
}> = ({ visible, isPast, selected, nowMs, summaryOverride }) => {
  const color = useThemeColors();
  const language = useCelestialStore((s) => s.language);
  const location = useCelestialStore((s) => s.location);
  const lat = location?.coords.latitude ?? 37.5665;
  const lon = location?.coords.longitude ?? 126.978;
  const [summary, setSummary] = useState<PastDayWeatherSummary | null>(null);
  const [loading, setLoading] = useState(false);

  const ymd = `${selected.getFullYear()}-${String(selected.getMonth() + 1).padStart(2, '0')}-${String(selected.getDate()).padStart(2, '0')}`;

  useEffect(() => {
    if (!visible || !isPast) {
      setSummary(null);
      setLoading(false);
      return;
    }
    if (summaryOverride !== undefined) {
      setSummary(summaryOverride);
      setLoading(false);
      return;
    }
    const cached = getCachedPastDayWeatherSummary(lat, lon, ymd);
    if (cached !== undefined) {
      setSummary(cached);
      setLoading(false);
      return;
    }
    const ac = new AbortController();
    setLoading(true);
    const timer = setTimeout(() => {
      fetchPastDayWeatherSummary(lat, lon, ymd, ac.signal, nowMs)
        .then((res) => {
          if (!ac.signal.aborted) {
            setSummary(res);
            setLoading(false);
          }
        })
        .catch(() => {
          if (!ac.signal.aborted) setLoading(false);
        });
    }, 180);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [visible, isPast, ymd, lat, lon, nowMs, summaryOverride]);

  if (!isPast) return null;

  const badgeStyle = [
    styles.badge,
    { borderColor: color.borderStrong, backgroundColor: color.fill },
  ];

  if (loading) {
    return (
      <View style={badgeStyle}>
        <DotSpinner size={11} color={color.textDim} />
      </View>
    );
  }
  if (!summary) return null;

  const { Icon, color: iconColor } = PAST_WEATHER_ICONS[summary.kind];
  const label = pastWeatherLabel(summary.kind, language);

  return (
    <View style={badgeStyle} accessibilityLabel={label}>
      <Icon size={12} color={iconColor} strokeWidth={2.2} />
      <Text style={[styles.text, { color: color.text }]}>{label}</Text>
    </View>
  );
};

const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radius.xs,
    borderWidth: 1,
  },
  text: {
    ...type.micro,
    fontWeight: '600',
  },
});
