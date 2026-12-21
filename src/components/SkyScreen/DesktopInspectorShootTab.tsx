/**
 * DesktopInspectorShootTab.tsx — 데스크탑 인스펙터 '촬영' 탭.
 *
 * 일반(수동 셔터·장노출·ISO·WB) · 천체(별궤적/장노출) · 타임랩스 설정과 미리보기를
 * 3D 뷰포트를 가리지 않고 실시간으로 조작합니다.
 */
import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Moon, Play, RotateCcw, Square, Sun, Timer } from '../ui/icons';
import { AstroForecastBanner } from '../AstroCamera/AstroForecastBanner';
import { AstroSettingsPanel } from '../AstroCamera/AstroSettingsPanel';
import { TimelapsePanel } from '../AstroCamera/TimelapsePanel';
import { mono as monoFont } from '../../theme/tokens';
import { L3, type Language } from '../../utils/ui/i18n';
import {
  PHOTO_WB_CHOICES,
  photoWbLabel,
  type ExposureAdvice,
  type PhotoWbPreset,
} from '../../utils/photo/exposureAdvice';
import { planTimelapse, type TimelapsePlan } from '../../utils/photo/timelapsePlan';
import type { AstroCameraCapabilities } from '../../../modules/astro-camera';
import type { AstroWindowAnalysis } from '../../utils/astronomy/astroForecast';
import type { AstroSettingsState, AstroShotSummary } from '../../utils/photo/astroCameraUi';
import type { SandboxShootMode } from './SandboxShootPanel';

export interface DesktopInspectorShootTabProps {
  language: Language;
  mode: SandboxShootMode;
  onChangeMode: (next: SandboxShootMode) => void;
  manualShutterS: number | null;
  onChangeShutter: (next: number | null) => void;
  manualIso: number | null;
  onChangeIso: (next: number | null) => void;
  manualWb: PhotoWbPreset | null;
  onChangeWb: (next: PhotoWbPreset | null) => void;
  expoAdvice: ExposureAdvice | null;
  astroSettings: AstroSettingsState;
  onChangeAstroSettings: React.Dispatch<React.SetStateAction<AstroSettingsState>>;
  astroSummary: AstroShotSummary;
  astroCaps: AstroCameraCapabilities;
  astroAnalysis: AstroWindowAnalysis | null;
  events: { sunrise: number | null; sunset: number | null };
  nowMs: number;
  tzHours: number;
  sunAltAt: (ms: number) => number;
  timelapsePlan: TimelapsePlan | null;
  onChangeTimelapsePlan: (plan: TimelapsePlan) => void;
  tlPreviewing: boolean;
  tlClock: string;
  onStartTlPreview: (plan: TimelapsePlan, startMs: number, endMs: number) => void;
  onStopTlPreview: () => void;
}

const SHUTTER_OPTIONS: readonly number[] = [
  1 / 1000, 1 / 250, 1 / 60, 1 / 15, 1 / 4, 1, 2, 4, 8, 15, 30,
];

const ISO_OPTIONS: readonly number[] = [100, 200, 400, 800, 1600, 3200, 6400, 12800];

export function formatShutterShort(sec: number): string {
  if (sec >= 1) return `${Number.isInteger(sec) ? sec : sec.toFixed(1)}s`;
  const denom = Math.round(1 / sec);
  return `1/${denom}s`;
}

export const DesktopInspectorShootTab: React.FC<DesktopInspectorShootTabProps> = ({
  language,
  mode,
  onChangeMode,
  manualShutterS,
  onChangeShutter,
  manualIso,
  onChangeIso,
  manualWb,
  onChangeWb,
  expoAdvice,
  astroSettings,
  onChangeAstroSettings,
  astroSummary,
  astroCaps,
  astroAnalysis,
  events,
  nowMs,
  tzHours,
  sunAltAt,
  timelapsePlan,
  onChangeTimelapsePlan,
  tlPreviewing,
  tlClock,
  onStartTlPreview,
  onStopTlPreview,
}) => {
  const hasPhotoOverride =
    manualShutterS != null || manualIso != null || (manualWb != null && manualWb !== 'auto');
  const isLongExp = mode === 'photo' && manualShutterS != null && manualShutterS >= 4;

  const modes: Array<{ id: SandboxShootMode; label: string; Icon: any }> = [
    { id: 'photo', label: L3(language, '일반', 'Photo', '通常'), Icon: Sun },
    { id: 'astro', label: L3(language, '천체', 'Astro', '天体'), Icon: Moon },
    { id: 'timelapse', label: L3(language, '타임랩스', 'Timelapse', 'タイムラプス'), Icon: Timer },
  ];

  const handleToggleTlPreview = () => {
    if (tlPreviewing) {
      onStopTlPreview();
      return;
    }
    const plan =
      timelapsePlan ?? planTimelapse({ totalMin: 60, videoSec: 10, fps: 30, kind: 'plain', stackSize: 1 });
    onStartTlPreview(plan, nowMs, nowMs + plan.totalMin * 60_000);
  };

  return (
    <View style={styles.root}>
      {/* 촬영 모드 선택 */}
      <View style={styles.modeRow}>
        {modes.map(({ id, label, Icon }) => {
          const active = mode === id;
          return (
            <TouchableOpacity
              key={id}
              style={[styles.modeBtn, active && styles.modeBtnActive]}
              activeOpacity={0.75}
              onPress={() => onChangeMode(id)}
            >
              <Icon size={12} color={active ? '#0F172A' : '#CBD5E1'} />
              <Text style={[styles.modeText, active && styles.modeTextActive]} numberOfLines={1}>
                {label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {mode === 'photo' ? (
        <View style={styles.section}>
          <View style={styles.sectionHead}>
            <Text style={styles.sectionTitle}>
              {L3(language, '셔터 속도 · 장노출', 'Shutter & Long Exposure', 'シャッター・長露光')}
            </Text>
            {hasPhotoOverride ? (
              <TouchableOpacity
                style={styles.resetBtn}
                activeOpacity={0.75}
                onPress={() => {
                  onChangeShutter(null);
                  onChangeIso(null);
                  onChangeWb(null);
                }}
              >
                <RotateCcw size={11} color="#CBD5E1" />
                <Text style={styles.resetText}>{L3(language, '자동', 'Auto', '自動')}</Text>
              </TouchableOpacity>
            ) : null}
          </View>

          {expoAdvice ? (
            <View style={styles.meterBar}>
              <Text style={styles.meterLabel}>{L3(language, '적정 노출 참고', 'Meter', '露出目安')}</Text>
              <Text style={styles.meterVal}>
                {`ISO ${expoAdvice.iso} · ${formatShutterShort(expoAdvice.shutterS)}`}
              </Text>
            </View>
          ) : null}

          <View style={styles.pillRow}>
            <TouchableOpacity
              style={[styles.pill, manualShutterS == null && styles.pillActive]}
              activeOpacity={0.75}
              onPress={() => onChangeShutter(null)}
            >
              <Text style={[styles.pillText, manualShutterS == null && styles.pillTextActive]}>
                {L3(language, '자동', 'Auto', '自動')}
              </Text>
            </TouchableOpacity>
            {SHUTTER_OPTIONS.map((sec) => {
              const active = manualShutterS != null && Math.abs(manualShutterS - sec) < Math.max(0.0005, sec * 0.05);
              return (
                <TouchableOpacity
                  key={sec}
                  style={[styles.pill, sec >= 4 && styles.longExpPill, active && styles.pillActive]}
                  activeOpacity={0.75}
                  onPress={() => onChangeShutter(sec)}
                >
                  <Text style={[styles.pillText, styles.monoText, active && styles.pillTextActive]}>
                    {formatShutterShort(sec)}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <Text style={[styles.hintText, isLongExp && styles.hintActive]}>
            {isLongExp
              ? L3(
                  language,
                  `${formatShutterShort(manualShutterS!)} 장노출 활성 — 구름이 바람 방향으로 부드럽게 흐르도록 자동 합성합니다.`,
                  `${formatShutterShort(manualShutterS!)} long exposure active — clouds smoothly streak along wind flow.`,
                  `${formatShutterShort(manualShutterS!)} 長露光中 — 雲が風向に沿って滑らかに流れます。`,
                )
              : L3(
                  language,
                  '4초 이상을 선택하면 구름 장노출 합성이 자동으로 켜집니다.',
                  'Selecting 4s or longer automatically enables cloud long-exposure stacking.',
                  '4秒以上を選ぶと雲の長露光合成が自動で有効になります。',
                )}
          </Text>

          <Text style={[styles.sectionTitle, { marginTop: 4 }]}>ISO</Text>
          <View style={styles.pillRow}>
            <TouchableOpacity
              style={[styles.pill, manualIso == null && styles.pillActive]}
              activeOpacity={0.75}
              onPress={() => onChangeIso(null)}
            >
              <Text style={[styles.pillText, manualIso == null && styles.pillTextActive]}>
                {L3(language, '자동', 'Auto', '自動')}
              </Text>
            </TouchableOpacity>
            {ISO_OPTIONS.map((iso) => {
              const active = manualIso === iso;
              return (
                <TouchableOpacity
                  key={iso}
                  style={[styles.pill, active && styles.pillActive]}
                  activeOpacity={0.75}
                  onPress={() => onChangeIso(iso)}
                >
                  <Text style={[styles.pillText, styles.monoText, active && styles.pillTextActive]}>
                    {String(iso)}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <Text style={[styles.sectionTitle, { marginTop: 4 }]}>
            {L3(language, '화이트밸런스 (WB)', 'White Balance', 'ホワイトバランス')}
          </Text>
          <View style={styles.pillRow}>
            {PHOTO_WB_CHOICES.map((wb) => {
              const active = wb === 'auto' ? manualWb == null || manualWb === 'auto' : manualWb === wb;
              return (
                <TouchableOpacity
                  key={String(wb)}
                  style={[styles.pill, active && styles.pillActive]}
                  activeOpacity={0.75}
                  onPress={() => onChangeWb(wb === 'auto' ? null : wb)}
                >
                  <Text style={[styles.pillText, active && styles.pillTextActive]}>
                    {photoWbLabel(wb, language)}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>
      ) : null}

      {mode === 'astro' ? (
        <View style={styles.section}>
          <AstroForecastBanner
            analysis={astroAnalysis}
            durationSec={astroSettings.durationSec}
            language={language}
          />
          <AstroSettingsPanel
            settings={astroSettings}
            onChange={onChangeAstroSettings}
            summary={astroSummary}
            caps={astroCaps}
            language={language}
          />
        </View>
      ) : null}

      {mode === 'timelapse' ? (
        <View style={styles.section}>
          <TouchableOpacity
            style={[styles.tlPreviewBtn, tlPreviewing && styles.tlPreviewBtnActive]}
            activeOpacity={0.75}
            onPress={handleToggleTlPreview}
          >
            {tlPreviewing ? (
              <Square size={12} color="#0F172A" fill="#0F172A" />
            ) : (
              <Play size={12} color="#7DD3FC" />
            )}
            <Text style={[styles.tlPreviewText, tlPreviewing && styles.tlPreviewTextActive]}>
              {tlPreviewing
                ? `${L3(language, '타임랩스 미리보기 정지', 'Stop Timelapse Preview', 'プレビュー停止')} · ${tlClock}`
                : L3(language, '타임랩스 미리보기 재생', 'Play Timelapse Preview', 'タイムラプス再生')}
            </Text>
          </TouchableOpacity>

          {(timelapsePlan?.kind ?? 'plain') !== 'plain' ? (
            <AstroForecastBanner
              analysis={astroAnalysis}
              durationSec={(timelapsePlan?.totalMin ?? 60) * 60}
              language={language}
            />
          ) : null}

          <TimelapsePanel
            inline
            visible
            language={language}
            events={events}
            nowMs={nowMs}
            tzHours={tzHours}
            sunAltAt={sunAltAt}
            initialPlan={timelapsePlan}
            onPlanChange={onChangeTimelapsePlan}
            onClose={() => {}}
          />
        </View>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  root: { gap: 14 },
  modeRow: { flexDirection: 'row', gap: 5 },
  modeBtn: {
    flex: 1,
    height: 30,
    borderRadius: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    backgroundColor: 'rgba(30, 41, 59, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.18)',
  },
  modeBtnActive: { backgroundColor: '#38BDF8', borderColor: '#7DD3FC' },
  modeText: { fontSize: 11.5, fontWeight: '700', color: '#CBD5E1' },
  modeTextActive: { color: '#0F172A' },
  section: { gap: 9 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sectionTitle: {
    fontSize: 11,
    fontWeight: '800',
    color: '#94A3B8',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  resetBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: 'rgba(30, 41, 59, 0.8)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.2)',
  },
  resetText: { fontSize: 10.5, fontWeight: '700', color: '#CBD5E1' },
  meterBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.14)',
  },
  meterLabel: { fontSize: 11, fontWeight: '600', color: '#94A3B8' },
  meterVal: {
    fontFamily: monoFont,
    fontSize: 11,
    fontWeight: '700',
    color: '#E2E8F0',
    fontVariant: ['tabular-nums'],
  },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 5 },
  pill: {
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 7,
    backgroundColor: 'rgba(30, 41, 59, 0.65)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.16)',
  },
  longExpPill: { borderColor: 'rgba(56, 189, 248, 0.28)' },
  pillActive: { backgroundColor: 'rgba(56, 189, 248, 0.22)', borderColor: '#38BDF8' },
  pillText: { fontSize: 11, fontWeight: '600', color: '#CBD5E1' },
  monoText: { fontFamily: monoFont, fontVariant: ['tabular-nums'] },
  pillTextActive: { color: '#7DD3FC', fontWeight: '700' },
  hintText: { fontSize: 10.5, lineHeight: 15, color: '#94A3B8' },
  hintActive: { color: '#7DD3FC' },
  tlPreviewBtn: {
    height: 34,
    borderRadius: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: 'rgba(56, 189, 248, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.42)',
  },
  tlPreviewBtnActive: { backgroundColor: '#F59E0B', borderColor: '#FCD34D' },
  tlPreviewText: { fontSize: 11.5, fontWeight: '700', color: '#7DD3FC' },
  tlPreviewTextActive: { color: '#0F172A' },
});
