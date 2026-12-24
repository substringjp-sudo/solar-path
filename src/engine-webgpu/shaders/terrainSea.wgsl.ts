/**
 * terrainSea.wgsl.ts — Phase 2+ 순수 WebGPU DEM 지형 · 해수면 · 내륙 하천/호수 · 근거리 도로/포장 통합 셰이더.
 *
 * - 동심원 극좌표 메쉬 정점(eastM, southM)에서 근거리/원거리 Terrarium DEM 고도를 수동 쌍선형 디코드
 * - 외해(seaMask)는 해수면(0m)으로 클램핑, 내륙 하천·호수(paveTex.b / urbanTex.g)는 지형 고도 위 물리 수면으로 셰이딩
 * - 근거리 도로·인도(paveTex.rg SDF)와 도시 지반(urbanTex.rb)을 지형 알베도에 합성하고 야간 가로등 빛웅덩이(paveTex.a) 표현
 * - Bruneton 물리 조명 · 경계층 연무 · 공중 원근 적용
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

fn shadeWaterSurface(
  groundXZ: vec2<f32>,
  distM: f32,
  rd: vec3<f32>,
  sunDir: vec3<f32>,
  light: LightingPair,
  depthM: f32,
  isRiver: bool,
  highQ: bool,
) -> vec3<f32> {
  let t = world.render.z;
  let freqScale = select(1.0, 1.65, isRiver);
  let w1 = sin(groundXZ.x * 0.11 * freqScale + t * 1.15 + groundXZ.y * 0.06 * freqScale);
  let w2 = cos(groundXZ.y * 0.14 * freqScale - t * 0.92 + groundXZ.x * 0.05 * freqScale);
  let waveFade = 1.0 / (1.0 + distM * 0.0009);
  let waveAmp = select(0.014, 0.028, highQ) * select(1.0, 0.65, isRiver) * waveFade;
  let N = normalize(vec3<f32>(w1 * waveAmp, 1.0, w2 * waveAmp));

  let V = -rd;
  let ndotv = max(dot(N, V), 0.001);
  let fresnel = 0.025 + 0.975 * pow(1.0 - ndotv, 5.0);

  // 반사 방향 하늘 복사휘도 샘플 (Bruneton LUT)
  let R = reflect(rd, N);
  let botR = atm.radiiAndMieG.x;
  let r0 = clampRadius(atm, botR + max(world.eye.w, 0.002));
  let muR = clampCosine(max(R.y, 0.004));
  let muS = clampCosine(sunDir.y);
  let nuR = clampCosine(dot(R, sunDir));
  let reflScat = sampleScattering3D(atm, scatteringTex, linearSamp, r0, muR, muS, nuR, false);
  let reflMie = sampleScattering3D(atm, singleMieTex, linearSamp, r0, muR, muS, nuR, false);
  let skyRefl = (reflScat * rayleighPhase(nuR) + reflMie * miePhase(atm.radiiAndMieG.z, nuR)) * atm.skyRadToLum.xyz;

  // 수심 기반 수면 산란색 (강/호수는 짙은 청록, 외해는 딥블루)
  let shallowCol = select(vec3<f32>(0.025, 0.105, 0.135), vec3<f32>(0.022, 0.068, 0.072), isRiver);
  let deepCol = select(vec3<f32>(0.008, 0.028, 0.058), vec3<f32>(0.012, 0.040, 0.054), isRiver);
  let waterCol = mix(shallowCol, deepCol, smoothstep(0.5, 22.0, depthM));
  let waterDiffuse = waterCol * (light.skyIrr + light.sunIrr * max(sunDir.y, 0.0)) * (1.0 / PI);

  // 태양 정반사 글린트
  let H = normalize(sunDir + V);
  let ndoth = max(dot(N, H), 0.0);
  let spec = pow(ndoth, 220.0) * 1.45 + pow(ndoth, 28.0) * 0.04;
  let sunGlint = light.sunIrr * spec * smoothstep(-0.02, 0.06, sunDir.y);

  // 해안선 물가 포말 (외해만)
  var foamRad = vec3<f32>(0.0);
  if (!isRiver) {
    let foamW = (1.0 - smoothstep(0.0, 2.2, depthM)) * (0.45 + 0.55 * sin(distM * 0.25 - t * 2.0));
    foamRad = vec3<f32>(0.65, 0.70, 0.74) * (light.skyIrr + light.sunIrr * max(sunDir.y, 0.0)) * (1.0 / PI) * foamW * 0.32;
  }

  return mix(waterDiffuse, skyRefl, fresnel) + sunGlint + foamRad;
}

@fragment
fn fsMain(in: TerrainVsOut) -> @location(0) vec4<f32> {
  let toSurf = in.worldPos - world.eye.xyz;
  let distM = length(toSurf);
  let rd = toSurf / max(distM, 1e-4);
  let sunDir = normalize(world.sun.xyz);
  let highQ = world.render.w > 0.5;
  let light = computeBrunetonLighting(max(in.elevM, 0.0));

  let urban = sampleUrbanMask(in.groundXZ);
  let pave = samplePaveMask(in.groundXZ);

  // 외해 또는 내륙 하천·호수 수계 판별 (고해상도 pave.b 우선, 그 밖은 urban.g)
  let riverMask = max(smoothstep(0.32, 0.58, pave.b), smoothstep(0.42, 0.68, urban.g));
  let isOcean = in.seaFlag > 0.5;

  var surfaceRad: vec3<f32>;

  if (isOcean) {
    let depthM = max(-in.elevM, 0.0);
    surfaceRad = shadeWaterSurface(in.groundXZ, distM, rd, sunDir, light, depthM, false, highQ);
  } else {
    // ── DEM 지형 + 도시 지반 + 근거리 도로/인도 셰이딩 ──
    let N = terrainNormal(in.groundXZ, distM);
    let slope = 1.0 - clamp(N.y, 0.0, 1.0);
    let flatW = 1.0 - smoothstep(0.28, 0.58, slope);
    var albedo = computeTerrainAlbedo(in.groundXZ, in.elevM, slope, highQ);

    // 1) 도시·거주지 토지이용 기반 회색 콘크리트/시가지 지반
    let urbanW = clamp(max(urban.r * 0.78, urban.b * 0.92), 0.0, 1.0) * flatW;
    let urbanCol = vec3<f32>(0.155, 0.158, 0.162) * (0.90 + 0.20 * valueNoise2(in.groundXZ * 0.04));
    albedo = mix(albedo, urbanCol, urbanW * 0.78);

    // 2) 근거리 포장(시멘트 인도 + 아스팔트 도로 SDF, 0.5 등고선에서 대각선 직선 복원)
    let paveGrain = 0.88 + 0.24 * valueNoise2(in.groundXZ * 0.35);
    let concreteW = smoothstep(0.44, 0.56, pave.r) * flatW;
    let asphaltW = smoothstep(0.46, 0.54, pave.g) * flatW;
    // 연석/도로 가장자리 밝은 테두리 (SDF 0.38 ~ 0.49 구간)
    let curbW = smoothstep(0.37, 0.44, pave.g) * (1.0 - smoothstep(0.47, 0.52, pave.g)) * flatW;

    let concreteCol = vec3<f32>(0.21, 0.212, 0.208) * paveGrain;
    let curbCol = vec3<f32>(0.29, 0.295, 0.302) * paveGrain;
    let asphaltCol = vec3<f32>(0.048, 0.050, 0.054) * paveGrain;

    albedo = mix(albedo, concreteCol, concreteW * 0.88);
    albedo = mix(albedo, curbCol, curbW * 0.75);
    albedo = mix(albedo, asphaltCol, asphaltW * 0.96);

    let ndotl = max(dot(N, sunDir), 0.0);
    let skyVis = 0.55 + 0.45 * N.y;
    let directSun = light.sunIrr * ndotl * smoothstep(-0.03, 0.05, sunDir.y);
    var landRad = albedo * (directSun + light.skyIrr * skyVis) * (1.0 / PI);

    // 3) 야간 가로등 빛 웅덩이 (pave.a)
    let lampGlow = world.building.y;
    if (lampGlow > 0.005 && pave.a > 0.02) {
      let lampPool = pave.a * lampGlow * flatW * (1.0 - riverMask);
      landRad += vec3<f32>(1.0, 0.78, 0.46) * lampPool * 0.0085;
    }

    // 4) 내륙 하천·호수 수면 합성 (강변 경계 부드럽게 블렌딩)
    if (riverMask > 0.01) {
      let riverRad = shadeWaterSurface(in.groundXZ, distM, rd, sunDir, light, 4.0, true, highQ);
      surfaceRad = mix(landRad, riverRad, riverMask);
    } else {
      surfaceRad = landRad;
    }
  }

  let finalRad = applyAerialPerspective(surfaceRad, in.worldPos);
  return vec4<f32>(max(finalRad, vec3<f32>(0.0)), 1.0);
}
`;
