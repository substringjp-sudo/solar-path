/**
 * useSatelliteBridgeGestures.ts — 3D 광역 과장 지형(SatelliteBridge) 전용 터치 제스처 컨트롤러.
 *
 * - 1손가락 드래그: 기본(이동 모드)에서는 3D 지면 레이캐스트(`panByScreenDelta`)로 손가락 아래 지형이
 *   어떤 회전·기울기에서도 1:1로 딱 붙어 이동하며, 회전 모드에서는 Yaw·Tilt를 직접 조절합니다.
 * - 2손가락 제스처(항상 동작): 핀치 줌, 두 손가락 비틀기(Yaw 회전), 두 손가락 상하 드래그(3D 기울기).
 * - 길게 누르기(480ms): 해당 지형 좌표를 선택해 `onSelectLocation` 호출(착륙 카드 표시).
 */
import type React from 'react';
import { useEffect, useRef } from 'react';
import { PanResponder, Platform } from 'react-native';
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
  notifySettled: (final: BridgeGestureView, zoomedIn?: boolean) => void;
  panByScreenDelta: (x0: number, y0: number, x1: number, y1: number) => { lat: number; lon: number } | null;
  pickLatLon: (x: number, y: number) => { latitude: number; longitude: number } | null;
  onUserAdjustTilt?: () => void;
  homeLatRef?: React.MutableRefObject<{ lat: number; lon: number }>;
  /** 부모(줌 진행도 하한 P_HANDOFF)가 허용하는 가장 작은 지도 폭(°). 이보다 더 확대하면 부모가 되돌려 깜빡입니다. */
  minLonDeltaRef?: React.MutableRefObject<number>;
  /** 위성 단계의 가장 넓은 지도 폭(°). 지구본으로는 버튼으로만 넘어가므로 손짓은 여기서 멈춥니다. */
  maxLonDeltaRef?: React.MutableRefObject<number>;
  onSelectLocationRef: React.MutableRefObject<((coord: { latitude: number; longitude: number }) => void) | undefined>;
  containerRef?: React.RefObject<any>;
}

const MIN_LON_DELTA = 0.02;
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

  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => ctxRef.current.interactiveRef.current,
      onMoveShouldSetPanResponder: (_, gs) =>
        ctxRef.current.interactiveRef.current && (Math.abs(gs.dx) > 3 || Math.abs(gs.dy) > 3),
      onStartShouldSetPanResponderCapture: (evt) =>
        ctxRef.current.interactiveRef.current && evt.nativeEvent.touches.length >= 2,
      onMoveShouldSetPanResponderCapture: (evt) =>
        ctxRef.current.interactiveRef.current && evt.nativeEvent.touches.length >= 2,
      onPanResponderTerminationRequest: () => !ctxRef.current.interactiveRef.current,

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
        if (!c.interactiveRef.current) return;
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
          const nextLonDelta = Math.max(MIN_LON_DELTA, c.minLonDeltaRef?.current ?? 0, Math.min(MAX_LON_DELTA, c.maxLonDeltaRef?.current ?? MAX_LON_DELTA, base.lonDelta * scaleRatio));
          const { h } = c.sizeRef.current;
          const straighten = bridgeStraightenFactor(nextLonDelta, c.homeLatRef?.current.lat ?? v.lat, w / Math.max(1, h));

          let dAngle = m.angle - base.angle;
          if (dAngle > Math.PI) dAngle -= Math.PI * 2;
          if (dAngle < -Math.PI) dAngle += Math.PI * 2;
          const rawYaw = (((base.yawDeg - dAngle / D2R) % 360) + 360) % 360;
          // 우주 전환 직전(straighten > 0)에는 어느 방향이든 정북(0°)이 위로 오도록 비례 수렴합니다.
          const nextYaw = straighten > 0
            ? ((wrap180(rawYaw) * (1 - straighten)) + 360) % 360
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
        const zoomedIn = Boolean(twoRef.current && ctxRef.current.viewRef.current.lonDelta < twoRef.current.lonDelta * 0.999);
        lastSingleRef.current = null;
        startLocRef.current = null;
        twoRef.current = null;
        if (ctxRef.current.interactiveRef.current) {
          ctxRef.current.notifySettled(ctxRef.current.viewRef.current, zoomedIn);
        }
      },

      onPanResponderTerminate: () => {
        clearLongPress();
        const zoomedIn = Boolean(twoRef.current && ctxRef.current.viewRef.current.lonDelta < twoRef.current.lonDelta * 0.999);
        lastSingleRef.current = null;
        startLocRef.current = null;
        twoRef.current = null;
        if (ctxRef.current.interactiveRef.current) {
          ctxRef.current.notifySettled(ctxRef.current.viewRef.current, zoomedIn);
        }
      },
    }),
  ).current;

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return undefined;

    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    let zoomBurstStartLonDelta: number | null = null;
    const scheduleSettle = (isZoom = false) => {
      if (isZoom && zoomBurstStartLonDelta === null) {
        zoomBurstStartLonDelta = ctxRef.current.viewRef.current.lonDelta;
      }
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        settleTimer = null;
        const startD = zoomBurstStartLonDelta;
        zoomBurstStartLonDelta = null;
        if (!ctxRef.current.interactiveRef.current) return;
        const cur = ctxRef.current.viewRef.current;
        const zoomedIn = startD !== null && cur.lonDelta < startD * 0.999;
        ctxRef.current.notifySettled(cur, zoomedIn);
      }, 160);
    };

    const getNode = () => ctxRef.current.containerRef?.current as HTMLElement | null;

    const applyZoomFactor = (scaleRatio: number) => {
      const c = ctxRef.current;
      if (!c.interactiveRef.current) return;
      if (zoomBurstStartLonDelta === null) zoomBurstStartLonDelta = c.viewRef.current.lonDelta;
      const v = c.viewRef.current;
      const { w, h } = c.sizeRef.current;
      const nextLonDelta = Math.max(
        MIN_LON_DELTA,
        c.minLonDeltaRef?.current ?? 0,
        Math.min(MAX_LON_DELTA, c.maxLonDeltaRef?.current ?? MAX_LON_DELTA, v.lonDelta * scaleRatio),
      );
      const straighten = bridgeStraightenFactor(
        nextLonDelta,
        c.homeLatRef?.current.lat ?? v.lat,
        w / Math.max(1, h),
      );
      const maxYaw = 180 * (1 - straighten);
      const nextYaw = straighten > 0
        ? (Math.max(-maxYaw, Math.min(maxYaw, wrap180(v.yawDeg))) + 360) % 360
        : v.yawDeg;
      const nextTilt = straighten > 0 ? Math.min(v.tiltDeg, MAX_TILT_DEG * (1 - straighten)) : v.tiltDeg;
      c.applyPose({ ...v, lonDelta: nextLonDelta, yawDeg: nextYaw, tiltDeg: nextTilt }, true);
      scheduleSettle(true);
    };

    const onWheel = (e: WheelEvent) => {
      const c = ctxRef.current;
      if (!c.interactiveRef.current) return;
      const el = getNode();
      if (el && !el.contains(e.target as Node)) return;
      e.preventDefault();
      if (e.shiftKey && !e.ctrlKey && !e.metaKey) {
        const dir = e.deltaY > 0 ? -1 : 1;
        window.dispatchEvent(new CustomEvent('forescape:time-scrub', { detail: { deltaMinutes: dir * 10 } }));
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        const pinchStep = Math.max(-2.5, Math.min(2.5, -e.deltaY / 35));
        if (Math.abs(pinchStep) > 0.005) applyZoomFactor(Math.pow(1.12, -pinchStep));
        return;
      }
      const step = -Math.sign(e.deltaY) * Math.min(2, Math.max(0.35, Math.abs(e.deltaY) / 120));
      applyZoomFactor(Math.pow(1.14, -step));
    };

    let lastGestureScale = 1;
    const onGestureStart = (e: Event) => {
      if (!ctxRef.current.interactiveRef.current) return;
      e.preventDefault();
      const s = (e as { scale?: number }).scale;
      lastGestureScale = typeof s === 'number' && s > 0 ? s : 1;
    };
    const onGestureChange = (e: Event) => {
      if (!ctxRef.current.interactiveRef.current) return;
      e.preventDefault();
      const s = (e as { scale?: number }).scale;
      if (typeof s !== 'number' || s <= 0) return;
      const ratio = s / (lastGestureScale || 1);
      lastGestureScale = s;
      if (Math.abs(ratio - 1) > 0.002) applyZoomFactor(1 / ratio);
    };
    const onGestureEnd = (e: Event) => {
      if (!ctxRef.current.interactiveRef.current) return;
      e.preventDefault();
      lastGestureScale = 1;
    };

    let orbitDrag: { x: number; y: number } | null = null;
    const onPointerDown = (e: PointerEvent) => {
      const c = ctxRef.current;
      const el = getNode();
      if (!el || !c.interactiveRef.current || !el.contains(e.target as Node)) return;
      if (e.button === 2 || (e.button === 0 && e.altKey)) {
        e.preventDefault();
        orbitDrag = { x: e.clientX, y: e.clientY };
        if (el.style) el.style.cursor = 'grabbing';
      } else if (e.button === 0) {
        if (el.style) el.style.cursor = 'grabbing';
      }
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!orbitDrag) return;
      const c = ctxRef.current;
      if (!c.interactiveRef.current) {
        orbitDrag = null;
        return;
      }
      const dx = e.clientX - orbitDrag.x;
      const dy = e.clientY - orbitDrag.y;
      orbitDrag = { x: e.clientX, y: e.clientY };
      const v = c.viewRef.current;
      c.onUserAdjustTilt?.();
      const nextYaw = (((v.yawDeg - dx * 0.35) % 360) + 360) % 360;
      const nextTilt = Math.max(0, Math.min(MAX_TILT_DEG, v.tiltDeg - dy * 0.25));
      c.applyPose({ ...v, yawDeg: nextYaw, tiltDeg: nextTilt }, false);
    };
    const onPointerUp = () => {
      if (orbitDrag) {
        orbitDrag = null;
        ctxRef.current.notifySettled(ctxRef.current.viewRef.current);
      }
      const el = getNode();
      if (el?.style) el.style.cursor = 'grab';
    };
    const onContextMenu = (e: MouseEvent) => {
      const el = getNode();
      if (el && ctxRef.current.interactiveRef.current && el.contains(e.target as Node)) {
        e.preventDefault();
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const c = ctxRef.current;
      if (!c.interactiveRef.current) return;
      const k = e.key;
      const code = e.code;
      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        if (k === '=' || k === '+' || code === 'Equal' || code === 'NumpadAdd') {
          e.preventDefault();
          applyZoomFactor(1 / 1.18);
          return;
        }
        if (k === '-' || k === '_' || code === 'Minus' || code === 'NumpadSubtract') {
          e.preventDefault();
          applyZoomFactor(1.18);
          return;
        }
        if (k === '0' || code === 'Digit0' || code === 'Numpad0') {
          e.preventDefault();
          const v = c.viewRef.current;
          c.applyPose({ ...v, yawDeg: 0, tiltDeg: 0 }, true);
          scheduleSettle();
          return;
        }
        return;
      }
      if (e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const v = c.viewRef.current;
      const mult = e.shiftKey ? 2.5 : 1;
      const stepDeg = Math.max(0.02, v.lonDelta * 0.08) * mult;
      const yawRad = v.yawDeg * D2R;
      const cosLat = Math.max(0.2, Math.cos(v.lat * D2R));
      const panBy = (dLat: number, dLon: number) => {
        e.preventDefault();
        const nextLat = Math.max(-85, Math.min(85, v.lat + dLat));
        const nextLon = wrap180(v.lon + dLon);
        c.applyPose({ ...v, lat: nextLat, lon: nextLon }, true);
        scheduleSettle();
      };

      if (k === 'ArrowUp' || k === 'w' || k === 'W') {
        panBy(Math.cos(yawRad) * stepDeg, (Math.sin(yawRad) * stepDeg) / cosLat);
      } else if (k === 'ArrowDown' || k === 's' || k === 'S') {
        panBy(-Math.cos(yawRad) * stepDeg, -(Math.sin(yawRad) * stepDeg) / cosLat);
      } else if (k === 'ArrowRight' || k === 'd' || k === 'D') {
        panBy(-Math.sin(yawRad) * stepDeg, (Math.cos(yawRad) * stepDeg) / cosLat);
      } else if (k === 'ArrowLeft' || k === 'a' || k === 'A') {
        panBy(Math.sin(yawRad) * stepDeg, -(Math.cos(yawRad) * stepDeg) / cosLat);
      } else if (k === 'q' || k === 'Q' || code === 'KeyQ') {
        e.preventDefault();
        applyZoomFactor(1 / (e.shiftKey ? 1.4 : 1.18));
      } else if (k === 'e' || k === 'E' || code === 'KeyE') {
        e.preventDefault();
        applyZoomFactor(e.shiftKey ? 1.4 : 1.18);
      } else if (k === 'r' || k === 'R') {
        e.preventDefault();
        c.onUserAdjustTilt?.();
        const nextTilt = Math.max(0, Math.min(MAX_TILT_DEG, v.tiltDeg + 5 * mult));
        c.applyPose({ ...v, tiltDeg: nextTilt }, false);
        scheduleSettle();
      } else if (k === 'f' || k === 'F') {
        e.preventDefault();
        c.onUserAdjustTilt?.();
        const nextTilt = Math.max(0, Math.min(MAX_TILT_DEG, v.tiltDeg - 5 * mult));
        c.applyPose({ ...v, tiltDeg: nextTilt }, false);
        scheduleSettle();
      } else if (k === '=' || k === '+') {
        e.preventDefault();
        applyZoomFactor(1 / 1.18);
      } else if (k === '-' || k === '_') {
        e.preventDefault();
        applyZoomFactor(1.18);
      } else if (k === '0') {
        e.preventDefault();
        c.applyPose({ ...v, yawDeg: 0, tiltDeg: 0 }, true);
        scheduleSettle();
      }
    };

    const initEl = getNode();
    if (initEl?.style) initEl.style.cursor = 'grab';
    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKeyDown, { passive: false });
    window.addEventListener('gesturestart', onGestureStart, { passive: false });
    window.addEventListener('gesturechange', onGestureChange, { passive: false });
    window.addEventListener('gestureend', onGestureEnd, { passive: false });
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    window.addEventListener('contextmenu', onContextMenu);
    return () => {
      if (settleTimer) clearTimeout(settleTimer);
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('gesturestart', onGestureStart);
      window.removeEventListener('gesturechange', onGestureChange);
      window.removeEventListener('gestureend', onGestureEnd);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('contextmenu', onContextMenu);
    };
  }, []);

  return responder;
}
