/**
 * roadPalette.ts — 땅 도로와 다리 상판이 함께 쓰는 차도 색(반사율). 한 길이 땅과 다리를 번갈아 지나도 색이 이어지게 한 곳에 둡니다.
 */
type Rgb = readonly [number, number, number];
const text = (c: Rgb) => c.map((v) => v.toFixed(3)).join(', ');
const glsl = (c: Rgb) => `vec3(${text(c)})`;
const wgsl = (c: Rgb) => `vec3<f32>(${text(c)})`;

export const ROAD_GLSL_COLOR = {
  asphalt: glsl([0.017, 0.019, 0.024]),
  white: glsl([0.40, 0.40, 0.39]),
  yellow: glsl([0.40, 0.25, 0.045]),
};
export const ROAD_WGSL_COLOR = {
  asphalt: wgsl([0.048, 0.050, 0.054]),
  white: wgsl([0.58, 0.58, 0.56]),
  yellow: wgsl([0.54, 0.42, 0.12]),
};
