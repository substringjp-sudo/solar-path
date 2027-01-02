/**
 * deckMeshNative.ts — 고가 · 다리 · 램프 메시를 C++ 핵(deck_mesh_bake.h)에 맡기는 다리.
 * 입력을 double 한 줄로 싸고(packDeckInput ↔ deck_ribbon_bake.h readDeckInput), 결과를 복사 없이 잘라 씁니다.
 * 계산은 roadGraphMesh.ts 와 같고(tools/precompute/verify-deck-mesh.js 가 비교), 네이티브가 없으면 null 을 돌려 JS 로 넘어갑니다.
 */
import { nativeBuildDeckMesh } from '../../../modules/native-bake';
import { deckSurroundings, rememberDeckMesh, type BridgeDeck, type DeckSurroundings, type TunnelPortal } from './bridgeDecks';
import { DECK_CHUNK, evenCells } from '../terrain/viewCells';
import { DECK_INTS, type DeckVerts } from './meshVerts';

const MAGIC = 0x324d4b44;   // 'DKM2'
const BRIDGE = ['', 'arch', 'truss', 'cable-stayed', 'suspension'];
const LINE = ['', 'platform', 'noise_barrier', 'noise_tunnel', 'retaining_wall', 'guard_rail', 'jersey_barrier', 'bridge_member', 'bridge_tower', 'bridge_span'];
const POINT = ['', 'gantry', 'toll_booth'];
const kindOf = (names: readonly string[], v: string | undefined) => Math.max(0, names.indexOf(v ?? ''));

/** 순서 · 플래그 비트는 readDeckInput 과 같아야 함. format 2 = 그리는 정수 정점, 1 = 실수 메시(점검용) */
export function packDeckInput(decks: readonly BridgeDeck[], portals: readonly TunnelPortal[], props: DeckSurroundings | undefined, format = 2): Float64Array {
  const lines = props?.propLines ?? [], points = props?.propPoints ?? [], ground = props?.ground ?? [];
  const o: number[] = [format, decks.length, portals.length, lines.length, points.length, ground.length];
  const xz = (pts: readonly { x: number; z: number }[]) => { for (const p of pts) o.push(p.x, p.z); };
  const nums = (a: readonly (number | null)[]) => { for (const v of a) o.push(v ?? NaN); };
  for (const d of decks) {
    const n = d.pts.length, blocked = d.pierBlocked ?? [];
    const extra = [d.lifts, d.absElevM, d.banksRad, d.depthsM].map((a) => (a && a.length === n ? a : undefined));
    const bits = [d.kind === 'viaduct', d.oneway, d.yellow, d.ownZ, d.noSidewalk, d.hasPiers, d.depressed, d.isRamp, d.isRail, ...extra, d.pierBlocked];
    o.push(n, bits.reduce<number>((s, b, i) => s + (b ? 2 ** i : 0), 0), d.widthM, d.lanes, d.layer ?? 0, d.landM, d.a.x, d.a.z, d.b.x, d.b.z, kindOf(BRIDGE, d.bridgeStruct), blocked.length);
    xz(d.pts); nums(d.t);
    for (const a of extra) if (a) nums(a);
    for (const b of blocked) o.push(b ? 1 : 0);
  }
  for (const p of portals) o.push(p.x, p.z, p.dx, p.dz, p.widthM, p.absElevM ?? NaN);
  for (const l of lines) { o.push(kindOf(LINE, l.kind), l.heightM, l.pts.length); xz(l.pts); nums(l.pts.map((_, k) => l.absElevM[k] ?? null)); }
  for (const p of points) o.push(p.x, p.z, p.absElevM ?? NaN, kindOf(POINT, p.kind), p.heightM, p.widthM, p.yawRad);
  for (const g of ground) { o.push(g.pts.length, g.widthM, g.elevM ? 1 : 0); xz(g.pts); if (g.elevM) nums(g.elevM); }
  return Float64Array.from(o);
}

/** 결과가 틀린 모양이면 undefined, 그릴 것이 없으면 null */
export function unpackDeckMesh(raw: Uint8Array): DeckVerts | null | undefined {
  if (raw.byteLength < 16) return undefined;
  const bytes = raw.byteOffset % 4 ? raw.slice() : raw;
  const [magic, n, nc] = new Uint32Array(bytes.buffer, bytes.byteOffset, 3);
  if (magic !== MAGIC || nc !== Math.ceil(n / DECK_CHUNK) || bytes.byteLength !== 16 + n * 36 + nc * 16) return undefined;
  if (n === 0) return null;
  const at = bytes.byteOffset + 16;
  return { ints: new Int16Array(bytes.buffer, at, n * DECK_INTS), bytes: new Int8Array(bytes.buffer, at + n * DECK_INTS * 2, n * 4), vertexCount: n, cells: evenCells(0, n, new Float32Array(bytes.buffer, at + n * 36, nc * 4)) };
}

/**
 * 상판 메시를 C++ 로(웹 = 별도 스레드, 앱 = 네이티브) 미리 만들어 buildDeckMesh 가 바로 꺼내 쓰게 함.
 * 쓸 수 없으면 아무것도 하지 않고, buildDeckMesh 가 JS 로 만듭니다. `decks` · `portals` 는 화면에 넘길 바로 그 목록.
 */
export async function prebuildDeckMesh(decks: readonly BridgeDeck[], portals: readonly TunnelPortal[] | undefined): Promise<void> {
  if (!decks.length && !portals?.length) return;
  const raw = await nativeBuildDeckMesh(() => packDeckInput(decks, portals ?? [], deckSurroundings(decks)));
  const mesh = raw ? unpackDeckMesh(raw) : undefined;
  if (mesh !== undefined) rememberDeckMesh(decks, portals, mesh);
}
