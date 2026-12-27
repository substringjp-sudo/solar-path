/**
 * DevTuningPanel.tsx
 *
 * 하늘 렌더링 값을 **실제 하늘과 나란히 놓고** 맞추기 위한 개발자 패널.
 *
 * Why 필요한가: 노출·대비·감광은 물리로 정해지지 않습니다. 톤매핑과 눈 순응이
 * 끼어 있어서 선형 복사휘도를 절반으로 줄여도 화면은 거의 안 바뀔 수 있고
 * 반대도 됩니다. 결국 눈으로 맞추는 수밖에 없는데, 그때마다 상수를 고치고
 * 다시 빌드하면 감을 잡을 수가 없습니다.
 *
 * 그래서 패널은 **화면을 가리지 않아야** 합니다. 2026-11-29: 오른쪽 절반을 세로로
 * 덮던 것을 **아래쪽 시트**(화면 폭 전체 · 높이 약 38 %, 접기 가능)로 바꿨습니다 —
 * 하늘이 위쪽에 그대로 보이고, 칩이 한 줄에 더 많이 들어가 낮아집니다.
 *
 * 맞춘 값은 "코드로 복사"로 뽑아 `skyTuning.ts`의 DEFAULT_TUNING에 반영하는
 * 흐름입니다 — 튜닝 결과가 코드로 돌아가야 다음 실행에도 같은 하늘이 나옵니다.
 * (그래서 일부러 저장하지 않습니다. 기기에만 남으면 남들은 다른 하늘을 봅니다.)
 */
import React, { useEffect, useState, useCallback } from 'react';
import {
  StyleSheet,
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  PanResponder,
  Platform,
  Share,
  useWindowDimensions,
} from 'react-native';
import { RotateCcw, Code2, X, ChevronDown, ChevronUp } from '../ui/icons';
import {
  getTuning,
  setTuning,
  resetTuning,
  subscribeTuning,
  tuningAsCode,
  tuningDiff,
  TUNING_GROUPS,
  DEFAULT_TUNING,
  type SkyTuning,
  type TuningField,
} from '../../utils/weather/skyTuning';
import { useCelestialStore } from '../../store/useCelestialStore';
import { riversOn, setRiversOverride } from '../../utils/terrain/riverTrial';
import { roads3dOn, setRoads3dOverride } from '../../utils/terrain/roadTrial';
import { natureOn, nearDetailOn, setNatureOverride, setNearOverride } from '../../engine/scene/terrainLook';
import { volumetricStats } from '../../utils/perf/volumetricGovernor';
import * as Clipboard from 'expo-clipboard';
import * as FileSystem from 'expo-file-system/legacy';
import { perfCopyText } from '../../utils/perf/appPerf';
import { glCallReport } from '../../utils/perf/glCallStats';
import { nativeBakeBench, nativeBakeInfo } from '../../../modules/native-bake';
import { nativeStratiformSelfTest } from '../../engine';
import { nativeWaveSelfTest } from '../../engine';

/** 로딩 로그(JS 성능 로그 + 네이티브 셰이더 캐시 로그)를 클립보드로. */
async function copyLoadingLog(): Promise<void> {
  let native = '(네이티브 셰이더 캐시 로그 없음)';
  try {
    const path = `${FileSystem.cacheDirectory}exgl_programs/log.txt`;
    native = await FileSystem.readAsStringAsync(path);
  } catch {}
  let nb = `[네이티브 굽기 핵] ${nativeBakeInfo()}`;
  try {
    const r = await nativeBakeBench(512);
    if (r) nb += ` | 시험(512², sin×24): 1스레드 ${r.oneMs.toFixed(0)}ms, 여러 스레드 ${r.manyMs.toFixed(0)}ms, 검산 ${r.check.toFixed(4)}`;
  } catch (e) { nb += ` | 시험 실패 ${String(e)}`; }
  try { nb += `\n[네이티브 판구름 자가 점검] ${await nativeStratiformSelfTest()}`; } catch (e) { nb += `\n[네이티브 판구름 자가 점검] 실패 ${String(e)}`; }
  try { nb += `\n[네이티브 파동장 자가 점검] ${await nativeWaveSelfTest()}`; } catch (e) { nb += `\n[네이티브 파동장 자가 점검] 실패 ${String(e)}`; }
  await Clipboard.setStringAsync(`${perfCopyText()}\n\n${glCallReport()}\n\n${nb}\n\n[셰이더캐시 네이티브 로그]\n${native}`).catch(() => {});
}
import { exportSceneJob } from '../../engine';
import { globeAssetSummary, globeAssetDetail } from '../IsolineMap/globeAssetStatus';
import { getVolumetricStatus, subscribeVolumetricStatus, type VolumetricStatus } from '../../engine';
import {
  getCameraPerfState,
  subscribeCameraPerf,
  setCameraPerfEnabled,
  clearCameraPerfLogs,
  flushCameraSession,
} from '../../utils/perf/cameraPerfTrace';
// 볼륨 하늘 칩·상태 줄을 보입니다. 시험 화면(§123 VolumetricProbe, 가나자와·후쿠이 장면)은 2026-11-11 사용자 결정으로 패널에서 뺐습니다 — 앱 화면에서 위치를 바꿔 봅니다.
const VOL_DEV = true;

const TRACK_W = 148;

/**
 * 슬라이더 하나.
 *
 * `GenericSlider`를 쓰지 않는 이유: 여기서는 드래그 중에도 값이 **즉시**
 * 반영돼야 합니다(그게 이 패널의 전부입니다). 그리고 부모를 리렌더시키면
 * 3D 씬까지 다시 그려지므로, 값은 로컬 state로만 들고 스토어에는 직접 씁니다.
 */
const TuneSlider: React.FC<{
  field: TuningField;
  value: number;
  onChange: (v: number) => void;
}> = ({ field, value, onChange }) => {
  const [dragging, setDragging] = useState(false);
  const span = field.max - field.min;

  const setFromX = useCallback(
    (x: number) => {
      const t = Math.max(0, Math.min(1, x / TRACK_W));
      const raw = field.min + t * span;
      const snapped = Math.round(raw / field.step) * field.step;
      onChange(Math.max(field.min, Math.min(field.max, snapped)));
    },
    [field, span, onChange]
  );

  const pan = React.useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      // 패널 안에서는 씬 회전·탭 스와이프에 뺏기면 안 됩니다.
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: evt => {
        useCelestialStore.getState().setGestureBlocked(true);
        setDragging(true);
        setFromX(evt.nativeEvent.locationX);
      },
      onPanResponderMove: evt => setFromX(evt.nativeEvent.locationX),
      onPanResponderRelease: () => {
        useCelestialStore.getState().setGestureBlocked(false);
        setDragging(false);
      },
      onPanResponderTerminate: () => {
        useCelestialStore.getState().setGestureBlocked(false);
        setDragging(false);
      },
    })
  ).current;

  const frac = Math.max(0, Math.min(1, (value - field.min) / span));
  const changed = Math.abs(value - (DEFAULT_TUNING[field.key] as number)) > 1e-9;

  return (
    <View style={styles.row}>
      <View style={styles.rowHead}>
        <Text style={[styles.label, changed && styles.labelChanged]} numberOfLines={1}>
          {field.label}
          {field.live ? '' : ' ·재배치'}
        </Text>
        <Text style={[styles.value, changed && styles.valueChanged]}>
          {field.step >= 1 ? value.toFixed(0) : value.toFixed(2)}
        </Text>
      </View>
      <View style={styles.track} {...pan.panHandlers}>
        <View style={styles.trackBg} />
        <View style={[styles.trackFill, { width: frac * TRACK_W }]} />
        <View style={[styles.knob, { left: frac * TRACK_W - 6 }, dragging && styles.knobActive]} />
      </View>
      <Text style={styles.hint} numberOfLines={1}>{field.hint}</Text>
    </View>
  );
};

/**
 * §127 볼륨 하늘 기기 성능 줄 — 프레임 간격·구름 해상도·날씨 생성 시간을 띄우고, 품질 단계·최대 해상도·자동 조절을 고릅니다.
 * 기기에서 이 줄의 수치를 받아 기본값(low · ×0.5 · 자동)을 다시 정합니다.
 */
const VolumetricPerfRow: React.FC = () => {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick(n => n + 1), 500); return () => clearInterval(t); }, []);
  const q = useCelestialStore(s => s.skySettings.volumetricQuality ?? 'medium');
  const res = useCelestialStore(s => s.skySettings.volumetricRes ?? 0.5);
  const auto = useCelestialStore(s => s.skySettings.volumetricAutoRes ?? true);
  const groundGrain = useCelestialStore(s => s.skySettings.volumetricGroundGrain ?? 1);
  const antiAlias = useCelestialStore(s => s.skySettings.volumetricAntiAlias ?? false);
  const expoMetered = useCelestialStore(s => (s.skySettings.volumetricExposureMode ?? 'metered') === 'metered');
  const billow = useCelestialStore(s => s.skySettings.volumetricBillow ?? true);
  const fill = useCelestialStore(s => s.skySettings.volumetricFill ?? true);
  const farSun = useCelestialStore(s => s.skySettings.volumetricFarSun ?? true);
  const macroMode = useCelestialStore(s => s.skySettings.volumetricMacro ?? 1);
  const phys = useCelestialStore(s => !!s.skySettings.volumetricPhysics);
  const cloudSpeed = useCelestialStore(s => s.skySettings.volumetricCloudSpeed ?? 1);
  const cloudLife = useCelestialStore(s => s.skySettings.volumetricCloudLife ?? 1);
  const refine = useCelestialStore(s => s.skySettings.volumetricRefine ?? true);
  const solarSlopeLift = useCelestialStore(s => !!s.skySettings.solarSlopeLift);
  const terrainWaveLift = useCelestialStore(s => !!s.skySettings.terrainWaveLift);
  const toneChroma = useCelestialStore(s => !!s.skySettings.toneChroma);
  const cloudEnvTexture = useCelestialStore(s => !!s.skySettings.cloudEnvTexture);
  const satCloud = useCelestialStore(s => !!s.skySettings.volumetricSatCloud);
  const flow = useCelestialStore(s => s.skySettings.volumetricFlow ?? true);
  const flowUv = useCelestialStore(s => s.skySettings.volumetricFlowUv ?? true);
  const clampIn = useCelestialStore(s => s.skySettings.volumetricClampInscatter ?? true);
  const logMu = useCelestialStore(s => s.skySettings.volumetricIrradianceLogMu ?? true);
  const hazeGlowDiag = useCelestialStore(s => s.skySettings.hazeGlowDiag ?? 0);
  const set = useCelestialStore.getState().setSkySettings;
  const st = volumetricStats;
  const fps = st.frameMs > 0 ? Math.round(1000 / st.frameMs) : 0;
  const chip = (on: boolean) => [styles.volChip, on && styles.volChipOn];
  return (
    <View style={styles.volBox}>
      {/* 상태(준비 중·실패)는 위 볼륨 상태 줄이 띄웁니다 — 여기는 동작 중 수치만. */}
      {getVolumetricStatus().phase === 'running' && (
        <Text style={styles.volText} numberOfLines={2}>
          {`자체2P · ${fps}fps(${st.frameMs.toFixed(0)}ms) · 구름 ×${st.resScale.toFixed(2)} · 날씨 ${(st.weatherMs / 1000).toFixed(1)}s · 대기 ${(st.atmosMs / 1000).toFixed(0)}s${st.spectral ? '(15파장)' : '(3파장)'} · 텍스처 ${st.cloudSamplers || '?'}/${st.texUnits || '?'}${st.meterLum ? ` · 측광 L${st.meterLum.toFixed(3)} ×${st.meterGain.toFixed(2)}` : ''}`}
        </Text>
      )}
      {/* 품질 · 해상도 · 렌더 */}
      <Text style={styles.volSecLabel}>품질 · 해상도</Text>
      <View style={styles.volRow}>
        {(['low', 'medium', 'high'] as const).map(k => (
          <TouchableOpacity key={k} onPress={() => set({ volumetricQuality: k })} style={chip(q === k)}>
            <Text style={styles.volChipText}>{k[0].toUpperCase()}</Text>
          </TouchableOpacity>
        ))}
        <View style={{ width: 4 }} />
        {[0.25, 0.5, 0.75, 1].map(r => (
          <TouchableOpacity key={r} onPress={() => set({ volumetricRes: r })} style={chip(Math.abs(res - r) < 1e-3)}>
            <Text style={styles.volChipText}>{r === 1 ? '1' : r.toString().slice(1)}</Text>
          </TouchableOpacity>
        ))}
        <TouchableOpacity onPress={() => set({ volumetricAutoRes: !auto })} style={chip(auto)}>
          <Text style={styles.volChipText}>자동</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => set({ volumetricGroundGrain: groundGrain > 0 ? 0 : 1 })} style={chip(groundGrain > 0)}>
          <Text style={styles.volChipText}>땅 알갱이</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => set({ volumetricAntiAlias: !antiAlias })} style={chip(antiAlias)}>
          <Text style={styles.volChipText}>안티앨리어싱</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => set({ volumetricExposureMode: expoMetered ? 'table' : 'metered' })} style={chip(expoMetered)}>
          <Text style={styles.volChipText}>노출 측광</Text>
        </TouchableOpacity>
      </View>

      {/* 구름 렌더 */}
      <Text style={styles.volSecLabel}>구름</Text>
      <View style={styles.volRow}>
        <TouchableOpacity onPress={() => set({ volumetricBillow: !billow })} style={chip(billow)}>
          <Text style={styles.volChipText}>뭉게 혹</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => set({ volumetricFill: !fill })} style={chip(fill)}>
          <Text style={styles.volChipText}>흐린 날 채우기</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => set({ volumetricFarSun: !farSun })} style={chip(farSun)}>
          <Text style={styles.volChipText}>먼 구름 가림</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => set({ volumetricMacro: ((macroMode + 1) % 3) as 0 | 1 | 2 })} style={chip(macroMode > 0)}>
          <Text style={styles.volChipText}>{`운량 격자 ${macroMode}`}</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => set({ volumetricPhysics: !phys })} style={chip(phys)}>
          <Text style={styles.volChipText}>물리 밀도</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => set({ volumetricCloudSpeed: cloudSpeed > 0.9 ? 0.5 : cloudSpeed > 0.4 ? 0.25 : 1 })} style={chip(cloudSpeed < 0.99)}>
          <Text style={styles.volChipText}>{`구름 속도 ×${cloudSpeed}`}</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => set({ volumetricCloudLife: cloudLife < 0.9 ? 1 : cloudLife < 1.5 ? 2 : cloudLife < 3 ? 4 : 0.5 })} style={chip(cloudLife !== 1)}>
          <Text style={styles.volChipText}>{`구름 수명 ×${cloudLife}`}</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => set({ volumetricRefine: !refine })} style={chip(refine)}>
          <Text style={styles.volChipText}>알갱이 다듬기</Text>
        </TouchableOpacity>
      </View>

      {/* 실험 (지형 · 조건부) */}
      <Text style={styles.volSecLabel}>실험 (지형 · 조건부)</Text>
      <View style={styles.volRow}>
        <TouchableOpacity onPress={() => set({ solarSlopeLift: !solarSlopeLift })} style={chip(solarSlopeLift)}>
          <Text style={styles.volChipText}>햇빛 사면 상승(산)</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => set({ terrainWaveLift: !terrainWaveLift })} style={chip(terrainWaveLift)}>
          <Text style={styles.volChipText}>지형 산악파(산)</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => set({ toneChroma: !toneChroma })} style={chip(toneChroma)}>
          <Text style={styles.volChipText}>채도 보존 톤(노을)</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => set({ cloudEnvTexture: !cloudEnvTexture })} style={chip(cloudEnvTexture)}>
          <Text style={styles.volChipText}>구름 환경 질감</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => set({ volumetricSatCloud: !satCloud })} style={chip(satCloud)}>
          <Text style={styles.volChipText}>위성 구름</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => set({ volumetricFlow: !flow })} style={chip(flow)}>
          <Text style={styles.volChipText}>흐름</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => set({ volumetricFlowUv: !flowUv })} style={chip(flowUv)}>
          <Text style={styles.volChipText}>층별 바람</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => set({ volumetricClampInscatter: !clampIn })} style={chip(clampIn)}>
          <Text style={styles.volChipText}>산란 자르기</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => set({ volumetricIrradianceLogMu: !logMu })} style={chip(logMu)}>
          <Text style={styles.volChipText}>박명 조도</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => { setRiversOverride(!riversOn()); tick(n => n + 1); }} style={chip(riversOn())}>
          <Text style={styles.volChipText}>river</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => { setRoads3dOverride(!roads3dOn()); tick(n => n + 1); }} style={chip(roads3dOn())}>
          <Text style={styles.volChipText}>roads3d</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => { setNearOverride(!nearDetailOn()); tick(n => n + 1); }} style={chip(nearDetailOn())}>
          <Text style={styles.volChipText}>near</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => { setNatureOverride(!natureOn()); tick(n => n + 1); }} style={chip(natureOn())}>
          <Text style={styles.volChipText}>nature</Text>
        </TouchableOpacity>
      </View>

      {/* 진단 · 도구 */}
      <Text style={styles.volSecLabel}>진단 · 도구</Text>
      <View style={styles.volRow}>
        <TouchableOpacity onPress={() => set({ hazeGlowDiag: (hazeGlowDiag + 1) % 9 })} style={chip(hazeGlowDiag > 0)}>
          <Text style={styles.volChipText}>번짐 진단 {['끔', '1 연무직사', '2 지형앞산란', '3 지평선강조', '4 구름안개', '5 1~4 모두', '6 밤지면광', '7 NaN 자홍', '8 지형 초록'][hazeGlowDiag]}</Text>
        </TouchableOpacity>
        {globeAssetSummary() && (
          <TouchableOpacity onPress={() => { Share.share({ message: globeAssetDetail() }).catch(() => {}); }} style={styles.volChip}>
            <Text style={styles.volChipText}>{globeAssetSummary()}</Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity onPress={() => { const j = exportSceneJob(); Share.share({ message: j ?? '장면 없음(볼륨 하늘이 아직 안 만들어짐)' }).catch(() => {}); }} style={styles.volChip}>
          <Text style={styles.volChipText}>장면 내보내기</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => { copyLoadingLog(); }} style={styles.volChip}>
          <Text style={styles.volChipText}>로딩 로그 복사</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

/**
 * 카메라 이동 연산 프로파일러 & 버벅임(Spike) 로그 뷰어.
 * 카메라 회전·핀치 줌·조이스틱 이동·고도 슬라이더 조작 중 각 단계별 소요 시간(ms)과
 * 스파이크 프레임을 콘솔(`[CamPerf]`) 및 화면에 실시간 기록합니다.
 */
const CameraPerfBox: React.FC = () => {
  const [perf, setPerf] = useState(getCameraPerfState);
  const [showLogs, setShowLogs] = useState(false);

  useEffect(() => {
    const unsub = subscribeCameraPerf(() => setPerf(getCameraPerfState()));
    const timer = setInterval(() => setPerf(getCameraPerfState()), 600);
    return () => {
      unsub();
      clearInterval(timer);
    };
  }, []);

  const sum = perf.lastSummary;
  const st = sum?.stages;
  const c = sum?.counts;

  return (
    <View style={styles.camPerfBox}>
      <View style={styles.camPerfHead}>
        <Text style={styles.camPerfTitle}>
          {`카메라 이동 로그 ${perf.activeFrames > 0 ? `(기록중 ${perf.activeFrames}f)` : sum ? `(#${sum.sessionId} · ${sum.frames}f)` : '(대기)'}`}
        </Text>
        <View style={{ flex: 1 }} />
        <TouchableOpacity
          onPress={() => setCameraPerfEnabled(!perf.enabled)}
          style={[styles.volChip, perf.enabled && styles.camPerfChipOn]}
        >
          <Text style={styles.volChipText}>{perf.enabled ? '기록 ON' : 'OFF'}</Text>
        </TouchableOpacity>
        {perf.activeFrames > 0 && (
          <TouchableOpacity
            onPress={() => flushCameraSession('manual')}
            style={styles.volChip}
          >
            <Text style={styles.volChipText}>요약</Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity
          onPress={() => setShowLogs(v => !v)}
          style={[styles.volChip, showLogs && styles.volChipOn]}
        >
          <Text style={styles.volChipText}>로그</Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => clearCameraPerfLogs()}
          style={styles.volChip}
        >
          <Text style={styles.volChipText}>초기화</Text>
        </TouchableOpacity>
      </View>

      {sum && st && c ? (
        <>
          <Text style={styles.camPerfSummary} selectable>
            {`${sum.avgFps.toFixed(1)}fps (p95 ${sum.low1Fps.toFixed(1)}fps · max ${st.dt.max.toFixed(1)}ms) · 끊김(>33ms) ${sum.spikes33}회 / (>50ms) ${sum.spikes50}회`}
          </Text>
          <Text style={styles.camPerfStages} selectable>
            {`평균/최대(ms): 공백(React·대기) ${st.jsGap.avg.toFixed(1)}/${st.jsGap.max.toFixed(1)} · CPU합 ${st.cpuTotal.avg.toFixed(1)}/${st.cpuTotal.max.toFixed(1)}\n` +
             `지형MRT ${st.terrainMrt.avg.toFixed(1)}/${st.terrainMrt.max.toFixed(1)} · 볼륨구름 ${st.volRender.avg.toFixed(1)}/${st.volRender.max.toFixed(1)} · 합성 ${st.composer.avg.toFixed(1)}/${st.composer.max.toFixed(1)}\n` +
             `씬갱신 ${st.updateScene.avg.toFixed(1)}/${st.updateScene.max.toFixed(1)} · 그림자굽기 ${st.bake.avg.toFixed(1)}/${st.bake.max.toFixed(1)} · GL제출 ${st.glFlush.avg.toFixed(1)}/${st.glFlush.max.toFixed(1)}\n` +
             `자세 ${st.pose.avg.toFixed(1)}/${st.pose.max.toFixed(1)} · 볼륨동기 ${st.volSync.avg.toFixed(1)}/${st.volSync.max.toFixed(1)} · 라벨 ${st.labels.avg.toFixed(1)}/${st.labels.max.toFixed(1)}\n` +
             `씬갱신 안(최대): 대기·해달 ${st.updAtm.max.toFixed(1)} · 유니폼 ${st.updUni.max.toFixed(1)} · 별·궤적 ${st.updStar.max.toFixed(1)} · 구름 ${st.updCld.max.toFixed(1)}`}
          </Text>
          <Text style={styles.camPerfCounts} selectable>
            {`횟수: 지형MRT ${c.terrainMrtRendered}/${sum.frames} · 씬갱신 ${c.updateSceneRuns} · 능선굽기 ${c.ridgeBakes} · 3D가로등 ${c.lamp3DRebuilds} · React(방위 ${c.reactAzElSyncs}, 줌 ${c.reactFovZoomSyncs}, 라벨 ${c.reactLabelSyncs})`}
          </Text>
        </>
      ) : (
        <Text style={styles.camPerfHint}>
          화면을 드래그·핀치 줌·조이스틱 이동하면 프레임별 계산 시간과 끊김 원인이 자동 기록됩니다.
        </Text>
      )}

      {showLogs && perf.recentLogs.length > 0 && (
        <ScrollView
          style={styles.camPerfLogScroll}
          nestedScrollEnabled
          onScrollBeginDrag={() => useCelestialStore.getState().setGestureBlocked(true)}
          onScrollEndDrag={() => useCelestialStore.getState().setGestureBlocked(false)}
        >
          <Text style={styles.camPerfLogText} selectable>
            {perf.recentLogs.slice(-24).join('\n')}
          </Text>
        </ScrollView>
      )}
    </View>
  );
};

export const DevTuningPanel: React.FC<{ visible: boolean; onClose: () => void }> = ({
  visible,
  onClose,
}) => {
  const [tuning, setLocal] = useState<SkyTuning>(getTuning());
  const [showCode, setShowCode] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const { height: winH } = useWindowDimensions();
  // §126.7 볼륨 하늘 — 레거시 하늘 제거로 항상 활성화
  const volumetricSky = true;

  // 볼륨 하늘 상태(준비 중·동작·실패 이유) — 폰에서는 콘솔을 못 보니 여기 보여 줍니다.
  const [volStatus, setVolStatus] = useState<VolumetricStatus>(getVolumetricStatus());
  const [, setTick] = useState(0);

  useEffect(() => subscribeTuning(setLocal), []);
  useEffect(() => subscribeVolumetricStatus(setVolStatus), []);
  // 준비 중에는 경과 초를 1초마다 갱신합니다.
  useEffect(() => {
    if (!visible || volStatus.phase !== 'creating') return;
    const id = setInterval(() => setTick(t => t + 1), 1000);
    return () => clearInterval(id);
  }, [visible, volStatus.phase]);

  if (!visible) return null;

  const volLine = !VOL_DEV ? null
    : volStatus.phase === 'creating' ? `볼륨: 준비 중 ${Math.round((Date.now() - volStatus.sinceMs) / 1000)}초`
    : volStatus.phase === 'running' ? `볼륨: 동작 중${volStatus.summary ? ' · ' + volStatus.summary : ''}`
    : volStatus.phase === 'failed' ? `볼륨 실패 — ${volStatus.error ?? '이유 모름'} (VOL 을 껐다 켜면 다시 시도)`
    : volumetricSky ? '볼륨: 대기 중' : '볼륨: 꺼짐';

  const changedCount = Object.keys(tuningDiff()).length;

  const gestureLock = {
    onScrollBeginDrag: () => useCelestialStore.getState().setGestureBlocked(true),
    onScrollEndDrag: () => useCelestialStore.getState().setGestureBlocked(false),
  };

  return (
    // 아래쪽 시트 — 하늘(위쪽)을 덜 가리게 화면 폭 전체 · 높이 약 38 %(접으면 한 줄). 내용 전체가 스크롤됩니다.
    <View style={[styles.panel, !collapsed && { maxHeight: Math.round(winH * 0.38) }]} pointerEvents="box-none">
      <View style={styles.card}>
        {/* 한 줄: 제목 · 변경 수 · 도구 · 접기 · 닫기 */}
        <View style={styles.header}>
          <Text style={styles.title}>개발자 튜닝</Text>
          <Text style={styles.badge}>{changedCount > 0 ? `${changedCount}개 변경` : '기본값'}</Text>
          <View style={{ flex: 1 }} />
          <TouchableOpacity onPress={() => setShowCode(v => !v)} style={styles.iconBtn} accessibilityLabel="코드로 보기">
            <Code2 size={13} color={showCode ? '#34D399' : '#94A3B8'} />
          </TouchableOpacity>
          <TouchableOpacity onPress={resetTuning} style={styles.iconBtn} accessibilityLabel="기본값으로">
            <RotateCcw size={13} color="#94A3B8" />
          </TouchableOpacity>
          <TouchableOpacity onPress={() => setCollapsed(v => !v)} style={styles.iconBtn} accessibilityLabel={collapsed ? '펼치기' : '접기'}>
            {collapsed ? <ChevronUp size={16} color="#E2E8F0" /> : <ChevronDown size={16} color="#E2E8F0" />}
          </TouchableOpacity>
          <TouchableOpacity onPress={onClose} style={styles.iconBtn} accessibilityLabel="개발자 튜닝 닫기" hitSlop={8}>
            <X size={16} color="#E2E8F0" />
          </TouchableOpacity>
        </View>

        {!collapsed && (
          <ScrollView style={styles.scroll} showsVerticalScrollIndicator={false} {...gestureLock}>
            {volLine && (
              <Text style={[styles.volLine, volStatus.phase === 'failed' && { color: '#FCA5A5' }]} selectable>
                {volLine}
              </Text>
            )}

            {VOL_DEV && volumetricSky && <VolumetricPerfRow />}
            <CameraPerfBox />

            {/* 맞춘 값을 소스에 되돌리기 위한 출력.
                클립보드 의존성을 넣지 않고, 길게 눌러 선택 복사할 수 있게 둡니다. */}
            {showCode && (
              <View style={styles.codeBox}>
                <Text style={styles.codeText} selectable>
                  {tuningAsCode()}
                </Text>
              </View>
            )}

            {TUNING_GROUPS.map(g => (
              <View key={g.title} style={styles.group}>
                <Text style={styles.groupTitle}>{g.title}</Text>
                {g.fields.map(f => (
                  <TuneSlider
                    key={f.key}
                    field={f}
                    value={tuning[f.key] as number}
                    onChange={v => setTuning({ [f.key]: v } as Partial<SkyTuning>)}
                  />
                ))}
              </View>
            ))}
            <View style={{ height: 16 }} />
          </ScrollView>
        )}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  // 아래쪽 시트 — 위쪽의 하늘이 바뀌는 걸 봐야 조정이 됩니다. 높이는 렌더에서 화면의 38 %로 묶음.
  panel: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 40,
  },
  card: {
    flexShrink: 1,
    backgroundColor: 'rgba(6, 10, 20, 0.92)',
    borderTopWidth: 1,
    borderTopColor: 'rgba(148, 163, 184, 0.25)',
    borderTopLeftRadius: 0,
    borderTopRightRadius: 0,
    paddingHorizontal: 12,
    paddingTop: 8,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginBottom: 6,
  },
  title: { fontSize: 12, fontWeight: '900', color: '#F1F5F9' },
  volBox: { marginBottom: 6, padding: 5, borderRadius: 0, backgroundColor: 'rgba(52,211,153,0.10)' },
  volText: { fontSize: 9, fontWeight: '700', color: '#A7F3D0', fontVariant: ['tabular-nums'] },
  volSecLabel: { fontSize: 8, fontWeight: '800', color: '#6EE7B7', marginTop: 5, marginBottom: 1, letterSpacing: 0.4 },
  volRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', marginTop: 2, gap: 3 },
  volChip: { paddingHorizontal: 4, paddingVertical: 2, borderRadius: 0, backgroundColor: 'rgba(148,163,184,0.18)' },
  volChipOn: { backgroundColor: 'rgba(52,211,153,0.45)' },
  volChipText: { fontSize: 9, fontWeight: '800', color: '#E2E8F0' },
  camPerfBox: {
    marginBottom: 6,
    padding: 5,
    borderRadius: 0,
    backgroundColor: 'rgba(56, 189, 248, 0.10)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.25)',
  },
  camPerfHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    marginBottom: 3,
  },
  camPerfTitle: {
    fontSize: 9,
    fontWeight: '900',
    color: '#7DD3FC',
    fontVariant: ['tabular-nums'],
  },
  camPerfChipOn: {
    backgroundColor: 'rgba(56, 189, 248, 0.45)',
  },
  camPerfSummary: {
    fontSize: 8.5,
    fontWeight: '800',
    color: '#FDE68A',
    fontVariant: ['tabular-nums'],
    marginBottom: 2,
  },
  camPerfStages: {
    fontSize: 8,
    lineHeight: 11.5,
    color: '#E2E8F0',
    fontVariant: ['tabular-nums'],
    marginBottom: 2,
  },
  camPerfCounts: {
    fontSize: 8,
    lineHeight: 11,
    color: '#93C5FD',
    fontVariant: ['tabular-nums'],
  },
  camPerfHint: {
    fontSize: 8,
    color: '#94A3B8',
  },
  camPerfLogScroll: {
    maxHeight: 110,
    marginTop: 4,
    padding: 4,
    borderRadius: 0,
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
  },
  camPerfLogText: {
    fontSize: 7.8,
    lineHeight: 11,
    color: '#BAE6FD',
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  badge: { fontSize: 9, fontWeight: '700', color: '#64748B' },
  iconBtn: { padding: 4 },
  volLine: { fontSize: 9, color: '#94A3B8', marginBottom: 6 },
  codeBox: {
    maxHeight: 130,
    backgroundColor: 'rgba(0,0,0,0.45)',
    borderRadius: 0,
    padding: 6,
    marginBottom: 6,
  },
  codeText: {
    fontSize: 9,
    lineHeight: 13,
    color: '#86EFAC',
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  // 내용 높이만큼 자라되 패널 maxHeight 에 걸리면 줄어 스크롤(flex: 1 은 부모가 내용 기준 높이일 때 0 으로 접힘).
  scroll: { flexGrow: 0, flexShrink: 1 },
  group: { marginBottom: 10 },
  groupTitle: {
    fontSize: 9,
    fontWeight: '900',
    color: '#38BDF8',
    letterSpacing: 1,
    marginBottom: 4,
  },
  row: { marginBottom: 9 },
  rowHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  label: { fontSize: 10, fontWeight: '700', color: '#CBD5E1', flex: 1 },
  labelChanged: { color: '#FBBF24' },
  value: {
    fontSize: 10,
    fontWeight: '900',
    color: '#94A3B8',
    fontVariant: ['tabular-nums'],
  },
  valueChanged: { color: '#FBBF24' },
  track: {
    width: TRACK_W,
    height: 22,
    justifyContent: 'center',
    marginTop: 2,
  },
  trackBg: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 3,
    borderRadius: 0,
    backgroundColor: 'rgba(148,163,184,0.28)',
  },
  trackFill: {
    position: 'absolute',
    left: 0,
    height: 3,
    borderRadius: 0,
    backgroundColor: '#38BDF8',
  },
  knob: {
    position: 'absolute',
    width: 12,
    height: 12,
    borderRadius: 0,
    backgroundColor: '#F8FAFC',
  },
  knobActive: { backgroundColor: '#38BDF8', transform: [{ scale: 1.3 }] },
  hint: { fontSize: 8.5, color: '#64748B', marginTop: 1 },
});
