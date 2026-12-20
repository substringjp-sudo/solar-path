/**
 * HeavyWorkOverlay.tsx — 고부하 GPU/CPU 연산 중 시뮬레이션 화면 전체를 가리고
 * 진행률 바와 예상 남은 시간(ETA)을 보여주며 모든 터치·전환·뒤로가기를 차단합니다.
 *
 * 짧은 캐시 히트로 화면이 깜빡이지 않도록 350ms 이상 지속될 때만 띄우고,
 * 연속 작업(지형 → 건물 → 프리워밍) 사이는 250ms 유예로 매끄럽게 이어줍니다.
 */
import React, { useEffect, useRef, useState } from 'react';
import { BackHandler, Platform, StyleSheet, Text, View } from 'react-native';
import { getVolumetricStatus, subscribeVolumetricStatus, type VolumetricStatus } from '../../engine/volumetric/volumetricStatus';
import { useCelestialStore } from '../../store/useCelestialStore';
import { LAYER } from '../../theme/layers';
import { color, mono, space } from '../../theme/tokens';
import { L3, type Language } from '../../utils/ui/i18n';
import { ChamferBorder } from '../glass/ChamferBorder';
import { DotProgressBar } from './DotProgressBar';
import { DotSpinner } from './DotSpinner';

interface HeavyTask {
  key: string;
  label: string;
  progress: number | null;
  detail: string | null;
  expectedMs: number;
}

const SHOW_DELAY_MS = 350;
const HIDE_GRACE_MS = 250;
const TICK_MS = 250;

export function detectHeavyTask(vol: VolumetricStatus, lang: Language): HeavyTask | null {
  if (vol.phase === 'creating') {
    return {
      key: 'atmosphere',
      label: L3(lang, '하늘 빛 산란 표 준비 중', 'Preparing sky scattering tables', '空の散乱テーブルを準備中'),
      progress: null,
      detail: null,
      expectedMs: 3500,
    };
  }
  if (vol.buildingScene) {
    const p = typeof vol.sceneProgress === 'number' ? Math.max(0, Math.min(1, vol.sceneProgress)) : 0;
    return {
      key: 'cloud-scene',
      label: L3(lang, '구름 장면 계산 중', 'Computing cloud scene', '雲シーンを計算中'),
      progress: p,
      detail: null,
      expectedMs: 4500,
    };
  }
  if (vol.demBaking) {
    return {
      key: 'dem',
      label: L3(lang, '주변 지형 데이터 준비 중', 'Preparing terrain data', '地形データを準備中'),
      progress: null,
      detail: null,
      expectedMs: 5000,
    };
  }
  const bld = vol.buildingBaking;
  if (bld) {
    const hasTotal = bld.total > 0;
    const p = hasTotal ? Math.max(0, Math.min(1, bld.done / bld.total)) : null;
    return {
      key: 'buildings',
      label: L3(lang, '주변 건물 데이터 준비 중', 'Preparing nearby buildings', '周辺建物データを準備中'),
      progress: p,
      detail: hasTotal ? `${bld.done}/${bld.total}` : null,
      expectedMs: 6000,
    };
  }
  const pre = vol.prewarm;
  if (pre && pre.active && pre.total > 0 && pre.done < pre.total) {
    const frac = Math.max(0, Math.min(1, (pre.done + (pre.bucketProgress ?? 0)) / pre.total));
    return {
      key: 'prewarm',
      label: L3(lang, '주변 시간대 하늘 준비 중', 'Preparing nearby hours', '前後の時間帯の空を準備中'),
      progress: frac,
      detail: `${pre.done}/${pre.total}`,
      expectedMs: 8000,
    };
  }
  if (vol.farLightsLoading) {
    const fp = vol.farLightsProgress;
    const hasTotal = fp != null && fp.total > 0;
    const p = hasTotal ? Math.max(0, Math.min(1, fp.done / fp.total)) : null;
    return {
      key: 'far-lights',
      label: L3(lang, '원거리 야간 불빛 준비 중', 'Preparing distant city lights', '遠方の夜景を準備中'),
      progress: p,
      detail: hasTotal ? `${fp.done}/${fp.total}` : null,
      expectedMs: 5000,
    };
  }
  if (vol.globePrewarming) {
    return {
      key: 'globe',
      label: L3(lang, '우주 지구본 준비 중', 'Preparing Earth globe', '宇宙の地球儀を準備中'),
      progress: null,
      detail: null,
      expectedMs: 4000,
    };
  }
  return null;
}

function formatRemaining(sec: number, lang: Language): string {
  const s = Math.max(1, Math.round(sec));
  if (s >= 60) {
    const m = Math.floor(s / 60);
    const r = s % 60;
    return L3(
      lang,
      r > 0 ? `약 ${m}분 ${r}초 남음` : `약 ${m}분 남음`,
      r > 0 ? `About ${m}m ${r}s left` : `About ${m}m left`,
      r > 0 ? `残り約${m}分${r}秒` : `残り約${m}分`,
    );
  }
  return L3(lang, `약 ${s}초 남음`, `About ${s}s left`, `残り約${s}秒`);
}

export interface HeavyWorkOverlayProps {
  /** 초기 스플래시와 온보딩이 끝난 뒤에만 활성화합니다. */
  active: boolean;
  language: Language;
}

export const HeavyWorkOverlay: React.FC<HeavyWorkOverlayProps> = ({ active, language }) => {
  const [vol, setVol] = useState<VolumetricStatus>(() => getVolumetricStatus());
  const [visible, setVisible] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const showTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const taskKeyRef = useRef<string | null>(null);
  const startMsRef = useRef<number>(Date.now());
  const peakFracRef = useRef<number>(0);
  const etaSecRef = useRef<number | null>(null);

  useEffect(() => {
    if (!active) return undefined;
    setVol(getVolumetricStatus());
    return subscribeVolumetricStatus(setVol);
  }, [active]);

  const task = active ? detectHeavyTask(vol, language) : null;
  const hasTask = task != null;

  useEffect(() => {
    const clearTimers = () => {
      if (showTimerRef.current != null) { clearTimeout(showTimerRef.current); showTimerRef.current = null; }
      if (hideTimerRef.current != null) { clearTimeout(hideTimerRef.current); hideTimerRef.current = null; }
    };
    if (!active) {
      clearTimers();
      setVisible(false);
      taskKeyRef.current = null;
      return undefined;
    }
    if (hasTask) {
      if (hideTimerRef.current != null) { clearTimeout(hideTimerRef.current); hideTimerRef.current = null; }
      if (!visible && showTimerRef.current == null) {
        showTimerRef.current = setTimeout(() => {
          showTimerRef.current = null;
          setNowMs(Date.now());
          setVisible(true);
        }, SHOW_DELAY_MS);
      }
    } else {
      if (showTimerRef.current != null) { clearTimeout(showTimerRef.current); showTimerRef.current = null; }
      if (visible && hideTimerRef.current == null) {
        hideTimerRef.current = setTimeout(() => {
          hideTimerRef.current = null;
          setVisible(false);
          taskKeyRef.current = null;
          peakFracRef.current = 0;
          etaSecRef.current = null;
        }, HIDE_GRACE_MS);
      }
    }
    return undefined;
  }, [active, hasTask, visible]);

  useEffect(() => () => {
    if (showTimerRef.current != null) clearTimeout(showTimerRef.current);
    if (hideTimerRef.current != null) clearTimeout(hideTimerRef.current);
  }, []);

  useEffect(() => {
    if (!visible) return undefined;
    // 오버레이가 터치를 가로챌 때 진행 중이던 PanResponder 제스처가 release되지 않아 isGestureBlocked가 true로 남는 데드락 방지
    useCelestialStore.getState().setGestureBlocked(false);
    const backSub = BackHandler.addEventListener('hardwareBackPress', () => true);
    const id = setInterval(() => setNowMs(Date.now()), TICK_MS);
    return () => {
      backSub.remove();
      clearInterval(id);
    };
  }, [visible]);

  if (!visible || !task) return null;

  if (taskKeyRef.current !== task.key) {
    taskKeyRef.current = task.key;
    startMsRef.current = nowMs;
    peakFracRef.current = task.progress ?? 0;
    etaSecRef.current = null;
  }

  const elapsedMs = Math.max(0, nowMs - startMsRef.current);
  let displayFrac: number;
  let etaLabel: string;

  if (task.progress != null) {
    peakFracRef.current = Math.max(peakFracRef.current, Math.min(0.99, task.progress));
    displayFrac = Math.max(0.02, peakFracRef.current);
    if (elapsedMs >= 1200 && displayFrac >= 0.05) {
      const rawRem = ((elapsedMs / displayFrac) * (1 - displayFrac)) / 1000;
      etaSecRef.current = etaSecRef.current == null ? rawRem : etaSecRef.current * 0.65 + rawRem * 0.35;
      etaLabel = formatRemaining(etaSecRef.current, language);
    } else {
      etaLabel = L3(language, '남은 시간 계산 중…', 'Estimating time left…', '残り時間を計算中…');
    }
  } else {
    displayFrac = Math.min(0.92, Math.max(0.04, 1 - Math.exp(-elapsedMs / task.expectedMs)));
    if (elapsedMs < task.expectedMs * 0.9) {
      etaLabel = formatRemaining((task.expectedMs - elapsedMs) / 1000, language);
    } else {
      etaLabel = L3(language, '곧 완료됩니다…', 'Almost done…', 'まもなく完了…');
    }
  }

  const pctText = `${Math.round(displayFrac * 100)}%`;

  return (
    <View style={styles.backdrop} pointerEvents="auto" accessibilityViewIsModal accessibilityLiveRegion="polite">
      <View style={styles.card}>
        <ChamferBorder strokeWidth={2} color={color.borderStrong} fill="#0F172A" />
        <View style={styles.headRow}>
          <DotSpinner size={14} color={color.success} />
          <Text style={styles.title} numberOfLines={2}>{task.label}</Text>
        </View>
        <View style={styles.metaRow}>
          <Text style={styles.pct}>{pctText}</Text>
          {task.detail ? <Text style={styles.detail}>{task.detail}</Text> : null}
          <Text style={styles.eta}>{etaLabel}</Text>
        </View>
        <DotProgressBar progress={displayFrac} fillColor={color.success} trackColor="rgba(148, 163, 184, 0.28)" dotSize={4} gap={2} rows={2} />
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    zIndex: LAYER.startup - 1,
    elevation: Platform.OS === 'android' ? 200 : 0,
    backgroundColor: 'rgba(7, 11, 20, 0.94)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.lg,
  },
  card: {
    width: '100%',
    maxWidth: 340,
    padding: space.lg,
    gap: space.sm + 2,
  },
  headRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  title: {
    flex: 1,
    fontSize: 15,
    fontWeight: '700',
    color: '#F8FAFC',
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: space.sm,
  },
  pct: {
    fontFamily: mono,
    fontSize: 18,
    fontWeight: '700',
    color: color.success,
  },
  detail: {
    fontFamily: mono,
    fontSize: 12,
    color: '#94A3B8',
  },
  eta: {
    marginLeft: 'auto',
    fontFamily: mono,
    fontSize: 12,
    color: '#E2E8F0',
  },
});
