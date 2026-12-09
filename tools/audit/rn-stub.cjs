// 하네스(node) 전용 — react-native · expo 모듈 자리에 빈 껍데기를 둡니다(순수 계산만 돌릴 때).
module.exports = { Platform: { OS: 'node', select: (o) => o.default ?? o.native }, InteractionManager: { runAfterInteractions: (f) => { if (typeof f === 'function') f(); return { cancel() {} }; } }, NativeModules: {}, AppState: { addEventListener: () => ({ remove() {} }) }, documentDirectory: null, cacheDirectory: null };
