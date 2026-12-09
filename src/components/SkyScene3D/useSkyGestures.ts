import type React from 'react';
import { useRef } from 'react';
import { PanResponder } from 'react-native';
import {
  P_FADE_START,
  P_FOV_END,
  pinchRateFromSamples,
  progressFromPinch,
} from '../../utils/navigation/zoomContinuum';
import { markCameraEvent } from '../../utils/perf/cameraPerfTrace';
import { useCelestialStore } from '../../store/useCelestialStore';
import { P_BASE, TELE_MAX, TELE_MIN } from './SkyScene3DTypes';

export interface SkyGesturesContext {
  disableGesturesRef: React.MutableRefObject<boolean>;
  cameraAzimuthPropRef: React.MutableRefObject<number | undefined>;
  markAdjustingRef: React.MutableRefObject<(on: boolean) => void>;
  requestRender: (frames?: number) => void;
  cancelSettleRef: React.MutableRefObject<() => void>;
  settleZoomRef: React.MutableRefObject<(rate: number) => void>;
  pinchSamplesRef: React.MutableRefObject<Array<{ t: number; p: number }>>;
  tapStartMsRef: React.MutableRefObject<number>;
  trackingTargetRef: React.MutableRefObject<any>;
  onSelectTrackingTargetRef: React.MutableRefObject<((target: any) => void) | undefined>;
  longPressTimerRef: React.MutableRefObject<ReturnType<typeof setTimeout> | null>;
  touchStartLocRef: React.MutableRefObject<{ x: number; y: number } | null>;
  lastTouchRef: React.MutableRefObject<{ x: number; y: number } | null>;
  pinchDistRef: React.MutableRefObject<number | null>;
  pinchTeleRef: React.MutableRefObject<number>;
  pinchZoomProgressRef: React.MutableRefObject<number>;
  pinchFovRef: React.MutableRefObject<number>;
  teleRef: React.MutableRefObject<number>;
  zoomProgressRef: React.MutableRefObject<number>;
  fovRef: React.MutableRefObject<number>;
  onChangeTelephotoRef: React.MutableRefObject<((x: number) => void) | undefined>;
  applyZoomProgressRef: React.MutableRefObject<(p: number, opts?: { force?: boolean; keepCenter?: boolean }) => void>;
  divingAnimFrameRef: React.MutableRefObject<number | null>;
  setDivingLocation: (loc: { latitude: number; longitude: number } | null) => void;
  setPendingPick: (pick: { latitude: number; longitude: number; sameCell: boolean } | null) => void;
  lastAzUpdateMsRef: React.MutableRefObject<number>;
  lastSentAzElevRef: React.MutableRefObject<{ az: number; el: number }>;
  viewSizeRef: React.MutableRefObject<{ w: number; h: number }>;
  cameraAzRef: React.MutableRefObject<number>;
  cameraElevRef: React.MutableRefObject<number>;
  savedGroundElevRef: React.MutableRefObject<number>;
  pickEnabledRef: React.MutableRefObject<boolean>;
  doPickRef: React.MutableRefObject<(x: number, y: number) => void>;
  setCameraFov: (fov: number) => void;
  setCameraAzimuth: (az: number) => void;
  setCameraElevation: (el: number) => void;
}

function getTouchDist(touches: any[]): number {
  if (touches.length < 2) return 0;
  const dx = touches[0].pageX - touches[1].pageX;
  const dy = touches[0].pageY - touches[1].pageY;
  return Math.sqrt(dx * dx + dy * dy);
}

export function useSkyGestures(ctx: SkyGesturesContext) {
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  const pinchSkyRef = useRef(false);
  const pinchAtMinRef = useRef(false);

  const beginPinch = (dist: number) => {
    const c = ctxRef.current;
    let tele = c.teleRef.current;
    let p = c.zoomProgressRef.current;
    if (p <= P_FOV_END) {
      const eq = Math.max(TELE_MIN, Math.min(TELE_MAX, 60 / Math.max(1, (30 + p * 90) / tele)));
      if (Math.abs(p - P_BASE) > 1e-4 || Math.abs(eq - tele) > 1e-4) {
        c.teleRef.current = eq;
        c.onChangeTelephotoRef.current?.(Math.round(eq * 10) / 10);
        c.applyZoomProgressRef.current(P_BASE, { force: true });
        tele = eq;
        p = P_BASE;
      }
    }
    c.pinchDistRef.current = dist;
    c.pinchTeleRef.current = tele;
    c.pinchZoomProgressRef.current = p;
    c.pinchFovRef.current = c.fovRef.current;
    pinchSkyRef.current = c.zoomProgressRef.current > P_FOV_END;
    pinchAtMinRef.current = !pinchSkyRef.current && tele <= TELE_MIN + 1e-3;
  };

  return useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () =>
        !ctxRef.current.disableGesturesRef.current && ctxRef.current.cameraAzimuthPropRef.current === undefined,
      onMoveShouldSetPanResponder: (evt, gs) =>
        !ctxRef.current.disableGesturesRef.current &&
        ctxRef.current.cameraAzimuthPropRef.current === undefined &&
        (Math.abs(gs.dx) > 4 || Math.abs(gs.dy) > 4 || evt.nativeEvent.touches.length >= 2),
      onStartShouldSetPanResponderCapture: (evt) =>
        !ctxRef.current.disableGesturesRef.current && evt.nativeEvent.touches.length >= 2,
      onMoveShouldSetPanResponderCapture: (evt) =>
        !ctxRef.current.disableGesturesRef.current && evt.nativeEvent.touches.length >= 2,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (evt) => {
        const c = ctxRef.current;
        useCelestialStore.getState().setGestureBlocked(true);
        c.markAdjustingRef.current(true);
        c.requestRender(4);
        c.cancelSettleRef.current();
        c.pinchSamplesRef.current = [];
        c.tapStartMsRef.current = evt.nativeEvent?.timestamp ?? Date.now();
        if (c.trackingTargetRef.current && c.onSelectTrackingTargetRef.current) {
          c.onSelectTrackingTargetRef.current(null);
        }
        const touches = evt.nativeEvent.touches;
        if (touches.length >= 2) {
          if (c.longPressTimerRef.current) {
            clearTimeout(c.longPressTimerRef.current);
            c.longPressTimerRef.current = null;
          }
          c.touchStartLocRef.current = null;
          beginPinch(getTouchDist(touches));
          c.setPendingPick(null);
        } else {
          c.lastTouchRef.current = { x: touches[0].pageX, y: touches[0].pageY };
          c.touchStartLocRef.current = { x: touches[0].pageX, y: touches[0].pageY };
          if (c.longPressTimerRef.current) {
            clearTimeout(c.longPressTimerRef.current);
            c.longPressTimerRef.current = null;
          }
        }
      },
      onPanResponderMove: (evt) => {
        const c = ctxRef.current;
        c.requestRender(2);
        const touches = evt.nativeEvent.touches;
        if (touches.length >= 2) {
          if (c.longPressTimerRef.current) {
            clearTimeout(c.longPressTimerRef.current);
            c.longPressTimerRef.current = null;
          }
          c.touchStartLocRef.current = null;
          if (c.pinchDistRef.current === null) {
            beginPinch(getTouchDist(touches));
            c.pinchSamplesRef.current = [];
            return;
          }
          const dist = getTouchDist(touches);
          if (dist > 0) {
            if (c.divingAnimFrameRef.current) {
              cancelAnimationFrame(c.divingAnimFrameRef.current);
              c.divingAnimFrameRef.current = null;
              c.setDivingLocation(null);
              beginPinch(dist);
            }
            const distRatio = (c.pinchDistRef.current ?? dist) / dist;
            if (pinchSkyRef.current || (pinchAtMinRef.current && distRatio > 1)) {
              if (!pinchSkyRef.current) {
                pinchSkyRef.current = true;
                c.pinchZoomProgressRef.current = P_FOV_END;
              }
              const nextP = progressFromPinch(c.pinchZoomProgressRef.current, distRatio);
              if (nextP <= P_FOV_END) {
                c.teleRef.current = TELE_MIN;
                c.onChangeTelephotoRef.current?.(TELE_MIN);
                c.applyZoomProgressRef.current(P_BASE, { force: true });
                pinchSkyRef.current = false;
                pinchAtMinRef.current = false;
                c.pinchDistRef.current = dist;
                c.pinchTeleRef.current = TELE_MIN;
                c.pinchZoomProgressRef.current = P_BASE;
              } else {
                c.applyZoomProgressRef.current(nextP);
              }
            } else {
              const nextTele = Math.max(TELE_MIN, Math.min(TELE_MAX, c.pinchTeleRef.current / distRatio));
              if (Math.abs(nextTele - c.teleRef.current) > 1e-3) {
                c.teleRef.current = nextTele;
                c.onChangeTelephotoRef.current?.(Math.round(nextTele * 10) / 10);
              }
              c.applyZoomProgressRef.current(P_BASE);
            }
            const samples = c.pinchSamplesRef.current;
            const tNow = Date.now();
            samples.push({ t: tNow, p: c.zoomProgressRef.current });
            while (samples.length > 2 && tNow - samples[0].t > 100) samples.shift();
            markCameraEvent('pinch');
            const nowZoom = Date.now();
            if (nowZoom - c.lastAzUpdateMsRef.current > 120 && c.zoomProgressRef.current <= P_FOV_END) {
              c.lastAzUpdateMsRef.current = nowZoom;
              markCameraEvent('reactZoom');
              c.setCameraFov(c.fovRef.current);
            }
          }
        } else {
          if (c.touchStartLocRef.current) {
            const dx = touches[0].pageX - (c.lastTouchRef.current?.x ?? touches[0].pageX);
            const dy = touches[0].pageY - (c.lastTouchRef.current?.y ?? touches[0].pageY);
            if (Math.hypot(dx, dy) > 10) {
              if (c.longPressTimerRef.current) {
                clearTimeout(c.longPressTimerRef.current);
                c.longPressTimerRef.current = null;
              }
              c.touchStartLocRef.current = null;
            }
          }
          if (c.lastTouchRef.current && c.zoomProgressRef.current < P_FADE_START) {
            const dx = touches[0].pageX - c.lastTouchRef.current.x;
            const dy = touches[0].pageY - c.lastTouchRef.current.y;
            if (Math.abs(dx) > 0.1 || Math.abs(dy) > 0.1) markCameraEvent('drag');
            const vh = Math.max(200, c.viewSizeRef.current.h || 844);
            const fovDeg = Math.max(1, Math.min(120, c.fovRef.current || 60));
            const degPerPx = ((2 * Math.tan((fovDeg * Math.PI) / 360)) / vh) * (180 / Math.PI);
            const cosEl = Math.max(0.25, Math.cos((c.cameraElevRef.current * Math.PI) / 180));
            const rawAz = c.cameraAzRef.current - (dx * degPerPx) / cosEl;
            const nextAz = c.zoomProgressRef.current > P_FOV_END ? rawAz : (rawAz + 360) % 360;
            c.cameraAzRef.current = nextAz;
            if (c.zoomProgressRef.current <= P_FOV_END) {
              const minElev = -45;
              c.cameraElevRef.current = Math.max(minElev, Math.min(85, c.cameraElevRef.current + dy * degPerPx));
              c.savedGroundElevRef.current = c.cameraElevRef.current;
            }
          }
          c.lastTouchRef.current = { x: touches[0].pageX, y: touches[0].pageY };
          c.pinchDistRef.current = null;
          const nowAz = Date.now();
          if (nowAz - c.lastAzUpdateMsRef.current > 250) {
            const dAz = Math.abs(((c.cameraAzRef.current - c.lastSentAzElevRef.current.az + 540) % 360) - 180);
            const dEl = Math.abs(c.cameraElevRef.current - c.lastSentAzElevRef.current.el);
            if (dAz >= 0.2 || dEl >= 0.2) {
              c.lastAzUpdateMsRef.current = nowAz;
              c.lastSentAzElevRef.current.az = c.cameraAzRef.current;
              c.lastSentAzElevRef.current.el = c.cameraElevRef.current;
              markCameraEvent('reactAzEl');
              c.setCameraAzimuth(c.cameraAzRef.current);
              c.setCameraElevation(c.cameraElevRef.current);
            }
          }
        }
      },
      onPanResponderRelease: (evt) => {
        const c = ctxRef.current;
        const wasTap =
          c.pickEnabledRef.current &&
          c.touchStartLocRef.current !== null &&
          c.pinchDistRef.current === null &&
          c.pinchSamplesRef.current.length === 0 &&
          c.zoomProgressRef.current <= P_FOV_END &&
          (evt?.nativeEvent?.timestamp ?? Date.now()) - c.tapStartMsRef.current < 350;
        const tapX = evt?.nativeEvent?.locationX;
        const tapY = evt?.nativeEvent?.locationY;
        if (wasTap && typeof tapX === 'number' && typeof tapY === 'number') c.doPickRef.current(tapX, tapY);
        if (c.longPressTimerRef.current) {
          clearTimeout(c.longPressTimerRef.current);
          c.longPressTimerRef.current = null;
        }
        c.touchStartLocRef.current = null;
        c.lastTouchRef.current = null;
        c.pinchDistRef.current = null;
        c.lastSentAzElevRef.current.az = c.cameraAzRef.current;
        c.lastSentAzElevRef.current.el = c.cameraElevRef.current;
        c.setCameraAzimuth(c.cameraAzRef.current);
        c.setCameraElevation(c.cameraElevRef.current);
        const hadPinchOrOverlay = c.pinchSamplesRef.current.length > 0 || c.zoomProgressRef.current > P_FOV_END;
        if (hadPinchOrOverlay) {
          c.setCameraFov(c.fovRef.current);
          if (c.zoomProgressRef.current > P_FOV_END) c.settleZoomRef.current(pinchRateFromSamples(c.pinchSamplesRef.current));
        }
        c.pinchSamplesRef.current = [];
        c.requestRender(5);
        useCelestialStore.getState().setGestureBlocked(false);
        c.markAdjustingRef.current(false);
      },
      onPanResponderTerminate: () => {
        const c = ctxRef.current;
        if (c.longPressTimerRef.current) {
          clearTimeout(c.longPressTimerRef.current);
          c.longPressTimerRef.current = null;
        }
        c.touchStartLocRef.current = null;
        c.lastTouchRef.current = null;
        c.pinchDistRef.current = null;
        c.lastSentAzElevRef.current.az = c.cameraAzRef.current;
        c.lastSentAzElevRef.current.el = c.cameraElevRef.current;
        c.setCameraAzimuth(c.cameraAzRef.current);
        c.setCameraElevation(c.cameraElevRef.current);
        const hadPinchOrOverlay = c.pinchSamplesRef.current.length > 0 || c.zoomProgressRef.current > P_FOV_END;
        c.pinchSamplesRef.current = [];
        if (hadPinchOrOverlay) {
          c.setCameraFov(c.fovRef.current);
          if (c.zoomProgressRef.current > P_FOV_END) c.settleZoomRef.current(0);
        }
        c.requestRender(3);
        useCelestialStore.getState().setGestureBlocked(false);
        c.markAdjustingRef.current(false);
      },
    }),
  ).current;
}
