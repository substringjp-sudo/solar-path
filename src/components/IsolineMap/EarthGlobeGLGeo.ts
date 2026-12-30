/** EarthGlobeGL 분할 조각 — 코드 그대로, 파일만 나눔. */
import type { CloudPathData } from '../../utils/weather/weather';
import * as THREE from 'three';
import { gzipSync, gunzipSync } from 'fflate';
import { loadNightLights } from '../../utils/buildings/nightLightsAsset';
import { readAuxBinaryCache, writeAuxBinaryCache } from '../../utils/cache/binaryCache';
import { GLOBE_VERT_EXAG } from './globeScale';
import { hasNightLightData, sampleNightByte, type NightLights } from '../../utils/buildings/cityLightMap';
import { nativeBuildEarthTerrainMeshSync, nativeBuildEarthTerrainMeshAsync, nativeBuildNightTextureSync, nativeBuildNightTextureAsync, nativeGzipAsync, nativeGunzipAsync } from '../../../modules/native-bake';
import { EARTH_VERT, EARTH_FRAG, SHELL_TOP_KM, SHELL_VERT, SHELL_FRAG } from './EarthGlobeShaders';
import { DecodedDem, DecodedLandMask, yieldFrame } from './EarthGlobeGLAssets';
let cachedSphereGeo: THREE.BufferGeometry | null = null;

function sampleLandSdfCpu(lm: DecodedLandMask, lonRad: number, latRad: number): number {
  let u = (lonRad / (Math.PI * 2) + 0.5) % 1;
  if (u < 0) u += 1;
  const v = Math.max(0, Math.min(1, 0.5 - latRad / Math.PI));
  const x = Math.min(lm.w - 1, Math.max(0, Math.floor(u * lm.w)));
  const y = Math.min(lm.h - 1, Math.max(0, Math.floor(v * lm.h)));
  return lm.rgba[(y * lm.w + x) * 4] / 255;
}

function sampleElevCpu(dem: DecodedDem, lm: DecodedLandMask | null, lonRad: number, latRad: number): number {
  const twoPi = Math.PI * 2;
  let u = (lonRad / twoPi + 0.5) % 1;
  if (u < 0) u += 1;
  const latC = Math.max(-1.48442, Math.min(1.48442, latRad));
  const v = Math.max(0, Math.min(0.996, 0.5 - Math.log(Math.tan(Math.PI * 0.25 + latC * 0.5)) / twoPi));

  const stX = u * dem.w - 0.5;
  const stY = v * dem.h - 0.5;
  const i0x = Math.floor(stX);
  const i0y = Math.floor(stY);
  const fx = stX - i0x;
  const fy = stY - i0y;

  const x0 = ((i0x % dem.w) + dem.w) % dem.w;
  const x1 = (x0 + 1) % dem.w;
  const y0 = Math.max(0, Math.min(dem.h - 1, i0y));
  const y1 = Math.max(0, Math.min(dem.h - 1, i0y + 1));

  const h00 = dem.elevM[y0 * dem.w + x0];
  const h10 = dem.elevM[y0 * dem.w + x1];
  const h01 = dem.elevM[y1 * dem.w + x0];
  const h11 = dem.elevM[y1 * dem.w + x1];
  let h = (h00 * (1 - fx) + h10 * fx) * (1 - fy) + (h01 * (1 - fx) + h11 * fx) * fy;

  // 남극(-78° ~ -84°) 이남은 메르카토르 절단선 대신 균일한 빙상 고원으로 부드럽게 수렴시켜 극점 핀휠 방지
  if (latRad < -1.36) {
    const t = Math.max(0, Math.min(1, (-1.36 - latRad) / 0.10));
    const st = t * t * (3 - 2 * t);
    h = h * (1 - st) + 2200 * st;
  }

  if (lm) {
    const sdf = sampleLandSdfCpu(lm, lonRad, latRad);
    h = sdf >= 0.5 ? Math.max(h, 25) : Math.min(h, -25);
  }
  return h;
}

/**
 * 실제 지형 고도로 정점을 변위시킨 3D 지구 폴리곤 메시를 생성합니다.
 * 육지 산맥/고원은 반경 최대 +2.4%까지 입체 돌출되고, 해수면 이하는 반경 1.0을 유지합니다.
 */
export function getEarthTerrainGeometry(dem: DecodedDem, lm: DecodedLandMask | null): THREE.BufferGeometry {
  if (cachedSphereGeo) return cachedSphereGeo;
  const geo = new THREE.SphereGeometry(1, 360, 180);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const count = pos.count;
  const idxAttr = geo.index;
  if (idxAttr && pos.array instanceof Float32Array) {
    const idxU32 = idxAttr.array instanceof Uint32Array ? idxAttr.array : Uint32Array.from(idxAttr.array);
    const nativeMesh = nativeBuildEarthTerrainMeshSync({
      vertCount: count,
      indexCount: idxU32.length,
      vertExag: GLOBE_VERT_EXAG,
      demW: dem.w,
      demH: dem.h,
      demElev: dem.elevM,
      lmW: lm?.w ?? 0,
      lmH: lm?.h ?? 0,
      lmRgba: lm?.rgba ?? null,
      posIn: pos.array,
      idxIn: idxU32,
    });
    if (nativeMesh) {
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(nativeMesh.positions), 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nativeMesh.normals), 3));
      geo.setAttribute('aSphereNormal', new THREE.BufferAttribute(new Float32Array(nativeMesh.sphereNormals), 3));
      geo.setAttribute('aElev', new THREE.BufferAttribute(new Float32Array(nativeMesh.elevAttr), 1));
      cachedSphereGeo = geo;
      return geo;
    }
  }
  const sphereNormals = new Float32Array(count * 3);
  const elevAttr = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const len = Math.hypot(x, y, z) || 1;
    const nx = x / len;
    const ny = y / len;
    const nz = z / len;

    sphereNormals[i * 3] = nx;
    sphereNormals[i * 3 + 1] = ny;
    sphereNormals[i * 3 + 2] = nz;

    const latRad = Math.asin(Math.max(-1, Math.min(1, ny)));
    const lonRad = Math.atan2(nx, nz);
    const h = sampleElevCpu(dem, lm, lonRad, latRad);
    elevAttr[i] = h;

    // 고도 지도가 오기 전 첫 그림용(정점 셰이더가 elev_2048 로 다시 솟게 함). 같은 높이 과장.
    const disp = h > 0 ? (h / 6371000) * GLOBE_VERT_EXAG : 0;
    const r = 1 + disp;
    pos.setXYZ(i, nx * r, ny * r, nz * r);
  }

  geo.setAttribute('aSphereNormal', new THREE.BufferAttribute(sphereNormals, 3));
  geo.setAttribute('aElev', new THREE.BufferAttribute(elevAttr, 1));
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  cachedSphereGeo = geo;
  return geo;
}

function finishNightTexture(rgba: Uint8Array, dw: number, dh: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(rgba, dw, dh, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

const EARTH_TERRAIN_CACHE_MAGIC = 0x31525445; // 'ETR1'
const EARTH_SPHERE_W = 360;
const EARTH_SPHERE_H = 180;
const EARTH_SPHERE_VERTS = (EARTH_SPHERE_W + 1) * (EARTH_SPHERE_H + 1);

/**
 * THREE.SphereGeometry(1, 360, 180)과 정점 순서·UV·인덱스가 1:1 동일한 구면 메시를
 * JS Array.push() 없이 사전 할당 TypedArray + 청크 양보로 생성해 수백 ms JS 정지를 제거합니다.
 */
async function buildUnitSphereGeometryAsync(
  widthSegments: number,
  heightSegments: number,
  needPositions: boolean,
): Promise<{ geo: THREE.BufferGeometry; positions: Float32Array | null; indices: Uint32Array }> {
  const stride = widthSegments + 1;
  const vertCount = stride * (heightSegments + 1);
  const positions = needPositions ? new Float32Array(vertCount * 3) : null;
  const uvs = new Float32Array(vertCount * 2);
  const twoPi = Math.PI * 2;

  let vi = 0;
  for (let iy = 0; iy <= heightSegments; iy++) {
    const v = iy / heightSegments;
    const uOffset = iy === 0 ? 0.5 / widthSegments : (iy === heightSegments ? -0.5 / widthSegments : 0);
    const theta = v * Math.PI;
    const sinTheta = Math.sin(theta);
    const cosTheta = Math.cos(theta);
    for (let ix = 0; ix <= widthSegments; ix++) {
      const u = ix / widthSegments;
      if (positions) {
        const phi = u * twoPi;
        const p3 = vi * 3;
        positions[p3] = -Math.cos(phi) * sinTheta;
        positions[p3 + 1] = cosTheta;
        positions[p3 + 2] = Math.sin(phi) * sinTheta;
      }
      const uv2 = vi * 2;
      uvs[uv2] = u + uOffset;
      uvs[uv2 + 1] = 1 - v;
      vi++;
    }
    if (iy > 0 && (iy & 15) === 0) await yieldFrame();
  }

  const indices = new Uint32Array((heightSegments - 1) * widthSegments * 6);
  let ii = 0;
  for (let iy = 0; iy < heightSegments; iy++) {
    const rowA = iy * stride;
    const rowB = (iy + 1) * stride;
    for (let ix = 0; ix < widthSegments; ix++) {
      const a = rowA + ix + 1;
      const b = rowA + ix;
      const c = rowB + ix;
      const d = rowB + ix + 1;
      if (iy !== 0) {
        indices[ii++] = a;
        indices[ii++] = b;
        indices[ii++] = d;
      }
      if (iy !== heightSegments - 1) {
        indices[ii++] = b;
        indices[ii++] = c;
        indices[ii++] = d;
      }
    }
    if (iy > 0 && (iy & 31) === 0) await yieldFrame();
  }

  const geo = new THREE.BufferGeometry();
  if (positions) {
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  return { geo, positions, indices };
}

export async function getEarthTerrainGeometryAsync(dem: DecodedDem, lm: DecodedLandMask | null): Promise<THREE.BufferGeometry> {
  if (cachedSphereGeo) return cachedSphereGeo;
  const count = EARTH_SPHERE_VERTS;
  // 디스크 캐시를 먼저 확인해 히트 시 정점 삼각함수 계산을 생략하고 UV·인덱스만 청크 생성합니다.
  try {
    const compressed = await readAuxBinaryCache('earth_terrain_v1');
    if (compressed && compressed.byteLength > 0) {
      const raw = (await nativeGunzipAsync(compressed)) ?? gunzipSync(compressed);
      if (raw.byteLength === 8 + count * 10 * 4) {
        const aligned = raw.byteOffset % 4 === 0
          ? raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)
          : new Uint8Array(raw).buffer;
        const hdr = new Uint32Array(aligned, 0, 2);
        if (hdr[0] === EARTH_TERRAIN_CACHE_MAGIC && hdr[1] === count) {
          await yieldFrame();
          const { geo } = await buildUnitSphereGeometryAsync(EARTH_SPHERE_W, EARTH_SPHERE_H, false);
          let off = 8;
          const take = (n: number) => { const a = new Float32Array(aligned, off, n); off += n * 4; return a; };
          geo.setAttribute('position', new THREE.BufferAttribute(take(count * 3), 3));
          geo.setAttribute('normal', new THREE.BufferAttribute(take(count * 3), 3));
          geo.setAttribute('aSphereNormal', new THREE.BufferAttribute(take(count * 3), 3));
          geo.setAttribute('aElev', new THREE.BufferAttribute(take(count), 1));
          cachedSphereGeo = geo;
          return geo;
        }
      }
    }
  } catch { /* fallback to compute */ }

  const { geo, positions: basePositions, indices: idxU32 } = await buildUnitSphereGeometryAsync(EARTH_SPHERE_W, EARTH_SPHERE_H, true);
  await yieldFrame();
  if (basePositions) {
    const nativeMesh = await nativeBuildEarthTerrainMeshAsync({
      vertCount: count,
      indexCount: idxU32.length,
      vertExag: GLOBE_VERT_EXAG,
      demW: dem.w,
      demH: dem.h,
      demElev: dem.elevM,
      lmW: lm?.w ?? 0,
      lmH: lm?.h ?? 0,
      lmRgba: lm?.rgba ?? null,
      posIn: basePositions,
      idxIn: idxU32,
    });
    if (nativeMesh) {
      const positions = new Float32Array(nativeMesh.positions);
      const normals = new Float32Array(nativeMesh.normals);
      const sphereNormals = new Float32Array(nativeMesh.sphereNormals);
      const elevAttr = new Float32Array(nativeMesh.elevAttr);
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
      geo.setAttribute('aSphereNormal', new THREE.BufferAttribute(sphereNormals, 3));
      geo.setAttribute('aElev', new THREE.BufferAttribute(elevAttr, 1));
      cachedSphereGeo = geo;
      void (async () => {
        try {
          await yieldFrame();
          const outBuf = new ArrayBuffer(8 + count * 10 * 4);
          const h = new Uint32Array(outBuf, 0, 2);
          h[0] = EARTH_TERRAIN_CACHE_MAGIC;
          h[1] = count;
          let off = 8;
          const put = (a: Float32Array) => { new Float32Array(outBuf, off, a.length).set(a); off += a.length * 4; };
          put(positions); put(normals); put(sphereNormals); put(elevAttr);
          const raw = new Uint8Array(outBuf);
          const gz = (await nativeGzipAsync(raw)) ?? gzipSync(raw);
          writeAuxBinaryCache('earth_terrain_v1', gz);
        } catch { /* ignore */ }
      })();
      return geo;
    }
  }
  return getEarthTerrainGeometry(dem, lm);
}

export async function readEarthNightTexDiskCache(): Promise<THREE.DataTexture | null> {
  try {
    const compressed = await readAuxBinaryCache('earth_night_2048_v1');
    if (!compressed || compressed.byteLength === 0) return null;
    const gray = (await nativeGunzipAsync(compressed)) ?? gunzipSync(compressed);
    const total = 2048 * 1024;
    if (gray.byteLength !== total) return null;
    const rgba = new Uint8Array(total * 4);
    const CHUNK = 65536;
    for (let start = 0; start < total; start += CHUNK) {
      const end = Math.min(total, start + CHUNK);
      for (let i = start; i < end; i++) {
        const v = gray[i];
        const o = i * 4;
        rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v; rgba[o + 3] = 255;
      }
      if (end < total) await yieldFrame();
    }
    return finishNightTexture(rgba, 2048, 1024);
  } catch {
    return null;
  }
}

export async function buildNightTextureAsync(m: NightLights): Promise<THREE.DataTexture> {
  const dw = 2048;
  const dh = 1024;
  const diskTex = await readEarthNightTexDiskCache();
  if (diskTex) return diskTex;
  if (!hasNightLightData(m)) {
    const full = await loadNightLights();
    if (hasNightLightData(full)) m = full;
  }
  const nativeRgba = m.data.length > 0 ? await nativeBuildNightTextureAsync(m.w, m.h, dw, dh, m.data) : null;
  const rgba = nativeRgba ?? (await buildNightTextureSparseAsync(m, dw, dh));
  void (async () => {
    try {
      const total = dw * dh;
      const gray = new Uint8Array(total);
      const CHUNK = 65536;
      for (let start = 0; start < total; start += CHUNK) {
        const end = Math.min(total, start + CHUNK);
        for (let i = start; i < end; i++) gray[i] = rgba[i * 4];
        if (end < total) await yieldFrame();
      }
      const gz = (await nativeGzipAsync(gray)) ?? gzipSync(gray);
      writeAuxBinaryCache('earth_night_2048_v1', gz);
    } catch { /* ignore */ }
  })();
  return finishNightTexture(rgba, dw, dh);
}

async function buildNightTextureSparseAsync(m: NightLights, dw: number, dh: number): Promise<Uint8Array> {
  const rgba = new Uint8Array(dw * dh * 4);
  const sx = m.w / dw;
  const sy = m.h / dh;
  const sp = m.sparse;
  for (let y = 0; y < dh; y++) {
    const y0 = Math.min(m.h - 1, Math.floor(y * sy));
    const y1 = Math.min(m.h - 1, Math.max(y0, Math.ceil((y + 1) * sy) - 1));
    const by0 = sp ? Math.floor(y0 / sp.blockSize) : 0;
    const by1 = sp ? Math.floor(y1 / sp.blockSize) : 0;
    for (let x = 0; x < dw; x++) {
      const dst = (y * dw + x) * 4;
      const x0 = Math.min(m.w - 1, Math.floor(x * sx));
      const x1 = Math.min(m.w - 1, Math.max(x0, Math.ceil((x + 1) * sx) - 1));
      if (sp) {
        const bx0 = Math.floor(x0 / sp.blockSize);
        const bx1 = Math.floor(x1 / sp.blockSize);
        let anyLit = false;
        for (let byi = by0; byi <= by1 && !anyLit; byi++) {
          const bRow = byi * sp.bx;
          for (let bxi = bx0; bxi <= bx1; bxi++) {
            if (sp.table[bRow + bxi] >= 0) { anyLit = true; break; }
          }
        }
        if (!anyLit) {
          rgba[dst + 3] = 255;
          continue;
        }
      }
      let mx = 0, sum = 0, n = 0;
      for (let yy = y0; yy <= y1; yy++) {
        for (let xx = x0; xx <= x1; xx++) {
          const v = sampleNightByte(m, xx, yy);
          if (v > mx) mx = v;
          sum += v;
          n++;
        }
      }
      const v = n > 0 ? Math.round(0.6 * mx + 0.4 * (sum / n)) : 0;
      rgba[dst] = v;
      rgba[dst + 1] = v;
      rgba[dst + 2] = v;
      rgba[dst + 3] = 255;
    }
    if (y > 0 && (y & 63) === 0) await yieldFrame();
  }
  return rgba;
}

function buildNightTexture(m: NightLights): THREE.DataTexture {
  // 2048×1024, 칸 안 최댓값과 평균을 섞어 줄임 — 예전엔 900×450 에 4 칸마다 하나만 집어(최근접) 도시 불빛 점의 대부분이 빠졌고, 확대하면 불빛이 사라져 보였음.
  const dw = 2048;
  const dh = 1024;
  const nativeRgba = m.data.length > 0 ? nativeBuildNightTextureSync(m.w, m.h, dw, dh, m.data) : null;
  if (nativeRgba) return finishNightTexture(nativeRgba, dw, dh);
  const rgba = new Uint8Array(dw * dh * 4);
  const sx = m.w / dw;
  const sy = m.h / dh;
  for (let y = 0; y < dh; y++) {
    const y0 = Math.min(m.h - 1, Math.floor(y * sy));
    const y1 = Math.min(m.h - 1, Math.max(y0, Math.ceil((y + 1) * sy) - 1));
    for (let x = 0; x < dw; x++) {
      const x0 = Math.min(m.w - 1, Math.floor(x * sx));
      const x1 = Math.min(m.w - 1, Math.max(x0, Math.ceil((x + 1) * sx) - 1));
      let mx = 0, sum = 0, n = 0;
      for (let yy = y0; yy <= y1; yy++) {
        for (let xx = x0; xx <= x1; xx++) { const v = sampleNightByte(m, xx, yy); if (v > mx) mx = v; sum += v; n++; }
      }
      const v = Math.round(0.6 * mx + 0.4 * (sum / n));
      const dst = (y * dw + x) * 4;
      rgba[dst] = v;
      rgba[dst + 1] = v;
      rgba[dst + 2] = v;
      rgba[dst + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(rgba, dw, dh, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

export { GLOBE_VERT_EXAG };
export { EARTH_VERT, EARTH_FRAG } from './EarthGlobeShaders';

export interface AtmosphereShell { mesh: THREE.Mesh; mat: THREE.ShaderMaterial }
export function createAtmosphereShell(): AtmosphereShell {
  const mat = new THREE.ShaderMaterial({
    vertexShader: SHELL_VERT,
    fragmentShader: SHELL_FRAG,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uSunDir: { value: new THREE.Vector3(0, 0, 1) }, uOpacity: { value: 1 }, uExposure: { value: 1.4 }, uMorph: { value: 1 }, uGroundGrain: { value: 1 }, uGroundGrainCell: { value: 2 } },
  });
  const ext = 1 + SHELL_TOP_KM / 6371 + 0.01;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2 * ext, 2 * ext), mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;   // 원반보다 먼저(원반이 안쪽을 덮음)
  return { mesh, mat };
}
/** 원반과 같은 자리 · 크기(화면 px)로. sunCam = 원반 셰이더의 uSunDir(카메라 좌표). */
export function updateAtmosphereShell(sh: AtmosphereShell, o: { x: number; y: number; radius: number; z: number; sunCam: THREE.Vector3; opacity: number; exposure: number; morph: number; groundGrain?: number; groundGrainCell?: number }): void {
  sh.mesh.position.set(o.x, o.y, o.z);
  sh.mesh.scale.setScalar(Math.max(1, o.radius));
  (sh.mat.uniforms.uSunDir.value as THREE.Vector3).copy(o.sunCam);
  sh.mat.uniforms.uOpacity.value = o.opacity;
  sh.mat.uniforms.uExposure.value = o.exposure;
  sh.mat.uniforms.uMorph.value = o.morph;
  sh.mat.uniforms.uGroundGrain.value = o.groundGrain ?? 1;
  sh.mat.uniforms.uGroundGrainCell.value = o.groundGrainCell ?? 2;
  sh.mesh.visible = o.morph >= 0.5;
}

export interface Props {
  width: number;
  height: number;
  cx: number;
  cy: number;
  radius: number;
  morph?: number;
  rotate: readonly [number, number] | readonly [number, number, number];
  subsolar: { latitude: number; longitude: number };
  selectedDate?: Date;
  opacity?: number;
  /** 전 지구 구름 · 구름 그림자 표시(우주 모드 표시 요소). */
  showClouds?: boolean;
  showCloudShadow?: boolean;
  /** 달 위치(달 바로 아래 지점)와 밝은 면 비율 — 일식 그림자 · 달빛. 없으면 끔. */
  sublunar?: { latitude: number; longitude: number } | null;
  moonFraction?: number;
  /** 오로라: Kp 지수와 켬/끔(우주 모드 표시 요소). */
  auroraKp?: number;
  showAurora?: boolean;
  groundGrain?: boolean;
  groundGrainCell?: number; cloudRing?: CloudPathData[] | null; cloudRingCenter?: { lat: number; lon: number } | null;
  onReadyChange?: (ready: boolean) => void;
}

