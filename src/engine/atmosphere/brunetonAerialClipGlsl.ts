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
