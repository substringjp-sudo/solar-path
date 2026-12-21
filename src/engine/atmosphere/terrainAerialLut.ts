/**
 * terrainAerialLut.ts — 지면 공기원근용 구운 3D 표(거리 × 해와의 각 × 시선 고도 → 투과율 · 산란 비율).
 * 하늘·구름과 같은 Bruneton LUT 에서 구우므로 지면 · 하늘 · 구름이 같은 대기 표를 읽습니다(brunetonAerialGlsl.ts 참고).
 * 해 고도(sin)와 눈 해발고도가 바뀔 때만 다시 굽습니다(수십 µs 급 — 48·2 × 24 × 16 화소).
 */
import {
  ClampToEdgeWrapping, GLSL3, HalfFloatType, LinearFilter, Mesh, NoBlending, NoColorSpace, OrthographicCamera, RGBAFormat,
  BufferGeometry, BufferAttribute, FloatType, NearestFilter, RawShaderMaterial, Scene, Sphere, Uniform, Vector3, WebGLRenderTarget, WebGL3DRenderTarget,
} from 'three';
import type { Texture, WebGLRenderer } from 'three';
import { TA_NMU, TA_NNU, TA_WIDTH, terrainAerialBakeFrag } from './brunetonAerialGlsl';
import { brunetonLutGlsl } from './brunetonLutGlsl';
import { ATMOSPHERE_GLSL, makeTuningUniforms } from '../../utils/weather/atmosphere';
import { initWebglCapabilities, pickRenderTargetType } from '../../utils/perf/webglCapabilities';

export interface BrunetonLutSet {
  transmittance: Texture; irradiance: Texture; scattering: Texture; singleMie: Texture;
  earthRadiusM: number; atmosTopM: number;
  /** 하늘 복사휘도 → 상대 휘도 환산(AtmosphereParameters.skyRadianceToRelativeLuminance). 없으면 (1,1,1). */
  skyRadToLum?: Vector3;
}

/** 지면 하늘 모델(atm_*)의 날씨 입력 — 환산 배율 보정이 같은 날씨로 비교하도록. */
export interface AtmWeatherIn { beta: number; angstrom: number; elevScale: number; ozoneDU: number }
const DEFAULT_WEATHER: AtmWeatherIn = { beta: 0.08, angstrom: 1.3, elevScale: 1.0, ozoneDU: 330 };

const CAL_W = 24, CAL_H = 20;
function calibFrag(): string {
  const names = { earthRadiusM: 'uEarthRadiusM', atmosTopM: 'uAtmosTopM', transmittance: 'tTransmittance', irradiance: 'tIrradiance' };
  return `precision highp float;
precision highp sampler3D;
uniform float uEarthRadiusM; uniform float uAtmosTopM;
uniform sampler2D tTransmittance; uniform sampler2D tIrradiance;
uniform sampler3D tScat; uniform sampler3D tMie;
uniform float uMode; uniform float uSunAlt; uniform vec3 uSkyRadToLum;
uniform float uBeta; uniform float uAngstrom; uniform float uElevScale; uniform float uOzone;
layout(location = 0) out vec4 outColor;
${ATMOSPHERE_GLSL}
${brunetonLutGlsl(names)}
void main() {
  float e = radians(0.5) * pow(70.0 / 0.5, (floor(gl_FragCoord.y) + 0.5) / ${CAL_H}.0);
  float phi = radians(180.0) * (floor(gl_FragCoord.x) + 0.5) / ${CAL_W}.0;
  float sa = radians(uSunAlt);
  vec3 dir = vec3(cos(e) * sin(phi), sin(e), -cos(e) * cos(phi));
  vec3 sun = vec3(0.0, sin(sa), -cos(sa));
  float nu = clamp(dot(dir, sun), -1.0, 1.0);
  vec3 c;
  if (uMode < 0.5) {
    c = max(atm_skyRadiance(degrees(e), nu, uSunAlt, uBeta, uAngstrom, uElevScale, uOzone), vec3(0.0));
  } else {
    float rCam = uEarthRadiusM * 0.001 + 0.0016;
    float phR = (3.0 / (16.0 * 3.14159265)) * (1.0 + nu * nu);
    float phM = (3.0 / (8.0 * 3.14159265)) * (1.0 - 0.64) * (1.0 + nu * nu) / ((2.0 + 0.64) * pow(max(1.0 + 0.64 - 1.6 * nu, 1e-2), 1.5));
    c = (sampleScattering4D(tScat, rCam, sin(e), sin(sa), nu, false) * phR + sampleScattering4D(tMie, rCam, sin(e), sin(sa), nu, false) * phM) * uSkyRadToLum;
  }
  outColor = vec4(c, 1.0);
}`;
}

/** 해 45°·맑은 날 `skyGain`(하네스 2026-12-16 12.78). 표시 경로 D1+D3: 지면 노출 = 하늘 노출 비 × 이 값 ÷ 현재 skyGain — 45° 에서 옛 값과 같게 정규화. */
export const SKY_GAIN_REF_45 = 12.78;

export class TerrainAerialLut {
  readonly target: WebGL3DRenderTarget;
  private readonly mat: RawShaderMaterial;
  private readonly scene = new Scene();
  private readonly cam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private key = '';
  private lutId = '';
  baked = false;
  /** 해 고도별 환산 배율: 지면 모델(atm) 하늘 ÷ LUT 하늘의 휘도 기하평균(LUT 하늘 × skyGain ≈ atm 단위). wantSkyGain 일 때만 보정(0 = 미보정). */
  skyGain = 0;
  /** 진단용: 고도각 행별 환산 배율(atm ÷ LUT, 방위 로그 평균). */
  gainByElev: { elevDeg: number; gain: number }[] = [];
  /** 진단용: [고도 행][방위 열] 환산 배율(열 0 = 해 쪽, 마지막 = 해 반대). */
  gainGrid: number[][] = [];
  /** 보정에 쓴 atm 하늘 평균 rgb(지면 표면 조도 어림에 씀). */
  atmSkyMean: [number, number, number] = [0, 0, 0];
  private calib: { mat: RawShaderMaterial; scene: Scene; rt: WebGLRenderTarget } | null = null;

  constructor(private readonly renderer: WebGLRenderer) {
    const rtType = pickRenderTargetType(renderer.getContext?.() as WebGL2RenderingContext, 'half', { needLinear: true });
    this.target = new WebGL3DRenderTarget(TA_WIDTH, TA_NNU, TA_NMU, {
      format: RGBAFormat, type: rtType, minFilter: LinearFilter, magFilter: LinearFilter,
      wrapS: ClampToEdgeWrapping, wrapT: ClampToEdgeWrapping, depthBuffer: false, stencilBuffer: false, generateMipmaps: false,
    });
    this.target.texture.wrapR = ClampToEdgeWrapping;
    this.target.texture.colorSpace = NoColorSpace;
    this.mat = new RawShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: 'precision highp float;\nin vec2 position;\nvoid main(){ gl_Position = vec4(position, 0.0, 1.0); }\n',
      fragmentShader: terrainAerialBakeFrag(),
      uniforms: {
        uLutEarthRadiusM: new Uniform(6360000), uLutAtmosTopM: new Uniform(6420000), uLutEyeAltM: new Uniform(2), uBakeMuS: new Uniform(0.5), uBakeLayer: new Uniform(0), uSkyRadToLum: new Uniform(new Vector3(1, 1, 1)),
        tLutTransmittance: new Uniform<Texture | null>(null), tLutIrradiance: new Uniform<Texture | null>(null),
        tLutScattering: new Uniform<Texture | null>(null), tLutMie: new Uniform<Texture | null>(null),
      },
      depthTest: false, depthWrite: false, blending: NoBlending,
    });
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 3, -1, -1, 3]), 2));
    geo.boundingSphere = new Sphere(new Vector3(), Infinity);   // 2차원 위치라 자동 계산은 NaN
    const mesh = new Mesh(geo, this.mat); mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  get texture(): Texture { return this.target.texture; }

  /** 해 고도(°)·눈 해발고도(m)·LUT 가 그대로면 다시 굽지 않습니다. 다시 구웠으면 true. */
  update(luts: BrunetonLutSet, sunAltDeg: number, eyeAltM: number, opts: { wantSkyGain?: boolean; weather?: AtmWeatherIn } = {}): boolean {
    const muS = Math.sin(sunAltDeg * Math.PI / 180);
    const id = `${luts.scattering.uuid}|${luts.transmittance.uuid}`;
    const w = opts.weather ?? DEFAULT_WEATHER;
    const key = `${muS.toFixed(3)}|${Math.round(eyeAltM)}|${opts.wantSkyGain ? `${w.beta.toFixed(3)},${w.angstrom.toFixed(2)},${w.elevScale.toFixed(2)},${Math.round(w.ozoneDU)}` : '-'}`;
    if (this.baked && key === this.key && id === this.lutId) return false;
    const u = this.mat.uniforms;
    u.uLutEarthRadiusM.value = luts.earthRadiusM; u.uLutAtmosTopM.value = luts.atmosTopM; u.uLutEyeAltM.value = eyeAltM; u.uBakeMuS.value = muS;
    u.tLutTransmittance.value = luts.transmittance; u.tLutIrradiance.value = luts.irradiance;
    u.tLutScattering.value = luts.scattering; u.tLutMie.value = luts.singleMie;
    if (luts.skyRadToLum) (u.uSkyRadToLum.value as Vector3).copy(luts.skyRadToLum);
    const r = this.renderer;
    const prevRT = r.getRenderTarget();
    const prevActive = r.getActiveCubeFace(); const prevMip = r.getActiveMipmapLevel();
    for (let z = 0; z < TA_NMU; z++) {
      u.uBakeLayer.value = z;
      r.setRenderTarget(this.target, z);
      r.render(this.scene, this.cam);
    }
    r.setRenderTarget(prevRT, prevActive, prevMip);
    if (opts.wantSkyGain) this.calibrate(luts, sunAltDeg, w); else this.skyGain = 0;
    this.key = key; this.lutId = id; this.baked = true;
    return true;
  }

  /** 지면 하늘(atm) ÷ LUT 하늘의 휘도 로그 평균 → skyGain. 24×20 격자 두 번 그려 읽음(해 고도·날씨가 바뀔 때만). */
  private calibrate(luts: BrunetonLutSet, sunAltDeg: number, w: AtmWeatherIn): void {
    if (!this.calib) {
      const mat = new RawShaderMaterial({
        glslVersion: GLSL3,
        vertexShader: 'precision highp float;\nin vec2 position;\nvoid main(){ gl_Position = vec4(position, 0.0, 1.0); }\n',
        fragmentShader: calibFrag(),
        uniforms: {
          ...makeTuningUniforms(),
          uEarthRadiusM: new Uniform(6360000), uAtmosTopM: new Uniform(6420000),
          tTransmittance: new Uniform<Texture | null>(null), tIrradiance: new Uniform<Texture | null>(null), tScat: new Uniform<Texture | null>(null), tMie: new Uniform<Texture | null>(null),
          uMode: new Uniform(0), uSunAlt: new Uniform(45), uSkyRadToLum: new Uniform(new Vector3(1, 1, 1)),
          uBeta: new Uniform(0.08), uAngstrom: new Uniform(1.3), uElevScale: new Uniform(1), uOzone: new Uniform(330),
        },
        depthTest: false, depthWrite: false, blending: NoBlending,
      });
      const geo = new BufferGeometry();
      geo.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 3, -1, -1, 3]), 2));
      geo.boundingSphere = new Sphere(new Vector3(), Infinity);
      const mesh = new Mesh(geo, mat); mesh.frustumCulled = false;
      const scene = new Scene(); scene.add(mesh);
      const gl = this.renderer.getContext?.() as WebGL2RenderingContext;
      if (!initWebglCapabilities(gl).canRenderFloat) {
        mat.dispose(); geo.dispose();
        return;
      }
      const rt = new WebGLRenderTarget(CAL_W, CAL_H, { type: FloatType, format: RGBAFormat, minFilter: NearestFilter, magFilter: NearestFilter, depthBuffer: false });
      this.calib = { mat, scene, rt };
    }
    const { mat, scene, rt } = this.calib;
    const u = mat.uniforms;
    u.uEarthRadiusM.value = luts.earthRadiusM; u.uAtmosTopM.value = luts.atmosTopM;
    u.tTransmittance.value = luts.transmittance; u.tIrradiance.value = luts.irradiance; u.tScat.value = luts.scattering; u.tMie.value = luts.singleMie;
    if (luts.skyRadToLum) (u.uSkyRadToLum.value as Vector3).copy(luts.skyRadToLum);
    u.uSunAlt.value = sunAltDeg; u.uBeta.value = w.beta; u.uAngstrom.value = w.angstrom; u.uElevScale.value = w.elevScale; u.uOzone.value = w.ozoneDU;
    const r = this.renderer;
    const prevRT = r.getRenderTarget();
    const px: Float32Array[] = [];
    for (const mode of [0, 1]) {
      u.uMode.value = mode;
      r.setRenderTarget(rt); r.render(scene, new OrthographicCamera(-1, 1, 1, -1, 0, 1));
      const b = new Float32Array(CAL_W * CAL_H * 4); r.readRenderTargetPixels(rt, 0, 0, CAL_W, CAL_H, b); px.push(b);
    }
    r.setRenderTarget(prevRT);
    const lum = (b: Float32Array, k: number) => 0.2126 * b[k] + 0.7152 * b[k + 1] + 0.0722 * b[k + 2];
    let n = 0, sl = 0; const m: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < CAL_W * CAL_H; i++) {
      const k = i * 4; const a = lum(px[0], k), l = lum(px[1], k);
      if (!(a > 1e-9 && l > 1e-12)) continue;
      n++; sl += Math.log(a / l); m[0] += px[0][k]; m[1] += px[0][k + 1]; m[2] += px[0][k + 2];
    }
    // 진단: 고도 행별(방위 평균) 로그 비 — 전하늘 평균 하나가 지평선 근처에 맞는지 봅니다.
    this.gainByElev = [];
    for (let y = 0; y < CAL_H; y++) {
      let c = 0, ls = 0;
      for (let x = 0; x < CAL_W; x++) { const k = (y * CAL_W + x) * 4; const a = lum(px[0], k), l = lum(px[1], k); if (a > 1e-9 && l > 1e-12) { c++; ls += Math.log(a / l); } }
      this.gainByElev.push({ elevDeg: 0.5 * Math.pow(70 / 0.5, (y + 0.5) / CAL_H), gain: c ? Math.exp(ls / c) : 0 });
    }
    this.gainGrid = [];
    for (let y = 0; y < CAL_H; y++) { const row: number[] = []; for (let x = 0; x < CAL_W; x++) { const k = (y * CAL_W + x) * 4; const a = lum(px[0], k), l = lum(px[1], k); row.push(a > 1e-9 && l > 1e-12 ? a / l : 0); } this.gainGrid.push(row); }
    this.skyGain = n ? Math.exp(sl / n) : 0;
    this.atmSkyMean = n ? [m[0] / n, m[1] / n, m[2] / n] : [0, 0, 0];
  }

  dispose(): void { this.target.dispose(); this.mat.dispose(); this.calib?.mat.dispose(); this.calib?.rt.dispose(); }
}

const perRenderer = new WeakMap<WebGLRenderer, TerrainAerialLut>();
/** 렌더러마다 하나(지형 · 바다 · 건물이 같은 표를 나눠 씁니다). */
export function getTerrainAerialLut(renderer: WebGLRenderer): TerrainAerialLut {
  let t = perRenderer.get(renderer);
  if (!t) { t = new TerrainAerialLut(renderer); perRenderer.set(renderer, t); }
  return t;
}
