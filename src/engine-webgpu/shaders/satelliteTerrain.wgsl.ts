/**
 * satelliteTerrain.wgsl.ts — 순수 WebGPU 위성 모드 3D 과장 DEM 지형 메시 셰이더.
 *
 * - 정점은 지구 중심 직교좌표(km, `earthDir(lat, lon) * (R_EARTH + elevKm * exag)`)를 사용해
 *   아래에 깔린 해석적 지구본(`earthGlobe.wgsl.ts`)과 곡률·시야각이 1:1로 맞물립니다.
 * - 가장자리 페더링으로 고해상도 Esri 위성 타일 블록이 지구본 바다/대륙 위에 이음새 없이 녹아듭니다.
 */

export const SATELLITE_TERRAIN_WGSL = /* wgsl */ `
struct SatUniforms {
  // x=width, y=height, z=fovTanY, w=exagScale
  viewport: vec4<f32>,
  // xyz=camPos (km), w=altKm
  camPos: vec4<f32>,
  // xyz=camFwd, w=timeSec
  camFwd: vec4<f32>,
  // xyz=camRight, w=blockOpacity (0..1)
  camRight: vec4<f32>,
  // xyz=camUp, w=hasImagery (0/1)
  camUp: vec4<f32>,
  // xyz=subsolar unit vector, w=pad
  sunDir: vec4<f32>,
  // xyz=home beacon unit vector, w=showHomePin (0/1)
  homeDir: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: SatUniforms;
@group(0) @binding(1) var sampLinear: sampler;
@group(0) @binding(2) var imageryTex: texture_2d<f32>;

const R_EARTH: f32 = 6371.0;

struct VsIn {
  @location(0) pos: vec3<f32>,   // 지구 중심 단위방향 * R_EARTH (km) + 법선 방향 고도 오프셋은 elevKm 로 분리
  @location(1) normal: vec3<f32>,// 실제 과장 지형 법선(지구 중심 좌표계)
  @location(2) uvElev: vec4<f32>,// x=u, y=v, z=elevKm, w=landFlag(0=sea, 1=land)
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) worldPos: vec3<f32>,
  @location(2) worldNormal: vec3<f32>,
  @location(3) elevLand: vec2<f32>,
};

@vertex
fn vsMain(in: VsIn) -> VsOut {
  let baseDir = normalize(in.pos);
  let elevOffset = max(0.0, in.uvElev.z) * u.viewport.w;
  let worldPos = baseDir * (R_EARTH + elevOffset);

  let rel = worldPos - u.camPos.xyz;
  let vx = dot(rel, u.camRight.xyz);
  let vy = dot(rel, u.camUp.xyz);
  let vz = dot(rel, u.camFwd.xyz);

  let aspect = u.viewport.x / max(1.0, u.viewport.y);
  let tanY = u.viewport.z;
  let zNear = 0.5;
  let zFar = 3500.0;

  let ndcX = vx / max(0.001, vz * aspect * tanY);
  let ndcY = vy / max(0.001, vz * tanY);
  // Reverse-Z depth [0..1] (near=1, far=0)
  let ndcZ = select(
    clamp(zNear / max(zNear, vz), 0.0, 1.0),
    -1.0,
    vz <= zNear,
  );

  var out: VsOut;
  out.clipPos = vec4<f32>(ndcX * max(vz, zNear), ndcY * max(vz, zNear), ndcZ * max(vz, zNear), max(vz, zNear));
  if (vz <= zNear) {
    out.clipPos = vec4<f32>(0.0, 0.0, -2.0, 1.0);
  }
  out.uv = in.uvElev.xy;
  out.worldPos = worldPos;
  out.worldNormal = normalize(in.normal);
  out.elevLand = in.uvElev.zw;
  return out;
}

fn srgbEncode(x: vec3<f32>) -> vec3<f32> {
  let c = max(x, vec3<f32>(0.0));
  let mapped = c / (c + vec3<f32>(0.85));
  return pow(clamp(mapped * 1.18, vec3<f32>(0.0), vec3<f32>(1.0)), vec3<f32>(1.0 / 2.2));
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  // 타일 블록 가장자리 부드러운 페더링 (지구본과 자연스럽게 결합)
  let edge = max(abs(in.uv.x - 0.5), abs(in.uv.y - 0.5));
  let edgeAlpha = (1.0 - smoothstep(0.36, 0.495, edge)) * u.camRight.w;
  if (edgeAlpha <= 0.005) {
    discard;
  }

  let surfDir = normalize(in.worldPos);
  let sun = normalize(u.sunDir.xyz);
  let viewVec = u.camPos.xyz - in.worldPos;
  let distKm = length(viewVec);
  let viewDir = viewVec / max(0.001, distKm);
  let nv = max(dot(surfDir, viewDir), 0.0);

  var alb = vec3<f32>(0.025, 0.082, 0.145);
  if (u.camUp.w > 0.5) {
    let texSrgb = textureSampleLevel(imageryTex, sampLinear, in.uv, 0.0).rgb;
    alb = pow(max(texSrgb, vec3<f32>(0.0)), vec3<f32>(2.2)) * 1.06;
  }

  let sunDot = dot(surfDir, sun);
  let ndl = max(dot(in.worldNormal, sun), 0.0);
  let twilight = smoothstep(-0.14, 0.12, sunDot);
  let sunsetBand = exp(-sunDot * sunDot * 52.0);
  let sunCol = mix(vec3<f32>(1.0, 0.96, 0.90), vec3<f32>(1.0, 0.54, 0.24), sunsetBand * 0.72);

  // 지형 기복 음영 (DEM 법선 기반)
  var col = alb * (0.025 + (0.14 * twilight + 1.42 * ndl) * sunCol);

  // 해수면(저고도) 태양 반사 하이라이트
  if (in.elevLand.y < 0.5 && sunDot > -0.02) {
    let halfV = normalize(sun + viewDir);
    let spec = pow(max(dot(surfDir, halfV), 0.0), 72.0);
    col += sunCol * spec * 0.35 * smoothstep(-0.02, 0.18, sunDot);
  }

  // 대기 원근 산란(수평선 쪽 푸른 연무)
  let hazeDist = 1.0 - exp(-distKm / 460.0);
  let hazeAmt = clamp(hazeDist * (0.28 + 0.65 * (1.0 - nv)) * (0.25 + 0.75 * smoothstep(20.0, 200.0, u.camPos.w)), 0.0, 0.72);
  let hazeCol = mix(vec3<f32>(0.22, 0.52, 0.98), vec3<f32>(0.98, 0.52, 0.24), sunsetBand * 0.68) * (0.08 + 0.72 * twilight);
  col = mix(col, hazeCol, hazeAmt);

  // 현재 위치 시안 비콘 핀
  if (u.homeDir.w > 0.5) {
    let hd = acos(clamp(dot(surfDir, normalize(u.homeDir.xyz)), -1.0, 1.0));
    let pinR = clamp(u.camPos.w / 14000.0, 0.0010, 0.0065);
    let core = 1.0 - smoothstep(pinR * 0.45, pinR * 0.85, hd);
    let pulse = 0.5 + 0.5 * sin(u.camFwd.w * 2.8);
    let ringR = pinR * (1.7 + 1.2 * pulse);
    let rX = (hd - ringR) / (pinR * 0.28);
    let ring = exp(-(rX * rX)) * (1.0 - pulse * 0.45);
    col = mix(col, vec3<f32>(0.22, 0.82, 1.0) * 1.6, clamp(core + ring * 0.7, 0.0, 1.0));
  }

  return vec4<f32>(srgbEncode(col), edgeAlpha);
}
`;
