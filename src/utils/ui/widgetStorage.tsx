import React from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { requestWidgetUpdate } from 'react-native-android-widget';
import { SunsetWidget, SkySector, SkySectors, WidgetData } from '../../widgets/SunsetWidget';

const WIDGET_STORAGE_KEY = '@forescape_sky_widget_v2';
const SECTOR_OFFSET_KM = 30;
const FETCH_TIMEOUT_MS = 6000;
const MIN_REFRESH_GAP_MS = 10 * 60 * 1000; // 10분 이내 중복 네트워크 요청 방지

const DEFAULT_SECTOR: SkySector = { cloudPct: 20, precipMm: 0 };

export const DEFAULT_WIDGET_DATA: WidgetData = {
  lat: 37.5665,
  lon: 126.978,
  updatedAtMs: 0,
  sectors: {
    center: { ...DEFAULT_SECTOR },
    N: { ...DEFAULT_SECTOR },
    E: { ...DEFAULT_SECTOR },
    S: { ...DEFAULT_SECTOR },
    W: { ...DEFAULT_SECTOR },
  },
};

function offsetLatLon(lat: number, lon: number, dNorthKm: number, dEastKm: number): [number, number] {
  const dLat = dNorthKm / 111.32;
  const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));
  const dLon = dEastKm / (111.32 * cosLat);
  const clampedLat = Math.max(-85, Math.min(85, lat + dLat));
  let wrappedLon = lon + dLon;
  if (wrappedLon > 180) wrappedLon -= 360;
  if (wrappedLon < -180) wrappedLon += 360;
  return [Number(clampedLat.toFixed(4)), Number(wrappedLon.toFixed(4))];
}

function parseSectorItem(entry: any): SkySector {
  const cur = entry?.current;
  const total = Number(cur?.cloud_cover);
  const low = Number(cur?.cloud_cover_low);
  const mid = Number(cur?.cloud_cover_mid);
  const high = Number(cur?.cloud_cover_high);
  const precip = Number(cur?.precipitation);
  const rh = Number(cur?.relative_humidity_2m);
  const vis = Number(cur?.visibility);
  const lowPct = Number.isFinite(low) ? Math.max(0, Math.min(100, low)) : undefined;
  const midPct = Number.isFinite(mid) ? Math.max(0, Math.min(100, mid)) : undefined;
  const highPct = Number.isFinite(high) ? Math.max(0, Math.min(100, high)) : undefined;
  const totalPct = Number.isFinite(total) ? Math.max(0, Math.min(100, total)) : 20;
  // 상층 권운만 있을 때 Open-Meteo 총운량(cloud_cover)이 낮게 보고돼도 실제 하늘의 얇은 구름 분포를 반영
  const cloudPct = Math.max(
    totalPct,
    lowPct ?? 0,
    midPct ?? 0,
    highPct != null ? Math.round(highPct * 0.75) : 0,
  );
  return {
    cloudPct,
    lowPct,
    midPct,
    highPct,
    precipMm: Number.isFinite(precip) ? Math.max(0, precip) : 0,
    ...(Number.isFinite(rh) ? { humidityPct: Math.max(0, Math.min(100, rh)) } : {}),
    ...(Number.isFinite(vis) && vis > 0 ? { visibilityM: vis } : {}),
  };
}

/**
 * Open-Meteo 다중 좌표 1회 요청으로 중앙 + 북·동·남·서(30km) 현재 층별 운량·강수량·습도·시정을 조회합니다.
 * 응답 크기가 약 2KB 내외라 위젯 주기 갱신 시 배터리/데이터 부담이 거의 없습니다.
 */
export async function fetchFiveSectorSky(lat: number, lon: number): Promise<SkySectors | null> {
  const pts: Array<[number, number]> = [
    [Number(lat.toFixed(4)), Number(lon.toFixed(4))], // center
    offsetLatLon(lat, lon, SECTOR_OFFSET_KM, 0),      // N
    offsetLatLon(lat, lon, 0, SECTOR_OFFSET_KM),      // E
    offsetLatLon(lat, lon, -SECTOR_OFFSET_KM, 0),     // S
    offsetLatLon(lat, lon, 0, -SECTOR_OFFSET_KM),     // W
  ];

  const lats = pts.map(p => p[0]).join(',');
  const lons = pts.map(p => p[1]).join(',');
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}` +
    `&current=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,precipitation,relative_humidity_2m,visibility&timezone=auto`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    const json = await res.json();
    if (!Array.isArray(json) || json.length < 5) return null;

    return {
      center: parseSectorItem(json[0]),
      N: parseSectorItem(json[1]),
      E: parseSectorItem(json[2]),
      S: parseSectorItem(json[3]),
      W: parseSectorItem(json[4]),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function getPersistedWidgetData(): Promise<WidgetData | null> {
  try {
    const raw = await AsyncStorage.getItem(WIDGET_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<WidgetData>;
    if (
      typeof parsed?.lat === 'number' &&
      typeof parsed?.lon === 'number' &&
      parsed.sectors?.center &&
      parsed.sectors?.N &&
      parsed.sectors?.E &&
      parsed.sectors?.S &&
      parsed.sectors?.W
    ) {
      return parsed as WidgetData;
    }
    return null;
  } catch (err) {
    console.warn('[SkyWidget] Failed to read persisted data:', err);
    return null;
  }
}

export async function updateSunsetWidgetData(data: WidgetData): Promise<void> {
  try {
    await AsyncStorage.setItem(WIDGET_STORAGE_KEY, JSON.stringify(data));
    await requestWidgetUpdate({
      widgetName: 'SunsetWidget',
      renderWidget: (widgetInfo) => (
        <SunsetWidget
          data={data}
          widgetWidth={widgetInfo?.width}
          widgetHeight={widgetInfo?.height}
        />
      ),
    });
  } catch (err) {
    console.warn('[SkyWidget] Widget update skipped or failed:', err);
  }
}

/**
 * 앱에서 위치가 확인되었을 때 5방향 하늘판 위젯을 동기화합니다.
 * 같은 위치에서 10분 이내에 이미 갱신했으면 네트워크 요청을 생략합니다.
 * `onlyIfEmpty: true`면 아직 저장된 위젯 위치가 없을 때만 초기화합니다(탐색 위치가 GPS 현재 위치를 덮어쓰지 않도록).
 */
export async function syncSkyWidgetForLocation(
  lat: number,
  lon: number,
  opts?: { onlyIfEmpty?: boolean },
): Promise<void> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
  const prev = await getPersistedWidgetData();
  if (opts?.onlyIfEmpty && prev != null) return;
  const sameSpot =
    prev != null &&
    Math.abs(prev.lat - lat) < 0.03 &&
    Math.abs(prev.lon - lon) < 0.03;
  const hasLayers = prev?.sectors?.center?.highPct != null && prev?.sectors?.center?.humidityPct != null;
  const freshEnough = prev != null && hasLayers && Date.now() - prev.updatedAtMs < MIN_REFRESH_GAP_MS;

  if (sameSpot && freshEnough) {
    await updateSunsetWidgetData(prev);
    return;
  }

  const fetched = await fetchFiveSectorSky(lat, lon);
  const next: WidgetData = {
    lat,
    lon,
    updatedAtMs: fetched ? Date.now() : (prev?.updatedAtMs ?? 0),
    sectors: fetched ?? prev?.sectors ?? DEFAULT_WIDGET_DATA.sectors,
  };
  await updateSunsetWidgetData(next);
}

/**
 * 안드로이드 위젯 백그라운드 갱신(WIDGET_UPDATE) 시 호출됩니다.
 * 저장된 위치로 5방향 현재 운량·강수량을 가볍게 갱신하고, 오프라인이면 기존 날씨에 현재 태양 위치만 반영합니다.
 */
export async function refreshSkyWidgetFromStorage(forceFetch = true): Promise<WidgetData> {
  const prev = (await getPersistedWidgetData()) ?? DEFAULT_WIDGET_DATA;
  const hasLayers = prev.sectors?.center?.highPct != null && prev.sectors?.center?.humidityPct != null;
  if (!forceFetch || (hasLayers && Date.now() - prev.updatedAtMs < MIN_REFRESH_GAP_MS)) {
    return prev;
  }

  const fetched = await fetchFiveSectorSky(prev.lat, prev.lon);
  if (!fetched) return prev;

  const next: WidgetData = {
    lat: prev.lat,
    lon: prev.lon,
    updatedAtMs: Date.now(),
    sectors: fetched,
  };
  try {
    await AsyncStorage.setItem(WIDGET_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // 저장 실패해도 렌더 데이터는 반환
  }
  return next;
}
