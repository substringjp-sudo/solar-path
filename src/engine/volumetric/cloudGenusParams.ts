/** cloudGenus.ts 분할 조각 — 계산 그대로, 파일만 나눔. */
import { FLOW_DEFAULTS, GENUS_FLOW, camCellOffset, type FlowLayerParams, type FlowSceneParams } from './cloudFlow';
import type { Skeleton } from './cloudSkeleton';
import type { MorphParams } from './cloudMorph';


/**
 * 종류 기호(§126): cu 적운 · cg 웅대적운 · cb 적란운 탑 · cbanvil 적란운 모루(별도 층) · sc 층적운 · st 층운 ·
 * ns 난층운 · ac 고적운 · as 고층운 · ci 권운 · cs 권층운.
 */
import type { GenusKey } from './cloudGenusKey';
export type { GenusKey };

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
   * 햇빛 확산 투과(§126.6). legacy 은 구름 속 빛이 '해 쪽 행진 + 하늘빛'뿐이라 두꺼운 층 밑면이 하늘빛 색(푸른 회색)이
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
  /** §141 legacy 세로 밀도 단면의 밑면 값(constantTerm; 선형항 = 1 − 이 값). 기본 0.25(legacy) — 밑면 밀도가 꼭대기의 ¼ 이라 모양 잡음에 깎여 '버섯 줄기'가 됨. */
  profileBase?: number;
  /** 대기 안정도 기반 난류 지수 (0 = 강한 안정 성층·잔잔함, 0.5 = 중립 혼합, 1 = 강한 대류·전단·돌풍 난류) */
  turbulence?: number;
  /** 중력파/파상운 결맞음 지수 (0 = 비조직적 등방 난류, 1 = 안정 성층 + 적정 연직 시어에서 국지 파상운 발현) */
  waveCoherence?: number;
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
  // 고층운: 중층의 반투명·흐릿한 회백색 베일 판. 비구름(ns)처럼 검고 꽉 차지 않고 햇빛이 젖빛유리처럼 배어 나옴.
  as: { mode: 1, height: 1500, base: 0, top: 4, edge: 3, ao: 0.7, domePow: 1, densityScale: 0.075, shapeAmount: 0.3, shapeDetailAmount: 0.2, topQuantile: 0.8 },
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
export const fp = <K extends keyof FlowLayerParams>(L: GenusLayer, k: K): number | undefined => (L.opts?.[k] ?? GENUS_FLOW[L.genus]?.[k]) as number | undefined;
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

export const param = <K extends keyof GenusParams>(L: GenusLayer, k: K): GenusParams[K] => (L.opts?.[k] ?? GENUS[L.genus][k]) as GenusParams[K];

