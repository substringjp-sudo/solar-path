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

fn hazeSoftplus(x: f32) -> f32 {
  return max(x, 0.0) + log(1.0 + exp(-abs(x)));
}

fn expLayerAvg(h0: f32, h1: f32, scaleH: f32) -> f32 {
  let dh = h1 - h0;
  if (abs(dh) <= 0.005) {
    return exp(-0.5 * (h0 + h1) / scaleH);
  }
  return clamp((exp(-h0 / scaleH) - exp(-h1 / scaleH)) / (dh / scaleH), 0.0, 1.0);
}

fn fogLayerColAbove(zKm: f32, topKm: f32, softKm: f32) -> f32 {
  return softKm * hazeSoftplus((topKm - zKm) / softKm);
}

fn fogLayerAvg(h0: f32, h1: f32, topKm: f32) -> f32 {
  let softKm = max(0.15 * topKm, 0.02);
  let dh = h1 - h0;
  if (abs(dh) <= 0.002) {
    let u = clamp((0.5 * (h0 + h1) - topKm) / softKm, -20.0, 20.0);
    return 1.0 / (1.0 + exp(u));
  }
  let c0 = fogLayerColAbove(h0, topKm, softKm);
  let c1 = fogLayerColAbove(h1, topKm, softKm);
  return clamp((c0 - c1) / dh, 0.0, 1.0);
}

// 경계층 에어로졸·물방울 안개 층을 통과하는 태양 직달광 투과율 (Chapman 근사 대기질량)
fn computeSolarHazeTrans(altKm: f32, sunY: f32) -> vec3<f32> {
  let betaMie = max(world.haze.x, 0.02);
  let fogExtKm = max(world.haze.y, 0.0);
  let zKm = max(altKm, 0.0);
  let aeroScaleH = select(max(world.haze.z * 0.65, 0.40), 0.95, fogExtKm > 0.01);
  let aeroExtKm = max(0.0, betaMie - 0.015) * 1.35 + 0.035;
  let tauAeroVert = aeroExtKm * aeroScaleH * exp(-zKm / aeroScaleH);

  let rawSinS = max(sunY, 0.0);
  let mSun = 1.0 / (rawSinS + 0.055 * exp(-16.0 * rawSinS));

  // 에어로졸은 파장 의존 감쇠, 물방울 안개(fogExtKm)는 파장 중립 + δ-스케일링(1 - g^2 = 0.2604)
  let tauAeroSun = vec3<f32>(0.88, 1.0, 1.18) * (tauAeroVert * 0.68 * mSun);
  var tauFogSun: f32 = 0.0;
  if (fogExtKm > 0.01) {
    let fogTopKm = max(world.haze.z, 0.08);
    let fogSoftKm = max(0.15 * fogTopKm, 0.02);
    let tauFogAbove = fogExtKm * fogLayerColAbove(zKm, fogTopKm, fogSoftKm);
    tauFogSun = 0.2604 * tauFogAbove * mSun;
  }
  return exp(-min(tauAeroSun + vec3<f32>(tauFogSun), vec3<f32>(40.0)));
}

fn cloudShadowHash21(p: vec2<f32>) -> f32 {
  var q = fract(p * vec2<f32>(123.34, 456.21));
  q += dot(q, q + 45.32);
  return fract(q.x * q.y);
}

fn cloudShadowNoise2(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = cloudShadowHash21(i);
  let b = cloudShadowHash21(i + vec2<f32>(1.0, 0.0));
  let c = cloudShadowHash21(i + vec2<f32>(0.0, 1.0));
  let d = cloudShadowHash21(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// 월드 공간 구름→지표/수면/건물 투영 그림자 투과율 (공간 평균은 cloudSunTrans에 정합)
fn sampleCloudShadow(worldPos: vec3<f32>, sunDir: vec3<f32>, cloudSunTrans: f32, timeSec: f32) -> f32 {
  let cTrans = clamp(cloudSunTrans, 0.12, 1.0);
  if (cTrans >= 0.98) {
    return 1.0;
  }
  if (cTrans <= 0.12) {
    return cTrans;
  }

  let cloudDeckM = 2400.0;
  let dh = max(cloudDeckM - worldPos.y, 120.0);
  let horizLen = length(sunDir.xz);
  let sunHorizDir = select(vec2<f32>(1.0, 0.0), sunDir.xz / max(horizLen, 1e-4), horizLen > 1e-4);
  let projM = min(dh * horizLen / max(sunDir.y, 0.04), 18000.0);
  let cloudXZ = worldPos.xz + sunHorizDir * projM;

  let driftXZ = vec2<f32>(timeSec * 14.0, timeSec * 5.5);
  let p1 = (cloudXZ + driftXZ) * (1.0 / 1450.0);
  let p2 = vec2<f32>(p1.x * 0.8 - p1.y * 0.6, p1.x * 0.6 + p1.y * 0.8) * 2.25 + vec2<f32>(11.7, 5.3);
  let n = cloudShadowNoise2(p1) * 0.68 + cloudShadowNoise2(p2) * 0.32;

  let u = smoothstep(0.18, 0.82, n);
  let shadowFloor = mix(0.16, 0.78, smoothstep(0.86, 0.98, cTrans));
  let pSun = clamp((cTrans - shadowFloor) / max(1.0 - shadowFloor, 1e-4), 0.0, 1.0);
  let thresh = 1.0 - pSun;
  let halfW = max(min(0.16, min(thresh, 1.0 - thresh)), 0.005);
  let sunGap = smoothstep(thresh - halfW, thresh + halfW, u);
  let rawShadow = mix(shadowFloor, 1.0, sunGap);

  let contrastFade = smoothstep(0.14, 0.24, cTrans) * (1.0 - smoothstep(0.93, 0.98, cTrans));
  let localShadow = mix(cTrans, rawShadow, contrastFade);

  let camDistM = length(worldPos - world.eye.xyz);
  let distFade = 1.0 - smoothstep(15000.0, 45000.0, camDistM);
  return mix(cTrans, localShadow, distFade);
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

fn computeBrunetonLightingBase(elevM: f32) -> LightingPair {
  let botR = atm.radiiAndMieG.x;
  let elevKm = max(elevM * 0.001, 0.002);
  let r = clampRadius(atm, botR + elevKm);
  let sunDir = normalize(world.sun.xyz);
  let muS = clampCosine(sunDir.y);

  let sunTrans = getTransmittanceToSun(atm, transmittanceTex, linearSamp, r, muS);
  let solarHazeTrans = computeSolarHazeTrans(elevKm, sunDir.y);
  let sunIrr = atm.solarAndRadius.xyz * sunTrans * solarHazeTrans * atm.sunRadToLum.xyz;
  let skyIrr = sampleIrradiance2D(atm, irradianceTex, linearSamp, r, muS) * atm.skyRadToLum.xyz;

  // 야간 달빛 + 별빛/대기광 + 도심 광공해 바운스 (ACES + 노출 48.0 기준 실루엣·도심 가시성 확보)
  let nightW = 1.0 - smoothstep(-0.18, 0.04, world.sun.w);
  let moonUp = smoothstep(-0.02, 0.12, world.moon.y) * world.moon.w;
  let cityGlowW = clamp(world.building.y, 0.0, 1.0);
  let starAmb = vec3<f32>(0.0065, 0.0090, 0.0145);
  let moonAmb = vec3<f32>(0.0095, 0.0130, 0.0205) * moonUp;
  let cityAmb = vec3<f32>(0.0120, 0.0090, 0.0062) * cityGlowW;
  let nightAmbient = (starAmb + moonAmb + cityAmb) * nightW;

  var out: LightingPair;
  out.sunIrr = sunIrr;
  out.skyIrr = skyIrr + nightAmbient;
  return out;
}

fn computeBrunetonLighting(elevM: f32) -> LightingPair {
  var out = computeBrunetonLightingBase(elevM);
  out.sunIrr *= clamp(world.building.z, 0.12, 1.0);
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
  let rSpec = select(vec3<f32>(1.0), vec3<f32>(1.65, 0.965, 0.875), atm.skyRadToLum.x < 0.01);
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
  if (dKm < 0.008) {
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
  let atmInScat = aerial.inScat;

  // 시정·미세먼지(파장 의존)와 물방울 안개(파장 중립)를 분리해 고도 감쇠 적분
  let betaMie = max(world.haze.x, 0.02);
  let fogExtKm = max(world.haze.y, 0.0);
  let h0 = max(world.eye.w, 0.0);
  let h1 = max(worldPos.y * 0.001, 0.0);

  let aeroScaleH = select(max(world.haze.z * 0.65, 0.40), 0.95, fogExtKm > 0.01);
  let aeroHeightAvg = clamp(expLayerAvg(h0, h1, aeroScaleH), 0.08, 1.0);
  let aeroExtKm = max(0.0, betaMie - 0.015) * 1.35 + 0.035;
  let tauAero = max(0.0, aeroExtKm * dKm * aeroHeightAvg);

  var tauFog: f32 = 0.0;
  var tauFogVert: f32 = 0.0;
  if (fogExtKm > 0.01) {
    let fogTopKm = max(world.haze.z, 0.08);
    let fogHeightAvg = fogLayerAvg(h0, h1, fogTopKm);
    tauFog = max(0.0, fogExtKm * dKm * fogHeightAvg);
    tauFogVert = fogExtKm * fogLayerColAbove(0.0, fogTopKm, max(0.15 * fogTopKm, 0.02));
  }

  let aeroTrans = exp(-vec3<f32>(0.88, 1.0, 1.18) * tauAero);
  let fogTrans = exp(-tauFog);

  // 경계층 연무·안개 산란: 태양광 경로 감쇠 + 지형/건물 전방 피크 억제(WebGL hDirScaleBg=0 정합)
  let sunTrans = getTransmittanceToSun(atm, transmittanceTex, linearSamp, r0, muS);
  let solarHazeTrans = computeSolarHazeTrans(h0, sunDir.y);
  let cloudSunTrans = clamp(world.building.z, 0.18, 1.0);
  let sunIrr = atm.solarAndRadius.xyz * sunTrans * solarHazeTrans * atm.sunRadToLum.xyz * cloudSunTrans * smoothstep(-0.04, 0.06, sunDir.y);
  let skyIrr = sampleIrradiance2D(atm, irradianceTex, linearSamp, r0, muS) * atm.skyRadToLum.xyz;

  let thickFogW = clamp(1.0 - exp(-tauFog * 0.85), 0.0, 1.0);
  let isoPhase = 1.0 / (4.0 * PI);
  let broadPhase = min(miePhase(0.46, nu), mix(0.11, isoPhase, thickFogW));
  let twoStreamDamp = 1.0 / (1.0 + 0.105 * tauFogVert);
  let skyScatter = skyIrr * (0.28 * twoStreamDamp);
  let hazeScatCol = (sunIrr * (0.04 + 0.30 * broadPhase) + skyScatter) * (1.0 / PI);

  let excessAeroTau = max(0.0, betaMie - 0.04) * 1.35 * dKm * aeroHeightAvg;
  let aeroBlend = clamp(1.0 - exp(-excessAeroTau * 0.95), 0.0, 0.78);
  let fogBlend = clamp(1.0 - exp(-tauFog * 1.25), 0.0, 0.98);

  // 야간 안개/공중원근 바닥광
  let nightW = 1.0 - smoothstep(-0.18, 0.02, world.sun.w);
  let nightFog = vec3<f32>(0.00022, 0.00032, 0.00052) * (1.0 + min(fogExtKm, 5.0) * 0.85) * nightW;

  let hazeTrans = clamp(aeroTrans * fogTrans, vec3<f32>(0.0), vec3<f32>(1.0));
  let totalTrans = clamp(trans * hazeTrans, vec3<f32>(0.0), vec3<f32>(1.0));
  let atmUnit = atmInScat / max(vec3<f32>(1.0) - trans, vec3<f32>(1e-3));
  let hazeColW = max(aeroBlend, fogBlend);
  let hazeCol = mix(atmUnit, hazeScatCol, hazeColW);
  let nightTerm = nightFog * clamp(vec3<f32>(1.0) - totalTrans, vec3<f32>(0.0), vec3<f32>(0.98));
  return surfaceRad * totalTrans + atmInScat * hazeTrans + hazeCol * (vec3<f32>(1.0) - hazeTrans) + nightTerm;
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
  let dayExp = mix(5.2, 2.2, smoothstep(0.0, 0.28, world.sun.w));
  let baseExposure = mix(34.0, dayExp, smoothstep(-0.16, -0.02, world.sun.w));
  let finalExposure = baseExposure * max(world.render.y, 0.05);
  let mapped = acesToneMapWorld(radiance * finalExposure);
  return pow(mapped, vec3<f32>(1.0 / 2.2));
}
`;
