import * as THREE from 'three';
export class Renderer {}
// 하네스: asset 은 esbuild file 로더가 준 URL.
export function loadTextureAsync({ asset }) {
  return new Promise((res, rej) => new THREE.TextureLoader().load(typeof asset === 'string' ? asset : asset.default ?? asset, res, undefined, rej));
}
