/**
 * webgpuPipelineAsync.web.ts — Windows D3D12/DXC 메인 스레드 셰이더 컴파일 멈춤 방지용 비동기 파이프라인 헬퍼.
 *
 * `createRenderPipelineAsync` / `createComputePipelineAsync`를 우선 사용해 Dawn 백그라운드 워커 스레드에서
 * 여러 파이프라인을 병렬 컴파일하고, 미지원 환경이나 실패 시에만 동기 경로로 폴백해 오류 처리기(WebGL2 폴백)에 넘깁니다.
 */
import type { MinimalGPUDevice } from './webgpuTypes';

export function createRenderPipelineAsyncSafe(
  device: MinimalGPUDevice,
  desc: Record<string, unknown>,
): Promise<unknown> {
  if (typeof device.createRenderPipelineAsync === 'function') {
    return device.createRenderPipelineAsync(desc).catch(() => device.createRenderPipeline(desc));
  }
  return Promise.resolve(device.createRenderPipeline(desc));
}

export function createComputePipelineAsyncSafe(
  device: MinimalGPUDevice,
  desc: Record<string, unknown>,
): Promise<unknown> {
  if (typeof device.createComputePipelineAsync === 'function') {
    return device.createComputePipelineAsync(desc).catch(() => device.createComputePipeline(desc));
  }
  return Promise.resolve(device.createComputePipeline(desc));
}
