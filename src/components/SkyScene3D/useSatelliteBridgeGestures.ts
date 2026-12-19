/**
 * useSatelliteBridgeGestures.ts — 3D 광역 과장 지형(SatelliteBridge) 전용 터치 제스처 컨트롤러.
 *
 * - 1손가락 드래그: 기본(이동 모드)에서는 3D 지면 레이캐스트(`panByScreenDelta`)로 손가락 아래 지형이
 *   어떤 회전·기울기에서도 1:1로 딱 붙어 이동하며, 회전 모드에서는 Yaw·Tilt를 직접 조절합니다.
 * - 2손가락 제스처(항상 동작): 핀치 줌, 두 손가락 비틀기(Yaw 회전), 두 손가락 상하 드래그(3D 기울기).
 * - 길게 누르기(480ms): 해당 지형 좌표를 선택해 `onSelectLocation` 호출(착륙 카드 표시).
 */
import type React from 'react';
import { useRef } from 'react';
import { PanResponder } from 'react-native';
import { D2R, wrap180 } from '../../utils/math';
import { bridgeStraightenFactor } from '../../utils/navigation/zoomContinuum';
import { hapticTick } from '../../utils/ui/haptics';

export interface BridgeGestureView {
  lat: number;
  lon: number;
  lonDelta: number;
  yawDeg: number;
  tiltDeg: number;
}

export interface SatelliteBridgeGestureCtx {
  interactiveRef: React.MutableRefObject<boolean>;
  orbitModeRef: React.MutableRefObject<boolean>;
  viewRef: React.MutableRefObject<BridgeGestureView>;
  sizeRef: React.MutableRefObject<{ w: number; h: number }>;
  applyPose: (next: BridgeGestureView, notifyParent: boolean) => void;
  notifySettled: (final: BridgeGestureView) => void;
  panByScreenDelta: (x0: number, y0: number, x1: number, y1: number) => { lat: number; lon: number } | null;
  pickLatLon: (x: number, y: number) => { latitude: number; longitude: number } | null;
  onUserAdjustTilt?: () => void;
  homeLatRef?: React.MutableRefObject<{ lat: number; lon: number }>;
  /** 부모(줌 진행도 하한 P_HANDOFF)가 허용하는 가장 작은 지도 폭(°). 이보다 더 확대하면 부모가 되돌려 깜빡입니다. */
  minLonDeltaRef?: React.MutableRefObject<number>;
  onSelectLocationRef: React.MutableRefObject<((coord: { latitude: number; longitude: number }) => void) | undefined>;
}

const MIN_LON_DELTA = 0.08;
const MAX_LON_DELTA = 14.0;
const MAX_TILT_DEG = 80; // 80° 근처 = 비행기 창 시점(지평선 · 곡률 · 대기 띠가 보임)

function touchMetrics(touches: any[]) {
  const a = touches[0];
  const b = touches[1];
  const dx = b.pageX - a.pageX;
  const dy = b.pageY - a.pageY;
  return {
    dist: Math.max(8, Math.hypot(dx, dy)),
    angle: Math.atan2(dy, dx),
    cx: (a.pageX + b.pageX) * 0.5,
    cy: (a.pageY + b.pageY) * 0.5,
  };
}

export function useSatelliteBridgeGestures(ctx: SatelliteBridgeGestureCtx) {
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  const lastSingleRef = useRef<{ x: number; y: number; lx: number; ly: number } | null>(null);
  const startLocRef = useRef<{ x: number; y: number } | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const twoRef = useRef<{
    dist: number;
    angle: number;
    cy: number;
    lonDelta: number;
    yawDeg: number;
    tiltDeg: number;
  } | null>(null);

  const clearLongPress = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  return useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => ctxRef.current.interactiveRef.current,
      onMoveShouldSetPanResponder: (_, gs) =>
        ctxRef.current.interactiveRef.current && (Math.abs(gs.dx) > 3 || Math.abs(gs.dy) > 3),
      onStartShouldSetPanResponderCapture: (evt) =>
        ctxRef.current.interactiveRef.current && evt.nativeEvent.touches.length >= 2,
      onMoveShouldSetPanResponderCapture: (evt) =>
        ctxRef.current.interactiveRef.current && evt.nativeEvent.touches.length >= 2,
      onPanResponderTerminationRequest: () => false,

      onPanResponderGrant: (evt) => {
        const c = ctxRef.current;
        clearLongPress();
        const touches = evt.nativeEvent.touches;
        if (touches.length >= 2) {
          const m = touchMetrics(touches);
          const v = c.viewRef.current;
          twoRef.current = {
            dist: m.dist,
            angle: m.angle,
            cy: m.cy,
            lonDelta: v.lonDelta,
            yawDeg: v.yawDeg,
            tiltDeg: v.tiltDeg,
          };
          lastSingleRef.current = null;
          startLocRef.current = null;
        } else if (touches.length === 1) {
          const t = touches[0];
          twoRef.current = null;
          lastSingleRef.current = { x: t.pageX, y: t.pageY, lx: t.locationX, ly: t.locationY };
          startLocRef.current = { x: t.pageX, y: t.pageY };
          const locX = t.locationX;
          const locY = t.locationY;
          longPressTimerRef.current = setTimeout(() => {
            longPressTimerRef.current = null;
            if (!startLocRef.current) return;
            const coord = c.pickLatLon(locX, locY);
            if (coord) {
              hapticTick();
              c.onSelectLocationRef.current?.(coord);
            }
          }, 480);
        }
      },

      onPanResponderMove: (evt) => {
        const c = ctxRef.current;
        const touches = evt.nativeEvent.touches;
        const v = c.viewRef.current;
        const { w } = c.sizeRef.current;

        if (touches.length >= 2) {
          clearLongPress();
          startLocRef.current = null;
          lastSingleRef.current = null;
          const m = touchMetrics(touches);
          if (!twoRef.current) {
            twoRef.current = {
              dist: m.dist,
              angle: m.angle,
              cy: m.cy,
              lonDelta: v.lonDelta,
              yawDeg: v.yawDeg,
              tiltDeg: v.tiltDeg,
            };
            return;
          }
          const base = twoRef.current;
          const scaleRatio = base.dist / m.dist;
          const nextLonDelta = Math.max(MIN_LON_DELTA, c.minLonDeltaRef?.current ?? 0, Math.min(MAX_LON_DELTA, base.lonDelta * scaleRatio));
          const { h } = c.sizeRef.current;
          const straighten = bridgeStraightenFactor(nextLonDelta, c.homeLatRef?.current.lat ?? v.lat, w / Math.max(1, h));

          let dAngle = m.angle - base.angle;
          if (dAngle > Math.PI) dAngle -= Math.PI * 2;
          if (dAngle < -Math.PI) dAngle += Math.PI * 2;
          const rawYaw = (((base.yawDeg - dAngle / D2R) % 360) + 360) % 360;
          // 우주 전환 직전(straighten > 0)에만 상한 클램프를 걸어 위성 모드 주 구간의 회전 감도를 유지
          const maxYaw = 180 * (1 - straighten);
          const nextYaw = straighten > 0
            ? (Math.max(-maxYaw, Math.min(maxYaw, wrap180(rawYaw))) + 360) % 360
            : rawYaw;

          const dyCentroid = base.cy - m.cy;
          if (Math.abs(dyCentroid) > 8) c.onUserAdjustTilt?.();
          const rawTilt = Math.max(0, Math.min(MAX_TILT_DEG, base.tiltDeg + dyCentroid * 0.24));
          const nextTilt = straighten > 0 ? Math.min(rawTilt, MAX_TILT_DEG * (1 - straighten)) : rawTilt;

          c.applyPose({ ...v, lonDelta: nextLonDelta, yawDeg: nextYaw, tiltDeg: nextTilt }, true);
          return;
        }

        if (touches.length === 1) {
          const t = touches[0];
          twoRef.current = null;
          if (!lastSingleRef.current) {
            lastSingleRef.current = { x: t.pageX, y: t.pageY, lx: t.locationX, ly: t.locationY };
            return;
          }
          const prev = lastSingleRef.current;
          const dx = t.pageX - prev.x;
          const dy = t.pageY - prev.y;
          const nextLx = prev.lx + dx;
          const nextLy = prev.ly + dy;
          lastSingleRef.current = { x: t.pageX, y: t.pageY, lx: nextLx, ly: nextLy };

          // 10px 이하 미세 손떨림은 롱프레스 대기 구간으로 간주해 팬·lastViewMoveMsRef 갱신을 막습니다.
          if (startLocRef.current) {
            if (Math.hypot(t.pageX - startLocRef.current.x, t.pageY - startLocRef.current.y) <= 10) {
              return;
            }
            clearLongPress();
            startLocRef.current = null;
          }

          if (c.orbitModeRef.current) {
            c.onUserAdjustTilt?.();
            const nextYaw = (((v.yawDeg - dx * 0.35) % 360) + 360) % 360;
            const nextTilt = Math.max(0, Math.min(MAX_TILT_DEG, v.tiltDeg - dy * 0.25));
            c.applyPose({ ...v, yawDeg: nextYaw, tiltDeg: nextTilt }, false);
          } else {
            // 3D 지면 레이캐스트(낮은 각도 원근 폭주 상한 포함)로 손가락 이동량에 맞춰 이동
            const hit = c.panByScreenDelta(prev.lx, prev.ly, nextLx, nextLy);
            if (hit) {
              c.applyPose({ ...v, lat: hit.lat, lon: hit.lon }, true);
            }
          }
        }
      },

      onPanResponderRelease: () => {
        clearLongPress();
        lastSingleRef.current = null;
        startLocRef.current = null;
        twoRef.current = null;
        ctxRef.current.notifySettled(ctxRef.current.viewRef.current);
      },

      onPanResponderTerminate: () => {
        clearLongPress();
        lastSingleRef.current = null;
        startLocRef.current = null;
        twoRef.current = null;
        ctxRef.current.notifySettled(ctxRef.current.viewRef.current);
      },
    }),
  ).current;
}
