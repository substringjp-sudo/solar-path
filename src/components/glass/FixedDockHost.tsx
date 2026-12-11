/**
 * FixedDockHost.tsx — 탭 가로 전환(`TabNavigator`) 중에도 하단 네비게이터(`BottomDock`)를
 * 화면 하단에 고정해 두고 본문 페이지만 슬라이드되도록 연결하는 경량 포털 호스트.
 *
 * 각 탭 화면(`LearnScreen`, `SkyFrame`)이 `<FixedDockPortal tab="...">`로 자신의 하단 독을
 * 등록하면, `TabNavigator`의 슬라이드 트랙 바깥에 놓인 `<FixedDockOutlet activeTab={...} />`이
 * 현재 활성 탭의 독을 고정 위치에 렌더링합니다.
 * 호스트 컨텍스트가 없는 단독 테스트/하네스에서는 children을 제자리에 그대로 렌더링합니다.
 */
import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { AppTab } from '../AppHeader';

interface DockRegistry {
  nodes: Partial<Record<AppTab, React.ReactNode>>;
  listeners: Set<(tab: AppTab) => void>;
  notify: (tab: AppTab) => void;
  subscribe: (fn: (tab: AppTab) => void) => () => void;
}

const FixedDockContext = createContext<DockRegistry | null>(null);

export const FixedDockProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const registryRef = useRef<DockRegistry | null>(null);
  if (!registryRef.current) {
    const listeners = new Set<(tab: AppTab) => void>();
    registryRef.current = {
      nodes: {},
      listeners,
      notify: (tab) => {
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

export const FixedDockOutlet: React.FC<{ activeTab: AppTab }> = React.memo(({ activeTab }) => {
  const registry = useContext(FixedDockContext);
  const [, setTick] = useState(0);
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  useEffect(() => {
    if (!registry) return undefined;
    return registry.subscribe((changedTab) => {
      if (changedTab === activeTabRef.current) {
        setTick((t) => (t + 1) & 0x3fffffff);
      }
    });
  }, [registry]);

  if (!registry) return null;
  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {registry.nodes[activeTab] ?? null}
    </View>
  );
});
