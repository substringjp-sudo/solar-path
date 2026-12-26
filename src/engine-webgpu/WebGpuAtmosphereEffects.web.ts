/**
 * WebGpuAtmosphereEffects.web.ts — Phase 3 볼류메트릭 구름 · 강수(비/눈) · HDR 후처리 · 장노출 누적 렌더러.
 *
 * - HDR 씬 렌더타깃(`rgba16float`)을 관리해 하늘·구름·지형·바다·건물·강수가 모두 선형 HDR 공간에서 물리 합성되도록 합니다.
 * - 후처리 패스(`postProcessPipeline`)에서 5-tap 블룸, 자동 노출, 섀도우 리프트, ACES 필름 톤매핑, sRGB 감마를 일괄 수행합니다.
 * - 장노출 누적 패스(`accumPipeline`)는 `accumTexA ↔ accumTexB` 핑퐁으로 평균 노출 및 별 궤적(Lighten)을 GPU에서 직접 합성합니다.
 */
import { deckWeight } from '../engine/volumetric/cloudGenusShaders';
import { LONG_EXPOSURE_ACCUM_WGSL, POST_PROCESS_WGSL } from './shaders/postProcess.wgsl';
import { PRECIPITATION_WGSL } from './shaders/precipitation.wgsl';
import { macroThresholdTable } from '../engine/volumetric/macroShader';
import { CLOUD_COMPOSITE_WGSL, VOLUMETRIC_CLOUDS_WGSL } from './shaders/volumetricClouds.wgsl';
import { cloudNoiseTileData, WEBGPU_CLOUD_LANES } from './WebGpuCloudWeather.web';
import { uploadR16f3d, uploadRgba8Mipped } from './webgpuUpload.web';
import type { WebGpuAtmosphereLut } from './WebGpuAtmosphereLut.web';
import {
  GPU_BUFFER_USAGE,
  GPU_TEXTURE_USAGE,
  type MinimalGPUBuffer,
  type MinimalGPUCommandEncoder,
  type MinimalGPUDevice,
  type MinimalGPURenderPassEncoder,
  type MinimalGPUTexture,
  type WebGpuCloudLane,
  type WebGpuCloudWeatherData,
} from './webgpuTypes';

// CloudUniforms: 10 x vec4<f32> + lowLane(8 x vec4) + 중·상층 3개 x 8 x vec4<f32> + 채우기 덱 4 x vec4 = 184 floats
const CLOUD_HEADER_FLOATS = 40;
const CLOUD_LANE_FLOATS = 32;
const CLOUD_LOW_LANE_OFFSET = CLOUD_HEADER_FLOATS;
const CLOUD_LANES_OFFSET = CLOUD_HEADER_FLOATS + CLOUD_LANE_FLOATS;
const CLOUD_WAVE_OFFSET = CLOUD_LANES_OFFSET + WEBGPU_CLOUD_LANES * CLOUD_LANE_FLOATS;
const CLOUD_UNIFORM_FLOATS = CLOUD_WAVE_OFFSET + 16;
/** 구름 분포가 처음 도착했을 때 서서히 나타나는 시간(초) */
const CLOUD_FADE_IN_SEC = 1.5;
/** 무늬 생애 2-phase crossfade 주기(초) — cloudFlowShader.ts GENUS_LIFE_SEC 와 맞춤 */
const CLOUD_LIFE_SEC = 2400;
const CYCLE_WRAP_SEC = 30 * 86400;
const LANE_CYCLE_AMP: Record<string, number> = {
  cu: 0.85, cg: 0.85, cb: 0.7, sc: 0.65, st: 0.25, ns: 0.25,
  ac: 0.65, ci: 0.45, cs: 0.25, as: 0.25, cbanvil: 0,
};

function lifeHash(n: number, k: number): number {
  const x = Math.sin(n * 127.1 + k * 311.7) * 43758.5453;
  return x - Math.floor(x);
}

function sampleMacroThreshold(table: Float32Array | null, cover: number): number {
  if (!table) return 0;
  const c = Math.max(0, Math.min(1, cover));
  if (c <= 0.002) return 1;
  const p = c * (table.length - 1);
  const i0 = Math.floor(p);
  const i1 = Math.min(table.length - 1, i0 + 1);
  return table[i0] + (table[i1] - table[i0]) * (p - i0);
}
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

  private readonly cloudPipeline: { getBindGroupLayout: (index: number) => unknown };
  private readonly cloudCompositePipeline: { getBindGroupLayout: (index: number) => unknown };
  private readonly cloudUniformBuffer: MinimalGPUBuffer;
  private readonly cloudNoiseTex: MinimalGPUTexture;
  private readonly cloudRepeatSampler: unknown;
  private cloudWeatherTex: MinimalGPUTexture;
  private cloudWaveTex: MinimalGPUTexture;
  private cloudWeather: WebGpuCloudWeatherData | null = null;
  private cloudWeatherSinceSec = -1;
  private cloudMacroLuts: (Float32Array | null)[] = [null, null, null, null];
  private cloudBindGroup: unknown;
  private cloudHalfTex: MinimalGPUTexture | null = null;
  private cloudHalfView: unknown = null;
  private cloudCompositeBindGroup: unknown = null;
  private cloudHalfWidth = 0;
  private cloudHalfHeight = 0;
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

    // 1) 3층 볼류메트릭 구름 반해상도 파이프라인 (HDR rgba16float, 깊이 없음)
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
        targets: [{ format: 'rgba16float' }],
      },
      primitive: { topology: 'triangle-list' },
    }) as { getBindGroupLayout: (index: number) => unknown };
    this.cloudPipeline = cloudPipeline;

    const cloudCompositeModule = device.createShaderModule({
      label: 'ForeScape.CloudCompositeWGSL',
      code: CLOUD_COMPOSITE_WGSL,
    });
    this.cloudCompositePipeline = device.createRenderPipeline({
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
    }) as { getBindGroupLayout: (index: number) => unknown };
    const noise = cloudNoiseTileData();
    this.cloudNoiseTex = uploadRgba8Mipped(device, noise.rgba, noise.size, 'ForeScape.CloudNoiseTile');
    this.cloudWeatherTex = uploadRgba8Mipped(device, new Uint8Array(4), 1, 'ForeScape.CloudWeatherPlaceholder');
    this.cloudWaveTex = uploadR16f3d(device, new Uint16Array(1), 1, 1, 'ForeScape.CloudWavePlaceholder');
    this.cloudRepeatSampler = device.createSampler({
      label: 'ForeScape.CloudRepeatSampler',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
    });
    this.cloudBindGroup = this.makeCloudBindGroup();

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

  private makeCloudBindGroup(): unknown {
    return this.device.createBindGroup({
      label: 'ForeScape.CloudBindGroup',
      layout: this.cloudPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.atmLut.atmParamsBuffer } },
        { binding: 1, resource: { buffer: this.cloudUniformBuffer } },
        { binding: 2, resource: this.atmLut.transmittanceView },
        { binding: 3, resource: this.atmLut.scatteringView },
        { binding: 4, resource: this.atmLut.singleMieView },
        { binding: 5, resource: this.atmLut.irradianceView },
        { binding: 6, resource: this.atmLut.linearSampler },
        { binding: 7, resource: this.cloudWeatherTex.createView() },
        { binding: 8, resource: this.cloudNoiseTex.createView() },
        { binding: 9, resource: this.cloudRepeatSampler },
        { binding: 10, resource: this.cloudWaveTex.createView() },
      ],
    });
  }

  /** 중·상층 구름 분포를 바꿉니다. 같은 무늬(key)면 층 값만 갱신합니다. */
  setCloudWeather(next: WebGpuCloudWeatherData | null): void {
    if (this.disposed) return;
    const prev = this.cloudWeather;
    this.cloudWeather = next;
    if (!next) {
      this.cloudWeatherSinceSec = -1;
      this.cloudMacroLuts = [null, null, null, null];
      return;
    }
    if (next.wave && prev?.wave?.key !== next.wave.key) {
      const oldWave = this.cloudWaveTex;
      this.cloudWaveTex = uploadR16f3d(this.device, next.wave.half16, next.wave.n, next.wave.nz, 'ForeScape.CloudWaveField');
      this.cloudBindGroup = this.makeCloudBindGroup();
      try { oldWave.destroy(); } catch { /* ignore */ }
    }
    if (prev?.key === next.key) return;
    const nextLuts: (Float32Array | null)[] = [null, null, null, null];
    if (next.size > 1 && next.rgba.length >= next.size * next.size * 4) {
      for (const L of next.lanes) {
        const ch = L.channel;
        if (ch >= 0 && ch < 4 && !nextLuts[ch]) {
          nextLuts[ch] = macroThresholdTable(next.rgba, next.size, ch);
        }
      }
    }
    this.cloudMacroLuts = nextLuts;
    const old = this.cloudWeatherTex;
    this.cloudWeatherTex = uploadRgba8Mipped(this.device, next.rgba, next.size, 'ForeScape.CloudWeatherTile');
    this.cloudBindGroup = this.makeCloudBindGroup();
    try { old.destroy(); } catch { /* ignore */ }
  }

  private writeOneLane(
    d: Float32Array,
    o: number,
    L: WebGpuCloudLane,
    hours: number,
    tileKm: number,
    sWrap: number,
  ): void {
    const wrap = (v: number) => v - Math.floor(v);
    const [wu, wv] = L.windKmh;
    const speed = Math.hypot(wu, wv);
    // 무늬를 −(밀려간 거리)만큼 옮긴 자리에서 읽음(setGenusDrift 와 같은 부호). uv 는 배정도로 소수부만 넘김.
    const kE = -(wu * hours + L.driftKm[0]);
    const kN = -(wv * hours + L.driftKm[1]);
    const uE = kE / tileKm;
    const uN = kN / tileKm;
    d.set([L.baseKm, L.topKm, L.sigmaPerKm, L.channel], o);
    d.set([L.ice, L.mode, L.edge, L.densPow], o + 4);
    d.set([L.envBase, L.envTop, L.floor, L.wisp], o + 8);
    d.set(L.profile, o + 12);
    d.set([
      wrap(uE), wrap(uN),
      wrap((0.7986355 * uE - 0.6018150 * uN) * 0.618034 + 0.3712),
      wrap((0.6018150 * uE + 0.7986355 * uN) * 0.618034 + 0.7139),
    ], o + 16);
    d.set([speed > 0.1 ? wu / speed : 0, speed > 0.1 ? wv / speed : 1, kE, kN], o + 20);
    d.set([L.cellAmp, L.cellLamKm, L.erode, L.carve], o + 24);

    const lut = L.channel >= 0 && L.channel < 4 ? this.cloudMacroLuts[L.channel] : null;
    const cycAmp = LANE_CYCLE_AMP[L.genus] ?? 0.45;
    // 목표 운량은 공통 값 그대로(비는 `drawnCoversOf` 가 이미 넣음 — 여기서 다시 올리면 두 번 닫힘).
    // 비 내리는 판구름이 거의 닫혔을 때(deckWeight)만 타일에 남은 틈을 채움
    // (음수 문턱 — 셰이더 CloudLane.macroCover 주석). 비가 없으면 0 이라 그대로.
    const rainClose = Math.max(0, Math.min(1, L.rainClose ?? 0));
    const cMid = Math.max(0, Math.min(1, L.cover));
    const fill = Math.min(0.98, rainClose * deckWeight(cMid));
    const closed = (s: number) => s * (1 - fill) - fill / (1 - fill);
    const delta = cycAmp * cMid * (1 - 0.85 * cMid);
    const sMid = closed(sampleMacroThreshold(lut, cMid));
    const sLo = closed(sampleMacroThreshold(lut, Math.max(0, cMid - delta)));
    const sHi = closed(sampleMacroThreshold(lut, Math.min(1, cMid + delta)));
    const laneLifeSec = L.genus === 'ci'
      ? 2400
      : (L.genus === 'cs' || L.genus === 'as' || L.genus === 'st' || L.genus === 'ns')
        ? 3600
        : 1800;
    const cycleClock = cycAmp > 0 ? sWrap / laneLifeSec : -1;
    d.set([sMid, sLo, sHi, cycleClock], o + 28);
  }

  /** 층 값 → 유니폼. 저층 활성 여부와 중·상층 수를 돌려줍니다. */
  private writeCloudLanes(d: Float32Array, dateMs: number, absSec: number): { midHighCount: number; hasLowLane: boolean; hasWave: boolean } {
    const wx = this.cloudWeather;
    const validTex = Boolean(wx && wx.size > 1);
    const lanes = wx?.lanes ?? [];
    const hours = wx ? (dateMs - wx.sceneMs) / 3_600_000 : 0;
    const tileKm = wx?.tileKm ?? 24;
    const sWrap = ((absSec % CYCLE_WRAP_SEC) + CYCLE_WRAP_SEC) % CYCLE_WRAP_SEC;

    let hasLowLane = false;
    let midHighCount = 0;
    for (let i = 0; i < lanes.length; i++) {
      const L = lanes[i];
      if (L.band === 'low') {
        if (!hasLowLane && validTex) {
          this.writeOneLane(d, CLOUD_LOW_LANE_OFFSET, L, hours, tileKm, sWrap);
          hasLowLane = true;
        }
        continue;
      }
      if (!validTex || midHighCount >= WEBGPU_CLOUD_LANES) continue;
      this.writeOneLane(d, CLOUD_LANES_OFFSET + midHighCount * CLOUD_LANE_FLOATS, L, hours, tileKm, sWrap);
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
    } else d[CLOUD_WAVE_OFFSET + 3] = 0;
    return { midHighCount, hasLowLane, hasWave: Boolean(W) };
  }

  private ensureCloudHalfTarget(width: number, height: number): void {
    const halfW = Math.max(1, Math.floor(width * 0.5));
    const halfH = Math.max(1, Math.floor(height * 0.5));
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
    this.cloudCompositeBindGroup = this.device.createBindGroup({
      label: 'ForeScape.CloudCompositeBindGroup',
      layout: this.cloudCompositePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.cloudHalfView },
        { binding: 1, resource: this.atmLut.linearSampler },
      ],
    });
  }

  ensureSceneHdrTarget(width: number, height: number): unknown {
    this.ensureCloudHalfTarget(width, height);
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

  encodeCloudHalfPass(encoder: MinimalGPUCommandEncoder, p: CloudFrameParams): boolean {
    if (this.disposed || !this.cloudHalfView) return false;
    const d = this.cloudData;
    const absSec = Number.isFinite(p.dateMs) ? p.dateMs / 1000 : p.timeSec;
    const { midHighCount, hasLowLane, hasWave } = p.showLanes
      ? this.writeCloudLanes(d, p.dateMs, absSec)
      : { midHighCount: 0, hasLowLane: false, hasWave: false };
    // 공통 층 목록이 도착한 뒤에는 목록에 없는 저층을 따로 그리지 않음(도착 전 잠깐만 운량으로 만든 임시 저층).
    const lowCover = p.showLanes && this.cloudWeather ? 0 : p.lowCover;
    if (lowCover < 0.005 && !hasLowLane && !hasWave && midHighCount === 0) return false;
    if ((midHighCount > 0 || hasLowLane || hasWave) && this.cloudWeatherSinceSec < 0) this.cloudWeatherSinceSec = p.timeSec;
    const fade = this.cloudWeatherSinceSec >= 0
      ? Math.max(0, Math.min(1, (p.timeSec - this.cloudWeatherSinceSec) / CLOUD_FADE_IN_SEC))
      : 0;

    const lifeF = absSec / CLOUD_LIFE_SEC;
    const lifeN = Math.floor(lifeF);
    const lifeT = lifeF - lifeN;
    const lifeW = lifeT * lifeT * (3 - 2 * lifeT);

    d[0] = p.camRight[0]; d[1] = p.camRight[1]; d[2] = p.camRight[2]; d[3] = p.aspect;
    d[4] = p.camUp[0]; d[5] = p.camUp[1]; d[6] = p.camUp[2]; d[7] = p.tanHalfFovY;
    d[8] = p.camFwd[0]; d[9] = p.camFwd[1]; d[10] = p.camFwd[2]; d[11] = p.eyeAltitudeKm;
    d[12] = p.sunDir[0]; d[13] = p.sunDir[1]; d[14] = p.sunDir[2]; d[15] = p.sunAltRad;
    d[16] = p.moonDir[0]; d[17] = p.moonDir[1]; d[18] = p.moonDir[2]; d[19] = p.moonFraction;
    d[20] = lowCover; d[21] = 0; d[22] = 0; d[23] = p.highQuality ? 1 : 0;
    d[24] = p.lowAltKm; d[25] = fade; d[26] = this.cloudWeather?.tileKm ?? 24; d[27] = p.timeSec;
    d[28] = p.windU; d[29] = p.windV; d[30] = midHighCount; d[31] = (2 * p.tanHalfFovY) / Math.max(1, this.cloudHalfHeight);
    d[32] = lifeHash(lifeN, 1); d[33] = lifeHash(lifeN, 2); d[34] = lifeHash(lifeN + 1, 1); d[35] = lifeHash(lifeN + 1, 2);
    d[36] = lifeW; d[37] = hasLowLane ? 1 : 0; d[38] = p.urbanGlow; d[39] = p.hazeExt;

    this.device.queue.writeBuffer(this.cloudUniformBuffer, 0, this.cloudData);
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
    if (this.disposed || !this.cloudCompositeBindGroup) return;
    pass.setPipeline(this.cloudCompositePipeline);
    pass.setBindGroup(0, this.cloudCompositeBindGroup);
    pass.draw(3, 1, 0, 0);
  }

  getCloudHalfView(): unknown | null {
    return this.disposed ? null : this.cloudHalfView;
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
    if (this.cloudHalfTex) {
      try { this.cloudHalfTex.destroy(); } catch { /* ignore */ }
      this.cloudHalfTex = null;
      this.cloudHalfView = null;
      this.cloudCompositeBindGroup = null;
      this.cloudHalfWidth = 0;
      this.cloudHalfHeight = 0;
    }
    try { this.cloudWeatherTex.destroy(); } catch { /* ignore */ }
    try { this.cloudWaveTex.destroy(); } catch { /* ignore */ }
    try { this.cloudNoiseTex.destroy(); } catch { /* ignore */ }
    try { this.cloudUniformBuffer.destroy(); } catch { /* ignore */ }
    try { this.precipUniformBuffer.destroy(); } catch { /* ignore */ }
    try { this.postUniformBuffer.destroy(); } catch { /* ignore */ }
    try { this.accumUniformBuffer.destroy(); } catch { /* ignore */ }
  }
}
