/**
 * SunCameraWeather.tsx — SunCamera 의 한 덩어리: 미리보기 상태 · 월식 · 이 자리 날씨 불러오기 · 장면 상태.
 *
 * SunCamera.tsx 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 효과 · 훅 호출 순서는 원래와 같고, 앞 단계의 이름은 인자 `c` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다. 렌더 고정 시험: tools/audit/golden-sun-camera.js.
 */
import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { InteractionManager } from 'react-native';
import { useObservedPath } from '../../hooks/useObservedPath';
import { useAppActive } from '../../hooks/useAppActive';
import { localDateString } from '../../utils/localDate';
import { weatherCacheKey, findEntry, findNearestEntry } from '../../utils/cache/cachePolicy';
import { pickTerrainForLocation, fallbackTerrain } from '../../utils/terrain/terrainPick';
import { findPresetTerrain } from '../../utils/terrain/presetTerrains';

import { attitudeFromEuler, type Attitude } from '../../utils/photo/arVision';
import { loadTerrainSampler } from '../../utils/photo/arVisionNative';
import { analyzeScene } from '../../utils/photo/sunCamera';
import { getSunPosition, getMoonPosition, getCelestialEvents } from '../../utils/astronomy/celestial';
import { getInterpolatedWeather, fetchDayWeatherRing } from '../../utils/weather/weather';

import { eclipseEventFor } from '../../utils/astronomy/eclipseEvent';
import { stageAt } from '../../utils/astronomy/eclipsePlan';
import type { C3 } from './SunCameraSense';

export function useSunWeather(c: C3) {
  const { currentTime, latitude, longitude, setEclipseOn, eclipseOn, setEclipseTick, eclipseTick, weatherCacheList, visible, cameraTab, addWeatherCache, terrainCacheList, goldenTimeInfo, terrainSamplerRef, horizonRef, rawRotationRef, fusionRef } = c;
  const appActive = useAppActive();
  const [previewUri, setPreviewUri] = useState<string | null>(null);
  const [simPreviewUri, setSimPreviewUri] = useState<string | null>(null);
  /** 3D 썸네일을 못 만든 이유. 칸을 조용히 지우지 않고 여기 적습니다. */
  const [simPreviewError, setSimPreviewError] = useState<string | null>(null);
  /** §165 셔터 때 볼륨 하늘이 준비 전이어서 스냅샷을 쓰지 않음 — 카드 머리글을 "3D 준비 중" 으로 */
  const [simNotReady, setSimNotReady] = useState(false);
  /** 스냅샷 직전 GL 버퍼 밝기(0~255, −1 = 못 쟀음). 검은 썸네일 진단용. */
  const [simBufferMean, setSimBufferMean] = useState<number>(-1);
  const [capturedQrData, setCapturedQrData] = useState<string | null>(null);

  // 점수 입력 상태
  const [landscapeScore, setLandscapeScore] = useState<number>(5);
  const [weatherScore, setWeatherScore] = useState<number>(5);

  // 업로드 중 상태
  const [isUploading, setIsUploading] = useState<boolean>(false);

  // 촬영 당시 메타데이터 상태
  const [capturedWeatherInfo, setCapturedWeatherInfo] = useState<any>(null);
  const [capturedSimSample, setCapturedSimSample] = useState<any>(null);
  /** 해가 찍은 사진의 어디인지(가로 · 세로 비율). 셔터 순간의 자세로 구하고, 모르면 null(해 근처 비교가 빠집니다). */
  const [capturedSunXY, setCapturedSunXY] = useState<{ x: number; y: number } | null>(null);



  // 현재 태양·달 위치
  const sunPos = useMemo(() => {
    return getSunPosition(currentTime, latitude, longitude);
  }, [currentTime, latitude, longitude]);
  const moonPos = useMemo(() => {
    return getMoonPosition(currentTime, latitude, longitude);
  }, [currentTime, latitude, longitude]);
  const eclipseBucket = Math.floor(currentTime.getTime() / 600000);
  const eclipseLat = Math.round(latitude * 10) / 10, eclipseLon = Math.round(longitude * 10) / 10;
  const eclipseBase = useMemo(
    () => eclipseEventFor(eclipseBucket * 600000, eclipseLat, eclipseLon),
    [eclipseBucket, eclipseLat, eclipseLon],
  );
  useEffect(() => { if (!eclipseBase) setEclipseOn(false); }, [eclipseBase]);
  useEffect(() => {
    if (!eclipseOn || !visible || !appActive) return;
    setEclipseTick(Date.now());
    const id = setInterval(() => setEclipseTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, [eclipseOn, visible, appActive]);
  const eclipseEvent = eclipseBase ? { ...eclipseBase, now: stageAt(eclipseBase.plan, eclipseTick) } : null;

  // ── 동적 일몰/일출 방위각 계산 (현재 날짜 & 위도/경도 물리계산 기준) ──
  const dynamicEventAzimuths = useMemo(() => {
    const events = getCelestialEvents(currentTime, latitude, longitude);
    const sunrisePos = getSunPosition(events.sunrise, latitude, longitude);
    const sunsetPos = getSunPosition(events.sunset, latitude, longitude);
    return {
      sunrise: sunrisePos.azimuth,
      sunset: sunsetPos.azimuth,
    };
  }, [currentTime, latitude, longitude]);

  // ── 이 자리·이 날짜의 날씨 ──
  // ⚠ 예전에는 `weatherCacheList[0]` — **가장 최근에 저장된 항목** — 을 그대로 썼습니다.
  //   캐시는 새 항목을 앞에 넣으므로, 다른 곳(예: 전날 본 여행지)을 마지막으로 봤으면
  //   그곳 날씨로 카메라 하늘을 그렸고, 날짜가 어긋나면 보간이 비어 구름 0 인 맑은 밤이
  //   됐습니다(마쓰모토 흐린 보름밤에 카메라만 별이 보이던 것, §99).
  //   SkyScreen 과 같은 규칙(자리 0.05°, 같은 날짜)으로 고르고, 없으면 받아서 캐시에 넣습니다.
  const camDateStr = localDateString(currentTime);
  // 이 자리 것이 없으면 같은 날짜의 가장 가까운(30km 안) 예보로 그리고, 이 자리 것은 따로 받습니다
  // (§115 — 5km 옮기자 날씨를 못 찾아 흐린 밤이 별하늘이 됐습니다).
  const camExactWeather = useMemo(() => {
    const hit = findEntry(weatherCacheList as any, latitude, longitude, camDateStr) as any;
    return hit && Array.isArray(hit.data) && hit.data.length > 0 ? hit.data : null;
  }, [weatherCacheList, latitude, longitude, camDateStr]);
  const camForecast = useMemo(() => {
    if (camExactWeather) return camExactWeather;
    const near = findNearestEntry(weatherCacheList as any, latitude, longitude, camDateStr) as any;
    return near && Array.isArray(near.data) && near.data.length > 0 ? near.data : null;
  }, [camExactWeather, weatherCacheList, latitude, longitude, camDateStr]);
  // 하늘 화면과 같은 순서로 고릅니다: 내장 프리셋 → 캐시. (예전에는 프리셋을 건너뛰어, 프리셋이
  // 있는 자리에서 두 화면의 산이 달랐습니다.)
  const cachedTerrain = useMemo(() => findPresetTerrain(latitude, longitude)
    ?? pickTerrainForLocation(terrainCacheList as any, latitude, longitude), [terrainCacheList, latitude, longitude]);
  const camWeatherData = useObservedPath(camForecast, latitude, longitude, cachedTerrain?.observerElevation, visible);
  // 받기 상태는 ref 로 둡니다 — 효과가 다시 돌 때(GPS 흔들림 등) 진행 중인 요청을 버리거나 같은 요청을
  // 거듭 보내지 않게. 실패하면 1분 뒤 다시 시도합니다. 예전에는 한 번 실패하면 그 자리·날짜로는 다시
  // 안 받아, 호숫가에서 통신이 한 번 끊긴 뒤로 촬영하기 하늘이 계속 맑았습니다(§115).
  const camWeatherInflightRef = useRef('');
  const camWeatherFailedAtRef = useRef<Record<string, number>>({});
  const camWeatherRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [camWeatherRetryTick, setCamWeatherRetryTick] = useState(0);
  useEffect(() => () => { if (camWeatherRetryTimerRef.current) clearTimeout(camWeatherRetryTimerRef.current); }, []);
  const prevCamDateStrRef = useRef(camDateStr);
  const prevCamLocRef = useRef(`${latitude.toFixed(4)},${longitude.toFixed(4)}`);
  useEffect(() => {
    const locKey = `${latitude.toFixed(4)},${longitude.toFixed(4)}`;
    const isDateChanged = prevCamDateStrRef.current !== camDateStr;
    const isLocChanged = prevCamLocRef.current !== locKey;
    prevCamDateStrRef.current = camDateStr;
    prevCamLocRef.current = locKey;
    if (!visible || camExactWeather || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
    if (latitude === 0 && longitude === 0) return;
    if (cameraTab === 'astro' && isDateChanged && !isLocChanged) return;
    const key = weatherCacheKey(latitude, longitude, camDateStr);
    if (camWeatherInflightRef.current === key) return;   // 이미 받는 중 (429 방지)
    const RETRY_MS = 60_000;
    const scheduleRetry = (ms: number) => {
      if (camWeatherRetryTimerRef.current) clearTimeout(camWeatherRetryTimerRef.current);
      camWeatherRetryTimerRef.current = setTimeout(() => setCamWeatherRetryTick(t => t + 1), ms);
    };
    const failedAt = camWeatherFailedAtRef.current[key];
    if (failedAt && Date.now() - failedAt < RETRY_MS) { scheduleRetry(RETRY_MS - (Date.now() - failedAt)); return; }
    camWeatherInflightRef.current = key;
    const at = new Date(currentTime.getTime());
    const lat = latitude, lon = longitude;
    // ⚠ 하늘 화면과 **같은 함수**(360° 고리, `fetchDayWeatherRing`)로 받습니다. 예전에는 해 방향 ±20° 부채꼴
    //   (`fetchSunsetWeather`)이라, 해에서 먼 쪽을 보면 구름이 비었고(카메라는 어느 쪽이나 봅니다) 같은 칸 키에 하늘
    //   화면의 고리와 서로 다른 모양의 자료가 먼저 들어가 두 화면의 구름이 갈라질 수 있었습니다.
    const fail = () => { camWeatherFailedAtRef.current[key] = Date.now(); scheduleRetry(RETRY_MS); };
    fetchDayWeatherRing(lat, lon, at)
      .then(data => {
        if (!Array.isArray(data) || data.length === 0 || (data as any)[0]?.isFallback) { fail(); return; }
        delete camWeatherFailedAtRef.current[key];
        // 받은 자리 좌표로 넣습니다 — 그 사이 옮겼어도 틀린 자리에 붙지 않습니다.
        addWeatherCache({ key, data, timestamp: Date.now(), latitude: lat, longitude: lon } as any);
      })
      .catch(err => { console.warn('[SunCamera] weather fetch failed:', err); fail(); })
      .finally(() => { if (camWeatherInflightRef.current === key) camWeatherInflightRef.current = ''; });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, camExactWeather, latitude, longitude, camDateStr, camWeatherRetryTick, cameraTab]);

  // ── 오프스크린 시뮬레이터용 29개 다지점 공간 샘플링 시뮬레이션 상태 ──
  const cameraSimState = useMemo(() => {
    const pathData = camWeatherData ?? undefined;
    // ⚠ 예전에는 `terrain: { observerElevation: 50 }` 만 넘겼습니다. 그러면
    //   `SkyScene3D` 가 `sim.terrain.bandAngles` 를 못 찾아 `createTerrainBands`
    //   를 **아예 안 부릅니다** — AR 시뮬레이터와 촬영 썸네일에 산이 통째로
    //   안 나오던 원인입니다(§62). SkyScreen 과 **같은 스토어 캐시**를 봅니다.
    //   캐시가 없으면 예전처럼 빈 지형으로 물러납니다(산만 안 나올 뿐 나머지는 그립니다).
    return {
      pathData,
      azimuth: dynamicEventAzimuths.sunset,
      eventTime: currentTime,
      terrain: cachedTerrain ?? fallbackTerrain(),
    };
  }, [camWeatherData, currentTime, dynamicEventAzimuths.sunset, cachedTerrain]);

  // 하늘 화면과 **같은 식**(scenePrediction) — 예전에는 시정 15km·습도 50%·고도 0 을 박았습니다.
  const camInterpolated = useMemo(
    () => (camWeatherData ? getInterpolatedWeather(camWeatherData, currentTime) : []),
    [camWeatherData, currentTime]
  );

  // 적응형 보정 파라미터 계산 (실시간 업데이트)
  const currentEnhancement = useMemo(() => {
    return analyzeScene(
      sunPos.altitude,
      goldenTimeInfo.minutesToEvent,
      0.5, // 기본 구름 비율 (날씨 캐시에서 가져올 수 있음)
      null,
    );
  }, [sunPos.altitude, goldenTimeInfo.minutesToEvent]);

  // ── 화면 인식 보정 — 산 능선·해·달로 방위를 맞춥니다 (docs/AR_VISION_PLAN.md) ─────────
  // 화면이 열리면 카메라 프리뷰 마운트 직후 여유 프레임에 DEM 지평선을 미리 구해 둡니다.
  useEffect(() => {
    if (!visible || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
    let cancelled = false;
    const task = InteractionManager.runAfterInteractions(() => {
      if (cancelled) return;
      loadTerrainSampler(latitude, longitude).then(d => {
        if (!cancelled && d) {
          terrainSamplerRef.current = d;
          horizonRef.current = d.horizon;
        }
      });
    });
    return () => { cancelled = true; task.cancel(); };
  }, [visible, latitude, longitude]);

  /** 사진을 찍는 **순간**의 센서 자세 — 방위는 지금 화면이 쓰는 융합 방위, 앙각·기울기는 원시 회전. */
  const sensorAttitudeNow = useCallback((): Attitude | null => {
    const raw = rawRotationRef.current;
    const heading = fusionRef.current.heading();
    if (!raw || heading == null) return null;
    const att = attitudeFromEuler(raw.a, raw.b, raw.g);
    return { ...att, yawDeg: heading };
  }, []);

  /**
   * 사진 한 장으로 보정을 풀고, 믿을 만하면 방위에 적용합니다. 반환: 사용자에게 보일 한 줄.
   * ⚠ 사진은 폰을 **세로로** 든 것만 씁니다 — 가로로 들면 저장된 사진이 돌아가 있어 화면 축과
   *   센서 축이 어긋납니다. 1배율만 씁니다(EXIF 초점거리가 디지털 줌을 반영하지 않을 수 있음).
   */

  return { previewUri, setPreviewUri, simPreviewUri, setSimPreviewUri, simPreviewError, setSimPreviewError, simNotReady, setSimNotReady, simBufferMean, setSimBufferMean, capturedQrData, setCapturedQrData, landscapeScore, setLandscapeScore, weatherScore, setWeatherScore, isUploading, setIsUploading, capturedWeatherInfo, setCapturedWeatherInfo, capturedSimSample, setCapturedSimSample, capturedSunXY, setCapturedSunXY, sunPos, moonPos, eclipseBucket, eclipseLat, eclipseBase, eclipseEvent, dynamicEventAzimuths, camDateStr, camExactWeather, camWeatherData, camWeatherInflightRef, camWeatherFailedAtRef, camWeatherRetryTimerRef, camWeatherRetryTick, setCamWeatherRetryTick, prevCamDateStrRef, prevCamLocRef, cameraSimState, camInterpolated, currentEnhancement, sensorAttitudeNow };
}
export type C4 = C3 & ReturnType<typeof useSunWeather>;
