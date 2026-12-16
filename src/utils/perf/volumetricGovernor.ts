/**
 * volumetricGovernor.ts — 볼륨 하늘(§126.7)의 **구름 해상도 자동 조절**과 기기 성능 수치(§127, E2-5).
 *
 * legacy 볼륨 구름은 프래그먼트 부하가 화면 크기 × 구름 해상도 배율²에 비례합니다. 기기마다 GPU 가 크게 달라
 * 한 값으로 못 박을 수 없어, 실제 프레임 간격을 보고 배율을 계단으로 내리고 올립니다.
 *  - 이어서 그린 프레임 간격(250ms 미만)만 셉니다 — 하늘 화면은 필요할 때만 그리므로 쉬는 사이는 빼야 합니다.
 *  - 간격의 지수 평균이 slowMs 를 downAfter 번 연속 넘으면 한 계단 내리고, fastMs 밑으로 upAfter 번 연속이면 한 계단
 *    올립니다(설정한 최대 배율까지). 배율을 바꾸면 시간 업스케일 이력이 지워져 잠깐 거칠어지므로 자주 바꾸지 않게
 *    올리는 쪽을 훨씬 느리게 둡니다.
 * 순수 논리라 기기 없이 시험합니다(`tools/genus-ruler/volsky/governor-check.js`).
 */
export const VOLUMETRIC_RES_STEPS = [1, 0.75, 0.5, 0.35, 0.25] as const;
export type GpuGuardLevel = 0 | 1 | 2;

export interface GovernorConfig {
  /** 최대 배율(설정). 계단 중 이 값 이하에서만 움직입니다. */
  maxScale: number;
  /** 최소 배율 */
  minScale: number;
  /** 이보다 느리면(평균 프레임 간격 ms) 내림 — 50ms = 20fps */
  slowMs: number;
  /** 이보다 빠르면 올림 — 28ms ≈ 36fps */
  fastMs: number;
  downAfter: number;
  upAfter: number;
  /** GPU 안전장치: 단일 볼륨 렌더(컴파일 제외)가 이 값(ms) 이상이면 즉시 1계단 하강 + level 1 */
  stallWarnMs: number;
  /** GPU 안전장치: 단일 볼륨 렌더가 이 값(ms) 이상이면 즉시 최소 해상도 + level 2(걸음 수 축소) */
  stallCriticalMs: number;
  /** GPU 안전장치 복구 기준(ms 이하) 및 연속 프레임 수 */
  recoverMs: number;
  recoverAfter: number;
}
export const DEFAULT_GOVERNOR: GovernorConfig = {
  maxScale: 0.5, minScale: 0.25, slowMs: 50, fastMs: 28, downAfter: 20, upAfter: 150,
  stallWarnMs: 250, stallCriticalMs: 700, recoverMs: 80, recoverAfter: 90,
};

export interface GpuGuardResult {
  scale: number | null;
  guardLevel: GpuGuardLevel;
  guardChanged: boolean;
}

export interface ResolutionGovernor {
  readonly scale: number;
  readonly emaMs: number;
  readonly guardLevel: GpuGuardLevel;
  /** 프레임 간격 한 표본. continuous=true 면 연속 렌더 구간(드래그·정착)의 250ms+ 느린 프레임도 반영합니다. */
  sample(intervalMs: number, continuous?: boolean): number | null;
  /** 실제 볼륨 렌더 시간(ms, 셰이더 컴파일 프레임 제외)으로 GPU 스톨을 감지해 즉시 해상도·가드 단계를 조절합니다. */
  reportRenderMs(renderMs: number): GpuGuardResult;
  /** 최대 배율을 바꿉니다(설정). 지금 배율이 넘으면 곧바로 내려 새 배율을 돌려줍니다. */
  setMax(maxScale: number): number | null;
  /** 최소 배율을 바꿉니다(맑은 날 GPU 여유 시 하한 상향). 지금 배율이 하한보다 낮고 가드 정상일 때 올려 돌려줍니다. */
  setMin(minScale: number): number | null;
}

/** 맑은 날(운량 < 0.35) GPU 여유 구간에서 거버너 최소 해상도 하한을 0.25 → 0.35 로 상향합니다. */
export function clearSkyMinScale(cloudCover: number, guardLevel: GpuGuardLevel): number {
  if (guardLevel > 0) return DEFAULT_GOVERNOR.minScale;
  return cloudCover < 0.35 ? 0.35 : DEFAULT_GOVERNOR.minScale;
}

/** 정착·다듬기 중 GPU 여유가 충분한 구간에서 구름·그림자 해상도를 한 단계 승격합니다(사용자 최대 배율 userMaxRes 상한 준수). */
export function settlePromoteScale(opts: {
  baseScale: number;
  userMaxRes: number;
  cloudCover: number;
  emaRenderMs: number;
  guardLevel: GpuGuardLevel;
}): number {
  const { baseScale, userMaxRes, cloudCover, emaRenderMs, guardLevel } = opts;
  if (guardLevel > 0 || !(emaRenderMs > 0) || emaRenderMs >= 26 || baseScale >= userMaxRes - 1e-3) return baseScale;
  if (baseScale >= 0.5 && ((cloudCover < 0.45 && emaRenderMs < 24) || (cloudCover < 0.85 && emaRenderMs < 18))) {
    return Math.min(userMaxRes, 0.75);
  }
  if (baseScale >= 0.35 && baseScale < 0.5 && ((cloudCover < 0.35 && emaRenderMs < 22) || (cloudCover < 0.85 && emaRenderMs < 17))) {
    return Math.min(userMaxRes, 0.5);
  }
  if (baseScale >= 0.25 && baseScale < 0.35 && emaRenderMs < 16) {
    return Math.min(userMaxRes, 0.35);
  }
  return baseScale;
}

export function createResolutionGovernor(cfg: Partial<GovernorConfig> = {}): ResolutionGovernor {
  const c: GovernorConfig = { ...DEFAULT_GOVERNOR, ...cfg };
  const allowed = (): number[] => VOLUMETRIC_RES_STEPS.filter(s => s <= c.maxScale + 1e-6 && s >= c.minScale - 1e-6);
  let steps = allowed();
  let idx = 0;              // steps[0] = 가장 큰 허용 배율
  let ema = 0, slow = 0, fast = 0;
  let guardLevel: GpuGuardLevel = 0;
  let healthy = 0;
  let upHold = 0;
  return {
    get scale() { return steps[idx] ?? c.maxScale; },
    get emaMs() { return ema; },
    get guardLevel() { return guardLevel; },
    sample(ms: number, continuous = false) {
      const maxGap = continuous ? 5000 : 250;
      if (!(ms > 0) || ms >= maxGap) return null;   // 쉬었다 다시 그린 프레임은 빼기(연속 렌더 구간은 느린 프레임도 반영)
      const clamped = Math.min(ms, 500);
      ema = ema === 0 ? clamped : ema + (clamped - ema) * 0.1;
      if (ema > c.slowMs) { slow++; fast = 0; }
      else if (ema < c.fastMs && upHold === 0) { fast++; slow = 0; }
      else { slow = 0; fast = 0; }
      if (slow >= c.downAfter && idx < steps.length - 1) { idx++; slow = 0; ema = 0; return steps[idx]; }
      if (fast >= c.upAfter && idx > 0) { idx--; fast = 0; ema = 0; return steps[idx]; }
      return null;
    },
    reportRenderMs(renderMs: number): GpuGuardResult {
      if (!(renderMs > 0) || !Number.isFinite(renderMs)) return { scale: null, guardLevel, guardChanged: false };
      const prevLevel = guardLevel;
      if (renderMs >= c.stallCriticalMs) {
        guardLevel = 2;
        healthy = 0; slow = 0; fast = 0; ema = 0;
        upHold = Math.max(upHold, 180);
        const target = steps.length - 1;
        const scaleChanged = target !== idx;
        idx = target;
        return { scale: scaleChanged ? steps[idx] : null, guardLevel, guardChanged: guardLevel !== prevLevel };
      }
      if (renderMs >= c.stallWarnMs) {
        if (guardLevel < 1) guardLevel = 1;
        healthy = 0; slow = 0; fast = 0; ema = 0;
        upHold = Math.max(upHold, 120);
        const next = Math.min(steps.length - 1, idx + 1);
        const scaleChanged = next !== idx;
        idx = next;
        return { scale: scaleChanged ? steps[idx] : null, guardLevel, guardChanged: guardLevel !== prevLevel };
      }
      if (upHold > 0) upHold--;
      if (guardLevel > 0) {
        if (renderMs <= c.recoverMs) {
          healthy++;
          if (healthy >= c.recoverAfter) {
            guardLevel = (guardLevel - 1) as GpuGuardLevel;
            healthy = 0;
            return { scale: null, guardLevel, guardChanged: true };
          }
        } else {
          healthy = 0;
        }
      }
      return { scale: null, guardLevel, guardChanged: false };
    },
    setMax(maxScale: number) {
      const before = steps[idx];
      c.maxScale = maxScale;
      steps = allowed();
      if (steps.length === 0) steps = [maxScale];
      // 지금 배율이 새 범위 안이면 그 자리, 아니면 가장 가까운 허용 값
      const j = steps.findIndex(s => s <= before + 1e-6);
      idx = j < 0 ? steps.length - 1 : j;
      return steps[idx] !== before ? steps[idx] : null;
    },
    setMin(minScale: number) {
      const clamped = Math.min(c.maxScale, Math.max(0.25, minScale));
      if (Math.abs(clamped - c.minScale) < 1e-6) return null;
      const before = steps[idx];
      c.minScale = clamped;
      steps = allowed();
      if (steps.length === 0) steps = [c.maxScale];
      const j = steps.findIndex(s => s <= before + 1e-6);
      idx = j < 0 ? steps.length - 1 : j;
      return steps[idx] !== before ? steps[idx] : null;
    },
  };
}

/** 개발자 패널이 읽는 볼륨 하늘 수치(하늘 화면이 매 프레임 씁니다). 상태(준비 중·실패)는 `volumetricStatus.ts`. */
export const volumetricStats = {
  /** 이어서 그린 프레임 간격의 지수 평균(ms) */
  frameMs: 0,
  /** 지금 구름 해상도 배율 */
  resScale: 0,
  quality: 'low' as 'low' | 'medium' | 'high',
  /** 마지막 날씨 무늬 생성 시간(ms) — 잘라 만들므로 화면이 멈춘 시간은 아님 */
  weatherMs: 0,
  /** 대기 표 생성 시간(ms) */
  atmosMs: 0,
  /** §128 대기 표가 파장 15개(분광)인지 — false 면 legacy 3파장(생성기 내부가 달라 되돌린 경우). */
  spectral: false,
  /** 기기 GL 조각 셰이더 텍스처 단위 한도(MAX_TEXTURE_IMAGE_UNITS) — 0 이면 모름. */
  texUnits: 0,
  /** 구름 패스 셰이더가 실제로 쓰는 텍스처 수(링크된 프로그램의 활성 샘플러) — 0 이면 아직 모름. */
  cloudSamplers: 0,
  /** 노출 측광(시뮬레이션): 가장 최근 읽은 화면 로그 평균 휘도(선형) — 0 이면 아직 모름. */
  meterLum: 0,
  /** HDR 측광: 가장 최근 읽은 톤맵 전 장면 로그 평균 휘도(상대 단위) — 0 이면 아직 모름. */
  hdrLum: 0,
  /** 측광 보정 배율(표 노출에 곱함). */
  meterGain: 1,
  /** GPU 안전장치 단계 (0 정상 · 1 경고 · 2 비상). */
  gpuGuard: 0 as GpuGuardLevel,
  /** 현재 활성 볼륨 구름 엔진 ('legacy' | 'custom'). */
  cloudEngine: 'custom' as 'legacy' | 'custom',
};
