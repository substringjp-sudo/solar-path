/**
 * bridgeFrameRenderer.ts — 위성 브릿지 한 프레임 그리기: 조명 미리 굽기 + 동적 해상도(2026-12-13).
 *
 * 폰 GPU 가 발열로 느려지면(2026-12-13 로그: GPU 342 MHz 스로틀 → Adreno GPU 행 → 앱 강제 종료) 고정 해상도는 한 프레임 비용이 그대로라
 * GPU 시간 초과로 이어진다. 연속으로 그리는 동안(손짓 · 크로스페이드) 프레임 간격을 재서 렌더 배율을 0.5~1.0 사이에서 조절하고,
 * 작은 렌더 타깃에 그린 뒤 화면으로 늘려 옮긴다. 손을 떼고 REFINE_MS 가 지나면 원래 해상도로 한 번 다시 그려 선명하게 만든다.
 */
import * as THREE from 'three';
import { LightBaker } from './satelliteLightBake';
import type { TerrainSlot } from './SatelliteBridgeSlotPool';

const MIN_SCALE = 0.5;
const SLOW_MS = 40;
const FAST_MS = 24;
const REFINE_MS = 300;

const BLIT_VERT = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy * 2.0, 0.0, 1.0); }';
const BLIT_FRAG = 'precision mediump float; uniform sampler2D uTex; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(uTex, vUv).rgb, 1.0); }';

export class BridgeFrameRenderer {
  private baker = new LightBaker();
  private rt: THREE.WebGLRenderTarget | null = null;
  private blitMat = new THREE.ShaderMaterial({ vertexShader: BLIT_VERT, fragmentShader: BLIT_FRAG, uniforms: { uTex: { value: null } }, depthTest: false, depthWrite: false });
  private blitScene = new THREE.Scene();
  private blitCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
  private scale = 1;
  private lastMs = 0;
  private emaMs = 16;
  private refineTimer: ReturnType<typeof setTimeout> | null = null;
  private refine = false;

  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly onNeedFrame: () => void) {
    const q = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.blitMat);
    q.frustumCulled = false;
    this.blitScene.add(q);
  }

  /** 지금 렌더 배율(시험 · 계측용). */
  get renderScale(): number { return this.scale; }

  render(bw: number, bh: number, baseScene: THREE.Scene, scene: THREE.Scene, camera: THREE.Camera, slots: TerrainSlot[]): void {
    const now = Date.now();
    const dt = now - this.lastMs;
    this.lastMs = now;
    const continuous = dt < 120 && !this.refine;
    if (continuous) {
      this.emaMs += (dt - this.emaMs) * 0.25;
      if (this.emaMs > SLOW_MS) this.scale = Math.max(MIN_SCALE, this.scale - 0.1);
      else if (this.emaMs < FAST_MS) this.scale = Math.min(1, this.scale + 0.05);
    }
    const s = this.refine ? 1 : this.scale;
    this.refine = false;

    this.baker.bakeIfNeeded(this.renderer, slots);
    this.renderer.setSize(bw, bh, false);
    if (s >= 0.999) {
      this.renderer.setRenderTarget(null);
      this.drawScenes(baseScene, scene, camera);
    } else {
      const w = Math.max(1, Math.round(bw * s)), h = Math.max(1, Math.round(bh * s));
      if (!this.rt || this.rt.width !== w || this.rt.height !== h) {
        this.rt?.dispose();
        this.rt = new THREE.WebGLRenderTarget(w, h, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: true, stencilBuffer: false });
        this.rt.texture.generateMipmaps = false;
      }
      this.renderer.setRenderTarget(this.rt);
      this.drawScenes(baseScene, scene, camera);
      this.renderer.setRenderTarget(null);
      this.blitMat.uniforms.uTex.value = this.rt.texture;
      this.renderer.render(this.blitScene, this.blitCam);
      // 손을 뗀 뒤 원래 해상도로 한 번 더(낮은 배율로 멈춰 흐려 보이지 않게)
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
    this.blitMat.dispose();
    this.baker.dispose();
  }
}
