/**
 * streetLamps.wgsl.ts — 가로등: 400 m 안은 기둥 · 팔 · 갓 · 전구 입체, 밤 240 m ~ 30 km 는 빛점.
 * 모양 · 크기 · 색은 WebGL2 엔진(BuildingFieldShadersFar 의 LAMP_3D, BuildingFieldShaders 의 LAMP)과 같습니다.
 */
import { DECK_ABS_T_BASE, DECK_ABS_T_THRESHOLD, DECK_LIFT_M } from '../../utils/buildings/bridgeDecks';
import { WORLD_COMMON_WGSL } from './worldCommon.wgsl';

/** 밤 노출(×38) 기준 발광 세기 — 화면에서 전구가 희게 차는 값. */
const EMIT = 0.035;

/** 다리·고가 상판 위 가로등이면 상판 높이에 DECK_LIFT_M 을 더해 올리고, 아니면 지면 고도를 사용합니다. */
const LAMP_ELEV_WGSL = /* wgsl */ `
fn lampBaseElevM(xz: vec2<f32>, deckAB: vec4<f32>, deckT: f32) -> f32 {
  if (deckT < 0.5) {
    return sampleDemElevM(xz);
  }
  if (deckT >= ${DECK_ABS_T_THRESHOLD.toFixed(1)}) {
    return (deckT - ${DECK_ABS_T_BASE.toFixed(1)}) + ${DECK_LIFT_M.toFixed(2)};
  }
  if (deckT >= 2.5) {
    let h = sampleDemElevM(deckAB.xy) + (deckT - 3.0);
    return h + ${DECK_LIFT_M.toFixed(2)};
  }
  let h = mix(sampleDemElevM(deckAB.xy), sampleDemElevM(deckAB.zw), deckT - 1.0);
  return h + ${DECK_LIFT_M.toFixed(2)};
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
  @location(3) seedInfo: vec3<f32>,
  @location(4) cardUv: vec2<f32>,
};

fn clumpPuff(uv: vec2<f32>, c: vec2<f32>, rad: vec2<f32>, phase: f32) -> f32 {
  let d = (uv - c) / rad;
  let ang = atan2(d.y, d.x);
  let wobble = 1.0 + 0.085 * sin(ang * 7.0 + phase) + 0.055 * cos(ang * 13.0 - phase * 1.7);
  return length(d) / wobble;
}

fn clumpDapple(uv: vec2<f32>, ph: f32) -> f32 {
  let n1 = sin(uv.x * 16.0 + ph) * cos(uv.y * 15.0 - ph * 0.7);
  let n2 = sin((uv.x * 29.0 - uv.y * 23.0) + ph * 1.9);
  let n3 = cos((uv.x * 43.0 + uv.y * 37.0) - ph * 1.3);
  return clamp(0.5 + 0.24 * n1 + 0.16 * n2 + 0.10 * n3, 0.0, 1.0);
}

@vertex
fn vsMain(in: LampVsIn) -> LampVsOut {
  var out: LampVsOut;
  let d = length(in.lamp.xy);
  let isClump = in.part > 6.5;
  let isNearTree = in.part > 1.5 && in.part < 3.9;
  var scaleFade = 1.0;
  if (isClump) {
    if (d < 140.0 || d > 3450.0) {
      out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
      return out;
    }
    scaleFade = smoothstep(140.0, 250.0, d) * (1.0 - smoothstep(2850.0, 3450.0, d));
  } else {
    if (d < 0.4 || d > 400.0) {
      out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
      return out;
    }
    scaleFade = 1.0 - smoothstep(300.0, 400.0, d);
  }
  let seed = fract(sin(dot(in.lamp.xy, vec2<f32>(12.9898, 78.233))) * 43758.5453);
  let baseElevM = lampBaseElevM(in.lamp.xy, in.deckAB, in.deckT);
  var alpineScale = 1.0;
  if (isClump || isNearTree) {
    let treelineM = 1750.0;
    let eX = sampleDemElevM(in.lamp.xy + vec2<f32>(14.0, 0.0));
    let eZ = sampleDemElevM(in.lamp.xy + vec2<f32>(0.0, 14.0));
    let localSlope = length(vec2<f32>(eX - baseElevM, eZ - baseElevM)) / 14.0;
    let applyAlpine = select(max(smoothstep(0.12, 0.22, localSlope), step(treelineM, baseElevM)), 1.0, isClump);
    let alpineKeep = mix(1.0, 1.0 - smoothstep(treelineM - 320.0, treelineM + 80.0, baseElevM), applyAlpine);
    let cliffKeep = 1.0 - smoothstep(0.68, 1.05, localSlope);
    let cullRnd = fract(seed * 17.31 + 0.13);
    if (cullRnd > alpineKeep * cliffKeep) {
      out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
      return out;
    }
    alpineScale = mix(1.0, mix(1.0, 0.42, smoothstep(treelineM - 420.0, treelineM + 60.0, baseElevM)), applyAlpine);
  }
  let dirLen = length(in.lamp.zw);
  let instScale = select(1.0, dirLen, dirLen > 0.1) * alpineScale;
  let f = select(vec2<f32>(1.0, 0.0), in.lamp.zw / dirLen, dirLen > 0.1);
  let r = vec2<f32>(-f.y, f.x);
  let l = in.local * (scaleFade * instScale);
  let xz = in.lamp.xy + f * l.x + r * l.z;
  let sink = select(0.0, 5.0 * instScale, isClump);
  let y = baseElevM + l.y - sink - earthCurvatureDrop(in.lamp.xy);
  out.worldPos = vec3<f32>(xz.x, y, xz.y);
  out.pos = projectWorld(out.worldPos);
  let n = f * in.normal.x + r * in.normal.z;
  out.normal = vec3<f32>(n.x, in.normal.y, n.y);
  out.part = in.part;
  let sigPhase = select(0.0, 1.0, abs(f.x) > abs(f.y));
  out.seedInfo = vec3<f32>(seed, sigPhase, in.local.y);
  let uCard = dot(in.local.xz, vec2<f32>(in.normal.z, -in.normal.x)) / 19.0;
  out.cardUv = select(vec2<f32>(0.0), vec2<f32>(uCard, in.local.y / 24.0), isClump);
  return out;
}

@fragment
fn fsMain(in: LampVsOut, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
  if (in.part > 6.5) {
    let u = in.cardUv.x;
    let v = in.cardUv.y;
    if (v < 0.0 || v > 1.0 || abs(u) > 1.0) { discard; }
    let ph = in.seedInfo.x * 19.7;
    let variant = fract(in.seedInfo.x * 13.73 + 0.31);
    let skirt = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.0, 0.16), vec2<f32>(0.92, 0.24), ph + 6.1);
    var inside = skirt < 1.0;
    if (!inside) {
      if (in.part > 7.12 && in.part < 7.38) {
        if (variant < 0.44) {
          let s0 = 1.0 + 0.11 * sin(v * 30.0 + ph);
          let s1 = 1.0 + 0.11 * sin(v * 26.0 + ph * 1.3 + 1.9);
          let s2 = 1.0 + 0.11 * sin(v * 28.0 + ph * 0.8 + 3.7);
          let s3 = 1.0 + 0.10 * sin(v * 24.0 + ph * 1.5 + 5.1);
          let s4 = 1.0 + 0.10 * sin(v * 25.0 + ph * 1.1 + 2.4);
          let w0 = max(0.0, (0.98 - v) * 0.50) * s0;
          let w1 = max(0.0, (0.86 - v) * 0.48) * s1;
          let w2 = max(0.0, (0.89 - v) * 0.48) * s2;
          let w3 = max(0.0, (0.72 - v) * 0.44) * s3;
          let w4 = max(0.0, (0.75 - v) * 0.44) * s4;
          inside = (abs(u - 0.02 * sin(ph)) < w0) || (abs(u + 0.34) < w1) || (abs(u - 0.32) < w2) || (abs(u + 0.66) < w3) || (abs(u - 0.64) < w4);
        } else if (variant < 0.78) {
          let p0 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.04 * sin(ph), 0.78), vec2<f32>(0.56, 0.17), ph);
          let p1 = clumpPuff(vec2<f32>(u, v), vec2<f32>(-0.46, 0.58), vec2<f32>(0.46, 0.16), ph + 2.1);
          let p2 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.44, 0.62), vec2<f32>(0.48, 0.16), ph + 4.3);
          let p3 = clumpPuff(vec2<f32>(u, v), vec2<f32>(-0.18, 0.40), vec2<f32>(0.54, 0.18), ph + 1.4);
          let p4 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.32, 0.36), vec2<f32>(0.48, 0.18), ph + 3.6);
          let trunks = (abs(u) < 0.045 && v < 0.74) || (abs(u + 0.42) < 0.038 && v < 0.54) || (abs(u - 0.40) < 0.038 && v < 0.58);
          inside = trunks || min(min(p0, p1), min(p2, min(p3, p4))) < 1.0;
        } else {
          let c0 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.0, 0.52), vec2<f32>(0.38, 0.42), ph + 0.7);
          let c1 = clumpPuff(vec2<f32>(u, v), vec2<f32>(-0.48, 0.42), vec2<f32>(0.34, 0.36), ph + 2.9);
          let c2 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.46, 0.45), vec2<f32>(0.35, 0.38), ph + 4.5);
          let c3 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.08 * cos(ph), 0.72), vec2<f32>(0.24, 0.24), ph + 1.8);
          inside = min(min(c0, c1), min(c2, c3)) < 1.0;
        }
      } else if (in.part > 7.62) {
        if (variant < 0.45) {
          let m0 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.0, 0.54), vec2<f32>(0.22, 0.44), ph);
          let m1 = clumpPuff(vec2<f32>(u, v), vec2<f32>(-0.38, 0.46), vec2<f32>(0.20, 0.38), ph + 2.3);
          let m2 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.36, 0.48), vec2<f32>(0.20, 0.40), ph + 4.7);
          let m3 = clumpPuff(vec2<f32>(u, v), vec2<f32>(-0.68, 0.34), vec2<f32>(0.18, 0.28), ph + 1.1);
          let m4 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.66, 0.36), vec2<f32>(0.18, 0.30), ph + 3.5);
          inside = min(min(m0, m1), min(m2, min(m3, m4))) < 1.0;
        } else if (variant < 0.80) {
          let m0 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.0, 0.48), vec2<f32>(0.56, 0.26), ph);
          let m1 = clumpPuff(vec2<f32>(u, v), vec2<f32>(-0.52, 0.38), vec2<f32>(0.42, 0.24), ph + 2.5);
          let m2 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.50, 0.40), vec2<f32>(0.42, 0.24), ph + 4.1);
          inside = min(m0, min(m1, m2)) < 1.0;
        } else {
          let m0 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.0, 0.62), vec2<f32>(0.32, 0.24), ph);
          let m1 = clumpPuff(vec2<f32>(u, v), vec2<f32>(-0.44, 0.28), vec2<f32>(0.44, 0.20), ph + 1.7);
          let m2 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.46, 0.30), vec2<f32>(0.42, 0.20), ph + 3.9);
          inside = min(m0, min(m1, m2)) < 1.0;
        }
      } else if (in.part > 7.38) {
        if (variant < 0.56) {
          let m0 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.0, 0.72), vec2<f32>(0.68, 0.26), ph);
          let m1 = clumpPuff(vec2<f32>(u, v), vec2<f32>(-0.52, 0.50), vec2<f32>(0.46, 0.28), ph + 2.2);
          let m2 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.50, 0.52), vec2<f32>(0.46, 0.28), ph + 4.4);
          inside = min(m0, min(m1, m2)) < 1.0;
        } else {
          let p0 = vec2<f32>(u, v - 0.72);
          let a0 = atan2(p0.y, p0.x);
          let frond0 = 0.34 + 0.14 * cos(a0 * 6.0 + ph) * smoothstep(-0.8, 0.6, sin(a0));
          let p1 = vec2<f32>(u + 0.46, v - 0.58);
          let a1 = atan2(p1.y, p1.x);
          let frond1 = 0.28 + 0.12 * cos(a1 * 6.0 + ph + 1.9);
          let p2 = vec2<f32>(u - 0.44, v - 0.62);
          let a2 = atan2(p2.y, p2.x);
          let frond2 = 0.28 + 0.12 * cos(a2 * 6.0 + ph + 3.7);
          let stems = (abs(u - 0.03 * sin(v * 3.0)) < 0.036 && v < 0.74)
                   || (abs(u + 0.46 + 0.03 * sin(v * 3.0)) < 0.032 && v < 0.60)
                   || (abs(u - 0.44 - 0.03 * sin(v * 3.0)) < 0.032 && v < 0.64);
          inside = stems || length(p0) < frond0 || length(p1) < frond1 || length(p2) < frond2;
        }
      } else {
        if (variant < 0.36) {
          let m0 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.0, 0.64), vec2<f32>(0.46, 0.35), ph);
          let m1 = clumpPuff(vec2<f32>(u, v), vec2<f32>(-0.46, 0.52), vec2<f32>(0.42, 0.34), ph + 1.9);
          let m2 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.44, 0.54), vec2<f32>(0.42, 0.35), ph + 3.7);
          let m3 = clumpPuff(vec2<f32>(u, v), vec2<f32>(-0.70, 0.36), vec2<f32>(0.34, 0.28), ph + 5.1);
          let m4 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.68, 0.38), vec2<f32>(0.34, 0.29), ph + 2.8);
          inside = min(min(m0, m1), min(m2, min(m3, m4))) < 1.0;
        } else if (variant < 0.72) {
          let m0 = clumpPuff(vec2<f32>(u, v), vec2<f32>(-0.42, 0.54), vec2<f32>(0.42, 0.34), ph + 1.2);
          let m1 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.48, 0.48), vec2<f32>(0.40, 0.32), ph + 3.4);
          let m2 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.04, 0.38), vec2<f32>(0.48, 0.28), ph + 5.1);
          let s0 = 1.0 + 0.11 * sin(v * 28.0 + ph);
          let s1 = 1.0 + 0.11 * sin(v * 25.0 + ph * 1.2 + 2.3);
          let sp0 = max(0.0, (0.96 - v) * 0.40) * s0;
          let sp1 = max(0.0, (0.84 - v) * 0.36) * s1;
          inside = min(m0, min(m1, m2)) < 1.0 || abs(u - 0.12) < sp0 || abs(u + 0.62) < sp1;
        } else {
          let m0 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.0, 0.70), vec2<f32>(0.62, 0.28), ph);
          let m1 = clumpPuff(vec2<f32>(u, v), vec2<f32>(-0.54, 0.56), vec2<f32>(0.38, 0.26), ph + 2.4);
          let m2 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.54, 0.58), vec2<f32>(0.38, 0.26), ph + 4.6);
          let m3 = clumpPuff(vec2<f32>(u, v), vec2<f32>(0.0, 0.42), vec2<f32>(0.46, 0.24), ph + 1.1);
          inside = min(min(m0, m1), min(m2, m3)) < 1.0;
        }
      }
    }
    if (!inside) { discard; }

    var cardFwd = normalize(vec3<f32>(in.normal.x, 0.0, in.normal.z) + vec3<f32>(1e-5, 0.0, 0.0));
    if (!frontFacing) { cardFwd = -cardFwd; }
    let cardRight = normalize(vec3<f32>(-cardFwd.z, 0.0, cardFwd.x));
    let dap = clumpDapple(vec2<f32>(u, v), ph);
    let nx = clamp(u * 0.68 + (dap - 0.5) * 0.42, -0.82, 0.82);
    let ny = clamp((v - 0.30) * 1.15 + (dap - 0.5) * 0.30, -0.18, 0.88);
    let nz = sqrt(max(0.06, 1.0 - nx * nx - ny * ny * 0.42));
    let n = normalize(cardRight * nx + vec3<f32>(0.0, ny, 0.0) + cardFwd * nz);

    var leafAlb: vec3<f32>;
    if (in.part < 7.12) {
      leafAlb = mix(vec3<f32>(0.024, 0.046, 0.019), vec3<f32>(0.042, 0.068, 0.024), in.seedInfo.x);
    } else if (in.part < 7.38) {
      leafAlb = mix(vec3<f32>(0.017, 0.034, 0.020), vec3<f32>(0.030, 0.050, 0.024), in.seedInfo.x);
    } else if (in.part < 7.62) {
      leafAlb = mix(vec3<f32>(0.016, 0.044, 0.017), vec3<f32>(0.032, 0.066, 0.022), in.seedInfo.x);
    } else {
      leafAlb = mix(vec3<f32>(0.026, 0.040, 0.024), vec3<f32>(0.046, 0.056, 0.032), in.seedInfo.x);
    }
    let crownTop = smoothstep(0.18, 0.88, v);
    let crownAO = mix(0.56, 1.12, crownTop) * mix(0.76, 1.24, dap);
    let tintGrad = mix(vec3<f32>(0.84, 0.94, 1.08), vec3<f32>(1.14, 1.06, 0.86), crownTop * 0.65 + dap * 0.35);
    leafAlb = leafAlb * crownAO * tintGrad;

    let light = computeBrunetonLighting(in.worldPos, max(in.worldPos.y, 0.0));
    let sunDir = normalize(world.sun.xyz);
    let wrapNl = clamp((dot(n, sunDir) + 0.28) / 1.28, 0.0, 1.0) * mix(0.42, 1.05, smoothstep(0.12, 0.85, v));
    let treeIrr = light.sunIrr * wrapNl + light.skyIrr * 0.72 * (0.55 + 0.45 * ny);
    let backRim = pow(max(dot(-n, sunDir), 0.0), 2.2) * smoothstep(0.2, 0.9, v);
    let rad = leafAlb * treeIrr / PI
        + leafAlb * (light.sunIrr / PI) * vec3<f32>(1.24, 1.38, 0.58) * (backRim * 0.14);
    return vec4<f32>(applyAerialPerspective(rad, in.worldPos), 1.0);
  }

  let n = normalize(in.normal);
  let light = computeBrunetonLighting(in.worldPos, max(in.worldPos.y, 0.0));
  let glow = world.building.y;
  let sunDir = normalize(world.sun.xyz);
  let nl = max(dot(n, sunDir), 0.0);
  let irr = light.sunIrr * nl + light.skyIrr * (0.55 + 0.45 * n.y);
  var rad: vec3<f32>;
  if (in.part > 5.5) {
    // 6: 신호등 녹색 렌즈 (동서 방향 진입로 점등)
    let lit = in.seedInfo.y;
    rad = vec3<f32>(0.04, 0.12, 0.07) * irr / PI
        + vec3<f32>(0.10, 1.00, 0.48) * lit * (0.55 + 0.95 * glow) * ${EMIT};
  } else if (in.part > 4.5) {
    // 5: 신호등 적색 렌즈 (남북 방향 진입로 점등)
    let lit = 1.0 - in.seedInfo.y;
    rad = vec3<f32>(0.14, 0.03, 0.03) * irr / PI
        + vec3<f32>(1.00, 0.14, 0.08) * lit * (0.55 + 0.95 * glow) * ${EMIT};
  } else if (in.part > 3.9) {
    // 4: 신호등 암회색 함체
    rad = vec3<f32>(0.028, 0.030, 0.034) * (0.80 + 0.20 * n.y) * irr / PI
        + vec3<f32>(0.014, 0.015, 0.018) * (glow * ${EMIT});
  } else if (in.part > 2.5) {
    // 3.00 활엽수 / 3.25 소나무·침엽수 / 3.50 야자수 / 3.75 지중해·건조수
    var leafAlb: vec3<f32>;
    if (in.part < 3.12) {
      leafAlb = mix(vec3<f32>(0.048, 0.114, 0.036), vec3<f32>(0.090, 0.156, 0.048), in.seedInfo.x);
    } else if (in.part < 3.38) {
      leafAlb = mix(vec3<f32>(0.026, 0.068, 0.032), vec3<f32>(0.048, 0.096, 0.044), in.seedInfo.x);
    } else if (in.part < 3.62) {
      leafAlb = mix(vec3<f32>(0.064, 0.140, 0.036), vec3<f32>(0.112, 0.184, 0.048), in.seedInfo.x);
    } else {
      leafAlb = mix(vec3<f32>(0.042, 0.078, 0.042), vec3<f32>(0.082, 0.110, 0.062), in.seedInfo.x);
    }
    let crownH = smoothstep(1.6, 6.8, in.seedInfo.z);
    let crownAO = mix(0.56, 1.04, crownH) * (0.70 + 0.30 * clamp(n.y * 0.5 + 0.5, 0.0, 1.0));
    let wrapNl = clamp((dot(n, sunDir) + 0.32) / 1.32, 0.0, 1.0);
    let treeIrr = light.sunIrr * wrapNl + light.skyIrr * (0.55 + 0.45 * n.y);
    let backRim = pow(max(dot(-n, sunDir), 0.0), 2.2) * (0.35 + 0.65 * crownH);
    rad = leafAlb * crownAO * treeIrr / PI
        + leafAlb * (light.sunIrr / PI) * vec3<f32>(1.28, 1.42, 0.62) * (backRim * 0.16)
        + vec3<f32>(0.010, 0.016, 0.010) * (glow * 0.65 * ${EMIT});
  } else if (in.part > 1.5) {
    // 2: 나무 줄기·가지 (갈색 수피)
    let barkAlb = mix(vec3<f32>(0.088, 0.060, 0.038), vec3<f32>(0.132, 0.086, 0.056), in.seedInfo.x);
    let trunkGrad = mix(0.68, 1.02, smoothstep(0.0, 3.2, in.seedInfo.z));
    rad = barkAlb * trunkGrad * (0.78 + 0.22 * n.y) * irr / PI;
  } else if (in.part > 0.5) {
    // 1: 가로등 전구
    rad = vec3<f32>(0.42, 0.44, 0.48) * irr / PI
        + vec3<f32>(1.0, 0.78, 0.42) * (0.65 + 1.35 * glow) * step(0.001, glow) * ${EMIT};
  } else {
    // 0: 가로등·신호등 금속 기둥 및 갓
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
  let extKm = world.haze.y + world.haze.x;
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
