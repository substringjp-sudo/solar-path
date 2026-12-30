/**
 * WebGpuGovernor.ts — Windows WebGPU 동적 해상도 가버너 및 고DPI 화소 예산 제어.
 *
 * - 4K·고DPI Windows 화면에서 불필요하게 800만 화소를 넘기는 낭비를 막기 위해
 *   최대 물리 화소 예산(기본 2560×1440 ≈ 3.68M px)을 적용합니다.
 * - 실제 연속 렌더 구간의 프레임 시간(EMA)을 추적해 GPU가 지속적으로 31fps 미만으로 떨어지면
 *   먼저 구름 배율(1.0 → 0.80)을 낮춘 뒤 필요 시 전체 해상도(0.92 → 0.80)를 부드럽게 조정하고,
 *   60Hz 모니터(16.67 ms)에서도 여유가 생기면 원해상도(Tier 0)로 즉시 복구합니다.
 * - 단일 프레임 스파이크(타일 로드·GC·React 커밋)로 인한 영구 해상도 강등을 방지합니다.
 * - 정지 절전 페이싱(예: 30fps) 구간에서는 샘플을 무시해 오작동을 막습니다.
 */

export interface WebGpuGovernorTier {
  readonly resScale: number;
  readonly cloudScale: number;
}

const TIERS: readonly WebGpuGovernorTier[] = [
  { resScale: 1.0, cloudScale: 1.0 },
  { resScale: 1.0, cloudScale: 0.8 },
  { resScale: 0.92, cloudScale: 0.68 },
  { resScale: 0.8, cloudScale: 0.58 },
];

/** 4K/고DPI 화면에서 과도한 백버퍼 크기를 막는 상한 (2560×1440 = 3,686,400 px) */
const MAX_BACKBUFFER_PIXELS = 2560 * 1440;

const WARMUP_FRAMES = 45;
const DOWN_EMA_MS = 32.0;       // ~31 fps 미만 지속 시 1계단 하강
const DOWN_STREAK_NEEDED = 30;
const UP_EMA_MS = 18.5;         // ~54 fps 이상 지속 시 1계단 복구 (60Hz VSync 16.67ms에서도 정상 복구)
const UP_STREAK_NEEDED = 45;
const UP_COOLDOWN_MS = 2500;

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
