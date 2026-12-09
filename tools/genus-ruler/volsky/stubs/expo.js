// 하네스(브라우저) 묶기용 expo 대체 — 네이티브 모듈이 없으므로 native-bake 는 JS · WASM 경로로 갑니다
// (modules/native-bake/index.ts 의 require('expo').requireOptionalNativeModule 가 없으면 null).
export const requireOptionalNativeModule = undefined;
export default {};
