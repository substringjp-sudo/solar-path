/**
 * WebGpuCloudWeather.web.ts — 날씨를 WebGPU 엔진의 구름 값으로 옮깁니다(그리기 · 굽기는 WebGpuCloudDist).
 *
 * - 층 목록(종류 · 운량 · 밑면 · 두께 · 바람)은 `buildLiveScene` 이 합치기까지 끝낸 것을 **그대로** 받음(여기서 층을 빼거나 나누지 않음).
 *   흐린 날 저 · 중층을 합친 채우기 덱은 앱과 같은 파동 장(`getOrBakeWaveCpu`).
 * - 날씨 타일 · 넓은 운량 장 · 문턱 표의 값도 앱의 함수(`weatherTileChannels` · `buildMacroTexAsync` · `analyticalMacroThresholdTable`) 그대로.
 * - 소광 · 연직 단면은 앱과 같은 물리 값(`layerPhysics`).
 */
import { cellLanes, noiseTile } from '../engine/volumetric/cloudCells';
import { flowParam } from '../engine/volumetric/cloudFlowShader';
import { GENUS, type GenusLayer } from '../engine/volumetric/cloudGenusParams';
import { genusEnvelope, genusLayerShape } from '../engine/volumetric/cloudGenusShaders';
import { fibrousOf, layerPhysics } from '../engine/volumetric/cloudPhysics';
import { buildLiveScene } from '../engine/volumetric/liveScene';
import { type LiveSceneArgs } from '../engine/volumetric/liveSceneBase';
import { cloudAirOf } from '../engine/volumetric/cloudWeather';
import {
  DEFAULT_VOLUMETRIC_OPTIONS,
  bandOfInput,
  getOrBakeWaveCpu,
  physRenderComp,
  weatherPlanForOptions,
  type VolumetricOptions,
  waveKey,
} from '../engine/volumetric/volumetricSceneCore';
import type { WaveParams } from '../engine/volumetric/cloudWave';
import { packSpatialThermoRgba } from '../utils/weather/spatialThermoField';
import type { DataTexture } from 'three';
import { analyticalMacroThresholdTable, gpuTileDPowOf, weatherTileChannels } from '../engine/volumetric/gpuWeatherTile';
import { buildMacroTexAsync, MACRO_EXTENT_KM, macroRingSamplesOf, macroSigOf, type MacroSamples } from '../engine/volumetric/macroInput';
import { makeMacroLutTexture, updateMacroPairTexture } from '../engine/volumetric/macroShader';
import { cloudSkyOf } from './WebGpuSkyLight.web';
import type { CloudDistLayers, CloudDistMacro, Lane4 } from './WebGpuCloudDistValues.web';
import type { WebGpuCloudLane, WebGpuCloudWeatherData, WebGpuWaveDeck } from './webgpuTypes';

/** 중 · 상층에서 함께 그리는 최대 층 수(셰이더의 `lanes` 배열 크기와 같아야 함). */
export const WEBGPU_CLOUD_LANES = 3;

const OPTIONS: VolumetricOptions = { ...DEFAULT_VOLUMETRIC_OPTIONS, genus: true, flow: true, flowUv: true, physics: true, macro: 1 };

const NO_PROFILE = [0, 0, 0, 0] as const;
const turbulenceOf = (g: GenusLayer | null | undefined): number => (g?.opts as { turbulence?: number } | undefined)?.turbulence ?? 0.45;

/** 하늘빛 가림 · 위층을 지난 직사광(cloudGenusShaders.setGenusUniforms 의 genusAO · genusBeamTransmittance 와 같은 값). */
const lightOf = (g: GenusLayer) => ({ ao: g.opts?.ao ?? GENUS[g.genus].ao, beamT: (g.opts as { beamTransmittance?: number } | undefined)?.beamTransmittance ?? 1 });

type LiveScene = ReturnType<typeof buildLiveScene>;
type WaveLayer = Omit<WebGpuWaveDeck, 'half16' | 'n' | 'nz' | 'halfM' | 'tau' | 'chi' | 'edge'> & { params: WaveParams; densityScale: number; thicknessM: number };

/** 공통 층 목록(`scene.input.layers`)을 셰이더 값으로 옮깁니다 — 층마다 하나씩, 순서대로. */
export function webGpuLayersOf(scene: LiveScene) {
  const input = scene.input;
  const plan = weatherPlanForOptions(OPTIONS, input, false);
  const cells = cellLanes(plan.gl, input.layers.slice(0, 4).map((L) => L.cover), plan.inputs.map((L) => L.thicknessM ?? 500));

  const lanes: WebGpuCloudLane[] = [];
  let wave: WaveLayer | null = null;
  const dist: CloudDistLayers = {
    gl: [0, 1, 2, 3].map((i) => plan.gl[i] ?? null), density: [0, 0, 0, 0], profile: [NO_PROFILE, NO_PROFILE, NO_PROFILE, NO_PROFILE],
    minM: [0, 0, 0, 0], maxM: [0, 0, 0, 0], ice: [0, 0, 0, 0], densPow: [1, 1, 1, 1],
    turbulence: [0, 1, 2, 3].map((i) => turbulenceOf(plan.gl[i])) as Lane4<number>,
    band: [0, 1, 2, 3].map((i) => (plan.inputs[i] ? bandOfInput(plan.inputs[i]) : null)) as CloudDistLayers['band'],
    driftKm: [0, 1, 2, 3].map((i) => plan.inputs[i]?.driftKm ?? null) as CloudDistLayers['driftKm'],
    cells, waveOn: false, moisture: 0, convection: 0,
  };
  const air = cloudAirOf(input.thermo);
  dist.moisture = air.moisture; dist.convection = air.convection;
  let hasLow = false;
  let midHighCount = 0;
  for (let i = 0; i < plan.inputs.length; i++) {
    const L = plan.inputs[i];
    const g: GenusLayer | null = plan.gl[i];
    const band = bandOfInput(L);
    if (!g) continue;
    const wp = i === 0 ? (g.opts as { wave?: WaveParams } | undefined)?.wave : undefined;
    if (wp) {
      const thicknessM = L.thicknessM ?? wp.thickM;
      wave = {
        key: waveKey(wp), params: wp, genus: g.genus, cover: input.layers[i]?.cover ?? L.cover, baseKm: L.baseKm, topKm: L.baseKm + thicknessM / 1000, thicknessM,
        densityScale: L.opts?.densityScale ?? GENUS[g.genus].densityScale, sigmaPerKm: 0, profBaseM: wp.baseM, profThickM: wp.thickM,
        windKmh: [flowParam(g, 'windU', 0), flowParam(g, 'windV', 0)], driftKm: [L.driftKm?.[0] ?? 0, L.driftKm?.[1] ?? 0], ...lightOf(g),
      };
      dist.waveOn = true;
      dist.density[0] = wave.densityScale;
      dist.minM[0] = L.baseKm * 1000; dist.maxM[0] = L.baseKm * 1000 + thicknessM;
      continue;
    }
    if (band === 'low') {
      if (hasLow) continue;
      hasLow = true;
    } else {
      if (midHighCount >= WEBGPU_CLOUD_LANES) continue;
      midHighCount++;
    }

    const env = genusEnvelope(g);
    const shape = genusLayerShape(g, true);
    const thicknessM = Math.max(100, L.thicknessM ?? shape.height);
    const explicit = typeof L.opts?.densityScale === 'number' && Number.isFinite(L.opts.densityScale) ? L.opts.densityScale : undefined;
    const raw = layerPhysics(g.genus, (L.physBaseKm ?? L.baseKm) * 1000, thicknessM, input.thermo, env);
    const phys = raw && Number.isFinite(raw.betaTop) && raw.betaTop >= 0 && raw.profile.every(Number.isFinite) ? raw : null;
    const pb = g.opts?.profileBase ?? GENUS[g.genus].profileBase ?? 0.25;
    const baseKm = phys && L.physBaseKm != null ? L.physBaseKm : L.baseKm;

    const lane: WebGpuCloudLane = {
      band,
      genus: g.genus,
      cover: g.visCover ?? input.layers[i]?.cover ?? L.cover,
      channel: i,
      baseKm,
      topKm: baseKm + thicknessM / 1000,
      sigmaPerKm: 1000 * (explicit ?? (phys ? phys.betaTop * physRenderComp(g.genus) : shape.densityScale)),
      profile: phys ? [phys.profile[0], phys.profile[1], phys.profile[2], phys.profile[3]] : [0, 0, 1 - pb, pb],
      ice: fibrousOf(g.genus),
      mode: flowParam(g, 'flowMode', env.mode),
      edge: flowParam(g, 'flowEdge', env.edge),
      envBase: env.base,
      envTop: flowParam(g, 'flowTop', env.top),
      densPow: flowParam(g, 'densPow', 1),
      floor: flowParam(g, 'flowFloor', 0),
      erode: flowParam(g, 'flowErode', 0),
      carve: flowParam(g, 'flowCarve', 0),
      wisp: flowParam(g, 'flowWisp', 0),
      windKmh: [flowParam(g, 'windU', 0), flowParam(g, 'windV', 0)],
      driftKm: [L.driftKm?.[0] ?? 0, L.driftKm?.[1] ?? 0],
      cellAmp: cells.amp[i] ?? 0,
      cellLamKm: cells.lam[i] ?? 1,
      ...lightOf(g),
    };
    lanes.push(lane);
    dist.density[i] = lane.sigmaPerKm / 1000;
    dist.profile[i] = lane.profile;
    dist.minM[i] = lane.baseKm * 1000; dist.maxM[i] = lane.topKm * 1000;
    dist.ice[i] = lane.ice;
    dist.densPow[i] = lane.densPow;
  }

  return { plan, lanes, wave, dist };
}

const macroCache = new Map<string, DataTexture>();
async function macroTex(samples: MacroSamples, n: number): Promise<DataTexture> {
  const key = macroSigOf(samples, n, MACRO_EXTENT_KM);
  const hit = macroCache.get(key);
  if (hit) return hit;
  const tex = await buildMacroTexAsync(samples, n, MACRO_EXTENT_KM);
  macroCache.set(key, tex);
  if (macroCache.size > 6) macroCache.delete(macroCache.keys().next().value as string);
  return tex;
}

/** 예보 고리 → 넓은 운량 장의 입력(두 시각 · 문턱 표 · 지역별 공기). 고리가 없으면 null. */
async function macroOf(input: LiveScene['input'], plan: ReturnType<typeof weatherPlanForOptions>, dist: CloudDistLayers): Promise<CloudDistMacro | null> {
  const a = macroRingSamplesOf(input.macro);
  const bands = Object.keys(a) as (keyof MacroSamples)[];
  if (!bands.length) return null;
  const b = macroRingSamplesOf(input.macroNext);
  const n = OPTIONS.macroN;
  const texA = await macroTex(a, n);
  const texB = Object.keys(b).length ? await macroTex(b, n) : texA;
  const tables = [0, 1, 2, 3].map((i) => {
    const band = dist.band[i];
    if (!band || !a[band]) return null;
    return analyticalMacroThresholdTable(plan.gl[i]?.cover ?? plan.plain[i] ?? 0, gpuTileDPowOf(plan.gl[i], !!plan.flow));
  });
  const lut = makeMacroLutTexture(tables).image.data as Uint8Array;
  const sf = input.spatialThermo ?? null;
  return {
    key: `${macroSigOf(a, n, MACRO_EXTENT_KM)}#${macroSigOf(b, n, MACRO_EXTENT_KM)}#${lut.join()}#${sf?.signature ?? ''}`,
    pair: updateMacroPairTexture(texA, texB, null, n).image.data as Uint8Array,
    n, lut, extentKm: MACRO_EXTENT_KM, spanMs: input.macroSpanMs, bands,
    thermo: sf ? { n: sf.n, rgba: packSpatialThermoRgba(sf) as Uint8Array } : null,
  };
}

/** 구름 분포의 입력을 계산합니다. 취소되거나 굽기가 실패하면 null. */
export async function loadWebGpuCloudWeather(
  args: LiveSceneArgs,
  cancelled: () => boolean,
): Promise<WebGpuCloudWeatherData | null> {
  const scene = buildLiveScene(args);
  const { plan, lanes, wave: waveLayer, dist } = webGpuLayersOf(scene);
  const channels = weatherTileChannels(plan, OPTIONS.weatherPeriod);
  const [macro, field] = await Promise.all([
    macroOf(scene.input, plan, dist),
    waveLayer ? getOrBakeWaveCpu(waveLayer.params, waveLayer.key, () => 12, cancelled) : null,
  ]);
  if (cancelled()) return null;
  if (waveLayer && !field) {
    console.warn('[WebGpuCloudWeather] 채우기 덱 굽기 실패');
    return null;
  }
  let wave: WebGpuWaveDeck | null = null;
  let waveTau: number | undefined;
  if (waveLayer && field) {
    const { params, densityScale, thicknessM, ...rest } = waveLayer;
    // 관측 · 예보 일사로 잰 기둥 광학두께가 있으면 그것에 맞춤(volumetricSceneScene.applyScene 과 같은 식: τ = 밀도 배율 × 두께 × colMean).
    const tauModel = densityScale * thicknessM * field.colMean;
    const scale = params.tauTarget && params.tauTarget > 0 && tauModel > 0 ? params.tauTarget / tauModel : 1;
    waveTau = tauModel * scale;
    wave = { ...rest, sigmaPerKm: 1000 * densityScale * scale, n: field.n, nz: field.nz, half16: field.half16, halfM: field.halfM, tau: field.tau, chi: field.chi, edge: field.edge };
  }
  return { sceneMs: args.date.getTime(), lanes, wave, channels, tileKey: JSON.stringify(channels), macro, dist, sky: cloudSkyOf(scene.input, waveTau), haze: scene.input.haze, waveTau };
}

/**
 * 타일은 그대로 두고 층 값(운량 · 높이 · 두께 · 바람)만 지금 시각으로 옮깁니다 — WebGL2 의 `updateContinuousScene`(매 분)과 같은 규칙:
 * 같은 자리에 둘 다 층이 있을 때만 바꾸고, 층이 생기거나 사라지는 것은 다음 시간 칸의 굽기가 맡음.
 */
export function advanceWebGpuCloudLayers(data: WebGpuCloudWeatherData, args: LiveSceneArgs): WebGpuCloudWeatherData {
  const scene = buildLiveScene(args);
  const now = webGpuLayersOf(scene);
  const byChannel = new Map(now.lanes.map((l) => [l.channel, l]));
  const hours = (args.date.getTime() - data.sceneMs) / 3_600_000;
  const drifted = <T extends { windKmh: readonly [number, number]; driftKm: readonly [number, number] }>(l: T): T => ({
    ...l, driftKm: [l.driftKm[0] + l.windKmh[0] * hours, l.driftKm[1] + l.windKmh[1] * hours],
  });
  const wave = data.wave && now.wave
    ? { ...data.wave, cover: now.wave.cover, baseKm: now.wave.baseKm, topKm: now.wave.topKm, windKmh: now.wave.windKmh, driftKm: now.wave.driftKm, ao: now.wave.ao, beamT: now.wave.beamT }
    : data.wave && drifted(data.wave);

  const A = data.dist, B = now.dist;
  const both = [0, 1, 2, 3].map((i) => (data.wave && i === 0 ? !!now.wave : !!A.gl[i] && !!B.gl[i] && byChannel.has(i)));
  const pick = <T,>(a: readonly T[], b: readonly T[]) => [0, 1, 2, 3].map((i) => (both[i] ? b[i] : a[i])) as Lane4<T>;
  const dist: CloudDistLayers = {
    ...B, waveOn: A.waveOn, gl: pick(A.gl, B.gl), density: pick(A.density, B.density), profile: pick(A.profile, B.profile), minM: pick(A.minM, B.minM), maxM: pick(A.maxM, B.maxM),
    ice: pick(A.ice, B.ice), densPow: pick(A.densPow, B.densPow), turbulence: pick(A.turbulence, B.turbulence), band: pick(A.band, B.band),
    cells: { amp: pick(A.cells.amp, B.cells.amp), lam: pick(A.cells.lam, B.cells.lam), dir: pick(A.cells.dir, B.cells.dir) },
    driftKm: pick(A.gl.map((g, i): [number, number] => {
      const [x, y] = A.driftKm[i] ?? [0, 0];
      return g ? [x + flowParam(g, 'windU', 0) * hours, y + flowParam(g, 'windV', 0) * hours] : [x, y];
    }), B.driftKm),
  };
  return { ...data, sceneMs: args.date.getTime(), wave, dist, sky: cloudSkyOf(scene.input, data.waveTau), haze: scene.input.haze, lanes: data.lanes.map((l) => byChannel.get(l.channel) ?? drifted(l)) };
}

/** 세포 무늬(RGB) + 가장자리 잡음(A) 256² 반복 타일 — WebGL2 와 같은 바이트. */
export function cloudNoiseTileData(): { size: number; rgba: Uint8Array } {
  const img = noiseTile().image as { data: Uint8Array; width: number };
  return { size: img.width, rgba: img.data };
}
