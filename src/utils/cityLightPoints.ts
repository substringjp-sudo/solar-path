/**
 * cityLightPoints.ts — 건물 데이터가 닿지 않는 먼 곳(30 km~)의 도시 불빛 점을 밤 불빛 지도(0.1° 칸)에서 뽑습니다.
 *
 * 칸 하나 = 도시 한 덩어리. 칸의 밝기 L(0~1)과 거리 d 로 점 개수·세기를 정하고, 칸 안 위치는 칸 해시로 흩뿌려 격자 무늬가 안 보이게 합니다.
 * 칸은 건물 여럿의 불빛 합이라 건물 불빛 한 개보다 밝고 크게(세기 0.6+2.6√L, 크기 2.4+3.6√L 배), 거리 감쇠는 완만하게.
 * 고도는 모릅니다(세계 거친 DEM 이 칸보다 거칠다) — 도시는 대개 낮은 곳이라 해수면 위 수십 m 로 두고,
 * 눈에 닿는지는 정점 셰이더가 지구 곡률(수평선 거리)로 가릅니다.
 */
import { lonLatToEastSouth } from './farBuildings';
import { lightAt, type NightLights } from './cityLightMap';
import { lonLatToTileXY } from './mvtTiles';

export interface CityLightPointData {
  /** [eastM, localY, southM] × count */
  positions: Float32Array;
  /** [점멸 문턱(0..1), 색 씨앗(0..1)] × count */
  seeds: Float32Array;
  /** 점마다 세기(건물 불빛 1개 = 1) */
  amps: Float32Array;
  /** 점마다 크기(건물 불빛 점 크기 배수) */
  sizes: Float32Array;
  /** 1 = 틈 메우기 점(1~36 km, 지형 고도 따름·바다 위 제외), 0 = 먼 도시 점(24 km~, 해수면) */
  mids: Float32Array;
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
  opts: { minDistKm?: number; maxDistKm?: number; maxPoints?: number; minL?: number; coveredTiles?: ReadonlySet<string> } = {},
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

  interface Cell { amp: number; size: number; k: number; lat: number; lon: number; dKm: number; ix: number; iy: number }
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
      // 칸 하나는 건물 수백~수천 채의 불빛 합이라 건물 불빛 한 개(=1)보다 훨씬 밝고 큽니다.
      // 거리 감쇠는 점광원 d⁻² 가 아니라 완만하게(d⁻⁰·⁷): 가까운 도시는 면으로 번져 보이고 멀리서도 작은 점으로는 남습니다.
      const areaF = Math.cos((lat * Math.PI) / 180) / cosLat;
      const rel = L * areaF;
      const df = Math.pow(30 / dKm, 0.7);
      const amp = (0.6 + 2.6 * Math.sqrt(rel)) * df;
      const size = Math.min(8, (2.4 + 3.6 * Math.sqrt(rel))) * Math.pow(30 / dKm, 0.25);
      if (amp < 0.04) continue;
      const k = Math.max(1, Math.min(14, Math.round(1.5 + Math.sqrt(L) * 14)));
      cells.push({ amp, size, k, lat, lon, dKm, ix: xm, iy: y });
    }
  }
  if (cells.length === 0) return null;
  cells.sort((a, b) => b.amp * b.k - a.amp * a.k);

  const pos: number[] = [];
  const seed: number[] = [];
  const amps: number[] = [];
  const sizes: number[] = [];
  const mids: number[] = [];
  let count = 0;
  for (const c of cells) {
    if (count >= maxPoints) break;
    // 한 칸을 k 개로 나눠도 총 밝기는 amp 에 가깝게(분할 세기는 1/k^0.3 — 점이 작아 1/√k 면 너무 어두움).
    const ampEach = c.amp / Math.pow(c.k, 0.15);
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
      sizes.push(c.size * (0.85 + 0.3 * h2));
      mids.push(0);
      count++;
    }
  }
  // 틈 메우기: 가까운 건물(1 km 안)과 건물 불빛 타일이 닿는 곳 사이·바깥(1.2~36 km)은 건물 자료가 비어 어둡습니다.
  // 빛지도(쌍선형으로 부드럽게)가 밝은 곳에 고리 모양 성긴 격자(간격 = max(250 m, 거리의 3%))로 점을 놓고,
  // 이미 건물 불빛 타일이 읽힌 곳은 비웁니다. 높이는 정점 셰이더가 지형 고도를 따라가고, 바다 위는 거릅니다.
  {
    const covered = opts.coveredTiles;
    const midMax = 14000 + 9000;
    let midCount = 0;
    for (let r = 1200, ring = 0; r < 36000 && count < midMax; ring++) {
      const stepM = Math.max(250, r * 0.03);
      const n = Math.max(6, Math.round((2 * Math.PI * r) / stepM));
      for (let j = 0; j < n && midCount < 9000; j++) {
        const h1 = hash01(ring, j, 71), h2 = hash01(ring + 3.3, j - 5.1, 83), h3 = hash01(ring - 7.7, j + 2.2, 97), h4 = hash01(ring + 1.9, j + 8.4, 101);
        const az = ((j + h1) / n) * 2 * Math.PI;
        const rr = r + (h2 - 0.5) * stepM;
        const eastM = Math.sin(az) * rr, southM = -Math.cos(az) * rr;
        const lat = lat0 - southM / 111200;
        const lon = lon0 + eastM / (111200 * cosLat);
        const L = lightAt(map, lat, lon);
        if (L < 0.02 || h3 > Math.min(1, L * 2.5)) continue;
        if (covered && covered.size > 0) {
          const t = lonLatToTileXY(lat, lon, 14);
          if (covered.has(`${t.z}/${t.x}/${t.y}`)) continue;
        }
        const w = L * (stepM / 250);
        pos.push(eastM, 6 + h4 * 40, southM);
        seed.push(h3 * 0.999, h4);
        amps.push(Math.min(1.7, 0.35 + 1.0 * Math.sqrt(w)) * (0.75 + 0.5 * h1));
        sizes.push(Math.min(6.5, 1.9 + 1.2 * Math.sqrt(w)) * (0.9 + 0.2 * h2));
        mids.push(1);
        count++; midCount++;
      }
      r += stepM;
    }
  }
  if (count === 0) return null;
  return {
    positions: new Float32Array(pos),
    seeds: new Float32Array(seed),
    amps: new Float32Array(amps),
    sizes: new Float32Array(sizes),
    mids: new Float32Array(mids),
    count,
  };
}
