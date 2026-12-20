/**
 * volumetricStatus.ts — 하늘 화면 볼륨 하늘(§126.7)의 상태를 개발자 패널에 보여 주는 작은 저장소.
 *
 * 볼륨 하늘은 만들다 실패하면 기존 하늘로 조용히 돌아갑니다. 폰에서는 콘솔을 볼 수 없어서, 상태와 실패 이유를
 * 여기에 적고 패널이 읽습니다. legacy 을 불러오지 않으므로 출시 번들에 들어가도 가볍습니다.
 */
export type VolumetricPhase = 'off' | 'creating' | 'running' | 'failed';

export interface VolumetricPrewarmStatus {
  active: boolean;
  done: number;
  total: number;
  /** 현재 굽고 있는 시간 칸 내부의 슬라이스 진행도(0..1) — 정수 칸 사이를 부드럽게 메움 */
  bucketProgress?: number;
  /** 2026-11-18 다 구운 시간대(버킷 가운데 시각, ms). 시간 막대 아래 선으로 칠합니다(팝업 대신, 사용자 요청). */
  readyMs?: number[];
}

export interface VolumetricStatus {
  phase: VolumetricPhase;
  /** 생성을 시작한 시각(ms) — 준비 중 경과 시간 표시용 */
  sinceMs: number;
  /** 실패 이유 */
  error: string | null;
  /** 마지막 프레임의 장면 요약(예보 종류 등) */
  summary: string | null;
  /** 날짜·장소 변경 후 백그라운드 24시간 하늘 프리워밍 진행률 */
  prewarm: VolumetricPrewarmStatus | null;
  /** 첫 볼륨 구름 타일/장면 연산 중 여부 */
  buildingScene?: boolean;
  /** 현재 구름 타일/파동장 슬라이스 굽기 진행도(0..1) */
  sceneProgress?: number;
  /** 날씨·보조 API 다운로드 세부 진행도(0..1) */
  weatherProgress?: number;
  /** 현재 장면 주변 시간대 프리워밍이 끝났는가(프리워밍이 필요 없는 환경도 true) — 시작 로딩이 "완성된 화면"을 기다리는 기준 */
  prewarmDone?: boolean;
  /** 백그라운드 지구본(우주 지도) 지형/텍스처 준비 중 여부 */
  globePrewarming?: boolean;
  /** 백그라운드 야간 원거리 불빛 타일 로딩 중 여부 */
  farLightsLoading?: boolean;
  /** 백그라운드 야간 원거리 불빛 타일 진행률 */
  farLightsProgress?: { done: number; total: number } | null;
  /** 첫 방문 지역 지형(DEM · 수역 마스크) 캐시 생성 중 여부 */
  demBaking?: boolean;
  /** 첫 방문 지역 건물 캐시 생성 진행률 */
  buildingBaking?: { done: number; total: number } | null;
  /** 초기 셰이더 사전 컴파일 완료 여부 */
  shadersReady?: boolean;
  /** 초기 지형(DEM) 패치 준비 완료 여부 */
  terrainReady?: boolean;
  /** 초기 주변 건물 메시 준비 완료 여부(또는 건물 레이어 꺼짐) */
  buildingsReady?: boolean;
}

let status: VolumetricStatus = { phase: 'off', sinceMs: 0, error: null, summary: null, prewarm: null, buildingScene: false, sceneProgress: 0, weatherProgress: 0, prewarmDone: false, globePrewarming: false, farLightsLoading: false, farLightsProgress: null, demBaking: false, buildingBaking: null, shadersReady: false, terrainReady: false, buildingsReady: false };
const listeners = new Set<(s: VolumetricStatus) => void>();

export function getVolumetricStatus(): VolumetricStatus {
  return status;
}

export function setVolumetricStatus(patch: Partial<VolumetricStatus>): void {
  const next = { ...status, ...patch };
  const samePrewarm =
    next.prewarm === status.prewarm ||
    (next.prewarm != null &&
      status.prewarm != null &&
      next.prewarm.active === status.prewarm.active &&
      next.prewarm.done === status.prewarm.done &&
      next.prewarm.total === status.prewarm.total &&
      (next.prewarm.bucketProgress ?? 0) === (status.prewarm.bucketProgress ?? 0) &&
      (next.prewarm.readyMs?.length ?? 0) === (status.prewarm.readyMs?.length ?? 0));
  const sameBuilding =
    next.buildingBaking === status.buildingBaking ||
    (next.buildingBaking != null &&
      status.buildingBaking != null &&
      next.buildingBaking.done === status.buildingBaking.done &&
      next.buildingBaking.total === status.buildingBaking.total);
  const sameFarLights =
    next.farLightsProgress === status.farLightsProgress ||
    (next.farLightsProgress != null &&
      status.farLightsProgress != null &&
      next.farLightsProgress.done === status.farLightsProgress.done &&
      next.farLightsProgress.total === status.farLightsProgress.total);
  if (
    next.phase === status.phase &&
    next.error === status.error &&
    next.summary === status.summary &&
    next.sinceMs === status.sinceMs &&
    next.buildingScene === status.buildingScene &&
    (next.sceneProgress ?? 0) === (status.sceneProgress ?? 0) &&
    (next.weatherProgress ?? 0) === (status.weatherProgress ?? 0) &&
    next.prewarmDone === status.prewarmDone &&
    next.globePrewarming === status.globePrewarming &&
    next.farLightsLoading === status.farLightsLoading &&
    next.demBaking === status.demBaking &&
    next.shadersReady === status.shadersReady &&
    next.terrainReady === status.terrainReady &&
    next.buildingsReady === status.buildingsReady &&
    sameBuilding &&
    sameFarLights &&
    samePrewarm
  ) {
    return;
  }
  status = next;
  listeners.forEach(l => l(status));
}

export function subscribeVolumetricStatus(l: (s: VolumetricStatus) => void): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}
