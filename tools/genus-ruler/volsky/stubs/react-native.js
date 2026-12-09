// 하네스(브라우저) 묶기용 react-native 대체. demTiles.ts → demTileCache.ts 가 top-level 에서 부릅니다.
// Platform.OS 가 'web' 이면 getDemTileUri 는 demTileUrl 을 그대로 돌려줍니다(앱의 웹 경로와 같음).
// 2026-12-09: appPerf.ts(InteractionManager) 가 하네스 경로에 들어와 묶기가 깨졌던 것 — 쓰는 것만 최소로 둡니다.
export const Platform = { OS: 'web', select: o => (o ? (o.web ?? o.default) : undefined) };
export const Image = { resolveAssetSource: () => null };
export const InteractionManager = {
  runAfterInteractions: cb => { const t = setTimeout(() => { if (cb) cb(); }, 0); return { cancel: () => clearTimeout(t), then: f => Promise.resolve().then(f) }; },
};
export const AppState = { currentState: 'active', addEventListener: () => ({ remove() {} }) };
export const PixelRatio = { get: () => 1 };
export const NativeModules = {};
export default { Platform, Image, InteractionManager, AppState, PixelRatio, NativeModules };
