/**
 * ModeStrip.tsx — 셔터 아래 모드 줄(목업 "5차: 모드 줄"). 가운데 글자가 지금 모드이고 양옆은 멀수록 투명합니다.
 * 좌우로 밀면 한 칸씩(세게 밀면 두 칸) 붙고, 글자를 눌러도 그 모드로 갑니다. 하늘 쪽에서 카메라 쪽으로 가면 사진에 내립니다(`utils/modeStrip.ts`, 판정 verify-mode-strip.js).
 * 밀기는 이 줄에서만 받습니다 — 화면 가운데 드래그는 3D 하늘 회전입니다.
 *
 * 모드를 실제로 바꾸는 일(가이드 걸기 포함)은 바깥이 합니다(`onPick` 으로 받은 모드를 `switchMode` 에 넘김).
 */
import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, PanResponder, Pressable, StyleSheet, Text, View, type LayoutChangeEvent, Platform } from 'react-native';
import { color as DARK } from '../../theme/tokens';
import { TEXT } from '../../theme/glassTokens';
import { dragMode, modeName, pickMode, stripLayout, type AppMode } from '../../utils/ui/modeStrip';
import { L3 } from '../../utils/ui/i18n';
import { glassTextShadow } from './GlassSurface';
import { useGlassInk } from './useGlassTone';
import { markDragEnd } from './dragGuard';

type Lang = 'ko' | 'en' | 'ja';

interface Props {
  mode: AppMode;
  modes: readonly AppMode[];
  language: Lang;
  onPick: (mode: AppMode) => void;
}

const ITEM_W = 84;
const H = 44;
/** 터치 영역을 위로 넓히는 양(px). 도크의 칸 사이 간격(10)을 넘지 않게 — 위의 셔터 줄을 가리지 않습니다. */
const TOUCH_EXTEND = 10;

let lastGlobalMode: AppMode | null = null;
let lastSlideDir: -1 | 0 | 1 = 0;

/** 마지막 모드 이동 방향(+1: 오른쪽 모드, -1: 왼쪽 모드) — 상단 UI 연동 슬라이드에 사용 */
export const getLastModeSlideDir = (): -1 | 0 | 1 => lastSlideDir;
export const recordModeTransition = (from: AppMode | null, to: AppMode, list: readonly AppMode[]): -1 | 0 | 1 => {
  if (!from || from === to) return 0;
  const a = list.indexOf(from);
  const b = list.indexOf(to);
  if (a < 0 || b < 0 || a === b) return 0;
  lastSlideDir = b > a ? 1 : -1;
  return lastSlideDir;
};

export const ModeStrip: React.FC<Props> = ({ mode, modes, language, onPick }) => {
  const [width, setWidth] = useState(390);
  const slideAnim = useRef(new Animated.Value(0)).current;
  const dragAnim = useRef(new Animated.Value(0)).current;
  const dragValRef = useRef(0);
  const prevModeRef = useRef<AppMode | null>(lastGlobalMode);
  const translateX = useMemo(() => Animated.add(slideAnim, dragAnim), [slideAnim, dragAnim]);

  useLayoutEffect(() => {
    const prev = prevModeRef.current;
    prevModeRef.current = mode;
    lastGlobalMode = mode;
    if (prev && prev !== mode) {
      const prevIdx = modes.indexOf(prev);
      const curIdx = modes.indexOf(mode);
      if (prevIdx >= 0 && curIdx >= 0 && prevIdx !== curIdx) {
        recordModeTransition(prev, mode, modes);
        const startOffset = (curIdx - prevIdx) * ITEM_W + dragValRef.current;
        dragValRef.current = 0;
        dragAnim.setValue(0);
        slideAnim.setValue(startOffset);
        Animated.timing(slideAnim, {
          toValue: 0,
          duration: 380,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: Platform.OS !== 'web',
        }).start();
        return;
      }
    }
    dragValRef.current = 0;
    dragAnim.setValue(0);
  }, [mode, modes, slideAnim, dragAnim]);

  const ref = useRef({ mode, modes, onPick });
  ref.current = { mode, modes, onPick };
  const stripRef = useRef<View>(null);
  const stripPageXRef = useRef<number | null>(null);
  const widthRef = useRef(width);
  widthRef.current = width;
  /** 이 모드 줄 자체의 드래그가 끝난 시각(ms). 다른 슬라이더(시간 자·독 시트)의 드래그 직후 탭이 무시되지 않도록 분리합니다. */
  const lastStripDragEndRef = useRef(0);

  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    // 탭 중 미세한 손가락 흔들림(16px 미만)이 드래그로 가로채여 onPress가 취소되지 않도록 임계값을 넉넉히 둡니다.
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 16 && Math.abs(g.dx) > Math.abs(g.dy) * 1.2,
    onPanResponderTerminationRequest: () => false,
    onPanResponderMove: (_, g) => {
      const clamped = Math.max(-ITEM_W * 1.5, Math.min(ITEM_W * 1.5, g.dx));
      dragValRef.current = clamped;
      dragAnim.setValue(clamped);
    },
    onPanResponderRelease: (_, g) => {
      if (Math.abs(g.dx) >= 16) {
        lastStripDragEndRef.current = Date.now();
        markDragEnd();
      }
      const cur = ref.current;
      let next = dragMode(cur.modes, cur.mode, g.dx, g.vx * 1000);
      // 16~39px 사이의 애매한 끌림은 스와이프 기준(40px)에 못 미치므로 시작 위치가 다른 모드 위였으면 탭으로 처리합니다.
      if (next === cur.mode && Math.abs(g.dx) < 28 && stripPageXRef.current !== null) {
        const localX = g.x0 - stripPageXRef.current;
        const hit = stripLayout(cur.modes, cur.mode, widthRef.current, ITEM_W).find(
          it => it.visible && Math.abs(localX - it.x) <= ITEM_W * 0.5,
        );
        if (hit && hit.mode !== cur.mode) {
          next = pickMode(cur.modes, cur.mode, hit.mode);
        }
      }
      if (next !== cur.mode) {
        cur.onPick(next);
        // 탭이나 오버레이 전환(예: 데이터 ↔ 시뮬레이션, 시뮬레이션 → 카메라)처럼 이 인스턴스의 mode prop 자체가
        // 바뀌지 않는 경우에도 다음 프레임에 dragAnim 을 0 으로 되돌려 줄이 밀린 채로 굳지 않게 합니다.
        requestAnimationFrame(() => {
          if (dragValRef.current !== 0) {
            dragValRef.current = 0;
            Animated.timing(dragAnim, {
              toValue: 0,
              duration: 260,
              easing: Easing.out(Easing.cubic),
              useNativeDriver: Platform.OS !== 'web',
            }).start();
          }
        });
      } else {
        dragValRef.current = 0;
        Animated.timing(dragAnim, {
          toValue: 0,
          duration: 260,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: Platform.OS !== 'web',
        }).start();
      }
    },
    onPanResponderTerminate: () => {
      if (Math.abs(dragValRef.current) >= 12) {
        lastStripDragEndRef.current = Date.now();
        markDragEnd();
      }
      dragValRef.current = 0;
      Animated.timing(dragAnim, {
        toValue: 0,
        duration: 260,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: Platform.OS !== 'web',
      }).start();
    },
  }), [dragAnim]);

  const ink = useGlassInk();
  const items = stripLayout(modes, mode, width, ITEM_W);
  return (
    // overflow: 'hidden' 경계가 위쪽 TOUCH_EXTEND hitSlop을 자르지 않도록 strip 자체가 상단 여백을 포함합니다.
    <View
      ref={stripRef}
      {...pan.panHandlers}
      testID="mode-strip"
      accessibilityRole="tablist"
      accessibilityLabel={L3(language, '모드, 좌우로 밀거나 눌러 바꾸기', 'Mode, swipe sideways or tap', 'モード、左右にスワイプまたはタップ')}
      onLayout={(e: LayoutChangeEvent) => {
        setWidth(Math.round(e.nativeEvent.layout.width) || 390);
        stripRef.current?.measureInWindow((x) => {
          if (Number.isFinite(x)) stripPageXRef.current = x;
        });
      }}
      style={styles.strip}
    >
      <Animated.View pointerEvents="box-none" style={[styles.itemsLayer, { transform: [{ translateX }] }]}>
        {items.map(i => {
          const on = i.mode === mode;
          return (
            <Pressable
              key={i.mode}
              testID={`mode-${i.mode}`}
              accessibilityRole="tab"
              aria-selected={on}
              hitSlop={{ top: TOUCH_EXTEND, bottom: 8, left: 4, right: 4 }}
              pressRetentionOffset={{ top: 16, bottom: 16, left: 16, right: 16 }}
              onPress={() => {
                if (Date.now() - lastStripDragEndRef.current < 180) return;
                const cur = ref.current;
                const t = pickMode(cur.modes, cur.mode, i.mode);
                if (t !== cur.mode) cur.onPick(t);
              }}
              style={[styles.item, { left: i.x - ITEM_W / 2, opacity: i.visible ? i.opacity : 0.12 }]}
            >
              <Text style={[styles.label, { fontWeight: on ? '600' : '400', color: ink.text }, glassTextShadow, { textShadowColor: ink.shadow.color }]}>{modeName(i.mode, language)}</Text>
            </Pressable>
          );
        })}
      </Animated.View>
      <View pointerEvents="none" style={[styles.dot, { left: width / 2 - 2 }]} />
    </View>
  );
};

const styles = StyleSheet.create({
  strip: { height: H + TOUCH_EXTEND, paddingTop: TOUCH_EXTEND, marginTop: -TOUCH_EXTEND, alignSelf: 'stretch', overflow: 'hidden' },
  itemsLayer: { position: 'absolute', left: 0, right: 0, top: TOUCH_EXTEND, bottom: 0 },
  item: { position: 'absolute', top: 0, width: ITEM_W, height: H, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: 11, letterSpacing: 0.3, color: TEXT },
  dot: { position: 'absolute', bottom: 3, width: 4, height: 4, borderRadius: 2, backgroundColor: DARK.accent },
});
