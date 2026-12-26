/**
 * 구름 아래 공기 그늘의 지역 분포(앱 airRegion.ts 와 같은 표 · 같은 적분 식 volRegSeg) — 월드 · 구름 셰이더가 각자의 균일변수로 씀. CLOUD_GROUND 뒤에 둡니다.
 * airOn.x = 표 있음, air[k] = 방위 k × 45°(북 → 동)의 (그늘 50 km, 140 km, 확산광 몫 50 km, 140 km). obs = 관측점의 (그늘, 확산광 몫).
 */
export const airRegionWgsl = (u: string, obs: string): string => /* wgsl */ `
// rd 방향(+X 동, +Z 남) 거리 d0 ~ d1 km 공기의 평균 (구름 그늘, 확산광 몫)
fn regionalAir(rd: vec3<f32>, d0: f32, d1: f32) -> vec2<f32> {
  var c = ${obs};
  if (${u}.airOn.x > 0.5) {
    let en = vec2<f32>(rd.x, -rd.z);
    let az = volRegAz(en);
    let i = i32(az.x);
    let q = mix(${u}.air[i], ${u}.air[(i + 1) % 8], az.y);
    let r0 = d0 * length(en);
    c = volRegSeg(q, c, r0, max(d1 * length(en), r0 + 0.05));
  }
  return clamp(c, vec2<f32>(0.0), vec2<f32>(1.0));
}
`;

/** 균일변수 끝에 붙이는 자리(36칸)를 채움 */
export function writeAirRegion(d: Float32Array, offset: number, q: readonly number[] | null | undefined): void {
  d[offset] = q ? 1 : 0;
  if (q) d.set(q, offset + 4);
}
export const AIR_REGION_FLOATS = 36;
