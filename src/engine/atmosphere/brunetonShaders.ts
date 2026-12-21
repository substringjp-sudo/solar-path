import { BRUNETON_AERIAL_CLIP_GLSL, BRUNETON_AERIAL_STABLE_GLSL, BRUNETON_SPECTRAL_CLAMP_GLSL } from './brunetonAerialClipGlsl';
/**
 * brunetonShaders.ts — 자체 구현 Bruneton (2017) 대기 산란 GLSL 셰이더 코어 및 사전계산(LUT) 셰이더 6종.
 * 외부 @takram/three-atmosphere/shaders/bruneton 없이 독립 동작합니다.
 */

export const BRUNETON_DEFINITIONS = /* glsl */ `
#ifndef PI
#define PI 3.14159265358979323846
#endif

#define Number float
#define InverseLength float
#define Area float
#define Volume float
#define NumberDensity float
#define Irradiance float
#define Radiance float
#define SpectralPower float
#define SpectralIrradiance float
#define SpectralRadiance float
#define SpectralRadianceDensity float
#define ScatteringCoefficient float
#define InverseSolidAngle float
#define LuminousIntensity float
#define Luminance float
#define Illuminance float

#define AbstractSpectrum vec3
#define DimensionlessSpectrum vec3
#define PowerSpectrum vec3
#define IrradianceSpectrum vec3
#define RadianceSpectrum vec3
#define RadianceDensitySpectrum vec3
#define ScatteringSpectrum vec3

#define Position vec3
#define Direction vec3
#define Luminance3 vec3
#define Illuminance3 vec3

#define TransmittanceTexture sampler2D
#define AbstractScatteringTexture sampler3D
#define ReducedScatteringTexture sampler3D
#define ScatteringTexture sampler3D
#define ScatteringDensityTexture sampler3D
#define IrradianceTexture sampler2D

#define Length float
#define Angle float
#define SolidAngle float
#define Power float
#define LuminousPower float

const Length m = 0.001;
const Length km = 1.0;
const Area m2 = m * m;
const Angle rad = 1.0;
const Angle deg = PI / 180.0;
const SolidAngle sr = 1.0;
const Number watt_per_square_meter = 1.0;
const Number watt_per_square_meter_per_sr = 1.0;
const Number watt_per_square_meter_per_nm = 1.0;
const Number watt_per_square_meter_per_sr_per_nm = 1.0;
const Number watt_per_cubic_meter_per_sr_per_nm = 1.0;
const Number cd = 1.0;
const Number lm = 1.0;

struct DensityProfileLayer {
  Length width;
  Number exp_term;
  InverseLength exp_scale;
  InverseLength linear_term;
  Number constant_term;
};

struct DensityProfile {
  DensityProfileLayer layers[2];
};

struct AtmosphereParameters {
  IrradianceSpectrum solar_irradiance;
  Angle sun_angular_radius;
  Length bottom_radius;
  Length top_radius;
  DensityProfile rayleigh_density;
  ScatteringSpectrum rayleigh_scattering;
  DensityProfile mie_density;
  ScatteringSpectrum mie_scattering;
  ScatteringSpectrum mie_extinction;
  Number mie_phase_function_g;
  DensityProfile absorption_density;
  ScatteringSpectrum absorption_extinction;
  DimensionlessSpectrum ground_albedo;
  Number mu_s_min;
};
`;

export const BRUNETON_COMMON = /* glsl */ `
Number ClampCosine(Number mu) {
  return clamp(mu, Number(-1.0), Number(1.0));
}

Length ClampDistance(Length d) {
  return max(d, 0.0 * m);
}

Length ClampRadius(const in AtmosphereParameters atmosphere, Length r) {
  return clamp(r, atmosphere.bottom_radius, atmosphere.top_radius);
}

Length SafeSqrt(Area a) {
  return sqrt(max(a, 0.0 * m2));
}

Length DistanceToTopAtmosphereBoundary(const in AtmosphereParameters atmosphere, Length r, Number mu) {
  Area discriminant = r * r * (mu * mu - 1.0) + atmosphere.top_radius * atmosphere.top_radius;
  return ClampDistance(-r * mu + SafeSqrt(discriminant));
}

Length DistanceToBottomAtmosphereBoundary(const in AtmosphereParameters atmosphere, Length r, Number mu) {
  Area discriminant = r * r * (mu * mu - 1.0) + atmosphere.bottom_radius * atmosphere.bottom_radius;
  return ClampDistance(-r * mu - SafeSqrt(discriminant));
}

bool RayIntersectsGround(const in AtmosphereParameters atmosphere, Length r, Number mu) {
  return mu < 0.0 && r * r * (mu * mu - 1.0) + atmosphere.bottom_radius * atmosphere.bottom_radius >= 0.0 * m2;
}

Number GetLayerDensity(const in DensityProfileLayer layer, Length altitude) {
  Number density = layer.exp_term * exp(layer.exp_scale * altitude) + layer.linear_term * altitude + layer.constant_term;
  return clamp(density, Number(0.0), Number(1.0));
}

Number GetProfileDensity(const in DensityProfile profile, Length altitude) {
  return altitude < profile.layers[0].width
    ? GetLayerDensity(profile.layers[0], altitude)
    : GetLayerDensity(profile.layers[1], altitude);
}

Number GetTextureCoordFromUnitRange(Number x, int texture_size) {
  return 0.5 / Number(texture_size) + x * (1.0 - 1.0 / Number(texture_size));
}

Number GetUnitRangeFromTextureCoord(Number u, int texture_size) {
  return (u - 0.5 / Number(texture_size)) / (1.0 - 1.0 / Number(texture_size));
}

vec2 GetTransmittanceTextureUvFromRMu(const in AtmosphereParameters atmosphere, Length r, Number mu) {
  Length H = sqrt(atmosphere.top_radius * atmosphere.top_radius - atmosphere.bottom_radius * atmosphere.bottom_radius);
  Length rho = SafeSqrt(r * r - atmosphere.bottom_radius * atmosphere.bottom_radius);
  Length d = DistanceToTopAtmosphereBoundary(atmosphere, r, mu);
  Length d_min = atmosphere.top_radius - r;
  Length d_max = rho + H;
  Number x_mu = (d - d_min) / max(d_max - d_min, 1e-6);
  Number x_r = rho / max(H, 1e-6);
  return vec2(
    GetTextureCoordFromUnitRange(x_mu, TRANSMITTANCE_TEXTURE_WIDTH),
    GetTextureCoordFromUnitRange(x_r, TRANSMITTANCE_TEXTURE_HEIGHT)
  );
}

void GetRMuFromTransmittanceTextureUv(const in AtmosphereParameters atmosphere, const in vec2 uv, out Length r, out Number mu) {
  Number x_mu = GetUnitRangeFromTextureCoord(uv.x, TRANSMITTANCE_TEXTURE_WIDTH);
  Number x_r = GetUnitRangeFromTextureCoord(uv.y, TRANSMITTANCE_TEXTURE_HEIGHT);
  Length H = sqrt(atmosphere.top_radius * atmosphere.top_radius - atmosphere.bottom_radius * atmosphere.bottom_radius);
  Length rho = H * x_r;
  r = sqrt(rho * rho + atmosphere.bottom_radius * atmosphere.bottom_radius);
  Length d_min = atmosphere.top_radius - r;
  Length d_max = rho + H;
  Length d = d_min + x_mu * (d_max - d_min);
  mu = d == 0.0 * m ? Number(1.0) : (H * H - rho * rho - d * d) / (2.0 * r * d);
  mu = ClampCosine(mu);
}

DimensionlessSpectrum GetTransmittanceToTopAtmosphereBoundary(
  const in AtmosphereParameters atmosphere,
  const in TransmittanceTexture transmittance_texture,
  Length r, Number mu
) {
  vec2 uv = GetTransmittanceTextureUvFromRMu(atmosphere, r, mu);
  return DimensionlessSpectrum(textureLod(transmittance_texture, uv, 0.0));
}

DimensionlessSpectrum GetTransmittance(
  const in AtmosphereParameters atmosphere,
  const in TransmittanceTexture transmittance_texture,
  Length r, Number mu, Length d, bool ray_r_mu_intersects_ground
) {
  Length r_d = ClampRadius(atmosphere, sqrt(d * d + 2.0 * r * mu * d + r * r));
  Number mu_d = ClampCosine((r * mu + d) / r_d);
  if (ray_r_mu_intersects_ground) {
    return min(
      GetTransmittanceToTopAtmosphereBoundary(atmosphere, transmittance_texture, r_d, -mu_d) /
      max(GetTransmittanceToTopAtmosphereBoundary(atmosphere, transmittance_texture, r, -mu), vec3(1e-6)),
      DimensionlessSpectrum(1.0)
    );
  } else {
    return min(
      GetTransmittanceToTopAtmosphereBoundary(atmosphere, transmittance_texture, r, mu) /
      max(GetTransmittanceToTopAtmosphereBoundary(atmosphere, transmittance_texture, r_d, mu_d), vec3(1e-6)),
      DimensionlessSpectrum(1.0)
    );
  }
}

DimensionlessSpectrum GetTransmittanceToSun(
  const in AtmosphereParameters atmosphere,
  const in TransmittanceTexture transmittance_texture,
  Length r, Number mu_s
) {
  Number sin_theta_h = atmosphere.bottom_radius / r;
  Number cos_theta_h = -sqrt(max(1.0 - sin_theta_h * sin_theta_h, 0.0));
  return GetTransmittanceToTopAtmosphereBoundary(atmosphere, transmittance_texture, r, mu_s) *
    smoothstep(
      -sin_theta_h * atmosphere.sun_angular_radius / rad,
      sin_theta_h * atmosphere.sun_angular_radius / rad,
      mu_s - cos_theta_h
    );
}

InverseSolidAngle RayleighPhaseFunction(Number nu) {
  InverseSolidAngle k = 3.0 / (16.0 * PI * sr);
  return k * (1.0 + nu * nu);
}

InverseSolidAngle MiePhaseFunction(Number g, Number nu) {
  InverseSolidAngle k = 3.0 / (8.0 * PI * sr) * (1.0 - g * g) / (2.0 + g * g);
  return k * (1.0 + nu * nu) / pow(max(1.0 + g * g - 2.0 * g * nu, 1e-4), 1.5);
}

vec4 GetScatteringTextureUvwzFromRMuMuSNu(
  const in AtmosphereParameters atmosphere,
  Length r, Number mu, Number mu_s, Number nu,
  bool ray_r_mu_intersects_ground
) {
  Length H = sqrt(atmosphere.top_radius * atmosphere.top_radius - atmosphere.bottom_radius * atmosphere.bottom_radius);
  Length rho = SafeSqrt(r * r - atmosphere.bottom_radius * atmosphere.bottom_radius);
  Number u_r = GetTextureCoordFromUnitRange(rho / max(H, 1e-6), SCATTERING_TEXTURE_R_SIZE);

  Length r_mu = r * mu;
  Area discriminant = r_mu * r_mu - r * r + atmosphere.bottom_radius * atmosphere.bottom_radius;
  Number u_mu;
  if (ray_r_mu_intersects_ground) {
    Length d = -r_mu - SafeSqrt(discriminant);
    Length d_min = r - atmosphere.bottom_radius;
    Length d_max = rho;
    u_mu = 0.5 - 0.5 * GetTextureCoordFromUnitRange(
      d_max == d_min ? 0.0 : (d - d_min) / (d_max - d_min),
      SCATTERING_TEXTURE_MU_SIZE / 2
    );
  } else {
    Length d = -r_mu + SafeSqrt(discriminant + H * H);
    Length d_min = atmosphere.top_radius - r;
    Length d_max = rho + H;
    u_mu = 0.5 + 0.5 * GetTextureCoordFromUnitRange(
      (d - d_min) / max(d_max - d_min, 1e-6),
      SCATTERING_TEXTURE_MU_SIZE / 2
    );
  }

  Length d = DistanceToTopAtmosphereBoundary(atmosphere, atmosphere.bottom_radius, mu_s);
  Length d_min = atmosphere.top_radius - atmosphere.bottom_radius;
  Length d_max = H;
  Number a = (d - d_min) / max(d_max - d_min, 1e-6);
  Length D = DistanceToTopAtmosphereBoundary(atmosphere, atmosphere.bottom_radius, atmosphere.mu_s_min);
  Number A = (D - d_min) / max(d_max - d_min, 1e-6);
  Number u_mu_s = GetTextureCoordFromUnitRange(max(1.0 - a / max(A, 1e-6), 0.0) / (1.0 + a), SCATTERING_TEXTURE_MU_S_SIZE);
  Number u_nu = (nu + 1.0) / 2.0;
  return vec4(u_nu, u_mu_s, u_mu, u_r);
}

void GetRMuMuSNuFromScatteringTextureUvwz(
  const in AtmosphereParameters atmosphere,
  const in vec4 uvwz,
  out Length r, out Number mu, out Number mu_s, out Number nu,
  out bool ray_r_mu_intersects_ground
) {
  Length H = sqrt(atmosphere.top_radius * atmosphere.top_radius - atmosphere.bottom_radius * atmosphere.bottom_radius);
  Length rho = H * GetUnitRangeFromTextureCoord(uvwz.w, SCATTERING_TEXTURE_R_SIZE);
  r = sqrt(rho * rho + atmosphere.bottom_radius * atmosphere.bottom_radius);

  if (uvwz.z < 0.5) {
    Length d_min = r - atmosphere.bottom_radius;
    Length d_max = rho;
    Length d = d_min + (d_max - d_min) * GetUnitRangeFromTextureCoord(1.0 - 2.0 * uvwz.z, SCATTERING_TEXTURE_MU_SIZE / 2);
    mu = d == 0.0 * m ? Number(-1.0) : ClampCosine(-(rho * rho + d * d) / (2.0 * r * d));
    ray_r_mu_intersects_ground = true;
  } else {
    Length d_min = atmosphere.top_radius - r;
    Length d_max = rho + H;
    Length d = d_min + (d_max - d_min) * GetUnitRangeFromTextureCoord(2.0 * uvwz.z - 1.0, SCATTERING_TEXTURE_MU_SIZE / 2);
    mu = d == 0.0 * m ? Number(1.0) : ClampCosine((H * H - rho * rho - d * d) / (2.0 * r * d));
    ray_r_mu_intersects_ground = false;
  }

  Number x_mu_s = GetUnitRangeFromTextureCoord(uvwz.y, SCATTERING_TEXTURE_MU_S_SIZE);
  Length d_min = atmosphere.top_radius - atmosphere.bottom_radius;
  Length d_max = H;
  Length D = DistanceToTopAtmosphereBoundary(atmosphere, atmosphere.bottom_radius, atmosphere.mu_s_min);
  Number A = (D - d_min) / max(d_max - d_min, 1e-6);
  Number a = (A - x_mu_s * A) / (1.0 + x_mu_s * A);
  Length d = d_min + min(a, A) * (d_max - d_min);
  mu_s = d == 0.0 * m ? Number(1.0) : ClampCosine((H * H - d * d) / (2.0 * atmosphere.bottom_radius * d));
  nu = ClampCosine(uvwz.x * 2.0 - 1.0);
}

void GetRMuMuSNuFromScatteringTextureFragCoord(
  const in AtmosphereParameters atmosphere,
  const in vec3 frag_coord,
  out Length r, out Number mu, out Number mu_s, out Number nu,
  out bool ray_r_mu_intersects_ground
) {
  const vec4 SCATTERING_TEXTURE_SIZE = vec4(
    float(SCATTERING_TEXTURE_NU_SIZE - 1),
    float(SCATTERING_TEXTURE_MU_S_SIZE),
    float(SCATTERING_TEXTURE_MU_SIZE),
    float(SCATTERING_TEXTURE_R_SIZE)
  );
  Number frag_coord_nu = floor(frag_coord.x / Number(SCATTERING_TEXTURE_MU_S_SIZE));
  Number frag_coord_mu_s = mod(frag_coord.x, Number(SCATTERING_TEXTURE_MU_S_SIZE));
  vec4 uvwz = vec4(frag_coord_nu, frag_coord_mu_s, frag_coord.y, frag_coord.z) / SCATTERING_TEXTURE_SIZE;
  GetRMuMuSNuFromScatteringTextureUvwz(atmosphere, uvwz, r, mu, mu_s, nu, ray_r_mu_intersects_ground);
  nu = clamp(nu, mu * mu_s - sqrt(max((1.0 - mu * mu) * (1.0 - mu_s * mu_s), 0.0)),
             mu * mu_s + sqrt(max((1.0 - mu * mu) * (1.0 - mu_s * mu_s), 0.0)));
}

AbstractSpectrum GetScattering(
  const in AtmosphereParameters atmosphere,
  const in AbstractScatteringTexture scattering_texture,
  Length r, Number mu, Number mu_s, Number nu,
  bool ray_r_mu_intersects_ground
) {
  vec4 uvwz = GetScatteringTextureUvwzFromRMuMuSNu(atmosphere, r, mu, mu_s, nu, ray_r_mu_intersects_ground);
  Number tex_coord_x = uvwz.x * Number(SCATTERING_TEXTURE_NU_SIZE - 1);
  Number tex_x = floor(tex_coord_x);
  Number lerp = tex_coord_x - tex_x;
  vec3 uvw0 = vec3((tex_x + uvwz.y) / Number(SCATTERING_TEXTURE_NU_SIZE), uvwz.z, uvwz.w);
  vec3 uvw1 = vec3((tex_x + 1.0 + uvwz.y) / Number(SCATTERING_TEXTURE_NU_SIZE), uvwz.z, uvwz.w);
  return AbstractSpectrum(textureLod(scattering_texture, uvw0, 0.0) * (1.0 - lerp) + textureLod(scattering_texture, uvw1, 0.0) * lerp) * smoothstep(atmosphere.mu_s_min - 0.06, atmosphere.mu_s_min, mu_s);
}

vec2 GetIrradianceTextureUvFromRMuS(const in AtmosphereParameters atmosphere, Length r, Number mu_s) {
  Number x_r = (r - atmosphere.bottom_radius) / max(atmosphere.top_radius - atmosphere.bottom_radius, 1e-6);
  Number x_mu_s = mu_s * 0.5 + 0.5;
  return vec2(
    GetTextureCoordFromUnitRange(x_mu_s, IRRADIANCE_TEXTURE_WIDTH),
    GetTextureCoordFromUnitRange(x_r, IRRADIANCE_TEXTURE_HEIGHT)
  );
}

void GetRMuSFromIrradianceTextureUv(const in AtmosphereParameters atmosphere, const in vec2 uv, out Length r, out Number mu_s) {
  Number x_mu_s = GetUnitRangeFromTextureCoord(uv.x, IRRADIANCE_TEXTURE_WIDTH);
  Number x_r = GetUnitRangeFromTextureCoord(uv.y, IRRADIANCE_TEXTURE_HEIGHT);
  r = atmosphere.bottom_radius + x_r * (atmosphere.top_radius - atmosphere.bottom_radius);
  mu_s = ClampCosine(2.0 * x_mu_s - 1.0);
}

IrradianceSpectrum GetIrradiance(
  const in AtmosphereParameters atmosphere,
  const in IrradianceTexture irradiance_texture,
  Length r, Number mu_s
) {
  vec2 uv = GetIrradianceTextureUvFromRMuS(atmosphere, r, mu_s);
  return IrradianceSpectrum(textureLod(irradiance_texture, uv, 0.0));
}
`;

export const BRUNETON_RUNTIME = /* glsl */ `
IrradianceSpectrum GetCombinedScattering(
  const in AtmosphereParameters atmosphere,
  const in ReducedScatteringTexture scattering_texture,
  const in ReducedScatteringTexture single_mie_scattering_texture,
  Length r, Number mu, Number mu_s, Number nu,
  bool ray_r_mu_intersects_ground,
  out IrradianceSpectrum single_mie_scattering
) {
  vec4 uvwz = GetScatteringTextureUvwzFromRMuMuSNu(atmosphere, r, mu, mu_s, nu, ray_r_mu_intersects_ground);
  Number tex_coord_x = uvwz.x * Number(SCATTERING_TEXTURE_NU_SIZE - 1);
  Number tex_x = floor(tex_coord_x);
  Number lerp = tex_coord_x - tex_x;
  vec3 uvw0 = vec3((tex_x + uvwz.y) / Number(SCATTERING_TEXTURE_NU_SIZE), uvwz.z, uvwz.w);
  vec3 uvw1 = vec3((tex_x + 1.0 + uvwz.y) / Number(SCATTERING_TEXTURE_NU_SIZE), uvwz.z, uvwz.w);
  Number beyond_min_fade = smoothstep(atmosphere.mu_s_min - 0.06, atmosphere.mu_s_min, mu_s);
  IrradianceSpectrum scattering = IrradianceSpectrum(textureLod(scattering_texture, uvw0, 0.0) * (1.0 - lerp) + textureLod(scattering_texture, uvw1, 0.0) * lerp) * beyond_min_fade;
  single_mie_scattering = IrradianceSpectrum(textureLod(single_mie_scattering_texture, uvw0, 0.0) * (1.0 - lerp) + textureLod(single_mie_scattering_texture, uvw1, 0.0) * lerp) * beyond_min_fade;
  return scattering;
}

${BRUNETON_SPECTRAL_CLAMP_GLSL}RadianceSpectrum GetSkyRadianceInternal(
  const in AtmosphereParameters atmosphere,
  const in TransmittanceTexture transmittance_texture,
  const in ReducedScatteringTexture scattering_texture,
  const in ReducedScatteringTexture single_mie_scattering_texture,
  Position camera, const in Direction view_ray, Length shadow_length,
  const in Direction sun_direction, out DimensionlessSpectrum transmittance
) {
  Length r = length(camera);
  Length rmu = dot(camera, view_ray);
  Length distance_to_top_atmosphere_boundary = -rmu - sqrt(max(rmu * rmu - r * r + atmosphere.top_radius * atmosphere.top_radius, 0.0));
  if (distance_to_top_atmosphere_boundary > 0.0 * m) {
    camera = camera + view_ray * distance_to_top_atmosphere_boundary;
    r = atmosphere.top_radius;
    rmu += distance_to_top_atmosphere_boundary;
  } else if (r > atmosphere.top_radius) {
    transmittance = DimensionlessSpectrum(1.0);
    return RadianceSpectrum(0.0);
  }
  Number mu = rmu / r;
  Number mu_s = dot(camera, sun_direction) / r;
  Number nu = dot(view_ray, sun_direction);
  bool ray_r_mu_intersects_ground = RayIntersectsGround(atmosphere, r, mu);

  transmittance = DimensionlessSpectrum(0.0);
  if (!ray_r_mu_intersects_ground) {
    transmittance = GetTransmittanceToTopAtmosphereBoundary(atmosphere, transmittance_texture, r, mu);
  }

  IrradianceSpectrum single_mie_scattering;
  IrradianceSpectrum scattering;
  if (shadow_length == 0.0 * m) {
    scattering = GetCombinedScattering(
      atmosphere, scattering_texture, single_mie_scattering_texture,
      r, mu, mu_s, nu, ray_r_mu_intersects_ground, single_mie_scattering
    );
  } else {
    Length d = shadow_length;
    Length r_p = ClampRadius(atmosphere, sqrt(d * d + 2.0 * r * mu * d + r * r));
    Number mu_p = ClampCosine((r * mu + d) / r_p);
    Number mu_s_p = ClampCosine((r * mu_s + d * nu) / r_p);
    // ⚠ p 도 눈과 같은 ray_r_mu_intersects_ground 로 읽는다(Bruneton 원본). p 를 따로 판정하면 수평선 근처에서 두 조회가 표의 다른 반쪽을 읽어 S(x)−T·S(p) 가 상쇄되지 않음 → 먼 능선 위 파란 띠 · 물가 노란 띠.
    scattering = GetCombinedScattering(
      atmosphere, scattering_texture, single_mie_scattering_texture,
      r_p, mu_p, mu_s_p, nu, ray_r_mu_intersects_ground, single_mie_scattering
    );
    DimensionlessSpectrum shadow_transmittance = GetTransmittance(
      atmosphere, transmittance_texture, r, mu, shadow_length, ray_r_mu_intersects_ground
    );
    scattering = scattering * shadow_transmittance;
    single_mie_scattering = single_mie_scattering * shadow_transmittance;
  }
  return ClampSpectralRadiance(
    scattering * RayleighPhaseFunction(nu) + single_mie_scattering * MiePhaseFunction(atmosphere.mie_phase_function_g, nu),
    mu_s
  );
}

${BRUNETON_AERIAL_CLIP_GLSL}RadianceSpectrum GetSkyRadianceToPointInternal(
  const in AtmosphereParameters atmosphere,
  const in TransmittanceTexture transmittance_texture,
  const in ReducedScatteringTexture scattering_texture,
  const in ReducedScatteringTexture single_mie_scattering_texture,
  Position camera, Position point, Length shadow_length,
  const in Direction sun_direction, out DimensionlessSpectrum transmittance
) {
  if (AerialClipRay(atmosphere, camera, point, transmittance)) return RadianceSpectrum(0.0); Direction view_ray = normalize(point - camera);
  Length r = length(camera);
  Length rmu = dot(camera, view_ray);
  Length distance_to_top_atmosphere_boundary = -rmu - sqrt(max(rmu * rmu - r * r + atmosphere.top_radius * atmosphere.top_radius, 0.0));
  if (distance_to_top_atmosphere_boundary > 0.0 * m) {
    camera = camera + view_ray * distance_to_top_atmosphere_boundary;
    r = atmosphere.top_radius;
    rmu += distance_to_top_atmosphere_boundary;
  }
  Number mu = rmu / r;
  Number mu_s = dot(camera, sun_direction) / r;
  Number nu = dot(view_ray, sun_direction);
  Length d = length(point - camera);
  bool ray_r_mu_intersects_ground = RayIntersectsGround(atmosphere, r, mu); mu = HorizonClampMu(atmosphere, r, mu, ray_r_mu_intersects_ground);   // 수평선 띠 방지(brunetonAerialClipGlsl)

  transmittance = GetTransmittance(atmosphere, transmittance_texture, r, mu, d, ray_r_mu_intersects_ground);

  IrradianceSpectrum single_mie_scattering;
  IrradianceSpectrum scattering = GetCombinedScattering(
    atmosphere, scattering_texture, single_mie_scattering_texture,
    r, mu, mu_s, nu, ray_r_mu_intersects_ground, single_mie_scattering
  );

  d = max(d - shadow_length, 0.0 * m);
  Length r_p = ClampRadius(atmosphere, sqrt(d * d + 2.0 * r * mu * d + r * r));
  Number mu_p = ClampCosine((r * mu + d) / r_p);
  Number mu_s_p = ClampCosine((r * mu_s + d * nu) / r_p);

  IrradianceSpectrum single_mie_scattering_p;
  IrradianceSpectrum scattering_p = GetCombinedScattering(
    atmosphere, scattering_texture, single_mie_scattering_texture,
    r_p, mu_p, mu_s_p, nu, ray_r_mu_intersects_ground, single_mie_scattering_p
  );

  DimensionlessSpectrum shadow_transmittance = transmittance;
  if (shadow_length > 0.0 * m) {
    shadow_transmittance = GetTransmittance(atmosphere, transmittance_texture, r, mu, d, ray_r_mu_intersects_ground);
  }
  scattering = max(scattering - shadow_transmittance * scattering_p, IrradianceSpectrum(0.0));
  single_mie_scattering = max(single_mie_scattering - shadow_transmittance * single_mie_scattering_p, IrradianceSpectrum(0.0));

  single_mie_scattering = single_mie_scattering * smoothstep(Number(0.0), Number(0.01), mu_s);
  return ClampSpectralRadiance(
    scattering * RayleighPhaseFunction(nu) + single_mie_scattering * MiePhaseFunction(atmosphere.mie_phase_function_g, nu),
    mu_s
  );
}

${BRUNETON_AERIAL_STABLE_GLSL}IrradianceSpectrum GetSunAndSkyIrradianceInternal(
  const in AtmosphereParameters atmosphere,
  const in TransmittanceTexture transmittance_texture,
  const in IrradianceTexture irradiance_texture,
  const in Position point, const in Direction normal, const in Direction sun_direction,
  out IrradianceSpectrum sky_irradiance
) {
  Length r = length(point);
  Number mu_s = dot(point, sun_direction) / max(r, 1e-6);
  sky_irradiance = GetIrradiance(atmosphere, irradiance_texture, r, mu_s) * (1.0 + dot(normal, point) / max(r, 1e-6)) * 0.5;
  return atmosphere.solar_irradiance *
    GetTransmittanceToSun(atmosphere, transmittance_texture, r, mu_s) *
    max(dot(normal, sun_direction), 0.0);
}

RadianceSpectrum GetSolarRadiance() {
  return ATMOSPHERE.solar_irradiance / (PI * ATMOSPHERE.sun_angular_radius * ATMOSPHERE.sun_angular_radius) * SUN_SPECTRAL_RADIANCE_TO_LUMINANCE;
}

Luminance3 GetSkyRadiance(
  Position camera, Direction view_ray, Length shadow_length,
  Direction sun_direction, out DimensionlessSpectrum transmittance
) {
  return GetSkyRadianceInternal(
    ATMOSPHERE, transmittance_texture, scattering_texture, single_mie_scattering_texture,
    camera, view_ray, shadow_length, sun_direction, transmittance
  ) * SKY_SPECTRAL_RADIANCE_TO_LUMINANCE;
}

Luminance3 GetSkyRadianceToPoint(
  Position camera, Position point, Length shadow_length,
  Direction sun_direction, out DimensionlessSpectrum transmittance
) {
  return GetSkyRadianceToPointStable(ATMOSPHERE, transmittance_texture, scattering_texture, single_mie_scattering_texture, irradiance_texture, camera, point, shadow_length, sun_direction, SUN_SPECTRAL_RADIANCE_TO_LUMINANCE / max(SKY_SPECTRAL_RADIANCE_TO_LUMINANCE, vec3(1e-6)), transmittance) * SKY_SPECTRAL_RADIANCE_TO_LUMINANCE;
}

Luminance3 GetSkyRadianceToPointFast(
  Position camera, Position point, Length shadow_length,
  Direction sun_direction, out DimensionlessSpectrum transmittance
) {
  return GetSkyRadianceToPointInternal(
    ATMOSPHERE, transmittance_texture, scattering_texture, single_mie_scattering_texture,
    camera, point, shadow_length, sun_direction, transmittance
  ) * SKY_SPECTRAL_RADIANCE_TO_LUMINANCE;
}

Illuminance3 GetSunAndSkyIrradiance(
  Position p, Direction normal, Direction sun_direction,
  out Illuminance3 sky_irradiance
) {
  IrradianceSpectrum sky_irr;
  IrradianceSpectrum sun_irr = GetSunAndSkyIrradianceInternal(
    ATMOSPHERE, transmittance_texture, irradiance_texture,
    p, normal, sun_direction, sky_irr
  );
  sky_irradiance = sky_irr * SKY_SPECTRAL_RADIANCE_TO_LUMINANCE;
  return sun_irr * SUN_SPECTRAL_RADIANCE_TO_LUMINANCE;
}
`;

/** 사전계산 6단계 공통 정점 셰이더 (GLSL3 풀스크린 사각형). */
export const PRECOMPUTE_VERT = /* glsl */ `
precision highp float;
in vec2 position;
void main() {
  gl_Position = vec4(position, 0.0, 1.0);
}
`;

const PRECOMPUTE_HEADER = /* glsl */ `
precision highp float;
precision highp sampler3D;
#define TRANSMITTANCE_TEXTURE_WIDTH 256
#define TRANSMITTANCE_TEXTURE_HEIGHT 64
#define SCATTERING_TEXTURE_R_SIZE 32
#define SCATTERING_TEXTURE_MU_SIZE 128
#define SCATTERING_TEXTURE_MU_S_SIZE 32
#define SCATTERING_TEXTURE_NU_SIZE 8
#define IRRADIANCE_TEXTURE_WIDTH 64
#define IRRADIANCE_TEXTURE_HEIGHT 16
${BRUNETON_DEFINITIONS}
uniform AtmosphereParameters ATMOSPHERE;
${BRUNETON_COMMON}
`;

/** 1단계: 투과율 표 (256 × 64) 적분. */
export const COMPUTE_TRANSMITTANCE_FRAG = /* glsl */ `
${PRECOMPUTE_HEADER}
out vec4 outTransmittance;

Length ComputeOpticalLengthToTopAtmosphereBoundary(
  const in AtmosphereParameters atmosphere,
  const in DensityProfile profile,
  Length r, Number mu
) {
  const int SAMPLE_COUNT = 500;
  Length dx = DistanceToTopAtmosphereBoundary(atmosphere, r, mu) / Number(SAMPLE_COUNT);
  Length result = 0.0 * m;
  for (int i = 0; i <= SAMPLE_COUNT; ++i) {
    Length d_i = Number(i) * dx;
    Length r_i = sqrt(d_i * d_i + 2.0 * r * mu * d_i + r * r);
    Number y_i = GetProfileDensity(profile, r_i - atmosphere.bottom_radius);
    Number weight_i = (i == 0 || i == SAMPLE_COUNT) ? 0.5 : 1.0;
    result += y_i * weight_i * dx;
  }
  return result;
}

void main() {
  Length r;
  Number mu;
  vec2 uv = gl_FragCoord.xy / vec2(float(TRANSMITTANCE_TEXTURE_WIDTH), float(TRANSMITTANCE_TEXTURE_HEIGHT));
  GetRMuFromTransmittanceTextureUv(ATMOSPHERE, uv, r, mu);
  vec3 optical_depth =
    ATMOSPHERE.rayleigh_scattering * ComputeOpticalLengthToTopAtmosphereBoundary(ATMOSPHERE, ATMOSPHERE.rayleigh_density, r, mu) +
    ATMOSPHERE.mie_extinction * ComputeOpticalLengthToTopAtmosphereBoundary(ATMOSPHERE, ATMOSPHERE.mie_density, r, mu) +
    ATMOSPHERE.absorption_extinction * ComputeOpticalLengthToTopAtmosphereBoundary(ATMOSPHERE, ATMOSPHERE.absorption_density, r, mu);
  outTransmittance = vec4(exp(-optical_depth), 1.0);
}
`;

/** 2단계: 직달 조도 표 (64 × 16). */
export const COMPUTE_DIRECT_IRRADIANCE_FRAG = /* glsl */ `
${PRECOMPUTE_HEADER}
uniform TransmittanceTexture transmittance_texture;
out vec4 outColor;

void main() {
  Length r;
  Number mu_s;
  vec2 uv = gl_FragCoord.xy / vec2(float(IRRADIANCE_TEXTURE_WIDTH), float(IRRADIANCE_TEXTURE_HEIGHT));
  GetRMuSFromIrradianceTextureUv(ATMOSPHERE, uv, r, mu_s);
  Number alpha_s = ATMOSPHERE.sun_angular_radius / rad;
  Number average_cosine_factor =
    mu_s < -alpha_s ? 0.0 :
    (mu_s > alpha_s ? mu_s : (mu_s + alpha_s) * (mu_s + alpha_s) / (4.0 * alpha_s));
  vec3 direct = ATMOSPHERE.solar_irradiance *
    GetTransmittanceToTopAtmosphereBoundary(ATMOSPHERE, transmittance_texture, r, mu_s) *
    average_cosine_factor;
  outColor = vec4(direct, 1.0);
}
`;

/** 3단계: 단일 산란 표 (256 × 128 × 32, 레이어별; outputMode 0 = Rayleigh, 1 = Mie). */
export const COMPUTE_SINGLE_SCATTERING_FRAG = /* glsl */ `
${PRECOMPUTE_HEADER}
uniform TransmittanceTexture transmittance_texture;
uniform int layer;
uniform int outputMode;

out vec4 outColor;

void ComputeSingleScatteringIntegrand(
  const in AtmosphereParameters atmosphere,
  const in TransmittanceTexture transmittance_texture,
  Length r, Number mu, Number mu_s, Number nu, Length d,
  bool ray_r_mu_intersects_ground,
  out DimensionlessSpectrum rayleigh, out DimensionlessSpectrum mie
) {
  Length r_d = ClampRadius(atmosphere, sqrt(d * d + 2.0 * r * mu * d + r * r));
  Number mu_s_d = ClampCosine((r * mu_s + d * nu) / r_d);
  DimensionlessSpectrum transmittance =
    GetTransmittance(atmosphere, transmittance_texture, r, mu, d, ray_r_mu_intersects_ground) *
    GetTransmittanceToSun(atmosphere, transmittance_texture, r_d, mu_s_d);
  rayleigh = transmittance * GetProfileDensity(atmosphere.rayleigh_density, r_d - atmosphere.bottom_radius);
  mie = transmittance * GetProfileDensity(atmosphere.mie_density, r_d - atmosphere.bottom_radius);
}

void main() {
  Length r;
  Number mu;
  Number mu_s;
  Number nu;
  bool ray_r_mu_intersects_ground;
  GetRMuMuSNuFromScatteringTextureFragCoord(
    ATMOSPHERE, vec3(gl_FragCoord.xy, float(layer) + 0.5),
    r, mu, mu_s, nu, ray_r_mu_intersects_ground
  );

  const int SAMPLE_COUNT = 50;
  Length dist_boundary = ray_r_mu_intersects_ground
    ? DistanceToBottomAtmosphereBoundary(ATMOSPHERE, r, mu)
    : DistanceToTopAtmosphereBoundary(ATMOSPHERE, r, mu);
  Length dx = dist_boundary / Number(SAMPLE_COUNT);

  DimensionlessSpectrum rayleigh_sum = DimensionlessSpectrum(0.0);
  DimensionlessSpectrum mie_sum = DimensionlessSpectrum(0.0);
  for (int i = 0; i <= SAMPLE_COUNT; ++i) {
    Length d_i = Number(i) * dx;
    DimensionlessSpectrum rayleigh_i;
    DimensionlessSpectrum mie_i;
    ComputeSingleScatteringIntegrand(
      ATMOSPHERE, transmittance_texture, r, mu, mu_s, nu, d_i, ray_r_mu_intersects_ground,
      rayleigh_i, mie_i
    );
    Number weight_i = (i == 0 || i == SAMPLE_COUNT) ? 0.5 : 1.0;
    rayleigh_sum += rayleigh_i * weight_i;
    mie_sum += mie_i * weight_i;
  }

  if (outputMode == 0) {
    outColor = vec4(rayleigh_sum * dx * ATMOSPHERE.solar_irradiance * ATMOSPHERE.rayleigh_scattering, 1.0);
  } else {
    outColor = vec4(mie_sum * dx * ATMOSPHERE.solar_irradiance * ATMOSPHERE.mie_scattering, 1.0);
  }
}
`;

/** 4단계: 다중 산란 밀도 (256 × 128 × 32, 레이어별). */
export const COMPUTE_SCATTERING_DENSITY_FRAG = /* glsl */ `
${PRECOMPUTE_HEADER}
uniform TransmittanceTexture transmittance_texture;
#ifdef SCAT_ORDER_FIRST
uniform ReducedScatteringTexture single_rayleigh_scattering_texture;
uniform ReducedScatteringTexture single_mie_scattering_texture;
#else
uniform ScatteringTexture multiple_scattering_texture;
#endif
uniform IrradianceTexture irradiance_texture;
uniform int layer;

out vec4 outColor;

void main() {
  Length r;
  Number mu;
  Number mu_s;
  Number nu;
  bool ray_r_mu_intersects_ground;
  GetRMuMuSNuFromScatteringTextureFragCoord(
    ATMOSPHERE, vec3(gl_FragCoord.xy, float(layer) + 0.5),
    r, mu, mu_s, nu, ray_r_mu_intersects_ground
  );

  vec3 zenith_direction = vec3(0.0, 0.0, 1.0);
  vec3 omega = vec3(sqrt(max(1.0 - mu * mu, 0.0)), 0.0, mu);
  Number sun_dir_x = omega.x == 0.0 ? 0.0 : (nu - mu * mu_s) / omega.x;
  Number sun_dir_y = sqrt(max(1.0 - sun_dir_x * sun_dir_x - mu_s * mu_s, 0.0));
  vec3 omega_s = vec3(sun_dir_x, sun_dir_y, mu_s);

  const int SAMPLE_COUNT = 16;
  const Angle dphi = PI / Number(SAMPLE_COUNT);
  const Angle dtheta = PI / Number(SAMPLE_COUNT);
  RadianceDensitySpectrum rayleigh_mie = RadianceDensitySpectrum(0.0);

  for (int l = 0; l < SAMPLE_COUNT; ++l) {
    Angle theta = (Number(l) + 0.5) * dtheta;
    Number cos_theta = cos(theta);
    Number sin_theta = sin(theta);
    bool ray_r_theta_intersects_ground = RayIntersectsGround(ATMOSPHERE, r, cos_theta);

    Length distance_to_ground = 0.0 * m;
    DimensionlessSpectrum transmittance_to_ground = DimensionlessSpectrum(0.0);
    DimensionlessSpectrum ground_albedo = DimensionlessSpectrum(0.0);
    if (ray_r_theta_intersects_ground) {
      distance_to_ground = DistanceToBottomAtmosphereBoundary(ATMOSPHERE, r, cos_theta);
      transmittance_to_ground = GetTransmittance(ATMOSPHERE, transmittance_texture, r, cos_theta, distance_to_ground, true);
      ground_albedo = ATMOSPHERE.ground_albedo;
    }

    for (int m_i = 0; m_i < 2 * SAMPLE_COUNT; ++m_i) {
      Angle phi = (Number(m_i) + 0.5) * dphi;
      vec3 omega_i = vec3(cos(phi) * sin_theta, sin(phi) * sin_theta, cos_theta);
      SolidAngle domega_i = (dtheta / rad) * (dphi / rad) * sin_theta * sr;

      Number nu1 = dot(omega_s, omega_i);
      RadianceSpectrum incident_radiance;
#ifdef SCAT_ORDER_FIRST
      incident_radiance =
        GetScattering(ATMOSPHERE, single_rayleigh_scattering_texture, r, omega_i.z, mu_s, nu1, ray_r_theta_intersects_ground) * RayleighPhaseFunction(nu1) +
        GetScattering(ATMOSPHERE, single_mie_scattering_texture, r, omega_i.z, mu_s, nu1, ray_r_theta_intersects_ground) * MiePhaseFunction(ATMOSPHERE.mie_phase_function_g, nu1);
#else
      incident_radiance = GetScattering(ATMOSPHERE, multiple_scattering_texture, r, omega_i.z, mu_s, nu1, ray_r_theta_intersects_ground);
#endif

      vec3 ground_normal = normalize(zenith_direction * r + omega_i * distance_to_ground);
      IrradianceSpectrum ground_irradiance = GetIrradiance(ATMOSPHERE, irradiance_texture, ATMOSPHERE.bottom_radius, dot(ground_normal, omega_s));
      incident_radiance += transmittance_to_ground * ground_albedo * (1.0 / (PI * sr)) * ground_irradiance;

      Number nu2 = dot(omega, omega_i);
      Number rayleigh_density = GetProfileDensity(ATMOSPHERE.rayleigh_density, r - ATMOSPHERE.bottom_radius);
      Number mie_density = GetProfileDensity(ATMOSPHERE.mie_density, r - ATMOSPHERE.bottom_radius);
      rayleigh_mie += incident_radiance * (
        ATMOSPHERE.rayleigh_scattering * rayleigh_density * RayleighPhaseFunction(nu2) +
        ATMOSPHERE.mie_scattering * mie_density * MiePhaseFunction(ATMOSPHERE.mie_phase_function_g, nu2)
      ) * domega_i;
    }
  }
  outColor = vec4(rayleigh_mie, 1.0);
}
`;

/** 5단계: 간접(다중 산란) 조도 표 (64 × 16). */
export const COMPUTE_INDIRECT_IRRADIANCE_FRAG = /* glsl */ `
${PRECOMPUTE_HEADER}
#ifdef SCAT_ORDER_FIRST
uniform ReducedScatteringTexture single_rayleigh_scattering_texture;
uniform ReducedScatteringTexture single_mie_scattering_texture;
#else
uniform ScatteringTexture multiple_scattering_texture;
#endif

out vec4 outColor;

void main() {
  Length r;
  Number mu_s;
  vec2 uv = gl_FragCoord.xy / vec2(float(IRRADIANCE_TEXTURE_WIDTH), float(IRRADIANCE_TEXTURE_HEIGHT));
  GetRMuSFromIrradianceTextureUv(ATMOSPHERE, uv, r, mu_s);

  const int SAMPLE_COUNT = 32;
  const Angle dphi = PI / Number(SAMPLE_COUNT);
  const Angle dtheta = PI / Number(SAMPLE_COUNT);

  IrradianceSpectrum result = IrradianceSpectrum(0.0);
  vec3 omega_s = vec3(sqrt(max(1.0 - mu_s * mu_s, 0.0)), 0.0, mu_s);
  for (int j = 0; j < SAMPLE_COUNT / 2; ++j) {
    Angle theta = (Number(j) + 0.5) * dtheta;
    Number sin_theta = sin(theta);
    Number cos_theta = cos(theta);
    for (int i = 0; i < 2 * SAMPLE_COUNT; ++i) {
      Angle phi = (Number(i) + 0.5) * dphi;
      vec3 omega = vec3(cos(phi) * sin_theta, sin(phi) * sin_theta, cos_theta);
      SolidAngle domega = (dtheta / rad) * (dphi / rad) * sin_theta * sr;
      Number nu = dot(omega, omega_s);
      RadianceSpectrum rad_i;
#ifdef SCAT_ORDER_FIRST
      rad_i =
        GetScattering(ATMOSPHERE, single_rayleigh_scattering_texture, r, omega.z, mu_s, nu, false) * RayleighPhaseFunction(nu) +
        GetScattering(ATMOSPHERE, single_mie_scattering_texture, r, omega.z, mu_s, nu, false) * MiePhaseFunction(ATMOSPHERE.mie_phase_function_g, nu);
#else
      rad_i = GetScattering(ATMOSPHERE, multiple_scattering_texture, r, omega.z, mu_s, nu, false);
#endif
      result += rad_i * omega.z * domega;
    }
  }
  outColor = vec4(result, 1.0);
}
`;

/** 6단계: 다중 산란 적분 (256 × 128 × 32, 레이어별). */
export const COMPUTE_MULTIPLE_SCATTERING_FRAG = /* glsl */ `
${PRECOMPUTE_HEADER}
uniform TransmittanceTexture transmittance_texture;
uniform ScatteringDensityTexture scattering_density_texture;
uniform int layer;

out vec4 outColor;

void main() {
  Length r;
  Number mu;
  Number mu_s;
  Number nu;
  bool ray_r_mu_intersects_ground;
  GetRMuMuSNuFromScatteringTextureFragCoord(
    ATMOSPHERE, vec3(gl_FragCoord.xy, float(layer) + 0.5),
    r, mu, mu_s, nu, ray_r_mu_intersects_ground
  );

  const int SAMPLE_COUNT = 50;
  Length dist_boundary = ray_r_mu_intersects_ground
    ? DistanceToBottomAtmosphereBoundary(ATMOSPHERE, r, mu)
    : DistanceToTopAtmosphereBoundary(ATMOSPHERE, r, mu);
  Length dx = dist_boundary / Number(SAMPLE_COUNT);

  RadianceSpectrum rayleigh_mie_sum = RadianceSpectrum(0.0);
  for (int i = 0; i <= SAMPLE_COUNT; ++i) {
    Length d_i = Number(i) * dx;
    Length r_i = ClampRadius(ATMOSPHERE, sqrt(d_i * d_i + 2.0 * r * mu * d_i + r * r));
    Number mu_i = ClampCosine((r * mu + d_i) / r_i);
    Number mu_s_i = ClampCosine((r * mu_s + d_i * nu) / r_i);

    RadianceSpectrum rayleigh_mie_i =
      GetScattering(ATMOSPHERE, scattering_density_texture, r_i, mu_i, mu_s_i, nu, ray_r_mu_intersects_ground) *
      GetTransmittance(ATMOSPHERE, transmittance_texture, r, mu, d_i, ray_r_mu_intersects_ground) *
      dx;
    Number weight_i = (i == 0 || i == SAMPLE_COUNT) ? 0.5 : 1.0;
    rayleigh_mie_sum += rayleigh_mie_i * weight_i;
  }

  outColor = vec4(rayleigh_mie_sum, 1.0);
}
`;

/** 3D 누적 셰이더 (delta 3D 텍스처 → scattering / single_mie / higher_order 3D 표 누적). */
export const ACCUMULATE_3D_FRAG = /* glsl */ `
${PRECOMPUTE_HEADER}
uniform sampler3D srcTex;
uniform mat3 luminance_from_radiance;
uniform int layer;
uniform int divideByRayleighPhase;

out vec4 outColor;

void main() {
  ivec3 coord = ivec3(int(gl_FragCoord.x), int(gl_FragCoord.y), layer);
  vec3 rad = texelFetch(srcTex, coord, 0).rgb;
  vec3 lum = luminance_from_radiance * rad;
  if (divideByRayleighPhase > 0) {
    Length r; Number mu; Number mu_s; Number nu; bool hits;
    GetRMuMuSNuFromScatteringTextureFragCoord(
      ATMOSPHERE, vec3(gl_FragCoord.xy, float(layer) + 0.5),
      r, mu, mu_s, nu, hits
    );
    lum /= max(RayleighPhaseFunction(nu), 1e-6);
  }
  outColor = vec4(lum, 1.0);
}
`;

/** 2D 누적 셰이더 (delta 2D 텍스처 → irradiance / effective transmittance 2D 표 누적). */
export const ACCUMULATE_2D_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D srcTex;
uniform vec2 texSize;
uniform mat3 weights;
uniform float alphaOut;
uniform float clampOut;
out vec4 outColor;
void main() {
  vec3 t = textureLod(srcTex, gl_FragCoord.xy / texSize, 0.0).rgb;
  vec3 v = weights * t;
  outColor = vec4(clampOut > 0.5 ? clamp(v, 0.0, 1.0) : v, alphaOut);
}
`;
