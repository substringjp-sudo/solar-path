import './golden-sky-screen-freeze';
import './golden-sky-gl-freeze';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { SkyScreen } from '../../src/components/SkyScreen/SkyScreen';
import { useCelestialStore } from '../../src/store/useCelestialStore';
import scenarios from './golden-sky-gl-scenarios';

class Boundary extends React.Component<{ children: any; onError: (e: any) => void }, { bad: boolean }> {
  state = { bad: false };
  static getDerivedStateFromError() { return { bad: true }; }
  componentDidCatch(e: any) { this.props.onError(e); }
  render() { return this.state.bad ? null : this.props.children; }
}
const RealNow = () => (globalThis as any).__realNow();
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
    const frames = sc.settleMs ?? 90;
    const T0 = performance.timeOrigin + 0; const tl: string[] = []; const w0 = Date.now ? (RealNow()) : 0;
    for (let i = 0; i < frames; i++) { (window as any).__pumpFrame(); await sleep(30); if (i % 5 === 0) tl.push(i + ':' + (RealNow() - w0) + 'ms d' + ((window as any).__glStats?.draws)); }
    console.error('TIMELINE ' + tl.join(' '));
    for (const step of sc.steps || []) { await step(host); await sleep(250); }
    const probe: Record<string, any> = {};
    const hs: any[] = (window as any).__handles; const h = hs.length ? hs[hs.length - 1] : null;
    if (h) {
      const J = (v: any) => { try { return fnv(JSON.stringify(v, (k, x) => (typeof x === 'function' ? 'fn' : typeof x === 'number' && !isFinite(x) ? String(x) : x)) ?? 'undef'); } catch (e) { return 'err'; } };
      const run = (name: string, fn: () => any) => { try { probe[name] = J(fn()); } catch (e: any) { probe[name] = 'throw:' + String(e && e.message).slice(0, 40); } };
      probe.api = Object.keys(h).sort().join(',');
      run('renderState0', () => h.getRenderState?.());
      run('volReady', () => h.isVolumetricReady?.());
      run('bufMean', () => h.getLastBufferMean?.());
      run('eye0', () => h.getEyeState?.());
      run('bldProg', () => h.getBuildingProgress?.());
      run('horizon', () => h.getHorizonProfile?.());
      run('skyline', () => { const f = h.getSkyline?.(); return f ? [0, 90, 180, 270].map(a => f(a)) : f; });
      run('setView', () => { h.setCameraView?.(120, 20, 50, { rollDeg: 5 }); return h.getRenderState?.(); });
      run('setView2', () => { h.setCameraView?.(300, 5, 25); return h.getRenderState?.(); });
      run('clearLens', () => { h.clearCameraLensOverride?.(); return h.getRenderState?.(); });
      run('target', () => h.targetFromLatLon?.(37.57, 126.98, 40));
      run('setEye', () => { h.setEyeLocation?.(37.6, 127.0); return h.getEyeState?.(); });
      run('clearEye', () => { h.clearEyeLocation?.(); return h.getEyeState?.(); });
      await sleep(150);
      run('afterRenderState', () => h.getRenderState?.());
      (window as any).__handles.length = 0;
    }
    const glx: any = (window as any).__glList?.[(window as any).__glList.length - 1];
    let pix = 'nogl', pixMean = -1;
    if (glx) { glx.bindFramebuffer(glx.FRAMEBUFFER, null); const W = glx.drawingBufferWidth, H = glx.drawingBufferHeight; const buf = new Uint8Array(W * H * 4); glx.readPixels(0, 0, W, H, glx.RGBA, glx.UNSIGNED_BYTE, buf); let h = 2166136261, sum = 0; for (let i = 0; i < buf.length; i++) { h ^= buf[i]; h = Math.imul(h, 16777619) >>> 0; if (i % 4 < 3) sum += buf[i]; } pix = ''; const BS = 15, BX = Math.floor(W / BS), BY = Math.floor(H / BS), th: number[] = []; for (let by = 0; by < BY; by++) for (let bx = 0; bx < BX; bx++) for (let c = 0; c < 3; c++) { let a = 0; for (let y = 0; y < BS; y++) for (let x = 0; x < BS; x++) a += buf[(((by * BS + y) * W) + bx * BS + x) * 4 + c]; th.push(Math.round(a / (BS * BS))); } (window as any).__thumb = th; pixMean = Math.round(sum / (W * H * 3) * 1000) / 1000; }
    const glInfo = { thumb: (window as any).__thumb, stats: (window as any).__glStats, pix, pixMean, glErr: (window as any).__glErr || '', frameErr: (window as any).__frameErr || '', glFail: (window as any).__glFail || '' };
    (window as any).__glList = []; (window as any).__canvases = [];
    const html = host.innerHTML.replace(/\s+/g, ' ');
    const st = plain(useCelestialStore.getState());
    out[sc.name] = { gl: glInfo, html: fnv(html), htmlLen: html.length, store: fnv(JSON.stringify(st)), nodes: host.querySelectorAll('*').length, texts: fnv(host.innerText || ''), calls: calls.length ? fnv(calls.join('|')) : '', ncalls: calls.length, probe: Object.keys(probe).length ? probe : undefined };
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
