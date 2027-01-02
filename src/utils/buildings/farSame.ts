/**
 * farSame.ts — 입체로 세우는 먼 건물(윤곽 고리가 있는 것)과 **같은 건물**을 낱채 윤곽에서 뺍니다.
 *
 * 초고층은 지도 타일(MVT)에서, 둘레 윤곽은 굽은 타일(FAR2 · FAR1)에서 따로 옵니다. 타일 이름으로는 같은 건물인지 알 수 없어
 * 자리와 크기로 봅니다: 중심이 4 m 안, 면적이 0.7~1.4배, 높이 차가 10% + 2 m 안이면 같은 건물입니다.
 * 실제 자료에서 같은 건물의 중심은 1 m 안으로 맞고(시부야 · 서울 · 오사카 5,200여 채), 여유는 굽은 타일의 눈금 오차입니다.
 * 밑단(포디엄) · 옆 건물 · 탑 위의 다른 부분은 크기가 달라 남습니다.
 * (C++ 짝: far_lights_bake.h dropSameFar — 한쪽을 고치면 `node tools/precompute/verify-far-lights.js`)
 */
import type { FarPick } from './farBuildings';
import type { FarBuildingCandidate } from './farBuildingsLoad';

type Pick = FarPick<FarBuildingCandidate>;
/** 중심이 이 거리(m) 안이면 같은 자리 */
const SAME_M = 4;

export function dropSameBuildings(singles: Pick[], lat0: number, lon0: number): Pick[] {
  const mLat = 111320, mLon = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const at = new Map<number, number[][]>(), key = (ix: number, iy: number) => (iy + 2097152) * 4194304 + ix + 2097152;
  for (const { item: b } of singles) {
    if (b.ring.length < 3) continue;
    const e = (b.lon - lon0) * mLon, s = -(b.lat - lat0) * mLat, k = key(Math.floor(e / SAME_M), Math.floor(s / SAME_M)), list = at.get(k), v = [e, s, b.areaM2 ?? 0, b.heightM];
    if (list) list.push(v); else at.set(k, [v]);
  }
  if (!at.size) return singles;
  return singles.filter(({ item: b }) => {
    if (b.ring.length >= 3) return true;
    const e = (b.lon - lon0) * mLon, s = -(b.lat - lat0) * mLat, ix = Math.floor(e / SAME_M), iy = Math.floor(s / SAME_M), area = b.areaM2 ?? 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      for (const [ke, ks, ka, kh] of at.get(key(ix + dx, iy + dy)) ?? []) {
        if ((e - ke) * (e - ke) + (s - ks) * (s - ks) <= SAME_M * SAME_M && area >= ka * 0.7 && area <= ka * 1.4 && Math.abs(b.heightM - kh) <= kh * 0.1 + 2) return false;
      }
    }
    return true;
  });
}
