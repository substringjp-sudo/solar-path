/**
 * engineActivity.ts — CPU/GPU 프레임 부하 및 백그라운드 연산 활성 상태를 헤더 LED로 전달하는 경량 트래커.
 *
 * - 유휴 상태에서는 타이머·리렌더 비용이 0입니다.
 * - GL 렌더 루프에서 이미 계산된 `cpuTotalMs`/`dtMs`를 받아 고부하 프레임(카메라 회전·셰이더·지형/구름 굽기)을
 *   자동 감지하고, 작업이 끝나면 짧은 홀드(480ms) 후 부드럽게 대기 상태로 복귀합니다.
 */
import { useEffect, useState } from 'react';

export type EngineLoadLevel = 0 | 1 | 2;

const HOLD_MS = 480;
const MIN_EMIT_MS = 120;

const busyTags = new Set<string>();
let pulseLevel: EngineLoadLevel = 0;
let pulseUntilMs = 0;
let currentLevel: EngineLoadLevel = 0;
let lastEmitMs = 0;
let decayTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<(lvl: EngineLoadLevel) => void>();

function computeLevel(now: number): EngineLoadLevel {
  const frameLvl: EngineLoadLevel = now < pulseUntilMs ? pulseLevel : 0;
  if (frameLvl === 2) return 2;
  if (frameLvl === 1 || busyTags.size > 0) return 1;
  return 0;
}

function emitIfChanged(now: number, force = false): void {
  const next = computeLevel(now);
  if (next === currentLevel) return;
  if (!force && next !== 0 && now - lastEmitMs < MIN_EMIT_MS && currentLevel !== 0) return;
  currentLevel = next;
  lastEmitMs = now;
  listeners.forEach((fn) => fn(currentLevel));
}

// 타이머는 하나만 둡니다. 무거운 프레임마다 clear/set 하면(카메라 회전 중 매 프레임) RN 타이머 왕복이 GL 이 도는 JS 스레드를 씀(2026-12-19).
// 깨어났을 때 pulseUntilMs 가 뒤로 밀려 있으면 남은 시간만큼 다시 잡니다.
function scheduleDecay(delayMs: number): void {
  if (decayTimer) return;
  decayTimer = setTimeout(() => {
    decayTimer = null;
    const now = Date.now();
    if (now < pulseUntilMs) { scheduleDecay(pulseUntilMs - now + 20); return; }
    pulseLevel = 0;
    emitIfChanged(now, true);
  }, delayMs);
}

/** GL 렌더 루프 매 프레임 끝에서 호출. 유휴 프레임에서는 분기 1회로 즉시 반환합니다. */
export function reportEngineFrameLoad(cpuTotalMs: number, dtMs: number): void {
  if (cpuTotalMs < 14 && dtMs < 36) return;
  const lvl: EngineLoadLevel = cpuTotalMs >= 24 || dtMs >= 55 ? 2 : 1;
  const now = Date.now();
  if (lvl >= pulseLevel || now >= pulseUntilMs) {
    pulseLevel = lvl;
  }
  pulseUntilMs = now + HOLD_MS;
  emitIfChanged(now);
  scheduleDecay(HOLD_MS + 20);
}

/** 명시적 백그라운드 연산(로딩·굽기 등) 등록/해제용. */
export function setEngineTaskBusy(tag: string, busy: boolean): void {
  if (busy) busyTags.add(tag);
  else busyTags.delete(tag);
  emitIfChanged(Date.now(), true);
}

export function useEngineActivityLevel(): EngineLoadLevel {
  const [level, setLevel] = useState<EngineLoadLevel>(() => computeLevel(Date.now()));
  useEffect(() => {
    const onChange = (next: EngineLoadLevel) => setLevel(next);
    listeners.add(onChange);
    onChange(computeLevel(Date.now()));
    return () => {
      listeners.delete(onChange);
    };
  }, []);
  return level;
}
