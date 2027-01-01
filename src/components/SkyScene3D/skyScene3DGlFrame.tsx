/**
 * skyScene3DGlFrame.tsx — SkyScene3D onContextCreate 의 한 덩어리: 렌더 루프 변수 · 적응 해상도 · 추적 · 카메라 자세 · 조명 갱신.
 *
 * skyScene3DContext.tsx 의 onContextCreate 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 앞 단계의 이름은 인자 `k` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다(렌더 루프 변수 let 은 `gst` 상자 속성). GL 그림 시험: tools/audit/golden-sky-gl.js.
 */
import { bakeTerrainFrame } from '../../engine';
import * as THREE from 'three';
import { localOffsetM } from '../../utils/terrain/geoMove';
import { makeDemSampler } from '../../utils/terrain/demSampler';
import type { DemPatch } from '../../utils/terrain/demTiles';
import { computeTrackingStep } from '../../engine';
import { updateTerrainFieldEye } from '../../engine';
import { updateFarHorizonEye } from '../../engine';
import { updateBuildingFieldEye } from '../../engine';
import { updateSeaPlaneEye } from '../../engine';
import { P_FOV_END, cameraPoseForProgress } from '../../utils/navigation/zoomContinuum';
import type { GK1 } from './skyScene3DGlSetup';

export function glStage1(k: GK1) {
  const { gl, bufSizeRef, renderer, camera, composerRef, volRef, volSizeRef, pixelRatioRef, sceneWidthRef, volViewRef, sceneDirtyRef, volHasSceneRef, trackingTargetRef, trackingActiveUntilRef, sunRef, moonRef, equToHorizonRef, simRef, sunDiscRadiusDegRef, cameraAzRef, cameraElevRef, onSelectTrackingTargetRef, isSlidingRef, lastTrackingHudSyncMsRef, setCameraAzimuth, setCameraElevation, remoteViewRef, cameraAzimuthPropRef, cameraElevationPropRef, fovPropRef, fovRef, groundYRef, eyeGroundElevRef, zoomProgressRef, aerialAzUnwrappedRef, homeRef, eyeHeightRef, starFieldRef, milkyWayRef, celestialPathsRef, compassGroupRef, viewCenterOffsetYFracRef, cameraRollRef, eyeCoords, terrainFieldRef, farHorizonFieldRef, noiseOriginRef, urbanCenterRef, seaPlaneRef, buildingFieldRef, bldCenterRef, buildingLoadedKeyRef, layersRef, volDrewRef, rendererRef, volInteractingRef, eyeMovingRef, gst } = k;


    // Render loop
    gst.contextLost = Boolean(gst.contextLost);
    gst.consecutiveErrors = 0;
    (gl as any).__contextLostRef = (v: boolean) => { gst.contextLost = v; };

    /**
     * **적응 해상도** — 기기가 감당하는 만큼만 선명하게.
     *
     * 하늘·구름은 저해상도 버퍼에 그린 뒤 확대합니다. 배율이 그림을 얼마나
     * 깎는지 재봤습니다 (`build-app-vs-harness.js`, 세부 = 이웃 화소 밝기차
     * 평균, 원해상도를 100%로):
     *
     *   배율 2 (예전 고정값)  세부 77~81%   렌더 비용 0.35배
     *   배율 1.5              세부 84~87%   렌더 비용 0.53배
     *   배율 1                세부 98~100%  렌더 비용 0.97배
     *
     * 색·휘도·채도는 세 배율에서 소수점까지 같습니다. 배율은 **선명도만**
     * 바꿉니다. 그래서 고정값 하나로 정할 문제가 아닙니다 — 빠른 기기는
     * 배율 1로 하네스 습작과 같은 그림을 낼 수 있고, 느린 기기는 2가 아니면
     * 프레임을 못 맞춥니다.
     *
     * 2에서 **시작**해 여유가 확인되면 내려갑니다. 반대 방향(느려서 올림)이
     * 즉시 반응하도록 비대칭으로 둡니다 — 끊기는 것이 흐린 것보다 나쁩니다.
     */
    const ADAPT_MIN = 1.0;
    const ADAPT_MAX = 2.0;
    const ADAPT_STEP = 0.5;
    /** 이 프레임 시간을 넘으면 무겁다고 보고 배율을 올립니다 (약 38fps). */
    const ADAPT_SLOW_MS = 26;
    /** 이보다 빠르면 여유가 있다고 보고 배율을 내립니다 (약 55fps). */
    const ADAPT_FAST_MS = 18;
    /** 판단에 쓰는 프레임 수. 너무 짧으면 한 번 튄 프레임에 흔들립니다. */
    const ADAPT_WINDOW = 45;
    let adaptAccMs = 0;
    let adaptCount = 0;
    let adaptLastTs = 0;
    /** 배율을 막 바꾼 직후 몇 프레임은 렌더 타깃 재생성 비용이 섞이므로 버립니다. */
    let adaptSettle = 0;

    const syncBufferSize = (dw: number, dh: number, bufKey: string) => {
      if (dw <= 0 || dh <= 0 || bufKey === bufSizeRef.current) return;
      bufSizeRef.current = bufKey;
      renderer.setSize(dw, dh, false);
      renderer.setViewport(0, 0, dw, dh);
      renderer.setScissor(0, 0, dw, dh);
      renderer.setScissorTest(false);
      camera.aspect = dw / Math.max(1, dh);
      camera.updateProjectionMatrix();
      composerRef.current?.setSize(dw, dh);
      if (volRef.current) {
        volRef.current.setSize(dw, dh);
        volSizeRef.current = bufKey;
      }
      pixelRatioRef.current = Math.max(1, dw / Math.max(1, sceneWidthRef.current));
      volViewRef.current = '';
      sceneDirtyRef.current = true;
    };

    const stepAdaptiveSoftScale = (now: number) => {
      if (volRef.current && volHasSceneRef.current) return;
      if (adaptLastTs > 0) {
        const dt = now - adaptLastTs;
        if (dt < 200) {
          if (adaptSettle > 0) adaptSettle--;
          else { adaptAccMs += dt; adaptCount++; }
        }
      }
      adaptLastTs = now;
      const composerAdapt = composerRef.current;
      if (!composerAdapt || adaptCount < ADAPT_WINDOW) return;
      const avg = adaptAccMs / adaptCount;
      adaptAccMs = 0; adaptCount = 0;
      const cur = composerAdapt.softScale;
      let next = cur;
      if (avg > ADAPT_SLOW_MS) next = Math.min(ADAPT_MAX, cur + ADAPT_STEP);
      else if (avg < ADAPT_FAST_MS) next = Math.max(ADAPT_MIN, cur - ADAPT_STEP);
      if (Math.abs(next - cur) > 1e-3) {
        composerAdapt.setSoftScale(next);
        adaptSettle = 5;
      }
    };

    const applyTrackingStep = (frameDate: Date): boolean => {
      if (!trackingTargetRef.current) {
        trackingActiveUntilRef.current = 0;
        return false;
      }
      const step = computeTrackingStep({
        target: trackingTargetRef.current,
        sunPos: sunRef.current?.mesh?.position ?? null,
        moonPos: moonRef.current?.group?.position ?? null,
        equToHorizon: equToHorizonRef.current,
        frameDate,
        terrain: simRef.current?.terrain,
        sunDiscRadiusDeg: sunDiscRadiusDegRef.current,
        currentAz: cameraAzRef.current,
        currentElev: cameraElevRef.current,
      });
      if (step.clearTarget) {
        trackingTargetRef.current = null;
        trackingActiveUntilRef.current = 0;
        onSelectTrackingTargetRef.current?.(null);
        return false;
      }
      if (step.nextAz !== undefined && step.nextElev !== undefined) {
        const nowPerf = performance.now();
        cameraAzRef.current = step.nextAz;
        cameraElevRef.current = step.nextElev;
        if (step.moving) {
          trackingActiveUntilRef.current = nowPerf + 160;
        } else if (!isSlidingRef.current) {
          trackingActiveUntilRef.current = 0;
        }
        // 3D 카메라는 ref로 60fps 즉시 반영하고, HUD 표시용 React state는 쓰로틀해 매 프레임 전체 리렌더를 방지
        if (!step.moving || nowPerf - lastTrackingHudSyncMsRef.current >= 150) {
          lastTrackingHudSyncMsRef.current = nowPerf;
          setCameraAzimuth(step.nextAz);
          setCameraElevation(step.nextElev);
        }
        return step.moving;
      }
      if (!isSlidingRef.current) trackingActiveUntilRef.current = 0;
      return false;
    };

    const syncCameraPoseAndSurfaceOffsets = (rv: typeof remoteViewRef.current) => {
      if (cameraAzimuthPropRef.current !== undefined) cameraAzRef.current = cameraAzimuthPropRef.current;
      if (cameraElevationPropRef.current !== undefined) cameraElevRef.current = cameraElevationPropRef.current;
      if (fovPropRef.current !== undefined && Math.abs(fovRef.current - fovPropRef.current) > 0.05) {
        fovRef.current = fovPropRef.current;
        camera.fov = fovPropRef.current;
        camera.updateProjectionMatrix();
      }
      if (rv) {
        cameraAzRef.current = rv.az; cameraElevRef.current = rv.el;
        if (Math.abs(fovRef.current - rv.fov) > 0.05) { fovRef.current = rv.fov; camera.fov = rv.fov; camera.updateProjectionMatrix(); }
      }

      const groundY = groundYRef.current;
      // 지상 값(0~360)은 상공에 들어설 때 −180~180 으로 접어 두고(북으로 가까운 쪽), 상공에서는 끊기지 않게 이어 갑니다. 지상으로 돌아오면 다시 0~360.
      if (zoomProgressRef.current > P_FOV_END) {
        if (!aerialAzUnwrappedRef.current) { cameraAzRef.current = ((cameraAzRef.current + 540) % 360) - 180; aerialAzUnwrappedRef.current = true; }
      } else if (aerialAzUnwrappedRef.current) {
        cameraAzRef.current = ((cameraAzRef.current % 360) + 360) % 360; aerialAzUnwrappedRef.current = false;
      }
      const pose = cameraPoseForProgress(
        zoomProgressRef.current, cameraElevRef.current, cameraAzRef.current,
        homeRef.current.latitude, camera.aspect, fovRef.current, eyeHeightRef.current,
      );
      const altitudeM = zoomProgressRef.current <= P_FOV_END && eyeHeightRef.current !== undefined ? eyeHeightRef.current : pose.altitudeM;
      const cameraY = groundY + altitudeM;
      camera.position.set(0, cameraY, 0);
      if (starFieldRef.current) starFieldRef.current.points.position.set(0, cameraY, 0);
      if (milkyWayRef.current) milkyWayRef.current.mesh.position.set(0, cameraY, 0);
      if (celestialPathsRef.current) celestialPathsRef.current.containerGroup.position.set(0, cameraY, 0);
      if (compassGroupRef.current) compassGroupRef.current.position.set(0, cameraY, 0);
      const effectiveElev = pose.elevDeg;
      const effectiveAz = pose.azDeg;
      if (Math.abs(camera.fov - pose.fovDeg) > 0.05) {
        camera.fov = pose.fovDeg;
        camera.updateProjectionMatrix();
      }
      const targetFar = Math.max(1000, altitudeM * 8);
      if (Math.abs(camera.far - targetFar) > 50) {
        camera.far = targetFar;
        camera.updateProjectionMatrix();
      }

      const azRad = (effectiveAz * Math.PI) / 180;
      const elevRad = (effectiveElev * Math.PI) / 180;
      const lookDist = Math.max(100, altitudeM);
      const curOffFrac = camera.view?.enabled ? camera.view.offsetY / camera.view.fullHeight : 0;
      const curViewAspect = camera.view?.enabled ? camera.view.fullWidth / Math.max(1, camera.view.fullHeight) : camera.aspect;
      if (
        Math.abs(curOffFrac - viewCenterOffsetYFracRef.current) > 1e-4 ||
        (camera.view?.enabled && Math.abs(curViewAspect - camera.aspect) > 1e-4)
      ) {
        if (Math.abs(viewCenterOffsetYFracRef.current) > 1e-4) {
          const aw = 1000 * (camera.aspect || 1);
          camera.setViewOffset(aw, 1000, 0, viewCenterOffsetYFracRef.current * 1000, aw, 1000);
        } else {
          camera.clearViewOffset();
        }
      }
      camera.up.set(pose.up[0], pose.up[1], pose.up[2]);
      const activeRollDeg = rv?.rollDeg ?? cameraRollRef.current;
      if (activeRollDeg && Math.abs(activeRollDeg) > 1e-4) {
        const fwdRoll = new THREE.Vector3(
          Math.cos(elevRad) * Math.sin(azRad),
          Math.sin(elevRad),
          -Math.cos(elevRad) * Math.cos(azRad),
        ).normalize();
        camera.up.applyAxisAngle(fwdRoll, (activeRollDeg * Math.PI) / 180);
      }
      camera.lookAt(
        lookDist * Math.cos(elevRad) * Math.sin(azRad),
        cameraY + lookDist * Math.sin(elevRad),
        -lookDist * Math.cos(elevRad) * Math.cos(azRad),
      );

      const curEye = eyeCoords();
      const uc = urbanCenterRef.current;
      const uOff = curEye && uc ? localOffsetM({ latitude: uc.lat, longitude: uc.lng }, curEye.latitude, curEye.longitude) : { eastM: 0, northM: 0 };
      if (terrainFieldRef.current) {
        updateTerrainFieldEye(terrainFieldRef.current, camera);
        terrainFieldRef.current.material.uniforms.uEyeHeightM.value = altitudeM;
        {
          // 웹의 땅 셰이더는 발밑 고도를 CPU 값으로 받는데, 건물 높이를 깎기 전 자료라 건물 자리에 서면 GPU 로 읽는
          // 건물 · 다리 · 가로등과 10 m 넘게 어긋나 땅에서 떠 보였습니다. 깎은 뒤의 같은 자료로 맞춥니다.
          const tm = terrainFieldRef.current.material, dp = tm.userData.demPatches as Record<string, DemPatch | null | undefined> | undefined;
          const eyePatch = dp?.demEye ?? dp?.dem, ground = eyePatch ? makeDemSampler(renderer, eyePatch)?.(0, 0) : null;
          if (ground != null && Number.isFinite(ground)) {
            eyeGroundElevRef.current = ground;
            if (tm.uniforms.uEyeGroundElevM) {
              tm.uniforms.uEyeGroundElevM.value = ground;
              tm.uniforms.uEyeGroundValid.value = 1;
            }
          }
        }
        if (curEye) {
          if (
            !noiseOriginRef.current ||
            Math.hypot(
              localOffsetM({ latitude: noiseOriginRef.current.lat, longitude: noiseOriginRef.current.lng }, curEye.latitude, curEye.longitude).eastM,
              localOffsetM({ latitude: noiseOriginRef.current.lat, longitude: noiseOriginRef.current.lng }, curEye.latitude, curEye.longitude).northM,
            ) > 10_000
          ) {
            noiseOriginRef.current = { lat: curEye.latitude, lng: curEye.longitude };
          }
          const nOff = localOffsetM({ latitude: noiseOriginRef.current.lat, longitude: noiseOriginRef.current.lng }, curEye.latitude, curEye.longitude);
          terrainFieldRef.current.setNoiseEyeOffset?.(nOff.eastM, -nOff.northM);
        }
        terrainFieldRef.current.setUrbanEyeOffset?.(uOff.eastM, -uOff.northM);
        seaPlaneRef.current?.setWaterMaskEyeOffset?.(uOff.eastM, -uOff.northM);
      }
      if (farHorizonFieldRef.current) {
        const farVisible = Boolean(terrainFieldRef.current?.mesh.visible);
        const te = terrainFieldRef.current?.material.uniforms;
        updateFarHorizonEye(farHorizonFieldRef.current, camera, altitudeM, farVisible, te && te.uEyeGroundValid?.value > 0.5 ? Number(te.uEyeGroundElevM.value) : undefined);
        if (farVisible) {
          const farInteracting =
            isSlidingRef.current ||
            eyeMovingRef.current ||
            volInteractingRef.current ||
            performance.now() < trackingActiveUntilRef.current;
          farHorizonFieldRef.current.notifyCamera(effectiveAz, camera.fov, camera.aspect, farInteracting);
        }
      }
      if (buildingFieldRef.current) {
        const bc = bldCenterRef.current;
        const bldFresh = buildingLoadedKeyRef.current !== null || buildingFieldRef.current.hasGeometry();
        const bOff = curEye ? localOffsetM({ latitude: bc.lat, longitude: bc.lng }, curEye.latitude, curEye.longitude) : { eastM: 0, northM: 0 };
        buildingFieldRef.current.setMoving?.(eyeMovingRef.current);
        buildingFieldRef.current.material.uniforms.uEyeHeightM.value = altitudeM;
        buildingFieldRef.current.setEyeOffset(bOff.eastM, -bOff.northM); buildingFieldRef.current.setUrbanEyeOffset?.(uOff.eastM, -uOff.northM);
        const bldInRange = Math.hypot(bOff.eastM, bOff.northM) < 2500;
        const bldAerialVisible = altitudeM <= 900;
        buildingFieldRef.current.setVisible(Boolean(layersRef.current.buildings) && bldFresh && bldInRange && bldAerialVisible);
        const hm = buildingFieldRef.current.heightMap();
        terrainFieldRef.current?.setBuildingHeightMap?.(hm.texture, hm.halfM, hm.deckTexture);
        terrainFieldRef.current?.setBuildingEyeOffset?.(bOff.eastM, -bOff.northM);
        updateBuildingFieldEye(buildingFieldRef.current, camera);
        {
          // 다리 상판(물길 시험판)의 밤 바탕빛 — 땅과 같은 도시 불빛 지도를 읽게
          const bu = buildingFieldRef.current.material.uniforms, tu = terrainFieldRef.current?.material.uniforms;
          if (bu.uCityPatchTex && tu) for (const k2 of ['uCityPatchTex', 'uCityPatchValid', 'uCityPatchHalfM', 'uCityPatchScale', 'uFarUrban']) bu[k2].value = tu[k2].value;
        }
      }
      if (seaPlaneRef.current) {
        updateSeaPlaneEye(seaPlaneRef.current, camera);
        if (seaPlaneRef.current.material.uniforms.uEyeHeightM) {
          seaPlaneRef.current.material.uniforms.uEyeHeightM.value = altitudeM;
        }
        if (!volDrewRef.current) { seaPlaneRef.current.distMesh.visible = false; seaPlaneRef.current.litMesh.visible = false; }
      }
      const fastShadow = isSlidingRef.current || eyeMovingRef.current || volInteractingRef.current || performance.now() < trackingActiveUntilRef.current;
      const bakeMs = bakeTerrainFrame(rendererRef.current, terrainFieldRef.current, buildingFieldRef.current, fastShadow) ?? 0;
      return { altitudeM, effectiveAz, effectiveElev, bakeMs };
    };

  return { ADAPT_MIN, ADAPT_MAX, ADAPT_STEP, ADAPT_SLOW_MS, ADAPT_FAST_MS, ADAPT_WINDOW, adaptAccMs, adaptCount, adaptLastTs, adaptSettle, syncBufferSize, stepAdaptiveSoftScale, applyTrackingStep, syncCameraPoseAndSurfaceOffsets };
}
export type GK2 = GK1 & ReturnType<typeof glStage1>;
