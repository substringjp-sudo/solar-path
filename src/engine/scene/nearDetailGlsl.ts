/**
 * nearDetailGlsl.ts — 근경 정밀(실험, 기본 끔 · `terrainLook.nearDetailOn`)의 셰이더 조각.
 *
 *   ① 유리창: 벽 화소마다 창 · 창틀 · 움푹 들어간 깊이 · 방 안쪽을 시선으로 계산하고, 유리는 **실제 하늘 · 구름**을 비춥니다.
 *      창마다 유리 각도가 조금 달라(±1.4°) 해질녘에 몇 장만 번쩍입니다. 되비친 시선이 건너편 건물에 막히면 하늘 대신 그 벽을 봅니다.
 *   ② 도로 선: `nearGround.ts` 가 적은 중심선 식으로 차선 · 중앙선 · 정지선 · 횡단보도를 실제 치수로 계산합니다.
 *   ④ 접촉 그늘: 벽이 하늘을 가리는 몫 ½(1 − d/√(d²+h²)).
 *   ⑤ 사진 마무리: 아주 가까운 것만 약하게 흐리고 어둡게.
 *
 * 텍스처 단위를 늘리지 않습니다. 유리는 빛 판의 남는 값에 싣습니다(건물 화소만):
 *   거리 판 b = 102/255(벽) … 127/255(전부 유리) · lit2.a = 유리면 방위(0..1 = 북에서 시계 방향 한 바퀴) ·
 *   lit2.g = 벽 높이 부호 ½배, 되비친 쪽이 하늘이면 +0.48.
 * 켜지 않으면 `NEAR_DETAIL` 정의가 없어 이 조각은 컴파일에서 빠지고, 합성 셰이더는 끼우지 않습니다(그림이 화소까지 같음).
 */
import { WINDOW_CELL_M } from '../../utils/buildings/buildingTiles';
import { NEAR_BLD_DIST_M, NEAR_GROUND_CELLS, NEAR_GROUND_HALF_M } from '../../utils/buildings/nearGround';
import { PAVE_SIZE } from '../../utils/buildings/mvtTiles';

/** `NEAR_DETAIL` 정의가 있을 때 near, 없으면 old 를 쓰는 GLSL 조각. */
export const nearSwitch = (near: string, old = ''): string => `#ifdef NEAR_DETAIL\n${near}\n${old ? `#else\n${old}\n` : ''}#endif`;

const f1 = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));
const CELL = f1(WINDOW_CELL_M);

/** 건물 셰이더 공용(BUILDING_FRAG). bf_hash13 · bf_sampleBldHeight 뒤에 둡니다. */
export const NEAR_WINDOW_GLSL = /* glsl */ `
#ifdef NEAR_DETAIL
float nd_box(float x, float lo, float hi, float w) {
  return clamp((min(x + 0.5 * w, hi) - max(x - 0.5 * w, lo)) / max(w, 1e-4), 0.0, 1.0);
}
float nd_bldHash(float salt) {
  vec2 s = fract(vBuildPos * 0.0173) * 97.0;
  return bf_hash13(vec3(s, salt));
}
// 창 자리(칸 안 비율: 왼·오른·아래·위). 건물별 시드로 폭·높이·띠창/펀치창 비율을 랜덤 변주합니다.
vec4 nd_paneRect(float row) {
  float v = nd_bldHash(1.7);
  float jx = (nd_bldHash(2.3) - 0.5) * 0.07;
  float jy = (nd_bldHash(3.1) - 0.5) * 0.06;
  if (vStyle < 0.5) {
    vec4 r = v < 0.25 ? vec4(0.22, 0.78, 0.24, 0.82)
      : (v < 0.55 ? vec4(0.10, 0.90, 0.22, 0.82)
      : (v < 0.80 ? vec4(0.06, 0.94, 0.35, 0.76)
      : vec4(0.15, 0.85, 0.27, 0.80)));
    return vec4(clamp(r.x + jx, 0.04, 0.32), clamp(r.y - jx, 0.68, 0.96), clamp(r.z + jy, 0.16, 0.44), clamp(r.w + jy * 0.6, 0.70, 0.90));
  }
  if (vStyle < 1.5) {
    if (v < 0.45) return vec4(0.02, 0.98, 0.12 + 0.10 * nd_bldHash(5.1), 0.985);
    if (v < 0.78) return vec4(0.03, 0.97, 0.26 + 0.08 * nd_bldHash(5.1), 0.84 + 0.08 * nd_bldHash(6.2));
    return vec4(0.08, 0.92, 0.18 + 0.08 * nd_bldHash(5.1), 0.88);
  }
  if (vStyle < 2.5) {
    if (row < 0.5) return vec4(0.04, 0.96, 0.08 + 0.06 * v, 0.85);
    vec4 r = v < 0.35 ? vec4(0.22, 0.78, 0.26, 0.80)
      : (v < 0.70 ? vec4(0.12, 0.88, 0.28, 0.78) : vec4(0.17, 0.83, 0.22, 0.84));
    return vec4(clamp(r.x + jx, 0.06, 0.30), clamp(r.y - jx, 0.70, 0.94), clamp(r.z + jy, 0.18, 0.38), clamp(r.w + jy * 0.5, 0.72, 0.88));
  }
  return v < 0.5 ? vec4(0.18, 0.82, 0.58 + jy, 0.84) : vec4(0.10, 0.90, 0.64 + jy, 0.86);
}
float nd_seed() {
  vec2 s = fract(vBuildPos * 0.0173) * 97.0;
  return s.x * 1.31 + s.y * 2.17 + floor(vNormalW.x * 5.0 + vNormalW.z * 11.0 + 0.37);
}
// 벽 좌표계의 시선: x = 벽을 따라, y = 위, z = 벽 안쪽.
vec3 nd_wallRay() {
  vec2 nXZ = normalize(vNormalW.xz + vec2(1e-6));
  vec3 r = normalize(vViewDir);
  return vec3(dot(r.xz, vec2(-nXZ.y, nXZ.x)), r.y, max(0.12, -dot(r.xz, nXZ)));
}
// 방 안쪽: 얕은 상자(깊이 1 m)만 보이고 천장에 창과 나란한 형광등 한 줄. x = 낮 반사율, y = 밤 불빛 비율.
vec2 nd_room(vec2 fp, vec3 r, vec4 rect, vec3 id, vec2 fwM) {
  vec2 o = fp * ${CELL};
  vec2 tw = vec2(r.x > 0.0 ? ${CELL} - o.x : -o.x, r.y > 0.0 ? 2.95 - o.y : 0.05 - o.y);
  float tx = abs(r.x) > 1e-4 ? tw.x / r.x : 1e3, ty = abs(r.y) > 1e-4 ? tw.y / r.y : 1e3, tz = 1.0 / r.z;
  tx = max(tx, 0.0); ty = max(ty, 0.0);
  float t = min(min(tx, ty), tz), z = t * r.z;
  vec2 c = tz <= min(tx, ty) ? vec2(0.11, 0.60) : (ty < tx ? (r.y > 0.0 ? vec2(0.17, 0.72) : vec2(0.08, 0.45)) : vec2(0.12, 0.68));
  if (r.y > 0.0 && ty <= tx && ty < tz) {
    float x = o.x + r.x * t;
    float tube = nd_box(z, 0.38, 0.62, max(fwM.y / max(r.y, 0.15), 0.01)) * nd_box(x, 0.55, ${CELL} - 0.55, max(fwM.x, 0.01));
    c = mix(c, vec2(0.60, 2.30), tube);
  }
  float h = bf_hash13(id + vec3(3.0, 11.0, 5.0));
  // 셋 중 한 집은 블라인드 · 커튼을 위에서부터 내림
  float drop = h < 0.36 ? mix(rect.w - 0.06, rect.z, h / 0.36 * 1.25) : 2.0;
  return fp.y > drop ? vec2(0.20, 0.80) : c;
}
struct NdWin { float glass; float frame; float reveal; float sill; float slab; vec2 room; vec2 id; };
NdWin nd_window(vec2 p, vec2 fwM) {
  NdWin w;
  w.glass = 0.0; w.frame = 0.0; w.reveal = 0.0; w.sill = 0.0; w.slab = 0.0; w.room = vec2(0.0, 1.0);
  vec2 cell = p / ${CELL};
  vec2 id = floor(cell), f = cell - id;
  w.id = id;
  vec2 fw = clamp(fwM / ${CELL}, vec2(1e-3), vec2(1.0));
  if (vStyle < 0.5 || (vStyle > 1.5 && vStyle < 2.5)) w.slab = nd_box(f.y, 0.0, 0.025, fw.y);
  if (id.x < 0.0 || id.x >= vWallCoord.z || id.y < 0.0 || id.y >= vWallCoord.w) return w;
  vec4 r = nd_paneRect(id.y);
  bool office = vStyle > 0.5 && vStyle < 1.5;
  vec3 ray = nd_wallRay();
  vec2 fp = f + ray.xy / ray.z * ((office ? 0.05 : 0.16) / ${CELL});
  float mO = nd_box(f.x, r.x, r.y, fw.x) * nd_box(f.y, r.z, r.w, fw.y);
  float mP = nd_box(fp.x, r.x, r.y, fw.x) * nd_box(fp.y, r.z, r.w, fw.y) * step(1e-3, mO);
  mP = min(mP, mO);
  vec2 b = vec2(office ? 0.008 : 0.017);
  float g = nd_box(fp.x, r.x + b.x, r.y - b.x, fw.x) * nd_box(fp.y, r.z + b.y, r.w - b.y, fw.y);
  float mVar = nd_bldHash(4.3);
  float mid = 0.5 * (r.x + r.y);
  if (office) {
    if (mVar < 0.38) g *= 1.0 - nd_box(fp.x, mid - 0.007, mid + 0.007, fw.x);
    else if (mVar < 0.68) {
      float q1 = mix(r.x, r.y, 0.333), q2 = mix(r.x, r.y, 0.667);
      g *= (1.0 - nd_box(fp.x, q1 - 0.006, q1 + 0.006, fw.x)) * (1.0 - nd_box(fp.x, q2 - 0.006, q2 + 0.006, fw.x));
    }
  } else if (vStyle < 2.5 && !(vStyle > 1.5 && id.y < 0.5)) {
    if (mVar < 0.40) {
      g *= 1.0 - nd_box(fp.x, mid - 0.010, mid + 0.010, fw.x);
    } else if (mVar < 0.72) {
      float q1 = mix(r.x, r.y, 0.333), q2 = mix(r.x, r.y, 0.667);
      g *= (1.0 - nd_box(fp.x, q1 - 0.008, q1 + 0.008, fw.x)) * (1.0 - nd_box(fp.x, q2 - 0.008, q2 + 0.008, fw.x));
    } else if (mVar < 0.88) {
      float tY = mix(r.z, r.w, 0.68);
      g *= (1.0 - nd_box(fp.x, mid - 0.009, mid + 0.009, fw.x)) * (1.0 - nd_box(fp.y, tY - 0.009, tY + 0.009, fw.y));
    }
  }
  g = min(g, mP);
  // 칸이 화소보다 작아지면 평균 넓이로
  float far = smoothstep(0.35, 0.80, max(fw.x, fw.y));
  float area = (r.y - r.x) * (r.w - r.z);
  w.glass = mix(g, area * 0.86, far);
  w.frame = mix(mP - g, area * 0.08, far);
  w.reveal = mix(mO - mP, area * 0.06, far);
  w.sill = step(fp.y, r.z);
  w.room = mix(nd_room(fp, ray, r, vec3(id, nd_seed()), fwM), vec2(0.11, 0.72), far);
  return w;
}
// 유리면 법선(창마다 ±1.4° 좌우로 틀어짐)으로 되비친 시선이 하늘에 닿나(1) 건너편 건물에 막히나(0).
float nd_reflSky(float azN, vec2 g0, float h0) {
  vec3 n = vec3(sin(azN), 0.0, -cos(azN));
  vec3 r = reflect(normalize(vViewDir), n);
  float hl = length(r.xz);
  if (hl < 1e-3) return step(0.0, r.y);
  vec2 d = r.xz / hl;
  float tanE = r.y / hl;
  if (uBldHeightValid < 0.5) return step(0.0, tanE);
  float t = 7.0;
  for (int i = 0; i < 8; i++) {
    if (bf_sampleBldHeight(g0 + d * t) > max(h0 + tanE * t, 1.5)) return 0.0;
    t *= 1.62;
  }
  return step(0.0, tanE);
}
#endif
`;

/** TERRAIN_WINDOW_OUT(밤 불빛): 창 자리 · 방 안쪽을 낮 유리와 맞춥니다. `float rTone = …` 바로 앞. */
export const NEAR_WINDOW_LIGHT_GLSL = /* glsl */ `
#ifdef NEAR_DETAIL
  float ndK = 1.0 - smoothstep(500.0, 1100.0, vDistM);
  if (ndK > 0.0) {
    NdWin nw = nd_window(wallXY, vec2(abs(dwx.x) + abs(dwy.x), abs(dwx.y) + abs(dwy.y)));
    // 창이 넓어진 만큼 휘도를 낮춰 방 안쪽(천장 · 벽 · 바닥)과 불빛 색이 읽히게
    paneCore = mix(paneCore, nw.glass * nw.room.y * (vStyle > 0.5 && vStyle < 1.5 ? 0.30 : 0.42), ndK);
    wallBleed *= 1.0 - 0.7 * ndK * nw.glass; sillBounce *= 1.0 - ndK;
  }
#endif
`;

/** TERRAIN_LIT_OUT(건물 빛 판): 마지막 출력 바로 앞. */
export const NEAR_WINDOW_LIT_GLSL = /* glsl */ `
#ifdef NEAR_DETAIL
  if (n.y < -0.5) pc_fragColor1.r *= 0.42;   // 건물 아랫면: 하늘 대신 땅만 봄
  vec2 ndFw = abs(dFdx(litWallXY)) + abs(dFdy(litWallXY));
  float ndFade = 1.0 - smoothstep(1500.0, 3000.0, vDistM);
  if (abs(n.y) <= 0.5 && ndFade > 0.001) {
    NdWin nw = nd_window(litWallXY, ndFw);
    float azN = atan(n.x, -n.z);
    float tilt = (bf_hash13(vec3(nw.id + vec2(41.0, 23.0), nd_seed())) - 0.5) * 0.05;
    float azP = azN + tilt * (1.0 - smoothstep(300.0, 700.0, vDistM));
    float gl = nw.glass * ndFade;
    float frTone = nd_bldHash(7.9);
    vec3 frameCol = vStyle > 0.5 && vStyle < 1.5
      ? mix(vec3(0.045, 0.052, 0.062), vec3(0.14, 0.15, 0.16), frTone)
      : mix(vec3(0.09, 0.09, 0.095), vec3(0.24, 0.23, 0.21), frTone);
    vec3 a = litAlb * (1.0 - 0.20 * nw.slab * ndFade);
    a = mix(a, litAlb * mix(0.52, 1.10, nw.sill), nw.reveal * ndFade);
    a = mix(a, frameCol, nw.frame * ndFade);
    a = mix(a, vec3(0.94, 1.0, 1.02) * nw.room.x, gl);
    gl_FragColor = vec4(sqrt(clamp(a, 0.0, 1.0)), litDirect * (1.0 - 0.65 * nw.reveal * ndFade * (1.0 - nw.sill)));
    if (gl > 0.03) {
      float sky = vDistM < 900.0 ? nd_reflSky(azP, vGroundRel, vLocalH) : step(0.0, vViewDir.y);
      pc_fragColor1.g = 0.5 * bldHeightCode + 0.48 * sky;
      pc_fragColor1.a = fract(azP / 6.2831853 + 1.0);
      bldDist.b = (102.0 + floor(gl * 25.0 + 0.5)) / 255.0;
    }
  }
#endif
`;

/** 땅 셰이더: 차선 · 건물 거리 읽기(uPaveTex 아래쪽). vGround 미분은 부르는 쪽이 넘깁니다. */
export const NEAR_GROUND_READ_GLSL = /* glsl */ `
#ifdef NEAR_DETAIL
#define ND_PAVE_V(uv) vec2((uv).x, min((uv).y, ${f1(1 - 0.5 / PAVE_SIZE)}) * ${f1(PAVE_SIZE / (PAVE_SIZE + 2 * NEAR_GROUND_CELLS))})
float nd_line(float x, float c, float w, float fw) {
  return clamp((min(x + 0.5 * fw, c + 0.5 * w) - max(x - 0.5 * fw, c - 0.5 * w)) / max(fw, 1e-3), 0.0, 1.0);
}
float nd_span(float x, float lo, float hi, float fw) { return nd_line(x, 0.5 * (lo + hi), hi - lo, fw); }
// 점선: 주기 per 안에서 앞 on 만큼. 화소가 주기보다 크면 평균.
float nd_dash(float x, float on, float per, float fw) {
  float k = nd_line(mod(x, per), 0.5 * on, on, fw);
  return mix(k, on / per, smoothstep(0.5 * per, per, fw));
}
/** x = 흰 칠, y = 노란 칠, z = 길 가장자리까지 거리(m, 길 밖이면 -100). */
vec3 nd_roadMarks(vec2 g, vec2 dgx, vec2 dgy) {
  vec2 c = (g + uUrbanEyeOffset + ${f1(NEAR_GROUND_HALF_M)}) * ${f1(NEAR_GROUND_CELLS / (2 * NEAR_GROUND_HALF_M))};
  if (c.x < 0.0 || c.y < 0.0 || c.x >= ${f1(NEAR_GROUND_CELLS)} || c.y >= ${f1(NEAR_GROUND_CELLS)}) return vec3(0.0, 0.0, -100.0);
  ivec2 ci = ivec2(floor(c));
  vec4 b = texelFetch(uPaveTex, ivec2(ci.x * 2 + 1, ${PAVE_SIZE} + ci.y), 0) * 255.0;
  if (b.a < 127.5) return vec3(0.0, 0.0, -100.0);
  vec4 a = texelFetch(uPaveTex, ivec2(ci.x * 2, ${PAVE_SIZE} + ci.y), 0) * 255.0;
  int fl = int(b.a + 0.5);
  float ang = (a.b * 256.0 + a.a) / 65535.0 * 6.28318531;
  vec2 dir = vec2(cos(ang), sin(ang)), perp = vec2(-dir.y, dir.x);
  vec2 dc = (c - vec2(ci) - 0.5) * ${f1((2 * NEAR_GROUND_HALF_M) / NEAR_GROUND_CELLS)};
  float off = (a.r * 256.0 + a.g) / 65535.0 * 32.0 - 16.0 + dot(dc, perp);
  float d = (b.r * 256.0 + b.g) / 65535.0 * 512.0 - 32.0 - dot(dc, dir);
  float halfW = b.b * 0.1;
  float fo = abs(dot(dgx, perp)) + abs(dot(dgy, perp)), fa = abs(dot(dgx, dir)) + abs(dot(dgy, dir));
  bool oneway = (fl & 1) != 0, cross = (fl & 2) != 0;
  float lanes = float((fl >> 2) & 7);
  if ((fl & 32) != 0) off = -off;                       // 좌측통행: 교차로로 다가가는 쪽이 왼쪽
  float white = 0.0, yellow = 0.0;
  float ao = abs(off);
  float cw = cross ? (halfW > 7.0 ? 5.0 : 3.6) : 0.0;   // 횡단보도 길이(진행 방향)
  float stopAt = cw + (cross ? 2.0 : 0.6);
  if (d > 0.0) {
    if (cross) {
      // 가로 줄무늬: 폭 50 cm, 간격 50 cm (길 폭 안)
      float z = nd_dash(off + 0.25, 0.5, 1.0, fo) * nd_span(ao, -1.0, halfW - 0.35, fo);
      white = max(white, z * nd_span(d, 0.3, cw, fa));
    }
    float approach = oneway ? 1.0 : step(0.0, off);
    if (cross || lanes > 1.5) white = max(white, approach * nd_span(ao, oneway ? -1.0 : 0.15, halfW - 0.35, fo) * nd_line(d, stopAt + 0.22, 0.45, fa));
    float body = nd_span(d, stopAt + 0.45, 1e4, fa);
    if (lanes > 1.5) {
      float laneW = (2.0 * halfW - 1.0) / lanes;
      // 가장자리선(흰 실선 15 cm)
      white = max(white, body * nd_line(ao, halfW - 0.45, 0.15, fo));
      // 중앙선: 4차로 이상 두 줄, 2차로 한 줄
      if (!oneway) {
        float ctr = lanes > 3.5 ? nd_line(ao, 0.17, 0.14, fo) : nd_line(off, 0.0, 0.15, fo);
        if ((fl & 64) != 0) yellow = body * ctr; else white = max(white, body * ctr);
      }
      // 차로 경계: 3 m 칠 · 5 m 빈 점선, 정지선 앞 25 m 는 실선
      float k = oneway ? abs(fract(off / laneW + 0.5 * lanes + 0.5) - 0.5) * laneW : abs(fract(ao / laneW + 0.5) - 0.5) * laneW;
      float inner = step(0.5 * laneW, halfW - 0.5 - ao) * (oneway ? 1.0 : step(0.5 * laneW, ao));
      white = max(white, body * inner * nd_line(k, 0.0, 0.15, fo) * max(nd_dash(d, 3.0, 8.0, fa), 1.0 - smoothstep(25.0, 25.5, d - stopAt)));
    }
  }
  float edge = max(abs(c.x / ${f1(NEAR_GROUND_CELLS / 2)} - 1.0), abs(c.y / ${f1(NEAR_GROUND_CELLS / 2)} - 1.0));
  float fade = 1.0 - smoothstep(0.75, 0.98, edge);
  return vec3(white * fade, yellow * fade, halfW - ao);
}
/** 가장 가까운 건물 벽까지 거리(m). 근경 범위 밖이거나 자료 로드 전에는 NEAR_BLD_DIST_M. */
float nd_bldDistM(vec2 g) {
  vec2 c = (g + uUrbanEyeOffset + ${f1(NEAR_GROUND_HALF_M)}) * ${f1(NEAR_GROUND_CELLS / (2 * NEAR_GROUND_HALF_M))};
  if (c.x < 1.0 || c.y < 1.0 || c.x >= ${f1(NEAR_GROUND_CELLS - 1)} || c.y >= ${f1(NEAR_GROUND_CELLS - 1)}) return ${f1(NEAR_BLD_DIST_M)};
  vec2 uv = (c + vec2(0.0, ${f1(PAVE_SIZE + NEAR_GROUND_CELLS)})) / vec2(${f1(PAVE_SIZE)}, ${f1(PAVE_SIZE + 2 * NEAR_GROUND_CELLS)});
  vec4 s = texture2D(uPaveTex, uv);
  if (s.a < 0.5) return ${f1(NEAR_BLD_DIST_M)};
  float edge = max(abs(c.x / ${f1(NEAR_GROUND_CELLS / 2)} - 1.0), abs(c.y / ${f1(NEAR_GROUND_CELLS / 2)} - 1.0));
  return mix(s.r * ${f1(NEAR_BLD_DIST_M)}, ${f1(NEAR_BLD_DIST_M)}, smoothstep(0.75, 0.98, edge));
}
/** 벽이 하늘을 가리는 몫을 뺀 하늘빛(0.5 = 벽에 닿음, 1 = 트임). 벽 높이 8 m 로 봅니다. */
float nd_wallAo(float d) {
  float occ = 0.5 * (1.0 - d / sqrt(d * d + 64.0));
  occ *= 1.0 - smoothstep(${f1(NEAR_BLD_DIST_M * 0.55)}, ${f1(NEAR_BLD_DIST_M * 0.98)}, d);
  return (1.0 - occ) * (1.0 - 0.30 * exp(-d / 0.45) * step(0.01, occ));
}
#endif
`;

/** 땅 빛 판: 포장 색을 섞은 뒤(눈 · 비 앞). */
export const NEAR_GROUND_LIT_GLSL = /* glsl */ `
#ifdef NEAR_DETAIL
  float ndBldD = nd_bldDistM(vGround);
  float ndWallAo = nd_wallAo(ndBldD);
  amb *= ndWallAo;
  fill *= mix(1.0, ndWallAo, 1.0 - nightW);
  vec3 ndM = nd_roadMarks(vGround, ndGx, ndGy);
  {
    // 건물 벽 안쪽·바로 앞(0.95 m 이내)은 아스팔트·차선이 건물 밑으로 파고들지 않게 시멘트 대지로 밀어냅니다.
    float ndBldClear = smoothstep(0.45, 1.15, ndBldD);
    float ndBldNear = 1.0 - smoothstep(1.5, 4.5, ndBldD);
    float ndRoadTrim = mix(1.0, ndM.z > -90.0 ? smoothstep(-0.25, 0.25, ndM.z) : 1.0, ndBldNear);
    float ndKeep = ndBldClear * ndRoadTrim;
    float w = paveA * ndKeep;
    outLitAlb = mix(outLitAlb, concreteLit, max(paveA * (1.0 - ndKeep), roadEdgeLine * (1.0 - ndBldClear)));
    outLitAlb = mix(outLitAlb, vec3(0.046, 0.047, 0.050) * paveGrain, w);
    outLitAlb = mix(outLitAlb, vec3(0.40, 0.40, 0.39), ndM.x * w);
    outLitAlb = mix(outLitAlb, vec3(0.40, 0.25, 0.045), ndM.y * w);
  }
#endif
`;

/** 땅 빛 판: 비 젖음 뒤 — 물 고이는 길가일수록 거울에 가깝게, 칠한 선은 덜. */
export const NEAR_GROUND_WET_GLSL = /* glsl */ `
#ifdef NEAR_DETAIL
  if (rainWet > 0.001) {
    float ndGutter = ndM.z > -0.5 ? 1.0 - smoothstep(0.2, 2.6, ndM.z) : 0.35;
    float ndFilm = mix(0.62, 1.0, ndGutter) * (1.0 - 0.45 * max(ndM.x, ndM.y));
    sheen = max(sheen, rainWet * paveA * ndFilm * slopeFlat);
  }
#endif
`;

/** 마지막 확대 셰이더: 아주 가까운 것만 살짝 흐리고 어둡게(하늘에 초점을 맞춘 사진). `if (uEncodeSrgb > 0.5) c = …` 앞. */
export const NEAR_PHOTO_GLSL = /* glsl */ `
  if (uDistOn > 0.5) {
    float ndKm = terrainDistDecodeKm(texture2D(uDist, suv));
    float ndNear = 1.0 - smoothstep(0.003, 0.028, ndKm);
    if (ndNear > 0.0) {
      vec2 r = 1.5 * ndNear * max(1.0, uTexSize.y / 900.0) / uTexSize;
      vec3 s = c; float ws = 1.0;
      for (int i = 0; i < 4; i++) {
        vec2 o = i == 0 ? vec2(1.0, 0.4) : (i == 1 ? vec2(-0.4, 1.0) : (i == 2 ? vec2(-1.0, -0.4) : vec2(0.4, -1.0)));
        vec2 q = clamp(suv + o * r, vec2(0.0), vec2(1.0));
        float k = terrainDistDecodeKm(texture2D(uDist, q)) < ndKm * 1.6 + 0.002 ? 1.0 : 0.0;
        s += texture2D(uTex, q).rgb * k; ws += k;
      }
      c = s / ws * (1.0 - 0.16 * ndNear);
    }
  }
`;

const must = (src: string, re: RegExp, to: string | ((...m: string[]) => string)): string => {
  if (!re.test(src)) throw new Error('nearDetail: GLSL marker missing — ' + re.source.slice(0, 60));
  return src.replace(re, to as string);
};

/** 볼륨 표면 셰이딩(웹 volSurfacePass · Android 합성 공용): 유리창 되비침과 젖은 길의 건물 비침. 문자열 표식에 끼웁니다. */
export function applyNearDetailSurface(src0: string): string {
  let src = src0;
  src = must(src, /(float vtAmb = vtL2\.r \* [0-9.]+), vtWet = vtL2\.g, vtFill = vtL2\.b;/, (_m, a) => `${a}, vtWet = vtL2.g, vtFill = vtL2.b;
  float ndGlass = vtDistRaw.b > 0.402 && vtDistRaw.b <= 0.5 ? clamp((vtDistRaw.b * 255.0 - 102.0) / 25.0, 0.0, 1.0) : 0.0, ndSky = 1.0, ndAz = 0.0;
  if (ndGlass > 0.0) { ndSky = step(0.47, vtWet); vtWet = clamp((vtWet - 0.48 * ndSky) * 2.0, 0.0, 0.93); ndAz = vtL2.a * 6.28318531; vtL2.a = 0.0; }`);
  src = must(src, /if \(isBld < 0\.5 && vtWet > 0\.004\) \{/, 'if (ndGlass > 0.0 || (isBld < 0.5 && vtWet > 0.004)) {');
  // 유리면에서는 물결 대신 창마다 다른 수직 거울
  src = must(src, /vec3 wT;/, `float ndUp = 0.0, ndF = 0.0; vec3 ndN = vtUp;
      if (ndGlass > 0.0) {
        ndN = normalize(cityEast * sin(ndAz) + cityNorth * cos(ndAz));
        float ndC = clamp(-dot(rayDirection, ndN), 0.0, 1.0);
        ndF = 0.11 + 0.89 * pow(1.0 - ndC, 5.0);
        wReflDir = reflect(rayDirection, ndN);
        ndUp = dot(wReflDir, vtUp);
        if (ndUp < 0.015) wReflDir = normalize(wReflDir + vtUp * (0.015 - ndUp));
        wCosV = max(0.02, ndUp);
      }
      vec3 wT;`);
  src = must(src, /vtRad = mix\(vtRad, wRefl, clamp\(wF \* vtWet, 0\.0, 1\.0\)\);/, `float ndWet = ndGlass > 0.0 ? 0.0 : vtWet;
      vec3 ndIrr = vtSky * vtSkyCloudMod, ndWallRad = vec3(0.0); float ndHit = 0.0;
      if (ndGlass > 0.0) {
        // 하늘이 아닌 곳을 비추면: 위로 보면 건너편 벽, 아래로 보면 땅
        vec3 ndBack = -normalize(wReflDir - vtUp * dot(wReflDir, vtUp));
        float ndOpp = ndUp > 0.0 ? 0.55 * max(0.0, dot(ndBack, sunDirection)) : 0.45 * vtSunH;
        ndWallRad = (ndUp > 0.0 ? 0.20 : 0.10) * albedoScale / 3.14159265 * (ndIrr * (ndUp > 0.0 ? 0.55 : 0.80) + vtSun * ndOpp * vtCloudEffT);
        ndWallRad += (ndUp > 0.0 ? 0.20 : 0.10) * albedoScale * (cityTerrainIrr * 0.8 + nightAmbientIrr);
        wRefl = mix(ndWallRad, wRefl, ndSky);
      }
      else if (vtKm < 0.6) {
        // 젖은 길: 화면에 보이는 건물이 비침. 벽을 지난 구간을 반씩 좁혀 닿은 자리를 찾고, 거친 노면이라 세로로 번지게 평균합니다.
        float ndT0 = 0.0, ndT = 0.0012; bool ndGo = false;
        for (int i = 0; i < 14; i++) {
          vec3 ndP = rayDirection * vtKm + wReflDir * ndT;
          vec4 ndCl = ssrViewProjKm * vec4(ndP, 1.0);
          vec2 ndUv = ndCl.xy / max(ndCl.w, 1e-6) * 0.5 + 0.5;
          if (ndCl.w <= 0.0 || ndUv.x < 0.0 || ndUv.x > 1.0 || ndUv.y > 1.0) break;
          vec4 ndD = textureLod(terrainDist, ndUv, 0.0);
          if (ndD.b > 0.25 && ndD.b <= 0.5 && length(ndP) > terrainDistDecodeKm(ndD)) { ndGo = true; break; }
          ndT0 = ndT; ndT *= 1.45;
        }
        if (ndGo) {
          vec2 ndUv = vec2(0.5); float ndGap = 1.0;
          for (int i = 0; i < 6; i++) {
            float ndTm = 0.5 * (ndT0 + ndT);
            vec3 ndP = rayDirection * vtKm + wReflDir * ndTm;
            vec4 ndCl = ssrViewProjKm * vec4(ndP, 1.0);
            vec2 ndU = ndCl.xy / max(ndCl.w, 1e-6) * 0.5 + 0.5;
            vec4 ndD = textureLod(terrainDist, ndU, 0.0);
            float ndK = terrainDistDecodeKm(ndD);
            if (ndD.b > 0.25 && ndD.b <= 0.5 && length(ndP) > ndK) { ndT = ndTm; ndUv = ndU; ndGap = (length(ndP) - ndK) / max(ndK, 0.004); }
            else { ndT0 = ndTm; if (i == 0) ndUv = ndU; }
          }
          if (ndGap < 0.35 || ndGap == 1.0) {
            float ndSpread = 0.010 + 0.035 * clamp(ndT / (ndT + vtKm), 0.0, 1.0);
            for (int i = 0; i < 7; i++) {
              float o = float(i) - 3.0, w = exp(-o * o * 0.16);
              vec2 ndU = clamp(ndUv + vec2(0.0012 * (mod(float(i), 2.0) * 2.0 - 1.0), o * ndSpread), 0.0, 1.0);
              vec4 ndD = textureLod(terrainDist, ndU, 0.0);
              if (ndD.b > 0.25 && ndD.b <= 0.5) {
                vec4 ndL = textureLod(terrainLit, ndU, 0.0);
                ndWallRad += w * (ndL.rgb * ndL.rgb * albedoScale / 3.14159265 * (vtSun * ndL.a * vtCloudEffT + ndIrr * 0.6)
                  + ndL.rgb * ndL.rgb * albedoScale * (cityTerrainIrr + nightAmbientIrr) + vec3(1.0, 0.80, 0.52) * (ndD.a * 3.2e-6 * hdrBufGain));
                ndHit += w;
              }
            }
            ndWallRad /= max(ndHit, 1e-3);
            ndHit = clamp(ndHit / 4.36, 0.0, 1.0);
          }
        }
        wRefl = mix(wRefl, ndWallRad, ndHit);
      }
      vtRad = mix(vtRad, wRefl, ndGlass > 0.0 ? ndF * ndGlass : clamp(wF * vtWet, 0.0, 1.0));
      if (ndGlass > 0.0) {
        // 해 되비침: 번진 원반(반각 약 2.4°). 창마다 다른 각도라 맞는 몇 장만 번쩍입니다.
        float ndCos = dot(wReflDir, sunDirection), ndLit = max(dot(ndN, sunDirection), 0.02);
        float ndA2 = 2.0 * max(0.0, 1.0 - ndCos);
        float ndVis = clamp(vtLit.a / ndLit, 0.0, 1.0) * vtCloudEffT;
        vtRad += vtSun * (ndVis * ndF * ndGlass * exp(-ndA2 / 0.0018) / (3.14159265 * 0.0018));
      }`);
  // 물기 되비침(해 · 달 윤슬)은 땅에만
  const g = src.indexOf('float wetSunT = vtDirectLit;');
  if (g < 0) throw new Error('nearDetail: GLSL marker missing — wetSunT');
  const tail = src.slice(g).replace(/\* vtWet \* 0\.5/g, () => '* ndWet * 0.5');
  return src.slice(0, g) + tail;
}
