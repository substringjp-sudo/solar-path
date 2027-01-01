#!/usr/bin/env node
/**
 * 가까운 건물과 먼 건물이 한자리에 두 번 놓이지 않는지.
 *   ① farOverlap.ts: 합칠 때마다 가까운 건물에 가려지는 먼 건물을 빼는지(저장해 둔 메시도)
 *   ② fetchCustomBldMeshTile: 바다뿐인 자리('empty')와 굽지 않은 자리 · 받지 못한 자리(null)를 가르는지 — 섞이면 바닷가 도시가 통째로 옛 방식으로 돌아감
 * 사용: node tools/precompute/verify-far-overlap.js
 */
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'farov-')), f = (n) => path.join(dir, n);
const stub = path.join(ROOT, 'tools/audit/rn-stub.cjs');
// 네트워크 없이: 파일마다 가진 타일을 정해 둠. 'fail' = 받기 실패
fs.writeFileSync(f('pmtiles.ts'), `export const Compression = { None: 1, Gzip: 2 }; export class EtagMismatch extends Error {} export class SharedPromiseCache {} export const tileIdToZxy = null, zxyToTileId = null;
export class FetchSource { constructor(public url: string) {} getKey() { return this.url; } }
export class PMTiles { url: string; constructor(s: any) { this.url = typeof s === 'string' ? s : s.getKey(); }
  async getZxy(z: number, x: number, y: number) { const r = (globalThis as any).TILES[this.url.split('/').pop()!]?.[x + '/' + y]; if (r === 'fail') throw new Error('network'); return r ? { data: new Uint8Array([1, 2, 3]).buffer } : undefined; } }`);
fs.writeFileSync(f('e.ts'), `export * from '${ROOT}/src/utils/buildings/farOverlap';\nexport { buildMergedBuildingGeometry } from '${ROOT}/src/utils/buildings/buildingTiles';\nexport { fetchCustomBldMeshTile, setGeoManifestUrl } from '${ROOT}/src/utils/geo/geoTileRouter';`);
execFileSync('npx', ['esbuild', f('e.ts'), '--bundle', '--format=cjs', '--platform=node', '--define:__DEV__=false', `--alias:@=${ROOT}/src`, `--alias:pmtiles=${f('pmtiles.ts')}`, ...['expo', 'react-native', 'expo-modules-core', 'expo-asset', 'expo-constants'].map((m) => `--alias:${m}=${stub}`), `--outfile=${f('m.cjs')}`, '--log-level=error'], { cwd: ROOT });
const M = require(f('m.cjs'));

let bad = 0;
const check = (ok, msg) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}: ${msg}`); };
const LAT = 35.0855, LON = 138.859, KX = 111320 * Math.cos((LAT * Math.PI) / 180);
/** 동 x · 남 z 에 놓인 20 m 네모 */
const box = (id, x, z, h) => ({ type: 'way', id, tags: { building: 'yes', height: String(h) }, geometry: [[0, 0], [20, 0], [20, 20], [0, 20], [0, 0]].map(([a, b]) => ({ lat: LAT - (z + b - 10) / 111320, lon: LON + (x + a - 10) / KX })) });
const at = (m) => Array.from(m.pick.cx, (x, i) => `${Math.round(x)},${Math.round(m.pick.cz[i])}`).sort().join(' ');

(async () => {
  // 가까운 쪽: 1000 m 까지 다 놓였고, 정밀 건물 하나가 1300 m 에 더 놓임
  const near = { ...M.buildMergedBuildingGeometry([box(1, 300, 0, 20), box(2, 1300, 0, 46)], LAT, LON, 5000), detailEndM: 1000 };
  const els = [box(3, 500, 0, 48), box(4, 1304, 3, 48), box(5, 1400, 0, 32), box(6, 0, 2500, 90)], far = M.buildMergedBuildingGeometry(els, LAT, LON, 5000);
  check(near.pick.count === 2 && far.pick.count === 4, `준비: 가까운 ${near.pick.count} 채 · 먼 ${far.pick.count} 채`);
  const cover = M.nearCoverOf(near), kept = M.dropCoveredMesh(far, cover), ids = M.dropCoveredElements(els, cover, LAT, LON).map((e) => e.id).join();
  check(ids === '5,6', `합치기 전 건물: 가까운 거리 안(3) · 정밀 건물과 겹침(4) 을 빼고 ${ids} 만 남음`);
  check(at(kept) === '0,2500 1400,0', `저장해 둔 메시도 같음: ${at(kept)}`);
  const want = M.buildMergedBuildingGeometry(els.slice(2), LAT, LON, 5000), same = (k) => kept[k].length === want[k].length && kept[k].every((v, i) => Math.abs(v - want[k][i]) < 1e-3);
  check(kept.vertexCount === want.vertexCount && ['positions', 'normals', 'groundPos', 'wallCoords'].every(same) && kept.pick.ring.length === want.pick.ring.length, `뺀 뒤 정점 ${kept.vertexCount} = 처음부터 그것만 만든 것`);
  check(M.nearCoverOf(null) === null && M.dropCoveredMesh(far, null) === far && M.dropCoveredMesh(kept, cover) === kept, '가까운 건물이 없거나 뺄 것이 없으면 그대로');
  check(M.dropCoveredMesh(M.buildMergedBuildingGeometry(els.slice(0, 2), LAT, LON, 5000), cover) === null, '다 가려지면 없음');

  const N = 2 ** 14, lon = (x) => (x / N) * 360 - 180, lat = (y) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / N))) * 180) / Math.PI;
  const bbox = (x0, y0, x1, y1) => [lon(x0) + 1e-4, lat(y1) + 1e-4, lon(x1) - 1e-4, lat(y0) - 1e-4];
  const layer = (kind, url, b) => ({ kind, url, minZoom: 14, maxZoom: 14, bbox: b });
  globalThis.fetch = async () => new Response(JSON.stringify({ version: 1, layers: [layer('bldmesh', 'bld.pmtiles', bbox(100, 100, 110, 110)), layer('mvt', 'map.pmtiles', bbox(90, 90, 120, 120))] }), { status: 200, headers: { 'content-type': 'application/json' } });
  globalThis.TILES = { 'bld.pmtiles': { '101/101': 1, '104/101': 'fail' }, 'map.pmtiles': { '101/101': 1, '103/101': 1, '105/101': 'fail', '115/101': 1 } };
  M.setGeoManifestUrl('https://example.test/geo/manifest.json');
  const got = async (x) => { const r = await M.fetchCustomBldMeshTile(14, x, 101); return r instanceof Uint8Array ? 'tile' : String(r); };
  const cases = { 101: 'tile', 102: 'empty', 103: 'null', 104: 'null', 105: 'null', 118: 'null' }, res = {};
  for (const x of Object.keys(cases)) res[x] = await got(+x);
  check(JSON.stringify(res) === JSON.stringify(cases), `타일: 있음 ${res[101]} · 바다 ${res[102]} · 지도만 있음 ${res[103]} · 건물 받기 실패 ${res[104]} · 지도 받기 실패 ${res[105]} · 굽지 않은 자리 ${res[118]}`);
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
