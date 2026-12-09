/**
 * skyScreenShared.ts — SkyScreen 단계 함수들이 같이 쓰는 모듈 상수 · 타입 · props.
 * SkyScreen.tsx 에서 그대로 옮긴 것(2026-12-09 분해). 렌더 고정 시험: tools/audit/golden-sky-screen.js.
 */
import type { LearnEntry } from '../../utils/learn/learnSections';
import { type SandboxDialParam } from '../glass/SandboxMasterDial';
import type { AstroCameraCapabilities } from '../../../modules/astro-camera';

/** 시간 자 · 날짜 줄을 끄는 종류(시간 자가 새 틀의 `SlideKind` 와 같은 값). */
export type ScrubKind = 'date' | 'time';
export const SIM_HIDDEN_PARAMS: readonly SandboxDialParam[] = ['ev', 'zoom', 'height', 'iso', 'shutter'];
export const SANDBOX_ASTRO_CAPS: AstroCameraCapabilities = {
  available: false, cameraId: '', hardwareLevel: -1, rawSupported: false, manualSensorSupported: false,
  minExposureMs: 100, maxExposureMs: 30000, minIso: 100, maxIso: 6400,
  focalLengthMm: 4.5, focal35mm: 24, hfovDeg: 65, sensorOrientation: 90,
  supportsFocusDistance: false, rawWidth: 0, rawHeight: 0, yuvWidth: 0, yuvHeight: 0,
};
/** 해·달 걸기로 시선을 옮길 때 시야 중심을 올리는 몫(화면 높이의 비율) — 아래쪽을 덮는 정보 패널 위로 대상이 오게. */
export const ALIGN_VIEW_OFFSET_Y = 0.25;
export interface SkyScreenProps {
  theme: any;
  currentTime: Date;
  /** 사용자가 고른 시각(슬라이더·이벤트 칩) — 시계에서 떼어 붙듭니다(`handleTimeChange` → `pinTime`, utils/liveClock.ts). */
  setCurrentTime: (time: Date) => void;
  isTimeMachineEnabled?: boolean;
  setTimeMachineEnabled?: (enabled: boolean) => void;
  events?: {
    sunrise?: Date;
    sunset?: Date;
    moonrise?: Date;
    moonset?: Date;
  };
  setMapVisible?: (visible: boolean) => void;
  isActive?: boolean;
  onCameraPress?: () => void;
  /** 하단 막대의 날짜 글자를 누르면 — 달력 창(App 이 엽니다). */
  onOpenDatePicker?: () => void;
  isCameraOverlayActive?: boolean;
  /** 점수 숫자 · 왜 그런가요 · 별 보기 카드 · 다가오는 좋은 순간 카드 · 구름 한 줄을 누르면 — 02 학습으로 가서 그 구역 · 주제 · 날로 맞춥니다(App 이 탭을 바꿉니다). */
  onOpenLearn?: (entry: Omit<LearnEntry, 'nonce'>) => void;
  /** 하단 모드 줄에서 "데이터"를 고를 때 */
  onOpenData?: () => void;
}

/** 단계 함수들의 첫 입력 — 컴포넌트가 받은 props(기본값 적용 뒤). */
export type C0 = SkyScreenProps & { isTimeMachineEnabled: boolean; isActive: boolean; isCameraOverlayActive: boolean };
