/**
 * detectWebGpu.ts — 웹 브라우저 WebGPU 지원 감지 및 백엔드 분기 유틸 (Phase 4).
 *
 * - 네이티브 앱(Android/iOS): 항상 WebGL(expo-gl)을 반환합니다.
 * - 웹 `'auto'` 기본 정책: Windows 하드웨어 가속 WebGPU(Chrome/Edge D3D12)에서는 WebGPU를
 *   자동 선택하고, 소프트웨어 폴백 어댑터(WARP/SwiftShader)나 macOS/모바일 웹에서는
 *   검증된 WebGL2를 기본 유지합니다.
 * - 설정에서 `'webgpu'`를 선택하거나 `?renderer=webgpu`를 지정하면 macOS 등에서도
 *   WebGPU를 직접 테스트할 수 있으며, 미지원·디바이스 손실 시 자동으로 WebGL2로 폴백합니다.
 */
import { Platform } from 'react-native';
import type {
  MinimalGPUAdapterInfo,
  MinimalNavigatorGPU,
  ResolvedRenderBackend,
  WebGpuCapability,
  WebRenderBackendPref,
} from './webgpuTypes';

/**
 * 웹 기본 렌더러 정책 (Phase 4).
 * `'auto'`는 Windows 하드웨어 WebGPU에서 자동 활성화되고, 그 외 환경에서는 WebGL2를 유지합니다.
 */
export const DEFAULT_WEB_RENDER_BACKEND: WebRenderBackendPref = 'auto';

/** 현재 웹 브라우저가 Windows 데스크탑 환경인지 판별합니다. */
export function isWindowsWeb(): boolean {
  if (Platform.OS !== 'web' || typeof navigator === 'undefined') return false;
  try {
    const uaDataPlatform = (navigator as unknown as { userAgentData?: { platform?: string } })
      .userAgentData?.platform;
    if (typeof uaDataPlatform === 'string' && uaDataPlatform.length > 0) {
      return /win/i.test(uaDataPlatform);
    }
    const platform = navigator.platform || '';
    if (platform) return /win/i.test(platform);
    return /windows/i.test(navigator.userAgent || '');
  } catch {
    return false;
  }
}

const UNSUPPORTED_BASE: Omit<WebGpuCapability, 'reason' | 'isWindows'> = {
  supported: false,
  adapterName: null,
  vendor: null,
  architecture: null,
  isFallbackAdapter: false,
  float32Filterable: false,
  maxStorageBufferBindingSize: 0,
  maxComputeWorkgroupSizeX: 0,
  preferredFormat: null,
};

let cachedCapability: WebGpuCapability | null = null;
let inflightProbe: Promise<WebGpuCapability> | null = null;

/** URL 쿼리 `?renderer=webgpu|webgl|auto` 강제 오버라이드 읽기 (QA·비교용). */
export function readUrlRendererOverride(): WebRenderBackendPref | null {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
  try {
    const raw = new URLSearchParams(window.location.search).get('renderer')?.toLowerCase();
    if (raw === 'webgpu' || raw === 'webgl' || raw === 'auto') return raw;
  } catch {
    // ignore malformed location
  }
  return null;
}

export function getCachedWebGpuCapability(): WebGpuCapability | null {
  return cachedCapability;
}

/** 현재 브라우저의 WebGPU 어댑터·제한치를 비동기로 1회 확인합니다. */
export async function probeWebGpuCapability(): Promise<WebGpuCapability> {
  if (cachedCapability) return cachedCapability;
  if (inflightProbe) return inflightProbe;

  const isWindows = isWindowsWeb();

  inflightProbe = (async (): Promise<WebGpuCapability> => {
    if (Platform.OS !== 'web') {
      return { ...UNSUPPORTED_BASE, isWindows: false, reason: 'native-platform' };
    }
    if (typeof navigator === 'undefined') {
      return { ...UNSUPPORTED_BASE, isWindows, reason: 'no-navigator' };
    }
    const gpu = (navigator as unknown as { gpu?: MinimalNavigatorGPU }).gpu;
    if (!gpu || typeof gpu.requestAdapter !== 'function') {
      return { ...UNSUPPORTED_BASE, isWindows, reason: 'navigator-gpu-unavailable' };
    }

    try {
      const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) {
        return { ...UNSUPPORTED_BASE, isWindows, reason: 'no-adapter' };
      }

      let info: MinimalGPUAdapterInfo | undefined = adapter.info;
      if (!info && typeof adapter.requestAdapterInfo === 'function') {
        try {
          info = await adapter.requestAdapterInfo();
        } catch {
          // 일부 브라우저에서는 권한/보안 정책으로 생략될 수 있음
        }
      }

      const vendor = info?.vendor?.trim() || null;
      const architecture = info?.architecture?.trim() || null;
      const device = info?.device?.trim() || null;
      const description = info?.description?.trim() || null;
      const adapterName = description || [vendor, architecture || device].filter(Boolean).join(' ') || 'WebGPU Adapter';
      const preferredFormat = typeof gpu.getPreferredCanvasFormat === 'function'
        ? gpu.getPreferredCanvasFormat()
        : 'bgra8unorm';

      return {
        supported: true,
        reason: 'ok',
        isWindows,
        adapterName,
        vendor,
        architecture,
        isFallbackAdapter: Boolean(adapter.isFallbackAdapter),
        float32Filterable: Boolean(adapter.features?.has('float32-filterable')),
        maxStorageBufferBindingSize: Number(adapter.limits?.maxStorageBufferBindingSize ?? 0),
        maxComputeWorkgroupSizeX: Number(adapter.limits?.maxComputeWorkgroupSizeX ?? 0),
        preferredFormat,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ...UNSUPPORTED_BASE, isWindows, reason: `probe-error:${msg}` };
    }
  })().then((result) => {
    cachedCapability = result;
    inflightProbe = null;
    return result;
  });

  return inflightProbe;
}

/**
 * 사용자 설정 + URL 오버라이드 + 브라우저 지원 여부를 합쳐 최종 렌더러를 결정합니다.
 * - `'webgl'`: 항상 WebGL2
 * - `'webgpu'`: WebGPU 지원 시 강제 사용 (미지원 시 WebGL2 폴백)
 * - `'auto'`: Windows 하드웨어 가속 WebGPU에서 자동 활성화, 그 외 환경은 WebGL2
 */
export function resolveWebRenderBackend(
  pref: WebRenderBackendPref,
  capability: WebGpuCapability | null,
): ResolvedRenderBackend {
  if (Platform.OS !== 'web') return 'webgl';
  const effectivePref = readUrlRendererOverride() ?? pref;
  if (effectivePref === 'webgl') return 'webgl';
  if (!capability?.supported) return 'webgl';
  if (effectivePref === 'auto') {
    if (!capability.isWindows || capability.isFallbackAdapter) return 'webgl';
  }
  return 'webgpu';
}
