/**
 * cloudTemporalPatch.ts — 빠른 카메라 회전·줌 시 구름 시간 업스케일/TAA 외곽 잔상 억제 패치.
 *
 * takram CloudsResolveMaterial 의 temporalUpscale / temporalAntialiasing 에
 * 런타임 균일변수 `camMotion` (0..1)을 주입합니다(셰이더 재컴파일 없음).
 * - 정지(camMotion=0): 기존 takram 품질·누적 동작을 그대로 유지(최소 0.2% 테두리 안전 여백만 적용).
 * - 빠른 회전(camMotion→1): 화면 외곽 2.8% 이력 거절 + 큰 UV 점프 거절 + 분산 클리핑 AABB 축소 +
 *   현재 프레임 직접 블렌딩으로 외곽 잔상을 즉시 제거합니다.
 */
import type { CloudsEffect } from '@takram/three-clouds';

interface ResolveMatLike {
  fragmentShader: string;
  uniforms: Record<string, { value: unknown }>;
  needsUpdate: boolean;
}

export function patchCloudsTemporalMotion(clouds: CloudsEffect): void {
  const rm = clouds.cloudsPass.resolveMaterial as unknown as ResolveMatLike;
  if (!rm || typeof rm.fragmentShader !== 'string') return;
  if (rm.fragmentShader.includes('uniform float camMotion;')) {
    if (!rm.uniforms.camMotion) rm.uniforms.camMotion = { value: 0 };
    return;
  }

  let src = rm.fragmentShader;
  const gammaDecl = 'uniform float varianceGamma;';
  if (!src.includes(gammaDecl)) return;

  src = src.replace(gammaDecl, `${gammaDecl}\nuniform float camMotion;`);

  // temporalUpscale + temporalAntialiasing 공용: 외곽 여백 + 큰 UV 속도 점프 시 이력 거절
  const edgeAnchor =
    '  vec2 prevUv = vUv - velocity;\n' +
    '  if (prevUv.x < 0.0 || prevUv.x > 1.0 || prevUv.y < 0.0 || prevUv.y > 1.0) {';
  const edgePatched =
    '  vec2 prevUv = vUv - velocity;\n' +
    '  float edgePad = mix(0.002, 0.028, camMotion);\n' +
    '  if (prevUv.x < edgePad || prevUv.x > 1.0 - edgePad || prevUv.y < edgePad || prevUv.y > 1.0 - edgePad || dot(velocity, velocity) > 0.032) {';
  if (src.includes(edgeAnchor)) {
    src = src.split(edgeAnchor).join(edgePatched);
  }

  // temporalUpscale: 회전 속도에 따라 분산 클리핑 폭을 조이고 현재 프레임 비중을 올림
  const upscaleAnchor =
    '  vec4 clippedColor = varianceClipping(colorBuffer, vUv, currentColor, historyColor, varianceGamma);\n' +
    '  outputColor = clippedColor;';
  const upscalePatched =
    '  float effGamma = mix(varianceGamma, 0.72, camMotion);\n' +
    '  vec4 clippedColor = varianceClipping(colorBuffer, vUv, currentColor, historyColor, effGamma);\n' +
    '  outputColor = mix(clippedColor, currentColor, camMotion * 0.65);';
  if (src.includes(upscaleAnchor)) {
    src = src.replace(upscaleAnchor, upscalePatched);
  }

  // temporalAntialiasing 폴백 경로: 회전 중 temporalAlpha 를 상향
  const taaAnchor = 'mix(clippedColor, currentColor, temporalAlpha)';
  const taaPatched = 'mix(clippedColor, currentColor, mix(temporalAlpha, 0.85, camMotion))';
  if (src.includes(taaAnchor)) {
    src = src.replace(taaAnchor, taaPatched);
  }

  if (src !== rm.fragmentShader) {
    rm.fragmentShader = src;
    rm.uniforms.camMotion = { value: 0 };
    rm.needsUpdate = true;
  }
}

export function setCloudsCamMotion(clouds: CloudsEffect, motion: number): void {
  const rm = clouds.cloudsPass.resolveMaterial as unknown as ResolveMatLike | undefined;
  const u = rm?.uniforms?.camMotion;
  if (!u) return;
  const next = Number.isFinite(motion) ? Math.max(0, Math.min(1, motion)) : 0;
  if (Math.abs(Number(u.value) - next) > 1e-3) u.value = next;
}
