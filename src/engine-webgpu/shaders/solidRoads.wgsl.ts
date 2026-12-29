/** solidRoads.wgsl.ts — 입체 도로 리본: 정점(높이·로컬 좌표) + 프래그먼트(보도·연석·아스팔트·차선 해석적 렌더링). */
import { OPTICS_RATIOS } from '../../engine/volumetric/opticsRatios';
import { PIPELINE_THRESHOLDS } from '../../engine/volumetric/pipelineThresholds';
import { TERRAIN_SEA_WGSL } from './terrainSea.wgsl';

const SUN_UP = PIPELINE_THRESHOLDS.sun.sunUpGate;
const MIN_CLOUD_T = OPTICS_RATIOS.surface.minGlobalCloudTrans.toFixed(2);

export const SOLID_ROADS_WGSL = /* wgsl */ `
${TERRAIN_SEA_WGSL}

struct SolidRoadVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) groundXZ: vec2<f32>,
  @location(1) worldPos: vec3<f32>,
  @location(2) elevM: f32,
  @location(3) roadAttr: vec4<f32>,
};

// 정점 = [동, 남, 높이, 조각 크기(m, solidRoads.ts)], [uAcross, sAlong, carriageHalfW, flags]
@vertex
fn vsSolidRoad(@location(0) v: vec4<f32>, @location(1) rAttr: vec4<f32>) -> SolidRoadVsOut {
  let worldPos = vec3<f32>(v.x, v.z - earthCurvatureDrop(v.xy), v.y);
  let clip = projectWorld(worldPos);
  // 땅 격자가 성겨 노면을 뚫지 않게 깊이만 거리의 0.6 % 앞으로(앱과 같은 양)
  let pull = select(1.0, 0.994, clip.w > 0.5);

  var out: SolidRoadVsOut;
  out.pos = vec4<f32>(clip.xy * pull, clip.z, clip.w * pull);
  out.groundXZ = v.xy;
  out.worldPos = worldPos;
  out.elevM = v.z;
  out.roadAttr = rAttr;
  return out;
}

@fragment
fn fsSolidRoad(in: SolidRoadVsOut) -> @location(0) vec4<f32> {
  // WGSL 균일 제어 흐름(uniform control flow) 보장을 위해 미분은 분기 전에 계산
  let fwX = fwidth(in.roadAttr.x);
  let fwY = fwidth(in.roadAttr.y);
  let dpdxPos = dpdx(in.worldPos);
  let dpdyPos = dpdy(in.worldPos);

  let toSurf = in.worldPos - world.eye.xyz;
  let distM = length(toSurf);
  let rd = toSurf / max(distM, 1e-4);
  let sunDir = normalize(world.sun.xyz);
  let light = computeBrunetonLightingBase(in.worldPos, max(in.elevM, 0.0));
  let cloudShadow = light.cloudT;

  let pave = samplePaveMask(in.groundXZ);
  let crossAsph = smoothstep(0.46, 0.54, pave.g);
  let paveGrain = 0.88 + 0.24 * valueNoise2(in.groundXZ * 0.35);

  let rFlags = floor(in.roadAttr.w + 0.5);
  let rIsTop = (rFlags - 2.0 * floor(rFlags * 0.5)) > 0.5;
  let rNoWalk = (floor(rFlags * 0.5) - 2.0 * floor(rFlags * 0.25)) > 0.5;
  let rLanes = floor(rFlags * 0.125);

  let concreteCol = vec3<f32>(0.21, 0.212, 0.208) * paveGrain;
  let curbCol = vec3<f32>(0.29, 0.295, 0.302) * paveGrain;
  var asphaltCol = vec3<f32>(0.048, 0.050, 0.054) * paveGrain;

  var albedo = concreteCol;
  var asphaltW = 0.0;

  if (rIsTop) {
    let rHalf = in.roadAttr.z;
    let rX = in.roadAttr.x;
    let rA = abs(rX);
    let rAa = clamp(fwX * 0.6, 0.04, 0.35);

    let rAsph = 1.0 - smoothstep(rHalf - rAa, rHalf + rAa, rA);
    let rWalk = select(1.0 - rAsph, 0.0, rNoWalk);
    let rEdge = select(rWalk * (1.0 - smoothstep(rHalf + 0.35 - rAa, rHalf + 0.35 + rAa, rA)), 0.0, rNoWalk);

    // 교차로에서 다른 차도가 가로지르는 곳은 uPaveTex 아스팔트(crossAsph)가 우선해 보도가 교차로를 막지 않도록 처리
    asphaltW = max(rAsph, crossAsph);
    let concreteW = rWalk * (1.0 - crossAsph);
    let curbW = rEdge * (1.0 - crossAsph);

    // 리본 자체 좌표 기준 차선(0~420m, TerrainFieldFrag3.ts / bridgeDecks.ts 와 같은 규격)
    if (rLanes > 1.5 && distM < 420.0) {
      let rlPx = max(fwX, 0.02);
      let rlPy = max(fwY, 0.02);
      let rlFade = 1.0 - smoothstep(320.0, 420.0, distM);
      let rlLaneW = (2.0 * rHalf - 1.0) / rLanes;
      let rlK = abs(fract(rA / rlLaneW + 0.5) - 0.5) * rlLaneW;
      let rlIn = step(0.5 * rlLaneW, rHalf - 0.5 - rA) * step(0.5 * rlLaneW, rA);
      let rlDash = mix(step(fract(in.roadAttr.y / 8.0), 0.375), 0.375, smoothstep(4.0, 8.0, rlPy));
      let rlEdgeW = clamp((0.075 + 0.5 * rlPx - abs(rA - rHalf + 0.45)) / rlPx, 0.0, 1.0) * min(1.0, 0.15 / rlPx);
      let rlDivW = clamp((0.075 + 0.5 * rlPx - abs(rlK)) / rlPx, 0.0, 1.0) * min(1.0, 0.15 / rlPx) * rlIn * rlDash;
      let rlWhite = max(rlEdgeW, rlDivW);
      let rlCtrSingle = clamp((0.075 + 0.5 * rlPx - abs(rX)) / rlPx, 0.0, 1.0) * min(1.0, 0.15 / rlPx);
      let rlCtrDouble = clamp((0.07 + 0.5 * rlPx - abs(rA - 0.17)) / rlPx, 0.0, 1.0) * min(1.0, 0.14 / rlPx);
      let rlCtr = select(rlCtrSingle, rlCtrDouble, rLanes > 3.5);
      let paintGrain = 0.90 + 0.18 * valueNoise2(in.groundXZ * 0.85);
      let inCarriage = step(rA, rHalf);
      asphaltCol = mix(asphaltCol, vec3<f32>(0.58, 0.58, 0.56) * paintGrain, rlWhite * rlFade * inCarriage * 0.88);
      asphaltCol = mix(asphaltCol, vec3<f32>(0.54, 0.42, 0.12) * paintGrain, rlCtr * rlFade * inCarriage * 0.85);
    }

    albedo = mix(concreteCol, curbCol, curbW);
    albedo = mix(albedo, asphaltCol, asphaltW);
    // 보도 없음(고속도로·자동차전용도로)에서 차도 외곽이 남은 경우 아스팔트로 유지
    albedo = mix(albedo, asphaltCol, select(0.0, 1.0 - concreteW, rNoWalk));
  }

  let cloudSunTransRoad = clamp(1.0 - light.air.x, ${MIN_CLOUD_T}, 1.0);
  let roadWetness = select(
    0.0,
    clamp((1.0 - cloudSunTransRoad) * smoothstep(0.0, 0.3, max(world.haze.y, 0.0)), 0.0, 1.0) * asphaltW,
    asphaltW > 0.01,
  );
  albedo *= mix(1.0, 0.65, roadWetness);

  // 상판은 수평에 가깝고, 옆면은 수직에 가깝도록 기하 법선 추정
  let nGeom = normalize(cross(dpdyPos, dpdxPos));
  let nFlip = select(-nGeom, nGeom, nGeom.y >= 0.0);
  let N = select(normalize(nFlip), vec3<f32>(0.0, 1.0, 0.0), rIsTop);

  let elevPx = sampleDemElevM(in.groundXZ);
  let ndotl = max(dot(N, sunDir), 0.0);
  let sunUpGate = smoothstep(${SUN_UP[0].toFixed(2)}, ${SUN_UP[1].toFixed(2)}, sunDir.y);
  var terrainShadow: f32 = 1.0;
  if (ndotl > 0.001 && sunUpGate > 0.001) {
    terrainShadow = sampleTerrainSunShadow(in.groundXZ, in.elevM, sunDir, distM);
    if (terrainShadow > 0.001) {
      terrainShadow *= sampleBuildingSunShadow(in.groundXZ, in.elevM, sunDir, distM, terrainExtra.bldHeightMeta);
    }
  }
  let skyOcc = sampleSkyHorizonOcc(in.groundXZ, elevPx, N, distM, 1.0);
  let bldAo = sampleBuildingContactAo(in.groundXZ, distM, terrainExtra.bldHeightMeta);
  let skyVis = (0.55 + 0.45 * N.y) * skyOcc * bldAo;
  let directSun = light.sunIrr * cloudShadow * terrainShadow * ndotl * sunUpGate;
  var landRad = albedo * (directSun + light.skyIrr * skyVis) * (1.0 / PI);

  if (roadWetness > 0.01) {
    let Vroad = -rd;
    let ndotvRoad = max(dot(N, Vroad), 0.02);
    let roadFresnel = (0.03 + 0.97 * pow(1.0 - ndotvRoad, 5.0)) * 0.55;
    let Rroad = reflect(rd, N);
    let roadCloudRefl = sampleReflectedCloud(Rroad);
    let roadSkyBase = (light.skyIrr * 0.22 + light.sunIrr * (cloudSunTransRoad * 0.03)) * (1.0 / PI);
    let roadReflRad = roadSkyBase * roadCloudRefl.a + roadCloudRefl.rgb;
    landRad = mix(landRad, roadReflRad, clamp(roadFresnel * roadWetness, 0.0, 0.65));
  }

  let lampGlow = world.building.y;
  if (lampGlow > 0.005 && pave.a > 0.02 && rIsTop) {
    let wetLampBoost = 1.0 + roadWetness * 1.4;
    landRad += vec3<f32>(1.0, 0.78, 0.46) * (pave.a * lampGlow) * 0.0085 * wetLampBoost;
  }

  let finalRad = applyAerialPerspective(landRad, in.worldPos);
  return vec4<f32>(max(finalRad, vec3<f32>(0.0)), 1.0);
}
`;
