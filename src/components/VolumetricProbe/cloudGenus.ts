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
import { perfMark } from '../../utils/appPerf';
import { DataTexture, LinearFilter, LinearMipMapLinearFilter, NoColorSpace, RepeatWrapping, RGBAFormat, UnsignedByteType, Vector3, Vector4 } from 'three';
import { COLUMN_N, DIFFUSE_G, DIFFUSE_GLSL, DIFFUSE_K, ICE_DIFFUSE_SCALE, INV_2PI, MU0_MIN, SKY_SECANT } from './cloudDiffuse';
import { FLOW_DEFAULTS, FLOW_D_POW, GENUS_FLOW, camCellOffset, flowComposeSteps, flowCoreSteps, flowLayerWeightsOf, newFlowCore, normalizeTemplate, quantileHist, rankNormalize, rankNormalizeSteps, type FlowCore, type FlowLayerParams, type FlowSceneParams } from './cloudFlow';
import type { Skeleton } from './cloudSkeleton';
import type { MorphParams } from './cloudMorph';
import { mulberry32 as rng } from '../../utils/math';
import { applyLightingFixClouds, LIGHTING_FIX_OFF, type LightingFixFlags } from './lightingFix';
import { injectTsun, syncTsunUniforms, tsunUniformValues, type TsunShaderConfig, type TsunUniformValues } from './cloudTsun';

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
const smoothstep = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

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
): Promise<Map<number, Float32Array> | undefined> {
  if (!flow) return undefined;
  let nb: typeof import('../../../modules/native-bake');
  try { nb = require('../../../modules/native-bake'); } catch { return undefined; }
  if (!nb.isNativeBakeAvailable()) return undefined;
  const out = new Map<number, Float32Array>();
  for (let k = 0; k < layers.length; k++) {
    const L = layers[k];
    if (!L || !(L.cover > 0) || k > 3) continue;
    if (!((fp(L, 'flow') ?? 0) > 0) || !((fp(L, 'flowLaminar') ?? 0) > 0)) continue;
    if (layerBaseFieldCache.has(layerPatternKey(L, S, tileKm, seed, k, flow))) continue;
    const o = (L.opts ?? {}) as Record<string, number | undefined>;
    const fSeed = (fp(L, 'flowSeed') ?? seed) + k * 101;
    const raw = L.genus === 'ci'
      ? await nb.nativeCirrusRaw(S, tileKm, fSeed, o.shearU ?? 0, o.shearV ?? 0, o.shearDzKm ?? 2, o.flowN ?? 0.01, o.windU ?? 0, o.windV ?? 0, param(L, 'windDeg') ?? 30, fp(L, 'flowVeil') ?? 0.25)
      : await nb.nativeStratiformRaw(S, tileKm, fSeed, o.shearU ?? 0, o.shearV ?? 0, o.shearDzKm ?? 2, o.flowN ?? 0.01, o.windU ?? 0, o.windV ?? 0);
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
): Promise<DataTexture | null> {
  // 조각 길이는 함수로도 받음 — 미리 굽기가 끄는 동안 짧게, 손을 떼면 길게(같은 굽기를 이어서).
  const slice = typeof sliceMs === 'function' ? sliceMs : () => sliceMs;
  const data = new Uint8Array(S * S * 4);
  const stats: { s90?: number; hoursUsed?: number; umax?: number; stage?: string; hits?: string[] } = {};
  const stageMs: Record<string, number> = {};
  const activeCount = Math.max(1, layers.filter(L => L && L.cover > 0).length);

  // 1순위: C++ 멀티스레드 통합 날씨 굽기 (판구름·권운·흐름핵·템플릿·합성·번짐·순위 한 번에)
  let skipMask = 0;
  try {
    const nb = require('../../../modules/native-bake') as typeof import('../../../modules/native-bake');
    if (nb.isNativeBakeAvailable()) {
      const tNatAll = Date.now();
      const packed = packWeatherForNative(layers, tileKm, seed, plainCover, flow);
      const natRes = await nb.nativeBakeWeatherRaw(S, packed.scalars, packed.layerSpecs);
      if (cancelled()) return null;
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
    }
  } catch { /* 폴백 */ }

  // 2순위 (구버전 네이티브 또는 일부 non-flow 층 남음): 판구름/권운 원시장 선계산 + 남은 채널 JS 계산
  const tNative = Date.now();
  const preRaw = await nativePrecomputeStratiform(layers, S, tileKm, seed, flow);
  if (preRaw) perfMark('날씨굽기:네이티브 판구름', { ms: Date.now() - tNative, 층: Array.from(preRaw.keys()).join(','), S });
  if (cancelled()) return null;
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

type PatchableMaterial = { fragmentShader: string; uniforms: Record<string, { value: unknown }>; needsUpdate: boolean };
/**
 * 위키 optimization-review A2 · A3(2026-11-26): takram 다중 산란 근사를 같은 값으로 싸게.
 *  - 위상(이중 HG, 옥타브마다 2 pow)은 cosθ(시선 · 해 각)에만 달림 — 한 화소 안에서 일정하므로 처음 한 번만 세어 두고 다시 씀.
 *  - 옥타브 감쇠 exp(−τ·0.5ⁱ) 8 번 → 가장 작은 것 exp 1 번 + 제곱 7 번(e^(−τ/2ⁱ) = (e^(−τ/2ⁱ⁺¹))²).
 * 합 순서만 바뀜(부동소수 반올림 수준 차이). 구름 패스에만 있음(그림자 패스엔 이 함수가 없음).
 */
export const MULTI_SCATTER_ORIG = [
  'float approximateMultipleScattering(const float opticalDepth, const float cosTheta) {',
  '  // Multiple scattering approximation',
  '  // See: https://fpsunflower.github.io/ckulla/data/oz_volumes.pdf',
  '  // a: attenuation, b: contribution, c: phase attenuation',
  '  vec3 coeffs = vec3(1.0); // [a, b, c]',
  '  const vec3 attenuation = vec3(0.5, 0.5, 0.5); // Should satisfy a <= b',
  '  float scattering = 0.0;',
  '  float beerLambert;',
  '  #pragma unroll_loop_start',
  '  for (int i = 0; i < 12; ++i) {',
  '    #if UNROLLED_LOOP_INDEX < MULTI_SCATTERING_OCTAVES',
  '    beerLambert = exp(-opticalDepth * coeffs.y);',
  '    scattering += coeffs.x * beerLambert * phaseFunction(cosTheta, coeffs.z);',
  '    coeffs *= attenuation;',
  '    #endif // UNROLLED_LOOP_INDEX < MULTI_SCATTERING_OCTAVES',
  '  }',
  '  #pragma unroll_loop_end',
  '  return scattering;',
  '}',
].join('\n');
export const MULTI_SCATTER_FAST = [
  'float gMsCos = 2.0;',
  'float gMsPhase[MULTI_SCATTERING_OCTAVES];',
  'float approximateMultipleScattering(const float opticalDepth, const float cosTheta) {',
  '  if (cosTheta != gMsCos) {',
  '    gMsCos = cosTheta;',
  '    float gC = 1.0;',
  '    for (int i = 0; i < MULTI_SCATTERING_OCTAVES; ++i) { gMsPhase[i] = phaseFunction(cosTheta, gC); gC *= 0.5; }',
  '  }',
  '  float gC1 = mix(1.25, 2.15, smoothstep(-0.45, 0.75, cosTheta));',
  '  float gC2 = mix(0.28, 0.62, smoothstep(-0.45, 0.75, cosTheta));',
  '  float gSimT = 1.0 / (1.0 + gC1 * opticalDepth + gC2 * opticalDepth * opticalDepth);',
  '  float gA = exp2(-float(MULTI_SCATTERING_OCTAVES - 1));',
  '  float gBl = exp(-opticalDepth * gA);',
  '  float scattering = 0.0;',
  '  for (int i = MULTI_SCATTERING_OCTAVES - 1; i >= 1; --i) { scattering += gA * min(gBl, gSimT) * gMsPhase[i]; gBl *= gBl; gA *= 2.0; }',
  '  scattering += gBl * gMsPhase[0];',
  '  return scattering;',
  '}',
].join('\n');
export function patchMultiScatterCache(mat: PatchableMaterial): void {
  const src = mat.fragmentShader;
  const head = 'float approximateMultipleScattering(const float opticalDepth, const float cosTheta) {';
  const i = src.indexOf(head);
  if (i < 0) return;   // 그림자 패스 — 함수 없음
  const tail = '  return scattering;\n}';
  const j = src.indexOf(tail, i);
  const body = j > i ? src.slice(i, j + tail.length) : '';
  // 원식의 핵심 줄이 그대로인지 확인(공백 · 주석 차이는 허용) — 바뀌었으면 손대지 않음.
  if (!body || !/exp\(-opticalDepth \* coeffs\.y\)/.test(body) || !/coeffs\.x \* beerLambert \* phaseFunction\(cosTheta, coeffs\.z\)/.test(body) || !/vec3\(0\.5, 0\.5, 0\.5\)/.test(body)) {
    throw new Error('cloudGenus: multiscatter anchor changed');
  }
  mat.fragmentShader = src.slice(0, i) + MULTI_SCATTER_FAST + src.slice(i + body.length);
  mat.needsUpdate = true;
}
/** §126.6 햇빛 확산 투과(thru) 블록 — patchGenusShader 가 넣고 §138 injectGenusDiffuse 가 같은 글자를 찾아 바꿉니다(한 상수). */
const THRU_BLOCK = [
  '',
  '      {',
  '        // §168 구름 역광 및 태양 반대편 자기 그늘 감쇠 (Two-stream Similarity + Anti-Solar Self-Shadow):',
  '        // 태양 반대편(opticalDepth 가 큰 구름 뒷면·아랫면)과 역광 코어에서 다중 산란 과포화를 억제해 입체 음영을 만듭니다.',
  '        {',
  '          float gFwdW = smoothstep(-0.35, 0.85, cosTheta);',
  '          float gShadowK = mix(0.28, 0.16, gFwdW);',
  '          float backlitDarken = 1.0 / (1.0 + gShadowK * opticalDepth + 0.045 * (1.0 - 0.55 * gFwdW) * opticalDepth * opticalDepth);',
  '          float gSunAtten = mix(1.0, backlitDarken, dot(genusOn, media.weight));',
  '          radiance -= gSunPart * (1.0 - gSunAtten);',
  '          gSunPart *= gSunAtten;',
  '        }',
  '        vec4 gLayerH = max(maxLayerHeights - minLayerHeights, vec4(1.0));',
  '        vec4 gTau = media.extinction * max(vec4(1.0) - weather.heightFraction, vec4(0.0)) * gLayerH;',
  '        // §168 다중 산란 투과: 두꺼운 구름 중심부는 자연스러운 그늘을 형성하고, 얇은 가장자리에서만 투과광 발현',
  '        vec4 gMultiScat = exp(-0.045 * gTau) * max(genusBeamTransmittance, vec4(0.0));',
  '        vec4 gThru = genusThru * genusOn * (vec4(1.0) - exp(-0.15 * gTau)) * (2.0 / (2.0 + 0.1 * gTau)) * gMultiScat;',
  '        radiance += sunIrradiance * RECIPROCAL_PI4 * dot(gThru, media.weight);',
  '      }',
].join('\n');
const VEC_UNIFORMS = ['genusOn', 'genusMode', 'genusBase', 'genusTop', 'genusEdge', 'genusAO', 'genusThru', 'genusBeamTransmittance', 'genusBeamTop'] as const;

/**
 * §25 물리 빛(계획 문서 §25) — 고도 문턱 · 하드코딩 없는 구름 빛.
 *  - genusSunTopN: 해 쪽 직선 추적을 구름층 꼭대기까지 N 걸음(0 = takram 짧은 행진 + 그림자 지도). 해가 낮으면 저절로 길게 걷습니다.
 *  - genusDeckOn · genusDeckW: 운량이 높은(옆으로 넓은) 층은 1차원 판 확산(두-흐름), 좁은 조각구름은 직선 추적 음영 — 운량 0.6→0.95 에서 섞음.
 *  - genusSkyPhys: 조각구름 그늘의 하늘빛 = 위쪽 기둥 두께의 두-흐름 확산 투과(경험식 "높이 × 가림 바닥 0.35" 대신).
 */
export const GENUS_LIGHT_DECL = 'uniform float genusSunMaxM;\nuniform float genusSunTopN;\nuniform float genusSkyPhys;\nuniform float genusDeckOn;\nuniform vec4 genusDeckW;\nuniform float genusDebugView;\nuniform float genusDiff3D;\nfloat gLastUpperSunOd = 0.0;\nfloat gLastUpperZenTau = 0.0;\nvoid genusEvalUpperLayers(const vec3 ro, const vec3 rd, const float mipLevel, out float outSunOd, out float outZenTau);\n#define GENUS_DIFFW max(genusThru, genusDeckW * genusDeckOn)';
/** 해 쪽 추적을 멈추는 두께(직사광 e^−24). */
export const SUN_MARCH_EARLY_TAU = 24;
/**
 * 경량 해 쪽 추적(injectTakramSunLite)의 일찍 멈추기 두께. 직사광만 보면 24 면 충분하지만, 3차원 확산광(setGenusDiff3D)은
 * T(τ) = 1/(1 + 0.11τ) 라 τ 24 → 80 사이(0.27 → 0.10)가 구름 속 계조 — 24 에서 자르면 깊은 곳이 모두 같은 회색(2026-12-02).
 * 걸음 수는 그대로(최대 4)라 비용은 남은 걸음 몇 번의 2D 날씨 읽기.
 */
export const TAKRAM_LITE_EARLY_TAU = 80;
/** 판 확산 비중: 전천 덮임이 닫히기 전(운량 0.82 이하)은 0, 0.95 이상 1(smoothstep) — 조각·구멍 뚫린 구름대의 3D 자기 그늘 보존. */
export function deckWeight(cover: number): number {
  const t = Math.max(0, Math.min(1, (cover - 0.82) / 0.13));
  return t * t * (3 - 2 * t);
}
/** 두-흐름 확산 투과 T(τ) = 1/(1 + 0.75(1−g)τ), g = 0.85 — 셰이더 genusDiffuseField 와 같은 식(판정용). */
export function diffuseTransmission(tau: number, g = 0.85): number {
  return 1 / (1 + 0.75 * (1 - g) * Math.max(0, tau));
}
/** §25.8 해 쪽 첫 걸음 상한(m) — 구름 표면에서 빛이 줄어드는 거리(τ 1 ≈ 수십~백 m)보다 짧게. */
export const SUN_MARCH_FIRST_MAX_M = 40;
/** 해 쪽 걸음 배율 — 기본 1.6, 꼭대기까지가 멀면(해가 낮으면) 첫 걸음이 상한을 넘지 않도록 키움. 셰이더와 같은 식(판정용). */
export function sunMarchGrowth(dTop: number, n: number): number {
  return Math.max(1.6, Math.pow(dTop / SUN_MARCH_FIRST_MAX_M, 1 / Math.max(n - 1, 1)));
}
/** 해 쪽 첫 걸음 — N 걸음 합이 꼭대기까지 거리 dTop 이 되게. 셰이더와 같은 식(판정용). */
export function sunMarchFirstStep(dTop: number, n: number, s = sunMarchGrowth(dTop, n)): number {
  return dTop * (s - 1) / (Math.pow(s, n) - 1);
}
function initGenusLightUniforms(mat: PatchableMaterial): void {
  mat.uniforms.genusSunTopN = { value: 0 };
  mat.uniforms.genusSunMaxM = { value: 40000 };
  mat.uniforms.genusSkyPhys = { value: 0 };
  mat.uniforms.genusDeckOn = { value: 0 };
  mat.uniforms.genusDeckW = { value: new Vector4() };
  mat.uniforms.genusDebugView = { value: 0 };
  mat.uniforms.genusDiff3D = { value: 0 };
}
export function setGenusLight(mat: PatchableMaterial, light: { sunTopN: number; skyPhys: boolean; deck: boolean } | null): void {
  if (!mat.uniforms.genusSunTopN) return;
  mat.uniforms.genusSunTopN.value = light ? light.sunTopN : 0;
  mat.uniforms.genusSkyPhys.value = light?.skyPhys ? 1 : 0;
  mat.uniforms.genusDeckOn.value = light?.deck ? 1 : 0;
}
/**
 * 구름 빛 진단 보기(2026-11-30, 기본 0 끔) — 폰 · 맥북을 같은 장면에서 단계별로 비교하려고 구름 빛(L4) 중간값만 화면에 냄.
 *  1 직사광 + 확산장(하늘빛 더하기 전) · 2 하늘빛 항만 · 3 지면 반사만 ·
 *  4 거짓색 R = 해 쪽 빔 투과, G = 위쪽 τ/30, B = 하늘빛 바닥 비(gSkyBr / 4·gSkyOld) ·
 *  5 이상값 표시: **최종** radiance 가 NaN · Inf · 음수 · 1e4 초과면 자홍, 아니면 0. · 6 구름 패스 출력 전체를 자홍(패스 결과가 화면까지 오는지) ·
 *  7 확산장 gJ 항만 · 8 나머지(최종 − 직사·하늘빛·지면·확산장 = 역광 감쇠 · 덱 아래 · 붉은빛 보정 · 도시 불빛).
 * 1~3 은 실제 단위라 같은 노출 · 톤매핑을 거침. 4 · 5 는 해 조도 × 1/4π 크기로 칠함.
 */
export const CLOUD_DEBUG_VIEW_COUNT = 11;
/**
 * 3차원 확산광 세기(2026-12-02, 0 = 끔). 조각구름(판 확산 비중 밖)에서 해 받는 면으로 들어간 빛이 구름 속으로 퍼지며 줄어드는 몫을
 * **해 쪽 경로 광학두께 τ_sun**(셰이더가 이미 걸은 3D 값)의 두-흐름 확산 투과로: J = E_sun · μ_eff · T(τ_sun) · (1 − e^(−τ_sun)) / π,
 * T(τ) = 1/(1 + 0.75(1−g)τ), g = 0.85, μ_eff = 0.5(울퉁불퉁한 해 받는 면의 평균 코사인). 이 값에 곱하는 배율.
 * 왜: 다중 산란 근사(gSimT)와 역광 감쇠가 겹쳐 τ_sun ≈ 5 를 넘으면 햇빛 몫이 0 → 구름 속은 기둥(수직) 확산장 · 하늘빛만 남아
 * 해 받는 가장자리만 밝고 안쪽은 고른 회색(사용자: "해에서 먼 덩어리를 어둡게 칠한 느낌", 2026-12-02).
 * 실제 적운: 그늘 면 휘도 ≈ 해 받는 면의 ~0.2(τ 40 지름 1 km: T ≈ 0.18) 이고 그 사이가 τ_sun 따라 서서히 바뀜.
 */
export function setGenusDiff3D(mat: PatchableMaterial, k: number): void {
  if (mat.uniforms.genusDiff3D) mat.uniforms.genusDiff3D.value = k;
}
export function setGenusDebugView(mat: PatchableMaterial, view: number): void {
  if (mat.uniforms.genusDebugView) mat.uniforms.genusDebugView.value = view;
}

/** 3차원 확산광 항(setGenusDiff3D) — 구름 패스의 "Finally multiply by scattering" 앞(하늘빛 · 확산장 다음)에 넣음. 균일변수 0 이면 건너뜀. */
const DIFF3D_GLSL = [
  '      if (genusDiff3D > 0.0) {',
  '        // 3차원 확산광: 자기 구름 내부의 해 쪽 경로 τ(gSelfSunOd)에만 비례해 발현하고, 상층 구름 차폐(gLastUpperSunOd·gLastUpperZenTau)·거시 빔 투과율(genusBeamTransmittance)·낮은 태양 입사각으로 감쇠합니다.',
  '        float gSelfSunOd = max(0.0, opticalDepth - gLastUpperSunOd);',
  `        float gT3 = 1.0 / (1.0 + ${(0.75 * (1 - 0.85)).toFixed(4)} * gSelfSunOd);`,
  '        float gW3 = dot(genusOn * (vec4(1.0) - GENUS_DIFFW), media.weight);',
  '        float gBeam3D = min(dot(max(genusBeamTransmittance, vec4(0.0)), media.weight), exp(-0.75 * gLastUpperSunOd)) * exp(-0.35 * gLastUpperZenTau);',
  '        float gMu3D = clamp(0.12 + 0.88 * smoothstep(-0.02, 0.18, dot(normalize(position), sunDirection)), 0.0, 1.0);',
  '        radiance += sunIrradiance * (genusDiff3D * 0.159155) * gBeam3D * gMu3D * gT3 * (1.0 - exp(-gSelfSunOd)) * gW3;',
  '      }',
  '',
].join('\n');
/**
 * 셰이더 패치 — 구름 패스와 그림자 패스 둘 다(같은 clouds.glsl). genusOn = 0 인 층은 takram 그대로입니다.
 * 기준 문자열이 없으면(takram 판이 바뀜) throw — 조용히 틀리지 않게.
 */
export function patchGenusShader(mat: PatchableMaterial): void {
  let src = mat.fragmentShader;
  const decl = 'uniform vec4 coverageFilterWidths;';
  const a = '  vec4 heightScale = shapeAlteringFunction(weather.heightFraction, shapeAlteringBiases);';
  const b = '    factor + coverageFilterWidths\n  );';
  const st = 'struct WeatherSample {\n  vec4 heightFraction; // Normalized height of each layer\n  vec4 density;\n};';
  const g = 'vec2 getGlobeUv(const vec3 position) {\n  return getCubeSphereUv(position);\n}';
  for (const anchor of [decl, a, b, st, g]) {
    if (!src.includes(anchor)) throw new Error('cloudGenus: shader anchor missing — ' + anchor.slice(0, 40));
  }
  src = src.replace(decl, decl + '\n' + GENUS_LIGHT_DECL + '\n' + VEC_UNIFORMS.map(u => 'uniform vec4 ' + u + ';').join('\n'));
  src = src.replace(a, a + [
    '',
    '  // 종류별 단면: d(날씨) 가 문턱 1 - hs 를 넘는 곳이 구름.',
    '  vec4 gHf = weather.heightFraction;',
    '  // §135 0단계: 세로 단면을 병합 전(§130) 것으로 되돌림 — 밑면은 평평하게(smoothstep 한 번) 시작해 위로 갈수록 좁아집니다.',
    '  // §134 의 가운데 팽창(sin)·밑면 굴곡은 마디마다 둥근 알을 만들어 소시지 모양을 낳았습니다.',
    '  vec4 gRamp = smoothstep(vec4(0.0), max(genusBase, vec4(1e-4)), gHf);',
    '  vec4 gDome = gRamp * pow(max(vec4(1.0) - gHf, vec4(1e-6)), genusTop);',
    '  vec4 gLens = vec4(1.0) - pow(max(abs(gHf * 2.0 - 1.0), vec4(1e-6)), max(genusTop, vec4(1e-3)));',
    '  vec4 gHs = mix(gDome, gLens, step(vec4(0.5), genusMode));',
    '  vec4 gDensity = clamp((localWeather - (vec4(1.0) - gHs)) * genusEdge, 0.0, 1.0);',
    '  gDensity *= step(vec4(1.0 / 512.0), localWeather);',
  ].join('\n'));
  src = src.replace(b, b + '\n  weather.density = mix(weather.density, gDensity, genusOn);\n  weather.depth = max(localWeather - (vec4(1.0) - gHs), vec4(0.0));');
  src = src.replace(st, 'struct WeatherSample {\n  vec4 heightFraction;\n  vec4 density;\n  vec4 depth;\n};');
  const sg = 'float skyGradient = dot(weather.heightFraction * 0.5 + 0.5, media.weight);';
  if (src.includes(sg)) {
    src = src.replace(sg, sg + '\n      skyGradient *= dot(mix(vec4(1.0), max(vec4(0.35), exp(-genusAO * weather.depth)), genusOn), media.weight);');
  }
  // 햇빛 확산 투과(GenusParams.thru): 위쪽 광학두께 ≈ 이 표본의 소광 × 꼭대기까지 거리.
  const amb = 'radiance += skyIrradiance * RECIPROCAL_PI4 * skyGradient * skyLightScale;';
  if (src.includes(amb)) {
    const sunLine = '      vec3 radiance = sunIrradiance * approximateMultipleScattering(opticalDepth, cosTheta);';
    if (!src.includes(sunLine)) throw new Error('cloudGenus: sun term anchor missing');
    src = src.replace(sunLine, [
      sunLine,
      '      float gUpperBeamT = min(dot(max(genusBeamTransmittance, vec4(0.0)), media.weight), exp(-0.72 * gLastUpperSunOd));',
      '      radiance *= mix(1.0, gUpperBeamT, dot(genusOn, media.weight));',
      '      vec3 gSunPart = radiance;',
    ].join('\n'));
    src = src.replace(amb, amb + THRU_BLOCK + [
      '',
      '      {',
      '        // 레일리 산란으로 붉어진 직사광일수록(적/청 휘도비 차이) ACES 탈색 보정 — **직사광 몫에만**(2026-11-25: 하늘빛까지 곱하면 그늘이 해 색으로 물듦).',
      '        // (예전의 "붉은 가장자리 빛" 0.14·rim 항은 뺌 — 해 쪽 두께로 거의 줄지 않아 그늘까지 고른 주황으로 칠함. 계획 문서 §25)',
      '        float gSunL = dot(sunIrradiance, vec3(0.2126, 0.7152, 0.0722));',
      '        vec3 gSunChroma = sunIrradiance / max(gSunL, 1e-6);',
      '        float gRedness = clamp((gSunChroma.r - gSunChroma.b - 0.25) * 0.75, 0.0, 1.0) * dot(genusOn, media.weight);',
      '        vec3 gWarmChroma = mix(vec3(1.0), clamp(vec3(gSunChroma.r * 0.85, gSunChroma.g * 0.90, max(gSunChroma.b, 0.80)), 0.70, 1.38), gRedness * (0.45 + 0.35 * max(0.0, cosTheta)));',
      '        radiance += gSunPart * (gWarmChroma - vec3(1.0));',
      '      }',
    ].join('\n'));
    const powOrig = 'radiance *= 1.0 - powderScale * exp(-media.extinction * powderExponent);';
    if (src.includes(powOrig)) {
      src = src.replace(powOrig, 'radiance *= 1.0 - powderScale * (1.0 - smoothstep(0.82, 0.97, cosTheta) * exp(-0.6 * opticalDepth)) * exp(-media.extinction * powderExponent);');
    }
  }
  {
    const fin = '      // Finally multiply by scattering.\n';
    if (src.includes(fin) && src.includes(amb)) src = src.replace(fin, DIFF3D_GLSL + fin);
  }
  // §25 해 쪽 직선 추적을 구름층 꼭대기까지(기하로 정한 거리, N 걸음, 기하급수 1.6배) — 고도 문턱 없는 자기 그늘. genusSunTopN 0 이면 takram 그대로.
  if (src.includes('vec4 marchClouds(')) src = src.replace('vec4 marchClouds(', [
    'void genusEvalUpperLayers(const vec3 ro, const vec3 rd, const float mipLevel, out float outSunOd, out float outZenTau) {',
    '  outSunOd = 0.0;',
    '  outZenTau = 0.0;',
    '  float h0 = length(ro) - bottomRadius;',
    '  vec4 gActL = genusOn * step(vec4(0.05), densityScales * max(maxLayerHeights - minLayerHeights, vec4(0.0)));',
    '  vec4 gInL = gActL * step(minLayerHeights - vec4(120.0), vec4(h0)) * step(vec4(h0), maxLayerHeights + vec4(60.0));',
    '  float gLocalTop = max(max(maxLayerHeights.x * gInL.x, maxLayerHeights.y * gInL.y), max(maxLayerHeights.z * gInL.z, maxLayerHeights.w * gInL.w));',
    '  float gRefTop = gLocalTop > h0 + 15.0 ? gLocalTop : h0 + 120.0;',
    '  vec4 gUpMask = gActL * step(vec4(gRefTop + 80.0), minLayerHeights);',
    '  if (dot(gUpMask, vec4(1.0)) < 0.5) return;',
    '  vec3 upDir = normalize(ro);',
    '  float muUp = max(dot(upDir, rd), 0.06);',
    '  vec4 profV = getLayerDensity(vec4(0.5));',
    '  float extUnit = absorptionCoefficient + scatteringCoefficient;',
    '  for (int k = 0; k < 4; ++k) {',
    '    float mK = k == 0 ? gUpMask.x : k == 1 ? gUpMask.y : k == 2 ? gUpMask.z : gUpMask.w;',
    '    if (mK > 0.5) {',
    '      float minH = k == 0 ? minLayerHeights.x : k == 1 ? minLayerHeights.y : k == 2 ? minLayerHeights.z : minLayerHeights.w;',
    '      float maxH = k == 0 ? maxLayerHeights.x : k == 1 ? maxLayerHeights.y : k == 2 ? maxLayerHeights.z : maxLayerHeights.w;',
    '      float hMid = 0.5 * (minH + maxH);',
    '      float thickK = max(maxH - minH, 1.0);',
    '      float dsK = k == 0 ? densityScales.x : k == 1 ? densityScales.y : k == 2 ? densityScales.z : densityScales.w;',
    '      float prK = k == 0 ? profV.x : k == 1 ? profV.y : k == 2 ? profV.z : profV.w;',
    '      vec3 pZen = ro + upDir * max(hMid - h0, 80.0);',
    '      WeatherSample wZen = sampleWeather(getGlobeUv(pZen), hMid, mipLevel + 0.75);',
    '      float dZen = k == 0 ? wZen.density.x : k == 1 ? wZen.density.y : k == 2 ? wZen.density.z : wZen.density.w;',
    '      float tauZenK = dZen * dsK * prK * extUnit * thickK * 0.85;',
    '      float dUp = clamp((hMid - h0) / muUp, 80.0, 48000.0);',
    '      vec3 pUp = ro + rd * dUp;',
    '      WeatherSample wUp = sampleWeather(getGlobeUv(pUp), hMid, mipLevel + 0.85);',
    '      float dSlant = k == 0 ? wUp.density.x : k == 1 ? wUp.density.y : k == 2 ? wUp.density.z : wUp.density.w;',
    '      float slantLen = min(thickK / max(muUp, 0.16), thickK * 4.5);',
    '      float tauSlantK = max(dSlant, dZen * 0.65) * dsK * prK * extUnit * slantLen * 0.82;',
    '      outZenTau += tauZenK;',
    '      outSunOd += tauSlantK;',
    '    }',
    '  }',
    '}',
    'float genusMarchSun(const vec3 ro, const vec3 rd, const int n, const float mipLevel, const float jitter, out float dist) {',
    '  float h0 = length(ro) - bottomRadius;',
    '  float mu = max(dot(normalize(ro), rd), 0.03);',
    '  float dTop = clamp((maxHeight - h0) / mu, 50.0, genusSunMaxM);',
    '  vec4 gActL = genusOn * step(vec4(0.05), densityScales * max(maxLayerHeights - minLayerHeights, vec4(0.0)));',
    '  vec4 gInL = gActL * step(minLayerHeights - vec4(120.0), vec4(h0)) * step(vec4(h0), maxLayerHeights + vec4(60.0));',
    '  float gLocalTop = max(max(maxLayerHeights.x * gInL.x, maxLayerHeights.y * gInL.y), max(maxLayerHeights.z * gInL.z, maxLayerHeights.w * gInL.w));',
    '  float gActTop = max(max(maxLayerHeights.x * gActL.x, maxLayerHeights.y * gActL.y), max(maxLayerHeights.z * gActL.z, maxLayerHeights.w * gActL.w));',
    '  float gTargetTop = gLocalTop > h0 + 15.0 ? gLocalTop : gActTop;',
    '  float dTopRaw = gTargetTop > h0 + 15.0 ? (gTargetTop - h0) / max(mu, 0.045) : dTop;',
    '  if (gTargetTop > h0 + 15.0) dTop = clamp((gTargetTop - h0) / max(mu, 0.16), 50.0, min(genusSunMaxM, 4200.0));',
    // §25.8 첫 걸음을 SUN_MARCH_FIRST_MAX_M 이하로 — 해가 낮아 꼭대기까지가 수십 km 여도 표면에서 빛이 줄어드는 첫 100~200 m 를 놓치지 않게.
    //   걸음 배율 s = max(1.6, (dTop / 첫걸음 상한)^(1/(N−1))), 첫 걸음은 합이 dTop 이 되게 다시 셈.
    `  float s = max(1.6, pow(dTop / ${SUN_MARCH_FIRST_MAX_M.toFixed(1)}, 1.0 / float(max(n - 1, 1))));`,
    '  float step0 = dTop * (s - 1.0) / (pow(s, float(n)) - 1.0);',
    '  float stepSize = step0;',
    '  float d = step0 * jitter;',
    '  float od = 0.0;',
    '  for (int i = 0; i < 64; ++i) {',
    '    if (i >= n) break;',
    '    dist = d;',
    '    vec3 p = d * rd + ro;',
    '    vec2 uv = getGlobeUv(p);',
    '    float h = length(p) - bottomRadius;',
    '    WeatherSample w = sampleWeather(uv, h, mipLevel);',
    '    MediaSample m = sampleMedia(w, p, uv, mipLevel, jitter);',
    '    od += m.extinction * stepSize;',
    '    d += stepSize;',
    '    stepSize *= s;',
    '  }',
    '  // 1) 같은 층 내 이웃 구름 그림자(해가 낮아 4.2 km 밖 이웃 구름 기둥이 옆 구름을 가릴 때): 4.2 km ~ min(dTopRaw, 18 km) 구간 2지점 경량 탐사',
    '  if (dTopRaw > 4350.0 && od < 18.0) {',
    '    float dFarMax = min(dTopRaw, min(genusSunMaxM, 18000.0));',
    '    if (dFarMax > 4400.0) {',
    '      float spanFar = (dFarMax - 4200.0) * 0.42;',
    '      for (int j = 0; j < 2; ++j) {',
    '        float dN = mix(4200.0, dFarMax, j == 0 ? 0.42 : 0.80);',
    '        vec3 pN = ro + rd * dN;',
    '        float hN = length(pN) - bottomRadius;',
    '        if (hN <= gTargetTop + 80.0) {',
    '          WeatherSample wN = sampleWeather(getGlobeUv(pN), hN, mipLevel + 0.75);',
    '          vec4 dlN = saturate(wN.density * densityScales * getLayerDensity(wN.heightFraction));',
    '          od += (dlN.x + dlN.y + dlN.z + dlN.w) * (absorptionCoefficient + scatteringCoefficient) * spanFar;',
    '        }',
    '      }',
    '    }',
    '  }',
    '  // 2) 구름 층간 그림자(Inter-Layer Cloud Shadow): 상층·중층 구름이 그 아래 하층·중층 구름 위에 드리우는 태양 방향 및 천정 방향 차폐',
    '  genusEvalUpperLayers(ro, rd, mipLevel, gLastUpperSunOd, gLastUpperZenTau);',
    '  od += gLastUpperSunOd;',
    '  return od;',
    '}',
    'vec4 marchClouds(',
  ].join('\n'));
  const BSM_A = '      if (height < shadowTopHeight) {\n        // Obtain the optical depth from BSM at the ray position.';
  if (src.includes(BSM_A)) src = src.replace(BSM_A, '      if (genusSunTopN > 0.5) opticalDepth = genusMarchSun(position, sunDirection, int(genusSunTopN), mipLevel, jitter, sunRayDistance);\n      if (height < shadowTopHeight && genusSunTopN < 0.5) {\n        // Obtain the optical depth from BSM at the ray position.');
  src = src.replace(g, [
    'uniform vec3 genusOrigin;', 'uniform vec3 genusEast;', 'uniform vec3 genusNorth;', 'uniform float genusTileM;',
    'uniform float genusPlanar;',
    'vec2 getGlobeUv(const vec3 position) {',
    '  vec3 d = position - genusOrigin;',
    '  return genusPlanar > 0.5 ? vec2(dot(d, genusEast), dot(d, genusNorth)) / genusTileM : getCubeSphereUv(position);',
    '}',
  ].join('\n'));
  // 진단 보기 6(2026-11-30): 구름 패스 출력을 무조건 자홍으로 — 이 패스의 결과가 화면까지 오는지(폰 Chrome 에서 진단 1~5 가 안 보였음).
  const OUT_LINE = '  outputColor = ((any(isnan(color)) || any(isinf(color))) ? vec4(0.0) : color);';
  const MARCH_A = '  vec4 color = vec4(0.0);\n', MARCH_B = '    // Front depth will be -1.0 when no samples are accumulated.';
  if (src.includes(OUT_LINE) && src.includes(MARCH_A) && src.includes(MARCH_B)) {
    src = src.replace(OUT_LINE, OUT_LINE + '\n  if (genusDebugView > 5.5 && genusDebugView < 6.5) outputColor = vec4(1.0, 0.0, 1.0, 1.0);\n  if (genusDebugView > 8.5 && genusDebugView < 9.5) outputColor = gDbgMarch;'
      + '\n  if (genusDebugView > 9.5) outputColor = vec4(gDbgFirst.x / 200.0, gDbgHits / 640.0, gDbgFirst.z * 0.05, 1.0);');
    // 진단 10: 첫 구름 표본의 해 쪽 두께 · 구름 표본 수 · 첫 표본 빛(해 조도 비) — 행진 안 값을 전역에 담아 main 끝에서 직접 냄(폰에서 radiance 를 바꿔도 안 보였음).
    { const at = src.includes('float genusMarchSun(') ? 'float genusMarchSun(' : 'vec4 marchClouds('; src = src.replace(at, 'vec4 gDbgFirst = vec4(0.0);\nfloat gDbgHits = 0.0;\n' + at); }
    // 진단 9: 행진(marchClouds) 결과를 대기 원근 · 연무 섞기 전에 그대로 — 폰에서 빛 계산 끝을 바꿔도 화면이 안 바뀐 것(2026-11-30)을 가름.
    src = src.replace('  vec4 color = vec4(0.0);\n', '  vec4 color = vec4(0.0);\n  vec4 gDbgMarch = vec4(0.0);\n');
    src = src.replace('    // Front depth will be -1.0 when no samples are accumulated.', '    gDbgMarch = color;\n    // Front depth will be -1.0 when no samples are accumulated.');
  }
  mat.fragmentShader = src;
  for (const u of VEC_UNIFORMS) mat.uniforms[u] = { value: new Vector4() };
  mat.uniforms.genusOrigin = { value: new Vector3() };
  mat.uniforms.genusEast = { value: new Vector3(1, 0, 0) };
  mat.uniforms.genusNorth = { value: new Vector3(0, 1, 0) };
  mat.uniforms.genusTileM = { value: 24000 };
  mat.uniforms.genusPlanar = { value: 0 };
  initGenusLightUniforms(mat);
  mat.needsUpdate = true;
}

/** 접평면 날씨 좌표 켜기(관측점 ECEF, 동·북 단위벡터, 텍스처 한 장의 길이 m). null 이면 takram 원래 좌표. */
export function setGenusFrame(mat: PatchableMaterial, frame: { origin: Vector3; east: Vector3; north: Vector3; tileM: number } | null): void {
  mat.uniforms.genusPlanar.value = frame ? 1 : 0;
  if (!frame) return;
  (mat.uniforms.genusOrigin.value as Vector3).copy(frame.origin);
  (mat.uniforms.genusEast.value as Vector3).copy(frame.east).normalize();
  (mat.uniforms.genusNorth.value as Vector3).copy(frame.north).normalize();
  mat.uniforms.genusTileM.value = frame.tileM;
}

/** 층별 종류 손잡이를 셰이더에 넣습니다. 종류가 없는 층은 genusOn = 0(takram 그대로). */
/** 판 확산 가중치 바닥 — 조각구름에도 두꺼운 구름 속 다중 산란(확산광)을 남김(시험값 0.4). */
const DECK_W_FLOOR = 0.4;
/** 마지막으로 셰이더에 넣은 층별 판 확산 가중치(개발 패널 요약용). */
export let lastGenusDeckW: number[] = [];

export function setGenusUniforms(mat: PatchableMaterial, layers: (GenusLayer | null)[]): void {
  const lane = (fn: (L: GenusLayer) => number) => [0, 1, 2, 3].map(i => (layers[i] ? fn(layers[i] as GenusLayer) : 0));
  const set = (u: (typeof VEC_UNIFORMS)[number], v: number[]) => (mat.uniforms[u].value as Vector4).set(v[0], v[1], v[2], v[3]);
  set('genusOn', lane(() => 1));
  set('genusMode', lane(L => param(L, 'mode')));
  set('genusBase', lane(L => param(L, 'base')));
  set('genusTop', lane(L => param(L, 'top')));
  set('genusEdge', lane(L => param(L, 'edge')));
  set('genusAO', lane(L => param(L, 'ao')));
  set('genusThru', lane(L => param(L, 'thru') ?? 1));
  set('genusBeamTransmittance', lane(L => (L?.opts as any)?.beamTransmittance ?? 1));
  // 덱 꼭대기에 닿는 해 빔(위 층만 가림). 덱 확산장의 광원 — 덱 아래 직달(beamTransmittance, 일사 T 이하로 자름)을 쓰면 덱 투과를 두 번 셈(2026-12-03).
  set('genusBeamTop', lane(L => (L?.opts as any)?.beamTop ?? (L?.opts as any)?.beamTransmittance ?? 1));
  // 넓게 이어진 구름층(운량 높음)은 1차원 판 확산(두-흐름)이 맞고, 좁은 조각구름은 빛이 옆으로 새어 직선 추적 음영이 맞음 — 운량으로 섞음.
  {
    const dw = [0, 1, 2, 3].map(i => (layers[i] ? Math.max(deckWeight(layers[i]!.visCover ?? layers[i]!.cover), DECK_W_FLOOR) : 0)) as [number, number, number, number];
    lastGenusDeckW = dw;
    if (mat.uniforms.genusDeckW) (mat.uniforms.genusDeckW.value as Vector4).set(...dw);
  }
}

/**
 * §136 P2 셰이더 — 22°·46° 무리(구름 패스 첫 산란 차수)와 얇은 층 가루 효과 끔. **켤 때만** 구름 패스 셰이더에 삽입하고, 끄면 삽입 전 원문으로
 * 되돌립니다 — 끈 상태의 셰이더 글자가 §136 이전과 같아야 "끄면 그대로"가 컴파일 결과의 부동소수점 반올림까지 지켜집니다
 * (삽입 코드가 죽은 가지로 남아 있어도 cu_200·tw1734 의 화소가 몇백 개 달라졌음 — RULER-physics G3). 삽입 전 원문은 재질별로 처음 부를 때 기억합니다.
 */
const ICE_RAD = 'vec3 radiance = sunIrradiance * approximateMultipleScattering(opticalDepth, cosTheta);';
const ICE_POW = 'radiance *= 1.0 - powderScale * (1.0 - smoothstep(0.82, 0.97, cosTheta) * exp(-0.6 * opticalDepth)) * exp(-media.extinction * powderExponent);';
const ICE_MARCH = 'vec4 marchClouds(';
const ICE_DECL = 'uniform vec4 coverageFilterWidths;';
/** 삽입 전 원문 → 무리·가루 코드를 넣은 원문. 구름 패스가 아니면(앵커 없음) 그대로. */
export function injectGenusIce(base: string): string {
  if (!base.includes(ICE_RAD) || !base.includes(ICE_MARCH) || !base.includes(ICE_DECL)) return base;
  let src = base.replace(ICE_DECL, ICE_DECL + '\nuniform vec4 genusHalo;\nuniform vec4 genusPowderW;\nuniform float genusPhysOn;');
  src = src.replace(ICE_MARCH, [
    '// §136 22°·46° 무리(무작위 방향 육각 기둥): 최소 편향각에서 날카롭게 오르고 바깥으로 지수 감쇠. 파장마다 중심이 달라 안쪽이 붉음.',
    'vec3 genusHaloRing(const float th, const vec3 c, const float rise, const float w) {',
    '  return smoothstep(c - rise, c, vec3(th)) * exp(-max(vec3(th) - c, vec3(0.0)) / w);',
    '}',
    'vec3 genusHaloPhase(const float cosTheta) {',
    '  float th = degrees(acos(clamp(cosTheta, -1.0, 1.0)));',
    '  return 0.25 * (genusHaloRing(th, vec3(21.6, 21.9, 22.3), 0.4, 1.2) + 0.15 * genusHaloRing(th, vec3(45.6, 46.0, 46.6), 0.6, 2.0));',
    '}',
    ICE_MARCH,
  ].join('\n'));
  src = src.replace(ICE_RAD, [
    ICE_RAD,
    '      if (genusPhysOn > 0.5) {',
    '        // 첫 산란 차수(해에서 곧장 온 빛, e^(−τ))에만 얼음 무리 위상을 더합니다 — 여러 번 산란한 빛은 무리를 지웁니다.',
    '        float gHaloW = dot(genusHalo, media.weight);',
    '        if (gHaloW > 0.0) radiance += sunIrradiance * (gHaloW * exp(-opticalDepth)) * genusHaloPhase(cosTheta);',
    '      }',
  ].join('\n'));
  if (src.includes(ICE_POW)) {
    src = src.replace(ICE_POW, 'radiance *= 1.0 - powderScale * (1.0 - smoothstep(0.82, 0.97, cosTheta) * exp(-0.6 * opticalDepth)) * (genusPhysOn > 0.5 ? dot(genusPowderW, media.weight) : 1.0) * exp(-media.extinction * powderExponent);');
  }
  return src;
}
/** 조명 바닥값(§134 의 다중 산란 최저광) 두 곳의 글자 — 구름 패스에만 있음(그림자 패스엔 skyGradient 줄이 없음). 진단(§137 D1)에서만 치환합니다. */
const FLOOR_SKY = 'max(vec4(0.35), exp(-genusAO * weather.depth))';
const FLOOR_MS = 'max(vec4(0.28), exp(-0.035 * gTau))';
/** 바닥값 [하늘빛 가림, 다중 산란]을 치환한 원문. floors 가 null 이거나 앵커가 없으면(그림자 패스) 그대로. */
export function applyGenusFloors(base: string, floors: [number, number] | null): string {
  if (!floors || !base.includes(FLOOR_SKY) || !base.includes(FLOOR_MS)) return base;
  const lit = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));
  return base
    .replace(FLOOR_SKY, `max(vec4(${lit(floors[0])}), exp(-genusAO * weather.depth))`)
    .replace(FLOOR_MS, `max(vec4(${lit(floors[1])}), exp(-0.035 * gTau))`);
}

/**
 * 셰이더 변형 상태 — 재질마다 삽입 전 원문(base)과 지금 켠 변형(얼음 무리·가루, 바닥값 치환)을 기억합니다. 변형을 모두 끄면 글자가 base 와 같고
 * 변형이 쓰던 균일변수도 지웁니다(끈 장면의 상태 해시가 처음 만든 장면과 같도록 — 같은 페이지에서 얼음 장면 뒤 물 장면이 균일변수를 물려받던 결함).
 */
interface ShaderVariant extends GrainKnobs {
  base: string; ice: boolean; floors: [number, number] | null; diffuse: 0 | 1 | 2 | 3 | 4 | 9; skeleton: boolean; lighting: LightingFixFlags;
  /** Adreno takramSun 경량화: marchOpticalDepth 에서 sampleMedia 대신 날씨 밀도만 읽고 gLite · 조기 종료 적용. */
  takramSunLite: boolean;
  /** §179 T_sun 글자 설정(null = 넣지 않음 — tsun 0 이거나 해 > shadowMinSunDeg)과 균일변수 값(cloudTsun.ts). */
  tsun: TsunShaderConfig | null; tsunValues: TsunUniformValues | null;   // §179 검토 반영(회귀 6): 값은 처음 켤 때 만듦(끈 재질에 JS 객체도 없음)
  deferCount: number; dirty: boolean;
}
const VARIANT = new WeakMap<object, ShaderVariant>();
function variantOf(mat: PatchableMaterial): ShaderVariant {
  let v = VARIANT.get(mat);
  if (!v) { v = { base: mat.fragmentShader, ice: false, floors: null, diffuse: 0, skeleton: false, ...GRAIN_KNOBS_OFF, lighting: LIGHTING_FIX_OFF, takramSunLite: false, tsun: null, tsunValues: null, deferCount: 0, dirty: false }; VARIANT.set(mat, v); }
  return v;
}
export function withDeferredVariantRefresh(mats: Iterable<PatchableMaterial>, fn: () => void): void {
  const list = Array.from(mats);
  for (const m of list) variantOf(m).deferCount++;
  try {
    fn();
  } finally {
    for (const m of list) {
      const v = variantOf(m);
      v.deferCount = Math.max(0, v.deferCount - 1);
      if (v.deferCount === 0 && v.dirty) refreshVariant(m);
    }
  }
}
function refreshVariant(mat: PatchableMaterial): void {
  const v = variantOf(mat);
  if (v.deferCount > 0) { v.dirty = true; return; }
  v.dirty = false;
  // 구름 패스 판별은 삽입 전 원문으로(확산 L2 가 판별 줄을 바꾸므로 지금 글자로 보면 안 됨).
  const isClouds = v.base.includes(IS_CLOUDS);
  // RULER-grain §8.2: 판별 줄이 사라진(takram 판이 바뀐) 구름 패스에서 구름 패스 전용 손잡이가 조용히 C0 이 되지 않게 throw.
  // 증인 = 해 쪽 행진 marchOpticalDepth(구름 패스에만 있음 — 그림자 패스 0 번; marchClouds 는 두 패스 모두에 있어 증인이 못 됨).
  if (!isClouds && v.base.includes(GRAIN_CLOUD_WITNESS) && (v.refine || v.sunLowpass || v.jitter || v.erode === 2)) {
    throw new Error('cloudGenus: grain knob needs the cloud-pass marker, which is missing from a shader that has ' + GRAIN_CLOUD_WITNESS);
  }
  // §138 확산광은 thru 블록·하늘빛 줄을 통째로 바꾸므로 **먼저** 넣고, 바닥값 치환은 그 뒤(L2·L3 에서는 앵커가 사라져 바닥값 치환이 조용히 비활성 — 둘은 함께 쓰지 않음).
  if (v.diffuse >= 2 && v.floors && isClouds) throw new Error('cloudGenus: debugLightFloors 는 diffuse 2·3 과 함께 쓸 수 없습니다(바닥값 앵커가 교체됨)');
  // §179 T_sun 의 I-T 앵커(thru 줄)를 확산 L2·L3·9 가 지움 — 옵션 점검(validateTsunOptions)과 같은 규칙을 여기서도.
  if (v.tsun && isClouds && v.diffuse >= 2) throw new Error('cloudGenus: T_sun 은 diffuse 2·3·9 와 함께 쓸 수 없습니다(thru 줄 앵커가 교체됨)');
  // §139 뼈대 레인은 날씨 단계(sampleWeather)만 바꾸므로 확산·바닥값·얼음 앵커와 겹치지 않음 — 가장 먼저.
  // RULER-grain §8.2 주입 순서: 뼈대 → erode(sampleMedia) → diffuse → floors → ice → refine(marchClouds) → sunLowpass(marchOpticalDepth) → jitter(main).
  // §179 T_sun(구름 패스만)은 ice 뒤 · refine 앞(설계 v2 §4.4 순서) — 앵커(MS 줄·thru 줄·2차 행진 호출·출력 선언·marchClouds 머리·main 의 rayOrigin)가 grain 앵커와 겹치지 않음.
  let want = v.skeleton ? injectGenusSkeleton(v.base) : v.base;
  want = injectGrainErode(want, v.erode, isClouds);
  want = injectGenusDiffuse(want, v.diffuse);
  want = applyGenusFloors(want, v.floors);
  if (v.ice) want = injectGenusIce(want);
  // 구름 패스 전용 손잡이 — 구름 패스 표지가 없는 재질(그림자 패스)은 그대로.
  if (isClouds) {
    if (v.tsun) want = injectTsun(want, v.tsun);
    want = injectGrainRefine(want, v.refine);
    want = v.takramSunLite ? injectTakramSunLite(want) : injectGrainSunLowpass(want, v.sunLowpass);
    want = injectGrainJitter(want, v.jitter);
    // §178 조명 결함 고침(산란 자르기 · 조도 μs 로그 보간) — 앵커가 대기 함수(applyAerialPerspective·GetIrradiance)라 위 주입과 겹치지 않음. 맨 끝.
    want = applyLightingFixClouds(want, v.lighting);
  }
  if (mat.fragmentShader !== want) {
    perfMark('셰이더 변형 바뀜(재컴파일)', { 구름패스: isClouds, 뼈대: v.skeleton, 얼음: v.ice, 확산: v.diffuse, 바닥값: !!v.floors, 해경량: v.takramSunLite, tsun: !!v.tsun, 글자수: want.length, 이전: mat.fragmentShader.length });
    mat.fragmentShader = want; mat.needsUpdate = true;
  }
  // E3b 화소 발자국 각(°) — 구름 패스에 erode 2 일 때만 균일변수가 있음(끄면 목록이 base 와 같음).
  const epOn = v.erode === 2 && isClouds;
  if (epOn && !mat.uniforms.erodePixelAngle) mat.uniforms.erodePixelAngle = { value: GRAIN_KNOB.devicePixelAngleDeg };
  if (!epOn && mat.uniforms.erodePixelAngle) { delete mat.uniforms.erodePixelAngle; mat.needsUpdate = true; }
  const injected = v.ice && want.includes('genusPhysOn');
  if (injected && !mat.uniforms.genusPhysOn) {
    mat.uniforms.genusHalo = { value: new Vector4() };
    mat.uniforms.genusPowderW = { value: new Vector4(1, 1, 1, 1) };
    mat.uniforms.genusPhysOn = { value: 0 };
  }
  if (!injected && mat.uniforms.genusPhysOn) {
    delete mat.uniforms.genusHalo; delete mat.uniforms.genusPowderW; delete mat.uniforms.genusPhysOn;
    mat.needsUpdate = true;
  }
  const skOn = v.skeleton && want.includes('uniform vec4 genusSkel;');
  if (skOn && !mat.uniforms.genusSkel) mat.uniforms.genusSkel = { value: new Vector4() };
  if (!skOn && mat.uniforms.genusSkel) { delete mat.uniforms.genusSkel; mat.needsUpdate = true; }
  // §179 T_sun 균일변수 — 글자를 넣었을 때만 있음(끄면 목록이 이 기능이 없던 트리와 같음).
  if (isClouds && v.tsun && !v.tsunValues) v.tsunValues = tsunUniformValues(null, 0, 0);
  syncTsunUniforms(mat, isClouds ? v.tsun : null, v.tsunValues ?? {});
}

/**
 * §139 뼈대 레인 셰이더(RULER-shape 검토 구현 1·2·3·6) — 구름·그림자 패스 모두(sampleWeather 안). genusSkel = 1 인 층만:
 *  - 뚜껑 단면 genusMode 3: hs = hf (꼭대기 평평·밑면 = 1 − d), hf = 1(층 위 표본) 에서 0 가드 — 위층 띠로 새지 않게.
 *  - 밀도 = **봉투까지의 hf 거리**(d·edge 가 아님): 돔 (d − hf)·8, 뚜껑 (hf − (1 − d))·8, 밑면 램프 0.03 — d 가 작은 기둥도 속이 꽉 참.
 *  - weather.depth(하늘빛 가림·thru 의 깊이) = 꼭대기에서 내려온 거리: 돔 d − hf, 뚜껑 1 − hf.
 * 앵커는 patchFlowShader 가 만든 문장(흐름 패치 직후의 글자). 끄면(refreshVariant) 삽입 전 원문이라 글자·균일변수가 K0 과 같음(G3).
 */
const SK_DECL = 'uniform vec4 coverageFilterWidths;';
const SK_HS = '  vec4 gHs = mix(mix(gDome, gLens, clamp(genusMode, 0.0, 1.0)), gDomeL, clamp(genusMode - vec4(1.0), 0.0, 1.0));';
const SK_STEP = '  gDensity *= mix(step(vec4(1.0 / 512.0), localWeather), smoothstep(vec4(0.0), vec4(2.0 / 255.0), localWeather), genusFlow);';
const SK_DEPTH = '  weather.depth = mix(max(localWeather - (vec4(1.0) - gHs), vec4(0.0)), gDepthTau, genusFlow);';
export function injectGenusSkeleton(base: string): string {
  for (const a of [SK_DECL, SK_HS, SK_STEP, SK_DEPTH]) if (!base.includes(a)) throw new Error('cloudGenus: skeleton anchor missing — ' + a.trim().slice(0, 40));
  let src = base.replace(SK_DECL, SK_DECL + '\nuniform vec4 genusSkel;');
  src = src.replace(SK_HS, [
    SK_HS,
    '  // §139 뚜껑 단면(mode 3): 꼭대기 평평, 밑면 = 1 − d. 층 위(hf = 1) 에서 0.',
    '  vec4 gCapGuard = step(gHf, vec4(1.0 - 1e-4));',
    '  vec4 gIsCap = step(vec4(2.5), genusMode);',
    '  gHs = mix(gHs, gHf * gCapGuard, gIsCap);',
  ].join('\n'));
  src = src.replace(SK_STEP, [
    SK_STEP,
    '  // §139 뼈대 레인: 밀도 = 봉투까지의 높이 거리(돔 d − hf, 뚜껑 hf − (1 − d)) × 밑면 램프 0.03.',
    '  vec4 gSkDome = clamp((localWeather - gHf) * 8.0, 0.0, 1.0);',
    '  vec4 gSkCap = clamp((gHf - (vec4(1.0) - localWeather)) * 8.0, 0.0, 1.0) * gCapGuard;',
    '  vec4 gSkDens = mix(gSkDome, gSkCap, gIsCap) * smoothstep(vec4(0.0), vec4(0.03), gHf) * step(vec4(1.0 / 512.0), localWeather);',
    '  gDensity = mix(gDensity, gSkDens, genusSkel);',
  ].join('\n'));
  src = src.replace(SK_DEPTH, [
    SK_DEPTH,
    '  weather.depth = mix(weather.depth, mix(max(localWeather - gHf, vec4(0.0)), (vec4(1.0) - gHf) * gCapGuard, gIsCap), genusSkel);',
  ].join('\n'));
  return src;
}
/** 뼈대 레인 켜기 — on 이면 삽입하고 층별 genusSkel(opts.skeleton 이 있는 층 1). 꺼지면 원문·균일변수 복귀. */
export function setGenusSkeleton(mat: PatchableMaterial, layers: (GenusLayer | null)[], on: boolean): void {
  const v = variantOf(mat);
  v.skeleton = on && layers.some(L => !!L?.opts?.skeleton);
  refreshVariant(mat);
  if (mat.uniforms.genusSkel) {
    const lane = [0, 1, 2, 3].map(i => (layers[i]?.opts?.skeleton ? 1 : 0));
    (mat.uniforms.genusSkel.value as Vector4).set(lane[0], lane[1], lane[2], lane[3]);
  }
}

/**
 * §136·§137 얼음 레인(층별 무리 세기·가루 효과 무게). 얼음 코드는 **레인이 실제로 쓰일 때만**(어느 층이든 halo > 0 또는 powder < 1) 구름 패스 셰이더에 삽입하고,
 * 아니면 삽입 전 원문으로 되돌립니다. 물 구름만 있는 장면은 켜 두어도 셰이더·균일변수가 끈 장면과 같습니다. 그림자 패스처럼 앵커가 없는 재질은 아무것도 하지 않습니다.
 * 물리 값이 없는 층은 무리 0 · 가루 1.
 */
export function setGenusPhysics(
  mat: PatchableMaterial,
  lanes: ({ halo: number; powder: number } | null)[],
  on: boolean,
  keepShader = false,
): void {
  const active = on && lanes.some(l => !!l && (l.halo > 0 || l.powder < 1));
  variantOf(mat).ice = keepShader || active;
  refreshVariant(mat);
  if (!mat.uniforms.genusPhysOn) return;
  if (!active) {
    mat.uniforms.genusPhysOn.value = 0;
    return;
  }
  const v = (fn: (l: { halo: number; powder: number }) => number, dflt: number) => [0, 1, 2, 3].map(i => (lanes[i] ? fn(lanes[i] as { halo: number; powder: number }) : dflt));
  const h = v(l => l.halo, 0), w = v(l => l.powder, 1);
  (mat.uniforms.genusHalo.value as Vector4).set(h[0], h[1], h[2], h[3]);
  (mat.uniforms.genusPowderW.value as Vector4).set(w[0], w[1], w[2], w[3]);
  mat.uniforms.genusPhysOn.value = 1;
}

/** §137 D1 진단 — 조명 바닥값 치환(null 이면 끔 = 원문). 기본값을 바꾸는 것이 아니라 켜 보기만 합니다. */
export function setGenusLightFloors(mat: PatchableMaterial, floors: [number, number] | null): void {
  variantOf(mat).floors = floors;
  refreshVariant(mat);
}

/**
 * §138 구름 속 확산광(RULER-physics3). 구름 패스의 하늘빛 줄 + thru 블록(patchGenusShader 가 넣은 글자)을 후보별로 바꿉니다 — **켤 때만**, 끄면 원문.
 * 기둥 광학두께는 그림자 지도가 아니라(행진 minTransmittance 에서 τ ≈ 72 로 포화) 층 단면의 **해석적 적분**: τ(hf 구간) = densityScale(층 공칭) × H × ∫ gDensity(hf)·profile(hf) dhf — 모양 잡음은 넣지 않음(상한, §8)
 * — gDensity 는 patchGenusShader 와 같은 식(날씨 d 는 weather.depth 에서 되찾음: d = depth + 1 − hs(hf_표본)), 중점 8 개. 표본의 모양 잡음 배율이 기둥 전체에 걸리는 것은 한계(§8).
 *   1 (L1): thru 식·바닥값은 그대로, τ_up 만 해석적 기둥(표본 위)으로.
 *   2 (L2): 하늘빛 항 = 충돌 전 하늘빛만(E_h = skyIrradiance/2π, 반구 평균 ½, e^(−2τ'_above); ao·0.35 바닥값 은퇴), thru 블록 = 두-흐름 확산장
 *           J = [E_sun·μ0·K(μ0)·D_sun + E_h·D_sky] / 2π (0.28·0.25 바닥값·genusThru 없음).
 *   3 (L3): L2 의 확산장만 넣고 takram 하늘빛 항·ao 바닥값은 **그대로**(하늘빛 이중 계산 대조 — 검토 4 의 예측 "RC 통과 불가" 를 재는 후보).
 * 그림자 패스(구름 패스 판별 줄 없음)는 그대로; 구름 패스인데 앵커가 없으면 throw(조용히 L0 이 되지 않게). debugLightFloors 는 L2·L3 와 함께 못 씀(throw).
 * 균일변수는 새로 두지 않습니다(상수를 글자로).
 */
const DIFF_TAU_LINE = '        vec4 gTau = media.extinction * max(vec4(1.0) - weather.heightFraction, vec4(0.0)) * gLayerH;';
const DIFF_SKY_FLOOR = '      skyGradient *= dot(mix(vec4(1.0), max(vec4(0.35), exp(-genusAO * weather.depth)), genusOn), media.weight);';
/** 구름 패스 판별자(= takram 하늘빛 항) — 이 줄이 있으면 구름 패스. */
const IS_CLOUDS = 'radiance += skyIrradiance * RECIPROCAL_PI4 * skyGradient * skyLightScale;';
/**
 * 확산장의 해 입사 코사인 μ0. 평면평행 판이면 해가 낮을 때 윗면에 닿는 빛이 μ0 배로 줄어 구름 아래가 지나치게 어두움(해 1° 에서 2~5 %).
 * 실제 구름 윗면은 수백 m 울퉁불퉁해 솟은 곳의 옆면이 낮은 해를 정면으로 받음(해가 낮을수록 평면평행 근사가 투과·반사를 크게 과소평가하는
 * 3차원 효과). 윗면 기울기 약 15° 를 μ_r = 0.25 로 두고 μ_eff = √(μ0² + μ_r²) (2026-11-13; 해가 높으면 거의 그대로).
 */
const DIFF_MU0 = `(sqrt(pow(max(0.0, dot(surfaceNormal, sunDirection)), 2.0) + 0.0625) * smoothstep(-0.030, 0.030, dot(surfaceNormal, sunDirection)))`;
/** 해석적 기둥 τ(표본 위·전체, vec4 층별) — L1·L2·L3 공통. gTauA(위), gTauT(전체) 를 둡니다. */
const COLUMN_GLSL = [
  '        vec4 gLayerH = max(maxLayerHeights - minLayerHeights, vec4(1.0));',
  '        vec4 gHf0 = weather.heightFraction;',
  '        vec4 gLW = weather.depth + vec4(1.0) - genusHsD(gHf0);   // 날씨 d 되찾기(구름 안 표본: depth > 0)',
  '        vec4 gIntA = vec4(0.0), gIntT = vec4(0.0);',
  `        for (int gi = 0; gi < ${COLUMN_N}; ++gi) {`,
  `          float gHfi = (float(gi) + 0.5) / ${COLUMN_N}.0;`,
  '          // 층 공칭 밀도(모양 잡음 없음) × takram 층 단면 — 표본의 소광/밀도 비를 쓰면 모양 잡음에 깎인 표면 표본이 기둥 전체를 과소평가함(진단 렌더: sc τ 19).',
  '          vec4 gDi = clamp((gLW - (vec4(1.0) - genusHsD(vec4(gHfi)))) * genusEdge, 0.0, 1.0) * getLayerDensity(vec4(gHfi));',
  '          gIntT += gDi;',
  '          gIntA += gDi * step(gHf0, vec4(gHfi));',
  '        }',
  `        vec4 gTauA = densityScales * gLayerH * gIntA / ${COLUMN_N}.0;`,
  `        vec4 gTauT = max(gTauA, densityScales * gLayerH * gIntT / ${COLUMN_N}.0);`,
].join('\n');
const HS_GLSL = [
  '// §138 종류 단면 hs(hf) — patchGenusShader 의 식과 같음(기둥 적분용).',
  'vec4 genusHsD(const vec4 hf) {',
  '  vec4 ramp = smoothstep(vec4(0.0), max(genusBase, vec4(1e-4)), hf);',
  '  vec4 dome = ramp * pow(max(vec4(1.0) - hf, vec4(1e-6)), genusTop);',
  '  vec4 lens = vec4(1.0) - pow(max(abs(hf * 2.0 - 1.0), vec4(1e-6)), max(genusTop, vec4(1e-3)));',
  '  return mix(dome, lens, step(vec4(0.5), genusMode));',
  '}',
].join('\n');
const DIFFUSE_FIELD_GLSL = [
  '      {',
  '        // §138 두-흐름 확산장(해석적 기둥 τ, 수직). J = [E_sun·μ0·K(μ0)·D_sun + E_h·D_sky] / 2π.',
  COLUMN_GLSL,
  `        float gMu0 = ${DIFF_MU0};`,
  '        float gTa = dot(gTauA, media.weight) + gLastUpperZenTau;',
  '        float gTt = dot(gTauT, media.weight) + gLastUpperZenTau;',
  '        float gDsun = genusDiffuseField(gTa, gTt, 1.0 / max(gMu0, 0.03));',
  `        float gDsky = genusDiffuseField(gTa, gTt, ${SKY_SECANT.toFixed(1)});`,
  '        float gBeam = min(dot(max(genusBeamTop, vec4(0.0)), media.weight), exp(-0.65 * gLastUpperSunOd));',
  '        float gExtShadow = exp(-min(max(0.0, opticalDepth - gTa * 0.85) * 0.42, 3.0));',
  `        vec3 gJ = (sunIrradiance * gBeam * gExtShadow * gMu0 * genusSunWeight(gMu0) * gDsun + skyIrradiance * ${INV_2PI.toFixed(6)} * gDsky) * ${INV_2PI.toFixed(6)};`,
  '        radiance += gJ * dot(genusOn, media.weight);',
  '      }',
].join('\n');
export function injectGenusDiffuse(base: string, mode: 0 | 1 | 2 | 3 | 4 | 9): string {
  if (!mode) return base;
  if (!base.includes(IS_CLOUDS)) return base;   // 그림자 패스
  if (!base.includes(THRU_BLOCK) || !base.includes(DIFF_TAU_LINE) || !base.includes(ICE_MARCH) || !base.includes(DIFF_SKY_FLOOR)) throw new Error('cloudGenus: diffuse anchor missing');
  let src = base.replace(ICE_MARCH, HS_GLSL + '\n' + DIFFUSE_GLSL + '\n' + ICE_MARCH);
  if (mode === 1) {
    // L1: 기둥 τ(표본 위)만 바꿈 — thru 식·바닥값 그대로.
    return src.replace(DIFF_TAU_LINE, [
      '        // §138 L1: 위쪽 광학두께를 표본 국소 소광 × 거리 대신 해석적 기둥(표본 위)으로.',
      COLUMN_GLSL.split('\n').slice(1).join('\n'),   // gLayerH 는 이미 위 줄에 있음
      '        vec4 gTau = gTauA;',
    ].join('\n'));
  }
  if ((mode as number) === 9) {
    // 진단 전용(후보 아님): 표본의 해석적 기둥 τ 를 색으로 — R = τ_total/200, G = τ_above/200, B = D_sun. 산란 광원 대신 그대로 씁니다.
    return src.replace(THRU_BLOCK, '\n' + DIFFUSE_FIELD_GLSL.replace('        radiance += gJ * dot(genusOn, media.weight);', '        radiance = vec3(gTt / 200.0, gTa / 200.0, gDsun);'));
  }
  if (mode === 4) {
    // 파동 장 레인(흐린 날 채우기)은 기둥 τ 를 그 장에서 셈(cloudWave.ts waveColumn) — 레인 0 만.
    const WAVE_COL = [
      '#ifdef WAVE_FIELD',
      '        if (waveOn > 0.5) {',
      '          vec2 gWc = waveColumn(position, gHf0.x);',
      '          gTauA.x = densityScales.x * gLayerH.x * gWc.x;',
      '          gTauT.x = max(gTauA.x, densityScales.x * gLayerH.x * gWc.y);',
      '        }',
      '#endif',
    ].join('\n');
    const ICE_COL_SCALE = [
      `        vec4 gIceMul = mix(vec4(1.0), vec4(${ICE_DIFFUSE_SCALE.toFixed(4)}), step(vec4(6500.0), minLayerHeights));`,
      '        gTauA *= gIceMul;',
      '        gTauT *= gIceMul;',
    ].join('\n');
    const COLW = COLUMN_GLSL + '\n' + WAVE_COL + '\n' + ICE_COL_SCALE;
    // L4(2026-11-12): L2 두-흐름 확산장·하늘빛 처리를 thru 레인(판 구름 st·as·ns·흐린 날 채우기, GenusParams.thru 1)에만.
    // 흩어진 구름(cu·cg·cb·sc·ac, thru 0)은 원래 식 그대로 — §138 판정에서 L2 가 조각 구름 밑면을 2~3 배 밝힌 것을 피함.
    // 흐린 날 덱이 거의 검던 것(11월 8일 13:43 재현 덱 평균 20/255, 파랑/빨강 1.96)이 L2 에서 113/255·1.06(중성 회색).
    const backlit = THRU_BLOCK.slice(0, THRU_BLOCK.indexOf('        vec4 gLayerH'));
    // 덱 아래 확산광(gUnderJ)은 역광 감쇠(직사광 실루엣용) 뒤에 더함 — 해를 마주볼 때 덱 τ 로 편운이 검게 되던 것.
    // 위키 optimization-review A4(2026-11-26): 확산장의 기둥 τ 는 하늘빛 블록(DIFF_SKY_FLOOR, 앞서 실행)이 같은 입력 · 같은 식(COLW)으로
    //   이미 구해 gTauAo · gTauTo 에 둔 값 — 다시 돌리지 않고 씀(8 걸음 × 4 레인 루프 한 번 절약, 값 동일).
    src = src.replace(THRU_BLOCK, backlit + '      }\n      radiance += gUnderJ;\n' + DIFFUSE_FIELD_GLSL.replace(COLUMN_GLSL, '        vec4 gTauA = gTauAo;\n        vec4 gTauT = gTauTo;').replace('radiance += gJ * dot(genusOn, media.weight);', [
      // 2026-11-12 방향 보정: J 는 4π 평균 휘도라 등방 산란원으로 쓰면 덱 밑에서 올려다볼 때(아래로 가는 빛을 봄) 절반쯤 어두움.
      // 두-흐름의 순 흐름 비 f = F_net/(F↓+F↑) ≈ T/D 로 L ≈ J·(1 + f·μ), μ = 빛 진행(아래)과 눈으로 오는 방향의 코사인 = dot(시선, 위).
      // 밑면(f≈1)을 올려다보면 2J = F↓/π, 위에서 내려다보면 0 쪽(아래로 빠져나간 빛은 안 보임).
      `        float gTn = 1.0 / (1.0 + ${DIFFUSE_K.toFixed(4)} * ${(1 - DIFFUSE_G).toFixed(4)} * gTt);`,
      '        float gF = clamp(gTn / max(gDsun, 1e-3), 0.0, 1.0);',
      '        float gDir = max(0.0, 1.0 + gF * dot(rayDirection, surfaceNormal));',
      '        gDbgJ = gJ * gDir * dot(genusOn * GENUS_DIFFW, media.weight);',
      '        radiance += gDbgJ;',
    ].join('\n')));
    src = src.replace(DIFF_SKY_FLOOR, [
      '      // §L4: ao·0.35 바닥값은 thru 레인만 은퇴(그 밖 레인은 원래 식).',
      '      float gDeckA = 0.0, gDeckT = 0.0;',
      DIFF_SKY_FLOOR.replace('genusOn), media.weight);', 'genusOn * (vec4(1.0) - GENUS_DIFFW)), media.weight);'),
      '      float gSkyUncol = 1.0;',
      '      vec4 gTauAo = vec4(0.0), gTauTo = vec4(0.0);',
      '      {',
      COLW,
      '        gTauAo = gTauA; gTauTo = gTauT;',
      `        gSkyUncol = exp(-${SKY_SECANT.toFixed(1)} * ${(1 - DIFFUSE_G).toFixed(4)} * dot(gTauA, media.weight));`,
      '#ifdef WAVE_FIELD',
      '        if (waveOn > 0.5) { gDeckA = gTauA.x; gDeckT = gTauT.x; }',
      '#endif',
      '      }',
      // 2026-11-12 덱 아래 하늘빛: 흐린 날 채우기(레인 0) 밑·속의 다른 레인 표본(편운 sc 등)은 맑은 하늘빛 대신
      // 덱을 지나온 빛 = 충돌 전 하늘빛 e^(−sec·(1−g)·τ)(takram 식) + 덱 확산장 J(τ_위, τ_전체)를 휘도로 직접.
      // 덱이 없으면(τ = 0) 맑은 하늘빛 그대로. 첫 그림에서 편운이 남색(그늘 속 파란 하늘빛만)으로 나오던 것.
      '      vec3 gSkyIrr = skyIrradiance;',
      '      vec3 gUnderJ = vec3(0.0);',
      '      if (gDeckT > 0.0) {',
      `        float gMu0d = ${DIFF_MU0};`,
      '        float gDs = genusDiffuseField(gDeckA, gDeckT, 1.0 / max(gMu0d, 0.03));',
      `        float gDk = genusDiffuseField(gDeckA, gDeckT, ${SKY_SECANT.toFixed(1)});`,
      `        vec3 gJd = (sunIrradiance * max(genusBeamTop.x, 0.0) * gMu0d * genusSunWeight(gMu0d) * gDs + skyIrradiance * ${INV_2PI.toFixed(6)} * gDk) * ${INV_2PI.toFixed(6)};`,
      '        float gUw = dot(vec4(1.0) - genusOn * GENUS_DIFFW, media.weight);',
      `        gSkyIrr = mix(skyIrradiance, skyIrradiance * exp(-${SKY_SECANT.toFixed(1)} * ${(1 - DIFFUSE_G).toFixed(4)} * gDeckA), gUw);`,
      // 고른 확산 빛 속의 두꺼운 구름은 다중 산란으로 그 빛의 평균 휘도에 가까워짐(takram 하늘빛 항은 단일 산란 E/4π·기울기·ao 라 너무 어두움).
      // 아래 반구는 지면 반사(알베도 ~0.1) → L ≈ J·(1 + a)/2.
      '        gUnderJ = 0.55 * gJd * gUw;',
      '      }',
    ].join('\n'));
    src = src.replace(IS_CLOUDS, [
      // §25 조각구름(두-흐름 비중 밖) 하늘빛을 위쪽 기둥 두께 τ_up 의 두-흐름 확산 투과로(추가 텍스처 읽기 없음 — 기둥 적분은 이미 위에서 계산).
      //   J_sky = E_h · [D(τ_up, τ_tot; 2) + e^(−2(1−g)τ_up)] / 2π  — 경험식(높이 × 가림 바닥 0.35) 대신.
      //   E_h(평면 조도) = skyIrradiance / 2π — takram 의 skyIrradiance 는 평면 조도 × 2π("구 적분", GetSunAndSkyScalarIrradiance).
      //   위 §138 확산장(gJ)과 같은 단위. 2026-11-25 까지 이 1/2π 를 빠뜨려 하늘빛이 2π 배 → 역광 구름이 하늘처럼 밝았음(§25.6).
      // 흐름 모형(genusFlow 1)에서는 weather.depth 가 날씨 세기가 아니라 '위쪽 광학두께 ÷ genusTauRef'(cloudFlowShader S6) — 그 값을 그대로 씀.
      //   (위 기둥 적분은 depth 를 날씨 세기로 보고 되찾아 흐름 층에서 위쪽 두께를 크게 과소평가 → 역광 구름이 하늘처럼 밝았음, 2026-11-25 기기 서울 08:23)
      '      vec3 gDbgPre = radiance;',
      '      if (gDbgHits < 0.5) gDbgFirst = vec4(opticalDepth, media.extinction, dot(gDbgPre, vec3(0.2126, 0.7152, 0.0722)) / max(dot(sunIrradiance, vec3(0.2126, 0.7152, 0.0722)), 1e-6), 0.0);',
      '      gDbgHits += 1.0;',
      '      vec3 gDbgJ = vec3(0.0), gDbgGnd = vec3(0.0), gDbgBack = vec3(0.0), gDbgWarm = vec3(0.0), gDbgFalse = vec3(0.0);',
      '      vec4 gTauUpS = max(gTauAo * 0.75, mix(gTauAo, weather.depth * genusTauRef, genusFlow));',
      '      float gTaS = dot(gTauUpS, media.weight) + gLastUpperZenTau;',
      '      float gTtS = max(gTaS, dot(gTauTo, media.weight) + gLastUpperZenTau);',
      `      float gSkyPhys = (genusDiffuseField(gTaS, gTtS, ${SKY_SECANT.toFixed(1)}) + exp(-${SKY_SECANT.toFixed(1)} * ${(1 - DIFFUSE_G).toFixed(4)} * gTaS)) * ${(INV_2PI * INV_2PI).toFixed(6)};`,
      '      float gHfMean = clamp(dot(weather.heightFraction, media.weight), 0.0, 0.96);',
      '      float gAoTerm = dot(max(vec4(0.32), exp(-0.42 * genusAO * weather.depth)), media.weight);',
      '      float gVertAmb = mix(0.48, 1.08, smoothstep(0.05, 0.85, gHfMean)) * mix(0.55, 1.0, gAoTerm);',
      '      float gAntiSolarAmb = mix(0.36, 1.0, exp(-0.24 * opticalDepth));',
      '      gSkyPhys *= gVertAmb * gAntiSolarAmb;',
      `      float gSkyOld = mix(RECIPROCAL_PI4, ${(0.5 * INV_2PI).toFixed(6)} * gSkyUncol, dot(genusOn * GENUS_DIFFW, media.weight)) * skyGradient * gAntiSolarAmb;`,
      '      float gBrokenW = genusSkyPhys * dot(genusOn * (vec4(1.0) - GENUS_DIFFW), media.weight);',
      // 조각구름 하늘빛 바닥: 상층에 두꺼운 구름(gLastUpperZenTau·gLastUpperSunOd)이 있거나 거시 빔이 낮을 때는 위쪽 맑은 하늘에서 들어오는 주변광 바닥(2.0 * gSkyOld)도 상층 투과율 제곱으로 감쇠합니다.
      '      float gOverSkyT = (1.0 / (1.0 + 0.14 * (gLastUpperZenTau + 0.45 * gLastUpperSunOd))) * mix(0.28, 1.0, dot(max(genusBeamTransmittance, vec4(0.0)), media.weight));',
      '      float gSkyBr = max(gSkyPhys, 2.0 * gSkyOld * gOverSkyT * gOverSkyT);',
      '      if (gLastUpperZenTau > 0.15) {',
      '        float gSkyLuma = dot(gSkyIrr, vec3(0.2126, 0.7152, 0.0722));',
      '        gSkyIrr = mix(gSkyIrr, vec3(gSkyLuma), clamp(gLastUpperZenTau / 14.0, 0.0, 0.65));',
      '      }',
      '      vec3 gDbgSky = gSkyIrr * mix(gSkyOld, gSkyBr, gBrokenW) * skyLightScale;',
      '      radiance += gDbgSky;   // §L4',
      // 지표면 반사 상향광(Lambertian ground albedo ≈ 0.055): 태양 반대편(opticalDepth 큰 영역)과 두꺼운 코어에서는 지면 반사광도 함께 감쇠해 밑면 음영 대비를 유지
      '      float gTbS = gTaS * (gHfMean / max(1.0 - gHfMean, 0.12));',
      `      float gGndTrans = (genusDiffuseField(gTbS, max(gTbS, gTtS), ${SKY_SECANT.toFixed(1)}) + exp(-${SKY_SECANT.toFixed(1)} * ${(1 - DIFFUSE_G).toFixed(4)} * gTbS)) * 0.5 * exp(-0.22 * gTaS) * gAntiSolarAmb;`,
      '      float gMu0Gnd = max(0.0, dot(surfaceNormal, sunDirection));',
      '      float gGndBeam = dot(max(genusBeamTransmittance, vec4(0.0)), media.weight) * 0.50;',
      `      vec3 gGndIrr = 0.055 * (sunIrradiance * gMu0Gnd * gGndBeam + skyIrradiance * ${INV_2PI.toFixed(6)}) * ${INV_2PI.toFixed(6)};`,
      '      radiance += gGndIrr * gGndTrans * gBrokenW * skyLightScale;',
      // 진단 보기 값 붙잡기(출력 바꾸기는 산란 곱 직전 — 아래 DEBUG_FINAL).
      '      gDbgGnd = gGndIrr * gGndTrans * gBrokenW * skyLightScale;',
      `      gDbgFalse = vec3(dot(max(genusBeamTransmittance, vec4(0.0)), media.weight), clamp(gTaS / 30.0, 0.0, 1.0), clamp(gSkyBr / max(4.0 * gSkyOld, 1e-6), 0.0, 1.0));`,
      // 모바일(Adreno 등)은 빠른 수학 최적화로 isnan() 을 지우고 NaN·Inf 를 그대로 흘림 → 반정밀 버퍼에 번져 검은 점 · 음영 소실. 지수부 비트(255)로 직접 거름(2026-11-30).
      '      { uvec3 gNb = (floatBitsToUint(radiance) >> 23u) & 255u; if (gNb.x == 255u || gNb.y == 255u || gNb.z == 255u) radiance = vec3(0.0); }',
    ].join('\n'));
    // 진단 보기 출력(genusDebugView 1~5 · 7 · 8, 기본 0 끔): 빛 계산 **끝**(뒤쪽 항 — 역광 감쇠 · 확산장 · 붉은빛 보정 · 도시 불빛 — 까지 더한 뒤, 산란 곱 직전)에서 바꿈.
    // (2026-11-30 첫 판은 중간에서 바꿔, 폰에서 뒤쪽 항이 포화시키면 진단이 안 보였음.)
    const DEBUG_FINAL = '      radiance *= media.scattering;';
    if (!src.includes(DEBUG_FINAL)) throw new Error('cloudGenus: debug-final anchor missing');
    return src.replace(DEBUG_FINAL, [
      '      if (genusDebugView > 0.5 && genusDebugView < 5.5 || genusDebugView > 6.5) {',
      '        float gDbgK = dot(sunIrradiance, vec3(0.2126, 0.7152, 0.0722)) * RECIPROCAL_PI4;',
      '        vec3 gFin = radiance;',
      '        if (genusDebugView < 1.5) radiance = gDbgPre;',
      '        else if (genusDebugView < 2.5) radiance = gDbgSky;',
      '        else if (genusDebugView < 3.5) radiance = gDbgGnd;',
      '        else if (genusDebugView < 4.5) radiance = gDbgK * gDbgFalse;',
      '        else if (genusDebugView < 5.5) {',
      '          uvec3 gDb = (floatBitsToUint(gFin) >> 23u) & 255u;',
      '          bool gBad = gDb.x == 255u || gDb.y == 255u || gDb.z == 255u || min(gFin.x, min(gFin.y, gFin.z)) < 0.0 || max(gFin.x, max(gFin.y, gFin.z)) > 1e4;',
      '          radiance = gBad ? gDbgK * vec3(4.0, 0.0, 4.0) : vec3(0.0);',
      '        }',
      '        else if (genusDebugView < 7.5) radiance = gDbgJ;',
      '        else if (genusDebugView < 8.5) radiance = gFin - gDbgPre - gDbgSky - gDbgGnd - gDbgJ;',
      '        else radiance = gDbgK * gDbgFalse;   // 9: 거짓색 + main 에서 행진 결과를 바로 냄',
      '      }',
      DEBUG_FINAL,
    ].join('\n'));
  }
  src = src.replace(THRU_BLOCK, '\n' + DIFFUSE_FIELD_GLSL);
  if (mode === 2) {
    // L2: 하늘빛 항 = 충돌 전 하늘빛만(E_h·½·e^(−2τ'_above)·skyGradient), ao·0.35 바닥값 은퇴.
    src = src.replace(DIFF_SKY_FLOOR, [
      '      // §138 L2: ao·0.35 바닥값 은퇴 — 산란된 하늘빛은 아래 확산장(D_sky)이, 여기는 충돌 전 하늘빛만.',
      '      float gSkyUncol = 1.0;',
      '      {',
      COLUMN_GLSL,
      `        gSkyUncol = exp(-${SKY_SECANT.toFixed(1)} * ${(1 - DIFFUSE_G).toFixed(4)} * dot(gTauA, media.weight));`,
      '      }',
    ].join('\n'));
    src = src.replace(IS_CLOUDS, `radiance += skyIrradiance * mix(RECIPROCAL_PI4, ${(0.5 * INV_2PI).toFixed(6)} * gSkyUncol, dot(genusOn, media.weight)) * skyGradient * skyLightScale;   // §138 L2`);
  }
  return src;
}
export function setGenusDiffuse(mat: PatchableMaterial, mode: 0 | 1 | 2 | 3 | 4 | 9): void {
  variantOf(mat).diffuse = mode;
  refreshVariant(mat);
}

/** §136 층의 렌더 봉투 손잡이(patchGenusShader 단면) — cloudPhysics.layerPhysics 가 렌더 기둥 광학두께(tauRendered)를 셀 때 씁니다. */
export function genusEnvelope(L: GenusLayer): { mode: number; base: number; top: number; edge: number } {
  return { mode: param(L, 'mode'), base: param(L, 'base'), top: param(L, 'top'), edge: param(L, 'edge') };
}

/** 종류별 층 기본값(두께·밀도·모양 양) — CloudLayer 생성에 씁니다. */
/**
 * 표면 깎기(takram 모양 잡음 remap) 세기의 종류별 하한(2026-11-12). 솜털·덩어리 두 가지로 갈리던 것은 이 세기 차이(1.0 대 0.1~0.35)였음.
 * 뭉게 계열은 1 근처, 판 구름은 0.4(구멍 대신 흐릿한 결). 상층 얇은 막(ci·cs)·모루는 손대지 않음(0).
 */
export const SHAPE_FLOOR: Partial<Record<GenusKey, number>> = { cu: 1, cg: 1, cb: 1, sc: 0.8, ac: 0.6, ns: 0.6, as: 0.4, st: 0.4 };
export function genusLayerShape(L: GenusLayer, flowDensity = false) {
  // §130 C2 흐름 밀도가 켜진 층은 소광·모양 잡음 양을 흐름값(GENUS_FLOW 의 flowDensityScale 등)으로 — 꺼진 층은 GENUS 그대로.
  const fd = flowDensity && (fp(L, 'flow') ?? 0) > 0;
  return {
    height: param(L, 'height'),
    densityScale: (fd ? fp(L, 'flowDensityScale') : undefined) ?? param(L, 'densityScale'),
    // 2026-11-12 표면 깎기 하한: 경로(흐름·연속 형태·판 종류)마다 0.1~0.35 로 내려가 매끈한 덩어리가 되던 것 — 종류별 하한 아래로 못 내려감.
    shapeAmount: Math.max(SHAPE_FLOOR[L.genus] ?? 0, (fd ? fp(L, 'flowShapeAmount') : undefined) ?? param(L, 'shapeAmount')),
    shapeDetailAmount: (fd ? fp(L, 'flowShapeDetailAmount') : undefined) ?? param(L, 'shapeDetailAmount'),
  };
}

// ───── RULER-grain §8.2 알갱이 손잡이(기본 끔) ─────
/**
 * 셰이더 손잡이 4 개(E1b refineOnHit · E2b sunLowpass · E3/E3b erodeCentered · E4 jitterMode) — `refreshVariant` 가 정해진 순서로 주입합니다
 * (뼈대 → erode → diffuse → floors → ice → refine → sunLowpass → jitter). **켤 때만** 글자를 넣고, 끄면 삽입 전 원문(base) 그대로 —
 * 셰이더 글자·균일변수 목록이 측정 번들과 같습니다(RULER-grain G0a). 새 균일변수는 E3b 의 `erodePixelAngle`(구름 패스) 하나뿐이고,
 * 나머지 상수는 글자로 넣습니다(G0e: E1b·E2b·E4 는 구름 셰이더 글자만, E3 은 두 패스 글자만 달라야 함).
 * 앵커가 정확히 한 번 나오지 않으면 throw(조용히 C0 이 되지 않게). E3c(debugDensityMul)는 셰이더가 아니라 setScene 의 층 값(volumetricScene.ts).
 */
export interface GrainKnobs {
  /** E1b: 1차 행진에서 광선당 한 번, 첫 적중 표본을 직전 증분만큼 되감아 h = max(50 m, Δ/8) 로 다시 걷기(구름 패스) */
  refine: 0 | 1;
  /** E2b: 해 쪽 행진(marchOpticalDepth)의 i ≥ 1 표본은 모양 텍스처 대신 shape = 0.797(구름 패스) */
  sunLowpass: 0 | 1;
  /** E3(1): 모양 침식을 평균 보존 곱으로(두 패스) · E3b(2): E3 + 구름 패스 화소 발자국 페이드 */
  erode: 0 | 1 | 2;
  /** E4: 1차 행진 지터 = IGN + 황금비 × (frame % 64)(구름 패스) */
  jitter: 0 | 1;
}
export const GRAIN_KNOBS_OFF: GrainKnobs = { refine: 0, sunLowpass: 0, erode: 0, jitter: 0 };
/** 구름 패스 증인 — 해 쪽 행진 함수는 구름 패스 글자에만 있음(refreshVariant 의 판별 줄 점검). */
export const GRAIN_CLOUD_WITNESS = 'marchOpticalDepth(';
/** RULER-grain §1 의 수치 — GLSL 에 이 값이 글자로 들어갑니다(grain-shader-test 가 대조). */
export const GRAIN_KNOB = {
  /** E3: 모양 텍스처 실측 평균·표준편차, 변조 세기 k */
  erodeMean: 0.7906, erodeSd: 0.0785, erodeK: 0.35,
  /** E3b: 발자국 페이드 구간(m)과 기본 화소 각(°, 기기 가운데 텍셀 — 모든 틀 같음) */
  erodeFadeM: [150, 600] as [number, number], devicePixelAngleDeg: 0.0566,
  /** E2b: 해 행진 i ≥ 1 표본의 모양 값(실측 중앙값) */
  sunLowpassShape: 0.797,
  /** E1b: 정제 보폭 하한(m)·최대 표본 수 */
  refineMinStepM: 50, refineMaxSamples: 8,
  /** E4: 황금비 오프셋 · 주기(프레임) */
  jitterGolden: 0.61803398875, jitterPeriod: 64,
};
/** GLSL float 글자(정수는 .0 을 붙임). */
const gf = (x: number) => (Number.isInteger(x) ? x.toFixed(1) : String(x));
const countOf = (s: string, a: string) => s.split(a).length - 1;
function grainReplace(src: string, anchor: string, to: string, tag: string): string {
  const n = countOf(src, anchor);
  if (n !== 1) throw new Error('cloudGenus: grain ' + tag + ' anchor count ' + n + ' — ' + anchor.trim().slice(0, 48));
  return src.replace(anchor, () => to);
}

// E3·E3b — patchFlowShader 가 만든 S7 mix 의 첫 인자(takram 문턱 remap)만 바꿈.
export const GRAIN_ERODE_ANCHOR = '  density = mix(remapClamped(density, vec4(1.0 - shape) * shapeAmounts, vec4(1.0)),';
const GRAIN_DECL = 'uniform vec4 coverageFilterWidths;';
const GRAIN_PRIMARY_MEDIA = '    MediaSample media = sampleMedia(weather, position, uv, mipLevel, jitter, sampleCount);';
/** E3(1)·E3b(2). isClouds 가 아니면(그림자 패스) E3b 도 E3 과 같음(화소 발자국은 카메라 광선에만 있음). */
export function injectGrainErode(base: string, mode: 0 | 1 | 2, isClouds: boolean): string {
  if (!mode) return base;
  const K = GRAIN_KNOB;
  const fade = mode === 2 && isClouds;
  const mod = `((shape - ${gf(K.erodeMean)}) / ${gf(K.erodeSd)})`;
  let src = grainReplace(base, GRAIN_ERODE_ANCHOR, [
    `  // RULER-grain E3 erodeCentered: 문턱 remap 대신 d·clamp(1 + e·k·(s − 평균)/SD, 0, 2)(e = 층 shapeAmount — 자르기 전 기댓값 1)${fade ? ', E3b 발자국 페이드' : ''}`,
    fade
      ? `  float gErodeK = ${gf(K.erodeK)} * (1.0 - smoothstep(${gf(K.erodeFadeM[0])}, ${gf(K.erodeFadeM[1])}, gErodeFootM));`
      : null,
    `  density = mix(density * clamp(vec4(1.0) + ${fade ? 'gErodeK' : gf(K.erodeK)} * shapeAmounts * ${mod}, vec4(0.0), vec4(2.0)),`,
  ].filter((l): l is string => l != null).join('\n'), 'erode');
  if (fade) {
    src = grainReplace(src, GRAIN_DECL, GRAIN_DECL + '\nuniform float erodePixelAngle;   // RULER-grain E3b 화소 각(°)\nfloat gErodeFootM = 0.0;', 'erode decl');
    // footM = (rayNearFar.x + rayDistance)·pixelAngle / max(|sinEl|, 0.05) — 1차 표본에서만 갱신(해 행진 동안은 1차 표본 것).
    src = grainReplace(src, GRAIN_PRIMARY_MEDIA, [
      '    gErodeFootM = (rayNearFar.x + rayDistance) * radians(erodePixelAngle) / max(abs(dot(rayDirection, normalize(position))), 0.05);   // RULER-grain E3b',
      GRAIN_PRIMARY_MEDIA,
    ].join('\n'), 'erode footM');
  }
  return src;
}

// E1b — marchClouds 의 세 `rayDistance +=` 자리(층 사이·빈 날씨·구름 안)와 첫 적중.
export const GRAIN_REFINE_INIT = '  float rayDistance = stepSize * jitter * 2.0;';
export const GRAIN_REFINE_GAP = [
  '    if (insideLayerIntervals(height)) {',
  '      stepSize *= perspectiveStepScale;',
  '      rayDistance += mix(stepSize, maxStepSize, min(1.0, mipLevel));',
  '      continue;',
  '    }',
].join('\n');
export const GRAIN_REFINE_EMPTY = [
  '      // Possible improvement: Binary search refinement',
  '      stepSize *= perspectiveStepScale;',
  '      rayDistance += mix(stepSize, maxStepSize, min(1.0, mipLevel));',
  '      continue;',
  '    }',
].join('\n');
export const GRAIN_REFINE_HIT = '    if (media.extinction > minExtinction) {';
export const GRAIN_REFINE_CLOUD = [
  "    // Take a shorter step because we've already hit the clouds.",
  '    stepSize *= perspectiveStepScale;',
  '    rayDistance += stepSize;',
  '  }',
].join('\n');
export function injectGrainRefine(base: string, on: 0 | 1): string {
  if (!on) return base;
  const K = GRAIN_KNOB;
  // 정제 중 한 걸음: h 만큼, 최대 표본 수에 닿거나 적중 표본 자리(되감은 구간 끝)에 닿으면 저장한 stepSize 로 복귀.
  const step = (ind: string, cont: boolean) => [
    `${ind}if (gRefState == 1) {`,
    `${ind}  gRefCount++;`,
    `${ind}  rayDistance += gRefH;`,
    `${ind}  if (gRefCount >= ${K.refineMaxSamples} || rayDistance >= gRefEnd) { gRefState = 2; stepSize = gRefStep; }`,
    cont ? `${ind}  continue;` : null,
    `${ind}}`,
  ].filter((l): l is string => l != null);
  let src = grainReplace(base, GRAIN_REFINE_INIT, [
    GRAIN_REFINE_INIT,
    '  // RULER-grain E1b refineOnHit: 직전 증분 Δ(층 사이·빈 날씨·구름 안 세 증분 자리에서 저장, 첫 표본이면 rayNearFar.x 에서 그 표본까지)·정제 상태(0 아직, 1 정제 중, 2 끝 — 광선당 한 번).',
    '  float gRefInc = rayDistance;',
    '  int gRefState = 0;',
    '  int gRefCount = 0;',
    '  float gRefH = 0.0;',
    '  float gRefEnd = 0.0;',
    '  float gRefStep = 0.0;',
  ].join('\n'), 'refine init');
  src = grainReplace(src, GRAIN_REFINE_GAP, [
    '    if (insideLayerIntervals(height)) {',
    ...step('      ', true),
    '      stepSize *= perspectiveStepScale;',
    '      gRefInc = mix(stepSize, maxStepSize, min(1.0, mipLevel));',
    '      rayDistance += gRefInc;',
    '      continue;',
    '    }',
  ].join('\n'), 'refine gap');
  src = grainReplace(src, GRAIN_REFINE_EMPTY, [
    '      // Possible improvement: Binary search refinement',
    ...step('      ', true),
    '      stepSize *= perspectiveStepScale;',
    '      gRefInc = mix(stepSize, maxStepSize, min(1.0, mipLevel));',
    '      rayDistance += gRefInc;',
    '      continue;',
    '    }',
  ].join('\n'), 'refine empty');
  src = grainReplace(src, GRAIN_REFINE_HIT, [
    '    if (gRefState == 0 && media.extinction > minExtinction) {',
    '      // RULER-grain E1b: 첫 적중 표본은 적분하지 않고 Δ 만큼 되감아 h = max(50 m, Δ/8) 로 다시 걸음(첫 표본 h·jitter, 정제 표본은 반복 상한에 셈).',
    '      gRefState = 1;',
    '      gRefCount = 0;',
    `      gRefH = max(${gf(K.refineMinStepM)}, gRefInc / ${gf(K.refineMaxSamples)});`,
    '      gRefEnd = rayDistance;',
    '      gRefStep = stepSize;',
    '      stepSize = gRefH;',
    '      rayDistance = rayDistance - gRefInc + gRefH * jitter;',
    '      if (rayDistance >= gRefEnd) { gRefState = 2; stepSize = gRefStep; }',
    '      continue;',
    '    }',
    GRAIN_REFINE_HIT,
  ].join('\n'), 'refine hit');
  src = grainReplace(src, GRAIN_REFINE_CLOUD, [
    "    // Take a shorter step because we've already hit the clouds.",
    ...step('    ', false).slice(0, -1),
    '    } else {',
    '      stepSize *= perspectiveStepScale;',
    '      gRefInc = stepSize;',
    '      rayDistance += gRefInc;',
    '    }',
    '  }',
  ].join('\n'), 'refine cloud');
  return src;
}

// E2b — 해 쪽 행진 i ≥ 1 표본의 모양 fetch 를 상수로(첫 표본은 그대로). 비용 변형 앵커(모양 fetch 줄)는 글자 그대로 한 번 남김.
export const GRAIN_SUN_SHAPE = '  float shape = texture(shapeTexture, shapePosition).r;';
export const GRAIN_SUN_SAMPLE = [
  '    WeatherSample weather = sampleWeather(uv, height, mipLevel);',
  '    MediaSample media = sampleMedia(weather, position, uv, mipLevel, jitter);',
  '    opticalDepth += media.extinction * stepSize;',
].join('\n');
export const GRAIN_SUN_END = '    stepSize *= secondaryStepScale;\n  }\n  return opticalDepth;';
const TAKRAM_SUN_LOOP = '  for (int i = 0; i < iterationCount; ++i) {';
/**
 * Adreno takramSun 경량화(2026-12-01): marchOpticalDepth 안에서 무거운 sampleMedia(3D 모양·결·카빙·billow) 대신
 * 날씨 밀도 × 층 단면만 읽고, gLite 로 sampleWeather 의 결 비틀기·세포·가장자리 fBm 도 건너뛰며, τ > 24 조기 종료.
 */
export function injectTakramSunLite(base: string): string {
  const hasLite = base.includes('float gLite = 0.0;');
  let src = grainReplace(base, TAKRAM_SUN_LOOP, [
    ...(hasLite ? ['  gLite = 1.0;'] : []),
    '  genusEvalUpperLayers(rayOrigin, sunDirection, mipLevel, gLastUpperSunOd, gLastUpperZenTau);',
    '  opticalDepth += gLastUpperSunOd;',
    TAKRAM_SUN_LOOP,
    `    if (opticalDepth > ${TAKRAM_LITE_EARLY_TAU.toFixed(1)}) break;`,
  ].join('\n'), 'takramSunLite loop');
  src = grainReplace(src, GRAIN_SUN_SAMPLE, [
    '    WeatherSample weather = sampleWeather(uv, height, mipLevel);',
    '    vec4 gSunLd = getLayerDensity(weather.heightFraction);',
    // 2026-12-03 파동 덱(레인 0): 정식 sampleMedia 는 density.x = wq / getLayerDensity 로 층 단면을 지우고 파동 단면(wprof)을 씀.
    //   가벼운 길이 층 단면을 그대로 곱하면 물리 밀도(단열 단면 — 밑에서 거의 0)일 때 해 쪽 τ 를 크게 줄여 흐린 덱 속이 해빛을 받아 해 쪽 하늘이 번졌음(폰 수원 12-03).
    //   속(wc ≈ 1)의 파동 단면으로 같은 모형을 씀(텍스처 읽기 없음).
    '#ifdef WAVE_FIELD',
    '    if (waveOn > 0.5) {',
    '      float gWz = mix(minLayerHeights.x, maxLayerHeights.x, clamp(weather.heightFraction.x, 0.0, 1.0));',
    '      float gWfb = clamp((gWz - waveBox.y) / max(waveBox.z, 1.0), 0.0, 1.0);',
    '      gSunLd.x = 0.25 + 0.75 * pow(gWfb, 0.6667);',
    '    }',
    '#endif',
    '    vec4 gSunDl = saturate(weather.density * densityScales * gSunLd);',
    '    opticalDepth += (gSunDl.x + gSunDl.y + gSunDl.z + gSunDl.w) * (absorptionCoefficient + scatteringCoefficient) * stepSize;',
  ].join('\n'), 'takramSunLite sample');
  if (hasLite) {
    src = grainReplace(src, GRAIN_SUN_END, '    stepSize *= secondaryStepScale;\n  }\n  gLite = 0.0;\n  return opticalDepth;', 'takramSunLite end');
  }
  return src;
}
export function setTakramSunLite(mat: PatchableMaterial, on: boolean): void {
  const v = variantOf(mat);
  if (v.takramSunLite === on) return;
  v.takramSunLite = on;
  refreshVariant(mat);
}
export function injectGrainSunLowpass(base: string, on: 0 | 1): string {
  if (!on) return base;
  let src = grainReplace(base, GRAIN_DECL, GRAIN_DECL + '\nint gSunLowpass = 0;   // RULER-grain E2b 표지(marchOpticalDepth i ≥ 1)', 'sunLowpass decl');
  src = grainReplace(src, GRAIN_SUN_SHAPE, [
    `  float gShapeLp = ${gf(GRAIN_KNOB.sunLowpassShape)};   // RULER-grain E2b: 해 행진 i ≥ 1 표본은 모양 텍스처를 읽지 않음`,
    '  if (gSunLowpass == 0) {',
    GRAIN_SUN_SHAPE,
    '  gShapeLp = shape;',
    '  }',
    '  float shape = gShapeLp;',
  ].join('\n'), 'sunLowpass shape');
  src = grainReplace(src, GRAIN_SUN_SAMPLE, [
    '    WeatherSample weather = sampleWeather(uv, height, mipLevel);',
    '    gSunLowpass = i >= 1 ? 1 : 0;   // RULER-grain E2b',
    '    MediaSample media = sampleMedia(weather, position, uv, mipLevel, jitter);',
    '    opticalDepth += media.extinction * stepSize;',
  ].join('\n'), 'sunLowpass sample');
  src = grainReplace(src, GRAIN_SUN_END, '    stepSize *= secondaryStepScale;\n  }\n  gSunLowpass = 0;   // RULER-grain E2b 표지 되돌림\n  return opticalDepth;', 'sunLowpass end');
  return src;
}

// E4 — 1차 행진 지터만(그림자 패스 getSTBN 은 백색 그대로).
export const GRAIN_JITTER_ANCHOR = '  float stbn = getSTBN();';
export function injectGrainJitter(base: string, on: 0 | 1): string {
  if (!on) return base;
  return grainReplace(base, GRAIN_JITTER_ANCHOR,
    `  float stbn = fract(interleavedGradientNoise(gl_FragCoord.xy) + ${GRAIN_KNOB.jitterGolden} * float(frame % ${GRAIN_KNOB.jitterPeriod}));   // RULER-grain E4`, 'jitter');
}

/**
 * §179 T_sun 글자를 넣고 뺍니다(구름 패스 재질만 — 그림자 패스에는 아무것도 하지 않음). cfg null = 원문 그대로·균일변수 지움.
 * 해 고도 조건(해 ≤ shadowMinSunDeg)·옵션 점검은 부르는 쪽(volumetricScene.ts applyTsun) 몫.
 */
export function setTsunShader(mat: PatchableMaterial, cfg: TsunShaderConfig | null): void {
  const v = variantOf(mat);
  // §179 WP6·WP8: REF(ref 1·2)·D-1 진단(debug 1)도 글자 설정 — 셋 중 하나라도 바뀌면 다시 넣음.
  const same = (v.tsun === null && cfg === null) || (!!v.tsun && !!cfg && v.tsun.arch === cfg.arch && (v.tsun.ref ?? 0) === (cfg.ref ?? 0) && (v.tsun.debug ?? 0) === (cfg.debug ?? 0));
  if (same) return;
  v.tsun = cfg ? { arch: !!cfg.arch, ...(cfg.ref ? { ref: cfg.ref } : {}), ...(cfg.debug ? { debug: cfg.debug } : {}) } : null;
  refreshVariant(mat);
}
/** §179 T_sun 균일변수 값(아틀라스·아치 무게)을 바꿉니다 — 글자가 들어가 있으면 곧바로, 아니면 다음에 넣을 때 씀. 글자는 바꾸지 않음. */
export function setTsunUniforms(mat: PatchableMaterial, values: TsunUniformValues): void {
  const v = variantOf(mat);
  v.tsunValues = values;
  for (const k of Object.keys(values)) if (mat.uniforms[k]) mat.uniforms[k].value = values[k];
}

/**
 * §178 조명 결함 고침(lightingFix.ts)을 켜고 끕니다(재질마다, 구름 패스만 — 그림자 패스는 대기 함수가 없어 아무것도 안 함).
 * 끄면 삽입 전 원문(base) 그대로.
 */
export function setLightingFix(mat: PatchableMaterial, flags: LightingFixFlags): void {
  const v = variantOf(mat);
  v.lighting = { clampInscatter: !!flags.clampInscatter, irradianceLogMu: !!flags.irradianceLogMu };
  refreshVariant(mat);
}

/**
 * 손잡이 켜기·끄기(재질마다). 구름 패스 전용 손잡이는 그림자 패스에서 아무것도 하지 않습니다. erodePixelAngleDeg 는 E3b 균일변수 값(°, null = 기기 0.0566°).
 * 끄면(GRAIN_KNOBS_OFF) 삽입 전 원문·균일변수 목록으로 되돌립니다.
 */
export function setGrainKnobs(mat: PatchableMaterial, knobs: GrainKnobs, erodePixelAngleDeg: number | null = null): void {
  // 화소 각은 null(기기 0.0566°) 또는 유한한 양수만 — NaN·음수가 균일변수로 조용히 들어가지 않게.
  if (erodePixelAngleDeg != null && !(typeof erodePixelAngleDeg === 'number' && Number.isFinite(erodePixelAngleDeg) && erodePixelAngleDeg > 0)) {
    throw new Error('cloudGenus: erodePixelAngleDeg must be null or a finite number > 0, got ' + erodePixelAngleDeg);
  }
  const v = variantOf(mat);
  v.refine = knobs.refine; v.sunLowpass = knobs.sunLowpass; v.erode = knobs.erode; v.jitter = knobs.jitter;
  refreshVariant(mat);
  if (mat.uniforms.erodePixelAngle) mat.uniforms.erodePixelAngle.value = erodePixelAngleDeg ?? GRAIN_KNOB.devicePixelAngleDeg;
}

/**
 * §25 해 쪽 추적(genusMarchSun) 전용 가벼운 날씨 읽기와 일찍 멈추기. 모든 셰이더 패치 **뒤**에 겁니다.
 * 해 쪽 두께가 SUN_MARCH_EARLY_TAU 를 넘으면 남은 걸음을 건너뜀(직사광 e^−24 ≈ 0, 다중 산란 고차 항도 0.5^4·e^−1.5 아래).
 * genusMarchSun 이 걸음마다 부르는 sampleWeather 에서 보이는 모양용 장치(찢긴 결 비틀기 · 생애 두 장 섞기 · 둘째 무늬판 · 세포)를
 * (생애 섞기·둘째 무늬판은 모양 자체를 정하므로 그대로 — 빼면 보이는 구름과 그림자 구름이 달라져 하얀 얼룩이 생김) 전역 플래그 gLite 로 건너뜁니다 — 해까지의 대략적 두께만 필요하기 때문. 1차 행진(보이는 모양)은 그대로.
 */
/**
 * 해 쪽 광학두께 미리 굽기(2026-12-02, "굽기") — 해 쪽 걸음은 해 · 시간이 같으면 카메라가 어디를 보든 같은 값인데 화소 · 표본마다 매 프레임 다시 걸었음
 * (물리 빛 + 맥북 측정: 해 쪽 걸음 8 → 0 이면 구름 렌더 시간이 절반 아래로).
 *
 * 굽는 것: 관측점 둘레 접평면 ±SUN_BAKE_HALF_M 의 (x, y, 높이) 격자마다 해 쪽 광학두께 중 **가까운 SUN_BAKE_LOCAL 걸음을 뺀 나머지**(먼 걸음 + 같은 층 먼 이웃 + 층 간 그림자).
 *   2D 배열 텍스처(층 = 레인 4, 가로 N, 세로 N × S 높이 조각, RGBA16F 의 R) — 구름 셰이더의 `shadowBuffer` 샘플러 자리를 빌려 씀(샘플러 16/16).
 *   그림자 지도 패스가 도는 구성(빛줄기 켬)에서는 쓰지 않음.
 * 읽는 것: 행진 표본마다 **가까운 걸음만 정확히**(자기 그늘의 세부) + 굽은 값 쌍선형 읽기(주 레인의 두 높이 조각 사이 보간).
 * 굽는 법: 같은 구름 패스 재질을 풀스크린으로 한 번 더 그림(genusBakeMode 1) — 날씨 · 밀도 코드가 한 벌이라 어긋나지 않음.
 * 가운데 걸음 위치는 `genusBakeMarch` 가 정함(원래 genusMarchSun 과 같은 기하급수 배치 · 같은 먼 이웃 · 층 간 항).
 */
export const SUN_BAKE_N = 256;
export const SUN_BAKE_S = 3;
export const SUN_BAKE_HALF_M = 64000;
export const SUN_BAKE_STEPS = 8;
export const SUN_BAKE_LOCAL = 2;

export function patchSunBake(mat: PatchableMaterial): void {
  let src = mat.fragmentShader;
  const decl = 'uniform vec4 coverageFilterWidths;';
  const sunLine = '      vec3 radiance = sunIrradiance * approximateMultipleScattering(opticalDepth, cosTheta);';
  const mc = 'vec4 marchClouds(';
  const mainA = 'void main() {';
  const genusCall = '      if (genusSunTopN > 0.5) opticalDepth = genusMarchSun(position, sunDirection, int(genusSunTopN), mipLevel, jitter, sunRayDistance);\n';
  const bsmIf = '      if (height < shadowTopHeight && genusSunTopN < 0.5) {';
  const takramCall = [
    '      float opticalDepth = marchOpticalDepth(',
    '        position,',
    '        sunDirection,',
    '        maxIterationCountToSun,',
    '        mipLevel,',
    '        jitter,',
    '        sunRayDistance',
    '      );',
  ].join('\n');
  for (const a of [decl, sunLine, mc, mainA, 'float gLite = 0.0;', 'vec2 getGlobeUv(const vec3 position) {', genusCall, bsmIf, takramCall]) {
    if (!src.includes(a)) throw new Error('sunBake: anchor missing — ' + a.slice(0, 50));
  }
  src = src.replace(decl, decl + '\n' + [
    'uniform float genusBakeMode;', 'uniform float genusBakeOn;', 'uniform float genusBakeLane;',
    'uniform vec4 genusBakeGeom;   // x 반폭(m), y N, z S, w 걸음 수 n',
    'uniform vec4 genusBakeCfg;    // x 가까운 정확 걸음 수',
  ].join('\n'));
  // 같은 배치(첫 걸음 ≤ 40 m, 기하급수)의 걸음 설정 — 두 함수가 같은 앞부분을 씀(출력 매개변수 없이 복사: 폰 컴파일러 안전).
  const prelude = (extraTop: boolean) => [
    '  float h0 = length(ro) - bottomRadius;',
    '  float mu = max(dot(normalize(ro), rd), 0.03);',
    '  float dTop = clamp((maxHeight - h0) / mu, 50.0, genusSunMaxM);',
    '  vec4 gActL = genusOn * step(vec4(0.05), densityScales * max(maxLayerHeights - minLayerHeights, vec4(0.0)));',
    '  vec4 gInL = gActL * step(minLayerHeights - vec4(120.0), vec4(h0)) * step(vec4(h0), maxLayerHeights + vec4(60.0));',
    '  float gLocalTop = max(max(maxLayerHeights.x * gInL.x, maxLayerHeights.y * gInL.y), max(maxLayerHeights.z * gInL.z, maxLayerHeights.w * gInL.w));',
    '  float gActTop = max(max(maxLayerHeights.x * gActL.x, maxLayerHeights.y * gActL.y), max(maxLayerHeights.z * gActL.z, maxLayerHeights.w * gActL.w));',
    '  float gTargetTop = gLocalTop > h0 + 15.0 ? gLocalTop : gActTop;',
    ...(extraTop ? ['  float dTopRaw = gTargetTop > h0 + 15.0 ? (gTargetTop - h0) / max(mu, 0.045) : dTop;'] : []),
    '  if (gTargetTop > h0 + 15.0) dTop = clamp((gTargetTop - h0) / max(mu, 0.16), 50.0, min(genusSunMaxM, 4200.0));',
    `  float s = max(1.6, pow(dTop / ${SUN_MARCH_FIRST_MAX_M.toFixed(1)}, 1.0 / float(max(n - 1, 1))));`,
    '  float step0 = dTop * (s - 1.0) / (pow(s, float(n)) - 1.0);',
    '  float stepSize = step0;',
    '  float d = step0 * jitter;',
    '  float od = 0.0;',
    '  gLite = 1.0;',
  ];
  const loop = (cond: string) => [
    '  for (int i = 0; i < 24; ++i) {',
    '    if (i >= n) break;',
    `    if (${cond}) {`,
    '      vec3 p = d * rd + ro;',
    '      vec2 uv = getGlobeUv(p);',
    '      float h = length(p) - bottomRadius;',
    '      WeatherSample w = sampleWeather(uv, h, mipLevel);',
    '      MediaSample m = sampleMedia(w, p, uv, mipLevel, jitter);',
    '      od += m.extinction * stepSize;',
    '    }',
    '    d += stepSize;',
    '    stepSize *= s;',
    '  }',
  ];
  const fns = [
    // 가까운 kTo 걸음(표본마다, 정확).
    'float genusBakeNear(const vec3 ro, const vec3 rd, const int n, const int kTo, const float mipLevel, const float jitter) {',
    ...prelude(false),
    ...loop('i < kTo'),
    '  gLite = 0.0;',
    '  return od;',
    '}',
    // 나머지 걸음(kFrom 부터) + 같은 층 먼 이웃 + 층 간 그림자(굽기 패스에서만).
    'float genusBakeFar(const vec3 ro, const vec3 rd, const int n, const int kFrom, const float mipLevel, const float jitter) {',
    ...prelude(true),
    ...loop('i >= kFrom'),
    '  if (dTopRaw > 4350.0 && od < 18.0) {',
    '    float dFarMax = min(dTopRaw, min(genusSunMaxM, 18000.0));',
    '    if (dFarMax > 4400.0) {',
    '      float spanFar = (dFarMax - 4200.0) * 0.42;',
    '      for (int j = 0; j < 2; ++j) {',
    '        float dN = mix(4200.0, dFarMax, j == 0 ? 0.42 : 0.80);',
    '        vec3 pN = ro + rd * dN;',
    '        float hN = length(pN) - bottomRadius;',
    '        if (hN <= gTargetTop + 80.0) {',
    '          WeatherSample wN = sampleWeather(getGlobeUv(pN), hN, mipLevel + 0.75);',
    '          vec4 dlN = saturate(wN.density * densityScales * getLayerDensity(wN.heightFraction));',
    '          od += (dlN.x + dlN.y + dlN.z + dlN.w) * (absorptionCoefficient + scatteringCoefficient) * spanFar;',
    '        }',
    '      }',
    '    }',
    '  }',
    '  float gRefTop = gLocalTop > h0 + 15.0 ? gLocalTop : h0 + 120.0;',
    '  vec4 gUpMask = gActL * step(vec4(gRefTop + 80.0), minLayerHeights);',
    '  if (dot(gUpMask, vec4(1.0)) > 0.5 && od < 22.0) {',
    '    float muUp = max(mu, 0.045);',
    '    for (int k = 0; k < 4; ++k) {',
    '      float mK = k == 0 ? gUpMask.x : k == 1 ? gUpMask.y : k == 2 ? gUpMask.z : gUpMask.w;',
    '      if (mK > 0.5) {',
    '        float minH = k == 0 ? minLayerHeights.x : k == 1 ? minLayerHeights.y : k == 2 ? minLayerHeights.z : minLayerHeights.w;',
    '        float maxH = k == 0 ? maxLayerHeights.x : k == 1 ? maxLayerHeights.y : k == 2 ? maxLayerHeights.z : maxLayerHeights.w;',
    '        float hMid = 0.5 * (minH + maxH);',
    '        float dUp = clamp((hMid - h0) / muUp, 80.0, 55000.0);',
    '        vec3 pUp = ro + rd * dUp;',
    '        WeatherSample wUp = sampleWeather(getGlobeUv(pUp), hMid, mipLevel + 0.85);',
    '        float dK = k == 0 ? wUp.density.x : k == 1 ? wUp.density.y : k == 2 ? wUp.density.z : wUp.density.w;',
    '        if (dK > 0.005) {',
    '          float dsK = k == 0 ? densityScales.x : k == 1 ? densityScales.y : k == 2 ? densityScales.z : densityScales.w;',
    '          vec4 profV = getLayerDensity(vec4(0.5));',
    '          float prK = k == 0 ? profV.x : k == 1 ? profV.y : k == 2 ? profV.z : profV.w;',
    '          float slantLen = min((maxH - minH) / max(muUp, 0.14), (maxH - minH) * 5.0);',
    '          od += dK * dsK * prK * (absorptionCoefficient + scatteringCoefficient) * slantLen * 0.82;',
    '        }',
    '      }',
    '    }',
    '  }',
    '  gLite = 0.0;',
    '  return od;',
    '}',
    'float genusBakePick(const vec4 v, const float lane) {',
    '  return lane < 0.5 ? v.x : lane < 1.5 ? v.y : lane < 2.5 ? v.z : v.w;',
    '}',
    // 굽기 패스의 main: 화소 = (x 텍셀, 높이 조각 × N + y 텍셀), 층(레이어) = 레인(genusBakeLane).
    'void genusBakeMain() {',
    '  float W = genusBakeGeom.y;',
    '  float S = genusBakeGeom.z;',
    '  float ix = floor(gl_FragCoord.x);',
    '  float iy = floor(gl_FragCoord.y);',
    '  float kk = floor(iy / W);',
    '  float yIn = iy - kk * W;',
    '  float lane = genusBakeLane;',
    '  float hf = (kk + 0.5) / S;',
    '  float minH = genusBakePick(minLayerHeights, lane);',
    '  float maxH = genusBakePick(maxLayerHeights, lane);',
    '  float ds = genusBakePick(densityScales, lane);',
    '  float on = genusBakePick(genusOn, lane) * step(0.05, ds * max(maxH - minH, 0.0)) * step(0.5, genusPlanar);',
    '  float od = 0.0;',
    '  if (on > 0.5) {',
    '    float h = minH + hf * (maxH - minH);',
    '    vec2 xy = ((vec2(ix, yIn) + 0.5) / W * 2.0 - 1.0) * genusBakeGeom.x;',
    '    vec3 p0 = genusOrigin + genusEast * xy.x + genusNorth * xy.y;',
    '    vec3 p = normalize(p0) * (bottomRadius + h);',
    '    od = genusBakeFar(p, sunDirection, int(genusBakeGeom.w), int(genusBakeCfg.x), 1.0, 0.5);',
    '  }',
    '  outputColor = vec4(od, 0.0, 0.0, 1.0);',
    '  outputDepthVelocity = vec3(0.0);',
    '  #ifdef SHADOW_LENGTH',
    '  outputShadowLength = 0.0;',
    '  #endif',
    '}',
    // 표본: 가까운 정확 걸음 + (굽기가 있으면) 굽은 값. 굽은 값은 shadowBuffer 샘플러를 빌려 읽음(구름 셰이더 샘플러 16/16).
    'float genusBakedOD(const vec3 p, const WeatherSample weather, const MediaSample media, const float mipLevel, const float jitter) {',
    '  float od = genusBakeNear(p, sunDirection, int(genusBakeGeom.w), int(genusBakeCfg.x), mipLevel, jitter);',
    '  genusEvalUpperLayers(p, sunDirection, mipLevel, gLastUpperSunOd, gLastUpperZenTau);',
    '  if (genusBakeOn < 0.5) return od + gLastUpperSunOd;',
    '  vec4 wt = media.weight;',
    '  float lane = 0.0;',
    '  float wBest = wt.x;',
    '  if (wt.y > wBest) { lane = 1.0; wBest = wt.y; }',
    '  if (wt.z > wBest) { lane = 2.0; wBest = wt.z; }',
    '  if (wt.w > wBest) { lane = 3.0; wBest = wt.w; }',
    '  float hf = genusBakePick(weather.heightFraction, lane);',
    '  float W = genusBakeGeom.y;',
    '  float S = genusBakeGeom.z;',
    '  vec3 dd = p - genusOrigin;',
    '  vec2 uvB = vec2(dot(dd, genusEast), dot(dd, genusNorth)) / (2.0 * genusBakeGeom.x) + 0.5;',
    '  uvB = clamp(uvB, vec2(0.5 / W), vec2(1.0 - 0.5 / W));',
    '  float kf = clamp(hf * S - 0.5, 0.0, S - 1.0);',
    '  float k0 = floor(kf);',
    '  float k1 = min(k0 + 1.0, S - 1.0);',
    '  float tk = kf - k0;',
    '  float r0 = texture(shadowBuffer, vec3(uvB.x, (k0 + uvB.y) / S, lane)).r;',
    '  float r1 = texture(shadowBuffer, vec3(uvB.x, (k1 + uvB.y) / S, lane)).r;',
    '  return max(od + mix(r0, r1, tk), od + gLastUpperSunOd);',
    '}',
  ].join('\n');
  src = src.replace(mc, fns + '\n' + mc);
  // 옛 해 쪽 걸음(genusMarchSun · takram marchOpticalDepth)과 그림자 지도 읽기를 셰이더에서 뺌 — 컴파일 크기 · 레지스터 절약(굽기를 켠 셰이더는 이 길만 씀).
  src = src.replace(genusCall, '');
  src = src.replace(takramCall, '      float opticalDepth = 0.0;');
  src = src.replace(bsmIf, '      if (false) {');
  src = src.replace(sunLine, '      opticalDepth = genusBakedOD(position, weather, media, mipLevel, jitter);\n' + sunLine);
  src = src.replace(mainA, 'void main() {\n  if (genusBakeMode > 0.5) { genusBakeMain(); return; }');
  mat.fragmentShader = src;
  mat.uniforms.genusBakeMode = { value: 0 };
  mat.uniforms.genusBakeOn = { value: 0 };
  mat.uniforms.genusBakeLane = { value: 0 };
  mat.uniforms.genusBakeGeom = { value: new Vector4(SUN_BAKE_HALF_M, SUN_BAKE_N, SUN_BAKE_S, SUN_BAKE_STEPS) };
  mat.uniforms.genusBakeCfg = { value: new Vector4(SUN_BAKE_LOCAL, 0, 0, 0) };
  mat.needsUpdate = true;
}

/**
 * 진단(2026-11-30): 폰 Adreno 840 에서 genusMarchSun 이 해 쪽 두께를 거의 0 으로 돌려줌(맥북에서 걸음 0 과 같은 하얀 구름).
 *  0 지금 판 · 1 루프 상한을 n 으로(`for (i < n)`, break 는 두께 조건만) · 2 전역 gLite 안 씀(가벼운 읽기 끔) ·
 *  3 해 쪽 걸음마다 sampleMedia(모양 · 잔무늬 잡음 전체) 대신 날씨 밀도 × 층 단면만 — 중첩 루프 안에 큰 함수를 다시 펼치지 않음(Adreno 한계 의심).
 */
export type SunMarchVariant = 0 | 1 | 2 | 3 | 4;
export function patchSunMarchLite(mat: PatchableMaterial, variant: SunMarchVariant = 0): void {
  let src = mat.fragmentShader;
  const rep = (a: string, b: string, all = false) => {
    if (!src.includes(a)) throw new Error('sunMarchLite: anchor missing — ' + a.slice(0, 60));
    src = all ? src.split(a).join(b) : src.replace(a, b);
  };
  rep('uniform vec4 coverageFilterWidths;', 'uniform vec4 coverageFilterWidths;\nfloat gLite = 0.0;');
  rep('  float gWispFade0 = 1.0 - smoothstep(3500.0, 15000.0, gFoot0);', '  float gWispFade0 = (1.0 - smoothstep(3500.0, 15000.0, gFoot0)) * (1.0 - gLite);');
  if (src.includes('  if (dot(cellAmp, vec4(1.0)) > 0.0) {')) rep('  if (dot(cellAmp, vec4(1.0)) > 0.0) {', '  if (dot(cellAmp, vec4(1.0)) > 0.0 && gLite < 0.5) {');
  // 해 쪽 추적(gLite)에서는 가장자리 fBm(걸음당 최대 8회 fetch)도 건너뜀 — 보이는 외곽(1차 행진)은 그대로.
  if (src.includes('  if (edgeRough > 0.0 && dot(localWeather, vec4(1.0)) > 0.0) {')) rep('  if (edgeRough > 0.0 && dot(localWeather, vec4(1.0)) > 0.0) {', '  if (edgeRough > 0.0 && gLite < 0.5 && dot(localWeather, vec4(1.0)) > 0.0) {');
  if (src.includes('float genusMarchSun(')) {
    if (variant === 1) rep('  for (int i = 0; i < 64; ++i) {\n    if (i >= n) break;', `  gLite = 1.0;\n  for (int i = 0; i < n; ++i) {\n    if (od > ${SUN_MARCH_EARLY_TAU.toFixed(1)}) break;`);
    else if (variant === 2) rep('  for (int i = 0; i < 64; ++i) {\n    if (i >= n) break;', `  for (int i = 0; i < 64; ++i) {\n    if (i >= n || od > ${SUN_MARCH_EARLY_TAU.toFixed(1)}) break;`);
    else rep('  for (int i = 0; i < 64; ++i) {\n    if (i >= n) break;', `  gLite = 1.0;\n  for (int i = 0; i < 64; ++i) {\n    if (i >= n || od > ${SUN_MARCH_EARLY_TAU.toFixed(1)}) break;`);
    if (variant === 3) rep('    MediaSample m = sampleMedia(w, p, uv, mipLevel, jitter);\n    od += m.extinction * stepSize;',
      '    vec4 gDl = saturate(w.density * densityScales * getLayerDensity(w.heightFraction));\n    od += (gDl.x + gDl.y + gDl.z + gDl.w) * (absorptionCoefficient + scatteringCoefficient) * stepSize;');
    // 4: 기하급수 걸음(pow) 대신 고른 걸음 dTop / n.
    if (variant === 4) { rep('  float s = max(1.6, pow(', '  float s = 1.0; float gUnusedS = max(1.6, pow('); rep('  float step0 = dTop * (s - 1.0) / (pow(s, float(n)) - 1.0);', '  float step0 = dTop / float(max(n, 1));'); }
    if (variant !== 2) rep('  return od;\n}\nvec4 marchClouds(', '  gLite = 0.0;\n  return od;\n}\nvec4 marchClouds(');
  }
  mat.fragmentShader = src;
  mat.needsUpdate = true;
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
  if (!nb.isNativeBakeAvailable()) return '네이티브 모듈 없음';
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
