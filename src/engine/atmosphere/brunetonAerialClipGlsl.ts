/**
 * src/engine/atmosphere/brunetonAerialClipGlsl.ts — 공기원근(GetSkyRadianceToPoint) 보정 GLSL, takram(@shotamatsuda) 판에서 이식.
 *
 * 네이티브 Bruneton 전환(ff5d7429) 때 빠져, 먼 능선 · 먼 바다처럼 **수평선 각에 거의 붙은 땅**에서
 * S(x)−T·S(p) 가 상쇄되지 않고 파란(레일리) · 노란(미) 띠로 남았습니다(2026-12-17 폰 보고: 일정 거리부터 생기고,
 * 안개가 끼면 가려지며, 빛이 밝을수록 선명). 셋 다 원본 Bruneton PR #32 · takram three-atmosphere 0.19 와 같은 식입니다.
 *  - AerialClipRay: 대기 윗면을 스치지도 않는 선, 눈과 끝점이 모두 땅 밑인 선은 산란 0. 하나만 땅 밑이면 땅 표면에서 자름.
 *  - 눈이 땅에서 50m 안이면 눈 · 끝점을 같이 50m 까지 올림(32비트 정밀도 · r²−R² 상쇄 오차로 눈높이 근처 면에 생기던 보라 조각, 2026-12-17).
 *  - HorizonClampMu: 땅에 닿지 않는 선의 μ 를 수평선 각 + 0.004 이상으로(표 해상도 · 부동소수 한계 회피).
 * Bruneton 정의(Length · Position 등)가 앞에 있어야 하므로 BRUNETON_RUNTIME 안에서 이어 붙입니다.
 */
export const BRUNETON_SPECTRAL_CLAMP_GLSL = /* glsl */ `
RadianceSpectrum ClampSpectralRadiance(RadianceSpectrum rad, Number mu_s) {
  Number Y = max(dot(rad, vec3(0.2126, 0.7152, 0.0722)), 0.0);
  Number minC = min(rad.r, min(rad.g, rad.b));
  if (minC < 0.0) {
    Number t = Y / max(Y - minC, 1e-12);
    rad = mix(RadianceSpectrum(Y), rad, t);
  }
  Number tw = clamp((-0.04 - mu_s) / 0.10, 0.0, 1.0);
  if (tw > 0.0 && Y > 1e-12) {
    Number minRB = min(rad.r, rad.b);
    if (minRB > rad.g) {
      Number deficit = (minRB - rad.g) / max(minRB, 1e-12);
      Number pull = tw * smoothstep(0.35, 1.0, deficit) * 0.55;
      rad = mix(rad, RadianceSpectrum(Y), pull);
    }
  }
  return max(rad, RadianceSpectrum(0.0));
}
`;

export const BRUNETON_AERIAL_CLIP_GLSL = /* glsl */ `
vec2 RaySphereIntersections(const in Position camera, const in Direction direction, const in Length radius) {
  float b = 2.0 * dot(direction, camera);
  float c = dot(camera, camera) - radius * radius;
  float Q = sqrt(max(b * b - 4.0 * c, 0.0));
  return vec2(-b - Q, -b + Q) * 0.5;
}
bool AerialClipRay(const in AtmosphereParameters atmosphere, inout Position camera, inout Position point, out DimensionlessSpectrum transmittance) {
  transmittance = DimensionlessSpectrum(1.0);
  // 땅에 붙은 눈(1~수 m): 반지름 6360km 를 32비트로 들면 0.5m 단위로 끊기고 표 좌표의 r²−R² 가 상쇄 오차로 수십 % 틀림
  // → 눈 · 끝점 공기원근이 상쇄되지 않아 눈높이 근처 면에 보라 조각. 둘을 같은 높이만큼 올려 눈을 땅 위 50m 이상에서 계산.
  Length liftKm = max(0.0, 0.05 - (length(camera) - atmosphere.bottom_radius));
  if (liftKm > 0.0) { camera += normalize(camera) * liftKm; point += normalize(point) * liftKm; }
  Position ray = point - camera;
  Number tc = clamp(-dot(camera, ray) / max(dot(ray, ray), 1e-12), 0.0, 1.0);
  if (length(camera + tc * ray) > atmosphere.top_radius) return true;
  Direction view_ray = normalize(ray);
  Length bottom_radius = atmosphere.bottom_radius;
  bool camera_below = length(camera) < bottom_radius;
  bool point_below = length(point) < bottom_radius;
  vec2 t = RaySphereIntersections(camera, view_ray, bottom_radius);
  Position intersection = camera + view_ray * (camera_below ? t.y : t.x);
  camera = camera_below ? intersection : camera;
  point = point_below ? intersection : point;
  return camera_below && point_below;
}
Number HorizonClampMu(const in AtmosphereParameters atmosphere, Length r, Number mu, bool ray_r_mu_intersects_ground) {
  if (ray_r_mu_intersects_ground) return mu;
  Number mu_horizon = -sqrt(max(1.0 - (atmosphere.bottom_radius * atmosphere.bottom_radius) / (r * r), 0.0));
  return max(mu, mu_horizon + 0.004);
}
`;

/**
 * 수평선 근처 공기원근 — 시선을 따라 직접 적분(2026-12-17, 웹 하네스 재현: 성남 정오 · 나가사키 15:58 눈 300 m).
 * S(x)−T·S(p)(표 두 값의 차)는 수평선 근처에서 큰 값의 작은 차라 색이 틀어짐: 3 km 앞 평지가 20 km 산보다 밝은 보라 띠(1차),
 * 30 km 기준 경로로 비례 축소한 뒤에도 먼 산이 어느 하늘보다 진한 남보라(51,57,152 vs 지평선 173,175,196 · 물가 띠 R>G 보라).
 * 고침: 그 시선만 8 구간 직접 적분 — 구간마다 밀도 단면으로 소광, 해 투과(투과율 표) × (레일리 · 미 산란 × 위상),
 * 다중 산란은 그 높이 하늘 조도(조도 표) × 산란계수 / 2π(등방 근사), 구간 기여는 정확한 지수 적분 T·J·(1−e^(−σΔ))/σ.
 * 그늘 길이(shadow_length) 앞쪽 구간은 해 직사 산란만 뺌(하늘빛 산란은 남김). 수평선에서 먼(|μ − μ수평| > 0.12) 시선은 원래 표 식
 * (0.06~0.12 에서 부드럽게 넘김) — 표 식이 정확하고 적분 비용(표 읽기 16회)을 아낌.
 */
export const BRUNETON_AERIAL_STABLE_GLSL = /* glsl */ `
RadianceSpectrum GetSkyRadianceToPointStable(const in AtmosphereParameters atmosphere, const in TransmittanceTexture transmittance_texture, const in ReducedScatteringTexture scattering_texture, const in ReducedScatteringTexture single_mie_scattering_texture, const in IrradianceTexture irradiance_texture, Position camera, Position point, Length shadow_length, const in Direction sun_direction, vec3 sun_to_sky_lum_ratio, out DimensionlessSpectrum transmittance) {
  Length d = length(point - camera);
  Length r0 = length(camera);
  Direction v = (point - camera) / max(d, 1e-6 * km);
  Direction up0 = camera / max(r0, 1e-6 * km);
  Number mu0 = dot(up0, v);
  Number mu_s0 = dot(up0, sun_direction);
  Number mu_horizon = -sqrt(max(1.0 - (atmosphere.bottom_radius * atmosphere.bottom_radius) / (r0 * r0), 0.0));
  Number w = smoothstep(0.06, 0.12, abs(mu0 - mu_horizon));
  DimensionlessSpectrum t_lut = DimensionlessSpectrum(1.0);
  RadianceSpectrum direct = RadianceSpectrum(0.0);
  if (w > 0.0) direct = GetSkyRadianceToPointInternal(atmosphere, transmittance_texture, scattering_texture, single_mie_scattering_texture, camera, point, shadow_length, sun_direction, t_lut);
  if (w >= 1.0 || d < 1e-4 * km) { transmittance = t_lut; return direct; }
  Number nu = dot(v, sun_direction);
  InverseSolidAngle pr = RayleighPhaseFunction(nu);
  InverseSolidAngle pm = MiePhaseFunction(atmosphere.mie_phase_function_g, nu);
  Length dt = d / 8.0;
  DimensionlessSpectrum T = DimensionlessSpectrum(1.0);
  RadianceSpectrum L = RadianceSpectrum(0.0);
  DimensionlessSpectrum diffK = (DimensionlessSpectrum(1.0) + atmosphere.ground_albedo) * 0.07957747;
  // 15파장 CIE sRGB 모드(sun_to_sky_lum_ratio.r > 10)에서는 단파장(680/550/440nm) rayleigh_scattering 대신
  // CIE sRGB 유효 레일리 산란 비율(약 600/555/455nm)로 보정해 중거리 건물·먼 산의 R 부족(녹색 쏠림)을 막습니다.
  DimensionlessSpectrum rSpec = sun_to_sky_lum_ratio.r > 10.0
    ? DimensionlessSpectrum(1.65, 0.965, 0.875)
    : DimensionlessSpectrum(1.0);
  for (int i = 0; i < 8; ++i) {
    Length t = (float(i) + 0.5) * dt;
    Position x = camera + v * t;
    Length r = length(x);
    Length h = max(r - atmosphere.bottom_radius, 0.0);
    Number dR = GetProfileDensity(atmosphere.rayleigh_density, h);
    Number dM = GetProfileDensity(atmosphere.mie_density, h);
    DimensionlessSpectrum sR = atmosphere.rayleigh_scattering * rSpec * dR;
    DimensionlessSpectrum sM = atmosphere.mie_scattering * dM;
    DimensionlessSpectrum ext = sR + atmosphere.mie_extinction * dM + atmosphere.absorption_extinction * GetProfileDensity(atmosphere.absorption_density, h);
    DimensionlessSpectrum tSeg = exp(-ext * dt);
    Number mu_s = dot(x, sun_direction) / r;
    Number lit = t > shadow_length ? 1.0 : 0.0;
    RadianceSpectrum J = atmosphere.solar_irradiance * sun_to_sky_lum_ratio * GetTransmittanceToSun(atmosphere, transmittance_texture, r, mu_s) * lit * (sR * pr + sM * pm)
      + (sR + sM) * GetIrradiance(atmosphere, irradiance_texture, r, mu_s) * diffK;
    L += T * J * (DimensionlessSpectrum(1.0) - tSeg) / max(ext, DimensionlessSpectrum(1e-7));
    T *= tSeg;
  }
  // 수평선 근처(바다·초원거리 산맥): 등방 다중산란 근사가 실제 지평선 하늘보다 밝고 하얗게 과다 포화되는 것을 막고
  // 동일 방위 지평선 하늘 휘도(L_hor) × (1 - T) 이내로 자연스럽게 수렴시킵니다.
  // L_hor에는 shadow_length=0.0을 넘겨 15파장 지평선 하늘 색도를 보존합니다(구간 직사 차폐는 위 8-step 루프가 이미 처리).
  {
    Direction vHor = v - up0 * mu0;
    Number vHorLen = length(vHor);
    Number muHor = max(mu0, max(mu_horizon + 0.003, 0.008));
    Direction horDir = vHorLen > 1e-5
      ? normalize(vHor / vHorLen * sqrt(max(1.0 - muHor * muHor, 0.0)) + up0 * muHor)
      : v;
    DimensionlessSpectrum tHorUnused;
    RadianceSpectrum L_hor = GetSkyRadianceInternal(atmosphere, transmittance_texture, scattering_texture, single_mie_scattering_texture, camera, horDir, 0.0, sun_direction, tHorUnused);
    RadianceSpectrum L_anchor = L_hor * (DimensionlessSpectrum(1.0) - T);
    L = min(L, L_anchor);
  }
  transmittance = mix(T, t_lut, w);
  return ClampSpectralRadiance(mix(L, direct, w), mu_s0);
}
`;
