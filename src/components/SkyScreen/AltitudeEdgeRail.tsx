/**
 * AltitudeEdgeRail.tsx — 모바일 화면 우측 가장자리 초슬림 세로 고도 레일 (지상 1.6m ↔ 위성 ↔ 우주).
 * 평상시 반투명 눈금·점만 보이며 드래그 시 불투명해지고 고도 배지를 표시, 짧은 탭(<6px)은 가장 가까운 앵커로 스냅합니다.
 */
import React, { useEffect, useRef, useState } from 'react';
import { PanResponder, Platform, StyleSheet, Text, View } from 'react-native';
import { useCelestialStore } from '../../store/useCelestialStore';
import { color, mono } from '../../theme/tokens';
import { clamp, clamp01 } from '../../utils/math';
import { EYE_PITCH_LOCK_M } from '../../utils/navigation/zoomContinuum';
import { EYE_RANGE, roundEye, tToValue, valueToT, type DialRange } from '../../utils/scene/sandboxDials';
import { roundSpaceDist, type ViewStage } from '../../utils/scene/stageDialConfig';
import { hapticTick, hapticTickMajor } from '../../utils/ui/haptics';
import { L3, type Language } from '../../utils/ui/i18n';

export const T_GROUND_LOCK = 0.36;
export const T_GROUND_MAX = 0.48;
export const T_SAT_MAX = 0.74;
export const T_MAX = 1.0;

const RAIL_HEIGHT = 220;
const HIT_WIDTH = 36;
const BAND_GAP_PX = 2;
const TAP_MOVE_PX = 6;
const EMIT_THROTTLE_MS = 36;
const TRANSITION_COOLDOWN_MS = 320;

const GROUND_FREE_RANGE: DialRange = { min: EYE_RANGE.min, max: EYE_PITCH_LOCK_M };
const GROUND_LOCK_RANGE: DialRange = { min: EYE_PITCH_LOCK_M, max: EYE_RANGE.max };
export const SAT_RANGE: DialRange = { min: 20, max: 200 };
export const SPACE_RANGE: DialRange = { min: 1500, max: 40000 };

export type ZoneId = 'ground' | 'lock' | 'satellite' | 'space';

export interface RailZone {
  id: ZoneId;
  tStart: number;
  tEnd: number;
  barColor: string;
  labelColor: string;
  label: (lang: Language) => string;
}

export const RAIL_ZONES: readonly RailZone[] = [
  {
    id: 'ground',
    tStart: 0.0,
    tEnd: T_GROUND_LOCK,
    barColor: 'rgba(226, 232, 240, 0.58)',
    labelColor: 'rgba(241, 245, 249, 0.92)',
    label: (lang) => L3(lang, '지상', 'Ground', '地上'),
  },
  {
    id: 'lock',
    tStart: T_GROUND_LOCK,
    tEnd: T_GROUND_MAX,
    barColor: 'rgba(248, 113, 113, 0.88)',
    labelColor: '#FCA5A5',
    label: (lang) => L3(lang, '상승', 'Lock', '上昇'),
  },
  {
    id: 'satellite',
    tStart: T_GROUND_MAX,
    tEnd: T_SAT_MAX,
    barColor: 'rgba(56, 189, 248, 0.85)',
    labelColor: '#7DD3FC',
    label: (lang) => L3(lang, '위성', 'Sat', '衛星'),
  },
  {
    id: 'space',
    tStart: T_SAT_MAX,
    tEnd: T_MAX,
    barColor: 'rgba(251, 191, 36, 0.82)',
    labelColor: '#FCD34D',
    label: (lang) => L3(lang, '우주', 'Space', '宇宙'),
  },
] as const;

const ANCHORS = [0.0, T_GROUND_LOCK, T_GROUND_MAX, T_SAT_MAX, T_MAX] as const;
const MINOR_TICKS: readonly number[] = [
  0.09, 0.18, 0.27,
  0.42,
  0.545, 0.61, 0.675,
  0.805, 0.87, 0.935,
];

function groundEyeToT(eyeM: number): number {
  if (eyeM <= EYE_PITCH_LOCK_M) {
    return valueToT(eyeM, GROUND_FREE_RANGE) * T_GROUND_LOCK;
  }
  return T_GROUND_LOCK + valueToT(eyeM, GROUND_LOCK_RANGE) * (T_GROUND_MAX - T_GROUND_LOCK);
}

export function tToGroundEye(t: number): number {
  if (t <= T_GROUND_LOCK) {
    return roundEye(tToValue(t / T_GROUND_LOCK, GROUND_FREE_RANGE));
  }
  const u = (t - T_GROUND_LOCK) / (T_GROUND_MAX - T_GROUND_LOCK);
  return roundEye(tToValue(u, GROUND_LOCK_RANGE));
}

export function zoneOfT(t: number): ZoneId {
  if (t < T_GROUND_LOCK) return 'ground';
  if (t <= T_GROUND_MAX) return 'lock';
  if (t <= T_SAT_MAX) return 'satellite';
  return 'space';
}

const gestureBlock = (on: boolean) => useCelestialStore.getState().setGestureBlocked(on);
const setLockBorder = (on: boolean) => useCelestialStore.getState().setAltitudeLockBorder(on);

type DetentGate = null | 'ground300' | 'sat200';

export interface AltitudeEdgeRailProps {
  language: Language;
  eyeH: number;
  /** final=false 는 끄는 중(3D 만 바로 반영) */
  onChangeEyeH: (nextM: number, final: boolean) => void;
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
  eyeH: number;
  stateT: number;
  /** final=false 는 끄는 중(3D 만 바로 반영) */
  onChangeEyeH: (nextM: number, final: boolean) => void;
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
  /** 이번 제스처 시작 시점에 이미 해당 경계에서 한 번 걸렸는지 여부. */
  allowPastGround300: boolean;
  allowPastSat200: boolean;
  /** 이번 제스처 중 경계에 새로 걸린 상태(다음 제스처에서 해제·빨간 테두리 진입). */
  caughtGate: DetentGate;
  /** 현재 빨간 테두리가 켜진 상태인지. */
  lockActive: boolean;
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
  return groundEyeToT(eyeH);
}

/** 레일 진행도 t 에 대응하는 고도/단계 라벨을 생성합니다. */
export function labelForProgress(t: number, language: Language): string {
  const c = clamp01(t);
  if (c <= T_GROUND_MAX) {
    const m = tToGroundEye(c);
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

function applyDetentClamp(
  rawT: number,
  cb: RailCallbackState,
  st: RailTrackState,
): { t: number; gate: DetentGate; lockActive: boolean } {
  const clamped = clamp01(rawT);

  // 지상 → 300m 초과 구간 진입 시 한 번 걸리게 처리
  if (cb.viewStage === 'ground') {
    if (clamped > T_GROUND_LOCK + 0.004) {
      if (!st.allowPastGround300) {
        if (st.caughtGate !== 'ground300') {
          hapticTickMajor();
          st.caughtGate = 'ground300';
        }
        return { t: T_GROUND_LOCK, gate: 'ground300', lockActive: false };
      }
      return { t: clamped, gate: null, lockActive: true };
    }
    if (clamped < T_GROUND_LOCK - 0.01) {
      st.caughtGate = null;
      st.allowPastGround300 = false;
    }
    return { t: clamped, gate: st.caughtGate === 'ground300' ? 'ground300' : null, lockActive: false };
  }

  // 위성 → 우주(지구본) 경계(200km)에서 한 번 걸리게 처리
  if (cb.viewStage === 'satellite') {
    if (clamped > T_SAT_MAX + 0.004) {
      if (!st.allowPastSat200) {
        if (st.caughtGate !== 'sat200') {
          hapticTickMajor();
          st.caughtGate = 'sat200';
        }
        return { t: T_SAT_MAX, gate: 'sat200', lockActive: false };
      }
      return { t: clamped, gate: null, lockActive: true };
    }
    if (clamped < T_SAT_MAX - 0.02) {
      st.caughtGate = null;
      st.allowPastSat200 = false;
    }
    return { t: clamped, gate: st.caughtGate === 'sat200' ? 'sat200' : null, lockActive: false };
  }

  return { t: clamped, gate: null, lockActive: false };
}

function applyAltitudeTarget(
  rawT: number,
  isFinal: boolean,
  cb: RailCallbackState,
  st: RailTrackState,
): { t: number; gate: DetentGate; lockActive: boolean } {
  const gated = applyDetentClamp(rawT, cb, st);
  const t = gated.t;
  const now = Date.now();
  if (!isFinal && now - st.lastEmitMs < EMIT_THROTTLE_MS) {
    if (st.lockActive !== gated.lockActive) {
      st.lockActive = gated.lockActive;
      setLockBorder(gated.lockActive);
    }
    return gated;
  }
  st.lastEmitMs = now;

  if (st.lockActive !== gated.lockActive) {
    st.lockActive = gated.lockActive;
    setLockBorder(gated.lockActive);
  }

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
    cb.onChangeEyeH(tToGroundEye(t), isFinal);
    return gated;
  }

  if (t <= T_SAT_MAX) {
    const altKm = Math.round(tToValue((t - T_GROUND_MAX) / (T_SAT_MAX - T_GROUND_MAX), SAT_RANGE));
    if (cb.viewStage === 'ground') {
      if (canTransition && !st.crossed.sat) {
        st.crossed = { sat: true, space: false, land: false };
        st.lastTransitionMs = now;
        cb.onEnterSpace?.();
      }
      return gated;
    }
    cb.onSatelliteDial?.({ altKm });
    return gated;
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
  return gated;
}

export const AltitudeEdgeRail: React.FC<AltitudeEdgeRailProps> = ({
  language, eyeH, onChangeEyeH, viewStage, satAltKm = 20, globeDistKm = 6000, dockInset,
  onEnterSpace, onEnterSpaceFromSatellite, onLandToGround, onSatelliteDial, onGlobeDial,
}) => {
  const [dragging, setDragging] = useState(false);
  const [dragT, setDragT] = useState(0);
  const [gateHint, setGateHint] = useState<DetentGate>(null);
  const [lockLit, setLockLit] = useState(false);
  const stateT = progressFromState(viewStage, eyeH, satAltKm, globeDistKm);
  const displayT = dragging ? dragT : stateT;

  const cbRef = useRef<RailCallbackState>({
    viewStage, eyeH, stateT, onChangeEyeH, onEnterSpace, onEnterSpaceFromSatellite,
    onLandToGround, onSatelliteDial, onGlobeDial,
  });
  cbRef.current = {
    viewStage, eyeH, stateT, onChangeEyeH, onEnterSpace, onEnterSpaceFromSatellite,
    onLandToGround, onSatelliteDial, onGlobeDial,
  };

  const grantYRef = useRef(0);
  const movedRef = useRef(false);
  const armedGateRef = useRef<DetentGate>(null);
  const trackRef = useRef<RailTrackState>({
    lastEmitMs: 0, lastTransitionMs: 0, lastTickStep: -1, lastBand: viewStage,
    crossed: { sat: false, space: false, land: false },
    allowPastGround300: false,
    allowPastSat200: false,
    caughtGate: null,
    lockActive: false,
  });

  // 외부에서 고도/단계가 경계 아래로 내려오면 무장 상태 해제
  useEffect(() => {
    if (viewStage === 'ground' && eyeH < EYE_PITCH_LOCK_M - 5 && armedGateRef.current === 'ground300') {
      armedGateRef.current = null;
    } else if (viewStage === 'satellite' && satAltKm < SAT_RANGE.max - 5 && armedGateRef.current === 'sat200') {
      armedGateRef.current = null;
    } else if (viewStage === 'space') {
      armedGateRef.current = null;
    }
  }, [viewStage, eyeH, satAltKm]);

  useEffect(() => () => {
    gestureBlock(false);
    setLockBorder(false);
  }, []);

  const finishGesture = (finalRawT: number | null) => {
    gestureBlock(false);
    setDragging(false);
    const st = trackRef.current;
    if (finalRawT !== null) {
      const res = applyAltitudeTarget(finalRawT, true, cbRef.current, st);
      if (res.gate === 'ground300') armedGateRef.current = 'ground300';
      else if (res.gate === 'sat200') armedGateRef.current = 'sat200';
      else if (res.t < T_GROUND_LOCK - 0.01 && cbRef.current.viewStage === 'ground') armedGateRef.current = null;
      else if (res.t < T_SAT_MAX - 0.02 && cbRef.current.viewStage === 'satellite') armedGateRef.current = null;
      else if (res.lockActive) armedGateRef.current = null;
    }
    st.lockActive = false;
    setGateHint(null);
    setLockLit(false);
    setLockBorder(false);
  };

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
      const alreadyAbove300 = cb.viewStage === 'ground' && cb.eyeH >= EYE_PITCH_LOCK_M - 0.5;
      const allowPastGround300 = armedGateRef.current === 'ground300' || (alreadyAbove300 && cb.eyeH > EYE_PITCH_LOCK_M + 1);
      const allowPastSat200 = armedGateRef.current === 'sat200';
      trackRef.current = {
        lastEmitMs: 0, lastTransitionMs: trackRef.current.lastTransitionMs, lastTickStep: -1,
        lastBand: bandOfT(cb.stateT),
        crossed: { sat: cb.viewStage !== 'ground', space: cb.viewStage === 'space', land: cb.viewStage === 'ground' },
        allowPastGround300,
        allowPastSat200,
        caughtGate: null,
        lockActive: false,
      };
      setGateHint(null);
      setLockLit(false);
      setDragT(1 - clamp01(startY / RAIL_HEIGHT));
      setDragging(true);
    },
    onPanResponderMove: (_e, g) => {
      if (!movedRef.current && Math.hypot(g.dx, g.dy) >= TAP_MOVE_PX) movedRef.current = true;
      if (!movedRef.current) return;
      const nextT = 1 - clamp01((grantYRef.current + g.dy) / RAIL_HEIGHT);
      const res = applyAltitudeTarget(nextT, false, cbRef.current, trackRef.current);
      setDragT(res.t);
      setGateHint(res.gate);
      setLockLit(res.lockActive);
    },
    onPanResponderRelease: (_e, g) => {
      const t = movedRef.current
        ? 1 - clamp01((grantYRef.current + g.dy) / RAIL_HEIGHT)
        : nearestAnchor(1 - clamp01(grantYRef.current / RAIL_HEIGHT));
      if (!movedRef.current) hapticTickMajor();
      finishGesture(t);
    },
    onPanResponderTerminate: (_e, g) => {
      finishGesture(movedRef.current ? 1 - clamp01((grantYRef.current + g.dy) / RAIL_HEIGHT) : null);
    },
  })).current;

  const thumbY = (1 - clamp01(displayT)) * RAIL_HEIGHT;
  const activeZone = zoneOfT(displayT);
  const baseLabel = labelForProgress(displayT, language);
  const badgeText = gateHint === 'ground300'
    ? L3(language, '300m · 다시 올리면 각도 고정', '300m · Push again: lock pitch', '300m · 再度上げると角度固定')
    : gateHint === 'sat200'
      ? L3(language, '위성 200km · 다시 올리면 우주로', 'Sat 200km · Push again: Space', '衛星 200km · 再度上げると宇宙へ')
      : lockLit
        ? `${baseLabel} · ${L3(language, '각도 고정', 'Locked', '角度固定')}`
        : baseLabel;

  return (
    <>
      <View
        {...pan.panHandlers}
        style={[
          styles.container,
          { bottom: dockInset + 72, opacity: dragging ? 0.96 : 0.78 },
          Platform.OS === 'web' && ({ cursor: 'ns-resize', userSelect: 'none', touchAction: 'none' } as any),
        ]}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={L3(language, '고도 레일', 'Altitude rail', '高度レール')}
        accessibilityValue={{ text: badgeText }}
      >
        <View pointerEvents="none" style={styles.railLayer}>
          {RAIL_ZONES.map((zone) => {
            const topPx = (1 - zone.tEnd) * RAIL_HEIGHT + (zone.tEnd < T_MAX ? BAND_GAP_PX / 2 : 0);
            const bottomPx = (1 - zone.tStart) * RAIL_HEIGHT - (zone.tStart > 0 ? BAND_GAP_PX / 2 : 0);
            const isActive = activeZone === zone.id;
            return (
              <View
                key={zone.id}
                style={[
                  styles.zoneSegment,
                  {
                    top: topPx,
                    height: Math.max(2, bottomPx - topPx),
                    backgroundColor: zone.barColor,
                    opacity: isActive ? 1 : 0.72,
                  },
                ]}
              />
            );
          })}
          {MINOR_TICKS.map((t, i) => <View key={i} style={[styles.minorTick, { top: (1 - t) * RAIL_HEIGHT - 0.5 }]} />)}
          {ANCHORS.map((t, i) => (
            <View
              key={i}
              style={[
                styles.anchorTick,
                t === T_GROUND_LOCK && styles.lockTick,
                t === T_GROUND_MAX && styles.satTick,
                (t === T_SAT_MAX || t === T_MAX) && styles.spaceTick,
                { top: (1 - t) * RAIL_HEIGHT - 0.75 },
              ]}
            />
          ))}
          <View
            style={[
              styles.thumb,
              dragging && styles.thumbActive,
              lockLit && styles.thumbLocked,
              { top: thumbY - 4 },
            ]}
          />
        </View>
      </View>
      {!dragging && (
        <View
          pointerEvents="none"
          style={[styles.labelsOverlay, { bottom: dockInset + 72 }]}
        >
          {RAIL_ZONES.map((zone) => {
            const topPx = (1 - zone.tEnd) * RAIL_HEIGHT + (zone.tEnd < T_MAX ? BAND_GAP_PX / 2 : 0);
            const bottomPx = (1 - zone.tStart) * RAIL_HEIGHT - (zone.tStart > 0 ? BAND_GAP_PX / 2 : 0);
            const isActive = activeZone === zone.id;
            return (
              <Text
                key={zone.id}
                style={[
                  styles.zoneLabel,
                  {
                    top: (topPx + bottomPx) / 2 - 7,
                    color: zone.labelColor,
                    opacity: isActive ? 1 : 0.65,
                    fontWeight: isActive ? '700' : '600',
                  },
                ]}
                numberOfLines={1}
              >
                {zone.label(language)}
              </Text>
            );
          })}
        </View>
      )}
      {dragging && (
        <View
          pointerEvents="none"
          style={[styles.badgeOverlay, { bottom: dockInset + 72 }]}
        >
          <View style={[styles.badge, lockLit && styles.badgeLocked, gateHint !== null && styles.badgeGate, { top: clamp(thumbY - 12, 0, RAIL_HEIGHT - 24) }]}>
            <Text style={[styles.badgeText, lockLit && styles.badgeTextLocked]} numberOfLines={1}>{badgeText}</Text>
          </View>
        </View>
      )}
    </>
  );
};

const styles = StyleSheet.create({
  container: { position: 'absolute', right: 0, width: HIT_WIDTH, height: RAIL_HEIGHT, zIndex: 18, overflow: 'visible' },
  railLayer: { ...StyleSheet.absoluteFillObject, overflow: 'visible' },
  zoneSegment: { position: 'absolute', right: 4, width: 3, borderRadius: 1.5 },
  labelsOverlay: { position: 'absolute', right: 18, width: 64, height: RAIL_HEIGHT, zIndex: 18, alignItems: 'flex-end' },
  zoneLabel: {
    position: 'absolute',
    right: 0,
    fontSize: 9.5,
    lineHeight: 14,
    letterSpacing: 0.2,
    textAlign: 'right',
    textShadowColor: 'rgba(0, 0, 0, 0.85)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  minorTick: { position: 'absolute', right: 4, width: 5, height: 1, backgroundColor: 'rgba(241, 245, 249, 0.44)' },
  anchorTick: { position: 'absolute', right: 4, width: 11, height: 1.5, backgroundColor: 'rgba(241, 245, 249, 0.92)' },
  lockTick: { backgroundColor: 'rgba(248, 113, 113, 0.95)' },
  satTick: { backgroundColor: 'rgba(56, 189, 248, 0.95)' },
  spaceTick: { backgroundColor: 'rgba(251, 191, 36, 0.95)' },
  thumb: {
    position: 'absolute', right: 1.5, width: 8, height: 8, borderRadius: 4, backgroundColor: color.accent,
    shadowColor: color.accent, shadowOffset: { width: 0, height: 0 }, shadowOpacity: 0.9, shadowRadius: 6, elevation: 4,
  },
  thumbActive: { right: 0.5, width: 10, height: 8, borderRadius: 4, shadowRadius: 9 },
  thumbLocked: { backgroundColor: '#EF4444', shadowColor: '#EF4444' },
  badgeOverlay: { position: 'absolute', left: 16, right: 28, height: RAIL_HEIGHT, zIndex: 18, alignItems: 'flex-end' },
  badge: {
    position: 'absolute', right: 0, height: 24, paddingHorizontal: 8, borderRadius: 4,
    backgroundColor: color.overlay, borderWidth: 1, borderColor: color.borderStrong, justifyContent: 'center', alignItems: 'center',
  },
  badgeGate: { borderColor: 'rgba(251, 191, 36, 0.72)' },
  badgeLocked: { backgroundColor: 'rgba(127, 29, 29, 0.9)', borderColor: 'rgba(248, 113, 113, 0.9)' },
  badgeText: { fontFamily: mono, fontSize: 11, fontWeight: '700', color: color.text, fontVariant: ['tabular-nums'] },
  badgeTextLocked: { color: '#FEE2E2' },
});
