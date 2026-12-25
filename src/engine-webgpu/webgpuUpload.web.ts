/** webgpuUpload.web.ts — 반복 타일용 RGBA8 텍스처 업로드(CPU 상자 밉맵 포함). */
import { GPU_TEXTURE_USAGE, type MinimalGPUDevice, type MinimalGPUTexture } from './webgpuTypes';

/** 정사각 2의 거듭제곱 타일을 밉맵 전 단계와 함께 올립니다. */
export function uploadRgba8Mipped(device: MinimalGPUDevice, rgba: Uint8Array, size: number, label: string): MinimalGPUTexture {
  const levels = Math.floor(Math.log2(Math.max(1, size))) + 1;
  const texture = device.createTexture({
    label,
    size: [size, size, 1],
    mipLevelCount: levels,
    format: 'rgba8unorm',
    usage: GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_DST,
  });
  // 단계마다 다시 반올림하면 옅은 운량이 0 으로 사라지므로 실수로 평균합니다.
  let level: Float32Array = Float32Array.from(rgba.subarray(0, size * size * 4));
  let n = size;
  for (let m = 0; m < levels; m++) {
    const bytesPerRow = Math.ceil((n * 4) / 256) * 256;
    const bytes = new Uint8Array(bytesPerRow * n);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n * 4; x++) bytes[y * bytesPerRow + x] = Math.round(level[y * n * 4 + x]);
    }
    device.queue.writeTexture({ texture, mipLevel: m }, bytes, { bytesPerRow, rowsPerImage: n }, [n, n, 1]);
    if (n === 1) break;
    const half = n >> 1;
    const next = new Float32Array(half * half * 4);
    for (let y = 0; y < half; y++) {
      for (let x = 0; x < half; x++) {
        for (let c = 0; c < 4; c++) {
          const a = (2 * y * n + 2 * x) * 4 + c;
          next[(y * half + x) * 4 + c] = 0.25 * (level[a] + level[a + 4] + level[a + n * 4] + level[a + n * 4 + 4]);
        }
      }
    }
    level = next;
    n = half;
  }
  return texture;
}

/** 반정밀도 한 채널 3차원 무늬(가로 n × n, 세로 nz). */
export function uploadR16f3d(device: MinimalGPUDevice, half16: Uint16Array, n: number, nz: number, label: string): MinimalGPUTexture {
  const texture = device.createTexture({
    label,
    size: [n, n, nz],
    dimension: '3d',
    format: 'r16float',
    usage: GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_DST,
  });
  const bytes = new Uint8Array(half16.buffer, half16.byteOffset, half16.byteLength);
  device.queue.writeTexture({ texture }, bytes, { bytesPerRow: n * 2, rowsPerImage: n }, [n, n, nz]);
  return texture;
}
