/**
 * roads.wgsl.ts — 도로 메시(`roadSurfaceMesh.ts` · `farRoads.ts`)의 WGSL. 넓히기 · 덮는 몫 · 차선 규칙은 `engine/scene/roadSurfaceGlsl.ts` 와 같습니다.
 */
import { LANES_OF_FIELD } from '../../utils/buildings/roadLampAlign';
import { OPTICS_RATIOS } from '../../engine/volumetric/opticsRatios';
import { PIPELINE_THRESHOLDS } from '../../engine/volumetric/pipelineThresholds';
import { ROAD_UNPACK_WGSL } from '../../utils/buildings/meshVerts';
import { ROAD_CODE, ROAD_DRAPE_BASE, ROAD_DRAPE_T, ROAD_LAYER, ROAD_SPAN_T } from '../../utils/buildings/roadSurfaceMesh';
import { ROAD_WGSL_COLOR } from '../../engine/scene/roadPalette';
import { SEABED_M, SPAN_SIDE_TAN } from '../../engine/scene/roadSurfaceGlsl';
import { TERRAIN_SHARED_WGSL } from './terrainSea.wgsl';

const SUN_UP = PIPELINE_THRESHOLDS.sun.sunUpGate;
const FAR_GLOW = PIPELINE_THRESHOLDS.sun.farGlowFade;
const MIN_CLOUD_T = OPTICS_RATIOS.surface.minGlobalCloudTrans.toFixed(2);
const f = (v: number) => v.toFixed(1);
const bit = (n: number) => `((c & ${n}u) != 0u)`;

export const ROADS_WGSL = /* wgsl */ `
${TERRAIN_SHARED_WGSL}
${ROAD_UNPACK_WGSL}

struct RoadVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) groundXZ: vec2<f32>,
  @location(1) worldPos: vec3<f32>,
  @location(2) elevM: f32,
  @location(3) roadAttr: vec3<f32>,
  @location(4) @interpolate(flat) code: u32,
  @location(5) cover: f32,
};

// 길이 놓이는 높이(WebGL rd_seat 와 같은 식): 다리는 물 위에서만 수면부터 띄우고, 깊은 바다 바닥으로 읽힌 땅의 길은 수면에.
fn roadSeat(hGround: f32, lift: f32) -> f32 {
  if (lift > ${f(ROAD_SPAN_T)}) { return max(hGround, 0.0) + mix(lift, 0.6, smoothstep(0.0, 4.0, hGround)); }
  return mix(hGround, 0.0, smoothstep(${f(-SEABED_M[0])}, ${f(-SEABED_M[1])}, -hGround)) + lift;
}

// v = [동, 남, 높이, 조각 크기 + 층], a = [가로, 진행 방향 거리 또는 옆 방향 각, 차도 반폭, 코드]
@vertex
fn vsRoad(@location(0) q: vec4<i32>, @location(1) b: vec4<i32>) -> RoadVsOut {
  let v = rdPlace(q, b);
  let a = rdAttr(b);
  var g = v.xy;
  var cover = 1.0;
  var full = 1.0;
  var sideM = 0.0;
  var code = a.w;
  let railBit = select(0.0, ${f(ROAD_CODE.RAIL)}, code >= ${f(ROAD_CODE.RAIL)});
  let baseCode = code - railBit;
  if (baseCode >= ${f(ROAD_CODE.FAR)}) {
    // 먼 리본: 정점이 가운데 줄에 겹쳐 있어 옆으로 벌립니다. 화소보다 가늘면 화소만큼 넓히고 그 몫만큼 옅게.
    let fade = floor(baseCode / 64.0) - ${f(ROAD_CODE.FAR / 64)};
    let side = vec2<f32>(cos(a.y), sin(a.y));
    let dc = max(length(g), 1.0);
    let rad = dot(side, g / dc);
    let up = clamp((world.eye.y - sampleDemElevM(g)) / dc, 0.004, 1.0);
    let seen = sqrt(max(0.0, 1.0 - rad * rad) + rad * rad * up * up);
    let widen = clamp(0.0014 * dc * world.camUp.w / (max(1.0, abs(a.x)) * seen), 1.0, 16.0);
    sideM = max(0.0, rad * sign(a.x)) * ${SPAN_SIDE_TAN} * dc * world.camUp.w;
    g += side * a.x * widen;
    full = clamp(fade / 63.0, 0.0, 1.0);
    cover = full / widen;
    code = baseCode - 64.0 * fade + railBit;
  }
  var elev = v.z;
  if (v.z < ${f(ROAD_DRAPE_T)}) { 
    let lift = v.z - (${f(ROAD_DRAPE_BASE)});
    elev = roadSeat(sampleDemElevM(g), lift);
    // 물 위의 다리: 옅게 섞을 땅색이 없으므로 화소를 그대로 채우고, 먼 쪽 가장자리를 세워 옆면 두께를 줌
    if (lift > ${f(ROAD_SPAN_T)} && elev - lift < 0.01) { cover = full; elev += sideM; }
  }
  let worldPos = vec3<f32>(g.x, elev - earthCurvatureDrop(g), g.y);
  let clip = projectWorld(worldPos);
  // 땅 격자가 성겨 노면을 뚫지 않도록 깊이만 미세하게 당김 (과도한 당김으로 건물 벽을 뚫는 현상 방지)
  let pull = select(1.0, 0.9991 - 0.00015 * floor(v.w / ${f(ROAD_LAYER)}), clip.w > 0.5);

  var out: RoadVsOut;
  out.pos = vec4<f32>(clip.xy * pull, clip.z, clip.w * pull);
  out.groundXZ = g;
  out.worldPos = worldPos;
  out.elevM = elev;
  out.roadAttr = a.xyz;
  out.code = u32(code + 0.5);
  out.cover = cover;
  return out;
}

fn rsLine(x: f32, c: f32, w: f32, fw: f32) -> f32 {
  return clamp((min(x + 0.5 * fw, c + 0.5 * w) - max(x - 0.5 * fw, c - 0.5 * w)) / max(fw, 1e-3), 0.0, 1.0);
}
fn rsSpan(x: f32, lo: f32, hi: f32, fw: f32) -> f32 { return rsLine(x, 0.5 * (lo + hi), hi - lo, fw); }
// 점선: 주기 per 안에서 앞 on 만큼. 화소가 주기보다 크면 평균.
fn rsDash(x: f32, on: f32, per: f32, fw: f32) -> f32 {
  return mix(rsLine(x - per * floor(x / per), 0.5 * on, on, fw), on / per, smoothstep(0.5 * per, per, fw));
}
/** x = 아스팔트, y = 보도 · 콘크리트, z = 연석(셋의 합 1) */
fn rsCover(c: u32, at: vec3<f32>, px: f32) -> vec3<f32> {
  if (c == 0u) { return vec3<f32>(0.0, 1.0, 0.0); }
  if (!${bit(ROAD_CODE.WALK)}) { return vec3<f32>(1.0, 0.0, 0.0); }
  if (c >= ${ROAD_CODE.FAR}u) { return vec3<f32>(0.0, 1.0, 0.0); }
  let k = 1.0 - rsSpan(abs(at.x) - at.z, 0.24, 1e4, px);
  return vec3<f32>(0.0, 1.0 - k, k);
}
/** 차선: x = 흰 칠, y = 노란 칠. fw = (가로, 진행) 화소 발자국(m) */
fn rsMarks(c: u32, at: vec3<f32>, fw: vec2<f32>) -> vec2<f32> {
  if (c >= ${ROAD_CODE.FAR}u || c == 0u || ${bit(ROAD_CODE.WALK)} || ${bit(ROAD_CODE.JUNCTION)}) { return vec2<f32>(0.0); }
  let off = at.x;
  let d = at.y;
  let halfW = at.z;
  let ao = abs(off);
  let laneBits = f32((c / ${ROAD_CODE.LANES}u) % 8u);
  let lanes = ${LANES_OF_FIELD.wgsl('laneBits')};
  let fo = max(fw.x, 0.01);
  let fa = max(fw.y, 0.01);
  let oneway = ${bit(ROAD_CODE.ONEWAY)};
  let crossing = ${bit(ROAD_CODE.CROSS)};
  let stopping = ${bit(ROAD_CODE.STOP)};
  let warm = ${bit(ROAD_CODE.YELLOW)};
  let open = select(${bit(ROAD_CODE.OPEN_NEG)}, ${bit(ROAD_CODE.OPEN_POS)}, off > 0.0);
  var white = 0.0;
  var yellow = 0.0;
  let cw = select(0.0, select(3.6, 5.0, halfW > 7.0), crossing);
  let stopAt = cw + select(0.6, 2.0, crossing);
  if (crossing) { white = rsDash(off + 0.25, 0.5, 1.0, fo) * rsSpan(ao, -1.0, halfW - 0.35, fo) * rsSpan(d, 0.3, cw, fa); }
  if (stopping && select(${bit(ROAD_CODE.APPROACH_NEG)}, ${bit(ROAD_CODE.APPROACH_POS)}, off > 0.0)) {
    white = max(white, rsSpan(ao, select(0.15, -1.0, oneway), halfW - 0.35, fo) * rsLine(d, stopAt + 0.22, 0.45, fa));
  }
  if (lanes > 1.5) {
    let body = select(1.0, rsSpan(d, stopAt + 0.45, 1e4, fa), stopping || crossing);
    let laneW = (2.0 * halfW - 1.0) / lanes;
    let edge = select(body * rsLine(ao, halfW - 0.45, 0.15, fo), 0.0, open);
    if (oneway && warm && lanes > 2.5 && off < 0.0) { yellow = edge; } else { white = max(white, edge); }
    if (!oneway) {
      let ctr = body * select(rsLine(off, 0.0, 0.15, fo), rsLine(ao, 0.17, 0.14, fo), lanes > 3.5);
      if (warm) { yellow = max(yellow, ctr); } else { white = max(white, ctr); }
    }
    let k = select(abs(fract(ao / laneW + 0.5) - 0.5), abs(fract(off / laneW + 0.5 * lanes + 0.5) - 0.5), oneway) * laneW;
    let inner = step(0.5 * laneW, halfW - 0.5 - ao) * select(step(0.5 * laneW, ao), 1.0, oneway);
    let solid = select(0.0, 1.0 - smoothstep(25.0, 25.5, d - stopAt), stopping || crossing);
    white = max(white, body * inner * rsLine(k, 0.0, 0.15, fo) * max(rsDash(d, 3.0, 8.0, fa), solid));
  }
  return vec2<f32>(white, yellow);
}

@fragment
fn fsRoad(in: RoadVsOut) -> @location(0) vec4<f32> {
  // 미분은 분기 전에(균일 제어 흐름)
  let fw = max(vec2<f32>(length(vec2<f32>(dpdx(in.roadAttr.x), dpdy(in.roadAttr.x))), length(vec2<f32>(dpdx(in.roadAttr.y), dpdy(in.roadAttr.y)))), vec2<f32>(1e-3));
  let dpdxPos = dpdx(in.worldPos);
  let dpdyPos = dpdy(in.worldPos);

  // 근거리 지면 도로·보도가 건물 발자국 내부로 파고드는 화소 차단 (bldHeightTex 텍셀 직접 조회로 경계 번짐 방지)
  let baseRoadCode = in.code & (${ROAD_CODE.RAIL - 1}u);
  if (baseRoadCode < ${ROAD_CODE.FAR}u && terrainExtra.bldHeightMeta.y > 0.5 && terrainExtra.bldHeightMeta.x > 1.0) {
    let bHalf = terrainExtra.bldHeightMeta.x;
    let bUv = (in.groundXZ + vec2<f32>(bHalf)) / (2.0 * bHalf);
    if (bUv.x > 0.002 && bUv.x < 0.998 && bUv.y > 0.002 && bUv.y < 0.998) {
      let bMaxIdx = i32(terrainExtra.bldHeightMeta.z) - 1;
      let bTc = clamp(vec2<i32>(bUv * terrainExtra.bldHeightMeta.z), vec2<i32>(0), vec2<i32>(bMaxIdx));
      if (textureLoad(bldHeightTex, bTc, 0).r > 1.5) {
        discard;
      }
    }
  }

  let toSurf = in.worldPos - world.eye.xyz;
  let distM = length(toSurf);
  let rd = toSurf / max(distM, 1e-4);
  let sunDir = normalize(world.sun.xyz);
  let light = computeBrunetonLightingBase(in.worldPos, max(in.elevM, 0.0));
  let cloudShadow = light.cloudT;
  let pave = samplePaveMask(in.groundXZ);
  let paveGrain = 0.88 + 0.24 * valueNoise2(in.groundXZ * 0.35);

  let isTop = (in.code & ${ROAD_CODE.TOP}u) != 0u;
  let isRail = (in.code & ${ROAD_CODE.RAIL}u) != 0u;
  let part = rsCover(in.code & (${ROAD_CODE.RAIL - 1}u), in.roadAttr, fw.x);
  let asphaltW = select(part.x, 0.0, isRail);
  var swCol = vec3<f32>(0.245, 0.240, 0.230);
  var curbCol = vec3<f32>(0.335, 0.330, 0.322);
  if (!isRail && part.y + part.z > 0.01 && baseRoadCode < ${ROAD_CODE.FAR}u) {
    let swDist = max(0.0, abs(in.roadAttr.x) - in.roadAttr.z);
    let pRow = floor(in.roadAttr.y / 0.28);
    let pQ = vec2<f32>((swDist + (pRow - 2.0 * floor(pRow * 0.5)) * 0.21) / 0.42, in.roadAttr.y / 0.28);
    let pF = fract(pQ);
    let pVis = 1.0 - smoothstep(0.22, 0.58, max(fw.x / 0.42, fw.y / 0.28));
    let pJoint = max(1.0 - rsSpan(pF.x, 0.04, 0.96, max(fw.x / 0.42, 1e-3)), 1.0 - rsSpan(pF.y, 0.04, 0.96, max(fw.y / 0.28, 1e-3))) * pVis;
    let pTone = mix(0.5, hash21(floor(pQ)), pVis);
    swCol = mix(vec3<f32>(0.225, 0.220, 0.210), vec3<f32>(0.268, 0.260, 0.246), pTone) * (1.0 - 0.22 * pJoint);
    // 넓은 인도 가로수·화단 포켓(연석 안쪽 0.48~1.48 m, 12 m 주기)
    let plVis = 1.0 - smoothstep(180.0, 420.0, distM);
    if (plVis > 0.01 && swDist > 0.35 && swDist < 1.75) {
      let pCyc = in.roadAttr.y + 4.5 - 12.0 * floor((in.roadAttr.y + 4.5) / 12.0);
      let bedM = rsSpan(swDist, 0.48, 1.48, max(fw.x, 0.04)) * rsSpan(pCyc, 1.2, 3.6, max(fw.y, 0.05)) * plVis;
      let rimM = max(0.0, rsSpan(swDist, 0.38, 1.58, max(fw.x, 0.04)) * rsSpan(pCyc, 1.08, 3.72, max(fw.y, 0.05)) - bedM) * plVis;
      let shrubCol = mix(vec3<f32>(0.042, 0.080, 0.038), vec3<f32>(0.068, 0.114, 0.052), hash21(floor(in.groundXZ * 2.2)));
      swCol = mix(swCol, vec3<f32>(0.162, 0.160, 0.156), rimM * 0.85);
      swCol = mix(swCol, shrubCol, bedM * 0.92);
    }
    let cJoint = (1.0 - rsSpan(fract(in.roadAttr.y), 0.025, 0.975, max(fw.y, 1e-3))) * (1.0 - smoothstep(0.25, 0.65, fw.y));
    curbCol *= (1.0 - 0.22 * cJoint);
  }
  var albedo = (${ROAD_WGSL_COLOR.asphalt} * part.x + swCol * part.y + curbCol * part.z) * paveGrain;
  if (isRail) {
    let bCell = floor(vec2<f32>(in.roadAttr.x * 5.0, in.roadAttr.y * 5.0));
    let bNoise = fract(sin(dot(bCell, vec2<f32>(127.1, 311.7))) * 43758.5453);
    let ballast = mix(vec3<f32>(0.11, 0.105, 0.098), vec3<f32>(0.16, 0.15, 0.14), bNoise) * paveGrain;
    let tieOn = smoothstep(0.45, 0.55, 1.0 - abs(fract(in.roadAttr.y / 0.65) - 0.5) * 2.0 / 0.34);
    let trackOff = select(abs(in.roadAttr.x), abs(abs(in.roadAttr.x) - 1.9), in.roadAttr.z >= 2.8);
    let tieMask = tieOn * (1.0 - smoothstep(1.05, 1.25, trackOff)) * (1.0 - smoothstep(180.0, 320.0, distM));
    let railCol = mix(ballast, vec3<f32>(0.085, 0.068, 0.055), tieMask * 0.85);
    let railLine = 1.0 - smoothstep(0.06, 0.11 + fw.x * 0.5, abs(trackOff - 0.7175));
    let railFade = 1.0 - smoothstep(260.0, 480.0, distM);
    albedo = mix(railCol, vec3<f32>(0.36, 0.37, 0.39), railLine * railFade);
  }
  if (!isRail) {
    let marks = rsMarks(in.code, in.roadAttr, fw);   // 거리로 지우지 않음 — 화소보다 가늘어지면 rsLine 이 덮은 몫만큼 옅게 함
    let paintGrain = 0.90 + 0.18 * valueNoise2(in.groundXZ * 0.85);
    albedo = mix(albedo, ${ROAD_WGSL_COLOR.white} * paintGrain, marks.x * 0.88);
    albedo = mix(albedo, ${ROAD_WGSL_COLOR.yellow} * paintGrain, marks.y * 0.85);
  }

  let cloudSunTransRoad = clamp(1.0 - light.air.x, ${MIN_CLOUD_T}, 1.0);
  let roadSnowCover = clamp(terrainExtra.climateSnow.x, 0.0, 1.0);
  if (roadSnowCover > 0.01 && isTop) {
    let snowRoadW = roadSnowCover * mix(0.75, 0.22, asphaltW);
    albedo = mix(albedo, vec3<f32>(0.44, 0.48, 0.54), snowRoadW * 0.80);
  }
  let roadWetness = clamp(terrainExtra.climateSeason.x, 0.0, 1.0) * (1.0 - roadSnowCover * 0.85) * max(asphaltW, part.y * 0.40);
  albedo *= mix(1.0, 0.62, roadWetness);

  // 상판은 수평에 가깝고, 옆면은 수직에 가깝도록 기하 법선 추정
  let nGeom = normalize(cross(dpdyPos, dpdxPos));
  let nFlip = select(-nGeom, nGeom, nGeom.y >= 0.0);
  let N = select(normalize(nFlip), vec3<f32>(0.0, 1.0, 0.0), isTop);

  let elevPx = sampleDemElevM(in.groundXZ);
  let ndotl = max(dot(N, sunDir), 0.0);
  let sunUpGate = smoothstep(${SUN_UP[0].toFixed(2)}, ${SUN_UP[1].toFixed(2)}, sunDir.y);
  let bakedShade = sampleBakedTerrainShade(in.groundXZ);
  let useBakedGround = bakedShade.a > 0.5 && abs(in.elevM - elevPx) < 1.5;
  var terrainShadow: f32 = 1.0;
  if (ndotl > 0.001 && sunUpGate > 0.001) {
    if (useBakedGround) {
      terrainShadow = bakedShade.r;
    } else {
      terrainShadow = sampleTerrainSunShadow(in.groundXZ, in.elevM, sunDir, distM);
      if (terrainShadow > 0.001) {
        terrainShadow *= sampleBuildingSunShadow(in.groundXZ, in.elevM, sunDir, distM, terrainExtra.bldHeightMeta);
      }
    }
  }
  let skyOcc = 1.0;
  let bldAo = select(
    sampleBuildingContactAo(in.groundXZ, distM, terrainExtra.bldHeightMeta),
    bakedShade.b,
    bakedShade.a > 0.5,
  );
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
  if (lampGlow > 0.005 && pave.a > 0.02 && isTop) {
    let wetLampBoost = 1.0 + roadWetness * 1.4;
    landRad += vec3<f32>(1.0, 0.78, 0.46) * (pave.a * lampGlow) * 0.0085 * wetLampBoost;
  }

  // 가로등 자리 지도(±4 km) 밖의 큰길: 줄지은 가로등이 비춘 노면의 평균 밝기
  if (in.code >= ${ROAD_CODE.FAR}u && lampGlow > 0.0005) {
    landRad += vec3<f32>(1.0, 0.75, 0.40) * (lampGlow * 0.0022 * smoothstep(3600.0, 4200.0, distM) * smoothstep(${FAR_GLOW[0].toFixed(3)}, ${FAR_GLOW[1].toFixed(3)}, world.sun.w));
  }

  let finalRad = applyAerialPerspective(landRad, in.worldPos);
  return vec4<f32>(max(finalRad, vec3<f32>(0.0)), in.cover);
}
`;
