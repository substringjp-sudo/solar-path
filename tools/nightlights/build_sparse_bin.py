#!/usr/bin/env python3
"""
build_sparse_bin.py — 전 세계 고정 밤 불빛 지도를 앱 내장용 스파스 블록 바이너리(NLB1, gzip)로 굽습니다.

지원 입력:
  1) 단일 그레이스케일/RGB PNG (예: assets/nightlights/lights_01deg.png 또는 VIIRS Black Marble 합성 이미지)
  2) NASA GIBS WMS 4분면 폴더 (--quads-dir, tools/nightlights/README.md 규격 q_*.png)
     -> 기본 0.05° (7200×3600) 또는 --scale 2 로 0.1° (3600×1800) 출력 가능

NLB1 바이너리 포맷 (gzip 압축 전, Little-Endian):
  Header (16 bytes):
    0..3   : magic = b"NLB1"
    4..5   : version (uint16) = 1
    6..7   : blockSize (uint16) = 16
    8..9   : width (uint16)
    10..11 : height (uint16)
    12..15 : litBlockCount (uint32)
  Body:
    litBlockIds    : uint32[litBlockCount]  (row-major block index: byIdx * bx + bxIdx)
    litBlockPixels : uint8[litBlockCount * blockSize * blockSize]

인코딩 규칙:
  - 화소 값 v ∈ [0..255], 앱에서는 상대 밝기 L = (v / 255)^2 로 복원합니다.
  - 블록 내 최댓값이 threshold(기본 1) 미만인 어두운 바다·사막·극지 블록은 완전히 생략합니다.

사용 예:
  python3 tools/nightlights/build_sparse_bin.py \
      --input assets/nightlights/lights_01deg.png \
      --output assets/nightlights/lights_v1.bin

  python3 tools/nightlights/build_sparse_bin.py \
      --quads-dir /path/to/quads --scale 1 \
      --output assets/nightlights/lights_v1.bin
"""
import argparse
import gzip
import math
import os
import struct
import sys
import numpy as np
from PIL import Image

NLB1_MAGIC = b"NLB1"
NLB1_VERSION = 1


def load_from_quads(quads_dir: str, scale: int) -> np.ndarray:
    def q(name: str) -> np.ndarray:
        path = os.path.join(quads_dir, f"q_{name}.png")
        return np.asarray(Image.open(path).convert("RGB"), dtype=np.float32)

    top = np.concatenate([q("0_-180_90_0"), q("0_0_90_180")], axis=1)
    bot = np.concatenate([q("-90_-180_0_0"), q("-90_0_0_180")], axis=1)
    a = np.concatenate([top, bot], axis=0)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    y = 0.3 * r + 0.59 * g + 0.11 * b
    lum = np.clip((y - 15.0) / 240.0, 0.0, 1.0) ** 2.2
    if scale > 1:
        h, w = lum.shape
        h2 = (h // scale) * scale
        w2 = (w // scale) * scale
        lum = lum[:h2, :w2].reshape(h2 // scale, scale, w2 // scale, scale).mean(axis=(1, 3))
    lmax = float(lum.max()) if lum.size > 0 else 1.0
    if lmax <= 0:
        lmax = 1.0
    return np.clip(np.sqrt(lum / lmax) * 255.0, 0.0, 255.0).astype(np.uint8)


def load_from_image(path: str, max_width: int) -> np.ndarray:
    img = Image.open(path)
    if img.mode != "L":
        img = img.convert("L")
    if max_width > 0 and img.width > max_width:
        new_h = max(1, round(img.height * (max_width / img.width)))
        img = img.resize((max_width, new_h), Image.Resampling.BOX)
    return np.asarray(img, dtype=np.uint8)


def encode_nlb1(grid: np.ndarray, block_size: int = 16, threshold: int = 1) -> bytes:
    h, w = grid.shape
    bx = math.ceil(w / block_size)
    by = math.ceil(h / block_size)
    pad_h = by * block_size - h
    pad_w = bx * block_size - w
    if pad_h > 0 or pad_w > 0:
        padded = np.pad(grid, ((0, pad_h), (0, pad_w)), mode="constant", constant_values=0)
    else:
        padded = grid

    # (by, block_size, bx, block_size) -> (by * bx, block_size * block_size)
    blocks = padded.reshape(by, block_size, bx, block_size).transpose(0, 2, 1, 3).reshape(by * bx, block_size * block_size)
    # 미세 노이즈(threshold 미만)를 0으로 정리해 압축률을 높입니다.
    if threshold > 1:
        blocks = np.where(blocks >= threshold, blocks, 0).astype(np.uint8)
    max_per_block = blocks.max(axis=1)
    lit_ids = np.flatnonzero(max_per_block >= threshold).astype(np.uint32)
    lit_pixels = np.ascontiguousarray(blocks[lit_ids], dtype=np.uint8)

    header = struct.pack("<4sHHHHI", NLB1_MAGIC, NLB1_VERSION, block_size, w, h, int(lit_ids.size))
    raw = header + lit_ids.astype("<u4").tobytes() + lit_pixels.tobytes()
    return raw


def verify_nlb1(raw: bytes, orig: np.ndarray, threshold: int) -> None:
    magic, ver, bs, w, h, lit_count = struct.unpack_from("<4sHHHHI", raw, 0)
    assert magic == NLB1_MAGIC and ver == NLB1_VERSION
    assert w == orig.shape[1] and h == orig.shape[0]
    ids_off = 16
    pix_off = ids_off + lit_count * 4
    expected_len = pix_off + lit_count * bs * bs
    assert len(raw) == expected_len, f"size mismatch: {len(raw)} != {expected_len}"
    ids = np.frombuffer(raw, dtype="<u4", count=lit_count, offset=ids_off)
    pix = np.frombuffer(raw, dtype=np.uint8, count=lit_count * bs * bs, offset=pix_off).reshape(lit_count, bs, bs)
    bx = math.ceil(w / bs)
    by = math.ceil(h / bs)
    recon = np.zeros((by * bs, bx * bs), dtype=np.uint8)
    for k, bid in enumerate(ids):
        r = int(bid // bx) * bs
        c = int(bid % bx) * bs
        recon[r : r + bs, c : c + bs] = pix[k]
    recon = recon[:h, :w]
    ref = np.where(orig >= threshold, orig, 0).astype(np.uint8) if threshold > 1 else orig
    diff = np.abs(recon.astype(np.int16) - ref.astype(np.int16)).max()
    assert diff == 0, f"roundtrip max diff = {diff}"


def main() -> int:
    ap = argparse.ArgumentParser(description="Build NLB1 sparse night lights binary")
    ap.add_argument("--input", help="Input grayscale/RGB PNG path")
    ap.add_argument("--quads-dir", help="Directory containing NASA GIBS q_*.png quadrants")
    ap.add_argument("--scale", type=int, default=1, help="Downsample factor for --quads-dir (1=0.05deg, 2=0.1deg)")
    ap.add_argument("--max-width", type=int, default=0, help="Optional max width resize for --input")
    ap.add_argument("--block-size", type=int, default=16, help="Sparse block size (default 16)")
    ap.add_argument("--threshold", type=int, default=2, help="Min pixel value to treat as lit (default 2)")
    ap.add_argument("--output", required=True, help="Output .bin path (gzip-compressed NLB1)")
    args = ap.parse_args()

    if args.quads_dir:
        grid = load_from_quads(args.quads_dir, args.scale)
    elif args.input:
        grid = load_from_image(args.input, args.max_width)
    else:
        ap.error("Either --input or --quads-dir is required")

    h, w = grid.shape
    raw = encode_nlb1(grid, block_size=args.block_size, threshold=args.threshold)
    verify_nlb1(raw, grid, args.threshold)
    gz = gzip.compress(raw, compresslevel=9)

    os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
    with open(args.output, "wb") as f:
        f.write(gz)

    bx = math.ceil(w / args.block_size)
    by = math.ceil(h / args.block_size)
    total_blocks = bx * by
    lit_count = struct.unpack_from("<I", raw, 12)[0]
    print(
        f"[NLB1] {w}x{h} (bs={args.block_size}, thr={args.threshold}): "
        f"lit={lit_count}/{total_blocks} ({lit_count / total_blocks * 100:.1f}%), "
        f"raw={len(raw) / 1024:.1f} KB, gz={len(gz) / 1024:.1f} KB -> {args.output}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
