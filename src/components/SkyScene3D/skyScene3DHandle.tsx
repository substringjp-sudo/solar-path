/**
 * skyScene3DHandle.tsx — SkyScene3D 의 한 덩어리: 바깥에 내놓는 ref 핸들(useImperativeHandle)과 눈 · DEM 도우미.
 *
 * SkyScene3D.tsx 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 효과 · 훅 호출 순서는 원래와 같고, 앞 단계의 이름은 인자 `c` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다. 렌더 고정 시험: tools/audit/golden-sky-screen.js --real3d (GL 그리기 경로는 못 봄 — tsc 와 글자 그대로 옮김이 보증).
 */
import { useRef, useImperativeHandle } from 'react';
import { Platform } from 'react-native'; import { publishBuildingPatch } from '../../engine';
import { GLView } from 'expo-gl';
import * as THREE from 'three';
import { targetPointAt } from '../../utils/terrain/demPick';
import { computeViewDepthGrid } from '../../utils/terrain/viewDepthGrid';
import { targetPointOf } from '../../utils/terrain/pickedTarget';
import { offsetLatLon, localOffsetM } from '../../utils/terrain/geoMove';
import { blockCovers, denseRadiusM } from '../../utils/terrain/demGeometry';
import { VOLUMETRIC_SKY_ENABLED, REMOTE_SETTLE_FRAMES, sceneHeightSampler, type LongExposureSimOptions, type LongExposureSimResult, type EyeState, type VolumetricPhaseOf } from '../../engine';
import { markCameraEvent } from '../../utils/perf/cameraPerfTrace';
import type { LoadProgress } from '../../utils/perf/loadProgress';
import { fetchNearbyBuildings, BUILDING_RADIUS_M, readyBuildings } from '../../utils/buildings/buildingTiles';
import { computeTrackedAttitudeAt } from '../../utils/photo/astroStackMath';
import { type SkyScene3DHandle } from './SkyScene3DTypes';
import { easeInOutCubic, P_ASCENT_START, P_FOV_END, P_SATELLITE_ENTRY } from '../../utils/navigation/zoomContinuum';
import { buildStageDialActions, cancelDive } from './stageDialActions';
import type { C1 } from './skyScene3DState';

export function useSky3D1(c: C1) {
  const { applyEyeHeightRef, pickedTargetRef, pickedViewRef, groundFrame, eyeCoords, simRef, eyeHeightRef, cameraAzRef, cameraElevRef, setCameraAzimuth, setCameraElevation, noiseOriginRef, urbanCenterRef, terrainFieldRef, seaPlaneRef, buildingFieldRef, bldCenterRef, skylineCacheRef, requestRender, ref, lastSnapshotErrorRef, lastBufferMeanRef, overrideSceneTimeMsRef, remoteViewRef, fovRef, zoomProgressRef, cameraRef, setCameraFov, teleRef, cameraRollRef, viewCenterOffsetYFracRef, trackingTargetRef, onSelectTrackingTargetRef, rendererRef, demPatchRef, demMaskPatchRef, farLocKeyRef, farTilesRef, farLightTilesRef, farLightCachedDataRef, farLightLocKeyRef, farLightLoadingRef, farAbortRef, farLightAbortRef, tallPrefetchKeyRef, tallPrefetchAbortRef, prefetchTallLandmarks, cityLightKeyRef, applyCityLights, nearBuildingDataRef, mergedBuildingRef, buildingLoadedKeyRef, buildingRetryTimerRef, buildingRetryCountRef, demSerialRef, volSettleRef, sceneDirtyRef, horizonCache, eyeRef, locationRef, eyeMovingRef, demRecenterAfterRef, buildingProgressRef, volFailedRef, volHasSceneRef, volDrewRef, volPendingRef, lastVolSceneRef, volFreshRef, isSnapshottingRef, animFrameRef, isLoopRunningRef, glRef, sceneRef, syncGlDrawingBufferSize, bufSizeRef, composerRef, volRef, volSizeRef, pixelRatioRef, sceneWidthRef, isActiveRef, remoteFramesRef, accumDirectiveRef, targetTimeMsRef, overrideStartBucketMsRef, starBoostOverrideRef, hidePathsForExposureRef, celestialPathsRef, cityExpCompRef, longExpSkipVolRef, activeBatchAccumResolveRef, layersRef, liveAccumRef, cancelSettleRef, divingAnimFrameRef, settleFrameRef, applyZoomProgressRef, onChangeTelephotoRef, satelliteBridgeRef, mapGlobeRef, mapCenterRef, viewSizeRef, homeRef } = c;
  const reaimPickedTarget = () => {
    const pk = pickedTargetRef.current;
    if (!pk) { pickedViewRef.current = null; return; }
    // 이동 중에는 현재 카메라 시선 방향을 유지(억지로 선택 객체 쪽으로 회전시키지 않음)
    if (eyeMovingRef.current) return;
    const pt = targetPointOf(pk);
    if (!pt) return;
    const f = groundFrame();
    const here = eyeCoords();
    if (!f || !here) return;
    const ground = f.ground(0, 0) ?? simRef.current?.terrain?.observerElevation ?? 0;
    if (Number.isFinite(ground)) c.eyeGroundElevRef.current = ground;
    const eye = ground + (eyeHeightRef.current ?? 1.6);
    const o = localOffsetM(here, pt.latitude, pt.longitude);
    const tp = targetPointAt(f.ground, eye, o.eastM, -o.northM, pt.elevM);
    const nextEl = Math.max(-85, Math.min(85, tp.elDeg));
    pickedViewRef.current = { azDeg: tp.azDeg, elDeg: nextEl };
    cameraAzRef.current = tp.azDeg;
    cameraElevRef.current = nextEl;
    // 이동(glide/조이스틱) 중에는 매 프레임 React setState 리렌더를 막고, 정지 시에만 동기화
    if (!eyeMovingRef.current) {
      setCameraAzimuth(tp.azDeg);
      setCameraElevation(nextEl);
    }
  };
  /**
   * 지형 · 바다 · 건물의 `uDemObs`(와 받아 둔 패치의 `observerU/V`)를 눈의 현재 자리로 맞춥니다. 받아 둔 블록 안에서는 가벼운 일이라 프레임마다 불러도 됩니다.
   * 땅 프로필(40 km, 샘플 십수만 번)은 눈 자리마다 달라지므로 비우고, 부르는 쪽(`getHorizonProfile`)이 필요할 때 다시 만듭니다.
   */
  const applyEye = () => {
    const e = eyeCoords();
    if (!e) return;
    if (
      !noiseOriginRef.current ||
      Math.hypot(
        localOffsetM({ latitude: noiseOriginRef.current.lat, longitude: noiseOriginRef.current.lng }, e.latitude, e.longitude).eastM,
        localOffsetM({ latitude: noiseOriginRef.current.lat, longitude: noiseOriginRef.current.lng }, e.latitude, e.longitude).northM,
      ) > 10_000
    ) {
      noiseOriginRef.current = { lat: e.latitude, lng: e.longitude };
    }
    const nOff = localOffsetM({ latitude: noiseOriginRef.current.lat, longitude: noiseOriginRef.current.lng }, e.latitude, e.longitude);
    const uc = urbanCenterRef.current;
    const uOff = uc ? localOffsetM({ latitude: uc.lat, longitude: uc.lng }, e.latitude, e.longitude) : { eastM: 0, northM: 0 };
    terrainFieldRef.current?.setObserver(e.latitude, e.longitude);
    terrainFieldRef.current?.setNoiseEyeOffset?.(nOff.eastM, -nOff.northM);
    terrainFieldRef.current?.setUrbanEyeOffset?.(uOff.eastM, -uOff.northM);
    seaPlaneRef.current?.setObserver(e.latitude, e.longitude);
    seaPlaneRef.current?.setWaterMaskEyeOffset?.(uOff.eastM, -uOff.northM);
    buildingFieldRef.current?.setMoving?.(eyeMovingRef.current);
    buildingFieldRef.current?.setObserver(e.latitude, e.longitude); buildingFieldRef.current?.setUrbanEyeOffset?.(uOff.eastM, -uOff.northM);
    const bc = bldCenterRef.current;
    const bOff = localOffsetM({ latitude: bc.lat, longitude: bc.lng }, e.latitude, e.longitude);
    buildingFieldRef.current?.setEyeOffset(bOff.eastM, -bOff.northM);
    terrainFieldRef.current?.setBuildingEyeOffset?.(bOff.eastM, -bOff.northM);
    skylineCacheRef.current = null;
    reaimPickedTarget();
    requestRender(2);
  };

  /**
   * 높이장 블록을 받아 지형 · 바다 · 건물에 꽂습니다. `location` 이 바뀔 때(아래 효과)와, 눈이 받아 둔 블록의 가운데 타일을 벗어났을 때(`setEyeLocation`)
   * 둘이 같은 길을 씁니다. 같은 자리를 이미 받았거나 받는 중이면 아무것도 안 합니다.
   */
  const loadDemForRef = useRef<(lat: number, lng: number, key: string, isCancelled: () => boolean) => Promise<void>>(async () => {});
  useImperativeHandle(ref, () => { const h = ({
    renderRemote: null as unknown as SkyScene3DHandle['renderRemote'],
    getLastSnapshotError: () => lastSnapshotErrorRef.current,
    getLastBufferMean: () => lastBufferMeanRef.current,
    setCameraView: (
      azDeg: number,
      elDeg: number,
      fovDeg?: number,
      opts?: { rollDeg?: number; centerOffsetYFrac?: number },
    ) => {
      if (overrideSceneTimeMsRef.current !== null || remoteViewRef.current !== null) return;
      cameraAzRef.current = ((azDeg % 360) + 360) % 360;
      setCameraAzimuth(cameraAzRef.current);
      cameraElevRef.current = Math.max(-45, Math.min(85, elDeg));
      setCameraElevation(cameraElevRef.current);
      if (fovDeg !== undefined && Number.isFinite(fovDeg)) {
        fovRef.current = Math.max(10, Math.min(120, fovDeg));
        zoomProgressRef.current = Math.max(0, Math.min(P_FOV_END, (fovRef.current - 30) / 90));
        if (cameraRef.current) {
          cameraRef.current.fov = fovRef.current;
          cameraRef.current.updateProjectionMatrix();
        }
        setCameraFov(fovRef.current);
      } else if (zoomProgressRef.current > P_FOV_END) {
        zoomProgressRef.current = (fovRef.current * teleRef.current - 30) / 90;
      }
      if (opts?.rollDeg !== undefined && Number.isFinite(opts.rollDeg)) {
        cameraRollRef.current = opts.rollDeg;
      }
      if (opts?.centerOffsetYFrac !== undefined && Number.isFinite(opts.centerOffsetYFrac)) {
        const nextOff = Math.max(-0.45, Math.min(0.45, opts.centerOffsetYFrac));
        viewCenterOffsetYFracRef.current = nextOff;
        if (cameraRef.current) {
          if (Math.abs(nextOff) > 1e-4) {
            const aw = 1000 * (cameraRef.current.aspect || 1);
            cameraRef.current.setViewOffset(aw, 1000, 0, nextOff * 1000, aw, 1000);
          } else if (cameraRef.current.view?.enabled) {
            cameraRef.current.clearViewOffset();
          }
        }
      }
      trackingTargetRef.current = null;
      onSelectTrackingTargetRef.current?.(null);
      requestRender(8);
    },
    loadFarBuildings: async (opts) => {
      const field = buildingFieldRef.current;
      const here = eyeCoords() ?? locationRef.current?.coords;
      const lat = here?.latitude ?? bldCenterRef.current.lat;
      const lng = here?.longitude ?? bldCenterRef.current.lng;
      if (!field || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;

      farAbortRef.current?.abort();
      tallPrefetchAbortRef.current?.abort();
      farLightAbortRef.current?.abort();
      if (buildingRetryTimerRef.current) {
        clearTimeout(buildingRetryTimerRef.current);
        buildingRetryTimerRef.current = null;
      }
      buildingRetryCountRef.current = 0;

      const ctl = new AbortController();
      farAbortRef.current = ctl;
      let lastDone = 0;
      let lastTotal = 0;
      buildingProgressRef.current = { phase: 'loading', done: 0, total: 0 };
      try {
        const meshData = await readyBuildings(await fetchNearbyBuildings(lat, lng, {
          radiusM: BUILDING_RADIUS_M,
          forceRefresh: true,
          signal: ctl.signal,
          onProgress: (p) => {
            if (ctl.signal.aborted) return;
            lastDone = p.done;
            lastTotal = p.total;
            buildingProgressRef.current = { phase: 'loading', done: p.done, total: p.total };
            opts?.onProgress?.({ tilesDone: p.done, tilesTotal: p.total, bytes: 0 });
          },
        }));
        if (ctl.signal.aborted || !buildingFieldRef.current) return null;
        const key = `${lat.toFixed(3)},${lng.toFixed(3)}`;
        buildingProgressRef.current = { phase: 'idle', done: 0, total: 0 };
        buildingLoadedKeyRef.current = key;
        bldCenterRef.current = { lat, lng };
        farLocKeyRef.current = key;
        farTilesRef.current = new Map();
        tallPrefetchKeyRef.current = '';
        farLightTilesRef.current = new Map();
        farLightCachedDataRef.current = null;
        farLightLocKeyRef.current = '';
        farLightLoadingRef.current = false;
        cityLightKeyRef.current = '';
        nearBuildingDataRef.current = meshData;
        mergedBuildingRef.current = meshData;
        if (demPatchRef.current) {
          publishBuildingPatch(field, demPatchRef.current, demMaskPatchRef.current);
        }
        field.setBuildings(meshData);
        field.setVisible(true);
        field.setFarBuildingLights(null);
        field.setFarLamps(null);
        const hm = field.heightMap();
        terrainFieldRef.current?.setBuildingHeightMap?.(hm.texture, hm.halfM, hm.deckTexture);
        applyEye();
        demSerialRef.current += 1;
        volSettleRef.current = Math.max(volSettleRef.current, 18);
        sceneDirtyRef.current = true;
        requestRender(10);
        prefetchTallLandmarks(lat, lng);
        applyCityLights(lat, lng);
        const bytes = meshData
          ? meshData.positions.byteLength + meshData.normals.byteLength + meshData.groundPos.byteLength + meshData.wallCoords.byteLength
            + (meshData.packed ? meshData.packed.ints.byteLength + meshData.packed.bytes.byteLength : 0)
          : 0;
        return {
          planned: lastTotal,
          fetched: lastDone,
          failed: 0,
          bytes,
          truncated: false,
          tilesTotal: lastTotal,
          buildings: meshData?.buildingCount ?? 0,
        };
      } catch (err) {
        if (!ctl.signal.aborted) {
          buildingProgressRef.current = { phase: 'idle', done: 0, total: 0 };
        }
        throw err;
      }
    },
    getSkyline: () => horizonCache()?.fn ?? null,
    getHorizonProfile: () => horizonCache()?.prof ?? null,
    targetFromLatLon: (latitude, longitude, elevM) => {
      const f = groundFrame();
      const here = eyeCoords();
      if (!f || !here) return null;
      const ground = f.ground(0, 0) ?? simRef.current?.terrain?.observerElevation ?? 0;
      const eye = ground + (eyeHeightRef.current ?? 1.6);
      const o = localOffsetM(here, latitude, longitude);
      return { ...targetPointAt(f.ground, eye, o.eastM, -o.northM, elevM, (e, z) => offsetLatLon(here.latitude, here.longitude, e, -z)), eyeElevM: eye };
    },
    setEyeHeight: (m) => applyEyeHeightRef.current(m),
    setEyeLocation: (latitude, longitude) => {
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
      markCameraEvent('eyeMove');
      eyeRef.current = { latitude, longitude };
      const here = locationRef.current?.coords;
      const off = here ? localOffsetM(here, latitude, longitude) : null;
      eyeMovingRef.current = !off || Math.hypot(off.eastM, off.northM) > 0.5;
      applyEye();
      // 눈이 받아 둔 블록의 가운데 타일(촘촘한 패치가 둘레 반경을 보장하는 자리)을 벗어나면 그 자리의 블록으로 바꿉니다.
      const patch = demPatchRef.current;
      if (patch && Date.now() >= demRecenterAfterRef.current && !blockCovers(patch, latitude, longitude, denseRadiusM(patch), 0)) {
        void loadDemForRef.current(latitude, longitude, `${latitude.toFixed(3)},${longitude.toFixed(3)}`, () => false);
      }
    },
    clearEyeLocation: () => {
      eyeRef.current = null;
      eyeMovingRef.current = false;
      applyEye();
      setCameraAzimuth(cameraAzRef.current);
      setCameraElevation(cameraElevRef.current);
    },
    getEyeState: (): EyeState => {
      const pick = (u: Record<string, { value: unknown }> | undefined, k: string): [number, number] | null => {
        const v = u?.[k]?.value as { x?: number; y?: number } | undefined;
        return v && typeof v.x === 'number' && typeof v.y === 'number' ? [v.x, v.y] : null;
      };
      const tu = terrainFieldRef.current?.material.uniforms, su = seaPlaneRef.current?.material.uniforms;
      const d = demPatchRef.current;
      return {
        eye: eyeRef.current,
        moving: eyeMovingRef.current,
        obs: { terrain: pick(tu, 'uDemObs'), terrainEye: pick(tu, 'uDemEyeObs'), terrainFar: pick(tu, 'uDemFarObs'), sea: pick(su, 'uDemObs'), seaMask: pick(su, 'uSeaMaskObs') },
        block: d ? { zoom: d.zoom, originTileX: d.originTileX, originTileY: d.originTileY, blockTiles: d.blockTiles, tileSpanM: d.tileSpanM } : null,
      };
    },
    getBuildingProgress: (): LoadProgress => ({ ...buildingProgressRef.current }),
    clearCameraLensOverride: () => {
      cameraRollRef.current = 0;
      viewCenterOffsetYFracRef.current = 0;
      if (cameraRef.current?.view?.enabled) {
        cameraRef.current.clearViewOffset();
      }
      requestRender(3);
    },
    getViewDepthGrid: (gridW, gridH) => {
      const cam = cameraRef.current;
      if (!cam) return null;
      cam.updateMatrixWorld(true);
      const patch = demPatchRef.current, renderer = rendererRef.current;
      const sample = patch && renderer ? sceneHeightSampler(renderer, patch, demMaskPatchRef.current) : null;
      const eyeH = eyeHeightRef.current ?? 1.6;
      const eyeM = (sample?.(0, 0) ?? simRef.current?.terrain?.observerElevation ?? 0) + eyeH;
      const v = new THREE.Vector3();
      return computeViewDepthGrid({
        gridW, gridH, sample, eyeM,
        eyeAbovePlaneM: sample ? Math.max(eyeH, eyeM) : eyeH,
        buildings: layersRef.current?.buildings ? mergedBuildingRef.current?.pick ?? null : null,
        ray: (u, w) => {
          v.set(u * 2 - 1, 1 - w * 2, 0.5).unproject(cam).sub(cam.position).normalize();
          return { azDeg: ((Math.atan2(v.x, -v.z) * 180) / Math.PI + 360) % 360, elDeg: (Math.asin(Math.max(-1, Math.min(1, v.y))) * 180) / Math.PI };
        },
      });
    },
    getRenderState: () => {
      const cam = cameraRef.current;
      if (!cam) return null;
      cam.updateMatrixWorld(true);
      const fwd = new THREE.Vector3();
      cam.getWorldDirection(fwd);
      const az = ((Math.atan2(fwd.x, -fwd.z) * 180) / Math.PI + 360) % 360;
      const el = (Math.asin(Math.max(-1, Math.min(1, fwd.y))) * 180) / Math.PI;
      // 기울임: 카메라의 위쪽이 "기울임 없는 위쪽"(세계 위를 시선에 수직으로 깎은 것)에서 돈 각.
      // 천정을 똑바로 보면 그 기준이 없어 0 으로 둡니다.
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
      const ref = new THREE.Vector3(0, 1, 0).addScaledVector(fwd, -fwd.y);
      let roll = 0;
      if (ref.lengthSq() > 1e-8) {
        ref.normalize();
        const right = new THREE.Vector3().crossVectors(fwd, ref);
        roll = (Math.atan2(up.dot(right), up.dot(ref)) * 180) / Math.PI;
      }
      const volPhase: VolumetricPhaseOf = volFailedRef.current ? 'failed'
        : (volHasSceneRef.current && volDrewRef.current) ? (volPendingRef.current ? 'updating' : 'running')
        : VOLUMETRIC_SKY_ENABLED ? 'creating' : 'off';
      return {
        view: { az, el, roll, fov: cam.fov, aspect: cam.aspect },
        slab: null,
        volPhase,
        scene: lastVolSceneRef.current,
      };
    },
    // 준비 = 실패 아님 · 예보 장면이 적용됨(lastVolSceneRef, 예보 없는 빈 장면은 아님) · 다시 만드는 중 아님 · 적용 뒤 그려졌고 시간 업스케일이 반쯤 가라앉음.
    isVolumetricReady: () => !volFailedRef.current && volHasSceneRef.current && volDrewRef.current && !volPendingRef.current
      && lastVolSceneRef.current != null && volFreshRef.current && volSettleRef.current <= 8,
    enterSpace: () => {
      if (overrideSceneTimeMsRef.current !== null || remoteViewRef.current !== null) return;
      cancelSettleRef.current();
      cancelDive(c);
      // 지금 눈높이 · 시야각 · 시선 그대로 상승 구간의 첫머리에서 출발합니다(자세는 `cameraPoseForProgress` 가 이어 줌).
      const from = Math.max(P_ASCENT_START, zoomProgressRef.current);
      const target = P_SATELLITE_ENTRY;
      if (from >= target - 0.02) {
        applyZoomProgressRef.current(target, { force: true, keepCenter: true });
        return;
      }
      const t0 = performance.now();
      const duration = Math.round(1500 + 550 * Math.max(0, target - from));
      const step = () => {
        const t = Math.max(0, Math.min(1, (performance.now() - t0) / duration));
        const p = from + (target - from) * easeInOutCubic(t);
        if (t < 1) {
          applyZoomProgressRef.current(p);
          settleFrameRef.current = requestAnimationFrame(step);
        } else {
          settleFrameRef.current = null;
          applyZoomProgressRef.current(target, { force: true, keepCenter: true });
        }
      };
      settleFrameRef.current = requestAnimationFrame(step);
    },
    ...buildStageDialActions(c),
    takeSnapshot: null as unknown as SkyScene3DHandle['takeSnapshot'],
  }) as SkyScene3DHandle;

    const captureGlSnapshot = async (
      drawOnce: () => void,
      options: { format?: 'jpeg' | 'png'; compress?: number } = { format: 'jpeg', compress: 0.85 },
    ): Promise<string | null> => {
      lastSnapshotErrorRef.current = null;
      isSnapshottingRef.current = true;
      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = 0;
      }
      isLoopRunningRef.current = false;
      try {
        // ⚠ 한 번 더 시도합니다. 카메라 촬영 직후에는 GL 표면이 잠깐 뺏길 수
        //   있어 첫 시도가 던지는 경우가 있습니다. 한 프레임 쉬고 다시 겁니다.
        for (let attempt = 0; attempt < 2; attempt++) {
          if (attempt > 0) await new Promise((r) => setTimeout(r, 50));
          try {
            if (!glRef.current) { lastSnapshotErrorRef.current = 'GL 컨텍스트 없음'; continue; }
            if (!rendererRef.current || !sceneRef.current || !cameraRef.current) {
              lastSnapshotErrorRef.current = '3D 장면 준비 안 됨';
              continue;
            }
            syncGlDrawingBufferSize(glRef.current);
            const dw = glRef.current.drawingBufferWidth;
            const dh = glRef.current.drawingBufferHeight;
            const bufKey = `${dw}x${dh}`;
            if (dw > 0 && dh > 0) {
              rendererRef.current.setSize(dw, dh, false);
              rendererRef.current.setViewport(0, 0, dw, dh);
              rendererRef.current.setScissor(0, 0, dw, dh);
              rendererRef.current.setScissorTest(false);
            }
            if (dw > 0 && dh > 0 && bufKey !== bufSizeRef.current) {
              bufSizeRef.current = bufKey;
              cameraRef.current.aspect = dw / Math.max(1, dh);
              cameraRef.current.updateProjectionMatrix();
              composerRef.current?.setSize(dw, dh);
              volRef.current?.setSize(dw, dh);
              volSizeRef.current = bufKey;
              pixelRatioRef.current = Math.max(1, dw / Math.max(1, sceneWidthRef.current));
            }
            // ⚠ 두 번 그립니다. takeSnapshotAsync 가 앞버퍼를 읽는지 뒷버퍼를 읽는지는 expo-gl 구현에 달렸고
            //   기기 없이는 못 정합니다. 한 번 그려 넘기고 한 번 더 그리면 어느 쪽을 읽든 최신 프레임입니다.
            drawOnce();
            glRef.current.endFrameEXP();
            drawOnce();
            glRef.current.flush();

            let bufMean = -1;
            try {
              const g = glRef.current;
              const w = g.drawingBufferWidth, ch = g.drawingBufferHeight;
              const n = 32;
              const px = new Uint8Array(n * n * 4);
              g.readPixels(Math.max(0, (w >> 1) - (n >> 1)), Math.max(0, (ch >> 1) - (n >> 1)),
                           n, n, g.RGBA, g.UNSIGNED_BYTE, px);
              let sum = 0;
              for (let i = 0; i < n * n; i++) {
                sum += 0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2];
              }
              bufMean = sum / (n * n);
            } catch (_) { /* readPixels 를 못 해도 스냅샷은 계속합니다 */ }
            lastBufferMeanRef.current = bufMean;

            // 웹(하네스·expo web): takeSnapshotAsync 가 빈 주소를 돌려주므로 방금 그린 캔버스를 바로 읽습니다(같은 작업 안이라 지워지기 전).
            const webCanvas = Platform.OS === 'web' ? (glRef.current as { canvas?: { toDataURL?: (t: string, q?: number) => string } }).canvas : undefined;
            if (webCanvas?.toDataURL) {
              const dataUri = webCanvas.toDataURL(options.format === 'png' ? 'image/png' : 'image/jpeg', options.compress ?? 0.85);
              if (dataUri && dataUri.length > 64) return dataUri;
            }
            const snapshot = await GLView.takeSnapshotAsync(glRef.current, {
              format: options.format ?? 'jpeg',
              compress: options.compress ?? 0.85,
              ...(dw > 0 && dh > 0 ? { rect: { x: 0, y: 0, width: dw, height: dh } } : {}),
            });
            const uriStr = snapshot
              ? (typeof snapshot.uri === 'string' ? snapshot.uri : snapshot.localUri || '')
              : '';
            if (uriStr) return uriStr;
            lastSnapshotErrorRef.current = '스냅샷이 빈 주소를 돌려줌';
          } catch (e) {
            lastSnapshotErrorRef.current = e instanceof Error ? e.message : String(e);
            console.warn(`[SkyScene3D] takeSnapshot failed (시도 ${attempt + 1}/2):`, e);
          }
        }
        return null;
      } finally {
        isSnapshottingRef.current = false;
      }
    };

    h.takeSnapshot = (options = { format: 'jpeg', compress: 0.85 }) =>
      captureGlSnapshot(() => {
        const composer = composerRef.current;
        if (composer) {
          composer.render(rendererRef.current as unknown as THREE.WebGLRenderer, sceneRef.current!, cameraRef.current!);
        } else if (cameraRef.current && rendererRef.current && sceneRef.current) {
          cameraRef.current.layers.enableAll();
          rendererRef.current.setRenderTarget(null);
          rendererRef.current.render(sceneRef.current, cameraRef.current);
        }
      }, options);

    // 촬영 화면용: 이 장면을 잠깐 다른 시선으로 그려 한 장(primarySky.ts). 그리는 동안 원래 시선·줌을 맡겨 두었다가 되돌립니다.
    // 한 번에 하나씩(미리보기와 셔터가 겹치면 앞 것이 끝난 뒤) — 겹치면 한쪽의 되돌리기가 다른 쪽 시선을 지움.
    let remoteChain: Promise<unknown> = Promise.resolve();
    const renderRemoteOnce: SkyScene3DHandle['renderRemote'] = async (view, opts = {}) => {
      const waitMs = opts.waitMs ?? 3000;
      const wasActive = isActiveRef.current;
      const saved = { az: cameraAzRef.current, el: cameraElevRef.current, fov: fovRef.current, zoom: zoomProgressRef.current };
      remoteViewRef.current = view;
      remoteFramesRef.current = 0;
      zoomProgressRef.current = 0;
      try {
        const t0 = Date.now();
        // 시선을 건 뒤 적어도 REMOTE_SETTLE_FRAMES 프레임은 그리고, 볼륨 하늘이 준비되면 찍습니다.
        // 2026-11-13 예전 3 프레임: 구름은 legacy 시간 누적(4×4 = 16 프레임에 한 바퀴)으로 완성되는데, 시선을 크게 옮긴 직후라
        // 가장자리가 덜 쌓여 점점이 부서지고 테두리가 생겼음(수원 촬영 예측; 웹 재현 3·8 프레임 얼룩, 30 프레임 깨끗).
        for (;;) {
          requestRender(3);
          await new Promise(r => setTimeout(r, 60));
          const ready = h.isVolumetricReady();
          if (remoteFramesRef.current >= REMOTE_SETTLE_FRAMES && ready) break;
          if (Date.now() - t0 > waitMs) {
            // 볼륨 하늘이 준비됐는데 프레임만 덜 쌓였으면 그대로 찍습니다(느린 폰에서 "준비 안 됨" 으로 버리지 않게).
            if (!ready && opts.requireReady !== false) return { uri: null, ready: false, error: null, state: h.getRenderState() };
            break;
          }
        }
        const state = h.getRenderState();
        const uri = await h.takeSnapshot({ format: opts.format ?? 'jpeg', compress: opts.compress ?? 0.85 });
        return { uri, ready: h.isVolumetricReady(), error: uri ? null : lastSnapshotErrorRef.current, state };
      } finally {
        remoteViewRef.current = null;
        cameraAzRef.current = saved.az; cameraElevRef.current = saved.el; zoomProgressRef.current = saved.zoom;
        if (Math.abs(fovRef.current - saved.fov) > 0.01 && cameraRef.current) { fovRef.current = saved.fov; cameraRef.current.fov = saved.fov; cameraRef.current.updateProjectionMatrix(); }
        if (!wasActive && !isActiveRef.current) { isLoopRunningRef.current = false; if (animFrameRef.current) { cancelAnimationFrame(animFrameRef.current); animFrameRef.current = 0; } }
        else requestRender(2);
      }
    };
    h.renderRemote = (view, opts) => {
      const run = remoteChain.then(() => renderRemoteOnce(view, opts));
      remoteChain = run.catch(() => undefined);
      return run;
    };

    let latestLongExpToken = 0;
    let activeLongExpCancel: (() => void) | null = null;

    const runRenderStep = (directive: {
      begin?: boolean;
      captureStep?: { weight: number; fixedBase: boolean };
      pendingResolve?: { gain: number; shadowLift: number; fixedGround: boolean };
    }, registerCancel?: (fn: (() => void) | null) => void) => new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        registerCancel?.(null);
        resolve();
      };
      const timer = setTimeout(() => {
        if (accumDirectiveRef.current?.onDone === done) accumDirectiveRef.current = null;
        done();
      }, 2000);
      registerCancel?.(() => {
        if (accumDirectiveRef.current?.onDone === done) accumDirectiveRef.current = null;
        done();
      });
      accumDirectiveRef.current = { ...directive, onDone: done };
      requestRender(2);
    });

    const renderLongExposureOnce = async (
      view: { az: number; el: number; fov: number; rollDeg?: number },
      opts: LongExposureSimOptions,
      token: number,
    ): Promise<LongExposureSimResult> => {
      const mode = opts.mode;
      const startTimeMs = opts.startTimeMs ?? targetTimeMsRef.current;
      const durationSec = Math.max(10, Math.min(3600, opts.durationSec ?? 300));
      const steps = Math.max(4, Math.min(192, Math.round(opts.steps ?? 20)));
      const exposureGain = opts.exposureGain ?? Number((1 + Math.log2(1 + durationSec / 90) * 0.72).toFixed(2));
      const shadowLift = opts.shadowLift ?? 0.015;
      const starBoost = opts.starBoost ?? 1.25;
      const settleFrames = Math.max(1, Math.min(REMOTE_SETTLE_FRAMES, Math.round(opts.settleFrames ?? REMOTE_SETTLE_FRAMES)));
      const requireReady = opts.requireReady ?? true;
      const waitMs = opts.waitMs ?? 5000;

      const isCancelled = () => token !== latestLongExpToken || !!opts.signal?.aborted;
      const cancelledResult = (): LongExposureSimResult => ({
        uri: null,
        ready: false,
        error: 'aborted',
        mode,
        durationSec,
        steps,
        exposureGain,
        state: null,
      });

      if (isCancelled()) return cancelledResult();

      let cancelCurrentWait: (() => void) | null = null;
      const cancelHook = () => {
        cancelCurrentWait?.();
        cancelCurrentWait = null;
      };
      activeLongExpCancel = cancelHook;
      const onSignalAbort = () => cancelHook();
      opts.signal?.addEventListener('abort', onSignalAbort, { once: true });

      const wasActive = isActiveRef.current;
      const saved = {
        az: cameraAzRef.current,
        el: cameraElevRef.current,
        fov: fovRef.current,
        zoom: zoomProgressRef.current,
      };
      const baseAttitude = {
        yawDeg: view.az,
        pitchDeg: view.el,
        rollDeg: view.rollDeg ?? 0,
      };
      const lat = locationRef.current?.coords?.latitude ?? 37.5;
      const lon = locationRef.current?.coords?.longitude ?? 127.0;
      const startDate = new Date(startTimeMs);

      overrideStartBucketMsRef.current = Math.floor(startTimeMs / 3600000) * 3600000 + 1800000;
      overrideSceneTimeMsRef.current = startTimeMs;
      starBoostOverrideRef.current = starBoost;
      hidePathsForExposureRef.current = true;
      if (celestialPathsRef.current) celestialPathsRef.current.containerGroup.visible = false;
      remoteViewRef.current = { ...view };
      remoteFramesRef.current = 0;
      zoomProgressRef.current = 0;
      sceneDirtyRef.current = true;

      try {
        const t0 = Date.now();
        for (;;) {
          if (isCancelled()) return cancelledResult();
          requestRender(3);
          await new Promise<void>(r => {
            const t = setTimeout(() => { cancelCurrentWait = null; r(); }, 60);
            cancelCurrentWait = () => { clearTimeout(t); cancelCurrentWait = null; r(); };
          });
          if (isCancelled()) return cancelledResult();
          const ready = h.isVolumetricReady();
          if (remoteFramesRef.current >= settleFrames && (ready || !requireReady)) break;
          if (Date.now() - t0 > waitMs) {
            if (requireReady && !ready) {
              return {
                uri: null,
                ready: false,
                error: '볼륨 하늘 준비 시간 초과',
                mode,
                durationSec,
                steps,
                exposureGain,
                state: h.getRenderState(),
              };
            }
            break;
          }
        }

        if (isCancelled()) return cancelledResult();
        if (!composerRef.current) {
          return {
            uri: null,
            ready: false,
            error: 'SceneComposer 준비 안 됨',
            mode,
            durationSec,
            steps,
            exposureGain,
            state: h.getRenderState(),
          };
        }

        const useFixedGround = mode === 'tracked_fixed_ground';
        cityExpCompRef.current = Math.pow(Math.max(1, exposureGain), 0.65) / Math.max(1, exposureGain);
        volRef.current?.setCityTerrainExpScale?.(cityExpCompRef.current);
        volRef.current?.setAccumulating?.(true);
        for (let k = 0; k < steps; k++) {
          if (isCancelled()) return cancelledResult();
          const frac = steps <= 1 ? 0 : k / (steps - 1);
          const tkMs = startTimeMs + frac * durationSec * 1000;
          overrideSceneTimeMsRef.current = tkMs;
          sceneDirtyRef.current = true;
          const skipVol = mode === 'trails' && k > 0 && k < steps - 1 && (k % 3 !== 0);
          longExpSkipVolRef.current = skipVol;
          const needPreviewResolve = k === 0 || (k % 2 === 1) || k === steps - 1;

          if (mode === 'trails') {
            remoteViewRef.current = { ...view };
          } else {
            // 적도의 추적: 기준 시각(startDate)의 하늘 시선·업벡터를 지구 자전에 맞춰 따라갑니다.
            const tracked = computeTrackedAttitudeAt(baseAttitude, startDate, new Date(tkMs), lat, lon);
            remoteViewRef.current = {
              az: tracked.yawDeg,
              el: tracked.pitchDeg,
              fov: view.fov,
              rollDeg: tracked.rollDeg,
            };
          }

          await runRenderStep(
            {
              begin: k === 0,
              captureStep: {
                weight: 1,
                fixedBase: k === 0 && useFixedGround,
              },
              pendingResolve: needPreviewResolve
                ? {
                    gain: exposureGain,
                    shadowLift,
                    fixedGround: useFixedGround,
                  }
                : undefined,
            },
            (fn) => { cancelCurrentWait = fn; },
          );
          activeBatchAccumResolveRef.current = {
            gain: exposureGain,
            shadowLift,
            fixedGround: useFixedGround,
          };
          if (isCancelled()) return cancelledResult();
          opts.onStepProgress?.(k + 1, steps);
          // 매 스텝 뒤 메인/UI 이벤트 루프에 한 프레임 양보해 합성 중 폰 전체가 멈추지 않게 함
          await new Promise<void>(r => {
            const t = setTimeout(() => { cancelCurrentWait = null; r(); }, 18);
            cancelCurrentWait = () => { clearTimeout(t); cancelCurrentWait = null; r(); };
          });
        }

        if (isCancelled()) return cancelledResult();
        const state = h.getRenderState();
        const uri = await captureGlSnapshot(() => {
          if (composerRef.current && rendererRef.current) {
            composerRef.current.resolveAccumulation(
              rendererRef.current as unknown as THREE.WebGLRenderer,
              { exposureGain, shadowLift, useFixedGround },
            );
          }
        }, { format: opts.format ?? 'jpeg', compress: opts.compress ?? 0.9 });

        if (isCancelled()) return cancelledResult();
        return {
          uri,
          ready: true,
          error: uri ? null : lastSnapshotErrorRef.current,
          mode,
          durationSec,
          steps,
          exposureGain,
          state,
        };
      } finally {
        opts.signal?.removeEventListener('abort', onSignalAbort);
        if (activeLongExpCancel === cancelHook) activeLongExpCancel = null;
        cancelCurrentWait = null;
        cityExpCompRef.current = 1;
        volRef.current?.setCityTerrainExpScale?.(1);
        volRef.current?.setAccumulating?.(false);
        longExpSkipVolRef.current = false;
        overrideStartBucketMsRef.current = null;
        accumDirectiveRef.current = null;
        activeBatchAccumResolveRef.current = null;
        composerRef.current?.endAccumulation();
        overrideSceneTimeMsRef.current = null;
        starBoostOverrideRef.current = 1;
        hidePathsForExposureRef.current = false;
        if (celestialPathsRef.current) celestialPathsRef.current.containerGroup.visible = layersRef.current.paths;
        remoteViewRef.current = null;
        sceneDirtyRef.current = true;
        cameraAzRef.current = saved.az;
        cameraElevRef.current = saved.el;
        zoomProgressRef.current = saved.zoom;
        if (Math.abs(fovRef.current - saved.fov) > 0.01 && cameraRef.current) {
          fovRef.current = saved.fov;
          cameraRef.current.fov = saved.fov;
          cameraRef.current.updateProjectionMatrix();
        }
        if (!wasActive && !isActiveRef.current) {
          isLoopRunningRef.current = false;
          if (animFrameRef.current) { cancelAnimationFrame(animFrameRef.current); animFrameRef.current = 0; }
        } else {
          requestRender(3);
        }
      }
    };

    h.cancelLongExposure = () => {
      latestLongExpToken += 1;
      activeLongExpCancel?.();
    };

    h.renderLongExposure = (view, opts) => {
      const token = ++latestLongExpToken;
      // 진행 중이던 이전 장노출 작업을 즉시 중단시켜 큐 대기를 없앱니다.
      activeLongExpCancel?.();
      const run = remoteChain.then(() => renderLongExposureOnce(view, opts, token));
      remoteChain = run.catch(() => undefined);
      return run;
    };
    h.beginLiveAccum = (opts) => {
      liveAccumRef.current = {
        started: false,
        lighten: !!opts?.lighten,
        exposureGain: opts?.exposureGain ?? 1.25,
        shadowLift: opts?.shadowLift ?? 0.012,
      };
      starBoostOverrideRef.current = opts?.starBoost ?? 1.35;
      hidePathsForExposureRef.current = true;
      if (celestialPathsRef.current) celestialPathsRef.current.containerGroup.visible = false;
      volRef.current?.setAccumulating?.(true);
    };
    h.stepLiveAccum = (timeMs) => {
      const live = liveAccumRef.current;
      if (!live) return;
      const begin = !live.started;
      live.started = true;
      overrideSceneTimeMsRef.current = timeMs;
      sceneDirtyRef.current = true;
      accumDirectiveRef.current = {
        begin,
        captureStep: { weight: 1, fixedBase: false, lighten: live.lighten },
        pendingResolve: { gain: live.exposureGain, shadowLift: live.shadowLift, fixedGround: false },
      };
      requestRender(1);
    };
    h.endLiveAccum = () => {
      liveAccumRef.current = null; accumDirectiveRef.current = null; overrideSceneTimeMsRef.current = null;
      starBoostOverrideRef.current = 1; hidePathsForExposureRef.current = false;
      if (celestialPathsRef.current) celestialPathsRef.current.containerGroup.visible = layersRef.current.paths;
      volRef.current?.setAccumulating?.(false); composerRef.current?.endAccumulation();
      sceneDirtyRef.current = true; requestRender(3);
    };
    return h;
  }, [requestRender]);

  return { reaimPickedTarget, applyEye, loadDemForRef };
}
export type C2 = C1 & ReturnType<typeof useSky3D1>;
