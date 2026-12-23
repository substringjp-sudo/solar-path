/**
 * natureGlsl.ts — 자연 지형(실험, 기본 끔: `terrainLook.nature`)의 셰이더 조각.
 *
 * 땅 종류를 비탈 · 고도로 짐작하지 않고 위성 자료(`landcoverTiles.ts`)에서 읽고, 종류마다 멀리서 눈에 띄는 특징만 그립니다.
 * 전부 `#ifdef NATURE` 안이라 끄면 셰이더 글자가 예전과 같은 결과를 냅니다. 새 샘플러 없음(uLandcoverTex 재사용).
 */
import { NATURE_LEVELS, NATURE_SIZE } from '../../utils/terrain/landcoverTiles';

const f1 = (v: number): string => v.toFixed(1);
const EDGE = (0.5 / NATURE_SIZE).toFixed(6);
const [L0, L1, L2] = NATURE_LEVELS.map((l) => f1(l.halfM));

/** main 앞: 땅 종류 읽기 + 화소 크기에 맞춘 결. */
export const NATURE_READ_GLSL = /* glsl */ `
#if defined(NATURE) && !defined(TERRAIN_DIST_OUT) && !defined(TERRAIN_LAMP_OUT) && !defined(TERRAIN_MAIN_LITE)
vec4 nat_level(vec2 g, float lv, float halfM) {
  vec2 u = clamp((g + halfM) / (2.0 * halfM), ${EDGE}, 1.0 - ${EDGE});
  return texture2D(uLandcoverTex, vec2(u.x, (u.y + lv) / 3.0));
}
/** 땅 종류(R 숲 · G 풀밭 · B 논밭 · A 맨땅). known = 자료가 있는 정도. 칸 경계는 잡음으로 흔들어 네모가 안 보이게. */
vec4 nat_at(vec2 g, vec2 w, out float known) {
  known = 0.0;
  if (uLandcoverValid < 0.5) return vec4(0.0);
  vec2 c = g + uUrbanEyeOffset;
  float d = max(abs(c.x), abs(c.y));
  if (d >= ${L2}) return vec4(0.0);
  float b0 = smoothstep(${L0} * 0.80, ${L0} * 0.98, d);
  float b1 = smoothstep(${L1} * 0.80, ${L1} * 0.98, d);
  float cell = 2.0 * mix(mix(${L0}, ${L1}, b0), ${L2}, b1) / ${f1(NATURE_SIZE)};
  c += (vec2(tn_gnoise(w / (cell * 1.7) + 3.1), tn_gnoise(w / (cell * 1.7) + 47.9)) - 0.5) * cell * 2.4;
  vec4 t = b0 >= 1.0 ? vec4(0.0) : nat_level(c, 0.0, ${L0});
  if (b0 > 0.0) t = mix(t, b1 >= 1.0 ? vec4(0.0) : nat_level(c, 1.0, ${L1}), b0);
  if (b1 > 0.0) t = mix(t, nat_level(c, 2.0, ${L2}), b1);
  known = smoothstep(0.004, 0.02, dot(t, vec4(1.0))) * (1.0 - smoothstep(${L2} * 0.88, ${L2} * 0.99, d));
  return t * known;
}
/** 화면에서 늘 비슷한 크기로 보이는 결(-0.5..0.5) — 거리에 따라 옥타브가 이어서 바뀝니다. minM 보다 잔 결은 없음. */
float nat_grain(vec2 w, float pix, float minM) {
  float l = log2(max(pix * 5.0, minM));
  float c = exp2(floor(l)); float f = fract(l);
  float a = tn_gnoise(w / c + 5.3), b = tn_gnoise(TN_ROT * w / (c * 2.0) + 17.9), d = tn_gnoise(w / (c * 4.0) + 31.7);
  return mix(a * 0.6 + b * 0.4, b * 0.6 + d * 0.4, f) - 0.5;
}
/** x = 결, y = 해 쪽으로 기운 면(+) · 등진 면(−): 한 발 옆의 결과 견준 양각. */
vec2 nat_relief(vec2 w, vec2 sunXZ, float pix, float minM) {
  float e = max(pix * 5.0, minM) * 0.45;
  float h = nat_grain(w, pix, minM);
  return vec2(h, h - nat_grain(w + sunXZ * e, pix, minM));
}
#endif
`;

/** Frag2: 지도 폴리곤 대신 자료를 읽고, 숲인 비탈은 바위가 아니게 · 맨땅인 비탈은 바위로. */
export const NATURE_CLASS_GLSL = /* glsl */ `
#ifdef NATURE
  float natK = 0.0;
  lcWeights = nat_at(vGround, wGround, natK);
  rockMask *= 1.0 - 0.85 * lcWeights.r * (1.0 - smoothstep(1.2, 2.0, slope));
  rockMask = max(rockMask, lcWeights.a * smoothstep(0.20, 0.55, slope));
#endif
`;
export const NATURE_URBAN_GLSL = /* glsl */ `
#ifdef NATURE
  urbanMask *= 1.0 - 0.92 * clamp(dot(lcWeights, vec4(1.0)), 0.0, 1.0);
#endif
`;

/** Frag3: 종류 가중치를 재질 마스크로. natSand = 모래(해변 · 사구), natBarren = 나머지 맨땅(흙 · 자갈 · 황무지). */
export const NATURE_SAND_GLSL = /* glsl */ `
#ifdef NATURE
  float natShore = 1.0 - smoothstep(6.0, 14.0, elevF);
  float natDune = smoothstep(0.60, 0.76, tn_noise(wGround / 900.0 + vec2(5.1, 12.8)));
  float natSand = lcWeights.a * mix(natShore, natDune, smoothstep(0.25, 0.55, biomeArid)) * (1.0 - smoothstep(0.22, 0.50, slope));
  float natBarren = max(0.0, lcWeights.a - natSand) * natClear;
  lcWeights.a = natSand;
  desertDune *= 1.0 - natK;
  float natWaveVis = smoothstep(1.0, 3.0, 0.42 / pixG);   // 바람 물결 42 cm — 멀면 평균
  sandRipple = mix(0.5, 0.5 + 0.5 * sin(dot(wGround, vec2(0.76, 0.65)) * 15.0 + tn_gnoise(wGround / 2.6) * 7.0 + tn_gnoise(wGround / 11.0) * 9.0), natWaveVis);
#endif
`;
export const NATURE_FOREST_GLSL = /* glsl */ `
#ifdef NATURE
  mtnForest *= 1.0 - natK;
  parkForest *= 1.0 - natK;
#endif
`;

/** 논밭: 마을 단위(≈430 m)로 방향이 다른 100×30 m 필지. */
export const NATURE_FARM_GLSL = /* glsl */ `
#ifdef NATURE
    vec2 natDv; vec3 natDist = tn_cell(wGround / 430.0, natDv);
    float natA = natDist.z * 3.14159;
    farmP = mat2(cos(natA), -sin(natA), sin(natA), cos(natA)) * wGround;
    farmSz = vec2(100.0, 30.0);
#endif
`;

/** Frag3 볼륨 경로: 재질 색을 섞은 뒤, 포장 앞. */
export const NATURE_LIT_GLSL = /* glsl */ `
#ifdef NATURE
  {
    float natOn = natK * natClear;
    vec2 sXZ = normalize(sun.xz + vec2(1e-5));
    float rockW = clamp(rockMaskHi * natClear, 0.0, 1.0) * natK;
    float forestW = clamp(forestMaskHi, 0.0, 1.0) * natK;
    float barrenW = natBarren * (1.0 - rockW);
    float farmW = farmMask * natK, sandW = sandMask * natK;
    float grassW = clamp(natOn - rockW - forestW - barrenW - farmW - sandW, 0.0, 1.0);

    // 황무지: 자갈 얼룩 · 마른 물길 · 드문 덤불
    if (barrenW > 0.001) {
      vec2 bw = wGround + (vec2(tn_gnoise(wGround / 160.0), tn_gnoise(wGround / 160.0 + 9.7)) - 0.5) * 130.0;
      float wash = 1.0 - abs(tn_gnoise(bw / vec2(310.0, 190.0) + 2.3) * 2.0 - 1.0);
      wash = smoothstep(0.86, 0.97, wash) * smoothstep(1.0, 3.0, 24.0 / pixG);
      float stony = smoothstep(0.35, 0.65, 0.6 * tn_gnoise(wGround / 420.0 + 7.1) + 0.4 * tn_gnoise(wGround / 90.0 + 3.3));
      vec3 dirt = mix(vec3(0.094, 0.078, 0.056), vec3(0.158, 0.122, 0.084), biomeArid);
      vec3 gravel = mix(vec3(0.088, 0.084, 0.078), vec3(0.112, 0.088, 0.068), biomeArid);
      vec3 bar = mix(dirt, gravel, stony);
      bar = mix(bar, bar * vec3(1.32, 1.28, 1.20), wash);
      vec2 bg; vec2 bush = tc_crownLayer(wGround / 3.2 + 11.3, 0.075, 0.8, bg);
      float bushOn = bush.x * step(0.62, bush.y);
      float bushVis = smoothstep(1.0, 3.0, 1.8 / pixG);
      bar = mix(bar, mix(vec3(0.046, 0.052, 0.030), vec3(0.074, 0.070, 0.046), biomeArid), mix(0.10, smoothstep(0.10, 0.45, bushOn), bushVis) * (1.0 - wash));
      natLitAlb = mix(natLitAlb, bar, barrenW);
    }
    // 바위: 화산대가 아니면 밝은 화강암 · 세로 절리. 틈은 어둡게.
    if (rockW > 0.001) {
      vec3 granite = mix(vec3(0.128, 0.124, 0.114), vec3(0.150, 0.104, 0.072), biomeArid);
      float joint = tn_gnoise(vec2(dot(wGround, vec2(nMacro.z, -nMacro.x) / max(length(nMacro.xz), 0.05)) / 7.0, elevF / 34.0) + 4.7);
      granite *= mix(1.0, mix(0.62, 1.16, smoothstep(0.28, 0.62, joint)), smoothstep(1.0, 3.0, 7.0 / pixG)) * mix(1.0, rockStrataShade, biomeArid);
      natLitAlb = mix(natLitAlb, granite, rockW * (1.0 - biomeVolc * 0.9));
    }
    // 논밭: 필지마다 다른 밝기 + 마을 사이 농로
    if (farmW > 0.001) {
      natLitAlb *= mix(1.0, 0.80 + 0.42 * natFarmTone, farmW);
      float track = (1.0 - smoothstep(1.6, 2.6, natFarmEdge)) * smoothstep(0.6, 2.0, 4.0 / pixG);
      natLitAlb = mix(natLitAlb, vec3(0.092, 0.084, 0.068), track * 0.8 * farmW);
    }

    // 종류마다 다른 거칠기의 결과 양각. 숲은 가까우면 낙엽 · 풀, 멀면 나무 뭉치(8 m 아래로는 안 잘아짐).
    float minM = mix(0.05, 7.0, forestW * smoothstep(60.0, 220.0, vDistM));
    vec2 rel = nat_relief(wGround, sXZ, pixG, minM);
    float ampC = forestW * 0.62 + grassW * 0.46 + rockW * 0.42 + barrenW * 0.26 + sandW * 0.10 + farmW * 0.30;
    float nearSoft = mix(0.55, 1.0, smoothstep(15.0, 140.0, vDistM));   // 발밑은 결이 크게 보여 약하게
    float ampL = forestW * 1.30 + grassW * 0.70 + rockW * 1.30 + barrenW * 0.62 + sandW * 0.22 + farmW * 0.50;
    rel *= nearSoft;
    natLitAlb *= clamp(1.0 + rel.x * ampC * 2.0, 0.35, 1.8);
    // 발밑 숲 바닥: 매끈한 이끼 대신 낙엽 · 흙 얼룩
    float floorW = forestW * (1.0 - smoothstep(25.0, 90.0, vDistM));
    if (floorW > 0.001) {
      float lit = smoothstep(0.42, 0.62, 0.55 * tn_gnoise(wGround / 1.7 + 8.8) + 0.45 * tn_gnoise(wGround / 0.45 + 2.2));
      natLitAlb = mix(natLitAlb, natLitAlb * mix(vec3(1.0), vec3(2.3, 1.55, 1.15), lit), floorW * 0.75);
    }
    litOut = clamp(litOut * clamp(1.0 + rel.y * ampL * 2.2 * smoothstep(0.02, 0.25, sun.y), 0.35, 1.7), 0.0, 1.0);
    amb *= clamp(1.0 + rel.x * ampC * 0.8, 0.7, 1.25);
  }
#endif
`;
