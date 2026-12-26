/**
 * groundAlbedo.ts — 땅이 빛을 되비추는 비율(눈에 보이는 빛)의 세계 지도. 자료 · 식 · 형식은 tools/ground/README.md.
 * 파일은 groundAlbedoAsset.ts 가 읽어 넘기고(primeGroundAlbedo), 여기서는 필요한 20° 조각만 풀어 관측점 둘레 33곳의 값을 냅니다.
 */
import { unzlibSync } from 'fflate';

/** 관측점 둘레 표의 거리(km). 뒤의 둘은 둘레 날씨(REGION_RINGS_KM)와 같은 자리 */
export const GROUND_RINGS_KM = [6, 20, 50, 140] as const;
/** 가운데 1 + 8방위 × 4거리. 순서: 0 = 관측점, 1 + 4k + i = 방위 k × 45°(북 → 동)의 i 번째 거리 */
export const GROUND_SPOTS = 1 + 8 * GROUND_RINGS_KM.length;
const TILES = 162, WN = 200, LN = 100, KM = 111.195;

export interface GroundSpots {
  /** 물(바다 · 호수)의 넓이 비율 */
  water: number[];
  /** 눈이 없는 땅의 1월 · 7월 값, 눈에 덮였을 때의 값(숲은 낮고 들판은 높음). 땅이 없으면 0 */
  jan: number[]; jul: number[]; snow: number[];
}

let file: Uint8Array | null = null;
let offsets: Uint32Array | null = null;
const tiles = new Map<number, Uint8Array | null>();
let last: { key: string; v: GroundSpots } | null = null;

export function primeGroundAlbedo(bytes: Uint8Array): void {
  if (bytes.length < 4 + 4 * (TILES + 1) || String.fromCharCode(...bytes.subarray(0, 4)) !== 'GAL1') throw new Error('groundAlbedo: 형식이 다름');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  offsets = Uint32Array.from({ length: TILES + 1 }, (_, i) => dv.getUint32(4 + 4 * i, true));
  file = bytes; tiles.clear(); last = null;
}

/** 조각 하나: 물 200×200 뒤에 1월 · 7월 · 눈 100×100 셋. 온통 바다면 null */
function tile(k: number): Uint8Array | null {
  const hit = tiles.get(k);
  if (hit !== undefined) return hit;
  let out: Uint8Array | null = null;
  if (offsets![k + 1] > offsets![k]) {
    out = unzlibSync(file!.subarray(offsets![k], offsets![k + 1]));
    // 줄마다 왼쪽 칸과의 차로 적혀 있음
    for (let p = 0, w = WN; p < out.length; p += w) {
      if (p >= WN * WN) w = LN;
      for (let x = 1; x < w; x++) out[p + x] += out[p + x - 1];
    }
  }
  if (tiles.size >= 9) tiles.delete(tiles.keys().next().value!);
  tiles.set(k, out);
  return out;
}

/** 관측점 둘레 33곳의 땅. 지도를 아직 못 읽었으면 null */
export function groundSpotsAt(lat: number, lon: number): GroundSpots | null {
  if (!file) return null;
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  if (last?.key === key) return last.v;
  const v: GroundSpots = { water: [], jan: [], jul: [], snow: [] };
  const kx = KM * Math.max(0.05, Math.cos((lat * Math.PI) / 180));
  for (let s = 0; s < GROUND_SPOTS; s++) {
    const r = s ? GROUND_RINGS_KM[(s - 1) % 4] : 0, a = s ? (((s - 1) >> 2) * Math.PI) / 4 : 0;
    // 자리마다 그 거리에 맞는 넓이(σ)를 가우스 무게로 평균
    const sig = Math.max(2.5, 0.35 * r);
    let sw = 0, water = 0, land = 0, jan = 0, jul = 0, snow = 0;
    for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) {
      const w = Math.exp(-(i * i + j * j) * 0.32);
      const la = Math.max(-89.99, Math.min(89.99, lat + (r * Math.cos(a) + 0.8 * sig * j) / KM));
      const lo = (((lon + (r * Math.sin(a) + 0.8 * sig * i) / kx + 180) % 360) + 360) % 360, no = 90 - la;
      const tx = Math.min(17, Math.floor(lo / 20)), ty = Math.min(8, Math.floor(no / 20)), t = tile(ty * 18 + tx);
      const fx = lo - tx * 20, fy = no - ty * 20;
      const wet = t ? t[Math.min(WN - 1, Math.floor(fy * 10)) * WN + Math.min(WN - 1, Math.floor(fx * 10))] / 15 : 1;
      sw += w; water += w * wet;
      if (!t || wet >= 1) continue;
      const p = WN * WN + Math.min(LN - 1, Math.floor(fy * 5)) * LN + Math.min(LN - 1, Math.floor(fx * 5)), lw = w * (1 - wet);
      if (!t[p]) continue;
      land += lw; jan += lw * t[p]; jul += lw * t[p + LN * LN]; snow += lw * t[p + 2 * LN * LN];
    }
    const n = land > 0 ? 0.01 / land : 0;
    v.water.push(water / sw); v.jan.push(jan * n); v.jul.push(jul * n); v.snow.push(snow * n);
  }
  last = { key, v };
  return v;
}
