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

// 외해 마스크를 부드럽게(4칸 보간) — 한 칸이 수십~수백 m 라 그대로 쓰면 경계가 계단
fn sampleSeaMaskSmooth(groundXZ: vec2<f32>) -> f32 {
  if (world.render.x < 0.5 || world.farDem.w < 0.5) {
    return 1.0;
  }
  let dims = vec2<i32>(textureDimensions(seaMaskTex, 0));
  let uv = (world.farDem.xy + groundXZ / max(world.farDem.z, 1.0)) / max(world.farDem.w, 1.0);
  let t = clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)) * vec2<f32>(dims) - 0.5;
  let i = vec2<i32>(floor(t));
  let f = t - floor(t);
  let hi = dims - vec2<i32>(1, 1);
  let lo = vec2<i32>(0, 0);
  let a = textureLoad(seaMaskTex, clamp(i, lo, hi), 0).r;
  let b = textureLoad(seaMaskTex, clamp(i + vec2<i32>(1, 0), lo, hi), 0).r;
  let c = textureLoad(seaMaskTex, clamp(i + vec2<i32>(0, 1), lo, hi), 0).r;
  let d = textureLoad(seaMaskTex, clamp(i + vec2<i32>(1, 1), lo, hi), 0).r;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// 파도 한 갈래의 기울기. 깊은 물 분산(ω = √(g·k)), 화소보다 잘아지면 사라지게 해 무아레를 막음
fn waveSlope(p: vec2<f32>, dir: vec2<f32>, lambdaM: f32, amp: f32, warp: f32, footM: f32, t: f32) -> vec2<f32> {
  let k = 6.2831853 / lambdaM;
  let keep = 1.0 - smoothstep(0.15, 0.5, footM / lambdaM);
  return dir * (amp * keep * cos(dot(p, dir) * k + warp - sqrt(9.81 * k) * t));
}

// riverW: 0 = 바다, 1 = 강 · 호수. foamW: 물가 포말 양. footM: 화소 하나가 수면에서 덮는 길이(m)
fn shadeWaterSurface(
  groundXZ: vec2<f32>,
  footM: f32,
  rd: vec3<f32>,
  sunDir: vec3<f32>,
  light: LightingPair,
  depthM: f32,
  riverW: f32,
  foamW: f32,
  highQ: bool,
) -> vec3<f32> {
  let t = world.render.z;
  // 파봉이 끝없는 직선이 되지 않게 위상을 느리게 흔듦
  let n1 = valueNoise2(groundXZ * 0.006);
  let n2 = valueNoise2(groundXZ * 0.027 + vec2<f32>(17.0, 5.0));
  let warp = 7.0 * n1 + 5.0 * n2;
  var slope = waveSlope(groundXZ, vec2<f32>(0.857, 0.515), 53.0, 0.012, warp, footM, t)
    + waveSlope(groundXZ, vec2<f32>(0.292, 0.956), 31.0, 0.013, -warp * 1.3, footM, t);
  slope *= 1.0 - 0.75 * riverW;   // 강에는 긴 너울이 없음
  slope += waveSlope(groundXZ, vec2<f32>(0.982, -0.189), 17.0, 0.014, warp * 1.7, footM, t);
  if (highQ) {
    slope += waveSlope(groundXZ, vec2<f32>(-0.454, 0.891), 9.7, 0.015, warp * 2.3, footM, t)
      + waveSlope(groundXZ, vec2<f32>(0.669, 0.743), 5.3, 0.016, -warp * 3.1, footM, t);
  }
  // 물결은 무리 지어 옴 — 세기를 군데군데 달리해 천 같은 격자를 깸
  let n3 = valueNoise2(groundXZ * 0.045 + vec2<f32>(3.0, 41.0) + vec2<f32>(t * 0.05, 0.0));
  slope *= 0.35 + 1.3 * n3;
  let N = normalize(vec3<f32>(-slope.x, 1.0, -slope.y));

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
  let shallowCol = mix(vec3<f32>(0.025, 0.105, 0.135), vec3<f32>(0.022, 0.068, 0.072), riverW);
  let deepCol = mix(vec3<f32>(0.008, 0.028, 0.058), vec3<f32>(0.012, 0.040, 0.054), riverW);
  let waterCol = mix(shallowCol, deepCol, smoothstep(0.5, 22.0, depthM));
  let waterDiffuse = waterCol * (light.skyIrr + light.sunIrr * max(sunDir.y, 0.0)) * (1.0 / PI);

  // 태양 정반사 글린트
  let H = normalize(sunDir + V);
  let ndoth = max(dot(N, H), 0.0);
  let spec = pow(ndoth, 220.0) * 1.45 + pow(ndoth, 28.0) * 0.04;
  let sunGlint = light.sunIrr * spec * smoothstep(-0.02, 0.06, sunDir.y);

  let foamRad = vec3<f32>(0.65, 0.70, 0.74) * (light.skyIrr + light.sunIrr * max(sunDir.y, 0.0)) * (1.0 / PI) * foamW;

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

  let footM = max(length(dpdx(in.groundXZ)), length(dpdy(in.groundXZ)));

  // 지형 법선·경사(tanθ)를 먼저 계산해 수면이 언덕·산비탈 위로 기어오르는 것을 차단
  let N = terrainNormal(in.groundXZ, distM);
  let ny = max(N.y, 1e-3);
  let tanSlope = sqrt(max(0.0, 1.0 - ny * ny)) / ny;
  let flatWaterGuard = 1.0 - smoothstep(0.06, 0.16, tanSlope);

  // 포장(시멘트 인도·건물 주변 + 아스팔트 도로) 제외 — 수면이 해안 도로·건물 부지를 침수하지 않도록 보호
  let paveAny = max(smoothstep(0.44, 0.56, pave.r), smoothstep(0.46, 0.54, pave.g));
  let dryGuard = (1.0 - smoothstep(0.45, 0.75, paveAny)) * flatWaterGuard;

  // 물 판별은 화소마다(정점값을 쓰면 삼각형 모양으로 잘림):
  // 근거리(paveTex 3.125 m/px)에서는 성긴 urban.g(25 m/px)를 max 로 겹치지 않고 pave.b 로 교체
  let hasPave = world.urbanMeta.w > 0.5 && world.urbanMeta.z > 1.0;
  let paveDist = max(abs(in.groundXZ.x), abs(in.groundXZ.y)) / max(world.urbanMeta.z, 1.0);
  let paveEdge = select(0.0, 1.0 - smoothstep(0.84, 0.90, paveDist), hasPave);
  let waterRaw = mix(urban.g, pave.b, paveEdge);
  let waterRawFlat = waterRaw * dryGuard;
  let mapWater = smoothstep(0.32, 0.64, waterRawFlat);

  let elevPx = sampleDemElevM(in.groundXZ);
  let openSea = smoothstep(0.4, 0.6, sampleSeaMaskSmooth(in.groundXZ)) * (1.0 - smoothstep(0.1, 0.3, elevPx)) * dryGuard;
  let waterW = max(mapWater, openSea);

  var waterRad = vec3<f32>(0.0);
  if (waterW > 0.01) {
    // 바다와 강을 높이로 이어 붙여 두 마스크가 만나는 곳에 색 경계가 없게 함
    let riverW = smoothstep(0.5, 2.5, elevPx) * (1.0 - openSea);
    // DEM 의 바다는 대부분 0 m(수심 모름) — 얕은 바다로 보지 않고 연안 평균 수심으로 봄
    let depthM = max(-elevPx, mix(12.0, 4.0, riverW));
    // 포말은 실제 물가(고해상도 물 마스크의 가장자리)에만
    // 마스크가 끝나는 테두리도 값이 옅어지므로 그 앞에서 끔(안 끄면 바다 한가운데 흰 선)
    let paveIn = select(0.0, 1.0 - smoothstep(0.82, 0.89, paveDist), hasPave);
    let shore = smoothstep(0.34, 0.5, waterRawFlat) * (1.0 - smoothstep(0.6, 0.92, waterRawFlat)) * paveIn;
    let foamN = valueNoise2(in.groundXZ * 0.22 + vec2<f32>(world.render.z * 0.25, 0.0));
    let foamW = shore * smoothstep(0.3, 0.75, foamN) * (1.0 - riverW) * 0.35;
    waterRad = shadeWaterSurface(in.groundXZ, footM, rd, sunDir, light, depthM, riverW, foamW, highQ);
  }

  var surfaceRad: vec3<f32>;

  if (waterW > 0.99) {
    surfaceRad = waterRad;
  } else {
    // ── DEM 지형 + 도시 지반 + 근거리 도로/인도 셰이딩 ──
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
      let lampPool = pave.a * lampGlow * flatW * (1.0 - waterW);
      landRad += vec3<f32>(1.0, 0.78, 0.46) * lampPool * 0.0085;
    }

    // 4) 수면 합성 (물가 경계 부드럽게 블렌딩)
    surfaceRad = mix(landRad, waterRad, waterW);
  }

  let finalRad = applyAerialPerspective(surfaceRad, in.worldPos);
  return vec4<f32>(max(finalRad, vec3<f32>(0.0)), 1.0);
}
`;
