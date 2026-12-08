/**
 * loadingProgress.ts — 날씨 수신 · 대기 생성 · 구름 계산 · 주변 시간 프리워밍을 **하나의 진행률**로 합칩니다.
 *
 * 예전에는 스플래시(권한 · 위치 · 데이터)와 하늘 화면 배너(날씨 수신 20% → 대기 45% → 구름 70% → 프리워밍)가 단계마다
 * 바를 따로 그려, 사용자가 별도의 로딩 여러 개로 봤습니다. 여기서는 단계별 가중치로 0~1 한 값을 만들고,
 * 바는 뒤로 줄지 않으며 문구만 현재 단계로 바뀝니다.
 */
import { useEffect, useRef, useState } from 'react';
import { useCelestialStore } from '../../store/useCelestialStore';
import { getVolumetricStatus, subscribeVolumetricStatus, type VolumetricStatus } from '../../engine/volumetric/volumetricStatus';
import { L3, type Language } from '../ui/i18n';

export type LoadingStage = 'preload' | 'weather' | 'atmosphere' | 'cloud' | 'render' | 'prewarm' | 'done';

/** 단계 구간(누적 비율): 위치·권한 0~0.08 / 날씨·지형 다운로드 ~0.32 / 대기 표 ~0.50 / 구름 장면 ~0.75 / 첫 프레임 0.80 / 프리워밍 ~1. */
export const LOADING_WEIGHTS = {
  permission: 0.03,
  locating: 0.08,
  weatherDownload: 0.12,
  weatherDone: 0.32,
  atmosphere: 0.38,
  atmosphereDone: 0.50,
  cloudBuilding: 0.60,
  cloudDone: 0.75,
  rendered: 0.80,
} as const;

export interface LoadingInputs {
  preloadStatus: string;
  /** 하늘 화면이 날짜·장소 변경으로 날씨를 다시 받는 중 */
  weatherLoading?: boolean;
  vol: VolumetricStatus;
  /** 3D 첫 프레임이 그려졌는가(store.isAppReady) */
  sceneRendered: boolean;
}

export interface LoadingState {
  /** 0..1 — 이 순간의 (단조 처리 전) 진행률 */
  raw: number;
  /** 현재 단계가 도달할 수 있는 상한(네트워크·GPU 대기 중 미세 전진 상한) */
  stageCap: number;
  stage: LoadingStage;
  /** 시작 로딩(스플래시)을 닫아도 되는가: 날씨 · 구름 · 첫 프레임 · 주변 시간 프리워밍이 모두 끝남 */
  startupDone: boolean;
  /** 지금 무언가 계산 중인가(하늘 화면 배너 표시용) */
  busy: boolean;
}

export function computeLoadingState(i: LoadingInputs): LoadingState {
  const W = LOADING_WEIGHTS;
  const { vol } = i;
  const preloadFailed = i.preloadStatus === 'preloadFailed';
  const preloadDone = i.preloadStatus === 'simulationReady' || preloadFailed;
  const volFailed = vol.phase === 'failed';
  const hasScene = vol.summary != null;
  const pre = vol.prewarm;
  const preTotal = Math.max(1, pre?.total ?? 1);
  const preDoneContinuous = Math.min(preTotal, (pre?.done ?? 0) + Math.max(0, Math.min(1, pre?.bucketProgress ?? 0)));
  const prewarmFrac = pre ? Math.min(1, preDoneContinuous / preTotal) : (vol.prewarmDone ? 1 : 0);
  const wxFrac = Math.max(0, Math.min(1, vol.weatherProgress ?? 0));
  const sceneFrac = Math.max(0, Math.min(1, vol.sceneProgress ?? 0));

  const startupDone = preloadDone && i.sceneRendered && (volFailed || (hasScene && !vol.buildingScene && (vol.prewarmDone === true || preloadFailed)));
  const prewarmRunning = !!pre?.active || (hasScene && !vol.buildingScene && !volFailed && vol.prewarmDone === false);
  const busy = !!i.weatherLoading || vol.phase === 'creating' || !!vol.buildingScene || prewarmRunning;

  let raw: number;
  let stageCap: number;
  let stage: LoadingStage;
  if (!preloadDone) {
    if (i.preloadStatus === 'analyzingData') {
      stage = 'weather';
      raw = W.locating + (W.weatherDone - W.locating) * wxFrac;
      stageCap = W.weatherDone;
    } else {
      stage = 'preload';
      raw = i.preloadStatus === 'checkingPermissions' ? W.permission
        : i.preloadStatus === 'locatingPosition' ? W.locating : 0.02;
      stageCap = W.locating;
    }
  } else if (i.weatherLoading) {
    stage = 'weather';
    raw = W.locating + (W.weatherDone - W.locating) * wxFrac;
    stageCap = W.weatherDone;
  } else if (vol.phase === 'off' || vol.phase === 'creating') {
    stage = 'atmosphere';
    const dt = vol.sinceMs > 0 ? Math.max(0, Date.now() - vol.sinceMs) : 0;
    const atmosFrac = vol.phase === 'creating' ? 1 - Math.exp(-dt / 420) : 0;
    raw = W.weatherDone + (W.atmosphereDone - W.weatherDone) * atmosFrac;
    stageCap = W.atmosphereDone;
  } else if (!volFailed && (vol.buildingScene || !hasScene)) {
    stage = 'cloud';
    raw = W.atmosphereDone + (W.cloudDone - W.atmosphereDone) * (vol.buildingScene ? sceneFrac : 0.05);
    stageCap = W.cloudDone;
  } else if (!i.sceneRendered) {
    stage = 'render';
    raw = W.cloudDone;
    stageCap = W.rendered;
  } else if (prewarmRunning) {
    stage = 'prewarm';
    raw = W.rendered + (1 - W.rendered) * prewarmFrac;
    const nextBucketCap = pre ? Math.min(1, ((pre.done ?? 0) + 0.95) / preTotal) : 0.95;
    stageCap = W.rendered + (1 - W.rendered) * nextBucketCap;
  } else {
    stage = 'done';
    raw = 1;
    stageCap = 1;
  }
  return { raw, stageCap, stage, startupDone, busy };
}

export function loadingStageLabel(stage: LoadingStage, language: Language, pre?: { done: number; total: number } | null): string {
  switch (stage) {
    case 'preload': return L3(language, '위치·권한 확인 중…', 'Checking location & permissions…', '位置・権限を確認中…');
    case 'weather': return L3(language, '날씨 데이터 받는 중…', 'Downloading weather…', '天気データを取得中…');
    case 'atmosphere': return L3(language, '하늘 빛 산란 표 준비 중…', 'Preparing sky scattering tables…', '空の散乱テーブルを準備中…');
    case 'cloud': return L3(language, '구름 장면 계산 중…', 'Computing cloud field…', '雲シーンを計算中…');
    case 'render': return L3(language, '첫 화면 그리는 중…', 'Rendering first frame…', '最初の画面を描画中…');
    case 'prewarm': return pre && pre.total > 0
      ? L3(language, `주변 시간대 하늘 준비 중 · ${pre.done}/${pre.total}`, `Preparing nearby hours · ${pre.done}/${pre.total}`, `前後の時間帯の空を準備中 · ${pre.done}/${pre.total}`)
      : L3(language, '주변 시간대 하늘 준비 중…', 'Preparing nearby hours…', '前後の時間帯の空を準備中…');
    default: return L3(language, '준비 완료', 'Ready', '準備完了');
  }
}

export function backgroundWorkLabel(vol: VolumetricStatus, weatherLoading: boolean, language: Language): string | null {
  if (weatherLoading) {
    return L3(language, '날씨 불러오는 중…', 'Fetching weather…', '天気を取得中…');
  }
  if (vol.buildingScene) {
    return L3(language, '구름 계산 중…', 'Computing clouds…', '雲を計算中…');
  }
  const pre = vol.prewarm;
  if (pre && pre.total > 0 && pre.done < pre.total) {
    return L3(language, `주변 시간 준비 중 ${pre.done}/${pre.total}`, `Preparing hours ${pre.done}/${pre.total}`, `前後を準備中 ${pre.done}/${pre.total}`);
  }
  if (vol.farLightsLoading) {
    return L3(language, '야간 불빛 불러오는 중…', 'Loading night lights…', '夜景ライトを読み込み中…');
  }
  if (vol.globePrewarming) {
    return L3(language, '우주 지도 준비 중…', 'Preparing globe…', '宇宙地図を準備中…');
  }
  return null;
}

/**
 * 통합 진행률 훅. 한 번의 로딩(에피소드) 안에서는 값이 줄지 않고, 로딩이 끝나면(busy=false) 다음 에피소드를 위해 0으로 돌아갑니다.
 * 시작 로딩(스플래시)과 하늘 화면 배너가 같은 훅을 씁니다.
 */
export function useLoadingProgress(weatherLoading = false, enabled = true): LoadingState & { pct: number; vol: VolumetricStatus } {
  const preloadStatus = useCelestialStore(s => (enabled ? s.preloadStatus : 'simulationReady'));
  const sceneRendered = useCelestialStore(s => (enabled ? s.isAppReady : true));
  const [vol, setVol] = useState<VolumetricStatus>(() => getVolumetricStatus());
  useEffect(() => {
    if (!enabled) return;
    return subscribeVolumetricStatus(setVol);
  }, [enabled]);

  const st = computeLoadingState({ preloadStatus, weatherLoading, vol, sceneRendered });
  const idle = !enabled || (st.startupDone && !st.busy);
  const peakRef = useRef(0);
  const capRef = useRef(st.stageCap);
  capRef.current = st.stageCap;

  if (idle) {
    peakRef.current = 0;
  } else {
    peakRef.current = Math.max(peakRef.current, st.raw);
  }

  const [smoothPct, setSmoothPct] = useState(() => (idle ? 1 : peakRef.current));

  useEffect(() => {
    if (!enabled) return;
    if (idle) {
      setSmoothPct(prev => (prev === 1 ? prev : 1));
      return;
    }
    let cancelled = false;
    let id: ReturnType<typeof setTimeout> | null = null;
    // setInterval 대신 재귀 setTimeout을 사용해 JS 스레드 정체 뒤 콜백 폭주(Maximum update depth exceeded)를 막습니다.
    const tick = () => {
      if (cancelled) return;
      setSmoothPct(prev => {
        const base = prev >= 1 ? 0.02 : prev;
        const target = peakRef.current;
        const cap = Math.max(target, capRef.current - 0.008);
        let next = base;
        if (target > base) {
          next += (target - base) * 0.32;
        } else if (cap > base) {
          next += (cap - base) * 0.045;
        }
        const clamped = Math.min(0.995, next);
        if (Math.abs(clamped - prev) < 0.002) return prev;
        peakRef.current = Math.max(peakRef.current, clamped);
        return clamped;
      });
      id = setTimeout(tick, 80);
    };
    id = setTimeout(tick, 80);
    return () => {
      cancelled = true;
      if (id != null) clearTimeout(id);
    };
  }, [enabled, idle]);

  const pct = idle ? 1 : Math.max(smoothPct, Math.min(0.995, peakRef.current * 0.92));
  return { ...st, pct, vol };
}
