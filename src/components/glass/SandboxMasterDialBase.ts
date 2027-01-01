/** SandboxMasterDial 분할 조각 — 코드 그대로, 파일만 나눔. */
import React from 'react';
import { Aperture, CalendarDays, Clock, Compass, Gauge, Layers, Mountain, Navigation, RotateCw, Sliders, Sparkles, Timer, ZoomIn } from '../ui/icons';
import { type ScoreSample } from '../../utils/time/timeRuler';
import { type DialRange } from '../../utils/scene/sandboxDials';
import { type ExposureAdvice } from '../../utils/photo/exposureAdvice';
import { type Language } from '../../utils/ui/i18n';
import { type StageDialParamId, type StageViewTelemetry } from '../../utils/scene/stageDialConfig';
import { type GlobeDialPatch, type SatDialPatch } from '../../utils/scene/stageDialHandlers';

/** 탭 아이콘: 평소엔 작게 값 위에, 선택되면 뒤로 가서 큰 무늬(배경)가 됩니다. */
export const TAB_ICON: Record<string, React.ComponentType<{ size?: number; color?: string; strokeWidth?: number }>> = {
  date: CalendarDays, time: Clock, ev: Aperture, zoom: ZoomIn, height: Mountain, iso: Sparkles, shutter: Gauge,
  astroDuration: Timer, astroSubShutter: Gauge, tlDuration: Timer, tlVideoSec: Timer,
  satAlt: Mountain, satZoom: ZoomIn, satTilt: Sliders, satYaw: Compass, satExag: Layers,
  spaceDist: Mountain, spaceZoom: ZoomIn, spaceLon: RotateCw, spaceLat: Navigation,
};
/** 선택된 탭이 다른 탭보다 몇 배 넓은지. */
export const SEL_WEIGHT = 2.4;

export type SandboxDialParam = StageDialParamId | 'astroDuration' | 'astroSubShutter' | 'tlDuration' | 'tlVideoSec';
export const ASTRO_SUB_STEPS_SEC = [1, 2, 3, 4, 5, 6, 8, 10, 13, 15, 20, 25, 30] as const;
export const ALL_DIAL_PARAMS: readonly SandboxDialParam[] = ['date', 'time', 'ev', 'zoom', 'height', 'iso', 'shutter', 'astroDuration', 'astroSubShutter', 'tlDuration', 'tlVideoSec', 'satAlt', 'satZoom', 'satTilt', 'satYaw', 'satExag', 'spaceDist', 'spaceZoom', 'spaceLon', 'spaceLat'];

export const ZOOM_DIAL_RANGE: DialRange = { min: 0.5, max: 20 };
export const ZOOM_MAJOR_MARKS = [0.5, 1, 1.5, 2, 3, 5, 10, 20] as const;
export const EYE_MAJOR_MARKS = [1.6, 5, 10, 30, 100, 200, 400] as const;
export const DAY_MS = 24 * 3_600_000;
export const HOUR_MS = 3_600_000;
export const MIN_MS = 60_000;
export const TRACK_H = 40;
/** 눈금이 쉬고 있을 때 아래로 내려가 있는 거리(px). 만지면 이만큼 올라오며 숫자가 나타납니다. */
export const LABEL_DROP = 13;

export interface SandboxMasterDialProps {
  language: Language;
  timeMs: number;
  tz: number;
  nowMs: number;
  live?: boolean;
  showNow?: boolean;
  onNow?: () => void;
  onOpenCalendar?: () => void;
  onTimeDragStart?: () => void;
  onTimeChange: (ms: number) => void;
  onTimeCommit?: (ms: number) => void;
  onDateDragStart?: () => void;
  onDatePreview: (ms: number) => void;
  onDateCommit?: (ms: number) => void;
  sunsetMs?: number | null;
  sunsetLabel?: string;
  /** 일출 시각 · 이름표 — 시간 눈금 아래 띠에 해 표시로 그립니다. */
  sunriseMs?: number | null;
  sunriseLabel?: string;
  scoreSamples?: readonly ScoreSample[] | null;
  exposure: number;
  onExposureChange: (ev: number) => void;
  zoomX: number;
  onZoomChange: (x: number) => void;
  /** 화면 핀치 줌이 진행 중인지(다이얼 자동 포커스 및 눈금 상승 유지) */
  externalZoomPinching?: boolean;
  /** 화면 핀치 줌이 새로 시작될 때마다 증가하는 카운터 */
  externalZoomPinchNonce?: number;
  /** 줌 다이얼이 최소 배율(0.5×)에서 더 이상 축소되지 않을 때 호출 */
  onZoomMinLimit?: () => void;
  onEnterSpace?: () => void;
  onEnterSpaceFromSatellite?: () => void;
  onLandToGround?: () => void;
  stageTelemetry?: StageViewTelemetry;
  onSatelliteDial?: (patch: SatDialPatch) => void;
  onGlobeDial?: (patch: GlobeDialPatch) => void;
  eyeHeightM: number;
  /** final=false 는 끄는 중(3D 만 바로 반영) */
  onEyeHeightChange: (m: number, final: boolean) => void;
  manualIso: number | null;
  onIsoChange: (iso: number | null) => void;
  manualShutterS: number | null;
  onShutterChange: (s: number | null) => void;
  expoAdvice: ExposureAdvice | null;
  /** 천체(장노출) · 타임랩스 모드에서 외부 셔터 탭 비활성화 */
  shutterDisabled?: boolean;
  /** 카메라 모드 등에서 숨길 탭 목록 (예: ['date', 'time', 'height']) */
  hiddenParams?: readonly SandboxDialParam[];
  /** 탭 줄 오른쪽 남는 자리에 놓을 내용(시뮬레이션: 날씨·미세먼지). 있으면 탭은 좁은 고정 폭. */
  paramTrailing?: React.ReactNode;
  /** 초기 선택 탭 (기본 'time', hiddenParams에 포함되면 첫 활성 탭으로 자동 대체) */
  initialParam?: SandboxDialParam;
  /** 조작이 멈춘 뒤 지정 시간(ms)이 지나면 자동으로 'time' 탭으로 복귀 */
  autoResetToTimeMs?: number;
  /** 천체 전용: 총 촬영 시간(초) */
  astroDurationSec?: number;
  onAstroDurationChange?: (sec: number) => void;
  /** 천체 전용: 수동 서브셔터(초, null이면 NPF 자동) */
  astroSubShutterSec?: number | null;
  astroAutoSubShutterSec?: number;
  onAstroSubShutterChange?: (sec: number | null) => void;
  /** 타임랩스 전용: 촬영 시간(분) */
  tlDurationMin?: number;
  onTlDurationChange?: (min: number) => void;
  /** 타임랩스 전용: 영상 길이(초) */
  tlVideoSec?: number;
  onTlVideoSecChange?: (sec: number) => void;
}

export interface DialTickItem {
  key: string | number;
  /** 정규화 선형 오프셋 (-1.15 ~ +1.15) */
  u: number;
  kind: 'major' | 'mid' | 'minor';
  label?: string;
}

