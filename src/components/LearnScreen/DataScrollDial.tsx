/**
 * DataScrollDial.tsx — 데이터 페이지 하단 고정 네비게이터용 항목 퀵스크롤 + 페이지 상하 스크롤 다이얼 + 고정 BottomDock 래퍼.
 *
 * `SandboxMasterDial`과 동일한 룩앤필(상단 유리 탭 바 + 하단 원통형 눈금 트랙)을 공유합니다:
 *  1. 상단 5개 항목(지금 · 16일 · 원리 · 근거 · 낮·밤) 퀵스크롤 버튼 — 선택된 항목이 넓어지며 워터마크 아이콘이 표시됩니다.
 *  2. 하단 원통형 눈금 트랙 — 좌우 드래그로 데이터 페이지를 위아래로 부드럽게 스크롤합니다.
 *  3. 가운데 원형 버튼 — 시뮬레이션으로 바로 이동하며, 하단 네비게이터는 `hideHandle`로 항상 고정됩니다.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { CalendarDays, ChevronUp, Clock, Compass, Layers, RefreshCw, Sparkles } from '../ui/icons';
import { color as DARK, mono } from '../../theme/tokens';
import { ACTIVE_CHIP_TEXT as ACTIVE_DARK, RING, TEXT as TEXT_DARK } from '../../theme/glassTokens';
import { BottomDock } from '../glass/BottomDock';
import { ChamferBorder } from '../glass/ChamferBorder';
import { DotIcon } from '../glass/pixelIcons';
import { TileDitherFill, WatermarkDither } from '../glass/TileDitherFill';
import { useGlassInk } from '../glass/useGlassTone';
import { glassTextShadow } from '../glass/GlassSurface';
import { markDragEnd } from '../glass/dragGuard';
import { useCelestialStore } from '../../store/useCelestialStore';
import { hapticTick, hapticTickMajor } from '../../utils/ui/haptics';
import { RULER_WIDTH } from '../../utils/time/timeRuler';
import { modeList, nonCameraModes, type AppMode } from '../../utils/ui/modeStrip';
import { LEARN_SECTIONS, type LearnSection } from '../../utils/learn/learnSections';
import { L3, type Language } from '../../utils/ui/i18n';

const SECTION_ICON: Record<LearnSection, React.ComponentType<{ size?: number; color?: string; strokeWidth?: number }>> = {
  today: Clock,
  forecast: CalendarDays,
  why: Sparkles,
  data: Layers,
  globe: Compass,
};

const SEL_WEIGHT = 2.0;
const TRACK_H = 40;
const LABEL_DROP = 13;
const TICK_COUNT = 50;
const DIAL_SPAN = 0.36;
const noopStage = () => {};

export interface DataScrollDialProps {
  language: Language;
  activeSection: LearnSection;
  scrollRatio: number;
  sectionRatios: Partial<Record<LearnSection, number>>;
  onSelectSection: (section: LearnSection) => void;
  onScrubRatio: (ratio: number) => void;
}

const sectionTitle = (s: LearnSection, language: Language) => {
  switch (s) {
    case 'today': return L3(language, '지금', 'Now', '今');
    case 'forecast': return L3(language, '16일', '16d', '16日');
    case 'why': return L3(language, '원리', 'Why', '仕組み');
    case 'data': return L3(language, '근거', 'Data', '根拠');
    default: return L3(language, '낮·밤', 'Day/Night', '昼夜');
  }
};

const sectionShortSub = (s: LearnSection, language: Language) => {
  switch (s) {
    case 'today': return L3(language, '하늘', 'Sky', '空');
    case 'forecast': return L3(language, '예보', 'Days', '予報');
    case 'why': return L3(language, '이유', 'How', '理由');
    case 'data': return L3(language, '수치', 'Raw', '数値');
    default: return L3(language, '경계', 'Map', '境界');
  }
};

function projectCylinderTick(u: number, width: number): { x: number; scale: number; opacity: number } | null {
  if (!Number.isFinite(u) || Math.abs(u) > 1.04) return null;
  const clamped = Math.max(-1, Math.min(1, u));
  const theta = clamped * (Math.PI * 0.465);
  const sinT = Math.sin(theta) / Math.sin(Math.PI * 0.465);
  const cosT = Math.max(0, Math.cos(theta));
  const x = width / 2 + sinT * (width / 2 - 8);
  const scale = 0.38 + 0.62 * Math.pow(cosT, 1.15);
  const opacity = Math.pow(cosT, 2.45);
  return { x, scale, opacity };
}

const QuickTab: React.FC<{
  section: LearnSection;
  label: string;
  sub: string;
  selected: boolean;
  targetW: number;
  fillW: number;
  ink: ReturnType<typeof useGlassInk>;
  onSelect: (s: LearnSection) => void;
}> = React.memo(({ section, label, sub, selected, targetW, fillW, ink, onSelect }) => {
  const sel = useRef(new Animated.Value(selected ? 1 : 0)).current;
  const widthAnim = useRef(new Animated.Value(targetW)).current;
  const prevTargetWRef = useRef(targetW);

  useEffect(() => {
    Animated.timing(sel, { toValue: selected ? 1 : 0, duration: 280, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
  }, [selected, sel]);

  useEffect(() => {
    if (prevTargetWRef.current === targetW) return;
    prevTargetWRef.current = targetW;
    Animated.timing(widthAnim, { toValue: targetW, duration: 280, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
  }, [targetW, widthAnim]);

  const Icon = SECTION_ICON[section];
  const off = sel.interpolate({ inputRange: [0, 1], outputRange: [1, 0] });
  const mark = sel.interpolate({ inputRange: [0, 1], outputRange: [0.55, 1] });
  const markX = sel.interpolate({ inputRange: [0, 1], outputRange: [18, 0] });

  return (
    <Animated.View style={{ width: widthAnim, marginHorizontal: 1.5, overflow: 'hidden' }}>
      <Pressable
        testID={`data-quick-${section}`}
        onPress={() => onSelect(section)}
        accessibilityRole="tab"
        accessibilityState={{ selected }}
        style={styles.paramTab}
      >
        <View style={[styles.tabRing, { backgroundColor: 'transparent' }]}>
          <ChamferBorder
            strokeWidth={0}
            color="transparent"
            fill={ink.flatBg}
          />
          <View style={styles.tabCore}>
            <View pointerEvents="none" style={styles.ditherClip}>
              <TileDitherFill sel={sel} tone={ink.accent} idle={ink.text} w={fillW} h={38} />
              <Animated.View pointerEvents="none" style={[styles.tabWatermark, { opacity: sel, transform: [{ translateX: markX }, { scale: mark }] }]}>
                <View style={{ width: 54, height: 54 }}>
                  <DotIcon Icon={Icon} size={54} color="rgba(255,255,255,0.38)" strokeWidth={1.6} />
                  <WatermarkDither tone={ink.accent} size={54} />
                </View>
              </Animated.View>
            </View>
            <Animated.View pointerEvents="none" style={[styles.tabLayer, { opacity: off }]}>
              <DotIcon Icon={Icon} size={13} color={ink.icon} strokeWidth={RING.stroke} />
              <Text numberOfLines={1} style={[styles.tabLabelSmall, { color: ink.text }]}>{label}</Text>
            </Animated.View>
            <Animated.View pointerEvents="none" style={[styles.tabLayer, styles.tabLayerSel, { opacity: sel }]}>
              <Text numberOfLines={1} style={[styles.tabLabelActive, { color: ink.onAccent }]}>{label}</Text>
              <Text numberOfLines={1} style={[styles.tabSubActive, { color: ink.onAccent }]}>{sub}</Text>
            </Animated.View>
          </View>
          <ChamferBorder
            strokeWidth={2}
            color={selected ? 'rgba(4,18,28,0.58)' : 'rgba(241,245,249,0.24)'}
          />
        </View>
      </Pressable>
    </Animated.View>
  );
});

const ScrollRulerTrack: React.FC<{
  language: Language;
  width: number;
  activeSection: LearnSection;
  scrollRatio: number;
  sectionRatios: Partial<Record<LearnSection, number>>;
  ink: ReturnType<typeof useGlassInk>;
  onScrubRatio: (ratio: number) => void;
}> = ({ language, width, activeSection, scrollRatio, sectionRatios, ink, onScrubRatio }) => {
  const [dialDragging, setDialDragging] = useState(false);
  const lr = ink.lineRGB.map(Math.round).join(',');

  const rise = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(rise, {
      toValue: dialDragging ? 1 : 0,
      duration: dialDragging ? 140 : 240,
      delay: dialDragging ? 0 : 700,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: Platform.OS !== 'web',
    }).start();
  }, [dialDragging, rise]);
  const riseY = rise.interpolate({ inputRange: [0, 1], outputRange: [LABEL_DROP, 0] });

  const stateRef = useRef({ scrollRatio, onScrubRatio });
  stateRef.current = { scrollRatio, onScrubRatio };
  const dragRef = useRef({ startRatio: 0, lastQuant: 0, active: false });

  useEffect(() => () => {
    if (dragRef.current.active) {
      dragRef.current.active = false;
      useCelestialStore.getState().setGestureBlocked(false);
    }
  }, []);

  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 3 && Math.abs(g.dx) > Math.abs(g.dy),
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          const cur = stateRef.current.scrollRatio;
          dragRef.current = { startRatio: cur, lastQuant: Math.round(cur * TICK_COUNT), active: true };
          setDialDragging(true);
          useCelestialStore.getState().setGestureBlocked(true);
        },
        onPanResponderMove: (_, g) => {
          const next = Math.max(0, Math.min(1, dragRef.current.startRatio - g.dx / 260));
          const q = Math.round(next * TICK_COUNT);
          if (q !== dragRef.current.lastQuant) {
            if (q % 5 === 0) hapticTickMajor();
            else hapticTick();
            dragRef.current.lastQuant = q;
          }
          stateRef.current.onScrubRatio(next);
        },
        onPanResponderRelease: () => {
          dragRef.current.active = false;
          markDragEnd();
          setDialDragging(false);
          useCelestialStore.getState().setGestureBlocked(false);
        },
        onPanResponderTerminate: () => {
          dragRef.current.active = false;
          markDragEnd();
          setDialDragging(false);
          useCelestialStore.getState().setGestureBlocked(false);
        },
      }),
    [],
  );

  const ticks = useMemo(() => {
    const out: Array<{ key: number; u: number; kind: 'major' | 'mid' | 'minor'; label?: string }> = [];
    for (let i = 0; i <= TICK_COUNT; i++) {
      const t = i / TICK_COUNT;
      const u = (t - scrollRatio) / DIAL_SPAN;
      if (Math.abs(u) > 1.04) continue;
      const isMajor = i % 10 === 0;
      out.push({ key: i, u, kind: isMajor ? 'major' : i % 5 === 0 ? 'mid' : 'minor', label: isMajor ? `${Math.round(t * 100)}%` : undefined });
    }
    return out;
  }, [scrollRatio]);

  const sectionDots = useMemo(() => {
    const out: Array<{ key: LearnSection; x: number; opacity: number; active: boolean }> = [];
    for (const s of LEARN_SECTIONS) {
      const r = sectionRatios[s];
      if (r == null || !Number.isFinite(r)) continue;
      const p = projectCylinderTick((r - scrollRatio) / DIAL_SPAN, width);
      if (p && p.opacity > 0.06) out.push({ key: s, x: p.x, opacity: p.opacity, active: s === activeSection });
    }
    return out;
  }, [sectionRatios, scrollRatio, width, activeSection]);

  return (
    <View
      testID="data-scroll-ruler"
      {...pan.panHandlers}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={L3(language, '페이지 스크롤 눈금', 'Page scroll dial', 'ページスクロール目盛り')}
      style={styles.track}
    >
      <View pointerEvents="none" style={styles.dialRimTop} />
      <View pointerEvents="none" style={styles.dialRimBottom} />
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { transform: [{ translateY: riseY }] }]}>
        {sectionDots.map((m) => (
          <View key={m.key} pointerEvents="none" style={[styles.sectionDot, { left: m.x - 3, opacity: m.opacity, backgroundColor: m.active ? ink.accent : DARK.glow }]} />
        ))}
        {ticks.map((t) => {
          const p = projectCylinderTick(t.u, width);
          if (!p || p.opacity <= 0.015) return null;
          const baseH = t.kind === 'major' ? 18 : t.kind === 'mid' ? 12 : 7;
          const baseA = t.kind === 'major' ? 0.96 : t.kind === 'mid' ? 0.68 : 0.42;
          const tickW = t.kind === 'major' ? RING.tickMajor : t.kind === 'mid' ? RING.tickMid : RING.tickMinor;
          return (
            <View
              key={t.key}
              pointerEvents="none"
              style={[styles.tick, { bottom: 22, left: p.x - tickW / 2, width: tickW, height: baseH * p.scale, backgroundColor: `rgba(${lr},${Math.min(1, baseA * 1.1) * p.opacity})` }]}
            />
          );
        })}
      </Animated.View>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity: rise }]}>
        {ticks.map((t) => {
          const p = projectCylinderTick(t.u, width);
          if (!p || !t.label || p.opacity <= 0.14) return null;
          return (
            <Text
              key={`l${t.key}`}
              pointerEvents="none"
              numberOfLines={1}
              style={[styles.tickLabel, { left: p.x - 24, opacity: p.opacity, transform: [{ scale: 0.8 + 0.2 * p.scale }], color: ink.text }, glassTextShadow, { textShadowColor: ink.shadow.color }]}
            >
              {t.label}
            </Text>
          );
        })}
      </Animated.View>
      <Animated.View pointerEvents="none" style={[styles.pin, { bottom: 22, left: width / 2 - 6, borderColor: ink.accent, backgroundColor: ink.frostBg, transform: [{ translateY: riseY }] }]}>
        <View style={[styles.pinCore, { backgroundColor: ink.accent }]} />
      </Animated.View>
    </View>
  );
};

export const DataScrollDial: React.FC<DataScrollDialProps> = React.memo(({
  language, activeSection, scrollRatio, sectionRatios, onSelectSection, onScrubRatio,
}) => {
  const [width, setWidth] = useState(RULER_WIDTH);
  const ink = useGlassInk();
  const n = LEARN_SECTIONS.length;
  const avail = Math.max(200, width - 16 - 3 * n);
  const unit = avail / (n - 1 + SEL_WEIGHT);
  const wCol = Math.floor(unit);
  const wSel = Math.floor(unit * SEL_WEIGHT);

  const handleSelectSection = useCallback((s: LearnSection) => {
    hapticTick();
    onSelectSection(s);
  }, [onSelectSection]);

  return (
    <View
      testID="data-scroll-dial"
      style={styles.wrap}
      onLayout={(e: LayoutChangeEvent) => {
        const w = Math.round(e.nativeEvent.layout.width) || RULER_WIDTH;
        if (w > 0 && Math.abs(w - width) > 1) setWidth(w);
      }}
    >
      <View style={styles.paramStrip}>
        {LEARN_SECTIONS.map((s) => {
          const selected = activeSection === s;
          return (
            <QuickTab
              key={s}
              section={s}
              label={sectionTitle(s, language)}
              sub={sectionShortSub(s, language)}
              selected={selected}
              targetW={selected ? wSel : wCol}
              fillW={wSel}
              ink={ink}
              onSelect={handleSelectSection}
            />
          );
        })}
      </View>
      <ScrollRulerTrack
        language={language}
        width={width}
        activeSection={activeSection}
        scrollRatio={scrollRatio}
        sectionRatios={sectionRatios}
        ink={ink}
        onScrubRatio={onScrubRatio}
      />
    </View>
  );
});

export interface DataBottomDockProps extends DataScrollDialProps {
  scrollY: number;
  refreshing: boolean;
  onScrollTop: () => void;
  onRefresh: () => void;
  onGoSimulation: () => void;
  onGoSandbox: () => void;
  onPickMode?: (mode: AppMode) => void;
  onDockHeight: (h: number) => void;
}

export const DataBottomDock: React.FC<DataBottomDockProps> = ({
  language,
  activeSection,
  scrollRatio,
  sectionRatios,
  scrollY,
  refreshing,
  onSelectSection,
  onScrubRatio,
  onScrollTop,
  onRefresh,
  onGoSimulation,
  onGoSandbox,
  onPickMode,
  onDockHeight,
}) => {
  const ink = useGlassInk();
  const modes = useMemo(() => (Platform.OS === 'web' ? nonCameraModes() : modeList(false)), []);
  const handlePickMode = useCallback((m: AppMode) => {
    if (m === 'data') return;
    if (onPickMode) { onPickMode(m); return; }
    if (m === 'simulation') { onGoSimulation(); return; }
    if (m === 'sandbox') onGoSandbox();
  }, [onPickMode, onGoSimulation, onGoSandbox]);

  return (
    <BottomDock
      language={language}
      stage="min"
      onStageChange={noopStage}
      hideHandle
      onDockHeight={onDockHeight}
      chips={[]}
      customRuler={
        <DataScrollDial
          language={language}
          activeSection={activeSection}
          scrollRatio={scrollRatio}
          sectionRatios={sectionRatios}
          onSelectSection={onSelectSection}
          onScrubRatio={onScrubRatio}
        />
      }
      leftAction={{
        testID: 'data-scroll-top',
        icon: <DotIcon Icon={ChevronUp} size={22} color={ink.icon} />,
        disabled: scrollY < 24,
        accessibilityLabel: L3(language, '맨 위로 이동', 'Scroll to top', '先頭へ移動'),
        onPress: onScrollTop,
      }}
      rightAction={{
        testID: 'data-refresh',
        icon: <DotIcon Icon={RefreshCw} size={19} color={ink.icon} />,
        disabled: refreshing,
        accessibilityLabel: L3(language, '데이터 새로고침', 'Refresh forecast data', 'データを更新'),
        onPress: onRefresh,
      }}
      shutterLabel={L3(language, '시뮬레이션으로 이동', 'Go to Simulation', 'シミュレーションへ')}
      shutterInner={null}
      shutterShape="sunset"
      shutterVariant="sim"
      onShutter={onGoSimulation}
      stripMode="data"
      stripModes={modes}
      onPickMode={handlePickMode}
    />
  );
};

const styles = StyleSheet.create({
  wrap: { alignSelf: 'stretch', paddingTop: 4 },
  paramStrip: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6.5, overflow: 'hidden', marginBottom: 2, minHeight: 42 },
  paramTab: { width: '100%', minHeight: 42, alignItems: 'stretch', justifyContent: 'center' },
  tabRing: { flexGrow: 1, width: '100%', borderWidth: 0, borderRadius: 0, overflow: 'hidden' },
  tabCore: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 2, borderRadius: 0, gap: 1, overflow: 'hidden' },
  ditherClip: { position: 'absolute', top: 2, bottom: 2, left: 2, right: 2, overflow: 'hidden' },
  tabLayer: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', gap: 1 },
  tabLayerSel: { flexDirection: 'row', gap: 4, paddingHorizontal: 6 },
  tabWatermark: { position: 'absolute', right: -16, bottom: -14 },
  tabLabelSmall: { fontSize: 9.5, fontWeight: '700' },
  tabLabelActive: { fontSize: 11, fontWeight: '800', color: ACTIVE_DARK },
  tabSubActive: { fontSize: 9, fontWeight: '600', opacity: 0.82, color: ACTIVE_DARK },
  track: { height: TRACK_H, overflow: 'hidden', justifyContent: 'center' },
  dialRimTop: { position: 'absolute', top: 3, left: 28, right: 28, height: StyleSheet.hairlineWidth, backgroundColor: 'rgba(241,245,249,0.12)' },
  dialRimBottom: { position: 'absolute', bottom: 2, left: 28, right: 28, height: StyleSheet.hairlineWidth, backgroundColor: 'rgba(241,245,249,0.16)' },
  tick: { position: 'absolute', borderRadius: 0 },
  tickLabel: { position: 'absolute', bottom: 10, width: 48, textAlign: 'center', fontFamily: mono, fontSize: 10.5, fontWeight: '800', color: TEXT_DARK },
  sectionDot: { position: 'absolute', bottom: 19, width: 6, height: 6, borderRadius: 3 },
  pin: { position: 'absolute', top: 1, width: 12, borderRadius: 0, borderWidth: RING.stroke, padding: RING.gap, alignItems: 'center' },
  pinCore: { flex: 1, width: 4, borderRadius: 0 },
});

export function useDataScrollState() {
  const scrollRef = useRef<ScrollView>(null);
  const offsets = useRef<Partial<Record<LearnSection, number>>>({});
  const [activeSection, setActiveSection] = useState<LearnSection>('today');
  const [scrollY, setScrollY] = useState(0);
  const [contentH, setContentH] = useState(1);
  const [viewportH, setViewportH] = useState(1);
  const [dockH, setDockH] = useState(216);
  const [offsetsVer, setOffsetsVer] = useState(0);
  const maxScroll = Math.max(1, contentH - viewportH);
  const scrollRatio = Math.max(0, Math.min(1, scrollY / maxScroll));
  const sectionRatios = useMemo(() => {
    void offsetsVer;
    const out: Partial<Record<LearnSection, number>> = {};
    for (const s of LEARN_SECTIONS) {
      const y = offsets.current[s];
      if (y != null) out[s] = Math.max(0, Math.min(1, y / maxScroll));
    }
    return out;
  }, [maxScroll, offsetsVer]);
  const scrollLockUntilRef = useRef(0);
  const scrollTo = useCallback((s: LearnSection) => {
    const y = offsets.current[s];
    // 부드러운 스크롤이 중간 섹션을 지나가는 동안 onScroll이 activeSection을 덮어써 버튼이 깜빡이지 않도록 잠금
    scrollLockUntilRef.current = Date.now() + 700;
    if (y != null) scrollRef.current?.scrollTo({ y: Math.max(0, y - 8), animated: true });
    setActiveSection(s);
  }, []);
  const handleScrubRatio = useCallback((ratio: number) => {
    scrollLockUntilRef.current = 0;
    const y = Math.max(0, Math.min(maxScroll, ratio * maxScroll));
    scrollRef.current?.scrollTo({ y, animated: false });
    setScrollY(y);
    let cur: LearnSection = 'today';
    for (const s of LEARN_SECTIONS) if ((offsets.current[s] ?? Infinity) <= y + 24) cur = s;
    setActiveSection(prev => (prev === cur ? prev : cur));
  }, [maxScroll]);
  const onLayoutOf = (s: LearnSection) => (e: LayoutChangeEvent) => {
    const y = e.nativeEvent.layout.y;
    if (offsets.current[s] !== y) {
      offsets.current[s] = y;
      setOffsetsVer(v => v + 1);
    }
  };
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const rawY = e.nativeEvent.contentOffset.y;
    setScrollY(rawY);
    if (Date.now() < scrollLockUntilRef.current) return;
    const y = rawY + 24;
    let cur: LearnSection = 'today';
    for (const s of LEARN_SECTIONS) if ((offsets.current[s] ?? Infinity) <= y) cur = s;
    setActiveSection(prev => (prev === cur ? prev : cur));
  };
  const scrollToTop = useCallback(() => scrollRef.current?.scrollTo({ y: 0, animated: true }), []);
  return {
    scrollRef, activeSection, scrollY, dockH, setDockH, setContentH, setViewportH,
    scrollRatio, sectionRatios, scrollTo, handleScrubRatio, onLayoutOf, onScroll, scrollToTop,
  };
}
