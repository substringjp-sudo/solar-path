/**
 * buriedBuildings.ts — 다른 건물 속에 완전히 파묻힌 지도 건물을 찾습니다(지도에 같은 건물이 두 번 등록된 경우 등).
 * 그리면 안 보이거나, 높이가 같으면 지붕 면이 겹쳐 얼룩집니다. C++ 짝: near_buildings_bake.h `dropBuried` — 고치면 함께.
 *
 * 뺌 = ① 중심과 모든 꼭짓점 · 변 가운데가 바깥 건물 안(경계에서 안쪽 건물 폭의 10 %, 최대 1 m 까지 봐줌) ② 지붕이 바깥 건물보다 높지 않고 밑도 더 낮지 않음.
 * 안 뺌 = 저층부 위로 솟은 타워 · 떠 있는 건물 밑의 건물 · 안뜰에 선 건물 · 오목한 자리를 메운 건물 · 뾰족지붕 처마 위로 나오는 건물.
 */
import { estimateBuildingHeightM, estimateBuildingMinHeightM, explicitRoofHint, parseLengthM, type OsmBuildingElement, type OsmBuildingPoint } from './buildingTiles';

const EDGE_TOL = 0.1, EDGE_TOL_MAX_M = 1, HEIGHT_TOL_M = 0.3, CELL_M = 64;

interface Pt { x: number; z: number }
interface Body { ring: Pt[]; holes: Pt[][]; cx: number; cz: number; x0: number; x1: number; z0: number; z1: number; area: number; top: number; bot: number; roof: number }

function inRing(x: number, z: number, r: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    if ((r[i].z > z) !== (r[j].z > z) && x < ((r[j].x - r[i].x) * (z - r[i].z)) / (r[j].z - r[i].z) + r[i].x) inside = !inside;
  }
  return inside;
}

function nearEdge(x: number, z: number, r: Pt[], tol: number): boolean {
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const dx = r[i].x - r[j].x, dz = r[i].z - r[j].z, L2 = dx * dx + dz * dz;
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((x - r[j].x) * dx + (z - r[j].z) * dz) / L2)) : 0;
    const ex = r[j].x + dx * t - x, ez = r[j].z + dz * t - z;
    if (ex * ex + ez * ez <= tol * tol) return true;
  }
  return false;
}

function buriedIn(a: Body, b: Body): boolean {
  const tol = Math.min(EDGE_TOL_MAX_M, EDGE_TOL * Math.sqrt(a.area));
  if (a.x0 < b.x0 - tol || a.x1 > b.x1 + tol || a.z0 < b.z0 - tol || a.z1 > b.z1 + tol) return false;
  // 지붕 높이가 적힌 뾰족지붕은 처마까지만 가려 줌. 거의 같은 발자국이면 같은 건물
  const twin = a.area >= b.area * 0.9, solid = twin ? b.top : b.top - b.roof;
  if (a.top > solid + HEIGHT_TOL_M || a.bot < b.bot - HEIGHT_TOL_M) return false;
  // ㄱ · ㅁ 자는 중심이 제 몸 밖일 수 있음 → 그때는 꼭짓점만으로
  if (inRing(a.cx, a.cz, a.ring) && !inRing(a.cx, a.cz, b.ring)) return false;
  if (!twin && b.holes.some((h) => inRing(a.cx, a.cz, h))) return false;
  const covered = (x: number, z: number) => inRing(x, z, b.ring) || nearEdge(x, z, b.ring, tol);
  for (let i = 0, j = a.ring.length - 1; i < a.ring.length; j = i++) {
    const p = a.ring[i], q = a.ring[j];
    if (!covered(p.x, p.z) || !covered((p.x + q.x) / 2, (p.z + q.z) / 2)) return false;
  }
  return !b.ring.some((p) => inRing(p.x, p.z, a.ring) && !nearEdge(p.x, p.z, a.ring, tol));
}

/** 파묻힌 건물 = 1. mayHide 가 거짓이면 그 바깥 건물은 가려 주지 못하는 것으로 봄(그 건물 자신이 다른 이유로 안 그려질 때) */
export function buriedMask(els: OsmBuildingElement[], lat: number, lon: number, mayHide?: (inner: number, outer: number) => boolean): Uint8Array {
  const kz = 111320, kx = 111320 * Math.cos((lat * Math.PI) / 180), cells = new Map<string, number[]>(), out = new Uint8Array(els.length);
  const local = (g: OsmBuildingPoint[]): Pt[] => g.map((p) => ({ x: (p.lon - lon) * kx, z: -(p.lat - lat) * kz }));
  const at = (v: number) => Math.floor(v / CELL_M);
  const bodies = els.map((e, i): Body | null => {
    if (!e.geometry || e.geometry.length < 3) return null;
    const ring = local(e.geometry), b: Body = { ring, holes: (e.holes ?? []).map(local), cx: 0, cz: 0, x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity, area: 0, top: estimateBuildingHeightM(e.tags), bot: estimateBuildingMinHeightM(e.tags), roof: explicitRoofHint(e.tags) > 0 ? Math.max(0, parseLengthM(e.tags?.['roof:height']) ?? 0) : 0 };
    for (let k = 0, j = ring.length - 1; k < ring.length; j = k++) {
      const p = ring[k], q = ring[j];
      b.cx += p.x; b.cz += p.z; b.area += (q.x - ring[0].x) * (p.z - ring[0].z) - (p.x - ring[0].x) * (q.z - ring[0].z);
      b.x0 = Math.min(b.x0, p.x); b.x1 = Math.max(b.x1, p.x); b.z0 = Math.min(b.z0, p.z); b.z1 = Math.max(b.z1, p.z);
    }
    b.cx /= ring.length; b.cz /= ring.length; b.area = Math.abs(b.area) / 2;
    for (let x = at(b.x0); x <= at(b.x1); x++) for (let z = at(b.z0); z <= at(b.z1); z++) {
      const k = `${x},${z}`, c = cells.get(k);
      if (c) c.push(i); else cells.set(k, [i]);
    }
    return b;
  });
  bodies.forEach((a, i) => {
    if (!a) return;
    for (const j of cells.get(`${at(a.cx)},${at(a.cz)}`) ?? []) {
      const b = bodies[j]!;
      if (j === i || b.area < a.area || (b.area === a.area && j > i)) continue;   // 늘 더 큰 쪽(같으면 먼저 온 쪽)이 남음
      if (buriedIn(a, b) && (mayHide?.(i, j) ?? true)) { out[i] = 1; return; }
    }
  });
  return out;
}

export function dropBuriedElements(els: OsmBuildingElement[], lat: number, lon: number): OsmBuildingElement[] {
  const gone = buriedMask(els, lat, lon);
  return els.filter((_, i) => !gone[i]);
}
