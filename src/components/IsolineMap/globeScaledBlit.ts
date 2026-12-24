/**
 * globeScaledBlit.ts — 우주 지구본 저해상도(이동 0.55× · 정지 0.70×) 오프스크린 렌더 및 풀해상도 지터·샤프닝·크로스페이드 블릿 도우미.
 */
import * as THREE from 'three';

export const GLOBE_LOD_RENDER_SCALE = 0.55;
export const GLOBE_IDLE_RENDER_SCALE = 0.70;
// 3× DPR 폰에서도 오프스크린 타깃이 논리 크기 ~1.75× / 1.2M px 를 넘지 않도록 상한.
const MAX_RT_DIM = 1480;
const MAX_RT_PIXELS = 1_200_000;

const BLIT_VERT = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy * 2.0, 0.0, 1.0); }';
const BLIT_FRAG = `
precision mediump float;
uniform sampler2D uTex;
uniform sampler2D uPrevTex;
uniform vec2 uTexel;
uniform float uSharp;
uniform float uGrain;
uniform float uGrainCell;
uniform float uMix;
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
  float alpha = c.a;
  if (uMix < 0.999) {
    vec4 prev = texture2D(uPrevTex, vUv);
    float t = clamp(uMix, 0.0, 1.0);
    rgb = mix(prev.rgb, rgb, t);
    alpha = mix(prev.a, alpha, t);
  }
  if (uGrain > 0.5) {
    vec2 cell = floor(gl_FragCoord.xy / max(1.0, uGrainCell));
    float g = (hash12(cell) - 0.5) * 2.0;
    float luma = dot(rgb, vec3(0.299, 0.587, 0.114));
    float mask = smoothstep(0.02, 0.22, luma) * alpha;
    rgb = clamp(rgb + g * 0.018 * mask, 0.0, 1.0);
  }
  gl_FragColor = vec4(rgb, alpha);
}
`;

export class GlobeScaledBlitter {
  private rt: THREE.WebGLRenderTarget | null = null;
  private prevRt: THREE.WebGLRenderTarget | null = null;
  private hasPrev = false;
  private quadGeo: THREE.PlaneGeometry | null = null;
  private mat: THREE.ShaderMaterial | null = null;
  private scene: THREE.Scene | null = null;
  private cam: THREE.OrthographicCamera | null = null;
  private active = false;

  isActive(): boolean {
    return this.active;
  }

  /**
   * 직전 이동(저LOD) 프레임을 prevRt로 보존해 정지 전환 시 2-텍스처 크로스페이드에 사용합니다.
   */
  capturePrev(): void {
    if (!this.active || !this.rt) return;
    const tmp = this.prevRt;
    this.prevRt = this.rt;
    this.rt = tmp;
    this.hasPrev = true;
  }

  clearPrev(): void {
    this.hasPrev = false;
  }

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
      this.hasPrev = false;
      renderer.setRenderTarget(null);
      return 1;
    }
    const scale = isMoving ? GLOBE_LOD_RENDER_SCALE : GLOBE_IDLE_RENDER_SCALE;
    const dimCap = MAX_RT_DIM / Math.max(1, bw, bh);
    const pxCap = Math.sqrt(MAX_RT_PIXELS / Math.max(1, bw * bh));
    const effScale = Math.min(scale, dimCap, pxCap);
    const w = Math.max(1, Math.round(bw * effScale));
    const h = Math.max(1, Math.round(bh * effScale));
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
          uPrevTex: { value: null },
          uTexel: { value: new THREE.Vector2(1 / w, 1 / h) },
          uSharp: { value: 0.22 },
          uGrain: { value: 1 },
          uGrainCell: { value: 2 },
          uMix: { value: 1 },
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
    return effScale;
  }

  end(renderer: THREE.WebGLRenderer, mixT = 1): void {
    if (!this.active || !this.rt || !this.mat || !this.scene || !this.cam) return;
    const usePrev = this.hasPrev && this.prevRt !== null;
    const effectiveMix = usePrev ? Math.max(0, Math.min(1, mixT)) : 1;
    renderer.setRenderTarget(null);
    renderer.clear(true, false, false);
    this.mat.uniforms.uTex.value = this.rt.texture;
    this.mat.uniforms.uPrevTex.value = usePrev ? this.prevRt!.texture : this.rt.texture;
    this.mat.uniforms.uMix.value = effectiveMix;
    renderer.render(this.scene, this.cam);
  }

  /**
   * 이미 구워둔 정지 풀품질 RT(rt)와 직전 이동 RT(prevRt)만 2-텍스처 블릿으로 혼합합니다.
   * EARTH_FRAG를 재실행하지 않으므로 60fps 페이드가 가능합니다.
   */
  blitCrossfade(renderer: THREE.WebGLRenderer, mixT: number): boolean {
    if (!this.active || !this.rt || !this.hasPrev || !this.prevRt || !this.mat || !this.scene || !this.cam) {
      return false;
    }
    this.end(renderer, mixT);
    return true;
  }

  dispose(): void {
    this.rt?.dispose();
    this.rt = null;
    this.prevRt?.dispose();
    this.prevRt = null;
    this.hasPrev = false;
    this.active = false;
    this.quadGeo?.dispose();
    this.quadGeo = null;
    this.mat?.dispose();
    this.mat = null;
    this.scene = null;
    this.cam = null;
  }
}
