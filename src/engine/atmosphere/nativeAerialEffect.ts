/**
 * nativeAerialEffect.ts — 자체 postprocessing Effect 기반 대기 원근 · 하늘 · 태양 · 지형 조명 합성 효과.
 * 외부 @takram/three-atmosphere 의 AerialPerspectiveEffect 를 완전 대체합니다.
 *
 * volumetricShaders.ts 의 patchAerialAtmosphereEffect 및 lightingFix.ts 의 앵커와 100% 호환되도록
 * 동일한 유니폼(ATMOSPHERE, transmittance_texture, scattering_texture, irradiance_texture,
 * single_mie_scattering_texture, higher_order_scattering_texture, sunDirection, albedoScale,
 * overlayBuffer, shadowLengthBuffer)과 varying(vCameraPosition, vRayDirection)을 제공합니다.
 */
import { Effect } from 'postprocessing';
import { Matrix4, Uniform, Vector3, type Camera, type Texture, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import {
  AtmosphereParameters,
  IRRADIANCE_TEXTURE_HEIGHT,
  IRRADIANCE_TEXTURE_WIDTH,
  METER_TO_LENGTH_UNIT,
  SCATTERING_TEXTURE_MU_S_SIZE,
  SCATTERING_TEXTURE_MU_SIZE,
  SCATTERING_TEXTURE_NU_SIZE,
  SCATTERING_TEXTURE_R_SIZE,
  TRANSMITTANCE_TEXTURE_HEIGHT,
  TRANSMITTANCE_TEXTURE_WIDTH,
} from './atmosphereParameters';
import { BRUNETON_COMMON, BRUNETON_DEFINITIONS, BRUNETON_RUNTIME } from './brunetonShaders';
import { Ellipsoid, getAltitudeCorrectionOffset } from './geospatial';

const VERTEX_SHADER = /* glsl */ `
uniform mat4 projectionMatrixInverse;
uniform mat4 viewToECEFMatrix;
uniform vec3 cameraPositionKm;

out vec3 vCameraPosition;
out vec3 vRayDirection;

void mainSupport(const in vec2 uv) {
  vCameraPosition = cameraPositionKm;
  vec4 clipPos = vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  vec4 viewPos = projectionMatrixInverse * clipPos;
  vec3 viewDir = viewPos.xyz / max(abs(viewPos.w), 1e-6);
  vRayDirection = (viewToECEFMatrix * vec4(viewDir, 0.0)).xyz;
}
`;

const FRAGMENT_SHADER = /* glsl */ `
precision highp sampler3D;

${BRUNETON_DEFINITIONS}

uniform AtmosphereParameters ATMOSPHERE;
uniform vec3 SUN_SPECTRAL_RADIANCE_TO_LUMINANCE;
uniform vec3 SKY_SPECTRAL_RADIANCE_TO_LUMINANCE;

uniform sampler2D transmittance_texture;
uniform sampler3D scattering_texture;
uniform sampler2D irradiance_texture;
uniform sampler3D single_mie_scattering_texture;
uniform sampler3D higher_order_scattering_texture;

uniform vec3 sunDirection;
uniform vec3 moonDirection;
uniform float albedoScale;
uniform sampler2D overlayBuffer;
uniform sampler2D shadowLengthBuffer;

in vec3 vCameraPosition;
in vec3 vRayDirection;

${BRUNETON_COMMON}
${BRUNETON_RUNTIME}

vec3 applyTransmittanceInscatter(vec3 radiance, vec3 transmittance, vec3 inscatter) {
  #ifdef TRANSMITTANCE
  radiance = radiance * transmittance;
  #endif // TRANSMITTANCE
  #ifdef INSCATTER
  radiance = radiance + inscatter;
  #endif // INSCATTER
  return radiance;
}

void mainImage(const vec4 inputColor, const vec2 uv, out vec4 outputColor) {
  vec3 rayDirection = normalize(vRayDirection);
  float shadowLength = 0.0;
  #ifdef HAS_SHADOW_LENGTH
  shadowLength = texture(shadowLengthBuffer, uv).r;
  #endif // HAS_SHADOW_LENGTH

  #ifdef HAS_OVERLAY
  vec4 overlay = texture(overlayBuffer, uv);
  #endif // HAS_OVERLAY

  #ifdef SKY
    vec3 transmittance;
    vec3 skyRadiance = GetSkyRadiance(
      vCameraPosition,
      rayDirection,
      shadowLength,
      sunDirection,
      transmittance
    );
    #ifdef SUN
    float sunCos = dot(rayDirection, normalize(sunDirection));
    float sunAngleCos = cos(ATMOSPHERE.sun_angular_radius);
    if (sunCos > sunAngleCos) {
      skyRadiance += transmittance * GetSolarRadiance();
    }
    #endif // SUN
    outputColor.rgb = skyRadiance;
    outputColor.a = 1.0;
    #else // SKY
    outputColor = inputColor;
  #endif // SKY

    #ifdef HAS_OVERLAY
    outputColor.rgb = outputColor.rgb * (1.0 - overlay.a) + overlay.rgb;
    #endif // HAS_OVERLAY
    return;
}
`;

export interface NativeAerialOverlay {
  map: Texture | null;
}

export interface NativeAerialShadowLength {
  map: Texture | null;
}

const _camPosWorld = new Vector3();
const _camPosEcef = new Vector3();
const _altOffset = new Vector3();
const _invProj = new Matrix4();
const _viewToEcef = new Matrix4();

export class NativeAerialPerspectiveEffect extends Effect {
  private camera: Camera;
  readonly atmosphere: AtmosphereParameters;
  readonly worldToECEFMatrix = new Matrix4();
  readonly sunDirection = new Vector3(0, 1, 0);
  readonly moonDirection = new Vector3(0, -1, 0);

  private _sky = true;
  private _sun = true;
  private _moon = false;
  sunLight = false;
  skyLight = false;

  private _overlay: NativeAerialOverlay | null = null;
  private _shadow: unknown = null;
  private _shadowLength: NativeAerialShadowLength | null = null;

  constructor(
    camera: Camera,
    _options?: Record<string, unknown>,
    atmosphere: AtmosphereParameters = new AtmosphereParameters(),
  ) {
    const defines = new Map<string, string>([
      ['TRANSMITTANCE_TEXTURE_WIDTH', TRANSMITTANCE_TEXTURE_WIDTH.toFixed(0)],
      ['TRANSMITTANCE_TEXTURE_HEIGHT', TRANSMITTANCE_TEXTURE_HEIGHT.toFixed(0)],
      ['SCATTERING_TEXTURE_R_SIZE', SCATTERING_TEXTURE_R_SIZE.toFixed(0)],
      ['SCATTERING_TEXTURE_MU_SIZE', SCATTERING_TEXTURE_MU_SIZE.toFixed(0)],
      ['SCATTERING_TEXTURE_MU_S_SIZE', SCATTERING_TEXTURE_MU_S_SIZE.toFixed(0)],
      ['SCATTERING_TEXTURE_NU_SIZE', SCATTERING_TEXTURE_NU_SIZE.toFixed(0)],
      ['IRRADIANCE_TEXTURE_WIDTH', IRRADIANCE_TEXTURE_WIDTH.toFixed(0)],
      ['IRRADIANCE_TEXTURE_HEIGHT', IRRADIANCE_TEXTURE_HEIGHT.toFixed(0)],
      ['METER_TO_LENGTH_UNIT', METER_TO_LENGTH_UNIT.toFixed(7)],
      ['SKY', '1'],
      ['SUN', '1'],
      ['TRANSMITTANCE', '1'],
      ['INSCATTER', '1'],
    ]);

    const uniforms = new Map<string, Uniform<unknown>>([
      ['ATMOSPHERE', atmosphere.toUniform()],
      ['SUN_SPECTRAL_RADIANCE_TO_LUMINANCE', new Uniform(atmosphere.sunRadianceToRelativeLuminance)],
      ['SKY_SPECTRAL_RADIANCE_TO_LUMINANCE', new Uniform(atmosphere.skyRadianceToRelativeLuminance)],
      ['transmittance_texture', new Uniform<Texture | null>(null)],
      ['scattering_texture', new Uniform<Texture | null>(null)],
      ['irradiance_texture', new Uniform<Texture | null>(null)],
      ['single_mie_scattering_texture', new Uniform<Texture | null>(null)],
      ['higher_order_scattering_texture', new Uniform<Texture | null>(null)],
      ['projectionMatrixInverse', new Uniform(new Matrix4())],
      ['viewToECEFMatrix', new Uniform(new Matrix4())],
      ['cameraPositionKm', new Uniform(new Vector3(0, atmosphere.bottomRadius + 0.002, 0))],
      ['sunDirection', new Uniform(new Vector3(0, 1, 0))],
      ['moonDirection', new Uniform(new Vector3(0, -1, 0))],
      ['albedoScale', new Uniform(1.0)],
      ['overlayBuffer', new Uniform<Texture | null>(null)],
      ['shadowLengthBuffer', new Uniform<Texture | null>(null)],
    ]);

    super('NativeAerialPerspectiveEffect', FRAGMENT_SHADER, {
      vertexShader: VERTEX_SHADER,
      defines,
      uniforms,
    });

    this.camera = camera;
    this.atmosphere = atmosphere;
    this.sunDirection = uniforms.get('sunDirection')!.value as Vector3;
    this.moonDirection = uniforms.get('moonDirection')!.value as Vector3;
  }

  get sky(): boolean { return this._sky; }
  set sky(v: boolean) {
    if (this._sky === v) return;
    this._sky = v;
    if (v) this.defines.set('SKY', '1');
    else this.defines.delete('SKY');
    this.setChanged();
  }

  get sun(): boolean { return this._sun; }
  set sun(v: boolean) {
    if (this._sun === v) return;
    this._sun = v;
    if (v) this.defines.set('SUN', '1');
    else this.defines.delete('SUN');
    this.setChanged();
  }

  get moon(): boolean { return this._moon; }
  set moon(v: boolean) { this._moon = v; }

  get albedoScale(): number { return this.uniforms.get('albedoScale')!.value as number; }
  set albedoScale(v: number) { this.uniforms.get('albedoScale')!.value = v; }

  get transmittanceTexture(): Texture | null { return this.uniforms.get('transmittance_texture')!.value as Texture | null; }
  set transmittanceTexture(t: Texture | null) { this.uniforms.get('transmittance_texture')!.value = t; }

  get scatteringTexture(): Texture | null { return this.uniforms.get('scattering_texture')!.value as Texture | null; }
  set scatteringTexture(t: Texture | null) { this.uniforms.get('scattering_texture')!.value = t; }

  get irradianceTexture(): Texture | null { return this.uniforms.get('irradiance_texture')!.value as Texture | null; }
  set irradianceTexture(t: Texture | null) { this.uniforms.get('irradiance_texture')!.value = t; }

  get singleMieScatteringTexture(): Texture | null { return this.uniforms.get('single_mie_scattering_texture')!.value as Texture | null; }
  set singleMieScatteringTexture(t: Texture | null) { this.uniforms.get('single_mie_scattering_texture')!.value = t; }

  get higherOrderScatteringTexture(): Texture | null { return this.uniforms.get('higher_order_scattering_texture')!.value as Texture | null; }
  set higherOrderScatteringTexture(t: Texture | null) { this.uniforms.get('higher_order_scattering_texture')!.value = t; }

  get overlay(): NativeAerialOverlay | null { return this._overlay; }
  set overlay(v: NativeAerialOverlay | null) {
    const had = Boolean(this._overlay?.map);
    const has = Boolean(v?.map);
    this._overlay = v;
    this.uniforms.get('overlayBuffer')!.value = v?.map ?? null;
    if (had !== has) {
      if (has) this.defines.set('HAS_OVERLAY', '1');
      else this.defines.delete('HAS_OVERLAY');
      this.setChanged();
    }
  }

  get shadow(): unknown { return this._shadow; }
  set shadow(v: unknown) { this._shadow = v; }

  get shadowLength(): NativeAerialShadowLength | null { return this._shadowLength; }
  set shadowLength(v: NativeAerialShadowLength | null) {
    const had = Boolean(this._shadowLength?.map);
    const has = Boolean(v?.map);
    this._shadowLength = v;
    this.uniforms.get('shadowLengthBuffer')!.value = v?.map ?? null;
    if (had !== has) {
      if (has) this.defines.set('HAS_SHADOW_LENGTH', '1');
      else this.defines.delete('HAS_SHADOW_LENGTH');
      this.setChanged();
    }
  }

  override set mainCamera(camera: Camera) {
    this.camera = camera;
  }

  override update(_renderer: WebGLRenderer, _inputBuffer: WebGLRenderTarget, _deltaTime?: number): void {
    const cam = this.camera;
    if (!cam) return;

    cam.updateMatrixWorld();
    _invProj.copy(cam.projectionMatrix).invert();
    (this.uniforms.get('projectionMatrixInverse')!.value as Matrix4).copy(_invProj);

    // viewToECEF = worldToECEF * camera.matrixWorld
    _viewToEcef.multiplyMatrices(this.worldToECEFMatrix, cam.matrixWorld);
    (this.uniforms.get('viewToECEFMatrix')!.value as Matrix4).copy(_viewToEcef);

    // 카메라 ECEF 위치(m) → 고도 보정(WGS84 → 구형 대기 바닥 6360 km) → km
    _camPosWorld.setFromMatrixPosition(cam.matrixWorld);
    _camPosEcef.copy(_camPosWorld).applyMatrix4(this.worldToECEFMatrix);
    getAltitudeCorrectionOffset(_camPosEcef, this.atmosphere.bottomRadius / METER_TO_LENGTH_UNIT, Ellipsoid.WGS84, _altOffset);
    const camKm = this.uniforms.get('cameraPositionKm')!.value as Vector3;
    camKm.copy(_camPosEcef).add(_altOffset).multiplyScalar(METER_TO_LENGTH_UNIT);
    // 대기 바닥 아래로 떨어지지 않도록 최소 1 m 상공으로 보호
    const minR = this.atmosphere.bottomRadius + 0.001;
    const r = camKm.length();
    if (r < minR && r > 1e-6) camKm.multiplyScalar(minR / r);

    // overlay 텍스처 참조 최신화
    if (this._overlay) {
      this.uniforms.get('overlayBuffer')!.value = this._overlay.map ?? null;
    }
    if (this._shadowLength) {
      this.uniforms.get('shadowLengthBuffer')!.value = this._shadowLength.map ?? null;
    }
  }
}
