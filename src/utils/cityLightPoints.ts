/**
 * cityLightPoints.ts — 건물 데이터가 닿지 않는 먼 곳(30 km~)의 도시 불빛 점을 밤 불빛 지도(0.1° 칸)에서 뽑습니다.
 *
 * 칸 하나 = 도시 한 덩어리. 칸의 밝기 L(0~1)과 거리 d 로 점 개수·세기를 정하고, 칸 안 위치는 칸 해시로 흩뿌려 격자 무늬가 안 보이게 합니다.
 * 세기는 점광원 거리 제곱 반비례(L·면적/d²)를 눈의 로그 감각에 맞춰 제곱근으로 누그러뜨렸습니다.
 * 고도는 모릅니다(세계 거친 DEM 이 칸보다 거칠다) — 도시는 대개 낮은 곳이라 해수면 위 수십 m 로 두고,
 * 눈에 닿는지는 정점 셰이더가 지구 곡률(수평선 거리)로 가릅니다.
 */
import { lonLatToEastSouth } from './farBuildings';
import type { NightLights } from './cityLightMap';

export interface CityLightPointData {
  /** [eastM, localY, southM] × count */
  positions: Float32Array;
  /** [점멸 문턱(0..1), 색 씨앗(0..1)] × count */
  seeds: Float32Array;
  /** 점마다 세기(0..~1.6) */
  amps: Float32Array;
  count: number;
}

function hash01(a: number, b: number, c: number): number {
  const x = Math.sin(a * 12.9898 + b * 78.233 + c * 37.719) * 43758.5453;
  return x - Math.floor(x);
}

const CELL_DEG = 0.1;

export function buildCityLightPoints(
  map: NightLights,
  lat0: number,
  lon0: number,
  opts: { minDistKm?: number; maxDistKm?: number; maxPoints?: number; minL?: number } = {},
): CityLightPointData | null {
  const minDistKm = opts.minDistKm ?? 24;
  const maxDistKm = opts.maxDistKm ?? 330;
  const maxPoints = opts.maxPoints ?? 14000;
  const minL = opts.minL ?? 0.012;
  const cosLat = Math.max(0.05, Math.cos((lat0 * Math.PI) / 180));
  const dLat = maxDistKm / 111.2;
  const dLon = maxDistKm / (111.2 * cosLat);
  const row0 = Math.max(0, Math.floor(((90 - (lat0 + dLat)) / 180) * map.h));
  const row1 = Math.min(map.h - 1, Math.ceil(((90 - (lat0 - dLat)) / 180) * map.h));
  const col0 = Math.floor(((lon0 - dLon + 180) / 360) * map.w);
  const col1 = Math.ceil(((lon0 + dLon + 180) / 360) * map.w);

  interface Cell { amp: number; k: number; lat: number; lon: number; dKm: number; ix: number; iy: number }
  const cells: Cell[] = [];
  for (let y = row0; y <= row1; y++) {
    const lat = 90 - ((y + 0.5) / map.h) * 180;
    for (let x = col0; x <= col1; x++) {
      const xm = ((x % map.w) + map.w) % map.w;
      const v = map.data[y * map.w + xm] / 255;
      const L = v * v;
      if (L < minL) continue;
      const lon = (x + 0.5) / map.w * 360 - 180;
      const [eKm, sKm] = lonLatToEastSouth(lat0, lon0, lat, lon).map(m => m / 1000) as [number, number];
      const dKm = Math.hypot(eKm, sKm);
      if (dKm < minDistKm || dKm > maxDistKm) continue;
      // 점광원 거리 제곱 반비례(30 km 기준)를 제곱근으로 누그러뜨림 — 칸 면적은 위도 코사인으로 줄어듭니다.
      const areaF = Math.cos((lat * Math.PI) / 180) / cosLat;
      const flux = (L * areaF) / ((dKm / 30) * (dKm / 30));
      const amp = Math.min(1.6, Math.sqrt(flux) * 0.95);
      if (amp < 0.03) continue;
      const k = Math.max(1, Math.min(14, Math.round(1.5 + Math.sqrt(L) * 14)));
      cells.push({ amp, k, lat, lon, dKm, ix: xm, iy: y });
    }
  }
  if (cells.length === 0) return null;
  cells.sort((a, b) => b.amp * b.k - a.amp * a.k);

  const pos: number[] = [];
  const seed: number[] = [];
  const amps: number[] = [];
  let count = 0;
  for (const c of cells) {
    if (count >= maxPoints) break;
    // 한 칸을 k 개로 나눠도 총 밝기는 amp 에 가깝게(분할 세기는 1/k^0.3 — 점이 작아 1/√k 면 너무 어두움).
    const ampEach = c.amp / Math.pow(c.k, 0.3);
    for (let i = 0; i < c.k && count < maxPoints; i++) {
      const h1 = hash01(c.ix, c.iy, i + 1);
      const h2 = hash01(c.ix + 3.1, c.iy - 7.7, i + 5);
      const h3 = hash01(c.ix - 9.3, c.iy + 2.9, i + 13);
      const h4 = hash01(c.ix + 5.5, c.iy + 8.1, i + 29);
      // 도심 쪽으로 몰리게(칸 중앙 가중): 균등 분포의 제곱을 섞어 가장자리 점을 줄입니다.
      const jx = (h1 - 0.5) * (0.35 + 0.65 * h3 * h3);
      const jy = (h2 - 0.5) * (0.35 + 0.65 * h3 * h3);
      const lat = c.lat + jy * CELL_DEG;
      const lon = c.lon + (jx * CELL_DEG);
      const [eastM, southM] = lonLatToEastSouth(lat0, lon0, lat, lon);
      pos.push(eastM, 12 + h4 * 120, southM);
      seed.push(h3, h4);
      amps.push(ampEach * (0.7 + 0.6 * h1));
      count++;
    }
  }
  if (count === 0) return null;
  return {
    positions: new Float32Array(pos),
    seeds: new Float32Array(seed),
    amps: new Float32Array(amps),
    count,
  };
}
