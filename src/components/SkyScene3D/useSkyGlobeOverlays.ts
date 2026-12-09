/**
 * useSkyGlobeOverlays.ts — 지도/지구본 오버레이용 천체 위치, 24시간 등시선(터미네이터), 야간 그림자 폴리곤 및 구름 탑다운 링 훅.
 */
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import * as d3 from 'd3-geo';
import {
  getMoonPhase,
  getSublunarPoint,
  getSubsolarPoint,
  getTerminatorSegments,
} from '../../utils/astronomy/celestial';
import { fetchDayWeatherRing, type CloudPathData } from '../../utils/weather/weather';
import { sameBucket } from '../../utils/weather/weatherCacheKey';
import { useCelestialStore } from '../../store/useCelestialStore';
import { P_FADE_START, P_MAP_MOUNT } from '../../utils/navigation/zoomContinuum';
import { useCloudTopView } from '../IsolineMap/useCloudTopView';

export interface UseSkyGlobeOverlaysParams {
  isActive: boolean;
  overlayLive: boolean;
  overlayPrewarm: boolean;
  overlayWarm: boolean;
  zoomProgressState: number;
  currentTime: Date;
  location: any;
  prewarmMinuteRef: MutableRefObject<number>;
}

export function useSkyGlobeOverlays(params: UseSkyGlobeOverlaysParams) {
  const {
    isActive,
    overlayLive,
    overlayPrewarm,
    overlayWarm,
    zoomProgressState,
    currentTime,
    location,
    prewarmMinuteRef,
  } = params;

  const overlayReadyForMap = (overlayLive || overlayPrewarm) && (zoomProgressState >= P_MAP_MOUNT || overlayWarm || overlayPrewarm);
  const overlayMinute = Math.floor(currentTime.getTime() / 60000);
  const globeCelestialData = useMemo(() => {
    if (!overlayReadyForMap) return null;
    // 미리 띄운 채 가만히 있는 동안(지도·구가 안 보임)엔 시각을 따라가지 않습니다 — 시간 슬라이더를 밀 때마다 다시 세지 않게.
    const gm = (overlayLive || zoomProgressState > P_MAP_MOUNT) ? overlayMinute : prewarmMinuteRef.current;
    const date = new Date(gm * 60000);
    return {
      date,
      subsolar: getSubsolarPoint(date),
      terminator: getTerminatorSegments(date),
      sublunar: getSublunarPoint(date),
      moonFraction: getMoonPhase(date).fraction,
    };
  }, [overlayReadyForMap, overlayMinute, overlayLive, zoomProgressState > P_MAP_MOUNT]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── 지도 및 지구본용 등시선(Isochrone) 24시간 일출·일몰 격자선 — 고른 날짜(관측지 현지)가 바뀔 때만 ──
  const overlayTzMs = (useCelestialStore.getState().timezoneOffsetHours ?? 0) * 3600000;
  const overlayDayKey = new Date(overlayMinute * 60000 + overlayTzMs).toISOString().slice(0, 10);
  const allTerminators = useMemo(() => {
    if (!overlayReadyForMap) return [];
    const list = [];
    const base = new Date(new Date(overlayDayKey).getTime() - overlayTzMs);
    const step = 60; // 1시간 간격 등시선

    for (let min = 0; min < 1440; min += step) {
      const time = new Date(base.getTime() + min * 60 * 1000);
      const segments = getTerminatorSegments(time);
      list.push({
        time,
        sunrise: segments.sunrise,
        sunset: segments.sunset,
      });
    }
    return list;
  }, [overlayReadyForMap, overlayDayKey, overlayTzMs]);

  // ── 지구 밤 영역(Night shadow) 2D/3D 폴리곤 ─────────────────────────────────
  const nightPolygonCoords = useMemo(() => {
    if (!globeCelestialData) return [];
    try {
      const circleGeoJSON = d3.geoCircle().center([globeCelestialData.subsolar.longitude, globeCelestialData.subsolar.latitude]).radius(90)();
      if (!circleGeoJSON || !circleGeoJSON.coordinates) return [];
      const segments: Array<Array<{ latitude: number; longitude: number }>> = [];
      if (circleGeoJSON.type === 'Polygon') {
        circleGeoJSON.coordinates.forEach((ring: any) => {
          const seg = ring.map((pt: [number, number]) => ({ longitude: pt[0], latitude: pt[1] }));
          if (seg.length > 0) segments.push(seg);
        });
      } else if (circleGeoJSON.type === 'MultiPolygon') {
        circleGeoJSON.coordinates.forEach((polygon: any) => {
          polygon.forEach((ring: any) => {
            const seg = ring.map((pt: [number, number]) => ({ longitude: pt[0], latitude: pt[1] }));
            if (seg.length > 0) segments.push(seg);
          });
        });
      }
      return segments;
    } catch (e) {
      return [];
    }
  }, [globeCelestialData?.subsolar]);

  // ── 시뮬레이션 구름 탑다운 뷰 (하늘 시뮬레이션의 구름을 지도와 지구본 위에 투영) ───
  const [cloudRing, setCloudRing] = useState<CloudPathData[] | null>(null);
  const cloudRingFetchRef = useRef<{ lat: number; lon: number; dayKey: string; ms: number } | null>(null);
  useEffect(() => {
    if (!isActive || zoomProgressState < P_MAP_MOUNT) return;
    const cLat = location?.coords?.latitude ?? 37.5;
    const cLon = location?.coords?.longitude ?? 127.0;
    const targetDayDate = new Date(overlayMinute * 60000);
    // 줌을 오르내릴 때마다 다시 받지 않습니다 — 같은 날씨 칸(0.02°)·같은 날짜에서 10 분 안이면 그대로.
    const last = cloudRingFetchRef.current;
    if (
      last &&
      sameBucket(last.lat, last.lon, cLat, cLon) &&
      last.dayKey === overlayDayKey &&
      Date.now() - last.ms < 10 * 60 * 1000
    ) {
      return;
    }
    let alive = true;
    fetchDayWeatherRing(cLat, cLon, targetDayDate)
      .then((r) => {
        if (!alive) return;
        cloudRingFetchRef.current = { lat: cLat, lon: cLon, dayKey: overlayDayKey, ms: Date.now() };
        setCloudRing(r);
      })
      .catch((err) => console.warn('지도 구름 탑다운 링 수신 실패:', err));
    return () => { alive = false; };
  }, [isActive, zoomProgressState >= P_MAP_MOUNT, location?.coords?.latitude, location?.coords?.longitude, overlayDayKey]);

  // 고리 중심 — 위에서 본 구름을 그 자리의 해·달 고도로 칠합니다(밤엔 어둡게, 2026-11-18).
  const cloudRingCenter = cloudRingFetchRef.current
    ?? (location?.coords ? { lat: location.coords.latitude, lon: location.coords.longitude } : null);
  const topView = useCloudTopView(cloudRing, overlayMinute * 60000, zoomProgressState >= P_FADE_START - 0.08,
    cloudRingCenter ? { lat: cloudRingCenter.lat, lon: cloudRingCenter.lon } : null);


  return {
    overlayMinute,
    overlayDayKey,
    globeCelestialData,
    allTerminators,
    nightPolygonCoords,
    cloudRing,
    topView,
  };
}
