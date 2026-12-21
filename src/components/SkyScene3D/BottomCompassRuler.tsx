/**
 * BottomCompassRuler.tsx
 *
 * 지상 하늘 뷰 영역 하단(bottomInset 바로 위)에 표시되는 수평 방위 눈금자.
 * 순수 React Native View/Text + Animated.Value(translateX)로 고정 눈금 띠를 이동시키고,
 * 중앙 숫자 배지만 별도 경량 컴포넌트로 분리·쓰로틀해 카메라 회전 중 본체 리렌더 0건을 유지합니다.
 */
import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import * as THREE from 'three';
import { useLayoutMode } from '../../hooks/useLayoutMode';
import { DesktopEdgeRuler } from './DesktopEdgeRuler';

export interface BottomCompassRulerHandle {
  updateFromCamera: (args: {
    camera: THREE.PerspectiveCamera;
    vw: number;
    vh: number;
    bottomInset: number;
    visible: boolean;
  }) => void;
}

interface RulerLayout {
  vw: number;
  visH: number;
}

interface CenterDegBadgeHandle {
  setDeg: (deg: number) => void;
}

const RULER_H = 34;
const PX_PER_DEG = 2.6;
const MIN_STRIP_DEG = -90;
const MAX_STRIP_DEG = 450;
const STRIP_W = (MAX_STRIP_DEG - MIN_STRIP_DEG) * PX_PER_DEG;
const CENTER_BADGE_THROTTLE_MS = 120;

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

const CenterDegBadge = React.memo(
  forwardRef<CenterDegBadgeHandle, object>((_props, ref) => {
    const [deg, setDegState] = useState(0);
    const lastDegRef = useRef(0);
    const lastMsRef = useRef(0);
    const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useImperativeHandle(ref, () => ({
      setDeg: (nextDeg: number) => {
        if (nextDeg === lastDegRef.current) return;
        const now = Date.now();
        if (now - lastMsRef.current >= CENTER_BADGE_THROTTLE_MS) {
          if (settleTimerRef.current) {
            clearTimeout(settleTimerRef.current);
            settleTimerRef.current = null;
          }
          lastDegRef.current = nextDeg;
          lastMsRef.current = now;
          setDegState(nextDeg);
        } else {
          if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
          settleTimerRef.current = setTimeout(() => {
            settleTimerRef.current = null;
            if (lastDegRef.current !== nextDeg) {
              lastDegRef.current = nextDeg;
              lastMsRef.current = Date.now();
              setDegState(nextDeg);
            }
          }, CENTER_BADGE_THROTTLE_MS);
        }
      },
    }), []);

    useEffect(() => () => {
      if (settleTimerRef.current) {
        clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
    }, []);

    return (
      <View style={styles.centerOverlay}>
        <View style={styles.centerBadge}>
          <Text style={styles.centerText}>{`${deg}°`}</Text>
        </View>
        <View style={styles.centerTick} />
      </View>
    );
  }),
);

const MobileBottomCompassRuler = forwardRef<BottomCompassRulerHandle, object>((_props, ref) => {
  const [layout, setLayout] = useState<RulerLayout | null>(null);

  const stripTx = useRef(new Animated.Value(0)).current;
  const centerBadgeRef = useRef<CenterDegBadgeHandle>(null);
  const lastLayoutSigRef = useRef('');
  const lastCenterDegRef = useRef(-1);
  const lastTxRef = useRef(Number.NaN);

  useImperativeHandle(ref, () => ({
    updateFromCamera: ({ camera, vw, vh, bottomInset, visible }) => {
      if (!visible || vw < 120 || vh < 120) {
        if (lastLayoutSigRef.current !== '') {
          lastLayoutSigRef.current = '';
          setLayout(null);
        }
        return;
      }

      const visH = Math.max(120, Math.min(vh, vh - Math.max(0, bottomInset)));
      const rVw = Math.round(vw);
      const rVisH = Math.round(visH);
      const layoutSig = `${rVw}|${rVisH}`;
      if (layoutSig !== lastLayoutSigRef.current) {
        lastLayoutSigRef.current = layoutSig;
        setLayout({ vw: rVw, visH: rVisH });
      }

      const azDeg = cameraAzimuthDeg(camera);
      if (!Number.isFinite(azDeg)) return;

      const marginX = Math.max(16, Math.round(rVw * 0.06));
      const trackW = Math.max(120, rVw - marginX * 2);
      const tx = trackW * 0.5 - (azDeg - MIN_STRIP_DEG) * PX_PER_DEG;
      if (!Number.isFinite(lastTxRef.current) || Math.abs(tx - lastTxRef.current) >= 0.25) {
        lastTxRef.current = tx;
        stripTx.setValue(tx);
      }

      const rounded = ((Math.round(azDeg) % 360) + 360) % 360;
      if (rounded !== lastCenterDegRef.current) {
        lastCenterDegRef.current = rounded;
        centerBadgeRef.current?.setDeg(rounded);
      }
    },
  }), [stripTx]);

  // 5° 간격 고정 눈금 띠(-90° ~ 450°)를 최초 1회만 생성 — 드래그 중 노드 추가/제거·본체 리렌더 0건
  const ticks = useMemo(() => {
    const items: React.ReactNode[] = [];
    for (let deg = MIN_STRIP_DEG; deg <= MAX_STRIP_DEG; deg += 5) {
      const normDeg = ((deg % 360) + 360) % 360;
      const isNorth = normDeg === 0;
      const isCardinal = normDeg % 90 === 0;
      const isInter = !isCardinal && normDeg % 45 === 0;
      const isMed = normDeg % 15 === 0;
      const dir = CARDINALS[normDeg];

      const tickH = isCardinal ? 9 : isInter ? 7.5 : isMed ? 5.5 : 3.5;
      const tickW = isCardinal ? 1.5 : isInter ? 1.2 : 1;
      const tickColor = isNorth
        ? 'rgba(248, 113, 113, 0.92)'
        : isCardinal
        ? 'rgba(56, 189, 248, 0.92)'
        : isInter
        ? 'rgba(226, 232, 240, 0.72)'
        : isMed
        ? 'rgba(255, 255, 255, 0.48)'
        : 'rgba(255, 255, 255, 0.26)';
      const left = (deg - MIN_STRIP_DEG) * PX_PER_DEG;

      items.push(
        <View key={deg} style={[styles.tickSlot, { left: left - 14 }]}>
          {dir ? (
            <Text
              style={[
                styles.dirLabel,
                {
                  color: isNorth ? '#FCA5A5' : isCardinal ? '#7DD3FC' : '#E2E8F0',
                  fontSize: isCardinal ? 10 : 8.5,
                  fontWeight: isCardinal ? '800' : '700',
                },
              ]}
            >
              {dir}
            </Text>
          ) : null}
          <View style={[styles.tickBar, { width: tickW, height: tickH, backgroundColor: tickColor }]} />
        </View>,
      );
    }
    return items;
  }, []);

  if (!layout) return null;

  const marginX = Math.max(16, Math.round(layout.vw * 0.06));
  const trackW = Math.max(120, layout.vw - marginX * 2);

  return (
    <View
      pointerEvents="none"
      style={[
        styles.wrap,
        {
          top: Math.max(0, layout.visH - RULER_H - 2),
          left: marginX,
          width: trackW,
          height: RULER_H,
        },
      ]}
    >
      <View style={styles.baseline} />
      <Animated.View
        style={[
          styles.strip,
          { width: STRIP_W, transform: [{ translateX: stripTx }] },
        ]}
      >
        {ticks}
      </Animated.View>

      <CenterDegBadge ref={centerBadgeRef} />
    </View>
  );
});

export const BottomCompassRuler = forwardRef<BottomCompassRulerHandle, object>((_props, ref) => {
  const { isDesktop } = useLayoutMode();
  if (isDesktop) return <DesktopEdgeRuler ref={ref} />;
  return <MobileBottomCompassRuler ref={ref} />;
});

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    zIndex: 17,
    overflow: 'hidden',
  },
  baseline: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 3,
    height: 1,
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
  },
  strip: {
    position: 'absolute',
    top: 0,
    bottom: 3,
    left: 0,
  },
  tickSlot: {
    position: 'absolute',
    bottom: 0,
    width: 28,
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  tickBar: {
    borderRadius: 0,
  },
  dirLabel: {
    marginBottom: 3,
    letterSpacing: 0.2,
    textShadowColor: 'rgba(2, 6, 23, 0.9)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2.5,
  },
  centerOverlay: {
    position: 'absolute',
    top: 0,
    bottom: 2,
    left: '50%',
    width: 44,
    marginLeft: -22,
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  centerBadge: {
    backgroundColor: 'rgba(2, 6, 23, 0.62)',
    borderRadius: 0,
    paddingHorizontal: 5,
    paddingVertical: 1,
    marginBottom: 2,
  },
  centerText: {
    color: '#F8FAFC',
    fontSize: 10,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
    textShadowColor: 'rgba(2, 6, 23, 0.9)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
  centerTick: {
    width: 1.8,
    height: 10,
    borderRadius: 0,
    backgroundColor: '#38BDF8',
  },
});
