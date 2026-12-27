import type React from 'react';
import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import { P_FOV_END, P_HANDOFF, isPitchLocked } from '../../utils/navigation/zoomContinuum';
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
      if (e.button === 0 && node && node.contains(e.target as Node) && node.style) {
        node.style.cursor = 'grabbing';
      }
    };
    const onPointerUp = () => {
      if (node?.style) node.style.cursor = 'grab';
    };

    const isInSkyStage = () => {
      const c = ctxRef.current;
      return c.isActiveRef.current && !c.disableGesturesRef.current && c.zoomProgressRef.current < P_HANDOFF - 1e-4;
    };

    const applyZoomDelta = (deltaZoom: number) => {
      const c = ctxRef.current;
      if (!isInSkyStage()) return;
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

    const resetZoomToDefault = () => {
      const c = ctxRef.current;
      if (!isInSkyStage()) return;
      c.cancelSettleRef.current();
      c.teleRef.current = 1;
      c.onChangeTelephotoRef.current?.(1);
      c.applyZoomProgressRef.current(P_BASE, { force: true });
      c.setCameraFov(c.fovRef.current);
      c.requestRender(4);
    };

    const handleWheel = (e: WheelEvent) => {
      // 브라우저 페이지 확대·축소(트랙패드 핀치 ctrlKey, Ctrl/Cmd + 휠)는 전역 차단 후 지상 단계일 때만 지상 줌에 연동
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        if (isInSkyStage()) {
          const pinchStep = Math.max(-2.5, Math.min(2.5, -e.deltaY / 35));
          if (Math.abs(pinchStep) > 0.005) applyZoomDelta(pinchStep);
        }
        return;
      }
      if (e.defaultPrevented) return;
      if (!isInSkyStage()) return;
      const el = containerRef.current as HTMLElement | null;
      if (!el || !el.contains(e.target as Node)) return;
      e.preventDefault();
      if (e.shiftKey) {
        const dir = e.deltaY > 0 ? -1 : 1;
        window.dispatchEvent(new CustomEvent('forescape:time-scrub', { detail: { deltaMinutes: dir * 10 } }));
        return;
      }
      const step = -Math.sign(e.deltaY) * Math.min(2, Math.max(0.35, Math.abs(e.deltaY) / 120));
      applyZoomDelta(step);
    };

    // Safari 트랙패드 핀치 제스처(gesturestart/gesturechange/gestureend) 전역 차단 및 지상 단계 줌 연동
    let lastGestureScale = 1;
    const handleGestureStart = (e: Event) => {
      e.preventDefault();
      const s = (e as { scale?: number }).scale;
      lastGestureScale = typeof s === 'number' && s > 0 ? s : 1;
    };
    const handleGestureChange = (e: Event) => {
      e.preventDefault();
      const s = (e as { scale?: number }).scale;
      if (typeof s !== 'number' || s <= 0) return;
      const ratio = s / (lastGestureScale || 1);
      lastGestureScale = s;
      if (isInSkyStage() && Math.abs(ratio - 1) > 0.002) {
        applyZoomDelta(Math.max(-2.5, Math.min(2.5, Math.log2(ratio) * 6)));
      }
    };
    const handleGestureEnd = (e: Event) => {
      e.preventDefault();
      lastGestureScale = 1;
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const k = e.key;
      const code = e.code;
      // Ctrl/Cmd + (+ / - / 0) 브라우저 페이지 확대·축소 차단 후 지상 단계일 때만 지상 줌에 연동
      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        if (k === '=' || k === '+' || code === 'Equal' || code === 'NumpadAdd') {
          e.preventDefault();
          if (isInSkyStage()) applyZoomDelta(1);
          return;
        }
        if (k === '-' || k === '_' || code === 'Minus' || code === 'NumpadSubtract') {
          e.preventDefault();
          if (isInSkyStage()) applyZoomDelta(-1);
          return;
        }
        if (k === '0' || code === 'Digit0' || code === 'Numpad0') {
          e.preventDefault();
          if (isInSkyStage()) resetZoomToDefault();
          return;
        }
        return;
      }
      if (e.altKey) return;
      if (!isInSkyStage()) return;
      const c = ctxRef.current;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const panStep = e.shiftKey ? 8 : 3;
      if (k === 'ArrowLeft') {
        c.cameraAzRef.current = (c.cameraAzRef.current - panStep + 360) % 360;
      } else if (k === 'ArrowRight') {
        c.cameraAzRef.current = (c.cameraAzRef.current + panStep) % 360;
      } else if (k === 'ArrowUp') {
        if (isPitchLocked(c.zoomProgressRef.current, c.eyeHeightRef?.current)) return;
        c.cameraElevRef.current = Math.min(85, c.cameraElevRef.current + panStep);
        c.savedGroundElevRef.current = c.cameraElevRef.current;
      } else if (k === 'ArrowDown') {
        if (isPitchLocked(c.zoomProgressRef.current, c.eyeHeightRef?.current)) return;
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

    const handleContextMenu = (e: MouseEvent) => {
      const c = ctxRef.current;
      if (!c.isActiveRef.current || c.disableGesturesRef.current) return;
      if (c.zoomProgressRef.current > P_FOV_END) return;
      const cb = c.onContextMenuPickRef?.current;
      if (!cb) return;
      const el = containerRef.current as HTMLElement | null;
      if (!el || !el.contains(e.target as Node)) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const localX = e.clientX - rect.left;
      const localY = e.clientY - rect.top;
      const target = c.pickAtRef?.current ? c.pickAtRef.current(localX, localY) : null;
      cb({ x: localX, y: localY, containerW: rect.width, containerH: rect.height, target });
    };

    window.addEventListener('wheel', handleWheel, { passive: false });
    window.addEventListener('keydown', handleKeyDown, { passive: false });
    window.addEventListener('gesturestart', handleGestureStart, { passive: false });
    window.addEventListener('gesturechange', handleGestureChange, { passive: false });
    window.addEventListener('gestureend', handleGestureEnd, { passive: false });
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('contextmenu', handleContextMenu);
    return () => {
      window.removeEventListener('wheel', handleWheel);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('gesturestart', handleGestureStart);
      window.removeEventListener('gesturechange', handleGestureChange);
      window.removeEventListener('gestureend', handleGestureEnd);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('contextmenu', handleContextMenu);
      if (node?.style) node.style.cursor = prevCursor;
    };
  }, [containerRef]);
}
