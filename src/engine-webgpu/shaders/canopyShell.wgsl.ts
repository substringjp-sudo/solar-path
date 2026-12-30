/** canopyShell.wgsl.ts — 숲 덮개의 WGSL. 걷기 · 나무갓 · 색은 `engine/scene/terrainCanopyShellGlsl.ts` 와 같은 식 · 같은 타일입니다. */
import { PIPELINE_THRESHOLDS } from '../../engine/volumetric/pipelineThresholds';
import { FOREST_PALETTE_WGSL, FOREST_WGSL_GAIN } from '../../engine/scene/forestPaletteGlsl';
import { CANOPY_FAR_M, CANOPY_NEAR_M } from '../../engine/scene/terrainCanopyShellGlsl';
import { COVER_HALF_FAR_M, COVER_HALF_NEAR_M, COVER_SIZE, CROWN_TILE_M, CROWN_TILE_SIZE } from '../../utils/terrain/canopyField';
import { NATURE_LEVELS, NATURE_SIZE } from '../../utils/terrain/landcoverTiles';
import { TERRAIN_EXTRA_WGSL, WGSL_VALUE_NOISE } from './terrainSea.wgsl';
import { WORLD_COMMON_WGSL } from './worldCommon.wgsl';

const SUN_UP = PIPELINE_THRESHOLDS.sun.sunUpGate;
const f = (v: number, n = 1): string => v.toFixed(n);

export const CANOPY_SHELL_WGSL = /* wgsl */ `
${WORLD_COMMON_WGSL}
${TERRAIN_EXTRA_WGSL}
@group(1) @binding(0) var<uniform> terrainExtra: TerrainExtraUniforms;
@group(1) @binding(1) var coverTex: texture_2d<f32>;
@group(1) @binding(2) var natureTex: texture_2d<f32>;
@group(1) @binding(3) var crownTex: texture_2d<f32>;
@group(1) @binding(4) var crownSamp: sampler;
${WGSL_VALUE_NOISE}
${FOREST_PALETTE_WGSL}

fn csCoverLevel(c: vec2<f32>, lv: f32, halfM: f32) -> f32 {
  let u = clamp((c + halfM) / (2.0 * halfM), vec2<f32>(${f(0.5 / COVER_SIZE, 6)}), vec2<f32>(${f(1 - 0.5 / COVER_SIZE, 6)}));
  return textureSampleLevel(coverTex, linearSamp, vec2<f32>(u.x, (u.y + lv) * 0.5), 0.0).r;
}
fn csCover(c: vec2<f32>) -> f32 {
  let d = max(abs(c.x), abs(c.y));
  if (d < ${f(COVER_HALF_NEAR_M * 0.98)}) { return csCoverLevel(c, 0.0, ${f(COVER_HALF_NEAR_M)}); }
  if (d < ${f(COVER_HALF_FAR_M * 0.98)}) { return csCoverLevel(c, 1.0, ${f(COVER_HALF_FAR_M)}); }
  if (terrainExtra.landcoverMeta.z < 0.5) { return 0.0; }
  let u = clamp((c + ${f(NATURE_LEVELS[1].halfM)}) / ${f(2 * NATURE_LEVELS[1].halfM)}, vec2<f32>(${f(0.5 / NATURE_SIZE, 6)}), vec2<f32>(${f(1 - 0.5 / NATURE_SIZE, 6)}));
  return textureSampleLevel(natureTex, linearSamp, vec2<f32>(u.x, (u.y + 1.0) / 3.0), 0.0).r;
}

struct CanopyVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) groundXZ: vec2<f32>,
  @location(1) worldPos: vec3<f32>,
  @location(2) shell: vec2<f32>,       // x 들어 올린 높이 · y 나무 키
  @location(3) ahead: vec4<f32>,       // 시선 쪽 20 · 50 · 110 · 240 m 앞 땅 높이 − 여기
  @location(4) slopeElev: vec3<f32>,   // xy 땅 기울기 · z 고도
};

@vertex
fn vsCanopy(@location(0) g: vec2<f32>) -> CanopyVsOut {
  var out: CanopyVsOut;
  let d = max(length(g), 0.001);
  let r = max(9.0, d * 0.018);
  let cover = max(csCover(g), max(max(csCover(g + vec2<f32>(r, 0.0)), csCover(g - vec2<f32>(r, 0.0))), max(csCover(g + vec2<f32>(0.0, r)), csCover(g - vec2<f32>(0.0, r)))));
  let h = sampleDemElevM(g);
  let dir = g / d;
  let side = vec2<f32>(-dir.y, dir.x);
  let e = max(10.0, d * 0.02);
  let ahead = vec4<f32>(sampleDemElevM(g + dir * 20.0), sampleDemElevM(g + dir * 50.0), sampleDemElevM(g + dir * 110.0), sampleDemElevM(g + dir * 240.0)) - h;
  let sR = (h + ahead.x - sampleDemElevM(g - dir * 20.0)) / 40.0;
  let sS = (sampleDemElevM(g + side * e) - sampleDemElevM(g - side * e)) / (2.0 * e);
  let grad = dir * sR + side * sS;
  let bio = clamp(terrainExtra.biomeMeta.xyz, vec3<f32>(0.0), vec3<f32>(1.0));
  let treeline = clamp(terrainExtra.biomeMeta.w, 650.0, 3200.0);
  var tall = 16.0 * clamp((1.0 + bio.y * 0.6) * (1.0 - bio.z * 0.2) * (1.0 - bio.x * 0.65), 0.3, 1.6)
           * mix(1.0, 0.25, smoothstep(treeline - 350.0, treeline + 150.0, h))
           * (1.0 - smoothstep(1.1, 1.8, length(grad))) * smoothstep(1.5, 5.0, h);
  let slant = length(vec2<f32>(d, world.eye.y - h));
  tall *= smoothstep(${f(CANOPY_NEAR_M)}, ${f(CANOPY_NEAR_M * 2.6)}, slant) * (1.0 - smoothstep(${f(CANOPY_FAR_M * 0.7)}, ${f(CANOPY_FAR_M * 0.97)}, d));
  let lift = tall * smoothstep(0.12, 0.30, cover);
  out.groundXZ = g;
  out.shell = vec2<f32>(lift, tall);
  out.ahead = ahead;
  out.slopeElev = vec3<f32>(grad, h);
  out.worldPos = vec3<f32>(g.x, h + lift - earthCurvatureDrop(g), g.y);
  out.pos = projectWorld(out.worldPos);
  return out;
}

struct Ray { lift: f32, tall: f32, slope: f32, ahead: vec4<f32>, lod: f32, leaf: f32 };

fn csOver(ray: Ray, u: f32) -> f32 {
  var t = mix(ray.ahead.z, ray.ahead.w, (u - 110.0) / 130.0);
  if (u < 20.0) { t = ray.ahead.x * (u / 20.0); }
  else if (u < 50.0) { t = mix(ray.ahead.x, ray.ahead.y, (u - 20.0) / 30.0); }
  else if (u < 110.0) { t = mix(ray.ahead.y, ray.ahead.z, (u - 50.0) / 60.0); }
  return ray.lift + ray.slope * u - t;
}
fn csCrown(ray: Ray, w: vec2<f32>) -> vec2<f32> {
  let t = textureSampleLevel(crownTex, crownSamp, w / ${f(CROWN_TILE_M)}, ray.lod);
  let on = smoothstep(-0.05, 0.05, csCover(w) - 0.20 - 0.28 * t.g);
  var h = t.r * ray.tall;
  if (ray.leaf > 0.01) {
    let q = vec2<f32>(0.8 * w.x - 0.6 * w.y, 0.6 * w.x + 0.8 * w.y) / 74.0;
    h += (textureSampleLevel(crownTex, crownSamp, q, max(0.0, ray.lod + 1.8)).b - 0.5) * 2.2 * ray.leaf * smoothstep(0.15, 0.4, t.r);
  }
  return vec2<f32>(h * on, t.g);
}

struct CanopyFsOut { @location(0) color: vec4<f32>, @builtin(frag_depth) depth: f32 };

@fragment
fn fsCanopy(in: CanopyVsOut) -> CanopyFsOut {
  if (in.shell.x < 0.25) { discard; }
  let d = length(in.groundXZ);
  let rd = normalize(in.worldPos - world.eye.xyz);
  let flatLen = max(length(rd.xz), 1e-4);
  let e = rd.xz / flatLen;
  let pix = max(0.05, d * 2.0 * world.camUp.w / max(world.haze.w, 1.0) / flatLen);
  var ray: Ray;
  ray.lift = in.shell.x;
  ray.tall = in.shell.y;
  // 땅이 둥글게 가라앉는 몫만큼 시선이 땅에서 뜸
  ray.slope = rd.y / flatLen + (earthCurvatureDrop(vec2<f32>(d + 50.0, 0.0)) - earthCurvatureDrop(vec2<f32>(d, 0.0))) / 50.0;
  ray.ahead = in.ahead;
  ray.lod = max(0.0, log2(pix * ${f(CROWN_TILE_SIZE / CROWN_TILE_M)}));
  ray.leaf = 1.0 - smoothstep(0.18, 0.55, pix);

  var u = 0.0;
  var prev = 0.0;
  var y = ray.lift;
  let lip = 1.0 / (abs(ray.slope - ray.ahead.x / 20.0) + 1.1);
  let minStep = max(0.45, pix * 0.7);
  let maxStep = 6.0 + pix * 2.0;
  var hit = false;
  for (var i = 0; i < 28; i++) {
    let was = y;
    y = csOver(ray, u);
    if (y <= 0.05) { hit = true; break; }
    if (y > ray.tall && y > was) { discard; }
    let c = csCrown(ray, in.groundXZ + e * u);
    if (y <= c.x) { hit = true; break; }
    prev = u;
    u += clamp((y - c.x) * lip, minStep * (1.0 + 0.16 * f32(i)), maxStep * (1.0 + 0.10 * f32(i)));
  }
  if (!hit && y > ray.tall * 0.72) { discard; }
  if (hit && u > prev) {
    var a = prev;
    for (var i = 0; i < 4; i++) {
      let m = 0.5 * (a + u);
      if (csOver(ray, m) <= max(0.05, csCrown(ray, in.groundXZ + e * m).x)) { u = m; } else { a = m; }
    }
  }
  let g = in.groundXZ + e * u;
  y = csOver(ray, u);
  let c = csCrown(ray, g);
  if (y <= 0.3 && csCover(g) < 0.20) { discard; }

  let hitPos = in.worldPos + rd * (u / flatLen);
  let clip = projectWorld(hitPos);
  let slantM = (d + u) / flatLen;

  let q = max(mix(0.6, 0.3, ray.leaf), pix);
  let hE = csCrown(ray, g + vec2<f32>(q, 0.0)).x - csCrown(ray, g - vec2<f32>(q, 0.0)).x;
  let hS = csCrown(ray, g + vec2<f32>(0.0, q)).x - csCrown(ray, g - vec2<f32>(0.0, q)).x;
  let crownG = clamp(vec2<f32>(hE, hS) / (2.0 * q), vec2<f32>(-2.4), vec2<f32>(2.4));
  let N = normalize(vec3<f32>(-in.slopeElev.x - crownG.x, 1.0, -in.slopeElev.y - crownG.y));
  let rel = clamp(max(y, 0.0) / max(ray.tall, 0.5), 0.0, 1.0);
  let open = mix(0.30, 1.0, smoothstep(0.12, 0.82, rel));

  let sunDir = normalize(world.sun.xyz);
  let lf = max(length(sunDir.xz), 1e-3);
  let toSun = sunDir.xz / lf;
  let up = max(sunDir.y, 0.02) / lf - dot(in.slopeElev.xy, toSun);
  var selfT = 1.0;
  var s = 1.2;
  for (var i = 0; i < 4; i++) {
    selfT = min(selfT, 1.0 - smoothstep(0.0, 1.6, csCrown(ray, g + toSun * s).x - (y + up * s)));
    s *= 1.9;
  }

  let elevM = in.slopeElev.z;
  var albedo = forestCrownColor(g, elevM, c.y, terrainExtra.pitReach.y, terrainExtra.pitReach.z,
                                vec4<f32>(terrainExtra.biomeMeta.x, 0.0, terrainExtra.biomeMeta.y, terrainExtra.biomeMeta.z)) * ${f(FOREST_WGSL_GAIN, 2)};
  if (ray.leaf > 0.01) {
    let tuft = textureSampleLevel(crownTex, crownSamp, vec2<f32>(g.x + y * 0.8, g.y - y * 0.6) / 41.0, max(0.0, ray.lod + 2.6)).b;
    albedo *= mix(1.0, mix(0.62, 1.42, smoothstep(0.25, 0.75, tuft)), ray.leaf);
  }
  albedo *= mix(0.55, 1.12, smoothstep(0.1, 0.95, rel));
  let treeline = clamp(terrainExtra.biomeMeta.w, 650.0, 3200.0);
  let snow = smoothstep(treeline + 250.0, treeline + 850.0, elevM) * smoothstep(0.25, 0.85, N.y) * smoothstep(0.35, 0.8, rel);
  albedo = mix(albedo, vec3<f32>(0.54, 0.58, 0.64), clamp(snow, 0.0, 0.88));

  let light = computeBrunetonLightingBase(hitPos, max(elevM, 0.0));
  let ndotl = max(dot(N, sunDir), 0.0);
  let sunUpGate = smoothstep(${f(SUN_UP[0], 2)}, ${f(SUN_UP[1], 2)}, sunDir.y);
  var terrainShadow = 1.0;
  if (ndotl > 0.001 && sunUpGate > 0.001) { terrainShadow = sampleTerrainSunShadow(g, elevM + ray.tall * 0.5, sunDir, slantM); }
  let phase = mix(0.62, 1.06, smoothstep(-0.85, 0.85, dot(-rd, sunDir)));
  let direct = light.sunIrr * light.cloudT * terrainShadow * ndotl * sunUpGate * phase * selfT;
  let rad = albedo * (direct + light.skyIrr * (0.55 + 0.45 * N.y) * 0.86 * open) * (1.0 / PI);

  var out: CanopyFsOut;
  out.color = vec4<f32>(max(applyAerialPerspective(rad, hitPos), vec3<f32>(0.0)), 1.0);
  out.depth = clamp(clip.z / max(clip.w, 1e-3), 0.0, 1.0);
  return out;
}
`;
