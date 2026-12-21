/**
 * SettingsKit.tsx — 설정창 · 옵션 시트 · 정보창이 함께 쓰는 부품 넷(docs/wiki/ui-guide.md).
 * 규칙은 한 줄씩: 제목은 `SheetHeader`, 묶음 이름은 `SectionLabel`, 켜고 끄는 줄은 `ToggleRow`, 하나 고르기는 `Segmented`.
 * 값은 전부 `theme/tokens` 에서 — 여기서 새 크기·색을 만들지 않습니다.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Pressable, Text, View, Platform } from 'react-native';
import { X } from './icons';
import { ChamferBorder } from '../glass/ChamferBorder';
import { TileDitherFill } from '../glass/TileDitherFill';
import { PixelIcon, type PixelKind } from '../glass/pixelIcons';
import { makeStyles, useThemeColors } from '../../theme/useTheme';
import { radius, space, type, tint, icon as iconSize, labelFor } from '../../theme/tokens';
import { isReducedMotion } from '../../theme/motion';
import { RING } from '../../theme/glassTokens';
import { useCelestialStore } from '../../store/useCelestialStore';
import { L3 } from '../../utils/ui/i18n';

/** 창 제목 줄: 제목(16/800) · 한 줄 설명(13) · 오른쪽 닫기(40). 시트와 가운데 창이 같은 머리를 씁니다. */
export const SheetHeader: React.FC<{ title: string; subtitle?: string; onClose?: () => void; closeLabel?: string; right?: React.ReactNode }> = ({ title, subtitle, onClose, closeLabel, right }) => {
  const color = useThemeColors(); const s = useStyles();
  const language = useCelestialStore((st) => st.language);
  const resolvedCloseLabel = closeLabel ?? L3(language, '닫기', 'Close', '閉じる');
  return (
    <View style={s.header}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={s.headerTitle} numberOfLines={1}>{title}</Text>
        {subtitle ? <Text style={s.headerSub}>{subtitle}</Text> : null}
      </View>
      {right}
      {onClose ? (
        <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel={resolvedCloseLabel} style={s.close}>
          <X size={iconSize.button} color={color.text} strokeWidth={RING.stroke} />
          <ChamferBorder cut={4} strokeWidth={1.5} color={color.borderStrong} />
        </Pressable>
      ) : null}
    </View>
  );
};

/** 묶음 이름: 작은 모노 라벨(11) + 오른쪽 보조값. 묶음 위 간격 lg, 아래 sm. */
export const SectionLabel: React.FC<{ children: string; trailing?: string }> = ({ children, trailing }) => {
  const s = useStyles();
  const lbl = labelFor(useCelestialStore((st) => st.language));
  return (
    <View style={s.sectionRow}>
      <Text style={[s.sectionText, lbl]}>{children}</Text>
      {trailing ? <Text style={[s.sectionTrail, lbl]}>{trailing}</Text> : null}
    </View>
  );
};

/** 앱 하나뿐인 켜고 끄기 모양: ON / OFF 글자가 든 알약(색만으로 구분하지 않음). */
/** 켜졌을 때 알약이 이 모양(구름·별 등)으로 바뀝니다. */
type GlyphIcon = React.ComponentType<{ size?: number; color?: string; fill?: string; strokeWidth?: number }>;
/** `Deco`: 켜졌을 때 알약 배경에 흩뿌려지는 작은 장식 아이콘(기본은 같은 아이콘). */
export type ToggleGlyph = { Icon: GlyphIcon; color: string; Deco?: GlyphIcon };
/** 켜진 알약 왼쪽 빈 곳에 놓일 장식 [왼쪽, 위, 크기, 투명도] */
const DECO: ReadonlyArray<readonly [number, number, number, number]> = [[4, 2, 7, 0.8], [13, 9, 5, 0.6], [6, 11, 4, 0.5]];

const SWITCH_TRAVEL_X = 56 - RING.gap * 2 - 30;

export const ToggleSwitch: React.FC<{ value: boolean; onChange: (v: boolean) => void; label: string; testID?: string; glyph?: ToggleGlyph }> = ({ value, onChange, label, testID, glyph }) => {
  const s = useStyles();
  const prog = useRef(new Animated.Value(value ? 1 : 0)).current;
  const mountedRef = useRef(false);

  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    Animated.spring(prog, {
      toValue: value ? 1 : 0,
      stiffness: 150,
      damping: 18,
      mass: 1.0,
      useNativeDriver: Platform.OS !== 'web',
    }).start();
  }, [value, prog]);

  const translateX = prog.interpolate({ inputRange: [0, 1], outputRange: [0, SWITCH_TRAVEL_X] });
  const offOpacity = prog.interpolate({ inputRange: [0, 0.42, 0.65], outputRange: [1, 0.5, 0], extrapolate: 'clamp' });
  const offScaleX = prog.interpolate({ inputRange: [0, 0.55], outputRange: [1, 0.45], extrapolate: 'clamp' });
  const offScaleY = prog.interpolate({ inputRange: [0, 0.55], outputRange: [1, 1.45], extrapolate: 'clamp' });
  const onOpacity = prog.interpolate({ inputRange: [0.22, 0.55, 1], outputRange: [0, 0.9, 1], extrapolate: 'clamp' });
  const onScale = prog.interpolate({ inputRange: [0.2, 0.85, 1], outputRange: [0.35, 1.06, 1], extrapolate: 'clamp' });
  const onRotate = prog.interpolate({ inputRange: [0, 1], outputRange: ['-26deg', '0deg'] });

  return (
    <Pressable
      testID={testID}
      onPress={() => onChange(!value)}
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      accessibilityLabel={label}
      hitSlop={10}
      style={[s.toggle, value ? s.toggleOn : s.toggleOff]}
    >
      {/* 꺼짐 알약이 오른쪽으로 미끄러지며 좁아지고, 켜짐 손잡이·아이콘이 회전하며 피어오르는 변신 애니메이션 */}
      {/* 켜짐 배경: 아이콘 색을 옅게 깐 알약 + 작은 장식(구름이면 작은 구름, 별이면 작은 별) */}
      {glyph ? (
        <Animated.View pointerEvents="none" style={[s.onFill, { backgroundColor: tint(glyph.color, 0.24), opacity: onOpacity }]}>
          {DECO.map(([x, y, z, o], i) => {
            const D = glyph.Deco ?? glyph.Icon;
            return (
              <View key={i} style={{ position: 'absolute', left: x, top: y, opacity: o }}>
                <D size={z} color={glyph.color} fill={glyph.color} strokeWidth={1.5} />
              </View>
            );
          })}
        </Animated.View>
      ) : null}
      <Animated.View style={[s.glyphBox, { transform: [{ translateX }] }]}>
        <Animated.View
          style={[
            s.knobOffAnim,
            { opacity: offOpacity, transform: [{ scaleX: offScaleX }, { scaleY: offScaleY }] },
          ]}
        />
        {glyph ? (
          <Animated.View
            style={[
              s.glyphLayer,
              { opacity: onOpacity, transform: [{ scale: onScale }, { rotate: onRotate }] },
            ]}
          >
            <glyph.Icon size={17} color={glyph.color} fill={glyph.color} strokeWidth={RING.stroke} />
          </Animated.View>
        ) : (
          <Animated.View
            style={[
              s.knobOnAnim,
              { opacity: onOpacity, transform: [{ scale: onScale }] },
            ]}
          />
        )}
      </Animated.View>
    </Pressable>
  );
};

/** 설정 한 줄: [아이콘 칸 32] 제목(13/700) + 힌트(11 흐림, 한 줄 권장) … 오른쪽 조절기. 높이 최소 TOUCH+8. */
export const ToggleRow: React.FC<{ icon?: React.ReactNode; tone?: string; iconBg?: string; labelExtra?: React.ReactNode; label: string; hint?: string; value: boolean; onChange: (v: boolean) => void; testID?: string; glyph?: ToggleGlyph; compact?: boolean; dimWhenOff?: boolean }> = ({ icon, tone, iconBg, labelExtra, label, hint, value, onChange, testID, glyph, compact, dimWhenOff }) => {
  const color = useThemeColors(); const s = useStyles();
  return (
    <View style={s.row}>
      {icon ? <View style={[s.rowIcon, { backgroundColor: iconBg ?? tint(tone ?? color.accent, 0.14) }]}>{icon}</View> : null}
      <View style={compact ? s.rowTextCompact : s.rowText}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Text style={[s.rowLabel, { flexShrink: 1 }, dimWhenOff && !value && { color: color.textMute }]} numberOfLines={1}>{label}</Text>
          {labelExtra}
        </View>
        {hint ? <Text style={s.rowHint} numberOfLines={2}>{hint}</Text> : null}
      </View>
      <ToggleSwitch value={value} onChange={onChange} label={label} testID={testID} glyph={glyph} />
    </View>
  );
};

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  /** 이름 앞과 선택 시 배경 워터마크에 표시할 도트 아이콘 */
  icon?: PixelKind;
}

const SEG_PAD = 3;
const SEG_GAP = 3;

const SegmentedItem: React.FC<{
  label: string;
  icon?: PixelKind;
  selected: boolean;
  slotW: number;
  onPress: () => void;
}> = ({ label, icon, selected, slotW, onPress }) => {
  const color = useThemeColors();
  const s = useStyles();
  const sel = useRef(new Animated.Value(selected ? 1 : 0)).current;
  const pop = useRef(new Animated.Value(selected ? 1 : 0)).current;

  useEffect(() => {
    if (isReducedMotion()) {
      sel.setValue(selected ? 1 : 0);
      pop.setValue(selected ? 1 : 0);
      return;
    }
    Animated.timing(sel, {
      toValue: selected ? 1 : 0,
      duration: 280,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
    if (selected) {
      Animated.spring(pop, { toValue: 1, friction: 7, tension: 76, useNativeDriver: Platform.OS !== 'web' }).start();
    } else {
      Animated.timing(pop, { toValue: 0, duration: 200, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web' }).start();
    }
  }, [selected, sel, pop]);

  const markOpacity = pop.interpolate({ inputRange: [0, 0.35, 1], outputRange: [0, 0.14, 0.24], extrapolate: 'clamp' });
  const markX = pop.interpolate({ inputRange: [0, 1], outputRange: [-16, 0] });
  const markScale = pop.interpolate({ inputRange: [0, 1], outputRange: [0.55, 1] });
  const markRot = pop.interpolate({ inputRange: [0, 1], outputRange: ['-18deg', '-6deg'] });

  return (
    <Pressable onPress={onPress} accessibilityRole="tab" accessibilityState={{ selected }} style={s.segItem}>
      <View pointerEvents="none" style={s.segDitherClip}>
        {slotW > 4 ? (
          <TileDitherFill sel={sel} tone={color.accent} idle={color.textMute} w={Math.ceil(slotW) - 4} h={34} />
        ) : null}
        {icon ? (
          <Animated.View
            style={[
              s.segWatermark,
              { opacity: markOpacity, transform: [{ translateX: markX }, { rotate: markRot }, { scale: markScale }] },
            ]}
          >
            <PixelIcon kind={icon} size={34} color={color.onAccent} />
          </Animated.View>
        ) : null}
      </View>
      {selected ? <ChamferBorder strokeWidth={2} color={color.onAccent} /> : null}
      <View style={s.segContent}>
        {icon ? <PixelIcon kind={icon} size={13} color={selected ? color.onAccent : color.textDim} /> : null}
        <Text style={[s.segText, selected && s.segTextOn]} numberOfLines={1}>{label}</Text>
      </View>
    </Pressable>
  );
};

/** 둘~넷 중 하나 고르기: 탭 시 선택 배경이 Bayer 8×8 디더로 번지며 전환됩니다. */
export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: ReadonlyArray<SegmentedOption<T>>; onChange: (v: T) => void }) {
  const color = useThemeColors();
  const s = useStyles();
  const [trackW, setTrackW] = useState(0);
  const count = Math.max(1, options.length);
  const slotW = trackW > 0 ? (trackW - SEG_PAD * 2 - SEG_GAP * (count - 1)) / count : 0;

  return (
    <View
      style={s.seg}
      accessibilityRole="tablist"
      onLayout={(e) => {
        const w = e.nativeEvent.layout.width;
        if (Math.abs(w - trackW) > 0.5) setTrackW(w);
      }}
    >
      <ChamferBorder cut={4} strokeWidth={2} color={color.borderStrong} fill={color.panelRaised} />
      {options.map(o => (
        <SegmentedItem
          key={o.value}
          label={o.label}
          icon={o.icon}
          selected={o.value === value}
          slotW={slotW}
          onPress={() => onChange(o.value)}
        />
      ))}
    </View>
  );
}

const useStyles = makeStyles((color) => ({
  header: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingBottom: space.md },
  headerTitle: { ...type.title, color: color.text },
  headerSub: { ...type.body, color: color.textDim, marginTop: space.xs },
  close: { width: 34, height: 34, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: color.panelRaised, borderWidth: 0 },
  sectionRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginTop: space.lg, marginBottom: space.sm },
  sectionText: { ...type.label, color: color.textDim },
  sectionTrail: { ...type.label, color: color.textMute },
  toggle: { width: 56, height: 26, borderRadius: radius.pill, flexDirection: 'row', alignItems: 'center', borderWidth: 0, paddingHorizontal: RING.gap },
  toggleOn: { backgroundColor: tint(color.accent, 0.22) },
  toggleOff: { backgroundColor: color.panelRaised },
  knobOn: { width: 30, height: 17, borderRadius: 0, backgroundColor: color.accent },
  knobOnAnim: { position: 'absolute', width: 30, height: 17, borderRadius: 0, backgroundColor: color.accent },
  onFill: { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, borderRadius: radius.pill, overflow: 'hidden' },
  glyphBox: { width: 30, height: 17, alignItems: 'center', justifyContent: 'center' },
  glyphLayer: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  knobOnCore: { flex: 1, borderRadius: 0, backgroundColor: color.accent },
  knobOff: { width: 20, height: 8, borderRadius: 0, marginLeft: 5, backgroundColor: color.textMute },
  knobOffAnim: { position: 'absolute', width: 20, height: 8, borderRadius: 0, backgroundColor: color.textMute },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 40, paddingVertical: 2 },
  rowIcon: { width: 32, height: 32, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  rowText: { flex: 1, minWidth: 0 },
  rowTextCompact: { flexGrow: 0, flexShrink: 1, flexBasis: 132, minWidth: 0 },
  rowLabel: { ...type.bodyStrong, color: color.text },
  rowHint: { fontSize: 11, color: color.textDim, marginTop: 1 },
  seg: { flexDirection: 'row', position: 'relative', borderRadius: 0, borderWidth: 0, backgroundColor: 'transparent', padding: SEG_PAD, gap: SEG_GAP },
  segItem: { flex: 1, height: 38, borderRadius: 0, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.xs + 2, overflow: 'hidden' },
  segContent: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, zIndex: 1 },
  segDitherClip: { position: 'absolute', top: 2, bottom: 2, left: 2, right: 2, overflow: 'hidden' },
  segWatermark: { position: 'absolute', right: -5, bottom: -5 },
  segText: { ...type.bodyStrong, color: color.textDim, flexShrink: 1, includeFontPadding: false },
  segTextOn: { color: color.onAccent },
}));
