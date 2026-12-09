/**
 * SceneComposerAccum.ts — 장노출 시간 누적(Temporal Accumulation): 프레임을 가중 평균으로 쌓아 두 장의 핑퐁 버퍼에 두고 마지막에 풀어 화면으로 냅니다.
 *
 * SceneComposer.ts 의 createSceneComposer 안에 있던 누적 상태 · 함수를 그대로 옮긴 것(2026-12-09 분해). 합성기의 렌더 함수(renderTo) · blit · 지형 거리 판 ·
 * 크기 · 디더는 `deps` 로 받습니다(값이 바뀔 수 있어 읽는 함수). 그림 고정 시험: tools/audit/golden-composer.js 의 accum-* 항목.
 */
import * as THREE from 'three';

export interface AccumDeps {
  rtOptions: THREE.RenderTargetOptions;
  getW: () => number;
  getH: () => number;
  getDither: () => number;
  isTerrainDistOn: () => boolean;
  activeDistTex: () => THREE.Texture;
  renderTo: (renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, targetOverride?: THREE.WebGLRenderTarget) => void;
  blit: (renderer: THREE.WebGLRenderer, mesh: THREE.Mesh, tex: THREE.Texture) => void;
  accumBlendMat: THREE.ShaderMaterial;
  accumResolveMat: THREE.ShaderMaterial;
  accumBlendQuad: THREE.Mesh;
  accumResolveQuad: THREE.Mesh;
}

export function createAccumulation(deps: AccumDeps) {
  const { rtOptions, activeDistTex, renderTo, blit, accumBlendMat, accumResolveMat, accumBlendQuad, accumResolveQuad } = deps;
  let rtAccumFrame: THREE.WebGLRenderTarget | null = null;
  let rtAccumA: THREE.WebGLRenderTarget | null = null;
  let rtAccumB: THREE.WebGLRenderTarget | null = null;
  let rtFixedBase: THREE.WebGLRenderTarget | null = null;
  let accumHalfFloat = false;
  let accumPing = 0;
  let accumWeightSum = 0;

  const ensureAccumTargets = (renderer: THREE.WebGLRenderer) => {
    const w = deps.getW(), h = deps.getH();
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const hasFloatBuf = !!(
      gl.getExtension?.('EXT_color_buffer_float') ||
      gl.getExtension?.('EXT_color_buffer_half_float')
    );
    accumHalfFloat = renderer.capabilities.isWebGL2 && hasFloatBuf;
    const accumType = accumHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;
    const accumOpts: THREE.RenderTargetOptions = { ...rtOptions, type: accumType };
    if (!rtAccumFrame) rtAccumFrame = new THREE.WebGLRenderTarget(w, h, { ...rtOptions, depthBuffer: true });
    if (!rtAccumA || rtAccumA.texture.type !== accumType) {
      rtAccumA?.dispose();
      rtAccumB?.dispose();
      rtAccumA = new THREE.WebGLRenderTarget(w, h, accumOpts);
      rtAccumB = new THREE.WebGLRenderTarget(w, h, accumOpts);
    }
    if (!rtFixedBase) rtFixedBase = new THREE.WebGLRenderTarget(w, h, rtOptions);
    if (rtAccumFrame.width !== w || rtAccumFrame.height !== h) rtAccumFrame.setSize(w, h);
    if (rtAccumA.width !== w || rtAccumA.height !== h) rtAccumA.setSize(w, h);
    if (rtAccumB!.width !== w || rtAccumB!.height !== h) rtAccumB!.setSize(w, h);
    if (rtFixedBase.width !== w || rtFixedBase.height !== h) rtFixedBase.setSize(w, h);
  };

  const clearAccumTargets = (renderer: THREE.WebGLRenderer) => {
    const prev = renderer.getRenderTarget();
    const prevAuto = renderer.autoClear;
    renderer.autoClear = true;
    for (const rt of [rtAccumA, rtAccumB, rtFixedBase]) {
      if (!rt) continue;
      renderer.setRenderTarget(rt);
      renderer.setClearColor(0x000000, 1);
      renderer.clear(true, false, false);
    }
    renderer.autoClear = prevAuto;
    renderer.setRenderTarget(prev);
  };

  const beginAccumulation = (renderer: THREE.WebGLRenderer) => {
    ensureAccumTargets(renderer);
    accumPing = 0;
    accumWeightSum = 0;
    clearAccumTargets(renderer);
  };

  const renderAccumStep = (
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    opts?: { weight?: number; captureAsFixedBase?: boolean; lighten?: boolean },
  ) => {
    ensureAccumTargets(renderer);
    const frameRt = rtAccumFrame!;
    const dst = accumPing === 0 ? rtAccumA! : rtAccumB!;
    const src = accumPing === 0 ? rtAccumB! : rtAccumA!;
    const wStep = Math.max(1e-4, opts?.weight ?? 1);
    const prevWeightSum = accumWeightSum;
    accumWeightSum += wStep;
    const alpha = prevWeightSum <= 0 ? 1 : wStep / accumWeightSum;

    renderTo(renderer, scene, camera, frameRt);

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevMask = camera.layers.mask;

    if (opts?.captureAsFixedBase && rtFixedBase) {
      renderer.setRenderTarget(rtFixedBase);
      renderer.autoClear = true;
      accumBlendMat.uniforms.uPrev.value = frameRt.texture;
      accumBlendMat.uniforms.uDist.value = activeDistTex();
      accumBlendMat.uniforms.uAlpha.value = 1;
      accumBlendMat.uniforms.uEncodePrev.value = 0;
      accumBlendMat.uniforms.uPackGroundMask.value = deps.isTerrainDistOn() ? 1 : 0;
      blit(renderer, accumBlendQuad, frameRt.texture);
      accumBlendMat.uniforms.uPackGroundMask.value = 0;
    }

    renderer.setRenderTarget(dst);
    renderer.autoClear = true;
    accumBlendMat.uniforms.uPrev.value = src.texture;
    accumBlendMat.uniforms.uDist.value = activeDistTex();
    accumBlendMat.uniforms.uAlpha.value = alpha;
    accumBlendMat.uniforms.uEncodePrev.value = accumHalfFloat ? 1 : 0;
    accumBlendMat.uniforms.uPackGroundMask.value = 0;
    accumBlendMat.uniforms.uLighten.value = opts?.lighten ? 1 : 0;
    blit(renderer, accumBlendQuad, frameRt.texture);

    accumPing = 1 - accumPing;
    camera.layers.mask = prevMask;
    renderer.autoClear = prevAutoClear;
    renderer.setRenderTarget(prevTarget);
  };

  const resolveAccumulation = (
    renderer: THREE.WebGLRenderer,
    opts?: { exposureGain?: number; shadowLift?: number; useFixedGround?: boolean; asinhStrength?: number },
  ) => {
    if (!rtAccumA || !rtAccumB) return;
    accumResolveMat.uniforms.uAsinhK.value = opts?.asinhStrength ?? 10;
    // 직전 step 에서 쓴 버퍼가 (1 - accumPing) 쪽에 놓임
    const latest = accumPing === 1 ? rtAccumA : rtAccumB;
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;

    renderer.setRenderTarget(null);
    renderer.autoClear = true;
    accumResolveMat.uniforms.uBase.value = (rtFixedBase ?? latest).texture;
    accumResolveMat.uniforms.uEncodeAccum.value = accumHalfFloat ? 1 : 0;
    accumResolveMat.uniforms.uGain.value = Math.max(0.1, opts?.exposureGain ?? 1);
    accumResolveMat.uniforms.uShadowLift.value = Math.max(0, opts?.shadowLift ?? 0);
    accumResolveMat.uniforms.uUseFixedGround.value = opts?.useFixedGround ? 1 : 0;
    accumResolveMat.uniforms.uDither.value = deps.getDither();
    blit(renderer, accumResolveQuad, latest.texture);

    renderer.autoClear = prevAutoClear;
    renderer.setRenderTarget(prevTarget);
  };

  const endAccumulation = () => {
    rtAccumFrame?.dispose(); rtAccumFrame = null;
    rtAccumA?.dispose(); rtAccumA = null;
    rtAccumB?.dispose(); rtAccumB = null;
    rtFixedBase?.dispose(); rtFixedBase = null;
    accumWeightSum = 0;
    accumPing = 0;
  };

  /** 크기가 바뀔 때(합성기 resize) — 이미 만든 누적 버퍼만 새 크기로. */
  const resizeAccumTargets = () => {
    const w = deps.getW(), h = deps.getH();
    rtAccumFrame?.setSize(w, h);
    rtAccumA?.setSize(w, h);
    rtAccumB?.setSize(w, h);
    rtFixedBase?.setSize(w, h);
  };

  return { beginAccumulation, renderAccumStep, resolveAccumulation, endAccumulation, resizeAccumTargets };
}
