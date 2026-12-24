/**
 * worldCommon.wgsl.ts — Phase 2+ 지형·바다·하천·도로·건물·원거리 도시 공용 WGSL 구조체, 투영,
 * Terrarium DEM 디코더, MVT 도시/도로/수계 샘플러, Bruneton 물리 조명·경계층 연무·공중 원근 유틸리티.
 *
 * 씬 좌표 규약 (ForeScape 표준):
 *   +X = 동(East, m), +Y = 천정(Up, m), +Z = 남(South, m, -Z = 북)
 * 깊이 규약:
 *   Reverse-Z (near = 1.0, far → 0.0, depthCompare = 'greater') — 1.5m 근거리 건물부터 65km 원거리 산까지 Z-파이팅 방지.
 */
import { BRUNETON_COMMON_WGSL } from './brunetonCommon.wgsl';

export const WORLD_COMMON_WGSL = /* wgsl */ `
${BRUNETON_COMMON_WGSL}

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
  // x: seaMaskValid (0/1), y: exposureScale, z: timeSec, w: highQuality (0/1)
  render: vec4<f32>,
  // x: nightWindowRate, y: nightWindowGlow, z: cloudSunTrans (0.18..1.0), w: 화면 배율(dpr)
  building: vec4<f32>,
  // x: betaMie (에어로졸 혼탁도), y: fogExtKm (경계층 안개·연무 소멸계수 1/km), z: hazeTopKm (경계층 높이 km), w: 화면 높이(px)
  haze: vec4<f32>,
  // x: urbanHalfM, y: urbanValid (0/1), z: paveHalfM, w: paveValid (0/1)
  urbanMeta: vec4<f32>,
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

const EARTH_RADIUS_M: f32 = 6360000.0;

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
  sunIrr: vec3<f32>,
  skyIrr: vec3<f32>,
};

fn computeBrunetonLighting(elevM: f32) -> LightingPair {
  let botR = atm.radiiAndMieG.x;
  let r = clampRadius(atm, botR + max(elevM * 0.001, 0.002));
  let sunDir = normalize(world.sun.xyz);
  let muS = clampCosine(sunDir.y);

  let sunTrans = getTransmittanceToSun(atm, transmittanceTex, linearSamp, r, muS);
  let cloudSunTrans = clamp(world.building.z, 0.12, 1.0);
  let sunIrr = atm.solarAndRadius.xyz * sunTrans * atm.sunRadToLum.xyz * cloudSunTrans;
  let skyIrr = sampleIrradiance2D(atm, irradianceTex, linearSamp, r, muS) * atm.skyRadToLum.xyz;

  // 야간 달빛 + 대기광 바닥 조도 (해가 진 뒤 지형·건물 실루엣 유지)
  let nightW = 1.0 - smoothstep(-0.18, 0.04, world.sun.w);
  let moonUp = smoothstep(-0.02, 0.12, world.moon.y) * world.moon.w;
  let nightAmbient = (vec3<f32>(0.00055, 0.00075, 0.0012) * moonUp + vec3<f32>(0.00022, 0.00030, 0.00048)) * nightW;

  var out: LightingPair;
  out.sunIrr = sunIrr;
  out.skyIrr = skyIrr + nightAmbient;
  return out;
}

fn applyAerialPerspective(surfaceRad: vec3<f32>, worldPos: vec3<f32>) -> vec3<f32> {
  let toSurf = worldPos - world.eye.xyz;
  let distM = length(toSurf);
  let dKm = distM * 0.001;
  if (dKm < 0.008) {
    return surfaceRad;
  }

  let rd = toSurf / max(distM, 1e-4);
  let sunDir = normalize(world.sun.xyz);
  let botR = atm.radiiAndMieG.x;
  let r0 = clampRadius(atm, botR + max(world.eye.w, 0.002));
  let mu = clampCosine(rd.y);
  let muS = clampCosine(sunDir.y);
  let nu = clampCosine(dot(rd, sunDir));
  let hitsGround = rayIntersectsGround(atm, r0, mu);

  let trans = getTransmittanceSegment(atm, transmittanceTex, linearSamp, r0, mu, dKm, hitsGround);

  // 시정·미세먼지·습도 기반 경계층 연무 광학 두께(고도 감쇠 적분)
  let betaMie = max(world.haze.x, 0.02);
  let fogExtKm = max(world.haze.y, 0.0);
  let scaleH = max(world.haze.z * 0.65, 0.40);
  let h0 = max(world.eye.w, 0.0);
  let h1 = max(worldPos.y * 0.001, 0.0);
  let dh = h1 - h0;
  let heightAvg = select(
    exp(-h0 / scaleH),
    (exp(-h0 / scaleH) - exp(-h1 / scaleH)) / max(abs(dh) / scaleH, 1e-4) * select(1.0, -1.0, dh < 0.0),
    abs(dh) > 0.005,
  );
  let extKm = fogExtKm + max(0.0, betaMie - 0.015) * 1.35 + 0.035;
  let tauHaze = max(0.0, extKm * dKm * clamp(heightAvg, 0.08, 1.0));
  // 파장별 미세먼지/레일리 감쇠 (단파장일수록 약간 더 빨리 산란)
  let hazeTrans = exp(-vec3<f32>(0.88, 1.0, 1.18) * tauHaze);
  let totalTrans = clamp(trans * hazeTrans, vec3<f32>(0.0), vec3<f32>(1.0));

  // 관측자 시선 방향의 대기 산란광 + 태양 전방 Mie 연무 글로우
  let scat = sampleScattering3D(atm, scatteringTex, linearSamp, r0, max(mu, 0.002), muS, nu, false);
  let singleMie = sampleScattering3D(atm, singleMieTex, linearSamp, r0, max(mu, 0.002), muS, nu, false);
  var inScat = (scat * rayleighPhase(nu) + singleMie * miePhase(atm.radiiAndMieG.z, nu)) * atm.skyRadToLum.xyz;

  // 경계층 연무에 태양광이 전방 산란되며 생기는 따뜻한/뽀얀 대기 베일
  let sunTrans = getTransmittanceToSun(atm, transmittanceTex, linearSamp, r0, muS);
  let cloudSunTrans = clamp(world.building.z, 0.18, 1.0);
  let sunIrr = atm.solarAndRadius.xyz * sunTrans * atm.sunRadToLum.xyz * cloudSunTrans * smoothstep(-0.04, 0.06, sunDir.y);
  let skyIrr = sampleIrradiance2D(atm, irradianceTex, linearSamp, r0, muS) * atm.skyRadToLum.xyz;
  let mieForward = miePhase(0.74, nu);
  let hazeScatCol = (sunIrr * (0.045 + 0.36 * mieForward) + skyIrr * 0.24) * (1.0 / PI);
  let fogBlend = clamp(1.0 - exp(-tauHaze * 1.15), 0.0, 0.85);
  inScat = mix(inScat, max(inScat * 0.72 + hazeScatCol * 0.65, hazeScatCol * 0.55), fogBlend);

  // 야간 안개/공중원근 바닥광
  let nightW = 1.0 - smoothstep(-0.18, 0.02, world.sun.w);
  let nightFog = vec3<f32>(0.00022, 0.00032, 0.00052) * (1.0 + fogExtKm * 1.4) * nightW;
  inScat += nightFog;

  let mixW = clamp(vec3<f32>(1.0) - totalTrans, vec3<f32>(0.0), vec3<f32>(0.97));
  return surfaceRad * totalTrans + inScat * mixW;
}

fn acesToneMapWorld(x: vec3<f32>) -> vec3<f32> {
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn tonemapToSrgb(radiance: vec3<f32>) -> vec3<f32> {
  let dayExposure = mix(38.0, 2.2, smoothstep(-0.14, 0.18, world.sun.w));
  let finalExposure = dayExposure * max(world.render.y, 0.05);
  let mapped = acesToneMapWorld(radiance * finalExposure);
  return pow(mapped, vec3<f32>(1.0 / 2.2));
}
`;
