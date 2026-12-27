/**
 * viewDepthGrid.ts — 화면 격자의 시선마다 처음 닿는 땅 · 건물까지의 **실제 거리**(m, 시선 방향)를 재는 순수 함수.
 *
 * 화면을 눌러 대상을 고를 때와 같은 광선 식(`rayHitTerrain` · `rayHitBuildings`)을 그대로 씁니다. 표준 렌즈의 초점 흐림(피사계 심도)과
 * "가운데에 초점"이 이 값을 씁니다. 하늘과 `maxDistM` 너머는 Infinity.
 *
 * `maxDistM` 기본 5 km: 가장 흐린 조합(686 mm 환산, f/1.4)도 5 km 와 무한대의 착란원 차이가 f² ÷ (N · d) = 0.07 mm(긴 변의 0.2 %)입니다.
 */
import { rayHitTerrain, type HeightSampler } from './demPick';
import { rayHitBuildings, type BuildingPickIndex } from '../buildings/buildingPick';

const RAD = Math.PI / 180;

export interface ViewDepthArgs {
  gridW: number;
  gridH: number;
  /** 격자 칸 가운데(u, v: 0..1, v 는 아래로) → 시선(방위 · 앙각, °) */
  ray: (u: number, v: number) => { azDeg: number; elDeg: number };
  /** 땅 높이 표본. 없으면 평평한 땅으로 봅니다. */
  sample: HeightSampler | null;
  /** 눈 해발(m). `sample` 과 같은 기준. */
  eyeM: number;
  /** 땅(표본이 없으면) · 물(표본이 비는 곳) 위 눈 높이(m) */
  eyeAbovePlaneM: number;
  buildings?: BuildingPickIndex | null;
  maxDistM?: number;
}

/** `maxD` 안에 있고 방위 [가운데 ± 반폭] 부채꼴에 걸치는 건물만 남긴 색인. */
function clipPickIndex(idx: BuildingPickIndex, azMidDeg: number, azHalfDeg: number, maxD: number): BuildingPickIndex {
  const keep: number[] = [];
  let pts = 0;
  for (let i = 0; i < idx.count; i++) {
    const d = Math.hypot(idx.cx[i], idx.cz[i]);
    if (d - idx.rad[i] > maxD) continue;
    if (d > idx.rad[i]) {
      const az = Math.atan2(idx.cx[i], -idx.cz[i]) / RAD;
      const off = Math.abs(((az - azMidDeg + 540) % 360) - 180);
      if (off - Math.asin(idx.rad[i] / d) / RAD > azHalfDeg) continue;
    }
    keep.push(i);
    pts += idx.ringStart[i + 1] - idx.ringStart[i];
  }
  const n = keep.length;
  const out: BuildingPickIndex = {
    count: n, cx: new Float32Array(n), cz: new Float32Array(n), topH: new Float32Array(n), botH: new Float32Array(n),
    rad: new Float32Array(n), ringStart: new Uint32Array(n + 1), ring: new Float32Array(pts * 2),
  };
  let p = 0;
  keep.forEach((i, k) => {
    out.cx[k] = idx.cx[i]; out.cz[k] = idx.cz[i]; out.topH[k] = idx.topH[i]; out.botH[k] = idx.botH[i]; out.rad[k] = idx.rad[i];
    out.ring.set(idx.ring.subarray(idx.ringStart[i] * 2, idx.ringStart[i + 1] * 2), p * 2);
    p += idx.ringStart[i + 1] - idx.ringStart[i];
    out.ringStart[k + 1] = p;
  });
  return out;
}

export function computeViewDepthGrid(a: ViewDepthArgs): Float32Array {
  const { gridW, gridH, sample, eyeM, eyeAbovePlaneM } = a;
  const maxD = a.maxDistM ?? 5000;
  const out = new Float32Array(gridW * gridH).fill(Number.POSITIVE_INFINITY);
  const rays: { azDeg: number; elDeg: number }[] = [];
  for (let y = 0; y < gridH; y++) for (let x = 0; x < gridW; x++) rays.push(a.ray((x + 0.5) / gridW, (y + 0.5) / gridH));

  let idx: BuildingPickIndex | null = null;
  if (sample && a.buildings && a.buildings.count > 0) {
    const mid = rays[Math.floor(gridH / 2) * gridW + Math.floor(gridW / 2)].azDeg;
    let half = 0;
    for (const r of rays) half = Math.max(half, Math.abs(((r.azDeg - mid + 540) % 360) - 180));
    idx = clipPickIndex(a.buildings, mid, half, maxD);
  }

  for (let i = 0; i < rays.length; i++) {
    const { azDeg, elDeg } = rays[i];
    let d = Number.POSITIVE_INFINITY;
    if (sample) d = rayHitTerrain(sample, eyeM, azDeg, elDeg, { minDistM: 0.3, maxDistM: maxD })?.distM ?? d;
    if (!Number.isFinite(d) && elDeg < 0) {
      const flat = eyeAbovePlaneM / Math.tan(-elDeg * RAD);
      if (flat <= maxD) d = flat;
    }
    if (idx && sample) {
      const b = rayHitBuildings(idx, sample, eyeM, azDeg, elDeg, { maxDistM: Math.min(maxD, d) });
      if (b) d = b.distM;
    }
    if (Number.isFinite(d)) out[i] = d / Math.max(0.02, Math.cos(elDeg * RAD));
  }
  return out;
}
