#!/usr/bin/env node
/**
 * verify-bare-terrain.js — 맨땅 자료인 타일에서만 "건물 높이 지우기"가 빠지는지. 네트워크 · 브라우저 없음.
 *   1. 목록(manifest)의 `bare` · `notBare` · 우선순위 · 범위 경계를 `isBareDemTile` 이 바로 읽음
 *   2. `coverOutsideBareTiles` 가 맨땅 타일 자리의 건물 덮개만 비우고, 표시가 없으면 원본을 그대로 돌려줌
 */
const path = require('path'), os = require('os'), fs = require('fs');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bare-'));
const stub = path.join(dir, 'stub.js'), entry = path.join(dir, 'e.ts'), out = path.join(dir, 'm.cjs');
fs.writeFileSync(stub, 'module.exports = new Proxy({}, { get: () => () => null });');
fs.writeFileSync(entry, `export { coverOutsideBareTiles } from '${ROOT}/src/utils/terrain/demBuildingFlatten';\nexport { demTileTag, isBareDemTile, setGeoManifestUrl } from '${ROOT}/src/utils/geo/geoTileRouter';\nexport { setMvtDiskCacheAdapter } from '${ROOT}/src/utils/cache/binaryCache';\n`);
execFileSync('npx', ['esbuild', entry, '--bundle', '--format=cjs', '--platform=node', `--outfile=${out}`, '--log-level=error', '--define:__DEV__=false',
  `--alias:react-native=${stub}`, `--alias:expo-file-system=${stub}`, `--alias:expo-file-system/legacy=${stub}`, `--alias:expo-modules-core=${stub}`, `--alias:expo-asset=${stub}`], { cwd: ROOT, env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') } });
const { coverOutsideBareTiles, demTileTag, isBareDemTile, setGeoManifestUrl, setMvtDiskCacheAdapter } = require(out);
let bad = 0;
const say = (ok, name, m = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${m ? ` — ${m}` : ''}`); };
const lon = (x) => (x / 8192) * 360 - 180, lat = (y) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 8192))) * 180) / Math.PI;
const box = (x0, y0, x1, y1) => [lon(x0), lat(y1), lon(x1), lat(y0)].map((v) => +v.toFixed(5));
const dem = (id, priority, bbox, more) => ({ id, kind: 'dem', url: `./${id}.pmtiles`, bbox, minZoom: 11, maxZoom: 13, priority, ...more });
const use = async (layers, z, x, y) => { globalThis.fetch = async () => ({ ok: true, json: async () => ({ layers }) }); setGeoManifestUrl('https://t.test/manifest.json'); return isBareDemTile(z, x, y); };
(async () => {
  const old = dem('old', 100, box(7200, 3200, 7300, 3300)), B = box(7268, 3220, 7284, 3232);
  const L = [old, dem('bare', 500, B, { bare: true, notBare: [[7270, 3222]] })];
  say(await use(L, 13, 7275, 3225), '맨땅 층 안');
  say(!(await use(L, 13, 7270, 3222)), '맨땅이 모자란 타일은 뺌');
  say(!(await use(L, 13, 7267, 3225)) && !(await use(L, 13, 7284, 3225)) && !(await use(L, 13, 7275, 3232)), '경계에 닿기만 한 이웃은 뺌');
  say(!(await use([old], 13, 7275, 3225)), '표시 없는 층');
  say(!(await use([...L, dem('top', 900, B)], 13, 7275, 3225)), '더 앞선 층에 표시가 없으면 뺌');
  say((await use(L, 14, 7275 * 2, 3225 * 2)) === false, '층의 줌 밖');

  // 권역 둘의 네모가 겹치는 곳(간토 상자에 든 시즈오카): 앞 층이 굽지 않은 칸은 뒤 층의 표시를 봄. 줌 11 칸 1817~1820 × 805~807, 1819 열만 비움
  const near = dem('near', 500, B, { bare: true, cells: { z: 11, x: 1817, y: 805, w: 4, bits: 'ddd' } }), far = (more) => dem('far', 500, B, more);
  say(await use([near, far()], 13, 1818 * 4, 806 * 4 + 1), '구운 칸이면 앞 층의 표시');
  say(!(await use([near, far()], 13, 1819 * 4 + 3, 806 * 4)) && (await use([near, far({ bare: true })], 13, 1819 * 4, 806 * 4 + 3)), '굽지 않은 칸이면 다음 층의 표시');
  say((await use([near], 11, 1820, 807)) && !(await use([near], 12, 1819 * 2, 807 * 2)), '줌 11 · 12 도 같은 칸');

  // 저장해 둔 타일의 이름: 새로 구운 층만 판이 붙고, 목록을 못 받으면 지난번 것
  const disk = new Map();
  setMvtDiskCacheAdapter({ read: async (k) => disk.get(k) ?? null, write: (k, v) => disk.set(k, v) });
  const baked = { ...near, url: './jp_x_dem_v4.pmtiles', bake: { r: 1 } };
  const tag = async (layers, x, y) => { await use(layers, 13, x, y); return demTileTag(13, x, y); };
  say((await tag([baked, old], 1818 * 4, 806 * 4)) === 'jp_x_dem_v4_pmtiles_' && (await tag([baked, old], 1819 * 4, 806 * 4)) === '', '저장 이름에 새 땅의 판, 옛 층 자리는 그대로');
  globalThis.fetch = async () => { throw new Error('offline'); };
  setGeoManifestUrl('https://t.test/manifest.json');
  say((await demTileTag(13, 1818 * 4, 806 * 4)) === 'jp_x_dem_v4_pmtiles_', '오프라인이면 지난번 목록으로 같은 이름');

  const size = 90, span = 3900, cover = { size, halfM: span * 1.5, data: new Uint8Array(size * size).fill(255) }, grid = { blockTiles: 3, tileSpanM: span, observerU: 1.5, observerV: 1.5 };
  say(coverOutsideBareTiles(grid, cover, Array(9).fill(false)) === cover.data && coverOutsideBareTiles(grid, cover, []) === cover.data, '맨땅 타일이 없으면 원본 그대로');
  say(coverOutsideBareTiles(grid, cover, Array(9).fill(true)).every((v) => v === 0) && cover.data[0] === 255, '모두 맨땅이면 빈 덮개(원본은 안 바뀜)');
  const one = coverOutsideBareTiles(grid, cover, Array.from({ length: 9 }, (_, i) => i === 5));   // 가운데 줄 오른쪽
  let wrong = 0;
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) if ((one[j * size + i] === 0) !== (i >= 60 && j >= 30 && j < 60)) wrong++;
  say(wrong === 0, '한 타일만 맨땅', `틀린 칸 ${wrong}`);
  process.exit(bad ? 1 : 0);
})();
