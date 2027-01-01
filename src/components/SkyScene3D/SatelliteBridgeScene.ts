/**
 * SatelliteBridgeScene.ts — 3D 과장 지형 위성 브릿지(SatelliteBridge)의 Three.js 씬·더블버퍼·대기 돔 컨트롤러.
 *
 * - 7×7 타일 미세 블록을 더블버퍼 지형 슬롯 2개로 운용(이동·줌 전환 시 DEM+위성이 준비된 뒤 240ms 크로스페이드)하고,
 *   그 아래에 줌 2 단계 넓은 기반 블록(실영상 · 지형)을 깔아 새 영역이 오기 전에도 빈 평면이 보이지 않게 한다.
 * - 카메라를 따라다니는 고공 대기 스카이 돔 + 태양 원반/Mie 코로나 셰이더로 하늘과 지평선을 자연스럽게 잇습니다.
 */
import * as THREE from 'three';
import { Renderer } from 'expo-three';
import type { ExpoWebGLRenderingContext } from 'expo-gl';
import { isAppForeground } from '../../hooks/useAppActive';
import { D2R } from '../../utils/math';
import { getGMSTDeg } from '../../utils/astronomy/celestialCoords';
import {
  assembleCachedDemRgba,
  blockKmToLatLon,
  buildRegionalBlockSpec,
  buildRegionalBlockSpecAtZoom,
  latLonToBlockKm,
  loadRegionalTerrainMesh,
  demoteQueuedDemTiles,
  prefetchAdjacentDemTiles,
  regionalExagForLonDelta,
  tiltedLonDelta,
  type RegionalBlockSpec,
} from '../../utils/terrain/regionalReliefMesh';
import { prefetchZoomNeighborBlocks } from '../../utils/terrain/satTileCache';
import { createGlobalCloudUniforms, syncGlobalCloudUniforms } from '../../utils/weather/globalCloudGrid';
import { loadGlobalWindAtlasTexture, peekGlobalWindAtlasTexture } from '../../utils/weather/globalWindCirculation';
import { getCachedNightLights, loadNightLights } from '../../utils/buildings/nightLightsAsset';
import { hasNightLightData } from '../../utils/buildings/cityLightMap';
import {
  REGIONAL_CLOUD_FRAG,
  REGIONAL_CLOUD_VERT,
  REGIONAL_OUTER_EARTH_FRAG,
  REGIONAL_OUTER_EARTH_VERT,
  REGIONAL_SKY_FRAG,
  REGIONAL_SKY_VERT,
} from './SatelliteBridgeShaders';
import { sunAngularRadiusRad } from '../../utils/sunAngularRadius';
import { PanPredictor } from './panPredictor';
import { BridgeFrameRenderer } from './bridgeFrameRenderer';
import { loadMeshProgressive } from './satelliteBlockLoad';
import { SatelliteCityLayer } from './SatelliteCityLayer';
import { sampleDemTelemetry } from '../../utils/learn/stageDataCalc';
import {
  SatelliteTileStitcher,
  applyMeshToTerrainSlot,
  buildCloudCanopyGeometry,
  buildOuterEarthGeometry,
  computeClampedGroundPanKm,
  screenRayToEarthKm,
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
  fovZoom?: number;
  exagScale?: number;
}

const CAMERA_FOV_DEG = 46;
const CAMERA_FOV_WIDE_DEG = 62; // 비행기 시점(기울기 ≥ ~70°)에서 세로 화각을 넓혀 하늘 · 지평선을 더 담는다
const CROSSFADE_MS = 240;
/** 블록이 올라온 뒤 이만큼 조용해야 앞뒤 확대 단계를 미리 받는다 */
const ZOOM_PREFETCH_IDLE_MS = 600;
const _northAxis = new THREE.Vector3(0, 0, -1);
const _localUp = new THREE.Vector3();
const _localEast = new THREE.Vector3();
const _localNorth = new THREE.Vector3();
const _projVec = new THREE.Vector3();
const _panHit0 = new THREE.Vector3();
const _panHit1 = new THREE.Vector3();

function computeSunDir(altDeg: number, azDeg: number): THREE.Vector3 {
  const alt = altDeg * D2R;
  const az = azDeg * D2R;
  const cAlt = Math.cos(alt);
  return new THREE.Vector3(cAlt * Math.sin(az), Math.sin(alt), -cAlt * Math.cos(az)).normalize();
}

/** 로컬 하늘 방향(x=동, y=천정, z=남)을 항성시·위도·경도 기준 적도 천구 좌표로 회전합니다. */
function updateStarRotMatrix(out: THREE.Matrix3, dateMs: number, latDeg: number, lonDeg: number): THREE.Matrix3 {
  const lst = (getGMSTDeg(new Date(dateMs)) + lonDeg) * D2R;
  const lat = latDeg * D2R;
  const sinT = Math.sin(lst), cosT = Math.cos(lst);
  const sinP = Math.sin(lat), cosP = Math.cos(lat);
  return out.set(
    -sinT, cosP * cosT, sinP * cosT,
    cosT, cosP * sinT, sinP * sinT,
    0, sinP, -cosP,
  );
}

export class SatelliteBridgeScene {
  private gl: ExpoWebGLRenderingContext;
  private renderer: THREE.WebGLRenderer;
  /** 먼저 그리는 층: 하늘 · 외곽 지구 · 기반(넓고 거친) 지형. 그 뒤 깊이만 비우고 미세 지형 · 구름을 얹는다. */
  private baseScene = new THREE.Scene();
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;

  private skyMat: THREE.ShaderMaterial;
  private skyMesh: THREE.Mesh;
  private globalMaskTex: THREE.DataTexture;
  private outerEarthMat: THREE.ShaderMaterial;
  private outerEarthMesh: THREE.Mesh;
  private slots: [TerrainSlot, TerrainSlot];
  /** 미세 블록보다 줌 2 단계(4 배) 넓은 실영상 · 지형 기반 — 새 영역이 올 때까지 빈 평면 대신 흐릿한 실제 땅이 깔려 있게 한다. */
  private baseSlot: TerrainSlot;
  private baseLoading = false;
  private city = new SatelliteCityLayer(); private pan = new PanPredictor(); private frame!: BridgeFrameRenderer;
  private loading = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private stitcher = new SatelliteTileStitcher();
  private activeSlotIdx = 0;
  private fadeStartMs = 0;

  private cloudGeo: THREE.BufferGeometry;
  private cloudMat: THREE.ShaderMaterial;
  private cloudMesh: THREE.Mesh;

  private pendingBlock: RegionalBlockSpec | null = null;
  private zoomPrefetchTimer: ReturnType<typeof setTimeout> | null = null;
  private loadSeq = 0;
  private lastPanDirX = 0;
  private lastPanDirY = 0;
  private disposed = false;
  private dirty = true;
  private rafId: number | null = null;

  private camState: BridgeCameraState;
  private sunAltDeg = 35;
  private sunAzDeg = 180;
  private selectedDateMs = Date.now();
  private lastCamAltKm = 50;
  private lastViewWidthKm = 60;
  private lastDemTelKey = '';
  private lastDemTel: ReturnType<typeof sampleDemTelemetry> | null = null;

  constructor(gl: ExpoWebGLRenderingContext, initial: BridgeCameraState) {
    this.gl = gl;
    this.camState = { ...initial };
    this.renderer = new Renderer({ gl }) as unknown as THREE.WebGLRenderer;
    this.renderer.debug.checkShaderErrors = false;
    this.renderer.setSize(gl.drawingBufferWidth, gl.drawingBufferHeight, false);
    this.renderer.setClearColor(0x061121, 1);
    this.renderer.autoClear = false; this.frame = new BridgeFrameRenderer(this.renderer, () => this.requestRender(), (r) => this.city.bakeShadow(r, [this.slots[0], this.slots[1]]));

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
        uSunCosR: { value: Math.cos(sunAngularRadiusRad(this.selectedDateMs)) }, uSunDir: { value: sunDir.clone() },
        uSunAltDeg: { value: this.sunAltDeg },
        uCamPosKm: { value: new THREE.Vector3(0, 120, 0) },
        uStarRot: { value: updateStarRotMatrix(new THREE.Matrix3(), this.selectedDateMs, initial.lat, initial.lon) },
      },
    });
    this.skyMesh = new THREE.Mesh(new THREE.SphereGeometry(9000, 32, 20), this.skyMat);
    this.skyMesh.frustumCulled = false;
    this.skyMesh.renderOrder = -10;
    this.baseScene.add(this.skyMesh);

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
    this.baseScene.add(this.outerEarthMesh);

    // 2) 더블버퍼 지형 슬롯 2개 (무깜빡임 블록·줌 크로스페이드)
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.slots = [
      createTerrainSlot(maxAniso, sunDir, this.sunAltDeg, windTex, monthF),
      createTerrainSlot(maxAniso, sunDir, this.sunAltDeg, windTex, monthF),
    ];
    this.scene.add(this.slots[0].mesh);
    this.scene.add(this.slots[1].mesh);
    this.baseSlot = createTerrainSlot(maxAniso, sunDir, this.sunAltDeg, windTex, monthF, 1024);
    this.baseSlot.mesh.renderOrder = 1;
    this.baseScene.add(this.baseSlot.mesh);
    this.applyExag();

    // 3) 실시간 대기 이류 구름 캐노피
    this.cloudGeo = buildCloudCanopyGeometry(400);
    this.cloudMat = new THREE.ShaderMaterial({
      vertexShader: REGIONAL_CLOUD_VERT,
      fragmentShader: REGIONAL_CLOUD_FRAG,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uCloudAltKm: { value: 18.0 },
        uCloudOpacity: { value: 0.92 },
        uCamPosKm: { value: new THREE.Vector3(0, 120, 0) },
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
    this.cloudMesh.visible = false; // 구름 임시 제거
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

  private allSlots(): TerrainSlot[] {
    return [this.slots[0], this.slots[1], this.baseSlot];
  }

  /** 세로 과장 배율은 확대 폭의 연속 함수 × 사용자 과장 배율 — 모든 층이 같은 값을 쓴다. */
  private applyExag(): void {
    const scale = Math.max(0.5, Math.min(3.0, this.camState.exagScale ?? 1));
    const k = regionalExagForLonDelta(this.camState.lonDelta) * scale;
    for (const s of this.allSlots()) s.mat.uniforms.uVertExag.value = k;
  }

  /** 기반 블록의 위치를 미세 블록 기준 좌표계로 맞춘다(곡률 보정은 정점 셰이더의 uBlockOffsetKm). */
  private placeBase(): void {
    const fine = this.activeBlock();
    const b = this.baseSlot.block;
    if (!fine || !b) return;
    const o = latLonToBlockKm(fine, b.centerLat, b.centerLon);
    this.baseSlot.mesh.position.set(o.xKm, 0, o.zKm);
    this.baseSlot.mat.uniforms.uBlockOffsetKm.value.set(o.xKm, o.zKm);
    this.baseSlot.mesh.visible = true;
  }

  private ensureWindAtlas(): void {
    const year = new Date(this.selectedDateMs).getUTCFullYear();
    if (peekGlobalWindAtlasTexture(year)) return;
    void loadGlobalWindAtlasTexture(year).then((tex) => {
      if (this.disposed) return;
      for (const s of this.allSlots()) {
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
    if (hasNightLightData(cached)) return;
    void loadNightLights().then((nl) => {
      if (this.disposed || !hasNightLightData(nl)) return;
      updateGlobalMaskUrbanChannel(this.globalMaskTex);
      for (const s of this.allSlots()) refreshSlotUrbanChannel(s);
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
    for (const s of this.allSlots()) {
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
    nextSlot.mat.uniforms.uBlockOffsetKm.value.set(0, 0);
    nextSlot.mesh.visible = true;
    nextSlot.mesh.renderOrder = 2;
    // 같은 줌 이동은 겹치는 영역의 고도·영상·조명이 동일하므로 즉시 교체(고도 들썩임·잔상 0). 줌이 바뀔 때만 크로스페이드.
    const shouldFade = animateFade && prevSlot !== nextSlot && prevSlot.block && prevSlot.mesh.visible && prevSlot.block.zoom !== nextBlock.zoom;
    if (shouldFade && prevSlot.block) {
      const offset = latLonToBlockKm(nextBlock, prevSlot.block.centerLat, prevSlot.block.centerLon);
      prevSlot.mesh.position.set(offset.xKm, 0, offset.zKm);
      prevSlot.mat.uniforms.uBlockOffsetKm.value.set(offset.xKm, offset.zKm);
      prevSlot.mesh.renderOrder = 1; prevSlot.mat.depthWrite = true;
      prevSlot.mat.uniforms.uLayerAlpha.value = 1.0;
      nextSlot.mat.depthWrite = false;
      nextSlot.mat.uniforms.uLayerAlpha.value = 0.01;
      this.fadeStartMs = Date.now();
    } else {
      if (prevSlot !== nextSlot) prevSlot.mesh.visible = false;
      nextSlot.mat.depthWrite = true;
      nextSlot.mat.uniforms.uLayerAlpha.value = 1.0;
      this.fadeStartMs = 0;
    }

    this.outerEarthMat.uniforms.uCenterLatLon.value.set(nextBlock.centerLat, nextBlock.centerLon);
    const cloudAltKm = Math.max(8, Math.min(24, nextBlock.spanKm * 0.032));
    this.cloudMat.uniforms.uBlockLatRange.value.set(nextBlock.minLat, nextBlock.maxLat);
    this.cloudMat.uniforms.uBlockLonRange.value.set(nextBlock.minLon, nextBlock.maxLon);
    this.cloudMat.uniforms.uCloudAltKm.value = cloudAltKm;

    this.placeBase(); this.syncCity(); this.updateCamera(); this.requestRender();
  }
  /** 도시 높이 격자(줌 ≥ 10)를 시점에 맞춰 받고 미세 슬롯에 반영. */
  private syncCity = (): void => this.city.sync(this.camState.lat, this.camState.lon, this.activeBlock()?.zoom ?? 0, [this.slots[0], this.slots[1]], () => this.requestRender());
  private scheduleRetry(): void {
    if (this.retryTimer !== null || this.disposed) return;
    this.retryTimer = setTimeout(() => { this.retryTimer = null; if (!this.disposed) this.ensureBlockForView(this.camState.lat, this.camState.lon, this.camState.lonDelta); }, CROSSFADE_MS + 40);
  }

  /** 현재 시점에 맞는 미세 블록을 보장(실제 시점 기준 선택 · 이동 중엔 완성 블록이 준비된 뒤 한 번에 교체). */
  private ensureBlockForView(lat: number, lon: number, lonDelta: number): void {
    const tiltFactor = Math.max(0, Math.min(1, this.camState.tiltDeg / 60));
    const yawRad = this.camState.yawDeg * D2R, cosLat = Math.max(0.2, Math.cos(lat * D2R));
    const forwardDeg = lonDelta * 0.22 * tiltFactor;
    const targetLat = Math.max(-82, Math.min(82, lat + Math.cos(yawRad) * forwardDeg * cosLat));
    const targetLon = ((lon + Math.sin(yawRad) * forwardDeg + 540) % 360) - 180;

    const cur = this.activeBlock();
    if (cur && this.pan.prefetchDue(Date.now())) { const d = this.pan.dir(); this.stitcher.prefetchRing(cur, d.x, d.y); prefetchAdjacentDemTiles(cur); }
    const zoomLonDelta = tiltedLonDelta(lonDelta, this.camState.tiltDeg);
    const next = buildRegionalBlockSpec(targetLat, targetLon, zoomLonDelta, cur?.zoom);
    if (cur) {
      const pos = latLonToBlockKm(cur, targetLat, targetLon);
      if (cur.zoom === next.zoom && pos.u > 0.28 && pos.u < 0.72 && pos.v > 0.28 && pos.v < 0.72) { this.ensureBaseForView(); return; }
      if (cur.key === next.key) { this.ensureBaseForView(); return; }
    }
    if (this.loading) {
      // 받는 중인 블록이 아직 쓸모 있으면 기다리고, 시점이 그 밖으로 나갔으면 버리고 지금 볼 블록부터 받는다.
      const p = this.pendingBlock;
      const at = p ? latLonToBlockKm(p, targetLat, targetLon) : null;
      if (!cur || !p || !at || (Math.abs(p.zoom - next.zoom) <= 1 && at.u > 0.15 && at.u < 0.85 && at.v > 0.15 && at.v < 0.85)) return;
      this.loading = false; demoteQueuedDemTiles();
    }
    if (this.fadeStartMs > 0) { this.scheduleRetry(); return; }

    const isFirstLoad = !cur;
    this.loading = true; this.pendingBlock = next;
    const seq = ++this.loadSeq, wanted = () => !this.disposed && this.loadSeq === seq;
    const vertExag = 1.0;
    const targetIdx = isFirstLoad ? this.activeSlotIdx : 1 - this.activeSlotIdx;
    const targetSlot = this.slots[targetIdx];
    let fullDone = false;

    if (isFirstLoad) {
      const cachedDem = assembleCachedDemRgba(next);
      void loadRegionalTerrainMesh(next, { vertExag, demRgbaOverride: cachedDem ? { w: cachedDem.w, h: cachedDem.h, rgba: cachedDem.rgba } : null }).then((quickMesh) => {
        if (this.disposed || fullDone) return;
        applyMeshToTerrainSlot(targetSlot, quickMesh); this.promoteSlot(targetIdx, next, false);
      }).catch(() => {});
    }

    const prevCenter = cur ? { lat: cur.centerLat, lon: cur.centerLon } : null;
    const meshPromise = loadMeshProgressive(next, vertExag, (m) => {
      if (!this.disposed && targetSlot.block?.key === next.key) { applyMeshToTerrainSlot(targetSlot, m); this.requestRender(); }
    }, () => wanted() || (!this.disposed && targetSlot.block?.key === next.key));
    void Promise.all([
      meshPromise,
      this.stitcher.stitchToSlot(this.renderer, targetSlot, next, () => !this.disposed, this.baseSlot, { onLateTile: () => this.requestRender() }),
    ]).then(([demMesh]) => {
      fullDone = true;
      if (!wanted()) return;
      this.loading = false; this.pendingBlock = null;
      applyMeshToTerrainSlot(targetSlot, demMesh);
      this.promoteSlot(targetIdx, next, !isFirstLoad);
      if (prevCenter) { this.lastPanDirX = (next.centerLon - prevCenter.lon) * Math.cos(next.centerLat * D2R); this.lastPanDirY = -(next.centerLat - prevCenter.lat); }
      // 첫 블록(오르는 중)에는 옆 타일보다 도착해서 볼 확대 단계가 먼저 — 둘레는 멎은 뒤에 받는다.
      if (!isFirstLoad) { prefetchAdjacentDemTiles(next); this.stitcher.prefetchRing(next, this.lastPanDirX, this.lastPanDirY); }
      this.scheduleZoomPrefetch();
      this.ensureBlockForView(this.camState.lat, this.camState.lon, this.camState.lonDelta);
    }).catch(() => { fullDone = true; if (wanted()) { this.loading = false; this.pendingBlock = null; } });
  }

  /** 앞뒤 확대 단계 미리 받기는 움직임이 멎은 뒤에만 — 이동 중에는 다음 지역이 먼저다. */
  private scheduleZoomPrefetch(): void {
    if (this.zoomPrefetchTimer !== null) clearTimeout(this.zoomPrefetchTimer);
    this.zoomPrefetchTimer = setTimeout(() => {
      this.zoomPrefetchTimer = null;
      const b = this.activeBlock();
      if (this.disposed || !b) return;
      if (this.loading || this.baseLoading) { this.scheduleZoomPrefetch(); return; }
      prefetchZoomNeighborBlocks(b, this.camState.lat, this.camState.lon);
      this.stitcher.prefetchZoomNeighbors(this.camState.lat, this.camState.lon, b.zoom);
      prefetchAdjacentDemTiles(b);
      this.stitcher.prefetchRing(b, this.lastPanDirX, this.lastPanDirY);
    }, ZOOM_PREFETCH_IDLE_MS);
  }

  /** 기반 블록(미세보다 줌 −2)을 보장한다. 미세 블록이 있어야 위치를 맞출 수 있으므로 그 뒤에 시작. */
  private ensureBaseForView(): void {
    const fine = this.activeBlock();
    if (!fine || this.baseLoading) return;
    const wantZoom = Math.max(6, fine.zoom - 2);
    const { lat, lon } = this.camState;
    const cur = this.baseSlot.block;
    if (cur) {
      const pos = latLonToBlockKm(cur, lat, lon);
      if (cur.zoom === wantZoom && pos.u > 0.30 && pos.u < 0.70 && pos.v > 0.30 && pos.v < 0.70) { this.placeBase(); return; }
    }
    const next = buildRegionalBlockSpecAtZoom(Math.max(-82, Math.min(82, lat)), lon, wantZoom);
    if (cur && cur.key === next.key) return;
    this.baseLoading = true;
    void Promise.all([
      loadRegionalTerrainMesh(next, { vertExag: 1.0 }),
      this.stitcher.stitchToSlot(this.renderer, this.baseSlot, next, () => !this.disposed),
    ]).then(([mesh]) => {
      this.baseLoading = false;
      if (this.disposed) return;
      applyMeshToTerrainSlot(this.baseSlot, mesh);
      this.baseSlot.mat.uniforms.uLayerAlpha.value = 1.0;
      this.baseSlot.mesh.renderOrder = 1;
      this.placeBase();
      this.requestRender();
      this.ensureBaseForView(); // 그새 시점이 크게 움직였으면 이어서
    }).catch(() => { this.baseLoading = false; });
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
    const dropKm = (xKm * xKm + zKm * zKm) / (2 * 6371); // 블록은 자기 중심 기준으로 휘어 구워짐 → 바라보는 땅의 높이가 블록마다 달라 시선이 어긋나지 않게 보정
    const cosLat = Math.max(0.15, Math.cos(b.centerLat * D2R)); // 블록 축척(타일 km)은 블록 중심 위도 기준 — 같은 폭이 블록이 바뀌어도 같은 화면 폭이 되게
    const viewWidthKm = Math.max(2, lonDelta * 111.31949 * cosLat);
    const halfFovV = (CAMERA_FOV_DEG * 0.5) * D2R;
    const distKm = Math.max(4, Math.min(3600, viewWidthKm / (2 * Math.tan(halfFovV) * aspect)));

    const wideT = Math.max(0, Math.min(1, (tiltDeg - 50) / 25));
    const baseFov = CAMERA_FOV_DEG + (CAMERA_FOV_WIDE_DEG - CAMERA_FOV_DEG) * (wideT * wideT * (3 - 2 * wideT));
    const fovZoom = Math.max(0.5, Math.min(4.0, this.camState.fovZoom ?? 1));
    const fov = Math.max(10, Math.min(95, baseFov / fovZoom));
    if (Math.abs(this.camera.fov - fov) > 1e-3) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
    const tiltRad = Math.max(0, Math.min(82, tiltDeg)) * D2R, yawRad = yawDeg * D2R;
    const sinT = Math.sin(tiltRad), cosT = Math.cos(tiltRad), sinY = Math.sin(yawRad), cosY = Math.cos(yawRad);
    const horiz = distKm * sinT, vert = Math.max(5, distKm * cosT);
    this.lastCamAltKm = vert; this.lastViewWidthKm = viewWidthKm / fovZoom;
    // 지구 곡면의 실제 법선(localUp)을 기준으로 카메라를 배치해 블록 중심이 바뀌어도 기울기·각도가 튀지 않게 한다.
    _localUp.set(xKm, 6371 - dropKm, zKm).normalize();
    _localEast.crossVectors(_northAxis, _localUp).normalize();
    _localNorth.crossVectors(_localUp, _localEast).normalize();
    const backX = -_localEast.x * sinY - _localNorth.x * cosY, backY = -_localEast.y * sinY - _localNorth.y * cosY, backZ = -_localEast.z * sinY - _localNorth.z * cosY;
    this.camera.position.set(xKm + backX * horiz + _localUp.x * vert, -dropKm + backY * horiz + _localUp.y * vert, zKm + backZ * horiz + _localUp.z * vert);
    this.camera.up.set(-backX * cosT + _localUp.x * sinT, -backY * cosT + _localUp.y * sinT, -backZ * cosT + _localUp.z * sinT).normalize();
    this.camera.lookAt(xKm, -dropKm, zKm);
    this.camera.updateMatrixWorld();

    this.skyMesh.position.copy(this.camera.position);
    this.skyMat.uniforms.uCamPosKm.value.copy(this.camera.position);
    updateStarRotMatrix(this.skyMat.uniforms.uStarRot.value as THREE.Matrix3, this.selectedDateMs, lat, lon);
    this.outerEarthMat.uniforms.uCamPosKm.value.copy(this.camera.position);
    this.cloudMat.uniforms.uCamPosKm.value.copy(this.camera.position);
    const tiltFrac = Math.min(1, tiltDeg / 48);
    for (const s of this.allSlots()) {
      s.mat.uniforms.uCamPosKm.value.copy(this.camera.position);
      s.mat.uniforms.uTiltFrac.value = tiltFrac;
    }
  }

  /** 화면 점 → 지면(구) 교점(km, 미세 블록 좌표). 지평선 너머면 null. */
  private screenToGroundKm(px: number, py: number, out?: THREE.Vector3): THREE.Vector3 | null {
    if (this.camState.width <= 0 || this.camState.height <= 0) return null;
    return screenRayToEarthKm(this.camera, (px / this.camState.width) * 2 - 1, 1 - (py / this.camState.height) * 2, out);
  }

  public panByScreenDelta(x0: number, y0: number, x1: number, y1: number): { lat: number; lon: number } | null {
    if (Math.hypot(x1 - x0, y1 - y0) < 1e-4) return null;
    const { width, height, yawDeg, lonDelta, fovZoom, lat, lon } = this.camState;
    const b = this.activeBlock();
    if (!b) {
      const safeW = Math.max(1, width);
      const degPerPx = lonDelta / (safeW * Math.max(0.5, fovZoom ?? 1));
      const cosLat = Math.max(0.15, Math.cos(lat * D2R));
      const yawRad = yawDeg * D2R;
      const sinY = Math.sin(yawRad), cosY = Math.cos(yawRad);
      const rightPx = -(x1 - x0), fwdPx = y1 - y0;
      const dEastDeg = (rightPx * cosY + fwdPx * sinY) * degPerPx;
      const dNorthDeg = (-rightPx * sinY + fwdPx * cosY) * degPerPx * cosLat;
      return {
        lat: Math.max(-82, Math.min(82, lat + dNorthDeg)),
        lon: (((lon + dEastDeg) + 540) % 360) - 180,
      };
    }
    const aspect = Math.max(0.3, width / Math.max(1, height));
    const viewWidthKm = Math.max(2, lonDelta * 111.31949 * Math.max(0.15, Math.cos(b.centerLat * D2R)));
    const distKm = Math.max(4, Math.min(3600, viewWidthKm / (2 * Math.tan(CAMERA_FOV_DEG * 0.5 * D2R) * aspect)));
    const targetKmPerPx = (2 * distKm * Math.tan(Math.max(10, Math.min(95, this.camera.fov)) * 0.5 * D2R)) / Math.max(1, height);
    const { dx, dz } = computeClampedGroundPanKm(
      this.screenToGroundKm(x0, y0, _panHit0), this.screenToGroundKm(x1, y1, _panHit1),
      x1 - x0, y1 - y0, targetKmPerPx, yawDeg * D2R, fovZoom ?? 1, Math.max(40, b.spanKm * 0.45),
    );
    const cur = latLonToBlockKm(b, lat, lon);
    return blockKmToLatLon(b, cur.xKm + dx, cur.zKm + dz);
  }

  public setView(next: Partial<BridgeCameraState>): void {
    if (this.disposed) return;
    Object.assign(this.camState, next);
    this.pan.update(this.camState.lat, this.camState.lon, Date.now());
    this.applyExag();
    this.ensureBlockForView(this.camState.lat, this.camState.lon, this.camState.lonDelta); this.syncCity();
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
    this.skyMat.uniforms.uSunDir.value.copy(dir); this.skyMat.uniforms.uSunCosR.value = Math.cos(sunAngularRadiusRad(selectedDateMs));
    this.skyMat.uniforms.uSunAltDeg.value = sunAltDeg;
    updateStarRotMatrix(this.skyMat.uniforms.uStarRot.value as THREE.Matrix3, selectedDateMs, this.camState.lat, this.camState.lon);
    this.outerEarthMat.uniforms.uSunDir.value.copy(dir);
    this.outerEarthMat.uniforms.uSunAltDeg.value = sunAltDeg;
    for (const s of this.allSlots()) {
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

  /** 위도·경도를 지구 곡률 보정된 3D 지면 좌표로 변환해 현재 카메라 화면 좌표(px)로 투영합니다. 화면 밖이면 null. */
  public projectLatLonToScreen(lat: number, lon: number): { x: number; y: number } | null {
    const b = this.activeBlock();
    if (!b) return null;
    const { xKm, zKm } = latLonToBlockKm(b, lat, lon);
    const dropKm = (xKm * xKm + zKm * zKm) / (2 * 6371);
    _projVec.set(xKm, -dropKm, zKm).project(this.camera);
    if (_projVec.z < -1 || _projVec.z > 1) return null;
    const x = (_projVec.x * 0.5 + 0.5) * this.camState.width;
    const y = (1 - (_projVec.y * 0.5 + 0.5)) * this.camState.height;
    if (x < -24 || x > this.camState.width + 24 || y < -24 || y > this.camState.height + 24) return null;
    return { x, y };
  }

  /** 현재 위성 시점의 카메라 · 지형(DEM) 요약 텔레메트리를 반환합니다. 드래그 중에는 12.8MB DEM 재조립을 생략하고 정착 시에만 갱신합니다. */
  public getTelemetry(includeDem = false) {
    const b = this.activeBlock();
    if (includeDem && b) {
      const qKey = `${b.key}|${this.camState.lat.toFixed(3)}|${this.camState.lon.toFixed(3)}`;
      if (qKey !== this.lastDemTelKey) {
        const cached = assembleCachedDemRgba(b);
        const pos = cached ? latLonToBlockKm(b, this.camState.lat, this.camState.lon) : null;
        this.lastDemTel = cached && pos ? sampleDemTelemetry(b.spanKm, pos.u, pos.v, cached.w, cached.h, cached.rgba) : null;
        this.lastDemTelKey = qKey;
      }
    }
    const d = this.lastDemTel;
    return { camAltKm: this.lastCamAltKm, viewWidthKm: this.lastViewWidthKm, blockZoom: b?.zoom ?? 10, groundElevM: d?.groundElevM ?? null, peakElevM: d?.peakElevM ?? null, peakDistKm: d?.peakDistKm ?? null, peakAzDeg: d?.peakAzDeg ?? null, westHorizonDeg: d?.westHorizonDeg ?? null };
  }

  /** 전환 겹침 구간에서 렌더 배율 상한(1 = 제한 없음). */
  public setQualityCap(cap: number): void { if (Math.abs(this.frame.maxScale - cap) > 1e-3) { this.frame.maxScale = cap; this.requestRender(); } }
  public requestRender(): void {
    if (this.disposed || !isAppForeground()) return;
    this.dirty = true;
    if (this.rafId !== null) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      if (this.disposed || !this.dirty || !isAppForeground()) return;
      this.dirty = false;

      let keepAnimating = false;
      if (this.fadeStartMs > 0) {
        const t = Math.min(1, (Date.now() - this.fadeStartMs) / CROSSFADE_MS);
        const curSlot = this.slots[this.activeSlotIdx], prevSlot = this.slots[1 - this.activeSlotIdx];
        curSlot.mat.uniforms.uLayerAlpha.value = t * t * (3 - 2 * t);
        if (t >= 1) { prevSlot.mesh.visible = false; curSlot.mat.depthWrite = true; this.fadeStartMs = 0; } else keepAnimating = true;
      }
      const bw = this.gl.drawingBufferWidth, bh = this.gl.drawingBufferHeight;
      if (bw > 0 && bh > 0) this.frame.render(bw, bh, this.baseScene, this.scene, this.camera, this.allSlots()); // 조명 굽기 + 동적 해상도
      this.gl.endFrameEXP();
      if (keepAnimating) this.requestRender();
    });
  }

  public dispose(): void {
    this.disposed = true; this.loadSeq++;
    if (this.rafId !== null) { cancelAnimationFrame(this.rafId); this.rafId = null; }
    if (this.retryTimer !== null) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    if (this.zoomPrefetchTimer !== null) { clearTimeout(this.zoomPrefetchTimer); this.zoomPrefetchTimer = null; }
    this.skyMesh.geometry.dispose(); this.skyMat.dispose();
    this.outerEarthMesh.geometry.dispose(); this.outerEarthMat.dispose(); this.globalMaskTex.dispose();
    for (const s of this.allSlots()) { s.geo.dispose(); s.mat.dispose(); s.satTarget.dispose(); s.lightTarget.dispose(); s.elevTex.dispose(); s.hiTex.dispose(); }
    this.stitcher.dispose(); this.city.dispose(); this.frame.dispose();
    this.cloudGeo.dispose(); this.cloudMat.dispose();
    try { this.renderer.dispose(); } catch { /* ignore */ }
  }
}
