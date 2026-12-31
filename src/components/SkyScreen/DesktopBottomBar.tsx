/**
 * DesktopBottomBar.tsx — 데스크탑 웹 전용 하단 통합 플로팅 바.
 *
 * 1행: 기상 요약 · 줌/눈높이/노출 빠른 스텝퍼 · 일출/일몰 점프 · 장면 · 인스펙터 토글
 * 2행: 날짜 이동 · 지금(LIVE) · 재생/일시정지 · 24시간 인터랙티브 타임라인 스크러버
 */
import React, { useCallback, useEffect, useRef } from 'react';
import { Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Aperture, Calendar, ChevronLeft, ChevronRight, Play, SlidersHorizontal, Sun, Sunset, Timer } from '../ui/icons';
import { useCelestialStore } from '../../store/useCelestialStore';
import { clamp01 } from '../../utils/math';
import { formatTempHumidity, weatherKind, type WeatherKind, type WeatherObs } from '../../utils/weather/weatherSummary';
import { tToValue } from '../../utils/scene/sandboxDials';
import { roundSpaceDist, type ViewStage } from '../../utils/scene/stageDialConfig';
import { L3 } from '../../utils/ui/i18n';
import { mono as monoFont } from '../../theme/tokens';
import {
  SAT_RANGE,
  SPACE_RANGE,
  T_GROUND_LOCK,
  T_GROUND_MAX,
  T_MAX,
  T_SAT_MAX,
  progressFromState,
  tToGroundEye,
} from './AltitudeEdgeRail';
import { AltitudeRulerPopover, ExposureRulerPopover, ZoomRulerPopover } from './DesktopRulerPopover';
import { DesktopStepperChip as StepperChip } from './DesktopStepperChip';

type Lang = 'ko' | 'en' | 'ja';

export interface DesktopBottomBarProps {
  language: Lang;
  tz: number;
  timeMs: number;
  live: boolean;
  playing: boolean;
  sunriseMs: number | null;
  sunsetMs: number | null;
  teleX: number;
  eyeH: number;
  exposureEv: number;
  viewStage?: ViewStage;
  satAltKm?: number;
  globeDistKm?: number;
  inspectorOpen: boolean;
  shootOpen: boolean;
  shootSummary: string;
  opticsOpen: boolean;
  opticsSummary: string;
  weatherObs: WeatherObs | null;
  onSlideStart: (kind: 'time' | 'date') => void;
  onPickTime: (ms: number, kind: 'time' | 'date') => void;
  onSlideEnd: (kind: 'time' | 'date') => void;
  onNow: () => void;
  onTogglePlay: () => void;
  onOpenCalendar?: () => void;
  onOpenShoot: () => void;
  onOpenOptics: () => void;
  onToggleInspector: () => void;
  onChangeZoom: (next: number) => void;
  onChangeEyeH: (next: number) => void;
  onChangeExposure: (next: number) => void;
  onEnterSatellite?: () => void;
  onEnterSpace?: () => void;
  onLandToGround?: () => void;
  onSatelliteDial?: (patch: { altKm?: number }) => void;
  onGlobeDial?: (patch: { distKm?: number }) => void;
}

const WEATHER_LABEL: Record<WeatherKind, [string, string, string]> = {
  clear: ['맑음', 'Clear', '晴れ'],
  partly: ['구름', 'Partly', 'くもり'],
  cloudy: ['흐림', 'Cloudy', '曇り'],
  rain: ['비', 'Rain', '雨'],
  snow: ['눈', 'Snow', '雪'],
  fog: ['안개', 'Fog', '霧'],
};

const DAY_MS = 86_400_000;

function localDayStartMs(ms: number, tzHours: number): number {
  const offsetMs = tzHours * 3_600_000;
  const shifted = ms + offsetMs;
  const dayStart = Math.floor(shifted / DAY_MS) * DAY_MS;
  return dayStart - offsetMs;
}

function fmtClock(ms: number, tzHours: number): string {
  const d = new Date(ms + tzHours * 3_600_000);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function fmtDateLabel(ms: number, tzHours: number, lang: Lang): string {
  const d = new Date(ms + tzHours * 3_600_000);
  const m = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const weekdaysKo = ['일', '월', '화', '수', '목', '금', '토'];
  const weekdaysEn = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const weekdaysJa = ['日', '月', '火', '水', '木', '金', '土'];
  const wd = d.getUTCDay();
  if (lang === 'ko') return `${m}월 ${day}일 (${weekdaysKo[wd]})`;
  if (lang === 'ja') return `${m}/${day} (${weekdaysJa[wd]})`;
  return `${m}/${day} (${weekdaysEn[wd]})`;
}

const TimelineTrack: React.FC<{
  trackRef: React.RefObject<any>; frac: number; sunriseFrac: number | null; sunsetFrac: number | null;
  timeMs: number; onPickTime: (ms: number, kind: 'time' | 'date') => void; onPointerDown: (e: any) => void;
}> = ({ trackRef, frac, sunriseFrac, sunsetFrac, timeMs, onPickTime, onPointerDown }) => {
  const timeMsRef = useRef(timeMs);
  timeMsRef.current = timeMs;
  const onPickRef = useRef(onPickTime);
  onPickRef.current = onPickTime;
  useEffect(() => {
    if (Platform.OS !== 'web') return undefined;
    const node = trackRef.current as HTMLElement | null;
    if (!node || typeof node.addEventListener !== 'function') return undefined;
    let acc = 0;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault(); e.stopPropagation();
      acc += Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : -e.deltaY;
      const ticks = Math.trunc(acc / 24);
      if (ticks !== 0) { acc -= ticks * 24; onPickRef.current(timeMsRef.current + ticks * 5 * 60_000, 'time'); }
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [trackRef]);

  return (
    <View ref={trackRef} onStartShouldSetResponder={() => true} onPointerDown={onPointerDown} style={styles.trackHit}>
      <View style={styles.trackRail}>
        {sunriseFrac != null && sunsetFrac != null ? <View pointerEvents="none" style={[styles.daylightBand, { left: `${sunriseFrac * 100}%`, width: `${Math.max(0, (sunsetFrac - sunriseFrac) * 100)}%` }]} /> : null}
        <View pointerEvents="none" style={[styles.trackFill, { width: `${frac * 100}%` }]} />
        {sunriseFrac != null ? <View pointerEvents="none" style={[styles.markerDot, styles.sunriseDot, { left: `${sunriseFrac * 100}%` }]} /> : null}
        {sunsetFrac != null ? <View pointerEvents="none" style={[styles.markerDot, styles.sunsetDot, { left: `${sunsetFrac * 100}%` }]} /> : null}
        <View pointerEvents="none" style={[styles.thumb, { left: `${frac * 100}%` }]} />
      </View>
      <View pointerEvents="none" style={styles.tickLabels}>{['00', '06', '12', '18', '24'].map((h) => <Text key={h} style={styles.tickText}>{h}</Text>)}</View>
    </View>
  );
};

const ALT_TRANSITION_COOLDOWN_MS = 320;
const dragZoom = (start: number, dx: number) => Math.max(0.5, Math.min(20, Math.round(start * Math.pow(1.012, dx) * 100) / 100));
const wheelZoom = (cur: number, steps: number) => Math.max(0.5, Math.min(20, Math.round(cur * Math.pow(1.14, steps) * 100) / 100));
const dragAltT = (start: number, dx: number) => clamp01(start + dx / 220);
const wheelAltT = (cur: number, steps: number) => clamp01(cur + steps * 0.035);
const dragEv = (start: number, dx: number) => Math.max(-3, Math.min(3, Math.round((start + dx * 0.015) * 100) / 100));
const wheelEv = (cur: number, steps: number) => Math.max(-3, Math.min(3, Math.round((cur + steps * 0.2) * 100) / 100));

export const DesktopBottomBar: React.FC<DesktopBottomBarProps> = ({
  language, tz, timeMs, live, playing, sunriseMs, sunsetMs,
  teleX, eyeH, exposureEv, viewStage = 'ground', satAltKm = 20, globeDistKm = 6000,
  inspectorOpen, shootOpen, shootSummary, opticsOpen, opticsSummary, weatherObs,
  onSlideStart, onPickTime, onSlideEnd, onNow, onTogglePlay,
  onOpenCalendar, onOpenShoot, onOpenOptics, onToggleInspector,
  onChangeZoom, onChangeEyeH, onChangeExposure,
  onEnterSatellite, onEnterSpace, onLandToGround, onSatelliteDial, onGlobeDial,
}) => {
  const trackRef = useRef<any>(null);
  const draggingRef = useRef(false);
  const lastAltTransitionMsRef = useRef(0);
  const altLockActiveRef = useRef(false);

  const setLockBorder = useCallback((on: boolean) => {
    if (altLockActiveRef.current === on) return;
    altLockActiveRef.current = on;
    useCelestialStore.getState().setAltitudeLockBorder(on);
  }, []);

  useEffect(() => () => {
    if (altLockActiveRef.current) {
      altLockActiveRef.current = false;
      useCelestialStore.getState().setAltitudeLockBorder(false);
    }
  }, []);

  const altT = progressFromState(viewStage, eyeH, satAltKm, globeDistKm);

  const applyAltT = useCallback((nextT: number, forceTransition = false) => {
    const t = clamp01(nextT);
    const now = Date.now();
    const canTransition = forceTransition || now - lastAltTransitionMsRef.current >= ALT_TRANSITION_COOLDOWN_MS;
    const inLockZone = viewStage === 'ground' && t > T_GROUND_LOCK + 0.004 && t <= T_GROUND_MAX;
    setLockBorder(inLockZone);

    if (t <= T_GROUND_MAX) {
      if (viewStage !== 'ground' && canTransition) {
        lastAltTransitionMsRef.current = now;
        onLandToGround?.();
      }
      onChangeEyeH(tToGroundEye(t));
      return;
    }

    if (t <= T_SAT_MAX) {
      const altKm = Math.round(tToValue((t - T_GROUND_MAX) / (T_SAT_MAX - T_GROUND_MAX), SAT_RANGE));
      if (viewStage === 'ground') {
        if (canTransition) {
          lastAltTransitionMsRef.current = now;
          onEnterSatellite?.();
        }
        return;
      }
      if (viewStage === 'space' && canTransition) {
        lastAltTransitionMsRef.current = now;
        onEnterSatellite?.();
      }
      onSatelliteDial?.({ altKm });
      return;
    }

    const distKm = roundSpaceDist(tToValue((t - T_SAT_MAX) / (T_MAX - T_SAT_MAX), SPACE_RANGE));
    if (viewStage === 'ground' && canTransition) {
      lastAltTransitionMsRef.current = now;
      onEnterSatellite?.();
      onEnterSpace?.();
      return;
    }
    if (viewStage === 'satellite' && canTransition) {
      lastAltTransitionMsRef.current = now;
      onEnterSpace?.();
      return;
    }
    if (viewStage === 'space') {
      onGlobeDial?.({ distKm });
    }
  }, [viewStage, onChangeEyeH, onEnterSatellite, onEnterSpace, onLandToGround, onSatelliteDial, onGlobeDial, setLockBorder]);

  const handleAltReset = useCallback(() => {
    setLockBorder(false);
    if (viewStage !== 'ground') onLandToGround?.();
    onChangeEyeH(1.6);
  }, [viewStage, onLandToGround, onChangeEyeH, setLockBorder]);

  const altChipLabel =
    viewStage === 'satellite'
      ? L3(language, '위성', 'SAT', '衛星')
      : viewStage === 'space'
        ? L3(language, '우주', 'SPC', '宇宙')
        : L3(language, '눈높이', 'EYE', '目線');

  const altChipValue =
    viewStage === 'satellite'
      ? `${Math.round(satAltKm)}km`
      : viewStage === 'space'
        ? globeDistKm >= 10000
          ? `${(globeDistKm / 1000).toFixed(0)}k km`
          : `${Math.round(globeDistKm).toLocaleString('en-US')}km`
        : `${eyeH >= 10 ? Math.round(eyeH) : eyeH.toFixed(1)}m`;

  const dayStart = localDayStartMs(timeMs, tz);
  const frac = Math.max(0, Math.min(1, (timeMs - dayStart) / DAY_MS));
  const sunriseFrac = sunriseMs != null ? Math.max(0, Math.min(1, (sunriseMs - dayStart) / DAY_MS)) : null;
  const sunsetFrac = sunsetMs != null ? Math.max(0, Math.min(1, (sunsetMs - dayStart) / DAY_MS)) : null;

  const pickAtClientX = useCallback((clientX: number) => {
    const node = trackRef.current as HTMLElement | null;
    if (!node || typeof node.getBoundingClientRect !== 'function') return;
    const rect = node.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const snappedMin = Math.round((ratio * 1440) / 5) * 5;
    onPickTime(dayStart + Math.max(0, Math.min(1439, snappedMin)) * 60_000, 'time');
  }, [dayStart, onPickTime]);

  const handleTrackPointerDown = useCallback((e: any) => {
    if (Platform.OS !== 'web') return;
    const nativeEv = e?.nativeEvent ?? e;
    const clientX = nativeEv?.clientX;
    if (typeof clientX !== 'number') return;
    e?.preventDefault?.();
    e?.stopPropagation?.();
    const node = trackRef.current as HTMLElement | null;
    const pointerId = typeof nativeEv?.pointerId === 'number' ? nativeEv.pointerId : null;
    if (pointerId !== null) {
      try { node?.setPointerCapture?.(pointerId); } catch {}
    }
    draggingRef.current = true;
    onSlideStart('time');
    pickAtClientX(clientX);
    const onMove = (ev: PointerEvent) => { if (draggingRef.current) pickAtClientX(ev.clientX); };
    const onUp = () => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      if (pointerId !== null) {
        try { if (node?.hasPointerCapture?.(pointerId)) node.releasePointerCapture(pointerId); } catch {}
      }
      onSlideEnd('time');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('blur', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('blur', onUp);
  }, [onSlideStart, onSlideEnd, pickAtClientX]);

  const shiftDay = (deltaDays: number) => {
    onSlideStart('date');
    onPickTime(timeMs + deltaDays * DAY_MS, 'date');
    onSlideEnd('date');
  };

  const tempHum = formatTempHumidity(weatherObs);
  const wKind = weatherKind(weatherObs);
  const wKindText = wKind ? L3(language, ...WEATHER_LABEL[wKind]) : null;

  return (
    <View pointerEvents="box-none" style={styles.wrap}>
      <View style={styles.bar}>
        {/* 1행: 빠른 조작 & 상태 */}
        <View style={styles.topRow}>
          <View style={styles.group}>
            {(tempHum || wKindText) ? (
              <View style={styles.weatherChip}>
                {tempHum ? <Text style={styles.weatherMain}>{tempHum}</Text> : null}
                {wKindText ? <Text style={styles.weatherSub}>{wKindText}</Text> : null}
              </View>
            ) : null}

            <StepperChip
              label={L3(language, '줌', 'ZOOM', 'ズーム')}
              valueText={`${teleX.toFixed(1)}×`}
              value={teleX}
              onDec={() => onChangeZoom(Math.max(0.5, Math.round((teleX / 1.25) * 10) / 10))}
              onInc={() => onChangeZoom(Math.min(20, Math.round((teleX * 1.25) * 10) / 10))}
              onReset={() => onChangeZoom(1)}
              onScrub={onChangeZoom}
              computeDrag={dragZoom}
              computeWheel={wheelZoom}
              renderRuler={() => <ZoomRulerPopover teleX={teleX} language={language} />}
            />
            <StepperChip
              label={altChipLabel}
              valueText={altChipValue}
              value={altT}
              onDec={() => applyAltT(altT - 0.06, true)}
              onInc={() => applyAltT(altT + 0.06, true)}
              onReset={handleAltReset}
              onScrub={(nextT) => applyAltT(nextT, false)}
              onScrubEnd={() => setLockBorder(false)}
              computeDrag={dragAltT}
              computeWheel={wheelAltT}
              renderRuler={() => <AltitudeRulerPopover progressT={altT} language={language} />}
            />
            <StepperChip
              label="EV"
              valueText={`${exposureEv >= 0 ? '+' : ''}${exposureEv.toFixed(1)}`}
              value={exposureEv}
              onDec={() => onChangeExposure(Math.max(-3, Math.round((exposureEv - 0.3) * 10) / 10))}
              onInc={() => onChangeExposure(Math.min(3, Math.round((exposureEv + 0.3) * 10) / 10))}
              onReset={() => onChangeExposure(0)}
              onScrub={onChangeExposure}
              computeDrag={dragEv}
              computeWheel={wheelEv}
              renderRuler={() => <ExposureRulerPopover exposureEv={exposureEv} language={language} />}
            />
          </View>

          <View style={styles.group}>
            {sunriseMs != null ? (
              <TouchableOpacity
                style={styles.jumpPill}
                activeOpacity={0.75}
                onPress={() => onPickTime(sunriseMs, 'time')}
              >
                <Sun size={12} color="#FBBF24" />
                <Text style={styles.jumpText}>{fmtClock(sunriseMs, tz)}</Text>
              </TouchableOpacity>
            ) : null}
            {sunsetMs != null ? (
              <TouchableOpacity
                style={styles.jumpPill}
                activeOpacity={0.75}
                onPress={() => onPickTime(sunsetMs, 'time')}
              >
                <Sunset size={12} color="#FB923C" />
                <Text style={styles.jumpText}>{fmtClock(sunsetMs, tz)}</Text>
              </TouchableOpacity>
            ) : null}

            <TouchableOpacity style={[styles.actionPill, (shootOpen || shootSummary.length > 0) && styles.opticsPillActive]} activeOpacity={0.75} onPress={onOpenShoot}>
              <Timer size={13} color={shootOpen || shootSummary.length > 0 ? '#7DD3FC' : '#E2E8F0'} />
              <Text style={[styles.actionText, (shootOpen || shootSummary.length > 0) && styles.opticsTextActive]} numberOfLines={1}>
                {shootSummary.length > 0 ? shootSummary : L3(language, '촬영', 'Shoot', '撮影')}
              </Text>
              <Text style={styles.kbdHint}>C</Text>
            </TouchableOpacity>

            <TouchableOpacity style={[styles.actionPill, (opticsOpen || opticsSummary.length > 0) && styles.opticsPillActive]} activeOpacity={0.75} onPress={onOpenOptics}>
              <Aperture size={13} color={opticsOpen || opticsSummary.length > 0 ? '#7DD3FC' : '#E2E8F0'} />
              <Text style={[styles.actionText, (opticsOpen || opticsSummary.length > 0) && styles.opticsTextActive]} numberOfLines={1}>
                {opticsSummary.length > 0 ? opticsSummary : L3(language, '광학', 'Optics', '光学')}
              </Text>
              <Text style={styles.kbdHint}>O</Text>
            </TouchableOpacity>

            <TouchableOpacity style={[styles.actionPill, inspectorOpen && !opticsOpen && !shootOpen && styles.actionPillActive]} activeOpacity={0.75} onPress={onToggleInspector}>
              <SlidersHorizontal size={13} color={inspectorOpen && !opticsOpen && !shootOpen ? '#0F172A' : '#E2E8F0'} />
              <Text style={[styles.actionText, inspectorOpen && !opticsOpen && !shootOpen && styles.actionTextActive]}>
                {L3(language, '인스펙터', 'Inspector', 'インスペクタ')}
              </Text>
              <Text style={[styles.kbdHint, inspectorOpen && !opticsOpen && !shootOpen && styles.kbdHintActive]}>I</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* 2행: 날짜 · 지금 · 재생 · 24시간 타임라인 */}
        <View style={styles.bottomRow}>
          <View style={styles.dateCluster}>
            <TouchableOpacity style={styles.iconBtn} activeOpacity={0.7} onPress={() => shiftDay(-1)}>
              <ChevronLeft size={14} color="#CBD5E1" />
            </TouchableOpacity>
            <TouchableOpacity style={styles.dateBtn} activeOpacity={0.75} onPress={onOpenCalendar}>
              <Calendar size={12} color="#94A3B8" />
              <Text style={styles.dateText}>{fmtDateLabel(timeMs, tz, language)}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.iconBtn} activeOpacity={0.7} onPress={() => shiftDay(1)}>
              <ChevronRight size={14} color="#CBD5E1" />
            </TouchableOpacity>
          </View>

          <TouchableOpacity
            style={[styles.liveBtn, live && styles.liveBtnActive]}
            activeOpacity={0.75}
            onPress={onNow}
          >
            <View style={[styles.liveDot, live && styles.liveDotActive]} />
            <Text style={[styles.liveText, live && styles.liveTextActive]}>
              {live ? 'LIVE' : L3(language, '지금', 'NOW', '現在')}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.playBtn, playing && styles.playBtnActive]}
            activeOpacity={0.75}
            onPress={onTogglePlay}
          >
            {playing ? (
              <View style={{ flexDirection: 'row', gap: 2.5, alignItems: 'center' }}>
                <View style={{ width: 2.5, height: 10, borderRadius: 1, backgroundColor: '#0F172A' }} />
                <View style={{ width: 2.5, height: 10, borderRadius: 1, backgroundColor: '#0F172A' }} />
              </View>
            ) : (
              <Play size={13} color="#E2E8F0" />
            )}
          </TouchableOpacity>

          <Text style={styles.clockText}>{fmtClock(timeMs, tz)}</Text>

          <TimelineTrack trackRef={trackRef} frac={frac} sunriseFrac={sunriseFrac} sunsetFrac={sunsetFrac} timeMs={timeMs} onPickTime={onPickTime} onPointerDown={handleTrackPointerDown} />
        </View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: 16, right: 16, bottom: 16, alignItems: 'center', zIndex: 35 },
  bar: {
    width: '100%', maxWidth: 1220, backgroundColor: 'rgba(11, 18, 32, 0.84)', borderWidth: 1, borderColor: 'rgba(148, 163, 184, 0.24)',
    borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10, gap: 9,
    ...(Platform.OS === 'web' ? ({ backdropFilter: 'blur(16px)', boxShadow: '0 12px 32px rgba(0, 0, 0, 0.42)' } as any) : null),
  },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 },
  group: { flexDirection: 'row', alignItems: 'center', gap: 5, flexWrap: 'wrap' },
  weatherChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    height: 30,
    borderRadius: 8,
    backgroundColor: 'rgba(30, 41, 59, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.16)',
  },
  weatherMain: {
    fontFamily: monoFont,
    fontSize: 11.5,
    fontWeight: '700',
    color: '#F1F5F9',
    fontVariant: ['tabular-nums'],
  },
  weatherSub: {
    fontSize: 11,
    fontWeight: '600',
    color: '#94A3B8',
  },

  jumpPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 30,
    paddingHorizontal: 7,
    borderRadius: 8,
    backgroundColor: 'rgba(30, 41, 59, 0.65)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.18)',
  },
  jumpText: {
    fontFamily: monoFont,
    fontSize: 11,
    fontWeight: '700',
    color: '#E2E8F0',
    fontVariant: ['tabular-nums'],
  },
  actionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 30,
    paddingHorizontal: 8,
    borderRadius: 8,
    backgroundColor: 'rgba(30, 41, 59, 0.82)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.24)',
  },
  actionPillActive: { backgroundColor: '#38BDF8', borderColor: '#7DD3FC' },
  opticsPillActive: { backgroundColor: 'rgba(56, 189, 248, 0.18)', borderColor: '#38BDF8', maxWidth: 148 },
  opticsTextActive: { color: '#7DD3FC', flexShrink: 1 },
  actionText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#E2E8F0',
  },
  actionTextActive: {
    color: '#0F172A',
  },
  kbdHint: {
    fontFamily: monoFont,
    fontSize: 10,
    fontWeight: '700',
    color: '#94A3B8',
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
  },
  kbdHintActive: {
    color: '#0F172A',
    backgroundColor: 'rgba(15, 23, 42, 0.16)',
  },
  bottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dateCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 30,
    borderRadius: 8,
    backgroundColor: 'rgba(30, 41, 59, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.18)',
  },
  iconBtn: {
    width: 24,
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  dateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 6,
  },
  dateText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#F1F5F9',
    fontVariant: ['tabular-nums'],
  },
  liveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 30,
    paddingHorizontal: 9,
    borderRadius: 8,
    backgroundColor: 'rgba(30, 41, 59, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.2)',
  },
  liveBtnActive: {
    backgroundColor: 'rgba(16, 185, 129, 0.18)',
    borderColor: 'rgba(52, 211, 153, 0.5)',
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#64748B',
  },
  liveDotActive: {
    backgroundColor: '#34D399',
  },
  liveText: {
    fontFamily: monoFont,
    fontSize: 11,
    fontWeight: '800',
    color: '#CBD5E1',
  },
  liveTextActive: {
    color: '#6EE7B7',
  },
  playBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(30, 41, 59, 0.78)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.22)',
  },
  playBtnActive: {
    backgroundColor: '#F59E0B',
    borderColor: '#FCD34D',
  },
  clockText: {
    fontFamily: monoFont,
    fontSize: 14,
    fontWeight: '800',
    color: '#F8FAFC',
    fontVariant: ['tabular-nums'],
    width: 48,
    textAlign: 'center',
  },
  trackHit: {
    flex: 1,
    minWidth: 160,
    paddingVertical: 4,
    justifyContent: 'center',
    ...(Platform.OS === 'web' ? ({ cursor: 'pointer', userSelect: 'none', touchAction: 'none' } as any) : null),
  },
  trackRail: {
    height: 8,
    borderRadius: 4,
    backgroundColor: 'rgba(51, 65, 85, 0.85)',
    position: 'relative',
    justifyContent: 'center',
  },
  daylightBand: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    borderRadius: 4,
    backgroundColor: 'rgba(251, 191, 36, 0.24)',
  },
  trackFill: {
    height: '100%',
    borderRadius: 4,
    backgroundColor: 'rgba(56, 189, 248, 0.65)',
  },
  markerDot: {
    position: 'absolute',
    width: 6,
    height: 6,
    borderRadius: 3,
    marginLeft: -3,
    top: 1,
  },
  sunriseDot: {
    backgroundColor: '#FBBF24',
  },
  sunsetDot: {
    backgroundColor: '#FB923C',
  },
  thumb: {
    position: 'absolute',
    width: 14,
    height: 14,
    borderRadius: 7,
    marginLeft: -7,
    top: -3,
    backgroundColor: '#F8FAFC',
    borderWidth: 2,
    borderColor: '#38BDF8',
  },
  tickLabels: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 3,
  },
  tickText: {
    fontFamily: monoFont,
    fontSize: 9.5,
    color: '#64748B',
    fontVariant: ['tabular-nums'],
  },
});
