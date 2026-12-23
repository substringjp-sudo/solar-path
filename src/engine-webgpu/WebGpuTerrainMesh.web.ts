/**
 * WebGpuTerrainMesh.web.ts — 관측자 중심 동심원 극좌표 지형/해수면 메쉬 생성기.
 *
 * 근거리(0~4km)는 촘촘한 정점 간격으로 해안선·능선 굴곡을 살리고,
 * 원거리(4~65km)는 지수적으로 간격을 넓혀 적은 정점 수(~18k)로 수평선까지 덮습니다.
 * 씬 좌표 규약: +X = 동(East), +Z = 남(South, -Z = 북).
 */

export interface RadialTerrainMeshData {
  /** (eastM, southM) 쌍의 인터리브 정점 배열 */
  positionsXZ: Float32Array;
  /** triangle-list uint32 인덱스 배열 */
  indices: Uint32Array;
  vertexCount: number;
  indexCount: number;
}

export function buildRadialTerrainMesh(
  sectors = 160,
  rings = 110,
  maxRadiusM = 65000,
): RadialTerrainMeshData {
  // ring 0 = 중심점 1개, ring 1..rings = 각 ring당 sectors개 정점
  const vertexCount = 1 + rings * sectors;
  const positionsXZ = new Float32Array(vertexCount * 2);
  positionsXZ[0] = 0;
  positionsXZ[1] = 0;

  // 지수 분포 반지름: r(t) = rMin * ((maxRadiusM / rMin)^t) - rMin (0에서 시작, 근거리 밀집)
  const rMin = 2.0;
  const ratio = (maxRadiusM + rMin) / rMin;

  let vOff = 2;
  for (let ri = 1; ri <= rings; ri++) {
    const t = ri / rings;
    // 근거리 해상도를 조금 더 높이기 위해 t^1.12 커브 적용
    const radius = rMin * Math.pow(ratio, Math.pow(t, 1.06)) - rMin;
    for (let si = 0; si < sectors; si++) {
      const ang = (si / sectors) * Math.PI * 2;
      positionsXZ[vOff++] = Math.sin(ang) * radius;  // eastM (+X)
      positionsXZ[vOff++] = -Math.cos(ang) * radius; // southM (+Z, 북은 -Z)
    }
  }

  // 중심 팬 삼각형(sectors개) + 링 사이 쿼드((rings-1)*sectors*2개 삼각형)
  const triCount = sectors + (rings - 1) * sectors * 2;
  const indices = new Uint32Array(triCount * 3);
  let iOff = 0;

  // 중심 팬
  for (let si = 0; si < sectors; si++) {
    const next = (si + 1) % sectors;
    indices[iOff++] = 0;
    indices[iOff++] = 1 + si;
    indices[iOff++] = 1 + next;
  }

  // 동심원 링 스트립
  for (let ri = 1; ri < rings; ri++) {
    const innerBase = 1 + (ri - 1) * sectors;
    const outerBase = 1 + ri * sectors;
    for (let si = 0; si < sectors; si++) {
      const next = (si + 1) % sectors;
      const i0 = innerBase + si;
      const i1 = innerBase + next;
      const o0 = outerBase + si;
      const o1 = outerBase + next;
      indices[iOff++] = i0;
      indices[iOff++] = o0;
      indices[iOff++] = i1;
      indices[iOff++] = i1;
      indices[iOff++] = o0;
      indices[iOff++] = o1;
    }
  }

  return {
    positionsXZ,
    indices,
    vertexCount,
    indexCount: indices.length,
  };
}
