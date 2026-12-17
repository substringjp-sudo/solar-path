/**
 * satelliteTileDecode.web.ts — 웹(하네스): createImageBitmap + 캔버스로 위성 타일 JPEG → 회색값 256².
 */
export async function decodeTileGray(url: string, signal?: AbortSignal): Promise<Uint8Array | null> {
  const res = await fetch(url, { signal });
  if (!res.ok) return null;
  const bmp = await createImageBitmap(await res.blob());
  if (bmp.width !== 256 || bmp.height !== 256) return null;
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(256, 256) : Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!ctx) return null;
  ctx.drawImage(bmp, 0, 0);
  const px = ctx.getImageData(0, 0, 256, 256).data;
  const out = new Uint8Array(256 * 256);
  for (let i = 0; i < out.length; i++) out[i] = px[i * 4];
  return out;
}
