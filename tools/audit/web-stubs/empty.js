// 렌더 시험 전용 — 네이티브 모듈 자리의 껍데기. 대문자 이름은 자식을 그대로 그리는 컴포넌트, use* 는 영 값 객체를 주는 훅, 그 밖은 빈 함수.
const React = require('react');
const cache = {};
const inert = new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => 0 : k === 'then' ? undefined : typeof k === 'symbol' ? undefined : inert), apply: () => inert });
function make(k) {
  if (/^[A-Z]/.test(k)) { const C = (props) => React.createElement('div', { 'data-stub': k }, props && props.children); C.displayName = k; return C; }
  if (/^use[A-Z]/.test(k)) return () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0 });
  const fn = function () { return undefined; }; Object.defineProperty(fn, 'name', { value: 'stub_' + k }); return fn;
}
function F() { return null; }
module.exports = new Proxy(F, {
  get: (t, k) => {
    if (k === '__esModule') return false;
    if (k === 'prototype') return t.prototype;
    if (typeof k === 'symbol') return undefined;
    if (k === 'default') return module.exports;
    return cache[k] || (cache[k] = make(k));
  },
  apply: () => null,
  construct: () => ({}),
});
