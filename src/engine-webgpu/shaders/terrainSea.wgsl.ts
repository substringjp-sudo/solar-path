/**
 * terrainSea.wgsl.ts — Phase 2 순수 WebGPU DEM 지형 + 해수면 통합 셰이더.
 *
 * - 동심원 극좌표 메쉬 정점(eastM, southM)에서 근거리/원거리 Terrarium DEM 고도를 수동 쌍선형 디코드
 * - 지구 곡률 낙차 적용, 외해 연결 해역은 해수면(0m)으로 클램핑해 해안선·수심 표현
 * - 프래그먼트에서 중앙차분 법선, 경사·고도 기반 자연 바이옴 알베도, Bruneton 물리 조명·공중 원근
 * - 해수면은 프레넬 하늘 반사(Bruneton LUT), 태양 정반사 글린트, 수심 흡수색, 물가 포말 합성
 */
import { WORLD_COMMON_WGSL } from './worldCommon.wgsl';

export const TERRAIN_SEA_WGSL = /* wgsl */ `
${WORLD_COMMON_WGSL}

struct TerrainVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) groundXZ: vec2<f32>,
  @location(1) worldPos: vec3<f32>,
  @location(2) elevM: f32,
  @location(3) seaFlag: f32,
};

@vertex
fn vsMain(@location(0) groundXZ: vec2<f32>) -> TerrainVsOut {
  let elevM = sampleDemElevM(groundXZ);
  let seaMask = sampleSeaMask(groundXZ);
  let isSea = select(0.0, 1.0, (elevM <= 0.15) && (seaMask > 0.5));
  let surfaceElev = select(elevM, 0.0, isSea > 0.5);
  let worldY = surfaceElev - earthCurvatureDrop(groundXZ);
  let worldPos = vec3<f32>(groundXZ.x, worldY, groundXZ.y);

  var out: TerrainVsOut;
  out.pos = projectWorld(worldPos);
  out.groundXZ = groundXZ;
  out.worldPos = worldPos;
  out.elevM = elevM;
  out.seaFlag = isSea;
  return out;
}

fn hash21(p: vec2<f32>) -> f32 {
  var q = fract(p * vec2<f32>(123.34, 456.21));
  q += dot(q, q + 45.32);
  return fract(q.x * q.y);
}

fn valueNoise2(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = hash21(i);
  let b = hash21(i + vec2<f32>(1.0, 0.0));
  let c = hash21(i + vec2<f32>(0.0, 1.0));
  let d = hash21(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn terrainNormal(groundXZ: vec2<f32>, distM: f32) -> vec3<f32> {
  // 거리에 따라 차분 간격을 키워 원거리 앨리어싱 방지
  let stepM = clamp(distM * 0.006, 8.0, 90.0);
  let hL = sampleDemElevM(groundXZ - vec2<f32>(stepM, 0.0));
  let hR = sampleDemElevM(groundXZ + vec2<f32>(stepM, 0.0));
  let hN = sampleDemElevM(groundXZ - vec2<f32>(0.0, stepM));
  let hS = sampleDemElevM(groundXZ + vec2<f32>(0.0, stepM));
  let dhdx = (hR - hL) / (2.0 * stepM);
  let dhdz = (hS - hN) / (2.0 * stepM);
  return normalize(vec3<f32>(-dhdx, 1.0, -dhdz));
}

fn computeTerrainAlbedo(groundXZ: vec2<f32>, elevM: f32, slope: f32, highQ: bool) -> vec3<f32> {
  let sand = vec3<f32>(0.34, 0.31, 0.25);
  let lowland = vec3<f32>(0.11, 0.145, 0.088);
  let forest = vec3<f32>(0.068, 0.105, 0.058);
  let rock = vec3<f32>(0.17, 0.165, 0.158);
  let alpine = vec3<f32>(0.24, 0.235, 0.228);

  var col = mix(sand, lowland, smoothstep(0.5, 8.0, elevM));
  col = mix(col, forest, smoothstep(45.0, 260.0, elevM));
  col = mix(col, alpine, smoothstep(900.0, 1650.0, elevM));
  // 급경사는 암반 노출
  col = mix(col, rock, smoothstep(0.32, 0.68, slope));

  if (highQ) {
    let n1 = valueNoise2(groundXZ * 0.015);
    let n2 = valueNoise2(groundXZ * 0.075);
    let micro = (n1 * 0.65 + n2 * 0.35 - 0.5) * 0.26;
    col *= (1.0 + micro);
  }
  return max(col, vec3<f32>(0.02));
}

@fragment
fn fsMain(in: TerrainVsOut) -> @location(0) vec4<f32> {
  let toSurf = in.worldPos - world.eye.xyz;
  let distM = length(toSurf);
  let rd = toSurf / max(distM, 1e-4);
  let sunDir = normalize(world.sun.xyz);
  let highQ = world.render.w > 0.5;
  let light = computeBrunetonLighting(max(in.elevM, 0.0));

  var surfaceRad: vec3<f32>;

  if (in.seaFlag > 0.5) {
    // ── 해수면 물리 셰이딩 ──
    let t = world.render.z;
    // 잔물결 법선 섭동
    let w1 = sin(in.groundXZ.x * 0.11 + t * 1.15 + in.groundXZ.y * 0.06);
    let w2 = cos(in.groundXZ.y * 0.14 - t * 0.92 + in.groundXZ.x * 0.05);
    let waveFade = 1.0 / (1.0 + distM * 0.0009);
    let waveAmp = select(0.015, 0.032, highQ) * waveFade;
    let N = normalize(vec3<f32>(w1 * waveAmp, 1.0, w2 * waveAmp));

    let V = -rd;
    let ndotv = max(dot(N, V), 0.001);
    let fresnel = 0.02 + 0.98 * pow(1.0 - ndotv, 5.0);

    // 반사 방향 하늘 복사휘도 샘플
    let R = reflect(rd, N);
    let botR = atm.radiiAndMieG.x;
    let r0 = clampRadius(atm, botR + max(world.eye.w, 0.002));
    let muR = clampCosine(max(R.y, 0.004));
    let muS = clampCosine(sunDir.y);
    let nuR = clampCosine(dot(R, sunDir));
    let reflScat = sampleScattering3D(atm, scatteringTex, linearSamp, r0, muR, muS, nuR, false);
    let reflMie = sampleScattering3D(atm, singleMieTex, linearSamp, r0, muR, muS, nuR, false);
    let skyRefl = (reflScat * rayleighPhase(nuR) + reflMie * miePhase(atm.radiiAndMieG.z, nuR)) * atm.skyRadToLum.xyz;

    // 수심 기반 해수 산란색 (연안 에메랄드 → 외해 딥블루)
    let depthM = max(-in.elevM, 0.0);
    let shallowCol = vec3<f32>(0.025, 0.105, 0.135);
    let deepCol = vec3<f32>(0.008, 0.028, 0.058);
    let waterCol = mix(shallowCol, deepCol, smoothstep(0.5, 22.0, depthM));
    let waterDiffuse = waterCol * (light.skyIrr + light.sunIrr * max(sunDir.y, 0.0)) * (1.0 / PI);

    // 태양 정반사 글린트
    let H = normalize(sunDir + V);
    let ndoth = max(dot(N, H), 0.0);
    let spec = pow(ndoth, 220.0) * 1.45 + pow(ndoth, 28.0) * 0.04;
    let sunGlint = light.sunIrr * spec * smoothstep(-0.02, 0.06, sunDir.y);

    // 해안선 물가 포말
    let foamW = (1.0 - smoothstep(0.0, 2.2, depthM)) * (0.45 + 0.55 * sin(distM * 0.25 - t * 2.0));
    let foamRad = vec3<f32>(0.65, 0.70, 0.74) * (light.skyIrr + light.sunIrr * max(sunDir.y, 0.0)) * (1.0 / PI) * foamW * 0.32;

    surfaceRad = mix(waterDiffuse, skyRefl, fresnel) + sunGlint + foamRad;
  } else {
    // ── DEM 지형 물리 셰이딩 ──
    let N = terrainNormal(in.groundXZ, distM);
    let slope = 1.0 - clamp(N.y, 0.0, 1.0);
    let albedo = computeTerrainAlbedo(in.groundXZ, in.elevM, slope, highQ);

    let ndotl = max(dot(N, sunDir), 0.0);
    // 하늘 반구 차폐(경사가 가파를수록 천정광 소폭 감소)
    let skyVis = 0.55 + 0.45 * N.y;
    let directSun = light.sunIrr * ndotl * smoothstep(-0.03, 0.05, sunDir.y);
    surfaceRad = albedo * (directSun + light.skyIrr * skyVis) * (1.0 / PI);
  }

  let finalRad = applyAerialPerspective(surfaceRad, in.worldPos);
  return vec4<f32>(max(finalRad, vec3<f32>(0.0)), 1.0);
}
`;
