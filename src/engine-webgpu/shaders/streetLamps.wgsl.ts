/**
 * streetLamps.wgsl.ts — 가로등: 400 m 안은 기둥 · 팔 · 갓 · 전구 입체, 밤 240 m ~ 30 km 는 빛점.
 * 모양 · 크기 · 색은 WebGL2 엔진(BuildingFieldShadersFar 의 LAMP_3D, BuildingFieldShaders 의 LAMP)과 같습니다.
 */
import { DECK_LIFT_M } from '../../utils/buildings/bridgeDecks';
import { WORLD_COMMON_WGSL } from './worldCommon.wgsl';

/** 밤 노출(×38) 기준 발광 세기 — 화면에서 전구가 희게 차는 값. */
const EMIT = 0.035;

/** 다리 상판 위 가로등이면 두 둑 고도를 보간해 DECK_LIFT_M 만큼 올리고, 아니면 지면 고도를 사용합니다. */
const LAMP_ELEV_WGSL = /* wgsl */ `
fn lampBaseElevM(xz: vec2<f32>, deckAB: vec4<f32>, deckT: f32) -> f32 {
  if (deckT < 0.5) {
    return sampleDemElevM(xz);
  }
  let h = mix(sampleDemElevM(deckAB.xy), sampleDemElevM(deckAB.zw), deckT - 1.0);
  return max(h, sampleDemElevM(xz)) + ${DECK_LIFT_M.toFixed(2)};
}
`;

export const LAMP_MESH_WGSL = /* wgsl */ `
${WORLD_COMMON_WGSL}
${LAMP_ELEV_WGSL}

struct LampVsIn {
  @location(0) local: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) part: f32,
  // xy: 기둥 자리(동, 남 m), zw: 도로 쪽 단위 방향
  @location(3) lamp: vec4<f32>,
  @location(4) deckAB: vec4<f32>,
  @location(5) deckT: f32,
};

struct LampVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) part: f32,
};

@vertex
fn vsMain(in: LampVsIn) -> LampVsOut {
  var out: LampVsOut;
  let d = length(in.lamp.xy);
  if (d < 0.4 || d > 400.0) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    return out;
  }
  let scale = 1.0 - smoothstep(300.0, 400.0, d);
  let f = in.lamp.zw;
  let r = vec2<f32>(-f.y, f.x);
  let l = in.local * scale;
  let xz = in.lamp.xy + f * l.x + r * l.z;
  let y = lampBaseElevM(in.lamp.xy, in.deckAB, in.deckT) + l.y - earthCurvatureDrop(in.lamp.xy);
  out.worldPos = vec3<f32>(xz.x, y, xz.y);
  out.pos = projectWorld(out.worldPos);
  let n = f * in.normal.x + r * in.normal.z;
  out.normal = vec3<f32>(n.x, in.normal.y, n.y);
  out.part = in.part;
  return out;
}

@fragment
fn fsMain(in: LampVsOut) -> @location(0) vec4<f32> {
  let n = normalize(in.normal);
  let light = computeBrunetonLighting(in.worldPos, max(in.worldPos.y, 0.0));
  let glow = world.building.y;
  let nl = max(dot(n, normalize(world.sun.xyz)), 0.0);
  let irr = light.sunIrr * nl + light.skyIrr * (0.55 + 0.45 * n.y);
  var rad: vec3<f32>;
  if (in.part > 0.5) {
    rad = vec3<f32>(0.42, 0.44, 0.48) * irr / PI
        + vec3<f32>(1.0, 0.78, 0.42) * (0.65 + 1.35 * glow) * step(0.001, glow) * ${EMIT};
  } else {
    // 갓 아랫면은 전구 빛을 받음
    let under = max(-n.y, 0.0);
    rad = vec3<f32>(0.055, 0.055, 0.058) * (0.78 + 0.22 * n.y) * irr / PI
        + vec3<f32>(0.32, 0.23, 0.12) * (glow * under * 0.45 * ${EMIT})
        + vec3<f32>(0.022, 0.023, 0.026) * (glow * (0.75 + 0.25 * max(n.y, 0.0)) * ${EMIT});
  }
  return vec4<f32>(applyAerialPerspective(rad, in.worldPos), 1.0);
}
`;

export const LAMP_GLOW_WGSL = /* wgsl */ `
${WORLD_COMMON_WGSL}
${LAMP_ELEV_WGSL}

struct GlowVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) q: vec2<f32>,
  // x: 세기, y: 등 갓 모양이 보이는 정도(가까울수록 1)
  @location(1) gain: vec2<f32>,
};

@vertex
fn vsMain(
  @builtin(vertex_index) vid: u32,
  @location(0) lamp: vec4<f32>,
  @location(1) deckAB: vec4<f32>,
  @location(2) deckT: f32,
) -> GlowVsOut {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0),
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, 1.0), vec2<f32>(-1.0, 1.0),
  );
  var out: GlowVsOut;
  out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  let xz = lamp.xy + lamp.zw * 1.45;
  let d = length(xz);
  if (d < 240.0 || d > 30500.0) { return out; }

  let worldPos = vec3<f32>(xz.x, lampBaseElevM(lamp.xy, deckAB, deckT) + 8.5 - earthCurvatureDrop(xz), xz.y);
  let clip = projectWorld(worldPos);
  if (clip.w < 1.0) { return out; }
  let elevSin = (worldPos.y - world.eye.y) / max(d, 1.0);
  let skyGuard = 1.0 - smoothstep(0.18, 0.28, elevSin);

  let px = max(world.building.w, 0.5);
  let zoom = clamp((1.0 / world.camUp.w) / 1.73205, 0.28, 3.0);
  let raw = px * (2600.0 / max(d, 260.0)) * zoom;
  let size = clamp(raw, 1.5 * px, 8.5 * px * clamp(sqrt(max(1.0, zoom)), 1.0, 1.85));
  let area = pow(min(1.0, raw / size), 1.75);
  let distGain = 1.0 / pow(1.0 + d * 0.001 / 3.2, 0.88);
  let extKm = max(world.haze.y, 0.0) + max(0.0, world.haze.x - 0.015) * 1.35 + 0.035;
  let haze = exp(-extKm * d * 0.001 * 0.8);
  let fade = (1.0 - smoothstep(26000.0, 30500.0, d)) * smoothstep(240.0, 330.0, d);

  let q = corners[vid];
  let vh = max(world.haze.w, 1.0);
  let ndcPx = vec2<f32>(size / (vh * world.camRight.w), size / vh);
  out.pos = vec4<f32>(clip.xy + q * ndcPx * clip.w, clip.z, clip.w);
  out.q = q;
  out.gain = vec2<f32>(world.building.y * area * distGain * haze * fade * skyGuard, 1.0 - smoothstep(1100.0, 2400.0, d));
  return out;
}

@fragment
fn fsMain(in: GlowVsOut) -> @location(0) vec4<f32> {
  let r2c = dot(in.q, in.q);
  if (r2c > 1.0 || in.gain.x <= 0.0) { discard; }
  let hoodW = in.gain.y;
  // 가까운 등은 갓 아래로만 빛이 퍼짐 (q.y 는 위가 +)
  let qy = -in.q.y;
  let bulb = mix(in.q, vec2<f32>(in.q.x * 0.85, (qy + 0.42) * 1.35), hoodW);
  let r2 = dot(bulb, bulb);
  let hood = mix(1.0, smoothstep(-0.22, 0.04, qy + 0.42), hoodW);
  let core = exp(-r2 * mix(18.0, 22.0, hoodW)) * hood;
  let halo = exp(-r2 * mix(4.4, 5.2, hoodW)) * mix(0.2, 1.0, hood);
  let col = vec3<f32>(1.0, 0.93, 0.78) * core + vec3<f32>(1.0, 0.56, 0.16) * (halo * 0.72);
  return vec4<f32>(col * (in.gain.x * ${EMIT}), 1.0);
}
`;
