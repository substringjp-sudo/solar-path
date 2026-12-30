/**
 * skyScene3DGlLoop.tsx — SkyScene3D onContextCreate 의 한 덩어리: 렌더 루프(animate) 와 시작.
 *
 * skyScene3DContext.tsx 의 onContextCreate 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 앞 단계의 이름은 인자 `k` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다(렌더 루프 변수 let 은 `gst` 상자 속성). GL 그림 시험: tools/audit/golden-sky-gl.js.
 */
import { Platform } from 'react-native';
import { perfMark } from '../../utils/perf/appPerf';
import * as THREE from 'three';
import { markCameraEvent, recordCameraFrame } from '../../utils/perf/cameraPerfTrace';
import { reportEngineFrameLoad } from '../../utils/perf/engineActivity';
import { recordAscent } from '../../utils/perf/ascentTrace';
import { DEFAULT_BLOOM } from '../../engine';
import { P_FADE_START, P_FOV_END, glVisibleForProgress } from '../../utils/navigation/zoomContinuum';
import { getApparentAltitude } from '../../utils/weather/sunsetPhysics';
import { useCelestialStore } from '../../store/useCelestialStore';
import { sunDirRayVec } from './skyScene3DShared';
import { captureLastFrameIdle } from '../../utils/cache/lastFrameCache';
import { isStartupPrewarmBoost } from '../../utils/time/sliderSettle';
import { setVolumetricStatus } from '../../engine/volumetric/volumetricStatus';
import type { GK5 } from './skyScene3DGlRender';

export function glStage5(k: GK5) {
  const { isSnapshottingRef, isLoopRunningRef, isActiveRef, remoteViewRef, zoomProgressRef, lastRenderTsRef, animFrameRef, prevFrameEndPerfRef, lastUpdateSubRef, cameraAzRef, cameraElevRef, syncGlDrawingBufferSize, gl, syncBufferSize, stepAdaptiveSoftScale, targetTimeMsRef, isSlidingRef, lastTargetSyncPerfRef, overrideSceneTimeMsRef, renderedTimeMsRef, sceneDirtyRef, lastUpdateSceneTimeMsRef, lastUpdateSceneWallMsRef, updateScene, applyTrackingStep, syncCameraPoseAndSurfaceOffsets, syncTuningAndCityLightUniforms, composerRef, skySettingsRef, sunAltRef, layersRef, moonRef, sunAzRef, fovRef, sunRef, accumDirectiveRef, liveAccumRef, activeBatchAccumResolveRef, volRef, stepVolumetricScene, renderFrameWithComposer, renderer, sceneShaderCompiler, framesToRenderRef, scene, camera, isSceneReadyRef, refreshCelestialLabels, eyeCoords, prevCamPoseRef, remoteFramesRef, lastRenderedSceneTimeMsRef, animateRef, setDemRetryTick, gst } = k;
  let webFrame0Logged = false;
  let webFrame0PostLogged = false;
  let lastWebPendingLogMs = 0;
  let webPendingLogCount = 0;


    const animate = () => {
      if (gst.contextLost || isSnapshottingRef.current || (gl as unknown as { isContextLost?: () => boolean })?.isContextLost?.()) {
        isLoopRunningRef.current = false;
        return;
      }
      if (!isActiveRef.current && !remoteViewRef.current) {
        isLoopRunningRef.current = false;
        return;
      }
      if (!remoteViewRef.current && (!glVisibleForProgress(zoomProgressRef.current) || (zoomProgressRef.current >= P_FADE_START && isSceneReadyRef.current))) {
        isLoopRunningRef.current = false;
        return;
      }

      const now = performance.now();
      if (lastRenderTsRef.current > 0 && now - lastRenderTsRef.current < 15.5) {
        animFrameRef.current = requestAnimationFrame(animate);
        return;
      }

      if (lastRenderTsRef.current > 0) recordAscent('gl', zoomProgressRef.current, now - lastRenderTsRef.current);
      const jsGapMs = prevFrameEndPerfRef.current > 0 ? Math.max(0, now - prevFrameEndPerfRef.current) : 0;
      let updateSceneMs = 0;
      let frameUpdateSub: typeof lastUpdateSubRef.current = undefined;
      let poseMs = 0;
      let bakeMs = 0;
      let terrainMrtMs = 0;
      let terrainMrtRendered = false;
      let volSyncMs = 0;
      let volRenderMs = 0;
      let composerMs = 0;
      let labelsMs = 0;
      let isInteractingFrame = false;
      let curAz = cameraAzRef.current;
      let curEl = cameraElevRef.current;
      let curAltM = 1.6;

      syncGlDrawingBufferSize(gl);
      const dw = gl.drawingBufferWidth;
      const dh = gl.drawingBufferHeight;
      syncBufferSize(dw, dh, `${dw}x${dh}`);
      stepAdaptiveSoftScale(now);

      let isTrackingMoving = false;
      try {
        const isLive = !useCelestialStore.getState().isTimeMachineEnabled && Math.abs(targetTimeMsRef.current - Date.now()) <= 60_000;
        const wallElapsedMs = (isSlidingRef.current || !isLive) ? 0 : Math.max(0, performance.now() - lastTargetSyncPerfRef.current);
        const effectiveTimeMs = overrideSceneTimeMsRef.current ?? (targetTimeMsRef.current + wallElapsedMs);
        renderedTimeMsRef.current = effectiveTimeMs;
        const frameDate = new Date(renderedTimeMsRef.current);
        const isPureCameraDrag =
          (useCelestialStore.getState().isGestureBlocked || k.dragInertiaActiveRef.current || k.settleFrameRef.current !== null) &&
          !isSlidingRef.current &&
          overrideSceneTimeMsRef.current === null;
        if (
          sceneDirtyRef.current ||
          overrideSceneTimeMsRef.current !== null ||
          (isSlidingRef.current && now - lastUpdateSceneWallMsRef.current >= 45) ||
          (!isPureCameraDrag && !isSlidingRef.current && (
            Math.abs(effectiveTimeMs - lastUpdateSceneTimeMsRef.current) >= 500 ||
            now - lastUpdateSceneWallMsRef.current >= 500
          ))
        ) {
          const tUpd0 = performance.now();
          updateScene(frameDate);
          updateSceneMs = performance.now() - tUpd0;
          frameUpdateSub = lastUpdateSubRef.current;
          sceneDirtyRef.current = false;
          lastUpdateSceneTimeMsRef.current = effectiveTimeMs;
          lastUpdateSceneWallMsRef.current = now;
        }

        const tPose0 = performance.now();
        isTrackingMoving = applyTrackingStep(frameDate);
        if (isTrackingMoving) markCameraEvent('track');
        const rv = remoteViewRef.current;
        const poseRes = syncCameraPoseAndSurfaceOffsets(rv);
        const altitudeM = poseRes.altitudeM;
        const effectiveAz = poseRes.effectiveAz;
        const effectiveElev = poseRes.effectiveElev;
        bakeMs = poseRes.bakeMs;
        curAz = effectiveAz;
        curEl = effectiveElev;
        curAltM = altitudeM;
        syncTuningAndCityLightUniforms();
        poseMs = Math.max(0, performance.now() - tPose0 - bakeMs);

        const composerNow = composerRef.current;
        if (composerNow) {
          const pxRowsNow = skySettingsRef.current.pixelArtRows ?? 0;
          composerNow.setPixelArt(pxRowsNow);
          composerNow.setRenderScale?.(pxRowsNow > 0 ? 1.0 : (skySettingsRef.current.volumetricRes ?? 0.5));
          {
            // 밤 폴백 블룸 보호: volTex === null 폴백 경로에서만 SceneComposer 블룸이 활성화되는데,
            // 기존 strength=2.5 / threshold=0.22 는 야간 지면 순응 배수(atm_display_ground ≈ 29.8×)와 겹쳐 건물을 흰색으로 포화·발광시켰습니다.
            // 기본값(DEFAULT_BLOOM)을 유지해 폴백 상태에서도 과발광 번짐을 막습니다.
            composerNow.setBloom({
              strength: DEFAULT_BLOOM.strength,
              threshold: DEFAULT_BLOOM.threshold,
              knee: DEFAULT_BLOOM.knee,
            });
          }
          const useMoonComposerDir = sunAltRef.current < -6 && !!moonRef.current?.group.visible && layersRef.current.moon;
          if (useMoonComposerDir && moonRef.current) {
            sunDirRayVec.copy(moonRef.current.group.position).normalize();
            const moonComposerAlt = (Math.asin(Math.max(-1, Math.min(1, sunDirRayVec.y))) * 180) / Math.PI;
            composerNow.setSun(sunDirRayVec, moonComposerAlt);
          } else {
            const rayAlt = (getApparentAltitude(sunAltRef.current) * Math.PI) / 180;
            const rayAz = (sunAzRef.current * Math.PI) / 180;
            composerNow.setSun(
              sunDirRayVec.set(Math.cos(rayAlt) * Math.sin(rayAz), Math.sin(rayAlt), -Math.cos(rayAlt) * Math.cos(rayAz)),
              sunAltRef.current,
            );
          }
          {
            // 해 둘레 아지랑이: 해 쪽으로 크게 당길 때(화각 18°→4°, 해 원반 줌 디테일과 같은 곡선)만, 해가 떠 있는 동안.
            const tz = Math.max(0, Math.min(1, (18 - fovRef.current) / 14));
            const altRamp = Math.max(0, Math.min(1, (sunAltRef.current + 1) / 4));
            const shimmerAmt = tz * tz * (3 - 2 * tz) * altRamp;
            const shimmerSec = now / 1000;
            composerNow.setShimmer(shimmerAmt, shimmerSec);
            const sunU = sunRef.current?.material.uniforms;
            if (sunU?.uShimmer) { sunU.uShimmer.value = shimmerAmt; sunU.uTime.value = shimmerSec % 600; }
          }
          const liveStaggerOk =
            !rv && zoomProgressRef.current <= P_FOV_END && !accumDirectiveRef.current && !liveAccumRef.current?.started && !activeBatchAccumResolveRef.current;
          composerNow.setStaggeredCompile?.(liveStaggerOk);
          volRef.current?.setStaggeredCompile?.(liveStaggerOk);
          const volRes = stepVolumetricScene(now, composerNow, altitudeM, effectiveAz, effectiveElev, rv);
          terrainMrtMs = volRes.terrainMrtMs;
          terrainMrtRendered = volRes.terrainMrtRendered;
          volSyncMs = volRes.volSyncMs;
          volRenderMs = volRes.volRenderMs;
          isInteractingFrame = volRes.isInteractingNow;
          const tComp0 = performance.now();
          if (Platform.OS === 'web' && !webFrame0Logged) {
            webFrame0Logged = true;
            const gl2 = gl as unknown as WebGLRenderingContext;
            console.warn(
              `[ForeScape WebGL Diag:frame0-pre] t=${Math.round(tComp0)}ms dw=${dw} dh=${dh} lost=${gl2.isContextLost()} err=${gl2.getError()} volTex=${Boolean(volRes.volTex)}`,
            );
          }
          renderFrameWithComposer(composerNow, dw, dh, volRes.volTex, volRes.timewarpMat);
          if (Platform.OS === 'web' && !webFrame0PostLogged) {
            webFrame0PostLogged = true;
            const gl2 = gl as unknown as WebGLRenderingContext;
            console.warn(
              `[ForeScape WebGL Diag:frame0-post] t=${Math.round(performance.now())}ms lost=${gl2.isContextLost()} err=${gl2.getError()}`,
            );
          }
          composerMs = performance.now() - tComp0;
          // 분할 사전 컴파일: 시작 로딩 화면 중에는 프레임당 4개씩 빠르게 끝내고,
          // 화면 노출 뒤에는 드래그 중·직후(400ms)를 피해 프레임당 1개씩만 링크합니다.
          // 웹(Windows D3D11/ANGLE)에서는 볼륨 초기 굽기(3D 노이즈·대기 LUT)와 FXC 셰이더 링크가 한 프레임에 겹쳐 TDR이 나지 않도록
          // volBusyRef 진행 중에는 씬 셰이더 사전 컴파일을 잠시 미루고, 프레임당 1개씩만 링크합니다.
          const startupFast = isStartupPrewarmBoost();
          const terrainBakePending = Boolean(k.terrainFieldRef.current?.hasPendingBake?.());
          const volTexPendingOnWeb = Platform.OS === 'web' && Boolean(volRef.current) && (!volRes.volTex || Boolean(volRef.current?.surfaceWaiting?.()));
          if (terrainBakePending || volTexPendingOnWeb) {
            if (framesToRenderRef.current < 2) framesToRenderRef.current = 2;
          }
          const bakeBusy = terrainBakePending || (Platform.OS === 'web' && k.volBusyRef.current);
          if (!bakeBusy && liveStaggerOk && (startupFast || (!isInteractingFrame && performance.now() - k.lastInteractionEndPerfRef.current >= (Platform.OS === 'web' ? 120 : 400)))) {
            const threeR = renderer as unknown as THREE.WebGLRenderer;
            const webAsyncOk = Platform.OS === 'web' && typeof (threeR as unknown as { compileAsync?: unknown }).compileAsync === 'function';
            const maxPerFrame = Platform.OS === 'web' ? 1 : (startupFast ? 4 : 1);
            let didPrecompile = false;
            const cStep = composerNow.prewarmShadersStep?.(threeR, maxPerFrame);
            if (cStep && cStep.compiled > 0) didPrecompile = true;
            let vStep: { compiled: number; remaining: number; done: boolean } | undefined;
            const webDeferredVolCompile = Platform.OS === 'web' && Boolean(volRef.current) && !volRes.volTex;
            if (!webDeferredVolCompile && ((Platform.OS !== 'web' && startupFast) || !didPrecompile) && volRef.current?.precompileStep) {
              vStep = volRef.current.precompileStep(maxPerFrame);
              if (vStep.compiled > 0) didPrecompile = true;
            }
            if (((Platform.OS !== 'web' && startupFast) || !didPrecompile) && sceneShaderCompiler.hasPending()) {
              const sStep = sceneShaderCompiler.step(threeR, maxPerFrame);
              if (sStep.compiled > 0) didPrecompile = true;
            }
            const morePending =
              terrainBakePending ||
              volTexPendingOnWeb ||
              Boolean(composerNow.wasDeferredForCompile?.()) ||
              Boolean(cStep && !cStep.done) ||
              Boolean(vStep && !vStep.done) ||
              sceneShaderCompiler.hasPending();
            if (morePending) {
              if (framesToRenderRef.current < 2) framesToRenderRef.current = 2;
              // 남은 것이 구름 셰이더뿐이면 로딩 화면을 닫고 구름 없는 하늘부터 보여 줍니다.
              if (volRes.volTex && volRef.current?.cloudsWaiting?.() && !volRef.current?.surfaceWaiting?.() && !terrainBakePending && !composerNow.wasDeferredForCompile?.() && (!cStep || cStep.done) && !sceneShaderCompiler.hasPending()) {
                setVolumetricStatus({ shadersReady: true });
              }
              if (Platform.OS === 'web' && now - lastWebPendingLogMs >= 3000 && webPendingLogCount < 6) {
                lastWebPendingLogMs = now;
                webPendingLogCount++;
                const gl2 = gl as unknown as WebGLRenderingContext;
                console.warn(
                  `[ForeScape WebGL Diag:pending] t=${Math.round(now)}ms volTex=${Boolean(volRes.volTex)} volBusy=${k.volBusyRef.current} terrainBake=${terrainBakePending} compDef=${Boolean(composerNow.wasDeferredForCompile?.())} cRem=${cStep?.remaining ?? 0} vRem=${vStep?.remaining ?? -1} sRem=${sceneShaderCompiler.remainingCount()} lost=${gl2.isContextLost()}`,
                );
              }
            } else if (volRef.current || k.volFailedRef.current) {
              setVolumetricStatus({ shadersReady: true });
            }
          }
        } else {
          const tComp0 = performance.now();
          renderer.setViewport(0, 0, dw, dh);
          renderer.setScissorTest(false);
          renderer.render(scene, camera);
          if (accumDirectiveRef.current) {
            const cb = accumDirectiveRef.current.onDone;
            accumDirectiveRef.current = null;
            cb?.();
          }
          if (!isSceneReadyRef.current) {
            isSceneReadyRef.current = true;
            useCelestialStore.getState().setAppReady(true);
            setVolumetricStatus({ shadersReady: true });
          }
          composerMs = performance.now() - tComp0;
        }
        gst.consecutiveErrors = 0;
        const tLbl0 = performance.now();
        if (zoomProgressRef.current <= P_FOV_END + 0.05) refreshCelestialLabels(frameDate, isInteractingFrame);
        labelsMs = performance.now() - tLbl0;
      } catch (e) {
        gst.consecutiveErrors++;
        console.warn(`[SkyScene] Render frame warning (${gst.consecutiveErrors}/10):`, e);
        if (gst.consecutiveErrors >= 10) {
          console.error('[SkyScene] Exceeded consecutive render error limit, pausing loop.');
          gst.contextLost = true;
          isLoopRunningRef.current = false;
          return;
        }
      }

      const tFlush0 = performance.now();
      gl.endFrameEXP();
      const frameEndPerf = performance.now();
      const glFlushMs = frameEndPerf - tFlush0;
      const dtMs = prevFrameEndPerfRef.current > 0 ? frameEndPerf - prevFrameEndPerfRef.current : frameEndPerf - now;
      const cpuTotalMs = frameEndPerf - now;
      reportEngineFrameLoad(cpuTotalMs, dtMs);
      if (cpuTotalMs >= 300) perfMark('GL프레임 느림', { 총: Math.round(cpuTotalMs), 씬갱신: Math.round(updateSceneMs), 포즈: Math.round(poseMs), 굽기: Math.round(bakeMs), 지형MRT: Math.round(terrainMrtMs), 볼륨동기: Math.round(volSyncMs), 볼륨렌더: Math.round(volRenderMs), 합성: Math.round(composerMs), 플러시: Math.round(glFlushMs), 라벨: Math.round(labelsMs), 앞공백: Math.round(jsGapMs) });

      const curEyeNow = eyeCoords();
      const eyeLat = curEyeNow?.latitude ?? 0;
      const eyeLon = curEyeNow?.longitude ?? 0;
      const prevPose = prevCamPoseRef.current;
      const camMoved =
        prevPose.az !== -999 &&
        (Math.abs(((curAz - prevPose.az + 540) % 360) - 180) > 0.015 ||
          Math.abs(curEl - prevPose.el) > 0.015 ||
          Math.abs(camera.fov - prevPose.fov) > 0.015 ||
          Math.abs(curAltM - prevPose.alt) > 0.05 ||
          Math.abs(eyeLat - prevPose.eyeLat) > 1e-7 ||
          Math.abs(eyeLon - prevPose.eyeLon) > 1e-7);
      prevPose.az = curAz;
      prevPose.el = curEl;
      prevPose.fov = camera.fov;
      prevPose.alt = curAltM;
      prevPose.eyeLat = eyeLat;
      prevPose.eyeLon = eyeLon;

      // 시간 슬라이더 조작도 성능 기록(카메라가 안 움직여도) — 시간 바꿀 때 버벅임 추적(2026-12-01).
      if (isSlidingRef.current) markCameraEvent('timeSlide');
      recordCameraFrame({
        cameraMoved: camMoved,
        isInteracting: isInteractingFrame,
        dtMs,
        jsGapMs,
        cpuTotalMs,
        updateSceneMs,
        updateSub: frameUpdateSub,
        poseMs,
        bakeMs,
        terrainMrtMs,
        terrainMrtRendered,
        volSyncMs,
        volRenderMs,
        composerMs,
        glFlushMs,
        labelsMs,
        az: curAz,
        el: curEl,
        fov: camera.fov,
        altM: curAltM,
        resScale: volRef.current ? volRef.current.resolutionScale() : 1,
      });

      if (remoteViewRef.current) remoteFramesRef.current++;
      prevFrameEndPerfRef.current = frameEndPerf;
      lastRenderTsRef.current = frameEndPerf;
      lastRenderedSceneTimeMsRef.current = targetTimeMsRef.current;

      if (framesToRenderRef.current > 0) framesToRenderRef.current--;
      if (!isSceneReadyRef.current || framesToRenderRef.current > 0 || isTrackingMoving || Boolean(gst.precipitationField?.isActive()) || Boolean(gst.toyboxField?.isActive())) {
        animFrameRef.current = requestAnimationFrame(animate);
      } else {
        isLoopRunningRef.current = false; if (isSceneReadyRef.current && !isInteractingFrame && !remoteViewRef.current && zoomProgressRef.current <= P_FOV_END) captureLastFrameIdle(gl);
      }
    };

    animateRef.current = animate;
    isLoopRunningRef.current = true;
    // onContextCreate 의 3D 메시/합성기 조립 직후 한 프레임 양보해 첫 렌더·볼륨 생성과 스톨이 한 턴에 겹치지 않게 합니다.
    animFrameRef.current = requestAnimationFrame(() => animate());
    // 렌더러가 생긴 **뒤에** DEM 을 받게 합니다. 요청 이펙트는 location 에만 걸려 있어서,
    // 마운트 때 렌더러가 아직 없으면 위치가 바뀔 때까지 지형을 안 받았습니다.
    setDemRetryTick(t => t + 1);

  return { animate };
}
export type GK6 = GK5 & ReturnType<typeof glStage5>;
