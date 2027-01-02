/**
 * postProcess.wgsl.ts — 후처리(노출 · 톤 곡선 · 블룸 · 암부 올림)와 장노출 누적 합성(평균 / 라이트닝 별궤적) WGSL 셰이더.
 *
 * 톤 곡선은 앱 GLSL(volWebComposer.TONE_COMMON_GLSL)을 옮긴 것, 노출은 WebGpuSkyLight(표 노출) × 측광 배율 텍스처.
 */
import { TONE_MAP } from './cloudWeather.generated';

export const POST_PROCESS_WGSL = /* wgsl */ `
struct PostUniforms {
  // x: 노출(측광 전), y: focusBlur (0..1, 망원 리포커스 디포커스 강도), z: shadowLift (0..1), w: bloomStrength (0..1)
  params: vec4<f32>,
  // x: invWidth, y: invHeight, z: dpr (CSS 픽셀 기준 블러 반경 보정), w: unused
  texel: vec4<f32>,
};

@group(0) @binding(0) var<uniform> post: PostUniforms;
@group(0) @binding(1) var hdrTex: texture_2d<f32>;
@group(0) @binding(2) var linearSamp: sampler;
@group(0) @binding(4) var gainTex: texture_2d<f32>;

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

${TONE_MAP.wgsl}

fn brightPass(uv: vec2<f32>, exposure: f32) -> vec3<f32> {
  let c = textureSampleLevel(hdrTex, linearSamp, uv, 0.0).rgb * exposure;
  let luma = dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
  let excess = max(luma - 1.35, 0.0);
  return c * (excess / (1.0 + 0.35 * excess) / max(luma, 1e-4));
}

// 망원 렌즈 초점 재조정(리포커스)용 선형 HDR 12-tap 원형 디포커스
const FOCUS_DISK = array<vec2<f32>, 12>(
  vec2<f32>( 0.326, -0.406),
  vec2<f32>(-0.840, -0.074),
  vec2<f32>(-0.696,  0.457),
  vec2<f32>(-0.203,  0.621),
  vec2<f32>( 0.962, -0.195),
  vec2<f32>( 0.473, -0.480),
  vec2<f32>( 0.519,  0.767),
  vec2<f32>( 0.185, -0.893),
  vec2<f32>( 0.507,  0.064),
  vec2<f32>( 0.896,  0.412),
  vec2<f32>(-0.322, -0.933),
  vec2<f32>(-0.792, -0.598),
);

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let exposure = post.params.x * textureLoad(gainTex, vec2<i32>(0, 0), 0).r;
  var hdr = textureSampleLevel(hdrTex, linearSamp, in.uv, 0.0).rgb * exposure;
  let focusBlur = clamp(post.params.y, 0.0, 1.0);
  if (focusBlur > 0.002) {
    let blurPx = focusBlur * 7.5 * max(1.0, post.texel.z);
    let stepUv = post.texel.xy * blurPx;
    var acc = hdr * 0.16;
    var wSum: f32 = 0.16;
    for (var i: i32 = 0; i < 12; i = i + 1) {
      let sUv = clamp(in.uv + FOCUS_DISK[i] * stepUv, vec2<f32>(0.001), vec2<f32>(0.999));
      acc += textureSampleLevel(hdrTex, linearSamp, sUv, 0.0).rgb * exposure * 0.07;
      wSum += 0.07;
    }
    hdr = acc / wSum;
  }

  // 태양 원반 · 아주 밝은 점 둘레의 가벼운 번짐 + 밝은 하늘↔어두운 실루엣 경계 1~2px 빛 번짐
  let d = post.texel.xy * 2.5;
  let b0 = brightPass(in.uv + vec2<f32>(d.x, 0.0), exposure);
  let b1 = brightPass(in.uv - vec2<f32>(d.x, 0.0), exposure);
  let b2 = brightPass(in.uv + vec2<f32>(0.0, d.y), exposure);
  let b3 = brightPass(in.uv - vec2<f32>(0.0, d.y), exposure);
  let b4 = brightPass(in.uv + d, exposure);
  let b5 = brightPass(in.uv - d, exposure);
  let bAvg = (b0 + b1 + b2 + b3 + b4 + b5) * (1.0 / 6.0);
  let hdrLuma = dot(hdr, vec3<f32>(0.2126, 0.7152, 0.0722));
  let bLuma = dot(bAvg, vec3<f32>(0.2126, 0.7152, 0.0722));
  let silHal = smoothstep(0.08, 0.45, bLuma - hdrLuma) * 0.08;
  hdr += bAvg * (post.params.w + silHal);

  var mapped = volToneChromaMap(hdr);

  // 장노출 암부 올림(shadowLift) + 8-bit sRGB 하늘 그라데이션 밴딩 억제용 삼각 IGN 디더링
  mapped += (vec3<f32>(1.0) - mapped) * (clamp(post.params.z, 0.0, 0.8) * 0.14);
  let n1 = fract(52.9829189 * fract(dot(in.pos.xy, vec2<f32>(0.06711056, 0.00583715))));
  let n2 = fract(52.9829189 * fract(dot(in.pos.xy + vec2<f32>(17.0, 31.0), vec2<f32>(0.06711056, 0.00583715))));
  let dither = (n1 + n2 - 1.0) * (0.75 / 255.0);
  return vec4<f32>(clamp(volLinearToSrgb(mapped) + vec3<f32>(dither), vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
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
