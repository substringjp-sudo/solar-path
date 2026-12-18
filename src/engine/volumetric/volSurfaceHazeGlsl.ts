/**
 * volSurfaceHazeGlsl.ts — 하늘 효과 셰이더(volumetricShaders.ts · patchAerialAtmosphereEffect)에 주입하는 순수 GLSL 조각.
 * 변수 참조가 없는 문자열 배열이라 함수 밖으로 뺐습니다(동결 상한 970줄 아래로 — 내용은 그대로).
 */

export const SUN_HAZE_AND_CLOUD_SHELL_GLSL: string[] = [
  // 구면 지수 연무층(경계층 H=1.5km 72% + 하부 대류권 H=3.2km 28%, 굴절 유효 반지름 Re=7320km)의 태양 입사 경로 Chapman 투과율
  'vec3 volSunHazeT(float hKm, float sinA, vec2 hp) {',
  '  if (hp.x <= 0.005) return vec3(1.0);',
  '  float h = max(0.0, hKm);',
  '  float sa = abs(sinA);',
  '  float ch1 = 1.0 / (sa + 0.0114 * exp(-2440.0 * sa * sa));',
  '  float ch2 = 1.0 / (sa + 0.0165 * exp(-1145.0 * sa * sa));',
  '  float m1 = exp(-h / 1.5) * ch1;',
  '  float m2 = exp(-h / 3.2) * ch2;',
  // 해 원반(각반경 0.265°)이 이 점의 지평선(내림각 √(2h/Re)) 위에 남은 몫 — 옛 smoothstep(0, 0.18 km, hMin) 은 땅 높이에서 해 0° 순간 1 → 0.07 로 끊겼음.
  '  float discVis = smoothstep(-0.00463, 0.00463, asin(clamp(sinA, -1.0, 1.0)) + sqrt(2.0 * h / 7320.0));',
  '  if (discVis <= 0.0) return vec3(0.0);',
  '  if (sinA < 0.0) {',
  '    float hMin = h - 0.5 * 7320.0 * sinA * sinA;',
  '    float hSafe = max(hMin, 0.02);',
  '    m1 = max(0.0, 2.0 * exp(-hSafe / 1.5) * 87.7 - m1);',
  '    m2 = max(0.0, 2.0 * exp(-hSafe / 3.2) * 60.6 - m2);',
  '    vec3 tau0 = hp.x * pow(vec3(640.0, 550.0, 460.0) / 550.0, vec3(-hp.y));',
  '    return exp(-min(tau0 * (0.72 * m1 + 0.28 * m2), vec3(40.0))) * discVis;',
  '  }',
  '  vec3 tau0 = hp.x * pow(vec3(640.0, 550.0, 460.0) / 550.0, vec3(-hp.y));',
  '  return exp(-min(tau0 * (0.72 * m1 + 0.28 * m2), vec3(40.0))) * discVis;',
  '}',
  // 2D 원거리 구름 껍질·바다 구름 반사 공용: 구름 밑면 산란 + 구름까지 공중 산란(감쇠·채도 보정 포함).
  'vec3 volEvalCloudShell(vec3 startP, vec3 dir, float distKm, float block) {',
  '  vec3 hit = startP + dir * distKm;',
  '  vec3 hitUp = normalize(hit);',
  '  vec3 skyE;',
  '  vec3 sunE = GetSunAndSkyIrradiance(hit, hitUp, sunDirection, skyE);',
  '  float sunH = max(0.0, dot(hitUp, sunDirection));',
  '  vec3 cloud = (skyE + sunE * sunH * cloudSkyT * (1.0 - farAirShade)) * 0.14;',
  '  float cloudL = dot(cloud, vec3(0.2126, 0.7152, 0.0722));',
  '  cloud = mix(cloud, vec3(cloudL), 0.7 * block);',
  '  vec3 t;',
  '  float shKm = block * min(distKm, 350.0);',
  '  vec3 inScat = max(GetSkyRadianceToPoint(startP, hit, shKm, sunDirection, t), vec3(0.0));',
  '  float inL = dot(inScat, vec3(0.2126, 0.7152, 0.0722));',
  '  float shFrac = clamp(shKm / max(distKm, 0.01), 0.0, 1.0);',
  '  inScat = mix(inScat, mix(vec3(inL), inScat, 0.3), block) * mix(1.0, mix(cloudSkyT, 1.0, shFrac), block);',
  '  return cloud * t + inScat;',
  '}',
];
