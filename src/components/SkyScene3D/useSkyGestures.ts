import type React from 'react';
import { useEffect, useRef } from 'react';
import { PanResponder, Platform } from 'react-native';
import {
  P_FADE_START,
  P_FOV_END,
  isPitchLocked,
  pinchRateFromSamples,
  progressFromPinch,
} from '../../utils/navigation/zoomContinuum';
import { markCameraEvent } from '../../utils/perf/cameraPerfTrace';
import { useCelestialStore } from '../../store/useCelestialStore';
import type { PickedTarget } from '../../utils/terrain/demPick';
import { P_BASE, TELE_MAX, TELE_MIN, type SkyContextMenuPick } from './SkyScene3DTypes';

export interface SkyGesturesContext {
  isActive: boolean;
  isActiveRef: React.MutableRefObject<boolean>;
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
  eyeHeightRef?: React.MutableRefObject<number | undefined>;
  fovRef: React.MutableRefObject<number>;
  onChangeTelephotoRef: React.MutableRefObject<((x: number) => void) | undefined>;
  onPinchZoomStateRef?: React.MutableRefObject<((active: boolean) => void) | undefined>;
  onZoomMinLimitRef?: React.MutableRefObject<(() => void) | undefined>;
  applyZoomProgressRef: React.MutableRefObject<(p: number, opts?: { force?: boolean; keepCenter?: boolean; resetToHome?: boolean; skipBridgeSync?: boolean }) => void>;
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
  pickAtRef?: React.MutableRefObject<(x: number, y: number) => PickedTarget | null>;
  doPickRef: React.MutableRefObject<(x: number, y: number) => void>;
  onContextMenuPickRef?: React.MutableRefObject<((info: SkyContextMenuPick) => void) | undefined>;
  dragInertiaActiveRef?: React.MutableRefObject<boolean>;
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

type VelSample = { t: number; dAz: number; dEl: number };

/** 세로 화면에서 일반/광각은 1.75× 회전 감도를, 초망원(<20°)은 정밀 조준을 위해 1.15×로 완만히 낮춥니다. */
function computeDragDegPerPx(fovDeg: number, vh: number): number {
  const tGain = Math.max(0, Math.min(1, (fovDeg - 8) / 22));
  return ((2 * Math.tan((fovDeg * Math.PI) / 360)) / vh) * (180 / Math.PI) * (1.15 + 0.6 * tGain);
}

function applySingleFingerDrag(c: SkyGesturesContext, dx: number, dy: number, vSamples: VelSample[]): void {
  if (Math.abs(dx) > 0.1 || Math.abs(dy) > 0.1) markCameraEvent('drag');
  const degPerPx = computeDragDegPerPx(Math.max(1, Math.min(120, c.fovRef.current || 60)), Math.max(200, c.viewSizeRef.current.h || 844));
  const dAz = -(dx * degPerPx) / Math.max(0.25, Math.cos((c.cameraElevRef.current * Math.PI) / 180));
  const rawAz = c.cameraAzRef.current + dAz;
  c.cameraAzRef.current = c.zoomProgressRef.current > P_FOV_END ? rawAz : ((rawAz % 360) + 360) % 360;
  let dEl = 0;
  if (!isPitchLocked(c.zoomProgressRef.current, c.eyeHeightRef?.current)) {
    const prevEl = c.cameraElevRef.current;
    c.cameraElevRef.current = Math.max(-45, Math.min(85, prevEl + dy * degPerPx));
    dEl = c.cameraElevRef.current - prevEl;
    c.savedGroundElevRef.current = c.cameraElevRef.current;
  }
  const tNow = Date.now();
  vSamples.push({ t: tNow, dAz, dEl });
  while (vSamples.length > 2 && tNow - vSamples[0].t > 90) vSamples.shift();
}

function launchDragInertia(
  ctxRef: React.MutableRefObject<SkyGesturesContext>,
  samplesRef: React.MutableRefObject<VelSample[]>,
  rafRef: React.MutableRefObject<number | null>,
): void {
  if (rafRef.current !== null) { cancelAnimationFrame(rafRef.current); rafRef.current = null; }
  const c = ctxRef.current;
  if (c.dragInertiaActiveRef) c.dragInertiaActiveRef.current = false;
  const samples = samplesRef.current;
  samplesRef.current = [];
  if (samples.length < 2 || c.zoomProgressRef.current >= P_FADE_START) return;
  const last = samples[samples.length - 1];
  if (Date.now() - last.t > 70) return;
  const dtSec = Math.max(0.016, (last.t - samples[0].t) / 1000);
  let sumAz = 0, sumEl = 0;
  for (let i = 1; i < samples.length; i++) { sumAz += samples[i].dAz; sumEl += samples[i].dEl; }
  let vAz = Math.max(-420, Math.min(420, sumAz / dtSec));
  let vEl = Math.max(-420, Math.min(420, sumEl / dtSec));
  if (Math.hypot(vAz, vEl) < 28) return;
  if (c.dragInertiaActiveRef) c.dragInertiaActiveRef.current = true;
  let prevMs = performance.now();
  const tick = () => {
    const cur = ctxRef.current;
    if (!cur.isActiveRef.current || cur.zoomProgressRef.current >= P_FADE_START || cur.trackingTargetRef.current) {
      rafRef.current = null;
      if (cur.dragInertiaActiveRef) cur.dragInertiaActiveRef.current = false;
      return;
    }
    const tMs = performance.now();
    const stepSec = Math.min(0.05, Math.max(0.001, (tMs - prevMs) / 1000));
    prevMs = tMs;
    const decay = Math.exp(-stepSec / 0.17);
    const rawAz = cur.cameraAzRef.current + vAz * stepSec;
    cur.cameraAzRef.current = cur.zoomProgressRef.current > P_FOV_END ? rawAz : ((rawAz % 360) + 360) % 360;
    if (!isPitchLocked(cur.zoomProgressRef.current, cur.eyeHeightRef?.current)) {
      cur.cameraElevRef.current = Math.max(-45, Math.min(85, cur.cameraElevRef.current + vEl * stepSec));
      cur.savedGroundElevRef.current = cur.cameraElevRef.current;
    }
    vAz *= decay; vEl *= decay;
    cur.requestRender(2);
    if (Math.hypot(vAz, vEl) > 6) { rafRef.current = requestAnimationFrame(tick); return; }
    rafRef.current = null;
    if (cur.dragInertiaActiveRef) cur.dragInertiaActiveRef.current = false;
    cur.lastSentAzElevRef.current.az = cur.cameraAzRef.current;
    cur.lastSentAzElevRef.current.el = cur.cameraElevRef.current;
    cur.setCameraAzimuth(cur.cameraAzRef.current);
    cur.setCameraElevation(cur.cameraElevRef.current);
    cur.requestRender(4);
  };
  rafRef.current = requestAnimationFrame(tick);
}

export function useSkyGestures(ctx: SkyGesturesContext) {
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const pinchSkyRef = useRef(false);
  const pinchAtMinRef = useRef(false);
  const pinchZoomActiveRef = useRef(false);
  const minLimitFiredInPinchRef = useRef(false);
  const pinchTriggeredDiveRef = useRef(false);
  const endPinchZoom = () => {
    if (pinchZoomActiveRef.current) {
      pinchZoomActiveRef.current = false;
      ctxRef.current.onPinchZoomStateRef?.current?.(false);
    }
    minLimitFiredInPinchRef.current = false;
  };
  const dragVelSamplesRef = useRef<VelSample[]>([]);
  const inertiaRafRef = useRef<number | null>(null);
  const stopInertia = () => {
    if (inertiaRafRef.current !== null) { cancelAnimationFrame(inertiaRafRef.current); inertiaRafRef.current = null; }
    if (ctxRef.current.dragInertiaActiveRef) ctxRef.current.dragInertiaActiveRef.current = false;
  };
  useEffect(() => stopInertia, []);
  useEffect(() => {
    if (!ctx.isActive) stopInertia();
  }, [ctx.isActive]);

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
    minLimitFiredInPinchRef.current = false;
    if (!pinchSkyRef.current && !pinchZoomActiveRef.current) {
      pinchZoomActiveRef.current = true;
      c.onPinchZoomStateRef?.current?.(true);
    }
  };

  return useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: (evt) => {
        if (Platform.OS === 'web') {
          const btn = (evt?.nativeEvent as any)?.button;
          if (typeof btn === 'number' && btn !== 0) return false;
        }
        return !ctxRef.current.disableGesturesRef.current && ctxRef.current.cameraAzimuthPropRef.current === undefined;
      },
      onMoveShouldSetPanResponder: (evt, gs) => {
        if (Platform.OS === 'web') {
          const btn = (evt?.nativeEvent as any)?.button;
          if (typeof btn === 'number' && btn !== 0) return false;
        }
        return (
          !ctxRef.current.disableGesturesRef.current &&
          ctxRef.current.cameraAzimuthPropRef.current === undefined &&
          (Math.abs(gs.dx) > 4 || Math.abs(gs.dy) > 4 || evt.nativeEvent.touches.length >= 2)
        );
      },
      onStartShouldSetPanResponderCapture: (evt) =>
        !ctxRef.current.disableGesturesRef.current && evt.nativeEvent.touches.length >= 2,
      onMoveShouldSetPanResponderCapture: (evt) =>
        !ctxRef.current.disableGesturesRef.current && evt.nativeEvent.touches.length >= 2,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (evt) => {
        const c = ctxRef.current;
        stopInertia();
        dragVelSamplesRef.current = [];
        pinchTriggeredDiveRef.current = false;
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
          dragVelSamplesRef.current = [];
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
            if (pinchTriggeredDiveRef.current && c.divingAnimFrameRef.current) return;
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
                endPinchZoom();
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
                const wasDiving = Boolean(c.divingAnimFrameRef.current);
                c.applyZoomProgressRef.current(nextP);
                if (!wasDiving && c.divingAnimFrameRef.current) {
                  pinchTriggeredDiveRef.current = true;
                  return;
                }
              }
            } else {
              if (!pinchZoomActiveRef.current) {
                pinchZoomActiveRef.current = true;
                c.onPinchZoomStateRef?.current?.(true);
              }
              const rawTele = c.pinchTeleRef.current / distRatio;
              const nextTele = Math.max(TELE_MIN, Math.min(TELE_MAX, rawTele));
              if (rawTele < TELE_MIN - 0.025) {
                if (!minLimitFiredInPinchRef.current) {
                  minLimitFiredInPinchRef.current = true;
                  c.onZoomMinLimitRef?.current?.();
                }
              } else if (rawTele >= TELE_MIN + 0.04) {
                minLimitFiredInPinchRef.current = false;
              }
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
            applySingleFingerDrag(c, touches[0].pageX - c.lastTouchRef.current.x, touches[0].pageY - c.lastTouchRef.current.y, dragVelSamplesRef.current);
          }
          c.lastTouchRef.current = { x: touches[0].pageX, y: touches[0].pageY };
          c.pinchDistRef.current = null;
        }
      },
      onPanResponderRelease: (evt) => {
        const c = ctxRef.current;
        const wasTap =
          Platform.OS !== 'web' &&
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
        const triggeredDive = pinchTriggeredDiveRef.current;
        pinchTriggeredDiveRef.current = false;
        const hadPinchOrOverlay = c.pinchSamplesRef.current.length > 0 || c.zoomProgressRef.current > P_FOV_END;
        if (triggeredDive && c.divingAnimFrameRef.current) {
          c.pinchSamplesRef.current = [];
          endPinchZoom();
          c.requestRender(5);
          useCelestialStore.getState().setGestureBlocked(false);
          c.markAdjustingRef.current(false);
          return;
        }
        if (hadPinchOrOverlay) {
          c.setCameraFov(c.fovRef.current);
          if (c.zoomProgressRef.current > P_FOV_END) c.settleZoomRef.current(pinchRateFromSamples(c.pinchSamplesRef.current));
        } else if (!wasTap) {
          launchDragInertia(ctxRef, dragVelSamplesRef, inertiaRafRef);
        }
        c.pinchSamplesRef.current = [];
        endPinchZoom();
        c.requestRender(5);
        useCelestialStore.getState().setGestureBlocked(false);
        c.markAdjustingRef.current(false);
      },
      onPanResponderTerminate: () => {
        const c = ctxRef.current;
        stopInertia();
        dragVelSamplesRef.current = [];
        pinchTriggeredDiveRef.current = false;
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
        const triggeredDive = pinchTriggeredDiveRef.current;
        pinchTriggeredDiveRef.current = false;
        const hadPinchOrOverlay = c.pinchSamplesRef.current.length > 0 || c.zoomProgressRef.current > P_FOV_END;
        c.pinchSamplesRef.current = [];
        endPinchZoom();
        if (hadPinchOrOverlay && !(triggeredDive && c.divingAnimFrameRef.current)) {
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
