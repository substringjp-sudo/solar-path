/** forestPaletteGlsl.ts — 숲 색(계절 · 기후 · 고도). 두 엔진 공용. 지형 칠(TerrainFieldFrag3)과 같은 색표라 덮개가 끝나는 곳에서 색이 이어집니다. */
export const FOREST_PALETTE_GLSL = /* glsl */ `
float fp_bell(float phase, float center, float width) {
  return 1.0 - smoothstep(width * 0.35, width, abs(fract(phase - center + 0.5) - 0.5));
}
/** 나무 한 그루의 색. tree = 나무마다 다른 값(0..1) */
vec3 forestCrownColor(vec2 w, float elevM, float tree, float phase, float temperate, vec4 biome) {
  vec4 b = clamp(biome, 0.0, 1.0);   // x 건조 · y 화산 · z 열대 · w 아한대
  float t = clamp(temperate * (1.0 - b.x * 0.45), 0.0, 1.0);
  float spring = fp_bell(phase, 0.26, 0.16) * t, autumn = fp_bell(phase, 0.78, 0.17) * t, winter = fp_bell(phase, 0.02, 0.17) * t;
  float stand = 0.55 * tn_noise(w / 68.0 + vec2(19.3, 7.1)) + 0.45 * tn_noise(w / 16.0 + vec2(5.2, 13.8));
  float decid = mix(0.32, 0.68, smoothstep(0.20, 0.80, stand)) * (1.0 - smoothstep(1100.0, 1700.0, elevM) * 0.65) * (1.0 - b.w * 0.72) * (1.0 - b.z * 0.85);
  float kind = fract(tree * 7.31 + 0.13);             // 클수록 침엽(나무갓 타일의 모양과 같은 식)
  float isDecid = smoothstep(-0.10, 0.10, decid + 0.10 - kind);
  float own = fract(tree * 3.77 + 0.41);              // 나무마다 물드는 때 · 색이 조금씩 다름
  vec3 c = mix(vec3(0.021, 0.033, 0.019), vec3(0.026, 0.040, 0.020), isDecid);
  c = mix(c, vec3(0.014, 0.038, 0.016), b.z * 0.85);
  c = mix(c, vec3(0.016, 0.030, 0.022), b.w * 0.80);
  c = mix(c, vec3(0.032, 0.052, 0.020), spring * isDecid * 0.75);
  vec3 gold = mix(vec3(0.060, 0.034, 0.015), vec3(0.070, 0.056, 0.018), clamp(tn_noise(w / 140.0 + vec2(4.4, 13.2)) * 0.6 + own * 0.4, 0.0, 1.0));
  c = mix(c, gold, smoothstep(own * 0.75, own * 0.75 + 0.45, autumn) * isDecid * 0.80);
  c = mix(c, vec3(0.029, 0.026, 0.022), winter * isDecid * 0.85);
  return c * (0.88 + 0.24 * own) * mix(vec3(1.0), vec3(0.90, 0.96, 1.05), clamp(elevM / 650.0, 0.0, 1.0));
}
/** 겨울 낙엽수의 앙상한 정도(0..1). 침엽수 · 열대 · 여름은 0. */
float forestBareFactor(vec2 w, float elevM, float tree, float phase, float temperate, vec4 biome) {
  vec4 b = clamp(biome, 0.0, 1.0);
  float t = clamp(temperate * (1.0 - b.x * 0.45), 0.0, 1.0);
  float winter = fp_bell(phase, 0.02, 0.17) * t;
  if (winter < 0.02) return 0.0;
  float stand = 0.55 * tn_noise(w / 68.0 + vec2(19.3, 7.1)) + 0.45 * tn_noise(w / 16.0 + vec2(5.2, 13.8));
  float decid = mix(0.32, 0.68, smoothstep(0.20, 0.80, stand)) * (1.0 - smoothstep(1100.0, 1700.0, elevM) * 0.65) * (1.0 - b.w * 0.72) * (1.0 - b.z * 0.85);
  float kind = fract(tree * 7.31 + 0.13);
  float isDecid = smoothstep(-0.10, 0.10, decid + 0.10 - kind);
  return winter * isDecid;
}
`;

/** 같은 식의 WGSL. `valueNoise2` 가 앞에 있어야 합니다. */
export const FOREST_PALETTE_WGSL = /* wgsl */ `
fn fp_bell(phase: f32, center: f32, width: f32) -> f32 {
  return 1.0 - smoothstep(width * 0.35, width, abs(fract(phase - center + 0.5) - 0.5));
}
/** 나무 한 그루의 색. tree = 나무마다 다른 값(0..1) */
fn forestCrownColor(w: vec2<f32>, elevM: f32, tree: f32, phase: f32, temperate: f32, biome: vec4<f32>) -> vec3<f32> {
  let b = clamp(biome, vec4<f32>(0.0), vec4<f32>(1.0));   // x 건조 · y 화산 · z 열대 · w 아한대
  let t = clamp(temperate * (1.0 - b.x * 0.45), 0.0, 1.0);
  let spring = fp_bell(phase, 0.26, 0.16) * t; let autumn = fp_bell(phase, 0.78, 0.17) * t; let winter = fp_bell(phase, 0.02, 0.17) * t;
  let stand = 0.55 * valueNoise2(w / 68.0 + vec2<f32>(19.3, 7.1)) + 0.45 * valueNoise2(w / 16.0 + vec2<f32>(5.2, 13.8));
  let decid = mix(0.32, 0.68, smoothstep(0.20, 0.80, stand)) * (1.0 - smoothstep(1100.0, 1700.0, elevM) * 0.65) * (1.0 - b.w * 0.72) * (1.0 - b.z * 0.85);
  let kind = fract(tree * 7.31 + 0.13);             // 클수록 침엽(나무갓 타일의 모양과 같은 식)
  let isDecid = smoothstep(-0.10, 0.10, decid + 0.10 - kind);
  let own = fract(tree * 3.77 + 0.41);              // 나무마다 물드는 때 · 색이 조금씩 다름
  var c = mix(vec3<f32>(0.021, 0.033, 0.019), vec3<f32>(0.026, 0.040, 0.020), isDecid);
  c = mix(c, vec3<f32>(0.014, 0.038, 0.016), b.z * 0.85);
  c = mix(c, vec3<f32>(0.016, 0.030, 0.022), b.w * 0.80);
  c = mix(c, vec3<f32>(0.032, 0.052, 0.020), spring * isDecid * 0.75);
  let gold = mix(vec3<f32>(0.060, 0.034, 0.015), vec3<f32>(0.070, 0.056, 0.018), clamp(valueNoise2(w / 140.0 + vec2<f32>(4.4, 13.2)) * 0.6 + own * 0.4, 0.0, 1.0));
  c = mix(c, gold, smoothstep(own * 0.75, own * 0.75 + 0.45, autumn) * isDecid * 0.80);
  c = mix(c, vec3<f32>(0.029, 0.026, 0.022), winter * isDecid * 0.85);
  return c * (0.88 + 0.24 * own) * mix(vec3<f32>(1.0), vec3<f32>(0.90, 0.96, 1.05), clamp(elevM / 650.0, 0.0, 1.0));
}
/** 겨울 낙엽수의 앙상한 정도(0..1). 침엽수 · 열대 · 여름은 0. */
fn forestBareFactor(w: vec2<f32>, elevM: f32, tree: f32, phase: f32, temperate: f32, biome: vec4<f32>) -> f32 {
  let b = clamp(biome, vec4<f32>(0.0), vec4<f32>(1.0));
  let t = clamp(temperate * (1.0 - b.x * 0.45), 0.0, 1.0);
  let winter = fp_bell(phase, 0.02, 0.17) * t;
  if (winter < 0.02) { return 0.0; }
  let stand = 0.55 * valueNoise2(w / 68.0 + vec2<f32>(19.3, 7.1)) + 0.45 * valueNoise2(w / 16.0 + vec2<f32>(5.2, 13.8));
  let decid = mix(0.32, 0.68, smoothstep(0.20, 0.80, stand)) * (1.0 - smoothstep(1100.0, 1700.0, elevM) * 0.65) * (1.0 - b.w * 0.72) * (1.0 - b.z * 0.85);
  let kind = fract(tree * 7.31 + 0.13);
  let isDecid = smoothstep(-0.10, 0.10, decid + 0.10 - kind);
  return winter * isDecid;
}
/** 나무가 화소보다 작은 먼 숲 · 땅 칠에 쓰는 평균 색 */
fn forestStandColor(w: vec2<f32>, elevM: f32, phase: f32, temperate: f32, biome: vec4<f32>) -> vec3<f32> {
  return mix(forestCrownColor(w, elevM, 0.02, phase, temperate, biome), forestCrownColor(w, elevM, 0.10, phase, temperate, biome), 0.36);
}
`;
