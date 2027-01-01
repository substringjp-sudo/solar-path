/**
 * farCityGlsl.ts — 먼 도시의 낮 모습. 건물 윤곽(BuildingFieldShadersFar)과 그 너머 땅(TerrainFieldFrag3)이 같은 벽 색을 씁니다.
 *
 * 상자 건물은 가까운 것부터 정해진 수만 서고, 그 사이와 너머는 땅만 보입니다. 비스듬히 보는 도시는 땅이 아니라 **벽과 지붕**이 보이므로,
 * 밤 불빛 지도(±60 km)의 밝기를 건물 밀도로 보고 시선이 벽에 걸리는 몫을 셉니다:
 *   벽 몫 = 1 − exp(−λ_f / tan φ)   (λ_f 정면 면적비, φ 내려다보는 각)
 */
/** 도심(밀도 1)의 정면 면적비 — 도시 기후학의 시가지 범위 0.1~0.4 가운데 값. */
export const CITY_FRONTAL_LAMBDA = 0.22;
/** 땅이 시가지 색(풀빛 아님)으로 바뀌는 거리(m) — 여기서부터 땅 종류 지도 밖 */
export const FAR_CITY_GROUND_M = [5500, 11500] as const;
/**
 * 땅이 벽 몫을 이어받는 거리(m). 상자 건물은 수가 정해져 있어(farStage.ts · farCitySynth.ts) 사이사이 땅이 드러나는데
 * (시부야 145 m 에서 6 km 20 %, 11 km 40 %, 25 km 80 %), 그 틈으로 보이는 것은 땅이 아니라 뒤 건물의 벽입니다. 숲 자리는 뺍니다.
 */
export const FAR_CITY_WALL_M = [3500, 6000] as const;

export const FAR_CITY_ALB_GLSL = /* glsl */ `
const vec3 FC_WALL_WARM = vec3(0.148, 0.145, 0.140);
const vec3 FC_WALL_COOL = vec3(0.122, 0.128, 0.138);
`;
/** 땅에 칠하는 먼 벽의 평균 색(위 두 색의 가운데 × 0.9) — WebGPU 가 씀 */
export const FAR_CITY_WALL_ALB = [0.1215, 0.1229, 0.1251] as const;

/**
 * 윤곽 한 장을 **각진 상자**로 칠하기. `aSide` 의 소수부에 건물의 실제 방향(0~90°, farBuildingsLoad.ts `packSilSide`)이 실려 옵니다.
 * 보이는 두 벽면의 너비 비율과 법선을 구해 모서리에서 색이 딱 갈리게 합니다(예전엔 둥근 기둥처럼 번졌음).
 */
export const SIL_SIDE_VERT_GLSL = /* glsl */ `
float sil_halfWidthM(float side) { return floor(abs(side)) * 0.1; }
float sil_axis(float side) { return fract(abs(side)) / 0.98; }
`;
export const SIL_FACE_GLSL = /* glsl */ `
// x: 윤곽 왼쪽 −1 ~ 오른쪽 +1, axis: 건물 방향 0~1(= 0~90°), toEye: 벽에서 눈 쪽, right: 화면 오른쪽
vec2 sil_faceNormal(float x, float axis, vec2 toEye, vec2 right) {
  float th = axis * 1.5707963;
  vec2 u = vec2(cos(th), sin(th));
  vec2 v = vec2(-u.y, u.x);
  float du = dot(u, toEye), dv = dot(v, toEye);
  u *= du < 0.0 ? -1.0 : 1.0;
  v *= dv < 0.0 ? -1.0 : 1.0;
  float wu = abs(du) / max(abs(du) + abs(dv), 1e-4);
  bool uLeft = dot(u, right) < dot(v, right);
  float edge = -1.0 + 2.0 * (uLeft ? wu : 1.0 - wu);
  return (x < edge) == uLeft ? u : v;
}
`;

export const FAR_CITY_GROUND_GLSL = /* glsl */ `
  // ── 건물 자료 너머의 도시(낮): 벽 · 지붕 몫을 땅의 색 · 직달 · 하늘빛에 섞음(farCityGlsl.ts) ──
  if (uCityPatchValid > 0.5 && vDistM > ${FAR_CITY_WALL_M[0].toFixed(1)}) {
    vec2 fcUv = vec2(vGround.x, -vGround.y) / max(1.0, 2.0 * uCityPatchHalfM) + 0.5;
    float fcEdge = 1.0 - smoothstep(0.85, 0.99, max(abs(fcUv.x * 2.0 - 1.0), abs(fcUv.y * 2.0 - 1.0)));
    float fcDay = smoothstep(-0.105, 0.035, uSunAltRad);
    float fcD = smoothstep(0.04, 0.55, texture2D(uCityPatchTex, clamp(fcUv, 0.005, 0.995)).r * 1.25) * fcEdge * fcDay
      * (1.0 - smoothstep(0.10, 0.28, slope)) * (1.0 - waterMix) * (1.0 - wet) * (1.0 - snowMask * 0.8);
    if (fcD > 0.003) {
      vec3 fcV = normalize(vViewDir);
      vec2 fcH = normalize(fcV.xz + vec2(1e-5));
      float fcTan = max(abs(fcV.y) / max(length(fcV.xz), 1e-3), 0.004);
      float fcFar = smoothstep(${FAR_CITY_WALL_M[0].toFixed(1)}, ${FAR_CITY_WALL_M[1].toFixed(1)}, vDistM);
      float fcDens = clamp(fcD, 0.0, 1.0), fcGround = fcDens * smoothstep(${FAR_CITY_GROUND_M[0].toFixed(1)}, ${FAR_CITY_GROUND_M[1].toFixed(1)}, vDistM);
      fcDens *= 1.0 - forestMask;
      float fcWall = (1.0 - exp(-${CITY_FRONTAL_LAMBDA.toFixed(3)} * fcDens / fcTan)) * fcFar;
${FAR_CITY_ALB_GLSL}      vec3 fcWallAlb = mix(FC_WALL_WARM, FC_WALL_COOL, 0.5) * 0.9;
      // 낮은 해에서는 앞 건물이 뒷벽을 가림: 볕 드는 벽 몫 = (1 − exp(−λ/tan h)) · tan h / λ. 해를 등지고 보면 볕 든 면만 보임(핫스폿).
      float fcCos = max(0.0, dot(vec3(-fcH.x, 0.0, -fcH.y), sun));
      float fcTanS = max(tan(clamp(uSunAltRad, 0.0, 1.45)), 0.01);
      float fcLam = max(${CITY_FRONTAL_LAMBDA.toFixed(3)} * fcDens, 0.01);
      float fcOpen = min(1.0, (1.0 - exp(-fcLam / fcTanS)) * fcTanS / fcLam);
      fcOpen = mix(fcOpen, 1.0, pow(fcCos, 6.0));
      // 건물 한 채 크기(20 km 에서 폭 약 50 m · 높이 약 14 m)의 네모 벽 조각: 줄마다 어긋난 벽돌 칸, 칸 안은 한 색. 화면 점보다 작아지면 평균으로.
      vec2 fcAng = vec2(atan(fcV.x, -fcV.z) / 0.0025, fcV.y / 0.0007);
      vec2 fcAw = fwidth(fcAng);
      float fcRow = floor(fcAng.y);
      vec2 fcCell = vec2(floor(fcAng.x + tn_hash(vec2(fcRow, 3.7)) * 7.0), fcRow);
      float fcGrain = (tn_hash(fcCell) - 0.5) * (1.0 - smoothstep(0.6, 1.6, max(fcAw.x < 3.0 ? fcAw.x : 0.0, fcAw.y)));
      float fcMot = 1.0 + fcGrain * 1.2;
      float fcWallSun = fcCos * sunVisLit * fcOpen * fcMot;
      fcWallAlb *= mix(1.0, fcMot, 0.5);
      fcWall *= 0.85;   // 지붕 · 길 · 나무가 차지하는 나머지
      outLitAlb = mix(mix(outLitAlb, urbLitAlb, fcGround), fcWallAlb, fcWall);
      litOut = mix(litOut, clamp(fcWallSun, 0.0, 1.0), fcWall * (1.0 - moonShare));
      amb = mix(amb, 0.50, fcWall);   // 윤곽 벽의 하늘 몫 0.62 × 아래로 갈수록 어두운 결
    }
  }
`;
