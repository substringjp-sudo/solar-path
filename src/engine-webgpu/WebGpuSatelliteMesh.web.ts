/**
 * WebGpuSatelliteMesh.web.ts — 네이티브 WebGPU 위성 모드 3D 과장 DEM 지형 메시 · Esri 위성 타일 로더.
 *
 * - 기존 `GPUDevice` 위에 5×5 Web Mercator 타일 블록(Esri World Imagery 1280×1280 + AWS Terrarium DEM)을
 *   비동기로 받아 지구 중심 구면 좌표계 128×128 정점 메시로 구워 올립니다.
 * - 해석적 지구본(`earthGlobe.wgsl.ts`) 패스 바로 위에 알파 블렌딩·Reverse-Z 깊이로 겹쳐 그려
 *   푸른 대기 수평선과 고해상도 3D 산맥이 한 캔버스 안에서 끊김 없이 이어집니다.
 */
import { mercatorTileToLatLon } from '../utils/terrain/regionalReliefMesh';
import { esriWorldImageryUrl, latLonToMercatorTile } from '../utils/terrain/satelliteBridgeTiles';
import { SATELLITE_TERRAIN_WGSL } from './shaders/satelliteTerrain.wgsl';
import {
  GPU_BUFFER_USAGE,
  GPU_TEXTURE_USAGE,
  type MinimalGPUBuffer,
  type MinimalGPUDevice,
  type MinimalGPUTexture,
} from './webgpuTypes';

const EARTH_RADIUS_KM = 6371.0;
const DEG2RAD = Math.PI / 180;
const BLOCK_SIDE = 5;
const HALF_SIDE = 2; // center ± 2
const TILE_PX = 256;
const ATLAS_PX = BLOCK_SIDE * TILE_PX; // 1280
const GRID_N = 128; // 128 × 128 vertices
const VERT_FLOATS = 10; // pos(3) + normal(3) + uvElev(4)
const UNIFORM_FLOATS = 28; // 7 × vec4<f32>
const UNIFORM_BYTES = UNIFORM_FLOATS * 4;

const terrariumUrl = (z: number, x: number, y: number): string =>
  `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;

function zoomForAltKm(altKm: number): number {
  if (altKm < 38) return 11;
  if (altKm < 80) return 10;
  if (altKm < 145) return 9;
  return 8;
}

function exagForZoom(zoom: number): number {
  if (zoom >= 11) return 2.2;
  if (zoom === 10) return 2.6;
  if (zoom === 9) return 3.2;
  return 3.8;
}

function earthDir(latRad: number, lonRad: number): [number, number, number] {
  const c = Math.cos(latRad);
  return [c * Math.sin(lonRad), Math.sin(latRad), c * Math.cos(lonRad)];
}

function buildGridIndices(n: number): Uint32Array {
  const quads = (n - 1) * (n - 1);
  const idx = new Uint32Array(quads * 6);
  let k = 0;
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const a = r * n + c;
      const b = a + 1;
      const d = a + n;
      const e = d + 1;
      idx[k++] = a; idx[k++] = d; idx[k++] = b;
      idx[k++] = b; idx[k++] = d; idx[k++] = e;
    }
  }
  return idx;
}

function buildBlockVertices(
  zoom: number,
  originX: number,
  originY: number,
  elevGridKm: Float32Array,
  exag: number,
): Float32Array {
  const verts = new Float32Array(GRID_N * GRID_N * VERT_FLOATS);
  const tileN = Math.pow(2, zoom);
  const basePos = new Float32Array(GRID_N * GRID_N * 3);
  const actualPos = new Float32Array(GRID_N * GRID_N * 3);

  for (let r = 0; r < GRID_N; r++) {
    const v = r / (GRID_N - 1);
    const my = originY + v * BLOCK_SIDE;
    for (let c = 0; c < GRID_N; c++) {
      const u = c / (GRID_N - 1);
      const mx = originX + u * BLOCK_SIDE;
      const { lat, lon } = mercatorTileToLatLon(mx, my, zoom);
      const dir = earthDir(lat * DEG2RAD, lon * DEG2RAD);
      const gi = r * GRID_N + c;
      const elevKm = Math.max(0, elevGridKm[gi]);
      const p3 = gi * 3;
      basePos[p3] = dir[0] * EARTH_RADIUS_KM;
      basePos[p3 + 1] = dir[1] * EARTH_RADIUS_KM;
      basePos[p3 + 2] = dir[2] * EARTH_RADIUS_KM;
      const rad = EARTH_RADIUS_KM + elevKm * exag;
      actualPos[p3] = dir[0] * rad;
      actualPos[p3 + 1] = dir[1] * rad;
      actualPos[p3 + 2] = dir[2] * rad;

      const vo = gi * VERT_FLOATS;
      verts[vo] = basePos[p3];
      verts[vo + 1] = basePos[p3 + 1];
      verts[vo + 2] = basePos[p3 + 2];
      // normal filled below
      verts[vo + 6] = u;
      verts[vo + 7] = v;
      verts[vo + 8] = elevKm;
      verts[vo + 9] = elevKm > 0.002 ? 1.0 : 0.0;
    }
  }

  // 중심차분으로 실제 과장 지형 법선 산출 (지구 중심 좌표계)
  const _unused = tileN;
  void _unused;
  for (let r = 0; r < GRID_N; r++) {
    const r0 = Math.max(0, r - 1);
    const r1 = Math.min(GRID_N - 1, r + 1);
    for (let c = 0; c < GRID_N; c++) {
      const c0 = Math.max(0, c - 1);
      const c1 = Math.min(GRID_N - 1, c + 1);
      const iL = (r * GRID_N + c0) * 3;
      const iR = (r * GRID_N + c1) * 3;
      const iU = (r0 * GRID_N + c) * 3;
      const iD = (r1 * GRID_N + c) * 3;
      // east ≈ pR - pL, south ≈ pD - pU => outward normal = cross(south, east)
      const ex = actualPos[iR] - actualPos[iL];
      const ey = actualPos[iR + 1] - actualPos[iL + 1];
      const ez = actualPos[iR + 2] - actualPos[iL + 2];
      const sx = actualPos[iD] - actualPos[iU];
      const sy = actualPos[iD + 1] - actualPos[iU + 1];
      const sz = actualPos[iD + 2] - actualPos[iU + 2];
      let nx = sy * ez - sz * ey;
      let ny = sz * ex - sx * ez;
      let nz = sx * ey - sy * ex;
      const gi = r * GRID_N + c;
      const p3 = gi * 3;
      // 구 바깥쪽 방향 보장
      if (nx * basePos[p3] + ny * basePos[p3 + 1] + nz * basePos[p3 + 2] < 0) {
        nx = -nx; ny = -ny; nz = -nz;
      }
      const l = Math.hypot(nx, ny, nz) || 1;
      const vo = gi * VERT_FLOATS;
      verts[vo + 3] = nx / l;
      verts[vo + 4] = ny / l;
      verts[vo + 5] = nz / l;
    }
  }
  return verts;
}

function createPlaceholderTexture(device: MinimalGPUDevice): MinimalGPUTexture {
  const tex = device.createTexture({
    size: [1, 1, 1],
    format: 'rgba8unorm',
    usage: GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_DST | GPU_TEXTURE_USAGE.RENDER_ATTACHMENT,
  });
  device.queue.writeTexture(
    { texture: tex },
    new Uint8Array([16, 42, 76, 255]),
    { bytesPerRow: 4, rowsPerImage: 1 },
    [1, 1, 1],
  );
  return tex;
}

export interface WebGpuSatelliteMeshParams {
  width: number;
  height: number;
  camLatDeg: number;
  camLonDeg: number;
  altKm: number;
  fovTanY: number;
  camPos: readonly [number, number, number];
  camFwd: readonly [number, number, number];
  camRight: readonly [number, number, number];
  camUp: readonly [number, number, number];
  sunDir: readonly [number, number, number];
  homeDir: readonly [number, number, number];
  showHomePin: boolean;
  timeSec: number;
}

export class WebGpuSatelliteMesh {
  private readonly device: MinimalGPUDevice;
  private readonly pipeline: { getBindGroupLayout: (idx: number) => unknown };
  private readonly uniformBuffer: MinimalGPUBuffer;
  private readonly uniformData = new Float32Array(UNIFORM_FLOATS);
  private readonly sampler: unknown;
  private readonly indexBuffer: MinimalGPUBuffer;
  private readonly indexCount: number;
  private readonly onBlockLoaded?: () => void;

  private vertexBuffer: MinimalGPUBuffer | null = null;
  private imageryTex: MinimalGPUTexture;
  private bindGroup: unknown = null;
  private depthTex: MinimalGPUTexture | null = null;
  private depthView: unknown = null;
  private depthW = 0;
  private depthH = 0;

  private currentKey = '';
  private loadedKey = '';
  private loadedExag = 2.6;
  private hasImagery = false;
  private fadeInStartMs = 0;
  private abortCtrl: AbortController | null = null;
  private disposed = false;

  constructor(device: MinimalGPUDevice, format: string, onBlockLoaded?: () => void) {
    this.device = device;
    this.onBlockLoaded = onBlockLoaded;

    const mod = device.createShaderModule({ code: SATELLITE_TERRAIN_WGSL });
    this.pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: {
        module: mod,
        entryPoint: 'vsMain',
        buffers: [{
          arrayStride: VERT_FLOATS * 4,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x3' },
            { shaderLocation: 2, offset: 24, format: 'float32x4' },
          ],
        }],
      },
      fragment: {
        module: mod,
        entryPoint: 'fsMain',
        targets: [{
          format,
          blend: {
            color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
    }) as { getBindGroupLayout: (idx: number) => unknown };

    this.uniformBuffer = device.createBuffer({
      size: UNIFORM_BYTES,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });
    this.sampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });

    const indices = buildGridIndices(GRID_N);
    this.indexCount = indices.length;
    this.indexBuffer = device.createBuffer({
      size: indices.byteLength,
      usage: GPU_BUFFER_USAGE.INDEX | GPU_BUFFER_USAGE.COPY_DST,
    });
    device.queue.writeBuffer(this.indexBuffer, 0, indices);

    this.imageryTex = createPlaceholderTexture(device);
    this.rebuildBindGroup();
  }

  private rebuildBindGroup(): void {
    if (this.disposed) return;
    this.bindGroup = this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: this.sampler },
        { binding: 2, resource: this.imageryTex.createView() },
      ],
    });
  }

  private ensureDepth(w: number, h: number): void {
    if (this.depthTex && this.depthW === w && this.depthH === h) return;
    if (this.depthTex) {
      try { this.depthTex.destroy(); } catch { /* ignore */ }
    }
    this.depthTex = this.device.createTexture({
      size: [w, h, 1],
      format: 'depth32float',
      usage: GPU_TEXTURE_USAGE.RENDER_ATTACHMENT,
    });
    this.depthView = this.depthTex.createView();
    this.depthW = w;
    this.depthH = h;
  }

  private requestBlock(zoom: number, centerX: number, centerY: number): void {
    const key = `${zoom}_${centerX}_${centerY}`;
    if (key === this.currentKey) return;
    this.currentKey = key;

    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    void this.loadBlockAsync(key, zoom, centerX - HALF_SIDE, centerY - HALF_SIDE, ctrl.signal);
  }

  private async loadBlockAsync(
    key: string,
    zoom: number,
    originX: number,
    originY: number,
    signal: AbortSignal,
  ): Promise<void> {
    const tileN = Math.pow(2, zoom);
    const satCanvas = document.createElement('canvas');
    satCanvas.width = ATLAS_PX;
    satCanvas.height = ATLAS_PX;
    const satCtx = satCanvas.getContext('2d');

    const demCanvas = document.createElement('canvas');
    demCanvas.width = GRID_N;
    demCanvas.height = GRID_N;
    const demCtx = demCanvas.getContext('2d');
    if (!satCtx || !demCtx) return;
    satCtx.fillStyle = '#0d2647';
    satCtx.fillRect(0, 0, ATLAS_PX, ATLAS_PX);
    demCtx.fillStyle = 'rgb(128,0,0)'; // 0m sea level in Terrarium
    demCtx.fillRect(0, 0, GRID_N, GRID_N);

    const cellPx = GRID_N / BLOCK_SIDE;
    const jobs: Promise<void>[] = [];

    for (let dy = 0; dy < BLOCK_SIDE; dy++) {
      const ty = originY + dy;
      if (ty < 0 || ty >= tileN) continue;
      for (let dx = 0; dx < BLOCK_SIDE; dx++) {
        const tx = ((originX + dx) % tileN + tileN) % tileN;
        // Esri 위성 영상 타일
        jobs.push((async () => {
          try {
            const resp = await fetch(esriWorldImageryUrl(zoom, tx, ty), { signal });
            if (!resp.ok) return;
            const bmp = await createImageBitmap(await resp.blob());
            if (!signal.aborted) satCtx.drawImage(bmp, dx * TILE_PX, dy * TILE_PX, TILE_PX, TILE_PX);
            bmp.close();
          } catch {
            // 개별 타일 실패 무시
          }
        })());
        // AWS Terrarium DEM 타일
        jobs.push((async () => {
          try {
            const resp = await fetch(terrariumUrl(zoom, tx, ty), { signal });
            if (!resp.ok) return;
            const bmp = await createImageBitmap(await resp.blob());
            if (!signal.aborted) demCtx.drawImage(bmp, dx * cellPx, dy * cellPx, cellPx, cellPx);
            bmp.close();
          } catch {
            // 개별 타일 실패 무시
          }
        })());
      }
    }

    await Promise.all(jobs);
    if (signal.aborted || this.disposed || this.currentKey !== key) return;

    // DEM → elevation grid (km)
    const demRgba = demCtx.getImageData(0, 0, GRID_N, GRID_N).data;
    const elevGridKm = new Float32Array(GRID_N * GRID_N);
    for (let i = 0; i < GRID_N * GRID_N; i++) {
      const o = i * 4;
      const elevM = demRgba[o] * 256 + demRgba[o + 1] + demRgba[o + 2] / 256 - 32768;
      elevGridKm[i] = Math.max(0, Math.min(9000, elevM)) * 0.001;
    }

    const exag = exagForZoom(zoom);
    const verts = buildBlockVertices(zoom, originX, originY, elevGridKm, exag);

    // GPU 업로드
    const vBuf = this.device.createBuffer({
      size: verts.byteLength,
      usage: GPU_BUFFER_USAGE.VERTEX | GPU_BUFFER_USAGE.COPY_DST,
    });
    this.device.queue.writeBuffer(vBuf, 0, verts);

    const tex = this.device.createTexture({
      size: [ATLAS_PX, ATLAS_PX, 1],
      format: 'rgba8unorm',
      usage: GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_DST | GPU_TEXTURE_USAGE.RENDER_ATTACHMENT,
    });
    if (typeof this.device.queue.copyExternalImageToTexture === 'function') {
      this.device.queue.copyExternalImageToTexture(
        { source: satCanvas },
        { texture: tex },
        [ATLAS_PX, ATLAS_PX],
      );
    } else {
      const imgData = satCtx.getImageData(0, 0, ATLAS_PX, ATLAS_PX).data;
      this.device.queue.writeTexture(
        { texture: tex },
        imgData,
        { bytesPerRow: ATLAS_PX * 4, rowsPerImage: ATLAS_PX },
        [ATLAS_PX, ATLAS_PX, 1],
      );
    }

    if (this.vertexBuffer) {
      try { this.vertexBuffer.destroy(); } catch { /* ignore */ }
    }
    this.imageryTex.destroy();
    this.vertexBuffer = vBuf;
    this.imageryTex = tex;
    this.hasImagery = true;
    this.loadedKey = key;
    this.loadedExag = exag;
    this.fadeInStartMs = performance.now();
    this.rebuildBindGroup();
    this.onBlockLoaded?.();
  }

  render(targetView: unknown, p: WebGpuSatelliteMeshParams): void {
    if (this.disposed) return;
    const zoom = zoomForAltKm(p.altKm);
    const tileN = Math.pow(2, zoom);
    const { mx, my } = latLonToMercatorTile(p.camLatDeg, p.camLonDeg, zoom);
    const cx = Math.floor(mx);
    const cy = Math.max(0, Math.min(tileN - 1, Math.floor(my)));
    this.requestBlock(zoom, cx, cy);

    if (!this.vertexBuffer || !this.loadedKey) return;

    this.ensureDepth(p.width, p.height);
    const opacity = Math.min(1, Math.max(0, (performance.now() - this.fadeInStartMs) / 260));
    const u = this.uniformData;
    u[0] = p.width; u[1] = p.height; u[2] = p.fovTanY; u[3] = this.loadedExag;
    u[4] = p.camPos[0]; u[5] = p.camPos[1]; u[6] = p.camPos[2]; u[7] = p.altKm;
    u[8] = p.camFwd[0]; u[9] = p.camFwd[1]; u[10] = p.camFwd[2]; u[11] = p.timeSec;
    u[12] = p.camRight[0]; u[13] = p.camRight[1]; u[14] = p.camRight[2]; u[15] = opacity;
    u[16] = p.camUp[0]; u[17] = p.camUp[1]; u[18] = p.camUp[2]; u[19] = this.hasImagery ? 1 : 0;
    u[20] = p.sunDir[0]; u[21] = p.sunDir[1]; u[22] = p.sunDir[2]; u[23] = 0;
    u[24] = p.homeDir[0]; u[25] = p.homeDir[1]; u[26] = p.homeDir[2]; u[27] = p.showHomePin ? 1 : 0;
    this.device.queue.writeBuffer(this.uniformBuffer, 0, u);

    const enc = this.device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{
        view: targetView,
        loadOp: 'load',
        storeOp: 'store',
      }],
      depthStencilAttachment: {
        view: this.depthView,
        depthClearValue: 0.0, // Reverse-Z
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
      },
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.setVertexBuffer(0, this.vertexBuffer);
    pass.setIndexBuffer(this.indexBuffer, 'uint32');
    pass.drawIndexed(this.indexCount);
    pass.end();
    this.device.queue.submit([enc.finish()]);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.abortCtrl?.abort();
    if (this.vertexBuffer) {
      try { this.vertexBuffer.destroy(); } catch { /* ignore */ }
      this.vertexBuffer = null;
    }
    if (this.depthTex) {
      try { this.depthTex.destroy(); } catch { /* ignore */ }
      this.depthTex = null;
      this.depthView = null;
    }
    try { this.indexBuffer.destroy(); } catch { /* ignore */ }
    try { this.imageryTex.destroy(); } catch { /* ignore */ }
    try { this.uniformBuffer.destroy(); } catch { /* ignore */ }
  }
}
