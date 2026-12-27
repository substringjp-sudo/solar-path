/**
 * stageDialActions.ts — SkyScene3D의 단계 전환(착륙·우주 진입) 및 위성·우주 다이얼 적용 헬퍼.
 */
import {
  altitudeForProgress,
  easeInOutCubic,
  HANDOFF_ALT_M,
  mapZoomRate,
  P_GLOBE_FADE_END,
  P_GLOBE_FADE_START,
  P_HANDOFF,
  P_MAX,
  P_SATELLITE_MAX,
} from '../../utils/navigation/zoomContinuum';
import { useCelestialStore } from '../../store/useCelestialStore';
import type { C1 } from './skyScene3DState';

/** 내려오던 착륙을 멈춥니다(다시 올라가기 전에). */
export function cancelDive(c: Pick<C1, 'divingAnimFrameRef' | 'setDivingLocation'>): void {
  if (c.divingAnimFrameRef.current === null) return;
  cancelAnimationFrame(c.divingAnimFrameRef.current);
  c.divingAnimFrameRef.current = null;
  c.setDivingLocation(null);
}

export function buildStageDialActions(c: C1) {
  const animateProgress = (from: number, target: number, duration: number) => {
    const stepOpts = (force: boolean) => (force ? { force: true, keepCenter: true } : { keepCenter: true });
    if (Math.abs(target - from) < 1e-4 || duration <= 0) {
      c.applyZoomProgressRef.current(target, stepOpts(true));
      return;
    }
    const t0 = performance.now();
    const step = () => {
      const t = Math.max(0, Math.min(1, (performance.now() - t0) / duration));
      const p = from + (target - from) * easeInOutCubic(t);
      if (t < 1) {
        c.applyZoomProgressRef.current(p, stepOpts(false));
        c.settleFrameRef.current = requestAnimationFrame(step);
      } else {
        c.settleFrameRef.current = null;
        c.applyZoomProgressRef.current(target, stepOpts(true));
      }
    };
    c.settleFrameRef.current = requestAnimationFrame(step);
  };

  return {
    enterSpaceFromSatellite: () => {
      if (c.overrideSceneTimeMsRef.current !== null || c.remoteViewRef.current !== null) return;
      c.cancelSettleRef.current();
      cancelDive(c);
      const from = Math.max(P_HANDOFF, c.zoomProgressRef.current);
      const target = 2.35;
      const duration = Math.round(1150 + 550 * Math.max(0, target - from));
      animateProgress(from, target, duration);
    },
    landToGround: () => {
      if (c.overrideSceneTimeMsRef.current !== null || c.remoteViewRef.current !== null) return;
      // 착륙은 한 길(`startDivingLanding`): 눈높이 1.6 m · 줌 1× · 떠나기 전 상하 시선으로 끝납니다.
      c.startDivingLandingRef.current(c.homeRef.current.latitude, c.homeRef.current.longitude);
    },
    setSatelliteDial: (patch: { altKm?: number; fovZoom?: number; tiltDeg?: number; yawDeg?: number; exagScale?: number }) => {
      if (patch.altKm !== undefined && Number.isFinite(patch.altKm)) {
        const vs = c.viewSizeRef.current;
        const rate = mapZoomRate(c.homeRef.current.latitude, Math.max(0.3, vs.w / Math.max(1, vs.h)));
        const rawP = P_HANDOFF + Math.log(Math.max(1, (patch.altKm * 1000) / HANDOFF_ALT_M)) / rate;
        c.applyZoomProgressRef.current(Math.max(P_HANDOFF, Math.min(P_SATELLITE_MAX, rawP)), { force: true, keepCenter: true });
      }
      if (patch.fovZoom !== undefined || patch.tiltDeg !== undefined || patch.yawDeg !== undefined || patch.exagScale !== undefined) {
        c.satelliteBridgeRef.current?.setDialView?.(patch);
      }
    },
    setGlobeDial: (patch: { distKm?: number; fovZoom?: number; latDeg?: number; lonDeg?: number; lat?: number; lon?: number }) => {
      if (patch.distKm !== undefined && Number.isFinite(patch.distKm)) {
        const vs = c.viewSizeRef.current;
        const rate = mapZoomRate(c.homeRef.current.latitude, Math.max(0.3, vs.w / Math.max(1, vs.h)));
        const rawP = P_HANDOFF + Math.log(Math.max(1, (patch.distKm * 1000) / HANDOFF_ALT_M)) / rate;
        c.applyZoomProgressRef.current(Math.max(P_GLOBE_FADE_END + 0.01, Math.min(P_MAX, rawP)), { force: true, keepCenter: true });
        useCelestialStore.getState().patchStageTelemetry({ globeDistKm: patch.distKm });
      }
      const latIn = patch.latDeg ?? patch.lat;
      const lonIn = patch.lonDeg ?? patch.lon;
      if (latIn !== undefined || lonIn !== undefined) {
        const cur = c.mapCenterRef.current;
        const nextLat = latIn !== undefined ? Math.max(-85, Math.min(85, latIn)) : cur.latitude;
        const nextLon = lonIn !== undefined ? ((((lonIn + 180) % 360) + 360) % 360) - 180 : cur.longitude;
        c.obliqueAnchorRef.current = null;
        c.mapCenterRef.current = { latitude: nextLat, longitude: nextLon };
        c.mapGlobeRef.current?.setView({ center: c.mapCenterRef.current });
        useCelestialStore.getState().patchStageTelemetry({ globeLat: nextLat, globeLon: nextLon });
      }
      if (patch.fovZoom !== undefined && Number.isFinite(patch.fovZoom)) {
        const fz = Math.max(0.5, Math.min(3.0, patch.fovZoom));
        c.mapGlobeRef.current?.setView({ fovZoom: fz });
        useCelestialStore.getState().patchStageTelemetry({ globeZoomX: fz });
      }
    },
  };
}

export function syncStageToStore(
  zoomProgress: number,
  isGlobeMode: boolean,
  homeLat: number,
  aspect: number,
  center: { latitude: number; longitude: number },
): void {
  const stage = zoomProgress < P_HANDOFF ? 'ground' : isGlobeMode ? 'space' : 'satellite';
  const st = useCelestialStore.getState();
  if (st.viewStage !== stage) st.setViewStage(stage);
  if (stage === 'space' || zoomProgress >= P_GLOBE_FADE_START) {
    const distKm = altitudeForProgress(zoomProgress, homeLat, Math.max(0.3, aspect)) / 1000;
    st.patchStageTelemetry({
      globeLat: center.latitude,
      globeLon: center.longitude,
      globeDistKm: Math.max(1500, Math.min(40000, distKm)),
    });
  }
}
