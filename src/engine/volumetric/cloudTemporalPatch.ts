/**
 * cloudTemporalPatch.ts — 카메라 회전·줌 모션 상태 기록 유틸리티.
 * 자체 볼륨 구름 패스(customCloudPass.ts)가 픽셀별 MRT 깊이 재투영 및 camMotion 이력 거절을
 * 네이티브로 처리하므로, 여기서는 호환용 경량 상태 기록만 수행합니다.
 */
import type { NativeCloudState } from '../atmosphere';

export function patchCloudsTemporalMotion(_clouds: NativeCloudState): void {
  // 자체 customCloudPass.ts 의 CLOUD_RESOLVE_FRAG 에 네이티브로 통합됨.
}

export function setCloudsCamMotion(clouds: NativeCloudState, motion: number): void {
  const next = Number.isFinite(motion) ? Math.max(0, Math.min(1, motion)) : 0;
  if (!clouds.uniforms.camMotion) {
    clouds.uniforms.camMotion = { value: next };
  } else if (Math.abs(Number(clouds.uniforms.camMotion.value) - next) > 1e-3) {
    clouds.uniforms.camMotion.value = next;
  }
}
