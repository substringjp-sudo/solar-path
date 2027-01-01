/**
 * skyScene3DGlRender.tsx — SkyScene3D onContextCreate 의 한 덩어리: 합성기 그리기 · 하늘 글자 갱신.
 *
 * skyScene3DContext.tsx 의 onContextCreate 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 앞 단계의 이름은 인자 `k` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다(렌더 루프 변수 let 은 `gst` 상자 속성). GL 그림 시험: tools/audit/golden-sky-gl.js.
 */
import { Platform } from 'react-native';
import * as THREE from 'three';
import { VOLUMETRIC_SKY_ENABLED, projectCelestialScreenLabels } from '../../engine';
import { setSunCloudAlpha } from '../../engine';
import { markCameraEvent } from '../../utils/perf/cameraPerfTrace';
import { setMoonCloudAlpha } from '../../engine';
import { type SceneComposerHandle } from '../../engine';
import { P_FOV_END } from '../../utils/navigation/zoomContinuum';
import { localOffsetM } from '../../utils/terrain/geoMove';
import { useCelestialStore } from '../../store/useCelestialStore';
import type { GK4 } from './skyScene3DGlVolStep';

export function glStage4(k: GK4) {
  const { sunRef, moonRef, skySettingsRef, volRef, terrainFieldRef, farHorizonFieldRef, buildingFieldRef, seaPlaneRef, volDrewRef, volFreshRef, accumDirectiveRef, renderer, scene, camera, liveAccumRef, activeBatchAccumResolveRef, isSceneReadyRef, pixelRatioRef, layoutSizeRef, sceneWidthRef, gl, viewSizeRef, sunEdgeRef, compassRulerRef, bottomInsetRef, sunAltRef, sunAzRef, cameraAzRef, cameraElevRef, cameraRollRef, viewCenterOffsetYFracRef, toyboxModeRef, hideHudOverlayRef, layersRef, zoomProgressRef, remoteViewRef, lastLabelUpdateMsRef, sunDiscRadiusDegRef, eyeHeightRef, simRef, equToHorizonRef, pickedTargetRef, previewTargetRef, pickedViewRef, eyeGroundElevRef, setPickedOutlineCam, prevLabelsRef, setCelestialLabels, observerWeather, groundYRef, lastCityLightValRef, eyeMovingRef, eyeCoords, locationRef, gst } = k;
  let lastOutlineSyncMs = 0;


    const renderFrameWithComposer = (composerNow: SceneComposerHandle, dw: number, dh: number, volTex: THREE.Texture | null, timewarpMat: THREE.Matrix3 | null = null) => {
      const surfaceByVol = Boolean(volTex) && !volRef.current?.surfaceWaiting?.();
      composerNow.setExternalSky(volTex);
      composerNow.setExternalSkyTimewarp?.(volTex ? timewarpMat : null);
      if (sunRef.current) setSunCloudAlpha(sunRef.current, volTex);
      if (moonRef.current) setMoonCloudAlpha(moonRef.current, volTex);
      composerNow.setTerrainLit(surfaceByVol);
      composerNow.setAntiAlias(Boolean(skySettingsRef.current.volumetricAntiAlias));
      const volFogExtKm = volTex ? (volRef.current?.surfaceFogExtinctionKm?.() ?? 0) : 0;
      const isLowSpecNow = (skySettingsRef.current.pixelArtRows ?? 0) > 0;
      const effResNow = isLowSpecNow ? 1.0 : (skySettingsRef.current.volumetricRes ?? (Platform.OS === 'web' ? 1.0 : 0.5));
      // 축소 캔버스(effResNow < 1)에서는 PIXEL_COPY_FRAG 가 전체 씬에 단일 비주기 지터를 적용하므로
      // 지형·건물·불빛 셰이더의 이중 셀 양자화(uGroundGrain)를 꺼서 다중 격자 간섭을 막습니다.
      const isScaledCanvasNow = !isLowSpecNow && effResNow < 0.995;
      const grainOnNow = volTex && !isLowSpecNow && !isScaledCanvasNow && (skySettingsRef.current.volumetricGroundGrain ?? (Platform.OS === 'web' ? 0 : 1)) > 0 ? 1 : 0;
      const grainCellNow = volTex ? Math.max(1.0, (gl.drawingBufferHeight * effResNow) / 480) : 1;
      for (const h of [terrainFieldRef.current, farHorizonFieldRef.current, buildingFieldRef.current, seaPlaneRef.current]) {
        if (!h) continue;
        h.material.colorWrite = !surfaceByVol;
        if (h.material.uniforms.uDepthOnly) h.material.uniforms.uDepthOnly.value = surfaceByVol ? 1 : 0;
        if (h.material.uniforms.uFogExtKm) h.material.uniforms.uFogExtKm.value = volFogExtKm;
        if (h.material.uniforms.uGroundGrain) h.material.uniforms.uGroundGrain.value = grainOnNow;
        if (h.material.uniforms.uGroundGrainCell) h.material.uniforms.uGroundGrainCell.value = grainCellNow;
      }
      if (terrainFieldRef.current) (terrainFieldRef.current.canopy.mesh.material as THREE.ShaderMaterial).colorWrite = !surfaceByVol;
      if (buildingFieldRef.current) {
        (buildingFieldRef.current.farLightSilhouettes.material as THREE.ShaderMaterial).colorWrite = !surfaceByVol;
        const bU = buildingFieldRef.current.material.uniforms;
        if (bU.uTerrainDistTex) {
          const distTex = volTex ? composerNow.terrainDistanceTexture() : null;
          bU.uTerrainDistTex.value = distTex;
          bU.uTerrainDistOn.value = distTex ? 1 : 0;
          const rs = composerNow.renderSize();
          (bU.uTerrainDistRes.value as THREE.Vector2).set(Math.max(1, rs.width), Math.max(1, rs.height));
          bU.uTerrainDistTimewarpOn.value = distTex && timewarpMat ? 1 : 0;
          if (timewarpMat) (bU.uTerrainDistTimewarpH.value as THREE.Matrix3).copy(timewarpMat);
        }
      }
      volDrewRef.current = !!volTex;
      if (volTex) volFreshRef.current = true;
      if (gst.precipitationField) {
        const nowP = performance.now();
        const dtP = gst.lastPrecipPerfMs && gst.lastPrecipPerfMs > 0 ? Math.min(0.1, Math.max(0.001, (nowP - gst.lastPrecipPerfMs) / 1000)) : 1 / 60;
        gst.lastPrecipPerfMs = nowP;
        const gY = groundYRef.current;
        gst.precipitationField.update({
          obs: observerWeather(),
          altitudeM: Math.max(0, camera.position.y - gY),
          observerElevM: simRef.current?.terrain?.observerElevation ?? 0,
          cameraY: camera.position.y,
          sunAltDeg: sunAltRef.current,
          dtSec: dtP,
          enabled: layersRef.current.clouds !== false && zoomProgressRef.current <= P_FOV_END + 0.05,
          lowSpec: isLowSpecNow,
          cityLightBoost: layersRef.current.cityLights !== false ? Math.max(0, lastCityLightValRef.current) : 0,
          fogExtKm: volFogExtKm,
          exposureRel: volRef.current?.exposureRel?.() ?? 1,
        });
      }
      if (gst.toyboxField) {
        const nowT = performance.now();
        const dtT = gst.lastToyboxPerfMs && gst.lastToyboxPerfMs > 0 ? Math.min(0.1, Math.max(0.001, (nowT - gst.lastToyboxPerfMs) / 1000)) : 1 / 60;
        gst.lastToyboxPerfMs = nowT;
        gst.toyboxField.update({
          mode: toyboxModeRef.current,
          obs: observerWeather(),
          sunAltDeg: sunAltRef.current,
          sunAzDeg: sunAzRef.current,
          cameraAzDeg: remoteViewRef.current?.az ?? cameraAzRef.current,
          cameraY: camera.position.y,
          dtSec: dtT,
          enabled: zoomProgressRef.current <= P_FOV_END + 0.05 && remoteViewRef.current === null,
          exposureRel: volRef.current?.exposureRel?.() ?? 1,
        });
      }

      renderer.setViewport(0, 0, dw, dh);
      renderer.setScissor(0, 0, dw, dh);
      renderer.setScissorTest(false);

      const accumDir = accumDirectiveRef.current;
      if (accumDir) {
        const threeRenderer = renderer as unknown as THREE.WebGLRenderer;
        accumDirectiveRef.current = null;
        if (accumDir.begin) composerNow.beginAccumulation(threeRenderer);
        if (accumDir.captureStep) {
          composerNow.renderAccumStep(threeRenderer, scene, camera, {
            weight: accumDir.captureStep.weight,
            captureAsFixedBase: accumDir.captureStep.fixedBase,
            lighten: accumDir.captureStep.lighten,
          });
        }
        if (accumDir.pendingResolve) {
          renderer.setViewport(0, 0, dw, dh);
          renderer.setScissorTest(false);
          composerNow.resolveAccumulation(threeRenderer, {
            exposureGain: accumDir.pendingResolve.gain,
            shadowLift: accumDir.pendingResolve.shadowLift,
            useFixedGround: accumDir.pendingResolve.fixedGround,
          });
        }
        accumDir.onDone?.();
      } else if (liveAccumRef.current?.started) {
        const liveAcc = liveAccumRef.current;
        composerNow.resolveAccumulation(renderer as unknown as THREE.WebGLRenderer, {
          exposureGain: liveAcc.exposureGain,
          shadowLift: liveAcc.shadowLift,
          useFixedGround: false,
        });
      } else if (activeBatchAccumResolveRef.current) {
        const batchAcc = activeBatchAccumResolveRef.current;
        composerNow.resolveAccumulation(renderer as unknown as THREE.WebGLRenderer, {
          exposureGain: batchAcc.gain,
          shadowLift: batchAcc.shadowLift,
          useFixedGround: batchAcc.fixedGround,
        });
      } else {
        composerNow.render(renderer as unknown as THREE.WebGLRenderer, scene, camera);
      }

      if (!isSceneReadyRef.current) {
        if (!VOLUMETRIC_SKY_ENABLED || !!volTex) {
          isSceneReadyRef.current = true;
          useCelestialStore.getState().setAppReady(true);
        }
      }
    };

    const refreshCelestialLabels = (frameDate: Date, isInteracting = false) => {
      const ratio = pixelRatioRef.current || 1;
      const curVw = layoutSizeRef.current.w || sceneWidthRef.current || gl.drawingBufferWidth / ratio;
      const curVh = layoutSizeRef.current.h || viewSizeRef.current.h || gl.drawingBufferHeight / ratio;
      const groundHudVisible = !hideHudOverlayRef.current && zoomProgressRef.current <= P_FOV_END + 0.05 && remoteViewRef.current === null;
      const moonPos = moonRef.current?.group?.position;
      const moonLen = moonPos ? moonPos.length() : 0;
      const moonAltDeg = moonLen > 1e-4 ? (Math.asin(Math.max(-1, Math.min(1, moonPos!.y / moonLen))) * 180) / Math.PI : undefined;
      const moonAzDeg = moonLen > 1e-4 ? ((Math.atan2(moonPos!.x, -moonPos!.z) * 180) / Math.PI + 360) % 360 : undefined;
      sunEdgeRef.current?.updateFromCamera({
        camera,
        vw: curVw,
        vh: curVh,
        bottomInset: bottomInsetRef.current,
        sunAltDeg: sunAltRef.current,
        sunAzDeg: sunAzRef.current,
        moonAltDeg,
        moonAzDeg,
        sunVisible: layersRef.current.sun !== false,
        moonVisible: layersRef.current.moon !== false,
        visible: groundHudVisible,
        isInteracting,
      });
      compassRulerRef.current?.updateFromCamera({
        camera,
        vw: curVw,
        vh: curVh,
        bottomInset: bottomInsetRef.current,
        visible: groundHudVisible,
      });
      const activeOutlineTarget = pickedTargetRef.current ?? previewTargetRef.current;
      if (activeOutlineTarget && zoomProgressRef.current <= P_FOV_END + 0.05 && remoteViewRef.current === null) {
        const nowOutlineMs = performance.now();
        // 눈 이동 중에는 react-native-svg 브리지 부하를 줄이기 위해 ~60ms 간격으로 스로틀
        if (!eyeMovingRef.current || nowOutlineMs - lastOutlineSyncMs >= 60) {
          lastOutlineSyncMs = nowOutlineMs;
          const tu = terrainFieldRef.current?.material?.uniforms;
          const liveAltM = Math.max(0.5, camera.position.y - groundYRef.current);
          const gElev =
            Number(tu?.uEyeGroundValid?.value ?? 0) > 0.5 && Number.isFinite(Number(tu?.uEyeGroundElevM?.value))
              ? Number(tu!.uEyeGroundElevM.value)
              : (eyeGroundElevRef.current != null && Number.isFinite(eyeGroundElevRef.current)
                  ? eyeGroundElevRef.current
                  : (simRef.current?.terrain?.observerElevation ?? (activeOutlineTarget.eyeElevM - liveAltM)));
          const baseLoc = locationRef.current?.coords;
          const curEyeLoc = eyeCoords();
          const eyeOff = baseLoc && curEyeLoc ? localOffsetM(baseLoc, curEyeLoc.latitude, curEyeLoc.longitude) : { eastM: 0, northM: 0 };
          const nextCam = {
            az: cameraAzRef.current,
            el: cameraElevRef.current,
            fov: camera.fov,
            eyeElevM: gElev + liveAltM,
            offsetYFrac: viewCenterOffsetYFracRef.current,
            rollDeg: cameraRollRef.current,
            eyeShiftE: eyeOff.eastM,
            eyeShiftS: -eyeOff.northM,
            w: curVw,
            h: curVh,
          };
          setPickedOutlineCam((prev) => {
            if (
              prev &&
              Math.abs(prev.az - nextCam.az) < 0.02 &&
              Math.abs(prev.el - nextCam.el) < 0.02 &&
              Math.abs(prev.fov - nextCam.fov) < 0.02 &&
              Math.abs((prev.eyeElevM ?? 0) - nextCam.eyeElevM) < 0.02 &&
              Math.abs((prev.offsetYFrac ?? 0) - nextCam.offsetYFrac) < 0.0005 &&
              Math.abs((prev.rollDeg ?? 0) - nextCam.rollDeg) < 0.02 &&
              Math.abs((prev.eyeShiftE ?? 0) - nextCam.eyeShiftE) < 0.25 &&
              Math.abs((prev.eyeShiftS ?? 0) - nextCam.eyeShiftS) < 0.25 &&
              Math.abs(prev.w - nextCam.w) < 0.5 &&
              Math.abs(prev.h - nextCam.h) < 0.5
            ) {
              return prev;
            }
            return nextCam;
          });
        }
      } else {
        lastOutlineSyncMs = 0;
        setPickedOutlineCam((prev) => (prev === null ? prev : null));
      }
      if (isInteracting) {
        lastLabelUpdateMsRef.current = 0;
        return;
      }
      const nowForLabel = Date.now();
      if (layersRef.current.labels === false || nowForLabel - lastLabelUpdateMsRef.current < 250) return;
      lastLabelUpdateMsRef.current = nowForLabel;
      const labs = zoomProgressRef.current <= P_FOV_END + 0.05
        ? projectCelestialScreenLabels({
            camera,
            vw: layoutSizeRef.current.w || sceneWidthRef.current || gl.drawingBufferWidth / ratio,
            vh: layoutSizeRef.current.h || viewSizeRef.current.h || gl.drawingBufferHeight / ratio,
            layers: layersRef.current,
            sunPos: sunRef.current?.mesh?.position ?? null,
            moonPos: moonRef.current?.group?.position ?? null,
            sunAltDeg: sunAltRef.current,
            sunDiscRadiusDeg: sunDiscRadiusDegRef.current,
            eyeHeightM: eyeHeightRef.current,
            terrain: simRef.current?.terrain,
            equToHorizon: equToHorizonRef.current,
            frameDate,
            lang: useCelestialStore.getState().language,
            pickedTarget: pickedTargetRef.current,
            pickedView: pickedViewRef.current,
          })
        : [];
      const prevLabs = prevLabelsRef.current;
      const labelsChanged =
        labs.length !== prevLabs.length ||
        labs.some((a, i) => {
          const b = prevLabs[i];
          return a.id !== b.id || a.name !== b.name || a.color !== b.color || Math.hypot(a.x - b.x, a.y - b.y) >= 1.5;
        });
      if (labelsChanged) {
        markCameraEvent('reactLabel');
        prevLabelsRef.current = labs;
        setCelestialLabels(labs);
      }
    };

  return { renderFrameWithComposer, refreshCelestialLabels };
}
export type GK5 = GK4 & ReturnType<typeof glStage4>;
