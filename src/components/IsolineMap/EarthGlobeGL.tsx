/**
 * EarthGlobeGL.tsx — 우주 모드 지구본의 3D 폴리곤 지형 · 해양 광학 · 밤하늘 셰이더 레이어.
 *
 * - 번들된 전 지구 고도·해저 수심(assets/dem/base_terrarium_z0.png)으로 실제 3D 구면 폴리곤
 *   정점을 변위(고산·산맥 입체 폴리곤)하고, 위도·경도·고도·경사도 기반 토질/식생/암석/설선 색을 입힙니다.
 * - 바다는 해저 수심에 따른 Beer-Lambert 흡수·산란, 스넬 법칙 굴절, 프레넬 반사 및 태양 반사광을 계산합니다.
 * - 태양이 닿지 않는 밤 영역은 대기 박명(Rayleigh/Mie) 산란과 우주 시점 암부 대비, NASA 야간 불빛을 표현합니다.
 */
import React, { useEffect, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { GLView, type ExpoWebGLRenderingContext } from 'expo-gl';
import { Renderer } from 'expo-three';
import * as THREE from 'three';
import { setGlobeAsset, resetGlobeAssets, type GlobeAssetName } from './globeAssetStatus';
import { perfMark } from '../../utils/perf/appPerf';
import { getCachedNightLights, loadNightLights } from '../../utils/buildings/nightLightsAsset';
import { hasNightLightData } from '../../utils/buildings/cityLightMap';
import { GLOBE_VERT_EXAG } from './globeScale';
import { computeEqToCamMatrix, createSpaceMilkyWay, createSpaceStarFieldAsync, updateSpacePlanets, type SpaceMilkyWayHandle, type SpaceStarFieldHandle } from './SpaceBackdropGL';
import { peekGlobalWindAtlasTexture, loadGlobalWindAtlasTexture } from '../../utils/weather/globalWindCirculation';
import { setVolumetricStatus } from '../../engine';
import { EARTH_VERT, EARTH_FRAG } from './EarthGlobeShaders';
import { createGlobalCloudUniforms, syncGlobalCloudUniforms } from '../../utils/weather/globalCloudGrid';
import { createGlobeLocalDetailController, createGlobeLocalDetailUniforms, type GlobeLocalDetailController } from './globeLocalDetail';
import { GLOBE_LOD_RENDER_SCALE, GlobeScaledBlitter } from './globeScaledBlit';
import type { CloudPathData } from '../../utils/weather/weather';
import { instrumentGlCalls } from '../../utils/perf/glCallStats';
import { createStaggeredShaderCompiler } from '../../utils/perf/staggeredShaderCompiler';
import { isAppForeground, useAppActive, waitForAppActive } from '../../hooks/useAppActive';
import { cloudMonthOf, getBaseDemAsync, getLandMaskAsync, loadEarthAlbedoTexture, loadEarthBathyTexture, loadEarthCloudClimTexture, loadEarthElevTexture, loadEarthLandSdfTexture, sunEarthOf, yieldFrame } from './EarthGlobeGLAssets';
import { AtmosphereShell, Props, buildNightTextureAsync, createAtmosphereShell, getEarthTerrainGeometryAsync, readEarthNightTexDiskCache, updateAtmosphereShell } from './EarthGlobeGLGeo';
export { cloudMonthOf, getBaseDemAsync, getBaseDemSync, getLandMaskAsync, getLandMaskSync, loadEarthAlbedoTexture, loadEarthBathyTexture, loadEarthCloudClimTexture, loadEarthElevTexture, loadEarthLandSdfTexture, sunEarthOf } from './EarthGlobeGLAssets';
export type { AtmosphereShell } from './EarthGlobeGLGeo';
export { createAtmosphereShell, getEarthTerrainGeometry, updateAtmosphereShell } from './EarthGlobeGLGeo';

const smoothstepNum = (e0: number, e1: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

const areEarthGlobePropsEqual = (a: Props, b: Props) =>
  a.width === b.width && a.height === b.height && a.cx === b.cx && a.cy === b.cy && a.radius === b.radius &&
  (a.morph ?? 1) === (b.morph ?? 1) && (a.opacity ?? 1) === (b.opacity ?? 1) &&
  a.rotate[0] === b.rotate[0] && a.rotate[1] === b.rotate[1] && (a.rotate[2] ?? 0) === (b.rotate[2] ?? 0) &&
  a.subsolar.latitude === b.subsolar.latitude && a.subsolar.longitude === b.subsolar.longitude &&
  (a.selectedDate?.getTime() ?? 0) === (b.selectedDate?.getTime() ?? 0) &&
  (a.showClouds ?? true) === (b.showClouds ?? true) && (a.showCloudShadow ?? true) === (b.showCloudShadow ?? true) &&
  (a.sublunar?.latitude ?? null) === (b.sublunar?.latitude ?? null) && (a.sublunar?.longitude ?? null) === (b.sublunar?.longitude ?? null) &&
  (a.moonFraction ?? 0.5) === (b.moonFraction ?? 0.5) && (a.auroraKp ?? 2) === (b.auroraKp ?? 2) &&
  (a.showAurora ?? true) === (b.showAurora ?? true) && (a.groundGrain ?? true) === (b.groundGrain ?? true) &&
  (a.groundGrainCell ?? 2) === (b.groundGrainCell ?? 2) && (a.cloudRing ?? null) === (b.cloudRing ?? null) &&
  (a.cloudRingCenter?.lat ?? null) === (b.cloudRingCenter?.lat ?? null) && (a.cloudRingCenter?.lon ?? null) === (b.cloudRingCenter?.lon ?? null) &&
  a.onReadyChange === b.onReadyChange;

export const EarthGlobeGL = React.memo(function EarthGlobeGL({
  width,
  height,
  cx,
  cy,
  radius,
  morph = 1,
  rotate,
  subsolar,
  selectedDate,
  opacity = 1,
  showClouds = true,
  showCloudShadow = true,
  sublunar = null,
  moonFraction = 0.5,
  auroraKp = 2,
  showAurora = true,
  groundGrain = true,
  groundGrainCell = 2, cloudRing = null, cloudRingCenter = null,
  onReadyChange,
}: Props) {
  const glRef = useRef<ExpoWebGLRenderingContext | null>(null);
  const rendererRef = useRef<Renderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.OrthographicCamera | null>(null);
  const skySceneRef = useRef<THREE.Scene | null>(null);
  const skyCameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const milkyWayRef = useRef<SpaceMilkyWayHandle | null>(null);
  const starFieldRef = useRef<SpaceStarFieldHandle | null>(null);
  const eqToCamRef = useRef(new THREE.Matrix3()), tmpRotMat4Ref = useRef(new THREE.Matrix4()), blitterRef = useRef(new GlobeScaledBlitter());
  const meshRef = useRef<THREE.Mesh | null>(null);
  const shellRef = useRef<AtmosphereShell | null>(null);
  const matRef = useRef<THREE.ShaderMaterial | null>(null); const localDetailRef = useRef<GlobeLocalDetailController | null>(null);
  const lastMotionKeyRef = useRef('');
  const lodRef = useRef(0);
  const cloudRevealRef = useRef(1);
  const cloudRevealRafRef = useRef<number | null>(null);
  const albedoMonthRef = useRef(-1);
  const albedoLoadSeq = useRef(0);
  const lodTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelCloudReveal = () => {
    if (cloudRevealRafRef.current != null) {
      cancelAnimationFrame(cloudRevealRafRef.current);
      cloudRevealRafRef.current = null;
    }
  };
  const readyRef = useRef(false);
  const onReadyCbRef = useRef(onReadyChange);
  onReadyCbRef.current = onReadyChange;

  const propsRef = useRef({ width, height, cx, cy, radius, morph, rotate, subsolar, selectedDate, opacity, showClouds, showCloudShadow, sublunar, moonFraction, auroraKp, showAurora, groundGrain, groundGrainCell, cloudRing, cloudRingCenter });
  propsRef.current = { width, height, cx, cy, radius, morph, rotate, subsolar, selectedDate, opacity, showClouds, showCloudShadow, sublunar, moonFraction, auroraKp, showAurora, groundGrain, groundGrainCell, cloudRing, cloudRingCenter };

  const appActive = useAppActive();

  const renderNow = (force = false) => {
    if (!isAppForeground()) return;
    const gl = glRef.current;
    const r = rendererRef.current;
    const s = sceneRef.current;
    const c = cameraRef.current;
    const mesh = meshRef.current;
    const m = matRef.current;
    if (!gl || !r || !s || !c || !mesh || !m) return;
    const p = propsRef.current;
    if (!force && p.opacity <= 0.001) return;

    // 움직임 감지: 돌리기 · 확대 · 시간 바꾸기로 값이 달라진 프레임은 가벼운 셰이더(uLod 1) + 반투명 구름(uCloudReveal 0),
    // 0.18 초 멈추면 전체 품질(uLod 0)을 1프레임만 오프스크린에 구운 뒤, 380ms 동안 블릿 크로스페이드로 부드럽게 복원.
    const motionKey = `${p.rotate[0].toFixed(3)}|${p.rotate[1].toFixed(3)}|${(p.rotate[2] ?? 0).toFixed(3)}|${p.radius.toFixed(2)}|${p.morph.toFixed(4)}|${p.selectedDate?.getTime() ?? 0}`;
    if (motionKey !== lastMotionKeyRef.current) {
      const first = lastMotionKeyRef.current === '';
      lastMotionKeyRef.current = motionKey;
      if (!first) {
        cancelCloudReveal();
        blitterRef.current.clearPrev();
        lodRef.current = 1;
        cloudRevealRef.current = 0;
        if (lodTimerRef.current) clearTimeout(lodTimerRef.current);
        lodTimerRef.current = setTimeout(() => {
          lodTimerRef.current = null;
          blitterRef.current.capturePrev();
          lodRef.current = 0;
          cloudRevealRef.current = 0;
          // 고품질(uLod=0, uCloudReveal=1) 프레임을 오프스크린 RT에 단 1회만 렌더합니다.
          renderNow();
          const startMs = Date.now();
          const DURATION_MS = 380;
          const stepReveal = () => {
            if (lodRef.current !== 0 || !isAppForeground()) {
              cloudRevealRafRef.current = null;
              return;
            }
            const t = Math.min(1, (Date.now() - startMs) / DURATION_MS);
            // ease-out cubic: 등시선 페이드와 비슷한 부드러운 복원
            cloudRevealRef.current = 1 - Math.pow(1 - t, 3);
            const rCur = rendererRef.current;
            const glCur = glRef.current;
            if (rCur && glCur && blitterRef.current.blitCrossfade(rCur as unknown as THREE.WebGLRenderer, cloudRevealRef.current)) {
              glCur.endFrameEXP();
            } else {
              renderNow(true);
            }
            if (t < 1) {
              cloudRevealRafRef.current = requestAnimationFrame(stepReveal);
            } else {
              blitterRef.current.clearPrev();
              cloudRevealRafRef.current = null;
            }
          };
          cloudRevealRafRef.current = requestAnimationFrame(stepReveal);
        }, 180);
      }
    } else if (!force && cloudRevealRafRef.current !== null && blitterRef.current.isActive()) {
      return;
    }
    m.uniforms.uLod.value = lodRef.current;
    m.uniforms.uCloudReveal.value = lodRef.current > 0 ? 0 : (blitterRef.current.isActive() ? 1 : cloudRevealRef.current);
    m.uniforms.uCloudsOn.value = p.showClouds ? 1 : 0;
    m.uniforms.uAuroraKp.value = p.auroraKp;
    m.uniforms.uAuroraOn.value = p.showAurora ? 1 : 0;
    m.uniforms.uShadowOn.value = p.showCloudShadow && p.showClouds ? 1 : 0;
    m.uniforms.uGroundGrain.value = p.groundGrain ? 1 : 0;
    m.uniforms.uGroundGrainCell.value = Math.max(1, p.groundGrainCell);

    r.setPixelRatio(1);
    r.setSize(gl.drawingBufferWidth, gl.drawingBufferHeight, false);
    r.setViewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    c.left = -p.width / 2;
    c.right = p.width / 2;
    c.top = p.height / 2;
    c.bottom = -p.height / 2;
    c.near = 0.1;
    c.far = Math.max(100, p.radius * 8);
    c.position.set(0, 0, Math.max(10, p.radius * 4));
    c.updateProjectionMatrix();

    const RAD = Math.PI / 180;
    const r0 = p.rotate[0];
    const r1 = p.rotate[1];
    const r2 = p.rotate[2] ?? 0;

    // d3.geoOrthographic().rotate([r0, r1, r2]) 와 1:1 일치하는 ZXY 오일러 회전
    mesh.position.set(p.cx - p.width / 2, p.height / 2 - p.cy, 0);
    mesh.scale.setScalar(Math.max(1, p.radius));
    mesh.rotation.order = 'ZXY';
    mesh.rotation.set(-r1 * RAD, r0 * RAD, r2 * RAD);

    const camDirOf = (latDeg: number, lonDeg: number) => {
      const dLon = (lonDeg + r0) * RAD;
      const sLat = latDeg * RAD;
      const cLat = -r1 * RAD;
      const sx = Math.cos(sLat) * Math.sin(dLon);
      const sy0 = Math.cos(cLat) * Math.sin(sLat) - Math.sin(cLat) * Math.cos(sLat) * Math.cos(dLon);
      const sz = Math.sin(cLat) * Math.sin(sLat) + Math.cos(cLat) * Math.cos(sLat) * Math.cos(dLon);
      const roll = r2 * RAD;
      const cr = Math.cos(roll);
      const sr = Math.sin(roll);
      return [sx * cr - sy0 * sr, sx * sr + sy0 * cr, sz] as const;
    };
    const [sunCamX, sunCamY, sunCamZ] = camDirOf(p.subsolar.latitude, p.subsolar.longitude);
    const curDate = p.selectedDate ?? new Date();

    m.uniforms.uMorph.value = p.morph;
    (m.uniforms.uSizePx.value as THREE.Vector2).set(p.width, p.height);
    (m.uniforms.uCenterPx.value as THREE.Vector2).set(p.cx, p.cy);
    m.uniforms.uRadiusPx.value = p.radius;
    (m.uniforms.uRotateDeg.value as THREE.Vector3).set(r0, r1, r2);
    (m.uniforms.uSunDir.value as THREE.Vector3).set(sunCamX, sunCamY, sunCamZ).normalize();
    m.uniforms.uOpacity.value = p.opacity;
    m.uniforms.uSunDeclDeg.value = p.subsolar.latitude;
    m.uniforms.uTimeHours.value = (curDate.getTime() / 3600000) % 2400;
    m.uniforms.uCloudMonth.value = cloudMonthOf(curDate);
    m.uniforms.uSunEarth.value = sunEarthOf(p.subsolar.latitude, p.subsolar.longitude);
    const windTex = peekGlobalWindAtlasTexture(curDate.getUTCFullYear());
    if (!windTex) void loadGlobalWindAtlasTexture(curDate.getUTCFullYear()); // 같은 약속을 돌려받으므로 반복 호출 안전
    else if (m.uniforms.uWindTex.value !== windTex) {
      m.uniforms.uWindTex.value = windTex;
      m.uniforms.uWindValid.value = 1;
    } syncGlobalCloudUniforms(m.uniforms, curDate.getTime(), () => renderNow());
    if (p.sublunar) {
      const [mx, my, mz] = camDirOf(p.sublunar.latitude, p.sublunar.longitude);
      (m.uniforms.uMoonDir.value as THREE.Vector3).set(mx, my, mz).normalize();
      (m.uniforms.uMoonEarth.value as THREE.Vector3).copy(sunEarthOf(p.sublunar.latitude, p.sublunar.longitude));
      m.uniforms.uMoonLit.value = p.moonFraction;
      m.uniforms.uMoonValid.value = 1;
    } else {
      m.uniforms.uMoonValid.value = 0;
    }
    mesh.updateMatrixWorld();
    (m.uniforms.uEarthToCam.value as THREE.Matrix3).setFromMatrix4(tmpRotMat4Ref.current.extractRotation(mesh.matrixWorld)); localDetailRef.current?.syncView({ renderer: r as unknown as THREE.WebGLRenderer, centerLat: -r1, centerLon: -r0, radiusPx: p.radius, visible: p.opacity > 0.001, isMoving: lodRef.current > 0, onUpdated: () => renderNow() }); localDetailRef.current?.syncLocalCloud({ ring: p.cloudRing ?? null, center: p.cloudRingCenter ?? null, timeMs: curDate.getTime(), onUpdated: () => renderNow() });
    if (shellRef.current) {
      updateAtmosphereShell(shellRef.current, {
        x: mesh.position.x, y: mesh.position.y, z: -Math.max(10, p.radius * 2), radius: Math.max(1, p.radius),
        sunCam: m.uniforms.uSunDir.value as THREE.Vector3, opacity: p.opacity,
        exposure: m.uniforms.uExposure.value as number, morph: p.morph,
        groundGrain: p.groundGrain ? 1 : 0, groundGrainCell: Math.max(1, p.groundGrainCell),
      });
    }

    const renderScale = blitterRef.current.begin(r as unknown as THREE.WebGLRenderer, gl.drawingBufferWidth, gl.drawingBufferHeight, lodRef.current > 0, p.groundGrain, p.groundGrainCell);
    r.setClearColor(0x000000, 0);
    r.clear(true, true, false);

    // Pass 1: 심우주 배경 (은하수 + 6.5등급 별 + 5대 행성 + 카메라 동적 노출)
    const skyOpacity = p.morph >= 0.9 ? Math.min(1, (p.morph - 0.9) / 0.1) * p.opacity : 0;
    const skyScene = skySceneRef.current;
    const skyCam = skyCameraRef.current;
    const mw = milkyWayRef.current;
    const sf = starFieldRef.current;
    if (skyOpacity > 0.005 && skyScene && skyCam && mw && sf) {
      const f = Math.max(p.width, p.height) * 0.9;
      skyCam.fov = (2 * Math.atan((p.height * 0.5) / Math.max(1, f)) * 180) / Math.PI;
      skyCam.aspect = Math.max(0.1, p.width / Math.max(1, p.height));
      skyCam.updateProjectionMatrix();

      computeEqToCamMatrix(curDate, p.rotate, eqToCamRef.current);
      updateSpacePlanets(sf, curDate);

      // 우주 카메라 동적 노출: 낮 지구 면적 + 시야 내 비차폐 태양에 따라 부드럽게 노출 조절 (급격한 on/off 방지)
      const earthFill = Math.max(0.25, Math.min(1.0, p.radius / (Math.min(p.width, p.height) * 0.42)));
      const earthGlare = smoothstepNum(-0.35, 0.55, sunCamZ) * earthFill;
      let sunInView = 0;
      if (sunCamZ < -0.02) {
        const zFade = smoothstepNum(-0.02, -0.22, sunCamZ);
        const sunSx = p.cx + (sunCamX / -sunCamZ) * f;
        const sunSy = p.cy - (sunCamY / -sunCamZ) * f;
        const edgeX = Math.min(smoothstepNum(-80, 40, sunSx), smoothstepNum(p.width + 80, p.width - 40, sunSx));
        const edgeY = Math.min(smoothstepNum(-80, 40, sunSy), smoothstepNum(p.height + 80, p.height - 40, sunSy));
        const limbClear = smoothstepNum(p.radius * 0.94, p.radius * 1.18, Math.hypot(sunSx - p.cx, sunSy - p.cy));
        sunInView = zFade * edgeX * edgeY * limbClear;
      }
      const totalLight = Math.min(1, earthGlare * 0.45 + sunInView * 0.55);
      const exposure = 1.25 * (1 - totalLight) + 0.68 * totalLight;
      const dpr = Math.max(1, gl.drawingBufferWidth / Math.max(1, p.width)) * renderScale;

      (mw.material.uniforms.uEqToCam.value as THREE.Matrix3).copy(eqToCamRef.current);
      mw.material.uniforms.uExposure.value = exposure;
      mw.material.uniforms.uOpacity.value = skyOpacity;
      (mw.material.uniforms.uSunCamDir.value as THREE.Vector3).set(sunCamX, sunCamY, sunCamZ).normalize();
      mw.material.uniforms.uSunVisible.value = sunInView;

      (sf.material.uniforms.uEqToCam.value as THREE.Matrix3).copy(eqToCamRef.current);
      sf.material.uniforms.uExposure.value = exposure;
      sf.material.uniforms.uOpacity.value = skyOpacity;
      sf.material.uniforms.uPixelRatio.value = dpr;
      (sf.material.uniforms.uSunCamDir.value as THREE.Vector3).set(sunCamX, sunCamY, sunCamZ).normalize();
      sf.material.uniforms.uSunVisible.value = sunInView;

      r.render(skyScene, skyCam);
    }

    // Pass 2: 3D 지구본 (심우주 배경을 깊이 버퍼 초기화 후 정확히 가림)
    r.clearDepth();
    r.render(s, c);
    blitterRef.current.end(r as unknown as THREE.WebGLRenderer, lodRef.current > 0 ? 1 : cloudRevealRef.current);
    gl.endFrameEXP();
  };

  useEffect(() => {
    if (!appActive) {
      if (lodTimerRef.current) { clearTimeout(lodTimerRef.current); lodTimerRef.current = null; }
      cancelCloudReveal();
      return;
    }
    renderNow();
  }, [appActive]);

  const r0 = rotate[0];
  const r1 = rotate[1];
  const r2 = rotate[2] ?? 0;
  const dateMs = selectedDate?.getTime() ?? 0;
  const sublunarLat = sublunar?.latitude ?? null;
  const sublunarLon = sublunar?.longitude ?? null;
  const ringLat = cloudRingCenter?.lat ?? null;
  const ringLon = cloudRingCenter?.lon ?? null;
  useEffect(() => {
    if (cloudRevealRafRef.current !== null && propsRef.current.opacity > 0.001) {
      cancelCloudReveal();
      blitterRef.current.clearPrev();
    }
    renderNow();
  }, [width, height, cx, cy, radius, morph, r0, r1, r2, subsolar.latitude, subsolar.longitude, dateMs, opacity, showClouds, showCloudShadow, sublunarLat, sublunarLon, moonFraction, auroraKp, showAurora, groundGrain, groundGrainCell, cloudRing, ringLat, ringLon]);

  // 달이 바뀌면(시간 슬라이더 · 날짜 선택) 그 달의 지표 그림으로 바꿈 — 섞지 않고 통째로(요청). 빠르게 넘길 때는 마지막 달만 반영.
  const albedoMonth = (selectedDate ?? new Date()).getUTCMonth();
  useEffect(() => {
    const mat = matRef.current;
    if (!mat || albedoMonthRef.current < 0 || albedoMonthRef.current === albedoMonth) return;
    albedoMonthRef.current = albedoMonth;
    const seq = ++albedoLoadSeq.current;
    void loadEarthAlbedoTexture(new Date(Date.UTC(2004, albedoMonth, 15))).then((tex) => {
      if (!tex || seq !== albedoLoadSeq.current || matRef.current !== mat) { tex?.dispose(); return; }
      const old = mat.uniforms.uAlbedoTex.value as THREE.Texture | null;
      mat.uniforms.uAlbedoTex.value = tex;
      mat.uniforms.uAlbedoValid.value = 1;
      old?.dispose();
      renderNow();
    });
  }, [albedoMonth]);

  useEffect(() => () => {
    if (lodTimerRef.current) clearTimeout(lodTimerRef.current);
    cancelCloudReveal();
    setVolumetricStatus({ globePrewarming: false });
    readyRef.current = false;
    onReadyCbRef.current?.(false); localDetailRef.current?.dispose(rendererRef.current as unknown as THREE.WebGLRenderer | null); localDetailRef.current = null;
    blitterRef.current.dispose();
    milkyWayRef.current?.dispose();
    starFieldRef.current?.dispose();
    if (shellRef.current) {
      shellRef.current.mesh.geometry?.dispose();
      shellRef.current.mat?.dispose();
      shellRef.current = null;
    }
    const mat = matRef.current;
    if (mat) {
      for (const k of ['uDemTex', 'uLandTex', 'uAlbedoTex', 'uCloudClimTex', 'uElevTex', 'uBathyTex', 'uNightTex'] as const) {
        const t = mat.uniforms[k]?.value as THREE.Texture | null | undefined;
        if (t) {
          t.dispose();
          mat.uniforms[k].value = null;
        }
      }
      mat.dispose();
    }
    rendererRef.current?.dispose();
    glRef.current = rendererRef.current = sceneRef.current = cameraRef.current = null;
    skySceneRef.current = skyCameraRef.current = milkyWayRef.current = starFieldRef.current = null;
    meshRef.current = matRef.current = null;
  }, []);

  const onContextCreate = async (gl: ExpoWebGLRenderingContext) => {
    perfMark("지구본:컨텍스트 시작");
    instrumentGlCalls(gl, 'globe');
    glRef.current = gl;
    const p = propsRef.current;
    const renderer = new Renderer({ gl });
    // 링크 직후 getProgramInfoLog 동기 블로킹 방지(expo-gl 배치 대기 제거)
    renderer.debug.checkShaderErrors = false;
    perfMark("지구본:렌더러 만든 뒤");
    renderer.autoClear = false;
    renderer.setPixelRatio(1);
    renderer.setSize(gl.drawingBufferWidth, gl.drawingBufferHeight, false);
    renderer.setClearColor(0x000000, 0);
    rendererRef.current = renderer;
    await yieldFrame();
    if (glRef.current !== gl) return;

    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(
      -p.width / 2,
      p.width / 2,
      p.height / 2,
      -p.height / 2,
      0.1,
      Math.max(100, p.radius * 8),
    );
    camera.position.set(0, 0, Math.max(10, p.radius * 4));

    const skyScene = new THREE.Scene();
    const fInit = Math.max(p.width, p.height) * 0.9;
    const skyCamera = new THREE.PerspectiveCamera(
      (2 * Math.atan((p.height * 0.5) / Math.max(1, fInit)) * 180) / Math.PI,
      Math.max(0.1, p.width / Math.max(1, p.height)),
      1,
      1000,
    );
    perfMark("지구본:카메라 뒤");
    const mw = createSpaceMilkyWay();
    skyScene.add(mw.mesh);
    milkyWayRef.current = mw;
    await yieldFrame();
    if (glRef.current !== gl) { mw.dispose(); return; }

    const sf = await createSpaceStarFieldAsync(8);
    if (glRef.current !== gl) { sf.dispose(); return; }
    skyScene.add(sf.points);
    perfMark("지구본:은하수·별 뒤");
    skySceneRef.current = skyScene;
    skyCameraRef.current = skyCamera;
    starFieldRef.current = sf;
    await yieldFrame();
    if (glRef.current !== gl) return;

    const mat = new THREE.ShaderMaterial({
      vertexShader: EARTH_VERT,
      fragmentShader: EARTH_FRAG,
      transparent: true,
      depthTest: true,
      depthWrite: true,
      uniforms: {
        uMorph: { value: p.morph },
        uSizePx: { value: new THREE.Vector2(p.width, p.height) },
        uCenterPx: { value: new THREE.Vector2(p.cx, p.cy) },
        uRadiusPx: { value: p.radius },
        uRotateDeg: { value: new THREE.Vector3(p.rotate[0], p.rotate[1], p.rotate[2] ?? 0) },
        uSunDir: { value: new THREE.Vector3(0.4, 0.2, 0.85) },
        uDemTex: { value: null },
        uDemValid: { value: 0 },
        uLandTex: { value: null },
        uLandValid: { value: 0 },
        uNightTex: { value: null },
        uNightValid: { value: 0 },
        uOpacity: { value: p.opacity },
        uSunDeclDeg: { value: p.subsolar.latitude },
        uTimeHours: { value: ((p.selectedDate ?? new Date()).getTime() / 3600000) % 2400 },
        uAtmos: { value: 1 },
        uExposure: { value: 1.4 },
        uAlbedoTex: { value: null },
        uAlbedoValid: { value: 0 },
        uBathyTex: { value: null },
        uBathyValid: { value: 0 },
        uCloudClimTex: { value: null },
        uCloudClimValid: { value: 0 },
        uCloudMonth: { value: cloudMonthOf(p.selectedDate ?? new Date()) },
        uSunEarth: { value: sunEarthOf(p.subsolar.latitude, p.subsolar.longitude) },
        uEarthToCam: { value: new THREE.Matrix3() },
        // 아틀라스는 디스크 캐시에서 읽거나 조각내어 계산(예전: 여기서 JS 를 3.4 s 붙잡았음). 준비되면 update 에서 연결.
        uWindTex: { value: peekGlobalWindAtlasTexture((p.selectedDate ?? new Date()).getUTCFullYear()) },
        uWindValid: { value: peekGlobalWindAtlasTexture((p.selectedDate ?? new Date()).getUTCFullYear()) ? 1 : 0 },
        uCloudsOn: { value: 1 },
        uMoonEarth: { value: new THREE.Vector3(1, 0, 0) },
        uMoonDir: { value: new THREE.Vector3(0, 0, 1) },
        uMoonLit: { value: 0.5 },
        uMoonValid: { value: 0 },
        uAuroraKp: { value: 2 },
        uAuroraOn: { value: 1 },
        uShadowOn: { value: 1 },
        uCloudLess: { value: 0.6 },
        uLod: { value: 0 },
        uCloudReveal: { value: 1 },
        uElevTex: { value: null },
        uElevValid: { value: 0 },
        uVertExag: { value: GLOBE_VERT_EXAG },
        uGroundGrain: { value: p.groundGrain ? 1 : 0 },
        uGroundGrainCell: { value: Math.max(1, p.groundGrainCell) }, ...createGlobeLocalDetailUniforms(), ...createGlobalCloudUniforms(),
      },
    });

    sceneRef.current = scene;
    cameraRef.current = camera;
    matRef.current = mat; localDetailRef.current = createGlobeLocalDetailController(mat.uniforms);
    await yieldFrame();
    if (matRef.current !== mat) return;

    setVolumetricStatus({ globePrewarming: true });
    try {
      perfMark('지구본:준비 시작');
      const dem = await getBaseDemAsync();
      perfMark('지구본:DEM 준비됨');
      if (matRef.current !== mat) return;
      const lm = await getLandMaskAsync();
      perfMark('지구본:육지 마스크 준비됨');
      if (dem && matRef.current === mat) {
        const geo = await getEarthTerrainGeometryAsync(dem, lm);
        perfMark('지구본:지형 격자 준비됨');
        if (matRef.current !== mat) return;
        const mesh = new THREE.Mesh(geo, mat);
        scene.add(mesh);
        meshRef.current = mesh;
        const shell = createAtmosphereShell();
        scene.add(shell.mesh);
        shellRef.current = shell;

        const tex = new THREE.DataTexture(dem.rgba, dem.w, dem.h, THREE.RGBAFormat);
        tex.colorSpace = THREE.NoColorSpace;
        tex.minFilter = THREE.NearestFilter;
        tex.magFilter = THREE.NearestFilter;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.needsUpdate = true;
        mat.uniforms.uDemTex.value = tex;
        mat.uniforms.uDemValid.value = 1;

        if (lm) {
          const landTex = new THREE.DataTexture(lm.rgba, lm.w, lm.h, THREE.RGBAFormat);
          landTex.colorSpace = THREE.NoColorSpace;
          landTex.minFilter = THREE.LinearFilter;
          landTex.magFilter = THREE.LinearFilter;
          landTex.wrapS = THREE.RepeatWrapping;
          landTex.wrapT = THREE.ClampToEdgeWrapping;
          landTex.needsUpdate = true;
          mat.uniforms.uLandTex.value = landTex;
          mat.uniforms.uLandValid.value = 1;
        }

        // 4개 지구본 셰이더(은하수·별·대기림·지구본 본체)를 한 프레임에 몰지 않고 프레임당 1개씩 분할 링크합니다.
        const globeCompiler = createStaggeredShaderCompiler('EarthGlobeGL');
        globeCompiler.enqueueMany([
          { id: 'mw', label: 'globe:milkyWay', object: mw.mesh, camera: skyCamera, targetScene: skyScene, material: mw.material, priority: 1 },
          { id: 'sf', label: 'globe:starField', object: sf.points, camera: skyCamera, targetScene: skyScene, material: sf.material, priority: 2 },
          { id: 'shell', label: 'globe:atmosphereShell', object: shell.mesh, camera, targetScene: scene, material: shell.mat, priority: 3 },
          { id: 'earth', label: 'globe:earth', object: mesh, camera, targetScene: scene, material: mat, priority: 4 },
        ]);
        const threeRenderer = renderer as unknown as THREE.WebGLRenderer;
        while (globeCompiler.hasPending() && matRef.current === mat) {
          await waitForAppActive();
          if (matRef.current !== mat) break;
          globeCompiler.step(threeRenderer, 1);
          gl.endFrameEXP();
          await new Promise<void>(r => {
            if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => r());
            else setTimeout(r, 16);
          });
        }
        if (matRef.current !== mat) return;

        readyRef.current = true;
        onReadyCbRef.current?.(true);
        renderNow(true);
      }
    } finally {
      setVolumetricStatus({ globePrewarming: false });
    }
    if (matRef.current !== mat) return;

    resetGlobeAssets();
    albedoMonthRef.current = (p.selectedDate ?? new Date()).getUTCMonth();
    // 6개 고해상도 텍스처를 동시에 몰아 올리지 않고 1장씩 양보하며 순차 적재해 컨텍스트 생성 후 JS·GL 정지를 분산합니다.
    const loadSeq = async <T extends THREE.Texture | null>(
      loader: () => Promise<T>,
      assetKey: GlobeAssetName,
      apply: (tex: THREE.Texture) => void,
    ) => {
      if (matRef.current !== mat) return;
      const tex = await loader();
      if (tex && matRef.current !== mat) {
        setGlobeAsset(assetKey, 'dropped');
        tex.dispose();
        return;
      }
      if (tex && matRef.current === mat) {
        apply(tex);
        renderNow();
      }
      await yieldFrame();
    };

    await loadSeq(() => loadEarthAlbedoTexture(propsRef.current.selectedDate ?? new Date()), 'albedo', (albedo) => {
      mat.uniforms.uAlbedoTex.value = albedo;
      mat.uniforms.uAlbedoValid.value = 1;
    });
    await loadSeq(() => loadEarthCloudClimTexture(), 'cloud', (clim) => {
      mat.uniforms.uCloudClimTex.value = clim;
      mat.uniforms.uCloudClimValid.value = 1;
    });
    await loadSeq(() => loadEarthElevTexture(), 'elev', (elev) => {
      mat.uniforms.uElevTex.value = elev;
      mat.uniforms.uElevValid.value = 1;
    });
    await loadSeq(() => loadEarthBathyTexture(), 'bathy', (bathy) => {
      mat.uniforms.uBathyTex.value = bathy;
      mat.uniforms.uBathyValid.value = 1;
    });
    await loadSeq(() => loadEarthLandSdfTexture(), 'sdf', (sdf) => {
      const oldLand = mat.uniforms.uLandTex.value as THREE.Texture | null;
      mat.uniforms.uLandTex.value = sdf;
      mat.uniforms.uLandValid.value = 1;
      if (oldLand && oldLand !== sdf) oldLand.dispose();
    });
    if (matRef.current !== mat) return;
    const diskTex = await readEarthNightTexDiskCache();
    if (diskTex) {
      setGlobeAsset('night', matRef.current === mat ? 'ok' : 'dropped');
      if (matRef.current === mat) {
        mat.uniforms.uNightTex.value = diskTex;
        mat.uniforms.uNightValid.value = 1;
        renderNow();
      } else {
        diskTex.dispose();
      }
    } else {
      const cached = getCachedNightLights();
      const nl = hasNightLightData(cached)
        ? cached
        : await loadNightLights().catch((e) => { setGlobeAsset('night', 'fail', String((e as Error)?.message ?? e).slice(0, 160)); return null; });
      if (nl) setGlobeAsset('night', matRef.current === mat ? 'ok' : 'dropped');
      if (nl && matRef.current === mat) {
        const nightTex = await buildNightTextureAsync(nl);
        if (matRef.current === mat) {
          mat.uniforms.uNightTex.value = nightTex;
          mat.uniforms.uNightValid.value = 1;
          renderNow();
        } else {
          nightTex.dispose();
        }
      }
    }
  };

  return (
    <View collapsable={false} pointerEvents="none" style={StyleSheet.absoluteFill}>
      <GLView
        style={StyleSheet.absoluteFill}
        onContextCreate={onContextCreate}
      />
    </View>
  );
}, areEarthGlobePropsEqual);
