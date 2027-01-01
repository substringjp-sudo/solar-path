/**
 * skyScene3DGlVolStep.tsx — SkyScene3D onContextCreate 의 한 덩어리: 구름 장면 한 프레임 진행(stepVolumetricScene).
 *
 * skyScene3DContext.tsx 의 onContextCreate 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 앞 단계의 이름은 인자 `k` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다(렌더 루프 변수 let 은 `gst` 상자 속성). GL 그림 시험: tools/audit/golden-sky-gl.js.
 */
import { lightDirKeyOf, terrainPassKeyOf } from '../../engine';
import { perfSpan, perfMark } from '../../utils/perf/appPerf';
import { Platform } from 'react-native';
import * as THREE from 'three';
import { localOffsetM } from '../../utils/terrain/geoMove';
import { VOLUMETRIC_SKY_ENABLED } from '../../engine';
import { perfLog } from '../../utils/perf/perfTrace';
import { markCameraEvent } from '../../utils/perf/cameraPerfTrace';
import { nextNativeBakeGen } from '../../../modules/native-bake';
import { volumetricStats } from '../../utils/perf/volumetricGovernor';
import { setVolumetricStatus } from '../../engine';
import { CLOUD_DIFFUSE_3D_APP, VOL_REFINE_FRAMES, VOL_REFINE_MAX_MS, layerOpticsNote, resolveVolumetricCloudEngine } from './SkyScene3DTypes';
import { evaluateVolDateSync } from '../../utils/time/sliderSettle';
import { type SceneComposerHandle } from '../../engine';
import { P_FOV_END } from '../../utils/navigation/zoomContinuum';
import { getForecastWeather, getInterpolatedWeather, type CloudPathData } from '../../utils/weather/weather';
import { useCelestialStore } from '../../store/useCelestialStore';
import { loadVolumetric, loadLiveScene, loadSceneKey } from './skyScene3DShared';
import { createVolMotionState, recordVolRenderMs, syncVolMotionAndAscent } from './skyScene3DVolMotion';
import { createTimewarpState, invalidateTimewarp, recordTimewarpReference, tryComputeTimewarp } from '../../engine';
import type { GK3 } from './skyScene3DGlVolPrep';
import { satCloudSigFor } from '../../utils/weather/satelliteCloudStore';

export function glStage3(k: GK3) {
  const { remoteViewRef, skySettingsRef, volFailedRef, volBusyRef, volRef, ensureVolumetricInstance, maybePrewarmVolumetricBake, buildVolInitOpts, gl, volSizeRef, volQualityRef, lastVolIsFastRef, volBakeDebounceTimerRef, clearVolBakeDebounce, volBuildSeqRef, volPendingRef, volKeyRef, volGovRef, volSettleRef, locationRef, simRef, renderedTimeMsRef, overrideStartBucketMsRef, volBucketWxRef, weatherRef, metarRef, cameraRollRef, viewCenterOffsetYFracRef, eyeCoords, isSlidingRef, trackingActiveUntilRef, eyeMovingRef, dragInertiaActiveRef, settleFrameRef, divingAnimFrameRef, camera, volBakeDebounceKeyRef, volInteractingRef, lastInteractionEndPerfRef, sceneDirtyRef, metarsRef, lastSlidingVolBuildTimeRef, volSceneOriginRef, lastVolContMinRef, volHasSceneRef, lastVolSceneRef, volViewRef, lastVolDateSyncRef, volFreshRef, lastTargetSyncPerfRef, framesToRenderRef, requestRender, VOL_BAKE_DEBOUNCE_MS, startDayPrewarmIfNeeded, prewarmCancelRef, prewarmedDayKeyRef, overrideSceneTimeMsRef, targetTimeMsRef, driftAnchorRef, volRefineRef, lastVolContWallMsRef, lastRenderTsRef, terrainFieldRef, buildingFieldRef, sunAltRef, sunAzRef, urbanSerialRef, demSerialRef, renderer, scene, seaPlaneRef, volAccumOnRef, zoomProgressRef, rendererRef, longExpSkipVolRef, volRefineStartRef } = k;
  const volMotionState = createVolMotionState(), timewarpState = createTimewarpState();
  let lastVolScrubbing = false;
  let lastSlidingMissKey = '';
  let mobileEyeMoveVolSkip = 0;
    const stepVolumetricScene = (
      now: number,
      composerNow: SceneComposerHandle,
      altitudeM: number,
      effectiveAz: number,
      effectiveElev: number,
      rv: typeof remoteViewRef.current,
    ): { volTex: THREE.Texture | null; timewarpMat: THREE.Matrix3 | null; terrainMrtMs: number; terrainMrtRendered: boolean; volSyncMs: number; volRenderMs: number; isInteractingNow: boolean } => {
      let volTex: THREE.Texture | null = null, timewarpMat: THREE.Matrix3 | null = null;
      let terrainMrtMs = 0, terrainMrtRendered = false, volSyncMs = 0, volRenderMs = 0, isInteractingOut = false;
      const volSet = skySettingsRef.current;
      const volSetting = VOLUMETRIC_SKY_ENABLED;
      if (!volSetting && volFailedRef.current) { volFailedRef.current = null; }
      if (VOLUMETRIC_SKY_ENABLED && !volSetting && !volBusyRef.current) setVolumetricStatus({ phase: 'off', error: null });
      const volWant = volSetting && !volFailedRef.current;
      if (volWant && !volRef.current && !volBusyRef.current) ensureVolumetricInstance();
      if (!volWant || !volRef.current) {
        if (volWant && volBusyRef.current) {
          const mod = loadVolumetric();
          if (mod) maybePrewarmVolumetricBake(mod, buildVolInitOpts(volSet), (volSet.pixelArtRows ?? 0) > 0);
        }
        return { volTex: null, timewarpMat: null, terrainMrtMs: 0, terrainMrtRendered: false, volSyncMs: 0, volRenderMs: 0, isInteractingNow: false };
      }

      const tVolStep0 = performance.now();
      try {
        const vol = volRef.current;
        const live = loadLiveScene();
        const isLowSpec = (volSet.pixelArtRows ?? 0) > 0;
        const q = volSet.volumetricQuality ?? (Platform.OS === 'web' ? 'high' : 'medium');
        const effRes = isLowSpec ? 1.0 : (volSet.volumetricRes ?? (Platform.OS === 'web' ? 1.0 : 0.5));
        // 합성기 내부 캔버스(rtPixel)와 볼륨 하늘·지형 MRT(rtLit/rtDist)를 동일한 축소 해상도(composerNow.renderSize())로 맞춰 1:1 렌더링한 뒤, 최종 패스에서 일괄 지터 확대합니다.
        const volSurfaceScale = isLowSpec ? 1.0 : Math.max(0.25, Math.min(1.0, effRes));
        const toCloudScale = (screenScale: number) => Math.max(0.25, Math.min(1.0, screenScale / volSurfaceScale));
        const volTarget = composerNow.renderSize();
        const szKey = `${volTarget.width}x${volTarget.height}`;
        if (szKey !== volSizeRef.current) {
          vol.setSize(volTarget.width, volTarget.height);
          volSizeRef.current = szKey;
          // postprocessing EffectComposer.setSize 가 공유 renderer 의 크기·뷰포트를 절반 해상도로 덮어쓰므로 즉시 원본 드로잉 버퍼 크기로 복원합니다.
          if (gl.drawingBufferWidth > 0 && gl.drawingBufferHeight > 0) {
            renderer.setSize(gl.drawingBufferWidth, gl.drawingBufferHeight, false);
            renderer.setViewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
            renderer.setScissor(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
            renderer.setScissorTest(false);
          }
        }
        const effBillow = isLowSpec ? false : (volSet.volumetricBillow ?? true);
        const effCells = !isLowSpec;
        const effEdgeRough = isLowSpec ? 0 : 0.5;
        const cloudEngine = resolveVolumetricCloudEngine(volSet.volumetricCloudEngine, isLowSpec);
        const qKey = `${q}|${cloudEngine}|${effRes}|${volSurfaceScale.toFixed(2)}|${isLowSpec ? 1 : 0}|${(volSet.volumetricFlow ?? true) ? 1 : 0}|${(volSet.volumetricFlowUv ?? true) ? 1 : 0}|${volSet.volumetricPhysics ? 1 : 0}|${volSet.volumetricPhysicsIce ? 1 : 0}|${volSet.volumetricMacro ?? 1}|${volSet.volumetricMorph ? 1 : 0}|${effBillow ? 1 : 0}|${volSet.volumetricFill ?? true ? 1 : 0}|${volSet.volumetricAccurateSun ?? true ? 1 : 0}|${volSet.volumetricLowSunShadow ?? true ? 1 : 0}|${volSet.volumetricFarSun ?? true ? 1 : 0}|${volSet.volumetricSheetDiffuse ?? true ? 1 : 0}|${volSet.volumetricClampInscatter ?? true ? 1 : 0}|${volSet.volumetricIrradianceLogMu ?? true ? 1 : 0}|${(volSet.volumetricRefine ?? true) && !isLowSpec ? 1 : 0}|${volSet.volumetricCloudSpeed ?? 1}|${volSet.volumetricCloudLife ?? 1}|${volSet.volumetricCloudDebug ?? 0}|${volSet.volumetricDiffuse3d ?? true ? 1 : 0}|${volSet.cloudEnvTexture ? 1 : 0}`;
        if (qKey !== volQualityRef.current) {
          const prevKey = volQualityRef.current;
          vol.setQuality(q);
          vol.setOptions({
            cloudEngine,
            flow: volSet.volumetricFlow ?? true,
            flowUv: volSet.volumetricFlowUv ?? true,
            physics: !!volSet.volumetricPhysics,
            physicsIce: !!volSet.volumetricPhysics && !!volSet.volumetricPhysicsIce, cloudEnv: !!volSet.cloudEnvTexture,
            macro: volSet.volumetricMacro ?? 1,
            morph: !!volSet.volumetricMorph,
            billow: effBillow,
            cells: effCells,
            edgeRough: effEdgeRough,
            temporalUpscale: !isLowSpec,
            shadowTemporal: !isLowSpec,
            accurateSunBelowDeg: (volSet.volumetricAccurateSun ?? true) ? 91 : null,
            shadowMinSunDeg: (volSet.volumetricLowSunShadow ?? true) ? -4 : 12,
            farSun: volSet.volumetricFarSun ?? true,
            diffuse: (volSet.volumetricSheetDiffuse ?? true) ? 4 : 0,
            sunLowpass: 1,
            jitterMode: (isLowSpec || Platform.OS === 'web') ? 0 : 1,
            primaryStepScale: (isLowSpec || Platform.OS === 'web') ? 1 : 0.55,
            sunMarch: effBillow ? [6, 90, 1.75] : [4, 280, 2.0],
            clampInscatter: volSet.volumetricClampInscatter ?? true,
            irradianceLogMu: volSet.volumetricIrradianceLogMu ?? true,
            cloudAccum: ((volSet.volumetricRefine ?? true) && !isLowSpec) ? 0.32 : 1,
            // 얼음 셰이더는 항상 처음부터 싣습니다(+0.6% 글자). 나중에 얼음 층이 나타나 셰이더가 바뀌면 기기에서 4초대 재컴파일 멈춤이 생김(2026-12-05 실측).
            keepIceShaderLoaded: true,
            cloudDebugView: volSet.volumetricCloudDebug ?? 0,
            cloudDiffuse3d: (volSet.volumetricDiffuse3d ?? true) ? CLOUD_DIFFUSE_3D_APP : 0,
          }, false);
          // 고화질 → 저화질 전환 시에는 기존 구름 타일을 그대로 재사용하고, 저화질 → 고화질로 올릴 때만 S=128 타일이었다면 고해상도(S=256) 재합성을 트리거합니다.
          if (!prevKey || (!isLowSpec && lastVolIsFastRef.current)) {
            if (volBakeDebounceTimerRef.current) {
              clearVolBakeDebounce();
              ++volBuildSeqRef.current;
              volPendingRef.current = false;
            }
            volKeyRef.current = '';
          }
          if (isLowSpec) {
            vol.setResolutionScale(1.0);
          } else {
            const changed = volGovRef.current?.setMax(effRes);
            const targetScreenScale = changed ?? Math.min(effRes, volGovRef.current?.scale ?? effRes);
            vol.setResolutionScale(toCloudScale(targetScreenScale));
          }
          volQualityRef.current = qKey; volSettleRef.current = Math.max(volSettleRef.current, isLowSpec ? 8 : 12);
        }

        const curLocCoords = locationRef.current?.coords;
        const vLat = curLocCoords?.latitude ?? 37.5, vLon = curLocCoords?.longitude ?? 127.0;
        const vElev = simRef.current?.terrain?.observerElevation ?? curLocCoords?.altitude ?? 50;
        const vDate = new Date(renderedTimeMsRef.current);
        // 날짜가 바뀌면 이전 날의 24시간 백그라운드 프리워밍(및 네이티브 굽기)을 즉시 중단합니다.
        const vDayStartMs = new Date(vDate.getFullYear(), vDate.getMonth(), vDate.getDate()).getTime();
        if (prewarmedDayKeyRef.current && !prewarmedDayKeyRef.current.includes(`|${vDayStartMs}|`)) {
          prewarmCancelRef.current?.();
          prewarmedDayKeyRef.current = '';
        }
        const vPath: CloudPathData[] = simRef.current?.pathData ?? [];
        const vBucketMs = overrideStartBucketMsRef.current ?? (Math.floor(renderedTimeMsRef.current / 3600000) * 3600000 + 1800000);
        if (!volBucketWxRef.current || volBucketWxRef.current.ms !== vBucketMs || volBucketWxRef.current.path !== vPath || volBucketWxRef.current.live !== weatherRef.current) {
          volBucketWxRef.current = { ms: vBucketMs, path: vPath, live: weatherRef.current, wx: vPath.length ? getForecastWeather(vPath, new Date(vBucketMs)) : (weatherRef.current ?? []), seen: vPath.length ? getInterpolatedWeather(vPath, new Date(vBucketMs)) : (weatherRef.current ?? []) };
        }
        const vWx = volBucketWxRef.current.wx;
        const vObs = vWx?.[0] ?? null;
        const seenWx = volBucketWxRef.current.seen, wSample = seenWx[Math.min(4, Math.max(0, seenWx.length - 1))]; // 키는 보정된 둘레를 봄
        const key = loadSceneKey()!.effectiveVolSceneKey({
          sceneMs: vBucketMs, lat: vLat, lon: vLon, elevM: vElev,
          metarId: '', path: vPath, metar: metarRef.current, metars: metarsRef.current, obs: vObs, sample: wSample, satSig: satCloudSigFor(vLat, vLon),
        });
        const volRollDeg = rv?.rollDeg ?? cameraRollRef.current ?? 0;
        const volOffY = viewCenterOffsetYFracRef.current;
        const curEyeForKey = eyeCoords();
        const eyeKey = curEyeForKey ? `${curEyeForKey.latitude.toFixed(6)},${curEyeForKey.longitude.toFixed(6)}` : '';
        const nowPerf = performance.now();
        const isSlidingNow = !!isSlidingRef.current;
        const isTrackingActive = nowPerf < trackingActiveUntilRef.current;
        const isInteractingNow = isSlidingNow || isTrackingActive || eyeMovingRef.current || dragInertiaActiveRef.current || useCelestialStore.getState().isGestureBlocked || settleFrameRef.current !== null || divingAnimFrameRef.current !== null || (!rv && zoomProgressRef.current > P_FOV_END);
        isInteractingOut = isInteractingNow;
        const altQuant = altitudeM > 50
          ? Math.round(altitudeM / Math.max(10, altitudeM * (isInteractingNow ? 0.06 : 0.02)))
          : Math.round(altitudeM);
        // 땅이 그리는 발밑 고도 — 하늘 카메라도 같은 값(땅이 없으면 장면 고도).
        const tuEye = terrainFieldRef.current?.mesh.visible ? terrainFieldRef.current.material.uniforms : null;
        const eyeGroundM = tuEye && tuEye.uEyeGroundValid?.value > 0.5 ? Number(tuEye.uEyeGroundElevM.value) : null;
        const viewKey = `${effectiveAz.toFixed(2)}|${effectiveElev.toFixed(2)}|${camera.fov.toFixed(2)}|${altQuant}|${volRollDeg.toFixed(2)}|${volOffY.toFixed(3)}|${eyeKey}|${eyeGroundM == null ? '' : eyeGroundM.toFixed(0)}`;
        const isFast = isLowSpec;
        const volKeyChanged = Boolean(live && key !== volKeyRef.current);
        const debounceKey = `${key}|${isFast ? 1 : 0}`;
        const samePendingDebounce = Boolean(volBakeDebounceTimerRef.current && volBakeDebounceKeyRef.current === debounceKey);

        if (!volKeyChanged && volBakeDebounceTimerRef.current) {
          // 디바운스 도중 기존 적용 장면으로 되돌아오면 대기 중인 굽기 요청을 취소합니다.
          clearVolBakeDebounce();
          ++volBuildSeqRef.current;
          volPendingRef.current = false;
          setVolumetricStatus({ buildingScene: false });
        }

        if (lastVolScrubbing !== isSlidingNow) {
          lastVolScrubbing = isSlidingNow;
          if (!isSlidingNow) lastSlidingMissKey = '';
          vol.setScrubbing?.(isSlidingNow);
        }
        if (volInteractingRef.current !== isInteractingNow) {
          volInteractingRef.current = isInteractingNow;
          markCameraEvent(isInteractingNow ? 'interactOn' : 'interactOff');
          vol.setInteracting?.(isInteractingNow, !isInteractingNow && volKeyChanged);
          composerNow.setInteracting?.(isInteractingNow);
          if (!isInteractingNow) {
            invalidateTimewarp(timewarpState);
            lastInteractionEndPerfRef.current = performance.now();
            sceneDirtyRef.current = true;
            if (!volPendingRef.current && !volKeyChanged) {
              volSettleRef.current = Math.max(volSettleRef.current, 5);
            }
          }
        }
        const skipSlidingMiss =
          isSlidingNow &&
          volHasSceneRef.current &&
          key === lastSlidingMissKey &&
          (nowPerf - lastTargetSyncPerfRef.current < 280 || nowPerf - lastSlidingVolBuildTimeRef.current <= 450);
        if (volKeyChanged && live && !samePendingDebounce && !skipSlidingMiss) {
          // 프리워밍과 같은 시간대 버킷(vBucketMs) 날씨로 구름 타일 캐시를 조회·생성해 분 단위 스크롤에서 불필요한 재계산을 막습니다.
          const vBucketDate = vPath.length ? new Date(vBucketMs) : vDate;
          const bucketWx = vPath.length ? vWx : (weatherRef.current ?? []);
          const built = perfSpan('구름굽기:buildLiveScene', () => live.buildLiveScene({
            lat: vLat, lon: vLon, heightM: vElev, date: vBucketDate, pathData: vPath,
            obs: bucketWx[0] ?? vObs, interpolatedWeather: bucketWx.length ? bucketWx : vWx,
            az: effectiveAz, el: effectiveElev, fov: camera.fov, altitudeM,
            metar: metarRef.current, metars: metarsRef.current, cloudSpeed: skySettingsRef.current.volumetricCloudSpeed, cloudLife: skySettingsRef.current.volumetricCloudLife, fill: skySettingsRef.current.volumetricFill ?? true,
          }));
          const cachedHit = vol.hasCachedScene?.(built.input, isFast) ?? false;
          if (cachedHit) {
            lastSlidingMissKey = '';
            clearVolBakeDebounce();
            ++volBuildSeqRef.current;
            lastSlidingVolBuildTimeRef.current = nowPerf;
            lastVolIsFastRef.current = isFast;
            volKeyRef.current = key;
            volPendingRef.current = false;
            vol.setScene(built.input);
            volSceneOriginRef.current = { latitude: vLat, longitude: vLon };
            lastVolContMinRef.current = null;
            volumetricStats.weatherMs = vol.weatherMs();
            volHasSceneRef.current = true;
            if (!isSlidingNow) setVolumetricStatus({ buildingScene: false, summary: built.summary + layerOpticsNote(built.input.layers, vol.physicsInfo()) });
            else setVolumetricStatus({ buildingScene: false });
            const g = built.genus;
            lastVolSceneRef.current = built.obs ? {
              t: vDate.toISOString(),
              low: Math.round(built.obs.low), mid: Math.round(built.obs.mid), high: Math.round(built.obs.high),
              total: built.obs.total != null ? Math.round(built.obs.total) : undefined,
              genus: g ? `${g.low ?? '-'}/${g.mid ?? '-'}/${g.high ?? '-'}` : '-',
              tau: built.tauDni != null ? Math.round(built.tauDni * 10) / 10 : undefined,
            } : null;
            volViewRef.current = '';
            lastVolDateSyncRef.current.targetMs = null;
            volSettleRef.current = 6;
            volFreshRef.current = false;
          } else if (
            !volHasSceneRef.current ||
            !isSlidingNow ||
            (nowPerf - lastTargetSyncPerfRef.current >= 280 && nowPerf - lastSlidingVolBuildTimeRef.current > 450)
          ) {
            lastSlidingMissKey = '';
            const hadDebounce = volBakeDebounceTimerRef.current !== null;
            clearVolBakeDebounce();
            // 직전 비동기 굽기가 아직 적용 전 진행 중이었다면 키를 비우고 바로 취소 신호를 보냅니다.
            if (!hadDebounce && volPendingRef.current) {
              volKeyRef.current = '';
            }
            vol.cancelAsync?.();
            const isFirstCloudScene = !volHasSceneRef.current;
            if (isFirstCloudScene) {
              perfSpan('구름굽기:첫 setScene(빈 층)', () => vol.setScene({ ...built.input, layers: [], macro: undefined }));
              volSceneOriginRef.current = { latitude: vLat, longitude: vLon };
              volHasSceneRef.current = true;
              volViewRef.current = '';
              lastVolDateSyncRef.current.targetMs = null;
            }
            lastSlidingVolBuildTimeRef.current = nowPerf;
            lastVolIsFastRef.current = isFast;
            volPendingRef.current = true;
            volSettleRef.current = 0;
            // 이미 구름 장면이 화면에 그려져 있을 때(!isFirstCloudScene)는 이전 구름을 유지한 채 슬라이스 비동기로 교체하므로
            // 전체 화면 차단 오버레이(buildingScene)를 띄우지 않습니다.
            if (isFirstCloudScene) {
              setVolumetricStatus({ buildingScene: true, sceneProgress: 0.04 });
            }
            if (framesToRenderRef.current > 1) framesToRenderRef.current = 1;
            const myBuildSeq = ++volBuildSeqRef.current;
            volBakeDebounceKeyRef.current = debounceKey;
            const debounceDelayMs = isFirstCloudScene ? 0 : VOL_BAKE_DEBOUNCE_MS;
            volBakeDebounceTimerRef.current = setTimeout(() => {
              volBakeDebounceTimerRef.current = null;
              volBakeDebounceKeyRef.current = '';
              if (volBuildSeqRef.current !== myBuildSeq || volRef.current !== vol) return;
              volKeyRef.current = key;
              const tW = Date.now();
              const asyncSliceMs = isFirstCloudScene ? 12 : (isSlidingRef.current ? 4 : 10);
              const nativeGen = nextNativeBakeGen(['weather', 'wave']);
              vol.setSceneAsync(built.input, isFast, asyncSliceMs, frac => {
                if (volBuildSeqRef.current === myBuildSeq && isFirstCloudScene) {
                  setVolumetricStatus({ sceneProgress: frac });
                }
              }, nativeGen).then(applied => {
                if (volBuildSeqRef.current !== myBuildSeq) return;
                perfLog('Volumetric', isFirstCloudScene ? 'firstBake' : 'sceneBake', Date.now() - tW, `applied=${applied}, fast=${isFast}`);
                volPendingRef.current = false;
                volumetricStats.weatherMs = vol.weatherMs();
                if (applied) {
                  volHasSceneRef.current = true;
                  volSceneOriginRef.current = { latitude: vLat, longitude: vLon };
                  lastVolContMinRef.current = null;
                  setVolumetricStatus({ buildingScene: false, sceneProgress: 1, summary: built.summary + layerOpticsNote(built.input.layers, vol.physicsInfo()) });
                  const g = built.genus;
                  lastVolSceneRef.current = built.obs ? {
                    t: vDate.toISOString(),
                    low: Math.round(built.obs.low), mid: Math.round(built.obs.mid), high: Math.round(built.obs.high),
                    total: built.obs.total != null ? Math.round(built.obs.total) : undefined,
                    genus: g ? `${g.low ?? '-'}/${g.mid ?? '-'}/${g.high ?? '-'}` : '-',
                    tau: built.tauDni != null ? Math.round(built.tauDni * 10) / 10 : undefined,
                  } : null;
                  invalidateTimewarp(timewarpState);
                  volViewRef.current = '';
                  lastVolDateSyncRef.current.targetMs = null;
                  volSettleRef.current = 6;
                  volFreshRef.current = false;
                } else if (volKeyRef.current === key) {
                  volKeyRef.current = '';
                  setVolumetricStatus({ buildingScene: false });
                } else {
                  setVolumetricStatus({ buildingScene: false });
                }
                if (__DEV__ && Date.now() - tW > 50) console.log(`[SkyScene] 볼륨 층 ${applied ? '바꿈' : '버림'} ${Date.now() - tW}ms`);
                requestRender(3);
              }).catch(e => {
                if (volBuildSeqRef.current !== myBuildSeq) return;
                volPendingRef.current = false;
                if (volKeyRef.current === key) volKeyRef.current = '';
                volFailedRef.current = '층: ' + String((e as Error)?.message ?? e);
                setVolumetricStatus({ phase: 'failed', buildingScene: false, error: volFailedRef.current });
                console.warn('[SkyScene] 볼륨 층 생성 실패:', (e as Error)?.stack ?? e); requestRender(2);
              });
            }, debounceDelayMs);
          } else {
            if (isSlidingNow) lastSlidingMissKey = key;
            if (volBakeDebounceTimerRef.current) {
              clearVolBakeDebounce();
              ++volBuildSeqRef.current;
              volPendingRef.current = false;
              setVolumetricStatus({ buildingScene: false });
            }
          }
        }
        // 날짜·시간 슬라이딩 중에는 중간 날짜의 백그라운드 프리워밍을 시작하지 않고, 손을 뗀 뒤 확정된 날만 굽습니다 — 저화질(도트) 모드에서는 24시간 백그라운드 사전 합성을 생략합니다.
        if (!isLowSpec && !isSlidingNow && live && volHasSceneRef.current && !volPendingRef.current && vPath.length > 0 && vol.prewarmScenesAsync) {
          startDayPrewarmIfNeeded(live, vol, vLat, vLon, vElev, vDate, vBucketMs, vPath, effectiveAz, effectiveElev, altitudeM);
        }
        // 프리워밍이 아예 돌지 않는 환경(저화질 · 날씨 없음 · 프리워밍 미지원)은 시작 로딩이 영원히 기다리지 않게 "끝남"으로 표시.
        if (live && volHasSceneRef.current && !volPendingRef.current && (isLowSpec || vPath.length === 0 || !vol.prewarmScenesAsync)) {
          setVolumetricStatus({ prewarmDone: true });
        }
        if (volHasSceneRef.current) {
          const nowWall = Date.now();
          const vMs = vDate.getTime();
          const overrideMs = overrideSceneTimeMsRef.current;
          const syncDecision = evaluateVolDateSync({
            targetMs: overrideMs ?? targetTimeMsRef.current,
            overrideActive: overrideMs !== null,
            renderedMs: vMs,
            nowWall,
            lastSync: lastVolDateSyncRef.current,
            driftAnchor: driftAnchorRef.current,
            volPending: volPendingRef.current,
            isInteracting: isInteractingNow,
            // 다듬기 중에도 바람 드리프트를 미룸 — 그리는 동안 구름이 흐르면 누적이 흐르는 그림을 섞어 일렁임.
            volSettleRemaining: volSettleRef.current + volRefineRef.current,
            isLiveClock: !useCelestialStore.getState().isTimeMachineEnabled && Math.abs(targetTimeMsRef.current - nowWall) <= 60_000,
          });
          driftAnchorRef.current = syncDecision.nextAnchor;
          lastVolDateSyncRef.current = syncDecision.nextLastSync;
          const curMin = Math.floor(vMs / 60000);
          const contThrottleOk = !isInteractingNow || (isSlidingNow && nowPerf - lastVolContWallMsRef.current >= 250);
          if (live && !volPendingRef.current && vol.updateContinuousScene && lastVolContMinRef.current !== curMin && contThrottleOk) {
            lastVolContMinRef.current = curMin;
            lastVolContWallMsRef.current = nowPerf;
            const contWx = vPath.length ? getForecastWeather(vPath, vDate) : (weatherRef.current ?? []);
            if (contWx.length > 0) {
              const tCont0 = performance.now();
              const contBuilt = live.buildLiveScene({
                lat: vLat, lon: vLon, heightM: vElev, date: vDate, pathData: vPath,
                obs: contWx[0] ?? null, interpolatedWeather: contWx,
                az: effectiveAz, el: effectiveElev, fov: camera.fov, altitudeM,
                metar: metarRef.current, metars: metarsRef.current, cloudSpeed: skySettingsRef.current.volumetricCloudSpeed, cloudLife: skySettingsRef.current.volumetricCloudLife, fill: skySettingsRef.current.volumetricFill ?? true,
              });
              const tCont1 = performance.now();
              vol.updateContinuousScene(contBuilt.input);
              markCameraEvent('volCont', `build=${(tCont1 - tCont0).toFixed(0)},update=${(performance.now() - tCont1).toFixed(0)}`);
              if (!isSlidingNow) setVolumetricStatus({ summary: contBuilt.summary + layerOpticsNote(contBuilt.input.layers, vol.physicsInfo()) });
            }
          }
          if (syncDecision.shouldCallSetDate) {
            const tDate0 = performance.now();
            vol.setDate(vDate, syncDecision.driftSec);
            markCameraEvent('volDate', (performance.now() - tDate0).toFixed(0));
          }
          if (syncDecision.shouldResetSettle) volSettleRef.current = Math.max(volSettleRef.current, 6);
          const intervalMs = lastRenderTsRef.current > 0 ? now - lastRenderTsRef.current : 0;
          const dtSec = intervalMs > 0 ? Math.min(0.1, Math.max(0.001, intervalMs / 1000)) : 1 / 60;
          const gov = volGovRef.current;
          const isContinuousFrame = isInteractingNow || volSettleRef.current > 0 || volRefineRef.current > 0;
          const wasRecentFrame = intervalMs > 0 && intervalMs < 5000;
          if (gov && !isLowSpec && (volSet.volumetricAutoRes ?? true) && isContinuousFrame && !vol.cloudsWaiting?.() && !vol.surfaceWaiting?.()) {
            const next = gov.sample(intervalMs, true);
            if (next != null) {
              markCameraEvent('resScaleChange', next.toFixed(2));
              vol.setResolutionScale(toCloudScale(next));
              volSettleRef.current = Math.max(volSettleRef.current, 6);
            }
          }
          volumetricStats.frameMs = gov?.emaMs ?? 0;
          volumetricStats.resScale = Math.min(1, vol.resolutionScale() * volSurfaceScale);
          volumetricStats.quality = q;

          const lastOutTex = vol.getLastOutputTexture?.() ?? null;
          const canWarp = Platform.OS !== 'web' && !!lastOutTex && !rv && !isLowSpec && !isSlidingNow && !eyeMovingRef.current && !syncDecision.shouldCallSetDate && !longExpSkipVolRef.current && overrideSceneTimeMsRef.current === null && zoomProgressRef.current <= P_FOV_END;
          timewarpMat = tryComputeTimewarp(timewarpState, camera, { nowMs: now, az: effectiveAz, el: effectiveElev, fov: camera.fov, altM: altitudeM, eyeKey, volKey: key, isInteracting: isInteractingNow, motion: volMotionState.motion, canWarp });
          if (timewarpMat && lastOutTex) {
            volTex = lastOutTex;
            if (framesToRenderRef.current < 2) framesToRenderRef.current = 2;
          } else {
          const terrainOn = !!terrainFieldRef.current?.mesh.visible, buildingsOn = !!buildingFieldRef.current?.mesh.visible, anyTerrainOn = terrainOn || buildingsOn;
          const qSunStep = Platform.OS === 'web' ? (isSlidingNow ? 4 : 20) : (isSlidingNow ? (1 / 1.5) : (isInteractingNow ? 4 : 20));
          const lightDirKey = lightDirKeyOf(sunAltRef.current, sunAzRef.current, qSunStep, terrainFieldRef.current, buildingFieldRef.current);
          const terrainPassKey = terrainPassKeyOf({ viewKey, lightDirKey, terrain: terrainFieldRef.current, building: buildingFieldRef.current, urbanSerial: urbanSerialRef.current, demSerial: demSerialRef.current });
          composerNow.setTerrainScale?.(Platform.OS !== 'web' && eyeMovingRef.current ? 0.65 : 1.0);
          composerNow.setTerrainLit(true);
          const tTer0 = performance.now();
          terrainMrtRendered = composerNow.prepareTerrainDistance(renderer as unknown as THREE.WebGLRenderer, scene, camera, terrainPassKey);
          terrainMrtMs = performance.now() - tTer0;
          const ridge = terrainOn ? terrainFieldRef.current!.sunRidge() : null;
          vol.setTerrainDistance(anyTerrainOn ? composerNow.terrainDistanceTexture() : null, anyTerrainOn ? composerNow.terrainLitTexture() : null, ridge?.valid ? ridge.texture : null, (seaPlaneRef.current?.material.uniforms.uSlopeVar?.value as number | undefined) ?? 0.03, anyTerrainOn ? composerNow.terrainLit2Texture() : null);
          const demPatch = terrainOn ? (terrainFieldRef.current?.demFarPatch?.() ?? null) : null;
          vol.setTerrainDemPatch?.(demPatch, demSerialRef.current);
          vol.setWaterWind?.(undefined, undefined, undefined, (now * 0.001) % 3600);
          vol.setEyeGround?.(eyeGroundM);
          if (viewKey !== volViewRef.current) {
            const volHere = volSceneOriginRef.current ?? locationRef.current?.coords;
            const rawEyeOff = curEyeForKey && volHere ? localOffsetM(volHere, curEyeForKey.latitude, curEyeForKey.longitude) : { eastM: 0, northM: 0 };
            const farFromOrigin = Math.hypot(rawEyeOff.eastM, rawEyeOff.northM) > 30_000;
            vol.setEyeOffset?.(farFromOrigin ? 0 : rawEyeOff.northM, farFromOrigin ? 0 : rawEyeOff.eastM);
            vol.setView(effectiveAz, effectiveElev, camera.fov, altitudeM, volRollDeg, volOffY);
            volViewRef.current = viewKey;
            if (overrideSceneTimeMsRef.current === null && !volPendingRef.current) volSettleRef.current = Math.max(volSettleRef.current, isInteractingNow ? 4 : 5);
          }
          const accumWant = volRefineRef.current > 0 && volSettleRef.current === 0 && !isInteractingNow && !isSlidingNow && (skySettingsRef.current.volumetricRefine ?? true) && (skySettingsRef.current.pixelArtRows ?? 0) <= 0;
          if (accumWant !== volAccumOnRef.current) { volAccumOnRef.current = accumWant; vol.setCloudAccumActive?.(accumWant); }
          vol.setGroundGrain?.(isLowSpec ? -1 : (skySettingsRef.current.volumetricGroundGrain ?? (Platform.OS === 'web' ? 0 : 1)));
          vol.setExposureMode?.(skySettingsRef.current.sandboxManualExposure && !skySettingsRef.current.sandboxAutoMeter && zoomProgressRef.current <= P_FOV_END ? 'table' : (skySettingsRef.current.volumetricExposureMode ?? 'metered'), skySettingsRef.current.sandboxExposureEv ?? 0);
          if (syncVolMotionAndAscent(vol, volMotionState, { az: effectiveAz, el: effectiveElev, fov: camera.fov, dtSec, isAscending: !rv && zoomProgressRef.current > P_FOV_END, isEyeMoving: eyeMovingRef.current, isLowSpec, userMaxRes: effRes, isInteracting: isInteractingNow || isSlidingNow, isSettled: !volPendingRef.current, autoRes: volSet.volumetricAutoRes ?? true, cloudCover: Math.max(vol.airShade(), (lastVolSceneRef.current?.total ?? 0) / 100), gov, surfaceScale: volSurfaceScale })) { invalidateTimewarp(timewarpState); volSettleRef.current = Math.max(volSettleRef.current, 6); }
          const rInfo = rendererRef.current?.info as { programs?: { id: number }[]; memory?: { textures: number } } | undefined;
          const maxProgId = () => (rInfo?.programs ?? []).reduce((m, p) => Math.max(m, p.id ?? 0), 0);
          const progs0 = maxProgId(), texs0 = rInfo?.memory?.textures ?? 0;
          const tVolTex0 = performance.now();
          const cachedVolTex = (longExpSkipVolRef.current || ((k.gst.precipitationField?.isActive() || k.gst.toyboxField?.isActive()) && framesToRenderRef.current === 0 && !isInteractingNow && !isSlidingNow && volSettleRef.current === 0 && volRefineRef.current === 0 && !volPendingRef.current && !syncDecision.shouldCallSetDate)) ? vol.getLastOutputTexture?.() ?? null : null;
          // 모바일 지상/비행 이동 중에는 볼륨 구름 레이마칭을 3프레임마다 1회만 수행하고 중간 2프레임은 직전 구름 텍스처를 재사용해 GPU 큐 밀림 방지
          const reuseVolDuringMove =
            Platform.OS !== 'web' &&
            eyeMovingRef.current &&
            !cachedVolTex &&
            !!lastOutTex &&
            !syncDecision.shouldCallSetDate &&
            (++mobileEyeMoveVolSkip % 3 !== 0);
          if (!eyeMovingRef.current) mobileEyeMoveVolSkip = 0;
          volTex = cachedVolTex ?? (reuseVolDuringMove ? lastOutTex : vol.renderToTexture(dtSec));
          if (vol.cloudsWaiting?.() || vol.surfaceWaiting?.()) volSettleRef.current = Math.max(volSettleRef.current, 6);   // 표면 · 구름이 얹힌 뒤 정착 · 다듬기까지 이어지게
          if (volTex && !cachedVolTex) recordTimewarpReference(timewarpState, camera, { nowMs: now, az: effectiveAz, el: effectiveElev, fov: camera.fov, altM: altitudeM, eyeKey, volKey: key });
          volRenderMs = performance.now() - tVolTex0;
          const dP = rInfo ? maxProgId() - progs0 : 0;
          // expo-gl 비동기 제출 특성상 volRenderMs는 2~4ms로만 잡히므로 모션 추적에는 프레임 간격을 반영하되,
          // GPU 안전장치(resolutionScale 강등)는 실제 GPU 렌더 시간(volRenderMs) 기준으로만 동작시켜 JS 지터로 0.25× 고정을 막습니다.
          const effectiveVolMs = (isContinuousFrame && wasRecentFrame) ? Math.max(volRenderMs, intervalMs) : volRenderMs;
          recordVolRenderMs(volMotionState, effectiveVolMs, dP !== 0);
          const dT = rInfo ? (rInfo.memory?.textures ?? 0) - texs0 : 0;
          if (dP !== 0) markCameraEvent('volCompile', String(dP));
          if (volRenderMs >= 300 || dP !== 0) perfMark('볼륨렌더', { ms: Math.round(volRenderMs), 새셰이더: dP, 새텍스처: dT, 프로그램수: rInfo?.programs?.length ?? -1, 해상도: volGovRef.current?.scale });
          if (dT !== 0) markCameraEvent('volTexAlloc', String(dT));
          if (gov && !isLowSpec && dP === 0 && volRenderMs >= 250) {
            const guard = gov.reportRenderMs(volRenderMs);
            if (guard.scale != null && (volSet.volumetricAutoRes ?? true)) {
              markCameraEvent('resScaleChange', `guard:${guard.scale.toFixed(2)}`);
              vol.setResolutionScale(toCloudScale(guard.scale));
              volSettleRef.current = Math.max(volSettleRef.current, 6);
            }
            if (guard.guardChanged) {
              markCameraEvent('gpuGuard', `${guard.guardLevel}(${effectiveVolMs.toFixed(0)}ms)`);
              vol.setGpuGuardLevel?.(guard.guardLevel);
            }
            volumetricStats.gpuGuard = guard.guardLevel;
            volumetricStats.resScale = Math.min(1, vol.resolutionScale() * volSurfaceScale);
          }
          if (volSettleRef.current > 0) {
            volSettleRef.current--;
            // 도트 모드(저화질)도 다듬기: 정착 18 프레임에서 멈추면 표본 잡음이 굳어 자글거림(2026-12-02 사용자). 도트 버퍼(384 줄)라 프레임이 쌈 — 상한 2.5 초 그대로.
            if (volSettleRef.current === 0 && (skySettingsRef.current.volumetricRefine ?? true)) { volRefineRef.current = VOL_REFINE_FRAMES; volRefineStartRef.current = performance.now(); }
            if (framesToRenderRef.current < 2) framesToRenderRef.current = 2;
          } else if (volRefineRef.current > 0 && (isInteractingNow || isSlidingNow || performance.now() - volRefineStartRef.current > VOL_REFINE_MAX_MS)) {
            volRefineRef.current = 0;   // 손을 대거나 시간 상한을 넘기면 다듬기를 끝냄(느린 기기에서 오래 붙잡지 않게)
          } else if (volRefineRef.current > 0) {
            volRefineRef.current--;
            if (framesToRenderRef.current < 2) framesToRenderRef.current = 2;
          }
          }
        }
      } catch (e) {
        volTex = null;
        volFailedRef.current = '프레임: ' + String((e as Error)?.message ?? e);
        setVolumetricStatus({ phase: 'failed', error: volFailedRef.current });
        try { volRef.current?.dispose(); } catch { /* 이미 망가진 장면 */ }
        volRef.current = null;
        volHasSceneRef.current = false;
        volPendingRef.current = false;
        console.warn('[SkyScene] 볼륨 하늘 프레임 실패:', (e as Error)?.stack ?? e);
      }
      volSyncMs = Math.max(0, performance.now() - tVolStep0 - terrainMrtMs - volRenderMs);
      return { volTex, timewarpMat, terrainMrtMs, terrainMrtRendered, volSyncMs, volRenderMs, isInteractingNow: isInteractingOut };
    };

  return { stepVolumetricScene };
}
export type GK4 = GK3 & ReturnType<typeof glStage3>;
