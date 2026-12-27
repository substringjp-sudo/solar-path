/**
 * skyScene3DGlVolPrep.tsx — SkyScene3D onContextCreate 의 한 덩어리: 구름 옵션 · 미리 굽기 · 구름 장면 인스턴스 · 하루치 미리 굽기.
 *
 * skyScene3DContext.tsx 의 onContextCreate 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 앞 단계의 이름은 인자 `k` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다(렌더 루프 변수 let 은 `gst` 상자 속성). GL 그림 시험: tools/audit/golden-sky-gl.js.
 */
import { perfMark } from '../../utils/perf/appPerf';
import { Platform } from 'react-native';
import * as THREE from 'three';
import { perfStart, perfEnd, perfLog } from '../../utils/perf/perfTrace';
import { cancelNativeBake } from '../../../modules/native-bake';
import { ensureNightLightsForLocation, getCachedNightLights } from '../../utils/buildings/nightLightsAsset';
import { getPrehydratedCityLightField } from '../../utils/buildings/cityLightMap';
import type { VolumetricOptions, VolumetricScene } from '../../engine';
import { createResolutionGovernor, volumetricStats } from '../../utils/perf/volumetricGovernor';
import { getVolumetricStatus, setVolumetricStatus } from '../../engine';
import { setExposureMeterAdaptive } from '../../engine';
import { setSceneExportProvider } from '../../engine';
import { CLOUD_DIFFUSE_3D_APP, resolveVolumetricCloudEngine } from './SkyScene3DTypes';
import { buildDayPrewarmBuckets, isStartupPrewarmBoost, nextPrewarmBucket } from '../../utils/time/sliderSettle';
import { P_FOV_END, glVisibleForProgress } from '../../utils/navigation/zoomContinuum';
import { getForecastWeather, getInterpolatedWeather, type CloudPathData } from '../../utils/weather/weather';
import { applyTuningUniforms, setSceneCityLight } from '../../utils/weather/atmosphere';
import { DEFAULT_TUNING, getTuning } from '../../utils/weather/skyTuning';
import { useCelestialStore } from '../../store/useCelestialStore';
import { loadVolumetric, loadLiveScene, loadSceneKey } from './skyScene3DShared';
import type { GK2 } from './skyScene3DGlFrame';
import { satCloudSigFor } from '../../utils/weather/satelliteCloudStore';

async function waitQuietMs(ms: number, isAborted: () => boolean, isPaused: () => boolean): Promise<void> {
  let left = ms;
  while (left > 0 && !isAborted()) {
    const step = Math.min(500, left);
    await new Promise(r => setTimeout(r, step));
    if (!isPaused()) left -= step;
  }
}

export function glStage2(k: GK2) {
  const { locationRef, getLightEst, terrainFieldRef, farHorizonFieldRef, layersRef, skySettingsRef, nightLightsRef, zoomProgressRef, exposureScaleRef, lastAppliedTuningRef, lastCityLightValRef, lastVolCityLightRef, lastAppliedExposureScaleRef, volRef, sunRef, groundRef, buildingFieldRef, seaPlaneRef, simRef, renderedTimeMsRef, overrideStartBucketMsRef, volBucketWxRef, weatherRef, metarRef, volPrewarmBakeKeyRef, cameraAzRef, cameraElevRef, camera, metarsRef, volBusyRef, volFailedRef, renderer, gl, volGovRef, volQualityRef, clearVolBakeDebounce, volKeyRef, volHasSceneRef, volPendingRef, volSizeRef, volSettleRef, requestRender, prewarmedDayKeyRef, prewarmCancelRef, isActiveRef, isSlidingRef, lastInteractionEndPerfRef, volInteractingRef } = k;


    const syncTuningAndCityLightUniforms = () => {
      const locNow = locationRef.current;
      const lightEstNow = getLightEst(locNow?.coords?.latitude ?? 37.5, locNow?.coords?.longitude ?? 127.0);
      terrainFieldRef.current?.setFarUrban(lightEstNow ? lightEstNow.pollution : 0);
      const cityLightsEnabled = layersRef.current.cityLights !== false;
      const cityLightNow = !cityLightsEnabled
        ? 0
        : lightEstNow
          ? lightEstNow.pollution
          : Math.max(0, Math.min(1, (6.5 - skySettingsRef.current.starMagLimit) / 3.5));
      // 구름·하늘 도시광 기준은 3등급(1.0)으로 고정하고 실제 세기/분포는 밤 불빛 지도가 정합니다.
      const hasCitySource = Boolean(
        nightLightsRef.current ||
        getPrehydratedCityLightField(locNow?.coords?.latitude ?? 37.5, locNow?.coords?.longitude ?? 127.0),
      );
      const volCityLightNow = cityLightsEnabled && hasCitySource ? 1.0 : 0;
      const tuningNow = getTuning();
      const expScaleNow = zoomProgressRef.current > P_FOV_END ? 1 : exposureScaleRef.current;
      if (
        tuningNow === lastAppliedTuningRef.current &&
        Math.abs(cityLightNow - lastCityLightValRef.current) <= 1e-4 &&
        Math.abs(volCityLightNow - lastVolCityLightRef.current) <= 1e-4 &&
        Math.abs(expScaleNow - lastAppliedExposureScaleRef.current) <= 1e-4
      ) {
        return;
      }
      lastAppliedTuningRef.current = tuningNow;
      lastCityLightValRef.current = cityLightNow;
      lastVolCityLightRef.current = volCityLightNow;
      lastAppliedExposureScaleRef.current = expScaleNow;
      setSceneCityLight(cityLightNow);
      volRef.current?.setCityLight(volCityLightNow);
      volRef.current?.setExposureScale((tuningNow.displayExposure / DEFAULT_TUNING.displayExposure) * expScaleNow);
      const applyExpoUniforms = (uniforms: Record<string, any> | undefined | null) => {
        if (!uniforms) return;
        applyTuningUniforms(uniforms);
        if (uniforms.DISP_EXPO) uniforms.DISP_EXPO.value *= expScaleNow;
      };
      applyExpoUniforms(sunRef.current?.material.uniforms);
      if (groundRef.current) applyExpoUniforms((groundRef.current.material as THREE.ShaderMaterial).uniforms);
      if (terrainFieldRef.current) applyExpoUniforms(terrainFieldRef.current.material.uniforms);
      if (farHorizonFieldRef.current) applyExpoUniforms(farHorizonFieldRef.current.material.uniforms);
      if (buildingFieldRef.current) applyExpoUniforms(buildingFieldRef.current.material.uniforms);
      if (seaPlaneRef.current) applyExpoUniforms(seaPlaneRef.current.material.uniforms);
    };

    const buildVolInitOpts = (s: typeof skySettingsRef.current): Partial<VolumetricOptions> => {
      const isLowSpecInit = (s.pixelArtRows ?? 0) > 0;
      const effBillowInit = isLowSpecInit ? false : (s.volumetricBillow ?? true);
      return {
        cloudEngine: resolveVolumetricCloudEngine(s.volumetricCloudEngine, isLowSpecInit),
        genus: true,
        celestial: false,
        sunBake: (useCelestialStore.getState().sunBakePref ?? 'auto') as boolean | 'auto', distBake: !(Platform.OS === 'web' && typeof window !== 'undefined' && /[?&]distBake=0/.test(window.location.search)), // 구름 분포 지도: 앱 · 웹 모두 켬(웹 ?distBake=0 이면 끔)
        flow: s.volumetricFlow ?? true,
        flowUv: s.volumetricFlowUv ?? true,
        physics: !!s.volumetricPhysics,
        physicsIce: !!s.volumetricPhysics && !!s.volumetricPhysicsIce,
        macro: s.volumetricMacro ?? 1,
        morph: !!s.volumetricMorph,
        billow: effBillowInit,
        cells: !isLowSpecInit,
        edgeRough: isLowSpecInit ? 0 : 0.5,
        temporalUpscale: !isLowSpecInit,
        shadowTemporal: !isLowSpecInit,
        accurateSunBelowDeg: (s.volumetricAccurateSun ?? true) ? 91 : null,
        shadowMinSunDeg: (s.volumetricLowSunShadow ?? true) ? -4 : 12,
        farSun: s.volumetricFarSun ?? true,
        diffuse: (s.volumetricSheetDiffuse ?? true) ? 4 : 0,
        sunLowpass: 1, jitterMode: (isLowSpecInit || Platform.OS === 'web') ? 0 : 1, primaryStepScale: (isLowSpecInit || Platform.OS === 'web') ? 1 : 0.55,
        sunMarch: (effBillowInit ? [6, 90, 1.75] : [4, 280, 2.0]) as [number, number, number],
        clampInscatter: s.volumetricClampInscatter ?? true,
        irradianceLogMu: s.volumetricIrradianceLogMu ?? true,
        cloudAccum: ((s.volumetricRefine ?? true) && !isLowSpecInit) ? 0.25 : 1,
        keepIceShaderLoaded: true,
        cloudDebugView: s.volumetricCloudDebug ?? 0,
        cloudDiffuse3d: (s.volumetricDiffuse3d ?? true) ? CLOUD_DIFFUSE_3D_APP : 0,
      };
    };

    const maybePrewarmVolumetricBake = (
      mod: NonNullable<ReturnType<typeof loadVolumetric>>,
      initOpts: ReturnType<typeof buildVolInitOpts>,
      isLowSpecInit: boolean,
    ) => {
      try {
        const live = loadLiveScene();
        const sceneKeyMod = loadSceneKey();
        if (!live || !sceneKeyMod) return;
        const curLocCoords = locationRef.current?.coords;
        const vLat = curLocCoords?.latitude ?? 37.5, vLon = curLocCoords?.longitude ?? 127.0;
        const vElev = simRef.current?.terrain?.observerElevation ?? curLocCoords?.altitude ?? 50;
        const vDate = new Date(renderedTimeMsRef.current);
        const vPath: CloudPathData[] = simRef.current?.pathData ?? [];
        const vBucketMs = overrideStartBucketMsRef.current ?? (Math.floor(renderedTimeMsRef.current / 3600000) * 3600000 + 1800000);
        if (!volBucketWxRef.current || volBucketWxRef.current.ms !== vBucketMs || volBucketWxRef.current.path !== vPath || volBucketWxRef.current.live !== weatherRef.current) {
          volBucketWxRef.current = { ms: vBucketMs, path: vPath, live: weatherRef.current, wx: vPath.length ? getForecastWeather(vPath, new Date(vBucketMs)) : (weatherRef.current ?? []), seen: vPath.length ? getInterpolatedWeather(vPath, new Date(vBucketMs)) : (weatherRef.current ?? []) };
        }
        const vWx = volBucketWxRef.current.wx;
        const vObs = vWx?.[0] ?? null;
        const seenWx = volBucketWxRef.current.seen, wSample = seenWx[Math.min(4, Math.max(0, seenWx.length - 1))]; // 키는 보정된 둘레를 봄
        const key = sceneKeyMod.effectiveVolSceneKey({
          sceneMs: vBucketMs, lat: vLat, lon: vLon, elevM: vElev,
          metarId: '', path: vPath, metar: metarRef.current, metars: metarsRef.current, obs: vObs, sample: wSample, satSig: satCloudSigFor(vLat, vLon),
        });
        if (key === volPrewarmBakeKeyRef.current) return;
        volPrewarmBakeKeyRef.current = key;
        const vBucketDate = vPath.length ? new Date(vBucketMs) : vDate;
        const bucketWx = vPath.length ? vWx : (weatherRef.current ?? []);
        const built = live.buildLiveScene({
          lat: vLat, lon: vLon, heightM: vElev, date: vBucketDate, pathData: vPath,
          obs: bucketWx[0] ?? vObs, interpolatedWeather: bucketWx.length ? bucketWx : vWx,
          az: cameraAzRef.current, el: cameraElevRef.current, fov: camera.fov, altitudeM: 2,
          metar: metarRef.current, metars: metarsRef.current,
          cloudSpeed: skySettingsRef.current.volumetricCloudSpeed, cloudLife: skySettingsRef.current.volumetricCloudLife, fill: skySettingsRef.current.volumetricFill ?? true,
        });
        void mod.prewarmVolumetricBake(built.input, initOpts, isLowSpecInit);
      } catch { /* 선계산 실패는 본 굽기가 다시 처리 */ }
    };

    const ensureVolumetricInstance = () => {
      if (volRef.current || volBusyRef.current) return;
      const mod = loadVolumetric();
      if (!mod) {
        volFailedRef.current = '볼륨 모듈을 불러오지 못했습니다';
        setVolumetricStatus({ phase: 'failed', error: volFailedRef.current });
        return;
      }
      volBusyRef.current = true;
      setVolumetricStatus({ phase: 'creating', sinceMs: Date.now(), error: null });
      perfMark('GL:볼륨 장면 만들기 요청');
      const tAtmos = Date.now(), volW = gl.drawingBufferWidth, volH = gl.drawingBufferHeight; // 만드는 사이 웹 캔버스가 줄 수 있어(DPR 2→1.5) 만든 크기를 적음
      const s = skySettingsRef.current;
      const isLowSpecInit = (s.pixelArtRows ?? 0) > 0;
      const volInitOpts = buildVolInitOpts(s);
      maybePrewarmVolumetricBake(mod, volInitOpts, isLowSpecInit);
      const harnessVolOpts = (globalThis as unknown as { __volCreateOpts?: (r: THREE.WebGLRenderer) => Promise<Record<string, unknown>> }).__volCreateOpts;
      // 앱에서만: 느린 동기 읽기(expo-gl) 뒤로 측광을 미룸. 하네스(`__volCreateOpts` 가 있는 경우)는 프레임 간격이 결정적이도록 끔.
      setExposureMeterAdaptive(!harnessVolOpts);
      (harnessVolOpts ? harnessVolOpts(renderer as unknown as THREE.WebGLRenderer) : Promise.resolve({}))
        .then(extra => mod.createVolumetricScene(renderer as unknown as THREE.WebGLRenderer, volW, volH, {
          ...volInitOpts,
          ...extra,
        }))
        .then(v => {
          volumetricStats.atmosMs = Date.now() - tAtmos;
          perfLog('Volumetric', 'createScene', volumetricStats.atmosMs);
          volumetricStats.spectral = v.spectral;
          volGovRef.current = createResolutionGovernor(Platform.OS === 'web' ? { maxScale: skySettingsRef.current.volumetricRes ?? 1.0, minScale: 0.5 } : { maxScale: skySettingsRef.current.volumetricRes ?? 0.5 });
          v.setResolutionScale(volGovRef.current.scale);
          v.setStaggeredCompile?.(true);
          volQualityRef.current = '';
          volRef.current = v;
          lastVolCityLightRef.current = -1;
          const curLat = locationRef.current?.coords?.latitude ?? 37.5665;
          const curLon = locationRef.current?.coords?.longitude ?? 126.9780;
          if (nightLightsRef.current) v.setCityMap(nightLightsRef.current);
          else if (!getPrehydratedCityLightField(curLat, curLon)) {
            ensureNightLightsForLocation(curLat, curLon).then(() => {
              if (volRef.current === v && getCachedNightLights()) v.setCityMap(getCachedNightLights());
            });
          }
          clearVolBakeDebounce();
          volBusyRef.current = false; volKeyRef.current = ''; volHasSceneRef.current = false; volPendingRef.current = false;
          volSizeRef.current = `${volW}x${volH}`; volSettleRef.current = 18;
          setVolumetricStatus({ phase: 'running' }); requestRender(3);
          setSceneExportProvider(() => (volRef.current === v ? v.exportJob() : null));
        })
        .catch(e => { volFailedRef.current = '생성: ' + String((e as Error)?.message ?? e); volBusyRef.current = false; setVolumetricStatus({ phase: 'failed', error: volFailedRef.current }); console.warn(`[SkyScene] 볼륨 하늘 생성 실패: ${volFailedRef.current} ${(e as Error)?.stack ?? ''}`); requestRender(2); });
    };

    const startDayPrewarmIfNeeded = (
      live: NonNullable<ReturnType<typeof loadLiveScene>>,
      vol: VolumetricScene,
      vLat: number, vLon: number, vElev: number, vDate: Date, vBucketMs: number,
      vPath: CloudPathData[], effectiveAz: number, effectiveElev: number, altitudeM: number,
    ) => {
      const dayStart = new Date(vDate);
      dayStart.setHours(0, 0, 0, 0);
      const dayStartMs = dayStart.getTime();
      const dayPrewarmKey = `${vLat.toFixed(2)}|${vLon.toFixed(2)}|${Math.round(vElev / 100)}|${dayStartMs}|${(vPath[0] as any)?.time ?? ''}|${vPath.length}|${volQualityRef.current}|${metarRef.current?.icao ?? ''}`;
      if (dayPrewarmKey === prewarmedDayKeyRef.current) return;
      prewarmCancelRef.current?.();
      prewarmedDayKeyRef.current = dayPrewarmKey;
      setVolumetricStatus({ prewarmDone: false });
      let aborted = false;
      prewarmCancelRef.current = () => {
        if (aborted) return;
        aborted = true;
        cancelNativeBake(['weather', 'wave']);
      };
      const hourBuckets = buildDayPrewarmBuckets(dayStartMs, vBucketMs);
      const metarSnap = metarRef.current;
      const metarsSnap = metarsRef.current;
      const fillSnap = skySettingsRef.current.volumetricFill ?? true;
      // 조작(드래그·줌·슬라이드), 시작 로딩, 지형·건물 굽기, 현재 장면 굽기 중에는 프리워밍 일시정지
      const shouldPausePrewarm = () => {
        const st = getVolumetricStatus();
        return (
          isStartupPrewarmBoost() ||
          Boolean(st.demBaking) ||
          Boolean(st.buildingBaking) ||
          !isActiveRef.current || !glVisibleForProgress(zoomProgressRef.current) ||
          useCelestialStore.getState().isGestureBlocked || isSlidingRef.current || volInteractingRef.current ||
          (lastInteractionEndPerfRef.current > 0 && performance.now() - lastInteractionEndPerfRef.current < 2000) || volPendingRef.current
        );
      };
      const focusBucketNow = () => Math.floor(renderedTimeMsRef.current / 3600000) * 3600000 + 1800000;
      const buildBucketInput = (bMs: number) => {
        const bDate = new Date(bMs), bWx = getForecastWeather(vPath, bDate);
        return live.buildLiveScene({
          lat: vLat, lon: vLon, heightM: vElev, date: bDate, pathData: vPath, obs: bWx[0] ?? null, interpolatedWeather: bWx,
          az: effectiveAz, el: effectiveElev, fov: camera.fov, altitudeM, metar: metarSnap, metars: metarsSnap,
          cloudSpeed: skySettingsRef.current.volumetricCloudSpeed, cloudLife: skySettingsRef.current.volumetricCloudLife, fill: fillSnap,
        }).input;
      };
      // 현재 버킷(vBucketMs)은 이미 생성 완료 상태이므로 중복 buildLiveScene·프리워밍 제외
      const nearbyBuckets = hourBuckets.filter((bMs) => bMs !== vBucketMs && Math.abs(bMs - vBucketMs) <= 2 * 3600000);
      const restBuckets = hourBuckets.filter((bMs) => bMs !== vBucketMs && Math.abs(bMs - vBucketMs) > 2 * 3600000);
      (async () => {
        const totalHours = nearbyBuckets.length, readyMs: number[] = [];
        setVolumetricStatus({ prewarm: null, prewarmDone: totalHours === 0 });
        if (totalHours > 0) {
          await waitQuietMs(4000, () => aborted, shouldPausePrewarm);
          if (aborted) return;
          const tPrewarmAll = perfStart('Prewarm', `nearbyPrewarm(buckets=${totalHours})`);
          let bakedCount = 0, reportedActive = false;
          const remaining = nearbyBuckets.slice();
          for (let idx = 0; idx < totalHours; idx++) {
            if (aborted) { perfEnd(tPrewarmAll, `aborted at ${idx}/${totalHours}`); return; }
            while (shouldPausePrewarm() && !aborted) await new Promise(r => setTimeout(r, 120));
            if (aborted) { perfEnd(tPrewarmAll, `aborted at ${idx}/${totalHours}`); return; }
            const bMs = nextPrewarmBucket(remaining, focusBucketNow())!;
            remaining.splice(remaining.indexOf(bMs), 1);
            const input = buildBucketInput(bMs);
            await new Promise(r => setTimeout(r, 32));
            if (aborted) { perfEnd(tPrewarmAll, `aborted before bake ${idx + 1}/${totalHours}`); return; }
            if (!(vol.hasCachedScene?.(input, false) ?? false)) {
              if (!reportedActive) { reportedActive = true; setVolumetricStatus({ prewarm: { active: true, done: idx, total: totalHours, readyMs: readyMs.slice() } }); }
              const tOne = perfStart('Prewarm', `bucket(${idx + 1}/${totalHours})`);
              await vol.prewarmScenesAsync!(
                [input], () => aborted,
                (_d, _t, bucketFrac) => { if (!aborted) setVolumetricStatus({ prewarm: { active: true, done: idx, total: totalHours, bucketProgress: bucketFrac ?? 0, readyMs: readyMs.slice() } }); },
                shouldPausePrewarm, false,
              );
              perfEnd(tOne);
              bakedCount++;
              if (aborted) { perfEnd(tPrewarmAll, `aborted after bake ${idx + 1}/${totalHours}`); return; }
              await new Promise(r => setTimeout(r, 160));
            } else {
              await new Promise(r => setTimeout(r, 48));
            }
            const done = idx + 1;
            readyMs.push(bMs);
            if (reportedActive) setVolumetricStatus({ prewarm: { active: done < totalHours, done, total: totalHours, bucketProgress: 0, readyMs: readyMs.slice() } });
          }
          perfEnd(tPrewarmAll, `baked=${bakedCount}/${totalHours}`);
        }
        if (!aborted) setVolumetricStatus({ prewarm: null, prewarmDone: true });

        // Phase 2: ±2시간 초기 프리워밍 완료 후, 초기 카메라 조작 구간을 피해 15초 유휴 대기 뒤 당일 나머지 시간대를 천천히 굽습니다.
        if (restBuckets.length > 0 && !aborted) {
          const restRemaining = restBuckets.slice();
          const restTotal = restRemaining.length;
          let restDone = 0;
          let restReported = false;
          const pauseBg = () =>
            shouldPausePrewarm() ||
            isSlidingRef.current ||
            (performance.now() - lastInteractionEndPerfRef.current < 3000);
          await waitQuietMs(15_000, () => aborted, pauseBg);
          while (restRemaining.length > 0) {
            if (aborted) return;
            while (pauseBg() && !aborted) await new Promise(r => setTimeout(r, 200));
            if (aborted) return;
            const bMs = nextPrewarmBucket(restRemaining, focusBucketNow());
            if (bMs == null) break;
            restRemaining.splice(restRemaining.indexOf(bMs), 1);
            const input = buildBucketInput(bMs);
            await new Promise(r => setTimeout(r, 0));
            if (aborted) return;
            if (!(vol.hasCachedScene?.(input, false) ?? false)) {
              if (!restReported) {
                restReported = true;
                setVolumetricStatus({ prewarm: { active: true, done: restDone, total: restTotal, bucketProgress: 0, readyMs: readyMs.slice() } });
              }
              await vol.prewarmScenesAsync!(
                [input],
                () => aborted,
                (_d, _t, bucketFrac) => {
                  if (!aborted) {
                    setVolumetricStatus({ prewarm: { active: true, done: restDone, total: restTotal, bucketProgress: bucketFrac ?? 0, readyMs: readyMs.slice() } });
                  }
                },
                pauseBg,
                false,
              );
            }
            if (aborted) return;
            restDone++;
            readyMs.push(bMs);
            if (restReported) {
              setVolumetricStatus({ prewarm: restDone < restTotal ? { active: true, done: restDone, total: restTotal, bucketProgress: 0, readyMs: readyMs.slice() } : null });
            }
            await new Promise(r => setTimeout(r, 450));
          }
          if (!aborted && restReported) setVolumetricStatus({ prewarm: null });
        }
      })().catch(() => {
        if (!aborted) setVolumetricStatus({ prewarm: null, prewarmDone: true });
      });
    };

  return { syncTuningAndCityLightUniforms, buildVolInitOpts, maybePrewarmVolumetricBake, ensureVolumetricInstance, startDayPrewarmIfNeeded };
}
export type GK3 = GK2 & ReturnType<typeof glStage2>;
