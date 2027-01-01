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

interface MultiDraw {
  multiDrawArraysWEBGL(mode: number, starts: Int32Array, startsAt: number, counts: Int32Array, countsAt: number, n: number): void;
  multiDrawElementsWEBGL(mode: number, counts: Int32Array, countsAt: number, type: number, offsets: Int32Array, offsetsAt: number, n: number): void;
}
let multi: { gl: unknown; ext: MultiDraw | null } | null = null;
let starts = new Int32Array(256), counts = new Int32Array(256);

/** 고른 구간을 한 번의 호출로(WEBGL_multi_draw — 브라우저). 없는 곳(expo-gl)은 구간마다 */
function drawRest(gl: WebGL2RenderingContext, ranges: readonly number[], indexed: boolean): void {
  const n = ranges.length / 2 - 1;
  if (n <= 0) return;
  if (multi?.gl !== gl) multi = { gl, ext: gl.getExtension('WEBGL_multi_draw') as MultiDraw | null };
  if (!multi.ext || n === 1) {
    for (let i = 2; i < ranges.length; i += 2) {
      if (indexed) gl.drawElements(gl.TRIANGLES, ranges[i + 1], gl.UNSIGNED_INT, ranges[i] * 4);
      else gl.drawArrays(gl.TRIANGLES, ranges[i], ranges[i + 1]);
    }
    return;
  }
  if (starts.length < n) { starts = new Int32Array(n * 2); counts = new Int32Array(n * 2); }
  for (let i = 0; i < n; i++) { starts[i] = ranges[2 * i + 2] * (indexed ? 4 : 1); counts[i] = ranges[2 * i + 3]; }
  if (indexed) multi.ext.multiDrawElementsWEBGL(gl.TRIANGLES, counts, 0, gl.UNSIGNED_INT, starts, 0, n);
  else multi.ext.multiDrawArraysWEBGL(gl.TRIANGLES, starts, 0, counts, 0, n);
}

/**
 * 그리기 직전에 `select` 가 [start, count, …] 구간을 고릅니다(색인이 있으면 색인 단위). 첫 구간은 three 가 그리고,
 * 나머지는 같은 프로그램 · 버퍼가 묶여 있는 채로 한꺼번에 이어 그립니다. 패스마다 그 패스의 카메라로 고르므로 회전에 늦지 않습니다.
 */
export function drawVisibleRanges(mesh: THREE.Mesh, select: (wedge: ViewWedge, out: number[]) => void): void {
  const ranges: number[] = [];
  mesh.onBeforeRender = (_renderer, _scene, camera, geometry) => {
    ranges.length = 0;
    select(cameraWedge(camera), ranges);
    geometry.drawRange.start = ranges[0] ?? 0;
    geometry.drawRange.count = ranges[1] ?? 0;
  };
  mesh.onAfterRender = (renderer, _scene, _camera, geometry) => drawRest(renderer.getContext() as WebGL2RenderingContext, ranges, geometry.index !== null);
}
