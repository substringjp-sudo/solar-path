/**
 * SceneComposerPrep.ts — createSceneComposer 의 한 덩어리: 셰이더 예열 · 블릿 · 광선 이득 · 흔들림 · 후처리 도우미.
 *
 * SceneComposer.ts 의 createSceneComposer 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 여러 단계에 걸쳐 바뀌는 `let` 상태는 `st` 객체의
 * 속성으로 바뀌었고(`x` → `st.x`), 그 밖의 이름은 앞 단계가 돌려준 `c` 에서 받습니다. 그림 고정 시험: tools/audit/golden-volsky.js.
 */
import * as THREE from 'three';
import { createStaggeredShaderCompiler, isMaterialCompiled } from '../../utils/perf/staggeredShaderCompiler';
import type { CmpC1 } from './SceneComposerSetup';
import { ramp, RAY_ALT_OFF, RAY_ALT_FULL, RAY_ALT_HIGH_FULL, RAY_ALT_HIGH_OFF, RAY_OFFSCREEN_MARGIN } from './SceneComposerCore';

export function runCmpStage1(c: CmpC1) {
  const { opaqueQuad, blitCam, blitScene, opaqueMat, rtScene, extMaskQuad, extMaskMat, extFrontQuad, extFrontMat, fxaaQuad, fxaaMat, brightQuad, brightMat, rtBloomA, blurQuad, blurMat, bloomQuad, bloomMat, rayQuad, rayMat, rtRay, overQuad, overMat, copyQuad, copyMat, accumBlendQuad, accumBlendMat, accumResolveQuad, accumResolveMat, bloom, rays, sunView, sunPoint, vst } = c;


  // 분할 컴파일(Staggered Shader Compilation): 11개 2D 합성·후처리 셰이더를 프레임당 1개씩 나누어 링크합니다.
  vst.staggeredCompile = false;
  vst.hasRenderedToScreen = false;
  vst.deferredLastFrame = false;
  const shaderPrewarmer = createStaggeredShaderCompiler('SceneComposer');
  // 기본 볼륨 하늘 경로에서 쓰지 않는 rtScene/rtBloomA/rtRay(~25MB+)가 예열만으로 GPU에 강제 할당되지 않도록 renderTarget: null로 컴파일합니다.
  shaderPrewarmer.enqueueMany([
    { id: 'opaque', label: 'composer:opaque', object: opaqueQuad, camera: blitCam, targetScene: blitScene, material: opaqueMat, renderTarget: null, priority: 1 },
    { id: 'extMask', label: 'composer:extMask', object: extMaskQuad, camera: blitCam, targetScene: blitScene, material: extMaskMat, renderTarget: null, priority: 2 },
    { id: 'extFront', label: 'composer:extFront', object: extFrontQuad, camera: blitCam, targetScene: blitScene, material: extFrontMat, renderTarget: null, priority: 3 },
    { id: 'bright', label: 'composer:bright', object: brightQuad, camera: blitCam, targetScene: blitScene, material: brightMat, renderTarget: null, priority: 4 },
    { id: 'blur', label: 'composer:blur', object: blurQuad, camera: blitCam, targetScene: blitScene, material: blurMat, renderTarget: null, priority: 5 },
    { id: 'bloom', label: 'composer:bloom', object: bloomQuad, camera: blitCam, targetScene: blitScene, material: bloomMat, renderTarget: null, priority: 6 },
    { id: 'ray', label: 'composer:ray', object: rayQuad, camera: blitCam, targetScene: blitScene, material: rayMat, renderTarget: null, priority: 7 },
    { id: 'over', label: 'composer:over', object: overQuad, camera: blitCam, targetScene: blitScene, material: overMat, renderTarget: null, priority: 8 },
    { id: 'copy', label: 'composer:copy', object: copyQuad, camera: blitCam, targetScene: blitScene, material: copyMat, renderTarget: null, priority: 9 },
    { id: 'accumBlend', label: 'composer:accumBlend', object: accumBlendQuad, camera: blitCam, targetScene: blitScene, material: accumBlendMat, renderTarget: null, priority: 10 },
    { id: 'accumResolve', label: 'composer:accumResolve', object: accumResolveQuad, camera: blitCam, targetScene: blitScene, material: accumResolveMat, renderTarget: null, priority: 11 },
    { id: 'fxaa', label: 'composer:fxaa', object: fxaaQuad, camera: blitCam, targetScene: blitScene, material: fxaaMat, renderTarget: null, priority: 12 },
  ]);

  const prewarmShadersStep = (renderer: THREE.WebGLRenderer, maxPerFrame = 1) => {
    const r = shaderPrewarmer.step(renderer, maxPerFrame);
    return { compiled: r.compiled, remaining: r.remaining, done: r.done };
  };

  const quadRenderTarget = (q: THREE.Mesh, postOn: boolean): THREE.WebGLRenderTarget | null => {
    if (q === brightQuad || q === blurQuad) return rtBloomA;
    if (q === rayQuad) return rtRay;
    if (q === bloomQuad || q === copyQuad || q === accumResolveQuad || q === fxaaQuad) return null;
    if (q === accumBlendQuad) return rtScene;
    return postOn ? rtScene : null;
  };

  /** 이번 renderTo 프레임에 필요한 합성기 쿼드 중 아직 링크되지 않은 셰이더 목록을 찾습니다. */
  const findPendingQuads = (
    renderer: THREE.WebGLRenderer,
    softPath: boolean,
    postOn: boolean,
  ): THREE.Mesh[] => {
    const needed: THREE.Mesh[] = [];
    if (vst.externalSky) {
      needed.push(opaqueQuad, extMaskQuad);
      if (vst.terrainDistOn) needed.push(extFrontQuad);
    } else if (softPath) {
      needed.push(opaqueQuad, overQuad);
    }
    if (postOn) {
      needed.push(brightQuad, bloomQuad);
      if (bloom.strength > 0.001) needed.push(blurQuad);
      if (softPath && !vst.interacting && rays.strength > 0.001 && vst.sunDirWorld !== null) needed.push(rayQuad);
    }
    const scaledCanvas = vst.pixelRows > 0 || vst.renderScale < 0.995;
    if (scaledCanvas) needed.push(copyQuad);
    if (!postOn && vst.antiAlias && !scaledCanvas) needed.push(fxaaQuad);
    const pending: THREE.Mesh[] = [];
    for (let i = 0; i < needed.length; i++) {
      const q = needed[i];
      if (!isMaterialCompiled(renderer, q.material as THREE.Material)) pending.push(q);
    }
    return pending;
  };

  const blit = (renderer: THREE.WebGLRenderer, mesh: THREE.Mesh, tex: THREE.Texture) => {
    const uni = (mesh.material as THREE.ShaderMaterial).uniforms;
    uni.uTex.value = tex;
    // 재구성 필터가 텍셀 격자를 알아야 합니다. 렌더 타깃 텍스처는
    // `image` 에 크기를 들고 있으므로 크기 변경에도 저절로 따라갑니다.
    if (uni.uTexSize) {
      const img = tex.image as { width?: number; height?: number } | undefined;
      (uni.uTexSize.value as THREE.Vector2).set(
        Math.max(1, img?.width ?? 1),
        Math.max(1, img?.height ?? 1)
      );
    }
    blitScene.clear();
    blitScene.add(mesh);
    // blit 자체는 층과 무관합니다 — 전용 씬이라 카메라 층 마스크를 되돌려 둡니다.
    blitCam.layers.enableAll();
    renderer.render(blitScene, blitCam);
    blitScene.remove(mesh);
  };


  /**
   * 이번 프레임에 광선이 실제로 얼마나 들어갈지. 세 가지를 곱합니다:
   * 설정 세기 × 태양 고도 감쇠 × 화면 밖 감쇠. 0이면 방사형 블러 패스를
   * 통째로 건너뜁니다.
   *
   * ⚠ **카메라 뒤의 태양은 반드시 걸러야 합니다.** 투영은 카메라 뒤의 점도
   * 화면 좌표를 내놓는데 그 좌표는 뒤집혀 있어서, 광선이 엉뚱한 점으로
   * 모여드는 그림이 나옵니다. 뷰 공간 z로 먼저 자릅니다.
   */
  const computeRayGain = (camera: THREE.Camera): number => {
    if (!vst.sunDirWorld || rays.strength <= 0.001) return 0;

    const altFade =
      ramp(vst.sunAltDeg, RAY_ALT_OFF, RAY_ALT_FULL) *
      (1 - ramp(vst.sunAltDeg, RAY_ALT_HIGH_FULL, RAY_ALT_HIGH_OFF));
    if (altFade <= 0) return 0;

    sunView.copy(vst.sunDirWorld).transformDirection(camera.matrixWorldInverse);
    if (sunView.z >= 0) return 0; // 카메라 뒤

    // 카메라 위치에서 태양 방향으로 멀리 찍은 점 — 방향만 쓰므로 거리는
    // 원근에 묻힐 만큼이면 됩니다.
    sunPoint.copy(vst.sunDirWorld).normalize().multiplyScalar(1e4).add(camera.position);
    sunPoint.project(camera);
    (rayMat.uniforms.uSunUv.value as THREE.Vector2).set(
      sunPoint.x * 0.5 + 0.5,
      sunPoint.y * 0.5 + 0.5
    );

    const offX = Math.max(0, Math.abs(sunPoint.x) - 1);
    const offY = Math.max(0, Math.abs(sunPoint.y) - 1);
    const edgeFade = 1 - ramp(Math.hypot(offX, offY), 0, RAY_OFFSCREEN_MARGIN);

    return rays.strength * altFade * edgeFade;
  };

  vst.shimmerAmt = 0, vst.shimmerTime = 0;
  const shimmerPoint = new THREE.Vector3();
  const applyShimmer = (camera: THREE.Camera) => {
    const u = opaqueMat.uniforms.uShimmer.value as THREE.Vector4;
    if (!vst.sunDirWorld || vst.shimmerAmt <= 0.001) { u.z = 0; return; }
    shimmerPoint.copy(vst.sunDirWorld).transformDirection(camera.matrixWorldInverse);
    if (shimmerPoint.z >= 0) { u.z = 0; return; }   // 카메라 뒤
    shimmerPoint.copy(vst.sunDirWorld).normalize().multiplyScalar(1e4).add(camera.position).project(camera);
    u.set(shimmerPoint.x * 0.5 + 0.5, shimmerPoint.y * 0.5 + 0.5, vst.shimmerAmt, vst.shimmerTime);
  };

  return { shaderPrewarmer, prewarmShadersStep, quadRenderTarget, findPendingQuads, blit, computeRayGain, shimmerPoint, applyShimmer };
}
export type CmpC2 = CmpC1 & ReturnType<typeof runCmpStage1>;
