/**
 * streetProps.ts — 별도 외부 API 없이 MVT 타일만으로 세우는 교차로 신호등(3지 이상 간선도로 교차점, 캔틸레버 암 + 적/녹 렌즈).
 * 나무는 여기서 그리지 않습니다 — 숲은 `utils/terrain/canopyField.ts` 의 덮개.
 *
 * 가로등 3D 인스턴스 파이프라인(WebGL2 LAMP_3D / WebGPU LAMP_MESH_WGSL)과 part ID 를 공유합니다:
 *  0 금속 기둥·암·갓 · 1 가로등 전구 · 4 신호등 함체 · 5 적색등 · 6 녹색등
 */
import { fetchCustomSignalsTile } from '../geo/geoTileRouter';
import type { BridgeMvtLoader } from './bridgeDecks';
import type { UrbanMaskResult } from './mvtTiles';
import { isLeftDrive } from './roadLampAlign';
import { decodeSig1Tile } from './sig1TileCodec';

export interface StreetPropInstances {
  /** (eastM, southM) 쌍 */
  xz: Float32Array;
  /** (dx, dz) 쌍: 도로 중심 쪽 단위 벡터 */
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

  /**
   * 임의의 두 3D 점 사이를 잇는 다각 원기둥/가지 세그먼트.
   * 직교 기저를 구성해 기울어진 줄기·가지를 깔끔한 외향 법선으로 생성합니다.
   */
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

  return { addTaperBox, finish };
}

let cachedSignalProto: PropMeshPrototype | null = null;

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

const SIGNAL_ROAD_CLASSES = new Set(['trunk', 'primary', 'secondary', 'tertiary']);
const SIGNAL_LAYERS = new Set(['transportation']);

/**
 * 이미 캐시된 z=13 MVT transportation 타일에서 3지 이상 간선도로 평면 교차점을 탐지해
 * 실제 그려진 도로(`mask.roadMask`) 연석·횡단보도 바깥 보도 위에 신호등을 정렬·배치합니다.
 * 캔틸레버 암(+X)은 보도에서 차로 안쪽으로 정확히 수직 돌출하도록 맞춥니다.
 */
export async function loadTrafficSignals(
  lat: number,
  lon: number,
  loader: BridgeMvtLoader,
  maxRadiusM = 420,
  signal?: AbortSignal,
  mask?: UrbanMaskResult | null,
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
  const BUCKET_M = 4.0;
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

  /** 교차점 정점에서 폴리라인을 18m 따라가 짧은 모따기/회전차로 조각에 흔들리지 않는 실제 도로 축 방향을 구합니다. */
  const walkDir = (
    pts: readonly { x: number; z: number }[],
    startIdx: number,
    step: 1 | -1,
    targetDistM = 18,
  ): { dx: number; dz: number } | null => {
    const origin = pts[startIdx];
    let acc = 0;
    let initDx = 0;
    let initDz = 0;
    let hasInit = false;
    let endX = origin.x;
    let endZ = origin.z;

    for (let i = startIdx; ; i += step) {
      const next = i + step;
      if (next < 0 || next >= pts.length) break;
      const ax = pts[i].x, az = pts[i].z;
      const bx = pts[next].x, bz = pts[next].z;
      const segDx = bx - ax, segDz = bz - az;
      const segLen = Math.hypot(segDx, segDz);
      if (segLen < 0.2) continue;
      const sux = segDx / segLen, suz = segDz / segLen;
      if (!hasInit || (acc < 4.0 && segLen >= 8.0)) {
        initDx = sux;
        initDz = suz;
        hasInit = true;
      } else if (acc >= 4.0 && initDx * sux + initDz * suz < 0.766) {
        // 40° 이상 급격히 꺾이는 코너 이전까지만 도로 직선 축으로 인정
        break;
      }
      if (acc + segLen >= targetDistM) {
        const t = (targetDistM - acc) / segLen;
        endX = ax + segDx * t;
        endZ = az + segDz * t;
        acc = targetDistM;
        break;
      }
      acc += segLen;
      endX = bx;
      endZ = bz;
    }

    const dx = endX - origin.x;
    const dz = endZ - origin.z;
    const len = Math.hypot(dx, dz);
    if (len < 3.5) return null;
    return { dx: dx / len, dz: dz / len };
  };

  const prebakedJunctions: { x: number; z: number; d2: number; w: number; arms: { dx: number; dz: number; w: number }[] }[] = [];
  const maxR2Init = maxRadiusM * maxRadiusM;

  await Promise.all(
    tiles.map(async (tc) => {
      try {
        // 1순위: 사전 베이킹된 SIG1 타일이 있으면 protobuf 디코딩·walkDir 탐색 없이 교차점 노드를 바로 적재
        const sigRaw = await fetchCustomSignalsTile(tc.z, tc.x, tc.y, signal);
        if (sigRaw && !signal?.aborted) {
          const decoded = decodeSig1Tile(sigRaw);
          if (decoded) {
            for (const jn of decoded.junctions) {
              const x = (jn.lon - lon) * mPerDegLon;
              const z = -(jn.lat - lat) * mPerDegLat;
              const d2 = x * x + z * z;
              if (d2 < 64 || d2 > maxR2Init) continue;
              prebakedJunctions.push({ x, z, d2, w: jn.maxWidthM, arms: jn.arms });
            }
            return;
          }
        }

        // 2순위 폴백: SIG1 미커버 권역 또는 디코드 실패 시 기존 z=13 MVT transportation 탐색
        const raw = await loader.fetchMvtTileRaw(tc);
        if (!raw || signal?.aborted) return;
        const layers = loader.decodeMvtTile(raw, SIGNAL_LAYERS);
        const tr = layers.transportation;
        if (!tr) return;
        const lim2 = (maxRadiusM + 40) ** 2;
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
            for (let i = 0; i < pts.length; i++) {
              const p = pts[i];
              if (p.x * p.x + p.z * p.z > lim2) continue;
              if (i + 1 < pts.length) {
                const fwd = walkDir(pts, i, 1);
                if (fwd) addArm(p.x, p.z, fwd.dx, fwd.dz, w);
              }
              if (i > 0) {
                const bwd = walkDir(pts, i, -1);
                if (bwd) addArm(p.x, p.z, bwd.dx, bwd.dz, w);
              }
            }
          }
        }
      } catch { /* ignore individual tile failure */ }
    }),
  );

  if (signal?.aborted) return null;

  // 실제 그려진 아스팔트 SDF(roadMask: 128 = 연석 경계, >128 = 차도 안, <128 = 보도 밖), 수면, 건물 발자국 검증기
  const road = mask?.roadMask;
  const waterHi = mask?.waterHi;

  const sampleAsphalt = (x: number, z: number): number => {
    if (!road || road.size <= 0) return -1;
    const fx = ((x + road.halfM) / (2 * road.halfM)) * road.size - 0.5;
    const fz = ((z + road.halfM) / (2 * road.halfM)) * road.size - 0.5;
    const x0 = Math.floor(fx), z0 = Math.floor(fz);
    if (x0 < 0 || z0 < 0 || x0 + 1 >= road.size || z0 + 1 >= road.size) return -1;
    const tx = fx - x0, tz = fz - z0;
    const s = road.size;
    const a00 = road.data[(z0 * s + x0)];
    const a10 = road.data[(z0 * s + x0 + 1)];
    const a01 = road.data[((z0 + 1) * s + x0)];
    const a11 = road.data[((z0 + 1) * s + x0 + 1)];
    return (a00 * (1 - tx) + a10 * tx) * (1 - tz) + (a01 * (1 - tx) + a11 * tx) * tz;
  };

  const isInWater = (x: number, z: number): boolean => {
    if (!waterHi || waterHi.size <= 0) return false;
    const u = ((x + waterHi.halfM) / (2 * waterHi.halfM)) * waterHi.size;
    const v = ((z + waterHi.halfM) / (2 * waterHi.halfM)) * waterHi.size;
    const c = Math.floor(u), r = Math.floor(v);
    if (c < 0 || c >= waterHi.size || r < 0 || r >= waterHi.size) return false;
    return waterHi.data[r * waterHi.size + c] > 60;
  };

  const bldBoxes: { minX: number; maxX: number; minZ: number; maxZ: number; ring: Float32Array }[] = [];
  const BLD_CELL = 24;
  const bldGrid = new Map<number, number[]>();
  const bldKey = (cx: number, cz: number) => cx * 65536 + cz;
  if (mask?.footprints) {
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
      const b = { minX: minX - 0.9, maxX: maxX + 0.9, minZ: minZ - 0.9, maxZ: maxZ + 0.9, ring: r };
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

  const isInBuilding = (x: number, z: number): boolean => {
    const bucket = bldGrid.get(bldKey(Math.floor(x / BLD_CELL) + 32768, Math.floor(z / BLD_CELL) + 32768));
    if (!bucket) return false;
    for (let i = 0; i < bucket.length; i++) {
      const b = bldBoxes[bucket[i]];
      if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) {
        if (pointInFlatRing(x, z, b.ring)) return true;
      }
    }
    return false;
  };

  // 3지 이상 교차점만 추려 가까운 순서대로 정렬 (SIG1 사전 베이킹 노드 + MVT 폴백 노드 병합)
  const junctions: { x: number; z: number; d2: number; w: number; arms: { dx: number; dz: number; w: number }[] }[] = [
    ...prebakedJunctions,
  ];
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

  const primarySideSign = isLeftDrive(lat, lon) ? -1 : 1;
  const placedCenters: { x: number; z: number }[] = [];
  const placedPoles: { x: number; z: number }[] = [];
  const xzOut: number[] = [];
  const dirOut: number[] = [];
  const MAX_JUNCTIONS = 42;
  const ALONG_OFFSETS = [0, 2.4, 4.8, -2.0, 7.2];
  const LAT_OFFSETS = [0, 0.9, -0.9, 1.8, 2.7, 3.6, 4.5, 5.4, 6.3, -1.8];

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

    // 가장 넓은 진입로 1개와 그와 가장 직교에 가까운 진입로 1개를 고름 (램프·완만한 분기점은 제외)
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
    if (bestOrth > 0.78) continue;
    placedCenters.push({ x: j.x, z: j.z });

    for (const arm of [a0, a1]) {
      // 교차하는 수직 도로의 반폭 + 횡단보도(약 4.5m) + 여유(1.0m)만큼 뒤로 물러서야 횡단보도/교차로 한복판을 피함
      let crossHalfW = 0;
      for (let i = 0; i < j.arms.length; i++) {
        const o = j.arms[i];
        if (Math.abs(arm.dx * o.dx + arm.dz * o.dz) < 0.60) {
          if (o.w * 0.5 > crossHalfW) crossHalfW = o.w * 0.5;
        }
      }
      if (crossHalfW <= 0) crossHalfW = j.w * 0.5;
      const baseAlong = crossHalfW + 5.5;
      const baseLat = arm.w * 0.5 + 1.15;

      let bestCand: { px: number; pz: number; dirX: number; dirZ: number; score: number } | null = null;
      const sideOrder = [primarySideSign, -primarySideSign];

      for (let si = 0; si < sideOrder.length; si++) {
        const sgn = sideOrder[si];
        // +X=동, +Z=남 기준 진행 방향의 오른쪽 보도 = (-dz, dx), 좌측통행 국가는 반대편
        const curbX = sgn * -arm.dz;
        const curbZ = sgn * arm.dx;
        // 캔틸레버 암(+X)은 보도에서 차로 안쪽(-curb)으로 수직 돌출
        const dirX = -curbX;
        const dirZ = -curbZ;

        for (let ai = 0; ai < ALONG_OFFSETS.length; ai++) {
          const along = baseAlong + ALONG_OFFSETS[ai];
          for (let li = 0; li < LAT_OFFSETS.length; li++) {
            const latOff = baseLat + LAT_OFFSETS[li];
            if (latOff < arm.w * 0.35) continue;
            const px = j.x + arm.dx * along + curbX * latOff;
            const pz = j.z + arm.dz * along + curbZ * latOff;
            if (px * px + pz * pz > maxR2) continue;
            if (isInWater(px, pz) || isInBuilding(px, pz)) continue;

            let poleDup = false;
            for (let p = 0; p < placedPoles.length; p++) {
              if (Math.hypot(px - placedPoles[p].x, pz - placedPoles[p].z) < 11.0) {
                poleDup = true;
                break;
              }
            }
            if (poleDup) continue;

            if (road && road.size > 0) {
              const poleAsph = sampleAsphalt(px, pz);
              // 기둥은 반드시 아스팔트(128) 바깥 보도(<=120) 위에 서야 함
              if (poleAsph < 0 || poleAsph > 120) continue;
              // 교차로 쪽 1.8m 앞도 차도 한복판이 아니어야 횡단보도/모따기 침범을 막음
              const frontAsph = sampleAsphalt(px - arm.dx * 1.8, pz - arm.dz * 1.8);
              if (frontAsph > 142) continue;
              // 캔틸레버 암 끝(3.2m 안쪽)과 중간(1.8m 안쪽)이 실제로 차도 아스팔트 위에 걸려야 함
              const tipAsph = sampleAsphalt(px + dirX * 3.2, pz + dirZ * 3.2);
              const midAsph = sampleAsphalt(px + dirX * 1.8, pz + dirZ * 1.8);
              if (tipAsph < 134 || midAsph < 118) continue;

              // 연석 바로 뒤(poleAsph ≈ 108, 차도 경계에서 약 1.3m 보도 안쪽)일수록 높은 점수
              const curbPenalty = Math.abs(poleAsph - 108) * 0.08;
              const score =
                si * 3.5 +
                Math.abs(ALONG_OFFSETS[ai]) * 0.45 +
                Math.abs(LAT_OFFSETS[li]) * 0.35 +
                curbPenalty +
                (tipAsph < 148 ? 1.5 : 0);
              if (!bestCand || score < bestCand.score) {
                bestCand = { px, pz, dirX, dirZ, score };
              }
            } else {
              bestCand = { px, pz, dirX, dirZ, score: 0 };
              break;
            }
          }
          if (!road && bestCand) break;
        }
        // 주 통행 방향 쪽에서 깔끔한 연석 자리를 찾았으면 반대편 탐색 생략
        if (bestCand && bestCand.score < 3.0) break;
      }

      if (bestCand) {
        placedPoles.push({ x: bestCand.px, z: bestCand.pz });
        xzOut.push(bestCand.px, bestCand.pz);
        dirOut.push(bestCand.dirX, bestCand.dirZ);
      }
    }
  }

  if (xzOut.length === 0) return null;
  return {
    xz: new Float32Array(xzOut),
    dirs: new Float32Array(dirOut),
  };
}
