/**
 * globeScaledBlit.ts — 우주 지구본 회전·줌 중 동적 해상도(0.6×) 오프스크린 렌더 및 블릿 도우미.
 */
import * as THREE from 'three';

export const GLOBE_LOD_RENDER_SCALE = 0.6;
const BLIT_VERT = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy * 2.0, 0.0, 1.0); }';
const BLIT_FRAG = 'precision mediump float; uniform sampler2D uTex; varying vec2 vUv; void main() { gl_FragColor = texture2D(uTex, vUv); }';

export class GlobeScaledBlitter {
  private rt: THREE.WebGLRenderTarget | null = null;
  private mat: THREE.ShaderMaterial | null = null;
  private scene: THREE.Scene | null = null;
  private cam: THREE.OrthographicCamera | null = null;
  private active = false;

  begin(renderer: THREE.WebGLRenderer, bw: number, bh: number, scaled: boolean): boolean {
    this.active = scaled && bw > 64 && bh > 64;
    if (!this.active) { renderer.setRenderTarget(null); return false; }
    const w = Math.max(1, Math.round(bw * GLOBE_LOD_RENDER_SCALE));
    const h = Math.max(1, Math.round(bh * GLOBE_LOD_RENDER_SCALE));
    if (!this.rt || this.rt.width !== w || this.rt.height !== h) {
      this.rt?.dispose();
      this.rt = new THREE.WebGLRenderTarget(w, h, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: true, stencilBuffer: false });
      this.rt.texture.generateMipmaps = false;
    }
    if (!this.mat) {
      this.mat = new THREE.ShaderMaterial({ vertexShader: BLIT_VERT, fragmentShader: BLIT_FRAG, uniforms: { uTex: { value: null } }, depthTest: false, depthWrite: false });
      this.scene = new THREE.Scene();
      this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
      const q = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.mat);
      q.frustumCulled = false;
      this.scene.add(q);
    }
    renderer.setRenderTarget(this.rt);
    return true;
  }

  end(renderer: THREE.WebGLRenderer): void {
    if (!this.active || !this.rt || !this.mat || !this.scene || !this.cam) return;
    renderer.setRenderTarget(null);
    renderer.clear(true, false, false);
    this.mat.uniforms.uTex.value = this.rt.texture;
    renderer.render(this.scene, this.cam);
  }

  dispose(): void {
    this.rt?.dispose();
    this.rt = null;
    this.mat?.dispose();
    this.mat = null;
    this.scene = null;
    this.cam = null;
  }
}
