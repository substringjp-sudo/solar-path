/**
 * 시간 슬라이더 해제 이후 볼륨 하늘 수렴·드리프트 시계 판정 및 24시간 예열 버킷 계산.
 *
 * 왜 분리했는가:
 * - 기존 `SkyScene3D` 는 매 프레임 `wallElapsedMs` 가 더해진 `vMs` 를 비교해
 *   사용자가 시간을 멈춰 두어도 매 프레임(16ms) `dateChanged = true` 가 발동하고
 *   `volSettleRef` 가 계속 18 로 되감겨 수렴이 끝나지 않으며 프리워밍이 막혔다.
 * - 선택 기준 시각(`targetMs`)과 바람 드리프트 경과를 분리하고, 순수 함수로 빼내
 *   헤드리스 검증 스크립트로 회귀를 직접 확인한다.
 */

export interface VolDateSyncState {
  targetMs: number | null;
  wallMs: number;
}

export interface DriftAnchor {
  sceneMs: number;
  wallMs: number;
}

export interface VolDateSyncInput {
  /** overrideSceneTimeMs ?? targetTimeMs */
  targetMs: number;
  /** renderLongExposure 등 명시적 고정 시각 덮어쓰기 여부 */
  overrideActive: boolean;
  /** 실제 렌더링에 쓰는 시각(targetMs + wallElapsedMs) */
  renderedMs: number;
  nowWall: number;
  lastSync: VolDateSyncState;
  driftAnchor: DriftAnchor | null;
  volPending: boolean;
  isInteracting: boolean;
  volSettleRemaining: number;
  /** '지금' 실시간 시계 추종 중 여부(!isTimeMachineEnabled) */
  isLiveClock: boolean;
}

export interface VolDateSyncDecision {
  shouldCallSetDate: boolean;
  driftSec: number;
  nextAnchor: DriftAnchor;
  nextLastSync: VolDateSyncState;
  shouldResetSettle: boolean;
}

const DRIFT_SYNC_INTERVAL_MS = 250;
const LIVE_CLOCK_MATCH_TOLERANCE_MS = 2000;
const LIVE_CLOCK_MAX_CONTINUOUS_STEP_MS = 120_000;

/**
 * 이번 프레임에 `vol.setDate` 호출 여부와 18프레임 TAAU 재수렴 시작 여부를 계산한다.
 */
export function evaluateVolDateSync(input: VolDateSyncInput): VolDateSyncDecision {
  const {
    targetMs,
    overrideActive,
    renderedMs,
    nowWall,
    lastSync,
    driftAnchor,
    volPending,
    isInteracting,
    volSettleRemaining,
    isLiveClock,
  } = input;

  if (overrideActive) {
    return {
      shouldCallSetDate: true,
      driftSec: renderedMs / 1000,
      nextAnchor: driftAnchor ?? { sceneMs: targetMs, wallMs: nowWall },
      nextLastSync: { targetMs, wallMs: nowWall },
      shouldResetSettle: false,
    };
  }

  const prevTargetMs = lastSync.targetMs;
  const targetDiffers = prevTargetMs === null || targetMs !== prevTargetMs;

  // '지금' 모드에서 1분 주기로 currentTime 이 실제 경과 시간만큼 넘어온 경우에는
  // 드리프트 앵커가 이미 같은 속도로 흘렀으므로 새 앵커/재수렴으로 취급하지 않는다.
  const sceneStepFromAnchor = driftAnchor ? targetMs - driftAnchor.sceneMs : 0;
  const wallStepFromAnchor = driftAnchor ? nowWall - driftAnchor.wallMs : 0;
  const singleTickStep = prevTargetMs !== null ? targetMs - prevTargetMs : Infinity;
  const isSeamlessLiveTick =
    isLiveClock &&
    prevTargetMs !== null &&
    driftAnchor !== null &&
    Math.abs(singleTickStep) <= LIVE_CLOCK_MAX_CONTINUOUS_STEP_MS &&
    Math.abs(sceneStepFromAnchor - wallStepFromAnchor) < LIVE_CLOCK_MATCH_TOLERANCE_MS;

  const dateChanged = targetDiffers && !isSeamlessLiveTick;
  const nextAnchor: DriftAnchor =
    dateChanged || !driftAnchor
      ? { sceneMs: targetMs, wallMs: nowWall }
      : driftAnchor;

  const driftElapsedMs = isLiveClock ? Math.max(0, nowWall - nextAnchor.wallMs) : 0;
  const driftSec = (nextAnchor.sceneMs + driftElapsedMs) / 1000;

  // 수렴 중(!isInteracting && volSettleRemaining > 0)에는 250ms 미세 드리프트 호출을 미뤄
  // TAAU 18프레임 수렴이 깔끔하게 끝난 뒤 2초 드리프트로 이어지게 한다.
  // 현재시간 실시간 자동재생(isLiveClock === true)일 때만 드리프트를 진행한다.
  const driftDue =
    isLiveClock &&
    !dateChanged &&
    !isInteracting &&
    volSettleRemaining <= 0 &&
    nowWall - lastSync.wallMs >= DRIFT_SYNC_INTERVAL_MS;

  const shouldCallSetDate = dateChanged || driftDue;
  const nextLastSync: VolDateSyncState = shouldCallSetDate
    ? { targetMs, wallMs: nowWall }
    : isSeamlessLiveTick
      ? { targetMs, wallMs: lastSync.wallMs }
      : lastSync;

  return {
    shouldCallSetDate,
    driftSec,
    nextAnchor,
    nextLastSync,
    // 비동기 씬 빌드가 대기 중일 때는 완료 콜백에서 1회만 수렴하도록 여기서 리셋하지 않는다.
    shouldResetSettle: dateChanged && !volPending,
  };
}

/**
 * 하루 24시간의 정시+30분 버킷 목록을 현재 보고 있는 버킷과 가까운 순으로 정렬한다.
 */
export function buildDayPrewarmBuckets(dayStartMs: number, focusBucketMs: number): number[] {
  const buckets: number[] = [];
  for (let h = 0; h < 24; h++) {
    buckets.push(dayStartMs + h * 3600000 + 1800000);
  }
  buckets.sort((a, b) => Math.abs(a - focusBucketMs) - Math.abs(b - focusBucketMs));
  return buckets;
}

/**
 * 시간 막대를 움직이는 동안 미리 굽기 순서를 그때그때 다시 정한다(2026-11-26, 위키 performance) —
 * 남은 버킷 중 **지금 막대가 가리키는 버킷**에 가장 가까운 것. 같으면 뒤(미래) 쪽을 먼저(막대는 보통 앞으로 끈다).
 * 남은 것이 없으면 null.
 */
export function nextPrewarmBucket(remaining: readonly number[], focusBucketMs: number): number | null {
  let best: number | null = null, bestD = Infinity;
  for (const b of remaining) {
    const d = Math.abs(b - focusBucketMs);
    if (d < bestD || (d === bestD && best != null && b > best)) { best = b; bestD = d; }
  }
  return best;
}

/** 미리 굽기 한 조각의 길이(ms) — 끄는 동안은 프레임을 지키려고 짧게. */
export const PREWARM_SLICE_MS = { idle: 8, interacting: 4 } as const;   // idle 14→8(2026-12-05): 기기 실측에서 시각을 바꾼 뒤 미리 굽는 6~10초 동안 20fps 로 떨어짐 — 굽기는 더 걸려도 프레임을 지킴
/** 시작 로딩 화면이 떠 있는 동안은 사용자가 어차피 기다리므로 프레임 대신 굽기를 우선(조각 크게). 화면이 열리면 끔. */
export const PREWARM_SLICE_MS_STARTUP = 30;
let startupPrewarmBoost = true;
export function setStartupPrewarmBoost(on: boolean): void { startupPrewarmBoost = on; }
export function isStartupPrewarmBoost(): boolean { return startupPrewarmBoost; }
