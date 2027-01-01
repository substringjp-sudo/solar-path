/**
 * SatelliteBridgeSlotPool.ts — 3D 위성 브릿지용 더블버퍼 지형 슬롯 생성·고도/육지바다/도시맵 패킹·위성 타일 LRU 스티칭·외곽 곡면 지구 메쉬 헬퍼.
 */
import * as THREE from 'three';
import { loadTextureAsync } from 'expo-three';
import { NetGate } from '../../utils/netGate';
import { LAND_SDF_PNG_B64 } from '../../utils/terrain/landMaskData';
import { decodeGrayPng, hasNightLightData, lightAt, sampleNightByte, type NightLights } from '../../utils/buildings/cityLightMap';
import { fromBase64, getCachedNightLights } from '../../utils/buildings/nightLightsAsset';
import { getSatTileUri } from '../../utils/terrain/satTileCache';
import {
  HI_HEIGHT_PX,
  REGIONAL_BLOCK_SIDE,
  REGIONAL_GRID_H,
  REGIONAL_GRID_W,
  blockTileJobs,
  buildRegionalBlockSpecAtZoom,
  getRegularGridIndices,
  type RegionalBlockSpec,
  type RegionalTerrainMeshData,
} from '../../utils/terrain/regionalReliefMesh';
import { createGlobalCloudUniforms } from '../../utils/weather/globalCloudGrid';
import { REGIONAL_TERRAIN_FRAG, REGIONAL_TERRAIN_VERT } from './SatelliteBridgeShaders';

export interface TerrainSlot {
  geo: THREE.BufferGeometry;
  mat: THREE.ShaderMaterial;
  mesh: THREE.Mesh;
  satTarget: THREE.WebGLRenderTarget;
  elevTex: THREE.DataTexture;
  hiTex: THREE.DataTexture;
  /** 미리 구운 조명(satelliteLightBake.ts) */
  lightTarget: THREE.WebGLRenderTarget;
  /** 메시(고도)를 바꿀 때마다 1 증가 — 조명 다시 굽기 판단용 */
  meshVer: number;
  block: RegionalBlockSpec | null;
}

const SAT_TARGET_PX = 1536;
/** 미리 구운 조명 텍스처 한 변(satelliteLightBake.ts) */
const LIGHT_BAKE_PX = 512;
const MAX_SAT_TILE_CACHE = 96;
/** 블록을 보이기 전 타일을 기다리는 최대 시간. 넘으면 먼저 보이고 늦은 타일은 도착하는 대로 덧그린다. */
const WAIT_FIRST_MS = 1200;
const GLOBAL_MASK_W = 720;
const GLOBAL_MASK_H = 360;

let cachedLandSdf: NightLights | null = null;

function getLandSdfMap(): NightLights | null {
  if (cachedLandSdf) return cachedLandSdf;
  try {
    cachedLandSdf = decodeGrayPng(fromBase64(LAND_SDF_PNG_B64));
  } catch {
    cachedLandSdf = null;
  }
  return cachedLandSdf;
}

function sampleGrayBilinear(m: NightLights, lat: number, lon: number): number {
  const fx = ((lon + 180) / 360) * m.w - 0.5;
  const fy = ((90 - lat) / 180) * m.h - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.max(0, Math.min(m.h - 2, Math.floor(fy)));
  const u = fx - x0;
  const v = Math.min(1, Math.max(0, fy - y0));
  const at = (x: number, y: number) => sampleNightByte(m, x, y);
  const top = at(x0, y0) * (1 - u) + at(x0 + 1, y0) * u;
  const bot = at(x0, y0 + 1) * (1 - u) + at(x0 + 1, y0 + 1) * u;
  return top * (1 - v) + bot * v;
}

function activeNightLights(): NightLights | null {
  const nl = getCachedNightLights();
  return hasNightLightData(nl) ? nl : null;
}

let globalMask: { buf: Uint8Array; valid: boolean; urban: boolean } | null = null;
function writeMaskUrban(buf: Uint8Array, nl: NightLights): void {
  for (let y = 0; y < GLOBAL_MASK_H; y++) {
    const lat = 90 - ((y + 0.5) / GLOBAL_MASK_H) * 180;
    for (let x = 0; x < GLOBAL_MASK_W; x++) {
      const lon = -180 + ((x + 0.5) / GLOBAL_MASK_W) * 360;
      buf[(y * GLOBAL_MASK_W + x) * 4 + 1] = Math.min(255, Math.round(Math.sqrt(lightAt(nl, lat, lon)) * 255));
    }
  }
}
/** 전역 마스크는 장소와 무관하므로 한 번만 만들어 계속 쓴다. 오르기 전에 미리 불러 두면 상승 중에 멈추지 않는다. */
export function prepareGlobalMask(): { buf: Uint8Array; valid: boolean; urban: boolean } {
  if (!globalMask) {
    const buf = new Uint8Array(GLOBAL_MASK_W * GLOBAL_MASK_H * 4);
    const sdf = getLandSdfMap();
    for (let y = 0; y < GLOBAL_MASK_H; y++) {
      const lat = 90 - ((y + 0.5) / GLOBAL_MASK_H) * 180;
      for (let x = 0; x < GLOBAL_MASK_W; x++) {
        const lon = -180 + ((x + 0.5) / GLOBAL_MASK_W) * 360;
        const i = (y * GLOBAL_MASK_W + x) * 4;
        buf[i] = sdf ? Math.round(sampleGrayBilinear(sdf, lat, lon)) : 128;
        buf[i + 3] = 255;
      }
    }
    globalMask = { buf, valid: Boolean(sdf), urban: false };
  }
  const nl = globalMask.urban ? null : activeNightLights();
  if (nl) { writeMaskUrban(globalMask.buf, nl); globalMask.urban = true; }
  return globalMask;
}

/** 720×360 전역 육지/바다 SDF(R) + 도시 밀도(G) 텍스처 생성 (외곽 곡면 지구 지평선 스커트용). */
export function createGlobalMaskTexture(): { tex: THREE.DataTexture; valid: boolean } {
  const { buf, valid } = prepareGlobalMask();
  const tex = new THREE.DataTexture(buf, GLOBAL_MASK_W, GLOBAL_MASK_H, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.flipY = false;
  tex.needsUpdate = true;
  return { tex, valid };
}

/** 비동기 로드된 NightLights 도시 밀도를 외곽 지구 마스크 텍스처의 G 채널에 갱신. */
export function updateGlobalMaskUrbanChannel(tex: THREE.DataTexture): boolean {
  if (!prepareGlobalMask().urban) return false;
  tex.needsUpdate = true;
  return true;
}

/** 반경 5,800km 실제 구면 지구 곡면 스커트 메쉬(+Y 위쪽 법선 와인딩, 지평선 끝까지 검은 여백 0%). */
export function buildOuterEarthGeometry(): THREE.BufferGeometry {
  const RINGS = 48;
  const SEGS = 72;
  const R_EARTH = 6371;
  const MAX_R_KM = 5800;
  const verts = (RINGS + 1) * (SEGS + 1);
  const pos = new Float32Array(verts * 3);
  const idx: number[] = [];

  for (let r = 0; r <= RINGS; r++) {
    const t = r / RINGS;
    const radKm = MAX_R_KM * t * t;
    const yKm = Math.sqrt(Math.max(0, R_EARTH * R_EARTH - radKm * radKm)) - R_EARTH - 0.14;
    for (let s = 0; s <= SEGS; s++) {
      const ang = (s / SEGS) * Math.PI * 2;
      const vi = r * (SEGS + 1) + s;
      pos[vi * 3] = Math.cos(ang) * radKm;
      pos[vi * 3 + 1] = yKm;
      pos[vi * 3 + 2] = Math.sin(ang) * radKm;
    }
  }
  for (let r = 0; r < RINGS; r++) {
    for (let s = 0; s < SEGS; s++) {
      const a = r * (SEGS + 1) + s;
      const b = a + 1;
      const c = (r + 1) * (SEGS + 1) + s;
      const d = c + 1;
      // +Y 상향 법선(CCW) 와인딩
      idx.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(idx);
  return geo;
}

const _raycaster = new THREE.Raycaster();
const _rayNdc = new THREE.Vector2();
const _rayOrigin = new THREE.Vector3();

/** 화면 NDC 점의 시선이 지구 구면(중심 (0,−R,0))과 만나는 점(km). 평면이 아니라 구면이라 높은 기울기에서도 맞는다. 지평선 너머면 null. */
export function screenRayToEarthKm(camera: THREE.Camera, ndcX: number, ndcY: number, out?: THREE.Vector3): THREE.Vector3 | null {
  const R = 6371;
  _rayNdc.set(ndcX, ndcY);
  _raycaster.setFromCamera(_rayNdc, camera);
  const d = _raycaster.ray.direction;
  _rayOrigin.copy(_raycaster.ray.origin);
  _rayOrigin.y += R;
  const bq = _rayOrigin.dot(d);
  const disc = bq * bq - (_rayOrigin.dot(_rayOrigin) - R * R);
  if (disc < 0) return null;
  const t = -bq - Math.sqrt(disc);
  if (t <= 0) return null;
  return (out ?? new THREE.Vector3()).copy(_raycaster.ray.origin).addScaledVector(d, t);
}

/** 3D 지면 레이캐스트 팬 델타를 카메라 중심 거리 축척 기준으로 축별 상한 제한해 낮은 각도 원근 폭주를 막습니다. */
export function computeClampedGroundPanKm(
  p0: THREE.Vector3 | null,
  p1: THREE.Vector3 | null,
  dxPx: number,
  dyPx: number,
  targetKmPerPx: number,
  yawRad: number,
  fovZoom: number,
  maxStep: number,
): { dx: number; dz: number } {
  const dPx = Math.hypot(dxPx, dyPx);
  const sinY = Math.sin(yawRad), cosY = Math.cos(yawRad);
  const rightX = cosY, rightZ = sinY, fwdX = sinY, fwdZ = -cosY;
  const sRight = -dxPx * targetKmPerPx, sFwd = dyPx * targetKmPerPx;
  let cRight = sRight, cFwd = sFwd;
  if (p0 && p1) {
    const rx = p0.x - p1.x, rz = p0.z - p1.z;
    const baseFloor = (dPx * targetKmPerPx * 0.25) / Math.sqrt(Math.max(0.5, Math.min(4.0, fovZoom)));
    const limRight = Math.max(Math.abs(sRight) * 1.25, baseFloor);
    const limFwd = Math.max(Math.abs(sFwd) * 1.35, baseFloor);
    cRight = Math.max(-limRight, Math.min(limRight, rx * rightX + rz * rightZ));
    cFwd = Math.max(-limFwd, Math.min(limFwd, rx * fwdX + rz * fwdZ));
  }
  return {
    dx: Math.max(-maxStep, Math.min(maxStep, cRight * rightX + cFwd * fwdX)),
    dz: Math.max(-maxStep, Math.min(maxStep, cRight * rightZ + cFwd * fwdZ)),
  };
}

const CLOUD_GRID_N = 48;

/** 구름 캐노피 평면 격자(spanKm 정사각, 높이는 정점 셰이더가 구면 곡률에 맞춰 올림). */
export function buildCloudCanopyGeometry(spanKm: number): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const vc = CLOUD_GRID_N * CLOUD_GRID_N;
  const pos = new Float32Array(vc * 3);
  const uv = new Float32Array(vc * 2);
  const inv = 1 / (CLOUD_GRID_N - 1);
  for (let iy = 0; iy < CLOUD_GRID_N; iy++) {
    const v = iy * inv;
    const z = (v - 0.5) * spanKm;
    for (let ix = 0; ix < CLOUD_GRID_N; ix++) {
      const u = ix * inv;
      const idx = iy * CLOUD_GRID_N + ix;
      pos[idx * 3] = (u - 0.5) * spanKm;
      pos[idx * 3 + 1] = 0;
      pos[idx * 3 + 2] = z;
      uv[idx * 2] = u;
      uv[idx * 2 + 1] = v;
    }
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(getRegularGridIndices(CLOUD_GRID_N, CLOUD_GRID_N), 1));
  return geo;
}

export function createTerrainSlot(
  _maxAniso: number,
  sunDir: THREE.Vector3,
  sunAltDeg: number,
  windTex: THREE.Texture | null,
  monthF: number,
  satTargetPx: number = SAT_TARGET_PX,
): TerrainSlot {
  const satTarget = new THREE.WebGLRenderTarget(satTargetPx, satTargetPx, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: false,
    stencilBuffer: false,
  });
  satTarget.texture.generateMipmaps = false;
  satTarget.texture.anisotropy = 1;
  satTarget.texture.wrapS = THREE.ClampToEdgeWrapping;
  satTarget.texture.wrapT = THREE.ClampToEdgeWrapping;

  const elevTex = new THREE.DataTexture(
    new Uint8Array(REGIONAL_GRID_W * REGIONAL_GRID_H * 4),
    REGIONAL_GRID_W,
    REGIONAL_GRID_H,
    THREE.RGBAFormat,
  );
  elevTex.minFilter = THREE.LinearFilter;
  elevTex.magFilter = THREE.LinearFilter;
  elevTex.wrapS = THREE.ClampToEdgeWrapping;
  elevTex.wrapT = THREE.ClampToEdgeWrapping;
  elevTex.flipY = false;

  const hiTex = new THREE.DataTexture(new Uint8Array(HI_HEIGHT_PX * HI_HEIGHT_PX * 4), HI_HEIGHT_PX, HI_HEIGHT_PX, THREE.RGBAFormat);
  hiTex.minFilter = THREE.LinearFilter;
  hiTex.magFilter = THREE.LinearFilter;
  hiTex.wrapS = THREE.ClampToEdgeWrapping;
  hiTex.wrapT = THREE.ClampToEdgeWrapping;
  hiTex.generateMipmaps = false;
  hiTex.flipY = false;

  const lightTarget = new THREE.WebGLRenderTarget(LIGHT_BAKE_PX, LIGHT_BAKE_PX, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false, stencilBuffer: false });
  lightTarget.texture.generateMipmaps = false;
  const geo = new THREE.BufferGeometry();
  geo.setIndex(new THREE.BufferAttribute(getRegularGridIndices(REGIONAL_GRID_W, REGIONAL_GRID_H), 1));

  const mat = new THREE.ShaderMaterial({
    vertexShader: REGIONAL_TERRAIN_VERT,
    fragmentShader: REGIONAL_TERRAIN_FRAG,
    transparent: true,
    depthWrite: true,
    uniforms: {
      uSatTex: { value: satTarget.texture },
      uSatValid: { value: 0 },
      uElevTex: { value: elevTex },
      uElevValid: { value: 0 },
      uHiElevTex: { value: hiTex },
      uHiValid: { value: 0 },
      uVertExag: { value: 2.0 },
      uBlockOffsetKm: { value: new THREE.Vector2(0, 0) },
      uCityTex: { value: hiTex },
      uCityWin: { value: new THREE.Vector3(0, 0, 1) },
      uCityOn: { value: 0 }, uCityShadowTex: { value: null }, uCityShadowValid: { value: 0 },
      uLightTex: { value: lightTarget.texture },
      uLightValid: { value: 0 },
      uCloudAltKm: { value: 14.0 },
      uLayerAlpha: { value: 1.0 },
      uSunDir: { value: sunDir.clone() },
      uSunAltDeg: { value: sunAltDeg },
      uCamPosKm: { value: new THREE.Vector3(0, 120, 0) },
      uSpanKm: { value: 400 },
      uTiltFrac: { value: 0.7 },
      uWindTex: { value: windTex },
      uWindValid: { value: windTex ? 1 : 0 },
      uMonthF: { value: monthF },
      uBlockLatRange: { value: new THREE.Vector2(35, 39) },
      uBlockLonRange: { value: new THREE.Vector2(125, 129) },
      ...createGlobalCloudUniforms(),
    },
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.visible = false;
  return { geo, mat, mesh, satTarget, elevTex, hiTex, lightTarget, meshVer: 0, block: null };
}

/** 슬롯 elevTex 의 B 채널(도시 밀도)만 빠르게 갱신. */
export function refreshSlotUrbanChannel(slot: TerrainSlot): boolean {
  const nl = activeNightLights();
  const b = slot.block;
  if (!nl || !b) return false;
  const elevBuf = slot.elevTex.image.data as Uint8Array;
  const invW = 1 / (REGIONAL_GRID_W - 1);
  const invH = 1 / (REGIONAL_GRID_H - 1);
  for (let iy = 0; iy < REGIONAL_GRID_H; iy++) {
    const lat = b.maxLat - iy * invH * (b.maxLat - b.minLat);
    for (let ix = 0; ix < REGIONAL_GRID_W; ix++) {
      const lon = b.minLon + ix * invW * (b.maxLon - b.minLon);
      const i = iy * REGIONAL_GRID_W + ix;
      elevBuf[i * 4 + 2] = Math.min(255, Math.round(Math.sqrt(lightAt(nl, lat, lon)) * 255));
    }
  }
  slot.elevTex.needsUpdate = true;
  return true;
}

export function applyMeshToTerrainSlot(slot: TerrainSlot, data: RegionalTerrainMeshData): void {
  slot.meshVer++;
  slot.geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  slot.geo.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  slot.geo.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
  slot.geo.setAttribute('aElev', new THREE.BufferAttribute(data.elevs, 1));
  slot.geo.computeBoundingSphere();

  const b = data.block;
  const elevBuf = slot.elevTex.image.data as Uint8Array;
  const scale = 65535 / 9000;
  const sdf = getLandSdfMap();
  const nl = activeNightLights();
  const invW = 1 / (REGIONAL_GRID_W - 1);
  const invH = 1 / (REGIONAL_GRID_H - 1);

  for (let iy = 0; iy < REGIONAL_GRID_H; iy++) {
    const lat = b.maxLat - iy * invH * (b.maxLat - b.minLat);
    for (let ix = 0; ix < REGIONAL_GRID_W; ix++) {
      const lon = b.minLon + ix * invW * (b.maxLon - b.minLon);
      const i = iy * REGIONAL_GRID_W + ix;
      const q = Math.max(0, Math.min(65535, Math.round(data.elevs[i] * scale)));
      elevBuf[i * 4] = (q >> 8) & 0xff;
      elevBuf[i * 4 + 1] = q & 0xff;
      elevBuf[i * 4 + 2] = nl ? Math.min(255, Math.round(Math.sqrt(lightAt(nl, lat, lon)) * 255)) : 0;
      elevBuf[i * 4 + 3] = sdf ? Math.round(sampleGrayBilinear(sdf, lat, lon)) : 140;
    }
  }
  slot.elevTex.needsUpdate = true;

  const hi = data.hiHeight;
  if (hi && hi.rgba.length === (slot.hiTex.image.data as Uint8Array).length) {
    (slot.hiTex.image.data as Uint8Array).set(hi.rgba);
    slot.hiTex.needsUpdate = true;
    slot.mat.uniforms.uHiValid.value = 1;
  } else {
    slot.mat.uniforms.uHiValid.value = 0;
  }

  const cloudAltKm = Math.max(8, Math.min(24, b.spanKm * 0.032));
  slot.block = b;
  slot.mat.uniforms.uElevValid.value = data.hasDem ? 1 : 0;
  slot.mat.uniforms.uSpanKm.value = b.spanKm;
  slot.mat.uniforms.uCloudAltKm.value = cloudAltKm;
  slot.mat.uniforms.uBlockLatRange.value.set(b.minLat, b.maxLat);
  slot.mat.uniforms.uBlockLonRange.value.set(b.minLon, b.maxLon);
}

/** 개별 Esri 위성 타일 텍스처 LRU 캐시 + 7×7 GPU 스티칭 컨트롤러. */
export class SatelliteTileStitcher {
  private cache = new Map<string, THREE.Texture>();
  private inFlight = new Map<string, Promise<THREE.Texture | null>>();
  private prefetchQueue: Array<{ z: number; tx: number; ty: number }> = [];
  private prefetchQueuedKeys = new Set<string>();
  private prefetchWorkers = 0;
  private disposed = false;
  private stitchSeq = new WeakMap<TerrainSlot, number>();
  private lateRafs = new Set<number>();
  private quadGeo = new THREE.PlaneGeometry(1, 1);
  /** 스티치용 재질을 버리지 않고 다시 쓴다 — 매번 만들고 버리면 three 가 셰이더 프로그램까지 지웠다 다시 링크해(폰에서 수백 ms JS 정지 · GPU 부담) 앱이 멈췄다. */
  private matPool: THREE.MeshBasicMaterial[] = [];
  private poolMat(i: number, map: THREE.Texture): THREE.MeshBasicMaterial {
    let m = this.matPool[i];
    if (!m) { m = new THREE.MeshBasicMaterial({ map, depthTest: false }); this.matPool[i] = m; }
    m.map = map;
    return m;
  }

  private gate = new NetGate(8);
  private getOrLoad(z: number, tx: number, ty: number, prio: 'hi' | 'lo' = 'hi'): Promise<THREE.Texture | null> {
    const key = `${z}_${tx}_${ty}`;
    const hit = this.cache.get(key);
    if (hit) {
      this.cache.delete(key);
      this.cache.set(key, hit);
      return Promise.resolve(hit);
    }
    const existing = this.inFlight.get(key);
    if (existing) { if (prio === 'hi') this.gate.bump(key); return existing; }

    const job = this.gate.run(key, prio, () => getSatTileUri(z, tx, ty).then((uri) => loadTextureAsync({ asset: uri })))
      .then((tex) => {
        if (this.disposed) { tex.dispose(); return null; }
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.generateMipmaps = false;
        tex.flipY = false;
        tex.needsUpdate = true;
        this.cache.set(key, tex);
        while (this.cache.size > MAX_SAT_TILE_CACHE) {
          const oldestKey = this.cache.keys().next().value as string;
          const oldTex = this.cache.get(oldestKey);
          this.cache.delete(oldestKey);
          oldTex?.dispose();
        }
        return tex;
      })
      .catch(() => null)
      .finally(() => { this.inFlight.delete(key); });
    this.inFlight.set(key, job);
    return job;
  }

  private enqueuePrefetch(items: Array<{ z: number; tx: number; ty: number }>): void {
    for (const item of items) {
      const key = `${item.z}_${item.tx}_${item.ty}`;
      if (this.cache.has(key) || this.inFlight.has(key) || this.prefetchQueuedKeys.has(key)) continue;
      this.prefetchQueuedKeys.add(key);
      this.prefetchQueue.push(item);
    }
    while (this.prefetchQueue.length > 140) {
      const dropped = this.prefetchQueue.shift();
      if (dropped) this.prefetchQueuedKeys.delete(`${dropped.z}_${dropped.tx}_${dropped.ty}`);
    }
    while (this.prefetchWorkers < 4 && this.prefetchQueue.length > 0) {
      this.prefetchWorkers++;
      void this.runPrefetchWorker();
    }
  }

  private async runPrefetchWorker(): Promise<void> {
    try {
      while (!this.disposed && this.prefetchQueue.length > 0) {
        const item = this.prefetchQueue.shift()!;
        const key = `${item.z}_${item.tx}_${item.ty}`;
        this.prefetchQueuedKeys.delete(key);
        if (this.cache.has(key)) continue;
        await this.getOrLoad(item.z, item.tx, item.ty, 'lo');
      }
    } finally {
      this.prefetchWorkers = Math.max(0, this.prefetchWorkers - 1);
    }
  }

  /** 블록 둘레 1 타일 고리 중 이동 방향 쪽(없으면 전체)을 동시성 제한 큐로 미리 캐시에 올린다. */
  public prefetchRing(block: RegionalBlockSpec, dirX: number, dirY: number): void {
    const n = Math.pow(2, block.zoom);
    const S = REGIONAL_BLOCK_SIDE;
    const mid = (S - 1) / 2;
    const dl = Math.hypot(dirX, dirY);
    const items: Array<{ z: number; tx: number; ty: number }> = [];
    for (let ry = -1; ry <= S; ry++) {
      for (let rx = -1; rx <= S; rx++) {
        if (rx >= 0 && rx < S && ry >= 0 && ry < S) continue;
        if (dl > 1e-3 && ((rx - mid) * dirX + (ry - mid) * dirY) / dl < 0) continue;
        const ty = block.originTileY + ry;
        if (ty < 0 || ty >= n) continue;
        const tx = (((block.originTileX + rx) % n) + n) % n;
        items.push({ z: block.zoom, tx, ty });
      }
    }
    this.enqueuePrefetch(items);
  }

  /** 인접 줌(curZoom+1, curZoom-1) 중심 5×5 위성 타일을 백그라운드에서 미리 디스크+GPU 캐시에 워밍한다. */
  public prefetchZoomNeighbors(centerLat: number, centerLon: number, curZoom: number): void {
    const clampedLat = Math.max(-82, Math.min(82, centerLat));
    const zooms: number[] = [];
    if (curZoom < 12) zooms.push(curZoom + 1);
    if (curZoom > 7) zooms.push(curZoom - 1);
    const items: Array<{ z: number; tx: number; ty: number }> = [];
    for (const z of zooms) {
      const spec = buildRegionalBlockSpecAtZoom(clampedLat, centerLon, z);
      const n = Math.pow(2, z);
      for (let dy = 1; dy <= REGIONAL_BLOCK_SIDE - 2; dy++) {
        const ty = Math.max(0, Math.min(n - 1, spec.originTileY + dy));
        for (let dx = 1; dx <= REGIONAL_BLOCK_SIDE - 2; dx++) {
          const tx = (((spec.originTileX + dx) % n) + n) % n;
          items.push({ z, tx, ty });
        }
      }
    }
    this.enqueuePrefetch(items);
  }

  public async stitchToSlot(
    renderer: THREE.WebGLRenderer,
    slot: TerrainSlot,
    block: RegionalBlockSpec,
    isCurrent: () => boolean,
    backdrop?: TerrainSlot,
    opts?: { waitMs?: number; onLateTile?: () => void },
  ): Promise<boolean> {
    const jobs = blockTileJobs(block);
    const seq = (this.stitchSeq.get(slot) ?? 0) + 1;
    this.stitchSeq.set(slot, seq);
    const stillMine = () => !this.disposed && this.stitchSeq.get(slot) === seq;
    const ortho = new THREE.OrthographicCamera(0, REGIONAL_BLOCK_SIDE, REGIONAL_BLOCK_SIDE, 0, -1, 1);
    const draw = (items: Array<{ dx: number; dy: number; tex: THREE.Texture }>, backdropQuad?: THREE.Mesh) => {
      const sc = new THREE.Scene();
      if (backdropQuad) sc.add(backdropQuad);
      items.forEach((it, i) => {
        const q = new THREE.Mesh(this.quadGeo, this.poolMat(i, it.tex));
        q.position.set(it.dx + 0.5, it.dy + 0.5, 0);
        sc.add(q);
      });
      const prev = renderer.getRenderTarget();
      renderer.setRenderTarget(slot.satTarget);
      renderer.render(sc, ortho);
      renderer.setRenderTarget(prev);
      slot.mat.uniforms.uSatValid.value = 1;
    };

    { const pr = renderer.getRenderTarget(); renderer.setRenderTarget(slot.satTarget); renderer.clear(); renderer.setRenderTarget(pr); } // 이전 블록 그림 지우기
    // 1) 바탕: 이미 있는 더 넓은(낮은 줌) 블록의 영상을 이 블록 범위만큼 먼저 깔아, 늦는 타일 자리도 흐릿하게나마 바로 보이게
    if (backdrop?.block && backdrop.block.zoom < block.zoom) {
      const f = Math.pow(2, block.zoom - backdrop.block.zoom);
      const S = REGIONAL_BLOCK_SIDE;
      const u0 = (block.originTileX / f - backdrop.block.originTileX) / S;
      const v0 = (block.originTileY / f - backdrop.block.originTileY) / S;
      const d = 1 / f;
      if (u0 >= 0 && v0 >= 0 && u0 + d <= 1 && v0 + d <= 1) {
        const geo = new THREE.PlaneGeometry(S, S);
        const uv = geo.attributes.uv as THREE.BufferAttribute;
        for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * d, v0 + uv.getY(i) * d);
        const bq = new THREE.Mesh(geo, this.poolMat(REGIONAL_BLOCK_SIDE * REGIONAL_BLOCK_SIDE, backdrop.satTarget.texture));
        bq.position.set(S / 2, S / 2, 0);
        draw([], bq);
        geo.dispose();
      }
    }

    // 2) 타일: 가운데부터 받고, waitMs 안에 못 온 것은 바탕(기반 블록 영상) 위에 도착하는 대로 덧그린다.
    const waitMs = opts?.waitMs ?? WAIT_FIRST_MS;
    const pending = jobs.map((j) => this.getOrLoad(block.zoom, j.tx, j.ty).then((tex) => ({ ...j, tex })));
    const early: Array<{ dx: number; dy: number; tex: THREE.Texture }> = [];
    const lateQueue: Array<{ dx: number; dy: number; tex: THREE.Texture }> = [];
    let lateRaf: number | null = null;
    const flushLate = () => {
      if (lateRaf !== null) { this.lateRafs.delete(lateRaf); lateRaf = null; }
      if (!stillMine() || !isCurrent() || lateQueue.length === 0) { lateQueue.length = 0; return; }
      draw(lateQueue.splice(0, lateQueue.length));
      opts?.onLateTile?.();
    };
    const scheduleLate = () => {
      if (lateRaf !== null) return;
      const id = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(flushLate)
        : (setTimeout(flushLate, 16) as unknown as number);
      lateRaf = id;
      this.lateRafs.add(id);
    };
    let closed = false;
    const settled = pending.map((pr) => pr.then((r) => {
      if (!r.tex) return;
      if (!closed) early.push({ dx: r.dx, dy: r.dy, tex: r.tex });
      else if (stillMine()) { lateQueue.push({ dx: r.dx, dy: r.dy, tex: r.tex }); scheduleLate(); }
    }));
    await Promise.race([Promise.all(settled), new Promise<void>((r) => setTimeout(r, waitMs))]);
    closed = true;
    if (!stillMine() || !isCurrent()) return false;
    if (early.length) draw(early);
    return early.length > 0 || slot.mat.uniforms.uSatValid.value > 0.5;
  }

  public dispose(): void {
    this.disposed = true;
    this.lateRafs.forEach((id) => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
      else clearTimeout(id);
    });
    this.lateRafs.clear();
    this.prefetchQueue.length = 0;
    this.prefetchQueuedKeys.clear();
    this.inFlight.clear();
    this.cache.forEach((tex) => tex.dispose());
    this.cache.clear();
    this.matPool.forEach((m) => m.dispose());
    this.matPool.length = 0;
    this.quadGeo.dispose();
  }
}
