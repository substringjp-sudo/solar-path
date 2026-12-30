#!/usr/bin/env python3
"""
build-kr-dem-pmtiles.py — 한국 고해상도 지형(DEM) → Terrarium PNG → PMTiles v3 빌더 (순수 Python 표준 라이브러리)

외부 CLI(gdal, pmtiles)나 pip 패키지 없이 Python 3 표준 라이브러리만으로 동작합니다.
ForeScape의 `demTiles.ts` / `geoTileRouter.ts`가 요구하는 256×256 Terrarium RGB PNG
(`고도(m) = R*256 + G + B/256 - 32768`) 타일을 생성해 단일 PMTiles v3 파일로 패킹하고,
출력 폴더의 `manifest.json`에 `kind: "dem"` 레이어를 자동 병합합니다.

사용 예시:
  1) 오프라인 데모 테스트 (서울 남산·북한산·관악산 합성 지형, z=12~13):
     python3 tools/geo/build-kr-dem-pmtiles.py --demo --out dist/web/geo

  2) 실제 Copernicus GLO-30 (30m Float32) 자동 다운로드 후 서울/수도권 빌드:
     python3 tools/geo/build-kr-dem-pmtiles.py --copernicus --region seoul --min-zoom 12 --max-zoom 13 --out dist/web/geo

  3) 한국 전역 (제주~DMZ) Copernicus GLO-30 빌드:
     python3 tools/geo/build-kr-dem-pmtiles.py --copernicus --region kr --min-zoom 11 --max-zoom 13 --out dist/web/geo

  4) 로컬 GeoTIFF(국토지리정보원 5m/10m EPSG:4326 변환본 등) 직접 변환:
     python3 tools/geo/build-kr-dem-pmtiles.py --geotiff my_dem.tif --min-zoom 12 --max-zoom 14 --out dist/web/geo
"""
from __future__ import annotations

import argparse
import array
import concurrent.futures
import datetime
import gzip
import json
import math
import os
import struct
import sys
import time
import urllib.error
import urllib.request
import zlib
from pathlib import Path
from typing import Callable, Dict, Iterable, List, Optional, Sequence, Tuple

TILE_SIZE = 256

# 주요 권역 프리셋: (minLon, minLat, maxLon, maxLat)
REGION_PRESETS: Dict[str, Tuple[float, float, float, float]] = {
    "seoul-demo": (126.92, 37.48, 127.06, 37.64),
    "seoul": (126.75, 37.40, 127.22, 37.72),
    "jeju": (126.12, 33.18, 126.99, 33.58),
    "busan": (128.80, 34.95, 129.32, 35.38),
    "kr": (124.50, 33.05, 131.05, 38.65),
}


# ─────────────────────────── Web Mercator / Tile Math ───────────────────────────

def lonlat_to_tile_xy(lon: float, lat: float, z: number_like) -> Tuple[int, int]:
    n = 1 << int(z)
    lat_c = max(-85.05112878, min(85.05112878, lat))
    rad = math.radians(lat_c)
    x = int(math.floor(((lon + 180.0) / 360.0) * n))
    y = int(math.floor((1.0 - math.log(math.tan(rad) + 1.0 / math.cos(rad)) / math.pi) * 0.5 * n))
    return max(0, min(n - 1, x)), max(0, min(n - 1, y))


def tile_pixel_to_lonlat(z: int, x: int, y: int, px: float, py: float) -> Tuple[float, float]:
    n = float(1 << z)
    lon = ((x + px / TILE_SIZE) / n) * 360.0 - 180.0
    merc_n = math.pi * (1.0 - 2.0 * (y + py / TILE_SIZE) / n)
    lat = math.degrees(math.atan(math.sinh(merc_n)))
    return lon, lat


def tiles_for_bbox(bbox: Tuple[float, float, float, float], z: int) -> List[Tuple[int, int]]:
    min_lon, min_lat, max_lon, max_lat = bbox
    x0, y0 = lonlat_to_tile_xy(min_lon, max_lat, z)
    x1, y1 = lonlat_to_tile_xy(max_lon, min_lat, z)
    out: List[Tuple[int, int]] = []
    for ty in range(y0, y1 + 1):
        for tx in range(x0, x1 + 1):
            out.append((tx, ty))
    return out


number_like = int


# ─────────────────────────── Pure-Stdlib Terrarium PNG Encoder ───────────────────────────

def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def encode_terrarium_png(
    heights_row_major: Sequence[float],
    width: int = TILE_SIZE,
    height: int = TILE_SIZE,
    png_filter: str = "up",
    quantize_step: int = 4,
) -> bytes:
    """고도(m) 1D 배열을 8-bit RGB Terrarium PNG 바이트로 인코딩합니다.
    - png_filter: 'up'(기본, 연속 지형 압축 우수) | 'sub' | 'none'
    - quantize_step: 1m당 단계 수 (0=무손실 1/256m, 4=0.25m/최대 ±12.5cm 기본, 1=1m)
    """
    stride = width * 3
    raw = bytearray((stride + 1) * height)
    prev = bytearray(stride)
    cur = bytearray(stride)
    idx = 0
    scale = float(quantize_step) if quantize_step > 0 else 256.0
    mult = (256 // quantize_step) if (quantize_step > 0 and 256 % quantize_step == 0) else 1
    use_scaled_mult = quantize_step > 0 and 256 % quantize_step == 0

    for y in range(height):
        ci = 0
        for _ in range(width):
            h = heights_row_major[idx]
            idx += 1
            if not math.isfinite(h):
                h = 0.0
            if use_scaled_mult:
                v = int(round((h + 32768.0) * scale)) * mult
            elif quantize_step > 0:
                v = int(round(round((h + 32768.0) * scale) * (256.0 / scale)))
            else:
                v = int(round((h + 32768.0) * 256.0))
            if v < 0:
                v = 0
            elif v > 16777215:
                v = 16777215
            cur[ci] = (v >> 16) & 0xFF
            cur[ci + 1] = (v >> 8) & 0xFF
            cur[ci + 2] = v & 0xFF
            ci += 3

        off = y * (stride + 1)
        if png_filter == "up":
            raw[off] = 2
            for i in range(stride):
                raw[off + 1 + i] = (cur[i] - prev[i]) & 0xFF
            prev, cur = cur, prev
        elif png_filter == "sub":
            raw[off] = 1
            raw[off + 1 : off + 4] = cur[0:3]
            for i in range(3, stride):
                raw[off + 1 + i] = (cur[i] - cur[i - 3]) & 0xFF
        else:
            raw[off] = 0
            raw[off + 1 : off + 1 + stride] = cur

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)  # 8-bit RGB
    idat = zlib.compress(bytes(raw), level=6)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", idat)
        + _png_chunk(b"IEND", b"")
    )


# ─────────────────────────── Pure-Stdlib PMTiles v3 Writer ───────────────────────────

def _encode_varint(value: int) -> bytes:
    out = bytearray()
    v = value
    while v >= 0x80:
        out.append((v & 0x7F) | 0x80)
        v >>= 7
    out.append(v & 0x7F)
    return bytes(out)


def _hilbert_rotate(n: int, x: int, y: int, rx: int, ry: int) -> Tuple[int, int]:
    if ry == 0:
        if rx != 0:
            x = n - 1 - x
            y = n - 1 - y
        return y, x
    return x, y


def zxy_to_tileid(z: int, x: int, y: int) -> int:
    acc = ((1 << z) * (1 << z) - 1) // 3
    tx, ty = x, y
    for a in range(z - 1, -1, -1):
        s = 1 << a
        rx = 1 if (tx & s) else 0
        ry = 1 if (ty & s) else 0
        acc += ((3 * rx) ^ ry) * (1 << (2 * a))
        tx, ty = _hilbert_rotate(s, tx, ty, rx, ry)
    return acc


def _serialize_directory(entries: List[Tuple[int, int, int, int]]) -> bytes:
    """entries: list of (tile_id, offset, length, run_length), sorted by tile_id."""
    buf = bytearray()
    buf.extend(_encode_varint(len(entries)))
    last_id = 0
    for tid, _, _, _ in entries:
        buf.extend(_encode_varint(tid - last_id))
        last_id = tid
    for _, _, _, run_len in entries:
        buf.extend(_encode_varint(run_len))
    for _, _, length, _ in entries:
        buf.extend(_encode_varint(length))
    for i, (_, offset, _, _) in enumerate(entries):
        if i > 0 and offset == entries[i - 1][1] + entries[i - 1][2]:
            buf.extend(_encode_varint(0))
        else:
            buf.extend(_encode_varint(offset + 1))
    return gzip.compress(bytes(buf), compresslevel=6)


def write_pmtiles_v3(
    out_path: Path,
    tiles: Dict[Tuple[int, int, int], bytes],
    bbox: Tuple[float, float, float, float],
    min_zoom: int,
    max_zoom: int,
    metadata: Dict[str, object],
) -> None:
    """PNG 타일 딕셔너리를 표준 PMTiles v3 단일 파일로 기록합니다."""
    # 1) Hilbert tile_id 순 정렬 + 동일 바이트 중복 제거 (run-length 병합 포함)
    ordered = sorted(((zxy_to_tileid(z, x, y), data) for (z, x, y), data in tiles.items()), key=lambda t: t[0])

    tile_blobs: List[bytes] = []
    blob_offsets: Dict[bytes, Tuple[int, int]] = {}
    cur_offset = 0
    raw_entries: List[Tuple[int, int, int, int]] = []  # (tile_id, offset, length, run_length)

    for tid, data in ordered:
        hit = blob_offsets.get(data)
        if hit is not None:
            off, length = hit
        else:
            off = cur_offset
            length = len(data)
            blob_offsets[data] = (off, length)
            tile_blobs.append(data)
            cur_offset += length

        if (
            raw_entries
            and raw_entries[-1][1] == off
            and raw_entries[-1][2] == length
            and raw_entries[-1][0] + raw_entries[-1][3] == tid
        ):
            prev_tid, prev_off, prev_len, prev_run = raw_entries[-1]
            raw_entries[-1] = (prev_tid, prev_off, prev_len, prev_run + 1)
        else:
            raw_entries.append((tid, off, length, 1))

    # 2) 루트 디렉토리 (16384 - 127 바이트 초과 시 리프 디렉토리 분할)
    max_root_bytes = 16384 - 127
    root_dir_bytes = _serialize_directory(raw_entries)
    leaf_dir_bytes = b""

    if len(root_dir_bytes) > max_root_bytes:
        leaf_size = 4096
        while True:
            leaf_chunks: List[bytes] = []
            root_entries: List[Tuple[int, int, int, int]] = []
            leaf_off = 0
            for i in range(0, len(raw_entries), leaf_size):
                chunk = raw_entries[i : i + leaf_size]
                c_bytes = _serialize_directory(chunk)
                root_entries.append((chunk[0][0], leaf_off, len(c_bytes), 0))  # run_length=0 => leaf pointer
                leaf_chunks.append(c_bytes)
                leaf_off += len(c_bytes)
            cand_root = _serialize_directory(root_entries)
            if len(cand_root) <= max_root_bytes or leaf_size >= len(raw_entries):
                root_dir_bytes = cand_root
                leaf_dir_bytes = b"".join(leaf_chunks)
                break
            leaf_size *= 2

    meta_bytes = gzip.compress(json.dumps(metadata, ensure_ascii=False).encode("utf-8"), compresslevel=6)

    root_offset = 127
    root_length = len(root_dir_bytes)
    meta_offset = root_offset + root_length
    meta_length = len(meta_bytes)
    leaf_offset = meta_offset + meta_length
    leaf_length = len(leaf_dir_bytes)
    tile_data_offset = leaf_offset + leaf_length
    tile_data_length = cur_offset

    min_lon, min_lat, max_lon, max_lat = bbox
    center_lon = (min_lon + max_lon) * 0.5
    center_lat = (min_lat + max_lat) * 0.5
    center_zoom = min_zoom

    header = bytearray(127)
    header[0:7] = b"PMTiles"
    header[7] = 3  # specVersion
    struct.pack_into(
        "<11Q",
        header,
        8,
        root_offset,
        root_length,
        meta_offset,
        meta_length,
        leaf_offset,
        leaf_length,
        tile_data_offset,
        tile_data_length,
        len(ordered),       # numAddressedTiles
        len(raw_entries),   # numTileEntries
        len(tile_blobs),    # numTileContents
    )
    header[96] = 1  # clustered
    header[97] = 2  # internalCompression = Gzip
    header[98] = 1  # tileCompression = None (PNG already compressed)
    header[99] = 2  # tileType = Png
    header[100] = min_zoom
    header[101] = max_zoom
    struct.pack_into(
        "<4i",
        header,
        102,
        int(round(min_lon * 1e7)),
        int(round(min_lat * 1e7)),
        int(round(max_lon * 1e7)),
        int(round(max_lat * 1e7)),
    )
    header[118] = center_zoom
    struct.pack_into("<2i", header, 119, int(round(center_lon * 1e7)), int(round(center_lat * 1e7)))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with open(out_path, "wb") as f:
        f.write(header)
        f.write(root_dir_bytes)
        f.write(meta_bytes)
        if leaf_dir_bytes:
            f.write(leaf_dir_bytes)
        for blob in tile_blobs:
            f.write(blob)


# ─────────────────────────── Pure-Stdlib GeoTIFF (COG) Reader ───────────────────────────

TIFF_TYPE_SIZES = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8}


class GeoTiffSampler:
    """EPSG:4326 단일 밴드 GeoTIFF(Float32 / Int16, Uncompressed / Deflate, Tiled / Striped) 경량 리더."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self._fp = open(path, "rb")
        head = self._fp.read(8)
        if head[:2] == b"II":
            self.endian = "<"
        elif head[:2] == b"MM":
            self.endian = ">"
        else:
            raise ValueError(f"Not a TIFF file: {path}")
        magic, ifd_offset = struct.unpack(self.endian + "HI", head[2:8])
        if magic != 42:
            raise ValueError(f"Unsupported TIFF magic {magic} (BigTIFF not supported): {path}")

        self.tags = self._read_ifd(ifd_offset)
        self.width = int(self._tag_one(256))
        self.height = int(self._tag_one(257))
        self.bits = int(self._tag_one(258, 32))
        self.compression = int(self._tag_one(259, 1))
        self.predictor = int(self._tag_one(317, 1))
        self.sample_format = int(self._tag_one(339, 1))
        self.nodata: Optional[float] = None
        if 42113 in self.tags:
            try:
                raw_nd = self.tags[42113]
                if isinstance(raw_nd, bytes):
                    raw_nd = raw_nd.decode("ascii", errors="ignore").strip("\x00 ")
                self.nodata = float(raw_nd)
            except Exception:
                self.nodata = None

        scale = self.tags.get(33550)
        tie = self.tags.get(33922)
        if not scale or not tie or len(scale) < 2 or len(tie) < 6:
            raise ValueError(f"Missing GeoTIFF ModelPixelScale/ModelTiepoint tags in {path}")
        self.sx, self.sy = float(scale[0]), float(scale[1])
        self.origin_lon = float(tie[3]) - float(tie[0]) * self.sx
        self.origin_lat = float(tie[4]) + float(tie[1]) * self.sy
        self.min_lon = self.origin_lon
        self.max_lon = self.origin_lon + self.width * self.sx
        self.max_lat = self.origin_lat
        self.min_lat = self.origin_lat - self.height * self.sy

        self.is_tiled = 322 in self.tags and 323 in self.tags
        if self.is_tiled:
            self.block_w = int(self._tag_one(322))
            self.block_h = int(self._tag_one(323))
            self.offsets = list(self.tags[324])
            self.counts = list(self.tags[325])
            self.blocks_x = (self.width + self.block_w - 1) // self.block_w
        else:
            self.block_w = self.width
            self.block_h = int(self._tag_one(278, self.height))
            self.offsets = list(self.tags[273])
            self.counts = list(self.tags[279])
            self.blocks_x = 1

        self._cache: Dict[int, array.array] = {}
        self._cache_order: List[int] = []
        self._cache_max = 64

    def close(self) -> None:
        self._fp.close()

    def _tag_one(self, tag: int, default: object = 0) -> object:
        v = self.tags.get(tag, default)
        if isinstance(v, (list, tuple)):
            return v[0] if v else default
        return v

    def _read_ifd(self, offset: int) -> Dict[int, object]:
        self._fp.seek(offset)
        (count,) = struct.unpack(self.endian + "H", self._fp.read(2))
        tags: Dict[int, object] = {}
        raw_entries = self._fp.read(count * 12)
        for i in range(count):
            tag, ftype, fcount, val_raw = struct.unpack_from(self.endian + "HHI4s", raw_entries, i * 12)
            tsize = TIFF_TYPE_SIZES.get(ftype, 1)
            total = tsize * fcount
            if total <= 4:
                data = val_raw[:total]
            else:
                (val_off,) = struct.unpack(self.endian + "I", val_raw)
                self._fp.seek(val_off)
                data = self._fp.read(total)
            tags[tag] = self._decode_tag(ftype, fcount, data)
        return tags

    def _decode_tag(self, ftype: int, fcount: int, data: bytes) -> object:
        if ftype == 2:
            return data
        fmt_map = {1: "B", 3: "H", 4: "I", 6: "b", 8: "h", 9: "i", 11: "f", 12: "d"}
        if ftype in fmt_map:
            return list(struct.unpack(f"{self.endian}{fcount}{fmt_map[ftype]}", data))
        return data

    def _decode_block(self, block_idx: int) -> array.array:
        hit = self._cache.get(block_idx)
        if hit is not None:
            return hit
        self._fp.seek(self.offsets[block_idx])
        raw = self._fp.read(self.counts[block_idx])
        if self.compression in (8, 32946):
            raw = zlib.decompress(raw)
        elif self.compression != 1:
            raise ValueError(f"Unsupported TIFF compression={self.compression} in {self.path}")

        rows = self.block_h
        cols = self.block_w
        if self.bits == 32 and self.sample_format == 3:
            if self.predictor == 3:
                # TIFF floating-point horizontal differencing predictor (IEEE 754 byte planes)
                out_bytes = bytearray(len(raw))
                stride = cols * 4
                for r in range(rows):
                    row_start = r * stride
                    if row_start + stride > len(raw):
                        break
                    row = bytearray(raw[row_start : row_start + stride])
                    for i in range(1, stride):
                        row[i] = (row[i] + row[i - 1]) & 0xFF
                    # Re-interleave 4 byte planes (big-endian plane order in TIFF spec)
                    for c in range(cols):
                        if self.endian == "<":
                            out_bytes[row_start + c * 4 + 3] = row[c]
                            out_bytes[row_start + c * 4 + 2] = row[cols + c]
                            out_bytes[row_start + c * 4 + 1] = row[2 * cols + c]
                            out_bytes[row_start + c * 4 + 0] = row[3 * cols + c]
                        else:
                            out_bytes[row_start + c * 4 + 0] = row[c]
                            out_bytes[row_start + c * 4 + 1] = row[cols + c]
                            out_bytes[row_start + c * 4 + 2] = row[2 * cols + c]
                            out_bytes[row_start + c * 4 + 3] = row[3 * cols + c]
                raw = bytes(out_bytes)
            arr = array.array("f")
            arr.frombytes(raw)
            if (sys.byteorder == "little") != (self.endian == "<"):
                arr.byteswap()
        elif self.bits == 16 and self.sample_format in (1, 2):
            arr = array.array("h" if self.sample_format == 2 else "H")
            arr.frombytes(raw)
            if (sys.byteorder == "little") != (self.endian == "<"):
                arr.byteswap()
            if self.predictor == 2:
                for r in range(rows):
                    base = r * cols
                    for c in range(1, cols):
                        if base + c < len(arr):
                            arr[base + c] = arr[base + c] + arr[base + c - 1]
        else:
            raise ValueError(f"Unsupported sample format bits={self.bits} sample_format={self.sample_format}")

        self._cache[block_idx] = arr
        self._cache_order.append(block_idx)
        if len(self._cache_order) > self._cache_max:
            old = self._cache_order.pop(0)
            self._cache.pop(old, None)
        return arr

    def _pixel(self, col: int, row: int) -> Optional[float]:
        col = max(0, min(self.width - 1, col))
        row = max(0, min(self.height - 1, row))
        bx = col // self.block_w
        by = row // self.block_h
        bidx = by * self.blocks_x + bx
        if bidx < 0 or bidx >= len(self.offsets):
            return None
        arr = self._decode_block(bidx)
        local_idx = (row - by * self.block_h) * self.block_w + (col - bx * self.block_w)
        if local_idx >= len(arr):
            return None
        v = float(arr[local_idx])
        if not math.isfinite(v):
            return None
        if self.nodata is not None and abs(v - self.nodata) < 1e-4:
            return None
        return v

    def sample(self, lon: float, lat: float) -> Optional[float]:
        if lon < self.min_lon or lon > self.max_lon or lat < self.min_lat or lat > self.max_lat:
            return None
        fx = (lon - self.origin_lon) / self.sx - 0.5
        fy = (self.origin_lat - lat) / self.sy - 0.5
        x0 = int(math.floor(fx))
        y0 = int(math.floor(fy))
        tx = fx - x0
        ty = fy - y0
        h00 = self._pixel(x0, y0)
        h10 = self._pixel(x0 + 1, y0)
        h01 = self._pixel(x0, y0 + 1)
        h11 = self._pixel(x0 + 1, y0 + 1)
        vals = [h for h in (h00, h10, h01, h11) if h is not None]
        if not vals:
            return None
        if len(vals) < 4:
            return sum(vals) / len(vals)
        top = h00 * (1.0 - tx) + h10 * tx  # type: ignore[operator]
        bot = h01 * (1.0 - tx) + h11 * tx  # type: ignore[operator]
        return top * (1.0 - ty) + bot * ty


# ─────────────────────────── Copernicus GLO-30 Downloader ───────────────────────────

def download_copernicus_tiles(bbox: Tuple[float, float, float, float], cache_dir: Path) -> List[Path]:
    min_lon, min_lat, max_lon, max_lat = bbox
    cache_dir.mkdir(parents=True, exist_ok=True)
    paths: List[Path] = []
    lat0, lat1 = int(math.floor(min_lat)), int(math.floor(max_lat))
    lon0, lon1 = int(math.floor(min_lon)), int(math.floor(max_lon))
    for lat in range(lat0, lat1 + 1):
        for lon in range(lon0, lon1 + 1):
            ns = "N" if lat >= 0 else "S"
            ew = "E" if lon >= 0 else "W"
            stem = f"Copernicus_DSM_COG_10_{ns}{abs(lat):02d}_00_{ew}{abs(lon):03d}_00_DEM"
            url = f"https://copernicus-dem-30m.s3.amazonaws.com/{stem}/{stem}.tif"
            local = cache_dir / f"{stem}.tif"
            if local.exists() and local.stat().st_size > 1024:
                print(f"[copernicus] 캐시 사용: {local.name}")
                paths.append(local)
                continue
            print(f"[copernicus] 다운로드 중: {url}")
            tmp = local.with_suffix(".tif.part")
            backoffs = (2, 5, 10)
            for attempt in range(len(backoffs) + 1):
                try:
                    req = urllib.request.Request(url, headers={"User-Agent": "ForeScape-DEM-Builder/1.0"})
                    with urllib.request.urlopen(req, timeout=60) as resp, open(tmp, "wb") as out:
                        while True:
                            chunk = resp.read(1024 * 256)
                            if not chunk:
                                break
                            out.write(chunk)
                    tmp.replace(local)
                    paths.append(local)
                    break
                except urllib.error.HTTPError as e:
                    tmp.unlink(missing_ok=True)
                    if e.code == 404:
                        print(f"[copernicus] 해상(타일 없음 404): {stem} — 건너뜀")
                        break
                    if attempt < len(backoffs) and e.code >= 500:
                        wait = backoffs[attempt]
                        print(f"[copernicus] HTTP {e.code} 재시도 ({attempt + 1}/{len(backoffs)}, {wait}s 대기): {stem}")
                        time.sleep(wait)
                        continue
                    raise
                except (urllib.error.URLError, TimeoutError, OSError) as e:
                    tmp.unlink(missing_ok=True)
                    if attempt < len(backoffs):
                        wait = backoffs[attempt]
                        print(f"[copernicus] 네트워크 오류 재시도 ({attempt + 1}/{len(backoffs)}, {wait}s 대기): {stem} ({e})")
                        time.sleep(wait)
                        continue
                    raise
    return paths


# ─────────────────────────── Demo Synthetic Seoul Terrain ───────────────────────────

def sample_seoul_demo_height(lon: float, lat: float) -> float:
    """서울 남산·북한산·관악산·한강 데모 지형(오프라인 검증용)."""
    peaks = [
        (126.9882, 37.5512, 262.0, 0.014),  # 남산
        (126.9780, 37.6584, 836.0, 0.035),  # 북한산
        (126.9640, 37.4453, 632.0, 0.032),  # 관악산
        (126.9570, 37.5850, 338.0, 0.015),  # 인왕산
        (126.9760, 37.5900, 342.0, 0.015),  # 북악산
    ]
    h = 22.0
    for plon, plat, ph, sigma in peaks:
        d2 = ((lon - plon) * 0.8) ** 2 + (lat - plat) ** 2
        h += ph * math.exp(-d2 / (2.0 * sigma * sigma))
    # 한강 골짜기 근사 (위도 37.52 부근)
    river_lat = 37.523 + 0.008 * math.sin((lon - 126.95) * 28.0)
    river_d = abs(lat - river_lat)
    if river_d < 0.007:
        t = river_d / 0.007
        h *= t * t * (3.0 - 2.0 * t)
    return max(0.0, h)


# ─────────────────────────── Manifest Merge ───────────────────────────

def merge_manifest(
    manifest_path: Path,
    layer_entry: Dict[str, object],
) -> None:
    existing_layers: List[Dict[str, object]] = []
    if manifest_path.exists():
        try:
            old = json.loads(manifest_path.read_text(encoding="utf-8"))
            if isinstance(old.get("layers"), list):
                existing_layers = [l for l in old["layers"] if isinstance(l, dict) and l.get("id") != layer_entry["id"]]
        except Exception:
            existing_layers = []

    existing_layers.append(layer_entry)
    manifest = {
        "schemaVersion": 1,
        "updatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "layers": existing_layers,
    }
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


# ─────────────────────────── Main Build Pipeline ───────────────────────────

def parse_bbox(raw: str) -> Tuple[float, float, float, float]:
    parts = [float(p.strip()) for p in raw.split(",")]
    if len(parts) != 4:
        raise ValueError("bbox must be 'minLon,minLat,maxLon,maxLat'")
    return parts[0], parts[1], parts[2], parts[3]


_WORKER_SAMPLERS: List[GeoTiffSampler] = []
_WORKER_DEMO = False
_WORKER_PNG_FILTER = "up"
_WORKER_QUANTIZE_STEP = 4


def _init_dem_worker(
    tif_path_strs: List[str],
    is_demo: bool,
    png_filter: str,
    quantize_step: int,
) -> None:
    global _WORKER_SAMPLERS, _WORKER_DEMO, _WORKER_PNG_FILTER, _WORKER_QUANTIZE_STEP
    _WORKER_DEMO = is_demo
    _WORKER_PNG_FILTER = png_filter
    _WORKER_QUANTIZE_STEP = quantize_step
    _WORKER_SAMPLERS = [] if is_demo else [GeoTiffSampler(Path(p)) for p in tif_path_strs]


def _render_dem_tile(coord: Tuple[int, int, int]) -> Tuple[Tuple[int, int, int], bytes]:
    z, tx, ty = coord
    n = float(1 << z)
    inv_n_ts = 1.0 / (n * TILE_SIZE)
    lons = [(((tx * TILE_SIZE + px + 0.5) * inv_n_ts) * 360.0 - 180.0) for px in range(TILE_SIZE)]
    lats = [
        math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * (ty * TILE_SIZE + py + 0.5) * inv_n_ts))))
        for py in range(TILE_SIZE)
    ]
    heights = [0.0] * (TILE_SIZE * TILE_SIZE)
    idx = 0
    if _WORKER_DEMO:
        for lat in lats:
            for lon in lons:
                heights[idx] = sample_seoul_demo_height(lon, lat)
                idx += 1
    else:
        tw, ts, te, tn = tile_bbox_lonlat(z, tx, ty)
        active = [
            s for s in _WORKER_SAMPLERS
            if te >= s.min_lon and tw <= s.max_lon and tn >= s.min_lat and ts <= s.max_lat
        ]
        if active:
            for lat in lats:
                for lon in lons:
                    val = 0.0
                    for s in active:
                        v = s.sample(lon, lat)
                        if v is not None:
                            val = v
                            break
                    heights[idx] = val
                    idx += 1
    return coord, encode_terrarium_png(
        heights,
        png_filter=_WORKER_PNG_FILTER,
        quantize_step=_WORKER_QUANTIZE_STEP,
    )


def tile_bbox_lonlat(z: int, tx: int, ty: int) -> Tuple[float, float, float, float]:
    west, north = tile_pixel_to_lonlat(z, tx, ty, 0.0, 0.0)
    east, south = tile_pixel_to_lonlat(z, tx, ty, float(TILE_SIZE), float(TILE_SIZE))
    return west, south, east, north


def main() -> int:
    parser = argparse.ArgumentParser(description="ForeScape 한국 DEM → Terrarium PNG PMTiles v3 빌더")
    src_group = parser.add_mutually_exclusive_group(required=True)
    src_group.add_argument("--demo", action="store_true", help="서울 남산·북한산 합성 데모 지형 생성 (오프라인)")
    src_group.add_argument("--copernicus", action="store_true", help="AWS Copernicus GLO-30 30m DEM 자동 다운로드 후 빌드")
    src_group.add_argument("--geotiff", nargs="+", help="로컬 EPSG:4326 GeoTIFF 파일 경로(복수 가능)")

    parser.add_argument("--region", choices=sorted(REGION_PRESETS.keys()), default=None, help="권역 프리셋")
    parser.add_argument("--bbox", type=str, default=None, help="사용자 지정 bbox: minLon,minLat,maxLon,maxLat")
    parser.add_argument("--min-zoom", type=int, default=12, help="최소 줌 레벨 (기본 12)")
    parser.add_argument("--max-zoom", type=int, default=13, help="최대 줌 레벨 (기본 13)")
    parser.add_argument("--out", type=str, default="dist/web/geo", help="출력 디렉토리 (기본 dist/web/geo)")
    parser.add_argument("--filename", type=str, default="kr_dem_v1.pmtiles", help="출력 PMTiles 파일명")
    parser.add_argument("--layer-id", type=str, default="kr-dem", help="manifest.json 레이어 ID")
    parser.add_argument("--cache-dir", type=str, default=".cache/copernicus-dem", help="Copernicus GeoTIFF 캐시 경로")
    parser.add_argument("--priority", type=int, default=100, help="manifest.json 레이어 우선순위 (기본 100)")
    parser.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 4) - 1), help="병렬 타일 인코딩 워커 수")
    parser.add_argument("--png-filter", choices=("up", "sub", "none"), default="up", help="PNG 행 필터 (기본 up)")
    parser.add_argument("--quantize-step", type=int, default=4, help="1m당 양자화 단계 수 (0=무손실, 4=0.25m 기본, 1=1m)")
    args = parser.parse_args()

    samplers: List[GeoTiffSampler] = []
    tif_paths: List[Path] = []
    try:
        if args.demo:
            bbox = parse_bbox(args.bbox) if args.bbox else REGION_PRESETS[args.region or "seoul-demo"]
            source_desc = "ForeScape Seoul Synthetic Demo DEM"
        elif args.copernicus:
            bbox = parse_bbox(args.bbox) if args.bbox else REGION_PRESETS[args.region or "seoul"]
            tif_paths = download_copernicus_tiles(bbox, Path(args.cache_dir))
            if not tif_paths:
                print("[build-kr-dem] 다운로드된 Copernicus GeoTIFF가 없습니다.", file=sys.stderr)
                return 1
            samplers = [GeoTiffSampler(p) for p in tif_paths]
            source_desc = "Copernicus DEM GLO-30 (30m Float32)"
        else:
            tif_paths = [Path(p) for p in args.geotiff]
            samplers = [GeoTiffSampler(p) for p in tif_paths]
            if args.bbox:
                bbox = parse_bbox(args.bbox)
            elif args.region:
                bbox = REGION_PRESETS[args.region]
            else:
                bbox = (
                    min(s.min_lon for s in samplers),
                    min(s.min_lat for s in samplers),
                    max(s.max_lon for s in samplers),
                    max(s.max_lat for s in samplers),
                )
            source_desc = f"Local GeoTIFF ({len(samplers)} files)"

        tif_bounds = [(s.min_lon, s.min_lat, s.max_lon, s.max_lat) for s in samplers]
        for s in samplers:
            s.close()
        samplers = []

        jobs: List[Tuple[int, int, int]] = []
        skipped_sea = 0
        for z in range(args.min_zoom, args.max_zoom + 1):
            for tx, ty in tiles_for_bbox(bbox, z):
                if not args.demo:
                    tw, ts, te, tn = tile_bbox_lonlat(z, tx, ty)
                    if not any(te >= b[0] and tw <= b[2] and tn >= b[1] and ts <= b[3] for b in tif_bounds):
                        skipped_sea += 1
                        continue
                jobs.append((z, tx, ty))

        total_tiles = len(jobs)
        print(
            f"[build-kr-dem] 소스={source_desc}, bbox={list(bbox)}, z={args.min_zoom}..{args.max_zoom}, "
            f"대상 타일={total_tiles}장 (해상 제외 {skipped_sea}장), 워커={args.workers}, "
            f"filter={args.png_filter}, quantize={args.quantize_step}"
        )

        tiles: Dict[Tuple[int, int, int], bytes] = {}
        done = 0
        workers = max(1, min(args.workers, total_tiles or 1))
        if workers > 1:
            try:
                with concurrent.futures.ProcessPoolExecutor(
                    max_workers=workers,
                    initializer=_init_dem_worker,
                    initargs=([str(p) for p in tif_paths], args.demo, args.png_filter, args.quantize_step),
                ) as pool:
                    for k, png_bytes in pool.map(_render_dem_tile, jobs, chunksize=4):
                        tiles[k] = png_bytes
                        done += 1
                        if done == total_tiles or done % 50 == 0:
                            print(f"[build-kr-dem] 타일 인코딩 {done}/{total_tiles} ({done * 100 // max(1, total_tiles)}%)")
            except PermissionError:
                print("[build-kr-dem] 멀티프로세스 권한 제한 감지 — 단일 프로세스로 전환합니다.")
                workers = 1
        if workers <= 1:
            _init_dem_worker([str(p) for p in tif_paths], args.demo, args.png_filter, args.quantize_step)
            for coord in jobs:
                k, png_bytes = _render_dem_tile(coord)
                tiles[k] = png_bytes
                done += 1
                if done == total_tiles or done % 25 == 0:
                    print(f"[build-kr-dem] 타일 인코딩 {done}/{total_tiles} ({done * 100 // max(1, total_tiles)}%)")

        out_dir = Path(args.out)
        pmtiles_path = out_dir / args.filename
        write_pmtiles_v3(
            pmtiles_path,
            tiles,
            bbox,
            args.min_zoom,
            args.max_zoom,
            metadata={
                "name": args.layer_id,
                "format": "png",
                "encoding": "terrarium",
                "attribution": source_desc,
            },
        )

        import re as _re
        _vm = _re.search(r"_(v\d+)\.pmtiles$", args.filename)
        _version = _vm.group(1) if _vm else "v1"
        manifest_path = out_dir / "manifest.json"
        merge_manifest(
            manifest_path,
            {
                "id": args.layer_id,
                "kind": "dem",
                "url": f"./{args.filename}",
                "bbox": [round(v, 5) for v in bbox],
                "minZoom": args.min_zoom,
                "maxZoom": args.max_zoom,
                "version": _version,
                "priority": args.priority,
            },
        )
        size_kb = pmtiles_path.stat().st_size / 1024.0
        print(f"[build-kr-dem] 완료:")
        print(f"  - PMTiles:  {pmtiles_path} ({size_kb:.1f} KB)")
        print(f"  - Manifest: {manifest_path}")
        return 0
    finally:
        for s in samplers:
            s.close()


if __name__ == "__main__":
    raise SystemExit(main())
