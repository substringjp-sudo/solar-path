/**
 * 위성 브릿지(SatelliteBridgeScene) 미리보기 — 앱의 씬 · 셰이더 · 블록 로딩을 그대로 브라우저에서 돌려 화면을 찍습니다(2026-12-13).
 * ?w=&h=&lat=&lon=&ld=(lonDelta°)&tilt=&yaw=&salt=&saz=&date=
 */
import { __setNativeBakeBackendForTest } from '../../modules/native-bake';
import { SatelliteBridgeScene } from '../../src/components/SkyScene3D/SatelliteBridgeScene';

const Q = new URLSearchParams(location.search);
const W = +(Q.get('w') ?? 540), H = +(Q.get('h') ?? 1170);
// DEM PNG 디코드만 브라우저로 대신(메시는 JS 폴백 — C++ 커널과 같은 식).
__setNativeBakeBackendForTest({
  async decodePngRgbaAsync(bytes: Uint8Array) {
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const x = c.getContext('2d', { colorSpace: 'srgb' })!;
    x.drawImage(bmp, 0, 0);
    const d = x.getImageData(0, 0, bmp.width, bmp.height).data;
    // 네이티브와 같은 포장: [w:int32, h:int32] + RGBA
    const out = new Uint8Array(8 + d.length);
    new Int32Array(out.buffer, 0, 2).set([bmp.width, bmp.height]);
    out.set(d, 8);
    return out;
  },
} as never);
const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
document.body.style.margin = '0'; document.body.appendChild(canvas);
const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, antialias: false }) as WebGL2RenderingContext & { endFrameEXP: () => void };
gl.endFrameEXP = () => {};
const scene = new SatelliteBridgeScene(gl as never, {
  lat: +(Q.get('lat') ?? 37.55), lon: +(Q.get('lon') ?? 127.0), lonDelta: +(Q.get('ld') ?? 0.21),
  yawDeg: +(Q.get('yaw') ?? 0), tiltDeg: +(Q.get('tilt') ?? 45), width: W, height: H,
});
scene.setEnvironment(+(Q.get('salt') ?? 35), +(Q.get('saz') ?? 200), Date.parse(Q.get('date') ?? '2026-10-15T03:00:00Z'));
const s = scene as unknown as { baseSlot: { block: unknown }; baseLoading: boolean; loading: boolean; slots: Array<{ mat: { uniforms: Record<string, { value: number }> }; block: unknown }>; activeSlotIdx: number; fadeStartMs: number; pendingBlockKey: string | null; requestRender: () => void };
(window as unknown as { __scene: unknown }).__scene = scene;
const t0 = performance.now();
const poll = () => {
  const a = s.slots[s.activeSlotIdx];
  const ready = a.block && a.mat.uniforms.uSatValid.value === 1 && s.fadeStartMs === 0 && s.pendingBlockKey === null && !s.loading && s.baseSlot.block && !s.baseLoading;
  if (ready || performance.now() - t0 > 45000) {
    s.requestRender();
    setTimeout(() => { s.requestRender(); setTimeout(() => { document.title = 'READY'; }, 400); }, 400);
    return;
  }
  setTimeout(poll, 250);
};
poll();
