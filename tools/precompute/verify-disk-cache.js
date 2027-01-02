#!/usr/bin/env node
/**
 * 기기 저장(캐시)이 약속대로인지.
 *   ① diskLru: 용량을 넘으면 오래 안 쓴 것부터 지우고, 쓴 때가 다시 켠 뒤에도 남는지
 *   ② cachedRangeSource: 다시 켜도 서버를 부르지 않는지 · 잘린 조각은 남기지 않는지 · 새로고침은 서버부터인지
 *   ③ geoTileRouter: 서버 파일의 판이 오르면 저장 이름이 바뀌는지 · 망이 끊겨도 지난번 목록으로 이름이 같은지
 * 사용: node tools/precompute/verify-disk-cache.js
 */
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcache-')), f = (n) => path.join(dir, n);
const stub = path.join(ROOT, 'tools/audit/rn-stub.cjs');
fs.writeFileSync(f('e.ts'), ['cache/diskLru', 'cache/binaryCache', 'geo/cachedRangeSource', 'geo/geoTileRouter'].map((m) => `export * from '${ROOT}/src/utils/${m}';`).join('\n'));
execFileSync('npx', ['esbuild', f('e.ts'), '--bundle', '--format=cjs', '--platform=node', '--define:__DEV__=false', `--alias:@=${ROOT}/src`, ...['expo', 'react-native', 'expo-modules-core', 'expo-asset', 'expo-constants'].map((m) => `--alias:${m}=${stub}`), `--outfile=${f('m.cjs')}`, '--log-level=error'], { cwd: ROOT });
const M = require(f('m.cjs'));
let bad = 0;
const check = (ok, msg) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}: ${msg}`); };

(async () => {
  // ① ---- 장부
  const realNow = Date.now;
  let hour = 500000;
  Date.now = () => hour * 3_600_000;
  const disk = new Map();   // 이름 → 크기(실제 파일)
  let index = [];
  const store = (max) => ({
    load: async () => index.filter((e) => disk.has(e.name)).map((e) => ({ ...e })),
    save: async (all) => { index = [...all.values()].map((e) => ({ ...e })); },
    remove: async (names) => { for (const n of names) disk.delete(n); },
    limit: async () => max,
  });
  const put = (l, n, size) => { disk.set(n, size); l.wrote(n, size); };
  let a = new M.DiskLru(store(1000), 0);
  for (let i = 0; i < 9; i++) { hour++; put(a, `t${i}`, 100); }
  await a.open();
  check(disk.size === 9 && a.bytes === 900, `한도 안이면 그대로: ${a.bytes}`);
  hour++; a.touch('t0'); await a.flush();
  let b = new M.DiskLru(store(1000), 0);   // 앱을 다시 켬
  await b.open(); hour++;
  put(b, 'n1', 150); await b.prune(); await b.flush();
  check(disk.has('t0') && disk.has('n1') && !disk.has('t1') && b.bytes <= 900, `다시 켠 뒤 넘치면 오래 안 쓴 것(t1)부터, 방금 본 t0 은 남김: ${[...disk.keys()].join()}`);
  check(b.bytes === [...disk.values()].reduce((s, v) => s + v, 0), `장부의 합 = 실제 파일의 합 ${b.bytes}`);
  put(b, 'n1', 50); check(b.bytes === [...disk.values()].reduce((s, v) => s + v, 0), '같은 이름을 다시 쓰면 크기를 바꿔 셈');
  await b.flush();
  const c = new M.DiskLru(store(1000), 0); c.touch('t0'); c.touch('없는것'); await c.open();
  check(c.bytes === b.bytes, '장부를 읽기 전에 만진 이름도 바르게 합침');
  c.reset(); check(c.bytes === 0, '비우기');
  check(M.fitLimit(2000, 5000, 0.1, 200) === 500 && M.fitLimit(2000, 1e9, 0.1, 200) === 2000 && M.fitLimit(2000, 10, 0.1, 200) === 200, '빈 공간이 적으면 그 몫까지만, 아무리 적어도 최소는 씀');
  Date.now = realNow;

  // ② ---- 서버 조각
  const saved = new Map();
  M.setMvtDiskCacheAdapter({ read: async (k) => saved.get(k) ?? null, write: (k, v) => saved.set(k, v.slice()) });
  const file = new Uint8Array(40000).map((_, i) => (i * 7) & 255);
  file[0] = 0x50; file[1] = 0x4d;
  new DataView(file.buffer).setUint32(56, 20000, true); new DataView(file.buffer).setUint32(60, 0, true);   // 타일 시작
  let calls = 0, mode = 'ok';
  const inner = { getKey: () => 'u', getBytes: async (o, n) => { calls++; if (mode === 'down') throw new Error('network'); return { data: file.slice(o, mode === 'cut' ? o + n - 1 : o + n).buffer, etag: 'e' }; } };
  const open = (keep, v = 1) => new M.CachedRangeSource(inner, `https://h/geo/x_v${v}.pmtiles`, keep);
  const same = (r, o, n) => Buffer.from(r.data).equals(Buffer.from(file.slice(o, o + n)));
  let s = open(false);
  await s.getBytes(0, 16384); await s.getBytes(18000, 500); await s.getBytes(25000, 300);
  check(calls === 3 && saved.size === 2, `머리말 · 목차만 남김(타일은 받는 쪽이 저장): ${saved.size} 조각`);
  s = open(false); calls = 0; mode = 'down';
  check(same(await s.getBytes(0, 16384), 0, 16384) && same(await s.getBytes(18000, 500), 18000, 500) && calls === 0, '다시 켜면 망 없이 머리말 · 목차를 읽음');
  const err = await s.getBytes(25000, 300).catch((e) => e);
  check(s.isNetError(err), '못 받은 것은 망 탓으로 가름');
  mode = 'cut'; s = open(true, 2); await s.getBytes(25000, 300);
  check(![...saved.keys()].some((k) => k.includes('x_v2')), '잘린 조각은 남기지 않음');
  mode = 'ok'; await s.getBytes(25000, 300); calls = 0;
  check(same(await open(true, 2).getBytes(25000, 300), 25000, 300) && calls === 0, '타일까지 저장하는 종류는 타일도 다시 받지 않음');
  await open(true, 3).getBytes(25000, 300); check(calls === 1, '판이 오른 파일은 새로 받음');
  M.preferServer(60_000); calls = 0; await open(true, 2).getBytes(25000, 300); check(calls === 1, '새로고침 뒤에는 서버부터');
  mode = 'down'; check(same(await open(true, 2).getBytes(25000, 300), 25000, 300), '새로고침했는데 망이 없으면 저장해 둔 것');

  // ③ ---- 저장 이름
  const manifest = (v) => ({ schemaVersion: 1, layers: [
    { id: 'a', kind: 'mvt', url: `./a_mvt_v${v}.pmtiles`, bbox: [138, 35, 140, 36], minZoom: 9, maxZoom: 14 },
    { id: 'b', kind: 'mvt', url: './far_mvt_v1.pmtiles', bbox: [126, 37, 127, 38], minZoom: 9, maxZoom: 14 }] });
  let served = manifest(1);
  globalThis.fetch = async () => { if (!served) throw new Error('offline'); return { ok: true, json: async () => JSON.parse(JSON.stringify(served)) }; };
  const names = async () => { M.setGeoManifestUrl('https://h/geo/manifest.json'); return [await M.geoTileTag('mvt', 13, 7256, 3240), await M.geoDataStamp(35.5, 139), await M.geoDataStamp(37.5, 126.5), await M.geoTileTag('mvt', 13, 0, 3000)]; };
  const v1 = await names(); served = null; const off = await names(); served = manifest(2); const v2 = await names();
  check(v1[0] && v1[1] && v1.join() === off.join(), `망이 끊겨도 저장 이름이 같음: ${v1[0]}`);
  check(v2[0] !== v1[0] && v2[1] !== v1[1], '그 자리 서버 파일의 판이 오르면 이름이 바뀜');
  check(v2[2] === v1[2] && v1[3] === '', '다른 지역 자료만 바뀌면 그대로 · 서버 파일이 없는 자리는 빈 글자');
  process.exit(bad ? 1 : 0);
})();
