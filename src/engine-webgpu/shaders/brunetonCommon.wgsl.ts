/**
 * brunetonCommon.wgsl.ts — Bruneton (2017) 대기 산란 WGSL 공통 상수·매핑·조회 함수.
 *
 * ForeScape의 `src/engine/atmosphere/brunetonShaders.ts` 및 `atmosphereParameters.ts`와
 * 동일한 물리 단위(km)·LUT 차원(256×64 / 256×128×32 / 64×16)을 사용합니다.
 */

export const BRUNETON_COMMON_WGSL = /* wgsl */ `
const PI: f32 = 3.14159265358979323846;

const TRANSMITTANCE_W: i32 = 256;
const TRANSMITTANCE_H: i32 = 64;
const SCATTERING_R_SIZE: i32 = 32;
const SCATTERING_MU_SIZE: i32 = 128;
const SCATTERING_MU_S_SIZE: i32 = 32;
const SCATTERING_NU_SIZE: i32 = 8;
const IRRADIANCE_W: i32 = 64;
const IRRADIANCE_H: i32 = 16;

// 16바이트 정렬 uniform (총 192 bytes = 12 x vec4<f32>)
struct AtmosphereParams {
  // xyz: solar_irradiance, w: sun_angular_radius
  solarAndRadius: vec4<f32>,
  // x: bottom_radius, y: top_radius, z: mie_phase_g, w: mu_s_min
  radiiAndMieG: vec4<f32>,
  // xyz: rayleigh_scattering, w: rayleigh_exp_scale (-1/8)
  rayleigh: vec4<f32>,
  // xyz: mie_scattering, w: mie_exp_scale (-1/1.2)
  mieScat: vec4<f32>,
  // xyz: mie_extinction, w: ozone_width (25.0)
  mieExt: vec4<f32>,
  // xyz: absorption_extinction (ozone), w: unused
  absorptionExt: vec4<f32>,
  // x: layer0 linear (1/15), y: layer0 const (-2/3), z: layer1 linear (-1/15), w: layer1 const (8/3)
  ozoneProfile: vec4<f32>,
  // xyz: ground_albedo, w: unused
  groundAlbedo: vec4<f32>,
  // xyz: sun_radiance_to_relative_luminance, w: unused
  sunRadToLum: vec4<f32>,
  // xyz: sky_radiance_to_relative_luminance, w: 1 = 15파장 분광 표
  skyRadToLum: vec4<f32>,
};

fn clampCosine(mu: f32) -> f32 {
  return clamp(mu, -1.0, 1.0);
}

fn clampDistance(d: f32) -> f32 {
  return max(d, 0.0);
}

fn clampRadius(atm: AtmosphereParams, r: f32) -> f32 {
  return clamp(r, atm.radiiAndMieG.x, atm.radiiAndMieG.y);
}

fn safeSqrt(a: f32) -> f32 {
  return sqrt(max(a, 0.0));
}

fn distanceToTopAtmosphereBoundary(atm: AtmosphereParams, r: f32, mu: f32) -> f32 {
  let topR = atm.radiiAndMieG.y;
  let disc = r * r * (mu * mu - 1.0) + topR * topR;
  return clampDistance(-r * mu + safeSqrt(disc));
}

fn distanceToBottomAtmosphereBoundary(atm: AtmosphereParams, r: f32, mu: f32) -> f32 {
  let botR = atm.radiiAndMieG.x;
  let disc = r * r * (mu * mu - 1.0) + botR * botR;
  return clampDistance(-r * mu - safeSqrt(disc));
}

fn rayIntersectsGround(atm: AtmosphereParams, r: f32, mu: f32) -> bool {
  let botR = atm.radiiAndMieG.x;
  return mu < 0.0 && (r * r * (mu * mu - 1.0) + botR * botR >= 0.0);
}

fn getRayleighDensity(atm: AtmosphereParams, altitude: f32) -> f32 {
  return clamp(exp(atm.rayleigh.w * altitude), 0.0, 1.0);
}

fn getMieDensity(atm: AtmosphereParams, altitude: f32) -> f32 {
  return clamp(exp(atm.mieScat.w * altitude), 0.0, 1.0);
}

fn getOzoneDensity(atm: AtmosphereParams, altitude: f32) -> f32 {
  let w = atm.mieExt.w;
  if (altitude < w) {
    return clamp(atm.ozoneProfile.x * altitude + atm.ozoneProfile.y, 0.0, 1.0);
  }
  return clamp(atm.ozoneProfile.z * altitude + atm.ozoneProfile.w, 0.0, 1.0);
}

fn getTextureCoordFromUnitRange(x: f32, texSize: i32) -> f32 {
  let n = f32(texSize);
  return 0.5 / n + x * (1.0 - 1.0 / n);
}

fn getUnitRangeFromTextureCoord(u: f32, texSize: i32) -> f32 {
  let n = f32(texSize);
  return (u - 0.5 / n) / (1.0 - 1.0 / n);
}

fn getTransmittanceUvFromRMu(atm: AtmosphereParams, r: f32, mu: f32) -> vec2<f32> {
  let botR = atm.radiiAndMieG.x;
  let topR = atm.radiiAndMieG.y;
  let H = sqrt(topR * topR - botR * botR);
  let rho = safeSqrt(r * r - botR * botR);
  let d = distanceToTopAtmosphereBoundary(atm, r, mu);
  let dMin = topR - r;
  let dMax = rho + H;
  let xMu = (d - dMin) / max(dMax - dMin, 1e-6);
  let xR = rho / max(H, 1e-6);
  return vec2<f32>(
    getTextureCoordFromUnitRange(xMu, TRANSMITTANCE_W),
    getTextureCoordFromUnitRange(xR, TRANSMITTANCE_H),
  );
}

fn getRMuFromTransmittanceUv(atm: AtmosphereParams, uv: vec2<f32>) -> vec2<f32> {
  let botR = atm.radiiAndMieG.x;
  let topR = atm.radiiAndMieG.y;
  let xMu = getUnitRangeFromTextureCoord(uv.x, TRANSMITTANCE_W);
  let xR = getUnitRangeFromTextureCoord(uv.y, TRANSMITTANCE_H);
  let H = sqrt(topR * topR - botR * botR);
  let rho = H * xR;
  let r = sqrt(rho * rho + botR * botR);
  let dMin = topR - r;
  let dMax = rho + H;
  let d = dMin + xMu * (dMax - dMin);
  var mu: f32 = 1.0;
  if (d > 0.0) {
    mu = clampCosine((H * H - rho * rho - d * d) / (2.0 * r * d));
  }
  return vec2<f32>(r, mu);
}

fn getTransmittanceToTop(
  atm: AtmosphereParams,
  tex: texture_2d<f32>,
  samp: sampler,
  r: f32,
  mu: f32,
) -> vec3<f32> {
  let uv = getTransmittanceUvFromRMu(atm, r, mu);
  return textureSampleLevel(tex, samp, uv, 0.0).rgb;
}

fn getTransmittanceSegment(
  atm: AtmosphereParams,
  tex: texture_2d<f32>,
  samp: sampler,
  r: f32,
  mu: f32,
  d: f32,
  intersectsGround: bool,
) -> vec3<f32> {
  let rD = clampRadius(atm, sqrt(d * d + 2.0 * r * mu * d + r * r));
  let muD = clampCosine((r * mu + d) / rD);
  if (intersectsGround) {
    return min(
      getTransmittanceToTop(atm, tex, samp, rD, -muD) /
      max(getTransmittanceToTop(atm, tex, samp, r, -mu), vec3<f32>(1e-6)),
      vec3<f32>(1.0),
    );
  }
  return min(
    getTransmittanceToTop(atm, tex, samp, r, mu) /
    max(getTransmittanceToTop(atm, tex, samp, rD, muD), vec3<f32>(1e-6)),
    vec3<f32>(1.0),
  );
}

fn getTransmittanceToSun(
  atm: AtmosphereParams,
  tex: texture_2d<f32>,
  samp: sampler,
  r: f32,
  muS: f32,
) -> vec3<f32> {
  let sinThetaH = atm.radiiAndMieG.x / r;
  let cosThetaH = -sqrt(max(1.0 - sinThetaH * sinThetaH, 0.0));
  let sunAngR = atm.solarAndRadius.w;
  return getTransmittanceToTop(atm, tex, samp, r, muS) *
    smoothstep(-sinThetaH * sunAngR, sinThetaH * sunAngR, muS - cosThetaH);
}

fn rayleighPhase(nu: f32) -> f32 {
  return (3.0 / (16.0 * PI)) * (1.0 + nu * nu);
}

fn miePhase(g: f32, nu: f32) -> f32 {
  let k = (3.0 / (8.0 * PI)) * (1.0 - g * g) / (2.0 + g * g);
  return k * (1.0 + nu * nu) / pow(max(1.0 + g * g - 2.0 * g * nu, 1e-4), 1.5);
}

fn getScatteringUvwzFromRMuMuSNu(
  atm: AtmosphereParams,
  r: f32,
  mu: f32,
  muS: f32,
  nu: f32,
  intersectsGround: bool,
) -> vec4<f32> {
  let botR = atm.radiiAndMieG.x;
  let topR = atm.radiiAndMieG.y;
  let H = sqrt(topR * topR - botR * botR);
  let rho = safeSqrt(r * r - botR * botR);
  let uR = getTextureCoordFromUnitRange(rho / max(H, 1e-6), SCATTERING_R_SIZE);

  let rMu = r * mu;
  let disc = rMu * rMu - r * r + botR * botR;
  var uMu: f32;
  if (intersectsGround) {
    let d = -rMu - safeSqrt(disc);
    let dMin = r - botR;
    let dMax = rho;
    var ratio = 0.0;
    if (dMax != dMin) {
      ratio = (d - dMin) / (dMax - dMin);
    }
    uMu = 0.5 - 0.5 * getTextureCoordFromUnitRange(ratio, SCATTERING_MU_SIZE / 2);
  } else {
    let d = -rMu + safeSqrt(disc + H * H);
    let dMin = topR - r;
    let dMax = rho + H;
    uMu = 0.5 + 0.5 * getTextureCoordFromUnitRange((d - dMin) / max(dMax - dMin, 1e-6), SCATTERING_MU_SIZE / 2);
  }

  let dS = distanceToTopAtmosphereBoundary(atm, botR, muS);
  let dMinS = topR - botR;
  let dMaxS = H;
  let a = (dS - dMinS) / max(dMaxS - dMinS, 1e-6);
  let DS = distanceToTopAtmosphereBoundary(atm, botR, atm.radiiAndMieG.w);
  let A = (DS - dMinS) / max(dMaxS - dMinS, 1e-6);
  let uMuS = getTextureCoordFromUnitRange(max(1.0 - a / max(A, 1e-6), 0.0) / (1.0 + a), SCATTERING_MU_S_SIZE);
  let uNu = (nu + 1.0) * 0.5;
  return vec4<f32>(uNu, uMuS, uMu, uR);
}

struct ScatParams {
  r: f32,
  mu: f32,
  muS: f32,
  nu: f32,
  intersectsGround: bool,
};

fn getRMuMuSNuFromFragCoord(atm: AtmosphereParams, coord: vec3<f32>) -> ScatParams {
  let botR = atm.radiiAndMieG.x;
  let topR = atm.radiiAndMieG.y;
  let size = vec4<f32>(
    f32(SCATTERING_NU_SIZE - 1),
    f32(SCATTERING_MU_S_SIZE),
    f32(SCATTERING_MU_SIZE),
    f32(SCATTERING_R_SIZE),
  );
  let fragNu = floor(coord.x / f32(SCATTERING_MU_S_SIZE));
  let fragMuS = coord.x - fragNu * f32(SCATTERING_MU_S_SIZE);
  let uvwz = vec4<f32>(fragNu, fragMuS, coord.y, coord.z) / size;

  let H = sqrt(topR * topR - botR * botR);
  let rho = H * getUnitRangeFromTextureCoord(uvwz.w, SCATTERING_R_SIZE);
  let r = sqrt(rho * rho + botR * botR);

  var mu: f32;
  var intersectsGround: bool;
  if (uvwz.z < 0.5) {
    let dMin = r - botR;
    let dMax = rho;
    let d = dMin + (dMax - dMin) * getUnitRangeFromTextureCoord(1.0 - 2.0 * uvwz.z, SCATTERING_MU_SIZE / 2);
    if (d == 0.0) {
      mu = -1.0;
    } else {
      mu = clampCosine(-(rho * rho + d * d) / (2.0 * r * d));
    }
    intersectsGround = true;
  } else {
    let dMin = topR - r;
    let dMax = rho + H;
    let d = dMin + (dMax - dMin) * getUnitRangeFromTextureCoord(2.0 * uvwz.z - 1.0, SCATTERING_MU_SIZE / 2);
    if (d == 0.0) {
      mu = 1.0;
    } else {
      mu = clampCosine((H * H - rho * rho - d * d) / (2.0 * r * d));
    }
    intersectsGround = false;
  }

  let xMuS = getUnitRangeFromTextureCoord(uvwz.y, SCATTERING_MU_S_SIZE);
  let dMinS = topR - botR;
  let dMaxS = H;
  let DS = distanceToTopAtmosphereBoundary(atm, botR, atm.radiiAndMieG.w);
  let A = (DS - dMinS) / max(dMaxS - dMinS, 1e-6);
  let a = (A - xMuS * A) / (1.0 + xMuS * A);
  let dS = dMinS + min(a, A) * (dMaxS - dMinS);
  var muS: f32 = 1.0;
  if (dS > 0.0) {
    muS = clampCosine((H * H - dS * dS) / (2.0 * botR * dS));
  }
  var nu = clampCosine(uvwz.x * 2.0 - 1.0);
  let span = sqrt(max((1.0 - mu * mu) * (1.0 - muS * muS), 0.0));
  nu = clamp(nu, mu * muS - span, mu * muS + span);

  var out: ScatParams;
  out.r = r;
  out.mu = mu;
  out.muS = muS;
  out.nu = nu;
  out.intersectsGround = intersectsGround;
  return out;
}

fn clampSpectralRadiance(rad: vec3<f32>, muS: f32) -> vec3<f32> {
  var r = rad;
  let Y = max(dot(r, vec3<f32>(0.2126, 0.7152, 0.0722)), 0.0);
  let minC = min(r.r, min(r.g, r.b));
  if (minC < 0.0) {
    let t = Y / max(Y - minC, 1e-12);
    r = mix(vec3<f32>(Y), r, t);
  }
  let tw = clamp((-0.04 - muS) / 0.10, 0.0, 1.0);
  if (tw > 0.0 && Y > 1e-12) {
    let minRB = min(r.r, r.b);
    if (minRB > r.g) {
      let deficit = (minRB - r.g) / max(minRB, 1e-12);
      let pull = tw * smoothstep(0.35, 1.0, deficit) * 0.55;
      r = mix(r, vec3<f32>(Y), pull);
    }
  }
  return max(r, vec3<f32>(0.0));
}

fn sampleScattering3D(
  atm: AtmosphereParams,
  tex: texture_3d<f32>,
  samp: sampler,
  r: f32,
  mu: f32,
  muS: f32,
  nu: f32,
  intersectsGround: bool,
) -> vec3<f32> {
  let uvwz = getScatteringUvwzFromRMuMuSNu(atm, r, mu, muS, nu, intersectsGround);
  let texCoordX = uvwz.x * f32(SCATTERING_NU_SIZE - 1);
  let texX = floor(texCoordX);
  let frac = texCoordX - texX;
  let uvw0 = vec3<f32>((texX + uvwz.y) / f32(SCATTERING_NU_SIZE), uvwz.z, uvwz.w);
  let uvw1 = vec3<f32>((texX + 1.0 + uvwz.y) / f32(SCATTERING_NU_SIZE), uvwz.z, uvwz.w);
  let s0 = textureSampleLevel(tex, samp, uvw0, 0.0).rgb;
  let s1 = textureSampleLevel(tex, samp, uvw1, 0.0).rgb;
  let fade = smoothstep(atm.radiiAndMieG.w - 0.06, atm.radiiAndMieG.w, muS);
  let val = mix(s0, s1, frac) * fade;
  // 15파장 분광 LUT 런타임 조회 시(skyRadToLum.w = 1) sRGB 색역 클램프 및 박명 마젠타 보정
  if (atm.skyRadToLum.w > 0.5) {
    return clampSpectralRadiance(val, muS);
  }
  return val;
}

fn getIrradianceUvFromRMuS(atm: AtmosphereParams, r: f32, muS: f32) -> vec2<f32> {
  let botR = atm.radiiAndMieG.x;
  let topR = atm.radiiAndMieG.y;
  let xR = (r - botR) / max(topR - botR, 1e-6);
  let xMuS = muS * 0.5 + 0.5;
  return vec2<f32>(
    getTextureCoordFromUnitRange(xMuS, IRRADIANCE_W),
    getTextureCoordFromUnitRange(xR, IRRADIANCE_H),
  );
}

fn getRMuSFromIrradianceUv(atm: AtmosphereParams, uv: vec2<f32>) -> vec2<f32> {
  let botR = atm.radiiAndMieG.x;
  let topR = atm.radiiAndMieG.y;
  let xMuS = getUnitRangeFromTextureCoord(uv.x, IRRADIANCE_W);
  let xR = getUnitRangeFromTextureCoord(uv.y, IRRADIANCE_H);
  let r = botR + xR * (topR - botR);
  let muS = clampCosine(2.0 * xMuS - 1.0);
  return vec2<f32>(r, muS);
}

fn sampleIrradiance2D(
  atm: AtmosphereParams,
  tex: texture_2d<f32>,
  samp: sampler,
  r: f32,
  muS: f32,
) -> vec3<f32> {
  let uv = getIrradianceUvFromRMuS(atm, r, muS);
  return textureSampleLevel(tex, samp, uv, 0.0).rgb;
}
`;
