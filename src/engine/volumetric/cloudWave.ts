/**
 * 파동 합성 구름 장(설계: docs/WAVE_FIELD_DESIGN.md) — 하네스 시제품, 기본 꺼짐.
 *
 * 층 opts.wave 가 있는 레인(지금은 레인 0 만)의 밀도를 종류 무늬 대신 이 장에서 가져옵니다.
 *  - 큰 파동(크기 단계 0~2)과 비틀림·밑면 굴곡·층 밖 감쇠는 CPU 에서 3차원 텍스처(R16F)로 굽습니다.
 *  - 작은 파동(단계 3~5, 혹)은 셰이더에서 바로 계산합니다(파동 36 개). 텍스처 칸보다 작은 무늬라서입니다.
 *  - 운량 문턱 τ 는 구운 장의 기둥 최댓값 분포에서 운량만큼 남기는 값입니다.
 * waveOn 이 0 이면 셰이더는 원래 경로 그대로입니다(분기 하나).
 */
import { ClampToEdgeWrapping, Data3DTexture, DataUtils, HalfFloatType, LinearFilter, RedFormat, RepeatWrapping, Vector2, Vector4 } from 'three';
import { computeRawWaveOnWorklet } from './skyWorklet';
import { mulberry32 as rng } from '../../utils/math';
import { hasNativeWaveBakeProfile, isNativeBakeGenStale, nativeWaveBakeProfile, nativeWaveRaw } from '../../../modules/native-bake';
import { perfMark } from '../../utils/perf/appPerf';

export interface WaveParams {
  /** 경계층 높이(m) — 가장 큰 파장 λ0 = 2.5 z_i */
  ziM: number;
  /** 구름 밑면·두께(m, 레인 최저 높이 기준이 아니라 해발) */
  baseM: number;
  thickM: number;
  /** 운량 0~1 */
  cover: number;
  /** 대류성 0(판)~1(뭉게) */
  chi: number;
  /** 바람 차이 방향(° 북 0 시계) · 크기(1/s) */
  shearDeg?: number;
  shear?: number;
  /** 안정도 N(1/s) · 상승 기류 속도 w*(m/s) */
  N?: number;
  wStar?: number;
  /** 가장자리 선명도 e(포화 초과량 → 밀도 기울기) */
  edge?: number;
  /** 판 구름 밑면 굴곡 σ_b(m) — (1−χ) 를 곱해 씀 */
  sigmaB?: number;
  /** 비틀림 세기(파장 대비) */
  warp?: number;
  /** 단계별 세기 기울기 h(a_j ∝ 2^(−j·h)) */
  spec?: number;
  /** 작은 파동(혹) 세기 배율 */
  bump?: number;
  /** 가장자리 솜털(takram 잔무늬 텍스처) 세기 0~1 — 표면 근처만 깎음 */
  detail?: number;
  /** 뭉게구름 지붕 꼴: 바닥 무늬 세기 a 가 클수록 높이 솟는 둥근 지붕 + 3차원 큰 파동(γ). 기본 χ ≥ 0.5 */
  dome?: boolean;
  /** 지붕 꼴에서 3차원 큰 파동 세기 */
  gamma?: number;
  /** 높이별 채우기(흐린 날): 높이(m, 해발)별 운량 0~1. 주면 이 모드 — 판·지붕 대신 높이마다 그 운량만큼 채움 */
  profile?: { zM: number; cover: number }[];
  /** 세로 파장 배율(크면 위아래가 같이 움직임) */
  vstretch?: number;
  /** 작은 구멍 메우기 반경(m, 0 끔): max(V, 주변 평균) 뒤 높이별 운량 다시 맞춤 */
  fillM?: number;
  /**
   * 채우기 모드의 3차원 섞임 비율(0~1). 1 = 장 전체가 3차원(1판). 큰 파동 몇 개가 모양을 정하면 사인 파동의 평면 등고면이 비스듬한 판·절벽으로
   * 보였음(2026-11-12) → 큰 모양은 밑면 높이의 2차원 무늬, 3차원은 이 비율만큼만.
   */
  mix3d?: number;
  /**
   * 채우기 모드 3차원 흐림(가로 m · 세로 칸): 자르기 전에 장을 흐려 등고면을 둥글게 — 구멍 가장자리가 직각 절벽 대신 위아래로 말려 들어감.
   * 0 이면 끔. 흐린 뒤 높이별 운량을 다시 맞춤.
   */
  smoothM?: number;
  smoothZ?: number;
  /** 밑면에서도 작은 파동(혹)을 켜는 비율 0~1(거친 비구름 밑면). 0 이면 밑면 30 % 높이까지 꺼짐 */
  baseBump?: number;
  /** 관측 일사로 정한 기둥 광학두께(있으면 장면이 레인 0 의 densityScale 을 이것에 맞춤, volumetricScene) */
  tauTarget?: number;
  seed?: number;
  /** 구울 상자: 반 폭(m)·가로 칸·세로 칸 */
  halfM?: number;
  nxy?: number;
  nz?: number;
}

export interface WaveField {
  tex: Data3DTexture;
  tau: number;
  /** 레인 최저·최고 높이(m) — 장면의 층 밑면·두께가 이것과 같아야 합니다 */
  zMin: number;
  zMax: number;
  halfM: number;
  chi: number;
  edge: number;
  /** 작은 파동: k(1/m)·위상, 단계별 진폭 */
  smallK: Vector4[];
  smallAmp: [number, number, number];
  detail: number;
  baseBump: number;
  bakeMs: number;
  stats: { coverMeasured: number; vMin: number; vMax: number };
  /** 셰이더 waveColumn 의 기둥 적분 t 의 가로 평균(레인 높이 대비 0~1) — τ_기둥 ≈ densityScale × 레인 높이 × colMean */
  colMean: number;
}

const OCT = 6, PER = 12, NSMALL = 3 * PER;
/** 단계별 세기 a_j ∝ 2^(−j·h), 제곱합 1. h = 1/3 은 난류 속도 비율(첫 시제품: 조각으로 흩어짐), h = 1 은 큰 덩어리가 앞섬. */
const ampOf = (h: number) => { const a = Array.from({ length: OCT }, (_, j) => Math.pow(2, -j * h)); const s = Math.sqrt(a.reduce((p, x) => p + x * x, 0)); return a.map(x => x / s); };

interface Wave { kx: number; ky: number; kz: number; ph: number; ex: number; ey: number; ez: number }

/** 단계 j 의 파동 12 개 — 방향은 구 위 고르게, 바람 차이 방향으로 늘이고 위아래로 누름. 좌표: x 동, y 북, z 위(m). */
function makeWaves(p: Required<WaveParams>, r: () => number): Wave[][] {
  const lam0 = 2.5 * p.ziM;
  const sd = (p.shearDeg * Math.PI) / 180, sx = Math.sin(sd), sy = Math.cos(sd);   // 바람 차이 단위(동·북)
  const out: Wave[][] = [];
  for (let j = 0; j < OCT; j++) {
    const lam = lam0 * Math.pow(2, -j) * (1 + 0.3 * (r() - 0.5));
    const wj = p.wStar * Math.pow(lam / lam0, 1 / 3);
    const alpha = 1 + Math.min(3, (p.shear * lam) / Math.max(wj, 0.05));
    const beta = Math.min(4, Math.max(1, (p.N * lam) / (2 * Math.PI * Math.max(wj, 0.05))));
    const kmag = (2 * Math.PI) / lam, row: Wave[] = [];
    for (let m = 0; m < PER; m++) {
      const u = 2 * r() - 1, th = 2 * Math.PI * r(), s = Math.sqrt(1 - u * u);
      let dx = s * Math.cos(th), dy = s * Math.sin(th), dz = u;
      // 바람 차이 방향 성분은 줄이고(그 방향으로 길어짐), 수직 성분은 키움(납작해짐)
      const along = dx * sx + dy * sy;
      dx -= along * sx * (1 - 1 / alpha); dy -= along * sy * (1 - 1 / alpha); dz *= beta / p.vstretch;
      // 가로 파수를 상자 길이(2·halfM)의 정수배로 맞춰 장이 상자마다 이음매 없이 되풀이되게 함. 예전엔 거울 반복이라
      // 상자 경계(관측점에서 halfM)에서 무늬가 좌우로 뒤집혀 대칭 판·절벽으로 보였음(2026-11-12 흐린 날 재현).
      const kq = (2 * Math.PI) / (2 * p.halfM);
      const kx = Math.round((kmag * dx) / kq) * kq, ky = Math.round((kmag * dy) / kq) * kq, kz = kmag * dz;
      // 비틀림 방향 ê ⟂ k
      let ex = -ky, ey = kx, ez = 0; const el = Math.hypot(ex, ey) || 1; ex /= el; ey /= el;
      row.push({ kx, ky, kz, ph: 2 * Math.PI * r(), ex, ey, ez });
    }
    out.push(row);
  }
  return out;
}

const DEF: Omit<Required<WaveParams>, 'ziM' | 'baseM' | 'thickM' | 'cover' | 'chi'> = {
  shearDeg: 90, shear: 0.002, N: 0.004, wStar: 1.5, edge: 3, sigmaB: 120, warp: 0.15, spec: 1, bump: 1, detail: 0.55, dome: false, gamma: 0.3, profile: [], vstretch: 1, fillM: 0, mix3d: 1, smoothM: 0, smoothZ: 0, baseBump: 0, tauTarget: 0, seed: 1, halfM: 15000, nxy: 192, nz: 40,
};

/** 레인 높이 범위(m): 밑면 100 m 아래 ~ 윗면 + 0.3H. 장면 층의 baseKm·thicknessM 을 이것에 맞추세요. */
export function waveLaneRange(p: WaveParams): { zMin: number; zMax: number } {
  if (p.profile && p.profile.length) {
    const on = p.profile.filter(q => q.cover > 0).map(q => q.zM);
    return { zMin: Math.min(...on) - 300, zMax: Math.max(...on) + 400 };
  }
  return { zMin: p.baseM - 150, zMax: p.baseM + 1.3 * p.thickM };
}

// 날씨 캐시(WEATHER_CACHE_SIZE = 32)와 짝을 맞춰 하루 24시간 버킷이 밀려나지 않도록 유지
const RAW_WAVE_CACHE_MAX = 32;
const rawWaveCache = new Map<string, Float32Array>();

function getCachedRawWave(key: string, len: number): Float32Array | null {
  const hit = rawWaveCache.get(key);
  if (!hit || hit.length !== len) return null;
  rawWaveCache.delete(key);
  rawWaveCache.set(key, hit);
  return hit;
}

function setCachedRawWave(key: string, data: Float32Array): void {
  if (rawWaveCache.has(key)) rawWaveCache.delete(key);
  rawWaveCache.set(key, data);
  if (rawWaveCache.size > RAW_WAVE_CACHE_MAX) {
    const oldest = rawWaveCache.keys().next().value;
    if (oldest !== undefined) rawWaveCache.delete(oldest);
  }
}

/** 한 행(고정 y, z)의 3D 비틀림 + 큰 파동 합성을 삼각 재귀로 고속 평가하는 클로저를 생성합니다. */
function createWaveRowEval(setup: {
  n: number; half: number; nWarp: number; nAll: number;
  wKx: Float64Array; wKy: Float64Array; wKz: Float64Array;
  wPh: Float64Array; wPhWarp: Float64Array;
  wEx: Float64Array; wEy: Float64Array; wEz: Float64Array;
  wAmp: Float64Array;
}) {
  const { n, half, nWarp, nAll, wKx, wKy, wKz, wPh, wPhWarp, wEx, wEy, wEz, wAmp } = setup;
  const dx = (2 * half) / n;
  const x0 = -half + 0.5 * dx;
  const warpCosD = new Float64Array(nWarp);
  const warpSinD = new Float64Array(nWarp);
  for (let m = 0; m < nWarp; m++) {
    const d = wKx[m] * dx;
    warpCosD[m] = Math.cos(d);
    warpSinD[m] = Math.sin(d);
  }
  const bigCosD = new Float64Array(nAll);
  const bigSinD = new Float64Array(nAll);
  for (let m = 0; m < nAll; m++) {
    const d = wKx[m] * dx;
    bigCosD[m] = Math.cos(d);
    bigSinD[m] = Math.sin(d);
  }
  const wxRow = new Float64Array(n);
  const wyRow = new Float64Array(n);
  const wzRow = new Float64Array(n);
  const fRow = new Float64Array(n);
  return (y: number, z: number, out: Float32Array, dstOff: number): void => {
    wxRow.fill(0); wyRow.fill(0); wzRow.fill(0);
    for (let m = 0; m < nWarp; m++) {
      const ang0 = wKx[m] * x0 + wKy[m] * y + wKz[m] * z + wPhWarp[m];
      let s = Math.sin(ang0), c = Math.cos(ang0);
      const cd = warpCosD[m], sd = warpSinD[m];
      const ex = wEx[m], ey = wEy[m], ez = wEz[m];
      for (let ix = 0; ix < n; ix++) {
        wxRow[ix] += s * ex;
        wyRow[ix] += s * ey;
        wzRow[ix] += s * ez;
        const ns = s * cd + c * sd;
        c = c * cd - s * sd;
        s = ns;
      }
    }
    fRow.fill(0);
    // 삼각함수 덧셈정리 회전 점화식 + 2차 테일러 위상 섭동 전개:
    // cos(θ_ix + ε) ≈ (1 - 0.5·ε²)·cos(θ_ix) - ε·(1 - ε²/6)·sin(θ_ix)
    for (let m = 0; m < nAll; m++) {
      const kx = wKx[m], ky = wKy[m], kz = wKz[m], amp = wAmp[m];
      const cd = bigCosD[m], sd = bigSinD[m];
      const p0 = kx * x0 + ky * y + kz * z + wPh[m];
      let c = Math.cos(p0), s = Math.sin(p0);
      for (let ix = 0; ix < n; ix++) {
        const eps = kx * wxRow[ix] + ky * wyRow[ix] + kz * wzRow[ix];
        const eps2 = eps * eps;
        fRow[ix] += amp * ((1 - 0.5 * eps2) * c - eps * (1 - 0.16666667 * eps2) * s);
        const nc = c * cd - s * sd;
        s = s * cd + c * sd;
        c = nc;
      }
    }
    for (let ix = 0; ix < n; ix++) out[dstOff + ix] = fRow[ix];
  };
}

/** 슬라이딩 윈도우 반경 r 인덱스 매핑 테이블을 1회 생성해 내부 루프 나눗셈·분기 비용을 제거합니다. */
function buildBlurIndexMap(n: number, r: number, wrap: boolean): Int32Array {
  const map = new Int32Array(n + 2 * r + 1);
  for (let i = 0; i < map.length; i++) {
    const k = i - r;
    map[i] = wrap ? ((k % n) + n) % n : (k < 0 ? 0 : k >= n ? n - 1 : k);
  }
  return map;
}

/** X축 1D 상자 평균 패스 (wrap=true 순환, wrap=false 가장자리 고정). */
function* blurXPass(a: Float32Array, b: Float32Array, n: number, nz: number, r: number, wrap: boolean): Generator<void, void, void> {
  if (r <= 0) { b.set(a); return; }
  const invCnt = 1 / (2 * r + 1);
  const idx = buildBlurIndexMap(n, r, wrap);
  const win = 2 * r + 1;
  for (let iz = 0; iz < nz; iz++) {
    const sliceOff = iz * n * n;
    for (let iy = 0; iy < n; iy++) {
      const rowOff = sliceOff + iy * n;
      let sum = 0;
      for (let k = 0; k < win; k++) sum += a[rowOff + idx[k]];
      for (let ix = 0; ix < n - 1; ix++) {
        b[rowOff + ix] = sum * invCnt;
        sum += a[rowOff + idx[ix + win]] - a[rowOff + idx[ix]];
      }
      b[rowOff + n - 1] = sum * invCnt;
    }
    if ((iz & 3) === 3) yield;
  }
}

/** Y축 1D 상자 평균 패스 — 행 단위 순차 접근과 colSum 버퍼로 스트라이드 캐시 미스를 제거합니다. */
function* blurYPass(a: Float32Array, b: Float32Array, n: number, nz: number, r: number, wrap: boolean, colSum: Float64Array): Generator<void, void, void> {
  if (r <= 0) { b.set(a); return; }
  const invCnt = 1 / (2 * r + 1);
  const idx = buildBlurIndexMap(n, r, wrap);
  const win = 2 * r + 1;
  for (let iz = 0; iz < nz; iz++) {
    const sliceOff = iz * n * n;
    colSum.fill(0);
    for (let k = 0; k < win; k++) {
      const srcOff = sliceOff + idx[k] * n;
      for (let ix = 0; ix < n; ix++) colSum[ix] += a[srcOff + ix];
    }
    for (let iy = 0; iy < n; iy++) {
      const dstOff = sliceOff + iy * n;
      for (let ix = 0; ix < n; ix++) b[dstOff + ix] = colSum[ix] * invCnt;
      if (iy + 1 < n) {
        const leaveOff = sliceOff + idx[iy] * n;
        const enterOff = sliceOff + idx[iy + win] * n;
        for (let ix = 0; ix < n; ix++) colSum[ix] += a[enterOff + ix] - a[leaveOff + ix];
      }
    }
    if ((iz & 3) === 3) yield;
  }
}

const HIST_BINS = 512;
const histCounts = new Int32Array(HIST_BINS);

/** O(N) 히스토그램 분위수 근사 — slice.sort() O(N log N) 정렬 비용을 제거합니다. */
function fastQuantileSlice(src: Float32Array, off: number, count: number, frac: number): number {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < count; i++) {
    const v = src[off + i];
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const span = hi - lo;
  if (!(span > 1e-6)) return lo;
  histCounts.fill(0);
  const invSpan = (HIST_BINS - 1) / span;
  for (let i = 0; i < count; i++) {
    const bin = Math.min(HIST_BINS - 1, Math.max(0, ((src[off + i] - lo) * invSpan) | 0));
    histCounts[bin]++;
  }
  // frac ≤ 0(운량 100 %)은 최솟값 바로 아래 — 아무 칸도 비우지 않음. 칸 가운데를 돌려주면 가장 낮은 반 칸이 늘 비어,
  // 세로로 거의 같은 장(mix3d)에서 그 자리가 모든 높이에 겹쳐 덮인 하늘에 기둥 구멍이 뚫렸음(2026-12-03 강남 비구름).
  if (!(frac > 0)) return lo - 1e-6 * Math.max(1, span);
  const target = Math.min(count - 1, Math.max(0, Math.floor(frac * count)));
  let acc = 0;
  for (let b = 0; b < HIST_BINS; b++) {
    const before = acc;
    acc += histCounts[b];
    if (acc > target) {
      // 칸 안에서 개수 비율로 보간(칸 가운데 고정 대신) — 문턱이 운량에 연속.
      const f = (target - before + 0.5) / Math.max(1, histCounts[b]);
      return lo + ((b + Math.min(1, f)) / HIST_BINS) * span;
    }
  }
  return hi;
}

function buildWaveSetup(input: WaveParams) {
  const p = { ...DEF, dome: input.chi >= 0.5, ...input } as Required<WaveParams>;
  const r = rng(p.seed * 7919 + 13);
  const W = makeWaves(p, r);
  const { zMin, zMax } = waveLaneRange(p);
  const H = p.thickM, zb = p.baseM, zt = p.baseM + H;
  const n = p.nxy, nz = p.nz, half = p.halfM;
  const inv6 = 1 / Math.sqrt(PER / 2);
  const AMP = ampOf(p.spec);
  const bigVar = AMP[0] ** 2 + AMP[1] ** 2 + AMP[2] ** 2, bigNorm = 1 / Math.sqrt(bigVar);
  const kappa = 0.6 * p.chi;
  const eK = Math.exp((kappa * kappa) / 2), sK = Math.sqrt(Math.exp(kappa * kappa) * (Math.exp(kappa * kappa) - 1));
  const warpScale0 = p.warp * ((2 * Math.PI) / Math.hypot(W[0][0].kx, W[0][0].ky, W[0][0].kz)) / PER * 3;
  const warpScale1 = p.warp * ((2 * Math.PI) / Math.hypot(W[1][0].kx, W[1][0].ky, W[1][0].kz)) / PER * 3;
  // Hermes VM 반복자 할당·프로퍼티 조회 병목 제거: 파동 계수를 평탄한 TypedArray 로 미리 펼칩니다.
  const nw0 = W[0].length, nw1 = W[1].length, nw2 = W[2].length;
  const nWarp = nw0 + nw1, nAll = nw0 + nw1 + nw2;
  const wKx = new Float64Array(nAll), wKy = new Float64Array(nAll), wKz = new Float64Array(nAll);
  const wPh = new Float64Array(nAll), wPhWarp = new Float64Array(nWarp);
  const wEx = new Float64Array(nWarp), wEy = new Float64Array(nWarp), wEz = new Float64Array(nWarp);
  const wAmp = new Float64Array(nAll);
  {
    let idx = 0;
    for (let j = 0; j < 3; j++) {
      const wj = W[j];
      const sc = j === 0 ? warpScale0 : j === 1 ? warpScale1 : 0;
      const amp = AMP[j] * inv6 * bigNorm;
      for (let i = 0; i < wj.length; i++, idx++) {
        const w = wj[i];
        wKx[idx] = w.kx; wKy[idx] = w.ky; wKz[idx] = w.kz;
        wPh[idx] = w.ph;
        wAmp[idx] = amp;
        if (idx < nWarp) {
          wPhWarp[idx] = w.ph * 1.7;
          wEx[idx] = sc * w.ex;
          wEy[idx] = sc * w.ey;
          wEz[idx] = sc * w.ez;
        }
      }
    }
  }
  const rawKey = JSON.stringify([p.seed, p.ziM, zb, zMin, zMax, p.shearDeg, p.shear, p.N, p.wStar, p.vstretch, half, p.warp, p.spec, n, nz]);
  return { p, W, AMP, zMin, zMax, H, zb, zt, n, nz, half, kappa, eK, sK, nWarp, nAll, wKx, wKy, wKz, wPh, wPhWarp, wEx, wEy, wEz, wAmp, rawKey };
}
export const buildWaveSetupForTest = buildWaveSetup;

export function* bakeWaveFieldSteps(input: WaveParams, preSetup?: ReturnType<typeof buildWaveSetup>): Generator<void, WaveField, void> {
  const t0 = Date.now();
  const setup = preSetup ?? buildWaveSetup(input);
  const { p, W, AMP, zMin, zMax, H, zb, zt, n, nz, half, kappa, eK, sK, nWarp, nAll, wKx, wKy, wKz, wPh, wPhWarp, wEx, wEy, wEz, wAmp, rawKey } = setup;
  const skew = (f: number) => (kappa < 1e-3 ? f : (Math.exp(kappa * f) - eK) / sK);
  // 큰 파동 F_big(x,y,z) — 단계 0·1 로 비튼 좌표에서 0~2 단계 합(단위 분산)
  const fbig = (x: number, y: number, z: number) => {
    let wx = 0, wy = 0, wz = 0;
    for (let m = 0; m < nWarp; m++) {
      const s = Math.sin(wKx[m] * x + wKy[m] * y + wKz[m] * z + wPhWarp[m]);
      wx += s * wEx[m]; wy += s * wEy[m]; wz += s * wEz[m];
    }
    const X = x + wx, Y = y + wy, Z = z + wz;
    let f = 0;
    for (let m = 0; m < nAll; m++) {
      f += wAmp[m] * Math.cos(wKx[m] * X + wKy[m] * Y + wKz[m] * Z + wPh[m]);
    }
    return f;
  };
  const vox = new Float32Array(n * n * nz);
  const colMax = new Float32Array(n * n);
  const c = Math.min(0.999, Math.max(0.001, p.cover));
  if (p.profile.length) {
    // 높이별 채우기: 장 F(x,y,z) 를 높이 칸마다 그 높이 운량만큼 남기는 문턱으로 자름. 판·지붕 꼴 없음.
    const prof = [...p.profile].sort((a, b) => a.zM - b.zM);
    const coverAt = (z: number) => {
      if (z <= prof[0].zM) {
        const dz = prof[0].zM - z;
        if (dz >= 250) return 0;
        const t = 1 - dz / 250;
        return prof[0].cover * (t * t * (3 - 2 * t));
      }
      for (let i = 1; i < prof.length; i++) if (z <= prof[i].zM) { const t = (z - prof[i - 1].zM) / (prof[i].zM - prof[i - 1].zM); return prof[i - 1].cover + t * (prof[i].cover - prof[i - 1].cover); }
      return z - prof[prof.length - 1].zM < 150 ? prof[prof.length - 1].cover : 0;
    };
    // 기둥 하한: 층 전체 운량(cover)이 1에 가까운데 높이별 운량이 낮으면(0.25 …), 세로로 비슷한 장이 같은 자리를 모든 높이에서 비워
    // 하늘이 뚫린 기둥이 생김(2026-12-03 강남 비구름). 층이 걸친 높이(첫 높이 ~ 운량 0.2 이상인 마지막 높이)에서 운량을
    // cover² 에 비례해 끌어올림 — 분기 없이 cover 가 작으면 0, 1이면 최대 0.6. 위·아래 가장자리는 250 m 로 부드럽게 줄임.
    const sigTop = (() => { let t = prof[0].zM; for (const q of prof) if (q.cover >= 0.2) t = q.zM; return t; })();
    const colFloor = 0.6 * c * c;
    const envAt = (z: number) => {
      const d = Math.min(z - (prof[0].zM - 250), sigTop + 250 - z);
      const t = Math.min(1, Math.max(0, d / 250));
      return t * t * (3 - 2 * t);
    };
    const cutSlice = (iz: number, src: Float32Array) => {
      const zc = zMin + ((iz + 0.5) / nz) * (zMax - zMin);
      const cz0 = coverAt(zc);
      const cz = cz0 + (1 - cz0) * colFloor * envAt(zc);
      const off = iz * n * n;
      if (cz <= 0.002) { for (let i = 0; i < n * n; i++) src[off + i] = -5; return; }
      const t = fastQuantileSlice(src, off, n * n, 1 - Math.min(1, cz));
      // 운량이 높은 높이(0.85 → 1)는 문턱을 겨우 넘은 자리도 밀도를 갖게 1/e 만큼 올림 — 안 그러면 '100 % 덮임' 이어도
      // 장 값이 낮은 곳이 거의 투명해 큰 틈처럼 보였음(2026-11-12 비 오는 날 재현). 덮이지 않은 자리(문턱 아래)는 그대로 음수로 남김.
      const lift = (1 / Math.max(0.2, p.edge)) * Math.min(1, Math.max(0, (cz - 0.85) / 0.15));
      for (let i = 0; i < n * n; i++) { const v = src[off + i] - t; src[off + i] = v > 0 ? v + lift : v; }
    };
    const n2 = n * n;
    const packedLen = n2 * (nz + 1);
    let packed = getCachedRawWave(rawKey, packedLen);
    if (!packed) {
      packed = new Float32Array(packedLen);
      const evalRow = createWaveRowEval(setup);
      const spanXY = 2 * half, invN = 1 / n, invNz = 1 / nz, spanZ = zMax - zMin;
      for (let iy = 0; iy < n; iy++) {
        const y = -half + (iy + 0.5) * invN * spanXY;
        evalRow(y, zb, packed, iy * n);
        if ((iy & 7) === 7) yield;
      }
      for (let iz = 0; iz < nz; iz++) {
        const z = zMin + (iz + 0.5) * invNz * spanZ;
        const sliceOff = n2 + iz * n2;
        for (let iy = 0; iy < n; iy++) {
          const y = -half + (iy + 0.5) * invN * spanXY;
          evalRow(y, z, packed, sliceOff + iy * n);
          if ((iy & 7) === 7) yield;
        }
      }
      setCachedRawWave(rawKey, packed);
    }
    // chi(skew)와 mix3d를 조회 시점에 후적용해 동일 시드·전단에서 캐시 적중률을 극대화합니다.
    const mix3d = p.mix3d;
    if (mix3d >= 1) {
      if (kappa < 1e-3) {
        vox.set(packed.subarray(n2, packedLen));
        for (let iz = 0; iz < nz; iz++) { cutSlice(iz, vox); if ((iz & 7) === 7) yield; }
      } else {
        for (let iz = 0; iz < nz; iz++) {
          const srcOff = n2 + iz * n2, dstOff = iz * n2;
          for (let i = 0; i < n2; i++) vox[dstOff + i] = (Math.exp(kappa * packed[srcOff + i]) - eK) / sK;
          cutSlice(iz, vox);
          if ((iz & 7) === 7) yield;
        }
      }
    } else if (kappa < 1e-3) {
      for (let iz = 0; iz < nz; iz++) {
        const srcOff = n2 + iz * n2, dstOff = iz * n2;
        for (let i = 0; i < n2; i++) {
          const g2 = packed[i];
          vox[dstOff + i] = g2 + mix3d * (packed[srcOff + i] - g2);
        }
        cutSlice(iz, vox);
        if ((iz & 7) === 7) yield;
      }
    } else {
      const base2 = new Float32Array(n2);
      for (let i = 0; i < n2; i++) base2[i] = (Math.exp(kappa * packed[i]) - eK) / sK;
      for (let iz = 0; iz < nz; iz++) {
        const srcOff = n2 + iz * n2, dstOff = iz * n2;
        for (let i = 0; i < n2; i++) {
          const g2 = base2[i];
          vox[dstOff + i] = g2 + mix3d * ((Math.exp(kappa * packed[srcOff + i]) - eK) / sK - g2);
        }
        cutSlice(iz, vox);
        if ((iz & 7) === 7) yield;
      }
    }
    const colSum = (p.smoothM > 0 || p.fillM > 0) ? new Float64Array(n) : null;
    if (p.smoothM > 0 || p.smoothZ > 0) {
      // 3차원 상자 흐림 두 번(삼각 가중): 가로 반경 rs 칸, 세로 반경 rz 칸. O(1) 슬라이딩 윈도우 누적합으로 r 에 무관하게 상수 시간 처리.
      const rs = Math.max(0, Math.round(p.smoothM / ((2 * half) / n))), rz = Math.max(0, Math.round(p.smoothZ));
      const tmp = new Float32Array(vox.length);
      for (let rep = 0; rep < 2; rep++) {
        if (rs > 0) {
          yield* blurXPass(vox, tmp, n, nz, rs, true);
          yield* blurYPass(tmp, vox, n, nz, rs, true, colSum!);
        }
        if (rz > 0) {
          for (let iz = 0; iz < nz; iz++) {
            const k0 = Math.max(0, iz - rz), k1 = Math.min(nz - 1, iz + rz);
            const invZ = 1 / (k1 - k0 + 1);
            const dstOff = iz * n2;
            for (let i = 0; i < n2; i++) {
              let sum = 0;
              for (let jz = k0; jz <= k1; jz++) sum += vox[jz * n2 + i];
              tmp[dstOff + i] = sum * invZ;
            }
            if ((iz & 3) === 3) yield;
          }
          vox.set(tmp);
        }
      }
      for (let iz = 0; iz < nz; iz++) { cutSlice(iz, vox); if (iz % 8 === 7) yield; }
    }
    if (p.fillM > 0) {
      // 구멍 메우기: 가로 상자 평균(반경 r 칸, 두 번 = 삼각 가중, O(1) 슬라이딩 윈도우 누적합) · 세로 ±1 칸 → max(V, 평균)
      const r = Math.max(1, Math.round(p.fillM / ((2 * half) / n)));
      const blur = Float32Array.from(vox), tmp = new Float32Array(vox.length);
      for (let rep = 0; rep < 2; rep++) {
        // 순환(wrap)으로 — 가장자리 고정이면 상자 경계에서 장이 끊겨 하늘에 곧은 이음선이 길게 생겼음(2026-12-03, 상자마다 되풀이되는 장).
        yield* blurXPass(blur, tmp, n, nz, r, true);
        yield* blurYPass(tmp, blur, n, nz, r, true, colSum!);
      }
      for (let iz = 0; iz < nz; iz++) {
        for (let i = 0; i < n * n; i++) {
          const o = iz * n * n + i, zm = Math.max(0, iz - 1) * n * n + i, zp = Math.min(nz - 1, iz + 1) * n * n + i;
          vox[o] = Math.max(vox[o], (blur[zm] + 2 * blur[o] + blur[zp]) / 4);
        }
        if ((iz & 3) === 3) yield;
      }
      for (let iz = 0; iz < nz; iz++) { cutSlice(iz, vox); if (iz % 8 === 7) yield; }
    }
    let vMin = Infinity, vMax = -Infinity, covered = 0;
    for (let i = 0; i < vox.length; i++) { const v = vox[i]; if (v < vMin) vMin = v; if (v > vMax) vMax = v; }
    yield;
    for (let i = 0; i < n * n; i++) { for (let iz = 0; iz < nz; iz++) if (vox[iz * n * n + i] > 0) { covered++; break; } }
    return yield* finishSteps(vox, 0, covered / (n * n), vMin, vMax);
  }
  if (p.dome) {
    // 지붕 꼴(2차 시제품 판정: 3차원 경계면만으로는 평평한 밑면·솟는 지붕이 안 나오고 기울어진 타원 덩어리가 됨).
    // a = 바닥 무늬 − 문턱. 높이 z 에서는 a > a_max·((z−z_b)/H)² 인 곳만 구름 → 위로 갈수록 안쪽 등고선, 둥근 지붕.
    const G2 = new Float32Array(n * n);
    for (let iy = 0; iy < n; iy++) for (let ix = 0; ix < n; ix++) {
      const x = -half + ((ix + 0.5) / n) * 2 * half, y = -half + ((iy + 0.5) / n) * 2 * half;
      G2[iy * n + ix] = skew(fbig(x, y, zb));
    }
    const s2 = Float32Array.from(G2).sort();
    const tau2 = s2[Math.min(s2.length - 1, Math.floor((1 - c) * s2.length))];
    const aMax = Math.max(0.2, s2[Math.floor(0.995 * (s2.length - 1))] - tau2);
    let vMin = Infinity, vMax = -Infinity, covered = 0;
    for (let iy = 0; iy < n; iy++) {
      yield;
      const y = -half + ((iy + 0.5) / n) * 2 * half;
      for (let ix = 0; ix < n; ix++) {
        const x = -half + ((ix + 0.5) / n) * 2 * half;
        const g0 = G2[iy * n + ix], a = g0 - tau2;
        if (a > 0) covered++;
        for (let iz = 0; iz < nz; iz++) {
          const z = zMin + ((iz + 0.5) / nz) * (zMax - zMin);
          const hz = Math.max(0, (z - zb) / H);
          let v = Math.min(a - aMax * hz * hz, (z - zb) / 50);
          // 3차원 큰 파동: 밑면에서 0, 위로 갈수록 탑이 옆으로 휘고 갈라짐. 구름 근처에서만 계산.
          if (v > -1.5 && hz > 0) v += p.gamma * Math.min(1, hz * 2) * (skew(fbig(x, y, z)) - g0);
          vox[(iz * n + iy) * n + ix] = v;
          if (v < vMin) vMin = v; if (v > vMax) vMax = v;
        }
      }
    }
    return yield* finishSteps(vox, 0, covered / (n * n), vMin, vMax);
  }
  const sigB = p.sigmaB * (1 - p.chi);
  let vMin = Infinity, vMax = -Infinity;
  for (let iy = 0; iy < n; iy++) {
    yield;
    const y = -half + ((iy + 0.5) / n) * 2 * half;
    for (let ix = 0; ix < n; ix++) {
      const x = -half + ((ix + 0.5) / n) * 2 * half;
      const f0 = fbig(x, y, zb), g0 = skew(f0);
      const zbLoc = zb + sigB * f0;                       // 판 구름 밑면 굴곡
      let cm = -Infinity;
      for (let iz = 0; iz < nz; iz++) {
        const z = zMin + ((iz + 0.5) / nz) * (zMax - zMin);
        // 판 구름(χ 작음)은 기둥 하나가 통째로 구름 — 높이에 따른 3차원 섞임을 χ 만큼만(첫 판정: 95 % 덱이 구멍 난 스펀지가 됨)
        const mu = p.chi * Math.min(1, Math.max(0, (z - zbLoc) / H));
        const g = (1 - mu) * g0 + mu * skew(fbig(x, y, z));
        const pen = Math.max(0, (zbLoc - z) / 50) + Math.max(0, (z - zt) / (0.3 * H));
        const v = g - pen;
        vox[(iz * n + iy) * n + ix] = v;
        if (v > cm) cm = v;
        if (v < vMin) vMin = v; if (v > vMax) vMax = v;
      }
      colMax[iy * n + ix] = cm;
    }
  }
  // 운량 문턱: 기둥 최댓값의 위쪽 cover 만큼
  const sorted = Float32Array.from(colMax).sort();
  const tau = sorted[Math.min(sorted.length - 1, Math.floor((1 - c) * sorted.length))];
  let covered = 0; for (let i = 0; i < colMax.length; i++) if (colMax[i] > tau) covered++;
  return yield* finishSteps(vox, tau, covered / colMax.length, vMin, vMax);

  function* finishSteps(vox: Float32Array, tau: number, coverMeasured: number, vMin: number, vMax: number): Generator<void, WaveField, void> {
    const half16 = new Uint16Array(vox.length);
    for (let i = 0; i < vox.length; i++) {
      half16[i] = DataUtils.toHalfFloat(Math.max(-60000, Math.min(60000, vox[i])));
      if ((i & 32767) === 32767) yield;
    }
    const tex = new Data3DTexture(half16, n, n, nz);
    tex.format = RedFormat; tex.type = HalfFloatType;
    tex.minFilter = LinearFilter; tex.magFilter = LinearFilter;
    tex.wrapS = RepeatWrapping; tex.wrapT = RepeatWrapping; tex.wrapR = ClampToEdgeWrapping;
    tex.unpackAlignment = 1; tex.needsUpdate = true;
    // 셰이더 waveColumn 과 같은 식: q = (0.25 + 0.75 fb^⅔)·clamp(e·(v − τ))·(1 + 0.3(1 − χ)·tanh v), fb = (z − 밑면)/두께.
    let qSum = 0;
    const chiScale = 0.3 * (1 - p.chi);
    for (let iz = 0; iz < nz; iz++) {
      const z = zMin + ((iz + 0.5) / nz) * (zMax - zMin);
      const fb = Math.min(1, Math.max(0, (z - p.baseM) / Math.max(p.thickM, 1)));
      const prof = 0.25 + 0.75 * Math.pow(fb, 2 / 3);
      for (let i = iz * n * n; i < (iz + 1) * n * n; i++) {
        const v = vox[i];
        const cVal = p.edge * (v - tau);
        if (cVal > 0) {
          qSum += prof * (cVal >= 1 ? 1 : cVal) * (1 + chiScale * Math.tanh(v));
        }
      }
      if ((iz & 3) === 3) yield;
    }
    const colMean = qSum / vox.length;
    const smallK: Vector4[] = [];
    for (let j = 3; j < OCT; j++) for (const w of W[j]) smallK.push(new Vector4(w.kx, w.ky, w.kz, w.ph));
    return {
      tex, tau, zMin, zMax, halfM: half, chi: p.chi, edge: p.edge, detail: p.detail, baseBump: p.baseBump, smallK,
      // 단계 5(~λ0/32)는 행진 보폭보다 짧아 반짝이는 점으로 깨져 뺍니다(2차 판정).
      smallAmp: [AMP[3] * p.bump, AMP[4] * p.bump, 0], bakeMs: Date.now() - t0,
      stats: { coverMeasured, vMin, vMax }, colMean,
    };
  }
}

/** 한 번에 굽기(하네스 setScene). */
export function bakeWaveField(input: WaveParams): WaveField {
  const g = bakeWaveFieldSteps(input);
  for (;;) { const r = g.next(); if (r.done) return r.value; }
}

/** 조각내 굽기(앱 setSceneAsync) — 약 budgetMs 마다 다음 틀로 넘깁니다. 취소되면 null. */
/** 같은 원시 파동(워클릿 계산)을 두 번 시작하지 않도록 진행 중인 약속을 모아 둠. */
const rawWaveInflight = new Map<string, Promise<Float32Array | null>>();
function startRawWave(
  setup: ReturnType<typeof buildWaveSetup>,
  cancelled?: () => boolean,
  gen?: number,
): Promise<Float32Array | null> {
  const len = setup.n * setup.n * (setup.nz + 1);
  const hit = getCachedRawWave(setup.rawKey, len);
  if (hit) return Promise.resolve(hit);
  let pr = rawWaveInflight.get(setup.rawKey);
  if (!pr) {
    if (cancelled?.() || isNativeBakeGenStale('wave', gen)) return Promise.resolve(null);
    const runWorklet = () => computeRawWaveOnWorklet({
      n: setup.n, nz: setup.nz, half: setup.half, zb: setup.zb, zMin: setup.zMin, zMax: setup.zMax,
      nWarp: setup.nWarp, nAll: setup.nAll,
      wKx: setup.wKx, wKy: setup.wKy, wKz: setup.wKz, wPh: setup.wPh, wPhWarp: setup.wPhWarp,
      wEx: setup.wEx, wEy: setup.wEy, wEz: setup.wEz, wAmp: setup.wAmp,
    });
    pr = (async () => {
      if (cancelled?.() || isNativeBakeGenStale('wave', gen)) return null;
      const t0 = Date.now();
      let raw: Float32Array | null = await nativeWaveRaw(setup, gen);
      if (cancelled?.() || isNativeBakeGenStale('wave', gen)) return null;
      if (raw) {
        perfMark('파동장:네이티브 원시파동', { 칸: `${setup.n}x${setup.n}x${setup.nz}`, ms: Date.now() - t0 });
      } else {
        if (cancelled?.() || isNativeBakeGenStale('wave', gen)) return null;
        raw = await runWorklet();
      }
      if (raw) setCachedRawWave(setup.rawKey, raw);
      return raw;
    })().catch(() => null);
    const key = setup.rawKey;
    pr.then(() => rawWaveInflight.delete(key));
    rawWaveInflight.set(key, pr);
  }
  return pr;
}

/** 폰에서 C++ 네이티브 파동장과 JS 원시 파동이 0칸 차이인지 자가 점검. */
export async function nativeWaveSelfTest(): Promise<string> {
  const setup = buildWaveSetup({
    seed: 1234, ziM: 1200, baseM: 1200, thickM: 900, cover: 0.65, chi: 0.35, nxy: 32, nz: 12, halfM: 12000,
    shearDeg: 250, shear: 0.008, N: 0.01, wStar: 1.5, vstretch: 1, warp: 0.3, spec: 0.85,
  });
  const tN = Date.now();
  const cpp = await nativeWaveRaw(setup);
  const nMs = Date.now() - tN;
  if (!cpp) return 'null';
  const tJ = Date.now();
  const js = new Float32Array(setup.n * setup.n * (setup.nz + 1));
  const evalRow = createWaveRowEval(setup);
  const { n, nz, half, zb, zMin, zMax } = setup;
  const spanXY = 2 * half, invN = 1 / n, invNz = 1 / nz, spanZ = zMax - zMin, n2 = n * n;
  for (let iy = 0; iy < n; iy++) evalRow(-half + (iy + 0.5) * invN * spanXY, zb, js, iy * n);
  for (let iz = 0; iz < nz; iz++) {
    const z = zMin + (iz + 0.5) * invNz * spanZ, sliceOff = n2 + iz * n2;
    for (let iy = 0; iy < n; iy++) evalRow(-half + (iy + 0.5) * invN * spanXY, z, js, sliceOff + iy * n);
  }
  const jMs = Date.now() - tJ;
  let diff = 0, maxd = 0;
  for (let i = 0; i < js.length; i++) {
    if (js[i] !== cpp[i]) { diff++; maxd = Math.max(maxd, Math.abs(js[i] - cpp[i])); }
  }
  return `32x32x12 네이티브 ${nMs}ms vs JS ${jMs}ms, 다른 칸 ${diff}/${js.length}, 최대 차이 ${maxd.toExponential(2)}`;
}

/**
 * 원시 파동(다른 스레드 워클릿에서 계산)을 미리 시작합니다 — 날씨 텍스처를 메인 JS 에서 굽는 동안 동시에 돌도록.
 * 결과는 같은 캐시에 들어가 bakeWaveFieldAsync 가 그대로 씁니다(계산 같음).
 */
export function prefetchWaveRaw(input: WaveParams): void {
  // C++ 프로파일 통합 굽기가 가능하면 6MB 원시 볼륨을 JNI 로 미리 끌어올 필요가 없음
  if (hasNativeWaveBakeProfile()) return;
  try {
    const setup = input.profile && input.profile.length > 0 ? buildWaveSetup(input) : undefined;
    if (setup) void startRawWave(setup);
  } catch { /* 미리 시작 실패는 무시 — 본 굽기가 다시 함 */ }
}

export async function bakeWaveFieldAsync(
  input: WaveParams,
  cancelled: () => boolean,
  budgetMs: number | (() => number) = 12,
  restMs = 0,
  shouldPause?: () => boolean,
  gen?: number,
): Promise<WaveField | null> {
  if (cancelled() || isNativeBakeGenStale('wave', gen)) return null;
  const t0 = Date.now();
  const budget = typeof budgetMs === 'function' ? budgetMs : () => budgetMs;
  const setup = input.profile && input.profile.length > 0 ? buildWaveSetup(input) : undefined;
  if (setup) {
    if (cancelled() || isNativeBakeGenStale('wave', gen)) return null;
    const { p, W, AMP, zMin, zMax, n, nz, half } = setup;
    const nat = await nativeWaveBakeProfile(setup, {
      cover: p.cover,
      chi: p.chi,
      edge: p.edge,
      mix3d: p.mix3d,
      smoothM: p.smoothM,
      smoothZ: p.smoothZ,
      fillM: p.fillM,
      baseM: p.baseM,
      thickM: p.thickM,
      profile: p.profile,
    }, gen);
    if (cancelled() || isNativeBakeGenStale('wave', gen)) return null;
    if (nat) {
      const bakeMs = Date.now() - t0;
      perfMark('파동장:네이티브 프로파일 전체', { 칸: `${n}x${n}x${nz}`, ms: bakeMs });
      const tex = new Data3DTexture(nat.half16, n, n, nz);
      tex.format = RedFormat;
      tex.type = HalfFloatType;
      tex.minFilter = LinearFilter;
      tex.magFilter = LinearFilter;
      tex.wrapS = RepeatWrapping;
      tex.wrapT = RepeatWrapping;
      tex.wrapR = ClampToEdgeWrapping;
      tex.unpackAlignment = 1;
      tex.needsUpdate = true;
      const smallK: Vector4[] = [];
      for (let j = 3; j < OCT; j++) for (const w of W[j]) smallK.push(new Vector4(w.kx, w.ky, w.kz, w.ph));
      return {
        tex,
        tau: 0,
        zMin,
        zMax,
        halfM: half,
        chi: p.chi,
        edge: p.edge,
        detail: p.detail,
        baseBump: p.baseBump,
        smallK,
        smallAmp: [AMP[3] * p.bump, AMP[4] * p.bump, 0],
        bakeMs,
        stats: { coverMeasured: nat.coverMeasured, vMin: nat.vMin, vMax: nat.vMax },
        colMean: nat.colMean,
      };
    }
  }
  if (setup) {
    if (cancelled() || isNativeBakeGenStale('wave', gen)) return null;
    await startRawWave(setup, cancelled, gen);
    if (cancelled() || isNativeBakeGenStale('wave', gen)) return null;
  }
  if (cancelled()) return null;
  const g = bakeWaveFieldSteps(input, setup);
  let t = Date.now();
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
    if (Date.now() - t >= budget()) {
      await new Promise<void>(res => setTimeout(res, restMs));
      while (shouldPause?.() && !cancelled()) {
        await new Promise<void>(res => setTimeout(res, 80));
      }
      if (cancelled()) { return null; }
      t = Date.now();
    }
  }
}

type PatchableMaterial = { fragmentShader: string; uniforms: Record<string, { value: unknown }>; needsUpdate: boolean };

const DUMMY = (() => { const t = new Data3DTexture(new Uint16Array([0]), 1, 1, 1); t.format = RedFormat; t.type = HalfFloatType; t.needsUpdate = true; return t; })();

const WEATHER_ANCHOR = '  return weather;\n}\n\nvec4 getLayerDensity';
const MEDIA_ANCHOR = '  // Apply the density profiles.';

/** 두 패스(구름·그림자)에 늘 걸어 둡니다. waveOn 0 이면 원래 경로. 종류 패치(genusOrigin 등) 뒤에 불러야 합니다. */
export function patchWaveShader(mat: PatchableMaterial): void {
  let src = mat.fragmentShader;
  if (!src.includes(WEATHER_ANCHOR) || !src.includes(MEDIA_ANCHOR)) throw new Error('cloudWave: shader anchor missing');
  const decl = [
    'uniform sampler3D waveTex;', 'uniform vec4 waveBox;', 'uniform vec4 waveP;',
    'uniform vec2 waveDriftM;',
    `uniform vec4 waveK[${NSMALL}];`, 'uniform vec3 waveAmp;',
    // 셰이더 안 작은 파동(혹): 단계마다 |합| 을 접어 둥근 혹 사이에 날카로운 골(2|z| − 평균)
    '#define WAVE_FIELD 1',
    // 기둥 적분(두-흐름 확산광 diffuse 4 용): 표본 기둥의 파동 장 밀도(모양 잡음·혹 없음)를 12 점으로 — x = 표본 위, y = 전체(층 높이 비 단위 평균).
    // 확산광이 레인 종류(ns) 날씨 무늬로 기둥을 세면 실제 덱과 다른 판·절벽 무늬가 그려졌음(2026-11-12).
    'vec2 waveColumn(vec3 position, float hf0) {',
    '  vec3 wd = position - genusOrigin;',
    '  vec2 wxy = (vec2(dot(wd, genusEast), dot(wd, genusNorth)) + waveDriftM) / (2.0 * waveBox.x) + 0.5;',
    '  float a = 0.0, t = 0.0;',
    '  for (int i = 0; i < 12; ++i) {',
    '    float hf = (float(i) + 0.5) / 12.0;',
    '    float wv = texture(waveTex, vec3(wxy, hf)).r;',
    '    float z = mix(minLayerHeights.x, maxLayerHeights.x, hf);',
    '    float fb = clamp((z - waveBox.y) / max(waveBox.z, 1.0), 0.0, 1.0);',
    '    float q = (0.25 + 0.75 * pow(fb, 0.6667)) * clamp(waveP.z * (wv - waveP.x), 0.0, 1.0) * (1.0 + 0.3 * (1.0 - waveP.y) * tanh(wv));',
    '    t += q;',
    '    a += q * step(hf0, hf);',
    '  }',
    '  return vec2(a, t) / 12.0;',
    '}',
    'float waveSmall(vec3 q) {',
    '  float b = 0.0;',
    '  for (int j = 0; j < 3; j++) {',
    '    float f = 0.0;',
    `    for (int m = 0; m < ${PER}; m++) { vec4 k = waveK[j * ${PER} + m]; f += cos(dot(k.xyz, q) + k.w); }`,
    `    b += waveAmp[j] * (2.0 * abs(f) * ${(1 / Math.sqrt(PER / 2)).toFixed(6)} - 1.5958);`,
    '  }',
    '  return b;',
    '}',
    '',
  ].join('\n');
  // 빈 칸 건너뛰기를 막으려고 레인 0 의 날씨 밀도를 층 안에서 1 로. ⚠ 선언(decl)을 넣기 **전에** — 선언이 이 앵커 사이에 끼면 치환이 조용히
  // 실패해, 그리는 행진이 레인 종류(ns) 무늬 바깥을 빈 칸으로 건너뛰어 그 무늬 윤곽이 거대한 도형으로 보였음(2026-11-12).
  // waveOn 은 sampleWeather 에서도 쓰므로 그보다 앞에 선언.
  src = src.replace('WeatherSample sampleWeather(', 'uniform float waveOn;\nWeatherSample sampleWeather(');
  const before = src;
  src = src.replace(WEATHER_ANCHOR, '  if (waveOn > 0.5) { float wIn = step(0.0, weather.heightFraction.x) * step(weather.heightFraction.x, 1.0); weather.density.x = wIn; }\n' + WEATHER_ANCHOR);
  if (src === before) throw new Error('cloudWave: weather anchor replace failed');
  src = src.replace('vec4 getLayerDensity', decl + 'vec4 getLayerDensity');
  src = src.replace(MEDIA_ANCHOR, [
    '  if (waveOn > 0.5) {',
    '    vec3 wd = position - genusOrigin;',
    '    vec2 wxy = vec2(dot(wd, genusEast), dot(wd, genusNorth)) + waveDriftM;',
    '    float whf = clamp(weather.heightFraction.x, 0.0, 1.0);',
    '    float wz = mix(minLayerHeights.x, maxLayerHeights.x, whf);',
    '    vec3 wuv = vec3(wxy / (2.0 * waveBox.x) + 0.5, whf);',
    '    float wv = texture(waveTex, wuv).r;',
    '    float ws = wv - waveP.x;',
    '    // 작은 파동은 표면 근처에서만(속과 먼 바깥은 계산 생략)',
    '    float wfb = clamp((wz - waveBox.y) / max(waveBox.z, 1.0), 0.0, 1.0);',
    '    // 혹은 밑면에서 꺼지고 옆·꼭대기에서 켜짐(평평한 밑면, 꽃양배추 윗면)',
    '    if (ws > -1.2 && ws < 0.6) ws += waveP.y * mix(smoothstep(0.0, 0.3, wfb), 1.0, waveBox.w) * waveSmall(vec3(wxy, wz));',
    // 가장자리 헝클기(2026-12-03): 덮임/틈 경계(ws≈0)에서만 두 크기의 잡음으로 문턱을 흔들어 찢기고 흩어진 윤곽으로. 폭은 가장자리
    // 경사(1/edge)에 비례, 경계에서 멀수록 가우스로 0 — 속·바깥은 그대로(분기 없음).
    // 평균 치우침이 없게 같은 잡음 두 표본의 차를 씀(텍스처 평균이 0.5 가 아님).
    '    float wrA = texture(shapeTexture, position * shapeRepeat * 2.7 + shapeOffset * 1.7).r - texture(shapeTexture, position * shapeRepeat * 2.7 + shapeOffset * 1.7 + vec3(0.37, 0.61, 0.23)).r;',
    '    float wrB = texture(shapeTexture, position * shapeRepeat * 7.3 + shapeOffset * 2.9).r - texture(shapeTexture, position * shapeRepeat * 7.3 + shapeOffset * 2.9 + vec3(0.53, 0.19, 0.71)).r;',
    '    ws += (1.0 * wrA + 0.6 * wrB) / max(waveP.z, 1.0) * exp(-ws * ws * 2.0);',
    '    float wprof = 0.25 + 0.75 * pow(wfb, 0.6667);',
    '    float wc = clamp(waveP.z * ws, 0.0, 1.0);',
    // 표면 깎기(2026-11-12): 다른 구름과 같은 takram 모양 잡음으로, 세기는 대류성 χ 로 0.4(판)~1(뭉게).
    // 눈구름·빙정 커튼처럼 가장자리 기울기(waveP.z = edge)가 낮을수록 바닥을 0.14까지 낮춰 Worley 세포 경계가 뿌옇게 풀어지게 합니다.
    '    float wsh = texture(shapeTexture, position * shapeRepeat + shapeOffset).r;',
    '    float wCarveFloor = clamp(waveP.z * 0.22, 0.14, 0.4);',
    '    wc = remapClamped(wc, (1.0 - wsh) * mix(wCarveFloor, 1.0, waveP.y), 1.0);',
    '    // 가장자리 솜털: takram 잔무늬로 얇은 곳만 깎음(속 wc≈1 은 그대로). 위는 몽글, 아래는 가닥(takram 규칙).',
    '#ifdef SHAPE_DETAIL',
    '    if (waveP.w > 0.0 && wc > 0.0 && wc < 1.0) {',
    '      float wdet = texture(shapeDetailTexture, position * shapeDetailRepeat + shapeDetailOffset).r;',
    '      float wmod = waveP.w * mix(pow(wdet, 6.0), 1.0 - wdet, remapClamped(wfb, 0.2, 0.4));',
    '      wc = remapClamped(wc * 2.0, wmod * 0.5, 1.0);',
    '    }',
    '#endif',
    '    float wq = wprof * wc * (1.0 + 0.3 * (1.0 - waveP.y) * tanh(wv));',
    '    density.x = wq / max(getLayerDensity(weather.heightFraction).x, 1e-3);',
    '  }',
    MEDIA_ANCHOR,
  ].join('\n'));
  mat.fragmentShader = src;
  mat.uniforms.waveOn = { value: 0 };
  mat.uniforms.waveTex = { value: DUMMY };
  mat.uniforms.waveBox = { value: new Vector4(15000, 0, 1000, 0) };
  mat.uniforms.waveP = { value: new Vector4(0, 0, 3, 0) };
  mat.uniforms.waveDriftM = { value: new Vector2(0, 0) };
  mat.uniforms.waveK = { value: Array.from({ length: NSMALL }, () => new Vector4()) };
  mat.uniforms.waveAmp = { value: [0, 0, 0] };
  mat.needsUpdate = true;
}

/** 파동 구름(waveOn)의 바람 이동 오프셋(m)을 갱신합니다. */
export function setWaveDrift(mat: PatchableMaterial, windUKmh: number, windVKmh: number, seconds: number, baseKm?: [number, number] | null): void {
  const u = mat.uniforms;
  const spanM = Math.max(1000, 2 * ((u.waveBox?.value as Vector4 | undefined)?.x ?? 15000));
  const hrs = seconds / 3600;
  const dx = -windUKmh * hrs * 1000 - (baseKm?.[0] ?? 0) * 1000;
  const dy = -windVKmh * hrs * 1000 - (baseKm?.[1] ?? 0) * 1000;
  const wrapM = (v: number) => v - Math.floor(v / spanM) * spanM;
  (u.waveDriftM.value as Vector2).set(wrapM(dx), wrapM(dy));
}

/** 장을 켜거나(field) 끕니다(null). baseM·thickM 은 밑면 높이 기준 밀도 단면용. */
export function setWaveUniforms(mat: PatchableMaterial, field: WaveField | null, baseM = 0, thickM = 1000): void {
  const u = mat.uniforms;
  u.waveOn.value = field ? 1 : 0;
  if (!field) { u.waveTex.value = DUMMY; return; }
  u.waveTex.value = field.tex;
  (u.waveBox.value as Vector4).set(field.halfM, baseM, thickM, field.baseBump);
  (u.waveP.value as Vector4).set(field.tau, field.chi, field.edge, field.detail);
  const ks = u.waveK.value as Vector4[];
  field.smallK.forEach((k, i) => ks[i].copy(k));
  u.waveAmp.value = [...field.smallAmp];
}
