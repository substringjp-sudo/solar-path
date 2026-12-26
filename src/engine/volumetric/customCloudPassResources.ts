/**
 * customCloudPassResources.ts — 구름 패스가 쓰는 자원 생성(대체 텍스처 · 렌더 타깃 · 방향 표 · 누적 재질).
 * customCloudPass.ts 에서 옮김(2026-12-23, 동작 변화 없음).
 */
import {
  ClampToEdgeWrapping, CustomBlending, Data3DTexture, DataTexture, GLSL3, HalfFloatType, LinearFilter, Matrix4, NearestFilter, NoColorSpace, OneFactor, OneMinusSrcAlphaFactor, RawShaderMaterial, type IUniform, RedFormat, RGBAFormat, UnsignedByteType, Vector2, Vector3, Vector4, WebGLRenderTarget,
} from 'three';
import { mulberry32 as rng } from '../../utils/math';
import { BILLOW_DIR_COUNT, FULLSCREEN_VERT, CLOUD_RAYMARCH_FRAG, CLOUD_RESOLVE_FRAG } from './customCloudPassGlsl';

export function makeBillowDirections(seed = 1): Vector4[] {
  const r = rng(seed * 104729 + 7);
  const out: Vector4[] = [];
  for (let i = 0; i < BILLOW_DIR_COUNT; i++) {
    const u = 2 * r() - 1;
    const th = 2 * Math.PI * r();
    const s = Math.sqrt(Math.max(0, 1 - u * u));
    out.push(new Vector4(s * Math.cos(th), s * Math.sin(th), u, 2 * Math.PI * r()));
  }
  return out;
}

export function makeFallback2D(r = 0, g = 0, b = 0, a = 0): DataTexture {
  const t = new DataTexture(new Uint8Array([r, g, b, a]), 1, 1, RGBAFormat, UnsignedByteType);
  t.minFilter = NearestFilter;
  t.magFilter = NearestFilter;
  t.wrapS = ClampToEdgeWrapping;
  t.wrapT = ClampToEdgeWrapping;
  t.colorSpace = NoColorSpace;
  t.needsUpdate = true;
  return t;
}

export function makeFallback3D(): Data3DTexture {
  const t = new Data3DTexture(new Uint16Array([0]), 1, 1, 1);
  t.format = RedFormat;
  t.type = HalfFloatType;
  t.minFilter = NearestFilter;
  t.magFilter = NearestFilter;
  t.wrapS = ClampToEdgeWrapping;
  t.wrapT = ClampToEdgeWrapping;
  t.wrapR = ClampToEdgeWrapping;
  t.needsUpdate = true;
  return t;
}

export function makeCloudRT(w: number, h: number): WebGLRenderTarget {
  const rt = new WebGLRenderTarget(Math.max(1, w), Math.max(1, h), {
    count: 2,
    format: RGBAFormat,
    type: HalfFloatType,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    depthBuffer: false,
    stencilBuffer: false,
  });
  for (const tex of rt.textures) {
    tex.generateMipmaps = false;
    tex.colorSpace = NoColorSpace;
  }
  return rt;
}

/** 구름 셰이더를 나눠 그릴 때의 단계(customCloudRaymarch3.ts 의 CLOUD_STAGE_* 설명). */
export type CloudStage = 'MARCH' | 'SUB' | 'FAR';

/** 레이마치 재질. stage 가 있으면 그 단계만 남기고, 바탕(FAR) 위에 premultiplied over 로 겹침. */
export function makeMarchMaterial(
  uniforms: Record<string, IUniform>, distBake: boolean, sunBake: boolean, stage?: CloudStage,
): RawShaderMaterial {
  const defines: Record<string, number> = {};
  if (distBake) defines.DIST_BAKE = 1;
  if (sunBake) defines.SUN_BAKE_READ = 1;
  if (stage) defines[`CLOUD_STAGE_${stage}`] = 1;
  return new RawShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: CLOUD_RAYMARCH_FRAG,
    defines,
    depthTest: false,
    depthWrite: false,
    uniforms,
    ...(stage === 'MARCH' || stage === 'SUB'
      ? { blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor }
      : null),
  });
}

/** 누적(resolve) 패스 재질 — 첫 버퍼와 크기만 받아 만듦. */
export function makeResolveMaterial(
  current: WebGLRenderTarget, history: WebGLRenderTarget, fullW: number, fullH: number, curW: number, curH: number,
): RawShaderMaterial {
  return new RawShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: CLOUD_RESOLVE_FRAG,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      tCurrent: { value: current.textures[0] },
      tHistory: { value: history.textures[0] },
      tCurrentDepth: { value: current.textures[1] },
      tHistoryDepth: { value: history.textures[1] },
      uInvProj: { value: new Matrix4() },
      uCamToEcef: { value: new Matrix4() },
      uPrevViewProj: { value: new Matrix4() },
      uCamPosEcef: { value: new Vector3() },
      uEarthRadiusM: { value: 6360000 },
      uReprojAltM: { value: 3000 },
      uFullSize: { value: new Vector2(fullW, fullH) },
      uCurSize: { value: new Vector2(curW, curH) },
      uCurrentScale: { value: new Vector2(1, 1) },
      uActiveCell: { value: new Vector2(0, 0) },
      uUpscaleOn: { value: 1 },
      uHasHistory: { value: 0 },
      uTemporalAlpha: { value: 0.25 },
      uCamMotion: { value: 0 },
      uFastScrub: { value: 0 },
    },
  });
}
