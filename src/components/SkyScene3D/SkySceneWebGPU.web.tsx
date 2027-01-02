/**
 * SkySceneWebGPU.web.tsx — 웹 전용 순수 WebGPU(WGSL) 3D 통합 하늘 컴포넌트 (Phase 4).
 *
 * - Phase 1: WebGPU Compute Shader Bruneton LUT + 물리 하늘·태양·달·별·은하수
 * - Phase 2: 근거리/원거리 DEM 지형 · 해수면 · 3D 건물(건물별 랜덤 창문)
 * - Phase 3: 선형 HDR 버퍼 · 3층 볼류메트릭 구름 · 강수(비/눈) · 블룸/ACES 후처리 · GPU 장노출 누적
 * - Phase 4: ResizeObserver 무-리플로우 크기 추적 · 백그라운드 탭 절전 정지 · 롤링 FPS 진단 배지
 */
import { FAR_CITY_LOAD, farPlanEyeM } from '../../utils/buildings/farBuildings';
import { ensureNightPatch } from '../../utils/buildings/nightRadiance';
import { loadGroundAlbedo } from '../../utils/terrain/groundAlbedoAsset';
import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import * as THREE from 'three';
import SunCalc from 'suncalc';
import { getMoonPhase, getSublunarPoint } from '../../utils/astronomy/celestial';
import { computeNightWindowGlow, computeNightWindowRate } from '../../engine/scene/BuildingField';
import { mergeBuildingsAsync, promotedFarMeshAsync } from '../../engine/scene/SkyScene3DHelpers';
import { TERRAIN_LOOK } from '../../engine/scene/terrainLook';
import { computeSurfaceClimate, type SurfaceClimate } from '../../engine/terrain/surfaceClimate';
import { setVolumetricStatus } from '../../engine/volumetric/volumetricStatus';
import { getCachedWebGpuCapability } from '../../engine-webgpu/detectWebGpu';
import { advanceWebGpuCloudLayers, loadWebGpuCloudWeather } from '../../engine-webgpu/WebGpuCloudWeather.web';
import { demHasStandIn, loadWebGpuDemBundle, observerGroundM, sampleWebGpuDemElevM } from '../../engine-webgpu/WebGpuDemLoader.web';
import { WebGpuGovernor } from '../../engine-webgpu/WebGpuGovernor';
import { WebGpuSkyEngine } from '../../engine-webgpu/WebGpuSkyEngine.web';
import { computeEarthCamera, pickEarthLatLon } from '../../engine-webgpu/WebGpuEarthViews.web';
import type { WebGpuCloudWeatherData, WebGpuDemPatchData, WebGpuSkyFrameInput } from '../../engine-webgpu/webgpuTypes';
import { computePrecipitationState } from '../../engine/scene/precipitationState';
import { hazeFromObs } from '../../engine/volumetric/liveSceneHaze';
import { FALLBACK_ALT_KM } from '../../utils/weather/cloudProfile';
import type { LiveSceneArgs } from '../../engine/volumetric/liveSceneBase';
import { useCelestialStore } from '../../store/useCelestialStore';
import { mono as monoFont } from '../../theme/tokens';
import { prepareFarVerts } from '../../utils/buildings/farVerts';
import { BUILDING_RADIUS_M, fetchNearbyBuildings, type BuildingMeshData } from '../../utils/buildings/buildingTiles';
import {
  TELE_BLUR_DELAY_MS,
  TELE_BLUR_TIMEOUT_MS,
  TELE_SECTOR_DEBOUNCE_MS,
  TELE_SECTOR_EXIT_ZOOM,
  TELE_SECTOR_MIN_ZOOM,
  computeTeleSectorSpec,
  fetchTelephotoSectorBuildings,
  getCachedTeleSector,
  sectorCoversView,
  type TeleSectorSpec,
} from '../../utils/buildings/telephotoSector';
import type { BuildingPickIndex } from '../../utils/buildings/buildingPick';
import { buildCityLightPoints } from '../../utils/buildings/cityLightPoints';
import {
  loadFarBuildings,
  readFarLightDiskCache,
  writeFarLightDiskCache,
  type FarTileData,
} from '../../utils/buildings/farBuildingsLoad';
import { loadTallLandmarks } from '../../utils/buildings/farLandmarks';
import { readFarPromotedCache, writeFarPromotedCache } from '../../utils/buildings/farPromotedCache';
import { FAR_PROMOTE_M } from '../../utils/buildings/farStage';
import { buildFarLightsAndLampsAsync } from '../../utils/buildings/farLightsNative';
import { loadNatureAtlas } from '../../utils/terrain/landcoverTiles';
import { fetchUrbanMask, mvtBridgeLoader } from '../../utils/buildings/mvtTiles';
import { apronInputFromUrbanMask, type BuildingApronInput } from '../../utils/buildings/buildingAprons';
import { RoadMeshLoader } from '../../utils/buildings/roadMesh';
import { URBAN_RELOAD_M } from '../../utils/buildings/roadSurfaceMesh';
import { terrainCoverOf } from '../../utils/buildings/terrainCover';
import { shapeTerrainRgba } from '../../utils/terrain/demBuildingFlatten';
import { localOffsetM } from '../../utils/terrain/geoMove';
import { targetPointAt, type HeightSampler } from '../../utils/terrain/demPick';
import { curvatureDropM } from '../../utils/earth';
import { buildHorizonProfile, skylineAngleDeg, type HorizonProfile } from '../../utils/terrain/horizon';
import { ensureNightLightsForLocation, getCachedNightLights, loadNightLights } from '../../utils/buildings/nightLightsAsset';
import { hasNightLightData, lightAt } from '../../utils/buildings/cityLightMap';
import { L3 } from '../../utils/ui/i18n';
import { getForecastWeather } from '../../utils/weather/weather';
import { nearestStationLatest, type MetarObs } from '../../utils/weather/metar';
import { observationsFor } from '../../utils/weather/observationStore';
import { subscribeScrubTime } from '../../utils/time/liveClock';
import type { CloudData, CloudPathData } from '../../utils/weather/weatherTypes';
import { BottomCompassRuler, type BottomCompassRulerHandle } from './BottomCompassRuler';
import { OffscreenSunEdgeIndicator, type OffscreenSunEdgeIndicatorHandle } from './OffscreenSunEdgeIndicator';
import { PickedOutlineOverlay, type PickedOutlineCam } from './PickedOutlineOverlay';
import { ViewfinderOverlay } from './ViewfinderOverlay';
import { type SatelliteBridgeHandle } from './SatelliteBridge';
import { type MapGlobeHandle } from '../IsolineMap/MapGlobe';
import { useSkyGlobeOverlays } from './useSkyGlobeOverlays';
import { GlassSurface } from '../glass/GlassSurface';
import {
  azElToScreenPoint,
  buildHorizonProfileAsync,
  demNativeRef,
  fovForTelephoto,
  makeToLatLon,
  pickWebGpuTarget,
  syncHudPerspectiveCamera,
} from './skySceneWebGpuHelpers';
import { setPrimarySky } from './primarySky';
import {
  DEFAULT_LAYERS,
  DEFAULT_SKY_SETTINGS,
  TELE_MAX,
  TELE_MIN,
  type SkyScene3DHandle,
  type SkyScene3DProps,
} from './SkyScene3DTypes';

const RAD2DEG = 180 / Math.PI;

export interface SkySceneWebGPUProps extends SkyScene3DProps {
  onFallbackToWebGL?: (reason: string) => void;
}

function extractWeatherSnapshot(
  interpolatedWeather: any[] | undefined,
  latDeg: number,
  groundElevM: number,
  eyeHeightM: number,
) {
  const obs = Array.isArray(interpolatedWeather) ? (interpolatedWeather[0] as CloudData | undefined) : undefined;
  const pct = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1, v / 100)) : 0);
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return {
    cloudLow: pct(obs?.low),
    cloudMid: pct(obs?.mid),
    cloudHigh: pct(obs?.high),
    cloudAltLowKm: obs?.layerAltLowKm != null && Number.isFinite(obs.layerAltLowKm) ? obs.layerAltLowKm : FALLBACK_ALT_KM.low,
    windU: num(obs?.windULow) / 3.6,
    windV: num(obs?.windVLow) / 3.6,
    precip: computePrecipitationState(obs, eyeHeightM, groundElevM),
    haze: obs ? hazeFromObs(obs, eyeHeightM, groundElevM) : undefined,
  };
}

interface SmoothClock { ms: number; at: number }

/**
 * 구름 이동 시계 — 첫 프레임부터 실시간(1x)으로 끊김 없이 흐르게 하고, 1분 시계 틱은 매끄럽게 이어 주며,
 * 시간 막대 스크럽 중에는 스크럽 시각을 즉시 따라갑니다.
 */
function advanceCloudClock(c: SmoothClock, targetMs: number, nowMs: number, isScrubbing: boolean): number {
  if (!Number.isFinite(c.ms) || isScrubbing) {
    c.ms = targetMs;
    c.at = nowMs;
    return targetMs;
  }
  if (targetMs !== c.ms) {
    const wall = Math.max(0, nowMs - c.at);
    const step = targetMs - c.ms;
    const isSeamlessLiveTick = step > 0 && step <= 120_000 && Math.abs(step - wall) <= 5_000;
    if (!isSeamlessLiveTick) {
      c.ms = targetMs;
      c.at = nowMs;
      return targetMs;
    }
    c.ms = targetMs;
    c.at = nowMs - Math.max(0, wall - step);
  }
  return c.ms + Math.max(0, nowMs - c.at);
}

export const SkySceneWebGPU = forwardRef<SkyScene3DHandle, SkySceneWebGPUProps>((props, ref) => {
  const {
    sim,
    currentTime,
    sunAltitude,
    sunAzimuth,
    location,
    interpolatedWeather,
    theme,
    layers = DEFAULT_LAYERS,
    skySettings = DEFAULT_SKY_SETTINGS,
    trackingTarget = null,
    fullScreen = true,
    isActive = true,
    cameraAzimuthProp,
    cameraElevationProp,
    fovProp,
    disableGestures = false,
    hideHudOverlay = false,
    hideCompassBar = false,
    onAscendedChange,
    onSpaceModeChange,
    telephotoX = 1,
    onChangeTelephoto,
    onZoomMinLimit,
    showLensInfo = false,
    topInset = 0,
    bottomInset = 0,
    eyeHeightM = 1.6,
    onChangeEyeHeight,
    exposureScale = 1,
    pickEnabled = false,
    onPickTarget,
    onContextMenuPick,
    pickedTarget = null,
    previewTarget = null,
    registerPrimary = false,
    onFallbackToWebGL,
  } = props;

  const language = useCelestialStore((s) => s.language);
  const simResolution = useCelestialStore((s) => s.simResolution);
  const graphicsQuality = useCelestialStore((s) => s.graphicsQuality);
  const isDebugMode = useCelestialStore((s) => s.isDebugMode);
  const cityReloadNonce = useCelestialStore((s) => s.cityReloadNonce);
  const setWebRenderBackend = useCelestialStore((s) => s.setWebRenderBackend);
  const setAppReady = useCelestialStore((s) => s.setAppReady);
  const setLocation = useCelestialStore((s) => s.setLocation);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<WebGpuSkyEngine | null>(null);
  const fallbackRef = useRef(onFallbackToWebGL);
  fallbackRef.current = onFallbackToWebGL;
  const longExpAbortRef = useRef<AbortController | null>(null);
  const hudCameraRef = useRef<THREE.PerspectiveCamera>(new THREE.PerspectiveCamera(60, 1.5, 0.1, 1000));
  const compassRulerRef = useRef<BottomCompassRulerHandle | null>(null);
  const sunEdgeRef = useRef<OffscreenSunEdgeIndicatorHandle | null>(null);
  const satelliteBridgeRef = useRef<SatelliteBridgeHandle | null>(null);
  const mapGlobeRef = useRef<MapGlobeHandle | null>(null);
  const demBundleRef = useRef<{ near: WebGpuDemPatchData | null; far: WebGpuDemPatchData | null }>({ near: null, far: null });
  const bldPickRef = useRef<BuildingPickIndex | null>(null);
  const horizonCacheRef = useRef<{ key: string; prof: HorizonProfile } | null>(null);
  const bridgeOpacityRef = useRef(new Animated.Value(1));
  const [spaceStage, setSpaceStage] = useState<'ground' | 'satellite' | 'globe'>('ground');
  const spaceStageRef = useRef<'ground' | 'satellite' | 'globe'>('ground');
  spaceStageRef.current = spaceStage;
  const [hudPose, setHudPose] = useState<{ az: number; el: number; fov: number }>({
    az: cameraAzimuthProp ?? sunAzimuth ?? 180,
    el: cameraElevationProp ?? 14,
    fov: fovProp ?? fovForTelephoto(telephotoX),
  });
  const [viewAdjusting, setViewAdjusting] = useState(false);
  const viewAdjustTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pickedScreenPos, setPickedScreenPos] = useState<{ x: number; y: number } | null>(null);
  const [pickedOutlineCam, setPickedOutlineCam] = useState<PickedOutlineCam | null>(null);
  const prewarmMinuteRef = useRef(Math.floor(Date.now() / 60000));
  const canvasSizeRef = useRef<{ w: number; h: number }>({
    w: typeof window !== 'undefined' ? Math.max(2, window.innerWidth) : 800,
    h: typeof window !== 'undefined' ? Math.max(2, window.innerHeight) : 600,
  });

  const [ready, setReady] = useState(false);
  const [lutMs, setLutMs] = useState<number | null>(null);
  const [demReady, setDemReady] = useState(false);
  const [urbanReady, setUrbanReady] = useState(false);
  const [bldCount, setBldCount] = useState<number>(0);
  const [farBldCount, setFarBldCount] = useState<number>(0);
  const [fps, setFps] = useState<number | null>(null);
  const [govScale, setGovScale] = useState<number>(1);
  const [adapterLabel, setAdapterLabel] = useState<string>(() => getCachedWebGpuCapability()?.adapterName ?? 'WebGPU');
  const governorRef = useRef<WebGpuGovernor | null>(null);
  if (!governorRef.current) governorRef.current = new WebGpuGovernor();
  /** 풀 주사율 활성 유지 시각(ms): 입력·상태 변경 후 1.2초 동안은 풀 주사율, 이후 정지 시 30fps 절전 페이싱 */
  const fullRateUntilRef = useRef<number>(typeof performance !== 'undefined' ? performance.now() + 3000 : 3000);
  const wakeFullRate = useCallback((holdMs = 1200) => {
    const now = typeof performance !== 'undefined' ? performance.now() : 0;
    fullRateUntilRef.current = Math.max(fullRateUntilRef.current, now + holdMs);
  }, []);

  /** 망원 줌 섹터 로딩 중 AF(초점 흐림→선명) 후처리 애니메이션 상태 */
  const focusBlurRef = useRef<{
    value: number;
    target: number;
    startValue: number;
    startAt: number;
    durationMs: number;
    active: boolean;
  }>({ value: 0, target: 0, startValue: 0, startAt: 0, durationMs: 1, active: false });

  const sampleFocusBlur = useCallback((now: number): number => {
    const fb = focusBlurRef.current;
    if (!fb.active) return fb.value;
    const t = Math.max(0, Math.min(1, (now - fb.startAt) / Math.max(1, fb.durationMs)));
    const ease = 1 - Math.pow(1 - t, 3);
    fb.value = fb.startValue + (fb.target - fb.startValue) * ease;
    if (t >= 1) {
      fb.value = fb.target;
      fb.active = false;
    }
    return fb.value;
  }, []);

  const setFocusBlurTarget = useCallback((target: number, durationMs: number) => {
    const now = typeof performance !== 'undefined' ? performance.now() : 0;
    const cur = sampleFocusBlur(now);
    const clamped = Math.max(0, Math.min(1, target));
    if (Math.abs(cur - clamped) < 0.002 && !focusBlurRef.current.active) {
      focusBlurRef.current.value = clamped;
      focusBlurRef.current.target = clamped;
      return;
    }
    focusBlurRef.current = {
      value: cur,
      target: clamped,
      startValue: cur,
      startAt: now,
      durationMs: Math.max(16, durationMs),
      active: true,
    };
    wakeFullRate(durationMs + 180);
  }, [sampleFocusBlur, wakeFullRate]);

  const showDiagnosticBadge = !hideHudOverlay && Boolean(isDebugMode);
  const showDiagRef = useRef(showDiagnosticBadge);
  showDiagRef.current = showDiagnosticBadge;

  const camRef = useRef({
    az: cameraAzimuthProp ?? sunAzimuth ?? 180,
    el: cameraElevationProp ?? 14,
    fov: fovProp ?? fovForTelephoto(telephotoX),
  });
  const teleRef = useRef<number>(telephotoX);
  teleRef.current = telephotoX;

  const latDeg = location?.coords?.latitude ?? 37.5665;
  const lonDeg = location?.coords?.longitude ?? 126.978;
  const dateMs = currentTime instanceof Date ? currentTime.getTime() : Date.now();
  const fallbackElevM = Number(location?.coords?.altitude) || 35;
  const groundElevRef = useRef<number>(fallbackElevM);
  /** 현재 로드된 DEM·건물·도로 원점 좌표 및 WASD/조이스틱 이동에 따른 눈 오프셋(m) */
  const loadedOriginRef = useRef<{ lat: number; lon: number } | null>(null);
  const eyeCoordRef = useRef<{ lat: number; lon: number } | null>(null);
  const eyeOffsetRef = useRef<{ eastM: number; southM: number }>({ eastM: 0, southM: 0 });
  const eyeMovingRef = useRef<boolean>(false);
  const lastReloadNonceRef = useRef<number>(cityReloadNonce);
  /** 공개 자료로 대신 그린 땅을 다시 받은 횟수(자리마다 세 번까지) */
  const demRetryRef = useRef<{ key: string; n: number }>({ key: '', n: 0 });
  const syncEyeOffset = useCallback((eyeLat: number, eyeLon: number) => {
    const orig = loadedOriginRef.current;
    if (!orig) {
      eyeOffsetRef.current = { eastM: 0, southM: 0 };
      return;
    }
    const off = localOffsetM({ latitude: orig.lat, longitude: orig.lon }, eyeLat, eyeLon);
    const eastM = off.eastM;
    const southM = -off.northM;
    eyeOffsetRef.current = { eastM, southM };
    const { near, far } = demBundleRef.current;
    const ground = observerGroundM(near, eastM, southM) ?? observerGroundM(far, eastM, southM);
    if (ground != null) groundElevRef.current = ground;
  }, []);
  const wx = extractWeatherSnapshot(interpolatedWeather, latDeg, groundElevRef.current, eyeHeightM);
  const climateCacheRef = useRef<{ key: string; value: SurfaceClimate } | null>(null);
  const getSurfaceClimate = useCallback((ms: number, obs: CloudData | undefined): SurfaceClimate => {
    const lat = liveRef.current.latDeg;
    const lon = liveRef.current.lonDeg;
    const key = `${Math.floor(ms / 300_000)}_${lat.toFixed(2)}_${lon.toFixed(2)}_${Math.round(groundElevRef.current / 10)}_${obs?.t2mC ?? ''}_${obs?.precipitation ?? ''}_${obs?.snowDepthCm ?? ''}`;
    if (climateCacheRef.current?.key === key) return climateCacheRef.current.value;
    const metars = observationsFor(lat, lon) as MetarObs[];
    const metar = metars.length ? nearestStationLatest(metars) : null;
    const value = computeSurfaceClimate({
      date: new Date(ms),
      latitude: lat,
      longitude: lon,
      obsElevM: groundElevRef.current,
      obs: obs ?? null,
      metar,
    });
    climateCacheRef.current = { key, value };
    return value;
  }, []);

  const liveRef = useRef({
    sunAltitude,
    sunAzimuth,
    latDeg,
    lonDeg,
    dateMs,
    eyeHeightM,
    exposureScale,
    starBrightness: skySettings.starBrightness ?? 1.0,
    toneChroma: !!skySettings.toneChroma,
    showSun: layers.sun !== false,
    showMoon: layers.moon !== false,
    showStars: layers.stars !== false,
    showMilkyWay: layers.milkyway !== false,
    showClouds: layers.clouds !== false,
    showBuildings: layers.buildings !== false,
    showPaths: layers.paths !== false,
    cityLights: layers.cityLights !== false,
    highQuality: graphicsQuality === 'high',
    simResolution,
    isActive,
    hideHudOverlay,
    bottomInset,
    trackingTarget,
    pickEnabled,
    pickedTarget,
    previewTarget,
    obs: (Array.isArray(interpolatedWeather) ? interpolatedWeather[0] : undefined) as CloudData | undefined,
    wx,
    onPickTarget,
    onContextMenuPick,
    onChangeTelephoto,
    onZoomMinLimit,
  });
  liveRef.current = {
    sunAltitude,
    sunAzimuth,
    latDeg,
    lonDeg,
    dateMs,
    eyeHeightM,
    exposureScale,
    starBrightness: skySettings.starBrightness ?? 1.0,
    toneChroma: !!skySettings.toneChroma,
    showSun: layers.sun !== false,
    showMoon: layers.moon !== false,
    showStars: layers.stars !== false,
    showMilkyWay: layers.milkyway !== false,
    showClouds: layers.clouds !== false,
    showBuildings: layers.buildings !== false,
    showPaths: layers.paths !== false,
    cityLights: layers.cityLights !== false,
    highQuality: graphicsQuality === 'high',
    simResolution,
    isActive,
    hideHudOverlay,
    bottomInset,
    trackingTarget,
    pickEnabled,
    pickedTarget,
    previewTarget,
    obs: (Array.isArray(interpolatedWeather) ? interpolatedWeather[0] : undefined) as CloudData | undefined,
    wx,
    onPickTarget,
    onContextMenuPick,
    onChangeTelephoto,
    onZoomMinLimit,
  };

  const teleSectorCtlRef = useRef<{
    debounceTimer: ReturnType<typeof setTimeout> | null;
    blurDelayTimer: ReturnType<typeof setTimeout> | null;
    blurTimeoutTimer: ReturnType<typeof setTimeout> | null;
    abort: AbortController | null;
    seq: number;
    loadedSpec: TeleSectorSpec | null;
    loadedOriginKey: string;
  }>({
    debounceTimer: null,
    blurDelayTimer: null,
    blurTimeoutTimer: null,
    abort: null,
    seq: 0,
    loadedSpec: null,
    loadedOriginKey: '',
  });

  const clearTeleSector = useCallback((resetGpu = true) => {
    const st = teleSectorCtlRef.current;
    st.seq += 1;
    if (st.debounceTimer) { clearTimeout(st.debounceTimer); st.debounceTimer = null; }
    if (st.blurDelayTimer) { clearTimeout(st.blurDelayTimer); st.blurDelayTimer = null; }
    if (st.blurTimeoutTimer) { clearTimeout(st.blurTimeoutTimer); st.blurTimeoutTimer = null; }
    if (st.abort) { st.abort.abort(); st.abort = null; }
    setFocusBlurTarget(0, 180);
    if (resetGpu && st.loadedSpec) {
      st.loadedSpec = null;
      st.loadedOriginKey = '';
      engineRef.current?.setTeleSectorBuildings(null, null);
      wakeFullRate(400);
    } else if (resetGpu) {
      st.loadedOriginKey = '';
    }
  }, [setFocusBlurTarget, wakeFullRate]);

  const runTeleSectorCheck = useCallback(() => {
    const st = teleSectorCtlRef.current;
    st.debounceTimer = null;
    const engine = engineRef.current;
    const orig = loadedOriginRef.current;
    const teleX = teleRef.current;
    const wantOff = !engine || !orig || !liveRef.current.showBuildings || spaceStageRef.current !== 'ground';
    if (wantOff || teleX < TELE_SECTOR_EXIT_ZOOM) {
      clearTeleSector(true);
      return;
    }
    if (!st.loadedSpec && teleX < TELE_SECTOR_MIN_ZOOM) return;

    const { w, h } = canvasSizeRef.current;
    const aspect = w / Math.max(1, h);
    const originKey = `${orig.lat.toFixed(4)}_${orig.lon.toFixed(4)}`;
    if (
      st.loadedSpec &&
      st.loadedOriginKey === originKey &&
      sectorCoversView(st.loadedSpec, camRef.current.az, camRef.current.fov, aspect, teleX)
    ) {
      return;
    }

    const spec = computeTeleSectorSpec(camRef.current.az, camRef.current.fov, aspect, teleX);
    const cached = getCachedTeleSector(orig.lat, orig.lon, spec);
    if (cached.hit) {
      if (st.blurDelayTimer) { clearTimeout(st.blurDelayTimer); st.blurDelayTimer = null; }
      if (st.blurTimeoutTimer) { clearTimeout(st.blurTimeoutTimer); st.blurTimeoutTimer = null; }
      if (st.abort) { st.abort.abort(); st.abort = null; }
      st.seq += 1;
      st.loadedSpec = spec;
      st.loadedOriginKey = originKey;
      engine.setTeleSectorBuildings(cached.mesh, cached.mesh ? spec : null);
      setFocusBlurTarget(0, 180);
      wakeFullRate(500);
      return;
    }

    if (st.abort) st.abort.abort();
    if (st.blurDelayTimer) { clearTimeout(st.blurDelayTimer); st.blurDelayTimer = null; }
    if (st.blurTimeoutTimer) { clearTimeout(st.blurTimeoutTimer); st.blurTimeoutTimer = null; }

    const ctl = new AbortController();
    st.abort = ctl;
    const seq = ++st.seq;

    // 캐시 미스 시 110ms 이상 소요되면 AF 블러 시작, 최대 2.2s 안전 타임아웃
    st.blurDelayTimer = setTimeout(() => {
      st.blurDelayTimer = null;
      if (teleSectorCtlRef.current.seq === seq) {
        setFocusBlurTarget(1, 180);
      }
    }, TELE_BLUR_DELAY_MS);
    st.blurTimeoutTimer = setTimeout(() => {
      st.blurTimeoutTimer = null;
      if (teleSectorCtlRef.current.seq === seq) {
        setFocusBlurTarget(0, 280);
      }
    }, TELE_BLUR_TIMEOUT_MS);

    void fetchTelephotoSectorBuildings(orig.lat, orig.lon, spec, ctl.signal)
      .then((mesh) => {
        const cur = teleSectorCtlRef.current;
        if (cur.blurDelayTimer) { clearTimeout(cur.blurDelayTimer); cur.blurDelayTimer = null; }
        if (cur.blurTimeoutTimer) { clearTimeout(cur.blurTimeoutTimer); cur.blurTimeoutTimer = null; }
        if (cur.abort === ctl) cur.abort = null;
        if (cur.seq !== seq || ctl.signal.aborted) return;
        if (!engineRef.current || teleRef.current < TELE_SECTOR_EXIT_ZOOM || spaceStageRef.current !== 'ground' || !liveRef.current.showBuildings) {
          setFocusBlurTarget(0, 200);
          return;
        }
        if (mesh) {
          cur.loadedSpec = spec;
          cur.loadedOriginKey = originKey;
          engineRef.current.setTeleSectorBuildings(mesh, spec);
        }
        setFocusBlurTarget(0, 280);
        wakeFullRate(650);
      })
      .catch(() => {
        const cur = teleSectorCtlRef.current;
        if (cur.blurDelayTimer) { clearTimeout(cur.blurDelayTimer); cur.blurDelayTimer = null; }
        if (cur.blurTimeoutTimer) { clearTimeout(cur.blurTimeoutTimer); cur.blurTimeoutTimer = null; }
        if (cur.abort === ctl) cur.abort = null;
        if (cur.seq === seq) setFocusBlurTarget(0, 240);
      });
  }, [clearTeleSector, setFocusBlurTarget, wakeFullRate]);

  const scheduleTeleSectorCheck = useCallback((immediate = false) => {
    const st = teleSectorCtlRef.current;
    if (st.debounceTimer) {
      clearTimeout(st.debounceTimer);
      st.debounceTimer = null;
    }
    if (teleRef.current < TELE_SECTOR_EXIT_ZOOM || !liveRef.current.showBuildings || spaceStageRef.current !== 'ground') {
      clearTeleSector(true);
      return;
    }
    if (immediate) {
      runTeleSectorCheck();
    } else {
      st.debounceTimer = setTimeout(runTeleSectorCheck, TELE_SECTOR_DEBOUNCE_MS);
    }
  }, [clearTeleSector, runTeleSectorCheck]);

  const scheduleTeleSectorCheckRef = useRef(scheduleTeleSectorCheck);
  scheduleTeleSectorCheckRef.current = scheduleTeleSectorCheck;

  useEffect(() => {
    if (typeof cameraAzimuthProp === 'number') camRef.current.az = cameraAzimuthProp;
    if (typeof cameraElevationProp === 'number') camRef.current.el = cameraElevationProp;
    if (typeof fovProp === 'number') {
      camRef.current.fov = fovProp;
    } else {
      camRef.current.fov = fovForTelephoto(telephotoX);
    }
    wakeFullRate(800);
    scheduleTeleSectorCheck();
  }, [cameraAzimuthProp, cameraElevationProp, fovProp, telephotoX, wakeFullRate, scheduleTeleSectorCheck]);

  useEffect(() => {
    scheduleTeleSectorCheck();
  }, [layers.buildings, spaceStage, ready, scheduleTeleSectorCheck]);

  useEffect(() => () => clearTeleSector(false), [clearTeleSector]);

  const earthViewRef = useRef({
    camLat: latDeg,
    camLon: lonDeg,
    satAltKm: 45,
    satYawDeg: 0,
    satTiltDeg: 32,
    globeDistKm: 8500,
  });
  const earthDragRef = useRef<{
    active: boolean;
    pointerId: number;
    mode: 'pan' | 'orbit';
    startX: number;
    startY: number;
    startLat: number;
    startLon: number;
    startYaw: number;
    startTilt: number;
  }>({ active: false, pointerId: -1, mode: 'pan', startX: 0, startY: 0, startLat: latDeg, startLon: lonDeg, startYaw: 0, startTilt: 32 });
  const earthDirtyRef = useRef(true);

  const drawEarthNow = useCallback(() => {
    const engine = engineRef.current;
    const stage = spaceStageRef.current;
    if (!engine || stage === 'ground') return;
    const L = liveRef.current;
    const ev = earthViewRef.current;
    const { w, h } = canvasSizeRef.current;
    if (w < 2 || h < 2) return;
    const d = L.dateMs / 86400000 - 10957.5;
    const Lsun = ((280.460 + 0.9856474 * d) % 360 + 360) % 360;
    const gsun = (((357.528 + 0.9856003 * d) % 360 + 360) % 360) * (Math.PI / 180);
    const lam = (Lsun + 1.915 * Math.sin(gsun) + 0.020 * Math.sin(2 * gsun)) * (Math.PI / 180);
    const eps = (23.439 - 0.0000004 * d) * (Math.PI / 180);
    const subLat = Math.asin(Math.sin(eps) * Math.sin(lam)) * (180 / Math.PI);
    const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam)) * (180 / Math.PI);
    const gmst = ((280.46061837 + 360.98564736629 * d) % 360 + 360) % 360;
    const subLon = ((((ra - gmst) % 360) + 540) % 360) - 180;
    const nowDate = new Date(L.dateMs);
    const sublunar = getSublunarPoint(nowDate);
    const moonPhase = getMoonPhase(nowDate);
    const spaceLayers = useCelestialStore.getState().spaceLayers;
    const auroraInfo = useCelestialStore.getState().auroraInfo;
    const isSat = stage === 'satellite';
    const dpr = Math.min(typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1, 2);
    engine.renderEarthView({
      mode: isSat ? 'satellite' : 'globe',
      width: w,
      height: h,
      dpr,
      camLatDeg: ev.camLat,
      camLonDeg: ev.camLon,
      altKm: isSat ? ev.satAltKm : ev.globeDistKm,
      yawDeg: isSat ? ev.satYawDeg : 0,
      tiltDeg: isSat ? ev.satTiltDeg : 0,
      fovDeg: isSat ? 52 : 38,
      subsolarLatDeg: subLat,
      subsolarLonDeg: subLon,
      sublunarLatDeg: sublunar.latitude,
      sublunarLonDeg: sublunar.longitude,
      moonFraction: moonPhase.fraction,
      homeLatDeg: L.latDeg,
      homeLonDeg: L.lonDeg,
      showHomePin: spaceLayers.myLocation,
      showIsoline: !isSat && spaceLayers.mainLines,
      showNightLights: true,
      showAurora: !isSat && spaceLayers.aurora,
      auroraKp: auroraInfo?.kp ?? 2.8,
      cloudAlpha: spaceLayers.globalCloud ? 0.68 : 0.0,
      monthIndex: nowDate.getUTCMonth(),
      exposure: 1.0,
      timeSec: (typeof performance !== 'undefined' ? performance.now() : Date.now()) * 0.001,
      onAssetLoaded: () => {
        earthDirtyRef.current = true;
      },
    });
  }, []);
  const drawEarthNowRef = useRef(drawEarthNow);
  drawEarthNowRef.current = drawEarthNow;

  // 위성/지구본 단계 변경 시 호스트 콜백 동기화 (별도 WebGL 컨텍스트 없이 기존 WebGPU 캔버스 재사용)
  const enterSpaceStage = useCallback((next: 'ground' | 'satellite' | 'globe') => {
    const prev = spaceStageRef.current;
    if (prev === 'ground' && next !== 'ground') {
      earthViewRef.current.camLat = liveRef.current.latDeg;
      earthViewRef.current.camLon = liveRef.current.lonDeg;
      earthViewRef.current.satYawDeg = camRef.current.az;
      earthViewRef.current.satTiltDeg = 32;
    }
    spaceStageRef.current = next;
    setSpaceStage(next);
    useCelestialStore.getState().setViewStage(next === 'globe' ? 'space' : next);
    if (next === 'satellite') {
      useCelestialStore.getState().patchStageTelemetry({
        satAltKm: earthViewRef.current.satAltKm,
        satTiltDeg: earthViewRef.current.satTiltDeg,
        satYawDeg: earthViewRef.current.satYawDeg,
      });
    } else if (next === 'globe') {
      useCelestialStore.getState().patchStageTelemetry({
        globeLat: earthViewRef.current.camLat,
        globeLon: earthViewRef.current.camLon,
        globeDistKm: earthViewRef.current.globeDistKm,
      });
    }
    onAscendedChange?.(next !== 'ground');
    onSpaceModeChange?.(next === 'globe');
    earthDirtyRef.current = true;
    if (next === 'ground') {
      onChangeEyeHeight?.(1.6);
      wakeFullRate(1500);
    } else {
      drawEarthNowRef.current();
    }
  }, [onAscendedChange, onSpaceModeChange, onChangeEyeHeight, wakeFullRate]);

  useSkyGlobeOverlays({
    isActive: false,
    overlayLive: false,
    overlayPrewarm: false,
    overlayWarm: false,
    zoomProgressState: 0,
    currentTime: currentTime instanceof Date ? currentTime : new Date(dateMs),
    location,
    prewarmMinuteRef,
  });

  useEffect(() => {
    wakeFullRate(1200);
  }, [dateMs, latDeg, lonDeg, eyeHeightM, exposureScale, graphicsQuality, simResolution, layers, skySettings, wakeFullRate]);

  useEffect(() => { void loadGroundAlbedo(); }, []);
  // 0) ResizeObserver로 캔버스 CSS 크기를 캐시 (매 프레임 getBoundingClientRect 리플로우 제거)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    const updateSize = () => {
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(2, Math.round(rect.width || window.innerWidth || 800));
      const h = Math.max(2, Math.round(rect.height || window.innerHeight || 600));
      canvasSizeRef.current = { w, h };
    };
    updateSize();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updateSize);
      ro.observe(canvas);
    }
    window.addEventListener('resize', updateSize);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', updateSize);
    };
  }, []);

  const moonCacheRef = useRef<{ key: string; azDeg: number; altDeg: number; fraction: number; distKm: number }>({
    key: '',
    azDeg: 0,
    altDeg: -30,
    fraction: 0.5, distKm: 384400,
  });
  const winRateCacheRef = useRef<{ bucket: number; rate: number }>({ bucket: -1, rate: 0.5 });

  const cloudClockRef = useRef<SmoothClock>({ ms: NaN, at: 0 });
  const targetTimeMsRef = useRef<number>(dateMs);
  const lastSyncedPropTimeMsRef = useRef<number | null>(null);
  const isScrubbingRef = useRef<boolean>(false);
  const isDraggingRef = useRef<boolean>(false);
  const scrubSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [scrubBucketMs, setScrubBucketMs] = useState<number | null>(null);

  useEffect(() => {
    setScrubBucketMs(null);
    if (lastSyncedPropTimeMsRef.current !== null && dateMs === targetTimeMsRef.current) {
      lastSyncedPropTimeMsRef.current = dateMs;
      return;
    }
    lastSyncedPropTimeMsRef.current = dateMs;
    targetTimeMsRef.current = dateMs;
  }, [dateMs]);

  useEffect(() => {
    const unsub = subscribeScrubTime((ms) => {
      targetTimeMsRef.current = ms;
      isScrubbingRef.current = true;
      wakeFullRate(1500);
      cloudClockRef.current.ms = ms;
      cloudClockRef.current.at = performance.now();
      const b = Math.floor(ms / 3_600_000) * 3_600_000 + 1_800_000;
      setScrubBucketMs((prev) => (prev === b ? prev : b));
      if (scrubSettleTimerRef.current) clearTimeout(scrubSettleTimerRef.current);
      scrubSettleTimerRef.current = setTimeout(() => {
        scrubSettleTimerRef.current = null;
        isScrubbingRef.current = false;
        cloudClockRef.current.at = performance.now();
      }, 180);
    });
    return () => {
      unsub();
      if (scrubSettleTimerRef.current) {
        clearTimeout(scrubSettleTimerRef.current);
        scrubSettleTimerRef.current = null;
      }
    };
  }, []);

  const buildFrameInput = useCallback((overrides?: {
    dateMs?: number;
    timeSec?: number;
    camAzDeg?: number;
    camElDeg?: number;
    fovDeg?: number;
    starBoost?: number;
    shadowLift?: number;
  }): WebGpuSkyFrameInput | null => {
    if (!canvasRef.current) return null;
    const L = liveRef.current;
    const targetMs = overrides?.dateMs ?? targetTimeMsRef.current;

    let sunAz = L.sunAzimuth;
    let sunAlt = L.sunAltitude;
    if (overrides?.dateMs != null || targetMs !== L.dateMs) {
      const sp = SunCalc.getPosition(new Date(targetMs), L.latDeg, L.lonDeg);
      sunAz = (((sp.azimuth * RAD2DEG) + 180) % 360 + 360) % 360;
      sunAlt = sp.altitude * RAD2DEG;
    }

    const moonKey = `${Math.floor(targetMs / 15000)}_${L.latDeg.toFixed(2)}_${L.lonDeg.toFixed(2)}`;
    if (moonCacheRef.current.key !== moonKey) {
      const d = new Date(targetMs);
      const mp = SunCalc.getMoonPosition(d, L.latDeg, L.lonDeg);
      const mi = SunCalc.getMoonIllumination(d);
      moonCacheRef.current = {
        key: moonKey,
        azDeg: (((mp.azimuth * RAD2DEG) + 180) % 360 + 360) % 360,
        altDeg: mp.altitude * RAD2DEG,
        fraction: mi.fraction,
        distKm: mp.distance,
      };
    }

    const winBucket = Math.floor(targetMs / 10_000);
    if (winRateCacheRef.current.bucket !== winBucket) {
      const localDate = new Date(targetMs);
      const localHour = localDate.getHours() + localDate.getMinutes() / 60;
      winRateCacheRef.current = { bucket: winBucket, rate: computeNightWindowRate(localHour) };
    }
    const nightWindowRate = winRateCacheRef.current.rate;
    const nightWindowGlow = computeNightWindowGlow(sunAlt, L.cityLights, 1.0);

    const { w, h } = canvasSizeRef.current;
    const baseDpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
    const gov = governorRef.current!;
    const dpr = gov.effectiveDpr(w, h, baseDpr, L.simResolution);
    const climate = getSurfaceClimate(targetMs, L.obs);

    // 천체 추적 모드(태양/달) 시 시선을 부드럽게 맞춤
    if (!overrides?.camAzDeg && !isDraggingRef.current && L.trackingTarget) {
      if (L.trackingTarget === 'sun') {
        camRef.current.az = sunAz;
        camRef.current.el = Math.max(-85, Math.min(85, sunAlt));
      } else if (L.trackingTarget === 'moon') {
        camRef.current.az = moonCacheRef.current.azDeg;
        camRef.current.el = Math.max(-85, Math.min(85, moonCacheRef.current.altDeg));
      }
    }

    const curEye = eyeCoordRef.current ?? { lat: L.latDeg, lon: L.lonDeg };
    return {
      width: w,
      height: h,
      dpr,
      cameraAzDeg: overrides?.camAzDeg ?? camRef.current.az,
      cameraElDeg: overrides?.camElDeg ?? camRef.current.el,
      fovDeg: overrides?.fovDeg ?? camRef.current.fov,
      sunAzDeg: sunAz,
      sunAltDeg: sunAlt,
      moonAzDeg: moonCacheRef.current.azDeg,
      moonAltDeg: moonCacheRef.current.altDeg,
      moonFraction: moonCacheRef.current.fraction,
      moonDistKm: moonCacheRef.current.distKm,
      eyeHeightM: L.eyeHeightM,
      observerGroundElevM: groundElevRef.current,
      latitudeDeg: curEye.lat,
      longitudeDeg: curEye.lon,
      dateMs: targetMs,
      cloudDateMs: overrides?.dateMs ?? advanceCloudClock(cloudClockRef.current, targetMs, performance.now(), isScrubbingRef.current),
      exposureScale: L.exposureScale,
      starBrightness: L.starBrightness * (overrides?.starBoost ?? 1),
      showSun: L.showSun,
      showMoon: L.showMoon,
      showStars: L.showStars,
      showMilkyWay: L.showMilkyWay,
      showClouds: L.showClouds,
      showBuildings: L.showBuildings,
      showPaths: overrides?.dateMs == null ? L.showPaths : false,
      highQuality: L.highQuality,
      nightWindowRate,
      nightWindowGlow,
      cloudLow: L.wx.cloudLow,
      cloudMid: L.wx.cloudMid,
      cloudHigh: L.wx.cloudHigh,
      cloudAltLowKm: L.wx.cloudAltLowKm,
      windU: L.wx.windU,
      windV: L.wx.windV,
      precip: L.wx.precip,
      haze: L.wx.haze,
      shadowLift: overrides?.shadowLift ?? 0,
      toneChroma: L.toneChroma,
      interacting: overrides?.dateMs == null && (isScrubbingRef.current || isDraggingRef.current || eyeMovingRef.current),
      cloudScale: L.highQuality ? gov.cloudScale : Math.min(gov.cloudScale, 0.75),
      snowCover: climate.snow.snowCover,
      snowLineM: climate.snow.snowLineM,
      snowBeltM: climate.snow.snowBeltM,
      snowLatSign: climate.snow.latSign,
      rainWetness: climate.rainWetness,
      seasonPhase: climate.seasonPhase,
      temperateFactor: climate.temperateFactor,
      stylizedGround: TERRAIN_LOOK.stylized > 0.5,
      focusBlur: overrides?.dateMs == null ? sampleFocusBlur(performance.now()) : 0,
      eyeEastM: eyeOffsetRef.current.eastM,
      eyeSouthM: eyeOffsetRef.current.southM,
      timeSec: overrides?.timeSec ?? performance.now() * 0.001,
    };
  }, [getSurfaceClimate]);

  const drawNow = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const input = buildFrameInput();
    if (!input) return;
    engine.render(input);

    // HUD(방위 눈금자 · 화면 밖 해/달 인디케이터 · 피킹 고리) 동기화
    const L = liveRef.current;
    const hudVisible = !L.hideHudOverlay && spaceStageRef.current === 'ground';
    const hudCam = hudCameraRef.current;
    syncHudPerspectiveCamera(hudCam, camRef.current, input.width, input.height);
    compassRulerRef.current?.updateFromCamera({
      camera: hudCam,
      vw: input.width,
      vh: input.height,
      bottomInset: L.bottomInset,
      visible: hudVisible,
    });
    sunEdgeRef.current?.updateFromCamera({
      camera: hudCam,
      vw: input.width,
      vh: input.height,
      bottomInset: L.bottomInset,
      sunAltDeg: input.sunAltDeg,
      sunAzDeg: input.sunAzDeg,
      moonAltDeg: input.moonAltDeg,
      moonAzDeg: input.moonAzDeg,
      sunVisible: input.showSun,
      moonVisible: input.showMoon,
      visible: hudVisible,
      isInteracting: Boolean(input.interacting),
    });
    if ((L.pickedTarget || L.previewTarget) && hudVisible) {
      const cam = camRef.current;
      const liveEyeElevM = groundElevRef.current + Math.max(0.5, L.eyeHeightM);
      const pk = L.pickedTarget;
      const liveElDeg = pk
        ? (Math.atan2(pk.elevM - liveEyeElevM - curvatureDropM(pk.distM), Math.max(1, pk.distM)) * 180) / Math.PI
        : 0;
      const pt = pk
        ? azElToScreenPoint(pk.azDeg, liveElDeg, input.width, input.height, cam)
        : null;
      setPickedScreenPos((prev) => {
        if (!pt && !prev) return prev;
        if (pt && prev && Math.abs(pt.x - prev.x) < 0.8 && Math.abs(pt.y - prev.y) < 0.8) return prev;
        return pt;
      });
      const eyeCur = eyeCoordRef.current;
      const eyeShift = eyeCur
        ? localOffsetM({ latitude: L.latDeg, longitude: L.lonDeg }, eyeCur.lat, eyeCur.lon)
        : { eastM: 0, northM: 0 };
      const eyeShiftE = eyeShift.eastM;
      const eyeShiftS = -eyeShift.northM;
      setPickedOutlineCam((prev) => {
        if (
          prev &&
          Math.abs(prev.az - cam.az) < 0.04 &&
          Math.abs(prev.el - cam.el) < 0.04 &&
          Math.abs(prev.fov - cam.fov) < 0.04 &&
          Math.abs((prev.eyeElevM ?? 0) - liveEyeElevM) < 0.05 &&
          Math.abs((prev.eyeShiftE ?? 0) - eyeShiftE) < 0.25 &&
          Math.abs((prev.eyeShiftS ?? 0) - eyeShiftS) < 0.25
        ) {
          return prev;
        }
        return { az: cam.az, el: cam.el, fov: cam.fov, eyeElevM: liveEyeElevM, eyeShiftE, eyeShiftS };
      });
    } else {
      setPickedScreenPos((prev) => (prev === null ? prev : null));
      setPickedOutlineCam((prev) => (prev === null ? prev : null));
    }
  }, [buildFrameInput]);

  const drawNowRef = useRef(drawNow);
  drawNowRef.current = drawNow;
  const setAppReadyRef = useRef(setAppReady);
  setAppReadyRef.current = setAppReady;

  // 1) WebGPU 엔진 초기화 · 백그라운드 탭 절전 정지 · 롤링 FPS 측정 (마운트 시 1회만 생성 — 위치/프롭 변경 시 GPUDevice 재생성 금지)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    let cancelled = false;
    let rafId = 0;
    let tabHidden = typeof document !== 'undefined' ? document.hidden : false;
    let fpsFrames = 0;
    let fpsWindowStart = performance.now();

    const onVisibilityChange = () => {
      tabHidden = typeof document !== 'undefined' ? document.hidden : false;
      if (!tabHidden) {
        fpsFrames = 0;
        fpsWindowStart = performance.now();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    void WebGpuSkyEngine.create({
      canvas,
      onDeviceLost: (reason) => {
        if (!cancelled) {
          console.warn('[SkySceneWebGPU] device lost, falling back to WebGL2:', reason);
          fallbackRef.current?.(`device-lost:${reason}`);
        }
      },
    }).then((engine) => {
      if (cancelled) {
        engine.dispose();
        return;
      }
      engineRef.current = engine;
      setLutMs(engine.lutBakeMs);
      const cap = getCachedWebGpuCapability();
      if (cap?.adapterName) setAdapterLabel(cap.adapterName);
      setReady(true);
      setAppReadyRef.current(true);
      setVolumetricStatus({
        phase: 'running',
        summary: 'WebGPU',
        buildingScene: false,
        demBaking: false,
        shadersReady: true,
        terrainReady: false,
        buildingsReady: false,
      });

      let lastDrawnAt = 0;
      let prevWasFullRate = false;
      const IDLE_FRAME_INTERVAL_MS = 32; // 정지 상태: ~30fps 절전 페이싱 (120/144Hz GPU 낭비 차단)

      const loop = (now: number) => {
        if (cancelled) return;
        if (liveRef.current.isActive && !tabHidden && spaceStageRef.current === 'ground') {
          const needFullRate =
            isDraggingRef.current ||
            isScrubbingRef.current ||
            eyeMovingRef.current ||
            focusBlurRef.current.active ||
            liveRef.current.wx.precip.active ||
            now < fullRateUntilRef.current;

          if (needFullRate || now - lastDrawnAt >= IDLE_FRAME_INTERVAL_MS) {
            if (needFullRate && prevWasFullRate && lastDrawnAt > 0) {
              governorRef.current?.reportActiveFrame(now - lastDrawnAt, now);
            }
            drawNowRef.current();
            lastDrawnAt = now;
            prevWasFullRate = needFullRate;
            if (showDiagRef.current) {
              fpsFrames += 1;
              const elapsed = now - fpsWindowStart;
              if (elapsed >= 1000) {
                setFps(Math.round((fpsFrames * 1000) / elapsed));
                const nextScale = governorRef.current?.resScale ?? 1;
                setGovScale((prev) => (prev === nextScale ? prev : nextScale));
                fpsFrames = 0;
                fpsWindowStart = now;
              }
            }
          }
        } else if (liveRef.current.isActive && !tabHidden && spaceStageRef.current !== 'ground') {
          if (earthDragRef.current.active || earthDirtyRef.current || now - lastDrawnAt >= 50) {
            drawEarthNowRef.current();
            earthDirtyRef.current = false;
            lastDrawnAt = now;
          }
        }
        rafId = window.requestAnimationFrame(loop);
      };
      rafId = window.requestAnimationFrame(loop);
    }).catch((err) => {
      if (cancelled) return;
      const reason = err instanceof Error ? err.message : String(err);
      console.warn('[SkySceneWebGPU] init failed, falling back to WebGL2:', reason);
      fallbackRef.current?.(reason);
    });

    return () => {
      cancelled = true;
      longExpAbortRef.current?.abort();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (rafId) window.cancelAnimationFrame(rafId);
      setReady(false);
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, []);

  // 2) 위치 변경 또는 강제 리로드 시 근거리/원거리 DEM + 도시 도로/하천 마스크 + 근거리/원거리 건물 비동기 로드
  useEffect(() => {
    const engine = engineRef.current;
    if (!ready || !engine) return undefined;
    const forceRefresh = cityReloadNonce !== lastReloadNonceRef.current;
    lastReloadNonceRef.current = cityReloadNonce;

    // URBAN_RELOAD_M 이내 위치 이동(WASD/조이스틱 이동 커밋)은 이미 로드된 DEM·건물·도로를 유지하고 눈 위치만 갱신
    const prevOrig = loadedOriginRef.current;
    if (!forceRefresh && prevOrig) {
      const off = localOffsetM({ latitude: prevOrig.lat, longitude: prevOrig.lon }, latDeg, lonDeg);
      if (Math.hypot(off.eastM, off.northM) < URBAN_RELOAD_M) {
        eyeCoordRef.current = null;
        eyeMovingRef.current = false;
        syncEyeOffset(latDeg, lonDeg);
        wakeFullRate(800);
        return undefined;
      }
    }

    const ctl = new AbortController();
    let active = true;
    loadedOriginRef.current = { lat: latDeg, lon: lonDeg };
    eyeCoordRef.current = null;
    eyeMovingRef.current = false;
    eyeOffsetRef.current = { eastM: 0, southM: 0 };

    // 이전 위치의 지형·건물·도로·불빛·캐시를 정리해 새 위치 로드 중 잔상 방지
    demBundleRef.current = { near: null, far: null };
    bldPickRef.current = null;
    horizonCacheRef.current = null;
    climateCacheRef.current = null;
    groundElevRef.current = fallbackElevM;
    setDemReady(false);
    setUrbanReady(false);
    setBldCount(0);
    setFarBldCount(0);
    clearTeleSector(true);
    engine.setDemPatches(null, null);
    engine.setBuildings(null);
    engine.setTeleSectorBuildings(null, null);
    engine.setRoads(null);
    engine.setUrbanMask(null);
    engine.setFarCity(null);
    engine.setCityPatch(null);
    engine.setFarLamps(null);
    engine.setFarCityLightPoints(null);
    wakeFullRate(2500);

    const roads = new RoadMeshLoader(mvtBridgeLoader, (mesh) => { if (active) engineRef.current?.setRoads(mesh); });
    let latestSolidRoads: Float32Array | null = null;
    let latestAprons: BuildingApronInput | null = null;
    let nearBldMesh: BuildingMeshData | null = null;
    let promotedFar: Awaited<ReturnType<typeof promotedFarMeshAsync>> = null;
    const farLightTiles = new Map<string, FarTileData>();
    let tallTiles = new Map<string, FarTileData>();   // 입체로 세우는 초고층(farLandmarks.ts)
    let applySeq = 0;
    const applyMergedBuildings = async () => {
      const seq = ++applySeq;
      if (!active || !engineRef.current) return;
      if (!nearBldMesh && !promotedFar && !tallTiles.size) return;
      const merged = promotedFar || tallTiles.size
        ? await mergeBuildingsAsync(nearBldMesh, tallTiles, latDeg, lonDeg, undefined, promotedFar)
        : nearBldMesh;
      if (merged) await prepareFarVerts(merged);
      if (seq !== applySeq || !active || !engineRef.current || !merged) return;
      bldPickRef.current = merged.pick ?? null;
      engineRef.current.setBuildings(merged);
      setBldCount(merged.buildingCount ?? 0);
      wakeFullRate(1500);
    };
    roads.update(latDeg, lonDeg);

    let demRetryTimer: ReturnType<typeof setTimeout> | undefined;
    const demJob = loadWebGpuDemBundle(latDeg, lonDeg, ctl.signal);
    // 첫 로딩 화면 해제 조건: 지형(DEM) + 주변 건물 요청이 끝남(성공/실패 무관) 또는 15초 상한
    const gate = { dem: false, bld: false };
    const releaseGate = () => {
      setVolumetricStatus({ terrainReady: true, buildingsReady: true });
    };
    const markGate = (k: 'dem' | 'bld') => {
      gate[k] = true;
      if (gate.dem && gate.bld) releaseGate();
    };
    const gateTimer = setTimeout(releaseGate, 15000);
    void demJob.then(() => markGate('dem'), () => markGate('dem'));
    void demJob
      .then(async ({ near, far }) => {
        if (!active || !engineRef.current) return;
        demBundleRef.current = { near, far };
        horizonCacheRef.current = null;
        engineRef.current.setDemPatches(near, far);
        const spot = `${latDeg},${lonDeg}`, tries = demRetryRef.current.key === spot ? demRetryRef.current.n : 0;
        if (demHasStandIn(near) && tries < 3) {
          demRetryRef.current = { key: spot, n: tries + 1 };
          demRetryTimer = setTimeout(() => { if (active) useCelestialStore.getState().requestCityReload(); }, 3000 * 2 ** (tries + 1));
        }
        const { eastM: ex, southM: ez } = eyeOffsetRef.current;
        const ground = observerGroundM(near, ex, ez) ?? observerGroundM(far, ex, ez);
        if (ground != null) groundElevRef.current = ground;
        setDemReady(Boolean(near || far));
        wakeFullRate(1500);

        const lightMapPromise = loadNightLights().catch(() => null);
        const nightPatchPromise = ensureNightPatch(latDeg, lonDeg).catch(() => null);
        void nightPatchPromise.then((p) => {
          if (!p || !active || !engineRef.current) return;
          engineRef.current.setCityPatch(p);
          wakeFullRate(800);
        });
        const nlLocPromise = ensureNightLightsForLocation(latDeg, lonDeg).catch(() => null);

        // 30~330 km 원거리 도시 밤 불빛 점(NLB1) 비동기 로드
        void nlLocPromise.then(() => {
          if (!active || !engineRef.current) return;
          const nl = getCachedNightLights();
          if (hasNightLightData(nl)) {
            const pts = buildCityLightPoints(nl, latDeg, lonDeg, { minDistKm: 24, maxDistKm: 330 });
            engineRef.current.setFarCityLightPoints(pts);
          }
        }).catch(() => {});

        const sample: HeightSampler = Object.assign(
          (eastM: number, southM: number) => sampleWebGpuDemElevM(near, eastM, southM) ?? sampleWebGpuDemElevM(far, eastM, southM),
          { __demNative: { fine: demNativeRef(near), far: demNativeRef(far) } },   // 먼 건물 고르기를 별도 스레드(WASM)에서
        );
        const ground0 = groundElevRef.current;
        const eyeM = farPlanEyeM(ground0, true);   // PC 는 처음부터 높은 눈으로 고름(눈을 올려도 다시 안 고름)
        const tallJob = loadTallLandmarks({ lat: latDeg, lon: lonDeg, eyeM, sample, promoteM: FAR_PROMOTE_M, signal: ctl.signal }).then(({ tiles, complete }) => {
          if (!active) return false;
          tallTiles = tiles;
          if (tiles.size) void applyMergedBuildings();
          return complete;
        }).catch(() => false);

        // 원거리 건물 실루엣·간선도로(900m~30km): 디스크 캐시 우선, 없으면 MVT/FAR1 타일 점진 로드
        if (!forceRefresh) {
          try {
            const [cached, cachedPromoted] = await Promise.all([readFarLightDiskCache(latDeg, lonDeg, true), readFarPromotedCache(latDeg, lonDeg, true)]);
            if (!active || !engineRef.current) return;
            if (cached && (cached.lights || cached.lamps)) {
              if (cachedPromoted) { promotedFar = cachedPromoted; void applyMergedBuildings(); }
              engineRef.current.setFarCity(cached.lights);
              engineRef.current.setFarLamps(cached.lamps);
              setFarBldCount(cached.lights?.silCount ?? 0);
              wakeFullRate(1500);
              return;
            }
          } catch { /* fallback to network */ }
        }

        const [profile, lightMap] = await Promise.all([
          buildHorizonProfileAsync(sample, eyeM, { maxDistM: 30000 }, ctl.signal, { near, far }),
          lightMapPromise,
        ]);
        if (!active || !engineRef.current || !profile) return;

        let waveShown = false, finalStarted = false;
        const baseOpts = {
          lat: latDeg,
          lon: lonDeg,
          eyeM,
          sample,
          profile,
          existing: farLightTiles,
          signal: ctl.signal,
          ...FAR_CITY_LOAD,
          maxTiles: 128,
          promoteComplex3DMaxDistM: FAR_PROMOTE_M,
          keepTile: lightMap ? (la: number, lo: number) => lightAt(lightMap, la, lo) >= 0.008 : undefined,
          concurrency: 6,
          fetchConcurrency: 12,
        };
        try {
          let res = await loadFarBuildings({
            ...baseOpts,
            forceRefresh,
            onProgress: (p) => {
              if (!active || !engineRef.current) return;
              // 가까운 12타일이 오면 한 번만 먼저 보이고, 나머지는 다 온 뒤 한 번에(WebGL 쪽과 같은 규칙)
              if (!waveShown && p.tilesDone >= 12 && p.tilesDone < p.tilesTotal) {
                waveShown = true;
                void buildFarLightsAndLampsAsync([...farLightTiles.values(), ...tallTiles.values()], latDeg, lonDeg)
                  .then(({ lights, lamps }) => {
                    if (!active || finalStarted || !engineRef.current) return;
                    engineRef.current.setFarCity(lights);
                    engineRef.current.setFarLamps(lamps);
                    setFarBldCount(lights?.silCount ?? 0);
                    wakeFullRate(1200);
                  })
                  .catch(() => {});
              }
            },
          });
          if (res.failed > 0 && active && engineRef.current) {
            await new Promise<void>((r) => setTimeout(r, 350));
            if (active && engineRef.current) {
              const retry = await loadFarBuildings({ ...baseOpts, forceRefresh: true });
              res = { ...retry, fetched: res.fetched + retry.fetched, bytes: res.bytes + retry.bytes };
            }
          }
          if (!active || !engineRef.current) return;

          // 중·원거리(1~9 km) 승격 3D 초고층·복합 랜드마크를 백그라운드 C++ WASM으로 병합
          const tallDone = await tallJob;   // 세울 초고층이 정해져야 같은 건물을 윤곽에서 뺄 수 있음
          const nextPromoted = await promotedFarMeshAsync(tallTiles, farLightTiles, latDeg, lonDeg, nearBldMesh);
          if (active && engineRef.current && nextPromoted) {
            promotedFar = nextPromoted;
            await applyMergedBuildings();
          }

          const [nightPatch, nlField] = await Promise.all([nightPatchPromise, nlLocPromise]);
          const cityField = nightPatch ?? nlField;
          if (!active || !engineRef.current) return;
          const nl = getCachedNightLights();
          const nightLights = hasNightLightData(nl) ? nl : (lightMap ?? null);
          finalStarted = true;
          const { lights, lamps, raw } = await buildFarLightsAndLampsAsync([...farLightTiles.values(), ...tallTiles.values()], latDeg, lonDeg, {
            syntheticSourceTiles: farLightTiles.values(),
            synthetic: nightLights || cityField
              ? { sample, eyeM, ground0, profile, nightLights, cityField }
              : undefined,
          });
          if (!active || !engineRef.current) return;
          engineRef.current.setFarCity(lights);
          engineRef.current.setFarLamps(lamps);
          setFarBldCount(lights?.silCount ?? 0);
          wakeFullRate(1500);
          if (res.failed === 0 && !res.truncated && tallDone && nightPatch) {
            void writeFarLightDiskCache(latDeg, lonDeg, true, lights, lamps, raw);
            void writeFarPromotedCache(latDeg, lonDeg, true, nextPromoted);
          }
        } catch { /* ignore */ }
      })
      .catch(() => {});

    const maskJob = fetchUrbanMask(latDeg, lonDeg, {
      signal: ctl.signal,
      forceRefresh,
    });
    void maskJob
      .then((mask) => {
        if (!active || !engineRef.current) return;
        latestAprons = apronInputFromUrbanMask(mask);
        engineRef.current.setUrbanMask(mask);
        roads.update(latDeg, lonDeg, latestSolidRoads, latestAprons);
        setUrbanReady(Boolean(mask));
        if (mask && !mask.nature) {
          const mvtLc = mask.landcover ? { data: mask.landcover, size: mask.size, halfM: mask.halfM } : null;
          void loadNatureAtlas(latDeg, lonDeg, mvtLc, ctl.signal)
            .then((nature) => {
              if (!active || !engineRef.current || !nature) return;
              mask.nature = nature;
              engineRef.current.setUrbanMask(mask);
            })
            .catch(() => {});
        }
      })
      .catch(() => {});

    // 땅과 지도가 다 오면 앱과 같은 차례(건물 높이 · 물 · 도로 · 건물 바닥)로 가까운 땅을 다듬어 바꿔 끼움
    void Promise.all([demJob, maskJob])
      .then(async ([{ near, far }, mask]) => {
        const cover = near && mask ? await terrainCoverOf(mask, latDeg, lonDeg) : null;
        if (!active || !near || !cover) return;
        const shaped = await shapeTerrainRgba(near.rgba, near, cover, () => !active);
        if (!active || !engineRef.current || !shaped || shaped.stats.touched === 0) return;
        near.rgba = shaped.rgba;
        demBundleRef.current = { near, far };
        horizonCacheRef.current = null;
        engineRef.current.setDemPatches(near, far);
        latestSolidRoads = shaped.solidRoads ?? null;
        roads.update(latDeg, lonDeg, latestSolidRoads, latestAprons);
        const ground = observerGroundM(near, eyeOffsetRef.current.eastM, eyeOffsetRef.current.southM);
        if (ground != null) groundElevRef.current = ground;
      })
      .catch((err) => console.warn('[SkySceneWebGPU] 땅 다듬기 실패:', err));

    void fetchNearbyBuildings(latDeg, lonDeg, {
      radiusM: BUILDING_RADIUS_M,
      signal: ctl.signal,
      forceRefresh,
      onNearReady: (nearMesh) => {
        if (!active || !engineRef.current || nearBldMesh) return;
        nearBldMesh = nearMesh;
        void applyMergedBuildings();
      },
    })
      .then((mesh) => {
        if (!active || !engineRef.current) return;
        nearBldMesh = mesh;
        void applyMergedBuildings();
      })
      .catch(() => {})
      .finally(() => markGate('bld'));

    return () => {
      active = false;
      clearTimeout(gateTimer);
      clearTimeout(demRetryTimer);
      roads.dispose();
      ctl.abort();
    };
  }, [ready, latDeg, lonDeg, cityReloadNonce]);

  // 2.5) 중·상층 구름 분포: 시간 칸(정시 + 30분) · 위치 · 예보가 바뀔 때만 다시 계산
  const pathData: CloudPathData[] | undefined = sim?.pathData;
  // 시간별 예보 고리가 있으면 그것만 봄(보간 날씨는 매 초 새 배열이라 그때마다 다시 계산하게 됨)
  const liveWeather = pathData?.length ? null : interpolatedWeather;
  const propBucketMs = Math.floor(dateMs / 3_600_000) * 3_600_000 + 1_800_000;
  const bucketMs = scrubBucketMs ?? propBucketMs;
  const cloudSpeed = skySettings.volumetricCloudSpeed;
  const cloudLife = skySettings.volumetricCloudLife;
  const cloudFill = skySettings.volumetricFill ?? true;
  /** 앱 화면(skyScene3DGlVolStep)과 같은 인자 — 층 목록이 엔진마다 갈리지 않게 여기 한 곳에서만 만듭니다. */
  const cloudSceneArgs = useCallback((ms: number): LiveSceneArgs | null => {
    const date = new Date(ms);
    const ring = pathData?.length ? getForecastWeather(pathData, date) : (liveWeather ?? []);
    if (!ring.length) return null;
    const metars = observationsFor(latDeg, lonDeg) as MetarObs[];
    return {
      lat: latDeg, lon: lonDeg, heightM: groundElevRef.current, date, pathData, obs: ring[0], interpolatedWeather: ring,
      metar: metars.length ? nearestStationLatest(metars) : null, metars,
      az: camRef.current.az, el: camRef.current.el, fov: camRef.current.fov, altitudeM: 2, cloudSpeed, cloudLife, fill: cloudFill,
    };
  }, [latDeg, lonDeg, pathData, liveWeather, cloudSpeed, cloudLife, cloudFill]);
  const cloudMinuteMs = Math.floor(dateMs / 60_000) * 60_000;
  const cloudMinuteRef = useRef(cloudMinuteMs);
  cloudMinuteRef.current = cloudMinuteMs;
  const bakedCloudRef = useRef<{ ms: number; data: WebGpuCloudWeatherData } | null>(null);
  /** 시간 칸 무늬 위에 지금 분의 층 값을 얹음(WebGL2 updateContinuousScene). 칸 밖 시각(시간 끌기)이면 칸 값 그대로. */
  const applyCloudMinute = useCallback(() => {
    const baked = bakedCloudRef.current;
    if (!baked || !engineRef.current) return;
    const ms = cloudMinuteRef.current;
    const args = Math.abs(ms - baked.ms) <= 1_800_000 ? cloudSceneArgs(ms) : null;
    engineRef.current.setCloudWeather(args ? advanceWebGpuCloudLayers(baked.data, args) : baked.data);
    wakeFullRate(2000);
  }, [cloudSceneArgs, wakeFullRate]);
  useEffect(() => {
    if (!ready) return undefined;
    let cancelled = false;
    const timer = setTimeout(() => {
      const args = cloudSceneArgs(bucketMs);
      if (!args) return;
      loadWebGpuCloudWeather(args, () => cancelled)
        .then((weather) => {
          if (cancelled || !weather) return;
          bakedCloudRef.current = { ms: bucketMs, data: weather };
          applyCloudMinute();
        })
        .catch((err) => console.warn('[SkySceneWebGPU] 구름 분포 계산 실패:', err));
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [ready, bucketMs, cloudSceneArgs, applyCloudMinute]);
  useEffect(() => {
    if (!ready) return undefined;
    const timer = setTimeout(applyCloudMinute, 250);
    return () => clearTimeout(timer);
  }, [ready, cloudMinuteMs, applyCloudMinute]);

  // 3) 포인터 드래그(방위/고도 회전) · 짧은 클릭 3D 피킹 · 우클릭 컨텍스트 메뉴 · 휠 줌(telephotoX)/Shift+휠 시간 스크럽 · 키보드
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || disableGestures) return undefined;

    let dragging = false;
    let downX = 0;
    let downY = 0;
    let downAt = 0;
    let lastX = 0;
    let lastY = 0;

    const markAdjusting = () => {
      setViewAdjusting(true);
      setHudPose({ ...camRef.current });
      scheduleTeleSectorCheckRef.current();
      if (viewAdjustTimerRef.current) clearTimeout(viewAdjustTimerRef.current);
      viewAdjustTimerRef.current = setTimeout(() => {
        viewAdjustTimerRef.current = null;
        setViewAdjusting(false);
      }, 650);
    };

    const applyZoomDelta = (deltaZoom: number) => {
      const factor = Math.pow(1.12, deltaZoom);
      const rawTele = teleRef.current * factor;
      if (rawTele < TELE_MIN - 0.015 && deltaZoom < 0) liveRef.current.onZoomMinLimit?.();
      const nextTele = Math.max(TELE_MIN, Math.min(TELE_MAX, rawTele));
      teleRef.current = nextTele;
      camRef.current.fov = fovForTelephoto(nextTele);
      liveRef.current.onChangeTelephoto?.(Math.round(nextTele * 10) / 10);
      wakeFullRate(1200);
      markAdjusting();
    };

    const runPickAtClient = (clientX: number, clientY: number, exactGround = false) => {
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const { near, far } = demBundleRef.current;
      const { eastM: eyeE, southM: eyeS } = eyeOffsetRef.current;
      const curEye = eyeCoordRef.current ?? { lat: liveRef.current.latDeg, lon: liveRef.current.lonDeg };
      const nearRadius = near ? 0.96 * 0.5 * (near.blockTiles - 1) * near.tileSpanM : 0;
      const sample: HeightSampler = (eastM, southM) => {
        const gx = eastM + eyeE;
        const gz = southM + eyeS;
        const hNear = sampleWebGpuDemElevM(near, gx, gz);
        if (hNear == null) return sampleWebGpuDemElevM(far, gx, gz);
        if (!far || nearRadius <= 0) return hNear;
        const dist = Math.hypot(gx, gz);
        const t = Math.max(0, Math.min(1, (dist - nearRadius * 0.78) / (nearRadius * 0.22)));
        const blend = t * t * (3 - 2 * t);
        if (blend <= 0.001) return hNear;
        const hFar = sampleWebGpuDemElevM(far, gx, gz);
        return hFar == null ? hNear : hNear + (hFar - hNear) * blend;
      };
      const eyeM = groundElevRef.current + Math.max(0.5, liveRef.current.eyeHeightM);
      const target = pickWebGpuTarget({
        x,
        y,
        width: rect.width || canvasSizeRef.current.w,
        height: rect.height || canvasSizeRef.current.h,
        cam: camRef.current,
        sample,
        eyeM,
        latDeg: curEye.lat,
        lonDeg: curEye.lon,
        buildings: bldPickRef.current,
        buildingEyeOffset: { eastM: eyeE, southM: eyeS },
        exactGround,
      });
      return { x, y, w: rect.width || canvasSizeRef.current.w, h: rect.height || canvasSizeRef.current.h, target };
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || spaceStageRef.current !== 'ground') return;
      dragging = true;
      isDraggingRef.current = true;
      wakeFullRate(1500);
      downX = e.clientX;
      downY = e.clientY;
      downAt = performance.now();
      lastX = e.clientX;
      lastY = e.clientY;
      canvas.style.cursor = 'grabbing';
      try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!dragging) return;
      wakeFullRate(1200);
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      const scale = camRef.current.fov / Math.max(300, canvasSizeRef.current.h || 600);
      camRef.current.az = ((camRef.current.az - dx * scale) % 360 + 360) % 360;
      camRef.current.el = Math.max(-85, Math.min(85, camRef.current.el + dy * scale));
      markAdjusting();
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      isDraggingRef.current = false;
      canvas.style.cursor = 'grab';
      wakeFullRate(1200);
      try { canvas.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
      if (moved < 6 && performance.now() - downAt < 320 && liveRef.current.pickEnabled && liveRef.current.onPickTarget) {
        const picked = runPickAtClient(e.clientX, e.clientY);
        liveRef.current.onPickTarget(picked.target);
      }
    };

    const onContextMenu = (e: MouseEvent) => {
      if (spaceStageRef.current !== 'ground' || !liveRef.current.onContextMenuPick) return;
      e.preventDefault();
      const picked = runPickAtClient(e.clientX, e.clientY, true);
      liveRef.current.onContextMenuPick({
        x: picked.x,
        y: picked.y,
        containerW: picked.w,
        containerH: picked.h,
        target: picked.target,
      });
    };

    const onWheel = (e: WheelEvent) => {
      if (spaceStageRef.current !== 'ground') return;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const pinchStep = Math.max(-2.5, Math.min(2.5, -e.deltaY / 35));
        if (Math.abs(pinchStep) > 0.005) applyZoomDelta(pinchStep);
        return;
      }
      e.preventDefault();
      if (e.shiftKey) {
        const dir = e.deltaY > 0 ? -1 : 1;
        window.dispatchEvent(new CustomEvent('forescape:time-scrub', { detail: { deltaMinutes: dir * 10 } }));
        return;
      }
      const step = -Math.sign(e.deltaY) * Math.min(2, Math.max(0.35, Math.abs(e.deltaY) / 120));
      applyZoomDelta(step);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (!liveRef.current.isActive || spaceStageRef.current !== 'ground') return;
      const targetEl = e.target as HTMLElement | null;
      if (targetEl && (targetEl.tagName === 'INPUT' || targetEl.tagName === 'TEXTAREA' || targetEl.isContentEditable)) return;
      if (e.altKey) return;
      const k = e.key;
      if ((e.ctrlKey || e.metaKey) && (k === '=' || k === '+' || k === '-' || k === '0')) {
        e.preventDefault();
        if (k === '0') {
          teleRef.current = 1;
          camRef.current.fov = fovForTelephoto(1);
          liveRef.current.onChangeTelephoto?.(1);
          wakeFullRate(1000);
          markAdjusting();
        } else {
          applyZoomDelta(k === '-' ? -1 : 1);
        }
        return;
      }
      if (e.ctrlKey || e.metaKey) return;
      const stepDeg = Math.max(0.4, (camRef.current.fov / 60) * 3.5);
      // 방향키는 시선 회전, WASD는 DesktopSkyHud(useDesktopWasdMove)가 위치 이동(setEyeLocation)을 담당
      if (k === 'ArrowLeft') {
        e.preventDefault();
        camRef.current.az = ((camRef.current.az - stepDeg) % 360 + 360) % 360;
        wakeFullRate(1000); markAdjusting();
      } else if (k === 'ArrowRight') {
        e.preventDefault();
        camRef.current.az = (camRef.current.az + stepDeg) % 360;
        wakeFullRate(1000); markAdjusting();
      } else if (k === 'ArrowUp') {
        e.preventDefault();
        camRef.current.el = Math.min(85, camRef.current.el + stepDeg);
        wakeFullRate(1000); markAdjusting();
      } else if (k === 'ArrowDown') {
        e.preventDefault();
        camRef.current.el = Math.max(-85, camRef.current.el - stepDeg);
        wakeFullRate(1000); markAdjusting();
      } else if (k === '=' || k === '+') {
        applyZoomDelta(1);
      } else if (k === '-' || k === '_') {
        applyZoomDelta(-1);
      }
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('contextmenu', onContextMenu);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKeyDown);

    return () => {
      isDraggingRef.current = false;
      if (viewAdjustTimerRef.current) {
        clearTimeout(viewAdjustTimerRef.current);
        viewAdjustTimerRef.current = null;
      }
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('contextmenu', onContextMenu);
      canvas.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [disableGestures, wakeFullRate]);

  const handleObj: SkyScene3DHandle = {
    takeSnapshot: async (options) => {
      drawNow();
      return engineRef.current?.takeSnapshot(options?.format ?? 'jpeg', options?.compress ?? 0.92) ?? null;
    },
    getLastSnapshotError: () => null,
    getLastBufferMean: () => 0,
    getRenderState: () => ({
      view: {
        az: camRef.current.az,
        el: camRef.current.el,
        roll: 0,
        fov: camRef.current.fov,
        aspect: canvasSizeRef.current.w / Math.max(1, canvasSizeRef.current.h),
      },
      slab: null,
      volPhase: ready ? 'running' : 'creating',
      scene: null,
    }),
    setEyeLocation: (latitude, longitude) => {
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
      eyeCoordRef.current = { lat: latitude, lon: longitude };
      eyeMovingRef.current = true;
      syncEyeOffset(latitude, longitude);
      wakeFullRate(800);
    },
    clearEyeLocation: () => {
      eyeCoordRef.current = null;
      eyeMovingRef.current = false;
      syncEyeOffset(liveRef.current.latDeg, liveRef.current.lonDeg);
      wakeFullRate(600);
    },
    isVolumetricReady: () => ready,
    renderRemote: async (view, opts) => {
      const prev = { ...camRef.current };
      camRef.current = { az: view.az, el: view.el, fov: view.fov };
      drawNow();
      const uri = engineRef.current?.takeSnapshot(opts?.format ?? 'jpeg', opts?.compress ?? 0.92) ?? null;
      camRef.current = prev;
      drawNow();
      return { uri, ready, error: uri ? null : 'webgpu-snapshot-failed', state: null };
    },
    renderLongExposure: async (view, opts) => {
      const engine = engineRef.current;
      const durationSec = Math.max(1, opts.durationSec ?? 30);
      const steps = Math.max(2, Math.min(96, opts.steps ?? (opts.mode === 'trails' ? 32 : 16)));
      const exposureGain = opts.exposureGain ?? 1;
      if (!engine || !ready) {
        return { uri: null, ready: false, error: 'webgpu-not-ready', mode: opts.mode, durationSec, steps: 0, exposureGain, state: null };
      }

      longExpAbortRef.current?.abort();
      const ctl = new AbortController();
      longExpAbortRef.current = ctl;
      const onExternalAbort = () => ctl.abort();
      opts.signal?.addEventListener('abort', onExternalAbort, { once: true });

      const startMs = opts.startTimeMs ?? liveRef.current.dateMs;
      const baseTimeSec = performance.now() * 0.001;
      try {
        const uri = await engine.renderLongExposure({
          steps,
          lighten: opts.mode === 'trails',
          exposureGain,
          shadowLift: opts.shadowLift ?? 0,
          format: opts.format ?? 'jpeg',
          compress: opts.compress ?? 0.92,
          signal: ctl.signal,
          onStepProgress: opts.onStepProgress,
          buildFrameInput: (stepIdx, total) => {
            const frac = total > 1 ? stepIdx / (total - 1) : 0;
            const stepMs = opts.mode === 'tracked' ? startMs : startMs + frac * durationSec * 1000;
            const input = buildFrameInput({
              dateMs: stepMs,
              timeSec: baseTimeSec + frac * durationSec,
              camAzDeg: view.az,
              camElDeg: view.el,
              fovDeg: view.fov,
              starBoost: opts.starBoost ?? 1,
              shadowLift: opts.shadowLift ?? 0,
            });
            return input!;
          },
        });
        return {
          uri,
          ready,
          error: uri ? null : (ctl.signal.aborted ? 'aborted' : 'webgpu-long-exposure-failed'),
          mode: opts.mode,
          durationSec,
          steps,
          exposureGain,
          state: null,
        };
      } finally {
        opts.signal?.removeEventListener('abort', onExternalAbort);
        if (longExpAbortRef.current === ctl) longExpAbortRef.current = null;
        drawNow();
      }
    },
    cancelLongExposure: () => {
      longExpAbortRef.current?.abort();
    },
    setCameraView: (azDeg, elDeg, fovDeg) => {
      camRef.current.az = ((azDeg % 360) + 360) % 360;
      camRef.current.el = Math.max(-85, Math.min(85, elDeg));
      if (typeof fovDeg === 'number') camRef.current.fov = Math.max(1.5, Math.min(120, fovDeg));
      wakeFullRate(800);
      scheduleTeleSectorCheckRef.current();
      drawNow();
    },
    getHorizonProfile: () => {
      const { near, far } = demBundleRef.current;
      if (!near && !far) return null;
      const eyeM = groundElevRef.current + Math.max(0.5, liveRef.current.eyeHeightM);
      const key = `${latDeg.toFixed(3)}_${lonDeg.toFixed(3)}_${Math.round(eyeM)}`;
      if (horizonCacheRef.current?.key === key) return horizonCacheRef.current.prof;
      const sample: HeightSampler = (eastM, southM) =>
        sampleWebGpuDemElevM(near, eastM, southM) ?? sampleWebGpuDemElevM(far, eastM, southM);
      const prof = buildHorizonProfile(sample, eyeM, { maxDistM: 40000 });
      horizonCacheRef.current = { key, prof };
      return prof;
    },
    getSkyline: () => {
      const prof = handleObj.getHorizonProfile?.();
      return prof ? (azDeg: number) => skylineAngleDeg(prof, azDeg) : null;
    },
    targetFromLatLon: (latitude, longitude, elevM) => {
      const { near, far } = demBundleRef.current;
      const sample: HeightSampler = (eastM, southM) =>
        sampleWebGpuDemElevM(near, eastM, southM) ?? sampleWebGpuDemElevM(far, eastM, southM);
      const cosLat = Math.max(0.05, Math.cos((liveRef.current.latDeg * Math.PI) / 180));
      const eastM = (longitude - liveRef.current.lonDeg) * 111_320 * cosLat;
      const southM = -(latitude - liveRef.current.latDeg) * 111_320;
      const eyeElevM = groundElevRef.current + Math.max(0.5, liveRef.current.eyeHeightM);
      return { ...targetPointAt(sample, eyeElevM, eastM, southM, elevM, makeToLatLon(liveRef.current.latDeg, liveRef.current.lonDeg)), eyeElevM };
    },
    enterSpace: () => enterSpaceStage('satellite'),
    enterSpaceFromSatellite: () => enterSpaceStage('globe'),
    landToGround: () => enterSpaceStage('ground'),
    setSatelliteDial: (patch) => {
      const ev = earthViewRef.current;
      const p = patch as { altKm?: number; tiltDeg?: number; yawDeg?: number; latDeg?: number; lonDeg?: number };
      if (p.altKm !== undefined && Number.isFinite(p.altKm)) {
        ev.satAltKm = Math.max(20, Math.min(200, p.altKm));
      }
      if (p.tiltDeg !== undefined && Number.isFinite(p.tiltDeg)) {
        ev.satTiltDeg = Math.max(0, Math.min(74, p.tiltDeg));
      }
      if (p.yawDeg !== undefined && Number.isFinite(p.yawDeg)) {
        ev.satYawDeg = ((p.yawDeg % 360) + 360) % 360;
      }
      if (p.latDeg !== undefined && Number.isFinite(p.latDeg)) {
        ev.camLat = Math.max(-85, Math.min(85, p.latDeg));
      }
      if (p.lonDeg !== undefined && Number.isFinite(p.lonDeg)) {
        ev.camLon = ((((p.lonDeg + 180) % 360) + 360) % 360) - 180;
      }
      useCelestialStore.getState().patchStageTelemetry({
        satAltKm: ev.satAltKm,
        satTiltDeg: ev.satTiltDeg,
        satYawDeg: ev.satYawDeg,
      });
      earthDirtyRef.current = true;
      if (spaceStageRef.current === 'satellite') drawEarthNowRef.current();
    },
    setGlobeDial: (patch) => {
      const ev = earthViewRef.current;
      const latIn = patch.latDeg ?? patch.lat;
      const lonIn = patch.lonDeg ?? patch.lon;
      if (latIn !== undefined || lonIn !== undefined) {
        const nextLat = latIn !== undefined ? Math.max(-85, Math.min(85, latIn)) : ev.camLat;
        const nextLon = lonIn !== undefined ? ((((lonIn + 180) % 360) + 360) % 360) - 180 : ev.camLon;
        ev.camLat = nextLat;
        ev.camLon = nextLon;
        useCelestialStore.getState().patchStageTelemetry({ globeLat: nextLat, globeLon: nextLon });
      }
      if (patch.fovZoom !== undefined && Number.isFinite(patch.fovZoom)) {
        const fz = Math.max(0.5, Math.min(3.0, patch.fovZoom));
        useCelestialStore.getState().patchStageTelemetry({ globeZoomX: fz });
      }
      if (patch.distKm !== undefined && Number.isFinite(patch.distKm)) {
        ev.globeDistKm = Math.max(1500, Math.min(40000, patch.distKm));
        useCelestialStore.getState().patchStageTelemetry({ globeDistKm: ev.globeDistKm });
      }
      earthDirtyRef.current = true;
      if (spaceStageRef.current === 'globe') drawEarthNowRef.current();
    },
  };

  useImperativeHandle(ref, () => handleObj, [ready, drawNow, buildFrameInput, enterSpaceStage, latDeg, lonDeg]);

  useEffect(() => {
    if (!registerPrimary) return undefined;
    setPrimarySky(handleObj);
    return () => setPrimarySky(null);
  }, [registerPrimary, ready]);

  const badgeStatus = [
    'WebGPU',
    fps != null ? `${fps}fps` : null,
    govScale < 0.99 ? `${govScale.toFixed(2)}×` : null,
    lutMs != null ? `LUT ${lutMs}ms` : null,
    demReady ? 'DEM' : null,
    urbanReady ? 'URB' : null,
    bldCount > 0 ? `BLD ${bldCount}` : null,
    farBldCount > 0 ? `FAR ${farBldCount}` : null,
    wx.precip.active ? (wx.precip.snowFrac >= 0.5 ? 'SNOW' : 'RAIN') : null,
    adapterLabel,
  ].filter(Boolean).join(' · ');

  const { w: sceneW, h: sceneH } = canvasSizeRef.current;

  return (
    <View style={[styles.container, fullScreen ? StyleSheet.absoluteFill : { flex: 1 }]}>
      <canvas
        ref={canvasRef}
        style={{
          width: '100%',
          height: '100%',
          display: 'block',
          touchAction: 'none',
          cursor: disableGestures ? 'default' : 'grab',
        }}
      />

      {/* 지상 HUD 오버레이 (방위 눈금 · 화면 밖 태양/달 인디케이터 · 하단 방위 눈금자 · 피킹 대상 고리) */}
      {!hideHudOverlay && !hideCompassBar && spaceStage === 'ground' && (
        <ViewfinderOverlay
          cameraAzimuth={hudPose.az}
          cameraElevation={hudPose.el}
          cameraFov={hudPose.fov}
          theme={theme}
          adjusting={viewAdjusting}
          lensAspect={showLensInfo ? sceneW / Math.max(1, sceneH) : undefined}
          topInset={topInset}
        />
      )}
      {!hideHudOverlay && spaceStage === 'ground' && (
        <>
          <OffscreenSunEdgeIndicator ref={sunEdgeRef} />
          <BottomCompassRuler ref={compassRulerRef} />
        </>
      )}
      {pickedTarget && pickedOutlineCam && spaceStage === 'ground' && (
        <PickedOutlineOverlay
          picked={pickedTarget}
          width={sceneW}
          height={sceneH}
          cam={pickedOutlineCam}
          tone="selected"
        />
      )}
      {previewTarget && (pickedOutlineCam || hudPose) && spaceStage === 'ground' && (
        <PickedOutlineOverlay
          picked={previewTarget}
          width={sceneW}
          height={sceneH}
          cam={pickedOutlineCam ?? { ...hudPose, eyeElevM: groundElevRef.current + Math.max(0.5, eyeHeightM) }}
          tone="preview"
        />
      )}

      {/* 위성 · 우주(지구본): 별도 WebGL(expo-gl) 없이 기존 WebGPU 캔버스에 직접 렌더링 + 순수 제스처 오버레이 */}
      {spaceStage !== 'ground' && (
        <View
          style={StyleSheet.absoluteFillObject}
          {...({
            onPointerDown: (e: any) => {
              const ev = e?.nativeEvent ?? e;
              if (ev.button !== 0 && ev.button !== 2) return;
              const isOrbit = ev.button === 2 || Boolean(ev.shiftKey);
              earthDragRef.current = {
                active: true,
                pointerId: typeof ev.pointerId === 'number' ? ev.pointerId : -1,
                mode: isOrbit && spaceStageRef.current === 'satellite' ? 'orbit' : 'pan',
                startX: ev.clientX ?? ev.pageX ?? 0,
                startY: ev.clientY ?? ev.pageY ?? 0,
                startLat: earthViewRef.current.camLat,
                startLon: earthViewRef.current.camLon,
                startYaw: earthViewRef.current.satYawDeg,
                startTilt: earthViewRef.current.satTiltDeg,
              };
              try { e?.currentTarget?.setPointerCapture?.(ev.pointerId); } catch {}
            },
            onPointerMove: (e: any) => {
              const dr = earthDragRef.current;
              if (!dr.active) return;
              const ev = e?.nativeEvent ?? e;
              const cx = ev.clientX ?? ev.pageX ?? 0;
              const cy = ev.clientY ?? ev.pageY ?? 0;
              const dx = cx - dr.startX;
              const dy = cy - dr.startY;
              const cam = earthViewRef.current;
              if (dr.mode === 'orbit' && spaceStageRef.current === 'satellite') {
                cam.satYawDeg = ((dr.startYaw + dx * 0.25) % 360 + 360) % 360;
                cam.satTiltDeg = Math.max(0, Math.min(74, dr.startTilt - dy * 0.22));
                useCelestialStore.getState().patchStageTelemetry({ satYawDeg: cam.satYawDeg, satTiltDeg: cam.satTiltDeg });
              } else {
                const isSat = spaceStageRef.current === 'satellite';
                const altKm = isSat ? cam.satAltKm : cam.globeDistKm;
                const degPerPx = isSat
                  ? Math.max(0.002, altKm / 26000)
                  : Math.max(0.025, altKm / 120000);
                const yawRad = isSat ? (cam.satYawDeg * Math.PI) / 180 : 0;
                const cosY = Math.cos(yawRad);
                const sinY = Math.sin(yawRad);
                const moveEast = -dx * cosY + dy * sinY;
                const moveNorth = dy * cosY + dx * sinY;
                const cosLat = Math.max(0.18, Math.cos((dr.startLat * Math.PI) / 180));
                cam.camLat = Math.max(-85, Math.min(85, dr.startLat + moveNorth * degPerPx));
                cam.camLon = ((((dr.startLon + (moveEast * degPerPx) / cosLat) + 180) % 360) + 360) % 360 - 180;
                if (!isSat) {
                  useCelestialStore.getState().patchStageTelemetry({ globeLat: cam.camLat, globeLon: cam.camLon });
                }
              }
              earthDirtyRef.current = true;
              drawEarthNowRef.current();
            },
            onPointerUp: (e: any) => {
              earthDragRef.current.active = false;
              const ev = e?.nativeEvent ?? e;
              try { e?.currentTarget?.releasePointerCapture?.(ev.pointerId); } catch {}
            },
            onPointerCancel: () => {
              earthDragRef.current.active = false;
            },
            onContextMenu: (e: any) => {
              e?.preventDefault?.();
            },
            onWheel: (e: any) => {
              const ev = e?.nativeEvent ?? e;
              const delta = Number(ev.deltaY ?? 0);
              if (!Number.isFinite(delta) || delta === 0) return;
              const cam = earthViewRef.current;
              const factor = Math.pow(1.0018, delta);
              if (spaceStageRef.current === 'satellite') {
                const nextAlt = cam.satAltKm * factor;
                if (nextAlt > 220) {
                  cam.satAltKm = 200;
                  cam.globeDistKm = 1800;
                  enterSpaceStage('globe');
                  return;
                }
                cam.satAltKm = Math.max(20, Math.min(200, nextAlt));
                useCelestialStore.getState().patchStageTelemetry({ satAltKm: cam.satAltKm });
              } else {
                const nextDist = cam.globeDistKm * factor;
                if (nextDist < 1350) {
                  cam.satAltKm = 180;
                  enterSpaceStage('satellite');
                  return;
                }
                cam.globeDistKm = Math.max(1500, Math.min(40000, nextDist));
                useCelestialStore.getState().patchStageTelemetry({ globeDistKm: cam.globeDistKm });
              }
              earthDirtyRef.current = true;
              drawEarthNowRef.current();
            },
            onDoubleClick: (e: any) => {
              const ev = e?.nativeEvent ?? e;
              const rect = e?.currentTarget?.getBoundingClientRect?.();
              const x = (ev.clientX ?? 0) - (rect?.left ?? 0);
              const y = (ev.clientY ?? 0) - (rect?.top ?? 0);
              const w = rect?.width ?? canvasSizeRef.current.w;
              const h = rect?.height ?? canvasSizeRef.current.h;
              const cam = earthViewRef.current;
              const isSat = spaceStageRef.current === 'satellite';
              const basis = computeEarthCamera(cam.camLat, cam.camLon, isSat ? cam.satAltKm : cam.globeDistKm, isSat ? cam.satYawDeg : 0, isSat ? cam.satTiltDeg : 0, isSat ? 52 : 38);
              const picked = pickEarthLatLon(x, y, w, h, basis);
              if (!picked) return;
              setLocation({
                coords: { latitude: picked.lat, longitude: picked.lon, altitude: null, accuracy: null, altitudeAccuracy: null, heading: null, speed: null },
                timestamp: Date.now(),
              } as any);
              enterSpaceStage('ground');
            },
          } as any)}
        />
      )}
      {spaceStage !== 'ground' && (
        <GlassSurface blurred style={[styles.spaceHudPill, { bottom: Math.max(16, bottomInset + 12) }]}>
          <View style={[styles.badgeDot, spaceStage === 'globe' && { backgroundColor: '#F59E0B' }]} />
          <Text style={styles.badgeText}>
            {spaceStage === 'globe'
              ? L3(language, '지구본 · 우주 · WebGPU', 'Globe · Space · WebGPU', '地球儀・宇宙・WebGPU')
              : L3(language, '위성 시점 · WebGPU', 'Satellite · WebGPU', '衛星ビュー・WebGPU')}
          </Text>
          {spaceStage === 'satellite' && (
            <TouchableOpacity style={styles.switchBtn} onPress={() => enterSpaceStage('globe')}>
              <Text style={styles.switchBtnText}>{L3(language, '우주', 'Space', '宇宙')}</Text>
            </TouchableOpacity>
          )}
          {spaceStage === 'globe' && (
            <TouchableOpacity style={styles.switchBtn} onPress={() => enterSpaceStage('satellite')}>
              <Text style={styles.switchBtnText}>{L3(language, '위성', 'Sat', '衛星')}</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity style={styles.switchBtn} onPress={() => enterSpaceStage('ground')}>
            <Text style={styles.switchBtnText}>{L3(language, '착륙', 'Land', '着陸')}</Text>
          </TouchableOpacity>
        </GlassSurface>
      )}

      {showDiagnosticBadge && spaceStage === 'ground' && (
        <View style={[styles.badge, { top: Math.max(12, topInset + 12) }]}>
          <View style={styles.badgeDot} />
          <Text style={styles.badgeText} numberOfLines={1}>
            {badgeStatus}
          </Text>
          <TouchableOpacity
            activeOpacity={0.78}
            onPress={() => setWebRenderBackend('webgl')}
            style={styles.switchBtn}
          >
            <Text style={styles.switchBtnText}>
              {L3(language, 'WebGL2로 전환', 'Switch to WebGL2', 'WebGL2へ切替')}
            </Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    backgroundColor: '#02040A',
    overflow: 'hidden',
  },
  badge: {
    position: 'absolute',
    left: 14,
    zIndex: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    maxWidth: '90%',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 9,
    backgroundColor: 'rgba(15, 23, 42, 0.78)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.38)',
  },
  badgeDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: '#38BDF8',
  },
  badgeText: {
    fontFamily: monoFont,
    fontSize: 11,
    fontWeight: '700',
    color: '#E2E8F0',
    flexShrink: 1,
  },
  switchBtn: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: 'rgba(56, 189, 248, 0.18)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.45)',
  },
  switchBtnText: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#7DD3FC',
  },
  pickRing: {
    position: 'absolute',
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 2,
    borderColor: '#38BDF8',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(15, 23, 42, 0.35)',
    zIndex: 35,
  },
  pickDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#F8FAFC',
  },
  spaceHudPill: {
    position: 'absolute',
    alignSelf: 'center',
    zIndex: 45,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 18,
  },
});
