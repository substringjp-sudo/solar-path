/**
 * frameComposite.ts — 타임랩스 **합치기** Skia 이음새(docs/SANDBOX_MODE_PLAN.md 8.2, 사용자 정리 2026-11-20).
 * 어느 장에서 합치고 저장하는지는 `timelapsePlan.shotPlan`(순수)이 정하고, 이 파일은 그림을 겹쳐 파일로 내보내는 일만 합니다. Skia 가 있는 기기에서만 돕니다.
 *
 *  - 'average'(밝게 합성): n 번째 장을 투명도 1/n 으로 덮어 **누적 평균**을 만듭니다(잡음이 줄고 밝은 부분이 고르게 남음).
 *  - 'lighten'(궤적 누적): 채널마다 밝은 쪽을 남기는 블렌드로 겹칩니다(별이 지나간 자리가 선으로 남음).
 *  - 작업 크기: 첫 장의 긴 변을 `MAX_EDGE` 로 줄입니다(원본 1200 만 화소를 통째로 쌓으면 메모리가 위험하므로). 결과는 줄인 크기의 JPEG 입니다.
 * 한계: 실기기 확인 전. EXIF 회전을 Skia 가 알아서 적용한다고 보고 있고, 안 되면 사진이 눕습니다.
 */
import { Skia, AlphaType, ColorType, BlendMode, ImageFormat, rect, type SkSurface } from '@shopify/react-native-skia';
import * as FileSystem from 'expo-file-system/legacy';
import {
  cancelNativeBake,
  isNativeBakeAvailable,
  isNativeBakeGenStale,
  nativeCanvasCompositeFrame,
  nativeCanvasFloatToRgba8,
  nextNativeBakeGen,
} from '../../../modules/native-bake';

export type AccumulateMode = 'average' | 'lighten';
/** 합치는 그림의 긴 변(px). */
export const MAX_EDGE = 2048;

const NATIVE_STRIP_PIXELS = 262144;

/** JS 참조 구현 — 프레임 캔버스 누적 합성 (average / lighten, float32 0..255). C++ canvasCompositeFrameStep 과 바이트 동일. */
export function compositeFrameStepJs(
  pixelCount: number,
  mode: AccumulateMode,
  count: number,
  accumIn: Float32Array | null,
  srcRgba: Uint8Array,
): Float32Array {
  const out = new Float32Array(pixelCount * 4);
  const alpha = count > 0 ? Math.fround(1 / (count + 1)) : 1;
  const invAlpha = count > 0 ? Math.fround(1 - alpha) : 0;
  const isLighten = mode === 'lighten';
  for (let p = 0; p < pixelCount; p++) {
    const o = p * 4;
    const sr = srcRgba[o];
    const sg = srcRgba[o + 1];
    const sb = srcRgba[o + 2];
    if (count <= 0 || !accumIn) {
      out[o] = sr;
      out[o + 1] = sg;
      out[o + 2] = sb;
    } else if (!isLighten) {
      out[o] = Math.fround(Math.fround(accumIn[o] * invAlpha) + Math.fround(sr * alpha));
      out[o + 1] = Math.fround(Math.fround(accumIn[o + 1] * invAlpha) + Math.fround(sg * alpha));
      out[o + 2] = Math.fround(Math.fround(accumIn[o + 2] * invAlpha) + Math.fround(sb * alpha));
    } else {
      out[o] = accumIn[o] > sr ? accumIn[o] : sr;
      out[o + 1] = accumIn[o + 1] > sg ? accumIn[o + 1] : sg;
      out[o + 2] = accumIn[o + 2] > sb ? accumIn[o + 2] : sb;
    }
    out[o + 3] = 255;
  }
  return out;
}

/** JS 참조 구현 — float32(0..255) 누적 캔버스 → RGBA8(Uint8) 변환. C++ canvasFloatToRgba8 과 바이트 동일. */
export function floatCanvasToRgba8Js(w: number, h: number, accumIn: Float32Array): Uint8Array {
  const n = w * h;
  const out = new Uint8Array(n * 4);
  for (let p = 0; p < n; p++) {
    const o = p * 4;
    out[o] = Math.round(Math.min(255, Math.max(0, accumIn[o])));
    out[o + 1] = Math.round(Math.min(255, Math.max(0, accumIn[o + 1])));
    out[o + 2] = Math.round(Math.min(255, Math.max(0, accumIn[o + 2])));
    out[o + 3] = 255;
  }
  return out;
}

/** 스트립 단위로 C++ 네이티브 프레임 합성을 실행합니다(피크 JNI 메모리 ≤ 4MB). 취소·실패 시 null. */
async function compositeFrameNativeStriped(
  pixelCount: number,
  mode: AccumulateMode,
  count: number,
  accumIn: Float32Array | null,
  srcRgba: Uint8Array,
  gen?: number,
): Promise<Float32Array | null> {
  if (isNativeBakeGenStale('canvas', gen)) return null;
  const modeInt: 0 | 1 = mode === 'lighten' ? 1 : 0;
  if (pixelCount <= NATIVE_STRIP_PIXELS) {
    return nativeCanvasCompositeFrame(pixelCount, modeInt, count, accumIn, srcRgba, gen);
  }
  const out = new Float32Array(pixelCount * 4);
  for (let start = 0; start < pixelCount; start += NATIVE_STRIP_PIXELS) {
    if (isNativeBakeGenStale('canvas', gen)) return null;
    const len = Math.min(NATIVE_STRIP_PIXELS, pixelCount - start);
    const accSlice = count > 0 && accumIn ? accumIn.subarray(start * 4, (start + len) * 4) : null;
    const srcSlice = srcRgba.subarray(start * 4, (start + len) * 4);
    const res = await nativeCanvasCompositeFrame(len, modeInt, count, accSlice, srcSlice, gen);
    if (!res) return null;
    out.set(res, start * 4);
  }
  return out;
}

export class FrameAccumulator {
  private surface: SkSurface | null = null;
  private accum: Float32Array | null = null;
  private w = 0;
  private h = 0;
  private canvasGen = 0;
  /** 지금까지 쌓은 장수 */
  count = 0;

  constructor(private readonly mode: AccumulateMode) {}

  /** 그림 한 장을 쌓습니다. 못 읽거나 취소되면 false(쌓이지 않음). */
  async add(uri: string, gen?: number): Promise<boolean> {
    try {
      const data = await Skia.Data.fromURI(uri);
      const img = Skia.Image.MakeImageFromEncoded(data);
      if (!img) return false;
      const first = this.count === 0;
      if (first) {
        const scale = Math.min(1, MAX_EDGE / Math.max(img.width(), img.height()));
        this.w = Math.max(1, Math.round(img.width() * scale));
        this.h = Math.max(1, Math.round(img.height() * scale));
        this.canvasGen = gen ?? nextNativeBakeGen('canvas');
      } else if (gen !== undefined && gen > 0) {
        this.canvasGen = gen;
      }
      const activeGen = this.canvasGen || nextNativeBakeGen('canvas');
      if (isNativeBakeGenStale('canvas', activeGen)) return false;
      // 네이티브 float32 캔버스 누적 경로(실패·미지원 시 아래 기존 Skia 경로로 자동 폴백)
      if (!this.surface && (this.accum !== null || (first && isNativeBakeAvailable()))) {
        const tmpSurf = Skia.Surface.Make(this.w, this.h);
        if (tmpSurf) {
          tmpSurf.getCanvas().drawImageRect(img, rect(0, 0, img.width(), img.height()), rect(0, 0, this.w, this.h), Skia.Paint());
          tmpSurf.flush();
          const px = tmpSurf.makeImageSnapshot().readPixels(0, 0, {
            width: this.w,
            height: this.h,
            colorType: ColorType.RGBA_8888,
            alphaType: AlphaType.Unpremul,
          });
          if (px instanceof Uint8Array) {
            const pixelCount = this.w * this.h;
            const next = await compositeFrameNativeStriped(pixelCount, this.mode, this.count, this.accum, px, activeGen);
            if (isNativeBakeGenStale('canvas', activeGen)) return false;
            if (next) {
              this.accum = next;
              this.count += 1;
              return true;
            }
            if (this.accum) {
              // 이미 네이티브 누적을 시작한 상태에서 중간 호출만 실패하면 동일 float32 JS 구현으로 이어서 누적
              this.accum = compositeFrameStepJs(pixelCount, this.mode, this.count, this.accum, px);
              this.count += 1;
              return true;
            }
          }
        }
      }
      if (!this.surface) {
        const scale = Math.min(1, MAX_EDGE / Math.max(img.width(), img.height()));
        this.w = Math.max(1, Math.round(img.width() * scale));
        this.h = Math.max(1, Math.round(img.height() * scale));
        this.surface = Skia.Surface.Make(this.w, this.h);
        if (!this.surface) return false;
      }
      const paint = Skia.Paint();
      if (this.mode === 'average') paint.setAlphaf(first ? 1 : 1 / (this.count + 1));
      else if (!first) paint.setBlendMode(BlendMode.Lighten);
      this.surface.getCanvas().drawImageRect(img, rect(0, 0, img.width(), img.height()), rect(0, 0, this.w, this.h), paint);
      this.surface.flush();
      this.count += 1;
      return true;
    } catch {
      return false;
    }
  }

  /** 지금까지 쌓은 그림을 임시 JPEG 파일로 내보냅니다(경로). 쌓은 것이 없거나 실패하면 null. */
  async saveToFile(): Promise<string | null> {
    if ((!this.surface && !this.accum) || this.count === 0) return null;
    try {
      let base64: string;
      if (this.accum) {
        const activeGen = this.canvasGen || nextNativeBakeGen('canvas');
        if (isNativeBakeGenStale('canvas', activeGen)) return null;
        const nativeRgba = await nativeCanvasFloatToRgba8(this.w, this.h, this.accum, activeGen);
        if (isNativeBakeGenStale('canvas', activeGen)) return null;
        const rgba = nativeRgba ?? floatCanvasToRgba8Js(this.w, this.h, this.accum);
        const skData = Skia.Data.fromBytes(rgba);
        const skImg = Skia.Image.MakeImage(
          { width: this.w, height: this.h, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Opaque },
          skData,
          this.w * 4,
        );
        if (!skImg) return null;
        base64 = skImg.encodeToBase64(ImageFormat.JPEG, 92);
      } else {
        base64 = this.surface!.makeImageSnapshot().encodeToBase64(ImageFormat.JPEG, 92);
      }
      const path = `${FileSystem.cacheDirectory}timelapse_${Date.now()}_${this.count}.jpg`;
      await FileSystem.writeAsStringAsync(path, base64, { encoding: FileSystem.EncodingType.Base64 });
      return path;
    } catch {
      return null;
    }
  }

  /** 쌓은 것을 비웁니다(밝게 합성이 한 묶음을 저장한 뒤). 진행 중 네이티브 캔버스 작업도 함께 취소합니다. */
  reset(): void {
    this.surface = null;
    this.count = 0;
    this.accum = null;
    if (this.canvasGen > 0) {
      cancelNativeBake('canvas');
      this.canvasGen = 0;
    }
  }
}
