/**
 * cloudFlowShader.ts — 흐름 구름 모형의 **셰이더 쪽**(문서 §130, 설계 §3). CPU 쪽 모형은 cloudFlow.ts.
 *
 * patchGenusShader(§124) **직후**에 구름 패스·그림자 패스 둘 다에 겁니다(둘 다 같은 clouds.glsl 을 품으므로 1차 행진·
 * 해 쪽 행진·층 그림자 지도가 자동으로 같은 밀도를 봅니다). 모든 변경은 `mix(이전, 새것, genusFlow)` 꼴이라 레인이 0 이면
 * 화소 단위로 이전과 같고, 층별 fetch(`genusUvOn`)가 0 이면 legacy 의 단일 fetch 그대로입니다.
 *
 *  S2 mode 2 "LWP 돔": d 를 기둥 꼭대기 높이가 아니라 **정규화 응결량**으로 읽어 꼭대기 hf_top = d^(1/top)(top 2 → √d).
 *     단열 구름 LWP = ½Γh² 이므로 깊이 ∝ √LWP. 얇은 가장자리가 1~2km 폭으로 넓어져 "폭 ≈ 높이" 탑이 사라집니다.
 *  S3 연속 밀도: gDensity ×= d^densPow(0.5, 평균 액수 ∝ √LWP) — 밀도가 1/edge 폭의 계단이 아니라 d 에 연속.
 *     1/512 텍셀 절벽(step)도 smoothstep(0, 2/255) 으로.
 *  S4 층별 fetch(C3): 층마다 바람 드리프트·전단 기울임만큼 uv 를 밀어 읽습니다(채널 4개 = fetch 4번).
 *  S6 하늘빛 가림의 깊이를 "기둥 높이" 대신 **광학두께 대리값**(밀도 × 꼭대기까지 거리 × 소광 / τref)으로 — 두꺼운 핵이
 *     어두워지고 키만 큰 얇은 기둥은 밝게 남습니다.
 *  S7 모양 잡음 침식을 legacy 의 이진 remap 대신 **평균 보존 곱**(1 + erode·(2·shape − 1))으로, 화소 발자국(150~600m)에서
 *     페이드 — 60~400m Worley 가 멀리서 1~3px 반점(알갱이)으로 깨지는 것을 막습니다. 잔모양(SHAPE_DETAIL)도 같은 꼴.
 *
 * 기준 문자열이 없으면(legacy 판이 바뀜) throw — 조용히 틀리지 않게(§124 규칙).
 */
import { Vector4 } from 'three';
import type { GenusLayer } from './cloudGenus';
import type { GenusKey } from './cloudGenusParams';
import { GENUS_FLOW, type FlowLayerParams } from './cloudFlow';

type PatchableMaterial = { fragmentShader: string; uniforms: Record<string, { value: unknown }>; needsUpdate: boolean };

/** 흐름 손잡이 — 층 opts 가 우선, 없으면 종류별 GENUS_FLOW, 그것도 없으면 기본값. */
export function flowParam<K extends keyof FlowLayerParams>(L: GenusLayer, k: K, fallback: number): number {
  const o = L.opts as Partial<FlowLayerParams> | undefined;
  const v = o?.[k] ?? GENUS_FLOW[L.genus]?.[k];
  return (v ?? fallback) as number;
}

/** 이 층이 흐름 모형으로 그려지는가(opts.flow > 0 또는 종류 기본값). */
function layerHasFlow(L: GenusLayer | null): boolean {
  return !!L && flowParam(L, 'flow', 0) > 0;
}

/** 전단 단위벡터(동, 북) — shearU/V 는 km/h. 없으면 0. */
function shearUnit(L: GenusLayer): [number, number] {
  const su = flowParam(L, 'shearU', 0), sv = flowParam(L, 'shearV', 0);
  const m = Math.hypot(su, sv);
  return m > 1e-6 ? [su / m, sv / m] : [0, 0];
}

/**
 * 흐름 레인 — `density`(C2: 연속 밀도·LWP 돔·침식·AO 대리값) 와 `uv`(C3: 층별 드리프트·기울임) 를 따로 켭니다.
 * density 가 켜진 층은 genusMode/genusTop/genusEdge 레인도 흐름값(flowMode/flowTop/flowEdge)으로 덮어씁니다 —
 * setGenusUniforms **다음**에 부르세요.
 */
/**
 * §139 K2 전단 기울기 — 흐름 S4 fetch 레인 재사용(새 셰이더 코드 없음). setFlowUniforms **다음**에: 뼈대(opts.skeleton.tilt = 꼭대기 밀림/두께, 동·북)가 있는
 * 층의 genusTiltU/V 를 채우고 genusUvOn 을 켭니다. uv 이동 = tilt × (높이/타일) 이므로 무차원 tilt 가 그대로 들어가고, 꼭대기가 전단 쪽(+ŝ)으로 기울게
 * 읽는 자리는 −ŝ 쪽(setFlowUniforms 와 같은 부호).
 */
export function setSkeletonTilt(mat: PatchableMaterial, layers: (GenusLayer | null)[], scale = 1): void {
  const tu = [0, 0, 0, 0], tv = [0, 0, 0, 0];
  let any = false;
  layers.forEach((L, i) => {
    const t = (L?.opts as { skeleton?: { tilt?: [number, number] } } | undefined)?.skeleton?.tilt;
    if (t && (t[0] !== 0 || t[1] !== 0)) { tu[i] = -t[0] * scale; tv[i] = -t[1] * scale; any = true; }
  });
  (mat.uniforms.genusTiltU?.value as Vector4 | undefined)?.set(tu[0], tu[1], tu[2], tu[3]);
  (mat.uniforms.genusTiltV?.value as Vector4 | undefined)?.set(tv[0], tv[1], tv[2], tv[3]);
  // 뼈대는 흐름과 함께 쓰지 않으므로 드리프트 0 — setGenusDrift 는 GENUS_FLOW 기본값(cu·sc flow 1)으로 흐름 옵션이 꺼져 있어도 lane 을 채웁니다
  // (genusUvOn 이 0 일 때는 읽히지 않아 무해했음). 이 함수는 setGenusDrift **뒤**에 부릅니다.
  (mat.uniforms.genusDriftU?.value as Vector4 | undefined)?.set(0, 0, 0, 0);
  (mat.uniforms.genusDriftV?.value as Vector4 | undefined)?.set(0, 0, 0, 0);
  if (any && mat.uniforms.genusUvOn) mat.uniforms.genusUvOn.value = 1;
}

export function setFlowUniforms(mat: PatchableMaterial, layers: (GenusLayer | null)[], on: { density: boolean; uv: boolean; macroGrad?: boolean }, tileKm: number): void {
  const lane = (fn: (L: GenusLayer) => number) => [0, 1, 2, 3].map(i => (layers[i] && layerHasFlow(layers[i]) ? fn(layers[i] as GenusLayer) : 0));
  const set = (u: string, v: number[]) => (mat.uniforms[u]?.value as Vector4 | undefined)?.set(v[0], v[1], v[2], v[3]);
  const dens = on.density ? 1 : 0;
  set('genusFlow', lane(() => dens));
  set('genusDensPow', lane(L => flowParam(L, 'densPow', 0.5)));
  set('genusThin', lane(L => flowParam(L, 'thin', 0.7)));
  set('genusTauVar', lane(L => flowParam(L, 'tauVar', 1.6)));
  set('genusErode', lane(L => flowParam(L, 'flowErode', 0.5)));
  set('genusCarve', lane(L => flowParam(L, 'flowCarve', 0)));
  set('genusGrain', lane(L => flowParam(L, 'flowGrain', 1)));
  set('genusWisp', lane(L => flowParam(L, 'flowWisp', 0)));
  set('genusFloor', lane(L => flowParam(L, 'flowFloor', 0)));
  set('genusGrainDir', lane(L => { const u = flowParam(L, 'windU', 0), v = flowParam(L, 'windV', 0); return u === 0 && v === 0 ? 0 : Math.atan2(u, v); }));
  set('genusTauRef', [4, 4, 4, 4]);
  // 거시 상태장 기울기 — §171 on.macroGrad 가 아니면 0(기본 끔; §156 거시 격자가 자리별로 대신함)
  const macroLane = (fn: (L: GenusLayer) => number) => [0, 1, 2, 3].map(i => (on.macroGrad && layers[i] ? fn(layers[i] as GenusLayer) : 0));
  set('genusMacroGradX', macroLane(L => flowParam(L, 'macroGradX', 0)));
  set('genusMacroGradY', macroLane(L => flowParam(L, 'macroGradY', 0)));
  if (mat.uniforms.genusMacroOn) mat.uniforms.genusMacroOn.value = on.macroGrad && layers.some(L => !!L && (flowParam(L, 'macroGradX', 0) !== 0 || flowParam(L, 'macroGradY', 0) !== 0)) ? 1 : 0;
  // 기울임: 높이 1 타일당 uv 이동(타일 단위). 꼭대기가 전단 쪽(+ŝ)으로 기울게 읽는 자리는 −ŝ 쪽.
  const tilt = (L: GenusLayer, c: 0 | 1) => (on.uv ? -flowParam(L, 'flowTilt', 0) * shearUnit(L)[c] : 0);
  set('genusTiltU', lane(L => tilt(L, 0)));
  set('genusTiltV', lane(L => tilt(L, 1)));
  if (mat.uniforms.genusUvOn) mat.uniforms.genusUvOn.value = on.uv && layers.some(layerHasFlow) ? 1 : 0;
  if (mat.uniforms.genusTexelM) mat.uniforms.genusTexelM.value = (tileKm * 1000) / 512;
  if (dens) {
    const over = (u: string, k: 'flowMode' | 'flowTop' | 'flowEdge') => {
      const cur = mat.uniforms[u]?.value as Vector4 | undefined;
      if (!cur) return;
      const v = [cur.x, cur.y, cur.z, cur.w];
      for (let i = 0; i < 4; i++) {
        const L = layers[i];
        if (!L || !layerHasFlow(L)) continue;
        const o = (L.opts as Partial<FlowLayerParams> | undefined)?.[k] ?? GENUS_FLOW[L.genus]?.[k];
        if (o != null) v[i] = o;
      }
      cur.set(v[0], v[1], v[2], v[3]);
    };
    over('genusMode', 'flowMode'); over('genusTop', 'flowTop'); over('genusEdge', 'flowEdge');
  }
}

/**
 * 층별 바람 드리프트(C3) — 장면 생성 시각부터 seconds 만큼 지난 자리의 날씨를 읽습니다. windU/V 는 부는 방향(km/h, 동·북).
 * 구름은 바람과 함께 가므로 지금 x 에 있는 구름은 t=0 에 x − U·t 에 있던 것 → uv 를 −U·t/타일 만큼 밉니다.
 * 두 재질(구름·그림자 패스) 모두에 매 프레임 부르세요 — 빠뜨리면 해 > 12° 의 층 그림자가 구름에서 떨어집니다.
 *
 * §155 **모든 층**에 겁니다(바람 opts 가 있는 층). 예전에는 흐름 모형 층(cu·sc, 그것도 흐름 uv 옵션이 켜졌을 때)만 움직여,
 * 흐름을 기본으로 끈 뒤(S0-1) 비늘구름(ac) 같은 층은 하늘에 붙박여 전혀 흐르지 않았습니다. 드리프트가 있으면 층별 fetch 를 켭니다.
 */
/** 구름 생애 주기(초) — 적운의 수명(15~30 분)보다 조금 길게. 이 간격마다 무늬를 읽는 자리를 새로 뽑아 이전 자리에서 서서히 넘어감. */
const GENUS_LIFE_SEC = 2400;
const lifeHash = (n: number, k: number) => { const x = Math.sin(n * 127.1 + k * 311.7) * 43758.5453; return x - Math.floor(x); };
/**
 * 2026-11-18 구름 생애 — 24 km 타일을 바람으로 밀기만 하면, 바람이 주기마다 타일 한 칸쯤 가는 날(나고야 저층 39 km/h × 38 분 ≈ 24 km)
 * 같은 구름이 같은 자리로 돌아와 멈춘 듯 보였음. 주기 n 마다 타일 안 읽는 자리(오프셋)를 해시로 뽑고, n → n+1 을 smoothstep 으로 섞음.
 * 시각(초)은 장면 시각 + 흐른 시간(드리프트 시계) — 시간 막대를 끌어도 이어짐.
 */
export function setGenusLife(mat: PatchableMaterial, absSec: number, layers?: (GenusLayer | null)[]): void {
  const u = mat.uniforms.genusLife?.value as Vector4 | undefined;
  if (!u) return;
  let lifeSec = GENUS_LIFE_SEC;
  if (layers) {
    for (const L of layers) {
      const fls = (L?.opts as { flowLifeSec?: number } | undefined)?.flowLifeSec;
      if (typeof fls === 'number' && Number.isFinite(fls) && fls >= 600) {
        lifeSec = fls;
        break;
      }
    }
  }
  const f = absSec / lifeSec, n = Math.floor(f), t = f - n;
  const w = t * t * (3 - 2 * t);
  u.set(lifeHash(n, 1), lifeHash(n, 2), lifeHash(n + 1, 1), lifeHash(n + 1, 2));
  mat.uniforms.genusLifeW.value = w;
  setGenusCycle(mat, absSec, layers);
}

/**
 * 2026-12-17 덩어리 생애 — 위 무늬 섞기는 하늘 전체가 같은 때 넘어가고 그 사이엔 무늬가 그대로라, 13분 차이 두 장면이 거의 같았음(나가사키).
 * 덩어리(세포 파장 λ)마다 다른 위상으로 생애 곡선을 돌리게 레인별 시계(= 시각 / 그 층 수명, 주기 수)와 진폭을 넘깁니다.
 * 시계는 30일로 감쌈(fp32 소수부 보호 — 감싸는 순간의 단차는 하루 씨앗이 바뀌는 것보다 드묾).
 * 진폭: 대류운은 덩어리 하나하나가 수명을 갖고(1), 층적운 · 고적운은 세포가 바뀌며 판은 남고(0.7), 권운(0.5), 판 구름은 거의 그대로(0.25).
 */
export const GENUS_CYCLE_AMP: Partial<Record<GenusKey, number>> = { cu: 1, cg: 1, cb: 0.8, cbanvil: 0, sc: 0.7, ac: 0.7, ci: 0.5, cs: 0.25, as: 0.25, st: 0.25, ns: 0.25 };
const CYCLE_WRAP_SEC = 30 * 86400;
export function setGenusCycle(mat: PatchableMaterial, absSec: number, layers?: (GenusLayer | null)[]): void {
  const c = mat.uniforms.genusCycle?.value as Vector4 | undefined, a = mat.uniforms.genusCycleAmp?.value as Vector4 | undefined;
  if (!c || !a) return;
  const s = ((absSec % CYCLE_WRAP_SEC) + CYCLE_WRAP_SEC) % CYCLE_WRAP_SEC;
  const clk: number[] = [], amp: number[] = [];
  for (let i = 0; i < 4; i++) {
    const L = layers?.[i];
    const o = L?.opts as { flowLifeSec?: number; cellLifeSec?: number } | undefined;
    const fls = o?.cellLifeSec ?? o?.flowLifeSec;
    const life = typeof fls === 'number' && Number.isFinite(fls) && fls >= 300 ? fls : GENUS_LIFE_SEC;
    clk.push(s / life);
    amp.push(L && L.genus ? (GENUS_CYCLE_AMP[L.genus] ?? 0.5) : 0);
  }
  c.set(clk[0], clk[1], clk[2], clk[3]);
  a.set(amp[0], amp[1], amp[2], amp[3]);
}

/** 큰 무늬 세기(날씨 값 곱 1 ± 이 값). 0 이면 끔. */
export const GENUS_LS_AMT = 0.45;
/**
 * 2026-11-18 둘째 무늬판(B) — 24 km 타일만 깔면 구름 없는 자리가 24 km 마다 같은 곳에 서서, 줌아웃하면 빈 곳이 주기적으로 보였습니다(사용자 보고, 도코나메).
 * 같은 타일을 37° 돌리고 1.618 배로 키워(주기 38.8 km) 한 번 더 읽고, 파장 37·61 km 의 비주기 무게로 A 와 섞습니다. 두 주기가 맞지 않아 섞은 무늬는 반복하지 않습니다.
 * 섞으면 분산이 줄어 운량이 줄므로 생애 섞기와 같이 평균 0.5 둘레로 분산을 되살립니다. 먼 구름 경로(volumetricScene volEvalFarLayer)도 같은 함수를 씁니다.
 */
export const GENUS_SHEET_B_GLSL: string[] = [
  'vec2 genusSheetB(const vec2 uvT) { return mat2(0.7986355, 0.6018150, -0.6018150, 0.7986355) * uvT * 0.6180340 + vec2(0.3712, 0.7139); }',
  'float genusSheetW(const vec2 pKm) {',
  '  float a = sin(dot(pKm, vec2(0.2588, 0.9659)) * (6.2831853 / 37.0) + 0.7);',
  '  float b = sin(dot(pKm, vec2(0.9063, -0.4226)) * (6.2831853 / 61.0) + 2.2);',
  '  return smoothstep(-0.45, 0.45, 0.6 * a + 0.4 * b);',
  '}',
  'vec4 genusSheetMix(const vec4 aIn, const vec4 bIn, const vec4 wIn) {',
  '  vec4 a = clamp(aIn, vec4(0.0), vec4(1.0)), b = clamp(bIn, vec4(0.0), vec4(1.0)), w = clamp(wIn, vec4(0.0), vec4(1.0));',
  '  vec4 m = mix(a, b, w);',
  '  vec4 s = max(sqrt((vec4(1.0) - w) * (vec4(1.0) - w) + w * w), vec4(1e-4));',
  '  vec4 dryMix = clamp(vec4(0.5) + (m - vec4(0.5)) / s, vec4(0.0), vec4(1.0));',
  '  vec4 ua = sqrt(a), ub = sqrt(b);',
  '  vec4 mu = mix(ua, ub, w);',
  '  vec4 al = min(w, vec4(1.0) - w), be = max(vec4(1.0) - al, vec4(1e-3));',
  '  vec4 denom = max(2.0 * al * be, vec4(1e-3));',
  '  vec4 fLo = clamp((mu * mu) / denom, vec4(0.0), vec4(1.0));',
  '  vec4 fMid = clamp((mu - 0.5 * al) / be, vec4(0.0), vec4(1.0));',
  '  vec4 fHi = clamp(vec4(1.0) - ((vec4(1.0) - mu) * (vec4(1.0) - mu)) / denom, vec4(0.0), vec4(1.0));',
  '  vec4 uCdf = mix(mix(fLo, fMid, step(al, mu)), fHi, step(be, mu));',
  '  vec4 uSat = mix(mu, uCdf, step(vec4(1e-3), al));',
  '  vec4 satMix = max(uSat * uSat, min(a, b) * vec4(0.85));',
  '  vec4 bothSat = smoothstep(vec4(0.0), vec4(1.5 / 255.0), min(a, b));',
  '  return clamp(mix(dryMix, satMix, bothSat), vec4(0.0), vec4(1.0));',
  '}',
];

export function setGenusDrift(mat: PatchableMaterial, layers: (GenusLayer | null)[], seconds: number, tileKm: number, baseKm?: ([number, number] | null | undefined)[]): void {
  const s = seconds / 3600 / tileKm;
  // baseKm: 장면 시각까지 이미 밀려간 거리(동·북 km, 시간별 바람 적분 — liveScene). seconds 는 그 뒤 흐른 시간.
  const lane = (k: 'windU' | 'windV') => [0, 1, 2, 3].map(i => (layers[i] ? -flowParam(layers[i] as GenusLayer, k, 0) * s - (baseKm?.[i]?.[k === 'windU' ? 0 : 1] ?? 0) / tileKm : 0));
  const set = (u: string, v: number[]) => (mat.uniforms[u]?.value as Vector4 | undefined)?.set(v[0], v[1], v[2], v[3]);
  // fp32 위상 보호: 타일 단위로 소수부만(정수 타일 이동은 주기 텍스처라 같음).
  const wrap = (v: number[]) => v.map(x => x - Math.floor(x));
  const du = lane('windU'), dv = lane('windV');
  set('genusDriftU', wrap(du));
  set('genusDriftV', wrap(dv));
  // 감싸지 않은 이동(km) — 큰 무늬(genusLsField)용. 같은 부호(무늬를 −U·t − 적분 이동만큼 읽음).
  set('genusDriftKmU', du.map(x => x * tileKm));
  set('genusDriftKmV', dv.map(x => x * tileKm));
  if (mat.uniforms.genusUvOn && layers.some((L, i) => !!L && (flowParam(L, 'windU', 0) !== 0 || flowParam(L, 'windV', 0) !== 0) && Number.isFinite(du[i] + dv[i]))) {
    mat.uniforms.genusUvOn.value = 1;
  }
}
