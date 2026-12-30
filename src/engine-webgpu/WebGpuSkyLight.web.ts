/**
 * WebGpuSkyLight.web.ts — WebGPU 엔진의 빛 세기 · 노출. **식은 앱과 같은 함수**(volumetric/skyLight · exposureMeter)이고, 여기는 값을 모으고 GPU 자원만 다룸.
 *
 * - 해 고도별 수평면 조도 표는 이 엔진의 대기 표에서 한 번 잼(illuminanceProbe 와 같은 정의) → `setIlluminanceTable`.
 * - 화면 측광은 앱 GLSL 을 옮긴 두 패스(METER_CODES 16×16 → METER_STEP 1×1 배율). 톤맵이 그 배율을 곱함.
 *
 * HDR 버퍼의 단위: 화면 노출이 `lampExposureOf(해 고도)` 가 되도록 햇빛 · 하늘빛에 `sunScale` 을 곱함. 창문 · 가로등 · 별 · 야광처럼 이 엔진이 따로 가진
 * 밤 상수는 그 노출에 맞춰 적힌 값이라 그대로 두고, 햇빛만 앱의 노출과 같은 밝기가 됨.
 */
import {
  cityPeakArtCdOf, cloudShadeOf, deckTransOf, moonIrrRatioOf, overcastGainOf, physLightingOf, sunSpotGainOf, tableExposureOf,
} from '../engine/volumetric/skyLight';
import { ILLUM_ALT_MIN, ILLUM_ALT_STEP, ILLUM_N } from '../engine/volumetric/illuminanceProbe';
import { cityTimeScaleOf, setIlluminanceTable } from '../engine/volumetric/volumetricSceneCore';
import { METER_N } from '../engine/volumetric/exposureMeter';
import { seaHorizonDipDeg } from '../utils/earth';
import { getPrehydratedCityLightField } from '../utils/buildings/cityLightMap';
import { BRUNETON_COMMON_WGSL } from './shaders/brunetonCommon.wgsl';
import { METER_CODES, METER_STEP } from './shaders/cloudWeather.generated';
import type { GroundInput } from '../engine/volumetric/groundBounce';
import { airRegionOf } from '../engine/volumetric/airRegion';
import type { WebGpuAtmosphereLut } from './WebGpuAtmosphereLut.web';
import { createComputePipelineAsyncSafe, createRenderPipelineAsyncSafe } from './webgpuPipelineAsync.web';
import {
  GPU_BUFFER_USAGE, GPU_TEXTURE_USAGE,
  type MinimalGPUBuffer, type MinimalGPUCommandEncoder, type MinimalGPUDevice, type MinimalGPUTexture, type WebGpuCloudSky, type WebGpuCloudSkyAt, type WebGpuSkyFrameInput,
} from './webgpuTypes';

const DEG = 180 / Math.PI;
const CLEAR: WebGpuCloudSky = { deckT: 1, shade: 0, topKm: 0, baseKm: 50, repBaseKm: 50, region: null, ground: null };

/** 구름층 목록 → 하늘을 가리는 정도(노출 · 공기 그늘). 그늘은 해 높이를 따르므로 함수로 넘기고, 해가 0.1° 움직일 때만 다시 셈. waveTau: 채우기 덱의 광학두께. */
export function cloudSkyOf(input: Parameters<typeof airRegionOf>[0] & { ground?: GroundInput }, waveTau?: number): WebGpuCloudSkyAt {
  const deckT = deckTransOf(input.layers, waveTau), ground = input.ground ?? null;
  let at = NaN, sky: WebGpuCloudSky = CLEAR;
  return (sunAltDeg) => {
    if (!(Math.abs(sunAltDeg - at) < 0.1)) {
      at = sunAltDeg;
      sky = { deckT, ...cloudShadeOf(input.layers, sunAltDeg, waveTau), region: airRegionOf(input, sunAltDeg, waveTau)?.q ?? null, ground };
    }
    return sky;
  };
}

const smooth = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/** 이 엔진의 밤 불빛 · 별 상수를 맞춘 화면 노출(해 고도 rad). */
function lampExposureOf(sunAltRad: number): number {
  const day = 5.2 + (2.2 - 5.2) * smooth(0, 0.28, sunAltRad);
  return 48 + (day - 48) * smooth(-0.18, -0.02, sunAltRad);
}

export interface SkyLightFrame {
  sky: WebGpuCloudSky;
  /** 햇빛 · 하늘빛에 곱하는 HDR 단위 배율 */
  sunScale: number;
  /** 측광 전 화면 노출(밤 상수 기준) */
  exposure: number;
  /** HDR 버퍼 휘도 → 물리 휘도 */
  physScale: number;
  /** 측광 가중: 햇빛이 화면을 정할 때 1, 이 엔진의 밤 상수가 정할 때 0 */
  meterW: number;
}

const PROBE = /* wgsl */ `
${BRUNETON_COMMON_WGSL}
@group(0) @binding(0) var<uniform> atm: AtmosphereParams;
@group(0) @binding(1) var transTex: texture_2d<f32>;
@group(0) @binding(2) var irrTex: texture_2d<f32>;
@group(0) @binding(3) var samp: sampler;
@group(0) @binding(4) var<storage, read_write> outE: array<vec2<f32>, ${ILLUM_N}>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= ${ILLUM_N}u) { return; }
  let s = sin(radians(${ILLUM_ALT_MIN.toFixed(1)} + f32(id.x) * ${ILLUM_ALT_STEP.toFixed(3)}));
  let r = atm.radiiAndMieG.x;
  let sunE = atm.solarAndRadius.xyz * getTransmittanceToSun(atm, transTex, samp, r, s) * max(s, 0.0) * atm.sunRadToLum.xyz;
  let skyE = sampleIrradiance2D(atm, irrTex, samp, r, s) * atm.skyRadToLum.xyz;
  let y = vec3<f32>(0.2126, 0.7152, 0.0722);
  outE[id.x] = vec2<f32>(dot(sunE, y), dot(skyE, y));
}`;

const VERT = (flip: boolean) => /* wgsl */ `
struct O { @builtin(position) p: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn main(@builtin(vertex_index) i: u32) -> O {
  let c = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
  return O(vec4<f32>(c.x * 2.0 - 1.0, 1.0 - c.y * 2.0, 0.0, 1.0), vec2<f32>(c.x, ${flip ? '1.0 - c.y' : 'c.y'}));
}`;

type Pipeline = { getBindGroupLayout: (i: number) => unknown };
type Readable = MinimalGPUBuffer & { mapAsync: (mode: number) => Promise<void>; getMappedRange: () => ArrayBuffer; unmap: () => void };

export class WebGpuSkyLight {
  private readonly device: MinimalGPUDevice;
  private readonly lut: WebGpuAtmosphereLut;
  private readonly codesPipe: Pipeline;
  private readonly stepPipe: Pipeline;
  private readonly stepBuffer: MinimalGPUBuffer;
  private readonly nearest: unknown;
  private readonly codes: MinimalGPUTexture;
  private readonly codesView: unknown;
  private readonly gains: [MinimalGPUTexture, MinimalGPUTexture];
  private readonly gainViews: [unknown, unknown];
  private readonly stepBindGroups: [unknown, unknown];
  private readonly stepData = new Float32Array(METER_STEP.count * 4);
  private codesBindGroup: unknown = null;
  private codesBgHdrView: unknown = null;
  private cur = 0;
  private codesReady = false;
  private resetNext = true;
  private lastMs = 0;
  private spot = 1;
  private lastScale = 0;
  private skyAt: WebGpuCloudSkyAt | null = null;
  private disposed = false;

  static async create(device: MinimalGPUDevice, lut: WebGpuAtmosphereLut): Promise<WebGpuSkyLight> {
    const pipe = (name: string, code: string, format: string, flip: boolean) =>
      createRenderPipelineAsyncSafe(device, {
        label: `ForeScape.${name}`, layout: 'auto',
        vertex: { module: device.createShaderModule({ label: `ForeScape.${name}Vert`, code: VERT(flip) }), entryPoint: 'main' },
        fragment: { module: device.createShaderModule({ label: `ForeScape.${name}`, code }), entryPoint: 'main', targets: [{ format }] },
        primitive: { topology: 'triangle-list' },
      }) as Promise<Pipeline>;
    const [codesPipe, stepPipe] = await Promise.all([
      pipe('MeterCodes', METER_CODES.wgsl, 'rgba8unorm', true),
      pipe('MeterStep', METER_STEP.wgsl, 'rgba16float', false),
    ]);
    return new WebGpuSkyLight(device, lut, codesPipe, stepPipe);
  }

  private constructor(device: MinimalGPUDevice, lut: WebGpuAtmosphereLut, codesPipe: Pipeline, stepPipe: Pipeline) {
    this.device = device;
    this.lut = lut;
    // 앱(GL)은 아래쪽 줄이 0 번 — 줄마다 다른 측광 가중이 뒤집히지 않게 세로를 뒤집어 담음
    this.codesPipe = codesPipe;
    this.stepPipe = stepPipe;
    this.stepBuffer = device.createBuffer({ label: 'ForeScape.MeterStep', size: METER_STEP.count * 16, usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST });
    this.nearest = device.createSampler({ label: 'ForeScape.MeterNearest' });
    const tex = (label: string, n: number, format: string) => device.createTexture({
      label, size: [n, n, 1], format, usage: GPU_TEXTURE_USAGE.RENDER_ATTACHMENT | GPU_TEXTURE_USAGE.TEXTURE_BINDING,
    });
    this.codes = tex('ForeScape.MeterCodes', METER_N, 'rgba8unorm');
    this.codesView = this.codes.createView();
    this.gains = [tex('ForeScape.MeterGainA', 1, 'rgba16float'), tex('ForeScape.MeterGainB', 1, 'rgba16float')];
    this.gainViews = [this.gains[0].createView(), this.gains[1].createView()];
    const stepAt = METER_STEP.textures;
    const makeStepBg = (prevIdx: 0 | 1) => device.createBindGroup({
      label: `ForeScape.MeterStepBG${prevIdx}`,
      layout: this.stepPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.stepBuffer } },
        { binding: stepAt.tCodes, resource: this.codesView },
        { binding: stepAt.tCodes + 1, resource: this.nearest },
        { binding: stepAt.tPrev, resource: this.gainViews[prevIdx] },
        { binding: stepAt.tPrev + 1, resource: this.nearest },
      ],
    });
    this.stepBindGroups = [makeStepBg(0), makeStepBg(1)];
    void this.probe().catch((e) => console.warn('[WebGpuSkyLight] 조도 표를 재지 못함:', e));
  }

  /** 톤맵이 읽는 현재 측광 배율(1×1) */
  get gainView(): unknown { return this.gainViews[this.cur]; }

  setCloudSky(sky: WebGpuCloudSkyAt | null): void { this.skyAt = sky; }

  private async probe(): Promise<void> {
    const d = this.device, bytes = ILLUM_N * 8;
    const pipe = (await createComputePipelineAsyncSafe(d, {
      label: 'ForeScape.IllumProbe',
      layout: 'auto',
      compute: { module: d.createShaderModule({ label: 'ForeScape.IllumProbe', code: PROBE }), entryPoint: 'main' },
    })) as Pipeline;
    if (this.disposed) return;
    const out = d.createBuffer({ label: 'ForeScape.IllumOut', size: bytes, usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_SRC });
    const read = d.createBuffer({ label: 'ForeScape.IllumRead', size: bytes, usage: GPU_BUFFER_USAGE.MAP_READ | GPU_BUFFER_USAGE.COPY_DST }) as Readable;
    const enc = d.createCommandEncoder({ label: 'ForeScape.IllumProbe' });
    const pass = enc.beginComputePass();
    pass.setPipeline(pipe);
    pass.setBindGroup(0, d.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.lut.atmParamsBuffer } }, { binding: 1, resource: this.lut.transmittanceView },
        { binding: 2, resource: this.lut.irradianceView }, { binding: 3, resource: this.lut.linearSampler }, { binding: 4, resource: { buffer: out } },
      ],
    }));
    pass.dispatchWorkgroups(Math.ceil(ILLUM_N / 64));
    pass.end();
    enc.copyBufferToBuffer(out, 0, read, 0, bytes);
    d.queue.submit([enc.finish()]);
    await read.mapAsync(1);
    const v = new Float32Array(read.getMappedRange().slice(0));
    read.unmap(); read.destroy(); out.destroy();
    if (this.disposed) return;
    const sun = new Float32Array(ILLUM_N), sky = new Float32Array(ILLUM_N);
    for (let i = 0; i < ILLUM_N; i++) { sun[i] = v[i * 2]; sky[i] = v[i * 2 + 1]; }
    if (sky.some((x) => x > 0)) setIlluminanceTable({ altMin: ILLUM_ALT_MIN, step: ILLUM_ALT_STEP, sun, sky });
    this.resetNext = true;
  }

  /** 이번 프레임의 빛 값. sunDir · moonDir · viewDir 은 단위 벡터. hold: 장노출 — 첫 장의 값으로 묶어 장마다 밝기가 되맞춰지지 않게. */
  frame(input: WebGpuSkyFrameInput, sunDir: readonly number[], moonDir: readonly number[], viewDir: readonly number[], hold?: SkyLightFrame): SkyLightFrame {
    const f = hold ?? this.compute(input, sunDir, moonDir, viewDir);
    if (Math.abs(f.sunScale / (this.lastScale || 1e-9) - 1) > 1e-4) {
      this.lut.setLightScale(f.sunScale);
      this.lastScale = f.sunScale;
    }
    return f;
  }

  private compute(input: WebGpuSkyFrameInput, sunDir: readonly number[], moonDir: readonly number[], viewDir: readonly number[]): SkyLightFrame {
    const sky = (input.showClouds && this.skyAt?.(Math.asin(Math.max(-1, Math.min(1, sunDir[1]))) * DEG)) || CLEAR;
    const angle = (a: readonly number[], b: readonly number[]) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * DEG;
    const moon = moonIrrRatioOf(angle(sunDir, moonDir), input.moonDistKm, input.moonAltDeg, seaHorizonDipDeg(input.observerGroundElevM + input.eyeHeightM));
    const field = getPrehydratedCityLightField(input.latitudeDeg, input.longitudeDeg);
    const hour = ((input.dateMs / 3_600_000) % 24) + input.longitudeDeg / 15;
    const cityArt = field && input.nightWindowGlow > 0 ? cityPeakArtCdOf(1) * cityTimeScaleOf(hour) * field.skyGlow : 0;
    const pl = physLightingOf(input.sunAltDeg, input.moonAltDeg, moon, cityArt);
    const lamp = lampExposureOf(input.sunAltDeg / DEG);
    const sunScale = (pl.bufGain * tableExposureOf(pl, overcastGainOf(sky.deckT, input.sunAltDeg))) / lamp;

    const now = performance.now();
    const goal = sunSpotGainOf(input.fovDeg, angle(sunDir, viewDir), input.sunAltDeg, sky.deckT);
    const dt = this.lastMs ? Math.min(1, (now - this.lastMs) / 1000) : 10;
    this.spot = Math.exp(Math.log(this.spot) + (Math.log(goal) - Math.log(this.spot)) * (1 - Math.exp(-Math.max(dt, 0.03) / 0.1)));
    return {
      sky, sunScale, physScale: 1 / sunScale,
      exposure: lamp * Math.max(0.0005, Math.min(64, input.exposureScale)) * this.spot,
      meterW: pl.sunSkyLum / pl.totalPhysLum,
    };
  }

  /** 그려진 HDR 화면을 재서 다음 배율을 정함(앱처럼 지난 프레임의 16×16 을 씀). */
  encodeMeter(enc: MinimalGPUCommandEncoder, hdrView: unknown, f: SkyLightFrame, exposureScale: number): void {
    const now = performance.now();
    const dt = this.lastMs ? (now - this.lastMs) / 1000 : 1;
    this.lastMs = now;
    const d = this.device;
    const run = (pipe: Pipeline, view: unknown, bg: unknown) => {
      const pass = enc.beginRenderPass({ label: 'ForeScape.Meter', colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
      pass.setPipeline(pipe);
      pass.setBindGroup(0, bg);
      pass.draw(3, 1, 0, 0);
      pass.end();
    };
    if (this.codesReady || this.resetNext) {
      const u = METER_STEP.uniforms;
      const v = this.stepData;
      v.fill(0);
      const set = (k: string, x: number) => { v[u[k][0] * 4] = x; };
      set('uMode', this.resetNext ? 2 : 0);
      set('uTable', Math.max(1e-4, f.exposure / Math.max(0.0005, Math.min(64, exposureScale)) / this.spot));
      set('uPhysScale', f.physScale); set('uW', f.meterW);
      // 첫 화면은 순응을 기다리지 않고 바로 맞춤
      set('uDt', Math.max(dt, 0.08)); set('uTau', 0.2); set('uK', 1);
      d.queue.writeBuffer(this.stepBuffer, 0, v);
      const next = 1 - this.cur;
      run(this.stepPipe, this.gainViews[next], this.stepBindGroups[this.cur]);
      this.cur = next;
      this.resetNext = false;
    }
    if (!this.codesBindGroup || this.codesBgHdrView !== hdrView) {
      this.codesBgHdrView = hdrView;
      const src = METER_CODES.textures.tSrc;
      this.codesBindGroup = d.createBindGroup({
        label: 'ForeScape.MeterCodesBG',
        layout: this.codesPipe.getBindGroupLayout(0),
        entries: [{ binding: src, resource: hdrView }, { binding: src + 1, resource: this.lut.linearSampler }],
      });
    }
    run(this.codesPipe, this.codesView, this.codesBindGroup);
    this.codesReady = true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const r of [this.stepBuffer, this.codes, ...this.gains]) { try { r.destroy(); } catch { /* ignore */ } }
  }
}
