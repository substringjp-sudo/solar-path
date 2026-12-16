/**
 * DockSheet.tsx — 접었다 펼치는 아래 막대(목업 "4차 b", 애플 카메라 참고). 계산은 `utils/dockStages.ts`(판정 verify-dock-stages.js).
 *
 * 맨 아래 고정부(`children`: 칩 · 시간 자 · 셔터 · 모드 줄) 위에 펼친 영역(`expanded`)을 얹습니다.
 * - 위로 올리면(`stage: 'mid' | 'full'`) 상세 설정(`expanded`)이 펼쳐집니다.
 * - 아래로 내리면(`collapsed: true`) 시간 스크롤(`ruler-track`)을 제외한 상·하단 컨트롤(항목 탭·칩·셔터·모드 줄)이 모두 사라지고
 *   시간 스크롤과 손잡이만 화면 맨 아래에 남아 화면을 넓게 쓸 수 있습니다.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, PanResponder, Platform, Pressable, StyleSheet, View, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import { dockExtraHeight, dragStage, tapNext, type DockStage } from '../../utils/ui/dockStages';
import { useCelestialStore } from '../../store/useCelestialStore';
import { L3 } from '../../utils/ui/i18n';
import { useGlassInk } from './useGlassTone';
import { GlassSurface } from './GlassSurface';
import { isRecentDrag, markDragEnd } from './dragGuard';
import type { GlassInk } from '../../theme/glassTokens';

type Lang = 'ko' | 'en' | 'ja';

interface Props {
  stage: DockStage;
  onStageChange: (s: DockStage) => void;
  language: Lang;
  /**
   * 펼친 영역(min 에서는 보이지 않음). 함수로 주면 쓸 수 있는 최대 높이(px)를 받아 그 안에 맞춰 그립니다.
   */
  expanded?: React.ReactNode | ((maxH: number) => React.ReactNode);
  /** 고정부: 칩 · 시간 자 · 셔터 · 모드 줄 */
  children: React.ReactNode;
  /** 화면 높이를 직접 넘길 때(하네스). 기본은 창 높이. */
  screenH?: number;
  /** mid 단계일 때 펼친 영역의 최대 높이. */
  midMaxH?: number;
  /** true 면 mid/full 구분 없이 콘텐츠 실제 높이(최대 fullExtra)까지 펼쳐 잘리지 않게 함. */
  fitContent?: boolean;
  /** true 면 손잡이와 펼침 영역을 숨기고 고정부만 둠. */
  hideHandle?: boolean;
  /** 고정부 + 손잡이 줄의 높이가 정해지거나 바뀔 때(px). */
  onFixedHeight?: (h: number) => void;
  /** 손잡이·고정부 드래그 시작/종료 알림. */
  onDraggingChange?: (dragging: boolean) => void;
}

/** 손잡이 줄 높이(px). */
const HANDLE_ROW_H = 28;
const USE_NATIVE_SHEET = Platform.OS !== 'web';
const DEFAULT_ABOVE_RULER_H = 44;
const DEFAULT_BELOW_RULER_H = 122;

export interface DockCollapseContextValue {
  /** 1 = 기본/펼침 상태에서 모든 컨트롤 표시, 0 = 아래로 내려 시간 스크롤만 남김 */
  collapseFadeOpacity: Animated.AnimatedInterpolation<number> | number;
  /** 시간 스크롤 위쪽(paramStrip 등)이 접힐 때 아래(시간 스크롤 쪽)로 살짝 함께 내려가는 변위 */
  aboveTranslateY: Animated.AnimatedInterpolation<number> | number;
  /** 현재 아래로 완전히 접힌(시간 스크롤 전용) 상태인지 여부 */
  collapsed: boolean;
  /** 시간 스크롤 위쪽(paramStrip / TimeRuler 상단 줄) 높이 보고 */
  reportAboveRulerH: (h: number) => void;
  /** 시간 스크롤 아래쪽(shutter-row + ModeStrip) 높이 보고 */
  reportBelowRulerH: (h: number) => void;
  /** 시간 스크롤 위쪽 추가 칩 줄(chips-row) 높이 보고 */
  reportChipsH: (h: number) => void;
}

export const DockCollapseContext = React.createContext<DockCollapseContextValue>({
  collapseFadeOpacity: 1,
  aboveTranslateY: 0,
  collapsed: false,
  reportAboveRulerH: () => {},
  reportBelowRulerH: () => {},
  reportChipsH: () => {},
});

const HANDLE_LABELS: Record<DockStage, [string, string, string]> = {
  min: ['펼치기', 'Expand', '広げる'],
  mid: ['더 펼치기', 'Expand more', 'さらに広げる'],
  full: ['접기', 'Collapse', '閉じる'],
};

/** 화면 전환 재마운트 시 하단 패널 높이가 270→실측값으로 툭 줄어드는 현상을 막기 위해 마지막 실측 높이를 기억합니다. */
let lastMeasuredFixedH = 232;
let lastMeasuredAboveH = DEFAULT_ABOVE_RULER_H;
let lastMeasuredBelowH = DEFAULT_BELOW_RULER_H;

const DockPlate: React.FC<{
  fixedH: number;
  hideHandle: boolean;
  sheetSpan: number;
  sheetTranslateY: Animated.AnimatedInterpolation<number>;
  anim: Animated.Value;
  ink: GlassInk;
  blurPaused: boolean;
  /** true 면 처음부터 불투명(뒤에 스크롤 본문이 있는 데이터 탭). false 면 펼칠수록 유리 → 불투명으로 섞임. */
  alwaysSolid: boolean;
}> = ({ fixedH, hideHandle, sheetSpan, sheetTranslateY, anim, blurPaused, alwaysSolid }) => (
  <Animated.View
    pointerEvents="none"
    style={[
      styles.dockPlate,
      USE_NATIVE_SHEET
        ? { height: fixedH + (hideHandle ? 0 : HANDLE_ROW_H) + (hideHandle ? 0 : sheetSpan), transform: hideHandle ? undefined : [{ translateY: sheetTranslateY }] }
        : { height: Animated.add(anim, fixedH + (hideHandle ? 0 : HANDLE_ROW_H)) },
    ]}
  >
    <GlassSurface blurred blurPaused={blurPaused} style={styles.dockPlateGlass} />
    {/* 겹침 규칙(ui-policy §1): 펼친 판 위에는 뒤 화면(나침반 띠 · 라벨 · 조이스틱)이 비치면 안 됩니다 — 펼칠수록 불투명 판이 덮임. */}
    <Animated.View
      pointerEvents="none"
      style={[
        StyleSheet.absoluteFill,
        { opacity: alwaysSolid ? 1 : anim.interpolate({ inputRange: [0, 48], outputRange: [0, 1], extrapolate: 'clamp' }) },
      ]}
    >
      <GlassSurface blurred solid style={styles.dockPlateGlass} />
    </Animated.View>
  </Animated.View>
);

export const DockSheet: React.FC<Props> = ({
  stage,
  onStageChange,
  language,
  expanded,
  children,
  screenH,
  midMaxH,
  fitContent = false,
  hideHandle = false,
  onFixedHeight,
  onDraggingChange,
}) => {
  const win = useWindowDimensions();
  const H = screenH ?? win.height;
  const ink = useGlassInk();
  const [fixedH, setFixedH] = useState(lastMeasuredFixedH);
  const [contentH, setContentH] = useState(0);
  const [collapsed, setCollapsed] = useState(false);
  const [chipsH, setChipsH] = useState(0);
  const [aboveRulerH, setAboveRulerH] = useState(lastMeasuredAboveH);
  const [belowRulerH, setBelowRulerH] = useState(lastMeasuredBelowH);
  const [isDragging, setIsDragging] = useState(false);

  const totalAboveH = Math.max(0, chipsH + aboveRulerH);
  const totalBelowH = Math.max(40, belowRulerH);
  const collapseSpan = Math.max(80, totalAboveH + totalBelowH);

  const rawExtra = dockExtraHeight(stage, H, fixedH + HANDLE_ROW_H);
  const fullExtra = dockExtraHeight('full', H, fixedH + HANDLE_ROW_H);

  let extra = rawExtra;
  if (collapsed && stage === 'min') {
    extra = -collapseSpan;
  } else if (!expanded) {
    extra = 0;
  } else if (stage !== 'min') {
    if (fitContent) {
      extra = contentH > 0 ? Math.min(fullExtra, contentH) : fullExtra;
    } else {
      if (contentH > 0) extra = Math.min(extra, contentH);
      if (stage === 'mid' && midMaxH != null && midMaxH > 0) extra = Math.min(extra, midMaxH);
    }
  }

  useEffect(() => {
    if (stage !== 'min' && collapsed) {
      setCollapsed(false);
    }
  }, [stage, collapsed]);

  // 닫혀 있을 때도 fullExtra 를 넘겨 내용 실제 높이를 미리 잼 (96px 로 잘려 드래그가 막히는 버그 방지)
  const panelMeasureMaxH = fitContent || stage === 'min' ? fullExtra : rawExtra;

  const anim = useRef(new Animated.Value(extra)).current;
  const animValRef = useRef(extra);
  const animTargetRef = useRef(extra);
  const draggingRef = useRef(false);
  const dragStartRef = useRef(extra);

  useEffect(() => {
    const id = anim.addListener(({ value }) => { animValRef.current = value; });
    return () => anim.removeListener(id);
  }, [anim]);

  useEffect(() => {
    if (draggingRef.current) return;
    if (Math.abs(extra - animTargetRef.current) < 0.5 && Math.abs(extra - animValRef.current) < 0.5) return;
    animTargetRef.current = extra;
    Animated.spring(anim, {
      toValue: extra,
      tension: 260,
      friction: 28,
      overshootClamping: true,
      useNativeDriver: USE_NATIVE_SHEET,
    }).start();
  }, [extra, anim]);

  useEffect(() => {
    const hWithHandle = fixedH + (hideHandle ? 0 : HANDLE_ROW_H);
    const effectiveH = collapsed ? Math.max(56, hWithHandle - collapseSpan) : hWithHandle;
    onFixedHeight?.(effectiveH);
  }, [fixedH, hideHandle, collapsed, collapseSpan, onFixedHeight]);

  const maxDrag = contentH > 0 ? Math.min(fullExtra, contentH) : fullExtra;
  const ref = useRef({ stage, collapsed, collapseSpan, onStageChange, onDraggingChange, extra, maxDrag, fitContent });
  ref.current = { stage, collapsed, collapseSpan, onStageChange, onDraggingChange, extra, maxDrag, fitContent };

  const springTo = (toValue: number) => {
    animTargetRef.current = toValue;
    Animated.spring(anim, {
      toValue,
      tension: 260,
      friction: 28,
      overshootClamping: true,
      useNativeDriver: USE_NATIVE_SHEET,
    }).start();
  };

  const makePan = (capture: boolean) => PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: capture ? undefined : (_, g) => Math.abs(g.dy) > 10 && Math.abs(g.dy) > Math.abs(g.dx) * 1.4,
    onMoveShouldSetPanResponderCapture: capture
      ? (_, g) => Math.abs(g.dy) > 6 && Math.abs(g.dy) > Math.abs(g.dx) * 1.2
      : (_, g) => Math.abs(g.dy) > 14 && Math.abs(g.dy) > Math.abs(g.dx) * 1.6 && Math.abs(g.dx) < 10,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => {
      draggingRef.current = true;
      setIsDragging(true);
      dragStartRef.current = animValRef.current;
      anim.stopAnimation();
      useCelestialStore.getState().setGestureBlocked(true);
      ref.current.onDraggingChange?.(true);
    },
    onPanResponderMove: (_, g) => {
      const lo = -ref.current.collapseSpan;
      const hi = ref.current.maxDrag;
      const clamped = Math.max(lo, Math.min(hi, dragStartRef.current - g.dy));
      anim.setValue(clamped);
    },
    onPanResponderRelease: (_, g) => {
      draggingRef.current = false;
      setIsDragging(false);
      useCelestialStore.getState().setGestureBlocked(false);
      ref.current.onDraggingChange?.(false);
      markDragEnd();
      const vy = g.vy * 1000;
      const cur = ref.current;
      const val = animValRef.current;

      // 1) 이미 축소(시간 스크롤 전용) 상태였을 때 위로 올리는 제스처
      if (cur.collapsed) {
        const pullUp = -g.dy;
        const fastUp = vy <= -450;
        const farUp = pullUp >= cur.collapseSpan + 70 || vy <= -1800 || val >= Math.min(90, cur.maxDrag * 0.45);
        if (farUp && cur.maxDrag > 0) {
          setCollapsed(false);
          const nextStage: DockStage = cur.fitContent ? 'full' : 'mid';
          if (nextStage !== cur.stage) cur.onStageChange(nextStage);
          else springTo(cur.maxDrag);
          return;
        }
        if (pullUp >= 26 || fastUp || val > -cur.collapseSpan * 0.65) {
          setCollapsed(false);
          if (cur.stage !== 'min') cur.onStageChange('min');
          else springTo(0);
          return;
        }
        springTo(-cur.collapseSpan);
        return;
      }

      // 2) 기본(min) 상태에서 아래로 내리는 제스처 → 시간 스크롤만 남기고 축소
      if (cur.stage === 'min' && (g.dy >= 30 || vy >= 500 || val <= -cur.collapseSpan * 0.32)) {
        if (val < 0 || g.dy > 0) {
          setCollapsed(true);
          springTo(-cur.collapseSpan);
          return;
        }
      }

      // 3) 펼침(mid/full) 또는 기본(min) 상태에서 위·아래 단계 전환
      let next = dragStage(cur.stage, g.dy, vy);
      if (cur.fitContent) {
        if (next !== 'min') {
          next = 'full';
        } else if (cur.stage === 'min' && cur.maxDrag > 0 && val >= Math.min(90, cur.maxDrag * 0.45)) {
          next = 'full';
        }
      }
      if (cur.stage !== 'min' && next === 'min' && val <= -cur.collapseSpan * 0.45) {
        setCollapsed(true);
        cur.onStageChange('min');
        springTo(-cur.collapseSpan);
        return;
      }
      if (next !== cur.stage) {
        cur.onStageChange(next);
      } else {
        springTo(cur.extra);
      }
    },
    onPanResponderTerminate: () => {
      draggingRef.current = false;
      setIsDragging(false);
      useCelestialStore.getState().setGestureBlocked(false);
      ref.current.onDraggingChange?.(false);
      markDragEnd();
      springTo(ref.current.extra);
    },
  });
  const pan = useMemo(() => makePan(false), [anim]);
  const handlePan = useMemo(() => makePan(true), [anim]);

  const dimRange = Math.max(120, maxDrag);
  const dimOpacity = anim.interpolate({
    inputRange: [-collapseSpan, 0, dimRange],
    outputRange: [0, 0, 0.48],
    extrapolate: 'clamp',
  });
  const contentOpacity = anim.interpolate({
    inputRange: [-collapseSpan, 0, 16],
    outputRange: [0, 0, 1],
    extrapolate: 'clamp',
  });
  // 네이티브 전용: 높이 대신 Y축 이동(translateY)으로 UI 스레드에서 60fps 구동
  const sheetSpan = Math.max(1, maxDrag);
  const sheetTranslateY = anim.interpolate({
    inputRange: [-collapseSpan, 0, sheetSpan],
    outputRange: [sheetSpan + collapseSpan, sheetSpan, 0],
    extrapolate: 'clamp',
  });
  const handleTranslateY = anim.interpolate({
    inputRange: [-collapseSpan, 0, sheetSpan],
    outputRange: [collapseSpan, 0, -sheetSpan],
    extrapolate: 'clamp',
  });
  const fixedTranslateY = anim.interpolate({
    inputRange: [-collapseSpan, 0, sheetSpan],
    outputRange: [totalBelowH, 0, 0],
    extrapolate: 'clamp',
  });
  const collapseFadeOpacity = anim.interpolate({
    inputRange: [-collapseSpan, -collapseSpan * 0.25, 0, sheetSpan],
    outputRange: [0, 0, 1, 1],
    extrapolate: 'clamp',
  });
  const aboveTranslateY = anim.interpolate({
    inputRange: [-collapseSpan, 0, sheetSpan],
    outputRange: [Math.min(18, totalAboveH * 0.4), 0, 0],
    extrapolate: 'clamp',
  });

  const reportAboveRulerH = useMemo(
    () => (h: number) => {
      const v = Math.round(h);
      if (v > 0) {
        lastMeasuredAboveH = v;
        setAboveRulerH(prev => (Math.abs(prev - v) > 1 ? v : prev));
      }
    },
    [],
  );
  const reportBelowRulerH = useMemo(
    () => (h: number) => {
      const v = Math.round(h);
      if (v > 0) {
        lastMeasuredBelowH = v;
        setBelowRulerH(prev => (Math.abs(prev - v) > 1 ? v : prev));
      }
    },
    [],
  );
  const reportChipsH = useMemo(
    () => (h: number) => {
      const v = Math.max(0, Math.round(h));
      setChipsH(prev => (Math.abs(prev - v) > 1 ? v : prev));
    },
    [],
  );

  const collapseCtx = useMemo<DockCollapseContextValue>(
    () => ({
      collapseFadeOpacity,
      aboveTranslateY,
      collapsed,
      reportAboveRulerH,
      reportBelowRulerH,
      reportChipsH,
    }),
    [collapseFadeOpacity, aboveTranslateY, collapsed, reportAboveRulerH, reportBelowRulerH, reportChipsH],
  );

  const [ko, en, ja] = collapsed
    ? ['패널 펼치기', 'Restore panel', 'パネルを戻す']
    : HANDLE_LABELS[stage];
  const onHandlePress = () => {
    if (isRecentDrag()) return;
    if (collapsed) {
      setCollapsed(false);
      springTo(0);
      return;
    }
    if (fitContent) {
      onStageChange(stage === 'min' ? 'full' : 'min');
    } else {
      onStageChange(tapNext(stage));
    }
  };

  return (
    <DockCollapseContext.Provider value={collapseCtx}>
      {!hideHandle && (
        <Animated.View pointerEvents="none" style={[styles.backdropDim, { opacity: dimOpacity }]} />
      )}
      <View testID="dock" pointerEvents="box-none" style={styles.dock}>
        <DockPlate fixedH={fixedH} hideHandle={hideHandle} sheetSpan={sheetSpan} sheetTranslateY={sheetTranslateY} anim={anim} ink={ink} blurPaused={isDragging} alwaysSolid={hideHandle} />
        {!hideHandle && (
          USE_NATIVE_SHEET ? (
            <>
              <Animated.View
                pointerEvents="box-none"
                style={[
                  styles.nativeHandleFloating,
                  { bottom: fixedH, transform: [{ translateY: handleTranslateY }] },
                ]}
                {...handlePan.panHandlers}
              >
                <Pressable
                  testID="dock-handle"
                  accessibilityRole="button"
                  accessibilityLabel={L3(language, ko, en, ja)}
                  aria-expanded={stage !== 'min' && !collapsed}
                  onPress={onHandlePress}
                  hitSlop={{ top: 8, bottom: 8 }}
                  style={styles.handleHit}
                >
                  <View style={[styles.handle, { backgroundColor: `rgba(${ink.lineRGB.map(Math.round).join(',')},0.45)` }]} />
                </Pressable>
              </Animated.View>
              <View
                pointerEvents="box-none"
                style={[styles.nativeClip, { bottom: fixedH, height: sheetSpan }]}
              >
                <Animated.View
                  testID="dock-expanded"
                  pointerEvents={stage === 'min' || collapsed ? 'none' : 'auto'}
                  style={[
                    styles.nativeExpandedSheet,
                    {
                      maxHeight: fullExtra > 0 ? fullExtra : undefined,
                      opacity: contentOpacity,
                      transform: [{ translateY: sheetTranslateY }],
                    },
                  ]}
                  onLayout={(e: LayoutChangeEvent) => {
                    const h = Math.ceil(e.nativeEvent.layout.height);
                    if (h > 0 && Math.abs(h - contentH) > 1) setContentH(h);
                  }}
                >
                  {typeof expanded === 'function' ? expanded(panelMeasureMaxH) : expanded}
                </Animated.View>
              </View>
            </>
          ) : (
            <>
              <View {...handlePan.panHandlers}>
                <Pressable
                  testID="dock-handle"
                  accessibilityRole="button"
                  accessibilityLabel={L3(language, ko, en, ja)}
                  aria-expanded={stage !== 'min' && !collapsed}
                  onPress={onHandlePress}
                  hitSlop={{ top: 8, bottom: 8 }}
                  style={styles.handleHit}
                >
                  <View style={[styles.handle, { backgroundColor: `rgba(${ink.lineRGB.map(Math.round).join(',')},0.45)` }]} />
                </Pressable>
              </View>
              <Animated.View
                testID="dock-expanded"
                style={[styles.expanded, { height: anim, opacity: contentOpacity }]}
                pointerEvents={stage === 'min' || collapsed ? 'none' : 'auto'}
              >
                <View
                  style={[styles.expandedMeasure, { maxHeight: fullExtra > 0 ? fullExtra : undefined }]}
                  onLayout={(e: LayoutChangeEvent) => {
                    const h = Math.ceil(e.nativeEvent.layout.height);
                    if (h > 0 && Math.abs(h - contentH) > 1) setContentH(h);
                  }}
                >
                  {typeof expanded === 'function' ? expanded(panelMeasureMaxH) : expanded}
                </View>
              </Animated.View>
            </>
          )
        )}
        <Animated.View
          testID="dock-fixed"
          onLayout={(e: LayoutChangeEvent) => {
            const h = Math.round(e.nativeEvent.layout.height);
            if (h > 0) lastMeasuredFixedH = h;
            if (h !== fixedH) setFixedH(h);
          }}
          style={[
            styles.fixed,
            USE_NATIVE_SHEET ? { transform: [{ translateY: fixedTranslateY }] } : null,
          ]}
          {...(hideHandle ? {} : pan.panHandlers)}
        >
          {children}
        </Animated.View>
      </View>
    </DockCollapseContext.Provider>
  );
};

const styles = StyleSheet.create({
  backdropDim: { ...StyleSheet.absoluteFillObject, backgroundColor: '#000' },
  dock: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingTop: 40 },
  handleHit: { alignSelf: 'center', minHeight: HANDLE_ROW_H, minWidth: 80, alignItems: 'center', justifyContent: 'center' },
  dockPlate: { position: 'absolute', left: 0, right: 0, bottom: 0, overflow: 'hidden', borderTopLeftRadius: 0, borderTopRightRadius: 0 },
  dockPlateGlass: { ...StyleSheet.absoluteFillObject, borderWidth: 0, borderRadius: 0 },
  handle: { width: 36, height: 5, borderRadius: 0, backgroundColor: 'rgba(255,255,255,0.45)' },
  expanded: { overflow: 'hidden', position: 'relative' },
  expandedMeasure: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  nativeHandleFloating: { position: 'absolute', left: 0, right: 0, zIndex: 5 },
  nativeClip: { position: 'absolute', left: 0, right: 0, overflow: 'hidden', justifyContent: 'flex-start' },
  nativeExpandedSheet: { width: '100%' },
  // Android 제스처 내비게이션의 하단 막대(앱 전환 밀기)와 모드 막대가 겹치지 않게 아래 여백을 더 둡니다.
  fixed: { paddingBottom: Platform.OS === 'android' ? 16 : 4, gap: 2 },
});
