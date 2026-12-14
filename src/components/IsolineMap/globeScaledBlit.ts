/**
 * globeScaledBlit.ts — 우주 지구본 저해상도(이동 0.55× · 정지 0.70×) 오프스크린 렌더 및 풀해상도 지터·샤프닝 블릿 도우미.
 */
import * as THREE from 'three';

export const GLOBE_LOD_RENDER_SCALE = 0.55;
export const GLOBE_IDLE_RENDER_SCALE = 0.70;

const BLIT_VERT = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy * 2.0, 0.0, 1.0); }';
const BLIT_FRAG = `
precision mediump float;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform float uSharp;
uniform float uGrain;
uniform float uGrainCell;
varying vec2 vUv;
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
void main() {
  vec4 c = texture2D(uTex, vUv);
  vec3 n = texture2D(uTex, vUv + vec2(0.0, uTexel.y)).rgb;
  vec3 s = texture2D(uTex, vUv - vec2(0.0, uTexel.y)).rgb;
  vec3 e = texture2D(uTex, vUv + vec2(uTexel.x, 0.0)).rgb;
  vec3 w = texture2D(uTex, vUv - vec2(uTexel.x, 0.0)).rgb;
  vec3 blur = (n + s + e + w) * 0.25;
  vec3 rgb = clamp(c.rgb + (c.rgb - blur) * uSharp, 0.0, 1.0);
  if (uGrain > 0.5) {
    vec2 cell = floor(gl_FragCoord.xy / max(1.0, uGrainCell));
    float g = (hash12(cell) - 0.5) * 2.0;
    float luma = dot(rgb, vec3(0.299, 0.587, 0.114));
    float mask = smoothstep(0.02, 0.22, luma) * c.a;
    rgb = clamp(rgb + g * 0.018 * mask, 0.0, 1.0);
  }
  gl_FragColor = vec4(rgb, c.a);
}
`;

export class GlobeScaledBlitter {
  private rt: THREE.WebGLRenderTarget | null = null;
  private quadGeo: THREE.PlaneGeometry | null = null;
  private mat: THREE.ShaderMaterial | null = null;
  private scene: THREE.Scene | null = null;
  private cam: THREE.OrthographicCamera | null = null;
  private active = false;

  /**
   * 오프스크린 저해상도 렌더 타깃을 바인딩하고 실제 렌더 배율(0.55 / 0.70 / 1.0)을 반환합니다.
   */
  begin(
    renderer: THREE.WebGLRenderer,
    bw: number,
    bh: number,
    isMoving: boolean,
    grainOn = true,
    grainCell = 2,
  ): number {
    this.active = bw > 64 && bh > 64;
    if (!this.active) {
      renderer.setRenderTarget(null);
      return 1;
    }
    const scale = isMoving ? GLOBE_LOD_RENDER_SCALE : GLOBE_IDLE_RENDER_SCALE;
    const w = Math.max(1, Math.round(bw * scale));
    const h = Math.max(1, Math.round(bh * scale));
    if (!this.rt || this.rt.width !== w || this.rt.height !== h) {
      this.rt?.dispose();
      this.rt = new THREE.WebGLRenderTarget(w, h, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: true,
        stencilBuffer: false,
      });
      this.rt.texture.generateMipmaps = false;
    }
    if (!this.mat) {
      this.quadGeo = new THREE.PlaneGeometry(1, 1);
      this.mat = new THREE.ShaderMaterial({
        vertexShader: BLIT_VERT,
        fragmentShader: BLIT_FRAG,
        uniforms: {
          uTex: { value: null },
          uTexel: { value: new THREE.Vector2(1 / w, 1 / h) },
          uSharp: { value: 0.22 },
          uGrain: { value: 1 },
          uGrainCell: { value: 2 },
        },
        depthTest: false,
        depthWrite: false,
      });
      this.scene = new THREE.Scene();
      this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
      const q = new THREE.Mesh(this.quadGeo, this.mat);
      q.frustumCulled = false;
      this.scene.add(q);
    }
    (this.mat.uniforms.uTexel.value as THREE.Vector2).set(1 / w, 1 / h);
    this.mat.uniforms.uSharp.value = isMoving ? 0.14 : 0.22;
    this.mat.uniforms.uGrain.value = grainOn ? 1 : 0;
    this.mat.uniforms.uGrainCell.value = Math.max(1, grainCell);
    renderer.setRenderTarget(this.rt);
    return scale;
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
    this.quadGeo?.dispose();
    this.quadGeo = null;
    this.mat?.dispose();
    this.mat = null;
    this.scene = null;
    this.cam = null;
  }
}
