/**
 * cameraPerfTrace.ts — 카메라 이동(회전·줌·조이스틱 보행·고도 변경·천체 추적) 시
 * 프레임별 연산 단계 소요 시간(ms)과 버벅임(Spike) 원인을 정밀 계측·로그 출력하는 분석 모듈.
 *
 * 계측 구간:
 *  - dtMs        : 이전 프레임 완료 ~ 이번 프레임 완료 간격 (체감 프레임 타임)
 *  - jsGapMs     : 이전 프레임 animate() 종료 ~ 이번 프레임 animate() 진입 사이 공백
 *                  (React 리렌더, PanResponder 이벤트, 브릿지, GPU 백프레셔 대기)
 *  - updateScene : 태양/달 위치, 대기 파라미터, 지면/도시광 유니폼, 별/행성/궤적, 구름 그림자 맵 갱신
 *  - pose        : 카메라 행렬(lookAt/viewOffset) 및 지형·건물·바다 눈 오프셋(3D 가로등 재구성 포함)
 *  - bake        : 지형 해 방위 능선(1x1) · 산 그림자 맵(256x256) · 하늘 보임(AO) FBO 굽기
 *  - terrainMRT  : SceneComposer.prepareTerrainDistance (원해상도 지형·건물·바다 MRT×3 렌더)
 *  - volSync     : 볼륨 하늘 인터랙션 전환(setInteracting), 연속 장면 보간, setDate, setView, 해상도 조절
 *  - volRender   : 볼륨 구름·대기·톤매핑 FBO 렌더 (vol.renderToTexture)
 *  - composer    : 하늘·천체·구름 마스크·지형 깊이·야간 창문·가로등·전경 합성 (composer.render)
 *  - glFlush     : gl.endFrameEXP() 네이티브 GL 커맨드 버퍼 제출
 *  - labels      : 3D 천체·타깃 2D 화면 라벨 투영 및 React state 갱신
 */

export interface CameraFrameSample {
  seq: number;
  ts: number;
  dtMs: number;
  jsGapMs: number;
  cpuTotalMs: number;
  updateSceneMs: number;
  updateSub?: {
    solarAtmMs: number;
    uniformsMs: number;
    starsPathsMs: number;
    cloudsMs: number;
  };
  poseMs: number;
  bakeMs: number;
  terrainMrtMs: number;
  volSyncMs: number;
  volRenderMs: number;
  composerMs: number;
  glFlushMs: number;
  labelsMs: number;
  /** 카메라 상태 */
  az: number;
  el: number;
  fov: number;
  altM: number;
  resScale: number;
  /** 이번 프레임에 발생한 특이 이벤트 플래그 */
  flags: string[];
}

export interface StageStat {
  avg: number;
  p95: number;
  max: number;
}

export interface CameraSessionSummary {
  sessionId: number;
  frames: number;
  durationMs: number;
  avgFps: number;
  low1Fps: number;
  spikes33: number;
  spikes50: number;
  stages: {
    dt: StageStat;
    jsGap: StageStat;
    cpuTotal: StageStat;
    updateScene: StageStat;
    pose: StageStat;
    bake: StageStat;
    terrainMrt: StageStat;
    volSync: StageStat;
    volRender: StageStat;
    composer: StageStat;
    glFlush: StageStat;
    labels: StageStat;
    /** 씬갱신 안쪽(updateSub, 그 프레임에 씬갱신이 돈 경우만): 대기·해달 · 유니폼 · 별·궤적 · 구름. */
    updAtm: StageStat;
    updUni: StageStat;
    updStar: StageStat;
    updCld: StageStat;
  };
  counts: {
    terrainMrtRendered: number;
    terrainMrtCached: number;
    updateSceneRuns: number;
    ridgeBakes: number;
    shadeMapBakes: number;
    ambBakes: number;
    lamp3DRebuilds: number;
    reactAzElSyncs: number;
    reactFovZoomSyncs: number;
    reactLabelSyncs: number;
    volContUpdates: number;
    volDateSyncs: number;
    resScaleChanges: number;
    interactToggles: number;
  };
  worstFrames: CameraFrameSample[];
}

const MAX_LOG_LINES = 80;
const SESSION_IDLE_TIMEOUT_MS = 480;
const SPIKE_DT_MS = 33.5;
const SPIKE_CPU_MS = 18.0;

const IS_DEV = (typeof __DEV__ !== 'undefined' && __DEV__) || (typeof process !== 'undefined' && process.env.EXPO_PUBLIC_DEV_PANEL === '1'); // 후자: 기기 성능 확인용 릴리스(devPanelFlag.ts)

let enabled = IS_DEV;
let sessionIdCounter = 0;
let frameSeq = 0;

let activeSamples: CameraFrameSample[] = [];
let activeStartMs = 0;
let lastMotionMs = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

let pendingFlags = new Set<string>();
let lastCommittedRenderStartMs = 0;

const activeCounts: CameraSessionSummary['counts'] = {
  terrainMrtRendered: 0,
  terrainMrtCached: 0,
  updateSceneRuns: 0,
  ridgeBakes: 0,
  shadeMapBakes: 0,
  ambBakes: 0,
  lamp3DRebuilds: 0,
  reactAzElSyncs: 0,
  reactFovZoomSyncs: 0,
  reactLabelSyncs: 0,
  volContUpdates: 0,
  volDateSyncs: 0,
  resScaleChanges: 0,
  interactToggles: 0,
};

let lastSummary: CameraSessionSummary | null = null;
let recentLogs: string[] = [];
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      /* ignore listener errors */
    }
  });
}

function pushLogLine(line: string, toConsole = true) {
  if (toConsole && typeof __DEV__ !== 'undefined' && __DEV__) {
    console.log(line);
  }
  recentLogs.push(line);
  if (recentLogs.length > MAX_LOG_LINES) {
    recentLogs = recentLogs.slice(recentLogs.length - MAX_LOG_LINES);
  }
}

function resetActiveCounts() {
  activeCounts.terrainMrtRendered = 0;
  activeCounts.terrainMrtCached = 0;
  activeCounts.updateSceneRuns = 0;
  activeCounts.ridgeBakes = 0;
  activeCounts.shadeMapBakes = 0;
  activeCounts.ambBakes = 0;
  activeCounts.lamp3DRebuilds = 0;
  activeCounts.reactAzElSyncs = 0;
  activeCounts.reactFovZoomSyncs = 0;
  activeCounts.reactLabelSyncs = 0;
  activeCounts.volContUpdates = 0;
  activeCounts.volDateSyncs = 0;
  activeCounts.resScaleChanges = 0;
  activeCounts.interactToggles = 0;
}

function calcStat(values: number[]): StageStat {
  if (values.length === 0) return { avg: 0, p95: 0, max: 0 };
  let sum = 0;
  let max = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    sum += v;
    if (v > max) max = v;
  }
  const sorted = values.slice().sort((a, b) => a - b);
  const p95Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
  return {
    avg: sum / values.length,
    p95: sorted[p95Idx],
    max,
  };
}

function formatFrameLine(prefix: string, s: CameraFrameSample): string {
  const updSub = s.updateSub
    ? `(atm=${s.updateSub.solarAtmMs.toFixed(1)} uni=${s.updateSub.uniformsMs.toFixed(1)} star=${s.updateSub.starsPathsMs.toFixed(1)} cld=${s.updateSub.cloudsMs.toFixed(1)})`
    : '';
  const flagStr = s.flags.length > 0 ? s.flags.join(',') : 'none';
  return (
    `${prefix} #${s.seq} dt=${s.dtMs.toFixed(1)}ms (gap=${s.jsGapMs.toFixed(1)} cpu=${s.cpuTotalMs.toFixed(1)}) | ` +
    `upd=${s.updateSceneMs.toFixed(1)}${updSub} pose=${s.poseMs.toFixed(1)} bake=${s.bakeMs.toFixed(1)} ` +
    `terMRT=${s.terrainMrtMs.toFixed(1)} volSync=${s.volSyncMs.toFixed(1)} volTex=${s.volRenderMs.toFixed(1)} ` +
    `comp=${s.composerMs.toFixed(1)} flush=${s.glFlushMs.toFixed(1)} lbl=${s.labelsMs.toFixed(1)} | ` +
    `flags=[${flagStr}] | az=${s.az.toFixed(1)}° el=${s.el.toFixed(1)}° fov=${s.fov.toFixed(1)}° alt=${s.altM.toFixed(1)}m res=${s.resScale.toFixed(2)}`
  );
}

function buildSummary(samples: CameraFrameSample[]): CameraSessionSummary {
  const n = samples.length;
  const dur = n > 1 ? Math.max(1, samples[n - 1].ts - samples[0].ts + samples[0].dtMs) : (samples[0]?.dtMs ?? 16.7);
  const dtStat = calcStat(samples.map((s) => s.dtMs));
  const avgFps = dtStat.avg > 0 ? 1000 / dtStat.avg : 0;
  const low1Fps = dtStat.p95 > 0 ? 1000 / dtStat.p95 : 0;
  let spikes33 = 0;
  let spikes50 = 0;
  for (let i = 0; i < n; i++) {
    if (samples[i].dtMs >= 33.5) spikes33++;
    if (samples[i].dtMs >= 50.0) spikes50++;
  }
  const worstFrames = samples
    .slice()
    .sort((a, b) => b.dtMs - a.dtMs || b.cpuTotalMs - a.cpuTotalMs)
    .slice(0, 5);

  return {
    sessionId: sessionIdCounter,
    frames: n,
    durationMs: dur,
    avgFps,
    low1Fps,
    spikes33,
    spikes50,
    stages: {
      dt: dtStat,
      jsGap: calcStat(samples.map((s) => s.jsGapMs)),
      cpuTotal: calcStat(samples.map((s) => s.cpuTotalMs)),
      updateScene: calcStat(samples.map((s) => s.updateSceneMs)),
      pose: calcStat(samples.map((s) => s.poseMs)),
      bake: calcStat(samples.map((s) => s.bakeMs)),
      terrainMrt: calcStat(samples.map((s) => s.terrainMrtMs)),
      volSync: calcStat(samples.map((s) => s.volSyncMs)),
      volRender: calcStat(samples.map((s) => s.volRenderMs)),
      composer: calcStat(samples.map((s) => s.composerMs)),
      glFlush: calcStat(samples.map((s) => s.glFlushMs)),
      labels: calcStat(samples.map((s) => s.labelsMs)),
      updAtm: calcStat(samples.filter((s) => s.updateSub).map((s) => s.updateSub!.solarAtmMs)),
      updUni: calcStat(samples.filter((s) => s.updateSub).map((s) => s.updateSub!.uniformsMs)),
      updStar: calcStat(samples.filter((s) => s.updateSub).map((s) => s.updateSub!.starsPathsMs)),
      updCld: calcStat(samples.filter((s) => s.updateSub).map((s) => s.updateSub!.cloudsMs)),
    },
    counts: { ...activeCounts },
    worstFrames,
  };
}

export function flushCameraSession(reason = 'idle'): void {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  if (activeSamples.length === 0) return;

  const sum = buildSummary(activeSamples);
  lastSummary = sum;
  const st = sum.stages;
  const c = sum.counts;

  const summaryHeader =
    `[CamPerf][SUMMARY #${sum.sessionId} (${reason})] ${sum.frames}f / ${(sum.durationMs / 1000).toFixed(2)}s | ` +
    `avg=${sum.avgFps.toFixed(1)}fps(${st.dt.avg.toFixed(1)}ms) p95=${sum.low1Fps.toFixed(1)}fps(${st.dt.p95.toFixed(1)}ms) max=${st.dt.max.toFixed(1)}ms | ` +
    `spikes(>33ms)=${sum.spikes33} (>50ms)=${sum.spikes50}`;
  const stageBreakdown =
    `[CamPerf][STAGES avg/p95/max ms] ` +
    `gap=${st.jsGap.avg.toFixed(1)}/${st.jsGap.p95.toFixed(1)}/${st.jsGap.max.toFixed(1)} | ` +
    `cpu=${st.cpuTotal.avg.toFixed(1)}/${st.cpuTotal.p95.toFixed(1)}/${st.cpuTotal.max.toFixed(1)} | ` +
    `terMRT=${st.terrainMrt.avg.toFixed(1)}/${st.terrainMrt.p95.toFixed(1)}/${st.terrainMrt.max.toFixed(1)} | ` +
    `volTex=${st.volRender.avg.toFixed(1)}/${st.volRender.p95.toFixed(1)}/${st.volRender.max.toFixed(1)} | ` +
    `comp=${st.composer.avg.toFixed(1)}/${st.composer.p95.toFixed(1)}/${st.composer.max.toFixed(1)} | ` +
    `upd=${st.updateScene.avg.toFixed(1)}/${st.updateScene.p95.toFixed(1)}/${st.updateScene.max.toFixed(1)} | ` +
    `bake=${st.bake.avg.toFixed(1)}/${st.bake.p95.toFixed(1)}/${st.bake.max.toFixed(1)} | ` +
    `volSync=${st.volSync.avg.toFixed(1)}/${st.volSync.p95.toFixed(1)}/${st.volSync.max.toFixed(1)} | ` +
    `flush=${st.glFlush.avg.toFixed(1)}/${st.glFlush.p95.toFixed(1)}/${st.glFlush.max.toFixed(1)} | ` +
    `lbl=${st.labels.avg.toFixed(1)}/${st.labels.p95.toFixed(1)}/${st.labels.max.toFixed(1)}`;
  const countLine =
    `[CamPerf][COUNTS] terMRT(draw=${c.terrainMrtRendered},hit=${c.terrainMrtCached}) ` +
    `updScene=${c.updateSceneRuns} bake(ridge=${c.ridgeBakes},shade=${c.shadeMapBakes},amb=${c.ambBakes}) ` +
    `lamp3D=${c.lamp3DRebuilds} react(azEl=${c.reactAzElSyncs},zoom=${c.reactFovZoomSyncs},lbl=${c.reactLabelSyncs}) ` +
    `vol(cont=${c.volContUpdates},date=${c.volDateSyncs},res=${c.resScaleChanges},interact=${c.interactToggles})`;

  pushLogLine(summaryHeader);
  pushLogLine(stageBreakdown);
  pushLogLine(countLine);
  if (sum.worstFrames.length > 0) {
    pushLogLine(formatFrameLine('[CamPerf][WORST-1]', sum.worstFrames[0]));
  }

  activeSamples = [];
  resetActiveCounts();
  notify();
}

/** 카메라 이동 이벤트나 부수효과(React state 동기화, FBO 베이킹 등)를 현재 프레임 플래그에 기록합니다. */
export function markCameraEvent(
  flag:
    | 'drag'
    | 'pinch'
    | 'eyeMove'
    | 'eyeHeight'
    | 'tele'
    | 'track'
    | 'setView'
    | 'reactAzEl'
    | 'reactZoom'
    | 'reactLabel'
    | 'ridgeBake'
    | 'shadeBake'
    | 'bldShadeBake'
    | 'ambBake'
    | 'weatherBake'
    | 'lamp3DRebuild'
    | 'volCont'
    | 'volDate'
    | 'resScaleChange'
    | 'interactOn'
    | 'interactOff'
    | 'reactRender'
    | 'volCompile'
    | 'volTexAlloc'
    | 'timeSlide'
    | 'cldRebuild'
    | 'gpuGuard',
  detail?: string,
): void {
  if (!enabled) return;
  const label = detail ? `${flag}:${detail}` : flag;
  pendingFlags.add(label);

  if (flag === 'ridgeBake') activeCounts.ridgeBakes++;
  else if (flag === 'shadeBake') activeCounts.shadeMapBakes++;
  else if (flag === 'ambBake') activeCounts.ambBakes++;
  else if (flag === 'lamp3DRebuild') activeCounts.lamp3DRebuilds++;
  else if (flag === 'reactAzEl') activeCounts.reactAzElSyncs++;
  else if (flag === 'reactZoom') activeCounts.reactFovZoomSyncs++;
  else if (flag === 'reactLabel') activeCounts.reactLabelSyncs++;
  else if (flag === 'volCont') activeCounts.volContUpdates++;
  else if (flag === 'volDate') activeCounts.volDateSyncs++;
  else if (flag === 'resScaleChange') activeCounts.resScaleChanges++;
  else if (flag === 'interactOn' || flag === 'interactOff') activeCounts.interactToggles++;
}

export function notifyReactComponentRenderStart(): void {
  if (!enabled) return;
  lastCommittedRenderStartMs = performance.now();
}

export function notifyReactComponentRenderEnd(): void {
  if (!enabled || lastCommittedRenderStartMs <= 0) return;
  const dur = performance.now() - lastCommittedRenderStartMs;
  lastCommittedRenderStartMs = 0;
  if (dur >= 0.5) {
    pendingFlags.add(`reactRender(${dur.toFixed(1)}ms)`);
  }
}

export function recordCameraFrame(input: {
  cameraMoved: boolean;
  isInteracting: boolean;
  dtMs: number;
  jsGapMs: number;
  cpuTotalMs: number;
  updateSceneMs: number;
  updateSub?: CameraFrameSample['updateSub'];
  poseMs: number;
  bakeMs: number;
  terrainMrtMs: number;
  terrainMrtRendered: boolean;
  volSyncMs: number;
  volRenderMs: number;
  composerMs: number;
  glFlushMs: number;
  labelsMs: number;
  az: number;
  el: number;
  fov: number;
  altM: number;
  resScale: number;
}): void {
  if (!enabled) {
    pendingFlags.clear();
    return;
  }

  const now = performance.now();
  const hasMotionEvent =
    input.cameraMoved ||
    pendingFlags.has('drag') ||
    pendingFlags.has('pinch') ||
    pendingFlags.has('eyeMove') ||
    pendingFlags.has('eyeHeight') ||
    pendingFlags.has('tele') ||
    pendingFlags.has('track') ||
    pendingFlags.has('setView') ||
    pendingFlags.has('interactOn') ||
    pendingFlags.has('interactOff') ||
    pendingFlags.has('timeSlide');

  if (!hasMotionEvent && (activeSamples.length === 0 || now - lastMotionMs > SESSION_IDLE_TIMEOUT_MS)) {
    pendingFlags.clear();
    return;
  }

  if (activeSamples.length === 0) {
    sessionIdCounter++;
    frameSeq = 0;
    activeStartMs = now;
    resetActiveCounts();
    pushLogLine(
      `[CamPerf][START #${sessionIdCounter}] az=${input.az.toFixed(1)}° el=${input.el.toFixed(1)}° fov=${input.fov.toFixed(1)}° alt=${input.altM.toFixed(1)}m res=${input.resScale.toFixed(2)}`,
    );
  }

  if (hasMotionEvent) {
    lastMotionMs = now;
  }

  if (input.terrainMrtRendered) {
    activeCounts.terrainMrtRendered++;
    pendingFlags.add('terDraw');
  } else {
    activeCounts.terrainMrtCached++;
  }
  if (input.updateSceneMs > 0.05) {
    activeCounts.updateSceneRuns++;
    pendingFlags.add('updScene');
  }

  const flags = Array.from(pendingFlags);
  pendingFlags.clear();

  const sample: CameraFrameSample = {
    seq: ++frameSeq,
    ts: now,
    dtMs: input.dtMs,
    jsGapMs: input.jsGapMs,
    cpuTotalMs: input.cpuTotalMs,
    updateSceneMs: input.updateSceneMs,
    updateSub: input.updateSub,
    poseMs: input.poseMs,
    bakeMs: input.bakeMs,
    terrainMrtMs: input.terrainMrtMs,
    volSyncMs: input.volSyncMs,
    volRenderMs: input.volRenderMs,
    composerMs: input.composerMs,
    glFlushMs: input.glFlushMs,
    labelsMs: input.labelsMs,
    az: input.az,
    el: input.el,
    fov: input.fov,
    altM: input.altM,
    resScale: input.resScale,
    flags,
  };

  activeSamples.push(sample);

  // 1) 버벅임(Spike) 발생 시 즉시 상세 로그 출력 (첫 프레임의 유휴 간격 제외)
  const isSpike =
    (sample.seq > 1 && sample.dtMs >= SPIKE_DT_MS) ||
    sample.cpuTotalMs >= SPIKE_CPU_MS;
  if (isSpike) {
    pushLogLine(formatFrameLine('[CamPerf][SPIKE]', sample));
  } else if (sample.seq % 30 === 0) {
    // 2) 연속 이동 중 30프레임마다 중간 요약 로그 출력
    const recentSlice = activeSamples.slice(-30);
    const dtAvg = recentSlice.reduce((a, b) => a + b.dtMs, 0) / recentSlice.length;
    const cpuAvg = recentSlice.reduce((a, b) => a + b.cpuTotalMs, 0) / recentSlice.length;
    const gapAvg = recentSlice.reduce((a, b) => a + b.jsGapMs, 0) / recentSlice.length;
    pushLogLine(
      `[CamPerf][WINDOW #${sessionIdCounter} f=${sample.seq - 29}..${sample.seq}] ` +
        `avg=${(1000 / Math.max(1, dtAvg)).toFixed(1)}fps (dt=${dtAvg.toFixed(1)}ms gap=${gapAvg.toFixed(1)}ms cpu=${cpuAvg.toFixed(1)}ms) | ` +
        `last: terMRT=${sample.terrainMrtMs.toFixed(1)}ms volTex=${sample.volRenderMs.toFixed(1)}ms comp=${sample.composerMs.toFixed(1)}ms`,
    );
  }

  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    flushCameraSession('settled');
  }, SESSION_IDLE_TIMEOUT_MS);
}

export function isCameraPerfEnabled(): boolean {
  return enabled;
}

export function setCameraPerfEnabled(on: boolean): void {
  const next = IS_DEV && on;
  if (enabled === next) return;
  enabled = next;
  if (!next && activeSamples.length > 0) {
    flushCameraSession('disabled');
  }
  notify();
}

export function clearCameraPerfLogs(): void {
  activeSamples = [];
  recentLogs = [];
  lastSummary = null;
  resetActiveCounts();
  notify();
}

export function getCameraPerfState(): {
  enabled: boolean;
  activeFrames: number;
  lastSummary: CameraSessionSummary | null;
  recentLogs: string[];
} {
  return {
    enabled,
    activeFrames: activeSamples.length,
    lastSummary: activeSamples.length >= 4 ? buildSummary(activeSamples) : lastSummary,
    recentLogs,
  };
}

export function subscribeCameraPerf(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}
