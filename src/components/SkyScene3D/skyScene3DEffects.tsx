/**
 * skyScene3DEffects.tsx — SkyScene3D 의 한 덩어리: 눈 · DEM · 건물 효과와 지도 · 지구본 겹침 계산.
 *
 * SkyScene3D.tsx 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 효과 · 훅 호출 순서는 원래와 같고, 앞 단계의 이름은 인자 `c` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다. 렌더 고정 시험: tools/audit/golden-sky-screen.js --real3d (GL 그리기 경로는 못 봄 — tsc 와 글자 그대로 옮김이 보증).
 */
import { useRef, useCallback, useEffect, useState, useMemo } from 'react';
import { Platform } from 'react-native';
import { loadTextureAsync } from 'expo-three';
import * as THREE from 'three';
import { localOffsetM } from '../../utils/terrain/geoMove';
import { blockCovers, denseRadiusM, moveObserver } from '../../utils/terrain/demGeometry';
import { flattenDemForBuildingsAsync, mergeBuildingsAsync } from '../../engine';
import { seaHorizonDipDeg, disposeTerrainRing, disposeCompassGroup } from '../../engine';
import { perfStart, perfEnd, watchJsStall } from '../../utils/perf/perfTrace';
import { perfBegin, perfEnd as appPerfEnd, perfMark } from '../../utils/perf/appPerf';
import { loadDemPatch, clearDemCache } from '../../utils/terrain/demTiles';
import { getDemTileUri } from '../../utils/terrain/demTileCache';
import { createTerrainClipmapManager, createDemService, publishBuildingPatch, type TerrainClipmapManager } from '../../engine';
import { loadFarDemTile } from '../../utils/terrain/farDemTiles';
import { skiaTileDecoder } from '../../utils/photo/arVisionNative';
import { FIELD_FAR_M } from '../../engine';
import { demRingOn } from '../../utils/terrain/demRing';
import { fetchNearbyBuildings, BUILDING_RADIUS_M, readyBuildings } from '../../utils/buildings/buildingTiles';
import { fetchUrbanMask, mvtBridgeLoader } from '../../utils/buildings/mvtTiles';
import { apronInputFromUrbanMask, type BuildingApronInput } from '../../utils/buildings/buildingAprons';
import { RoadMeshLoader } from '../../utils/buildings/roadMesh';
import { URBAN_RELOAD_M } from '../../utils/buildings/roadSurfaceMesh';
import { buildNearGround } from '../../utils/buildings/nearGround';
import { nearDetailOn, natureOn } from '../../engine/scene/terrainLook';
import { loadNatureAtlas } from '../../utils/terrain/landcoverTiles';
import { terrainCoverOf } from '../../utils/buildings/terrainCover';
import { SEA_MASK_RADIUS_M } from '../../engine';
import { globeRadiusForDelta, deltaForGlobeRadius } from '../../utils/terrain/mapProjection';
import { P_MAP_MOUNT, P_HANDOFF, P_BRIDGE_STRAIGHTEN_START, P_GLOBE_FADE_START, P_GLOBE_FADE_END, P_MAX, lonDeltaForProgress, progressForContinuumLonDelta } from '../../utils/navigation/zoomContinuum';
import { syncStageToStore } from './stageDialActions';
import { buildSunOverlay } from '../../utils/astronomy/solarGeometry';
import { useSatelliteBridgePrefetch } from './SatelliteBridge';
import { sameBucket } from '../../utils/weather/weatherCacheKey';
import { clearBuildingsForLocationJump, clearFarLightsIfStale, markFarLightsForceRefresh } from './skySurfaceUniforms';
import { setVolumetricStatus } from '../../engine/volumetric/volumetricStatus';
import { useCelestialStore } from '../../store/useCelestialStore';
import { isStartupPrewarmBoost } from '../../utils/time/sliderSettle';
import type { C4 } from './skyScene3DContext';

export function useSky3D4(c: C4) {
  const { sceneRef, sim, location, groundYRef, lastSkyMeanSunAltRef, requestRender, skySettings, loadDemForRef, demWantKeyRef, skySettingsRef, demLoadedKeyRef, demPatchRef, demMaskPatchRef, demLoadingKeyRef, applyEye, rendererRef, bldCoverRef, terrainFieldRef, farHorizonFieldRef, farHorizonKeyRef, farHorizonAbortRef, buildingFieldRef, seaPlaneRef, demSerialRef, volSettleRef, nearBuildingDataRef, prefetchTallLandmarks, bldCenterRef, demRetryCountRef, demRecenterAfterRef, demRetryTimerRef, setDemRetryTick, demRetryTick, buildingLoadedKeyRef, urbanLoadedKeyRef, urbanCenterRef, urbanSerialRef, sceneDirtyRef, buildingSyncTick, layers, buildingRetryTimerRef, buildingRetryCountRef, buildingProgressRef, farLocKeyRef, farTilesRef, farLightLocKeyRef, farLightAbortRef, farLightTilesRef, farLightCachedDataRef, farLightLoadingRef, mergedBuildingRef, setBuildingRetryTick, buildingRetryTick, animFrameRef, cloudRebuildTimerRef, scrubSettleTimerRef, volBakeDebounceTimerRef, volBakeDebounceKeyRef, volRef, volHasSceneRef, volPendingRef, terrainRef, farAbortRef, tallPrefetchAbortRef, tallPrefetchKeyRef, compassGroupRef, sunRef, moonRef, starFieldRef, milkyWayRef, celestialPathsRef, composerRef, prewarmCancelRef, cloudShadowTexRef, cloudShadowKeyRef, longPressTimerRef, glRef } = c;
  /** 도로 메시: 자리와 다듬은 노면 높이가 바뀔 때마다 부름(`roadMesh.ts`) */
  const roadsRef = useRef<RoadMeshLoader | null>(null);
  const urbanApronsRef = useRef<BuildingApronInput | null>(null);
  const syncRoads = useCallback((lat: number, lng: number) => {
    roadsRef.current ??= new RoadMeshLoader(mvtBridgeLoader, (road) => {
      terrainFieldRef.current?.setRoads(road);
      urbanSerialRef.current += 1;   // 저장해 둔 땅 그림(terrainPassKey)을 버리게
      sceneDirtyRef.current = true;
      requestRender(6);
    });
    const patch = demPatchRef.current, cover = bldCoverRef.current;
    const solved = patch && cover && patch.flattenedBy === cover.cover && cover.lat === lat && cover.lng === lng;
    roadsRef.current.update(lat, lng, solved ? patch.solidRoads : null, urbanApronsRef.current);
  }, [terrainFieldRef, demPatchRef, bldCoverRef, urbanSerialRef, sceneDirtyRef, requestRender]);
  const obsElevM = sim?.terrain?.observerElevation ?? 0;
  useEffect(() => {
    const dip = seaHorizonDipDeg(obsElevM);
    groundYRef.current = -480 * Math.tan((dip * Math.PI) / 180);
    lastSkyMeanSunAltRef.current = -999;
    requestRender(4);
  }, [obsElevM, requestRender]);

  /**
   * **DEM 높이장 패치 요청** (docs/COASTLINE_PLAN.md 1단계).
   *
   * ⚠ `sim.terrain`(Open-Meteo 31방위 프로필)과는 **독립**입니다. 새 지형은
   * 발밑 고도까지 DEM 자신이 정하므로(`TerrainField`·`SeaPlane` 의
   * `groundAtEye`), 여기서는 위경도만 있으면 됩니다 — `observerElevation`
   * 을 넘길 필요가 없습니다.
   *
   * 자리가 바뀌면(위경도가 눈에 띄게 달라지면) 다시 받습니다. 소수점
   * 3자리(≈110m)면 같은 타일 블록 안에 머물 확률이 높아 재요청을
   * 걸러내되, 도보로 이동하는 정도는 못 잡습니다 — `loadDemPatch` 자체가
   * 같은 블록이면 캐시를 쓰므로 크게 문제되지 않습니다.
   */
  /** 눈의 현재 경위도: 조이스틱이 정한 것이 있으면 그것, 없으면 `location`. */
  const isLowSpecMode = (skySettings.pixelArtRows ?? 0) > 0;
  // DEM 패치는 지형 · 건물 · 해수면에 한 서비스가 한 번에 나눠 줍니다(engine/terrain/demService.ts).
  const demService = useMemo(() => createDemService({
    terrain: () => terrainFieldRef.current,
    building: () => buildingFieldRef.current,
    sea: () => seaPlaneRef.current,
  }), [terrainFieldRef, buildingFieldRef, seaPlaneRef]);
  const demAbortRef = useRef<AbortController | null>(null);
  loadDemForRef.current = async (lat, lng, key, isCancelled) => {
    demWantKeyRef.current = key;
    const wantMask = (skySettingsRef.current.pixelArtRows ?? 0) === 0;
    const needUpgradeMask = wantMask && demLoadedKeyRef.current === key && demPatchRef.current && !demMaskPatchRef.current;
    if ((demLoadedKeyRef.current === key && !needUpgradeMask) || demLoadingKeyRef.current === key) return;
    // 받아 둔 블록이 이 자리 둘레를 이미 덮으면(가운데 타일 안) 다시 받지 않고 눈 좌표만 맞춥니다 —
    // 단, 저화질에서 고화질로 전환해 60km 물 마스크(demMaskPatchRef)가 비어 있다면 마스크만 추가로 받습니다.
    const cur = demPatchRef.current;
    if (cur && cur.coverage >= 1 && blockCovers(cur, lat, lng, denseRadiusM(cur), 0) && (!wantMask || demMaskPatchRef.current)) {
      if (terrainFieldRef.current) terrainFieldRef.current.mesh.visible = true;
      if (seaPlaneRef.current) seaPlaneRef.current.mesh.visible = true;
      demLoadedKeyRef.current = key;
      demLoadingKeyRef.current = null;
      setVolumetricStatus({ terrainReady: true });
      applyEye();
      return;
    }
    // 다른 지역으로 크게 이동해 기존 패치가 새 위치를 전혀 덮지 않으면, 새 타일이 올 때까지
    // 옛 지역 DEM·광역 마스크·원거리 능선이 범위 밖 좌표로 뒤틀려 그려지지 않도록 즉시 비웁니다.
    const curCoversNew = Boolean(cur && blockCovers(cur, lat, lng, 0, 0));
    const maskCoversNew = Boolean(demMaskPatchRef.current && blockCovers(demMaskPatchRef.current, lat, lng, 0, 0));
    if (!maskCoversNew && demMaskPatchRef.current) {
      demMaskPatchRef.current = null;
    }
    if (!curCoversNew && cur) {
      demPatchRef.current = null;
      demService.publish(null, null);
      farHorizonFieldRef.current?.setProfile(null);
      sceneDirtyRef.current = true;
      requestRender(2);
    }

    demLoadingKeyRef.current = key;
    const renderer = rendererRef.current;
    if (!renderer) { demLoadingKeyRef.current = null; return; }
    demAbortRef.current?.abort();
    const demCtl = new AbortController();
    demAbortRef.current = demCtl;
    // 기존 DEM 패치가 새 위치를 이미 덮는 근거리 이동(블록 중심 재정렬)이면 화면을 가리는 demBaking 오버레이를 띄우지 않고 백그라운드로 교체합니다.
    const silentDemRefresh = curCoversNew;
    if (!silentDemRefresh) setVolumetricStatus({ demBaking: true });
    try {
      const tDemTotal = perfStart('Location', `loadDemForRef(${key})`);
      watchJsStall('LocationChange', 8000);
      const load = (radiusM: number) => loadDemPatch(lat, lng, radiusM, {
        renderer,
        loadTexture: (url: string) => loadTextureAsync({ asset: url }),
        signal: demCtl.signal,
        ring: radiusM === FIELD_FAR_M && demRingOn(),
      });
      const tNear = perfStart('Location', 'demNear');
      const nearPromise = (needUpgradeMask && cur) ? Promise.resolve(cur) : load(FIELD_FAR_M);
      // 물 마스크(60km 광역 3×3 타일)는 근거리 DEM과 병렬로 요청해 대기 시간을 절반으로 줄이고,
      // 근거리 DEM이 먼저 도착하면 즉시 지형을 표시한 뒤 광역 패치를 이어 붙입니다.
      const tMask = wantMask ? perfStart('Location', 'demSeaMask60km') : null;
      const maskPromise = wantMask
        ? load(SEA_MASK_RADIUS_M).catch(() => null)
        : Promise.resolve(demMaskPatchRef.current);

      const patch = await nearPromise;
      perfEnd(tNear);
      if (demCtl.signal.aborted || demWantKeyRef.current !== key || rendererRef.current !== renderer) return;
      if (!patch) throw new Error('DEM 타일을 한 장도 못 받았습니다');

      // 근거리 DEM이 도착하는 즉시 지형·건물·해수면에 먼저 반영합니다(광역 60km/평탄화 대기 중 공백 방지).
      // 단, 기존 광역 마스크가 새 위치를 덮지 않으면(다른 지역 이동) null 을 넘겨 범위 밖 수직 뒤틀림을 막습니다.
      demPatchRef.current = patch;
      const validPrevMask =
        demMaskPatchRef.current && blockCovers(demMaskPatchRef.current, lat, lng, 0, 0)
          ? demMaskPatchRef.current
          : null;
      demService.publish(patch, validPrevMask);
      if (terrainFieldRef.current) terrainFieldRef.current.mesh.visible = true;
      if (seaPlaneRef.current) seaPlaneRef.current.mesh.visible = true;
      demSerialRef.current += 1;
      volSettleRef.current = Math.max(volSettleRef.current, 18);
      // 근거리 지형이 화면에 올라간 즉시 HeavyWorkOverlay(92% 대기)를 해제하고,
      // 광역 60km 바다 마스크와 건물 평탄화는 백그라운드에서 이어 붙입니다.
      setVolumetricStatus({ demBaking: false, terrainReady: true });
      applyEye();
      sceneDirtyRef.current = true;
      requestRender(8);

      const maskPatch = await maskPromise;
      if (tMask) perfEnd(tMask);
      perfEnd(tDemTotal);
      if (demCtl.signal.aborted || demWantKeyRef.current !== key || rendererRef.current !== renderer) return;
      demMaskPatchRef.current = maskPatch;
      if (
        bldCoverRef.current &&
        blockCovers(patch, bldCoverRef.current.lat, bldCoverRef.current.lng, denseRadiusM(patch), 0)
      ) {
        moveObserver(patch, bldCoverRef.current.lat, bldCoverRef.current.lng);
        await flattenDemForBuildingsAsync(renderer, patch, bldCoverRef.current.cover, () => demCtl.signal.aborted || demWantKeyRef.current !== key || rendererRef.current !== renderer);
        if (demCtl.signal.aborted || demWantKeyRef.current !== key || rendererRef.current !== renderer) return;
        moveObserver(patch, lat, lng);
        syncRoads(bldCoverRef.current.lat, bldCoverRef.current.lng);
      }
      // 한 격자가 셋을 다 받습니다 — 촘촘한 것, 발밑용(촘촘한 것), 성긴 것.
      // ⚠ 발밑 고도는 **촘촘한** 패치로 짚습니다. 성긴 것으로 읽으면 같은
      //   자리가 10.9m 낮아 이음매에 층계가 생깁니다.
      demService.publish(patch, maskPatch);
      demSerialRef.current += 1;
      volSettleRef.current = Math.max(volSettleRef.current, 18);
      if (nearBuildingDataRef.current) prefetchTallLandmarks(bldCenterRef.current.lat, bldCenterRef.current.lng);
      if (patch && terrainFieldRef.current) terrainFieldRef.current.mesh.visible = true;
      if (patch && seaPlaneRef.current) seaPlaneRef.current.mesh.visible = true;
      const incompleteDem = patch.coverage < 1 || (wantMask && (!maskPatch || maskPatch.coverage < 1));
      if (!incompleteDem || demRetryCountRef.current >= 6) {
        demLoadedKeyRef.current = key;
        demRetryCountRef.current = 0;
      } else {
        const n = demRetryCountRef.current + 1;
        demRetryCountRef.current = n;
        if (demRetryTimerRef.current) clearTimeout(demRetryTimerRef.current);
        demRetryTimerRef.current = setTimeout(() => { demRetryTimerRef.current = null; demLoadingKeyRef.current = null; setDemRetryTick(t => t + 1); }, 1500 * 2 ** n);
      }
      setVolumetricStatus({ terrainReady: true });
      applyEye();
      sceneDirtyRef.current = true;
      requestRender(10);
    } catch (e) {
      if (demCtl.signal.aborted) return;
      setVolumetricStatus({ terrainReady: true });
      if (__DEV__) console.warn('[DEM] 높이장을 못 받았습니다 — 기존 화면으로 물러납니다.', e);
      demRecenterAfterRef.current = Date.now() + 2000;
      if (!isCancelled() || demWantKeyRef.current === key) {
        const n = demRetryCountRef.current + 1;
        demRetryCountRef.current = n;
        const waitMs = Math.min(60000, 1000 * 2 ** n);
        if (demRetryTimerRef.current) clearTimeout(demRetryTimerRef.current);
        demRetryTimerRef.current = setTimeout(() => {
          demRetryTimerRef.current = null;
          demLoadingKeyRef.current = null;
          setDemRetryTick(t => t + 1);
        }, waitMs);
      }
    } finally {
      if (demLoadingKeyRef.current === key) {
        demLoadingKeyRef.current = null;
        setVolumetricStatus({ demBaking: false });
      }
    }
  };

  useEffect(() => {
    const lat = location?.coords?.latitude;
    const lng = location?.coords?.longitude;
    if (typeof lat !== 'number' || typeof lng !== 'number') return;

    const key = `${lat.toFixed(3)},${lng.toFixed(3)}`;
    let cancelled = false;
    void loadDemForRef.current(lat, lng, key, () => cancelled);

    return () => { cancelled = true; };
  }, [location, requestRender, demRetryTick, isLowSpecMode]);

  // 원거리 적응형 지평선 실루엣 & 중첩 클립맵 링(L2/L3 + 망원 FOV 섹터 보강)
  const terrainClipmapRef = useRef<TerrainClipmapManager | null>(null);
  const farHorizonCenterRef = useRef<{ lat: number; lng: number; lowSpec: boolean } | null>(null);
  useEffect(() => {
    const lat = location?.coords?.latitude;
    const lng = location?.coords?.longitude;
    if (typeof lat !== 'number' || typeof lng !== 'number') return;
    const key = `${lat.toFixed(3)},${lng.toFixed(3)}|${isLowSpecMode ? 'dot' : 'std'}`;
    if (farHorizonKeyRef.current === key) return;
    // 원거리 능선(15~150km)은 2km 이내 근거리 이동에서 거의 변하지 않으므로 불필요한 DEM 디코드·프레임 정체를 건너뜁니다.
    const prevFh = farHorizonCenterRef.current;
    if (prevFh && prevFh.lowSpec === isLowSpecMode && farHorizonKeyRef.current) {
      const fhOff = localOffsetM({ latitude: prevFh.lat, longitude: prevFh.lng }, lat, lng);
      if (Math.hypot(fhOff.eastM, fhOff.northM) < 2000) return;
    }

    if (!terrainClipmapRef.current) {
      terrainClipmapRef.current = createTerrainClipmapManager({
        loadTile: loadFarDemTile,
        resolveTileUri: getDemTileUri,
        decodeTile: skiaTileDecoder,
      });
    }
    const clipmap = terrainClipmapRef.current;
    const onCameraTickCb = (azDeg: number, vFovDeg: number, aspect: number, interacting: boolean) => {
      clipmap.onCameraTick({
        azDeg,
        vFovDeg,
        aspect,
        interacting,
        onProfile: (profile, fromTelephoto) => applyHorizonProfile(profile, fromTelephoto),
      });
    };
    const applyHorizonProfile = (profile: Parameters<NonNullable<typeof farHorizonFieldRef.current>['setProfile']>[0], fromTelephoto: boolean) => {
      if (!farHorizonFieldRef.current) return;
      farHorizonFieldRef.current.setCameraObserver(onCameraTickCb);
      farHorizonFieldRef.current.setProfile(profile);
      if (!fromTelephoto) {
        farHorizonKeyRef.current = key;
        farHorizonCenterRef.current = { lat, lng, lowSpec: isLowSpecMode };
      }
      demSerialRef.current += 1;
      volSettleRef.current = Math.max(volSettleRef.current, 18);
      sceneDirtyRef.current = true;
      requestRender(10);
    };

    farHorizonFieldRef.current?.setCameraObserver(onCameraTickCb);

    const obsElev = sim?.terrain?.observerElevation;
    const cancelSync = clipmap.syncLocation({
      lat,
      lon: lng,
      observerGroundElevM: typeof obsElev === 'number' && Number.isFinite(obsElev) ? obsElev : undefined,
      isLowSpecMode,
      delayMs: isStartupPrewarmBoost() ? 0 : 120,
      onProfile: (profile, fromTelephoto) => applyHorizonProfile(profile, fromTelephoto),
      onError: (e) => {
        if (__DEV__) console.warn('[FarHorizon] 원거리 지평선 스캔 실패', e);
      },
    });

    return () => {
      cancelSync();
    };
  }, [location, isLowSpecMode, requestRender]);

  const bldLat = location?.coords?.latitude ?? 37.5665;
  const bldLng = location?.coords?.longitude ?? 126.9780;
  if (buildingLoadedKeyRef.current === null) {
    bldCenterRef.current = { lat: bldLat, lng: bldLng };
  }
  const cityReloadNonce = useCelestialStore((s) => s.cityReloadNonce);
  const lastCityReloadNonceRef = useRef(cityReloadNonce);
  const urbanForceRefreshRef = useRef(false);
  const bldForceRefreshRef = useRef(false);
  const bldPartialRetryRef = useRef(false);
  const urbanRetryCountRef = useRef(0);
  const urbanRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [urbanRetryTick, setUrbanRetryTick] = useState(0);

  // 설정에서 '현재 지역 도시·건물 다시 불러오기'를 누르면 캐시를 건너뛰고 도시 마스크·근거리 건물·원거리 불빛을 즉시 재요청합니다.
  useEffect(() => {
    if (cityReloadNonce === lastCityReloadNonceRef.current) return;
    lastCityReloadNonceRef.current = cityReloadNonce;
    urbanLoadedKeyRef.current = null;
    urbanCenterRef.current = null;
    urbanRetryCountRef.current = 0;
    urbanForceRefreshRef.current = true;
    buildingLoadedKeyRef.current = null;
    buildingRetryCountRef.current = 0;
    bldPartialRetryRef.current = false;
    bldForceRefreshRef.current = true;
    farLocKeyRef.current = '';
    farTilesRef.current = new Map();
    tallPrefetchAbortRef.current?.abort();
    tallPrefetchKeyRef.current = '';
    clearFarLightsIfStale(c, '__force_reload__');
    markFarLightsForceRefresh('*');
    setUrbanRetryTick((t) => t + 1);
    setBuildingRetryTick((t) => t + 1);
    sceneDirtyRef.current = true;
    requestRender(4);
  }, [cityReloadNonce, requestRender]);

  useEffect(() => {
    if (!terrainFieldRef.current || isLowSpecMode) return;

    const maskLat = Number(bldLat.toFixed(3));
    const maskLng = Number(bldLng.toFixed(3));
    const key = `${bldLat.toFixed(3)},${bldLng.toFixed(3)}`;
    if (urbanLoadedKeyRef.current === key) return;
    let nearbyMove = false;
    if (urbanCenterRef.current) {
      const uOff = localOffsetM({ latitude: urbanCenterRef.current.lat, longitude: urbanCenterRef.current.lng }, maskLat, maskLng);
      const moved = Math.hypot(uOff.eastM, uOff.northM);
      if (moved < URBAN_RELOAD_M) return;
      nearbyMove = moved < 2500;
    }

    const scheduleUrbanRetry = () => {
      const n = urbanRetryCountRef.current;
      urbanRetryCountRef.current = n + 1;
      const waitMs = Math.min(30_000, 2000 * 2 ** n);
      if (urbanRetryTimerRef.current) clearTimeout(urbanRetryTimerRef.current);
      urbanRetryTimerRef.current = setTimeout(() => {
        urbanRetryTimerRef.current = null;
        setUrbanRetryTick((t) => t + 1);
      }, waitMs);
    };

    const forceRefresh = urbanForceRefreshRef.current;
    urbanForceRefreshRef.current = false;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      if (controller.signal.aborted) return;
      const tUrban = perfStart('Location', `urbanMaskEffect(${key})`);
      fetchUrbanMask(maskLat, maskLng, { signal: controller.signal, forceRefresh })
        .then(async (mask) => {
          if (controller.signal.aborted || !terrainFieldRef.current) return;
          if (!mask) {
            scheduleUrbanRetry();
            return;
          }
          const isPartial = Boolean(mask.failedTiles && mask.failedTiles > 0);
          if (isPartial && urbanRetryCountRef.current < 3) {
            scheduleUrbanRetry();
          } else {
            urbanRetryCountRef.current = 0;
            urbanLoadedKeyRef.current = key;
            urbanCenterRef.current = { lat: maskLat, lng: maskLng };
          }
          if (nearDetailOn() && !mask.nearGround) {
            mask.nearGround = await buildNearGround(maskLat, maskLng, controller.signal);
            if (controller.signal.aborted || !terrainFieldRef.current) return;
          }
          if (natureOn() && !mask.nature) {
            const mvtLc = mask.landcover ? { data: mask.landcover, size: mask.size, halfM: mask.halfM } : null;
            mask.nature = (await loadNatureAtlas(maskLat, maskLng, mvtLc, controller.signal)) ?? undefined;
            if (controller.signal.aborted || !terrainFieldRef.current) return;
          }
          // 걸어서 옮긴 것이면 옛 도로를 보여 주는 동안 새 도로를 받아 둠
          if (bldCoverRef.current && roadsRef.current && nearbyMove) {
            await roadsRef.current.prepare(maskLat, maskLng);
            if (controller.signal.aborted || !terrainFieldRef.current) return;
          }
          urbanApronsRef.current = apronInputFromUrbanMask(mask);
          terrainFieldRef.current.setUrbanMask(mask, () => { urbanSerialRef.current += 1; sceneDirtyRef.current = true; requestRender(6); });
          syncRoads(maskLat, maskLng);
          buildingFieldRef.current?.setStreetProps(mask, maskLat, maskLng);
          buildingFieldRef.current?.setLamps(mask.lamps, mask.lampDirs);
          seaPlaneRef.current?.setWaterMask?.(
            isPartial ? null : terrainFieldRef.current.waterMaskTex(),
            mask.halfM,
            isPartial ? null : terrainFieldRef.current.paveMaskTex(),
          );
          urbanSerialRef.current += 1;
          applyEye();
          // 지도가 DEM 보다 늦게 왔으면 여기서 건물 자리 고도를 비동기 청크로 깎고 패치를 다시 꽂습니다.
          let changed = false;
          const cover = await terrainCoverOf(mask, maskLat, maskLng);
          if (controller.signal.aborted || !terrainFieldRef.current) return;
          if (cover) {
            bldCoverRef.current = { key, lat: maskLat, lng: maskLng, cover };
            const patch = demPatchRef.current, renderer = rendererRef.current;
            if (patch && renderer && blockCovers(patch, maskLat, maskLng, denseRadiusM(patch), 0)) {
              moveObserver(patch, maskLat, maskLng);
              changed = await flattenDemForBuildingsAsync(renderer, patch, cover, () => controller.signal.aborted);
              if (controller.signal.aborted || !terrainFieldRef.current) return;
              if (changed) {
                const maskPatch = demMaskPatchRef.current;
                demService.publish(patch, maskPatch);
                demSerialRef.current += 1;
              }
              syncRoads(maskLat, maskLng);
              applyEye();
            }
          }
          perfEnd(tUrban, changed ? 'flattened' : 'noFlatten');
          sceneDirtyRef.current = true;
          requestRender(6);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          scheduleUrbanRetry();
        });
    }, isStartupPrewarmBoost() ? 0 : 100);

    return () => {
      clearTimeout(timer);
      controller.abort();
      if (urbanRetryTimerRef.current) {
        clearTimeout(urbanRetryTimerRef.current);
        urbanRetryTimerRef.current = null;
      }
    };
  }, [bldLat, bldLng, requestRender, buildingSyncTick, isLowSpecMode, urbanRetryTick]);

  const bldEnabled = Boolean(layers.buildings);
  useEffect(() => {
    if (!bldEnabled) {
      if (buildingRetryTimerRef.current) {
        clearTimeout(buildingRetryTimerRef.current);
        buildingRetryTimerRef.current = null;
      }
      buildingRetryCountRef.current = 0;
      bldPartialRetryRef.current = false;
      buildingProgressRef.current = { phase: 'idle', done: 0, total: 0 };
      setVolumetricStatus({ buildingsReady: true });
      terrainFieldRef.current?.setBuildingHeightMap?.(null);
      if (buildingFieldRef.current) {
        buildingFieldRef.current.setVisible(false);
        sceneDirtyRef.current = true;
        requestRender(3);
      }
      return;
    }
    if (!buildingFieldRef.current) return;

    const key = `${bldLat.toFixed(3)},${bldLng.toFixed(3)}`;
    const bldDistM = buildingLoadedKeyRef.current !== null
      ? Math.hypot(
          localOffsetM({ latitude: bldCenterRef.current.lat, longitude: bldCenterRef.current.lng }, bldLat, bldLng).eastM,
          localOffsetM({ latitude: bldCenterRef.current.lat, longitude: bldCenterRef.current.lng }, bldLat, bldLng).northM,
        )
      : Infinity;
    if ((buildingLoadedKeyRef.current === key || bldDistM < 1500) && buildingFieldRef.current.hasGeometry()) {
      perfMark('건물:재사용', { key, distM: Number.isFinite(bldDistM) ? Math.round(bldDistM) : -1 });
      buildingProgressRef.current = { phase: 'idle', done: 0, total: 0 };
      setVolumetricStatus({ buildingsReady: true });
      if (demPatchRef.current) {
        publishBuildingPatch(buildingFieldRef.current, demPatchRef.current, demMaskPatchRef.current);
      }
      buildingFieldRef.current.setVisible(true);
      const hm = buildingFieldRef.current.heightMap();
      terrainFieldRef.current?.setBuildingHeightMap?.(hm.texture, hm.halfM, hm.deckTexture);
      applyEye();
      requestRender(4);
      return;
    }

    if (buildingLoadedKeyRef.current !== null && bldDistM >= 2500) {
      bldPartialRetryRef.current = false;
      clearBuildingsForLocationJump(c, bldLat, bldLng, bldDistM < 4000);
    }
    const forceRefresh = bldForceRefreshRef.current;
    bldForceRefreshRef.current = false;
    const isSilentPartialRetry = bldPartialRetryRef.current;
    // 기존 건물이 화면에 남아 있는 근거리 갱신(1.5~2.5km)이면 HeavyWorkOverlay를 띄우지 않고 백그라운드에서 조용히 교체합니다.
    const isSilentNearbyRefresh = !forceRefresh && buildingLoadedKeyRef.current !== null && bldDistM < 2500 && buildingFieldRef.current.hasGeometry();
    const isSilentBuildingLoad = isSilentPartialRetry || isSilentNearbyRefresh;
    const controller = new AbortController();
    if (!isSilentBuildingLoad) buildingProgressRef.current = { phase: 'loading', done: 0, total: 0 };
    const bldTimer = setTimeout(() => {
      if (controller.signal.aborted) return;
      if (!isSilentBuildingLoad) setVolumetricStatus({ buildingBaking: { done: 0, total: 0 } });
      const tBld = perfStart('Location', `fetchNearbyBuildings(${key})`);
      let pendingBridges: { bridges: any[]; tunnelPortals?: any[] } | null = null;
      let nearReady = false;
      // 초기 스플래시·모바일 HeavyWorkOverlay 또는 백그라운드 근거리 교체 중에는 1차 근거리 중간 GPU 업로드를 생략해 프레임 정체를 줄입니다.
      const skipNearPreview = isStartupPrewarmBoost() || isSilentNearbyRefresh || (Platform.OS !== 'web' && !isSilentPartialRetry);
      fetchNearbyBuildings(bldLat, bldLng, {
        radiusM: BUILDING_RADIUS_M,
        signal: controller.signal,
        forceRefresh: forceRefresh || isSilentPartialRetry,
        onProgress: (p) => {
          if (!controller.signal.aborted && !isSilentBuildingLoad) {
            buildingProgressRef.current = { phase: 'loading', done: p.done, total: p.total };
            setVolumetricStatus({ buildingBaking: { done: p.done, total: p.total } });
          }
        },
        onNearReady: skipNearPreview ? undefined : (nearMesh) => {
          void mergeBuildingsAsync(nearMesh, farTilesRef.current, bldLat, bldLng, farLightTilesRef.current, farLightCachedDataRef.current?.promoted).then(readyBuildings).then((merged) => {
            if (controller.signal.aborted || !buildingFieldRef.current || nearReady) return;
            const pNearApply = perfBegin('건물:1차GPU반영', { blds: nearMesh.buildingCount, verts: nearMesh.vertexCount });
            bldCenterRef.current = { lat: bldLat, lng: bldLng };
            if (demPatchRef.current) {
              publishBuildingPatch(buildingFieldRef.current, demPatchRef.current, demMaskPatchRef.current);
            }
            nearBuildingDataRef.current = nearMesh;
            mergedBuildingRef.current = merged;
            buildingFieldRef.current.setBuildings(merged);
            buildingFieldRef.current.setVisible(true);
            const hm = buildingFieldRef.current.heightMap();
            terrainFieldRef.current?.setBuildingHeightMap?.(hm.texture, hm.halfM, hm.deckTexture);
            applyEye();
            demSerialRef.current += 1;
            sceneDirtyRef.current = true;
            appPerfEnd(pNearApply);
            requestRender(6);
          }).catch(() => {});
        },
        onBridgesReady: ({ bridges, tunnelPortals }) => {
          if (controller.signal.aborted || !buildingFieldRef.current) return;
          if (!nearReady) {
            pendingBridges = { bridges, tunnelPortals };
            return;
          }
          if (!nearBuildingDataRef.current) return;
          if ((!bridges || bridges.length === 0) && (!tunnelPortals || tunnelPortals.length === 0)) return;
          const updated = { ...nearBuildingDataRef.current, bridges, tunnelPortals };
          nearBuildingDataRef.current = updated;
          const applyBridged = (merged: typeof nearBuildingDataRef.current | null) => {
            if (controller.signal.aborted || !buildingFieldRef.current || nearBuildingDataRef.current !== updated) return;
            mergedBuildingRef.current = merged;
            buildingFieldRef.current.setBuildings(merged);
            const hm = buildingFieldRef.current.heightMap();
            terrainFieldRef.current?.setBuildingHeightMap?.(hm.texture, hm.halfM, hm.deckTexture);
            demSerialRef.current += 1;
            sceneDirtyRef.current = true;
            requestRender(4);
          };
          if (farTilesRef.current.size > 0 || farLightTilesRef.current.size > 0 || farLightCachedDataRef.current?.promoted) {
            void mergeBuildingsAsync(updated, farTilesRef.current, bldLat, bldLng, farLightTilesRef.current, farLightCachedDataRef.current?.promoted)
              .then(readyBuildings)
              .then((merged) => applyBridged(merged))
              .catch(() => {});
          } else {
            applyBridged(updated);
          }
        },
      })
        .then(readyBuildings)
        .then((meshData) => {
          if (controller.signal.aborted || !buildingFieldRef.current) return;
          nearReady = true;
          const withBridges = meshData && pendingBridges
            ? { ...meshData, bridges: pendingBridges.bridges, tunnelPortals: pendingBridges.tunnelPortals }
            : meshData;
          pendingBridges = null;
          perfEnd(tBld, withBridges ? `${withBridges.buildingCount} blds, ${withBridges.vertexCount} verts` : '0 blds');
          bldCenterRef.current = { lat: bldLat, lng: bldLng };
          const isPartial = Boolean(withBridges?.partial);
          if (isPartial && buildingRetryCountRef.current < 3) {
            bldPartialRetryRef.current = true;
            const n = buildingRetryCountRef.current;
            buildingRetryCountRef.current = n + 1;
            const waitMs = Math.min(15_000, 3000 * 2 ** n);
            if (buildingRetryTimerRef.current) clearTimeout(buildingRetryTimerRef.current);
            buildingRetryTimerRef.current = setTimeout(() => {
              buildingRetryTimerRef.current = null;
              setBuildingRetryTick((t) => t + 1);
            }, waitMs);
          } else {
            bldPartialRetryRef.current = false;
            buildingLoadedKeyRef.current = key;
            buildingRetryCountRef.current = 0;
          }
          if (demPatchRef.current) {
            publishBuildingPatch(buildingFieldRef.current, demPatchRef.current, demMaskPatchRef.current);
          }
          // 먼 건물은 위치마다 따로입니다 — 자리가 크게 바뀌었으면(≥ 2.5km 또는 강제 새로고침) 비우고, 근거리 이동은 기존 원거리 불빛을 유지합니다.
          if (farLocKeyRef.current !== key) { farTilesRef.current = new Map(); farLocKeyRef.current = key; }
          if (forceRefresh || bldDistM >= 2500) {
            clearFarLightsIfStale(c, key, bldDistM < 4000);
          }
          const pFinalApply = perfBegin('건물:최종GPU반영', { blds: withBridges?.buildingCount ?? 0, verts: withBridges?.vertexCount ?? 0, partial: isPartial });
          nearBuildingDataRef.current = withBridges;
          // 100% 직후에는 이미 C++로 구워진 근거리 건물만 즉시 화면에 띄우고, 원거리 승격·랜드마크는 C++ 비동기 병합으로 넘겨 정지 제거
          mergedBuildingRef.current = withBridges;
          buildingFieldRef.current.setBuildings(withBridges);
          buildingFieldRef.current.setVisible(true);
          const hm = buildingFieldRef.current.heightMap();
          terrainFieldRef.current?.setBuildingHeightMap?.(hm.texture, hm.halfM, hm.deckTexture);
          applyEye();
          demSerialRef.current += 1;
          appPerfEnd(pFinalApply);
          buildingProgressRef.current = { phase: 'idle', done: 0, total: 0 };
          setVolumetricStatus({ buildingBaking: null, buildingsReady: true });
          volSettleRef.current = Math.max(volSettleRef.current, 18);
          if (farTilesRef.current.size > 0 || farLightTilesRef.current.size > 0 || farLightCachedDataRef.current?.promoted) {
            void mergeBuildingsAsync(withBridges, farTilesRef.current, bldLat, bldLng, farLightTilesRef.current, farLightCachedDataRef.current?.promoted).then(readyBuildings).then((merged) => {
              if (controller.signal.aborted || !buildingFieldRef.current || nearBuildingDataRef.current !== withBridges) return;
              if (!merged || merged === withBridges) return;
              mergedBuildingRef.current = merged;
              buildingFieldRef.current.setBuildings(merged);
              const hm2 = buildingFieldRef.current.heightMap();
              terrainFieldRef.current?.setBuildingHeightMap?.(hm2.texture, hm2.halfM, hm2.deckTexture);
              demSerialRef.current += 1;
              sceneDirtyRef.current = true;
              requestRender(6);
            }).catch(() => {});
          }
          if (__DEV__) {
            console.log('[Buildings] 주변 건물 로드:', withBridges ? `${withBridges.buildingCount}채 / ${withBridges.vertexCount}정점${isPartial ? ' (부분 수신 · 보충 예정)' : ''}` : '0채', key);
          }
          sceneDirtyRef.current = true;
          requestRender(10);
          prefetchTallLandmarks(bldLat, bldLng);
        })
        .catch((e) => {
          if (controller.signal.aborted) return;
          if (__DEV__) console.warn('[Buildings] 주변 건물 데이터를 못 받았습니다.', e);
          buildingProgressRef.current = { phase: 'retry', done: 0, total: 0 };
          setVolumetricStatus({ buildingBaking: null, buildingsReady: true });
          const n = buildingRetryCountRef.current;
          buildingRetryCountRef.current = n + 1;
          const waitMs = Math.min(30_000, 3000 * 2 ** n);
          if (buildingRetryTimerRef.current) clearTimeout(buildingRetryTimerRef.current);
          buildingRetryTimerRef.current = setTimeout(() => {
            buildingRetryTimerRef.current = null;
            setBuildingRetryTick((t) => t + 1);
          }, waitMs);
        });
    }, isStartupPrewarmBoost() ? 0 : 100);

    return () => { clearTimeout(bldTimer); controller.abort(); setVolumetricStatus({ buildingBaking: null }); };
  }, [bldLat, bldLng, bldEnabled, requestRender, buildingSyncTick, buildingRetryTick]);

  useEffect(() => {
    return () => {
      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = 0;
      }

      if (cloudRebuildTimerRef.current) {
        clearTimeout(cloudRebuildTimerRef.current);
        cloudRebuildTimerRef.current = null;
      }
      if (scrubSettleTimerRef.current) {
        clearTimeout(scrubSettleTimerRef.current);
        scrubSettleTimerRef.current = null;
      }
      if (volBakeDebounceTimerRef.current) {
        clearTimeout(volBakeDebounceTimerRef.current);
        volBakeDebounceTimerRef.current = null;
      }
      volBakeDebounceKeyRef.current = '';
      prewarmCancelRef.current?.();
      prewarmCancelRef.current = null;
      demAbortRef.current?.abort();
      demAbortRef.current = null;
      if (longPressTimerRef.current) {
        clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      if (cloudShadowTexRef.current) {
        cloudShadowTexRef.current.dispose();
        cloudShadowTexRef.current = null;
        cloudShadowKeyRef.current = '';
      }

      volRef.current?.dispose();
      volRef.current = null;
      volHasSceneRef.current = false;
      volPendingRef.current = false;

      if (terrainRef.current) {
        disposeTerrainRing(terrainRef.current);
        terrainRef.current = null;
      }

      if (terrainFieldRef.current) {
        terrainFieldRef.current.dispose();
        terrainFieldRef.current = null;
        roadsRef.current?.dispose();
      }
      farHorizonAbortRef.current?.abort();
      farHorizonAbortRef.current = null;
      farHorizonKeyRef.current = null;
      terrainClipmapRef.current?.dispose();
      terrainClipmapRef.current = null;
      if (farHorizonFieldRef.current) {
        farHorizonFieldRef.current.setCameraObserver(null);
        farHorizonFieldRef.current.dispose();
        farHorizonFieldRef.current = null;
      }
      urbanLoadedKeyRef.current = null;
      farAbortRef.current?.abort();
      tallPrefetchAbortRef.current?.abort();
      farLightAbortRef.current?.abort();
      if (buildingFieldRef.current) {
        buildingFieldRef.current.dispose();
        buildingFieldRef.current = null;
      }
      if (buildingRetryTimerRef.current) {
        clearTimeout(buildingRetryTimerRef.current);
        buildingRetryTimerRef.current = null;
      }
      buildingLoadedKeyRef.current = null;
      if (seaPlaneRef.current) {
        seaPlaneRef.current.dispose();
        seaPlaneRef.current = null;
      }
      // DEM 은 모듈 안 캐시에 하나 살아 있습니다 — 씬이 통째로 내려갈 때만
      // 지웁니다(다음 마운트에서 죽은 GL 컨텍스트의 텍스처를 들고 있지
      // 않도록). 도중에 자리를 옮길 때는 loadDemPatch 자신이 정리합니다.
      demPatchRef.current = null;
      if (demRetryTimerRef.current) {
        clearTimeout(demRetryTimerRef.current);
        demRetryTimerRef.current = null;
      }
      demLoadingKeyRef.current = null;
      demLoadedKeyRef.current = null;
      demWantKeyRef.current = null;   // 내려간 뒤 끝난 요청이 결과를 꽂지 않게
      // ⚠ **이 씬의 렌더러 몫만** 버립니다. 인자 없이 부르면 다른 씬(카메라를 닫을 때의
      //   하늘 탭)이 쓰던 패치까지 지워 그쪽 지형이 사라집니다(§100).
      if (rendererRef.current) clearDemCache(rendererRef.current);



      if (compassGroupRef.current) {
        disposeCompassGroup(compassGroupRef.current);
        compassGroupRef.current = null;
      }

      sunRef.current?.dispose();
      sunRef.current = null;

      moonRef.current?.dispose();
      moonRef.current = null;

      starFieldRef.current?.dispose();
      starFieldRef.current = null;

      milkyWayRef.current?.dispose();
      milkyWayRef.current = null;

      celestialPathsRef.current?.dispose();
      celestialPathsRef.current = null;

      // 합성기가 잡고 있는 렌더 타깃 두 장 — 화면 크기라 놓치면 큽니다.
      composerRef.current?.dispose();
      composerRef.current = null;

      if (sceneRef.current) {
        sceneRef.current.traverse(child => {
          if (
            child instanceof THREE.Mesh ||
            child instanceof THREE.Points ||
            child instanceof THREE.Line ||
            child instanceof THREE.LineSegments ||
            child instanceof THREE.InstancedMesh
          ) {
            child.geometry?.dispose();
            if (Array.isArray(child.material)) {
              child.material.forEach(m => m.dispose());
            } else {
              (child.material as THREE.Material)?.dispose();
            }
          }
        });
        sceneRef.current.clear();
        sceneRef.current = null;
      }

      if (rendererRef.current) {
        try {
          rendererRef.current.dispose();
        } catch (_) {}
        rendererRef.current = null;
      }

      glRef.current = null;
    };
  }, []);


  return { isLowSpecMode, bldLat, bldLng, bldEnabled };
}
export type C5 = C4 & ReturnType<typeof useSky3D4>;

export function useSky3D5(c: C5) {
  const { ascentNear, bridgeReady, isActive, fullScreen, width, SCENE_WIDTH, height, SCENE_HEIGHT, location, applyZoomProgress, viewSizeRef, divingLocation, divingLocationRef, homeRef, zoomProgressState, ascended, bridgeWarm, globeReady, overlayLive, overlayPrewarm, overlayMode, onSpaceModeChange, overlayMinute, mapCenterRef, obliqueAnchorRef, zoomProgressRef, cameraAzRef, globeMorphRef, pinchDistRef, divingAnimFrameRef, lastViewMoveMsRef, setPendingPick, pendingPick, startDivingLanding, cancelSettle, settleZoom } = c;
  const sceneW = fullScreen ? width : SCENE_WIDTH;
  const sceneH = fullScreen ? height : SCENE_HEIGHT;

  const curLat = location?.coords?.latitude ?? 37.5;
  const curLon = location?.coords?.longitude ?? 127.0;

  useSatelliteBridgePrefetch(isActive && ascentNear && !ascended, curLat, curLon, sceneW / Math.max(1, sceneH));
  viewSizeRef.current = { w: sceneW, h: sceneH };
  if (!divingLocation) homeRef.current = { latitude: curLat, longitude: curLon };
  const currentLonDelta = lonDeltaForProgress(zoomProgressState, homeRef.current.latitude, sceneW / sceneH);
  const mapShown = overlayLive || zoomProgressState >= P_MAP_MOUNT;
  const mapMounted = mapShown || overlayPrewarm;
  const globeVisible = mapMounted && zoomProgressState >= P_GLOBE_FADE_START;
  const bridgeMounted = isActive && (ascended || bridgeWarm || bridgeReady) && (zoomProgressState < P_GLOBE_FADE_END + 0.06 || !globeReady);
  const isGlobeMode = overlayMode === 'globe';
  useEffect(() => { onSpaceModeChange?.(isGlobeMode); }, [isGlobeMode, onSpaceModeChange]);
  useEffect(() => { syncStageToStore(zoomProgressState, isGlobeMode, homeRef.current.latitude, sceneW / Math.max(1, sceneH), mapCenterRef.current); }, [zoomProgressState, isGlobeMode, sceneW, sceneH]);
  const globeMounted = mapMounted;
  const sunOverlayDelta = Math.pow(2, Math.round(Math.log2(currentLonDelta) * 2) / 2);
  const sunOverlay = useMemo(() => (!mapShown || isGlobeMode ? null : buildSunOverlay(new Date(overlayMinute * 60000), curLat, curLon, sunOverlayDelta)), [mapShown, isGlobeMode, curLat, curLon, sunOverlayDelta, overlayMinute]);
  const mapStartRegion = useMemo(() => ({ latitude: mapCenterRef.current.latitude, longitude: mapCenterRef.current.longitude, longitudeDelta: lonDeltaForProgress(zoomProgressRef.current, homeRef.current.latitude, sceneW / sceneH) }), [mapMounted]); // eslint-disable-line react-hooks/exhaustive-deps
  const bridgeStart = useMemo(() => ({ lat: mapCenterRef.current.latitude, lon: mapCenterRef.current.longitude, lonDelta: lonDeltaForProgress(zoomProgressRef.current, homeRef.current.latitude, sceneW / sceneH), yawDeg: ((cameraAzRef.current % 360) + 360) % 360 }), [bridgeMounted]); // eslint-disable-line react-hooks/exhaustive-deps
  const globeStart = useMemo(() => {
    const c = mapCenterRef.current;
    const d = lonDeltaForProgress(zoomProgressRef.current, homeRef.current.latitude, sceneW / sceneH);
    return { center: { latitude: c.latitude, longitude: c.longitude }, radius: globeRadiusForDelta(c.latitude, d, sceneW),
      morph: globeMorphRef.current };
  }, [globeMounted]); // eslint-disable-line react-hooks/exhaustive-deps
  /**
   * 길게 누르기 → **자리만 고릅니다**(핀 + 확인 카드). 옮기기(관측점·날씨·지형 새로 받기·착륙)는
   * 카드의 "여기로 이동" 을 눌러야 합니다. 줌·착륙 중이거나 줌·이동 직후 0.6 초 안의 길게
   * 누르기는 손짓의 끝자락이라 버립니다.
   */
  const onMapLongPress = useCallback((coord: { latitude: number; longitude: number }) => {
    if (zoomProgressRef.current < P_HANDOFF) return;
    if (pinchDistRef.current !== null || divingAnimFrameRef.current !== null) return;
    if (Date.now() - lastViewMoveMsRef.current < 600) return;
    if (!Number.isFinite(coord.latitude) || !Number.isFinite(coord.longitude)) return;
    const h = homeRef.current;
    setPendingPick({
      latitude: coord.latitude,
      longitude: coord.longitude,
      // 같은 날씨 칸(0.02°)이면 새로 받을 날씨가 없습니다 — 카드에 그렇게 적습니다.
      sameCell: sameBucket(h.latitude, h.longitude, coord.latitude, coord.longitude),
    });
  }, []);
  const confirmPick = useCallback(() => {
    if (!pendingPick) return;
    setPendingPick(null);
    startDivingLanding(pendingPick.latitude, pendingPick.longitude);
  }, [pendingPick, startDivingLanding]);
  // 고른 채 두면 8 초 뒤 저절로 닫습니다. 지도 단계를 벗어나도 닫습니다.
  const atMapStage = zoomProgressState >= P_HANDOFF;
  useEffect(() => {
    if (!pendingPick) return;
    if (!atMapStage) { setPendingPick(null); return; }
    const t = setTimeout(() => setPendingPick(null), 8000);
    return () => clearTimeout(t);
  }, [pendingPick, atMapStage]);
  // 안내 문구는 지도 단계에 들어올 때 4 초만, 그것도 처음 두 번만 보입니다(늘 떠 있으면 가립니다).
  const [hintOn, setHintOn] = useState(false);
  const hintShownRef = useRef(0);
  useEffect(() => {
    if (!atMapStage || hintShownRef.current >= 2) { setHintOn(false); return; }
    hintShownRef.current += 1;
    setHintOn(true);
    const t = setTimeout(() => setHintOn(false), 4000);
    return () => clearTimeout(t);
  }, [atMapStage]);
  const pickPin = useMemo(
    () => (pendingPick ? { latitude: pendingPick.latitude, longitude: pendingPick.longitude } : null),
    [pendingPick],
  );
  /**
   * 구의 반지름·한가운데 → 진행도. ⚠ 반지름은 **한가운데 위도**로 풉니다 — `applyZoomProgress` 가 진행도에서 구 반지름을
   * 같은 식(`globeRadiusForDelta(한가운데 위도)`)으로 되돌리므로, 이렇게 해야 돌아온 반지름이 구가 가진 값과 같아 튀지 않습니다.
   * 예전에는 관측점 위도로 풀어, 구를 남북으로 돌린 뒤 다음 줌에서 축척이 cos 비만큼 튀었습니다.
   */
  const progressForGlobe = useCallback((v: { latitude: number; radius: number }) => {
    const vs = viewSizeRef.current;
    const d = deltaForGlobeRadius(v.latitude, v.radius, vs.w);
    return progressForContinuumLonDelta(d, homeRef.current.latitude, vs.w / vs.h);
  }, []);
  /** 구 안의 손짓(끌기·벌리기·관성) 중 프레임마다 — 형태·겹 불투명도·밑의 지도가 같이 갑니다(§153). */
  const lastGlobeStoreSyncMsRef = useRef(0);
  const lastGlobeReportedCenterRef = useRef<{ latitude: number; longitude: number } | null>(null);
  const handleViewChanging = useCallback((v: { latitude: number; longitude: number; radius: number }, skipBridgeSync = false) => {
    if (divingLocationRef.current) return;
    cancelSettle();
    const now = Date.now();
    lastViewMoveMsRef.current = now;
    const p = progressForGlobe(v), prevC = mapCenterRef.current, lastV = lastGlobeReportedCenterRef.current;
    lastGlobeReportedCenterRef.current = { latitude: v.latitude, longitude: v.longitude };
    const movedFromPrev = Math.abs(v.latitude - prevC.latitude) > 0.05 || Math.abs(v.longitude - prevC.longitude) > 0.05;
    const movedFromLastV = !lastV || Math.abs(v.latitude - lastV.latitude) > 0.05 || Math.abs(v.longitude - lastV.longitude) > 0.05;
    if (p >= P_BRIDGE_STRAIGHTEN_START && movedFromPrev && movedFromLastV) obliqueAnchorRef.current = null;
    mapCenterRef.current = { latitude: v.latitude, longitude: v.longitude };
    const inDeepSpace = zoomProgressRef.current >= P_GLOBE_FADE_END + 0.02 && p >= P_GLOBE_FADE_END + 0.02;
    if (inDeepSpace && Math.abs(p - zoomProgressRef.current) < 0.025) {
      obliqueAnchorRef.current = null; zoomProgressRef.current = p;
    } else {
      applyZoomProgress(p, skipBridgeSync ? { keepCenter: true, skipBridgeSync: true } : { keepCenter: true });
    }
    if (p >= P_GLOBE_FADE_START && now - lastGlobeStoreSyncMsRef.current >= 150) {
      lastGlobeStoreSyncMsRef.current = now;
      syncStageToStore(p, true, homeRef.current.latitude, viewSizeRef.current.w / Math.max(1, viewSizeRef.current.h), mapCenterRef.current);
    }
  }, [applyZoomProgress, cancelSettle, progressForGlobe]);
  const onGlobeViewChanging = useCallback((v: { latitude: number; longitude: number; radius: number }) => handleViewChanging(v, false), [handleViewChanging]);
  const onBridgeViewChanging = useCallback((v: { latitude: number; longitude: number; radius: number }) => handleViewChanging(v, true), [handleViewChanging]);
  const onGlobeViewChange = useCallback((v: { latitude: number; longitude: number; radius: number; zoomedIn?: boolean }) => {
    if (divingLocationRef.current) return;
    // 구를 돌리거나(한가운데) 구 안에서 확대·축소했을 때(반지름) — 손을 뗀 자리를 받아 겹침 구간이면 끝으로 보냅니다.
    const c0 = mapCenterRef.current;
    if (Math.abs(c0.latitude - v.latitude) > 1e-6 || Math.abs(c0.longitude - v.longitude) > 1e-6) {
      lastViewMoveMsRef.current = Date.now();
    }
    lastGlobeReportedCenterRef.current = { latitude: v.latitude, longitude: v.longitude };
    mapCenterRef.current = { latitude: v.latitude, longitude: v.longitude };
    const p = progressForGlobe(v);
    if (p < P_HANDOFF) {
      applyZoomProgress(p, { keepCenter: true });
      if (divingLocationRef.current) return;
    } else {
      zoomProgressRef.current = p;
    }
    if (p >= P_GLOBE_FADE_START) {
      lastGlobeStoreSyncMsRef.current = Date.now();
      syncStageToStore(p, true, homeRef.current.latitude, viewSizeRef.current.w / Math.max(1, viewSizeRef.current.h), mapCenterRef.current);
    }
    settleZoom(v.zoomedIn && p < P_HANDOFF ? -0.5 : 0);
  }, [applyZoomProgress, settleZoom, progressForGlobe]);


  return { sceneW, sceneH, curLat, curLon, currentLonDelta, mapShown, mapMounted, globeVisible, bridgeMounted, bridgeStart, isGlobeMode, globeMounted, sunOverlayDelta, sunOverlay, mapStartRegion, globeStart, onMapLongPress, confirmPick, atMapStage, hintOn, setHintOn, hintShownRef, pickPin, progressForGlobe, onGlobeViewChanging, onBridgeViewChanging, onGlobeViewChange };
}
export type C6 = C5 & ReturnType<typeof useSky3D5>;
