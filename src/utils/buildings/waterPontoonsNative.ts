/**
 * waterPontoonsNative.ts — 물 위 건물을 받치는 판을 C++ 별도 스레드(water_pontoon_bake.h)에서. 핵이 없으면 JS(waterPontoons.ts).
 */
import { nativeBuildPontoons } from '../../../modules/native-bake';
import { DECK_STYLE, type DeckMesh } from './bridgeDecks';
import type { BuildingPickIndex } from './buildingPick';
import { unpackDeckMesh } from './deckMeshNative';
import { packDeckVerts, type DeckVerts } from './meshVerts';
import type { UrbanMaskResult } from './mvtTiles';
import { buildWaterPontoonMesh } from './waterPontoons';

const HEAD = 10, FLOATS = 1, INTS = 2;

/** 차례는 buildPontoons 와 같아야 함 */
export function packPontoonInput(pick: BuildingPickIndex, mask: UrbanMaskResult, dx: number, dz: number, format = INTS): Uint8Array {
  const n = pick.count, nRing = pick.ringStart[n] * 2, wide = mask.water && mask.size > 0 && mask.halfM > 0 ? mask.water : null, hi = mask.waterHi && mask.waterHi.size > 0 && mask.waterHi.halfM > 0 ? mask.waterHi : null;
  const wideB = wide ? mask.size ** 2 : 0, hiB = hi ? hi.size ** 2 : 0, pad = (v: number) => (v + 3) & ~3;
  const out = new Uint8Array(HEAD * 8 + n * 16 + (n + 1) * 4 + nRing * 4 + pad(wideB) + pad(hiB));
  new Float64Array(out.buffer, 0, HEAD).set([format, n, nRing, wide ? mask.size : 0, mask.halfM, hi?.size ?? 0, hi?.halfM ?? 0, dx, dz]);
  let at = HEAD * 8;
  for (const c of [pick.cx, pick.cz, pick.botH, pick.rad]) { new Float32Array(out.buffer, at, n).set(c.subarray(0, n)); at += n * 4; }
  new Uint32Array(out.buffer, at, n + 1).set(pick.ringStart.subarray(0, n + 1)); at += (n + 1) * 4;
  new Float32Array(out.buffer, at, nRing).set(pick.ring.subarray(0, nRing)); at += nRing * 4;
  if (wide) out.set(wide.subarray(0, wideB), at);
  if (hi) out.set(hi.data.subarray(0, hiB), at + pad(wideB));
  return out;
}

const usable = (pick: BuildingPickIndex, mask: UrbanMaskResult) => pick.count > 0 && Boolean(mask.water || mask.waterHi);

/** 그리는 정수 정점. 물 위 건물이 없으면 null */
export async function buildWaterPontoons(pick: BuildingPickIndex, mask: UrbanMaskResult, dx = 0, dz = 0): Promise<DeckVerts | null> {
  if (!usable(pick, mask)) return null;
  const raw = await nativeBuildPontoons(() => packPontoonInput(pick, mask, dx, dz)), made = raw ? unpackDeckMesh(raw) : undefined;
  if (made !== undefined) return made;
  const js = buildWaterPontoonMesh(pick, mask, dx, dz);
  return js && packDeckVerts(js);
}

export type PontoonFloats = Pick<DeckMesh, 'positions' | 'normals' | 'groundPos' | 'wallCoords' | 'styles' | 'vertexCount'>;
export function unpackPontoonFloats(raw: Uint8Array): PontoonFloats | null | undefined {
  const b = raw.byteOffset % 4 ? raw.slice() : raw;
  if (b.byteLength < 16) return undefined;
  const [magic, n] = new Uint32Array(b.buffer, b.byteOffset, 2);
  if (magic !== 0x314d4b44 || b.byteLength !== 16 + n * 80) return undefined;
  if (!n) return null;
  let at = b.byteOffset + 16;
  const take = (k: number) => { const v = new Float32Array(b.buffer, at, n * k); at += n * k * 4; return v; };
  return { positions: take(3), normals: take(3), groundPos: take(2), wallCoords: take(4), styles: new Float32Array(n).fill(DECK_STYLE), vertexCount: n };
}

/** 건물과 같은 실수 정점(WebGPU 는 건물 버퍼에 이어 붙임) */
export async function buildWaterPontoonFloats(pick: BuildingPickIndex, mask: UrbanMaskResult): Promise<PontoonFloats | null> {
  if (!usable(pick, mask)) return null;
  const raw = await nativeBuildPontoons(() => packPontoonInput(pick, mask, 0, 0, FLOATS)), made = raw ? unpackPontoonFloats(raw) : undefined;
  return made !== undefined ? made : buildWaterPontoonMesh(pick, mask);
}
