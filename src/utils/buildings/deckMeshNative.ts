/**
 * deckMeshNative.ts — 고가 · 다리 · 램프 메시를 C++ 핵(deck_mesh_bake.h)에 맡기는 다리.
 * 입력을 double 한 줄로 싸고(packDeckInput ↔ deck_ribbon_bake.h readDeckInput), 결과를 복사 없이 잘라 씁니다.
 * 계산은 roadGraphMesh.ts 와 같고(tools/precompute/verify-deck-mesh.js 가 비교), 네이티브가 없으면 null 을 돌려 JS 로 넘어갑니다.
 */
import { nativeBuildDeckMesh } from '../../../modules/native-bake';
import { DECK_STYLE, deckSurroundings, rememberDeckMesh, type BridgeDeck, type DeckMesh, type DeckSurroundings, type TunnelPortal } from './bridgeDecks';

const FORMAT = 1, MAGIC = 0x314d4b44;   // 'DKM1'
const BRIDGE = ['', 'arch', 'truss', 'cable-stayed', 'suspension'];
const LINE = ['', 'platform', 'noise_barrier', 'noise_tunnel', 'retaining_wall', 'guard_rail', 'jersey_barrier'];
const POINT = ['', 'gantry', 'toll_booth'];
const kindOf = (names: readonly string[], v: string | undefined) => Math.max(0, names.indexOf(v ?? ''));

/** 순서 · 플래그 비트는 readDeckInput 과 같아야 함 */
export function packDeckInput(decks: readonly BridgeDeck[], portals: readonly TunnelPortal[], props: DeckSurroundings | undefined): Float64Array {
  const lines = props?.propLines ?? [], points = props?.propPoints ?? [], ground = props?.ground ?? [];
  const o: number[] = [FORMAT, decks.length, portals.length, lines.length, points.length, ground.length];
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
export function unpackDeckMesh(raw: Uint8Array): DeckMesh | null | undefined {
  if (raw.byteLength < 16) return undefined;
  const bytes = raw.byteOffset % 4 ? raw.slice() : raw;
  const [magic, n] = new Uint32Array(bytes.buffer, bytes.byteOffset, 2);
  if (magic !== MAGIC || bytes.byteLength !== 16 + n * 80) return undefined;
  if (n === 0) return null;
  let at = bytes.byteOffset + 16;
  const take = (size: number) => { const a = new Float32Array(bytes.buffer, at, n * size); at += n * size * 4; return a; };
  return {
    positions: take(3), normals: take(3), groundPos: take(2), wallCoords: take(4), deckAB: take(4), deckT: take(1), deckEnd: take(3),
    styles: new Float32Array(n).fill(DECK_STYLE), buildingCount: 0, vertexCount: n,
  };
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
