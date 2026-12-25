/**
 * WebGpuCloudWeather.web.ts — WebGL2 엔진과 **같은 구름 분포**(24 km 날씨 타일)를 WebGPU 엔진의 저·중·상층에 넘깁니다.
 *
 * - 층 목록(종류 · 운량 · 밑면 · 두께 · 바람)은 `buildLiveScene` 이 합치기까지 끝낸 것을 **그대로** 받아 그리기만 합니다(여기서 층을 빼거나 나누지 않음).
 *   흐린 날 저 · 중층을 합친 채우기 덱은 앱과 같은 파동 장(`getOrBakeWaveCpu`)을 씁니다. 무늬는 `getOrBakeWeatherCpu`(네이티브 WASM 굽기 · 디스크 캐시 공유).
 * - 소광 · 연직 단면은 앱과 같은 물리 값(`layerPhysics`)이고, 셰이더는 그 숫자만 읽습니다(volumetricClouds.wgsl.ts).
 * - 거시 운량 고리(macro: 1)와 `tileCoverEnvelope`로 24 km 날씨 타일 운량을 하루 기준으로 고정해 두고, 실제 층별 운량 문턱은 셰이더에서 자릅니다.
 */
import { cellLanes, noiseTile } from '../engine/volumetric/cloudCells';
import { flowParam } from '../engine/volumetric/cloudFlowShader';
import { GENUS, type GenusLayer } from '../engine/volumetric/cloudGenusParams';
import { genusEnvelope, genusLayerShape } from '../engine/volumetric/cloudGenusShaders';
import { layerPhysics } from '../engine/volumetric/cloudPhysics';
import { buildLiveScene } from '../engine/volumetric/liveScene';
import { rainColumnClosure, type LiveSceneArgs } from '../engine/volumetric/liveSceneBase';
import {
  DEFAULT_VOLUMETRIC_OPTIONS,
  GENUS_TILE_KM,
  bandOfInput,
  getOrBakeWaveCpu,
  getOrBakeWeatherCpu,
  physRenderComp,
  weatherPlanForOptions,
  type VolumetricOptions,
  waveKey,
} from '../engine/volumetric/volumetricSceneCore';
import type { WaveParams } from '../engine/volumetric/cloudWave';
import type { WebGpuCloudLane, WebGpuCloudWeatherData, WebGpuWaveDeck } from './webgpuTypes';

/** 중 · 상층에서 함께 그리는 최대 층 수(셰이더의 `lanes` 배열 크기와 같아야 함). */
export const WEBGPU_CLOUD_LANES = 3;

const OPTIONS: VolumetricOptions = { ...DEFAULT_VOLUMETRIC_OPTIONS, genus: true, flow: true, flowUv: true, physics: true, macro: 1 };
/** 빙정 비율 — 매끈한 밀도식(문턱 없음)과 위상함수를 고르는 값. */
const ICE_FRAC: Record<string, number> = { ci: 1, cs: 1, cc: 0.8 };

/** 비를 내리는 판구름(소나기구름 cu · cb 는 틈이 있는 것이 맞아 뺌). */
const SHEET_GENERA = new Set<string>(['ns', 'st', 'sc', 'as']);

type LiveScene = ReturnType<typeof buildLiveScene>;
type WaveLayer = Omit<WebGpuWaveDeck, 'half16' | 'n' | 'nz' | 'halfM' | 'tau' | 'chi' | 'edge'> & { params: WaveParams; densityScale: number; thicknessM: number };

/** 공통 층 목록(`scene.input.layers`)을 셰이더 값으로 옮깁니다 — 층마다 하나씩, 순서대로. */
export function webGpuLayersOf(scene: LiveScene) {
  const input = scene.input;
  let planInput = input;
  if (!input.macro) {
    const env: Partial<Record<'low' | 'mid' | 'high', number>> = { ...input.tileCoverEnvelope };
    for (const L of input.layers) {
      if (L.genus && L.cover > 0) {
        const b = bandOfInput(L);
        env[b] = Math.max(env[b] ?? 0, 0.96);
      }
    }
    planInput = { ...input, macro: {}, tileCoverEnvelope: env };
  }
  const plan = weatherPlanForOptions(OPTIONS, planInput, false);
  const cells = cellLanes(plan.gl, input.layers.slice(0, 4).map((L) => L.cover), plan.inputs.map((L) => L.thicknessM ?? 500));

  const lanes: WebGpuCloudLane[] = [];
  let wave: WaveLayer | null = null;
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
        windKmh: [flowParam(g, 'windU', 0), flowParam(g, 'windV', 0)], driftKm: [L.driftKm?.[0] ?? 0, L.driftKm?.[1] ?? 0],
      };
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

    lanes.push({
      band,
      genus: g.genus,
      cover: g.visCover ?? input.layers[i]?.cover ?? L.cover,
      channel: i,
      baseKm,
      topKm: baseKm + thicknessM / 1000,
      sigmaPerKm: 1000 * (explicit ?? (phys ? phys.betaTop * physRenderComp(g.genus) : shape.densityScale)),
      profile: phys ? [phys.profile[0], phys.profile[1], phys.profile[2], phys.profile[3]] : [0, 0, 1 - pb, pb],
      ice: ICE_FRAC[g.genus] ?? 0,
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
    });
  }

  // 비가 내리는 자리의 하늘은 비를 내리는 판구름이 덮고 있음 — 채우기 덱이 있으면 그 단면(fillProfileOf)이 이미 닫혔으므로 쓰지 않음.
  const rainClose = wave ? 0 : rainColumnClosure(scene.obs?.precipitation);
  const sheet = rainClose > 0 ? lanes.filter((l) => SHEET_GENERA.has(l.genus)).sort((x, y) => y.cover - x.cover)[0] : undefined;
  if (sheet) sheet.rainClose = rainClose;

  return { plan, lanes, wave };
}

const driftClock = (args: LiveSceneArgs) => ({ tileKm: GENUS_TILE_KM, sceneMs: args.date.getTime() });

/** 구름 분포를 계산(필요하면 굽기)합니다. 취소되거나 굽기가 실패하면 null. */
export async function loadWebGpuCloudWeather(
  args: LiveSceneArgs,
  cancelled: () => boolean,
): Promise<WebGpuCloudWeatherData | null> {
  const { plan, lanes, wave: waveLayer } = webGpuLayersOf(buildLiveScene(args));
  const base = { ...driftClock(args), lanes, wave: null };
  if (lanes.length === 0 && !waveLayer) return { ...base, key: 'clear', size: 1, rgba: new Uint8Array(4) };

  const started = Date.now();
  const [entry, field] = await Promise.all([
    lanes.length ? getOrBakeWeatherCpu(plan, OPTIONS, () => 12, cancelled) : null,
    waveLayer ? getOrBakeWaveCpu(waveLayer.params, waveLayer.key, () => 12, cancelled) : null,
  ]);
  if (cancelled()) return null;
  if ((lanes.length > 0 && !entry) || (waveLayer && !field)) {
    console.warn('[WebGpuCloudWeather] 구름 분포 굽기 실패');
    return null;
  }
  if (Date.now() - started > 50) console.log(`[WebGpuCloudWeather] 분포 ${Date.now() - started}ms`);
  let wave: WebGpuWaveDeck | null = null;
  if (waveLayer && field) {
    const { params, densityScale, thicknessM, ...rest } = waveLayer;
    // 관측 · 예보 일사로 잰 기둥 광학두께가 있으면 그것에 맞춤(volumetricSceneScene.applyScene 과 같은 식: τ = 밀도 배율 × 두께 × colMean).
    const tauModel = densityScale * thicknessM * field.colMean;
    const scale = params.tauTarget && params.tauTarget > 0 && tauModel > 0 ? params.tauTarget / tauModel : 1;
    wave = { ...rest, sigmaPerKm: 1000 * densityScale * scale, n: field.n, nz: field.nz, half16: field.half16, halfM: field.halfM, tau: field.tau, chi: field.chi, edge: field.edge };
  }
  return { ...base, wave, key: entry ? plan.key : 'empty', size: entry?.S ?? 1, rgba: entry?.data ?? new Uint8Array(4) };
}

/**
 * 무늬는 그대로 두고 층 값(운량 · 높이 · 두께 · 바람)만 지금 시각으로 옮깁니다 — WebGL2 의 `updateContinuousScene`(매 분)과 같은 규칙:
 * 같은 자리에 둘 다 층이 있을 때만 바꾸고, 층이 생기거나 사라지는 것은 다음 시간 칸의 굽기가 맡음.
 */
export function advanceWebGpuCloudLayers(data: WebGpuCloudWeatherData, args: LiveSceneArgs): WebGpuCloudWeatherData {
  const now = webGpuLayersOf(buildLiveScene(args));
  const byChannel = new Map(now.lanes.map((l) => [l.channel, l]));
  const hours = (args.date.getTime() - data.sceneMs) / 3_600_000;
  const drifted = <T extends { windKmh: readonly [number, number]; driftKm: readonly [number, number] }>(l: T): T => ({
    ...l, driftKm: [l.driftKm[0] + l.windKmh[0] * hours, l.driftKm[1] + l.windKmh[1] * hours],
  });
  const wave = data.wave && now.wave
    ? { ...data.wave, cover: now.wave.cover, baseKm: now.wave.baseKm, topKm: now.wave.topKm, windKmh: now.wave.windKmh, driftKm: now.wave.driftKm }
    : data.wave && drifted(data.wave);
  return { ...data, ...driftClock(args), wave, lanes: data.lanes.map((l) => byChannel.get(l.channel) ?? drifted(l)) };
}

/** 세포 무늬(RGB) + 가장자리 잡음(A) 256² 반복 타일 — WebGL2 와 같은 바이트. */
export function cloudNoiseTileData(): { size: number; rgba: Uint8Array } {
  const img = noiseTile().image as { data: Uint8Array; width: number };
  return { size: img.width, rgba: img.data };
}
