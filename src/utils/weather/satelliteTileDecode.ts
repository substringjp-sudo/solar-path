/**
 * satelliteTileDecode.ts — 위성 타일 JPEG(256²) → 회색값(R 채널) 256² (앱: Skia). 웹은 satelliteTileDecode.web.ts.
 */
import { Skia, AlphaType, ColorType } from '@shopify/react-native-skia';

export async function decodeTileGray(url: string, signal?: AbortSignal): Promise<Uint8Array | null> {
  const res = await fetch(url, { signal });
  if (!res.ok) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  const img = Skia.Image.MakeImageFromEncoded(Skia.Data.fromBytes(bytes));
  if (!img || img.width() !== 256 || img.height() !== 256) return null;
  const px = img.readPixels(0, 0, { width: 256, height: 256, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul });
  if (!px || !(px instanceof Uint8Array)) return null;
  const out = new Uint8Array(256 * 256);
  for (let i = 0; i < out.length; i++) out[i] = px[i * 4];
  return out;
}
