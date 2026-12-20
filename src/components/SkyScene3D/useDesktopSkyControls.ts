import type React from 'react';
import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import { P_FOV_END, P_HANDOFF } from '../../utils/navigation/zoomContinuum';
import { P_BASE, TELE_MAX, TELE_MIN } from './SkyScene3DTypes';
import type { SkyGesturesContext } from './useSkyGestures';

/**
 * 데스크탑 웹 전용 3D 하늘 입력 훅:
 * - 마우스 휠: 줌 배율(telephotoX) 조절 및 최소 줌 초과 시 우주/위성 모드 전환
 * - Shift + 마우스 휠: 시간 스크럽(±10분 단위, forescape:time-scrub 이벤트 발행)
 * - 키보드 방향키 / WASD / + / -: 시선(방위·고도) 및 줌 미세 조절
 * - 마우스 커서: 3D 뷰포트에서 grab / grabbing 커서 피드백 제공
 * 네이티브(Android/iOS)에서는 즉시 no-op으로 반환됩니다.
 */
export function useDesktopSkyControls(
  ctx: SkyGesturesContext,
  containerRef: React.RefObject<any>,
): void {
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return undefined;

    const node = containerRef.current as HTMLElement | null;
    const prevCursor = node?.style?.cursor ?? '';
    if (node?.style) node.style.cursor = 'grab';

    const onPointerDown = (e: PointerEvent) => {
      if (node && node.contains(e.target as Node) && node.style) {
        node.style.cursor = 'grabbing';
      }
    };
    const onPointerUp = () => {
      if (node?.style) node.style.cursor = 'grab';
    };

    const applyZoomDelta = (deltaZoom: number) => {
      const c = ctxRef.current;
      if (!c.isActiveRef.current || c.disableGesturesRef.current) return;
      c.cancelSettleRef.current();

      const p = c.zoomProgressRef.current;
      if (p > P_FOV_END) {
        const nextP = Math.max(P_FOV_END, Math.min(P_HANDOFF + 0.15, p - deltaZoom * 0.12));
        if (nextP <= P_FOV_END + 1e-4 && deltaZoom > 0) {
          c.teleRef.current = TELE_MIN;
          c.onChangeTelephotoRef.current?.(TELE_MIN);
          c.applyZoomProgressRef.current(P_BASE, { force: true });
        } else {
          c.applyZoomProgressRef.current(nextP);
        }
        c.requestRender(4);
        return;
      }

      const factor = Math.pow(1.12, deltaZoom);
      const rawTele = c.teleRef.current * factor;
      if (rawTele < TELE_MIN - 0.015 && deltaZoom < 0) {
        c.onZoomMinLimitRef?.current?.();
        c.applyZoomProgressRef.current(P_FOV_END + 0.04);
      } else {
        const nextTele = Math.max(TELE_MIN, Math.min(TELE_MAX, rawTele));
        c.teleRef.current = nextTele;
        c.onChangeTelephotoRef.current?.(Math.round(nextTele * 10) / 10);
        c.applyZoomProgressRef.current(P_BASE);
      }
      c.setCameraFov(c.fovRef.current);
      c.requestRender(4);
    };

    const handleWheel = (e: WheelEvent) => {
      const el = containerRef.current as HTMLElement | null;
      if (!el || !el.contains(e.target as Node)) return;
      if (!ctxRef.current.isActiveRef.current || ctxRef.current.disableGesturesRef.current) return;
      e.preventDefault();
      if (e.shiftKey) {
        const dir = e.deltaY > 0 ? -1 : 1;
        window.dispatchEvent(new CustomEvent('forescape:time-scrub', { detail: { deltaMinutes: dir * 10 } }));
        return;
      }
      const step = -Math.sign(e.deltaY) * Math.min(2, Math.max(0.35, Math.abs(e.deltaY) / 120));
      applyZoomDelta(step);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const c = ctxRef.current;
      if (!c.isActiveRef.current || c.disableGesturesRef.current) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const panStep = e.shiftKey ? 8 : 3;
      const k = e.key;
      if (k === 'ArrowLeft' || k === 'a' || k === 'A') {
        c.cameraAzRef.current = (c.cameraAzRef.current - panStep + 360) % 360;
      } else if (k === 'ArrowRight' || k === 'd' || k === 'D') {
        c.cameraAzRef.current = (c.cameraAzRef.current + panStep) % 360;
      } else if (k === 'ArrowUp' || k === 'w' || k === 'W') {
        c.cameraElevRef.current = Math.min(85, c.cameraElevRef.current + panStep);
        c.savedGroundElevRef.current = c.cameraElevRef.current;
      } else if (k === 'ArrowDown' || k === 's' || k === 'S') {
        c.cameraElevRef.current = Math.max(-45, c.cameraElevRef.current - panStep);
        c.savedGroundElevRef.current = c.cameraElevRef.current;
      } else if (k === '=' || k === '+') {
        applyZoomDelta(1);
        return;
      } else if (k === '-' || k === '_') {
        applyZoomDelta(-1);
        return;
      } else {
        return;
      }

      e.preventDefault();
      c.lastSentAzElevRef.current.az = c.cameraAzRef.current;
      c.lastSentAzElevRef.current.el = c.cameraElevRef.current;
      c.setCameraAzimuth(c.cameraAzRef.current);
      c.setCameraElevation(c.cameraElevRef.current);
      c.requestRender(4);
    };

    window.addEventListener('wheel', handleWheel, { passive: false });
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('wheel', handleWheel);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
      if (node?.style) node.style.cursor = prevCursor;
    };
  }, [containerRef]);
}
