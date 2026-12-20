/**
 * SceneComposer.ts — `createSceneComposer` 의 본 함수(단계 함수 연결 + 공개 API 객체).
 * 2026-12-09 분해: 모듈 수준 코드(타입 · 상수 · 도우미)는 `SceneComposerCore.ts`(여기서 다시 내보냄), 본문은 `SceneComposer{Setup,Bake,Weather,Scene}.ts` 단계 함수.
 * 아래는 원래 머리말.
 */
/**
 * SceneComposer.ts
 *
 * **층마다 다른 해상도로 그려서 합성합니다.**
 *
 * ## 왜
 *
 * 배율 훑기(`tools/shader-preview/build-scale-sweep.js`)에서 나온 결론:
 * 내부 렌더 해상도를 절반으로 낮추면 구름 덱의 잔 파편이 읽히는 덩어리로
 * 뭉치고(경계밀도 3.26% → 2.42%), **예보 운량은 ±0.05%p 안에서 보존**
 * 됩니다. 게다가 프래그먼트 부하가 1/4입니다.
 *
 * 그런데 화면 전체를 낮추면 **별이 대가를 치릅니다.** 별은 8,355개의 점
 * 광원이라 픽셀이 줄면 흐려지고 화면을 돌릴 때 깜빡입니다.
 *
 * 다행히 낮춰야 할 것과 지켜야 할 것이 깔끔하게 갈립니다:
 *
 *   낮춰도 되는 것   스카이돔, 구름 덱      — 크고 부드러운 것
 *   지켜야 할 것     별·은하수·태양·달·지형·빌보드 — 작고 날카로운 것
 *
 * ## 왜 이 네 층인가
 *
 * 씬은 깊이 버퍼가 아니라 **renderOrder(화가 알고리즘)** 로 쌓입니다.
 * 그 순서를 그대로 지켜야 하므로 부드러운 것과 날카로운 것이 번갈아
 * 나옵니다 — 별은 하늘 위·구름 아래니까요. 그래서 두 덩어리가 아니라
 * 네 층입니다:
 *
 *   1 SOFT_SKY    스카이돔                    저해상도 (불투명)
 *   2 MID         은하수·별·지면·지형·태양     원해상도
 *   3 SOFT_CLOUD  구름 덱                     저해상도 (투명)
 *   4 FRONT       빌보드·천체경로·달           원해상도
 *
 * ⚠ **실제 합성 순서는 위 목록과 다릅니다**(§94). 산 능선이 구름 앞을 가리게
 *   하려고 구름을 MID **앞에** 얹도록 바뀌었는데(하늘 → 구름 → MID → FRONT), 그러면서
 *   MID 에 있던 해·달·별이 구름 위로 올라갔습니다. 그래서 천체만 따로
 *   `LAYER_CELESTIAL`(5)로 떼어 하늘과 구름 사이에 그립니다:
 *
 *     하늘 → 천체(해·달·별·은하수) → 구름 → MID(지면·지형) → FRONT
 *
 * **빌보드는 일부러 원해상도에 둡니다.** 잔 파편을 만드는 것은 덱의 문턱
 * 절단이지 빌보드가 아니고, 빌보드는 `depthTest: true`라 지형과 깊이
 * 비교를 합니다 — 별도 버퍼로 빼면 그 깊이 정보를 잃습니다. 덱과 스카이돔은
 * 둘 다 `depthTest: false`라 이 문제가 없습니다.
 *
 * ## 알파 합성
 *
 * 구름을 투명 버퍼에 그린 뒤 화면에 얹으려면 **알파가 제대로 쌓여야**
 * 합니다. Three의 기본 NormalBlending은 색만 맞고 알파는
 * `a_src·a_src + (1−a_src)·a_dst` 로 틀립니다. 알파 쪽만 `(One,
 * OneMinusSrcAlpha)` 로 바꾸면 색은 미리곱해진(premultiplied) 형태로,
 * 알파는 올바른 누적으로 쌓입니다. 그래서 합성 패스는 미리곱 over
 * `(One, OneMinusSrcAlpha)` 를 씁니다.
 *
 * 기본 프레임버퍼에 직접 그릴 때는 목적지 알파가 무시되므로, 이 설정은
 * 합성을 안 쓰는 경로에서도 동작이 같습니다.
 */
import * as THREE from 'three';
export * from './SceneComposerCore';
export * from './SceneComposerCpu';
import type { SceneComposerHandle } from './SceneComposerCore';
import { DEFAULT_SOFT_SCALE, DEFAULT_BLOOM, DEFAULT_GOD_RAYS, DEFAULT_DITHER, type BloomConfig, type GodRayConfig } from './SceneComposerCore';
import type { CmpC0 } from './SceneComposerShared';
import { runCmpStage0 } from './SceneComposerSetup';
import { runCmpStage1 } from './SceneComposerPrep';
import { runCmpStage2 } from './SceneComposerPass';
import { runCmpStage3 } from './SceneComposerRender';

export function createSceneComposer(
  width: number,
  height: number,
  softScale: number = DEFAULT_SOFT_SCALE,
  bloomCfg: BloomConfig = DEFAULT_BLOOM,
  rayCfg: GodRayConfig = DEFAULT_GOD_RAYS,
  ditherAmount: number = DEFAULT_DITHER
): SceneComposerHandle {
  const c0: CmpC0 = { width, height, softScale, bloomCfg, rayCfg, ditherAmount };
  const c1 = { ...c0, ...(runCmpStage0(c0)) };
  const c2 = { ...c1, ...(runCmpStage1(c1)) };
  const c3 = { ...c2, ...(runCmpStage2(c2)) };
  const c4 = { ...c3, ...(runCmpStage3(c3)) };
  const { resize, render, softW, softH, bloom, rtBloomA, bloomW, bloomH, rtBloomB, rtRay, rays, opaqueMat, overMat, extMaskMat, extFrontMat, beginAccumulation, renderAccumStep, resolveAccumulation, endAccumulation, prewarmShadersStep, rtLit, prepareTerrainDistance, activeDistTex, rtDist, rtSky, rtCloud, rtCloudBelow, rtPixel, copyMat, rtScene, quad, brightMat, blurMat, rayMat, bloomMat, fxaaMat, accumBlendMat, accumResolveMat, vst } = c4;


  return {
    get softScale() {
      return vst.scale;
    },
    set softScale(s: number) {
      vst.scale = Math.max(1, s);
      resize();
    },
    setSoftScale: (s: number) => {
      vst.scale = Math.max(1, s);
      resize();
    },
    setSize: (width: number, height: number) => {
      vst.fullW = Math.max(1, Math.floor(width));
      vst.fullH = Math.max(1, Math.floor(height));
      resize();
    },
    setPixelArt: (rows: number) => {
      const next = Number.isFinite(rows) && rows > 0 ? Math.round(rows) : 0;
      if (next === vst.pixelRows) return;
      vst.pixelRows = next;
      resize();
    },
    setRenderScale: (scale: number) => {
      const next = Math.max(0.25, Math.min(1, Number.isFinite(scale) ? scale : 1));
      if (Math.abs(vst.renderScale - next) < 0.005) return;
      vst.renderScale = next;
      resize();
    },
    renderSize: () => ({ width: vst.w, height: vst.h }),
    softActive: () => vst.scale > 1.0001 && vst.pixelRows === 0 && vst.renderScale >= 0.995,
    render,
    softSize: () => ({ width: softW(), height: softH() }),
    setBloom: (cfg: Partial<BloomConfig>) => {
      Object.assign(bloom, cfg);
      if (cfg.scale !== undefined) {
        rtBloomA.setSize(bloomW(), bloomH());
        rtBloomB.setSize(bloomW(), bloomH());
        rtRay.setSize(bloomW(), bloomH());
      }
    },
    getBloom: () => ({ ...bloom }),
    setGodRays: (cfg: Partial<GodRayConfig>) => {
      Object.assign(rays, cfg);
    },
    getGodRays: () => ({ ...rays }),
    setShimmer: (amount: number, timeSec: number) => {
      vst.shimmerAmt = Math.max(0, Math.min(1, amount));
      vst.shimmerTime = timeSec;
    },
    setSun: (dirWorld: THREE.Vector3 | null, altitudeDeg: number) => {
      if (dirWorld) {
        vst.sunDirWorld = (vst.sunDirWorld ?? new THREE.Vector3()).copy(dirWorld);
      } else {
        vst.sunDirWorld = null;
      }
      vst.sunAltDeg = altitudeDeg;
    },
    setDither: (amount: number) => {
      vst.dither = Math.max(0, amount);
    },
    getDither: () => vst.dither,
    setReconstruct: (mode: 'catmull' | 'bilinear') => {
      vst.baseCatmull = mode === 'bilinear' ? 0 : 1;
      opaqueMat.uniforms.uCatmull.value = vst.baseCatmull;
      overMat.uniforms.uCatmull.value = vst.baseCatmull;
      extMaskMat.uniforms.uCatmull.value = vst.baseCatmull;
      extFrontMat.uniforms.uCatmull.value = vst.baseCatmull;
    },
    setAntiAlias: (on: boolean) => {
      const next = !!on;
      vst.antiAlias = next;
      opaqueMat.uniforms.uAntiAlias.value = next ? 1 : 0;
      extFrontMat.uniforms.uAntiAlias.value = next ? 1 : 0;
    },
    setInteracting: (active: boolean) => {
      if (vst.interacting === active) return;
      vst.interacting = active;
      // uCatmull/uDenoise 는 조작 중에도 켜 두어 temporalUpscale 로 생긴 빈 픽셀 구름이 사라져 보이지 않게 합니다.
      opaqueMat.uniforms.uCatmull.value = vst.baseCatmull;
      overMat.uniforms.uCatmull.value = vst.baseCatmull;
      extMaskMat.uniforms.uCatmull.value = vst.baseCatmull;
      extFrontMat.uniforms.uCatmull.value = vst.baseCatmull;
      const den = vst.volumetricDenoise ? 1 : 0;
      extMaskMat.uniforms.uDenoise.value = den;
      extFrontMat.uniforms.uDenoise.value = den;
    },
    lastRayGain: () => vst.rayGain,
    beginAccumulation,
    renderAccumStep,
    resolveAccumulation,
    endAccumulation,
    setStaggeredCompile: (enabled: boolean) => { vst.staggeredCompile = !!enabled; },
    prewarmShadersStep,
    wasDeferredForCompile: () => vst.deferredLastFrame,
    setTerrainDistance: (on: boolean) => {
      if (vst.terrainDistOn !== !!on) vst.lastTerrainPassKey = '';
      vst.terrainDistOn = !!on;
    },
    setTerrainScale: (scale: number) => {
      const next = Math.max(0.25, Math.min(1, Number.isFinite(scale) ? scale : 1));
      if (Math.abs(vst.terrainScale - next) < 0.005) return;
      vst.terrainScale = next;
      vst.lastTerrainPassKey = '';
      const terW = Math.max(1, Math.round(vst.w * vst.terrainScale));
      const terH = Math.max(1, Math.round(vst.h * vst.terrainScale));
      rtDist.setSize(terW, terH);
      rtLit.setSize(terW, terH);
    },
    setTerrainLit: (on: boolean) => { vst.terrainLitOn = !!on; },
    setVolumetricDenoise: (on: boolean) => {
      vst.volumetricDenoise = !!on;
      const den = vst.volumetricDenoise ? 1 : 0;
      extMaskMat.uniforms.uDenoise.value = den;
      extFrontMat.uniforms.uDenoise.value = den;
    },
    terrainLitTexture: () => (vst.terrainLitOn ? rtLit.texture : null),
    terrainLit2Texture: () => (vst.terrainLitOn ? rtLit.textures[1] : null),
    setExternalSky: (tex: THREE.Texture | null) => { vst.externalSky = tex; },
    setExternalSkyTimewarp: (mat: THREE.Matrix3 | null) => {
      const on = mat ? 1 : 0;
      for (const m of [opaqueMat, extMaskMat, extFrontMat]) {
        m.uniforms.uTimewarpOn.value = on;
        if (mat) (m.uniforms.uTimewarpH.value as THREE.Matrix3).copy(mat);
      }
    },
    prepareTerrainDistance,
    terrainDistanceTexture: () => activeDistTex(),
    dispose: () => {
      rtDist.dispose();
      rtLit.dispose();
      rtSky.dispose();
      rtCloud.dispose();
      rtCloudBelow.dispose();
      rtPixel.dispose();
      copyMat.dispose();
      rtScene.dispose();
      rtBloomA.dispose();
      rtBloomB.dispose();
      rtRay.dispose();
      quad.dispose();
      opaqueMat.dispose();
      overMat.dispose();
      extMaskMat.dispose();
      extFrontMat.dispose();
      brightMat.dispose();
      blurMat.dispose();
      rayMat.dispose();
      bloomMat.dispose();
      fxaaMat.dispose();
      accumBlendMat.dispose();
      accumResolveMat.dispose();
      endAccumulation();
    },
  };
}
