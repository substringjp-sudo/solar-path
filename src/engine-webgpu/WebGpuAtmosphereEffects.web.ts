/**
 * WebGpuAtmosphereEffects.web.ts — Phase 3 볼류메트릭 구름 · 강수(비/눈) · HDR 후처리 · 장노출 누적 렌더러.
 *
 * - HDR 씬 렌더타깃(`rgba16float`)을 관리해 하늘·구름·지형·바다·건물·강수가 모두 선형 HDR 공간에서 물리 합성되도록 합니다.
 * - 후처리 패스(`postProcessPipeline`)에서 5-tap 블룸, 자동 노출, 섀도우 리프트, ACES 필름 톤매핑, sRGB 감마를 일괄 수행합니다.
 * - 장노출 누적 패스(`accumPipeline`)는 `accumTexA ↔ accumTexB` 핑퐁으로 평균 노출 및 별 궤적(Lighten)을 GPU에서 직접 합성합니다.
 */
import { LONG_EXPOSURE_ACCUM_WGSL, POST_PROCESS_WGSL } from './shaders/postProcess.wgsl';
import { PRECIPITATION_WGSL } from './shaders/precipitation.wgsl';
import { VOLUMETRIC_CLOUDS_WGSL } from './shaders/volumetricClouds.wgsl';
import type { WebGpuAtmosphereLut } from './WebGpuAtmosphereLut.web';
import {
  GPU_BUFFER_USAGE,
  GPU_TEXTURE_USAGE,
  type MinimalGPUBuffer,
  type MinimalGPUCommandEncoder,
  type MinimalGPUDevice,
  type MinimalGPURenderPassEncoder,
  type MinimalGPUTexture,
} from './webgpuTypes';

// CloudUniforms: 8 x vec4<f32> = 32 floats = 128 bytes
const CLOUD_UNIFORM_FLOATS = 32;
// PrecipUniforms: 3 x vec4<f32> = 12 floats = 48 bytes
const PRECIP_UNIFORM_FLOATS = 12;
// PostUniforms: 2 x vec4<f32> = 8 floats = 32 bytes
const POST_UNIFORM_FLOATS = 8;
// AccumUniforms: 1 x vec4<f32> = 4 floats = 16 bytes
const ACCUM_UNIFORM_FLOATS = 4;

export interface CloudFrameParams {
  camRight: readonly [number, number, number];
  camUp: readonly [number, number, number];
  camFwd: readonly [number, number, number];
  aspect: number;
  tanHalfFovY: number;
  eyeAltitudeKm: number;
  sunDir: readonly [number, number, number];
  sunAltRad: number;
  moonDir: readonly [number, number, number];
  moonFraction: number;
  lowCover: number;
  midCover: number;
  highCover: number;
  highQuality: boolean;
  lowAltKm: number;
  midAltKm: number;
  highAltKm: number;
  timeSec: number;
  windU: number;
  windV: number;
}

export interface PrecipFrameParams {
  camAzRad: number;
  camElRad: number;
  aspect: number;
  timeSec: number;
  sunDir: readonly [number, number, number];
  sunAltRad: number;
  precipIntensity: number;
  snowFactor: number;
  windSlant: number;
  moonFraction: number;
}

export interface PostFrameParams {
  sunAltRad: number;
  exposureScale: number;
  shadowLift: number;
  bloomStrength: number;
  width: number;
  height: number;
}

export class WebGpuAtmosphereEffects {
  private readonly device: MinimalGPUDevice;
  private readonly atmLut: WebGpuAtmosphereLut;

  private readonly cloudPipeline: unknown;
  private readonly cloudUniformBuffer: MinimalGPUBuffer;
  private readonly cloudBindGroup: unknown;
  private readonly cloudData = new Float32Array(CLOUD_UNIFORM_FLOATS);

  private readonly precipPipeline: unknown;
  private readonly precipUniformBuffer: MinimalGPUBuffer;
  private readonly precipBindGroup: unknown;
  private readonly precipData = new Float32Array(PRECIP_UNIFORM_FLOATS);

  private readonly postPipeline: { getBindGroupLayout: (index: number) => unknown };
  private readonly postUniformBuffer: MinimalGPUBuffer;
  private readonly postData = new Float32Array(POST_UNIFORM_FLOATS);

  private readonly accumPipeline: { getBindGroupLayout: (index: number) => unknown };
  private readonly accumUniformBuffer: MinimalGPUBuffer;
  private readonly accumData = new Float32Array(ACCUM_UNIFORM_FLOATS);

  private sceneHdrTex: MinimalGPUTexture | null = null;
  private sceneHdrView: unknown = null;
  private postBindGroupScene: unknown = null;

  private accumTexA: MinimalGPUTexture | null = null;
  private accumTexB: MinimalGPUTexture | null = null;
  private accumViewA: unknown = null;
  private accumViewB: unknown = null;
  private accumWidth = 0;
  private accumHeight = 0;

  private hdrWidth = 0;
  private hdrHeight = 0;
  private disposed = false;

  constructor(device: MinimalGPUDevice, swapchainFormat: string, atmLut: WebGpuAtmosphereLut) {
    this.device = device;
    this.atmLut = atmLut;

    // 1) 3층 볼류메트릭 구름 파이프라인 (HDR rgba16float + 프리멀티플라이드 투과율 블렌드)
    const cloudModule = device.createShaderModule({
      label: 'ForeScape.VolumetricCloudsWGSL',
      code: VOLUMETRIC_CLOUDS_WGSL,
    });
    this.cloudUniformBuffer = device.createBuffer({
      label: 'ForeScape.CloudUniforms',
      size: CLOUD_UNIFORM_FLOATS * 4,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });
    const cloudPipeline = device.createRenderPipeline({
      label: 'ForeScape.VolumetricCloudsPipeline',
      layout: 'auto',
      vertex: { module: cloudModule, entryPoint: 'vsMain' },
      fragment: {
        module: cloudModule,
        entryPoint: 'fsMain',
        targets: [
          {
            format: 'rgba16float',
            blend: {
              color: { srcFactor: 'one', dstFactor: 'src-alpha', operation: 'add' },
              alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-list' },
      depthStencil: {
        format: 'depth32float',
        depthWriteEnabled: false,
        depthCompare: 'always',
      },
    }) as { getBindGroupLayout: (index: number) => unknown };
    this.cloudPipeline = cloudPipeline;
    this.cloudBindGroup = device.createBindGroup({
      label: 'ForeScape.CloudBindGroup',
      layout: cloudPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: atmLut.atmParamsBuffer } },
        { binding: 1, resource: { buffer: this.cloudUniformBuffer } },
        { binding: 2, resource: atmLut.transmittanceView },
        { binding: 3, resource: atmLut.scatteringView },
        { binding: 4, resource: atmLut.singleMieView },
        { binding: 5, resource: atmLut.irradianceView },
        { binding: 6, resource: atmLut.linearSampler },
      ],
    });

    // 2) 강수(비/눈) 오버레이 파이프라인 (HDR 가산 블렌드)
    const precipModule = device.createShaderModule({
      label: 'ForeScape.PrecipitationWGSL',
      code: PRECIPITATION_WGSL,
    });
    this.precipUniformBuffer = device.createBuffer({
      label: 'ForeScape.PrecipUniforms',
      size: PRECIP_UNIFORM_FLOATS * 4,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });
    const precipPipeline = device.createRenderPipeline({
      label: 'ForeScape.PrecipitationPipeline',
      layout: 'auto',
      vertex: { module: precipModule, entryPoint: 'vsMain' },
      fragment: {
        module: precipModule,
        entryPoint: 'fsMain',
        targets: [
          {
            format: 'rgba16float',
            blend: {
              color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
              alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-list' },
      depthStencil: {
        format: 'depth32float',
        depthWriteEnabled: false,
        depthCompare: 'always',
      },
    }) as { getBindGroupLayout: (index: number) => unknown };
    this.precipPipeline = precipPipeline;
    this.precipBindGroup = device.createBindGroup({
      label: 'ForeScape.PrecipBindGroup',
      layout: precipPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: atmLut.atmParamsBuffer } },
        { binding: 1, resource: { buffer: this.precipUniformBuffer } },
        { binding: 2, resource: atmLut.transmittanceView },
        { binding: 3, resource: atmLut.irradianceView },
        { binding: 4, resource: atmLut.linearSampler },
      ],
    });

    // 3) HDR → 스왑체인 후처리 파이프라인
    const postModule = device.createShaderModule({
      label: 'ForeScape.PostProcessWGSL',
      code: POST_PROCESS_WGSL,
    });
    this.postUniformBuffer = device.createBuffer({
      label: 'ForeScape.PostUniforms',
      size: POST_UNIFORM_FLOATS * 4,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });
    this.postPipeline = device.createRenderPipeline({
      label: 'ForeScape.PostProcessPipeline',
      layout: 'auto',
      vertex: { module: postModule, entryPoint: 'vsMain' },
      fragment: {
        module: postModule,
        entryPoint: 'fsMain',
        targets: [{ format: swapchainFormat }],
      },
      primitive: { topology: 'triangle-list' },
    }) as { getBindGroupLayout: (index: number) => unknown };

    // 4) 장노출 누적 핑퐁 파이프라인
    const accumModule = device.createShaderModule({
      label: 'ForeScape.LongExposureAccumWGSL',
      code: LONG_EXPOSURE_ACCUM_WGSL,
    });
    this.accumUniformBuffer = device.createBuffer({
      label: 'ForeScape.AccumUniforms',
      size: ACCUM_UNIFORM_FLOATS * 4,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });
    this.accumPipeline = device.createRenderPipeline({
      label: 'ForeScape.LongExposureAccumPipeline',
      layout: 'auto',
      vertex: { module: accumModule, entryPoint: 'vsMain' },
      fragment: {
        module: accumModule,
        entryPoint: 'fsMain',
        targets: [{ format: 'rgba16float' }],
      },
      primitive: { topology: 'triangle-list' },
    }) as { getBindGroupLayout: (index: number) => unknown };
  }

  ensureSceneHdrTarget(width: number, height: number): unknown {
    if (this.sceneHdrTex && width === this.hdrWidth && height === this.hdrHeight) {
      return this.sceneHdrView;
    }
    if (this.sceneHdrTex) {
      try { this.sceneHdrTex.destroy(); } catch { /* ignore */ }
    }
    this.sceneHdrTex = this.device.createTexture({
      label: 'ForeScape.SceneHdrRgba16F',
      size: [width, height, 1],
      format: 'rgba16float',
      usage: GPU_TEXTURE_USAGE.RENDER_ATTACHMENT | GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_SRC,
    });
    this.sceneHdrView = this.sceneHdrTex.createView();
    this.hdrWidth = width;
    this.hdrHeight = height;

    this.postBindGroupScene = this.device.createBindGroup({
      label: 'ForeScape.PostBindGroupScene',
      layout: this.postPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.postUniformBuffer } },
        { binding: 1, resource: this.sceneHdrView },
        { binding: 2, resource: this.atmLut.linearSampler },
      ],
    });
    return this.sceneHdrView;
  }

  ensureAccumTargets(width: number, height: number): { viewA: unknown; viewB: unknown } {
    if (this.accumTexA && this.accumTexB && width === this.accumWidth && height === this.accumHeight) {
      return { viewA: this.accumViewA, viewB: this.accumViewB };
    }
    this.destroyAccumTargets();
    const usage = GPU_TEXTURE_USAGE.RENDER_ATTACHMENT | GPU_TEXTURE_USAGE.TEXTURE_BINDING;
    this.accumTexA = this.device.createTexture({
      label: 'ForeScape.LongExpAccumA',
      size: [width, height, 1],
      format: 'rgba16float',
      usage,
    });
    this.accumTexB = this.device.createTexture({
      label: 'ForeScape.LongExpAccumB',
      size: [width, height, 1],
      format: 'rgba16float',
      usage,
    });
    this.accumViewA = this.accumTexA.createView();
    this.accumViewB = this.accumTexB.createView();
    this.accumWidth = width;
    this.accumHeight = height;
    return { viewA: this.accumViewA, viewB: this.accumViewB };
  }

  encodeClouds(pass: MinimalGPURenderPassEncoder, p: CloudFrameParams): void {
    if (this.disposed) return;
    if (p.lowCover + p.midCover + p.highCover < 0.005) return;

    const d = this.cloudData;
    d[0] = p.camRight[0]; d[1] = p.camRight[1]; d[2] = p.camRight[2]; d[3] = p.aspect;
    d[4] = p.camUp[0]; d[5] = p.camUp[1]; d[6] = p.camUp[2]; d[7] = p.tanHalfFovY;
    d[8] = p.camFwd[0]; d[9] = p.camFwd[1]; d[10] = p.camFwd[2]; d[11] = p.eyeAltitudeKm;
    d[12] = p.sunDir[0]; d[13] = p.sunDir[1]; d[14] = p.sunDir[2]; d[15] = p.sunAltRad;
    d[16] = p.moonDir[0]; d[17] = p.moonDir[1]; d[18] = p.moonDir[2]; d[19] = p.moonFraction;
    d[20] = p.lowCover; d[21] = p.midCover; d[22] = p.highCover; d[23] = p.highQuality ? 1 : 0;
    d[24] = p.lowAltKm; d[25] = p.midAltKm; d[26] = p.highAltKm; d[27] = p.timeSec;
    d[28] = p.windU; d[29] = p.windV; d[30] = 0; d[31] = 0;

    this.device.queue.writeBuffer(this.cloudUniformBuffer, 0, this.cloudData);
    pass.setPipeline(this.cloudPipeline);
    pass.setBindGroup(0, this.cloudBindGroup);
    pass.draw(3, 1, 0, 0);
  }

  encodePrecipitation(pass: MinimalGPURenderPassEncoder, p: PrecipFrameParams): void {
    if (this.disposed || p.precipIntensity <= 0.005) return;

    const d = this.precipData;
    d[0] = p.camAzRad; d[1] = p.camElRad; d[2] = p.aspect; d[3] = p.timeSec;
    d[4] = p.sunDir[0]; d[5] = p.sunDir[1]; d[6] = p.sunDir[2]; d[7] = p.sunAltRad;
    d[8] = p.precipIntensity; d[9] = p.snowFactor; d[10] = p.windSlant; d[11] = p.moonFraction;

    this.device.queue.writeBuffer(this.precipUniformBuffer, 0, this.precipData);
    pass.setPipeline(this.precipPipeline);
    pass.setBindGroup(0, this.precipBindGroup);
    pass.draw(3, 1, 0, 0);
  }

  encodeAccumStep(
    encoder: MinimalGPUCommandEncoder,
    prevView: unknown,
    dstView: unknown,
    weight: number,
    lighten: boolean,
    isFirst: boolean,
  ): void {
    if (this.disposed || !this.sceneHdrView) return;

    this.accumData[0] = weight;
    this.accumData[1] = lighten ? 1 : 0;
    this.accumData[2] = isFirst ? 1 : 0;
    this.accumData[3] = 0;
    this.device.queue.writeBuffer(this.accumUniformBuffer, 0, this.accumData);

    const bg = this.device.createBindGroup({
      label: 'ForeScape.AccumStepBG',
      layout: this.accumPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.accumUniformBuffer } },
        { binding: 1, resource: prevView },
        { binding: 2, resource: this.sceneHdrView },
        { binding: 3, resource: this.atmLut.linearSampler },
      ],
    });

    const pass = encoder.beginRenderPass({
      label: 'ForeScape.LongExposureAccumPass',
      colorAttachments: [
        {
          view: dstView,
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        },
      ],
    });
    pass.setPipeline(this.accumPipeline);
    pass.setBindGroup(0, bg);
    pass.draw(3, 1, 0, 0);
    pass.end();
  }

  encodePostProcess(
    encoder: MinimalGPUCommandEncoder,
    swapchainView: unknown,
    p: PostFrameParams,
    overrideHdrView?: unknown,
  ): void {
    if (this.disposed || !this.postBindGroupScene) return;

    this.postData[0] = p.sunAltRad;
    this.postData[1] = p.exposureScale;
    this.postData[2] = p.shadowLift;
    this.postData[3] = p.bloomStrength;
    this.postData[4] = 1 / Math.max(1, p.width);
    this.postData[5] = 1 / Math.max(1, p.height);
    this.postData[6] = 0;
    this.postData[7] = 0;
    this.device.queue.writeBuffer(this.postUniformBuffer, 0, this.postData);

    const bindGroup = overrideHdrView
      ? this.device.createBindGroup({
          label: 'ForeScape.PostBindGroupOverride',
          layout: this.postPipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: this.postUniformBuffer } },
            { binding: 1, resource: overrideHdrView },
            { binding: 2, resource: this.atmLut.linearSampler },
          ],
        })
      : this.postBindGroupScene;

    const pass = encoder.beginRenderPass({
      label: 'ForeScape.PostProcessPass',
      colorAttachments: [
        {
          view: swapchainView,
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0.005, g: 0.008, b: 0.018, a: 1 },
        },
      ],
    });
    pass.setPipeline(this.postPipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3, 1, 0, 0);
    pass.end();
  }

  private destroyAccumTargets(): void {
    if (this.accumTexA) { try { this.accumTexA.destroy(); } catch { /* ignore */ } this.accumTexA = null; }
    if (this.accumTexB) { try { this.accumTexB.destroy(); } catch { /* ignore */ } this.accumTexB = null; }
    this.accumViewA = null;
    this.accumViewB = null;
    this.accumWidth = 0;
    this.accumHeight = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.destroyAccumTargets();
    if (this.sceneHdrTex) { try { this.sceneHdrTex.destroy(); } catch { /* ignore */ } this.sceneHdrTex = null; }
    try { this.cloudUniformBuffer.destroy(); } catch { /* ignore */ }
    try { this.precipUniformBuffer.destroy(); } catch { /* ignore */ }
    try { this.postUniformBuffer.destroy(); } catch { /* ignore */ }
    try { this.accumUniformBuffer.destroy(); } catch { /* ignore */ }
  }
}
