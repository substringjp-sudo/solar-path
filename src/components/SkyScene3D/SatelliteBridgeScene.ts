/**
 * SatelliteBridgeScene.ts — 3D 과장 지형 위성 브릿지(SatelliteBridge)의 Three.js 씬·더블버퍼·대기 돔 컨트롤러.
 *
 * - 5×5 광역 블록(지구 곡선이 보이는 범위)을 더블버퍼 지형 슬롯 2개로 운용해, 이동·줌 전환 시
 *   백그라운드에서 DEM+위성 타일이 모두 준비된 뒤 240ms 부드럽게 크로스페이드(깜빡임 0%).
 * - 카메라를 따라다니는 고공 대기 스카이 돔 + 태양 원반/Mie 코로나 셰이더로 하늘과 지평선을 자연스럽게 잇습니다.
 */
import * as THREE from 'three';
import { Renderer } from 'expo-three';
import type { ExpoWebGLRenderingContext } from 'expo-gl';
import { D2R } from '../../utils/math';
import {
  assembleCachedDemRgba,
  blockKmToLatLon,
  buildRegionalBlockSpec,
  getRegularGridIndices,
  latLonToBlockKm,
  loadRegionalTerrainMesh,
  prefetchAdjacentDemTiles,
  regionalExagForZoom,
  type RegionalBlockSpec,
} from '../../utils/terrain/regionalReliefMesh';
import { createGlobalCloudUniforms, syncGlobalCloudUniforms } from '../../utils/weather/globalCloudGrid';
import { loadGlobalWindAtlasTexture, peekGlobalWindAtlasTexture } from '../../utils/weather/globalWindCirculation';
import { getCachedNightLights, loadNightLights } from '../../utils/buildings/nightLightsAsset';
import {
  REGIONAL_CLOUD_FRAG,
  REGIONAL_CLOUD_VERT,
  REGIONAL_OUTER_EARTH_FRAG,
  REGIONAL_OUTER_EARTH_VERT,
  REGIONAL_SKY_FRAG,
  REGIONAL_SKY_VERT,
} from './SatelliteBridgeShaders';
import {
  SatelliteTileStitcher,
  applyMeshToTerrainSlot,
  buildOuterEarthGeometry,
  createGlobalMaskTexture,
  createTerrainSlot,
  refreshSlotUrbanChannel,
  updateGlobalMaskUrbanChannel,
  type TerrainSlot,
} from './SatelliteBridgeSlotPool';

export interface BridgeCameraState {
  lat: number;
  lon: number;
  lonDelta: number;
  yawDeg: number;
  tiltDeg: number;
  width: number;
  height: number;
}

const CAMERA_FOV_DEG = 46;
const CLOUD_GRID_N = 48;
const CROSSFADE_MS = 240;

function computeSunDir(altDeg: number, azDeg: number): THREE.Vector3 {
  const alt = altDeg * D2R;
  const az = azDeg * D2R;
  const cAlt = Math.cos(alt);
  return new THREE.Vector3(cAlt * Math.sin(az), Math.sin(alt), -cAlt * Math.cos(az)).normalize();
}

export class SatelliteBridgeScene {
  private gl: ExpoWebGLRenderingContext;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;

  private skyMat: THREE.ShaderMaterial;
  private skyMesh: THREE.Mesh;
  private globalMaskTex: THREE.DataTexture;
  private outerEarthMat: THREE.ShaderMaterial;
  private outerEarthMesh: THREE.Mesh;
  private slots: [TerrainSlot, TerrainSlot];
  private stitcher = new SatelliteTileStitcher();
  private activeSlotIdx = 0;
  private fadeStartMs = 0;

  private cloudGeo: THREE.BufferGeometry;
  private cloudMat: THREE.ShaderMaterial;
  private cloudMesh: THREE.Mesh;

  private pendingBlockKey: string | null = null;
  private loadSeq = 0;
  private disposed = false;
  private dirty = true;
  private rafId: number | null = null;

  private camState: BridgeCameraState;
  private sunAltDeg = 35;
  private sunAzDeg = 180;
  private selectedDateMs = Date.now();

  constructor(gl: ExpoWebGLRenderingContext, initial: BridgeCameraState) {
    this.gl = gl;
    this.camState = { ...initial };
    this.renderer = new Renderer({ gl }) as unknown as THREE.WebGLRenderer;
    this.renderer.setSize(gl.drawingBufferWidth, gl.drawingBufferHeight, false);
    this.renderer.setClearColor(0x061121, 1);

    const aspect = Math.max(0.3, initial.width / Math.max(1, initial.height));
    this.camera = new THREE.PerspectiveCamera(CAMERA_FOV_DEG, aspect, 0.5, 14000);

    const sunDir = computeSunDir(this.sunAltDeg, this.sunAzDeg);
    const windTex = peekGlobalWindAtlasTexture(new Date(this.selectedDateMs).getUTCFullYear());
    const monthF = new Date(this.selectedDateMs).getUTCMonth();

    // 1) 물리 구면 대기 스카이 돔 + 태양 원반/코로나
    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: REGIONAL_SKY_VERT,
      fragmentShader: REGIONAL_SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      uniforms: {
        uSunDir: { value: sunDir.clone() },
        uSunAltDeg: { value: this.sunAltDeg },
        uCamPosKm: { value: new THREE.Vector3(0, 120, 0) },
      },
    });
    this.skyMesh = new THREE.Mesh(new THREE.SphereGeometry(9000, 32, 20), this.skyMat);
    this.skyMesh.frustumCulled = false;
    this.skyMesh.renderOrder = -10;
    this.scene.add(this.skyMesh);

    // 1.5) 반경 4,200km 곡면 외곽 지구 스커트 (카메라를 낮춰도 블록 경계/검은 여백 없이 곡면 지평선까지 연속)
    const gm = createGlobalMaskTexture();
    this.globalMaskTex = gm.tex;
    this.outerEarthMat = new THREE.ShaderMaterial({
      vertexShader: REGIONAL_OUTER_EARTH_VERT,
      fragmentShader: REGIONAL_OUTER_EARTH_FRAG,
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uGlobalMaskTex: { value: this.globalMaskTex },
        uGlobalMaskValid: { value: gm.valid ? 1 : 0 },
        uCenterLatLon: { value: new THREE.Vector2(initial.lat, initial.lon) },
        uSunDir: { value: sunDir.clone() },
        uSunAltDeg: { value: this.sunAltDeg },
        uCamPosKm: { value: new THREE.Vector3(0, 120, 0) },
      },
    });
    this.outerEarthMesh = new THREE.Mesh(buildOuterEarthGeometry(), this.outerEarthMat);
    this.outerEarthMesh.frustumCulled = false;
    this.outerEarthMesh.renderOrder = 0;
    this.scene.add(this.outerEarthMesh);

    // 2) 더블버퍼 지형 슬롯 2개 (무깜빡임 블록·줌 크로스페이드)
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.slots = [
      createTerrainSlot(maxAniso, sunDir, this.sunAltDeg, windTex, monthF),
      createTerrainSlot(maxAniso, sunDir, this.sunAltDeg, windTex, monthF),
    ];
    this.scene.add(this.slots[0].mesh);
    this.scene.add(this.slots[1].mesh);

    // 3) 실시간 대기 이류 구름 캐노피
    this.cloudGeo = this.buildCloudGeometry(400);
    this.cloudMat = new THREE.ShaderMaterial({
      vertexShader: REGIONAL_CLOUD_VERT,
      fragmentShader: REGIONAL_CLOUD_FRAG,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uCloudAltKm: { value: 18.0 },
        uCloudOpacity: { value: 0.92 },
        uSunDir: { value: sunDir.clone() },
        uSunAltDeg: { value: this.sunAltDeg },
        uWindTex: { value: windTex },
        uWindValid: { value: windTex ? 1 : 0 },
        uMonthF: { value: monthF },
        uBlockLatRange: { value: new THREE.Vector2(35, 39) },
        uBlockLonRange: { value: new THREE.Vector2(125, 129) },
        ...createGlobalCloudUniforms(),
      },
    });
    this.cloudMesh = new THREE.Mesh(this.cloudGeo, this.cloudMat);
    this.cloudMesh.frustumCulled = false;
    this.cloudMesh.renderOrder = 4;
    this.scene.add(this.cloudMesh);

    this.ensureWindAtlas();
    this.ensureNightLights();
    this.syncCloudUniforms();
    this.ensureBlockForView(initial.lat, initial.lon, initial.lonDelta);
    this.requestRender();
  }

  private activeBlock(): RegionalBlockSpec | null {
    return this.slots[this.activeSlotIdx].block;
  }

  private buildCloudGeometry(spanKm: number): THREE.BufferGeometry {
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

  private ensureWindAtlas(): void {
    const year = new Date(this.selectedDateMs).getUTCFullYear();
    if (peekGlobalWindAtlasTexture(year)) return;
    void loadGlobalWindAtlasTexture(year).then((tex) => {
      if (this.disposed) return;
      for (const s of this.slots) {
        s.mat.uniforms.uWindTex.value = tex;
        s.mat.uniforms.uWindValid.value = 1;
      }
      this.cloudMat.uniforms.uWindTex.value = tex;
      this.cloudMat.uniforms.uWindValid.value = 1;
      this.requestRender();
    }).catch(() => {});
  }

  private ensureNightLights(): void {
    const cached = getCachedNightLights();
    if (cached && cached.data.length > 0) return;
    void loadNightLights().then((nl) => {
      if (this.disposed || !nl || nl.data.length === 0) return;
      updateGlobalMaskUrbanChannel(this.globalMaskTex);
      for (const s of this.slots) refreshSlotUrbanChannel(s);
      this.requestRender();
    }).catch(() => {});
  }

  private syncCloudUniforms(): void {
    const onLoaded = () => {
      if (!this.disposed) {
        this.syncCloudUniforms();
        this.requestRender();
      }
    };
    const d = new Date(this.selectedDateMs);
    const monthF = d.getUTCMonth() + (d.getUTCDate() - 1) / 30.5;
    for (const s of this.slots) {
      syncGlobalCloudUniforms(s.mat.uniforms, this.selectedDateMs, onLoaded);
      s.mat.uniforms.uMonthF.value = monthF;
    }
    syncGlobalCloudUniforms(this.cloudMat.uniforms, this.selectedDateMs, onLoaded);
    this.cloudMat.uniforms.uMonthF.value = monthF;
  }

  private promoteSlot(nextIdx: number, nextBlock: RegionalBlockSpec, animateFade: boolean): void {
    const prevSlot = this.slots[this.activeSlotIdx];
    const nextSlot = this.slots[nextIdx];
    this.activeSlotIdx = nextIdx;

    nextSlot.mesh.position.set(0, 0, 0);
    nextSlot.mesh.visible = true;
    nextSlot.mesh.renderOrder = 2;

    if (animateFade && prevSlot.block && prevSlot.mesh.visible) {
      const offset = latLonToBlockKm(nextBlock, prevSlot.block.centerLat, prevSlot.block.centerLon);
      prevSlot.mesh.position.set(offset.xKm, -0.05, offset.zKm);
      prevSlot.mesh.renderOrder = 1;
      prevSlot.mat.uniforms.uLayerAlpha.value = 1.0;
      nextSlot.mat.uniforms.uLayerAlpha.value = 0.01;
      this.fadeStartMs = Date.now();
    } else {
      prevSlot.mesh.visible = false;
      nextSlot.mat.uniforms.uLayerAlpha.value = 1.0;
      this.fadeStartMs = 0;
    }

    this.outerEarthMat.uniforms.uCenterLatLon.value.set(nextBlock.centerLat, nextBlock.centerLon);
    const cloudAltKm = Math.max(8, Math.min(24, nextBlock.spanKm * 0.032));
    this.cloudMat.uniforms.uBlockLatRange.value.set(nextBlock.minLat, nextBlock.maxLat);
    this.cloudMat.uniforms.uBlockLonRange.value.set(nextBlock.minLon, nextBlock.maxLon);
    this.cloudMat.uniforms.uCloudAltKm.value = cloudAltKm;
    const prevCloud = this.cloudGeo;
    this.cloudGeo = this.buildCloudGeometry(nextBlock.spanKm);
    this.cloudMesh.geometry = this.cloudGeo;
    prevCloud.dispose();

    this.updateCamera();
    this.requestRender();
  }

  private ensureBlockForView(lat: number, lon: number, lonDelta: number): void {
    const tiltFactor = Math.max(0, Math.min(1, this.camState.tiltDeg / 60));
    const yawRad = this.camState.yawDeg * D2R;
    const cosLat = Math.max(0.2, Math.cos(lat * D2R));
    const forwardDeg = lonDelta * 0.28 * tiltFactor;
    const targetLat = Math.max(-82, Math.min(82, lat + Math.cos(yawRad) * forwardDeg * cosLat));
    const targetLon = ((((lon + Math.sin(yawRad) * forwardDeg) + 180) % 360) + 360) % 360 - 180;

    const next = buildRegionalBlockSpec(targetLat, targetLon, lonDelta);
    const cur = this.activeBlock();
    if (cur) {
      const pos = latLonToBlockKm(cur, targetLat, targetLon);
      const insideMargin = pos.u > 0.40 && pos.u < 0.60 && pos.v > 0.40 && pos.v < 0.60;
      if (cur.zoom === next.zoom && insideMargin) return;
      if (cur.key === next.key || this.pendingBlockKey === next.key) return;
    }

    const seq = ++this.loadSeq;
    this.pendingBlockKey = next.key;
    const vertExag = regionalExagForZoom(next.zoom);
    const isFirstLoad = !cur;
    const targetIdx = isFirstLoad ? this.activeSlotIdx : 1 - this.activeSlotIdx;
    const targetSlot = this.slots[targetIdx];

    if (isFirstLoad) {
      const cachedDem = assembleCachedDemRgba(next);
      void loadRegionalTerrainMesh(next, {
        vertExag,
        demRgbaOverride: cachedDem ? { w: cachedDem.w, h: cachedDem.h, rgba: cachedDem.rgba } : null,
      }).then((quickMesh) => {
        if (this.disposed || this.loadSeq !== seq) return;
        applyMeshToTerrainSlot(targetSlot, quickMesh);
        this.promoteSlot(targetIdx, next, false);
      });
    }

    void Promise.all([
      loadRegionalTerrainMesh(next, { vertExag }),
      this.stitcher.stitchToSlot(this.renderer, targetSlot, next, () => this.loadSeq === seq),
    ]).then(([demMesh]) => {
      if (this.disposed || this.loadSeq !== seq) return;
      this.pendingBlockKey = null;
      applyMeshToTerrainSlot(targetSlot, demMesh);
      this.promoteSlot(targetIdx, next, !isFirstLoad);
      prefetchAdjacentDemTiles(next);
    });
  }

  private updateCamera(): void {
    const b = this.activeBlock();
    if (!b) return;
    const { lat, lon, lonDelta, yawDeg, tiltDeg, width, height } = this.camState;
    const aspect = Math.max(0.3, width / Math.max(1, height));
    if (Math.abs(this.camera.aspect - aspect) > 1e-4) {
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
    }

    const { xKm, zKm } = latLonToBlockKm(b, lat, lon);
    const cosLat = Math.max(0.15, Math.cos(lat * D2R));
    const viewWidthKm = Math.max(8, lonDelta * 111.32 * cosLat);
    const halfFovV = (CAMERA_FOV_DEG * 0.5) * D2R;
    const distKm = Math.max(12, Math.min(3600, viewWidthKm / (2 * Math.tan(halfFovV) * aspect)));

    const tiltRad = Math.max(0, Math.min(64, tiltDeg)) * D2R;
    const yawRad = yawDeg * D2R;
    const sinT = Math.sin(tiltRad);
    const cosT = Math.cos(tiltRad);
    const sinY = Math.sin(yawRad);
    const cosY = Math.cos(yawRad);
    const horiz = distKm * sinT;
    const vert = Math.max(5, distKm * cosT);
    this.camera.position.set(xKm - horiz * sinY, vert, zKm + horiz * cosY);
    this.camera.up.set(sinY * cosT, sinT, -cosY * cosT).normalize();
    this.camera.lookAt(xKm, 0, zKm);
    this.camera.updateMatrixWorld();

    this.skyMesh.position.copy(this.camera.position);
    this.skyMat.uniforms.uCamPosKm.value.copy(this.camera.position);
    this.outerEarthMat.uniforms.uCamPosKm.value.copy(this.camera.position);
    const tiltFrac = Math.min(1, tiltDeg / 48);
    for (const s of this.slots) {
      s.mat.uniforms.uCamPosKm.value.copy(this.camera.position);
      s.mat.uniforms.uTiltFrac.value = tiltFrac;
    }
  }

  private screenToGroundKm(px: number, py: number): THREE.Vector3 | null {
    if (this.camState.width <= 0 || this.camState.height <= 0) return null;
    const ndcX = (px / this.camState.width) * 2 - 1;
    const ndcY = 1 - (py / this.camState.height) * 2;
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    if (raycaster.ray.direction.y >= -0.05) return null;
    const hit = new THREE.Vector3();
    return raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hit) ? hit : null;
  }

  public panByScreenDelta(x0: number, y0: number, x1: number, y1: number): { lat: number; lon: number } | null {
    const b = this.activeBlock();
    if (!b) return null;
    const p0 = this.screenToGroundKm(x0, y0);
    const p1 = this.screenToGroundKm(x1, y1);
    if (!p0 || !p1) return null;
    const maxStep = Math.max(40, b.spanKm * 0.45);
    const dx = Math.max(-maxStep, Math.min(maxStep, p0.x - p1.x));
    const dz = Math.max(-maxStep, Math.min(maxStep, p0.z - p1.z));
    const cur = latLonToBlockKm(b, this.camState.lat, this.camState.lon);
    return blockKmToLatLon(b, cur.xKm + dx, cur.zKm + dz);
  }

  public setView(next: Partial<BridgeCameraState>): void {
    if (this.disposed) return;
    Object.assign(this.camState, next);
    this.ensureBlockForView(this.camState.lat, this.camState.lon, this.camState.lonDelta);
    this.updateCamera();
    this.requestRender();
  }

  public setEnvironment(sunAltDeg: number, sunAzDeg: number, selectedDateMs: number): void {
    if (this.disposed) return;
    const sunChanged = Math.abs(sunAltDeg - this.sunAltDeg) > 0.05 || Math.abs(sunAzDeg - this.sunAzDeg) > 0.1;
    const timeChanged = Math.abs(selectedDateMs - this.selectedDateMs) > 5000;
    if (!sunChanged && !timeChanged) return;
    this.sunAltDeg = sunAltDeg;
    this.sunAzDeg = sunAzDeg;
    this.selectedDateMs = selectedDateMs;

    const dir = computeSunDir(sunAltDeg, sunAzDeg);
    this.skyMat.uniforms.uSunDir.value.copy(dir);
    this.skyMat.uniforms.uSunAltDeg.value = sunAltDeg;
    this.outerEarthMat.uniforms.uSunDir.value.copy(dir);
    this.outerEarthMat.uniforms.uSunAltDeg.value = sunAltDeg;
    for (const s of this.slots) {
      s.mat.uniforms.uSunDir.value.copy(dir);
      s.mat.uniforms.uSunAltDeg.value = sunAltDeg;
    }
    this.cloudMat.uniforms.uSunDir.value.copy(dir);
    this.cloudMat.uniforms.uSunAltDeg.value = sunAltDeg;
    this.syncCloudUniforms();
    this.requestRender();
  }

  public pickLatLonAtScreen(px: number, py: number): { latitude: number; longitude: number } | null {
    const b = this.activeBlock();
    if (!b) return null;
    const hit = this.screenToGroundKm(px, py);
    if (!hit) return null;
    const ll = blockKmToLatLon(b, hit.x, hit.z);
    return { latitude: ll.lat, longitude: ll.lon };
  }

  public requestRender(): void {
    if (this.disposed) return;
    this.dirty = true;
    if (this.rafId !== null) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      if (this.disposed || !this.dirty) return;
      this.dirty = false;

      let keepAnimating = false;
      if (this.fadeStartMs > 0) {
        const t = Math.min(1, (Date.now() - this.fadeStartMs) / CROSSFADE_MS);
        const curSlot = this.slots[this.activeSlotIdx];
        const prevSlot = this.slots[1 - this.activeSlotIdx];
        curSlot.mat.uniforms.uLayerAlpha.value = t * t * (3 - 2 * t);
        if (t >= 1) {
          prevSlot.mesh.visible = false;
          this.fadeStartMs = 0;
        } else {
          keepAnimating = true;
        }
      }

      const bw = this.gl.drawingBufferWidth;
      const bh = this.gl.drawingBufferHeight;
      if (bw > 0 && bh > 0) this.renderer.setSize(bw, bh, false);
      this.renderer.render(this.scene, this.camera);
      this.gl.endFrameEXP();
      if (keepAnimating) this.requestRender();
    });
  }

  public dispose(): void {
    this.disposed = true;
    this.loadSeq++;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.skyMesh.geometry.dispose();
    this.skyMat.dispose();
    this.outerEarthMesh.geometry.dispose();
    this.outerEarthMat.dispose();
    this.globalMaskTex.dispose();
    for (const s of this.slots) {
      s.geo.dispose();
      s.mat.dispose();
      s.satTarget.dispose();
      s.elevTex.dispose();
    }
    this.stitcher.dispose();
    this.cloudGeo.dispose();
    this.cloudMat.dispose();
    try { this.renderer.dispose(); } catch { /* ignore */ }
  }
}
