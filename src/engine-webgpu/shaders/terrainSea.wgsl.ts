/**
 * terrainSea.wgsl.ts — Phase 3 순수 WebGPU DEM 지형 · 토지피복 · 해수면 · 내륙 하천/호수 · 근거리 도로/포장 통합 셰이더.
 *
 * - 동심원 극좌표 메쉬 정점(eastM, southM)에서 근거리/원거리 Terrarium DEM 고도를 수동 쌍선형 디코드
 * - 정밀 DEM 차분 법선 + 경사 비례 미시 기복 + 급경사 절벽 Triplanar 지층/절리 법선 디테일
 * - MVT 4채널 토지피복(landcoverTex) + ESA WorldCover 3겹 위성 아틀라스(natureTex) 기반 숲·초원·농경지·모래·황무지·암반 알베도 및 미시 질감
 * - 외해(seaMask)는 해수면(0m)으로 클램핑, 내륙 하천·호수(paveTex.b / urbanTex.g)는 지형 고도 위 물리 수면으로 셰이딩
 * - 근거리 도로·인도(paveTex.rg SDF)와 도시 지반(urbanTex.rb)을 지형 알베도에 합성하고 야간 가로등 빛웅덩이(paveTex.a) 표현
 * - Bruneton 물리 조명 · 경계층 연무 · 공중 원근 적용
 */
import { NATURE_LEVELS, NATURE_SIZE } from '../../utils/terrain/landcoverTiles';
import { WORLD_COMMON_WGSL } from './worldCommon.wgsl';

const NAT_EDGE = (0.5 / NATURE_SIZE).toFixed(6);
const [NAT_L0, NAT_L1, NAT_L2] = NATURE_LEVELS.map((l) => l.halfM.toFixed(1));

export const TERRAIN_SEA_WGSL = /* wgsl */ `
${WORLD_COMMON_WGSL}

struct TerrainExtraUniforms {
  // x: landcoverHalfM (3200.0), y: mvtLandcoverValid (0/1), z: natureAtlasValid (0/1), w: natureSize (512.0)
  landcoverMeta: vec4<f32>,
};

@group(1) @binding(0) var<uniform> terrainExtra: TerrainExtraUniforms;
@group(1) @binding(1) var landcoverTex: texture_2d<f32>;
@group(1) @binding(2) var natureTex: texture_2d<f32>;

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

fn terrainNormalMacro(groundXZ: vec2<f32>, distM: f32) -> vec3<f32> {
  // 근거리 능선·계곡 해상도를 살리고 원거리에서는 점진적으로 넓혀 앨리어싱 방지
  let stepM = clamp(distM * 0.0028, 3.0, 75.0);
  let hL = sampleDemElevM(groundXZ - vec2<f32>(stepM, 0.0));
  let hR = sampleDemElevM(groundXZ + vec2<f32>(stepM, 0.0));
  let hN = sampleDemElevM(groundXZ - vec2<f32>(0.0, stepM));
  let hS = sampleDemElevM(groundXZ + vec2<f32>(0.0, stepM));
  let dhdx = (hR - hL) / (2.0 * stepM);
  let dhdz = (hS - hN) / (2.0 * stepM);
  return normalize(vec3<f32>(-dhdx, 1.0, -dhdz));
}

struct DetailNormalOut {
  normal: vec3<f32>,
  cliffStrata: f32,
};

fn perturbTerrainNormal(
  nMacro: vec3<f32>,
  groundXZ: vec2<f32>,
  elevM: f32,
  tanSlope: f32,
  distM: f32,
  footM: f32,
  paveAny: f32,
  highQ: bool,
) -> DetailNormalOut {
  var out: DetailNormalOut;
  out.cliffStrata = 0.5;

  // 도심 DEM 건물 잔차 위 도로는 수평에 가깝게 안정화
  var n = normalize(mix(nMacro, vec3<f32>(0.0, 1.0, 0.0), 0.90 * paveAny));
  if (paveAny > 0.98) {
    out.normal = n;
    return out;
  }

  let pixM = max(footM, max(0.05, distM * 0.0014));
  let ny0 = max(nMacro.y, 1e-3);
  let macroGrad = vec2<f32>(-nMacro.x, -nMacro.z) / ny0;
  let gradMag = length(macroGrad);

  // 1) DEM 텍셀 이하 규모 산등성·사면 미세 기복 (사면 기울기에 비례해 평지는 평온하게 유지)
  var addGrad = vec2<f32>(0.0);
  if (gradMag > 0.03) {
    let slopeScale = min(gradMag, 0.95) * 0.14;
    let vis18 = smoothstep(1.0, 3.0, 18.0 / pixM);
    if (vis18 > 0.001) {
      let e = 4.5;
      let c = valueNoise2(groundXZ * (1.0 / 18.0) + vec2<f32>(2.1, 7.3));
      let gx = valueNoise2((groundXZ + vec2<f32>(e, 0.0)) * (1.0 / 18.0) + vec2<f32>(2.1, 7.3)) - c;
      let gz = valueNoise2((groundXZ + vec2<f32>(0.0, e)) * (1.0 / 18.0) + vec2<f32>(2.1, 7.3)) - c;
      addGrad += vec2<f32>(gx, gz) * (2.0 * slopeScale * vis18);
    }
    if (highQ) {
      let vis7 = smoothstep(1.0, 3.0, 7.0 / pixM);
      if (vis7 > 0.001) {
        let e = 1.75;
        let c = valueNoise2(groundXZ * (1.0 / 7.0) + vec2<f32>(13.7, 4.9));
        let gx = valueNoise2((groundXZ + vec2<f32>(e, 0.0)) * (1.0 / 7.0) + vec2<f32>(13.7, 4.9)) - c;
        let gz = valueNoise2((groundXZ + vec2<f32>(0.0, e)) * (1.0 / 7.0) + vec2<f32>(13.7, 4.9)) - c;
        addGrad += vec2<f32>(gx, gz) * (2.4 * slopeScale * vis7);
      }
    }
  }

  // 2) 근거리 지면 요철 (0.6m ~ 110m 구간)
  let nearW = 1.0 - smoothstep(25.0, 110.0, distM);
  if (nearW > 0.001) {
    let vis2 = smoothstep(1.0, 3.0, 2.2 / pixM);
    if (vis2 > 0.001) {
      let e = 0.45;
      let c = valueNoise2(groundXZ * 0.45 + vec2<f32>(5.7, 19.3));
      let gx = valueNoise2((groundXZ + vec2<f32>(e, 0.0)) * 0.45 + vec2<f32>(5.7, 19.3)) - c;
      let gz = valueNoise2((groundXZ + vec2<f32>(0.0, e)) * 0.45 + vec2<f32>(5.7, 19.3)) - c;
      addGrad += vec2<f32>(gx, gz) * (0.22 * nearW * vis2);
    }
    if (highQ) {
      let vis06 = smoothstep(1.0, 3.0, 0.65 / pixM);
      if (vis06 > 0.001) {
        let e = 0.14;
        let c = valueNoise2(groundXZ * 1.55 + vec2<f32>(29.1, 11.4));
        let gx = valueNoise2((groundXZ + vec2<f32>(e, 0.0)) * 1.55 + vec2<f32>(29.1, 11.4)) - c;
        let gz = valueNoise2((groundXZ + vec2<f32>(0.0, e)) * 1.55 + vec2<f32>(29.1, 11.4)) - c;
        addGrad += vec2<f32>(gx, gz) * (0.26 * nearW * vis06);
      }
    }
  }

  let gd = vec2<f32>(-n.x, -n.z) / max(n.y, 1e-3) + addGrad * (1.0 - paveAny);
  n = normalize(vec3<f32>(-gd.x, 1.0, -gd.y));

  // 3) 급경사 절벽 Triplanar 퇴적 지층 + 수직 절리 노멀 릴리프
  let cliffVis = smoothstep(1.0, 3.0, 24.0 / pixM) * (1.0 - smoothstep(1800.0, 6500.0, distM));
  let cliffW = smoothstep(0.54, 1.12, tanSlope) * (1.0 - paveAny) * cliffVis;
  if (cliffW > 0.001) {
    let wXZ0 = abs(nMacro.xz);
    let wXZ = wXZ0 / max(wXZ0.x + wXZ0.y, 1e-4);
    let pXY = vec2<f32>(groundXZ.x, elevM);
    let pZY = vec2<f32>(groundXZ.y, elevM);
    let sXY = pXY * vec2<f32>(0.055, 0.24);
    let sZY = pZY * vec2<f32>(0.055, 0.24);
    let eH = 0.14;

    let stXY = valueNoise2(sXY + vec2<f32>(3.1, 7.4));
    let stXYx = valueNoise2(sXY + vec2<f32>(eH, 0.0) + vec2<f32>(3.1, 7.4));
    let stXYy = valueNoise2(sXY + vec2<f32>(0.0, eH) + vec2<f32>(3.1, 7.4));

    let stZY = valueNoise2(sZY + vec2<f32>(11.7, 2.9));
    let stZYz = valueNoise2(sZY + vec2<f32>(eH, 0.0) + vec2<f32>(11.7, 2.9));
    let stZYy = valueNoise2(sZY + vec2<f32>(0.0, eH) + vec2<f32>(11.7, 2.9));

    let fracVis = smoothstep(1.0, 3.0, 6.5 / pixM);
    var frXY = 0.5;
    var frZY = 0.5;
    var frXYx = 0.5;
    var frZYz = 0.5;
    if (fracVis > 0.001) {
      frXY = valueNoise2(pXY * vec2<f32>(0.26, 0.09) + vec2<f32>(19.3, 5.2));
      frZY = valueNoise2(pZY * vec2<f32>(0.26, 0.09) + vec2<f32>(8.6, 14.1));
      frXYx = valueNoise2(pXY * vec2<f32>(0.26, 0.09) + vec2<f32>(0.20, 0.0) + vec2<f32>(19.3, 5.2));
      frZYz = valueNoise2(pZY * vec2<f32>(0.26, 0.09) + vec2<f32>(0.20, 0.0) + vec2<f32>(8.6, 14.1));
    }

    out.cliffStrata = mix(0.5, (stXY * wXZ.y + stZY * wXZ.x) * 0.68 + (frXY * wXZ.y + frZY * wXZ.x) * 0.32, cliffW);
    let dHx = ((stXYx - stXY) / eH * 0.55 + (frXYx - frXY) * 1.6 * fracVis) * wXZ.y;
    let dHz = ((stZYz - stZY) / eH * 0.55 + (frZYz - frZY) * 1.6 * fracVis) * wXZ.x;
    let dHy = ((stXYy - stXY) * wXZ.y + (stZYy - stZY) * wXZ.x) / eH * 0.72;
    var triPerturb = vec3<f32>(dHx, dHy, dHz);
    triPerturb -= n * dot(triPerturb, n);
    n = normalize(n - triPerturb * (0.34 * cliffW));
  }

  out.normal = n;
  return out;
}

fn sampleNatureLevel(g: vec2<f32>, lv: f32, halfM: f32) -> vec4<f32> {
  let u = clamp((g + vec2<f32>(halfM)) / (2.0 * halfM), vec2<f32>(${NAT_EDGE}), vec2<f32>(1.0 - ${NAT_EDGE}));
  return textureSampleLevel(natureTex, linearSamp, vec2<f32>(u.x, (u.y + lv) / 3.0), 0.0);
}

struct LandcoverSample {
  // R=숲, G=초원/습지/공원, B=논밭, A=모래/황무지/바위
  weights: vec4<f32>,
  // 위성/MVT 자료 존재 정도 (0 = 미수신/범위 밖, 1 = 유효)
  known: f32,
  // 위성 자료 유무 (시가지·물·눈 판별 포함)
  natKnown: f32,
};

fn sampleSurfaceLandcover(groundXZ: vec2<f32>) -> LandcoverSample {
  var out: LandcoverSample;
  out.weights = vec4<f32>(0.0);
  out.known = 0.0;
  out.natKnown = 0.0;

  // 1) MVT 4채널 토지피복 (±3200m)
  var mvtLc = vec4<f32>(0.0);
  var mvtKnown = 0.0;
  if (terrainExtra.landcoverMeta.y > 0.5 && terrainExtra.landcoverMeta.x > 1.0) {
    let halfM = terrainExtra.landcoverMeta.x;
    let uv = (groundXZ + vec2<f32>(halfM)) / (2.0 * halfM);
    if (uv.x > 0.002 && uv.x < 0.998 && uv.y > 0.002 && uv.y < 0.998) {
      let edge = max(abs(uv.x - 0.5), abs(uv.y - 0.5)) * 2.0;
      let fade = 1.0 - smoothstep(0.82, 0.99, edge);
      mvtLc = textureSampleLevel(landcoverTex, linearSamp, uv, 0.0) * fade;
      mvtKnown = clamp(dot(mvtLc, vec4<f32>(1.0)), 0.0, 1.0);
    }
  }

  // 2) ESA WorldCover 3겹 위성 아틀라스 (±3.2 · ±14 · ±56 km, natureGlsl.ts 정합)
  var natLc = vec4<f32>(0.0);
  var natKnown = 0.0;
  let d = max(abs(groundXZ.x), abs(groundXZ.y));
  if (terrainExtra.landcoverMeta.z > 0.5 && d < ${NAT_L2}) {
    let b0 = smoothstep(${NAT_L0} * 0.80, ${NAT_L0} * 0.98, d);
    let b1 = smoothstep(${NAT_L1} * 0.80, ${NAT_L1} * 0.98, d);
    let natSize = max(terrainExtra.landcoverMeta.w, 512.0);
    let cell = 2.0 * mix(mix(${NAT_L0}, ${NAT_L1}, b0), ${NAT_L2}, b1) / natSize;
    // 격자 경계 흔들기로 타일 화소 계단 현상 제거
    let jitter = (vec2<f32>(
      valueNoise2(groundXZ / (cell * 1.7) + vec2<f32>(3.1, 7.2)),
      valueNoise2(groundXZ / (cell * 1.7) + vec2<f32>(47.9, 13.5))
    ) - 0.5) * (cell * 2.4);
    let c = groundXZ + jitter;
    var t = vec4<f32>(0.0);
    if (b0 < 1.0) {
      t = sampleNatureLevel(c, 0.0, ${NAT_L0});
    }
    if (b0 > 0.0) {
      var t1 = vec4<f32>(0.0);
      if (b1 < 1.0) {
        t1 = sampleNatureLevel(c, 1.0, ${NAT_L1});
      }
      t = mix(t, t1, b0);
    }
    if (b1 > 0.0) {
      t = mix(t, sampleNatureLevel(c, 2.0, ${NAT_L2}), b1);
    }
    natKnown = smoothstep(0.004, 0.02, dot(t, vec4<f32>(1.0))) * (1.0 - smoothstep(${NAT_L2} * 0.88, ${NAT_L2} * 0.99, d));
    natLc = t * natKnown;
  }

  // 위성 자료 우선, 도심 공원·녹지(MVT)가 위성 시가지(KNOWN)에 묻히지 않도록 보조 합성
  let natVegSum = clamp(dot(natLc, vec4<f32>(1.0)), 0.0, 1.0);
  let mvtParkPeek = mvtLc * (1.0 - smoothstep(0.06, 0.28, natVegSum));
  out.weights = mix(mvtLc, max(natLc, mvtParkPeek), natKnown);
  out.known = max(natKnown, mvtKnown);
  out.natKnown = natKnown;
  return out;
}

struct TerrainSurfaceOut {
  albedo: vec3<f32>,
  forestW: f32,
  rockW: f32,
  snowW: f32,
};

fn computeLandcoverAlbedo(
  groundXZ: vec2<f32>,
  elevM: f32,
  tanSlope: f32,
  footM: f32,
  seaMask: f32,
  cliffStrata: f32,
  lc: LandcoverSample,
  highQ: bool,
) -> TerrainSurfaceOut {
  var res: TerrainSurfaceOut;
  let pixM = max(footM, 0.25);

  // ── 1) 절차적 폴백 마스크 (타일 미로드·범위 밖용) ──
  let procShore = (1.0 - smoothstep(0.5, 6.0, elevM)) * smoothstep(0.05, 0.35, seaMask) * (1.0 - smoothstep(0.18, 0.42, tanSlope));
  let procMtnRelief = clamp(max(
    smoothstep(0.14, 0.30, tanSlope),
    max(smoothstep(150.0, 290.0, elevM) * smoothstep(0.04, 0.14, tanSlope),
        smoothstep(240.0, 400.0, elevM))
  ), 0.0, 1.0);
  let procForest = procMtnRelief * smoothstep(1.8, 7.0, elevM) * (1.0 - procShore);
  let procGrass = clamp(1.0 - procShore - procForest, 0.0, 1.0);

  // ── 2) 실측 토지피복 + 절차적 폴백 매끄러운 블렌딩 ──
  let w = lc.weights;
  let known = lc.known;

  // 모래(해변) vs 맨땅/황무지 분리 (natureGlsl.ts 정합: 낮은 해안 평지 = 모래, 내륙/경사 = 흙·자갈·암반)
  let shoreZone = 1.0 - smoothstep(6.0, 14.0, elevM);
  let lcSand = w.a * shoreZone * (1.0 - smoothstep(0.22, 0.48, tanSlope));
  let lcBarren = max(0.0, w.a - lcSand);

  let rawForest = mix(procForest, w.r, known);
  let rawGrass = mix(procGrass, w.g, known);
  let rawFarm = w.b * known;
  let rawSand = mix(procShore, lcSand, known);
  let rawBarren = lcBarren * known;

  // 암반 분류: 급경사(tanSlope > 0.62), 고산 수목한계선(1150..1750m), 맨땅 경사지(lcBarren * slope)
  let steepRock = smoothstep(0.62, 1.24, tanSlope);
  let alpineRock = smoothstep(1100.0, 1700.0, elevM);
  let barrenRock = rawBarren * smoothstep(0.22, 0.55, tanSlope);
  var rockW = clamp(max(max(steepRock, alpineRock * 0.85), barrenRock), 0.0, 1.0);
  // 실제 숲이 덮인 사면은 매우 가파른 절벽(tanSlope > 1.2)이 아니면 암반 침범 억제
  rockW *= 1.0 - 0.82 * clamp(rawForest, 0.0, 1.0) * (1.0 - smoothstep(1.15, 1.95, tanSlope));

  // 고산 설선(만년설/고봉 능선, >2100m, 급경사 암벽 제외)
  let snowNoise = valueNoise2(groundXZ * 0.004 + vec2<f32>(3.7, 9.2)) * 220.0;
  let snowW = smoothstep(2050.0, 2650.0, elevM + snowNoise) * (1.0 - smoothstep(0.55, 1.05, tanSlope) * 0.82);

  // 각 재질 가중치 정규화
  let vegBudget = (1.0 - rockW) * (1.0 - snowW);
  let sandW = clamp(rawSand, 0.0, 1.0) * (1.0 - rockW * 0.8) * (1.0 - snowW);
  let farmW = clamp(rawFarm, 0.0, 1.0) * vegBudget * (1.0 - sandW);
  let forestW = clamp(rawForest, 0.0, 1.0) * vegBudget * (1.0 - sandW) * (1.0 - farmW);
  let barrenW = clamp(rawBarren, 0.0, 1.0) * vegBudget * (1.0 - sandW) * (1.0 - farmW) * (1.0 - forestW);
  let grassW = max(0.0, (1.0 - snowW) - rockW - sandW - farmW - forestW - barrenW);

  // ── 3) 재질별 선형 알베도 & 절차적 미시 디테일 (WebGL 팔레트 기반 WebGPU 노출 보정) ──
  // A) 숲(Forest): 수관 군락 음영 + 활엽/침엽 톤 변주 + AA 스티플
  let macroVar = valueNoise2(groundXZ * 0.0055 + vec2<f32>(7.3, 19.1));
  let standN = valueNoise2(groundXZ * 0.016 + vec2<f32>(19.3, 7.1));
  var canopyStipple = 0.5;
  if (forestW > 0.01) {
    let visCanopy = smoothstep(1.0, 3.0, 9.0 / pixM);
    if (visCanopy > 0.001) {
      let c1 = valueNoise2(groundXZ * 0.14 + vec2<f32>(4.2, 11.8));
      let c2 = valueNoise2(groundXZ * 0.36 + vec2<f32>(17.6, 3.1));
      canopyStipple = mix(0.5, c1 * 0.62 + c2 * 0.38, visCanopy);
    }
  }
  var forestCol = mix(vec3<f32>(0.048, 0.082, 0.044), vec3<f32>(0.072, 0.112, 0.056), standN);
  forestCol *= (0.86 + 0.28 * canopyStipple) * (0.93 + 0.14 * macroVar);

  // B) 초원·공원·습지(Grass/Meadow/Wetland): 부드러운 풀밭 군락 + 미시 잔디 결
  let meadowN = valueNoise2(groundXZ * 0.015 + vec2<f32>(3.1, 11.4));
  var grassStipple = 0.5;
  if (grassW > 0.01) {
    let visGrass = smoothstep(1.0, 3.0, 2.5 / pixM);
    if (visGrass > 0.001) {
      let g1 = valueNoise2(groundXZ * 0.45 + vec2<f32>(8.7, 21.3));
      let g2 = valueNoise2(groundXZ * 1.40 + vec2<f32>(2.3, 14.9));
      grassStipple = mix(0.5, g1 * 0.60 + g2 * 0.40, visGrass);
    }
  }
  var grassCol = mix(vec3<f32>(0.082, 0.128, 0.058), vec3<f32>(0.118, 0.165, 0.072), meadowN);
  grassCol *= (0.88 + 0.24 * grassStipple);

  // C) 논밭(Cropland/Farm): 구획 회전 + 필지별 색차 + 논두렁 경계 + 이랑(Furrow)
  var farmCol = vec3<f32>(0.112, 0.140, 0.064);
  if (farmW > 0.01) {
    let cellId = floor(groundXZ * (1.0 / 420.0));
    let ang = hash21(cellId + vec2<f32>(2.9, 8.1)) * 1.570796;
    let ca = cos(ang);
    let sa = sin(ang);
    let farmP = vec2<f32>(ca * groundXZ.x - sa * groundXZ.y, sa * groundXZ.x + ca * groundXZ.y);
    let farmSz = vec2<f32>(78.0, 34.0);
    let plotUv = farmP / farmSz;
    let plotId = floor(plotUv);
    let plotF = fract(plotUv);
    let pR1 = hash21(plotId + vec2<f32>(5.7, 2.3));
    let pR2 = hash21(plotId + vec2<f32>(17.1, 31.9));

    let edgeDist = min(min(plotF.x, 1.0 - plotF.x) * farmSz.x, min(plotF.y, 1.0 - plotF.y) * farmSz.y);
    let borderVis = smoothstep(1.0, 3.0, 3.5 / pixM);
    let farmBorder = (1.0 - smoothstep(0.55, 1.75, edgeDist)) * borderVis;

    let furrowAxis = select(plotF.y * farmSz.y, plotF.x * farmSz.x, pR2 > 0.5);
    let furrowVis = smoothstep(1.0, 3.0, 2.2 / pixM);
    let furrow = mix(0.5, 0.5 + 0.5 * sin(furrowAxis * 2.45), furrowVis);

    var plotCol = mix(vec3<f32>(0.086, 0.140, 0.052), vec3<f32>(0.148, 0.144, 0.068), smoothstep(0.15, 0.72, pR1));
    plotCol = mix(plotCol, vec3<f32>(0.128, 0.104, 0.072), smoothstep(0.72, 0.96, pR1));
    plotCol *= mix(0.91, 1.09, furrow);
    farmCol = mix(plotCol, vec3<f32>(0.088, 0.082, 0.062), farmBorder * 0.70);
  }

  // D) 모래·해변(Sand/Beach): 젖은 조간대 띠 + 모래 입자/바람 물결
  var sandCol = vec3<f32>(0.34, 0.30, 0.23);
  if (sandW > 0.01) {
    let rippleVis = smoothstep(1.0, 3.0, 0.65 / pixM);
    let ripple = mix(0.5, 0.5 + 0.5 * sin(dot(groundXZ, vec2<f32>(0.76, 0.65)) * 11.0 + valueNoise2(groundXZ * 0.35) * 6.0), rippleVis);
    let grain = mix(1.0, 0.94 + 0.12 * valueNoise2(groundXZ * 2.4), smoothstep(1.0, 3.0, 0.45 / pixM));
    let dampBand = (1.0 - smoothstep(0.15, 1.5, elevM)) * smoothstep(0.1, 0.5, seaMask);
    sandCol = sandCol * mix(0.96, 1.04, ripple) * grain * mix(1.0, 0.64, dampBand);
  }

  // E) 황무지·맨땅(Barren/Soil/Gravel): 자갈 얼룩 + 흙/모래 혼합
  var barrenCol = vec3<f32>(0.18, 0.156, 0.124);
  if (barrenW > 0.01) {
    let stony = smoothstep(0.32, 0.68, valueNoise2(groundXZ * 0.012 + vec2<f32>(7.1, 3.3)));
    let gravelGrain = mix(1.0, 0.88 + 0.24 * valueNoise2(groundXZ * 0.65), smoothstep(1.0, 3.0, 1.5 / pixM));
    barrenCol = mix(vec3<f32>(0.186, 0.152, 0.114), vec3<f32>(0.168, 0.162, 0.152), stony) * gravelGrain;
  }

  // F) 암반·절벽(Rock/Cliff): Triplanar 퇴적 지층 음영 + 고산 톤
  let rockTone = mix(vec3<f32>(0.168, 0.164, 0.158), vec3<f32>(0.225, 0.220, 0.214), smoothstep(950.0, 1750.0, elevM));
  let strataShade = mix(1.0, 0.85 + 0.30 * cliffStrata, smoothstep(0.48, 1.08, tanSlope));
  let rockCol = rockTone * strataShade * (0.94 + 0.12 * macroVar);

  // G) 만년설(Snow)
  let snowCol = vec3<f32>(0.56, 0.60, 0.66) * (0.94 + 0.12 * valueNoise2(groundXZ * 0.03));

  var col = grassCol * grassW
          + forestCol * forestW
          + farmCol * farmW
          + sandCol * sandW
          + barrenCol * barrenW
          + rockCol * rockW
          + snowCol * snowW;

  if (highQ) {
    let microVis = smoothstep(1.0, 3.0, 8.0 / pixM);
    let n1 = valueNoise2(groundXZ * 0.024);
    let n2 = valueNoise2(groundXZ * 0.095);
    let micro = (n1 * 0.62 + n2 * 0.38 - 0.5) * 0.18 * microVis;
    col *= (1.0 + micro);
  }

  res.albedo = max(col, vec3<f32>(0.02));
  res.forestW = forestW;
  res.rockW = rockW;
  res.snowW = snowW;
  return res;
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
  let lc = sampleSurfaceLandcover(in.groundXZ);

  let footM = max(length(dpdx(in.groundXZ)), length(dpdy(in.groundXZ)));

  // 지형 매크로 법선·경사(tanθ)를 먼저 계산해 수면이 언덕·산비탈 위로 기어오르는 것을 차단
  let nMacro = terrainNormalMacro(in.groundXZ, distM);
  let ny = max(nMacro.y, 1e-3);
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
  let seaSmooth = sampleSeaMaskSmooth(in.groundXZ);
  let openSea = smoothstep(0.4, 0.6, seaSmooth) * (1.0 - smoothstep(0.1, 0.3, elevPx)) * dryGuard;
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
    // ── DEM 미세/절벽 법선 + 토지피복 기반 알베도 + 도시 지반 + 근거리 도로/인도 셰이딩 ──
    let detailN = perturbTerrainNormal(nMacro, in.groundXZ, elevPx, tanSlope, distM, footM, paveAny, highQ);
    let N = detailN.normal;
    let flatW = 1.0 - smoothstep(0.45, 1.25, tanSlope);

    let surf = computeLandcoverAlbedo(in.groundXZ, elevPx, tanSlope, footM, seaSmooth, detailN.cliffStrata, lc, highQ);
    var albedo = surf.albedo;

    // 1) 도시·거주지 토지이용 기반 회색 콘크리트/시가지 지반 (명시적 숲·공원 보호)
    let parkForestKeep = clamp(lc.weights.r * 0.90 + lc.weights.g * 0.65, 0.0, 1.0);
    let urbanMask = clamp(max(urban.r * 0.78, urban.b * 0.92), 0.0, 1.0) * flatW * (1.0 - parkForestKeep * 0.75);
    let urbanCol = vec3<f32>(0.155, 0.158, 0.162) * (0.90 + 0.20 * valueNoise2(in.groundXZ * 0.04));
    albedo = mix(albedo, urbanCol, urbanMask * 0.80);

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
    // 수관은 하늘빛 내부 포획, 설원은 높은 되반사 적용
    let skyTrap = mix(1.0, 0.78, surf.forestW * (1.0 - urbanMask) * (1.0 - paveAny));
    let skyVis = (0.55 + 0.45 * N.y) * mix(skyTrap, 1.12, surf.snowW);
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
