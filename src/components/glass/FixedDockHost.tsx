/**
 * FixedDockHost.tsx — 탭 가로 전환(`TabNavigator`) 중에도 하단 네비게이터(`BottomDock`)를
 * 화면 하단에 고정해 두고 본문 페이지만 슬라이드되도록 연결하는 경량 포털 호스트.
 *
 * 각 탭 화면(`LearnScreen`, `SkyFrame`)이 `<FixedDockPortal tab="...">`로 자신의 하단 독을
 * 등록하면, `TabNavigator`의 슬라이드 트랙 바깥에 놓인 `<FixedDockOutlet activeTab={...} />`이
 * 현재 활성 탭의 독을 고정 위치에 렌더링합니다.
 * 호스트 컨텍스트가 없는 단독 테스트/하네스에서는 children을 제자리에 그대로 렌더링합니다.
 */
import React, { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { AppTab } from '../AppHeader';

interface DockRegistry {
  nodes: Partial<Record<AppTab, React.ReactNode>>;
  overlay: React.ReactNode;
  version: number;
  listeners: Set<(tab: AppTab | 'overlay') => void>;
  notify: (tab: AppTab | 'overlay') => void;
  subscribe: (fn: (tab: AppTab | 'overlay') => void) => () => void;
}

const FixedDockContext = createContext<DockRegistry | null>(null);

export const FixedDockProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const registryRef = useRef<DockRegistry | null>(null);
  if (!registryRef.current) {
    const listeners = new Set<(tab: AppTab | 'overlay') => void>();
    registryRef.current = {
      nodes: {},
      overlay: null,
      version: 0,
      listeners,
      notify: (tab) => {
        if (registryRef.current) registryRef.current.version += 1;
        listeners.forEach((fn) => fn(tab));
      },
      subscribe: (fn) => {
        listeners.add(fn);
        return () => {
          listeners.delete(fn);
        };
      },
    };
  }
  return (
    <FixedDockContext.Provider value={registryRef.current}>
      {children}
    </FixedDockContext.Provider>
  );
};

export const FixedDockPortal: React.FC<{ tab: AppTab; children: React.ReactNode }> = ({ tab, children }) => {
  const registry = useContext(FixedDockContext);
  if (registry) {
    registry.nodes[tab] = children;
  }
  useLayoutEffect(() => {
    if (registry) registry.notify(tab);
  });
  useLayoutEffect(() => {
    if (!registry) return undefined;
    return () => {
      delete registry.nodes[tab];
      registry.notify(tab);
    };
  }, [registry, tab]);
  return registry ? null : <>{children}</>;
};

/** 하단 컨트롤러(BottomDock) 바로 위에 뜨면서 위쪽 3D 화면 조작은 그대로 통과시키는 오버레이 포털. */
export const FixedOverlayPortal: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const registry = useContext(FixedDockContext);
  if (registry) {
    registry.overlay = children;
  }
  useLayoutEffect(() => {
    if (registry) registry.notify('overlay');
  });
  useLayoutEffect(() => {
    if (!registry) return undefined;
    return () => {
      registry.overlay = null;
      registry.notify('overlay');
    };
  }, [registry]);
  return registry ? null : <>{children}</>;
};

export const FixedDockOutlet: React.FC<{ activeTab: AppTab; overlayOnly?: boolean }> = React.memo(({ activeTab, overlayOnly = false }) => {
  const registry = useContext(FixedDockContext);
  const [, setTick] = useState(0);
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const overlayOnlyRef = useRef(overlayOnly);
  overlayOnlyRef.current = overlayOnly;
  const renderedVersionRef = useRef(registry?.version ?? 0);
  if (registry) renderedVersionRef.current = registry.version;

  // useLayoutEffect에서 구독 + 커밋 중 포털 언마운트/갱신으로 version이 바뀐 경우 즉시 재동기화합니다.
  useLayoutEffect(() => {
    if (!registry) return undefined;
    const unsub = registry.subscribe((changedTab) => {
      if (changedTab === 'overlay' || (!overlayOnlyRef.current && changedTab === activeTabRef.current)) {
        setTick((t) => (t + 1) & 0x3fffffff);
      }
    });
    if (renderedVersionRef.current !== registry.version) {
      setTick((t) => (t + 1) & 0x3fffffff);
    }
    return unsub;
  }, [registry]);

  if (!registry) return null;
  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {!overlayOnly ? (registry.nodes[activeTab] ?? null) : null}
      {registry.overlay ?? null}
    </View>
  );
});
