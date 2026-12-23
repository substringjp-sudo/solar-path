/**
 * postProcess.wgsl.ts — Phase 3 순수 WebGPU 후처리(블룸 · 자동 노출 · 섀도우 리프트 · ACES · sRGB)
 * 및 장노출 누적 합성(평균 / 라이트닝 별궤적) WGSL 셰이더.
 */

export const POST_PROCESS_WGSL = /* wgsl */ `
struct PostUniforms {
  // x: sunAltRad, y: exposureScale, z: shadowLift (0..1), w: bloomStrength (0..1)
  params: vec4<f32>,
  // x: invWidth, y: invHeight, z: unused, w: unused
  texel: vec4<f32>,
};

@group(0) @binding(0) var<uniform> post: PostUniforms;
@group(0) @binding(1) var hdrTex: texture_2d<f32>;
@group(0) @binding(2) var linearSamp: sampler;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vsMain(@builtin(vertex_index) vid: u32) -> VsOut {
  var corners = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0),
  );
  let p = corners[vid];
  var out: VsOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  // WebGPU 텍스처 UV는 상단 y=0, 하단 y=1 (NDC y=+1 → v=0)
  out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

fn acesFilmic(x: vec3<f32>) -> vec3<f32> {
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn brightPass(c: vec3<f32>, threshold: f32) -> vec3<f32> {
  let luma = dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
  let soft = max(luma - threshold, 0.0) / max(luma, 1e-4);
  return c * soft;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let dayExposure = mix(38.0, 2.2, smoothstep(-0.14, 0.18, post.params.x));
  let finalExposure = dayExposure * max(post.params.y, 0.05);

  let baseHdr = textureSampleLevel(hdrTex, linearSamp, in.uv, 0.0).rgb * finalExposure;

  // 태양 원반·강한 하이라이트용 경량 5-tap 블룸
  let bloomW = post.params.w;
  var bloom = vec3<f32>(0.0);
  if (bloomW > 0.001) {
    let dx = post.texel.x * 2.5;
    let dy = post.texel.y * 2.5;
    let b0 = brightPass(textureSampleLevel(hdrTex, linearSamp, in.uv + vec2<f32>( dx,  0.0), 0.0).rgb * finalExposure, 1.15);
    let b1 = brightPass(textureSampleLevel(hdrTex, linearSamp, in.uv + vec2<f32>(-dx,  0.0), 0.0).rgb * finalExposure, 1.15);
    let b2 = brightPass(textureSampleLevel(hdrTex, linearSamp, in.uv + vec2<f32>( 0.0,  dy), 0.0).rgb * finalExposure, 1.15);
    let b3 = brightPass(textureSampleLevel(hdrTex, linearSamp, in.uv + vec2<f32>( 0.0, -dy), 0.0).rgb * finalExposure, 1.15);
    let b4 = brightPass(textureSampleLevel(hdrTex, linearSamp, in.uv + vec2<f32>( dx,  dy), 0.0).rgb * finalExposure, 1.15);
    let b5 = brightPass(textureSampleLevel(hdrTex, linearSamp, in.uv + vec2<f32>(-dx, -dy), 0.0).rgb * finalExposure, 1.15);
    bloom = (b0 + b1 + b2 + b3 + b4 + b5) * (1.0 / 6.0) * bloomW;
  }

  var mapped = acesFilmic(baseHdr + bloom);

  // 장노출 암부 리프트(shadowLift)
  let lift = clamp(post.params.z, 0.0, 0.8);
  if (lift > 0.001) {
    mapped = clamp(mapped + (vec3<f32>(1.0) - mapped) * (lift * 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
  }

  let srgb = pow(max(mapped, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
  return vec4<f32>(srgb, 1.0);
}
`;

export const LONG_EXPOSURE_ACCUM_WGSL = /* wgsl */ `
struct AccumUniforms {
  // x: weight (1/stepIdx for average), y: mode (0=average, 1=lighten max), z: isFirst (1 on first step), w: unused
  params: vec4<f32>,
};

@group(0) @binding(0) var<uniform> acc: AccumUniforms;
@group(0) @binding(1) var prevTex: texture_2d<f32>;
@group(0) @binding(2) var currTex: texture_2d<f32>;
@group(0) @binding(3) var linearSamp: sampler;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vsMain(@builtin(vertex_index) vid: u32) -> VsOut {
  var corners = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0),
  );
  let p = corners[vid];
  var out: VsOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let curr = textureSampleLevel(currTex, linearSamp, in.uv, 0.0).rgb;
  if (acc.params.z > 0.5) {
    return vec4<f32>(curr, 1.0);
  }
  let prev = textureSampleLevel(prevTex, linearSamp, in.uv, 0.0).rgb;
  if (acc.params.y > 0.5) {
    // 별 궤적용 Lighten(최댓값) 누적
    return vec4<f32>(max(prev, curr), 1.0);
  }
  // 평균 노출 누적
  return vec4<f32>(mix(prev, curr, acc.params.x), 1.0);
}
`;
