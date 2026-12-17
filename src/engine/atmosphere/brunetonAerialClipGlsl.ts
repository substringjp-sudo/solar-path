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
 * 짧은 수평 경로의 공기원근(2026-12-17, 웹 하네스 재현: 성남 수정구 눈 1.6 m · 정오).
 * S(x)−T·S(p) 는 수평선 근처에서 두 큰 값의 작은 차라, 3 km 앞 평지의 산란광이 20 km 먼 산보다 크게 나왔음(보라 띠 · 가까운 경사의 노란 조각).
 * 고침: 같은 방위 기준 시선(땅 · 수평선에 붙으면 수평선 + 0.01 로 올림)의 30 km 산란광을 믿을 만한 값으로 쓰고, 밀도 적분으로 구한 투과율로
 * L(d) = L(기준) · (1 − T(d)) / (1 − T(기준)) 만큼 줄임(파장별 — 경로 위 공기가 고르게 비춰질 때의 정확한 비).
 * 수평선에서 먼(|μ − μ수평| > 0.12) 시선과 30 km 밖은 원래 식 그대로(18~30 km · 0.06~0.12 에서 부드럽게 넘김).
 */
export const BRUNETON_AERIAL_STABLE_GLSL = /* glsl */ `
DimensionlessSpectrum AerialSegmentTransmittance(const in AtmosphereParameters atmosphere, Position camera, Direction v, Length d) {
  Length r = length(camera); Length rmu = dot(camera, v);
  DimensionlessSpectrum tau = DimensionlessSpectrum(0.0);
  for (int i = 0; i < 3; ++i) {
    Length t = d * 0.5 * float(i);
    Length h = sqrt(max(t * t + 2.0 * rmu * t + r * r, 0.0)) - atmosphere.bottom_radius;
    Number w = i == 1 ? 4.0 : 1.0;
    tau += w * (atmosphere.rayleigh_scattering * GetProfileDensity(atmosphere.rayleigh_density, h) + atmosphere.mie_extinction * GetProfileDensity(atmosphere.mie_density, h) + atmosphere.absorption_extinction * GetProfileDensity(atmosphere.absorption_density, h));
  }
  return exp(-tau * d / 6.0);
}
RadianceSpectrum GetSkyRadianceToPointStable(const in AtmosphereParameters atmosphere, const in TransmittanceTexture transmittance_texture, const in ReducedScatteringTexture scattering_texture, const in ReducedScatteringTexture single_mie_scattering_texture, Position camera, Position point, Length shadow_length, const in Direction sun_direction, out DimensionlessSpectrum transmittance) {
  RadianceSpectrum direct = GetSkyRadianceToPointInternal(atmosphere, transmittance_texture, scattering_texture, single_mie_scattering_texture, camera, point, shadow_length, sun_direction, transmittance);
  const Length D_REF = 30.0 * km;
  Length d = length(point - camera);
  if (d >= D_REF || d < 1e-4 * km) return direct;
  Direction v = (point - camera) / d;
  Length r = length(camera); Length rmu = dot(camera, v);
  Number mu_horizon = -sqrt(max(1.0 - (atmosphere.bottom_radius * atmosphere.bottom_radius) / (r * r), 0.0));
  Number w = max(smoothstep(0.6 * D_REF, D_REF, d), smoothstep(0.06, 0.12, abs(rmu / r - mu_horizon)));
  if (w >= 1.0) return direct;
  // 기준 시선: 땅(해수면 구)에 닿거나 수평선에 붙은 시선은 같은 방위로 수평선 + 0.01 까지 올림 — 30 km 를 땅에 막히지 않고 감(수평 근처라 해와의 각 · 산란원은 같음).
  Direction up = camera / r;
  Number mu_ref = mu_horizon + 0.01;
  Direction hz = v - up * (rmu / r);
  Direction v_ref = (rmu / r < mu_ref && dot(hz, hz) > 1e-12) ? normalize(hz) * sqrt(max(1.0 - mu_ref * mu_ref, 0.0)) + up * mu_ref : v;
  DimensionlessSpectrum t_ref_lut;
  RadianceSpectrum in_ref = GetSkyRadianceToPointInternal(atmosphere, transmittance_texture, scattering_texture, single_mie_scattering_texture, camera, camera + v_ref * D_REF, shadow_length * D_REF / d, sun_direction, t_ref_lut);
  DimensionlessSpectrum t_d = AerialSegmentTransmittance(atmosphere, camera, v, d);
  DimensionlessSpectrum t_ref = AerialSegmentTransmittance(atmosphere, camera, v_ref, D_REF);
  RadianceSpectrum scaled = in_ref * (1.0 - t_d) / max(1.0 - t_ref, DimensionlessSpectrum(1e-5));
  transmittance = mix(t_d, transmittance, w);
  return mix(scaled, direct, w);
}
`;
