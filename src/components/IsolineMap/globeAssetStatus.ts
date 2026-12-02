/**
 * 지구본 텍스처 로딩 상태(2026-12-02). 수심 · 해안선 · 계절 지표 · 구름 스냅샷 · 고도 · 야간 불빛은 이미지 자산을 읽어야 그려지고,
 * 읽기에 실패하면 셰이더가 조용히 대체 색(위도 규칙색 · 내장 저해상 해안 · 잡음 구름 · 256 px 수심)으로 떨어짐 — 릴리스 빌드는 경고도 안 남아
 * 폰에서 "적용이 안 된 것처럼" 보여도 원인을 알 수 없었음. 개발 패널 칩이 이 값을 보여 줌.
 * (오로라 · 대기광 · 달빛은 자산 없는 셰이더 계산이라 이 값과 무관하게 항상 그려짐.)
 */
export type GlobeAssetName = 'albedo' | 'cloud' | 'elev' | 'bathy' | 'sdf' | 'night';
export type GlobeAssetState = 'wait' | 'ok' | 'fail' | 'dropped';

const LABEL: Record<GlobeAssetName, string> = { albedo: '계절', cloud: '구름', elev: '고도', bathy: '수심', sdf: '해안', night: '야간' };
const ORDER: GlobeAssetName[] = ['albedo', 'cloud', 'elev', 'bathy', 'sdf', 'night'];
const state: Record<GlobeAssetName, { s: GlobeAssetState; msg?: string }> = {
  albedo: { s: 'wait' }, cloud: { s: 'wait' }, elev: { s: 'wait' }, bathy: { s: 'wait' }, sdf: { s: 'wait' }, night: { s: 'wait' },
};

export function setGlobeAsset(name: GlobeAssetName, s: GlobeAssetState, msg?: string): void {
  state[name] = { s, msg };
}
export function resetGlobeAssets(): void {
  for (const k of ORDER) state[k] = { s: 'wait' };
}
const MARK: Record<GlobeAssetState, string> = { wait: '…', ok: '✓', fail: '✗', dropped: '△' };
/** 네이티브 경로 실패 뒤 JS 폴백으로 읽었으면 ✓JS. */
const markOf = (k: GlobeAssetName): string => (state[k].s === 'ok' && state[k].msg?.startsWith('js') ? '✓JS' : MARK[state[k].s]);
/** 한 줄 요약. 아직 로딩을 시작하지 않았으면 null. */
export function globeAssetSummary(): string | null {
  if (ORDER.every(k => state[k].s === 'wait')) return null;
  return '지구본 ' + ORDER.map(k => `${LABEL[k]}${markOf(k)}`).join(' ');
}
/** 자세히(공유용): 실패 · 버려진 항목의 사유 포함. */
export function globeAssetDetail(): string {
  return ORDER.map(k => `${k}: ${state[k].s}${state[k].msg ? ' — ' + state[k].msg : ''}`).join('\n')
    + '\n(✓ 적용 · ✓JS 네이티브 실패 후 JS 폴백으로 적용 · ✗ 읽기 실패 · △ 읽었으나 지구본이 다시 만들어져 버려짐 · … 대기)';
}
