/**
 * bridgeFrameRenderer.ts — 위성 브릿지 한 프레임 그리기: 조명 미리 굽기 + 저해상도 동적 렌더(이동 0.55× · 정지 0.75×) + 풀해상도 지터·샤프닝 블릿.
 *
 * 폰 GPU 발열 스로틀링 시 풀해상도(1.0×) 스파이크를 막기 위해 오프스크린 저해상도 타깃에 그린 뒤
 * 화면 크기 블릿 패스에서 미세 지터·그레인과 약한 샤프닝을 얹어 선명도와 성능을 함께 확보한다.
 */
import * as THREE from 'three';
import { LightBaker } from './satelliteLightBake';
import type { TerrainSlot } from './SatelliteBridgeSlotPool';

const MIN_SCALE = 0.5;
const MOVE_SCALE = 0.55;
const IDLE_SCALE = 0.75;
// 3× DPR 폰에서도 오프스크린 타깃이 논리 크기 ~1.75× / 1.2M px 를 넘지 않도록 상한.
const MAX_RT_DIM = 1480;
const MAX_RT_PIXELS = 1_200_000;
const SLOW_MS = 40;
const FAST_MS = 24;
const REFINE_MS = 280;

const BLIT_VERT = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy * 2.0, 0.0, 1.0); }';
const BLIT_FRAG = `
precision mediump float;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform float uSharp;
uniform float uGrainCell;
varying vec2 vUv;
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
void main() {
  vec3 c = texture2D(uTex, vUv).rgb;
  vec3 n = texture2D(uTex, vUv + vec2(0.0, uTexel.y)).rgb;
  vec3 s = texture2D(uTex, vUv - vec2(0.0, uTexel.y)).rgb;
  vec3 e = texture2D(uTex, vUv + vec2(uTexel.x, 0.0)).rgb;
  vec3 w = texture2D(uTex, vUv - vec2(uTexel.x, 0.0)).rgb;
  vec3 blur = (n + s + e + w) * 0.25;
  vec3 rgb = clamp(c + (c - blur) * uSharp, 0.0, 1.0);
  vec2 cell = floor(gl_FragCoord.xy / max(1.0, uGrainCell));
  float g = (hash12(cell) - 0.5) * 2.0;
  float luma = dot(rgb, vec3(0.299, 0.587, 0.114));
  float mask = smoothstep(0.02, 0.22, luma);
  rgb = clamp(rgb + g * 0.02 * mask, 0.0, 1.0);
  gl_FragColor = vec4(rgb, 1.0);
}
`;

export class BridgeFrameRenderer {
  private baker = new LightBaker();
  private rt: THREE.WebGLRenderTarget | null = null;
  private blitMat = new THREE.ShaderMaterial({
    vertexShader: BLIT_VERT,
    fragmentShader: BLIT_FRAG,
    uniforms: {
      uTex: { value: null },
      uTexel: { value: new THREE.Vector2(1 / 512, 1 / 512) },
      uSharp: { value: 0.22 },
      uGrainCell: { value: 2.0 },
    },
    depthTest: false,
    depthWrite: false,
  });
  private blitQuadGeo = new THREE.PlaneGeometry(1, 1);
  private blitScene = new THREE.Scene();
  private blitCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
  private scale = MOVE_SCALE;
  private effScale = MOVE_SCALE;
  private lastMs = 0;
  private emaMs = 20;
  private refineTimer: ReturnType<typeof setTimeout> | null = null;
  private refine = false;
  /** 다른 GL 층(지상 3D · 지구본)과 겹쳐 그리는 전환 구간에서 배율 상한 — 두 컨텍스트가 동시에 GPU 를 쓰는 동안 이쪽 비용을 줄인다. */
  public maxScale = 1;

  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly onNeedFrame: () => void, private readonly preBake?: (r: THREE.WebGLRenderer) => void) {
    const q = new THREE.Mesh(this.blitQuadGeo, this.blitMat);
    q.frustumCulled = false;
    this.blitScene.add(q);
  }

  /** 지금 렌더 배율(시험 · 계측용). */
  get renderScale(): number { return this.effScale; }

  render(bw: number, bh: number, baseScene: THREE.Scene, scene: THREE.Scene, camera: THREE.Camera, slots: TerrainSlot[]): void {
    const now = Date.now();
    const dt = now - this.lastMs;
    this.lastMs = now;
    const continuous = dt < 120 && !this.refine;
    if (continuous) {
      this.emaMs += (dt - this.emaMs) * 0.25;
      if (this.emaMs > SLOW_MS) this.scale = MIN_SCALE;
      else if (this.emaMs < FAST_MS) this.scale = MOVE_SCALE;
    }
    const targetCap = Math.min(this.maxScale, IDLE_SCALE);
    const rawS = Math.min(targetCap, this.refine ? IDLE_SCALE : (continuous ? this.scale : IDLE_SCALE));
    // 이산 버킷(0.5 / 0.55 / 0.75)으로 묶어 연속 프레임 중 WebGLRenderTarget 파괴·재할당을 막는다.
    const s = rawS >= 0.7 ? IDLE_SCALE : rawS >= 0.53 ? MOVE_SCALE : MIN_SCALE;
    const dimCap = MAX_RT_DIM / Math.max(1, bw, bh);
    const pxCap = Math.sqrt(MAX_RT_PIXELS / Math.max(1, bw * bh));
    const effScale = Math.min(s, dimCap, pxCap);
    this.effScale = effScale;
    const isRefining = this.refine;
    this.refine = false;

    this.baker.bakeIfNeeded(this.renderer, slots);
    this.preBake?.(this.renderer);
    this.renderer.setSize(bw, bh, false);

    const w = Math.max(1, Math.round(bw * effScale)), h = Math.max(1, Math.round(bh * effScale));
    if (!this.rt || this.rt.width !== w || this.rt.height !== h) {
      this.rt?.dispose();
      this.rt = new THREE.WebGLRenderTarget(w, h, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: true, stencilBuffer: false });
      this.rt.texture.generateMipmaps = false;
    }
    this.renderer.setRenderTarget(this.rt);
    this.drawScenes(baseScene, scene, camera);
    this.renderer.setRenderTarget(null);
    this.blitMat.uniforms.uTex.value = this.rt.texture;
    (this.blitMat.uniforms.uTexel.value as THREE.Vector2).set(1 / w, 1 / h);
    this.blitMat.uniforms.uSharp.value = s >= IDLE_SCALE - 1e-3 ? 0.22 : 0.14;
    this.renderer.render(this.blitScene, this.blitCam);

    // 이동 중 낮은 배율이었다면 손을 뗀 뒤 정지 배율(0.75×)로 한 번 다듬는다.
    if (!isRefining && s < targetCap - 1e-3) {
      if (this.refineTimer) clearTimeout(this.refineTimer);
      this.refineTimer = setTimeout(() => { this.refineTimer = null; this.refine = true; this.onNeedFrame(); }, REFINE_MS);
    }
  }

  private drawScenes(baseScene: THREE.Scene, scene: THREE.Scene, camera: THREE.Camera): void {
    this.renderer.clear();
    this.renderer.render(baseScene, camera);
    this.renderer.clearDepth();
    this.renderer.render(scene, camera);
  }

  dispose(): void {
    if (this.refineTimer) clearTimeout(this.refineTimer);
    this.rt?.dispose();
    this.blitQuadGeo.dispose();
    this.blitMat.dispose();
    this.baker.dispose();
  }
}
