/**
 * src/engine-webgpu/index.ts — 웹 전용 WebGPU 엔진 공개 진입점.
 */
export {
  DEFAULT_WEB_RENDER_BACKEND,
  getCachedWebGpuCapability,
  isWindowsWeb,
  probeWebGpuCapability,
  readUrlRendererOverride,
  resolveWebRenderBackend,
} from './detectWebGpu';
export type {
  ResolvedRenderBackend,
  WebGpuCapability,
  WebGpuDemPatchData,
  WebGpuSkyFrameInput,
  WebRenderBackendPref,
} from './webgpuTypes';
