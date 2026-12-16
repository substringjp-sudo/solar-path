/**
 * terrainAerialLut.ts — 지면 공기원근용 구운 3D 표(거리 × 해와의 각 × 시선 고도 → 투과율 · 산란 비율).
 * 하늘·구름과 같은 Bruneton LUT 에서 구우므로 지면 · 하늘 · 구름이 같은 대기 표를 읽습니다(brunetonAerialGlsl.ts 참고).
 * 해 고도(sin)와 눈 해발고도가 바뀔 때만 다시 굽습니다(수십 µs 급 — 48·2 × 24 × 16 화소).
 */
import {
  ClampToEdgeWrapping, GLSL3, HalfFloatType, LinearFilter, Mesh, NoBlending, NoColorSpace, OrthographicCamera, RGBAFormat,
  BufferGeometry, BufferAttribute, RawShaderMaterial, Scene, Sphere, Uniform, Vector3, WebGL3DRenderTarget,
} from 'three';
import type { Texture, WebGLRenderer } from 'three';
import { TA_NMU, TA_NNU, TA_WIDTH, terrainAerialBakeFrag } from './brunetonAerialGlsl';

export interface BrunetonLutSet {
  transmittance: Texture; irradiance: Texture; scattering: Texture; singleMie: Texture;
  earthRadiusM: number; atmosTopM: number;
}

export class TerrainAerialLut {
  readonly target: WebGL3DRenderTarget;
  private readonly mat: RawShaderMaterial;
  private readonly scene = new Scene();
  private readonly cam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private key = '';
  private lutId = '';
  baked = false;

  constructor(private readonly renderer: WebGLRenderer) {
    this.target = new WebGL3DRenderTarget(TA_WIDTH, TA_NNU, TA_NMU, {
      format: RGBAFormat, type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter,
      wrapS: ClampToEdgeWrapping, wrapT: ClampToEdgeWrapping, depthBuffer: false, stencilBuffer: false, generateMipmaps: false,
    });
    this.target.texture.wrapR = ClampToEdgeWrapping;
    this.target.texture.colorSpace = NoColorSpace;
    this.mat = new RawShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: 'precision highp float;\nin vec2 position;\nvoid main(){ gl_Position = vec4(position, 0.0, 1.0); }\n',
      fragmentShader: terrainAerialBakeFrag(),
      uniforms: {
        uLutEarthRadiusM: new Uniform(6360000), uLutAtmosTopM: new Uniform(6420000), uLutEyeAltM: new Uniform(2), uBakeMuS: new Uniform(0.5), uBakeLayer: new Uniform(0),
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
  update(luts: BrunetonLutSet, sunAltDeg: number, eyeAltM: number): boolean {
    const muS = Math.sin(sunAltDeg * Math.PI / 180);
    const id = `${luts.scattering.uuid}|${luts.transmittance.uuid}`;
    const key = `${muS.toFixed(3)}|${Math.round(eyeAltM)}`;
    if (this.baked && key === this.key && id === this.lutId) return false;
    const u = this.mat.uniforms;
    u.uLutEarthRadiusM.value = luts.earthRadiusM; u.uLutAtmosTopM.value = luts.atmosTopM; u.uLutEyeAltM.value = eyeAltM; u.uBakeMuS.value = muS;
    u.tLutTransmittance.value = luts.transmittance; u.tLutIrradiance.value = luts.irradiance;
    u.tLutScattering.value = luts.scattering; u.tLutMie.value = luts.singleMie;
    const r = this.renderer;
    const prevRT = r.getRenderTarget();
    const prevActive = r.getActiveCubeFace(); const prevMip = r.getActiveMipmapLevel();
    for (let z = 0; z < TA_NMU; z++) {
      u.uBakeLayer.value = z;
      r.setRenderTarget(this.target, z);
      r.render(this.scene, this.cam);
    }
    r.setRenderTarget(prevRT, prevActive, prevMip);
    this.key = key; this.lutId = id; this.baked = true;
    return true;
  }

  dispose(): void { this.target.dispose(); this.mat.dispose(); }
}

const perRenderer = new WeakMap<WebGLRenderer, TerrainAerialLut>();
/** 렌더러마다 하나(지형 · 바다 · 건물이 같은 표를 나눠 씁니다). */
export function getTerrainAerialLut(renderer: WebGLRenderer): TerrainAerialLut {
  let t = perRenderer.get(renderer);
  if (!t) { t = new TerrainAerialLut(renderer); perRenderer.set(renderer, t); }
  return t;
}
