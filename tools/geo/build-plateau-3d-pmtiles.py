#!/usr/bin/env python3
"""
build-plateau-3d-pmtiles.py — 일본 국토교통성 Project PLATEAU CityGML → ForeScape 3D 건물 타일(P3D1) PMTiles v3 빌더

핵심 설계:
  1) 텍스처·사진·색상 매핑 완전 제거 (<app:Appearance> 무시) — 순수 기하 + ForeScape 셰이더 속성
     (position, normal, groundPos, wallCoords, styleId)만 생성해 기존 OSM 건물·구름·대기와 위화감 없이 융합합니다.
  2) 스마트 건물 선별(--select-mode smart, 기본값):
     - 경기장·초고층·랜드마크(높이 ≥ 60m, 경기장/역사/공공시설 용도 등)
     - 일반 건물 크기라도 상자 형태가 아닌 건물(곡면·경사·다단 지붕, 경사 외벽, 복잡한 비직사각형 평면)
     - 외관 장식(bldg:BuildingInstallation: 발코니·처마·외부계단·간판·안테나)이 있는 건물
     만 선별해 추리고, 평범한 일반 상자 건물은 기존 초경량 OSM/MVT 파이프라인에 맡깁니다.
  3) 폴리곤 단순화 + 외관 장식 깔끔 부착:
     - 주된 골격(WallSurface/RoofSurface)은 LOD별 정점 격자 병합(welding)과 극소 삼각형 정리로 경량화합니다.
     - 외관 장식(BuildingInstallation)은 별도 허용치·삼각형 예산으로 정리하고 wallCoords=(-1,-1,0,0)로 표시해
       야간 가짜 창문이 장식에 그려지지 않으며 본체 재질 톤에 자연스럽게 어울립니다.
  4) 거리 계층별 PMTiles v3 출력:
     - LOD2 (z=15, 클라이언트 200 m ~ 1 km 구간 + LOD3 미지원 구역 자동 폴백): kind = "bldg3d-lod2"
     - LOD3 (z=16, 클라이언트 0 ~ 200 m 초근거리 구간): kind = "bldg3d-lod3"

사용 예시:
  # 1) 내장 자가 검증 (합성 도쿄돔 + 일반 상자 건물 + 간판/발코니 건물 + 다단 타워)
  python3 tools/geo/build-plateau-3d-pmtiles.py --self-test

  # 2) 실제 PLATEAU CityGML(.gml / 디렉토리 / .zip) 변환
  python3 tools/geo/build-plateau-3d-pmtiles.py \
      --input ~/Downloads/13105_bunkyo-ku_pref_2023_citygml_1_op.zip \
      --out dist/r2-geo \
      --prefix jp_tokyo_bunkyo \
      --layer-prefix jp-tokyo-bunkyo
"""
from __future__ import annotations

import argparse
import concurrent.futures
import gzip
import importlib.util
import io
import json
import math
import struct
import sys
import tempfile
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, Iterable, Iterator, List, Optional, Sequence, Tuple

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("demb", HERE / "build-kr-dem-pmtiles.py")
assert _spec is not None and _spec.loader is not None
demb = importlib.util.module_from_spec(_spec)
sys.modules["demb"] = demb
_spec.loader.exec_module(demb)

P3D1_MAGIC = b"P3D1"
P3D1_VERSION = 1

LOD2_ZOOM = 15
LOD3_ZOOM = 16
SKIRT_DEPTH_M = 19.2
WINDOW_CELL_M = 3.2

SURFACE_WALL = 0
SURFACE_ROOF = 1
SURFACE_GROUND = 2
SURFACE_ORNAMENT = 3

# building flags (bits 2..4 of styleAndFlags; bits 0..1 are styleId 0..3)
FLAG_HAS_ORNAMENTS = 1 << 2
FLAG_IS_NON_BOX = 1 << 3
FLAG_IS_LANDMARK = 1 << 4

# PLATEAU bldg:usage 코드 → (ForeScape styleId, is_landmark_usage)
# styleId: 0=주거/아파트, 1=오피스/타워, 2=상업/벽돌/공공/경기장, 3=산업/창고
USAGE_STYLE_MAP: Dict[str, Tuple[int, bool]] = {
    "401": (1, False),  # 業務施設 (오피스)
    "402": (2, False),  # 商業施設 (상업)
    "403": (2, False),  # 宿泊施設 (숙박/호텔)
    "404": (2, False),  # 商業系複合施設
    "411": (0, False),  # 住宅
    "412": (0, False),  # 共同住宅
    "413": (0, False),  # 店舗等併用住宅
    "414": (0, False),  # 店舗等併用共同住宅
    "415": (0, False),  # 作業所併用住宅
    "421": (2, True),   # 官公庁施設 (관공서)
    "422": (2, True),   # 文教厚生施設 (경기장·박물관·문화·학교 등)
    "431": (1, True),   # 運輸倉庫施設 (역사·터미널·창고)
    "441": (3, False),  # 工場
    "451": (3, False),  # 農林漁業用施設
    "452": (3, False),  # 供給処理施設
    "453": (2, True),   # 防衛施設
    "454": (2, True),   # その他 (타워·특수시설 포함)
    "461": (3, False),  # 不明
}


def _local(tag: str) -> str:
    idx = tag.rfind("}")
    return tag[idx + 1 :] if idx >= 0 else tag


def _fnv1a_32(text: str) -> int:
    h = 0x811C9DC5
    for b in text.encode("utf-8"):
        h ^= b
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h


def _tile_center_lonlat(z: int, x: int, y: int) -> Tuple[float, float]:
    w, s, e, n = demb.tile_bbox_lonlat(z, x, y)
    return (w + e) * 0.5, (s + n) * 0.5


# ─────────────────────────── 3D Polygon Triangulation ───────────────────────────

Vec3 = Tuple[float, float, float]


def _parse_pos_list(text: str) -> List[Vec3]:
    vals = text.split()
    n = len(vals) // 3
    if n < 3:
        return []
    pts: List[Vec3] = []
    for i in range(n):
        try:
            a = float(vals[i * 3])
            b = float(vals[i * 3 + 1])
            c = float(vals[i * 3 + 2])
        except ValueError:
            continue
        if not (math.isfinite(a) and math.isfinite(b) and math.isfinite(c)):
            continue
        # PLATEAU CityGML 기본 좌표 순서는 (lat, lon, elev). 혹시 (lon, lat, elev)이면 자동 보정.
        if abs(a) > 90.0 and abs(b) <= 90.0:
            lat, lon, elev = b, a, c
        else:
            lat, lon, elev = a, b, c
        pts.append((lat, lon, elev))
    # 닫힌 끝점 제거
    if len(pts) >= 2:
        p0, p1 = pts[0], pts[-1]
        if abs(p0[0] - p1[0]) < 1e-10 and abs(p0[1] - p1[1]) < 1e-10 and abs(p0[2] - p1[2]) < 1e-4:
            pts.pop()
    return pts


def _newell_normal(pts: Sequence[Vec3]) -> Vec3:
    nx = ny = nz = 0.0
    n = len(pts)
    for i in range(n):
        x1, y1, z1 = pts[i]
        x2, y2, z2 = pts[(i + 1) % n]
        nx += (y1 - y2) * (z1 + z2)
        ny += (z1 - z2) * (x1 + x2)
        nz += (x1 - x2) * (y1 + y2)
    length = math.sqrt(nx * nx + ny * ny + nz * nz)
    if length < 1e-9:
        return (0.0, 1.0, 0.0)
    return (nx / length, ny / length, nz / length)


def _point_in_tri_2d(
    px: float, py: float,
    ax: float, ay: float, bx: float, by: float, cx: float, cy: float,
) -> bool:
    c1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax)
    c2 = (cx - bx) * (py - by) - (cy - by) * (px - bx)
    c3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx)
    return (c1 >= -1e-7 and c2 >= -1e-7 and c3 >= -1e-7) or (c1 <= 1e-7 and c2 <= 1e-7 and c3 <= 1e-7)


def _triangulate_polygon_3d(pts: Sequence[Vec3]) -> List[Tuple[Vec3, Vec3, Vec3]]:
    """3D 평면 다각형(오목 포함)을 주축 평면 투영 + Ear-clipping으로 삼각분할합니다."""
    n = len(pts)
    if n < 3:
        return []
    if n == 3:
        return [(pts[0], pts[1], pts[2])]

    nx, ny, nz = _newell_normal(pts)
    ax, ay, az = abs(nx), abs(ny), abs(nz)
    if ay >= ax and ay >= az:
        proj = [(p[0], p[2]) for p in pts]
    elif ax >= ay and ax >= az:
        proj = [(p[1], p[2]) for p in pts]
    else:
        proj = [(p[0], p[1]) for p in pts]

    # 중복 근접 정점 정리
    clean_idx: List[int] = []
    for i in range(n):
        if clean_idx:
            p0 = proj[clean_idx[-1]]
            p1 = proj[i]
            if (p1[0] - p0[0]) ** 2 + (p1[1] - p0[1]) ** 2 < 1e-10:
                continue
        clean_idx.append(i)
    if len(clean_idx) >= 2:
        p0 = proj[clean_idx[0]]
        p1 = proj[clean_idx[-1]]
        if (p1[0] - p0[0]) ** 2 + (p1[1] - p0[1]) ** 2 < 1e-10:
            clean_idx.pop()
    m = len(clean_idx)
    if m < 3:
        return []
    if m == 3:
        return [(pts[clean_idx[0]], pts[clean_idx[1]], pts[clean_idx[2]])]

    area2 = 0.0
    for i in range(m):
        u0, v0 = proj[clean_idx[i]]
        u1, v1 = proj[clean_idx[(i + 1) % m]]
        area2 += u0 * v1 - u1 * v0
    if abs(area2) < 1e-10:
        return []

    ccw = area2 > 0.0
    work = list(clean_idx) if ccw else list(reversed(clean_idx))
    tris: List[Tuple[Vec3, Vec3, Vec3]] = []
    guard = m * m
    while len(work) > 3 and guard > 0:
        guard -= 1
        clipped = False
        k_len = len(work)
        for k in range(k_len):
            i_prev = work[(k - 1) % k_len]
            i_cur = work[k]
            i_next = work[(k + 1) % k_len]
            a2d, b2d, c2d = proj[i_prev], proj[i_cur], proj[i_next]
            cross = (b2d[0] - a2d[0]) * (c2d[1] - a2d[1]) - (b2d[1] - a2d[1]) * (c2d[0] - a2d[0])
            if cross <= 1e-9:
                continue
            inside = False
            for t in work:
                if t == i_prev or t == i_cur or t == i_next:
                    continue
                tp = proj[t]
                if _point_in_tri_2d(tp[0], tp[1], a2d[0], a2d[1], b2d[0], b2d[1], c2d[0], c2d[1]):
                    inside = True
                    break
            if inside:
                continue
            if ccw:
                tris.append((pts[i_prev], pts[i_cur], pts[i_next]))
            else:
                tris.append((pts[i_prev], pts[i_next], pts[i_cur]))
            work.pop(k)
            clipped = True
            break
        if not clipped:
            # 비단순/자기교차 폴리곤 안전 팬 폴백
            v0 = work[0]
            for k in range(1, len(work) - 1):
                if ccw:
                    tris.append((pts[v0], pts[work[k]], pts[work[k + 1]]))
                else:
                    tris.append((pts[v0], pts[work[k + 1]], pts[work[k]]))
            work.clear()
            break
    if len(work) == 3:
        if ccw:
            tris.append((pts[work[0]], pts[work[1]], pts[work[2]]))
        else:
            tris.append((pts[work[0]], pts[work[2]], pts[work[1]]))
    return tris


# ─────────────────────────── 2D Convex Hull & Footprint ───────────────────────────

def _convex_hull_2d(pts: Sequence[Tuple[float, float]]) -> List[Tuple[float, float]]:
    uniq = sorted(set((round(x, 3), round(z, 3)) for x, z in pts))
    if len(uniq) <= 2:
        return uniq

    def cross(o: Tuple[float, float], a: Tuple[float, float], b: Tuple[float, float]) -> float:
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower: List[Tuple[float, float]] = []
    for p in uniq:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)

    upper: List[Tuple[float, float]] = []
    for p in reversed(uniq):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)

    return lower[:-1] + upper[:-1]


def _simplify_ring_2d(ring: Sequence[Tuple[float, float]], eps_m: float = 0.6, max_pts: int = 24) -> List[Tuple[float, float]]:
    """닫힌 2D 링에서 근접·일직선 정점을 정리해 컴팩트한 발자국 링을 만듭니다."""
    pts = list(ring)
    if len(pts) <= 3:
        return pts
    out: List[Tuple[float, float]] = []
    for p in pts:
        if not out or math.hypot(p[0] - out[-1][0], p[1] - out[-1][1]) >= eps_m:
            out.append(p)
    if len(out) >= 2 and math.hypot(out[0][0] - out[-1][0], out[0][1] - out[-1][1]) < eps_m:
        out.pop()
    if len(out) <= 3:
        return out

    # 공선 점 제거
    pruned: List[Tuple[float, float]] = []
    m = len(out)
    for i in range(m):
        a = out[(i - 1) % m]
        b = out[i]
        c = out[(i + 1) % m]
        dx1, dz1 = b[0] - a[0], b[1] - a[1]
        dx2, dz2 = c[0] - b[0], c[1] - b[1]
        l1 = math.hypot(dx1, dz1)
        l2 = math.hypot(dx2, dz2)
        if l1 < 1e-4 or l2 < 1e-4:
            continue
        dot = (dx1 * dx2 + dz1 * dz2) / (l1 * l2)
        if dot > 0.996:  # ~5도 이내 일직선
            continue
        pruned.append(b)
    if len(pruned) >= 3:
        out = pruned
    if len(out) > max_pts:
        step = len(out) / float(max_pts)
        out = [out[int(i * step)] for i in range(max_pts)]
    return out


def _signed_area_2d(ring: Sequence[Tuple[float, float]]) -> float:
    a = 0.0
    n = len(ring)
    for i in range(n):
        x0, z0 = ring[i]
        x1, z1 = ring[(i + 1) % n]
        a += x0 * z1 - x1 * z0
    return a * 0.5


# ─────────────────────────── Parsed CityGML Building ───────────────────────────

@dataclass
class RawPolygon:
    lod: int            # 2 or 3
    surface_type: int   # SURFACE_WALL / ROOF / GROUND / ORNAMENT
    ring_llh: List[Vec3]


@dataclass
class ParsedBuilding:
    gml_id: str
    usage_code: str
    measured_height: Optional[float]
    polygons: List[RawPolygon] = field(default_factory=list)


def _extract_polygons_from_node(node: ET.Element, lod: int, surface_type: int, out: List[RawPolygon]) -> None:
    """하위 gml:Polygon의 gml:exterior posList/pos만 추출합니다(텍스처·Appearance는 무시)."""
    for elem in node.iter():
        if _local(elem.tag) != "Polygon":
            continue
        # exterior ring만 사용
        for child in elem:
            if _local(child.tag) != "exterior":
                continue
            ring_pts: List[Vec3] = []
            for sub in child.iter():
                sname = _local(sub.tag)
                if sname == "posList" and sub.text:
                    ring_pts = _parse_pos_list(sub.text)
                    break
                elif sname == "pos" and sub.text:
                    parts = sub.text.split()
                    if len(parts) >= 3:
                        try:
                            a, b, c = float(parts[0]), float(parts[1]), float(parts[2])
                            if abs(a) > 90.0 and abs(b) <= 90.0:
                                ring_pts.append((b, a, c))
                            else:
                                ring_pts.append((a, b, c))
                        except ValueError:
                            pass
            if len(ring_pts) >= 3:
                out.append(RawPolygon(lod=lod, surface_type=surface_type, ring_llh=ring_pts))


def _walk_building_geometry(
    elem: ET.Element,
    cur_lod: int,
    cur_surface: int,
    out: List[RawPolygon],
) -> None:
    """CityGML Building 트리를 재귀 순회하며 LOD(2/3)와 시맨틱 면 종류(벽·지붕·지면·외관장식)를 태깅합니다."""
    lname = _local(elem.tag)

    # Appearance / 텍스처 / 내부 공간은 완전히 무시
    if lname in ("Appearance", "appearance", "InteriorRoom", "interiorRoom", "lod0FootPrint", "lod0RoofEdge", "lod1Solid", "lod1MultiSurface"):
        return

    next_lod = cur_lod
    next_surface = cur_surface

    if lname in ("lod2Solid", "lod2MultiSurface", "lod2Geometry"):
        next_lod = 2
    elif lname in ("lod3Solid", "lod3MultiSurface", "lod3Geometry"):
        next_lod = 3
    elif lname == "WallSurface":
        next_surface = SURFACE_WALL
    elif lname in ("RoofSurface", "OuterCeilingSurface", "ClosureSurface"):
        next_surface = SURFACE_ROOF
    elif lname in ("GroundSurface", "OuterFloorSurface"):
        next_surface = SURFACE_GROUND
    elif lname in ("BuildingInstallation", "outerBuildingInstallation"):
        next_surface = SURFACE_ORNAMENT
    elif lname in ("Window", "Door"):
        # LOD3 창/문 개구부는 외벽과 구분되는 장식 트림(가짜 야간창 오버레이 방지)으로 처리
        next_surface = SURFACE_ORNAMENT

    if lname == "Polygon":
        if next_lod in (2, 3):
            _extract_polygons_from_node(elem, next_lod, next_surface, out)
        return

    for child in elem:
        _walk_building_geometry(child, next_lod, next_surface, out)


def iter_citygml_buildings(stream: io.BufferedIOBase, source_label: str) -> Iterator[ParsedBuilding]:
    """CityGML XML 스트림에서 <bldg:Building> 단위로 스트리밍 파싱합니다."""
    context = ET.iterparse(stream, events=("end",))
    idx = 0
    for _, elem in context:
        if _local(elem.tag) != "Building":
            continue
        idx += 1
        gml_id = ""
        for k, v in elem.attrib.items():
            if _local(k) == "id":
                gml_id = v
                break
        if not gml_id:
            gml_id = f"{source_label}#{idx}"

        usage_code = ""
        measured_h: Optional[float] = None
        for child in elem:
            cname = _local(child.tag)
            if cname == "usage" and child.text:
                usage_code = child.text.strip()
            elif cname == "measuredHeight" and child.text:
                try:
                    v = float(child.text.strip())
                    if math.isfinite(v) and v > 0:
                        measured_h = v
                except ValueError:
                    pass

        polys: List[RawPolygon] = []
        _walk_building_geometry(elem, 0, SURFACE_WALL, polys)
        elem.clear()
        if polys:
            yield ParsedBuilding(
                gml_id=gml_id,
                usage_code=usage_code,
                measured_height=measured_h,
                polygons=polys,
            )


PLATEAU_API_BASE = "https://api.plateauview.mlit.go.jp/datacatalog/citygml"


def fetch_plateau_api_gmls(
    condition: str,
    cache_dir: Path,
    min_lod: int = 2,
    max_files: Optional[int] = None,
    workers: int = 6,
    dry_run: bool = False,
) -> Tuple[List[str], Dict[str, object]]:
    """PLATEAU 공식 CityGML API로 건물(bldg) .gml 파일 목록을 조회하고 LOD>=min_lod 메시만 병렬 다운로드합니다."""
    encoded_cond = urllib.parse.quote(condition.strip(), safe=":,/")
    url = f"{PLATEAU_API_BASE}/{encoded_cond}?types=bldg"
    req = urllib.request.Request(url, headers={"User-Agent": "ForeScape-PLATEAU-Builder/1.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read().decode("utf-8"))

    if isinstance(data, dict) and isinstance(data.get("cities"), list):
        cities = data["cities"]
    elif isinstance(data, dict) and isinstance(data.get("files"), dict):
        cities = [data]
    elif isinstance(data, list):
        cities = data
    else:
        cities = []

    candidates: List[Dict[str, object]] = []
    total_meshes = 0
    lod_counts: Dict[int, int] = {}
    total_bldg_lod2 = 0
    total_bldg_lod3 = 0
    city_labels: List[str] = []

    for city in cities:
        if not isinstance(city, dict):
            continue
        ccode = str(city.get("cityCode") or "unknown")
        cname = str(city.get("cityName") or ccode)
        year = str(city.get("year") or "latest")
        city_labels.append(f"{cname}({ccode}, {year})")
        files_map = city.get("files") or {}
        bldg_list = files_map.get("bldg") if isinstance(files_map, dict) else None
        if not isinstance(bldg_list, list):
            continue
        for item in bldg_list:
            if not isinstance(item, dict) or not item.get("url"):
                continue
            total_meshes += 1
            ml = int(item.get("maxLod") or 0)
            lod_counts[ml] = lod_counts.get(ml, 0) + 1
            if isinstance(item.get("lod2"), int):
                total_bldg_lod2 += item["lod2"]
            if isinstance(item.get("lod3"), int):
                total_bldg_lod3 += item["lod3"]
            if ml >= min_lod:
                candidates.append({
                    "cityCode": ccode,
                    "year": year,
                    "code": str(item.get("code") or ""),
                    "maxLod": ml,
                    "url": str(item["url"]),
                    "fileSize": int(item.get("fileSize") or 0),
                    "lod2": item.get("lod2"),
                    "lod3": item.get("lod3"),
                })

    # LOD3 포함 메시를 우선 배치
    candidates.sort(key=lambda x: (-int(x["maxLod"]), str(x["code"])))  # type: ignore[arg-type]
    if max_files is not None and max_files > 0:
        candidates = candidates[:max_files]

    dl_bytes = sum(int(c["fileSize"]) for c in candidates)
    summary: Dict[str, object] = {
        "cities": city_labels,
        "total_meshes": total_meshes,
        "selected_meshes": len(candidates),
        "lod_counts": lod_counts,
        "lod2_features": total_bldg_lod2,
        "lod3_features": total_bldg_lod3,
        "download_mb": round(dl_bytes / (1024 * 1024), 2),
    }
    print(
        f"[plateau-api] {', '.join(city_labels) or condition}: "
        f"전체 bldg 메시={total_meshes}개 (maxLod 분포={lod_counts}), "
        f"LOD>={min_lod} 선별={len(candidates)}개 (약 {summary['download_mb']} MB, "
        f"LOD2={total_bldg_lod2}채 / LOD3={total_bldg_lod3}채)"
    )
    if dry_run or not candidates:
        return [], summary

    cache_dir.mkdir(parents=True, exist_ok=True)

    def _download_one(c: Dict[str, object]) -> str:
        sub = cache_dir / f"{c['cityCode']}_{c['year']}"
        sub.mkdir(parents=True, exist_ok=True)
        fname = Path(urllib.parse.urlparse(str(c["url"])).path).name or f"{c['code']}_bldg.gml"
        dst = sub / fname
        if dst.exists() and dst.stat().st_size > 256:
            return str(dst)
        tmp = dst.with_suffix(dst.suffix + ".part")
        r = urllib.request.Request(str(c["url"]), headers={"User-Agent": "ForeScape-PLATEAU-Builder/1.0"})
        with urllib.request.urlopen(r, timeout=60) as resp, open(tmp, "wb") as out_fp:
            while True:
                chunk = resp.read(256 * 1024)
                if not chunk:
                    break
                out_fp.write(chunk)
        tmp.replace(dst)
        return str(dst)

    local_paths: List[str] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        for idx, p in enumerate(pool.map(_download_one, candidates), 1):
            local_paths.append(p)
            if idx == len(candidates) or idx % 10 == 0:
                print(f"[plateau-api] 다운로드 {idx}/{len(candidates)} 완료")
    return local_paths, summary


def iter_input_buildings(inputs: Sequence[str]) -> Iterator[ParsedBuilding]:
    for raw in inputs:
        p = Path(raw)
        if not p.exists():
            raise FileNotFoundError(f"입력 경로를 찾을 수 없습니다: {p}")
        if p.is_dir():
            for gml in sorted(p.rglob("*.gml")):
                with open(gml, "rb") as fp:
                    yield from iter_citygml_buildings(fp, gml.name)
        elif p.suffix.lower() == ".zip":
            with zipfile.ZipFile(p, "r") as zf:
                gml_names = [n for n in sorted(zf.namelist()) if n.lower().endswith(".gml") and "/bldg/" in n.replace("\\", "/").lower()]
                if not gml_names:
                    gml_names = [n for n in sorted(zf.namelist()) if n.lower().endswith(".gml")]
                for name in gml_names:
                    with zf.open(name, "r") as fp:
                        yield from iter_citygml_buildings(fp, Path(name).name)
        else:
            with open(p, "rb") as fp:
                yield from iter_citygml_buildings(fp, p.name)


# ─────────────────────────── Mesh Simplification & Classification ───────────────────────────

@dataclass
class ProcessedTri:
    a: Vec3
    b: Vec3
    c: Vec3
    n: Vec3
    surface_type: int
    area: float
    # wall UV (u, v in meters; negative means non-windowed)
    ua: float = -1.0
    va: float = -1.0
    ub: float = -1.0
    vb: float = -1.0
    uc: float = -1.0
    vc: float = -1.0
    cols: int = 0
    rows: int = 0


@dataclass
class BakedBuilding:
    bld_hash: int
    center_lat: float
    center_lon: float
    # Building-local coordinates relative to (center_lat, center_lon), ground at y=0
    top_h: float
    bot_h: float
    style_id: int
    flags: int
    footprint_local: List[Tuple[float, float]]  # (eastM, southM) relative to building center
    tris: List[ProcessedTri]                    # (eastM, heightOffsetM, southM) relative to building center


def _quantize_v3(p: Vec3, grid: float) -> Tuple[int, int, int]:
    inv = 1.0 / grid
    return (int(round(p[0] * inv)), int(round(p[1] * inv)), int(round(p[2] * inv)))


def _tri_normal_and_area(a: Vec3, b: Vec3, c: Vec3) -> Tuple[Vec3, float]:
    ux, uy, uz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
    vx, vy, vz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
    nx = uy * vz - uz * vy
    ny = uz * vx - ux * vz
    nz = ux * vy - uy * vx
    mag = math.sqrt(nx * nx + ny * ny + nz * nz)
    if mag < 1e-8:
        return (0.0, 1.0, 0.0), 0.0
    return (nx / mag, ny / mag, nz / mag), 0.5 * mag


def _weld_and_filter_tris(
    raw_tris: Sequence[Tuple[Vec3, Vec3, Vec3, int]],
    weld_m: float,
    min_area_m2: float,
    max_tris: Optional[int] = None,
) -> List[ProcessedTri]:
    """정점 격자 용접(welding) + 퇴화·극소 삼각형 정리 + 중복 제거 + 선택적 예산 상한."""
    # 격자 셀별 평균 좌표 계산(계단 현상 최소화)
    cell_sum: Dict[Tuple[int, int, int], List[float]] = {}
    if weld_m > 1e-4:
        for a, b, c, _ in raw_tris:
            for p in (a, b, c):
                k = _quantize_v3(p, weld_m)
                acc = cell_sum.get(k)
                if acc is None:
                    cell_sum[k] = [p[0], p[1], p[2], 1.0]
                else:
                    acc[0] += p[0]
                    acc[1] += p[1]
                    acc[2] += p[2]
                    acc[3] += 1.0
        cell_pos: Dict[Tuple[int, int, int], Vec3] = {
            k: (v[0] / v[3], v[1] / v[3], v[2] / v[3]) for k, v in cell_sum.items()
        }
    else:
        cell_pos = {}

    seen_tris = set()
    out: List[ProcessedTri] = []
    for a, b, c, stype in raw_tris:
        if weld_m > 1e-4:
            ka = _quantize_v3(a, weld_m)
            kb = _quantize_v3(b, weld_m)
            kc = _quantize_v3(c, weld_m)
            if ka == kb or kb == kc or kc == ka:
                continue
            tri_key = tuple(sorted((ka, kb, kc)))
            if tri_key in seen_tris:
                continue
            seen_tris.add(tri_key)
            pa, pb, pc = cell_pos[ka], cell_pos[kb], cell_pos[kc]
        else:
            pa, pb, pc = a, b, c

        n, area = _tri_normal_and_area(pa, pb, pc)
        if area < min_area_m2:
            continue
        out.append(ProcessedTri(a=pa, b=pb, c=pc, n=n, surface_type=stype, area=area))

    if max_tris is not None and len(out) > max_tris:
        # 면적이 큰 주요 장식/면부터 유지
        out.sort(key=lambda t: t.area, reverse=True)
        out = out[:max_tris]
    return out


def _canon_plane(n: Vec3, p: Vec3) -> Tuple[Vec3, float]:
    """방향 부호에 무관한 정규 평면 법선과 원점 거리를 반환합니다."""
    nx, ny, nz = n
    if (nx < -1e-4) or (abs(nx) <= 1e-4 and ny < -1e-4) or (abs(nx) <= 1e-4 and abs(ny) <= 1e-4 and nz < -1e-4):
        nx, ny, nz = -nx, -ny, -nz
    d = nx * p[0] + ny * p[1] + nz * p[2]
    return (nx, ny, nz), d


def _proj_axis(n: Vec3) -> int:
    ax, ay, az = abs(n[0]), abs(n[1]), abs(n[2])
    if ay >= ax and ay >= az:
        return 1
    if ax >= ay and ax >= az:
        return 0
    return 2


def _proj_pt(p: Vec3, drop_axis: int) -> Tuple[float, float]:
    if drop_axis == 1:
        return (p[0], p[2])
    if drop_axis == 0:
        return (p[1], p[2])
    return (p[0], p[1])


def _strict_point_in_tri_2d(
    px: float, py: float,
    ax: float, ay: float, bx: float, by: float, cx: float, cy: float,
) -> bool:
    c1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax)
    c2 = (cx - bx) * (py - by) - (cy - by) * (px - bx)
    c3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx)
    eps = 1e-4
    return (c1 > eps and c2 > eps and c3 > eps) or (c1 < -eps and c2 < -eps and c3 < -eps)


def _tris_coplanar_overlap(a: ProcessedTri, b: ProcessedTri, plane_tol_m: float, cos_tol: float = 0.994) -> bool:
    """두 삼각형이 같은 평면상에서 실제로 겹치는지(단순 인접 변 공유 제외) 판정합니다."""
    dot = abs(a.n[0] * b.n[0] + a.n[1] * b.n[1] + a.n[2] * b.n[2])
    if dot < cos_tol:
        return False
    na, da = _canon_plane(a.n, a.a)
    nb, db = _canon_plane(b.n, b.a)
    if abs(da - db) > plane_tol_m:
        return False
    drop = _proj_axis(na)
    a0, a1, a2 = _proj_pt(a.a, drop), _proj_pt(a.b, drop), _proj_pt(a.c, drop)
    b0, b1, b2 = _proj_pt(b.a, drop), _proj_pt(b.b, drop), _proj_pt(b.c, drop)
    if (
        max(a0[0], a1[0], a2[0]) <= min(b0[0], b1[0], b2[0])
        or max(b0[0], b1[0], b2[0]) <= min(a0[0], a1[0], a2[0])
        or max(a0[1], a1[1], a2[1]) <= min(b0[1], b1[1], b2[1])
        or max(b0[1], b1[1], b2[1]) <= min(a0[1], a1[1], a2[1])
    ):
        return False
    acx, acy = (a0[0] + a1[0] + a2[0]) / 3.0, (a0[1] + a1[1] + a2[1]) / 3.0
    if _strict_point_in_tri_2d(acx, acy, b0[0], b0[1], b1[0], b1[1], b2[0], b2[1]):
        return True
    bcx, bcy = (b0[0] + b1[0] + b2[0]) / 3.0, (b0[1] + b1[1] + b2[1]) / 3.0
    if _strict_point_in_tri_2d(bcx, bcy, a0[0], a0[1], a1[0], a1[1], a2[0], a2[1]):
        return True
    for px, py in (a0, a1, a2):
        ix = px + (acx - px) * 0.15
        iy = py + (acy - py) * 0.15
        if _strict_point_in_tri_2d(ix, iy, b0[0], b0[1], b1[0], b1[1], b2[0], b2[1]):
            return True
    for px, py in (b0, b1, b2):
        ix = px + (bcx - px) * 0.15
        iy = py + (bcy - py) * 0.15
        if _strict_point_in_tri_2d(ix, iy, a0[0], a0[1], a1[0], a1[1], a2[0], a2[1]):
            return True
    return False


def _dedup_coplanar_against(
    candidates: List[ProcessedTri],
    refs: Sequence[ProcessedTri],
    plane_tol_m: float,
) -> List[ProcessedTri]:
    """ref 삼각형들과 공면으로 겹치는 후보 삼각형(Z-fighting 원인)을 제거합니다."""
    if not candidates or not refs:
        return candidates
    n_step = 0.08
    d_step = max(0.08, plane_tol_m)
    buckets: Dict[Tuple[int, int, int, int], List[ProcessedTri]] = {}
    for rt in refs:
        rn, rd = _canon_plane(rt.n, rt.a)
        key = (
            int(round(rn[0] / n_step)),
            int(round(rn[1] / n_step)),
            int(round(rn[2] / n_step)),
            int(round(rd / d_step)),
        )
        buckets.setdefault(key, []).append(rt)

    kept: List[ProcessedTri] = []
    for ct in candidates:
        cn, cd = _canon_plane(ct.n, ct.a)
        bx = int(round(cn[0] / n_step))
        by = int(round(cn[1] / n_step))
        bz = int(round(cn[2] / n_step))
        bd = int(round(cd / d_step))
        hit = False
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for dz in (-1, 0, 1):
                    for dd in (-1, 0, 1):
                        bucket = buckets.get((bx + dx, by + dy, bz + dz, bd + dd))
                        if not bucket:
                            continue
                        for rt in bucket:
                            if _tris_coplanar_overlap(ct, rt, plane_tol_m):
                                hit = True
                                break
                        if hit:
                            break
                    if hit:
                        break
                if hit:
                    break
            if hit:
                break
        if not hit:
            kept.append(ct)
    return kept


def _dedup_coplanar_self(tris: List[ProcessedTri], plane_tol_m: float) -> List[ProcessedTri]:
    """같은 리스트 내 공면 중복 삼각형(서로 다른 분할로 겹쳐 지그재그 Z-fighting 유발)을 큰 면 우선으로 정리합니다."""
    if len(tris) <= 1:
        return tris
    ordered = sorted(tris, key=lambda t: t.area, reverse=True)
    n_step = 0.08
    d_step = max(0.08, plane_tol_m)
    buckets: Dict[Tuple[int, int, int, int], List[ProcessedTri]] = {}
    kept: List[ProcessedTri] = []
    for ct in ordered:
        cn, cd = _canon_plane(ct.n, ct.a)
        bx = int(round(cn[0] / n_step))
        by = int(round(cn[1] / n_step))
        bz = int(round(cn[2] / n_step))
        bd = int(round(cd / d_step))
        hit = False
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for dz in (-1, 0, 1):
                    for dd in (-1, 0, 1):
                        bucket = buckets.get((bx + dx, by + dy, bz + dz, bd + dd))
                        if not bucket:
                            continue
                        for rt in bucket:
                            if _tris_coplanar_overlap(ct, rt, plane_tol_m):
                                hit = True
                                break
                        if hit:
                            break
                    if hit:
                        break
                if hit:
                    break
            if hit:
                break
        if not hit:
            kept.append(ct)
            buckets.setdefault((bx, by, bz, bd), []).append(ct)
    return kept


def _assign_wall_uvs(tris: List[ProcessedTri], building_h: float) -> None:
    """주 외벽(SURFACE_WALL, |ny|<=0.5)에 ForeScape 창문 격자 좌표를 부여합니다. 대형 수직 BuildingInstallation도 벽으로 처리해 민무늬 박스 겹침을 방지합니다."""
    rows = max(1, min(255, int(math.floor(max(1.0, building_h) / WINDOW_CELL_M))))
    for t in tris:
        is_large_vertical_orn = (
            t.surface_type == SURFACE_ORNAMENT
            and abs(t.n[1]) <= 0.5
            and t.area >= 18.0
            and max(t.a[1], t.b[1], t.c[1]) - min(t.a[1], t.b[1], t.c[1]) >= 4.0
        )
        if (t.surface_type != SURFACE_WALL and not is_large_vertical_orn) or abs(t.n[1]) > 0.5:
            t.ua = t.va = t.ub = t.vb = t.uc = t.vc = -1.0
            t.cols = 0
            t.rows = 0
            continue
        nx, _, nz = t.n
        horiz = math.hypot(nx, nz)
        if horiz < 1e-4:
            t.ua = t.va = t.ub = t.vb = t.uc = t.vc = -1.0
            t.cols = 0
            t.rows = 0
            continue
        # 벽면 가로 탄젠트 (tx, tz)
        tx, tz = -nz / horiz, nx / horiz
        u_vals = [
            t.a[0] * tx + t.a[2] * tz,
            t.b[0] * tx + t.b[2] * tz,
            t.c[0] * tx + t.c[2] * tz,
        ]
        u_min = min(u_vals)
        u_max = max(u_vals)
        span_u = max(WINDOW_CELL_M, u_max - u_min)
        # 건물 좌표 기준으로 일관된 가로 위상을 유지하되 음수가 되지 않게 이동
        u_shift = math.floor(u_min / WINDOW_CELL_M) * WINDOW_CELL_M
        t.ua = max(0.0, u_vals[0] - u_shift)
        t.ub = max(0.0, u_vals[1] - u_shift)
        t.uc = max(0.0, u_vals[2] - u_shift)
        t.va = max(0.0, t.a[1])
        t.vb = max(0.0, t.b[1])
        t.vc = max(0.0, t.c[1])
        t.cols = max(1, min(255, int(math.ceil(max(t.ua, t.ub, t.uc, span_u) / WINDOW_CELL_M))))
        t.rows = rows


def _emit_skirt_tris(footprint_ccw: Sequence[Tuple[float, float]], skirt_depth: float) -> List[ProcessedTri]:
    """경사지 틈새 방지용 지반 스커트(-skirt_depth ~ 0m, 창문 없음)를 생성합니다."""
    out: List[ProcessedTri] = []
    n = len(footprint_ccw)
    if n < 3:
        return out
    for i in range(n):
        ax, az = footprint_ccw[i]
        bx, bz = footprint_ccw[(i + 1) % n]
        ex, ez = bx - ax, bz - az
        elen = math.hypot(ex, ez)
        if elen < 0.25:
            continue
        nx, nz = ez / elen, -ex / elen
        p0 = (ax, -skirt_depth, az)
        p1 = (ax, 0.0, az)
        p2 = (bx, 0.0, bz)
        p3 = (bx, -skirt_depth, bz)
        area = elen * skirt_depth * 0.5
        out.append(ProcessedTri(a=p0, b=p1, c=p2, n=(nx, 0.0, nz), surface_type=SURFACE_ORNAMENT, area=area))
        out.append(ProcessedTri(a=p0, b=p2, c=p3, n=(nx, 0.0, nz), surface_type=SURFACE_ORNAMENT, area=area))
    return out


def bake_building_for_lod(
    bld: ParsedBuilding,
    target_lod: int,
    select_mode: str,
    weld_shell_m: float,
    weld_orn_m: float,
    min_area_shell: float,
    min_area_orn: float,
    max_orn_tris: int,
    landmark_height_m: float = 60.0,
) -> Optional[BakedBuilding]:
    """단일 CityGML 건물을 목표 LOD(2 또는 3)용 ForeScape 기하로 가공·분류·단순화합니다."""
    lod_polys = [p for p in bld.polygons if p.lod == target_lod]
    if not lod_polys:
        return None

    # 중심 위경도 & 기준 지반 고도 계산
    all_lat: List[float] = []
    all_lon: List[float] = []
    ground_zs: List[float] = []
    all_zs: List[float] = []
    for p in lod_polys:
        for lat, lon, z in p.ring_llh:
            all_lat.append(lat)
            all_lon.append(lon)
            all_zs.append(z)
            if p.surface_type == SURFACE_GROUND:
                ground_zs.append(z)
    if not all_lat:
        return None

    c_lat = (min(all_lat) + max(all_lat)) * 0.5
    c_lon = (min(all_lon) + max(all_lon)) * 0.5
    base_z = min(ground_zs) if ground_zs else min(all_zs)
    max_z = max(all_zs)
    height_m = max(max_z - base_z, bld.measured_height or 0.0)
    if height_m < 1.8:
        return None

    m_per_deg_lat = 110574.0
    m_per_deg_lon = 111320.0 * math.cos(math.radians(c_lat))

    shell_raw: List[Tuple[Vec3, Vec3, Vec3, int]] = []
    orn_raw: List[Tuple[Vec3, Vec3, Vec3, int]] = []
    ground_pts_2d: List[Tuple[float, float]] = []
    all_pts_2d: List[Tuple[float, float]] = []

    for p in lod_polys:
        local_pts: List[Vec3] = []
        for lat, lon, z in p.ring_llh:
            x = (lon - c_lon) * m_per_deg_lon
            z_south = -(lat - c_lat) * m_per_deg_lat  # ForeScape 규약: +x=동, +z=남
            y_h = z - base_z
            local_pts.append((x, y_h, z_south))
            all_pts_2d.append((x, z_south))
            if p.surface_type == SURFACE_GROUND:
                ground_pts_2d.append((x, z_south))

        if p.surface_type == SURFACE_GROUND:
            continue

        tris3d = _triangulate_polygon_3d(local_pts)
        for ta, tb, tc in tris3d:
            if p.surface_type == SURFACE_ORNAMENT:
                orn_raw.append((ta, tb, tc, SURFACE_ORNAMENT))
            else:
                # 지붕은 항상 +Y 위를 보도록, 벽은 CityGML 외향 와인딩 유지
                shell_raw.append((ta, tb, tc, p.surface_type))

    if not shell_raw and not orn_raw:
        return None

    # 2D 발자국 추출 (GroundSurface 우선, 없으면 전체 정점의 볼록 껍질)
    fp_source = ground_pts_2d if len(ground_pts_2d) >= 3 else all_pts_2d
    hull = _convex_hull_2d(fp_source)
    footprint = _simplify_ring_2d(hull, eps_m=0.6, max_pts=24)
    if len(footprint) < 3:
        return None
    if _signed_area_2d(footprint) < 0:
        footprint.reverse()
    fp_area = abs(_signed_area_2d(footprint))

    # 형태 분류: 비-박스 건물 / 랜드마크 / 외관 장식 유무 판별
    style_id, is_landmark_usage = USAGE_STYLE_MAP.get(bld.usage_code, (0, False))
    if not bld.usage_code:
        if height_m >= 38.0:
            style_id = 1
        elif fp_area >= 900.0 and height_m <= 12.0:
            style_id = 3
        elif height_m >= 12.0:
            style_id = 0
        else:
            style_id = 2

    sloped_roof_area = 0.0
    total_roof_area = 0.0
    non_vertical_wall_area = 0.0
    total_wall_area = 0.0
    roof_height_buckets = set()

    for ta, tb, tc, stype in shell_raw:
        n, area = _tri_normal_and_area(ta, tb, tc)
        if area < 0.05:
            continue
        ny = abs(n[1])
        if stype == SURFACE_ROOF or ny > 0.5:
            total_roof_area += area
            if 0.15 < ny < 0.96:
                sloped_roof_area += area
            mean_y = (ta[1] + tb[1] + tc[1]) / 3.0
            roof_height_buckets.add(int(round(mean_y / 2.5)))
        elif stype == SURFACE_WALL:
            total_wall_area += area
            if ny > 0.12:
                non_vertical_wall_area += area

    has_ornaments = len(orn_raw) > 0
    # 1) 경사·돔·아치 지붕(15% 이상) 2) 다단 지붕(2.5m 이상 차이 2단 이상) 3) 경사/테이퍼 벽(12% 이상) 4) 다각형/곡면 평면(꼭짓점 9개 이상)
    is_non_box = (
        (total_roof_area > 1.0 and sloped_roof_area / total_roof_area >= 0.15)
        or len(roof_height_buckets) >= 2
        or (total_wall_area > 1.0 and non_vertical_wall_area / total_wall_area >= 0.12)
        or len(footprint) >= 9
    )
    is_landmark = (
        height_m >= landmark_height_m
        or (is_landmark_usage and (fp_area >= 600.0 or height_m >= 15.0 or is_non_box))
        or (fp_area >= 3500.0 and is_non_box)
    )

    # 선별 모드 적용
    if select_mode == "smart":
        if not (is_landmark or is_non_box or has_ornaments):
            return None
    elif select_mode == "landmarks-only":
        if not (is_landmark or is_non_box):
            return None

    # 주 골격 단순화 + 외관 장식 별도 단순화
    plane_tol = 0.12 if target_lod == 2 else 0.06
    shell_tris = _weld_and_filter_tris(shell_raw, weld_m=weld_shell_m, min_area_m2=min_area_shell)
    shell_tris = _dedup_coplanar_self(shell_tris, plane_tol_m=plane_tol)

    orn_tris = _weld_and_filter_tris(orn_raw, weld_m=weld_orn_m, min_area_m2=min_area_orn)
    # 본체 벽/지붕과 공면으로 겹쳐 Z-fighting을 유발하는 BuildingInstallation 면 제거
    orn_tris = _dedup_coplanar_against(orn_tris, shell_tris, plane_tol_m=plane_tol)
    orn_tris = _dedup_coplanar_self(orn_tris, plane_tol_m=plane_tol)
    if max_orn_tris is not None and len(orn_tris) > max_orn_tris:
        orn_tris.sort(key=lambda t: t.area, reverse=True)
        orn_tris = orn_tris[:max_orn_tris]
    if not shell_tris and not orn_tris:
        return None

    # 지붕 삼각형 법선이 +Y를 향하도록 보정 (CityGML 일부 파일의 역와인딩 방어)
    for t in shell_tris:
        if t.surface_type == SURFACE_ROOF and t.n[1] < -0.5:
            t.b, t.c = t.c, t.b
            t.n = (-t.n[0], -t.n[1], -t.n[2])

    # 본체 + 대형 수직 외관장식에 창문 UV 부여 (소형 장식·수평 슬래브·스커트는 -1,-1,0,0 유지)
    _assign_wall_uvs(shell_tris, height_m)
    _assign_wall_uvs(orn_tris, height_m)
    skirt_tris = _emit_skirt_tris(footprint, SKIRT_DEPTH_M)
    all_tris = shell_tris + orn_tris + skirt_tris

    flags = 0
    if has_ornaments and len(orn_tris) > 0:
        flags |= FLAG_HAS_ORNAMENTS
    if is_non_box:
        flags |= FLAG_IS_NON_BOX
    if is_landmark:
        flags |= FLAG_IS_LANDMARK

    bld_hash = _fnv1a_32(bld.gml_id)
    return BakedBuilding(
        bld_hash=bld_hash,
        center_lat=c_lat,
        center_lon=c_lon,
        top_h=max_z - base_z,
        bot_h=-SKIRT_DEPTH_M,
        style_id=style_id & 3,
        flags=flags,
        footprint_local=footprint,
        tris=all_tris,
    )


# ─────────────────────────── P3D1 Binary Tile Codec ───────────────────────────

def _pad4(buf: bytearray) -> None:
    rem = len(buf) & 3
    if rem:
        buf.extend(b"\x00" * (4 - rem))


def encode_p3d1_tile(
    z: int,
    tx: int,
    ty: int,
    lod: int,
    buildings: Sequence[BakedBuilding],
) -> bytes:
    """타일 내 건물 목록을 초경량 P3D1 바이너리(gzip 압축)로 직렬화합니다."""
    tile_lon, tile_lat = _tile_center_lonlat(z, tx, ty)
    m_per_deg_lat = 110574.0
    m_per_deg_lon = 111320.0 * math.cos(math.radians(tile_lat))

    b_count = len(buildings)
    v_count = sum(len(b.tris) * 3 for b in buildings)
    fp_vert_count = sum(len(b.footprint_local) for b in buildings)

    # 타일 중심 기준 좌표로 변환하며 양자화 경계 계산
    min_e = min_s = min_h = float("inf")
    max_e = max_s = max_h = float("-inf")

    b_cx: List[float] = []
    b_cz: List[float] = []
    b_top: List[float] = []
    b_bot: List[float] = []
    b_hash: List[int] = []
    b_sf: List[int] = []
    fp_start: List[int] = [0]
    fp_coords: List[float] = []
    vert_start: List[int] = [0]

    flat_pos: List[Tuple[float, float, float]] = []
    flat_norm: List[Vec3] = []
    flat_wuv: List[Tuple[int, int]] = []
    flat_wgrid: List[Tuple[int, int]] = []

    v_cursor = 0
    fp_cursor = 0
    for b in buildings:
        dx = (b.center_lon - tile_lon) * m_per_deg_lon
        dz = -(b.center_lat - tile_lat) * m_per_deg_lat
        b_cx.append(dx)
        b_cz.append(dz)
        b_top.append(b.top_h)
        b_bot.append(b.bot_h)
        b_hash.append(b.bld_hash)
        b_sf.append((b.style_id & 3) | (b.flags & 0xFC))

        for fx, fz in b.footprint_local:
            fp_coords.append(dx + fx)
            fp_coords.append(dz + fz)
        fp_cursor += len(b.footprint_local)
        fp_start.append(fp_cursor)

        for t in b.tris:
            for pt, uu, vv in ((t.a, t.ua, t.va), (t.b, t.ub, t.vb), (t.c, t.uc, t.vc)):
                ex = dx + pt[0]
                hy = pt[1]
                sz = dz + pt[2]
                if ex < min_e: min_e = ex
                if ex > max_e: max_e = ex
                if sz < min_s: min_s = sz
                if sz > max_s: max_s = sz
                if hy < min_h: min_h = hy
                if hy > max_h: max_h = hy
                flat_pos.append((ex, hy, sz))
                flat_norm.append(t.n)
                if uu < 0.0 or vv < 0.0 or t.cols == 0 or t.rows == 0:
                    flat_wuv.append((-1, -1))
                    flat_wgrid.append((0, 0))
                else:
                    iu = max(0, min(32767, int(round(uu * 10.0))))
                    iv = max(0, min(32767, int(round(vv * 10.0))))
                    flat_wuv.append((iu, iv))
                    flat_wgrid.append((t.cols, t.rows))
        v_cursor += len(b.tris) * 3
        vert_start.append(v_cursor)

    if max_e <= min_e: max_e = min_e + 1.0
    if max_s <= min_s: max_s = min_s + 1.0
    if max_h <= min_h: max_h = min_h + 1.0

    inv_e = 65535.0 / (max_e - min_e)
    inv_s = 65535.0 / (max_s - min_s)
    inv_h = 65535.0 / (max_h - min_h)

    buf = bytearray()
    # 60-byte Header
    buf.extend(
        struct.pack(
            "<4sBBHdd6f3I",
            P3D1_MAGIC,
            P3D1_VERSION,
            lod,
            0,
            tile_lat,
            tile_lon,
            min_e,
            max_e,
            min_s,
            max_s,
            min_h,
            max_h,
            b_count,
            v_count,
            fp_vert_count,
        )
    )
    # Building table (4-byte aligned)
    buf.extend(struct.pack(f"<{b_count}f", *b_cx))
    buf.extend(struct.pack(f"<{b_count}f", *b_cz))
    buf.extend(struct.pack(f"<{b_count}f", *b_top))
    buf.extend(struct.pack(f"<{b_count}f", *b_bot))
    buf.extend(struct.pack(f"<{b_count}I", *b_hash))
    buf.extend(struct.pack(f"<{b_count + 1}I", *vert_start))
    buf.extend(struct.pack(f"<{b_count + 1}I", *fp_start))
    buf.extend(struct.pack(f"<{fp_vert_count * 2}f", *fp_coords))
    buf.extend(bytes(b_sf))
    _pad4(buf)

    # Quantized positions: Uint16[v_count * 3]
    pos_q = bytearray(v_count * 6)
    p_off = 0
    for ex, hy, sz in flat_pos:
        qe = max(0, min(65535, int(round((ex - min_e) * inv_e))))
        qh = max(0, min(65535, int(round((hy - min_h) * inv_h))))
        qs = max(0, min(65535, int(round((sz - min_s) * inv_s))))
        struct.pack_into("<3H", pos_q, p_off, qe, qh, qs)
        p_off += 6
    buf.extend(pos_q)
    _pad4(buf)

    # Quantized normals: Int8[v_count * 3]
    norm_q = bytearray(v_count * 3)
    n_off = 0
    for nx, ny, nz in flat_norm:
        struct.pack_into(
            "<3b",
            norm_q,
            n_off,
            max(-127, min(127, int(round(nx * 127.0)))),
            max(-127, min(127, int(round(ny * 127.0)))),
            max(-127, min(127, int(round(nz * 127.0)))),
        )
        n_off += 3
    buf.extend(norm_q)
    _pad4(buf)

    # Wall UV (decimeters): Int16[v_count * 2]
    wuv_buf = bytearray(v_count * 4)
    w_off = 0
    for iu, iv in flat_wuv:
        struct.pack_into("<2h", wuv_buf, w_off, iu, iv)
        w_off += 4
    buf.extend(wuv_buf)

    # Wall grid (cols, rows): Uint8[v_count * 2]
    wgrid_buf = bytearray(v_count * 2)
    g_off = 0
    for cols, rows in flat_wgrid:
        wgrid_buf[g_off] = cols
        wgrid_buf[g_off + 1] = rows
        g_off += 2
    buf.extend(wgrid_buf)
    _pad4(buf)

    return gzip.compress(bytes(buf), compresslevel=9, mtime=0)


def decode_p3d1_tile_for_verify(gz_bytes: bytes) -> Dict[str, object]:
    """자가 검증용 P3D1 디코더 (클라이언트 plateauMeshTiles.ts와 동일한 바이트 규격)."""
    raw = gzip.decompress(gz_bytes) if gz_bytes[:2] == b"\x1f\x8b" else gz_bytes
    magic, ver, lod, _, t_lat, t_lon, min_e, max_e, min_s, max_s, min_h, max_h, b_cnt, v_cnt, fp_cnt = struct.unpack_from(
        "<4sBBHdd6f3I", raw, 0
    )
    assert magic == P3D1_MAGIC and ver == P3D1_VERSION, f"bad header: {magic!r} v{ver}"
    off = 60
    cx = struct.unpack_from(f"<{b_cnt}f", raw, off); off += b_cnt * 4
    cz = struct.unpack_from(f"<{b_cnt}f", raw, off); off += b_cnt * 4
    top_h = struct.unpack_from(f"<{b_cnt}f", raw, off); off += b_cnt * 4
    bot_h = struct.unpack_from(f"<{b_cnt}f", raw, off); off += b_cnt * 4
    hashes = struct.unpack_from(f"<{b_cnt}I", raw, off); off += b_cnt * 4
    v_start = struct.unpack_from(f"<{b_cnt + 1}I", raw, off); off += (b_cnt + 1) * 4
    fp_start = struct.unpack_from(f"<{b_cnt + 1}I", raw, off); off += (b_cnt + 1) * 4
    fp_coords = struct.unpack_from(f"<{fp_cnt * 2}f", raw, off); off += fp_cnt * 8
    sf = raw[off : off + b_cnt]; off += b_cnt
    off = (off + 3) & ~3
    pos_q = struct.unpack_from(f"<{v_cnt * 3}H", raw, off); off += v_cnt * 6
    off = (off + 3) & ~3
    norm_q = struct.unpack_from(f"<{v_cnt * 3}b", raw, off); off += v_cnt * 3
    off = (off + 3) & ~3
    wuv = struct.unpack_from(f"<{v_cnt * 2}h", raw, off); off += v_cnt * 4
    wgrid = raw[off : off + v_cnt * 2]; off += v_cnt * 2
    off = (off + 3) & ~3
    assert off == len(raw), f"size mismatch: parsed={off} actual={len(raw)}"
    return {
        "lod": lod,
        "tile_lat": t_lat,
        "tile_lon": t_lon,
        "building_count": b_cnt,
        "vertex_count": v_cnt,
        "footprint_verts": fp_cnt,
        "top_h": top_h,
        "hashes": hashes,
        "flags": list(sf),
        "raw_bytes": len(raw),
        "gz_bytes": len(gz_bytes),
    }


def _write_custom_pmtiles(
    out_path: Path,
    tiles: Dict[Tuple[int, int, int], bytes],
    bbox: Tuple[float, float, float, float],
    zoom: int,
    layer_id: str,
    lod: int,
) -> None:
    demb.write_pmtiles_v3(
        out_path,
        tiles,
        bbox,
        zoom,
        zoom,
        metadata={
            "name": layer_id,
            "format": "p3d1",
            "lod": lod,
            "attribution": "Project PLATEAU (MLIT Japan, Public Data License v1.0 / CC BY 4.0)",
        },
    )
    # 헤더: tileCompression(98)=2 (gzip), tileType(99)=0 (unknown/custom binary)
    with open(out_path, "r+b") as f:
        f.seek(98)
        f.write(bytes([2, 0]))


# ─────────────────────────── Synthetic Self-Test CityGML ───────────────────────────

def _ring_xml(pts_llh: Sequence[Vec3]) -> str:
    closed = list(pts_llh) + [pts_llh[0]]
    flat = " ".join(f"{lat:.8f} {lon:.8f} {z:.3f}" for lat, lon, z in closed)
    return f"<gml:Polygon><gml:exterior><gml:LinearRing><gml:posList>{flat}</gml:posList></gml:LinearRing></gml:exterior></gml:Polygon>"


def _local_to_llh(lat0: float, lon0: float, z0: float, x: float, y: float, z_south: float) -> Vec3:
    m_lat = 110574.0
    m_lon = 111320.0 * math.cos(math.radians(lat0))
    return (lat0 - z_south / m_lat, lon0 + x / m_lon, z0 + y)


def _make_box_surfaces(lat0: float, lon0: float, z0: float, hx: float, hz: float, h: float, lod_tag: str) -> str:
    c = [(-hx, -hz), (hx, -hz), (hx, hz), (-hx, hz)]
    ground = [_local_to_llh(lat0, lon0, z0, x, 0.0, z) for x, z in c]
    roof = [_local_to_llh(lat0, lon0, z0, x, h, z) for x, z in reversed(c)]
    walls = []
    for i in range(4):
        ax, az = c[i]
        bx, bz = c[(i + 1) % 4]
        walls.append([
            _local_to_llh(lat0, lon0, z0, ax, 0.0, az),
            _local_to_llh(lat0, lon0, z0, bx, 0.0, bz),
            _local_to_llh(lat0, lon0, z0, bx, h, bz),
            _local_to_llh(lat0, lon0, z0, ax, h, az),
        ])
    parts = [
        f"<bldg:boundedBy><bldg:GroundSurface><bldg:{lod_tag}><gml:MultiSurface><gml:surfaceMember>{_ring_xml(ground)}</gml:surfaceMember></gml:MultiSurface></bldg:{lod_tag}></bldg:GroundSurface></bldg:boundedBy>",
        f"<bldg:boundedBy><bldg:RoofSurface><bldg:{lod_tag}><gml:MultiSurface><gml:surfaceMember>{_ring_xml(roof)}</gml:surfaceMember></gml:MultiSurface></bldg:{lod_tag}></bldg:RoofSurface></bldg:boundedBy>",
    ]
    for w in walls:
        parts.append(
            f"<bldg:boundedBy><bldg:WallSurface><bldg:{lod_tag}><gml:MultiSurface><gml:surfaceMember>{_ring_xml(w)}</gml:surfaceMember></gml:MultiSurface></bldg:{lod_tag}></bldg:WallSurface></bldg:boundedBy>"
        )
    return "".join(parts)


def _generate_synthetic_citygml() -> str:
    # 도쿄돔(文京区 35.7056, 139.7519) 주변 4채 테스트 세트
    base_lat, base_lon, base_z = 35.7056, 139.7519, 12.0

    # 1) 도쿄돔 스타일 16각형 곡면 돔 경기장 (비-박스 + 랜드마크 → 채택)
    dome_parts_lod2: List[str] = []
    dome_parts_lod3: List[str] = []
    segs = 16
    r_outer, r_mid, h_wall, h_mid, h_peak = 85.0, 50.0, 22.0, 44.0, 56.0
    ring_g = [
        (r_outer * math.cos(2 * math.pi * i / segs), r_outer * math.sin(2 * math.pi * i / segs))
        for i in range(segs)
    ]
    ring_m = [
        (r_mid * math.cos(2 * math.pi * i / segs), r_mid * math.sin(2 * math.pi * i / segs))
        for i in range(segs)
    ]
    for lod_tag, bucket in (("lod2MultiSurface", dome_parts_lod2), ("lod3MultiSurface", dome_parts_lod3)):
        g_llh = [_local_to_llh(base_lat, base_lon, base_z, x, 0.0, z) for x, z in ring_g]
        bucket.append(
            f"<bldg:boundedBy><bldg:GroundSurface><bldg:{lod_tag}><gml:MultiSurface><gml:surfaceMember>{_ring_xml(g_llh)}</gml:surfaceMember></gml:MultiSurface></bldg:{lod_tag}></bldg:GroundSurface></bldg:boundedBy>"
        )
        apex = _local_to_llh(base_lat, base_lon, base_z, 0.0, h_peak, 0.0)
        for i in range(segs):
            j = (i + 1) % segs
            ax, az = ring_g[i]; bx, bz = ring_g[j]
            mx0, mz0 = ring_m[i]; mx1, mz1 = ring_m[j]
            wall = [
                _local_to_llh(base_lat, base_lon, base_z, ax, 0.0, az),
                _local_to_llh(base_lat, base_lon, base_z, bx, 0.0, bz),
                _local_to_llh(base_lat, base_lon, base_z, bx, h_wall, bz),
                _local_to_llh(base_lat, base_lon, base_z, ax, h_wall, az),
            ]
            roof1 = [
                _local_to_llh(base_lat, base_lon, base_z, ax, h_wall, az),
                _local_to_llh(base_lat, base_lon, base_z, bx, h_wall, bz),
                _local_to_llh(base_lat, base_lon, base_z, mx1, h_mid, mz1),
                _local_to_llh(base_lat, base_lon, base_z, mx0, h_mid, mz0),
            ]
            roof2 = [
                _local_to_llh(base_lat, base_lon, base_z, mx0, h_mid, mz0),
                _local_to_llh(base_lat, base_lon, base_z, mx1, h_mid, mz1),
                apex,
            ]
            bucket.append(
                f"<bldg:boundedBy><bldg:WallSurface><bldg:{lod_tag}><gml:MultiSurface><gml:surfaceMember>{_ring_xml(wall)}</gml:surfaceMember></gml:MultiSurface></bldg:{lod_tag}></bldg:WallSurface></bldg:boundedBy>"
            )
            bucket.append(
                f"<bldg:boundedBy><bldg:RoofSurface><bldg:{lod_tag}><gml:MultiSurface>"
                f"<gml:surfaceMember>{_ring_xml(roof1)}</gml:surfaceMember>"
                f"<gml:surfaceMember>{_ring_xml(roof2)}</gml:surfaceMember>"
                f"</gml:MultiSurface></bldg:{lod_tag}></bldg:RoofSurface></bldg:boundedBy>"
            )
    b1 = f"""
    <core:cityObjectMember>
      <bldg:Building gml:id="bldg_tokyo_dome">
        <bldg:usage>422</bldg:usage>
        <bldg:measuredHeight>56.0</bldg:measuredHeight>
        {"".join(dome_parts_lod2)}
        {"".join(dome_parts_lod3)}
      </bldg:Building>
    </core:cityObjectMember>"""

    # 2) 평범한 일반 상자 아파트 (장식 없음, 평지붕 4각형 → smart 모드에서 제외되어야 함!)
    b2 = f"""
    <core:cityObjectMember>
      <bldg:Building gml:id="bldg_plain_box_apt">
        <bldg:usage>412</bldg:usage>
        <bldg:measuredHeight>18.0</bldg:measuredHeight>
        {_make_box_surfaces(base_lat + 0.0012, base_lon + 0.0010, base_z, 12.0, 8.0, 18.0, "lod2MultiSurface")}
        {_make_box_surfaces(base_lat + 0.0012, base_lon + 0.0010, base_z, 12.0, 8.0, 18.0, "lod3MultiSurface")}
      </bldg:Building>
    </core:cityObjectMember>"""

    # 3) 일반 크기 상가 + 외관 장식(발코니 + 돌출 간판 看板) (장식 있음 → 채택, 장식 wallCoords=(-1,-1,0,0))
    b3_lat, b3_lon = base_lat - 0.0006, base_lon + 0.0009
    sign_poly = [
        _local_to_llh(b3_lat, b3_lon, base_z, 9.0, 5.0, -2.0),
        _local_to_llh(b3_lat, b3_lon, base_z, 10.6, 5.0, -2.0),
        _local_to_llh(b3_lat, b3_lon, base_z, 10.6, 11.0, -2.0),
        _local_to_llh(b3_lat, b3_lon, base_z, 9.0, 11.0, -2.0),
    ]
    balcony_poly = [
        _local_to_llh(b3_lat, b3_lon, base_z, -6.0, 8.0, 6.0),
        _local_to_llh(b3_lat, b3_lon, base_z, 6.0, 8.0, 6.0),
        _local_to_llh(b3_lat, b3_lon, base_z, 6.0, 8.0, 7.6),
        _local_to_llh(b3_lat, b3_lon, base_z, -6.0, 8.0, 7.6),
    ]
    b3 = f"""
    <core:cityObjectMember>
      <bldg:Building gml:id="bldg_shop_with_sign">
        <bldg:usage>402</bldg:usage>
        <bldg:measuredHeight>15.0</bldg:measuredHeight>
        {_make_box_surfaces(b3_lat, b3_lon, base_z, 9.0, 6.0, 15.0, "lod2MultiSurface")}
        {_make_box_surfaces(b3_lat, b3_lon, base_z, 9.0, 6.0, 15.0, "lod3MultiSurface")}
        <bldg:outerBuildingInstallation>
          <bldg:BuildingInstallation gml:id="inst_sign_balcony">
            <bldg:lod2Geometry><gml:MultiSurface><gml:surfaceMember>{_ring_xml(sign_poly)}</gml:surfaceMember></gml:MultiSurface></bldg:lod2Geometry>
            <bldg:lod3Geometry><gml:MultiSurface>
              <gml:surfaceMember>{_ring_xml(sign_poly)}</gml:surfaceMember>
              <gml:surfaceMember>{_ring_xml(balcony_poly)}</gml:surfaceMember>
            </gml:MultiSurface></bldg:lod3Geometry>
          </bldg:BuildingInstallation>
        </bldg:outerBuildingInstallation>
      </bldg:Building>
    </core:cityObjectMember>"""

    # 4) 110m 초고층 오피스 타워 (랜드마크 → 채택)
    b4_lat, b4_lon = base_lat + 0.0005, base_lon - 0.0015
    b4 = f"""
    <core:cityObjectMember>
      <bldg:Building gml:id="bldg_supertall_tower">
        <bldg:usage>401</bldg:usage>
        <bldg:measuredHeight>110.0</bldg:measuredHeight>
        {_make_box_surfaces(b4_lat, b4_lon, base_z, 18.0, 14.0, 110.0, "lod2MultiSurface")}
        {_make_box_surfaces(b4_lat, b4_lon, base_z, 18.0, 14.0, 110.0, "lod3MultiSurface")}
      </bldg:Building>
    </core:cityObjectMember>"""

    return (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<core:CityModel xmlns:core="http://www.opengis.net/citygml/2.0" '
        'xmlns:bldg="http://www.opengis.net/citygml/building/2.0" '
        'xmlns:gml="http://www.opengis.net/gml">'
        f"{b1}{b2}{b3}{b4}"
        "</core:CityModel>"
    )


def run_build(
    inputs: Sequence[str],
    out_dir: Path,
    prefix: str,
    layer_prefix: str,
    select_mode: str = "smart",
    lod2_weld_m: float = 0.45,
    lod3_weld_m: float = 0.18,
    lod2_orn_weld_m: float = 0.30,
    lod3_orn_weld_m: float = 0.12,
    max_orn_tris_lod2: int = 1000,
    max_orn_tris_lod3: int = 2400,
    priority: int = 120,
) -> Dict[str, object]:
    tiles_lod2_blds: Dict[Tuple[int, int, int], List[BakedBuilding]] = {}
    tiles_lod3_blds: Dict[Tuple[int, int, int], List[BakedBuilding]] = {}

    total_parsed = 0
    kept_lod2 = 0
    kept_lod3 = 0
    tris_lod2 = 0
    tris_lod3 = 0
    min_lon = min_lat = float("inf")
    max_lon = max_lat = float("-inf")

    for bld in iter_input_buildings(inputs):
        total_parsed += 1
        b2 = bake_building_for_lod(
            bld,
            target_lod=2,
            select_mode=select_mode,
            weld_shell_m=lod2_weld_m,
            weld_orn_m=lod2_orn_weld_m,
            min_area_shell=0.08,
            min_area_orn=0.06,
            max_orn_tris=max_orn_tris_lod2,
        )
        if b2 is not None:
            tx, ty = demb.lonlat_to_tile_xy(b2.center_lon, b2.center_lat, LOD2_ZOOM)
            tiles_lod2_blds.setdefault((LOD2_ZOOM, tx, ty), []).append(b2)
            kept_lod2 += 1
            tris_lod2 += len(b2.tris)
            min_lon = min(min_lon, b2.center_lon); max_lon = max(max_lon, b2.center_lon)
            min_lat = min(min_lat, b2.center_lat); max_lat = max(max_lat, b2.center_lat)

        b3 = bake_building_for_lod(
            bld,
            target_lod=3,
            select_mode=select_mode,
            weld_shell_m=lod3_weld_m,
            weld_orn_m=lod3_orn_weld_m,
            min_area_shell=0.02,
            min_area_orn=0.015,
            max_orn_tris=max_orn_tris_lod3,
        )
        if b3 is not None:
            tx, ty = demb.lonlat_to_tile_xy(b3.center_lon, b3.center_lat, LOD3_ZOOM)
            tiles_lod3_blds.setdefault((LOD3_ZOOM, tx, ty), []).append(b3)
            kept_lod3 += 1
            tris_lod3 += len(b3.tris)
            min_lon = min(min_lon, b3.center_lon); max_lon = max(max_lon, b3.center_lon)
            min_lat = min(min_lat, b3.center_lat); max_lat = max(max_lat, b3.center_lat)

    if kept_lod2 == 0 and kept_lod3 == 0:
        raise RuntimeError(f"선별된 PLATEAU 건물이 없습니다 (총 파싱={total_parsed}, mode={select_mode}).")

    pad = 0.002
    bbox = (min_lon - pad, min_lat - pad, max_lon + pad, max_lat + pad)
    out_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = out_dir / "manifest.json"

    lod2_tiles_bin: Dict[Tuple[int, int, int], bytes] = {}
    lod3_tiles_bin: Dict[Tuple[int, int, int], bytes] = {}

    out_files: Dict[str, Path] = {}
    if tiles_lod2_blds:
        for (z, tx, ty), blds in tiles_lod2_blds.items():
            lod2_tiles_bin[(z, tx, ty)] = encode_p3d1_tile(z, tx, ty, 2, blds)
        p2 = out_dir / f"{prefix}_bldg3d_lod2_v1.pmtiles"
        lid2 = f"{layer_prefix}-bldg3d-lod2"
        _write_custom_pmtiles(p2, lod2_tiles_bin, bbox, LOD2_ZOOM, lid2, 2)
        demb.merge_manifest(
            manifest_path,
            {
                "id": lid2,
                "kind": "bldg3d-lod2",
                "url": f"./{p2.name}",
                "bbox": [round(v, 5) for v in bbox],
                "minZoom": LOD2_ZOOM,
                "maxZoom": LOD2_ZOOM,
                "version": "v1",
                "priority": priority,
            },
        )
        out_files["lod2"] = p2

    if tiles_lod3_blds:
        for (z, tx, ty), blds in tiles_lod3_blds.items():
            lod3_tiles_bin[(z, tx, ty)] = encode_p3d1_tile(z, tx, ty, 3, blds)
        p3 = out_dir / f"{prefix}_bldg3d_lod3_v1.pmtiles"
        lid3 = f"{layer_prefix}-bldg3d-lod3"
        _write_custom_pmtiles(p3, lod3_tiles_bin, bbox, LOD3_ZOOM, lid3, 3)
        demb.merge_manifest(
            manifest_path,
            {
                "id": lid3,
                "kind": "bldg3d-lod3",
                "url": f"./{p3.name}",
                "bbox": [round(v, 5) for v in bbox],
                "minZoom": LOD3_ZOOM,
                "maxZoom": LOD3_ZOOM,
                "version": "v1",
                "priority": priority,
            },
        )
        out_files["lod3"] = p3

    return {
        "total_parsed": total_parsed,
        "kept_lod2": kept_lod2,
        "kept_lod3": kept_lod3,
        "tris_lod2": tris_lod2,
        "tris_lod3": tris_lod3,
        "lod2_tiles": lod2_tiles_bin,
        "lod3_tiles": lod3_tiles_bin,
        "out_files": out_files,
        "manifest": manifest_path,
    }


def run_self_test() -> int:
    with tempfile.TemporaryDirectory(prefix="plateau_p3d1_test_") as tmp:
        tmp_path = Path(tmp)
        gml_path = tmp_path / "bunkyo_sample.gml"
        gml_path.write_text(_generate_synthetic_citygml(), encoding="utf-8")
        out_dir = tmp_path / "out"

        res = run_build(
            inputs=[str(gml_path)],
            out_dir=out_dir,
            prefix="jp_tokyo_bunkyo_test",
            layer_prefix="jp-tokyo-bunkyo-test",
            select_mode="smart",
        )
        assert res["total_parsed"] == 4, f"expected 4 parsed, got {res['total_parsed']}"
        # 평범한 상자 아파트(bldg_plain_box_apt)는 제외되고 3채(돔 경기장, 간판 상가, 초고층 타워)만 남아야 함
        assert res["kept_lod2"] == 3, f"expected 3 kept in LOD2, got {res['kept_lod2']}"
        assert res["kept_lod3"] == 3, f"expected 3 kept in LOD3, got {res['kept_lod3']}"

        for label, key in (("LOD2", "lod2_tiles"), ("LOD3", "lod3_tiles")):
            tiles_map = res[key]
            assert isinstance(tiles_map, dict) and len(tiles_map) >= 1
            for coord, gz_bytes in tiles_map.items():
                dec = decode_p3d1_tile_for_verify(gz_bytes)
                print(
                    f"[self-test] {label} tile {coord}: "
                    f"buildings={dec['building_count']}, verts={dec['vertex_count']}, "
                    f"fpVerts={dec['footprint_verts']}, raw={dec['raw_bytes']}B, gz={dec['gz_bytes']}B"
                )
        for k, p in res["out_files"].items():
            assert p.exists() and p.stat().st_size > 127
            print(f"[self-test] PMTiles ({k}): {p.name} ({p.stat().st_size} bytes)")
        print("[self-test] ALL CHECKS PASSED (plain box skipped, dome+sign+tower packed & verified)")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="Project PLATEAU CityGML → ForeScape P3D1 PMTiles v3 빌더")
    ap.add_argument("--self-test", action="store_true", help="합성 도쿄돔 CityGML로 전체 파이프라인 자가 검증")
    ap.add_argument("--input", nargs="+", help="CityGML .gml 파일, 디렉토리, 또는 .zip 경로(복수 가능)")
    ap.add_argument("--plateau-city", type=str, default=None, help="PLATEAU API 지자체 코드(예: 13113 시부야구, 22203 누마즈시; 콤마 복수 가능)")
    ap.add_argument("--plateau-bbox", type=str, default=None, help="PLATEAU API 좌표 범위 minLon,minLat,maxLon,maxLat")
    ap.add_argument("--plateau-condition", type=str, default=None, help="PLATEAU API 원시 조건 문자열(예: m:533945)")
    ap.add_argument("--cache-dir", type=str, default=".cache/plateau", help="PLATEAU API .gml 캐시 디렉토리")
    ap.add_argument("--min-api-lod", type=int, default=2, help="API 다운로드 최소 maxLod (기본 2: LOD1 전용 메시 생략)")
    ap.add_argument("--max-api-files", type=int, default=None, help="API 다운로드 최대 메시 파일 수(빠른 샘플 테스트용)")
    ap.add_argument("--dry-run-api", action="store_true", help="API 메타데이터(메시 수·LOD 분포·용량)만 조회하고 종료")
    ap.add_argument("--out", default="dist/r2-geo", help="출력 디렉토리 (기본 dist/r2-geo)")
    ap.add_argument("--prefix", default="jp_plateau", help="출력 PMTiles 파일명 접두사")
    ap.add_argument("--layer-prefix", default="jp-plateau", help="manifest.json 레이어 ID 접두사")
    ap.add_argument("--select-mode", choices=("smart", "all", "landmarks-only"), default="smart", help="건물 선별 모드 (기본 smart)")
    ap.add_argument("--lod2-weld-m", type=float, default=0.45, help="LOD2 주 골격 정점 병합 간격(m)")
    ap.add_argument("--lod3-weld-m", type=float, default=0.18, help="LOD3 주 골격 정점 병합 간격(m)")
    ap.add_argument("--lod2-orn-weld-m", type=float, default=0.30, help="LOD2 외관 장식 정점 병합 간격(m)")
    ap.add_argument("--lod3-orn-weld-m", type=float, default=0.12, help="LOD3 외관 장식 정점 병합 간격(m)")
    ap.add_argument("--max-orn-tris-lod2", type=int, default=1000, help="LOD2 건물당 외관 장식 최대 삼각형 수")
    ap.add_argument("--max-orn-tris-lod3", type=int, default=2400, help="LOD3 건물당 외관 장식 최대 삼각형 수")
    ap.add_argument("--priority", type=int, default=120, help="manifest.json 레이어 우선순위")
    args = ap.parse_args()

    if args.self_test:
        return run_self_test()

    input_paths: List[str] = list(args.input or [])
    api_cond: Optional[str] = None
    if args.plateau_condition:
        api_cond = args.plateau_condition.strip()
    elif args.plateau_city:
        api_cond = args.plateau_city.strip()
    elif args.plateau_bbox:
        api_cond = f"r:{args.plateau_bbox.strip()}"

    if api_cond:
        api_paths, _ = fetch_plateau_api_gmls(
            condition=api_cond,
            cache_dir=Path(args.cache_dir),
            min_lod=args.min_api_lod,
            max_files=args.max_api_files,
            dry_run=args.dry_run_api,
        )
        if args.dry_run_api:
            return 0
        input_paths.extend(api_paths)

    if not input_paths:
        ap.error("--input, --plateau-city, --plateau-bbox, --plateau-condition 또는 --self-test 중 하나를 지정하세요.")

    res = run_build(
        inputs=input_paths,
        out_dir=Path(args.out),
        prefix=args.prefix,
        layer_prefix=args.layer_prefix,
        select_mode=args.select_mode,
        lod2_weld_m=args.lod2_weld_m,
        lod3_weld_m=args.lod3_weld_m,
        lod2_orn_weld_m=args.lod2_orn_weld_m,
        lod3_orn_weld_m=args.lod3_orn_weld_m,
        max_orn_tris_lod2=args.max_orn_tris_lod2,
        max_orn_tris_lod3=args.max_orn_tris_lod3,
        priority=args.priority,
    )
    print(
        f"[plateau] 완료: 파싱={res['total_parsed']}채 → "
        f"LOD2={res['kept_lod2']}채({res['tris_lod2']} tris, {len(res['lod2_tiles'])}타일), "
        f"LOD3={res['kept_lod3']}채({res['tris_lod3']} tris, {len(res['lod3_tiles'])}타일)"
    )
    for k, p in res["out_files"].items():
        print(f"  - {k}: {p} ({p.stat().st_size / 1024:.1f} KB)")
    print(f"  - manifest: {res['manifest']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
