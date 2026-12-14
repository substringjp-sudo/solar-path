/**
 * perfWatch.ts — 볼륨 하늘 상태(volumetricStatus)를 지켜봐 "로딩 에피소드"의 길이를 잽니다.
 *
 *  - 날짜/장소/시각을 바꾸는 동작이 `perfBeginLoad('날짜')` 를 부르면, 하늘이 바빠졌다가(장면 생성 · 구름 굽기 · 날씨 수신)
 *    다시 한가해질 때까지를 `로딩:날짜` 구간으로 남깁니다. 바빠지지 않으면 1.5초 뒤 "무로딩" 으로 닫습니다.
 *  - 상태 전이마다 `하늘:…` 구간(장면 생성 · 구름 굽기 · 프리워밍)도 따로 잽니다.
 *
 * `startPerfWatch()` 는 앱에서 한 번만 부릅니다.
 */
import { getVolumetricStatus, subscribeVolumetricStatus, type VolumetricStatus } from '../../engine/volumetric/volumetricStatus';
import { perfBegin, perfEnd, perfMark, perfStartStallWatch, perfPatchTimersForLongTasks } from './appPerf';

const IS_DEV = typeof __DEV__ !== 'undefined' && __DEV__;
const NO_LOAD_MS = 4000;

let started = false;
let pending: { name: string; id: number; sawBusy: boolean; timer: ReturnType<typeof setTimeout> | null } | null = null;
const sky: Record<string, number> = {};

const isBusy = (s: VolumetricStatus): boolean =>
  s.phase === 'creating' || !!s.buildingScene || !!s.prewarm?.active || (s.weatherProgress ?? 0) > 0 && (s.weatherProgress ?? 0) < 1;

function toggleSky(key: string, on: boolean, extra?: Record<string, number | string>): void {
  if (on && sky[key] == null) sky[key] = perfBegin(`하늘:${key}`, extra);
  else if (!on && sky[key] != null) { perfEnd(sky[key]); delete sky[key]; }
}

export function perfBeginLoad(name: string): void {
  if (!IS_DEV || pending) return;
  const id = perfBegin(`로딩:${name}`);
  pending = {
    name, id, sawBusy: isBusy(getVolumetricStatus()),
    timer: setTimeout(() => {
      if (pending && !pending.sawBusy) { perfEnd(pending.id, { 무로딩: true }); pending = null; }
    }, NO_LOAD_MS),
  };
}

export function startPerfWatch(): void {
  if (!IS_DEV || started) return;
  started = true;
  perfStartStallWatch();
  perfPatchTimersForLongTasks();
  subscribeVolumetricStatus((s) => {
    toggleSky('장면생성', s.phase === 'creating');
    toggleSky('구름굽기', !!s.buildingScene);
    toggleSky('프리워밍', !!s.prewarm?.active, s.prewarm ? { 총: s.prewarm.total } : undefined);
    toggleSky('날씨수신', (s.weatherProgress ?? 0) > 0 && (s.weatherProgress ?? 0) < 1);
    if (pending) {
      const busy = isBusy(s);
      if (busy) pending.sawBusy = true;
      else if (pending.sawBusy) {
        if (pending.timer) clearTimeout(pending.timer);
        perfEnd(pending.id, { 프리워밍포함: true });
        pending = null;
      }
    }
  });
  perfMark('계측:시작');
}
