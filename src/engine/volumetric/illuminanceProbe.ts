/**
 * illuminanceProbe.ts — 그리는 대기 표(15파장 분광 LUT)에서 해 고도별 **수평면 조도**를 한 번 재어 둡니다(2026-12-09).
 *
 * 볼륨 하늘이 땅·구름에 쓰는 것과 같은 Bruneton 함수(GetSunAndSkyIrradiance → 휘도 환산)를 같은 텍스처·같은 균일변수로
 * 돌립니다. 해 고도 α 마다 지표(해발 0) 수평면이 받는
 *   직달 E_sun = 태양 복사조도 × 투과율(해까지) × sin α      (해 원반이 지평선에 걸치면 가려진 몫까지 — GetTransmittanceToSun)
 *   확산 E_sky = 하늘 복사조도 표(다중 산란 포함)
 * 를 상대 휘도 단위(takram SUN/SKY_SPECTRAL_RADIANCE_TO_LUMINANCE, Rec.709 Y)로 냅니다.
 *
 * 결과는 1 줄 × N 칸 RGBA8 표적에 log2 를 24 비트로 묶어 그리고 한 번 읽습니다(float 읽기가 안 되는 기기도 됨).
 * 노출 근사식(volumetricScene.autoExposure)이 이 표로 장면 휘도를 정합니다.
 */
import {
  IRRADIANCE_TEXTURE_HEIGHT, IRRADIANCE_TEXTURE_WIDTH, METER_TO_LENGTH_UNIT,
  SCATTERING_TEXTURE_MU_S_SIZE, SCATTERING_TEXTURE_MU_SIZE, SCATTERING_TEXTURE_NU_SIZE, SCATTERING_TEXTURE_R_SIZE,
  TRANSMITTANCE_TEXTURE_HEIGHT, TRANSMITTANCE_TEXTURE_WIDTH,
} from '@takram/three-atmosphere';
import { common, definitions, runtime } from '@takram/three-atmosphere/shaders/bruneton';
import {
  Mesh, NearestFilter, OrthographicCamera, PlaneGeometry, RGBAFormat, Scene, ShaderMaterial, UnsignedByteType,
  WebGLRenderTarget, type Uniform, type WebGLRenderer,
} from 'three';

/** 잴 해 고도 범위(°)와 간격. −18° 는 천문 박명 끝. */
export const ILLUM_ALT_MIN = -18;
export const ILLUM_ALT_MAX = 90;
export const ILLUM_ALT_STEP = 0.5;
export const ILLUM_N = Math.round((ILLUM_ALT_MAX - ILLUM_ALT_MIN) / ILLUM_ALT_STEP) + 1;
/** log2 부호화 범위(상대 휘도 단위). 한낮 수평 조도는 이 단위로 수 단위, 천문 박명 끝은 1e-6 아래. */
const LOG2_MIN = -40;
const LOG2_MAX = 8;

export interface IlluminanceTable {
  altMin: number;
  step: number;
  /** 수평면 직달 조도(상대 휘도 단위) */
  sun: Float32Array;
  /** 수평면 하늘 확산 조도(상대 휘도 단위) */
  sky: Float32Array;
}

const FRAG = (src: { definitions: string; common: string; runtime: string }) => [
  'precision highp float;',
  'precision highp sampler3D;',
  src.definitions,
  'uniform AtmosphereParameters ATMOSPHERE;',
  'uniform vec3 SUN_SPECTRAL_RADIANCE_TO_LUMINANCE;',
  'uniform vec3 SKY_SPECTRAL_RADIANCE_TO_LUMINANCE;',
  'uniform sampler2D transmittance_texture;',
  'uniform sampler3D scattering_texture;',
  'uniform sampler2D irradiance_texture;',
  'uniform sampler3D single_mie_scattering_texture;',
  'uniform sampler3D higher_order_scattering_texture;',
  src.common,
  src.runtime,
  'uniform float altMin;',
  'uniform float altStep;',
  'void main(){',
  '  float i = floor(gl_FragCoord.x);',
  '  float row = floor(gl_FragCoord.y);',
  '  float a = radians(altMin + i * altStep);',
  '  vec3 p = vec3(0.0, ATMOSPHERE.bottom_radius, 0.0);',
  '  vec3 s = vec3(cos(a), sin(a), 0.0);',
  '  vec3 skyE;',
  '  vec3 sunE = GetSunAndSkyIrradiance(p, vec3(0.0, 1.0, 0.0), s, skyE);',
  '  vec3 Yw = vec3(0.2126, 0.7152, 0.0722);',
  '  float Y = row < 0.5 ? dot(sunE, Yw) : dot(skyE, Yw);',
  `  float t = clamp((log2(max(Y, 1e-30)) - (${LOG2_MIN.toFixed(1)})) / ${(LOG2_MAX - LOG2_MIN).toFixed(1)}, 0.0, 1.0);`,
  '  if (Y <= 0.0) t = 0.0;',
  '  float v = floor(t * 16777215.0 + 0.5);',
  '  float r = floor(v / 65536.0);',
  '  float g = floor((v - r * 65536.0) / 256.0);',
  '  float b = v - r * 65536.0 - g * 256.0;',
  '  gl_FragColor = vec4(r, g, b, 255.0) / 255.0;',
  '}',
].join('\n');

/** 부호 → 상대 휘도. 0 은 "빛 없음"(해가 완전히 진 뒤의 직달). */
function decode(r: number, g: number, b: number): number {
  const v = r * 65536 + g * 256 + b;
  if (v === 0) return 0;
  return Math.pow(2, LOG2_MIN + (v / 16777215) * (LOG2_MAX - LOG2_MIN));
}

/**
 * 대기 효과의 균일변수(ATMOSPHERE · 환산 상수 · 표 텍스처)를 그대로 묶어 표를 잽니다.
 * 셰이더가 안 되거나 읽기가 실패하면 null(부른 쪽이 이전 표를 유지).
 */
export function measureIlluminance(renderer: WebGLRenderer, atmosUniforms: Map<string, Uniform>): IlluminanceTable | null {
  const pick = (k: string) => {
    const u = atmosUniforms.get(k);
    if (!u) throw new Error('illuminanceProbe: uniform missing ' + k);
    return u;
  };
  const target = new WebGLRenderTarget(ILLUM_N, 2, {
    format: RGBAFormat, type: UnsignedByteType, minFilter: NearestFilter, magFilter: NearestFilter, depthBuffer: false,
  });
  const mat = new ShaderMaterial({
    vertexShader: 'void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: FRAG({ definitions, common, runtime }),
    defines: {
      TRANSMITTANCE_TEXTURE_WIDTH: TRANSMITTANCE_TEXTURE_WIDTH.toFixed(0),
      TRANSMITTANCE_TEXTURE_HEIGHT: TRANSMITTANCE_TEXTURE_HEIGHT.toFixed(0),
      SCATTERING_TEXTURE_R_SIZE: SCATTERING_TEXTURE_R_SIZE.toFixed(0),
      SCATTERING_TEXTURE_MU_SIZE: SCATTERING_TEXTURE_MU_SIZE.toFixed(0),
      SCATTERING_TEXTURE_MU_S_SIZE: SCATTERING_TEXTURE_MU_S_SIZE.toFixed(0),
      SCATTERING_TEXTURE_NU_SIZE: SCATTERING_TEXTURE_NU_SIZE.toFixed(0),
      IRRADIANCE_TEXTURE_WIDTH: IRRADIANCE_TEXTURE_WIDTH.toFixed(0),
      IRRADIANCE_TEXTURE_HEIGHT: IRRADIANCE_TEXTURE_HEIGHT.toFixed(0),
      METER_TO_LENGTH_UNIT: METER_TO_LENGTH_UNIT.toFixed(7),
    },
    uniforms: {
      ATMOSPHERE: pick('ATMOSPHERE'),
      SUN_SPECTRAL_RADIANCE_TO_LUMINANCE: pick('SUN_SPECTRAL_RADIANCE_TO_LUMINANCE'),
      SKY_SPECTRAL_RADIANCE_TO_LUMINANCE: pick('SKY_SPECTRAL_RADIANCE_TO_LUMINANCE'),
      transmittance_texture: pick('transmittance_texture'),
      scattering_texture: pick('scattering_texture'),
      irradiance_texture: pick('irradiance_texture'),
      single_mie_scattering_texture: pick('single_mie_scattering_texture'),
      higher_order_scattering_texture: pick('higher_order_scattering_texture'),
      altMin: { value: ILLUM_ALT_MIN },
      altStep: { value: ILLUM_ALT_STEP },
    },
    depthTest: false, depthWrite: false,
  });
  const scene = new Scene();
  const geo = new PlaneGeometry(2, 2);
  const quad = new Mesh(geo, mat);
  quad.frustumCulled = false;
  scene.add(quad);
  const cam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const prevTarget = renderer.getRenderTarget();
  const prevAutoClear = renderer.autoClear;
  const prevTone = renderer.toneMapping;
  try {
    renderer.toneMapping = 0;   // NoToneMapping — 부호를 그대로 씀
    renderer.autoClear = false;
    renderer.setRenderTarget(target);
    renderer.render(scene, cam);
    const px = new Uint8Array(ILLUM_N * 2 * 4);
    renderer.readRenderTargetPixels(target, 0, 0, ILLUM_N, 2, px);
    const sun = new Float32Array(ILLUM_N), sky = new Float32Array(ILLUM_N);
    let any = 0;
    for (let i = 0; i < ILLUM_N; i++) {
      const a = i * 4, b = (ILLUM_N + i) * 4;
      sun[i] = decode(px[a], px[a + 1], px[a + 2]);
      sky[i] = decode(px[b], px[b + 1], px[b + 2]);
      any += px[a + 3] + px[b + 3];
    }
    if (any === 0) return null;   // 아무것도 안 그려짐(셰이더 실패)
    return { altMin: ILLUM_ALT_MIN, step: ILLUM_ALT_STEP, sun, sky };
  } catch (e) {
    console.warn('[volumetric] 조도 표를 재지 못했습니다', e);
    return null;
  } finally {
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
    renderer.toneMapping = prevTone;
    target.dispose(); mat.dispose(); geo.dispose();
  }
}

/** 표에서 해 고도 α(°)의 값을 로그 보간(범위 밖은 끝값). */
export function sampleIllum(tab: Float32Array, altMin: number, step: number, altDeg: number): number {
  const x = (altDeg - altMin) / step;
  const n = tab.length;
  if (x <= 0) return tab[0];
  if (x >= n - 1) return tab[n - 1];
  const i = Math.floor(x), u = x - i;
  const a = tab[i], b = tab[i + 1];
  if (a <= 0 || b <= 0) return a * (1 - u) + b * u;
  return Math.exp(Math.log(a) * (1 - u) + Math.log(b) * u);
}
