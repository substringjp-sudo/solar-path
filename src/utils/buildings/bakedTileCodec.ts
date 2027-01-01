/**
 * bakedTileCodec.ts — 미리 만든 건물 타일(`BLT1`)의 규격과 싸기. 푸는 쪽은 C++ 하나(`baked_buildings.h`)이고, 둘은 짝입니다.
 *
 * 그리는 정점 24 B(그래픽카드가 그대로 읽는 모양):
 *   ints  정점마다 int16 × 10: x, y, z, 자리 번호 · 지반 x, z · 벽 u, v, 열, 행
 *   bytes 정점마다 int8 × 4: 법선 x, y, z(÷127) · 외장(×10)
 * 자리 번호 = (타일 x mod 8) + 8 × (타일 y mod 8) + 1. 타일 원점은 자리 번호로 셰이더가 더합니다(4 km 안에 같은 번호는 하나뿐).
 *
 * 정점을 그대로 담으면 지도 타일의 6배라(4 km 에 33 MB), 멀리서는 벽과 평지붕뿐인 보통 건물은 윤곽 · 높이 · 지붕 나눔만 담고 C++ 이 펼칩니다.
 * 지붕 모양이 있는 등 그렇게 되살릴 수 없는 건물만 정점째 담습니다(싸면서 되살려 보고 가름).
 *
 * 파일(little-endian): 머리 u32 × 8 [표식, z, x, y, 건물 수, 고리 점 수, 지붕 삼각형 수, 정점째 담은 정점 수]
 *   · 건물마다 u16 고리 점 수 · u16 지붕 삼각형 수 · u16 정점째 담은 삼각형 수 · i16 중심 x · z · i16 지붕 · 밑 높이 · i16 창 열 · 행
 *   · 고리 점(앞 점과의 차, 첫 점은 중심과의 차) i16 x 전부, z 전부 · 정점째 담은 ints · bytes
 *   · 건물마다 u8 외장 · u8 종류(BAKED_KIND) + 가려짐(BAKED_COVERED) · 지붕 삼각형 u8 × 3
 *
 * 가려짐 = 정밀 3D 건물(PLATEAU)과 겹치는 건물. 앱이 정밀 건물을 놓는 거리 안에서는 빼고, 그 밖에서는 그대로 그립니다.
 */
import { cellKeyOf } from '../terrain/viewCells';
import type { BuildingPickIndex } from './buildingPick';

const MAGIC = 0x31544c42; // 'BLT1'
const HEAD_WORDS = 8;
/** 가로 자리 · 고리: 4 cm */
export const BAKED_XZ = 25;
/** 높이 · 벽 v: 1/32 m */
export const BAKED_Y = 32;
/** 벽 u: 1/16 m(둘레가 1 km 넘는 건물까지) */
export const BAKED_U = 16;
export const BAKED_STYLE = 10;
export const BAKED_INTS = 10;
export const BAKED_BYTES = 4;
/** 이 거리(m)보다 가까운 건물은 지도 타일에서 그때 만듭니다(지붕 모양 · 옥상 시설 · 벽 나누기가 거리마다 다름). 그 밖은 거리와 무관한 한 가지 모습. */
export const BAKED_FROM_M = 1000;

export const BAKED_TILE_SLOTS = 64;
export const bakedSlot = (x: number, y: number): number => (x & 7) + 8 * (y & 7) + 1;

export const bakedTileCenter = (z: number, x: number, y: number): { lat: number; lon: number } => {
  const n = 2 ** z;
  return { lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n))) * 180) / Math.PI, lon: ((x + 0.5) / n) * 360 - 180 };
};

/** 정점째 · 벽과 평지붕 · 그 위에 밑면까지(떠 있는 부분) */
export const BAKED_KIND = { raw: 0, flat: 1, floating: 2 } as const;
export const BAKED_COVERED = 4;
/** 이보다 짧은 변은 벽을 세우지 않음(building_bake.h 외벽 쿼드와 같은 값) */
const MIN_WALL_M = 0.2;

interface MeshIn {
  positions: Float32Array; normals: Float32Array; groundPos: Float32Array; wallCoords: Float32Array; styles?: Float32Array;
  vertexCount: number; pick?: BuildingPickIndex;
}

/** 벽과 평지붕인 건물의 정점마다 [x, y, z, u, v, nx, ny, nz] — C++ `expandFlat` 과 같은 차례. 싸는 쪽이 되살려지는지 보는 데 씀. */
function expandFlat(ring: number[], tri: number[], top: number, bot: number, floating: boolean): number[] {
  const o: number[] = [], n = ring.length / 2, win = Math.max(0, bot);
  const flat = (k: number, y: number, ny: number) => o.push(ring[2 * k], y, ring[2 * k + 1], -1 * BAKED_U, -1 * BAKED_Y, 0, ny, 0);
  for (let t = 0; t < tri.length; t += 3) { flat(tri[t], top, 1); flat(tri[t + 1], top, 1); flat(tri[t + 2], top, 1); }
  let u0 = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, ax = ring[2 * i], az = ring[2 * i + 1], bx = ring[2 * j], bz = ring[2 * j + 1];
    const len = Math.hypot(bx - ax, bz - az) / BAKED_XZ;
    if (len < MIN_WALL_M) continue;
    const u1 = u0 + len, nx = (bz - az) / BAKED_XZ / len, nz = -(bx - ax) / BAKED_XZ / len;
    const at = (x: number, z: number, y: number, u: number) => o.push(x, y, z, u * BAKED_U, y - win, nx, 0, nz);
    at(ax, az, bot, u0); at(ax, az, top, u0); at(bx, bz, top, u1);
    at(ax, az, bot, u0); at(bx, bz, top, u1); at(bx, bz, bot, u1);
    u0 = u1;
  }
  if (floating) for (let t = 0; t < tri.length; t += 3) { flat(tri[t], bot, -1); flat(tri[t + 2], bot, -1); flat(tri[t + 1], bot, -1); }
  return o;
}

/** 타일 중심 기준으로 만든 건물 기하를 타일 바이트로. `clipped` = 정수 범위를 넘어 잘린 값의 수, `rawVerts` = 정점째 담은 정점 수. `covered` = 건물(색인 차례)마다 정밀 건물에 가려지는지. */
export function encodeBakedTile(z: number, x: number, y: number, mesh: MeshIn | null, covered?: ArrayLike<number | boolean>): { raw: Uint8Array; clipped: number; rawVerts: number } {
  const p = mesh?.pick, n = p?.count ?? 0, nV = n ? mesh!.vertexCount : 0;
  // 건물마다 정점 구간: 기하와 색인은 같은 차례. 중심이 같은 이웃(한 건물의 위아래 부분)은 첫 채가 모두 가짐.
  const from = new Uint32Array(n + 1);
  for (let i = 0, v = 0; i < n; i++) {
    from[i] = v;
    if (i === 0 || p!.cx[i] !== p!.cx[i - 1] || p!.cz[i] !== p!.cz[i - 1]) while (v < nV && mesh!.groundPos[2 * v] === p!.cx[i] && mesh!.groundPos[2 * v + 1] === p!.cz[i]) v += 3;
    from[i + 1] = v;
  }
  if (from[n] !== nV) throw new Error(`건물 색인과 기하의 차례가 다름: ${from[n]} / ${nV}`);
  // 같은 중심 묶음은 떼지 않고 250 m 칸 순서로
  const groups: { ids: number[]; key: number }[] = [];
  for (let i = 0; i < n; i++) {
    if (groups.length && from[i + 1] === from[i]) groups[groups.length - 1].ids.push(i); else groups.push({ ids: [i], key: cellKeyOf(p!.cx[i], p!.cz[i]) });
  }
  groups.sort((a, b) => a.key - b.key || a.ids[0] - b.ids[0]);

  let clipped = 0;
  const q = (v: number, s: number, lo = -32768, hi = 32767) => {
    const r = Math.round(v * s);
    if (r < lo || r > hi) { clipped++; return r < lo ? lo : hi; }
    return r;
  };
  const cols: Record<'ringLen' | 'triLen' | 'rawLen' | 'cx' | 'cz' | 'top' | 'bot' | 'wc' | 'wr' | 'rx' | 'rz' | 'ints' | 'bytes' | 'style' | 'kind' | 'tri', number[]> =
    { ringLen: [], triLen: [], rawLen: [], cx: [], cz: [], top: [], bot: [], wc: [], wr: [], rx: [], rz: [], ints: [], bytes: [], style: [], kind: [], tri: [] };
  const slot = bakedSlot(x, y);
  for (const g of groups) for (const i of g.ids) {
    const hide = covered && g.ids.some((k) => covered[k]) ? BAKED_COVERED : 0;   // 정점을 나눠 가진 묶음은 함께
    const P = mesh!.positions, N = mesh!.normals, W = mesh!.wallCoords, v0 = from[i], v1 = from[i + 1];
    const gx = q(p!.cx[i], BAKED_XZ), gz = q(p!.cz[i], BAKED_XZ), top = q(p!.topH[i], BAKED_Y), bot = q(p!.botH[i], BAKED_Y), style = q(mesh!.styles?.[v0] ?? 0, BAKED_STYLE, 0, 127);
    const ring: number[] = [];
    for (let k = p!.ringStart[i]; k < p!.ringStart[i + 1]; k++) ring.push(q(p!.ring[2 * k], BAKED_XZ), q(p!.ring[2 * k + 1], BAKED_XZ));
    for (let k = 0; k < ring.length; k += 2) { cols.rx.push(ring[k] - (k ? ring[k - 2] : gx)); cols.rz.push(ring[k + 1] - (k ? ring[k - 1] : gz)); }

    // 앞머리의 위를 보는 삼각형 = 지붕. 꼭짓점을 고리 번호로 바꾸고, 그것만으로 되살려 보아 같으면 정점을 버림
    const tri: number[] = [], at = new Map<string, number>(), m = ring.length / 2;
    for (let k = m - 1; k >= 0; k--) at.set(`${ring[2 * k]},${ring[2 * k + 1]}`, k);
    let v = v0;
    for (; v < v1 && N[3 * v + 1] === 1 && W[4 * v] === -1; v++) tri.push(at.get(`${q(P[3 * v], BAKED_XZ)},${q(P[3 * v + 2], BAKED_XZ)}`) ?? 999);
    const floating = v1 > v0 && N[3 * (v1 - 1) + 1] === -1;
    let same = v > v0 && v < v1 && m <= 256 && tri.every((t) => t < 256);
    const e = same ? expandFlat(ring, tri, top, bot, floating) : [];
    same = same && e.length === (v1 - v0) * 8;
    for (let k = v0, o = 0; same && k < v1; k++, o += 8) {
      same = e[o] === q(P[3 * k], BAKED_XZ) && e[o + 1] === q(P[3 * k + 1], BAKED_Y) && e[o + 2] === q(P[3 * k + 2], BAKED_XZ)
        && Math.abs(e[o + 3] - W[4 * k] * BAKED_U) < 4 && Math.abs(e[o + 4] - W[4 * k + 1] * BAKED_Y) < 2
        && e[o + 5] * N[3 * k] + e[o + 6] * N[3 * k + 1] + e[o + 7] * N[3 * k + 2] > 0.98;
    }
    cols.wc.push(q(v < v1 ? W[4 * v + 2] : 0, 1)); cols.wr.push(q(v < v1 ? W[4 * v + 3] : 0, 1));
    if (same) cols.tri.push(...tri);
    else for (let k = v0; k < v1; k++) {
      cols.ints.push(q(P[3 * k], BAKED_XZ), q(P[3 * k + 1], BAKED_Y), q(P[3 * k + 2], BAKED_XZ), slot, gx, gz, q(W[4 * k], BAKED_U), q(W[4 * k + 1], BAKED_Y), q(W[4 * k + 2], 1), q(W[4 * k + 3], 1));
      cols.bytes.push(q(N[3 * k], 127), q(N[3 * k + 1], 127), q(N[3 * k + 2], 127), q(mesh!.styles?.[k] ?? 0, BAKED_STYLE, 0, 127));
    }
    cols.ringLen.push(m); cols.triLen.push(same ? tri.length / 3 : 0); cols.rawLen.push(same ? 0 : q((v1 - v0) / 3, 1, 0, 65535));
    cols.cx.push(gx); cols.cz.push(gz); cols.top.push(top); cols.bot.push(bot); cols.style.push(style);
    cols.kind.push((same ? (floating ? BAKED_KIND.floating : BAKED_KIND.flat) : BAKED_KIND.raw) + hide);
  }
  const words = Int16Array.from([...['ringLen', 'triLen', 'rawLen', 'cx', 'cz', 'top', 'bot', 'wc', 'wr', 'rx', 'rz', 'ints'] as const].flatMap((k) => cols[k]));
  const small = Int8Array.from([...['bytes', 'style', 'kind', 'tri'] as const].flatMap((k) => cols[k]));
  const head = HEAD_WORDS * 4, raw = new Uint8Array(head + words.byteLength + small.byteLength);
  new Uint32Array(raw.buffer, 0, HEAD_WORDS).set([MAGIC, z, x, y, n, cols.rx.length, cols.tri.length / 3, cols.bytes.length / 4]);
  raw.set(new Uint8Array(words.buffer), head);
  raw.set(new Uint8Array(small.buffer), head + words.byteLength);
  return { raw, clipped, rawVerts: cols.bytes.length / 4 };
}
