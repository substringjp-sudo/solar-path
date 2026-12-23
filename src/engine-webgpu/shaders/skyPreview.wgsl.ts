/**
 * skyPreview.wgsl.ts — Phase 0 WebGPU 검증용 WGSL 하늘 셰이더.
 *
 * 풀스크린 삼각형 1개로 카메라 방위·고도·시야각에서 월드 시선 벡터를 복원하고,
 * 태양 고도/방위에 따른 레일리·미 산란 근사 하늘 그라데이션·태양 원반·지평선을 그립니다.
 * Phase 1에서 Bruneton 3D LUT Compute 패스로 교체됩니다.
 */

export const SKY_PREVIEW_WGSL = /* wgsl */ `
struct SkyUniforms {
  // x: camAzRad, y: camElRad, z: tanHalfFovY, w: aspect
  cam: vec4<f32>,
  // x: sunDir.x, y: sunDir.y, z: sunDir.z, w: sunAltRad
  sun: vec4<f32>,
  // x: exposureScale, y: timeSec, z: width, w: height
  misc: vec4<f32>,
};

@group(0) @binding(0)
var<uniform> u: SkyUniforms;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
};

@vertex
fn vsMain(@builtin(vertex_index) vid: u32) -> VsOut {
  // 버텍스 버퍼 없이 화면 전체를 덮는 단일 삼각형
  var corners = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0),
  );
  let p = corners[vid];
  var out: VsOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.ndc = p;
  return out;
}

fn acesToneMap(x: vec3<f32>) -> vec3<f32> {
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn cameraRay(ndc: vec2<f32>) -> vec3<f32> {
  // 북(+Z), 동(+X), 천정(+Y) 기준 구면 좌표
  let az = u.cam.x;
  let el = u.cam.y;
  let cosEl = cos(el);
  let fwd = vec3<f32>(sin(az) * cosEl, sin(el), cos(az) * cosEl);
  let right = normalize(vec3<f32>(cos(az), 0.0, -sin(az)));
  let up = normalize(cross(right, fwd));

  let tanY = u.cam.z;
  let tanX = tanY * u.cam.w;
  return normalize(fwd + right * (ndc.x * tanX) + up * (ndc.y * tanY));
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let rd = cameraRay(in.ndc);
  let sunDir = normalize(u.sun.xyz);
  let sunAlt = u.sun.w; // rad

  // 낮 / 박명 / 밤 가중치
  let dayT = smoothstep(-0.08, 0.28, sunAlt);
  let twilightT = smoothstep(-0.22, 0.02, sunAlt) * (1.0 - smoothstep(0.04, 0.30, sunAlt));
  let nightT = 1.0 - smoothstep(-0.18, 0.04, sunAlt);

  let y = rd.y;
  let horizonFade = pow(1.0 - clamp(abs(y), 0.0, 1.0), 3.6);
  let upT = clamp(y, 0.0, 1.0);

  // 기본 하늘 팔레트 (선형 색공간 근사)
  let dayZenith = vec3<f32>(0.075, 0.22, 0.58);
  let dayHorizon = vec3<f32>(0.52, 0.72, 0.92);
  let twiZenith = vec3<f32>(0.055, 0.095, 0.24);
  let twiHorizon = vec3<f32>(0.92, 0.36, 0.14);
  let nightZenith = vec3<f32>(0.004, 0.008, 0.022);
  let nightHorizon = vec3<f32>(0.018, 0.028, 0.055);

  let zenith = dayZenith * dayT + twiZenith * twilightT + nightZenith * nightT;
  let horizon = dayHorizon * dayT + twiHorizon * twilightT + nightHorizon * nightT;
  var col = mix(zenith, horizon, pow(1.0 - upT, 2.2));

  // 태양 방향 미 산란 글로우 + 태양 원반
  let mu = max(dot(rd, sunDir), 0.0);
  let mieGlow = pow(mu, 8.0) * (0.28 * dayT + 0.65 * twilightT)
              + pow(mu, 64.0) * (0.85 * dayT + 1.15 * twilightT);
  let sunTint = mix(vec3<f32>(1.0, 0.42, 0.14), vec3<f32>(1.0, 0.95, 0.86), smoothstep(-0.02, 0.25, sunAlt));
  col = col + sunTint * mieGlow * (0.45 + 0.55 * horizonFade);

  // 태양 원반 (시지름 약 0.53도)
  let sunVis = smoothstep(-0.015, 0.01, sunAlt);
  let disc = smoothstep(0.99982, 0.99993, dot(rd, sunDir)) * sunVis;
  col = col + sunTint * disc * 18.0;

  // 지평선 아래는 임시 지면 실루엣 (Phase 2에서 DEM 지형으로 교체)
  if (y < 0.0) {
    let groundBase = mix(vec3<f32>(0.008, 0.012, 0.020), vec3<f32>(0.07, 0.09, 0.11), dayT);
    let groundFog = mix(groundBase, horizon * 0.65, exp(y * 18.0));
    col = groundFog;
  }

  // 지평선 미세 가이드 라인
  let hLine = exp(-abs(y) * 280.0) * 0.12;
  col = col + vec3<f32>(0.4, 0.72, 1.0) * hLine;

  let exposed = col * max(u.misc.x, 0.05);
  let mapped = acesToneMap(exposed);
  let srgb = pow(mapped, vec3<f32>(1.0 / 2.2));
  return vec4<f32>(srgb, 1.0);
}
`;
