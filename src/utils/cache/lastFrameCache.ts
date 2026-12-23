/**
 * lastFrameCache.ts — 마지막 3D 프레임을 디스크에 캐시해 다음 앱 기동 시 0.2초 만에 즉시 표시.
 *
 * 씬이 정착해 유휴 상태일 때(스톨 0) 45초 간격으로 경량 JPEG 1장을 캐시 디렉터리에 저장합니다.
 * 다음 실행에서는 랜덤 정적 사진 대신 마지막 실제 하늘 화면을 바로 띄우고,
 * 실시간 볼륨 첫 프레임이 준비되는 즉시 부드럽게 교차 페이드합니다.
 */
import { isBrowserRuntime } from '../browserRuntime';
import * as FileSystem from 'expo-file-system/legacy';
import { GLView, type ExpoWebGLRenderingContext } from 'expo-gl';

const IMAGE_FILENAME = 'beforeglow_last_frame.jpg';
const META_FILENAME = 'beforeglow_last_frame.json';
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const CAPTURE_MIN_INTERVAL_MS = 45_000;

export interface LastFrameMeta {
  savedAt: number;
  locationName?: string;
}

export interface LastFrameSnapshot {
  uri: string;
  meta: LastFrameMeta;
}

let lastCaptureWallMs = 0;
let captureInFlight = false;

function cachePaths(): { img: string; meta: string } | null {
  if (isBrowserRuntime()) return null;
  const dir = FileSystem.cacheDirectory;
  if (!dir) return null;
  return { img: `${dir}${IMAGE_FILENAME}`, meta: `${dir}${META_FILENAME}` };
}

/** 디스크에 저장된 마지막 프레임 스냅샷을 읽습니다(만료·누락 시 null). */
export async function loadLastFrameSnapshot(): Promise<LastFrameSnapshot | null> {
  const paths = cachePaths();
  if (!paths) return null;
  try {
    const info = await FileSystem.getInfoAsync(paths.img);
    if (!info.exists || (typeof info.size === 'number' && info.size < 1024)) return null;
    let meta: LastFrameMeta = { savedAt: Date.now() };
    try {
      const raw = await FileSystem.readAsStringAsync(paths.meta);
      const parsed = JSON.parse(raw) as Partial<LastFrameMeta>;
      if (typeof parsed.savedAt === 'number') {
        if (Date.now() - parsed.savedAt > MAX_AGE_MS) return null;
        meta = { savedAt: parsed.savedAt, locationName: parsed.locationName };
      }
    } catch {
      // 메타 파일이 없어도 이미지 자체는 유효하면 사용합니다.
    }
    return { uri: `${paths.img}?t=${meta.savedAt}`, meta };
  } catch {
    return null;
  }
}

/**
 * 렌더 루프가 유휴 상태로 멈춘 직후 GL 서피스에서 마지막 프레임을 1장 비동기 캡처해 저장합니다.
 * 45초 스로틀 + 중복 실행 방지로 프레임 드롭 없이 동작합니다.
 */
export function captureLastFrameIdle(
  gl: ExpoWebGLRenderingContext | null,
  locationName?: string,
): void {
  const paths = cachePaths();
  if (!paths || !gl || captureInFlight) return;
  const now = Date.now();
  if (now - lastCaptureWallMs < CAPTURE_MIN_INTERVAL_MS) return;
  captureInFlight = true;
  lastCaptureWallMs = now;
  void (async () => {
    try {
      const dw = gl.drawingBufferWidth;
      const dh = gl.drawingBufferHeight;
      const snap = await GLView.takeSnapshotAsync(gl, {
        format: 'jpeg',
        compress: 0.72,
        ...(dw > 0 && dh > 0 ? { rect: { x: 0, y: 0, width: dw, height: dh } } : {}),
      });
      const srcUri = snap ? (typeof snap.uri === 'string' ? snap.uri : snap.localUri || '') : '';
      if (!srcUri) return;
      await FileSystem.copyAsync({ from: srcUri, to: paths.img });
      const meta: LastFrameMeta = { savedAt: Date.now(), locationName };
      await FileSystem.writeAsStringAsync(paths.meta, JSON.stringify(meta));
    } catch {
      // 백그라운드 전환 중 GL 컨텍스트가 먼저 닫혀도 무시합니다.
    } finally {
      captureInFlight = false;
    }
  })();
}
