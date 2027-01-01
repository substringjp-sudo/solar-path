/**
 * 화면을 눌러 대상 고르기 (2026-11-19, docs/SANDBOX_MODE_PLAN.md 3.2) — 눈에서 누른 방향으로 쏜 시선이 **처음 닿는 지형이나 건물**.
 *
 * 순서: ① 지형에 닿는 거리를 구한다 ② 그보다 가까운 건물이 있으면 건물(벽·지붕) ③ 없으면 지형(먼 곳은 가까운 봉우리로 붙임).
 * 먼(400 m 밖) 대상은 손끝이 화면에서 몇 픽셀 어긋나도 잡히도록, 정확히 닿는 건물이 없을 때 누른 점 둘레 `tolDeg`
 * 안의 시선을 8방향 × 3겹으로 더 쏘아 가장 가까운 건물을 잡습니다(10 km 밖 탑은 폭이 화면에서 몇 픽셀뿐입니다).
 * 단 누른 곳이 400 m 안의 땅이면 이 여유를 쓰지 않습니다(발밑을 눌렀는데 먼 건물이 잡히면 안 됩니다).
 *
 * 건물을 잡으면 누른 자리(`hitPoint`)와 꼭대기(`topPoint`, 지붕 한가운데)를 둘 다 담고, 먼 건물(400 m 밖)은 꼭대기를 기본 대상 점으로 씁니다.
 * 지형을 잡을 때의 "먼 대상은 가까운 봉우리로 붙임"과 같은 규칙입니다.
 */
import {
  rayHitTerrain, climbToPeak, targetPointAt, apparentHeightDeg, groundXZ,
  type HeightSampler, type PickedTarget, type BuildingInfo, type PickedRidgePoint,
} from './demPick';
import { curvatureDropM } from '../earth';
import { rayHitBuildings, roofCenter, footprintDimsM, type BuildingPickIndex, type BuildingHit } from '../buildings/buildingPick';

const RAD = Math.PI / 180;
/** 이보다 먼 대상은 봉우리/꼭대기로 붙이고, 손끝 여유를 씁니다. */
export const FAR_PICK_M = 400;
/** 지형과 건물 닿는 거리가 이 안이면 건물이 앞에 있는 것으로 봅니다(DEM 칸 크기 몫). */
const TERRAIN_TIE_M = 12;

export interface PickArgs {
  sample: HeightSampler;
  eyeM: number;
  azDeg: number;
  elDeg: number;
  buildings?: BuildingPickIndex | null;
  /** 건물 색인 원점 대비 현재 눈의 지상 이동 오프셋(동, 남 m). 이동 후에도 건물 피킹·테두리가 어긋나지 않게 보정. */
  buildingEyeOffset?: { eastM: number; southM: number };
  /** 손끝 여유(°, 화면 픽셀 × 픽셀당 각). 0 이면 정확히 닿은 것만. */
  tolDeg?: number;
  /** true 면 400m 밖 지형도 봉우리로 스냅하지 않고 시선이 닿은 정확한 땅 좌표를 유지 (웹 우클릭 이동/프리뷰용). */
  exactGround?: boolean;
  toLatLon?: (eastM: number, southM: number) => { latitude: number; longitude: number } | null;
}

/** 정확히 닿는 건물이 없을 때, 누른 점 둘레의 시선에서 가장 가까운(누른 점에서 각이 가까운) 먼 건물. */
function fuzzyFarBuilding(a: PickArgs, idx: BuildingPickIndex): BuildingHit | null {
  const tol = a.tolDeg ?? 0;
  if (!(tol > 0)) return null;
  const cosEl = Math.max(0.2, Math.cos(a.elDeg * RAD));
  let best: BuildingHit | null = null;
  let bestR = Infinity;
  for (const f of [1 / 3, 2 / 3, 1]) {
    const r = f * tol;
    for (let k = 0; k < 8; k++) {
      const ph = k * 45 * RAD;
      const az = a.azDeg + (r * Math.cos(ph)) / cosEl;
      const el = a.elDeg + r * Math.sin(ph);
      const th = rayHitTerrain(a.sample, a.eyeM, az, el);
      const h = rayHitBuildings(idx, a.sample, a.eyeM, az, el, {
        maxDistM: th ? th.distM + TERRAIN_TIE_M : 40000,
        minDistM: FAR_PICK_M,
        eyeEastM: a.buildingEyeOffset?.eastM ?? 0,
        eyeSouthM: a.buildingEyeOffset?.southM ?? 0,
      });
      if (h && (r < bestR - 1e-9 || (Math.abs(r - bestR) <= 1e-9 && best && h.distM < best.distM))) { best = h; bestR = r; }
    }
  }
  return best;
}

function extractRingXZ(idx: BuildingPickIndex, bi: number, eyeE = 0, eyeS = 0): Array<readonly [number, number]> {
  const s = idx.ringStart[bi];
  const e = idx.ringStart[bi + 1];
  const out: Array<readonly [number, number]> = [];
  for (let i = s; i < e; i++) {
    out.push([idx.ring[i * 2] - eyeE, idx.ring[i * 2 + 1] - eyeS]);
  }
  return out;
}

/** 선택한 산·지형 지점을 중심으로 좌우 일정 방위 범위의 능선(국부 최고 앙각)을 추적합니다. */
function sampleLocalRidge(
  sample: HeightSampler,
  eyeM: number,
  az0: number,
  el0: number,
  distM: number,
  east0: number,
  south0: number,
  elev0: number,
): PickedRidgePoint[] {
  if (!(distM >= 20)) return [];
  const spanDeg = Math.max(2.6, Math.min(10.5, (Math.atan2(Math.max(110, distM * 0.14), distM) * 180) / Math.PI));
  const halfSteps = 18;
  const minR = Math.max(15, distM * 0.72);
  const maxR = distM * 1.28;
  const rSamples = 12;

  const nearFlatGround = distM <= FAR_PICK_M && el0 < -0.15;

  const sampleAtAz = (az: number, t: number): PickedRidgePoint | null => {
    let bestEl = -Infinity;
    let bestE = 0;
    let bestS = 0;
    let bestH = 0;
    if (nearFlatGround) {
      const [e, s] = groundXZ(az, distM);
      const h = sample(e, s);
      if (h != null) {
        bestEl = (Math.atan2(h - eyeM - curvatureDropM(distM), distM) * 180) / Math.PI;
        bestE = e;
        bestS = s;
        bestH = h;
      }
    } else {
      for (let ri = 0; ri <= rSamples; ri++) {
        const d = minR + ((maxR - minR) * ri) / rSamples;
        const [e, s] = groundXZ(az, d);
        const h = sample(e, s);
        if (h == null) continue;
        const el = (Math.atan2(h - eyeM - curvatureDropM(d), d) * 180) / Math.PI;
        if (el > bestEl) {
          bestEl = el;
          bestE = e;
          bestS = s;
          bestH = h;
        }
      }
    }
    if (!Number.isFinite(bestEl)) return null;
    return { azDeg: az, elDeg: bestEl, t, eastM: bestE, southM: bestS, elevM: bestH };
  };

  // 산 능선 추적 모드에서는 가운데 점(t=0)도 좌우와 같은 국부 최고 앙각으로 맞춰 V자 함몰을 방지
  const fallbackCenter: PickedRidgePoint = { azDeg: az0, elDeg: el0, t: 0, eastM: east0, southM: south0, elevM: elev0 };
  const center = nearFlatGround ? fallbackCenter : (sampleAtAz(az0, 0) ?? fallbackCenter);

  const traceSide = (dir: -1 | 1): PickedRidgePoint[] => {
    const pts: PickedRidgePoint[] = [];
    let prevEl = center.elDeg;
    for (let k = 1; k <= halfSteps; k++) {
      const t = k / halfSteps;
      const az = ((az0 + dir * t * spanDeg) % 360 + 360) % 360;
      const pt = sampleAtAz(az, t);
      if (!pt) break;
      // 인접 방위에서 급격히 다른 산/계곡으로 튀면 추적을 멈춰 자연스럽게 페이드 종료
      if (Math.abs(pt.elDeg - prevEl) > 2.8) break;
      prevEl = pt.elDeg;
      pts.push(pt);
    }
    return pts;
  };

  const left = traceSide(-1).reverse();
  const right = traceSide(1);
  return [...left, center, ...right];
}

function buildingTarget(a: PickArgs, idx: BuildingPickIndex, hit: BuildingHit): PickedTarget {
  const eyeE = a.buildingEyeOffset?.eastM ?? 0;
  const eyeS = a.buildingEyeOffset?.southM ?? 0;
  const hitPoint = targetPointAt(a.sample, a.eyeM, hit.eastM, hit.southM, hit.elevM, a.toLatLon);
  const rc = roofCenter(idx, hit.index);
  const topPoint = targetPointAt(a.sample, a.eyeM, rc.x - eyeE, rc.z - eyeS, hit.topElevM, a.toLatLon);
  const dims = footprintDimsM(idx, hit.index);
  const snapped = hit.distM > FAR_PICK_M;
  const info: BuildingInfo = {
    heightM: idx.topH[hit.index],
    baseElevM: hit.baseElevM,
    topElevM: hit.topElevM,
    longM: dims.longM,
    shortM: dims.shortM,
    ringXZ: extractRingXZ(idx, hit.index, eyeE, eyeS),
    angularHeightDeg: apparentHeightDeg(a.eyeM, topPoint.distM, hit.baseElevM, hit.topElevM),
    snapped,
    hitPoint,
    topPoint,
  };
  return { kind: 'building', ...(snapped ? topPoint : hitPoint), eyeElevM: a.eyeM, building: info };
}

/** 누른 방향(방위 azDeg, 앙각 elDeg)에서 처음 닿는 대상. 하늘·바다·자료 밖이면 null. */
export function pickTargetAt(a: PickArgs): PickedTarget | null {
  const { sample, eyeM, azDeg, elDeg } = a;
  const th = rayHitTerrain(sample, eyeM, azDeg, elDeg);
  const idx = a.buildings && a.buildings.count > 0 ? a.buildings : null;
  if (idx) {
    let bh = rayHitBuildings(idx, sample, eyeM, azDeg, elDeg, {
      maxDistM: th ? th.distM + TERRAIN_TIE_M : 40000,
      eyeEastM: a.buildingEyeOffset?.eastM ?? 0,
      eyeSouthM: a.buildingEyeOffset?.southM ?? 0,
    });
    if (!bh && (!th || th.distM > FAR_PICK_M)) bh = fuzzyFarBuilding(a, idx);
    if (bh) return buildingTarget(a, idx, bh);
  }
  if (!th) return null;
  let { eastM, southM, elevM } = th;
  // 먼 대상은 가까운 봉우리 꼭대기로 붙입니다(산을 눌렀는데 비탈 한가운데가 잡히지 않게). exactGround 또는 가까운 땅은 누른 자리 그대로.
  if (!a.exactGround && th.distM > FAR_PICK_M) {
    const pk = climbToPeak(sample, eastM, southM, { maxR: Math.min(250, th.distM * 0.05) });
    if (pk) { eastM = pk.eastM; southM = pk.southM; elevM = pk.elevM; }
  }
  const tp = targetPointAt(sample, eyeM, eastM, southM, elevM, a.toLatLon);
  const ridgePts = sampleLocalRidge(sample, eyeM, tp.azDeg, tp.elDeg, tp.distM, tp.eastM, tp.southM, tp.elevM);
  return { kind: 'terrain', ...tp, eyeElevM: eyeM, ridgePts };
}
