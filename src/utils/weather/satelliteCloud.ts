/**
 * satelliteCloud.ts — 정지위성 적외(Himawari B13, 10.4 µm) 밝기온도로 **구름이 지금 어디에 있는지**를 관측해 운량 동화에 넣습니다(순수 함수).
 *
 * 왜: 예보 고리(관측점 둘레 90 점)는 구름의 **자리**를 25 km 격자의 예보로만 압니다. 예보가 틀린 날은 앱을 켜자마자 눈앞 하늘과 다릅니다.
 * 위성 일사(satelliteIrradiance)는 관측점 한 점의 밝기만 보고 낮에만 됩니다. 적외는 밤낮 모두, 768 km 상자 전체의 구름 위치를 2~5 km 로 봅니다.
 *
 * 자료: 기상청 누리집 Himawari 타일(전구 fd, z5, 256² JPEG, 10 분 간격, 지연 약 6 분). 회색값 → 밝기온도는 같은 시각 NASA GIBS
 * Band13(색표에 °C 명시)과 맞대어 구한 표(`HIMAWARI_TBB_TABLE`, 따뜻한 쪽 직선 맞춤 rms 0.4 °C, 찬 쪽 ±2 °C).
 *
 * 판정(화소마다):
 *  1. 맑은 땅·바다 밝기온도 T_clear = 상자 안 따뜻한 쪽 95 분위를 예보 2 m 기온 [−8, +3] °C 안으로 묶은 값.
 *  2. 구름 확률 p = smoothstep(3, 8, T_clear − TBB) — 3 °C 보다 덜 차가우면 맑음, 8 °C 이상 차가우면 구름.
 *  3. 구름 꼭대기 높이 = 예보 기온 단면에서 TBB 와 같은 온도가 되는 첫 높이(지면 위). 저 < 2 km < 중 < 6.5 km < 상(dataAssimilation 과 같은 경계).
 * 적외는 **꼭대기만** 봅니다. 상층 구름 아래의 중·저층은 보이지 않으므로 그 몫은 예보 값을 쓰고, 보이는 비율만큼만 정밀도를 줍니다.
 * 얇은 권운은 덜 차갑게 보여 중층으로, 밤 지면과 온도가 비슷한 낮은 층운은 맑음으로 보일 수 있습니다 — 습한 밤에는 저층 "맑음" 관측의 무게를 줄입니다.
 *
 * 시간: 위성 시각과 장면 시각의 차이 dt 만큼 층 바람으로 표본 자리를 거슬러 옮기고(라그랑주 이류), 무게를 exp(−|dt|/75 분)으로 줄입니다.
 */
import type { CloudData } from './weather';
import { dynamicBgSigma, pctToLogit, sigmaPctToLogit, solveHuberVariational, type MacroRing, type ObsTerm } from './dataAssimilation';
import { sampleSpatialThermoAt, type SpatialThermoField } from './spatialThermoField';

/** 회색값(0~255) → 밝기온도(°C) 꺾은선. 0~190 은 GIBS 와 맞댄 직선(29.6 − 0.3633 g), 그 아래 찬 쪽은 분위 중앙값. */
export const HIMAWARI_TBB_TABLE: readonly (readonly [number, number])[] = [[0, 29.6], [190, -39.4], [240, -64.6], [255, -72]];
/** 기상청 타일 확대 단계(전구 fd 의 최대) */
export const SAT_TILE_Z = 5;
export const SAT_GRID_N = 128;
export const SAT_GRID_CELL_KM = 6;
const LOW_TOP_M = 2000;
const MID_TOP_M = 6500;
const KM_PER_DEG = 111.32;
/** 위성 관측의 시간 무게 e-접기(분) */
export const SAT_TAU_MIN = 75;
/** 위성 관측 운량 1σ(0~1) */
const SAT_SIGMA = 0.15;

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const smoothstep = (e0: number, e1: number, x: number) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };

export function himawariTbbC(gray: number): number {
  const t = HIMAWARI_TBB_TABLE;
  if (gray <= t[0][0]) return t[0][1];
  for (let i = 1; i < t.length; i++) {
    if (gray <= t[i][0]) { const [g0, c0] = t[i - 1], [g1, c1] = t[i]; return c0 + ((gray - g0) / (g1 - g0)) * (c1 - c0); }
  }
  return t[t.length - 1][1];
}

/** 위경도 → z 단계 웹 메르카토르 전역 화소 좌표(타일 256 px). */
export function lonLatToGlobalPx(lon: number, lat: number, z = SAT_TILE_Z): [number, number] {
  const n = 256 * 2 ** z;
  const s = Math.sin((clamp(lat, -85, 85) * Math.PI) / 180);
  return [((lon + 180) / 360) * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n];
}

/** 관측점 둘레 ±halfKm 상자를 덮는 z 타일 목록 [x, y]. */
export function satTilesFor(lat: number, lon: number, halfKm = (SAT_GRID_N * SAT_GRID_CELL_KM) / 2, z = SAT_TILE_Z): [number, number][] {
  const dLat = halfKm / KM_PER_DEG, dLon = halfKm / (KM_PER_DEG * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  const [x0, y0] = lonLatToGlobalPx(lon - dLon, lat + dLat, z), [x1, y1] = lonLatToGlobalPx(lon + dLon, lat - dLat, z);
  const out: [number, number][] = [];
  for (let ty = Math.floor(y0 / 256); ty <= Math.floor(y1 / 256); ty++) for (let tx = Math.floor(x0 / 256); tx <= Math.floor(x1 / 256); tx++) out.push([tx, ty]);
  return out;
}

/** Himawari 가 비스듬하지 않게 보는 범위(위성 140.7°E, 위도 ±60°·경도 85°E~160°W). */
export function satCoversLocation(lat: number, lon: number): boolean {
  const dl = ((lon - 140.7 + 540) % 360) - 180;
  return Math.abs(lat) <= 60 && Math.abs(dl) <= 58;
}

export interface SatCloudGrid {
  lat: number; lon: number;
  /** 관측 시각(ms, UTC) */
  timeMs: number;
  n: number; cellKm: number;
  /** 밝기온도(°C), 행 0 = 남쪽, 열 = 동쪽으로. 없는 칸 NaN */
  tbb: Float32Array;
}

/** 타일 회색값(z, [x,y] → 256² 회색, 없으면 null)을 관측점 중심 n² 격자로 다시 뽑습니다(쌍선형). */
export function buildSatCloudGrid(lat: number, lon: number, timeMs: number, tileGray: (tx: number, ty: number) => Uint8Array | null, n = SAT_GRID_N, cellKm = SAT_GRID_CELL_KM, z = SAT_TILE_Z): SatCloudGrid {
  const tbb = new Float32Array(n * n).fill(Number.NaN);
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const grayAt = (gx: number, gy: number): number => {
    const tx = Math.floor(gx / 256), ty = Math.floor(gy / 256), t = tileGray(tx, ty);
    if (!t) return Number.NaN;
    return t[clamp(Math.floor(gy - ty * 256), 0, 255) * 256 + clamp(Math.floor(gx - tx * 256), 0, 255)];
  };
  for (let j = 0; j < n; j++) {
    const yKm = (j - n / 2 + 0.5) * cellKm;
    for (let i = 0; i < n; i++) {
      const xKm = (i - n / 2 + 0.5) * cellKm;
      const [px, py] = lonLatToGlobalPx(lon + xKm / (KM_PER_DEG * cosLat), lat + yKm / KM_PER_DEG, z);
      const fx = px - 0.5, fy = py - 0.5, x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0;
      const g00 = grayAt(x0, y0), g10 = grayAt(x0 + 1, y0), g01 = grayAt(x0, y0 + 1), g11 = grayAt(x0 + 1, y0 + 1);
      const g = (g00 * (1 - ax) + g10 * ax) * (1 - ay) + (g01 * (1 - ax) + g11 * ax) * ay;
      if (Number.isFinite(g)) tbb[j * n + i] = himawariTbbC(g);
    }
  }
  return { lat, lon, timeMs, n, cellKm, tbb };
}

/** 장면 재구성 키용 거친 서명: 3×3 블록마다 "상자 95 분위보다 6 °C 이상 차가운 칸" 비율을 10 % 눈금으로. */
export function satCloudSignature(g: SatCloudGrid): string {
  const p95 = warmQuantile(g, 0.95, Infinity);
  if (!Number.isFinite(p95)) return '';
  let sig = '';
  const b = g.n / 3;
  for (let by = 0; by < 3; by++) for (let bx = 0; bx < 3; bx++) {
    let c = 0, m = 0;
    for (let j = Math.floor(by * b); j < Math.floor((by + 1) * b); j++) for (let i = Math.floor(bx * b); i < Math.floor((bx + 1) * b); i++) {
      const t = g.tbb[j * g.n + i]; if (!Number.isFinite(t)) continue; m++; if (p95 - t >= 6) c++;
    }
    sig += m ? Math.round((c / m) * 10) : '-';
  }
  return sig;
}

/** 중심 radiusKm 안 밝기온도의 q 분위(따뜻한 쪽 = 맑은 땅·바다 기준). */
function warmQuantile(g: SatCloudGrid, q: number, radiusKm: number): number {
  const vals: number[] = [];
  for (let j = 0; j < g.n; j++) for (let i = 0; i < g.n; i++) {
    const t = g.tbb[j * g.n + i]; if (!Number.isFinite(t)) continue;
    const x = (i - g.n / 2 + 0.5) * g.cellKm, y = (j - g.n / 2 + 0.5) * g.cellKm;
    if (x * x + y * y <= radiusKm * radiusKm) vals.push(t);
  }
  if (vals.length < 16) return Number.NaN;
  vals.sort((a, b) => a - b);
  return vals[Math.min(vals.length - 1, Math.floor(q * vals.length))];
}

export interface SatContext {
  /** 맑은 하늘 밝기온도(°C) */
  tClearC: number;
  /** 지면 위 높이(m) 오름차순 기온 단면 */
  profile: { hAgl: number; tC: number }[];
}

/** 관측점 예보(2 m 기온·기압면 기온 단면)로 판정 문맥을 만듭니다. 단면이 없으면 표준 대기(6.5 K/km). */
export function satContext(g: SatCloudGrid, obs: CloudData, groundM: number): SatContext | null {
  const p95 = warmQuantile(g, 0.95, 250);
  const pLocal = warmQuantile(g, 0.85, 60);
  const refWarm = Number.isFinite(pLocal) && Number.isFinite(p95)
    ? Math.min(p95, pLocal + 1.5)
    : Number.isFinite(p95) ? p95 : pLocal;
  const t2 = obs.t2mC;
  const tClearC = t2 != null && Number.isFinite(t2) ? (Number.isFinite(refWarm) ? clamp(refWarm, t2 - 8, t2 + 3) : t2) : refWarm;
  if (!Number.isFinite(tClearC)) return null;
  const hs = obs.profileHeightM, ts = obs.profileTempC;
  const profile: { hAgl: number; tC: number }[] = [];
  if (hs && ts) for (let i = 0; i < Math.min(hs.length, ts.length); i++) if (Number.isFinite(hs[i]) && Number.isFinite(ts[i]) && hs[i] - groundM > 0) profile.push({ hAgl: hs[i] - groundM, tC: ts[i] });
  profile.sort((a, b) => a.hAgl - b.hAgl);
  if (profile.length < 3) {
    profile.length = 0;
    for (let h = 0; h <= 16000; h += 1000) profile.push({ hAgl: h, tC: tClearC - 6.5 * (h / 1000) });
  }
  return { tClearC, profile };
}

/** 밝기온도 → 구름 꼭대기 지면 위 높이(m): 단면을 아래부터 올라가 처음 TBB 이하가 되는 높이(선형 보간). */
export function cloudTopAglM(tbbC: number, ctx: SatContext): number {
  const p = ctx.profile;
  let prevH = 0, prevT = ctx.tClearC;
  for (const q of p) {
    if (q.tC <= tbbC) return prevT === q.tC ? q.hAgl : prevH + ((prevT - tbbC) / (prevT - q.tC)) * (q.hAgl - prevH);
    prevH = q.hAgl; prevT = q.tC;
  }
  return p.length ? p[p.length - 1].hAgl : 12000;
}

export interface SatFootprint {
  /** 꼭대기가 저·중·상층인 구름이 덮은 비율(0~1) */
  low: number; mid: number; high: number;
  /** 유효 칸 비율(0~1) */
  valid: number;
}

/** (xKm, yKm) 둘레 radiusKm 안 칸들의 층별 꼭대기 구름 비율. */
export function satFootprint(g: SatCloudGrid, ctx: SatContext, xKm: number, yKm: number, radiusKm: number): SatFootprint | null {
  const r = Math.max(radiusKm, g.cellKm * 0.75);
  const ci = xKm / g.cellKm + g.n / 2 - 0.5, cj = yKm / g.cellKm + g.n / 2 - 0.5, rc = r / g.cellKm;
  let low = 0, mid = 0, high = 0, m = 0, tot = 0;
  for (let j = Math.ceil(cj - rc); j <= Math.floor(cj + rc); j++) for (let i = Math.ceil(ci - rc); i <= Math.floor(ci + rc); i++) {
    if ((i - ci) ** 2 + (j - cj) ** 2 > rc * rc) continue;
    tot++;
    if (i < 0 || j < 0 || i >= g.n || j >= g.n) continue;
    const t = g.tbb[j * g.n + i]; if (!Number.isFinite(t)) continue;
    m++;
    // 차가운 바다·산능선(맑은 땅보다 3~4°C 낮음)을 저층 구름으로 오인하지 않도록 대비 문턱 완화
    const p = smoothstep(4.5, 9.5, ctx.tClearC - t);
    if (p <= 0) continue;
    const h = cloudTopAglM(t, ctx);
    if (h < LOW_TOP_M) low += p; else if (h < MID_TOP_M) mid += p; else high += p;
  }
  if (!m) return null;
  return { low: low / m, mid: mid / m, high: high / m, valid: m / Math.max(1, tot) };
}

/** 위성 시각과 장면 시각 차이의 무게(0~1). */
export const satTimeWeight = (sceneMs: number, satMs: number) => Math.exp(-Math.abs(sceneMs - satMs) / (SAT_TAU_MIN * 60_000));

export interface SatBandObs { pct: number; vis: number }

/** 꼭대기 비율 → 층별 관측 운량(%)·보이는 비율. 위 층에 가린 몫은 배경(예보) 운량으로 채웁니다. */
export function satBandObs(fp: SatFootprint, bgLowPct: number, bgMidPct: number): { low: SatBandObs; mid: SatBandObs; high: SatBandObs } {
  const hi = fp.high, mi = fp.mid;
  return {
    high: { pct: 100 * hi, vis: fp.valid },
    mid: { pct: 100 * mi + hi * clamp(bgMidPct, 0, 100), vis: fp.valid * (1 - hi) },
    low: { pct: 100 * fp.low + (mi + hi) * clamp(bgLowPct, 0, 100), vis: fp.valid * (1 - mi - hi) },
  };
}

const term = (o: SatBandObs, w: number): ObsTerm | null => {
  if (o.vis * w <= 0.03) return null;
  const sigmaU = sigmaPctToLogit(SAT_SIGMA);
  return { yLogit: pctToLogit(clamp(o.pct, 0, 100)), precision: (o.vis * o.vis * w) / (sigmaU * sigmaU), sigmaU, label: 'IR' };
};

type Wind = { u: number; v: number };
const windsOf = (obs: CloudData): Record<'low' | 'mid' | 'high', Wind> => {
  const f = (x?: number) => (x != null && Number.isFinite(x) ? x : 0);
  return { low: { u: f(obs.windULow), v: f(obs.windVLow) }, mid: { u: f(obs.windUMid), v: f(obs.windVMid) }, high: { u: f(obs.windUHigh), v: f(obs.windVHigh) } };
};

/** 습한 밤 저층 "맑음" 관측은 낮은 층운·안개를 놓칠 수 있어 무게를 연속적으로 줄입니다. */
const lowClearTrust = (obsPct: number, bgPct: number, night: boolean | number, rh?: number) => {
  const nightW = typeof night === 'number' ? clamp(night, 0, 1) : (night ? 1 : 0);
  if (nightW <= 0 || obsPct >= bgPct) return 1;
  const rhW = smoothstep(78, 90, rh ?? 0);
  const clearW = smoothstep(0, 15, bgPct - obsPct);
  return 1 - 0.75 * nightW * rhW * clearW;
};

export interface SatObserverTerms { low: ObsTerm[]; mid: ObsTerm[]; high: ObsTerm[] }

/** 관측점(반경 15 km) 위성 관측 항 — assimilateObserverWeather 의 extraTerms 로 넘깁니다. */
export function satObserverTerms(g: SatCloudGrid, obs: CloudData, groundM: number, sceneMs: number, night: boolean | number): SatObserverTerms | null {
  const w = satTimeWeight(sceneMs, g.timeMs);
  if (w < 0.05) return null;
  const ctx = satContext(g, obs, groundM);
  if (!ctx) return null;
  const dtH = (sceneMs - g.timeMs) / 3600_000, wd = windsOf(obs);
  const out: SatObserverTerms = { low: [], mid: [], high: [] };
  for (const band of ['low', 'mid', 'high'] as const) {
    const fp = satFootprint(g, ctx, -wd[band].u * dtH, -wd[band].v * dtH, 15);
    if (!fp) continue;
    const o = satBandObs(fp, obs.low ?? 0, obs.mid ?? 0)[band];
    const t = term(o, w * (band === 'low' ? lowClearTrust(o.pct, obs.low ?? 0, night, obs.humidity) : 1));
    if (t) out[band].push(t);
  }
  return out.low.length + out.mid.length + out.high.length ? out : null;
}

/** 거시 고리 점마다 위성 관측으로 운량을 동화합니다(METAR 고리 동화 뒤, 관측점 정박 앞). 표본 반경은 거리에 따라 8~36 km. */
export function assimilateSatRing(
  ring: MacroRing,
  g: SatCloudGrid,
  obs: CloudData,
  groundM: number,
  knotMs: number,
  night: boolean | number,
  spatialThermo?: SpatialThermoField | null,
): { ring: MacroRing; used: number } {
  const w = satTimeWeight(knotMs, g.timeMs);
  const ctx = w >= 0.05 ? satContext(g, obs, groundM) : null;
  if (!ctx) return { ring, used: 0 };
  const dtH = (knotMs - g.timeMs) / 3600_000, wd = windsOf(obs);
  const bg = { low: dynamicBgSigma(obs.spreadLow), mid: dynamicBgSigma(obs.spreadMid), high: dynamicBgSigma(obs.spreadHigh) };
  const obsT2m = obs.t2mC != null && Number.isFinite(obs.t2mC) ? obs.t2mC : ctx.tClearC;
  const obsSpatial = spatialThermo ? sampleSpatialThermoAt(spatialThermo, 0, 0) : null;
  let used = 0;
  const pointAt = (b: 'low' | 'mid', d: number, az: number): number | null => {
    const pts = ring[b]; if (!pts) return null;
    let best: number | null = null, bd = Infinity;
    for (const q of pts) { const e = Math.abs(q.distance - d) + Math.abs(((q.azimuthOffset - az + 540) % 360) - 180) * 0.5; if (e < bd) { bd = e; best = q.cover; } }
    return bd < 5 ? best : null;
  };
  const localCtxAt = (xKm: number, yKm: number): { ctx: SatContext; rhLow: number | undefined } => {
    if (!spatialThermo || !obsSpatial) return { ctx, rhLow: obs.humidity };
    const loc = sampleSpatialThermoAt(spatialThermo, xKm, yKm);
    const dT2m = clamp(loc.t2mC - obsT2m, -12, 12);
    const dTLow = clamp(loc.tLowC - obsSpatial.tLowC, -10, 10);
    const dTMid = clamp(loc.tMidC - obsSpatial.tMidC, -10, 10);
    const localProfile = ctx.profile.map(q => ({
      hAgl: q.hAgl,
      tC: q.tC + (q.hAgl < 2500 ? dTLow : dTMid),
    }));
    return { ctx: { tClearC: ctx.tClearC + dT2m, profile: localProfile }, rhLow: loc.rhLowPct };
  };
  const doBand = (band: 'low' | 'mid' | 'high') => ring[band]?.map(p => {
    const az = ((p.azimuthOffset ?? 0) * Math.PI) / 180, d = p.distance ?? 0;
    const xKm = d * Math.sin(az), yKm = d * Math.cos(az);
    const loc = localCtxAt(xKm, yKm);
    const fp = satFootprint(g, loc.ctx, xKm - wd[band].u * dtH, yKm - wd[band].v * dtH, clamp(6 + 0.1 * d, 8, 36));
    if (!fp) return p;
    const bgLow = 100 * (band === 'low' ? p.cover : pointAt('low', d, p.azimuthOffset) ?? (obs.low ?? 0) / 100);
    const bgMid = 100 * (band === 'mid' ? p.cover : pointAt('mid', d, p.azimuthOffset) ?? (obs.mid ?? 0) / 100);
    const o = satBandObs(fp, bgLow, bgMid)[band];
    const t = term(o, w * (band === 'low' ? lowClearTrust(o.pct, bgLow, night, loc.rhLow) : 1));
    if (!t) return p;
    used++;
    return { ...p, cover: clamp(solveHuberVariational(100 * p.cover, bg[band], [t]).pct / 100, 0, 1) };
  });
  const low = doBand('low'), mid = doBand('mid'), high = doBand('high');
  return { ring: { ...ring, ...(low ? { low } : {}), ...(mid ? { mid } : {}), ...(high ? { high } : {}) }, used };
}
