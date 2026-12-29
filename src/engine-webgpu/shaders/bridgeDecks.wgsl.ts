/**
 * bridgeDecks.wgsl.ts — 물길 시험판 다리 상판(윗면 차도 · 인도 · 연석 · 차선, 옆면 · 교대 · 교각, 야간 가로등 빛웅덩이).
 *
 * 높이 · 표면 판별 · 야간 빛웅덩이 식은 WebGL2 엔진(src/utils/buildings/bridgeDecks.ts)과 맞추고,
 * 도로/인도/연석 색은 terrainSea.wgsl.ts 와 맞춥니다.
 */
import { DECK_ABS_T_BASE, DECK_ABS_T_THRESHOLD, DECK_LAMPS_MAX, DECK_LIFT_M } from '../../utils/buildings/bridgeDecks';
import { WORLD_COMMON_WGSL } from './worldCommon.wgsl';

export const BRIDGE_DECKS_WGSL = /* wgsl */ `
${WORLD_COMMON_WGSL}

struct DeckLampUniforms {
  // xy: 전구 위치(동, 남 m), z: 1 = 활성, w: 0
  lamps: array<vec4<f32>, ${DECK_LAMPS_MAX}>,
};
@group(1) @binding(0) var<uniform> deckLamps: DeckLampUniforms;

struct DeckVsIn {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) wallCoord: vec4<f32>,
  @location(3) deckAB: vec4<f32>,
  @location(4) deckT: f32,
  @location(5) deckEnd: vec3<f32>,
};

struct DeckVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) wallCoord: vec4<f32>,
  @location(3) distM: f32,
};

@vertex
fn vsMain(in: DeckVsIn) -> DeckVsOut {
  var h: f32;
  if (in.deckT >= ${DECK_ABS_T_THRESHOLD.toFixed(1)}) {
    h = in.deckT - ${DECK_ABS_T_BASE.toFixed(1)};
  } else if (in.deckT >= 2.5) {
    h = sampleDemElevM(in.deckAB.xy) + (in.deckT - 3.0);
  } else {
    h = mix(sampleDemElevM(in.deckAB.xy), sampleDemElevM(in.deckAB.zw), in.deckT - 1.0);
    if (in.deckEnd.z > 0.0) {
      h = mix(h, sampleDemElevM(in.deckEnd.xy), in.deckEnd.z);
    }
  }
  let deckY = h + ${DECK_LIFT_M.toFixed(2)} + in.position.y - earthCurvatureDrop(in.position.xz);
  let worldPos = vec3<f32>(in.position.x, deckY, in.position.z);
  let clip = projectWorld(worldPos);
  let d = clip.w;
  // Reverse-Z 에서 clip.xy 와 clip.w 에 같은 pull(<1)을 곱하면 화면 위치는 유지한 채 지형보다 살짝 앞으로 당김.
  let pull = clamp((d - 0.3) / max(d, 1.51), 0.985, 1.0);

  var out: DeckVsOut;
  out.pos = vec4<f32>(clip.xy * pull, clip.z, clip.w * pull);
  out.worldPos = worldPos;
  out.normal = in.normal;
  out.wallCoord = in.wallCoord;
  out.distM = length(worldPos - world.eye.xyz);
  return out;
}

fn dkLine(x: f32, w: f32, px: f32) -> f32 {
  return clamp((0.5 * w + 0.5 * px - abs(x)) / px, 0.0, 1.0) * min(1.0, w / px);
}

fn deckTopAlbedo(wallCoord: vec4<f32>, distM: f32, dkPx: f32, dkPy: f32) -> vec3<f32> {
  let dkCode = floor(wallCoord.w + 0.5);
  let dkHalf = wallCoord.z;
  let dkX = wallCoord.x;
  let dkA = abs(dkX);
  let dkLanes = dkCode - 8.0 * floor(dkCode / 8.0);
  let joinDiv = select(16.0, 8.0, dkX < 0.0);
  let joinVal = floor(dkCode / joinDiv);
  let dkJoin = (joinVal - 2.0 * floor(joinVal / 2.0)) > 0.5;
  let onewayVal = floor(dkCode / 32.0);
  let dkOneway = (onewayVal - 2.0 * floor(onewayVal / 2.0)) > 0.5;
  let dkYellow = dkCode > 63.5;

  let dkWalk = select(smoothstep(dkHalf - 0.5 * dkPx, dkHalf + 0.5 * dkPx, dkA), 0.0, dkJoin);
  let dkEdge = select(clamp((0.45 + dkPx * 0.5 - abs(dkA - dkHalf - 0.2)) / dkPx, 0.0, 1.0), 0.0, dkJoin);

  var albedo = mix(vec3<f32>(0.048, 0.050, 0.054), vec3<f32>(0.21, 0.212, 0.208), dkWalk);
  albedo = mix(albedo, vec3<f32>(0.29, 0.295, 0.302), dkEdge * dkWalk);

  if (dkLanes > 1.5) {
    let dkLaneW = (2.0 * dkHalf - 1.0) / dkLanes;
    let dkFade = 1.0 - smoothstep(300.0, 390.0, distM);
    let dkK = select(
      abs(fract(dkA / dkLaneW + 0.5) - 0.5) * dkLaneW,
      abs(fract(dkX / dkLaneW + 0.5 * dkLanes + 0.5) - 0.5) * dkLaneW,
      dkOneway,
    );
    let dkIn = step(0.5 * dkLaneW, dkHalf - 0.5 - dkA) * select(step(0.5 * dkLaneW, dkA), 1.0, dkOneway);
    let dkDash = mix(step(fract(wallCoord.y / 8.0), 0.375), 0.375, smoothstep(4.0, 8.0, dkPy));
    let dkWhite = max(dkLine(dkA - dkHalf + 0.45, 0.15, dkPx), dkLine(dkK, 0.15, dkPx) * dkIn * dkDash);
    let dkCtr = select(
      select(dkLine(dkX, 0.15, dkPx), dkLine(dkA - 0.17, 0.14, dkPx), dkLanes > 3.5),
      0.0,
      dkOneway,
    );
    let whiteCol = vec3<f32>(0.40, 0.40, 0.39);
    let ctrCol = select(whiteCol, vec3<f32>(0.40, 0.25, 0.045), dkYellow);
    albedo = mix(albedo, whiteCol, dkWhite * dkFade);
    albedo = mix(albedo, ctrCol, dkCtr * dkFade);
  }
  return albedo;
}

@fragment
fn fsMain(in: DeckVsOut) -> @location(0) vec4<f32> {
  // WGSL 균일 제어 흐름 규약상 비균일 분기 전에 화면 미분값을 먼저 계산합니다.
  let dkPx = max(abs(dpdx(in.wallCoord.x)) + abs(dpdy(in.wallCoord.x)), 0.02);
  let dkPy = max(abs(dpdx(in.wallCoord.y)) + abs(dpdy(in.wallCoord.y)), 0.02);

  let n = normalize(in.normal);
  let isRoadTop = n.y > 0.5 && in.wallCoord.z > 0.1;
  var albedo = vec3<f32>(0.15, 0.148, 0.142);
  if (in.wallCoord.z < -1.5) {
    albedo = vec3<f32>(0.012, 0.012, 0.015);
  } else if (isRoadTop) {
    albedo = deckTopAlbedo(in.wallCoord, in.distM, dkPx, dkPy);
  } else if (n.y < -0.5) {
    albedo *= 0.35;
  }

  let light = computeBrunetonLighting(in.worldPos, max(in.worldPos.y, 0.0));
  let sunDir = normalize(world.sun.xyz);
  let ndotl = max(dot(n, sunDir), 0.0);
  let skyVis = 0.55 + 0.45 * n.y;
  let directSun = light.sunIrr * ndotl * smoothstep(-0.03, 0.05, sunDir.y);
  var rad = albedo * (directSun + light.skyIrr * skyVis) * (1.0 / PI);

  let lampGlow = world.building.y;
  if (isRoadTop && lampGlow > 0.005) {
    var best = 0.0;
    for (var i = 0u; i < ${DECK_LAMPS_MAX}u; i = i + 1u) {
      let lp = deckLamps.lamps[i];
      let q = in.worldPos.xz - lp.xy;
      let om = max(0.0, 1.0 - dot(q, q) / 169.0);
      best = max(best, om * om * lp.z);
    }
    rad += vec3<f32>(1.0, 0.78, 0.46) * (best * lampGlow * 0.0085);
  }

  let finalRad = applyAerialPerspective(rad, in.worldPos);
  return vec4<f32>(max(finalRad, vec3<f32>(0.0)), 1.0);
}
`;
