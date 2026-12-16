/**
 * cloudGenus.ts — 구름 **종류별** 형태 모형(문서 §124, 2026-10-03).
 *
 * legacy 볼륨 구름은 층마다 같은 잡음(덩어리)을 운량 문턱으로 자를 뿐이라, 어떤 층이든 같은 모양 —
 * 판정기(CLIP, 사진 170장에서 종류 0.78 적중)가 대조군 렌더 4장을 **모두 적운**으로 봤습니다.
 * 사용자: "맑은 날, 흐린 날, … 권적운, 적란운 등 수많은 구름의 형태를 보면 현재와 전혀 맞지 않음".
 *
 * 바꾸는 것은 셰이더의 **날씨 단계**뿐입니다(빛·행진은 legacy 그대로):
 *  1) 수평 무늬를 종류마다 따로 만듭니다(CPU, 주기 경계 텍스처):
 *     적운 = 떨어진 세포(봉우리 여럿) · 고적운 = 잔 세포 + 물결 · 권운 = 바람 방향 결 · 층적운 = 닫힌 세포.
 *  2) 날씨 채널 값 d ∈ [0,1] = **그 자리 구름 기둥의 꼭대기 높이**(층 두께 대비). 셰이더는 층 안 높이 hf 에서
 *     d 가 단면 문턱 1 − hs(hf) 를 넘는 곳에 구름을 둡니다.
 *       dome(적운·층적운): hs = 램프(밑면) · (1 − hf)^top  → 밑면이 평평하고 꼭대기 = d (p=1)
 *       lens(고적운):     hs = 1 − |2hf − 1|^top          → 가운데가 두꺼운 렌즈
 *  3) 하늘빛 가림: 꼭대기·가장자리에서 안으로 들어간 깊이만큼 하늘빛을 줄입니다(밑면·그늘 면).
 *  4) 날씨 좌표를 정육면체 구면 대신 관측점 접평면으로 — 가나자와는 정육면체 모서리 근처라 원래 좌표가
 *     남북·동서로 1.6배 다르게 늘어났습니다(세포가 타원).
 *
 * 웹 시제품(하네스)과 같은 계산입니다. GLSL 문자열 안에 백틱을 쓰지 않습니다.
 */
import type { GenusKey } from './cloudGenusKey';
import { perfMark } from '../../utils/perf/appPerf';
import { DataTexture, LinearFilter, LinearMipMapLinearFilter, NoColorSpace, RepeatWrapping, RGBAFormat, UnsignedByteType } from 'three';
import { FLOW_DEFAULTS, FLOW_D_POW, flowComposeSteps, flowCoreSteps, flowLayerWeightsOf, newFlowCore, normalizeTemplate, quantileHist, rankNormalize, rankNormalizeSteps, type FlowCore, type FlowSceneParams } from './cloudFlow';
import { GenusLayer, fp, param } from './cloudGenusParams';
import { FieldPx, fbm, quantile } from './cloudGenusNoise';
import { FIELDS, alignedFbm, morphField } from './cloudGenusFields';
import { stratiformField } from './cloudGenusSheets';
export * from './cloudGenusParams';
export { morphField, morphShapeOpts, morphCoverIn } from './cloudGenusFields';

/**
 * 흐름 구름 전용 연속 결·난류 생성기(보로노이 구슬 FIELDS 를 쓰지 않음) — 바람 방향으로 이어진 띠와
 * 다중 스케일 능선 난류(1 − |2n − 1|) 및 도메인 워프를 생성해 flowComposeSteps 의 q0·z0n 에 합성합니다.
 */
function flowDetailField(S: number, tileKm: number, seed: number, L: GenusLayer, flow: FlowSceneParams): FieldPx {
  const tGenus = ((L.opts as { tileGenus?: GenusKey } | undefined)?.tileGenus ?? L.genus) as GenusKey;
  const windDeg = flow.windDeg ?? param(L, 'windDeg') ?? 30;
  const warpU = fbm(8, 3, seed + 11), warpV = fbm(8, 3, seed + 13);
  const fineWarpU = fbm(20, 2, seed + 17), fineWarpV = fbm(20, 2, seed + 19);
  if (tGenus === 'ci') {
    const band = alignedFbm(windDeg, 12, 2.5, tileKm, 3, seed + 1);
    const fib = alignedFbm(windDeg, 4, 0.25, tileKm, 2, seed + 7);
    return (x, y) => {
      const u0 = (x + 0.5) / S, v0 = (y + 0.5) / S;
      const u = u0 + (warpU(u0, v0) - 0.5) * 0.08, v = v0 + (warpV(u0, v0) - 0.5) * 0.08;
      const r = 1 - Math.abs(2 * fib(u, v) - 1);
      return band(u, v) * (0.25 + 0.75 * r * r * r);
    };
  }
  if (tGenus === 'sc' || tGenus === 'ac') {
    const cellKm = tGenus === 'ac' ? 0.8 : 2.0;
    const band = alignedFbm(windDeg, cellKm * 3.5, cellKm * 0.9, tileKm, 3, seed + 3);
    const coarse = fbm(Math.max(4, Math.round(tileKm / (cellKm * 1.3))), 3, seed + 5);
    const fine = fbm(Math.max(10, Math.round(tileKm / (cellKm * 0.35))), 3, seed + 7);
    const shred = alignedFbm(windDeg + 18, cellKm * 1.6, cellKm * 0.28, tileKm, 2, seed + 23);
    return (x, y) => {
      const u0 = (x + 0.5) / S, v0 = (y + 0.5) / S;
      const u = u0 + (warpU(u0, v0) - 0.5) * 0.11 + (fineWarpU(u0, v0) - 0.5) * 0.04;
      const v = v0 + (warpV(u0, v0) - 0.5) * 0.11 + (fineWarpV(u0, v0) - 0.5) * 0.04;
      const ridge1 = Math.pow(1 - Math.abs(2 * coarse(u, v) - 1), 1.35);
      const ridge2 = Math.pow(1 - Math.abs(2 * shred(u, v) - 1), 1.5);
      return 0.34 * band(u, v) + 0.34 * ridge1 + 0.18 * ridge2 + 0.14 * fine(u, v);
    };
  }
  const cellKm = tGenus === 'cb' ? 6.0 : tGenus === 'cg' ? 3.2 : 1.9;
  const macro = fbm(Math.max(2, Math.round(tileKm / (cellKm * 1.8))), 3, seed + 3);
  const eddy = fbm(Math.max(5, Math.round(tileKm / (cellKm * 0.7))), 3, seed + 5);
  const detail = alignedFbm(windDeg, cellKm * 1.6, cellKm * 0.42, tileKm, 3, seed + 7);
  const filament = alignedFbm(windDeg - 15, cellKm * 1.1, cellKm * 0.24, tileKm, 2, seed + 29);
  return (x, y) => {
    const u0 = (x + 0.5) / S, v0 = (y + 0.5) / S;
    const u = u0 + (warpU(u0, v0) - 0.5) * 0.11 + (fineWarpU(u0, v0) - 0.5) * 0.045;
    const v = v0 + (warpV(u0, v0) - 0.5) * 0.11 + (fineWarpV(u0, v0) - 0.5) * 0.045;
    const ridge = Math.pow(1 - Math.abs(2 * eddy(u, v) - 1), 1.4);
    const shred = Math.pow(1 - Math.abs(2 * filament(u, v) - 1), 1.55);
    return 0.34 * macro(u, v) + 0.32 * ridge + 0.18 * detail(u, v) + 0.16 * shred;
  };
}

const FLOW_CORE_CACHE_MAX = 8;
const flowCoreCache = new Map<string, FlowCore>();

interface CachedBaseField {
  raw: Float32Array;
  grown: Float32Array | null;
  nz: number;
  s90?: number;
  hoursUsed?: number;
  umax?: number;
}
const LAYER_BASE_FIELD_CACHE_MAX = 24;
const layerBaseFieldCache = new Map<string, CachedBaseField>();
const FLOW_TEMPLATE_CACHE_MAX = 16;
const flowTemplateCache = new Map<string, Float32Array>();

function layerPatternKey(
  L: GenusLayer,
  S: number,
  tileKm: number,
  seed: number,
  k: number,
  flow: FlowSceneParams | null,
): string {
  const useFlow = !!flow && (fp(L, 'flow') ?? 0) > 0;
  const o = (L.opts ?? {}) as Record<string, unknown>;
  const {
    beamTransmittance: _bt,
    sunGap: _sg,
    macroGradX: _gx,
    macroGradY: _gy,
    wave: _wv,
    billow: _bl,
    skelGeom: _sk,
    densityScale: _ds,
    ao: _ao,
    thru: _th,
    base: _bs,
    top: _tp,
    domePow: _dp,
    topQuantile: _tq,
    flowDPow: _fdp,
    profileBase: _pb,
    flowCoreWindU: _fcu,
    flowCoreWindV: _fcv,
    flowCoreAniso: _fca,
    flowMode: _fm,
    flowTop: _ft,
    flowEdge: _fe,
    edge: _ed,
    spectralSigmaKm: _ssk,
    flowLifeSec: _fls,
    haloWeight: _hw,
    powderWeight: _pw,
    effectiveG: _eg,
    tileGenus: _tg,
    flowTilt: _fti,
    densPow: _fd,
    flowErode: _fer,
    flowCarve: _fc,
    flowGrain: _fg,
    flowWisp: _fw,
    flowFloor: _ffl,
    ...patternOpts
  } = o;
  if (useFlow) delete patternOpts.spacingKm;
  const keyGenus = (typeof _tg === 'string' && _tg ? _tg : L.genus) as GenusKey;
  return JSON.stringify([keyGenus, S, tileKm, seed, k, useFlow ? flow : 0, patternOpts]);
}

function* genusWeatherSteps(
  data: Uint8Array, layers: (GenusLayer | null)[], S: number, tileKm: number, seed: number, plainCover: number[],
  flow: FlowSceneParams | null = null,
  stats: { s90?: number; hoursUsed?: number; umax?: number; stage?: string; hits?: string[] } = {},
  /** 네이티브(C++)가 미리 계산해 둔 판구름 원시장(층 번호 → S×S float32). 있으면 JS 계산을 건너뜀 — 값은 같음(맥북 비교 0 칸 차이). */
  preRaw?: Map<number, Float32Array>,
  /** 네이티브(C++)가 이미 RGBA 채널까지 굽기를 끝낸 비트마스크(1<<k). */
  skipMask = 0,
): Generator<void, void, void> {
  const ROWS = 16;
  // 계측: 몰아 주는 쪽(makeGenusWeatherAsync)이 조각 시간을 지금 단계 이름으로 나눠 셉니다. 캐시 적중은 hits 에.
  const hit = (h: string) => { (stats.hits ??= []).push(h); };
  // §130 흐름 핵은 장면당 하나 — 첫 흐름 층에서 늦게 만들어 모든 층이 같은 변위 지도를 씁니다.
  let core: FlowCore | null = null;
  for (let k = 0; k < plainCover.length; k++) {
    if ((skipMask & (1 << k)) !== 0) continue;
    const c = plainCover[k];
    if (!(c > 0) || k > 3 || layers[k]) continue;
    stats.stage = '기본잡음';
    const f = fbm(Math.max(2, Math.round(tileKm / 1.5)), 4, seed + 77 + k);
    const v = new Float32Array(S * S);
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) v[y * S + x] = f((x + 0.5) / S, (y + 0.5) / S);
      if (y % ROWS === ROWS - 1) yield;
    }
    const th = quantile(v, 1 - c);
    yield;
    for (let i = 0; i < S * S; i++) data[i * 4 + k] = Math.round(Math.min(1, Math.max(0, 0.5 + (v[i] - th) * 2)) * 255);
  }
  for (let k = 0; k < layers.length; k++) {
    if ((skipMask & (1 << k)) !== 0) continue;
    const L = layers[k];
    if (!L || !(L.cover > 0) || k > 3) continue;
    // Note: 3D wave 레이어는 근거리 셰이더에서 R 채널을 덮어쓰지만, 원거리 2D(far2D) 및 macroThresholdTable LUT는
    // localWeather R 채널 분포를 그대로 읽으므로(모두 255면 gMS=1.0이 되어 L0 소멸) 정상 2D 합성을 수행합니다.
    const useFlow = !!flow && (fp(L, 'flow') ?? 0) > 0;
    const pKey = layerPatternKey(L, S, tileKm, seed, k, flow);
    let baseEntry = layerBaseFieldCache.get(pKey);
    if (baseEntry) {
      hit(`층${k}무늬`);
      layerBaseFieldCache.delete(pKey);
      layerBaseFieldCache.set(pKey, baseEntry);
      if (baseEntry.s90 !== undefined) {
        stats.s90 = baseEntry.s90;
        stats.hoursUsed = baseEntry.hoursUsed;
        stats.umax = baseEntry.umax;
      }
    } else {
      const raw = new Float32Array(S * S);
      if (useFlow && flow && (fp(L, 'flowLaminar') ?? 0) > 0) {
        // 안정층 판 구름: 장면 공통 소용돌이 대신 전단·안정도 원리의 무늬(stratiformField). d 매핑(순위)은 흐름 층과 같게.
        stats.stage = '판구름무늬';
        const pre = preRaw?.get(k);
        if (pre && pre.length === raw.length) {
          raw.set(pre);
          yield;
        } else {
          const px = stratiformField(S, tileKm, (fp(L, 'flowSeed') ?? seed) + k * 101, L);
          for (let y = 0; y < S; y++) {
            for (let x = 0; x < S; x++) raw[y * S + x] = px(x, y);
            if (y % ROWS === ROWS - 1) yield;
          }
        }
      } else if (useFlow && flow) {
        // §130 흐름 층: 정적 보로노이 FIELDS 를 거치지 않고, 흐름 핵(q₀·ζ̂₀·D)과 연속 난류 결(flowDetailField)을 바로 합성합니다.
        if (!core) {
          const cKey = JSON.stringify([flow, tileKm]);
          const cachedCore = flowCoreCache.get(cKey);
          if (cachedCore) {
            hit('흐름핵');
            flowCoreCache.delete(cKey);
            flowCoreCache.set(cKey, cachedCore);
            core = cachedCore;
          } else {
            stats.stage = '흐름핵';
            core = newFlowCore(flow.n);
            yield* flowCoreSteps(flow, tileKm, core);
            flowCoreCache.set(cKey, core);
            if (flowCoreCache.size > FLOW_CORE_CACHE_MAX) {
              const oldest = flowCoreCache.keys().next().value;
              if (oldest !== undefined) flowCoreCache.delete(oldest);
            }
          }
          stats.s90 = core.s90; stats.hoursUsed = core.hoursUsed; stats.umax = core.umax;
        }
        const TS = Math.max(64, Math.round(fp(L, 'flowTemplateRes') ?? 128));
        const tSeed = (((L.opts?.seed ?? seed + k * 1000) % 4) + 4) % 4;
        const lo = L.opts as Record<string, unknown> | undefined;
        const tGenus = (typeof lo?.tileGenus === 'string' && lo.tileGenus ? lo.tileGenus : L.genus) as GenusKey;
        const tKey = `${tGenus}|${TS}|${tileKm}|${tSeed}|${lo?.scale ?? ''}|${lo?.detail ?? ''}|${flow.windDeg}`;
        let T = flowTemplateCache.get(tKey);
        if (T) {
          hit(`층${k}템플릿`);
          flowTemplateCache.delete(tKey);
          flowTemplateCache.set(tKey, T);
        } else {
          stats.stage = '흐름무늬템플릿';
          const px = flowDetailField(TS, tileKm, tSeed, L, flow);
          T = new Float32Array(TS * TS);
          for (let y = 0; y < TS; y++) {
            for (let x = 0; x < TS; x++) T[y * TS + x] = px(x, y);
            if (y % ROWS === ROWS - 1) yield;
          }
          normalizeTemplate(T);
          yield;
          flowTemplateCache.set(tKey, T);
          if (flowTemplateCache.size > FLOW_TEMPLATE_CACHE_MAX) {
            const oldest = flowTemplateCache.keys().next().value;
            if (oldest !== undefined) flowTemplateCache.delete(oldest);
          }
        }
        const w = flowLayerWeightsOf(L.opts ?? {}, L.genus, tileKm, 0, L.opts?.shearDzKm ?? 2);
        stats.stage = '흐름합성';
        yield* flowComposeSteps(core, T, TS, S, w, raw);
      } else {
        const lseed = L.opts?.seed ?? seed + k * 1000;
        stats.stage = '종류무늬';
        const px = L.opts?.morph ? morphField(S, tileKm, lseed, L.opts.morph) : FIELDS[L.genus](S, tileKm, lseed, L);
        for (let y = 0; y < S; y++) {
          for (let x = 0; x < S; x++) raw[y * S + x] = px(x, y);
          if (y % ROWS === ROWS - 1) yield;
        }
      }
      let nz = 0;
      for (let i = 0; i < raw.length; i++) if (raw[i] > 0) nz++;
      baseEntry = {
        raw,
        grown: null,
        nz,
        s90: stats.s90,
        hoursUsed: stats.hoursUsed,
        umax: stats.umax,
      };
      layerBaseFieldCache.set(pKey, baseEntry);
      if (layerBaseFieldCache.size > LAYER_BASE_FIELD_CACHE_MAX) {
        const oldest = layerBaseFieldCache.keys().next().value;
        if (oldest !== undefined) layerBaseFieldCache.delete(oldest);
      }
    }
    // 흐름 층은 히스토그램 분위수(정렬과 같은 값, 3배 빠름 — cloudFlow 테스트가 같음을 확인).
    const qf = useFlow ? quantileHist : quantile;
    const pw = param(L, 'domePow');
    if (L.opts?.skeleton && (L.genus === 'cu' || L.genus === 'cg')) {
      const f = baseEntry.raw;
      // §139 뼈대 열기둥: 운량은 생성기(켠 열기둥 Σ면적 + 스커트)가 맞췄으므로 문턱·감마 없이 절대 d. 0 < f < 1/510 도 1 로(스커트 끝).
      for (let i = 0; i < S * S; i++) data[i * 4 + k] = f[i] > 0 ? Math.max(1, Math.round(Math.min(1, f[i]) * 255)) : 0;
      continue;
    }
    if (param(L, 'absolute')) {
      const f = baseEntry.raw;
      // 문턱 없이 장 값 그대로 — 모루처럼 "탑 둘레에만" 있어야 하는 층. cover 는 쓰지 않습니다.
      for (let i = 0; i < S * S; i++) data[i * 4 + k] = Math.round(Math.pow(Math.min(1, Math.max(0, f[i])), pw) * 255);
      continue;
    }
    const isHighCloud = L.genus === 'ci' || L.genus === 'cs';
    const needGrow = !isHighCloud && L.cover < 0.999 && baseEntry.nz > 0 && L.cover > (baseEntry.nz / baseEntry.raw.length) * 0.98;
    let f = baseEntry.raw;
    if (needGrow) {
      stats.stage = '번짐';
      if (!baseEntry.grown) {
        const g = baseEntry.raw.slice();
        yield* growBeyondCapacitySteps(g, S, L.cover);
        baseEntry.grown = g;
        yield;
      }
      f = baseEntry.grown;
    }
    // 흐름 원시장(FlowCore)은 평균 0인 음수(-3~+3)를 포함하므로 -1이 아닌 -Infinity여야 100% 덮임에서 음수 꼬리(~16%)가 빠지지 않습니다.
    stats.stage = '문턱·순위';
    const th = L.cover >= 0.999 ? -Infinity : qf(f, 1 - L.cover);
    yield;
    if (useFlow) {
      // §130 흐름 층: d = 구름 화소 순위^flowDPow(cloudFlow.rankNormalize) — 운량·속과 무관하게 같은 히스토그램. 면적 = 운량 그대로.
      const dd = new Float32Array(S * S);
      yield* rankNormalizeSteps(f, th, fp(L, 'flowDPow') ?? FLOW_D_POW, dd);
      yield;
      // domePow(권운 1.5)는 선형 d 의 히스토그램 손질이었으므로 순위 d 에는 겹쳐 쓰지 않습니다(겹치면 권운 엔트로피 2.6 bit).
      for (let i = 0; i < S * S; i++) data[i * 4 + k] = dd[i] > 0 ? Math.max(1, Math.round(dd[i] * 255)) : 0;
      continue;
    }
    const top = qf(f, param(L, 'topQuantile') ?? 0.997);
    yield;
    // 비흐름 경로에서 cover >= 0.999 일 때 -Infinity 를 그대로 빼면 Infinity/Infinity = NaN 이 되므로 유한 바닥값으로 보정.
    let minF = th;
    if (!Number.isFinite(minF)) {
      let lo = Infinity;
      for (let i = 0; i < f.length; i++) if (f[i] < lo) lo = f[i];
      minF = lo - 1e-4;
    }
    for (let i = 0; i < S * S; i++) {
      const d = f[i] > minF ? Math.min(1, Math.max(1 / 255, (f[i] - minF) / Math.max(1e-6, top - minF))) : 0;
      data[i * 4 + k] = Math.round(Math.pow(d, pw) * 255);
      if ((i & 16383) === 16383) yield;
    }
  }
}

/**
 * §127 운량이 무늬의 최대 덮임을 넘을 때. 세포·띠 무늬(적운 0.305 · 웅대적운 0.428 · 고적운 0.667 · 권운 0.610 — 위에서 본 장 > 0 의
 * 넓이)는 그 밖이 모두 0 이라, 분위수 문턱이 0 에 걸려 운량 50·75·90% 가 같은 그림이었습니다(아래에서 본 적운 면적 0.237 에서 멈춤).
 * 운량이 그 넓이를 넘으면 0 인 곳을 **가장 가까운 구름까지 거리**의 음수로 줄 세워(주기 경계 체임퍼 거리), 문턱이 0 아래로 내려가
 * 세포 둘레부터 얇게 번지게 합니다. 넓이 안의 운량은 장을 바꾸지 않아 이전과 같은 바이트입니다.
 */
function* growBeyondCapacitySteps(f: Float32Array, S: number, cover: number): Generator<void, void, void> {
  let nz = 0;
  for (let i = 0; i < f.length; i++) if (f[i] > 0) nz++;
  if (nz === 0 || cover <= (nz / f.length) * 0.98) return;
  const INF = 1e9, d = new Float32Array(f.length);
  for (let i = 0; i < f.length; i++) d[i] = f[i] > 0 ? 0 : INF;
  const at = (x: number, y: number) => ((y + S) % S) * S + ((x + S) % S);
  // 체임퍼(3·4) 앞뒤 두 번씩 — 주기 경계를 넘는 거리도 잡히게 두 바퀴.
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const i = y * S + x; let v = d[i];
      v = Math.min(v, d[at(x - 1, y)] + 3, d[at(x, y - 1)] + 3, d[at(x - 1, y - 1)] + 4, d[at(x + 1, y - 1)] + 4);
      d[i] = v;
    }
    yield;
    for (let y = S - 1; y >= 0; y--) for (let x = S - 1; x >= 0; x--) {
      const i = y * S + x; let v = d[i];
      v = Math.min(v, d[at(x + 1, y)] + 3, d[at(x, y + 1)] + 3, d[at(x + 1, y + 1)] + 4, d[at(x - 1, y + 1)] + 4);
      d[i] = v;
    }
    yield;
  }
  // 거리 단위: 타일의 1/5(24km 타일이면 4.8km)를 1 로 — 번진 테두리의 기둥 높이 d 가 0.1~0.3 쯤이 되게(장의 최댓값 ≈ 1).
  // 체임퍼 거리는 정수 계단이라 같은 값이 많아(고적운은 0 인 곳 대부분이 구름 바로 옆) 분위수 문턱이 그 값에 걸리면 한 칸도
  // 안 늘었습니다 — 부드러운 잡음(한 칸 미만)을 더해 줄을 풀고 테두리를 고르지 않게 합니다.
  const unit = 3 * S * 0.2, jit = fbm(16, 2, 911);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      if (!(f[i] > 0)) f[i] = -(d[i] + 2.9 * jit((x + 0.5) / S, (y + 0.5) / S)) / unit;
    }
    if ((y & 31) === 31) yield;
  }
}

function weatherTexture(data: Uint8Array, S: number): DataTexture {
  const t = new DataTexture(data, S, S, RGBAFormat, UnsignedByteType);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.minFilter = LinearMipMapLinearFilter; t.magFilter = LinearFilter; t.generateMipmaps = true;
  t.colorSpace = NoColorSpace; t.flipY = false;
  t.needsUpdate = true;
  return t;
}

/** 날씨 텍스처를 한 번에 만듭니다(시험 화면·하네스). */
export function makeGenusWeather(
  layers: (GenusLayer | null)[], S = 256, tileKm = 24, seed = 7,
  /** 종류 없는 채널에 넣을 기본 잡음 운량(0~1) — legacy 기본 모양(순위 문턱 fbm)으로 채웁니다. */
  plainCover: number[] = [],
  /** §130 흐름 핵 매개변수 — null 이면 흐름 없이(이전과 바이트 동일). */
  flow: FlowSceneParams | null = null,
): DataTexture {
  const data = new Uint8Array(S * S * 4);
  const stats = {};
  const it = genusWeatherSteps(data, layers, S, tileKm, seed, plainCover, flow, stats);
  while (!it.next().done) { /* 끝까지 */ }
  const tex = weatherTexture(data, S);
  tex.userData = { ...(tex.userData ?? {}), flow: stats };
  return tex;
}

const NATIVE_GENUS_IDX: Record<GenusKey, number> = {
  cu: 0, cg: 1, cb: 2, ci: 3, cs: 4, st: 5, as: 6, ns: 7, sc: 8, ac: 9, cbanvil: 10,
};

function packWeatherForNative(
  layers: (GenusLayer | null)[], tileKm: number, seed: number, plainCover: number[], flow: FlowSceneParams | null,
): { scalars: number[]; layerSpecs: number[] } {
  const scalars: number[] = new Array(27).fill(0);
  scalars[0] = tileKm;
  scalars[1] = seed;
  scalars[2] = flow ? 1 : 0;
  if (flow) {
    scalars[3] = flow.seed;
    scalars[4] = flow.n;
    scalars[5] = flow.steps;
    scalars[6] = flow.hours;
    scalars[7] = flow.vrms;
    scalars[8] = flow.specPow;
    scalars[9] = flow.kmax;
    scalars[10] = flow.psiEvery;
    scalars[11] = flow.windDeg;
    scalars[12] = flow.aniso;
    scalars[13] = flow.rollDeg ?? 0;
    scalars[14] = flow.qPow;
    scalars[15] = flow.kq;
    scalars[16] = flow.qCorr;
    scalars[17] = flow.qMode ?? 0;
    scalars[18] = flow.qN ?? 128;
    scalars[19] = flow.qH ?? 0.5;
    scalars[20] = flow.qC1 ?? 0.1;
    scalars[21] = flow.qA ?? 0.6;
    scalars[22] = flow.qLog ?? 0.5;
    scalars[23] = flow.s90 ?? 0;
    scalars[24] = flow.hoursMin ?? 0.25;
    scalars[25] = flow.hoursMax ?? 1.2;
    scalars[26] = flow.spectralSigmaKm ?? 0;
  }
  const layerSpecs: number[] = new Array(4 * 32).fill(0);
  for (let k = 0; k < 4; k++) {
    const off = k * 32;
    const L = layers[k] ?? null;
    layerSpecs[off + 3] = plainCover[k] ?? 0;
    layerSpecs[off + 5] = L ? 1 : 0;
    if (!L || !(L.cover > 0)) continue;
    const useFlow = !!flow && (fp(L, 'flow') ?? 0) > 0;
    const laminar = useFlow && (fp(L, 'flowLaminar') ?? 0) > 0;
    const isSkel = !!(L.opts?.skeleton && (L.genus === 'cu' || L.genus === 'cg'));
    const mode = isSkel ? 4 : (laminar ? (L.genus === 'ci' ? 2 : 1) : (useFlow ? 3 : 4));
    const o = (L.opts ?? {}) as Record<string, number | string | undefined>;
    const tGenus = (typeof o.tileGenus === 'string' && o.tileGenus ? o.tileGenus : L.genus) as GenusKey;
    const lseed = (typeof o.seed === 'number' ? o.seed : seed + k * 1000);
    const tSeed = ((lseed % 4) + 4) % 4;
    const w = flowLayerWeightsOf(L.opts ?? {}, L.genus, tileKm, 0, L.opts?.shearDzKm ?? 2);
    layerSpecs[off + 0] = mode;
    layerSpecs[off + 1] = NATIVE_GENUS_IDX[tGenus] ?? 0;
    layerSpecs[off + 2] = L.cover;
    layerSpecs[off + 4] = useFlow ? 1 : 0;
    layerSpecs[off + 6] = lseed;
    layerSpecs[off + 7] = tSeed;
    layerSpecs[off + 8] = fp(L, 'flowSeed') ?? seed;
    layerSpecs[off + 9] = Number(o.shearU ?? 0);
    layerSpecs[off + 10] = Number(o.shearV ?? 0);
    layerSpecs[off + 11] = Number(o.shearDzKm ?? 2);
    layerSpecs[off + 12] = Number(o.flowN ?? 0.01);
    layerSpecs[off + 13] = Number(o.windU ?? 0);
    layerSpecs[off + 14] = Number(o.windV ?? 0);
    layerSpecs[off + 15] = param(L, 'windDeg') ?? 30;
    layerSpecs[off + 16] = fp(L, 'flowVeil') ?? 0.25;
    layerSpecs[off + 17] = Math.max(64, Math.round(fp(L, 'flowTemplateRes') ?? 128));
    layerSpecs[off + 18] = w.wQ;
    layerSpecs[off + 19] = w.wZ;
    layerSpecs[off + 20] = w.wT;
    layerSpecs[off + 21] = w.wW;
    layerSpecs[off + 22] = w.lag;
    layerSpecs[off + 23] = w.disp ?? 1;
    layerSpecs[off + 24] = w.waveK[0];
    layerSpecs[off + 25] = w.waveK[1];
    layerSpecs[off + 26] = w.wavePhase;
    layerSpecs[off + 27] = fp(L, 'flowDPow') ?? FLOW_D_POW;
    layerSpecs[off + 28] = param(L, 'domePow');
    layerSpecs[off + 29] = param(L, 'topQuantile') ?? 0.997;
    layerSpecs[off + 30] = param(L, 'absolute') ? 1 : 0;
    layerSpecs[off + 31] = (L.genus === 'ci' || L.genus === 'cs') ? 1 : 0;
  }
  return { scalars, layerSpecs };
}

/** 판구름(층운형 + 권운)의 원시장을 네이티브로 미리 계산(구버전 APK 폴백 경로). */
async function nativePrecomputeStratiform(
  layers: (GenusLayer | null)[], S: number, tileKm: number, seed: number, flow: FlowSceneParams | null,
  cancelled: () => boolean = () => false,
  gen?: number,
): Promise<Map<number, Float32Array> | undefined> {
  if (!flow || cancelled()) return undefined;
  let nb: typeof import('../../../modules/native-bake');
  try { nb = require('../../../modules/native-bake'); } catch { return undefined; }
  if (nb.isNativeBakeGenStale('weather', gen)) return undefined;
  const out = new Map<number, Float32Array>();
  for (let k = 0; k < layers.length; k++) {
    if (cancelled() || nb.isNativeBakeGenStale('weather', gen)) return undefined;
    const L = layers[k];
    if (!L || !(L.cover > 0) || k > 3) continue;
    if (!((fp(L, 'flow') ?? 0) > 0) || !((fp(L, 'flowLaminar') ?? 0) > 0)) continue;
    if (layerBaseFieldCache.has(layerPatternKey(L, S, tileKm, seed, k, flow))) continue;
    const o = (L.opts ?? {}) as Record<string, number | undefined>;
    const fSeed = (fp(L, 'flowSeed') ?? seed) + k * 101;
    // 이미 취소된 요청은 네이티브 대기열에 올리지 않습니다.
    if (cancelled() || nb.isNativeBakeGenStale('weather', gen)) return undefined;
    const raw = L.genus === 'ci'
      ? await nb.nativeCirrusRaw(S, tileKm, fSeed, o.shearU ?? 0, o.shearV ?? 0, o.shearDzKm ?? 2, o.flowN ?? 0.01, o.windU ?? 0, o.windV ?? 0, param(L, 'windDeg') ?? 30, fp(L, 'flowVeil') ?? 0.25, gen)
      : await nb.nativeStratiformRaw(S, tileKm, fSeed, o.shearU ?? 0, o.shearV ?? 0, o.shearDzKm ?? 2, o.flowN ?? 0.01, o.windU ?? 0, o.windV ?? 0, gen);
    if (cancelled() || nb.isNativeBakeGenStale('weather', gen)) return undefined;
    if (raw) out.set(k, raw);
  }
  return out.size ? out : undefined;
}

/**
 * 날씨 텍스처를 잘라 만듭니다(§127, 하늘 화면). sliceMs 마다 다음 틱으로 넘겨 그 사이 그리기·손가락 입력이 돕니다.
 * `cancelled()` 가 참이 되면 중간에 멈추고 null 을 돌려줍니다(더 새 장면이 들어옴).
 */
export async function makeGenusWeatherAsync(
  layers: (GenusLayer | null)[], S = 256, tileKm = 24, seed = 7, plainCover: number[] = [],
  sliceMs: number | (() => number) = 16, cancelled: () => boolean = () => false, flow: FlowSceneParams | null = null,
  restMs = 0, shouldPause?: () => boolean, onProgress?: (frac: number) => void,
  gen?: number,
): Promise<DataTexture | null> {
  if (cancelled()) return null;
  // 조각 길이는 함수로도 받음 — 미리 굽기가 끄는 동안 짧게, 손을 떼면 길게(같은 굽기를 이어서).
  const slice = typeof sliceMs === 'function' ? sliceMs : () => sliceMs;
  const data = new Uint8Array(S * S * 4);
  const stats: { s90?: number; hoursUsed?: number; umax?: number; stage?: string; hits?: string[] } = {};
  const stageMs: Record<string, number> = {};
  const activeCount = Math.max(1, layers.filter(L => L && L.cover > 0).length);

  // 1순위: C++(Android JNI / Node·Web WASM) 통합 날씨 굽기 (판구름·권운·흐름핵·템플릿·합성·번짐·순위 한 번에)
  let skipMask = 0;
  try {
    const nb = require('../../../modules/native-bake') as typeof import('../../../modules/native-bake');
    if (nb.isNativeBakeGenStale('weather', gen)) return null;
    const tNatAll = Date.now();
    const packed = packWeatherForNative(layers, tileKm, seed, plainCover, flow);
    if (cancelled() || nb.isNativeBakeGenStale('weather', gen)) return null;
    const natRes = await nb.nativeBakeWeatherRaw(S, packed.scalars, packed.layerSpecs, gen);
    if (cancelled() || nb.isNativeBakeGenStale('weather', gen)) return null;
    if (natRes) {
      const natMs = Date.now() - tNatAll;
      data.set(natRes.rgba);
      skipMask = natRes.bakedMask;
      if (flow && natRes.hoursUsed > 0) {
        stats.s90 = natRes.s90;
        stats.hoursUsed = natRes.hoursUsed;
        stats.umax = natRes.umax;
      }
      perfMark('날씨굽기:네이티브 전체', { ms: natMs, mask: skipMask, S, n: flow?.n ?? 0, 층: activeCount });
      if (skipMask === 15) {
        onProgress?.(1);
        const tex = weatherTexture(data, S);
        tex.userData = { ...(tex.userData ?? {}), flow: stats };
        return tex;
      }
    }
  } catch { /* 폴백 */ }

  // 2순위 (구버전 네이티브 또는 일부 non-flow 층 남음): 판구름/권운 원시장 선계산 + 남은 채널 JS 계산
  if (cancelled()) return null;
  const tNative = Date.now();
  const preRaw = await nativePrecomputeStratiform(layers, S, tileKm, seed, flow, cancelled, gen);
  if (cancelled()) return null;
  if (preRaw) perfMark('날씨굽기:네이티브 판구름', { ms: Date.now() - tNative, 층: Array.from(preRaw.keys()).join(','), S });
  const it = genusWeatherSteps(data, layers, S, tileKm, seed, plainCover, flow, stats, preRaw, skipMask);
  const estYields = Math.max(10, activeCount * (flow ? 18 : 10));
  let yields = 0;
  let t0 = Date.now();
  for (; ;) {
    const tStep = Date.now();
    const stepDone = it.next().done;
    const stepMs = Date.now() - tStep;
    // 조각은 그 안에서 마지막으로 정한 단계의 일로 셈(단계 이름은 일을 시작하기 바로 전에 정함).
    const stage = stats.stage ?? '준비';
    stageMs[stage] = (stageMs[stage] ?? 0) + stepMs;
    if (stepMs >= 150) perfMark('날씨굽기:긴 조각', { 번째: yields, ms: stepMs, S, 흐름: !!flow, n: flow?.n });
    if (stepDone) break;
    yields++;
    if (Date.now() - t0 >= slice()) {
      onProgress?.(Math.min(0.96, 1 - Math.exp(-yields / (estYields * 0.55))));
      const tYield = Date.now();
      await new Promise<void>(r => setTimeout(r, restMs));
      const backMs = Date.now() - tYield;
      if (backMs >= 300) perfMark('날씨굽기:양보 뒤 복귀 지연(다른 작업이 JS 점유)', { 번째: yields, ms: backMs });
      while (shouldPause?.() && !cancelled()) {
        await new Promise<void>(r => setTimeout(r, 80));
      }
      if (cancelled()) return null;
      t0 = Date.now();
    }
  }
  onProgress?.(1);
  perfMark('날씨굽기:단계별 계산ms', { ...stageMs, 적중: stats.hits?.join(',') ?? '없음', S, n: flow?.n ?? 0, 층: activeCount });
  const tex = weatherTexture(data, S);
  tex.userData = { ...(tex.userData ?? {}), flow: stats };
  return tex;
}


/** 시험용(맥북 네이티브 비교·폰 자가 점검): 판구름 원시장 S×S 를 JS 로 계산. */
export function stratiformRawJs(S: number, tileKm: number, seed: number, L: GenusLayer): Float32Array {
  const px = stratiformField(S, tileKm, seed, L);
  const raw = new Float32Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) raw[y * S + x] = px(x, y);
  return raw;
}

/** 폰 자가 점검(개발 패널 로그 복사): 같은 판구름 값을 JS 와 네이티브로 계산해 시간과 다른 칸 수를 돌려줍니다. */
export async function nativeStratiformSelfTest(): Promise<string> {
  let nb: typeof import('../../../modules/native-bake');
  try { nb = require('../../../modules/native-bake'); } catch { return '모듈 불러오기 실패'; }
  const o = { shearU: 20, shearV: -10, shearDzKm: 2, flowN: 0.01, windU: 30, windV: 10 };
  const L = { genus: 'ns', cover: 0.8, opts: o } as unknown as GenusLayer;
  const t0 = Date.now();
  const js = stratiformRawJs(256, 24, 4242, L);
  const jsMs = Date.now() - t0;
  const t1 = Date.now();
  const raw = await nb.nativeStratiformRaw(256, 24, 4242, o.shearU, o.shearV, o.shearDzKm, o.flowN, o.windU, o.windV);
  const nMs = Date.now() - t1;
  if (!raw) return `네이티브 결과 없음(받은 값 모양 불일치) JS ${jsMs}ms`;
  let diff = 0;
  for (let i = 0; i < js.length; i++) if (js[i] !== raw[i]) diff++;
  let flowLine = '';
  try {
    const flLayers: (GenusLayer | null)[] = [
      { genus: 'sc', cover: 0.62, opts: { flowSeed: 5511, windU: 22, windV: -12, shearU: 8, shearV: 4 } },
      { genus: 'ac', cover: 0.45, opts: { flowSeed: 5511, windU: 40, windV: 10, shearU: 15, shearV: -10 } },
      { genus: 'ci', cover: 0.55, opts: { flowSeed: 5511, windU: 80, windV: 25, shearU: 45, shearV: -20, flowVeil: 0.2 } },
      null,
    ];
    const fl: FlowSceneParams = { ...FLOW_DEFAULTS, seed: 5511, windDeg: 290, aniso: 1.4 };
    const t2 = Date.now();
    const jsTex = makeGenusWeather(flLayers, 256, 24, 7, [0, 0, 0, 0.35], fl);
    const jsFMs = Date.now() - t2;
    const packed = packWeatherForNative(flLayers, 24, 7, [0, 0, 0, 0.35], fl);
    const t3 = Date.now();
    const nat = await nb.nativeBakeWeatherRaw(256, packed.scalars, packed.layerSpecs);
    const nFMs = Date.now() - t3;
    if (!nat) { flowLine = ' | 통합날씨: 미지원'; }
    else {
      const jsB = jsTex.image.data as Uint8Array;
      let fDiff = 0;
      for (let i = 0; i < jsB.length; i++) if (jsB[i] !== nat.rgba[i]) fDiff++;
      flowLine = ` | 통합날씨(4층 256²): JS ${jsFMs}ms, 네이티브 ${nFMs}ms, 다른 바이트 ${fDiff}/${jsB.length}`;
    }
  } catch (e) { flowLine = ` | 통합날씨 실패 ${String(e)}`; }
  return `판구름 256²: JS ${jsMs}ms, 네이티브 ${nMs}ms(호출 왕복 포함), 다른 칸 ${diff}/${js.length}${flowLine}`;
}
