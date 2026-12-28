/**
 * canopyShell.wgsl.ts — WebGPU 근·중거리 산림(50 m ~ 5.6 km) 3겹 인스턴스 캐노피 쉘 셰이더.
 *
 * - @builtin(instance_index) (0, 1, 2 → layerT = 0.33, 0.67, 1.00)으로 지형 위에 3겹 수관 쉘을 띄워
 *   산 능선과 사면에 3D 숲 두께·입체 수관 실루엣·층간 자기 음영(AO)을 형성합니다.
 * - 기존 terrainPipelineLayout(@group(0) world + @group(1) terrainExtra/landcover/nature)을 그대로 재사용합니다.
 */
import { NATURE_LEVELS, NATURE_SIZE } from '../../utils/terrain/landcoverTiles';
import { PIPELINE_THRESHOLDS } from '../../engine/volumetric/pipelineThresholds';
import { WORLD_COMMON_WGSL } from './worldCommon.wgsl';

const SUN_UP = PIPELINE_THRESHOLDS.sun.sunUpGate;
const NAT_EDGE = (0.5 / NATURE_SIZE).toFixed(6);
const [NAT_L0, NAT_L1, NAT_L2] = NATURE_LEVELS.map((l) => l.halfM.toFixed(1));

export const CANOPY_SHELL_WGSL = /* wgsl */ `
${WORLD_COMMON_WGSL}

struct TerrainExtraUniforms {
  landcoverMeta: vec4<f32>,
  bldHeightMeta: vec4<f32>,
  // x: aridity, y: tropical, z: boreal, w: treelineM
  biomeMeta: vec4<f32>,
};

@group(1) @binding(0) var<uniform> terrainExtra: TerrainExtraUniforms;
@group(1) @binding(1) var landcoverTex: texture_2d<f32>;
@group(1) @binding(2) var natureTex: texture_2d<f32>;
@group(1) @binding(3) var bldHeightTex: texture_2d<f32>;
@group(1) @binding(4) var cloudHalfTex: texture_2d<f32>;

struct CanopyShellVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) groundXZ: vec2<f32>,
  @location(1) worldPos: vec3<f32>,
  @location(2) elevM: f32,
  @location(3) normalMacro: vec3<f32>,
  @location(4) shellMeta: vec4<f32>, // x: layerT, y: liftM, z: tanSlope, w: layerIdx
};

@vertex
fn vsMain(
  @location(0) groundXZ: vec2<f32>,
  @builtin(instance_index) instIdx: u32,
) -> CanopyShellVsOut {
  let distM = max(length(groundXZ), 0.001);
  let elevM = sampleDemElevM(groundXZ);

  let stepM = clamp(distM * 0.0032, 4.0, 48.0);
  let hL = sampleDemElevM(groundXZ - vec2<f32>(stepM, 0.0));
  let hR = sampleDemElevM(groundXZ + vec2<f32>(stepM, 0.0));
  let hN = sampleDemElevM(groundXZ - vec2<f32>(0.0, stepM));
  let hS = sampleDemElevM(groundXZ + vec2<f32>(0.0, stepM));
  let nMacro = normalize(vec3<f32>(-(hR - hL) / (2.0 * stepM), 1.0, -(hS - hN) / (2.0 * stepM)));
  let ny = max(nMacro.y, 1e-3);
  let tanSlope = sqrt(max(0.0, 1.0 - ny * ny)) / ny;

  let layerIdx = f32(instIdx);
  let baseLayerT = (layerIdx + 1.0) / 5.0;

  // 군락(48 m) + 개체 클러스터(17 m) 수고 난수화(대비 확장으로 0.42~1.65배 분포) + 층별 잎 간격 난수화(±0.092)
  let hStand = csValueNoise2(groundXZ * (1.0 / 48.0) + vec2<f32>(11.7, 23.4));
  let hTree  = csValueNoise2(groundXZ * (1.0 / 17.0) + vec2<f32>(37.2, 8.9));
  let hMix = smoothstep(0.20, 0.80, hStand * 0.55 + hTree * 0.45);
  let heightVar = mix(0.42, 1.65, hMix);

  let layerSeed = vec2<f32>(layerIdx * 17.31 + 3.7, layerIdx * 29.17 + 9.1);
  let spLo = csValueNoise2(groundXZ * (1.0 / 34.0) + layerSeed);
  let spHi = csValueNoise2(groundXZ * (1.0 / 13.0) + layerSeed * 1.63);
  let spVal = smoothstep(0.22, 0.78, spLo * 0.55 + spHi * 0.45);
  let layerJitter = (spVal - 0.5) * 0.184;
  let layerT = clamp(baseLayerT + layerJitter, 0.06, 1.09);

  let biomeArid = clamp(terrainExtra.biomeMeta.x, 0.0, 1.0);
  let biomeTrop = clamp(terrainExtra.biomeMeta.y, 0.0, 1.0);
  let biomeBor  = clamp(terrainExtra.biomeMeta.z, 0.0, 1.0);
  let treelineM = clamp(terrainExtra.biomeMeta.w, 650.0, 3200.0);
  let alpineScale = mix(1.0, 0.40, smoothstep(treelineM - 350.0, treelineM + 260.0, elevM));
  let cliffKeep = 1.0 - smoothstep(0.68, 1.18, tanSlope);
  let shoreKeep = smoothstep(2.0, 8.0, elevM);
  let distGate = smoothstep(45.0, 125.0, distM) * (1.0 - smoothstep(6600.0, 8550.0, distM));
  let biomeHeightMul = clamp((1.0 + biomeTrop * 0.48) * (1.0 - biomeBor * 0.28) * (1.0 - biomeArid * 0.64), 0.34, 1.50);
  let shellLiftM = 18.5 * biomeHeightMul * alpineScale * heightVar * layerT * cliffKeep * shoreKeep * distGate;

  let worldY = elevM + shellLiftM - earthCurvatureDrop(groundXZ);
  let worldPos = vec3<f32>(groundXZ.x, worldY, groundXZ.y);

  var out: CanopyShellVsOut;
  out.pos = projectWorld(worldPos);
  out.groundXZ = groundXZ;
  out.worldPos = worldPos;
  out.elevM = elevM;
  out.normalMacro = nMacro;
  out.shellMeta = vec4<f32>(layerT, shellLiftM, tanSlope, layerIdx);
  return out;
}

fn csHash21(p: vec2<f32>) -> f32 {
  var q = fract(p * vec2<f32>(123.34, 456.21));
  q += dot(q, q + 45.32);
  return fract(q.x * q.y);
}

fn csHash22(p: vec2<f32>) -> vec2<f32> {
  var p3 = fract(vec3<f32>(p.x, p.y, p.x) * vec3<f32>(0.1031, 0.1030, 0.0973));
  p3 += vec3<f32>(dot(p3, p3.yzx + vec3<f32>(33.33)));
  return fract((p3.xx + p3.yz) * p3.zy);
}

fn csValueNoise2(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = csHash21(i);
  let b = csHash21(i + vec2<f32>(1.0, 0.0));
  let c = csHash21(i + vec2<f32>(0.0, 1.0));
  let d = csHash21(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

struct CrownSample {
  h: f32,
  id: f32,
  grad: vec2<f32>,
};

fn csCrownLayer(p: vec2<f32>, radiusSq: f32, peakPow: f32) -> CrownSample {
  let n = floor(p);
  let f = fract(p);
  var bestH: f32 = 0.0;
  var bestId: f32 = 0.5;
  var bestGrad = vec2<f32>(0.0);

  for (var j: i32 = -1; j <= 1; j = j + 1) {
    for (var i: i32 = -1; i <= 1; i = i + 1) {
      let g = vec2<f32>(f32(i), f32(j));
      let o = csHash22(n + g);
      let r = g + (0.12 + 0.76 * o) - f;
      let rScale = 0.68 + 0.54 * fract(o.x * 7.13 + o.y * 3.71);
      let denom = max(radiusSq * rScale * rScale, 0.05);
      let u = clamp(1.0 - dot(r, r) / denom, 0.0, 1.0);
      if (u > 0.0) {
        let hCrown = pow(u, peakPow) * (0.72 + 0.32 * o.y);
        if (hCrown > bestH) {
          bestH = hCrown;
          bestId = o.x;
          bestGrad = r * (2.0 * peakPow * smoothstep(0.0, 0.24, u) * pow(u, max(peakPow - 1.0, 0.0)) / denom);
        }
      }
    }
  }
  var res: CrownSample;
  res.h = clamp(bestH, 0.0, 1.0);
  res.id = bestId;
  res.grad = bestGrad;
  return res;
}

fn csSampleNatureLevel(g: vec2<f32>, lv: f32, halfM: f32) -> vec4<f32> {
  let u = clamp((g + vec2<f32>(halfM)) / (2.0 * halfM), vec2<f32>(${NAT_EDGE}), vec2<f32>(1.0 - ${NAT_EDGE}));
  return textureSampleLevel(natureTex, linearSamp, vec2<f32>(u.x, (u.y + lv) / 3.0), 0.0);
}

fn csSampleForestWeight(groundXZ: vec2<f32>, elevM: f32, tanSlope: f32) -> f32 {
  var mvtLc = vec4<f32>(0.0);
  var mvtKnown = 0.0;
  if (terrainExtra.landcoverMeta.y > 0.5 && terrainExtra.landcoverMeta.x > 1.0) {
    let halfM = terrainExtra.landcoverMeta.x;
    let uv = (groundXZ + vec2<f32>(halfM)) / (2.0 * halfM);
    if (uv.x > 0.002 && uv.x < 0.998 && uv.y > 0.002 && uv.y < 0.998) {
      let edge = max(abs(uv.x - 0.5), abs(uv.y - 0.5)) * 2.0;
      let fade = 1.0 - smoothstep(0.82, 0.99, edge);
      mvtLc = textureSampleLevel(landcoverTex, linearSamp, uv, 0.0) * fade;
      mvtKnown = clamp(dot(mvtLc, vec4<f32>(1.0)), 0.0, 1.0);
    }
  }

  var natLc = vec4<f32>(0.0);
  var natKnown = 0.0;
  let d = max(abs(groundXZ.x), abs(groundXZ.y));
  if (terrainExtra.landcoverMeta.z > 0.5 && d < ${NAT_L2}) {
    let b0 = smoothstep(${NAT_L0} * 0.80, ${NAT_L0} * 0.98, d);
    let b1 = smoothstep(${NAT_L1} * 0.80, ${NAT_L1} * 0.98, d);
    var t = vec4<f32>(0.0);
    if (b0 < 1.0) {
      t = csSampleNatureLevel(groundXZ, 0.0, ${NAT_L0});
    }
    if (b0 > 0.0) {
      var t1 = vec4<f32>(0.0);
      if (b1 < 1.0) {
        t1 = csSampleNatureLevel(groundXZ, 1.0, ${NAT_L1});
      }
      t = mix(t, t1, b0);
    }
    if (b1 > 0.0) {
      t = mix(t, csSampleNatureLevel(groundXZ, 2.0, ${NAT_L2}), b1);
    }
    natKnown = smoothstep(0.004, 0.02, dot(t, vec4<f32>(1.0))) * (1.0 - smoothstep(${NAT_L2} * 0.88, ${NAT_L2} * 0.99, d));
    natLc = t * natKnown;
  }

  let weights = mix(mvtLc, max(natLc, mvtLc * (1.0 - smoothstep(0.06, 0.28, clamp(dot(natLc, vec4<f32>(1.0)), 0.0, 1.0)))), natKnown);
  let known = max(natKnown, mvtKnown);

  let distM = length(groundXZ);
  let farDemW = smoothstep(2000.0, 3600.0, distM);
  let procMtnRelief = clamp(max(
    smoothstep(mix(0.14, 0.06, farDemW), mix(0.30, 0.15, farDemW), tanSlope),
    max(smoothstep(mix(150.0, 68.0, farDemW), mix(290.0, 165.0, farDemW), elevM)
          * smoothstep(mix(0.04, 0.025, farDemW), mix(0.14, 0.085, farDemW), tanSlope),
        smoothstep(mix(240.0, 135.0, farDemW), mix(400.0, 245.0, farDemW), elevM))
  ), 0.0, 1.0);
  let procForest = procMtnRelief * smoothstep(2.5, 8.0, elevM);
  return mix(procForest, weights.r, known) * (1.0 - weights.a * 0.85);
}

@fragment
fn fsMain(in: CanopyShellVsOut) -> @location(0) vec4<f32> {
  let layerT = in.shellMeta.x;
  let liftM = in.shellMeta.y;
  let tanSlope = in.shellMeta.z;
  let layerIdx = in.shellMeta.w;
  let distM = length(in.groundXZ);

  if (liftM < 0.35 || distM < 46.0 || distM > 8600.0 || in.elevM < 2.0) {
    discard;
  }

  // 1) 도시 · 도로 · 수역 · 바다 차단
  let urban = sampleUrbanMask(in.groundXZ);
  let pave = samplePaveMask(in.groundXZ);
  let seaMask = sampleSeaMask(in.groundXZ);
  if (seaMask > 0.5 && in.elevM < 3.5) {
    discard;
  }
  let paveAny = max(smoothstep(0.32, 0.50, pave.r), smoothstep(0.32, 0.50, pave.g));
  let waterMask = max(urban.g, smoothstep(0.35, 0.55, pave.b));
  let urbanMask = clamp(max(urban.r, urban.b * 0.90), 0.0, 1.0);
  if (paveAny > 0.25 || waterMask > 0.20) {
    discard;
  }

  let rawForest = csSampleForestWeight(in.groundXZ, in.elevM, tanSlope);
  if (urbanMask > 0.45 && rawForest < 0.35) {
    discard;
  }

  let biomeArid = clamp(terrainExtra.biomeMeta.x, 0.0, 1.0);
  let biomeTrop = clamp(terrainExtra.biomeMeta.y, 0.0, 1.0);
  let biomeBor  = clamp(terrainExtra.biomeMeta.z, 0.0, 1.0);
  let treelineM = clamp(terrainExtra.biomeMeta.w, 650.0, 3200.0);
  let aridSuppress = 1.0 - biomeArid * 0.88;

  // 위도 연동 고산 수목한계선 밀도 감쇠 + 건조지 억제 + 급경사 암벽 제외
  let alpineDensity = 1.0 - smoothstep(treelineM - 240.0, treelineM + 260.0, in.elevM);
  let rockCut = smoothstep(0.66, 1.15, tanSlope);
  let forestMask = clamp(rawForest * aridSuppress * (1.0 - rockCut) * (1.0 - urbanMask) * (1.0 - paveAny) * (1.0 - waterMask) * alpineDensity, 0.0, 1.0);
  if (forestMask < 0.24) {
    discard;
  }

  // 2) 5겹 수관 돔 — 도메인 워핑 + 층별 수관 기울기 + 중심 줄기/가지 골격 + 2옥타브 잎사귀 클러스터
  let standN = 0.55 * csValueNoise2(in.groundXZ * (1.0 / 68.0) + vec2<f32>(19.3, 7.1))
             + 0.45 * csValueNoise2(in.groundXZ * (1.0 / 16.0) + vec2<f32>(5.2, 13.8));
  let coniferW = clamp(max(biomeBor * 0.88, smoothstep(treelineM - 650.0, treelineM + 100.0, in.elevM) * 0.72) + (1.0 - standN) * 0.38 * (1.0 - biomeTrop), 0.0, 1.0);
  let distScale = mix(1.0, 1.55, smoothstep(2200.0, 7500.0, distM));
  var scaleM = mix(11.4, 8.2, coniferW) * distScale;
  scaleM = mix(scaleM, 13.2 * distScale, biomeTrop * 0.75);
  let peakPow = mix(0.76, 1.42, coniferW);
  let radSq = mix(0.54, 0.40, coniferW) * mix(1.0, 1.12, biomeTrop * 0.7);

  let warpOff = (vec2<f32>(
    csValueNoise2(in.groundXZ * (1.0 / 19.0) + vec2<f32>(4.7, 11.3)),
    csValueNoise2(in.groundXZ * (1.0 / 19.0) + vec2<f32>(17.9, 2.4))
  ) - vec2<f32>(0.5)) * 4.8;
  let leanOff = (vec2<f32>(
    csValueNoise2(in.groundXZ * (1.0 / 27.0) + vec2<f32>(23.1, 5.8)),
    csValueNoise2(in.groundXZ * (1.0 / 27.0) + vec2<f32>(8.4, 31.6))
  ) - vec2<f32>(0.5)) * (2.6 * layerT);
  let wWarp = in.groundXZ + warpOff + leanOff;
  let rotP = vec2<f32>(0.8 * wWarp.x - 0.6 * wWarp.y, 0.6 * wWarp.x + 0.8 * wWarp.y);

  let c1 = csCrownLayer(wWarp / scaleM + vec2<f32>(3.1, 8.7), radSq, peakPow);
  let c2 = csCrownLayer(rotP / (scaleM * 0.56) + vec2<f32>(14.3, 6.2), radSq * 0.92, peakPow);
  let g2w = vec2<f32>(0.8 * c2.grad.x + 0.6 * c2.grad.y, -0.6 * c2.grad.x + 0.8 * c2.grad.y);

  let h1 = c1.h;
  let h2 = c2.h * 0.86;
  let crownH = clamp(max(h1, h2) + 0.14 * min(h1, h2), 0.0, 1.0);
  let pick2 = smoothstep(-0.08, 0.08, h2 - h1);
  let crownId = mix(c1.id, c2.id, pick2 * 0.5);

  // 성긴 숲 가장자리는 개체 단위 확률로 통째로 솎아내어 먼지처럼 떠다니는 반토막 조각을 방지합니다.
  let treeProb = fract(crownId * 5.31 + 0.17);
  if (forestMask < 0.24 + treeProb * 0.42) {
    discard;
  }
  let treeFullness = mix(0.76, 1.0, smoothstep(0.28, 0.72, forestMask));

  let fineLeafVis = 1.0 - smoothstep(450.0, 1800.0, distM);
  let layerLeafOff = vec2<f32>(layerIdx * 13.7, layerIdx * 29.3);
  let pLeaf1 = rotP / (2.8 * distScale) + vec2<f32>(7.4, 21.3) + layerLeafOff;
  let pLeaf2 = wWarp / (1.15 * distScale) + vec2<f32>(31.2, 13.7) + layerLeafOff * 1.41;
  let leafC = csValueNoise2(pLeaf1);
  let leafF = select(0.5, csValueNoise2(pLeaf2), fineLeafVis > 0.01);
  let tuftN = mix(leafC, leafC * 0.62 + leafF * 0.38, fineLeafVis);
  let groveN = csValueNoise2(in.groundXZ / (scaleM * 3.4) + vec2<f32>(27.3, 9.4));

  let hRand = fract(crownId * 4.37 + groveN * 0.45);
  let treeHScale = mix(0.38, 1.68, hRand * (0.42 + 0.58 * hRand));
  let tierFreq = mix(6.5, 26.0, fract(crownId * 9.73 + 0.31));
  let tierPhase = fract(crownId * 6.19 + groveN * 1.73) * 6.2831;
  let treeLayerJit = (fract(sin(crownId * 91.7 + layerIdx * 37.3) * 43758.5453) - 0.5) * 0.28;
  let effLayerT = clamp(layerT + treeLayerJit, 0.04, 1.08);
  let shadeLayerT = clamp(effLayerT, 0.0, 1.0);
  let tierWave = sin(effLayerT * tierFreq + tierPhase);
  let branchTier = mix(0.86 + 0.24 * tierWave, 0.78 + 0.34 * tierWave, coniferW);
  let silhouetteRagged = mix(0.54, 1.32, tuftN) * branchTier;

  // 중심 줄기(trunkCore) + 5갈래 방사형 주가지(limbCore) 골격으로 공중 부유감을 없애고 내부 수관 구조를 연결
  let cGrad = mix(c1.grad, g2w, pick2);
  let trunkCore = smoothstep(mix(0.56, 0.70, shadeLayerT), mix(0.70, 0.82, shadeLayerT), crownH)
                * (1.0 - smoothstep(0.62, 0.86, shadeLayerT));
  let limbAng = atan2(cGrad.y, cGrad.x);
  let limbSeed = crownId * 19.7 + floor(shadeLayerT * 3.5) * 2.1;
  let limbWave = abs(sin(limbAng * 2.5 + limbSeed));
  let limbCore = smoothstep(0.84, 0.95, limbWave)
               * smoothstep(0.30, 0.52, crownH)
               * (1.0 - smoothstep(0.66, 0.84, crownH))
               * (1.0 - smoothstep(0.50, 0.82, shadeLayerT));
  let woodMask = clamp(max(trunkCore, limbCore * 0.90), 0.0, 1.0);

  let distFade = smoothstep(46.0, 125.0, distM) * (1.0 - smoothstep(6200.0, 8500.0, distM));
  let density = crownH * treeHScale * silhouetteRagged * treeFullness * distFade;
  let layerThresh = mix(0.15, 0.66, pow(shadeLayerT, 1.08)) + (0.5 - tuftN) * 0.14;
  if (density < layerThresh && woodMask * distFade < 0.30) {
    discard;
  }
  let isWood = clamp(woodMask * max(1.0 - smoothstep(layerThresh - 0.04, layerThresh + 0.20, density), trunkCore * (1.0 - shadeLayerT * 0.65)), 0.0, 1.0);

  // 3) Bruneton 물리 조명 + 거친 잎 법선 + 층간 자기 음영(AO) + 고산 설선 눈 얹힘 + 공중 원근
  let nMacro = normalize(in.normalMacro);
  let leafEx = csValueNoise2(pLeaf1 + vec2<f32>(0.24, 0.0)) - leafC;
  let leafEz = csValueNoise2(pLeaf1 + vec2<f32>(0.0, 0.24)) - leafC;
  var leafGrad = vec2<f32>(0.8 * leafEx + 0.6 * leafEz, -0.6 * leafEx + 0.8 * leafEz) * 2.2;
  if (fineLeafVis > 0.01) {
    let fEx = csValueNoise2(pLeaf2 + vec2<f32>(0.28, 0.0)) - leafF;
    let fEz = csValueNoise2(pLeaf2 + vec2<f32>(0.0, 0.28)) - leafF;
    leafGrad += vec2<f32>(fEx, fEz) * (1.65 * fineLeafVis);
  }
  let crownGrad = mix(c1.grad, g2w, pick2) * (0.34 * mix(0.75, 1.18, shadeLayerT)) + leafGrad * 0.42;
  let N = normalize(nMacro + vec3<f32>(-crownGrad.x, 0.0, -crownGrad.y));

  let toSurf = in.worldPos - world.eye.xyz;
  let slantM = length(toSurf);
  let rd = toSurf / max(slantM, 1e-4);
  let sunDir = normalize(world.sun.xyz);
  let light = computeBrunetonLightingBase(in.worldPos, max(in.elevM + liftM, 0.0));
  let cloudShadow = light.cloudT;

  let ndotl = max(dot(N, sunDir), 0.0);
  let sunUpGate = smoothstep(${SUN_UP[0].toFixed(2)}, ${SUN_UP[1].toFixed(2)}, sunDir.y);
  var terrainShadow: f32 = 1.0;
  if (ndotl > 0.001 && sunUpGate > 0.001) {
    terrainShadow = sampleTerrainSunShadow(in.groundXZ, in.elevM + liftM * 0.5, sunDir, slantM);
  }

  let crownTint = clamp(crownId * 0.58 + groveN * 0.42, 0.0, 1.0);
  let layerAo = mix(0.64, 1.12, shadeLayerT) * mix(0.92, 1.08, groveN);
  let crownTop = clamp(shadeLayerT * 0.65 + crownH * 0.35, 0.0, 1.0);
  var albedo = mix(vec3<f32>(0.044, 0.078, 0.042), vec3<f32>(0.070, 0.110, 0.054), crownTint);
  albedo = mix(albedo, vec3<f32>(0.032, 0.088, 0.036), biomeTrop * 0.75);
  albedo = mix(albedo, vec3<f32>(0.034, 0.064, 0.046), biomeBor * 0.72);
  albedo *= mix(vec3<f32>(0.86, 0.95, 1.06), vec3<f32>(1.10, 1.05, 0.88), crownTop) * layerAo;

  let barkAlb = vec3<f32>(0.052, 0.036, 0.024) * mix(0.72, 1.08, shadeLayerT) * (0.88 + 0.24 * crownTint);
  albedo = mix(albedo, barkAlb, isWood);

  let snowNoise = csValueNoise2(in.groundXZ * 0.004 + vec2<f32>(3.7, 9.2)) * 220.0;
  let snowW = smoothstep(treelineM + 250.0, treelineM + 850.0, in.elevM + snowNoise) * (1.0 - smoothstep(0.55, 1.05, tanSlope) * 0.82);
  let crownSnow = clamp(snowW * mix(0.28, 0.92, shadeLayerT) * (0.70 + 0.40 * tuftN), 0.0, 0.88);
  albedo = mix(albedo, vec3<f32>(0.54, 0.58, 0.64) * mix(0.88, 1.08, shadeLayerT), crownSnow * (1.0 - isWood * 0.65));

  let vDotSun = dot(-rd, sunDir);
  let phaseSun = mix(0.58, 1.08, smoothstep(-0.85, 0.85, vDotSun));
  let layerSunVis = mix(0.58, 1.04, shadeLayerT);
  let directSun = light.sunIrr * cloudShadow * terrainShadow * ndotl * sunUpGate * phaseSun * layerSunVis;
  let skyVis = (0.55 + 0.45 * N.y) * mix(0.70, 1.08, shadeLayerT) * mix(0.78, 1.10, crownSnow);
  let surfaceRad = albedo * (directSun + light.skyIrr * skyVis) * (1.0 / PI);

  let finalRad = applyAerialPerspective(surfaceRad, in.worldPos);
  return vec4<f32>(max(finalRad, vec3<f32>(0.0)), 1.0);
}
`;
