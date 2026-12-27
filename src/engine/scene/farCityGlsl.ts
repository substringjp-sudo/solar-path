/**
 * farCityGlsl.ts — 먼 도시의 낮 모습. 건물 윤곽(BuildingFieldShadersFar)과 그 너머 땅(TerrainFieldFrag3)이 같은 벽 색을 씁니다.
 *
 * 건물 자료는 14 km 까지라 그 밖의 도시는 땅만 보입니다. 비스듬히 보는 도시는 땅이 아니라 **벽과 지붕**이 보이므로,
 * 밤 불빛 지도(±60 km)의 밝기를 건물 밀도로 보고 시선이 벽에 걸리는 몫을 셉니다:
 *   벽 몫 = 1 − exp(−λ_f / tan φ)   (λ_f 정면 면적비, φ 내려다보는 각)
 */
/** 도심(밀도 1)의 정면 면적비 — 도시 기후학의 시가지 범위 0.1~0.4 가운데 값. */
export const CITY_FRONTAL_LAMBDA = 0.22;
/** 건물 윤곽이 성겨지는 거리 ~ 자료가 끝나는 거리(m): 이 사이에서 땅이 도시 색을 이어받습니다. */
export const FAR_CITY_GROUND_M = [5500, 11500] as const;

export const FAR_CITY_ALB_GLSL = /* glsl */ `
const vec3 FC_WALL_WARM = vec3(0.148, 0.145, 0.140);
const vec3 FC_WALL_COOL = vec3(0.122, 0.128, 0.138);
`;

export const FAR_CITY_GROUND_GLSL = /* glsl */ `
  // ── 건물 자료 너머의 도시(낮): 벽 · 지붕 몫을 땅의 색 · 직달 · 하늘빛에 섞음(farCityGlsl.ts) ──
  if (uCityPatchValid > 0.5 && vDistM > ${FAR_CITY_GROUND_M[0].toFixed(1)}) {
    vec2 fcUv = vec2(vGround.x, -vGround.y) / max(1.0, 2.0 * uCityPatchHalfM) + 0.5;
    float fcEdge = 1.0 - smoothstep(0.85, 0.99, max(abs(fcUv.x * 2.0 - 1.0), abs(fcUv.y * 2.0 - 1.0)));
    float fcDay = smoothstep(-0.105, 0.035, uSunAltRad);
    float fcD = smoothstep(0.04, 0.55, texture2D(uCityPatchTex, clamp(fcUv, 0.005, 0.995)).r * 1.25) * fcEdge * fcDay
      * (1.0 - smoothstep(0.10, 0.28, slope)) * (1.0 - waterMix) * (1.0 - wet) * (1.0 - snowMask * 0.8)
      * smoothstep(${FAR_CITY_GROUND_M[0].toFixed(1)}, ${FAR_CITY_GROUND_M[1].toFixed(1)}, vDistM);
    if (fcD > 0.003) {
      vec3 fcV = normalize(vViewDir);
      vec2 fcH = normalize(fcV.xz + vec2(1e-5));
      float fcTan = max(abs(fcV.y) / max(length(fcV.xz), 1e-3), 0.004);
      // 동네마다 다른 밀도: 화면 한 점보다 작은 결은 빼고 큰 결만
      float fcPx = max(length(dFdx(vGround)), length(dFdy(vGround)));
      float fcN = (tn_noise(wGround / 260.0 + vec2(7.3, 2.9)) - 0.5) * (1.0 - smoothstep(90.0, 260.0, fcPx))
        + (tn_noise(wGround / 1100.0 + vec2(1.7, 8.1)) - 0.5) * (1.0 - smoothstep(400.0, 1100.0, fcPx));
      float fcDens = clamp(fcD * (1.0 + fcN * 0.9), 0.0, 1.0);
      float fcWall = 1.0 - exp(-${CITY_FRONTAL_LAMBDA.toFixed(3)} * fcDens / fcTan);
${FAR_CITY_ALB_GLSL}      vec3 fcWallAlb = mix(FC_WALL_WARM, FC_WALL_COOL, 0.5) * 0.9;
      // 낮은 해에서는 앞 건물이 뒷벽을 가림: 볕 드는 벽 몫 = (1 − exp(−λ/tan h)) · tan h / λ. 해를 등지고 보면 볕 든 면만 보임(핫스폿).
      float fcCos = max(0.0, dot(vec3(-fcH.x, 0.0, -fcH.y), sun));
      float fcTanS = max(tan(clamp(uSunAltRad, 0.0, 1.45)), 0.01);
      float fcLam = max(${CITY_FRONTAL_LAMBDA.toFixed(3)} * fcDens, 0.01);
      float fcOpen = min(1.0, (1.0 - exp(-fcLam / fcTanS)) * fcTanS / fcLam);
      fcOpen = mix(fcOpen, 1.0, pow(fcCos, 6.0));
      // 건물 한 채 크기(10 km 에서 폭 약 50 m · 높이 약 14 m)의 벽 · 틈 얼룩. 화면 점보다 작아지면 평균으로.
      vec2 fcAng = vec2(atan(fcV.x, -fcV.z) / 0.005, fcV.y / 0.0014);
      vec2 fcAw = fwidth(fcAng);
      float fcGrain = (tn_noise(fcAng) - 0.5) * (1.0 - smoothstep(0.35, 1.1, max(fcAw.x < 3.0 ? fcAw.x : 0.0, fcAw.y)));
      float fcMot = clamp(1.0 + fcGrain * 1.1 + fcN * 0.5, 0.35, 1.6);
      float fcWallSun = fcCos * sunVisLit * fcOpen * fcMot;
      fcWallAlb *= mix(1.0, fcMot, 0.5);
      fcWall *= 0.85;   // 지붕 · 길 · 나무가 차지하는 나머지
      outLitAlb = mix(mix(outLitAlb, urbLitAlb, fcDens), fcWallAlb, fcWall);
      litOut = mix(litOut, clamp(fcWallSun, 0.0, 1.0), fcWall * (1.0 - moonShare));
      amb = mix(amb, 0.50, fcWall);   // 윤곽 벽의 하늘 몫 0.62 × 아래로 갈수록 어두운 결
    }
  }
`;
