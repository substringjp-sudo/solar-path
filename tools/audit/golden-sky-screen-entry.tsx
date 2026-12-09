import './golden-sky-screen-freeze';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { SkyScreen } from '../../src/components/SkyScreen/SkyScreen';
import { useCelestialStore } from '../../src/store/useCelestialStore';
import scenarios from './golden-sky-screen-scenarios';

class Boundary extends React.Component<{ children: any; onError: (e: any) => void }, { bad: boolean }> {
  state = { bad: false };
  static getDerivedStateFromError() { return { bad: true }; }
  componentDidCatch(e: any) { this.props.onError(e); }
  render() { return this.state.bad ? null : this.props.children; }
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const plain = (o: any): any => JSON.parse(JSON.stringify(o, (k, v) => (typeof v === 'function' ? undefined : v)));
// 해시(DOM 문자열 · 스토어 요약)는 러너가 계산합니다 — 여기서는 원문만 냅니다.
function fnv(s: string) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h.toString(16).padStart(8, '0'); }

(async () => {
  const out: Record<string, any> = {};
  const errors: string[] = [];
  window.addEventListener('error', e => errors.push(String(e.message).slice(0, 160)));
  const initial = plain(useCelestialStore.getState());
  for (const sc of scenarios) {
    useCelestialStore.setState(plain(initial), false);
    if (sc.store) useCelestialStore.setState(sc.store as any, false);
    (window as any).__weatherOk = !sc.offline;
    const host = document.createElement('div');
    host.style.cssText = 'width:390px;height:780px;position:relative';
    document.body.appendChild(host);
    const root = createRoot(host);
    const calls: string[] = [];
    const rec = (n: string) => (...a: any[]) => { calls.push(n + ':' + JSON.stringify(a, (k, v) => (typeof v === 'function' ? 'fn' : v))); };
    const props: any = { theme: {}, currentTime: new Date(), setCurrentTime: (t: Date) => calls.push('setCurrentTime:' + +t), setTimeMachineEnabled: rec('setTimeMachineEnabled'), setMapVisible: rec('setMapVisible'), onCameraPress: rec('onCameraPress'), onOpenDatePicker: rec('onOpenDatePicker'), onOpenLearn: rec('onOpenLearn'), onOpenData: rec('onOpenData'), ...(sc.props || {}) };
    root.render(<Boundary onError={(e) => errors.push('render: ' + String(e && e.stack || e).slice(0, 300))}><SkyScreen {...props} /></Boundary>);
    await sleep(sc.settleMs ?? 400);
    for (const step of sc.steps || []) { await step(host); await sleep(250); }
    const html = host.innerHTML.replace(/\s+/g, ' ');
    const st = plain(useCelestialStore.getState());
    out[sc.name] = { html: fnv(html), htmlLen: html.length, store: fnv(JSON.stringify(st)), nodes: host.querySelectorAll('*').length, texts: fnv(host.innerText || ''), calls: calls.length ? fnv(calls.join('|')) : '', ncalls: calls.length };
    (out as any).__calls = (out as any).__calls || {}; (out as any).__calls[sc.name] = calls;
    (out as any).__html = (out as any).__html || {}; (out as any).__html[sc.name] = html;
    root.unmount();
    host.remove();
    await sleep(100);
  }
  (window as any).__golden = out;
  (window as any).__errors = errors; (window as any).__fetches = (window as any).__fetchLog;
  document.title = 'DONE';
})().catch(e => { (window as any).__fatal = String(e && e.stack || e).slice(0, 600); document.title = 'DONE'; });
