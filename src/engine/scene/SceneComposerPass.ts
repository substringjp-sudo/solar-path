/**
 * SceneComposerPass.ts — createSceneComposer 의 한 덩어리: 후처리 실행 · 지형 거리 패스.
 *
 * SceneComposer.ts 의 createSceneComposer 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 여러 단계에 걸쳐 바뀌는 `let` 상태는 `st` 객체의
 * 속성으로 바뀌었고(`x` → `st.x`), 그 밖의 이름은 앞 단계가 돌려준 `c` 에서 받습니다. 그림 고정 시험: tools/audit/golden-volsky.js.
 */
import { isBrowserRuntime } from '../../utils/browserRuntime';
import * as THREE from 'three';
import type { CmpC2 } from './SceneComposerPrep';
import { LAYER_TERRAIN_LIT, LAYER_TERRAIN_DIST } from './SceneComposerCore';

export function runCmpStage2(c: CmpC2) {
  const { bloom, computeRayGain, brightMat, rtBloomA, blit, brightQuad, rtScene, rayMat, rays, rtRay, rayQuad, rtCloud, bloomW, bloomH, blurMat, rtBloomB, blurQuad, rtPixel, bloomMat, bloomQuad, rtLit, rtDist, vst } = c;


  /**
   * 후처리 체인. 완성된 씬(rtScene)을 읽어 화면에 원본 + 번짐 + 광선을 씁니다.
   *
   * 밝은 부분 뽑기는 **한 번만** 합니다 — 블룸과 광선이 같은 것을 원하기
   * 때문입니다. 다만 광선은 흐려지기 **전**의 것을 써야 살이 살아 있어서,
   * 분리 블러가 `rtBloomA`를 덮어쓰기 전에 먼저 뽑아 둡니다.
   */
  const runPost = (
    renderer: THREE.WebGLRenderer,
    camera: THREE.Camera,
    softPathUsed: boolean,
    outputTarget?: THREE.WebGLRenderTarget | null
  ) => {
    const bloomOn = bloom.strength > 0.001;
    // 그늘 지도는 구름 덱 버퍼에서 나옵니다. 한 번에 그리는 경로(배율 1)에는
    // 그 버퍼가 없으므로 광선도 없습니다 — 틀린 그늘보다 없는 편이 낫습니다.
    vst.rayGain = softPathUsed && !vst.interacting ? computeRayGain(camera) : 0;

    // 1) 밝은 부분 뽑기 (1/4 해상도) — 둘이 함께 씁니다.
    brightMat.uniforms.uThreshold.value = bloom.threshold;
    brightMat.uniforms.uKnee.value = bloom.knee;
    renderer.setRenderTarget(rtBloomA);
    renderer.clear(true, false, false);
    blit(renderer, brightQuad, rtScene.texture);

    // 2) 광선 — 태양에서 바깥으로 방사형 블러. 블러 전 밝은 부분에서 뽑습니다.
    if (vst.rayGain > 0) {
      rayMat.uniforms.uDensity.value = rays.density;
      rayMat.uniforms.uDecay.value = rays.decay;
      rayMat.uniforms.uMaskInner.value = rays.maskInner;
      rayMat.uniforms.uMaskOuter.value = rays.maskOuter;
      // 마스크를 화면비와 무관한 원으로 만듭니다 — 안 하면 가로로 찌그러진
      // 타원이 되어 좌우 그늘만 길어집니다.
      (rayMat.uniforms.uAspect.value as THREE.Vector2).set(vst.w / Math.max(1, vst.h), 1);
      renderer.setRenderTarget(rtRay);
      renderer.clear(true, false, false);
      // 그늘의 원천은 **구름 덱 버퍼의 알파**입니다. 밝은 부분이 아니라
      // 가린 부분에서 뽑습니다 (파일 위 RAY_FRAG 주석).
      blit(renderer, rayQuad, rtCloud.texture);
    }

    // 3) 블룸 — 가로 → 세로 분리 블러
    if (bloomOn) {
      const bw = bloomW(), bh = bloomH();
      (blurMat.uniforms.uStep.value as THREE.Vector2).set(1 / bw, 0);
      renderer.setRenderTarget(rtBloomB);
      renderer.clear(true, false, false);
      blit(renderer, blurQuad, rtBloomA.texture);

      (blurMat.uniforms.uStep.value as THREE.Vector2).set(0, 1 / bh);
      renderer.setRenderTarget(rtBloomA);
      renderer.clear(true, false, false);
      blit(renderer, blurQuad, rtBloomB.texture);
    }

    // 4) 화면에 원본 + 번짐 + 광선
    renderer.setRenderTarget(outputTarget !== undefined ? outputTarget : ((vst.pixelRows > 0 || vst.renderScale < 0.995) ? rtPixel : null));
    bloomMat.uniforms.uBloom.value = rtBloomA.texture;
    // 꺼져 있어도 샘플러는 묶어 둡니다 — 안 묶인 sampler2D 는 기기에 따라
    // 경고나 검정 이상의 것을 냅니다. 세기 0이라 결과에는 영향이 없습니다.
    bloomMat.uniforms.uRay.value = rtRay.texture;
    bloomMat.uniforms.uStrength.value = bloomOn ? bloom.strength : 0;
    bloomMat.uniforms.uRayStrength.value = vst.rayGain;
    blit(renderer, bloomQuad, rtScene.texture);
  };

  /** §117 지형 거리 판을 그립니다(원해상도). 렌더 타깃·카메라 층·지움 색은 호출자가 되돌립니다(render·prepare). */
  vst.distPrepared = false;
  let distDiagLogged = false;
  const distClear = new THREE.Color();
  const DIST_CLEAR_VEC = new Float32Array([1, 1, 1, 1]);
  // 드래그 시작/종료마다 0.5×↔1.0×로 rtLit(MRT×3+Depth)을 파괴·재할당하면 Adreno in-flight 텍스처 적체가 발생하므로 설정 기반 고정 배율만 사용합니다.
  const terrainMrtSize = (): [number, number] => [
    Math.max(1, Math.round(vst.w * vst.terrainScale)),
    Math.max(1, Math.round(vst.h * vst.terrainScale)),
  ];

  const drawTerrainDistance = (renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) => {
    renderer.getClearColor(distClear);
    const prevClearAlpha = renderer.getClearAlpha();
    const [terW, terH] = terrainMrtSize();
    if (vst.terrainLitOn) {
      // TBDR 최적화: 지형 빛 판이 켜진 경우 MRT×3 단일 패스로 lit0(알베도/직달), lit1(AO/젖음/투과), lit2(지형 거리)를 한 번에 그립니다.
      if (rtLit.width !== terW || rtLit.height !== terH) rtLit.setSize(terW, terH);
      camera.layers.set(LAYER_TERRAIN_LIT);
      renderer.setRenderTarget(rtLit);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, true, true);
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (typeof gl.clearBufferfv === 'function') {
        gl.clearBufferfv(gl.COLOR, 2, DIST_CLEAR_VEC);
      }
      renderer.autoClear = false;
      renderer.render(scene, camera);
    } else {
      if (rtDist.width !== terW || rtDist.height !== terH) rtDist.setSize(terW, terH);
      camera.layers.set(LAYER_TERRAIN_DIST);
      renderer.setRenderTarget(rtDist);
      renderer.setClearColor(0xffffff, 1);
      renderer.clear(true, true, true);
      renderer.autoClear = false;
      renderer.render(scene, camera);
      if (isBrowserRuntime() && !distDiagLogged) {
        distDiagLogged = true;
        const gl2 = renderer.getContext();
        console.warn(
          `[ForeScape WebGL Diag:frame0-postDist] t=${Math.round(performance.now())}ms rt=${terW}x${terH} lost=${gl2.isContextLost()} err=${gl2.getError()} fb=${gl2.checkFramebufferStatus(gl2.FRAMEBUFFER)}`,
        );
      }
    }
    renderer.setClearColor(distClear, prevClearAlpha);
  };

  const prepareTerrainDistance = (
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    cacheKey?: string,
  ): boolean => {
    if (!vst.terrainDistOn) return false;
    const [terW, terH] = terrainMrtSize();
    if (
      cacheKey &&
      cacheKey === vst.lastTerrainPassKey &&
      vst.lastTerrainLitState === vst.terrainLitOn &&
      (vst.terrainLitOn ? (rtLit.width === terW && rtLit.height === terH) : (rtDist.width === terW && rtDist.height === terH))
    ) {
      vst.distPrepared = true;
      return false;
    }
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevMask = camera.layers.mask;
    drawTerrainDistance(renderer, scene, camera);
    vst.lastTerrainPassKey = cacheKey ?? '';
    vst.lastTerrainLitState = vst.terrainLitOn;
    vst.distPrepared = true;
    camera.layers.mask = prevMask;
    renderer.autoClear = prevAutoClear;
    renderer.setRenderTarget(prevTarget);
    return true;
  };

  return { runPost, distClear, DIST_CLEAR_VEC, terrainMrtSize, drawTerrainDistance, prepareTerrainDistance };
}
export type CmpC3 = CmpC2 & ReturnType<typeof runCmpStage2>;
