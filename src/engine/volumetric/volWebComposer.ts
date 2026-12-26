/**
 * volWebComposer.ts — 웹(Windows ANGLE/FXC) 전용 경량 직결 풀스크린 쿼드 합성기.
 *
 * `postprocessing` 의 `EffectComposer` / `EffectPass` 는 여러 Effect 를 하나의 `EffectMaterial`
 * 래퍼 셰이더로 동적 재결합하고 변수 접두어 치환·매크로 확장을 거쳐 셰이더 크기를 불립니다.
 * Windows D3D11 FXC(d3dcompiler_47.dll) 에서는 이 래퍼 비대화가 컴파일 시간을 크게 늘립니다.
 *
 * 이 모듈은 웹 환경에서 `EffectComposer` + `mainEffectPass` + `tonePass` 를 완전히 대체하여
 * 두 개의 최소 직결 `ShaderMaterial` 풀스크린 쿼드 패스(`VolSkyPass` + `VolTonePass`)로 실행합니다:
 * - `VolSkyPass`: `aerial.uniforms` 를 참조로 공유해 대기·하늘·구름 오버레이·연무·인라인 ACES 톤맵 수행
 * - `VolTonePass`: HDR 측광 분리 프레임에서만 `hdrRT` 를 읽어 `tMeterGain` + ACES 톤맵 수행
 */
import {
  GLSL3,
  LinearFilter,
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  Texture,
  Uniform,
  WebGLRenderer,
  WebGLRenderTarget,
  type Camera,
  type Material,
  type TextureDataType,
} from 'three';
import type { NativeAerialPerspectiveEffect } from '../atmosphere';

const FULLSCREEN_SKY_VERT = /* glsl */ `
uniform mat4 projectionMatrixInverse;
uniform mat4 viewToECEFMatrix;
uniform vec3 cameraPositionKm;

out vec2 vUv;
out vec3 vCameraPosition;
out vec3 vRayDirection;

void main() {
  vUv = uv;
  vCameraPosition = cameraPositionKm;
  vec4 clipPos = vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  vec4 viewPos = projectionMatrixInverse * clipPos;
  vec3 viewDir = viewPos.xyz / max(abs(viewPos.w), 1e-6);
  vRayDirection = (viewToECEFMatrix * vec4(viewDir, 0.0)).xyz;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const FULLSCREEN_TONE_VERT = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/** 톤 곡선. WebGPU 엔진도 이 원문을 옮겨 씀(tools/webgpu/gen-cloud-wgsl.js). */
export const TONE_COMMON_GLSL = /* glsl */ `
uniform float uToneExposure;
uniform float uToneChroma;
uniform float uToneSunAlt;
uniform float uEncodeSrgb;

vec3 volAcesFilmic(vec3 x) {
  const mat3 ACESInputMat = mat3(
    vec3(0.59719, 0.07600, 0.02840),
    vec3(0.35458, 0.90834, 0.13383),
    vec3(0.04823, 0.01566, 0.83777)
  );
  const mat3 ACESOutputMat = mat3(
    vec3( 1.60475, -0.10208, -0.00327),
    vec3(-0.53108,  1.10813, -0.07276),
    vec3(-0.07367, -0.00605,  1.07602)
  );
  vec3 v = ACESInputMat * (max(x, vec3(0.0)) / 0.6);
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return clamp(ACESOutputMat * (a / b), 0.0, 1.0);
}

vec3 volToneChromaMap(vec3 hdr) {
  vec3 t = volAcesFilmic(hdr);
  float w = uToneChroma * (1.0 - smoothstep(15.0, 35.0, uToneSunAlt));
  if (w <= 0.0) return t;
  const vec3 LW = vec3(0.2126, 0.7152, 0.0722);
  vec3 h = max(hdr, vec3(0.0));
  vec3 cP = h * (dot(t, LW) / max(dot(h, LW), 1e-6));
  cP /= max(1.0, max(cP.r, max(cP.g, cP.b)));
  return mix(t, cP, min(w, 1.0));
}

vec3 volLinearToSrgb(vec3 c) {
  vec3 hi = pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) * 1.055 - 0.055;
  vec3 lo = c * 12.92;
  return mix(lo, hi, step(vec3(0.0031308), c));
}
`;

const TONE_PASS_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tHdr;
uniform sampler2D tMeterGain;
uniform float uMeterOn;
${TONE_COMMON_GLSL}

void main() {
  vec4 c = texture(tHdr, vUv);
  float g = uMeterOn > 0.5 ? texture(tMeterGain, vec2(0.5)).r : 1.0;
  vec3 rgb = volToneChromaMap(c.rgb * g * uToneExposure);
  if (uEncodeSrgb > 0.5) rgb = volLinearToSrgb(rgb);
  fragColor = vec4(rgb, c.a);
}
`;

function buildSkyFragmentShader(aerialFragment: string): string {
  return [
    'precision highp float;',
    'precision highp int;',
    'precision highp sampler3D;',
    'in vec2 vUv;',
    'out vec4 fragColor;',
    'uniform float uInlineToneOn;',
    TONE_COMMON_GLSL,
    aerialFragment,
    'void main() {',
    '  vec4 outCol = vec4(0.0);',
    '  mainImage(vec4(0.0), vUv, outCol);',
    '  if (uInlineToneOn > 0.5) {',
    '    outCol.rgb = volToneChromaMap(outCol.rgb * uToneExposure);',
    '    if (uEncodeSrgb > 0.5) outCol.rgb = volLinearToSrgb(outCol.rgb);',
    '  }',
    '  fragColor = outCol;',
    '}',
  ].join('\n');
}

export interface VolWebComposer {
  render(dt: number, needSplitTone: boolean, toScreen: boolean): void;
  getOutputTexture(needSplitTone: boolean): Texture;
  getHdrTexture(): Texture;
  setSize(w: number, h: number): void;
  syncAerialShader(): void;
  getCompileTargets(): Array<{ label: string; scene: Scene; camera: Camera; material: Material }>;
  dispose(): void;
}

export function createVolWebComposer(
  renderer: WebGLRenderer,
  aerial: NativeAerialPerspectiveEffect,
  width: number,
  height: number,
  bufType: TextureDataType,
  shared: {
    inlineToneOn: Uniform<number>;
    meterGainTex: Uniform<Texture | null>;
    meterGainOn: Uniform<number>;
    uToneChroma: Uniform<number>;
    uToneSunAlt: Uniform<number>;
  },
): VolWebComposer {
  const w0 = Math.max(1, Math.round(width));
  const h0 = Math.max(1, Math.round(height));
  const mkRT = () => new WebGLRenderTarget(w0, h0, {
    type: bufType,
    format: RGBAFormat,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    depthBuffer: false,
    stencilBuffer: false,
  });
  const hdrRT = mkRT();
  const ldrRT = mkRT();

  const uToneExposure = new Uniform(renderer.toneMappingExposure || 1.0);
  const uSkyEncodeSrgb = new Uniform(0);
  const uToneEncodeSrgb = new Uniform(0);

  const fx = aerial as unknown as {
    uniforms: Map<string, Uniform>;
    defines: Map<string, string>;
    getFragmentShader(): string;
  };

  const skyUniforms: Record<string, Uniform> = {
    uInlineToneOn: shared.inlineToneOn,
    uToneExposure,
    uToneChroma: shared.uToneChroma,
    uToneSunAlt: shared.uToneSunAlt,
    uEncodeSrgb: uSkyEncodeSrgb,
  };
  for (const [k, u] of fx.uniforms) {
    skyUniforms[k] = u;
  }

  const readDefines = (): Record<string, string> => {
    const d: Record<string, string> = {};
    for (const [k, v] of fx.defines) d[k] = v;
    return d;
  };
  const definesSignature = (): string => {
    const entries: string[] = [];
    for (const [k, v] of fx.defines) entries.push(`${k}=${v}`);
    entries.sort();
    return entries.join('|');
  };

  let lastFragSrc = fx.getFragmentShader();
  let lastDefinesSig = definesSignature();

  const skyMat = new ShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: FULLSCREEN_SKY_VERT,
    fragmentShader: buildSkyFragmentShader(lastFragSrc),
    defines: readDefines(),
    uniforms: skyUniforms,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });

  const toneMat = new ShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: FULLSCREEN_TONE_VERT,
    fragmentShader: TONE_PASS_FRAG,
    uniforms: {
      tHdr: new Uniform(hdrRT.texture),
      tMeterGain: shared.meterGainTex,
      uMeterOn: shared.meterGainOn,
      uToneExposure,
      uToneChroma: shared.uToneChroma,
      uToneSunAlt: shared.uToneSunAlt,
      uEncodeSrgb: uToneEncodeSrgb,
    },
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });

  const geo = new PlaneGeometry(2, 2);
  const skyMesh = new Mesh(geo, skyMat);
  skyMesh.frustumCulled = false;
  const skyScene = new Scene();
  skyScene.add(skyMesh);

  const toneMesh = new Mesh(geo, toneMat);
  toneMesh.frustumCulled = false;
  const toneScene = new Scene();
  toneScene.add(toneMesh);

  const orthoCam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const syncAerialShader = () => {
    const curFrag = fx.getFragmentShader();
    const curDefSig = definesSignature();
    if (curFrag === lastFragSrc && curDefSig === lastDefinesSig) return;
    lastFragSrc = curFrag;
    lastDefinesSig = curDefSig;
    skyMat.fragmentShader = buildSkyFragmentShader(curFrag);
    skyMat.defines = readDefines();
    skyMat.needsUpdate = true;
  };

  return {
    render(dt: number, needSplitTone: boolean, toScreen: boolean) {
      syncAerialShader();
      aerial.update(renderer, hdrRT, dt);
      uToneExposure.value = renderer.toneMappingExposure || 1.0;

      const prevTarget = renderer.getRenderTarget();
      const prevAutoClear = renderer.autoClear;
      renderer.autoClear = false;
      try {
        if (needSplitTone) {
          shared.inlineToneOn.value = 0;
          uSkyEncodeSrgb.value = 0;
          renderer.setRenderTarget(hdrRT);
          renderer.render(skyScene, orthoCam);

          uToneEncodeSrgb.value = toScreen ? 1 : 0;
          renderer.setRenderTarget(toScreen ? null : ldrRT);
          renderer.render(toneScene, orthoCam);
        } else {
          shared.inlineToneOn.value = 1;
          uSkyEncodeSrgb.value = toScreen ? 1 : 0;
          renderer.setRenderTarget(toScreen ? null : hdrRT);
          renderer.render(skyScene, orthoCam);
        }
      } finally {
        renderer.setRenderTarget(prevTarget);
        renderer.autoClear = prevAutoClear;
      }
    },
    getOutputTexture(needSplitTone: boolean): Texture {
      return needSplitTone ? ldrRT.texture : hdrRT.texture;
    },
    getHdrTexture(): Texture {
      return hdrRT.texture;
    },
    setSize(w: number, h: number) {
      const nw = Math.max(1, Math.round(w));
      const nh = Math.max(1, Math.round(h));
      if (hdrRT.width !== nw || hdrRT.height !== nh) hdrRT.setSize(nw, nh);
      if (ldrRT.width !== nw || ldrRT.height !== nh) ldrRT.setSize(nw, nh);
    },
    syncAerialShader,
    getCompileTargets() {
      return [
        { label: 'vol:webSkyPass', scene: skyScene, camera: orthoCam, material: skyMat },
        { label: 'vol:webTonePass', scene: toneScene, camera: orthoCam, material: toneMat },
      ];
    },
    dispose() {
      geo.dispose();
      skyMat.dispose();
      toneMat.dispose();
      hdrRT.dispose();
      ldrRT.dispose();
    },
  };
}
