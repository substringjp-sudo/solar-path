/**
 * streetProps.ts — 별도 외부 API 없이 기존 MVT 타일·도시 마스크만으로 생성하는
 * 근·중거리(420 m 이내) 도시 소품:
 *  1) 교차로 신호등(3지 이상 간선도로 교차점, 캔틸레버 암 + 적/녹 신호 렌즈)
 *  2) 가로수(보도 가로등 사이) + 공원/녹지 나무(landcover R=숲, G=공원·초지)
 *
 * 가로등 3D 인스턴스 파이프라인(WebGL2 LAMP_3D / WebGPU LAMP_MESH_WGSL)의
 * part ID(2=나무기둥, 3=수관, 4=신호등 함체, 5=적색등, 6=녹색등)와
 * dir 벡터 길이 = 인스턴스 스케일 규약을 그대로 공유합니다.
 */
import { deckAt, type BridgeDeck, type BridgeMvtLoader } from './bridgeDecks';
import type { UrbanMaskResult } from './mvtTiles';

export interface StreetPropInstances {
  /** (eastM, southM) 쌍 */
  xz: Float32Array;
  /**
   * (dx, dz) 쌍:
   * - 신호등: 도로 중심 쪽 단위 벡터 (length === 1)
   * - 나무: (scale * cos(angle), scale * sin(angle)) (length === scale ∈ [0.75, 1.35])
   */
  dirs: Float32Array;
}

export interface PropMeshPrototype {
  positions: Float32Array;
  normals: Float32Array;
  parts: Float32Array;
  /** WebGPU 정점 버퍼용 [x, y, z, nx, ny, nz, part] 인터리브 배열 */
  interleaved: Float32Array;
  vertexCount: number;
}

type Vec3 = readonly [number, number, number];

function createProtoBuilder() {
  const pos: number[] = [];
  const norm: number[] = [];
  const parts: number[] = [];

  const pushTri = (a: Vec3, b: Vec3, c: Vec3, n: Vec3, part: number) => {
    for (const p of [a, b, c]) {
      pos.push(p[0], p[1], p[2]);
      norm.push(n[0], n[1], n[2]);
      parts.push(part);
    }
  };

  const pushFaceTri = (a: Vec3, b: Vec3, c: Vec3, part: number) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-6) return;
    nx /= l; ny /= l; nz /= l;
    pushTri(a, b, c, [nx, ny, nz], part);
  };

  const pushQuad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3, n: Vec3, part: number) => {
    pushTri(a, b, c, n, part);
    pushTri(a, c, d, n, part);
  };

  const addTaperBox = (
    x0: number, x1: number,
    y0: number, y1: number,
    z0: number, z1: number,
    topScaleXZ: number,
    part: number,
  ) => {
    const cx = (x0 + x1) * 0.5;
    const cz = (z0 + z1) * 0.5;
    const tx0 = cx + (x0 - cx) * topScaleXZ;
    const tx1 = cx + (x1 - cx) * topScaleXZ;
    const tz0 = cz + (z0 - cz) * topScaleXZ;
    const tz1 = cz + (z1 - cz) * topScaleXZ;

    pushQuad([tx0, y1, tz1], [tx1, y1, tz1], [tx1, y1, tz0], [tx0, y1, tz0], [0, 1, 0], part);
    pushQuad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], part);
    pushQuad([x0, y0, z1], [x1, y0, z1], [tx1, y1, tz1], [tx0, y1, tz1], [0, 0, 1], part);
    pushQuad([x1, y0, z0], [x0, y0, z0], [tx0, y1, tz0], [tx1, y1, tz0], [0, 0, -1], part);
    pushQuad([x1, y0, z1], [x1, y0, z0], [tx1, y1, tz0], [tx1, y1, tz1], [1, 0, 0], part);
    pushQuad([x0, y0, z0], [x0, y0, z1], [tx0, y1, tz1], [tx0, y1, tz0], [-1, 0, 0], part);
  };

  const addCrownCluster = (
    cx: number, cz: number,
    yBot: number, yMid: number, yTop: number,
    rad: number,
    sides: number,
    angleOffset: number,
    part: number,
  ) => {
    const bot: Vec3 = [cx, yBot, cz];
    const top: Vec3 = [cx, yTop, cz];
    const ring: Vec3[] = [];
    for (let i = 0; i < sides; i++) {
      const a = angleOffset + (i / sides) * Math.PI * 2;
      ring.push([cx + Math.cos(a) * rad, yMid, cz + Math.sin(a) * rad]);
    }
    for (let i = 0; i < sides; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % sides];
      // 위쪽 반구 (외향 법선)
      pushFaceTri(a, top, b, part);
      // 아래쪽 반구 (외향 법선)
      pushFaceTri(b, bot, a, part);
    }
  };

  const finish = (): PropMeshPrototype => {
    const vertexCount = pos.length / 3;
    const positions = new Float32Array(pos);
    const normals = new Float32Array(norm);
    const partArr = new Float32Array(parts);
    const interleaved = new Float32Array(vertexCount * 7);
    for (let i = 0; i < vertexCount; i++) {
      const o = i * 7;
      interleaved[o + 0] = positions[i * 3 + 0];
      interleaved[o + 1] = positions[i * 3 + 1];
      interleaved[o + 2] = positions[i * 3 + 2];
      interleaved[o + 3] = normals[i * 3 + 0];
      interleaved[o + 4] = normals[i * 3 + 1];
      interleaved[o + 5] = normals[i * 3 + 2];
      interleaved[o + 6] = partArr[i];
    }
    return { positions, normals, parts: partArr, interleaved, vertexCount };
  };

  return { addTaperBox, addCrownCluster, finish };
}

let cachedTreeProto: PropMeshPrototype | null = null;
let cachedSignalProto: PropMeshPrototype | null = null;

/**
 * 로우폴리 가로수/공원수 원형 메시 (기준 높이 7.4 m).
 * part=2: 갈색 줄기, part=3: 2단 다면체 수관.
 */
export function buildTreePrototype(): PropMeshPrototype {
  if (cachedTreeProto) return cachedTreeProto;
  const b = createProtoBuilder();
  // 줄기 (0 ~ 2.8m, 아래 0.36m → 위 0.22m)
  b.addTaperBox(-0.18, 0.18, 0.0, 2.85, -0.18, 0.18, 0.62, 2.0);
  // 하단 주 수관 (6각 이중뿔)
  b.addCrownCluster(0.0, 0.0, 2.15, 3.95, 6.25, 2.15, 6, 0.15, 3.0);
  // 상단 보조 수관 (약간 어긋나게 겹쳐 자연스러운 실루엣)
  b.addCrownCluster(0.22, -0.16, 4.15, 5.55, 7.40, 1.52, 6, 0.68, 3.0);
  cachedTreeProto = b.finish();
  return cachedTreeProto;
}

/**
 * 교차로 캔틸레버 신호등 원형 메시 (+X 가 도로 안쪽).
 * part=0: 철주/암, part=4: 신호등 함체, part=5: 적색 렌즈, part=6: 녹색 렌즈.
 */
export function buildSignalPrototype(): PropMeshPrototype {
  if (cachedSignalProto) return cachedSignalProto;
  const b = createProtoBuilder();
  // 1) 수직 기둥 (0 ~ 6.2m)
  b.addTaperBox(-0.14, 0.14, 0.0, 6.20, -0.14, 0.14, 0.72, 0.0);
  // 2) 수평 캔틸레버 암 (+X 로 4.3m)
  b.addTaperBox(0.04, 4.30, 5.55, 5.75, -0.09, 0.09, 1.0, 0.0);
  // 3) 차량용 3구 가로 신호등 함체
  b.addTaperBox(1.85, 3.65, 5.38, 5.92, -0.20, 0.20, 1.0, 4.0);
  // 4) 적색·녹색 렌즈 (양면 ±Z 로 살짝 돌출해 어느 방향에서 봐도 시인성 확보)
  b.addTaperBox(2.02, 2.38, 5.50, 5.80, 0.20, 0.25, 1.0, 5.0);
  b.addTaperBox(2.02, 2.38, 5.50, 5.80, -0.25, -0.20, 1.0, 5.0);
  b.addTaperBox(3.12, 3.48, 5.50, 5.80, 0.20, 0.25, 1.0, 6.0);
  b.addTaperBox(3.12, 3.48, 5.50, 5.80, -0.25, -0.20, 1.0, 6.0);
  // 5) 기둥 측면 보행자 신호 함체
  b.addTaperBox(0.14, 0.42, 2.85, 3.45, -0.15, 0.15, 1.0, 4.0);
  cachedSignalProto = b.finish();
  return cachedSignalProto;
}

function hash2(x: number, z: number): number {
  const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

function pointInFlatRing(px: number, pz: number, ring: Float32Array): boolean {
  let inside = false;
  const n = ring.length >>> 1;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2], zi = ring[i * 2 + 1];
    const xj = ring[j * 2], zj = ring[j * 2 + 1];
    if ((zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-9) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * UrbanMaskResult 에서 보도 가로수(가로등 사이)와 공원·녹지 나무 좌표를 절차적으로 추출합니다.
 * 물, 아스팔트 차도, 건물 발자국, 다리·고가 상판 위는 모두 자동으로 제외합니다.
 */
export function extractStreetTrees(
  mask: UrbanMaskResult | null | undefined,
  decks: readonly BridgeDeck[] | null | undefined,
  maxRadiusM = 420,
): StreetPropInstances | null {
  if (!mask) return null;
  const maxR2 = maxRadiusM * maxRadiusM;
  const pave = mask.pave;
  const waterHi = mask.waterHi;
  const lc = mask.landcover;
  const lcSize = mask.size;
  const lcHalfM = mask.halfM;

  // 근거리 건물 발자국 AABB 선계산 (마진 1.2m) + 24m 공간 해시
  const bldBoxes: { minX: number; maxX: number; minZ: number; maxZ: number; ring: Float32Array }[] = [];
  const BLD_CELL = 24;
  const bldGrid = new Map<number, number[]>();
  const bldKey = (cx: number, cz: number) => cx * 65536 + cz;
  if (mask.footprints) {
    const lim = maxRadiusM + 40;
    for (let i = 0; i < mask.footprints.length; i++) {
      const r = mask.footprints[i];
      if (r.length < 6) continue;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let k = 0; k + 1 < r.length; k += 2) {
        const x = r[k], z = r[k + 1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      if (maxX < -lim || minX > lim || maxZ < -lim || minZ > lim) continue;
      const b = { minX: minX - 1.2, maxX: maxX + 1.2, minZ: minZ - 1.2, maxZ: maxZ + 1.2, ring: r };
      const idx = bldBoxes.length;
      bldBoxes.push(b);
      const x0 = Math.floor(b.minX / BLD_CELL) + 32768;
      const x1 = Math.floor(b.maxX / BLD_CELL) + 32768;
      const z0 = Math.floor(b.minZ / BLD_CELL) + 32768;
      const z1 = Math.floor(b.maxZ / BLD_CELL) + 32768;
      for (let cz = z0; cz <= z1; cz++) {
        for (let cx = x0; cx <= x1; cx++) {
          const k = bldKey(cx, cz);
          let arr = bldGrid.get(k);
          if (!arr) { arr = []; bldGrid.set(k, arr); }
          arr.push(idx);
        }
      }
    }
  }

  const isClear = (x: number, z: number): boolean => {
    const r2 = x * x + z * z;
    if (r2 < 36 || r2 > maxR2) return false;
    if (waterHi && waterHi.size > 0) {
      const u = ((x + waterHi.halfM) / (2 * waterHi.halfM)) * waterHi.size;
      const v = ((z + waterHi.halfM) / (2 * waterHi.halfM)) * waterHi.size;
      const c = Math.floor(u), r = Math.floor(v);
      if (c >= 0 && c < waterHi.size && r >= 0 && r < waterHi.size) {
        if (waterHi.data[r * waterHi.size + c] > 60) return false;
      }
    }
    if (pave && pave.size > 0) {
      const u = ((x + pave.halfM) / (2 * pave.halfM)) * pave.size;
      const v = ((z + pave.halfM) / (2 * pave.halfM)) * pave.size;
      const c = Math.floor(u), r = Math.floor(v);
      if (c >= 0 && c < pave.size && r >= 0 && r < pave.size) {
        const asphalt = pave.data[(r * pave.size + c) * 2 + 1];
        if (asphalt > 120) return false;
      }
    }
    if (decks && decks.length > 0 && deckAt(decks, x, z, 3.5)) return false;
    const bucket = bldGrid.get(bldKey(Math.floor(x / BLD_CELL) + 32768, Math.floor(z / BLD_CELL) + 32768));
    if (bucket) {
      for (let i = 0; i < bucket.length; i++) {
        const b = bldBoxes[bucket[i]];
        if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) {
          if (pointInFlatRing(x, z, b.ring)) return false;
        }
      }
    }
    return true;
  };

  const MAX_TREES = 900;
  const CELL = 11.5;
  const occupied = new Set<number>();
  const cellKey = (x: number, z: number) => Math.floor(x / CELL) * 100003 + Math.floor(z / CELL);
  const xzOut: number[] = [];
  const dirOut: number[] = [];

  const tryPlace = (x: number, z: number, minScale: number, maxScale: number): boolean => {
    if (xzOut.length / 2 >= MAX_TREES) return false;
    const gx = Math.floor(x / CELL), gz = Math.floor(z / CELL);
    const k = gx * 100003 + gz;
    if (occupied.has(k)) return false;
    if (!isClear(x, z)) return false;
    occupied.add(k);
    const h1 = hash2(x, z);
    const h2 = hash2(x + 17.3, z - 31.7);
    const scale = minScale + (maxScale - minScale) * h1;
    const ang = h2 * Math.PI * 2;
    xzOut.push(x, z);
    dirOut.push(Math.cos(ang) * scale, Math.sin(ang) * scale);
    return true;
  };

  // 1) 보도 가로수 — 가로등 사이(도로 접선 방향 ±11.5m, 보도 안쪽으로 0.9m)
  if (mask.lamps && mask.lampDirs && mask.lamps.length >= 2) {
    const lamps = mask.lamps;
    const dirs = mask.lampDirs;
    for (let i = 0; i + 1 < lamps.length; i += 2) {
      const lx = lamps[i], lz = lamps[i + 1];
      if (lx * lx + lz * lz > (maxRadiusM + 20) * (maxRadiusM + 20)) continue;
      let fx = dirs[i] ?? 1, fz = dirs[i + 1] ?? 0;
      const fl = Math.hypot(fx, fz);
      if (fl > 1e-3) { fx /= fl; fz /= fl; } else { fx = 1; fz = 0; }
      const tx = -fz, tz = fx;
      for (const sgn of [1, -1]) {
        const px = lx - fx * 0.9 + tx * 11.5 * sgn;
        const pz = lz - fz * 0.9 + tz * 11.5 * sgn;
        tryPlace(px, pz, 0.78, 1.18);
      }
    }
  }

  // 2) 공원 · 녹지 · 숲 나무 (landcover R=숲, G=공원·초지)
  if (lc && lcSize > 0 && lc.length >= lcSize * lcSize * 4) {
    const step = 16;
    const lim = Math.floor(maxRadiusM / step) * step;
    for (let gz = -lim; gz <= lim; gz += step) {
      for (let gx = -lim; gx <= lim; gx += step) {
        if (xzOut.length / 2 >= MAX_TREES) break;
        const jx = (hash2(gx * 0.73, gz * 1.19) - 0.5) * 10.5;
        const jz = (hash2(gx * 1.41 + 9.2, gz * 0.67 - 5.1) - 0.5) * 10.5;
        const x = gx + jx;
        const z = gz + jz;
        if (x * x + z * z > maxR2) continue;
        const u = ((x + lcHalfM) / (2 * lcHalfM)) * lcSize;
        const v = ((z + lcHalfM) / (2 * lcHalfM)) * lcSize;
        const c = Math.floor(u), r = Math.floor(v);
        if (c < 0 || c >= lcSize || r < 0 || r >= lcSize) continue;
        const o = (r * lcSize + c) * 4;
        const forest = lc[o];
        const grass = lc[o + 1];
        if (forest < 105 && grass < 115) continue;
        const prob = forest >= 105 ? 0.68 : 0.40;
        if (hash2(gx * 2.13 + 3.1, gz * 1.77 + 7.9) > prob) continue;
        tryPlace(x, z, 0.85, 1.35);
      }
      if (xzOut.length / 2 >= MAX_TREES) break;
    }
  }

  if (xzOut.length === 0) return null;
  return {
    xz: new Float32Array(xzOut),
    dirs: new Float32Array(dirOut),
  };
}

const SIGNAL_ROAD_CLASSES = new Set(['trunk', 'primary', 'secondary', 'tertiary']);
const SIGNAL_LAYERS = new Set(['transportation']);

/**
 * 이미 캐시된 z=13 MVT transportation 타일에서 3지 이상 간선도로 평면 교차점을 탐지해
 * 모서리 신호등(좌표 + 도로 중심 쪽 단위 방향)을 배치합니다.
 */
export async function loadTrafficSignals(
  lat: number,
  lon: number,
  loader: BridgeMvtLoader,
  maxRadiusM = 420,
  signal?: AbortSignal,
): Promise<StreetPropInstances | null> {
  const tiles = loader.tileListForRadius(lat, lon, maxRadiusM + 80, 13);
  const mPerDegLat = 111320;
  const mPerDegLon = 111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));

  interface NodeInfo {
    xSum: number;
    zSum: number;
    count: number;
    maxWidthM: number;
    arms: { dx: number; dz: number; w: number }[];
  }
  const nodes = new Map<number, NodeInfo>();
  const BUCKET_M = 6.0;
  const nodeKey = (x: number, z: number) => Math.round(x / BUCKET_M) * 100003 + Math.round(z / BUCKET_M);

  const addArm = (x: number, z: number, dx: number, dz: number, w: number) => {
    const k = nodeKey(x, z);
    let info = nodes.get(k);
    if (!info) {
      info = { xSum: 0, zSum: 0, count: 0, maxWidthM: w, arms: [] };
      nodes.set(k, info);
    }
    info.xSum += x;
    info.zSum += z;
    info.count += 1;
    if (w > info.maxWidthM) info.maxWidthM = w;
    // 이미 비슷한 방향(22° 이내)의 arm 이 있으면 중복 등록하지 않음
    for (let i = 0; i < info.arms.length; i++) {
      if (info.arms[i].dx * dx + info.arms[i].dz * dz > 0.927) {
        if (w > info.arms[i].w) info.arms[i].w = w;
        return;
      }
    }
    info.arms.push({ dx, dz, w });
  };

  await Promise.all(
    tiles.map(async (tc) => {
      try {
        const raw = await loader.fetchMvtTileRaw(tc);
        if (!raw || signal?.aborted) return;
        const layers = loader.decodeMvtTile(raw, SIGNAL_LAYERS);
        const tr = layers.transportation;
        if (!tr) return;
        for (const f of tr.features) {
          if (f.type !== 2) continue;
          const br = String(f.props.brunnel ?? '');
          if (br === 'bridge' || br === 'tunnel') continue;
          const cls = String(f.props.class ?? '').toLowerCase();
          if (!SIGNAL_ROAD_CLASSES.has(cls)) continue;
          const w = loader.roadWidthM[cls] ?? 10;
          if (w < 10) continue;

          for (const line of f.rings) {
            if (line.length < 2) continue;
            const pts: { x: number; z: number }[] = [];
            for (let i = 0; i < line.length; i++) {
              const ll = loader.tilePointToLonLat(tc.x, tc.y, tc.z, line[i].x, line[i].y, tr.extent ?? 4096);
              pts.push({
                x: (ll.lon - lon) * mPerDegLon,
                z: -(ll.lat - lat) * mPerDegLat,
              });
            }
            for (let i = 0; i + 1 < pts.length; i++) {
              const a = pts[i], b = pts[i + 1];
              const dx = b.x - a.x, dz = b.z - a.z;
              const len = Math.hypot(dx, dz);
              if (len < 2.0) continue;
              const ux = dx / len, uz = dz / len;
              if (a.x * a.x + a.z * a.z <= (maxRadiusM + 40) ** 2) {
                addArm(a.x, a.z, ux, uz, w);
              }
              if (b.x * b.x + b.z * b.z <= (maxRadiusM + 40) ** 2) {
                addArm(b.x, b.z, -ux, -uz, w);
              }
            }
          }
        }
      } catch { /* ignore individual tile failure */ }
    }),
  );

  if (signal?.aborted) return null;

  // 3지 이상 교차점만 추려 가까운 순서대로 정렬
  const junctions: { x: number; z: number; d2: number; w: number; arms: { dx: number; dz: number; w: number }[] }[] = [];
  const maxR2 = maxRadiusM * maxRadiusM;
  for (const info of nodes.values()) {
    if (info.arms.length < 3) continue;
    const x = info.xSum / info.count;
    const z = info.zSum / info.count;
    const d2 = x * x + z * z;
    if (d2 < 64 || d2 > maxR2) continue;
    junctions.push({ x, z, d2, w: info.maxWidthM, arms: info.arms });
  }
  junctions.sort((a, b) => a.d2 - b.d2);

  const placedCenters: { x: number; z: number }[] = [];
  const xzOut: number[] = [];
  const dirOut: number[] = [];
  const MAX_JUNCTIONS = 42;

  for (const j of junctions) {
    if (placedCenters.length >= MAX_JUNCTIONS) break;
    let tooClose = false;
    for (let i = 0; i < placedCenters.length; i++) {
      if (Math.hypot(j.x - placedCenters[i].x, j.z - placedCenters[i].z) < 26) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;
    placedCenters.push({ x: j.x, z: j.z });

    // 가장 넓은 진입로 1개와 그와 가장 직교에 가까운 진입로 1개를 골라 대각 모서리 2곳에 신호등 설치
    const sortedArms = [...j.arms].sort((a, b) => b.w - a.w);
    const a0 = sortedArms[0];
    let a1 = sortedArms[1];
    let bestOrth = Infinity;
    for (let i = 1; i < sortedArms.length; i++) {
      const dotAbs = Math.abs(a0.dx * sortedArms[i].dx + a0.dz * sortedArms[i].dz);
      if (dotAbs < bestOrth) {
        bestOrth = dotAbs;
        a1 = sortedArms[i];
      }
    }

    for (const arm of [a0, a1]) {
      // 도로 진행 방향의 오른쪽 보도 모서리에 기둥을 세우고, 암(+X)이 도로 안쪽을 가로지르도록 방향 설정
      const halfW = arm.w * 0.5 + 1.4;
      const rightX = -arm.dz;
      const rightZ = arm.dx;
      const px = j.x + arm.dx * (halfW + 1.2) + rightX * halfW;
      const pz = j.z + arm.dz * (halfW + 1.2) + rightZ * halfW;
      if (px * px + pz * pz > maxR2) continue;
      xzOut.push(px, pz);
      // 캔틸레버 암은 보도에서 도로 안쪽(-right)으로 뻗음
      dirOut.push(-rightX, -rightZ);
    }
  }

  if (xzOut.length === 0) return null;
  return {
    xz: new Float32Array(xzOut),
    dirs: new Float32Array(dirOut),
  };
}
