/**
 * roadGrade.ts — 도로 다듬기의 입력(중심선)과 **기울기 한계**. 계산은 두 엔진이 함께 쓰는 C++ `road_grade_bake.h`.
 */

/**
 * 도로 종류 → 앞뒤 기울기 한계(높이/거리). 도로 구조 기준의 산지 · 낮은 설계 속도 쪽 값이고, 골목은 실제 비탈 동네를 살리려고 넉넉히 둡니다.
 * 더 눕히려면 여기만 고치고, 저장된 고도 타일의 판(`terrainTileCache.ts` 의 `tbk1_v…`)을 올립니다.
 */
export const ROAD_MAX_GRADE: Record<string, number> = {
  motorway: 0.06, trunk: 0.08, primary: 0.10, secondary: 0.12, tertiary: 0.15, minor: 0.20, service: 0.25,
};

/** 관측자 기준 (동, 남) m 쌍의 중심선. */
export interface RoadLine {
  pts: Float32Array;
  /** 점마다 정해진 노면 높이(m). 있으면 다시 풀지 않음 */
  z?: Float32Array;
  /** 'land' = 땅만 맞추고 노면은 그리지 않음(지하차도 둘레), 'cut' = 노면보다 높은 땅만 깎음(낮은 상판 밑) */
  only?: 'land' | 'cut';
  widthM: number;
  maxGrade: number;
  /** 다리 구간 — 물 위에서는 땅을 메우지 않음 */
  bridge?: boolean;
  /** 첫 점 · 끝 점이 제 높이를 가진 상판과 만남 — 물가에서 노면을 들어 올릴 때 그 높이를 지킴 */
  pinA?: boolean;
  pinB?: boolean;
  /** 고속도로·자동차전용도로·램프 — 3.5 m 보도 테두리를 붙이지 않음 */
  noSidewalk?: boolean;
}

/** C++ 로 넘기는 꼴: 도로마다 [점 수, 폭, 기울기 한계, 플래그(1=다리, 2=보도없음, 4=점마다 높이도, 8=땅만, 16=깎기만, 32·64=첫·끝 점이 상판과 만남)] + 점들. head 는 맨 앞에 붙는 요청 기록(입체 도로 시험판). */
export function packRoads(roads: readonly RoadLine[], head: readonly number[] = []): Float32Array {
  const out = new Float32Array(roads.reduce((s, r) => s + 4 + r.pts.length + (r.z?.length ?? 0), head.length));
  out.set(head);
  let o = head.length;
  for (const r of roads) {
    const flags = (r.bridge ? 1 : 0) | (r.noSidewalk ? 2 : 0) | (r.z ? 4 : 0) | (r.only === 'land' ? 8 : r.only === 'cut' ? 16 : 0) | (r.pinA ? 32 : 0) | (r.pinB ? 64 : 0);
    out[o] = r.pts.length / 2; out[o + 1] = r.widthM; out[o + 2] = r.maxGrade; out[o + 3] = flags;
    if (r.z) for (let i = 0; i < r.z.length; i++) { out[o + 4 + 3 * i] = r.pts[2 * i]; out[o + 5 + 3 * i] = r.pts[2 * i + 1]; out[o + 6 + 3 * i] = r.z[i]; }
    else out.set(r.pts, o + 4);
    o += 4 + r.pts.length + (r.z?.length ?? 0);
  }
  return out;
}
