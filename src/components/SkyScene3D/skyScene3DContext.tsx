/**
 * skyScene3DContext.tsx — SkyScene3D 의 한 덩어리: GL 문맥 만들기(onContextCreate) — 장면 · 렌더 루프.
 *
 * SkyScene3D.tsx 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 효과 · 훅 호출 순서는 원래와 같고, 앞 단계의 이름은 인자 `c` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다. 렌더 고정 시험: tools/audit/golden-sky-screen.js --real3d (GL 그리기 경로는 못 봄 — tsc 와 글자 그대로 옮김이 보증).
 */


import { useCallback } from 'react';

import { ExpoWebGLRenderingContext } from 'expo-gl';





import { markCameraEvent } from '../../utils/perf/cameraPerfTrace';




import { buildCloudShadowTexture, CLOUD_SHADOW_HALF_M } from '../../utils/weather/cloudShadowMap';




import { syncDemAndSeaUniformsImpl } from './skySurfaceUniforms';
import { type SampledSky } from '../../utils/weather/skyTimeline';
import { representativeTauForObserver } from '../../utils/weather/cloudPresets';
import { LAYER_ALTITUDE_KM, WeatherFan, buildSkyColumns, solveColumnOptics, resolveLayerWinds, elevationGrid, layerMeanCover, PLACEHOLDER_WIND_SPEED_KMH, PLACEHOLDER_WIND_BEARING_DEG, type ColumnOptics } from '../../utils/weather/skyColumn';



import type { C3 } from './skyScene3DSync';
import type { UK0 } from './skyScene3DUpdShared';
import { updStage0, updStage1 } from './skyScene3DUpdBase';
import { updStage2, updStage3 } from './skyScene3DUpdSky';
import type { GK0 } from './skyScene3DGlShared';
import { glStage0 } from './skyScene3DGlSetup';
import { glStage1 } from './skyScene3DGlFrame';
import { glStage2 } from './skyScene3DGlVolPrep';
import { glStage3 } from './skyScene3DGlVolStep';
import { glStage4 } from './skyScene3DGlRender';
import { glStage5 } from './skyScene3DGlLoop';

export function useSky3D3(c: C3) {
  const { cachedSkyMeanRGBRef, cachedHorizonRGBRef, sunAltRef, sunAzRef, volRef, locationRef, simRef, demPatchRef, demMaskPatchRef, weatherRef, metarRef, terrainFieldRef, farHorizonFieldRef, buildingFieldRef, seaPlaneRef, skySettingsRef, cityExpCompRef, lastCityPatchRef, bldCenterRef, farLightLoadingRef, farLightLocKeyRef, farLightAbortRef, farLightTilesRef, farLightCachedDataRef, farLightApplyAtRef, nearBuildingDataRef, farTilesRef, mergedBuildingRef, demSerialRef, volSettleRef, sceneDirtyRef, rendererRef, eyeHeightRef, getCachedCityField, applyCityLights, fullLightMap, applyFarBuildingLights, applyEye, layerWindsNow, requestRender, layersRef, observerWeather, sunRef, lastCloudOpticsRef, isSlidingRef, volDrewRef, location, cloudShadowKeyRef, cloudShadowTexRef, opticsForLayer } = c;
  const syncDemAndSeaUniforms = (args: Parameters<typeof syncDemAndSeaUniformsImpl>[1]) => {
    syncDemAndSeaUniformsImpl({
      cachedSkyMeanRGBRef,
      cachedHorizonRGBRef,
      sunAltRef,
      sunAzRef,
      volRef,
      locationRef,
      simRef,
      demPatchRef,
      demMaskPatchRef,
      weatherRef,
      metarRef,
      terrainFieldRef,
      farHorizonFieldRef,
      buildingFieldRef,
      seaPlaneRef,
      skySettingsRef,
      cityExpCompRef,
      lastCityPatchRef,
      bldCenterRef,
      farLightLoadingRef,
      farLightLocKeyRef,
      farLightAbortRef,
      farLightTilesRef,
      farLightCachedDataRef,
      farLightApplyAtRef,
      nearBuildingDataRef,
      farTilesRef,
      mergedBuildingRef,
      demSerialRef,
      volSettleRef,
      sceneDirtyRef,
      rendererRef,
      eyeHeightRef,
      getCachedCityField,
      applyCityLights,
      fullLightMap,
      applyFarBuildingLights,
      applyEye,
      layerWindsNow,
      requestRender,
    }, args);
  };

  const updateScene = useCallback((evalDate?: Date) => {
    const k0: UK0 = { ...c, syncDemAndSeaUniforms, rebuildCloudsForDate, evalDate };
    const k1 = { ...k0, ...(updStage0(k0)) };
    const k2 = { ...k1, ...(updStage1(k1)) };
    const k3 = { ...k2, ...(updStage2(k2)) };
    updStage3(k3);
  }, [location]);

  const rebuildCloudsForDate = useCallback((targetDate: Date, sampled?: SampledSky | null) => {
    if (volDrewRef.current) {
      if (sunRef.current) {
        const volSunOcc = volRef.current?.surfaceSunTransmittance?.();
        sunRef.current.material.uniforms.uOcclusion.value = layersRef.current.clouds
          ? (volSunOcc?.cloudDirect ?? volSunOcc?.direct ?? 1)
          : 1;
      }
      return;
    }
    let builtSamples;
    let builtOptics: ColumnOptics;
    // 성능 로그(2026-12-01): 시간 바꾼 뒤 이 함수가 ~570 ms — 어느 부분인지.
    const tCld0 = performance.now();
    let tCld1 = tCld0;
    if (sampled) {
      builtSamples = sampled.samples;
      builtOptics = sampled.optics;
    } else {
      const fan = new WeatherFan(weatherRef.current ?? [], 0);
      const obs = fan.observerData();
      const { winds: layerWinds } = resolveLayerWinds(obs);
      const driftMinutes = (targetDate.getTime() / 60000) % 1440;
      builtSamples = buildSkyColumns({
        fan,
        driftMinutes,
        windSpeedKmh: PLACEHOLDER_WIND_SPEED_KMH,
        windBearingDeg: PLACEHOLDER_WIND_BEARING_DEG,
        layerWinds,
      });
      builtOptics = solveColumnOptics(builtSamples, sunAzRef.current, sunAltRef.current, layer =>
        representativeTauForObserver(layer, obs)
      );
    }
    tCld1 = performance.now();

    lastCloudOpticsRef.current = builtOptics;

    // ── 땅에 지는 구름 그림자 지도 ─────────────────────────────────────────
    //
    // 하늘의 구름과 **같은 표본 배열**을 읽습니다 (utils/cloudShadowMap).
    // 따로 만들면 하늘의 구름과 땅의 그늘이 서로 다른 구름을 가리킵니다.
    //
    // 구름·해가 안 바뀌면 다시 굽지 않습니다 — 4,096번 조회라 싸지만
    // 매 프레임 할 일은 아닙니다.
    if (!volDrewRef.current) {
      const obsNow = observerWeather();
      const qAngle = (deg: number) =>
        isSlidingRef.current && volDrewRef.current
          ? (Math.round(deg / 2) * 2).toFixed(1)
          : deg.toFixed(1);
      const key = [
        qAngle(sunAltRef.current), qAngle(sunAzRef.current),
        builtSamples.length, layerMeanCover(builtSamples, 'low').toFixed(3),
        layerMeanCover(builtSamples, 'mid').toFixed(3),
        layerMeanCover(builtSamples, 'high').toFixed(3),
      ].join('|');
      if (key !== cloudShadowKeyRef.current) {
        cloudShadowKeyRef.current = key;
        cloudShadowTexRef.current = buildCloudShadowTexture({
          samples: builtSamples,
          azSteps: 24,
          elevs: elevationGrid(),
          sunAltDeg: sunAltRef.current,
          sunAzDeg: sunAzRef.current,
          tauFor: (layer) => opticsForLayer(layer, obsNow).tau,
        }, cloudShadowTexRef.current);
      }
      markCameraEvent('cldRebuild', `cols+optics=${(tCld1 - tCld0).toFixed(0)},shadowTex=${(performance.now() - tCld1).toFixed(0)}${sampled ? ',sampled' : ''}`);
      for (const h of [terrainFieldRef.current, seaPlaneRef.current]) {
        if (!h) continue;
        const cu = h.material.uniforms;
        if (cu.uCloudShadowTex && cloudShadowTexRef.current) {
          cu.uCloudShadowTex.value = cloudShadowTexRef.current;
          cu.uCloudShadowHalfM.value = CLOUD_SHADOW_HALF_M;
          cu.uCloudShadow.value = layersRef.current.clouds ? 1 : 0;
        }
      }
    } else {
      // 볼륨 하늘이 그릴 때는 CPU 지도를 굽지 않습니다. 실험 플래그가 켜져 있으면 GPU 매크로 운량장에서 대신 굽습니다.
      let gpuShadowNote = 'skip(vol)';
      if (skySettingsRef.current.gpuCloudShadow && volRef.current?.renderGroundCloudShadow) {
        const obsNow = observerWeather();
        const gtex = volRef.current.renderGroundCloudShadow({
          tau: [opticsForLayer('low', obsNow).tau, opticsForLayer('mid', obsNow).tau, opticsForLayer('high', obsNow).tau],
          layerKm: [LAYER_ALTITUDE_KM.low, LAYER_ALTITUDE_KM.mid, LAYER_ALTITUDE_KM.high],
          sunAzDeg: sunAzRef.current,
          sunAltDeg: sunAltRef.current,
          halfM: CLOUD_SHADOW_HALF_M,
        });
        if (gtex) {
          gpuShadowNote = 'gpu';
          for (const h of [terrainFieldRef.current, seaPlaneRef.current]) {
            const cu = h?.material.uniforms;
            if (!cu?.uCloudShadowTex) continue;
            cu.uCloudShadowTex.value = gtex;
            cu.uCloudShadowHalfM.value = CLOUD_SHADOW_HALF_M;
            cu.uCloudShadow.value = layersRef.current.clouds ? 1 : 0;
          }
        }
      }
      markCameraEvent('cldRebuild', `cols+optics=${(tCld1 - tCld0).toFixed(0)},shadowTex=${gpuShadowNote}${sampled ? ',sampled' : ''}`);
    }

    // 태양 원반 차폐
    if (sunRef.current) {
      sunRef.current.material.uniforms.uOcclusion.value = layersRef.current.clouds
        ? builtOptics.sunTransmittance
        : 1;
    }
  }, [location]);

  const onContextCreate = useCallback(async (gl: ExpoWebGLRenderingContext) => {
    const k0: GK0 = { ...c, updateScene, gl };
    const k1 = { ...k0, ...(glStage0(k0)) };
    const k2 = { ...k1, ...(glStage1(k1)) };
    const k3 = { ...k2, ...(glStage2(k2)) };
    const k4 = { ...k3, ...(glStage3(k3)) };
    const k5 = { ...k4, ...(glStage4(k4)) };
    glStage5(k5);
  }, []);


  return { syncDemAndSeaUniforms, updateScene, rebuildCloudsForDate, onContextCreate };
}
export type C4 = C3 & ReturnType<typeof useSky3D3>;
