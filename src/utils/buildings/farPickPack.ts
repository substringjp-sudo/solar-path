/**
 * farPickPack.ts — 고른 먼 건물을 숫자 표(건물마다 14칸)로. C++(far_lights_bake.h · far_select_bake.h)와 같은 차례.
 *
 * 먼 건물은 13만~17만 채라 한 채씩 객체로 만들면 화면 스레드가 몇 초 막힙니다(2027-01-02 측정). C++ 가 고른 타일은
 * 처음부터 이 표(`FarTileData.packed`)로 오고, 객체가 꼭 필요한 곳에서만 `unpackPick` 으로 하나씩 꺼냅니다.
 */
import type { FarPick } from './farBuildings';
import type { FarBuildingCandidate, FarTileData } from './farBuildingsLoad';

type Pick = FarPick<FarBuildingCandidate>;
/** [lat, lon, 높이, 바닥 높이, 보이는 각, 반폭, 장축 반경, 축 동, 축 남, 점유율, 면적, 지붕 높이, 표시, 뭉치 열쇠] — 없는 값은 NaN */
export const PICK_REC = 14;
/** 12번 칸(표시): 3~4비트 지붕 종류, 5~11비트 뭉치 링 */
export const PICK_CLUSTER = 1, PICK_RING = 2, PICK_SYNTH = 4, PICK_COMPLEX = 4096;
const ROOF_NAME = [undefined, 'pyramidal', 'dome', 'gabled'] as const;

/** 지붕 꼴: 0 평평 · 1 뾰족 · 2 둥긂 · 3 비탈 */
export function farRoofKind(shape: string | undefined): number {
  switch ((shape ?? '').toLowerCase().trim()) {
    case 'pyramidal': case 'cone': case 'onion': case 'spire': return 1;
    case 'dome': case 'round': return 2;
    case 'gabled': case 'hipped': case 'mansard': case 'gambrel': case 'skillion': case 'saltbox': return 3;
    default: return 0;
  }
}

/** 글자 열쇠 → 53비트 수. 같은 칸의 뭉치를 찾는 데만 씀 */
function keyNumber(s: string): number {
  let a = 0x811c9dc5, b = 0x9e3779b9;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x5bd1e995); b ^= b >>> 15; }
  return (a >>> 0) * 0x200000 + (b >>> 11);
}

export function packPicks(picks: readonly Pick[], synth = false): Float64Array {
  const out = new Float64Array(picks.length * PICK_REC);
  let o = 0;
  for (const p of picks) {
    const b = p.item, ring = b.clusterRing ?? 0, roofH = b.roofHeight ? parseFloat(b.roofHeight) : NaN;
    out[o] = b.lat; out[o + 1] = b.lon; out[o + 2] = b.heightM; out[o + 3] = b.minHeightM; out[o + 4] = p.visibleDeg;
    out[o + 5] = b.halfWidthM ?? NaN; out[o + 6] = b.majorHalfM ?? NaN; out[o + 7] = b.axisE ?? 1; out[o + 8] = b.axisS ?? 0;
    out[o + 9] = b.clusterCover ?? NaN; out[o + 10] = b.areaM2 ?? 0; out[o + 11] = roofH;
    out[o + 12] = (b.isCluster ? PICK_CLUSTER : 0) | (b.ring.length >= 3 ? PICK_RING : 0) | (synth ? PICK_SYNTH : 0) | (farRoofKind(b.roofShape) << 3)
      | ((ring >= 0 && ring < 99 ? ring : 99) << 5) | (b.isComplexShape ? PICK_COMPLEX : 0);
    if (b.isCluster && !synth) out[o + 13] = keyNumber(b.clusterKey ?? `${ring}:${b.lat.toFixed(5)}:${b.lon.toFixed(5)}`);
    o += PICK_REC;
  }
  return out;
}

const packedTiles = new WeakMap<readonly Pick[], Float64Array>();
/** 타일 한 장의 표. 한 번 적은 것은 다시 씀 */
export function packTile(t: FarTileData): Float64Array {
  if (t.packed) return t.packed;
  let r = packedTiles.get(t.picks);
  if (!r || r.length !== t.picks.length * PICK_REC) packedTiles.set(t.picks, r = packPicks(t.picks));
  return r;
}

export const pickCount = (t: { picks: { length: number }; packed?: Float64Array }): number => (t.packed ? t.packed.length / PICK_REC : t.picks.length);

const opt = (v: number) => (Number.isNaN(v) ? undefined : v);
/** 표의 o 번째 칸부터 한 채 → 객체. 외곽선 · 종류는 표에 없음 */
export function unpackPick(r: Float64Array, o: number): FarBuildingCandidate {
  const f = r[o + 12], cluster = (f & PICK_CLUSTER) !== 0;
  return {
    lat: r[o], lon: r[o + 1], heightM: r[o + 2], minHeightM: r[o + 3], ring: [], areaM2: r[o + 10],
    halfWidthM: opt(r[o + 5]), majorHalfM: opt(r[o + 6]), axisE: r[o + 7], axisS: r[o + 8],
    roofShape: ROOF_NAME[(f >> 3) & 3], roofHeight: Number.isNaN(r[o + 11]) ? undefined : String(r[o + 11]),
    isComplexShape: (f & PICK_COMPLEX) !== 0, isCluster: cluster,
    ...(cluster ? { clusterCover: opt(r[o + 9]), clusterRing: (f >> 5) & 127, clusterKey: String(r[o + 13]) } : {}),
  };
}

/** 타일의 건물을 객체로(C++ 핵이 없을 때의 JS 길). 거리 · 방위는 채우지 않음 */
export function picksOf(t: FarTileData): readonly Pick[] {
  const r = t.packed;
  return r ? Array.from({ length: r.length / PICK_REC }, (_, i) => ({ item: unpackPick(r, i * PICK_REC), distM: NaN, azDeg: NaN, visibleDeg: r[i * PICK_REC + 4] })) : t.picks;
}
