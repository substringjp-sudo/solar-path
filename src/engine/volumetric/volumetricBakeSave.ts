/**
 * volumetricBakeSave.ts — GPU 에서 구운 3D 구름 노이즈 · 대기 표를 읽어 파일(앱) · IndexedDB(웹)에 저장.
 * 읽기 방식만 플랫폼 백엔드가 고릅니다(`VolBakeBackend.readLayers`). 저장 형식은 여기 한 곳이고,
 * 복원은 `restoreLutTextures`(volumetricCache.ts) · `restoreNoise`(volumetricSceneBake.ts).
 */
import { HalfFloatType } from 'three';
import type { WebGL3DRenderTarget, WebGLRenderer, WebGLRenderTarget } from 'three';
import type { NativeAtmosphereLutGenerator, NativeCloudShape } from '../atmosphere';
import { perfMark } from '../../utils/perf/appPerf';
import { getNoiseDiskCacheAdapter, LUT_MAGIC, LUT_RT_FIELDS, NOISE_CACHE_HEADER, NOISE_CACHE_MAGIC, NOISE_CACHE_NAME } from './volumetricCache';

const GL_HALF_FLOAT = 0x140b;

/** 렌더 타깃 한 장(3D 는 한 층)을 `out` 으로 읽는 일. `layer` null = 2D. */
export type LayerRead = {
  target: WebGLRenderTarget | WebGL3DRenderTarget;
  layer: number | null;
  width: number;
  height: number;
  glType: number;
  out: ArrayBufferView;
};

/** 모두 읽으면 true. 이 기기가 그 형식을 못 읽으면 false(저장 건너뜀). */
export type LayerReader = (renderer: WebGLRenderer, reads: LayerRead[], yieldEvery: number) => Promise<boolean>;

/** 읽을 층을 바인딩하고, 반정밀 표는 이 기기가 그대로 읽을 수 있는지 첫 층에서 확인합니다. */
export function bindLayerForRead(renderer: WebGLRenderer, gl: WebGL2RenderingContext, r: LayerRead): boolean {
  if (r.layer === null) renderer.setRenderTarget(r.target as WebGLRenderTarget);
  else renderer.setRenderTarget(r.target as WebGL3DRenderTarget, r.layer);
  if (r.glType !== GL_HALF_FLOAT || r.layer) return true;
  return gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_FORMAT) === gl.RGBA
    && gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE) === GL_HALF_FLOAT;
}

/** 동기 `readPixels`(앱: expo-gl 은 PBO 비동기 읽기가 없음). `yieldEvery` 장마다 한 프레임 양보합니다. */
export function createSyncLayerReader(yieldFrame: () => Promise<void>): LayerReader {
  return async (renderer, reads, yieldEvery) => {
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const prev = renderer.getRenderTarget();
    try {
      for (let i = 0; i < reads.length; i++) {
        const r = reads[i];
        if (!bindLayerForRead(renderer, gl, r)) return false;
        gl.readPixels(0, 0, r.width, r.height, gl.RGBA, r.glType, r.out);
        if ((i + 1) % yieldEvery === 0) {
          renderer.setRenderTarget(prev);
          await yieldFrame();
        }
      }
      return true;
    } finally {
      renderer.setRenderTarget(prev);
    }
  };
}

/** 144³ 3D 구름 노이즈를 저장(첫 실행 한 번). R 채널만 남깁니다. */
export async function saveNoise(renderer: WebGLRenderer, shape: NativeCloudShape, readLayers: LayerReader): Promise<void> {
  const adapter = getNoiseDiskCacheAdapter();
  if (!adapter) return;
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const S = shape.size;
  const layerBytes = S * S * 4;
  const rgba = new Uint8Array(layerBytes * S);
  const reads: LayerRead[] = [];
  for (let layer = 0; layer < S; layer++) {
    reads.push({ target: shape.renderTarget, layer, width: S, height: S, glType: gl.UNSIGNED_BYTE, out: rgba.subarray(layer * layerBytes, (layer + 1) * layerBytes) });
  }
  if (!(await readLayers(renderer, reads, 24))) return;
  const nS = S * S * S;
  const out = new Uint8Array(NOISE_CACHE_HEADER + nS);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, NOISE_CACHE_MAGIC, true); dv.setUint32(4, S, true); dv.setUint32(8, 0, true); dv.setUint32(12, 0, true);
  for (let i = 0, k = 0; i < nS; i++, k += 4) out[NOISE_CACHE_HEADER + i] = rgba[k];
  adapter.write(NOISE_CACHE_NAME, out);
  perfMark('장면생성:3D 노이즈 파일에 저장', { MB: out.byteLength / 1048576 });
}

/** 방금 만든 대기 표를 렌더 타깃에서 읽어 저장(첫 실행 한 번). */
export async function saveLutTextures(renderer: WebGLRenderer, gen: NativeAtmosphereLutGenerator, name: string, readLayers: LayerReader): Promise<void> {
  const adapter = getNoiseDiskCacheAdapter();
  if (!adapter) return;
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const g = gen as unknown as Record<string, (WebGLRenderTarget & { depth?: number; isWebGL3DRenderTarget?: boolean }) | undefined> & { type: number };
  const isHalf = g.type === HalfFloatType;
  const glType = isHalf ? GL_HALF_FLOAT : gl.FLOAT;
  const texel = isHalf ? 2 : 4;
  const entries = LUT_RT_FIELDS.flatMap((f, slot) => {
    const rt = g[f];
    if (!rt) return [];
    const is3D = !!rt.isWebGL3DRenderTarget;
    return [{ slot, rt, is3D, w: rt.width, h: rt.height, d: is3D ? (rt.depth ?? 1) : 1 }];
  });
  const total = entries.reduce((a, e) => a + e.w * e.h * e.d * 4 * texel, 0);
  const headLen = 12 + entries.length * 28;
  const out = new Uint8Array(headLen + total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, LUT_MAGIC, true); dv.setUint32(4, isHalf ? 1 : 2, true); dv.setUint32(8, entries.length, true);
  const reads: LayerRead[] = [];
  let off = headLen;
  entries.forEach((entry, k) => {
    const { slot, rt, is3D, w, h, d } = entry;
    const per = w * h * 4;
    const len = per * d * texel;
    const e = 12 + k * 28;
    dv.setUint32(e, slot, true); dv.setUint32(e + 4, is3D ? 1 : 0, true);
    dv.setUint32(e + 8, w, true); dv.setUint32(e + 12, h, true); dv.setUint32(e + 16, d, true); dv.setUint32(e + 20, len, true);
    const view = isHalf ? new Uint16Array(out.buffer, off, per * d) : new Float32Array(out.buffer, off, per * d);
    for (let layer = 0; layer < d; layer++) {
      reads.push({ target: rt, layer: is3D ? layer : null, width: w, height: h, glType, out: view.subarray(layer * per, (layer + 1) * per) });
    }
    off += len;
  });
  if (!(await readLayers(renderer, reads, 8))) return;
  adapter.write(name, out);
  perfMark('장면생성:대기 표 파일에 저장', { MB: out.byteLength / 1048576 });
}
