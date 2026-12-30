/** viewCulling.ts — 큰 메시를 그 순간의 카메라에 걸치는 구간만 그립니다(칸 고르기는 `utils/terrain/viewCells.ts`). */
import * as THREE from 'three';

import { viewWedge, type ViewWedge } from '../../utils/terrain/viewCells';

const _r = new THREE.Vector3(), _u = new THREE.Vector3(), _f = new THREE.Vector3();

function cameraWedge(camera: THREE.Camera): ViewWedge {
  camera.matrixWorld.extractBasis(_r, _u, _f);
  _f.negate();
  const p = camera.projectionMatrix.elements;
  return viewWedge(_r.toArray(), _u.toArray(), _f.toArray(), (p[8] - 1) / p[0], (p[8] + 1) / p[0], (p[9] - 1) / p[5], (p[9] + 1) / p[5]);
}

/**
 * 그리기 직전에 `select` 가 [start, count, …] 구간을 고릅니다(색인이 있으면 색인 단위). 첫 구간은 three 가 그리고,
 * 나머지는 같은 프로그램 · 버퍼가 묶여 있는 채로 이어 그립니다. 패스마다 그 패스의 카메라로 고르므로 회전에 늦지 않습니다.
 */
export function drawVisibleRanges(mesh: THREE.Mesh, select: (wedge: ViewWedge, out: number[]) => void): void {
  const ranges: number[] = [];
  mesh.onBeforeRender = (_renderer, _scene, camera, geometry) => {
    ranges.length = 0;
    select(cameraWedge(camera), ranges);
    geometry.drawRange.start = ranges[0] ?? 0;
    geometry.drawRange.count = ranges[1] ?? 0;
  };
  mesh.onAfterRender = (renderer, _scene, _camera, geometry) => {
    const gl = renderer.getContext(), index = geometry.index;
    for (let i = 2; i < ranges.length; i += 2) {
      if (index) gl.drawElements(gl.TRIANGLES, ranges[i + 1], gl.UNSIGNED_INT, ranges[i] * 4);
      else gl.drawArrays(gl.TRIANGLES, ranges[i], ranges[i + 1]);
    }
  };
}
