/**
 * satelliteCityGlsl.ts — 위성 브릿지 지형 셰이더용 "도시 높이 격자" 광선 걷기(2026-12-13).
 *
 * 건물 메시 없이 격자(R = 높이/2 m, G = 도로)를 시선 방향으로 걸어(시차 가림 매핑) 지붕 · 벽을 찾고,
 * 해 방향으로 걸어 그림자를 만든다. 지붕 색은 지붕 위치의 위성 영상, 벽은 그 어둡힌 색 + 벽 법선, 밤에는 창문 · 도로 불빛.
 * 지형 프래그먼트 셰이더(uSpanKm · uSatTex · uSatValid 선언 뒤)에 끼워 넣는다.
 */
import { CITY_PX } from '../../utils/buildings/cityHeightRaster';

export const CITY_GLSL = /* glsl */ `
uniform sampler2D uCityTex;
uniform vec3 uCityWin; // (창 북서 모서리 u, v, 창 한 변 길이 uv) — 이 블록 기준
uniform float uCityOn;
const float CITY_PX_F = ${CITY_PX}.0;

float cityHeightM(vec2 q) { return texture2D(uCityTex, q).r * 510.0; }

float cityHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// 건물 · 도로 그려 넣기: satCol(지붕/벽/땅 색) · N(법선) · cityLit(그림자) · emis(밤 불빛)을 고친다.
void cityShade(vec2 uv, vec3 V, vec3 L, float nightT, float sunAbove, inout vec3 satCol, inout vec3 N, out float cityLit, out vec3 emis) {
  cityLit = 1.0;
  emis = vec3(0.0);
  if (uCityOn < 0.5) return;
  vec2 c0 = (uv - uCityWin.xy) / uCityWin.z;
  float edge = min(min(c0.x, 1.0 - c0.x), min(c0.y, 1.0 - c0.y));
  if (edge <= 0.0) return;
  float wEdge = smoothstep(0.0, 0.14, edge);

  float uvPerM = 1.0 / (uSpanKm * 1000.0 * uCityWin.z);
  vec2 rayStep = (V.xz / max(V.y, 0.12)) * uvPerM; // 높이 1 m 오를 때 시선의 수평 이동
  const float HMAX = 150.0;
  const int STEPS = 14;
  float stepH = HMAX / float(STEPS);
  float hitH = -1.0;
  vec2 hitUv = c0;
  for (int i = 0; i < STEPS; i++) {
    float h = HMAX - (float(i) + 0.5) * stepH;
    vec2 q = c0 + rayStep * h;
    if (cityHeightM(q) >= h) { hitH = h; hitUv = q; break; }
  }
  bool building = hitH > 0.0;
  float gh = building ? cityHeightM(hitUv) : 0.0;
  float roofT = building ? smoothstep(stepH * 1.2, 0.0, gh - hitH) : 1.0;
  float roadM = building ? 0.0 : texture2D(uCityTex, hitUv).g;

  vec3 outCol = satCol;
  vec3 outN = N;
  if (building) {
    vec2 buv = uCityWin.xy + hitUv * uCityWin.z;
    vec3 sc = uSatValid > 0.5 ? texture2D(uSatTex, buv).rgb : satCol;
    float e = 1.0 / CITY_PX_F;
    vec2 g = vec2(cityHeightM(hitUv + vec2(e, 0.0)) - cityHeightM(hitUv - vec2(e, 0.0)),
                  cityHeightM(hitUv + vec2(0.0, e)) - cityHeightM(hitUv - vec2(0.0, e)));
    vec3 wn = length(g) > 1.0 ? normalize(vec3(-g.x, 0.0, -g.y)) : N;
    float lum = dot(sc, vec3(0.2126, 0.7152, 0.0722));
    vec3 wallCol = mix(sc, vec3(lum), 0.45) * (0.76 + 0.24 * smoothstep(0.0, 60.0, hitH));
    outCol = mix(wallCol, sc * 1.05, roofT);
    outN = normalize(mix(wn + vec3(0.0, 0.15, 0.0), N, roofT));
    // 해 쪽 그림자: 이 지점에서 해 방향으로 걸어 더 높은 건물이 막는지
    vec2 sunStep = (L.xz / max(L.y, 0.10)) * uvPerM;
    float sh = 0.0;
    for (int j = 1; j <= 8; j++) {
      float dh = float(j) * 11.0;
      if (cityHeightM(hitUv + sunStep * dh) > hitH + dh) { sh = 1.0; break; }
    }
    cityLit = 1.0 - 0.55 * sh * sunAbove;
    // 밤: 벽의 창문(격자 3.5 m 칸, 무작위로 켜짐)
    float wall = 1.0 - roofT;
    vec2 cell = floor(vec2((hitUv.x + hitUv.y) * CITY_PX_F * 0.55, hitH / 3.4));
    float lit = step(0.58, cityHash(cell)) * step(2.5, hitH);
    emis = vec3(1.0, 0.78, 0.45) * lit * wall * nightT * 0.85;
  } else {
    // 땅: 건물 그림자(땅 위 한 점에서 해 쪽으로)
    vec2 sunStep = (L.xz / max(L.y, 0.10)) * uvPerM;
    float sh = 0.0;
    for (int j = 1; j <= 8; j++) {
      float dh = float(j) * 11.0;
      if (cityHeightM(c0 + sunStep * dh) > dh) { sh = 1.0; break; }
    }
    cityLit = 1.0 - 0.6 * sh * sunAbove;
    outCol = satCol * mix(1.0, 0.86, roadM);
    emis = vec3(1.0, 0.72, 0.38) * roadM * nightT * 0.22;
  }
  satCol = mix(satCol, outCol, wEdge);
  N = normalize(mix(N, outN, wEdge));
  cityLit = mix(1.0, cityLit, wEdge);
  emis *= wEdge;
}
`;
