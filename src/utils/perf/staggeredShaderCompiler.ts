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

function getRendererVerMap(renderer: THREE.WebGLRenderer): WeakMap<THREE.Material, number> {
  let m = precompiledVersions.get(renderer);
  if (!m) {
    m = new WeakMap<THREE.Material, number>();
    precompiledVersions.set(renderer, m);
  }
  return m;
}

/** 해당 renderer에서 material의 현재 버전이 이미 컴파일·링크되었는지 확인합니다. */
export function isMaterialCompiled(
  renderer: THREE.WebGLRenderer,
  material: THREE.Material | null | undefined,
): boolean {
  if (!material) return true;
  const props = (renderer as unknown as {
    properties?: { get(o: object): { currentProgram?: unknown; __version?: number } | undefined };
  }).properties?.get(material);
  if (!props?.currentProgram) return false;
  if (props.__version === material.version) return true;
  const tracked = precompiledVersions.get(renderer)?.get(material);
  return tracked === material.version;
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
    getRendererVerMap(renderer).set(mat, mat.version);
  }
  return { compiled: true, ms: dt };
}

export function createStaggeredShaderCompiler(scopeLabel: string): StaggeredShaderCompiler {
  const queue: StaggeredCompileTask[] = [];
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
    const cap = Math.max(1, maxPerFrame);
    let compiled = 0;
    let stepMs = 0;
    const compiledLabels: string[] = [];

    if (queue.length > 0 && startWallMs === 0) {
      startWallMs = nowMs();
    }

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

    if (compiled > 0) {
      framesUsed++;
      reportedDone = false;
    }

    const done = queue.length === 0;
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

    return { compiled, remaining: queue.length, done, ms: stepMs, compiledLabels };
  };

  return {
    enqueue,
    enqueueMany,
    step,
    hasPending: () => queue.length > 0,
    remainingCount: () => queue.length,
    clear: () => {
      queue.length = 0;
      queuedIds.clear();
    },
  };
}
