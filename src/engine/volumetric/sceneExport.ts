/**
 * sceneExport.ts — 개발 패널 '장면 내보내기'용 작은 저장소.
 * 하늘 화면이 볼륨 하늘을 만들면 공급자를 등록하고, 패널이 눌렀을 때 지금 장면을 볼륨 하네스 작업(JSON)으로 꺼냅니다.
 * 폰에서만 나오는 장면(METAR 덮어쓰기 등)을 맥북 하네스(run-desktop.js)로 그대로 재현하려는 것 — 사용자 요청 2026-11-29.
 */
let provider: (() => string | null) | null = null;
export function setSceneExportProvider(fn: (() => string | null) | null): void { provider = fn; }
/** jobs.json 에 `[ <이 값> ]` 으로 넣어 쓰는 한 항목. 장면이 아직 없으면 null. */
export function exportSceneJob(): string | null { try { return provider ? provider() : null; } catch { return null; } }
