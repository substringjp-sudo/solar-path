/**
 * WebGpuAtmosphereLut.web.ts — WebGPU Compute Shader 기반 Bruneton (2017) 4차 다중 산란 LUT 생성기.
 *
 * - 모든 2D/3D 텍스처는 전 기기 호환 포맷 `rgba16float` (선형 필터 + storage write 지원) 사용.
 * - 동일 패스 내 읽기/쓰기 충돌을 피하기 위해 핑퐁 버퍼로 2~4차 다중 산란을 누적합니다.
 * - 생성 완료 후 임시 델타 텍스처는 GPU 작업 완료와 함께 즉시 해제합니다.
 */
import { Matrix3 } from 'three';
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
} from '../engine/atmosphere/atmosphereParameters';
import {
  spectralBatches,
  SPECTRAL_SKY_RADIANCE_TO_RELATIVE_LUMINANCE,
} from '../engine/volumetric/spectralAtmosphere';
import {
  ACCUMULATE_TRANSMITTANCE_WGSL,
  COMPUTE_DIRECT_IRRADIANCE_WGSL,
  COMPUTE_INDIRECT_IRRADIANCE_WGSL,
  COMPUTE_MULTIPLE_SCATTERING_WGSL,
  COMPUTE_SCATTERING_DENSITY_WGSL,
  COMPUTE_SINGLE_SCATTERING_WGSL,
  COMPUTE_TRANSMITTANCE_WGSL,
} from './shaders/brunetonCompute.wgsl';
import { createComputePipelineAsyncSafe } from './webgpuPipelineAsync.web';
import {
  GPU_BUFFER_USAGE,
  GPU_TEXTURE_USAGE,
  type MinimalGPUBuffer,
  type MinimalGPUDevice,
  type MinimalGPUTexture,
} from './webgpuTypes';

const SCAT_W = SCATTERING_TEXTURE_NU_SIZE * SCATTERING_TEXTURE_MU_S_SIZE; // 256
const SCAT_H = SCATTERING_TEXTURE_MU_SIZE; // 128
const SCAT_D = SCATTERING_TEXTURE_R_SIZE; // 32

function packAtmosphereParams(p: AtmosphereParameters): Float32Array {
  // 10 x vec4<f32> = 40 floats = 160 bytes (brunetonCommon.wgsl.ts AtmosphereParams와 1:1 일치)
  const buf = new Float32Array(40);
  // 0: solarAndRadius
  buf[0] = p.solarIrradiance.x;
  buf[1] = p.solarIrradiance.y;
  buf[2] = p.solarIrradiance.z;
  buf[3] = p.sunAngularRadius;
  // 1: radiiAndMieG
  buf[4] = p.bottomRadius;
  buf[5] = p.topRadius;
  buf[6] = p.miePhaseFunctionG;
  buf[7] = p.muSMin;
  // 2: rayleigh
  buf[8] = p.rayleighScattering.x;
  buf[9] = p.rayleighScattering.y;
  buf[10] = p.rayleighScattering.z;
  buf[11] = p.rayleighDensity.layers[1].expScale;
  // 3: mieScat
  buf[12] = p.mieScattering.x;
  buf[13] = p.mieScattering.y;
  buf[14] = p.mieScattering.z;
  buf[15] = p.mieDensity.layers[1].expScale;
  // 4: mieExt
  buf[16] = p.mieExtinction.x;
  buf[17] = p.mieExtinction.y;
  buf[18] = p.mieExtinction.z;
  buf[19] = p.absorptionDensity.layers[0].width;
  // 5: absorptionExt
  buf[20] = p.absorptionExtinction.x;
  buf[21] = p.absorptionExtinction.y;
  buf[22] = p.absorptionExtinction.z;
  buf[23] = 0;
  // 6: ozoneProfile
  buf[24] = p.absorptionDensity.layers[0].linearTerm;
  buf[25] = p.absorptionDensity.layers[0].constantTerm;
  buf[26] = p.absorptionDensity.layers[1].linearTerm;
  buf[27] = p.absorptionDensity.layers[1].constantTerm;
  // 7: groundAlbedo
  buf[28] = p.groundAlbedo.x;
  buf[29] = p.groundAlbedo.y;
  buf[30] = p.groundAlbedo.z;
  buf[31] = 0;
  // 8: sunRadToLum (상대 휘도 환산 상수)
  buf[32] = p.sunRadianceToRelativeLuminance.x;
  buf[33] = p.sunRadianceToRelativeLuminance.y;
  buf[34] = p.sunRadianceToRelativeLuminance.z;
  buf[35] = 0;
  // 9: skyRadToLum (상대 휘도 환산 상수)
  buf[36] = p.skyRadianceToRelativeLuminance.x;
  buf[37] = p.skyRadianceToRelativeLuminance.y;
  buf[38] = p.skyRadianceToRelativeLuminance.z;
  buf[39] = 0;
  return buf;
}

function packSpectralBatchUniform(
  mat: Matrix3,
  order: number,
  zeroPrev: boolean,
  clampOut: boolean,
): ArrayBuffer {
  const buf = new ArrayBuffer(64);
  const f = new Float32Array(buf, 0, 12);
  const u = new Uint32Array(buf, 48, 4);
  // Three.js Matrix3.elements는 열 우선(column-major): 각 행은 [e[row], e[row+3], e[row+6]]
  const e = mat.elements;
  f[0] = e[0]; f[1] = e[3]; f[2] = e[6]; f[3] = 0;
  f[4] = e[1]; f[5] = e[4]; f[6] = e[7]; f[7] = 0;
  f[8] = e[2]; f[9] = e[5]; f[10] = e[8]; f[11] = 0;
  u[0] = order >>> 0;
  u[1] = zeroPrev ? 1 : 0;
  u[2] = clampOut ? 1 : 0;
  u[3] = 0;
  return buf;
}

function cloneAtmosphereParams(src: AtmosphereParameters): AtmosphereParameters {
  const dst = new AtmosphereParameters();
  dst.solarIrradiance.copy(src.solarIrradiance);
  dst.sunAngularRadius = src.sunAngularRadius;
  dst.bottomRadius = src.bottomRadius;
  dst.topRadius = src.topRadius;
  dst.rayleighDensity = src.rayleighDensity;
  dst.rayleighScattering.copy(src.rayleighScattering);
  dst.mieDensity = src.mieDensity;
  dst.mieScattering.copy(src.mieScattering);
  dst.mieExtinction.copy(src.mieExtinction);
  dst.miePhaseFunctionG = src.miePhaseFunctionG;
  dst.absorptionDensity = src.absorptionDensity;
  dst.absorptionExtinction.copy(src.absorptionExtinction);
  dst.groundAlbedo.copy(src.groundAlbedo);
  dst.muSMin = src.muSMin;
  dst.sunRadianceToLuminance.copy(src.sunRadianceToLuminance);
  dst.skyRadianceToLuminance.copy(src.skyRadianceToLuminance);
  dst.sunRadianceToRelativeLuminance.copy(src.sunRadianceToRelativeLuminance);
  dst.skyRadianceToRelativeLuminance.copy(src.skyRadianceToRelativeLuminance);
  return dst;
}

function makeTex2D(device: MinimalGPUDevice, label: string, width: number, height: number): MinimalGPUTexture {
  return device.createTexture({
    label,
    size: [width, height, 1],
    dimension: '2d',
    format: 'rgba16float',
    usage: GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.STORAGE_BINDING,
  });
}

function makeTex3D(device: MinimalGPUDevice, label: string, width: number, height: number, depth: number): MinimalGPUTexture {
  return device.createTexture({
    label,
    size: [width, height, depth],
    dimension: '3d',
    format: 'rgba16float',
    usage: GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.STORAGE_BINDING,
  });
}

export class WebGpuAtmosphereLut {
  readonly transmittanceTex: MinimalGPUTexture;
  readonly scatteringTex: MinimalGPUTexture;
  readonly singleMieTex: MinimalGPUTexture;
  readonly irradianceTex: MinimalGPUTexture;

  readonly transmittanceView: unknown;
  readonly scatteringView: unknown;
  readonly singleMieView: unknown;
  readonly irradianceView: unknown;

  readonly linearSampler: unknown;
  readonly atmParamsBuffer: MinimalGPUBuffer;
  private readonly device: MinimalGPUDevice;
  private readonly lumBase: Float32Array;
  readonly bakeMs: number;

  private disposed = false;

  private constructor(args: {
    transmittanceTex: MinimalGPUTexture;
    scatteringTex: MinimalGPUTexture;
    singleMieTex: MinimalGPUTexture;
    irradianceTex: MinimalGPUTexture;
    linearSampler: unknown;
    atmParamsBuffer: MinimalGPUBuffer;
    device: MinimalGPUDevice;
    lumBase: Float32Array;
    bakeMs: number;
  }) {
    this.transmittanceTex = args.transmittanceTex;
    this.scatteringTex = args.scatteringTex;
    this.singleMieTex = args.singleMieTex;
    this.irradianceTex = args.irradianceTex;
    this.transmittanceView = args.transmittanceTex.createView();
    this.scatteringView = args.scatteringTex.createView({ dimension: '3d' });
    this.singleMieView = args.singleMieTex.createView({ dimension: '3d' });
    this.irradianceView = args.irradianceTex.createView();
    this.linearSampler = args.linearSampler;
    this.atmParamsBuffer = args.atmParamsBuffer;
    this.device = args.device;
    this.lumBase = args.lumBase;
    this.bakeMs = args.bakeMs;
  }

  static async create(
    device: MinimalGPUDevice,
    params: AtmosphereParameters = AtmosphereParameters.DEFAULT,
    scatteringOrders = 4,
    options?: { spectral?: boolean; effectiveTransmittance?: boolean },
  ): Promise<WebGpuAtmosphereLut> {
    const t0 = performance.now();
    const spectral = options?.spectral ?? true;
    const effectiveTransmittance = spectral && (options?.effectiveTransmittance ?? true);

    const renderParams = cloneAtmosphereParams(params);
    if (spectral) {
      renderParams.skyRadianceToRelativeLuminance.setScalar(SPECTRAL_SKY_RADIANCE_TO_RELATIVE_LUMINANCE);
    }

    const packed = packAtmosphereParams(renderParams);
    packed[39] = spectral ? 1 : 0;
    const atmParamsBuffer = device.createBuffer({
      label: 'ForeScape.AtmParams',
      size: packed.byteLength,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });
    device.queue.writeBuffer(atmParamsBuffer, 0, packed);

    const linearSampler = device.createSampler({
      label: 'ForeScape.AtmLinearSampler',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
      addressModeW: 'clamp-to-edge',
    });

    // 영구 LUT 및 핑퐁 버퍼
    let effTransCur = makeTex2D(device, 'Atm.TransmittanceA', TRANSMITTANCE_TEXTURE_WIDTH, TRANSMITTANCE_TEXTURE_HEIGHT);
    let effTransNext = effectiveTransmittance
      ? makeTex2D(device, 'Atm.TransmittanceB', TRANSMITTANCE_TEXTURE_WIDTH, TRANSMITTANCE_TEXTURE_HEIGHT)
      : null;
    const batchTransTex = spectral
      ? makeTex2D(device, 'Atm.BatchTransmittance', TRANSMITTANCE_TEXTURE_WIDTH, TRANSMITTANCE_TEXTURE_HEIGHT)
      : effTransCur;

    let singleMieCur = makeTex3D(device, 'Atm.SingleMieA', SCAT_W, SCAT_H, SCAT_D);
    let singleMieNext = makeTex3D(device, 'Atm.SingleMieB', SCAT_W, SCAT_H, SCAT_D);
    let scatteringCur = makeTex3D(device, 'Atm.ScatteringA', SCAT_W, SCAT_H, SCAT_D);
    let scatteringNext = makeTex3D(device, 'Atm.ScatteringB', SCAT_W, SCAT_H, SCAT_D);
    let irradianceCur = makeTex2D(device, 'Atm.IrradianceA', IRRADIANCE_TEXTURE_WIDTH, IRRADIANCE_TEXTURE_HEIGHT);
    let irradianceNext = makeTex2D(device, 'Atm.IrradianceB', IRRADIANCE_TEXTURE_WIDTH, IRRADIANCE_TEXTURE_HEIGHT);

    // 임시 델타 텍스처
    let deltaRayleighCur = makeTex3D(device, 'Atm.DeltaRayleighA', SCAT_W, SCAT_H, SCAT_D);
    let deltaRayleighNext = makeTex3D(device, 'Atm.DeltaRayleighB', SCAT_W, SCAT_H, SCAT_D);
    const deltaMieTex = makeTex3D(device, 'Atm.DeltaMie', SCAT_W, SCAT_H, SCAT_D);
    const deltaScatDensityTex = makeTex3D(device, 'Atm.DeltaScatDensity', SCAT_W, SCAT_H, SCAT_D);
    let deltaIrrCur = makeTex2D(device, 'Atm.DeltaIrrA', IRRADIANCE_TEXTURE_WIDTH, IRRADIANCE_TEXTURE_HEIGHT);
    let deltaIrrNext = makeTex2D(device, 'Atm.DeltaIrrB', IRRADIANCE_TEXTURE_WIDTH, IRRADIANCE_TEXTURE_HEIGHT);

    const makePipeline = (label: string, code: string) =>
      createComputePipelineAsyncSafe(device, {
        label,
        layout: 'auto',
        compute: {
          module: device.createShaderModule({ label: `${label}.Module`, code }),
          entryPoint: 'main',
        },
      }) as Promise<{ getBindGroupLayout: (index: number) => unknown }>;

    const [
      transmittancePipe,
      accumTransPipe,
      directIrrPipe,
      singleScatPipe,
      scatDensityPipe,
      indirectIrrPipe,
      multiScatPipe,
    ] = await Promise.all([
      makePipeline('Atm.TransmittancePipe', COMPUTE_TRANSMITTANCE_WGSL),
      effectiveTransmittance
        ? makePipeline('Atm.AccumTransPipe', ACCUMULATE_TRANSMITTANCE_WGSL)
        : Promise.resolve(null),
      makePipeline('Atm.DirectIrrPipe', COMPUTE_DIRECT_IRRADIANCE_WGSL),
      makePipeline('Atm.SingleScatPipe', COMPUTE_SINGLE_SCATTERING_WGSL),
      makePipeline('Atm.ScatDensityPipe', COMPUTE_SCATTERING_DENSITY_WGSL),
      makePipeline('Atm.IndirectIrrPipe', COMPUTE_INDIRECT_IRRADIANCE_WGSL),
      makePipeline('Atm.MultiScatPipe', COMPUTE_MULTIPLE_SCATTERING_WGSL),
    ]);

    const tempBuffers: MinimalGPUBuffer[] = [];
    const makeUniformBuffer = (label: string, data: ArrayBuffer | ArrayBufferView): MinimalGPUBuffer => {
      const buf = device.createBuffer({
        label,
        size: data.byteLength,
        usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
      });
      device.queue.writeBuffer(buf, 0, data);
      tempBuffers.push(buf);
      return buf;
    };

    const wgTransX = Math.ceil(TRANSMITTANCE_TEXTURE_WIDTH / 8);
    const wgTransY = Math.ceil(TRANSMITTANCE_TEXTURE_HEIGHT / 8);
    const wgIrrX = Math.ceil(IRRADIANCE_TEXTURE_WIDTH / 8);
    const wgIrrY = Math.ceil(IRRADIANCE_TEXTURE_HEIGHT / 8);
    const wgScatX = Math.ceil(SCAT_W / 8);
    const wgScatY = Math.ceil(SCAT_H / 8);
    const wgScatZ = Math.ceil(SCAT_D / 4);

    const identityMat = new Matrix3();
    const batches = spectral
      ? spectralBatches().map((b) => {
          const bp = cloneAtmosphereParams(params);
          bp.solarIrradiance.copy(b.params.solarIrradiance);
          bp.rayleighScattering.copy(b.params.rayleighScattering);
          bp.absorptionExtinction.copy(b.params.absorptionExtinction);
          return {
            params: bp,
            luminanceFromRadiance: b.luminanceFromRadiance,
            transmittanceWeights: b.transmittanceWeights,
          };
        })
      : [{
          params,
          luminanceFromRadiance: identityMat,
          transmittanceWeights: identityMat,
        }];

    for (let bi = 0; bi < batches.length; bi++) {
      const b = batches[bi];
      const batchAtmBuf = spectral
        ? makeUniformBuffer(`Atm.BatchParams.${bi}`, packAtmosphereParams(b.params))
        : atmParamsBuffer;
      const batchAccumBuf = makeUniformBuffer(
        `Atm.BatchAccum.${bi}`,
        packSpectralBatchUniform(b.luminanceFromRadiance, 0, bi === 0, false),
      );

      const encoder = device.createCommandEncoder({ label: `ForeScape.AtmPrecomputeEncoder.${bi}` });

      // 1) Transmittance (배치 3파장 투과율)
      {
        const bg = device.createBindGroup({
          layout: transmittancePipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: batchAtmBuf } },
            { binding: 1, resource: batchTransTex.createView() },
          ],
        });
        const pass = encoder.beginComputePass({ label: `Atm.Transmittance.${bi}` });
        pass.setPipeline(transmittancePipe);
        pass.setBindGroup(0, bg);
        pass.dispatchWorkgroups(wgTransX, wgTransY, 1);
        pass.end();
      }

      // 1b) 유효 투과율 누적 (effectiveTransmittance)
      if (accumTransPipe && effTransNext) {
        const transAccumBuf = makeUniformBuffer(
          `Atm.TransAccum.${bi}`,
          packSpectralBatchUniform(b.transmittanceWeights, 0, bi === 0, bi === batches.length - 1),
        );
        const bg = device.createBindGroup({
          layout: accumTransPipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: transAccumBuf } },
            { binding: 1, resource: batchTransTex.createView() },
            { binding: 2, resource: effTransCur.createView() },
            { binding: 3, resource: effTransNext.createView() },
          ],
        });
        const pass = encoder.beginComputePass({ label: `Atm.AccumTrans.${bi}` });
        pass.setPipeline(accumTransPipe);
        pass.setBindGroup(0, bg);
        pass.dispatchWorkgroups(wgTransX, wgTransY, 1);
        pass.end();
        [effTransCur, effTransNext] = [effTransNext, effTransCur];
      }

      // 2) Direct irradiance -> deltaIrrCur
      {
        const bg = device.createBindGroup({
          layout: directIrrPipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: batchAtmBuf } },
            { binding: 1, resource: batchTransTex.createView() },
            { binding: 2, resource: linearSampler },
            { binding: 3, resource: deltaIrrCur.createView() },
          ],
        });
        const pass = encoder.beginComputePass({ label: `Atm.DirectIrradiance.${bi}` });
        pass.setPipeline(directIrrPipe);
        pass.setBindGroup(0, bg);
        pass.dispatchWorkgroups(wgIrrX, wgIrrY, 1);
        pass.end();
      }

      // 3) Single scattering -> deltaRayleighCur, deltaMieTex, scatteringNext, singleMieNext
      {
        const bg = device.createBindGroup({
          layout: singleScatPipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: batchAtmBuf } },
            { binding: 1, resource: { buffer: batchAccumBuf } },
            { binding: 2, resource: batchTransTex.createView() },
            { binding: 3, resource: scatteringCur.createView({ dimension: '3d' }) },
            { binding: 4, resource: singleMieCur.createView({ dimension: '3d' }) },
            { binding: 5, resource: linearSampler },
            { binding: 6, resource: deltaRayleighCur.createView({ dimension: '3d' }) },
            { binding: 7, resource: deltaMieTex.createView({ dimension: '3d' }) },
            { binding: 8, resource: scatteringNext.createView({ dimension: '3d' }) },
            { binding: 9, resource: singleMieNext.createView({ dimension: '3d' }) },
          ],
        });
        const pass = encoder.beginComputePass({ label: `Atm.SingleScattering.${bi}` });
        pass.setPipeline(singleScatPipe);
        pass.setBindGroup(0, bg);
        pass.dispatchWorkgroups(wgScatX, wgScatY, wgScatZ);
        pass.end();
        [scatteringCur, scatteringNext] = [scatteringNext, scatteringCur];
        [singleMieCur, singleMieNext] = [singleMieNext, singleMieCur];
      }

      // 4~6) Multiple scattering orders (2..scatteringOrders)
      for (let order = 2; order <= scatteringOrders; order++) {
        const ordBuf = makeUniformBuffer(`Atm.Order.${bi}.${order}`, new Uint32Array([order, 0, 0, 0]));
        const indirectAccumBuf = makeUniformBuffer(
          `Atm.IndirectAccum.${bi}.${order}`,
          packSpectralBatchUniform(b.luminanceFromRadiance, order, bi === 0 && order === 2, false),
        );

        // 4) Scattering density -> deltaScatDensityTex
        {
          const bg = device.createBindGroup({
            layout: scatDensityPipe.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: { buffer: batchAtmBuf } },
              { binding: 1, resource: { buffer: ordBuf } },
              { binding: 2, resource: batchTransTex.createView() },
              { binding: 3, resource: deltaRayleighCur.createView({ dimension: '3d' }) },
              { binding: 4, resource: deltaMieTex.createView({ dimension: '3d' }) },
              { binding: 5, resource: deltaIrrCur.createView() },
              { binding: 6, resource: linearSampler },
              { binding: 7, resource: deltaScatDensityTex.createView({ dimension: '3d' }) },
            ],
          });
          const pass = encoder.beginComputePass({ label: `Atm.ScatDensity.${bi}.${order}` });
          pass.setPipeline(scatDensityPipe);
          pass.setBindGroup(0, bg);
          pass.dispatchWorkgroups(wgScatX, wgScatY, wgScatZ);
          pass.end();
        }

        // 5) Indirect irradiance -> deltaIrrNext + irradianceNext (누적)
        {
          const bg = device.createBindGroup({
            layout: indirectIrrPipe.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: { buffer: batchAtmBuf } },
              { binding: 1, resource: { buffer: indirectAccumBuf } },
              { binding: 2, resource: deltaRayleighCur.createView({ dimension: '3d' }) },
              { binding: 3, resource: deltaMieTex.createView({ dimension: '3d' }) },
              { binding: 4, resource: irradianceCur.createView() },
              { binding: 5, resource: linearSampler },
              { binding: 6, resource: deltaIrrNext.createView() },
              { binding: 7, resource: irradianceNext.createView() },
            ],
          });
          const pass = encoder.beginComputePass({ label: `Atm.IndirectIrr.${bi}.${order}` });
          pass.setPipeline(indirectIrrPipe);
          pass.setBindGroup(0, bg);
          pass.dispatchWorkgroups(wgIrrX, wgIrrY, 1);
          pass.end();
        }
        [deltaIrrCur, deltaIrrNext] = [deltaIrrNext, deltaIrrCur];
        [irradianceCur, irradianceNext] = [irradianceNext, irradianceCur];

        // 6) Multiple scattering -> deltaRayleighNext + scatteringNext (누적)
        {
          const bg = device.createBindGroup({
            layout: multiScatPipe.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: { buffer: batchAtmBuf } },
              { binding: 1, resource: { buffer: batchAccumBuf } },
              { binding: 2, resource: batchTransTex.createView() },
              { binding: 3, resource: deltaScatDensityTex.createView({ dimension: '3d' }) },
              { binding: 4, resource: scatteringCur.createView({ dimension: '3d' }) },
              { binding: 5, resource: linearSampler },
              { binding: 6, resource: deltaRayleighNext.createView({ dimension: '3d' }) },
              { binding: 7, resource: scatteringNext.createView({ dimension: '3d' }) },
            ],
          });
          const pass = encoder.beginComputePass({ label: `Atm.MultiScat.${bi}.${order}` });
          pass.setPipeline(multiScatPipe);
          pass.setBindGroup(0, bg);
          pass.dispatchWorkgroups(wgScatX, wgScatY, wgScatZ);
          pass.end();
        }
        [deltaRayleighCur, deltaRayleighNext] = [deltaRayleighNext, deltaRayleighCur];
        [scatteringCur, scatteringNext] = [scatteringNext, scatteringCur];
      }

      device.queue.submit([encoder.finish()]);
      if (typeof device.queue.onSubmittedWorkDone === 'function') {
        await device.queue.onSubmittedWorkDone();
      }
    }

    // 분광 모드에서 effectiveTransmittance=false면 표준 3파장(680·550·440nm) 투과율 표를 최종 기록
    if (spectral && !effectiveTransmittance) {
      const encoder = device.createCommandEncoder({ label: 'ForeScape.AtmStdTransmittance' });
      const bg = device.createBindGroup({
        layout: transmittancePipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: atmParamsBuffer } },
          { binding: 1, resource: effTransCur.createView() },
        ],
      });
      const pass = encoder.beginComputePass({ label: 'Atm.Transmittance.Std' });
      pass.setPipeline(transmittancePipe);
      pass.setBindGroup(0, bg);
      pass.dispatchWorkgroups(wgTransX, wgTransY, 1);
      pass.end();
      device.queue.submit([encoder.finish()]);
      if (typeof device.queue.onSubmittedWorkDone === 'function') {
        await device.queue.onSubmittedWorkDone();
      }
    }

    const bakeMs = Math.round(performance.now() - t0);
    if (__DEV__) {
      console.log(
        `[WebGPU] Bruneton ${scatteringOrders}-order ${spectral ? '15w-spectral ' : ''}LUT Compute bake done in ${bakeMs}ms`,
      );
    }

    // 임시 텍스처·버퍼 정리 (최종 결과 4장만 유지)
    if (effTransNext) effTransNext.destroy();
    if (batchTransTex !== effTransCur) batchTransTex.destroy();
    singleMieNext.destroy();
    scatteringNext.destroy();
    irradianceNext.destroy();
    deltaRayleighCur.destroy();
    deltaRayleighNext.destroy();
    deltaMieTex.destroy();
    deltaScatDensityTex.destroy();
    deltaIrrCur.destroy();
    deltaIrrNext.destroy();
    for (const b of tempBuffers) b.destroy();

    return new WebGpuAtmosphereLut({
      transmittanceTex: effTransCur,
      scatteringTex: scatteringCur,
      singleMieTex: singleMieCur,
      irradianceTex: irradianceCur,
      linearSampler,
      atmParamsBuffer,
      device,
      lumBase: packed.slice(32, 40),
      bakeMs,
    });
  }

  /** 햇빛 · 하늘빛의 HDR 단위 배율(노출 기준, WebGpuSkyLight). */
  setLightScale(k: number): void {
    if (this.disposed) return;
    const v = new Float32Array(this.lumBase);
    for (const i of [0, 1, 2, 4, 5, 6]) v[i] *= k;
    this.device.queue.writeBuffer(this.atmParamsBuffer, 32 * 4, v);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    try { this.transmittanceTex.destroy(); } catch { /* ignore */ }
    try { this.scatteringTex.destroy(); } catch { /* ignore */ }
    try { this.singleMieTex.destroy(); } catch { /* ignore */ }
    try { this.irradianceTex.destroy(); } catch { /* ignore */ }
    try { this.atmParamsBuffer.destroy(); } catch { /* ignore */ }
  }
}
