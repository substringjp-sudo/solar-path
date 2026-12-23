/**
 * volBakeBackend.native.ts — 네이티브(iOS/Android expo-gl) 전용 볼륨 백엔드.
 *
 * - GPU 동기화: `setTimeout(r, 16)` + `gl.flush()` (expo-gl에는 `fenceSync` 미지원/비권장)
 * - 컨텍스트 손실 판별: `getContextAttributes()` 미구현이므로 `isContextLost()`만 확인
 * - 렌더링 파이프라인: `EffectComposer` + `RenderPass` + `mainEffectPass` + `tonePass`
 * - 셰이더 컴파일: 프레임당 `maxPerFrame`개 동기 분할 링크
 * - 디스크 캐시 저장: 활성화 (재실행 시 3D 노이즈·LUT 굽기 생략)
 */
import type { WebGLRenderer } from 'three';
import { EffectComposer, EffectPass, RenderPass } from 'postprocessing';
import { glLinkMark } from '../../utils/perf/glCallStats';
import { perfMark } from '../../utils/perf/appPerf';
import { compileSingleMaterial, isMaterialCompiled } from '../../utils/perf/staggeredShaderCompiler';
import { createSyncLayerReader } from './volumetricBakeSave';
import type {
  PrecompileStepResult,
  VolBakeBackend,
  VolPassTarget,
  VolPipelineInput,
  VolPipelineResult,
} from './volBakeBackend.types';

const yieldGpuFrame = (): Promise<void> => new Promise<void>(r => setTimeout(r, 16));

export const nativeVolBakeBackend: VolBakeBackend = {
  name: 'native',
  saveDiskBakeCache: true,
  readLayers: createSyncLayerReader(() => nativeVolBakeBackend.yieldGpuFrame()),

  logDiag(): void {
    // 네이티브에서는 웹 전용 로딩 진단 로그를 출력하지 않습니다.
  },

  isContextLost(gl): boolean {
    return !gl || Boolean(gl.isContextLost?.());
  },

  yieldGpuFrame,

  async prebakeProcedural3DSliced(renderer: WebGLRenderer, proc: unknown, layersPerSlice = 16): Promise<void> {
    const p = proc as {
      size?: number;
      needsRender?: boolean;
      material?: { uniforms?: { layer?: { value: number } } };
      mesh?: unknown;
      scene?: unknown;
      renderTarget?: unknown;
      camera?: unknown;
    };
    if (
      !p || !p.needsRender || typeof p.size !== 'number' || !p.material?.uniforms?.layer ||
      (!p.scene && !p.mesh) || !p.renderTarget || !p.camera || typeof renderer.getRenderTarget !== 'function'
    ) {
      return;
    }
    p.needsRender = false;
    const gl = renderer.getContext?.() as WebGL2RenderingContext | undefined;
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    try {
      const step = Math.max(1, layersPerSlice);
      let sinceFlush = 0;
      for (let layer = 0; layer < p.size; layer++) {
        if (gl?.isContextLost?.()) {
          throw new Error('WebGL context lost during 3D cloud noise prebake');
        }
        p.material.uniforms.layer.value = layer / p.size;
        renderer.setRenderTarget(p.renderTarget as never, layer);
        renderer.render((p.scene ?? p.mesh) as never, p.camera as never);
        sinceFlush++;
        const isLast = layer + 1 >= p.size;
        if (sinceFlush >= step) {
          renderer.setRenderTarget(prevTarget);
          renderer.autoClear = prevAutoClear;
          gl?.flush?.();
          await yieldGpuFrame();
          sinceFlush = 0;
          if (!isLast) renderer.autoClear = false;
        }
      }
    } finally {
      renderer.setRenderTarget(prevTarget);
      renderer.autoClear = prevAutoClear;
    }
  },

  createPipeline(input: VolPipelineInput): VolPipelineResult {
    const {
      renderer, scene, camera, width, height, composerBufType,
      aerial, clouds, inlineToneMapping, toneMapping, volDiag, ckpt,
    } = input;

    const composer = new EffectComposer(renderer, { frameBufferType: composerBufType, multisampling: 0 });
    ckpt('합성기:EffectComposer 만든 뒤');
    composer.addPass(new RenderPass(scene, camera));
    ckpt('합성기:RenderPass 뒤');
    const mainEffectPass = new EffectPass(camera, aerial, inlineToneMapping as never);
    ckpt('합성기:EffectPass(구름·대기·인라인톤맵) 만든 뒤');
    // 진단: addPass 안의 단계별 시간(구름·대기 효과 initialize, 패스 updateMaterial)
    {
      const timed = (obj: any, name: string, label: string) => {
        const orig = obj[name];
        if (typeof orig !== 'function') return;
        obj[name] = function (...a: any[]) {
          const t = Date.now();
          try { return orig.apply(this, a); } finally { perfMark(`합성기:${label}`, { ms: Date.now() - t }); }
        };
      };
      timed(clouds, 'initialize', 'CloudsEffect.initialize');
      timed(aerial, 'initialize', 'AerialPerspectiveEffect.initialize');
      timed(mainEffectPass, 'updateMaterial', 'EffectPass.updateMaterial');
      timed((clouds as any).shadowPass, 'initialize', 'shadowPass.initialize');
      timed((clouds as any).cloudsPass, 'initialize', 'cloudsPass.initialize');
    }
    composer.addPass(mainEffectPass);
    ckpt('합성기:구름·대기 패스 추가 뒤');
    const tonePass = new EffectPass(camera, toneMapping as never);
    composer.addPass(tonePass);
    // 진단 전용: 패스마다 1픽셀 readPixels 로 GPU 완료 대기를 재면 초기 10프레임이 크게 멈추므로(최대 ~138ms/프레임)
    // 평소에는 끄고 `globalThis.__volDiagGpu = true` 일 때만 활성화합니다.
    if (volDiag.on) {
      const diagBuf = new Uint8Array(4);
      const wrapSync = (obj: any, name: string, label: string) => {
        const orig = obj?.[name];
        if (typeof orig !== 'function') return;
        obj[name] = function (...a: any[]) {
          if (!volDiag.on) return orig.apply(this, a);
          const t0 = performance.now();
          const r = orig.apply(this, a);
          const t1 = performance.now();
          try { const g = renderer.getContext() as WebGL2RenderingContext; g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, diagBuf); } catch { /* 무시 */ }
          const t2 = performance.now();
          volDiag.acc[`${label}:제출`] = (volDiag.acc[`${label}:제출`] ?? 0) + (t1 - t0);
          volDiag.acc[`${label}:GPU대기`] = (volDiag.acc[`${label}:GPU대기`] ?? 0) + (t2 - t1);
          return r;
        };
      };
      (composer as any).passes.forEach((p: any, i: number) => wrapSync(p, 'render', `패스${i}(${p.constructor?.name ?? '?'})`));
      wrapSync((clouds as any).shadowPass, 'render', '구름그림자');
      wrapSync((clouds as any).cloudsPass, 'render', '구름본체');
    }
    ckpt('합성기:톤맵 패스 뒤');
    composer.setSize(width, height);

    return {
      composer,
      mainEffectPass,
      tonePass,
      volSurfacePass: null,
      volWebComposer: null,
    };
  },

  precompileStep(renderer: WebGLRenderer, targets: VolPassTarget[], maxPerFrame = 1): PrecompileStepResult {
    const pending = targets.filter(t => !isMaterialCompiled(renderer, t.material));
    const cap = Math.max(1, maxPerFrame);
    let compiled = 0;
    for (let i = 0; i < pending.length && compiled < cap; i++) {
      const t = pending[i];
      try {
        const res = compileSingleMaterial(renderer, t.scene, t.camera, t.scene, t.material);
        if (res.compiled) {
          compiled++;
          perfMark(`볼륨분할링크:${t.label}`, { 동기ms: Number(res.ms.toFixed(1)), 남음: pending.length - compiled });
        }
      } catch { /* ignore mock renderer */ }
    }
    const remaining = Math.max(0, pending.length - compiled);
    if (compiled > 0 && remaining === 0) {
      glLinkMark('볼륨패스분할완료');
    }
    return { compiled, remaining, done: remaining === 0 };
  },
};

export const volBakeBackend: VolBakeBackend = nativeVolBakeBackend;
