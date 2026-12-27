import { computeViewDepthGrid } from '../../utils/terrain/viewDepthGrid';
import type { SkyScene3DHandle } from '../SkyScene3D/SkyScene3DTypes';

/** 화면 격자의 실제 거리. 렌더러가 못 재면(WebGPU 화면) 눈 높이 아래 평평한 땅으로 봅니다. */
export function viewDepthOf(sky: SkyScene3DHandle | null, gridW: number, gridH: number, aspect: number, eyeH: number): Float32Array | null {
  const real = sky?.getViewDepthGrid?.(gridW, gridH);
  if (real) return real;
  const v = sky?.getRenderState?.()?.view;
  if (!v) return null;
  const tanV = Math.tan((v.fov * Math.PI) / 360);
  return computeViewDepthGrid({
    gridW, gridH, sample: null, eyeM: eyeH, eyeAbovePlaneM: eyeH,
    ray: (u, w) => ({ azDeg: v.az + (Math.atan((u * 2 - 1) * tanV * aspect) * 180) / Math.PI, elDeg: v.el + (Math.atan((1 - w * 2) * tanV) * 180) / Math.PI }),
  });
}
