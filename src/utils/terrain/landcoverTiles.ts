/**
 * landcoverTiles.ts — 위성 땅 종류 지도(ESA WorldCover, `tools/geo/build-landcover-pmtiles.py`)를 지형 셰이더용 한 장으로.
 *
 * 관측자 둘레 세 겹(±3.2 · ±14 · ±56 km, 각 512²)을 세로로 이어 붙인 RGBA8 입니다. 지도 폴리곤 텍스처(uLandcoverTex)
 * 자리에 그대로 들어가므로 샘플러가 늘지 않습니다. 채널: R 숲 · G 풀밭 · B 논밭 · A 맨땅(모래 · 황무지 · 바위).
 * 덤불은 G 와 A 를 나눠 갖고, 시가지 · 물 · 눈은 네 채널이 아주 작은 같은 값(KNOWN)입니다 — "자료는 있는데 식생이 아님".
 * 자료: © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) — CC BY 4.0.
 */
import { fetchCustomLandcoverTile } from '../geo/geoTileRouter';

export const NATURE_SIZE = 512;
export const NATURE_LEVELS: readonly { halfM: number; z: number }[] = [
  { halfM: 3200, z: 13 },
  { halfM: 14000, z: 11 },
  { halfM: 56000, z: 9 },
];
const TS = 256;
const KNOWN = 2;
/** 종류 번호 → RGBA. 번호는 굽는 도구의 표와 같음. */
const CLASS_RGBA: readonly (readonly [number, number, number, number])[] = [
  [0, 0, 0, 0],                    // 0 자료 없음
  [255, 0, 0, 0],                  // 1 숲
  [0, 140, 0, 115],                // 2 덤불
  [0, 255, 0, 0],                  // 3 풀밭
  [0, 0, 255, 0],                  // 4 논밭
  [KNOWN, KNOWN, KNOWN, KNOWN],    // 5 시가지
  [0, 0, 0, 255],                  // 6 맨땅
  [KNOWN, KNOWN, KNOWN, KNOWN],    // 7 눈 · 얼음
  [KNOWN, KNOWN, KNOWN, KNOWN],    // 8 물
  [0, 255, 0, 0],                  // 9 습지
  [0, 200, 0, 55],                 // 10 이끼
];

const WAIT_MS = 8000;   // 도로 · 가로등이 이 자료를 기다리므로 오래 붙잡지 않음

/**
 * mvt 는 지도 마스크의 4채널(±halfM): 자료가 있으면 모래사장만 덧쓰고, 받지 못하면(구운 지역 밖 · 오프라인) 안쪽 겹을 이것으로만 채웁니다.
 * 둘 다 없으면 null.
 */
export async function loadNatureAtlas(
  lat: number,
  lon: number,
  mvt?: { data: Uint8Array; size: number; halfM: number } | null,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  const N = NATURE_SIZE;
  const out = new Uint8Array(N * N * NATURE_LEVELS.length * 4);
  const mLat = 111320;
  const mLon = 111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const levels = await Promise.all(NATURE_LEVELS.map(async ({ halfM, z }) => {
    const n = (1 << z) * TS;
    const px = new Int32Array(N);
    const py = new Int32Array(N);
    for (let i = 0; i < N; i++) {
      const d = ((i + 0.5) / N * 2 - 1) * halfM;
      px[i] = Math.floor(((lon + d / mLon + 180) / 360) * n);
      const la = ((lat - d / mLat) * Math.PI) / 180;   // 행 = +Z 남
      py[i] = Math.floor((1 - Math.asinh(Math.tan(la)) / Math.PI) / 2 * n);
    }
    const tiles = new Map<number, Uint8Array>();
    const jobs: Promise<void>[] = [];
    const cols = 1 << z;
    for (let ty = py[0] >> 8; ty <= py[N - 1] >> 8; ty++) {
      for (let tx = px[0] >> 8; tx <= px[N - 1] >> 8; tx++) {
        jobs.push(fetchCustomLandcoverTile(z, tx, ty, signal).then((b) => {
          if (b && b.length >= TS * TS) tiles.set(ty * cols + tx, b);
        }));
      }
    }
    await Promise.race([Promise.all(jobs), new Promise((r) => setTimeout(r, WAIT_MS))]);
    return { px, py, tiles, cols };
  }));
  const baked = levels[0].tiles.size > 0;
  if (signal?.aborted || (!baked && !mvt)) return null;
  levels.forEach(({ px, py, tiles, cols }, lv) => {
    for (let j = 0; j < N; j++) {
      const rowBase = (py[j] >> 8) * cols;
      const rowIn = (py[j] & 255) * TS;
      let o = (lv * N + j) * N * 4;
      for (let i = 0; i < N; i++, o += 4) {
        const t = tiles.get(rowBase + (px[i] >> 8));
        const c = CLASS_RGBA[t ? t[rowIn + (px[i] & 255)] : 0] ?? CLASS_RGBA[0];
        out[o] = c[0]; out[o + 1] = c[1]; out[o + 2] = c[2]; out[o + 3] = c[3];
      }
    }
  });
  if (mvt) {
    // 모래사장은 10 m 위성 분류보다 지도 폴리곤이 또렷합니다.
    const half0 = NATURE_LEVELS[0].halfM;
    for (let j = 0; j < N; j++) {
      const mj = Math.floor((((j + 0.5) / N * 2 - 1) * half0 / mvt.halfM + 1) * 0.5 * mvt.size);
      if (mj < 0 || mj >= mvt.size) continue;
      for (let i = 0; i < N; i++) {
        const mi = Math.floor((((i + 0.5) / N * 2 - 1) * half0 / mvt.halfM + 1) * 0.5 * mvt.size);
        if (mi < 0 || mi >= mvt.size) continue;
        const m = (mj * mvt.size + mi) * 4;
        if (!baked) out.set(mvt.data.subarray(m, m + 4), (j * N + i) * 4);
        else if (mvt.data[m + 3] >= 128) out.set(CLASS_RGBA[6], (j * N + i) * 4);
      }
    }
  }
  return out;
}
