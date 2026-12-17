/**
 * useSatelliteCloud.ts — 위성 적외 구름 격자를 자리가 바뀌면 바로, 그 뒤 10 분마다 받습니다(METAR 와 같은 주기).
 * 디스크에 남은 격자를 먼저 걸어 첫 장면부터 쓰고, 새 격자가 구름 배치(3×3 블록 10 % 눈금)를 바꿨을 때만 다시 그리게 합니다.
 * 꺼져 있으면 저장소를 비워 장면이 예보·METAR 만 씁니다.
 */
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { fetchSatCloudGrid, loadCachedSatCloudGrid } from '../../utils/weather/satelliteCloudFetch';
import { getSatCloudFor, satCloudSigFor, setSatCloudGrid } from '../../utils/weather/satelliteCloudStore';
import type { SatCloudGrid } from '../../utils/weather/satelliteCloud';

export function useSatelliteCloud(lat: number | undefined, lon: number | undefined, enabled: boolean, requestRender: (frames: number) => void): void {
  useEffect(() => {
    if (!enabled || lat == null || lon == null) { setSatCloudGrid(null); return; }
    const ctl = new AbortController();
    let alive = true;
    let cur: SatCloudGrid | null = null;
    const put = (g: SatCloudGrid) => {
      const before = satCloudSigFor(lat, lon);
      cur = g; setSatCloudGrid(g);
      if (satCloudSigFor(lat, lon) !== before) requestRender(3);
    };
    loadCachedSatCloudGrid(lat, lon).then(g => { if (alive && g && !cur && !getSatCloudFor(lat, lon)) put(g); }).catch(() => {});
    const pull = () => fetchSatCloudGrid(lat, lon, ctl.signal, cur).then(g => { if (alive && g && g !== cur) put(g); }).catch(() => {});
    pull();
    const id = setInterval(() => { if (AppState.currentState === 'active') pull(); }, 10 * 60_000);
    return () => { alive = false; ctl.abort(); clearInterval(id); };
  }, [lat, lon, enabled, requestRender]);
}
