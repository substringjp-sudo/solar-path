/**
 * SceneComposerMaterials.ts — 합성기(`createSceneComposer`)가 쓰는 전체화면 사각형 · 셰이더 머티리얼 모음.
 *
 * SceneComposer.ts 의 createSceneComposer 안에 있던 머티리얼 · 사각형 만들기를 그대로 옮긴 것(2026-12-09 분해). 값(유니폼 초깃값 · 블렌딩 · 셰이더)은
 * 한 글자도 바꾸지 않았고, 달라진 건 `bloom` · `rays` · `dither` · `w` · `h` 를 인자로 받는다는 것뿐입니다. 그림 고정 시험: tools/audit/golden-composer.js.
 */
import * as THREE from 'three';
import { NEAR_PHOTO_GLSL } from './nearDetailGlsl';
import { nearDetailOn } from './terrainLook';
import {
  ACCUM_BLEND_FRAG,
  ACCUM_RESOLVE_FRAG,
  BLIT_VERT,
  BLOOM_COMPOSITE_FRAG,
  BLUR_FRAG,
  BRIGHT_FRAG,
  FXAA_FRAG,
  PIXEL_COPY_FRAG,
  RAY_FRAG,
} from './SceneComposerShaders';

export interface ComposerMaterialsInit {
  bloom: { threshold: number; knee: number; strength: number };
  rays: { density: number; decay: number; maskInner: number; maskOuter: number };
  /** 지금 디더 세기(배경 blit 의 초깃값). */
  dither: number;
  /** 누적 풀기 머티리얼의 디더 초깃값(처음엔 기본 디더, 풀 때 현재 값으로 덮음). */
  defaultDither: number;
  /** 카트멀롬 · 디노이즈 조각을 끼워 만든 조각 셰이더 넷(원문은 SceneComposer.ts 에 둠 — capture-test.mjs 정합 검사). */
  frag: { BLIT_FRAG: string; EXT_MASK_FRAG: string; EXT_FRONT_FRAG: string; UPSCALE_FRAG: string };
  /** 내부 그림 크기(FXAA 의 1/해상도 초깃값). */
  w: number;
  h: number;
}

export function createComposerMaterials(init: ComposerMaterialsInit) {
  const { bloom, rays, dither, defaultDither, w, h } = init;
  const { BLIT_FRAG, EXT_MASK_FRAG, EXT_FRONT_FRAG, UPSCALE_FRAG } = init.frag;
  const quad = new THREE.PlaneGeometry(2, 2);
  const blitCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  // 배경 blit — 저해상도 하늘을 원해상도로 올리면서 디더를 겁니다.
  const opaqueMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null as THREE.Texture | null },
      uTexSize: { value: new THREE.Vector2(1, 1) },
      uDist: { value: null as THREE.Texture | null },
      uDistOn: { value: 0 },
      uSurfaceDither: { value: 0 },
      uCatmull: { value: 1 },
      uDenoise: { value: 0 },
      uDither: { value: dither },
      uEncodeSrgb: { value: 0 }, uAntiAlias: { value: 0 }, uTimewarpOn: { value: 0 }, uTimewarpH: { value: new THREE.Matrix3() },
      uShimmer: { value: new THREE.Vector4(0.5, 0.5, 0, 0) },
    },
    vertexShader: BLIT_VERT,
    fragmentShader: nearDetailOn() ? UPSCALE_FRAG.replace('  if (uEncodeSrgb > 0.5) c = linearToSrgb(c);', (m) => NEAR_PHOTO_GLSL + m) : UPSCALE_FRAG,
    depthTest: false,
    depthWrite: false,
  });
  // 구름 blit — **미리곱해진** 색을 얹습니다 (파일 상단 알파 합성 주석).
  const overMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null as THREE.Texture | null },
      uTexSize: { value: new THREE.Vector2(1, 1) },
      uCatmull: { value: 1 },
      uDist: { value: null as THREE.Texture | null },
      uDistOn: { value: 0 },
    },
    vertexShader: BLIT_VERT,
    fragmentShader: BLIT_FRAG,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  });

  // §127 볼륨 하늘 — 천체 가리기(보통 알파 합성, 목적지 알파는 그대로)와 LAYER_MID 앞 구름·안개 덮기(미리곱 over).
  const extMaskMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null as THREE.Texture | null },
      uTexSize: { value: new THREE.Vector2(1, 1) },
      uCatmull: { value: 1 },
      uDenoise: { value: 1 },
      uDist: { value: null as THREE.Texture | null },
      uDistOn: { value: 0 }, uTimewarpOn: { value: 0 }, uTimewarpH: { value: new THREE.Matrix3() },
    },
    vertexShader: BLIT_VERT,
    fragmentShader: EXT_MASK_FRAG,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.SrcAlphaFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
  });
  const extFrontMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null as THREE.Texture | null },
      uTexSize: { value: new THREE.Vector2(1, 1) },
      uCatmull: { value: 1 },
      uDenoise: { value: 1 },
      uDist: { value: null as THREE.Texture | null },
      uTerrainLitOn: { value: 0 }, uAntiAlias: { value: 0 }, uTimewarpOn: { value: 0 }, uTimewarpH: { value: new THREE.Matrix3() },
    },
    vertexShader: BLIT_VERT,
    fragmentShader: EXT_FRONT_FRAG,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
  });

  const brightMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null as THREE.Texture | null },
      uThreshold: { value: bloom.threshold },
      uKnee: { value: bloom.knee },
    },
    vertexShader: BLIT_VERT,
    fragmentShader: BRIGHT_FRAG,
    depthTest: false,
    depthWrite: false,
  });
  const blurMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null as THREE.Texture | null },
      uStep: { value: new THREE.Vector2() },
    },
    vertexShader: BLIT_VERT,
    fragmentShader: BLUR_FRAG,
    depthTest: false,
    depthWrite: false,
  });
  const rayMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null as THREE.Texture | null },
      uSunUv: { value: new THREE.Vector2(0.5, 0.5) },
      uAspect: { value: new THREE.Vector2(1, 1) },
      uDensity: { value: rays.density },
      uDecay: { value: rays.decay },
      uMaskInner: { value: rays.maskInner },
      uMaskOuter: { value: rays.maskOuter },
    },
    vertexShader: BLIT_VERT,
    fragmentShader: RAY_FRAG,
    depthTest: false,
    depthWrite: false,
  });
  const bloomMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null as THREE.Texture | null },
      uBloom: { value: null as THREE.Texture | null },
      uRay: { value: null as THREE.Texture | null },
      uStrength: { value: bloom.strength },
      uRayStrength: { value: 0 },
    },
    vertexShader: BLIT_VERT,
    fragmentShader: BLOOM_COMPOSITE_FRAG,
    depthTest: false,
    depthWrite: false,
  });
  const fxaaMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null as THREE.Texture | null },
      uInvRes: { value: new THREE.Vector2(1 / Math.max(1, w), 1 / Math.max(1, h)) },
    },
    vertexShader: BLIT_VERT,
    fragmentShader: FXAA_FRAG,
    depthTest: false,
    depthWrite: false,
  });

  const opaqueQuad = new THREE.Mesh(quad, opaqueMat);
  const overQuad = new THREE.Mesh(quad, overMat);
  const extMaskQuad = new THREE.Mesh(quad, extMaskMat);
  const extFrontQuad = new THREE.Mesh(quad, extFrontMat);
  const fxaaQuad = new THREE.Mesh(quad, fxaaMat);
  fxaaQuad.frustumCulled = false;
  extMaskQuad.frustumCulled = false;
  extFrontQuad.frustumCulled = false;

  const copyMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null as THREE.Texture | null },
      uTexSize: { value: new THREE.Vector2(1, 1) },
      uFactor: { value: 1 },
      uJitter: { value: 0 },
    },
    vertexShader: BLIT_VERT,
    // 화면 화소를 배율로 나눈 칸의 **가운데**를 읽습니다 — 모든 도트가 정확히 배율 × 배율.
    fragmentShader: PIXEL_COPY_FRAG,
    depthTest: false,
    depthWrite: false,
  });
  const copyQuad = new THREE.Mesh(quad, copyMat);
  copyQuad.frustumCulled = false;
  const brightQuad = new THREE.Mesh(quad, brightMat);
  const blurQuad = new THREE.Mesh(quad, blurMat);
  const rayQuad = new THREE.Mesh(quad, rayMat);
  const bloomQuad = new THREE.Mesh(quad, bloomMat);
  rayQuad.frustumCulled = false;
  brightQuad.frustumCulled = false;
  blurQuad.frustumCulled = false;
  bloomQuad.frustumCulled = false;
  opaqueQuad.frustumCulled = false;
  overQuad.frustumCulled = false;

  // ── 장노출 시간 누적(Temporal Accumulation) 리소스 — 필요할 때만 지연 할당 ──
  const accumBlendMat = new THREE.ShaderMaterial({
    uniforms: {
      uPrev: { value: null as THREE.Texture | null },
      uTex: { value: null as THREE.Texture | null },
      uDist: { value: null as THREE.Texture | null },
      uAlpha: { value: 1 },
      uEncodePrev: { value: 0 },
      uPackGroundMask: { value: 0 },
      uLighten: { value: 0 },
    },
    vertexShader: BLIT_VERT,
    fragmentShader: ACCUM_BLEND_FRAG,
    depthTest: false,
    depthWrite: false,
  });
  const accumResolveMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null as THREE.Texture | null },
      uBase: { value: null as THREE.Texture | null },
      uEncodeAccum: { value: 0 },
      uGain: { value: 1 },
      uAsinhK: { value: 10 },
      uShadowLift: { value: 0 },
      uUseFixedGround: { value: 0 },
      uDither: { value: defaultDither },
    },
    vertexShader: BLIT_VERT,
    fragmentShader: ACCUM_RESOLVE_FRAG,
    depthTest: false,
    depthWrite: false,
  });
  const accumBlendQuad = new THREE.Mesh(quad, accumBlendMat);
  const accumResolveQuad = new THREE.Mesh(quad, accumResolveMat);
  accumBlendQuad.frustumCulled = false;
  accumResolveQuad.frustumCulled = false;
  return { quad, blitCam, opaqueMat, overMat, extMaskMat, extFrontMat, brightMat, blurMat, rayMat, bloomMat, fxaaMat, opaqueQuad, overQuad, extMaskQuad, extFrontQuad, fxaaQuad, copyMat, copyQuad, brightQuad, blurQuad, rayQuad, bloomQuad, accumBlendMat, accumResolveMat, accumBlendQuad, accumResolveQuad };
}
