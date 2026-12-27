/**
 * precipitation.wgsl.ts — Phase 3 순수 WebGPU 강수(비 / 눈) 다층 오버레이 셰이더.
 *
 * - 비 · 눈 비율(precipPhase)에 따라 강우(바람에 기울어진 빗줄기)와 강설(부드럽게 흔들리며 내리는 눈송이) 자동 전환
 * - 3개 깊이 레이어로 원근감 있는 입체 강수 표현, 카메라 방위·고도각·바람 연동
 * - Bruneton 하늘·태양 조도 기반 선형 HDR 복사휘도 출력(가산 블렌딩)
 */
import { PIPELINE_THRESHOLDS } from '../../engine/volumetric/pipelineThresholds';
import { BRUNETON_COMMON_WGSL } from './brunetonCommon.wgsl';

const NIGHT_W = PIPELINE_THRESHOLDS.sun.nightW;

export const PRECIPITATION_WGSL = /* wgsl */ `
${BRUNETON_COMMON_WGSL}

struct PrecipUniforms {
  // x: camAzRad, y: camElRad, z: aspect, w: timeSec
  camTime: vec4<f32>,
  // xyz: sunDir, w: sunAltRad
  sun: vec4<f32>,
  // x: precipIntensity (0..1), y: snowFactor (0=비, 1=눈), z: windSlant (-0.5..0.5), w: moonFraction
  wx: vec4<f32>,
};

@group(0) @binding(0) var<uniform> atm: AtmosphereParams;
@group(0) @binding(1) var<uniform> precip: PrecipUniforms;
@group(0) @binding(2) var transmittanceTex: texture_2d<f32>;
@group(0) @binding(3) var irradianceTex: texture_2d<f32>;
@group(0) @binding(4) var linearSamp: sampler;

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
  out.uv = p * 0.5 + 0.5;
  return out;
}

fn pHash21(p: vec2<f32>) -> f32 {
  var q = fract(p * vec2<f32>(234.34, 435.345));
  q += dot(q, q + 34.23);
  return fract(q.x * q.y);
}

fn rainLayer(uv: vec2<f32>, scale: vec2<f32>, speed: f32, slant: f32, timeSec: f32, density: f32) -> f32 {
  let tilted = vec2<f32>(uv.x + uv.y * slant, uv.y);
  var p = tilted * scale;
  p.y += timeSec * speed;
  let cell = floor(p);
  let f = fract(p);
  let rnd = pHash21(cell);
  if (rnd < (1.0 - density)) { return 0.0; }

  let xPos = 0.2 + 0.6 * fract(rnd * 17.31);
  let dx = abs(f.x - xPos);
  let streakX = smoothstep(0.055, 0.008, dx);
  let streakY = smoothstep(0.0, 0.25, f.y) * smoothstep(1.0, 0.55, f.y);
  return streakX * streakY * (0.45 + 0.55 * fract(rnd * 7.13));
}

fn snowLayer(uv: vec2<f32>, scale: f32, speed: f32, slant: f32, timeSec: f32, density: f32) -> f32 {
  let sway = sin(uv.y * 5.0 + timeSec * 1.4 + scale) * 0.035;
  var p = vec2<f32>(uv.x + uv.y * slant * 0.55 + sway, uv.y) * scale;
  p.y += timeSec * speed;
  let cell = floor(p);
  let f = fract(p);
  let rnd = pHash21(cell);
  if (rnd < (1.0 - density)) { return 0.0; }

  let center = vec2<f32>(0.2 + 0.6 * fract(rnd * 13.7), 0.2 + 0.6 * fract(rnd * 29.3));
  let d = length(f - center);
  let r = mix(0.08, 0.19, fract(rnd * 5.17));
  return smoothstep(r, r * 0.25, d) * (0.55 + 0.45 * fract(rnd * 11.3));
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let intensity = clamp(precip.wx.x, 0.0, 1.0);
  if (intensity <= 0.005) {
    return vec4<f32>(0.0);
  }

  let snowF = clamp(precip.wx.y, 0.0, 1.0);
  let slant = precip.wx.z;
  let t = precip.camTime.w;
  let aspect = precip.camTime.z;
  // 카메라 방위에 따라 강수 패턴이 자연스럽게 회전
  let uv = vec2<f32>(in.uv.x * aspect + precip.camTime.x * 0.45, in.uv.y + precip.camTime.y * 0.35);

  var rainAmt = 0.0;
  if (snowF < 0.98) {
    let dens = mix(0.16, 0.52, intensity);
    rainAmt += rainLayer(uv, vec2<f32>(42.0, 9.0), 11.5, slant, t, dens) * 0.55;
    rainAmt += rainLayer(uv + vec2<f32>(3.7, 1.2), vec2<f32>(68.0, 14.0), 15.0, slant * 0.85, t, dens * 0.85) * 0.32;
    rainAmt += rainLayer(uv + vec2<f32>(7.1, 5.4), vec2<f32>(104.0, 20.0), 19.0, slant * 0.7, t, dens * 0.7) * 0.18;
  }

  var snowAmt = 0.0;
  if (snowF > 0.02) {
    let dens = mix(0.14, 0.48, intensity);
    snowAmt += snowLayer(uv, 14.0, 1.15, slant, t, dens) * 0.62;
    snowAmt += snowLayer(uv + vec2<f32>(4.3, 2.1), 24.0, 0.85, slant * 0.8, t, dens * 0.85) * 0.38;
    snowAmt += snowLayer(uv + vec2<f32>(9.2, 6.7), 38.0, 0.62, slant * 0.6, t, dens * 0.7) * 0.22;
  }

  let amount = mix(rainAmt, snowAmt, snowF) * intensity;
  if (amount <= 0.001) {
    return vec4<f32>(0.0);
  }

  // Bruneton 조도로 빗줄기/눈송이 밝기 동기화 (낮엔 밝은 백색, 밤엔 은은한 달빛/도시광 반사)
  let botR = atm.radiiAndMieG.x;
  let muS = clampCosine(precip.sun.y);
  let skyIrr = sampleIrradiance2D(atm, irradianceTex, linearSamp, botR + 0.05, muS) * atm.skyRadToLum.xyz;
  let sunIrr = atm.solarAndRadius.xyz * getTransmittanceToSun(atm, transmittanceTex, linearSamp, botR + 0.05, muS)
             * atm.sunRadToLum.xyz * max(precip.sun.y, 0.0);
  let nightW = 1.0 - smoothstep(${NIGHT_W[0].toFixed(2)}, ${NIGHT_W[1].toFixed(2)}, precip.sun.w);
  let nightGlow = vec3<f32>(0.0016, 0.0020, 0.0028) * (0.4 + 0.6 * precip.wx.w) * nightW;

  let litBase = (skyIrr + sunIrr * 0.45) * (1.0 / PI) + nightGlow;
  let precipTint = mix(vec3<f32>(0.76, 0.84, 0.94), vec3<f32>(0.96, 0.98, 1.0), snowF);
  let col = litBase * precipTint * amount * mix(0.42, 0.78, snowF);

  return vec4<f32>(col, 1.0);
}
`;
