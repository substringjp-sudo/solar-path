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
  Sphere,
  Uniform,
  Vector2,
  Vector3,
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
import { initWebglCapabilities } from '../../utils/perf/webglCapabilities';
import { getDefaultEngineProfile } from '../volumetric/engineProfile';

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
  // 2차원 위치라 자동 계산은 NaN 경고를 내므로 무한 구로 고정
  geo.boundingSphere = new Sphere(new Vector3(), Infinity);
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
  /** 재질별 한 번에 그릴 장 수 — 빨리 끝나면 늘리고 느리면 줄여, 다음 파장 묶음에도 이어 씁니다. */
  private readonly pace = new WeakMap<RawShaderMaterial, number>();

  constructor(renderer: WebGLRenderer, options: NativeAtmosphereLutOptions = {}) {
    this.renderer = renderer;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const caps = initWebglCapabilities(gl);
    const hasFloat = caps.canRenderFloat && caps.canFloatLinear && caps.canFloatBlend;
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

  private yieldGpuFrame(): Promise<void> {
    if (typeof requestAnimationFrame === 'function') {
      return new Promise<void>(resolve => {
        let done = false;
        const finish = () => { if (!done) { done = true; resolve(); } };
        requestAnimationFrame(finish);
        setTimeout(finish, 64);
      });
    }
    return new Promise<void>(resolve => setTimeout(resolve, 0));
  }

  private async waitGpuFence(gl: WebGL2RenderingContext | null | undefined): Promise<void> {
    if (!gl || gl.isContextLost?.()) return;
    if (typeof gl.fenceSync !== 'function' || typeof gl.getSyncParameter !== 'function') {
      gl.flush?.();
      await this.yieldGpuFrame();
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    if (!sync) {
      await this.yieldGpuFrame();
      return;
    }
    try {
      const deadline = (typeof performance !== 'undefined' ? performance.now() : Date.now()) + 1800;
      while (true) {
        await this.yieldGpuFrame();
        if (this.disposed || gl.isContextLost?.()) return;
        const status = gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (status === gl.SIGNALED) return;
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (now >= deadline) return;
      }
    } finally {
      try { gl.deleteSync(sync); } catch { /* ignore */ }
    }
  }

  private async render3D(
    mat: RawShaderMaterial,
    target: WebGL3DRenderTarget,
    slicesPerFrame = 32,
    prevTarget: WebGLRenderTarget | null = null,
    prevAutoClear = true,
  ): Promise<void> {
    const useFenceSync = getDefaultEngineProfile().capabilities.useFenceSync;
    const gl = this.renderer.getContext?.() as WebGL2RenderingContext | undefined;
    const layerUniform = mat.uniforms.layer as Uniform<number>;
    let step = useFenceSync ? (this.pace.get(mat) ?? Math.max(1, slicesPerFrame)) : SCAT_D;
    let sinceFence = 0;
    let chunkStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
    for (let z = 0; z < SCAT_D; z++) {
      if (this.disposed) {
        throw new Error('Atmosphere LUT generator disposed during generation');
      }
      if (gl?.isContextLost?.()) {
        throw new Error('WebGL context lost during atmosphere LUT generation');
      }
      this.mesh.material = mat;
      layerUniform.value = z;
      this.renderer.setRenderTarget(target, z);
      this.renderer.render(this.scene, this.camera);
      sinceFence++;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const isLast = z + 1 >= SCAT_D;
      if (useFenceSync && (isLast || sinceFence >= step || now - chunkStart >= 20)) {
        // Windows D3D11/ANGLE TDR 방지: gl.flush()만으로는 GPU 큐 적체를 막을 수 없으므로
        // WebGL2 fenceSync가 SIGNALED될 때까지 비동기 대기해 한 번에 소량 슬라이스만 GPU에 올라가게 제한합니다.
        this.renderer.setRenderTarget(prevTarget);
        this.renderer.autoClear = prevAutoClear;
        await this.waitGpuFence(gl);
        const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - chunkStart;
        // 기다림은 화면 프레임 단위라 빠른 GPU 는 대부분 놀고 있음 — 두세 프레임 안에 끝난 만큼만 두 배로(한 번에 0.1초 남짓, TDR 한도 2초).
        if (elapsed > 150) step = Math.max(1, step >> 1);
        else if (elapsed < 45 && sinceFence >= step) step = Math.min(SCAT_D, step * 2);
        this.pace.set(mat, step);
        sinceFence = 0;
        chunkStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
        // 마지막 장 뒤에도 되돌린다: 켜진 채 다음 단계로 넘어가면 누적(additive) 표의 첫 묶음(8장 = 고도 0~3 km)과 2D 누적이 매번 지워져 하늘이 검어진다.
        this.renderer.autoClear = false;
        this.renderer.toneMapping = 0;
      }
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
    const makeMat = (fragmentShader: string, uniforms: Record<string, Uniform>, defines?: Record<string, number>) =>
      new RawShaderMaterial({
        glslVersion: GLSL3,
        vertexShader: PRECOMPUTE_VERT,
        fragmentShader,
        uniforms,
        defines,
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
    const scatDensityOrder2Mat = makeMat(COMPUTE_SCATTERING_DENSITY_FRAG, {
      ATMOSPHERE: atmUniform,
      transmittance_texture: new Uniform<Texture>(this.transmittanceRenderTarget.texture),
      single_rayleigh_scattering_texture: new Uniform<Texture>(deltaRayleighRT.texture),
      single_mie_scattering_texture: new Uniform<Texture>(deltaMieRT.texture),
      irradiance_texture: new Uniform<Texture>(deltaIrradianceRT.texture),
      layer: new Uniform(0),
    }, { SCAT_ORDER_FIRST: 1 });
    const scatDensityMultiMat = makeMat(COMPUTE_SCATTERING_DENSITY_FRAG, {
      ATMOSPHERE: atmUniform,
      transmittance_texture: new Uniform<Texture>(this.transmittanceRenderTarget.texture),
      multiple_scattering_texture: new Uniform<Texture>(deltaRayleighRT.texture),
      irradiance_texture: new Uniform<Texture>(deltaIrradianceRT.texture),
      layer: new Uniform(0),
    });
    const indirectIrrOrder1Mat = makeMat(COMPUTE_INDIRECT_IRRADIANCE_FRAG, {
      ATMOSPHERE: atmUniform,
      single_rayleigh_scattering_texture: new Uniform<Texture>(deltaRayleighRT.texture),
      single_mie_scattering_texture: new Uniform<Texture>(deltaMieRT.texture),
    }, { SCAT_ORDER_FIRST: 1 });
    const indirectIrrMultiMat = makeMat(COMPUTE_INDIRECT_IRRADIANCE_FRAG, {
      ATMOSPHERE: atmUniform,
      multiple_scattering_texture: new Uniform<Texture>(deltaRayleighRT.texture),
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

      // 웹(Windows ANGLE/FXC): LUT 사전계산용 셰이더 10종을 백그라운드 워커 스레드에서 동시 컴파일
      const useAsyncCompile = getDefaultEngineProfile().capabilities.useAsyncCompile;
      const compileAsyncFn = (r as unknown as {
        compileAsync?: (obj: Mesh | Scene, cam: OrthographicCamera, tgt?: Scene) => Promise<unknown>;
      }).compileAsync;
      if (useAsyncCompile && typeof compileAsyncFn === 'function') {
        const lutMats = [
          transmittanceMat,
          directIrrMat,
          singleScatMat,
          scatDensityOrder2Mat,
          scatDensityMultiMat,
          indirectIrrOrder1Mat,
          indirectIrrMultiMat,
          multiScatMat,
          accum3DMat,
          accum2DMat,
        ];
        // Windows ANGLE/FXC 동시 컴파일 폭주(TDR) 방지를 위해 2개씩 분할 컴파일 후 프레임 양보
        for (let i = 0; i < lutMats.length; i += 2) {
          if (this.disposed || r.getContext?.()?.isContextLost?.()) return;
          const preScene = new Scene();
          for (let j = i; j < Math.min(i + 2, lutMats.length); j++) {
            const m = new Mesh(this.quadGeo, lutMats[j]);
            m.frustumCulled = false;
            preScene.add(m);
          }
          try {
            r.setRenderTarget(null);
            await compileAsyncFn.call(r, preScene, this.camera);
          } catch {
            // compileAsync 실패 시 아래 일반 렌더 경로에서 컴파일
          }
          await this.yieldGpuFrame();
        }
        if (this.disposed) return;
      }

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
        await this.render3D(singleScatMat, deltaRayleighRT, 8, prevTarget, prevAutoClear);
        singleScatMat.uniforms.outputMode.value = 1;
        await this.render3D(singleScatMat, deltaMieRT, 8, prevTarget, prevAutoClear);

        // Accumulate single scattering -> scatteringRT & singleMieScatteringRT
        accum3DMat.uniforms.luminance_from_radiance.value.copy(b.luminanceFromRadiance);
        accum3DMat.uniforms.divideByRayleighPhase.value = 0;
        this.setAdditive(accum3DMat, isAdditiveBatch);

        accum3DMat.uniforms.srcTex.value = deltaRayleighRT.texture;
        await this.render3D(accum3DMat, this.scatteringRenderTarget, 8, prevTarget, prevAutoClear);

        accum3DMat.uniforms.srcTex.value = deltaMieRT.texture;
        await this.render3D(accum3DMat, this.singleMieScatteringRenderTarget, 8, prevTarget, prevAutoClear);

        // 4~6) Multiple scattering orders (2..N)
        for (let order = 2; order <= this.scatteringOrders; order++) {
          // 4) Scattering density (256방향 적분 — 최대 2슬라이스 + fenceSync 완료 대기로 Windows D3D11 TDR 방지)
          const sdMat = order === 2 ? scatDensityOrder2Mat : scatDensityMultiMat;
          await this.render3D(sdMat, deltaScatDensityRT, 2, prevTarget, prevAutoClear);

          // 5) Indirect irradiance (order - 1)
          this.render2D(order === 2 ? indirectIrrOrder1Mat : indirectIrrMultiMat, deltaIrradianceRT);

          // Accumulate indirect irradiance -> irradianceRT
          this.setAdditive(accum2DMat, true);
          accum2DMat.uniforms.srcTex.value = deltaIrradianceRT.texture;
          accum2DMat.uniforms.texSize.value.set(IRRADIANCE_TEXTURE_WIDTH, IRRADIANCE_TEXTURE_HEIGHT);
          accum2DMat.uniforms.weights.value.copy(b.luminanceFromRadiance);
          accum2DMat.uniforms.alphaOut.value = 1;
          accum2DMat.uniforms.clampOut.value = 0;
          this.render2D(accum2DMat, this.irradianceRenderTarget);

          // 6) Multiple scattering -> deltaRayleighRT (reused as deltaMultipleScatteringRT)
          await this.render3D(multiScatMat, deltaRayleighRT, 8, prevTarget, prevAutoClear);

          // Accumulate -> scatteringRT (÷ RayleighPhase) & higherOrderScatteringRT
          this.setAdditive(accum3DMat, true);
          accum3DMat.uniforms.srcTex.value = deltaRayleighRT.texture;
          accum3DMat.uniforms.luminance_from_radiance.value.copy(b.luminanceFromRadiance);

          accum3DMat.uniforms.divideByRayleighPhase.value = 1;
          await this.render3D(accum3DMat, this.scatteringRenderTarget, 8, prevTarget, prevAutoClear);

          accum3DMat.uniforms.divideByRayleighPhase.value = 0;
          await this.render3D(accum3DMat, this.higherOrderScatteringRenderTarget, 8, prevTarget, prevAutoClear);
        }

        // 묶음 사이에 한 프레임 양보해 GPU 큐 플러시 및 TDR 방지
        if (bi < batches.length - 1) {
          r.setRenderTarget(prevTarget);
          r.autoClear = prevAutoClear;
          r.getContext?.()?.flush?.();
          await this.yieldGpuFrame();
          r.autoClear = false;
          r.toneMapping = 0;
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
      scatDensityOrder2Mat.dispose();
      scatDensityMultiMat.dispose();
      indirectIrrOrder1Mat.dispose();
      indirectIrrMultiMat.dispose();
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
