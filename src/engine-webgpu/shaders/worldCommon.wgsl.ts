/**
 * worldCommon.wgsl.ts — Phase 2+ 지형·바다·하천·도로·건물·원거리 도시 공용 WGSL 구조체, 투영,
 * Terrarium DEM 디코더, MVT 도시/도로/수계 샘플러, Bruneton 물리 조명·경계층 연무·공중 원근 유틸리티.
 *
 * 씬 좌표 규약 (ForeScape 표준):
 *   +X = 동(East, m), +Y = 천정(Up, m), +Z = 남(South, m, -Z = 북)
 * 깊이 규약:
 *   Reverse-Z (near = 1.0, far → 0.0, depthCompare = 'greater') — 1.5m 근거리 건물부터 65km 원거리 산까지 Z-파이팅 방지.
 */
import { TERRAIN_LOOK } from '../../engine/scene/terrainLook';
import { PIPELINE_THRESHOLDS } from '../../engine/volumetric/pipelineThresholds';
import { EARTH_RADIUS_EFFECTIVE_M_GLSL } from '../../utils/earth';
import { BRUNETON_COMMON_WGSL } from './brunetonCommon.wgsl';

const NIGHT_W = PIPELINE_THRESHOLDS.sun.nightW;
import { AIR_HAZE_FIELDS, airHazeWgsl } from './airHaze.wgsl';
import { airRegionWgsl } from './airRegion.wgsl';
import { CLOUD_GROUND } from './cloudWeather.generated';
import { CLOUD_SHADOW_WARP_WGSL } from './volumetricClouds.wgsl';

export const WORLD_COMMON_WGSL = /* wgsl */ `
${BRUNETON_COMMON_WGSL}

${CLOUD_GROUND.wgsl}

${CLOUD_SHADOW_WARP_WGSL}

struct WorldUniforms {
  // xyz: eyePosM (0, observerGroundElevM + eyeHeightM, 0), w: eyeAltitudeKm
  eye: vec4<f32>,
  // xyz: camRight (+X=East, +Y=Up, +Z=South), w: aspect
  camRight: vec4<f32>,
  // xyz: camUp, w: tanHalfFovY
  camUp: vec4<f32>,
  // xyz: camFwd, w: nearPlaneM
  camFwd: vec4<f32>,
  // xyz: sunDir (+X=East, +Y=Up, +Z=South), w: sunAltRad
  sun: vec4<f32>,
  // xyz: moonDir, w: moonFraction (0..1)
  moon: vec4<f32>,
  // x: obsU, y: obsV, z: tileSpanM, w: blockTiles (0 = 미로드)
  nearDem: vec4<f32>,
  // x: obsU, y: obsV, z: tileSpanM, w: blockTiles (0 = 미로드)
  farDem: vec4<f32>,
  // x: seaMaskValid (0/1), y: 구름층을 지난 확산광 몫(cloudSkyT), z: timeSec, w: highQuality (0/1)
  render: vec4<f32>,
  // x: nightWindowRate, y: nightWindowGlow, z: 1 − 구름 밑 공기 그늘(0..1), w: 화면 배율(dpr)
  building: vec4<f32>,
  // x: 연무 지표 소광(1/km), y: 땅 안개 소광(1/km), z: 안개 꼭대기(해발 km), w: 화면 높이(px)
  haze: vec4<f32>,
  // x: urbanHalfM, y: urbanValid (0/1), z: paveHalfM, w: paveValid (0/1)
  urbanMeta: vec4<f32>,
  // 구름 아래 공기 그늘의 지역 분포(airRegion.wgsl)
  airOn: vec4<f32>,
  air: array<vec4<f32>, 8>,
${AIR_HAZE_FIELDS}
};

@group(0) @binding(0) var<uniform> atm: AtmosphereParams;
@group(0) @binding(1) var<uniform> world: WorldUniforms;
@group(0) @binding(2) var transmittanceTex: texture_2d<f32>;
@group(0) @binding(3) var scatteringTex: texture_3d<f32>;
@group(0) @binding(4) var singleMieTex: texture_3d<f32>;
@group(0) @binding(5) var irradianceTex: texture_2d<f32>;
@group(0) @binding(6) var linearSamp: sampler;
@group(0) @binding(7) var nearDemTex: texture_2d<f32>;
@group(0) @binding(8) var farDemTex: texture_2d<f32>;
@group(0) @binding(9) var seaMaskTex: texture_2d<f32>;
@group(0) @binding(10) var urbanTex: texture_2d<f32>;
@group(0) @binding(11) var paveTex: texture_2d<f32>;
// 땅에 지는 구름 그림자(volumetricClouds.wgsl 의 fsShadow). r: 직사광 몫, g: 값 있음
@group(0) @binding(12) var cloudShadowTex: texture_2d<f32>;

// earth.ts의 표준 대기 굴절 포함 유효 반지름(7/6 R)을 공유해 WebGL·피킹·오버레이와 원거리 곡률 완전 일치
const EARTH_RADIUS_M: f32 = ${EARTH_RADIUS_EFFECTIVE_M_GLSL};

fn earthCurvatureDrop(groundXZ: vec2<f32>) -> f32 {
  return dot(groundXZ, groundXZ) / (2.0 * EARTH_RADIUS_M);
}

fn projectWorld(worldPos: vec3<f32>) -> vec4<f32> {
  let rel = worldPos - world.eye.xyz;
  let x = dot(rel, world.camRight.xyz);
  let y = dot(rel, world.camUp.xyz);
  let d = dot(rel, world.camFwd.xyz);
  let aspect = world.camRight.w;
  let tanY = world.camUp.w;
  let nearZ = world.camFwd.w;
  return vec4<f32>(x / (tanY * aspect), y / tanY, nearZ, d);
}

fn decodeTerrariumTexel(tex: texture_2d<f32>, coord: vec2<i32>, dims: vec2<i32>) -> f32 {
  let c = clamp(coord, vec2<i32>(0, 0), dims - vec2<i32>(1, 1));
  let raw = textureLoad(tex, c, 0);
  if (raw.a < 0.5) {
    return 0.0;
  }
  let rgb = floor(raw.rgb * 255.0 + 0.5);
  return rgb.r * 256.0 + rgb.g + rgb.b / 256.0 - 32768.0;
}

// 4-tap 수동 쌍선형 보간 (fp16 하드웨어 필터링으로 인한 해안선 ±16m 스파이크 방지)
fn sampleTerrariumPatch(tex: texture_2d<f32>, demMeta: vec4<f32>, groundXZ: vec2<f32>) -> f32 {
  let dims = vec2<i32>(textureDimensions(tex, 0));
  let uv = (demMeta.xy + groundXZ / max(demMeta.z, 1.0)) / max(demMeta.w, 1.0);
  let t = clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)) * vec2<f32>(dims) - 0.5;
  let i = vec2<i32>(floor(t));
  let f = t - floor(t);
  let h00 = decodeTerrariumTexel(tex, i, dims);
  let h10 = decodeTerrariumTexel(tex, i + vec2<i32>(1, 0), dims);
  let h01 = decodeTerrariumTexel(tex, i + vec2<i32>(0, 1), dims);
  let h11 = decodeTerrariumTexel(tex, i + vec2<i32>(1, 1), dims);
  return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
}

fn sampleDemElevM(groundXZ: vec2<f32>) -> f32 {
  let hasNear = world.nearDem.w > 0.5;
  let hasFar = world.farDem.w > 0.5;
  if (!hasNear && !hasFar) {
    return 0.0;
  }
  if (!hasNear) {
    return sampleTerrariumPatch(farDemTex, world.farDem, groundXZ);
  }
  let hNear = sampleTerrariumPatch(nearDemTex, world.nearDem, groundXZ);
  if (!hasFar) {
    return hNear;
  }
  let nearRadius = 0.96 * 0.5 * (world.nearDem.w - 1.0) * world.nearDem.z;
  let dist = length(groundXZ);
  let blend = smoothstep(nearRadius * 0.78, nearRadius, dist);
  if (blend <= 0.001) {
    return hNear;
  }
  let hFar = sampleTerrariumPatch(farDemTex, world.farDem, groundXZ);
  return mix(hNear, hFar, blend);
}

// 건물 · 다리가 놓이는 높이(WebGL bf_seatElev 와 같은 규칙). 땅 다듬기가 땅(알파 160)으로 표시한 칸은 잰 높이 그대로(도쿄 고토는 바다보다 2 m 낮음),
// 바다 칸이거나 아직 모르는 칸은 부두 · 매립지가 물에 잠기지 않게 lowM(건물 0.6 · 다리 0 m)까지 올림.
fn sampleSeatElevM(groundXZ: vec2<f32>, lowM: f32) -> f32 {
  let h = sampleDemElevM(groundXZ);
  if (h >= lowM || world.nearDem.w < 0.5) {
    return max(h, lowM);
  }
  let dims = vec2<i32>(textureDimensions(nearDemTex, 0));
  let uv = (world.nearDem.xy + groundXZ / max(world.nearDem.z, 1.0)) / world.nearDem.w;
  if (any(uv < vec2<f32>(0.0)) || any(uv >= vec2<f32>(1.0))) {
    return lowM;
  }
  let a = textureLoad(nearDemTex, vec2<i32>(floor(uv * vec2<f32>(dims))), 0).a;
  return select(lowM, h, a > 0.5 && a < 0.7);
}
fn sampleBldBaseElevM(groundXZ: vec2<f32>) -> f32 { return sampleSeatElevM(groundXZ, 0.6); }

fn sampleSeaMask(groundXZ: vec2<f32>) -> f32 {
  if (world.render.x < 0.5 || world.farDem.w < 0.5) {
    return 1.0;
  }
  let dims = vec2<i32>(textureDimensions(seaMaskTex, 0));
  let uv = (world.farDem.xy + groundXZ / max(world.farDem.z, 1.0)) / max(world.farDem.w, 1.0);
  let c = clamp(vec2<i32>(floor(clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)) * vec2<f32>(dims))), vec2<i32>(0, 0), dims - vec2<i32>(1, 1));
  return step(0.5, textureLoad(seaMaskTex, c, 0).r);
}

// MVT 도시·수계 마스크(±3200m): R=도시, G=내륙 수계(강·호수), B=건물 주변 포장
fn sampleUrbanMask(groundXZ: vec2<f32>) -> vec4<f32> {
  if (world.urbanMeta.y < 0.5 || world.urbanMeta.x <= 1.0) {
    return vec4<f32>(0.0);
  }
  let uv = (groundXZ + vec2<f32>(world.urbanMeta.x)) / (2.0 * world.urbanMeta.x);
  if (uv.x <= 0.002 || uv.x >= 0.998 || uv.y <= 0.002 || uv.y >= 0.998) {
    return vec4<f32>(0.0);
  }
  let edge = max(abs(uv.x - 0.5), abs(uv.y - 0.5)) * 2.0;
  let fade = 1.0 - smoothstep(0.88, 1.0, edge);
  let s = textureSampleLevel(urbanTex, linearSamp, uv, 0.0);
  return vec4<f32>(s.rgb * fade, fade);
}

// MVT 고해상도 포장·도로·하천 마스크(±1600m): R=시멘트/인도 SDF, G=아스팔트 도로 SDF, B=고해상도 하천/호수, A=가로등 빛웅덩이
fn samplePaveMask(groundXZ: vec2<f32>) -> vec4<f32> {
  if (world.urbanMeta.w < 0.5 || world.urbanMeta.z <= 1.0) {
    return vec4<f32>(0.0);
  }
  let uv = (groundXZ + vec2<f32>(world.urbanMeta.z)) / (2.0 * world.urbanMeta.z);
  if (uv.x <= 0.002 || uv.x >= 0.998 || uv.y <= 0.002 || uv.y >= 0.998) {
    return vec4<f32>(0.0);
  }
  let edge = max(abs(uv.x - 0.5), abs(uv.y - 0.5)) * 2.0;
  let fade = 1.0 - smoothstep(0.90, 1.0, edge);
  let s = textureSampleLevel(paveTex, linearSamp, uv, 0.0);
  return s * fade;
}

struct LightingPair {
  // 그 자리의 (구름 그늘, 확산광 몫) — 조각구름 하나하나가 아닌 둘레 평균
  air: vec2<f32>,
  sunIrr: vec3<f32>,
  skyIrr: vec3<f32>,
  // 그 자리에 닿는 직사광 몫(구름 그림자)
  cloudT: f32,
};

${airHazeWgsl('world')}
// 높이 h0 → h1(km)로 dKm 를 지나는 (연무 대기질량, 끝점 위로 남은 기둥)
fn hazePathMass(h0: f32, h1: f32, dKm: f32) -> vec2<f32> {
  let dh = h1 - h0;
  let a1 = hazeAbove(h1);
  return vec2<f32>(select(max((hazeAbove(h0) - a1) / select(dh, 1.0, abs(dh) <= 0.005) * dKm, 0.0), hazeDensity(0.5 * (h0 + h1)) * dKm, abs(dh) <= 0.005), a1);
}

fn fogLayerColAbove(zKm: f32, topKm: f32, softKm: f32) -> f32 {
  return softKm * hazeSoftplus((topKm - zKm) / softKm);
}

fn fogLayerAvg(h0: f32, h1: f32, topKm: f32) -> f32 {
  let softKm = world.hazeF.z;
  let dh = h1 - h0;
  if (abs(dh) <= 0.002) {
    let u = clamp((0.5 * (h0 + h1) - topKm) / softKm, -20.0, 20.0);
    return 1.0 / (1.0 + exp(u));
  }
  let c0 = fogLayerColAbove(h0, topKm, softKm);
  let c1 = fogLayerColAbove(h1, topKm, softKm);
  return clamp((c0 - c1) / dh, 0.0, 1.0);
}

// 연무를 지나 땅에 닿는 햇빛(직달 비율, 흩어져 확산광으로 돌아온 몫 ÷ 수평 직달) — 해 쪽 두께 비율은 앱 volEvalHaze 와 같음.
// 흩어진 빛은 대부분 아래로 내려오므로(2류 근사 1/(1 + 0.75(1−g)τ)) 직달에서 뺀 만큼을 확산광에 돌려줌. 입자가 삼키는 몫(1−ω)만 잃음.
struct HazeSun { direct: vec3<f32>, diffuse: vec3<f32> };
fn hazeSunOnGround(altKm: f32, sunY: f32) -> HazeSun {
  let tau = hazeTint(world.hazeP.y) * (world.hazeP.x * hazeAbove(max(altKm, world.hazeG.y)));
  let s = max(sunY, 0.0);
  let mSun = 1.0 / (s + 0.055 * exp(-16.0 * s));
  var o: HazeSun;
  o.direct = exp(-min(tau * (world.hazeG.w * mSun), vec3<f32>(40.0)));
  let total = exp(-tau * ((1.0 - world.hazeP.w) * min(mSun, 6.0))) / (vec3<f32>(1.0) + tau * (0.75 * (1.0 - world.hazeP.z)));
  o.diffuse = max(total - o.direct, vec3<f32>(0.0));
  return o;
}
${airRegionWgsl('world', 'vec2<f32>(1.0 - clamp(world.building.z, 0.0, 1.0), world.render.y)')}
// 그 자리의 (구름 그늘, 확산광 몫)
fn regionalAirAt(worldPos: vec3<f32>) -> vec2<f32> {
  let rel = (worldPos - world.eye.xyz) * 0.001;
  let d = max(length(rel), 1e-4);
  return regionalAir(rel / d, d, d);
}

// 그 자리에 닿는 직사광 몫 — 보이는 구름과 같은 분포로 구운 그림자 지도. 해가 지평선에 붙으면 그 자리 층 전체의 평균(앱 volEvalSurfaceCloudTrans 와 같은 규칙)
fn sampleCloudShadow(worldPos: vec3<f32>, mean: f32) -> f32 {
  let w = smoothstep(0.005, 0.045, world.sun.y);
  if (w <= 0.001) { return mean; }
  let alt = worldPos.y + earthCurvatureDrop(worldPos.xz);
  let uv = shadowUvOf(worldPos.xz - shadowSunLean(normalize(world.sun.xyz)) * (alt - world.eye.y));
  let m = textureSampleLevel(cloudShadowTex, linearSamp, uv, 0.0);
  return mix(mean, m.r, w * step(0.5, m.g));
}

// 지형 능선→지표/건물 태양 직달광 차폐 (8단계 지수 스텝, 지구 곡률 및 태양 시직경 반그림자 반영)
fn sampleTerrainSunShadow(groundXZ: vec2<f32>, elevM: f32, sunDir: vec3<f32>, distM: f32) -> f32 {
  if (sunDir.y <= -0.02) {
    return 0.0;
  }
  if (sunDir.y > 0.6 || distM > 8000.0) {
    return 1.0;
  }
  let horizLen = length(sunDir.xz);
  if (horizLen < 1e-4) {
    return 1.0;
  }
  let dirXZ = sunDir.xz / horizLen;
  var vis: f32 = 1.0;
  var t: f32 = 25.0;
  for (var i: i32 = 0; i < 8; i = i + 1) {
    let p = groundXZ + dirXZ * t;
    let hDiff = sampleDemElevM(p) - (t * t) / (2.0 * EARTH_RADIUS_M) - elevM;
    let sinAlpha = hDiff / sqrt(max(hDiff * hDiff + t * t, 1.0));
    let delta = 0.0093 * (1.0 + t / 2000.0);
    let occ = smoothstep(sunDir.y - delta, sunDir.y + delta, sinAlpha);
    vis = min(vis, 1.0 - occ);
    if (vis <= 0.001) {
      break;
    }
    t = t * 2.0;
  }
  let distFade = 1.0 - smoothstep(6500.0, 8000.0, distM);
  let sunHighFade = 1.0 - smoothstep(0.50, 0.60, sunDir.y);
  return mix(1.0, vis, distFade * sunHighFade);
}

// 8방위 지평선 천공 차폐 (단일 600m 링, 지구 곡률 차감 + 매크로 법선 코사인 가중)
fn sampleSkyHorizonOcc(groundXZ: vec2<f32>, elevM: f32, nMacro: vec3<f32>, distM: f32, paveAny: f32) -> f32 {
  if (distM > 6000.0 || paveAny >= 0.50) {
    return 1.0;
  }
  let r: f32 = 600.0;
  let curvDrop = (r * r) / (2.0 * EARTH_RADIUS_M);
  var occSum: f32 = 0.0;
  var wSum: f32 = 0.0;
  for (var k: i32 = 0; k < 8; k = k + 1) {
    let phi = f32(k) * 0.78539816;
    let dir = vec2<f32>(cos(phi), sin(phi));
    let hDiff = sampleDemElevM(groundXZ + dir * r) - curvDrop - elevM;
    let posH = max(hDiff, 0.0);
    let sinAlpha = posH / sqrt(max(posH * posH + r * r, 1.0));
    let w = max(0.0, dot(nMacro.xz, dir)) * 0.5 + 0.5;
    occSum = occSum + sinAlpha * w;
    wSum = wSum + w;
  }
  let rawOcc = clamp(1.0 - occSum / max(wSum, 1e-4), 0.38, 1.0);
  let distFade = 1.0 - smoothstep(4500.0, 6000.0, distM);
  let paveFade = 1.0 - smoothstep(0.25, 0.50, paveAny);
  return mix(1.0, rawOcc, distFade * paveFade);
}

// 그 자리의 해(구름 그림자 전) · 하늘빛(구름에 덮인 만큼 색이 빠지고 줄어듦) · 직사광 몫
fn computeBrunetonLightingBase(worldPos: vec3<f32>, elevM: f32) -> LightingPair {
  let botR = atm.radiiAndMieG.x;
  let elevKm = max(elevM * 0.001, 0.002);
  let r = clampRadius(atm, botR + elevKm);
  let sunDir = normalize(world.sun.xyz);
  let muS = clampCosine(sunDir.y);

  let sunTrans = getTransmittanceToSun(atm, transmittanceTex, linearSamp, r, muS);
  let hazeSun = hazeSunOnGround(elevKm, sunDir.y);
  let sunTop = atm.solarAndRadius.xyz * sunTrans * atm.sunRadToLum.xyz;
  var sunIrr = sunTop * hazeSun.direct;
  var skyIrr = sampleIrradiance2D(atm, irradianceTex, linearSamp, r, muS) * atm.skyRadToLum.xyz;
  // 연무 · 안개가 흩어 아래로 돌려준 햇빛 — 구름 밑에서는 구름이 막은 만큼 줄어야 하므로 하늘빛과 따로 셈
  var sunDiffuse = sunTop * hazeSun.diffuse * max(muS, 0.0);
  if (world.hazeF.x > 0.0) {
    let f = volFogFlux(elevKm, sunDir.y, 1.0, sunIrr, sunDiffuse);
    skyIrr = volFogFlux(elevKm, sunDir.y, 1.0, vec3<f32>(0.0), skyIrr).fluxD;
    sunDiffuse = f.fluxD;
    sunIrr *= f.dirT;
  }

  // 야간 달빛 + 별빛/대기광 + 도심 광공해 바운스 (WebGL2 STARLIGHT_SKY_COLOR 색비 정합)
  let nightW = 1.0 - smoothstep(${NIGHT_W[0].toFixed(2)}, ${NIGHT_W[1].toFixed(2)}, world.sun.w);
  let moonUp = smoothstep(-0.02, 0.12, world.moon.y) * world.moon.w;
  let cityGlowW = clamp(world.building.y, 0.0, 1.0);
  let starAmb = vec3<f32>(0.0085, 0.0098, 0.0128);
  let moonAmb = vec3<f32>(0.0120, 0.0138, 0.0170) * moonUp;
  let cityAmb = vec3<f32>(0.0120, 0.0090, 0.0062) * cityGlowW;
  let nightAmbient = (starAmb + moonAmb + cityAmb) * nightW;

  var out: LightingPair;
  out.sunIrr = sunIrr;
  out.air = regionalAirAt(worldPos);
  out.cloudT = sampleCloudShadow(worldPos, 1.0 - out.air.x);
  out.skyIrr = cloudGroundSky(skyIrr, 1.0 - out.cloudT, out.air.x) * cloudGroundSkyMul(out.cloudT) + nightAmbient
    + sunDiffuse * (1.0 - out.air.x)
    // 구름을 뚫고 퍼져 내려온 햇빛
    + sunIrr * (max(muS, 0.0) * ${TERRAIN_LOOK.cloudFill.toFixed(3)} * cloudGroundFillMul(out.cloudT));
  return out;
}

// 직사광에 구름 그림자까지 곱한 값
fn computeBrunetonLighting(worldPos: vec3<f32>, elevM: f32) -> LightingPair {
  var out = computeBrunetonLightingBase(worldPos, elevM);
  out.sunIrr *= out.cloudT;
  return out;
}

struct AerialAtmResult {
  trans: vec3<f32>,
  inScat: vec3<f32>,
};

fn computeHorizonStableAerial(eyeAltKm: f32, rd: vec3<f32>, sunDir: vec3<f32>, dKm: f32) -> AerialAtmResult {
  let botR = atm.radiiAndMieG.x;
  let liftKm = max(0.0, 0.05 - eyeAltKm);
  let r0 = clampRadius(atm, botR + eyeAltKm + liftKm);
  let mu = clampCosine(rd.y);
  let muS0 = clampCosine(sunDir.y);
  let nu = clampCosine(dot(rd, sunDir));
  let hitsGround = rayIntersectsGround(atm, r0, mu);
  let ratio = botR / max(r0, botR);
  let muHoriz = -sqrt(max(1.0 - ratio * ratio, 0.0));
  let w = smoothstep(0.06, 0.12, abs(mu - muHoriz));

  let pR = rayleighPhase(nu);
  let pM = miePhase(atm.radiiAndMieG.z, nu);

  var tLut = vec3<f32>(1.0);
  var lLut = vec3<f32>(0.0);
  if (w > 0.0) {
    tLut = getTransmittanceSegment(atm, transmittanceTex, linearSamp, r0, mu, dKm, hitsGround);
    let rP = clampRadius(atm, sqrt(dKm * dKm + 2.0 * r0 * mu * dKm + r0 * r0));
    let muP = clampCosine((r0 * mu + dKm) / max(rP, botR));
    let muSP = clampCosine((r0 * muS0 + dKm * nu) / max(rP, botR));
    let scat0 = sampleScattering3D(atm, scatteringTex, linearSamp, r0, mu, muS0, nu, hitsGround);
    let mie0 = sampleScattering3D(atm, singleMieTex, linearSamp, r0, mu, muS0, nu, hitsGround);
    let scatP = sampleScattering3D(atm, scatteringTex, linearSamp, rP, muP, muSP, nu, hitsGround);
    let mieP = sampleScattering3D(atm, singleMieTex, linearSamp, rP, muP, muSP, nu, hitsGround);
    let dScat = max(scat0 - tLut * scatP, vec3<f32>(0.0));
    let dMie = max(mie0 - tLut * mieP, vec3<f32>(0.0)) * smoothstep(0.0, 0.01, muS0);
    lLut = (dScat * pR + dMie * pM) * atm.skyRadToLum.xyz;
  }

  var out: AerialAtmResult;
  if (w >= 1.0 || dKm < 1e-4) {
    out.trans = tLut;
    out.inScat = clampSpectralRadiance(lLut, muS0);
    return out;
  }

  let dt = dKm * 0.125;
  var T = vec3<f32>(1.0);
  var L = vec3<f32>(0.0);
  let diffK = (vec3<f32>(1.0) + atm.groundAlbedo.xyz) * 0.07957747;
  let rSpec = select(vec3<f32>(1.0), vec3<f32>(1.65, 0.965, 0.875), atm.skyRadToLum.w > 0.5);
  let sunScale = atm.solarAndRadius.xyz * atm.sunRadToLum.xyz;

  for (var i: i32 = 0; i < 8; i++) {
    let t = (f32(i) + 0.5) * dt;
    let rRaw = sqrt(t * t + 2.0 * r0 * mu * t + r0 * r0);
    let r = clampRadius(atm, rRaw);
    let h = max(rRaw - botR - liftKm, 0.0);
    let dR = getRayleighDensity(atm, h);
    let dM = getMieDensity(atm, h);
    let dO = getOzoneDensity(atm, h);
    let sR = atm.rayleigh.xyz * rSpec * dR;
    let sM = atm.mieScat.xyz * dM;
    let ext = sR + atm.mieExt.xyz * dM + atm.absorptionExt.xyz * dO;
    let tSeg = exp(-ext * dt);
    let muS = clampCosine((r0 * muS0 + t * nu) / max(rRaw, botR));
    let tSun = getTransmittanceToSun(atm, transmittanceTex, linearSamp, r, muS);
    let eIrr = sampleIrradiance2D(atm, irradianceTex, linearSamp, r, muS) * atm.skyRadToLum.xyz;
    let J = sunScale * tSun * (sR * pR + sM * pM) + (sR + sM) * eIrr * diffK;
    L += T * J * (vec3<f32>(1.0) - tSeg) / max(ext, vec3<f32>(1e-7));
    T *= tSeg;
  }

  let muHor = max(mu, max(muHoriz + 0.003, 0.008));
  let scatHor = sampleScattering3D(atm, scatteringTex, linearSamp, r0, muHor, muS0, nu, false);
  let mieHor = sampleScattering3D(atm, singleMieTex, linearSamp, r0, muHor, muS0, nu, false);
  let lHor = (scatHor * pR + mieHor * pM) * atm.skyRadToLum.xyz;
  L = min(L, lHor * (vec3<f32>(1.0) - T));

  out.trans = mix(T, tLut, w);
  out.inScat = clampSpectralRadiance(mix(L, lLut, w), muS0);
  return out;
}

fn applyAerialPerspective(surfaceRad: vec3<f32>, worldPos: vec3<f32>) -> vec3<f32> {
  let toSurf = worldPos - world.eye.xyz;
  let distM = length(toSurf);
  let dKm = distM * 0.001;
  if (dKm < 0.0005) {
    return surfaceRad;
  }

  let rd = toSurf / max(distM, 1e-4);
  let sunDir = normalize(world.sun.xyz);
  let botR = atm.radiiAndMieG.x;
  let eyeAltKm = max(world.eye.w, 0.002);
  let r0 = clampRadius(atm, botR + eyeAltKm);
  let muS = clampCosine(sunDir.y);
  let nu = clampCosine(dot(rd, sunDir));

  let aerial = computeHorizonStableAerial(eyeAltKm, rd, sunDir, dKm);
  let trans = aerial.trans;
  // 구름 그늘 아래 공기는 층을 지난 확산광만 받음
  let air = regionalAir(rd, 0.0, min(dKm, 200.0));
  let shade = air.x;
  let atmInScat = aerial.inScat * mix(1.0, air.y, shade);

  // 시정·미세먼지(파장 의존)와 물방울 안개(파장 중립)를 분리해 고도 감쇠 적분
  let fogExtKm = max(world.haze.y, 0.0);
  let h0 = max(world.eye.w, 0.0);
  let h1 = max(worldPos.y * 0.001, 0.0);

  var tauFog: f32 = 0.0;
  if (fogExtKm > 0.01) {
    tauFog = fogExtKm * dKm * fogLayerAvg(h0, h1, world.haze.z);
  }
  let haze = airHaze(rd, sunDir, r0, h0, vec3<f32>(hazePathMass(h0, h1, dKm), tauFog), air, hazeNightE(world.sun.w, world.moon.y, world.moon.w), 0.0);

  // 밤에는 대기 표가 0 이라 공기빛을 조금 남김
  let nightW = 1.0 - smoothstep(${NIGHT_W[0].toFixed(2)}, ${NIGHT_W[1].toFixed(2)}, world.sun.w);
  let nightTerm = vec3<f32>(0.00022, 0.00032, 0.00052) * nightW * (vec3<f32>(1.0) - trans);
  return (surfaceRad * trans + atmInScat + nightTerm) * haze.trans + haze.light;
}
`;
