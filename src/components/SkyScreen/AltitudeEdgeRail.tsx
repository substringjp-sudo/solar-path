/**
 * AltitudeEdgeRail.tsx — 모바일 화면 우측 가장자리 초슬림 세로 고도 레일 (지상 1.6m ↔ 위성 ↔ 우주).
 * 평상시 반투명 눈금·점만 보이며 드래그 시 불투명해지고 고도 배지를 표시, 짧은 탭(<6px)은 가장 가까운 앵커로 스냅합니다.
 */
import React, { useEffect, useRef, useState } from 'react';
import { PanResponder, StyleSheet, Text, View } from 'react-native';
import { useCelestialStore } from '../../store/useCelestialStore';
import { color, mono } from '../../theme/tokens';
import { clamp, clamp01 } from '../../utils/math';
import { roundEye, tToValue, valueToT, type DialRange } from '../../utils/scene/sandboxDials';
import { roundSpaceDist, type ViewStage } from '../../utils/scene/stageDialConfig';
import { hapticTick, hapticTickMajor } from '../../utils/ui/haptics';
import { L3, type Language } from '../../utils/ui/i18n';

export const T_GROUND_MAX = 0.45;
export const T_SAT_MAX = 0.72;
export const T_MAX = 1.0;

const RAIL_HEIGHT = 220;
const HIT_WIDTH = 32;
const TAP_MOVE_PX = 6;
const EMIT_THROTTLE_MS = 36;
const TRANSITION_COOLDOWN_MS = 320;

const GROUND_RANGE: DialRange = { min: 1.6, max: 300 };
const SAT_RANGE: DialRange = { min: 20, max: 200 };
const SPACE_RANGE: DialRange = { min: 1500, max: 40000 };

const ANCHORS = [0.0, T_GROUND_MAX, T_SAT_MAX, T_MAX] as const;
const MINOR_TICKS: readonly number[] = Array.from({ length: 15 }, (_, i) => (i + 1) / 16)
  .filter((t) => ANCHORS.every((a) => Math.abs(t - a) > 0.025));

const gestureBlock = (on: boolean) => useCelestialStore.getState().setGestureBlocked(on);

export interface AltitudeEdgeRailProps {
  language: Language;
  eyeH: number;
  onChangeEyeH: (nextM: number) => void;
  viewStage: ViewStage;
  satAltKm?: number;
  globeDistKm?: number;
  dockInset: number;
  onEnterSpace?: () => void;
  onEnterSpaceFromSatellite?: () => void;
  onLandToGround?: () => void;
  onSatelliteDial?: (patch: { altKm?: number }) => void;
  onGlobeDial?: (patch: { distKm?: number }) => void;
}

interface RailCallbackState {
  viewStage: ViewStage;
  stateT: number;
  onChangeEyeH: (nextM: number) => void;
  onEnterSpace?: () => void;
  onEnterSpaceFromSatellite?: () => void;
  onLandToGround?: () => void;
  onSatelliteDial?: (patch: { altKm?: number }) => void;
  onGlobeDial?: (patch: { distKm?: number }) => void;
}

interface RailTrackState {
  lastEmitMs: number;
  lastTransitionMs: number;
  lastTickStep: number;
  lastBand: ViewStage;
  crossed: { sat: boolean; space: boolean; land: boolean };
}

/** 현재 단계와 고도/거리에서 레일 진행도 t ∈ [0, 1] 를 계산합니다. */
export function progressFromState(
  viewStage: ViewStage,
  eyeH: number,
  satAltKm = 20,
  globeDistKm = 6000,
): number {
  if (viewStage === 'satellite') {
    return T_GROUND_MAX + valueToT(satAltKm, SAT_RANGE) * (T_SAT_MAX - T_GROUND_MAX);
  }
  if (viewStage === 'space') {
    return T_SAT_MAX + valueToT(globeDistKm, SPACE_RANGE) * (T_MAX - T_SAT_MAX);
  }
  return valueToT(eyeH, GROUND_RANGE) * T_GROUND_MAX;
}

/** 레일 진행도 t 에 대응하는 고도/단계 라벨을 생성합니다. */
export function labelForProgress(t: number, language: Language): string {
  const c = clamp01(t);
  if (c <= T_GROUND_MAX) {
    const m = roundEye(tToValue(c / T_GROUND_MAX, GROUND_RANGE));
    return m < 10 ? `${m.toFixed(1)}m` : `${Math.round(m)}m`;
  }
  if (c <= T_SAT_MAX) {
    const km = Math.round(tToValue((c - T_GROUND_MAX) / (T_SAT_MAX - T_GROUND_MAX), SAT_RANGE));
    return L3(language, `위성 ${km}km`, `Sat ${km}km`, `衛星 ${km}km`);
  }
  const km = roundSpaceDist(tToValue((c - T_SAT_MAX) / (T_MAX - T_SAT_MAX), SPACE_RANGE));
  return L3(language, `우주 ${km.toLocaleString('en-US')}km`, `Space ${km.toLocaleString('en-US')}km`, `宇宙 ${km.toLocaleString('en-US')}km`);
}

function nearestAnchor(t: number): number {
  let best: number = ANCHORS[0];
  let bestD = Infinity;
  for (const a of ANCHORS) {
    const d = Math.abs(t - a);
    if (d < bestD) { bestD = d; best = a; }
  }
  return best;
}

function bandOfT(t: number): ViewStage {
  return t <= T_GROUND_MAX ? 'ground' : t <= T_SAT_MAX ? 'satellite' : 'space';
}

function applyAltitudeTarget(rawT: number, isFinal: boolean, cb: RailCallbackState, st: RailTrackState): void {
  const t = clamp01(rawT);
  const now = Date.now();
  if (!isFinal && now - st.lastEmitMs < EMIT_THROTTLE_MS) return;
  st.lastEmitMs = now;

  const targetBand = bandOfT(t);
  if (targetBand !== st.lastBand) {
    hapticTickMajor();
    st.lastBand = targetBand;
  } else {
    const step = Math.round(t * 24);
    if (step !== st.lastTickStep) { st.lastTickStep = step; hapticTick(); }
  }

  const canTransition = isFinal || now - st.lastTransitionMs >= TRANSITION_COOLDOWN_MS;
  if (t <= T_GROUND_MAX) {
    if (cb.viewStage !== 'ground' && canTransition && !st.crossed.land) {
      st.crossed = { sat: false, space: false, land: true };
      st.lastTransitionMs = now;
      cb.onLandToGround?.();
    }
    cb.onChangeEyeH(roundEye(tToValue(t / T_GROUND_MAX, GROUND_RANGE)));
    return;
  }

  if (t <= T_SAT_MAX) {
    const altKm = Math.round(tToValue((t - T_GROUND_MAX) / (T_SAT_MAX - T_GROUND_MAX), SAT_RANGE));
    if (cb.viewStage === 'ground') {
      if (canTransition && !st.crossed.sat) {
        st.crossed = { sat: true, space: false, land: false };
        st.lastTransitionMs = now;
        cb.onEnterSpace?.();
      }
      return;
    }
    cb.onSatelliteDial?.({ altKm });
    return;
  }

  const distKm = roundSpaceDist(tToValue((t - T_SAT_MAX) / (T_MAX - T_SAT_MAX), SPACE_RANGE));
  if (cb.viewStage === 'ground' && canTransition && !st.crossed.space) {
    const needSat = !st.crossed.sat;
    st.crossed = { sat: true, space: true, land: false };
    st.lastTransitionMs = now;
    if (needSat) cb.onEnterSpace?.();
    cb.onEnterSpaceFromSatellite?.();
  } else if (cb.viewStage === 'satellite' && canTransition && !st.crossed.space) {
    st.crossed = { sat: true, space: true, land: false };
    st.lastTransitionMs = now;
    cb.onEnterSpaceFromSatellite?.();
  } else if (cb.viewStage === 'space') {
    cb.onGlobeDial?.({ distKm });
  }
}

export const AltitudeEdgeRail: React.FC<AltitudeEdgeRailProps> = ({
  language, eyeH, onChangeEyeH, viewStage, satAltKm = 20, globeDistKm = 6000, dockInset,
  onEnterSpace, onEnterSpaceFromSatellite, onLandToGround, onSatelliteDial, onGlobeDial,
}) => {
  const [dragging, setDragging] = useState(false);
  const [dragT, setDragT] = useState(0);
  const stateT = progressFromState(viewStage, eyeH, satAltKm, globeDistKm);
  const displayT = dragging ? dragT : stateT;

  const cbRef = useRef<RailCallbackState>({
    viewStage, stateT, onChangeEyeH, onEnterSpace, onEnterSpaceFromSatellite,
    onLandToGround, onSatelliteDial, onGlobeDial,
  });
  cbRef.current = {
    viewStage, stateT, onChangeEyeH, onEnterSpace, onEnterSpaceFromSatellite,
    onLandToGround, onSatelliteDial, onGlobeDial,
  };

  const grantYRef = useRef(0);
  const movedRef = useRef(false);
  const trackRef = useRef<RailTrackState>({
    lastEmitMs: 0, lastTransitionMs: 0, lastTickStep: -1, lastBand: viewStage,
    crossed: { sat: false, space: false, land: false },
  });

  useEffect(() => () => { gestureBlock(false); }, []);

  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (e) => {
      gestureBlock(true);
      const cb = cbRef.current;
      const rawY = e.nativeEvent.locationY;
      const startY = Number.isFinite(rawY) ? clamp(rawY, 0, RAIL_HEIGHT) : (1 - cb.stateT) * RAIL_HEIGHT;
      grantYRef.current = startY;
      movedRef.current = false;
      trackRef.current = {
        lastEmitMs: 0, lastTransitionMs: trackRef.current.lastTransitionMs, lastTickStep: -1,
        lastBand: bandOfT(cb.stateT),
        crossed: { sat: cb.viewStage !== 'ground', space: cb.viewStage === 'space', land: cb.viewStage === 'ground' },
      };
      setDragT(1 - clamp01(startY / RAIL_HEIGHT));
      setDragging(true);
    },
    onPanResponderMove: (_e, g) => {
      if (!movedRef.current && Math.hypot(g.dx, g.dy) >= TAP_MOVE_PX) movedRef.current = true;
      if (!movedRef.current) return;
      const nextT = 1 - clamp01((grantYRef.current + g.dy) / RAIL_HEIGHT);
      setDragT(nextT);
      applyAltitudeTarget(nextT, false, cbRef.current, trackRef.current);
    },
    onPanResponderRelease: (_e, g) => {
      gestureBlock(false);
      setDragging(false);
      const t = movedRef.current
        ? 1 - clamp01((grantYRef.current + g.dy) / RAIL_HEIGHT)
        : nearestAnchor(1 - clamp01(grantYRef.current / RAIL_HEIGHT));
      if (!movedRef.current) hapticTickMajor();
      applyAltitudeTarget(t, true, cbRef.current, trackRef.current);
    },
    onPanResponderTerminate: (_e, g) => {
      gestureBlock(false);
      setDragging(false);
      if (movedRef.current) {
        applyAltitudeTarget(1 - clamp01((grantYRef.current + g.dy) / RAIL_HEIGHT), true, cbRef.current, trackRef.current);
      }
    },
  })).current;

  const thumbY = (1 - clamp01(displayT)) * RAIL_HEIGHT;
  const badgeText = labelForProgress(displayT, language);

  return (
    <>
      <View
        {...pan.panHandlers}
        style={[styles.container, { bottom: dockInset + 72, opacity: dragging ? 0.95 : 0.42 }]}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={L3(language, '고도 레일', 'Altitude rail', '高度レール')}
        accessibilityValue={{ text: badgeText }}
      >
        <View pointerEvents="none" style={styles.railLayer}>
          <View style={styles.hairline} />
          {MINOR_TICKS.map((t, i) => <View key={i} style={[styles.minorTick, { top: (1 - t) * RAIL_HEIGHT - 0.5 }]} />)}
          {ANCHORS.map((t, i) => <View key={i} style={[styles.anchorTick, { top: (1 - t) * RAIL_HEIGHT - 0.75 }]} />)}
          <View style={[styles.thumb, dragging && styles.thumbActive, { top: thumbY - 4 }]} />
        </View>
      </View>
      {dragging && (
        <View
          pointerEvents="none"
          style={[styles.badgeOverlay, { bottom: dockInset + 72 }]}
        >
          <View style={[styles.badge, { top: clamp(thumbY - 12, 0, RAIL_HEIGHT - 24) }]}>
            <Text style={styles.badgeText} numberOfLines={1}>{badgeText}</Text>
          </View>
        </View>
      )}
    </>
  );
};

const styles = StyleSheet.create({
  container: { position: 'absolute', right: 0, width: HIT_WIDTH, height: RAIL_HEIGHT, zIndex: 18, overflow: 'visible' },
  railLayer: { ...StyleSheet.absoluteFillObject, overflow: 'visible' },
  hairline: { position: 'absolute', right: 4, top: 0, bottom: 0, width: 1, backgroundColor: 'rgba(241, 245, 249, 0.16)' },
  minorTick: { position: 'absolute', right: 4, width: 4, height: 1, backgroundColor: 'rgba(241, 245, 249, 0.48)' },
  anchorTick: { position: 'absolute', right: 4, width: 10, height: 1.5, backgroundColor: 'rgba(241, 245, 249, 0.92)' },
  thumb: {
    position: 'absolute', right: 2.5, width: 8, height: 8, borderRadius: 4, backgroundColor: color.accent,
    shadowColor: color.accent, shadowOffset: { width: 0, height: 0 }, shadowOpacity: 0.9, shadowRadius: 6, elevation: 4,
  },
  thumbActive: { right: 1.5, width: 10, height: 8, borderRadius: 4, shadowRadius: 9 },
  badgeOverlay: { position: 'absolute', left: 16, right: 28, height: RAIL_HEIGHT, zIndex: 18, alignItems: 'flex-end' },
  badge: {
    position: 'absolute', right: 0, height: 24, paddingHorizontal: 8, borderRadius: 4,
    backgroundColor: color.overlay, borderWidth: 1, borderColor: color.borderStrong, justifyContent: 'center', alignItems: 'center',
  },
  badgeText: { fontFamily: mono, fontSize: 11, fontWeight: '700', color: color.text, fontVariant: ['tabular-nums'] },
});
