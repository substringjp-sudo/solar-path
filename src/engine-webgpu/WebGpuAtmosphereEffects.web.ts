/**
 * WebGpuAtmosphereEffects.web.ts — Phase 3 볼류메트릭 구름 · 강수(비/눈) · HDR 후처리 · 장노출 누적 렌더러.
 *
 * - HDR 씬 렌더타깃(`rgba16float`)을 관리해 하늘·구름·지형·바다·건물·강수가 모두 선형 HDR 공간에서 물리 합성되도록 합니다.
 * - 후처리 패스(`postProcessPipeline`)에서 5-tap 블룸, 자동 노출, 섀도우 리프트, ACES 필름 톤매핑, sRGB 감마를 일괄 수행합니다.
 * - 장노출 누적 패스(`accumPipeline`)는 `accumTexA ↔ accumTexB` 핑퐁으로 평균 노출 및 별 궤적(Lighten)을 GPU에서 직접 합성합니다.
 */
import { columnTau } from '../engine/volumetric/cloudBeam';
import type { GroundBounce } from '../engine/volumetric/groundBounce';
import { HAZE_FLOATS, writeHaze, type WebGpuHaze } from './WebGpuHaze.web';
import { AIR_REGION_FLOATS, writeAirRegion } from './shaders/airRegion.wgsl';
import { CLOUD_DIFFUSE_3D_APP } from '../engine/volumetric/customCloudLight';
import { TONE_CHROMA_ON } from '../engine/volumetric/skyLight';
import { TONE_MAP } from './shaders/cloudWeather.generated';
import { LONG_EXPOSURE_ACCUM_WGSL, POST_PROCESS_WGSL } from './shaders/postProcess.wgsl';
import { PRECIPITATION_WGSL } from './shaders/precipitation.wgsl';
import { CLOUD_COMPOSITE_WGSL, CLOUD_SHADOW_N, VOLUMETRIC_CLOUDS_WGSL } from './shaders/volumetricClouds.wgsl';
import { WebGpuCloudDist } from './WebGpuCloudDist.web';
import { createCloudNoise3d, type CloudNoise3dResources } from './WebGpuCloudNoise3d.web';
import { cloudNoiseTileData, WEBGPU_CLOUD_LANES } from './WebGpuCloudWeather.web';
import { createRenderPipelineAsyncSafe } from './webgpuPipelineAsync.web';
import { uploadR16f3d, uploadRgba8Mipped } from './webgpuUpload.web';
import type { WebGpuAtmosphereLut } from './WebGpuAtmosphereLut.web';
import {
  GPU_BUFFER_USAGE,
  GPU_SHADER_STAGE,
  GPU_TEXTURE_USAGE,
  type MinimalGPUBuffer,
  type MinimalGPUCommandEncoder,
  type MinimalGPUDevice,
  type MinimalGPURenderPassEncoder,
  type MinimalGPUTexture,
  type WebGpuCloudLane,
  type WebGpuCloudWeatherData,
  type WebGpuDemPatchData,
} from './webgpuTypes';

// CloudUniforms: 9 x vec4<f32> + lowLane(6 x vec4) + 중·상층 3개 x 6 x vec4<f32> + 채우기 덱 4 x vec4 = 148 floats
const CLOUD_HEADER_FLOATS = 36;
const CLOUD_LANE_FLOATS = 28;
const CLOUD_LOW_LANE_OFFSET = CLOUD_HEADER_FLOATS;
const CLOUD_LANES_OFFSET = CLOUD_HEADER_FLOATS + CLOUD_LANE_FLOATS;
const CLOUD_WAVE_OFFSET = CLOUD_LANES_OFFSET + WEBGPU_CLOUD_LANES * CLOUD_LANE_FLOATS;
const CLOUD_AIR_OFFSET = CLOUD_WAVE_OFFSET + 20;
const CLOUD_GROUND_OFFSET = CLOUD_AIR_OFFSET + AIR_REGION_FLOATS;
const CLOUD_HAZE_OFFSET = CLOUD_GROUND_OFFSET + 36;
const CLOUD_UNIFORM_FLOATS = CLOUD_HAZE_OFFSET + HAZE_FLOATS;
/** 구름 분포가 처음 도착했을 때 서서히 나타나는 시간(초) */
const CLOUD_FADE_IN_SEC = 1.5;
// PrecipUniforms: 3 x vec4<f32> = 12 floats = 48 bytes
const PRECIP_UNIFORM_FLOATS = 12;
// PostUniforms: 2 x vec4<f32> = 8 floats = 32 bytes
const POST_UNIFORM_FLOATS = 8;
// AccumUniforms: 1 x vec4<f32> = 4 floats = 16 bytes
const ACCUM_UNIFORM_FLOATS = 4;

/** 땅 그림자용 기둥 두께 — 앱의 farTauV(volumetricSceneWeather.applyFar2DState)와 같은 식 */
const groundTauOf = (L: { sigmaPerKm: number; baseKm: number; topKm: number }) => Math.min(8, columnTau(L.sigmaPerKm, L.topKm - L.baseKm));
/** 그림자 지도를 다시 그리는 간격(초) — 구름이 지도 한 칸(약 23 m)을 가는 데 1초 넘게 걸림 */
const SHADOW_EVERY_SEC = 0.5;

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
  /** 구름 표시가 꺼져 있으면 중·상층도 그리지 않음 */
  showLanes: boolean;
  highQuality: boolean;
  lowAltKm: number;
  timeSec: number;
  /** 장면 시각(ms) — 중·상층이 바람에 밀려간 거리를 정함 */
  dateMs: number;
  viewportHeight: number;
  windU: number;
  windV: number;
  urbanGlow: number;
  hazeExt: number;
  haze: WebGpuHaze;
  /** 구름 밑 공기 그늘 · 그 공기에 남는 하늘빛 몫(앱 cloudAirShade · cloudSkyT) */
  airShade: number;
  cloudSkyT: number;
  airRegion: readonly number[] | null;
  /** 구름 아래 땅의 반사율 */
  ground: GroundBounce;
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
  /** 측광 전 화면 노출(WebGpuSkyLight) */
  exposure: number;
  /** 측광 배율 1×1 */
  gainView: unknown;
  toneChroma: boolean;
  shadowLift: number;
  bloomStrength: number;
  /** 망원 리포커스 블러 강도 (0..1) */
  focusBlur?: number;
  dpr?: number;
  width: number;
  height: number;
}

export class WebGpuAtmosphereEffects {
  private readonly device: MinimalGPUDevice;
  private readonly atmLut: WebGpuAtmosphereLut;

  private readonly cloudBindGroupLayout: unknown;
  private cloudPipeline: { getBindGroupLayout: (index: number) => unknown } | null = null;
  private cloudCompositePipeline: { getBindGroupLayout: (index: number) => unknown } | null = null;
  private shadowPipeline: { getBindGroupLayout: (index: number) => unknown } | null = null;
  private readonly shadowTex: MinimalGPUTexture;
  readonly cloudShadowView: unknown;
  private shadowSig: unknown[] = [];
  private readonly cloudUniformBuffer: MinimalGPUBuffer;
  private readonly cloudNoiseTex: MinimalGPUTexture;
  private readonly cloudNoiseView: unknown;
  private readonly cloudNoise3d: CloudNoise3dResources;
  private readonly cloudRepeatSampler: unknown;
  private readonly cloudDist: WebGpuCloudDist;
  private cloudMapView: unknown = null;
  private cloudWaveTex: MinimalGPUTexture;
  private cloudWaveView: unknown;
  private cloudWeather: WebGpuCloudWeatherData | null = null;
  private cloudWeatherSinceSec = -1;
  private cloudBindGroup: unknown = null;
  private cloudHalfTex: MinimalGPUTexture | null = null;
  private cloudHalfView: unknown = null;
  private cloudCompositeBindGroup: unknown = null;
  private cloudHalfWidth = 0;
  private cloudHalfHeight = 0;
  private readonly cloudData = new Float32Array(CLOUD_UNIFORM_FLOATS);

  private precipPipeline: unknown = null;
  private precipCompileStarted = false;
  private readonly precipUniformBuffer: MinimalGPUBuffer;
  private precipBindGroup: unknown = null;
  private readonly precipData = new Float32Array(PRECIP_UNIFORM_FLOATS);

  private readonly postPipeline: { getBindGroupLayout: (index: number) => unknown };
  private readonly postUniformBuffer: MinimalGPUBuffer;
  private readonly postData = new Float32Array(POST_UNIFORM_FLOATS);
  private readonly toneData = new Float32Array(TONE_MAP.count * 4);
  private postBindGroup: unknown = null;
  private postBgHdrView: unknown = null;
  private postBgGainView: unknown = null;

  private accumPipeline: { getBindGroupLayout: (index: number) => unknown } | null = null;
  private accumPipelinePromise: Promise<{ getBindGroupLayout: (index: number) => unknown }> | null = null;
  private readonly accumUniformBuffer: MinimalGPUBuffer;
  private readonly accumData = new Float32Array(ACCUM_UNIFORM_FLOATS);

  private sceneHdrTex: MinimalGPUTexture | null = null;
  private sceneHdrView: unknown = null;
  private readonly toneBuffer: MinimalGPUBuffer;

  private accumTexA: MinimalGPUTexture | null = null;
  private accumTexB: MinimalGPUTexture | null = null;
  private accumViewA: unknown = null;
  private accumViewB: unknown = null;
  private accumWidth = 0;
  private accumHeight = 0;

  private hdrWidth = 0;
  private hdrHeight = 0;
  private disposed = false;

  static async create(
    device: MinimalGPUDevice,
    swapchainFormat: string,
    atmLut: WebGpuAtmosphereLut,
  ): Promise<WebGpuAtmosphereEffects> {
    const postModule = device.createShaderModule({
      label: 'ForeScape.PostProcessWGSL',
      code: POST_PROCESS_WGSL,
    });
    const postPipeline = (await createRenderPipelineAsyncSafe(device, {
      label: 'ForeScape.PostProcessPipeline',
      layout: 'auto',
      vertex: { module: postModule, entryPoint: 'vsMain' },
      fragment: {
        module: postModule,
        entryPoint: 'fsMain',
        targets: [{ format: swapchainFormat }],
      },
      primitive: { topology: 'triangle-list' },
    })) as { getBindGroupLayout: (index: number) => unknown };
    return new WebGpuAtmosphereEffects(device, atmLut, postPipeline);
  }

  private constructor(
    device: MinimalGPUDevice,
    atmLut: WebGpuAtmosphereLut,
    postPipeline: { getBindGroupLayout: (index: number) => unknown },
  ) {
    this.device = device;
    this.atmLut = atmLut;
    this.postPipeline = postPipeline;

    // 1) 3층 볼류메트릭 구름 반해상도 파이프라인 (명시적 BindGroupLayout · 백그라운드 비동기 병렬 컴파일)
    const cloudModule = device.createShaderModule({
      label: 'ForeScape.VolumetricCloudsWGSL',
      code: VOLUMETRIC_CLOUDS_WGSL,
    });
    this.cloudUniformBuffer = device.createBuffer({
      label: 'ForeScape.CloudUniforms',
      size: CLOUD_UNIFORM_FLOATS * 4,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });
    const fragStage = GPU_SHADER_STAGE.FRAGMENT;
    this.cloudBindGroupLayout = device.createBindGroupLayout({
      label: 'ForeScape.CloudBGL',
      entries: [
        { binding: 0, visibility: fragStage, buffer: { type: 'uniform' } },
        { binding: 1, visibility: fragStage, buffer: { type: 'uniform' } },
        { binding: 2, visibility: fragStage, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 3, visibility: fragStage, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 4, visibility: fragStage, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 5, visibility: fragStage, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 6, visibility: fragStage, sampler: { type: 'filtering' } },
        { binding: 7, visibility: fragStage, buffer: { type: 'uniform' } },
        { binding: 8, visibility: fragStage, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 9, visibility: fragStage, sampler: { type: 'filtering' } },
        { binding: 10, visibility: fragStage, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 11, visibility: fragStage, sampler: { type: 'filtering' } },
        { binding: 12, visibility: fragStage, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 13, visibility: fragStage, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 14, visibility: fragStage, sampler: { type: 'filtering' } },
      ],
    });
    const cloudPipelineLayout = device.createPipelineLayout({
      label: 'ForeScape.CloudPipelineLayout',
      bindGroupLayouts: [this.cloudBindGroupLayout],
    });
    void createRenderPipelineAsyncSafe(device, {
      label: 'ForeScape.VolumetricCloudsPipeline',
      layout: cloudPipelineLayout,
      vertex: { module: cloudModule, entryPoint: 'vsMain' },
      fragment: {
        module: cloudModule,
        entryPoint: 'fsMain',
        targets: [{ format: 'rgba16float' }],
      },
      primitive: { topology: 'triangle-list' },
    }).then((p) => {
      if (!this.disposed) this.cloudPipeline = p as { getBindGroupLayout: (index: number) => unknown };
    });
    void createRenderPipelineAsyncSafe(device, {
      label: 'ForeScape.CloudShadowPipeline',
      layout: cloudPipelineLayout,
      vertex: { module: cloudModule, entryPoint: 'vsMain' },
      fragment: { module: cloudModule, entryPoint: 'fsShadow', targets: [{ format: 'rgba8unorm' }] },
      primitive: { topology: 'triangle-list' },
    }).then((p) => {
      if (!this.disposed) {
        this.shadowPipeline = p as { getBindGroupLayout: (index: number) => unknown };
        this.shadowSig = [];
      }
    });
    this.shadowTex = device.createTexture({
      label: 'ForeScape.CloudShadow', size: [CLOUD_SHADOW_N, CLOUD_SHADOW_N, 1], format: 'rgba8unorm',
      usage: GPU_TEXTURE_USAGE.RENDER_ATTACHMENT | GPU_TEXTURE_USAGE.TEXTURE_BINDING,
    });
    this.cloudShadowView = this.shadowTex.createView();

    const cloudCompositeModule = device.createShaderModule({
      label: 'ForeScape.CloudCompositeWGSL',
      code: CLOUD_COMPOSITE_WGSL,
    });
    void createRenderPipelineAsyncSafe(device, {
      label: 'ForeScape.CloudCompositePipeline',
      layout: 'auto',
      vertex: { module: cloudCompositeModule, entryPoint: 'vsMain' },
      fragment: {
        module: cloudCompositeModule,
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
    }).then((p) => {
      if (this.disposed) return;
      this.cloudCompositePipeline = p as { getBindGroupLayout: (index: number) => unknown };
      if (this.cloudHalfView) {
        this.cloudCompositeBindGroup = this.device.createBindGroup({
          label: 'ForeScape.CloudCompositeBindGroup',
          layout: this.cloudCompositePipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: this.cloudHalfView },
            { binding: 1, resource: this.atmLut.linearSampler },
          ],
        });
      }
    });
    const noise = cloudNoiseTileData();
    this.cloudNoiseTex = uploadRgba8Mipped(device, noise.rgba, noise.size, 'ForeScape.CloudNoiseTile');
    this.cloudNoiseView = this.cloudNoiseTex.createView();
    this.cloudNoise3d = createCloudNoise3d(device);
    this.cloudWaveTex = uploadR16f3d(device, new Uint16Array(1), 1, 1, 'ForeScape.CloudWavePlaceholder');
    this.cloudWaveView = this.cloudWaveTex.createView();
    this.cloudRepeatSampler = device.createSampler({
      label: 'ForeScape.CloudRepeatSampler',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
    });
    this.cloudDist = new WebGpuCloudDist(device, this.cloudNoiseView, this.cloudRepeatSampler);

    // 2) 강수(비/눈) · 장노출 누적 버퍼만 선할당, 파이프라인은 필요 시 지연 비동기 컴파일
    this.precipUniformBuffer = device.createBuffer({
      label: 'ForeScape.PrecipUniforms',
      size: PRECIP_UNIFORM_FLOATS * 4,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });
    this.postUniformBuffer = device.createBuffer({
      label: 'ForeScape.PostUniforms',
      size: POST_UNIFORM_FLOATS * 4,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });
    this.toneBuffer = device.createBuffer({ label: 'ForeScape.ToneUniforms', size: TONE_MAP.count * 16, usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST });
    this.accumUniformBuffer = device.createBuffer({
      label: 'ForeScape.AccumUniforms',
      size: ACCUM_UNIFORM_FLOATS * 4,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });
  }

  private ensurePrecipPipeline(): void {
    if (this.precipCompileStarted || this.disposed) return;
    this.precipCompileStarted = true;
    const precipModule = this.device.createShaderModule({
      label: 'ForeScape.PrecipitationWGSL',
      code: PRECIPITATION_WGSL,
    });
    void createRenderPipelineAsyncSafe(this.device, {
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
    }).then((pRaw) => {
      if (this.disposed) return;
      const p = pRaw as { getBindGroupLayout: (index: number) => unknown };
      this.precipPipeline = p;
      this.precipBindGroup = this.device.createBindGroup({
        label: 'ForeScape.PrecipBindGroup',
        layout: p.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.atmLut.atmParamsBuffer } },
          { binding: 1, resource: { buffer: this.precipUniformBuffer } },
          { binding: 2, resource: this.atmLut.transmittanceView },
          { binding: 3, resource: this.atmLut.irradianceView },
          { binding: 4, resource: this.atmLut.linearSampler },
        ],
      });
    });
  }

  async ensureAccumPipeline(): Promise<void> {
    if (this.accumPipeline || this.disposed) return;
    if (!this.accumPipelinePromise) {
      const accumModule = this.device.createShaderModule({
        label: 'ForeScape.LongExposureAccumWGSL',
        code: LONG_EXPOSURE_ACCUM_WGSL,
      });
      this.accumPipelinePromise = createRenderPipelineAsyncSafe(this.device, {
        label: 'ForeScape.LongExposureAccumPipeline',
        layout: 'auto',
        vertex: { module: accumModule, entryPoint: 'vsMain' },
        fragment: {
          module: accumModule,
          entryPoint: 'fsMain',
          targets: [{ format: 'rgba16float' }],
        },
        primitive: { topology: 'triangle-list' },
      }).then((p) => {
        const pipe = p as { getBindGroupLayout: (index: number) => unknown };
        if (!this.disposed) this.accumPipeline = pipe;
        return pipe;
      });
    }
    await this.accumPipelinePromise;
  }

  private makeCloudBindGroup(): unknown {
    return this.device.createBindGroup({
      label: 'ForeScape.CloudBindGroup',
      layout: this.cloudBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.atmLut.atmParamsBuffer } },
        { binding: 1, resource: { buffer: this.cloudUniformBuffer } },
        { binding: 2, resource: this.atmLut.transmittanceView },
        { binding: 3, resource: this.atmLut.scatteringView },
        { binding: 4, resource: this.atmLut.singleMieView },
        { binding: 5, resource: this.atmLut.irradianceView },
        { binding: 6, resource: this.atmLut.linearSampler },
        { binding: 7, resource: { buffer: this.cloudDist.readBuffer } },
        { binding: 8, resource: this.cloudNoiseView },
        { binding: 9, resource: this.cloudRepeatSampler },
        { binding: 10, resource: this.cloudMapView ?? this.cloudNoiseView },
        { binding: 11, resource: this.cloudDist.mapSampler },
        { binding: 12, resource: this.cloudWaveView },
        { binding: 13, resource: this.cloudNoise3d.view },
        { binding: 14, resource: this.cloudNoise3d.sampler },
      ],
    });
  }

  /** 중·상층 구름 분포를 바꿉니다. 같은 무늬(key)면 층 값만 갱신합니다. */
  setCloudWeather(next: WebGpuCloudWeatherData | null): void {
    if (this.disposed) return;
    const prev = this.cloudWeather;
    this.cloudWeather = next;
    this.cloudDist.setWeather(next);
    if (!next) {
      this.cloudWeatherSinceSec = -1;
      return;
    }
    if (next.wave && prev?.wave?.key !== next.wave.key) {
      const oldWave = this.cloudWaveTex;
      this.cloudWaveTex = uploadR16f3d(this.device, next.wave.half16, next.wave.n, next.wave.nz, 'ForeScape.CloudWaveField');
      this.cloudWaveView = this.cloudWaveTex.createView();
      this.cloudBindGroup = null;
      try { oldWave.destroy(); } catch { /* ignore */ }
    }
  }

  /** 넓은 운량 장이 산을 넘는 바람을 보게 함(먼 지형 조각). */
  setCloudDem(far: WebGpuDemPatchData | null): void {
    if (!this.disposed) this.cloudDist.setDem(far);
  }

  /** 진단: 지금 읽는 분포 지도. */
  debugCloudMap() { return this.cloudDist.debugMap(); }

  private writeOneLane(d: Float32Array, o: number, L: WebGpuCloudLane, hours: number): void {
    const [wu, wv] = L.windKmh;
    const speed = Math.hypot(wu, wv);
    // 결 · 깎기 무늬가 구름과 함께 밀리도록(setGenusDrift 와 같은 부호)
    const kE = -(wu * hours + L.driftKm[0]);
    const kN = -(wv * hours + L.driftKm[1]);
    d.set([L.baseKm, L.topKm, L.sigmaPerKm, L.channel], o);
    d.set([L.ice, L.mode, L.edge, L.densPow], o + 4);
    d.set([L.envBase, L.envTop, L.floor, L.wisp], o + 8);
    d.set(L.profile, o + 12);
    d.set([speed > 0.1 ? wu / speed : 0, speed > 0.1 ? wv / speed : 1, kE, kN], o + 16);
    d.set([L.cellAmp, L.cellLamKm, L.erode, L.carve], o + 20);
    d.set([L.ao, L.beamT, groundTauOf(L), 0], o + 24);
  }

  /** 층 값 → 유니폼. 저층 활성 여부와 중·상층 수를 돌려줍니다. */
  private writeCloudLanes(d: Float32Array, dateMs: number, mapReady: boolean): { midHighCount: number; hasLowLane: boolean; hasWave: boolean } {
    const wx = this.cloudWeather;
    const lanes = (mapReady && wx?.lanes) || [];
    const hours = wx ? (dateMs - wx.sceneMs) / 3_600_000 : 0;

    let hasLowLane = false;
    let midHighCount = 0;
    for (let i = 0; i < lanes.length; i++) {
      const L = lanes[i];
      if (L.band === 'low') {
        if (!hasLowLane) {
          this.writeOneLane(d, CLOUD_LOW_LANE_OFFSET, L, hours);
          hasLowLane = true;
        }
        continue;
      }
      if (midHighCount >= WEBGPU_CLOUD_LANES) continue;
      this.writeOneLane(d, CLOUD_LANES_OFFSET + midHighCount * CLOUD_LANE_FLOATS, L, hours);
      midHighCount++;
    }
    const W = wx?.wave ?? null;
    if (W) {
      const kE = -(W.windKmh[0] * hours + W.driftKm[0]);
      const kN = -(W.windKmh[1] * hours + W.driftKm[1]);
      const spanM = 2 * W.halfM;
      const wrapM = (km: number) => km * 1000 - Math.floor((km * 1000) / spanM) * spanM;
      const dist = Math.hypot(kE, kN);
      d.set([W.baseKm, W.topKm, W.sigmaPerKm, 1], CLOUD_WAVE_OFFSET);
      d.set([spanM, W.profBaseM, Math.max(1, W.profThickM), dist], CLOUD_WAVE_OFFSET + 4);
      d.set([W.tau, W.chi, W.edge, Math.max(0, Math.min(1, W.cover))], CLOUD_WAVE_OFFSET + 8);
      d.set([wrapM(kE), wrapM(kN), dist > 1e-3 ? kE / dist : 1, dist > 1e-3 ? kN / dist : 0], CLOUD_WAVE_OFFSET + 12);
      const waveGroundTau = wx?.waveTau != null && Number.isFinite(wx.waveTau) ? Math.min(8, wx.waveTau) : groundTauOf(W);
      d.set([W.ao, W.beamT, waveGroundTau, 0], CLOUD_WAVE_OFFSET + 16);
    } else d[CLOUD_WAVE_OFFSET + 3] = 0;
    return { midHighCount, hasLowLane, hasWave: Boolean(W) };
  }

  private ensureCloudHalfTarget(width: number, height: number, cloudScale = 1.0): void {
    const halfW = Math.max(1, Math.floor(width * cloudScale));
    const halfH = Math.max(1, Math.floor(height * cloudScale));
    if (this.cloudHalfTex && halfW === this.cloudHalfWidth && halfH === this.cloudHalfHeight) {
      return;
    }
    if (this.cloudHalfTex) {
      try { this.cloudHalfTex.destroy(); } catch { /* ignore */ }
    }
    this.cloudHalfTex = this.device.createTexture({
      label: 'ForeScape.CloudHalfRgba16F',
      size: [halfW, halfH, 1],
      format: 'rgba16float',
      usage: GPU_TEXTURE_USAGE.RENDER_ATTACHMENT | GPU_TEXTURE_USAGE.TEXTURE_BINDING,
    });
    this.cloudHalfView = this.cloudHalfTex.createView();
    this.cloudHalfWidth = halfW;
    this.cloudHalfHeight = halfH;
    this.cloudCompositeBindGroup = this.cloudCompositePipeline
      ? this.device.createBindGroup({
          label: 'ForeScape.CloudCompositeBindGroup',
          layout: this.cloudCompositePipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: this.cloudHalfView },
            { binding: 1, resource: this.atmLut.linearSampler },
          ],
        })
      : null;
  }

  ensureSceneHdrTarget(width: number, height: number, cloudScale = 1.0): unknown {
    this.ensureCloudHalfTarget(width, height, cloudScale);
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
    this.postBindGroup = null;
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

  /** 땅에 지는 구름 그림자 지도(눈에서 65 km). 구름이 없으면 비움(값 없음 → 읽는 쪽이 평균 그늘을 씀). */
  private encodeCloudShadow(encoder: MinimalGPUCommandEncoder, p: CloudFrameParams, on: boolean): void {
    const now = performance.now() / 1000;
    const same = (a: number, b: number, eps: number) => Math.abs(a - b) <= eps;
    const [x, y, z, eye, date, wx, map, at, was] = this.shadowSig as [number, number, number, number, number, unknown, unknown, number, boolean];
    if (was === on && (!on || (wx === this.cloudWeather && map === this.cloudMapView && same(x, p.sunDir[0], 1e-3) && same(y, p.sunDir[1], 1e-3) && same(z, p.sunDir[2], 1e-3)
      && same(eye, p.eyeAltitudeKm, 0.005) && same(date, p.dateMs, 60_000) && now - at < SHADOW_EVERY_SEC))) return;
    this.shadowSig = [...p.sunDir, p.eyeAltitudeKm, p.dateMs, this.cloudWeather, this.cloudMapView, now, on];
    const pass = encoder.beginRenderPass({
      label: 'ForeScape.CloudShadowPass',
      colorAttachments: [{ view: this.cloudShadowView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 1, g: 0, b: 0, a: 1 } }],
    });
    if (on && this.cloudBindGroup && this.shadowPipeline) {
      pass.setPipeline(this.shadowPipeline);
      pass.setBindGroup(0, this.cloudBindGroup);
      pass.draw(3, 1, 0, 0);
    }
    pass.end();
  }

  encodeCloudHalfPass(encoder: MinimalGPUCommandEncoder, p: CloudFrameParams): boolean {
    if (this.disposed || !this.cloudHalfView || !this.cloudPipeline || !this.cloudNoise3d.isReady()) return false;
    const d = this.cloudData;
    const pixelAngle = (2 * Math.atan(p.tanHalfFovY)) / Math.max(1, this.cloudHalfHeight); // 앱의 uPixelAngle 과 같은 식
    const map = p.showLanes && Number.isFinite(p.dateMs) ? this.cloudDist.encode(encoder, p.dateMs, pixelAngle) : null;
    if (map && map !== this.cloudMapView) { this.cloudMapView = map; this.cloudBindGroup = null; }
    this.cloudBindGroup ??= this.makeCloudBindGroup();
    const { midHighCount, hasLowLane, hasWave } = p.showLanes
      ? this.writeCloudLanes(d, p.dateMs, map !== null)
      : { midHighCount: 0, hasLowLane: false, hasWave: false };
    // 공통 층 목록이 도착한 뒤에는 목록에 없는 저층을 따로 그리지 않음(도착 전 잠깐만 운량으로 만든 임시 저층).
    const lowCover = p.showLanes && this.cloudWeather ? 0 : p.lowCover;
    if (lowCover < 0.005 && !hasLowLane && !hasWave && midHighCount === 0) {
      this.encodeCloudShadow(encoder, p, false);
      return false;
    }
    if ((midHighCount > 0 || hasLowLane || hasWave) && this.cloudWeatherSinceSec < 0) this.cloudWeatherSinceSec = p.timeSec;
    const fade = this.cloudWeatherSinceSec >= 0
      ? Math.max(0, Math.min(1, (p.timeSec - this.cloudWeatherSinceSec) / CLOUD_FADE_IN_SEC))
      : 0;

    d[0] = p.camRight[0]; d[1] = p.camRight[1]; d[2] = p.camRight[2]; d[3] = p.aspect;
    d[4] = p.camUp[0]; d[5] = p.camUp[1]; d[6] = p.camUp[2]; d[7] = p.tanHalfFovY;
    d[8] = p.camFwd[0]; d[9] = p.camFwd[1]; d[10] = p.camFwd[2]; d[11] = p.eyeAltitudeKm;
    d[12] = p.sunDir[0]; d[13] = p.sunDir[1]; d[14] = p.sunDir[2]; d[15] = p.sunAltRad;
    d[16] = p.moonDir[0]; d[17] = p.moonDir[1]; d[18] = p.moonDir[2]; d[19] = p.moonFraction;
    d[20] = lowCover; d[21] = p.cloudSkyT; d[22] = 0; d[23] = p.highQuality ? 1 : 0;
    d[24] = p.lowAltKm; d[25] = fade; d[26] = p.airShade; d[27] = p.timeSec;
    d[28] = p.windU; d[29] = p.windV; d[30] = midHighCount; d[31] = pixelAngle;
    d[32] = CLOUD_DIFFUSE_3D_APP; d[33] = hasLowLane ? 1 : 0; d[34] = p.urbanGlow; d[35] = p.hazeExt;

    writeAirRegion(d, CLOUD_AIR_OFFSET, p.airRegion);
    d[CLOUD_GROUND_OFFSET] = p.ground.a0; d.set(p.ground.q, CLOUD_GROUND_OFFSET + 4);
    writeHaze(d, CLOUD_HAZE_OFFSET, p.haze);
    this.device.queue.writeBuffer(this.cloudUniformBuffer, 0, this.cloudData);
    this.encodeCloudShadow(encoder, p, hasLowLane || hasWave || midHighCount > 0);
    const pass = encoder.beginRenderPass({
      label: 'ForeScape.CloudHalfPass',
      colorAttachments: [
        {
          view: this.cloudHalfView,
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        },
      ],
    });
    pass.setPipeline(this.cloudPipeline);
    pass.setBindGroup(0, this.cloudBindGroup);
    pass.draw(3, 1, 0, 0);
    pass.end();
    return true;
  }

  encodeCloudComposite(pass: MinimalGPURenderPassEncoder): void {
    if (this.disposed || !this.cloudCompositePipeline || !this.cloudCompositeBindGroup) return;
    pass.setPipeline(this.cloudCompositePipeline);
    pass.setBindGroup(0, this.cloudCompositeBindGroup);
    pass.draw(3, 1, 0, 0);
  }

  getCloudHalfView(): unknown | null {
    return this.disposed ? null : this.cloudHalfView;
  }

  encodePrecipitation(pass: MinimalGPURenderPassEncoder, p: PrecipFrameParams): void {
    if (this.disposed || p.precipIntensity <= 0.005) return;
    if (!this.precipPipeline || !this.precipBindGroup) {
      this.ensurePrecipPipeline();
      return;
    }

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
    overrideCurrView?: unknown,
  ): void {
    const currView = overrideCurrView ?? this.sceneHdrView;
    if (this.disposed || !currView || !this.accumPipeline) return;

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
        { binding: 2, resource: currView },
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
    const hdrView = overrideHdrView ?? this.sceneHdrView;
    if (this.disposed || !hdrView) return;

    this.postData[0] = p.exposure;
    this.postData[1] = Math.max(0, Math.min(1, p.focusBlur ?? 0));
    this.postData[2] = p.shadowLift;
    this.postData[3] = p.bloomStrength;
    this.postData[4] = 1 / Math.max(1, p.width);
    this.postData[5] = 1 / Math.max(1, p.height);
    this.postData[6] = Math.max(1, p.dpr ?? 1);
    this.postData[7] = 0;
    this.device.queue.writeBuffer(this.postUniformBuffer, 0, this.postData);

    const tone = this.toneData;
    tone.fill(0);
    tone[TONE_MAP.uniforms.uToneChroma[0] * 4] = p.toneChroma ? TONE_CHROMA_ON : 0;
    tone[TONE_MAP.uniforms.uToneSunAlt[0] * 4] = (p.sunAltRad * 180) / Math.PI;
    this.device.queue.writeBuffer(this.toneBuffer, 0, tone);

    if (!this.postBindGroup || this.postBgHdrView !== hdrView || this.postBgGainView !== p.gainView) {
      this.postBgHdrView = hdrView;
      this.postBgGainView = p.gainView;
      this.postBindGroup = this.device.createBindGroup({
        label: 'ForeScape.PostBindGroup',
        layout: this.postPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.postUniformBuffer } },
          { binding: 1, resource: hdrView },
          { binding: 2, resource: this.atmLut.linearSampler },
          { binding: 3, resource: { buffer: this.toneBuffer } },
          { binding: 4, resource: p.gainView },
        ],
      });
    }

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
    pass.setBindGroup(0, this.postBindGroup);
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
    if (this.cloudHalfTex) {
      try { this.cloudHalfTex.destroy(); } catch { /* ignore */ }
      this.cloudHalfTex = null;
      this.cloudHalfView = null;
      this.cloudCompositeBindGroup = null;
      this.cloudHalfWidth = 0;
      this.cloudHalfHeight = 0;
    }
    this.cloudDist.dispose();
    try { this.shadowTex.destroy(); } catch { /* ignore */ }
    try { this.cloudWaveTex.destroy(); } catch { /* ignore */ }
    try { this.cloudNoiseTex.destroy(); } catch { /* ignore */ }
    try { this.cloudNoise3d.tex.destroy(); } catch { /* ignore */ }
    try { this.cloudUniformBuffer.destroy(); } catch { /* ignore */ }
    try { this.precipUniformBuffer.destroy(); } catch { /* ignore */ }
    try { this.toneBuffer.destroy(); } catch { /* ignore */ }
    try { this.postUniformBuffer.destroy(); } catch { /* ignore */ }
    try { this.accumUniformBuffer.destroy(); } catch { /* ignore */ }
  }
}
