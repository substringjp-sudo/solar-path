/**
 * webglCapabilities.ts — GPU·OS·브라우저별 WebGL2 확장 활성화 및 안전 폴백 유틸리티.
 *
 * Safari/WebKit, Firefox, Windows ANGLE(D3D11), Android(Adreno/Mali), 소프트웨어 렌더러(SwiftShader 등)마다
 * 부동소수 FBO(EXT_color_buffer_float / half_float), 선형 필터링(OES_texture_float_linear),
 * 부동소수 블렌딩(EXT_float_blend), 텍스처 유닛/MRT 한도가 다릅니다.
 * 컨텍스트 생성 직후 필요한 확장을 선제 활성화하고 안전한 렌더타깃 타입을 선택합니다.
 */
import { isBrowserRuntime } from '../browserRuntime';
import { FloatType, HalfFloatType, UnsignedByteType } from 'three';

export interface WebglCapabilitiesInfo {
  canRenderFloat: boolean;
  canRenderHalfFloat: boolean;
  canFloatLinear: boolean;
  canHalfFloatLinear: boolean;
  canFloatBlend: boolean;
  hasParallelCompile: boolean;
  maxTextureUnits: number;
  maxVertexTextureUnits: number;
  maxDrawBuffers: number;
  max3DTextureSize: number;
  maxTextureSize: number;
  unmaskedRenderer: string;
  isSoftwareRenderer: boolean;
}

type GlLike = Partial<WebGL2RenderingContext> & {
  getExtension?: (name: string) => unknown;
  getParameter?: (pname: number) => unknown;
  isContextLost?: () => boolean;
};

const capCache = new WeakMap<object, WebglCapabilitiesInfo>();

const SOFTWARE_RENDERER_RE = /swiftshader|llvmpipe|softpipe|microsoft basic render|warp|subzero|lavapipe/i;

function safeExt(gl: GlLike | null | undefined, name: string): boolean {
  if (!gl || typeof gl.getExtension !== 'function') return false;
  try {
    return Boolean(gl.getExtension(name));
  } catch {
    return false;
  }
}

function safeParam(gl: GlLike | null | undefined, pname: number | undefined, fallback: number): number {
  if (!gl || typeof gl.getParameter !== 'function' || typeof pname !== 'number') return fallback;
  try {
    const v = Number(gl.getParameter(pname));
    return Number.isFinite(v) && v > 0 ? v : fallback;
  } catch {
    return fallback;
  }
}

export function initWebglCapabilities(gl: GlLike | null | undefined): WebglCapabilitiesInfo {
  if (gl && typeof gl === 'object') {
    const cached = capCache.get(gl);
    if (cached) return cached;
  }
  const isWeb = isBrowserRuntime();

  // Safari/Firefox/ANGLE 호환을 위해 WebGL2 부동소수·선형 필터·블렌딩 확장을 컨텍스트 초기 시점에 선제 활성화합니다.
  const extColorFloat = safeExt(gl, 'EXT_color_buffer_float');
  const extColorHalfFloat = safeExt(gl, 'EXT_color_buffer_half_float');
  const extFloatLinear = safeExt(gl, 'OES_texture_float_linear');
  const extHalfFloatLinear = safeExt(gl, 'OES_texture_half_float_linear');
  const extFloatBlend = !isWeb || safeExt(gl, 'EXT_float_blend');
  const hasParallelCompile = safeExt(gl, 'KHR_parallel_shader_compile');

  let unmaskedRenderer = '';
  try {
    const dbg = gl?.getExtension?.('WEBGL_debug_renderer_info') as { UNMASKED_RENDERER_WEBGL?: number } | null;
    if (dbg && typeof dbg.UNMASKED_RENDERER_WEBGL === 'number' && typeof gl?.getParameter === 'function') {
      unmaskedRenderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) ?? '');
    }
  } catch {
    // ignore
  }
  if (!unmaskedRenderer && typeof gl?.getParameter === 'function' && typeof gl.RENDERER === 'number') {
    try {
      unmaskedRenderer = String(gl.getParameter(gl.RENDERER) ?? '');
    } catch {
      // ignore
    }
  }

  const info: WebglCapabilitiesInfo = {
    canRenderFloat: extColorFloat,
    // WebGL2에서 EXT_color_buffer_float가 활성화되면 RGBA16F(HalfFloat)도 함께 렌더 가능합니다.
    canRenderHalfFloat: extColorFloat || extColorHalfFloat,
    canFloatLinear: extFloatLinear,
    canHalfFloatLinear: true, // WebGL2 코어 스펙상 RGBA16F는 선형 필터 기본 지원 (extHalfFloatLinear은 구형 호환용 선제 활성화)
    canFloatBlend: extFloatBlend,
    hasParallelCompile,
    maxTextureUnits: safeParam(gl, gl?.MAX_TEXTURE_IMAGE_UNITS, 16),
    maxVertexTextureUnits: safeParam(gl, gl?.MAX_VERTEX_TEXTURE_IMAGE_UNITS, 16),
    maxDrawBuffers: safeParam(gl, gl?.MAX_DRAW_BUFFERS, 4),
    max3DTextureSize: safeParam(gl, gl?.MAX_3D_TEXTURE_SIZE, 256),
    maxTextureSize: safeParam(gl, gl?.MAX_TEXTURE_SIZE, 4096),
    unmaskedRenderer,
    isSoftwareRenderer: SOFTWARE_RENDERER_RE.test(unmaskedRenderer),
  };

  // 미사용 경고 방지용 참조
  void extHalfFloatLinear;

  if (gl && typeof gl === 'object') {
    capCache.set(gl, info);
  }
  return info;
}

export function pickRenderTargetType(
  gl: GlLike | null | undefined,
  preferred: 'float' | 'half' = 'half',
  opts?: { needLinear?: boolean; needBlend?: boolean },
): typeof FloatType | typeof HalfFloatType | typeof UnsignedByteType {
  const caps = initWebglCapabilities(gl);
  const needLinear = opts?.needLinear ?? true;
  const needBlend = opts?.needBlend ?? false;

  if (
    preferred === 'float' &&
    caps.canRenderFloat &&
    (!needLinear || caps.canFloatLinear) &&
    (!needBlend || caps.canFloatBlend)
  ) {
    return FloatType;
  }
  if (caps.canRenderHalfFloat) {
    return HalfFloatType;
  }
  return UnsignedByteType;
}

export function isWebglContextUsable(gl: GlLike | null | undefined): boolean {
  if (!gl) return false;
  try {
    if (typeof gl.isContextLost === 'function' && gl.isContextLost()) return false;
    return true;
  } catch {
    return false;
  }
}
