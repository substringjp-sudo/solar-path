/** solidRoads.wgsl.ts — 입체 도로 시험판: 정점만 따로(높이를 정점이 가짐), 프래그먼트는 땅(`terrainSea.wgsl.ts` fsMain) 그대로. */
import { TERRAIN_SEA_WGSL } from './terrainSea.wgsl';

export const SOLID_ROADS_WGSL = /* wgsl */ `
${TERRAIN_SEA_WGSL}

// 정점 = 동, 남, 높이, 조각 크기(m, solidRoads.ts)
@vertex
fn vsSolidRoad(@location(0) v: vec4<f32>) -> TerrainVsOut {
  let worldPos = vec3<f32>(v.x, v.z - earthCurvatureDrop(v.xy), v.y);
  let clip = projectWorld(worldPos);
  // 땅 격자가 성겨 노면을 뚫지 않게 깊이만 거리의 0.6 % 앞으로(앱과 같은 양)
  let pull = select(1.0, 0.994, clip.w > 0.5);

  var out: TerrainVsOut;
  out.pos = vec4<f32>(clip.xy * pull, clip.z, clip.w * pull);
  out.groundXZ = v.xy;
  out.worldPos = worldPos;
  out.elevM = v.z;
  return out;
}
`;
