/**
 * bake-building-tiles.ts — 건물 지도 타일(MVT z14)을 앱과 같은 코드로 미리 기하로 만들어 `BLT1` 타일로 씁니다.
 * `tools/geo/build-bldmesh-pmtiles.py` 가 묶어서 여러 개를 나란히 돌립니다. 규격은 `src/utils/buildings/bakedTileCodec.ts`.
 *
 * 사용: node <묶은 파일> <원본.pmtiles 또는 URL> <타일 목록 json [[x, y], …]> <출력 파일>
 * 출력: 타일마다 u32 [z, x, y, gzip 길이] + gzip 바이트
 */
import fs from 'node:fs';
import { gzipSync } from 'node:zlib';
import { PMTiles, FetchSource, type RangeResponse, type Source } from 'pmtiles';

import { applyLowRiseHeightInference } from '@/utils/buildings/buildingHeightInfer';
import { buildMergedBuildingGeometryNative, pushMvtBuilding, type OsmBuildingElement } from '@/utils/buildings/buildingTiles';
import { BAKED_FROM_M, bakedTileCenter, encodeBakedTile } from '@/utils/buildings/bakedTileCodec';
import { decodeMvtTile } from '@/utils/buildings/mvtTiles';

const Z = 14;
/** 이웃 타일에서 함께 볼 폭(m): 높이 추론이 둘레 200 m 를 봄 */
const MARGIN_M = 350;

class FileSource implements Source {
  private fd: number;
  constructor(private file: string) { this.fd = fs.openSync(file, 'r'); }
  getKey() { return this.file; }
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const b = Buffer.alloc(length), n = fs.readSync(this.fd, b, 0, length, offset);
    return { data: b.buffer.slice(b.byteOffset, b.byteOffset + n) as ArrayBuffer };
  }
}

type Layers = ReturnType<typeof decodeMvtTile>;

async function main() {
  const [src, listFile, outFile] = process.argv.slice(2);
  const archive = new PMTiles(/^https?:/.test(src) ? new FetchSource(src) : new FileSource(src));
  const list = JSON.parse(fs.readFileSync(listFile, 'utf8')) as [number, number][];
  const held = new Map<string, Promise<Layers | null>>();
  const read = (x: number, y: number) => {
    const k = `${x}/${y}`;
    let hit = held.get(k);
    if (!hit) {
      hit = archive.getZxy(Z, x, y).then((r) => (r?.data ? decodeMvtTile(new Uint8Array(r.data), new Set(['building'])) : null));
      held.set(k, hit);
      if (held.size > 96) held.delete(held.keys().next().value!);
    }
    return hit;
  };
  // 작은 건물만 있는 타일도 C++ 이 null 을 주므로, C++ 이 도는지는 먼저 한 채로 확인
  const probe = [[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]].map(([a, b]) => ({ lat: 37 + a * 2e-4, lon: 127 + b * 2e-4 }));
  if (!(await buildMergedBuildingGeometryNative([{ type: 'way', id: 1, tags: { building: 'yes', height: '30' }, geometry: probe }], 37, 127, -BAKED_FROM_M))) throw new Error('C++ 빌더가 답하지 않음');
  const out = fs.openSync(outFile, 'w');
  let clipped = 0, rawVerts = 0, buildings = 0, verts = 0;
  for (const [x, y] of list) {
    const c = bakedTileCenter(Z, x, y), kx = 111320 * Math.cos((c.lat * Math.PI) / 180);
    const own = await read(x, y);
    if (!own) continue;
    const els: OsmBuildingElement[] = [];
    let mine = 0;
    const near: Array<[number, number]> = [[0, 0]];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx || dy) near.push([dx, dy]);
    for (const [dx, dy] of near) {
      const t = await read(x + dx, y + dy);
      if (!t) continue;
      const tc = { z: Z, x: x + dx, y: y + dy };
      if (t.building) for (const f of t.building.features) pushMvtBuilding(tc, t.building.extent, f, els);
      if (!dx && !dy) mine = els.length;
    }
    // 이 타일 + 둘레만
    const half = (360 / 2 ** Z / 2) * kx;
    const work = els.filter((e, i) => {
      if (i < mine) return true;
      const g = e.geometry![0];
      return Math.abs((g.lon - c.lon) * kx) < half + MARGIN_M && Math.abs((g.lat - c.lat) * 111320) < half + MARGIN_M;
    });
    applyLowRiseHeightInference(work);
    // 음수 반경 = 모든 건물을 그 거리에서 본 모습으로. 앱이 그 안쪽을 직접 만들므로 이어지는 자리에서 모습이 같음
    const mesh = mine ? await buildMergedBuildingGeometryNative(work.slice(0, mine), c.lat, c.lon, -BAKED_FROM_M) : null;
    const r = encodeBakedTile(Z, x, y, mesh), gz = gzipSync(r.raw, { level: 9 });
    clipped += r.clipped; rawVerts += r.rawVerts; buildings += mesh?.buildingCount ?? 0; verts += mesh?.vertexCount ?? 0;
    fs.writeSync(out, Buffer.from(new Uint32Array([Z, x, y, gz.length]).buffer));
    fs.writeSync(out, gz);
  }
  fs.closeSync(out);
  console.log(JSON.stringify({ tiles: list.length, buildings, verts, rawVerts, clipped }));
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
