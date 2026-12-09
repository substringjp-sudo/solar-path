/**
 * SunCameraShared.ts — SunCamera 단계 함수들이 같이 쓰는 모듈 상수 · 타입 · props.
 * SunCamera.tsx 에서 그대로 옮긴 것(2026-12-09 분해). 렌더 고정 시험: tools/audit/golden-sun-camera.js.
 */

import { Dimensions } from 'react-native';
import { GoldenTimeInfo } from '../../utils/photo/sunCamera';
import { modeList } from '../../utils/ui/modeStrip';
import { type SandboxDialParam } from '../glass/SandboxMasterDial';

export const CAM_PHOTO_HIDDEN: readonly SandboxDialParam[] = ['date', 'time', 'height'];
export const CAM_SPECIAL_HIDDEN: readonly SandboxDialParam[] = ['date', 'time', 'height', 'shutter'];
export const { width: SCREEN_WIDTH } = Dimensions.get('window');
/**
 * 촬영 결과 화면의 QR 한 변(pt). 시선·구름판 상태를 실어 모듈이 93칸 안팎입니다 — 캡처를 1080px
 * 에서 절반쯤 줄여 보내도 모듈 하나가 3px 넘게 남도록 화면 폭의 60% 안에서 크게 잡습니다.
 */
/** 카메라 안 모드 줄의 모드들. 이벤트(월식)는 식이 있을 때만 끝에 붙습니다. */
export const CAMERA_STRIP_MODES = modeList(false);
export const CAMERA_STRIP_MODES_EVENT = modeList(true);

export const QR_RESULT_SIZE_PT = Math.min(220, Math.round(SCREEN_WIDTH * 0.6));

export type CameraViewMode = 'camera' | 'blend' | 'sim';

export interface SunCameraProps {
  visible: boolean;
  onClose: () => void;
  latitude: number;
  longitude: number;
  currentTime: Date;
  onTimeChange?: (nextTime: Date) => void;
  isTimeMachineEnabled?: boolean;
  onResetTime?: () => void;
  goldenTimeInfo: GoldenTimeInfo;
  onViewModeChange?: (mode: CameraViewMode) => void;
  onOpenData?: () => void;
}

/** 단계 함수들의 첫 입력 — 컴포넌트가 받은 props(기본값 적용 뒤). */
export type C0 = SunCameraProps & { isTimeMachineEnabled: boolean };
