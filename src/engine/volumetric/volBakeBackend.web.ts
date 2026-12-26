/**
 * volBakeBackend.web.ts — 브라우저 WebGL2 / Windows ANGLE(D3D11) 전용 볼륨 백엔드.
 *
 * - GPU 동기화: `requestAnimationFrame` + `gl.fenceSync` 비동기 폴링 및 적응형 슬라이스 축소
 * - 렌더링 파이프라인: `VolSurfacePass` + `VolWebComposer` 2-패스 분리(FXC 컴파일 폭주/TDR 회피)
 * - 셰이더 컴파일: `KHR_parallel_shader_compile` 기반 순차 비동기 컴파일 (`cap = 1`)
 * - 디스크 캐시 저장: PBO + fenceSync 비동기 읽기(화면을 멈추지 않음) → IndexedDB
 */
import type { Uniform, WebGLRenderer } from 'three';
import { glLinkMark } from '../../utils/perf/glCallStats';
import { perfMark } from '../../utils/perf/appPerf';
import {
  compileSingleMaterialAsync,
  isMaterialCompiled,
  isMaterialCompiling,
} from '../../utils/perf/staggeredShaderCompiler';
import { createVolSurfacePass } from './volSurfacePass';
import { createVolWebComposer } from './volWebComposer';
import { bindLayerForRead } from './volumetricBakeSave';
import type {
  PrecompileStepResult,
  VolBakeBackend,
  VolPassTarget,
  VolPipelineInput,
  VolPipelineResult,
} from './volBakeBackend.types';

const yieldGpuFrame = (): Promise<void> =>
  typeof requestAnimationFrame === 'function'
    ? new Promise<void>(r => {
        let done = false;
        const fin = () => { if (!done) { done = true; r(); } };
        requestAnimationFrame(fin);
        setTimeout(fin, 64);
      })
    : new Promise<void>(r => setTimeout(r, 16));

const waitWebGpuFence = async (gl: WebGL2RenderingContext | null | undefined): Promise<void> => {
  if (!gl || gl.isContextLost?.()) return;
  if (typeof gl.fenceSync !== 'function' || typeof gl.getSyncParameter !== 'function') {
    gl.flush?.();
    await yieldGpuFrame();
    return;
  }
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
  if (!sync) {
    await yieldGpuFrame();
    return;
  }
  try {
    const deadline = (typeof performance !== 'undefined' ? performance.now() : Date.now()) + 1800;
    while (true) {
      await yieldGpuFrame();
      if (gl.isContextLost?.()) return;
      const status = gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (status === gl.SIGNALED) return;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (now >= deadline) return;
    }
  } finally {
    try { gl.deleteSync(sync); } catch { /* ignore */ }
  }
};

export const webVolBakeBackend: VolBakeBackend = {
  name: 'web',
  saveDiskBakeCache: true,

  // 읽기 명령을 픽셀 버퍼(PBO)에 모두 걸어 두고, GPU 가 끝난 뒤 한 번에 가져옵니다. 동기 readPixels 는 장마다 GPU 를 기다려 화면이 멈춤.
  async readLayers(renderer: WebGLRenderer, reads): Promise<boolean> {
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const prev = renderer.getRenderTarget();
    const pbo = gl.createBuffer();
    try {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, reads.reduce((a, r) => a + r.out.byteLength, 0), gl.STREAM_READ);
      let off = 0;
      for (const r of reads) {
        if (!bindLayerForRead(renderer, gl, r)) return false;
        gl.readPixels(0, 0, r.width, r.height, gl.RGBA, r.glType, off);
        off += r.out.byteLength;
      }
      renderer.setRenderTarget(prev);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null); // 기다리는 동안 다른 readPixels 가 이 버퍼로 들어오지 않게
      await waitWebGpuFence(gl);
      if (gl.isContextLost()) return false;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
      off = 0;
      for (const r of reads) {
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, off, r.out);
        off += r.out.byteLength;
      }
      return true;
    } finally {
      renderer.setRenderTarget(prev);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.deleteBuffer(pbo);
    }
  },

  logDiag(stage: string): void {
    console.log(`[ForeScape WebGL Diag:vol-stage] ${stage}`);
  },

  isContextLost(gl): boolean {
    if (!gl || gl.isContextLost?.()) return true;
    return typeof gl.getContextAttributes === 'function' && !gl.getContextAttributes();
  },

  yieldGpuFrame,

  async prebakeProcedural3DSliced(renderer: WebGLRenderer, proc: unknown, layersPerSlice = 4): Promise<void> {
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
    await yieldGpuFrame();
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    try {
      let step = Math.max(1, layersPerSlice);
      let sinceFence = 0;
      let chunkStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
      for (let layer = 0; layer < p.size; layer++) {
        if (gl?.isContextLost?.()) {
          throw new Error('WebGL context lost during 3D cloud noise prebake');
        }
        p.material.uniforms.layer.value = layer / p.size;
        renderer.setRenderTarget(p.renderTarget as never, layer);
        renderer.render((p.scene ?? p.mesh) as never, p.camera as never);
        sinceFence++;
        const isLast = layer + 1 >= p.size;
        if (sinceFence >= step || isLast) {
          renderer.setRenderTarget(prevTarget);
          renderer.autoClear = prevAutoClear;
          await waitWebGpuFence(gl);
          const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - chunkStart;
          if (elapsed > 150 && step > 1) step = Math.max(1, step >> 1);
          chunkStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
          sinceFence = 0;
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
      renderer, aerial, width, height, composerBufType, customCloudTexture,
      lightingFlags, inlineToneOn, meterGainTex, meterGainOn,
      uToneChroma, uToneSunAlt,
    } = input;

    // 웹(Windows ANGLE/FXC) 전용 2-패스 분리: 지형·건물·바다·SSR·구름그림자 셰이딩을 독립 Pass 1(VolSurfacePass)로 실행하고
    // Pass 2(VolWebComposer)는 postprocessing EffectPass 래퍼 없이 직결 ShaderMaterial로 실행해 FXC 컴파일 폭주/TDR을 근본 제거합니다.
    const volSurfacePass = createVolSurfacePass(renderer, aerial, width, height, lightingFlags);
    const au = (aerial as unknown as { uniforms?: Map<string, Uniform> }).uniforms;
    if (au?.get('surfaceShadingTex')) au.get('surfaceShadingTex')!.value = volSurfacePass.texture;
    if (au?.get('surfaceLitTex')) au.get('surfaceLitTex')!.value = volSurfacePass.litTexture;
    if (au?.get('surfaceShadingOn')) au.get('surfaceShadingOn')!.value = 1;
    // 프리컴파일 시점부터 HAS_OVERLAY 매크로가 확정되도록 선연결(첫 프레임 재컴파일 방지)
    aerial.overlay = { map: customCloudTexture };

    const volWebComposer = createVolWebComposer(
      renderer,
      aerial,
      width,
      height,
      composerBufType,
      { inlineToneOn, meterGainTex, meterGainOn, uToneChroma, uToneSunAlt },
    );

    return {
      composer: null,
      mainEffectPass: null,
      tonePass: null,
      volSurfacePass,
      volWebComposer,
    };
  },

  precompileStep(renderer: WebGLRenderer, targets: VolPassTarget[]): PrecompileStepResult {
    // Windows ANGLE/FXC에서 대형 볼륨 셰이더 2개가 동시에 링크되지 않도록 1개씩 순차 비동기 컴파일합니다.
    const cap = 1;
    let activeCompiling = 0;
    for (let i = 0; i < targets.length; i++) {
      if (isMaterialCompiling(renderer, targets[i].material)) activeCompiling++;
    }
    const slots = Math.max(0, cap - activeCompiling);
    let started = 0;
    let syncCompiled = 0;
    for (let i = 0; i < targets.length && started < slots; i++) {
      const t = targets[i];
      if (isMaterialCompiled(renderer, t.material) || isMaterialCompiling(renderer, t.material)) continue;
      try {
        const res = compileSingleMaterialAsync(renderer, t.scene, t.camera, t.scene, t.material, undefined, t.label);
        if (res.started) {
          started++;
          if (res.syncCompiled) syncCompiled++;
          perfMark(`볼륨비동기링크:${t.label}`, { 킥ms: Number(res.ms.toFixed(1)) });
        }
      } catch { /* ignore mock renderer */ }
    }
    let remaining = 0;
    for (let i = 0; i < targets.length; i++) {
      const m = targets[i].material;
      if (!isMaterialCompiled(renderer, m) || isMaterialCompiling(renderer, m)) remaining++;
    }
    if (remaining === 0 && (started > 0 || syncCompiled > 0)) {
      glLinkMark('볼륨패스분할완료');
    }
    return { compiled: started, remaining, done: remaining === 0 };
  },
};

export const volBakeBackend: VolBakeBackend = webVolBakeBackend;
