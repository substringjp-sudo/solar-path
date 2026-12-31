/**
 * WebGpuEarthViews.web.ts — 기존 WebGPU GPUDevice · 캔버스를 그대로 공유하는
 * 순수 WebGPU 지구본(우주) · 위성 시점 렌더러.
 *
 * - 별도의 WebGL(expo-gl) 컨텍스트를 만들지 않아 데스크탑 웹에서 컨텍스트 전환·합성 렉이 전혀 없습니다.
 * - assets/earth/*.png 에셋을 브라우저 네이티브 `createImageBitmap` + `copyExternalImageToTexture`로
 *   비동기 업로드하며, 로딩 전에도 1×1 폴백 텍스처로 즉시 첫 프레임을 그립니다.
 */
import { hasNightLightData, sampleNightByte } from '../utils/buildings/cityLightMap';
import { loadNightLights } from '../utils/buildings/nightLightsAsset';
import { EARTH_GLOBE_WGSL } from './shaders/earthGlobe.wgsl';
import { WebGpuSatelliteMesh } from './WebGpuSatelliteMesh.web';
import {
  GPU_BUFFER_USAGE,
  GPU_TEXTURE_USAGE,
  type MinimalGPUBuffer,
  type MinimalGPUDevice,
  type MinimalGPUTexture,
} from './webgpuTypes';

export const EARTH_RADIUS_KM = 6371.0;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const UNIFORM_FLOATS = 40; // 10 × vec4<f32>
const UNIFORM_BYTES = UNIFORM_FLOATS * 4;

const ALBEDO_BY_MONTH = [
  require('../../assets/earth/bluemarble_1536_01.png'),
  require('../../assets/earth/bluemarble_1536_02.png'),
  require('../../assets/earth/bluemarble_1536_03.png'),
  require('../../assets/earth/bluemarble_1536_04.png'),
  require('../../assets/earth/bluemarble_1536_05.png'),
  require('../../assets/earth/bluemarble_1536_06.png'),
  require('../../assets/earth/bluemarble_1536_07.png'),
  require('../../assets/earth/bluemarble_1536_08.png'),
  require('../../assets/earth/bluemarble_1536_09.png'),
  require('../../assets/earth/bluemarble_1536_10.png'),
  require('../../assets/earth/bluemarble_1536_11.png'),
  require('../../assets/earth/bluemarble_1536_12.png'),
];
const LAND_SDF_ASSET = require('../../assets/earth/land_sdf_4096.png');
const ELEV_ASSET = require('../../assets/earth/elev_2048.png');
const BATHY_ASSET = require('../../assets/earth/bathy_2048.png');
const CLOUD_ASSET = require('../../assets/earth/cloud_snap_2024.png');

export interface WebGpuEarthViewParams {
  mode: 'globe' | 'satellite';
  width: number;
  height: number;
  camLatDeg: number;
  camLonDeg: number;
  altKm: number;
  yawDeg?: number;
  tiltDeg?: number;
  fovDeg?: number;
  subsolarLatDeg: number;
  subsolarLonDeg: number;
  sublunarLatDeg?: number;
  sublunarLonDeg?: number;
  moonFraction?: number;
  homeLatDeg: number;
  homeLonDeg: number;
  showHomePin?: boolean;
  showIsoline?: boolean;
  showNightLights?: boolean;
  showAurora?: boolean;
  auroraKp?: number;
  cloudAlpha?: number;
  monthIndex?: number;
  exposure?: number;
  timeSec: number;
}

type Vec3 = [number, number, number];

export function earthDirFromLatLon(latDeg: number, lonDeg: number): Vec3 {
  const la = latDeg * DEG2RAD;
  const lo = lonDeg * DEG2RAD;
  const c = Math.cos(la);
  return [c * Math.sin(lo), Math.sin(la), c * Math.cos(lo)];
}

function norm3(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export interface EarthCameraBasis {
  pos: Vec3;
  fwd: Vec3;
  right: Vec3;
  up: Vec3;
  fovTanY: number;
}

export function computeEarthCamera(
  camLatDeg: number,
  camLonDeg: number,
  altKm: number,
  yawDeg: number,
  tiltDeg: number,
  fovDeg: number,
): EarthCameraBasis {
  const radial = earthDirFromLatLon(camLatDeg, camLonDeg);
  const lo = camLonDeg * DEG2RAD;
  const east = norm3([Math.cos(lo), 0, -Math.sin(lo)]);
  const north = norm3(cross3(radial, east));

  const yaw = yawDeg * DEG2RAD;
  const tilt = Math.max(0, Math.min(76, tiltDeg)) * DEG2RAD;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const fwdH: Vec3 = [north[0] * cy + east[0] * sy, north[1] * cy + east[1] * sy, north[2] * cy + east[2] * sy];
  const rightH: Vec3 = [east[0] * cy - north[0] * sy, east[1] * cy - north[1] * sy, east[2] * cy - north[2] * sy];

  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  const fwd = norm3([
    -radial[0] * ct + fwdH[0] * st,
    -radial[1] * ct + fwdH[1] * st,
    -radial[2] * ct + fwdH[2] * st,
  ]);
  const up = norm3([
    radial[0] * st + fwdH[0] * ct,
    radial[1] * st + fwdH[1] * ct,
    radial[2] * st + fwdH[2] * ct,
  ]);
  const r = EARTH_RADIUS_KM + Math.max(12, altKm);
  return {
    pos: [radial[0] * r, radial[1] * r, radial[2] * r],
    fwd,
    right: rightH,
    up,
    fovTanY: Math.tan((fovDeg * 0.5) * DEG2RAD),
  };
}

/** 화면 좌표(0..width, 0..height)의 픽셀을 지구 구와 교차시켜 위도·경도를 역산합니다. */
export function pickEarthLatLon(
  screenX: number,
  screenY: number,
  width: number,
  height: number,
  cam: EarthCameraBasis,
): { lat: number; lon: number } | null {
  if (width <= 0 || height <= 0) return null;
  const aspect = width / height;
  const ndcX = (screenX / width) * 2 - 1;
  const ndcY = 1 - (screenY / height) * 2;
  const rd = norm3([
    cam.fwd[0] + cam.right[0] * (ndcX * aspect * cam.fovTanY) + cam.up[0] * (ndcY * cam.fovTanY),
    cam.fwd[1] + cam.right[1] * (ndcX * aspect * cam.fovTanY) + cam.up[1] * (ndcY * cam.fovTanY),
    cam.fwd[2] + cam.right[2] * (ndcX * aspect * cam.fovTanY) + cam.up[2] * (ndcY * cam.fovTanY),
  ]);
  const ro = cam.pos;
  const b = ro[0] * rd[0] + ro[1] * rd[1] + ro[2] * rd[2];
  const c = ro[0] * ro[0] + ro[1] * ro[1] + ro[2] * ro[2] - EARTH_RADIUS_KM * EARTH_RADIUS_KM;
  const disc = b * b - c;
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  if (t <= 0) return null;
  const hit = norm3([ro[0] + rd[0] * t, ro[1] + rd[1] * t, ro[2] + rd[2] * t]);
  const lat = Math.asin(Math.max(-1, Math.min(1, hit[1]))) * RAD2DEG;
  const lon = Math.atan2(hit[0], hit[2]) * RAD2DEG;
  return { lat, lon };
}

function resolveAssetUrl(mod: unknown): string | null {
  if (typeof mod === 'string') return mod;
  if (mod && typeof mod === 'object') {
    const rec = mod as { uri?: string; default?: unknown };
    if (typeof rec.uri === 'string') return rec.uri;
    if (typeof rec.default === 'string') return rec.default;
  }
  return null;
}

function createSolidTexture(device: MinimalGPUDevice, r: number, g: number, b: number, a: number): MinimalGPUTexture {
  const tex = device.createTexture({
    size: [1, 1, 1],
    format: 'rgba8unorm',
    usage: GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_DST | GPU_TEXTURE_USAGE.RENDER_ATTACHMENT,
  });
  device.queue.writeTexture(
    { texture: tex },
    new Uint8Array([r, g, b, a]),
    { bytesPerRow: 4, rowsPerImage: 1 },
    [1, 1, 1],
  );
  return tex;
}

async function uploadImageToTexture(device: MinimalGPUDevice, url: string): Promise<MinimalGPUTexture | null> {
  const resp = await fetch(url);
  if (!resp.ok) return null;
  const blob = await resp.blob();
  const bitmap = await createImageBitmap(blob, { imageOrientation: 'none', colorSpaceConversion: 'none' });
  try {
    const tex = device.createTexture({
      size: [bitmap.width, bitmap.height, 1],
      format: 'rgba8unorm',
      usage: GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_DST | GPU_TEXTURE_USAGE.RENDER_ATTACHMENT,
    });
    if (typeof device.queue.copyExternalImageToTexture === 'function') {
      device.queue.copyExternalImageToTexture(
        { source: bitmap },
        { texture: tex },
        [bitmap.width, bitmap.height],
      );
    } else {
      const c = document.createElement('canvas');
      c.width = bitmap.width;
      c.height = bitmap.height;
      const ctx = c.getContext('2d');
      if (!ctx) { tex.destroy(); return null; }
      ctx.drawImage(bitmap, 0, 0);
      const data = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
      device.queue.writeTexture(
        { texture: tex },
        data,
        { bytesPerRow: bitmap.width * 4, rowsPerImage: bitmap.height },
        [bitmap.width, bitmap.height, 1],
      );
    }
    return tex;
  } finally {
    bitmap.close();
  }
}

export class WebGpuEarthViews {
  private readonly device: MinimalGPUDevice;
  private readonly pipeline: { getBindGroupLayout: (idx: number) => unknown };
  private readonly uniformBuffer: MinimalGPUBuffer;
  private readonly uniformData = new Float32Array(UNIFORM_FLOATS);
  private readonly sampler: unknown;
  private readonly onAssetLoaded?: () => void;
  private readonly satelliteMesh: WebGpuSatelliteMesh;

  private albedoTex: MinimalGPUTexture;
  private sdfTex: MinimalGPUTexture;
  private elevTex: MinimalGPUTexture;
  private bathyTex: MinimalGPUTexture;
  private cloudTex: MinimalGPUTexture;
  private nightTex: MinimalGPUTexture;

  private hasAlbedo = false;
  private hasSdf = false;
  private hasElev = false;
  private hasBathy = false;
  private hasCloud = false;
  private hasNight = false;
  private loadedMonth = -1;
  private loadingMonth = -1;
  private bindGroup: unknown = null;
  private disposed = false;

  constructor(device: MinimalGPUDevice, format: string, onAssetLoaded?: () => void) {
    this.device = device;
    this.onAssetLoaded = onAssetLoaded;
    this.satelliteMesh = new WebGpuSatelliteMesh(device, format, onAssetLoaded);
    const mod = device.createShaderModule({ code: EARTH_GLOBE_WGSL });
    this.pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: mod, entryPoint: 'vsMain' },
      fragment: {
        module: mod,
        entryPoint: 'fsMain',
        targets: [{ format }],
      },
      primitive: { topology: 'triangle-list' },
    }) as { getBindGroupLayout: (idx: number) => unknown };

    this.uniformBuffer = device.createBuffer({
      size: UNIFORM_BYTES,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });
    this.sampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'clamp-to-edge',
    });

    this.albedoTex = createSolidTexture(device, 20, 48, 88, 255);
    this.sdfTex = createSolidTexture(device, 0, 0, 0, 255);
    this.elevTex = createSolidTexture(device, 0, 0, 0, 255);
    this.bathyTex = createSolidTexture(device, 128, 128, 128, 255);
    this.cloudTex = createSolidTexture(device, 0, 0, 0, 255);
    this.nightTex = createSolidTexture(device, 0, 0, 0, 255);

    this.rebuildBindGroup();
    this.startStaticLoads();
  }

  private rebuildBindGroup(): void {
    if (this.disposed) return;
    this.bindGroup = this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: this.sampler },
        { binding: 2, resource: this.albedoTex.createView() },
        { binding: 3, resource: this.sdfTex.createView() },
        { binding: 4, resource: this.elevTex.createView() },
        { binding: 5, resource: this.bathyTex.createView() },
        { binding: 6, resource: this.cloudTex.createView() },
        { binding: 7, resource: this.nightTex.createView() },
      ],
    });
  }

  private loadSlot(
    asset: unknown,
    assign: (tex: MinimalGPUTexture) => void,
  ): void {
    const url = resolveAssetUrl(asset);
    if (!url) return;
    uploadImageToTexture(this.device, url)
      .then((tex) => {
        if (!tex) return;
        if (this.disposed) { tex.destroy(); return; }
        assign(tex);
        this.rebuildBindGroup();
        this.onAssetLoaded?.();
      })
      .catch(() => {
        // 에셋 로딩 실패 시 폴백 텍스처로 안전하게 유지
      });
  }

  private startStaticLoads(): void {
    this.loadSlot(LAND_SDF_ASSET, (tex) => { this.sdfTex.destroy(); this.sdfTex = tex; this.hasSdf = true; });
    this.loadSlot(ELEV_ASSET, (tex) => { this.elevTex.destroy(); this.elevTex = tex; this.hasElev = true; });
    this.loadSlot(BATHY_ASSET, (tex) => { this.bathyTex.destroy(); this.bathyTex = tex; this.hasBathy = true; });
    this.loadSlot(CLOUD_ASSET, (tex) => { this.cloudTex.destroy(); this.cloudTex = tex; this.hasCloud = true; });
    this.loadNightLightsSlot();
  }

  private loadNightLightsSlot(): void {
    void loadNightLights()
      .then((nl) => {
        if (!nl || this.disposed || !hasNightLightData(nl)) return;
        const dw = Math.min(2048, nl.w);
        const dh = Math.min(1024, nl.h);
        const rgba = new Uint8Array(dw * dh * 4);
        for (let y = 0; y < dh; y++) {
          const sy = Math.floor((y / dh) * nl.h);
          for (let x = 0; x < dw; x++) {
            const sx = Math.floor((x / dw) * nl.w);
            const v = sampleNightByte(nl, sx, sy);
            const o = (y * dw + x) * 4;
            rgba[o] = v;
            rgba[o + 1] = v;
            rgba[o + 2] = v;
            rgba[o + 3] = 255;
          }
        }
        const tex = this.device.createTexture({
          size: [dw, dh, 1],
          format: 'rgba8unorm',
          usage: GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_DST | GPU_TEXTURE_USAGE.RENDER_ATTACHMENT,
        });
        this.device.queue.writeTexture(
          { texture: tex },
          rgba,
          { bytesPerRow: dw * 4, rowsPerImage: dh },
          [dw, dh, 1],
        );
        if (this.disposed) { tex.destroy(); return; }
        this.nightTex.destroy();
        this.nightTex = tex;
        this.hasNight = true;
        this.rebuildBindGroup();
        this.onAssetLoaded?.();
      })
      .catch(() => {
        // 야간 불빛 로딩 실패 시 절차적 폴백 유지
      });
  }

  private ensureAlbedoMonth(monthIndex: number): void {
    const m = ((Math.floor(monthIndex) % 12) + 12) % 12;
    if (this.loadedMonth === m || this.loadingMonth === m) return;
    this.loadingMonth = m;
    const url = resolveAssetUrl(ALBEDO_BY_MONTH[m]);
    if (!url) return;
    uploadImageToTexture(this.device, url)
      .then((tex) => {
        if (!tex) return;
        if (this.disposed) { tex.destroy(); return; }
        if (this.loadingMonth !== m) { tex.destroy(); return; }
        this.albedoTex.destroy();
        this.albedoTex = tex;
        this.hasAlbedo = true;
        this.loadedMonth = m;
        this.rebuildBindGroup();
        this.onAssetLoaded?.();
      })
      .catch(() => {
        if (this.loadingMonth === m) this.loadingMonth = -1;
      });
  }

  render(targetView: unknown, p: WebGpuEarthViewParams): void {
    if (this.disposed) return;
    const month = p.monthIndex ?? new Date().getUTCMonth();
    this.ensureAlbedoMonth(month);

    const isSat = p.mode === 'satellite';
    const fovDeg = p.fovDeg ?? (isSat ? 52 : 38);
    const cam = computeEarthCamera(
      p.camLatDeg,
      p.camLonDeg,
      p.altKm,
      p.yawDeg ?? 0,
      isSat ? (p.tiltDeg ?? 0) : 0,
      fovDeg,
    );
    const sun = earthDirFromLatLon(p.subsolarLatDeg, p.subsolarLonDeg);
    const moon = earthDirFromLatLon(p.sublunarLatDeg ?? 0, p.sublunarLonDeg ?? 0);
    const home = earthDirFromLatLon(p.homeLatDeg, p.homeLonDeg);

    const u = this.uniformData;
    u[0] = p.width; u[1] = p.height; u[2] = cam.fovTanY; u[3] = isSat ? 1 : 0;
    u[4] = cam.pos[0]; u[5] = cam.pos[1]; u[6] = cam.pos[2]; u[7] = p.altKm;
    u[8] = cam.fwd[0]; u[9] = cam.fwd[1]; u[10] = cam.fwd[2]; u[11] = p.timeSec;
    u[12] = cam.right[0]; u[13] = cam.right[1]; u[14] = cam.right[2]; u[15] = this.hasNight ? 1 : 0;
    u[16] = cam.up[0]; u[17] = cam.up[1]; u[18] = cam.up[2]; u[19] = (p.showIsoline ?? true) ? 1 : 0;
    u[20] = sun[0]; u[21] = sun[1]; u[22] = sun[2]; u[23] = p.cloudAlpha ?? 0.68;
    u[24] = moon[0]; u[25] = moon[1]; u[26] = moon[2]; u[27] = p.moonFraction ?? 0.5;
    u[28] = home[0]; u[29] = home[1]; u[30] = home[2]; u[31] = (p.showHomePin ?? true) ? 1 : 0;
    u[32] = this.hasAlbedo ? 1 : 0; u[33] = this.hasSdf ? 1 : 0; u[34] = this.hasElev ? 1 : 0; u[35] = this.hasBathy ? 1 : 0;
    u[36] = this.hasCloud ? 1 : 0; u[37] = p.exposure ?? 1.0; u[38] = (p.showNightLights ?? true) ? 1 : 0; u[39] = (p.showAurora ?? true) ? (p.auroraKp ?? 2.8) : -1.0;
    this.device.queue.writeBuffer(this.uniformBuffer, 0, u);

    const enc = this.device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{
        view: targetView,
        loadOp: 'clear',
        storeOp: 'store',
        clearValue: { r: 0.003, g: 0.005, b: 0.012, a: 1 },
      }],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(3);
    pass.end();
    this.device.queue.submit([enc.finish()]);

    if (isSat) {
      this.satelliteMesh.render(targetView, {
        width: p.width,
        height: p.height,
        camLatDeg: p.camLatDeg,
        camLonDeg: p.camLonDeg,
        altKm: p.altKm,
        fovTanY: cam.fovTanY,
        camPos: cam.pos,
        camFwd: cam.fwd,
        camRight: cam.right,
        camUp: cam.up,
        sunDir: sun,
        homeDir: home,
        showHomePin: p.showHomePin ?? true,
        timeSec: p.timeSec,
      });
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.satelliteMesh.dispose();
    for (const tex of [this.albedoTex, this.sdfTex, this.elevTex, this.bathyTex, this.cloudTex, this.nightTex]) {
      try { tex.destroy(); } catch { /* ignore */ }
    }
    try { this.uniformBuffer.destroy(); } catch { /* ignore */ }
  }
}
