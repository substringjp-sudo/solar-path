/**
 * TerrainBaker.ts — TerrainEngine Layer 2 GPU FBO 패스 매니저.
 *
 * 지형·건물 렌더링 전에 의존성 순서대로 5개의 GPU 사전 굽기(FBO) 패스를 관리합니다:
 *   1. `uAmbTex` (384×384 ×3칸)     — 하늘 보임(AO) · 볼록도 · 16-tap B-스플라인 기울기 + 8방위 지평선 앙각 (DEM 변경 시)
 *   2. `uSunShadowTex` (1×1)        — 해 방위 지평선 능선 (z, D) (해 방위·눈 위치 변경 시)
 *   3. `uBakedShadeTex` (256×256)   — 산 그림자 지평선각(해 RG · 달 BA) (해/달 방위 변경 시)
 *   4. `uBldShadeTex` (512×512)     — 건물 그림자 지평선각(해 RG · 달 BA) (건물/광원 변경 시)
 *   5. `uSurfaceWeatherTex` (512×512) — 지표 기상(R: 지형 적설, G: 비 젖음, B: 눈드리프트, A: 지붕 적설)
 *
 * 모든 베이크 머티리얼은 TerrainField 의 `uniforms` 객체를 공유하며, 각 셰이더는 자기 출력
 * 텍스처 유니폼을 선언하지 않아 WebGL 되먹임(feedback loop) 없이 동작합니다.
 */
import { isBrowserRuntime } from '../../utils/browserRuntime';
import * as THREE from 'three';
import { createTerrainAmbientBake } from '../scene/terrainAmbient';
import {
  SUN_SHADOW_BAKE_VERT,
  SUN_SHADOW_BAKE_FRAG,
  SHADE_MAP_SIZE,
  TERRAIN_SHADE_BAKE_VERT,
  TERRAIN_SHADE_BAKE_FRAG,
  BLD_SHADE_MAP_SIZE,
  TERRAIN_BLD_SHADE_BAKE_FRAG,
  WEATHER_MAP_SIZE,
  TERRAIN_WEATHER_BAKE_FRAG,
  TERRAIN_ATTR_MAP_SIZE,
  TERRAIN_ATTR_BAKE_FRAG,
} from '../scene/TerrainFieldShaders';
import { markCameraEvent } from '../../utils/perf/cameraPerfTrace';

export interface TerrainBakerHandle {
  /** 1) DEM → 하늘 보임(AO)·볼록도·B-스플라인 기울기 (384×384) */
  bakeAmbient: (renderer: THREE.WebGLRenderer) => void;
  /** 1b) DEM → 해안선 근접도(SDF)·모래사장 적합도·절벽/암반 노출도·광역 계곡 습윤도 (384×384, 위치 변경 시 1회) */
  bakeTerrainAttr: (renderer: THREE.WebGLRenderer) => void;
  /** 2~4) 해 능선(1×1) · 산 그림자(256×256) · 건물 그림자(512×512) */
  bakeSunShadow: (renderer: THREE.WebGLRenderer, skipShadeBake?: boolean) => void;
  /** 5) 지표 기상(적설·비 젖음·눈드리프트·지붕 적설, 512×512) */
  bakeSurfaceWeather: (renderer: THREE.WebGLRenderer) => void;
  /** 의존성 순서대로 전체 FBO 패스를 갱신합니다 (ambient → terrainAttr → sunShadow → surfaceWeather). */
  bakeAll: (renderer: THREE.WebGLRenderer, skipShadeBake?: boolean) => void;
  /** 웹 분할 베이크에서 아직 남은 지형 FBO 패스가 있는지 반환합니다. */
  hasPendingBake: () => boolean;
  /** DEM 패치가 교체되었음을 알립니다. */
  markPatchDirty: () => void;
  /** 건물 높이맵이 교체되었음을 알립니다. */
  markBuildingHeightDirty: () => void;
  /** 건물 높이맵이 비어 건물 그림자 캐시를 무효화합니다. */
  resetBuildingShade: () => void;
  /** 해 방위 지평선 능선 텍스처(1×1)와 유효 여부. */
  sunRidge: () => { texture: THREE.Texture; valid: boolean };
  /** 지표 기상 텍스처(512×512)와 유효 여부 — BuildingField 등 외부 메시와 공유. */
  surfaceWeather: () => { texture: THREE.Texture; valid: boolean };
  dispose: () => void;
}

export function createTerrainBaker(
  uniforms: Record<string, THREE.IUniform>,
): TerrainBakerHandle {
  const bakeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const makePass = (
    width: number,
    height: number,
    filter: THREE.MagnificationTextureFilter,
    vertexShader: string,
    fragmentShader: string,
  ) => {
    const rt = new THREE.WebGLRenderTarget(width, height, {
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      minFilter: filter,
      magFilter: filter,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });
    const mat = new THREE.ShaderMaterial({
      uniforms,
      vertexShader,
      fragmentShader,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
    quad.frustumCulled = false;
    const scene = new THREE.Scene();
    scene.add(quad);
    return {
      rt,
      mat,
      quad,
      scene,
      dispose: () => {
        quad.geometry.dispose();
        mat.dispose();
        rt.dispose();
      },
    };
  };

  // 1) DEM 환경광(AO)·볼록도·기울기 (384×384)
  const ambientBake = createTerrainAmbientBake();

  // 1b) 정적 지형 속성맵: 해안선 근접도(R)·모래사장 적합도(G)·해안절벽/암반(B)·광역 계곡 습윤도(A) (384×384)
  const attrPass = makePass(
    TERRAIN_ATTR_MAP_SIZE,
    TERRAIN_ATTR_MAP_SIZE,
    THREE.LinearFilter,
    TERRAIN_SHADE_BAKE_VERT,
    TERRAIN_ATTR_BAKE_FRAG,
  );
  uniforms.uTerrainAttrTex.value = attrPass.rt.texture;

  // 2) 해 방위 지평선 능선 (1×1)
  const ridgePass = makePass(
    1,
    1,
    THREE.NearestFilter,
    SUN_SHADOW_BAKE_VERT,
    SUN_SHADOW_BAKE_FRAG,
  );
  uniforms.uSunShadowTex.value = ridgePass.rt.texture;

  // 3) 산 그림자 지평선각 (256×256)
  const shadePass = makePass(
    SHADE_MAP_SIZE,
    SHADE_MAP_SIZE,
    THREE.LinearFilter,
    TERRAIN_SHADE_BAKE_VERT,
    TERRAIN_SHADE_BAKE_FRAG,
  );
  uniforms.uBakedShadeTex.value = shadePass.rt.texture;

  // 4) 건물 그림자 지평선각 (512×512)
  const bldShadePass = makePass(
    BLD_SHADE_MAP_SIZE,
    BLD_SHADE_MAP_SIZE,
    THREE.LinearFilter,
    TERRAIN_SHADE_BAKE_VERT,
    TERRAIN_BLD_SHADE_BAKE_FRAG,
  );
  uniforms.uBldShadeTex.value = bldShadePass.rt.texture;

  // 5) 지표 기상 (512×512)
  const weatherPass = makePass(
    WEATHER_MAP_SIZE,
    WEATHER_MAP_SIZE,
    THREE.LinearFilter,
    TERRAIN_SHADE_BAKE_VERT,
    TERRAIN_WEATHER_BAKE_FRAG,
  );
  uniforms.uSurfaceWeatherTex.value = weatherPass.rt.texture;

  let patchSerial = 0;
  let bldHeightSerial = 0;
  let bakedAttrKey = '';
  let bakedRidgeKey = '';
  let bakedShadeKey = '';
  let bakedBldShadeKey = '';
  let bakedWeatherKey = '';

  let pendingWebBake = false;

  const bakeAmbient = (renderer: THREE.WebGLRenderer) => {
    const ok = ambientBake.bake(renderer, uniforms);
    uniforms.uAmbTex.value = ok ? ambientBake.texture() : null;
    uniforms.uAmbValid.value = ok ? 1 : 0;
  };

  const runTerrainAttr = (renderer: THREE.WebGLRenderer): boolean => {
    const u = uniforms;
    if (u.uDemValid?.value <= 0.5) {
      u.uTerrainAttrValid.value = 0;
      bakedAttrKey = '';
      return false;
    }
    const seaKey = `${u.uDemFarSeaValid?.value > 0.5 ? 1 : 0}|${u.uDemSeaValid?.value > 0.5 ? 1 : 0}`;
    const attrKey = `${patchSerial}|${u.uAmbValid?.value > 0.5 ? 1 : 0}|${seaKey}`;
    if (attrKey === bakedAttrKey) return false;

    const prev = renderer.getRenderTarget();
    const prevAuto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(attrPass.rt);
    renderer.render(attrPass.scene, bakeCam);
    renderer.setRenderTarget(prev);
    renderer.autoClear = prevAuto;

    u.uTerrainAttrValid.value = 1;
    bakedAttrKey = attrKey;
    return true;
  };

  const bakeTerrainAttr = (renderer: THREE.WebGLRenderer) => {
    runTerrainAttr(renderer);
  };

  const runSunShadow = (
    renderer: THREE.WebGLRenderer,
    skipShadeBake = false,
    maxPasses = Infinity,
  ): boolean => {
    const u = uniforms;
    const hasDem = u.uDemValid?.value > 0.5 || u.uDemFarValid?.value > 0.5;
    const shadeAzStep = skipShadeBake ? 0.035 : 0.01;
    const qs = (x: number) => Math.round(x / shadeAzStep);
    const sunActive = u.uSunAltRad.value > -0.02;
    const moonActive =
      u.uSunAltRad.value < 0.08
      && u.uMoonAltRad.value > 0.002
      && (u.uMoonRadiance.value as THREE.Vector3).lengthSq() > 1e-8;
    const anyDirectShadow = sunActive || moonActive;

    let needRidge = false;
    let needShadeMap = false;
    let ridgeKey = '';
    let shadeKey = '';
    if (!hasDem) {
      u.uSunShadowValid.value = 0;
      u.uBakedShadeValid.value = 0;
      bakedRidgeKey = '';
      bakedShadeKey = '';
    } else {
      const ridgeActive = u.uSunAltRad.value > -0.12;
      if (ridgeActive) {
        const ridgeStepRad = skipShadeBake ? 6e-3 : 3e-5;
        const q = (x: number) => Math.round(x / ridgeStepRad);
        const obs = u.uDemObs?.value as { x: number; y: number } | undefined;
        const qo = (x: number) => Math.round(x / 0.0025);
        ridgeKey = `${patchSerial}|${q(u.uSunAzRad.value)}|${u.uEyeHeightM.value}|${obs ? `${qo(obs.x)},${qo(obs.y)}` : ''}`;
        needRidge = ridgeKey !== bakedRidgeKey;
      }
      shadeKey = u.uDemValid?.value > 0.5 && anyDirectShadow
        ? `${patchSerial}|${u.uShadow.value > 0.5 ? 1 : 0}|${sunActive ? qs(u.uSunAzRad.value) : 'n'}|${moonActive ? qs(u.uMoonAzRad.value) : 'n'}`
        : '';
      needShadeMap = shadeKey !== '' && shadeKey !== bakedShadeKey;
      if (u.uDemValid?.value <= 0.5 || !anyDirectShadow) {
        u.uBakedShadeValid.value = 0;
        bakedShadeKey = '';
      }
    }

    let bldShadeKey = '';
    const hasBldOrDeck = u.uBldHeightValid.value > 0.5 || (u.uDeckHeightValid?.value ?? 0) > 0.5;
    if (!hasBldOrDeck || !anyDirectShadow) {
      u.uBldShadeValid.value = 0;
      bakedBldShadeKey = '';
    } else {
      const deckAltPart = (u.uDeckHeightValid?.value ?? 0) > 0.5
        ? `|d${sunActive ? Math.round(u.uSunAltRad.value / 0.025) : 'n'}|${moonActive ? Math.round(u.uMoonAltRad.value / 0.025) : 'n'}`
        : '';
      bldShadeKey = `${bldHeightSerial}|${u.uDemValid?.value > 0.5 ? patchSerial : 0}|${u.uShadow.value > 0.5 ? 1 : 0}|${sunActive ? qs(u.uSunAzRad.value) : 'n'}|${moonActive ? qs(u.uMoonAzRad.value) : 'n'}${deckAltPart}`;
    }
    const needBldShade = bldShadeKey !== '' && bldShadeKey !== bakedBldShadeKey;

    if (!needRidge && !needShadeMap && !needBldShade) return false;

    const prev = renderer.getRenderTarget();
    const prevAuto = renderer.autoClear;
    renderer.autoClear = false;
    let ran = 0;
    if (needRidge && ran < maxPasses) {
      markCameraEvent('ridgeBake');
      renderer.setRenderTarget(ridgePass.rt);
      renderer.render(ridgePass.scene, bakeCam);
      u.uSunShadowValid.value = 1;
      bakedRidgeKey = ridgeKey;
      ran++;
    }
    if (needShadeMap && ran < maxPasses) {
      markCameraEvent('shadeBake');
      renderer.setRenderTarget(shadePass.rt);
      renderer.render(shadePass.scene, bakeCam);
      u.uBakedShadeValid.value = 1;
      bakedShadeKey = shadeKey;
      ran++;
    }
    if (needBldShade && ran < maxPasses) {
      markCameraEvent('bldShadeBake');
      renderer.setRenderTarget(bldShadePass.rt);
      renderer.render(bldShadePass.scene, bakeCam);
      u.uBldShadeValid.value = 1;
      bakedBldShadeKey = bldShadeKey;
      ran++;
    }
    renderer.setRenderTarget(prev);
    renderer.autoClear = prevAuto;
    return ran > 0;
  };

  const bakeSunShadow = (renderer: THREE.WebGLRenderer, skipShadeBake = false) => {
    runSunShadow(renderer, skipShadeBake);
  };

  const runSurfaceWeather = (renderer: THREE.WebGLRenderer): boolean => {
    const u = uniforms;
    if (u.uDemValid?.value <= 0.5) {
      u.uSurfaceWeatherValid.value = 0;
      bakedWeatherKey = '';
      return false;
    }

    const snowCover = Number(u.uSnowCover?.value ?? 0);
    const snowLineM = Number(u.uSnowLineM?.value ?? 6000);
    const snowBeltM = Number(u.uSnowBeltM?.value ?? 180);
    const snowLatSign = Number(u.uSnowLatSign?.value ?? 1) >= 0 ? 1 : -1;
    const rainWetness = Number(u.uRainWetness?.value ?? 0);
    const ambValid = u.uAmbValid?.value > 0.5 ? 1 : 0;
    const nOff = u.uNoiseEyeOffset?.value as { x: number; y: number } | undefined;
    const qOff = nOff ? `${Math.round(nOff.x / 5)},${Math.round(nOff.y / 5)}` : '0,0';

    const snowActive = snowCover > 0.001 || snowLineM < 4500;
    const shadeValid = u.uBakedShadeValid?.value > 0.5 ? 1 : 0;
    const shadePart = snowActive
      ? `${shadeValid}|${bakedShadeKey}|${Math.round(Number(u.uSunAltRad?.value ?? 0) / 0.05)}`
      : 'dry';

    const weatherKey = `${patchSerial}|${ambValid}|${bakedAttrKey}|${qOff}|${Math.round(snowCover / 0.005)}|${Math.round(snowLineM / 5)}|${Math.round(snowBeltM / 5)}|${snowLatSign}|${Math.round(rainWetness / 0.02)}|${shadePart}`;
    if (weatherKey === bakedWeatherKey) return false;

    const prev = renderer.getRenderTarget();
    const prevAuto = renderer.autoClear;
    renderer.autoClear = false;
    markCameraEvent('weatherBake');
    renderer.setRenderTarget(weatherPass.rt);
    renderer.render(weatherPass.scene, bakeCam);
    renderer.setRenderTarget(prev);
    renderer.autoClear = prevAuto;

    u.uSurfaceWeatherValid.value = 1;
    bakedWeatherKey = weatherKey;
    return true;
  };

  const bakeSurfaceWeather = (renderer: THREE.WebGLRenderer) => {
    runSurfaceWeather(renderer);
  };

  const bakeAll = (renderer: THREE.WebGLRenderer, skipShadeBake = false) => {
    if (isBrowserRuntime()) {
      // Windows ANGLE/D3D11 TDR 방지: DEM 도착 시 6개 FBO 굽기(+셰이더 컴파일)가 한 프레임에 몰리지 않도록
      // 프레임당 최대 1개 패스(ambient는 3칸 중 1칸)만 실행하고, 남은 패스는 다음 프레임으로 이어갑니다.
      bakeAmbient(renderer);
      if (ambientBake.didWorkLastBake() || ambientBake.isPending()) {
        pendingWebBake = true;
        return;
      }
      if (runTerrainAttr(renderer)) {
        pendingWebBake = true;
        return;
      }
      if (runSunShadow(renderer, skipShadeBake, 1)) {
        pendingWebBake = true;
        return;
      }
      if (runSurfaceWeather(renderer)) {
        pendingWebBake = true;
        return;
      }
      pendingWebBake = false;
      return;
    }
    bakeAmbient(renderer);
    bakeTerrainAttr(renderer);
    bakeSunShadow(renderer, skipShadeBake);
    bakeSurfaceWeather(renderer);
  };

  return {
    bakeAmbient,
    bakeTerrainAttr,
    bakeSunShadow,
    bakeSurfaceWeather,
    bakeAll,
    hasPendingBake: () => pendingWebBake || ambientBake.isPending(),
    markPatchDirty: () => {
      patchSerial++;
    },
    markBuildingHeightDirty: () => {
      bldHeightSerial++;
    },
    resetBuildingShade: () => {
      uniforms.uBldShadeValid.value = 0;
      bakedBldShadeKey = '';
    },
    sunRidge: () => ({
      texture: ridgePass.rt.texture,
      valid: uniforms.uSunShadowValid.value > 0.5,
    }),
    surfaceWeather: () => ({
      texture: weatherPass.rt.texture,
      valid: uniforms.uSurfaceWeatherValid.value > 0.5,
    }),
    dispose: () => {
      attrPass.dispose();
      ridgePass.dispose();
      shadePass.dispose();
      bldShadePass.dispose();
      weatherPass.dispose();
      ambientBake.dispose();
    },
  };
}
