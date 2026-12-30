/**
 * WebGpuGovernor.ts — Windows WebGPU 동적 해상도 가버너 및 고DPI 화소 예산 제어.
 *
 * - 4K·고DPI Windows 화면에서 불필요하게 800만 화소를 넘기는 낭비를 막기 위해
 *   최대 물리 화소 예산(기본 2560×1440 ≈ 3.68M px)을 적용합니다.
 * - 실제 연속 렌더 구간의 프레임 시간(EMA)을 추적해 GPU가 60fps 예산을 넘기면
 *   해상도 배율(1.0 → 0.85 → 0.72 → 0.60)과 구름 배율(0.50 → 0.45 → 0.40 → 0.35)을
 *   부드럽게 조정하고, 여유가 생기면 원해상도로 복구합니다.
 * - 정지 절전 페이싱(예: 30fps) 구간에서는 샘플을 무시해 오작동을 막습니다.
 */

export interface WebGpuGovernorTier {
  readonly resScale: number;
  readonly cloudScale: number;
}

const TIERS: readonly WebGpuGovernorTier[] = [
  { resScale: 1.0, cloudScale: 0.5 },
  { resScale: 0.85, cloudScale: 0.45 },
  { resScale: 0.72, cloudScale: 0.4 },
  { resScale: 0.6, cloudScale: 0.35 },
];

/** 4K/고DPI 화면에서 과도한 백버퍼 크기를 막는 상한 (2560×1440 = 3,686,400 px) */
const MAX_BACKBUFFER_PIXELS = 2560 * 1440;

const WARMUP_FRAMES = 30;
const DOWN_EMA_MS = 23.5;       // ~42.5 fps 미만 지속 시 1계단 하강
const DOWN_SPIKE_MS = 85.0;     // 85 ms 초과 단일 스톨 시 즉시 하강
const DOWN_STREAK_NEEDED = 18;
const UP_EMA_MS = 13.8;         // ~72 fps 이상 여유 지속 시 1계단 복구
const UP_STREAK_NEEDED = 90;
const UP_COOLDOWN_MS = 3500;

export class WebGpuGovernor {
  private tier = 0;
  private emaMs = 16.0;
  private seenFrames = 0;
  private slowStreak = 0;
  private fastStreak = 0;
  private lastDownAtMs = 0;

  get resScale(): number {
    return TIERS[this.tier].resScale;
  }

  get cloudScale(): number {
    return TIERS[this.tier].cloudScale;
  }

  get tierIndex(): number {
    return this.tier;
  }

  /**
   * 캔버스 CSS 크기와 기본 DPR, 사용자 simResolution, 가버너 배율, 최대 화소 예산을 합쳐
   * 최종 렌더 DPR을 계산합니다.
   */
  effectiveDpr(cssW: number, cssH: number, baseDpr: number, simResolution: number): number {
    const userDpr = Math.max(0.5, Math.min(2.0, baseDpr * Math.max(0.25, Math.min(1.0, simResolution))));
    const scaled = userDpr * TIERS[this.tier].resScale;
    const pixels = Math.max(1, cssW * cssH) * scaled * scaled;
    if (pixels <= MAX_BACKBUFFER_PIXELS) {
      return Math.max(0.5, scaled);
    }
    const capDpr = Math.sqrt(MAX_BACKBUFFER_PIXELS / Math.max(1, cssW * cssH));
    return Math.max(0.5, Math.min(scaled, capDpr));
  }

  /**
   * 연속 렌더 구간에서 직전 프레임 간격(ms)을 보고합니다.
   * 정지 페이싱으로 건너뛴 뒤의 간격이나 250ms 이상(탭 전환/일시정지)은 무시합니다.
   */
  reportActiveFrame(dtMs: number, nowMs: number): void {
    if (!Number.isFinite(dtMs) || dtMs <= 1.0 || dtMs >= 250.0) return;
    this.seenFrames += 1;
    this.emaMs = this.seenFrames === 1 ? dtMs : this.emaMs * 0.88 + dtMs * 0.12;
    if (this.seenFrames < WARMUP_FRAMES) return;

    if (dtMs >= DOWN_SPIKE_MS && this.tier < TIERS.length - 1) {
      this.tier += 1;
      this.slowStreak = 0;
      this.fastStreak = 0;
      this.lastDownAtMs = nowMs;
      return;
    }

    if (this.emaMs > DOWN_EMA_MS) {
      this.slowStreak += 1;
      this.fastStreak = 0;
      if (this.slowStreak >= DOWN_STREAK_NEEDED && this.tier < TIERS.length - 1) {
        this.tier += 1;
        this.slowStreak = 0;
        this.lastDownAtMs = nowMs;
      }
      return;
    }

    this.slowStreak = 0;
    if (this.emaMs < UP_EMA_MS && this.tier > 0 && nowMs - this.lastDownAtMs >= UP_COOLDOWN_MS) {
      this.fastStreak += 1;
      if (this.fastStreak >= UP_STREAK_NEEDED) {
        this.tier -= 1;
        this.fastStreak = 0;
      }
    } else {
      this.fastStreak = 0;
    }
  }

  reset(): void {
    this.tier = 0;
    this.emaMs = 16.0;
    this.seenFrames = 0;
    this.slowStreak = 0;
    this.fastStreak = 0;
    this.lastDownAtMs = 0;
  }
}
