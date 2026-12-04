/**
 * RingParts.tsx — 촬영 버튼의 디자인 언어("꽉 찬 속 + 틈 + 굵은 고리", 그리고 주제에 맞는 장식)를 다른 조작부로 옮기는 부품.
 * 규칙은 docs/wiki/ui-guide.md. 고리 굵기 · 틈은 `theme/glassTokens` 의 `RING`.
 *  - `Ornament`: 조절할 값의 주제를 알려 주는 작은 장식 배지(천체 버튼에서 별이 고리 밖으로 삐져나오는 것과 같은 역할). 고리 모서리에 걸쳐 놓습니다.
 *  - `RingButton`: 원형 버튼. 평소는 고리만, 켜지면 틈을 두고 속이 채워집니다.
 */
import React from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import {
  Aperture, CalendarDays, Clock, Compass, Gauge, Mountain, Sparkles, Star, Timer, ZoomIn,
  Cloud, Sun, Moon, Wind, Building2, MapPin, CloudSun, Sunrise,
} from 'lucide-react-native';
import { RING } from '../../theme/glassTokens';
import { useGlassInk } from '../glass/useGlassTone';
import { isRecentDrag } from '../glass/dragGuard';

export type OrnamentSubject =
  | 'date' | 'time' | 'ev' | 'zoom' | 'height' | 'iso' | 'shutter' | 'duration'
  | 'aim' | 'scene' | 'cloud' | 'sun' | 'moon' | 'stars' | 'wind' | 'city' | 'place' | 'weather' | 'sunrise';

const ICON: Record<OrnamentSubject, React.ComponentType<{ size?: number; color?: string; strokeWidth?: number }>> = {
  date: CalendarDays, time: Clock, ev: Aperture, zoom: ZoomIn, height: Mountain, iso: Sparkles, shutter: Gauge, duration: Timer,
  aim: Compass, scene: Star, cloud: Cloud, sun: Sun, moon: Moon, stars: Sparkles, wind: Wind, city: Building2, place: MapPin, weather: CloudSun, sunrise: Sunrise,
};

/** 모서리에 걸치는 작은 둥근 배지. 배지 바탕은 면 색이라 고리와 틈이 생깁니다. */
export const Ornament: React.FC<{ subject: OrnamentSubject; size?: number; active?: boolean; style?: StyleProp<ViewStyle> }> = ({ subject, size = 15, active = false, style }) => {
  const ink = useGlassInk();
  const Icon = ICON[subject];
  return (
    <View
      pointerEvents="none"
      style={[
        styles.badge,
        { width: size, height: size, borderRadius: size / 2, backgroundColor: ink.frostBg, borderColor: active ? ink.accent : ink.flatBorder },
        style,
      ]}
    >
      <Icon size={Math.round(size * 0.58)} color={active ? ink.accent : ink.textDim} strokeWidth={2.4} />
    </View>
  );
};

export const RingButton: React.FC<{
  icon: React.ReactNode;
  active?: boolean;
  onPress?: () => void;
  ornament?: OrnamentSubject;
  size?: number;
  testID?: string;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}> = ({ icon, active = false, onPress, ornament, size = 48, testID, accessibilityLabel, style }) => {
  const ink = useGlassInk();
  const core = size - 2 * (RING.mid + RING.gap);
  const body = (
    <View
      style={[
        styles.ring,
        { width: size, height: size, borderRadius: size / 2, borderWidth: RING.mid, borderColor: active ? ink.accent : ink.flatBorder, backgroundColor: ink.frostBg },
      ]}
    >
      {active ? <View style={[styles.core, { width: core, height: core, borderRadius: core / 2, backgroundColor: ink.accent }]} /> : null}
      <View style={styles.iconBox} pointerEvents="none">{active && React.isValidElement(icon) ? React.cloneElement(icon as React.ReactElement<any>, { color: ink.onAccent }) : icon}</View>
    </View>
  );
  const wrap = (
    <View style={[{ width: size, height: size }, style]}>
      {body}
      {ornament ? <Ornament subject={ornament} active={active} style={styles.corner} /> : null}
    </View>
  );
  if (!onPress) return <View testID={testID}>{wrap}</View>;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      aria-pressed={active}
      onPress={() => { if (!isRecentDrag()) onPress(); }}
      hitSlop={6}
      style={({ pressed }) => [pressed && { opacity: 0.7 }]}
    >
      {wrap}
    </Pressable>
  );
};

const styles = StyleSheet.create({
  badge: { alignItems: 'center', justifyContent: 'center', borderWidth: 1.5 },
  ring: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  core: { position: 'absolute' },
  iconBox: { alignItems: 'center', justifyContent: 'center' },
  corner: { position: 'absolute', top: -4, right: -4 },
});
