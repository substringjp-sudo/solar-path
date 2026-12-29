/**
 * cloudTopViewCore.ts — CloudTopView(지구본 상공 구름 뷰)에서 사용하는 운량장 상수·굽기·셰이더 상수 치환 헬퍼.
 * 기존 2.5D CloudSlab.ts 제거 후 CloudTopView.ts만 사용하는 순수 TS 유틸을 분리해 유지합니다.
 */
import type { LayerKey } from '../../utils/weather/skyColumn';
import { lowLayerGenus } from '../../utils/weather/cloudPresets';

/** 운량장이 덮는 반경 (km). 상층 지평선(357km)을 담습니다. */
export const SLAB_RANGE_KM = 360;
/** 운량장 텍스처 한 변. 제곱근 사상이라 중심 근처가 촘촘합니다. */
export const SLAB_TEX = 128;

/** 층별 노이즈 셀 크기 (km) */
const CELL_KM: Record<LayerKey, number> = { low: 2.0, mid: 4.2, high: 9.0 };
/** 층별 두께 → 광학두께 배율 */
const TAU_K: Record<LayerKey, number> = { low: 15.0, mid: 8.0, high: 2.8 };
/** 모양장의 유효 중심과 폭 비율 */
const SHAPE_MEAN: Record<LayerKey, number> = { low: 0.5012, mid: 0.4742, high: 0.4181 };
const SHAPE_SIG_RATIO: Record<LayerKey, number> = { low: 0.9446, mid: 1.0569, high: 1.0893 };

export const COVER_KNOTS = [0, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 1];
export const IDENTITY_COVER_REMAP: Record<LayerKey, number[]> = { low: COVER_KNOTS, mid: COVER_KNOTS, high: COVER_KNOTS };
const COVER_REMAP: Record<LayerKey, number[]> = {
  low:  [0, 0.0839, 0.1317, 0.2291, 0.3358, 0.4424, 0.5443, 0.6414, 0.7344, 0.8231, 0.9055, 0.9077, 1],
  mid:  [0, 0.0896, 0.1335, 0.2185, 0.3088, 0.3985, 0.4868, 0.5782, 0.6782, 0.796, 0.9062, 0.9081, 1],
  high: [0, 0.0638, 0.0977, 0.1651, 0.2351, 0.3082, 0.3817, 0.4689, 0.564, 0.6703, 0.7952, 0.8876, 1],
};

function coverRemapGlsl(remap: Record<LayerKey, number[]>): string {
  const K = COVER_KNOTS;
  const fn = (name: string, v: number[]) => {
    if (v.length !== K.length) throw new Error(`cover remap ${name}: ${v.length} values for ${K.length} knots`);
    let s = `float ${name}(float c){\n  c = clamp(c, 0.0, 1.0);\n`;
    for (let i = 1; i < K.length; i++) {
      const seg = `mix(${v[i - 1].toFixed(4)}, ${v[i].toFixed(4)}, (c - ${K[i - 1].toFixed(4)}) / ${(K[i] - K[i - 1]).toFixed(4)})`;
      s += i < K.length - 1 ? `  if (c < ${K[i].toFixed(4)}) return ${seg};\n` : `  return ${seg};\n`;
    }
    return s + '}\n';
  };
  return fn('slab_remapLow', remap.low) + fn('slab_remapMid', remap.mid) + fn('slab_remapHigh', remap.high)
    + 'float slab_coverRemap(int layer, float c){ return layer == 0 ? slab_remapHigh(c) : (layer == 1 ? slab_remapMid(c) : slab_remapLow(c)); }\n';
}

export function substituteSlabConstants(
  src: string,
  v: {
    cell?: Record<LayerKey, number>; tau?: Record<LayerKey, number>;
    shapeMean?: Record<LayerKey, number>; shapeSigRatio?: Record<LayerKey, number>;
    coverRemap?: Record<LayerKey, number[]>;
  } = {},
): string {
  const cell = v.cell ?? CELL_KM, tau = v.tau ?? TAU_K;
  const shapeMean = v.shapeMean ?? SHAPE_MEAN, shapeSigRatio = v.shapeSigRatio ?? SHAPE_SIG_RATIO;
  return src
    .replace(/SLAB_COVER_REMAP_FNS/g, coverRemapGlsl(v.coverRemap ?? COVER_REMAP))
    .replace(/CELL_LOW/g, cell.low.toFixed(2))
    .replace(/CELL_MID/g, cell.mid.toFixed(2))
    .replace(/CELL_HIGH/g, cell.high.toFixed(2))
    .replace(/TAUK_LOW/g, tau.low.toFixed(2))
    .replace(/TAUK_MID/g, tau.mid.toFixed(2))
    .replace(/TAUK_HIGH/g, tau.high.toFixed(2))
    .replace(/SHAPE_MEAN_LOW/g, shapeMean.low.toFixed(4))
    .replace(/SHAPE_MEAN_MID/g, shapeMean.mid.toFixed(4))
    .replace(/SHAPE_MEAN_HIGH/g, shapeMean.high.toFixed(4))
    .replace(/SHAPE_SIGR_LOW/g, shapeSigRatio.low.toFixed(4))
    .replace(/SHAPE_SIGR_MID/g, shapeSigRatio.mid.toFixed(4))
    .replace(/SHAPE_SIGR_HIGH/g, shapeSigRatio.high.toFixed(4));
}

export interface CoverageSource {
  (azimuthDeg: number, distanceKm: number): {
    low: number; mid: number; high: number; confidence: number;
    lowGenus?: number;
  };
}

export function bakeCoverageData(
  data: Uint8Array, genusData: Uint8Array, size: number, R: number, src: CoverageSource,
): void {
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const px = ((i + 0.5) / size) * 2 - 1;
      const py = ((j + 0.5) / size) * 2 - 1;
      const r = Math.hypot(px, py);
      const k = (j * size + i) * 4;
      if (r > 1) {
        data[k] = data[k + 1] = data[k + 2] = data[k + 3] = 0;
        genusData[k] = genusData[k + 1] = genusData[k + 2] = 0; genusData[k + 3] = 255;
        continue;
      }
      const d = R * r * r;
      const az = r < 1e-6 ? 0 : (Math.atan2(px / r, -py / r) * 180) / Math.PI;
      const c = src((az + 360) % 360, d);
      data[k] = Math.max(0, Math.min(255, c.low * 255));
      data[k + 1] = Math.max(0, Math.min(255, c.mid * 255));
      data[k + 2] = Math.max(0, Math.min(255, c.high * 255));
      data[k + 3] = Math.max(0, Math.min(255, c.confidence * 255));
      const g = Math.max(0, Math.min(255, (c.lowGenus ?? 0) * 255));
      genusData[k] = g; genusData[k + 1] = g; genusData[k + 2] = g; genusData[k + 3] = 255;
    }
  }
}

export function coverageFromSamples(
  samples: {
    layer: LayerKey; azimuthDeg: number; distanceKm: number; cover: number; confidence: number;
    precipMmH?: number; humidityPct?: number; lowPct?: number; highPct?: number;
  }[],
  opts: { nearKm?: number } = {},
): CoverageSource {
  type Row = { az: number[]; dist: number[]; cover: Float32Array; conf: Float32Array; genus?: Float32Array };
  const byLayer: Record<string, Row> = {};

  for (const key of ['low', 'mid', 'high'] as LayerKey[]) {
    const mine = samples.filter(s => s.layer === key);
    if (mine.length === 0) continue;
    const az = Array.from(new Set(mine.map(s => s.azimuthDeg))).sort((a, b) => a - b);
    const dist = Array.from(new Set(mine.map(s => s.distanceKm))).sort((a, b) => a - b);
    const cover = new Float32Array(az.length * dist.length);
    const conf = new Float32Array(az.length * dist.length);
    const genus = key === 'low' ? new Float32Array(az.length * dist.length) : undefined;
    const ai = new Map(az.map((v, i) => [v, i]));
    const di = new Map(dist.map((v, i) => [v, i]));
    for (const s of mine) {
      const i = ai.get(s.azimuthDeg)!, j = di.get(s.distanceKm)!;
      const idx = j * az.length + i;
      cover[idx] = s.cover;
      conf[idx] = s.confidence;
      if (genus) {
        const seed = ((Math.sin(s.azimuthDeg * 12.9898 + s.distanceKm * 0.037 + 17.3) * 43758.5453) % 1 + 1) % 1;
        genus[idx] = lowLayerGenus(
          s.cover,
          { precipitation: s.precipMmH, humidity: s.humidityPct, lowPct: s.lowPct ?? s.cover * 100, highPct: s.highPct ?? 0 },
          seed,
        );
      }
    }
    byLayer[key] = { az, dist, cover, conf, genus };
  }

  const lookup = (row: Row | undefined, azDeg: number, distKm: number) => {
    if (!row) return { c: 0, f: 0, g: 0 };
    const { az, dist, cover, conf, genus } = row;
    const nA = az.length;
    let a0 = 0;
    while (a0 < nA - 1 && az[a0 + 1] <= azDeg) a0++;
    const a1 = (a0 + 1) % nA;
    const spanA = (az[a1] - az[a0] + 360) % 360 || 360 / nA;
    const tA = Math.max(0, Math.min(1, ((azDeg - az[a0] + 360) % 360) / spanA));
    let d0 = 0;
    while (d0 < dist.length - 2 && dist[d0 + 1] < distKm) d0++;
    const d1 = Math.min(dist.length - 1, d0 + 1);
    const spanD = Math.max(1e-6, dist[d1] - dist[d0]);
    const tD = Math.max(0, Math.min(1, (distKm - dist[d0]) / spanD));
    const at = (arr: Float32Array, ia: number, id: number) => arr[id * nA + ia];
    const dIn = dist[0];
    if (distKm < dIn && nA > 1) {
      const width = distKm > 1e-9 ? dIn / distKm - 1 : Infinity;
      const ring = (arr: Float32Array) => {
        if (width >= nA) {
          let acc = 0;
          for (let i = 0; i < nA; i++) acc += arr[i];
          return acc / nA;
        }
        const u = a0 + tA;
        const steps = Math.max(2, Math.ceil(width * 4));
        let acc = 0;
        for (let k = 0; k <= steps; k++) {
          const x = u - width / 2 + (width * k) / steps;
          const f = Math.floor(x);
          const i0 = ((f % nA) + nA) % nA, i1 = (i0 + 1) % nA;
          const t = x - f;
          const v = arr[i0] * (1 - t) + arr[i1] * t;
          acc += (k === 0 || k === steps ? 0.5 : 1) * v;
        }
        return acc / steps;
      };
      return { c: ring(cover), f: ring(conf), g: genus ? ring(genus) : 0 };
    }
    const mix = (arr: Float32Array) =>
      (at(arr, a0, d0) * (1 - tA) + at(arr, a1, d0) * tA) * (1 - tD) +
      (at(arr, a0, d1) * (1 - tA) + at(arr, a1, d1) * tA) * tD;
    return { c: mix(cover), f: mix(conf), g: genus ? mix(genus) : 0 };
  };

  const NEAR_KM = opts.nearKm ?? 12, NEAR_SIGMA_KM = 2;
  const REACH_KM = NEAR_KM + 3 * NEAR_SIGMA_KM;
  type Pt = { x: number; y: number; c: number; f: number; g: number };
  const nearPts: Record<string, Pt[]> = {};
  for (const [key, row] of Object.entries(byLayer)) {
    const list: Pt[] = [];
    row.dist.forEach((d, j) => {
      if (d > REACH_KM) return;
      row.az.forEach((azDeg, i) => {
        const a = (azDeg * Math.PI) / 180, idx = j * row.az.length + i;
        list.push({ x: d * Math.sin(a), y: d * Math.cos(a), c: row.cover[idx], f: row.conf[idx], g: row.genus ? row.genus[idx] : 0 });
      });
    });
    nearPts[key] = list;
  }
  const smooth = (key: string, x0: number, y0: number, fallback: { c: number; f: number; g: number }) => {
    const pts = nearPts[key];
    if (!pts || pts.length === 0) return fallback;
    let w = 0, c = 0, f = 0, g = 0;
    for (const p of pts) {
      const dx = p.x - x0, dy = p.y - y0;
      const k = Math.exp(-(dx * dx + dy * dy) / (2 * NEAR_SIGMA_KM * NEAR_SIGMA_KM));
      w += k; c += k * p.c; f += k * p.f; g += k * p.g;
    }
    return w > 1e-9 ? { c: c / w, f: f / w, g: g / w } : fallback;
  };
  return (azimuthDeg: number, distanceKm: number) => {
    const lo0 = lookup(byLayer.low, azimuthDeg, distanceKm);
    const mi0 = lookup(byLayer.mid, azimuthDeg, distanceKm);
    const hi0 = lookup(byLayer.high, azimuthDeg, distanceKm);
    let lo = lo0, mi = mi0, hi = hi0;
    if (distanceKm < NEAR_KM) {
      const a = (azimuthDeg * Math.PI) / 180;
      const x0 = distanceKm * Math.sin(a), y0 = distanceKm * Math.cos(a);
      const u = Math.min(1, Math.max(0, (distanceKm - NEAR_KM / 2) / (NEAR_KM / 2)));
      const t = u * u * (3 - 2 * u);
      const blend = (sm: { c: number; f: number; g: number }, o: { c: number; f: number; g: number }) => ({
        c: sm.c * (1 - t) + o.c * t, f: sm.f * (1 - t) + o.f * t, g: sm.g * (1 - t) + o.g * t,
      });
      lo = blend(smooth('low', x0, y0, lo0), lo0);
      mi = blend(smooth('mid', x0, y0, mi0), mi0);
      hi = blend(smooth('high', x0, y0, hi0), hi0);
    }
    return {
      low: lo.c, mid: mi.c, high: hi.c,
      confidence: Math.max(lo.f, mi.f, hi.f),
      lowGenus: lo.g,
    };
  };
}
