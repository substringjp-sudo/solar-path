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

  // 깊이 불연속(건물·산 능선 실루엣 / 구름 층 경계) 감지: 추가 텍스처 샘플 없이 3×3 depthVelocityBuffer 순회에서 산출
  const closestAnchor =
    'vec4 getClosestFragment(const ivec2 coord) {\n' +
    '  vec4 result = vec4(1e7, 0.0, 0.0, 0.0);\n' +
    '  vec4 neighbor;\n' +
    '  for ( int i = 0; i < 9; i ++ ) {\n' +
    '    neighbor = texelFetchOffset(depthVelocityBuffer, coord, 0, neighborOffsets[i]);\n' +
    '    if (neighbor.r < result.r) {\n' +
    '      result = neighbor;\n' +
    '    }\n' +
    '  }\n' +
    '  return result;\n' +
    '}';
  const closestHelper = [
    'float gDepthEdge = 0.0;',
    'vec4 getClosestFragment(const ivec2 coord) {',
    '  vec4 result = vec4(1e7, 0.0, 0.0, 0.0);',
    '  float maxD = 0.0;',
    '  vec4 neighbor;',
    '  ivec2 maxCoord = textureSize(depthVelocityBuffer, 0) - ivec2(1);',
    '  for ( int i = 0; i < 9; i ++ ) {',
    '    neighbor = texelFetch(depthVelocityBuffer, clamp(coord + neighborOffsets[i], ivec2(0), maxCoord), 0);',
    '    if (neighbor.r < result.r) result = neighbor;',
    '    if (neighbor.r > maxD) maxD = neighbor.r;',
    '  }',
    '  float minD = result.r;',
    '  float hasNear = step(minD, 5e5);',
    '  float hasSky = step(5e5, maxD);',
    '  float ratioEdge = smoothstep(2.2, 4.5, maxD / max(minD, 150.0)) * step(400.0, maxD - minD);',
    '  gDepthEdge = clamp(max(hasNear * hasSky, ratioEdge), 0.0, 1.0);',
    '  return result;',
    '}',
  ].join('\n');
  if (src.includes(closestAnchor)) {
    src = src.replace(closestAnchor, closestHelper);
  } else {
    // unrollLoops 형태가 다르거나 공백이 다를 경우 정규식으로 안전하게 치환
    const fnRe = /vec4 getClosestFragment\(const ivec2 coord\)\s*\{[\s\S]*?return result;\s*\}/;
    if (fnRe.test(src)) {
      src = src.replace(fnRe, closestHelper);
    }
  }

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

  // temporalUpscale: 회전 중에만 깊이 경계(건물·산 실루엣) 분산 클리핑 축소 + 현재 프레임 블렌딩 적용 (정지 시 100% 풀해상도 누적 유지)
  const upscaleAnchor =
    '  vec4 clippedColor = varianceClipping(colorBuffer, vUv, currentColor, historyColor, varianceGamma);\n' +
    '  outputColor = clippedColor;';
  const upscalePatched =
    '  float depthGuard = gDepthEdge * smoothstep(0.02, 0.25, camMotion);\n' +
    '  float ghostGuard = max(camMotion, depthGuard * 0.85);\n' +
    '  float effGamma = mix(varianceGamma, 0.68, ghostGuard);\n' +
    '  vec4 clippedColor = varianceClipping(colorBuffer, vUv, currentColor, historyColor, effGamma);\n' +
    '  outputColor = mix(clippedColor, currentColor, max(camMotion * 0.65, depthGuard * 0.55));';
  if (src.includes(upscaleAnchor)) {
    src = src.replace(upscaleAnchor, upscalePatched);
  }

  // temporalAntialiasing 폴백 경로: 회전 중에만 깊이 경계 temporalAlpha 상향
  const taaAnchor = 'mix(clippedColor, currentColor, temporalAlpha)';
  const taaPatched = 'mix(clippedColor, currentColor, mix(temporalAlpha, 0.85, max(camMotion, gDepthEdge * smoothstep(0.02, 0.25, camMotion) * 0.7)))';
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
