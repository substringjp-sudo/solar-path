/**
 * satelliteCloudStore.ts — 마지막으로 받은 위성 구름 격자 한 장을 들고 있습니다(플랫폼 의존 없음).
 * 받는 쪽(satelliteCloudFetch, 하늘 화면이 10 분마다)과 쓰는 쪽(liveScene·장면 키)을 잇습니다. 꺼져 있으면 비어 있어 아무 일도 없습니다.
 */
import { notifyObservationsChanged } from './observationStore';
import { satCloudSignature, type SatCloudGrid } from './satelliteCloud';

let latest: { grid: SatCloudGrid; sig: string } | null = null;

/** 이 격자 중심에서 이만큼 안이면 같은 격자를 씁니다(km). */
const NEAR_KM = 120;
/** 이보다 오래된 관측은 쓰지 않습니다(시간 무게가 이미 0.1 아래). */
const MAX_AGE_MS = 3 * 3600_000;

export function setSatCloudGrid(grid: SatCloudGrid | null): void {
  const before = latest?.sig;
  latest = grid ? { grid, sig: satCloudSignature(grid) } : null;
  if (latest?.sig !== before) notifyObservationsChanged();
}

export function getSatCloudFor(lat: number, lon: number, nowMs: number = Date.now()): SatCloudGrid | null {
  if (!latest) return null;
  const g = latest.grid;
  const dy = (lat - g.lat) * 111.32, dx = (lon - g.lon) * 111.32 * Math.cos((lat * Math.PI) / 180);
  if (dx * dx + dy * dy > NEAR_KM * NEAR_KM || Math.abs(nowMs - g.timeMs) > MAX_AGE_MS) return null;
  return g;
}

/** 장면 재구성 키에 붙이는 서명(3×3 블록 구름 비율 10 % 눈금 — 새 영상마다가 아니라 구름 배치가 눈에 띄게 바뀔 때만 다시 만들게). 쓸 격자가 없으면 ''. */
export function satCloudSigFor(lat: number, lon: number): string {
  return latest && getSatCloudFor(lat, lon) ? latest.sig : '';
}
