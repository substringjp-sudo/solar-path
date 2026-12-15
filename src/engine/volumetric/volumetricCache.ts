/**
 * volumetricCache.ts — 볼륨 구름·대기 씬의 CPU/디스크 캐시 및 절차적 STBN(시공간 블루 노이즈) 생성기.
 * volumetricScene.ts 에서 STBN · 대기 LUT · 3D 구름 노이즈 · 날씨/파동장 캐시 계층을 분리했습니다.
 */
import {
  ClampToEdgeWrapping,
  Data3DTexture,
  DataTexture,
  FloatType,
  HalfFloatType,
  LinearFilter,
  LinearMipMapLinearFilter,
  NearestFilter,
  NoColorSpace,
  RedFormat,
  RepeatWrapping,
  RGBAFormat,
  Texture,
  UnsignedByteType,
  Vector4,
  WebGLRenderer,
} from 'three';
import type { PrecomputedTexturesGenerator } from '@takram/three-atmosphere';
import type { CloudShape, CloudShapeDetail, Turbulence } from '@takram/three-clouds';
import {
  STBN_TEXTURE_DEPTH,
  STBN_TEXTURE_HEIGHT,
  STBN_TEXTURE_WIDTH,
} from '@takram/three-geospatial';
import type { WaveField } from './cloudWave';

/**
 * 1MB 외부 자산 없이 절차적으로 생성하는 시공간 블루 노이즈(STBN, Spatiotemporal Blue Noise).
 * 공간(x, y): Interleaved Gradient Noise + 3×3 주기적 고주파 반발(void-and-cluster 근사) + 순위 정규화로 균일 분포 보장.
 * 시간/깊이(z): 황금비(Golden Ratio φ⁻¹ ≈ 0.6180339887) 저불일치 수열 + 공간 순환 이동으로 프레임 간 수렴 속도를 극대화.
 */
export type StbnDiskCacheAdapter = {
  read(): Promise<Uint8Array | null>;
  write(bytes: Uint8Array): void;
};
let stbnDiskCacheAdapter: StbnDiskCacheAdapter | null = null;
export function setStbnDiskCacheAdapter(adapter: StbnDiskCacheAdapter | null): void {
  stbnDiskCacheAdapter = adapter;
}

let cachedStbnBytes: Uint8Array | null = null;
export async function makeWhiteNoise3DAsync(): Promise<Data3DTexture> {
  const W = STBN_TEXTURE_WIDTH, H = STBN_TEXTURE_HEIGHT, D = STBN_TEXTURE_DEPTH;
  const expectedLen = W * H * D;
  if (!cachedStbnBytes && stbnDiskCacheAdapter) {
    try {
      const loaded = await stbnDiskCacheAdapter.read();
      if (loaded && loaded.length === expectedLen) {
        cachedStbnBytes = loaded;
      }
    } catch { /* ignore cache read error */ }
  }
  const hadCached = Boolean(cachedStbnBytes);
  const tex = makeWhiteNoise3D();
  if (!hadCached && cachedStbnBytes && stbnDiskCacheAdapter) {
    stbnDiskCacheAdapter.write(cachedStbnBytes);
  }
  return tex;
}

export function makeWhiteNoise3D(): Data3DTexture {
  const W = STBN_TEXTURE_WIDTH, H = STBN_TEXTURE_HEIGHT, D = STBN_TEXTURE_DEPTH;
  if (!cachedStbnBytes) {
    const n2d = W * H;
    const base = new Float32Array(n2d);
    const refined = new Float32Array(n2d);
    let s = 12345;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        s = (s * 1664525 + 1013904223) >>> 0;
        const ign = (52.9829189 * ((0.06711056 * x + 0.00583715 * y) % 1)) % 1;
        base[y * W + x] = (ign + (s >>> 8) / 16777216 * 0.35) % 1;
      }
    }
    const wMask = W - 1, hMask = H - 1;
    for (let pass = 0; pass < 2; pass++) {
      const src = pass === 0 ? base : refined;
      const dst = pass === 0 ? refined : base;
      for (let y = 0; y < H; y++) {
        const ym = ((y - 1) & hMask) * W, y0 = y * W, yp = ((y + 1) & hMask) * W;
        for (let x = 0; x < W; x++) {
          const xm = (x - 1) & wMask, xp = (x + 1) & wMask;
          const c = src[y0 + x];
          let push = 0;
          const nb = [
            src[ym + xm], src[ym + x], src[ym + xp],
            src[y0 + xm], src[y0 + xp],
            src[yp + xm], src[yp + x], src[yp + xp],
          ];
          for (let k = 0; k < 8; k++) {
            let d = c - nb[k];
            if (d > 0.5) d -= 1;
            else if (d < -0.5) d += 1;
            const wt = (k & 1) === 1 ? 0.14 : 0.07;
            push += (d >= 0 ? 0.5 - d : -0.5 - d) * wt;
          }
          let v = (c + push * 0.45) % 1;
          if (v < 0) v += 1;
          dst[y0 + x] = v;
        }
      }
    }
    const order = new Uint32Array(n2d);
    for (let i = 0; i < n2d; i++) order[i] = i;
    order.sort((a, b) => base[a] - base[b]);
    const rank2d = new Float32Array(n2d);
    const invN = 1 / n2d;
    for (let r = 0; r < n2d; r++) rank2d[order[r]] = (r + 0.5) * invN;

    const data = new Uint8Array(n2d * D);
    const PHI = 0.6180339887498949;
    for (let z = 0; z < D; z++) {
      const zOff = z * n2d;
      const zShift = (z * PHI) % 1;
      const sx = (z * 17) & wMask, sy = (z * 29) & hMask;
      for (let y = 0; y < H; y++) {
        const syRow = ((y + sy) & hMask) * W;
        const dstRow = zOff + y * W;
        for (let x = 0; x < W; x++) {
          const u0 = rank2d[syRow + ((x + sx) & wMask)];
          const u = (u0 + zShift) % 1;
          data[dstRow + x] = Math.min(255, (u * 256) | 0);
        }
      }
    }
    cachedStbnBytes = data;
  }
  const t = new Data3DTexture(cachedStbnBytes, W, H, D);
  t.format = RedFormat; t.type = UnsignedByteType;
  t.minFilter = NearestFilter; t.magFilter = NearestFilter;
  t.wrapS = t.wrapT = t.wrapR = RepeatWrapping;
  t.colorSpace = NoColorSpace;
  t.needsUpdate = true;
  return t;
}

/**
 * 렌더러(WebGL 컨텍스트)별 15파장 대기 산란 LUT(Transmittance / Scattering / Irradiance) 캐시.
 * 대기 물리 상수는 불변이므로 같은 WebGLRenderer 내에서는 최초 1회만 GPU 셰이더 적분을 수행하고 이후 즉시 재사용합니다.
 */
export const atmosGeneratorCache = new WeakMap<
  WebGLRenderer,
  Map<string, { generator: PrecomputedTexturesGenerator | null; textures: PrecomputedTexturesGenerator['textures']; spectral: boolean }>
>();

/**
 * 대기 표(LUT: 투과율 · 산란 · 지면 조도 · 고차 산란)도 같은 방식으로 파일에 보관합니다 — 기기 GPU 로 만들면 장면생성에서 5초 안팎
 * (GL 스레드가 그동안 점유되어 JS 가 기다림). 결과는 부동소수 표 그대로라 복원하면 만든 것과 비트 단위로 같습니다.
 * 이름에 대기 상수 해시가 들어가 상수나 파장 묶음이 바뀌면 새로 만듭니다. spectralAtmosphere.ts 의 계산식을 바꾸면 LUT_CACHE_VERSION 을 올릴 것.
 */
export const LUT_CACHE_VERSION = 1;
export const LUT_MAGIC = 0x4c553031; // 'LU01'
export const LUT_SLOTS = ['transmittanceTexture', 'scatteringTexture', 'irradianceTexture', 'singleMieScatteringTexture', 'higherOrderScatteringTexture'] as const;
export const LUT_RT_FIELDS = ['transmittanceRenderTarget', 'scatteringRenderTarget', 'irradianceRenderTarget', 'singleMieScatteringRenderTarget', 'higherOrderScatteringRenderTarget'] as const;

export function hashString32(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16);
}

export function restoreLutTextures(bytes: Uint8Array): PrecomputedTexturesGenerator['textures'] | null {
  if (bytes.byteLength < 12 || bytes.byteOffset % 4 !== 0) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== LUT_MAGIC) return null;
  const typeCode = dv.getUint32(4, true), count = dv.getUint32(8, true);
  if ((typeCode !== 1 && typeCode !== 2) || count < 1 || count > LUT_SLOTS.length) return null;
  let off = 12 + count * 28;
  const out: Record<string, Texture> = {};
  for (let k = 0; k < count; k++) {
    const e = 12 + k * 28;
    const slot = dv.getUint32(e, true), is3D = dv.getUint32(e + 4, true);
    const w = dv.getUint32(e + 8, true), h = dv.getUint32(e + 12, true), d = dv.getUint32(e + 16, true);
    const len = dv.getUint32(e + 20, true);
    if (slot >= LUT_SLOTS.length || len !== w * h * d * 4 * (typeCode === 1 ? 2 : 4) || off + len > bytes.byteLength) return null;
    const raw = bytes.buffer.slice(bytes.byteOffset + off, bytes.byteOffset + off + len);
    off += len;
    const data = typeCode === 1 ? new Uint16Array(raw) : new Float32Array(raw);
    const t: Texture = is3D ? new Data3DTexture(data, w, h, d) : new DataTexture(data, w, h);
    t.format = RGBAFormat; t.type = typeCode === 1 ? HalfFloatType : FloatType;
    t.minFilter = LinearFilter; t.magFilter = LinearFilter;
    t.wrapS = t.wrapT = ClampToEdgeWrapping;
    if (is3D) (t as Data3DTexture).wrapR = ClampToEdgeWrapping;
    t.generateMipmaps = false; t.colorSpace = NoColorSpace; t.needsUpdate = true;
    out[LUT_SLOTS[slot]] = t;
  }
  return out as unknown as PrecomputedTexturesGenerator['textures'];
}

export const cloudNoiseCache = new WeakMap<
  WebGLRenderer,
  { shape: CloudShape | Data3DTexture; shapeDetail?: CloudShapeDetail | Data3DTexture; turbulence?: Turbulence | DataTexture; stbn?: Data3DTexture }
>();

/**
 * 구름 3D 노이즈(CloudShape 144³ · CloudShapeDetail 32³ · Turbulence 128²) 굽기 결과를 파일로 보관합니다.
 * 굽기는 기기 GPU 가 3~4초 걸리지만 결과는 항상 같은 8비트 값(약 3MB)이라, 첫 실행에 읽어 저장하고 다음 실행부터는 그대로 올립니다
 * (화면 결과는 굽는 것과 비트 단위로 같음). 어댑터는 앱(nightLightsAsset.ts)이 꽂습니다.
 */
export type NoiseDiskCacheAdapter = { read(name: string): Promise<Uint8Array | null>; write(name: string, bytes: Uint8Array): void };
let noiseDiskCacheAdapter: NoiseDiskCacheAdapter | null = null;
export function setNoiseDiskCacheAdapter(adapter: NoiseDiskCacheAdapter | null): void {
  noiseDiskCacheAdapter = adapter;
}
export function getNoiseDiskCacheAdapter(): NoiseDiskCacheAdapter | null {
  return noiseDiskCacheAdapter;
}

export const NOISE_CACHE_NAME = 'cloud_noise_v1.bin';
export const NOISE_CACHE_MAGIC = 0x4e5a3031; // 'NZ01'
export const NOISE_CACHE_HEADER = 16;

export const WEATHER_CACHE_SIZE = 32;
export const WAVE_CACHE_SIZE = 24;
const BAKE_DISK_INDEX_NAME = 'bake_slots_v1.bin';
const WX_DISK_MAGIC = 0x57583031; // 'WX01'
const WV_DISK_MAGIC = 0x57563031; // 'WV01'
const WX_DISK_SLOTS = 32;
const WV_DISK_SLOTS = 12;

export type MacroBand = 'low' | 'mid' | 'high';
export type WeatherCpuEntry = {
  data: Uint8Array;
  S: number;
  minFilter: DataTexture['minFilter'];
  magFilter: DataTexture['magFilter'];
  generateMipmaps: boolean;
  flipY: boolean;
  userData: Record<string, unknown>;
};
export type WaveCpuEntry = {
  half16: Uint16Array;
  n: number;
  nz: number;
  tau: number;
  zMin: number;
  zMax: number;
  halfM: number;
  chi: number;
  edge: number;
  detail: number;
  baseBump: number;
  smallK: Array<[number, number, number, number]>;
  smallAmp: [number, number, number];
  bakeMs: number;
  stats: { coverMeasured: number; vMin: number; vMax: number };
  colMean: number;
};

export const sharedWeatherCpuCache = new Map<string, WeatherCpuEntry>();
export const sharedWaveCpuCache = new Map<string, WaveCpuEntry>();
export const sharedWeatherInflight = new Map<string, Promise<WeatherCpuEntry | null>>();
export const sharedWaveInflight = new Map<string, Promise<WaveCpuEntry | null>>();

export function touchWeatherCpuCache(key: string, entry: WeatherCpuEntry): void {
  sharedWeatherCpuCache.delete(key);
  sharedWeatherCpuCache.set(key, entry);
  for (const [k] of sharedWeatherCpuCache) {
    if (sharedWeatherCpuCache.size <= WEATHER_CACHE_SIZE) break;
    if (k === key) continue;
    sharedWeatherCpuCache.delete(k);
  }
}

export function touchWaveCpuCache(key: string, entry: WaveCpuEntry): void {
  sharedWaveCpuCache.delete(key);
  sharedWaveCpuCache.set(key, entry);
  for (const [k] of sharedWaveCpuCache) {
    if (sharedWaveCpuCache.size <= WAVE_CACHE_SIZE) break;
    if (k === key) continue;
    sharedWaveCpuCache.delete(k);
  }
}

export function textureToWeatherCpuEntry(t: DataTexture): WeatherCpuEntry {
  return {
    data: t.image.data as Uint8Array,
    S: t.image.width,
    minFilter: t.minFilter,
    magFilter: t.magFilter,
    generateMipmaps: t.generateMipmaps,
    flipY: t.flipY,
    userData: (t.userData ?? {}) as Record<string, unknown>,
  };
}

export function weatherCpuEntryToTexture(entry: WeatherCpuEntry): DataTexture {
  const t = new DataTexture(entry.data, entry.S, entry.S, RGBAFormat, UnsignedByteType);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.minFilter = entry.minFilter;
  t.magFilter = entry.magFilter;
  t.generateMipmaps = entry.generateMipmaps;
  t.colorSpace = NoColorSpace;
  t.flipY = entry.flipY;
  t.userData = entry.userData;
  t.needsUpdate = true;
  return t;
}

export function waveFieldToCpuEntry(field: WaveField): WaveCpuEntry {
  const img = (field.tex as Data3DTexture).image as { data: Uint16Array; width: number; depth: number };
  return {
    half16: img.data,
    n: img.width,
    nz: img.depth,
    tau: field.tau,
    zMin: field.zMin,
    zMax: field.zMax,
    halfM: field.halfM,
    chi: field.chi,
    edge: field.edge,
    detail: field.detail,
    baseBump: field.baseBump,
    smallK: field.smallK.map(v => [v.x, v.y, v.z, v.w]),
    smallAmp: [field.smallAmp[0], field.smallAmp[1], field.smallAmp[2]],
    bakeMs: field.bakeMs,
    stats: { ...field.stats },
    colMean: field.colMean,
  };
}

export function waveCpuEntryToField(entry: WaveCpuEntry): WaveField {
  const tex = new Data3DTexture(entry.half16, entry.n, entry.n, entry.nz);
  tex.format = RedFormat;
  tex.type = HalfFloatType;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.wrapR = ClampToEdgeWrapping;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return {
    tex,
    tau: entry.tau,
    zMin: entry.zMin,
    zMax: entry.zMax,
    halfM: entry.halfM,
    chi: entry.chi,
    edge: entry.edge,
    smallK: entry.smallK.map(([x, y, z, w]) => new Vector4(x, y, z, w)),
    smallAmp: [entry.smallAmp[0], entry.smallAmp[1], entry.smallAmp[2]],
    detail: entry.detail,
    baseBump: entry.baseBump,
    bakeMs: entry.bakeMs,
    stats: { ...entry.stats },
    colMean: entry.colMean,
  };
}

type BakeSlotRec = { h: string; s: number; t: number };
type BakeDiskIndex = { wx: BakeSlotRec[]; wv: BakeSlotRec[] };
let bakeDiskIndex: BakeDiskIndex | null = null;
let bakeDiskIndexPromise: Promise<BakeDiskIndex> | null = null;
let bakeDiskIndexSaveTimer: ReturnType<typeof setTimeout> | null = null;
let bakeDiskTouchSeq = 1;

function bakeKeyTag(key: string): string {
  return `${hashString32(key)}_${key.length}`;
}

async function ensureBakeDiskIndex(): Promise<BakeDiskIndex> {
  if (bakeDiskIndex) return bakeDiskIndex;
  if (!noiseDiskCacheAdapter) {
    bakeDiskIndex = { wx: [], wv: [] };
    return bakeDiskIndex;
  }
  if (!bakeDiskIndexPromise) {
    bakeDiskIndexPromise = (async () => {
      try {
        const bytes = await noiseDiskCacheAdapter!.read(BAKE_DISK_INDEX_NAME);
        if (bytes && bytes.length > 2) {
          let s = '';
          for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
          const parsed = JSON.parse(s) as Partial<BakeDiskIndex>;
          if (parsed && Array.isArray(parsed.wx) && Array.isArray(parsed.wv)) {
            let maxT = 1;
            for (const r of parsed.wx) if (r && r.t > maxT) maxT = r.t;
            for (const r of parsed.wv) if (r && r.t > maxT) maxT = r.t;
            bakeDiskTouchSeq = maxT + 1;
            bakeDiskIndex = { wx: parsed.wx, wv: parsed.wv };
            return bakeDiskIndex;
          }
        }
      } catch { /* ignore corrupted index */ }
      bakeDiskIndex = { wx: [], wv: [] };
      return bakeDiskIndex;
    })();
  }
  return bakeDiskIndexPromise;
}

function scheduleSaveBakeDiskIndex(): void {
  if (!noiseDiskCacheAdapter || !bakeDiskIndex) return;
  if (bakeDiskIndexSaveTimer) clearTimeout(bakeDiskIndexSaveTimer);
  bakeDiskIndexSaveTimer = setTimeout(() => {
    bakeDiskIndexSaveTimer = null;
    if (!noiseDiskCacheAdapter || !bakeDiskIndex) return;
    try {
      const json = JSON.stringify(bakeDiskIndex);
      const out = new Uint8Array(json.length);
      for (let i = 0; i < json.length; i++) out[i] = json.charCodeAt(i) & 0xff;
      noiseDiskCacheAdapter.write(BAKE_DISK_INDEX_NAME, out);
    } catch { /* ignore */ }
  }, 300);
}

function allocBakeSlot(list: BakeSlotRec[], tag: string, maxSlots: number): number {
  const existing = list.find(r => r.h === tag);
  if (existing) {
    existing.t = bakeDiskTouchSeq++;
    scheduleSaveBakeDiskIndex();
    return existing.s;
  }
  const used = new Set(list.map(r => r.s));
  for (let s = 0; s < maxSlots; s++) {
    if (!used.has(s)) {
      list.push({ h: tag, s, t: bakeDiskTouchSeq++ });
      scheduleSaveBakeDiskIndex();
      return s;
    }
  }
  let victim = list[0];
  for (const r of list) if (r.t < victim.t) victim = r;
  victim.h = tag;
  victim.t = bakeDiskTouchSeq++;
  scheduleSaveBakeDiskIndex();
  return victim.s;
}

function readUtf16Le(dv: DataView, off: number, len: number): string {
  const chars = new Array<string>(len);
  for (let i = 0; i < len; i++) chars[i] = String.fromCharCode(dv.getUint16(off + i * 2, true));
  return chars.join('');
}

function writeUtf16Le(dv: DataView, off: number, str: string): void {
  for (let i = 0; i < str.length; i++) dv.setUint16(off + i * 2, str.charCodeAt(i), true);
}

export async function readWeatherDiskCache(key: string): Promise<WeatherCpuEntry | null> {
  if (!noiseDiskCacheAdapter) return null;
  try {
    const idx = await ensureBakeDiskIndex();
    const tag = bakeKeyTag(key);
    const matches = idx.wx.filter(r => r.h === tag);
    for (const rec of matches) {
      const bytes = await noiseDiskCacheAdapter.read(`wx_slot_${rec.s}.bin`);
      if (!bytes || bytes.byteLength < 40) continue;
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (dv.getUint32(0, true) !== WX_DISK_MAGIC) continue;
      const S = dv.getUint32(4, true);
      const flags = dv.getUint32(8, true);
      const keyLen = dv.getUint32(12, true);
      const pixLen = S * S * 4;
      const pixOff = 40 + keyLen * 2;
      if (S <= 0 || bytes.byteLength !== pixOff + pixLen) continue;
      if (readUtf16Le(dv, 40, keyLen) !== key) continue;
      rec.t = bakeDiskTouchSeq++;
      scheduleSaveBakeDiskIndex();
      const s90 = dv.getFloat64(16, true);
      const hoursUsed = dv.getFloat64(24, true);
      const umax = dv.getFloat64(32, true);
      const data = bytes.slice(pixOff, pixOff + pixLen);
      const userData: Record<string, unknown> = (flags & 16) ? { flow: { s90, hoursUsed, umax } } : {};
      return {
        data,
        S,
        generateMipmaps: !!(flags & 1),
        flipY: !!(flags & 2),
        minFilter: (flags & 4) ? LinearMipMapLinearFilter : LinearFilter,
        magFilter: (flags & 8) ? NearestFilter : LinearFilter,
        userData,
      };
    }
  } catch { /* ignore cache miss */ }
  return null;
}

export async function writeWeatherDiskCache(key: string, entry: WeatherCpuEntry): Promise<void> {
  if (!noiseDiskCacheAdapter) return;
  try {
    const idx = await ensureBakeDiskIndex();
    const slot = allocBakeSlot(idx.wx, bakeKeyTag(key), WX_DISK_SLOTS);
    const keyLen = key.length;
    const pixOff = 40 + keyLen * 2;
    const out = new Uint8Array(pixOff + entry.data.byteLength);
    const dv = new DataView(out.buffer);
    const fl = (entry.userData?.flow as { s90?: number; hoursUsed?: number; umax?: number } | undefined);
    const hasFlow = !!fl;
    const flags =
      (entry.generateMipmaps ? 1 : 0) |
      (entry.flipY ? 2 : 0) |
      (entry.minFilter === LinearMipMapLinearFilter ? 4 : 0) |
      (entry.magFilter === NearestFilter ? 8 : 0) |
      (hasFlow ? 16 : 0);
    dv.setUint32(0, WX_DISK_MAGIC, true);
    dv.setUint32(4, entry.S, true);
    dv.setUint32(8, flags, true);
    dv.setUint32(12, keyLen, true);
    dv.setFloat64(16, fl?.s90 ?? 0, true);
    dv.setFloat64(24, fl?.hoursUsed ?? 0, true);
    dv.setFloat64(32, fl?.umax ?? 0, true);
    writeUtf16Le(dv, 40, key);
    out.set(entry.data, pixOff);
    noiseDiskCacheAdapter.write(`wx_slot_${slot}.bin`, out);
  } catch { /* ignore cache write error */ }
}

export async function readWaveDiskCache(key: string): Promise<WaveCpuEntry | null> {
  if (!noiseDiskCacheAdapter) return null;
  try {
    const idx = await ensureBakeDiskIndex();
    const tag = bakeKeyTag(key);
    const matches = idx.wv.filter(r => r.h === tag);
    for (const rec of matches) {
      const bytes = await noiseDiskCacheAdapter.read(`wv_slot_${rec.s}.bin`);
      if (!bytes || bytes.byteLength < 144) continue;
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (dv.getUint32(0, true) !== WV_DISK_MAGIC) continue;
      const n = dv.getUint32(4, true);
      const nz = dv.getUint32(8, true);
      const kCount = dv.getUint32(12, true);
      const keyLen = dv.getUint32(16, true);
      const kBytes = kCount * 4 * 8;
      const keyOff = 144 + kBytes;
      const pixOff = keyOff + keyLen * 2;
      const pixLen = n * n * nz * 2;
      if (n <= 0 || nz <= 0 || bytes.byteLength !== pixOff + pixLen) continue;
      if (readUtf16Le(dv, keyOff, keyLen) !== key) continue;
      rec.t = bakeDiskTouchSeq++;
      scheduleSaveBakeDiskIndex();
      const smallK: Array<[number, number, number, number]> = [];
      for (let i = 0; i < kCount; i++) {
        const o = 144 + i * 32;
        smallK.push([dv.getFloat64(o, true), dv.getFloat64(o + 8, true), dv.getFloat64(o + 16, true), dv.getFloat64(o + 24, true)]);
      }
      const pixBuf = bytes.slice(pixOff, pixOff + pixLen).buffer;
      return {
        half16: new Uint16Array(pixBuf),
        n,
        nz,
        tau: dv.getFloat64(24, true),
        zMin: dv.getFloat64(32, true),
        zMax: dv.getFloat64(40, true),
        halfM: dv.getFloat64(48, true),
        chi: dv.getFloat64(56, true),
        edge: dv.getFloat64(64, true),
        detail: dv.getFloat64(72, true),
        baseBump: dv.getFloat64(80, true),
        colMean: dv.getFloat64(88, true),
        stats: {
          coverMeasured: dv.getFloat64(96, true),
          vMin: dv.getFloat64(104, true),
          vMax: dv.getFloat64(112, true),
        },
        smallAmp: [dv.getFloat64(120, true), dv.getFloat64(128, true), dv.getFloat64(136, true)],
        smallK,
        bakeMs: 0,
      };
    }
  } catch { /* ignore cache miss */ }
  return null;
}

export async function writeWaveDiskCache(key: string, entry: WaveCpuEntry): Promise<void> {
  if (!noiseDiskCacheAdapter) return;
  try {
    const idx = await ensureBakeDiskIndex();
    const slot = allocBakeSlot(idx.wv, bakeKeyTag(key), WV_DISK_SLOTS);
    const kCount = entry.smallK.length;
    const kBytes = kCount * 32;
    const keyOff = 144 + kBytes;
    const pixOff = keyOff + key.length * 2;
    const pixBytes = new Uint8Array(entry.half16.buffer, entry.half16.byteOffset, entry.half16.byteLength);
    const out = new Uint8Array(pixOff + pixBytes.byteLength);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, WV_DISK_MAGIC, true);
    dv.setUint32(4, entry.n, true);
    dv.setUint32(8, entry.nz, true);
    dv.setUint32(12, kCount, true);
    dv.setUint32(16, key.length, true);
    dv.setUint32(20, 0, true);
    dv.setFloat64(24, entry.tau, true);
    dv.setFloat64(32, entry.zMin, true);
    dv.setFloat64(40, entry.zMax, true);
    dv.setFloat64(48, entry.halfM, true);
    dv.setFloat64(56, entry.chi, true);
    dv.setFloat64(64, entry.edge, true);
    dv.setFloat64(72, entry.detail, true);
    dv.setFloat64(80, entry.baseBump, true);
    dv.setFloat64(88, entry.colMean, true);
    dv.setFloat64(96, entry.stats.coverMeasured, true);
    dv.setFloat64(104, entry.stats.vMin, true);
    dv.setFloat64(112, entry.stats.vMax, true);
    dv.setFloat64(120, entry.smallAmp[0], true);
    dv.setFloat64(128, entry.smallAmp[1], true);
    dv.setFloat64(136, entry.smallAmp[2], true);
    for (let i = 0; i < kCount; i++) {
      const o = 144 + i * 32;
      const v = entry.smallK[i];
      dv.setFloat64(o, v[0], true);
      dv.setFloat64(o + 8, v[1], true);
      dv.setFloat64(o + 16, v[2], true);
      dv.setFloat64(o + 24, v[3], true);
    }
    writeUtf16Le(dv, keyOff, key);
    out.set(pixBytes, pixOff);
    noiseDiskCacheAdapter.write(`wv_slot_${slot}.bin`, out);
  } catch { /* ignore cache write error */ }
}
