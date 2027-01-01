/**
 * SatelliteBridge.tsx — 지상 3D 시뮬레이션과 우주 지구본(EarthGlobeGL) 사이의 3D 과장 지형 위성 브릿지.
 *
 * - 지상에서 상승해 브릿지에 도착하면 자동으로 36° 입체 시점으로 부드럽게 기울어지고,
 *   지상이나 지구본으로 빠져나갈 때는 수직·북쪽 정렬로 자연스럽게 복귀합니다.
 * - C++ 멀티스레드 커널(`loadRegionalTerrainMesh`) + DEM 타일 캐시·프리패치로 빠른 이동에도 즉시 3D를 유지합니다.
 */
import React, { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Animated, Image, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { GLView, type ExpoWebGLRenderingContext } from 'expo-gl';
import { Compass, Layers, RotateCw } from '../ui/icons';
import { DotIcon } from '../glass/pixelIcons';
import { GlassSurface } from '../glass/GlassSurface';
import { EYE_PITCH_LOCK_M, HANDOFF_TILT_DEG, P_FADE_START, P_GLOBE_FADE_START, P_HANDOFF, P_SATELLITE_ENTRY, P_SATELLITE_MAX, bridgeStraightenFactor, bridgeTargetTiltForLonDelta, lonDeltaForProgress, easeOutCubic, globeOpacityForProgress, wrap180 } from '../../utils/navigation/zoomContinuum';
import { globeRadiusForDelta } from '../../utils/terrain/mapProjection';
import { tiltedLonDelta } from '../../utils/terrain/regionalReliefMesh';
import { prewarmRegionalBridge } from '../../utils/terrain/satTileCache';
import { useCelestialStore } from '../../store/useCelestialStore';
import { L3 } from '../../utils/ui/i18n';
import { SatelliteBridgeScene } from './SatelliteBridgeScene';
import { prepareGlobalMask } from './SatelliteBridgeSlotPool';
import { useSatelliteBridgeGestures, type BridgeGestureView } from './useSatelliteBridgeGestures';

export interface SatelliteBridgeHandle {
  setView: (v: { lat: number; lon: number; lonDelta: number; width: number; qualityCap?: number; yawDeg?: number }) => void;
  setDialView?: (patch: { tiltDeg?: number; yawDeg?: number; fovZoom?: number; exagScale?: number }) => void;
  getPose?: () => BridgeGestureView;
}

interface SatelliteBridgeProps {
  homeLat: number;
  homeLon: number;
  width: number;
  height: number;
  sunAltitude: number;
  sunAzimuth?: number;
  selectedDateMs?: number;
  opacity: Animated.Value;
  initialLat: number;
  initialLon: number;
  initialLonDelta: number;
  initialYawDeg?: number;
  interactive?: boolean;
  pickPin?: { latitude: number; longitude: number } | null;
  onViewChanging?: (v: { latitude: number; longitude: number; radius: number }) => void;
  onViewChange?: (v: { latitude: number; longitude: number; radius: number; zoomedIn?: boolean }) => void;
  onSelectLocation?: (coord: { latitude: number; longitude: number }) => void;
}

const TOGGLE_3D_TILT_DEG = HANDOFF_TILT_DEG;
function clampBridgeForGlobe(v: BridgeGestureView, s: number, anchorYaw: number | null): BridgeGestureView {
  if (s <= 0) return v;
  const baseYaw = anchorYaw !== null ? wrap180(anchorYaw) : wrap180(v.yawDeg);
  const y = baseYaw * (1 - s);
  return { ...v, tiltDeg: Math.min(v.tiltDeg, 80 * (1 - s)), yawDeg: (y + 360) % 360 };
}
function effectiveFovZoom(fovZoom: number, lonDelta: number, homeLat: number, aspect: number): number {
  return 1 + (fovZoom - 1) * (1 - bridgeStraightenFactor(lonDelta, homeLat, aspect));
}

/** 지상 유휴 시점에 위성 브릿지 진입용 DEM·C++ 지형 메시와 Esri 위성 타일을 로컬 캐시에 미리 구워둡니다. */
export function prefetchSatelliteBridgeTiles(lat: number, lon: number, aspect: number): void {
  prewarmRegionalBridge(lat, lon, [P_FADE_START, P_SATELLITE_ENTRY].map((p) => tiltedLonDelta(lonDeltaForProgress(p, lat, aspect), HANDOFF_TILT_DEG)));
  prepareGlobalMask();
}

/** 눈높이가 여기를 넘으면 위성으로 오를 낌새로 보고 자료를 미리 받기 시작한다(m). */
const ASCENT_HINT_M = 100;
const ASCENT_SETTLE_MS = 250;
/** 다시 내려온 뒤 준비해 둔 화면을 내리기까지 */
const ASCENT_RELEASE_MS = 4000;
/**
 * 위성 화면 준비 시점. 지상에 가만히 있을 때 미리 띄우면 카메라를 돌리다 끊기므로(2026-12-11 에 뺌) 오를 낌새가 있을 때만 준비한다:
 * 100 m 를 넘어 멈추면 자료를 받고, 반드시 한 번 멈추는 300 m(시선 고정 시작)에 머물면 화면(GL)을 숨긴 채 만들어 둔다.
 */
function useAscentReadiness() {
  const [ascentNear, setAscentNear] = useState(false);
  const [bridgeReady, setBridgeReady] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);
  const noteEyeHeight = useCallback((m: number | undefined) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    const h = m ?? 0, near = h >= ASCENT_HINT_M, lock = h >= EYE_PITCH_LOCK_M - 0.5;
    timerRef.current = setTimeout(() => {
      if (near) setAscentNear(true);
      if (lock) { setBridgeReady(true); return; }
      timerRef.current = setTimeout(() => { setBridgeReady(false); if (!near) setAscentNear(false); }, ASCENT_RELEASE_MS);
    }, ASCENT_SETTLE_MS);
  }, []);
  return { ascentNear, bridgeReady, noteEyeHeight };
}

/** 위성 브릿지·지구본 배타 전환 상태(온기 타이머·준비 콜백·Opacity Animated)를 묶어 관리합니다. */
export function useSatelliteBridgeState(
  ascended: boolean,
  reachedBridge: boolean,
  zoomProgressRef: React.MutableRefObject<number>,
  mapOpacityAnim: Animated.Value,
) {
  const readiness = useAscentReadiness();
  const [bridgeWarm, setBridgeWarm] = useState(false);
  useEffect(() => {
    if (ascended) { setBridgeWarm(true); return; }
    const t = setTimeout(() => setBridgeWarm(false), 4000);
    return () => clearTimeout(t);
  }, [ascended]);
  const [overlayWarm, setOverlayWarm] = useState(false);
  useEffect(() => {
    if (reachedBridge) { setOverlayWarm(true); return; }
    const t = setTimeout(() => setOverlayWarm(false), 6000);
    return () => clearTimeout(t);
  }, [reachedBridge]);
  const satelliteBridgeRef = useRef<SatelliteBridgeHandle>(null);
  const bridgeOpacityAnim = useRef(new Animated.Value(0)).current;
  const globeReadyRef = useRef(false);
  const [globeReady, setGlobeReady] = useState(false);
  const onGlobeReadyChange = useCallback((ready: boolean) => {
    globeReadyRef.current = ready;
    setGlobeReady(ready);
    const p = zoomProgressRef.current;
    if (ready && p >= P_GLOBE_FADE_START) {
      Animated.timing(mapOpacityAnim, { toValue: globeOpacityForProgress(p), duration: 220, useNativeDriver: false }).start();
    } else if (!ready) {
      mapOpacityAnim.setValue(0);
    }
  }, [mapOpacityAnim, zoomProgressRef]);
  return { ...readiness, bridgeWarm, overlayWarm, setOverlayWarm, satelliteBridgeRef, bridgeOpacityAnim, globeReadyRef, globeReady, onGlobeReadyChange };
}

/** 오를 낌새가 있으면 위성 브릿지가 처음 보여 줄 자료를 미리 받습니다. */
export function useSatelliteBridgePrefetch(isActive: boolean, lat: number, lon: number, aspect: number): void {
  const keyRef = useRef('');
  useEffect(() => {
    if (!isActive) return;
    const key = `${Math.round(lat * 20) / 20},${Math.round(lon * 20) / 20}`;
    if (keyRef.current === key) return;
    const t = setTimeout(() => { keyRef.current = key; prefetchSatelliteBridgeTiles(lat, lon, aspect); }, 50);
    return () => clearTimeout(t);
  }, [isActive, lat, lon]);
}

function shortestYawDelta(from: number, to: number): number {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

function useBridgePoseAnimator(
  viewRef: React.MutableRefObject<BridgeGestureView>,
  applyPose: (next: BridgeGestureView, notifyParent: boolean) => void,
) {
  const animRafRef = useRef<number | null>(null);
  const stopPoseAnim = useCallback(() => {
    if (animRafRef.current !== null) {
      cancelAnimationFrame(animRafRef.current);
      animRafRef.current = null;
    }
  }, []);
  const animateTiltYaw = useCallback((targetTilt: number, targetYaw: number | null, durationMs: number) => {
    stopPoseAnim();
    const startTilt = viewRef.current.tiltDeg;
    const startYaw = viewRef.current.yawDeg;
    const yawDelta = targetYaw === null ? 0 : shortestYawDelta(startYaw, targetYaw);
    if (Math.abs(targetTilt - startTilt) < 0.2 && Math.abs(yawDelta) < 0.2) return;
    const t0 = Date.now();
    const tick = () => {
      const k = easeOutCubic(Math.min(1, (Date.now() - t0) / Math.max(1, durationMs)));
      const cur = viewRef.current;
      const nextYaw = targetYaw === null ? cur.yawDeg : (((startYaw + yawDelta * k) % 360) + 360) % 360;
      applyPose({ ...cur, tiltDeg: startTilt + (targetTilt - startTilt) * k, yawDeg: nextYaw }, false);
      if (k < 1) animRafRef.current = requestAnimationFrame(tick);
      else animRafRef.current = null;
    };
    animRafRef.current = requestAnimationFrame(tick);
  }, [applyPose, stopPoseAnim, viewRef]);
  return { stopPoseAnim, animateTiltYaw };
}

function pushBridgeTelemetry(
  v: BridgeGestureView,
  scene: SatelliteBridgeScene | null,
  fovZoom: number,
  exagScale: number,
  includeDem: boolean,
): void {
  const t = scene?.getTelemetry(includeDem);
  useCelestialStore.getState().patchStageTelemetry({
    satLat: v.lat, satLon: v.lon, satTiltDeg: v.tiltDeg, satYawDeg: v.yawDeg, satZoomX: fovZoom, satExagScale: exagScale,
    ...(t ? { satAltKm: t.camAltKm, satSpanKm: t.viewWidthKm, satBlockZoom: t.blockZoom, satGroundElevM: t.groundElevM, satPeakElevM: t.peakElevM, satPeakDistKm: t.peakDistKm, satPeakAzDeg: t.peakAzDeg, satWestHorizonDeg: t.westHorizonDeg } : {}),
  });
}

export const SatelliteBridge = React.memo(React.forwardRef<SatelliteBridgeHandle, SatelliteBridgeProps>(({
  homeLat, homeLon, width, height, sunAltitude, sunAzimuth = 180, selectedDateMs, opacity,
  initialLat, initialLon, initialLonDelta, initialYawDeg = 0, interactive = false, pickPin = null,
  onViewChanging, onViewChange, onSelectLocation,
}, ref) => {
  const showMyLocation = useCelestialStore((s) => s.spaceLayers.myLocation);
  const sceneRef = useRef<SatelliteBridgeScene | null>(null);
  const sizeRef = useRef({ w: Math.max(1, width), h: Math.max(1, height) });
  sizeRef.current = { w: Math.max(1, width), h: Math.max(1, height) };
  const homeRef = useRef({ lat: homeLat, lon: homeLon });
  homeRef.current = { lat: homeLat, lon: homeLon };
  const pickPinRef = useRef(pickPin);
  pickPinRef.current = pickPin;
  const [homePt, setHomePt] = useState<{ x: number; y: number } | null>(null);
  const [pickPt, setPickPt] = useState<{ x: number; y: number } | null>(null);

  const syncMarkers = useCallback(() => {
    const sc = sceneRef.current;
    if (!sc) return;
    const hPt = sc.projectLatLonToScreen(homeRef.current.lat, homeRef.current.lon);
    setHomePt((prev) => (prev && hPt && Math.abs(prev.x - hPt.x) < 0.5 && Math.abs(prev.y - hPt.y) < 0.5 ? prev : (!prev && !hPt ? prev : hPt)));
    const pp = pickPinRef.current;
    const pPt = pp ? sc.projectLatLonToScreen(pp.latitude, pp.longitude) : null;
    setPickPt((prev) => (prev && pPt && Math.abs(prev.x - pPt.x) < 0.5 && Math.abs(prev.y - pPt.y) < 0.5 ? prev : (!prev && !pPt ? prev : pPt)));
  }, []);

  const interactiveRef = useRef(interactive);
  interactiveRef.current = interactive;
  const onViewChangingRef = useRef(onViewChanging);
  onViewChangingRef.current = onViewChanging;
  const onViewChangeRef = useRef(onViewChange);
  onViewChangeRef.current = onViewChange;
  const onSelectLocationRef = useRef(onSelectLocation);
  onSelectLocationRef.current = onSelectLocation;

  const [orbitMode, setOrbitMode] = useState(false);
  const orbitModeRef = useRef(false);
  orbitModeRef.current = orbitMode;
  const initialTilt = bridgeTargetTiltForLonDelta(initialLonDelta, homeLat, sizeRef.current.w / sizeRef.current.h);
  const [isTilted, setIsTilted] = useState(initialTilt > 6);
  const normInitialYaw = ((initialYawDeg % 360) + 360) % 360;
  const [isRotated, setIsRotated] = useState(Math.min(normInitialYaw, 360 - normInitialYaw) > 2);
  const viewRef = useRef<BridgeGestureView>({ lat: initialLat, lon: initialLon, lonDelta: initialLonDelta, yawDeg: normInitialYaw, tiltDeg: initialTilt });
  const straightenYawRef = useRef<number | null>(null);
  const fovZoomRef = useRef(1);
  const exagScaleRef = useRef(1);
  const lastTelMsRef = useRef(0);

  const emitTelemetry = useCallback((force = false) => {
    const now = Date.now();
    if (!force && now - lastTelMsRef.current < 380) return;
    lastTelMsRef.current = now;
    pushBridgeTelemetry(viewRef.current, sceneRef.current, fovZoomRef.current, exagScaleRef.current, force);
  }, []);

  const applyPose = useCallback((next: BridgeGestureView, notifyParent: boolean) => {
    viewRef.current = next;
    const { w, h } = sizeRef.current;
    sceneRef.current?.setView({ ...next, width: w, height: h, fovZoom: effectiveFovZoom(fovZoomRef.current, next.lonDelta, homeRef.current.lat, w / h), exagScale: exagScaleRef.current });
    syncMarkers();
    const tilted = next.tiltDeg > 6;
    const rotated = Math.min(next.yawDeg, 360 - next.yawDeg) > 2;
    setIsTilted((prev) => (prev === tilted ? prev : tilted));
    setIsRotated((prev) => (prev === rotated ? prev : rotated));
    emitTelemetry(false);
    if (notifyParent) {
      onViewChangingRef.current?.({
        latitude: next.lat,
        longitude: next.lon,
        radius: globeRadiusForDelta(next.lat, next.lonDelta, w),
      });
    }
  }, [emitTelemetry, syncMarkers]);

  const { stopPoseAnim, animateTiltYaw } = useBridgePoseAnimator(viewRef, applyPose);

  // 브릿지 이탈 시 지구본 쪽은 수직·정북(0°), 지상 쪽은 수직(0°)만 맞추고 현재 좌우 방향은 유지합니다.
  useEffect(() => {
    if (interactive) return;
    setOrbitMode(false);
    const s = bridgeStraightenFactor(viewRef.current.lonDelta, homeRef.current.lat, sizeRef.current.w / sizeRef.current.h);
    animateTiltYaw(bridgeTargetTiltForLonDelta(viewRef.current.lonDelta, homeRef.current.lat, sizeRef.current.w / sizeRef.current.h), s > 0.01 ? 0 : null, 240);
  }, [interactive, animateTiltYaw]);

  const notifySettled = useCallback((final: BridgeGestureView, zoomedIn = false) => {
    emitTelemetry(true);
    const { w } = sizeRef.current;
    onViewChangeRef.current?.({
      latitude: final.lat,
      longitude: final.lon,
      radius: globeRadiusForDelta(final.lat, final.lonDelta, w),
      zoomedIn,
    });
  }, [emitTelemetry]);

  const panByScreenDelta = useCallback(
    (x0: number, y0: number, x1: number, y1: number) => {
      const sc = sceneRef.current;
      if (sc) return sc.panByScreenDelta(x0, y0, x1, y1);
      if (Math.hypot(x1 - x0, y1 - y0) < 1e-4) return null;
      const v = viewRef.current;
      const safeW = Math.max(1, sizeRef.current.w);
      const degPerPx = v.lonDelta / (safeW * Math.max(0.5, fovZoomRef.current));
      const cosLat = Math.max(0.15, Math.cos((v.lat * Math.PI) / 180));
      const yawRad = (v.yawDeg * Math.PI) / 180;
      const sinY = Math.sin(yawRad), cosY = Math.cos(yawRad);
      const rightPx = -(x1 - x0), fwdPx = y1 - y0;
      const dEastDeg = (rightPx * cosY + fwdPx * sinY) * degPerPx;
      const dNorthDeg = (-rightPx * sinY + fwdPx * cosY) * degPerPx * cosLat;
      return {
        lat: Math.max(-82, Math.min(82, v.lat + dNorthDeg)),
        lon: (((v.lon + dEastDeg) + 540) % 360) - 180,
      };
    },
    [],
  );
  const pickLatLon = useCallback((x: number, y: number) => sceneRef.current?.pickLatLonAtScreen(x, y) ?? null, []);
  const onUserAdjustTilt = useCallback(() => stopPoseAnim(), [stopPoseAnim]);

  const containerRef = useRef<any>(null);
  const minLonDeltaRef = useRef(0);
  minLonDeltaRef.current = lonDeltaForProgress(P_FADE_START, homeLat, sizeRef.current.w / sizeRef.current.h) * 0.9;
  const maxLonDeltaRef = useRef(0);
  maxLonDeltaRef.current = lonDeltaForProgress(P_SATELLITE_MAX, homeLat, sizeRef.current.w / sizeRef.current.h);
  const panResponder = useSatelliteBridgeGestures({
    minLonDeltaRef, maxLonDeltaRef, homeLatRef: homeRef, interactiveRef, orbitModeRef, viewRef, sizeRef,
    applyPose, notifySettled, panByScreenDelta, pickLatLon, onUserAdjustTilt, onSelectLocationRef, containerRef,
  });

  useImperativeHandle(ref, () => ({
    setView: ({ lat, lon, lonDelta, width: w, qualityCap, yawDeg }) => {
      sceneRef.current?.setQualityCap(qualityCap ?? 1);
      const s = bridgeStraightenFactor(lonDelta, homeRef.current.lat, sizeRef.current.w / sizeRef.current.h);
      if (s <= 0) {
        straightenYawRef.current = interactiveRef.current ? viewRef.current.yawDeg : (yawDeg ?? viewRef.current.yawDeg);
      }
      const next: BridgeGestureView = interactiveRef.current
        ? clampBridgeForGlobe({ ...viewRef.current, lat, lon, lonDelta }, s, straightenYawRef.current)
        : {
            lat,
            lon,
            lonDelta,
            yawDeg: s > 0
              ? ((wrap180(straightenYawRef.current ?? yawDeg ?? viewRef.current.yawDeg) * (1 - s)) + 360) % 360
              : (((yawDeg ?? viewRef.current.yawDeg) % 360) + 360) % 360,
            tiltDeg: HANDOFF_TILT_DEG * (1 - s),
          };
      viewRef.current = next;
      sceneRef.current?.setView({ ...next, width: Math.max(1, w || sizeRef.current.w), height: sizeRef.current.h, fovZoom: 1 + (fovZoomRef.current - 1) * (1 - s), exagScale: exagScaleRef.current });
      syncMarkers(); emitTelemetry(false);
    },
    getPose: () => viewRef.current,
    setDialView: (patch) => {
      stopPoseAnim();
      const cur = viewRef.current;
      if (patch.fovZoom !== undefined) fovZoomRef.current = Math.max(0.5, Math.min(4.0, patch.fovZoom));
      if (patch.exagScale !== undefined) exagScaleRef.current = Math.max(0.5, Math.min(3.0, patch.exagScale));
      applyPose({
        ...cur,
        tiltDeg: patch.tiltDeg !== undefined ? Math.max(0, Math.min(80, patch.tiltDeg)) : cur.tiltDeg,
        yawDeg: patch.yawDeg !== undefined ? (((patch.yawDeg % 360) + 360) % 360) : cur.yawDeg,
      }, false);
      emitTelemetry(true);
    },
  }), [applyPose, emitTelemetry, stopPoseAnim]);

  useEffect(() => {
    if (!interactive) return;
    emitTelemetry(true);
    syncMarkers();
    const t = setTimeout(() => { emitTelemetry(true); syncMarkers(); }, 1200);
    return () => clearTimeout(t);
  }, [interactive, emitTelemetry, syncMarkers]);

  useEffect(() => {
    syncMarkers();
  }, [homeLat, homeLon, pickPin, width, height, syncMarkers]);

  useEffect(() => {
    sceneRef.current?.setView({ ...viewRef.current, width: Math.max(1, width), height: Math.max(1, height), fovZoom: fovZoomRef.current, exagScale: exagScaleRef.current });
    syncMarkers();
  }, [width, height, syncMarkers]);

  useEffect(() => {
    sceneRef.current?.setEnvironment(sunAltitude, sunAzimuth, selectedDateMs ?? Date.now());
  }, [sunAltitude, sunAzimuth, selectedDateMs]);

  useEffect(() => () => {
    stopPoseAnim();
    sceneRef.current?.dispose();
    sceneRef.current = null;
  }, [stopPoseAnim]);

  const onContextCreate = useCallback((gl: ExpoWebGLRenderingContext) => {
    sceneRef.current?.dispose();
    const sc = new SatelliteBridgeScene(gl, { ...viewRef.current, width: sizeRef.current.w, height: sizeRef.current.h, fovZoom: fovZoomRef.current, exagScale: exagScaleRef.current });
    sc.setEnvironment(sunAltitude, sunAzimuth, selectedDateMs ?? Date.now());
    if (!interactiveRef.current) sc.setQualityCap(0.6); // 지상 3D 와 겹치는 동안 GPU 부하를 낮춤(넘어가면 setView 가 1 로)
    sceneRef.current = sc;
    syncMarkers();
    setTimeout(() => { emitTelemetry(true); syncMarkers(); }, 500);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle2D3D = useCallback(() => {
    if (viewRef.current.tiltDeg > 10) {
      setOrbitMode(false);
      animateTiltYaw(0, null, 320);
    } else {
      animateTiltYaw(TOGGLE_3D_TILT_DEG, null, 360);
    }
  }, [animateTiltYaw]);

  const toggleOrbitMode = useCallback(() => {
    setOrbitMode((prev) => {
      const nextMode = !prev;
      if (nextMode && viewRef.current.tiltDeg < 14) animateTiltYaw(TOGGLE_3D_TILT_DEG, null, 320);
      return nextMode;
    });
  }, [animateTiltYaw]);

  const resetNorth = useCallback(() => {
    animateTiltYaw(viewRef.current.tiltDeg, 0, 300);
  }, [animateTiltYaw]);

  return (
    <Animated.View
      pointerEvents={interactive ? 'auto' : 'none'}
      collapsable={false}
      style={[StyleSheet.absoluteFillObject, styles.root, { opacity }]}
    >
      <View ref={containerRef} style={StyleSheet.absoluteFillObject} {...panResponder.panHandlers}>
        <GLView style={StyleSheet.absoluteFillObject} onContextCreate={onContextCreate} />
      </View>
      {showMyLocation && homePt && (
        <View
          pointerEvents="none"
          style={[styles.homeMarker, { left: Math.round(homePt.x) - 7, top: Math.round(homePt.y) - 7 }]}
        >
          <View style={styles.homeMarkerCore} />
        </View>
      )}
      {pickPt && (
        <View
          pointerEvents="none"
          style={[styles.pickMarker, { left: Math.round(pickPt.x) - 7, top: Math.round(pickPt.y) - 7 }]}
        >
          <View style={styles.pickMarkerCore} />
        </View>
      )}
      {interactive && (
        <SatelliteBridgeControls
          isTilted={isTilted}
          orbitMode={orbitMode}
          isRotated={isRotated}
          onToggle2D3D={toggle2D3D}
          onToggleOrbit={toggleOrbitMode}
          onResetNorth={resetNorth}
        />
      )}
    </Animated.View>
  );
}));

function SatelliteBridgeControls({
  isTilted,
  orbitMode,
  isRotated,
  onToggle2D3D,
  onToggleOrbit,
  onResetNorth,
}: {
  isTilted: boolean;
  orbitMode: boolean;
  isRotated: boolean;
  onToggle2D3D: () => void;
  onToggleOrbit: () => void;
  onResetNorth: () => void;
}) {
  const language = useCelestialStore((s) => s.language);
  return (
    <View style={styles.controlsCol} pointerEvents="box-none">
      <TouchableOpacity activeOpacity={0.8} onPress={onToggle2D3D}>
        <GlassSurface blurred style={[styles.pillBtn, isTilted && styles.pillBtnActive]}>
          <DotIcon Icon={Layers} size={14} color={isTilted ? '#38BDF8' : '#E2E8F0'} />
          <Text style={[styles.pillText, isTilted && styles.pillTextActive]}>{isTilted ? '3D' : '2D'}</Text>
        </GlassSurface>
      </TouchableOpacity>
      <TouchableOpacity activeOpacity={0.8} onPress={onToggleOrbit}>
        <GlassSurface blurred style={[styles.pillBtn, orbitMode && styles.pillBtnActive]}>
          <DotIcon Icon={RotateCw} size={14} color={orbitMode ? '#38BDF8' : '#E2E8F0'} />
          <Text style={[styles.pillText, orbitMode && styles.pillTextActive]}>
            {L3(language, '회전', 'Rotate', '回転')}
          </Text>
        </GlassSurface>
      </TouchableOpacity>
      {isRotated && (
        <TouchableOpacity activeOpacity={0.8} onPress={onResetNorth}>
          <GlassSurface blurred style={styles.pillBtn}>
            <DotIcon Icon={Compass} size={14} color="#E2E8F0" />
            <Text style={styles.pillText}>
              {L3(language, '북쪽', 'North', '北')}
            </Text>
          </GlassSurface>
        </TouchableOpacity>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { backgroundColor: '#061121', overflow: 'hidden' },
  controlsCol: { position: 'absolute', top: 64, right: 12, gap: 8, alignItems: 'flex-end' },
  pillBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 11, paddingVertical: 7, borderRadius: 0 },
  pillBtnActive: { backgroundColor: 'rgba(14, 116, 144, 0.35)' },
  pillText: { color: '#E2E8F0', fontSize: 12, fontWeight: '600' },
  pillTextActive: { color: '#38BDF8' },
  homeMarker: {
    position: 'absolute',
    width: 14,
    height: 14,
    borderWidth: 2,
    borderColor: '#FFFFFF',
    backgroundColor: 'rgba(11, 18, 32, 0.72)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  homeMarkerCore: {
    width: 6,
    height: 6,
    backgroundColor: '#38BDF8',
  },
  pickMarker: {
    position: 'absolute',
    width: 14,
    height: 14,
    borderWidth: 2,
    borderColor: '#FFFFFF',
    backgroundColor: 'rgba(11, 18, 32, 0.78)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pickMarkerCore: {
    width: 6,
    height: 6,
    backgroundColor: '#F59E0B',
  },
});
