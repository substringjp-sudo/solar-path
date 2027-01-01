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
import { DECK_HEIGHT_MAX_M } from '../../utils/buildings/bridgeDecks';
import { PIT_VEC4S, PIT_WGSL } from '../../utils/buildings/roadPits';
import { NATURE_LEVELS, NATURE_SIZE } from '../../utils/terrain/landcoverTiles';
import { OPTICS_RATIOS } from '../../engine/volumetric/opticsRatios';
import { PIPELINE_THRESHOLDS } from '../../engine/volumetric/pipelineThresholds';
import { FOREST_PALETTE_WGSL } from '../../engine/scene/forestPaletteGlsl';
import { CITY_FRONTAL_LAMBDA, FAR_CITY_GROUND_M, FAR_CITY_WALL_ALB, FAR_CITY_WALL_M } from '../../engine/scene/farCityGlsl';
import { TERRAIN_SHADE_WARP_WGSL } from '../WebGpuTerrainShade.web';
import { WORLD_COMMON_WGSL } from './worldCommon.wgsl';

const NIGHT_W = PIPELINE_THRESHOLDS.sun.nightW;
const SUN_UP = PIPELINE_THRESHOLDS.sun.sunUpGate;
const BLD_SH_FADE = PIPELINE_THRESHOLDS.lod.buildingShadowFadeM;
const BLD_SH_SUN = PIPELINE_THRESHOLDS.lod.buildingShadowSunY;
const MIN_CLOUD_T = OPTICS_RATIOS.surface.minGlobalCloudTrans.toFixed(2);
const INV_MIN_CLOUD_T = (1 - OPTICS_RATIOS.surface.minGlobalCloudTrans).toFixed(2);
const NAT_EDGE = (0.5 / NATURE_SIZE).toFixed(6);
const [NAT_L0, NAT_L1, NAT_L2] = NATURE_LEVELS.map((l) => l.halfM.toFixed(1));

export const TERRAIN_EXTRA_WGSL = /* wgsl */ `struct TerrainExtraUniforms {
  // x: landcoverHalfM (3200.0), y: mvtLandcoverValid (0/1), z: natureAtlasValid (0/1), w: natureSize (512.0)
  landcoverMeta: vec4<f32>,
  // x: bldHeightHalfM (1200.0), y: bldShadowActive (0/1), z: bldHeightSize (512.0), w: cloudHalfValid (0/1)
  bldHeightMeta: vec4<f32>,
  // x: aridity, y: volcanic, z: tropical, w: boreal
  biomeMeta: vec4<f32>,
  // x: snowCover, y: snowLineM, z: snowBeltM, w: snowLatSign
  climateSnow: vec4<f32>,
  // x: rainWetness, y: seasonPhase, z: temperateFactor, w: stylizedGround (0/1)
  climateSeason: vec4<f32>,
  // x: 지하차도 구덩이가 닿는 거리(roadMask.ts PitList), y: 밤 불빛 지도 반폭(m, 0 = 없음)
  pitReach: vec4<f32>,
  pits: array<vec4<f32>, ${PIT_VEC4S}>,
};

`;
export const WGSL_VALUE_NOISE = /* wgsl */ `fn hash21(p: vec2<f32>) -> f32 {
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
`;

export const TERRAIN_SHARED_WGSL = /* wgsl */ `
${WORLD_COMMON_WGSL}

${TERRAIN_EXTRA_WGSL}
${WGSL_VALUE_NOISE}
@group(1) @binding(0) var<uniform> terrainExtra: TerrainExtraUniforms;
${PIT_WGSL}
@group(1) @binding(1) var landcoverTex: texture_2d<f32>;
@group(1) @binding(2) var natureTex: texture_2d<f32>;
@group(1) @binding(3) var bldHeightTex: texture_2d<f32>;
@group(1) @binding(4) var cloudHalfTex: texture_2d<f32>;
@group(1) @binding(5) var deckHeightTex: texture_2d<f32>;
@group(1) @binding(6) var terrainShadeTex: texture_2d<f32>;

${TERRAIN_SHADE_WARP_WGSL}

// 사전 베이크된 지형 그림자(r)·8방위 하늘 차폐(g)·건물 접지 AO(b)·유효 플래그(a)
fn sampleBakedTerrainShade(groundXZ: vec2<f32>) -> vec4<f32> {
  if (max(abs(groundXZ.x), abs(groundXZ.y)) >= 7990.0) {
    return vec4<f32>(1.0, 1.0, 1.0, 1.0);
  }
  let uv = clamp(terrainShadeUvOf(groundXZ), vec2<f32>(0.0005), vec2<f32>(0.9995));
  return textureSampleLevel(terrainShadeTex, linearSamp, uv, 0.0);
}

// 반사 방향 R 을 현재 카메라 화면 UV 로 투영해 반해상도 구름 버퍼를 샘플링 (premulLight.rgb, trans.a)
fn sampleReflectedCloud(R: vec3<f32>) -> vec4<f32> {
  if (terrainExtra.bldHeightMeta.w < 0.5 || R.y <= 0.005) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }
  let cd = dot(R, world.camFwd.xyz);
  if (cd <= 0.05) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }
  let cx = dot(R, world.camRight.xyz) / (cd * world.camUp.w * world.camRight.w);
  let cy = dot(R, world.camUp.xyz) / (cd * world.camUp.w);
  let uv = vec2<f32>(cx * 0.5 + 0.5, 0.5 - cy * 0.5);
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }
  let edgeX = smoothstep(0.0, 0.03, min(uv.x, 1.0 - uv.x));
  let edgeY = smoothstep(0.0, 0.03, min(uv.y, 1.0 - uv.y));
  let elevFade = smoothstep(0.005, 0.06, R.y);
  let fade = edgeX * edgeY * elevFade;
  if (fade <= 0.001) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }
  let c = textureSampleLevel(cloudHalfTex, linearSamp, uv, 0.0);
  return vec4<f32>(c.rgb * fade, mix(1.0, c.a, fade));
}

const BLD_SH_STEPS = array<f32, 8>(10.0, 20.0, 36.0, 58.0, 88.0, 128.0, 180.0, 250.0);
const DECK_SH_NEAR_STEPS = array<f32, 3>(1.5, 3.5, 6.5);

fn evalDeckGroundOcc(
  p: vec2<f32>,
  surfaceElevM: f32,
  t: f32,
  tanSun: f32,
  halfM: f32,
  deckSize: f32,
  deckMaxIdx: i32,
) -> f32 {
  let uv = (p + vec2<f32>(halfM)) / (2.0 * halfM);
  if (uv.x <= 0.0 || uv.x >= 1.0 || uv.y <= 0.0 || uv.y >= 1.0) {
    return 0.0;
  }
  let tc = clamp(vec2<i32>(uv * deckSize), vec2<i32>(0), vec2<i32>(deckMaxIdx));
  let dk = textureLoad(deckHeightTex, tc, 0) * ${DECK_HEIGHT_MAX_M.toFixed(1)};
  // 해발을 아는 상판이 이 땅과 같은 높이면 가리지 않음(TerrainFieldShaders 와 같은 규칙)
  let lvl = dk.a - surfaceElevM + 63.75;
  if (dk.a < 127.25 && lvl - 127.5 * floor(lvl / 127.5) - 63.75 - 0.6 < 1.0) {
    return 0.0;
  }
  if (dk.r <= 0.4 && dk.b <= 0.4) {
    return 0.0;
  }
  let rayLocalH = (surfaceElevM - sampleDemElevM(p)) + t * tanSun;
  let soft = 0.65 + t * 0.025;
  var occ: f32 = 0.0;
  if (dk.r > 0.4) {
    let inSlab = smoothstep(dk.g - soft, dk.g + 0.35, rayLocalH) * (1.0 - smoothstep(dk.r - 0.35, dk.r + soft, rayLocalH));
    occ = max(occ, inSlab);
  }
  if (dk.b > 0.4 && t >= 2.5) {
    occ = max(occ, 1.0 - smoothstep(dk.b - 0.35, dk.b + soft, rayLocalH));
  }
  return occ;
}

fn sampleBuildingSunShadow(
  groundXZ: vec2<f32>,
  surfaceElevM: f32,
  sunDir: vec3<f32>,
  distM: f32,
  bldMeta: vec4<f32>,
) -> f32 {
  let hasBld = bldMeta.y > 0.5;
  let deckDim = textureDimensions(deckHeightTex, 0).x;
  let hasDeck = deckDim > 1u;
  if ((!hasBld && !hasDeck) || bldMeta.x <= 1.0 || sunDir.y <= ${BLD_SH_SUN[0].toFixed(2)} || sunDir.y > ${BLD_SH_SUN[1].toFixed(2)} || distM > ${BLD_SH_FADE[1].toFixed(1)}) {
    return 1.0;
  }
  let horizLen = length(sunDir.xz);
  if (horizLen < 1e-4) {
    return 1.0;
  }
  let dirXZ = sunDir.xz / horizLen;
  let tanSun = sunDir.y / horizLen;
  let halfM = bldMeta.x;
  let texSize = bldMeta.z;
  let maxIdx = i32(texSize) - 1;
  let deckSize = f32(deckDim);
  let deckMaxIdx = i32(deckDim) - 1;
  var occ: f32 = 0.0;

  if (hasDeck) {
    for (var k: i32 = 0; k < 3; k = k + 1) {
      let tn = DECK_SH_NEAR_STEPS[k];
      occ = max(occ, evalDeckGroundOcc(groundXZ + dirXZ * tn, surfaceElevM, tn, tanSun, halfM, deckSize, deckMaxIdx));
      if (occ >= 0.999) {
        break;
      }
    }
  }

  for (var i: i32 = 0; i < 8; i = i + 1) {
    if (occ >= 0.999) {
      break;
    }
    let t = BLD_SH_STEPS[i];
    let p = groundXZ + dirXZ * t;
    let uv = (p + vec2<f32>(halfM)) / (2.0 * halfM);
    if (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) {
      if (hasBld) {
        let tc = clamp(vec2<i32>(uv * texSize), vec2<i32>(0), vec2<i32>(maxIdx));
        let bldH = textureLoad(bldHeightTex, tc, 0).r;
        if (bldH > 0.5) {
          let bldTopElev = sampleDemElevM(p) + bldH;
          let shadowH = surfaceElevM + 2.0 + t * tanSun;
          let soft = 1.2 + t * 0.04;
          occ = max(occ, smoothstep(shadowH - soft, shadowH + soft, bldTopElev));
        }
      }
      if (hasDeck && occ < 0.999) {
        occ = max(occ, evalDeckGroundOcc(p, surfaceElevM, t, tanSun, halfM, deckSize, deckMaxIdx));
      }
    }
  }

  let distFade = 1.0 - smoothstep(${BLD_SH_FADE[0].toFixed(1)}, ${BLD_SH_FADE[1].toFixed(1)}, distM);
  let sunHighFade = 1.0 - smoothstep(0.75, 0.85, sunDir.y);
  return 1.0 - occ * distFade * sunHighFade;
}

// 건물-지면 접지 앰비언트 오클루전 (bldHeightTex 2링 4방위 bilinear 샘플, 건물 내부 제외)
fn sampleBuildingContactAo(
  groundXZ: vec2<f32>,
  distM: f32,
  bldMeta: vec4<f32>,
) -> f32 {
  if (bldMeta.y < 0.5 || bldMeta.x <= 1.0 || distM > 450.0) {
    return 1.0;
  }
  let halfM = bldMeta.x;
  let invSpan = 1.0 / (2.0 * halfM);
  let uv0 = (groundXZ + vec2<f32>(halfM)) * invSpan;
  if (uv0.x <= 0.0 || uv0.x >= 1.0 || uv0.y <= 0.0 || uv0.y >= 1.0) {
    return 1.0;
  }
  let bldH0 = textureSampleLevel(bldHeightTex, linearSamp, uv0, 0.0).r;
  if (bldH0 > 0.5) {
    return 1.0;
  }

  let uvLo = vec2<f32>(0.0);
  let uvHi = vec2<f32>(1.0);
  let rNear = 5.5 * invSpan;
  let rFar = 11.0 * invSpan;

  let nE = smoothstep(1.5, 16.0, textureSampleLevel(bldHeightTex, linearSamp, clamp(uv0 + vec2<f32>( rNear, 0.0), uvLo, uvHi), 0.0).r);
  let nW = smoothstep(1.5, 16.0, textureSampleLevel(bldHeightTex, linearSamp, clamp(uv0 + vec2<f32>(-rNear, 0.0), uvLo, uvHi), 0.0).r);
  let nS = smoothstep(1.5, 16.0, textureSampleLevel(bldHeightTex, linearSamp, clamp(uv0 + vec2<f32>( 0.0, rNear), uvLo, uvHi), 0.0).r);
  let nN = smoothstep(1.5, 16.0, textureSampleLevel(bldHeightTex, linearSamp, clamp(uv0 + vec2<f32>( 0.0,-rNear), uvLo, uvHi), 0.0).r);
  let nearOcc = (nE + nW + nS + nN) * 0.25;

  let fE = smoothstep(1.5, 16.0, textureSampleLevel(bldHeightTex, linearSamp, clamp(uv0 + vec2<f32>( rFar, 0.0), uvLo, uvHi), 0.0).r);
  let fW = smoothstep(1.5, 16.0, textureSampleLevel(bldHeightTex, linearSamp, clamp(uv0 + vec2<f32>(-rFar, 0.0), uvLo, uvHi), 0.0).r);
  let fS = smoothstep(1.5, 16.0, textureSampleLevel(bldHeightTex, linearSamp, clamp(uv0 + vec2<f32>( 0.0, rFar), uvLo, uvHi), 0.0).r);
  let fN = smoothstep(1.5, 16.0, textureSampleLevel(bldHeightTex, linearSamp, clamp(uv0 + vec2<f32>( 0.0,-rFar), uvLo, uvHi), 0.0).r);
  let farOcc = (fE + fW + fS + fN) * 0.25;

  let distFade = 1.0 - smoothstep(350.0, 450.0, distM);
  let aoDrop = (nearOcc * 0.34 + farOcc * 0.14) * distFade;
  return clamp(1.0 - aoDrop, 0.46, 1.0);
}

`;

export const TERRAIN_SEA_WGSL = /* wgsl */ `
${TERRAIN_SHARED_WGSL}

struct TerrainVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) groundXZ: vec2<f32>,
  @location(1) worldPos: vec3<f32>,
  @location(2) elevM: f32,
  @location(3) cityDens: f32,
};

// 밤 불빛 지도(R = 밝기 / 1.25, 한 칸 약 500 m). 픽셀 단계는 텍스처 자리(16)가 다 차서 정점에서 읽어 넘깁니다.
@group(1) @binding(7) var cityPatchTex: texture_2d<f32>;

@vertex
fn vsMain(@location(0) groundXZ: vec2<f32>) -> TerrainVsOut {
  let g = groundXZ + world.eye.xz;
  let elevM = sampleDemElevM(g);
  let seaMask = sampleSeaMask(g);
  // 광역 마스크가 못 푸는 좁은 내항은 지도의 물(paveTex.b)이고 땅 다듬기가 바다로 적은 칸이면 바다로 봅니다.
  let isSea = select(0.0, 1.0, (elevM <= 0.15) && (seaMask > 0.5 || mapSeaAt(g)));
  let surfaceElev = select(elevM, 0.0, isSea > 0.5);
  let worldY = surfaceElev - earthCurvatureDrop(g);
  let worldPos = vec3<f32>(g.x, worldY, g.y);

  var out: TerrainVsOut;
  out.pos = projectWorld(worldPos);
  out.groundXZ = g;
  out.worldPos = worldPos;
  out.elevM = elevM;
  let cityHalfM = terrainExtra.pitReach.y;
  let cityUv = vec2<f32>(g.x, -g.y) / max(1.0, 2.0 * cityHalfM) + 0.5;
  let cityRim = max(abs(cityUv.x * 2.0 - 1.0), abs(cityUv.y * 2.0 - 1.0));
  let cityLight = textureSampleLevel(cityPatchTex, linearSamp, clamp(cityUv, vec2<f32>(0.005), vec2<f32>(0.995)), 0.0).r * 1.25;
  out.cityDens = select(0.0, smoothstep(0.04, 0.55, cityLight) * (1.0 - smoothstep(0.85, 0.99, cityRim)), cityHalfM > 1.0);
  return out;
}

${FOREST_PALETTE_WGSL}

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
  grassW: f32,
  farmW: f32,
  sandW: f32,
  grassCol: vec3<f32>,
  forestCol: vec3<f32>,
  farmCol: vec3<f32>,
  sandCol: vec3<f32>,
  rockCol: vec3<f32>,
};

fn seasonBell(phase: f32, center: f32, width: f32) -> f32 {
  let d = abs(fract(phase - center + 0.5) - 0.5);
  return 1.0 - smoothstep(width * 0.35, width, d);
}

fn tfDitherNoise(p: vec2<f32>) -> f32 {
  return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
}

fn tfDitherCut(mask: f32, dither: f32, lo: f32, hi: f32) -> f32 {
  let t = clamp((mask - lo) / max(hi - lo, 1e-4), 0.0, 1.0);
  return step(dither, t);
}

fn tfCelDither(v: f32, bands: f32, dither: f32, softWidth: f32) -> f32 {
  let scaled = clamp(v, 0.0, 1.0) * bands;
  let lo = floor(scaled);
  let f = fract(scaled);
  let stepUp = step(dither, smoothstep(0.5 - softWidth, 0.5 + softWidth, f));
  return clamp((lo + stepUp) / bands, 0.0, 1.0);
}

// MVT/OSM 세분 구역 코드(1..12) 복원 — urbanTex.a(×20 패킹)을 텍셀 중심(±0.45 디더)에서 읽기
fn sampleUrbanZoneCode(groundXZ: vec2<f32>, fragPosXY: vec2<f32>, styOn: f32) -> f32 {
  if (world.urbanMeta.y < 0.5 || world.urbanMeta.x <= 1.0) {
    return 0.0;
  }
  let uv = (groundXZ + vec2<f32>(world.urbanMeta.x)) / (2.0 * world.urbanMeta.x);
  if (uv.x <= 0.002 || uv.x >= 0.998 || uv.y <= 0.002 || uv.y >= 0.998) {
    return 0.0;
  }
  let edge = max(abs(uv.x - 0.5), abs(uv.y - 0.5)) * 2.0;
  let edgeFade = 1.0 - smoothstep(0.82, 0.99, edge);
  if (edgeFade <= 0.25) {
    return 0.0;
  }
  let dims = vec2<f32>(textureDimensions(urbanTex, 0));
  let jit = select(
    vec2<f32>(0.0),
    (vec2<f32>(tfDitherNoise(fragPosXY), tfDitherNoise(fragPosXY + vec2<f32>(5.588238, 2.314159))) - 0.5) * 0.90,
    styOn > 0.5,
  );
  let zUv = clamp((floor(uv * dims + jit) + vec2<f32>(0.5)) / max(dims, vec2<f32>(1.0)), vec2<f32>(0.002), vec2<f32>(0.998));
  let zRaw = textureSampleLevel(urbanTex, linearSamp, zUv, 0.0).a;
  return floor(zRaw * 255.0 / 20.0 + 0.5);
}

fn computeLandcoverAlbedo(
  groundXZ: vec2<f32>,
  elevM: f32,
  nMacro: vec3<f32>,
  tanSlope: f32,
  footM: f32,
  seaMask: f32,
  cliffStrata: f32,
  lc: LandcoverSample,
  highQ: bool,
) -> TerrainSurfaceOut {
  var res: TerrainSurfaceOut;
  let pixM = max(footM, 0.25);

  let biomeArid = clamp(terrainExtra.biomeMeta.x, 0.0, 1.0);
  let biomeVolc = clamp(terrainExtra.biomeMeta.y, 0.0, 1.0);
  let biomeTrop = clamp(terrainExtra.biomeMeta.z, 0.0, 1.0);
  let biomeBor  = clamp(terrainExtra.biomeMeta.w, 0.0, 1.0);
  let snowCover = clamp(terrainExtra.climateSnow.x, 0.0, 1.0);
  let snowLineM = terrainExtra.climateSnow.y;
  let snowBeltM = max(terrainExtra.climateSnow.z, 30.0);
  let snowLatSign = terrainExtra.climateSnow.w;
  let seasonPhase = terrainExtra.climateSeason.y;
  let tempW = clamp(terrainExtra.climateSeason.z * (1.0 - biomeArid * 0.45), 0.0, 1.0);
  let springW = seasonBell(seasonPhase, 0.26, 0.16) * tempW;
  let autumnW = seasonBell(seasonPhase, 0.78, 0.17) * tempW;
  let winterW = seasonBell(seasonPhase, 0.02, 0.17) * tempW;
  let treelineM = min(1750.0, max(950.0, snowLineM - 350.0));

  // ── 1) 절차적 폴백 마스크 (타일 미로드·범위 밖용) ──
  let procShore = (1.0 - smoothstep(0.5, 6.0, elevM)) * smoothstep(0.05, 0.35, seaMask) * (1.0 - smoothstep(0.18, 0.42, tanSlope));
  let distGround = length(groundXZ);
  let farDemW = smoothstep(2000.0, 3600.0, distGround);
  let procMtnRelief = clamp(max(
    smoothstep(mix(0.14, 0.06, farDemW), mix(0.30, 0.15, farDemW), tanSlope),
    max(smoothstep(mix(150.0, 68.0, farDemW), mix(290.0, 165.0, farDemW), elevM)
          * smoothstep(mix(0.04, 0.025, farDemW), mix(0.14, 0.085, farDemW), tanSlope),
        smoothstep(mix(240.0, 135.0, farDemW), mix(400.0, 245.0, farDemW), elevM))
  ), 0.0, 1.0);
  let desertDune = biomeArid * (1.0 - smoothstep(0.18, 0.48, tanSlope)) * (0.68 + 0.32 * valueNoise2(groundXZ * (1.0 / 340.0) + vec2<f32>(5.1, 12.8)));
  let procForest = procMtnRelief * smoothstep(1.8, 7.0, elevM) * (1.0 - procShore) * (1.0 - biomeArid * 0.88);
  let procGrass = clamp(1.0 - max(procShore, desertDune) - procForest, 0.0, 1.0) * (1.0 - biomeArid * 0.72);

  // ── 2) 실측 토지피복 + 절차적 폴백 매끄러운 블렌딩 ──
  let w = lc.weights;
  let known = lc.known;

  // 모래(해변) + 사막 사구 vs 맨땅/황무지 분리
  let shoreZone = 1.0 - smoothstep(6.0, 14.0, elevM);
  let lcSand = w.a * shoreZone * (1.0 - smoothstep(0.22, 0.48, tanSlope));
  let lcBarren = max(0.0, w.a - lcSand);

  let rawForest = mix(procForest, w.r, known) * (1.0 - biomeArid * 0.88);
  let rawGrass = mix(procGrass, w.g, known) * (1.0 - desertDune * 0.75);
  let rawFarm = w.b * known;
  let rawSand = clamp(max(mix(procShore, lcSand, known), desertDune), 0.0, 1.0);
  let rawBarren = max(lcBarren * known, biomeArid * smoothstep(0.20, 0.55, tanSlope) * 0.75);

  // 자연 재질 경계 샤프닝
  let splatWarp = vec2<f32>(
    valueNoise2(groundXZ * 0.045 + vec2<f32>(3.1, 11.7)),
    valueNoise2(groundXZ * 0.045 + vec2<f32>(19.4, 5.3))
  ) - 0.5;
  let spPos = groundXZ + splatWarp * 5.5;
  let spFine = valueNoise2(spPos * 0.16 + vec2<f32>(7.2, 2.9));
  let spMid = valueNoise2(spPos * 0.055 + vec2<f32>(13.5, 17.1));
  let hSplat = 0.58 * spFine + 0.42 * spMid;
  let hBias = (hSplat - 0.5) * 0.32;

  // 암반 분류: 급경사, 고산 수목한계선, 화산 원뿔, 맨땅 경사지
  let steepRock = smoothstep(0.62, 1.24, tanSlope);
  let alpineRock = smoothstep(treelineM - 200.0, treelineM + 400.0, elevM);
  let volcConeRock = biomeVolc * smoothstep(treelineM - 100.0, treelineM + 450.0, elevM) * smoothstep(0.42, 0.85, tanSlope) * 0.75;
  let barrenRock = rawBarren * smoothstep(0.22, 0.55, tanSlope);
  var rockW = clamp(max(max(steepRock, alpineRock * 0.85), max(barrenRock, volcConeRock)), 0.0, 1.0);
  rockW *= 1.0 - 0.82 * clamp(rawForest, 0.0, 1.0) * (1.0 - smoothstep(1.15, 1.95, tanSlope));
  rockW = smoothstep(0.36, 0.64, rockW + hBias) * smoothstep(0.02, 0.12, rockW);

  // 계절·고도별 설선 및 겨울철 적설 (WebGL2 TerrainFieldFrag2 정합)
  var snowW: f32 = 0.0;
  var snowDrift: f32 = 1.0;
  if (snowCover > 0.001 || elevM > snowLineM - snowBeltM * 2.8) {
    let macroWave = (valueNoise2(groundXZ * (1.0 / 1850.0) + vec2<f32>(1.7, 4.3)) - 0.5) * snowBeltM * 1.45
                  + (valueNoise2(groundXZ * (1.0 / 420.0) + vec2<f32>(8.1, 2.9)) - 0.5) * snowBeltM * 0.95;
    let mesoNoise = (valueNoise2(groundXZ * (1.0 / 95.0) + vec2<f32>(3.7, 9.2)) - 0.5) * snowBeltM * 0.58
                  + (valueNoise2(groundXZ * (1.0 / 22.0) + vec2<f32>(19.1, 4.3)) - 0.5) * snowBeltM * 0.26;
    let leeBias = -nMacro.z * snowLatSign * (snowBeltM * 0.62);
    let effElevM = elevM + leeBias + macroWave + mesoNoise;
    let elevSnow = smoothstep(snowLineM - snowBeltM * 1.25, snowLineM + snowBeltM * 1.15, effElevM);
    let rawSnow = max(snowCover, elevSnow);
    let patchN = 0.50 * valueNoise2(groundXZ * (1.0 / 160.0) + vec2<f32>(12.3, 4.7))
               + 0.32 * valueNoise2(groundXZ * (1.0 / 38.0) + vec2<f32>(5.1, 13.7))
               + 0.18 * valueNoise2(groundXZ * (1.0 / 11.0) + vec2<f32>(21.4, 8.9));
    let patchLo = 0.92 - rawSnow * 1.12;
    let patchHi = patchLo + 0.24 + rawSnow * 0.18;
    let baseSnow = rawSnow * mix(smoothstep(patchLo, patchHi, patchN), 1.0, smoothstep(0.48, 0.90, rawSnow));
    let slopeHold = 1.0 - smoothstep(0.44, 0.84, tanSlope) * 0.80;
    let shoreMelt = smoothstep(0.4, 2.4, elevM);
    snowDrift = clamp(0.88 + 0.24 * valueNoise2(groundXZ * (1.0 / 24.0) + vec2<f32>(11.4, 3.2)), 0.72, 1.15);
    snowW = clamp(baseSnow * slopeHold * shoreMelt, 0.0, 0.96);
  }

  // 각 재질 가중치 정규화
  let vegBudget = (1.0 - rockW) * (1.0 - snowW);
  let sharpSand = smoothstep(0.34, 0.64, rawSand + hBias) * smoothstep(0.02, 0.10, rawSand);
  let sharpForest = smoothstep(0.35, 0.65, rawForest + hBias) * smoothstep(0.02, 0.12, rawForest);
  let sharpBarren = smoothstep(0.34, 0.64, rawBarren - hBias) * smoothstep(0.02, 0.10, rawBarren);
  let sandW = clamp(sharpSand, 0.0, 1.0) * (1.0 - rockW * 0.8) * (1.0 - snowW);
  let farmW = clamp(rawFarm, 0.0, 1.0) * vegBudget * (1.0 - sandW);
  let forestW = clamp(sharpForest, 0.0, 1.0) * vegBudget * (1.0 - sandW) * (1.0 - farmW);
  let barrenW = clamp(sharpBarren, 0.0, 1.0) * vegBudget * (1.0 - sandW) * (1.0 - farmW) * (1.0 - forestW);
  let grassW = max(0.0, (1.0 - snowW) - rockW - sandW - farmW - forestW - barrenW);

  // ── 3) 재질별 WebGL2 정합 선형 알베도 (기존 ~1.8× 과밝음 해소 + 4계절 + 사막/화산/열대/아한대) ──
  let macroVar = valueNoise2(groundXZ * 0.0055 + vec2<f32>(7.3, 19.1));
  let standN = valueNoise2(groundXZ * 0.016 + vec2<f32>(19.3, 7.1));
  var canopyStipple = 0.5;
  var farClumpAo = 1.0;
  if (forestW > 0.01) {
    let visCanopy = smoothstep(1.0, 3.0, 9.0 / pixM);
    if (visCanopy > 0.001) {
      let c1 = valueNoise2(groundXZ * 0.14 + vec2<f32>(4.2, 11.8));
      let c2 = valueNoise2(groundXZ * 0.36 + vec2<f32>(17.6, 3.1));
      canopyStipple = mix(0.5, c1 * 0.62 + c2 * 0.38, visCanopy);
    }
    let visFar0 = smoothstep(0.85, 2.5, 18.0 / pixM);
    let visFar1 = smoothstep(0.85, 2.6, 46.0 / pixM);
    let visFar2 = smoothstep(0.85, 2.6, 120.0 / pixM);
    let farW = smoothstep(650.0, 2000.0, distGround) * (1.0 - smoothstep(20000.0, 35000.0, distGround));
    let farGain = farW * max(visFar0, max(visFar1, visFar2 * 0.90));
    if (farGain > 0.001) {
      let f0 = valueNoise2(groundXZ * (1.0 / 18.0) + vec2<f32>(4.1, 13.7));
      let f1 = valueNoise2(groundXZ * (1.0 / 46.0) + vec2<f32>(2.3, 8.9));
      let f2 = valueNoise2(groundXZ * (1.0 / 120.0) + vec2<f32>(11.3, 7.7));
      let clump = (f0 * 0.42 * visFar0 + f1 * 0.36 * visFar1 + f2 * 0.22 * visFar2) / max(0.42 * visFar0 + 0.36 * visFar1 + 0.22 * visFar2, 1e-4);
      farClumpAo = mix(1.0, mix(0.68, 1.18, smoothstep(0.16, 0.84, clump)), farGain);
      canopyStipple = mix(canopyStipple, clump, farGain * 0.65);
    }
  }
  var forestSeason = vec3<f32>(0.0);
  if (forestW > 0.01) {
    forestSeason = forestStandColor(groundXZ, elevM, seasonPhase, terrainExtra.climateSeason.z, terrainExtra.biomeMeta) * (0.88 + 0.24 * standN);
  }
  let forestCol = forestSeason * (0.86 + 0.28 * canopyStipple) * (0.93 + 0.14 * macroVar) * farClumpAo;

  // B) 초원·공원·습지(Grass) + 사막/계절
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
  var grassBase = vec3<f32>(0.044, 0.072, 0.029);
  grassBase = mix(grassBase, vec3<f32>(0.034, 0.066, 0.024), biomeTrop * 0.75);
  grassBase = mix(grassBase, vec3<f32>(0.056, 0.058, 0.030), biomeBor * 0.65);
  grassBase = mix(grassBase, vec3<f32>(0.098, 0.084, 0.048), biomeArid * 0.75);
  grassBase = mix(grassBase, vec3<f32>(0.052, 0.084, 0.032), springW * 0.65);
  grassBase = mix(grassBase, vec3<f32>(0.070, 0.068, 0.032), autumnW * 0.70);
  grassBase = mix(grassBase, vec3<f32>(0.066, 0.056, 0.034), winterW * 0.88);
  let grassCol = grassBase * (0.90 + 0.20 * meadowN) * (0.90 + 0.20 * grassStipple);

  // C) 논밭(Cropland/Farm) + 4계절
  var farmCol = vec3<f32>(0.058, 0.072, 0.032);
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

    let farmSummer = mix(vec3<f32>(0.042, 0.074, 0.026), vec3<f32>(0.068, 0.078, 0.034), pR1);
    let farmSpring = mix(vec3<f32>(0.064, 0.056, 0.038), vec3<f32>(0.026, 0.036, 0.038), smoothstep(0.62, 0.42, pR1));
    let farmAutumn = mix(vec3<f32>(0.118, 0.094, 0.036), vec3<f32>(0.084, 0.064, 0.036), smoothstep(0.58, 0.78, pR1));
    let farmWinter = mix(vec3<f32>(0.068, 0.056, 0.040), vec3<f32>(0.052, 0.046, 0.036), pR1);
    var plotCol = mix(farmSummer, farmSpring, springW);
    plotCol = mix(plotCol, farmAutumn, autumnW);
    plotCol = mix(plotCol, farmWinter, winterW);
    plotCol *= mix(0.92, 1.08, furrow);
    farmCol = mix(plotCol, vec3<f32>(0.046, 0.044, 0.032), farmBorder * 0.70);
  }

  // D) 모래·해변·사막 사구(Sand/Desert)
  var sandBase = vec3<f32>(0.165, 0.145, 0.110);
  sandBase = mix(sandBase, vec3<f32>(0.205, 0.148, 0.092), biomeArid * 0.85);
  sandBase = mix(sandBase, vec3<f32>(0.042, 0.040, 0.042), biomeVolc * 0.78 * (1.0 - biomeArid * 0.6));
  var sandCol = sandBase;
  if (sandW > 0.01) {
    let rippleVis = smoothstep(1.0, 3.0, 0.65 / pixM);
    let ripple = mix(0.5, 0.5 + 0.5 * sin(dot(groundXZ, vec2<f32>(0.76, 0.65)) * 11.0 + valueNoise2(groundXZ * 0.35) * 6.0), rippleVis);
    let grain = mix(1.0, 0.94 + 0.12 * valueNoise2(groundXZ * 2.4), smoothstep(1.0, 3.0, 0.45 / pixM));
    let dampBand = (1.0 - smoothstep(0.15, 1.5, elevM)) * smoothstep(0.1, 0.5, seaMask) * (1.0 - desertDune * 0.8);
    sandCol = sandBase * mix(0.95, 1.05, ripple) * grain * mix(1.0, 0.72, dampBand);
  }

  // E) 황무지·맨땅(Barren/Soil)
  var barrenBase = mix(vec3<f32>(0.096, 0.082, 0.064), vec3<f32>(0.148, 0.110, 0.072), biomeArid * 0.80);
  var barrenCol = barrenBase;
  if (barrenW > 0.01) {
    let stony = smoothstep(0.32, 0.68, valueNoise2(groundXZ * 0.012 + vec2<f32>(7.1, 3.3)));
    let gravelGrain = mix(1.0, 0.88 + 0.24 * valueNoise2(groundXZ * 0.65), smoothstep(1.0, 3.0, 1.5 / pixM));
    barrenCol = mix(barrenBase, barrenBase * vec3<f32>(0.92, 0.96, 1.04), stony) * gravelGrain;
  }

  // F) 암반·절벽(Rock/Cliff) + 사막 사암/화산 현무암
  var rockBase = vec3<f32>(0.072, 0.076, 0.082);
  rockBase = mix(rockBase, vec3<f32>(0.118, 0.082, 0.056), biomeArid * 0.85);
  let volcBasalt = mix(vec3<f32>(0.028, 0.028, 0.032), vec3<f32>(0.052, 0.036, 0.030), smoothstep(0.55, 0.85, cliffStrata));
  rockBase = mix(rockBase, volcBasalt, biomeVolc * 0.88);
  let rockTone = mix(rockBase, rockBase * 1.25, smoothstep(950.0, 1750.0, elevM));
  let strataShade = mix(1.0, 0.85 + 0.30 * cliffStrata, smoothstep(0.48, 1.08, tanSlope));
  let rockCol = rockTone * strataShade * (0.94 + 0.12 * macroVar);

  // G) 적설(Snow) — WebGL2 snowLit(0.46, 0.50, 0.57) 정합
  let snowCol = vec3<f32>(0.46, 0.50, 0.57) * snowDrift;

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
    let micro = (n1 * 0.62 + n2 * 0.38 - 0.5) * 0.16 * microVis;
    col *= (1.0 + micro);
  }

  res.albedo = max(col, vec3<f32>(0.012));
  res.forestW = forestW;
  res.rockW = rockW;
  res.snowW = snowW;
  res.grassW = grassW;
  res.farmW = farmW;
  res.sandW = sandW;
  res.grassCol = grassBase;
  res.forestCol = forestSeason;
  res.farmCol = farmCol;
  res.sandCol = sandBase;
  res.rockCol = rockBase;
  return res;
}

// 지도의 물이고 가까운 고도의 알파(땅 다듬기가 적은 바다 표시)도 바다인가
fn mapSeaAt(groundXZ: vec2<f32>) -> bool {
  if (world.nearDem.w < 0.5 || samplePaveMask(groundXZ).b < 0.5) {
    return false;
  }
  let dims = vec2<i32>(textureDimensions(nearDemTex, 0));
  let uv = (world.nearDem.xy + groundXZ / max(world.nearDem.z, 1.0)) / world.nearDem.w;
  let c = clamp(vec2<i32>(floor(uv * vec2<f32>(dims))), vec2<i32>(0), dims - vec2<i32>(1));
  return textureLoad(nearDemTex, c, 0).a > 0.8;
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

/** 파도가 들어올 만큼 트인 물가인가 — WebGL seaSurfExposure 와 같은 식(둘레 200m 여덟 방향의 물 몫). */
fn seaSurfExposure(groundXZ: vec2<f32>) -> f32 {
  if (world.urbanMeta.w < 0.5 || world.urbanMeta.z <= 1.0) { return 1.0; }
  var open = 0.0;
  for (var i = 0; i < 8; i = i + 1) {
    let a = 0.3927 + 0.7854 * f32(i);
    let uv = (groundXZ + 200.0 * vec2<f32>(cos(a), sin(a)) + vec2<f32>(world.urbanMeta.z)) / (2.0 * world.urbanMeta.z);
    let inside = uv.x > 0.004 && uv.x < 0.996 && uv.y > 0.004 && uv.y < 0.996;
    open += select(1.0, smoothstep(0.35, 0.65, textureSampleLevel(paveTex, linearSamp, uv, 0.0).b), inside);
  }
  return smoothstep(0.25, 0.45, open / 8.0);
}

// 고해상도 물 마스크(pave.b) 다중 탭 스무딩 — 래스터 계단 현상 완화 및 연안 얕은 물/조간대 근접도 추출
fn samplePaveWaterSmooth(groundXZ: vec2<f32>, centerB: f32) -> vec2<f32> {
  if (world.urbanMeta.w < 0.5 || world.urbanMeta.z <= 1.0) {
    return vec2<f32>(0.0);
  }
  let uv = (groundXZ + vec2<f32>(world.urbanMeta.z)) / (2.0 * world.urbanMeta.z);
  if (uv.x <= 0.004 || uv.x >= 0.996 || uv.y <= 0.004 || uv.y >= 0.996) {
    return vec2<f32>(centerB);
  }
  // 테두리에서 이웃 물 값을 0으로 깎지 않는다(깎으면 사각형 경계가 가짜 해안선으로 오인되어 포말·직선 이음새가 생김)
  let dims = vec2<f32>(textureDimensions(paveTex, 0));
  let texelUv = vec2<f32>(1.0) / max(dims, vec2<f32>(1.0));
  let uvLo = vec2<f32>(0.002);
  let uvHi = vec2<f32>(0.998);

  let d1 = texelUv * 0.85;
  let w0 = textureSampleLevel(paveTex, linearSamp, clamp(uv + vec2<f32>( d1.x,  d1.y), uvLo, uvHi), 0.0).b;
  let w1 = textureSampleLevel(paveTex, linearSamp, clamp(uv + vec2<f32>(-d1.x,  d1.y), uvLo, uvHi), 0.0).b;
  let w2 = textureSampleLevel(paveTex, linearSamp, clamp(uv + vec2<f32>( d1.x, -d1.y), uvLo, uvHi), 0.0).b;
  let w3 = textureSampleLevel(paveTex, linearSamp, clamp(uv + vec2<f32>(-d1.x, -d1.y), uvLo, uvHi), 0.0).b;
  let waterTight = centerB * 0.36 + (w0 + w1 + w2 + w3) * 0.16;

  let d2 = texelUv * 2.5;
  let b0 = textureSampleLevel(paveTex, linearSamp, clamp(uv + vec2<f32>( d2.x,  0.0), uvLo, uvHi), 0.0).b;
  let b1 = textureSampleLevel(paveTex, linearSamp, clamp(uv + vec2<f32>(-d2.x,  0.0), uvLo, uvHi), 0.0).b;
  let b2 = textureSampleLevel(paveTex, linearSamp, clamp(uv + vec2<f32>( 0.0,  d2.y), uvLo, uvHi), 0.0).b;
  let b3 = textureSampleLevel(paveTex, linearSamp, clamp(uv + vec2<f32>( 0.0, -d2.y), uvLo, uvHi), 0.0).b;
  let waterBroad = waterTight * 0.36 + (b0 + b1 + b2 + b3) * 0.16;

  return vec2<f32>(waterTight, waterBroad);
}

// 파도 한 갈래의 기울기. 깊은 물 분산(ω = √(g·k)), 화소보다 잘아지면 사라지게 해 무아레를 막음
fn waveSlope(p: vec2<f32>, dir: vec2<f32>, lambdaM: f32, amp: f32, warp: f32, footM: f32, t: f32) -> vec2<f32> {
  let k = 6.2831853 / lambdaM;
  let keep = 1.0 - smoothstep(0.15, 0.5, footM / lambdaM);
  return dir * (amp * keep * cos(dot(p, dir) * k + warp - sqrt(9.81 * k) * t));
}

const WATER_REFL_STEPS = array<f32, 10>(10.0, 22.0, 40.0, 68.0, 106.0, 158.0, 225.0, 315.0, 430.0, 580.0);

// 수면 반사 광선 R을 bldHeightTex(±1200 m)로 추적해 건물 실루엣·야간 창문 불빛을 수면에 반사
fn sampleWaterBuildingRefl(
  groundXZ: vec2<f32>,
  waterElevM: f32,
  R: vec3<f32>,
  light: LightingPair,
  sunDir: vec3<f32>,
) -> vec4<f32> {
  if (terrainExtra.bldHeightMeta.y < 0.5 || terrainExtra.bldHeightMeta.x <= 1.0 || R.y < 0.002 || R.y > 0.72) {
    return vec4<f32>(0.0);
  }
  let rHoriz = length(R.xz);
  if (rHoriz < 1e-4) {
    return vec4<f32>(0.0);
  }
  let rDirXZ = R.xz / rHoriz;
  let tanR = R.y / rHoriz;
  let halfM = terrainExtra.bldHeightMeta.x;
  let texSize = terrainExtra.bldHeightMeta.z;
  let maxIdx = i32(texSize) - 1;

  for (var i: i32 = 0; i < 10; i = i + 1) {
    let t = WATER_REFL_STEPS[i];
    let p = groundXZ + rDirXZ * t;
    let uv = (p + vec2<f32>(halfM)) / (2.0 * halfM);
    if (uv.x <= 0.002 || uv.x >= 0.998 || uv.y <= 0.002 || uv.y >= 0.998) {
      break;
    }
    let tc = clamp(vec2<i32>(uv * texSize), vec2<i32>(0), vec2<i32>(maxIdx));
    let bldH = textureLoad(bldHeightTex, tc, 0).r;
    if (bldH <= 2.0) {
      continue;
    }
    let bldBase = sampleBldBaseElevM(p);
    let rayY = waterElevM + t * tanR;
    if (rayY >= bldBase - 1.5 && rayY <= bldBase + bldH) {
      let localH = clamp(rayY - bldBase, 0.0, bldH);
      let bSeed = floor(p * 0.08);
      let tone = hash21(bSeed);
      let wallAlb = mix(vec3<f32>(0.18, 0.175, 0.17), vec3<f32>(0.13, 0.14, 0.155), tone);
      let sunUp = smoothstep(-0.02, 0.06, sunDir.y);
      let faceLit = max(dot(vec3<f32>(-rDirXZ.x, 0.0, -rDirXZ.y), sunDir), 0.0);
      var bldRad = wallAlb * (light.sunIrr * light.cloudT * faceLit * sunUp + light.skyIrr * 0.62) * (1.0 / PI);

      let glow = world.building.y;
      let winRate = world.building.x;
      if (glow > 0.005 && winRate > 0.01 && localH >= 2.0) {
        let floorIdx = floor(localH / 3.2);
        let colIdx = floor(dot(p, vec2<f32>(-rDirXZ.y, rDirXZ.x)) / 3.5);
        let wHash = hash21(vec2<f32>(colIdx * 13.7 + bSeed.x, floorIdx * 7.3 + bSeed.y));
        if (wHash < winRate * 0.85) {
          let wTone = fract(wHash * 29.3);
          let wCol = mix(
            mix(vec3<f32>(1.0, 0.70, 0.34), vec3<f32>(1.0, 0.88, 0.66), smoothstep(0.0, 0.60, wTone)),
            vec3<f32>(0.84, 0.91, 1.0),
            smoothstep(0.62, 1.0, wTone),
          );
          // 수면 물결로 위아래 번짐을 반영해 실제 창문보다 과도하게 타지 않게 절제
          let distAtten = 1.0 / pow(1.0 + t * 0.0022, 0.85);
          bldRad += wCol * glow * (0.55 + 0.45 * fract(wHash * 17.1)) * distAtten * 0.012;
        }
      }

      let fade = (1.0 - smoothstep(380.0, 580.0, t)) * smoothstep(0.002, 0.035, R.y);
      return vec4<f32>(bldRad, fade * 0.88);
    }
  }
  return vec4<f32>(0.0);
}

// riverW: 0 = 바다, 1 = 강 · 호수. shoreProx: 물가 얕은 연안 근접도. foamW: 물가 포말 양. footM: 화소 하나가 수면에서 덮는 길이(m)
fn shadeWaterSurface(
  groundXZ: vec2<f32>,
  waterElevM: f32,
  footM: f32,
  rd: vec3<f32>,
  sunDir: vec3<f32>,
  light: LightingPair,
  cloudShadow: f32,
  depthM: f32,
  riverW: f32,
  shoreProx: f32,
  foamW: f32,
  highQ: bool,
) -> vec4<f32> {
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
  slope *= (0.35 + 1.3 * n3) * (1.0 - 0.35 * foamW);
  let N = normalize(vec3<f32>(-slope.x, 1.0, -slope.y));

  let cloudSunTrans = clamp(1.0 - light.air.x, ${MIN_CLOUD_T}, 1.0);
  let globalSunIrr = light.sunIrr * cloudSunTrans;
  let directSunIrr = light.sunIrr * cloudShadow;
  let overcastW = smoothstep(0.08, 0.88, clamp((1.0 - cloudSunTrans) / ${INV_MIN_CLOUD_T}, 0.0, 1.0));

  let V = -rd;
  let ndotv = max(dot(N, V), 0.001);
  // 흐린 날·거친 수면의 스치는 각 프레넬 상한 감쇠 (네온 블루 반사 방지)
  let grazingDamp = mix(0.92, 0.68, overcastW) * (1.0 - 0.14 * smoothstep(0.05, 0.45, footM * 0.02));
  let fresnel = (0.02 + 0.98 * pow(1.0 - ndotv, 5.0)) * mix(1.0, grazingDamp, pow(1.0 - ndotv, 2.0));

  // 반사 방향 하늘 복사휘도 샘플 (Bruneton LUT + 운량/연무/야간 대기광 완화)
  let R = reflect(rd, N);
  let botR = atm.radiiAndMieG.x;
  let r0 = clampRadius(atm, botR + max(world.eye.w, 0.002));
  let muR = clampCosine(max(R.y, 0.004));
  let muS = clampCosine(sunDir.y);
  let nuR = clampCosine(dot(R, sunDir));
  let reflScat = sampleScattering3D(atm, scatteringTex, linearSamp, r0, muR, muS, nuR, false);
  let reflMie = sampleScattering3D(atm, singleMieTex, linearSamp, r0, muR, muS, nuR, false);
  var skyRefl = (reflScat * rayleighPhase(nuR) + reflMie * miePhase(atm.radiiAndMieG.z, nuR)) * atm.skyRadToLum.xyz;

  let nightW = 1.0 - smoothstep(${NIGHT_W[0].toFixed(2)}, ${NIGHT_W[1].toFixed(2)}, world.sun.w);
  skyRefl += vec3<f32>(0.0014, 0.0022, 0.0038) * (0.45 + 0.55 * pow(1.0 - abs(muR), 3.0)) * nightW;

  if (overcastW > 0.001) {
    let reflLuma = dot(skyRefl, vec3<f32>(0.2126, 0.7152, 0.0722));
    let skyMuted = mix(skyRefl, vec3<f32>(reflLuma), 0.72 * overcastW);
    let cloudDeckRad = (
      light.skyIrr * (0.34 + 0.14 * smoothstep(0.0, 0.5, R.y))
      + globalSunIrr * (0.05 + 0.08 * pow(max(nuR, 0.0), 3.0))
    ) * (1.0 / PI);
    skyRefl = mix(skyMuted, mix(skyMuted * 0.65, cloudDeckRad, 0.65), overcastW);
  }

  let cloudRefl = sampleReflectedCloud(R);
  skyRefl = skyRefl * cloudRefl.a + cloudRefl.rgb;

  let bldRefl = sampleWaterBuildingRefl(groundXZ, waterElevM, R, light, sunDir);
  if (bldRefl.a > 0.001) {
    skyRefl = mix(skyRefl, bldRefl.rgb, bldRefl.a);
  }

  let hazeExt = world.haze.y + world.haze.x;
  if (hazeExt > 0.02) {
    let horizonFogRefl = (light.skyIrr * 0.26 + globalSunIrr * 0.06) * (1.0 / PI);
    let hazeReflW = clamp(1.0 - exp(-hazeExt * 0.55), 0.0, 0.85) * (1.0 - smoothstep(0.0, 0.35, R.y));
    skyRefl = mix(skyRefl, horizonFogRefl, hazeReflW);
  }

  // 수심 및 연안 마스크 기반 해양/하천 광학 흡수 (SEA_ABSORB 붉은빛 우선 흡수 → 자연스러운 연안 청록)
  let optDepthM = mix(depthM, min(depthM, 1.8), shoreProx * (1.0 - riverW));
  let seaThru = exp(-vec3<f32>(0.45, 0.09, 0.035) * 2.0 * clamp(optDepthM, 0.0, 40.0));
  let seaVolume = mix(vec3<f32>(0.008, 0.028, 0.058), vec3<f32>(0.016, 0.076, 0.105), shoreProx * 0.65);
  let seaBedBounce = vec3<f32>(0.085, 0.080, 0.066) * seaThru * (0.35 * shoreProx);
  let seaWaterCol = seaVolume + seaBedBounce;
  let riverCol = mix(vec3<f32>(0.022, 0.068, 0.072), vec3<f32>(0.012, 0.040, 0.054), smoothstep(0.5, 12.0, depthM));
  let waterCol = mix(seaWaterCol, riverCol, riverW);
  let waterDiffuse = waterCol * (light.skyIrr + directSunIrr * max(sunDir.y, 0.0)) * (1.0 / PI);

  // 태양 정반사 글린트 (서브픽셀 파면 미세 반짝임 감쇠 + 프레넬 + 운량 연동)
  let H = normalize(sunDir + V);
  let ndoth = max(dot(N, H), 0.0);
  let subPixelRough = smoothstep(1.5, 28.0, footM);
  let roughLobePow = mix(240.0, 52.0, max(subPixelRough, overcastW * 0.65));
  let roughNorm = mix(1.35, 0.32, subPixelRough) * mix(0.25, 1.0, cloudSunTrans);
  let specFg = 0.02 + 0.98 * pow(1.0 - clamp(dot(V, H), 0.0, 1.0), 5.0);
  let spec = (pow(ndoth, roughLobePow) * roughNorm + pow(ndoth, 24.0) * 0.035 * (1.0 - 0.5 * overcastW)) * specFg;
  let sunGlint = directSunIrr * spec * smoothstep(-0.02, 0.06, sunDir.y) * (1.0 - 0.85 * foamW);

  let foamRad = vec3<f32>(0.65, 0.70, 0.74) * (light.skyIrr + directSunIrr * max(sunDir.y, 0.0)) * (1.0 / PI) * foamW;

  // alpha = 수면 SSR 강도(강·호수에서는 완만한 시야각에서도 다리·건물·산 반사가 자연스럽게 보이도록 하한 확보)
  let ssrStrength = clamp(max(fresnel, 0.16 * riverW + 0.06 * (1.0 - riverW)) * (1.0 - 0.85 * foamW), 0.0, 0.94);
  return vec4<f32>(mix(waterDiffuse, skyRefl, fresnel) + sunGlint + foamRad, ssrStrength);
}

@fragment
fn fsMain(in: TerrainVsOut) -> @location(0) vec4<f32> {
  let toSurf = in.worldPos - world.eye.xyz;
  let distM = length(toSurf);
  let rd = toSurf / max(distM, 1e-4);
  let sunDir = normalize(world.sun.xyz);
  let highQ = world.render.w > 0.5;
  let light = computeBrunetonLightingBase(in.worldPos, max(in.elevM, 0.0));
  let cloudShadow = light.cloudT;

  let urban = sampleUrbanMask(in.groundXZ);
  let pave = samplePaveMask(in.groundXZ);
  if (rmInPit(in.groundXZ, pave.g)) { discard; }
  let lc = sampleSurfaceLandcover(in.groundXZ);

  let footM = max(length(dpdx(in.groundXZ)), length(dpdy(in.groundXZ)));
  // 먼 도시 벽 조각의 결(아래 2-2)이 쓰는 시선 각과 그 화면 폭
  let fcAng = vec2<f32>(atan2(rd.x, -rd.z) / 0.0025, rd.y / 0.0007);
  let fcAw = fwidth(fcAng);

  // 지형 매크로 법선·경사(tanθ)를 먼저 계산해 수면이 언덕·산비탈 위로 기어오르는 것을 차단
  let nMacro = terrainNormalMacro(in.groundXZ, distM);
  let ny = max(nMacro.y, 1e-3);
  let tanSlope = sqrt(max(0.0, 1.0 - ny * ny)) / ny;
  let flatWaterGuard = 1.0 - smoothstep(0.06, 0.16, tanSlope);

  // 포장(시멘트 인도·건물 주변 + 아스팔트 도로) 제외 — 수면이 해안 도로·건물 부지를 침수하지 않도록 보호
  let paveAny = max(smoothstep(0.44, 0.56, pave.r), smoothstep(0.46, 0.54, pave.g));
  let elevPx = sampleDemElevM(in.groundXZ);
  let seaSmooth = sampleSeaMaskSmooth(in.groundXZ);
  // 해수면 아래 바다 바닥은 경사 가드에서 뺍니다(수면은 0 m 로 평평하고, 가드는 땅 비탈로 물이 오르는 것을 막는 몫).
  let seaBed = elevPx <= 0.0 && (seaSmooth > 0.5 || mapSeaAt(in.groundXZ));
  // 바다 구역의 지도 물은 해수면에서 1 m 안팎까지만(WebGL 의 seaHillGuard 와 같은 값).
  let seaHillGuard = 1.0 - smoothstep(0.35, 1.5, elevPx) * step(0.5, seaSmooth);
  let dryGuard = select((1.0 - smoothstep(0.45, 0.75, paveAny)) * flatWaterGuard * seaHillGuard, 1.0, seaBed);

  // 물 판별은 화소마다(정점값을 쓰면 삼각형 모양으로 잘림):
  // 근거리(paveTex 3.125 m/px)에서는 다중 탭 스무딩된 pave.b 로 교체해 모래사장 계단 현상 완화
  let hasPave = world.urbanMeta.w > 0.5 && world.urbanMeta.z > 1.0;
  let paveDist = max(abs(in.groundXZ.x), abs(in.groundXZ.y)) / max(world.urbanMeta.z, 1.0);
  let paveEdge = select(0.0, 1.0 - smoothstep(0.84, 0.90, paveDist), hasPave);
  let paveWater = select(vec2<f32>(0.0), samplePaveWaterSmooth(in.groundXZ, pave.b), hasPave);
  let waterRaw = mix(urban.g, paveWater.x, paveEdge);
  let waterBroad = mix(urban.g, paveWater.y, paveEdge);
  let waterRawFlat = waterRaw * dryGuard;

  // 자연 모래사장에 한해 미세한 해안선 출렁임으로 다각형 직선·계단 완화 (콘크리트 호안/도로 제외)
  let nearCoastSand = lc.weights.a * (1.0 - smoothstep(3.0, 10.0, elevPx)) * smoothstep(0.20, 0.55, seaSmooth)
                    * (1.0 - paveAny) * (1.0 - smoothstep(0.30, 0.65, urban.r));
  let swashVis = smoothstep(1.0, 3.0, 3.0 / max(footM, 0.1));
  let swashN = valueNoise2(in.groundXZ * 0.085 + vec2<f32>(world.render.z * 0.06, 0.0)) - 0.5;
  let beachSwash = swashN * 0.08 * nearCoastSand * paveEdge * swashVis;

  let aaHalf = clamp(0.16 + footM * 0.02, 0.16, 0.30);
  let mapWater = smoothstep(0.50 - aaHalf, 0.50 + aaHalf, waterRawFlat + beachSwash);

  // 고해상도 MVT 마스크가 확실한 육지(모래·도시·0.35m+)로 판정한 해변만 외해 침수를 억제
  // 테두리(paveIn) 밖에서는 억제하지 않아 바다 한가운데 사각형 절단선이 생기지 않게 보호
  let paveIn = select(0.0, 1.0 - smoothstep(0.76, 0.88, paveDist), hasPave);
  let beachOrLand = max(smoothstep(0.35, 0.85, elevPx), max(smoothstep(0.35, 0.65, lc.weights.a), smoothstep(0.35, 0.65, urban.r)));
  let openSeaSuppress = paveIn * (1.0 - smoothstep(0.10, 0.32, waterRaw)) * beachOrLand;
  let openSea = smoothstep(0.35, 0.65, seaSmooth) * (1.0 - smoothstep(0.10, 0.35, elevPx)) * dryGuard * (1.0 - openSeaSuppress);
  let waterW = max(mapWater, openSea);

  let coastZone = smoothstep(0.15, 0.65, seaSmooth);
  let riverElev = smoothstep(mix(0.35, 2.2, coastZone), mix(1.8, 5.2, coastZone), elevPx);
  let riverW = riverElev * (1.0 - 0.85 * coastZone) * (1.0 - openSea);

  var waterRad = vec3<f32>(0.0);
  var waterSsrW: f32 = 0.0;
  if (waterW > 0.01) {
    // DEM 의 바다는 대부분 0 m(수심 모름) — 얕은 바다로 보지 않고 연안 평균 수심으로 봄
    let depthM = max(-elevPx, mix(12.0, 4.0, riverW));
    let shoreProx = (1.0 - smoothstep(0.42, 0.99, waterBroad)) * paveIn * (1.0 - riverW) * (1.0 - openSea * 0.75);
    // 포말은 실제 물가(고해상도 물 마스크의 가장자리)에만
    // 마스크 테두리 밖과 외해 한가운데의 낮은 모래톱 등고선에서는 끔
    let shoreBand = smoothstep(0.30, 0.48, waterRawFlat) * (1.0 - smoothstep(0.56, 0.86, waterRawFlat));
    let shore = shoreBand * paveIn * smoothstep(-0.35, 0.10, elevPx) * (1.0 - smoothstep(1.2, 2.6, elevPx));
    let foamN = valueNoise2(in.groundXZ * 0.22 + vec2<f32>(world.render.z * 0.25, 0.0));
    var foamW = shore * smoothstep(0.35, 0.78, foamN) * (1.0 - riverW) * smoothstep(0.2, 0.7, seaSmooth) * 0.28;
    if (foamW > 0.004) { foamW *= seaSurfExposure(in.groundXZ); }
    let wRes = shadeWaterSurface(in.groundXZ, max(elevPx, 0.0), footM, rd, sunDir, light, cloudShadow, depthM, riverW, shoreProx, foamW, highQ);
    waterRad = wRes.rgb;
    waterSsrW = wRes.a;
  }

  var surfaceRad: vec3<f32>;

  if (waterW > 0.99) {
    surfaceRad = waterRad;
  } else {
    let styOn = step(0.5, terrainExtra.climateSeason.w);
    // ── DEM 미세/절벽 법선 + 토지피복 기반 알베도 + 도시 지반 + 근거리 도로/인도 셰이딩 ──
    let detailN = perturbTerrainNormal(nMacro, in.groundXZ, elevPx, tanSlope, distM, footM, paveAny, highQ && styOn < 0.5);
    let N = select(detailN.normal, normalize(mix(nMacro, vec3<f32>(0.0, 1.0, 0.0), 0.90 * paveAny)), styOn > 0.5);
    let flatW = 1.0 - smoothstep(0.45, 1.25, tanSlope);

    let surf = computeLandcoverAlbedo(in.groundXZ, elevPx, nMacro, tanSlope, footM, seaSmooth, detailN.cliffStrata, lc, highQ && styOn < 0.5);
    var albedo = surf.albedo;
    let zoneCode = sampleUrbanZoneCode(in.groundXZ, in.pos.xy, styOn);

    // 1) 도시·거주지 토지이용 기반 대지 지반 (WebGL2 선형 알베도 정합 + OSM 12종 구역 코드)
    let parkForestKeep = clamp(lc.weights.r * 0.90 + lc.weights.g * 0.65, 0.0, 1.0);
    let urbanRaw = clamp(max(urban.r * 0.78, urban.b * 0.92), 0.0, 1.0) * flatW * (1.0 - parkForestKeep * 0.75);
    let urbEdgeN = (valueNoise2(in.groundXZ * 0.09 + vec2<f32>(4.7, 13.1)) - 0.5) * 0.22;
    let urbanMask = smoothstep(0.24, 0.62, urbanRaw + urbEdgeN) * smoothstep(0.02, 0.14, urbanRaw);
    let lotId = floor(in.groundXZ / 18.0);
    let lotTone = 0.88 + 0.24 * hash21(lotId + vec2<f32>(3.7, 11.3));
    let slabVis = (1.0 - smoothstep(140.0, 340.0, distM)) * (1.0 - smoothstep(0.18, 0.55, footM / 3.0));
    let slabCell = abs(fract(in.groundXZ / 3.0 + vec2<f32>(0.5)) - vec2<f32>(0.5)) * 3.0;
    let slabJoint = (1.0 - smoothstep(0.03, max(0.07, footM * 0.8), min(slabCell.x, slabCell.y))) * slabVis;
    var urbanZoneCol = vec3<f32>(0.064, 0.066, 0.071);
    if (abs(zoneCode - 1.0) < 0.5) { urbanZoneCol = vec3<f32>(0.054, 0.060, 0.074); }
    else if (abs(zoneCode - 2.0) < 0.5) { urbanZoneCol = vec3<f32>(0.080, 0.076, 0.068); }
    else if (abs(zoneCode - 3.0) < 0.5) { urbanZoneCol = vec3<f32>(0.044, 0.048, 0.055); }
    else if (abs(zoneCode - 4.0) < 0.5) { urbanZoneCol = vec3<f32>(0.094, 0.089, 0.076); }
    else if (abs(zoneCode - 5.0) < 0.5) { urbanZoneCol = vec3<f32>(0.114, 0.088, 0.058); }
    else if (abs(zoneCode - 6.0) < 0.5) { urbanZoneCol = vec3<f32>(0.068, 0.061, 0.056); }
    else if (abs(zoneCode - 7.0) < 0.5) { urbanZoneCol = vec3<f32>(0.098, 0.100, 0.105); }
    else if (abs(zoneCode - 10.0) < 0.5) { urbanZoneCol = vec3<f32>(0.036, 0.038, 0.044); }
    let urbanCol = urbanZoneCol * lotTone * (0.93 + 0.14 * valueNoise2(in.groundXZ * 0.05)) * (1.0 - 0.15 * slabJoint);
    albedo = mix(albedo, urbanCol, urbanMask * 0.88 * (1.0 - surf.snowW * 0.85));

    // 2) 근거리 포장(시멘트 광장/마당 + 활주로 SDF) — WebGL2 선형 알베도 정합
    let bankWaterProx = smoothstep(0.02, 0.35, waterBroad);
    let paveSlopeLo = mix(0.24, 0.11, bankWaterProx);
    let paveSlopeHi = mix(0.52, 0.24, bankWaterProx);
    let paveFlatW = 1.0 - smoothstep(paveSlopeLo, paveSlopeHi, tanSlope);
    let paveGrain = 0.88 + 0.24 * valueNoise2(in.groundXZ * 0.35);
    let concreteW = smoothstep(0.47, 0.53, pave.r) * paveFlatW;
    let asphaltW = smoothstep(0.47, 0.53, pave.g) * paveFlatW;

    let vergeVis = (1.0 - smoothstep(260.0, 680.0, distM)) * paveFlatW;
    let vergeBand = smoothstep(0.36, 0.47, pave.r) * (1.0 - concreteW) * vergeVis;
    let curbEdge = smoothstep(0.47, 0.505, pave.r) * (1.0 - smoothstep(0.515, 0.555, pave.r)) * vergeVis;
    albedo = mix(albedo, vec3<f32>(0.062, 0.056, 0.044) * paveGrain, vergeBand * 0.65 * (1.0 - urbanMask * 0.5));
    albedo *= 1.0 - 0.16 * vergeBand;

    let apronCell = floor(in.groundXZ / 2.0);
    let apronTone = hash21(apronCell + vec2<f32>(5.3, 17.9));
    let apronF = abs(fract(in.groundXZ / 2.0 + vec2<f32>(0.5)) - vec2<f32>(0.5)) * 2.0;
    let apronJoint = (1.0 - smoothstep(0.025, max(0.06, footM * 0.75), min(apronF.x, apronF.y))) * slabVis;
    let plRot = vec2<f32>(0.9659 * in.groundXZ.x - 0.2588 * in.groundXZ.y, 0.2588 * in.groundXZ.x + 0.9659 * in.groundXZ.y);
    let plMacroF = abs(fract(plRot / 9.0 + vec2<f32>(0.5)) - vec2<f32>(0.5)) * 9.0;
    let plMacroJoint = (1.0 - smoothstep(0.06, max(0.14, footM * 0.8), min(plMacroF.x, plMacroF.y))) * slabVis;
    let plZoneH = hash21(floor(plRot / 18.0) + vec2<f32>(7.3, 13.1));
    var concreteBase = mix(vec3<f32>(0.132, 0.128, 0.122), vec3<f32>(0.156, 0.152, 0.144), apronTone);
    if (plZoneH < 0.28) {
      let stripe = step(0.5, fract(plRot.x / 1.8)) * (1.0 - smoothstep(0.35, 1.1, footM));
      concreteBase = mix(concreteBase * 0.88, concreteBase * 1.12, stripe);
    }
    let concreteCol = mix(concreteBase * (1.0 - 0.16 * apronJoint), vec3<f32>(0.105, 0.103, 0.100), plMacroJoint * 0.55) * paveGrain;
    let asphaltCol = vec3<f32>(0.044, 0.046, 0.050) * paveGrain;

    // 도심 간선 차도는 제설·통행으로 눈이 덜 쌓이고 인도·광장은 눈이 덮임
    let roadSnow = surf.snowW * mix(1.0, 0.22, asphaltW) * mix(1.0, 0.78, concreteW);
    albedo = mix(albedo, concreteCol, concreteW * 0.92 * (1.0 - roadSnow * 0.75));
    albedo = mix(albedo, vec3<f32>(0.155, 0.154, 0.148) * paveGrain, curbEdge * 0.78 * (1.0 - asphaltW));
    albedo = mix(albedo, asphaltCol, asphaltW * 0.96 * (1.0 - roadSnow * 0.50));

    // 스타일라이즈드 바닥 셰이딩 (단색 면 + 화면 공간 IGN 디더 경계 + OSM 존 코드 12종)
    let styD0 = tfDitherNoise(in.pos.xy);
    let styD1 = tfDitherNoise(in.pos.xy + vec2<f32>(5.588238, 2.314159));
    if (styOn > 0.5) {
      var styAlb = surf.grassCol;
      styAlb = mix(styAlb, surf.forestCol, tfDitherCut(surf.forestW, styD0, 0.24, 0.76));
      styAlb = mix(styAlb, surf.farmCol, tfDitherCut(surf.farmW, styD0, 0.26, 0.74));
      styAlb = mix(styAlb, surf.sandCol, tfDitherCut(surf.sandW, styD0, 0.24, 0.76));
      let strataBand = step(0.5, fract(elevPx * 0.11 + styD1 * 0.14));
      let styRockCol = surf.rockCol * mix(1.0, mix(0.91, 1.07, strataBand), smoothstep(0.55, 1.05, tanSlope));
      styAlb = mix(styAlb, styRockCol, tfDitherCut(surf.rockW, styD0, 0.24, 0.76));
      styAlb = mix(styAlb, urbanZoneCol, tfDitherCut(urbanMask, styD0, 0.26, 0.74));
      // 비포장 농로(8) · 실개천/농수로(9) · 운동장(11) · 비닐하우스(12)
      if (abs(zoneCode - 8.0) < 0.5 && paveAny < 0.35 && waterW < 0.35) {
        styAlb = mix(styAlb, vec3<f32>(0.118, 0.096, 0.066), (1.0 - smoothstep(0.35, 0.75, tanSlope)) * (1.0 - surf.snowW * 0.85));
      } else if (abs(zoneCode - 9.0) < 0.5 && paveAny < 0.35 && waterW < 0.35) {
        styAlb = mix(styAlb, vec3<f32>(0.022, 0.054, 0.062), (1.0 - smoothstep(0.18, 0.36, tanSlope)) * (1.0 - surf.snowW * 0.75));
      } else if (abs(zoneCode - 11.0) < 0.5 && paveAny < 0.35 && waterW < 0.35) {
        styAlb = mix(styAlb, vec3<f32>(0.112, 0.072, 0.048), (1.0 - smoothstep(0.22, 0.48, tanSlope)) * (1.0 - surf.snowW * 0.85));
      } else if (abs(zoneCode - 12.0) < 0.5 && paveAny < 0.35 && waterW < 0.35) {
        styAlb = mix(styAlb, vec3<f32>(0.235, 0.248, 0.258), (1.0 - smoothstep(0.25, 0.52, tanSlope)) * (1.0 - surf.snowW * 0.65));
      }
      styAlb = mix(styAlb, vec3<f32>(0.142, 0.138, 0.132), concreteW * 0.92);
      styAlb = mix(styAlb, vec3<f32>(0.044, 0.046, 0.050), asphaltW * 0.96);
      if (roadSnow > 0.001) {
        styAlb = mix(styAlb, vec3<f32>(0.46, 0.50, 0.57), tfDitherCut(roadSnow, styD0, 0.26, 0.74));
      }
      albedo = styAlb;
    } else if (paveAny < 0.35 && waterW < 0.35) {
      if (abs(zoneCode - 8.0) < 0.5) {
        albedo = mix(albedo, vec3<f32>(0.118, 0.096, 0.066), (1.0 - smoothstep(0.35, 0.75, tanSlope)) * (1.0 - surf.snowW * 0.85));
      } else if (abs(zoneCode - 9.0) < 0.5) {
        albedo = mix(albedo, vec3<f32>(0.022, 0.054, 0.062), (1.0 - smoothstep(0.18, 0.36, tanSlope)) * (1.0 - surf.snowW * 0.75));
      } else if (abs(zoneCode - 11.0) < 0.5) {
        albedo = mix(albedo, vec3<f32>(0.112, 0.072, 0.048), (1.0 - smoothstep(0.22, 0.48, tanSlope)) * (1.0 - surf.snowW * 0.85));
      } else if (abs(zoneCode - 12.0) < 0.5) {
        albedo = mix(albedo, vec3<f32>(0.235, 0.248, 0.258), (1.0 - smoothstep(0.25, 0.52, tanSlope)) * (1.0 - surf.snowW * 0.65));
      }
    }

    // 실제 강수량 기반 젖은 지면·도로 (computeSurfaceClimate.rainWetness — 기존 가짜 그늘×연무 근사 대체)
    let cloudSunTransRoad = clamp(1.0 - light.air.x, ${MIN_CLOUD_T}, 1.0);
    let rainWet = clamp(terrainExtra.climateSeason.x, 0.0, 1.0) * (1.0 - smoothstep(0.65, 1.35, tanSlope)) * (1.0 - waterW) * (1.0 - surf.snowW);
    let roadWetness = rainWet * max(asphaltW, concreteW * 0.45);
    if (rainWet > 0.001) {
      albedo *= mix(1.0, mix(0.72, 0.58, paveAny), rainWet);
    }

    // 3) 조간대 젖은 모래·물가 경계만 약하게 어두워짐 + 절제된 물막 광택
    // 고도만으로 저지대 전체를 적시면 내륙 골짜기와 만 등고선이 밤에 연파랑으로 빛나므로 실제 물 마스크 인접에만 적용
    let maskWetProx = smoothstep(0.14, 0.48, waterBroad) * (1.0 - smoothstep(0.54, 0.88, waterRawFlat)) * paveIn;
    let coastSandGate = clamp(lc.weights.a + 0.35 * smoothstep(0.30, 0.65, seaSmooth), 0.0, 1.0);
    let wetShoreW = maskWetProx * coastSandGate * flatWaterGuard * (1.0 - paveAny) * (1.0 - surf.forestW) * (1.0 - surf.snowW);
    albedo *= mix(1.0, 0.62, wetShoreW);

    let ndotl = max(dot(N, sunDir), 0.0);
    let sunUpGate = smoothstep(${SUN_UP[0].toFixed(2)}, ${SUN_UP[1].toFixed(2)}, sunDir.y);
    let bakedShade = sampleBakedTerrainShade(in.groundXZ);
    let hasBakedShade = bakedShade.a > 0.5;
    var terrainShadow: f32 = 1.0;
    if (ndotl > 0.001 && sunUpGate > 0.001) {
      if (hasBakedShade) {
        terrainShadow = bakedShade.r;
      } else {
        terrainShadow = sampleTerrainSunShadow(in.groundXZ, elevPx, sunDir, distM);
        if (terrainShadow > 0.001) {
          terrainShadow *= sampleBuildingSunShadow(in.groundXZ, elevPx, sunDir, distM, terrainExtra.bldHeightMeta);
        }
      }
    }
    let paveOccFade = 1.0 - smoothstep(0.25, 0.50, paveAny);
    let skyOcc = select(
      sampleSkyHorizonOcc(in.groundXZ, elevPx, nMacro, distM, paveAny),
      mix(1.0, bakedShade.g, paveOccFade),
      hasBakedShade,
    );
    // 수관은 하늘빛 내부 포획, 설원은 높은 되반사 적용
    let skyTrap = mix(1.0, 0.78, surf.forestW * (1.0 - urbanMask) * (1.0 - paveAny));
    let bldAo = select(
      sampleBuildingContactAo(in.groundXZ, distM, terrainExtra.bldHeightMeta),
      bakedShade.b,
      hasBakedShade,
    );
    let skyVisRaw = (0.55 + 0.45 * N.y) * mix(skyTrap, 1.12, surf.snowW) * skyOcc * bldAo;
    let litEff = select(terrainShadow * ndotl, tfCelDither(terrainShadow * ndotl, 4.0, styD0, 0.28), styOn > 0.5);
    let skyVis = select(skyVisRaw, tfCelDither(skyVisRaw / 1.25, 5.0, styD1, 0.30) * 1.25, styOn > 0.5);
    let directSun = light.sunIrr * cloudShadow * litEff * sunUpGate;
    var landRad = albedo * (directSun + light.skyIrr * skyVis) * (1.0 / PI);

    // 2-2) 상자 건물 사이와 너머의 도시(낮): 비스듬히 보면 땅이 아니라 뒤 건물의 벽이 보임 — 앱 farCityGlsl.ts FAR_CITY_GROUND_GLSL 과 같은 식
    let fcCity = clamp(in.cityDens * smoothstep(-0.105, 0.035, asin(clamp(sunDir.y, -1.0, 1.0)))
      * (1.0 - smoothstep(0.10, 0.28, tanSlope)) * (1.0 - surf.snowW * 0.8), 0.0, 1.0);
    if (fcCity > 0.003 && distM > ${FAR_CITY_WALL_M[0].toFixed(1)}) {
      let fcGround = fcCity * smoothstep(${FAR_CITY_GROUND_M[0].toFixed(1)}, ${FAR_CITY_GROUND_M[1].toFixed(1)}, distM);
      let fcDens = fcCity * (1.0 - surf.forestW);
      let fcH = normalize(rd.xz + vec2<f32>(1e-5));
      let fcTan = max(abs(rd.y) / max(length(rd.xz), 1e-3), 0.004);
      let fcWall = (1.0 - exp(-${CITY_FRONTAL_LAMBDA.toFixed(3)} * fcDens / fcTan)) * 0.85
        * smoothstep(${FAR_CITY_WALL_M[0].toFixed(1)}, ${FAR_CITY_WALL_M[1].toFixed(1)}, distM);
      let fcCos = max(0.0, dot(vec3<f32>(-fcH.x, 0.0, -fcH.y), sunDir));
      let fcTanS = max(tan(clamp(asin(clamp(sunDir.y, -1.0, 1.0)), 0.0, 1.45)), 0.01);
      let fcLam = max(${CITY_FRONTAL_LAMBDA.toFixed(3)} * fcDens, 0.01);
      let fcOpen = mix(min(1.0, (1.0 - exp(-fcLam / fcTanS)) * fcTanS / fcLam), 1.0, pow(fcCos, 6.0));
      let fcRow = floor(fcAng.y);
      let fcCell = vec2<f32>(floor(fcAng.x + hash21(vec2<f32>(fcRow, 3.7)) * 7.0), fcRow);
      let fcMot = 1.0 + (hash21(fcCell) - 0.5) * 1.2 * (1.0 - smoothstep(0.6, 1.6, max(select(0.0, fcAw.x, fcAw.x < 3.0), fcAw.y)));
      let fcWallAlb = vec3<f32>(${FAR_CITY_WALL_ALB.join(', ')}) * mix(1.0, fcMot, 0.5);
      let fcWallSun = clamp(fcCos * terrainShadow * fcOpen * fcMot, 0.0, 1.0);
      let fcGroundRad = mix(albedo, urbanZoneCol, fcGround) * (directSun + light.skyIrr * skyVis) * (1.0 / PI);
      let fcWallRad = fcWallAlb * (light.sunIrr * cloudShadow * fcWallSun * sunUpGate + light.skyIrr * 0.50) * (1.0 / PI);
      landRad = mix(fcGroundRad, fcWallRad, fcWall);
    }

    if (wetShoreW > 0.01) {
      let cloudSunTrans = clamp(1.0 - light.air.x, ${MIN_CLOUD_T}, 1.0);
      let overcastW = smoothstep(0.08, 0.88, clamp((1.0 - cloudSunTrans) / ${INV_MIN_CLOUD_T}, 0.0, 1.0));
      let Vwet = -rd;
      let ndotvWet = max(dot(N, Vwet), 0.02);
      let wetFresnel = (0.02 + 0.98 * pow(1.0 - ndotvWet, 5.0)) * mix(0.45, 0.25, overcastW);
      let wetSkyRefl = (light.skyIrr * mix(0.18, 0.10, overcastW) + light.sunIrr * (cloudSunTrans * 0.04)) * (1.0 / PI);
      let Hwet = normalize(sunDir + Vwet);
      let wetSpec = pow(max(dot(N, Hwet), 0.0), 42.0) * 0.14 * smoothstep(-0.02, 0.06, sunDir.y) * cloudShadow * terrainShadow;
      let wetReflMix = wetFresnel * wetShoreW * 0.38;
      landRad = mix(landRad, wetSkyRefl, wetReflMix) + light.sunIrr * (wetSpec * wetShoreW);
    }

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

    // 4) 야간 가로등 빛 웅덩이 (pave.a) + 젖은 노면 반사 증폭
    let lampGlow = world.building.y;
    if (lampGlow > 0.005 && pave.a > 0.02) {
      let lampPool = pave.a * lampGlow * flatW * (1.0 - waterW);
      let wetLampBoost = 1.0 + roadWetness * 1.4;
      landRad += vec3<f32>(1.0, 0.78, 0.46) * lampPool * 0.0085 * wetLampBoost;
    }

    // 5) 수면 합성 (물가 경계 부드럽게 블렌딩)
    surfaceRad = mix(landRad, waterRad, waterW);
  }

  let finalRad = applyAerialPerspective(surfaceRad, in.worldPos);
  // 비수면 = 1.0, 수면 = 1.0 - ssrStrength (WebGpuWaterSsr가 지형·건물·교각·상판 반사에 사용)
  return vec4<f32>(max(finalRad, vec3<f32>(0.0)), 1.0 - clamp(waterSsrW * waterW, 0.0, 0.94));
}
`;
