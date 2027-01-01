/**
 * nearGround.ts — 가까운 땅(관측자 둘레 ±400 m)의 **건물까지 거리 · 광장 · 보행로**(근경 정밀). 포장 텍스처 아래쪽에 덧붙입니다(`TerrainField.setUrbanMask`).
 * 차도 · 보도 · 차선은 여기에 없습니다 — 도로망 그래프 메시(`roadSurfaceMesh.ts`)가 그립니다.
 */
import { decodeMvtTile, extractOuterRings, fetchMvtTileRaw, tileListForRadius, tilePointToLonLat, PAVE_SIZE } from './mvtTiles';
import { clipToTile } from './bridgeDecks';
import { nativeRasterNearGround } from '../../../modules/native-bake';

export const NEAR_GROUND_HALF_M = 400;
export const NEAR_GROUND_CELLS = 512;
/** 건물 거리 한 칸이 담는 최대 거리(m). */
export const NEAR_BLD_DIST_M = 12;
/** 광장 SDF 반폭(m): 0.5 = 경계, 0 = -6 m 밖, 1 = +6 m 안. */
export const NEAR_PLAZA_SDF_HALF_M = 6;
/** 독립 보행로 SDF 반폭(m): 0.5 = 경계, 0 = -4 m 밖, 1 = +4 m 안. */
export const NEAR_FOOTWAY_SDF_HALF_M = 4;
/** 포장 텍스처 아래에 붙는 행 수(건물 거리 · 광장 · 보행로). */
export const NEAR_GROUND_ROWS = NEAR_GROUND_CELLS;


const FOOTWAY_HALF_W: Record<string, number> = {
  pedestrian: 2.6,
  footway: 1.4,
  steps: 1.3,
  path: 1.1,
};

export interface FootwayLine {
  pts: { x: number; z: number }[];
  halfW: number;
}

function computeBuildingDistGrid(footprints: Float32Array[]): Float32Array {
  const N = NEAR_GROUND_CELLS, H = NEAR_GROUND_HALF_M, cell = (2 * H) / N, R = NEAR_BLD_DIST_M;
  const dist = new Float32Array(N * N).fill(R);
  const xs: number[] = [];
  for (const f of footprints) {
    const n = f.length >> 1;
    if (n < 3) continue;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < n; i++) {
      x0 = Math.min(x0, f[2 * i]); x1 = Math.max(x1, f[2 * i]); z0 = Math.min(z0, f[2 * i + 1]); z1 = Math.max(z1, f[2 * i + 1]);
    }
    if (x1 < -H - R || x0 > H + R || z1 < -H - R || z0 > H + R) continue;
    for (let i = 0; i < n; i++) {
      const k = (i + 1) % n;
      const ax = f[2 * i], az = f[2 * i + 1], ex = f[2 * k] - ax, ez = f[2 * k + 1] - az;
      const l2 = Math.max(1e-6, ex * ex + ez * ez);
      const c0 = Math.max(0, Math.floor((Math.min(ax, ax + ex) - R + H) / cell)), c1 = Math.min(N - 1, Math.ceil((Math.max(ax, ax + ex) + R + H) / cell));
      const r0 = Math.max(0, Math.floor((Math.min(az, az + ez) - R + H) / cell)), r1 = Math.min(N - 1, Math.ceil((Math.max(az, az + ez) + R + H) / cell));
      for (let j = r0; j <= r1; j++) {
        const z = (j + 0.5) * cell - H - az;
        for (let q = c0; q <= c1; q++) {
          const x = (q + 0.5) * cell - H - ax;
          const t = Math.min(1, Math.max(0, (x * ex + z * ez) / l2));
          const d = Math.hypot(x - ex * t, z - ez * t);
          if (d < dist[j * N + q]) dist[j * N + q] = d;
        }
      }
    }
    for (let j = Math.max(0, Math.floor((z0 + H) / cell)); j <= Math.min(N - 1, Math.ceil((z1 + H) / cell)); j++) {
      const z = (j + 0.5) * cell - H;
      xs.length = 0;
      for (let i = 0, k = n - 1; i < n; k = i++) {
        const zi = f[2 * i + 1], zk = f[2 * k + 1];
        if ((zi <= z && zk > z) || (zk <= z && zi > z)) xs.push(f[2 * i] + ((z - zi) * (f[2 * k] - f[2 * i])) / (zk - zi));
      }
      xs.sort((a, b) => a - b);
      for (let p = 0; p + 1 < xs.length; p += 2) {
        const a = Math.max(0, Math.ceil((xs[p] + H) / cell - 0.5)), b = Math.min(N - 1, Math.floor((xs[p + 1] + H) / cell - 0.5));
        for (let i = a; i <= b; i++) dist[j * N + i] = 0;
      }
    }
  }
  return dist;
}

/** 건물 바닥 윤곽까지의 거리(0 = 닿음, 1 = NEAR_BLD_DIST_M 이상). 안쪽은 0. 거리 배열(m)을 함께 반환합니다. */
export function rasterBuildingDistance(out: Uint8Array, texW: number, rowOff: number, footprints: Float32Array[]): Float32Array {
  const N = NEAR_GROUND_CELLS, R = NEAR_BLD_DIST_M;
  const dist = computeBuildingDistGrid(footprints);
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const o = ((rowOff + j) * texW + i) * 4;
      out[o] = Math.round((dist[j * N + i] / R) * 255);
      out[o + 3] = 255;
    }
  }
  return dist;
}

/** 보행자 광장 폴리곤 SDF(+ 안쪽, - 바깥쪽, ±NEAR_PLAZA_SDF_HALF_M)를 건물 거리 행의 G 채널에 기록합니다. */
export function rasterPlazaSdf(out: Uint8Array, texW: number, rowOff: number, plazas: Float32Array[]): void {
  if (plazas.length === 0) return;
  const N = NEAR_GROUND_CELLS, H = NEAR_GROUND_HALF_M, cell = (2 * H) / N, R = NEAR_PLAZA_SDF_HALF_M;
  const sdf = new Float32Array(N * N).fill(-R);
  const xs: number[] = [];
  for (const f of plazas) {
    const n = f.length >> 1;
    if (n < 3) continue;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < n; i++) {
      const px = f[2 * i], pz = f[2 * i + 1];
      if (px < x0) x0 = px; if (px > x1) x1 = px;
      if (pz < z0) z0 = pz; if (pz > z1) z1 = pz;
    }
    if (x1 < -H - R || x0 > H + R || z1 < -H - R || z0 > H + R) continue;
    const bc0 = Math.max(0, Math.floor((x0 - R + H) / cell));
    const bc1 = Math.min(N - 1, Math.ceil((x1 + R + H) / cell));
    const br0 = Math.max(0, Math.floor((z0 - R + H) / cell));
    const br1 = Math.min(N - 1, Math.ceil((z1 + R + H) / cell));
    const bw = bc1 - bc0 + 1, bh = br1 - br0 + 1;
    if (bw <= 0 || bh <= 0) continue;
    const localDist = new Float32Array(bw * bh).fill(R);
    const localIn = new Uint8Array(bw * bh);
    for (let i = 0; i < n; i++) {
      const k = (i + 1) % n;
      const ax = f[2 * i], az = f[2 * i + 1], ex = f[2 * k] - ax, ez = f[2 * k + 1] - az;
      const l2 = Math.max(1e-6, ex * ex + ez * ez);
      const c0 = Math.max(bc0, Math.floor((Math.min(ax, ax + ex) - R + H) / cell));
      const c1 = Math.min(bc1, Math.ceil((Math.max(ax, ax + ex) + R + H) / cell));
      const r0 = Math.max(br0, Math.floor((Math.min(az, az + ez) - R + H) / cell));
      const r1 = Math.min(br1, Math.ceil((Math.max(az, az + ez) + R + H) / cell));
      for (let j = r0; j <= r1; j++) {
        const z = (j + 0.5) * cell - H - az;
        const rowBase = (j - br0) * bw;
        for (let q = c0; q <= c1; q++) {
          const x = (q + 0.5) * cell - H - ax;
          const t = Math.min(1, Math.max(0, (x * ex + z * ez) / l2));
          const d = Math.hypot(x - ex * t, z - ez * t);
          const idx = rowBase + (q - bc0);
          if (d < localDist[idx]) localDist[idx] = d;
        }
      }
    }
    for (let j = Math.max(br0, Math.floor((z0 + H) / cell)); j <= Math.min(br1, Math.ceil((z1 + H) / cell)); j++) {
      const z = (j + 0.5) * cell - H;
      xs.length = 0;
      for (let i = 0, k = n - 1; i < n; k = i++) {
        const zi = f[2 * i + 1], zk = f[2 * k + 1];
        if ((zi <= z && zk > z) || (zk <= z && zi > z)) xs.push(f[2 * i] + ((z - zi) * (f[2 * k] - f[2 * i])) / (zk - zi));
      }
      xs.sort((a, b) => a - b);
      const rowBase = (j - br0) * bw;
      for (let p = 0; p + 1 < xs.length; p += 2) {
        const a = Math.max(bc0, Math.ceil((xs[p] + H) / cell - 0.5));
        const b = Math.min(bc1, Math.floor((xs[p + 1] + H) / cell - 0.5));
        for (let q = a; q <= b; q++) localIn[rowBase + (q - bc0)] = 1;
      }
    }
    for (let j = br0; j <= br1; j++) {
      const rowBase = (j - br0) * bw;
      const outRow = j * N;
      for (let q = bc0; q <= bc1; q++) {
        const idx = rowBase + (q - bc0);
        const sVal = localIn[idx] ? localDist[idx] : -localDist[idx];
        if (sVal > sdf[outRow + q]) sdf[outRow + q] = sVal;
      }
    }
  }
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const v = sdf[j * N + i];
      if (v <= -R + 1e-3) continue;
      const o = ((rowOff + j) * texW + i) * 4;
      out[o + 1] = Math.max(1, Math.min(255, Math.round(((v / R) * 0.5 + 0.5) * 255)));
    }
  }
}

/** 독립 보행로·산책로 SDF(+ 안쪽, - 바깥쪽, ±NEAR_FOOTWAY_SDF_HALF_M)를 건물 거리 행의 B 채널에 기록합니다. */
export function rasterFootwaySdf(out: Uint8Array, texW: number, rowOff: number, footways: FootwayLine[]): void {
  if (footways.length === 0) return;
  const N = NEAR_GROUND_CELLS, H = NEAR_GROUND_HALF_M, cell = (2 * H) / N, R = NEAR_FOOTWAY_SDF_HALF_M;
  const sdf = new Float32Array(N * N).fill(-R);
  for (const fw of footways) {
    const pts = fw.pts;
    const hw = fw.halfW;
    const pad = hw + R;
    for (let i = 1; i < pts.length; i++) {
      const ax = pts[i - 1].x, az = pts[i - 1].z;
      const ex = pts[i].x - ax, ez = pts[i].z - az;
      const l2 = ex * ex + ez * ez;
      if (l2 < 0.04) continue;
      const c0 = Math.max(0, Math.floor((Math.min(ax, pts[i].x) - pad + H) / cell));
      const c1 = Math.min(N - 1, Math.ceil((Math.max(ax, pts[i].x) + pad + H) / cell));
      const r0 = Math.max(0, Math.floor((Math.min(az, pts[i].z) - pad + H) / cell));
      const r1 = Math.min(N - 1, Math.ceil((Math.max(az, pts[i].z) + pad + H) / cell));
      for (let j = r0; j <= r1; j++) {
        const z = (j + 0.5) * cell - H - az;
        const outRow = j * N;
        for (let q = c0; q <= c1; q++) {
          const x = (q + 0.5) * cell - H - ax;
          const t = Math.min(1, Math.max(0, (x * ex + z * ez) / l2));
          const sVal = hw - Math.hypot(x - ex * t, z - ez * t);
          if (sVal > sdf[outRow + q]) sdf[outRow + q] = sVal;
        }
      }
    }
  }
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const v = sdf[j * N + i];
      if (v <= -R + 1e-3) continue;
      const o = ((rowOff + j) * texW + i) * 4;
      out[o + 2] = Math.max(1, Math.min(255, Math.round(((v / R) * 0.5 + 0.5) * 255)));
    }
  }
}

interface NearTransportData {
  footways: FootwayLine[];
  plazas: Float32Array[];
}

/** 줌 14(실패·부재 시 줌 13)의 보행로 + 광장 폴리곤을 한 번의 디코드로 추출합니다. */
async function loadNearTransportFromZoom(
  lat: number, lon: number, zoom: number, signal?: AbortSignal,
): Promise<NearTransportData> {
  const reach = NEAR_GROUND_HALF_M + 60;
  const mLat = 111320, mLon = 111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const footways: FootwayLine[] = [];
  const plazas: Float32Array[] = [];
  const wanted = new Set(['transportation', 'landuse']);
  // 받기는 한꺼번에 시작하고, 쓰는 차례는 그대로 둡니다(결과가 같게)
  const jobs = tileListForRadius(lat, lon, reach, zoom).map((tc) => ({ tc, job: fetchMvtTileRaw(tc, { signal, lite: zoom < 14 }).catch(() => null) }));
  for (const { tc, job } of jobs) {
    const raw = await job;
    if (signal?.aborted || !raw) continue;
    const layers = decodeMvtTile(raw, wanted);
    const layer = layers.transportation;
    if (layer) {
      const ext = layer.extent || 4096;
      for (const f of layer.features) {
        const cls = String(f.props.class ?? '').toLowerCase();
        const brunnel = String(f.props.brunnel ?? '');
        if (brunnel === 'tunnel') continue;
        // 보행자 광장 폴리곤 (OpenMapTiles transportation Polygon: pedestrian / path / footway)
        if (f.type === 3 && (cls === 'pedestrian' || cls === 'footway' || cls === 'path')) {
          for (const ring of extractOuterRings(f.rings)) {
            if (ring.length < 3) continue;
            const poly = new Float32Array(ring.length * 2);
            let inReach = false;
            ring.forEach((p, i) => {
              const c = tilePointToLonLat(tc.x, tc.y, tc.z, p.x, p.y, ext);
              const px = (c.lon - lon) * mLon;
              const pz = -(c.lat - lat) * mLat;
              poly[2 * i] = px;
              poly[2 * i + 1] = pz;
              if (Math.abs(px) < reach && Math.abs(pz) < reach) inReach = true;
            });
            if (inReach) plazas.push(poly);
          }
          continue;
        }
        if (f.type !== 2) continue;
        // 독립 보행로·보행자 전용도로·계단·산책로
        const fwHalf = FOOTWAY_HALF_W[cls];
        if (!fwHalf || brunnel === 'bridge') continue;
        for (const line of f.rings) {
          for (const piece of clipToTile(line, ext)) {
            const pts = piece.map((p) => {
              const c = tilePointToLonLat(tc.x, tc.y, tc.z, p.x, p.y, ext);
              return { x: (c.lon - lon) * mLon, z: -(c.lat - lat) * mLat };
            });
            if (pts.length < 2 || !pts.some((p, i) => i > 0 && Math.min(Math.abs(p.x), Math.abs(pts[i - 1].x)) < reach && Math.min(Math.abs(p.z), Math.abs(pts[i - 1].z)) < reach)) continue;
            footways.push({ pts, halfW: fwHalf });
          }
        }
      }
    }
    const lu = layers.landuse;
    if (lu) {
      const ext = lu.extent || 4096;
      for (const f of lu.features) {
        if (f.type !== 3) continue;
        const cls = String(f.props.class ?? '').toLowerCase();
        if (cls !== 'plaza' && cls !== 'square' && cls !== 'pedestrian') continue;
        for (const ring of extractOuterRings(f.rings)) {
          if (ring.length < 3) continue;
          const poly = new Float32Array(ring.length * 2);
          let inReach = false;
          ring.forEach((p, i) => {
            const c = tilePointToLonLat(tc.x, tc.y, tc.z, p.x, p.y, ext);
            const px = (c.lon - lon) * mLon;
            const pz = -(c.lat - lat) * mLat;
            poly[2 * i] = px;
            poly[2 * i + 1] = pz;
            if (Math.abs(px) < reach && Math.abs(pz) < reach) inReach = true;
          });
          if (inReach) plazas.push(poly);
        }
      }
    }
  }
  return { footways, plazas };
}

async function loadNearTransport(lat: number, lon: number, signal?: AbortSignal): Promise<NearTransportData> {
  const z14 = await loadNearTransportFromZoom(lat, lon, 14, signal);
  return z14.plazas.length > 0 || z14.footways.length > 0 || signal?.aborted ? z14 : loadNearTransportFromZoom(lat, lon, 13, signal);
}

/** 땅에 닿아 서 있는 건물 바닥 윤곽(줌 14, 3D 건물과 같은 자료). 부품만 그리는 겉 윤곽(hide_3d)과 떠 있는 부분은 뺍니다. */
async function loadFootprints(lat: number, lon: number, signal?: AbortSignal): Promise<Float32Array[]> {
  const mLat = 111320, mLon = 111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const all: Float32Array[] = [];
  // 받기는 한꺼번에 시작하고, 쓰는 차례는 그대로 둡니다(결과가 같게)
  const jobs = tileListForRadius(lat, lon, NEAR_GROUND_HALF_M + NEAR_BLD_DIST_M, 14).map((tc) => ({ tc, job: fetchMvtTileRaw(tc, { signal }).catch(() => null) }));
  for (const { tc, job } of jobs) {
    const raw = await job;
    if (signal?.aborted || !raw) continue;
    const layer = decodeMvtTile(raw, new Set(['building'])).building;
    if (!layer) continue;
    for (const f of layer.features) {
      if (f.type !== 3 || f.props.hide_3d === true || f.props.hide_3d === 1 || f.props.hide_3d === 'true') continue;
      if (Number(f.props.render_min_height ?? 0) > 1.5) continue;
      for (const ring of extractOuterRings(f.rings)) {
        const n = ring.length;
        const r = new Float32Array(n * 2);
        ring.forEach((p, i) => {
          const c = tilePointToLonLat(tc.x, tc.y, tc.z, p.x, p.y, layer.extent || 4096);
          r[2 * i] = (c.lon - lon) * mLon;
          r[2 * i + 1] = -(c.lat - lat) * mLat;
        });
        all.push(r);
      }
    }
  }
  return all;
}

function packNearGroundInput(
  footprints: Float32Array[],
  plazas: Float32Array[],
  footways: FootwayLine[],
): Uint8Array {
  let totalBytes = 36;
  for (const f of footprints) totalBytes += 4 + (f.length >> 1) * 8;
  for (const p of plazas) totalBytes += 4 + (p.length >> 1) * 8;
  for (const fw of footways) totalBytes += 8 + fw.pts.length * 8;

  const buf = new ArrayBuffer(totalBytes);
  const i32 = new Int32Array(buf);
  const f32 = new Float32Array(buf);
  i32[0] = NEAR_GROUND_CELLS;
  i32[1] = PAVE_SIZE;
  i32[2] = footprints.length;
  i32[3] = plazas.length;
  i32[4] = footways.length;
  f32[5] = NEAR_GROUND_HALF_M;
  f32[6] = NEAR_BLD_DIST_M;
  f32[7] = NEAR_PLAZA_SDF_HALF_M;
  f32[8] = NEAR_FOOTWAY_SDF_HALF_M;

  let w = 9;
  for (const f of footprints) {
    const n = f.length >> 1;
    i32[w++] = n;
    for (let i = 0; i < n * 2; i++) f32[w++] = f[i];
  }
  for (const p of plazas) {
    const n = p.length >> 1;
    i32[w++] = n;
    for (let i = 0; i < n * 2; i++) f32[w++] = p[i];
  }
  for (const fw of footways) {
    const n = fw.pts.length;
    i32[w++] = n;
    f32[w++] = fw.halfW;
    for (let i = 0; i < n; i++) {
      f32[w++] = fw.pts[i].x;
      f32[w++] = fw.pts[i].z;
    }
  }
  return new Uint8Array(buf);
}

/** 포장 텍스처 아래에 붙일 바이트(RGBA, 폭 PAVE_SIZE × NEAR_GROUND_ROWS). 못 받은 타일 자리는 비워 둡니다(그늘 없음). */
export async function buildNearGround(
  lat: number, lon: number, signal?: AbortSignal,
): Promise<Uint8Array> {
  const expectedLen = PAVE_SIZE * NEAR_GROUND_ROWS * 4;
  const [transport, footprints] = await Promise.all([loadNearTransport(lat, lon, signal), loadFootprints(lat, lon, signal)]);
  if (signal?.aborted) return new Uint8Array(expectedLen);
  const nativeOut = await nativeRasterNearGround(() => packNearGroundInput(footprints, transport.plazas, transport.footways));
  if (nativeOut && nativeOut.byteLength === expectedLen) {
    return nativeOut;
  }
  const out = new Uint8Array(expectedLen);
  rasterBuildingDistance(out, PAVE_SIZE, 0, footprints);
  rasterPlazaSdf(out, PAVE_SIZE, 0, transport.plazas);
  rasterFootwaySdf(out, PAVE_SIZE, 0, transport.footways);
  return out;
}
