/**
 * AltitudeEdgeRail.tsx — 모바일 화면 우측 가장자리 초슬림 세로 조그 레버 (지상 1.6m ↔ 위성 ↔ 우주).
 * 평상시 1px 세로 가이드선과 중앙 핸들만 은은하게 보이며, 위로 밀면 상승·아래로 당기면 하강·손을 떼면 중앙으로 복귀합니다.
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

const JOG_HEIGHT = 116;
const JOG_CENTER_Y = JOG_HEIGHT / 2;
const JOG_MAX_TRAVEL = 42;
const JOG_DEADZONE_PX = 6;
const JOG_MAX_T_PER_SEC = 0.30;
const JOG_TAP_STEP = 0.04;
const HIT_WIDTH = 36;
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

const ZONE_DOT_COLOR: Record<ZoneId, string> = {
  ground: '#E2E8F0',
  lock: '#F87171',
  satellite: '#38BDF8',
  space: '#FBBF24',
};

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
  const [jogOffset, setJogOffset] = useState(0);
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

  const grantYRef = useRef(JOG_CENTER_Y);
  const movedRef = useRef(false);
  const armedGateRef = useRef<DetentGate>(null);
  const curTRef = useRef(stateT);
  const jogOffsetRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef(0);
  const trackRef = useRef<RailTrackState>({
    lastEmitMs: 0, lastTransitionMs: 0, lastTickStep: -1, lastBand: viewStage,
    crossed: { sat: false, space: false, land: false },
    allowPastGround300: false,
    allowPastSat200: false,
    caughtGate: null,
    lockActive: false,
  });

  const stopJogLoop = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  };

  const startJogLoop = () => {
    stopJogLoop();
    lastFrameRef.current = Date.now();
    const tick = () => {
      const now = Date.now();
      const dt = Math.min(0.05, Math.max(0, (now - lastFrameRef.current) / 1000));
      lastFrameRef.current = now;
      const off = jogOffsetRef.current;
      const absOff = Math.abs(off);
      if (absOff > JOG_DEADZONE_PX && dt > 0) {
        const norm = (absOff - JOG_DEADZONE_PX) / (JOG_MAX_TRAVEL - JOG_DEADZONE_PX);
        const speed = Math.sign(off) * Math.pow(norm, 1.8) * JOG_MAX_T_PER_SEC;
        const nextT = clamp01(curTRef.current + speed * dt);
        const res = applyAltitudeTarget(nextT, false, cbRef.current, trackRef.current);
        curTRef.current = res.t;
        setDragT(res.t);
        setGateHint(res.gate);
        setLockLit(res.lockActive);
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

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
    stopJogLoop();
    gestureBlock(false);
    setLockBorder(false);
  }, []);

  const finishGesture = (finalRawT: number | null) => {
    stopJogLoop();
    gestureBlock(false);
    jogOffsetRef.current = 0;
    setJogOffset(0);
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
      grantYRef.current = Number.isFinite(rawY) ? clamp(rawY, 0, JOG_HEIGHT) : JOG_CENTER_Y;
      movedRef.current = false;
      curTRef.current = cb.stateT;
      jogOffsetRef.current = 0;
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
      setDragT(cb.stateT);
      setJogOffset(0);
      setDragging(true);
      startJogLoop();
    },
    onPanResponderMove: (_e, g) => {
      if (!movedRef.current && Math.hypot(g.dx, g.dy) >= TAP_MOVE_PX) movedRef.current = true;
      const off = clamp(-g.dy, -JOG_MAX_TRAVEL, JOG_MAX_TRAVEL);
      jogOffsetRef.current = off;
      setJogOffset(off);
    },
    onPanResponderRelease: () => {
      if (movedRef.current) {
        finishGesture(curTRef.current);
        return;
      }
      // 짧은 탭: 위쪽 절반은 한 단계 상승, 아래쪽 절반은 한 단계 하강
      const tapY = grantYRef.current;
      if (tapY < JOG_HEIGHT * 0.42) {
        hapticTick();
        finishGesture(clamp01(curTRef.current + JOG_TAP_STEP));
      } else if (tapY > JOG_HEIGHT * 0.58) {
        hapticTick();
        finishGesture(clamp01(curTRef.current - JOG_TAP_STEP));
      } else {
        finishGesture(null);
      }
    },
    onPanResponderTerminate: () => {
      finishGesture(movedRef.current ? curTRef.current : null);
    },
  })).current;

  const knobY = JOG_CENTER_Y - jogOffset;
  const activeZone = zoneOfT(displayT);
  const dotColor = lockLit ? '#EF4444' : ZONE_DOT_COLOR[activeZone];
  const baseLabel = labelForProgress(displayT, language);
  const badgeText = gateHint === 'ground300'
    ? L3(language, '300m · 다시 올리면 각도 고정', '300m · Push again: lock pitch', '300m · 再度上げると角度固定')
    : gateHint === 'sat200'
      ? L3(language, '위성 200km · 다시 올리면 우주로', 'Sat 200km · Push again: Space', '衛星 200km · 再度上げると宇宙へ')
      : lockLit
        ? `${baseLabel} · ${L3(language, '각도 고정', 'Locked', '角度固定')}`
        : baseLabel;

  const fillTop = Math.min(JOG_CENTER_Y, knobY);
  const fillHeight = Math.abs(jogOffset);

  return (
    <>
      <View
        {...pan.panHandlers}
        style={[
          styles.container,
          { bottom: dockInset + 84, opacity: dragging ? 0.96 : 0.55 },
          Platform.OS === 'web' && ({ cursor: 'ns-resize', userSelect: 'none', touchAction: 'none' } as any),
        ]}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={L3(language, '고도 조그 레버', 'Altitude jog lever', '高度ジョグレバー')}
        accessibilityValue={{ text: badgeText }}
      >
        <View pointerEvents="none" style={styles.railLayer}>
          {/* 초슬림 1px 세로 가이드선 */}
          <View style={styles.trackLine} />
          {/* 중앙 복귀 기준선 */}
          <View style={styles.centerTick} />
          {/* 위/아래 방향 미세 화살표 */}
          <Text style={[styles.arrow, styles.arrowUp, jogOffset > JOG_DEADZONE_PX && styles.arrowActive]}>▲</Text>
          <Text style={[styles.arrow, styles.arrowDown, jogOffset < -JOG_DEADZONE_PX && styles.arrowActive]}>▼</Text>
          {/* 밀고 있는 방향의 얇은 활성 선 */}
          {fillHeight > 1 && (
            <View
              style={[
                styles.activeFill,
                { top: fillTop, height: fillHeight, backgroundColor: dotColor },
              ]}
            />
          )}
          {/* 조그 핸들 */}
          <View
            style={[
              styles.knob,
              dragging && styles.knobActive,
              lockLit && styles.knobLocked,
              { top: knobY - 11 },
            ]}
          >
            <View style={[styles.knobDot, { backgroundColor: dotColor }]} />
          </View>
        </View>
      </View>
      {dragging && (
        <View
          pointerEvents="none"
          style={[styles.badgeOverlay, { bottom: dockInset + 84 }]}
        >
          <View style={[styles.badge, lockLit && styles.badgeLocked, gateHint !== null && styles.badgeGate, { top: clamp(knobY - 12, 0, JOG_HEIGHT - 24) }]}>
            <Text style={[styles.badgeText, lockLit && styles.badgeTextLocked]} numberOfLines={1}>{badgeText}</Text>
          </View>
        </View>
      )}
    </>
  );
};

const styles = StyleSheet.create({
  container: { position: 'absolute', right: 0, width: HIT_WIDTH, height: JOG_HEIGHT, zIndex: 18, overflow: 'visible' },
  railLayer: { ...StyleSheet.absoluteFillObject, overflow: 'visible' },
  trackLine: {
    position: 'absolute',
    right: 12,
    top: 14,
    bottom: 14,
    width: 1,
    backgroundColor: 'rgba(226, 232, 240, 0.38)',
  },
  centerTick: {
    position: 'absolute',
    right: 9.5,
    top: JOG_CENTER_Y - 0.5,
    width: 6,
    height: 1,
    backgroundColor: 'rgba(226, 232, 240, 0.55)',
  },
  activeFill: {
    position: 'absolute',
    right: 11.75,
    width: 1.5,
    borderRadius: 1,
    opacity: 0.9,
  },
  arrow: {
    position: 'absolute',
    right: 8.5,
    width: 8,
    textAlign: 'center',
    fontSize: 6.5,
    lineHeight: 9,
    color: 'rgba(226, 232, 240, 0.52)',
  },
  arrowUp: { top: 2 },
  arrowDown: { bottom: 2 },
  arrowActive: { color: '#F8FAFC' },
  knob: {
    position: 'absolute',
    right: 5.5,
    width: 14,
    height: 22,
    borderRadius: 7,
    backgroundColor: 'rgba(15, 23, 42, 0.58)',
    borderWidth: 1,
    borderColor: 'rgba(226, 232, 240, 0.48)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  knobActive: {
    backgroundColor: 'rgba(15, 23, 42, 0.86)',
    borderColor: 'rgba(248, 250, 252, 0.85)',
  },
  knobLocked: {
    borderColor: 'rgba(248, 113, 113, 0.95)',
    backgroundColor: 'rgba(127, 29, 29, 0.85)',
  },
  knobDot: {
    width: 4,
    height: 4,
    borderRadius: 2,
  },
  badgeOverlay: { position: 'absolute', left: 16, right: 28, height: JOG_HEIGHT, zIndex: 18, alignItems: 'flex-end' },
  badge: {
    position: 'absolute', right: 0, height: 24, paddingHorizontal: 8, borderRadius: 4,
    backgroundColor: color.overlay, borderWidth: 1, borderColor: color.borderStrong, justifyContent: 'center', alignItems: 'center',
  },
  badgeGate: { borderColor: 'rgba(251, 191, 36, 0.72)' },
  badgeLocked: { backgroundColor: 'rgba(127, 29, 29, 0.9)', borderColor: 'rgba(248, 113, 113, 0.9)' },
  badgeText: { fontFamily: mono, fontSize: 11, fontWeight: '700', color: color.text, fontVariant: ['tabular-nums'] },
  badgeTextLocked: { color: '#FEE2E2' },
});
