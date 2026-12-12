// 브릿지 미리보기 하네스용 expo 대체: 네이티브 모듈 없음.
export const requireOptionalNativeModule = () => null;
export const requireNativeModule = () => { throw new Error('expo stub'); };
export default { requireOptionalNativeModule };
