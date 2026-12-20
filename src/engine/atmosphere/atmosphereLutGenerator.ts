/**
 * atmosphereLutGenerator.ts — 자체 WebGL2 Bruneton (2017) 대기 산란 LUT 사전계산 생성기.
 * 3파장 및 15파장 분광 사전계산 + 태양 분광 가중 유효 투과율(effectiveTransmittance)을 네이티브로 지원합니다.
 */
import {
  AddEquation,
  BufferAttribute,
  BufferGeometry,
  ClampToEdgeWrapping,
  Color,
  CustomBlending,
  FloatType,
  GLSL3,
  HalfFloatType,
  LinearFilter,
  Matrix3,
  Mesh,
  NoBlending,
  NoColorSpace,
  OneFactor,
  OrthographicCamera,
  RawShaderMaterial,
  RGBAFormat,
  Scene,
  Uniform,
  Vector2,
  WebGL3DRenderTarget,
  WebGLRenderTarget,
  type Texture,
  type WebGLRenderer,
} from 'three';
import {
  AtmosphereParameters,
  IRRADIANCE_TEXTURE_HEIGHT,
  IRRADIANCE_TEXTURE_WIDTH,
  SCATTERING_TEXTURE_MU_S_SIZE,
  SCATTERING_TEXTURE_MU_SIZE,
  SCATTERING_TEXTURE_NU_SIZE,
  SCATTERING_TEXTURE_R_SIZE,
  TRANSMITTANCE_TEXTURE_HEIGHT,
  TRANSMITTANCE_TEXTURE_WIDTH,
} from './atmosphereParameters';
import {
  ACCUMULATE_2D_FRAG,
  ACCUMULATE_3D_FRAG,
  COMPUTE_DIRECT_IRRADIANCE_FRAG,
  COMPUTE_INDIRECT_IRRADIANCE_FRAG,
  COMPUTE_MULTIPLE_SCATTERING_FRAG,
  COMPUTE_SCATTERING_DENSITY_FRAG,
  COMPUTE_SINGLE_SCATTERING_FRAG,
  COMPUTE_TRANSMITTANCE_FRAG,
  PRECOMPUTE_VERT,
} from './brunetonShaders';

export interface NativeAtmosphereLutTextures {
  transmittanceTexture: Texture;
  irradianceTexture: Texture;
  scatteringTexture: Texture;
  singleMieScatteringTexture: Texture;
  higherOrderScatteringTexture: Texture;
}

export interface SpectralBatchSpec {
  lambdas: [number, number, number];
  params: AtmosphereParameters;
  luminanceFromRadiance: Matrix3;
  transmittanceWeights: Matrix3;
}

export interface NativeAtmosphereLutOptions {
  type?: typeof FloatType | typeof HalfFloatType;
  parameters?: AtmosphereParameters;
  spectralBatches?: SpectralBatchSpec[];
  effectiveTransmittance?: boolean;
  scatteringOrders?: number;
}

const SCAT_W = SCATTERING_TEXTURE_NU_SIZE * SCATTERING_TEXTURE_MU_S_SIZE; // 256
const SCAT_H = SCATTERING_TEXTURE_MU_SIZE; // 128
const SCAT_D = SCATTERING_TEXTURE_R_SIZE; // 32

function make2DRT(w: number, h: number, type: typeof FloatType | typeof HalfFloatType): WebGLRenderTarget {
  const rt = new WebGLRenderTarget(w, h, {
    format: RGBAFormat,
    type,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    wrapS: ClampToEdgeWrapping,
    wrapT: ClampToEdgeWrapping,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
  });
  rt.texture.colorSpace = NoColorSpace;
  return rt;
}

function make3DRT(w: number, h: number, d: number, type: typeof FloatType | typeof HalfFloatType): WebGL3DRenderTarget {
  const rt = new WebGL3DRenderTarget(w, h, d, {
    format: RGBAFormat,
    type,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    wrapS: ClampToEdgeWrapping,
    wrapT: ClampToEdgeWrapping,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
  });
  rt.texture.wrapR = ClampToEdgeWrapping;
  rt.texture.colorSpace = NoColorSpace;
  return rt;
}

function makeQuadGeometry(): BufferGeometry {
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 3, -1, -1, 3]), 2));
  return geo;
}

export class NativeAtmosphereLutGenerator {
  readonly renderer: WebGLRenderer;
  readonly type: typeof FloatType | typeof HalfFloatType;
  readonly parameters: AtmosphereParameters;
  spectralBatches: SpectralBatchSpec[] | null;
  effectiveTransmittance: boolean;
  readonly scatteringOrders: number;

  readonly transmittanceRenderTarget: WebGLRenderTarget;
  readonly irradianceRenderTarget: WebGLRenderTarget;
  readonly scatteringRenderTarget: WebGL3DRenderTarget;
  readonly singleMieScatteringRenderTarget: WebGL3DRenderTarget;
  readonly higherOrderScatteringRenderTarget: WebGL3DRenderTarget;

  readonly textures: NativeAtmosphereLutTextures;

  private readonly quadGeo: BufferGeometry;
  private readonly mesh: Mesh;
  private readonly scene: Scene;
  private readonly camera: OrthographicCamera;
  private disposed = false;

  constructor(renderer: WebGLRenderer, options: NativeAtmosphereLutOptions = {}) {
    this.renderer = renderer;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const isWeb = typeof window !== 'undefined' && typeof document !== 'undefined';
    const hasFloatBlend = !isWeb || Boolean(gl.getExtension?.('EXT_float_blend'));
    const hasFloat =
      Boolean(gl.getExtension?.('EXT_color_buffer_float')) &&
      Boolean(gl.getExtension?.('OES_texture_float_linear')) &&
      hasFloatBlend;
    this.type = options.type ?? (hasFloat ? FloatType : HalfFloatType);
    this.parameters = options.parameters ?? new AtmosphereParameters();
    this.spectralBatches = options.spectralBatches ?? null;
    this.effectiveTransmittance = options.effectiveTransmittance ?? true;
    this.scatteringOrders = options.scatteringOrders ?? 4;

    this.transmittanceRenderTarget = make2DRT(TRANSMITTANCE_TEXTURE_WIDTH, TRANSMITTANCE_TEXTURE_HEIGHT, this.type);
    this.irradianceRenderTarget = make2DRT(IRRADIANCE_TEXTURE_WIDTH, IRRADIANCE_TEXTURE_HEIGHT, this.type);
    this.scatteringRenderTarget = make3DRT(SCAT_W, SCAT_H, SCAT_D, this.type);
    this.singleMieScatteringRenderTarget = make3DRT(SCAT_W, SCAT_H, SCAT_D, this.type);
    this.higherOrderScatteringRenderTarget = make3DRT(SCAT_W, SCAT_H, SCAT_D, this.type);

    this.textures = {
      transmittanceTexture: this.transmittanceRenderTarget.texture,
      irradianceTexture: this.irradianceRenderTarget.texture,
      scatteringTexture: this.scatteringRenderTarget.texture,
      singleMieScatteringTexture: this.singleMieScatteringRenderTarget.texture,
      higherOrderScatteringTexture: this.higherOrderScatteringRenderTarget.texture,
    };

    this.quadGeo = makeQuadGeometry();
    this.mesh = new Mesh(this.quadGeo);
    this.mesh.frustumCulled = false;
    this.scene = new Scene();
    this.scene.add(this.mesh);
    this.camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  private render2D(mat: RawShaderMaterial, target: WebGLRenderTarget): void {
    this.mesh.material = mat;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.scene, this.camera);
  }

  private render3D(mat: RawShaderMaterial, target: WebGL3DRenderTarget): void {
    this.mesh.material = mat;
    const layerUniform = mat.uniforms.layer as Uniform<number>;
    for (let z = 0; z < SCAT_D; z++) {
      layerUniform.value = z;
      this.renderer.setRenderTarget(target, z);
      this.renderer.render(this.scene, this.camera);
    }
  }

  private clear2D(target: WebGLRenderTarget): void {
    this.renderer.setRenderTarget(target);
    this.renderer.clear(true, false, false);
  }

  private clear3D(target: WebGL3DRenderTarget): void {
    for (let z = 0; z < SCAT_D; z++) {
      this.renderer.setRenderTarget(target, z);
      this.renderer.clear(true, false, false);
    }
  }

  private setAdditive(mat: RawShaderMaterial, additive: boolean): void {
    if (additive) {
      mat.blending = CustomBlending;
      mat.blendEquation = AddEquation;
      mat.blendSrc = OneFactor;
      mat.blendDst = OneFactor;
    } else {
      mat.blending = NoBlending;
    }
    mat.needsUpdate = true;
  }

  async update(): Promise<void> {
    if (this.disposed) return;

    const r = this.renderer;
    const prevTarget = r.getRenderTarget();
    const prevAutoClear = r.autoClear;
    const prevTone = r.toneMapping;
    const prevClearColor = r.getClearColor(new Color());
    const prevClearAlpha = r.getClearAlpha();

    const deltaIrradianceRT = make2DRT(IRRADIANCE_TEXTURE_WIDTH, IRRADIANCE_TEXTURE_HEIGHT, this.type);
    const deltaRayleighRT = make3DRT(SCAT_W, SCAT_H, SCAT_D, this.type);
    const deltaMieRT = make3DRT(SCAT_W, SCAT_H, SCAT_D, this.type);
    const deltaScatDensityRT = make3DRT(SCAT_W, SCAT_H, SCAT_D, this.type);
    // deltaMultipleScattering reuses deltaRayleighRT (same 3D dimensions) to save ~16 MB VRAM!

    const atmUniform = this.parameters.toUniform();
    const makeMat = (fragmentShader: string, uniforms: Record<string, Uniform>) =>
      new RawShaderMaterial({
        glslVersion: GLSL3,
        vertexShader: PRECOMPUTE_VERT,
        fragmentShader,
        uniforms,
        depthTest: false,
        depthWrite: false,
        blending: NoBlending,
      });

    const transmittanceMat = makeMat(COMPUTE_TRANSMITTANCE_FRAG, { ATMOSPHERE: atmUniform });
    const directIrrMat = makeMat(COMPUTE_DIRECT_IRRADIANCE_FRAG, {
      ATMOSPHERE: atmUniform,
      transmittance_texture: new Uniform<Texture>(this.transmittanceRenderTarget.texture),
    });
    const singleScatMat = makeMat(COMPUTE_SINGLE_SCATTERING_FRAG, {
      ATMOSPHERE: atmUniform,
      transmittance_texture: new Uniform<Texture>(this.transmittanceRenderTarget.texture),
      layer: new Uniform(0),
      outputMode: new Uniform(0),
    });
    const scatDensityMat = makeMat(COMPUTE_SCATTERING_DENSITY_FRAG, {
      ATMOSPHERE: atmUniform,
      transmittance_texture: new Uniform<Texture>(this.transmittanceRenderTarget.texture),
      single_rayleigh_scattering_texture: new Uniform<Texture>(deltaRayleighRT.texture),
      single_mie_scattering_texture: new Uniform<Texture>(deltaMieRT.texture),
      multiple_scattering_texture: new Uniform<Texture>(deltaRayleighRT.texture),
      irradiance_texture: new Uniform<Texture>(deltaIrradianceRT.texture),
      scattering_order: new Uniform(2),
      layer: new Uniform(0),
    });
    const indirectIrrMat = makeMat(COMPUTE_INDIRECT_IRRADIANCE_FRAG, {
      ATMOSPHERE: atmUniform,
      single_rayleigh_scattering_texture: new Uniform<Texture>(deltaRayleighRT.texture),
      single_mie_scattering_texture: new Uniform<Texture>(deltaMieRT.texture),
      multiple_scattering_texture: new Uniform<Texture>(deltaRayleighRT.texture),
      scattering_order: new Uniform(1),
    });
    const multiScatMat = makeMat(COMPUTE_MULTIPLE_SCATTERING_FRAG, {
      ATMOSPHERE: atmUniform,
      transmittance_texture: new Uniform<Texture>(this.transmittanceRenderTarget.texture),
      scattering_density_texture: new Uniform<Texture>(deltaScatDensityRT.texture),
      layer: new Uniform(0),
    });
    const accum3DMat = makeMat(ACCUMULATE_3D_FRAG, {
      ATMOSPHERE: atmUniform,
      srcTex: new Uniform<Texture | null>(null),
      luminance_from_radiance: new Uniform(new Matrix3()),
      layer: new Uniform(0),
      divideByRayleighPhase: new Uniform(0),
    });
    const accum2DMat = makeMat(ACCUMULATE_2D_FRAG, {
      srcTex: new Uniform<Texture | null>(null),
      texSize: new Uniform(new Vector2(IRRADIANCE_TEXTURE_WIDTH, IRRADIANCE_TEXTURE_HEIGHT)),
      weights: new Uniform(new Matrix3()),
      alphaOut: new Uniform(1),
      clampOut: new Uniform(0),
    });

    const batches: Array<{ params: AtmosphereParameters; luminanceFromRadiance: Matrix3; transmittanceWeights?: Matrix3 }> =
      this.spectralBatches && this.spectralBatches.length > 0
        ? this.spectralBatches
        : [{ params: this.parameters, luminanceFromRadiance: new Matrix3() }];

    try {
      r.toneMapping = 0; // NoToneMapping
      r.autoClear = false;
      r.setClearColor(0x000000, 0);

      // 누적 대상 초기화
      this.clear2D(this.irradianceRenderTarget);
      this.clear3D(this.scatteringRenderTarget);
      this.clear3D(this.singleMieScatteringRenderTarget);
      this.clear3D(this.higherOrderScatteringRenderTarget);

      for (let bi = 0; bi < batches.length; bi++) {
        const b = batches[bi];
        const isAdditiveBatch = bi > 0;
        atmUniform.value = b.params.toUniform().value;

        // 1) Transmittance
        this.render2D(transmittanceMat, this.transmittanceRenderTarget);

        // 2) Direct irradiance (delta_irradiance)
        this.render2D(directIrrMat, deltaIrradianceRT);

        // 3) Single scattering (delta_rayleigh & delta_mie)
        singleScatMat.uniforms.outputMode.value = 0;
        this.render3D(singleScatMat, deltaRayleighRT);
        singleScatMat.uniforms.outputMode.value = 1;
        this.render3D(singleScatMat, deltaMieRT);

        // Accumulate single scattering -> scatteringRT & singleMieScatteringRT
        accum3DMat.uniforms.luminance_from_radiance.value.copy(b.luminanceFromRadiance);
        accum3DMat.uniforms.divideByRayleighPhase.value = 0;
        this.setAdditive(accum3DMat, isAdditiveBatch);

        accum3DMat.uniforms.srcTex.value = deltaRayleighRT.texture;
        this.render3D(accum3DMat, this.scatteringRenderTarget);

        accum3DMat.uniforms.srcTex.value = deltaMieRT.texture;
        this.render3D(accum3DMat, this.singleMieScatteringRenderTarget);

        // 4~6) Multiple scattering orders (2..N)
        for (let order = 2; order <= this.scatteringOrders; order++) {
          // 4) Scattering density
          scatDensityMat.uniforms.scattering_order.value = order;
          this.render3D(scatDensityMat, deltaScatDensityRT);

          // 5) Indirect irradiance (order - 1)
          indirectIrrMat.uniforms.scattering_order.value = order - 1;
          this.render2D(indirectIrrMat, deltaIrradianceRT);

          // Accumulate indirect irradiance -> irradianceRT
          this.setAdditive(accum2DMat, true);
          accum2DMat.uniforms.srcTex.value = deltaIrradianceRT.texture;
          accum2DMat.uniforms.texSize.value.set(IRRADIANCE_TEXTURE_WIDTH, IRRADIANCE_TEXTURE_HEIGHT);
          accum2DMat.uniforms.weights.value.copy(b.luminanceFromRadiance);
          accum2DMat.uniforms.alphaOut.value = 1;
          accum2DMat.uniforms.clampOut.value = 0;
          this.render2D(accum2DMat, this.irradianceRenderTarget);

          // 6) Multiple scattering -> deltaRayleighRT (reused as deltaMultipleScatteringRT)
          this.render3D(multiScatMat, deltaRayleighRT);

          // Accumulate -> scatteringRT (÷ RayleighPhase) & higherOrderScatteringRT
          this.setAdditive(accum3DMat, true);
          accum3DMat.uniforms.srcTex.value = deltaRayleighRT.texture;
          accum3DMat.uniforms.luminance_from_radiance.value.copy(b.luminanceFromRadiance);

          accum3DMat.uniforms.divideByRayleighPhase.value = 1;
          this.render3D(accum3DMat, this.scatteringRenderTarget);

          accum3DMat.uniforms.divideByRayleighPhase.value = 0;
          this.render3D(accum3DMat, this.higherOrderScatteringRenderTarget);
        }

        // 묶음 사이에 한 프레임 양보해 메인 스레드 블로킹 완화
        if (bi < batches.length - 1) {
          r.setRenderTarget(prevTarget);
          r.autoClear = prevAutoClear;
          await new Promise<void>(resolve => setTimeout(resolve, 0));
          r.autoClear = false;
        }
      }

      // 최종 투과율 표: 분광 모드 + effectiveTransmittance 면 태양 분광 가중 평균, 아니면 표준 680·550·440nm 재계산
      if (this.spectralBatches && this.spectralBatches.length > 0 && this.effectiveTransmittance) {
        const tmpRT = make2DRT(TRANSMITTANCE_TEXTURE_WIDTH, TRANSMITTANCE_TEXTURE_HEIGHT, this.type);
        const accRT = make2DRT(TRANSMITTANCE_TEXTURE_WIDTH, TRANSMITTANCE_TEXTURE_HEIGHT, this.type);
        try {
          this.clear2D(accRT);
          accum2DMat.uniforms.texSize.value.set(TRANSMITTANCE_TEXTURE_WIDTH, TRANSMITTANCE_TEXTURE_HEIGHT);
          for (const b of this.spectralBatches) {
            atmUniform.value = b.params.toUniform().value;
            this.render2D(transmittanceMat, tmpRT);
            this.setAdditive(accum2DMat, true);
            accum2DMat.uniforms.srcTex.value = tmpRT.texture;
            accum2DMat.uniforms.weights.value.copy(b.transmittanceWeights);
            accum2DMat.uniforms.alphaOut.value = 1 / this.spectralBatches.length;
            accum2DMat.uniforms.clampOut.value = 0;
            this.render2D(accum2DMat, accRT);
          }
          this.setAdditive(accum2DMat, false);
          accum2DMat.uniforms.srcTex.value = accRT.texture;
          accum2DMat.uniforms.weights.value.identity();
          accum2DMat.uniforms.alphaOut.value = 1;
          accum2DMat.uniforms.clampOut.value = 1;
          this.render2D(accum2DMat, this.transmittanceRenderTarget);
        } finally {
          tmpRT.dispose();
          accRT.dispose();
        }
      } else if (this.spectralBatches && this.spectralBatches.length > 0) {
        atmUniform.value = this.parameters.toUniform().value;
        this.render2D(transmittanceMat, this.transmittanceRenderTarget);
      }
    } finally {
      r.setRenderTarget(prevTarget);
      r.autoClear = prevAutoClear;
      r.toneMapping = prevTone;
      r.setClearColor(prevClearColor, prevClearAlpha);

      deltaIrradianceRT.dispose();
      deltaRayleighRT.dispose();
      deltaMieRT.dispose();
      deltaScatDensityRT.dispose();

      transmittanceMat.dispose();
      directIrrMat.dispose();
      singleScatMat.dispose();
      scatDensityMat.dispose();
      indirectIrrMat.dispose();
      multiScatMat.dispose();
      accum3DMat.dispose();
      accum2DMat.dispose();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.transmittanceRenderTarget.dispose();
    this.irradianceRenderTarget.dispose();
    this.scatteringRenderTarget.dispose();
    this.singleMieScatteringRenderTarget.dispose();
    this.higherOrderScatteringRenderTarget.dispose();
    this.quadGeo.dispose();
  }
}
