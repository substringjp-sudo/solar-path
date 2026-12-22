/**
 * staggeredShaderCompiler.ts — 여러 셰이더 프로그램의 첫 컴파일·링크(glLinkProgram)를
 * 한 프레임에 몰지 않고 프레임당 1개(또는 예산 내)로 분할해 GL 스레드 스터터를 방지합니다.
 *
 * 원칙:
 *  - 기능을 끄거나 품질을 낮추지 않습니다.
 *  - 이미 컴파일된 재질(renderer.properties.get(mat).currentProgram 존재 & version 일치)은 즉시 건너뜁니다.
 *  - 링크가 끝날 때까지 호출자는 이전 프레임 결과(또는 이전 텍스처)를 유지할 수 있습니다.
 *  - 링크 소요 시간과 프레임 분할 현황을 perfMark / glLinkStats 로 기록합니다.
 */
import type * as THREE from 'three';
import { perfMark } from './appPerf';
import { glLinkMark } from './glCallStats';

export interface StaggeredCompileTask {
  id: string;
  label: string;
  object: THREE.Object3D;
  camera: THREE.Camera;
  targetScene?: THREE.Scene;
  material?: THREE.Material;
  /** 실제 렌더 시 사용할 렌더 타깃(지정 시 해당 타깃의 colorSpace/format 에 맞춰 컴파일). */
  renderTarget?: THREE.WebGLRenderTarget | null;
  priority?: number;
}

export interface StaggeredStepResult {
  compiled: number;
  remaining: number;
  done: boolean;
  ms: number;
  compiledLabels: string[];
}

export interface StaggeredShaderCompiler {
  enqueue(task: StaggeredCompileTask): void;
  enqueueMany(tasks: readonly StaggeredCompileTask[]): void;
  step(renderer: THREE.WebGLRenderer, maxPerFrame?: number, budgetMs?: number): StaggeredStepResult;
  hasPending(): boolean;
  remainingCount(): number;
  clear(): void;
}

const nowMs = (): number => {
  const p = (globalThis as { performance?: { now?: () => number } }).performance;
  return p && typeof p.now === 'function' ? p.now() : Date.now();
};

/**
 * renderer 별로 마지막으로 precompile 된 material.version 을 기억합니다.
 * Three.js의 renderer.compile()은 materialProperties.currentProgram 을 채우지만
 * materialProperties.__version 은 첫 draw(setProgram)에서 갱신하므로, 중복 컴파일을 피하기 위해 함께 추적합니다.
 */
const precompiledVersions = new WeakMap<THREE.WebGLRenderer, WeakMap<THREE.Material, number>>();
const compilingVersions = new WeakMap<THREE.WebGLRenderer, WeakMap<THREE.Material, number>>();

function getRendererVerMap(
  store: WeakMap<THREE.WebGLRenderer, WeakMap<THREE.Material, number>>,
  renderer: THREE.WebGLRenderer,
): WeakMap<THREE.Material, number> {
  let m = store.get(renderer);
  if (!m) {
    m = new WeakMap<THREE.Material, number>();
    store.set(renderer, m);
  }
  return m;
}

/** 해당 renderer에서 material의 현재 버전이 이미 컴파일·링크되었는지 확인합니다. */
export function isMaterialCompiled(
  renderer: THREE.WebGLRenderer,
  material: THREE.Material | null | undefined,
): boolean {
  if (!material) return true;
  const tracked = precompiledVersions.get(renderer)?.get(material);
  if (tracked === material.version) return true;
  const props = (renderer as unknown as {
    properties?: { get(o: object): { currentProgram?: unknown; __version?: number } | undefined };
  }).properties?.get(material);
  if (!props?.currentProgram) return false;
  return props.__version === material.version;
}

/** 해당 renderer에서 material의 현재 버전이 비동기 컴파일(compileAsync) 진행 중인지 확인합니다. */
export function isMaterialCompiling(
  renderer: THREE.WebGLRenderer,
  material: THREE.Material | null | undefined,
): boolean {
  if (!material) return false;
  return compilingVersions.get(renderer)?.get(material) === material.version;
}

/** 단일 오브젝트/재질만 컴파일·링크합니다(이미 최신 버전이면 0 비용으로 건너뜀). */
export function compileSingleMaterial(
  renderer: THREE.WebGLRenderer,
  object: THREE.Object3D,
  camera: THREE.Camera,
  targetScene?: THREE.Scene,
  explicitMat?: THREE.Material,
  renderTarget?: THREE.WebGLRenderTarget | null,
): { compiled: boolean; ms: number } {
  const mat = explicitMat ?? ((object as unknown as { material?: THREE.Material }).material ?? null);
  if (mat && isMaterialCompiled(renderer, mat)) {
    return { compiled: false, ms: 0 };
  }
  const hasRtSwitch = renderTarget !== undefined && typeof renderer.getRenderTarget === 'function' && typeof renderer.setRenderTarget === 'function';
  const prevRt = hasRtSwitch ? renderer.getRenderTarget() : null;
  if (hasRtSwitch) renderer.setRenderTarget(renderTarget);
  const t0 = nowMs();
  try {
    // renderer.compile 은 visibility 를 강제하지 않고 object.traverse 로 재질을 준비합니다.
    if (typeof renderer.compile === 'function') {
      renderer.compile(object, camera, targetScene);
    }
  } finally {
    if (hasRtSwitch) renderer.setRenderTarget(prevRt);
  }
  const dt = nowMs() - t0;
  if (mat) {
    getRendererVerMap(precompiledVersions, renderer).set(mat, mat.version);
  }
  return { compiled: true, ms: dt };
}

/**
 * Three.js r164+ `renderer.compileAsync()` (KHR_parallel_shader_compile)로 단일 재질을 백그라운드 워커 스레드에서
 * 논블로킹 컴파일·링크합니다. 이미 컴파일 완료되었거나 진행 중이면 즉시 건너뜁니다.
 * `compileAsync` 미지원 환경에서는 동기 `compileSingleMaterial`로 폴백합니다.
 */
export function compileSingleMaterialAsync(
  renderer: THREE.WebGLRenderer,
  object: THREE.Object3D,
  camera: THREE.Camera,
  targetScene?: THREE.Scene,
  explicitMat?: THREE.Material,
  renderTarget?: THREE.WebGLRenderTarget | null,
  label?: string,
): { started: boolean; syncCompiled: boolean; ms: number } {
  const mat = explicitMat ?? ((object as unknown as { material?: THREE.Material }).material ?? null);
  if (mat && (isMaterialCompiled(renderer, mat) || isMaterialCompiling(renderer, mat))) {
    return { started: false, syncCompiled: false, ms: 0 };
  }
  const asyncFn = (renderer as unknown as {
    compileAsync?: (obj: THREE.Object3D, cam: THREE.Camera, tgt?: THREE.Scene) => Promise<THREE.Object3D>;
  }).compileAsync;
  if (typeof asyncFn !== 'function') {
    const sync = compileSingleMaterial(renderer, object, camera, targetScene, explicitMat, renderTarget);
    return { started: sync.compiled, syncCompiled: sync.compiled, ms: sync.ms };
  }
  const ver = mat ? mat.version : 0;
  if (mat) {
    getRendererVerMap(compilingVersions, renderer).set(mat, ver);
  }
  const hasRtSwitch = renderTarget !== undefined && typeof renderer.getRenderTarget === 'function' && typeof renderer.setRenderTarget === 'function';
  const prevRt = hasRtSwitch ? renderer.getRenderTarget() : null;
  if (hasRtSwitch) renderer.setRenderTarget(renderTarget);
  const t0 = nowMs();
  const isWeb = typeof window !== 'undefined' && typeof document !== 'undefined';
  if (isWeb && label) {
    console.warn(`[ForeScape WebGL Diag:compile-start] ${label}`);
  }
  let promise: Promise<THREE.Object3D>;
  try {
    promise = asyncFn.call(renderer, object, camera, targetScene);
  } catch (err) {
    if (hasRtSwitch) renderer.setRenderTarget(prevRt);
    if (mat) compilingVersions.get(renderer)?.delete(mat);
    if (isWeb && label) console.warn(`[ForeScape WebGL Diag:compile-throw] ${label}`, err);
    const sync = compileSingleMaterial(renderer, object, camera, targetScene, explicitMat, renderTarget);
    return { started: sync.compiled, syncCompiled: sync.compiled, ms: sync.ms };
  }
  if (hasRtSwitch) renderer.setRenderTarget(prevRt);
  const kickMs = nowMs() - t0;
  let settled = false;
  const finishMat = (reason: 'ok' | 'err' | 'timeout') => {
    if (settled) return;
    settled = true;
    const totalMs = Math.round(nowMs() - t0);
    if (isWeb && label) {
      console.warn(`[ForeScape WebGL Diag:compile-${reason}] ${label} ${totalMs}ms`);
    }
    if (mat) {
      if (compilingVersions.get(renderer)?.get(mat) === ver) {
        compilingVersions.get(renderer)?.delete(mat);
      }
      // 실패·타임아웃 시 무한 재시도로 로딩 90% 데드락에 빠지지 않도록 버전 완료 처리
      getRendererVerMap(precompiledVersions, renderer).set(mat, ver);
    }
  };
  const timeoutId = isWeb ? setTimeout(() => finishMat('timeout'), 8000) : null;
  promise.then(
    () => {
      if (timeoutId !== null) clearTimeout(timeoutId);
      finishMat('ok');
    },
    () => {
      if (timeoutId !== null) clearTimeout(timeoutId);
      finishMat('err');
    },
  );
  return { started: true, syncCompiled: false, ms: kickMs };
}

export function createStaggeredShaderCompiler(scopeLabel: string): StaggeredShaderCompiler {
  const isWeb = typeof window !== 'undefined' && typeof document !== 'undefined';
  const queue: StaggeredCompileTask[] = [];
  const inFlight: Array<{ task: StaggeredCompileTask; mat: THREE.Material | undefined }> = [];
  const queuedIds = new Set<string>();
  let totalCompiled = 0;
  let totalMs = 0;
  let maxSingleMs = 0;
  let framesUsed = 0;
  let startWallMs = 0;
  let reportedDone = false;

  const enqueue = (task: StaggeredCompileTask) => {
    if (queuedIds.has(task.id)) return;
    queuedIds.add(task.id);
    queue.push(task);
    queue.sort((a, b) => (a.priority ?? 50) - (b.priority ?? 50));
  };

  const enqueueMany = (tasks: readonly StaggeredCompileTask[]) => {
    for (let i = 0; i < tasks.length; i++) enqueue(tasks[i]);
  };

  const step = (
    renderer: THREE.WebGLRenderer,
    maxPerFrame = 1,
    budgetMs = 8,
  ): StaggeredStepResult => {
    const canAsync =
      isWeb &&
      typeof (renderer as unknown as { compileAsync?: unknown }).compileAsync === 'function';
    const cap = canAsync ? Math.max(1, Math.min(2, maxPerFrame)) : Math.max(1, maxPerFrame);
    let compiled = 0;
    let stepMs = 0;
    const compiledLabels: string[] = [];

    if (inFlight.length > 0) {
      for (let i = inFlight.length - 1; i >= 0; i--) {
        const entry = inFlight[i];
        if (!entry.mat || isMaterialCompiled(renderer, entry.mat) || !isMaterialCompiling(renderer, entry.mat)) {
          inFlight.splice(i, 1);
        }
      }
    }

    if (queue.length > 0 && startWallMs === 0) {
      startWallMs = nowMs();
    }

    if (canAsync) {
      const slots = Math.max(0, cap - inFlight.length);
      let dispatched = 0;
      while (queue.length > 0 && dispatched < slots) {
        const task = queue.shift()!;
        queuedIds.delete(task.id);
        const mat = task.material ?? ((task.object as unknown as { material?: THREE.Material }).material ?? undefined);
        if (mat && (isMaterialCompiled(renderer, mat) || isMaterialCompiling(renderer, mat))) {
          continue;
        }
        try {
          const res = compileSingleMaterialAsync(renderer, task.object, task.camera, task.targetScene, mat, task.renderTarget, task.label);
          if (res.started) {
            dispatched++;
            compiled++;
            stepMs += res.ms;
            totalCompiled++;
            totalMs += res.ms;
            if (res.ms > maxSingleMs) maxSingleMs = res.ms;
            compiledLabels.push(task.label);
            if (!res.syncCompiled && mat) {
              inFlight.push({ task, mat });
            }
          }
        } catch {
          // compileAsync 미지원·오류 시 렌더링 시점 기본 경로로 위임
        }
      }
    } else {
      while (queue.length > 0 && compiled < cap && (compiled === 0 || stepMs < budgetMs)) {
        const task = queue.shift()!;
        queuedIds.delete(task.id);
        const mat = task.material ?? ((task.object as unknown as { material?: THREE.Material }).material ?? undefined);
        if (mat && isMaterialCompiled(renderer, mat)) {
          continue;
        }
        try {
          const res = compileSingleMaterial(renderer, task.object, task.camera, task.targetScene, mat, task.renderTarget);
          if (res.compiled) {
            compiled++;
            stepMs += res.ms;
            totalCompiled++;
            totalMs += res.ms;
            if (res.ms > maxSingleMs) maxSingleMs = res.ms;
            compiledLabels.push(task.label);
          }
        } catch {
          // 테스트 목 렌더러 등 compile 미지원 환경에서는 렌더링 시점 기본 경로로 위임
        }
      }
    }

    if (compiled > 0) {
      framesUsed++;
      reportedDone = false;
    }

    const remaining = queue.length + inFlight.length;
    const done = remaining === 0;
    if (done && totalCompiled > 0 && !reportedDone) {
      reportedDone = true;
      const spanMs = startWallMs > 0 ? nowMs() - startWallMs : totalMs;
      perfMark(`분할셰이더완료:${scopeLabel}`, {
        개수: totalCompiled,
        프레임: framesUsed,
        동기합ms: Number(totalMs.toFixed(1)),
        최대단건ms: Number(maxSingleMs.toFixed(1)),
        구간ms: Math.round(spanMs),
      });
      glLinkMark(`분할완료:${scopeLabel}`, { 분할개수: totalCompiled, 분할프레임: framesUsed });
    }

    return { compiled, remaining, done, ms: stepMs, compiledLabels };
  };

  return {
    enqueue,
    enqueueMany,
    step,
    hasPending: () => queue.length > 0 || inFlight.length > 0,
    remainingCount: () => queue.length + inFlight.length,
    clear: () => {
      queue.length = 0;
      inFlight.length = 0;
      queuedIds.clear();
    },
  };
}
