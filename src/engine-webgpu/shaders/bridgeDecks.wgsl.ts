/**
 * bridgeDecks.wgsl.ts — 물길 시험판 다리 상판(윗면 차도 · 인도 · 연석 · 차선, 옆면 · 교대 · 교각, 야간 가로등 빛웅덩이).
 *
 * 높이 · 표면 판별 · 야간 빛웅덩이 식은 WebGL2 엔진(src/utils/buildings/bridgeDecks.ts)과 맞추고,
 * 도로/인도/연석 색은 terrainSea.wgsl.ts 와 맞춥니다.
 */
import { LANES_OF_FIELD } from '../../utils/buildings/roadLampAlign';
import { DECK_ABS_T_BASE, DECK_ABS_T_THRESHOLD, DECK_HEIGHT_MAX_M, DECK_LAMPS_MAX, DECK_LAND_M, DECK_LIFT_M, spanClearExpr, UNDERPASS_CURB_H_M } from '../../utils/buildings/bridgeDecks';
import { DECK_UNPACK_WGSL } from '../../utils/buildings/meshVerts';
import { PIPELINE_THRESHOLDS } from '../../engine/volumetric/pipelineThresholds';
import { ROAD_WGSL_COLOR } from '../../engine/scene/roadPalette';
import { WORLD_COMMON_WGSL } from './worldCommon.wgsl';

const BLD_SH_FADE = PIPELINE_THRESHOLDS.lod.buildingShadowFadeM;
const BLD_SH_SUN = PIPELINE_THRESHOLDS.lod.buildingShadowSunY;

export const BRIDGE_DECKS_WGSL = /* wgsl */ `
${WORLD_COMMON_WGSL}

struct DeckLampUniforms {
  // xy: 전구 위치(동, 남 m), z: 1 = 활성, w: 0
  lamps: array<vec4<f32>, ${DECK_LAMPS_MAX}>,
};
@group(1) @binding(0) var<uniform> deckLamps: DeckLampUniforms;

struct DeckShadowUniforms {
  // x: bldHeightHalfM (1200.0), y: bldShadowActive (0/1), z: bldHeightSize (512.0), w: deckShadowActive (0/1)
  shadowMeta: vec4<f32>,
  roofRegion: vec4<f32>,
  // x: snowCover, y: snowLineM, z: snowBeltM, w: rainWetness
  climateSnow: vec4<f32>,
  // x: farCityInnerM, y: farCityFadeIn1M, z: 0, w: 0
  farCityMeta: vec4<f32>,
};
@group(2) @binding(0) var<uniform> deckShadowExtra: DeckShadowUniforms;
@group(2) @binding(1) var bldHeightTex: texture_2d<f32>;
@group(2) @binding(2) var deckHeightTex: texture_2d<f32>;

const DECK_MAIN_STEPS = array<f32, 8>(10.0, 20.0, 36.0, 58.0, 88.0, 128.0, 180.0, 250.0);
const DECK_NEAR_STEPS = array<f32, 4>(1.2, 3.2, 6.0, 9.2);

fn evalDeckSelfOrUpperOcc(
  p: vec2<f32>,
  surfaceElevM: f32,
  localH0: f32,
  t: f32,
  tanSun: f32,
  halfM: f32,
  deckSize: f32,
  deckMaxIdx: i32,
  known: bool,
) -> f32 {
  let uv = (p + vec2<f32>(halfM)) / (2.0 * halfM);
  if (uv.x <= 0.0 || uv.x >= 1.0 || uv.y <= 0.0 || uv.y >= 1.0) {
    return 0.0;
  }
  let tc = clamp(vec2<i32>(uv * deckSize), vec2<i32>(0), vec2<i32>(deckMaxIdx));
  let dk = textureLoad(deckHeightTex, tc, 0) * ${DECK_HEIGHT_MAX_M.toFixed(1)};
  if (dk.r <= 0.4 && dk.b <= 0.4) {
    return 0.0;
  }
  let rayLocalH = select(surfaceElevM - sampleDemElevM(p), localH0, known) + t * tanSun;
  let soft = 0.65 + t * 0.025;
  var occ: f32 = 0.0;
  if (known && dk.a < 127.25) {
    // 상판이 받는 상판 그림자: 해발로 견줌(127.5 m 마다 되풀이되는 값을 광선 높이에 가장 가까운 쪽으로 풂)
    // 되풀이되는 해발은 광선이 아니라 이 상판 높이에 가까운 쪽으로 풂 — 먼 칸의 같은 높이 다리가 127 m 위로 읽히지 않게
    let dz = dk.a - surfaceElevM + 63.75;
    let rise = dz - 127.5 * floor(dz / 127.5) - 63.75 - 0.6;   // 이 상판에서 잰 윗면. 0.6 m = 지도 칸 안의 경사 · 기울임 여유
    let top = rise - t * tanSun;   // 광선에서 잰 윗면
    if (rise < 2.0) {
      return 0.0;   // 같은 높이의 상판(제 상판 포함)은 가리지 않음 — 지도 칸(4.7 m)이 난간 밖까지 번져 있음
    }
    if (dk.b > 0.4 && t >= 3.0 && top > 2.5) {
      occ = max(occ, smoothstep(-soft, 0.35, top - (dk.r - dk.b)));   // 윗길의 교각(제 교각은 상판 밑이라 제외)
    }
    if (dk.r > dk.g + 0.25) {
      let bot = top + 0.6 - (dk.r - dk.g);
      occ = max(occ, smoothstep(-soft, 0.35, -bot) * smoothstep(-soft, 0.35, top));
    }
  } else if (dk.r > localH0 + 0.75) {
    let inSlab = smoothstep(dk.g - soft, dk.g + 0.35, rayLocalH) * (1.0 - smoothstep(dk.r - 0.35, dk.r + soft, rayLocalH));
    occ = max(occ, inSlab);
  }
  if (!(known && dk.a < 127.25) && dk.b > 0.4 && t >= 3.0) {
    occ = max(occ, 1.0 - smoothstep(dk.b - 0.35, dk.b + soft, rayLocalH));
  }
  return occ;
}

fn sampleDeckSunShadow(
  groundXZ: vec2<f32>,
  surfaceElevM: f32,
  sunDir: vec3<f32>,
  distM: f32,
  deckLift: f32,
) -> f32 {
  var sh = sampleTerrainSunShadow(groundXZ, max(surfaceElevM, 0.0), sunDir, distM);
  if (sh <= 0.001) {
    return 0.0;
  }
  let bldMeta = deckShadowExtra.shadowMeta;
  let hasBld = bldMeta.y > 0.5;
  let hasDeck = bldMeta.w > 0.5;
  if ((!hasBld && !hasDeck) || bldMeta.x <= 1.0 || sunDir.y <= ${BLD_SH_SUN[0].toFixed(2)} || sunDir.y > ${BLD_SH_SUN[1].toFixed(2)} || distM > ${BLD_SH_FADE[1].toFixed(1)}) {
    return sh;
  }
  let horizLen = length(sunDir.xz);
  if (horizLen < 1e-4) {
    return sh;
  }
  let dirXZ = sunDir.xz / horizLen;
  let tanSun = sunDir.y / horizLen;
  let halfM = bldMeta.x;
  let texSize = bldMeta.z;
  let maxIdx = i32(texSize) - 1;
  let deckDim = textureDimensions(deckHeightTex, 0).x;
  let deckSize = f32(deckDim);
  let deckMaxIdx = i32(deckDim) - 1;
  // 띄움을 아는 상판은 그림자 지도와 같은 기준으로 — 구운 땅과 지금 땅의 차이만큼 제 그림자를 받지 않게
  let localH0 = select(max(surfaceElevM - sampleDemElevM(groundXZ), 0.0), max(deckLift, 0.0), deckLift > -9000.0);
  var occ: f32 = 0.0;

  if (hasDeck && deckDim > 1u) {
    for (var k: i32 = 0; k < 4; k = k + 1) {
      let tn = DECK_NEAR_STEPS[k];
      occ = max(occ, evalDeckSelfOrUpperOcc(groundXZ + dirXZ * tn, surfaceElevM, localH0, tn, tanSun, halfM, deckSize, deckMaxIdx, deckLift > -9000.0));
      if (occ >= 0.999) {
        break;
      }
    }
  }

  for (var i: i32 = 0; i < 8; i = i + 1) {
    if (occ >= 0.999) {
      break;
    }
    let t = DECK_MAIN_STEPS[i];
    let p = groundXZ + dirXZ * t;
    let uv = (p + vec2<f32>(halfM)) / (2.0 * halfM);
    if (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) {
      if (hasBld) {
        let tc = clamp(vec2<i32>(uv * texSize), vec2<i32>(0), vec2<i32>(maxIdx));
        let bldH = textureLoad(bldHeightTex, tc, 0).r;
        if (bldH > 0.5) {
          let bldTopElev = sampleDemElevM(p) + bldH;
          let shadowH = surfaceElevM + 1.5 + t * tanSun;
          let soft = 1.2 + t * 0.04;
          occ = max(occ, smoothstep(shadowH - soft, shadowH + soft, bldTopElev));
        }
      }
      if (hasDeck && deckDim > 1u && occ < 0.999) {
        occ = max(occ, evalDeckSelfOrUpperOcc(p, surfaceElevM, localH0, t, tanSun, halfM, deckSize, deckMaxIdx, deckLift > -9000.0));
      }
    }
  }

  let distFade = 1.0 - smoothstep(${BLD_SH_FADE[0].toFixed(1)}, ${BLD_SH_FADE[1].toFixed(1)}, distM);
  let sunHighFade = 1.0 - smoothstep(0.75, 0.85, sunDir.y);
  return sh * (1.0 - occ * distFade * sunHighFade);
}

${DECK_UNPACK_WGSL}
struct DeckVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) wallCoord: vec4<f32>,
  @location(3) distM: f32,
  @location(4) deckLift: f32,
};

@vertex
fn vsMain(packed: DeckPacked) -> DeckVsOut {
  let in = dkUnpack(packed);
  var h: f32;
  if (in.deckT >= ${DECK_ABS_T_THRESHOLD.toFixed(1)}) {
    h = in.deckT - ${DECK_ABS_T_BASE.toFixed(1)};
    if (in.deckEnd.z < -0.5) {
      h = sampleSeatElevM(in.deckAB.xy, 0.0) + in.deckEnd.x;   // 지하차도: 지금 땅에서 깊이만큼 아래
    } else if (in.deckEnd.z > 0.2 && in.deckEnd.z < 0.4) {
      h = h - in.deckEnd.y + clamp(sampleDemElevM(in.position.xz) + ${UNDERPASS_CURB_H_M.toFixed(2)} - h, 0.0, in.deckEnd.y);   // 옹벽 윗변: 옆 땅 + 턱
    } else if (in.deckEnd.z > 0.5) {
      h = mix(sampleSeatElevM(in.deckAB.xy, 0.0) + in.deckEnd.x, h, smoothstep(0.5, ${DECK_LAND_M.toFixed(1)}, in.deckEnd.x));
      h = max(h, sampleDemElevM(in.position.xz) + 0.05 - ${DECK_LIFT_M.toFixed(2)});
    }
  } else if (in.deckT >= 2.5) {
    h = sampleSeatElevM(in.deckAB.xy, 0.0) + (in.deckT - 3.0);
  } else {
    h = max(mix(sampleSeatElevM(in.deckAB.xy, 0.0), sampleSeatElevM(in.deckAB.zw, 0.0), in.deckT - 1.0), ${spanClearExpr('in.deckAB.xy', 'in.deckAB.zw', 'in.deckT')});
    if (in.deckEnd.z > 0.0) {
      h = mix(h, sampleSeatElevM(in.deckEnd.xy, 0.0), in.deckEnd.z);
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
  let absDeck = in.deckT >= ${DECK_ABS_T_THRESHOLD.toFixed(1)};
  let lift = select(in.deckT - 3.0, in.deckEnd.x, absDeck);
  out.deckLift = select(-99999.0, lift + ${DECK_LIFT_M.toFixed(2)} + in.position.y, select(in.deckT >= 2.5, in.deckEnd.x > 0.0, absDeck));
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
  let dkLaneBits = dkCode - 8.0 * floor(dkCode / 8.0);
  let dkLanes = ${LANES_OF_FIELD.wgsl('dkLaneBits')};
  let joinDiv = select(16.0, 8.0, dkX < 0.0);
  let joinVal = floor(dkCode / joinDiv);
  let dkJoin = (joinVal - 2.0 * floor(joinVal / 2.0)) > 0.5;
  let onewayVal = floor(dkCode / 32.0);
  let dkOneway = (onewayVal - 2.0 * floor(onewayVal / 2.0)) > 0.5;
  let yellowVal = floor(dkCode / 64.0);
  let dkYellow = (yellowVal - 2.0 * floor(yellowVal / 2.0)) > 0.5;
  let railVal = floor(dkCode / 512.0);
  let dkRail = (railVal - 2.0 * floor(railVal / 2.0)) > 0.5;
  let rimVal = floor(dkCode / select(256.0, 128.0, dkX < 0.0));
  let dkRim = 1.0 - (rimVal - 2.0 * floor(rimVal / 2.0));   // 다른 차도로 열린 쪽엔 갓길 선이 없음

  if (dkRail) {
    // 자갈 도상 + 침목(0.65m 간격) + 복선 강철 레일(표준궤 1.435m)
    let bCell = floor(vec2<f32>(dkX * 5.0, wallCoord.y * 5.0));
    let bNoise = fract(sin(dot(bCell, vec2<f32>(127.1, 311.7))) * 43758.5453);
    let ballast = mix(vec3<f32>(0.11, 0.105, 0.098), vec3<f32>(0.16, 0.15, 0.14), bNoise);
    let tieOn = smoothstep(0.45, 0.55, 1.0 - abs(fract(wallCoord.y / 0.65) - 0.5) * 2.0 / 0.34);
    let trackOff = select(abs(dkX), abs(abs(dkX) - 1.9), dkHalf >= 2.8);
    let tieMask = tieOn * (1.0 - smoothstep(1.05, 1.25, trackOff)) * (1.0 - smoothstep(180.0, 320.0, distM));
    let railCol = mix(ballast, vec3<f32>(0.085, 0.068, 0.055), tieMask * 0.85);
    let railLine = 1.0 - smoothstep(0.06, 0.11 + dkPx * 0.5, abs(trackOff - 0.7175));
    let railFade = 1.0 - smoothstep(260.0, 480.0, distM);
    return mix(railCol, vec3<f32>(0.36, 0.37, 0.39), railLine * railFade);
  }

  let dkWalk = select(smoothstep(dkHalf - 0.5 * dkPx, dkHalf + 0.5 * dkPx, dkA), 0.0, dkJoin);
  let dkEdge = select(clamp((0.45 + dkPx * 0.5 - abs(dkA - dkHalf - 0.2)) / dkPx, 0.0, 1.0), 0.0, dkJoin);

  var albedo = mix(${ROAD_WGSL_COLOR.asphalt}, vec3<f32>(0.21, 0.212, 0.208), dkWalk);
  albedo = mix(albedo, vec3<f32>(0.29, 0.295, 0.302), dkEdge * dkWalk);

  if (dkLanes > 1.5) {
    let dkLaneW = (2.0 * dkHalf - 1.0) / dkLanes;
    let dkK = select(
      abs(fract(dkA / dkLaneW + 0.5) - 0.5) * dkLaneW,
      abs(fract(dkX / dkLaneW + 0.5 * dkLanes + 0.5) - 0.5) * dkLaneW,
      dkOneway,
    );
    let dkIn = step(0.5 * dkLaneW, dkHalf - 0.5 - dkA) * select(step(0.5 * dkLaneW, dkA), 1.0, dkOneway);
    let dkDash = mix(step(fract(wallCoord.y / 8.0), 0.375), 0.375, smoothstep(4.0, 8.0, dkPy));
    let dkWhite = max(dkLine(dkA - dkHalf + 0.45, 0.15, dkPx) * dkRim, dkLine(dkK, 0.15, dkPx) * dkIn * dkDash);
    let dkCtr = select(
      select(dkLine(dkX, 0.15, dkPx), dkLine(dkA - 0.17, 0.14, dkPx), dkLanes > 3.5),
      0.0,
      dkOneway,
    );
    let whiteCol = ${ROAD_WGSL_COLOR.white};
    let ctrCol = select(whiteCol, ${ROAD_WGSL_COLOR.yellow}, dkYellow);
    albedo = mix(albedo, whiteCol, dkWhite * 0.88);
    albedo = mix(albedo, ctrCol, dkCtr * 0.85);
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
  if (in.wallCoord.z < -3.5) {
    albedo = vec3<f32>(0.32, 0.34, 0.37);
  } else if (in.wallCoord.z < -2.5) {
    albedo = vec3<f32>(0.18, 0.24, 0.29);
  } else if (in.wallCoord.z < -1.5) {
    albedo = mix(vec3<f32>(0.004), vec3<f32>(0.15, 0.148, 0.142), clamp(in.wallCoord.w, 0.0, 1.0));   // 터널 안: w = 남은 빛
  } else if (isRoadTop) {
    albedo = deckTopAlbedo(in.wallCoord, in.distM, dkPx, dkPy);
    let dkSnow = clamp(deckShadowExtra.climateSnow.x, 0.0, 1.0);
    if (dkSnow > 0.01) {
      albedo = mix(albedo, vec3<f32>(0.44, 0.48, 0.54), dkSnow * 0.28);
    }
    let dkWet = clamp(deckShadowExtra.climateSnow.w, 0.0, 1.0) * (1.0 - dkSnow * 0.85);
    albedo *= mix(1.0, 0.64, dkWet);
  } else if (n.y < -0.5) {
    albedo *= 0.35;
  }

  let surfElevM = in.worldPos.y + earthCurvatureDrop(in.worldPos.xz);
  let light = computeBrunetonLighting(in.worldPos, max(surfElevM, 0.0));
  let sunDir = normalize(world.sun.xyz);
  let ndotl = max(dot(n, sunDir), 0.0);
  let sunGate = smoothstep(-0.03, 0.05, sunDir.y);
  var deckShadow: f32 = 1.0;
  if (ndotl > 0.001 && sunGate > 0.001) {
    deckShadow = sampleDeckSunShadow(in.worldPos.xz, surfElevM, sunDir, in.distM, in.deckLift);
  }
  let skyVis = 0.55 + 0.45 * n.y;
  let directSun = light.sunIrr * deckShadow * ndotl * sunGate;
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
