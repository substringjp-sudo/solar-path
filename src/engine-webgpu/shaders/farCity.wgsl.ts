/**
 * farCity.wgsl.ts — 순수 WebGPU 원거리 건물 실루엣 · 원거리 도로 리본 · 원거리 야간 불빛 셰이더.
 *
 * 기존 `loadFarBuildings` / `buildFarBuildingLights`가 만든 버퍼를
 * 그대로 소비해 900m ~ 30km 원거리 스카이라인과 간선도로망을 Reverse-Z 깊이 버퍼 위에서 렌더링합니다.
 */
import { OPTICS_RATIOS } from '../../engine/volumetric/opticsRatios';
import { PIPELINE_THRESHOLDS } from '../../engine/volumetric/pipelineThresholds';
import { WORLD_COMMON_WGSL } from './worldCommon.wgsl';

const S = OPTICS_RATIOS.surface;
const SUN_UP = PIPELINE_THRESHOLDS.sun.sunUpGate;
const FAR_GLOW = PIPELINE_THRESHOLDS.sun.farGlowFade;
const FAR_BLD_MAX = PIPELINE_THRESHOLDS.lod.farCityBuildingDiscardM[1];
const FAR_BLD_OUT = PIPELINE_THRESHOLDS.lod.farCityBuildingFadeOutM;

/**
 * 1) 원거리 건물 세로 실루엣(900m ~ 30km) + 야간 층별 창문 발광
 * - @group(1) 공용 buildingShadowBindGroup 으로 detailEndM 기반 동적 시작 거리(`farCityMeta`)와
 *   근거리 3D 건물 겹침 차단(`bldHeightTex`)을 WebGL2 `BuildingFieldShadersFar`와 동일하게 적용합니다.
 */
export const FAR_BLD_SIL_WGSL = /* wgsl */ `
${WORLD_COMMON_WGSL}

struct FarCityExtraUniforms {
  // x: bldHeightHalfM, y: bldShadowActive (0/1), z: bldHeightSize (512.0), w: deckShadowActive (0/1)
  shadowMeta: vec4<f32>,
  roofRegion: vec4<f32>,
  climateSnow: vec4<f32>,
  // x: farCityInnerM (~950 m), y: farCityFadeIn1M (~1250 m), z: 0, w: 0
  farCityMeta: vec4<f32>,
};
@group(1) @binding(0) var<uniform> farExtra: FarCityExtraUniforms;
@group(1) @binding(1) var bldHeightTex: texture_2d<f32>;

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
  let farInnerM = max(farExtra.farCityMeta.x, 850.0);
  if (distM < farInnerM || distM > ${FAR_BLD_MAX.toFixed(1)}) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    return out;
  }

  // 망원 부채꼴 고해상도 3D 건물 오버레이와 겹치는 원거리 실루엣 차단
  if (farExtra.farCityMeta.z >= 0.0 && farExtra.farCityMeta.w > 1.0) {
    let teleOuterM = floor(farExtra.farCityMeta.w) * 10.0;
    if (distM < teleOuterM) {
      let teleAz = farExtra.farCityMeta.z;
      let teleCosHalf = fract(farExtra.farCityMeta.w);
      let bldDir = g / max(distM, 1.0);
      let secDir = vec2<f32>(sin(teleAz), -cos(teleAz));
      if (dot(bldDir, secDir) >= teleCosHalf) {
        out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
        return out;
      }
    }
  }

  // 근거리 3D 건물 발자국과 겹치는 중거리 실루엣 차단 (WebGL2 bf_hasDetailBuildingAt 정합)
  if (farExtra.shadowMeta.y > 0.5 && farExtra.shadowMeta.x > 1.0 && distM < farExtra.shadowMeta.x) {
    let halfM = farExtra.shadowMeta.x;
    let bUv = (g + vec2<f32>(halfM)) / (2.0 * halfM);
    if (bUv.x > 0.002 && bUv.x < 0.998 && bUv.y > 0.002 && bUv.y < 0.998) {
      let maxIdx = i32(farExtra.shadowMeta.z) - 1;
      let tc = clamp(vec2<i32>(bUv * farExtra.shadowMeta.z), vec2<i32>(0), vec2<i32>(maxIdx));
      if (textureLoad(bldHeightTex, tc, 0).r > 1.0) {
        out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
        return out;
      }
    }
  }

  // 꼭대기는 앉는 높이(바다 바닥이 아니라 수면)에서 재고, 밑동은 땅에 둬 틈이 안 생김
  let baseElevM = select(sampleDemElevM(g), sampleBldBaseElevM(g), in.position.y > 0.5);
  let curv = earthCurvatureDrop(g);
  let sideSign = select(1.0, -1.0, in.side < 0.0);
  // 정수부 = 반폭 × 10, 소수부 = 건물 방향(farBuildingsLoad.ts packSilSide)
  let halfWidthM = floor(abs(in.side)) * 0.1;
  out.axis = fract(abs(in.side)) / 0.98;

  // WebGL2 BuildingFieldShadersFar 와 동일한 최소 화면 각폭 하한 (4~30 km 서브픽셀 소실 방지 + 첨탑 유지)
  let dSafe = max(distM, farInnerM);
  let pxDiam = clamp(3400.0 / dSafe, 2.0, 5.4);
  let minPxScale = smoothstep(0.0, 4.0, halfWidthM);
  let zoomInv = min(1.0, max(world.camUp.w, 0.01) * 1.73205);
  let halfRad = max(halfWidthM / dSafe, pxDiam * 0.00058 * minPxScale * zoomInv);
  let effHalfW = halfRad * dSafe;

  // 카메라를 향해 수평으로 펼침
  let viewXZ = g / max(distM, 1.0);
  let rightXZ = vec2<f32>(-viewXZ.y, viewXZ.x);
  let worldXZ = g + rightXZ * (sideSign * effHalfW);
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
  let farInnerM = max(farExtra.farCityMeta.x, 850.0);
  let farFade1M = max(farExtra.farCityMeta.y, farInnerM + 150.0);
  if (distM < farInnerM || distM > ${FAR_BLD_MAX.toFixed(1)} || abs(in.sideSign) > 0.78) {
    discard;
  }
  let light = computeBrunetonLighting(in.worldPos, max(in.baseElevM, 0.0));
  let sunDir = normalize(world.sun.xyz);

  // 시선 반대 법선 + 각진 상자 두 면 법선으로 태양 직달광·그늘 입체감 부여
  let viewToBld = in.groundXZ / max(distM, 1.0);
  let faceFwd = -viewToBld;
  let faceRight = vec2<f32>(-viewToBld.y, viewToBld.x);
  let nXZ = silFaceNormal(in.sideSign / 0.78, in.axis, faceFwd, faceRight);
  let N = vec3<f32>(nXZ.x, 0.0, nXZ.y);

  let bSeed = floor(in.groundXZ * 0.05);
  let tone = farHash21(bSeed);
  let warm = farHash21(bSeed + vec2<f32>(29.3, 71.7));
  // WebGL2 FAR_CITY_ALB_GLSL (0.148..0.122) 와 buildings.wgsl.ts 외벽 밝기 사이 자연 정합
  let bldAlb = mix(vec3<f32>(0.185, 0.180, 0.174), vec3<f32>(0.145, 0.152, 0.165), warm) * (0.86 + 0.28 * tone);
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
  let rimEdge = smoothstep(0.28, 0.72, abs(in.sideSign));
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
      let farFade = smoothstep(farInnerM, farFade1M, distM) * (1.0 - smoothstep(${FAR_BLD_OUT[0].toFixed(1)}, ${FAR_BLD_OUT[1].toFixed(1)}, distM));
      let distFalloff = 1.0 / pow(1.0 + dKm / 5.5, 0.60);
      surfaceRad += tempCol * effGlow * band * farFade * distFalloff * (0.55 + 0.45 * fract(wHash * 17.3)) * 0.019;
    }
  }

  let finalRad = applyAerialPerspective(surfaceRad, in.worldPos);
  return vec4<f32>(max(finalRad, vec3<f32>(0.0)), 1.0);
}
`;
