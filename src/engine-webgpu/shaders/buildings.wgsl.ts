/**
 * buildings.wgsl.ts — Phase 2+ 순수 WebGPU 3D 건물 + 3D 창문 내부(Interior Mapping) + 하늘/태양 프레넬 반사 셰이더.
 *
 * - 정점 셰이더: 건물 중심 `groundPos`에서 DEM 고도 + 지구 곡률 낙차를 샘플링해 경사지에서도 지붕 수평 유지
 * - 프래그먼트 셰이더:
 *   1) 4종 건축 양식(0=아파트/주거, 1=오피스 커튼월, 2=상가 벽돌·석재, 3=창고/산업)별 창틀·멀리언·슬래브·창턱 깊이(Reveal)
 *   2) 벽 좌표계 시선 레이캐스트(`wgRoomInterior`)로 방 안쪽(천장·형광등·벽·바닥·블라인드/커튼) 입체 시차 표현
 *   3) 창문마다 미세하게 다른 유리 각도(±1.4°)로 Bruneton LUT 하늘 반사 + 프레넬 + 태양 정반사 글린트 합성
 */
import { BAKED_STYLE, BAKED_TILE_SLOTS, BAKED_U, BAKED_XZ, BAKED_Y } from '../../utils/buildings/bakedTileCodec';
import { DECK_HEIGHT_MAX_M } from '../../utils/buildings/bridgeDecks';
import { OPTICS_RATIOS } from '../../engine/volumetric/opticsRatios';
import { PIPELINE_THRESHOLDS } from '../../engine/volumetric/pipelineThresholds';
import { WORLD_COMMON_WGSL } from './worldCommon.wgsl';

const S = OPTICS_RATIOS.surface;
const SUN_UP = PIPELINE_THRESHOLDS.sun.sunUpGate;
const BLD_SH_FADE = PIPELINE_THRESHOLDS.lod.buildingShadowFadeM;
const BLD_SH_SUN = PIPELINE_THRESHOLDS.lod.buildingShadowSunY;

export const BUILDINGS_WGSL = /* wgsl */ `
${WORLD_COMMON_WGSL}

struct BuildingExtraUniforms {
  // x: bldHeightHalfM (1200.0), y: bldShadowActive (0/1), z: bldHeightSize (512.0), w: deckShadowActive (0/1)
  shadowMeta: vec4<f32>,
  // (한국, 일본, 유럽, 북미/기타) 건축 지붕 권역 가중치 합=1
  roofRegion: vec4<f32>,
  // x: snowCover, y: snowLineM, z: snowBeltM, w: rainWetness
  climateSnow: vec4<f32>,
  // x: farCityInnerM, y: farCityFadeIn1M, z: 0, w: 0
  farCityMeta: vec4<f32>,
  // 미리 만든 건물 타일의 자리마다 x · y: 원점(동, 남 m), z: 동서 배율
  bldTile: array<vec4<f32>, ${BAKED_TILE_SLOTS}>,
};
@group(1) @binding(0) var<uniform> bldExtra: BuildingExtraUniforms;
@group(1) @binding(1) var bldHeightTex: texture_2d<f32>;
@group(1) @binding(2) var deckHeightTex: texture_2d<f32>;

const BLD_SH_STEPS = array<f32, 8>(10.0, 20.0, 36.0, 58.0, 88.0, 128.0, 180.0, 250.0);
const DECK_SH_NEAR_STEPS = array<f32, 3>(1.5, 3.5, 6.5);

fn evalDeckOccOnBld(
  p: vec2<f32>,
  surfaceElevM: f32,
  t: f32,
  tanSun: f32,
  halfM: f32,
  deckSize: f32,
  deckMaxIdx: i32,
) -> f32 {
  let uv = (p + vec2<f32>(halfM)) / (2.0 * halfM);
  if (uv.x <= 0.0 || uv.x >= 1.0 || uv.y <= 0.0 || uv.y >= 1.0) {
    return 0.0;
  }
  let tc = clamp(vec2<i32>(uv * deckSize), vec2<i32>(0), vec2<i32>(deckMaxIdx));
  let dk = textureLoad(deckHeightTex, tc, 0).rgb * ${DECK_HEIGHT_MAX_M.toFixed(1)};
  if (dk.r <= 0.4 && dk.b <= 0.4) {
    return 0.0;
  }
  let rayLocalH = (surfaceElevM - sampleDemElevM(p)) + t * tanSun;
  let soft = 0.7 + t * 0.025;
  var occ: f32 = 0.0;
  if (dk.r > 0.4) {
    let inSlab = smoothstep(dk.g - soft, dk.g + 0.35, rayLocalH) * (1.0 - smoothstep(dk.r - 0.35, dk.r + soft, rayLocalH));
    occ = max(occ, inSlab);
  }
  if (dk.b > 0.4 && t >= 2.5) {
    occ = max(occ, 1.0 - smoothstep(dk.b - 0.35, dk.b + soft, rayLocalH));
  }
  return occ;
}

fn sampleBuildingSunShadow(
  groundXZ: vec2<f32>,
  surfaceElevM: f32,
  sunDir: vec3<f32>,
  distM: f32,
  bldMeta: vec4<f32>,
) -> f32 {
  let hasBld = bldMeta.y > 0.5;
  let hasDeck = bldMeta.w > 0.5;
  if ((!hasBld && !hasDeck) || bldMeta.x <= 1.0 || sunDir.y <= ${BLD_SH_SUN[0].toFixed(2)} || sunDir.y > ${BLD_SH_SUN[1].toFixed(2)} || distM > ${BLD_SH_FADE[1].toFixed(1)}) {
    return 1.0;
  }
  let horizLen = length(sunDir.xz);
  if (horizLen < 1e-4) {
    return 1.0;
  }
  let dirXZ = sunDir.xz / horizLen;
  let tanSun = sunDir.y / horizLen;
  let halfM = bldMeta.x;
  let texSize = bldMeta.z;
  let maxIdx = i32(texSize) - 1;
  let deckDim = textureDimensions(deckHeightTex, 0).x;
  let deckSize = f32(deckDim);
  let deckMaxIdx = i32(deckDim) - 1;
  var occ: f32 = 0.0;

  if (hasDeck && deckDim > 1u) {
    for (var k: i32 = 0; k < 3; k = k + 1) {
      let tn = DECK_SH_NEAR_STEPS[k];
      occ = max(occ, evalDeckOccOnBld(groundXZ + dirXZ * tn, surfaceElevM, tn, tanSun, halfM, deckSize, deckMaxIdx));
      if (occ >= 0.999) {
        break;
      }
    }
  }

  for (var i: i32 = 0; i < 8; i = i + 1) {
    if (occ >= 0.999) {
      break;
    }
    let t = BLD_SH_STEPS[i];
    let p = groundXZ + dirXZ * t;
    let uv = (p + vec2<f32>(halfM)) / (2.0 * halfM);
    if (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) {
      if (hasBld) {
        let tc = clamp(vec2<i32>(uv * texSize), vec2<i32>(0), vec2<i32>(maxIdx));
        let bldH = textureLoad(bldHeightTex, tc, 0).r;
        if (bldH > 0.5) {
          let bldTopElev = sampleDemElevM(p) + bldH;
          let shadowH = surfaceElevM + 2.0 + t * tanSun;
          let soft = 1.2 + t * 0.04;
          occ = max(occ, smoothstep(shadowH - soft, shadowH + soft, bldTopElev));
        }
      }
      if (hasDeck && deckDim > 1u && occ < 0.999) {
        occ = max(occ, evalDeckOccOnBld(p, surfaceElevM, t, tanSun, halfM, deckSize, deckMaxIdx));
      }
    }
  }

  let distFade = 1.0 - smoothstep(${BLD_SH_FADE[0].toFixed(1)}, ${BLD_SH_FADE[1].toFixed(1)}, distM);
  let sunHighFade = 1.0 - smoothstep(0.75, 0.85, sunDir.y);
  return 1.0 - occ * distFade * sunHighFade;
}

fn wgBevelNormal(N: vec3<f32>, wallCoord: vec4<f32>, worldXZ: vec2<f32>, distM: f32, isRoof: bool, isPontoon: bool) -> vec3<f32> {
  // WGSL uniform control flow 보장: 편미분은 분기 밖에서 미리 계산
  let dp1 = dpdx(worldXZ);
  let dp2 = dpdy(worldXZ);
  let duv1 = dpdx(wallCoord.xy);
  let duv2 = dpdy(wallCoord.xy);

  if (isPontoon || distM > 1600.0) {
    return N;
  }
  let bevelFade = 1.0 - smoothstep(950.0, 1600.0, distM);

  // 1) 옥상·지붕 상판(파라펫 상판 · 옥탑/기계실 상판 · 경사지붕): 음수 wallCoord.zw 인코딩 사용
  if (isRoof) {
    if (wallCoord.z > -0.5 || wallCoord.w > -0.5) {
      return N;
    }
    // 경사지붕(처마→용마루): wallCoord.z == -1, wallCoord.y = 처마 기준 높이(m), -wallCoord.w*0.1 = 경사 높이(m)
    if (N.y < 0.98 && wallCoord.z > -1.5) {
      let rise = max(0.3, -wallCoord.w * 0.1);
      let h = clamp(wallCoord.y, 0.0, rise);
      let bw = min(rise * 0.28, clamp(0.18 + distM * 0.00045, 0.18, 0.45));
      let eaveB = 1.0 - smoothstep(0.0, bw, h);
      let ridgeB = 1.0 - smoothstep(0.0, bw, max(0.0, rise - h));
      let nXZLen = length(N.xz);
      if (nXZLen < 1e-4) {
        return N;
      }
      let nXZ = N.xz / nXZLen;
      let tilt = vec3<f32>(nXZ.x * eaveB * 0.36, ridgeB * 0.42, nXZ.y * eaveB * 0.36) * bevelFade;
      return normalize(N + tilt);
    }
    // 수평 옥탑·기계실 상판 및 파라펫 상판: 로컬 사각형(0..boxW, 0..boxD)의 4변 가장자리 라운딩
    let boxW = max(0.25, -wallCoord.z * 0.1);
    let boxD = max(0.25, -wallCoord.w * 0.1);
    let xy = clamp(wallCoord.xy, vec2<f32>(0.0), vec2<f32>(boxW, boxD));
    let bw = min(max(0.08, min(boxW, boxD) * 0.32), clamp(0.18 + distM * 0.00045, 0.18, 0.45));
    let eX = (1.0 - smoothstep(0.0, bw, max(0.0, boxW - xy.x))) - (1.0 - smoothstep(0.0, bw, xy.x));
    let eY = (1.0 - smoothstep(0.0, bw, max(0.0, boxD - xy.y))) - (1.0 - smoothstep(0.0, bw, xy.y));
    let det = duv1.x * duv2.y - duv1.y * duv2.x;
    if (abs(det) < 1e-6 || (abs(eX) < 1e-4 && abs(eY) < 1e-4)) {
      return N;
    }
    let rawU = (dp1 * duv2.y - dp2 * duv1.y) / det;
    let rawV = (dp2 * duv1.x - dp1 * duv2.x) / det;
    let uLen = length(rawU);
    let vLen = length(rawV);
    if (uLen < 1e-5 || vLen < 1e-5) {
      return N;
    }
    let outDir = (rawU / uLen) * eX + (rawV / vLen) * eY;
    return normalize(N + vec3<f32>(outDir.x, 0.0, outDir.y) * 0.44 * bevelFade);
  }

  // 2) 일반 외벽(양수 wallCoord.zw) 및 옥상 난간·옥탑 벽면(음수 wallCoord.zw)
  let isRooftopWall = (wallCoord.z <= -0.5 && wallCoord.w <= -0.5);
  if (!isRooftopWall && (wallCoord.z < 0.5 || wallCoord.w < 0.5)) {
    return N;
  }
  let nLen = length(N.xz);
  if (nLen < 1e-4) {
    return N;
  }
  let nXZ = N.xz / nLen;
  let tXZ = vec2<f32>(-nXZ.y, nXZ.x);
  let xy = max(wallCoord.xy, vec2<f32>(0.0));
  let wallW = select(max(3.2, wallCoord.z * 3.2), max(0.3, -wallCoord.z * 0.1), isRooftopWall);
  let wallH = select(max(3.2, wallCoord.w * 3.2), max(0.3, -wallCoord.w * 0.1), isRooftopWall);
  let bevelCap = select(max(0.16, min(wallW, wallH) * 0.22), max(0.10, min(wallW, wallH) * 0.28), isRooftopWall);
  let bevelW = min(bevelCap, select(clamp(0.22 + distM * 0.00055, 0.22, 0.62), clamp(0.18 + distM * 0.00045, 0.18, 0.48), isRooftopWall));
  let sideL = 1.0 - smoothstep(0.0, bevelW, xy.x);
  let sideR = 1.0 - smoothstep(0.0, bevelW, max(0.0, wallW - xy.x));
  let topB  = 1.0 - smoothstep(0.0, bevelW * 1.25, max(0.0, wallH - xy.y));
  return normalize(N + vec3<f32>(tXZ.x * (sideR - sideL) * 0.44, topB * 0.50, tXZ.y * (sideR - sideL) * 0.44) * bevelFade);
}

fn wgSampleBldH(p: vec2<f32>, bldMeta: vec4<f32>) -> f32 {
  if (bldMeta.y < 0.5 || bldMeta.x <= 1.0) {
    return 0.0;
  }
  let halfM = bldMeta.x;
  let uv = (p + vec2<f32>(halfM)) / (2.0 * halfM);
  if (uv.x <= 0.002 || uv.x >= 0.998 || uv.y <= 0.002 || uv.y >= 0.998) {
    return 0.0;
  }
  let maxIdx = i32(bldMeta.z) - 1;
  let tc = clamp(vec2<i32>(uv * bldMeta.z), vec2<i32>(0), vec2<i32>(maxIdx));
  return textureLoad(bldHeightTex, tc, 0).r;
}

fn wgCanyonSkyOpen(groundXZ: vec2<f32>, localH: f32, nXZ: vec2<f32>, distM: f32, bldMeta: vec4<f32>) -> f32 {
  if (bldMeta.y < 0.5 || distM > 1200.0) {
    return 1.0;
  }
  let sideXZ = vec2<f32>(-nXZ.y, nXZ.x);
  let o1 = smoothstep(0.0, 1.0, (wgSampleBldH(groundXZ + nXZ * 18.0, bldMeta) - localH) / 24.0);
  let o2 = smoothstep(0.0, 1.0, (wgSampleBldH(groundXZ + nXZ * 42.0, bldMeta) - localH) / 48.0);
  let o3 = smoothstep(0.0, 1.0, (wgSampleBldH(groundXZ + nXZ * 14.0 + sideXZ * 22.0, bldMeta) - localH) / 32.0);
  let o4 = smoothstep(0.0, 1.0, (wgSampleBldH(groundXZ + nXZ * 14.0 - sideXZ * 22.0, bldMeta) - localH) / 32.0);
  let avgOcc = 0.25 * (o1 + o2 + o3 + o4);
  let distFade = 1.0 - smoothstep(650.0, 1200.0, distM);
  return mix(1.0, clamp(1.0 - 0.54 * avgOcc, 0.46, 1.0), distFade);
}

struct BuildingVsIn {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) groundPos: vec2<f32>,
  @location(3) wallCoord: vec4<f32>,
  @location(4) style: f32,
};

struct BuildingVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) groundPos: vec2<f32>,
  @location(3) wallCoord: vec4<f32>,
  @location(4) style: f32,
  @location(5) baseElevM: f32,
  @location(6) localY: f32,
};

struct BakedVsIn {
  @location(0) place: vec4<i32>,   // x, y, z, 자리 번호
  @location(1) ground: vec2<i32>,
  @location(2) wall: vec4<i32>,
  @location(3) normalStyle: vec4<f32>,
};

// 미리 만든 타일의 정점(정수 24 B)을 풀어 같은 길로 보냅니다. 단위는 bakedTileCodec.ts
@vertex
fn vsBaked(in: BakedVsIn) -> BuildingVsOut {
  let o = bldExtra.bldTile[in.place.w - 1];
  let k = o.zw / ${BAKED_XZ}.0;
  let xz = o.xy + vec2<f32>(in.place.xz) * k;
  var v: BuildingVsIn;
  v.position = vec3<f32>(xz.x, f32(in.place.y) / ${BAKED_Y}.0, xz.y);
  v.normal = normalize(in.normalStyle.xyz);
  v.groundPos = o.xy + vec2<f32>(in.ground) * k;
  v.wallCoord = vec4<f32>(f32(in.wall.x) / ${BAKED_U}.0, f32(in.wall.y) / ${BAKED_Y}.0, f32(in.wall.z), f32(in.wall.w));
  v.style = in.normalStyle.w * ${(127 / BAKED_STYLE).toFixed(2)};
  return buildingVertex(v);
}

@vertex
fn vsMain(in: BuildingVsIn) -> BuildingVsOut { return buildingVertex(in); }

fn buildingVertex(in: BuildingVsIn) -> BuildingVsOut {
  let baseElevM = sampleBldBaseElevM(in.groundPos);
  let worldXZ = vec2<f32>(in.position.x, in.position.z);
  let curv = earthCurvatureDrop(worldXZ);
  let worldPos = vec3<f32>(in.position.x, baseElevM + in.position.y - curv, in.position.z);

  var out: BuildingVsOut;
  out.pos = projectWorld(worldPos);
  out.worldPos = worldPos;
  out.normal = in.normal;
  out.groundPos = in.groundPos;
  out.wallCoord = in.wallCoord;
  out.style = in.style;
  out.baseElevM = baseElevM;
  out.localY = in.position.y;
  return out;
}

fn bHash21(p: vec2<f32>) -> f32 {
  var q = fract(p * vec2<f32>(127.1, 311.7));
  q += dot(q, q + 34.53);
  return fract(q.x * q.y);
}

fn bHash31(p: vec3<f32>) -> f32 {
  var q = fract(p * vec3<f32>(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

// 3D 방 내부 시차(Interior Mapping): 창문마다 고유한 깊이(0.85~3.3m)·벽 위치·중간 칸막이/가구·실내 색감·블라인드/커튼
// 반환: rgb = 주간 유리 너머 내부 반사율, a = 야간 실내 발광 비율
fn wgRoomInterior(fp: vec2<f32>, wallRay: vec3<f32>, rect: vec4<f32>, winId: vec3<f32>, cellM: f32, isOffice: bool) -> vec4<f32> {
  let hDepth = bHash31(winId + vec3<f32>(7.1, 19.3, 3.7));
  let hGeom  = bHash31(winId + vec3<f32>(13.7, 5.3, 29.1));
  let hTone  = bHash31(winId + vec3<f32>(23.3, 41.7, 11.9));
  let hLit   = bHash31(winId + vec3<f32>(37.1, 17.9, 53.3));
  let hFurn  = bHash31(winId + vec3<f32>(61.3, 29.7, 13.1));
  let hTreat = bHash31(winId + vec3<f32>(3.0, 11.0, 5.0));

  // 창문 개구부 기준으로 방 좌우·상하 벽 위치를 개체마다 다르게 배치해 작은 창문에도 입체 공간감을 부여
  let wSpan = max((rect.y - rect.x) * cellM, 0.45);
  let hSpan = max((rect.w - rect.z) * cellM, 0.45);
  let xMin = rect.x * cellM - mix(0.06, 0.92, fract(hGeom * 3.17)) * wSpan;
  let xMax = rect.y * cellM + mix(0.06, 0.92, fract(hGeom * 7.43 + 0.31)) * wSpan;
  let yMin = max(0.04, rect.z * cellM - mix(0.05, 0.42, fract(hGeom * 5.21)) * hSpan);
  let yMax = min(cellM - 0.04, rect.w * cellM + mix(0.04, 0.34, fract(hGeom * 2.89 + 0.19)) * hSpan);
  let roomD = mix(0.85, 3.30, hDepth * hDepth);

  let o = fp * cellM;
  let twX = select(xMin - o.x, xMax - o.x, wallRay.x > 0.0);
  let twY = select(yMin - o.y, yMax - o.y, wallRay.y > 0.0);
  let tx = max(select(1e3, twX / wallRay.x, abs(wallRay.x) > 1e-4), 0.0);
  let ty = max(select(1e3, twY / wallRay.y, abs(wallRay.y) > 1e-4), 0.0);
  let tz = roomD / max(wallRay.z, 0.12);

  let t = min(min(tx, ty), tz);
  let z = t * wallRay.z;
  let zFrac = clamp(z / roomD, 0.0, 1.0);
  let depthFade = mix(1.0, 0.44, zFrac);

  let uRoom = clamp((o.x + wallRay.x * t - xMin) / max(xMax - xMin, 0.2), 0.0, 1.0);
  let vRoom = clamp((o.y + wallRay.y * t - yMin) / max(yMax - yMin, 0.2), 0.0, 1.0);

  var roomTint = vec3<f32>(1.10, 0.93, 0.78);
  if (hTone < 0.28) {
    roomTint = vec3<f32>(1.08, 0.99, 0.88);
  } else if (hTone < 0.58) {
    roomTint = vec3<f32>(0.95, 1.00, 1.04);
  } else if (hTone < 0.82) {
    roomTint = vec3<f32>(0.85, 0.92, 1.01);
  }
  let roomBright = mix(0.74, 1.36, hLit);
  let dayLamp = smoothstep(select(0.62, 0.42, isOffice), 0.92, hLit);

  var dayL: f32 = 0.11;
  var nightL: f32 = 0.62;
  var surfTint = vec3<f32>(1.0);
  if (tz <= min(tx, ty)) {
    let cornerAo = 0.80 + 0.20 * (1.0 - abs(uRoom * 2.0 - 1.0));
    let backBand = select(1.0, 0.76, hFurn > 0.74 && vRoom > 0.42 && vRoom < 0.72 && uRoom > 0.22 && uRoom < 0.78);
    dayL = mix(0.072, 0.138, vRoom) * cornerAo * depthFade * backBand;
    nightL = mix(0.42, 0.74, vRoom) * cornerAo;
  } else if (ty < tx) {
    if (wallRay.y > 0.0) {
      dayL = 0.185 * mix(1.0, 0.60, zFrac);
      nightL = 0.74;
      let xHit = o.x + wallRay.x * t;
      let zLamp0 = roomD * mix(0.22, 0.42, fract(hLit * 3.7));
      let zLamp1 = min(roomD * 0.85, zLamp0 + mix(0.22, 0.44, fract(hDepth * 5.1)));
      let marginX = (xMax - xMin) * 0.20;
      let tubeZ = smoothstep(zLamp0 - 0.04, zLamp0 + 0.04, z) * (1.0 - smoothstep(zLamp1 - 0.04, zLamp1 + 0.04, z));
      let tubeX = smoothstep(xMin + marginX - 0.05, xMin + marginX + 0.05, xHit) * (1.0 - smoothstep(xMax - marginX - 0.05, xMax - marginX + 0.05, xHit));
      let tube = tubeZ * tubeX;
      dayL = mix(dayL, mix(0.30, 0.58, dayLamp), tube);
      nightL = mix(nightL, 2.35, tube);
      surfTint = mix(vec3<f32>(1.0), select(vec3<f32>(1.08, 0.96, 0.82), vec3<f32>(0.95, 0.99, 1.05), isOffice), tube * 0.7);
    } else {
      dayL = 0.068 * mix(1.0, 0.50, zFrac);
      nightL = 0.40;
      surfTint = vec3<f32>(0.96, 0.90, 0.84);
    }
  } else {
    let sideBias = select(0.84, 1.12, wallRay.x > 0.0);
    dayL = 0.132 * sideBias * depthFade;
    nightL = 0.64 * sideBias;
  }

  // 중간 깊이 칸막이·기둥 또는 하단 책상/가구 실루엣으로 2단 시차 깊이감 생성
  if (hFurn < 0.68) {
    let zMid = roomD * mix(0.36, 0.66, fract(hFurn * 4.13));
    let tMid = zMid / max(wallRay.z, 0.12);
    if (tMid < t) {
      let mx = (o.x + wallRay.x * tMid - xMin) / max(xMax - xMin, 0.2);
      let my = (o.y + wallRay.y * tMid - yMin) / max(yMax - yMin, 0.2);
      let midFade = mix(1.0, 0.54, zMid / roomD);
      if (hFurn < 0.34) {
        let leftPart = fract(hFurn * 11.7) < 0.5;
        let pEdge = mix(0.26, 0.44, fract(hFurn * 5.9));
        let hitPart = select(mx > 1.0 - pEdge, mx < pEdge, leftPart);
        if (hitPart) {
          let edgeRim = 1.0 - smoothstep(0.0, 0.06, abs(mx - select(1.0 - pEdge, pEdge, leftPart)));
          dayL = (0.098 + 0.030 * edgeRim) * midFade;
          nightL = 0.56;
          surfTint = vec3<f32>(0.96, 0.98, 1.00);
        }
      } else {
        let furnH = mix(0.28, 0.46, fract(hFurn * 6.7));
        if (my < furnH && mx > 0.08 && mx < 0.92) {
          let topEdge = smoothstep(furnH - 0.055, furnH, my);
          dayL = mix(0.054, 0.118, topEdge) * midFade;
          nightL = mix(0.34, 0.58, topEdge);
          surfTint = vec3<f32>(0.94, 0.88, 0.82);
        }
      }
    }
  }

  var roomRgb = roomTint * surfTint * (dayL * roomBright);
  if (dayLamp > 0.05) {
    let lampCol = select(vec3<f32>(1.06, 0.92, 0.72), vec3<f32>(0.90, 0.96, 1.04), isOffice);
    roomRgb += lampCol * (0.032 * dayLamp * mix(0.55, 1.0, vRoom));
  }

  // 창가 블라인드 · 좌우 커튼
  let gx = (fp.x - rect.x) / max(rect.y - rect.x, 0.05);
  let gy = (fp.y - rect.z) / max(rect.w - rect.z, 0.05);
  if (hTreat < 0.34) {
    let drop = mix(0.88, 0.18, hTreat / 0.34);
    if (gy > drop) {
      let slat = 0.90 + 0.10 * sin(fp.y * 92.0);
      let blindCol = mix(vec3<f32>(0.175, 0.178, 0.182), vec3<f32>(0.210, 0.198, 0.180), hTone) * slat;
      return vec4<f32>(blindCol, 0.78 * slat);
    }
  } else if (hTreat < 0.58 && (!isOffice || hTreat < 0.42)) {
    let cw = mix(0.15, 0.30, fract(hTreat * 9.3));
    let cMode = fract(hTreat * 17.1);
    let inCurt = (cMode < 0.35 && gx < cw) || (cMode >= 0.35 && cMode < 0.70 && gx > 1.0 - cw) || (cMode >= 0.70 && (gx < cw * 0.78 || gx > 1.0 - cw * 0.78));
    if (inCurt) {
      let fold = 0.86 + 0.14 * sin(gx * 44.0 + hTone * 6.28);
      let curtCol = mix(vec3<f32>(0.145, 0.135, 0.125), vec3<f32>(0.200, 0.192, 0.180), hTone) * fold;
      return vec4<f32>(curtCol, 0.70 * fold);
    }
  }
  return vec4<f32>(roomRgb, nightL);
}

@fragment
fn fsMain(in: BuildingVsOut) -> @location(0) vec4<f32> {
  let wallFw = clamp(fwidth(in.wallCoord.xy), vec2<f32>(0.0), vec2<f32>(64.0));
  let roofPixM = clamp(max(length(dpdx(in.worldPos.xz)), length(dpdy(in.worldPos.xz))), 0.015, 8.0);
  let toSurf = in.worldPos - world.eye.xyz;
  let distM = length(toSurf);
  let zoomScale = clamp(0.57735 / max(world.camUp.w, 0.015), 1.0, 12.0);
  let effDistM = distM / zoomScale;
  let rd = toSurf / max(distM, 1e-4);
  let N = normalize(in.normal);
  let sunDir = normalize(world.sun.xyz);
  let highQ = world.render.w > 0.5;
  let light = computeBrunetonLightingBase(in.worldPos, max(in.baseElevM, 0.0));
  let cloudShadow = light.cloudT;
  let globalCloudTrans = clamp(1.0 - light.air.x, ${S.minGlobalCloudTrans.toFixed(2)}, 1.0);
  let localSunIrr = light.sunIrr * cloudShadow;
  let globalSunIrr = light.sunIrr * globalCloudTrans;

  // 건물 중심 좌표 기반 고유 시드 (건물별 외벽 톤·창문 패턴 독립화)
  let bSeed = floor(in.groundPos * 0.5);
  let h0 = bHash21(bSeed);
  let h1 = bHash21(bSeed + vec2<f32>(17.3, 41.9));
  let h2 = bHash21(bSeed + vec2<f32>(83.1, 12.7));
  let h3 = bHash21(bSeed + vec2<f32>(5.9, 97.3));
  let seedVal = bSeed.x * 1.31 + bSeed.y * 2.17;

  let baseStyle = floor(in.style + 0.001);
  let st = i32(baseStyle + 0.5);
  let isPontoon = st == 4;
  let isRoof = select((in.wallCoord.x < -0.5), (N.y > 0.5), isPontoon);
  let wallMode = max(0.0, in.style - baseStyle);
  let isRoadFace = !isPontoon && !isRoof && wallMode > 0.12 && wallMode < 0.30;
  let isOccludedFace = !isPontoon && !isRoof && wallMode >= 0.30;

  // 건축 아키타입(0~7) · 모서리 기둥(Corner Pier) · 설비층(Mechanical Floor) 판별 (WebGL 정합)
  let archH = bHash31(vec3<f32>(bSeed.x, bSeed.y, 13.7));
  var arch: i32 = 7;
  if (st == 0) {
    arch = select(6, 0, archH < 0.82);
  } else if (st == 1) {
    if (archH < 0.26) { arch = 1; }
    else if (archH < 0.50) { arch = 2; }
    else if (archH < 0.72) { arch = 3; }
    else if (archH < 0.88) { arch = 4; }
    else { arch = 5; }
  } else if (st == 2) {
    if (archH < 0.34) { arch = 3; }
    else if (archH < 0.60) { arch = 6; }
    else if (archH < 0.78) { arch = 2; }
    else { arch = 4; }
  }
  let wallTotalW = max(3.2, in.wallCoord.z * 3.2);
  var pierW: f32 = 0.0;
  if (in.wallCoord.z >= 2.6 && !isOccludedFace && arch != 1) {
    if (arch == 5) { pierW = select(1.35, 2.1, in.wallCoord.z >= 4.0); }
    else if (arch == 2) { pierW = select(0.0, 0.65, in.wallCoord.z >= 3.5); }
    else { pierW = select(0.95, 1.25, in.wallCoord.z >= 3.5); }
  }
  let inCornerPier = pierW > 0.05 && (in.wallCoord.x < pierW || in.wallCoord.x > wallTotalW - pierW);
  let mechRow = select(-1.0, floor(in.wallCoord.w * mix(0.56, 0.72, bHash31(vec3<f32>(bSeed.x, bSeed.y, 83.1)))), in.wallCoord.w >= 14.0 && st != 3);
  let curWallRow = floor(max(0.0, in.wallCoord.y) / 3.2);
  let inMechFloor = mechRow > 0.5 && abs(curWallRow - mechRow) < 0.5;

  // 아키타입별 기본 외벽 알베도 및 유리 반사 강도
  var wallCol: vec3<f32>;
  var glassReflect = 0.52;
  if (arch == 0) {
    wallCol = select(
      mix(vec3<f32>(0.34, 0.35, 0.37), vec3<f32>(0.42, 0.43, 0.44), h1),
      mix(vec3<f32>(0.42, 0.405, 0.38), vec3<f32>(0.50, 0.48, 0.445), h1),
      h0 < 0.58,
    );
    glassReflect = 0.54;
  } else if (arch == 1) {
    wallCol = mix(vec3<f32>(0.085, 0.105, 0.140), vec3<f32>(0.105, 0.118, 0.135), h1) * (0.90 + 0.20 * h0);
    glassReflect = 0.94;
  } else if (arch == 2) {
    wallCol = mix(vec3<f32>(0.305, 0.340, 0.350), vec3<f32>(0.380, 0.395, 0.395), h1) * (0.92 + 0.16 * h0);
    glassReflect = 0.90;
  } else if (arch == 3) {
    wallCol = mix(vec3<f32>(0.465, 0.430, 0.375), vec3<f32>(0.540, 0.510, 0.460), h1) * (0.92 + 0.16 * h0);
    glassReflect = 0.62;
  } else if (arch == 4) {
    wallCol = mix(vec3<f32>(0.385, 0.395, 0.408), vec3<f32>(0.465, 0.455, 0.438), h1) * (0.92 + 0.16 * h0);
    glassReflect = 0.80;
  } else if (arch == 5) {
    let pierStone = mix(vec3<f32>(0.450, 0.415, 0.365), vec3<f32>(0.390, 0.398, 0.408), h1) * (0.92 + 0.16 * h0);
    let coreFrame = vec3<f32>(0.120, 0.142, 0.165) * (0.90 + 0.20 * h0);
    wallCol = select(coreFrame, pierStone, inCornerPier);
    glassReflect = 0.88;
  } else if (arch == 6) {
    wallCol = mix(vec3<f32>(0.375, 0.220, 0.168), vec3<f32>(0.335, 0.248, 0.195), h1) * (0.90 + 0.20 * h0);
    glassReflect = 0.56;
  } else {
    wallCol = mix(vec3<f32>(0.25, 0.26, 0.28), vec3<f32>(0.32, 0.33, 0.34), h0);
    glassReflect = 0.36;
  }
  if (isRoadFace) {
    glassReflect = max(glassReflect, 0.82);
  } else if (isOccludedFace) {
    wallCol = mix(wallCol, vec3<f32>(0.28, 0.282, 0.288), 0.50);
    glassReflect = min(glassReflect, 0.22);
  }
  // 고층 타워 설비층 어두운 수평 루버 띠
  if (!isPontoon && !isRoof && inMechFloor) {
    let lVis = 1.0 - smoothstep(220.0, 620.0, distM);
    let lSlat = 0.84 + 0.16 * sin(max(0.0, in.wallCoord.y) * 22.0) * lVis;
    wallCol = mix(wallCol, vec3<f32>(0.092, 0.098, 0.112) * lSlat, 0.86);
  }
  // 도로면·상가 저층 1~2층 경계 간판/파사드 프리즈 띠
  if (!isPontoon && !isRoof && !isOccludedFace && !inCornerPier && (st == 1 || st == 2 || isRoadFace)) {
    let signPick = bHash31(vec3<f32>(bSeed.x, bSeed.y, 91.3));
    let wyF = max(0.0, in.wallCoord.y);
    if (signPick < 0.58 && wyF > 2.82 && wyF < 3.48) {
      let bandM = smoothstep(2.82, 2.92, wyF) * (1.0 - smoothstep(3.38, 3.48, wyF)) * (1.0 - smoothstep(450.0, 1250.0, distM));
      let bayId = floor(max(0.0, in.wallCoord.x) / 4.2);
      let bayH = bHash31(vec3<f32>(bSeed.x, bSeed.y, bayId + 101.7));
      var fasciaCol = vec3<f32>(0.33, 0.32, 0.30);
      if (bayH < 0.32) { fasciaCol = vec3<f32>(0.095, 0.120, 0.158); }
      else if (bayH < 0.62) { fasciaCol = vec3<f32>(0.170, 0.148, 0.128); }
      else if (bayH < 0.82) { fasciaCol = vec3<f32>(0.220, 0.118, 0.112); }
      wallCol = mix(wallCol, fasciaCol, bandM * 0.72);
    }
  }

  var albedo = wallCol;
  if (isPontoon) {
    if (in.wallCoord.z < -5.5) {
      let wetBand = 1.0 - smoothstep(-0.35, 0.28, in.wallCoord.y);
      albedo = mix(vec3<f32>(0.095, 0.102, 0.112), vec3<f32>(0.052, 0.058, 0.066), wetBand);
      if (N.y < -0.5) {
        albedo *= 0.55;
      }
    } else {
      let rimW = clamp(in.wallCoord.x, 0.0, 1.0);
      var deckBase = mix(vec3<f32>(0.265, 0.262, 0.252), vec3<f32>(0.325, 0.322, 0.312), rimW);
      if (N.y > 0.5) {
        let jCell = abs(fract(in.worldPos.xz / 4.0 + vec2<f32>(0.5)) - vec2<f32>(0.5)) * 4.0;
        let jSeam = (1.0 - smoothstep(0.03, 0.09, min(jCell.x, jCell.y))) * (1.0 - smoothstep(220.0, 620.0, distM));
        deckBase *= 1.0 - 0.14 * jSeam * (1.0 - rimW);
      } else {
        deckBase *= 0.86;
      }
      albedo = deckBase;
    }
  } else if (isRoof) {
    if (N.y < 0.0) {
      // 처마 밑면(soffit) 어두운 콘크리트
      albedo = vec3<f32>(0.110, 0.114, 0.122) * (0.94 + 0.12 * h0);
    } else {
      let rr = bldExtra.roofRegion;
      let isSloped = step(N.y, 0.99);
      let bRoofPick = bHash21(bSeed + vec2<f32>(43.7, 29.1));
      let bRoofSub = bHash21(bSeed + vec2<f32>(61.3, 19.7));
      let rPos = in.worldPos.xz - in.groundPos;
      let distFadeR = 1.0 - smoothstep(950.0, 2400.0, effDistM);
      let rDetFade = (1.0 - smoothstep(260.0, 720.0, effDistM)) * (1.0 - smoothstep(0.16, 0.62, roofPixM));
      let isLowResOrCom = (st == 0 || st == 2) && in.localY < 22.0;

      // ① 권역별 평지붕 기본 색감 (한국 중저층 녹색·회색 우레탄 / 고층·오피스 밝은 콘크리트·자갈)
      var krFlat: vec3<f32>;
      if (isLowResOrCom) {
        if (bRoofPick < 0.40) {
          krFlat = mix(vec3<f32>(0.110, 0.188, 0.140), vec3<f32>(0.132, 0.210, 0.158), h1);
        } else if (bRoofPick < 0.84) {
          krFlat = mix(vec3<f32>(0.210, 0.212, 0.214), vec3<f32>(0.264, 0.258, 0.248), h1);
        } else {
          krFlat = vec3<f32>(0.228, 0.160, 0.142);
        }
      } else if (st == 1) {
        krFlat = select(
          mix(vec3<f32>(0.166, 0.174, 0.188), vec3<f32>(0.198, 0.202, 0.208), h1),
          mix(vec3<f32>(0.218, 0.224, 0.232), vec3<f32>(0.282, 0.276, 0.266), h1),
          bRoofPick < 0.65,
        );
      } else if (st == 0 || st == 2) {
        krFlat = select(
          mix(vec3<f32>(0.214, 0.216, 0.218), vec3<f32>(0.278, 0.268, 0.252), h1),
          vec3<f32>(0.118, 0.192, 0.146),
          bRoofPick < 0.12,
        );
      } else {
        krFlat = mix(vec3<f32>(0.180, 0.192, 0.210), vec3<f32>(0.212, 0.220, 0.230), h1);
      }
      var jpFlat: vec3<f32>;
      if (st == 0 || st == 1) {
        jpFlat = mix(vec3<f32>(0.172, 0.180, 0.192), vec3<f32>(0.156, 0.178, 0.170), step(0.76, bRoofPick) * 0.85);
      } else if (st == 2) {
        jpFlat = mix(vec3<f32>(0.180, 0.186, 0.194), vec3<f32>(0.164, 0.170, 0.176), h1);
      } else {
        jpFlat = vec3<f32>(0.158, 0.170, 0.184);
      }
      let euFlat = mix(vec3<f32>(0.160, 0.156, 0.152), vec3<f32>(0.170, 0.176, 0.186), bRoofPick);
      let naFlat = select(
        mix(vec3<f32>(0.138, 0.142, 0.148), vec3<f32>(0.168, 0.164, 0.158), h1),
        mix(vec3<f32>(0.140, 0.144, 0.150), vec3<f32>(0.214, 0.220, 0.228), step(0.55, bRoofPick)),
        st == 1 || st == 3,
      );
      let flatRoofTone = krFlat * rr.x + jpFlat * rr.y + euFlat * rr.z + naFlat * rr.w;

      // ② 권역별 경사지붕 기본 색감 (한국 슬레이트·적갈·청강판 / 일본 이부시 기와 / 유럽 테라코타 / 북미 슁글)
      var krSlope: vec3<f32>;
      if (st == 3) {
        krSlope = mix(vec3<f32>(0.120, 0.162, 0.204), vec3<f32>(0.118, 0.168, 0.140), h1);
      } else if (bRoofPick < 0.42) {
        krSlope = mix(vec3<f32>(0.138, 0.146, 0.162), vec3<f32>(0.162, 0.168, 0.178), h1);
      } else if (bRoofPick < 0.76) {
        krSlope = mix(vec3<f32>(0.230, 0.138, 0.110), vec3<f32>(0.200, 0.128, 0.106), h1);
      } else {
        krSlope = mix(vec3<f32>(0.118, 0.160, 0.198), vec3<f32>(0.118, 0.168, 0.142), h1);
      }
      var jpSlope: vec3<f32>;
      if (bRoofPick < 0.62) {
        jpSlope = mix(vec3<f32>(0.124, 0.134, 0.154), vec3<f32>(0.148, 0.156, 0.170), h1);
      } else if (bRoofPick < 0.84) {
        jpSlope = mix(vec3<f32>(0.108, 0.112, 0.120), vec3<f32>(0.130, 0.134, 0.142), h1);
      } else {
        jpSlope = mix(vec3<f32>(0.208, 0.146, 0.112), vec3<f32>(0.186, 0.150, 0.124), h1);
      }
      let euSlope = select(
        mix(vec3<f32>(0.132, 0.140, 0.156), vec3<f32>(0.160, 0.164, 0.176), h1),
        mix(vec3<f32>(0.264, 0.142, 0.102), vec3<f32>(0.224, 0.128, 0.098), h1),
        bRoofPick < 0.68,
      );
      let naSlope = select(
        mix(vec3<f32>(0.178, 0.156, 0.138), vec3<f32>(0.162, 0.146, 0.132), h1),
        mix(vec3<f32>(0.126, 0.132, 0.140), vec3<f32>(0.156, 0.162, 0.170), h1),
        bRoofPick < 0.55,
      );
      let slopedRoofTone = krSlope * rr.x + jpSlope * rr.y + euSlope * rr.z + naSlope * rr.w;

      var roofAlb = mix(flatRoofTone, slopedRoofTone, isSloped) * (0.93 + 0.14 * h0);
      var roofSolarMask = 0.0;

      if (isSloped > 0.5) {
        let slopeDir = normalize(N.xz + vec2<f32>(1e-5, 1e-5));
        let ridgeDir = vec2<f32>(-slopeDir.y, slopeDir.x);
        let uAlong = dot(rPos, ridgeDir);
        let vSlope = dot(rPos, slopeDir) / max(0.35, N.y);

        let useMetal = select(rr.x * step(0.76, bRoofPick), 1.0, st == 3);
        let useTile = (1.0 - clamp(useMetal, 0.0, 1.0)) * clamp(rr.y * 0.90 + rr.z * 0.72 + rr.x * 0.38, 0.0, 1.0);
        if (rDetFade > 0.005) {
          if (useMetal > 0.5) {
            let seamP = abs(fract(uAlong / 0.58 + 0.5) - 0.5) * 0.58;
            let seamLine = 1.0 - smoothstep(0.025, max(0.045, roofPixM * 0.65), seamP);
            let panelTone = (bHash31(vec3<f32>(floor(uAlong / 0.58), bSeed.x, bSeed.y)) - 0.5) * 0.07;
            roofAlb *= 1.0 + (panelTone - seamLine * 0.18) * rDetFade;
          } else if (bRoofSub < useTile) {
            let courseIdx = floor(vSlope / 0.38);
            let courseF = fract(vSlope / 0.38);
            let lipShade = (1.0 - smoothstep(0.0, max(0.14, roofPixM / 0.38), courseF)) * 0.22;
            let courseGrad = (courseF - 0.5) * 0.08;
            let flute = cos(uAlong * 19.63495) * 0.075 * (1.0 - smoothstep(0.10, 0.28, roofPixM));
            let tileVar = (bHash31(vec3<f32>(floor(uAlong / 0.32), courseIdx, seedVal)) - 0.5) * 0.09;
            roofAlb *= 1.0 + (courseGrad + flute + tileVar - lipShade) * rDetFade;
          } else {
            let rowIdx = floor(vSlope / 0.30);
            let rowF = fract(vSlope / 0.30);
            let tabU = uAlong / 0.52 + (rowIdx - 2.0 * floor(rowIdx * 0.5)) * 0.5;
            let tabF = fract(tabU);
            let rowSeam = (1.0 - smoothstep(0.0, max(0.14, roofPixM / 0.30), rowF)) * 0.20;
            let tabSeam = (1.0 - smoothstep(0.0, max(0.08, roofPixM / 0.52), min(tabF, 1.0 - tabF))) * 0.10;
            let tabVar = (bHash31(vec3<f32>(floor(tabU), rowIdx, seedVal + 5.3)) - 0.5) * 0.11;
            roofAlb *= 1.0 + (tabVar - rowSeam - tabSeam) * rDetFade;
          }
        }
        let slopeWeath = sin(uAlong * 0.37 + seedVal) * cos(vSlope * 0.41 + seedVal * 0.7) * 0.045;
        roofAlb *= 1.0 + slopeWeath * distFadeR;
      } else {
        let rAng = floor(bRoofSub * 4.0) * 0.392699;
        let rc = cos(rAng);
        let rs = sin(rAng);
        let rp = vec2<f32>(rc * rPos.x - rs * rPos.y, rs * rPos.x + rc * rPos.y);

        if (rDetFade > 0.005) {
          if (st == 3) {
            let rib = cos(rp.x * 10.47198) * 0.055 * (1.0 - smoothstep(0.14, 0.42, roofPixM));
            let jointY = 1.0 - smoothstep(0.03, max(0.06, roofPixM * 0.7), abs(fract(rp.y / 4.2 + 0.5) - 0.5) * 4.2);
            roofAlb *= 1.0 + (rib - jointY * 0.14) * rDetFade;
          } else {
            let gCell = abs(fract(rp / 3.8 + vec2<f32>(0.5)) - vec2<f32>(0.5)) * 3.8;
            let gSeam = 1.0 - smoothstep(0.035, max(0.065, roofPixM * 0.75), min(gCell.x, gCell.y));
            let slabCell = floor(rp / 3.8);
            let slabVar = (bHash31(vec3<f32>(slabCell.x, slabCell.y, seedVal + 11.1)) - 0.5) * 0.055;
            roofAlb *= 1.0 + (slabVar - gSeam * 0.11) * rDetFade;
          }

          // 옥상 태양광 패널 어레이 (중·저층 평지붕의 ~26%, 건물 중심부 영역)
          if (bRoofSub < 0.26 && st != 3 && in.localY >= 6.5) {
            let patchMask = (1.0 - smoothstep(4.2, 4.7, abs(rp.x))) * (1.0 - smoothstep(3.0, 3.5, abs(rp.y)));
            if (patchMask > 0.01) {
              let sp = fract(rp / vec2<f32>(1.65, 1.35));
              let rowBand = step(0.22, sp.y);
              let frameX = 1.0 - smoothstep(0.025, max(0.05, roofPixM / 1.65), min(sp.x, 1.0 - sp.x));
              let frameY = 1.0 - smoothstep(0.030, max(0.06, roofPixM / 1.35), min(abs(sp.y - 0.22), 1.0 - sp.y));
              let frameLine = max(frameX, frameY) * rowBand;
              let pvCol = mix(vec3<f32>(0.038, 0.058, 0.094), vec3<f32>(0.210, 0.220, 0.234), frameLine * 0.80);
              roofSolarMask = patchMask * rowBand * rDetFade;
              roofAlb = mix(roofAlb, pvCol, roofSolarMask * 0.92);
            }
          }
        }
        let grime = sin(rp.x * 0.29 + seedVal) * sin(rp.y * 0.31 - seedVal * 1.3) * 0.05;
        roofAlb *= 1.0 + grime * distFadeR * (1.0 - roofSolarMask);
      }
      albedo = roofAlb;
    }
  }
  var emission = vec3<f32>(0.0);
  var glassMask = 0.0;
  var glassTiltRad = 0.0;
  var revealDarken = 1.0;

  // 근·중거리 창문 내부 + 유리 반사 디테일 (기단 y < 0 구간은 무지 콘크리트 벽으로 처리)
  if (!isPontoon && !isRoof && in.localY < 0.05) {
    let plinthW = 1.0 - smoothstep(-0.25, 0.05, in.localY);
    albedo = mix(albedo, vec3<f32>(0.16, 0.16, 0.165), plinthW);
  }
  if (!isPontoon && !isRoof && in.localY >= 0.0 && in.wallCoord.z > 0.5 && in.wallCoord.w > 0.5) {
    let fadeEnd = select(1350.0, 1850.0, highQ);
    let distFade = 1.0 - smoothstep(fadeEnd * 0.48, fadeEnd, effDistM);
    if (distFade > 0.01) {
      let winCellM = 3.2;
      let cellU = in.wallCoord.x / winCellM;
      let cellV = in.wallCoord.y / winCellM;
      if (cellV >= 0.12) {
        let rows = max(1.0, in.wallCoord.w);
        let colIdx = floor(cellU);
        let rowIdx = floor(cellV);
        let fU = fract(cellU);
        let fV = fract(cellV);

        // 층간 슬래브 라인
        if (st == 0 || st == 2) {
          let slab = 1.0 - smoothstep(0.0, 0.032, fV);
          albedo *= (1.0 - 0.18 * slab * distFade);
        }

        if (rowIdx < rows && !inCornerPier && !inMechFloor) {
          // 아키타입별 창문 자리(xLo, xHi, yLo, yHi)
          let isCurtainArch = arch == 1 || arch == 2 || arch == 5;
          var rect: vec4<f32>;
          if (rowIdx < 0.5 && !isOccludedFace && (st == 1 || st == 2 || isRoadFace)) {
            rect = vec4<f32>(0.05, 0.95, 0.06, 0.84);
          } else if (arch == 1) {
            rect = vec4<f32>(0.025, 0.975, 0.09 + 0.06 * h2, 0.985);
          } else if (arch == 2) {
            rect = vec4<f32>(0.02, 0.98, 0.25 + 0.05 * h2, 0.92);
          } else if (arch == 3) {
            let px = mix(0.16, 0.24, h1);
            rect = vec4<f32>(px, 1.0 - px, 0.22, 0.81);
          } else if (arch == 4) {
            rect = vec4<f32>(0.0, 1.0, 0.28 + 0.05 * h2, 0.82);
          } else if (arch == 5) {
            rect = vec4<f32>(0.02, 0.98, 0.14 + 0.06 * h2, 0.96);
          } else if (arch == 6) {
            let px = mix(0.16, 0.25, h1);
            rect = vec4<f32>(px, 1.0 - px, 0.24, 0.79);
          } else {
            let padXBase = mix(0.10, 0.22, h1);
            let padYBase = mix(0.18, 0.28, h2);
            let padX = select(padXBase, max(padXBase, 0.28), isOccludedFace);
            let padY = select(padYBase, max(padYBase, 0.30), isOccludedFace);
            rect = vec4<f32>(padX, 1.0 - padX, padY, 1.0 - padY * 0.72);
          }

          // 벽 좌표계 시선으로 창틀 움푹 들어간 깊이(Reveal) 계산
          let nXZ = normalize(N.xz + vec2<f32>(1e-6, 0.0));
          let tXZ = vec2<f32>(-nXZ.y, nXZ.x);
          let wallRay = vec3<f32>(dot(rd.xz, tXZ), rd.y, max(0.14, -dot(rd.xz, nXZ)));
          let recessM = select(select(0.18, 0.28, arch == 3 || arch == 6), 0.05, isCurtainArch);
          let fp = vec2<f32>(fU, fV) + (wallRay.xy / wallRay.z) * (recessM / winCellM);

          let inOuter = step(rect.x, fU) * step(fU, rect.y) * step(rect.z, fV) * step(fV, rect.w);
          let inInner = step(rect.x, fp.x) * step(fp.x, rect.y) * step(rect.z, fp.y) * step(fp.y, rect.w) * inOuter;
          let revealW = max(inOuter - inInner, 0.0);

          // 창틀(Frame) & 중앙 멀리언
          let fw = select(0.022, 0.011, isCurtainArch);
          var pane = step(rect.x + fw, fp.x) * step(fp.x, rect.y - fw) * step(rect.z + fw, fp.y) * step(fp.y, rect.w - fw) * inInner;
          if (h3 > 0.35) {
            let midX = 0.5 * (rect.x + rect.y);
            let mW = select(0.016, 0.010, isCurtainArch);
            pane *= step(mW, abs(fp.x - midX));
          }
          let frameW = max(inInner - pane, 0.0);

          // 창턱(Reveal) & 창틀 음영 적용
          let isSill = step(fp.y, rect.z);
          albedo = mix(albedo, albedo * select(0.54, 1.08, isSill > 0.5), revealW * distFade);
          revealDarken = mix(1.0, select(0.45, 1.0, isSill > 0.5), revealW * distFade);
          var frameCol = select(vec3<f32>(0.095, 0.098, 0.105), vec3<f32>(0.055, 0.062, 0.075), isCurtainArch);
          if (arch == 1) { frameCol = vec3<f32>(0.040, 0.048, 0.064); }
          else if (arch == 2) { frameCol = vec3<f32>(0.21, 0.23, 0.235); }
          albedo = mix(albedo, frameCol, frameW * distFade);

          if (pane > 0.5) {
            let winId = vec3<f32>(colIdx + bSeed.x * 0.37, rowIdx + bSeed.y * 0.41, h0 * 19.0);
            let room = wgRoomInterior(fp, wallRay, rect, winId, winCellM, isCurtainArch || arch == 4);

            // 유리 너머 방 내부 반사율 + 아키타입별 유리 틴트(네이비 / 에메랄드·청록 / 블루그레이 / 깊은 석재창)
            var interiorAlb = room.rgb * mix(0.72, 1.0, 1.0 - smoothstep(250.0, 900.0, distM));
            if (arch == 1) {
              interiorAlb = mix(interiorAlb * 0.55, vec3<f32>(0.036, 0.064, 0.112), 0.62);
            } else if (arch == 2) {
              interiorAlb = mix(interiorAlb * 0.65, vec3<f32>(0.052, 0.178, 0.158), 0.60);
            } else if (arch == 4 || arch == 5) {
              let ribTint = select(vec3<f32>(0.084, 0.080, 0.072), vec3<f32>(0.058, 0.092, 0.124), h3 < 0.55);
              interiorAlb = mix(interiorAlb * 0.65, ribTint, 0.52);
            } else if (arch == 3 || arch == 6) {
              interiorAlb = mix(interiorAlb * 0.62, vec3<f32>(0.042, 0.052, 0.068), 0.45);
            }
            albedo = mix(albedo, interiorAlb, distFade);
            glassMask = distFade;

            // 창문마다 ±1.4° 미세 기울기 (해질녘 몇 장만 번쩍이는 실제 파사드 반사)
            let tiltRnd = bHash31(winId + vec3<f32>(41.0, 23.0, 7.0)) - 0.5;
            glassTiltRad = tiltRnd * 0.048 * (1.0 - smoothstep(350.0, 950.0, distM));

            // 야간 실내등 발광 (방 내부 시차 room.y를 곱해 천장등·벽·블라인드가 그대로 읽힘)
            let roomCol = floor((colIdx + floor(h2 * 3.0)) * 0.5);
            let winRnd = bHash31(winId);
            let roomRnd = bHash31(vec3<f32>(roomCol + bSeed.x * 0.23, rowIdx + bSeed.y * 0.53, h1 * 13.0));
            let combinedRnd = mix(winRnd, roomRnd, 0.55);

            let floorNorm = rowIdx / max(rows, 1.0);
            let floorBias = mix(0.85, 1.15, select(1.0 - floorNorm, floorNorm, h3 > 0.5));
            let faceRateMul = select(select(1.0, 1.25, isRoadFace), 0.35, isOccludedFace);
            let bRate = clamp(world.building.x * faceRateMul * mix(0.55, 1.45, h1) * floorBias, 0.0, 0.95);
            let isLit = step(1.0 - bRate, combinedRnd);

            let glow = world.building.y;
            if (isLit > 0.5 && glow > 0.002) {
              let bTempBias = (h2 - 0.5) * 0.36 + select(0.0, 0.22, st == 1);
              let tempBase = bHash31(vec3<f32>(colIdx + 13.0, rowIdx + 7.0, bSeed.x * 0.11 + bSeed.y * 0.17));
              let tempRnd = clamp(tempBase * 0.74 + 0.13 + bTempBias, 0.0, 1.0);
              let warmCol = vec3<f32>(1.0, 0.70, 0.34);
              let neutralCol = vec3<f32>(1.0, 0.89, 0.68);
              let coolCol = vec3<f32>(0.82, 0.90, 1.0);
              var litCol = mix(warmCol, neutralCol, smoothstep(0.0, 0.58, tempRnd));
              litCol = mix(litCol, coolCol, smoothstep(0.62, 1.0, tempRnd));
              let interiorGrad = 0.80 + 0.28 * clamp((fp.y - rect.z) / max(0.05, rect.w - rect.z), 0.0, 1.0);
              let brightVar = mix(0.48, 1.32, winRnd * 0.65 + roomRnd * 0.35);
              emission = litCol * glow * brightVar * interiorGrad * room.a * 0.014 * distFade;
            } else {
              // 낮 실내 백열등: 해 뜨고 약 1시간 뒤(태양 고도 7.5°→14°)부터 일부 창문에 은은한 따뜻한 실내빛 추가
              let dayLampOn = smoothstep(0.13, 0.24, sunDir.y);
              if (dayLampOn > 0.001 && distM < 1100.0) {
                let dayLitRate = select(0.32, 0.46, isCurtainArch);
                let dayRnd = bHash31(winId + vec3<f32>(17.0, 9.0, 31.7));
                if (dayRnd >= 1.0 - dayLitRate) {
                  let dayFade = (1.0 - smoothstep(320.0, 1100.0, distM)) * dayLampOn * distFade;
                  let toneMix = bHash31(winId + vec3<f32>(3.0, 11.0, 53.1));
                  let dayLampCol = mix(vec3<f32>(0.46, 0.29, 0.12), vec3<f32>(0.38, 0.30, 0.18), toneMix);
                  albedo += dayLampCol * dayFade * (0.55 + 0.45 * room.a);
                  emission = max(emission, vec3<f32>(1.0, 0.78, 0.48) * dayFade * (0.0016 + 0.0012 * room.a));
                }
              }
            }
          }
        }
      }
    }

    // 중·원거리(0.65~30.5 km) 3D 초고층 안티앨리어싱 수평 층띠 + 상단 크라운 발광 (wgRoomInterior/유리반사 생략)
    let farWinW = (1.0 - distFade) * (1.0 - smoothstep(22000.0, 30500.0, distM));
    let farGlow = world.building.y;
    let farRate = world.building.x;
    if (farWinW > 0.005 && farGlow > 0.001 && farRate > 0.005) {
      let wallTotalH = max(3.2, in.wallCoord.w * 3.2);
      if (in.wallCoord.y >= 0.38 && in.wallCoord.y < wallTotalH) {
        let pxVm = max(wallFw.y, 0.5);
        let pxUm = max(wallFw.x, 0.5);
        let dKm = distM * 0.001;
        let hazeExtEst = world.haze.y + world.haze.x;
        let hazeSoft = clamp(1.0 - exp(-hazeExtEst * dKm * 0.45), 0.0, 0.85);

        let bandLog = clamp(log2(max(1.0, pxVm * 0.65)), 0.0, 4.0);
        let bandLo = floor(bandLog);
        let bandFr = fract(bandLog);
        let bandH0 = 3.2 * exp2(bandLo);
        let bandH1 = bandH0 * 2.0;

        let bRate = clamp(farRate * mix(0.55, 1.45, h1) * select(1.0, 0.18, st == 3), 0.0, 0.95);

        let idx0 = floor(in.wallCoord.y / bandH0);
        let fy0 = fract(in.wallCoord.y / bandH0);
        var prof0 = smoothstep(0.08, 0.28, fy0) * (1.0 - smoothstep(0.72, 0.92, fy0));
        prof0 = mix(prof0, 0.64, max(smoothstep(0.35, 0.85, pxVm / bandH0), hazeSoft * 0.65));
        let rnd0 = bHash31(vec3<f32>(idx0 + 3.0, bSeed.x + bandLo * 13.7, bSeed.y * 0.37 + 7.0));
        let occ0 = clamp(bRate * (0.45 + 1.10 * rnd0), 0.0, 1.0);

        let idx1 = floor(in.wallCoord.y / bandH1);
        let fy1 = fract(in.wallCoord.y / bandH1);
        var prof1 = smoothstep(0.08, 0.28, fy1) * (1.0 - smoothstep(0.72, 0.92, fy1));
        prof1 = mix(prof1, 0.64, max(smoothstep(0.35, 0.85, pxVm / bandH1), hazeSoft * 0.65));
        let rnd1 = bHash31(vec3<f32>(idx1 + 3.0, bSeed.x + (bandLo + 1.0) * 13.7, bSeed.y * 0.37 + 7.0));
        let occ1 = clamp(bRate * (0.45 + 1.10 * rnd1), 0.0, 1.0);

        let uSpan = in.wallCoord.x / max(14.0, pxUm * 2.4);
        let uC0 = floor(uSpan);
        let hVar0 = bHash31(vec3<f32>(uC0 + 1.0, idx0 + 5.0, bSeed.x * 0.13 + bSeed.y * 0.19));
        let hVar1 = bHash31(vec3<f32>(uC0 + 2.0, idx0 + 5.0, bSeed.x * 0.13 + bSeed.y * 0.19));
        let horizMod = mix(0.65, 1.35, mix(hVar0, hVar1, smoothstep(0.0, 1.0, fract(uSpan))));

        let bandFill = mix(occ0 * prof0, occ1 * prof1, bandFr) * 0.82 * horizMod;
        let bTempBias = (h2 - 0.5) * 0.36 + select(0.0, 0.22, st == 1);
        let tBase = mix(
          bHash31(vec3<f32>(idx0 + 13.0, bSeed.x * 0.11, bSeed.y * 0.17 + 5.0)),
          bHash31(vec3<f32>(idx1 + 13.0, bSeed.x * 0.11, bSeed.y * 0.17 + 11.0)),
          bandFr,
        );
        let tempRnd = clamp(tBase * 0.70 + 0.15 + bTempBias, 0.0, 1.0);
        let warmCol = vec3<f32>(1.0, 0.70, 0.34);
        let neutralCol = vec3<f32>(1.0, 0.89, 0.68);
        let coolCol = vec3<f32>(0.82, 0.90, 1.0);
        var farCol = mix(warmCol, neutralCol, smoothstep(0.0, 0.58, tempRnd));
        farCol = mix(farCol, coolCol, smoothstep(0.62, 1.0, tempRnd));

        let contrastLum = 0.42 + 1.12 * smoothstep(0.0, 1.0, tempRnd) + 0.32 * smoothstep(0.85, 1.0, tempRnd);
        let distFalloff = 1.0 / pow(1.0 + dKm / 5.5, 0.60);
        var farEmit = farCol * bandFill * contrastLum;

        let tallMask = smoothstep(55.0, 110.0, wallTotalH);
        if (tallMask > 0.001) {
          let topBandH = max(4.5, pxVm * 1.4);
          let crownEnv = smoothstep(wallTotalH - topBandH, wallTotalH - topBandH * 0.15, in.wallCoord.y);
          let crownEnergy = pow(min(1.0, 5.0 / topBandH), 0.55);
          let crownAmt = tallMask * crownEnv * crownEnergy * smoothstep(0.08, 0.25, farRate) * 0.34 * mix(1.0, 0.55, hazeSoft);
          let crownTint = select(vec3<f32>(1.0, 0.88, 0.68), vec3<f32>(0.84, 0.92, 1.0), h3 > 0.45);
          farEmit += crownTint * crownAmt;
        }

        emission += farEmit * farGlow * farWinW * distFalloff * 0.015;
      }
    }
  }

  // Bruneton 직사 태양광 + 천공 반구 조도 + 지붕/외벽 AO 그라데이션 + 상부 한색/하부 난색 바운스 (WebGL 정합)
  let localH = max(in.worldPos.y - in.baseElevM + earthCurvatureDrop(in.worldPos.xz), 0.0);
  let nLit = wgBevelNormal(N, in.wallCoord, in.worldPos.xz, distM, isRoof, isPontoon);
  let sunUpGate = smoothstep(${SUN_UP[0].toFixed(2)}, ${SUN_UP[1].toFixed(2)}, sunDir.y);
  let ndotl = max(dot(nLit, sunDir), 0.0) * revealDarken;
  var terrainShadow: f32 = 1.0;
  if (sunUpGate > 0.001 && (ndotl > 0.001 || glassMask > 0.01)) {
    let surfaceElevM = in.baseElevM + localH;
    terrainShadow = sampleTerrainSunShadow(in.worldPos.xz, max(surfaceElevM, 0.0), sunDir, distM);
    if (terrainShadow > 0.001) {
      terrainShadow *= sampleBuildingSunShadow(in.worldPos.xz, surfaceElevM, sunDir, distM, bldExtra.shadowMeta);
    }
  }
  let directSun = localSunIrr * terrainShadow * ndotl * sunUpGate;
  let directFlat = mix(globalSunIrr, localSunIrr * terrainShadow, 0.65) * max(sunDir.y, 0.0) * sunUpGate;

  var diffuseIrr: vec3<f32>;
  if (isRoof) {
    let surfaceElevM = in.baseElevM + localH;
    let snowCover = bldExtra.climateSnow.x;
    let snowLineM = bldExtra.climateSnow.y;
    let snowBeltM = max(bldExtra.climateSnow.z, 20.0);
    let rainWet = bldExtra.climateSnow.w;
    let elevSnow = smoothstep(snowLineM - snowBeltM, snowLineM + snowBeltM, surfaceElevM);
    let rawRoofSnow = clamp(max(snowCover, elevSnow), 0.0, 0.95);
    if (rawRoofSnow > 0.005 && N.y > 0.35 && !isPontoon) {
      let sp = smoothstep(1.0 - rawRoofSnow * 1.15, 1.0 - rawRoofSnow * 0.45, h0 * 0.55 + h2 * 0.45);
      let roofSnow = rawRoofSnow * mix(sp, 1.0, smoothstep(0.45, 0.85, rawRoofSnow)) * smoothstep(0.35, 0.80, N.y);
      albedo = mix(albedo, vec3<f32>(0.44, 0.48, 0.54) * (0.94 + 0.12 * h1), roofSnow * 0.92);
    } else if (rainWet > 0.01) {
      albedo *= mix(1.0, 0.72, rainWet * smoothstep(0.35, 0.85, N.y));
    }
    let roofAo = 0.92 + 0.08 * smoothstep(0.0, 10.0, localH);
    let roofHemi = mix(0.46, 0.94 + 0.06 * max(N.y, 0.0), step(0.0, N.y));
    diffuseIrr = (directSun + light.skyIrr * roofHemi) * roofAo;
  } else {
    let wallY = max(in.wallCoord.y, 0.0);
    let contactAo = 0.58 + 0.42 * smoothstep(0.0, 2.2, wallY);
    let streetAo = 0.78 + 0.22 * smoothstep(0.0, 14.0, wallY);
    let groundAo = contactAo * streetAo;
    let wallTotalH = max(3.2, in.wallCoord.w * 3.2);
    let topEdgeDist = max(0.0, wallTotalH - wallY);
    let rimFade = select(0.0, 1.0 - smoothstep(950.0, 2000.0, distM), in.wallCoord.w > 0.5);
    let parapetRim = (1.0 - smoothstep(0.0, 0.55, topEdgeDist)) * rimFade;
    let corniceShadow = smoothstep(0.45, 0.78, topEdgeDist) * (1.0 - smoothstep(0.88, 1.75, topEdgeDist)) * rimFade;
    let verticalLift = 0.78 + 0.26 * smoothstep(0.0, min(30.0, wallTotalH), wallY);

    // 1층 하단 기단부(Plinth: 0~2.6 m) + 상단 수평 몰딩/줄눈 + 최하단 0~0.65 m 접지 다크닝
    if (!isPontoon) {
      let plinthFade = 1.0 - smoothstep(450.0, 1250.0, distM);
      let plinthH = select(2.6, 1.8, st == 3);
      if (wallY < plinthH + 0.30 && plinthFade > 0.005) {
        let inPlinth = 1.0 - smoothstep(plinthH - 0.14, plinthH + 0.04, wallY);
        let capLip = smoothstep(plinthH - 0.20, plinthH - 0.08, wallY) * (1.0 - smoothstep(plinthH - 0.04, plinthH + 0.08, wallY));
        let capGroove = smoothstep(plinthH - 0.34, plinthH - 0.22, wallY) * (1.0 - smoothstep(plinthH - 0.18, plinthH - 0.08, wallY));
        let stoneSeam = (1.0 - smoothstep(0.02, 0.08, abs(fract(in.wallCoord.x / 1.8 + 0.5) - 0.5) * 1.8)) * (1.0 - smoothstep(120.0, 320.0, distM));
        let plinthCol = vec3<f32>(0.155, 0.158, 0.165) * (0.90 + 0.18 * h0) * (1.0 - 0.16 * stoneSeam);
        let nonGlass = 1.0 - glassMask;
        albedo = mix(albedo, plinthCol, inPlinth * 0.72 * nonGlass * plinthFade);
        albedo *= 1.0 + (0.10 * capLip - 0.20 * capGroove) * nonGlass * plinthFade;
      }
      let baseContact = 1.0 - smoothstep(0.0, 0.65, wallY);
      albedo *= 1.0 - 0.34 * baseContact * (1.0 - glassMask * 0.6);
    }

    let sunH = select(vec2<f32>(1.0, 0.0), normalize(sunDir.xz), dot(sunDir.xz, sunDir.xz) > 1e-8);
    let nXZDir = select(vec2<f32>(1.0, 0.0), normalize(nLit.xz), dot(nLit.xz, nLit.xz) > 1e-8);
    let nXZRaw = select(vec2<f32>(1.0, 0.0), normalize(N.xz), dot(N.xz, N.xz) > 1e-8);
    let rawWallAz = ${S.wallAzBase.toFixed(2)} + ${S.wallAzSunAmp.toFixed(2)} * dot(nXZDir, sunH) + ${S.wallAzPerpAmp.toFixed(2)} * dot(nXZDir, vec2<f32>(-sunH.y, sunH.x));
    let wallAz = mix(1.0, rawWallAz, smoothstep(0.08, 0.72, cloudShadow));
    let canyonOpen = select(wgCanyonSkyOpen(in.worldPos.xz, localH, nXZRaw, distM, bldExtra.shadowMeta), 1.0, isPontoon);
    let bevelSkyLift = 1.0 + 0.24 * max(0.0, nLit.y);
    let hemi = clamp(0.66 * wallAz * verticalLift * bevelSkyLift * canyonOpen, 0.34, 1.14);

    let wallHFrac = clamp(wallY / 28.0, 0.0, 1.0);
    let coolSkyIrr = light.skyIrr * mix(vec3<f32>(1.0), vec3<f32>(0.90, 0.96, 1.08), wallHFrac);
    let warmBounceIrr = (light.skyIrr * ${S.wallWarmBounce.sky.toFixed(2)} + directFlat * ${S.wallWarmBounce.sun.toFixed(2)}) * vec3<f32>(1.16, 0.98, 0.78) * (1.0 - 0.45 * wallHFrac);
    let interRefl = (light.skyIrr * ${S.wallInterRefl.sky.toFixed(2)} + directFlat * ${S.wallInterRefl.sun.toFixed(3)}) * vec3<f32>(1.04, 1.0, 0.94);
    let backWrap = pow(clamp(dot(rd, sunDir), 0.0, 1.0), 3.0) * (0.28 + 0.72 * wallHFrac) * sunUpGate;
    let skyWrapIrr = light.skyIrr * (0.14 * backWrap);

    albedo *= (1.0 + 0.14 * parapetRim - 0.14 * corniceShadow);
    diffuseIrr = (directSun * clamp(verticalLift, 0.85, 1.08) + coolSkyIrr * hemi + (warmBounceIrr + interRefl) * mix(0.65, 1.0, canyonOpen) + skyWrapIrr) * groundAo;
  }

  var surfaceRad = albedo * diffuseIrr * (1.0 / PI) + emission;

  // 유리 프레넬 하늘 반사 + 태양 정반사 글린트 (구름/흐림/저고도 태양 시 과도한 거울 눈부심 억제)
  if (glassMask > 0.01) {
    let ct = cos(glassTiltRad);
    let stT = sin(glassTiltRad);
    let gN = normalize(vec3<f32>(N.x * ct - N.z * stT, N.y, N.x * stT + N.z * ct));
    let V = -rd;
    let ndotv = clamp(dot(gN, V), 0.0, 1.0);
    let fresnel = (0.045 + 0.955 * pow(1.0 - ndotv, 5.0)) * glassReflect;

    let clearSkyW = smoothstep(0.16, 0.92, globalCloudTrans);
    let fogReflDamp = exp(-max(world.haze.y, 0.0) * 0.45 - world.haze.x * 0.48);

    let R = reflect(rd, gN);
    let botR = atm.radiiAndMieG.x;
    let r0 = clampRadius(atm, botR + max(world.eye.w, 0.002));
    let muR = clampCosine(max(R.y, 0.015));
    let muS = clampCosine(sunDir.y);
    let nuR = clampCosine(dot(R, sunDir));
    let reflScat = sampleScattering3D(atm, scatteringTex, linearSamp, r0, muR, muS, nuR, false);
    let reflMie = sampleScattering3D(atm, singleMieTex, linearSamp, r0, muR, muS, nuR, false);
    let miePhRefl = min(miePhase(atm.radiiAndMieG.z, nuR), mix(0.45, 2.2, clearSkyW * fogReflDamp));
    var envRefl = (reflScat * rayleighPhase(nuR) + reflMie * miePhRefl) * atm.skyRadToLum.xyz;

    // 흐림·안개·저고도 태양 프레임에서는 부드러운 천공 확산 반사로 수렴시켜 평면적 과다 반사 방지
    let overcastRefl = light.skyIrr * vec3<f32>(0.76, 0.85, 0.98) * (0.28 / PI);
    let lowSunReflScale = mix(0.56, 0.84, smoothstep(0.0, 0.25, sunDir.y));
    envRefl = mix(overcastRefl, envRefl * lowSunReflScale, clearSkyW * fogReflDamp);

    // 아래 방향을 비추는 반사광은 건너편 도시/지면 톤으로 감쇠
    let downW = smoothstep(0.05, -0.25, R.y);
    let oppWallRad = vec3<f32>(0.11, 0.115, 0.125) * (light.skyIrr * 0.65 + globalSunIrr * 0.25) * (1.0 / PI);
    envRefl = mix(envRefl, oppWallRad, downW * 0.78);

    // 태양 원반 반사 번쩍임 (맑은 날 창문별 기울기 차이에 따라 맞는 창만 절제된 반짝임)
    let cosSunR = dot(R, sunDir);
    let ang2 = 2.0 * max(0.0, 1.0 - cosSunR);
    let sunGlint = localSunIrr * terrainShadow * (exp(-ang2 / 0.0022) * 0.20 + exp(-ang2 / 0.035) * 0.012)
      * smoothstep(-0.02, 0.06, sunDir.y) * smoothstep(0.0, 0.08, dot(gN, sunDir))
      * clearSkyW * fogReflDamp;

    let reflMix = clamp(fresnel * glassMask * mix(0.58, 0.80, clearSkyW), 0.0, 0.72);
    surfaceRad = mix(surfaceRad, envRefl + emission * 0.88, reflMix) + sunGlint * fresnel * glassMask;
  }

  let finalRad = applyAerialPerspective(surfaceRad, in.worldPos);
  return vec4<f32>(max(finalRad, vec3<f32>(0.0)), 1.0);
}
`;
