// 렌더 시험 전용 — expo-three 의 Renderer 를 웹 WebGLRenderer 로.
import * as THREE from 'three';
export class Renderer extends THREE.WebGLRenderer {
  constructor(o: any) { super({ canvas: o.gl.canvas, context: o.gl, antialias: false, powerPreference: 'high-performance' }); }
}
export default { Renderer };
export async function loadTextureAsync(_o: any) {
  const t = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
  t.needsUpdate = true;
  return t;
}
