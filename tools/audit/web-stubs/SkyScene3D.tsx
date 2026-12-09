// 렌더 시험 전용 — 3D 장면 자리. 받은 props 의 이름과 값 해시를 DOM 에 남기고, ref 핸들은 빈 값을 줍니다.
import React from 'react';
function fnv(s: string) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h.toString(16).padStart(8, '0'); }
function sig(props: any) {
  const out: Record<string, string> = {};
  for (const k of Object.keys(props).sort()) {
    const v = props[k];
    if (typeof v === 'function') { out[k] = 'fn'; continue; }
    try { out[k] = fnv(JSON.stringify(v, (kk, vv) => (typeof vv === 'function' ? 'fn' : typeof vv === 'number' && !isFinite(vv) ? String(vv) : vv)) ?? 'undef'); } catch { out[k] = 'x'; }
  }
  return out;
}
export const SkyScene3D = React.forwardRef<any, any>((props, ref) => {
  React.useImperativeHandle(ref, () => ({ getView: () => null, snapshot: async () => null, pick: () => null, setView: () => {}, targetFromLatLon: () => null }), []);
  const s = sig(props);
  return <div data-stub="SkyScene3D" data-props={Object.keys(s).join(',')} data-sig={fnv(JSON.stringify(s))} data-sigs={JSON.stringify(s)} />;
});
export default SkyScene3D;
