/**
 * skyScreenSheet.tsx — SkyScreen 의 한 덩어리: 예보 · 점수 · 별 · 시트 본문 · 시트 연결 · 위치 따라가기 · 새 틀 연결.
 *
 * SkyScreen.tsx 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 효과 · 훅 호출 순서는 원래와 같고, 앞 단계의 이름은 인자 `c` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다. 렌더 고정 시험: tools/audit/golden-sky-screen.js.
 */
import { perfAction } from '../../utils/perf/appPerf'; import { DEV_PANEL_ENABLED } from '../../utils/devPanelFlag';
import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { View, Text, Switch } from 'react-native';
import { Sun, Sunset, Moon, ListChecks } from '../ui/icons';
import { useLiveGpsFollow } from '../../hooks/useLiveGpsFollow';
import { useCelestialStore } from '../../store/useCelestialStore';
import { getInterpolatedWeather } from '../../utils/weather/weather';
import { formatTempHumidity } from '../../utils/weather/weatherSummary';
import { scenePrediction } from '../../utils/scene/scenePrediction';
import { PredictionCard } from '../SunsetSimulation/PredictionCard';
import { findGlowPeak, type GlowPeak } from '../../utils/weather/glowPeak';
import { scoreWindow, sampleScores, hasAnyScore, canGlow } from '../../utils/learn/scoreSeries';
import { ScoreGraph } from './ScoreGraph';
import { InfoCard } from '../InfoCard';
import { cloudSummary, skyDirection } from '../../utils/learn/skyWords';
import { sunPosition } from '../../utils/astronomy/solarPosition';
import { starArgsFor, hourlyCovers, starWeatherOf, type StarWeather } from '../../utils/astronomy/starTonight';
import { estimateLightPollution, getPrehydratedLightPollution, type NightLights } from '../../utils/buildings/cityLightMap';
import { ensureNightLightsForLocation, getCachedNightLights } from '../../utils/buildings/nightLightsAsset';
import { perfStart, perfEnd } from '../../utils/perf/perfTrace';
import { upcomingMoments, starMoment } from '../../utils/astronomy/upcomingMoments';
import { localNoons, type EventSide } from '../../utils/weather/sunForecast';
import type { LearnSection, LearnTopic } from '../../utils/learn/learnSections';
import { useForecastDays } from '../../hooks/useForecastDays';
import { UpcomingCards } from './UpcomingCards';
import { t, L3 } from '../../utils/ui/i18n';
import { useThemeColors, useScheme } from '../../theme/useTheme';
import { PressScale } from '../ui';
import { distanceM } from '../../utils/terrain/geoMove';
import { useGlassInk } from '../glass/useGlassTone';
import { SandboxShootPanel } from './SandboxShootPanel';
import { useJoystickDriver } from '../../hooks/useJoystickDriver';
import type { C7 } from './skyScreenStudio';
import { SANDBOX_ASTRO_CAPS } from './skyScreenShared';

export function useSkyForecast(c: C7) {
  const { isSliding, pathData, currentTime, sunAltitude, sunAzimuth, interpolatedWeather, latitude, terrainData, longitude, events, tz, expertMode, usingFallbackSky, language, onOpenLearn, weatherError, isWeatherLoading, setTimeMachineEnabled, homeCoords, glide, sceneRef, setSpot } = c;
  const lastPredictionRef = useRef<ReturnType<typeof scenePrediction>>(null);
  const prediction = useMemo(() => {
    if (isSliding && lastPredictionRef.current) return lastPredictionRef.current;
    const next = scenePrediction({
      pathData,
      time: currentTime,
      sunAltDeg: sunAltitude,
      sunAzDeg: sunAzimuth,
      obs: interpolatedWeather[0],
      latitude,
      observerElevM: terrainData.observerElevation,
    });
    lastPredictionRef.current = next;
    return next;
  }, [isSliding, pathData, interpolatedWeather, currentTime, sunAltitude, sunAzimuth, latitude, terrainData.observerElevation]);

  // 그 시각의 노을 예측(점수 · 판정). 시간대별 점수 그래프가 씁니다. 하늘 일정 목록은 02 학습으로 옮겨 갔습니다(`LearnScreen`).
  const predictionAt = (tm?: Date | null) => {
    if (!tm || !pathData.length) return null;
    const sp = sunPosition(tm, latitude, longitude);
    const p = scenePrediction({
      pathData,
      time: tm,
      sunAltDeg: sp.altitude * (180 / Math.PI),
      sunAzDeg: sp.azimuth * (180 / Math.PI) + 180,
      obs: getInterpolatedWeather(pathData, tm)[0],
      latitude,
      observerElevM: terrainData.observerElevation,
    });
    return p ? { score: p.score, quality: p.quality } : null;
  };
  // 판정 한 줄(디자인 개정 A2): 다가오는 출몰(밤이고 일출 전이면 일출, 아니면 일몰)의 노을 판정과
  // "가장 붉을 때". 지금 시각의 점수가 아니라 그 출몰 앞뒤에서 점수가 가장 높은 순간입니다(`utils/glowPeak.ts`).
  const isSunriseSide = sunAltitude < 0 && (events?.sunrise ? currentTime < events.sunrise : false);
  const lastGlowRef = useRef<GlowPeak<NonNullable<ReturnType<typeof scenePrediction>>> | null>(null);
  const glow = useMemo(() => {
    if (isSliding && lastGlowRef.current) return lastGlowRef.current;
    const tGlow = perfStart('DateCalc', 'findGlowPeak');
    const next = findGlowPeak(
      isSunriseSide ? events?.sunrise : events?.sunset,
      isSunriseSide ? 'sunrise' : 'sunset',
      (tm) => {
        if (!pathData.length) return null;
        const sp = sunPosition(tm, latitude, longitude);
        return scenePrediction({
          pathData,
          time: tm,
          sunAltDeg: sp.altitude * (180 / Math.PI),
          sunAzDeg: sp.azimuth * (180 / Math.PI) + 180,
          obs: getInterpolatedWeather(pathData, tm)[0],
          latitude,
          observerElevM: terrainData.observerElevation,
        });
      },
    );
    perfEnd(tGlow);
    lastGlowRef.current = next;
    return next;
  }, [isSliding, isSunriseSide, events, pathData, latitude, longitude, terrainData.observerElevation]);

  // 시간대별 점수 그래프(목업 1): 판정 줄이 겨누는 출몰 둘레 9시간을 10분 간격으로, 하늘 화면과 같은 예측(`predictionAt`)으로 훑습니다.
  // 받아 둔 예보 시각 범위 밖의 점은 비웁니다(가장자리 값을 지어 쓰지 않음). 점수가 하나도 없으면 그래프를 그리지 않습니다.
  const graphEvent = isSunriseSide ? events?.sunrise : events?.sunset;
  const scoreGraph = useMemo(() => {
    if (!graphEvent || !Number.isFinite(graphEvent.getTime()) || !pathData.length) return null;
    const tScore = perfStart('DateCalc', 'sampleScores');
    const win = scoreWindow(graphEvent.getTime(), isSunriseSide ? 'sunrise' : 'sunset', tz);
    const h = pathData[0]?.hourly;
    const times = h?.timeMs ?? h?.time?.map(x => new Date(x).getTime());
    const covered = (ms: number) => !!times?.length && ms >= times[0] && ms <= times[times.length - 1];
    const points = sampleScores(win, 10, (tm) => {
      // 해가 노을이 생길 수 없는 높이·깊이면 예측 없이 0 (utils/scoreSeries.ts `GLOW_ALT_*`). 예측은 한 시각에 보간이 두 번 돕니다.
      if (!canGlow(sunPosition(tm, latitude, longitude).altitude * (180 / Math.PI))) return 0;
      return covered(tm.getTime()) ? predictionAt(tm)?.score ?? null : null;
    });
    perfEnd(tScore, `pts=${points.length}`);
    return hasAnyScore(points) ? { win, points } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graphEvent?.getTime(), isSunriseSide, pathData, latitude, longitude, tz, terrainData.observerElevation]);

  // "다가오는 좋은 순간" 카드(목업 1): 시트를 **펼칠 때** 16일 예보를 한 번 받아(한 시간 캐시) 내일·모레의 더 좋은 출몰을 고릅니다.
  // 앱을 켤 때는 받지 않습니다. 예보를 못 받았거나 보통 이상이 없으면 카드가 없습니다.
  const [sheetOpen, setSheetOpen] = useState(false);
  const cardsOn = sheetOpen && !expertMode;
  const { days: forecastDays, now: forecastNow } = useForecastDays({ fetch: cardsOn, compute: cardsOn, days: 3, haptic: false });
  const moments = useMemo(() => upcomingMoments(forecastDays, forecastNow.getTime()), [forecastDays, forecastNow]);

  // "오늘 밤 별 보기" 카드의 입력(`utils/starTonight.ts`): 별을 볼 시각(이미 밤이면 그 시각, 아니면 그날 천문 박명 30분 뒤)의
  // 구름·연무 예보와 해·달, 밤 불빛 지도의 한계등급. 그 시각의 예보가 받아 둔 시간 범위 밖이면 "모름"으로 둡니다(가장자리 값을 지어 쓰지 않음).
  const [nightLights, setNightLights] = useState<NightLights | null>(() => getCachedNightLights());
  const [nightLightVersion, setNightLightVersion] = useState(0);
  useEffect(() => {
    if (nightLights || getPrehydratedLightPollution(latitude, longitude)) return;
    let alive = true;
    ensureNightLightsForLocation(latitude, longitude).then(() => {
      if (!alive) return;
      const m = getCachedNightLights();
      if (m) setNightLights(m);
      setNightLightVersion(v => v + 1);
    });
    return () => { alive = false; };
  }, [nightLights, latitude, longitude]);
  const starArgsAt = (date: Date) => {
    const weatherAt = (when: Date): StarWeather | null => {
      const h = pathData[0]?.hourly;
      const times = h?.timeMs ?? h?.time?.map(x => new Date(x).getTime());
      return hourlyCovers(times, when.getTime()) ? starWeatherOf(getInterpolatedWeather(pathData, when)[0]) : null;
    };
    const lpEst = getPrehydratedLightPollution(latitude, longitude) ?? (nightLights ? estimateLightPollution(nightLights, latitude, longitude) : null);
    return starArgsFor({
      date,
      lat: latitude,
      lon: longitude,
      elevM: terrainData.observerElevation ?? 0,
      weatherAt,
      lightPollutionMag: lpEst ? lpEst.magLimit : null,
    });
  };

  // "오늘 밤 별 보기" 카드(목업 1의 첫 카드, `utils/upcomingMoments.ts` `starMoment`): 오늘 밤 별을 보는 시각의 구름·해·달·빛 지도로 한계등급을 세어
  // 구름이 보통 이하이고 3등급 이상일 때만. 보고 있는 날이 오늘이 아니면 받아 둔 날씨가 그 밤을 덮지 않아 운량을 몰라 카드가 없습니다(지어내지 않음).
  const star = useMemo(() => {
    if (!cardsOn) return null;
    const now = new Date();
    const a = starArgsAt(now);
    return starMoment({ timeMs: a.timeMs, nowMs: now.getTime(), input: a.input, cloudKnown: a.cloudKnown });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardsOn, pathData, nightLights, nightLightVersion, latitude, longitude, terrainData.observerElevation]);
  const sunsetText = events?.sunset
    ? `${String(events.sunset.getHours()).padStart(2, '0')}:${String(events.sunset.getMinutes()).padStart(2, '0')}`
    : '--:--';

  // 쉬운 말(목업 1): 해가 뜨고 지는 쪽("서쪽 하늘")과 하늘 위 구름 한 줄("낮은 구름 조금 · 높은 구름 많음", `utils/skyWords.ts`).
  // 구름 줄은 예보가 있을 때만 — 받는 중 · 실패 · 맑은 하늘 대체 자료(`usingFallbackSky`) · 받아 둔 시간 밖에서는 숫자를 말로 옮길 근거가 없어 적지 않습니다.
  const dirEvent = isSunriseSide ? events?.sunrise : events?.sunset;
  const glowDirection = useMemo(
    () => (dirEvent && Number.isFinite(dirEvent.getTime()) ? skyDirection(sunPosition(dirEvent, latitude, longitude).azimuth * (180 / Math.PI) + 180, language) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dirEvent?.getTime(), latitude, longitude, language],
  );
  // 02 학습으로 들어가는 길(점수 숫자 · 왜 그런가요 · 별 보기 카드 · 구름 한 줄 …). 그 시각의 날 · 쪽을 학습 페이지의 고른 날로 싣습니다.
  const learnAt = (date: Date, side: EventSide, section: LearnSection, topic?: LearnTopic, at?: number) =>
    onOpenLearn?.({ section, topic, at, focus: { noonMs: localNoons(date, tz, 1)[0], side } });
  const weatherCoversNow = (() => {
    const h = pathData[0]?.hourly;
    const times = h?.timeMs ?? h?.time?.map(x => new Date(x).getTime());
    return !!times?.length && currentTime.getTime() >= times[0] && currentTime.getTime() <= times[times.length - 1];
  })();
  const cloudCaption = !expertMode && !weatherError && !isWeatherLoading && !usingFallbackSky && weatherCoversNow
    ? cloudSummary(interpolatedWeather[0], language)
    : null;

  // 시트 안 내용(점수 · 그래프 · 알림 · 다가오는 좋은 순간 · 수치): 지금 시트와 새 틀의 끝까지 펼친 시뮬레이션이 같은 것을 씁니다.
  const panelC = useThemeColors();
  const panelScheme = useScheme();
  const glassInk = useGlassInk();
  const glassLineRGB = glassInk.lineRGB.map(Math.round).join(',');
  const panelTheme = useMemo(() => ({
    bg: panelC.bg, card: panelC.panel, glass: panelC.panel, text: panelC.text, subText: panelC.textDim, mute: panelC.textMute,
    border: panelC.border, accent: panelC.accent, overlay: panelC.overlay, scheme: panelScheme,
  }), [panelC, panelScheme]);
  // "지금" 으로: 시간을 지금으로 돌립니다(시뮬레이션은 실시간, 샌드박스는 지금에 고정). 위치는 좌측 하단 버튼이 담당합니다.
  const goNow = () => {
    if (expertMode) {
      useCelestialStore.getState().pinTime(new Date());
    } else {
      setTimeMachineEnabled?.(false);
    }
  };

  return { lastPredictionRef, prediction, predictionAt, isSunriseSide, lastGlowRef, glow, graphEvent, scoreGraph, sheetOpen, setSheetOpen, cardsOn, forecastDays, forecastNow, moments, nightLights, setNightLights, nightLightVersion, setNightLightVersion, starArgsAt, star, sunsetText, dirEvent, glowDirection, learnAt, weatherCoversNow, cloudCaption, panelC, panelScheme, glassInk, glassLineRGB, panelTheme, goNow };
}
export type C8 = C7 & ReturnType<typeof useSkyForecast>;

export function useSkySheet(c: C8) {
  const { glow, prediction, panelTheme, isSunriseSide, glowDirection, learnAt, currentTime, expertMode, scoreGraph, tz, language, setCurrentTime, styles, panelC, goodOnly, toggleGoodOnly, moments, star, onOpenLearn, sunAltitude, sunAzimuth, moonAltitude, moonAzimuth, sunsetText, moveMode, latitude, longitude, sceneRef, setSpot, glide, isCameraOverlayActive, trackingTarget, ascended, picked, setLayerModalVisible, setDevPanelOpen, setTrackingTarget, pickedDetailOpen, setPickedDetailOpen, pendingSceneTargetRef, setPicked, sandboxShootMode, setSandboxShootMode, setSandboxLongExpUri, sandboxTlPreviewing, stopSandboxTlPreview, sandboxExposure, setSandboxExposure, teleX, setTeleX, setSandboxGearBagOpen, sandboxGearActive, sandboxGearBadge, sandboxGearBag, setSandboxGearBag, sandboxIso, sandboxShutterS, sandboxWb, setSandboxIso, setSandboxShutterS, setSandboxWb, sandboxExpoAdvice, sandboxLensInfo, sandboxAstroSettings, setSandboxAstroSettings, sandboxAstroSummary, sandboxAstroAnalysis, events, sandboxSunAltAt, sandboxTlPlan, setSandboxTlPlan } = c;
  const sheetContent = (
    <>
      {(glow?.prediction ?? prediction) && (
        <PredictionCard
          prediction={(glow?.prediction ?? prediction)!}
          theme={panelTheme}

          isSunrise={isSunriseSide}
          peakTime={glow?.time}
          directionText={glowDirection}
          onWhy={() => learnAt(glow?.time ?? currentTime, isSunriseSide ? 'sunrise' : 'sunset', 'why', 'score')}
        />
      )}

      {/* 시간대별 점수 그래프 — 누르면 그 시각으로(초보자 화면) */}
      {!expertMode && scoreGraph && (
        <ScoreGraph
          points={scoreGraph.points}
          window={scoreGraph.win}
          nowMs={currentTime.getTime()}
          tzHours={tz}
          language={language}

          onPickTime={(ms) => setCurrentTime(new Date(ms))}
        />
      )}

      {/* 좋은 하늘 알림 — 02 학습의 "좋음 이상 알림"과 같은 설정 */}
      <View style={[styles.alertRow, { borderColor: panelC.border }]}>
        <Text style={[styles.alertLabel, { color: panelC.text }]} numberOfLines={1}>
          {L3(language, '좋은 하늘이면 알려 주기', 'Alert me on good skies', '良い空なら通知')}
        </Text>
        <Switch
          value={goodOnly}
          onValueChange={toggleGoodOnly}
          trackColor={{ false: panelC.border, true: panelC.accentLine }}
          thumbColor={goodOnly ? panelC.accent : panelC.textMute}
          accessibilityLabel={L3(language, '좋은 하늘이면 알려 주기', 'Alert me on good skies', '良い空なら通知')}
        />
      </View>

      {/* 다가오는 좋은 순간 — 초보자 화면. 이벤트 목록과 기상 정보는 02 학습으로 모였습니다(docs/SANDBOX_MODE_PLAN.md 13 장). */}
      <View style={styles.eventSection}>
        {!expertMode && (
          <Text style={[styles.upcomingLabel, { color: panelC.textDim }]}>
            {L3(language, '다가오는 좋은 순간', 'Coming up', 'これからの見どころ')}
          </Text>
        )}
        {!expertMode && (moments.length > 0 || star) && (
          <UpcomingCards
            moments={moments}
            star={star}
            language={language}
            tzHours={tz}

            onPress={(m) => {
              if (onOpenLearn) onOpenLearn({ section: 'today', focus: { noonMs: m.noonMs, side: m.side } });
              else setCurrentTime(new Date(m.timeMs));
            }}
            onStarPress={() => {
              if (!star) return;
              learnAt(new Date(star.timeMs), 'sunset', 'why', 'stars', star.timeMs);
            }}
          />
        )}
        {onOpenLearn && (
          <PressScale
            style={[styles.learnLink, { borderColor: panelC.border, backgroundColor: panelC.fill }]}
            onPress={() => learnAt(currentTime, isSunriseSide ? 'sunrise' : 'sunset', 'today')}
            accessibilityRole="button"
            accessibilityLabel={L3(language, '02 학습에서 하늘 일정, 근거, 과정 보기', 'See the schedule, data and steps in 02 Learn', '02 学習で予定・根拠・過程を見る')}
          >
            <ListChecks size={14} color={panelC.textDim} />
            <Text style={[styles.learnLinkText, { color: panelC.text }]}>
              {L3(language, '학습에서 일정 · 근거 · 과정 보기', 'Schedule, data and steps in Learn', '学習で予定・根拠・過程を見る')}
            </Text>
          </PressScale>
        )}
      </View>

      {/* 태양·달 수치 — 맨 아래: 예측(판단) → 이벤트(언제) → 수치(근거) 순으로 읽습니다. 전문가 모드만. */}
      {expertMode && (
        <View style={[styles.numberFrame, { backgroundColor: panelC.fill, borderColor: panelC.border }]}>
          <View style={styles.frameHeader}>
            <Sun size={11} color={panelC.sun} />
            <Text style={[styles.frameLabel, { color: panelC.textDim }]}>{t('sunMoon', language)}</Text>
          </View>
          <View style={styles.numberGrid}>
            <InfoCard
              icon={<Sun size={14} color={panelC.sun} />}
              label={t('sunLabel', language)}
              value={`${sunAltitude.toFixed(0)}°`}
              subValue={`${sunAzimuth.toFixed(0)}°`}
              theme={panelTheme}
            />
            <InfoCard
              icon={<Moon size={14} color={panelC.moon} />}
              label={t('moonLabel', language)}
              value={`${moonAltitude.toFixed(0)}°`}
              subValue={`${moonAzimuth.toFixed(0)}°`}
              theme={panelTheme}
            />
            <InfoCard
              icon={<Sunset size={14} color={panelC.glow} />}
              label={t('sunset', language)}
              value={sunsetText}
              theme={panelTheme}
            />
          </View>
        </View>
      )}
    </>
  );

  const shutterMoveDriver = useJoystickDriver({
    mode: moveMode,
    ref: 'view',
    getOrigin: () => {
      const c = useCelestialStore.getState().location?.coords ?? { latitude, longitude };
      return { latitude: c.latitude, longitude: c.longitude };
    },
    getHeading: () => sceneRef.current?.getRenderState?.()?.view?.az ?? null,
    setEye: (p) => sceneRef.current?.setEyeLocation?.(p.latitude, p.longitude),
    clearEye: () => sceneRef.current?.clearEyeLocation?.(),
    commit: setSpot,
    onGrab: glide.finish,
  });

  // 실시간 GPS 이동 연동: 로딩된 DEM 반경(< 2.5km) 안에서는 재로딩 없이 setEyeLocation 으로 시뮬레이션 시점만 이동,
  // 경계를 벗어나면 기준 좌표를 갱신해 새 지역 데이터를 받아옵니다(조이스틱·다른 지역 탐색 중에는 덮어쓰지 않음).
  useLiveGpsFollow({
    enabled: !isCameraOverlayActive,
    onPosition: (pos) => {
      const store = useCelestialStore.getState();
      const prevHome = store.homeCoords;
      store.setHomeCoords({ latitude: pos.latitude, longitude: pos.longitude });
      if (shutterMoveDriver.readout.moving) return;
      const anchor = prevHome ?? { latitude, longitude };
      if (distanceM(anchor, { latitude, longitude }) > 500) return;
      const distFromLoadedM = distanceM({ latitude, longitude }, pos);
      sceneRef.current?.setEyeLocation?.(pos.latitude, pos.longitude);
      if (distFromLoadedM >= 2500) {
        setSpot({ latitude: pos.latitude, longitude: pos.longitude });
      }
    },
  });

  const setSkyHeaderActions = useCelestialStore(s => s.setSkyHeaderActions), headerTempLabel = formatTempHumidity(c.interpolatedWeather?.[0]);
  const headerTrackingLabel = trackingTarget
    ? t(trackingTarget === 'sun' ? 'trackSun' : trackingTarget === 'moon' ? 'trackMoon' : trackingTarget === 'milkyway' ? 'trackMilky' : 'trackBody', language)
    : null;
  const headerPickedLabel = !isCameraOverlayActive && expertMode && !ascended && picked
    ? (picked.kind === 'building' && picked.building
      ? `${L3(language, '건물', 'Bldg', '建物')} ${Math.round(picked.building.heightM)}m · ${picked.distM >= 1000 ? `${(picked.distM / 1000).toFixed(1)}km` : `${Math.round(picked.distM)}m`}`
      : `${L3(language, '지형', 'Terrain', '地形')} · ${picked.distM >= 1000 ? `${(picked.distM / 1000).toFixed(1)}km` : `${Math.round(picked.distM)}m`}`)
    : null;
  useEffect(() => {
    setSkyHeaderActions({
      openLayers: () => setLayerModalVisible(true), openDev: DEV_PANEL_ENABLED ? () => setDevPanelOpen(v => !v) : undefined,
      trackingLabel: headerTrackingLabel, onClearTracking: () => setTrackingTarget(null),
      pickedLabel: headerPickedLabel, pickedDetailOpen,
      onTogglePickedDetail: () => setPickedDetailOpen(v => !v),
      onClearPicked: () => { pendingSceneTargetRef.current = null; setPicked(null); },
      getView: () => { const v = sceneRef.current?.getRenderState?.()?.view; return v ? { az: v.az, el: v.el, fov: v.fov } : null; }, tempLabel: headerTempLabel,
    });
    return () => setSkyHeaderActions(null);
  }, [setSkyHeaderActions, headerTrackingLabel, headerPickedLabel, pickedDetailOpen, headerTempLabel]);

  const [dockInset, setDockInset] = useState(210);
  // ── 새 화면 틀(SkyFrame) 연결 ────────────────────────────────────────────────
  const frameGetView = useCallback(() => {
    const v = sceneRef.current?.getRenderState?.()?.view;
    return v ? { azDeg: v.az, elDeg: v.el } : null;
  }, []);
  const frameSandbox = {
    shoot: (
      <SandboxShootPanel
        language={language}
        mode={sandboxShootMode}
        onModeChange={(m) => {
          perfAction(`카메라:촬영모드 ${sandboxShootMode}→${m}`);
          setSandboxShootMode(m);
          setSandboxLongExpUri(null);
          if (sandboxTlPreviewing) stopSandboxTlPreview();
        }}
        exposure={sandboxExposure}
        onExposureChange={setSandboxExposure}
        teleX={teleX}
        onChangeTeleX={setTeleX}
        onOpenCameraBag={() => setSandboxGearBagOpen(true)}
        gearActive={sandboxGearActive}
        gearBadge={sandboxGearBadge || undefined}
        gearBag={sandboxGearBag}
        onChangeGearBag={setSandboxGearBag}
        manualIso={sandboxIso}
        manualShutterS={sandboxShutterS}
        manualWb={sandboxWb}
        onChangeIso={setSandboxIso}
        onChangeShutter={setSandboxShutterS}
        onChangeWb={setSandboxWb}
        expoAdvice={sandboxExpoAdvice}
        lensMm={sandboxLensInfo.mmText}
        lensText={sandboxLensInfo.lensText}
        astroSettings={sandboxAstroSettings}
        onAstroSettingsChange={setSandboxAstroSettings}
        astroSummary={sandboxAstroSummary}
        astroCaps={SANDBOX_ASTRO_CAPS}
        astroAnalysis={sandboxAstroAnalysis}
        events={{
          sunrise: events?.sunrise ? events.sunrise.getTime() : null,
          sunset: events?.sunset ? events.sunset.getTime() : null,
        }}
        nowMs={currentTime.getTime()}
        tzHours={tz}
        sunAltAt={sandboxSunAltAt}
        timelapsePlan={sandboxTlPlan}
        onTimelapsePlanChange={setSandboxTlPlan}
      />
    ),
  };


  return { sheetContent, shutterMoveDriver, setSkyHeaderActions, headerTrackingLabel, headerPickedLabel, dockInset, setDockInset, frameGetView, frameSandbox };
}
export type C9 = C8 & ReturnType<typeof useSkySheet>;
