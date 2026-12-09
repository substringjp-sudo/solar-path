// 렌더 시험 전용 — expo-gl 의 GLView 를 진짜 WebGL2 캔버스로 바꿉니다. onContextCreate 에 expo 와 같은 모양(drawingBufferWidth · endFrameEXP)의 문맥을 건넵니다.
import React from 'react';
export type ExpoWebGLRenderingContext = WebGL2RenderingContext;
export const GLView: any = (props: any) => {
  const ref = React.useRef<HTMLCanvasElement>(null);
  React.useEffect(() => {
    const cv = ref.current!;
    cv.width = 390; cv.height = 780;
    const gl: any = cv.getContext('webgl2', { antialias: false, preserveDrawingBuffer: true, alpha: false, depth: true, stencil: false });
    if (!gl) { (window as any).__glFail = 'no webgl2'; return; }
    gl.endFrameEXP = () => {};
    const stats: any = (window as any).__glStats = { draws: 0, clears: 0 };
    for (const n of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) { const o = gl[n].bind(gl); gl[n] = (...a: any[]) => { stats.draws++; return o(...a); }; }
    { const o = gl.clear.bind(gl); gl.clear = (...a: any[]) => { stats.clears++; return o(...a); }; }
    (window as any).__canvases = ((window as any).__canvases || []).concat(cv);
    (window as any).__glList = ((window as any).__glList || []).concat(gl);
    Promise.resolve(props.onContextCreate?.(gl)).catch((e: any) => { (window as any).__glErr = String(e && e.stack || e).slice(0, 800); });
  }, []);
  return <canvas ref={ref} style={{ width: 390, height: 780 }} />;
};
GLView.takeSnapshotAsync = async () => ({ uri: '', width: 0, height: 0 });
export default { GLView };
