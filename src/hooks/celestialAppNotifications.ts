/**
 * celestialAppNotifications.ts — 앱 시작 화면 훅(useCelestialApp)이 쓰던 알림 코드(2026-12-09 분해; 본문은 줄 그대로).
 *   · 모듈 수준: 알림 처리기 · Android 채널 · 권한 요청 · 그날 예보 가져오기 · 일몰/일출 판정 · 알림 예약 함수.
 *   · `useSkyNotifications`: 오늘의 노을 · 내일의 일출 알림 예약(+ 앱 아이콘 · 위젯 글자 갱신)과 하늘 이벤트 알림 계획 효과 둘.
 * 이 파일을 불러오는 순간 알림 처리기 · 채널이 설정됩니다(예전에는 useCelestialApp.ts 를 불러올 때).
 */
import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { setAppIcon, getAppIcon } from 'expo-dynamic-app-icon';
import { useCelestialStore } from '../store/useCelestialStore';
import { getCelestialEvents } from '../utils/astronomy/celestial';
import { cachedSunForecast, eventVerdict, hasDataAt, isGoodOrBetter, observerElevationFrom, type EventSide, type Quality } from '../utils/weather/sunForecast';
import { observedPath } from '../utils/weather/observedWeather';
import { fetchDayWeatherRing, getInterpolatedWeather, type CloudPathData } from '../utils/weather/weather';
import { localDateString } from '../utils/localDate';
import { sameBucket } from '../utils/cache/cachePolicy';
import { t, translateSunsetDesc, Language } from '../utils/ui/i18n';
import { airQualityNote } from '../utils/weather/airQuality';
import { syncSkyWidgetForLocation } from '../utils/ui/widgetStorage';
import { DEFAULT_NOTIF_PREFS, SKY_NOTIF_KINDS, planSkyNotifications } from '../utils/notify/notificationPlan';
import { cancelScheduledByPrefix, hasNotificationPermission, scheduleSkyPlan } from '../utils/notify/notificationScheduler';

const L3 = (lang: Language, ko: string, en: string, ja: string) => (lang === 'ko' ? ko : lang === 'ja' ? ja : en);

if (Platform.OS !== 'web') {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
      shouldShowBanner: true,
      shouldShowList: true,
    }),
  });
}

// Android 전용 High-Priority 알림 채널 생성 (OS 절전 모드 우회 및 헤드업 팝업 보장)
if (Platform.OS === 'android') {
  Notifications.setNotificationChannelAsync('beforeglow-sunset-channel', {
    name: 'Sunset & Sunrise Alerts',
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 250, 250, 250],
    // 시스템 `glow`(디자인 3단). ⚠ 안드로이드 채널 설정은 처음 만든 뒤 바뀌지 않으므로 새로 설치한 기기부터입니다.
    lightColor: '#F97316',
    sound: 'default',
    enableVibrate: true,
    enableLights: true,
  });
}

export const requestNotificationPermission = async () => {
  if (Platform.OS === 'web') return false;
  const { status: existingStatus } = await Notifications.getPermissionsAsync();
  let finalStatus = existingStatus;
  if (existingStatus !== 'granted') {
    const { status } = await Notifications.requestPermissionsAsync();
    finalStatus = status;
  }
  return finalStatus === 'granted';
};

/**
 * 저장된 캐시가 있으면 네트워크를 아예 타지 않고 캐시를 돌려줍니다.
 * 없을 때만 단 1회 네트워크로 날씨를 요청합니다.
 */
export const getOrFetchWeatherData = async (
  lat: number,
  lon: number,
  targetTime: Date,
  azimuth?: number,
  cacheOnly: boolean = false,
  signal?: AbortSignal
): Promise<CloudPathData[] | null> => {
  try {
    const dateStr = localDateString(targetTime);
    const cached = useCelestialStore.getState().weatherCacheList.find(c =>
      c.key.includes(dateStr) && sameBucket(c.latitude, c.longitude, lat, lon)
    );
    if (cached?.data && Array.isArray(cached.data) && cached.data.length > 0) {
      if (__DEV__) console.log(`[useCelestialApp] Weather cache hit for ${dateStr} — network skipped`);
      return cached.data as CloudPathData[];
    }
    if (cacheOnly || !useCelestialStore.getState().isCacheHydrated || signal?.aborted) return null;
    return await fetchDayWeatherRing(lat, lon, targetTime, false, signal);
  } catch (err) {
    if (signal?.aborted) return null;
    if (__DEV__) console.warn('[useCelestialApp] getOrFetchWeatherData failed:', err);
    return null;
  }
};

/**
 * 그날 일몰의 구름·하늘 표지와 대기질 한 줄(**그날 예보**). 받지 못하면 null — 다른 날 표지를 빌려 쓰지
 * 않습니다. 캐시가 없으면 429 한도 초과 방지를 위해 네트워크를 무리하게 태우지 않고 null을 반환합니다.
 */
/** 판정에 쓸 관측 높이 — 01 하늘 · 02 예보와 같은 규칙(`observerElevationFrom`). */
const elevFor = (lat: number, lon: number) => {
  const st = useCelestialStore.getState();
  return observerElevationFrom(st.terrainCacheList, lat, lon, st.location?.coords?.altitude);
};

export interface NotifVerdict {
  verdictLabel: string;
  score: number;
  reason: string;
  peakHHMM: string;
  quality: Quality;
  good: boolean;
  airNote: string;
  peakTime: Date;
  prediction: NonNullable<ReturnType<typeof eventVerdict>>['prediction'];
}

const fmtHHMM = (d: Date, tzHours: number) => {
  const l = new Date(d.getTime() + tzHours * 3_600_000);
  return `${String(l.getUTCHours()).padStart(2, '0')}:${String(l.getUTCMinutes()).padStart(2, '0')}`;
};

export const verdictFromWeather = (
  forecast: readonly CloudPathData[],
  eventTime: Date,
  side: EventSide,
  lat: number,
  lon: number,
  language: Language,
  tzHours: number,
): NotifVerdict | null => {
  // 화면이 받아 둔 관측이 있으면 같은 보정을 씁니다(없으면 예보 그대로 — 알림 때문에 따로 받지는 않음).
  const groundM = elevFor(lat, lon);
  const wx = observedPath(forecast as CloudPathData[], { lat, lon, groundM });
  const peak = eventVerdict(wx, eventTime, side, lat, lon, groundM);
  if (!peak) return null;
  const pred = peak.prediction;
  const obs = getInterpolatedWeather(wx, peak.time)[0];
  return {
    verdictLabel: t(('verdict' + pred.quality) as any, language),
    score: Math.round(pred.score),
    reason: translateSunsetDesc(pred.description, language),
    peakHHMM: fmtHHMM(peak.time, tzHours),
    quality: pred.quality,
    good: isGoodOrBetter(pred.quality),
    airNote: obs ? airQualityNote(obs, language) : '',
    peakTime: peak.time,
    prediction: pred,
  };
};

export const sunsetLabelsFor = async (
  lat: number, lon: number, sunset: Date, language: Language, tzHours: number, cacheOnly: boolean = true, signal?: AbortSignal
): Promise<NotifVerdict | null> => {
  try {
    const ring = await getOrFetchWeatherData(lat, lon, sunset, undefined, cacheOnly, signal);
    if (signal?.aborted) return null;
    // 그날 링이 없으면 02 예보가 받아 둔 16일 자료(관측점 + 해 쪽 줄)로 — 네트워크는 쓰지 않습니다.
    const wx = ring && ring.length > 0 ? ring : (cachedSunForecast(lat, lon)?.path ?? null);
    if (!wx || wx.length === 0 || !hasDataAt(wx, sunset)) return null;
    return verdictFromWeather(wx, sunset, 'sunset', lat, lon, language, tzHours);
  } catch (e) {
    if (signal?.aborted) return null;
    if (__DEV__) console.warn('[Notification] Day forecast failed:', sunset.toISOString(), e);
    return null;
  }
};

export const scheduleSunsetNotification = async (
  sunsetTime: Date,
  /** null 이면 예보 없이 "일몰 2시간 전" 만 알립니다(예보를 못 받았을 때 맑음이라고 지어내지 않습니다). */
  verdict: Pick<NotifVerdict, 'verdictLabel' | 'score' | 'reason' | 'peakHHMM'> | null,
  language: Language,
  triggerTime?: Date,
  imageUri?: string | null,
  customIdentifier: string = 'sunset-alert',
  /** 대기질 한 줄(`airQuality.airQualityNote`). 빈 문자열이면 붙이지 않습니다. */
  airNote: string = '',
  /** 예보를 받은 날로부터 알림이 울리는 날까지 며칠인지. 1 이상이면 본문에 밝힙니다. */
  staleDays: number = 0
) => {
  try {
    const effectiveTrigger = triggerTime ?? new Date(sunsetTime.getTime() - 2 * 60 * 60 * 1000);
    if (effectiveTrigger.getTime() <= Date.now()) return;

    const title = t('sunsetNotificationTitle', language);
    const body = verdict == null
      ? t('sunsetNotificationBodyNoForecast', language)
      : L3(
          language,
          `오늘 일몰: ${verdict.verdictLabel} (${verdict.score}점 · 가장 붉을 때 ${verdict.peakHHMM}).`,
          `Tonight's sunset: ${verdict.verdictLabel} (${verdict.score}/100 · peak ${verdict.peakHHMM}).`,
          `今日の日の入り：${verdict.verdictLabel}（${verdict.score}点・見頃 ${verdict.peakHHMM}）。`,
        )
        + (verdict.reason ? ` ${verdict.reason}` : '')
        + (staleDays > 0 ? ' ' + t('sunsetNotificationStale', language).replace('{n}', String(staleDays)) : '')
        + (airNote ? ' ' + airNote : '');

    await Notifications.cancelScheduledNotificationAsync(customIdentifier);
    await Notifications.scheduleNotificationAsync({
      identifier: customIdentifier,
      content: {
        title,
        body,
        sound: true,
        ...(Platform.OS === 'android' ? { channelId: 'beforeglow-sunset-channel' } : {}),
        ...(imageUri ? {
          attachments: [{
            url: imageUri,
            identifier: 'sunset-preview',
            type: 'public.jpeg',
            hideThumbnail: false,
          }],
          ...(Platform.OS === 'android' ? {
            android: {
              notificationStyle: {
                type: 'bigpicture',
                picture: imageUri,
                largeIcon: imageUri,
              },
            },
          } : {}),
        } : {}),
      },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: effectiveTrigger },
    });
    if (__DEV__) console.log(`[Sunset Notification Scheduled: ${customIdentifier}]`, effectiveTrigger, verdict?.verdictLabel, verdict?.score, imageUri ? '🏞 image attached' : '');
  } catch (err) {
    console.error('Failed to schedule sunset notification:', err);
  }
};

export const scheduleSunriseNotification = async (
  sunriseTime: Date,
  verdict: Pick<NotifVerdict, 'verdictLabel' | 'score' | 'reason' | 'peakHHMM'> | null,
  language: Language,
  triggerTime?: Date,
  imageUri?: string | null,
  customIdentifier: string = 'sunrise-alert',
  airNote: string = ''
) => {
  try {
    let effectiveTrigger = triggerTime;
    if (!effectiveTrigger) {
      effectiveTrigger = new Date(sunriseTime.getTime());
      effectiveTrigger.setDate(effectiveTrigger.getDate() - 1);
      effectiveTrigger.setHours(22, 0, 0, 0);
    }
    if (effectiveTrigger.getTime() <= Date.now()) return;

    const title = t('sunriseNotificationTitle', language);
    const body = verdict == null
      ? t('sunriseNotificationBodyNoForecast', language)
      : L3(
          language,
          `내일 일출: ${verdict.verdictLabel} (${verdict.score}점 · 가장 붉을 때 ${verdict.peakHHMM}).`,
          `Tomorrow's sunrise: ${verdict.verdictLabel} (${verdict.score}/100 · peak ${verdict.peakHHMM}).`,
          `明日の日の出：${verdict.verdictLabel}（${verdict.score}点・見頃 ${verdict.peakHHMM}）。`,
        )
        + (verdict.reason ? ` ${verdict.reason}` : '')
        + (airNote ? ' ' + airNote : '');

    await Notifications.cancelScheduledNotificationAsync(customIdentifier);
    await Notifications.scheduleNotificationAsync({
      identifier: customIdentifier,
      content: {
        title,
        body,
        sound: true,
        ...(Platform.OS === 'android' ? { channelId: 'beforeglow-sunset-channel' } : {}),
        ...(imageUri ? {
          ...(Platform.OS === 'android' ? {
            android: {
              notificationStyle: {
                type: 'bigpicture',
                picture: imageUri,
                largeIcon: imageUri,
              },
            },
          } : {}),
          ...(Platform.OS === 'ios' ? {
            attachments: [{
              url: imageUri,
              identifier: 'sunrise-preview',
              type: 'public.jpeg',
              hideThumbnail: false,
            }],
          } : {}),
        } : {}),
      },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: effectiveTrigger },
    });
    if (__DEV__) console.log(`[Sunrise Notification Scheduled: ${customIdentifier}]`, effectiveTrigger, verdict?.verdictLabel, verdict?.score, imageUri ? '🏞 image attached' : '');
  } catch (err) {
    console.error('Failed to schedule sunrise notification:', err);
  }
};

type Events = ReturnType<typeof getCelestialEvents>;
type Loc = ReturnType<typeof useCelestialStore.getState>['location'];

/** 홈 화면 위젯은 앱에서 탐색 중인 장소가 아니라 실제 GPS 현재 위치(homeCoords)만 추적합니다. */
function useHomeWidgetSync(isCacheHydrated: boolean, fallbackLocation: Loc) {
  const homeCoords = useCelestialStore((s) => s.homeCoords);
  useEffect(() => {
    if (Platform.OS === 'web' || !isCacheHydrated) return;
    if (homeCoords) {
      void syncSkyWidgetForLocation(homeCoords.latitude, homeCoords.longitude);
    } else if (fallbackLocation) {
      void syncSkyWidgetForLocation(fallbackLocation.coords.latitude, fallbackLocation.coords.longitude, { onlyIfEmpty: true });
    }
  }, [isCacheHydrated, homeCoords?.latitude, homeCoords?.longitude, fallbackLocation?.coords.latitude, fallbackLocation?.coords.longitude]);
}

/** 오늘의 스마트 노을 · 내일의 일출 알림과 하늘 이벤트 알림 — 예전 useCelestialApp 안의 효과 셋을 그대로 옮김. */
export function useSkyNotifications(p: {
  isCacheHydrated: boolean;
  location: Loc;
  events: Events;
  notifPrefs: typeof DEFAULT_NOTIF_PREFS;
  language: Language;
  timezoneOffsetHours: number;
}) {
  const { isCacheHydrated, location, notifPrefs, language, timezoneOffsetHours } = p;
  useHomeWidgetSync(isCacheHydrated, location);
  const lastSunsetDateRef = useRef<string | null>(null);
  const lastSunriseDateRef = useRef<string | null>(null);
  const goodOnlyRef = useRef<boolean | null>(null);
  // 알림은 타임머신 선택 날짜가 아니라 실제 오늘 날짜(wall-clock) 기준으로만 예약합니다.
  const realTodayStr = localDateString(new Date());

  // 오늘의 스마트 노을 및 내일의 일출 알림 스케줄링 (+ 동적 앱아이콘 업데이트 연동)
  useEffect(() => {
    if (Platform.OS === 'web' || !isCacheHydrated || !location) return;

    let cancelled = false;
    const abortCtrl = new AbortController();
    const lat = location.coords.latitude;
    const lon = location.coords.longitude;
    const todayEvents = getCelestialEvents(new Date(), lat, lon);

    // "좋음 이상만" 을 바꾸면 오늘 이미 예약한 것도 다시 걸러야 합니다.
    if (goodOnlyRef.current !== notifPrefs.goodOnly) {
      goodOnlyRef.current = notifPrefs.goodOnly;
      lastSunsetDateRef.current = null;
      lastSunriseDateRef.current = null;
    }

    // 알림 설정에서 끈 예보는 예약을 지우고 다음에 켤 때 다시 예약되게 합니다.
    if (!notifPrefs.sunsetForecast) { lastSunsetDateRef.current = null; cancelScheduledByPrefix('sunset-alert'); }
    if (!notifPrefs.sunriseForecast) { lastSunriseDateRef.current = null; cancelScheduledByPrefix('sunrise-alert'); }

    // 1) 일몰(노을) 알림 스케줄링
    if (todayEvents.sunset && notifPrefs.sunsetForecast) {
      const sunsetTime = todayEvents.sunset;
      const sunsetDateStr = sunsetTime.toDateString();

      // 알림 트리거 시각: 일몰 2시간 전. 단 그 시각이 이미 지났으면 현재+5분으로 대체 (앱을 늦게 열었을 때도 받을 수 있음)
      const hasTriggerWindow = sunsetTime.getTime() > Date.now() + 5 * 60 * 1000; // 일몰이 최소 5분 이후

      if (hasTriggerWindow && lastSunsetDateRef.current !== sunsetDateStr) {
        lastSunsetDateRef.current = sunsetDateStr;
        const scheduleSunsetAlert = async () => {
          try {
            const hasPermission = await requestNotificationPermission();
            if (cancelled || abortCtrl.signal.aborted) { lastSunsetDateRef.current = null; return; }
            if (!hasPermission) {
              lastSunsetDateRef.current = null;
              return;
            }

            // 예보를 못 받으면 null — 예전에는 '맑음 / 깨끗' 을 기본으로 박아 받지도 않은 예보를 알렸습니다.
            let day0Verdict: NotifVerdict | null = null;
            let sunsetWeather: CloudPathData[] | null = null;
            try {
              const weatherData = await getOrFetchWeatherData(lat, lon, sunsetTime, undefined, false, abortCtrl.signal);
              if (cancelled || abortCtrl.signal.aborted) { lastSunsetDateRef.current = null; return; }
              sunsetWeather = weatherData;
              if (weatherData && weatherData.length > 0) {
                day0Verdict = verdictFromWeather(weatherData, sunsetTime, 'sunset', lat, lon, language, timezoneOffsetHours);
                if (day0Verdict) {
                  const { prediction } = day0Verdict;

                  // 앱아이콘: Epic → epic, Overcast → muted, 그 외 → clear
                  try {
                    let targetIcon: 'spiconmuted' | 'spiconclear' | 'spiconepic' = 'spiconclear';
                    if (prediction.quality === 'Epic') targetIcon = 'spiconepic';
                    else if (prediction.quality === 'Overcast') targetIcon = 'spiconmuted';
                    if (typeof setAppIcon === 'function') {
                      const currentIcon = getAppIcon();
                      if (currentIcon !== targetIcon) {
                        setAppIcon(targetIcon);
                        if (__DEV__) console.log(`[AppIcon] Set to: ${targetIcon} (quality:${prediction.quality} score:${day0Verdict.score})`);
                      }
                    }
                  } catch (iconErr) {
                    console.warn('[AppIcon] Failed to set alternate app icon:', iconErr);
                  }
                }
              }
            } catch (weatherErr) {
              if (cancelled || abortCtrl.signal.aborted) { lastSunsetDateRef.current = null; return; }
              console.warn('[Notification] Weather fetch failed, using default labels:', weatherErr);
            }

            // 예전 노을 예약만 지웁니다 — 전부 지우면(cancelAll) 일출·하늘 이벤트 알림까지 사라졌습니다.
            await cancelScheduledByPrefix('sunset-alert-day-');
            if (cancelled || abortCtrl.signal.aborted) { lastSunsetDateRef.current = null; return; }

            // 향후 7일간 다일 사전 알림 스케줄링 (앱을 일주일 동안 켜지 않아도 OS 스케줄러가 매일 일몰 2시간 전에 알림 발송).
            // ⚠ 날마다 **그날 예보**를 받습니다. 예전에는 7일 모두 오늘 표지·오늘 그림을 붙여, 맑은 오늘 뒤 비 오는
            //   내일도 "맑음" 으로 울렸습니다. 그림(3D 시뮬)은 오늘 것만 만들고 다른 날은 붙이지 않습니다.
            //   앱을 열면(날짜가 바뀌면) 다시 예약하므로, 며칠 전 예보로 울리는 건 앱을 열지 않은 날뿐이고 본문에 밝힙니다.
            for (let dayOffset = 0; dayOffset < 7; dayOffset++) {
              if (cancelled || abortCtrl.signal.aborted) { lastSunsetDateRef.current = null; return; }
              const futureDate = new Date(Date.now() + dayOffset * 24 * 60 * 60 * 1000);
              const dayEvents = getCelestialEvents(futureDate, lat, lon);
              if (!dayEvents.sunset) continue;

              const fSunset = dayEvents.sunset;
              const fIdealTrigger = fSunset.getTime() - 2 * 60 * 60 * 1000;
              if (fIdealTrigger <= Date.now() && dayOffset > 0) continue;

              const notifId = `sunset-alert-day-${dayOffset}`;
              const triggerTime = new Date(fIdealTrigger > Date.now() ? fIdealTrigger : Date.now() + (5 + dayOffset) * 60 * 1000);
              if (dayOffset === 0) {
                const v0 = (sunsetWeather?.length && hasDataAt(sunsetWeather, fSunset))
                  ? (day0Verdict ?? verdictFromWeather(sunsetWeather, fSunset, 'sunset', lat, lon, language, timezoneOffsetHours))
                  : await sunsetLabelsFor(lat, lon, fSunset, language, timezoneOffsetHours, true, abortCtrl.signal);
                if (cancelled || abortCtrl.signal.aborted) { lastSunsetDateRef.current = null; return; }
                if (notifPrefs.goodOnly && !v0?.good) continue;
                await scheduleSunsetNotification(fSunset, v0, language, triggerTime, null, notifId, v0?.airNote ?? '');
              } else {
                const day = await sunsetLabelsFor(lat, lon, fSunset, language, timezoneOffsetHours, true, abortCtrl.signal);
                if (cancelled || abortCtrl.signal.aborted) { lastSunsetDateRef.current = null; return; }
                // 예보가 없는 날(day === null)도 "좋음" 이라고 할 수 없으니 보내지 않습니다.
                if (notifPrefs.goodOnly && !day?.good) continue;
                await scheduleSunsetNotification(fSunset, day, language, triggerTime, null, notifId, day?.airNote ?? '', dayOffset);
              }
            }
          } catch (err) {
            if (cancelled || abortCtrl.signal.aborted) { lastSunsetDateRef.current = null; return; }
            console.error('Failed to schedule multi-day sunset notifications:', err);
            lastSunsetDateRef.current = null;
          }
        };
        scheduleSunsetAlert();
      }
    }

    // 2) 일출 알림 스케줄링 (전날 밤 10시 시점이 미래인 경우)
    if (todayEvents.sunrise && notifPrefs.sunriseForecast) {
      const sunriseTime = todayEvents.sunrise;
      const sunriseDateStr = sunriseTime.toDateString();
      const alertTime = new Date(sunriseTime.getTime());
      alertTime.setDate(alertTime.getDate() - 1);
      alertTime.setHours(22, 0, 0, 0); // 전날 22:00

      // 전날 22시가 이미 지났으면 현재+5분으로 대체 (당일 앱을 열었을 때도 받을 수 있음)
      const hasSunriseWindow = sunriseTime.getTime() > Date.now() + 5 * 60 * 1000;
      if (hasSunriseWindow && lastSunriseDateRef.current !== sunriseDateStr) {
        lastSunriseDateRef.current = sunriseDateStr;
        const effectiveSunriseTrigger = new Date(
          alertTime.getTime() > Date.now() ? alertTime.getTime() : Date.now() + 5 * 60 * 1000
        );
        const scheduleSunriseAlert = async () => {
          try {
            const hasPermission = await requestNotificationPermission();
            if (cancelled || abortCtrl.signal.aborted) { lastSunriseDateRef.current = null; return; }
            if (!hasPermission) {
              lastSunriseDateRef.current = null;
              return;
            }

            let sunriseVerdict: NotifVerdict | null = null;
            try {
              const weatherData = await getOrFetchWeatherData(lat, lon, sunriseTime, undefined, false, abortCtrl.signal);
              if (cancelled || abortCtrl.signal.aborted) { lastSunriseDateRef.current = null; return; }
              if (weatherData && weatherData.length > 0 && hasDataAt(weatherData, sunriseTime)) {
                sunriseVerdict = verdictFromWeather(weatherData, sunriseTime, 'sunrise', lat, lon, language, timezoneOffsetHours);
                if (sunriseVerdict) {
                  const { prediction } = sunriseVerdict;

                  try {
                    let targetIcon: 'spiconmuted' | 'spiconclear' | 'spiconepic' = 'spiconclear';
                    if (prediction.quality === 'Epic') targetIcon = 'spiconepic';
                    else if (prediction.quality === 'Overcast') targetIcon = 'spiconmuted';

                    if (typeof setAppIcon === 'function') {
                      const currentIcon = getAppIcon();
                      if (currentIcon !== targetIcon) {
                        setAppIcon(targetIcon);
                        if (__DEV__) console.log(`[AppIcon] Set to: ${targetIcon} (quality:${prediction.quality} score:${sunriseVerdict.score})`);
                      }
                    }
                  } catch (iconErr) {
                    console.warn('[AppIcon] Failed to set alternate app icon:', iconErr);
                  }

                }
              }
            } catch (weatherErr) {
              if (cancelled || abortCtrl.signal.aborted) { lastSunriseDateRef.current = null; return; }
              console.warn('[Notification] Weather fetch failed for sunrise, using default labels:', weatherErr);
            }

            if (cancelled || abortCtrl.signal.aborted) { lastSunriseDateRef.current = null; return; }
            if (notifPrefs.goodOnly && !sunriseVerdict?.good) {
              await Notifications.cancelScheduledNotificationAsync('sunrise-alert');
              return;
            }
            await scheduleSunriseNotification(sunriseTime, sunriseVerdict, language, effectiveSunriseTrigger, null, undefined, sunriseVerdict?.airNote ?? '');
          } catch (err) {
            if (cancelled || abortCtrl.signal.aborted) { lastSunriseDateRef.current = null; return; }
            console.error('Failed to schedule sunrise notification:', err);
            lastSunriseDateRef.current = null;
          }
        };
        scheduleSunriseAlert();
      }
    }

    return () => {
      cancelled = true;
      abortCtrl.abort();
    };
  }, [isCacheHydrated, location?.coords.latitude, location?.coords.longitude, realTodayStr, notifPrefs.sunsetForecast, notifPrefs.sunriseForecast, notifPrefs.goodOnly]);

  // 하늘 이벤트 알림(골든아워·블루아워·월출·가는 달·은하수·행성) — 설정·위치·언어·실제 오늘 날짜가 바뀌면 다시 계획합니다.
  const skyPlanKey = JSON.stringify([
    notifPrefs.golden, notifPrefs.blue, notifPrefs.moonrise, notifPrefs.crescent, notifPrefs.milkyway, notifPrefs.planets, notifPrefs.leadMin,
    location ? Math.round(location.coords.latitude * 100) / 100 : null, location ? Math.round(location.coords.longitude * 100) / 100 : null,
    language, timezoneOffsetHours, realTodayStr,
  ]);
  useEffect(() => {
    if (Platform.OS === 'web' || !location) return;
    const anyOn = SKY_NOTIF_KINDS.some((k) => notifPrefs[k]);
    let cancelled = false;
    (async () => {
      if (!anyOn) { await cancelScheduledByPrefix('sky-'); return; }
      if (!(await hasNotificationPermission(true)) || cancelled) return;
      const plan = planSkyNotifications({
        latitude: location.coords.latitude,
        longitude: location.coords.longitude,
        now: new Date(),
        prefs: notifPrefs,
        language,
        tzOffsetHours: timezoneOffsetHours,
      });
      if (!cancelled) await scheduleSkyPlan(plan);
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [skyPlanKey]);
}
