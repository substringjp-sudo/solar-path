/**
 * globeLocalDetail.ts — 지구본 근접(고도 20~1,500 km) 고해상도 국소 패치 관리.
 *
 * 1) AWS Terrarium DEM 3×3 타일 패치(z6~z11): 지상 3D 지형과 같은 무료 DEM 소스를
 *    지구본 셰이더에 동적 주입해 20~500 km 구간의 산맥·계곡·섬·해안선·수심을 살립니다.
 * 2) 고해상도 야간 불빛(3600×1800 원본) 국소 크롭: 근접 야간 도시·도로축 불빛 선명화.
 * 3) 실시간 예보 링(반경 360~460 km) 96×96 DataTexture: 3번째 GL 컨텍스트 없이
 *    방금 뚫고 올라온 실시간 구름 배치를 지구본 구름 셰이더에 직접 블렌딩합니다.
 */
import * as THREE from 'three';
import { loadTextureAsync } from 'expo-three';
import { clearDemCache, loadDemPatch, type DemPatch } from '../../utils/terrain/demTiles';
import { tileSpanMetres } from '../../utils/terrain/demGeometry';
import { getCachedNightLights } from '../../utils/buildings/nightLightsAsset';
import { getInterpolatedWeather, type CloudPathData } from '../../utils/weather/weather';

const RAD = Math.PI / 180;
const EARTH_KM = 6371.0;

/** 지구본 화소당 거리(km)가 이 값보다 작을 때(≈ 고도 1,500 km 이하) 국소 고해상도 패치를 활성화합니다. */
export const LOCAL_DETAIL_MAX_PX_KM = 6.0;
/** 실시간 예보 링(360 km) + 부드러운 페이드 외곽 반경(km). */
export const LOCAL_CLOUD_RANGE_KM = 460.0;

const IDLE_DEBOUNCE_MS = 220;
const NIGHT_CROP_SIZE = 192;
const CLOUD_TEX_SIZE = 96;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** 화면 화소당 km → 알맞은 AWS Terrarium DEM 줌(z6~z11)과 반경(m) 계산. */
function targetLocalDemRadiusM(pxKm: number, latDeg: number): number {
  // 화면 폭 ~400px 기준 한쪽 반경은 ~200*pxKm; 3×3 블록 여유를 위해 1.45배 확보.
  const wantZoom = clamp(Math.round(Math.log2(40075 / Math.max(20, pxKm * 460))), 6, 11);
  const spanM = tileSpanMetres(wantZoom, latDeg);
  // loadDemPatch(block=3)은 margin=1 타일이므로 radiusM <= spanM 이면 wantZoom 을 선택.
  return clamp(spanM * 0.92, 12000, 520000);
}

/**
 * 3600×1800 원본 야간 불빛 배열에서 (centerLat, centerLon) 주변 영역을 192×192 RGBA DataTexture 로 크롭합니다.
 * 전지구 2048 텍스처로 축소할 때 뭉개진 도시·도로축 불빛을 근접 줌에서 선명하게 복원합니다.
 */
function buildLocalNightCrop(
  centerLat: number,
  centerLon: number,
  spanLatDeg: number,
): { texture: THREE.DataTexture; bounds: [number, number, number, number] } | null {
  const nl = getCachedNightLights();
  if (!nl || !nl.data || nl.data.length < nl.w * nl.h) return null;

  const cosLat = Math.max(0.25, Math.cos(centerLat * RAD));
  const halfLat = clamp(spanLatDeg * 0.5, 1.2, 12.0);
  const halfLon = clamp(halfLat / cosLat, 1.4, 18.0);
  const latMin = clamp(centerLat - halfLat, -85, 85);
  const latMax = clamp(centerLat + halfLat, -85, 85);
  const lonMin = centerLon - halfLon;
  const lonSpan = halfLon * 2;
  const latSpan = Math.max(0.5, latMax - latMin);

  const N = NIGHT_CROP_SIZE;
  const rgba = new Uint8Array(N * N * 4);
  const w = nl.w;
  const h = nl.h;
  const data = nl.data;

  for (let y = 0; y < N; y++) {
    // v = 0 → latMin (남), v = 1 → latMax (북)
    const lat = latMin + ((y + 0.5) / N) * latSpan;
    const sy = clamp((0.5 - lat / 180) * h - 0.5, 0, h - 1);
    const y0 = Math.floor(sy);
    const y1 = Math.min(h - 1, y0 + 1);
    const fy = sy - y0;
    const row0 = y0 * w;
    const row1 = y1 * w;

    for (let x = 0; x < N; x++) {
      const lon = lonMin + ((x + 0.5) / N) * lonSpan;
      let u = (lon + 180) / 360;
      u = u - Math.floor(u);
      const sx = u * w - 0.5;
      const x0 = ((Math.floor(sx) % w) + w) % w;
      const x1 = (x0 + 1) % w;
      const fx = sx - Math.floor(sx);

      const v00 = data[row0 + x0];
      const v10 = data[row0 + x1];
      const v01 = data[row1 + x0];
      const v11 = data[row1 + x1];
      // 이중선형 + 약간의 피크 보존으로 도시 중심 불빛이 흐려지지 않게 유지
      const avg = (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
      const peak = Math.max(v00, v10, v01, v11);
      const val = Math.min(255, Math.round(avg * 0.78 + peak * 0.22));
      const o = (y * N + x) * 4;
      rgba[o] = val;
      rgba[o + 1] = val;
      rgba[o + 2] = val;
      rgba[o + 3] = 255;
    }
  }

  const texture = new THREE.DataTexture(rgba, N, N, THREE.RGBAFormat);
  texture.colorSpace = THREE.NoColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;

  return {
    texture,
    bounds: [lonMin * RAD, latMin * RAD, lonSpan * RAD, latSpan * RAD],
  };
}

/**
 * 실시간 360° 기상 링(`CloudPathData[]`, 반경 ~360 km)을 96×96 RGBA DataTexture 로 보간합니다.
 * - R: 총운량(0..1), G: 하층운(0..1), B: 중·상층운(0..1), A: 반경 신뢰도(290~455 km 부드러운 감쇠)
 */
function buildLocalCloudRingTexture(
  ring: CloudPathData[],
  timeMs: number,
  rangeKm: number = LOCAL_CLOUD_RANGE_KM,
): THREE.DataTexture | null {
  if (!ring || ring.length === 0) return null;
  const wx = getInterpolatedWeather(ring, new Date(timeMs));
  if (wx.length === 0) return null;

  const pts: Array<{ x: number; y: number; tot: number; low: number; mh: number }> = [];
  for (let i = 0; i < wx.length; i++) {
    const p = wx[i];
    // 중복 경계(-180°와 +180°)는 한 번만 사용
    if (p.azimuthOffset === -180 && p.distance > 0) continue;
    const azRad = p.azimuthOffset * RAD;
    const x = p.distance * Math.sin(azRad); // 동 (+km)
    const y = p.distance * Math.cos(azRad); // 북 (+km)
    const lo = clamp((p.low ?? 0) / 100, 0, 1);
    const mi = clamp((p.mid ?? 0) / 100, 0, 1);
    const hi = clamp((p.high ?? 0) / 100, 0, 1);
    const tot = p.total != null && Number.isFinite(p.total)
      ? clamp(p.total / 100, 0, 1)
      : clamp(1 - (1 - lo) * (1 - mi) * (1 - hi * 0.75), 0, 1);
    const mh = clamp(1 - (1 - mi) * (1 - hi * 0.75), 0, 1);
    pts.push({ x, y, tot, low: lo, mh });
  }
  if (pts.length === 0) return null;

  const N = CLOUD_TEX_SIZE;
  const rgba = new Uint8Array(N * N * 4);
  const invHalf = (rangeKm * 2) / N;

  for (let py = 0; py < N; py++) {
    const northKm = -rangeKm + (py + 0.5) * invHalf;
    for (let px = 0; px < N; px++) {
      const eastKm = -rangeKm + (px + 0.5) * invHalf;
      const distKm = Math.hypot(eastKm, northKm);
      const radialMask = 1.0 - smoothstep(285.0, rangeKm - 8.0, distKm);

      let wSum = 0;
      let totSum = 0;
      let lowSum = 0;
      let mhSum = 0;
      for (let i = 0; i < pts.length; i++) {
        const pt = pts[i];
        const dx = eastKm - pt.x;
        const dy = northKm - pt.y;
        // 커널 폭을 거리 기반으로 부드럽게 잡아 링 점들 사이가 물결 없이 자연스럽게 이어지도록 함
        const d2 = dx * dx + dy * dy + 900.0; // (30 km)^2 스무딩
        const w = 1.0 / (d2 * d2);
        wSum += w;
        totSum += w * pt.tot;
        lowSum += w * pt.low;
        mhSum += w * pt.mh;
      }
      const invW = wSum > 0 ? 1 / wSum : 0;
      const o = (py * N + px) * 4;
      rgba[o] = Math.round(clamp(totSum * invW, 0, 1) * 255);
      rgba[o + 1] = Math.round(clamp(lowSum * invW, 0, 1) * 255);
      rgba[o + 2] = Math.round(clamp(mhSum * invW, 0, 1) * 255);
      rgba[o + 3] = Math.round(clamp(radialMask, 0, 1) * 255);
    }
  }

  const tex = new THREE.DataTexture(rgba, N, N, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

export interface GlobeLocalDetailUniforms {
  uLocalDemTex: { value: THREE.Texture | null };
  uLocalDemValid: { value: number };
  uLocalDemTileOrg: { value: THREE.Vector2 };
  uLocalDemZoomBlock: { value: THREE.Vector2 };
  uLocalNightTex: { value: THREE.Texture | null };
  uLocalNightValid: { value: number };
  uLocalNightBounds: { value: THREE.Vector4 };
  uLocalCloudTex: { value: THREE.Texture | null };
  uLocalCloudValid: { value: number };
  uLocalCloudCenter: { value: THREE.Vector4 };
}

export function createGlobeLocalDetailUniforms(): GlobeLocalDetailUniforms {
  return {
    uLocalDemTex: { value: null },
    uLocalDemValid: { value: 0 },
    uLocalDemTileOrg: { value: new THREE.Vector2(0, 0) },
    uLocalDemZoomBlock: { value: new THREE.Vector2(8, 3) },
    uLocalNightTex: { value: null },
    uLocalNightValid: { value: 0 },
    uLocalNightBounds: { value: new THREE.Vector4(0, 0, 1, 1) },
    uLocalCloudTex: { value: null },
    uLocalCloudValid: { value: 0 },
    uLocalCloudCenter: { value: new THREE.Vector4(0, 0, 1, LOCAL_CLOUD_RANGE_KM) },
  };
}

export interface GlobeLocalDetailController {
  syncView: (p: {
    renderer: THREE.WebGLRenderer;
    centerLat: number;
    centerLon: number;
    radiusPx: number;
    visible: boolean;
    isMoving: boolean;
    onUpdated: () => void;
  }) => void;
  syncLocalCloud: (p: {
    ring: CloudPathData[] | null;
    center: { lat: number; lon: number } | null;
    timeMs: number;
    onUpdated: () => void;
  }) => void;
  dispose: (renderer?: THREE.WebGLRenderer | null) => void;
}

export function createGlobeLocalDetailController(
  uniforms: Record<string, { value: any }>,
): GlobeLocalDetailController {
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let demSeq = 0;
  let lastDemKey = '';
  let lastNightKey = '';
  let lastCloudKey = '';
  let ownedNightTex: THREE.DataTexture | null = null;
  let ownedCloudTex: THREE.DataTexture | null = null;
  let disposed = false;

  const clearIdle = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const applyDemPatch = (patch: DemPatch | null) => {
    if (!patch) {
      uniforms.uLocalDemTex.value = null;
      uniforms.uLocalDemValid.value = 0;
      return;
    }
    uniforms.uLocalDemTex.value = patch.texture;
    uniforms.uLocalDemValid.value = 1;
    (uniforms.uLocalDemTileOrg.value as THREE.Vector2).set(patch.originTileX, patch.originTileY);
    (uniforms.uLocalDemZoomBlock.value as THREE.Vector2).set(patch.zoom, patch.blockTiles);
  };

  return {
    syncView: ({ renderer, centerLat, centerLon, radiusPx, visible, isMoving, onUpdated }) => {
      if (disposed) return;
      const pxKm = EARTH_KM / Math.max(radiusPx, 1);
      if (!visible || pxKm >= LOCAL_DETAIL_MAX_PX_KM) {
        clearIdle();
        return;
      }
      if (isMoving) {
        // 핀치/드래그 중에는 타일 요청·업로드를 보류해 60fps 유지
        clearIdle();
        return;
      }

      const radiusM = targetLocalDemRadiusM(pxKm, centerLat);
      const qLat = Math.round(centerLat * 20) / 20;
      const qLon = Math.round(centerLon * 20) / 20;
      const demKey = `${qLat.toFixed(2)}|${qLon.toFixed(2)}|${Math.round(radiusM / 1000)}`;
      const spanLatDeg = clamp(pxKm * 0.55, 2.0, 22.0);
      const nightKey = `${qLat.toFixed(2)}|${qLon.toFixed(2)}|${Math.round(spanLatDeg * 2)}`;

      if (demKey === lastDemKey && nightKey === lastNightKey) return;

      clearIdle();
      const mySeq = ++demSeq;
      idleTimer = setTimeout(() => {
        idleTimer = null;
        if (disposed || mySeq !== demSeq) return;

        // 1) 고해상도 야간 불빛 국소 크롭 (동기·무네트워크, < 2ms)
        if (nightKey !== lastNightKey) {
          const crop = buildLocalNightCrop(centerLat, centerLon, spanLatDeg);
          if (crop && !disposed) {
            lastNightKey = nightKey;
            const prev = ownedNightTex;
            ownedNightTex = crop.texture;
            uniforms.uLocalNightTex.value = crop.texture;
            uniforms.uLocalNightValid.value = 1;
            (uniforms.uLocalNightBounds.value as THREE.Vector4).set(
              crop.bounds[0], crop.bounds[1], crop.bounds[2], crop.bounds[3],
            );
            prev?.dispose();
            onUpdated();
          }
        }

        // 2) AWS Terrarium 3×3 DEM 패치 비동기 로드 (조작 정지 상태에서만)
        if (demKey !== lastDemKey) {
          void loadDemPatch(centerLat, centerLon, radiusM, {
            renderer,
            loadTexture: (url: string) => loadTextureAsync({ asset: url }) as Promise<THREE.Texture>,
            block: 3,
          }).then((patch) => {
            if (disposed || mySeq !== demSeq || !patch) return;
            lastDemKey = demKey;
            applyDemPatch(patch);
            onUpdated();
          }).catch(() => { /* 오프라인/타임아웃 시 기존 전지구 DEM 유지 */ });
        }
      }, IDLE_DEBOUNCE_MS);
    },

    syncLocalCloud: ({ ring, center, timeMs, onUpdated }) => {
      if (disposed) return;
      if (!ring || ring.length === 0 || !center) {
        if (uniforms.uLocalCloudValid.value !== 0) {
          uniforms.uLocalCloudValid.value = 0;
          uniforms.uLocalCloudTex.value = null;
          lastCloudKey = '';
          onUpdated();
        }
        return;
      }
      const bucketMin = Math.floor(timeMs / 300_000); // 5분 단위 갱신으로 충분
      const cloudKey = `${center.lat.toFixed(2)}|${center.lon.toFixed(2)}|${ring.length}|${bucketMin}`;
      if (cloudKey === lastCloudKey) return;
      const tex = buildLocalCloudRingTexture(ring, timeMs, LOCAL_CLOUD_RANGE_KM);
      if (!tex || disposed) return;
      lastCloudKey = cloudKey;
      const prev = ownedCloudTex;
      ownedCloudTex = tex;
      uniforms.uLocalCloudTex.value = tex;
      uniforms.uLocalCloudValid.value = 1;
      (uniforms.uLocalCloudCenter.value as THREE.Vector4).set(
        center.lat * RAD,
        center.lon * RAD,
        Math.max(0.15, Math.cos(center.lat * RAD)),
        LOCAL_CLOUD_RANGE_KM,
      );
      prev?.dispose();
      onUpdated();
    },

    dispose: (renderer) => {
      disposed = true;
      demSeq++;
      clearIdle();
      ownedNightTex?.dispose();
      ownedNightTex = null;
      ownedCloudTex?.dispose();
      ownedCloudTex = null;
      if (renderer) clearDemCache(renderer);
    },
  };
}

export const LOCAL_DETAIL_GLSL = /* glsl */ `
uniform sampler2D uLocalDemTex;
uniform float uLocalDemValid;
uniform vec2 uLocalDemTileOrg;
uniform vec2 uLocalDemZoomBlock;
uniform sampler2D uLocalNightTex;
uniform float uLocalNightValid;
uniform vec4 uLocalNightBounds;
uniform sampler2D uLocalCloudTex;
uniform float uLocalCloudValid;
uniform vec4 uLocalCloudCenter;

float localDemTexel(vec2 tc, float sz) {
  vec3 c = floor(texture2D(uLocalDemTex, (clamp(tc, vec2(0.0), vec2(sz - 1.0)) + 0.5) / sz).rgb * 255.0 + 0.5);
  return (c.r * 256.0 + c.g + c.b / 256.0) - 32768.0;
}

float sampleLocalDemAt(float lonRad, float latRad, out float outW) {
  outW = 0.0;
  if (uLocalDemValid < 0.5) return 0.0;
  float nTiles = exp2(uLocalDemZoomBlock.x);
  float tx = (lonRad / (2.0 * PI) + 0.5) * nTiles;
  float latC = clamp(latRad, -1.48442, 1.48442);
  float ty = (0.5 - log(tan(PI * 0.25 + latC * 0.5)) / (2.0 * PI)) * nTiles;
  vec2 rel = (vec2(tx, ty) - uLocalDemTileOrg) / max(uLocalDemZoomBlock.y, 1.0);
  float edge = min(min(rel.x, 1.0 - rel.x), min(rel.y, 1.0 - rel.y));
  if (edge <= 0.005) return 0.0;
  outW = smoothstep(0.005, 0.12, edge);
  float sz = uLocalDemZoomBlock.y * 256.0;
  vec2 pT = clamp(rel, 0.0, 1.0) * sz - 0.5;
  vec2 i0 = floor(pT);
  vec2 f = pT - i0;
  float h00 = localDemTexel(i0, sz);
  float h10 = localDemTexel(i0 + vec2(1.0, 0.0), sz);
  float h01 = localDemTexel(i0 + vec2(0.0, 1.0), sz);
  float h11 = localDemTexel(i0 + vec2(1.0, 1.0), sz);
  return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
}

float sampleLocalNightAt(float lonRad, float latRad, out float outW) {
  outW = 0.0;
  if (uLocalNightValid < 0.5) return 0.0;
  float dLon = lonRad - uLocalNightBounds.x;
  if (dLon < -PI) dLon += 2.0 * PI;
  if (dLon > PI) dLon -= 2.0 * PI;
  vec2 uv = vec2(dLon / max(uLocalNightBounds.z, 1e-4), (latRad - uLocalNightBounds.y) / max(uLocalNightBounds.w, 1e-4));
  float edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  if (edge <= 0.005) return 0.0;
  outW = smoothstep(0.005, 0.14, edge);
  return texture2D(uLocalNightTex, clamp(uv, 0.0, 1.0)).r;
}

float sampleLocalCloudAt(vec3 pE, out float outW) {
  outW = 0.0;
  if (uLocalCloudValid < 0.5) return 0.0;
  float lat = asin(clamp(pE.y, -1.0, 1.0));
  float lon = atan(pE.x, pE.z);
  float dLon = lon - uLocalCloudCenter.y;
  if (dLon < -PI) dLon += 2.0 * PI;
  if (dLon > PI) dLon -= 2.0 * PI;
  float northKm = (lat - uLocalCloudCenter.x) * 6371.0;
  float eastKm = dLon * 6371.0 * uLocalCloudCenter.z;
  vec2 uv = vec2(eastKm, northKm) / max(2.0 * uLocalCloudCenter.w, 1.0) + 0.5;
  if (uv.x <= 0.005 || uv.x >= 0.995 || uv.y <= 0.005 || uv.y >= 0.995) return 0.0;
  vec4 c = texture2D(uLocalCloudTex, uv);
  outW = c.a;
  return c.r;
}
`;
