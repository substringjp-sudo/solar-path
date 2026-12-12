// 브릿지 미리보기 하네스용 expo-three 대체: 브라우저 WebGL 컨텍스트로 THREE.WebGLRenderer 를 만듭니다.
import * as THREE from 'three';
export function Renderer({ gl }) {
  const r = new THREE.WebGLRenderer({ canvas: gl.canvas, context: gl, antialias: false });
  r.setPixelRatio(1);
  return r;
}
export function loadTextureAsync({ asset }) {
  const url = typeof asset === 'string' ? asset : asset.default ?? asset;
  return new Promise((res, rej) => {
    const l = new THREE.TextureLoader(); l.setCrossOrigin('anonymous');
    l.load(url, (t) => { globalThis.__bridgeSatLoaded = (globalThis.__bridgeSatLoaded || 0) + 1; res(t); }, undefined, rej);
  });
}
