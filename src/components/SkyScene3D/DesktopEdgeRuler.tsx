/**
 * DesktopEdgeRuler.tsx — 데스크탑 웹 모드 전용 4면 화면 테두리 눈금자.
 *
 * - 상단·하단 테두리: 방위각(0°~360°, N/NE/E/SE/S/SW/W/NW) 수평 눈금
 * - 좌측·우측 테두리: 고도각(-90°~+90°, 0° 지평선 강조) 수직 눈금
 * - 고정 눈금 띠를 Animated.Value로만 이동시키고 숫자 배지만 쓰로틀(120ms)해 회전 중 본체 리렌더 0건을 유지합니다.
 */
import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import * as THREE from 'three';

/** `BottomCompassRulerHandle` 와 구조적으로 동일한 최소 인터페이스(순환 import 방지). */
export interface EdgeRulerHandle {
  updateFromCamera: (args: {
    camera: THREE.PerspectiveCamera;
    vw: number;
    vh: number;
    bottomInset: number;
    visible: boolean;
  }) => void;
}

interface EdgeLayout {
  vw: number;
  vh: number;
}

interface BadgeHandle {
  setText: (text: string) => void;
}

const H_RULER_H = 22;
const V_RULER_W = 34;
const AZ_PX_PER_DEG = 6.0;
const EL_PX_PER_DEG = 4.6;
const MIN_AZ = -180;
const MAX_AZ = 540;
const MIN_EL = -90;
const MAX_EL = 90;
const AZ_STRIP_W = (MAX_AZ - MIN_AZ) * AZ_PX_PER_DEG;
const EL_STRIP_H = (MAX_EL - MIN_EL) * EL_PX_PER_DEG;
const BADGE_THROTTLE_MS = 120;

const CARDINALS: Record<number, string> = {
  0: 'N',
  45: 'NE',
  90: 'E',
  135: 'SE',
  180: 'S',
  225: 'SW',
  270: 'W',
  315: 'NW',
};

const tempFwd = new THREE.Vector3();
const tempUp = new THREE.Vector3();

function cameraAzimuthDeg(camera: THREE.PerspectiveCamera): number {
  tempFwd.set(0, 0, -1).applyQuaternion(camera.quaternion);
  const horizLen = Math.hypot(tempFwd.x, tempFwd.z);
  if (horizLen > 0.05) {
    return ((Math.atan2(tempFwd.x, -tempFwd.z) * 180) / Math.PI + 360) % 360;
  }
  tempUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
  const sign = tempFwd.y >= 0 ? -1 : 1;
  return ((Math.atan2(sign * tempUp.x, -sign * tempUp.z) * 180) / Math.PI + 360) % 360;
}

function cameraElevationDeg(camera: THREE.PerspectiveCamera): number {
  tempFwd.set(0, 0, -1).applyQuaternion(camera.quaternion);
  const clampedY = Math.max(-1, Math.min(1, tempFwd.y));
  return (Math.asin(clampedY) * 180) / Math.PI;
}

function formatEl(deg: number): string {
  const r = Math.round(deg);
  return r > 0 ? `+${r}°` : `${r}°`;
}

const ThrottledBadge = React.memo(
  forwardRef<BadgeHandle, { style?: object; textStyle?: object; initial: string }>(
    ({ style, textStyle, initial }, ref) => {
      const [text, setTextState] = useState(initial);
      const lastTextRef = useRef(initial);
      const lastMsRef = useRef(0);
      const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

      useImperativeHandle(ref, () => ({
        setText: (next: string) => {
          if (next === lastTextRef.current) return;
          const now = Date.now();
          if (now - lastMsRef.current >= BADGE_THROTTLE_MS) {
            if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
            lastTextRef.current = next;
            lastMsRef.current = now;
            setTextState(next);
          } else {
            if (timerRef.current) clearTimeout(timerRef.current);
            timerRef.current = setTimeout(() => {
              timerRef.current = null;
              if (lastTextRef.current !== next) {
                lastTextRef.current = next;
                lastMsRef.current = Date.now();
                setTextState(next);
              }
            }, BADGE_THROTTLE_MS);
          }
        },
      }), []);

      useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

      return (
        <View style={style}>
          <Text style={textStyle}>{text}</Text>
        </View>
      );
    },
  ),
);

function buildAzTicks(edge: 'top' | 'bottom'): React.ReactNode[] {
  const items: React.ReactNode[] = [];
  for (let deg = MIN_AZ; deg <= MAX_AZ; deg += 5) {
    const norm = ((deg % 360) + 360) % 360;
    const isNorth = norm === 0;
    const isCard = norm % 90 === 0;
    const isInter = !isCard && norm % 45 === 0;
    const isMed = norm % 15 === 0;
    const label = CARDINALS[norm] ?? (norm % 30 === 0 ? `${norm}` : '');
    const tickH = isCard ? 9 : isInter ? 7 : isMed ? 5 : 3;
    const tickW = isCard ? 1.5 : isInter ? 1.2 : 1;
    const tickColor = isNorth
      ? 'rgba(248, 113, 113, 0.9)'
      : isCard
        ? 'rgba(56, 189, 248, 0.88)'
        : isInter
          ? 'rgba(226, 232, 240, 0.65)'
          : isMed
            ? 'rgba(255, 255, 255, 0.42)'
            : 'rgba(255, 255, 255, 0.2)';
    const left = (deg - MIN_AZ) * AZ_PX_PER_DEG;

    items.push(
      <View
        key={deg}
        style={[
          styles.azSlot,
          edge === 'top' ? styles.azSlotTop : styles.azSlotBottom,
          { left: left - 16 },
        ]}
      >
        {edge === 'top' ? (
          <>
            <View style={{ width: tickW, height: tickH, backgroundColor: tickColor }} />
            {label ? (
              <Text style={[styles.tickLabel, isNorth && styles.northText, isCard && !isNorth && styles.cardText]}>
                {label}
              </Text>
            ) : null}
          </>
        ) : (
          <>
            {label ? (
              <Text style={[styles.tickLabel, isNorth && styles.northText, isCard && !isNorth && styles.cardText]}>
                {label}
              </Text>
            ) : null}
            <View style={{ width: tickW, height: tickH, backgroundColor: tickColor }} />
          </>
        )}
      </View>,
    );
  }
  return items;
}

function buildElTicks(edge: 'left' | 'right'): React.ReactNode[] {
  const items: React.ReactNode[] = [];
  for (let deg = MIN_EL; deg <= MAX_EL; deg += 5) {
    const isHorizon = deg === 0;
    const isMajor = deg % 30 === 0;
    const isMed = deg % 15 === 0;
    const tickW = isHorizon ? 11 : isMajor ? 8 : isMed ? 5.5 : 3;
    const tickH = isHorizon ? 1.6 : isMajor ? 1.2 : 1;
    const tickColor = isHorizon
      ? 'rgba(56, 189, 248, 0.92)'
      : isMajor
        ? 'rgba(226, 232, 240, 0.72)'
        : isMed
          ? 'rgba(255, 255, 255, 0.44)'
          : 'rgba(255, 255, 255, 0.2)';
    const top = (MAX_EL - deg) * EL_PX_PER_DEG;
    const label = isHorizon ? '0°' : isMajor ? `${deg > 0 ? '+' : ''}${deg}` : '';

    items.push(
      <View
        key={deg}
        style={[
          styles.elSlot,
          edge === 'left' ? styles.elSlotLeft : styles.elSlotRight,
          { top: top - 8 },
        ]}
      >
        {edge === 'left' ? (
          <>
            <View style={{ width: tickW, height: tickH, backgroundColor: tickColor }} />
            {label ? <Text style={[styles.tickLabelEl, isHorizon && styles.cardText]}>{label}</Text> : null}
          </>
        ) : (
          <>
            {label ? <Text style={[styles.tickLabelEl, isHorizon && styles.cardText]}>{label}</Text> : null}
            <View style={{ width: tickW, height: tickH, backgroundColor: tickColor }} />
          </>
        )}
      </View>,
    );
  }
  return items;
}

export const DesktopEdgeRuler = forwardRef<EdgeRulerHandle, object>((_props, ref) => {
  const [layout, setLayout] = useState<EdgeLayout | null>(null);
  const azTx = useRef(new Animated.Value(0)).current;
  const elTy = useRef(new Animated.Value(0)).current;
  const azBadgeRef = useRef<BadgeHandle>(null);
  const elBadgeRef = useRef<BadgeHandle>(null);
  const lastLayoutSigRef = useRef('');
  const lastAzRef = useRef(Number.NaN);
  const lastElRef = useRef(Number.NaN);
  const lastAzDegIntRef = useRef(-1);
  const lastElDegIntRef = useRef(999);

  useImperativeHandle(ref, () => ({
    updateFromCamera: ({ camera, vw, vh, visible }) => {
      if (!visible || vw < 200 || vh < 200) {
        if (lastLayoutSigRef.current !== '') {
          lastLayoutSigRef.current = '';
          setLayout(null);
        }
        return;
      }

      const rVw = Math.round(vw);
      const rVh = Math.round(vh);
      const sig = `${rVw}|${rVh}`;
      if (sig !== lastLayoutSigRef.current) {
        lastLayoutSigRef.current = sig;
        setLayout({ vw: rVw, vh: rVh });
      }

      const azDeg = cameraAzimuthDeg(camera);
      const elDeg = cameraElevationDeg(camera);
      if (Number.isFinite(azDeg)) {
        const tx = rVw * 0.5 - (azDeg - MIN_AZ) * AZ_PX_PER_DEG;
        if (!Number.isFinite(lastAzRef.current) || Math.abs(tx - lastAzRef.current) >= 0.25) {
          lastAzRef.current = tx;
          azTx.setValue(tx);
        }
        const azInt = ((Math.round(azDeg) % 360) + 360) % 360;
        if (azInt !== lastAzDegIntRef.current) {
          lastAzDegIntRef.current = azInt;
          azBadgeRef.current?.setText(`${azInt}°`);
        }
      }
      if (Number.isFinite(elDeg)) {
        const ty = rVh * 0.5 - (MAX_EL - elDeg) * EL_PX_PER_DEG;
        if (!Number.isFinite(lastElRef.current) || Math.abs(ty - lastElRef.current) >= 0.25) {
          lastElRef.current = ty;
          elTy.setValue(ty);
        }
        const elInt = Math.round(elDeg);
        if (elInt !== lastElDegIntRef.current) {
          lastElDegIntRef.current = elInt;
          elBadgeRef.current?.setText(formatEl(elInt));
        }
      }
    },
  }), [azTx, elTy]);

  const topTicks = useMemo(() => buildAzTicks('top'), []);
  const bottomTicks = useMemo(() => buildAzTicks('bottom'), []);
  const leftTicks = useMemo(() => buildElTicks('left'), []);
  const rightTicks = useMemo(() => buildElTicks('right'), []);

  if (!layout) return null;

  return (
    <View pointerEvents="none" style={styles.root}>
      {/* 상단 방위 눈금 */}
      <View style={[styles.edgeH, styles.topEdge]}>
        <Animated.View style={[styles.stripH, { width: AZ_STRIP_W, transform: [{ translateX: azTx }] }]}>
          {topTicks}
        </Animated.View>
        <View style={styles.centerTickTop} />
      </View>

      {/* 하단 방위 눈금 */}
      <View style={[styles.edgeH, styles.bottomEdge]}>
        <Animated.View style={[styles.stripH, { width: AZ_STRIP_W, transform: [{ translateX: azTx }] }]}>
          {bottomTicks}
        </Animated.View>
        <View style={styles.centerBottomWrap}>
          <ThrottledBadge ref={azBadgeRef} initial="0°" style={styles.badge} textStyle={styles.badgeText} />
          <View style={styles.centerTickBottom} />
        </View>
      </View>

      {/* 좌측 고도각 눈금 */}
      <View style={[styles.edgeV, styles.leftEdge]}>
        <Animated.View style={[styles.stripV, { height: EL_STRIP_H, transform: [{ translateY: elTy }] }]}>
          {leftTicks}
        </Animated.View>
        <View style={styles.centerLeftWrap}>
          <View style={styles.centerTickLeft} />
          <ThrottledBadge ref={elBadgeRef} initial="0°" style={styles.badgeV} textStyle={styles.badgeText} />
        </View>
      </View>

      {/* 우측 고도각 눈금 */}
      <View style={[styles.edgeV, styles.rightEdge]}>
        <Animated.View style={[styles.stripV, { height: EL_STRIP_H, transform: [{ translateY: elTy }] }]}>
          {rightTicks}
        </Animated.View>
        <View style={styles.centerTickRight} />
      </View>
    </View>
  );
});

const shadow = {
  textShadowColor: 'rgba(2, 6, 23, 0.92)',
  textShadowOffset: { width: 0, height: 1 },
  textShadowRadius: 2.5,
};

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 17,
    overflow: 'hidden',
  },
  edgeH: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: H_RULER_H,
    overflow: 'hidden',
  },
  topEdge: { top: 0, borderTopWidth: 1, borderTopColor: 'rgba(255, 255, 255, 0.16)' },
  bottomEdge: { bottom: 0, borderBottomWidth: 1, borderBottomColor: 'rgba(255, 255, 255, 0.16)' },
  edgeV: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: V_RULER_W,
    overflow: 'hidden',
  },
  leftEdge: { left: 0, borderLeftWidth: 1, borderLeftColor: 'rgba(255, 255, 255, 0.16)' },
  rightEdge: { right: 0, borderRightWidth: 1, borderRightColor: 'rgba(255, 255, 255, 0.16)' },
  stripH: { position: 'absolute', top: 0, bottom: 0, left: 0 },
  stripV: { position: 'absolute', left: 0, right: 0, top: 0 },
  azSlot: { position: 'absolute', width: 32, alignItems: 'center' },
  azSlotTop: { top: 0, justifyContent: 'flex-start' },
  azSlotBottom: { bottom: 0, justifyContent: 'flex-end' },
  elSlot: { position: 'absolute', height: 16, flexDirection: 'row', alignItems: 'center', gap: 3 },
  elSlotLeft: { left: 0, justifyContent: 'flex-start' },
  elSlotRight: { right: 0, justifyContent: 'flex-end' },
  tickLabel: { color: '#E2E8F0', fontSize: 8.5, fontWeight: '700', lineHeight: 10, ...shadow },
  tickLabelEl: { color: 'rgba(226, 232, 240, 0.78)', fontSize: 8.5, fontWeight: '700', fontVariant: ['tabular-nums'], ...shadow },
  northText: { color: '#FCA5A5', fontWeight: '800' },
  cardText: { color: '#7DD3FC', fontWeight: '800' },
  centerTickTop: {
    position: 'absolute', top: 0, left: '50%', marginLeft: -1, width: 2, height: 11, backgroundColor: '#38BDF8',
  },
  centerBottomWrap: {
    position: 'absolute', bottom: 0, left: '50%', width: 44, marginLeft: -22, alignItems: 'center',
  },
  centerTickBottom: { width: 2, height: 11, backgroundColor: '#38BDF8' },
  centerLeftWrap: {
    position: 'absolute', left: 0, top: '50%', height: 18, marginTop: -9, flexDirection: 'row', alignItems: 'center', gap: 2,
  },
  centerTickLeft: { width: 12, height: 2, backgroundColor: '#38BDF8' },
  centerTickRight: {
    position: 'absolute', right: 0, top: '50%', marginTop: -1, width: 12, height: 2, backgroundColor: '#38BDF8',
  },
  badge: { backgroundColor: 'rgba(2, 6, 23, 0.62)', paddingHorizontal: 4, paddingVertical: 0.5, marginBottom: 1 },
  badgeV: { backgroundColor: 'rgba(2, 6, 23, 0.62)', paddingHorizontal: 3, paddingVertical: 0.5 },
  badgeText: { color: '#F8FAFC', fontSize: 9, fontWeight: '800', fontVariant: ['tabular-nums'], ...shadow },
});
