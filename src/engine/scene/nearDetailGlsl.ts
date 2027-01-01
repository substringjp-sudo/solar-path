/**
 * nearDetailGlsl.ts — 근경 정밀(실험, 기본 끔 · `terrainLook.nearDetailOn`)의 셰이더 조각.
 *
 *   ① 유리창: 벽 화소마다 창 · 창틀 · 움푹 들어간 깊이 · 방 안쪽을 시선으로 계산하고, 유리는 **실제 하늘 · 구름**을 비춥니다.
 *      창마다 유리 각도가 조금 달라(±1.4°) 해질녘에 몇 장만 번쩍입니다. 되비친 시선이 건너편 건물에 막히면 하늘 대신 그 벽을 봅니다.
 *   ② 보도 · 광장 바닥의 줄눈(차선은 도로 메시가 직접 그립니다 — `roadSurfaceGlsl.ts`).
 *   ④ 접촉 그늘: 벽이 하늘을 가리는 몫 ½(1 − d/√(d²+h²)).
 *   ⑤ 사진 마무리: 아주 가까운 것만 약하게 흐리고 어둡게.
 *
 * 텍스처 단위를 늘리지 않습니다. 유리는 빛 판의 남는 값에 싣습니다(건물 화소만):
 *   거리 판 b = 102/255(벽) … 127/255(전부 유리) · lit2.a = 유리면 방위(0..1 = 북에서 시계 방향 한 바퀴) ·
 *   lit2.g = 벽 높이 부호 ½배, 되비친 쪽이 하늘이면 +0.48.
 * 켜지 않으면 `NEAR_DETAIL` 정의가 없어 이 조각은 컴파일에서 빠지고, 합성 셰이더는 끼우지 않습니다(그림이 화소까지 같음).
 */
import { BUILDING_SEED_GLSL } from './BuildingFieldShaders';
import { WINDOW_CELL_M } from '../../utils/buildings/buildingTiles';
import {
  NEAR_BLD_DIST_M,
  NEAR_FOOTWAY_SDF_HALF_M,
  NEAR_GROUND_CELLS,
  NEAR_GROUND_HALF_M,
  NEAR_GROUND_ROWS,
  NEAR_PLAZA_SDF_HALF_M,
} from '../../utils/buildings/nearGround';
import { ROAD_GLSL_COLOR } from './roadPalette';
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
  vec2 s = ${BUILDING_SEED_GLSL('vBuildPos')};
  return bf_hash13(vec3(s, salt));
}
// 창 자리(칸 안 비율: 왼·오른·아래·위). 건축 아키타입(0~7)에 맞춰 커튼월·띠창·펀치창·1층 상가 쇼윈도를 구분합니다.
vec4 nd_paneRect(float row, float arch) {
  float v = nd_bldHash(1.7);
  float jx = (nd_bldHash(2.3) - 0.5) * 0.06;
  float jy = (nd_bldHash(3.1) - 0.5) * 0.05;
  // 1층 상가·오피스 도로면 쇼윈도(포디움)
  if (row < 0.5 && vWallMode < 0.30 && (vStyle > 0.5 && vStyle < 2.5 || vWallMode > 0.12)) {
    return vec4(0.05, 0.95, 0.06, 0.84);
  }
  if (abs(arch - 1.0) < 0.5) {
    // 다크 네이비 풀 커튼월
    return vec4(0.025, 0.975, 0.09 + 0.06 * nd_bldHash(5.1), 0.985);
  }
  if (abs(arch - 2.0) < 0.5) {
    // 에메랄드/청록 유리 + 뚜렷한 밝은 알루미늄 스팬드럴 띠
    return vec4(0.02, 0.98, 0.25 + 0.05 * nd_bldHash(5.1), 0.92);
  }
  if (abs(arch - 3.0) < 0.5) {
    // 밝은 화강석 석재 + 깊은 정방/종장 펀치창
    vec4 r = v < 0.5 ? vec4(0.19, 0.81, 0.24, 0.80) : vec4(0.22, 0.78, 0.22, 0.82);
    return vec4(clamp(r.x + jx, 0.14, 0.28), clamp(r.y - jx, 0.72, 0.86), clamp(r.z + jy, 0.18, 0.32), clamp(r.w + jy * 0.5, 0.74, 0.86));
  }
  if (abs(arch - 4.0) < 0.5) {
    // 수평 띠창(Ribbon) 오피스/상가
    return vec4(0.0, 1.0, 0.28 + 0.06 * nd_bldHash(5.1), 0.82 + 0.04 * nd_bldHash(6.2));
  }
  if (abs(arch - 5.0) < 0.5) {
    // 석재 코너 피어 + 중앙 풀 유리 코어 하이브리드
    return vec4(0.02, 0.98, 0.14 + 0.06 * nd_bldHash(5.1), 0.96);
  }
  if (abs(arch - 6.0) < 0.5) {
    // 테라코타/벽돌 펀치창
    vec4 r = v < 0.5 ? vec4(0.20, 0.80, 0.25, 0.79) : vec4(0.15, 0.85, 0.27, 0.78);
    return vec4(clamp(r.x + jx, 0.12, 0.28), clamp(r.y - jx, 0.72, 0.88), clamp(r.z + jy, 0.20, 0.34), clamp(r.w + jy * 0.5, 0.72, 0.85));
  }
  if (abs(arch - 0.0) < 0.5) {
    vec4 r = v < 0.28 ? vec4(0.20, 0.80, 0.24, 0.82)
      : (v < 0.62 ? vec4(0.10, 0.90, 0.23, 0.82)
      : vec4(0.08, 0.92, 0.32, 0.78));
    return vec4(clamp(r.x + jx, 0.05, 0.30), clamp(r.y - jx, 0.70, 0.95), clamp(r.z + jy, 0.18, 0.40), clamp(r.w + jy * 0.6, 0.72, 0.88));
  }
  return v < 0.5 ? vec4(0.18, 0.82, 0.58 + jy, 0.84) : vec4(0.10, 0.90, 0.64 + jy, 0.86);
}
float nd_seed() {
  vec2 s = ${BUILDING_SEED_GLSL('vBuildPos')};
  return s.x * 1.31 + s.y * 2.17 + floor(vNormalW.x * 5.0 + vNormalW.z * 11.0 + 0.37);
}
// 벽 좌표계의 시선: x = 벽을 따라, y = 위, z = 벽 안쪽.
vec3 nd_wallRay() {
  vec2 nXZ = normalize(vNormalW.xz + vec2(1e-6));
  vec3 r = normalize(vViewDir);
  return vec3(dot(r.xz, vec2(-nXZ.y, nXZ.x)), r.y, max(0.12, -dot(r.xz, nXZ)));
}
// 방 안쪽: 창문마다 고유한 깊이(0.85~3.3 m)·벽 위치·중간 칸막이/가구·실내 색감·블라인드/커튼을 배치해 반사가 약할 때 은은한 내부 공간감을 만듭니다.
// 반환: rgb = 낮 유리 너머 내부 반사율(선형), a = 밤 불빛 비율.
vec4 nd_room(vec2 fp, vec3 r, vec4 rect, vec3 id, vec2 fwM, bool office) {
  float hDepth = bf_hash13(id + vec3(7.1, 19.3, 3.7));
  float hGeom  = bf_hash13(id + vec3(13.7, 5.3, 29.1));
  float hTone  = bf_hash13(id + vec3(23.3, 41.7, 11.9));
  float hLit   = bf_hash13(id + vec3(37.1, 17.9, 53.3));
  float hFurn  = bf_hash13(id + vec3(61.3, 29.7, 13.1));
  float hTreat = bf_hash13(id + vec3(3.0, 11.0, 5.0));

  // 창문 개구부(rect) 기준으로 방 좌우·상하 벽 위치를 개체마다 다르게 잡아 작은 창문에서도 옆벽·천장·바닥 입체감이 드러납니다.
  float wSpan = max((rect.y - rect.x) * ${CELL}, 0.45);
  float hSpan = max((rect.w - rect.z) * ${CELL}, 0.45);
  float xMin = rect.x * ${CELL} - mix(0.06, 0.92, fract(hGeom * 3.17)) * wSpan;
  float xMax = rect.y * ${CELL} + mix(0.06, 0.92, fract(hGeom * 7.43 + 0.31)) * wSpan;
  float yMin = max(0.04, rect.z * ${CELL} - mix(0.05, 0.42, fract(hGeom * 5.21)) * hSpan);
  float yMax = min(${CELL} - 0.04, rect.w * ${CELL} + mix(0.04, 0.34, fract(hGeom * 2.89 + 0.19)) * hSpan);
  float roomD = mix(0.85, 3.30, hDepth * hDepth);

  vec2 o = fp * ${CELL};
  vec2 tw = vec2(r.x > 0.0 ? xMax - o.x : xMin - o.x, r.y > 0.0 ? yMax - o.y : yMin - o.y);
  float tx = abs(r.x) > 1e-4 ? tw.x / r.x : 1e3;
  float ty = abs(r.y) > 1e-4 ? tw.y / r.y : 1e3;
  float tz = roomD / r.z;
  tx = max(tx, 0.0); ty = max(ty, 0.0);
  float t = min(min(tx, ty), tz);
  float z = t * r.z;
  float zFrac = clamp(z / roomD, 0.0, 1.0);
  float depthFade = mix(1.0, 0.44, zFrac);

  float uRoom = clamp((o.x + r.x * t - xMin) / max(xMax - xMin, 0.2), 0.0, 1.0);
  float vRoom = clamp((o.y + r.y * t - yMin) / max(yMax - yMin, 0.2), 0.0, 1.0);

  // 방마다 미세하게 다른 실내 마감 색감(따뜻한 회벽 / 중성 백색 / 차가운 그늘 / 우드 톤)
  vec3 roomTint = hTone < 0.28 ? vec3(1.08, 0.99, 0.88)
    : (hTone < 0.58 ? vec3(0.95, 1.00, 1.04)
    : (hTone < 0.82 ? vec3(0.85, 0.92, 1.01) : vec3(1.10, 0.93, 0.78)));
  float roomBright = mix(0.72, 1.36, hLit);
  float dayLamp = smoothstep(office ? 0.42 : 0.62, 0.92, hLit);

  float dayL = 0.10;
  float nightL = 0.60;
  vec3 surfTint = vec3(1.0);
  if (tz <= min(tx, ty)) {
    // 뒷벽: 위쪽이 약간 밝고 구석 AO가 잡히며 일부 방은 벽면 선반·액자 띠를 배치
    float cornerAo = 0.80 + 0.20 * (1.0 - abs(uRoom * 2.0 - 1.0));
    float backBand = (hFurn > 0.74 && vRoom > 0.42 && vRoom < 0.72 && uRoom > 0.22 && uRoom < 0.78) ? 0.76 : 1.0;
    dayL = mix(0.068, 0.132, vRoom) * cornerAo * depthFade * backBand;
    nightL = mix(0.42, 0.72, vRoom) * cornerAo;
  } else if (ty < tx) {
    if (r.y > 0.0) {
      // 천장 + 개체별 형광등/다운라이트
      dayL = 0.175 * mix(1.0, 0.60, zFrac);
      nightL = 0.74;
      float xHit = o.x + r.x * t;
      float zLamp0 = roomD * mix(0.22, 0.42, fract(hLit * 3.7));
      float zLamp1 = min(roomD * 0.85, zLamp0 + mix(0.22, 0.44, fract(hDepth * 5.1)));
      float marginX = (xMax - xMin) * 0.20;
      float tube = nd_box(z, zLamp0, zLamp1, max(fwM.y / max(r.y, 0.15), 0.015))
                 * nd_box(xHit, xMin + marginX, xMax - marginX, max(fwM.x, 0.015));
      dayL = mix(dayL, mix(0.28, 0.56, dayLamp), tube);
      nightL = mix(nightL, 2.30, tube);
      surfTint = mix(vec3(1.0), office ? vec3(0.95, 0.99, 1.05) : vec3(1.08, 0.96, 0.82), tube * 0.7);
    } else {
      // 바닥
      dayL = 0.062 * mix(1.0, 0.50, zFrac);
      nightL = 0.40;
      surfTint = vec3(0.96, 0.90, 0.84);
    }
  } else {
    // 옆벽: 좌우 비대칭 명암으로 창 너머 공간의 방향성 부여
    float sideBias = r.x > 0.0 ? 1.12 : 0.84;
    dayL = 0.125 * sideBias * depthFade;
    nightL = 0.64 * sideBias;
  }

  // 중간 깊이(zMid) 칸막이·기둥 또는 하단 책상/가구 실루엣으로 창문마다 다른 2단 시차 깊이감 생성
  if (hFurn < 0.68) {
    float zMid = roomD * mix(0.36, 0.66, fract(hFurn * 4.13));
    float tMid = zMid / r.z;
    if (tMid < t) {
      float mx = (o.x + r.x * tMid - xMin) / max(xMax - xMin, 0.2);
      float my = (o.y + r.y * tMid - yMin) / max(yMax - yMin, 0.2);
      float midFade = mix(1.0, 0.54, zMid / roomD);
      if (hFurn < 0.34) {
        // 좌/우 한쪽 내부 칸막이·기둥
        bool leftPart = fract(hFurn * 11.7) < 0.5;
        float pEdge = mix(0.26, 0.44, fract(hFurn * 5.9));
        bool hitPart = leftPart ? (mx < pEdge) : (mx > 1.0 - pEdge);
        if (hitPart) {
          float edgeRim = 1.0 - smoothstep(0.0, 0.06, abs(mx - (leftPart ? pEdge : 1.0 - pEdge)));
          dayL = (0.092 + 0.028 * edgeRim) * midFade;
          nightL = 0.56;
          surfTint = vec3(0.96, 0.98, 1.00);
        }
      } else {
        // 방 하단 책상·선반·가구 실루엣
        float furnH = mix(0.28, 0.46, fract(hFurn * 6.7));
        if (my < furnH && mx > 0.08 && mx < 0.92) {
          float topEdge = smoothstep(furnH - 0.055, furnH, my);
          dayL = mix(0.050, 0.112, topEdge) * midFade;
          nightL = mix(0.34, 0.58, topEdge);
          surfTint = vec3(0.94, 0.88, 0.82);
        }
      }
    }
  }

  vec3 roomRgb = roomTint * surfTint * (dayL * roomBright);
  // 낮에도 은은히 실내등이 켜진 방(오피스·저층 상가 등)은 얇은 내부 조명 기운을 보탬
  if (dayLamp > 0.05) {
    vec3 lampCol = office ? vec3(0.90, 0.96, 1.04) : vec3(1.06, 0.92, 0.72);
    roomRgb += lampCol * (0.028 * dayLamp * mix(0.55, 1.0, vRoom));
  }

  // 창가 블라인드(상단 하강) · 좌우 커튼(비오피스 위주)으로 창문마다 표정 차별화
  float gx = (fp.x - rect.x) / max(rect.y - rect.x, 0.05);
  float gy = (fp.y - rect.z) / max(rect.w - rect.z, 0.05);
  if (hTreat < 0.34) {
    float drop = mix(0.88, 0.18, hTreat / 0.34);
    if (gy > drop) {
      float slat = 0.90 + 0.10 * sin(fp.y * 92.0);
      vec3 blindCol = mix(vec3(0.165, 0.168, 0.172), vec3(0.195, 0.185, 0.168), hTone) * slat;
      return vec4(blindCol, 0.78 * slat);
    }
  } else if (hTreat < 0.58 && (!office || hTreat < 0.42)) {
    float cw = mix(0.15, 0.30, fract(hTreat * 9.3));
    float cMode = fract(hTreat * 17.1);
    bool inCurt = (cMode < 0.35 && gx < cw) || (cMode >= 0.35 && cMode < 0.70 && gx > 1.0 - cw) || (cMode >= 0.70 && (gx < cw * 0.78 || gx > 1.0 - cw * 0.78));
    if (inCurt) {
      float fold = 0.86 + 0.14 * sin(gx * 44.0 + hTone * 6.28);
      vec3 curtCol = mix(vec3(0.135, 0.125, 0.115), vec3(0.185, 0.178, 0.168), hTone) * fold;
      return vec4(curtCol, 0.70 * fold);
    }
  }
  return vec4(roomRgb, nightL);
}
struct NdWin { float glass; float frame; float reveal; float sill; float revealShade; float headShadow; float ledge; float ledgeShade; float slab; vec4 room; vec2 id; };
NdWin nd_window(vec2 p, vec2 fwM) {
  NdWin w;
  w.glass = 0.0; w.frame = 0.0; w.reveal = 0.0; w.sill = 0.0; w.revealShade = 0.52; w.headShadow = 0.0; w.ledge = 0.0; w.ledgeShade = 0.0; w.slab = 0.0; w.room = vec4(0.0, 0.0, 0.0, 1.0);
  vec2 cell = p / ${CELL};
  vec2 id = floor(cell), f = cell - id;
  w.id = id;
  vec2 fw = clamp(fwM / ${CELL}, vec2(1e-3), vec2(1.0));
  vec2 ndBSeed = ${BUILDING_SEED_GLSL('vBuildPos')};
  float arch = bf_archId(ndBSeed);
  if (abs(arch - 0.0) < 0.5 || abs(arch - 3.0) < 0.5 || abs(arch - 6.0) < 0.5) w.slab = nd_box(f.y, 0.0, 0.025, fw.y);
  if (id.x < 0.0 || id.x >= vWallCoord.z || id.y < 0.0 || id.y >= vWallCoord.w) return w;
  if (bf_isSolidZone(p, ndBSeed, arch)) return w;
  vec4 r = nd_paneRect(id.y, arch);
  bool isCurtain = abs(arch - 1.0) < 0.5 || abs(arch - 2.0) < 0.5 || abs(arch - 5.0) < 0.5;
  bool office = isCurtain || abs(arch - 4.0) < 0.5;
  vec3 ray = nd_wallRay();
  float recessM = isCurtain ? 0.09 : ((abs(arch - 3.0) < 0.5 || abs(arch - 6.0) < 0.5) ? 0.36 : 0.28);
  vec2 fp = f + ray.xy / ray.z * (recessM / ${CELL});
  float mO = nd_box(f.x, r.x, r.y, fw.x) * nd_box(f.y, r.z, r.w, fw.y);
  float mP = nd_box(fp.x, r.x, r.y, fw.x) * nd_box(fp.y, r.z, r.w, fw.y) * step(1e-3, mO);
  mP = min(mP, mO);
  vec2 b = vec2(isCurtain ? 0.011 : 0.022);
  float g = nd_box(fp.x, r.x + b.x, r.y - b.x, fw.x) * nd_box(fp.y, r.z + b.y, r.w - b.y, fw.y);
  float mVar = nd_bldHash(4.3);
  float mid = 0.5 * (r.x + r.y);
  if (office) {
    if (mVar < 0.38) g *= 1.0 - nd_box(fp.x, mid - 0.008, mid + 0.008, fw.x);
    else if (mVar < 0.68) {
      float q1 = mix(r.x, r.y, 0.333), q2 = mix(r.x, r.y, 0.667);
      g *= (1.0 - nd_box(fp.x, q1 - 0.007, q1 + 0.007, fw.x)) * (1.0 - nd_box(fp.x, q2 - 0.007, q2 + 0.007, fw.x));
    }
  } else if (vStyle < 2.5 && !(vStyle > 1.5 && id.y < 0.5)) {
    if (mVar < 0.40) {
      g *= 1.0 - nd_box(fp.x, mid - 0.012, mid + 0.012, fw.x);
    } else if (mVar < 0.72) {
      float q1 = mix(r.x, r.y, 0.333), q2 = mix(r.x, r.y, 0.667);
      g *= (1.0 - nd_box(fp.x, q1 - 0.010, q1 + 0.010, fw.x)) * (1.0 - nd_box(fp.x, q2 - 0.010, q2 + 0.010, fw.x));
    } else if (mVar < 0.88) {
      float tY = mix(r.z, r.w, 0.68);
      g *= (1.0 - nd_box(fp.x, mid - 0.011, mid + 0.011, fw.x)) * (1.0 - nd_box(fp.y, tY - 0.011, tY + 0.011, fw.y));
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
  float headHit = step(r.w, fp.y);
  w.revealShade = mix(mix(0.52, 0.30, headHit), 1.18, w.sill);
  float headBand = smoothstep(r.w - (r.w - r.z) * 0.24, r.w, fp.y);
  w.headShadow = headBand * (office ? 0.28 : 0.58) * (1.0 - far);
  if (!office && vStyle < 2.5 && !(vStyle > 1.5 && id.y < 0.5)) {
    float xLedge = nd_box(f.x, max(0.0, r.x - 0.025), min(1.0, r.y + 0.025), fw.x);
    w.ledge = xLedge * nd_box(f.y, max(0.0, r.z - 0.036), r.z, fw.y) * (1.0 - mO) * (1.0 - far);
    w.ledgeShade = xLedge * nd_box(f.y, max(0.0, r.z - 0.072), max(0.0, r.z - 0.036), fw.y) * (1.0 - mO) * (1.0 - far);
  }
  vec3 winId3 = vec3(id, nd_seed());
  float farTone = bf_hash13(winId3 + vec3(23.3, 41.7, 11.9));
  float farLit  = bf_hash13(winId3 + vec3(37.1, 17.9, 53.3));
  vec3 farRoomCol = mix(vec3(0.088, 0.094, 0.104), vec3(0.125, 0.116, 0.102), farTone) * mix(0.74, 1.28, farLit);
  w.room = mix(nd_room(fp, ray, r, winId3, fwM, office), vec4(farRoomCol, 0.72), far);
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
    paneCore = mix(paneCore, nw.glass * nw.room.a * (vStyle > 0.5 && vStyle < 1.5 ? 0.30 : 0.42), ndK);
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
    float ndArch = bf_archId(bSeed);
    float azN = atan(n.x, -n.z);
    float tilt = (bf_hash13(vec3(nw.id + vec2(41.0, 23.0), nd_seed())) - 0.5) * 0.05;
    float azP = azN + tilt * (1.0 - smoothstep(300.0, 700.0, vDistM));
    float gl = nw.glass * ndFade;
    float frTone = nd_bldHash(7.9);
    bool isCurtainArch = abs(ndArch - 1.0) < 0.5 || abs(ndArch - 2.0) < 0.5 || abs(ndArch - 5.0) < 0.5;
    vec3 frameCol = abs(ndArch - 1.0) < 0.5
      ? mix(vec3(0.032, 0.038, 0.050), vec3(0.068, 0.075, 0.090), frTone)
      : (abs(ndArch - 2.0) < 0.5
          ? mix(vec3(0.14, 0.16, 0.165), vec3(0.22, 0.23, 0.235), frTone)
          : (isCurtainArch
              ? mix(vec3(0.048, 0.054, 0.066), vec3(0.13, 0.14, 0.15), frTone)
              : mix(vec3(0.055, 0.058, 0.064), vec3(0.15, 0.145, 0.138), frTone)));
    // 아키타입별 유리 틴트(다크 네이비 / 에메랄드·청록 / 쿨 블루그레이 / 깊은 석재 펀치창)
    vec3 paneCol = nw.room.rgb;
    if (abs(ndArch - 1.0) < 0.5) {
      paneCol = mix(paneCol * 0.55, vec3(0.032, 0.052, 0.088), 0.58);
    } else if (abs(ndArch - 2.0) < 0.5) {
      paneCol = mix(paneCol * 0.65, vec3(0.044, 0.136, 0.122), 0.56);
    } else if (abs(ndArch - 4.0) < 0.5 || abs(ndArch - 5.0) < 0.5) {
      vec3 ribTint = frTone < 0.55 ? vec3(0.048, 0.072, 0.096) : vec3(0.068, 0.064, 0.058);
      paneCol = mix(paneCol * 0.65, ribTint, 0.50);
    } else if (abs(ndArch - 3.0) < 0.5 || abs(ndArch - 6.0) < 0.5) {
      paneCol = mix(paneCol * 0.65, vec3(0.042, 0.048, 0.060), 0.40);
    }
    // 낮 실내 백열등: 해 뜨고 약 1시간 뒤(태양 고도 7.5°→14°)부터 일부 창문에 은은한 따뜻한 실내빛 추가
    float dayLampOn = smoothstep(0.13, 0.24, sin(uSunAltRad));
    if (dayLampOn > 0.001 && vDistM < 1100.0) {
      float dayLitRate = isCurtainArch ? 0.46 : 0.32;
      float dayRnd = bf_hash13(vec3(nw.id + vec2(17.0, 9.0), nd_seed() + 31.7));
      float dayRoomLit = step(1.0 - dayLitRate, dayRnd);
      float dayFade = (1.0 - smoothstep(320.0, 1100.0, vDistM)) * dayLampOn * dayRoomLit;
      vec3 dayLampCol = mix(vec3(0.46, 0.29, 0.12), vec3(0.38, 0.30, 0.18), bf_hash13(vec3(nw.id, nd_seed() + 53.1)));
      paneCol += dayLampCol * dayFade * (0.55 + 0.45 * nw.room.a);
    }
    // 비스듬한 시선에서는 벽 두께에 창문 어두운 면이 가려 외벽 그늘 톤으로 자연스럽게 닫히게 함
    vec3 ndRayObl = nd_wallRay();
    float ndOblique = isCurtainArch ? 1.0 : smoothstep(0.14, 0.42, ndRayObl.z);
    float hs = 1.0 - nw.headShadow * ndFade;
    vec3 a = litAlb * (1.0 - 0.20 * nw.slab * ndFade);
    a *= 1.0 - 0.28 * nw.ledgeShade * ndFade;
    a = mix(a, litAlb * 1.16, nw.ledge * ndFade);
    a = mix(a, litAlb * nw.revealShade, nw.reveal * ndFade);
    a = mix(a, frameCol * mix(1.0, hs, 0.65), nw.frame * ndFade);
    a = mix(a, mix(litAlb * nw.revealShade, paneCol * hs, ndOblique), gl);
    float directWin = litDirect * (1.0 - 0.78 * nw.reveal * ndFade * (1.0 - nw.sill)) * (1.0 - 0.50 * nw.headShadow * (nw.frame + nw.glass) * ndFade);
    gl_FragColor = vec4(sqrt(clamp(a, 0.0, 1.0)), directWin);
    if (gl > 0.03) {
      float sky = vDistM < 900.0 ? nd_reflSky(azP, vGroundRel, vLocalH) : step(0.0, vViewDir.y);
      float reflGain = isCurtainArch ? 1.0 : (abs(ndArch - 4.0) < 0.5 ? 0.88 : 0.72);
      pc_fragColor1.g = 0.5 * bldHeightCode + 0.48 * sky;
      pc_fragColor1.a = fract(azP / 6.2831853 + 1.0);
      bldDist.b = (102.0 + floor(clamp(gl * reflGain, 0.0, 1.0) * 25.0 + 0.5)) / 255.0;
    }
  }
#endif
`;

/** 땅 셰이더: 광장 · 보행로 · 건물 거리 읽기(uPaveTex 아래쪽). */
export const NEAR_GROUND_READ_GLSL = /* glsl */ `
#ifdef NEAR_DETAIL
#define ND_PAVE_V(uv) vec2((uv).x, min((uv).y, ${f1(1 - 0.5 / PAVE_SIZE)}) * ${f1(PAVE_SIZE / (PAVE_SIZE + NEAR_GROUND_ROWS))})
float nd_line(float x, float c, float w, float fw) {
  return clamp((min(x + 0.5 * fw, c + 0.5 * w) - max(x - 0.5 * fw, c - 0.5 * w)) / max(fw, 1e-3), 0.0, 1.0);
}
float nd_span(float x, float lo, float hi, float fw) { return nd_line(x, 0.5 * (lo + hi), hi - lo, fw); }
float nd_hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
/** 엇갈림(stagger) 보도블록·판석 격자: x = 줄눈(0..1), y = 블록별 톤 시드(0..1). */
vec2 nd_paverGrid(vec2 uv, vec2 tileSz, vec2 fw, float stagger) {
  float row = floor(uv.y / tileSz.y);
  float xShift = mod(row, 2.0) * stagger * tileSz.x;
  vec2 q = vec2(uv.x + xShift, uv.y) / tileSz;
  vec2 id = floor(q);
  vec2 f = fract(q);
  vec2 fwC = max(fw / tileSz, vec2(1e-4));
  float vis = 1.0 - smoothstep(0.22, 0.58, max(fwC.x, fwC.y));
  float gx = 1.0 - nd_span(f.x, 0.036, 0.964, fwC.x);
  float gy = 1.0 - nd_span(f.y, 0.036, 0.964, fwC.y);
  return vec2(max(gx, gy) * vis, mix(0.5, nd_hash21(id), vis));
}
/** x = 건물 벽 거리(m), y = 광장 SDF(m, 안쪽 > 0), z = 독립 보행로 SDF(m, 안쪽 > 0). */
vec3 nd_groundMeta(vec2 g) {
  vec2 c = (g + uUrbanEyeOffset + ${f1(NEAR_GROUND_HALF_M)}) * ${f1(NEAR_GROUND_CELLS / (2 * NEAR_GROUND_HALF_M))};
  if (c.x < 1.0 || c.y < 1.0 || c.x >= ${f1(NEAR_GROUND_CELLS - 1)} || c.y >= ${f1(NEAR_GROUND_CELLS - 1)}) {
    return vec3(${f1(NEAR_BLD_DIST_M)}, -${f1(NEAR_PLAZA_SDF_HALF_M)}, -${f1(NEAR_FOOTWAY_SDF_HALF_M)});
  }
  vec2 uv = (c + vec2(0.0, ${f1(PAVE_SIZE)})) / vec2(${f1(PAVE_SIZE)}, ${f1(PAVE_SIZE + NEAR_GROUND_ROWS)});
  vec4 s = texture2D(uPaveTex, uv);
  if (s.a < 0.5) return vec3(${f1(NEAR_BLD_DIST_M)}, -${f1(NEAR_PLAZA_SDF_HALF_M)}, -${f1(NEAR_FOOTWAY_SDF_HALF_M)});
  float edge = max(abs(c.x / ${f1(NEAR_GROUND_CELLS / 2)} - 1.0), abs(c.y / ${f1(NEAR_GROUND_CELLS / 2)} - 1.0));
  float fade = smoothstep(0.75, 0.98, edge);
  float bldD = mix(s.r * ${f1(NEAR_BLD_DIST_M)}, ${f1(NEAR_BLD_DIST_M)}, fade);
  float plazaSdf = s.g > 0.002 ? mix((s.g - 0.5) * ${f1(2 * NEAR_PLAZA_SDF_HALF_M)}, -${f1(NEAR_PLAZA_SDF_HALF_M)}, fade) : -${f1(NEAR_PLAZA_SDF_HALF_M)};
  float footSdf = s.b > 0.002 ? mix((s.b - 0.5) * ${f1(2 * NEAR_FOOTWAY_SDF_HALF_M)}, -${f1(NEAR_FOOTWAY_SDF_HALF_M)}, fade) : -${f1(NEAR_FOOTWAY_SDF_HALF_M)};
  return vec3(bldD, plazaSdf, footSdf);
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
  vec3 ndMeta = nd_groundMeta(vGround);
  float ndBldD = ndMeta.x;
  float ndPlazaSdf = ndMeta.y;
  float ndFootSdf = ndMeta.z;
  float ndWallAo = nd_wallAo(ndBldD);
  amb *= ndWallAo;
  fill *= mix(1.0, ndWallAo, 1.0 - nightW);
  float ndPavedPed = 0.0;
  {
    float w = paveA;
    // 차도 아스팔트 + 연석 바로 안쪽(0~0.34 m) 단차 그림자(접촉 AO)
    float ndGutterShade = onRoad && roadMk.z > -0.05 ? (1.0 - smoothstep(0.0, 0.34, max(0.0, roadMk.z))) * 0.24 * vIsRoad : 0.0;
    outLitAlb = mix(outLitAlb, ${ROAD_GLSL_COLOR.asphalt} * paveGrain * (1.0 - ndGutterShade), w);
    amb *= 1.0 - ndGutterShade * w * 0.65;

    // ── ① 차도 옆 인도(밝은 웜그레이 보도블록 + 화강석 연석 + 넓은 인도 가로수/화단 띠) ──
    float ndSwMask = onRoad && roadMk.z < 0.0 ? vIsRoad : 0.0;
    if (ndSwMask > 0.005) {
      float ndSwDist = -roadMk.z;   // 차도 끝에서 인도 쪽으로의 거리(m)
      vec2 pv = nd_paverGrid(vec2(ndSwDist, vRoadAttr.y), vec2(0.42, 0.28), roadFw, 0.5);
      vec3 swCol = mix(vec3(0.162, 0.158, 0.150), vec3(0.194, 0.188, 0.178), pv.y) * paveGrain;
      swCol *= 1.0 - 0.24 * pv.x;
      // 넓은 인도 가로수·화단 포켓(연석 안쪽 0.45~1.55 m, 12 m 주기, 건물과 2.2 m 이상 떨어진 곳만)
      float swPlanterVis = (1.0 - smoothstep(180.0, 420.0, vDistM)) * smoothstep(1.9, 2.5, ndBldD);
      if (swPlanterVis > 0.01 && ndSwDist > 0.35 && ndSwDist < 1.75) {
        float pCycle = mod(vRoadAttr.y + 4.5, 12.0);
        float inBedX = nd_span(ndSwDist, 0.48, 1.48, max(roadFw.x, 0.04));
        float inBedY = nd_span(pCycle, 1.2, 3.6, max(roadFw.y, 0.05));
        float inRimX = nd_span(ndSwDist, 0.38, 1.58, max(roadFw.x, 0.04));
        float inRimY = nd_span(pCycle, 1.08, 3.72, max(roadFw.y, 0.05));
        float bedM = inBedX * inBedY * swPlanterVis;
        float rimM = max(0.0, inRimX * inRimY - inBedX * inBedY) * swPlanterVis;
        float shrubN = nd_hash21(floor(wGround * 2.2));
        vec3 shrubCol = mix(vec3(0.030, 0.058, 0.028), vec3(0.048, 0.084, 0.038), shrubN) * paveGrain;
        swCol = mix(swCol, vec3(0.118, 0.116, 0.114) * paveGrain, rimM * 0.85);
        swCol = mix(swCol, shrubCol, bedM * 0.92);
      }
      // 0~0.28 m 밝은 화강석 연석(1 m 단위 줄눈) + 연석 안쪽 틈새 음영
      float curbBand = 1.0 - rs_span(ndSwDist, 0.28, 1e4, roadFw.x);
      float curbJoint = (1.0 - nd_span(fract(vRoadAttr.y), 0.025, 0.975, max(roadFw.y, 1e-3))) * (1.0 - smoothstep(0.25, 0.65, roadFw.y));
      vec3 curbCol = vec3(0.245, 0.242, 0.236) * paveGrain * (1.0 - 0.22 * curbJoint);
      float curbSeam = nd_line(ndSwDist, 0.28, 0.045, max(roadFw.x, 0.02)) * (1.0 - smoothstep(0.18, 0.55, roadFw.x));
      swCol = mix(swCol * (1.0 - 0.24 * curbSeam), curbCol, curbBand);
      outLitAlb = mix(outLitAlb, swCol, ndSwMask);
      ndPavedPed = max(ndPavedPed, ndSwMask);
    }

    // ── ② 독립 보행로·산책로(따뜻한 사암/황토 톤 블록 + 밝은 경계석) ──
    float ndUrbOrPark = clamp(max(max(urbanMask, paveC), lcWeights.g), 0.0, 1.0);
    float ndFootAa = clamp(pixG * 0.65, 0.08, 0.75);
    float ndFootMask = smoothstep(-ndFootAa, ndFootAa, ndFootSdf) * (1.0 - w) * (1.0 - ndSwMask * 0.85) * smoothstep(0.25, 0.75, ndBldD) * smoothstep(0.12, 0.38, ndUrbOrPark);
    if (ndFootMask > 0.005) {
      vec2 fwPv = nd_paverGrid(wGround, vec2(0.50, 0.34), vec2(pixG), 0.5);
      vec3 fwCol = mix(vec3(0.168, 0.152, 0.136), vec3(0.198, 0.178, 0.158), fwPv.y) * paveGrain * (1.0 - 0.22 * fwPv.x);
      float fwEdge = 1.0 - smoothstep(0.08, 0.24, ndFootSdf);
      fwCol = mix(fwCol, vec3(0.228, 0.222, 0.212) * paveGrain, fwEdge * 0.78);
      outLitAlb = mix(outLitAlb, fwCol, ndFootMask);
      ndPavedPed = max(ndPavedPed, ndFootMask);
    }

    // ── ③ 건물 주변 시멘트 마당/이면도로 보도(paveC) 2 m 대형 콘크리트·석재 줄눈 ──
    float ndApronMask = paveC * (1.0 - w) * (1.0 - ndSwMask) * (1.0 - ndFootMask) * smoothstep(0.30, 0.85, ndBldD);
    if (ndApronMask > 0.005) {
      vec2 apPv = nd_paverGrid(wGround, vec2(2.0, 2.0), vec2(pixG), 0.0);
      vec3 apBase = mix(vec3(0.144, 0.142, 0.138), vec3(0.168, 0.164, 0.158), apPv.y) * paveGrain;
      vec3 apCol = apBase * (1.0 - 0.16 * apPv.x);
      outLitAlb = mix(outLitAlb, apCol, ndApronMask);
      ndPavedPed = max(ndPavedPed, ndApronMask * 0.92);
    }

    // ── ④ 보행자 광장(스트라이프 화강석 판석 + 테라코타/버건디 악센트 동선 + 화단 포켓 + 밝은 보더 연석) ──
    float ndPlazaAa = clamp(pixG * 0.65, 0.08, 0.85);
    float ndPlazaMask = smoothstep(-ndPlazaAa, ndPlazaAa, ndPlazaSdf) * (1.0 - w * 0.90) * smoothstep(0.25, 0.75, ndBldD);
    // 광장 바깥 0.35 m 미세 단차 그림자
    float ndPlazaOuterShade = smoothstep(-0.40, -0.04, ndPlazaSdf) * (1.0 - ndPlazaMask) * (1.0 - w) * 0.18;
    if (ndPlazaOuterShade > 0.002) {
      outLitAlb *= 1.0 - ndPlazaOuterShade;
      amb *= 1.0 - ndPlazaOuterShade * 0.7;
    }
    if (ndPlazaMask > 0.005) {
      vec2 plUv = mat2(0.9659, -0.2588, 0.2588, 0.9659) * wGround;
      vec2 plSlab = nd_paverGrid(plUv, vec2(1.8, 1.2), vec2(pixG), 0.5);
      vec2 plMacro = nd_paverGrid(plUv, vec2(9.0, 9.0), vec2(pixG), 0.0);
      // 스트라이프 화강석 패턴(1.6 m 주기 명암 교차) — 대형 상업 광장 특유의 시각 리듬
      float plStripeVis = 1.0 - smoothstep(0.35, 1.1, pixG);
      float plStripe = step(0.5, fract(plUv.x / 1.6)) * plStripeVis;
      vec3 plLight = mix(vec3(0.205, 0.198, 0.188), vec3(0.228, 0.220, 0.208), plSlab.y);
      vec3 plMid = mix(vec3(0.148, 0.145, 0.140), vec3(0.168, 0.162, 0.155), plSlab.y);
      vec3 plCol = mix(plMid, plLight, plStripe * 0.85) * paveGrain;
      // 일부 광장 구획에 절제된 버건디/테라코타 보행 악센트 띠(강남역 광장형)
      float plZoneH = nd_hash21(floor(plUv / 18.0) + vec2(7.3, 13.1));
      if (plZoneH < 0.38) {
        float walkBand = nd_span(fract(plUv.y / 14.0), 0.36, 0.54, max(pixG / 14.0, 0.01));
        vec3 terraCol = mix(vec3(0.192, 0.098, 0.100), vec3(0.218, 0.116, 0.114), plSlab.y) * paveGrain;
        plCol = mix(plCol, terraCol, walkBand * 0.82);
      }
      plCol *= 1.0 - 0.18 * plSlab.x;
      // 9 m 대형 광장 패턴 구획 띠(짙은 화강석 프레임)
      plCol = mix(plCol, vec3(0.108, 0.106, 0.104) * paveGrain, plMacro.x * 0.70);
      // 광장 가장자리 녹지 화단 포켓(ndPlazaSdf 1.1~2.6 m, 14 m 주기)
      float plPlanterVis = (1.0 - smoothstep(200.0, 480.0, vDistM)) * smoothstep(2.2, 3.0, ndBldD);
      if (plPlanterVis > 0.01 && ndPlazaSdf > 0.95 && ndPlazaSdf < 2.85) {
        float pStrip = mod(plUv.x + 3.0, 14.0);
        float pBed = nd_span(ndPlazaSdf, 1.15, 2.45, max(pixG, 0.06)) * nd_span(pStrip, 2.0, 5.6, max(pixG, 0.06)) * plPlanterVis;
        float pRim = max(0.0, nd_span(ndPlazaSdf, 1.02, 2.58, max(pixG, 0.06)) * nd_span(pStrip, 1.85, 5.75, max(pixG, 0.06)) - pBed) * plPlanterVis;
        float pShrubN = nd_hash21(floor(wGround * 1.8));
        vec3 pShrubCol = mix(vec3(0.028, 0.058, 0.028), vec3(0.048, 0.086, 0.038), pShrubN) * paveGrain;
        plCol = mix(plCol, vec3(0.115, 0.114, 0.112) * paveGrain, pRim * 0.85);
        plCol = mix(plCol, pShrubCol, pBed * 0.92);
      }
      // 광장 외곽 0~0.55 m 밝은 화강석 보더 스톤
      float plBorder = 1.0 - smoothstep(0.38, 0.58, ndPlazaSdf);
      float plBorderSeam = nd_line(ndPlazaSdf, 0.52, 0.06, max(pixG, 0.04)) * (1.0 - smoothstep(0.25, 0.75, pixG));
      plCol = mix(plCol * (1.0 - 0.18 * plBorderSeam), vec3(0.246, 0.242, 0.234) * paveGrain, plBorder * 0.88);
      outLitAlb = mix(outLitAlb, plCol, ndPlazaMask);
      ndPavedPed = max(ndPavedPed, ndPlazaMask);
    }
  }
#endif
`;

/** 땅 빛 판: 비 젖음 뒤 — 물 고이는 길가일수록 거울에 가깝게, 칠한 선·석재 인도는 덜. */
export const NEAR_GROUND_WET_GLSL = /* glsl */ `
#ifdef NEAR_DETAIL
  if (rainWet > 0.001) {
    float ndGutter = roadMk.z > -0.5 && roadMk.z < 60.0 ? 1.0 - smoothstep(0.2, 2.6, roadMk.z) : 0.35;
    float ndFilm = mix(0.62, 1.0, ndGutter) * (1.0 - 0.45 * max(roadMk.x, roadMk.y));
    sheen = max(sheen, rainWet * paveA * ndFilm * slopeFlat);
    sheen = max(sheen, rainWet * ndPavedPed * 0.36 * slopeFlat);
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
