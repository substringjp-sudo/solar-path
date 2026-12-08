/**
 * cloudGenus.ts — 구름 **종류별** 형태 모형(문서 §124, 2026-10-03).
 *
 * takram 볼륨 구름은 층마다 같은 잡음(덩어리)을 운량 문턱으로 자를 뿐이라, 어떤 층이든 같은 모양 —
 * 판정기(CLIP, 사진 170장에서 종류 0.78 적중)가 대조군 렌더 4장을 **모두 적운**으로 봤습니다.
 * 사용자: "맑은 날, 흐린 날, … 권적운, 적란운 등 수많은 구름의 형태를 보면 현재와 전혀 맞지 않음".
 *
 * 바꾸는 것은 셰이더의 **날씨 단계**뿐입니다(빛·행진은 takram 그대로):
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
import { perfMark } from '../../utils/perf/appPerf';
import { DataTexture, LinearFilter, LinearMipMapLinearFilter, NoColorSpace, RepeatWrapping, RGBAFormat, UnsignedByteType } from 'three';
import { FLOW_DEFAULTS, FLOW_D_POW, GENUS_FLOW, camCellOffset, flowComposeSteps, flowCoreSteps, flowLayerWeightsOf, newFlowCore, normalizeTemplate, quantileHist, rankNormalize, rankNormalizeSteps, type FlowCore, type FlowLayerParams, type FlowSceneParams } from './cloudFlow';
import type { Skeleton } from './cloudSkeleton';
import type { MorphParams } from './cloudMorph';
import { mulberry32 as rng, smoothstep } from '../../utils/math';

/**
 * 종류 기호(§126): cu 적운 · cg 웅대적운 · cb 적란운 탑 · cbanvil 적란운 모루(별도 층) · sc 층적운 · st 층운 ·
 * ns 난층운 · ac 고적운 · as 고층운 · ci 권운 · cs 권층운.
 */
export type GenusKey = 'cu' | 'cg' | 'cb' | 'cbanvil' | 'sc' | 'st' | 'ns' | 'ac' | 'as' | 'ci' | 'cs';

/**
 * §130 흐름 모형 손잡이(FlowLayerParams)도 같은 opts 로 다닙니다 — 전부 숫자라 `VolumetricLayerInput.opts` 를 거쳐 날씨 캐시 키에
 * 자동으로 들어갑니다. 종류별 기본값은 cloudFlow.ts 의 GENUS_FLOW(측정한 GENUS 표는 손대지 않음).
 */
export interface GenusParams extends Partial<FlowLayerParams> {
  /** §130 전단을 재는 바로 위 층까지의 고도 차(km) — volumetricScene.weatherPlan 이 채움 */
  shearDzKm?: number;
  /**
   * §139 뼈대(cloudSkeleton.skeletonOf) — 있으면 FIELDS cu/cg/sc 가 발생 원리 생성기로 바뀌고(cu·cg 는 절대 d, sc 는 분위수), 셰이더는 뼈대 레인
   * (봉투 거리 밀도, sc 는 뚜껑 mode 3). volumetricScene.weatherPlan 이 채우며 캐시 키에 자동 포함. 없으면 이전과 같은 바이트.
   */
  skeleton?: Skeleton;
  /** §139 K0h 대조군 — 옛 무늬 그대로, 층 밑면·두께만 뼈대 값(applyScene 이 씀). */
  skelGeom?: { baseM: number; heightM: number };
  /**
   * 연속 형태 손잡이(cloudMorph.morphParamsOf) — 있으면 FIELDS[genus] 대신 morphField 하나로 무늬를 만듭니다(종류 이름과 무관).
   * volumetricScene.weatherPlan 이 옵션 morph 일 때 저층에만 채우며 캐시 키에 자동 포함. 없으면 이전과 같은 바이트.
   */
  morph?: MorphParams;
  /** 0 = dome(밑면 평평), 1 = lens */
  mode: number;
  /** 층 두께(m) */
  height: number;
  /** 밑면 램프 폭(층 두께 대비) */
  base: number;
  /** 윗면 지수 */
  top: number;
  /** 가장자리 선명도(밀도 = (d − 문턱)·edge) */
  edge: number;
  /** 하늘빛 가림 세기(깊이 1 에서 exp(−ao)) */
  ao: number;
  /**
   * 햇빛 확산 투과(§126.6). takram 은 구름 속 빛이 '해 쪽 행진 + 하늘빛'뿐이라 두꺼운 층 밑면이 하늘빛 색(푸른 회색)이
   * 됩니다. 위쪽 광학두께 τ 로 확산 투과한 햇빛 sun·(1−e^(−0.1τ))·2/(2+0.15τ)·thru 를 더합니다. 0 이면 끔.
   * 기본 1. 뭉게 종류(cu·cg·cb)는 0: 이 항은 보는 방향과 무관해 해 쪽(역광) 구름 속까지 밝혀, 사진처럼 어두운 속과
   * 밝은 가장자리가 안 생깁니다(2026-11-11 역광 A/B, docs/evidence/backlit-thru).
   * 흩어진 층 구름(sc·ac)도 0: 11월 12일 07:42 서초(해 5.3°, sc 44 %) 재현에서 이 항이 해 쪽 구름 몸통을 황갈색으로 밝혔고, 끄면 사진처럼
   * 어두운 몸통·밝은 테두리(docs/evidence/backlit-sc-1112.jpg). 덮개 판 구름(st·as·ns)·흐린 날 채우기는 아직 1.
   */
  thru?: number;
  /** 날씨 값 d 의 감마(d^domePow) */
  domePow: number;
  densityScale: number;
  shapeAmount: number;
  shapeDetailAmount: number;
  /** 무늬 손잡이(종류마다 다름) */
  /** 세포 무늬 배율 0~1(시트성만큼 연속으로 줄임, liveScene 1 − sheetW). cloudCells.cellLanes 가 읽음. */
  cellScale?: number;
  /** 덱 꼭대기에 닿는 해 빔(위 층 가림만). 덱 아래 직달 beamTransmittance 를 일사 T 이하로 자를 때 확산장 광원으로 남겨 둠. */
  beamTop?: number;
  spacingKm?: number;
  radius?: number;
  turrets?: number;
  sizeSkew?: number;
  warp?: number;
  rows?: number;
  /** 권운·모루: 바람 방향 늘임 배율 */
  stretch?: number;
  windDeg?: number;
  /** 층적운: 칸 경계 휨(칸 지름 대비) · 칸 안 덩어리 세기 · 틈 폭 */
  lumps?: number;
  gap?: number;
  /**
   * 층적운: 큰 규모 덮개 섞기(0~1)·크기(km) — 장을 "칸 틈 × 저주파 덮개" 쪽으로 섞어 낮은 운량에서 세포를 **무리째** 남깁니다(§128).
   * 없으면 문턱이 모든 세포를 가운데만 남겨 따로 떨어진 탑이 됩니다. ⚠ 판정기(RULER-sc-low.md)를 넘지 못해 **기본 끔** —
   * 적운 확률은 0.80 → 0.49 로 줄었지만 여전히 적운 판정이었습니다(볼록함은 모양 잡음 쪽 몫).
   */
  cluster?: number;
  clusterKm?: number;
  /** 권운: 띠 길이·폭, 결 길이·폭(km), 결 날카로움, 휨(km) */
  bandLenKm?: number;
  bandWidKm?: number;
  fibLenKm?: number;
  fibWidKm?: number;
  fibPow?: number;
  bendKm?: number;
  /** 무늬 씨앗 — 적란운 탑과 모루가 같은 세포를 쓰도록 맞출 때 */
  seed?: number;
  /** true 면 운량 문턱을 쓰지 않고 장 값을 그대로 d 로 씁니다(모루처럼 탑 둘레에만 있어야 하는 층) */
  absolute?: boolean;
  /** 모루: 탑 반지름 대비 배율 · 바람 방향 늘임 */
  anvilScale?: number;
  /** d 를 1 로 맞추는 장 분위수(기본 0.997). 큰 세포가 드문 종류(적란운)는 1.0 — 아니면 꼭대기가 평평하게 잘려 상자가 됩니다. */
  topQuantile?: number;
  /** §141 takram 세로 밀도 단면의 밑면 값(constantTerm; 선형항 = 1 − 이 값). 기본 0.25(takram) — 밑면 밀도가 꼭대기의 ¼ 이라 모양 잡음에 깎여 '버섯 줄기'가 됨. */
  profileBase?: number;
}

/**
 * 종류별 값 — 웹 하네스에서 판정기(§124.1)로 고른 후보(§124.3). st 는 아직 재지 않았습니다.
 */
export const GENUS: Record<GenusKey, GenusParams> = {
  cu: { mode: 0, height: 1600, base: 0.3, top: 1.1, edge: 1.4, ao: 1.5, domePow: 1, densityScale: 0.22, shapeAmount: 1.0, shapeDetailAmount: 0.55, radius: 0.6, turrets: 8, thru: 0 },
  ac: { mode: 1, height: 400, base: 0, top: 1.0, edge: 1.3, ao: 3, domePow: 1, densityScale: 0.12, shapeAmount: 0.6, shapeDetailAmount: 0.7, thru: 0 },
  ci: { mode: 0, height: 800, base: 0.4, top: 0.5, edge: 1.5, ao: 0, domePow: 1.5, densityScale: 0.003, shapeAmount: 0.15, shapeDetailAmount: 0 },
  sc: { mode: 0, height: 750, base: 0.3, top: 0.45, edge: 1.8, ao: 3.5, domePow: 1, densityScale: 0.22, shapeAmount: 1.0, shapeDetailAmount: 0.65, warp: 0.8, lumps: 0.75, gap: 0.3, thru: 0 },
  // 층운: 판 종류는 렌즈 단면(top 4 → 층 대부분에서 hs≈1)이라 d>0 인 곳이 전부 구름이고 d 는 두께만 바꿉니다.
  // (첫 판은 돔 단면 top 0.15 라 d<0.16 인 곳이 비어 판이 덩어리로 깨졌습니다.)
  st: { mode: 1, height: 400, base: 0, top: 4, edge: 2, ao: 0, domePow: 1, densityScale: 0.2, shapeAmount: 0.1, shapeDetailAmount: 0, topQuantile: 0.5 },
  // ── §126 D3: 아래는 아직 사진 자로 재지 않은 값입니다(물리 선험). ──
  // 웅대적운: 거대한 수직 대류 탑 복합체 (congestus stack).
  cg: { mode: 0, height: 4000, base: 0.08, top: 1.2, edge: 1.3, ao: 2.5, domePow: 1, densityScale: 0.22, shapeAmount: 1, shapeDetailAmount: 0.4, spacingKm: 4, radius: 0.6, turrets: 8, sizeSkew: 1.0, topQuantile: 1, thru: 0 },
  // 적란운 탑: 10km 이상 솟구치는 거대한 대류 기둥.
  cb: { mode: 0, height: 8000, base: 0.07, top: 1.35, edge: 1.8, ao: 3.5, domePow: 1, densityScale: 0.25, shapeAmount: 1, shapeDetailAmount: 0.4, spacingKm: 15, radius: 0.4, turrets: 6, sizeSkew: 0.7, warp: 0.2, topQuantile: 1, thru: 0 },
  // 적란운 모루: 탑과 같은 세포 위에 3배 반지름의 렌즈, 바람 방향으로 늘임. 운량 문턱 없이 장 값 그대로.
  cbanvil: { mode: 1, height: 1500, base: 0, top: 1.0, edge: 3, ao: 0, domePow: 1, densityScale: 0.06, shapeAmount: 0.3, shapeDetailAmount: 0, spacingKm: 15, radius: 0.35, sizeSkew: 0.7, warp: 0.2, absolute: true, anvilScale: 3, stretch: 1.2 },
  // 난층운: 두꺼운(3.2km) 비구름 층. 묵직하고 어두운 밑면(ao 4.5)과 하강 기류로 아래가 굽이치며 처져 내림.
  ns: { mode: 0, height: 3200, base: 0.12, top: 0.85, edge: 1.8, ao: 4.5, domePow: 1, densityScale: 0.28, shapeAmount: 0.8, shapeDetailAmount: 0.5, topQuantile: 0.85 },
  // 고층운: 중층의 흐릿한 판. 밝기 변화만 있고 윤곽이 없음.
  as: { mode: 1, height: 1500, base: 0, top: 4, edge: 3, ao: 2, domePow: 1, densityScale: 0.15, shapeAmount: 0.3, shapeDetailAmount: 0.2, topQuantile: 0.8 },
  // 권층운: 상층의 얇은 베일(햇무리). 아주 옅고 결이 희미함.
  cs: { mode: 1, height: 1000, base: 0, top: 4, edge: 3, ao: 0, domePow: 1, densityScale: 0.0015, shapeAmount: 0.15, shapeDetailAmount: 0, rows: 0.08, topQuantile: 0.8 },
};

export interface GenusLayer {
  genus: GenusKey;
  /** 날씨 무늬에 넣는 운량(거시 장이 깎기 전의 타일 덮임일 수 있음). */
  cover: number;
  /** 보이는(예보) 덮임 — 판 확산 가중치 deckWeight 는 이것으로. 없으면 cover. */
  visCover?: number;
  opts?: Partial<GenusParams>;
}

/**
 * §127 운량 → 화면 면적 역표. 날씨 무늬는 "위에서 본 d > 0 면적 = 운량" 이지만 아래에서 본 하늘 평균 면적(광학두께
 * ≥ 0.16)은 종류마다 다릅니다(얇은 가장자리·모양 잡음의 깎임·적운 옆면). 예보 운량 → 무늬에 넣을 운량을 종류별로
 * 선형 보간합니다(CloudSlab COVER_REMAP 과 같은 방식). 자: tools/genus-ruler/genus/RULER-cover.md. 표가 없는 종류는 그대로.
 */
export const GENUS_COVER_REMAP: Partial<Record<GenusKey, [number, number][]>> = {
  // [예보 운량, 무늬에 넣을 운량] — 짝수 자리 4곳 × 방위 4 × 시선 고도 20·45·70° 하늘 평균 면적(광학두께 ≥ 0.16)을 뒤집음(§127.6).
  // 측정한 최대 면적보다 큰 예보는 (1, 1) 로 이어 붙입니다(넣을 운량 1 = 판 전체).
  // 홀수 자리(맞추기에 안 쓴 자리)에서 최대 어긋남이 줄어든 종류만 넣었습니다 — 층운(0.153 → 0.293)·고층운(0.062 → 0.264)은
  // 표를 넣으면 더 어긋나 뺐습니다(자리 4곳 평균이 자리마다 크게 흔들림, RULER-cover.md 추가).
  cu: [[0.1, 0.093], [0.25, 0.444], [0.5, 0.927], [0.75, 0.963], [0.9, 0.985]],
  cg: [[0.1, 0.064], [0.25, 0.189], [0.5, 0.565], [0.75, 0.941], [0.9, 0.976]],
  sc: [[0.1, 0.079], [0.25, 0.209], [0.5, 0.469], [0.75, 0.77], [0.9, 0.942]],
  ns: [[0.1, 0.03], [0.25, 0.075], [0.5, 0.281], [0.75, 0.706], [0.9, 0.922]],
  ac: [[0.1, 0.168], [0.25, 0.402], [0.5, 0.662], [0.75, 0.934], [0.9, 0.974]],
  ci: [[0.1, 0.476], [0.25, 0.907], [0.5, 0.938], [0.75, 0.969], [0.9, 0.988]],
  cs: [[0.1, 0.06], [0.25, 0.183], [0.5, 0.493], [0.75, 0.86], [0.9, 0.955]],
};

export function genusCoverIn(genus: GenusKey, cover: number): number {
  return remapCover(GENUS_COVER_REMAP[genus], cover);
}
/**
 * §130 흐름 층의 운량 역표 — 가산 원시장은 0 인 곳이 없어(용량 1) §127 의 chamfer 스커트 전제가 깨지므로 따로 둡니다.
 * 항등으로 시작하고 RULER-cover 절차(짝수 자리 적합·홀수 검증)로 채운 뒤에야 기본 on 으로 갑니다.
 */
export const FLOW_COVER_REMAP: Partial<Record<GenusKey, [number, number][]>> = {
  ci: [[0.02, 0.16], [0.1, 0.30], [0.25, 0.46], [0.5, 0.68], [0.75, 0.86], [0.9, 0.96]],
};
export function flowCoverIn(genus: GenusKey, cover: number): number {
  return remapCover(FLOW_COVER_REMAP[genus], cover);
}
/** 흐름 층의 opts = 종류별 흐름 기본값(GENUS_FLOW) 아래에 층 opts 를 덮음. flow 가 0 인 종류(모루)는 그대로 흐름 없음. */
export function mergeFlowOpts(L: GenusLayer): GenusLayer {
  const base = GENUS_FLOW[L.genus] ?? {};
  return { ...L, opts: { ...base, ...L.opts, flow: L.opts?.flow ?? base.flow ?? 1 } };
}
/**
 * §130 장면당 하나인 흐름 핵 매개변수 — 모든 층이 같은 변위 지도를 공유(같은 골에 sc·ac 가 정렬). 바람 방향·비등방·시드는
 * 첫 흐름 층의 것. 비등방 = 종류 바닥값 + 바람 가중(6 m/s 위에서 켜짐, 최대 3) — 바닥값이 있어 자리표시 바람(6.1 m/s)에서도
 * 등방이 되지 않습니다. volumetricScene.weatherPlan 과 자 도구(tile-gen)가 같은 함수를 씁니다.
 */
export interface FlowPlanOptions {
  n: 64 | 128; steps: number; hours: number; vrms: number; psiEvery: number;
  /** §131 수분장 모드·격자·H(RULER-flow2 Q1/Q2). 없으면 1회차 */
  qMode?: 0 | 1 | 2; qN?: 64 | 128; qH?: number;
  /** §131 변형 게이트 목표 s90(0 = 끔, RULER-flow2 R2) */
  s90?: number;
}
export function planFlowScene(gl: (GenusLayer | null)[], o: FlowPlanOptions): FlowSceneParams | null {
  const first = gl.find(L => L && (fp(L, 'flow') ?? 0) > 0);
  if (!first) return null;
  const op = first.opts ?? {};
  const cu = op.flowCoreWindU ?? op.windU;
  const cv = op.flowCoreWindV ?? op.windV;
  const hasWind = cu != null && cv != null;
  const speedMps = hasWind ? Math.hypot(cu!, cv!) / 3.6 : 0;
  return {
    ...FLOW_DEFAULTS, seed: op.flowSeed ?? FLOW_DEFAULTS.seed, n: o.n, steps: o.steps, hours: o.hours, vrms: o.vrms, psiEvery: o.psiEvery,
    windDeg: hasWind ? ((Math.atan2(cu!, cv!) * 180) / Math.PI + 360) % 360 : FLOW_DEFAULTS.windDeg,
    aniso: (op.flowCoreAniso ?? fp(first, 'flowAniso') ?? 0) + Math.max(0, Math.min(3, (speedMps - 6) / 6)),
    rollDeg: op.rollDeg ?? FLOW_DEFAULTS.rollDeg,
    // §131: 기본값(qMode 0·s90 0)이면 1회차와 같은 바이트.
    ...(o.qMode ? { qMode: o.qMode, qN: o.qN ?? 128, qH: o.qH ?? FLOW_DEFAULTS.qH } : {}),
    ...(o.s90 && o.s90 > 0 ? { s90: o.s90 } : {}),
    ...(op.spectralSigmaKm && op.spectralSigmaKm > 0 ? { spectralSigmaKm: op.spectralSigmaKm } : {}),
  };
}

/**
 * §131 카메라 칸 조건화(RULER-flow2 K): 흐름 층 합 마스크를 64² 운량으로 줄여 cloudFlow.camCellOffset 이 고른 칸으로 관측점을 옮길
 * weatherOffsetKm 을 돌려줍니다(타일 바이트·캐시 불변). 흐름 층이 없거나 운량 > 0.6 이면 null.
 */
export function flowCamCellOffsetKm(data: Uint8Array, S: number, layers: (GenusLayer | null)[], tileKm: number): [number, number] | null {
  const ch = layers.map((L, k) => (L && k < 4 && (fp(L, 'flow') ?? 0) > 0 ? k : -1)).filter(k => k >= 0);
  if (!ch.length) return null;
  const g = 64, b = S / g;
  if (b !== Math.floor(b)) return null;
  const m = new Float32Array(g * g);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const o = (y * S + x) * 4;
    let any = false;
    for (const k of ch) if (data[o + k] > 0) { any = true; break; }
    if (any) m[Math.floor(y / b) * g + Math.floor(x / b)] += 1 / (b * b);
  }
  const uv = camCellOffset(m, g);
  return uv ? [uv[0] * tileKm, uv[1] * tileKm] : null;
}
/** 흐름 손잡이 — 층 opts 가 우선, 없으면 종류별 GENUS_FLOW. */
const fp = <K extends keyof FlowLayerParams>(L: GenusLayer, k: K): number | undefined => (L.opts?.[k] ?? GENUS_FLOW[L.genus]?.[k]) as number | undefined;
function remapCover(t: [number, number][] | undefined, cover: number): number {
  if (!t || cover <= 0) return cover;
  if (cover <= t[0][0]) return Math.min(1, (t[0][1] * cover) / Math.max(1e-6, t[0][0]));
  for (let i = 1; i < t.length; i++) {
    if (cover <= t[i][0]) {
      const [x0, y0] = t[i - 1], [x1, y1] = t[i];
      return Math.min(1, y0 + ((y1 - y0) * (cover - x0)) / Math.max(1e-6, x1 - x0));
    }
  }
  const [xl, yl] = t[t.length - 1];
  return Math.min(1, yl + ((1 - yl) * (cover - xl)) / Math.max(1e-6, 1 - xl));
}

const param = <K extends keyof GenusParams>(L: GenusLayer, k: K): GenusParams[K] => (L.opts?.[k] ?? GENUS[L.genus][k]) as GenusParams[K];

// ───── 주기 경계 잡음 ─────
type F2 = (u: number, v: number) => number;
function periodicNoise(n: number, seed: number): F2 {
  const r = rng(seed), g = new Float32Array(n * n);
  for (let i = 0; i < g.length; i++) g[i] = r();
  return (u, v) => {
    const x = u * n, y = v * n, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    let i0 = x0 % n; if (i0 < 0) i0 += n;
    const i1 = i0 + 1 === n ? 0 : i0 + 1;
    let j0 = y0 % n; if (j0 < 0) j0 += n;
    const j1 = j0 + 1 === n ? 0 : j0 + 1;
    const r0 = j0 * n, r1 = j1 * n;
    const a = g[r0 + i0], b = g[r0 + i1], c = g[r1 + i0], d = g[r1 + i1];
    const ab = a + (b - a) * sx;
    return ab + (c + (d - c) * sx - ab) * sy;
  };
}
/** 가로·세로 격자 수가 다른 주기 잡음 — 늘인 무늬(권운)를 주기 경계를 지키며 만들려고 축에 맞춰 늘입니다. */
function periodicNoise2(nx: number, ny: number, seed: number): F2 {
  const r = rng(seed), g = new Float32Array(nx * ny);
  for (let i = 0; i < g.length; i++) g[i] = r();
  return (u, v) => {
    const x = u * nx, y = v * ny, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    let i0 = x0 % nx; if (i0 < 0) i0 += nx;
    const i1 = i0 + 1 === nx ? 0 : i0 + 1;
    let j0 = y0 % ny; if (j0 < 0) j0 += ny;
    const j1 = j0 + 1 === ny ? 0 : j0 + 1;
    const r0 = j0 * nx, r1 = j1 * nx;
    const a = g[r0 + i0], b = g[r0 + i1], c = g[r1 + i0], d = g[r1 + i1];
    const ab = a + (b - a) * sx;
    return ab + (c + (d - c) * sx - ab) * sy;
  };
}
interface Fbm2Data {
  n: number;
  nx: Int32Array;
  ny: Int32Array;
  amp: Float64Array;
  grids: Float32Array[];
}

function makeFbm2Data(nx0: number, ny0: number, oct: number, seed: number, seedStep: number): Fbm2Data {
  const nx = new Int32Array(oct), ny = new Int32Array(oct), amp = new Float64Array(oct);
  const grids: Float32Array[] = new Array(oct);
  let w = 0, a0 = 0.5;
  for (let k = 0; k < oct; k++) { w += a0; a0 *= 0.5; }
  const invW = 1 / w;
  a0 = 0.5;
  for (let k = 0; k < oct; k++) {
    const gx = nx0 << k, gy = ny0 << k;
    nx[k] = gx; ny[k] = gy;
    amp[k] = a0 * invW;
    a0 *= 0.5;
    const r = rng(seed + k * seedStep), g = new Float32Array(gx * gy);
    for (let i = 0; i < g.length; i++) g[i] = r();
    grids[k] = g;
  }
  return { n: oct, nx, ny, amp, grids };
}

function evalFbm2(d: Fbm2Data, u: number, v: number): number {
  u -= Math.floor(u); if (u >= 1) u = 0;
  v -= Math.floor(v); if (v >= 1) v = 0;
  let s = 0;
  for (let k = 0; k < d.n; k++) {
    const nx = d.nx[k], ny = d.ny[k], g = d.grids[k];
    const x = u * nx, y = v * ny, i0 = x | 0, j0 = y | 0, fx = x - i0, fy = y - j0;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const i1 = i0 + 1 === nx ? 0 : i0 + 1;
    const j1 = j0 + 1 === ny ? 0 : j0 + 1;
    const r0 = j0 * nx, r1 = j1 * nx;
    const a = g[r0 + i0], ab = a + (g[r0 + i1] - a) * sx;
    const c = g[r1 + i0], cd = c + (g[r1 + i1] - c) * sx;
    s += d.amp[k] * (ab + (cd - ab) * sy);
  }
  return s;
}

function bilinearPow2(grid: Float32Array, size: number, mask: number, u: number, v: number): number {
  const x = u * size, y = v * size, x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const i0 = x0 & mask, i1 = (i0 + 1) & mask;
  const j0 = y0 & mask, j1 = (j0 + 1) & mask;
  const r0 = j0 * size, r1 = j1 * size;
  const a = grid[r0 + i0], ab = a + (grid[r0 + i1] - a) * fx;
  const c = grid[r1 + i0], cd = c + (grid[r1 + i1] - c) * fx;
  return ab + (cd - ab) * fy;
}

function fbm2(nx: number, ny: number, oct: number, seed: number): F2 {
  const d = makeFbm2Data(nx, ny, oct, seed, 131);
  return (u, v) => evalFbm2(d, u, v);
}
function fbm(n0: number, oct: number, seed: number): F2 {
  const d = makeFbm2Data(n0, n0, oct, seed, 101);
  return (u, v) => evalFbm2(d, u, v);
}
interface Pt { x: number; y: number; s: number; t: number }
function cells(n: number, seed: number, jitter = 0.9) {
  const r = rng(seed), pts: Pt[] = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    pts.push({ x: (i + 0.5 + (r() - 0.5) * jitter) / n, y: (j + 0.5 + (r() - 0.5) * jitter) / n, s: r(), t: r() });
  }
  return { at: (i: number, j: number) => pts[(((j % n) + n) % n) * n + (((i % n) + n) % n)] };
}
const wrapD = (a: number, b: number) => { let d = a - b; d -= Math.round(d); return d; };
function quantile(arr: Float32Array, q: number): number {
  const s = Float32Array.from(arr).sort();
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))];
}

// ───── 종류별 수평 무늬(원시 장 f: 클수록 기둥이 높음) ─────
/** 화소 함수 — 준비(세포·잡음)를 한 번 하고 (x, y) → 장 값. 날씨를 잘라 만들 수 있게(§127, 폰에서 JS 를 오래 막지 않게) 화소 단위로 둡니다. */
type FieldPx = (x: number, y: number) => number;
type Field = (S: number, tileKm: number, seed: number, L: GenusLayer) => FieldPx;
// ───── §139 뼈대 생성기(RULER-shape §1) ─────
/**
 * 적운·웅대적운: 켜진 열기둥마다 캡 (D_i/H)·(1 − ρ²/R²)^p (p = 0.5/r_i — 깊은 탑도 꼭대기가 둥글게) + 터렛 6(반지름 0.2~0.35 R, 캡 둘레 — 맥동 열기둥의 잔재,
 * 자유 매개변수 §1.4). 문턱 없는 절대 d. 열기둥이 전부 켜져도 운량이 모자라면(sk.skirt) 열기둥 둘레 0.3 λ 안에 얇은 스커트 d = 0.08·(1 − dist/0.3λ).
 */
function skeletonThermalField(S: number, tileKm: number, seed: number, sk: Skeleton): FieldPx {
  const H = Math.max(1, sk.heightM);
  const on = sk.cells.filter(c => c.on);
  const G = 16, bins: number[][] = Array.from({ length: G * G }, () => []);
  on.forEach((c, i) => bins[(((Math.floor(c.y * G) % G) + G) % G) * G + (((Math.floor(c.x * G) % G) + G) % G)].push(i));
  const skirtR = (0.3 * sk.lambdaKm) / tileKm;
  const maxR = on.reduce((m, c) => Math.max(m, c.wKm / 2 / tileKm), 0) + (sk.skirt ? skirtR : 0);
  const reach = Math.min(G >> 1, Math.ceil(maxR * G) + 1);
  const tur = on.map((c, i) => {
    const r = rng(seed ^ (i * 7919 + 13)), out: { a: number; off: number; rb: number; hb: number }[] = [];
    for (let t = 0; t < 6; t++) out.push({ a: r() * 6.2832, off: 0.3 + 0.3 * r(), rb: 0.2 + 0.15 * r(), hb: 0.75 + 0.25 * r() });
    return out;
  });
  return (x, y) => {
    const u = (x + 0.5) / S, v = (y + 0.5) / S;
    const bi = Math.floor(u * G), bj = Math.floor(v * G);
    let best = 0, dmin = 9;
    for (let dj = -reach; dj <= reach; dj++) for (let di = -reach; di <= reach; di++) {
      for (const i of bins[(((bj + dj) % G) + G) % G * G + (((bi + di) % G) + G) % G]) {
        const c = on[i], R = c.wKm / 2 / tileKm, dx = wrapD(u, c.x), dy = wrapD(v, c.y), rho2 = dx * dx + dy * dy;
        const top = c.dM / H;
        // 캡(K3 면 비대칭: 중심을 바람 쪽으로 off·R 밀고 가로축 ax 로 눌린 타원; 지수 p·높이 몫 capW 는 생애 단계)
        let cx = dx, cy = dy;
        if (c.dir && (c.off || (c.ax && c.ax !== 1))) {
          const ex = c.dir[0], ey = c.dir[1], ox = (c.off ?? 0) * R;
          const along = (dx - ex * ox) * ex + (dy - ey * ox) * ey, across = -(dx - ex * ox) * ey + (dy - ey * ox) * ex;
          cx = along; cy = across / (c.ax ?? 1);
        }
        const capRho2 = cx * cx + cy * cy;
        if (capRho2 < R * R) {
          const ri = c.dM / Math.max(1, c.wKm * 1000);
          const p = c.p ?? 0.5 / Math.max(0.2, ri);
          if (c.rim) {
            // K4 원통 캡: 옆면 수직(테 폭 rim·R 안에서만 둥글게 떨어짐), 가운데 평평 — f = (1 − ρ/R)/rim 의 2 차 이즈
            const f = Math.min(1, (1 - Math.sqrt(capRho2) / R) / c.rim);
            best = Math.max(best, top * (c.capW ?? 1) * f * (2 - f));
          } else {
            best = Math.max(best, top * (c.capW ?? 1) * Math.pow(1 - capRho2 / (R * R), Math.max(0.1, p)));
          }
        }
        if (rho2 < R * R * 2.0) {
          for (const t of tur[i]) {
            const ex = dx - Math.cos(t.a) * t.off * R, ey = dy - Math.sin(t.a) * t.off * R, rb = t.rb * R;
            const q = 1 - (ex * ex + ey * ey) / (rb * rb);
            if (q > 0) best = Math.max(best, top * t.hb * Math.sqrt(q));
          }
        }
        dmin = Math.min(dmin, Math.sqrt(rho2) - R);
      }
    }
    if (best <= 0 && sk.skirt && dmin < skirtR) best = 0.08 * (1 - Math.max(0, dmin) / skirtR);
    return best;
  };
}
/**
 * 타일 주기 **스펙트럼 잡음** — 정수 파수 (kx, ky) 의 코사인 합(주기가 타일과 같아 어느 각도의 비등방도 경계가 맞음). 봉우리 |k| = kPeak(타일당 파수),
 * 비등방: dir(°, 북 0 동 90) 방향의 파수를 aniso 배 줄임(그 방향으로 길게 늘어선 무늬 = 롤). 값은 [0, 1] 로 정규화(평균 0.5, ±2σ).
 */
function spectralNoise(kPeak: number, aniso: number, dirDeg: number | null, seed: number): F2 {
  const r = rng(seed), kmax = Math.max(2, Math.ceil(kPeak * 3));
  const ang = dirDeg == null ? 0 : (dirDeg * Math.PI) / 180, ex = Math.sin(ang), ey = Math.cos(ang);   // 늘어선 방향 (x 동, y 북)
  const modes: { kx: number; ky: number; a: number; ph: number }[] = [];
  let s2 = 0;
  for (let ky = -kmax; ky <= kmax; ky++) for (let kx = 0; kx <= kmax; kx++) {
    if (kx === 0 && ky <= 0) continue;
    let px = kx, py = ky;
    if (dirDeg != null) { const along = px * ex + py * ey; px -= along * ex * (1 - 1 / aniso); py -= along * ey * (1 - 1 / aniso); }
    const k = Math.hypot(px, py);
    const a = Math.exp(-0.5 * Math.pow(Math.log(Math.max(1e-6, k) / kPeak) / 0.5, 2));   // 로그 가우스 봉우리(폭 0.5 옥타브)
    if (a < 0.02) continue;
    modes.push({ kx, ky, a, ph: r() * 6.2832 }); s2 += 0.5 * a * a;
  }
  const norm = 0.25 / Math.sqrt(Math.max(1e-9, s2));
  const nModes = modes.length;
  const mKx = new Float64Array(nModes), mKy = new Float64Array(nModes);
  const mA = new Float64Array(nModes), mPh = new Float64Array(nModes);
  for (let i = 0; i < nModes; i++) {
    const m = modes[i];
    mKx[i] = 6.2831853 * m.kx;
    mKy[i] = 6.2831853 * m.ky;
    mA[i] = m.a * norm;
    mPh[i] = m.ph;
  }
  return (u, v) => {
    let s = 0;
    for (let i = 0; i < nModes; i++) s += mA[i] * Math.cos(mKx[i] * u + mKy[i] * v + mPh[i]);
    return Math.min(1, Math.max(0, 0.5 + s));
  };
}
/**
 * 층적운: 중규모 세포 덮개(봉우리 35 h — 열린 세포는 가운데 맑고 고리에 구름, 닫힌 세포는 가운데 두꺼움) × 혼합층 요소(간격 2.5 h, 롤이면 바람 −15° 방향 3:1)
 * × 작은 잡음. 그 뒤는 운량 분위수 문턱(기존 경로, domePow 0.5).
 */
function skeletonScField(S: number, tileKm: number, seed: number, sk: Skeleton): FieldPx {
  const meso = spectralNoise(Math.max(1, tileKm / Math.max(1e-3, sk.mesoKm)), 1, null, seed + 41);
  const el = spectralNoise(Math.max(1, tileKm / Math.max(1e-3, sk.elKm)), sk.rollDeg == null ? 1 : (sk.rollAniso ?? 3), sk.rollDeg, seed + 43);
  const fine = fbm(Math.max(8, Math.round(tileKm / 0.5)), 2, seed + 47);
  return (x, y) => {
    const u = (x + 0.5) / S, v = (y + 0.5) / S;
    const m = meso(u, v);
    // 열린 세포: 가운데(m 높음)가 맑고 고리(m ≈ 0.5)에 구름 — 1 − |2m − 1| 꼴의 고리에 가장자리 쪽(m 낮음)을 더함. 닫힌: m 그대로.
    const cover = sk.open ? Math.max(1 - m, 1 - Math.abs(2 * m - 1)) * 0.5 + 0.5 * (1 - m) : m;
    return cover * (0.6 + 0.4 * el(u, v)) * (1 + 0.15 * (fine(u, v) - 0.5));
  };
}

const FIELDS: Record<GenusKey, Field> = {
  // 적운: 솜사탕처럼 복합적인 거품 덩어리들이 뭉쳐진 꽃양배추형 대류 뭉게구름 (Multi-scale Cauliflower Billows)
  cu(S, tileKm, seed, L) {
    if (L.opts?.skeleton) return skeletonThermalField(S, tileKm, seed, L.opts.skeleton);
    const n = Math.max(2, Math.round(tileKm / (param(L, 'spacingKm') ?? 2.4)));
    const C = cells(n, seed), env = fbm(2, 3, seed + 7), warp = fbm(Math.max(4, n), 3, seed + 13), warp2 = fbm(Math.max(4, n), 3, seed + 17);
    const wa = (param(L, 'warp') ?? 0.35) / n, rmax = (param(L, 'radius') ?? 0.6) / n, T = param(L, 'turrets') ?? 8, skew = param(L, 'sizeSkew') ?? 1.5;
    const sCache = new Float64Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const p = C.at(i, j); sCache[j * n + i] = Math.pow(p.s, skew) * (0.4 + 1.2 * env(p.x, p.y)); }
    return (x, y) => {
      let u = (x + 0.5) / S, v = (y + 0.5) / S;
      u += (warp(u, v) - 0.5) * wa; v += (warp2(u, v) - 0.5) * wa;
      const ci = Math.floor(u * n), cj = Math.floor(v * n);
      let best = 0;
      for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
        const p = C.at(ci + di, cj + dj), s = sCache[((((cj + dj) % n) + n) % n) * n + ((((ci + di) % n) + n) % n)];
        const R = rmax * (0.45 + 0.55 * Math.min(1, s)), dx = wrapD(u, p.x), dy = wrapD(v, p.y);
        if (dx * dx + dy * dy > R * R * 2.2) continue;
        const r2 = rng(Math.floor(p.s * 1e9) ^ seed);

        // 1. 중심 코어 돔 (Core updraft dome: 크기를 0.55R로 알맞게 줄여 주변 터렛이 묻히지 않게 함)
        const ang0 = Math.atan2(dy, dx);
        const rH0 = 1 + 0.22 * Math.cos(3 * ang0 + seed) + 0.12 * Math.sin(5 * ang0);
        const q0 = 1 - (dx * dx + dy * dy) * (rH0 * rH0) / (R * R * 0.45);
        if (q0 > 0) best = Math.max(best, s * 0.9 * Math.sqrt(q0) * (1.2 - 0.2 * q0));

        // 2. 1차 주 터렛 (꽃양배추형 중형 돔들: 사방으로 뻗어 꽃봉오리 형성)
        for (let t = 1; t <= T; t++) {
          const a = r2() * 6.2832, off = (0.28 + 0.38 * r2()) * R, Rb = R * (0.35 + 0.28 * r2());
          const hb = s * (0.6 + 0.4 * r2());
          const ex = dx - Math.cos(a) * off, ey = dy - Math.sin(a) * off;
          const ang = Math.atan2(ey, ex);
          const rH = 1 + 0.3 * Math.cos(3 * ang + t * 2.1 + seed) + 0.18 * Math.sin(5 * ang + t * 1.7);
          const dSq = (ex * ex + ey * ey) * (rH * rH);
          const q = 1 - dSq / (Rb * Rb);
          if (q > 0) {
            const hProfile = Math.sqrt(q) * (1.25 - 0.25 * q);
            best = Math.max(best, hb * hProfile);
          }
        }

        // 3. 2차 미세 솜사탕 거품 퍼프 (Surface micro-billows: 몽실몽실한 표면 버블)
        for (let m = 0; m < 5; m++) {
          const aM = r2() * 6.2832, offM = (0.4 + 0.45 * r2()) * R, Rm = R * (0.18 + 0.15 * r2());
          const exM = dx - Math.cos(aM) * offM, eyM = dy - Math.sin(aM) * offM;
          const dSqM = exM * exM + eyM * eyM;
          const qM = 1 - dSqM / (Rm * Rm);
          if (qM > 0) {
            best = Math.max(best, s * (0.45 + 0.35 * r2()) * Math.pow(qM, 0.7));
          }
        }
      }
      return best;
    };
  },
  ac(S, tileKm, seed, L) {
    const n = Math.max(4, Math.round(tileKm / (param(L, 'spacingKm') ?? 0.35)));
    const C = cells(n, seed, 0.7), env = fbm(3, 4, seed + 5), rows = param(L, 'rows') ?? 0.35;
    const ang = ((param(L, 'windDeg') ?? 30) * Math.PI) / 180, ca = Math.cos(ang), sa = Math.sin(ang);
    const R = (param(L, 'radius') ?? 0.62) / n, k = Math.round(n / 3);
    return (x, y) => {
      const u = (x + 0.5) / S, v = (y + 0.5) / S, ci = Math.floor(u * n), cj = Math.floor(v * n);
      let best = 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const p = C.at(ci + di, cj + dj), dx = wrapD(u, p.x), dy = wrapD(v, p.y);
        const ang = Math.atan2(dy, dx);
        const rH = 1 + 0.2 * Math.cos(4 * ang + seed);
        const dSq = (dx * dx + dy * dy) * (rH * rH);
        const q = 1 - dSq / (R * R * (0.6 + 0.4 * p.s));
        if (q > 0) best = Math.max(best, (0.6 + 0.4 * p.t) * q * (1.3 - 0.3 * q));
      }
      const wave = 1 - rows + rows * (0.5 + 0.5 * Math.cos(2 * Math.PI * k * (u * ca + v * sa)));
      return best * wave * Math.min(1, Math.max(0, (env(u, v) - 0.35) * 4));
    };
  },
  // 권운: 바람(텍스처 x = 동쪽) 방향으로 긴 띠 + 띠 속 가늘고 긴 평행 결 + 결을 휘는 저주파 휨.
  // (첫 판 — 덩어리 패치 속 짧은 결 — 은 판정기가 적운으로 봤습니다.)
  ci(S, tileKm, seed, L) {
    const bandL = Math.max(1, Math.round(tileKm / (param(L, 'bandLenKm') ?? 12))), bandW = Math.max(2, Math.round(tileKm / (param(L, 'bandWidKm') ?? 2.5)));
    const fibL = Math.max(2, Math.round(tileKm / (param(L, 'fibLenKm') ?? 4))), fibW = Math.max(8, Math.round(tileKm / (param(L, 'fibWidKm') ?? 0.15)));
    const band = fbm2(bandL, bandW, 3, seed), fib = fbm2(fibL, fibW, 2, seed + 7), bend = fbm(3, 3, seed + 11);
    const bendA = (param(L, 'bendKm') ?? 1.5) / tileKm, fp = param(L, 'fibPow') ?? 4;
    return (x, y) => {
      const u = (x + 0.5) / S, v = (y + 0.5) / S, vb = v + (bend(u, v) - 0.5) * 2 * bendA;
      const r = 1 - Math.abs(2 * fib(u, vb) - 1), bandMask = Math.min(1, Math.max(0, (band(u, vb) - 0.42) / 0.25));
      return bandMask * (0.25 + 0.75 * Math.pow(r, fp));
    };
  },
  sc(S, tileKm, seed, L) {
    if (L.opts?.skeleton) return skeletonScField(S, tileKm, seed, L.opts.skeleton);
    const n = Math.max(2, Math.round(tileKm / (param(L, 'spacingKm') ?? 1.8)));
    const C = cells(n, seed, 0.8), warp = fbm(Math.max(4, n * 2), 3, seed + 21), warp2 = fbm(Math.max(4, n * 2), 3, seed + 23);
    const wa = (param(L, 'warp') ?? 0.3) / n, lumps = param(L, 'lumps') ?? 0, gap = param(L, 'gap') ?? 0.5;
    const lumpN = fbm(Math.max(8, n * 4), 3, seed + 29);
    const cl = param(L, 'cluster') ?? 0;
    const clN = cl > 0 ? fbm(Math.max(2, Math.round(tileKm / (param(L, 'clusterKm') ?? 8))), 3, seed + 31) : null;
    return (x, y) => {
      let u = (x + 0.5) / S, v = (y + 0.5) / S;
      const env = clN ? Math.min(1, Math.max(0, (clN(u, v) - 0.3) / 0.4)) : 1;
      // 칸 안 잔 덩어리(칸 지름의 1/4 쯤) — 없으면 매끈한 다각형 타일이 됩니다(첫 판).
      const lump = lumps ? 1 - lumps + lumps * Math.min(1, Math.max(0, (lumpN(u, v) - 0.25) * 2)) : 1;
      u += (warp(u, v) - 0.5) * wa; v += (warp2(u, v) - 0.5) * wa;
      const ci = Math.floor(u * n), cj = Math.floor(v * n);
      let d1 = 9, d2 = 9, s1 = 0;
      for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
        const p = C.at(ci + di, cj + dj), dx = wrapD(u, p.x), dy = wrapD(v, p.y), d = Math.sqrt(dx * dx + dy * dy) * n;
        if (d < d1) { d2 = d1; d1 = d; s1 = p.s; } else if (d < d2) d2 = d;
      }
      const gapM = Math.min(1, (d2 - d1) / gap);
      // 부드러운 코사인 롤 곡선으로 다각형 타일감 제거하고 몽실몽실한 3D 롤/웨이브 형성
      const roll = Math.cos(Math.min(1, d1) * 3.141592 * 0.5);
      // 세포 내부 복합 거품 요철 (Sub-billows within cell: 밋밋한 빵 느낌 파괴)
      const subBillow = 0.8 + 0.2 * Math.cos(d1 * 6.283184);
      const cellF = (0.55 + 0.45 * s1) * gapM * roll * lump * subBillow;
      if (!clN) return cellF;
      // 덮개가 주도: 무리 안은 칸 경계의 얇은 틈만 남기고 칸을 채웁니다(세포별 크기·가운데 강조를 빼야 칸이 가운데만 남지 않음).
      return (1 - cl) * cellF + cl * gapM * (0.85 + 0.15 * lump * subBillow) * env;
    };
  },
  st(S, tileKm, seed) {
    const g = fbm(Math.max(4, Math.round(tileKm / 3)), 4, seed);
    return (x, y) => 0.7 + 0.3 * g((x + 0.5) / S, (y + 0.5) / S);
  },
  // 웅대적운: 수직으로 솟구치는 거대한 대류 탑 복합체 (Cumulus congestus stack)
  cg(S, tileKm, seed, L) {
    if (L.opts?.skeleton) return skeletonThermalField(S, tileKm, seed, L.opts.skeleton);
    const n = Math.max(1, Math.round(tileKm / (param(L, 'spacingKm') ?? 4)));
    const C = cells(n, seed), env = fbm(2, 3, seed + 11), warp = fbm(Math.max(4, n * 2), 3, seed + 17);
    const wa = (param(L, 'warp') ?? 0.4) / n, rmax = (param(L, 'radius') ?? 0.6) / n, T = param(L, 'turrets') ?? 8;
    return (x, y) => {
      let u = (x + 0.5) / S, v = (y + 0.5) / S;
      const wVal = (warp(u, v) - 0.5) * wa;
      u += wVal; v += (warp(v, u) - 0.5) * wa;
      const ci = Math.floor(u * n), cj = Math.floor(v * n);
      let best = 0;
      for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
        const p = C.at(ci + di, cj + dj), s = (0.5 + 1.2 * env(p.x, p.y)) * Math.pow(p.s, 0.9);
        const R = rmax * (0.6 + 0.4 * Math.min(1, s)), dx = wrapD(u, p.x), dy = wrapD(v, p.y);
        if (dx * dx + dy * dy > R * R * 2.0) continue;
        const r2 = rng(Math.floor(p.s * 1e9) ^ (seed + 99));
        // 중심 기둥 (Central core updraft)
        const ang0 = Math.atan2(dy, dx);
        const rH0 = 1 + 0.25 * Math.cos(4 * ang0 + seed);
        const q0 = 1 - (dx * dx + dy * dy) * (rH0 * rH0) / (R * R * 0.7);
        if (q0 > 0) best = Math.max(best, s * Math.pow(q0, 0.75));
        // 둘레의 수직 분출 탑들 (Surrounding convective towers)
        for (let t = 1; t <= T; t++) {
          const a = r2() * 6.2832, dist = (0.2 + 0.4 * r2()) * R, Rb = R * (0.3 + 0.3 * r2());
          const ex = dx - Math.cos(a) * dist, ey = dy - Math.sin(a) * dist;
          const ang = Math.atan2(ey, ex);
          const rH = 1 + 0.3 * Math.cos(3 * ang + t * 2.1) + 0.15 * Math.sin(5 * ang);
          const q = 1 - (ex * ex + ey * ey) * (rH * rH) / (Rb * Rb);
          if (q > 0) {
            const h = s * (0.4 + 0.6 * r2()) * Math.pow(q, 0.8);
            best = Math.max(best, h);
          }
        }
      }
      return best;
    };
  },
  // 적란운 탑: 10km 이상 솟구치는 거대한 단열 대류 핵 (Thunderstorm convective chimney)
  cb(S, tileKm, seed, L) {
    const n = Math.max(1, Math.round(tileKm / (param(L, 'spacingKm') ?? 15)));
    const C = cells(n, seed), env = fbm(2, 3, seed + 19), warp = fbm(Math.max(4, n * 2), 4, seed + 29), warp2 = fbm(Math.max(4, n * 2), 4, seed + 33);
    const wa = (param(L, 'warp') ?? 0.3) / n, rmax = (param(L, 'radius') ?? 0.4) / n, T = param(L, 'turrets') ?? 6;
    return (x, y) => {
      let u = (x + 0.5) / S, v = (y + 0.5) / S;
      u += (warp(u, v) - 0.5) * wa; v += (warp2(u, v) - 0.5) * wa;
      const ci = Math.floor(u * n), cj = Math.floor(v * n);
      let best = 0;
      for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
        const p = C.at(ci + di, cj + dj), s = (0.7 + 0.8 * env(p.x, p.y)) * Math.pow(p.s, 0.7);
        const R = rmax * (0.8 + 0.4 * Math.min(1, s)), dx = wrapD(u, p.x), dy = wrapD(v, p.y);
        const distSq = dx * dx + dy * dy;
        if (distSq > R * R * 2.5) continue;
        // 1. 넓은 빗구름 받침 (Convective shelf base)
        const qBase = 1 - distSq / (R * R * 2.2);
        if (qBase > 0) best = Math.max(best, s * 0.35 * Math.pow(qBase, 0.5));
        // 2. 중심 초거대 대류 기둥 (Central chimney updraft)
        const ang = Math.atan2(dy, dx);
        const rH = 1 + 0.2 * Math.cos(3 * ang + seed) + 0.15 * Math.sin(6 * ang);
        const qCore = 1 - distSq * (rH * rH) / (R * R);
        if (qCore > 0) best = Math.max(best, s * Math.pow(qCore, 0.85));
        // 3. 외곽 격렬한 난류 돔들
        const r2 = rng(Math.floor(p.s * 1e9) ^ (seed + 177));
        for (let t = 0; t < T; t++) {
          const a = r2() * 6.2832, off = (0.3 + 0.4 * r2()) * R, Rb = R * (0.35 + 0.3 * r2());
          const ex = dx - Math.cos(a) * off, ey = dy - Math.sin(a) * off;
          const aT = Math.atan2(ey, ex);
          const rHT = 1 + 0.25 * Math.cos(3 * aT + t * 1.8);
          const qT = 1 - (ex * ex + ey * ey) * (rHT * rHT) / (Rb * Rb);
          if (qT > 0) best = Math.max(best, s * (0.5 + 0.5 * r2()) * Math.pow(qT, 0.9));
        }
      }
      return best;
    };
  },
  // 적란운 모루: 탑과 같은 세포·휨 위에 큰 반지름의 둥근 판 — 바람 방향으로 늘이고 조금 밀어 둡니다.
  cbanvil(S, tileKm, seed, L) {
    const n = Math.max(1, Math.round(tileKm / (param(L, 'spacingKm') ?? 15)));
    const C = cells(n, seed), env = fbm(2, 3, seed + 7), warp = fbm(Math.max(4, n), 3, seed + 13), warp2 = fbm(Math.max(4, n), 3, seed + 17);
    const wa = (param(L, 'warp') ?? 0.35) / n, rmax = (param(L, 'radius') ?? 0.35) / n, skew = param(L, 'sizeSkew') ?? 1.5;
    const scale = param(L, 'anvilScale') ?? 3, stretch = param(L, 'stretch') ?? 1.2;
    const ang = ((param(L, 'windDeg') ?? 30) * Math.PI) / 180, ca = Math.cos(ang), sa = Math.sin(ang);
    return (x, y) => {
      let u = (x + 0.5) / S, v = (y + 0.5) / S;
      u += (warp(u, v) - 0.5) * wa; v += (warp2(u, v) - 0.5) * wa;
      const ci = Math.floor(u * n), cj = Math.floor(v * n);
      let best = 0;
      for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
        const p = C.at(ci + di, cj + dj), s = Math.pow(p.s, skew) * (0.4 + 1.2 * env(p.x, p.y));
        const R = rmax * (0.45 + 0.55 * Math.min(1, s)) * scale;
        // 바람 아래쪽으로 0.3R 밀고, 바람 방향으로 (1+stretch)배 늘입니다.
        const dx = wrapD(u, p.x) - ca * 0.3 * R, dy = wrapD(v, p.y) - sa * 0.3 * R;
        const along = (dx * ca + dy * sa) / (1 + stretch), across = -dx * sa + dy * ca;
        const q = 1 - Math.sqrt(along * along + across * across) / R;
        if (q > 0) best = Math.max(best, Math.min(1, s) * Math.pow(q, 0.5));
      }
      return best;
    };
  },
  // 난층운(비구름): 3중 복합 구조 (거시 먹구름 층 + 빗줄기 버가 샤프트 + 밑면에 찢겨 나부끼는 조각구름 Pannus)
  ns(S, tileKm, seed, L) {
    const baseScale = Math.max(2, Math.round(tileKm / 8));
    const baseOvercast = fbm(baseScale, 4, seed);
    const rainShaftL = Math.max(3, Math.round(tileKm / 3));
    const rainShaftW = Math.max(8, Math.round(tileKm / 0.8));
    const rainShafts = fbm2(rainShaftL, rainShaftW, 3, seed + 13);
    const scudScale = Math.max(6, Math.round(tileKm / 1.5));
    const scudClouds = fbm(scudScale, 4, seed + 37);
    const warp = fbm(Math.max(4, baseScale * 2), 3, seed + 19);
    const windDeg = param(L, 'windDeg') ?? 45;
    const ang = (windDeg * Math.PI) / 180;
    const ca = Math.cos(ang), sa = Math.sin(ang);

    return (x, y) => {
      let u = (x + 0.5) / S, v = (y + 0.5) / S;
      const wVal = (warp(u, v) - 0.5) * 0.08;
      u += wVal; v += wVal;
      const uRot = u * ca + v * sa, vRot = -u * sa + v * ca;

      // 1. 주 먹구름 기반 (0.6 ~ 1.0)
      const baseD = 0.65 + 0.35 * baseOvercast(u, v);
      // 2. 빗줄기 기둥/버가 샤프트 (강수 밴드)
      const shaft = Math.pow(Math.max(0, rainShafts(uRot, vRot) - 0.25) / 0.75, 1.2);
      // 3. 밑면 아래로 찢겨 나부끼는 하층 조각구름 (Pannus / Fractostratus)
      const scud = Math.pow(Math.max(0, scudClouds(u * 1.5, v * 1.5) - 0.35) / 0.65, 1.4);

      return Math.min(1.0, baseD * (0.8 + 0.35 * shaft) + 0.25 * scud);
    };
  },
  // 고층운·권층운: 큰 규모의 부드러운 판. 권층운은 약한 결(바람 방향)이 조금 섞입니다.
  as(S, tileKm, seed) {
    const g = fbm(Math.max(2, Math.round(tileKm / 6)), 4, seed);
    return (x, y) => 0.6 + 0.4 * g((x + 0.5) / S, (y + 0.5) / S);
  },
  cs(S, tileKm, seed, L) {
    const g = fbm(Math.max(2, Math.round(tileKm / 8)), 3, seed);
    const fibL = Math.max(2, Math.round(tileKm / 6)), fibW = Math.max(8, Math.round(tileKm / 0.4));
    const fib = fbm2(fibL, fibW, 2, seed + 7);
    const amt = param(L, 'rows') ?? 0.25;
    return (x, y) => {
      const u = (x + 0.5) / S, v = (y + 0.5) / S;
      return (0.65 + 0.35 * g(u, v)) * (1 - amt + amt * fib(u, v));
    };
  },
};

/**
 * 층별 종류·운량 → 날씨 바이트(RGBA8, S×S, 채널 r,g,b,a = 층 0..3). 운량 = 위에서 본 d > 0 면적 비율 —
 * d > 0 인 면적이 운량이 되게 문턱을 잡습니다(아래에서 본 화면 면적과의 차이는 `coverRemap`, §127).
 *
 * 생성기입니다 — 몇 줄마다 yield 해서 `makeGenusWeatherAsync` 가 JS 스레드를 오래 막지 않게 잘라 돕니다(§127:
 * 적운 512² 은 크롬에서 1.3초, 폰 JS 는 그 몇 배 — 그동안 화면이 멈췄습니다). 동기판은 끝까지 한 번에 돕니다.
 * 두 판의 바이트는 같습니다(계산 순서가 같음).
 */
// ───── 연속 형태 생성기(morph) ─────
/** 방위(°, 북 0 동 90)에 가장 가까운 작은 정수 방향 (a, b) ∈ [−3, 3]² — 정수라야 회전한 좌표가 타일 주기를 지킵니다(10~20° 양자화). */
function intDir(deg: number): [number, number] {
  const r = (deg * Math.PI) / 180, ex = Math.sin(r), ey = Math.cos(r);
  let best: [number, number] = [1, 0], bestCos = -2, bestLen = 9;
  for (let b = -3; b <= 3; b++) for (let a = -3; a <= 3; a++) {
    if (!a && !b) continue;
    const L = Math.hypot(a, b), c = (a * ex + b * ey) / L;
    if (c > bestCos + 1e-6 || (Math.abs(c - bestCos) <= 1e-6 && L < bestLen)) { best = [a, b]; bestCos = c; bestLen = L; }
  }
  return best;
}
/** 방위 deg 로 늘인 주기 fbm — 결 길이 lenKm(바람 방향)·폭 widKm. */
function alignedFbm(deg: number, lenKm: number, widKm: number, tileKm: number, oct: number, seed: number): F2 {
  const [a, b] = intDir(deg), L = Math.hypot(a, b);
  const f = fbm2(Math.max(1, Math.round(tileKm / (lenKm * L))), Math.max(1, Math.round(tileKm / (widKm * L))), oct, seed);
  return (u, v) => f(a * u + b * v, -b * u + a * v);
}

/**
 * 하나의 생성기: 사인파 판(spectralNoise) ⊕ 보로노이 거품(+ c 가 크면 터렛) ⊕ 얼음 결(alignedFbm), 좌표 비틀기와 전단파.
 *   f = lerp(판, 거품·덮개, smoothstep(0.15, 0.6, c)) → lerp(·, 결, 0.8·ice) → × (1 − w + w·물결)
 * 문턱(면적 = 운량)·d 바이트는 genusWeatherSteps 의 기존 단계가 맡습니다.
 */
export function morphField(S: number, tileKm: number, seed: number, m: MorphParams): FieldPx {
  const cellKm = Math.max(0.2, m.cellKm), c = m.c;
  const n = Math.max(2, Math.round(tileKm / cellKm));
  // 판·덮개는 큰 규모만(파수 상한 8·3) — 스펙트럼 잡음은 파수² 만큼 비싸 폰에서 막힘.
  const sheet = spectralNoise(Math.min(8, Math.max(1, tileKm / (3 * cellKm))), m.aniso, m.aniso > 1.01 ? m.windDeg : null, seed + 1);
  const env = spectralNoise(Math.min(3, Math.max(1, tileKm / (8 * cellKm))), 1, null, seed + 5);
  const wn = Math.min(32, Math.max(4, Math.round(tileKm / (2 * cellKm))));
  const warp = fbm(wn, 3, seed + 11), warp2 = fbm(wn, 3, seed + 13), wa = 0.35 / n;
  const bubbleW = smoothstep(0.15, 0.6, c), turretW = smoothstep(0.6, 1, c);
  const C = cells(n, seed + 3, 0.85);
  const st = Math.sqrt(Math.max(1, m.aniso));
  const wr = (m.windDeg * Math.PI) / 180, ex = Math.sin(wr), ey = Math.cos(wr);
  // 터렛(세포 둘레 부속 봉우리)은 세포마다 한 번만 뽑아 둡니다.
  const T = 6, tur = new Float32Array(n * n * T * 4);
  if (turretW > 0) for (let i = 0; i < n * n; i++) {
    const r = rng((seed ^ (i * 7919 + 17)) | 0);
    for (let t = 0; t < T; t++) { const o = (i * T + t) * 4; tur[o] = r() * 6.2832; tur[o + 1] = 0.3 + 0.35 * r(); tur[o + 2] = 0.35 + 0.25 * r(); tur[o + 3] = 0.6 + 0.4 * r(); }
  }
  const fiber = m.ice > 0.02 ? alignedFbm(m.windDeg, Math.max(2, 3 * cellKm), Math.max(0.12, cellKm / 8), tileKm, 2, seed + 21) : null;
  const band = m.ice > 0.02 ? alignedFbm(m.windDeg, 12, 2.5, tileKm, 3, seed + 23) : null;
  let wk: [number, number] = [0, 0];
  if (m.wave > 0) { const [a, b] = intDir(m.waveDeg), k = Math.max(1, Math.round(tileKm / (2.5 * cellKm) / Math.hypot(a, b))); wk = [a * k, b * k]; }
  const bubbleAt = (u: number, v: number) => {
    const ci = Math.floor(u * n), cj = Math.floor(v * n);
    let best = 0;
    for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
      const I = ci + di, J = cj + dj, p = C.at(I, J), idx = (((J % n) + n) % n) * n + (((I % n) + n) % n);
      const dx = wrapD(u, p.x), dy = wrapD(v, p.y);
      const R = (0.62 / n) * (0.6 + 0.4 * p.s), h = 0.55 + 0.45 * p.t;
      const al = (dx * ex + dy * ey) / st, ac = (-dx * ey + dy * ex) * st;
      const q0 = 1 - (al * al + ac * ac) / (R * R);
      if (q0 > 0) best = Math.max(best, h * Math.sqrt(q0));
      if (turretW > 0 && q0 > -1) {
        for (let t = 0; t < T; t++) {
          const o = (idx * T + t) * 4, tx = al - Math.cos(tur[o]) * tur[o + 1] * R, ty = ac - Math.sin(tur[o]) * tur[o + 1] * R, rb = tur[o + 2] * R;
          const qt = 1 - (tx * tx + ty * ty) / (rb * rb);
          if (qt > 0) best = Math.max(best, turretW * h * tur[o + 3] * Math.sqrt(qt));
        }
      }
    }
    return best;
  };
  return (x, y) => {
    const u0 = (x + 0.5) / S, v0 = (y + 0.5) / S;
    const u = u0 + (warp(u0, v0) - 0.5) * wa, v = v0 + (warp2(u0, v0) - 0.5) * wa;
    const sh = sheet(u, v);
    let f = bubbleW > 0 ? sh + (bubbleAt(u, v) * (0.5 + env(u0, v0)) - sh) * bubbleW : sh;
    if (fiber && band) {
      const r = 1 - Math.abs(2 * fiber(u, v) - 1), bm = Math.min(1, Math.max(0, (band(u, v) - 0.42) / 0.25));
      f += (bm * (0.25 + 0.75 * r * r * r * r) * (0.5 + sh) - f) * 0.8 * m.ice;
    }
    if (m.wave > 0) f *= 1 - m.wave + m.wave * (0.5 + 0.5 * Math.cos(6.2831853 * (wk[0] * u + wk[1] * v)));
    return f;
  };
}

/** 연속 손잡이 → 층 손잡이(단면·소광·모양 잡음). c 0 판 · 0.5 층적운 · 1 적운 사이 선형 보간, 단면은 돔(mode 0) 하나(셰이더 그대로). */
const MORPH_SHEET: Partial<GenusParams> = { base: 0.05, top: 0.05, edge: 2, ao: 0.5, domePow: 1, densityScale: 0.2, shapeAmount: 0.15, shapeDetailAmount: 0.1, topQuantile: 0.6 };
const MORPH_KEYS = ['base', 'top', 'edge', 'ao', 'domePow', 'densityScale', 'shapeAmount', 'shapeDetailAmount', 'topQuantile'] as const;
export function morphShapeOpts(m: MorphParams): Partial<GenusParams> {
  const anchor = (g: 'sc' | 'cu') => ({ ...GENUS[g], topQuantile: GENUS[g].topQuantile ?? 0.997 });
  const [a, b, t] = m.c <= 0.5 ? [MORPH_SHEET, anchor('sc'), m.c / 0.5] : [anchor('sc'), anchor('cu'), (m.c - 0.5) / 0.5];
  const out: Partial<GenusParams> = { mode: 0 };
  for (const k of MORPH_KEYS) { const x = a[k] as number, y = b[k] as number; out[k] = Math.round((x + (y - x) * t) * 1e4) / 1e4; }
  return out;
}
/** 운량 역표도 같은 보간(판 = 항등, sc·cu 는 §127 표). 재측정 전까지 근사입니다. */
export function morphCoverIn(m: MorphParams, cover: number): number {
  const sc = genusCoverIn('sc', cover), cu = genusCoverIn('cu', cover);
  return m.c <= 0.5 ? cover + (sc - cover) * (m.c / 0.5) : sc + (cu - sc) * ((m.c - 0.5) / 0.5);
}

/**
 * 안정층 판 구름의 무늬(2026-11-13) — 소용돌이 대신 상층 대기의 원리로:
 *  1) 습윤 패치: 수백 km 규모로 천천히 올라가는 공기(온난 전선 앞 등)가 만드는 넓은 덮개 — 30 km 규모의 부드러운 잡음.
 *  2) 줄무늬: 층 위아래 바람 차이(전단 ΔU)가 무늬를 그 방향으로 늘림. 늘임 A = 2 + ΔU/(3 m/s) (2~8), 폭 약 4 km, 약하게(판 구름은 거의 고른 회색).
 *  3) 물결(파상운): 안정층(부력 진동수 N)에 전단이 걸리면 중력파 — 파장 λ = 2π·ΔU/N (2~15 km), 마루는 전단에 수직.
 *     세기는 리처드슨 수 Ri = N²/(ΔU/Δz)² 가 작을수록 셈(Ri 3 이상 거의 없음, 0.5 에서 최대).
 * 모든 파수는 타일 정수 파수라 경계가 이어짐. 값이 클수록 구름 — 뒤의 운량 문턱이 그대로 씀.
 */
/**
 * 상층 권운·권층운 연속체 무늬 — 저층 소용돌이(flowCore) 없이 상층 유체역학 요소로 합성:
 *  1) 국지 생성핵(2D cellEnv·microMottle)과 대규모 곡선 사행 왜곡(macroWarp + swirl)으로 일직선 직조감 제거
 *  2) 강한 연직 전단·낮은 베일에서는 굽어진 빙정 붓터치(실털형, 비등방 2.5~3.5:1)가 살아남
 *  3) 높은 베일·약한 전단에서는 광역 습윤 패치(moist)와 부드러운 2D 확산 덩어리로 하늘에 퍼짐
 *  4) 성층 안정도(N)·리처드슨 수(Ri)에 따른 중력파 물결도 휘어진 좌표 위에서 약하게 적용
 */
function cirrusField(S: number, tileKm: number, seed: number, L: GenusLayer): FieldPx {
  const o = (L.opts ?? {}) as Record<string, number | undefined>;
  const su = o.shearU ?? 0, sv = o.shearV ?? 0, dzKm = Math.max(0.3, o.shearDzKm ?? 2);
  const dU = Math.hypot(su, sv) / 3.6;
  const wu = o.windU ?? 0, wv = o.windV ?? 0, wSpd = Math.hypot(wu, wv) / 3.6;
  const fbDeg = param(L, 'windDeg') ?? 30;
  const windDeg = wSpd > 0.5 ? ((Math.atan2(wu, wv) * 180) / Math.PI + 360) % 360 : fbDeg;
  const shearDeg = dU > 1 ? ((Math.atan2(su, sv) * 180) / Math.PI + 360) % 360 : windDeg;
  const N = Math.min(0.03, Math.max(0.003, o.flowN ?? 0.01));
  const sh = dU / (dzKm * 1000);
  const Ri = (N * N) / Math.max(sh * sh, 1e-10);
  const veil = Math.min(1, Math.max(0, fp(L, 'flowVeil') ?? 0.25));
  // 강한 연직 전단(jet/shear) 또는 상층 제트풍일수록 긴 실털·갈고리(Uncinus)·갈비뼈(Vertebratus) 꼬리 성분이 뚜렷해집니다.
  const jetDrive = Math.max(dU, wSpd * 0.45);
  const shearFib = Math.min(1, Math.max(0.35, (jetDrive - 1.5) / 9));

  // 대규모 S자 상층 기류 굽힘(8~14 km) + 중규모 와류 왜곡 — 일직선 바코드 느낌 없이 갈고리·부채꼴로 휘어지게 함
  // 저주파 성분(wa* · moist)은 Nyquist 파수 <= 10 이므로 64×64 격자에 1회 계산 뒤 쌍선형 보간해 화소당 비용을 크게 낮춤
  const macroWarpU = makeFbm2Data(2, 2, 2, seed + 11, 101), macroWarpV = makeFbm2Data(2, 2, 2, seed + 13, 101);
  const swirlU = makeFbm2Data(4, 2, 2, seed + 19, 101), swirlV = makeFbm2Data(4, 2, 2, seed + 23, 101);
  const waMacro = 0.22 - 0.06 * veil;
  const waSwirl = 0.08 - 0.025 * veil;

  const moist = spectralNoise(Math.max(1, tileKm / 26), 1, null, seed + 1);
  const WG = 64, WM = 63;
  const warpDu = new Float32Array(WG * WG), warpDv = new Float32Array(WG * WG), moistG = new Float32Array(WG * WG);
  for (let gy = 0; gy < WG; gy++) {
    const v0 = gy / WG;
    for (let gx = 0; gx < WG; gx++) {
      const u0 = gx / WG, p = gy * WG + gx;
      warpDu[p] = (evalFbm2(macroWarpU, u0, v0) - 0.5) * waMacro + (evalFbm2(swirlU, u0, v0) - 0.5) * waSwirl;
      warpDv[p] = (evalFbm2(macroWarpV, u0, v0) - 0.5) * waMacro + (evalFbm2(swirlV, u0, v0) - 0.5) * waSwirl;
      moistG[p] = moist(u0, v0);
    }
  }

  // 2D 생성핵 덩어리 및 잔구름 얼룩
  const cellEnv = makeFbm2Data(2, 2, 3, seed + 29, 101);
  const microMottle = makeFbm2Data(5, 3, 2, seed + 31, 101);
  // 하늘을 길게 가로지르는 주 권운 띠(streakD · tuftD)와 갈고리·갈래 깃털(wispD · branchPosD · branchNegD)
  // 주의: 1 - |2f - 1| 등고선 추출은 봉우리(f > 0.5) 한가운데를 파내어 2줄 평행 레일/지문 무늬를 만들므로
  // 양(+)의 봉우리 추출(smoothstep peak)만 사용하여 속이 꽉 차고 끝이 붓터치처럼 풀리는 자연스러운 권운 다발을 만듭니다.
  const [sa, sb] = intDir(shearDeg), sL = Math.hypot(sa, sb);
  const streakD = makeFbm2Data(Math.max(1, Math.round(tileKm / (16.0 * sL))), Math.max(2, Math.round(tileKm / (3.2 * sL))), 3, seed + 3, 131);
  const [ta, tb] = intDir(windDeg), tL = Math.hypot(ta, tb);
  const tuftD = makeFbm2Data(Math.max(1, Math.round(tileKm / (18.0 * tL))), Math.max(2, Math.round(tileKm / (3.6 * tL))), 3, seed + 7, 131);
  const wispD = makeFbm2Data(Math.max(1, Math.round(tileKm / (12.0 * sL))), Math.max(3, Math.round(tileKm / (1.8 * sL))), 2, seed + 17, 131);
  // 갈고리권운(Cirrus uncinus) & 갈비뼈권운(Vertebratus) 완만한 J-곡선 횡방향 변조 격자
  const ribD = makeFbm2Data(Math.max(2, Math.round(tileKm / (5.5 * sL))), Math.max(2, Math.round(tileKm / (6.0 * sL))), 2, seed + 27, 131);
  const [b1a, b1b] = intDir((shearDeg + 22) % 360), b1L = Math.hypot(b1a, b1b);
  const branchPosD = makeFbm2Data(Math.max(1, Math.round(tileKm / (10.5 * b1L))), Math.max(3, Math.round(tileKm / (2.0 * b1L))), 2, seed + 37, 131);
  const [b2a, b2b] = intDir((windDeg + 340) % 360), b2L = Math.hypot(b2a, b2b);
  const branchNegD = makeFbm2Data(Math.max(1, Math.round(tileKm / (10.5 * b2L))), Math.max(3, Math.round(tileKm / (2.0 * b2L))), 2, seed + 43, 131);

  // 등고선 구멍(hollow ring)이 없는 양(+)의 봉우리 붓터치 함수
  const peak = (val: number, lo: number, hi: number, p: number) => Math.pow(smoothstep(lo, hi, val), p);

  const lamKm = Math.min(15, Math.max(3.5, (2 * Math.PI * Math.max(dU, 3)) / N / 1000));
  const kk = Math.max(1, Math.round(tileKm / lamKm / sL));
  const wA = 0.06 * (1 - 0.5 * veil) * smoothstep(3, 0.5, Ri);
  const ph = rng(seed + 5)() * 6.2832;
  const needSheet = veil > 1e-4;
  const needFilament = veil < 0.9999;

  return (x, y) => {
    const u0 = (x + 0.5) / S, v0 = (y + 0.5) / S;
    const u = u0 + bilinearPow2(warpDu, WG, WM, u0, v0);
    const v = v0 + bilinearPow2(warpDv, WG, WM, u0, v0);

    const m = bilinearPow2(moistG, WG, WM, u0, v0);
    const ce = evalFbm2(cellEnv, u, v);
    const cellMask = smoothstep(0.16, 0.68, ce);
    // 생성핵에서 뻗어나갈수록 횡방향으로 부채꼴처럼 벌어지는 비선형 왜곡(splay)
    const splay = (ce - 0.5) * 0.18 + (m - 0.5) * 0.10;

    let mm = 0, brush = 0, streamer = 0;
    if (needSheet || (needFilament && cellMask > 0)) {
      const su = sa * u + sb * v, sv = -sb * u + sa * v + splay;
      const tu = ta * u + tb * v, tv = -tb * u + ta * v - splay * 0.85;
      mm = evalFbm2(microMottle, u, v);
      const stVal = evalFbm2(streakD, su, sv);
      const tfVal = evalFbm2(tuftD, tu, tv);
      brush = 0.50 * tfVal + 0.50 * stVal;
      const pStreak = peak(stVal, 0.28, 0.82, 1.35);
      const pTuft = peak(tfVal, 0.28, 0.82, 1.35);
      streamer = 0.56 * pStreak + 0.44 * pTuft;
    }

    let filament = 0;
    if (needFilament) {
      if (cellMask > 0) {
        const patchyMix = 0.28 * ce + 0.14 * mm + 0.58 * (0.45 * brush + 0.55 * streamer);
        let filCell = patchyMix;
        if (shearFib > 1e-4) {
          const suBase = sa * u + sb * v, svBase = -sb * u + sa * v + splay * 1.15;
          // Uncinus J-갈고리 궤적: 생성핵(ce 높음)에서 꼬리(ce 낮음)로 갈수록 전단 하류로 부드럽게 J자 포물선을 그리며 휘어짐
          const tailFrac = Math.pow(Math.max(0, 1 - ce), 1.45);
          const ribMod = evalFbm2(ribD, suBase, svBase) - 0.5;
          const suHook = suBase - 0.15 * shearFib * tailFrac;
          const svHook = svBase + (0.20 * tailFrac + 0.10 * ribMod) * shearFib;
          const b1u = b1a * u + b1b * v, b1v = -b1b * u + b1a * v + splay * 1.30 + 0.14 * shearFib * tailFrac;
          const b2u = b2a * u + b2b * v, b2v = -b2b * u + b2a * v - splay * 1.25 - 0.12 * shearFib * tailFrac;
          const pMain = peak(evalFbm2(wispD, suHook, svHook), 0.30, 0.80, 1.45);
          const pPos = peak(evalFbm2(branchPosD, b1u, b1v), 0.32, 0.82, 1.50);
          const pNeg = peak(evalFbm2(branchNegD, b2u, b2v), 0.32, 0.82, 1.50);
          const ribEnv = 0.72 + 0.28 * smoothstep(0.25, 0.75, ribMod + 0.5);
          const branchPlume = Math.max(pMain, 0.88 * pPos * ribEnv, 0.85 * pNeg * ribEnv);
          const feathery = (0.22 + 0.78 * (0.58 * streamer + 0.42 * brush)) * (0.38 * pMain + 0.44 * branchPlume + 0.18 * (0.5 * pPos + 0.5 * pNeg));
          filCell += (feathery - patchyMix) * shearFib;
        }
        filament = cellMask * filCell + (1 - cellMask) * (0.16 * m + 0.12 * streamer);
      } else {
        filament = 0.16 * m + 0.10 * ce;
      }
    }

    // 퍼지는 베일 성분: 직선 줄무늬 거의 없이 넓은 습윤장 + 뭉근한 2D 얼룩 + 아주 희미한 곡선 결
    const sheet = needSheet ? (0.56 * m + 0.24 * ce + 0.12 * mm + 0.08 * brush) : 0;

    const w = wA > 0 ? wA * (0.5 + 0.5 * Math.cos(6.2831853 * kk * (sa * u + sb * v) + ph)) : 0;
    return filament + (sheet - filament) * veil + w * (0.35 + 0.65 * m);
  };
}

function stratiformField(S: number, tileKm: number, seed: number, L: GenusLayer): FieldPx {
  if (L.genus === 'ci') return cirrusField(S, tileKm, seed, L);
  const o = (L.opts ?? {}) as Record<string, number | undefined>;
  const su = o.shearU ?? 0, sv = o.shearV ?? 0, dzKm = Math.max(0.3, o.shearDzKm ?? 2);
  const dU = Math.hypot(su, sv) / 3.6;                       // m/s
  const N = Math.min(0.03, Math.max(0.003, o.flowN ?? 0.01));
  const sh = dU / (dzKm * 1000);
  const Ri = (N * N) / Math.max(sh * sh, 1e-10);
  const wu = o.windU ?? 0, wv = o.windV ?? 0, wSpd = Math.hypot(wu, wv) / 3.6;
  const dirDeg = dU > 1 ? ((Math.atan2(su, sv) * 180) / Math.PI + 360) % 360 : ((Math.atan2(wu, wv) * 180) / Math.PI + 360) % 360;
  const A = Math.min(8, Math.max(2, 2 + dU / 3));
  // 강풍·강전단 고층운(as)·권층운(cs): 밋밋한 안개판 대신 바람에 깎인 비대칭 날개/렌즈형 능선과 빗살 꼬리(virga wing)가 발현되도록 가중치 산출
  const jetW = Math.min(1, Math.max(0, (Math.max(dU, wSpd * 0.45) - 3.5) / 13));
  // 24 km 타일이 k=1 단일 사인파(한쪽은 맑음·반대쪽은 매끈한 거대 벽)로 갈라지지 않게 2~3파장 + 도메인 워프 + 중/소규모 패치를 섞습니다.
  const moist = spectralNoise(Math.max(2, tileKm / 12), 1, null, seed + 1);
  const macroWarpU = makeFbm2Data(2, 2, 2, seed + 11, 101), macroWarpV = makeFbm2Data(2, 2, 2, seed + 13, 101);
  const swirlU = makeFbm2Data(4, 2, 2, seed + 19, 101), swirlV = makeFbm2Data(4, 2, 2, seed + 23, 101);
  const WG = 64, WM = 63;
  const warpDu = new Float32Array(WG * WG), warpDv = new Float32Array(WG * WG);
  const waM = 0.14 + 0.05 * jetW, waS = 0.05 * jetW;
  for (let gy = 0; gy < WG; gy++) {
    const v0 = gy / WG;
    for (let gx = 0; gx < WG; gx++) {
      const u0 = gx / WG, idx = gy * WG + gx;
      warpDu[idx] = (evalFbm2(macroWarpU, u0, v0) - 0.5) * waM + (evalFbm2(swirlU, u0, v0) - 0.5) * waS;
      warpDv[idx] = (evalFbm2(macroWarpV, u0, v0) - 0.5) * waM + (evalFbm2(swirlV, u0, v0) - 0.5) * waS;
    }
  }
  const patch = makeFbm2Data(Math.max(3, Math.round(tileKm / 6)), Math.max(3, Math.round(tileKm / 6)), 3, seed + 17, 101);
  const fine = makeFbm2Data(Math.max(5, Math.round(tileKm / 3.0)), Math.max(5, Math.round(tileKm / 3.0)), 2, seed + 29, 101);
  // 주기 격자 기반 비등방 fbm 으로 수백 개 사인파 적분(spectralNoise)을 대체해 CPU 비용을 크게 줄임.
  const stria = alignedFbm(dirDeg, Math.min(24, 4.5 * A), 4.2, tileKm, 3, seed + 3);
  const wingFbm = alignedFbm((dirDeg + 18) % 360, Math.min(24, 3.8 * A), 2.6, tileKm, 2, seed + 37);
  const lamKm = Math.min(15, Math.max(3.5, (2 * Math.PI * Math.max(dU, 3)) / N / 1000));
  const [a, b] = intDir(dirDeg), kk = Math.max(1, Math.round(tileKm / lamKm / Math.hypot(a, b)));
  const wA = 0.12 * smoothstep(3, 0.5, Ri);
  const ph = rng(seed + 5)() * 6.2832;
  return (x, y) => {
    const u0 = (x + 0.5) / S, v0 = (y + 0.5) / S;
    const u = u0 + bilinearPow2(warpDu, WG, WM, u0, v0);
    const v = v0 + bilinearPow2(warpDv, WG, WM, u0, v0);
    const m = moist(u, v);
    const p = evalFbm2(patch, u, v);
    const fn = evalFbm2(fine, u, v);
    const st = stria(u, v);
    const baseSheet = 0.46 * m + 0.24 * p + 0.16 * fn + 0.14 * st;
    let out = baseSheet;
    if (jetW > 1e-3) {
      // 바람맞이 앞전은 예리하게 솟고 뒤쪽으로 갈퀴·날개처럼 뻗는 비대칭 전단 능선(등고선 구멍 없이 양의 봉우리만 추출)
      const tailShift = Math.pow(Math.max(0, 1 - p), 1.35) * 0.14 * jetW;
      const wg = wingFbm(u - tailShift * 0.6, v + tailShift);
      const wingPeak = Math.pow(smoothstep(0.26, 0.80, st), 1.30);
      const streakPeak = Math.pow(smoothstep(0.30, 0.82, wg), 1.40);
      const shearedWing = (0.32 + 0.68 * m) * (0.50 * wingPeak + 0.34 * streakPeak + 0.16 * fn);
      out += (shearedWing - baseSheet) * (0.60 * jetW);
    }
    const w = wA > 0 ? wA * (0.5 + 0.5 * Math.cos(6.2831853 * kk * (a * u + b * v) + ph)) : 0;
    return out + w * (0.35 + 0.65 * m);
  };
}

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
  /** 종류 없는 채널에 넣을 기본 잡음 운량(0~1) — takram 기본 모양(순위 문턱 fbm)으로 채웁니다. */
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

import { deckWeight } from './cloudGenusShaders';

// ── GLSL 셰이더 패치 및 유니폼 계층 (cloudGenusShaders.ts에서 re-export) ──
export {
  MULTI_SCATTER_ORIG,
  MULTI_SCATTER_FAST,
  patchMultiScatterCache,
  GENUS_LIGHT_DECL,
  SUN_MARCH_EARLY_TAU,
  TAKRAM_LITE_EARLY_TAU,
  deckWeight,
  diffuseTransmission,
  SUN_MARCH_FIRST_MAX_M,
  sunMarchGrowth,
  sunMarchFirstStep,
  setGenusLight,
  CLOUD_DEBUG_VIEW_COUNT,
  setGenusDiff3D,
  setGenusDebugView,
  patchGenusShader,
  setGenusFrame,
  lastGenusDeckW,
  setGenusUniforms,
  injectGenusIce,
  applyGenusFloors,
  withDeferredVariantRefresh,
  injectGenusSkeleton,
  setGenusSkeleton,
  setGenusPhysics,
  setGenusLightFloors,
  injectGenusDiffuse,
  setGenusDiffuse,
  genusEnvelope,
  SHAPE_FLOOR,
  genusLayerShape,
  GRAIN_KNOBS_OFF,
  GRAIN_CLOUD_WITNESS,
  GRAIN_KNOB,
  GRAIN_ERODE_ANCHOR,
  injectGrainErode,
  GRAIN_REFINE_INIT,
  GRAIN_REFINE_GAP,
  GRAIN_REFINE_EMPTY,
  GRAIN_REFINE_HIT,
  GRAIN_REFINE_CLOUD,
  injectGrainRefine,
  GRAIN_SUN_SHAPE,
  GRAIN_SUN_SAMPLE,
  GRAIN_SUN_END,
  injectTakramSunLite,
  setTakramSunLite,
  injectGrainSunLowpass,
  GRAIN_JITTER_ANCHOR,
  injectGrainJitter,
  setTsunShader,
  setTsunUniforms,
  setLightingFix,
  setGrainKnobs,
  SUN_BAKE_N,
  SUN_BAKE_S,
  SUN_BAKE_HALF_M,
  SUN_BAKE_STEPS,
  SUN_BAKE_LOCAL,
  patchSunBake,
  patchSunMarchLite,
} from './cloudGenusShaders';
export type {
  GrainKnobs,
  SunMarchVariant,
} from './cloudGenusShaders';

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
