/**
 * WebGpuCloudWeather.web.ts — WebGL2 엔진과 **같은 구름 분포**(24 km 날씨 타일)를 WebGPU 엔진의 저·중·상층에 넘깁니다.
 *
 * - 층 목록(종류 · 운량 · 밑면 · 두께 · 바람)은 `buildLiveScene`, 무늬는 `getOrBakeWeatherCpu`(네이티브 WASM 굽기 · 디스크 캐시 공유).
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
  getOrBakeWeatherCpu,
  physRenderComp,
  weatherPlanForOptions,
  type VolumetricOptions,
} from '../engine/volumetric/volumetricSceneCore';
import type { WebGpuCloudLane, WebGpuCloudWeatherData } from './webgpuTypes';

/** 중 · 상층에서 함께 그리는 최대 층 수(셰이더의 `lanes` 배열 크기와 같아야 함). */
export const WEBGPU_CLOUD_LANES = 3;

const OPTIONS: VolumetricOptions = { ...DEFAULT_VOLUMETRIC_OPTIONS, genus: true, flow: true, flowUv: true, physics: true, macro: 1 };
/** 빙정 비율 — 매끈한 밀도식(문턱 없음)과 위상함수를 고르는 값. */
const ICE_FRAC: Record<string, number> = { ci: 1, cs: 1, cc: 0.8 };

/** 비를 내리는 판구름(소나기구름 cu · cb 는 틈이 있는 것이 맞아 뺌). */
const SHEET_GENERA = new Set<string>(['ns', 'st', 'sc', 'as']);

/** 구름 분포를 계산(필요하면 굽기)합니다. 취소되거나 굽기가 실패하면 null. */
export async function loadWebGpuCloudWeather(
  args: LiveSceneArgs,
  cancelled: () => boolean,
): Promise<WebGpuCloudWeatherData | null> {
  // fill: 흐린 날 저·중층을 파동 장 한 층으로 합치는 WebGL2 전용 경로 — 여기서는 층을 나눠 받습니다.
  const scene = buildLiveScene({ ...args, fill: false });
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
  let hasLow = false;
  let midHighCount = 0;
  for (let i = 0; i < plan.inputs.length; i++) {
    const L = plan.inputs[i];
    const g: GenusLayer | null = plan.gl[i];
    const band = bandOfInput(L);
    if (!g) continue;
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

  // 비가 내리는 자리의 하늘은 비를 내리는 판구름이 덮고 있음 — WebGL2 의 채우기(fillProfileOf)와 같은 식을 가장 짙은 판구름 한 층에.
  const rainClose = rainColumnClosure(scene.obs?.precipitation);
  const sheet = rainClose > 0 ? lanes.filter((l) => SHEET_GENERA.has(l.genus)).sort((x, y) => y.cover - x.cover)[0] : undefined;
  if (sheet) sheet.rainClose = rainClose;

  const base = { tileKm: GENUS_TILE_KM, sceneMs: args.date.getTime(), lanes };
  if (lanes.length === 0) return { ...base, key: 'clear', size: 1, rgba: new Uint8Array(4) };

  const started = Date.now();
  const entry = await getOrBakeWeatherCpu(plan, OPTIONS, () => 12, cancelled);
  if (cancelled()) return null;
  if (!entry) {
    console.warn('[WebGpuCloudWeather] 구름 분포 굽기 실패');
    return null;
  }
  if (Date.now() - started > 50) console.log(`[WebGpuCloudWeather] 분포 ${Date.now() - started}ms`);
  return { ...base, key: plan.key, size: entry.S, rgba: entry.data };
}

/** 세포 무늬(RGB) + 가장자리 잡음(A) 256² 반복 타일 — WebGL2 와 같은 바이트. */
export function cloudNoiseTileData(): { size: number; rgba: Uint8Array } {
  const img = noiseTile().image as { data: Uint8Array; width: number };
  return { size: img.width, rgba: img.data };
}
