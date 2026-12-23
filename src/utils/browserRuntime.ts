/**
 * browserRuntime.ts — 진짜 웹 브라우저에서 도는지 판별(엔진 · utils 공용, react-native 를 import 하지 않음).
 *
 * ⚠ `typeof document !== 'undefined'` 만 보면 안 됩니다. 앱에서도 `expo-three` 가 `@expo/browser-polyfill` 을 불러와
 * 가짜 `window.document` 를 만들므로, 그 뒤에 물으면 앱이 자기를 웹으로 착각합니다(2026-12-23: 웹용 fenceSync 길을 타다
 * 볼륨 하늘 생성이 실패해 앱 하늘이 통째로 검게 나옴). React Native 실행기가 심어 두는 전역이 있으면 앱입니다.
 */
type RnGlobals = {
  HermesInternal?: unknown;
  RN$Bridgeless?: unknown;
  nativeFabricUIManager?: unknown;
  __fbBatchedBridgeConfig?: unknown;
};

export function isReactNativeRuntime(): boolean {
  const g = globalThis as unknown as RnGlobals;
  return g.HermesInternal != null || g.RN$Bridgeless === true || g.nativeFabricUIManager != null || g.__fbBatchedBridgeConfig != null;
}

/** 진짜 DOM 이 있는 웹 브라우저면 true. Node(검증 스크립트)와 앱은 false. */
export function isBrowserRuntime(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined' && !isReactNativeRuntime();
}
