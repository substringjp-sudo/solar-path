/**
 * SceneComposerRender.ts — createSceneComposer 의 한 덩어리: 장면 그리기 · 누적 · 크기 바꾸기.
 *
 * SceneComposer.ts 의 createSceneComposer 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 여러 단계에 걸쳐 바뀌는 `let` 상태는 `st` 객체의
 * 속성으로 바뀌었고(`x` → `st.x`), 그 밖의 이름은 앞 단계가 돌려준 `c` 에서 받습니다. 그림 고정 시험: tools/audit/golden-volsky.js.
 */
import * as THREE from 'three';
import { compileSingleMaterial, compileSingleMaterialAsync } from '../../utils/perf/staggeredShaderCompiler';
import { createAccumulation } from './SceneComposerAccum';
import type { CmpC3 } from './SceneComposerPass';
import { getDefaultEngineProfile } from '../volumetric/engineProfile';
import { LAYER_TERRAIN_DIST, LAYER_TERRAIN_LIT, LAYER_CELESTIAL, LAYER_SOFT_SKY, LAYER_FRONT, LAYER_SOFT_CLOUD, LAYER_MID, LAYER_SOFT_CLOUD_BELOW } from './SceneComposerCore';

export function runCmpStage3(c: CmpC3) {
  const { fitInternal, rtPixel, rtSky, softW, softH, rtCloud, rtCloudBelow, rtDist, rtLit, rtScene, rtBloomA, bloomW, bloomH, rtBloomB, rtRay, bloom, rays, findPendingQuads, blitCam, blitScene, quadRenderTarget, drawTerrainDistance, applyShimmer, opaqueMat, blit, opaqueQuad, extMaskMat, activeDistTex, extMaskQuad, extFrontMat, extFrontQuad, overQuad, overMat, runPost, fxaaMat, fxaaQuad, copyMat, copyQuad, rtOptions, accumBlendMat, accumResolveMat, accumBlendQuad, accumResolveQuad, vst } = c;


  // 통합 볼륨 파이프라인 활성(externalSky) 시 미사용 레거시 2D 하늘·구름·블룸 FBO 5장을 1x1로 축소해 모바일 VRAM 절감(전환 시 자동 복원).
  let legacyTargetsShrunk = false;
  const syncLegacyTargets = (externalActive: boolean) => {
    if (externalActive) {
      if (!legacyTargetsShrunk) {
        rtSky.setSize(1, 1);
        rtCloud.setSize(1, 1);
        rtBloomA.setSize(1, 1);
        rtBloomB.setSize(1, 1);
        rtRay.setSize(1, 1);
        legacyTargetsShrunk = true;
      }
    } else if (legacyTargetsShrunk) {
      const sw = softW(), sh = softH(), bw = bloomW(), bh = bloomH();
      rtSky.setSize(sw, sh);
      rtCloud.setSize(sw, sh);
      rtBloomA.setSize(bw, bh);
      rtBloomB.setSize(bw, bh);
      rtRay.setSize(bw, bh);
      legacyTargetsShrunk = false;
    }
  };
  // 프레임당 클로저 할당을 없애기 위해 LAYER_SOFT_CLOUD_BELOW 탐색 콜백을 호이스팅합니다.
  let belowVisibleFound = false;
  const checkBelowVisible = (o: THREE.Object3D) => {
    if (!belowVisibleFound && o.layers.isEnabled(LAYER_SOFT_CLOUD_BELOW)) belowVisibleFound = true;
  };

  const resize = () => {
    fitInternal();
    vst.lastTerrainPassKey = '';
    rtPixel.setSize(vst.w, vst.h);
    rtCloudBelow.setSize(softW(), softH());
    const terW = Math.max(1, Math.round(vst.w * vst.terrainScale));
    const terH = Math.max(1, Math.round(vst.h * vst.terrainScale));
    rtDist.setSize(terW, terH);
    rtLit.setSize(terW, terH);
    rtScene.setSize(vst.w, vst.h);
    if (vst.externalSky) {
      legacyTargetsShrunk = false;
      syncLegacyTargets(true);
    } else {
      const sw = softW(), sh = softH(), bw = bloomW(), bh = bloomH();
      rtSky.setSize(sw, sh);
      rtCloud.setSize(sw, sh);
      rtBloomA.setSize(bw, bh);
      rtBloomB.setSize(bw, bh);
      rtRay.setSize(bw, bh);
      legacyTargetsShrunk = false;
    }
    resizeAccumTargets();
  };


  const renderTo = (
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    targetOverride?: THREE.WebGLRenderTarget
  ) => {
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevMask = camera.layers.mask;

    // 블룸이든 광선이든 **완성된 그림을 다시 읽어야** 합니다. 기본
    // 프레임버퍼는 읽을 수 없으므로 후처리가 하나라도 켜져 있으면 씬을
    // 버퍼에 그립니다. 둘 다 꺼져 있으면 예전처럼 곧장 화면에 그립니다.
    // 도트 모드는 내부 해상도가 이미 작으므로 저해상도 층을 또 줄이지 않습니다 — 구름을 절반으로
    // 그려 늘리면 도트 안에서 번집니다(§97).
    syncLegacyTargets(!!vst.externalSky);
    const scaledCanvas = vst.pixelRows > 0 || vst.renderScale < 0.995;
    const softPath = vst.scale > 1.0001 && !scaledCanvas;
    const postOn =
      !vst.externalSky &&
      (bloom.strength > 0.001 ||
        (softPath && rays.strength > 0.001 && vst.sunDirWorld !== null));
    vst.deferredLastFrame = false;
    // 분할 컴파일이 켜져 있고 직전 프레임 결과가 이미 화면에 있으면,
    // 새 패스 체인이 여러 셰이더를 한꺼번에 링크하려 할 때 이번 프레임에는 1개만 링크하고 이전 결과를 유지합니다.
    if (vst.staggeredCompile && !targetOverride && vst.hasRenderedToScreen) {
      const pending = findPendingQuads(renderer, softPath, postOn);
      if (pending.length > 1) {
        const useAsyncCompile = getDefaultEngineProfile().capabilities.useAsyncCompile;
        if (useAsyncCompile && typeof (renderer as unknown as { compileAsync?: unknown }).compileAsync === 'function') {
          const kickCount = Math.min(2, pending.length);
          for (let i = 0; i < kickCount; i++) {
            compileSingleMaterialAsync(renderer, pending[i], blitCam, blitScene, pending[i].material as THREE.Material, quadRenderTarget(pending[i], postOn));
          }
        } else {
          compileSingleMaterial(renderer, pending[0], blitCam, blitScene, pending[0].material as THREE.Material, quadRenderTarget(pending[0], postOn));
        }
        vst.deferredLastFrame = true;
        camera.layers.mask = prevMask;
        renderer.autoClear = prevAutoClear;
        renderer.setRenderTarget(prevTarget);
        return;
      }
    }
    // 도트 모드이거나 renderScale < 1 이면 화면 대신 축소 캔버스(rtPixel)에 전체 씬을 그린 뒤 끝에서 확대합니다.
    const finalTarget = targetOverride ?? (scaledCanvas ? rtPixel : null);
    const aaOn = vst.antiAlias && !vst.interacting && !scaledCanvas;
    const sceneTarget = (postOn || aaOn) ? rtScene : finalTarget;

    // §117 — 지형 거리 판(원해상도). 이번 프레임에 이미 그렸으면(prepareTerrainDistance) 건너뜁니다.
    // Sky Timewarp 프레임은 직전 기준 프레임의 externalSky + rtLit/rtDist 를 uTimewarpH 로 함께 재투영하므로
    // 현재 카메라 기준으로 drawTerrainDistance 를 다시 그리면 중복 MRT 비용과 이중 시프트가 발생합니다.
    const timewarpActive =
      !!vst.externalSky &&
      Number(opaqueMat.uniforms.uTimewarpOn?.value ?? 0) > 0.5 &&
      vst.lastTerrainPassKey !== '';
    if (vst.terrainDistOn && !vst.distPrepared && !timewarpActive) drawTerrainDistance(renderer, scene, camera);
    vst.distPrepared = false;

    if (!softPath) {
      // 층을 나눌 이득이 없으면 한 번에 그립니다 (패스 비용만 늘어납니다).
      // 지형 거리 판의 쌍둥이 메시는 화면에 그리면 안 됩니다.
      camera.layers.enableAll();
      camera.layers.disable(LAYER_TERRAIN_DIST);
      camera.layers.disable(LAYER_TERRAIN_LIT);
      renderer.setRenderTarget(sceneTarget);
      if (vst.externalSky) {
        // 밖에서 그린 하늘을 먼저 깔고 → 천체 → 구름 불투명도로 천체 가리기(§127) → 하늘돔·천체·앞 층을 뺀 나머지
        // → 지형 앞 구름 → 앞 층(빌보드·경로).
        renderer.autoClear = true;
        renderer.clear(true, true, true);
        renderer.autoClear = false;
        applyShimmer(camera);
        opaqueMat.uniforms.uDither.value = vst.dither;
        opaqueMat.uniforms.uEncodeSrgb.value = 1;
        opaqueMat.uniforms.uDenoise.value = scaledCanvas ? 0 : (vst.volumetricDenoise ? 1 : 0);
        opaqueMat.uniforms.uDist.value = activeDistTex();
        opaqueMat.uniforms.uDistOn.value = vst.terrainDistOn ? 1 : 0;
        opaqueMat.uniforms.uSurfaceDither.value = (vst.terrainDistOn && !scaledCanvas && vst.terrainScale < 0.99) ? 1 : 0;
        blit(renderer, opaqueQuad, vst.externalSky);
        opaqueMat.uniforms.uEncodeSrgb.value = 0;
        opaqueMat.uniforms.uDenoise.value = 0;
        opaqueMat.uniforms.uDistOn.value = 0;
        opaqueMat.uniforms.uSurfaceDither.value = 0;
        camera.layers.set(LAYER_CELESTIAL);
        renderer.render(scene, camera);
        extMaskMat.uniforms.uTex.value = vst.externalSky;
        extMaskMat.uniforms.uDist.value = activeDistTex();
        extMaskMat.uniforms.uDistOn.value = vst.terrainDistOn ? 1 : 0;
        blit(renderer, extMaskQuad, vst.externalSky);
        camera.layers.enableAll();
        camera.layers.disable(LAYER_TERRAIN_DIST);
        camera.layers.disable(LAYER_TERRAIN_LIT);
        camera.layers.disable(LAYER_SOFT_SKY);
        camera.layers.disable(LAYER_CELESTIAL);
        camera.layers.disable(LAYER_FRONT);
        renderer.render(scene, camera);
        if (vst.terrainDistOn) {
          extFrontMat.uniforms.uDist.value = activeDistTex();
          extFrontMat.uniforms.uTerrainLitOn.value = vst.terrainLitOn ? 1 : 0;
          blit(renderer, extFrontQuad, vst.externalSky);
        }
        camera.layers.set(LAYER_FRONT);
        renderer.render(scene, camera);
        renderer.autoClear = true;
      } else {
        renderer.autoClear = true;
        renderer.render(scene, camera);
      }
    } else {
      // ── 1) 배경 (저해상도, 불투명) ───────────────────────────────────
      if (!vst.externalSky) {
        camera.layers.set(LAYER_SOFT_SKY);
        renderer.autoClear = true;
        renderer.setRenderTarget(rtSky);
        renderer.render(scene, camera);
      }

      // ── 2) 구름 덱 (저해상도, 투명) ──────────────────────────────────
      //
      // 볼륨 하늘(§126.7)이면 구름·지형빛·후처리가 externalSky 에 이미 들어 있고 구름 덱도 쓰지 않으므로 건너뜁니다.
      if (!vst.externalSky) {
        renderer.setRenderTarget(rtCloud);
        renderer.setClearAlpha(0);
        renderer.clear(true, true, true);
        renderer.autoClear = false;
        camera.layers.set(LAYER_SOFT_CLOUD);
        renderer.render(scene, camera);
        renderer.setClearAlpha(1);
      }

      // ── 3) 합성 ──────────────────────────────────────────────────────
      renderer.setRenderTarget(sceneTarget);
      renderer.autoClear = true;
      applyShimmer(camera);
      opaqueMat.uniforms.uDither.value = vst.dither;
      opaqueMat.uniforms.uEncodeSrgb.value = vst.externalSky ? 1 : 0;
      opaqueMat.uniforms.uDenoise.value = vst.externalSky && vst.volumetricDenoise ? 1 : 0;
      opaqueMat.uniforms.uDist.value = activeDistTex();
      opaqueMat.uniforms.uDistOn.value = (vst.externalSky && vst.terrainDistOn) ? 1 : 0;
      opaqueMat.uniforms.uSurfaceDither.value = (vst.externalSky && vst.terrainDistOn && vst.pixelRows === 0 && vst.terrainScale < 0.99) ? 1 : 0;
      blit(renderer, opaqueQuad, vst.externalSky ?? rtSky.texture);
      opaqueMat.uniforms.uEncodeSrgb.value = 0;
      opaqueMat.uniforms.uDenoise.value = 0;
      opaqueMat.uniforms.uDistOn.value = 0;
      opaqueMat.uniforms.uSurfaceDither.value = 0;

      renderer.autoClear = false;

      // 3-0) 해·달·별·은하수 — 구름 **아래**(§94). 원해상도.
      camera.layers.set(LAYER_CELESTIAL);
      renderer.render(scene, camera);
      // §127 볼륨 하늘: 하늘 텍스처에 구름이 이미 있으므로, 천체가 보탠 몫을 구름 투과율만큼만 남깁니다.
      if (vst.externalSky) {
        extMaskMat.uniforms.uTex.value = vst.externalSky;
        extMaskMat.uniforms.uDist.value = activeDistTex();
        extMaskMat.uniforms.uDistOn.value = vst.terrainDistOn ? 1 : 0;
        blit(renderer, extMaskQuad, vst.externalSky);
      }

      if (vst.externalSky) {
        // §127 — LAYER_MID(원거리 건물 반투명 실루엣·가로등·창문·도시 불빛)를 원해상도로 그린 뒤,
        // 볼륨 하늘이 계산한 구름·경계층 연무·저층 안개 차폐율(externalSky.a)만큼 볼륨 안개·구름(externalSky.rgb)을 위에 덮습니다.
        camera.layers.set(LAYER_MID);
        renderer.render(scene, camera);
        if (vst.terrainDistOn) {
          extFrontMat.uniforms.uDist.value = activeDistTex();
          extFrontMat.uniforms.uTerrainLitOn.value = vst.terrainLitOn ? 1 : 0;
          blit(renderer, extFrontQuad, vst.externalSky);
        }
      } else if (!vst.terrainDistOn) {
        // 3-1) 구름 덱을 하늘 위에 먼저 얹습니다.
        blit(renderer, overQuad, rtCloud.texture);

        // 3-2) 별·은하수·태양·달·지면·산 능선(지형) — 원해상도.
        // ⚠ 산 능선이 불투명하게 구름 앞을 가려야 하므로 구름 위에 산을 그립니다.
        camera.layers.set(LAYER_MID);
        renderer.render(scene, camera);
      } else {
        // §117 — 지형을 먼저, 구름은 그 **다음에** 한 번. 구름 슬랩이 지형 거리 판으로 산 뒤 구름을
        // 스스로 비우므로, 산 앞 구름은 산 위에, 산 뒤 구름은 산 뒤에 저절로 놓입니다.
        camera.layers.set(LAYER_MID);
        renderer.render(scene, camera);
        overMat.uniforms.uDist.value = rtDist.texture;
        overMat.uniforms.uDistOn.value = 1;
        blit(renderer, overQuad, rtCloud.texture);
        overMat.uniforms.uDistOn.value = 0;
      }

      // 3-2b) 발밑 운해·구름 속 안개 — 산 **다음**(§96). 그릴 것이 없으면 판을 건너뜁니다(Zero-GC).
      belowVisibleFound = false;
      scene.traverseVisible(checkBelowVisible);
      if (belowVisibleFound) {
        camera.layers.set(LAYER_SOFT_CLOUD_BELOW);
        renderer.setRenderTarget(rtCloudBelow);
        renderer.setClearAlpha(0);
        renderer.clear(true, true, true);
        renderer.render(scene, camera);
        renderer.setClearAlpha(1);
        renderer.setRenderTarget(sceneTarget);
        blit(renderer, overQuad, rtCloudBelow.texture);
      }

      // 3-3) 최상위 가이드/경로 — 원해상도.
      camera.layers.set(LAYER_FRONT);
      renderer.render(scene, camera);
    }

    if (postOn) {
      renderer.autoClear = false;
      runPost(renderer, camera, softPath, targetOverride ? finalTarget : undefined);
    } else if (aaOn) {
      vst.rayGain = 0;
      renderer.setRenderTarget(finalTarget);
      renderer.autoClear = true;
      fxaaMat.uniforms.uInvRes.value.set(1 / Math.max(1, rtScene.width), 1 / Math.max(1, rtScene.height));
      blit(renderer, fxaaQuad, rtScene.texture);
    } else {
      vst.rayGain = 0;
    }

    // 도트 모드(최근접) 또는 축소 캔버스(Bayer 지터) — 전체 씬을 한 번에 화면 크기로 확대합니다.
    if (scaledCanvas && !targetOverride) {
      renderer.setRenderTarget(null);
      renderer.autoClear = true;
      copyMat.uniforms.uFactor.value = vst.pixelFactor;
      copyMat.uniforms.uJitter.value = vst.pixelRows > 0 ? 0 : 1;
      blit(renderer, copyQuad, rtPixel.texture);
    }

    if (!targetOverride) vst.hasRenderedToScreen = true;

    camera.layers.mask = prevMask;
    renderer.autoClear = prevAutoClear;
    renderer.setRenderTarget(prevTarget);
  };

  const render = (
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera
  ) => renderTo(renderer, scene, camera);

  const { beginAccumulation, renderAccumStep, resolveAccumulation, endAccumulation, resizeAccumTargets } = createAccumulation({
    rtOptions,
    getW: () => vst.w,
    getH: () => vst.h,
    getDither: () => vst.dither,
    isTerrainDistOn: () => vst.terrainDistOn,
    activeDistTex,
    renderTo,
    blit,
    accumBlendMat,
    accumResolveMat,
    accumBlendQuad,
    accumResolveQuad,
  });

  return { resize, renderTo, render, beginAccumulation, renderAccumStep, resolveAccumulation, endAccumulation, resizeAccumTargets };
}
export type CmpC4 = CmpC3 & ReturnType<typeof runCmpStage3>;
