/**
 * farCity.wgsl.ts — 순수 WebGPU 원거리 건물 실루엣 · 원거리 도로 리본 · 원거리 야간 불빛 셰이더.
 *
 * 기존 `loadFarBuildings` / `buildFarBuildingLights` / `buildFarRoadMeshData`가 만든 버퍼를
 * 그대로 소비해 900m ~ 30km 원거리 스카이라인과 간선도로망을 Reverse-Z 깊이 버퍼 위에서 렌더링합니다.
 */
import { OPTICS_RATIOS } from '../../engine/volumetric/opticsRatios';
import { PIPELINE_THRESHOLDS } from '../../engine/volumetric/pipelineThresholds';
import { WORLD_COMMON_WGSL } from './worldCommon.wgsl';

const S = OPTICS_RATIOS.surface;
const SUN_UP = PIPELINE_THRESHOLDS.sun.sunUpGate;
const FAR_GLOW = PIPELINE_THRESHOLDS.sun.farGlowFade;
const FAR_BLD = PIPELINE_THRESHOLDS.lod.farCityBuildingDiscardM;
const FAR_BLD_IN = PIPELINE_THRESHOLDS.lod.farCityBuildingFadeInM;
const FAR_BLD_OUT = PIPELINE_THRESHOLDS.lod.farCityBuildingFadeOutM;
const FAR_ROAD = PIPELINE_THRESHOLDS.lod.farCityRoadDiscardM;
const FAR_ROAD_IN = PIPELINE_THRESHOLDS.lod.farCityRoadFadeInM;
const FAR_ROAD_OUT = PIPELINE_THRESHOLDS.lod.farCityRoadFadeOutM;

/**
 * 1) 원거리 건물 세로 실루엣(900m ~ 30km) + 야간 층별 창문 발광
 */
export const FAR_BLD_SIL_WGSL = /* wgsl */ `
${WORLD_COMMON_WGSL}

struct FarSilVsIn {
  @location(0) position: vec3<f32>,
  @location(1) side: f32,
};

struct FarSilVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) groundXZ: vec2<f32>,
  @location(2) sideSign: f32,
  @location(3) localY: f32,
  @location(4) baseElevM: f32,
  @location(5) axis: f32,
};

@vertex
fn vsMain(in: FarSilVsIn) -> FarSilVsOut {
  var out: FarSilVsOut;
  let g = vec2<f32>(in.position.x, in.position.z);
  let distM = length(g);
  if (distM < ${FAR_BLD[0].toFixed(1)} || distM > ${FAR_BLD[1].toFixed(1)}) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    return out;
  }

  let baseElevM = sampleDemElevM(g);
  let curv = earthCurvatureDrop(g);
  let sideSign = select(1.0, -1.0, in.side < 0.0);
  // 정수부 = 반폭 × 10, 소수부 = 건물 방향(farBuildingsLoad.ts packSilSide)
  let halfWidthM = max(floor(abs(in.side)) * 0.1, 6.0);
  out.axis = fract(abs(in.side)) / 0.98;
  // 카메라를 향해 수평으로 펼침
  let viewXZ = g / max(distM, 1.0);
  let rightXZ = vec2<f32>(-viewXZ.y, viewXZ.x);
  let worldXZ = g + rightXZ * (sideSign * halfWidthM);
  let worldPos = vec3<f32>(worldXZ.x, baseElevM + in.position.y - curv, worldXZ.y);

  out.pos = projectWorld(worldPos);
  out.worldPos = worldPos;
  out.groundXZ = g;
  out.sideSign = sideSign;
  out.localY = in.position.y;
  out.baseElevM = baseElevM;
  return out;
}

fn farHash21(p: vec2<f32>) -> f32 {
  var q = fract(p * vec2<f32>(127.1, 311.7));
  q += dot(q, q + 34.53);
  return fract(q.x * q.y);
}

// 보이는 두 벽면의 너비 비율과 법선(앱 farCityGlsl.ts SIL_FACE_GLSL 과 같은 식)
fn silFaceNormal(x: f32, axis: f32, toEye: vec2<f32>, right: vec2<f32>) -> vec2<f32> {
  let th = axis * 1.5707963;
  var u = vec2<f32>(cos(th), sin(th));
  var v = vec2<f32>(-u.y, u.x);
  let du = dot(u, toEye);
  let dv = dot(v, toEye);
  u *= select(1.0, -1.0, du < 0.0);
  v *= select(1.0, -1.0, dv < 0.0);
  let wu = abs(du) / max(abs(du) + abs(dv), 1e-4);
  let uLeft = dot(u, right) < dot(v, right);
  let edge = -1.0 + 2.0 * select(1.0 - wu, wu, uLeft);
  return select(v, u, (x < edge) == uLeft);
}

@fragment
fn fsMain(in: FarSilVsOut) -> @location(0) vec4<f32> {
  let distM = length(in.groundXZ);
  if (distM < ${FAR_BLD[0].toFixed(1)} || distM > ${FAR_BLD[1].toFixed(1)} || abs(in.sideSign) > 0.92) {
    discard;
  }
  let light = computeBrunetonLighting(in.worldPos, max(in.baseElevM, 0.0));
  let sunDir = normalize(world.sun.xyz);

  // 시선 반대 법선 + 좌우 곡면 각도로 태양 직달광·그늘 입체감 부여
  let viewToBld = in.groundXZ / max(distM, 1.0);
  let faceFwd = -viewToBld;
  let faceRight = vec2<f32>(-viewToBld.y, viewToBld.x);
  let nXZ = silFaceNormal(in.sideSign / 0.92, in.axis, faceFwd, faceRight);
  let N = vec3<f32>(nXZ.x, 0.0, nXZ.y);

  let bSeed = floor(in.groundXZ * 0.05);
  let tone = farHash21(bSeed);
  let warm = farHash21(bSeed + vec2<f32>(29.3, 71.7));
  // 근거리 3D 건물(buildings.wgsl.ts) 평균 외벽 밝기와 정합해 근·원경 전환 팝 방지
  let bldAlb = mix(vec3<f32>(0.255, 0.245, 0.235), vec3<f32>(0.205, 0.215, 0.230), warm) * (0.86 + 0.28 * tone);
  let hGrad = 0.72 + 0.30 * smoothstep(0.0, 32.0, in.localY);
  let hFrac = clamp(in.localY / 28.0, 0.0, 1.0);

  let sunUpGate = smoothstep(${SUN_UP[0].toFixed(2)}, ${SUN_UP[1].toFixed(2)}, sunDir.y);
  let ndotl = max(dot(N, sunDir), 0.0);
  let skyVis = 0.56 + 0.18 * hFrac;
  let directSun = light.sunIrr * ndotl * sunUpGate;
  let directFlat = light.sunIrr * max(sunDir.y, 0.0) * sunUpGate;
  let coolSkyIrr = light.skyIrr * mix(vec3<f32>(1.0), vec3<f32>(0.90, 0.96, 1.08), hFrac);
  let warmBounceIrr = (light.skyIrr * ${S.wallWarmBounce.sky.toFixed(2)} + directFlat * ${S.wallWarmBounce.sun.toFixed(2)}) * vec3<f32>(1.14, 0.98, 0.80) * (1.0 - 0.45 * hFrac);

  let cosVS = clamp(dot(vec3<f32>(viewToBld.x, 0.0, viewToBld.y), sunDir), 0.0, 1.0);
  let rimEdge = smoothstep(0.30, 0.78, abs(in.sideSign));
  let rimLight = bldAlb * (light.sunIrr * 0.015 * smoothstep(-0.02, 0.08, sunDir.y) + light.skyIrr * 0.10) * pow(cosVS, 2.2) * rimEdge * 0.55 * (1.0 / PI);

  var surfaceRad = bldAlb * hGrad * (directSun + coolSkyIrr * skyVis + warmBounceIrr) * (1.0 / PI) + rimLight;

  // 야간 원거리 층별 창문 불빛 (태양 고도에 따른 연속 페이드 + 안개·연무 감쇠 정합)
  let sunGlowFade = smoothstep(${FAR_GLOW[0].toFixed(3)}, ${FAR_GLOW[1].toFixed(3)}, world.sun.w);
  let effGlow = world.building.y * sunGlowFade;
  let winRate = world.building.x;
  if (effGlow > 0.0005 && winRate > 0.005 && in.localY >= 1.5) {
    let floorIdx = floor(in.localY / 4.0);
    let colIdx = floor((in.sideSign + 1.0) * 1.5);
    let wHash = farHash21(bSeed + vec2<f32>(colIdx * 13.7, floorIdx * 7.3));
    if (wHash < winRate) {
      let fy = fract(in.localY / 4.0);
      let dKm = distM * 0.001;
      let hazeExtEst = world.haze.y + world.haze.x;
      let hazeSoft = clamp(1.0 - exp(-hazeExtEst * dKm * 0.45), 0.0, 0.85);
      let rawBand = mix(smoothstep(0.15, 0.30, fy) * (1.0 - smoothstep(0.72, 0.88, fy)), 0.72, smoothstep(2500.0, 7500.0, distM));
      let band = mix(rawBand, 0.62, hazeSoft);
      let tTone = fract(wHash * 31.7);
      let warmC = vec3<f32>(1.0, 0.70, 0.34);
      let softC = vec3<f32>(1.0, 0.88, 0.64);
      let coolC = vec3<f32>(0.84, 0.91, 1.0);
      var tempCol = mix(warmC, softC, smoothstep(0.0, 0.58, tTone));
      tempCol = mix(tempCol, coolC, smoothstep(0.62, 1.0, tTone));
      let farFade = smoothstep(${FAR_BLD_IN[0].toFixed(1)}, ${FAR_BLD_IN[1].toFixed(1)}, distM) * (1.0 - smoothstep(${FAR_BLD_OUT[0].toFixed(1)}, ${FAR_BLD_OUT[1].toFixed(1)}, distM));
      let distFalloff = 1.0 / pow(1.0 + dKm / 5.5, 0.60);
      surfaceRad += tempCol * effGlow * band * farFade * distFalloff * (0.55 + 0.45 * fract(wHash * 17.3)) * 0.019;
    }
  }

  let finalRad = applyAerialPerspective(surfaceRad, in.worldPos);
  return vec4<f32>(max(finalRad, vec3<f32>(0.0)), 1.0);
}
`;

/**
 * 2) 원거리 주간·야간 연속 간선도로 리본 (820m ~ 26km)
 */
export const FAR_ROAD_WGSL = /* wgsl */ `
${WORLD_COMMON_WGSL}

struct FarRoadVsIn {
  @location(0) position: vec3<f32>,
  @location(1) offset: vec3<f32>,
};

struct FarRoadVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) distM: f32,
  @location(2) sideSign: f32,
  @location(3) elevM: f32,
};

@vertex
fn vsMain(in: FarRoadVsIn) -> FarRoadVsOut {
  var out: FarRoadVsOut;
  let gCenter = vec2<f32>(in.position.x, in.position.z);
  let d = length(gCenter);
  if (d < ${FAR_ROAD[0].toFixed(1)} || d > ${FAR_ROAD[1].toFixed(1)}) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    return out;
  }

  let sideSign = select(1.0, -1.0, in.offset.z < 0.0);
  let effHalfW = max(abs(in.offset.z), d * 0.0018);
  let g = gCenter + in.offset.xy * (sideSign * effHalfW);
  let elevM = sampleDemElevM(g);
  let curv = earthCurvatureDrop(g);
  // 지형 삼각형 보간 오차에 파묻히지 않도록 +1.1m 띄움
  let worldPos = vec3<f32>(g.x, elevM + 1.10 - curv, g.y);

  out.pos = projectWorld(worldPos);
  out.worldPos = worldPos;
  out.distM = length(g);
  out.sideSign = sideSign;
  out.elevM = elevM;
  return out;
}

@fragment
fn fsMain(in: FarRoadVsOut) -> @location(0) vec4<f32> {
  if (in.distM < ${FAR_ROAD[0].toFixed(1)} || in.distM > ${FAR_ROAD[1].toFixed(1)}) {
    discard;
  }
  let absS = abs(in.sideSign);
  let edgeA = 1.0 - smoothstep(0.84, 1.0, absS);
  let distFade = smoothstep(${FAR_ROAD_IN[0].toFixed(1)}, ${FAR_ROAD_IN[1].toFixed(1)}, in.distM) * (1.0 - smoothstep(${FAR_ROAD_OUT[0].toFixed(1)}, ${FAR_ROAD_OUT[1].toFixed(1)}, in.distM));
  let alpha = edgeA * distFade * 0.90;
  if (alpha <= 0.01) {
    discard;
  }

  let light = computeBrunetonLighting(in.worldPos, max(in.elevM, 0.0));
  let sunDir = normalize(world.sun.xyz);
  let curbBand = smoothstep(0.64, 0.78, absS);
  let roadAlb = mix(vec3<f32>(0.036, 0.038, 0.044), vec3<f32>(0.22, 0.225, 0.235), curbBand);
  let directSun = light.sunIrr * max(sunDir.y, 0.0) * smoothstep(${SUN_UP[0].toFixed(2)}, ${SUN_UP[1].toFixed(2)}, sunDir.y);
  var surfaceRad = roadAlb * (directSun + light.skyIrr * 0.85) * (1.0 / PI);

  // 야간 간선도로 은은한 가로등 노면 반사 (태양 고도에 따른 연속 페이드)
  let nightRoadFade = smoothstep(${FAR_GLOW[0].toFixed(3)}, ${FAR_GLOW[1].toFixed(3)}, world.sun.w);
  let effRoadGlow = world.building.y * nightRoadFade;
  if (effRoadGlow > 0.0005) {
    surfaceRad += vec3<f32>(1.0, 0.75, 0.40) * effRoadGlow * (1.0 - curbBand) * 0.0022;
  }

  let finalRad = applyAerialPerspective(surfaceRad, in.worldPos);
  return vec4<f32>(max(finalRad, vec3<f32>(0.0)), alpha);
}
`;
