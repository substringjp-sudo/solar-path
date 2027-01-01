/**
 * skyScene3DSync.tsx — SkyScene3D 의 한 덩어리: props → 참조 동기화 · 탭 고르기 · 착륙 · 제스처.
 *
 * SkyScene3D.tsx 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 효과 · 훅 호출 순서는 원래와 같고, 앞 단계의 이름은 인자 `c` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다. 렌더 고정 시험: tools/audit/golden-sky-screen.js --real3d (GL 그리기 경로는 못 봄 — tsc 와 글자 그대로 옮김이 보증).
 */
import { getPrimarySky, setPrimarySky } from './primarySky';
import React, { useRef, useCallback, useEffect } from 'react';

import * as THREE from 'three';
import { pickTargetAt } from '../../utils/terrain/pickTarget';
import { offsetLatLon, localOffsetM } from '../../utils/terrain/geoMove';
import { VOLUMETRIC_SKY_ENABLED, sceneHeightSampler } from '../../engine';
import { markCameraEvent } from '../../utils/perf/cameraPerfTrace';
import { cancelNativeBake } from '../../../modules/native-bake';
import { buildPlanetPoints } from '../../engine';
import { loadGroundAlbedo } from '../../utils/terrain/groundAlbedoAsset';
import { ensureNightLightsForLocation, loadNightLights, getCachedNightLights } from '../../utils/buildings/nightLightsAsset';
import { setVolumetricStatus } from '../../engine';
import { P_BASE, TELE_MAX, TELE_MIN, type SkyScene3DHandle } from './SkyScene3DTypes';
import { useSkyGlobeOverlays } from './useSkyGlobeOverlays';
import { GROUND_BASE_VFOV_DEG } from '../../utils/photo/lensInfo';
import { useSkyGestures } from './useSkyGestures';
import { useDesktopSkyControls } from './useDesktopSkyControls';

import { type OffscreenSunEdgeIndicatorHandle } from './OffscreenSunEdgeIndicator';
import { type BottomCompassRulerHandle } from './BottomCompassRuler';
import { EYE_ALT_M, P_ASCENT_START, P_FOV_END, P_HANDOFF, lonDeltaForProgress, progressForLonDelta } from '../../utils/navigation/zoomContinuum';
import { nearestStationLatest, type MetarObs } from '../../utils/weather/metar';
import { observationsFor, subscribeObservations } from '../../utils/weather/observationStore';
import { useObservationFeed } from '../../hooks/useObservedPath';
import { PRESET_OPTICS, representativePresetForObserver } from '../../utils/weather/cloudPresets';
import { resolveLayerWinds } from '../../utils/weather/skyColumn';
import type { LayerWinds } from '../../utils/weather/weather';
import { layerTauScale } from '../../utils/weather/cloudProfile';
import { makeAtmosphereParams } from '../../utils/weather/atmosphere';
import { subscribeTuning } from '../../utils/weather/skyTuning';
import { useCelestialStore } from '../../store/useCelestialStore';
import { subscribeScrubTime } from '../../utils/time/liveClock';
import type { C2 } from './skyScene3DHandle';
import { useSatelliteCloud } from './useSatelliteCloud';

export function useSky3D2(c: C2) {
  const { applyEyeHeightRef, noteEyeHeight, registerPrimary, ref, sceneWidthRef, SCENE_WIDTH, requestRender, skySettingsRef, skySettings, sceneDirtyRef, lastAppliedTuningRef, sunAltRef, sunAltitude, sunAzRef, sunAzimuth, predictionRef, prediction, simRef, sim, weatherRef, interpolatedWeather, locationRef, location, prevLocCoordsRef, eyeRef, eyeMovingRef, volSceneOriginRef, volHasSceneRef, volBakeDebounceTimerRef, volPendingRef, clearVolBakeDebounce, volBuildSeqRef, volRef, volKeyRef, volViewRef, lastVolContMinRef, lastVolDateSyncRef, prewarmCancelRef, applyEye, lightMapRef, cityLightKeyRef, nightLightsRef, cachedLightEstRef, cachedCityFieldRef, lastCityLightValRef, lastVolCityLightRef, metarRef, metarsRef, layersRef, layers, timelineRef, timeline, lastCloudSceneMsRef, lastCloudSunAltRef, trackingTargetRef, trackingTarget, onSelectTrackingTargetRef, onSelectTrackingTarget, currentTime, lastSyncedPropTimeMsRef, targetTimeMsRef, lastTargetSyncPerfRef, scrubSettleTimerRef, isSlidingRef, cameraAzimuthProp, cameraElevationProp, fovProp, disableGestures, hideHudOverlay, bottomInset, setCameraAzimuth, setCameraElevation, setCameraFov, pickAtRef, doPickRef, cameraRef, demPatchRef, rendererRef, onPickTargetRef, onContextMenuPickRef, layoutSizeRef, demMaskPatchRef, eyeHeightRef, eyeCoords, mergedBuildingRef, eyeHeightM, reaimPickedTarget, lastViewMoveMsRef, telephotoX, teleRef, zoomProgressRef, fovRef, exposureScale, exposureScaleRef, shutterS, shutterSRef, toyboxMode, toyboxModeRef, cameraAzRef, cameraElevRef, applyZoomProgress, viewSizeRef, homeRef, divingLocationRef, setDivingLocation, startDivingLandingRef, divingAnimFrameRef, settleFrameRef, mapGlobeRef, savedGroundElevRef, isActive, isActiveRef, overlayLive, overlayPrewarm, overlayWarm, zoomProgressState, prewarmMinuteRef, markAdjustingRef, cancelSettleRef, pinchSamplesRef, tapStartMsRef, longPressTimerRef, touchStartLocRef, lastTouchRef, pinchDistRef, pinchTeleRef, onChangeTelephotoRef, onPinchZoomStateRef, onZoomMinLimitRef, onChangeEyeHeightRef, applyZoomProgressRef, setPendingPick, lastSentAzElevRef, pickEnabledRef } = c;
  useEffect(() => {
    if (!registerPrimary) return;
    const h = (ref as React.MutableRefObject<SkyScene3DHandle | null> | null)?.current ?? null;
    setPrimarySky(h);
    return () => { if (getPrimarySky() === h) setPrimarySky(null); };
  }, [registerPrimary, ref]);

  // ── 성능 캐시 ref ──────────────────────────────────────────────────────────
  /** makeAtmosphereParams 결과 캐시 (2분 간격) */
  const cachedAtmosphereRef = useRef<ReturnType<typeof makeAtmosphereParams> | null>(null);
  const cachedAtmosphereMsRef = useRef(0);
  /** buildPlanetPoints 결과 캐시 (30초 간격) */
  const cachedPlanetPointsRef = useRef<ReturnType<typeof buildPlanetPoints> | null>(null);
  const cachedPlanetPointsMsRef = useRef(0);
  /** 달빛·광공해가 깎은 실효 한계등급 캐시 */
  const cachedMoonMagLimitRef = useRef(6.5);
  const cachedMoonMagMsRef = useRef(0);
  const cachedMoonBaseMagRef = useRef(Number.NaN);
  /** updateCelestialPaths 마지막 갱신 시각 (30초 간격) */
  const sunDiscRadiusDegRef = useRef(0.267);
  const lastCelestialPathsMsRef = useRef(0);
  /** setCelestialLabels 마지막 호출 시각 (4fps = 250ms 스로틀) */
  const lastLabelUpdateMsRef = useRef(0);

  /** skyRadiance 연산(24회 루프) 캐시: 태양 각도가 0.04° 이상 변하지 않으면 재사용 */
  const lastSkyMeanSunAltRef = useRef<number>(-999);
  const lastSkyMeanSunAzRef = useRef<number>(-999);
  const lastSkyMeanAtmosRef = useRef<any>(null);
  const cachedSkyMeanRGBRef = useRef<{ r: number; g: number; b: number }>({ r: 0.2, g: 0.3, b: 0.5 });
  /**
   * 지평선 부근 하늘빛 — DEM 지형·해수면의 공기원근(먼 지형이 이 색으로
   * 수렴)과 하늘 되비침(수평선 쪽 물의 바탕색)이 씁니다. `cachedSkyMeanRGB`
   * 는 반구 평균이라 지평선보다 밝습니다(천정 쪽 가중), 그래서 따로 둡니다.
   */
  const cachedHorizonRGBRef = useRef<{ r: number; g: number; b: number }>({ r: 0.05, g: 0.06, b: 0.09 });

  useEffect(() => { sceneWidthRef.current = SCENE_WIDTH; requestRender(3); }, [SCENE_WIDTH, requestRender]);
  useEffect(() => { skySettingsRef.current = skySettings; sceneDirtyRef.current = true; lastAppliedTuningRef.current = null; requestRender(3); }, [skySettings, requestRender]);
  useEffect(() => { sunAltRef.current = sunAltitude; sceneDirtyRef.current = true; requestRender(3); }, [sunAltitude, requestRender]);
  useEffect(() => { sunAzRef.current = sunAzimuth; sceneDirtyRef.current = true; requestRender(3); }, [sunAzimuth, requestRender]);
  useEffect(() => { predictionRef.current = prediction; sceneDirtyRef.current = true; requestRender(3); }, [prediction, requestRender]);
  useEffect(() => { simRef.current = sim; sceneDirtyRef.current = true; requestRender(3); }, [sim, requestRender]);
  useEffect(() => { weatherRef.current = interpolatedWeather; sceneDirtyRef.current = true; requestRender(3); }, [interpolatedWeather, requestRender]);
  useEffect(() => {
    locationRef.current = location;
    // 위치 **좌표**가 새로 정해지면(조이스틱이 멈춰 커밋했거나, 다른 곳을 골랐거나) 눈은 다시 위치를 따릅니다. 커밋이면 눈의 자리와 같아 화면이 안 튑니다.
    // 같은 좌표로 객체만 새로 온 것(위치 갱신의 시각 도장, 웹 하네스의 매 렌더 새 객체)은 움직이는 눈을 되돌리지 않습니다.
    const c = location?.coords, p = prevLocCoordsRef.current;
    const same = !!c && !!p && Math.abs(c.latitude - p.latitude) < 1e-9 && Math.abs(c.longitude - p.longitude) < 1e-9;
    const stepDistM = (c && p)
      ? Math.hypot(localOffsetM(p, c.latitude, c.longitude).eastM, localOffsetM(p, c.latitude, c.longitude).northM)
      : Infinity;
    prevLocCoordsRef.current = c ? { latitude: c.latitude, longitude: c.longitude } : null;
    if (!same) {
      eyeRef.current = null;
      eyeMovingRef.current = false;
      const vOrig = volSceneOriginRef.current;
      const volOriginDistM = (c && vOrig)
        ? Math.hypot(localOffsetM(vOrig, c.latitude, c.longitude).eastM, localOffsetM(vOrig, c.latitude, c.longitude).northM)
        : Infinity;
      const farVolJump = volOriginDistM > 15_000;
      if (volOriginDistM > 30_000) {
        volHasSceneRef.current = false;
      }
      if (farVolJump) {
        cachedAtmosphereMsRef.current = 0;
        prewarmCancelRef.current?.();
        cancelNativeBake(['weather', 'wave']);
        if (volBakeDebounceTimerRef.current || volPendingRef.current) {
          clearVolBakeDebounce();
          ++volBuildSeqRef.current;
          volRef.current?.cancelAsync?.();
          volPendingRef.current = false;
          setVolumetricStatus({ buildingScene: false });
        }
        volKeyRef.current = '';
        lastVolContMinRef.current = null;
        lastVolDateSyncRef.current.targetMs = null;
      }
      // 근거리 이동(≤ 1.5km)은 기존 지형·건물·도시 마스크를 재사용하므로 진행 중인 네이티브 굽기를 끊지 않습니다.
      if (stepDistM > 1500) {
        cancelNativeBake(['canvas', 'buildings', 'dem', 'urban']);
      }
      // 눈 오프셋(setEyeOffset)과 시야만 즉시 갱신해 근거리 이동 시 구름·프리워밍 재계산 없이 부드럽게 이어집니다.
      volViewRef.current = '';
    }
    applyEye();
    lastAppliedTuningRef.current = null;
    sceneDirtyRef.current = true;
    requestRender(4);
  }, [location, requestRender, clearVolBakeDebounce]);
  const nightLightsLocRef = useRef<{ lat: number; lon: number } | null>(null);
  useEffect(() => {
    let alive = true;
    const lat = location?.coords?.latitude ?? 37.5665;
    const lon = location?.coords?.longitude ?? 126.9780;
    const prevNL = nightLightsLocRef.current;
    if (prevNL && lightMapRef.current && nightLightsRef.current) {
      const nlOff = localOffsetM({ latitude: prevNL.lat, longitude: prevNL.lon }, lat, lon);
      if (Math.hypot(nlOff.eastM, nlOff.northM) < 5000) return undefined;
    }
    nightLightsLocRef.current = { lat, lon };
    if (!lightMapRef.current) {
      loadNightLights().then((m) => {
        if (!alive || !m) return;
        lightMapRef.current = m;
        cityLightKeyRef.current = '';
        sceneDirtyRef.current = true;
        requestRender(6);
      });
    }
    loadGroundAlbedo().then((ok) => { if (alive && ok) requestRender(4); });
    ensureNightLightsForLocation(lat, lon).then(() => {
      if (!alive) return;
      nightLightsRef.current = getCachedNightLights();
      cachedLightEstRef.current = null;
      cachedCityFieldRef.current = null;
      cachedMoonBaseMagRef.current = Number.NaN;
      lastCityLightValRef.current = -1;
      lastVolCityLightRef.current = -1;
      if (volRef.current && nightLightsRef.current) volRef.current.setCityMap(nightLightsRef.current);
      sceneDirtyRef.current = true;
      requestRender(6);
    });
    return () => { alive = false; };
  }, [location?.coords?.latitude, location?.coords?.longitude, requestRender]);
  // §160 METAR — 받는 일 · 들고 있는 일은 앱 공용(`observationStore`). 여기서는 구름 엔진에 넘길 참조만 맞춥니다.
  const metarLat = location?.coords?.latitude, metarLon = location?.coords?.longitude; useSatelliteCloud(metarLat, metarLon, VOLUMETRIC_SKY_ENABLED && !!skySettings.volumetricSatCloud, requestRender);   // 위성 적외 구름(실험, 기본 끔)
  useObservationFeed(metarLat, metarLon, VOLUMETRIC_SKY_ENABLED);
  useEffect(() => {
    if (metarLat == null || metarLon == null) return;
    const sync = () => {
      const reports = observationsFor(metarLat, metarLon) as MetarObs[];
      if (metarsRef.current === reports) return;
      // 씬이 이미/곧 그려진 상태에서 무작정 키를 비우면 권운 등 전 층이 2번 계산됨 — effectiveVolSceneKey 가 실제 운량/강수 변화 여부로 재빌드를 결정
      metarsRef.current = reports;
      metarRef.current = nearestStationLatest(reports);
      requestRender(3);
    };
    sync();
    return subscribeObservations(sync);
  }, [metarLat, metarLon, requestRender]);
  useEffect(() => { layersRef.current = layers; sceneDirtyRef.current = true; lastAppliedTuningRef.current = null; requestRender(3); }, [layers, requestRender]);
  useEffect(() => { timelineRef.current = timeline; sceneDirtyRef.current = true; requestRender(3); }, [timeline, requestRender]);

  // 운형 문턱·덱 밀폐·빌보드 수는 uniform이 아니라 배치 로직에 들어갑니다.
  // 바뀌면 다음 프레임에 다시 배치하도록 재빌드 조건을 깨워 둡니다.
  useEffect(() => subscribeTuning(() => {
    lastCloudSceneMsRef.current = -1e15;
    lastCloudSunAltRef.current = -999;
    sceneDirtyRef.current = true;
    lastAppliedTuningRef.current = null;
    requestRender(4);
  }), [requestRender]);
  useEffect(() => { trackingTargetRef.current = trackingTarget; if (trackingTarget) requestRender(15); }, [trackingTarget, requestRender]);
  useEffect(() => { onSelectTrackingTargetRef.current = onSelectTrackingTarget; }, [onSelectTrackingTarget]);
  useEffect(() => {
    const nextMs = currentTime.getTime();
    // emitScrubTime 으로 이미 같은 시각이 반영된 뒤 React 상태만 뒤따라 커밋될 때는 드리프트 기준을 되감지 않습니다.
    if (lastSyncedPropTimeMsRef.current !== null && nextMs === targetTimeMsRef.current) {
      lastSyncedPropTimeMsRef.current = nextMs;
      return;
    }
    lastSyncedPropTimeMsRef.current = nextMs;
    targetTimeMsRef.current = nextMs;
    lastTargetSyncPerfRef.current = performance.now();
    sceneDirtyRef.current = true;
    requestRender(4);
  }, [currentTime, requestRender]);

  useEffect(() => subscribeScrubTime((ms) => {
    targetTimeMsRef.current = ms;
    lastTargetSyncPerfRef.current = performance.now();
    sceneDirtyRef.current = true;
    requestRender(2);
    if (scrubSettleTimerRef.current) clearTimeout(scrubSettleTimerRef.current);
    scrubSettleTimerRef.current = setTimeout(() => {
      scrubSettleTimerRef.current = null;
      if (isSlidingRef.current) requestRender(2);
    }, 180);
  }), [requestRender]);

  const cameraAzimuthPropRef = useRef(cameraAzimuthProp);
  const cameraElevationPropRef = useRef(cameraElevationProp);
  const fovPropRef = useRef(fovProp);
  const disableGesturesRef = useRef(disableGestures);
  disableGesturesRef.current = disableGestures;
  const hideHudOverlayRef = useRef(hideHudOverlay);
  hideHudOverlayRef.current = hideHudOverlay;
  const bottomInsetRef = useRef(bottomInset);
  if (bottomInsetRef.current !== bottomInset) {
    bottomInsetRef.current = bottomInset;
    requestRender(2);
  }
  const sunEdgeRef = useRef<OffscreenSunEdgeIndicatorHandle | null>(null);
  const compassRulerRef = useRef<BottomCompassRulerHandle | null>(null);

  useEffect(() => {
    cameraAzimuthPropRef.current = cameraAzimuthProp;
    if (cameraAzimuthProp !== undefined) {
      setCameraAzimuth(cameraAzimuthProp);
      requestRender(3);
    }
  }, [cameraAzimuthProp, requestRender]);
  useEffect(() => {
    cameraElevationPropRef.current = cameraElevationProp;
    if (cameraElevationProp !== undefined) {
      setCameraElevation(cameraElevationProp);
      requestRender(3);
    }
  }, [cameraElevationProp, requestRender]);
  useEffect(() => {
    fovPropRef.current = fovProp;
    if (fovProp !== undefined) {
      setCameraFov(fovProp);
      requestRender(3);
    }
  }, [fovProp, requestRender]);
  // 샌드박스 고르기: 화면 점 → 시선(카메라 unproject, 롤·뷰 오프셋 포함) → 눈에 처음 닿는 땅이나 건물 → 먼 것은 봉우리·꼭대기로 붙임 → 보이는지 확인.
  pickAtRef.current = (x: number, y: number) => {
    const cam = cameraRef.current, patch = demPatchRef.current, renderer = rendererRef.current;
    const { w: vw, h: vh } = layoutSizeRef.current;
    if (!cam || !patch || !renderer || !vw || !vh) return null;
    // 가까운 촘촘한 패치(수 km)를 먼저, 그 밖은 지형 셰이더가 멀리 쓰는 광역 패치로 — 먼 산(수십 km)도 고를 수 있게.
    const sample = sceneHeightSampler(renderer, patch, demMaskPatchRef.current);
    if (!sample) return null;
    cam.updateMatrixWorld();
    const v = new THREE.Vector3((x / vw) * 2 - 1, 1 - (y / vh) * 2, 0.5).unproject(cam).sub(cam.position);
    const len = v.length();
    if (len < 1e-9) return null;
    const azDeg = ((Math.atan2(v.x, -v.z) * 180) / Math.PI + 360) % 360;
    const elDeg = (Math.asin(Math.max(-1, Math.min(1, v.y / len))) * 180) / Math.PI;
    const ground = sample(0, 0) ?? simRef.current?.terrain?.observerElevation ?? 0;
    if (Number.isFinite(ground)) c.eyeGroundElevRef.current = ground;
    const eye = ground + (eyeHeightRef.current ?? 1.6);
    // 처음 닿는 지형이나 건물(utils/pickTarget.ts). 건물 층이 꺼져 있으면 건물은 고르지 않습니다. 먼 대상은 손끝 12 px 여유.
    const here = eyeCoords();
    const bldOrigin = c.bldCenterRef?.current;
    const bldOff = here && bldOrigin ? localOffsetM({ latitude: bldOrigin.lat, longitude: bldOrigin.lng }, here.latitude, here.longitude) : null;
    return pickTargetAt({
      sample,
      eyeM: eye,
      azDeg,
      elDeg,
      buildings: layersRef.current?.buildings ? mergedBuildingRef.current?.pick ?? null : null,
      buildingEyeOffset: bldOff ? { eastM: bldOff.eastM, southM: -bldOff.northM } : undefined,
      tolDeg: (12 * cam.fov) / vh,
      toLatLon: here ? (e, s) => offsetLatLon(here.latitude, here.longitude, e, -s) : undefined,
    });
  };
  doPickRef.current = (x: number, y: number) => {
    const cb = onPickTargetRef.current;
    if (!cb) return;
    cb(pickAtRef.current(x, y));
  };
  // 눈 높이 — 바뀌면 다시 그립니다(렌더 루프가 읽음). 고도 상승에 따른 하층 에어로졸/대기 감쇠 변화도 다시 반영합니다.
  // 끄는 동안에는 핸들(`setEyeHeight`)이 같은 함수를 바로 불러 화면 전체를 다시 그리지 않습니다.
  applyEyeHeightRef.current = (next) => {
    const h = next !== undefined && Number.isFinite(next) ? Math.max(0.5, Math.min(2000, next)) : undefined;
    if (eyeHeightRef.current === h) return;
    markCameraEvent('eyeHeight');
    eyeHeightRef.current = h;
    cachedAtmosphereMsRef.current = 0;
    sceneDirtyRef.current = true;
    reaimPickedTarget();
    lastViewMoveMsRef.current = Date.now();
    noteEyeHeight(h);
    requestRender(6);
  };
  useEffect(() => { applyEyeHeightRef.current(eyeHeightM); }, [eyeHeightM, requestRender]);
  // 망원/초광각 배율 — 지상에서만. 바뀌면 지상 시야각을 다시 셉니다(손가락 줌의 기본 시야각 ÷ 배율).
  useEffect(() => {
    const t = Math.max(TELE_MIN, Math.min(TELE_MAX, Number.isFinite(telephotoX) ? telephotoX : 1));
    if (Math.abs(teleRef.current - t) < 1e-6) return;
    markCameraEvent('tele');
    teleRef.current = t;
    const p = zoomProgressRef.current;
    if (p <= P_FOV_END) {
      fovRef.current = Math.min(130, Math.max(1, (30 + p * 90) / t));
      if (cameraRef.current) {
        cameraRef.current.fov = fovRef.current;
        cameraRef.current.updateProjectionMatrix();
      }
      setCameraFov(fovRef.current);
      lastViewMoveMsRef.current = Date.now();
      requestRender(6);
    }
  }, [telephotoX, requestRender]);

  // 샌드박스 노출 배율 · 셔터 시간 변경 시 즉시 렌더 요청
  useEffect(() => {
    const clamped = Math.max(0.015, Math.min(64, Number.isFinite(exposureScale) ? exposureScale : 1));
    if (Math.abs(exposureScaleRef.current - clamped) > 1e-5) {
      exposureScaleRef.current = clamped;
      requestRender(6);
    }
  }, [exposureScale, requestRender]);

  useEffect(() => {
    const nextShutter = shutterS != null && Number.isFinite(shutterS) ? shutterS : null;
    if (shutterSRef.current !== nextShutter) {
      shutterSRef.current = nextShutter;
      requestRender(6);
    }
  }, [shutterS, requestRender]);

  useEffect(() => {
    const nextToybox = toyboxMode ?? null;
    if (toyboxModeRef.current !== nextToybox) {
      toyboxModeRef.current = nextToybox;
      requestRender(6);
    }
  }, [toyboxMode, requestRender]);

  const teleportTarget = useCelestialStore((s) => s.teleportTarget);
  const language = useCelestialStore((s) => s.language);
  useEffect(() => {
    if (!teleportTarget) return;
    if (teleportTarget.cameraAz !== undefined) {
      cameraAzRef.current = (teleportTarget.cameraAz % 360 + 360) % 360;
      setCameraAzimuth(cameraAzRef.current);
    }
    if (teleportTarget.cameraElev !== undefined) {
      cameraElevRef.current = Math.max(-45, Math.min(85, teleportTarget.cameraElev));
      setCameraElevation(cameraElevRef.current);
    }
    if (teleportTarget.fov !== undefined) {
      fovRef.current = Math.max(20, Math.min(120, teleportTarget.fov));
      if (cameraRef.current) {
        cameraRef.current.fov = fovRef.current;
        cameraRef.current.updateProjectionMatrix();
      }
      setCameraFov(fovRef.current);
    }
    trackingTargetRef.current = null;
    if (onSelectTrackingTargetRef.current) {
      onSelectTrackingTargetRef.current(null);
    }
    requestRender(10);
  }, [teleportTarget?.nonce, requestRender]);

  /**
   * 롱프레스 위치 이동 & 다이빙 착륙 애니메이션 (우주/상공 -> 지상 1.6m 하늘).
   *
   * 관측점(home)을 먼저 목표로 바꿔 두면, 진행도가 줄어드는 동안 `applyZoomProgress` 가
   * 지도·구 한가운데를 목표로 데려와 **넘기는 점에서 정확히 목표 바로 위**가 됩니다.
   * 매 프레임 React 상태를 바꾸지 않습니다(예전 끊김의 큰 몫).
   */
  const startDivingLanding = useCallback((targetLat: number, targetLon: number) => {
    // 진행도 ↔ 축척이 관측점 위도에 묶여 있으므로, 관측점을 바꾸기 전에 지금 축척을
    // 새 위도의 진행도로 옮겨 둡니다(안 하면 서울 → 오슬로 착륙 첫 프레임에 지도가 튐).
    const aspect0 = viewSizeRef.current.w / viewSizeRef.current.h;
    const p0 = zoomProgressRef.current;
    if (p0 > P_HANDOFF) {
      const d0 = lonDeltaForProgress(p0, homeRef.current.latitude, aspect0);
      zoomProgressRef.current = progressForLonDelta(d0, targetLat, aspect0);
    }
    // 1. 위치가 실제로 달라졌을 때만 전역 위치 갱신 (같은 자리 착륙 시 불필요한 재로딩/프레임 끊김 방지)
    const prevLat = locationRef.current?.coords?.latitude;
    const prevLon = locationRef.current?.coords?.longitude;
    const moved = prevLat === undefined || prevLon === undefined
      || Math.abs(prevLat - targetLat) > 1e-5
      || Math.abs(prevLon - targetLon) > 1e-5;
    homeRef.current = { latitude: targetLat, longitude: targetLon };
    setDivingLocation({ latitude: targetLat, longitude: targetLon });
    if (moved) {
      useCelestialStore.getState().setLocation({
        coords: {
          latitude: targetLat,
          longitude: targetLon,
          altitude: 0,
          accuracy: 0,
          altitudeAccuracy: 0,
          heading: 0,
          speed: 0,
        },
        timestamp: Date.now(),
      });
    }

    // 2. 부드러운 다이빙 착륙 애니메이션 — 지상 시선은 처음부터 저장해 둔 값으로
    //    (내려오며 서서히 들림. 예전에는 끝 프레임에 한 번에 튀었습니다).
    if (divingAnimFrameRef.current) cancelAnimationFrame(divingAnimFrameRef.current);
    if (settleFrameRef.current !== null) { cancelAnimationFrame(settleFrameRef.current); settleFrameRef.current = null; }
    mapGlobeRef.current?.stopMotion?.();
    cameraElevRef.current = savedGroundElevRef.current;
    // 눈높이 · 줌도 지상 기본값으로 — 예전에는 떠나기 전 눈높이(예: 300 m)가 남아, 1.6 m 까지 내려온 뒤 그 높이로 튀었습니다.
    onChangeEyeHeightRef.current?.(EYE_ALT_M);
    teleRef.current = 1;
    onChangeTelephotoRef.current?.(1);
    fovRef.current = GROUND_BASE_VFOV_DEG;
    const startProgress = Math.max(P_ASCENT_START, zoomProgressRef.current);
    const targetProgress = P_ASCENT_START; // 여기서 자세가 이미 지상 자세와 같아, 끝나면 지상 기본 진행도로 바로 바꿉니다.
    const startTime = performance.now();
    // 멀리서 내려올수록 더 여유 있게(지구본 3.0 → ~3.0 s, 우주 2.35 → ~2.6 s, 위성 1.5 → ~2.1 s).
    const duration = Math.round(1300 + 650 * Math.max(0, startProgress - P_BASE));

    const animateDive = () => {
      const nowTime = performance.now();
      const t = Math.max(0, Math.min(1.0, (nowTime - startTime) / duration));
      // 부드러운 Ease-In-Out 3차 곡선 — 출발·착륙 모두 덜컹이지 않게
      const ease = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      applyZoomProgress(startProgress + (targetProgress - startProgress) * ease, { resetToHome: true });
      if (t < 1.0) {
        divingAnimFrameRef.current = requestAnimationFrame(animateDive);
      } else {
        divingAnimFrameRef.current = null;
        applyZoomProgress(P_BASE, { force: true, resetToHome: true });
        setDivingLocation(null);
        setCameraFov(fovRef.current);
        setCameraElevation(cameraElevRef.current);
        requestRender(5);
      }
    };

    divingAnimFrameRef.current = requestAnimationFrame(animateDive);
  }, [requestRender, applyZoomProgress]);
  startDivingLandingRef.current = startDivingLanding;

  /**
   * 평면 지도·지구본용 해·달 — 직하점, 일출·일몰선, 달 위상.
   *
   * ⚠ 예전에는 상승을 시작한 순간의 시각으로 한 번만 세어, 지도·구에 있는 동안 시간 슬라이더를 밀어도
   *   해 자리·밤 그늘이 그대로였고(달은 아예 없었습니다) 다음 상승 때야 바뀌었습니다. 지금은 **고른 시각**
   *   (`currentTime`)을 분 단위로 따라갑니다 — 슬라이더를 미는 동안 1 분보다 잘게 다시 세지 않습니다.
   */
  const {
    overlayMinute,
    globeCelestialData,
    allTerminators,
    nightPolygonCoords,
    cloudRing, cloudRingCenter, topView,
  } = useSkyGlobeOverlays({
    isActive,
    overlayLive,
    overlayPrewarm,
    overlayWarm,
    zoomProgressState,
    currentTime,
    location,
    prewarmMinuteRef,
  });

  const observerWeather = useCallback(() => {
    const w = weatherRef.current;
    return w && w.length > 0 ? w[0] : undefined;
  }, []);

  /**
   * 층별 바람. 관측점 기압면 실측(850/600/250 hPa)이 있으면 그것, 없으면
   * 대용값입니다 — 판단은 `resolveLayerWinds` 한 곳에서만 합니다.
   *
   * ⚠ 렌더 루프가 **매 프레임** 부릅니다. `resolveLayerWinds` 는 층마다
   * 객체를 새로 만드니 그대로 두면 60fps × 4개가 쓰레기로 쌓입니다.
   * 관측점 기상 객체가 바뀔 때만 다시 풀고 나머지는 캐시를 돌려줍니다.
   */
  const windCacheRef = useRef<{ src: unknown; winds: LayerWinds } | null>(null);
  const layerWindsNow = useCallback(() => {
    const obs = observerWeather();
    const c = windCacheRef.current;
    if (c && c.src === obs) return c.winds;
    const winds = resolveLayerWinds(obs).winds;
    windCacheRef.current = { src: obs, winds };
    return winds;
  }, [observerWeather]);

  /**
   * 덱이 쓸 층 대표 운형의 광학 — 조각 기하와 광학두께가 **같은 운형**에서
   * 나와야 합니다. 갈라지면 "권운처럼 얇은데 층적운처럼 큰 조각"이 나옵니다.
   */
  const opticsForLayer = useCallback((layer: 'low' | 'mid' | 'high', obs: any) => {
    const name = representativePresetForObserver(layer, obs);
    const o = PRESET_OPTICS[name] ?? PRESET_OPTICS.Cumulus;
    // 얇은 중층은 얇게(`cloudProfile.layerTauScale`) — 그림자도 화면의 구름과 같은 두께로.
    const k = layerTauScale(layer, obs);
    return k === 1 ? o : { ...o, tau: o.tau * k };
  }, []);

  // 나침반 UI용 화각 업데이트: 드래그 중 React 리렌더 방지
  const lastAzUpdateMsRef = useRef(0);
  const dragInertiaActiveRef = useRef(false);

  const skyContainerRef = useRef<any>(null);
  const gestureCtx = {
    isActive, dragInertiaActiveRef, isActiveRef, disableGesturesRef, cameraAzimuthPropRef, markAdjustingRef, requestRender,
    cancelSettleRef, settleFrameRef, pinchSamplesRef, tapStartMsRef, trackingTargetRef, onSelectTrackingTargetRef,
    longPressTimerRef, touchStartLocRef, lastTouchRef, pinchDistRef, pinchTeleRef,
    teleRef, zoomProgressRef, eyeHeightRef, fovRef, onChangeTelephotoRef, onPinchZoomStateRef, onZoomMinLimitRef, applyZoomProgressRef,
    divingAnimFrameRef, setDivingLocation, setPendingPick, lastAzUpdateMsRef, lastSentAzElevRef, viewSizeRef,
    cameraAzRef, cameraElevRef, savedGroundElevRef, pickEnabledRef, pickAtRef, doPickRef, onContextMenuPickRef, setCameraFov, setCameraAzimuth, setCameraElevation,
  };
  const panResponder = useSkyGestures(gestureCtx);
  useDesktopSkyControls(gestureCtx, skyContainerRef);

  // GLView 컨텍스트 초기화
  return { cachedAtmosphereRef, cachedAtmosphereMsRef, cachedPlanetPointsRef, cachedPlanetPointsMsRef, cachedMoonMagLimitRef, cachedMoonMagMsRef, cachedMoonBaseMagRef, sunDiscRadiusDegRef, lastCelestialPathsMsRef, lastLabelUpdateMsRef, lastSkyMeanSunAltRef, lastSkyMeanSunAzRef, lastSkyMeanAtmosRef, cachedSkyMeanRGBRef, cachedHorizonRGBRef, metarLat, cameraAzimuthPropRef, cameraElevationPropRef, fovPropRef, disableGesturesRef, hideHudOverlayRef, bottomInsetRef, sunEdgeRef, compassRulerRef, teleportTarget, language, startDivingLanding, overlayMinute, globeCelestialData, allTerminators, nightPolygonCoords, cloudRing, cloudRingCenter, topView, observerWeather, windCacheRef, layerWindsNow, opticsForLayer, lastAzUpdateMsRef, dragInertiaActiveRef, panResponder, skyContainerRef };
}
export type C3 = C2 & ReturnType<typeof useSky3D2>;
