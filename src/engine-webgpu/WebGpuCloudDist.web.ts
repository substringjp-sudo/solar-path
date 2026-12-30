/**
 * WebGpuCloudDist.web.ts — 구름 분포를 WebGPU 에서 만듦: 날씨 타일 → 넓은 운량 장 → **분포 지도**.
 *
 * 셰이더는 앱(WebGL2) GLSL 을 자동으로 옮긴 것(shaders/cloudWeather.generated.ts), 값은 앱의 함수(WebGpuCloudDistValues), 굽는 때도 앱과 같은 일정표
 * (createDistBakeSchedule · createWeatherSimClock). 여기는 WebGPU 자원만 다룸. 보이는 구름 셰이더는 지도만 읽음(CLOUD_DIST_READ).
 */
import { COARSE_NR, COARSE_NT, createDistBakeSchedule, DIST_BAKE_NR, DIST_BAKE_NT, DIST_BAKE_UNITS, TILES } from '../engine/volumetric/customCloudDistBake';
import { createWeatherSimClock, type WeatherSimPass } from '../engine/volumetric/gpuWeatherSim';
import type { WeatherTileChannel } from '../engine/volumetric/gpuWeatherTile';
import { demPatchSinkArgs, type DemPatchLike } from '../engine/volumetric/volumetricDemLink';
import {
  CLOUD_DIST, CLOUD_DIST_READ, MACRO_SIM, WEATHER_CDF_COL, WEATHER_CDF_ROW, WEATHER_TILE, WEATHER_TILE_RAW, type GeneratedPass,
} from './shaders/cloudWeather.generated';
import { createCloudDistValues, packUniforms } from './WebGpuCloudDistValues.web';
import {
  GPU_BUFFER_USAGE, GPU_TEXTURE_USAGE,
  type MinimalGPUBuffer, type MinimalGPUCommandEncoder, type MinimalGPUDevice, type MinimalGPUTexture, type WebGpuCloudWeatherData, type WebGpuDemPatchData,
} from './webgpuTypes';

const TILE = 256;
const TILE_LEVELS = 9;
const SIM = 256;
/** 운량 장을 이 간격(ms)보다 잘게는 나아가지 않음. */
const SIM_MIN_STEP_MS = 5000;

const VERT = /* wgsl */ `
struct O { @builtin(position) p: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn main(@builtin(vertex_index) i: u32) -> O {
  let c = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
  return O(vec4<f32>(c.x * 2.0 - 1.0, 1.0 - c.y * 2.0, 0.0, 1.0), c);
}`;
const MIP = /* wgsl */ `
@group(0) @binding(0) var t: texture_2d<f32>;
@group(0) @binding(1) var s: sampler;
@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { return textureSampleLevel(t, s, uv, 0.0); }`;

type Pipeline = { getBindGroupLayout: (i: number) => unknown };
type Pass = 'raw' | 'row' | 'col' | 'tile' | 'mip' | 'sim' | 'map';
const PASSES: Record<Pass, { wgsl: string; format: string; src?: GeneratedPass }> = {
  raw: { wgsl: WEATHER_TILE_RAW.wgsl, format: 'rgba8unorm', src: WEATHER_TILE_RAW },
  row: { wgsl: WEATHER_CDF_ROW.wgsl, format: 'rgba8unorm', src: WEATHER_CDF_ROW },
  col: { wgsl: WEATHER_CDF_COL.wgsl, format: 'rgba8unorm', src: WEATHER_CDF_COL },
  tile: { wgsl: WEATHER_TILE.wgsl, format: 'rgba8unorm', src: WEATHER_TILE },
  mip: { wgsl: MIP, format: 'rgba8unorm' },
  sim: { wgsl: MACRO_SIM.wgsl, format: 'rgba16float', src: MACRO_SIM },
  map: { wgsl: CLOUD_DIST.wgsl, format: 'rgba8unorm', src: CLOUD_DIST },
};

interface Target { tex: MinimalGPUTexture; view: unknown }

export class WebGpuCloudDist {
  private readonly device: MinimalGPUDevice;
  private readonly noiseView: unknown;
  private readonly noiseSampler: unknown;
  private pipes: Record<Pass, Pipeline> | null = null;
  private readonly nearest: unknown;
  private readonly linear: unknown;
  /** 지도: 방위각은 이어지고 거리는 끝에서 멈춤 */
  readonly mapSampler: unknown;
  readonly readBuffer: MinimalGPUBuffer;
  private readonly readData = new Float32Array(CLOUD_DIST_READ.count * 4);
  private readonly mapData = new Float32Array(CLOUD_DIST.count * 4);
  private readonly simData = new Float32Array(MACRO_SIM.count * 4);
  private readonly buffers = new Map<string, MinimalGPUBuffer>();
  private readonly values = createCloudDistValues();
  private readonly schedule = createDistBakeSchedule();
  private readonly clock = createWeatherSimClock();
  private readonly blank: Target;
  private tile: Target | null = null;
  private simA: Target | null = null;
  private simB: Target | null = null;
  private pair: Target | null = null;
  private lut: Target | null = null;
  private thermo: Target | null = null;
  private dem: Target | null = null;
  private demArgs: ReturnType<typeof demPatchSinkArgs>['opts'];
  private fine: [Target, Target] | null = null;
  private coarse: Target | null = null;
  private current: Target | null = null;
  private weather: WebGpuCloudWeatherData | null = null;
  private tileKey = '';
  private macroKey = '';
  private simMs: number | null = null;
  private simReset = true;
  private simVersion = 0;
  private disposed = false;

  constructor(device: MinimalGPUDevice, noiseView: unknown, noiseSampler: unknown) {
    this.device = device;
    this.noiseView = noiseView;
    this.noiseSampler = noiseSampler;
    this.nearest = device.createSampler({ label: 'ForeScape.DistNearest' });
    this.linear = device.createSampler({ label: 'ForeScape.DistLinear', magFilter: 'linear', minFilter: 'linear' });
    this.mapSampler = device.createSampler({ label: 'ForeScape.DistMap', magFilter: 'linear', minFilter: 'linear', addressModeU: 'repeat' });
    this.readBuffer = this.buffer('read', CLOUD_DIST_READ.count);
    this.blank = this.upload(new Uint8Array(4), 1, 1, 'Blank');
    void this.compile();
  }

  private async compile(): Promise<void> {
    const d = this.device as MinimalGPUDevice & { createRenderPipelineAsync?: (x: Record<string, unknown>) => Promise<unknown> };
    const vertex = { module: d.createShaderModule({ label: 'ForeScape.DistVert', code: VERT }), entryPoint: 'main' };
    const made = await Promise.all((Object.keys(PASSES) as Pass[]).map(async (name) => {
      const desc = {
        label: `ForeScape.Dist.${name}`, layout: 'auto', vertex,
        fragment: { module: d.createShaderModule({ label: `ForeScape.Dist.${name}`, code: PASSES[name].wgsl }), entryPoint: 'main', targets: [{ format: PASSES[name].format }] },
        primitive: { topology: 'triangle-list' },
      };
      // 비동기 컴파일이 거절되면 동기로 한 번 더 — 오류가 엔진의 오류 처리(WebGL2 로 되돌리기)에 잡히게
      const p = d.createRenderPipelineAsync ? await d.createRenderPipelineAsync(desc).catch(() => d.createRenderPipeline(desc)) : d.createRenderPipeline(desc);
      return [name, p as Pipeline] as const;
    }));
    if (!this.disposed) this.pipes = Object.fromEntries(made) as Record<Pass, Pipeline>;
  }

  private buffer(name: string, vec4s: number): MinimalGPUBuffer {
    let b = this.buffers.get(name);
    if (!b) {
      b = this.device.createBuffer({ label: `ForeScape.Dist.${name}`, size: vec4s * 16, usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST });
      this.buffers.set(name, b);
    }
    return b;
  }

  private target(w: number, h: number, format: string, label: string, mips = 1): Target {
    const tex = this.device.createTexture({
      label: `ForeScape.Dist.${label}`, size: [w, h, 1], format, mipLevelCount: mips,
      usage: GPU_TEXTURE_USAGE.RENDER_ATTACHMENT | GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_DST | GPU_TEXTURE_USAGE.COPY_SRC,
    });
    return { tex, view: tex.createView() };
  }

  private upload(rgba: Uint8Array, w: number, h: number, label: string): Target {
    const tex = this.device.createTexture({ label: `ForeScape.Dist.${label}`, size: [w, h, 1], format: 'rgba8unorm', usage: GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_DST });
    this.device.queue.writeTexture({ texture: tex }, rgba, { bytesPerRow: w * 4, rowsPerImage: h }, [w, h, 1]);
    return { tex, view: tex.createView() };
  }

  private free(...ts: (Target | null)[]): void {
    for (const t of ts) { try { t?.tex.destroy(); } catch { /* ignore */ } }
  }

  private draw(
    enc: MinimalGPUCommandEncoder, name: Pass, view: unknown, buffer: MinimalGPUBuffer | null,
    textures: Record<string, readonly [unknown, unknown]>, rect?: { w: number; y: number; h: number },
  ): void {
    const p = this.pipes![name];
    const entries: Record<string, unknown>[] = buffer ? [{ binding: 0, resource: { buffer } }] : [];
    const at = PASSES[name].src?.textures ?? { t: 0 };
    for (const [k, b] of Object.entries(at)) entries.push({ binding: b, resource: textures[k][0] }, { binding: b + 1, resource: textures[k][1] });
    const pass = enc.beginRenderPass({
      label: `ForeScape.Dist.${name}`,
      colorAttachments: [{ view, loadOp: rect ? 'load' : 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }],
    }) as ReturnType<MinimalGPUCommandEncoder['beginRenderPass']> & { setScissorRect: (x: number, y: number, w: number, h: number) => void };
    pass.setPipeline(p);
    pass.setBindGroup(0, this.device.createBindGroup({ layout: p.getBindGroupLayout(0), entries }));
    if (rect) pass.setScissorRect(0, rect.y, rect.w, rect.h);
    pass.draw(3, 1, 0, 0);
    pass.end();
  }

  setWeather(w: WebGpuCloudWeatherData | null): void {
    this.weather = w;
    if (!w) return;
    const m = w.macro;
    if (m && m.key !== this.macroKey) {
      this.free(this.pair, this.lut, this.thermo);
      this.pair = this.upload(m.pair, m.n * 2, m.n, 'NwpPair');
      this.lut = this.upload(m.lut, m.lut.length / 4, 1, 'MacroLut');
      this.thermo = m.thermo && this.upload(m.thermo.rgba, m.thermo.n, m.thermo.n, 'Thermo');
      this.macroKey = m.key;
      this.simReset = true;
    }
    this.values.setLayers(w.dist, m);
  }

  setDem(p: WebGpuDemPatchData | null): void {
    this.free(this.dem);
    this.dem = p && this.upload(p.rgba, p.size, p.size, 'Dem');
    this.demArgs = demPatchSinkArgs(p as unknown as DemPatchLike | null).opts;
    this.simReset = true;
  }

  private encodeTile(enc: MinimalGPUCommandEncoder, channels: WeatherTileChannel[]): void {
    const fill = (pass: GeneratedPass, name: string) => {
      const d = new Float32Array(pass.count * 4);
      channels.forEach((c, i) => {
        const v: Record<string, unknown> = {
          uCover: c.cover, uSeed: c.seed, uWindDir: [c.windCos, c.windSin], uScale: c.scale, uDPow: c.dPow, uVeil: c.veil, uTurb: c.turb, uWaveCoh: c.waveCoh,
          uLane: [0, 1, 2, 3].map((k) => (k === i ? 1 : 0)), uUseCdf: 1, uGenusType: c.gType,
        };
        packUniforms(pass, (k) => v[k], d, i);
      });
      const b = this.buffer(name, pass.count);
      this.device.queue.writeBuffer(b, 0, d);
      return b;
    };
    this.tile ??= this.target(TILE, TILE, 'rgba8unorm', 'WeatherTile', TILE_LEVELS);
    const raw = this.target(64, 64, 'rgba8unorm', 'TileRaw');
    const row = this.target(128, 64, 'rgba8unorm', 'TileCdfRow');
    const cdf = this.target(128, 1, 'rgba8unorm', 'TileCdf');
    const level = (m: number) => this.tile!.tex.createView({ baseMipLevel: m, mipLevelCount: 1 });
    this.draw(enc, 'raw', raw.view, fill(WEATHER_TILE_RAW, 'raw'), {});
    this.draw(enc, 'row', row.view, null, { uRaw: [raw.view, this.nearest] });
    this.draw(enc, 'col', cdf.view, null, { uCdfRow: [row.view, this.nearest] });
    this.draw(enc, 'tile', level(0), fill(WEATHER_TILE, 'tile'), { uCdf: [cdf.view, this.linear] });
    for (let m = 1; m < TILE_LEVELS; m++) this.draw(enc, 'mip', level(m), null, { t: [level(m - 1), this.linear] });
  }

  private encodeSim(enc: MinimalGPUCommandEncoder, w: WebGpuCloudWeatherData, dateMs: number): void {
    const m = w.macro!;
    if (!this.simReset && this.simMs !== null && Math.abs(dateMs - this.simMs) < SIM_MIN_STEP_MS) return;
    const steps: WeatherSimPass[] = this.clock.advance({ dtSec: 0, simTimeSec: dateMs / 1000, forceReset: this.simReset });
    this.simMs = dateMs;
    this.simReset = false;
    this.simA ??= this.target(SIM, SIM, 'rgba16float', 'SimA');
    this.simB ??= this.target(SIM, SIM, 'rgba16float', 'SimB');
    const { winds, u } = this.values;
    const dem = this.dem ? this.demArgs : undefined;
    const v: Record<string, unknown> = {
      uNwpMix: u.uMacroMix.value, uTexelSize: [1 / SIM, 1 / SIM], uExtentKm: m.extentKm, uWindLow: winds.low, uWindMid: winds.mid, uWindHigh: winds.high,
      uDiffK: [0.14, 0.12, 0.10], uCurlAmpKmH: 6, uBaseMoisture: w.dist.moisture, uInstability: w.dist.convection, uThermoOn: this.thermo ? 1 : 0,
      uDemOn: dem ? 1 : 0, uDemScaleM: 0, uOroStrength: dem?.strength ?? 0.16, uDemObs: [dem?.observerU ?? 1.5, dem?.observerV ?? 1.5],
      uDemSpanKm: dem?.tileSpanKm ?? 0, uDemBlock: dem?.blockTiles ?? 0,
      uWaveOn: 0, uWaveSpanKm: 1, uWaveZKm: [0, 0, 0, 0], uWaveLayerKm: [0, 0],
    };
    steps.forEach((s, i) => {
      const b = this.buffer(`sim${i}`, MACRO_SIM.count);
      const all = { ...v, uInitMode: s.init ? 1 : 0, uDtHours: s.dtHours, uSimPhase: s.phase, uNudgeAlpha: s.nudge } as Record<string, unknown>;
      this.simData.fill(0);
      this.device.queue.writeBuffer(b, 0, packUniforms(MACRO_SIM, (k) => all[k], this.simData));
      this.draw(enc, 'sim', this.simB!.view, b, {
        uStateTex: [this.simA!.view, this.linear], uNwpPairTex: [this.pair!.view, this.linear], uThermoTex: [(this.thermo ?? this.blank).view, this.linear],
        uDemTex: [(this.dem ?? this.blank).view, this.nearest], uWaveTex: [this.blank.view, this.linear],
      });
      [this.simA, this.simB] = [this.simB, this.simA];
      this.simVersion++;
    });
  }

  private encodeMap(enc: MinimalGPUCommandEncoder, to: Target, nt: number, nr: number, y: number, h: number, name: string): void {
    const { u } = this.values;
    (u.uDistBakeSize.value as { set: (a: number, b: number) => void }).set(nt, nr);
    const b = this.buffer(name, CLOUD_DIST.count);
    this.mapData.fill(0);
    this.device.queue.writeBuffer(b, 0, packUniforms(CLOUD_DIST, (k) => u[k]?.value, this.mapData));
    this.draw(enc, 'map', to.view, b, {
      tWeather: [this.tile!.view, this.noiseSampler], tMacro: [(this.simA ?? this.blank).view, this.linear],
      tMacroLut: [(this.lut ?? this.blank).view, this.linear], tNoiseTile: [this.noiseView, this.noiseSampler],
    }, { w: nt, y, h });
  }

  /** 이번 프레임의 분포 지도를 준비. 아직 읽을 지도가 없으면(셰이더 준비 중) null. */
  encode(enc: MinimalGPUCommandEncoder, dateMs: number, pixelAngle: number): unknown | null {
    const w = this.weather;
    if (this.disposed || !w || !this.pipes) return null;
    const { u } = this.values;
    if (w.tileKey !== this.tileKey) {
      this.encodeTile(enc, w.channels);
      this.tileKey = w.tileKey;
    }
    this.values.setTime(w.dist, w.macro, w.sceneMs, dateMs);
    if (w.macro) this.encodeSim(enc, w, dateMs);
    u.uPixelAngle.value = pixelAngle;
    (u.uMacroTexInfo.value as { set: (a: number, b: number) => void }).set(0, 0.5 / SIM);
    u.tWeather.value = { uuid: this.tileKey };
    u.tMacroLut.value = { uuid: this.macroKey };
    u.tMacro.value = { uuid: 'sim', version: this.simVersion };
    const step = this.schedule.next(u);
    if (step.draw) {
      this.fine ??= [this.target(DIST_BAKE_NT, DIST_BAKE_NR * TILES, 'rgba8unorm', 'MapA'), this.target(DIST_BAKE_NT, DIST_BAKE_NR * TILES, 'rgba8unorm', 'MapB')];
      const strip = (DIST_BAKE_NR * TILES) / DIST_BAKE_UNITS;
      this.encodeMap(enc, this.fine[step.draw.target], DIST_BAKE_NT, DIST_BAKE_NR, step.draw.from * strip, (step.draw.to - step.draw.from) * strip, 'mapFine');
    }
    if (step.drawCoarse) {
      this.coarse ??= this.target(COARSE_NT, COARSE_NR * TILES, 'rgba8unorm', 'MapCoarse');
      this.encodeMap(enc, this.coarse, COARSE_NT, COARSE_NR, 0, COARSE_NR * TILES, 'mapCoarse');
    }
    this.current = step.coarse ? this.coarse : this.fine![step.front];
    (u.uDistBakeV.value as { y: number }).y = step.coarse ? COARSE_NR : DIST_BAKE_NR;
    this.readData.fill(0);
    this.device.queue.writeBuffer(this.readBuffer, 0, packUniforms(CLOUD_DIST_READ, (k) => u[k]?.value, this.readData));
    return this.current!.view;
  }

  /** 진단: 지금 읽는 지도와 크기. */
  debugMap(): { texture: MinimalGPUTexture; width: number; height: number } | null {
    if (!this.current) return null;
    const c = this.current === this.coarse;
    return { texture: this.current.tex, width: c ? COARSE_NT : DIST_BAKE_NT, height: (c ? COARSE_NR : DIST_BAKE_NR) * TILES };
  }

  dispose(): void {
    this.disposed = true;
    this.free(this.blank, this.tile, this.simA, this.simB, this.pair, this.lut, this.thermo, this.dem, this.coarse, ...(this.fine ?? []));
    for (const b of this.buffers.values()) { try { b.destroy(); } catch { /* ignore */ } }
    this.buffers.clear();
  }
}
