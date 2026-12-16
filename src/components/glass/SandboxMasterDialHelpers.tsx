/** SandboxMasterDial 분할 조각 — 코드 그대로, 파일만 나눔. */
import React, { useEffect, useRef } from 'react';
import { Animated, Easing, Pressable, Text, View } from 'react-native';
import { Clock } from '../ui/icons';
import { DotIcon } from './pixelIcons';
import { ChamferBorder } from './ChamferBorder';
import { TileDitherFill, WatermarkDither } from './TileDitherFill';
import { RING } from '../../theme/glassTokens';
import { useGlassInk } from './useGlassTone';
import { DialTickItem, SandboxDialParam, TAB_ICON } from './SandboxMasterDialBase';
import { styles } from './SandboxMasterDialStyles';

/**
 * 위에서 내려다본 원통형 다이얼 투영:
 * 중심(u=0)에서는 간격이 넓고 선명하며, 양끝(|u|->1)으로 갈수록 원통 곡면을 따라 간격이 좁아지고 투명도가 크게 낮아집니다.
 */
export function projectCylinderTick(u: number, width: number): { x: number; scale: number; opacity: number } | null {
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

export function nearestStepIndex(steps: readonly number[], val: number): number {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < steps.length; i++) {
    const d = Math.abs(Math.log(Math.max(1e-6, val) / Math.max(1e-6, steps[i])));
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

export function buildDiscreteTicks(
  steps: readonly number[],
  curIdx: number,
  prefix: string,
  formatLabel: (val: number) => string,
  span = 5,
  majorStep = 3,
): DialTickItem[] {
  const out: DialTickItem[] = [];
  for (let sub = 0; sub <= (steps.length - 1) * 2; sub++) {
    const stepPos = sub / 2;
    const u = (stepPos - curIdx) / span;
    if (Math.abs(u) > 1.04) continue;
    const isStep = sub % 2 === 0;
    const idx = sub / 2;
    const isMajor = isStep && idx % majorStep === 0;
    out.push({
      key: `${prefix}${sub}`,
      u,
      kind: isMajor ? 'major' : isStep ? 'mid' : 'minor',
      label: isMajor ? formatLabel(steps[idx]) : undefined,
    });
  }
  return out;
}

export interface DialTabItem {
  id: SandboxDialParam;
  label: string;
  value: string;
  modified: boolean;
  disabled?: boolean;
}

/** 탭 하나: 선택 강조(opacity/transform)는 네이티브 드라이버로, 같은 모드 내 탭 선택 폭 변경만 부드럽게 보간합니다. */
export const DialTab: React.FC<{
  tab: DialTabItem;
  selected: boolean;
  disabled: boolean;
  targetW: number;
  fillW: number;
  staticOnly?: boolean;
  ink: ReturnType<typeof useGlassInk>;
  onPress?: () => void;
}> = React.memo(({ tab, selected, disabled, targetW, fillW, staticOnly = false, ink, onPress }) => {
  const sel = useRef(new Animated.Value(selected ? 1 : 0)).current;
  const widthAnim = useRef(new Animated.Value(targetW)).current;
  const prevTargetWRef = useRef(targetW);

  useEffect(() => {
    if (staticOnly) return;
    Animated.timing(sel, { toValue: selected ? 1 : 0, duration: 280, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
  }, [selected, sel, staticOnly]);

  useEffect(() => {
    if (staticOnly) return;
    if (prevTargetWRef.current === targetW) return;
    prevTargetWRef.current = targetW;
    Animated.timing(widthAnim, {
      toValue: targetW,
      duration: 280,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
  }, [targetW, widthAnim, staticOnly]);

  const Icon = TAB_ICON[tab.id] ?? Clock;
  const off = sel.interpolate({ inputRange: [0, 1], outputRange: [1, 0] });
  const mark = sel.interpolate({ inputRange: [0, 1], outputRange: [0.5, 1] });
  const markX = sel.interpolate({ inputRange: [0, 1], outputRange: [20, 0] });

  return (
    <Animated.View
      style={{
        width: staticOnly ? targetW : widthAnim,
        marginHorizontal: 1.5,
        overflow: 'hidden',
      }}
    >
      <Pressable
        testID={staticOnly ? undefined : `sb-dial-tab-${tab.id}`}
        disabled={disabled || staticOnly}
        onPress={onPress}
        accessibilityRole="tab"
        accessibilityState={{ selected, disabled }}
        style={[styles.paramTab, { width: '100%' }, disabled && { opacity: 0.35 }]}
      >
        <View style={[styles.tabRing, { width: '100%', backgroundColor: 'transparent' }]}>
          <ChamferBorder
            strokeWidth={0}
            color="transparent"
            fill={ink.flatBg}
          />
          <View style={styles.tabCore}>
            <View pointerEvents="none" style={styles.ditherClip}>
              <TileDitherFill sel={sel} tone={ink.accent} idle={ink.text} w={fillW} h={38} />
              <Animated.View pointerEvents="none" style={[styles.tabWatermark, { opacity: sel, transform: [{ translateX: markX }, { scale: mark }] }]}>
                <View style={{ width: 58, height: 58 }}>
                  <DotIcon Icon={Icon} size={58} color="rgba(255,255,255,0.34)" strokeWidth={1.6} />
                  <WatermarkDither tone={ink.accent} size={58} />
                </View>
              </Animated.View>
            </View>
            <Animated.View pointerEvents="none" style={[styles.tabLayer, { opacity: off }]}>
              <DotIcon Icon={Icon} size={13} color={tab.modified ? ink.accent : ink.icon} strokeWidth={RING.stroke} />
              <Text numberOfLines={1} style={[styles.paramValueSmall, { color: tab.modified ? ink.accent : ink.text }]}>{tab.value}</Text>
            </Animated.View>
            <Animated.View pointerEvents="none" style={[styles.tabLayer, styles.tabLayerSel, { opacity: sel }]}>
              <Text numberOfLines={1} style={[styles.paramLabel, styles.paramLabelActive, { color: ink.onAccent }]}>{tab.label}</Text>
              <Text numberOfLines={1} style={[styles.paramValue, styles.paramValueActive, { color: ink.onAccent }]}>{tab.value}</Text>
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

