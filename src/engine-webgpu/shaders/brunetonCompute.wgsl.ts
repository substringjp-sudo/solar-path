/**
 * brunetonCompute.wgsl.ts — Bruneton (2017) 4차 다중 산란 LUT 사전계산 Compute Shader 모음.
 *
 * WebGL2에서는 3D 텍스처(256×128×32)를 32개 슬라이스로 쪼개고 fenceSync로 대기해야 했지만,
 * WebGPU Compute Shader에서는 3D 스토리지 텍스처(`rgba16float`) 전체를 한 번의 dispatch로 계산합니다.
 */
import { BRUNETON_COMMON_WGSL } from './brunetonCommon.wgsl';

/** 1) 투과율 LUT (256 × 64) */
export const COMPUTE_TRANSMITTANCE_WGSL = /* wgsl */ `
${BRUNETON_COMMON_WGSL}

@group(0) @binding(0) var<uniform> atm: AtmosphereParams;
@group(0) @binding(1) var outTransmittance: texture_storage_2d<rgba16float, write>;

fn computeOpticalLength(r: f32, mu: f32) -> vec3<f32> {
  let SAMPLE_COUNT: i32 = 500;
  let dx = distanceToTopAtmosphereBoundary(atm, r, mu) / f32(SAMPLE_COUNT);
  var raySum: f32 = 0.0;
  var mieSum: f32 = 0.0;
  var ozoSum: f32 = 0.0;
  let botR = atm.radiiAndMieG.x;
  for (var i: i32 = 0; i <= SAMPLE_COUNT; i = i + 1) {
    let di = f32(i) * dx;
    let ri = sqrt(di * di + 2.0 * r * mu * di + r * r);
    let alt = ri - botR;
    let w = select(1.0, 0.5, i == 0 || i == SAMPLE_COUNT);
    raySum += getRayleighDensity(atm, alt) * w * dx;
    mieSum += getMieDensity(atm, alt) * w * dx;
    ozoSum += getOzoneDensity(atm, alt) * w * dx;
  }
  return atm.rayleigh.xyz * raySum + atm.mieExt.xyz * mieSum + atm.absorptionExt.xyz * ozoSum;
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (i32(gid.x) >= TRANSMITTANCE_W || i32(gid.y) >= TRANSMITTANCE_H) { return; }
  let uv = (vec2<f32>(gid.xy) + 0.5) / vec2<f32>(f32(TRANSMITTANCE_W), f32(TRANSMITTANCE_H));
  let rMu = getRMuFromTransmittanceUv(atm, uv);
  let opticalDepth = computeOpticalLength(rMu.x, rMu.y);
  textureStore(outTransmittance, vec2<i32>(gid.xy), vec4<f32>(exp(-opticalDepth), 1.0));
}
`;

/** 2) 직달 조도 LUT (64 × 16) */
export const COMPUTE_DIRECT_IRRADIANCE_WGSL = /* wgsl */ `
${BRUNETON_COMMON_WGSL}

@group(0) @binding(0) var<uniform> atm: AtmosphereParams;
@group(0) @binding(1) var transmittanceTex: texture_2d<f32>;
@group(0) @binding(2) var linearSamp: sampler;
@group(0) @binding(3) var outIrradiance: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (i32(gid.x) >= IRRADIANCE_W || i32(gid.y) >= IRRADIANCE_H) { return; }
  let uv = (vec2<f32>(gid.xy) + 0.5) / vec2<f32>(f32(IRRADIANCE_W), f32(IRRADIANCE_H));
  let rMuS = getRMuSFromIrradianceUv(atm, uv);
  let r = rMuS.x;
  let muS = rMuS.y;
  let alphaS = atm.solarAndRadius.w;
  var avgCos: f32 = 0.0;
  if (muS > alphaS) {
    avgCos = muS;
  } else if (muS >= -alphaS) {
    avgCos = (muS + alphaS) * (muS + alphaS) / (4.0 * alphaS);
  }
  let direct = atm.solarAndRadius.xyz * getTransmittanceToTop(atm, transmittanceTex, linearSamp, r, muS) * avgCos;
  textureStore(outIrradiance, vec2<i32>(gid.xy), vec4<f32>(direct, 1.0));
}
`;

/** 3) 단일 산란 3D LUT (256 × 128 × 32) — Rayleigh와 Mie를 단일 패스로 동시 출력 */
export const COMPUTE_SINGLE_SCATTERING_WGSL = /* wgsl */ `
${BRUNETON_COMMON_WGSL}

@group(0) @binding(0) var<uniform> atm: AtmosphereParams;
@group(0) @binding(1) var transmittanceTex: texture_2d<f32>;
@group(0) @binding(2) var linearSamp: sampler;
@group(0) @binding(3) var outDeltaRayleigh: texture_storage_3d<rgba16float, write>;
@group(0) @binding(4) var outDeltaMie: texture_storage_3d<rgba16float, write>;
@group(0) @binding(5) var outScattering: texture_storage_3d<rgba16float, write>;
@group(0) @binding(6) var outSingleMie: texture_storage_3d<rgba16float, write>;

@compute @workgroup_size(8, 8, 4)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let scatW = SCATTERING_NU_SIZE * SCATTERING_MU_S_SIZE;
  if (i32(gid.x) >= scatW || i32(gid.y) >= SCATTERING_MU_SIZE || i32(gid.z) >= SCATTERING_R_SIZE) { return; }

  let p = getRMuMuSNuFromFragCoord(atm, vec3<f32>(gid) + 0.5);
  let SAMPLE_COUNT: i32 = 50;
  let distBoundary = select(
    distanceToTopAtmosphereBoundary(atm, p.r, p.mu),
    distanceToBottomAtmosphereBoundary(atm, p.r, p.mu),
    p.intersectsGround,
  );
  let dx = distBoundary / f32(SAMPLE_COUNT);
  let botR = atm.radiiAndMieG.x;

  var raySum = vec3<f32>(0.0);
  var mieSum = vec3<f32>(0.0);
  for (var i: i32 = 0; i <= SAMPLE_COUNT; i = i + 1) {
    let di = f32(i) * dx;
    let rD = clampRadius(atm, sqrt(di * di + 2.0 * p.r * p.mu * di + p.r * p.r));
    let muSD = clampCosine((p.r * p.muS + di * p.nu) / rD);
    let tr = getTransmittanceSegment(atm, transmittanceTex, linearSamp, p.r, p.mu, di, p.intersectsGround)
           * getTransmittanceToSun(atm, transmittanceTex, linearSamp, rD, muSD);
    let w = select(1.0, 0.5, i == 0 || i == SAMPLE_COUNT);
    raySum += tr * getRayleighDensity(atm, rD - botR) * w;
    mieSum += tr * getMieDensity(atm, rD - botR) * w;
  }

  let ray = raySum * dx * atm.solarAndRadius.xyz * atm.rayleigh.xyz;
  let mie = mieSum * dx * atm.solarAndRadius.xyz * atm.mieScat.xyz;
  let coord = vec3<i32>(gid);
  textureStore(outDeltaRayleigh, coord, vec4<f32>(ray, 1.0));
  textureStore(outDeltaMie, coord, vec4<f32>(mie, 1.0));
  textureStore(outScattering, coord, vec4<f32>(ray, 1.0));
  textureStore(outSingleMie, coord, vec4<f32>(mie, 1.0));
}
`;

/** 4) 다중 산란 밀도 3D LUT (256 × 128 × 32) */
export const COMPUTE_SCATTERING_DENSITY_WGSL = /* wgsl */ `
${BRUNETON_COMMON_WGSL}

struct OrderUniform {
  order: u32,
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
};

@group(0) @binding(0) var<uniform> atm: AtmosphereParams;
@group(0) @binding(1) var<uniform> ord: OrderUniform;
@group(0) @binding(2) var transmittanceTex: texture_2d<f32>;
@group(0) @binding(3) var deltaRayleighTex: texture_3d<f32>;
@group(0) @binding(4) var deltaMieTex: texture_3d<f32>;
@group(0) @binding(5) var deltaIrradianceTex: texture_2d<f32>;
@group(0) @binding(6) var linearSamp: sampler;
@group(0) @binding(7) var outScatDensity: texture_storage_3d<rgba16float, write>;

@compute @workgroup_size(8, 8, 4)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let scatW = SCATTERING_NU_SIZE * SCATTERING_MU_S_SIZE;
  if (i32(gid.x) >= scatW || i32(gid.y) >= SCATTERING_MU_SIZE || i32(gid.z) >= SCATTERING_R_SIZE) { return; }

  let p = getRMuMuSNuFromFragCoord(atm, vec3<f32>(gid) + 0.5);
  let zenith = vec3<f32>(0.0, 0.0, 1.0);
  let omega = vec3<f32>(sqrt(max(1.0 - p.mu * p.mu, 0.0)), 0.0, p.mu);
  var sunDirX: f32 = 0.0;
  if (omega.x != 0.0) {
    sunDirX = (p.nu - p.mu * p.muS) / omega.x;
  }
  let sunDirY = sqrt(max(1.0 - sunDirX * sunDirX - p.muS * p.muS, 0.0));
  let omegaS = vec3<f32>(sunDirX, sunDirY, p.muS);

  let SAMPLE_COUNT: i32 = 16;
  let dphi = PI / f32(SAMPLE_COUNT);
  let dtheta = PI / f32(SAMPLE_COUNT);
  let botR = atm.radiiAndMieG.x;
  let mieG = atm.radiiAndMieG.z;
  let rayDens = getRayleighDensity(atm, p.r - botR);
  let mieDens = getMieDensity(atm, p.r - botR);
  let isFirstOrder = (ord.order == 2u);

  var acc = vec3<f32>(0.0);
  for (var l: i32 = 0; l < SAMPLE_COUNT; l = l + 1) {
    let theta = (f32(l) + 0.5) * dtheta;
    let cosTheta = cos(theta);
    let sinTheta = sin(theta);
    let hitsGround = rayIntersectsGround(atm, p.r, cosTheta);

    var distGround: f32 = 0.0;
    var trGround = vec3<f32>(0.0);
    var albedo = vec3<f32>(0.0);
    if (hitsGround) {
      distGround = distanceToBottomAtmosphereBoundary(atm, p.r, cosTheta);
      trGround = getTransmittanceSegment(atm, transmittanceTex, linearSamp, p.r, cosTheta, distGround, true);
      albedo = atm.groundAlbedo.xyz;
    }

    for (var m: i32 = 0; m < 2 * SAMPLE_COUNT; m = m + 1) {
      let phi = (f32(m) + 0.5) * dphi;
      let omegaI = vec3<f32>(cos(phi) * sinTheta, sin(phi) * sinTheta, cosTheta);
      let domegaI = dtheta * dphi * sinTheta;
      let nu1 = dot(omegaS, omegaI);

      var incRad: vec3<f32>;
      if (isFirstOrder) {
        incRad = sampleScattering3D(atm, deltaRayleighTex, linearSamp, p.r, omegaI.z, p.muS, nu1, hitsGround) * rayleighPhase(nu1)
               + sampleScattering3D(atm, deltaMieTex, linearSamp, p.r, omegaI.z, p.muS, nu1, hitsGround) * miePhase(mieG, nu1);
      } else {
        incRad = sampleScattering3D(atm, deltaRayleighTex, linearSamp, p.r, omegaI.z, p.muS, nu1, hitsGround);
      }

      if (hitsGround) {
        let gNorm = normalize(zenith * p.r + omegaI * distGround);
        let gIrr = sampleIrradiance2D(atm, deltaIrradianceTex, linearSamp, botR, dot(gNorm, omegaS));
        incRad += trGround * albedo * (1.0 / PI) * gIrr;
      }

      let nu2 = dot(omega, omegaI);
      acc += incRad * (
        atm.rayleigh.xyz * rayDens * rayleighPhase(nu2) +
        atm.mieScat.xyz * mieDens * miePhase(mieG, nu2)
      ) * domegaI;
    }
  }

  textureStore(outScatDensity, vec3<i32>(gid), vec4<f32>(acc, 1.0));
}
`;

/** 5) 간접 조도 2D LUT (64 × 16) + 누적 */
export const COMPUTE_INDIRECT_IRRADIANCE_WGSL = /* wgsl */ `
${BRUNETON_COMMON_WGSL}

struct OrderUniform {
  order: u32,
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
};

@group(0) @binding(0) var<uniform> atm: AtmosphereParams;
@group(0) @binding(1) var<uniform> ord: OrderUniform;
@group(0) @binding(2) var deltaRayleighTex: texture_3d<f32>;
@group(0) @binding(3) var deltaMieTex: texture_3d<f32>;
@group(0) @binding(4) var prevIrradianceTex: texture_2d<f32>;
@group(0) @binding(5) var linearSamp: sampler;
@group(0) @binding(6) var outDeltaIrradiance: texture_storage_2d<rgba16float, write>;
@group(0) @binding(7) var outIrradiance: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (i32(gid.x) >= IRRADIANCE_W || i32(gid.y) >= IRRADIANCE_H) { return; }
  let uv = (vec2<f32>(gid.xy) + 0.5) / vec2<f32>(f32(IRRADIANCE_W), f32(IRRADIANCE_H));
  let rMuS = getRMuSFromIrradianceUv(atm, uv);
  let r = rMuS.x;
  let muS = rMuS.y;

  let SAMPLE_COUNT: i32 = 32;
  let dphi = PI / f32(SAMPLE_COUNT);
  let dtheta = PI / f32(SAMPLE_COUNT);
  let mieG = atm.radiiAndMieG.z;
  let isFirstOrder = (ord.order == 2u);
  let omegaS = vec3<f32>(sqrt(max(1.0 - muS * muS, 0.0)), 0.0, muS);

  var acc = vec3<f32>(0.0);
  for (var j: i32 = 0; j < SAMPLE_COUNT / 2; j = j + 1) {
    let theta = (f32(j) + 0.5) * dtheta;
    let sinTheta = sin(theta);
    let cosTheta = cos(theta);
    for (var i: i32 = 0; i < 2 * SAMPLE_COUNT; i = i + 1) {
      let phi = (f32(i) + 0.5) * dphi;
      let omega = vec3<f32>(cos(phi) * sinTheta, sin(phi) * sinTheta, cosTheta);
      let domega = dtheta * dphi * sinTheta;
      let nu = dot(omega, omegaS);
      var radI: vec3<f32>;
      if (isFirstOrder) {
        radI = sampleScattering3D(atm, deltaRayleighTex, linearSamp, r, omega.z, muS, nu, false) * rayleighPhase(nu)
             + sampleScattering3D(atm, deltaMieTex, linearSamp, r, omega.z, muS, nu, false) * miePhase(mieG, nu);
      } else {
        radI = sampleScattering3D(atm, deltaRayleighTex, linearSamp, r, omega.z, muS, nu, false);
      }
      acc += radI * omega.z * domega;
    }
  }

  let coord = vec2<i32>(gid.xy);
  let prev = select(textureLoad(prevIrradianceTex, coord, 0).rgb, vec3<f32>(0.0), isFirstOrder);
  textureStore(outDeltaIrradiance, coord, vec4<f32>(acc, 1.0));
  textureStore(outIrradiance, coord, vec4<f32>(prev + acc, 1.0));
}
`;

/** 6) 다중 산란 적분 3D LUT (256 × 128 × 32) + 누적 */
export const COMPUTE_MULTIPLE_SCATTERING_WGSL = /* wgsl */ `
${BRUNETON_COMMON_WGSL}

@group(0) @binding(0) var<uniform> atm: AtmosphereParams;
@group(0) @binding(1) var transmittanceTex: texture_2d<f32>;
@group(0) @binding(2) var scatDensityTex: texture_3d<f32>;
@group(0) @binding(3) var prevScatteringTex: texture_3d<f32>;
@group(0) @binding(4) var linearSamp: sampler;
@group(0) @binding(5) var outDeltaMultiScat: texture_storage_3d<rgba16float, write>;
@group(0) @binding(6) var outScattering: texture_storage_3d<rgba16float, write>;

@compute @workgroup_size(8, 8, 4)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let scatW = SCATTERING_NU_SIZE * SCATTERING_MU_S_SIZE;
  if (i32(gid.x) >= scatW || i32(gid.y) >= SCATTERING_MU_SIZE || i32(gid.z) >= SCATTERING_R_SIZE) { return; }

  let p = getRMuMuSNuFromFragCoord(atm, vec3<f32>(gid) + 0.5);
  let SAMPLE_COUNT: i32 = 50;
  let distBoundary = select(
    distanceToTopAtmosphereBoundary(atm, p.r, p.mu),
    distanceToBottomAtmosphereBoundary(atm, p.r, p.mu),
    p.intersectsGround,
  );
  let dx = distBoundary / f32(SAMPLE_COUNT);

  var acc = vec3<f32>(0.0);
  for (var i: i32 = 0; i <= SAMPLE_COUNT; i = i + 1) {
    let di = f32(i) * dx;
    let rI = clampRadius(atm, sqrt(di * di + 2.0 * p.r * p.mu * di + p.r * p.r));
    let muI = clampCosine((p.r * p.mu + di) / rI);
    let muSI = clampCosine((p.r * p.muS + di * p.nu) / rI);
    let radI = sampleScattering3D(atm, scatDensityTex, linearSamp, rI, muI, muSI, p.nu, p.intersectsGround)
             * getTransmittanceSegment(atm, transmittanceTex, linearSamp, p.r, p.mu, di, p.intersectsGround)
             * dx;
    let w = select(1.0, 0.5, i == 0 || i == SAMPLE_COUNT);
    acc += radI * w;
  }

  let coord = vec3<i32>(gid);
  let prev = textureLoad(prevScatteringTex, coord, 0).rgb;
  let divided = acc / max(rayleighPhase(p.nu), 1e-6);
  textureStore(outDeltaMultiScat, coord, vec4<f32>(acc, 1.0));
  textureStore(outScattering, coord, vec4<f32>(prev + divided, 1.0));
}
`;
